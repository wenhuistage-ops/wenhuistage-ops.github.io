/**
 * 共用 helper
 *
 * - Firebase Admin 單例初始化
 * - LINE OAuth / Messaging secrets 宣告
 * - session token 驗證、管理員驗證
 * - 座標驗證、GPS 距離計算（Haversine）
 * - 集合名稱常數
 */

const crypto = require("crypto");
const admin = require("firebase-admin");
const { getFirestore } = require("firebase-admin/firestore");
const { defineSecret } = require("firebase-functions/params");

if (!admin.apps.length) {
  admin.initializeApp();
}

// 明確使用 'default'（asia-east1）資料庫——非 SDK 預設的 (default) nam5
// 之所以指定，是因為專案中同時存在兩個 database：
//   - (default) 在 nam5（自動建立的標準 default）
//   - default 在 asia-east1（使用者手動建立、距離台灣近）
// 為避免 SDK routing 不確定性造成 NOT_FOUND，全部明確指 'default'
const FIRESTORE_DATABASE_ID = "default";
const db = getFirestore(admin.app(), FIRESTORE_DATABASE_ID);

// LINE secrets — 部署前需執行：
//   firebase functions:secrets:set LINE_CHANNEL_ID
//   firebase functions:secrets:set LINE_CHANNEL_SECRET
//   firebase functions:secrets:set LINE_CHANNEL_ACCESS_TOKEN
const LINE_CHANNEL_ID = defineSecret("LINE_CHANNEL_ID");
const LINE_CHANNEL_SECRET = defineSecret("LINE_CHANNEL_SECRET");
const LINE_CHANNEL_ACCESS_TOKEN = defineSecret("LINE_CHANNEL_ACCESS_TOKEN");
// Messaging API channel 的 secret（≠ 上面 LINE Login 的 LINE_CHANNEL_SECRET），
// 只給 lineWebhook 驗簽章用：firebase functions:secrets:set LINE_MESSAGING_CHANNEL_SECRET
const LINE_MESSAGING_CHANNEL_SECRET = defineSecret("LINE_MESSAGING_CHANNEL_SECRET");

// LINE OAuth 預設回跳（可由前端參數覆寫，但須通過白名單）
const DEFAULT_LINE_REDIRECT_URL = "https://wenhuistage-ops.github.io/";

/**
 * 回跳網址白名單。前端可傳 redirectUrl，但只接受正式站與本機開發，
 * 避免攻擊者把 LINE authorization code 導向自己控制的已登記回跳頁（授權碼竊取）。
 * 不在白名單即回退為 DEFAULT_LINE_REDIRECT_URL。
 */
function safeRedirectUrl(url) {
  if (typeof url !== "string") return DEFAULT_LINE_REDIRECT_URL;
  // 用 URL 解析後比對 origin，避免 startsWith 被 `github.io.evil.com` / `github.io@evil.com` 繞過
  let origin = "";
  try {
    origin = new URL(url).origin;
  } catch (_) {
    return DEFAULT_LINE_REDIRECT_URL;
  }
  if (
    origin === "https://wenhuistage-ops.github.io" ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)
  ) {
    return url;
  }
  return DEFAULT_LINE_REDIRECT_URL;
}

/**
 * B-L12：onCall 的 CORS 來源白名單。
 * 原本全部端點寫 `cors:true`（等同 Access-Control-Allow-Origin: *），任何網站都能
 * 從使用者瀏覽器帶著 sessionToken 呼叫這些 API。改成明確白名單：正式站 + 本機開發。
 * 陣列元素可為字串（完全比對 origin）或 RegExp（cors 套件會用 test 比對 origin）。
 */
const CORS_ORIGINS = [
  "https://wenhuistage-ops.github.io",
  /^http:\/\/localhost(:\d+)?$/,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,
];

// 集合名稱常數（對應 GS/Constants.gs 的 SHEET_* 命名）
const COLLECTIONS = {
  EMPLOYEES: "employees",
  ATTENDANCE: "attendance",
  // 月度聚合 doc，每員工每月一筆 dailyStatus 物化視圖
  // 參考 docs/plans/Firestore-讀取最佳化-月度聚合計畫.md
  ATTENDANCE_MONTHLY: "attendanceMonthly",
  LOCATIONS: "locations",
  SESSIONS: "sessions",
  ONE_TIME_TOKENS: "oneTimeTokens",
  OAUTH_STATES: "oauthStates", // LINE OAuth state（後端一次性 CSRF 驗證，M5）
  REVIEW_REQUESTS: "reviewRequests",
  NOTIFICATION_QUEUE: "notificationQueue",
  META: "meta", // 跨實例快取版本戳（meta/locations，見 getAllLocations）
};

// session 有效期（與 GS 保持一致）。可於需要時改由環境變數讀取。
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 天

// In-process verifySession 快取（同一容器內，TTL 60 秒）
//
// 為什麼：每個 Cloud Function call 都呼叫 verifySession，導致 sessions doc + employees doc
// 共 2 reads。短時間內同一 token 多次 call（admin 切月份、員工連點）會疊加。
// Cloud Functions 容器在活躍期會重複使用，module-level Map 可在請求間共享。
//
// 取捨：
//   - 員工權限變更（dept 改成/取消管理員、status 改未啟用）最多 60 秒後生效
//   - 容器冷啟時快取空的，第一次仍要 read
//   - 失敗結果也快取（避免 token 爆破測試燒 reads）
// 正向（成功）與負向（失敗）分開快取（L3）：
// 若共用一個 FIFO 上限，攻擊者丟大量偽 token 的失敗結果會把合法成功項擠出，
// 迫使合法使用者每次多付 2 次 reads。分離後失敗快取有獨立小容量與更短 TTL，
// 無法污染成功快取。
const SESSION_CACHE = new Map(); // 成功
const SESSION_NEG_CACHE = new Map(); // 失敗
const SESSION_CACHE_TTL_MS = 60 * 1000;
const SESSION_NEG_TTL_MS = 10 * 1000;
const SESSION_CACHE_MAX = 500;
const SESSION_NEG_MAX = 200;

/**
 * B-L3：session token 以 sha256 當 doc id。
 * 明文當 doc id 時，任何能讀到 sessions collection 的人（誤設 rules、備份外流、
 * Firestore Console 截圖）就等於直接拿到可用的 token。改存雜湊後，doc 內容外流
 * 也無法反推出 token。
 *
 * 相容性：舊 session 的 doc id 仍是明文，verifySession 先查雜湊、再退回明文，
 * 既有登入者不會被強制登出（舊 doc 自然於 30 天 TTL 後由 cleanExpiredSessions 清掉）。
 */
function hashSessionToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

// session token 的合法字元（Firestore auto-id 為 [A-Za-z0-9]{20}）。
// 先擋掉含 '/' 等字元的值，避免 .doc() 直接拋錯變成 500。
const SESSION_TOKEN_RE = /^[A-Za-z0-9_-]{1,200}$/;

function _capMap(map, max) {
  if (map.size > max) map.delete(map.keys().next().value); // FIFO 淘汰最舊
}

function setSessionCache(token, result) {
  if (result.ok) {
    SESSION_CACHE.set(token, { result, expiry: Date.now() + SESSION_CACHE_TTL_MS });
    _capMap(SESSION_CACHE, SESSION_CACHE_MAX);
  } else {
    SESSION_NEG_CACHE.set(token, { result, expiry: Date.now() + SESSION_NEG_TTL_MS });
    _capMap(SESSION_NEG_CACHE, SESSION_NEG_MAX);
  }
}

/**
 * 主動失效某員工的成功 session 快取（M1）。
 * setEmployeeStatus 降權/停用/離職後呼叫，讓權限變更盡快生效。
 * 注意：只清同一容器；跨容器仍需等 60 秒 TTL 過期（warm 容器的既有取捨）。
 */
function invalidateSessionCacheByUserId(userId) {
  for (const [token, entry] of SESSION_CACHE) {
    if (entry?.result?.user?.userId === userId) SESSION_CACHE.delete(token);
  }
}

/**
 * 撤銷 session（登出）：刪 sessions doc，並把本容器快取改成失敗結果，讓同一 token 立即失效。
 * 跨容器最多再撐 60 秒（SESSION_CACHE_TTL_MS），與權限變更同一取捨。
 * token 不存在也視為成功（冪等）。
 */
async function revokeSession(sessionToken) {
  if (typeof sessionToken !== "string" || !SESSION_TOKEN_RE.test(sessionToken)) return;
  SESSION_CACHE.delete(sessionToken);
  setSessionCache(sessionToken, { ok: false, code: "ERR_SESSION_INVALID" });
  // 雜湊 doc（新）與明文 doc（舊 session）都刪，確保登出真的撤銷
  await Promise.all([
    db.collection(COLLECTIONS.SESSIONS).doc(hashSessionToken(sessionToken)).delete(),
    db.collection(COLLECTIONS.SESSIONS).doc(sessionToken).delete(),
  ]);
}

/**
 * 驗證 session token，回傳員工資料或錯誤
 *
 * @param {string} sessionToken
 * @returns {Promise<{ ok: true, user: object } | { ok: false, code: string }>}
 */
async function verifySession(sessionToken) {
  if (!sessionToken) {
    return { ok: false, code: "ERR_SESSION_MISSING" };
  }

  // 命中快取直接回（省 2 reads）——成功或失敗快取皆檢查
  const cached = SESSION_CACHE.get(sessionToken) || SESSION_NEG_CACHE.get(sessionToken);
  if (cached && cached.expiry > Date.now()) {
    return cached.result;
  }

  if (typeof sessionToken !== "string" || !SESSION_TOKEN_RE.test(sessionToken)) {
    // 非法字元直接判失敗，不讓它進 .doc()（含 '/' 會拋錯 → 500）
    const result = { ok: false, code: "ERR_SESSION_INVALID" };
    setSessionCache(sessionToken, result);
    return result;
  }

  // B-L3：先查雜湊 doc（新 session），查不到再退回明文 doc（2026-09 前發出的舊 session）。
  // 這個 fallback 讓既有登入者不會因為改雜湊而被強制登出。
  let sessionSnap = await db
    .collection(COLLECTIONS.SESSIONS)
    .doc(hashSessionToken(sessionToken))
    .get();
  if (!sessionSnap.exists) {
    sessionSnap = await db
      .collection(COLLECTIONS.SESSIONS)
      .doc(sessionToken)
      .get();
  }

  if (!sessionSnap.exists) {
    const result = { ok: false, code: "ERR_SESSION_INVALID" };
    setSessionCache(sessionToken, result);
    return result;
  }

  const session = sessionSnap.data();

  // 檢查過期
  const createdAt = session.createdAt?.toMillis?.() ?? session.createdAt ?? 0;
  if (createdAt > 0 && Date.now() - createdAt > SESSION_TTL_MS) {
    const result = { ok: false, code: "ERR_SESSION_EXPIRED" };
    setSessionCache(sessionToken, result);
    return result;
  }

  if (!session.userId) {
    const result = { ok: false, code: "ERR_SESSION_INVALID" };
    setSessionCache(sessionToken, result);
    return result;
  }

  const userSnap = await db
    .collection(COLLECTIONS.EMPLOYEES)
    .doc(session.userId)
    .get();

  if (!userSnap.exists) {
    const result = { ok: false, code: "ERR_USER_NOT_FOUND" };
    setSessionCache(sessionToken, result);
    return result;
  }

  const userData = userSnap.data();

  // 帳號狀態檢查：與 admin UI / 排程任務同一慣例——空值視為啟用（相容舊資料），
  // '未啟用'（新帳號待管理員啟用）/ '停用' / '已離職' 一律擋下。
  // 快取失敗結果，status 變更後最多 60 秒生效（見上方 SESSION_CACHE 註解）。
  if ((userData.status || "啟用") !== "啟用") {
    const result = { ok: false, code: "ERR_ACCOUNT_INACTIVE" };
    setSessionCache(sessionToken, result);
    return result;
  }

  const result = { ok: true, user: { userId: session.userId, ...userData } };
  setSessionCache(sessionToken, result);
  return result;
}

/**
 * 管理員身份檢查
 */
async function verifyAdmin(sessionToken) {
  const res = await verifySession(sessionToken);
  if (!res.ok) return res;
  if (res.user.dept !== "管理員") {
    return { ok: false, code: "ERR_NO_PERMISSION" };
  }
  return res;
}

// ===================================
// 輸入驗證
// ===================================

// B-M1：可接受的月份下界。系統 2020 年前無資料，早於此一律拒絕。
const MIN_VALID_MONTH = "2020-01";

/**
 * 可接受的月份上界 = 台北時區「這個月 + 1 個月」。
 * 允許多一個月是為了跨月操作（月底排班預先補卡 / 下月月曆）。
 */
function maxValidMonth() {
  const t = new Date(Date.now() + TAIPEI_OFFSET_MS);
  let y = t.getUTCFullYear();
  let m = t.getUTCMonth() + 2; // getUTCMonth() 0-based，+1 變 1-based，再 +1 個月
  if (m > 12) {
    m -= 12;
    y += 1;
  }
  return `${y}-${String(m).padStart(2, "0")}`;
}

/**
 * 驗證月份參數（YYYY-MM）的格式與範圍。
 * month 會被拼進 attendanceMonthly 的 doc id（`${userId}_${month}`），
 * 垃圾字串會產生垃圾聚合 doc、含 '/' 會直接 500，故所有接收 month 的端點都須先驗。
 */
function isValidMonth(month) {
  if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return false;
  // B-M1：只驗格式不夠。0001-01～9999-12 都能通過，任何登入員工可迴圈灌爆
  // attendanceMonthly（每個新月份一個 doc + 一次 ~50 reads 的 lazy 重算）。
  // 'YYYY-MM' 定長格式可直接字串比較。
  return month >= MIN_VALID_MONTH && month <= maxValidMonth();
}

/**
 * B-M5：打卡 type 白名單。原本各檔各寫一份 `["上班","下班"].includes()`，
 * 管理員端（adjustPunchAsAdmin）整個漏掉，可寫入 type:'請假' + audit:'v' 讓當日工時歸零。
 */
const VALID_PUNCH_TYPES = ["上班", "下班"];
function isValidPunchType(type) {
  return VALID_PUNCH_TYPES.includes(type);
}

/**
 * B-L9：Firestore doc id / userId 字元白名單。
 * 未驗證就拼進 `.doc(id)`：含 '/' 會讓路徑段數變偶數直接拋錯（500），
 * 且可能指向非預期 doc。LINE userId 與 Firestore auto-id 都只有英數。
 */
function isValidDocId(id) {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
}

/**
 * 驗證打卡/請假日期落在合理範圍。
 * 員工端 datetime/date 只驗 isNaN 不夠：new Date('+275760-09-13') 等極端日期可被解析，
 * 經 applyEventToMonthly 為任意遠期月份建立 attendanceMonthly 聚合 doc（每個新月 ~50 reads），
 * 可被腳本濫用灌爆讀取。限 2020-01-01 起、且不超過現在 +400 天。
 */
function isReasonableAttendanceDate(d) {
  const t = d instanceof Date ? d.getTime() : new Date(d).getTime();
  if (isNaN(t)) return false;
  const MIN = Date.UTC(2020, 0, 1);
  const MAX = Date.now() + 400 * 24 * 60 * 60 * 1000;
  return t >= MIN && t <= MAX;
}

/**
 * C2：補卡時間是否合理（adjustPunch / updateAdjustRequest / adjustPunchAsAdmin 共用）。
 *
 * - 不可晚於現在（容許 5 分鐘誤差：手機時鐘與伺服器不同步）→ ERR_PUNCH_TIME_FUTURE
 * - 員工補卡不可早於「台北今天 00:00 往前 45 天」→ ERR_MAKEUP_OUT_OF_WINDOW
 *   （與前端 js/punch/make-up.js 的 MAKEUP_MAX_BACKDAYS / getMakeupMinDate 同一規則）
 * - 管理員代補（isAdmin）不受 45 天限制
 *
 * 只管「補卡」：請假（submitLeave）可以是未來日期、04:00 排程的虛擬卡直接寫入，都不走這裡。
 *
 * @param {Date} d 補卡時間
 * @param {{ isAdmin?: boolean, now?: number }} [opts] now 為測試用（毫秒）
 * @returns {null | { code: string, params?: object }} 合理回 null
 */
const MAKEUP_MAX_BACKDAYS = 45;
const MAKEUP_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
function checkMakeupTime(d, opts = {}) {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const TPE_MS = 8 * 60 * 60 * 1000;
  const now = opts.now == null ? Date.now() : opts.now;
  const t = d instanceof Date ? d.getTime() : NaN;
  if (isNaN(t)) return { code: "ERR_INVALID_DATETIME" };
  if (t > now + MAKEUP_FUTURE_TOLERANCE_MS) return { code: "ERR_PUNCH_TIME_FUTURE" };
  if (!opts.isAdmin) {
    // 台北今天 00:00（以 UTC 毫秒表示）
    const todayStart = Math.floor((now + TPE_MS) / DAY_MS) * DAY_MS - TPE_MS;
    const min = todayStart - MAKEUP_MAX_BACKDAYS * DAY_MS;
    if (t < min) {
      const ymd = (ms) => new Date(ms + TPE_MS).toISOString().slice(0, 10);
      return {
        code: "ERR_MAKEUP_OUT_OF_WINDOW",
        params: { days: MAKEUP_MAX_BACKDAYS, from: ymd(min), to: ymd(now) },
      };
    }
  }
  return null;
}

/**
 * C1：該日是否已有「待審或已核准」的請假／休假單。
 * 已退回（audit='x'）的不算，員工可以重送。
 * @param {Array<{adjustmentType?:string,type?:string,audit?:string}>} dayRecords 該員工該日的 attendance
 */
function hasActiveLeave(dayRecords) {
  return (dayRecords || []).some(
    (r) =>
      r &&
      (r.adjustmentType === "系統請假記錄" || /請假|休假/.test(r.type || "")) &&
      (r.audit === "?" || r.audit === "v")
  );
}

/**
 * F2：管理員改假單時，是否需要重查「同日有沒有別張有效假單」。
 * 只有「改完後是待審／已核准」且（原本是已退回，或日期有變）才需要。
 * @param {string} oldAudit 原本的 audit
 * @param {string|undefined} newAudit 這次要改成的 audit（沒改就 undefined）
 * @param {boolean} dateChanged 這次有沒有改時間
 */
function adminLeaveEditNeedsCheck(oldAudit, newAudit, dateChanged) {
  const result = newAudit || oldAudit;
  if (result !== "?" && result !== "v") return false;
  return oldAudit === "x" || !!dateChanged;
}

/**
 * C3：找出第一組重疊的休息時段（頭尾相接不算重疊，例如 12:00–13:00 與 13:00–13:30）。
 * @param {Array<{name:string,start:string,end:string}>} breaks start/end 為已驗證的 'HH:MM'
 * @returns {null | { a: string, b: string }} 重疊的兩段名稱；沒有重疊回 null
 */
function findBreakOverlap(breaks) {
  // 'HH:MM' 定長，可直接字串比較
  const sorted = [...(breaks || [])].sort((x, y) => String(x.start).localeCompare(String(y.start)));
  for (let i = 1; i < sorted.length; i++) {
    if (String(sorted[i].start) < String(sorted[i - 1].end)) {
      return { a: sorted[i - 1].name, b: sorted[i].name };
    }
  }
  return null;
}

/**
 * C6 / C9：員工可否修改／刪除自己的申請（updateAdjustRequest / deleteAdjustRequest 共用，
 * 在 transaction 內呼叫）。
 * - 只能動自己的、且仍待審（audit='?'）的申請
 * - 修改：只收補打卡；刪除（allowLeave）：補打卡與請假／休假單都可以
 * @returns {null | string} 可以回 null，否則回錯誤碼
 */
function ownPendingRequestError(data, userId, opts = {}) {
  if (!data) return "ERR_NOT_FOUND";
  if (data.userId !== userId) return "ERR_NO_PERMISSION";
  if (data.audit !== "?") return "ERR_ALREADY_REVIEWED";
  const isAdjust = data.adjustmentType === "補打卡";
  const isLeave = data.adjustmentType === "系統請假記錄";
  if (!(isAdjust || (opts.allowLeave && isLeave))) return "ERR_NOT_ADJUSTMENT";
  return null;
}

/**
 * 截斷自由文字欄位（note / reason 等）。
 * 無上限的字串會撐爆 attendanceMonthly 聚合 doc（Firestore 1MiB 上限），
 * 導致月曆 500 或聚合永久失效。500 字對正當用途綽綽有餘，靜默截斷即可。
 */
const MAX_TEXT_FIELD_CHARS = 500;
function clampText(value) {
  return String(value || "").slice(0, MAX_TEXT_FIELD_CHARS);
}

/**
 * 員工補卡原因：固定代碼 → 中文標籤。
 * 前端以代碼送出（員工可用自己的語言選），後端統一存中文，與假別
 * （normalizeLeaveKind）同一慣例，管理端與 LINE 卡片才不會混進五種語言的文字。
 */
const MAKEUP_REASONS = {
  phone: "手機異常",
  forgot: "忘記打卡",
  gps: "定位失敗",
  network: "網路異常",
  app: "系統異常",
  other: "其他",
};

/** 代碼 → 中文標籤；不認得的代碼回空字串 */
function makeupReasonLabel(code) {
  return MAKEUP_REASONS[String(code || "")] || "";
}

/**
 * 補卡 note 組字：`[員工補卡] 原因｜備註`。
 * prefix 讓 UI / Firestore Console 一眼能識別來源；原因與備註都可缺。
 */
function formatMakeupNote(reasonCode, note) {
  const parts = [makeupReasonLabel(reasonCode), clampText(note).trim()].filter(Boolean);
  return parts.length ? `[員工補卡] ${parts.join("｜")}` : "[員工補卡]";
}

/**
 * B-M2：後端重複打卡防護。
 *
 * 冷卻原本只在前端記憶體（重整即歸零，curl 完全不受限），一秒可寫上千筆 attendance。
 * 寫入前查同一 userId 在冷卻視窗內的「即時打卡」（adjustmentType 為空），
 * 若已有同 type 紀錄就拒絕。
 *
 * 為什麼用 timestamp 範圍查而不是 orderBy type：
 *   (userId ASC, timestamp ASC) 複合索引已存在（firestore.indexes.json），
 *   加 type 條件會需要新索引；60 秒內的紀錄通常 0–2 筆，記憶體過濾即可。
 *
 * @returns {Promise<{ ok: true } | { ok: false, code: string, params: { seconds: number } }>}
 */
const PUNCH_COOLDOWN_MS = 60 * 1000;

async function checkPunchCooldown(userId, type, windowMs = PUNCH_COOLDOWN_MS) {
  if (!userId) return { ok: true };
  const since = new Date(Date.now() - windowMs);
  try {
    const snap = await db
      .collection(COLLECTIONS.ATTENDANCE)
      .where("userId", "==", userId)
      .where("timestamp", ">=", since)
      .get();

    let latest = 0;
    snap.docs.forEach((doc) => {
      const d = doc.data();
      // 只比對「即時打卡」：補打卡 / 虛擬卡 / 請假記錄的 timestamp 是目標時間，
      // 不代表使用者剛剛按了按鈕，不該擋住真正的打卡。
      if ((d.adjustmentType || "") !== "") return;
      if (d.type !== type) return;
      const ts = d.timestamp?.toMillis?.() ?? 0;
      if (ts > latest) latest = ts;
    });

    if (latest > 0) {
      const remain = Math.ceil((windowMs - (Date.now() - latest)) / 1000);
      if (remain > 0) {
        return { ok: false, code: "ERR_PUNCH_COOLDOWN", params: { seconds: remain } };
      }
    }
    return { ok: true };
  } catch (err) {
    // 查詢失敗（索引未建、暫時性錯誤）不該擋住正常打卡 —— 這是防濫用，不是授權檢查
    console.warn("checkPunchCooldown 查詢失敗，放行:", err?.message);
    return { ok: true };
  }
}

// ===================================
// 假別白名單（B-L11）
// ===================================

/**
 * 正規假別 → 所屬群組。與 updateLeaveAsAdmin.js 的 LEAVE_KINDS 同一份定義。
 * 薪資倒扣規則讀 attendance.locationName（實作在 js/labor-hours.js leaveDeductionUnits）：
 *   病假 0.5 天、事假/其他 1 天、年假/特休/補休/颱風假 不扣。
 */
const LEAVE_KINDS = {
  "請假": ["病假", "事假", "其他"],
  "休假": ["年假", "特休", "補休", "颱風假"],
};

/**
 * 別名表：把前端送來的值正規化成上面的中文假別。
 *
 * 為什麼需要：前端 <select> 的 value 是「翻譯後的文字」（i18n/*.json 的
 * LEAVE_SICK / VACATION_ANNUAL…），越南籍員工送出的是 'Nghỉ ốm'、印尼籍是
 * 'Izin Sakit'。這些值直接存進 locationName，薪資倒扣規則（只認中文）完全比不到，
 * 病假被當成不扣薪；統計也被拆成一種假別好幾類。
 *
 * 相容性：新舊都收 —— 五個語系的既有字串、正規中文、以及固定代碼
 * （sick/personal/other/annual/special/compensatory/typhoon）三種都接受，
 * 一律正規化成中文後儲存。現有員工不會送不出假單。
 * key 一律小寫 + NFC 正規化（越南文有組合字元兩種寫法）。
 */
const LEAVE_KIND_ALIASES = {};
function _alias(canonical, values) {
  values.forEach((v) => {
    LEAVE_KIND_ALIASES[String(v).normalize("NFC").toLowerCase()] = canonical;
  });
}
// 請假
_alias("病假", ["病假", "sick", "sick leave", "Nghỉ ốm", "Izin Sakit", "病欠"]);
_alias("事假", ["事假", "personal", "personal leave", "Nghỉ việc riêng", "Izin Pribadi", "私用欠勤"]);
_alias("其他", ["其他", "other", "Khác", "Lainnya", "その他"]);
// 休假
_alias("年假", ["年假", "annual", "annual leave", "Nghỉ phép năm", "Cuti Tahunan", "年次休暇"]);
_alias("特休", ["特休", "special", "special leave", "Nghỉ đặc biệt", "Cuti Khusus", "特別休暇"]);
_alias("補休", ["補休", "comp", "compensatory", "compensatory leave", "Nghỉ bù", "Cuti Kompensasi", "代休"]);
_alias("颱風假", ["颱風假", "typhoon", "typhoon leave", "Nghỉ bão", "Cuti Badai", "台風休暇"]);

/**
 * @param {string} raw 前端送來的假別（任一語言 / 固定代碼 / 中文）
 * @returns {string|null} 正規中文假別；不在白名單回 null
 */
function normalizeLeaveKind(raw) {
  const key = String(raw || "").normalize("NFC").trim().toLowerCase();
  if (!key) return null;
  return LEAVE_KIND_ALIASES[key] || null;
}

/**
 * @param {string} kind 正規中文假別
 * @returns {string|null} '請假' | '休假'
 */
function leaveGroupOf(kind) {
  for (const group of Object.keys(LEAVE_KINDS)) {
    if (LEAVE_KINDS[group].includes(kind)) return group;
  }
  return null;
}

// ===================================
// 座標驗證與距離
// ===================================

function validateCoordinates(lat, lng) {
  const latNum = Number(lat);
  const lngNum = Number(lng);
  if (isNaN(latNum) || isNaN(lngNum)) {
    return { valid: false, error: "ERR_INVALID_COORDINATES" };
  }
  if (latNum < -90 || latNum > 90) {
    return { valid: false, error: "ERR_INVALID_LATITUDE" };
  }
  if (lngNum < -180 || lngNum > 180) {
    return { valid: false, error: "ERR_INVALID_LONGITUDE" };
  }
  return { valid: true, lat: latNum, lng: lngNum };
}

/**
 * Haversine 公式計算兩點距離（公尺）
 */
function getDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000; // 地球半徑（公尺）
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * 讀取所有地點（in-process cache + Firestore 版本戳）
 *
 * 為什麼快取：每次打卡 + getLocations API 都會跑這個全 collection scan，
 * 但地點資料極少變動。
 *
 * 為什麼要版本戳：addLocation / getLocations / punch 是三個獨立的 Cloud Function，
 * 各跑在自己的實例裡，module-level 變數不互通。原本 addLocation 只清自己實例的
 * cache，其他函式要等 TTL 到期才看到新地點，管理員新增後「顯示成功卻找不到、
 * 要等很久才出現」。改成 addLocation 把 meta/locations.version +1，讀取端每次
 * 先讀這一個 doc（1 read）比對版本，不同才重掃 collection。
 *
 * TTL 保留 1 小時當保險：直接在 Firestore Console 改地點不會 bump 版本，
 * 最多一小時後仍會生效。
 */
const LOCATIONS_CACHE_TTL_MS = 60 * 60 * 1000;
const LOCATIONS_META_DOC = "locations";
let _locationsCache = null; // { value, version, expiry }

/** 目前的地點版本號（meta/locations.version；doc 不存在視為 0） */
async function getLocationsVersion() {
  const snap = await db.collection(COLLECTIONS.META).doc(LOCATIONS_META_DOC).get();
  return snap.exists ? Number(snap.data().version || 0) : 0;
}

async function getAllLocations() {
  const version = await getLocationsVersion();
  if (
    _locationsCache &&
    _locationsCache.version === version &&
    _locationsCache.expiry > Date.now()
  ) {
    return _locationsCache.value;
  }

  const snap = await db.collection(COLLECTIONS.LOCATIONS).get();
  const value = snap.docs
    .map((doc) => ({
      id: doc.id,
      name: String(doc.data().name || ""),
      lat: Number(doc.data().lat || 0),
      lng: Number(doc.data().lng || 0),
      radius: Number(doc.data().radius || 100),
    }))
    .filter(
      (loc) =>
        !isNaN(loc.lat) &&
        !isNaN(loc.lng) &&
        loc.lat >= -90 &&
        loc.lat <= 90 &&
        loc.lng >= -180 &&
        loc.lng <= 180
    );

  _locationsCache = { value, version, expiry: Date.now() + LOCATIONS_CACHE_TTL_MS };
  return value;
}

/**
 * 地點有異動時呼叫（addLocation 等 mutation 端）：
 * 清掉本實例 cache，並把 meta/locations.version +1，讓所有實例下一次讀取都重掃。
 */
async function bumpLocationsVersion() {
  _locationsCache = null;
  await db
    .collection(COLLECTIONS.META)
    .doc(LOCATIONS_META_DOC)
    .set(
      {
        version: admin.firestore.FieldValue.increment(1),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
}

/**
 * 寫入或更新員工資料（對應 GS writeEmployee_）
 * @param {object} profile { userId, displayName, pictureUrl, email }
 */
async function upsertEmployee(profile) {
  const ref = db.collection(COLLECTIONS.EMPLOYEES).doc(profile.userId);
  const existing = await ref.get();
  const now = admin.firestore.FieldValue.serverTimestamp();

  if (existing.exists) {
    await ref.update({
      lastLoginTime: now,
      // 允許 LINE 顯示名/頭像更新
      name: profile.displayName || existing.data().name,
      picture: profile.pictureUrl || existing.data().picture,
      email: profile.email || existing.data().email || "",
    });
  } else {
    await ref.set({
      userId: profile.userId,
      email: profile.email || "",
      name: profile.displayName || "",
      picture: profile.pictureUrl || "",
      firstLoginTime: now,
      lastLoginTime: now,
      dept: "", // 預設空，由管理員設定
      salary: 0,
      leaveInsurance: "第2級",
      healthInsurance: "第2級",
      housingExpense: 1000,
      status: "未啟用", // 新員工預設未啟用
      preferredLanguage: "",
    });
  }
  return ref;
}

/**
 * 產生新的 session 直接寫入 sessions collection（對應 GS writeSession_ 的單階段流程）
 *
 * 注意：GS 的設計是 oneTimeToken 與 sessionToken 是同一個值（直接在 SHEET_SESSION 第 1 欄）。
 * 前端 LINE callback 拿到 sToken 後直接當 sessionToken 用，不會再呼叫 exchangeToken。
 * 故 getProfile 直接寫 sessions，回傳的 token 即為可用的 sessionToken。
 *
 * @returns {string} sessionToken（直接可用）
 */
async function createOneTimeToken(userId) {
  const sessionToken = db.collection(COLLECTIONS.SESSIONS).doc().id;
  // B-L3：doc id 存 sha256(token)，明文 token 只回給前端，不落 Firestore
  await db.collection(COLLECTIONS.SESSIONS).doc(hashSessionToken(sessionToken)).set({
    userId,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    expiredAt: new Date(Date.now() + SESSION_TTL_MS),
  });
  return sessionToken;
}

/**
 * 儲存 LINE OAuth state（M5）：getLoginUrl 產生 state 時寫入，
 * getProfile 於後端一次性比對，防止純前端 state 檢查被 curl 直呼 getProfile 繞過。
 */
async function saveOAuthState(state, redirectUrl) {
  if (!state) return;
  await db.collection(COLLECTIONS.OAUTH_STATES).doc(state).set({
    redirectUrl: redirectUrl || "",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    expiredAt: new Date(Date.now() + 10 * 60 * 1000), // 10 分鐘
    used: false,
  });
}

/**
 * 一次性消費並驗證 OAuth state（M5）。交易確保不可重放。
 * @returns {Promise<{valid:boolean, redirectUrl?:string}>}
 */
async function consumeOAuthState(state) {
  if (!state || typeof state !== "string") return { valid: false };
  const ref = db.collection(COLLECTIONS.OAUTH_STATES).doc(state);
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return { valid: false };
      const d = snap.data();
      if (d.used) return { valid: false };
      const exp = d.expiredAt?.toMillis?.() ?? d.expiredAt ?? 0;
      if (exp > 0 && Date.now() > exp) return { valid: false };
      tx.update(ref, { used: true, consumedAt: admin.firestore.FieldValue.serverTimestamp() });
      return { valid: true, redirectUrl: d.redirectUrl || "" };
    });
  } catch (err) {
    console.error("consumeOAuthState 交易失敗:", err?.message);
    return { valid: false };
  }
}

/**
 * 取得「在職」管理員清單（dept === '管理員' 且狀態為啟用）— in-process cache，TTL 5 分鐘
 *
 * 為什麼快取：每次打卡 / 申請都會 notifyAdmins → getAdminList，
 * 短時間連續打卡會重複跑同一 query。
 *
 * C7：停用 / 已離職 / 未啟用的管理員不再收通知（狀態判斷與 verifySession 同一慣例：
 * 空值視為啟用）。只影響「通知對象」；權限判斷走 verifyAdmin，不經過這裡。
 *
 * 取捨：dept / status 變更後最多 5 分鐘才在通知端生效，可接受。
 *
 * @returns {Promise<Array<{userId, name, dept}>>}
 */
const ADMIN_LIST_CACHE_TTL_MS = 5 * 60 * 1000;
let _adminListCache = null; // { value, expiry }

/** 員工 doc 是否為「在職管理員」（通知對象） */
function isActiveAdmin(emp) {
  return !!emp && emp.dept === "管理員" && (emp.status || "啟用") === "啟用";
}

async function getAdminList() {
  if (_adminListCache && _adminListCache.expiry > Date.now()) {
    return _adminListCache.value;
  }
  const snap = await db
    .collection(COLLECTIONS.EMPLOYEES)
    .where("dept", "==", "管理員")
    .get();
  const value = snap.docs
    .filter((doc) => isActiveAdmin(doc.data()))
    .map((doc) => ({
      userId: doc.id,
      name: doc.data().name || "",
      dept: doc.data().dept || "",
    }));
  _adminListCache = { value, expiry: Date.now() + ADMIN_LIST_CACHE_TTL_MS };
  return value;
}

function invalidateAdminListCache() {
  _adminListCache = null;
}

/**
 * 推送 LINE 訊息給單一使用者（對應 GS sendLinePushMessage）
 * @param {string} userId - LINE userId
 * @param {string|Object} message - 文字，或完整 LINE message 物件（如 Flex 卡片）
 * @param {string} accessToken - LINE_CHANNEL_ACCESS_TOKEN.value()
 */
async function sendLinePush(userId, message, accessToken) {
  if (!accessToken) {
    console.warn("sendLinePush: LINE_CHANNEL_ACCESS_TOKEN 未設定");
    return { ok: false, msg: "TOKEN_MISSING" };
  }
  try {
    const resp = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        to: userId,
        messages: [typeof message === "string" ? { type: "text", text: message } : message],
      }),
    });
    if (resp.ok) return { ok: true };
    const text = await resp.text();
    console.warn(`LINE push 失敗 ${userId}: ${resp.status} ${text}`);
    return { ok: false, status: resp.status, body: text };
  } catch (err) {
    console.error(`LINE push 例外 ${userId}:`, err?.message);
    return { ok: false, error: err?.message };
  }
}

/**
 * 通知所有管理員（對應 GS notifyAdmins）
 * 回傳成功 / 失敗計數；本身不會 throw（例外都接住只記 log）。
 *
 * C8：呼叫端要 `await`（外面再包 try/catch 只記 log）。onCall 一回應，實例的 CPU
 * 就可能被凍結，沒等完的 LINE 推播會漏送——以前 fire-and-forget 就是這樣偶爾掉通知。
 *
 * @param {string|Object} message - 通知文字或 LINE message 物件
 * @param {string} accessToken - LINE_CHANNEL_ACCESS_TOKEN.value()
 * @param {{ excludeUserId?: string }} [options] - U-L11：排除某位管理員
 *        （例如 adjustPunchAsAdmin 不必通知動手的那個人自己）
 */
async function notifyAdmins(message, accessToken, options = {}) {
  try {
    const all = await getAdminList();
    const admins = options.excludeUserId
      ? all.filter((a) => a.userId !== options.excludeUserId)
      : all;
    if (admins.length === 0) {
      console.warn("notifyAdmins: 沒有（其他）管理員");
      return { ok: false, msg: "NO_ADMIN" };
    }
    const results = await Promise.all(
      admins.map((a) => sendLinePush(a.userId, message, accessToken))
    );
    const successCount = results.filter((r) => r.ok).length;
    const failCount = results.length - successCount;
    console.log(`notifyAdmins: 成功 ${successCount} / 失敗 ${failCount}`);
    return { ok: successCount > 0, successCount, failCount };
  } catch (err) {
    console.error("notifyAdmins 例外:", err?.message);
    return { ok: false, error: err?.message };
  }
}

// Cloud Functions runtime 是 UTC，凡是要呈現給使用者（LINE 通知文字、管理員 UI）
// 的時間都需轉為 Asia/Taipei (UTC+8) 顯示，避免顯示成「少 8 小時」。
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
function toTaipei(date) {
  return new Date(date.getTime() + TAIPEI_OFFSET_MS);
}
function formatTaipei(date, opts = {}) {
  if (!date) return "";
  const t = toTaipei(date);
  const y = t.getUTCFullYear();
  const m = String(t.getUTCMonth() + 1).padStart(2, "0");
  const day = String(t.getUTCDate()).padStart(2, "0");
  const h = String(t.getUTCHours()).padStart(2, "0");
  const mi = String(t.getUTCMinutes()).padStart(2, "0");
  if (opts.withSeconds) {
    const s = String(t.getUTCSeconds()).padStart(2, "0");
    return `${y}-${m}-${day} ${h}:${mi}:${s}`;
  }
  return `${y}-${m}-${day} ${h}:${mi}`;
}

module.exports = {
  admin,
  db,
  COLLECTIONS,
  CORS_ORIGINS,
  SESSION_TTL_MS,
  DEFAULT_LINE_REDIRECT_URL,
  safeRedirectUrl,
  LINE_CHANNEL_ID,
  LINE_CHANNEL_SECRET,
  LINE_CHANNEL_ACCESS_TOKEN,
  LINE_MESSAGING_CHANNEL_SECRET,
  verifySession,
  verifyAdmin,
  invalidateSessionCacheByUserId,
  revokeSession,
  hashSessionToken,
  isValidMonth,
  maxValidMonth,
  isValidPunchType,
  isValidDocId,
  isReasonableAttendanceDate,
  MAKEUP_MAX_BACKDAYS,
  checkMakeupTime,
  hasActiveLeave,
  adminLeaveEditNeedsCheck,
  findBreakOverlap,
  ownPendingRequestError,
  clampText,
  MAKEUP_REASONS,
  makeupReasonLabel,
  formatMakeupNote,
  validateCoordinates,
  checkPunchCooldown,
  LEAVE_KINDS,
  normalizeLeaveKind,
  leaveGroupOf,
  getDistanceMeters,
  getAllLocations,
  bumpLocationsVersion,
  upsertEmployee,
  createOneTimeToken,
  saveOAuthState,
  consumeOAuthState,
  isActiveAdmin,
  getAdminList,
  invalidateAdminListCache,
  sendLinePush,
  notifyAdmins,
  toTaipei,
  formatTaipei,
};
