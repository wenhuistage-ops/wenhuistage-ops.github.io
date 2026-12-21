/**
 * 勞基法工時計算 lib
 *
 * 把 dailyStatus 單筆補上勞基法分段工時：
 *   - 平日：normal / ot1 (1.34×) / ot2 (1.67×)
 *   - 休息日：rest_ot1 / rest_ot2 / rest_ot3 (2.67×)
 *   - 國定假日：public_base (保證 8h) / public_ot1 / public_ot2
 *   - 例假日：regular_base / regular_comp (補休折現) / regular_ot (實際時數，
 *           × 2 倍由 equivalentHours 與工資計算端處理)
 *
 * 規則對齊：docs/rules/薪資與加班計算規則整理.md
 *
 * 需求：
 *   - window.getDayKind(dateKey)  ← holidays-client.js
 *   - breakTimes 由呼叫方傳入（getBreakTimes API 結果）
 *
 * 純前端、無外部依賴（除 window.getDayKind）。
 */

// ============================================================
// 勞基法常數（單一來源）
//
// ⚠️ 這裡的每一個數字都直接影響 Excel 上的薪資金額。
//    admin.js 曾各自寫一份（35 處），與本檔的 14 處分頭維護，
//    調整基本工資或費率時很容易只改一邊。2026-09-09 起一律引用本物件。
//    admin.js 透過 window.LABOR_CONSTANTS 取用。
//
// ⚠️ 費率的「員工自付率」刻意保留字面值（0.025 / 0.023），不寫成
//    0.125 * 0.20 這種乘式：0.115 * 0.20 在 IEEE754 下等於
//    0.023000000000000003，與現行 0.023 不是同一個浮點數，
//    Math.round 在邊界級距會差 1 元。
// ============================================================
const LABOR_CONSTANTS = {
    // --- 工時 ---
    STANDARD_HOURS: 8,              // 每日正常工時（§30）
    DAILY_LEGAL_MAX_HOURS: 12,      // 每日含加班上限（§32），超過列入違法工時警告
    MONTHLY_DAYS: 30,               // 日薪 = 月薪 ÷ 30（施行細則 §31）
    HOURLY_DIVISOR: 240,            // 時薪 = 月薪 ÷ 30 ÷ 8 = ÷ 240（施行細則 §31）

    // --- 加班分段門檻（小時）---
    OT_TIER: {
        WORKDAY_OT1_HOURS: 2,       // 平日 8~10h 走 ×1.34，超過走 ×1.67
        REST_OT1_HOURS: 2,          // 休息日 0~2h
        REST_OT2_HOURS: 6,          // 休息日 2~8h（2 + 6）
        REST_OT2_END_HOURS: 8,      // 休息日 8h 以上走 ×2.67
        PUBLIC_OT1_HOURS: 2,        // 國定假日 8~10h
    },

    // --- 加班倍率（勞動部試算範例慣用兩位小數；台灣業界薪資單一致）---
    OT_RATE: {
        WORKDAY_1: 1.34,            // 平日前 2 小時
        WORKDAY_2: 1.67,            // 平日第 3 小時起
        REST_1: 1.34,               // 休息日前 2 小時
        REST_2: 1.67,               // 休息日 2~8 小時
        REST_3: 2.67,               // 休息日 8 小時以上
        PUBLIC_1: 1.34,             // 國定假日 8~10 小時
        PUBLIC_2: 1.67,             // 國定假日 10 小時以上
        REGULAR: 2,                 // 例假日逾 8 小時（× 2 倍時薪）
    },

    // 基本工資、勞保費率、勞保分級表每年不同 → 見下方 LABOR_YEARLY / laborYearConfig(year)

    // --- 不分年度的保險參數 ---
    INSURANCE: {
        EMPLOYMENT_TOTAL: 0.01,         // 就業保險 1%（外籍不適用，就保法 §5）
        LABOR_EMPLOYEE_SHARE: 0.20,     // 員工自付 20%
        HEALTH_TOTAL: 0.0517,           // 健保一般保險費率
        HEALTH_EMPLOYEE_SHARE: 0.30,    // 員工自付 30%
    },
};

const STANDARD_HOURS = LABOR_CONSTANTS.STANDARD_HOURS;

/**
 * 'HH:MM' → 分鐘
 */
function _toMinutes(hhmm) {
    if (!hhmm) return null;
    const m = String(hhmm).match(/^(\d{1,2}):(\d{2})/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * 計算 [aStart, aEnd] 與 [bStart, bEnd] 兩個區間（分鐘）的重疊分鐘數
 */
function _overlapMinutes(aStart, aEnd, bStart, bEnd) {
    const lo = Math.max(aStart, bStart);
    const hi = Math.min(aEnd, bEnd);
    return Math.max(0, hi - lo);
}

/**
 * 推估「應到班時間」：把實際打卡時間無條件進位到最近的 30 分鐘刻度。
 *
 * 薪資工時要用排定的上班時間算，不是分秒不差的打卡時間 —— 否則早到
 * 5 分鐘的人工時就比準時的人多，同一班的人薪水有零頭差異。
 *
 * 例：07:55 → 08:00、06:45 → 07:00、05:15 → 05:30
 *     08:00 → 08:00、08:30 → 08:30（已在刻度上不動）
 *
 * @param {string} hhmm 'HH:MM'
 * @returns {string|null} 'HH:MM'；格式不正確回 null
 */
function estimateShiftStart(hhmm) {
    const min = _toMinutes(hhmm);
    if (min == null) return null;
    const rounded = Math.ceil(min / 30) * 30;
    // 23:31~23:59 會進位到 1440（跨日）。回傳 '24:00' 而非 '00:00'：
    // 後者會讓上班時間倒退到當日凌晨，工時暴增一整天。
    const hh = Math.floor(rounded / 60);
    const mm = rounded % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * 推估「應下班時間」：把實際打卡時間四捨五入到最近的 30 分鐘刻度。
 *
 * 與上班的無條件進位不同 —— 下班是業主指定的加班認定門檻：以 8~17 班為例，
 * 17:14 下班不算加班、17:15~17:44 算 0.5 小時、17:45~18:14 算 1 小時，
 * 即「超過刻度 15 分才進位，未滿捨去」。
 *
 * 例：17:14 → 17:00、17:15 → 17:30、17:44 → 17:30、17:45 → 18:00、18:15 → 18:30
 *
 * @param {string} hhmm 'HH:MM'
 * @returns {string|null} 'HH:MM'；格式不正確回 null
 */
function estimateShiftEnd(hhmm) {
    const min = _toMinutes(hhmm);
    if (min == null) return null;
    const rounded = Math.round(min / 30) * 30;   // JS 的 round 對 .5 向上，正好是「滿 15 分進位」
    const hh = Math.floor(rounded / 60);
    const mm = rounded % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * 從上下班時間 + breakTimes 計算總工時與淨工時（小時）
 *
 * @param {string} inTime   'HH:MM'
 * @param {string} outTime  'HH:MM'
 * @param {Array<{start,end}>} breakTimes
 * @returns {{ gross: number, net: number }}
 */
function calcWorkHours(inTime, outTime, breakTimes) {
    // 2026-08-04：計薪工時以推估的班表時間為準，不是分秒不差的打卡時間 ——
    // 上班進位、下班四捨五入到 30 分刻度。否則早到 5 分鐘的人工時就多一點，
    // 同一班的人薪水出現零頭差異。
    // 兩條計算路徑（逐班的 calcWorkHoursFromShifts、缺卡時的單段 fallback）
    // 都經過這裡，在此套用可保證薪資 / Excel / 月曆的工時口徑一致。
    const inMin = _toMinutes(estimateShiftStart(inTime));
    const outMin = _toMinutes(estimateShiftEnd(outTime));
    if (inMin == null || outMin == null) return { gross: 0, net: 0 };
    if (outMin <= inMin) return { gross: 0, net: 0 };

    const grossMin = outMin - inMin;
    let breakMin = 0;
    for (const b of (breakTimes || [])) {
        const bs = _toMinutes(b.start);
        const be = _toMinutes(b.end);
        if (bs == null || be == null || be <= bs) continue;
        breakMin += _overlapMinutes(inMin, outMin, bs, be);
    }
    const netMin = Math.max(0, grossMin - breakMin);
    return {
        gross: Math.round((grossMin / 60) * 100) / 100,
        net: Math.round((netMin / 60) * 100) / 100,
    };
}

/**
 * 把當日 record 配對成「上下班班次區間」（支援一天多班）
 *
 * 規則：
 *   - 只取 上班/下班（容錯 IN/OUT），依時間排序
 *   - 上班 配 下一筆 下班為一班；連續上班取最早、連續下班取最晚
 *   - 缺上班或缺下班的殘段不回傳（calcWorkHours 對殘段本來就回 0）
 *
 * @param {Array} record day.record（[{ time:'HH:MM', type:'上班'|'下班' }]）
 * @returns {Array<{ inTime, outTime }>} 完整班次區間
 */
function _pairShiftRanges(record) {
    const isOut = (t) => /下班|OUT/i.test(t || '');
    const isIn = (t) => !isOut(t) && /上班|IN/i.test(t || '');
    // 工時只計「已核准」的補打卡：未核准（'?'）或已拒絕（'x'）的補打卡不得灌薪資工時
    // （與後端 _attendance.js summarizeByDay 同一規則）。
    const countable = (r) => !r || r.adjustmentType !== '補打卡' || r.audit === 'v';
    const arr = (record || [])
        .filter((r) => r && r.time && countable(r) && (isIn(r.type) || isOut(r.type)))
        .map((r) => ({ time: String(r.time), out: isOut(r.type) }))
        .sort((a, b) => a.time.localeCompare(b.time));

    const ranges = [];
    let pendingIn = null;
    for (const r of arr) {
        if (!r.out) {
            // 連續上班：取最早（與後端 punchInTime 取「最早上班」一致）
            if (pendingIn == null) pendingIn = r.time;
        } else if (pendingIn != null) {
            ranges.push({ inTime: pendingIn, outTime: r.time });
            pendingIn = null;
        } else if (ranges.length > 0 && r.time > ranges[ranges.length - 1].outTime) {
            // 連續下班（先按下班又回去工作再補一筆）：取最晚，與後端 last-out 一致
            ranges[ranges.length - 1].outTime = r.time;
        }
    }
    return ranges;
}

/**
 * 依班次區間逐班計算工時加總（雙班 / 多班日專用）
 *
 * 與 calcWorkHours(首上班, 末下班) 的差異：班與班之間的空檔不計入工時，
 * 公司休息時段只扣「落在班次內」的部分。
 *
 * @returns {{ gross, net, shiftCount }|null} record 配不出完整班次時回 null（呼叫端 fallback）
 */
function calcWorkHoursFromShifts(record, breakTimes) {
    const ranges = _pairShiftRanges(record);
    if (!ranges.length) return null;
    let gross = 0;
    let net = 0;
    for (const rg of ranges) {
        const r = calcWorkHours(rg.inTime, rg.outTime, breakTimes);
        gross += r.gross;
        net += r.net;
    }
    return {
        gross: Math.round(gross * 100) / 100,
        net: Math.round(net * 100) / 100,
        shiftCount: ranges.length,
    };
}

/**
 * 單日「缺勤 / 請假倒扣」日數（月薪制薪資用；一日薪水 = 月薪 ÷ 30）。
 *
 * 規則（經業主確認）：只有「平日應上班日」才可能倒扣：
 *   - 已核准病假                       → 0.5（普通傷病假半薪）
 *   - 已核准事假 / 其他請假            → 1
 *   - 無故缺勤（未出勤且無核准請假）    → 1（曠職）
 *   - 已核准休假（年假/特休/補休）     → 0（全薪）
 *   - 颱風假（天災停班）               → 0（全薪，不論填在哪一群組）
 *   - 有實際出勤（含虛擬卡/已核准補卡）→ 0
 * 假別存於請假記錄的 location 欄（submitLeave 以 locationName 存 reason）。
 *
 * @param {Object} day dailyStatus（需含 laborStats.kind 與 record[]）
 * @returns {number} 0 / 0.5 / 1
 */
function leaveDeductionUnits(day) {
    const st = (day && day.laborStats) || {};
    if (st.kind !== 'workday') return 0;               // 僅平日應上班日
    const recs = (day && day.record) || [];
    const approvedLeave = recs.find(
        (rr) => rr.adjustmentType === '系統請假記錄' && rr.audit === 'v');
    if (approvedLeave) {
        const grp = String(approvedLeave.type || '');      // '請假' / '休假'
        const kind = String(approvedLeave.location || '');  // 假別
        // 颱風假比對 kind 而非群組：天災停班不是員工假期額度，可能被填進「請假」組，
        // 兩組都要判成不扣薪，否則員工會因颱風停班被扣一天。
        if (grp === '休假' || /特休|年假|補休|颱風/.test(kind)) return 0;  // 休假群組 + 颱風假全薪
        if (/病假/.test(kind)) return 0.5;                            // 病假半天
        return 1;                                                     // 事假 / 其他 全天
    }
    const worked = recs.some(
        (rr) => /上班|下班|IN|OUT/i.test(rr.type || '') &&
                (rr.adjustmentType !== '補打卡' || rr.audit === 'v'));
    if (worked) return 0;
    return 1;  // 曠職：平日、無出勤、無核准請假 → 扣全天
}

/**
 * 將單日 dailyStatus 補上勞基法分段工時
 *
 * @param {Object} day            dailyStatus 元素（含 date / punchInTime / punchOutTime / hours / record）
 * @param {Array} breakTimes      [{ name, start, end }]
 * @returns {Object} enriched day = day + { laborStats: {...} }
 */
function enrichDayWithLaborStats(day, breakTimes) {
    if (!day || !day.date) return day;

    // 取得日期類型（依 holidays-client.getDayKind）
    let kind = 'workday';
    if (typeof window !== 'undefined' && typeof window.getDayKind === 'function') {
        const info = window.getDayKind(day.date);
        kind = info?.kind || 'workday';
    } else {
        // 退路：純粹依星期判斷
        const [y, m, d] = day.date.split('-').map(Number);
        const dow = new Date(y, m - 1, d).getDay();
        if (dow === 0) kind = 'regular';
        else if (dow === 6) kind = 'rest';
    }

    // 計算淨工時
    // 2026-06-03：優先逐班計算（修雙班 bug — 舊版用 首上班→末下班 整段計算，
    // 班距空檔被誤算成工時，雙班日 net 灌水導致 Excel OT / 違法工時 / 工資全錯）
    // record 配不出完整班次（單缺卡 / 無 record 舊聚合 doc）時 fallback 回整段法
    const fromShifts = Array.isArray(day.record) && day.record.length > 0
        ? calcWorkHoursFromShifts(day.record, breakTimes)
        : null;
    const { gross, net } = fromShifts
        || calcWorkHours(day.punchInTime, day.punchOutTime, breakTimes);

    // 各段預設 0
    const stats = {
        kind,
        gross,
        net,
        // 平日
        normal: 0, ot1: 0, ot2: 0,
        // 休息日
        rest_ot1: 0, rest_ot2: 0, rest_ot3: 0,
        // 國定假日
        public_base: 0, public_ot1: 0, public_ot2: 0,
        // 例假日
        regular_base: 0, regular_comp: 0, regular_ot: 0,
        // 衍生：「等價時數」（各段 × 倍率合計），用於估算工資
        equivalentHours: 0,
        // 違法工時：勞基法 §32 §36 規定每日最多 12h（含加班），超過 12h 為違法
        // 系統仍按實際工時計薪，此欄位用於警告管理員「人為錯誤 or 真的超時」
        illegalHours: 0,
    };

    // M4「請假為準」：當日已核准請假/休假時，一律不計工時（避免請假與出勤雙重給付）。
    // 請假為整日單位，其給付另循請假規則，不在此列工時/加班。
    if (day.reason === 'STATUS_LEAVE_APPROVED' || day.reason === 'STATUS_VACATION_APPROVED') {
        stats.gross = 0;
        stats.net = 0;
        return { ...day, laborStats: stats };
    }

    if (net <= 0 && kind !== 'public' && kind !== 'regular') {
        // 沒實際打卡，且非國定/例假日（後者只要當日是該類型，就算保證 8h?
        // 依規則 4.3/4.4：要「出勤」才有給；沒打卡→不給
        return { ...day, laborStats: stats };
    }

    // 倍率：勞動部試算範例慣用小數 1.34 / 1.67 / 2.67（取小數兩位，對員工
    // 略有利約 0.5%），與台灣業界主流薪資單一致。
    if (kind === 'workday') {
        stats.normal = Math.min(net, STANDARD_HOURS);
        stats.ot1 = Math.min(Math.max(net - STANDARD_HOURS, 0), LABOR_CONSTANTS.OT_TIER.WORKDAY_OT1_HOURS);
        stats.ot2 = Math.max(net - STANDARD_HOURS - LABOR_CONSTANTS.OT_TIER.WORKDAY_OT1_HOURS, 0);
        stats.equivalentHours = stats.normal * 1.0
            + stats.ot1 * LABOR_CONSTANTS.OT_RATE.WORKDAY_1
            + stats.ot2 * LABOR_CONSTANTS.OT_RATE.WORKDAY_2;
    } else if (kind === 'rest') {
        // 休息日：全部時數視為加班，3 段倍率
        // ⚠️ 不 cap 在 12h——員工真的超時上班還是要付薪資。
        //    超過 12h 的部分會列入 illegalHours 警告管理員（員工亂打 or 真的超時）。
        stats.rest_ot1 = Math.min(net, LABOR_CONSTANTS.OT_TIER.REST_OT1_HOURS);
        stats.rest_ot2 = Math.min(
            Math.max(net - LABOR_CONSTANTS.OT_TIER.REST_OT1_HOURS, 0),
            LABOR_CONSTANTS.OT_TIER.REST_OT2_HOURS);
        // 不再 cap，全部按 2.67 倍計算
        stats.rest_ot3 = Math.max(net - LABOR_CONSTANTS.OT_TIER.REST_OT2_END_HOURS, 0);
        stats.equivalentHours = stats.rest_ot1 * LABOR_CONSTANTS.OT_RATE.REST_1
            + stats.rest_ot2 * LABOR_CONSTANTS.OT_RATE.REST_2
            + stats.rest_ot3 * LABOR_CONSTANTS.OT_RATE.REST_3;
    } else if (kind === 'public') {
        // 國定假日：出勤即至少給 8h（保證），超過分段
        if (net > 0) {
            stats.public_base = STANDARD_HOURS; // 8h 保證
            stats.public_ot1 = Math.min(Math.max(net - STANDARD_HOURS, 0), LABOR_CONSTANTS.OT_TIER.PUBLIC_OT1_HOURS);
            stats.public_ot2 = Math.max(net - STANDARD_HOURS - LABOR_CONSTANTS.OT_TIER.PUBLIC_OT1_HOURS, 0);
            stats.equivalentHours = stats.public_base
                + stats.public_ot1 * LABOR_CONSTANTS.OT_RATE.PUBLIC_1
                + stats.public_ot2 * LABOR_CONSTANTS.OT_RATE.PUBLIC_2;
        }
    } else if (kind === 'regular') {
        // 例假日：出勤即 1 日工資 + 補休折現；regular_ot 存「實際時數」與其他段
        // 一致，× 2 倍由 equivalentHours 與工資計算端處理。
        if (net > 0) {
            stats.regular_base = STANDARD_HOURS;     // 8h
            stats.regular_comp = STANDARD_HOURS;     // 補休折現 8h
            stats.regular_ot = Math.max(net - STANDARD_HOURS, 0); // 超 8h 實際時數
            stats.equivalentHours = stats.regular_base + stats.regular_comp
                + stats.regular_ot * LABOR_CONSTANTS.OT_RATE.REGULAR;
        }
    }

    // 違法工時警告（勞基法 §32：每日含加班最多 12h）
    // 不影響薪資計算，純粹給管理員看的紅旗。例假日因法律本就禁止出勤，
    // 任何 net > 0 都標違法（但若你實務上常排班例假日，可改為 max(net-12,0)）
    if (kind === 'regular') {
        stats.illegalHours = net; // 例假日出勤本身違法
    } else {
        stats.illegalHours = Math.max(net - LABOR_CONSTANTS.DAILY_LEGAL_MAX_HOURS, 0); // 其他日：> 12h 違法
    }

    // 四捨五入到小數第 2 位
    Object.keys(stats).forEach((k) => {
        if (typeof stats[k] === 'number') stats[k] = Math.round(stats[k] * 100) / 100;
    });

    return { ...day, laborStats: stats };
}

/**
 * 累計多日 → 月度 KPI
 *
 * @param {Array} enrichedDays
 * @returns {Object} 各段時數合計
 */
function aggregateMonthLaborStats(enrichedDays) {
    const sum = {
        gross: 0, net: 0,
        normal: 0, ot1: 0, ot2: 0,
        rest_ot1: 0, rest_ot2: 0, rest_ot3: 0,
        public_base: 0, public_ot1: 0, public_ot2: 0,
        regular_base: 0, regular_comp: 0, regular_ot: 0,
        equivalentHours: 0,
        illegalHours: 0,        // 月度違法工時加總
        illegalDays: 0,         // 違法日數（不重複計算）
    };
    (enrichedDays || []).forEach((day) => {
        const s = day && day.laborStats;
        if (!s) return;
        Object.keys(sum).forEach((k) => {
            // illegalDays 不從 stats 累加；單獨計算
            if (k === 'illegalDays') return;
            sum[k] += Number(s[k] || 0);
        });
        if (Number(s.illegalHours || 0) > 0) sum.illegalDays += 1;
    });
    Object.keys(sum).forEach((k) => { sum[k] = Math.round(sum[k] * 100) / 100; });
    return sum;
}

// ============================================================
// 月薪 / 時薪 換算（勞基法施行細則第 31 條：÷ 30 ÷ 8 = ÷ 240）
// ============================================================

/**
 * 月薪換算時薪（勞基法施行細則第 31 條）
 */
function monthlyToHourly(monthlySalary) {
    return Math.round((Number(monthlySalary) || 0) / LABOR_CONSTANTS.HOURLY_DIVISOR);
}

// ============================================================
// 逐年法定數字：基本工資、勞保費率、勞保投保薪資分級表
//
// ⚠️ 每年元旦前加一筆新年度（不要改舊年度：一月還要匯出十二月的薪資）：
//   基本工資：勞動部公告
//   勞保分級表 / 費率：https://www.bli.gov.tw/0005475.html
//   健保費率：https://www.nhi.gov.tw/ch/np-2571-1.html （變動時改 LABOR_CONSTANTS.INSURANCE.HEALTH_TOTAL）
//   同步：firebase-functions/functions/src/setEmployeeSalaryProfile.js 的 MIN_WAGE_BY_YEAR
//        （tests/labor-hours.test.js 會比對兩邊是否一致）
//
// 員工自付率刻意寫字面值（0.025 / 0.023…），不寫成 0.115 * 0.20：
// 浮點乘積差一個 ulp，Math.round 在邊界級距會差 1 元。
// ============================================================
const LABOR_YEARLY = {
    // 2026：勞動部 114.11.21 勞動保 2 字第 1140091863 號令；基本工資 29,500 / 196
    2026: {
        minMonthly: 29500, minHourly: 196,
        laborOrdinary: 0.115,          // 勞保普通事故費率
        laborEmployeeTw: 0.025,        // (11.5% + 就保 1%) × 20%
        laborEmployeeForeign: 0.023,   // 11.5% × 20%
        grades: [29500, 30300, 31800, 33300, 34800, 36300, 38200, 40100, 42000, 43900, 45800],
    },
    // 2027：勞動部 115.11.17 勞動保 2 字第 1150092891 號令；基本工資 30,900 / 205；勞保費率 12%
    2027: {
        minMonthly: 30900, minHourly: 205,
        laborOrdinary: 0.12,
        laborEmployeeTw: 0.026,        // (12% + 就保 1%) × 20%
        laborEmployeeForeign: 0.024,   // 12% × 20%
        grades: [30900, 31800, 33300, 34800, 36300, 38200, 40100, 42000, 43900, 45800],
    },
};

/**
 * 取某年度的法定數字。沒有該年度 → 用不超過它的最新一年（都沒有就用最早一年）。
 * @param {number} [year] 西元年；省略 = 今年
 */
function laborYearConfig(year) {
    const y = Number(year) || new Date().getFullYear();
    const years = Object.keys(LABOR_YEARLY).map(Number).sort((a, b) => a - b);
    const hit = years.filter((k) => k <= y).pop() || years[0];
    return { year: hit, ...LABOR_YEARLY[hit] };
}

/** 某年度的勞保分級表 → [{ grade, salary }]（grade 是該年度官方級數） */
function laborGradesForYear(year) {
    return laborYearConfig(year).grades.map((salary, i) => ({ grade: i + 1, salary }));
}

// employees.laborInsuranceGrade 存的「代碼」固定對應這張 2026 表，不隨年度改號。
// 2027 起官方刪掉 30,300 那級、級數往前遞移；代碼若跟著改號，舊資料會全部錯一級。
// ponytail: 之後若新增 45,800 以上的級距，這張代碼表表示不了 → 改成直接存投保金額
const LABOR_INSURANCE_GRADES = LABOR_YEARLY[2026].grades.map((salary, i) => ({ grade: i + 1, salary }));

/**
 * 依月薪推算該年度的勞保投保級距
 * @returns {{ grade, salary }} 該年度級數 + 月投保薪資
 */
function inferGradeFromSalary(monthlySalary, year) {
    const grades = laborGradesForYear(year);
    const s = Number(monthlySalary) || 0;
    return grades.find((g) => s <= g.salary) || grades[grades.length - 1];
}

/**
 * 員工存的等級代碼 → 該年度實際的月投保薪資。
 * 代碼金額低於該年度第 1 級時往上靠（同勞保局逕調：29,500 / 30,300 → 2027 的 30,900）。
 */
function insuredSalaryForGrade(code, year) {
    const base = LABOR_INSURANCE_GRADES.find((g) => g.grade === Number(code));
    return base ? inferGradeFromSalary(base.salary, year).salary : 0;
}

/** 月投保薪資 → 要存的等級代碼（金額不超過它的最高一級代碼） */
function gradeCodeForSalary(salary) {
    const s = Number(salary) || 0;
    const hit = LABOR_INSURANCE_GRADES.filter((g) => g.salary <= s).pop();
    return (hit || LABOR_INSURANCE_GRADES[0]).grade;
}

/**
 * 計算員工自付月扣繳金額
 *
 * 健保官方公式：投保金額 × 5.17% × 30% ×（本人 + 眷屬人數），這裡以本人 1 口計；不分國籍。
 * 外籍不適用就業保險，勞保自付率較低；一般外籍移工無勞退（由 hasLaborPension 控制）。
 *
 * @param {number} insuredSalary    勞保月投保薪資
 * @param {number} pensionRate      勞退自提率 % (0~6)
 * @param {object} opts
 *   @param {string} opts.nationality 'taiwanese' | 'foreign'（預設 taiwanese）
 *   @param {number} opts.year        薪資所屬年度（省略 = 今年）
 * @returns {{ labor, health, pension, total }} 各項扣繳金額
 */
function calcEmployeeDeductions(insuredSalary, pensionRate = 0, opts = {}) {
    const s = Number(insuredSalary) || 0;
    const p = Math.max(0, Math.min(6, Number(pensionRate) || 0));
    const cfg = laborYearConfig(opts.year);
    const laborRate = opts.nationality === 'foreign' ? cfg.laborEmployeeForeign : cfg.laborEmployeeTw;
    const labor = Math.round(s * laborRate);
    // 0.0517 * 0.30 = 0.01551（寫 0.0155 在 29,500 級會比官方表少 1 元）
    const health = Math.round(s * (LABOR_CONSTANTS.INSURANCE.HEALTH_TOTAL * LABOR_CONSTANTS.INSURANCE.HEALTH_EMPLOYEE_SHARE));
    const pension = Math.round(s * (p / 100));
    return { labor, health, pension, total: labor + health + pension };
}

// ============================================================
// 月薪資結算（詳細薪資 Excel 與管理員 KPI 估算共用，兩邊數字必須一致）
// ============================================================

/**
 * 把只含「有紀錄的日子」的清單補成整月：缺的日子補空 stub（laborStats 全 0、kind 正確）。
 * @param {Array} days       已 enrich 的 dailyStatus
 * @param {number} year
 * @param {number} month     0-indexed
 * @param {Array} breakTimes
 * @returns {Array} 整月每一天各一筆
 */
function fillMonthDays(days, year, month, breakTimes) {
    const pad = (n) => String(n).padStart(2, '0');
    const byDate = new Map();
    (days || []).forEach((d) => { if (d && d.date) byDate.set(d.date, d); });
    const out = [];
    for (let d = new Date(year, month, 1); d.getMonth() === month; d.setDate(d.getDate() + 1)) {
        const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        out.push(byDate.get(key) || enrichDayWithLaborStats({ date: key, record: [] }, breakTimes));
    }
    return out;
}

/**
 * 薪資結算用的「當日倒扣單位」：在 leaveDeductionUnits 之上加兩條界線
 *   - 不在職的日子（到職前 / 離職後）不扣
 *   - 曠職（沒有核准假單）只算「今天以前」；還沒到的日子不是曠職
 * 已核准的請假不看今天（假單核准了就會扣）。
 *
 * @param {Object} day
 * @param {{todayKey?:string, joinKey?:string, resignKey?:string}} [range] 皆為 'YYYY-MM-DD'
 * @returns {number} 0 / 0.5 / 1
 */
function payrollDeductionUnits(day, range = {}) {
    const key = String((day && day.date) || '');
    if (range.joinKey && key < range.joinKey) return 0;
    if (range.resignKey && key > range.resignKey) return 0;
    const units = leaveDeductionUnits(day);
    if (!units) return 0;
    const hasApprovedLeave = ((day && day.record) || []).some(
        (rr) => rr.adjustmentType === '系統請假記錄' && rr.audit === 'v');
    if (!hasApprovedLeave && range.todayKey && key >= range.todayKey) return 0;
    return units;
}

/**
 * 一個員工一個月的薪資結算（純函式）。
 *
 * @param {Object} employee  員工薪資設定（salaryType / monthlySalary / hourlyRate / laborInsuranceGrade …）
 * @param {Object} sum       aggregateMonthLaborStats 的結果
 * @param {Array}  fullDays  fillMonthDays 的結果（整月每日，含 laborStats）
 * @param {{year:number, todayKey?:string, joinKey?:string, resignKey?:string}} opts
 *        year = 薪資所屬年度（決定勞保費率與分級表）
 * @returns {Object} 各項金額；grossTotal = 應發、totalDed = 應扣合計、netPay = 實領；
 *          notEmployedMonth = 整個月都不在職（本薪與固定扣款皆 0）；
 *          notEmployedWorkdays = 不在職的平日天數（月中到職 / 離職的本薪**沒有**折算，僅供提醒）
 */
function calcMonthlyPayroll(employee, sum, fullDays, opts = {}) {
    const emp = employee || {};
    const s = sum || {};
    const year = opts.year;
    const R = LABOR_CONSTANTS.OT_RATE;
    const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

    const salaryType = emp.salaryType || 'monthly';
    const monthlySalary = Number(emp.monthlySalary || 0);
    const hourlyRate = salaryType === 'hourly' ? Number(emp.hourlyRate || 0) : monthlyToHourly(monthlySalary);

    const otRates = {
        plain1: r2(hourlyRate * R.WORKDAY_1), plain2: r2(hourlyRate * R.WORKDAY_2),
        rest1: r2(hourlyRate * R.REST_1), rest2: r2(hourlyRate * R.REST_2), rest3: r2(hourlyRate * R.REST_3),
        regular: r2(hourlyRate * R.REGULAR),
        public1: r2(hourlyRate * R.PUBLIC_1), public2: r2(hourlyRate * R.PUBLIC_2),
    };
    const pay = {
        ot1: r2((s.ot1 || 0) * otRates.plain1),
        ot2: r2((s.ot2 || 0) * otRates.plain2),
        rest_ot1: r2((s.rest_ot1 || 0) * otRates.rest1),
        rest_ot2: r2((s.rest_ot2 || 0) * otRates.rest2),
        rest_ot3: r2((s.rest_ot3 || 0) * otRates.rest3),
        regular_ot: r2((s.regular_ot || 0) * hourlyRate * R.REGULAR),
        public_ot1: r2((s.public_ot1 || 0) * otRates.public1),
        public_ot2: r2((s.public_ot2 || 0) * otRates.public2),
    };
    const otTotal = Object.values(pay).reduce((a, b) => a + b, 0);

    const regularDays = Math.round((s.regular_base || 0) / 8);
    const publicDays = Math.round((s.public_base || 0) / 8);
    const regularBasePay = (s.regular_base || 0) * hourlyRate;
    const regularCompPay = (s.regular_comp || 0) * hourlyRate;
    const publicBasePay = (s.public_base || 0) * hourlyRate;
    // E2：整個月都不在職（該月最後一天早於到職日，或該月第一天晚於離職日）
    //   → 月薪制本薪 0；勞健保 / 勞退 / 住宿費等「在職才有」的固定扣款也不扣。
    //   月中到職 / 離職不在這裡折算（算法待定），只回 notEmployedWorkdays 供提醒。
    const dayKeys = (fullDays || []).map((day) => String((day && day.date) || '')).filter(Boolean).sort();
    const firstKey = dayKeys[0] || '';
    const lastKey = dayKeys[dayKeys.length - 1] || '';
    const notEmployedMonth = !!(firstKey && (
        (opts.joinKey && lastKey < opts.joinKey) || (opts.resignKey && firstKey > opts.resignKey)));
    // 應發本薪（月薪制：固定月薪；時薪制：normal 段 × 時薪）
    const basePay = salaryType === 'monthly'
        ? (notEmployedMonth ? 0 : monthlySalary)
        : Math.round((s.normal || 0) * hourlyRate);
    const grossTotal = Math.round(basePay + regularBasePay + regularCompPay + publicBasePay + otTotal);

    // 扣繳：customInsuredSalary > 0 時覆寫分級表；分級表與費率依「薪資所屬年度」
    const customInsured = Number(emp.customInsuredSalary || 0);
    const insuredSalary = notEmployedMonth ? 0
        : (customInsured > 0 ? customInsured : insuredSalaryForGrade(emp.laborInsuranceGrade, year));
    const pensionRate = emp.hasLaborPension !== false ? Number(emp.laborPensionRate || 0) : 0;
    const nationality = emp.nationality === 'foreign' ? 'foreign' : 'taiwanese';
    const ded = insuredSalary > 0
        ? calcEmployeeDeductions(insuredSalary, pensionRate, { nationality, year })
        : { labor: 0, health: 0, pension: 0, total: 0 };
    const housingDed = notEmployedMonth ? 0 : Math.max(0, Number(emp.housingExpense || 0));
    const incomeTaxRate = Math.max(0, Math.min(30, Number(emp.incomeTaxRate || 0)));

    // 缺勤 / 請假倒扣（僅月薪制；日薪 = 月薪 ÷ 30）
    const range = { todayKey: opts.todayKey, joinKey: opts.joinKey, resignKey: opts.resignKey };
    const absenceDeductDays = salaryType === 'monthly'
        ? r2((fullDays || []).reduce((acc, day) => acc + payrollDeductionUnits(day, range), 0))
        : 0;
    const absenceDed = Math.round(monthlySalary / LABOR_CONSTANTS.MONTHLY_DAYS * absenceDeductDays);
    // 不在職的平日天數（只供提醒：月中到職 / 離職的本薪沒有按比例折算）
    const notEmployedWorkdays = (fullDays || []).filter((day) => {
        const key = String((day && day.date) || '');
        const out = (range.joinKey && key < range.joinKey) || (range.resignKey && key > range.resignKey);
        return out && day.laborStats && day.laborStats.kind === 'workday';
    }).length;

    // 所得稅：基數為「應發總額 − 缺勤倒扣」，夾在 0 以上
    const taxableIncome = Math.max(0, grossTotal - absenceDed);
    const incomeTaxDed = Math.round(taxableIncome * (incomeTaxRate / 100));
    const totalDed = ded.total + housingDed + incomeTaxDed + absenceDed;
    const netPay = grossTotal - totalDed;

    return {
        salaryType, monthlySalary, hourlyRate, otRates, pay, otTotal,
        regularDays, publicDays, regularBasePay, regularCompPay, publicBasePay,
        basePay, grossTotal, insuredSalary, pensionRate, ded, housingDed, incomeTaxRate,
        absenceDeductDays, absenceDed, notEmployedWorkdays, notEmployedMonth,
        taxableIncome, incomeTaxDed, totalDed, netPay,
    };
}

/**
 * 檢查休息時段清單：結束要晚於開始、彼此不可重疊。
 * @param {Array<{name,start,end}>} breaks
 * @returns {null|{code:'MISSING'|'END_BEFORE_START'|'OVERLAP', index:number, other?:number}}
 *          第一個問題（index / other 為 0-based 列號）；沒問題回 null
 */
function findBreakTimeProblem(breaks) {
    const list = breaks || [];
    const mins = list.map((b) => ({ s: _toMinutes(b && b.start), e: _toMinutes(b && b.end) }));
    for (let i = 0; i < mins.length; i++) {
        if (mins[i].s == null || mins[i].e == null) return { code: 'MISSING', index: i };
        if (mins[i].e <= mins[i].s) return { code: 'END_BEFORE_START', index: i };
    }
    for (let i = 0; i < mins.length; i++) {
        for (let j = 0; j < i; j++) {
            if (mins[i].s < mins[j].e && mins[j].s < mins[i].e) return { code: 'OVERLAP', index: i, other: j };
        }
    }
    return null;
}

// 暴露給瀏覽器全域
if (typeof window !== 'undefined') {
    window.fillMonthDays = fillMonthDays;
    window.payrollDeductionUnits = payrollDeductionUnits;
    window.calcMonthlyPayroll = calcMonthlyPayroll;
    window.findBreakTimeProblem = findBreakTimeProblem;
    window.calcWorkHours = calcWorkHours;
    window.calcWorkHoursFromShifts = calcWorkHoursFromShifts;
    window.estimateShiftStart = estimateShiftStart;
    window.estimateShiftEnd = estimateShiftEnd;
    // 對外公開：admin 顯示「計薪時間」時必須用與計算同一套配對，否則遇到
    // 誤觸打卡（上班→下班→下班）兩邊會配出不同班次，顯示與工時對不上。
    window.pairShiftRanges = _pairShiftRanges;
    window.enrichDayWithLaborStats = enrichDayWithLaborStats;
    window.leaveDeductionUnits = leaveDeductionUnits;
    window.aggregateMonthLaborStats = aggregateMonthLaborStats;
    window.monthlyToHourly = monthlyToHourly;
    window.LABOR_INSURANCE_GRADES = LABOR_INSURANCE_GRADES;
    window.LABOR_CONSTANTS = LABOR_CONSTANTS;
    window.laborYearConfig = laborYearConfig;
    window.laborGradesForYear = laborGradesForYear;
    window.insuredSalaryForGrade = insuredSalaryForGrade;
    window.gradeCodeForSalary = gradeCodeForSalary;
    window.inferGradeFromSalary = inferGradeFromSalary;
    window.calcEmployeeDeductions = calcEmployeeDeductions;
}


if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        calcWorkHours,
        calcWorkHoursFromShifts,
        estimateShiftStart,
        estimateShiftEnd,
        _pairShiftRanges,
        enrichDayWithLaborStats,
        leaveDeductionUnits,
        aggregateMonthLaborStats,
        monthlyToHourly,
        LABOR_INSURANCE_GRADES,
        inferGradeFromSalary,
        calcEmployeeDeductions,
        LABOR_YEARLY,
        laborYearConfig,
        laborGradesForYear,
        insuredSalaryForGrade,
        gradeCodeForSalary,
        LABOR_CONSTANTS,
        fillMonthDays,
        payrollDeductionUnits,
        calcMonthlyPayroll,
        findBreakTimeProblem,
    };
}
