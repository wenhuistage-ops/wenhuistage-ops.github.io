/**
 * setEmployeeSalaryProfile — 寫入員工薪資制度與勞保等級（管理員專用）
 *
 * 寫入：employees/{userId} 的下列欄位（merge）：
 *   salaryType            'monthly' | 'hourly'
 *   monthlySalary         數字（NT$，monthly 模式必填，須 ≥ 當年基本月薪）
 *   hourlyRate            數字（NT$，hourly 模式必填，須 ≥ 當年基本時薪）
 *   laborInsuranceGrade   1–11（2026 勞保投保薪資分級表實際級數，見 MAX_LABOR_GRADE）
 *   hasLaborPension       boolean（是否提繳勞退）
 *   laborPensionRate      0–6（員工自願提繳率 %）
 *   housingExpense        數字 ≥ 0（每月住宿費扣款，外籍員工常用，預設 0）
 *   incomeTaxRate         0–30（薪資所得稅扣繳率 %，外籍員工常用 6 或 18）
 *   customInsuredSalary   數字 ≥ 0（自訂投保薪資，> 0 時覆寫 laborInsuranceGrade
 *                         對應金額；用於歷史級距如 29500 或特殊安排）
 *
 * 規則：
 * - 必須是管理員 session
 * - 已提供的欄位才驗證；缺值欄位不寫入（partial update）
 * - monthlySalary 為 0 視為「清空設定」，跳過下限檢查
 */

const { onCall } = require("firebase-functions/v2/https");
const { CORS_ORIGINS, admin, db, verifyAdmin } = require("./_helpers");

// 逐年基本工資 [月薪, 時薪]。與 js/labor-hours.js 的 LABOR_YEARLY 同步
// （tests/labor-hours.test.js 會比對）；每年元旦前加一筆，不要改舊年度。
const MIN_WAGE_BY_YEAR = { 2026: [29500, 196], 2027: [30900, 205] };
/** 今年（台北時間）適用的基本工資；沒有今年的資料就用最新一筆 */
function currentMinWage() {
  const year = new Date(Date.now() + 8 * 3600 * 1000).getUTCFullYear();
  const years = Object.keys(MIN_WAGE_BY_YEAR).map(Number).sort((a, b) => a - b);
  const hit = years.filter((y) => y <= year).pop() || years[0];
  return { monthly: MIN_WAGE_BY_YEAR[hit][0], hourly: MIN_WAGE_BY_YEAR[hit][1] };
}
// 單一金額欄位上限（防 Number('1e400')=Infinity 溢位與誤填數千萬）。
// ponytail: 固定上限即可，真有超出者再調此常數。
const MAX_MONEY = 10000000;

// 勞保投保薪資分級表級數上限。2026 年（勞動部 114.11.21 令）只有 11 級，
// 第 1 級 29,500、第 11 級 45,800。前端表單卻允許 1–23，後端原本也照收，
// 存進去的 12–23 在 js/labor-hours.js 的 LABOR_INSURANCE_GRADES 查無對應，
// 勞保費會靜默算錯。與 js/labor-hours.js 的 LABOR_INSURANCE_GRADES 同步維護；
// 每年 1/1 級距表調整時一併更新。
const MAX_LABOR_GRADE = 11;

module.exports = onCall(
  {
    region: "asia-southeast1",
    cors: CORS_ORIGINS,
  },
  async (request) => {
    const sessionToken = request.data?.sessionToken || request.data?.token || null;
    const auth = await verifyAdmin(sessionToken);
    if (!auth.ok) return { ok: false, code: auth.code };

    const data = request.data || {};
    const userId = String(data.userId || "").trim();
    if (!userId) {
      return { ok: false, code: "ERR_MISSING_USER_ID", msg: "userId required" };
    }
    // userId 直接拼進 employees/{userId} doc 路徑；含 '/' 的奇數段會讓 .doc() 拋錯 500，
    // 且非法字元可指向非預期 doc。限白名單字元（LINE userId 為英數）。
    if (!/^[A-Za-z0-9_-]+$/.test(userId)) {
      return { ok: false, code: "ERR_MISSING_USER_ID", msg: "userId 格式不正確" };
    }

    const minWage = currentMinWage();
    const update = {
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedBy: auth.user?.userId || "",
    };

    // nationality（影響勞退提繳資格：foreign 不需勞退）
    if (data.nationality !== undefined) {
      const n = String(data.nationality);
      if (!["taiwanese", "foreign"].includes(n)) {
        return {
          ok: false,
          code: "ERR_INVALID_NATIONALITY",
          msg: "nationality must be 'taiwanese' or 'foreign'",
        };
      }
      update.nationality = n;
      // 外籍員工強制 hasLaborPension=false（避免前端漏帶或誤傳 true）
      if (n === "foreign") {
        update.hasLaborPension = false;
        update.laborPensionRate = 0;
      }
    }

    // salaryType
    if (data.salaryType !== undefined) {
      const t = String(data.salaryType);
      if (!["monthly", "hourly"].includes(t)) {
        return { ok: false, code: "ERR_INVALID_SALARY_TYPE", msg: "salaryType must be 'monthly' or 'hourly'" };
      }
      update.salaryType = t;
    }

    // monthlySalary（≥ 基本工資；0 表示清空）
    if (data.monthlySalary !== undefined) {
      const s = Number(data.monthlySalary);
      if (!Number.isFinite(s) || s < 0 || s > MAX_MONEY) {
        return { ok: false, code: "ERR_INVALID_MONTHLY_SALARY", msg: "monthlySalary must be finite number 0..MAX_MONEY" };
      }
      // 時薪制員工的月薪欄只是殘留值，不檢查下限
      if (data.salaryType !== "hourly" && s > 0 && s < minWage.monthly) {
        return {
          ok: false,
          code: "ERR_BELOW_MIN_WAGE",
          msg: `monthlySalary must be ≥ ${minWage.monthly} (minimum wage) or 0 to clear`,
        };
      }
      update.monthlySalary = s;
    }

    // hourlyRate
    if (data.hourlyRate !== undefined) {
      const r = Number(data.hourlyRate);
      if (!Number.isFinite(r) || r < 0 || r > MAX_MONEY) {
        return { ok: false, code: "ERR_INVALID_HOURLY_RATE", msg: "hourlyRate must be finite number 0..MAX_MONEY" };
      }
      // 只在明確是時薪制時檢查（月薪制員工的時薪欄可能是殘留值）
      if (data.salaryType === "hourly" && r > 0 && r < minWage.hourly) {
        return {
          ok: false,
          code: "ERR_BELOW_MIN_WAGE",
          msg: `hourlyRate must be ≥ ${minWage.hourly} (minimum wage) or 0 to clear`,
        };
      }
      update.hourlyRate = r;
    }

    // laborInsuranceGrade 1-11（實際級距表級數）
    if (data.laborInsuranceGrade !== undefined) {
      const g = Number(data.laborInsuranceGrade);
      if (!Number.isInteger(g) || g < 1 || g > MAX_LABOR_GRADE) {
        return {
          ok: false,
          code: "ERR_INVALID_GRADE",
          msg: `laborInsuranceGrade must be integer 1-${MAX_LABOR_GRADE}`,
        };
      }
      update.laborInsuranceGrade = g;
    }

    // hasLaborPension boolean
    if (data.hasLaborPension !== undefined) {
      update.hasLaborPension = !!data.hasLaborPension;
    }

    // laborPensionRate 0-6
    if (data.laborPensionRate !== undefined) {
      const p = Number(data.laborPensionRate);
      if (isNaN(p) || p < 0 || p > 6) {
        return { ok: false, code: "ERR_INVALID_PENSION_RATE", msg: "laborPensionRate must be 0-6" };
      }
      update.laborPensionRate = p;
    }

    // housingExpense（每月住宿費扣款，≥ 0）
    if (data.housingExpense !== undefined) {
      const h = Number(data.housingExpense);
      if (!Number.isFinite(h) || h < 0 || h > MAX_MONEY) {
        return { ok: false, code: "ERR_INVALID_HOUSING_EXPENSE", msg: "housingExpense must be finite number 0..MAX_MONEY" };
      }
      update.housingExpense = h;
    }

    // incomeTaxRate（薪資所得稅扣繳率 % 0-30）
    if (data.incomeTaxRate !== undefined) {
      const r = Number(data.incomeTaxRate);
      if (isNaN(r) || r < 0 || r > 30) {
        return { ok: false, code: "ERR_INVALID_INCOME_TAX_RATE", msg: "incomeTaxRate must be 0-30 (%)" };
      }
      update.incomeTaxRate = r;
    }

    // customInsuredSalary（自訂投保薪資；0 = 不啟用、> 0 覆寫 grade.salary）
    if (data.customInsuredSalary !== undefined) {
      const c = Number(data.customInsuredSalary);
      if (!Number.isFinite(c) || c < 0 || c > MAX_MONEY) {
        return { ok: false, code: "ERR_INVALID_CUSTOM_INSURED", msg: "customInsuredSalary must be finite number 0..MAX_MONEY" };
      }
      update.customInsuredSalary = c;
    }

    // 至少要有一個薪資相關欄位才寫
    const writableKeys = Object.keys(update).filter(
      (k) => k !== "updatedAt" && k !== "updatedBy"
    );
    if (writableKeys.length === 0) {
      return { ok: false, code: "ERR_NO_FIELDS", msg: "no salary fields provided" };
    }

    // 確認目標員工存在（set merge 對不存在的 doc 會創建幽靈員工）
    const empRef = db.collection("employees").doc(userId);
    const empSnap = await empRef.get();
    if (!empSnap.exists) {
      return { ok: false, code: "ERR_USER_NOT_FOUND", msg: "target employee not found" };
    }

    await empRef.set(update, { merge: true });

    return { ok: true, updatedFields: writableKeys };
  }
);
