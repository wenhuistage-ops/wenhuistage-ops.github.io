/**
 * 異常紀錄模組（從 punch.js Region 3 抽出）
 *
 * 職責：查詢、補充申請狀態、渲染異常打卡記錄。
 * 依賴全域：cacheManager、callApifetch、renderTranslations、DOMPurify、
 *           recordsLoadingEl、abnormalRecordsSectionEl、abnormalListEl、
 *           recordsEmptyEl（DOM 引用由 state.js / app.js 初始化）
 *
 * 載入順序：必須在 punch.js 之前載入（index.html 已處理）。
 */

// ===================================
// #region 異常紀錄檢查
// ===================================

// U-M6：這些狀態代表「申請已經送出、等主管審核」，不是員工還要再處理的異常。
// 用紅字列出會讓員工以為沒送成功而重複申請。
const PENDING_REASON_CODES = [
    'STATUS_REPAIR_PENDING',
    'STATUS_LEAVE_PENDING',
    'STATUS_VACATION_PENDING',
];

/**
 * 這筆異常紀錄是不是「審核中」（決定用琥珀色＋審核中標籤，而非紅字）。
 * @param {{status?: string, reason?: string}} record
 * @returns {boolean}
 */
function isPendingAbnormalRecord(record) {
    if (!record) return false;
    if (record.status === 'pending' || record.status === 'reviewing') return true;
    return PENDING_REASON_CODES.includes(record.reason);
}

/**
 * 純前端異常偵測（對齊後端 _attendance.js detectAbnormal 邏輯）
 *
 * 從月初到「今天」逐日掃描 dailyStatus：
 *   - 該日無記錄 → STATUS_BOTH_MISSING
 *   - 有記錄但 reason 非「正常／請假已批／休假已批／補打卡已批」→ 列為異常
 * 不掃未來日期。
 *
 * A18：
 *   - 整天沒紀錄的週末／國定假日不算異常（本來就不用上班）。
 *     ⚠️ 補班日：holidays-client 的 getDayKind 目前不分辨補班的週六（2026 全年沒有補班日），
 *     將來若恢復補班，要在 getDayKind 加判斷，這裡才會把補班日算回來。
 *   - 今天只有上班卡不算異常（人還在上班，下班卡本來就還沒打）。
 *
 * @param {Array} dailyStatus 後端的每日狀態
 * @param {string} monthKey 'YYYY-MM'
 * @param {Date} [now] 測試用；預設為現在
 */
function detectAbnormalLocal(dailyStatus, monthKey, now = new Date()) {
    const m = String(monthKey).match(/^(\d{4})-(\d{1,2})$/);
    if (!m) return [];
    const year = Number(m[1]);
    const monthIdx = Number(m[2]) - 1;

    const byDate = new Map((dailyStatus || []).map(d => [d.date, d]));
    const pad = n => String(n).padStart(2, '0');

    const today = now;
    const todayKey = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    // 是不是本來就不用上班的日子（週末、國定假日）；假日表沒載到時至少用星期幾判斷
    const isDayOff = (key, d) => {
        if (typeof getDayKind === 'function') return getDayKind(key).kind !== 'workday';
        return d.getDay() === 0 || d.getDay() === 6;
    };

    const start = new Date(year, monthIdx, 1);
    const end = new Date(year, monthIdx + 1, 1);

    const result = [];
    let counter = 0;
    for (let d = new Date(start); d < end; d.setDate(d.getDate() + 1)) {
        const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        if (key > todayKey) break;

        counter++;
        const day = byDate.get(key);
        if (!day) {
            if (isDayOff(key, d)) continue;
            result.push({ date: key, reason: 'STATUS_BOTH_MISSING', id: `abnormal-${counter}` });
        } else if (key === todayKey && day.reason === 'STATUS_PUNCH_OUT_MISSING') {
            continue; // 今天已打上班卡、還沒下班：不是異常
        } else if (
            day.reason !== 'STATUS_PUNCH_NORMAL' &&
            day.reason !== 'STATUS_LEAVE_APPROVED' &&
            day.reason !== 'STATUS_VACATION_APPROVED' &&
            day.reason !== 'STATUS_REPAIR_APPROVED'
        ) {
            result.push({ date: key, reason: day.reason, id: `abnormal-${counter}` });
        }
    }
    return result;
}

async function checkAbnormal(monthsToCheck = 1, forceRefresh = false) {
    // 檢查快取是否有效（問題 8.4：性能優化）
    // 🌟 P1-3 改進：使用統一的 CacheManager，自動處理 TTL
    const abnormalCache = !forceRefresh ? cacheManager.get('abnormal', 'records') : null;

    if (abnormalCache) {
        debugLog(`使用快取的異常記錄`);
        renderAbnormalRecords(abnormalCache);
        return;
    }

    const currentDate = new Date();
    const currentMonth = currentDate.getFullYear() + "-" + String(currentDate.getMonth() + 1).padStart(2, "0");
    const sessionUserId = localStorage.getItem("sessionUserId");

    // A18：判斷「這天本來就放假」要用假日表，先確定載好了（有 localStorage 快取，通常不用等）
    if (typeof ensureHolidaysLoaded === 'function') {
        try { await ensureHolidaysLoaded(currentDate.getFullYear()); } catch (_) { /* 載不到就只用週末判斷 */ }
    }

    debugLog("檢查異常記錄 - 當前月份:", currentMonth, "檢查月份數:", monthsToCheck, "用戶ID:", sessionUserId);

    // 2026-04-27 合併：原本呼叫 getAbnormalRecords 後端，但後端內部就是
    // getMonthlyAttendance + summarizeByDay + detectAbnormal，與 getCalendarSummary
    // 拿同一份資料。改為從前端月曆快取（'month'，loadMonthDetailData 會 fallback
    // 呼叫 getCalendarSummary）取得 dailyStatus 後，純前端計算 abnormal。
    const monthPromises = [];
    for (let i = 0; i < monthsToCheck; i++) {
        const checkDate = new Date(currentDate.getFullYear(), currentDate.getMonth() - i, 1);
        const month = checkDate.getFullYear() + "-" + String(checkDate.getMonth() + 1).padStart(2, "0");

        monthPromises.push(
            loadMonthDetailData(month)
                .then(dailyStatus => ({ dailyStatus: dailyStatus || [], month }))
                .catch(error => {
                    console.error(`檢查月份 ${month} 時出錯:`, error);
                    return { dailyStatus: [], month };
                })
        );
    }

    const results = await Promise.all(monthPromises);
    let allAbnormalRecords = [];

    for (const { dailyStatus, month } of results) {
        const abnormal = detectAbnormalLocal(dailyStatus, month);
        const recordsWithMonth = abnormal.map(record => ({
            ...record,
            month,
            displayDate: record.date,
        }));
        allAbnormalRecords = allAbnormalRecords.concat(recordsWithMonth);
        debugLog(`月份 ${month} 找到 ${abnormal.length} 條異常記錄`);
    }

    // 按日期排序（最新的在前面）
    allAbnormalRecords.sort((a, b) => new Date(b.displayDate) - new Date(a.displayDate));

    debugLog("總共找到 " + allAbnormalRecords.length + " 條異常記錄");

    // 隱藏載入動畫
    const recordsLoading = recordsLoadingEl;
    if (recordsLoading) recordsLoading.style.display = 'none';

    // 🌟 P1-3 改進：使用統一的 CacheManager 保存快取（自動 5 分鐘 TTL）
    cacheManager.set('abnormal', 'records', allAbnormalRecords);
    debugLog("異常記錄已快取");

    // 查詢待審核申請，並將狀態合併到異常記錄中
    await enrichAbnormalRecordsWithApplicationStatus(allAbnormalRecords);

    renderAbnormalRecords(allAbnormalRecords);
}

/**
 * 查詢待審核申請，並將狀態信息添加到異常記錄中
 * @param {Array} records - 異常記錄陣列
 */
async function enrichAbnormalRecordsWithApplicationStatus(records) {
    try {
        // 員工只該看自己的待審核：帶上 sessionUserId，避免（1）拉全公司
        // 多餘資料燒 reads（最多 200 筆 vs 員工自己通常 0-3 筆），（2）員工
        // 取得他人申請 metadata 的資訊洩漏
        const sessionUserId = localStorage.getItem('sessionUserId');
        const res = await callApifetch({
            action: 'getReviewRequest',
            userId: sessionUserId,
        });

        if (res.ok && res.reviewRequest) {
            // 為每個異常記錄檢查是否有對應的待審核申請
            const applicationsByDate = {};
            res.reviewRequest.forEach(app => {
                // 優先用後端的 date 欄位；舊版後端沒有時從 targetTime（YYYY-MM-DD HH:mm）取日期部分
                const appDate = app.date || String(app.targetTime || '').slice(0, 10);
                if (!appDate) return; // 沒有日期無從比對，跳過避免聚到 'undefined' key
                if (!applicationsByDate[appDate]) {
                    applicationsByDate[appDate] = [];
                }
                applicationsByDate[appDate].push(app);
            });

            // 將狀態合併到異常記錄中
            records.forEach(record => {
                // 匹配時需要考慮日期格式，記錄的 displayDate 格式是 YYYY-MM-DD
                const displayDate = record.displayDate; // 格式: YYYY-MM-DD

                if (applicationsByDate[displayDate] && applicationsByDate[displayDate].length > 0) {
                    record.status = 'pending'; // 有待審核申請
                    record.applications = applicationsByDate[displayDate];
                    debugLog(`異常記錄 ${displayDate} 有 ${record.applications.length} 個待審核申請`);
                }
            });
        }
    } catch (error) {
        console.error("查詢待審核申請時出錯:", error);
        // 即使出錯也繼續，不阻止異常記錄顯示
    }
}

/**
 * 渲染異常記錄列表
 * @param {Array} records - 異常記錄陣列
 */
function renderAbnormalRecords(records) {
    const abnormalRecordsSection = abnormalRecordsSectionEl;
    const abnormalList = abnormalListEl;
    const recordsEmpty = recordsEmptyEl;

    if (records.length > 0) {
        abnormalRecordsSection.style.display = 'block';
        recordsEmpty.style.display = 'none';
        abnormalList.replaceChildren();

        // 🚀 P4-2 優化：使用 DocumentFragment 批量插入 DOM
        const fragment = document.createDocumentFragment();

        records.forEach(record => {
            debugLog("Abnormal Record:", record.displayDate, record.reason, "Status:", record.status);

            // 判斷異常類型
            const displayReason = record.reason; // 直接使用 reason 作為顯示鍵

            // 只有當上班和下班都沒有打卡時，才顯示請假按鈕（A16：請假與休假合成一顆）
            const showLeaveButtons = record.reason === "STATUS_BOTH_MISSING";

            // 檢查是否有待審核申請（status: 'pending' 或 'reviewing'）
            const hasPendingApplication = record.status === 'pending' || record.status === 'reviewing';

            // U-M6：已送出申請的日子仍以紅字列出，員工以為沒送成功會再送一次。
            // 「有待審核申請」與「當日狀態本身就是 XXX(審核中)」都算審核中。
            const isPendingRecord = isPendingAbnormalRecord(record);

            // 檢查是否有請假/休假申請（待審核或已批准）
            const hasLeaveOrVacationRequest = [
                "STATUS_LEAVE_PENDING",
                "STATUS_VACATION_PENDING",
                "STATUS_LEAVE_APPROVED",
                "STATUS_VACATION_APPROVED"
            ].includes(record.reason);

            // 補打卡按鈕顯示條件：需排除請假/休假申請，只在打卡缺失時顯示
            const canShowAdjustBtn = !hasPendingApplication && !hasLeaveOrVacationRequest &&
                [
                    "STATUS_BOTH_MISSING",
                    "STATUS_PUNCH_IN_MISSING",
                    "STATUS_PUNCH_OUT_MISSING"
                ].includes(record.reason);

            const li = document.createElement('li');
            li.className = 'p-3 bg-gray-50 rounded-lg flex justify-between items-center gap-2 dark:bg-gray-700';

            // 動態生成按鈕HTML（A15：按鈕高度至少 44px、之間留間距，見 style.css #abnormal-list button）
            let buttonsHtml = '';
            if (canShowAdjustBtn) {
                buttonsHtml = `
                    <button data-i18n="ADJUST_BUTTON_TEXT" data-date="${record.displayDate}" data-reason="${record.reason}"
                            class="adjust-btn px-3 rounded-lg text-sm font-semibold
                                   text-indigo-600 dark:text-indigo-300
                                   bg-indigo-50 dark:bg-indigo-900/30
                                   hover:bg-indigo-100 dark:hover:bg-indigo-900/50">
                        補打卡
                    </button>`;
            }

            if (showLeaveButtons && !hasPendingApplication && !hasLeaveOrVacationRequest) {
                buttonsHtml += `
                    <button data-i18n="BTN_LEAVE" data-date="${record.displayDate}" data-reason="${record.reason}"
                            class="leave-btn px-3 rounded-lg text-sm font-semibold
                                   text-orange-700 dark:text-orange-200
                                   bg-orange-50 dark:bg-orange-900/30
                                   hover:bg-orange-100 dark:hover:bg-orange-900/50">
                        請假
                    </button>`;
            }

            // U-M6：審核中的日子顯示狀態標籤（灰/黃系），文案走 i18n（原本硬編中文「審核中」）。
            // 圖示改用 emoji：Font Awesome 全站未載入（U-H7），.fas 會是一塊空白。
            let statusBadge = '';
            if (isPendingRecord) {
                statusBadge = `
                    <span class="px-2 py-1 bg-yellow-100 dark:bg-yellow-900 text-yellow-800 dark:text-yellow-200 text-xs rounded-full font-medium"
                          data-i18n="STATUS_PENDING">
                        <span aria-hidden="true">⏳</span> ${(typeof t === 'function' ? t('STATUS_PENDING') : '') || '審核中'}
                    </span>`;
            }

            // U-M6：審核中不再用紅字（紅＝出事了＝再送一次），改用琥珀色＝進行中
            const reasonClass = isPendingRecord
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-red-600 dark:text-red-400';

            // ✅ XSS防護：使用 DOMPurify 淨化 HTML
            const safeHtml = `
                <div>
                    <p class="font-medium text-gray-800 dark:text-white">${record.displayDate}</p>
                    <p class="text-sm ${reasonClass}"
                       data-i18n-dynamic="true"
                       data-i18n-key="${displayReason}">
                   </p>
                </div>
                <div class="flex flex-wrap gap-2 items-center justify-end">
                    ${statusBadge}
                    ${buttonsHtml}
                </div>
            `;
            li.innerHTML = DOMPurify.sanitize(safeHtml);
            fragment.appendChild(li);
        });

        // 一次性插入所有 DOM 節點
        abnormalList.appendChild(fragment);
        // 渲染所有翻譯（而非逐個渲染）
        renderTranslations(abnormalList); // 來自 core.js

    } else {
        abnormalRecordsSection.style.display = 'block';
        recordsEmpty.style.display = 'block';
        abnormalList.replaceChildren();
    }
}
// #endregion


// CommonJS export（僅 Node.js/Jest，瀏覽器無影響）
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        checkAbnormal,
        enrichAbnormalRecordsWithApplicationStatus,
        renderAbnormalRecords,
        detectAbnormalLocal,
        isPendingAbnormalRecord,
        PENDING_REASON_CODES,
    };
}
