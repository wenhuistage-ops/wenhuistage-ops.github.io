/**
 * updateAttendanceAsAdmin — 管理員通用修改 attendance（任何類型）
 *
 * 用途：admin 月曆 → 詳情卡每筆 record 旁的「編輯」按鈕，可修改任何
 *      attendance doc 的 timestamp / type / note / audit / locationName。
 *      不論該 doc 是 員工補卡 / Admin 代補卡 / 系統虛擬卡 / 請假記錄 / 一般打卡。
 *
 * 安全：
 *   - verifyAdmin（必須是「管理員」dept 或具備 admin role）
 *   - 不限 ownership、audit、adjustmentType；admin 全權
 *   - 記 editedByAdmin / editedAt 審計軌跡，方便追溯
 *
 * 流程：
 *   1. verifyAdmin
 *   2. 讀目標 doc，取舊 userId + 舊 timestamp（用於跨月聚合重算）
 *   3. update 指定欄位（缺欄位的不動）
 *   4. 失效 cache + applyEventToMonthly（若跨月則兩個月份都跑）
 *
 * 前端：
 *   callApifetch({
 *     action: 'updateAttendanceAsAdmin',
 *     id,
 *     timestamp?: ISO string,
 *     type?: '上班' | '下班' | '...',
 *     note?: string,
 *     audit?: '?' | 'v' | 'x',
 *     locationName?: string,
 *   })
 *
 * 回傳：
 *   成功：{ ok: true, code: 'UPDATE_ATTENDANCE_SUCCESS' }
 *   失敗：'ERR_NOT_FOUND' | 'ERR_NO_PERMISSION' | 'ERR_INVALID_DATETIME' | 'ERR_NO_FIELDS_TO_UPDATE'
 *         | 'ERR_PUNCH_TIME_FUTURE' | 'ERR_LEAVE_DUPLICATE'
 */

"use strict";

const admin = require("firebase-admin");
const { onCall } = require("firebase-functions/v2/https");
const {
  db,
  COLLECTIONS,
  verifyAdmin,
  clampText,
  isValidDocId,
  isValidPunchType,
  isReasonableAttendanceDate,
  checkMakeupTime,
  hasActiveLeave,
  adminLeaveEditNeedsCheck,
  CORS_ORIGINS,
} = require("./_helpers");
const {
  applyEventToMonthly,
  invalidateMonthlyCacheForDate,
  taipeiDayBounds,
} = require("./_attendance");

const VALID_AUDIT = new Set(["?", "v", "x"]);

module.exports = onCall(
  { region: "asia-southeast1", cors: CORS_ORIGINS },
  async (request) => {
    const sessionToken = request.data?.sessionToken || request.data?.token;
    const auth = await verifyAdmin(sessionToken);
    if (!auth.ok) return { ok: false, code: auth.code };

    const id = String(request.data?.id || "").trim();
    if (!id) return { ok: false, code: "ERR_MISSING_ID", msg: "缺少 attendance id" };
    // B-L9：docId 未驗字元就 .doc()，含 '/' 直接 500
    if (!isValidDocId(id)) {
      return { ok: false, code: "ERR_MISSING_ID", msg: "attendance id 格式不正確" };
    }

    const ref = db.collection(COLLECTIONS.ATTENDANCE).doc(id);
    const snap = await ref.get();
    if (!snap.exists) {
      return { ok: false, code: "ERR_NOT_FOUND", msg: "attendance 紀錄不存在" };
    }
    const old = snap.data();

    // 收集要更新的欄位
    const updateData = {
      editedByAdmin: auth.user?.userId || "",
      editedAt: admin.firestore.FieldValue.serverTimestamp(),
    };

    // timestamp
    let newDate = null;
    if (request.data?.timestamp !== undefined) {
      newDate = new Date(request.data.timestamp);
      // B-M5：只驗 isNaN 不夠。年份 9999 之類的極端值會為遠期月份建立
      // attendanceMonthly 聚合 doc（每個新月 ~50 reads）。
      if (!isReasonableAttendanceDate(newDate)) {
        return { ok: false, code: "ERR_INVALID_DATETIME" };
      }
      // F1：打卡／補卡的時間不可改到未來（假單可以是未來日期）
      if (old.adjustmentType !== "系統請假記錄") {
        const timeErr = checkMakeupTime(newDate, { isAdmin: true });
        if (timeErr) return { ok: false, code: timeErr.code };
      }
      updateData.timestamp = admin.firestore.Timestamp.fromDate(newDate);
    }

    // type
    if (request.data?.type !== undefined && request.data.type !== "") {
      if (!isValidPunchType(request.data.type)) {
        return {
          ok: false,
          code: "ERR_INVALID_TYPE",
          msg: "type 只能為 '上班' 或 '下班'",
        };
      }
      updateData.type = request.data.type;
    }

    // note（admin 改 note 不強制 prefix tag — 完全替換）
    // B-M5：clampText 截 500 字。900KB 的 note 會把聚合 doc 撐過 Firestore
    // 1MiB 上限，該員工整月月曆從此 500。
    if (request.data?.note !== undefined) {
      updateData.note = clampText(request.data.note);
    }

    // audit
    if (request.data?.audit !== undefined && request.data.audit !== "") {
      if (!VALID_AUDIT.has(request.data.audit)) {
        return {
          ok: false,
          code: "ERR_INVALID_AUDIT",
          msg: "audit 只能為 '?' / 'v' / 'x'",
        };
      }
      updateData.audit = request.data.audit;
      // 若改為 v 或 x，補上 reviewedAt / reviewedBy
      if (request.data.audit === "v" || request.data.audit === "x") {
        updateData.reviewedAt = admin.firestore.FieldValue.serverTimestamp();
        updateData.reviewedBy = `admin:${auth.user?.userId || ""}`;
      }
    }

    // locationName
    if (request.data?.locationName !== undefined) {
      updateData.locationName = clampText(request.data.locationName); // B-M5：同上，限長
    }

    // 至少一個欄位要更新（除 editedByAdmin / editedAt）
    const userFieldCount = Object.keys(updateData).filter(
      (k) => k !== "editedByAdmin" && k !== "editedAt"
    ).length;
    if (userFieldCount === 0) {
      return {
        ok: false,
        code: "ERR_NO_FIELDS_TO_UPDATE",
        msg: "沒有指定要更新的欄位",
      };
    }

    const oldDate = old.timestamp?.toDate?.() || old.timestamp;
    const targetUserId = old.userId;

    // F2：把已退回的假單改回待審／已核准（或改日期）時，同日不可已有別張有效假單。
    // ponytail: 檢查與寫入沒包 transaction；只有管理員手動操作，併發機率極低。
    if (
      old.adjustmentType === "系統請假記錄" && targetUserId &&
      adminLeaveEditNeedsCheck(old.audit, updateData.audit, !!newDate)
    ) {
      const { dayStart, dayEnd } = taipeiDayBounds(newDate || oldDate);
      const daySnap = await db
        .collection(COLLECTIONS.ATTENDANCE)
        .where("userId", "==", targetUserId)
        .where("timestamp", ">=", dayStart)
        .where("timestamp", "<", dayEnd)
        .get();
      const others = daySnap.docs.filter((doc) => doc.id !== id).map((doc) => doc.data());
      if (hasActiveLeave(others)) return { ok: false, code: "ERR_LEAVE_DUPLICATE" };
    }

    await ref.update(updateData);

    // 失效 cache + applyEventToMonthly（跨月則兩個月份都跑）
    if (oldDate && targetUserId) {
      invalidateMonthlyCacheForDate(oldDate, targetUserId);
    }
    if (newDate && targetUserId) {
      invalidateMonthlyCacheForDate(newDate, targetUserId);
    }

    try {
      // 2026-06-10 修正：applyEventToMonthly 是「按日」增量重算。
      // 舊日期永遠重算；新日期只要與舊日期不是同一天（台北時區）也要重算
      // —— 舊版只在「跨月」才重算新日期，同月內改日（5/10→5/20）會漏掉
      // 新日期，該筆紀錄在月曆上消失。
      const taipeiDayKey = (d) =>
        new Date(d.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
      if (oldDate && targetUserId) {
        await applyEventToMonthly(targetUserId, oldDate);
      }
      if (newDate && targetUserId &&
          (!oldDate || taipeiDayKey(oldDate) !== taipeiDayKey(newDate))) {
        await applyEventToMonthly(targetUserId, newDate);
      }
    } catch (err) {
      console.error(
        `applyEventToMonthly 失敗 user=${targetUserId} (updateAttendanceAsAdmin):`,
        err?.message
      );
    }

    console.log(
      `[admin-edit] doc=${id} target=${targetUserId?.slice?.(0, 8)} ` +
        `by=${auth.user?.userId?.slice?.(0, 8)} fields=${userFieldCount}`
    );

    return {
      ok: true,
      code: "UPDATE_ATTENDANCE_SUCCESS",
      id,
    };
  }
);
