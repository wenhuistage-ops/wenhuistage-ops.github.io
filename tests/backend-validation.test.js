/**
 * 後端純函式驗證測試（firebase-functions/functions/src）
 *
 * 這些函式住在需要 firebase-admin 初始化的模組裡，直接 require 會在測試環境炸掉
 * （沒有 GCP 憑證）。作法與 tests/escape-html.test.js 相同：從原始檔用正規表達式
 * 抽出函式本體，再以 new Function 求值 —— 測到的一定是真正會上線的那份程式碼，
 * 不是測試檔裡另抄一份。
 *
 * 對應稽核項目：
 *   B-M1  isValidMonth 月份範圍
 *   B-M2  checkPunchCooldown 60 秒重複打卡判斷
 *   B-M5  isValidPunchType 打卡類型白名單
 *   B-L9  isValidDocId doc id 字元白名單
 *   B-L11 normalizeLeaveKind / leaveGroupOf 假別白名單（多語相容）
 *   B-L16 parseMonth 月份解析收緊
 *   2026-12-20 UX 修正清單 C1～C10（檔尾）：同日重複請假、補卡時間、休息時段重疊、
 *     日狀態推導、跨日班虛擬卡、取消待審假單、通知對象與 await、transaction
 */

const fs = require('fs');
const path = require('path');

const HELPERS_SRC = fs.readFileSync(
  path.join(__dirname, '../firebase-functions/functions/src/_helpers.js'),
  'utf8'
);
const ATTENDANCE_SRC = fs.readFileSync(
  path.join(__dirname, '../firebase-functions/functions/src/_attendance.js'),
  'utf8'
);

/** 從原始碼抽出一段（以第一行開頭比對，抓到下一個頂層 `\n}` 為止） */
function grab(src, startsWith) {
  const i = src.indexOf(startsWith);
  if (i === -1) throw new Error(`原始碼中找不到：${startsWith}`);
  // 頂層宣告：一直吃到行首只有 "}" 或 "};" 的那行為止
  const rest = src.slice(i);
  const m = rest.match(/^[\s\S]*?\n\};?\n/);
  if (!m) throw new Error(`抓不到區塊結尾：${startsWith}`);
  return m[0];
}

/** 抓單行常數宣告 */
function grabLine(src, startsWith) {
  const line = src.split('\n').find((l) => l.startsWith(startsWith));
  if (!line) throw new Error(`原始碼中找不到單行：${startsWith}`);
  return line + '\n';
}

// ---------------------------------------------------------------- 月份驗證
const monthSrc = [
  grabLine(HELPERS_SRC, 'const TAIPEI_OFFSET_MS'),
  grabLine(HELPERS_SRC, 'const MIN_VALID_MONTH'),
  grab(HELPERS_SRC, 'function maxValidMonth()'),
  grab(HELPERS_SRC, 'function isValidMonth(month)'),
].join('\n');
const { isValidMonth, maxValidMonth } = new Function(
  `${monthSrc}; return { isValidMonth, maxValidMonth };`
)();

// ------------------------------------------------------- 打卡類型 / doc id
const whitelistSrc = [
  grabLine(HELPERS_SRC, 'const VALID_PUNCH_TYPES'),
  grab(HELPERS_SRC, 'function isValidPunchType(type)'),
  grab(HELPERS_SRC, 'function isValidDocId(id)'),
].join('\n');
const { isValidPunchType, isValidDocId } = new Function(
  `${whitelistSrc}; return { isValidPunchType, isValidDocId };`
)();

// -------------------------------------------------------------- 假別白名單
const leaveSrc = [
  grab(HELPERS_SRC, 'const LEAVE_KINDS = {'),
  grabLine(HELPERS_SRC, 'const LEAVE_KIND_ALIASES'),
  grab(HELPERS_SRC, 'function _alias(canonical, values)'),
  HELPERS_SRC.split('\n')
    .filter((l) => l.startsWith('_alias("'))
    .join('\n'),
  grab(HELPERS_SRC, 'function normalizeLeaveKind(raw)'),
  grab(HELPERS_SRC, 'function leaveGroupOf(kind)'),
].join('\n');
const { normalizeLeaveKind, leaveGroupOf, LEAVE_KINDS } = new Function(
  `${leaveSrc}; return { normalizeLeaveKind, leaveGroupOf, LEAVE_KINDS };`
)();

// ------------------------------------------------------------ 打卡冷卻判斷
const cooldownSrc = [
  grabLine(HELPERS_SRC, 'const PUNCH_COOLDOWN_MS'),
  grab(HELPERS_SRC, 'async function checkPunchCooldown('),
].join('\n');
// db / COLLECTIONS / console 以參數注入，不碰 firebase-admin
const makeCheckPunchCooldown = new Function(
  'db',
  'COLLECTIONS',
  'console',
  `${cooldownSrc}; return checkPunchCooldown;`
);

/** 假的 Firestore query builder：回傳指定的 docs */
function fakeDb(docs) {
  const q = {
    where: () => q,
    get: async () => ({ docs: docs.map((d) => ({ data: () => d })) }),
  };
  return { collection: () => q };
}
const silentConsole = { warn() {}, log() {}, error() {} };
const checkPunchCooldown = (docs) =>
  makeCheckPunchCooldown(fakeDb(docs), { ATTENDANCE: 'attendance' }, silentConsole);

/** 產生一筆假 attendance doc（timestamp 用 Firestore Timestamp 介面） */
function rec({ type = '上班', adjustmentType = '', agoMs = 0 }) {
  const ms = Date.now() - agoMs;
  return { type, adjustmentType, timestamp: { toMillis: () => ms } };
}

// -------------------------------------------------------------- parseMonth
const parseMonthSrc = [
  grabLine(ATTENDANCE_SRC, 'const TAIPEI_OFFSET_MS'),
  grab(ATTENDANCE_SRC, 'function parseMonth(monthStr)'),
].join('\n');
const parseMonth = new Function(`${parseMonthSrc}; return parseMonth;`)();

// ============================================================== 測試開始

describe('isValidMonth（B-M1：月份需在 2020-01 ~ 今日+1 月）', () => {
  it('接受本月與下個月', () => {
    const now = new Date(Date.now() + 8 * 3600 * 1000);
    const thisMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    expect(isValidMonth(thisMonth)).toBe(true);
    expect(isValidMonth(maxValidMonth())).toBe(true);
  });

  it('接受下界 2020-01，拒絕 2019-12', () => {
    expect(isValidMonth('2020-01')).toBe(true);
    expect(isValidMonth('2019-12')).toBe(false);
    expect(isValidMonth('0001-01')).toBe(false);
  });

  it('拒絕超過「今日 + 1 月」的未來月份', () => {
    expect(isValidMonth('9999-12')).toBe(false);
    const y = new Date().getUTCFullYear();
    expect(isValidMonth(`${y + 1}-12`)).toBe(false);
  });

  it('拒絕格式錯誤：月份 00/13、非字串、含 /', () => {
    expect(isValidMonth('2026-00')).toBe(false);
    expect(isValidMonth('2026-13')).toBe(false);
    expect(isValidMonth('2026-1')).toBe(false);
    expect(isValidMonth('2026/01')).toBe(false);
    expect(isValidMonth('2026-01/../x')).toBe(false);
    expect(isValidMonth(202601)).toBe(false);
    expect(isValidMonth(null)).toBe(false);
    expect(isValidMonth(undefined)).toBe(false);
  });

  it('maxValidMonth 永遠是合法的 YYYY-MM 且月份介於 01-12', () => {
    expect(maxValidMonth()).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
  });
});

describe('parseMonth（B-L16：2026-13 不得靜默算成 2027-01）', () => {
  it('合法月份可解析出台北時區的起訖', () => {
    const r = parseMonth('2026-04');
    expect(r).not.toBeNull();
    // Taipei 2026-04-01 00:00 = UTC 2026-03-31 16:00
    expect(r.start.toISOString()).toBe('2026-03-31T16:00:00.000Z');
    expect(r.end.toISOString()).toBe('2026-04-30T16:00:00.000Z');
  });

  it('2026-13 / 2026-00 回 null（原本會進位成 2027-01）', () => {
    expect(parseMonth('2026-13')).toBeNull();
    expect(parseMonth('2026-00')).toBeNull();
  });

  it('單位數月份 2026-4 不再被接受（避免與 2026-04 混用）', () => {
    expect(parseMonth('2026-4')).toBeNull();
  });

  it('空值與垃圾字串回 null', () => {
    expect(parseMonth('')).toBeNull();
    expect(parseMonth(null)).toBeNull();
    expect(parseMonth('abcd-ef')).toBeNull();
  });
});

describe('isValidPunchType（B-M5：打卡類型白名單）', () => {
  it('只接受上班 / 下班', () => {
    expect(isValidPunchType('上班')).toBe(true);
    expect(isValidPunchType('下班')).toBe(true);
  });

  it('拒絕請假 / 休假（會讓當日工時歸零）與其他值', () => {
    ['請假', '休假', '系統虛擬卡', 'IN', 'in', '', null, undefined, 0].forEach((v) => {
      expect(isValidPunchType(v)).toBe(false);
    });
  });
});

describe('isValidDocId（B-L9：doc id 字元白名單）', () => {
  it('接受 LINE userId 與 Firestore auto-id 形式', () => {
    expect(isValidDocId('U1234567890abcdef1234567890abcdef')).toBe(true);
    expect(isValidDocId('aBc-123_XYZ')).toBe(true);
  });

  it('拒絕含 / 的值（.doc() 會直接拋錯 500）', () => {
    expect(isValidDocId('a/b')).toBe(false);
    expect(isValidDocId('../../employees/victim')).toBe(false);
    expect(isValidDocId('employees/x/attendance/y')).toBe(false);
  });

  it('拒絕空字串、非字串、超長值', () => {
    expect(isValidDocId('')).toBe(false);
    expect(isValidDocId(null)).toBe(false);
    expect(isValidDocId(undefined)).toBe(false);
    expect(isValidDocId(123)).toBe(false);
    expect(isValidDocId('a'.repeat(129))).toBe(false);
    expect(isValidDocId('a'.repeat(128))).toBe(true);
  });

  it('拒絕含空白與特殊字元', () => {
    ['a b', 'a.b', 'a#b', 'a\nb', '假別'].forEach((v) => {
      expect(isValidDocId(v)).toBe(false);
    });
  });
});

describe('normalizeLeaveKind / leaveGroupOf（B-L11：假別白名單「新舊都收」）', () => {
  it('中文假別原樣通過', () => {
    ['病假', '事假', '其他', '年假', '特休', '補休', '颱風假'].forEach((k) => {
      expect(normalizeLeaveKind(k)).toBe(k);
    });
  });

  it('越南文員工送出的翻譯字串仍可送出假單（相容性關鍵）', () => {
    expect(normalizeLeaveKind('Nghỉ ốm')).toBe('病假');
    expect(normalizeLeaveKind('Nghỉ việc riêng')).toBe('事假');
    expect(normalizeLeaveKind('Khác')).toBe('其他');
    expect(normalizeLeaveKind('Nghỉ phép năm')).toBe('年假');
    expect(normalizeLeaveKind('Nghỉ bù')).toBe('補休');
    expect(normalizeLeaveKind('Nghỉ bão')).toBe('颱風假');
  });

  it('印尼文 / 英文 / 日文的翻譯字串也收', () => {
    expect(normalizeLeaveKind('Izin Sakit')).toBe('病假');
    expect(normalizeLeaveKind('Cuti Tahunan')).toBe('年假');
    expect(normalizeLeaveKind('Sick Leave')).toBe('病假');
    expect(normalizeLeaveKind('Compensatory Leave')).toBe('補休');
    expect(normalizeLeaveKind('病欠')).toBe('病假');
    expect(normalizeLeaveKind('台風休暇')).toBe('颱風假');
  });

  it('新的固定代碼也收（未來前端可改送代碼）', () => {
    expect(normalizeLeaveKind('sick')).toBe('病假');
    expect(normalizeLeaveKind('personal')).toBe('事假');
    expect(normalizeLeaveKind('other')).toBe('其他');
    expect(normalizeLeaveKind('annual')).toBe('年假');
    expect(normalizeLeaveKind('special')).toBe('特休');
    expect(normalizeLeaveKind('compensatory')).toBe('補休');
    expect(normalizeLeaveKind('typhoon')).toBe('颱風假');
  });

  it('大小寫與前後空白不影響比對', () => {
    expect(normalizeLeaveKind('  SICK  ')).toBe('病假');
    expect(normalizeLeaveKind('sick leave')).toBe('病假');
    expect(normalizeLeaveKind('ANNUAL')).toBe('年假');
  });

  it('越南文組合字元（NFD）也能比對到', () => {
    expect(normalizeLeaveKind('Nghỉ ốm'.normalize('NFD'))).toBe('病假');
  });

  it('白名單外的自由文字一律拒絕（原本會直接寫進薪資判斷欄位）', () => {
    ['隨便打的原因', '<script>alert(1)</script>', 'x'.repeat(600), '', null, undefined].forEach(
      (v) => expect(normalizeLeaveKind(v)).toBeNull()
    );
  });

  it('leaveGroupOf 把假別歸到正確群組', () => {
    expect(leaveGroupOf('病假')).toBe('請假');
    expect(leaveGroupOf('事假')).toBe('請假');
    expect(leaveGroupOf('其他')).toBe('請假');
    expect(leaveGroupOf('年假')).toBe('休假');
    expect(leaveGroupOf('特休')).toBe('休假');
    expect(leaveGroupOf('補休')).toBe('休假');
    expect(leaveGroupOf('颱風假')).toBe('休假');
    expect(leaveGroupOf('不存在的假')).toBeNull();
  });

  it('每個正規假別都必定屬於某一群組（白名單與群組表不漂移）', () => {
    const all = Object.values(LEAVE_KINDS).flat();
    all.forEach((k) => expect(leaveGroupOf(k)).not.toBeNull());
    // 兩組假別互斥，反推群組才安全
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('checkPunchCooldown（B-M2：後端 60 秒重複打卡防護）', () => {
  it('沒有任何近期紀錄 → 放行', async () => {
    await expect(checkPunchCooldown([])('U1', '上班')).resolves.toEqual({ ok: true });
  });

  it('10 秒前打過同一種卡 → 擋下並回剩餘秒數', async () => {
    const res = await checkPunchCooldown([rec({ type: '上班', agoMs: 10_000 })])('U1', '上班');
    expect(res.ok).toBe(false);
    expect(res.code).toBe('ERR_PUNCH_COOLDOWN');
    expect(res.params.seconds).toBeGreaterThan(45);
    expect(res.params.seconds).toBeLessThanOrEqual(50);
  });

  it('10 秒前打的是「下班」，現在打「上班」 → 放行（按錯類型要能立刻更正）', async () => {
    const res = await checkPunchCooldown([rec({ type: '下班', agoMs: 10_000 })])('U1', '上班');
    expect(res).toEqual({ ok: true });
  });

  it('61 秒前的同型紀錄已超出冷卻窗 → 放行', async () => {
    const res = await checkPunchCooldown([rec({ type: '上班', agoMs: 61_000 })])('U1', '上班');
    expect(res).toEqual({ ok: true });
  });

  it('補打卡 / 虛擬卡 / 請假記錄不算「剛剛按過按鈕」 → 放行', async () => {
    for (const adjustmentType of ['補打卡', '系統虛擬卡', '系統請假記錄']) {
      const res = await checkPunchCooldown([
        rec({ type: '上班', adjustmentType, agoMs: 5_000 }),
      ])('U1', '上班');
      expect(res).toEqual({ ok: true });
    }
  });

  it('多筆混雜時取最新的同型即時打卡判斷', async () => {
    const res = await checkPunchCooldown([
      rec({ type: '上班', agoMs: 55_000 }),
      rec({ type: '上班', adjustmentType: '補打卡', agoMs: 1_000 }),
      rec({ type: '上班', agoMs: 5_000 }),
    ])('U1', '上班');
    expect(res.ok).toBe(false);
    expect(res.params.seconds).toBeGreaterThan(50); // 以 5 秒前那筆算，而非 55 秒前
  });

  it('沒有 userId → 放行（不阻斷主流程）', async () => {
    await expect(checkPunchCooldown([])('', '上班')).resolves.toEqual({ ok: true });
  });

  it('查詢丟例外時放行（防濫用機制不該擋住正常打卡）', async () => {
    const throwingDb = {
      collection: () => ({
        where() { return this; },
        get: async () => { throw new Error('index not ready'); },
      }),
    };
    const fn = makeCheckPunchCooldown(throwingDb, { ATTENDANCE: 'attendance' }, silentConsole);
    await expect(fn('U1', '上班')).resolves.toEqual({ ok: true });
  });
});

// ------------------------------------------------- 相鄰同型去重（補打卡不得被吃掉）
const dedupeSrc = [
  grab(ATTENDANCE_SRC, 'function _hhmmToMin(s)'),
  grab(ATTENDANCE_SRC, 'function _dedupeAdjacentSameType(records)'),
].join('\n');
const dedupe = new Function(`${dedupeSrc}; return _dedupeAdjacentSameType;`)();

describe('_dedupeAdjacentSameType（補打卡匯出有時不見）', () => {
  it('即時打卡 5 分鐘內連按兩次 → 只留第一筆', () => {
    const out = dedupe([
      { id: 'a', time: '09:00', type: '上班', adjustmentType: '' },
      { id: 'b', time: '09:02', type: '上班', adjustmentType: '' },
    ]);
    expect(out.map((r) => r.id)).toEqual(['a']);
  });

  it('補打卡落在同型即時卡 5 分鐘內 → 兩筆都保留', () => {
    const out = dedupe([
      { id: 'live', time: '08:58', type: '上班', adjustmentType: '' },
      { id: 'fix', time: '09:00', type: '上班', adjustmentType: '補打卡', audit: '?' },
    ]);
    expect(out.map((r) => r.id)).toEqual(['live', 'fix']);
  });

  it('被拒後重送同一時間的補打卡 → 已拒絕與新申請都保留', () => {
    const out = dedupe([
      { id: 'rejected', time: '09:00', type: '上班', adjustmentType: '補打卡', audit: 'x' },
      { id: 'resent', time: '09:00', type: '上班', adjustmentType: '補打卡', audit: 'v' },
    ]);
    expect(out.map((r) => r.id)).toEqual(['rejected', 'resent']);
  });
});

// ------------------------------------------- 缺卡天數（notifyAbnormalPunch）
const ABNORMAL_SRC = fs.readFileSync(
  path.join(__dirname, '../firebase-functions/functions/src/notifyAbnormalPunch.js'),
  'utf8'
);
const missingPunchDays = new Function(
  `${grabLine(ABNORMAL_SRC, 'const MISSING_REASONS')}${grab(ABNORMAL_SRC, 'function missingPunchDays(')}; return missingPunchDays;`
)();

describe('missingPunchDays（本月缺卡 ≥3 天通知管理員）', () => {
  const days = [
    { date: '2026-10-01', reason: 'STATUS_PUNCH_OUT_MISSING' },
    { date: '2026-10-02', reason: 'STATUS_BOTH_MISSING' }, // 整天沒打：可能是休假，不算
    { date: '2026-10-03', reason: 'STATUS_PUNCH_IN_MISSING' },
    { date: '2026-10-04', reason: 'STATUS_REPAIR_PENDING' }, // 已送補卡，不算
    { date: '2026-10-05', reason: 'STATUS_PUNCH_NORMAL' },
    { date: '2026-10-06', reason: 'STATUS_PUNCH_OUT_MISSING' }, // 超過截止日（昨天），不算
  ];

  it('只算缺上班 / 缺下班，且只到截止日', () => {
    expect(missingPunchDays(days, '2026-10-05')).toEqual(['2026-10-01', '2026-10-03']);
  });

  it('沒資料 → 空陣列', () => {
    expect(missingPunchDays(undefined, '2026-10-05')).toEqual([]);
  });
});

// --------------------------------------------- LINE webhook 簽章（lineWebhook）
const WEBHOOK_SRC = fs.readFileSync(
  path.join(__dirname, '../firebase-functions/functions/src/lineWebhook.js'),
  'utf8'
);
const isValidLineSignature = new Function(
  'crypto',
  `${grab(WEBHOOK_SRC, 'function isValidLineSignature(')}; return isValidLineSignature;`
)(require('crypto'));

describe('isValidLineSignature（LINE 卡片審核：擋偽造的 webhook）', () => {
  const secret = 'test-secret';
  const body = '{"events":[{"type":"postback"}]}';
  const sign = (b, s) => require('crypto').createHmac('sha256', s).update(b).digest('base64');

  it('LINE 正確簽章 → 通過', () => {
    expect(isValidLineSignature(Buffer.from(body), sign(body, secret), secret)).toBe(true);
  });

  it('內容被竄改 / 用錯 secret / 沒帶簽章 → 擋下', () => {
    expect(isValidLineSignature(Buffer.from(body + ' '), sign(body, secret), secret)).toBe(false);
    expect(isValidLineSignature(Buffer.from(body), sign(body, 'other'), secret)).toBe(false);
    expect(isValidLineSignature(Buffer.from(body), undefined, secret)).toBe(false);
    expect(isValidLineSignature(Buffer.from(body), 'abc', secret)).toBe(false);
  });
});

// ------------------------------------------------- 地點快取跨實例失效（版本戳）
//
// addLocation / getLocations / punch 是三個獨立的 Cloud Function 實例，
// module-level cache 不互通。改用 meta/locations.version 版本戳後，
// 讀取端每次先讀 1 個 doc 比對版本，版本變了才重掃 locations collection。
describe('getAllLocations 版本戳快取', () => {
  const locSrc = [
    grabLine(HELPERS_SRC, 'const LOCATIONS_CACHE_TTL_MS'),
    grabLine(HELPERS_SRC, 'const LOCATIONS_META_DOC'),
    grabLine(HELPERS_SRC, 'let _locationsCache'),
    grab(HELPERS_SRC, 'async function getLocationsVersion()'),
    grab(HELPERS_SRC, 'async function getAllLocations()'),
    grab(HELPERS_SRC, 'async function bumpLocationsVersion()'),
  ].join('\n');

  /** 假 Firestore：記錄 meta 讀取、collection 掃描與寫入次數 */
  function makeFakeDb() {
    const state = {
      version: null, // null = meta doc 不存在
      locations: [
        { name: '總公司', lat: 25.03, lng: 121.56, radius: 100 },
        { name: '壞座標', lat: 999, lng: 0, radius: 100 },
      ],
      metaReads: 0,
      scans: 0,
      writes: [],
    };
    const db = {
      collection(name) {
        return {
          doc(id) {
            return {
              async get() {
                state.metaReads++;
                if (state.version === null) return { exists: false };
                return { exists: true, data: () => ({ version: state.version }) };
              },
              async set(data, opts) {
                state.writes.push({ name, id, data, opts });
                state.version = (state.version || 0) + 1;
              },
            };
          },
          async get() {
            state.scans++;
            return { docs: state.locations.map((d, i) => ({ id: `L${i}`, data: () => d })) };
          },
        };
      },
    };
    return { db, state };
  }

  function build() {
    const { db, state } = makeFakeDb();
    const fakeAdmin = {
      firestore: {
        FieldValue: {
          increment: (n) => ({ __increment: n }),
          serverTimestamp: () => '__serverTimestamp',
        },
      },
    };
    const api = new Function(
      'db', 'COLLECTIONS', 'admin',
      `${locSrc}; return { getAllLocations, bumpLocationsVersion, getLocationsVersion };`
    )(db, { META: 'meta', LOCATIONS: 'locations' }, fakeAdmin);
    return { api, state };
  }

  test('首次呼叫掃 collection，回傳含 id 並過濾壞座標', async () => {
    const { api, state } = build();
    const locs = await api.getAllLocations();
    expect(state.scans).toBe(1);
    expect(locs).toEqual([{ id: 'L0', name: '總公司', lat: 25.03, lng: 121.56, radius: 100 }]);
  });

  test('版本沒變：只讀版本戳，不重掃 collection', async () => {
    const { api, state } = build();
    await api.getAllLocations();
    await api.getAllLocations();
    expect(state.metaReads).toBe(2);
    expect(state.scans).toBe(1);
  });

  test('別的實例 bump 版本後，下一次呼叫就重掃（不必等 TTL）', async () => {
    const { api, state } = build();
    await api.getAllLocations();
    state.version = 7; // 模擬 addLocation 跑在另一個實例，只改了 Firestore
    state.locations.push({ name: '新倉庫', lat: 24.1, lng: 120.6, radius: 50 });
    const locs = await api.getAllLocations();
    expect(state.scans).toBe(2);
    expect(locs.map((l) => l.name)).toEqual(['總公司', '新倉庫']);
  });

  test('bumpLocationsVersion 以 merge 寫 meta/locations.version +1，並清本實例快取', async () => {
    const { api, state } = build();
    await api.getAllLocations();
    await api.bumpLocationsVersion();
    expect(state.writes).toEqual([
      {
        name: 'meta',
        id: 'locations',
        data: { version: { __increment: 1 }, updatedAt: '__serverTimestamp' },
        opts: { merge: true },
      },
    ]);
    await api.getAllLocations();
    expect(state.scans).toBe(2);
  });

  test('addLocation 必須 bump 版本；getLocations 不得再養自己的 cache', () => {
    const addSrc = fs.readFileSync(
      path.join(__dirname, '../firebase-functions/functions/src/addLocation.js'), 'utf8');
    const getSrc = fs.readFileSync(
      path.join(__dirname, '../firebase-functions/functions/src/getLocations.js'), 'utf8');
    expect(addSrc).toMatch(/await bumpLocationsVersion\(\)/);
    expect(getSrc).toMatch(/getAllLocations\(\)/);
    expect(getSrc).not.toMatch(/_cache|TTL_MS/);
  });
});

// ------------------------------------------------- 打卡地點修改 / 刪除端點
//
// 這兩支是 admin 寫入端點，無法在測試環境 require（需 firebase-admin 憑證），
// 以原始碼約束確認：驗 admin、驗 docId 字元、找不到 doc 要回 ERR_LOCATION_NOT_FOUND、
// 寫完要 bump 版本戳（否則 getLocations / punch 要等 TTL 才看到變更）。
describe('updateLocation / deleteLocation 原始碼約束', () => {
  const read = (f) =>
    fs.readFileSync(path.join(__dirname, '../firebase-functions/functions/src', f), 'utf8');

  test.each(['updateLocation.js', 'deleteLocation.js'])('%s', (file) => {
    const src = read(file);
    expect(src).toMatch(/await verifyAdmin\(sessionToken\)/);
    expect(src).toMatch(/isValidDocId\(docId\)/);
    expect(src).toMatch(/ERR_LOCATION_NOT_FOUND/);
    expect(src).toMatch(/await bumpLocationsVersion\(\)/);
    expect(src).toMatch(/cors: CORS_ORIGINS/);
  });

  test('updateLocation 套用與 addLocation 相同的名稱 / 座標 / 半徑驗證', () => {
    const src = read('updateLocation.js');
    expect(src).toMatch(/clampText\(name\)\.trim\(\)/);
    expect(src).toMatch(/validateCoordinates\(lat, lng\)/);
    expect(src).toMatch(/radiusNum < 10 \|\| radiusNum > 10000/);
  });

  test('index.js 有匯出兩支端點', () => {
    const idx = fs.readFileSync(
      path.join(__dirname, '../firebase-functions/functions/index.js'), 'utf8');
    expect(idx).toMatch(/exports\.updateLocation = require\("\.\/src\/updateLocation"\)/);
    expect(idx).toMatch(/exports\.deleteLocation = require\("\.\/src\/deleteLocation"\)/);
  });
});

// ------------------------------------------------- 補卡原因代碼 → 中文 note
describe('補卡原因（MAKEUP_REASONS / formatMakeupNote）', () => {
  const src = [
    grabLine(HELPERS_SRC, 'const MAX_TEXT_FIELD_CHARS'),
    grab(HELPERS_SRC, 'function clampText(value)'),
    grab(HELPERS_SRC, 'const MAKEUP_REASONS = {'),
    grab(HELPERS_SRC, 'function makeupReasonLabel(code)'),
    grab(HELPERS_SRC, 'function formatMakeupNote(reasonCode, note)'),
  ].join('\n');
  const { MAKEUP_REASONS, makeupReasonLabel, formatMakeupNote } = new Function(
    `${src}; return { MAKEUP_REASONS, makeupReasonLabel, formatMakeupNote };`
  )();

  test('六個固定代碼都有中文標籤，與前端 MAKEUP_REASON_CODES 一致', () => {
    const frontend = fs.readFileSync(path.join(__dirname, '../js/punch/make-up.js'), 'utf8');
    const m = frontend.match(/const MAKEUP_REASON_CODES = \[([^\]]+)\]/);
    const codes = m[1].split(',').map((x) => x.trim().replace(/['"]/g, '')).filter(Boolean);
    expect(Object.keys(MAKEUP_REASONS).sort()).toEqual(codes.sort());
    expect(makeupReasonLabel('phone')).toBe('手機異常');
    expect(makeupReasonLabel('forgot')).toBe('忘記打卡');
  });

  test('不認得的代碼回空字串，不會把使用者輸入寫進標籤', () => {
    expect(makeupReasonLabel('<script>')).toBe('');
    expect(makeupReasonLabel(undefined)).toBe('');
  });

  test('note 組字：原因｜備註，各自可缺', () => {
    expect(formatMakeupNote('phone', 'iOS/LINE')).toBe('[員工補卡] 手機異常｜iOS/LINE');
    expect(formatMakeupNote('gps', '')).toBe('[員工補卡] 定位失敗');
    expect(formatMakeupNote('', 'iOS/LINE')).toBe('[員工補卡] iOS/LINE');
    expect(formatMakeupNote('', '')).toBe('[員工補卡]');
    expect(formatMakeupNote('bogus', '  手滑  ')).toBe('[員工補卡] 手滑');
  });

  test('adjustPunch / updateAdjustRequest 拒絕非法代碼、存 makeupReason 欄位', () => {
    for (const f of ['adjustPunch.js', 'updateAdjustRequest.js']) {
      const s = fs.readFileSync(path.join(__dirname, '../firebase-functions/functions/src', f), 'utf8');
      expect(s).toMatch(/ERR_INVALID_MAKEUP_REASON/);
      expect(s).toMatch(/makeupReason: reasonCode/);
      expect(s).toMatch(/formatMakeupNote\(/);
      expect(s).toMatch(/reason: makeupReasonLabel\(reasonCode\)/);
    }
  });
});

// =====================================================================
// 2026-12-20 UX 修正清單 C 組（docs/體檢/2026-12-20-UX測試與修正清單.md）
// =====================================================================
const SRC_DIR = path.join(__dirname, '../firebase-functions/functions/src');
const readSrc = (f) => fs.readFileSync(path.join(SRC_DIR, f), 'utf8');

/** 台北時間 → Date（測試資料用） */
const tpe = (ymd, hm = '00:00') => new Date(`${ymd}T${hm}:00+08:00`);

// ------------------------------------------------ C1 同日重複請假
describe('C1 hasActiveLeave（同一天不可重複請假）', () => {
  const hasActiveLeave = new Function(
    `${grab(HELPERS_SRC, 'function hasActiveLeave(dayRecords)')}; return hasActiveLeave;`
  )();
  const leave = (audit, type = '請假') => ({ adjustmentType: '系統請假記錄', type, audit });

  it('已有待審或已核准的假單 → 擋', () => {
    expect(hasActiveLeave([leave('?')])).toBe(true);
    expect(hasActiveLeave([leave('v', '休假')])).toBe(true);
  });

  it('只有被退回的假單 → 可以重送', () => {
    expect(hasActiveLeave([leave('x')])).toBe(false);
  });

  it('當天只有打卡 / 補卡 → 不擋；沒資料也不擋', () => {
    expect(hasActiveLeave([
      { type: '上班', adjustmentType: '', audit: '' },
      { type: '下班', adjustmentType: '補打卡', audit: '?' },
    ])).toBe(false);
    expect(hasActiveLeave([])).toBe(false);
    expect(hasActiveLeave(undefined)).toBe(false);
  });

  it('submitLeave 在 transaction 內檢查並回 ERR_LEAVE_DUPLICATE', () => {
    const s = readSrc('submitLeave.js');
    expect(s).toMatch(/runTransaction/);
    expect(s).toMatch(/hasActiveLeave\(/);
    expect(s).toMatch(/ERR_LEAVE_DUPLICATE/);
  });
});

// ------------------------------------------------ C2 補卡時間
describe('C2 checkMakeupTime（補卡不可是未來、員工不可早於 45 天）', () => {
  const { checkMakeupTime, MAKEUP_MAX_BACKDAYS } = new Function(
    `${grabLine(HELPERS_SRC, 'const MAKEUP_MAX_BACKDAYS')}
     ${grabLine(HELPERS_SRC, 'const MAKEUP_FUTURE_TOLERANCE_MS')}
     ${grab(HELPERS_SRC, 'function checkMakeupTime(d, opts = {})')};
     return { checkMakeupTime, MAKEUP_MAX_BACKDAYS };`
  )();
  const now = tpe('2026-12-20', '10:00').getTime();
  const MIN = 60 * 1000;

  it('現在、過去 → 可以；晚 5 分鐘內（時鐘誤差）→ 可以', () => {
    expect(checkMakeupTime(new Date(now), { now })).toBeNull();
    expect(checkMakeupTime(tpe('2026-12-19', '23:30'), { now })).toBeNull();
    expect(checkMakeupTime(new Date(now + 4 * MIN), { now })).toBeNull();
  });

  it('晚於現在超過 5 分鐘 → ERR_PUNCH_TIME_FUTURE（員工、管理員都擋）', () => {
    expect(checkMakeupTime(new Date(now + 6 * MIN), { now })).toEqual({ code: 'ERR_PUNCH_TIME_FUTURE' });
    expect(checkMakeupTime(tpe('2026-12-20', '18:00'), { now, isAdmin: true }))
      .toEqual({ code: 'ERR_PUNCH_TIME_FUTURE' });
  });

  it('員工：台北今天往前 45 天的 00:00 可以，再早一分鐘就擋，並帶出可補區間', () => {
    expect(checkMakeupTime(tpe('2026-11-05', '00:00'), { now })).toBeNull();
    expect(checkMakeupTime(tpe('2026-11-04', '23:59'), { now })).toEqual({
      code: 'ERR_MAKEUP_OUT_OF_WINDOW',
      params: { days: 45, from: '2026-11-05', to: '2026-12-20' },
    });
  });

  it('管理員代補不受 45 天限制', () => {
    expect(checkMakeupTime(tpe('2026-06-01', '09:00'), { now, isAdmin: true })).toBeNull();
  });

  it('台北凌晨（UTC 還在前一天）也以台北日期算 45 天', () => {
    const early = tpe('2026-12-20', '00:30').getTime(); // UTC 12/19 16:30
    expect(checkMakeupTime(tpe('2026-11-05', '00:00'), { now: early })).toBeNull();
    expect(checkMakeupTime(tpe('2026-11-04', '23:59'), { now: early })).not.toBeNull();
  });

  it('不是合法日期 → ERR_INVALID_DATETIME', () => {
    expect(checkMakeupTime(new Date('x'), { now })).toEqual({ code: 'ERR_INVALID_DATETIME' });
  });

  it('回溯天數與前端 js/punch/make-up.js 一致', () => {
    const frontend = fs.readFileSync(path.join(__dirname, '../js/punch/make-up.js'), 'utf8');
    const m = frontend.match(/const MAKEUP_MAX_BACKDAYS = (\d+)/);
    expect(Number(m[1])).toBe(MAKEUP_MAX_BACKDAYS);
  });

  it('三個補卡端點都有套用；請假與虛擬卡不套用', () => {
    expect(readSrc('adjustPunch.js')).toMatch(/checkMakeupTime\(punchDate\)/);
    expect(readSrc('updateAdjustRequest.js')).toMatch(/checkMakeupTime\(newDate\)/);
    expect(readSrc('adjustPunchAsAdmin.js')).toMatch(/checkMakeupTime\(punchDate, \{ isAdmin: true \}\)/);
    expect(readSrc('submitLeave.js')).not.toMatch(/checkMakeupTime/);
    expect(readSrc('dailyVirtualPunch.js')).not.toMatch(/checkMakeupTime/);
  });
});

// ------------------------------------------------ C3 休息時段重疊
describe('C3 findBreakOverlap（休息時段不可重疊）', () => {
  const findBreakOverlap = new Function(
    `${grab(HELPERS_SRC, 'function findBreakOverlap(breaks)')}; return findBreakOverlap;`
  )();

  it('重疊 → 回傳是哪兩段（不管輸入順序）', () => {
    expect(findBreakOverlap([
      { name: '晚餐', start: '18:00', end: '18:30' },
      { name: '下午茶', start: '12:30', end: '13:30' },
      { name: '午餐', start: '12:00', end: '13:00' },
    ])).toEqual({ a: '午餐', b: '下午茶' });
  });

  it('頭尾相接不算重疊；單一時段、空陣列 → null', () => {
    expect(findBreakOverlap([
      { name: '午餐', start: '12:00', end: '13:00' },
      { name: '午休', start: '13:00', end: '13:30' },
    ])).toBeNull();
    expect(findBreakOverlap([{ name: '午餐', start: '12:00', end: '13:00' }])).toBeNull();
    expect(findBreakOverlap([])).toBeNull();
  });

  it('完全相同的兩段也算重疊', () => {
    expect(findBreakOverlap([
      { name: 'A', start: '12:00', end: '13:00' },
      { name: 'B', start: '12:00', end: '13:00' },
    ])).toEqual({ a: 'A', b: 'B' });
  });

  it('setBreakTimes 回 ERR_BREAK_OVERLAP 並帶 params', () => {
    expect(readSrc('setBreakTimes.js')).toMatch(/code: "ERR_BREAK_OVERLAP", params: overlap/);
  });
});

// ------------------------------------------------ C4 日狀態推導
const daySrc = [
  grabLine(ATTENDANCE_SRC, 'const TAIPEI_OFFSET_MS'),
  grab(ATTENDANCE_SRC, 'function toTaipei(date)'),
  grab(ATTENDANCE_SRC, 'function parseMonth(monthStr)'),
  grab(ATTENDANCE_SRC, 'function _hhmmToMin(s)'),
  grab(ATTENDANCE_SRC, 'function _dedupeAdjacentSameType(records)'),
  grab(ATTENDANCE_SRC, 'function _deriveDayReason(dayRecords)'),
  grab(ATTENDANCE_SRC, 'function summarizeByDay(records)'),
  grab(ATTENDANCE_SRC, 'function detectAbnormal(records, month)'),
].join('\n');
const { summarizeByDay, detectAbnormal } = new Function(
  `${daySrc}; return { summarizeByDay, detectAbnormal };`
)();

describe('C4 summarizeByDay / detectAbnormal（退回後重送、補卡只補一邊）', () => {
  const DAY = '2026-12-10';
  let seq = 0;
  const rec = (hm, type, extra = {}) => ({
    id: `r${++seq}`, date: tpe(DAY, hm), type, audit: '', adjustmentType: '', ...extra,
  });
  const leave = (audit, type = '請假') =>
    rec('08:00', type, { adjustmentType: '系統請假記錄', audit, locationName: '病假' });
  const fix = (hm, type, audit) => rec(hm, type, { adjustmentType: '補打卡', audit });
  // 退回後重送的假單時間、類型都相同，summarizeByDay 會印 [dup-record] 警告（既有行為），測試中靜音
  let warnSpy;
  beforeAll(() => { warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterAll(() => warnSpy.mockRestore());

  const day = (records) => summarizeByDay(records).find((d) => d.date === DAY);
  const abnormal = (records) => detectAbnormal(records, '2026-12').find((d) => d.date === DAY);

  it('請假被退回後重送並核准 → 請假已核准、不在異常清單（兩種資料順序都一樣）', () => {
    for (const records of [[leave('x'), leave('v')], [leave('v'), leave('x')]]) {
      expect(day(records).reason).toBe('STATUS_LEAVE_APPROVED');
      expect(abnormal(records)).toBeUndefined();
    }
  });

  it('同上且當日還有打卡 → 仍是請假已核准、工時 0（已核准請假日不計工時）', () => {
    const d = day([leave('x'), leave('v'), rec('09:00', '上班'), rec('18:00', '下班')]);
    expect(d.reason).toBe('STATUS_LEAVE_APPROVED');
    expect(d.hours).toBe(0);
  });

  it('請假被退回、沒有重送 → 照打卡狀況判斷（不會卡在請假）', () => {
    expect(day([leave('x')]).reason).toBe('STATUS_BOTH_MISSING');
    const d = day([leave('x'), rec('09:00', '上班'), rec('18:00', '下班')]);
    expect(d.reason).toBe('STATUS_PUNCH_NORMAL');
    expect(d.hours).toBe(9);
  });

  it('只補上班卡且核准、沒有下班卡 → 仍報缺下班卡、列入異常', () => {
    const records = [fix('09:00', '上班', 'v')];
    expect(day(records).reason).toBe('STATUS_PUNCH_OUT_MISSING');
    expect(day(records).hours).toBe(0);
    expect(abnormal(records).reason).toBe('STATUS_PUNCH_OUT_MISSING');
  });

  it('上班補卡已核准＋下班補卡待審 → 審核中，待審那張不計工時', () => {
    const d = day([fix('09:00', '上班', 'v'), fix('18:00', '下班', '?')]);
    expect(d.reason).toBe('STATUS_REPAIR_PENDING');
    expect(d.hours).toBe(0);
  });

  it('補卡被退回後重送待審 → 審核中（兩種資料順序都一樣）', () => {
    const live = rec('09:00', '上班');
    for (const records of [
      [live, fix('18:00', '下班', 'x'), fix('18:05', '下班', '?')],
      [live, fix('18:05', '下班', '?'), fix('18:00', '下班', 'x')],
    ]) {
      expect(day(records).reason).toBe('STATUS_REPAIR_PENDING');
    }
  });

  it('補卡被退回、沒有重送 → 照樣算缺卡', () => {
    expect(day([rec('09:00', '上班'), fix('18:00', '下班', 'x')]).reason)
      .toBe('STATUS_PUNCH_OUT_MISSING');
  });

  it('上下班都齊且含已核准補卡 → 補卡通過、工時照算、不在異常清單', () => {
    const records = [rec('09:00', '上班'), fix('18:00', '下班', 'v')];
    expect(day(records).reason).toBe('STATUS_REPAIR_APPROVED');
    expect(day(records).hours).toBe(9);
    expect(abnormal(records)).toBeUndefined();
  });

  it('一般情況不變：正常、缺上班、缺下班、休假待審', () => {
    expect(day([rec('09:00', '上班'), rec('18:00', '下班')]).reason).toBe('STATUS_PUNCH_NORMAL');
    expect(day([rec('18:00', '下班')]).reason).toBe('STATUS_PUNCH_IN_MISSING');
    expect(day([rec('09:00', '上班')]).reason).toBe('STATUS_PUNCH_OUT_MISSING');
    expect(day([leave('?')]).reason).toBe('STATUS_LEAVE_PENDING');
  });

  it('notifyAbnormalPunch 的缺卡計算用同一個 reason：審核中不算、只補一邊照算', () => {
    const records = [
      // 12/10：補卡被退回後重送待審 → 不算
      rec('09:00', '上班'), fix('18:00', '下班', 'x'), fix('18:05', '下班', '?'),
      // 12/11：只補上班卡且核准、沒有下班卡 → 算
      { id: 'n1', date: tpe('2026-12-11', '09:00'), type: '上班', adjustmentType: '補打卡', audit: 'v' },
    ];
    expect(missingPunchDays(summarizeByDay(records), '2026-12-31')).toEqual(['2026-12-11']);
  });
});

// ------------------------------------------------ C5 跨日班虛擬卡
describe('C5 isOvernightShift（虛擬卡只看有效卡）', () => {
  const VIRTUAL_SRC = readSrc('dailyVirtualPunch.js');
  const isOvernightShift = new Function(
    `${grab(VIRTUAL_SRC, 'function isCountablePunch(rec)')}
     ${grab(VIRTUAL_SRC, 'function isOvernightShift(dayBeforeRecs, yesterdayRecs)')};
     return isOvernightShift;`
  )();
  const p = (ymd, hm, type, extra = {}) => ({ _ts: tpe(ymd, hm), type, audit: '', adjustmentType: '', ...extra });
  const fix = (ymd, hm, type, audit) => p(ymd, hm, type, { adjustmentType: '補打卡', audit });
  const inBefore = p('2026-12-18', '22:00', '上班');

  it('前天上班、昨天凌晨即時下班卡 → 是跨日班', () => {
    expect(isOvernightShift([inBefore], [p('2026-12-19', '06:00', '下班')])).toBe(true);
  });

  it('昨天凌晨的下班卡是「已退回」或「待審」的補卡 → 不補虛擬卡', () => {
    expect(isOvernightShift([inBefore], [fix('2026-12-19', '06:00', '下班', 'x')])).toBe(false);
    expect(isOvernightShift([inBefore], [fix('2026-12-19', '06:00', '下班', '?')])).toBe(false);
  });

  it('昨天凌晨的下班卡是「已核准」的補卡 → 是跨日班', () => {
    expect(isOvernightShift([inBefore], [fix('2026-12-19', '06:00', '下班', 'v')])).toBe(true);
  });

  it('被退回的補卡不會蓋掉後面真正的卡', () => {
    // 昨天：00:30 被退回的上班補卡 + 06:00 即時下班 → 第一張有效卡是下班
    expect(isOvernightShift(
      [inBefore],
      [fix('2026-12-19', '00:30', '上班', 'x'), p('2026-12-19', '06:00', '下班')]
    )).toBe(true);
    // 前天：22:00 上班之後有一張被退回的下班補卡 → 最後一張有效卡仍是上班
    expect(isOvernightShift(
      [inBefore, fix('2026-12-18', '23:00', '下班', 'x')],
      [p('2026-12-19', '06:00', '下班')]
    )).toBe(true);
  });

  it('假單不算打卡；已補過虛擬卡（再跑一次）不重複補', () => {
    const leave = p('2026-12-19', '08:00', '請假', { adjustmentType: '系統請假記錄', audit: 'v' });
    expect(isOvernightShift([inBefore], [leave])).toBe(false);
    const vOut = p('2026-12-18', '23:59', '下班', { adjustmentType: '系統虛擬卡', audit: 'v' });
    const vIn = p('2026-12-19', '00:00', '上班', { adjustmentType: '系統虛擬卡', audit: 'v' });
    expect(isOvernightShift([inBefore, vOut], [vIn, p('2026-12-19', '06:00', '下班')])).toBe(false);
  });

  it('前天正常下班 → 不是跨日班', () => {
    expect(isOvernightShift(
      [p('2026-12-18', '09:00', '上班'), p('2026-12-18', '18:00', '下班')],
      [p('2026-12-19', '09:00', '上班')]
    )).toBe(false);
  });
});

// ------------------------------------------------ C6 / C9 員工取消自己的申請
describe('C6 ownPendingRequestError（可取消自己待審的假單）', () => {
  const ownPendingRequestError = new Function(
    `${grab(HELPERS_SRC, 'function ownPendingRequestError(data, userId, opts = {})')};
     return ownPendingRequestError;`
  )();
  const leave = (audit, userId = 'U1') => ({ userId, audit, adjustmentType: '系統請假記錄', type: '請假' });
  const fix = (audit, userId = 'U1') => ({ userId, audit, adjustmentType: '補打卡', type: '上班' });
  const del = { allowLeave: true };

  it('刪除：自己待審的假單、補卡都可以', () => {
    expect(ownPendingRequestError(leave('?'), 'U1', del)).toBeNull();
    expect(ownPendingRequestError(fix('?'), 'U1', del)).toBeNull();
  });

  it('刪除：已核准、已退回的不行', () => {
    expect(ownPendingRequestError(leave('v'), 'U1', del)).toBe('ERR_ALREADY_REVIEWED');
    expect(ownPendingRequestError(leave('x'), 'U1', del)).toBe('ERR_ALREADY_REVIEWED');
  });

  it('刪除：別人的不行；不存在回 ERR_NOT_FOUND', () => {
    expect(ownPendingRequestError(leave('?', 'U2'), 'U1', del)).toBe('ERR_NO_PERMISSION');
    expect(ownPendingRequestError(null, 'U1', del)).toBe('ERR_NOT_FOUND');
  });

  it('刪除：一般打卡、系統虛擬卡不行', () => {
    expect(ownPendingRequestError({ userId: 'U1', audit: '?', adjustmentType: '' }, 'U1', del))
      .toBe('ERR_NOT_ADJUSTMENT');
    expect(ownPendingRequestError({ userId: 'U1', audit: '?', adjustmentType: '系統虛擬卡' }, 'U1', del))
      .toBe('ERR_NOT_ADJUSTMENT');
  });

  it('修改（updateAdjustRequest）仍只收補打卡，假單不能改', () => {
    expect(ownPendingRequestError(fix('?'), 'U1')).toBeNull();
    expect(ownPendingRequestError(leave('?'), 'U1')).toBe('ERR_NOT_ADJUSTMENT');
  });

  it('C9：修改、刪除都在 transaction 內檢查再寫入，之後仍重算月度聚合', () => {
    const upd = readSrc('updateAdjustRequest.js');
    const delSrc = readSrc('deleteAdjustRequest.js');
    expect(upd).toMatch(/runTransaction[\s\S]*ownPendingRequestError\(d, session\.user\.userId\)[\s\S]*tx\.update\(ref/);
    expect(delSrc).toMatch(/runTransaction[\s\S]*ownPendingRequestError\(d, session\.user\.userId, \{ allowLeave: true \}\)[\s\S]*tx\.delete\(ref\)/);
    expect(upd).toMatch(/applyEventToMonthly\(/);
    expect(delSrc).toMatch(/applyEventToMonthly\(/);
  });
});

// ------------------------------------------------ C7 / C8 / C10
describe('C7 isActiveAdmin（停用、離職的管理員不收通知）', () => {
  const isActiveAdmin = new Function(
    `${grab(HELPERS_SRC, 'function isActiveAdmin(emp)')}; return isActiveAdmin;`
  )();

  it('只留啟用中的管理員（狀態空白視為啟用，與 verifySession 同慣例）', () => {
    expect(isActiveAdmin({ dept: '管理員', status: '啟用' })).toBe(true);
    expect(isActiveAdmin({ dept: '管理員' })).toBe(true);
    expect(isActiveAdmin({ dept: '管理員', status: '停用' })).toBe(false);
    expect(isActiveAdmin({ dept: '管理員', status: '已離職' })).toBe(false);
    expect(isActiveAdmin({ dept: '管理員', status: '未啟用' })).toBe(false);
    expect(isActiveAdmin({ dept: '一般員工', status: '啟用' })).toBe(false);
    expect(isActiveAdmin(undefined)).toBe(false);
  });

  it('getAdminList 有套用；verifyAdmin 不依賴 getAdminList（權限判斷不受影響）', () => {
    expect(grab(HELPERS_SRC, 'async function getAdminList()')).toMatch(/isActiveAdmin\(doc\.data\(\)\)/);
    expect(grab(HELPERS_SRC, 'async function verifyAdmin(sessionToken)')).not.toMatch(/getAdminList/);
  });
});

describe('C8 通知要 await、C10 死碼已刪', () => {
  it('三個端點的 notifyAdmins 都有 await，且包在 try/catch', () => {
    for (const f of ['adjustPunch.js', 'submitLeave.js', 'adjustPunchAsAdmin.js']) {
      const s = readSrc(f);
      const calls = s.match(/^.*notifyAdmins\(/gm).filter((l) => !/^\s*(\/\/|\*)/.test(l));
      expect(calls.length).toBeGreaterThan(0);
      calls.forEach((l) => expect(l).toMatch(/await notifyAdmins\(/));
      expect(s).toMatch(/try \{\s*await notifyAdmins\(/);
    }
  });

  it('申請人是管理員時不通知自己', () => {
    expect(readSrc('submitLeave.js')).toMatch(/excludeUserId: user\.userId/);
    expect(readSrc('adjustPunch.js')).toMatch(/excludeUserId: user\.userId/);
  });

  it('consumeOneTimeToken 已移除', () => {
    expect(HELPERS_SRC).not.toMatch(/consumeOneTimeToken/);
  });
});

// ------------------------------------------------ 新錯誤碼五語都有
describe('C 組新錯誤碼五語齊全', () => {
  const LANGS = ['zh-TW', 'en-US', 'ja', 'vi', 'id'];
  const CODES = ['ERR_LEAVE_DUPLICATE', 'ERR_BREAK_OVERLAP', 'ERR_PUNCH_TIME_FUTURE', 'ERR_MAKEUP_OUT_OF_WINDOW'];
  it.each(LANGS)('%s', (lang) => {
    const dict = JSON.parse(fs.readFileSync(path.join(__dirname, `../i18n/${lang}.json`), 'utf8'));
    CODES.forEach((c) => expect(typeof dict[c]).toBe('string'));
    expect(dict.ERR_BREAK_OVERLAP).toMatch(/\{a\}[\s\S]*\{b\}/);
  });
});

// ------------------------------------------------ F1 / F2 管理員修改
describe('F1/F2 updateAttendanceAsAdmin（不可改到未來、不可繞過同日重複請假）', () => {
  const SRC = fs.readFileSync(path.join(__dirname, '../firebase-functions/functions/src/updateAttendanceAsAdmin.js'), 'utf8');
  const needs = new Function(
    `${grab(HELPERS_SRC, 'function adminLeaveEditNeedsCheck(oldAudit, newAudit, dateChanged)')}; return adminLeaveEditNeedsCheck;`
  )();

  it('已退回改成已核准／待審 → 要查同日假單', () => {
    expect(needs('x', 'v', false)).toBe(true);
    expect(needs('x', '?', false)).toBe(true);
  });
  it('有效假單改日期 → 要查；只改備註或改成已退回 → 不用', () => {
    expect(needs('v', undefined, true)).toBe(true);
    expect(needs('v', undefined, false)).toBe(false);
    expect(needs('?', 'x', true)).toBe(false);
    expect(needs('x', undefined, true)).toBe(false);
  });
  it('原始碼：非假單的時間走 checkMakeupTime，假單走 hasActiveLeave', () => {
    expect(SRC).toMatch(/adjustmentType !== "系統請假記錄"[\s\S]{0,120}checkMakeupTime\(newDate, \{ isAdmin: true \}\)/);
    expect(SRC).toMatch(/adminLeaveEditNeedsCheck\(old\.audit, updateData\.audit, !!newDate\)[\s\S]{0,600}ERR_LEAVE_DUPLICATE/);
  });
});
