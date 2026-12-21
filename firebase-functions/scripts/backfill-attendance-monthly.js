#!/usr/bin/env node
/**
 * backfill-attendance-monthly — 一次性 backfill 歷史月份聚合 doc
 *
 * 對應計畫：docs/plans/Firestore-讀取最佳化-月度聚合計畫.md §3.7
 *
 * 用途：
 *   Phase 2 deploy 前跑一次，把所有歷史月份的 attendanceMonthly 聚合 doc 補完，
 *   把 lazy backfill 的競態窗口降到 0。
 *
 * 前置條件：
 *   - Phase 1 (mutation 端點 shadow write) 已 deploy
 *   - 跑這個腳本時，建議在低流量時段（避免並行 punch 造成競態，雖然腳本檢查 doc
 *     存在性會 idempotent，但避免不必要的覆寫）
 *
 * 執行方式（從 firebase-functions/ 目錄執行）：
 *   1. 先設定 ADC（Application Default Credentials）：
 *        gcloud auth application-default login
 *
 *   2. 試跑（不寫入）：
 *        node scripts/backfill-attendance-monthly.js --dry-run --month=2026-04
 *
 *   3. 試跑單員工：
 *        node scripts/backfill-attendance-monthly.js --dry-run --user=Uxxxxxx
 *
 *   4. 正式跑：
 *        node scripts/backfill-attendance-monthly.js
 *
 *   5. 強制覆寫已存在的聚合 doc（譬如修 schema bug 後重建）：
 *        node scripts/backfill-attendance-monthly.js --force
 *
 * 旗標：
 *   --dry-run            只 log 不寫入
 *   --force              覆寫已存在的聚合 doc（預設跳過）
 *   --month=YYYY-MM      只處理指定月份（其他月份不動）
 *   --user=Uxxxxxx       只處理指定員工
 *   --project=wenhui-…   覆寫專案 ID（預設讀 ADC）
 */

"use strict";

// 由於 scripts/ 沒有自己的 node_modules，從 ../functions/ 借用 firebase-admin
// （createRequire 把 require 解析根錨定到 functions/package.json，所以從任何
//  目錄跑 `node scripts/backfill-attendance-monthly.js` 都能找到 module）
const path = require("node:path");
const { createRequire } = require("node:module");
const requireFromFunctions = createRequire(
  path.join(__dirname, "..", "functions", "package.json")
);
const admin = requireFromFunctions("firebase-admin");
const { getFirestore } = requireFromFunctions("firebase-admin/firestore");

// ===================================
// CLI 參數解析
// ===================================
const args = process.argv.slice(2);
const flags = {
  dryRun: args.includes("--dry-run"),
  force: args.includes("--force"),
  month: null,
  user: null,
  project: null,
};
for (const arg of args) {
  if (arg.startsWith("--month=")) flags.month = arg.slice(8);
  if (arg.startsWith("--user=")) flags.user = arg.slice(7);
  if (arg.startsWith("--project=")) flags.project = arg.slice(10);
}

if (flags.month && !/^\d{4}-\d{2}$/.test(flags.month)) {
  console.error(`❌ --month 格式錯誤：${flags.month}，預期 YYYY-MM`);
  process.exit(1);
}

// ===================================
// Firebase Admin 初始化
// ===================================
const projectId = flags.project || process.env.GCLOUD_PROJECT || "wenhui-check-in-system";
admin.initializeApp({ projectId });
// 與 _helpers.js 一致：明確使用 'default' 資料庫（在 asia-east1）
const FIRESTORE_DATABASE_ID = "default";
const db = getFirestore(admin.app(), FIRESTORE_DATABASE_ID);

// ===================================
// 載入 _attendance.js 的 summarizeByDay
// ===================================
// 直接用上線中的那份計算（以前這裡抄了一份副本，後端改規則後就會算出舊結果）。
// _helpers.js 有 `if (!admin.apps.length)` 守衛，上面已初始化就不會衝突。
const { summarizeByDay } = require(path.join(__dirname, "..", "functions", "src", "_attendance.js"));

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

function toTaipei(date) {
  return new Date(date.getTime() + TAIPEI_OFFSET_MS);
}

function parseMonth(monthStr) {
  const m = String(monthStr || "").match(/^(\d{4})-(\d{1,2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const start = new Date(Date.UTC(year, month, 1, 0, 0, 0) - TAIPEI_OFFSET_MS);
  const end = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0) - TAIPEI_OFFSET_MS);
  return { start, end, year, month };
}


// ===================================
// Backfill 主邏輯
// ===================================

async function listEmployees() {
  if (flags.user) {
    const snap = await db.collection("employees").doc(flags.user).get();
    if (!snap.exists) {
      console.error(`❌ 員工 ${flags.user} 不存在`);
      process.exit(1);
    }
    return [{ userId: flags.user, name: snap.data()?.name || "" }];
  }
  const snap = await db.collection("employees").get();
  return snap.docs.map((d) => ({
    userId: d.id,
    name: d.data()?.name || "",
  }));
}

/**
 * 找出該員工所有「有 attendance 資料」的月份
 */
async function findActiveMonths(userId) {
  if (flags.month) return [flags.month];

  // 用兩次 limit(1) 查詢拿到最早 / 最晚的 timestamp
  const [oldestSnap, newestSnap] = await Promise.all([
    db
      .collection("attendance")
      .where("userId", "==", userId)
      .orderBy("timestamp", "asc")
      .limit(1)
      .get(),
    db
      .collection("attendance")
      .where("userId", "==", userId)
      .orderBy("timestamp", "desc")
      .limit(1)
      .get(),
  ]);

  if (oldestSnap.empty || newestSnap.empty) return [];

  const oldest = oldestSnap.docs[0].data().timestamp.toDate();
  const newest = newestSnap.docs[0].data().timestamp.toDate();

  const monthsSet = new Set();
  let cursor = toTaipei(oldest);
  const stop = toTaipei(newest);
  while (
    cursor.getUTCFullYear() < stop.getUTCFullYear() ||
    (cursor.getUTCFullYear() === stop.getUTCFullYear() &&
      cursor.getUTCMonth() <= stop.getUTCMonth())
  ) {
    monthsSet.add(
      `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, "0")}`
    );
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
  }
  return Array.from(monthsSet).sort();
}

async function fetchMonthRecords(userId, month) {
  const range = parseMonth(month);
  if (!range) return [];
  const snap = await db
    .collection("attendance")
    .where("userId", "==", userId)
    .where("timestamp", ">=", range.start)
    .where("timestamp", "<", range.end)
    .orderBy("timestamp", "asc")
    .get();
  return snap.docs.map((doc) => ({
    id: doc.id,
    ...doc.data(),
    date: doc.data().timestamp?.toDate?.() || doc.data().timestamp,
  }));
}

async function backfillUserMonth(userId, month, stats) {
  const docId = `${userId}_${month}`;
  const ref = db.collection("attendanceMonthly").doc(docId);

  if (!flags.force) {
    const existing = await ref.get();
    stats.reads += 1;
    if (existing.exists) {
      stats.skipped += 1;
      console.log(`  [skip] ${month}（已存在）`);
      return;
    }
  }

  const records = await fetchMonthRecords(userId, month);
  stats.reads += records.length || 1;

  if (records.length === 0) {
    stats.empty += 1;
    console.log(`  [empty] ${month}（無 attendance 資料，不寫入）`);
    return;
  }

  const dailyStatus = summarizeByDay(records);

  if (flags.dryRun) {
    stats.wouldWrite += 1;
    // 列出和現有聚合比，狀態或工時會變的日子（只印日期與狀態碼，不印個資）
    const existing = (await ref.get()).data();
    stats.reads += 1;
    const oldBy = new Map(((existing && existing.dailyStatus) || []).map((d) => [d.date, d]));
    for (const d of dailyStatus) {
      const o = oldBy.get(d.date);
      const was = o ? o.reason : "(無)";
      if (!o || o.reason !== d.reason || JSON.stringify(o.hours) !== JSON.stringify(d.hours)) {
        stats.changedDays = (stats.changedDays || 0) + 1;
        console.log(`    [變] ${d.date} ${was} → ${d.reason}`);
      }
    }
    console.log(
      `  [dry] ${month}（讀 ${records.length} docs，會寫入 ${dailyStatus.length} 天 dailyStatus）`
    );
    return;
  }

  await ref.set({
    userId,
    month,
    dailyStatus,
    recordCount: records.length,
    rebuiltAt: admin.firestore.FieldValue.serverTimestamp(),
    lastEventAt: admin.firestore.FieldValue.serverTimestamp(),
    schemaVersion: 1,
    backfilledBy: "scripts/backfill-attendance-monthly.js",
  });
  stats.written += 1;
  stats.writes += 1;
  console.log(`  [write] ${month}（讀 ${records.length} docs → 寫 1 doc）`);
}

async function main() {
  const mode = flags.dryRun ? "DRY-RUN" : flags.force ? "FORCE" : "LIVE";
  console.log(`[backfill] 開始（mode=${mode}, project=${projectId}）`);
  if (flags.month) console.log(`[backfill] 限定月份：${flags.month}`);
  if (flags.user) console.log(`[backfill] 限定員工：${flags.user}`);

  const stats = {
    reads: 0,
    writes: 0,
    written: 0,
    skipped: 0,
    empty: 0,
    wouldWrite: 0,
    failed: 0,
  };

  const employees = await listEmployees();
  stats.reads += employees.length || 1;
  console.log(`[backfill] 找到 ${employees.length} 員工`);

  for (const emp of employees) {
    let months;
    try {
      months = await findActiveMonths(emp.userId);
      stats.reads += 2; // oldest + newest 各 1 read
    } catch (err) {
      stats.failed += 1;
      console.error(`❌ ${emp.userId} ${emp.name} findActiveMonths 失敗:`, err.message);
      continue;
    }
    if (months.length === 0) {
      console.log(`[backfill] ${emp.userId} ${emp.name} → 無歷史資料，跳過`);
      continue;
    }
    console.log(
      `[backfill] ${emp.userId} ${emp.name} → ${months[0]} ~ ${months[months.length - 1]}（${months.length} 月）`
    );
    for (const month of months) {
      try {
        await backfillUserMonth(emp.userId, month, stats);
      } catch (err) {
        stats.failed += 1;
        console.error(
          `❌ ${emp.userId} ${month} 失敗:`,
          err.message
        );
      }
    }
  }

  console.log("");
  console.log("[backfill] 完成");
  console.log(
    `  員工 ${employees.length} / 寫入 ${stats.written} / 跳過 ${stats.skipped} / ` +
      `空月 ${stats.empty} / 預演 ${stats.wouldWrite} / 失敗 ${stats.failed}`
  );
  console.log(`  reads ≈ ${stats.reads}, writes ≈ ${stats.writes}`);
  if (flags.dryRun) {
    console.log(`  狀態或工時會改變的日子：${stats.changedDays || 0} 天`);
    console.log("  ⚠️ DRY-RUN：沒有實際寫入。確認數字後拿掉 --dry-run 再跑一次。");
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[backfill] 例外:", err);
    process.exit(1);
  });
