/**
 * deleteAdjustRequest — 員工取消（刪除）自己尚未審核的申請：補卡，或請假／休假單（C6）
 *
 * 用途：員工在「我的申請」頁面，對 audit='?' 的申請整筆刪除（取消申請）。
 *
 * 安全條件（白名單，判斷在 _helpers.js ownPendingRequestError）：
 *   1. attendance.userId === session.user.userId
 *   2. attendance.audit === '?'（已核准 / 已退回都不可刪）
 *   3. attendance.adjustmentType === '補打卡' 或 '系統請假記錄'
 *      （一般打卡、系統虛擬卡不可刪）
 *
 * 病假證明照片存在同一份 attendance doc 的 proofPhoto 欄位（見 submitLeave.js），
 * 刪掉 doc 照片就一起清掉，沒有另外的 Storage 檔案要處理。
 *
 * 流程：
 *   1. verifySession
 *   2. transaction：讀目標 doc → 驗 ownership + audit + adjustmentType → delete
 *      （C9：避免管理員剛核准、這邊又把已核准的紀錄刪掉）
 *   3. 呼叫 applyEventToMonthly 同步聚合（少一筆 → 該日 reason 退回原狀）
 *
 * 前端：
 *   callApifetch({ action: 'deleteAdjustRequest', id })
 *
 * 回傳：
 *   成功：{ ok: true, code: 'DELETE_ADJUST_REQUEST_SUCCESS' }
 *   失敗：'ERR_NOT_FOUND' | 'ERR_NO_PERMISSION' | 'ERR_ALREADY_REVIEWED' | 'ERR_NOT_ADJUSTMENT'
 */

"use strict";

const { onCall } = require("firebase-functions/v2/https");
const {
  CORS_ORIGINS,
  db,
  COLLECTIONS,
  verifySession,
  isValidDocId,
  ownPendingRequestError,
} = require("./_helpers");
const { applyEventToMonthly, invalidateMonthlyCacheForDate } = require("./_attendance");

module.exports = onCall(
  { region: "asia-southeast1", cors: CORS_ORIGINS },
  async (request) => {
    const sessionToken = request.data?.sessionToken || request.data?.token;
    const session = await verifySession(sessionToken);
    if (!session.ok) return { ok: false, code: session.code };

    const id = String(request.data?.id || "").trim();
    if (!id) return { ok: false, code: "ERR_MISSING_ID", msg: "缺少申請 id" };
    // B-L9：docId 未驗字元就 .doc()，含 '/' 直接 500
    if (!isValidDocId(id)) return { ok: false, code: "ERR_MISSING_ID", msg: "申請 id 格式不正確" };

    const ref = db.collection(COLLECTIONS.ATTENDANCE).doc(id);
    let data;
    try {
      data = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const d = snap.exists ? snap.data() : null;
        const errCode = ownPendingRequestError(d, session.user.userId, { allowLeave: true });
        if (errCode) throw { _code: errCode };
        tx.delete(ref);
        return d;
      });
    } catch (e) {
      if (e && e._code) return { ok: false, code: e._code };
      throw e;
    }

    const punchDate = data.timestamp?.toDate?.() || data.timestamp;

    if (punchDate) {
      invalidateMonthlyCacheForDate(punchDate, session.user.userId);
      try {
        await applyEventToMonthly(session.user.userId, punchDate);
      } catch (err) {
        console.error(
          `applyEventToMonthly 失敗 user=${session.user.userId} (deleteAdjustRequest):`,
          err?.message
        );
      }
    }

    console.log(
      `[adjust-delete] id=${id} user=${session.user.userId.slice(0, 8)} ` +
        `ts=${punchDate?.toISOString?.()} type=${data.type} kind=${data.adjustmentType}`
    );

    return {
      ok: true,
      code: "DELETE_ADJUST_REQUEST_SUCCESS",
      deletedId: id,
    };
  }
);
