/**
 * adjustPunch — 補打卡申請
 * 對應 GS：Handlers.gs handleAdjustPunch + DbOperations.gs punchAdjusted
 */

const { onCall } = require("firebase-functions/v2/https");
const {
  admin,
  db,
  COLLECTIONS,
  verifySession,
  clampText,
  MAKEUP_REASONS,
  makeupReasonLabel,
  formatMakeupNote,
  validateCoordinates,
  isReasonableAttendanceDate,
  checkMakeupTime,
  notifyAdmins,
  LINE_CHANNEL_ACCESS_TOKEN,
  CORS_ORIGINS,
} = require("./_helpers");
const { invalidateMonthlyCacheForDate, applyEventToMonthly } = require("./_attendance");
const { buildAdjustReviewCard } = require("./_review");

module.exports = onCall(
  {
    region: "asia-southeast1",
    cors: CORS_ORIGINS,
    secrets: [LINE_CHANNEL_ACCESS_TOKEN],
  },
  async (request) => {
    const sessionToken = request.data?.sessionToken || request.data?.token;
    const { type, lat, lng, note, datetime, reason } = request.data || {};

    // type 白名單：員工端補打卡只能是上下班，不得偽造 '請假'/'休假' 類型紀錄
    if (!["上班", "下班"].includes(type)) {
      return { ok: false, code: "ERR_INVALID_PUNCH_TYPE" };
    }
    // 補卡原因：固定代碼白名單（phone / forgot / gps / network / app / other）。
    // 舊版前端不帶 reason，仍接受；帶了就必須是合法代碼。
    const reasonCode = reason === undefined || reason === null || reason === "" ? "" : String(reason);
    if (reasonCode && !MAKEUP_REASONS[reasonCode]) {
      return { ok: false, code: "ERR_INVALID_MAKEUP_REASON" };
    }

    const session = await verifySession(sessionToken);
    if (!session.ok) return { ok: false, code: session.code };

    const user = session.user;
    const punchDate = datetime ? new Date(datetime) : new Date();
    if (!isReasonableAttendanceDate(punchDate)) {
      return { ok: false, code: "ERR_INVALID_DATETIME" };
    }
    // C2：補卡時間不可晚於現在（容許 5 分鐘）、不可早於 45 天前（與前端同規則）
    const timeErr = checkMakeupTime(punchDate);
    if (timeErr) return { ok: false, ...timeErr };

    // 補打卡座標僅供記錄（不做地理圍欄），但仍須驗證避免 NaN/Infinity 汙染紀錄
    let vLat = null;
    let vLng = null;
    if (lat !== undefined && lng !== undefined) {
      const v = validateCoordinates(lat, lng);
      if (v.valid) {
        vLat = v.lat;
        vLng = v.lng;
      }
    }

    const applicationTime = new Date();
    // 2026-05-15：在 note 加 [員工補卡] prefix，UI / Firestore Console 一眼能識別來源
    // 2026-10-13：原因代碼轉中文標籤一起寫進 note（`[員工補卡] 手機異常｜iOS/LINE`），
    // 另存 makeupReason 代碼欄位，之後要做多語顯示或統計不必解析字串
    const noteWithTag = formatMakeupNote(reasonCode, note);
    const docRef = await db.collection(COLLECTIONS.ATTENDANCE).add({
      timestamp: admin.firestore.Timestamp.fromDate(punchDate),
      userId: user.userId,
      dept: user.dept || "",
      name: user.name || "",
      type,
      lat: vLat,
      lng: vLng,
      coords: `申請時間: ${applicationTime.toISOString()}`,
      locationName: "", // 補打卡不填地點
      note: noteWithTag,
      makeupReason: reasonCode,
      audit: "?", // 待審核
      adjustmentType: "補打卡",
      applicationTime: admin.firestore.Timestamp.fromDate(applicationTime),
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    invalidateMonthlyCacheForDate(punchDate, user.userId);

    // Phase 1 shadow write：同步聚合 attendanceMonthly（補打卡的目標日期所在月）
    try {
      await applyEventToMonthly(user.userId, punchDate);
    } catch (err) {
      console.error(
        `applyEventToMonthly 失敗 user=${user.userId} (adjustPunch):`,
        err?.message
      );
    }

    // 通知管理員：Flex 卡片，可直接在 LINE 上按核准 / 退回（lineWebhook 處理）
    // C8：等它送完再回應（不 await 會漏送）；失敗只記 log，不影響申請結果
    try {
      await notifyAdmins(
        buildAdjustReviewCard({
          id: docRef.id,
          name: user.name || "",
          dept: user.dept || "",
          type,
          punchDate,
          applicationTime,
          reason: makeupReasonLabel(reasonCode),
          note: note ? clampText(note) : "",
        }),
        LINE_CHANNEL_ACCESS_TOKEN.value(),
        { excludeUserId: user.userId } // 管理員自己的申請不能自己審（B-L7），不發給他
      );
    } catch (err) {
      console.error("adjustPunch notifyAdmins 失敗:", err?.message);
    }

    return { ok: true, code: "ADJUST_PUNCH_SUCCESS", params: { type: type || "" } };
  }
);
