/**
 * tests/ux-mock.js — 瀏覽器端「假後端」（UX 測試專用，不會進正式流程）
 * ============================================================================
 * 為什麼要有這支：本機前端連的是「正式」Cloud Functions + Firestore，沒有測試環境，
 * 而且本機無法 LINE 登入。這支把前端唯一的 API 入口（callApifetch / callFirestoreFunction）
 * 換成記憶體內的假實作，讓測試員可以把所有功能點到底，完全不碰正式資料。
 *
 * ── 怎麼用 ──────────────────────────────────────────────────────────────────
 * 1. 開 http://localhost:8765/ （頁面要停在「未登入」畫面，localStorage 不可以有 sessionToken）
 * 2. 在頁面上執行（CSP 不准 inline script，但同源檔案可以）：
 *      await new Promise((ok, no) => { const s = document.createElement('script');
 *        s.src = '/tests/ux-mock.js?' + Date.now(); s.onload = ok; s.onerror = no;
 *        document.head.appendChild(s); });
 * 3. 假登入：
 *      await uxMock.login('employee');                 // 陳小明（本國、月薪）
 *      await uxMock.login('admin');                    // 管理員（會再跑 loadAdminDashboard）
 *      await uxMock.login('employee', { lang: 'vi' }); // 順便切語言（zh-TW / en-US / ja / vi / id）
 *      // 注意：不要用畫面上的語言選單切語言（會整頁重載、假後端消失）；重新整理前先 localStorage.removeItem('sessionToken')
 *      await uxMock.login('foreign');                  // 越南籍長名字員工
 *      await uxMock.login('hourly');                   // 時薪制員工
 *      await uxMock.login('inactive');                 // 已離職帳號 → 應看到 ERR_ACCOUNT_INACTIVE
 *      await uxMock.login('employee', { userId: 'Umock0000000000000000000000000003' }); // 指定任何人
 *
 * ── 對外介面（window.uxMock）──────────────────────────────────────────────
 *   login(role, { lang, userId })   裝上假後端、設假 token、跑 ensureLogin 與登入後初始化
 *   install()                       只裝假後端不登入（login 會自動呼叫）
 *   calls                           每次呼叫的 { n, at, action, params, result, ms }
 *   state                           目前假資料（employees / attendance / locations / breaks / session…）
 *   reset()                         假資料回到初始種子（登入身分保留），並清前端快取與 sessionStorage 備份
 *   setLocation(mode)               'inside'（預設）| 'outside' | 'denied' | 'unavailable' | 'timeout' | 'poor'
 *                                   同時覆寫 navigator.geolocation 與 navigator.permissions.query
 *   failNext(action, code, params)  下一次該 action 回 { ok:false, code, params }；
 *                                   code 給 'NETWORK' 則模擬連線逾時（ERR_FIRESTORE_CALL_FAILED）
 *   setDelay(ms)                    每次呼叫延遲 ms 毫秒（模擬慢網路），預設 150
 *   clearPunchCooldown()            清掉前端 + 假後端的 60 秒重複打卡冷卻
 *   unhandled()                     calls 裡回 ERR_MOCK_UNHANDLED 的清單（應該要是空的）
 *   failures()                      calls 裡所有 ok:false 的清單
 *   users / ids                     假員工清單 / 各角色的 userId
 *   dailyStatus(userId, 'YYYY-MM')  假後端算出來的日狀態（拿來對照畫面有沒有更新）
 *   initAdminMap()                  分頁在背景時手動初始化管理員選點地圖（見「已知限制」）
 *   lastLinePushes                  「本來會發的 LINE 推播」文字紀錄（只記錄、不發送）
 *
 * ── 已知限制 ────────────────────────────────────────────────────────────────
 *   - 重新整理（含按「登出」、session 失效被導回首頁）後假後端就消失，要重新注入。
 *     注入前 localStorage 不可以留著假 token，否則載入時會拿假 token 去問正式後端一次。
 *     → 重新整理前先 localStorage.removeItem('sessionToken')；測完 localStorage.clear()。
 *     假資料本身會備份在 sessionStorage（uxMockState），同一分頁、同一天重新注入會接著用；
 *     要乾淨的資料呼叫 uxMock.reset()，測完 sessionStorage.removeItem('uxMockState')。
 *   - 分頁在背景時瀏覽器不跑 ResizeObserver / 動畫：管理員選點地圖不會初始化、截圖會一片白。
 *     請把分頁切到前面（tabs_select），或呼叫 uxMock.initAdminMap()，畫面內容改用 read_page / DOM 讀。
 *   - 匯出 Excel 是前端自己產生檔案，會真的觸發瀏覽器下載（跳存檔視窗），檔案內容是假資料。
 *   - 切換身分（員工 ↔ 管理員）建議「清 token → 重新整理 → 重新注入 → login」，
 *     同一頁直接再 login 也可以，但前端自己的全域狀態（已綁定的事件、已選的員工）不會重置。
 *   - 真的 LINE 登入／LINE 推播／LINE 卡片審核（lineWebhook）、四支排程都測不到。
 *     「登入」按鈕在假後端下只會把網址改成 #mock-line-login，不會真的跳去 LINE。
 *   - 假日表是測試用近似值（固定國定假日 + 週末 + 一天「測試資料」假日），不是政府公告版。
 *     前端會把它快取在 localStorage（holidays:YYYY），測完要 localStorage.clear()。
 *   - 沒實作到的 action 一律回 { ok:false, code:'ERR_MOCK_UNHANDLED' } 並 console.warn，
 *     絕不會退回去打真的網路；另外 fetch 也加了一層擋 Cloud Functions / Firestore 網域的保險。
 *
 * 後端行為對照來源：firebase-functions/functions/src/*.js（回傳形狀、ERR_* 錯誤碼、驗證規則
 * 盡量逐支照抄；日狀態 reason 是 _attendance.js summarizeByDay 的移植）。
 */
(function () {
  'use strict';

  if (window.uxMock && window.uxMock.__installed) {
    console.info('[uxMock] 已經載入過，沿用現有的假後端與資料');
    return;
  }

  // ==========================================================================
  // 0. 常數與小工具
  // ==========================================================================
  var FAKE_TOKEN = 'FAKE-LOCAL-ONLY';
  var TPE = 8 * 60 * 60 * 1000; // 後端一律用台北時區
  var DAY = 24 * 60 * 60 * 1000;

  var IDS = {
    admin: 'Umock0000000000000000000000000001',
    employee: 'Umock0000000000000000000000000002',
    foreign: 'Umock0000000000000000000000000003',
    hourly: 'Umock0000000000000000000000000004',
    inactive: 'Umock0000000000000000000000000005', // 已離職
    disabled: 'Umock0000000000000000000000000006', // 停用
  };

  function pad(n) { return String(n).padStart(2, '0'); }
  function clone(v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }

  /** ms → 台北時區的 'YYYY-MM-DD' */
  function dayKeyOf(ms) {
    var t = new Date(ms + TPE);
    return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate());
  }
  /** ms → 台北時區的 'HH:MM' */
  function hhmmOf(ms) {
    var t = new Date(ms + TPE);
    return pad(t.getUTCHours()) + ':' + pad(t.getUTCMinutes());
  }
  /** 台北 'YYYY-MM-DD' + 'HH:MM' → ms */
  function tsOf(dayKey, hhmm, sec) {
    var d = dayKey.split('-').map(Number);
    var h = String(hhmm || '00:00').split(':').map(Number);
    return Date.UTC(d[0], d[1] - 1, d[2], h[0], h[1], sec || 0) - TPE;
  }
  function addDays(dayKey, n) {
    var d = dayKey.split('-').map(Number);
    var t = new Date(Date.UTC(d[0], d[1] - 1, d[2] + n));
    return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate());
  }
  function dowOf(dayKey) {
    var d = dayKey.split('-').map(Number);
    return new Date(Date.UTC(d[0], d[1] - 1, d[2])).getUTCDay();
  }
  /** 對應後端 formatTaipei */
  function formatTaipei(ms, withSeconds) {
    if (ms == null) return '';
    var t = new Date(ms + TPE);
    var s = t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()) +
      ' ' + pad(t.getUTCHours()) + ':' + pad(t.getUTCMinutes());
    return withSeconds ? s + ':' + pad(t.getUTCSeconds()) : s;
  }
  /** 仿 Firestore 的 20 碼 docId（mk 開頭方便辨認是假資料） */
  function newId() {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    var s = 'mk';
    for (var i = 0; i < 18; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  // ----- 後端 _helpers.js 的驗證函式（照抄）-----
  function isValidMonth(month) {
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return false;
    var t = new Date(Date.now() + TPE);
    var y = t.getUTCFullYear();
    var m = t.getUTCMonth() + 2;
    if (m > 12) { m -= 12; y += 1; }
    return month >= '2020-01' && month <= y + '-' + pad(m);
  }
  function isValidPunchType(type) { return type === '上班' || type === '下班'; }
  function isValidDocId(id) { return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id); }
  function isReasonableAttendanceDate(d) {
    var t = d instanceof Date ? d.getTime() : new Date(d).getTime();
    if (isNaN(t)) return false;
    return t >= Date.UTC(2020, 0, 1) && t <= Date.now() + 400 * DAY;
  }
  function clampText(v) { return String(v || '').slice(0, 500); }
  // C2：補卡時間（不可晚於現在 +5 分鐘；員工不可早於台北今天 00:00 往前 45 天；管理員不限下限）
  var MAKEUP_MAX_BACKDAYS = 45;
  function checkMakeupTime(d, opts) {
    opts = opts || {};
    var now = opts.now == null ? Date.now() : opts.now;
    var t = d instanceof Date ? d.getTime() : NaN;
    if (isNaN(t)) return { code: 'ERR_INVALID_DATETIME' };
    if (t > now + 5 * 60 * 1000) return { code: 'ERR_PUNCH_TIME_FUTURE' };
    if (!opts.isAdmin) {
      var todayStart = Math.floor((now + TPE) / DAY) * DAY - TPE;
      var min = todayStart - MAKEUP_MAX_BACKDAYS * DAY;
      if (t < min) {
        return { code: 'ERR_MAKEUP_OUT_OF_WINDOW', params: { days: MAKEUP_MAX_BACKDAYS, from: dayKeyOf(min), to: dayKeyOf(now) } };
      }
    }
    return null;
  }
  // C1：該日是否已有待審或已核准的假單（已退回的不算）
  function hasActiveLeave(dayRecords) {
    return (dayRecords || []).some(function (r) {
      return r && (r.adjustmentType === '系統請假記錄' || /請假|休假/.test(r.type || '')) &&
        (r.audit === '?' || r.audit === 'v');
    });
  }
  // C3：第一組重疊的休息時段（頭尾相接不算）
  function findBreakOverlap(breaks) {
    var sorted = (breaks || []).slice().sort(function (x, y) { return String(x.start).localeCompare(String(y.start)); });
    for (var i = 1; i < sorted.length; i++) {
      if (String(sorted[i].start) < String(sorted[i - 1].end)) return { a: sorted[i - 1].name, b: sorted[i].name };
    }
    return null;
  }
  // C6 / C9：員工可否修改／刪除自己的申請（刪除 allowLeave 時也收請假／休假單）
  function ownPendingRequestError(data, userId, opts) {
    opts = opts || {};
    if (!data) return 'ERR_NOT_FOUND';
    if (data.userId !== userId) return 'ERR_NO_PERMISSION';
    if (data.audit !== '?') return 'ERR_ALREADY_REVIEWED';
    var isAdjust = data.adjustmentType === '補打卡';
    var isLeave = data.adjustmentType === '系統請假記錄';
    if (!(isAdjust || (opts.allowLeave && isLeave))) return 'ERR_NOT_ADJUSTMENT';
    return null;
  }
  var MAKEUP_REASONS = {
    phone: '手機異常', forgot: '忘記打卡', gps: '定位失敗',
    network: '網路異常', app: '系統異常', other: '其他',
  };
  function makeupReasonLabel(code) { return MAKEUP_REASONS[String(code || '')] || ''; }
  function formatMakeupNote(reasonCode, note) {
    var parts = [makeupReasonLabel(reasonCode), clampText(note).trim()].filter(Boolean);
    return parts.length ? '[員工補卡] ' + parts.join('｜') : '[員工補卡]';
  }
  var LEAVE_KINDS = { '請假': ['病假', '事假', '其他'], '休假': ['年假', '特休', '補休', '颱風假'] };
  var LEAVE_ALIASES = {};
  function _alias(canonical, values) {
    values.forEach(function (v) { LEAVE_ALIASES[String(v).normalize('NFC').toLowerCase()] = canonical; });
  }
  _alias('病假', ['病假', 'sick', 'sick leave', 'Nghỉ ốm', 'Izin Sakit', '病欠']);
  _alias('事假', ['事假', 'personal', 'personal leave', 'Nghỉ việc riêng', 'Izin Pribadi', '私用欠勤']);
  _alias('其他', ['其他', 'other', 'Khác', 'Lainnya', 'その他']);
  _alias('年假', ['年假', 'annual', 'annual leave', 'Nghỉ phép năm', 'Cuti Tahunan', '年次休暇']);
  _alias('特休', ['特休', 'special', 'special leave', 'Nghỉ đặc biệt', 'Cuti Khusus', '特別休暇']);
  _alias('補休', ['補休', 'comp', 'compensatory', 'compensatory leave', 'Nghỉ bù', 'Cuti Kompensasi', '代休']);
  _alias('颱風假', ['颱風假', 'typhoon', 'typhoon leave', 'Nghỉ bão', 'Cuti Badai', '台風休暇']);
  function normalizeLeaveKind(raw) {
    var key = String(raw || '').normalize('NFC').trim().toLowerCase();
    return key ? (LEAVE_ALIASES[key] || null) : null;
  }
  function leaveGroupOf(kind) {
    for (var g in LEAVE_KINDS) if (LEAVE_KINDS[g].indexOf(kind) >= 0) return g;
    return null;
  }
  function validateCoordinates(lat, lng) {
    var a = Number(lat), b = Number(lng);
    if (isNaN(a) || isNaN(b)) return { valid: false, error: 'ERR_INVALID_COORDINATES' };
    if (a < -90 || a > 90) return { valid: false, error: 'ERR_INVALID_LATITUDE' };
    if (b < -180 || b > 180) return { valid: false, error: 'ERR_INVALID_LONGITUDE' };
    return { valid: true, lat: a, lng: b };
  }
  function getDistanceMeters(lat1, lng1, lat2, lng2) {
    var R = 6371000, toRad = function (d) { return (d * Math.PI) / 180; };
    var dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
    var a = Math.pow(Math.sin(dLat / 2), 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.pow(Math.sin(dLng / 2), 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  // ==========================================================================
  // 1. 日狀態（_attendance.js summarizeByDay / detectAbnormal 的移植）
  // ==========================================================================
  function _hhmmToMin(s) {
    var m = String(s || '').match(/^(\d{1,2}):(\d{2})/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }
  function _dedupeAdjacentSameType(records) {
    var sorted = records.slice().sort(function (a, b) { return String(a.time).localeCompare(String(b.time)); });
    var out = [];
    sorted.forEach(function (r) {
      if (!out.length) { out.push(r); return; }
      var last = out[out.length - 1];
      // 只合併「兩筆都是即時打卡」
      if (last.type === r.type && !last.adjustmentType && !r.adjustmentType) {
        var a = _hhmmToMin(last.time), b = _hhmmToMin(r.time);
        if (a != null && b != null && b - a <= 5) return;
      }
      out.push(r);
    });
    return out;
  }
  // C4：日狀態推導（_attendance.js _deriveDayReason 的移植）
  // 已退回的不參與；假單 已核准 > 待審；還有待審補卡 → 審核中；補卡要上下班都齊才算通過
  function _deriveDayReason(dayRecords) {
    var recs = dayRecords || [];
    var isIn = function (p) { return /上班|IN|in/i.test(p.type || ''); };
    var isOut = function (p) { return /下班|OUT|out/i.test(p.type || ''); };
    var countable = recs.filter(function (p) { return p.adjustmentType !== '補打卡' || p.audit === 'v'; });
    var hasIn = countable.some(isIn), hasOut = countable.some(isOut);
    var alive = recs.filter(function (p) { return p.audit !== 'x'; });
    var isLeave = function (p) { return p.adjustmentType === '系統請假記錄' || /請假/.test(p.type || ''); };
    var isVacation = function (p) { return /休假/.test(p.type || ''); };
    var isAdjust = function (p) { return p.adjustmentType === '補打卡'; };
    var has = function (kind, audit) { return alive.some(function (p) { return kind(p) && p.audit === audit; }); };

    if (has(isLeave, 'v')) return 'STATUS_LEAVE_APPROVED';
    if (has(isLeave, '?')) return 'STATUS_LEAVE_PENDING';
    if (has(isVacation, 'v')) return 'STATUS_VACATION_APPROVED';
    if (has(isVacation, '?')) return 'STATUS_VACATION_PENDING';
    if (has(isAdjust, '?')) return 'STATUS_REPAIR_PENDING';
    if (!hasIn && !hasOut) return 'STATUS_BOTH_MISSING';
    if (!hasIn) return 'STATUS_PUNCH_IN_MISSING';
    if (!hasOut) return 'STATUS_PUNCH_OUT_MISSING';
    if (has(isAdjust, 'v')) return 'STATUS_REPAIR_APPROVED';
    return 'STATUS_PUNCH_NORMAL';
  }
  function summarizeByDay(docs) {
    var byDay = {};
    docs.forEach(function (r) {
      if (r.timestamp == null || isNaN(r.timestamp)) return;
      var key = dayKeyOf(r.timestamp);
      var day = byDay[key] || (byDay[key] = { date: key, record: [] });
      var rec = {
        id: r.id || '',
        time: hhmmOf(r.timestamp),
        type: r.type || '',
        location: r.locationName || '',
        note: r.note || '',
        audit: r.audit || '',
        adjustmentType: r.adjustmentType || '',
        createdByAdmin: r.createdByAdmin || '',
        hasProof: !!(r.hasProof || r.proofPhoto),
      };
      var dup = day.record.find(function (p) {
        return p.time === rec.time && p.type === rec.type && p.location === rec.location;
      });
      if (!dup) day.record.push(rec);
      else if (dup.id && rec.id && dup.id === rec.id) { /* 同一份 doc */ }
      else { rec.isDuplicate = true; day.record.push(rec); }
    });

    var days = Object.keys(byDay).map(function (k) {
      var day = byDay[k];
      day.record = _dedupeAdjacentSameType(day.record);
      // 未核准 / 已拒絕的補打卡不計工時
      var countable = day.record.filter(function (p) { return p.adjustmentType !== '補打卡' || p.audit === 'v'; });
      var isIn = function (p) { return /上班|IN|in/i.test(p.type); };
      var isOut = function (p) { return /下班|OUT|out/i.test(p.type); };
      var hasIn = countable.some(isIn), hasOut = countable.some(isOut);
      var reason = _deriveDayReason(day.record);

      var hours = 0, punchInTime = '', punchOutTime = '';
      if (hasIn) punchInTime = countable.find(isIn).time;
      if (hasOut) { var outs = countable.filter(isOut); punchOutTime = outs[outs.length - 1].time; }
      if (punchInTime && punchOutTime) {
        var toMin = function (t) { var x = String(t).split(':').map(Number); return x[0] * 60 + x[1]; };
        var sorted = countable
          .filter(function (p) { return p.time && /上班|下班|IN|OUT/i.test(p.type || ''); })
          .slice().sort(function (a, b) { return String(a.time).localeCompare(String(b.time)); });
        var ranges = [], pendingIn = null;
        sorted.forEach(function (p) {
          var out = /下班|OUT/i.test(p.type || '');
          if (!out) { if (pendingIn == null) pendingIn = p.time; }
          else if (pendingIn != null) { ranges.push([pendingIn, p.time]); pendingIn = null; }
          else if (ranges.length && String(p.time) > String(ranges[ranges.length - 1][1])) {
            ranges[ranges.length - 1][1] = p.time;
          }
        });
        if (ranges.length) {
          hours = ranges.reduce(function (acc, r) { return acc + Math.max(0, (toMin(r[1]) - toMin(r[0])) / 60); }, 0);
        } else {
          hours = Math.max(0, (toMin(punchOutTime) - toMin(punchInTime)) / 60);
        }
      }
      var hasVirtual = day.record.some(function (p) { return p.adjustmentType === '系統虛擬卡'; });
      if (reason === 'STATUS_LEAVE_APPROVED' || reason === 'STATUS_VACATION_APPROVED') hours = 0;

      return {
        date: day.date, reason: reason, hours: Number(hours.toFixed(2)),
        punchInTime: punchInTime, punchOutTime: punchOutTime,
        isHoliday: false, hasVirtual: hasVirtual, record: day.record,
      };
    });
    days.sort(function (a, b) { return a.date.localeCompare(b.date); });
    return days;
  }
  function monthDocs(userId, month) {
    return state.attendance
      .filter(function (d) { return d.userId === userId && dayKeyOf(d.timestamp).slice(0, 7) === month; })
      .sort(function (a, b) { return a.timestamp - b.timestamp; });
  }
  function detectAbnormal(docs, month) {
    var byDate = {};
    summarizeByDay(docs).forEach(function (d) { byDate[d.date] = d; });
    var todayKey = dayKeyOf(Date.now());
    var result = [], counter = 0;
    for (var key = month + '-01'; key.slice(0, 7) === month; key = addDays(key, 1)) {
      if (key > todayKey) break;
      counter++;
      var day = byDate[key];
      if (!day) result.push({ date: key, reason: 'STATUS_BOTH_MISSING', id: 'abnormal-' + counter });
      else if (['STATUS_PUNCH_NORMAL', 'STATUS_LEAVE_APPROVED', 'STATUS_VACATION_APPROVED', 'STATUS_REPAIR_APPROVED']
        .indexOf(day.reason) < 0) {
        result.push({ date: key, reason: day.reason, id: 'abnormal-' + counter });
      }
    }
    return result;
  }

  // ==========================================================================
  // 2. 假資料（日期全部以「今天」動態產生）
  // ==========================================================================
  var FIXED_HOLIDAYS = {
    '01-01': '開國紀念日', '02-28': '和平紀念日', '04-04': '兒童節', '04-05': '清明節',
    '05-01': '勞動節', '09-28': '教師節', '10-10': '國慶日', '10-25': '臺灣光復節', '12-25': '行憲紀念日',
  };
  // 農曆假日：測試用近似值（不是政府公告版）
  var LUNAR_HOLIDAYS = {
    '2026-02-16': '農曆除夕', '2026-02-17': '春節', '2026-02-18': '春節', '2026-02-19': '春節', '2026-02-20': '春節',
    '2026-06-19': '端午節', '2026-09-25': '中秋節',
    '2027-02-05': '農曆除夕', '2027-02-08': '春節', '2027-02-09': '春節', '2027-02-10': '春節',
    '2027-06-09': '端午節', '2027-09-15': '中秋節',
  };
  function holidayCaption(dayKey) {
    if (state && state.testHoliday === dayKey) return '彈性放假（測試資料）';
    return LUNAR_HOLIDAYS[dayKey] || FIXED_HOLIDAYS[dayKey.slice(5)] || '';
  }

  function makeProofPhoto() {
    // 假的病假證明：用 canvas 畫一張，符合後端格式檢查（data:image/jpeg;base64,）
    try {
      var c = document.createElement('canvas');
      c.width = 640; c.height = 440;
      var g = c.getContext('2d');
      g.fillStyle = '#fdfbf3'; g.fillRect(0, 0, 640, 440);
      g.strokeStyle = '#64748b'; g.lineWidth = 4; g.strokeRect(20, 20, 600, 400);
      g.fillStyle = '#0f172a'; g.font = 'bold 34px sans-serif'; g.fillText('診斷證明書（測試資料）', 60, 100);
      g.font = '24px sans-serif';
      g.fillText('姓名：測試員工', 60, 170);
      g.fillText('診斷：上呼吸道感染，宜休養一日', 60, 220);
      g.fillText('文輝假診所　醫師 測試', 60, 270);
      g.fillStyle = '#dc2626'; g.font = 'bold 28px sans-serif'; g.fillText('UX MOCK — 非真實文件', 60, 360);
      return c.toDataURL('image/jpeg', 0.7);
    } catch (e) {
      return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    }
  }
  function avatar(text, color) {
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="' +
      color + '"/><text x="48" y="62" font-size="44" text-anchor="middle" fill="#fff" font-family="sans-serif">' +
      text + '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function buildSeed() {
    var now = Date.now();
    var today = dayKeyOf(now);
    var monthStart = today.slice(0, 8) + '01';
    var prevMonthStart = addDays(monthStart, -1).slice(0, 8) + '01';
    var iso = function (ms) { return new Date(ms).toISOString(); };

    var s = {
      seededAt: iso(now),
      today: today,
      session: { userId: null, revoked: false },
      testHoliday: null,
      employees: {},
      attendance: [],
      locations: [
        { id: 'mkLocOffice0000000001', name: '文輝舞台技術（公司）', lat: 24.1477, lng: 120.6736, radius: 100 },
        { id: 'mkLocVenue00000000002', name: '高雄巨蛋（活動場地）', lat: 22.6692, lng: 120.3022, radius: 300 },
      ],
      breaks: [
        { name: '早餐', start: '06:00', end: '06:30' },
        { name: '午餐', start: '12:00', end: '13:00' },
        { name: '晚餐', start: '19:00', end: '19:30' },
      ],
    };

    function emp(id, o) {
      s.employees[id] = Object.assign({
        email: '', name: '', picture: '', dept: '一般員工', status: '啟用',
        firstLoginTime: iso(now - 400 * DAY), lastLoginTime: iso(now - 2 * 3600 * 1000),
        preferredLanguage: 'zh-TW', punchReminder: false,
        nationality: 'taiwanese', salaryType: 'monthly', monthlySalary: 0, hourlyRate: 0,
        laborInsuranceGrade: null, hasLaborPension: true, laborPensionRate: 0,
        housingExpense: 0, incomeTaxRate: 0, customInsuredSalary: 0, resignedAt: null,
        leaveInsurance: '第2級', healthInsurance: '第2級', salary: 0,
      }, o);
    }
    emp(IDS.admin, {
      name: '測試管理員', dept: '管理員', email: 'admin@example.test', picture: avatar('管', '#4f46e5'),
      monthlySalary: 52000, laborInsuranceGrade: 11, punchReminder: true,
    });
    emp(IDS.employee, {
      name: '陳小明', email: 'ming@example.test', picture: avatar('明', '#0d9488'),
      monthlySalary: 36000, laborInsuranceGrade: 6, hasLaborPension: true, laborPensionRate: 3, punchReminder: true,
    });
    emp(IDS.foreign, {
      name: 'Nguyễn Thị Phương Thảo Nguyên', email: 'thao.nguyen@example.test',
      preferredLanguage: 'vi', nationality: 'foreign', monthlySalary: 29500, laborInsuranceGrade: 1,
      hasLaborPension: false, laborPensionRate: 0, housingExpense: 2500, incomeTaxRate: 6,
    });
    emp(IDS.hourly, {
      name: '林阿華', email: 'hua@example.test', picture: avatar('華', '#c2410c'),
      salaryType: 'hourly', hourlyRate: 220, hasLaborPension: true,
    });
    emp(IDS.inactive, {
      name: '王大同', email: 'tong@example.test', status: '已離職',
      resignedAt: iso(tsOf(addDays(monthStart, -10), '18:00')), monthlySalary: 33000,
      lastLoginTime: iso(tsOf(addDays(monthStart, -10), '08:50')),
    });
    emp(IDS.disabled, {
      name: 'Budi Santoso', email: 'budi@example.test', status: '停用',
      preferredLanguage: 'id', nationality: 'foreign', monthlySalary: 29500, hasLaborPension: false,
      lastLoginTime: iso(now - 40 * DAY),
    });

    // ----- 產生打卡 -----
    var OFFICE = s.locations[0].name, VENUE = s.locations[1].name;
    var jitter = function (day, salt) { // 決定性的小抖動（0~9 分）
      var n = 0; (day + salt).split('').forEach(function (ch) { n = (n * 31 + ch.charCodeAt(0)) % 9973; });
      return n % 10;
    };
    function add(uid, ts, type, o) {
      var e = s.employees[uid];
      var doc = Object.assign({
        id: newId(), timestamp: ts, userId: uid, dept: e.dept, name: e.name, type: type,
        coords: '(24.1477,120.6736)', lat: 24.1477, lng: 120.6736, locationName: OFFICE,
        note: '精確度: 12m | iPhone Safari', audit: '', adjustmentType: '', createdAt: ts,
      }, o || {});
      s.attendance.push(doc);
      return doc;
    }
    function real(uid, day, hhmm, type, loc) { return add(uid, tsOf(day, hhmm, 7), type, loc ? { locationName: loc } : null); }
    function makeup(uid, day, hhmm, type, audit, reasonCode, note, extra) {
      var ts = tsOf(day, hhmm);
      var applied = Math.min(now - 3600 * 1000, tsOf(addDays(day, 1), '09:1' + jitter(day, uid + type)));
      return add(uid, ts, type, Object.assign({
        lat: null, lng: null, coords: '申請時間: ' + iso(applied), locationName: '',
        note: formatMakeupNote(reasonCode, note), makeupReason: reasonCode || '',
        audit: audit, adjustmentType: '補打卡', applicationTime: applied, createdAt: applied,
      }, extra || {}));
    }
    function leave(uid, day, kind, audit, note, extra) {
      var ts = tsOf(day, '08:00');
      var applied = Math.min(now - 2 * 3600 * 1000, tsOf(addDays(day, -1), '18:2' + jitter(day, uid + kind)));
      var d = add(uid, ts, leaveGroupOf(kind), Object.assign({
        coords: '申請時間: ' + iso(applied), locationName: kind, reason: kind, leaveKindRaw: kind,
        note: note || '', audit: audit, adjustmentType: '系統請假記錄', applicationTime: applied, createdAt: applied,
      }, extra || {}));
      delete d.lat; delete d.lng;
      return d;
    }
    function virtual(uid, day, hhmm, sec, type) {
      return add(uid, tsOf(day, hhmm, sec), type, {
        coords: '系統虛擬卡', locationName: '系統虛擬卡', lat: null, lng: null, audit: 'v', adjustmentType: '系統虛擬卡',
        note: type === '下班' ? '系統自動補：跨日班 23:59 虛擬下班卡' : '系統自動補：跨日班 00:00 虛擬上班卡',
      });
    }
    function normalDay(uid, day, inBase, outBase) {
      real(uid, day, inBase.slice(0, 3) + pad(Number(inBase.slice(3)) + jitter(day, uid + 'i')), '上班');
      real(uid, day, outBase.slice(0, 3) + pad(Number(outBase.slice(3)) + jitter(day, uid + 'o')), '下班');
    }

    // W[0] = 昨天往回數的第一個上班日（週一～五、非固定國定假日）
    var W = [];
    for (var d = addDays(today, -1); d >= prevMonthStart; d = addDays(d, -1)) {
      var w = dowOf(d);
      if (w >= 1 && w <= 5 && !FIXED_HOLIDAYS[d.slice(5)] && !LUNAR_HOLIDAYS[d]) W.push(d);
    }
    var at = function (i) { return W[i] || null; };
    s.testHoliday = at(9);
    var proof = makeProofPhoto();
    var nextWorkday = function (from, n) {
      var x = from;
      while (n > 0) { x = addDays(x, 1); if (dowOf(x) >= 1 && dowOf(x) <= 5) n--; }
      return x;
    };

    // ===== 員工 A：陳小明（各種狀態都放在他身上，員工視角測得到）=====
    (function () {
      var u = IDS.employee, skip = {};
      var mark = function (day) { if (day) skip[day] = true; return day; };
      var x;
      if ((x = mark(at(0)))) real(u, x, '08:56', '上班');                              // 缺下班卡
      mark(at(1));                                                                       // 整天沒打
      if ((x = mark(at(2)))) leave(u, x, '病假', 'v', '發燒看醫生', { proofPhoto: proof, hasProof: true, reviewedBy: IDS.admin }); // 已核准請假（附證明）
      if ((x = mark(at(3)))) { real(u, x, '08:58', '上班'); makeup(u, x, '18:05', '下班', '?', 'forgot', '下班趕車忘了按'); } // 待審補卡
      if ((x = mark(at(4)))) {                                                           // 被退回的補卡
        real(u, x, '09:02', '上班');
        makeup(u, x, '21:30', '下班', 'x', 'other', '加班到九點半', { rejectReason: '當天沒有加班單，請附主管簽核後重新申請', reviewedBy: IDS.admin });
      }
      if ((x = mark(at(6)))) {                                                           // 跨日班 + 系統虛擬卡
        var nx = mark(addDays(x, 1));
        real(u, x, '20:03', '上班', VENUE); virtual(u, x, '23:59', 59, '下班');
        virtual(u, nx, '00:00', 0, '上班'); real(u, nx, '05:12', '下班', VENUE);
      }
      if ((x = mark(at(7)))) { real(u, x, '08:51', '上班'); makeup(u, x, '18:00', '下班', 'v', 'phone', '手機沒電', { reviewedBy: IDS.admin }); } // 已核准補卡
      if ((x = mark(at(8)))) {                                                           // 管理員代補
        real(u, x, '08:49', '上班');
        makeup(u, x, '18:10', '下班', 'v', '', '', {
          note: '[Admin 測試管理員 代補] 員工口頭回報忘記打卡', makeupReason: undefined,
          reviewedBy: 'admin:' + IDS.admin, createdByAdmin: IDS.admin,
        });
      }
      mark(at(9));                                                                       // 「測試資料」假日：沒出勤
      if ((x = mark(at(10)))) leave(u, x, '特休', 'v', '家庭旅遊', { reviewedBy: IDS.admin }); // 已核准休假
      if ((x = mark(at(11)))) { real(u, x, '10:34', '上班'); real(u, x, '18:02', '下班'); }   // 遲到
      if ((x = mark(at(12)))) {                                                          // 雙班
        real(u, x, '08:00', '上班'); real(u, x, '12:03', '下班');
        real(u, x, '18:01', '上班', VENUE); real(u, x, '22:14', '下班', VENUE);
      }
      if ((x = mark(at(13)))) { real(u, x, '07:58', '上班', VENUE); real(u, x, '22:41', '下班', VENUE); } // 長工時（加班）
      W.forEach(function (day) { if (!skip[day]) normalDay(u, day, '08:50', '18:00'); });
      // 假日出勤：最近一個（今天以前的）週六
      for (var sat = addDays(today, -1); sat >= prevMonthStart; sat = addDays(sat, -1)) {
        if (dowOf(sat) === 6) { if (!skip[sat]) { real(u, sat, '09:05', '上班', VENUE); real(u, sat, '15:20', '下班', VENUE); } break; }
      }
      // 未來的待審請假
      leave(u, nextWorkday(today, 3), '事假', '?', '搬家，需請假一天');
    })();

    // ===== 員工 B：越南籍長名字 =====
    (function () {
      var u = IDS.foreign, skip = {}, x;
      if ((x = at(0))) { skip[x] = 1; makeup(u, x, '08:00', '上班', '?', 'gps', 'GPS không hoạt động（定位抓不到）'); real(u, x, '17:32', '下班'); }
      if ((x = at(2))) { skip[x] = 1; leave(u, x, '病假', '?', 'Đau bụng, đi khám bác sĩ', { proofPhoto: proof, hasProof: true }); }
      if ((x = at(4))) { skip[x] = 1; }
      if ((x = at(7))) { skip[x] = 1; real(u, x, '17:35', '下班'); }
      if ((x = at(9))) { skip[x] = 1; real(u, x, '08:02', '上班', VENUE); real(u, x, '17:10', '下班', VENUE); } // 「測試假日」出勤
      W.forEach(function (day) { if (!skip[day]) normalDay(u, day, '07:50', '17:30'); });
    })();

    // ===== 員工 C：時薪制（只排部分日子）=====
    (function () {
      var u = IDS.hourly, x;
      W.forEach(function (day, i) { if (i % 2 === 0 && i !== 0) normalDay(u, day, '13:00', '18:00'); });
      if ((x = at(1))) { makeup(u, x, '13:00', '上班', '?', 'network', '店裡網路斷線'); makeup(u, x, '18:00', '下班', '?', 'network', '店裡網路斷線'); }
      leave(u, nextWorkday(today, 5), '補休', '?', '上週六支援活動補休');
    })();

    // ===== 已離職員工：只有上個月前半段有紀錄 =====
    W.forEach(function (day) { if (day < addDays(monthStart, -10)) normalDay(IDS.inactive, day, '08:45', '17:50'); });

    // ===== 管理員自己 =====
    (function () {
      var u = IDS.admin, skip = {}, x;
      if ((x = at(3))) { skip[x] = 1; real(u, x, '08:40', '上班'); makeup(u, x, '19:00', '下班', '?', 'forgot', '自己的申請不能自己審'); }
      W.forEach(function (day) { if (!skip[day]) normalDay(u, day, '08:40', '18:30'); });
    })();

    s.attendance.sort(function (a, b) { return a.timestamp - b.timestamp; });
    return s;
  }

  // 假資料存一份在 sessionStorage：重新整理後再注入可以接著測（同一分頁、同一天才沿用）
  var STORE_KEY = 'uxMockState';
  function persist() {
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, today: dayKeyOf(Date.now()), state: state })); }
    catch (e) { console.warn('[uxMock] 假資料存不進 sessionStorage（不影響本頁測試）：', e && e.message); }
  }
  function restore() {
    try {
      var raw = sessionStorage.getItem(STORE_KEY);
      if (!raw) return null;
      var saved = JSON.parse(raw);
      if (!saved || saved.v !== 1 || saved.today !== dayKeyOf(Date.now()) || !saved.state || !saved.state.employees) return null;
      return saved.state;
    } catch (e) { return null; }
  }

  var state = null;
  var calls = [];
  var linePushes = [];
  var delayMs = 150;
  var failQueue = {};
  var callSeq = 0;

  // ==========================================================================
  // 3. 身分驗證（對應 verifySession / verifyAdmin）
  // ==========================================================================
  function verifySession(p) {
    var token = p.sessionToken || p.token;
    if (!token) return { ok: false, code: 'ERR_SESSION_MISSING' };
    if (token !== FAKE_TOKEN || !state.session.userId || state.session.revoked) {
      return { ok: false, code: 'ERR_SESSION_INVALID' };
    }
    var e = state.employees[state.session.userId];
    if (!e) return { ok: false, code: 'ERR_USER_NOT_FOUND' };
    if ((e.status || '啟用') !== '啟用') return { ok: false, code: 'ERR_ACCOUNT_INACTIVE' };
    return { ok: true, user: Object.assign({ userId: state.session.userId }, e) };
  }
  function verifyAdmin(p) {
    var r = verifySession(p);
    if (!r.ok) return r;
    if (r.user.dept !== '管理員') return { ok: false, code: 'ERR_NO_PERMISSION' };
    return r;
  }
  function findDoc(id) { return state.attendance.find(function (d) { return d.id === id; }); }
  function removeDoc(id) { state.attendance = state.attendance.filter(function (d) { return d.id !== id; }); }
  function push(to, text) { linePushes.push({ at: new Date().toISOString(), to: to, text: text }); }
  function checkPunchCooldown(userId, type) {
    var latest = 0;
    state.attendance.forEach(function (d) {
      if (d.userId !== userId || (d.adjustmentType || '') !== '' || d.type !== type) return;
      if (d.timestamp >= Date.now() - 60000 && d.timestamp > latest) latest = d.timestamp;
    });
    if (latest > 0) {
      var remain = Math.ceil((60000 - (Date.now() - latest)) / 1000);
      if (remain > 0) return { ok: false, code: 'ERR_PUNCH_COOLDOWN', params: { seconds: remain } };
    }
    return { ok: true };
  }
  function effectiveUser(session, requested) {
    return session.user.dept === '管理員' && requested ? requested : session.user.userId;
  }

  // ==========================================================================
  // 4. 各 action 的假實作（一支對一支，照後端原始碼）
  // ==========================================================================
  var handlers = {
    // ----- 身分 -----
    checkSession: function (p) {
      var r = verifySession(p);
      if (!r.ok) return { ok: false, code: r.code };
      var e = state.employees[r.user.userId];
      if (typeof p.language === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(p.language)) e.preferredLanguage = p.language;
      return {
        ok: true,
        user: {
          userId: r.user.userId, name: e.name || '', picture: e.picture || '',
          dept: e.dept || '員工', punchReminder: e.punchReminder === true,
        },
      };
    },
    getLoginUrl: function () {
      // 真後端回 LINE 授權網址，前端會直接 location.href 過去；
      // 這裡回同頁 + hash（不會重新載入、不會離開本機），並提示測試員改用 uxMock.login()
      console.info('[uxMock] 假後端沒有 LINE 登入，請改用 await uxMock.login("employee" | "admin")');
      return { url: location.origin + location.pathname + '#mock-line-login', state: 'mock-state-' + Date.now() };
    },
    getProfile: function (p) {
      if (!(p.otoken || p.code)) return { ok: false, code: 'ERR_MISSING_CODE' };
      var uid = state.session.userId || IDS.employee;
      state.session = { userId: uid, revoked: false };
      return { ok: true, code: 'WELCOME_BACK', params: { name: state.employees[uid].name }, sToken: FAKE_TOKEN };
    },
    logout: function () {
      state.session.revoked = true;
      return { ok: true };
    },

    // ----- 打卡寫入 -----
    punch: function (p) {
      if (!isValidPunchType(p.type)) return { ok: false, code: 'ERR_INVALID_PUNCH_TYPE' };
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      var v = validateCoordinates(p.lat, p.lng);
      if (!v.valid) return { ok: false, code: v.error };
      var locationName = null, minD = Infinity, best = null;
      for (var i = 0; i < state.locations.length; i++) {
        var loc = state.locations[i];
        var dist = getDistanceMeters(v.lat, v.lng, loc.lat, loc.lng);
        if (dist < minD) { minD = dist; best = { name: loc.name, distance: dist, radius: loc.radius }; }
        if (dist <= loc.radius) { locationName = loc.name; break; }
      }
      if (!locationName) {
        if (best) {
          return {
            ok: false, code: 'ERR_OUT_OF_RANGE_WITH_DISTANCE',
            params: { distance: Math.round(best.distance), location: best.name, radius: best.radius },
          };
        }
        return { ok: false, code: 'ERR_OUT_OF_RANGE' };
      }
      var cd = checkPunchCooldown(s.user.userId, p.type);
      if (!cd.ok) return cd;
      var now = Date.now();
      state.attendance.push({
        id: newId(), timestamp: now, userId: s.user.userId, dept: s.user.dept || '', name: s.user.name || '',
        type: p.type, coords: '(' + v.lat + ',' + v.lng + ')', lat: v.lat, lng: v.lng,
        locationName: locationName, note: clampText(p.note), audit: '', adjustmentType: '', createdAt: now,
      });
      return {
        ok: true, code: 'PUNCH_SUCCESS', params: { type: p.type || '' },
        backend_timings: { total: '42', session: '3', validate: '0', locations: '5', distance: '0', append: '21', aggregate: '13' },
      };
    },
    punchWithoutLocation: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      if (!isValidPunchType(p.type)) return { ok: false, code: 'ERR_INVALID_PUNCH_TYPE' };
      var cd = checkPunchCooldown(a.user.userId, p.type);
      if (!cd.ok) return cd;
      var now = Date.now();
      state.attendance.push({
        id: newId(), timestamp: now, userId: a.user.userId, dept: a.user.dept || '', name: a.user.name || '',
        type: p.type, coords: '無定位', locationName: '管理員手動授權', note: clampText(p.note),
        audit: '', adjustmentType: '', createdAt: now,
      });
      return { ok: true, code: 'PUNCH_SUCCESS_ADMIN', params: { type: p.type } };
    },
    adjustPunch: function (p) {
      if (['上班', '下班'].indexOf(p.type) < 0) return { ok: false, code: 'ERR_INVALID_PUNCH_TYPE' };
      var reasonCode = p.reason === undefined || p.reason === null || p.reason === '' ? '' : String(p.reason);
      if (reasonCode && !MAKEUP_REASONS[reasonCode]) return { ok: false, code: 'ERR_INVALID_MAKEUP_REASON' };
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      var punchDate = p.datetime ? new Date(p.datetime) : new Date();
      if (!isReasonableAttendanceDate(punchDate)) return { ok: false, code: 'ERR_INVALID_DATETIME' };
      var timeErr = checkMakeupTime(punchDate);
      if (timeErr) return { ok: false, code: timeErr.code, params: timeErr.params };
      var vLat = null, vLng = null;
      if (p.lat !== undefined && p.lng !== undefined) {
        var v = validateCoordinates(p.lat, p.lng);
        if (v.valid) { vLat = v.lat; vLng = v.lng; }
      }
      var now = Date.now();
      var id = newId();
      state.attendance.push({
        id: id, timestamp: punchDate.getTime(), userId: s.user.userId, dept: s.user.dept || '', name: s.user.name || '',
        type: p.type, lat: vLat, lng: vLng, coords: '申請時間: ' + new Date(now).toISOString(), locationName: '',
        note: formatMakeupNote(reasonCode, p.note), makeupReason: reasonCode, audit: '?', adjustmentType: '補打卡',
        applicationTime: now, createdAt: now,
      });
      push('admins(排除申請人)', '🕒 新補打卡申請：' + s.user.name + ' ' + p.type + ' ' + formatTaipei(punchDate.getTime()));
      return { ok: true, code: 'ADJUST_PUNCH_SUCCESS', params: { type: p.type || '' } };
    },
    adjustPunchAsAdmin: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      var target = String(p.targetUserId || '').trim();
      if (!target) return { ok: false, code: 'ERR_MISSING_TARGET_USER', msg: '缺少 targetUserId' };
      if (!isValidDocId(target)) return { ok: false, code: 'ERR_MISSING_TARGET_USER', msg: 'targetUserId 格式不正確' };
      if (target === a.user.userId) return { ok: false, code: 'ERR_CANNOT_SELF_APPROVE', msg: '不可代自己補卡（等同自審自批）' };
      if (!isValidPunchType(p.type)) return { ok: false, code: 'ERR_INVALID_PUNCH_TYPE' };
      var punchDate = p.datetime ? new Date(p.datetime) : new Date();
      if (!isReasonableAttendanceDate(punchDate)) return { ok: false, code: 'ERR_INVALID_DATETIME' };
      var timeErr = checkMakeupTime(punchDate, { isAdmin: true });
      if (timeErr) return { ok: false, code: timeErr.code, params: timeErr.params };
      var vLat = null, vLng = null;
      if (p.lat !== undefined && p.lng !== undefined && p.lat !== null && p.lng !== null) {
        var v = validateCoordinates(p.lat, p.lng);
        if (!v.valid) return { ok: false, code: v.error };
        vLat = v.lat; vLng = v.lng;
      }
      var t = state.employees[target];
      if (!t) return { ok: false, code: 'ERR_USER_NOT_FOUND', msg: '目標員工不存在' };
      var adminName = a.user.name || '(未命名)';
      var safeNote = clampText(p.note);
      var now = Date.now();
      state.attendance.push({
        id: newId(), timestamp: punchDate.getTime(), userId: target, dept: t.dept || '', name: t.name || '',
        type: p.type, lat: vLat, lng: vLng, coords: '申請時間: ' + new Date(now).toISOString(), locationName: '',
        note: safeNote ? '[Admin ' + adminName + ' 代補] ' + safeNote : '[Admin ' + adminName + ' 代補]',
        audit: 'v', adjustmentType: '補打卡', applicationTime: now, reviewedAt: now,
        reviewedBy: 'admin:' + a.user.userId, createdByAdmin: a.user.userId, createdAt: now,
      });
      push('admins(排除操作者)', '🛠️ Admin 代員工補卡：' + t.name + ' ' + p.type + ' ' + formatTaipei(punchDate.getTime()));
      return { ok: true, code: 'ADJUST_PUNCH_AS_ADMIN_SUCCESS', params: { type: p.type, targetUserId: target } };
    },
    updateAdjustRequest: function (p) {
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      var id = String(p.id || '').trim();
      var rawNote = clampText(p.note);
      var given = !(p.reason === undefined || p.reason === null || p.reason === '');
      if (given && !MAKEUP_REASONS[String(p.reason)]) return { ok: false, code: 'ERR_INVALID_MAKEUP_REASON' };
      if (!id) return { ok: false, code: 'ERR_MISSING_ID', msg: '缺少申請 id' };
      if (!isValidDocId(id)) return { ok: false, code: 'ERR_MISSING_ID', msg: '申請 id 格式不正確' };
      if (!p.datetime) return { ok: false, code: 'ERR_INVALID_DATETIME', msg: '缺少 datetime' };
      var newDate = new Date(p.datetime);
      if (!isReasonableAttendanceDate(newDate)) return { ok: false, code: 'ERR_INVALID_DATETIME' };
      var timeErr = checkMakeupTime(newDate);
      if (timeErr) return { ok: false, code: timeErr.code, params: timeErr.params };
      var d = findDoc(id);
      var ownErr = ownPendingRequestError(d, s.user.userId);
      if (ownErr) return { ok: false, code: ownErr };
      var reasonCode = given ? String(p.reason) : String(d.makeupReason || '');
      d.timestamp = newDate.getTime();
      d.note = formatMakeupNote(reasonCode, rawNote);
      d.makeupReason = reasonCode;
      d.updatedAt = Date.now();
      push('admins(排除申請人)', '✏️ 補打卡申請已修改：' + s.user.name + ' ' + d.type + ' ' + formatTaipei(d.timestamp));
      return { ok: true, code: 'UPDATE_ADJUST_REQUEST_SUCCESS', id: id };
    },
    deleteAdjustRequest: function (p) {
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      var id = String(p.id || '').trim();
      if (!id) return { ok: false, code: 'ERR_MISSING_ID', msg: '缺少申請 id' };
      if (!isValidDocId(id)) return { ok: false, code: 'ERR_MISSING_ID', msg: '申請 id 格式不正確' };
      var d = findDoc(id);
      // C6：自己「待審」的補卡或請假／休假單都可以取消（照片存在同一筆，一起消失）
      var ownErr = ownPendingRequestError(d, s.user.userId, { allowLeave: true });
      if (ownErr) return { ok: false, code: ownErr };
      removeDoc(id);
      return { ok: true, code: 'DELETE_ADJUST_REQUEST_SUCCESS', deletedId: id };
    },
    deleteAttendance: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      var id = String(p.id || '').trim();
      if (!id) return { ok: false, code: 'ERR_MISSING_ID', msg: '缺少 attendance id' };
      if (!isValidDocId(id)) return { ok: false, code: 'ERR_MISSING_ID', msg: 'attendance id 格式不正確' };
      var d = findDoc(id);
      if (!d) return { ok: false, code: 'ERR_NOT_FOUND', msg: 'attendance 紀錄不存在' };
      if (['', '補打卡', '系統虛擬卡'].indexOf(d.adjustmentType || '') < 0) {
        return { ok: false, code: 'ERR_NOT_DELETABLE', msg: '請假記錄不可刪除，請改用編輯修改假別' };
      }
      removeDoc(id);
      return { ok: true, code: 'DELETE_ATTENDANCE_SUCCESS', deletedId: id, affectedUserId: d.userId };
    },
    updateAttendanceAsAdmin: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      var id = String(p.id || '').trim();
      if (!id) return { ok: false, code: 'ERR_MISSING_ID', msg: '缺少 attendance id' };
      if (!isValidDocId(id)) return { ok: false, code: 'ERR_MISSING_ID', msg: 'attendance id 格式不正確' };
      var d = findDoc(id);
      if (!d) return { ok: false, code: 'ERR_NOT_FOUND', msg: 'attendance 紀錄不存在' };
      var upd = {};
      if (p.timestamp !== undefined) {
        var nd = new Date(p.timestamp);
        if (!isReasonableAttendanceDate(nd)) return { ok: false, code: 'ERR_INVALID_DATETIME' };
        if (d.adjustmentType !== '系統請假記錄') { // F1
          var te = checkMakeupTime(nd, { isAdmin: true });
          if (te) return { ok: false, code: te.code };
        }
        upd.timestamp = nd.getTime();
      }
      if (p.type !== undefined && p.type !== '') {
        if (!isValidPunchType(p.type)) return { ok: false, code: 'ERR_INVALID_TYPE', msg: "type 只能為 '上班' 或 '下班'" };
        upd.type = p.type;
      }
      if (p.note !== undefined) upd.note = clampText(p.note);
      if (p.audit !== undefined && p.audit !== '') {
        if (['?', 'v', 'x'].indexOf(p.audit) < 0) return { ok: false, code: 'ERR_INVALID_AUDIT', msg: "audit 只能為 '?' / 'v' / 'x'" };
        upd.audit = p.audit;
        if (p.audit !== '?') { upd.reviewedAt = Date.now(); upd.reviewedBy = 'admin:' + a.user.userId; }
      }
      if (p.locationName !== undefined) upd.locationName = clampText(p.locationName);
      if (!Object.keys(upd).length) return { ok: false, code: 'ERR_NO_FIELDS_TO_UPDATE', msg: '沒有指定要更新的欄位' };
      if (d.adjustmentType === '系統請假記錄') { // F2
        var ra = upd.audit || d.audit;
        if ((ra === '?' || ra === 'v') && (d.audit === 'x' || upd.timestamp !== undefined)) {
          var dk = dayKeyOf(upd.timestamp !== undefined ? upd.timestamp : d.timestamp);
          var others = state.attendance.filter(function (x) { return x !== d && x.userId === d.userId && dayKeyOf(x.timestamp) === dk; });
          if (hasActiveLeave(others)) return { ok: false, code: 'ERR_LEAVE_DUPLICATE' };
        }
      }
      upd.editedByAdmin = a.user.userId;
      upd.editedAt = Date.now();
      Object.assign(d, upd);
      return { ok: true, code: 'UPDATE_ATTENDANCE_SUCCESS', id: id };
    },
    updateLeaveAsAdmin: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      var id = String(p.id || '').trim();
      if (!id || !isValidDocId(id)) return { ok: false, code: 'ERR_MISSING_ID' };
      var group = String(p.leaveGroup || ''), kind = String(p.leaveKind || '');
      if (!LEAVE_KINDS[group] || LEAVE_KINDS[group].indexOf(kind) < 0) {
        return { ok: false, code: 'ERR_INVALID_LEAVE_TYPE', msg: '假別不在白名單' };
      }
      var d = findDoc(id);
      if (!d) return { ok: false, code: 'ERR_NOT_FOUND' };
      if (d.adjustmentType !== '系統請假記錄') return { ok: false, code: 'ERR_NOT_LEAVE', msg: '僅能修改請假/休假記錄的假別' };
      Object.assign(d, { type: group, reason: kind, locationName: kind, editedByAdmin: a.user.userId, editedAt: Date.now() });
      return { ok: true, code: 'UPDATE_LEAVE_SUCCESS', leaveGroup: group, leaveKind: kind };
    },

    // ----- 查詢 -----
    getLocations: function (p) {
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      return {
        ok: true,
        locations: state.locations.map(function (l) {
          return { id: l.id, name: l.name, lat: l.lat, lng: l.lng, scope: l.radius, radius: l.radius };
        }),
      };
    },
    getHolidays: function (p) {
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      var year = Number(p.year);
      if (!Number.isInteger(year) || year < 2020 || year > new Date().getUTCFullYear() + 2) {
        return { ok: false, code: 'ERR_INVALID_YEAR' };
      }
      var WEEK = ['日', '一', '二', '三', '四', '五', '六'];
      var records = [];
      for (var d = year + '-01-01'; d.slice(0, 4) === String(year); d = addDays(d, 1)) {
        var w = dowOf(d), cap = holidayCaption(d);
        records.push({
          date_format: d.replace(/-/g, '/'), isHoliday: w === 0 || w === 6 || !!cap,
          caption: cap, week_chinese: WEEK[w],
        });
      }
      return { ok: true, year: year, records: records };
    },
    getCalendarSummary: function (p) {
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      if (!isValidMonth(p.month)) return { ok: false, code: 'ERR_MISSING_MONTH' };
      if (p.userId && !isValidDocId(p.userId)) return { ok: false, code: 'ERR_NO_PERMISSION' };
      return { ok: true, records: { dailyStatus: summarizeByDay(monthDocs(effectiveUser(s, p.userId), p.month)) } };
    },
    getAttendanceDetails: function (p) {
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      if (!isValidMonth(p.month)) return { ok: false, code: 'ERR_MISSING_MONTH' };
      var req = p.userId || p.targetUserId;
      if (req && !isValidDocId(req)) return { ok: false, code: 'ERR_NO_PERMISSION' };
      return { ok: true, records: { dailyStatus: summarizeByDay(monthDocs(effectiveUser(s, req), p.month)) } };
    },
    getCompleteAttendanceRecords: function (p) {
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      if (!isValidMonth(p.month)) return { ok: false, code: 'ERR_MISSING_MONTH' };
      var req = p.userId || p.targetUserId;
      if (req && !isValidDocId(req)) return { ok: false, code: 'ERR_NO_PERMISSION' };
      return {
        ok: true,
        records: monthDocs(effectiveUser(s, req), p.month).map(function (r) {
          return {
            date: new Date(r.timestamp).toISOString(), userId: r.userId, salary: null, name: r.name, type: r.type,
            gps: r.coords || '', location: r.locationName || '', note: r.note || '', audit: r.audit || '', device: '',
          };
        }),
      };
    },
    getAbnormalRecords: function (p) {
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      if (!isValidMonth(p.month)) return { ok: false, code: 'ERR_MISSING_MONTH' };
      if (p.userId && !isValidDocId(p.userId)) return { ok: false, code: 'ERR_NO_PERMISSION' };
      return { ok: true, records: detectAbnormal(monthDocs(effectiveUser(s, p.userId), p.month), p.month) };
    },

    // ----- 請假與審核 -----
    submitLeave: function (p) {
      var reason = clampText(p.reason), note = clampText(p.note);
      if (!p.date || !p.type || !reason) return { ok: false, code: 'ERR_MISSING_PARAMS' };
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      var punchDate = new Date(p.date);
      if (!isReasonableAttendanceDate(punchDate)) return { ok: false, code: 'ERR_INVALID_DATE' };
      var proof = null;
      if (p.photo) {
        if (typeof p.photo !== 'string' || !/^data:image\/(jpeg|jpg|png|webp);base64,/.test(p.photo)) {
          return { ok: false, code: 'ERR_INVALID_PHOTO', msg: '照片格式不正確' };
        }
        if (p.photo.length > 720000) return { ok: false, code: 'ERR_PHOTO_TOO_LARGE', msg: '照片太大，請重新拍攝' };
        proof = p.photo;
      }
      var kind = normalizeLeaveKind(reason);
      if (!kind) return { ok: false, code: 'ERR_INVALID_LEAVE_TYPE' };
      var typeText = leaveGroupOf(kind);
      if (!typeText) return { ok: false, code: 'ERR_INVALID_LEAVE_TYPE' };
      if (['leave', 'vacation', '請假', '休假'].indexOf(String(p.type)) < 0) return { ok: false, code: 'ERR_INVALID_LEAVE_TYPE' };
      // C1：同一天已有待審或已核准的假單就拒絕
      var leaveDay = dayKeyOf(punchDate.getTime());
      var sameDay = state.attendance.filter(function (d) {
        return d.userId === s.user.userId && dayKeyOf(d.timestamp) === leaveDay;
      });
      if (hasActiveLeave(sameDay)) return { ok: false, code: 'ERR_LEAVE_DUPLICATE' };
      var now = Date.now(), id = newId();
      var doc = {
        id: id, timestamp: punchDate.getTime(), userId: s.user.userId, dept: s.user.dept || '', name: s.user.name || '',
        type: typeText, coords: '申請時間: ' + new Date(now).toISOString(), locationName: kind, reason: kind,
        leaveKindRaw: reason, note: note || '', audit: '?', adjustmentType: '系統請假記錄',
        applicationTime: now, createdAt: now,
      };
      if (proof) { doc.proofPhoto = proof; doc.hasProof = true; }
      state.attendance.push(doc);
      push('admins(排除申請人)', '📋 新' + typeText + '申請：' + s.user.name + ' ' + p.date + ' ' + kind + (proof ? '（已附證明照片）' : ''));
      return { ok: true, msg: typeText === '請假' ? '請假申請已提交' : '休假申請已提交', id: id };
    },
    getLeaveProof: function (p) {
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      var id = String(p.id || '').trim();
      if (!id || !isValidDocId(id)) return { ok: false, code: 'ERR_MISSING_ID' };
      var d = findDoc(id);
      if (!d) return { ok: false, code: 'ERR_NOT_FOUND' };
      if (s.user.dept !== '管理員' && d.userId !== s.user.userId) return { ok: false, code: 'ERR_NO_PERMISSION' };
      if (!d.proofPhoto) return { ok: false, code: 'ERR_NO_PROOF' };
      return { ok: true, photo: d.proofPhoto };
    },
    getReviewRequest: function (p) {
      var requested = String(p.userId || '').trim();
      if (requested && !isValidDocId(requested)) return { ok: false, code: 'ERR_NO_PERMISSION' };
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      if (!requested && s.user.dept !== '管理員') return { ok: false, code: 'ERR_NO_PERMISSION' };
      if (requested && requested !== s.user.userId && s.user.dept !== '管理員') return { ok: false, code: 'ERR_NO_PERMISSION' };
      var audit = ['?', 'v', 'x', 'all'].indexOf(p.audit) >= 0 ? p.audit : '?';
      var limit = Math.min(Math.max(Number(p.limit) || 50, 1), 500);
      var daysBack = Math.min(Math.max(Number(p.daysBack) || 90, 1), 365);
      var since = Date.now() - daysBack * DAY;
      var list = state.attendance.filter(function (d) {
        if (audit !== '?' && d.timestamp < since) return false;
        if (audit !== 'all' && d.audit !== audit) return false;
        if (requested && d.userId !== requested) return false;
        return true;
      }).sort(function (a, b) { return b.timestamp - a.timestamp; }).slice(0, limit); // 後端也是先 limit 再濾掉非申請類
      var reviewRequest = list.map(function (d) {
        var adj = d.adjustmentType || '';
        var isLeave = adj === '系統請假記錄', isAdjust = adj === '補打卡';
        if (!isLeave && !isAdjust) return null;
        return {
          id: d.id, userId: d.userId || '', name: d.name || '', type: d.type || '',
          kind: isLeave ? 'leave' : 'adjust', adjustmentType: adj,
          remark: isLeave ? d.reason || d.locationName || '' : adj,
          note: d.note || '', rejectReason: d.rejectReason || '',
          applicationTime: formatTaipei(d.applicationTime), targetTime: formatTaipei(d.timestamp),
          date: formatTaipei(d.timestamp).slice(0, 10), audit: d.audit || '?', hasProof: !!d.proofPhoto,
        };
      }).filter(Boolean);
      return { ok: true, reviewRequest: reviewRequest };
    },
    approveReview: function (p) { return review(p, 'approve'); },
    rejectReview: function (p) { return review(p, 'reject'); },

    // ----- 管理員：地點 -----
    addLocation: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      var name = clampText(p.name).trim();
      if (!name) return { ok: false, code: 'ERR_MISSING_NAME' };
      var v = validateCoordinates(p.lat, p.lng);
      if (!v.valid) return { ok: false, code: v.error };
      var r = p.radius === undefined || p.radius === '' ? 100 : Number(p.radius);
      if (isNaN(r) || r < 10 || r > 10000) return { ok: false, code: 'ERR_INVALID_RADIUS', msg: 'radius must be 10–10000 (meters)' };
      var id = newId();
      state.locations.push({ id: id, name: name, lat: v.lat, lng: v.lng, radius: r });
      return { ok: true, code: '新增地點成功', id: id };
    },
    updateLocation: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      var id = String(p.id || '').trim();
      if (!id || !isValidDocId(id)) return { ok: false, code: 'ERR_MISSING_ID' };
      var name = clampText(p.name).trim();
      if (!name) return { ok: false, code: 'ERR_MISSING_NAME' };
      var v = validateCoordinates(p.lat, p.lng);
      if (!v.valid) return { ok: false, code: v.error };
      var r = p.radius === undefined || p.radius === '' ? 100 : Number(p.radius);
      if (isNaN(r) || r < 10 || r > 10000) return { ok: false, code: 'ERR_INVALID_RADIUS', msg: 'radius must be 10–10000 (meters)' };
      var loc = state.locations.find(function (l) { return l.id === id; });
      if (!loc) return { ok: false, code: 'ERR_LOCATION_NOT_FOUND' };
      Object.assign(loc, { name: name, lat: v.lat, lng: v.lng, radius: r });
      return { ok: true, code: 'MSG_LOCATION_UPDATED', id: id };
    },
    deleteLocation: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      var id = String(p.id || '').trim();
      if (!id || !isValidDocId(id)) return { ok: false, code: 'ERR_MISSING_ID' };
      if (!state.locations.some(function (l) { return l.id === id; })) return { ok: false, code: 'ERR_LOCATION_NOT_FOUND' };
      state.locations = state.locations.filter(function (l) { return l.id !== id; });
      return { ok: true, code: 'MSG_LOCATION_DELETED', id: id };
    },

    // ----- 管理員：員工 -----
    getEmployeeList: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      return {
        ok: true,
        employeesList: Object.keys(state.employees).map(function (id) {
          var d = state.employees[id];
          var dept = String(d.dept || '').trim();
          var foreign = d.nationality === 'foreign';
          return {
            userId: id, email: d.email || '', name: d.name || '', picture: d.picture || '',
            firstLoginTime: d.firstLoginTime || null, dept: dept, salary: Number(d.salary || 0),
            leaveInsurance: d.leaveInsurance || '第2級', healthInsurance: d.healthInsurance || '第2級',
            housingExpense: Number(d.housingExpense || 0), incomeTaxRate: Number(d.incomeTaxRate || 0),
            customInsuredSalary: Number(d.customInsuredSalary || 0), status: d.status || '啟用',
            resignedAt: d.resignedAt || null, preferredLanguage: d.preferredLanguage || '',
            punchReminder: d.punchReminder === true, lastLoginTime: d.lastLoginTime || null,
            isAdmin: dept === '管理員' || /admin/i.test(dept), lineUserId: id,
            nationality: foreign ? 'foreign' : 'taiwanese', salaryType: d.salaryType || 'monthly',
            monthlySalary: Number(d.monthlySalary || 0), hourlyRate: Number(d.hourlyRate || 0),
            laborInsuranceGrade: d.laborInsuranceGrade != null ? Number(d.laborInsuranceGrade) : null,
            hasLaborPension: foreign ? false : d.hasLaborPension !== false,
            laborPensionRate: foreign ? 0 : Number(d.laborPensionRate || 0),
          };
        }),
      };
    },
    setEmployeeStatus: function (p) {
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      var userId = String(p.userId || '').trim(), field = String(p.field || ''), value = p.value;
      if (!userId) return { ok: false, code: 'ERR_MISSING_USER_ID', msg: 'userId required' };
      if (!isValidDocId(userId)) return { ok: false, code: 'ERR_MISSING_USER_ID', msg: 'userId 格式不正確' };
      if (['isAdmin', 'active', 'resign', 'punchReminder'].indexOf(field) < 0) {
        return { ok: false, code: 'ERR_INVALID_FIELD', msg: "field must be 'isAdmin', 'active', 'resign', or 'punchReminder'" };
      }
      if (typeof value !== 'boolean') return { ok: false, code: 'ERR_INVALID_VALUE', msg: 'value must be boolean' };
      if (field === 'resign' && value !== true) return { ok: false, code: 'ERR_INVALID_VALUE', msg: 'resign can only be set to true' };
      var isSelf = s.user.userId === userId, isAdmin = s.user.dept === '管理員';
      if (!isAdmin && !(isSelf && field === 'punchReminder')) return { ok: false, code: 'ERR_NO_PERMISSION' };
      if (isSelf && field !== 'punchReminder') return { ok: false, code: 'ERR_CANNOT_MODIFY_SELF', msg: 'cannot change your own admin/active status' };
      var e = state.employees[userId];
      if (!e) return { ok: false, code: 'ERR_USER_NOT_FOUND', msg: 'target employee not found' };
      var update = { updatedBy: s.user.userId };
      if (field === 'isAdmin') update.dept = value ? '管理員' : '一般員工';
      else if (field === 'active') { update.status = value ? '啟用' : '停用'; if (value) e.resignedAt = null; }
      else if (field === 'resign') { update.status = '已離職'; update.resignedAt = new Date().toISOString(); }
      else update.punchReminder = value;
      Object.assign(e, update);
      return { ok: true, field: field, value: value, applied: update };
    },
    setEmployeeSalaryProfile: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      var userId = String(p.userId || '').trim();
      if (!userId) return { ok: false, code: 'ERR_MISSING_USER_ID', msg: 'userId required' };
      if (!/^[A-Za-z0-9_-]+$/.test(userId)) return { ok: false, code: 'ERR_MISSING_USER_ID', msg: 'userId 格式不正確' };
      var MIN = { 2026: [29500, 196], 2027: [30900, 205] };
      var year = new Date(Date.now() + TPE).getUTCFullYear();
      var years = Object.keys(MIN).map(Number).sort(function (x, y) { return x - y; });
      var hit = years.filter(function (y) { return y <= year; }).pop() || years[0];
      var minMonthly = MIN[hit][0], minHourly = MIN[hit][1];
      var MAX = 10000000, u = {};
      if (p.nationality !== undefined) {
        var n = String(p.nationality);
        if (['taiwanese', 'foreign'].indexOf(n) < 0) return { ok: false, code: 'ERR_INVALID_NATIONALITY', msg: "nationality must be 'taiwanese' or 'foreign'" };
        u.nationality = n;
        if (n === 'foreign') { u.hasLaborPension = false; u.laborPensionRate = 0; }
      }
      if (p.salaryType !== undefined) {
        var t = String(p.salaryType);
        if (['monthly', 'hourly'].indexOf(t) < 0) return { ok: false, code: 'ERR_INVALID_SALARY_TYPE', msg: "salaryType must be 'monthly' or 'hourly'" };
        u.salaryType = t;
      }
      if (p.monthlySalary !== undefined) {
        var ms = Number(p.monthlySalary);
        if (!Number.isFinite(ms) || ms < 0 || ms > MAX) return { ok: false, code: 'ERR_INVALID_MONTHLY_SALARY', msg: 'monthlySalary must be finite number 0..MAX_MONEY' };
        if (p.salaryType !== 'hourly' && ms > 0 && ms < minMonthly) {
          return { ok: false, code: 'ERR_BELOW_MIN_WAGE', msg: 'monthlySalary must be ≥ ' + minMonthly + ' (minimum wage) or 0 to clear' };
        }
        u.monthlySalary = ms;
      }
      if (p.hourlyRate !== undefined) {
        var hr = Number(p.hourlyRate);
        if (!Number.isFinite(hr) || hr < 0 || hr > MAX) return { ok: false, code: 'ERR_INVALID_HOURLY_RATE', msg: 'hourlyRate must be finite number 0..MAX_MONEY' };
        if (p.salaryType === 'hourly' && hr > 0 && hr < minHourly) {
          return { ok: false, code: 'ERR_BELOW_MIN_WAGE', msg: 'hourlyRate must be ≥ ' + minHourly + ' (minimum wage) or 0 to clear' };
        }
        u.hourlyRate = hr;
      }
      if (p.laborInsuranceGrade !== undefined) {
        var g = Number(p.laborInsuranceGrade);
        if (!Number.isInteger(g) || g < 1 || g > 11) return { ok: false, code: 'ERR_INVALID_GRADE', msg: 'laborInsuranceGrade must be integer 1-11' };
        u.laborInsuranceGrade = g;
      }
      if (p.hasLaborPension !== undefined) u.hasLaborPension = !!p.hasLaborPension;
      if (p.laborPensionRate !== undefined) {
        var pr = Number(p.laborPensionRate);
        if (isNaN(pr) || pr < 0 || pr > 6) return { ok: false, code: 'ERR_INVALID_PENSION_RATE', msg: 'laborPensionRate must be 0-6' };
        u.laborPensionRate = pr;
      }
      if (p.housingExpense !== undefined) {
        var h = Number(p.housingExpense);
        if (!Number.isFinite(h) || h < 0 || h > MAX) return { ok: false, code: 'ERR_INVALID_HOUSING_EXPENSE', msg: 'housingExpense must be finite number 0..MAX_MONEY' };
        u.housingExpense = h;
      }
      if (p.incomeTaxRate !== undefined) {
        var tr = Number(p.incomeTaxRate);
        if (isNaN(tr) || tr < 0 || tr > 30) return { ok: false, code: 'ERR_INVALID_INCOME_TAX_RATE', msg: 'incomeTaxRate must be 0-30 (%)' };
        u.incomeTaxRate = tr;
      }
      if (p.customInsuredSalary !== undefined) {
        var c = Number(p.customInsuredSalary);
        if (!Number.isFinite(c) || c < 0 || c > MAX) return { ok: false, code: 'ERR_INVALID_CUSTOM_INSURED', msg: 'customInsuredSalary must be finite number 0..MAX_MONEY' };
        u.customInsuredSalary = c;
      }
      var keys = Object.keys(u);
      if (!keys.length) return { ok: false, code: 'ERR_NO_FIELDS', msg: 'no salary fields provided' };
      var e = state.employees[userId];
      if (!e) return { ok: false, code: 'ERR_USER_NOT_FOUND', msg: 'target employee not found' };
      Object.assign(e, u);
      return { ok: true, updatedFields: keys };
    },

    // ----- 公司設定 / 通知 -----
    getBreakTimes: function (p) {
      var s = verifySession(p);
      if (!s.ok) return { ok: false, code: s.code };
      return { ok: true, breaks: state.breaks };
    },
    setBreakTimes: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      if (!Array.isArray(p.breaks)) return { ok: false, code: 'ERR_INVALID_INPUT', msg: 'breaks must be an array' };
      if (p.breaks.length > 10) return { ok: false, code: 'ERR_TOO_MANY_BREAKS', msg: 'max 10 breaks' };
      var RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
      var toMin = function (x) { var m = RE.exec(x); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
      var cleaned = [];
      for (var i = 0; i < p.breaks.length; i++) {
        var b = p.breaks[i] || {};
        var name = clampText(b.name).trim(), start = String(b.start || '').trim(), end = String(b.end || '').trim();
        if (!name) return { ok: false, code: 'ERR_BREAK_NAME_EMPTY', msg: 'name required' };
        var sm = toMin(start), em = toMin(end);
        if (sm == null || em == null) return { ok: false, code: 'ERR_BREAK_TIME_FORMAT', msg: 'start/end must be HH:MM' };
        if (em <= sm) return { ok: false, code: 'ERR_BREAK_TIME_ORDER', msg: 'end must be later than start' };
        cleaned.push({ name: name, start: start, end: end });
      }
      // C3：時段重疊就拒絕，params 帶出是哪兩段
      var overlap = findBreakOverlap(cleaned);
      if (overlap) return { ok: false, code: 'ERR_BREAK_OVERLAP', params: overlap };
      state.breaks = cleaned;
      return { ok: true, breaks: cleaned };
    },
    testNotification: function (p) {
      var a = verifyAdmin(p);
      if (!a.ok) return { ok: false, code: a.code };
      var admins = Object.keys(state.employees).filter(function (id) { return state.employees[id].dept === '管理員'; });
      push('admins', '🧪 測試通知（假後端，沒有真的發 LINE）');
      return { ok: true, msg: '測試通知發送成功', adminCount: admins.length, result: { ok: true, sent: admins.length, failed: 0 } };
    },
  };

  /** 對應 _review.js reviewRequest（網頁審核那條路） */
  function review(p, decision) {
    var a = verifyAdmin(p);
    if (!a.ok) return { ok: false, code: a.code };
    if (!p.id) return { ok: false, msg: '缺少審核 ID' };
    if (!isValidDocId(p.id)) return { ok: false, code: 'ERR_MISSING_ID', msg: '審核 ID 格式不正確' };
    var d = findDoc(p.id);
    if (!d) return { ok: false, code: 'ERR_NOT_FOUND' };
    if (d.audit !== '?') return { ok: false, code: 'ERR_ALREADY_REVIEWED' };
    if (d.adjustmentType !== '補打卡' && d.adjustmentType !== '系統請假記錄') return { ok: false, code: 'ERR_NOT_REVIEWABLE' };
    if (d.userId && d.userId === a.user.userId) return { ok: false, code: 'ERR_CANNOT_SELF_APPROVE' };
    d.audit = decision === 'approve' ? 'v' : 'x';
    if (decision === 'reject') d.rejectReason = String(p.reason || '').trim().slice(0, 500);
    d.reviewedAt = Date.now();
    d.reviewedBy = a.user.userId;
    push(d.userId, (decision === 'approve' ? '✅ 已核准 ' : '❌ 已退回 ') +
      (d.adjustmentType === '系統請假記錄' ? '請假' : '補打卡') + '申請（' + formatTaipei(d.timestamp).slice(0, 10) + '）' +
      (decision === 'reject' && d.rejectReason ? '\n退回原因：' + d.rejectReason : ''));
    return { ok: true, msg: '審核成功' };
  }

  // ==========================================================================
  // 5. 取代前端的 API 入口
  // ==========================================================================
  var SESSION_INVALID = ['ERR_SESSION_MISSING', 'ERR_SESSION_INVALID', 'ERR_SESSION_EXPIRED', 'ERR_ACCOUNT_INACTIVE'];

  async function mockCall(params, loadingId) {
    if (loadingId === undefined) loadingId = 'loading';
    var started = Date.now();
    try { if (typeof _startGlobalLoading === 'function') _startGlobalLoading(); } catch (e) { /* ignore */ }
    var loadingEl = loadingId ? document.getElementById(loadingId) : null;
    if (loadingEl) loadingEl.style.display = 'block';
    try {
      if (delayMs > 0) await new Promise(function (r) { setTimeout(r, delayMs); });
      var action = params && params.action;
      if (!action) return { ok: false, code: 'ERR_MISSING_ACTION' };

      var payload = Object.assign({ sessionToken: localStorage.getItem('sessionToken') }, params);
      delete payload.action;
      var result;
      var forced = failQueue[action] && failQueue[action].shift();
      if (forced) {
        result = forced;
      } else if (!Object.prototype.hasOwnProperty.call(handlers, action)) {
        console.warn('[uxMock] 沒實作的 action：' + action + '（回 ERR_MOCK_UNHANDLED，不會打真的網路）', params);
        result = { ok: false, code: 'ERR_MOCK_UNHANDLED', params: { action: action } };
      } else {
        try {
          result = handlers[action](payload);
        } catch (err) {
          console.error('[uxMock] ' + action + ' 假實作丟例外：', err);
          result = { ok: false, code: 'ERR_FIRESTORE_CALL_FAILED', params: { message: String(err && err.message || err), functionCode: 'mock/exception' } };
        }
      }
      result = clone(result) || { ok: false, code: 'ERR_EMPTY_RESPONSE' };

      var logged = clone(params);
      if (logged && typeof logged.photo === 'string' && logged.photo.length > 80) {
        logged.photo = logged.photo.slice(0, 40) + '…(' + logged.photo.length + ' 字元)';
      }
      var loggedResult = result;
      if (result && typeof result.photo === 'string' && result.photo.length > 80) {
        loggedResult = Object.assign({}, result, { photo: result.photo.slice(0, 40) + '…(' + result.photo.length + ' 字元)' });
      }
      calls.push({ n: ++callSeq, at: new Date().toISOString(), action: action, params: logged, result: loggedResult, ms: Date.now() - started });
      if (!/^get/.test(action)) persist();

      // 與真的 callFirestoreFunction 一樣：session 失效統一攔截（會清 token 並導回首頁）
      if (result.ok === false && SESSION_INVALID.indexOf(result.code) >= 0) {
        try {
          if (typeof handleSessionExpired === 'function') {
            console.warn('[uxMock] 回了 ' + result.code + '：前端會清掉登入狀態並在 2 秒後導回首頁，假後端會跟著消失，要重新注入');
            handleSessionExpired(result.code);
          }
        } catch (e) { /* ignore */ }
      }
      return result;
    } finally {
      if (loadingEl) loadingEl.style.display = 'none';
      try { if (typeof _endGlobalLoading === 'function') _endGlobalLoading(); } catch (e) { /* ignore */ }
    }
  }

  var installed = false;
  function install() {
    if (installed) return;
    installed = true;
    window.callFirestoreFunction = mockCall;
    window.callApifetch = mockCall;

    // 保險：就算哪裡漏接，也不准任何請求打到正式後端
    var realFetch = window.fetch ? window.fetch.bind(window) : null;
    if (realFetch) {
      window.fetch = function (input, init) {
        var url = typeof input === 'string' ? input : (input && input.url) || String(input);
        if (/cloudfunctions\.net|\.run\.app|firestore\.googleapis\.com|firebaseinstallations|identitytoolkit|firebaseio\.com/i.test(url)) {
          console.warn('[uxMock] 擋下一個打往正式後端的請求：' + url);
          return Promise.reject(new TypeError('[uxMock] blocked request to production backend'));
        }
        return realFetch(input, init);
      };
    }
    applyLocationMode();
    console.info('[uxMock] 假後端已安裝：callApifetch / callFirestoreFunction 都換成記憶體版');
  }

  // ==========================================================================
  // 6. 假定位
  // ==========================================================================
  var locationMode = 'inside';
  var geoPatched = false;
  function fakePosition() {
    var loc = state.locations[0] || { lat: 24.1477, lng: 120.6736 };
    var lat = loc.lat + 0.00012, lng = loc.lng + 0.0001, accuracy = 12; // 距離中心約 17 公尺
    if (locationMode === 'outside') { lat = loc.lat + 0.0075; lng = loc.lng + 0.002; } // 約 860 公尺外
    if (locationMode === 'poor') accuracy = 150;
    return {
      coords: { latitude: lat, longitude: lng, accuracy: accuracy, altitude: null, altitudeAccuracy: null, heading: null, speed: null },
      timestamp: Date.now(),
    };
  }
  function geoError(code, message) {
    return { code: code, message: message, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
  }
  function geoRespond(success, error) {
    setTimeout(function () {
      if (locationMode === 'denied') { if (error) error(geoError(1, 'User denied Geolocation (uxMock)')); return; }
      if (locationMode === 'unavailable') { if (error) error(geoError(2, 'Position unavailable (uxMock)')); return; }
      if (locationMode === 'timeout') { if (error) error(geoError(3, 'Timeout expired (uxMock)')); return; }
      if (success) success(fakePosition());
    }, Math.min(delayMs, 400) + 50);
  }
  function applyLocationMode() {
    if (!geoPatched) {
      geoPatched = true;
      var geo = navigator.geolocation;
      var watchSeq = 0, watchers = {};
      var def = function (obj, name, fn) {
        try { Object.defineProperty(obj, name, { configurable: true, writable: true, value: fn }); }
        catch (e) { try { obj[name] = fn; } catch (e2) { console.warn('[uxMock] 無法覆寫 ' + name, e2); } }
      };
      if (geo) {
        def(geo, 'getCurrentPosition', function (success, error) { geoRespond(success, error); });
        def(geo, 'watchPosition', function (success, error) {
          var id = ++watchSeq;
          geoRespond(success, error);
          watchers[id] = setInterval(function () { geoRespond(success, error); }, 5000);
          return id;
        });
        def(geo, 'clearWatch', function (id) { clearInterval(watchers[id]); delete watchers[id]; });
      }
      if (navigator.permissions && navigator.permissions.query) {
        var realQuery = navigator.permissions.query.bind(navigator.permissions);
        def(navigator.permissions, 'query', function (desc) {
          if (desc && desc.name === 'geolocation') {
            return Promise.resolve({
              name: 'geolocation', state: locationMode === 'denied' ? 'denied' : 'granted', onchange: null,
              addEventListener: function () {}, removeEventListener: function () {}, dispatchEvent: function () { return true; },
            });
          }
          return realQuery(desc);
        });
      }
    }
    // 前端有自己的定位快取，換模式要一起清，否則會沿用上一個位置
    try { lastPunchPosition = null; } catch (e) { /* 前端還沒載入 */ }
    try { geolocationPermissionStatus = null; } catch (e) { /* ignore */ }
  }
  function setLocation(mode) {
    var ok = ['inside', 'outside', 'denied', 'unavailable', 'timeout', 'poor'];
    if (ok.indexOf(mode) < 0) throw new Error('[uxMock] setLocation 只接受：' + ok.join(' / '));
    locationMode = mode;
    applyLocationMode();
    return mode;
  }

  // ==========================================================================
  // 7. 對外介面
  // ==========================================================================
  function clearFrontCaches() {
    try { if (typeof cacheManager !== 'undefined' && cacheManager.clearAll) cacheManager.clearAll(); } catch (e) { /* ignore */ }
  }
  function clearPunchCooldown() {
    try { Object.keys(_lastPunchTimes).forEach(function (k) { delete _lastPunchTimes[k]; }); } catch (e) { /* ignore */ }
    try { Object.keys(_punchInProgress).forEach(function (k) { delete _punchInProgress[k]; }); } catch (e) { /* ignore */ }
    // 假後端的冷卻看「60 秒內的即時打卡」，把那些卡往前挪 2 分鐘
    state.attendance.forEach(function (d) {
      if (!d.adjustmentType && d.timestamp >= Date.now() - 60000) d.timestamp -= 120000;
    });
  }
  async function setLang(lang) {
    var ok = ['zh-TW', 'en-US', 'ja', 'vi', 'id'];
    if (ok.indexOf(lang) < 0) throw new Error('[uxMock] lang 只接受：' + ok.join(' / '));
    var sel = document.getElementById('language-switcher') || document.getElementById('login-language-switcher');
    // 不可觸發 change：前端切語言會整頁重載，假後端消失但假 token 還在 → 會拿假 token 去問正式後端
    if (sel) sel.value = lang;
    try { localStorage.setItem('lang', lang); } catch (e) { /* ignore */ }
    if (typeof loadTranslations === 'function') await loadTranslations(lang);
    if (typeof renderTranslations === 'function') renderTranslations();
    return lang;
  }
  async function login(role, opts) {
    role = role || 'employee';
    opts = opts || {};
    var uid = opts.userId || IDS[role];
    if (!uid || !state.employees[uid]) {
      throw new Error('[uxMock] 不認得的角色／userId：' + role + '（可用：' + Object.keys(IDS).join(' / ') + '）');
    }
    install();
    state.session = { userId: uid, revoked: false };
    persist();
    localStorage.setItem('sessionToken', FAKE_TOKEN);
    clearFrontCaches();
    try { _sessionExpiryHandled = false; } catch (e) { /* ignore */ }
    if (opts.lang) await setLang(opts.lang);

    // ensureLogin 只會「顯示」管理員 tab，不會收起來；同頁換身分時先收掉
    var adminBtn = document.getElementById('tab-admin-btn');
    if (adminBtn && state.employees[uid].dept !== '管理員') adminBtn.style.display = 'none';

    var result = await ensureLogin();
    if (result && result.isLoggedIn) {
      // 與 app.js DOMContentLoaded「登入成功後的初始化」同一套
      try { if (typeof renderCalendar === 'function') renderCalendar(currentMonthDate); } catch (e) { console.error('[uxMock] renderCalendar 失敗', e); }
      try { if (typeof renderTodayPunches === 'function') await renderTodayPunches(); } catch (e) { console.warn('[uxMock] renderTodayPunches 失敗', e); }
      try { if (typeof ensureMapInitialized === 'function') ensureMapInitialized(); } catch (e) { console.warn('[uxMock] ensureMapInitialized 失敗', e); }
      if (result.isAdmin && typeof loadAdminDashboard === 'function') await loadAdminDashboard();
    }
    return Object.assign({}, result, { userId: uid, name: state.employees[uid].name, role: role });
  }
  function failNext(action, code, params) {
    var res = code === 'NETWORK'
      ? { ok: false, code: 'ERR_FIRESTORE_CALL_FAILED', params: { message: 'deadline-exceeded', functionCode: 'functions/deadline-exceeded' } }
      : { ok: false, code: code || 'ERR_MOCK_FORCED' };
    if (params && code !== 'NETWORK') res.params = params;
    (failQueue[action] = failQueue[action] || []).push(res);
    return res;
  }
  function reset() {
    var session = state ? state.session : { userId: null, revoked: false };
    state = buildSeed();
    state.session = session;
    api.state = state;
    failQueue = {};
    linePushes.length = 0;
    persist();
    clearFrontCaches();
    return state;
  }

  var api = {
    __installed: true,
    FAKE_TOKEN: FAKE_TOKEN,
    ids: IDS,
    calls: calls,
    lastLinePushes: linePushes,
    state: null,
    install: install,
    login: login,
    reset: reset,
    setLang: setLang,
    setLocation: setLocation,
    setDelay: function (ms) { delayMs = Math.max(0, Number(ms) || 0); return delayMs; },
    failNext: failNext,
    clearPunchCooldown: clearPunchCooldown,
    /**
     * 分頁在背景（沒被切到前面）時瀏覽器不跑 ResizeObserver，管理員「打卡管理」的選點地圖不會自己初始化，
     * 「取得當前位置」按了沒反應。把分頁切到前面，或呼叫這支手動初始化。
     */
    initAdminMap: function () {
      try { if (typeof initAdminAddLocationMapIfNeeded === 'function') initAdminAddLocationMapIfNeeded(); return true; }
      catch (e) { console.warn('[uxMock] initAdminMap 失敗', e); return false; }
    },
    unhandled: function () { return calls.filter(function (c) { return c.result && c.result.code === 'ERR_MOCK_UNHANDLED'; }); },
    failures: function () { return calls.filter(function (c) { return c.result && c.result.ok === false; }); },
    handledActions: function () { return Object.keys(handlers); },
    /** 與後端同名的純函式（給測試／除錯對照用） */
    rules: {
      summarizeByDay: summarizeByDay, detectAbnormal: detectAbnormal, deriveDayReason: _deriveDayReason,
      checkMakeupTime: checkMakeupTime, hasActiveLeave: hasActiveLeave, findBreakOverlap: findBreakOverlap,
      ownPendingRequestError: ownPendingRequestError,
    },
    /** 目前某員工某月的日狀態（除錯用，等同 getCalendarSummary 的 dailyStatus） */
    dailyStatus: function (userId, month) { return summarizeByDay(monthDocs(userId, month || dayKeyOf(Date.now()).slice(0, 7))); },
    get users() {
      return Object.keys(state.employees).map(function (id) {
        var e = state.employees[id];
        return { userId: id, name: e.name, dept: e.dept, status: e.status, salaryType: e.salaryType, nationality: e.nationality };
      });
    },
    get locationMode() { return locationMode; },
    get delay() { return delayMs; },
  };

  state = restore();
  if (state) {
    console.info('[uxMock] 沿用這個分頁上次的假資料（要回到初始種子請呼叫 uxMock.reset()）');
  } else {
    state = buildSeed();
  }
  api.state = state;
  api.restored = !!restore();
  window.uxMock = api;
  install();
  persist();
  console.info('[uxMock] 載入完成。接著執行 await uxMock.login("employee") 或 await uxMock.login("admin")');
})();
