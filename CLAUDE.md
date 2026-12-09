# 文輝考勤系統（wenhuistage-ops.github.io）

文輝舞台技術的員工打卡／考勤系統：員工用 LINE 登入、手機 GPS 打卡，管理員審核補卡與請假、算勞基法工時並匯出薪資 Excel。
正式站：<https://wenhuistage-ops.github.io/>（GitHub Pages）。完整說明看 `README.md`、`docs/README.md`。

> 舊名 Attendance-System（GAS + Google 試算表），2026 年改成 Firebase，舊碼只留在 `docs/legacy/`，**別再參考或改回 GAS**。

## 技術棧
- **前端**：純靜態、無框架、無打包。`index.html`（所有畫面都在這一檔）+ `js/*.js` 用 `<script defer>` 逐檔載入（順序在 `index.html` 最下面）
  - Tailwind CSS 4：`style.css` → `compiled.css`（唯一建置步驟，**compiled.css 要進版控**）
  - Leaflet + OSM 地圖、DOMPurify（自託管 `js/vendor/`）、SheetJS 匯出 Excel、PWA（`sw.js` + `manifest.json`）
- **後端**：Firebase Cloud Functions（Node 22，區域 `asia-southeast1`）+ Firestore，專案 `wenhui-check-in-system`
  - 程式在 `firebase-functions/functions/src/`，一檔一個 function，共用邏輯在 `_helpers.js`、`_attendance.js`、`_review.js`
  - `firestore.rules` 全鎖，前端只能透過 `httpsCallable` 呼叫 function（`js/firestore-client.js`）
  - 管理員判斷在後端：`employees.dept === "管理員"`，不信任前端
- **LINE**：LINE Login（登入）+ Messaging API（推播、補卡審核卡片、圖文選單）
- 機密用 `defineSecret`：`LINE_CHANNEL_ID`、`LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_MESSAGING_CHANNEL_SECRET`
  （Login 和 Messaging 是兩個不同 channel，兩個 secret 值不一樣）

## 重要資料夾
| 路徑 | 內容 |
|---|---|
| `js/app.js` | 啟動、登入、深層連結（`#monthly-view`、`#review`） |
| `js/punch/` | 打卡流程、補卡（`make-up.js`）、一鍵打卡（`auto-punch.js`）、異常紀錄 |
| `js/admin.js` | 管理員後台（員工設定、審核、報表、薪資 Excel） |
| `js/labor-hours.js` | 勞基法分段工時、勞健保、薪資換算（規則見 `docs/rules/薪資與加班計算規則整理.md`） |
| `js/config.js` | Firebase 設定、LINE 登入回跳網址 |
| `i18n/` | **五語系**：`zh-TW` / `en-US` / `ja` / `vi` / `id`（`.json`） |
| `firebase-functions/` | 後端（獨立部署單位），`scripts/` 是維運腳本（backfill 等） |
| `scripts/deploy.sh` | 一鍵部署（前端 push + 後端 deploy） |
| `scripts/line-richmenu/` | LINE 圖文選單：`menu.html` → `menu.png`、`upload.js` 上傳 |
| `tests/` | Jest 測試（前端邏輯 + `backend-validation.test.js` 測後端純函式） |
| `docs/` | 架構、資料模型、規則、計畫、檢查報告 |

## 本機開發
```bash
npm install                 # 只為了 Tailwind CLI 和 Jest
python3 -m http.server 8765 --bind 127.0.0.1   # .claude/launch.json 的「static」設定
npm run build:css           # 改過 style.css 或 index.html/js 用了新的 Tailwind class 都要跑
npm test                    # Jest
```
- ⚠️ 本機前端連的是**正式**的 Cloud Functions + Firestore，沒有測試環境；送出的打卡、補卡都是真資料
- LINE 登入要回跳的網址必須先在 LINE Developers 登記，本機多半登不進去；要看登入後畫面先確認有沒有 session
- 後端模擬器：`cd firebase-functions/functions && npm run serve`（很少用）

## 部署（前端、後端是兩件事）
- **前端**：push `main` → GitHub Pages 自動上線（1～2 分鐘）。沒有 CI，push 什麼線上就是什麼
- **後端**：push **不會**更新 function，要另外跑：
  ```bash
  cd firebase-functions
  firebase deploy --only functions --project wenhui-check-in-system
  firebase deploy --only functions:punch,functions:adjustPunch --project wenhui-check-in-system  # 只部署幾支
  ```
  predeploy 會跑 `eslint`，所以 `firebase-functions/functions/` 要先 `npm install`
- **一鍵**：`scripts/deploy.sh`（`--skip-backend` / `--skip-frontend` / `--force-backend`）；工作區不乾淨會擋
- 上線後驗證清單：`docs/部署檢查清單.md`。看 log：`firebase functions:log --only punch --project wenhui-check-in-system`
- 圖文選單：`LINE_TOKEN="$(cd firebase-functions && firebase functions:secrets:access LINE_CHANNEL_ACCESS_TOKEN)" node scripts/line-richmenu/upload.js`
- 排程（Asia/Taipei）：03:00 `cleanExpiredSessions` → 04:00 `dailyVirtualPunch`（跨日班補虛擬卡）→ 09:00 `checkYesterdayPunch`（忘記打卡提醒）、`notifyAbnormalPunch`（本月缺卡 ≥3 天通知管理員）

## 多語系
- 五個檔 `i18n/*.json` 的 key **一定要一起加**，少一個語系畫面就會直接顯示 key 名稱
- HTML 用 `data-i18n="KEY"`；JS 用 `t('KEY', { 參數 })`（`js/modules/i18n.js`）
- ⚠️ `renderTranslations` 會用 textContent 蓋掉整個元素：**含圖示或動態內容的元素，`data-i18n` 要放在內層 `<span>`**，不然圖示 / 備註內容會被抹掉
- 後端回傳的錯誤碼（`ERR_*`）和型別（上班/下班/請假/休假）也走 `t()` 翻譯，新增錯誤碼記得五語都補
- LINE 推播依員工自己的語言發送（後端）；圖文選單圖片只用圖示 + 英文，不分語言

## 手機 / 電腦排版
- 員工幾乎都用手機（375 寬直向），管理員會用電腦；**改 UI 兩種寬度都要開瀏覽器看**
- 管理員頁 `#admin-view` 的突破斷點是 **640px**，和內層多欄 grid（`sm:`）對齊；別改回 1024，否則 640～1023（手機橫向、平板）會變成「塞進手機寬度的電腦版」
- 主 tab 列要 `flex-wrap` + 按鈕 `white-space: nowrap`；管理員登入後 tab 從 3 顆變 6 顆，不換行會擠成中文一字一行
- 改了 `index.html` / `js/` 後要把 `sw.js` 的 `CACHE_VERSION`（目前 `wh-vN`）加 1，不然已安裝的 PWA 會一直用舊檔

## ⚠️ 踩過的坑
- **Firestore 有兩個資料庫**：真正在用的是 `default`（asia-east1，名稱沒有括號），另一個 `(default)`（nam5）是空的。
  `firebase-functions/firebase.json` 必須保留 `"database": "default"`、`_helpers.js` 也明確指定，否則 index 會建到空的那個，讀取量暴增好幾倍（2026-05 踩過）
- **compiled.css 必須在根目錄且進版控**：曾因取消追蹤 `dist/` 連帶刪掉 CSS，線上版面全跑掉（`af1f521`）
- **CSP 在 `index.html` 的 `<meta>`**：新增任何外部網域（CDN、API、圖片）要同步改對應的 `*-src`，否則被瀏覽器擋。script-src 沒有 `unsafe-inline`，**不可寫 inline script 或 `onclick=`**
- **CORS 白名單** 在 `firebase-functions/functions/src/_helpers.js` 的 `CORS_ORIGINS`：換網域 / 加自訂網域要改這裡並重新部署後端，不然前端所有 API 都失敗
- **使用者輸入拼進 innerHTML 前一律 `escapeHtml()`**（`js/core.js`）+ DOMPurify；請假原因、備註都出過 XSS
- **月度聚合 `attendanceMonthly/{userId}_{YYYY-MM}`**：所有寫入打卡的 function 都要呼叫 `applyEventToMonthly`（`_attendance.js`）。改了聚合邏輯，舊 doc 要跑
  `firebase-functions/scripts/backfill-attendance-monthly.js --force` 重建（先 `--dry-run`）
- **去重只能合併「兩筆都是即時打卡」**：補打卡曾因落在同型卡 5 分鐘內被 `_dedupeAdjacentSameType` 吃掉，月曆和匯出都看不到（`9debc77`）
- **未核准 / 已拒絕的補卡不可計入工時**；已核准請假日不計工時（防雙重給付）。審核走 `_review.js` 的狀態機 + transaction，網頁審核和 LINE 卡片審核（`lineWebhook.js`）共用
- **快取**：`getLocations` 的 in-process 快取曾讓新增地點 5 分鐘後才出現（多個實例不同步，`8ae0af3`）；
  前端管理員端快取沒有 TTL，匯出薪資 Excel 前會先清該員工該月快取，新增匯出功能也要照做
- **月曆渲染**：`renderCalendarWithData`（`js/ui.js`）要擋掉缺 `date` 的紀錄，不然整頁「發生系統錯誤」。手機看不到 console，錯誤訊息要帶技術原因
- **一鍵打卡 `?action=in|out`**（LINE 圖文選單的上班/下班）：進站直接打卡不再確認；URL 參數要先清掉，避免重新整理重複打卡
- **時間一律台北時區**（排程設 `timeZone: "Asia/Taipei"`）；跨日班靠 04:00 的虛擬卡補 23:59:59 / 00:00:00，漏打卡檢查只看到前天
- **`scripts/deploy.sh` 的 remote URL**：URL 內的 GitHub username 是故意的（用來選帳號），只有該帳號沒在 `gh` 登入時才會被拔掉；拔錯會 push 403（`b4f175f`）
- 服務帳號金鑰放 `~/.config/wenhui/serviceAccountKey.json`，**不在 repo 內**；維運腳本優先用 `gcloud auth application-default login`
- `firebase-functions/DEPLOY.md` 是第一次建置時的文件，裡面的 `?backend=gas`、`npm run dev`、Vite 都已移除，別照做
