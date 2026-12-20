/**
 * updateAdjustRequest — 員工修改自己尚未通過的補卡申請
 *
 * 用途：員工在「我的申請」頁面，對 audit='?' 的補卡申請修改 datetime / note。
 *
 * 安全條件（白名單）：
 *   1. attendance.userId === session.user.userId（只能改自己的）
 *   2. attendance.audit === '?'（已核准 'v' / 已退回 'x' 都不允許改）
 *   3. attendance.adjustmentType === '補打卡'（不允許改一般打卡 / 系統虛擬卡 / 請假）
 *
 * 流程：
 *   1. verifySession
 *   2. 讀目標 doc，驗 ownership + audit='?' + adjustmentType='補打卡'
 *   3. update timestamp 與 note（保留 [員工補卡] prefix）
 *      （2、3 在同一個 transaction：避免管理員剛核准、員工這邊又把時間改掉）
 *   4. 呼叫 applyEventToMonthly 同步聚合
 *
 * 前端呼叫：
 *   callApifetch({ action: 'updateAdjustRequest', id, datetime, note? })
 *
 * 回傳：
 *   成功：{ ok: true, code: 'UPDATE_ADJUST_REQUEST_SUCCESS' }
 *   失敗：{ ok: false, code: 'ERR_NOT_FOUND' | 'ERR_NO_PERMISSION' |
 *           'ERR_ALREADY_REVIEWED' | 'ERR_NOT_ADJUSTMENT' | 'ERR_INVALID_DATETIME' |
 *           'ERR_PUNCH_TIME_FUTURE' | 'ERR_MAKEUP_OUT_OF_WINDOW' }
 */

"use strict";

const admin = require("firebase-admin");
const { onCall } = require("firebase-functions/v2/https");
const {
  db,
  COLLECTIONS,
  verifySession,
  clampText,
  MAKEUP_REASONS,
  makeupReasonLabel,
  formatMakeupNote,
  isReasonableAttendanceDate,
  checkMakeupTime,
  ownPendingRequestError,
  isValidDocId,
  notifyAdmins,
  LINE_CHANNEL_ACCESS_TOKEN,
  CORS_ORIGINS,
} = require("./_helpers");
const { applyEventToMonthly, invalidateMonthlyCacheForDate } = require("./_attendance");
const { buildAdjustReviewCard } = require("./_review");

module.exports = onCall(
  { region: "asia-southeast1", cors: CORS_ORIGINS, secrets: [LINE_CHANNEL_ACCESS_TOKEN] },
  async (request) => {
    const sessionToken = request.data?.sessionToken || request.data?.token;
    const session = await verifySession(sessionToken);
    if (!session.ok) return { ok: false, code: session.code };

    const id = String(request.data?.id || "").trim();
    const datetime = request.data?.datetime;
    // 與 punch/adjustPunch/submitLeave 同樣截斷：漏這條路徑就能繞過 clampText
    // 把超長 note 寫進聚合 doc 撐爆 1MiB 上限
    const rawNote = clampText(request.data?.note);
    // 補卡原因代碼：沒帶（舊前端 / 我的申請編輯框）就沿用原紀錄的 makeupReason
    const reasonInput = request.data?.reason;
    const reasonGiven = !(reasonInput === undefined || reasonInput === null || reasonInput === "");
    if (reasonGiven && !MAKEUP_REASONS[String(reasonInput)]) {
      return { ok: false, code: "ERR_INVALID_MAKEUP_REASON" };
    }

    if (!id) return { ok: false, code: "ERR_MISSING_ID", msg: "缺少申請 id" };
    // B-L9：docId 未驗字元就 .doc()，含 '/' 直接 500
    if (!isValidDocId(id)) return { ok: false, code: "ERR_MISSING_ID", msg: "申請 id 格式不正確" };
    if (!datetime) return { ok: false, code: "ERR_INVALID_DATETIME", msg: "缺少 datetime" };

    const newDate = new Date(datetime);
    if (!isReasonableAttendanceDate(newDate)) {
      return { ok: false, code: "ERR_INVALID_DATETIME" };
    }
    // C2：補卡時間不可晚於現在（容許 5 分鐘）、不可早於 45 天前（與 adjustPunch 同規則）
    const timeErr = checkMakeupTime(newDate);
    if (timeErr) return { ok: false, ...timeErr };

    const ref = db.collection(COLLECTIONS.ATTENDANCE).doc(id);

    // C9：檢查與寫入包在同一個 transaction（與 _review.js reviewRequest 同一做法）。
    // 舊版先 get 再 update，管理員若剛好在中間核准，員工這邊的 update 會把
    // 「已核准」的補卡時間改掉（核准的是 A 時間，實際存的是 B 時間）。
    // 條件：① 自己的 ② 仍待審 ③ 是補打卡（不能改請假 / 一般打卡 / 虛擬卡）
    let data;
    let reasonCode = "";
    try {
      data = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const d = snap.exists ? snap.data() : null;
        const errCode = ownPendingRequestError(d, session.user.userId);
        if (errCode) throw { _code: errCode };
        // 保留 [員工補卡] prefix 與原因標籤，使用者送過來的 note 是新內容
        reasonCode = reasonGiven ? String(reasonInput) : String(d.makeupReason || "");
        tx.update(ref, {
          timestamp: admin.firestore.Timestamp.fromDate(newDate),
          note: formatMakeupNote(reasonCode, rawNote),
          makeupReason: reasonCode,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return d;
      });
    } catch (e) {
      if (e && e._code) return { ok: false, code: e._code };
      throw e;
    }

    // 同步聚合：舊日期與新日期的 cache 都要失效
    const oldPunchDate = data.timestamp?.toDate?.() || data.timestamp;

    // 失效兩個月份的 cache（舊 + 新）並觸發聚合重算
    if (oldPunchDate) invalidateMonthlyCacheForDate(oldPunchDate, session.user.userId);
    invalidateMonthlyCacheForDate(newDate, session.user.userId);

    try {
      // 2026-06-10 修正：applyEventToMonthly 是「按日」增量重算。
      // 只要新舊日期不是同一天（台北時區），兩天都要重算 —— 否則舊日期的
      // 聚合會殘留已搬走的紀錄（舊版只在「跨月」才重算舊日期，同月改日 /
      // 跨年同月都會漏）。
      const taipeiDayKey = (d) =>
        new Date(d.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
      if (oldPunchDate && taipeiDayKey(oldPunchDate) !== taipeiDayKey(newDate)) {
        await applyEventToMonthly(session.user.userId, oldPunchDate);
      }
      await applyEventToMonthly(session.user.userId, newDate);
    } catch (err) {
      console.error(
        `applyEventToMonthly 失敗 user=${session.user.userId} (updateAdjustRequest):`,
        err?.message
      );
    }

    // 管理員手上的舊卡片 ts 已對不上（按了會被擋），補發一張新卡片才能在 LINE 上審
    try {
      await notifyAdmins(
        buildAdjustReviewCard({
          id,
          name: session.user.name || data.name || "",
          dept: session.user.dept || data.dept || "",
          type: data.type,
          punchDate: newDate,
          applicationTime: data.applicationTime?.toDate?.() || newDate,
          reason: makeupReasonLabel(reasonCode),
          note: rawNote,
          edited: true,
        }),
        LINE_CHANNEL_ACCESS_TOKEN.value(),
        { excludeUserId: session.user.userId } // 管理員自己的申請不能自己審（B-L7），不發給他
      );
    } catch (err) {
      console.error("updateAdjustRequest notifyAdmins 失敗:", err?.message);
    }

    console.log(
      `[adjust-update] id=${id} user=${session.user.userId.slice(0, 8)} ` +
        `oldTs=${oldPunchDate?.toISOString?.()} newTs=${newDate.toISOString()}`
    );

    return {
      ok: true,
      code: "UPDATE_ADJUST_REQUEST_SUCCESS",
      id,
    };
  }
);
