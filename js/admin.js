/**
Copyright (C) 2025 0J (Lin Jie / 0rigin1856)

This file is part of 0riginAttendance-System.

0riginAttendance-System is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 2 of the License, or
(at your option) any later version.

0riginAttendance-System is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with 0riginAttendance-System. If not, see <https://www.gnu.org/licenses/>.
Please credit "0J (Lin Jie / 0rigin1856)" when redistributing or modifying this project.
 */
// ===================================
// js/admin.js
// 依賴: state.js (adminMonthDataCache, DOM 元素), core.js, ui.js
// ===================================


// ===================================
// #region 0. 共用小工具（錯誤文案 / 假別代碼 / 原因輸入對話框）
// ===================================

/**
 * t() 的短版：找不到翻譯時退回 fallback 文字
 *
 * ⚠️ t(key) 在找不到翻譯時會回傳 key 本身（truthy），所以不能寫成
 *    `t(key) || fallback` —— 那會讓畫面直接顯示 'ADMIN_CONFIRM_RESIGN'
 *    這種大寫代碼。必須明確比對「回傳值 === key」才算沒翻到。
 */
const _tt = (key, fallback) => {
    if (typeof t !== 'function') return fallback;
    const v = t(key);
    return (v && v !== key) ? v : (fallback !== undefined ? fallback : key);
};

/**
 * U-M8：把後端錯誤翻成人話。
 * 絕不把 res.code（ERR_FIRESTORE_CALL_FAILED）、res.msg（後端英文原文）
 * 或 err.message / stack 直接顯示給管理員。
 *
 * @param {object|string|Error|null} err
 * @param {string} [fallbackKey] 找不到 code 翻譯時的通用文案 key
 * @returns {string}
 */
function _errText(err, fallbackKey) {
    // 錯誤碼帶參數（例：ERR_BREAK_OVERLAP 的 {a}、{b}）→ 代入後再顯示
    if (err && typeof err === 'object' && err.params && typeof err.code === 'string'
        && /^[A-Z][A-Z0-9_]{2,}$/.test(err.code) && typeof t === 'function') {
        const text = t(err.code, err.params);
        if (text && text !== err.code) return text;
    }
    if (typeof apiErrorText === 'function') return apiErrorText(err, fallbackKey);
    return _tt(fallbackKey || 'UNKNOWN_ERROR', '發生未知錯誤，請稍後重試');
}

// ---------------------------------------------------------------
// U-M4（管理端）：假別代碼 ↔ 顯示文字
//
// make-up.js 目前把「翻譯後的假別文字」當 <option value> 存進 Firestore，
// 越南文員工的病假存成 'Nghỉ ốm'、印尼文存成 'Izin Sakit'，統計因此把同一種
// 病假拆成好幾類。將來 make-up.js 改存固定代碼（sick/personal/...）後，
// 資料庫會同時存在「舊的各語言文字」與「新的固定代碼」兩種值。
//
// 管理端一律走這裡：
//   - normalizeLeaveKind(raw) → 代碼（新代碼直接認、舊文字用別名表反查）
//   - leaveKindLabel(raw)     → 顯示字（代碼翻成當前語言；認不出的舊值原樣顯示）
//   - leaveKindStatKey(raw)   → 統計分組 key（同一種假別不再被語言拆開）
// ---------------------------------------------------------------

/** 代碼 → i18n key（新制固定代碼） */
const LEAVE_KIND_I18N = {
    sick: 'LEAVE_SICK',
    personal: 'LEAVE_PERSONAL',
    other: 'LEAVE_OTHER',
    annual: 'VACATION_ANNUAL',
    special: 'VACATION_SPECIAL',
    compensatory: 'VACATION_COMPENSATORY',
    typhoon: 'VACATION_TYPHOON',
};

/**
 * 代碼 → 正規中文假別 + 所屬群組
 * ⚠️ 中文值必須與後端 _helpers.js 的 LEAVE_KINDS 白名單逐字相同，
 *    updateLeaveAsAdmin 只收白名單值，改錯字會讓儲存被擋。
 */
const LEAVE_KIND_ZH = {
    sick: '病假', personal: '事假', other: '其他',
    annual: '年假', special: '特休', compensatory: '補休', typhoon: '颱風假',
};
const LEAVE_KIND_GROUP = {
    sick: '請假', personal: '請假', other: '請假',
    annual: '休假', special: '休假', compensatory: '休假', typhoon: '休假',
};
/** 群組 → 該群組的假別代碼（下拉選單順序） */
const LEAVE_GROUP_KINDS = {
    '請假': ['sick', 'personal', 'other'],
    '休假': ['annual', 'special', 'compensatory', 'typhoon'],
};

/**
 * 舊資料相容：各語系翻譯後的假別文字 → 代碼
 * 來源為 i18n/{zh-TW,en-US,ja,vi,id}.json 的 LEAVE_* / VACATION_* 值，
 * 全部小寫後比對（避免大小寫差異漏接）。
 */
const LEAVE_KIND_ALIASES = (() => {
    const table = {
        sick: ['病假', 'sick leave', '病欠', 'Nghỉ ốm', 'Izin Sakit'],
        personal: ['事假', 'personal leave', '私用欠勤', 'Nghỉ việc riêng', 'Izin Pribadi'],
        other: ['其他', 'other', 'その他', 'Khác', 'Lainnya'],
        annual: ['年假', 'annual leave', '年次休暇', 'Nghỉ phép năm', 'Cuti Tahunan'],
        special: ['特休', 'special leave', '特別休暇', 'Nghỉ đặc biệt', 'Cuti Khusus'],
        compensatory: ['補休', 'comp', 'compensatory leave', '代休', 'Nghỉ bù', 'Cuti Kompensasi'],
        typhoon: ['颱風假', 'typhoon leave', '台風休暇', 'Nghỉ bão', 'Cuti Badai'],
    };
    const map = {};
    Object.keys(table).forEach((code) => {
        // NFC 正規化：越南文的組合字元有兩種等價寫法，不統一會比不到
        table[code].forEach((label) => { map[String(label).normalize('NFC').toLowerCase()] = code; });
    });
    return map;
})();

/**
 * 把資料庫裡的假別值正規化成固定代碼
 * @param {string} raw 可能是新代碼（'sick'）或舊的翻譯文字（'Nghỉ ốm'）
 * @returns {string|null} 代碼；完全認不出來時回 null（呼叫端原樣顯示）
 */
function normalizeLeaveKind(raw) {
    const v = String(raw == null ? '' : raw).normalize('NFC').trim();
    if (!v) return null;
    const lower = v.toLowerCase();
    if (LEAVE_KIND_I18N[lower]) return lower;      // 新制代碼
    return LEAVE_KIND_ALIASES[lower] || null;      // 舊制翻譯文字
}

/**
 * 假別 → 後端白名單接受的「正規中文值」（存檔用）
 * @param {string} raw
 * @returns {string|null} 認不出來時回 null（呼叫端保留原值送出）
 */
function leaveKindCanonicalZh(raw) {
    const code = normalizeLeaveKind(raw);
    return code ? LEAVE_KIND_ZH[code] : null;
}

/**
 * 假別顯示字：新代碼翻成當前語言，舊值/未知值原樣顯示
 * @param {string} raw
 * @returns {string}
 */
function leaveKindLabel(raw) {
    const code = normalizeLeaveKind(raw);
    if (!code) return String(raw == null ? '' : raw);
    return _tt(LEAVE_KIND_I18N[code], String(raw));
}

/**
 * 統計分組 key：認得出的假別用代碼（跨語言合併成同一類），
 * 認不出的用原字串（至少不會把資料吃掉）
 * @param {string} raw
 * @returns {string}
 */
function leaveKindStatKey(raw) {
    return normalizeLeaveKind(raw) || String(raw == null ? '' : raw).trim();
}

/**
 * 包一個「訊息已翻譯」的 Error，讓 catch 端知道可以安全顯示 err.message。
 * 沒有這個旗標就分不出「自己丟的翻譯字」與「fetch 丟的英文原生錯誤」。
 * @param {string} message 已翻譯的訊息
 * @returns {Error}
 */
function _translatedError(message) {
    const e = new Error(message);
    e.isTranslated = true;
    return e;
}

/**
 * U-L8：自製「輸入原因」對話框，取代 window.prompt
 *
 * 表單審核（handleReviewAction）與員工報表（handleEmployeeRequestAction）兩條
 * 退回路徑共用同一套，避免一邊有問原因、一邊沒有。
 *
 * @param {object} [opts]
 * @param {string} [opts.titleKey]        標題 i18n key
 * @param {string} [opts.titleFallback]   標題退路文字
 * @param {string} [opts.placeholderKey]  輸入框 placeholder i18n key
 * @param {string} [opts.detail]          附帶說明（顯示哪一筆），純文字
 * @returns {Promise<string|null>} 使用者輸入的原因（可空字串）；取消回 null
 */
function showReasonDialog(opts = {}) {
    return new Promise((resolve) => {
        const modalId = 'admin-reason-dialog';
        const existing = document.getElementById(modalId);
        if (existing) existing.remove();

        const modal = document.createElement('div');
        modal.id = modalId;
        modal.className = 'fixed inset-0 z-[1300] flex items-center justify-center bg-black/50 p-4';
        modal.innerHTML = DOMPurify.sanitize(`
            <div class="bg-white dark:bg-gray-800 rounded-xl p-5 w-full max-w-md shadow-2xl max-h-[calc(100dvh-2rem)] overflow-y-auto">
                <h3 id="admin-reason-title" class="text-lg font-bold text-gray-900 dark:text-white mb-2">
                    ${escapeHtml(_tt(opts.titleKey || 'ENTER_REJECTION_REASON', opts.titleFallback || '請輸入退回原因'))}
                </h3>
                ${opts.detail ? `<p class="text-sm text-gray-600 dark:text-gray-300 mb-3 whitespace-pre-line">${escapeHtml(opts.detail)}</p>` : ''}
                <textarea id="admin-reason-input" rows="3" aria-labelledby="admin-reason-title"
                    placeholder="${escapeHtml(_tt(opts.placeholderKey || 'REJECTION_REASON_PLACEHOLDER', '員工會看到這段文字，可留空'))}"
                    class="w-full p-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white"></textarea>
                <div class="mt-4 flex gap-2">
                    <button id="admin-reason-ok" type="button"
                        class="flex-1 py-2 px-4 rounded-lg font-bold bg-indigo-600 hover:bg-indigo-700 text-white transition">
                        ${escapeHtml(_tt('BTN_CONFIRM', '確認'))}
                    </button>
                    <button id="admin-reason-cancel" type="button"
                        class="px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition">
                        ${escapeHtml(_tt('BTN_CANCEL', '取消'))}
                    </button>
                </div>
            </div>
        `);
        document.body.appendChild(modal);

        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        // Esc → 視為取消。先於 attachModalA11y 註冊：後者的 Esc handler 會直接
        // 移除 modal，先掛才保證這裡一定收得到、Promise 不會懸著。
        modal.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' || e.key === 'Esc') finish(null);
        });

        const removeModal = () => { modal.remove(); };
        const close = (typeof attachModalA11y === 'function')
            ? attachModalA11y(modal, removeModal, {
                initialFocus: '#admin-reason-input',
                labelledBy: 'admin-reason-title',
            })
            : removeModal;

        // 點背景 / 取消 → 視為取消（resolve(null)）
        modal.addEventListener('click', (e) => {
            if (e.target === modal) { finish(null); close(); }
        });
        document.getElementById('admin-reason-cancel').addEventListener('click', () => {
            finish(null); close();
        });
        document.getElementById('admin-reason-ok').addEventListener('click', () => {
            const val = document.getElementById('admin-reason-input')?.value || '';
            finish(String(val).trim());
            close();
        });
    });
}

// #endregion
// ===================================

// ===================================
// #region 1. 管理員日曆與紀錄渲染
// ===================================

/**
 * 渲染指定員工的日曆 (管理員專用)
 * 修正: 使用 state.js 中宣告的 DOM 變數
 * @param {string} userId - 要查詢的員工 userId
 * @param {Date} date - 要查詢的月份日期物件
 */
async function renderAdminCalendar(userId, date) {
    // 🚀 性能監測：開始記錄
    const renderStartTime = performance.now();
    const monthStr = String(date.getMonth() + 1).padStart(2, "0");
    debugLog(`%c[Calendar Load] 開始載入員工月曆`, 'color: #0066cc; font-weight: bold;', {
        userId,
        month: `${date.getFullYear()}-${monthStr}`
    });

    // 1. 取得全域 DOM 元素 (建議加上防呆檢查)
    const monthTitle = adminCurrentMonthDisplay;
    const calendarGrid = adminCalendarGrid;

    if (!monthTitle || !calendarGrid) {
        console.error("DOM Elements (adminCurrentMonthDisplay or adminCalendarGrid) not found.");
        return;
    }

    // 2. 準備日期與參數
    const year = date.getFullYear();
    const month = date.getMonth();
    const today = new Date();

    // 統一格式：YYYY-MM (API用)；快取 key 一律走 adminMonthCacheKey
    const apiMonthParam = `${year}-${monthStr}`;
    const cacheKey = adminMonthCacheKey(userId, apiMonthParam);

    // 定義一個內部函式來執行 UI 更新 (避免重複程式碼)
    //
    // 錯誤處理放這裡而不是呼叫端：快取命中（情境 A）與 API 回應（情境 B）都經過這個
    // 函式，但情境 A 完全在 try/catch 之外——渲染一丟例外就是「無提示的空白月曆」。
    // 包在唯一匯流點，兩條路徑一次覆蓋。
    const updateCalendarUI = (records) => {
        const uiStartTime = performance.now();

      try {
        // 清空並渲染日曆 (renderCalendarWithData 來自 ui.js)
        // ✅ XSS防護：使用 replaceChildren() 替代 innerHTML
        console.time('  ├─ replaceChildren');
        calendarGrid.replaceChildren();
        console.timeEnd('  ├─ replaceChildren');

        console.time('  ├─ renderCalendarWithData');
        renderCalendarWithData(year, month, today, records, calendarGrid, monthTitle, true);
        console.timeEnd('  ├─ renderCalendarWithData');

        // 加入星期標籤 (必須在格子生成後執行)
        console.time('  ├─ addWeekdayLabels');
        _addWeekdayLabelsToAdminCalendar(year, month);
        console.timeEnd('  ├─ addWeekdayLabels');

        // E4 / E17：管理員月曆的補強（有紀錄的未來日可點、曠職日上色）
        _adminDecorateCalendar(calendarGrid, userId);

        // 月曆顏色圖例（共用 ui.js 的 renderCalendarLegend；該函式不存在就略過）
        if (typeof renderCalendarLegend === 'function') {
            const legendEl = document.getElementById('admin-calendar-legend');
            if (legendEl) renderCalendarLegend(legendEl);
        }
      } catch (err) {
        console.error('渲染員工月曆失敗：', err);
        // 這份快取渲染會炸，留著只會讓「重試」永遠踩同一顆地雷 → 丟掉，重試才會重抓
        delete adminMonthDataCache[cacheKey];
        showNotification(_errText(err, 'MSG_SYSTEM_ERROR'), 'error');
        if (typeof renderCalendarLoadError === 'function') {
            renderCalendarLoadError(
                calendarGrid,
                () => renderAdminCalendar(userId, date),
                err && err.message ? err.message : ''
            );
        }
        return;
      }

        const uiEndTime = performance.now();
        debugLog(`  └─ UI更新完成: ${(uiEndTime - uiStartTime).toFixed(2)}ms`);
    };

    // 3. 取資料：快取命中直接畫；沒有就抓（E16：與 KPI / 表格 / 統計共用同一個請求）
    if (!adminMonthDataCache[cacheKey]) {
        // ✅ XSS防護：使用 DOMPurify 淨化 HTML
        calendarGrid.innerHTML = DOMPurify.sanitize('<div data-i18n="LOADING" class="col-span-full text-center text-gray-500 py-4">正在載入...</div>');
        if (typeof renderTranslations === 'function') renderTranslations(calendarGrid);
    }
    let records;
    try {
        records = await _adminFetchMonthData(userId, apiMonthParam);
    } catch (err) {
        // E1：取不到資料就明說，不可畫成「整月沒出勤」
        console.error('renderAdminCalendar 取資料失敗：', err);
        showNotification(_adminMonthErrText(err), 'error');
        // U-M9：失敗要留一條路回來，不能停在「正在載入…」
        if (typeof renderCalendarLoadError === 'function') {
            renderCalendarLoadError(calendarGrid, () => renderAdminCalendar(userId, date), (err && err.code) || '');
        }
        return;
    }
    updateCalendarUI(records);
    debugLog(`[Calendar Load] 完成 - 耗時 ${(performance.now() - renderStartTime).toFixed(2)}ms`);
    recordAdminMonthNavigation(date);
    // 預加載相鄰月份已停用（2026-04-27）：每次切月份多燒 3-5x reads，改為 lazy load。
}

/**
 * 「沒有任何紀錄」的這一天，該員工是不是本來應該上班（＝曠職 / 未打卡）。
 * 只有在職期間的平日才算；週末、國定假日不算，補班日照算。
 * 月曆上色（E17）與請假統計的「未打卡」（B9）共用，兩邊才會一致。
 */
function _adminIsExpectedWorkday(userId, key) {
    const employment = _adminEmploymentRangeKeys((allEmployeeList || []).find((e) => e && e.userId === userId));
    if (employment.joinKey && key < employment.joinKey) return false;
    if (employment.resignKey && key > employment.resignKey) return false;
    if (typeof window.getDayKind === 'function') return window.getDayKind(key).kind === 'workday';
    const [yy, mm, dd] = key.split('-').map(Number);
    const dow = new Date(yy, mm - 1, dd).getDay();
    return dow !== 0 && dow !== 6;
}

/**
 * 管理員月曆畫完後的補強（格子由 ui.js renderCalendarWithData 產生，這裡只加工）：
 *   - E4：未來日只要有紀錄（例：待審的請假單）就可以點開，否則管理員看不到也改不了
 *   - E17：過去、在職、應上班卻完全沒紀錄的平日 → 上「缺卡」色，和請假統計的「未打卡」一致
 */
function _adminDecorateCalendar(grid, userId) {
    if (!grid) return;
    const todayKey = _adminLocalDateKey(new Date());
    grid.querySelectorAll('.day-cell[data-date]').forEach((cell) => {
        const key = cell.dataset.date;
        let hasRecord = false;
        try { hasRecord = JSON.parse(cell.dataset.records || '[]').length > 0; } catch (_) { /* ignore */ }
        if (key > todayKey) {
            if (!hasRecord) return;
            cell.style.pointerEvents = '';
            cell.style.cursor = 'pointer';
            cell.classList.add('admin-future-clickable');
            cell.removeAttribute('aria-disabled');
            cell.setAttribute('role', 'button');
            cell.setAttribute('tabindex', '0');
            let reason = '';
            try { reason = (JSON.parse(cell.dataset.records)[0] || {}).reason || ''; } catch (_) { /* ignore */ }
            cell.setAttribute('aria-label', [key, reason ? _tt(reason, '') : ''].filter(Boolean).join(' '));
        } else if (key < todayKey && !hasRecord && cell.classList.contains('normal-day')
            && _adminIsExpectedWorkday(userId, key)) {
            cell.classList.remove('normal-day');
            cell.classList.add('abnormal-day');
            cell.setAttribute('aria-label',
                [cell.getAttribute('aria-label') || key, _tt('STATUS_BOTH_MISSING', '')].filter(Boolean).join(' '));
        }
    });
    // 未來日的點擊：ui.js 的月曆點擊處理會略過管理員月曆的未來日，這裡自己接（只綁一次）
    if (grid.dataset.adminFutureBound === '1') return;
    grid.dataset.adminFutureBound = '1';
    const open = (e) => {
        const cell = e.target.closest && e.target.closest('.day-cell.admin-future-clickable');
        if (!cell || !adminSelectedUserId) return;
        if (e.type === 'keydown') {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
        }
        renderAdminDailyRecords(cell.dataset.date, adminSelectedUserId);
    };
    grid.addEventListener('click', open);
    grid.addEventListener('keydown', open);
}

function formatAdminMonthKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * 統一的 admin 月曆快取 key。
 * 曾因兩種格式並存（`${userId}-${YYYY-MM}` vs `${YYYY-MM}-${userId}`）導致
 * mutation 後刪錯 key：月曆顯示舊資料、同月資料被 getCalendarSummary 重抓兩次。
 * 所有 adminMonthDataCache 的讀寫/失效都必須走這個 helper。
 */
function adminMonthCacheKey(userId, monthKey) {
    return `${monthKey}-${userId}`;
}

/**
 * mutation 後的統一快取失效入口：月曆聚合、月詳情、admin 月曆快取、enriched 薪資快取。
 * 漏掉任何一個都會讓管理員看到舊資料（月曆卡舊紀錄／薪資 Excel 匯出修正前數字）。
 * @param {string} [userId] 只清該員工的 enriched 快取；不傳 = 清全部員工
 */
function _invalidateAdminCaches(userId) {
    if (typeof cacheManager !== 'undefined') {
        cacheManager.invalidate('month');
        cacheManager.invalidate('monthDetail');
    }
    if (typeof adminMonthDataCache !== 'undefined') {
        Object.keys(adminMonthDataCache).forEach((k) => delete adminMonthDataCache[k]);
    }
    if (typeof adminMonthCacheOrder !== 'undefined') {
        adminMonthCacheOrder.length = 0;
    }
    // 進行中的請求拿到的可能是異動前的資料：不讓它寫回快取，之後的讀取重新發請求
    _adminMonthFetchGen += 1;
    Object.keys(_adminMonthFetchPromises).forEach((k) => delete _adminMonthFetchPromises[k]);
    if (typeof invalidateEnrichedMonthCache === 'function') {
        invalidateEnrichedMonthCache(userId);
    }
}

function cacheAdminMonthData(monthkey, data) {
    const existingIndex = adminMonthCacheOrder.indexOf(monthkey);
    if (existingIndex !== -1) {
        adminMonthCacheOrder.splice(existingIndex, 1);
    }
    adminMonthCacheOrder.push(monthkey);
    adminMonthDataCache[monthkey] = data;
    while (adminMonthCacheOrder.length > MAX_ADMIN_MONTH_CACHE_ENTRIES) {
        const oldestKey = adminMonthCacheOrder.shift();
        delete adminMonthDataCache[oldestKey];
    }
}

// 進行中的月資料請求（key = adminMonthCacheKey）：同一員工同一月只發一次
const _adminMonthFetchPromises = {};
let _adminMonthFetchGen = 0;   // 快取被清時 +1；清之前發出的請求回來後不可再寫進快取

/**
 * 管理員端取「某員工某月」dailyStatus 的唯一入口（E1 / E16）。
 *   - 快取命中直接回；同月份進行中的請求共用同一個 promise（選員工時月曆 / KPI / 表格只打一次）
 *   - **失敗一律丟錯，不回空陣列、不寫快取**：空陣列會被當成「整月沒出勤」，
 *     薪資匯出曾因此產出零出勤的薪資表還顯示成功
 * @param {string} userId
 * @param {string} monthKey 'YYYY-MM'
 * @returns {Promise<Array>} dailyStatus
 * @throws {Error} err.code = 後端錯誤碼；err.message = 已翻譯的原因
 */
function _adminFetchMonthData(userId, monthKey) {
    const key = adminMonthCacheKey(userId, monthKey);
    if (adminMonthDataCache[key]) return Promise.resolve(adminMonthDataCache[key]);
    if (_adminMonthFetchPromises[key]) return _adminMonthFetchPromises[key];
    const gen = _adminMonthFetchGen;
    const p = (async () => {
        let res;
        try {
            res = await callApifetch({ action: 'getCalendarSummary', month: monthKey, userId });
        } catch (e) {
            res = { ok: false, code: (e && e.code) || 'ERR_FIRESTORE_CALL_FAILED' };
        }
        if (!res || !res.ok || !res.records) {
            const err = new Error(_errText(res || {}, 'ERROR_FETCH_RECORDS'));
            err.code = (res && res.code) || '';
            err.isAdminMonthFetch = true;
            throw err;
        }
        const records = res.records.dailyStatus || [];
        if (gen === _adminMonthFetchGen) cacheAdminMonthData(key, records);
        return records;
    })();
    _adminMonthFetchPromises[key] = p;
    const done = () => { if (_adminMonthFetchPromises[key] === p) delete _adminMonthFetchPromises[key]; };
    p.then(done, done);
    return p;
}

/** 月資料取不到時要顯示的文字（_adminFetchMonthData 的錯誤已翻譯；其他例外走通用文案） */
function _adminMonthErrText(err) {
    return (err && err.isAdminMonthFetch && err.message) ? err.message : _errText(err, 'ERROR_FETCH_RECORDS');
}

/** 取不到月資料時的佔位段落（卡片內用）；回傳 HTML 字串 */
function _adminMonthErrHtml(err) {
    return `<p class="dashboard-placeholder text-red-700 dark:text-red-300" role="alert">`
        + `<i class="fas fa-exclamation-triangle mr-1"></i>${escapeHtml(_adminMonthErrText(err))}</p>`;
}

function recordAdminMonthNavigation(date) {
    const monthKey = formatAdminMonthKey(date);
    if (adminMonthNavigationHistory[adminMonthNavigationHistory.length - 1] !== monthKey) {
        adminMonthNavigationHistory.push(monthKey);
    }
    if (adminMonthNavigationHistory.length > 6) {
        adminMonthNavigationHistory.shift();
    }
}

function parseAdminMonthKey(monthKey) {
    const [year, month] = monthKey.split('-').map(Number);
    return new Date(year, month - 1, 1);
}

function getPredictedAdminMonthKeys(currentDate) {
    if (adminMonthNavigationHistory.length < 2) return [];

    const last = parseAdminMonthKey(adminMonthNavigationHistory[adminMonthNavigationHistory.length - 1]);
    const prev = parseAdminMonthKey(adminMonthNavigationHistory[adminMonthNavigationHistory.length - 2]);
    const direction = (last.getFullYear() - prev.getFullYear()) * 12 + (last.getMonth() - prev.getMonth());

    if (Math.abs(direction) !== 1) return [];

    const next1 = new Date(currentDate.getFullYear(), currentDate.getMonth() + direction, 1);
    const next2 = new Date(currentDate.getFullYear(), currentDate.getMonth() + direction * 2, 1);
    const nextKeys = [formatAdminMonthKey(next1)];

    if (adminMonthNavigationHistory.length >= 3) {
        const prev2 = parseAdminMonthKey(adminMonthNavigationHistory[adminMonthNavigationHistory.length - 3]);
        const direction2 = (prev.getFullYear() - prev2.getFullYear()) * 12 + (prev.getMonth() - prev2.getMonth());
        if (direction2 === direction) {
            nextKeys.push(formatAdminMonthKey(next2));
        }
    }
    return nextKeys;
}

async function preloadAdjacentAdminMonths(currentDate, userId) {
    try {
        const prevMonth = new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1);
        const nextMonth = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1);
        const prevKey = formatAdminMonthKey(prevMonth);
        const nextKey = formatAdminMonthKey(nextMonth);
        const predictedKeys = getPredictedAdminMonthKeys(currentDate);
        const uniqueKeys = [prevKey, nextKey, ...predictedKeys].filter((key, idx, arr) => key && arr.indexOf(key) === idx);

        uniqueKeys.forEach((key, index) => {
            if (adminMonthDataCache[key]) return;
            const delay = PRELOAD_BASE_DELAY + index * PRELOAD_INCREMENT_DELAY;
            setTimeout(async () => {
                try {
                    const res = await callApifetch({
                        action: 'getCalendarSummary',
                        month: key,
                        userId: userId
                    });
                    if (res.ok) {
                        cacheAdminMonthData(key, res.records.dailyStatus || []);
                        debugLog(`✅ Admin 預加載 ${key} 成功`);
                    }
                } catch (err) {
                    console.warn(`⚠️ Admin 預加載 ${key} 失敗:`, err.message);
                }
            }, delay);
        });
    } catch (err) {
        console.warn("⚠️ Admin 預加載相鄰月份出錯:", err.message);
    }
}



/**
 * 渲染管理員視圖中，某一天點擊後的打卡紀錄
 * @param {string} dateKey - 點擊的日期 (YYYY-MM-DD)
 * @param {string} userId - 管理員選定的員工 ID
 */
async function renderAdminDailyRecords(dateKey, userId) {
    // B4：記住這張卡現在是「誰的哪一天」。換員工 / 換月份會清掉；異動後依此重畫。
    const shown = { dateKey, userId };
    _adminDailyShown = shown;
    // B4：標題寫出員工姓名，避免看著上一位員工的卡片去改資料
    adminDailyRecordsTitle.textContent = t('ADMIN_DAILY_RECORDS_TITLE', { name: _adminEmployeeName(userId), dateKey });
    if (typeof renderDayKindBadge === 'function') {
        renderDayKindBadge(adminDailyRecordsTitle, dateKey);
    }

    adminDailyRecordsList.replaceChildren();
    // 上一天的摘要與「代補卡」按鈕先拿掉，載入期間不留舊內容
    adminDailyRecordsList.parentNode
        .querySelectorAll('.daily-summary, .makeup-as-admin-btn').forEach((el) => el.remove());
    adminDailyRecordsEmpty.style.display = 'none';
    adminDailyRecordsCard.style.display = 'block';
    adminRecordsLoading.style.display = 'block';

    // U-M2：dateKey 是 'YYYY-MM-DD'，直接切字串；new Date(dateKey) 以 UTC 解析，
    // 在負時區會落到前一天而拿到錯的月份鍵。
    const monthKey = String(dateKey).slice(0, 7);

    try {
        // 2026-04-27 合併：loadMonthDetailData 內部統一從 adminMonthDataCache /
        // 'month' cache 取，cache miss 時 fallback 呼叫 getCalendarSummary。
        // 不再走獨立的 getAttendanceDetails 路徑（同一份資料的重複 API）。
        // 併發載入休息時段：摘要區要顯示計薪工時（扣掉午休/晚休），
        // 與 details 一起取才不會多一次往返延遲。
        const [details, breakTimes] = await Promise.all([
            _adminFetchMonthData(userId, monthKey),
            (typeof loadBreakTimes === 'function') ? loadBreakTimes() : Promise.resolve([]),
        ]);
        if (_adminDailyShown !== shown) return;   // 等待期間已換日期 / 員工：丟掉這次結果
        adminRecordsLoading.style.display = 'none';
        renderRecords(details || [], breakTimes || []);
    } catch (err) {
        adminRecordsLoading.style.display = 'none';
        console.error(err);
        if (_adminDailyShown !== shown) return;
        // E1：取不到資料要說，不可顯示成「該日沒有打卡紀錄」
        const li = document.createElement('li');
        li.className = 'p-3 rounded-lg text-sm text-red-700 dark:text-red-300';
        li.setAttribute('role', 'alert');
        li.textContent = _adminMonthErrText(err);
        adminDailyRecordsList.replaceChildren(li);
    }

    // 內部函式：渲染日紀錄列表
    function renderRecords(records, breakTimes) {
        const dailyRecords = records.filter(record => record.date === dateKey);
        debugLog(dailyRecords);
        // 清空現有列表
        adminDailyRecordsList.replaceChildren();

        // 移除舊的 externalInfo（假設 className 為 'daily-summary' 以便識別）
        const existingSummaries = adminDailyRecordsList.parentNode.querySelectorAll('.daily-summary');
        existingSummaries.forEach(summary => summary.remove());

        if (dailyRecords.length > 0) {
            adminDailyRecordsEmpty.style.display = 'none';

            // 假設 dailyRecords 通常只有一個（單一日期），但以 forEach 處理可能多個
            dailyRecords.forEach(dailyRecord => {
                // 安全檢查：確保 record 存在且為數組
                if (!dailyRecord.record || !Array.isArray(dailyRecord.record)) {
                    console.warn('記錄數據結構異常:', dailyRecord);
                    return;
                }

                // 為每個打卡記錄創建獨立卡片
                dailyRecord.record.forEach(r => {
                    const li = document.createElement('li');
                    li.className = 'p-3 rounded-lg';

                    // 根據 type 設定不同顏色
                    // E7：深色底改用 950（原本 700 上的灰字 / 按鈕對比只有 1.9～3.4）
                    if (r.type === '上班') {
                        li.classList.add('bg-blue-50', 'dark:bg-blue-950'); // 上班顏色（藍色系）
                    } else if (r.type === '下班') {
                        li.classList.add('bg-green-50', 'dark:bg-green-950'); // 下班顏色（綠色系）
                    } else {
                        li.classList.add('bg-gray-50', 'dark:bg-gray-700'); // 其他類型（灰色系）
                    }

                    // 類型走翻譯（請假 / 休假紀錄原本一律被顯示成「下班」）
                    const typeLabel = _adminRecordTypeLabel(r.type);

                    // 系統虛擬卡（dailyVirtualPunch 寫入）對使用者顯示時翻譯；
                    // 請假紀錄的 location 欄存的是假別 → 翻成目前語言
                    const locationDisplay = r.location === '系統虛擬卡'
                        ? _tt('LOCATION_VIRTUAL_PUNCH', r.location)
                        : (r.adjustmentType === '系統請假記錄' ? leaveKindLabel(r.location) : r.location);

                    // 2026-05-15：admin CRUD — 編輯按鈕對所有 record 顯示，
                    //   「刪除」按鈕除請假記錄外都顯示（與後端 deleteAttendance 白名單一致）
                    let actionBtnsHtml = '';
                    if (r.id) {
                        const safeId = String(r.id).replace(/[^a-zA-Z0-9_-]/g, '');
                        const safeType = escapeHtml(r.type);
                        const safeNote = escapeHtml(r.note);
                        const safeAudit = escapeHtml(r.audit);
                        const safeLocation = escapeHtml(r.location);
                        const adjType = r.adjustmentType || '';
                        // 2026-08-04c：一般打卡改為可刪（員工按錯上/下班需要 admin 修正）
                        //   請假記錄仍不可刪 — 改假別走「編輯」的假別下拉
                        const canDelete = adjType !== '系統請假記錄';

                        const deleteBtnHtml = canDelete ? `
                                <button type="button"
                                        class="admin-delete-record-btn min-h-11 px-3 py-1 text-xs font-medium
                                               text-rose-700 dark:text-rose-200 bg-rose-50 dark:bg-rose-900/30
                                               hover:bg-rose-100 dark:hover:bg-rose-900/50
                                               border border-rose-300 dark:border-rose-700 rounded transition"
                                        data-doc-id="${safeId}"
                                        data-adjustment-type="${escapeHtml(adjType)}"
                                        data-record-time="${escapeHtml(r.time || '')}"
                                        data-record-type="${safeType}"
                                        data-record-date="${escapeHtml(dateKey)}"
                                        data-user-id="${escapeHtml(userId)}">
                                    <i class="fas fa-trash-alt mr-1"></i><span data-i18n="BTN_DELETE">${escapeHtml(_tt('BTN_DELETE', '刪除'))}</span>
                                </button>` : '';

                        actionBtnsHtml = `
                            <div class="mt-2 flex gap-2">
                                <button type="button"
                                        class="admin-edit-record-btn min-h-11 px-3 py-1 text-xs font-medium
                                               text-indigo-700 dark:text-indigo-200 bg-indigo-50 dark:bg-indigo-900/30
                                               hover:bg-indigo-100 dark:hover:bg-indigo-900/50
                                               border border-indigo-300 dark:border-indigo-700 rounded transition"
                                        data-doc-id="${safeId}"
                                        data-record-type="${safeType}"
                                        data-record-time="${escapeHtml(r.time || '')}"
                                        data-record-date="${escapeHtml(dateKey)}"
                                        data-record-note="${safeNote}"
                                        data-record-audit="${safeAudit}"
                                        data-record-location="${safeLocation}"
                                        data-record-adjtype="${escapeHtml(adjType)}"
                                        data-user-id="${escapeHtml(userId)}">
                                    <i class="fas fa-pen mr-1"></i><span data-i18n="BTN_EDIT">${escapeHtml(_tt('BTN_EDIT', '編輯'))}</span>
                                </button>
                                ${deleteBtnHtml}
                            </div>`;
                    } else {
                        actionBtnsHtml = `
                            <p class="mt-2 text-xs text-amber-600 dark:text-amber-400">
                                <i class="fas fa-exclamation-triangle mr-1"></i>
                                <span data-i18n="ADMIN_LEGACY_NO_DOC_ID">${escapeHtml(_tt('ADMIN_LEGACY_NO_DOC_ID', '舊版聚合資料無 doc id，請刷新本月後再操作'))}</span>
                            </p>`;
                    }

                    // 2026-05-15：來源類型 badge（虛擬卡 / 員工補卡 / Admin 代補 / 請假 / 正常）
                    // E11：請假 / 休假單的類型本身就寫「請假」，再掛「請假」徽章會變成「請假請假」→ 不掛
                    const isLeaveRec = r.adjustmentType === '系統請假記錄';
                    const sourceBadge = (!isLeaveRec && typeof recordSourceBadgeHtml === 'function')
                        ? recordSourceBadgeHtml(r) : '';
                    // E11：審核中 / 已退回要看得出來（已退回的不計工時、不算請假）
                    const auditBadge = r.audit === 'x'
                        ? `<span data-i18n="STATUS_REJECTED" class="px-2 py-0.5 ml-2 text-xs font-medium rounded-full bg-red-100 dark:bg-red-900 text-red-700 dark:text-red-100">${escapeHtml(_tt('STATUS_REJECTED', '已退回'))}</span>`
                        : (r.audit === '?'
                            ? `<span data-i18n="STATUS_PENDING" class="px-2 py-0.5 ml-2 text-xs font-medium rounded-full bg-yellow-100 dark:bg-yellow-900 text-yellow-800 dark:text-yellow-100">${escapeHtml(_tt('STATUS_PENDING', '待審核'))}</span>`
                            : '');

                    // 產生單一打卡記錄的 HTML
                    // ✅ XSS防護：使用 DOMPurify 淨化 HTML
                    const recordHtml = `
                        <p class="font-medium text-gray-800 dark:text-white">${escapeHtml(r.time || '')} - ${escapeHtml(typeLabel)}${sourceBadge}${auditBadge}</p>
                        <p class="text-sm text-gray-600 dark:text-gray-200"><span data-i18n="LABEL_LOCATION">${escapeHtml(_tt('LABEL_LOCATION', '地點'))}</span>：${escapeHtml(locationDisplay)}</p>
                        <p class="text-sm text-gray-600 dark:text-gray-200"><span data-i18n="RECORD_NOTE_PREFIX">備註：</span>${escapeHtml(r.note)}</p>
                        ${actionBtnsHtml}
                    `;
                    li.innerHTML = DOMPurify.sanitize(recordHtml);

                    adminDailyRecordsList.appendChild(li);
                    renderTranslations(li);  // 渲染翻譯
                });

                // 在卡片列表外部顯示系統判斷與時數
                const externalInfo = document.createElement('div');
                // E7：深色底 700 + 字 200（原本 600 底配 400 字，對比 3.4）
                externalInfo.className = 'daily-summary mt-4 p-3 bg-gray-100 dark:bg-gray-700 rounded-lg';

                // 薪資顯示已移除（待重新設計），此處只顯示工時
                const hoursUnit = (typeof t === 'function' && t('UNIT_HOURS')) || '小時';
                let hoursHtml = '';
                if (dailyRecord.hours > 0) {
                    hoursHtml = `
                        <p class="text-sm text-gray-600 dark:text-gray-200">
                            <span data-i18n="RECORD_HOURS_PREFIX">當日工作時數：</span>
                            ${dailyRecord.hours} ${hoursUnit}
                        </p>
                    `;
                }

                // 計薪採用的推估班表時間（上班進位、下班四捨五入到 30 分刻度，
                // 見 labor-hours.js estimateShiftStart/End）。上面「當日工作時數」是
                // 依實際打卡算的，兩者會有落差 —— 管理員核薪時要看得到差在哪。
                let payrollHtml = '';
                if (typeof window.estimateShiftStart === 'function'
                    && typeof window.estimateShiftEnd === 'function'
                    && typeof window.pairShiftRanges === 'function') {
                    // 用 labor-hours 的配對（而非 admin 的 _pairShifts）：兩者對誤觸
                    // 打卡序列的處理不同，用計算那一套才能保證顯示與工時一致。
                    const shifts = window.pairShiftRanges(dailyRecord.record || []);
                    if (shifts.length) {
                        const spans = shifts
                            .map((s) => `${window.estimateShiftStart(s.inTime)} ~ ${window.estimateShiftEnd(s.outTime)}`)
                            .join('、');
                        const calc = (typeof window.calcWorkHoursFromShifts === 'function')
                            ? window.calcWorkHoursFromShifts(dailyRecord.record || [], breakTimes || [])
                            : null;
                        const netTxt = calc ? `　${calc.net} ${hoursUnit}` : '';
                        payrollHtml = `
                            <p class="text-sm font-medium text-indigo-700 dark:text-indigo-200">
                                <span data-i18n="RECORD_PAYROLL_TIME_PREFIX">計薪時間（推估）：</span>
                                ${spans}${netTxt}
                            </p>
                        `;
                    }
                }

                // ✅ XSS防護：使用 DOMPurify 淨化 HTML
                const externalInfoHtml = `
                        <p class="text-sm text-gray-600 dark:text-gray-200">
                            <span data-i18n="RECORD_REASON_PREFIX">系統判斷：</span>
                            ${t(dailyRecord.reason)}
                        </p>
                        ${hoursHtml}
                        ${payrollHtml}
                `;
                externalInfo.innerHTML = DOMPurify.sanitize(externalInfoHtml);
                // append 到 adminDailyRecordsList 後面
                adminDailyRecordsList.parentNode.appendChild(externalInfo);
                renderTranslations(externalInfo);  // 渲染翻譯
            });
        } else {
            adminDailyRecordsEmpty.style.display = 'block';
        }

        // 2026-05-14：admin 月曆點某天 → 詳情卡末尾加「+ 代員工補卡」按鈕
        // 用獨立 class 'adjust-btn-as-admin'，由 admin.js 自己 handler 處理
        // （make-up.js document handler 會 skip 這個 class）
        _appendAdminMakeupButton(adminDailyRecordsList.parentNode, dateKey, userId);

        adminRecordsLoading.style.display = 'none';
    }
}

/**
 * admin 詳情卡尾巴 append「+ 代員工補卡」按鈕
 * 不允許未來日；reason 給 STATUS_BOTH_MISSING 開全日補卡 UI
 */
function _appendAdminMakeupButton(container, dateKey, targetUserId) {
    if (!container || !dateKey || !targetUserId) return;
    const old = container.querySelector('.makeup-as-admin-btn');
    if (old) old.remove();

    try {
        const [y, m, d] = dateKey.split('-').map(Number);
        const cellDate = new Date(y, m - 1, d);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        if (cellDate > today) return;
    } catch (_) { /* ignore */ }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
        'makeup-as-admin-btn adjust-btn-as-admin mt-3 w-full px-4 py-2 ' +
        'text-sm font-medium text-amber-700 dark:text-amber-200 ' +
        'bg-amber-50 dark:bg-amber-900/30 hover:bg-amber-100 dark:hover:bg-amber-900/50 ' +
        'border border-amber-300 dark:border-amber-700 rounded-lg transition';
    btn.dataset.date = dateKey;
    btn.dataset.targetUserId = targetUserId;
    btn.dataset.reason = 'STATUS_BOTH_MISSING';
    btn.setAttribute('data-i18n', 'BTN_MAKEUP_AS_ADMIN');
    btn.textContent = _tt('BTN_MAKEUP_AS_ADMIN', '+ 代員工補卡');
    container.appendChild(btn);
}

/** 目前「當日打卡紀錄」卡片顯示的是誰的哪一天：{ dateKey, userId }；沒顯示時為 null */
let _adminDailyShown = null;

/** 員工姓名（找不到時退回 userId 前 8 碼），給標題 / 確認框 / 彈窗用 */
function _adminEmployeeName(userId) {
    const emp = (allEmployeeList || []).find((e) => e && e.userId === userId);
    return (emp && emp.name) || String(userId || '').slice(0, 8);
}

/**
 * B4：換員工 / 換月份時把「當日打卡紀錄」卡片清空並藏起來，
 * 否則卡片還是上一位員工的，按「編輯 / 刪除」會改到別人的紀錄。
 */
function _resetAdminDailyRecords() {
    _adminDailyShown = null;
    if (typeof adminDailyRecordsCard === 'undefined' || !adminDailyRecordsCard) return;
    adminDailyRecordsCard.style.display = 'none';
    adminDailyRecordsList.replaceChildren();
    adminDailyRecordsList.parentNode
        .querySelectorAll('.daily-summary, .makeup-as-admin-btn').forEach((el) => el.remove());
    ['admin-edit-record-modal', 'admin-makeup-modal'].forEach((id) => {
        const m = document.getElementById(id);
        if (m) m.remove();
    });
}

/**
 * 一次性綁定：監聽 admin 詳情卡內的「刪除虛擬卡」與「代員工補卡」按鈕
 * 用 document 事件委派，不依賴元素是否存在於 DOM。
 */
function _initAdminAttendanceActions() {
    if (window._adminAttendanceActionsBound) return;
    window._adminAttendanceActionsBound = true;

    document.addEventListener('click', async (e) => {
        // 2026-05-15：admin 通用刪除（任意 attendance 類型）
        if (e.target.closest('.admin-delete-record-btn')) {
            const btn = e.target.closest('.admin-delete-record-btn');
            const docId = btn.dataset.docId;
            const adjType = btn.dataset.adjustmentType || '';
            if (!docId) return;
            const tt = (k, fb) => _tt(k, fb);   // 見上方 _tt 說明（t 找不到會回 key 本身）
            // 同一天可能有多筆同時間紀錄（如誤按下班後又按上班），確認訊息必須標明是哪一筆；
            // B4 / B24：也要寫出是哪位員工、哪一天
            const delUserId = btn.dataset.userId || adminSelectedUserId;
            const recLabel = [
                _adminEmployeeName(delUserId),
                btn.dataset.recordDate || '',
                btn.dataset.recordTime || '',
                _adminRecordTypeLabel(btn.dataset.recordType || ''),
                _adminAdjTypeLabel(adjType),
            ].filter(Boolean).join(' ');
            const confirmMsg = tt('MSG_ADMIN_DELETE_CONFIRM', '確定要刪除這筆紀錄？此操作無法復原。') +
                (recLabel ? `\n\n${recLabel}` : '');
            const ok = typeof showConfirmDialog === 'function'
                ? await showConfirmDialog(confirmMsg, { variant: 'danger' })
                : window.confirm(confirmMsg);
            if (!ok) return;
            btn.disabled = true;
            try {
                const res = await callApifetch({ action: 'deleteAttendance', id: docId });
                if (res && res.ok) {
                    showNotification(tt('MSG_ADMIN_DELETE_SUCCESS', '紀錄已刪除'), 'success');
                    _refreshAdminAfterMutation(delUserId);
                } else {
                    showNotification(_errText(res, 'MSG_ADMIN_DELETE_FAILED'), 'error');
                    btn.disabled = false;
                }
            } catch (err) {
                console.error('admin delete record 失敗:', err);
                showNotification(tt('NETWORK_ERROR', '網路錯誤'), 'error');
                btn.disabled = false;
            }
            return;
        }

        // 2026-05-15：admin 通用編輯（任意 attendance 類型）
        if (e.target.closest('.admin-edit-record-btn')) {
            const btn = e.target.closest('.admin-edit-record-btn');
            _openAdminEditModal({
                id: btn.dataset.docId,
                type: btn.dataset.recordType || '',
                time: btn.dataset.recordTime || '',
                date: btn.dataset.recordDate || '',
                note: btn.dataset.recordNote || '',
                audit: btn.dataset.recordAudit || '',
                locationName: btn.dataset.recordLocation || '',
                adjustmentType: btn.dataset.recordAdjtype || '',
                userId: btn.dataset.userId || adminSelectedUserId,
            });
            return;
        }

        // 代員工補卡（開 modal）
        if (e.target.closest('.adjust-btn-as-admin')) {
            const btn = e.target.closest('.adjust-btn-as-admin');
            const date = btn.dataset.date;
            const targetUserId = btn.dataset.targetUserId;
            if (!date || !targetUserId) return;
            _openAdminMakeupModal(date, targetUserId);
        }
    });
}

/** 後端存的打卡類型（上班/下班/請假/休假）→ 目前語言 */
function _adminRecordTypeLabel(type) {
    const KEY = { '上班': 'PUNCH_IN', '下班': 'PUNCH_OUT', '請假': 'LEAVE_GROUP_LEAVE', '休假': 'LEAVE_GROUP_VACATION' };
    return KEY[type] ? _tt(KEY[type], type) : String(type || '');
}

/** 後端存的 adjustmentType（中文）→ 目前語言的來源名稱 */
function _adminAdjTypeLabel(adjType) {
    const KEY = {
        '': 'BADGE_SOURCE_NORMAL', '補打卡': 'BADGE_REPAIR',
        '系統虛擬卡': 'BADGE_SOURCE_VIRTUAL', '系統請假記錄': 'BADGE_SOURCE_LEAVE',
    };
    const k = KEY[adjType || ''];
    return k ? _tt(k, adjType || '正常打卡') : String(adjType);
}

/**
 * mutation 後重 render：清快取 → 月曆 → 當日卡片（B6）→ KPI / 統計 / 表格
 * @param {string} [userId] 被異動的員工；省略 = 目前選的員工
 */
function _refreshAdminAfterMutation(userId) {
    const uid = userId || adminSelectedUserId;
    if (!uid || !adminCurrentDate) return;
    _invalidateAdminCaches(uid);
    if (uid !== adminSelectedUserId) return;   // 已換到別的員工：清快取就夠了
    const shown = _adminDailyShown;
    // 先畫月曆（它會重抓並寫回月快取），其餘幾張卡再從快取取，不會多打 API
    renderAdminCalendar(uid, adminCurrentDate).then(() => {
        if (uid !== adminSelectedUserId) return null;
        const jobs = [
            renderEmployeeKpi(uid, adminCurrentDate),
            renderEmployeeStreakAndLeaveStats(uid, adminCurrentDate),
            renderEmployeePunchTable(uid, adminCurrentDate),
        ];
        // B6：當日卡片還開著（且還是同一位員工）就重抓重畫
        if (shown && shown.userId === uid && _adminDailyShown === shown) {
            jobs.push(renderAdminDailyRecords(shown.dateKey, uid));
        }
        return Promise.all(jobs);
    }).catch(console.error);
}

/** 現在的本地時間，datetime-local 的 max 用（'YYYY-MM-DDTHH:mm'） */
function _adminNowDatetimeLocal() {
    const n = new Date();
    const p = (v) => String(v).padStart(2, '0');
    return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}T${p(n.getHours())}:${p(n.getMinutes())}`;
}

/**
 * Admin 編輯任意 attendance modal
 * @param {object} rec { id, type, time ('HH:mm'), date ('YYYY-MM-DD'), note, audit, locationName }
 */
function _openAdminEditModal(rec) {
    const tt = (k, fb) => _tt(k, fb);   // 見上方 _tt 說明（t 找不到會回 key 本身）
    const modalId = 'admin-edit-record-modal';
    let modal = document.getElementById(modalId);
    if (modal) modal.remove();

    // 組裝 datetime-local 預填值
    const datetimeVal = (rec.date && rec.time) ? `${rec.date}T${rec.time}` : '';

    // 請假記錄：以「假別」編輯取代「上班/下班 類型」與「地點」欄
    const isLeave = rec.adjustmentType === '系統請假記錄';
    // option value 必須是後端 _helpers.js LEAVE_KINDS 白名單的正規中文，否則存檔被擋；
    // 顯示文字走 i18n（U-L5），現值同時吃得懂舊的各語言文字與新的固定代碼（U-M4）。
    const curGroup = isLeave ? (rec.type === '休假' ? '休假' : '請假') : '';
    const curKindRaw = isLeave ? String(rec.locationName || '') : '';
    const curKindZh = leaveKindCanonicalZh(curKindRaw);

    modal = document.createElement('div');
    modal.id = modalId;
    modal.className = 'fixed inset-0 z-[1200] flex items-center justify-center bg-black/50 p-4';

    const selOpt = (val, label, current) =>
        `<option value="${escapeHtml(val)}" ${val === current ? 'selected' : ''}>${escapeHtml(label)}</option>`;

    // 員工以非中文介面提交時，假別存的是 i18n 翻譯值（make-up.js 的 option value
    // 取 t()，如越南文事假存成 'Nghỉ việc riêng'），不在中文白名單內；未來也可能
    // 是固定代碼（'personal'）。兩者都先正規化成中文再對照，對得上就直接選中；
    // 完全認不出的舊值（自由文字）才額外補一個「保留現值」選項 ——
    // 否則下拉會預選第一項（請假組=病假），admin 只改備註按儲存也會連假別
    // 一起被改掉，扣薪跟著算錯。
    const kindCodes = LEAVE_GROUP_KINDS[curGroup] || [];
    const kindOpts = kindCodes.map((code) => ({
        value: LEAVE_KIND_ZH[code],
        label: _tt(LEAVE_KIND_I18N[code], LEAVE_KIND_ZH[code]),
    }));
    const selectedKindValue = curKindZh || curKindRaw;
    const kindOptsWithCur = (curKindRaw && !curKindZh)
        ? [{ value: curKindRaw, label: curKindRaw }, ...kindOpts]
        : kindOpts;

    // B16：標題依類型（請假紀錄不叫「打卡紀錄」），並寫出是誰、哪一天
    const empName = _adminEmployeeName(rec.userId || adminSelectedUserId);
    const titleText = isLeave
        ? tt('ADMIN_EDIT_LEAVE_TITLE', '編輯請假紀錄')
        : tt('ADMIN_EDIT_TITLE', '編輯打卡紀錄');
    const AUDIT_LABEL = {
        '?': tt('STATUS_PENDING', '待審核'), 'v': tt('STATUS_APPROVED', '已核准'), 'x': tt('STATUS_REJECTED', '已退回'),
    };

    modal.innerHTML = DOMPurify.sanitize(`
        <div class="bg-white dark:bg-gray-800 rounded-xl p-5 w-full max-w-md shadow-2xl max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <div class="flex items-center justify-between mb-1">
                <h3 id="admin-edit-title" class="text-lg font-bold text-gray-900 dark:text-white">
                    <i class="fas fa-pen mr-2 text-indigo-600"></i>${escapeHtml(titleText)}
                </h3>
                <button id="admin-edit-close" type="button" aria-label="${escapeHtml(tt('BTN_CLOSE', '關閉'))}" class="min-w-11 min-h-11 shrink-0 text-gray-500 hover:text-gray-800 dark:text-gray-300 dark:hover:text-white text-2xl leading-none">&times;</button>
            </div>
            <p class="text-sm text-gray-600 dark:text-gray-300 mb-3">
                <span class="font-semibold break-words">${escapeHtml(empName)}</span>
                <span class="mx-1">·</span>${escapeHtml(rec.date || '')} ${escapeHtml(rec.time || '')}
            </p>

            <div class="space-y-3">
                ${isLeave ? `
                <div>
                    <label for="admin-edit-leave-group" class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        ${tt('ADMIN_EDIT_LEAVE_GROUP', '假別群組')}
                    </label>
                    <select id="admin-edit-leave-group" class="w-full p-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                        ${selOpt('請假', tt('LEAVE_GROUP_LEAVE', '請假'), curGroup)}
                        ${selOpt('休假', tt('LEAVE_GROUP_VACATION', '休假'), curGroup)}
                    </select>
                </div>
                <div>
                    <label for="admin-edit-leave-kind" class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        ${tt('ADMIN_EDIT_LEAVE_KIND', '假別')}
                    </label>
                    <select id="admin-edit-leave-kind" class="w-full p-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                        ${kindOptsWithCur.map((k) => selOpt(k.value, k.label, selectedKindValue)).join('')}
                    </select>
                </div>
                ` : `
                <div>
                    <label for="admin-edit-type" class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        ${tt('LABEL_TYPE', '類型')}
                    </label>
                    <select id="admin-edit-type" class="w-full p-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                        ${selOpt('', tt('ADMIN_EDIT_KEEP_TYPE', '不變更'), '')}
                        ${selOpt('上班', tt('PUNCH_IN', '上班'), rec.type)}
                        ${selOpt('下班', tt('PUNCH_OUT', '下班'), rec.type)}
                    </select>
                </div>
                `}

                <div>
                    <label for="admin-edit-datetime" class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        ${tt('LABEL_DATETIME', '日期與時間')}
                    </label>
                    <input type="datetime-local" id="admin-edit-datetime"
                           value="${datetimeVal}"${isLeave ? '' : ` max="${_adminNowDatetimeLocal()}"`}
                           class="w-full p-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                </div>

                ${isLeave ? '' : `
                <div>
                    <label for="admin-edit-location" class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        ${tt('LABEL_LOCATION', '地點')}
                    </label>
                    <input type="text" id="admin-edit-location"
                           value="${escapeHtml(rec.locationName)}"
                           placeholder="${tt('ADMIN_EDIT_LOCATION_PLACEHOLDER', '地點名稱（可空白）')}"
                           class="w-full p-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                </div>
                `}

                <div>
                    <label for="admin-edit-audit" class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        ${tt('LABEL_AUDIT', '審核狀態')}
                    </label>
                    <select id="admin-edit-audit" class="w-full p-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                        ${selOpt('', tt('ADMIN_EDIT_KEEP_AUDIT', '不變更'), '')}
                        ${selOpt('?', tt('STATUS_PENDING', '待審核'), rec.audit)}
                        ${selOpt('v', tt('STATUS_APPROVED', '已核准'), rec.audit)}
                        ${selOpt('x', tt('STATUS_REJECTED', '已退回'), rec.audit)}
                    </select>
                </div>

                <div>
                    <label for="admin-edit-note" class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        ${tt('NOTE_LABEL', '備註')}
                    </label>
                    <textarea id="admin-edit-note" rows="2"
                              class="w-full p-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white">${escapeHtml(rec.note)}</textarea>
                </div>
            </div>

            <div class="mt-4 flex gap-2">
                <button id="admin-edit-submit"
                        class="flex-1 py-2 px-4 rounded-lg font-bold bg-indigo-600 hover:bg-indigo-700 text-white transition">
                    ${tt('BTN_SAVE', '儲存')}
                </button>
                <button id="admin-edit-cancel"
                        class="px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition">
                    ${tt('BTN_CANCEL', '取消')}
                </button>
            </div>
        </div>
    `);

    document.body.appendChild(modal);

    // U-M12：開啟時焦點移進 modal、Esc 可關、關閉後焦點還原
    const removeEditModal = () => modal.remove();
    const close = (typeof attachModalA11y === 'function')
        ? attachModalA11y(modal, removeEditModal, {
            initialFocus: isLeave ? '#admin-edit-leave-group' : '#admin-edit-type',
            labelledBy: 'admin-edit-title',
        })
        : removeEditModal;
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    document.getElementById('admin-edit-close').addEventListener('click', close);
    document.getElementById('admin-edit-cancel').addEventListener('click', close);

    // 請假記錄：切換假別群組時重填該群組的假別選項
    if (isLeave) {
        const grpSel = document.getElementById('admin-edit-leave-group');
        const kindSel = document.getElementById('admin-edit-leave-kind');
        if (grpSel && kindSel) {
            grpSel.addEventListener('change', () => {
                const codes = LEAVE_GROUP_KINDS[grpSel.value] || [];
                kindSel.innerHTML = codes
                    .map((code) => selOpt(LEAVE_KIND_ZH[code], _tt(LEAVE_KIND_I18N[code], LEAVE_KIND_ZH[code]), ''))
                    .join('');
            });
        }
    }

    document.getElementById('admin-edit-submit').addEventListener('click', async () => {
        const submitBtn = document.getElementById('admin-edit-submit');
        const tt2 = (k, fb) => _tt(k, fb);  // 見上方 _tt 說明

        const newDatetime = document.getElementById('admin-edit-datetime').value;
        const newAudit = document.getElementById('admin-edit-audit').value;
        const newNote = document.getElementById('admin-edit-note').value;

        let tsIso = null;
        if (newDatetime) {
            const d = new Date(newDatetime);
            if (isNaN(d.getTime())) {
                showNotification(tt2('ERR_INVALID_DATETIME', '時間格式錯誤'), 'error');
                return;
            }
            // E4：打卡 / 補卡的時間不可晚於現在（假單可以是未來）；後端另有一層（ERR_PUNCH_TIME_FUTURE）
            if (!isLeave && newDatetime !== datetimeVal && d.getTime() > Date.now()) {
                showNotification(tt2('ERR_PUNCH_TIME_FUTURE', '時間不能晚於現在'), 'error');
                return;
            }
            tsIso = d.toISOString();
        }

        // B16：改審核狀態等於直接核准 / 退回，要先確認一次
        if (newAudit && newAudit !== (rec.audit || '')) {
            const okAudit = await showConfirmDialog(t('ADMIN_CONFIRM_CHANGE_AUDIT', {
                name: empName,
                date: rec.date || '',
                from: AUDIT_LABEL[rec.audit] || tt2('ADMIN_AUDIT_NONE', '無'),
                to: AUDIT_LABEL[newAudit] || newAudit,
            }), { variant: 'warning' });
            if (!okAudit) return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = tt2('LOADING', '處理中...');
        try {
            // 請假記錄：假別有變更就先改假別（updateLeaveAsAdmin 一致更新 type/reason/locationName）
            if (isLeave) {
                const grp = document.getElementById('admin-edit-leave-group').value;
                const kind = document.getElementById('admin-edit-leave-kind').value;
                if (grp && kind && (grp !== curGroup || kind !== selectedKindValue)) {
                    const lr = await callApifetch({ action: 'updateLeaveAsAdmin', id: rec.id, leaveGroup: grp, leaveKind: kind });
                    if (!lr || !lr.ok) {
                        showNotification(_errText(lr, 'ADMIN_UPDATE_LEAVE_FAILED'), 'error');
                        submitBtn.disabled = false;
                        submitBtn.textContent = tt2('BTN_SAVE', '儲存');
                        return;
                    }
                }
            }

            // 時間 / 審核 / 備註走 updateAttendanceAsAdmin（請假記錄不送 type、locationName）
            const payload = { action: 'updateAttendanceAsAdmin', id: rec.id };
            if (!isLeave) {
                const newType = document.getElementById('admin-edit-type').value;
                const newLocation = document.getElementById('admin-edit-location').value;
                if (newType) payload.type = newType;
                payload.locationName = newLocation; // 字串型 always-send（可清空）
            }
            if (tsIso) payload.timestamp = tsIso;
            payload.note = newNote;
            if (newAudit) payload.audit = newAudit;

            // 非請假一律呼叫；請假只有 時間/審核/備註 真的有變更才呼叫（避免多餘 mutation）
            const needAttUpdate = !isLeave || tsIso || newAudit || (newNote !== (rec.note || ''));
            if (needAttUpdate) {
                const res = await callApifetch(payload);
                if (!res || !res.ok) {
                    showNotification(_errText(res, 'ADMIN_UPDATE_RECORD_FAILED'), 'error');
                    submitBtn.disabled = false;
                    submitBtn.textContent = tt2('BTN_SAVE', '儲存');
                    return;
                }
            }
            showNotification(tt2('UPDATE_ATTENDANCE_SUCCESS', '紀錄已更新'), 'success');
            close();
            _refreshAdminAfterMutation(rec.userId);
        } catch (err) {
            console.error('admin edit 失敗:', err);
            showNotification(tt2('NETWORK_ERROR', '網路錯誤'), 'error');
            submitBtn.disabled = false;
            submitBtn.textContent = tt2('BTN_SAVE', '儲存');
        }
    });
}

/**
 * 簡易 modal：admin 代員工補卡（直接呼叫 adjustPunchAsAdmin endpoint）
 *
 * 不沿用 make-up.js 流程（那個是員工 self-serve），但 UI 結構類似：
 *   - 日期顯示
 *   - 上班時間 + 下班時間（24h validate）
 *   - 備註
 *   - 「送出」按鈕
 */
async function _openAdminMakeupModal(dateKey, targetUserId) {
    const empName = _adminEmployeeName(targetUserId);
    const modalId = 'admin-makeup-modal';
    let modal = document.getElementById(modalId);
    if (modal) modal.remove();
    modal = document.createElement('div');
    modal.id = modalId;
    modal.className = 'fixed inset-0 z-[1200] flex items-center justify-center bg-black/50 p-4';

    const tt = (k, fb) => _tt(k, fb);   // 見上方 _tt 說明（t 找不到會回 key 本身）

    // B28：預設模式看當天已有的卡 —— 已有上班卡就預設「只補下班」（反之亦然），
    // 兩邊都沒有才是「補全日」。月資料多半已在快取裡，不會多打 API。
    let currentMode = 'full'; // 'in' | 'out' | 'full'
    try {
        const days = await loadMonthDetailData(String(dateKey).slice(0, 7), targetUserId);
        const day = (days || []).find((x) => x && x.date === dateKey);
        const recs = (day && Array.isArray(day.record)) ? day.record : [];
        const hasIn = recs.some((r) => r.type === '上班');
        const hasOut = recs.some((r) => r.type === '下班');
        if (hasIn && !hasOut) currentMode = 'out';
        else if (hasOut && !hasIn) currentMode = 'in';
    } catch (err) {
        console.warn('代補卡：讀取當日紀錄失敗，預設補全日', err);
    }

    // B28：切換模式不清掉已填的內容 —— 值存在這裡，每次重畫前先收回來
    const vals = { in: '09:00', out: '18:00', note: '' };
    function capture() {
        const g = (id) => modal.querySelector(`#${id}`);
        if (g('admin-makeup-in')) vals.in = g('admin-makeup-in').value;
        if (g('admin-makeup-out')) vals.out = g('admin-makeup-out').value;
        if (g('admin-makeup-single')) vals[currentMode === 'in' ? 'in' : 'out'] = g('admin-makeup-single').value;
        if (g('admin-makeup-note')) vals.note = g('admin-makeup-note').value;
    }

    // 渲染整個 modal 內容（mode 切換時 re-render）
    function renderModal() {
        const isIn = currentMode === 'in';
        const isOut = currentMode === 'out';
        const isFull = currentMode === 'full';

        const activeCls = 'bg-amber-700 text-white';
        const inactiveCls = 'bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-600';
        const inputCls = 'w-full p-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white';
        const labelCls = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1';

        const inputsHtml = isFull ? `
            <div>
                <label for="admin-makeup-in" class="${labelCls}">${escapeHtml(tt('LABEL_PUNCH_IN_TIME', '上班時間'))} (HH:MM)</label>
                <input type="time" id="admin-makeup-in" value="${escapeHtml(vals.in)}" class="${inputCls}">
            </div>
            <div>
                <label for="admin-makeup-out" class="${labelCls}">${escapeHtml(tt('LABEL_PUNCH_OUT_TIME', '下班時間'))} (HH:MM)</label>
                <input type="time" id="admin-makeup-out" value="${escapeHtml(vals.out)}" class="${inputCls}">
            </div>` : `
            <div>
                <label for="admin-makeup-single" class="${labelCls}">${escapeHtml(isIn ? tt('LABEL_PUNCH_IN_TIME', '上班時間') : tt('LABEL_PUNCH_OUT_TIME', '下班時間'))} (HH:MM)</label>
                <input type="time" id="admin-makeup-single" value="${escapeHtml(isIn ? vals.in : vals.out)}" class="${inputCls}">
            </div>`;

        const submitText = isFull
            ? tt('BTN_ADMIN_MAKEUP_SUBMIT_FULL', '送出（上下班各一筆）')
            : (isIn ? tt('BTN_ADMIN_MAKEUP_SUBMIT_IN', '送出（補上班一筆）') : tt('BTN_ADMIN_MAKEUP_SUBMIT_OUT', '送出（補下班一筆）'));
        const modeBtn = (mode, on, key, fb) =>
            `<button type="button" data-admin-mode="${mode}" aria-pressed="${on ? 'true' : 'false'}" class="admin-makeup-mode-btn px-2 py-1 rounded text-sm font-medium transition ${on ? activeCls : inactiveCls}">${escapeHtml(tt(key, fb))}</button>`;

        modal.innerHTML = DOMPurify.sanitize(`
            <div class="bg-white dark:bg-gray-800 rounded-xl p-5 w-full max-w-md shadow-2xl max-h-[calc(100dvh-2rem)] overflow-y-auto">
                <div class="flex items-center justify-between mb-3">
                    <h3 id="admin-makeup-title" class="text-lg font-bold text-gray-900 dark:text-white">
                        <i class="fas fa-user-edit mr-2 text-amber-600"></i>${escapeHtml(tt('ADMIN_MAKEUP_TITLE', '代員工補卡'))}
                    </h3>
                    <button id="admin-makeup-close" type="button" aria-label="${escapeHtml(tt('BTN_CLOSE', '關閉'))}" class="min-w-11 min-h-11 shrink-0 text-gray-500 hover:text-gray-800 dark:text-gray-300 dark:hover:text-white text-2xl leading-none">&times;</button>
                </div>
                <p class="text-sm text-gray-600 dark:text-gray-300 mb-2">${escapeHtml(tt('LABEL_EMPLOYEE', '員工'))}：<span class="font-semibold break-words">${escapeHtml(empName)}</span></p>
                <p class="text-sm text-gray-600 dark:text-gray-300 mb-3">${escapeHtml(tt('TABLE_HEADER_DATE', '日期'))}：<span class="font-semibold">${escapeHtml(dateKey)}</span></p>

                <div class="grid grid-cols-3 gap-1 mb-3 p-1 bg-gray-100 dark:bg-gray-900 rounded-lg">
                    ${modeBtn('in', isIn, 'MAKEUP_MODE_IN_ONLY', '只補上班')}
                    ${modeBtn('out', isOut, 'MAKEUP_MODE_OUT_ONLY', '只補下班')}
                    ${modeBtn('full', isFull, 'MAKEUP_MODE_FULL', '補全日')}
                </div>

                <div class="space-y-3">
                    ${inputsHtml}
                    <div>
                        <label for="admin-makeup-note" class="${labelCls}">${escapeHtml(tt('NOTE_LABEL', '備註（可選）'))}</label>
                        <input type="text" id="admin-makeup-note" value="${escapeHtml(vals.note)}" placeholder="${escapeHtml(tt('ADMIN_MAKEUP_NOTE_PLACEHOLDER', '補卡原因 / 員工口述'))}"
                               class="${inputCls}">
                    </div>
                </div>
                <div class="mt-4 flex gap-2">
                    <button id="admin-makeup-submit" type="button"
                            class="flex-1 py-2 px-4 rounded-lg font-bold bg-amber-700 hover:bg-amber-800 text-white transition">
                        ${escapeHtml(submitText)}
                    </button>
                    <button id="admin-makeup-cancel" type="button"
                            class="px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition">
                        ${escapeHtml(tt('BTN_CANCEL', '取消'))}
                    </button>
                </div>
            </div>
        `);
    }

    renderModal();
    document.body.appendChild(modal);

    // U-M12：開啟時焦點移進 modal、Esc 可關、關閉後焦點還原
    // （mode 切換會整段 re-render，attachModalA11y 內部是動態查詢，不受影響）
    const removeMakeupModal = () => modal.remove();
    const close = (typeof attachModalA11y === 'function')
        ? attachModalA11y(modal, removeMakeupModal, {
            initialFocus: '.admin-makeup-mode-btn[aria-pressed="true"]',
            labelledBy: 'admin-makeup-title',
        })
        : removeMakeupModal;

    // 用事件委派處理 mode 切換、cancel、submit、backdrop
    modal.addEventListener('click', async (e) => {
        // 點 backdrop（modal 本身，不是內容）關閉
        if (e.target === modal) { close(); return; }

        const modeBtn = e.target.closest('.admin-makeup-mode-btn');
        if (modeBtn) {
            capture();
            currentMode = modeBtn.dataset.adminMode;
            renderModal();
            // 重畫後焦點會掉回 <body>，放回目前選中的那顆
            const active = modal.querySelector('.admin-makeup-mode-btn[aria-pressed="true"]');
            if (active) active.focus();
            return;
        }

        if (e.target.closest('#admin-makeup-cancel') || e.target.closest('#admin-makeup-close')) { close(); return; }

        const submitBtn = e.target.closest('#admin-makeup-submit');
        if (!submitBtn) return;

        capture();
        const note = vals.note || '';
        const isFull = currentMode === 'full';
        const isIn = currentMode === 'in';

        // 時間取值與驗證
        let inTime, outTime;
        if (isFull) {
            inTime = vals.in;
            outTime = vals.out;
            if (!inTime || !outTime) {
                showNotification(tt('MSG_FILL_PUNCH_TIMES', '請填寫上下班時間'), 'error');
                return;
            }
            if (outTime <= inTime) {
                showNotification(tt('MSG_OUT_MUST_BE_AFTER_IN', '下班時間必須晚於上班時間'), 'error');
                return;
            }
        } else {
            const single = isIn ? vals.in : vals.out;
            if (!single) {
                showNotification(tt('MSG_FILL_TIME', '請填寫時間'), 'error');
                return;
            }
            if (isIn) inTime = single; else outTime = single;
        }

        // 後端不收「晚於現在」的補卡時間（容許 5 分鐘）→ 先在前端擋下並說清楚
        const limit = Date.now() + 5 * 60 * 1000;
        const isFutureTime = (hhmm) => !!hhmm && new Date(`${dateKey}T${hhmm}:00`).getTime() > limit;
        if (isFutureTime(inTime)) {
            showNotification(tt('ERR_PUNCH_TIME_FUTURE', '補卡時間不能晚於現在'), 'error');
            return;
        }
        if (isFutureTime(outTime)) {
            showNotification(isFull
                ? tt('MAKEUP_ERR_OUT_NOT_YET', '下班時間還沒到，不能先補。請改選「只補上班」。')
                : tt('ERR_PUNCH_TIME_FUTURE', '補卡時間不能晚於現在'), 'error');
            return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = tt('BTN_SUBMITTING', '送出中...');

        try {
            if (isFull) {
                const inDateTime = new Date(`${dateKey}T${inTime}:00`);
                const outDateTime = new Date(`${dateKey}T${outTime}:00`);
                const r1 = await callApifetch({
                    action: 'adjustPunchAsAdmin', targetUserId, type: '上班',
                    datetime: inDateTime.toISOString(), note,
                });
                if (!r1 || !r1.ok) throw _translatedError(_errText(r1, 'ERR_MAKEUP_IN_FAILED'));
                const r2 = await callApifetch({
                    action: 'adjustPunchAsAdmin', targetUserId, type: '下班',
                    datetime: outDateTime.toISOString(), note,
                });
                if (!r2 || !r2.ok) {
                    // 上班那筆已經寫進去了：畫面要跟上，否則管理員重送會多一筆上班卡
                    _refreshAdminAfterMutation(targetUserId);
                    throw _translatedError(_errText(r2, 'ERR_MAKEUP_OUT_FAILED'));
                }
                showNotification(tt('MSG_ADMIN_MAKEUP_SUCCESS_FULL', '代員工補卡成功（上下班共 2 筆）'), 'success');
            } else {
                const ts = isIn ? new Date(`${dateKey}T${inTime}:00`) : new Date(`${dateKey}T${outTime}:00`);
                const r = await callApifetch({
                    action: 'adjustPunchAsAdmin', targetUserId,
                    type: isIn ? '上班' : '下班',
                    datetime: ts.toISOString(), note,
                });
                if (!r || !r.ok) {
                    throw _translatedError(_errText(r, isIn ? 'ERR_MAKEUP_IN_FAILED' : 'ERR_MAKEUP_OUT_FAILED'));
                }
                const typeLabel = isIn ? tt('PUNCH_IN', '上班') : tt('PUNCH_OUT', '下班');
                showNotification(
                    tt('MSG_ADMIN_MAKEUP_SUCCESS_SINGLE', '代員工補卡成功（{type}一筆）').replace('{type}', typeLabel),
                    'success'
                );
            }

            close();
            // 清快取重 render（含 enriched 薪資快取與當日卡片，B6）
            _refreshAdminAfterMutation(targetUserId);
        } catch (err) {
            console.error('admin makeup 失敗:', err);
            // 只有自己丟的、已翻譯的錯誤才直接顯示；網路層原生 Error（英文 message）
            // 一律退回通用文案，不把 stack / 英文原文丟給管理員。
            showNotification(
                (err && err.isTranslated) ? err.message : _tt('MSG_MAKEUP_FAILED', '補卡失敗'),
                'error');
            renderModal(); // 還原按鈕（已填內容在 vals 裡，不會被清掉）
        }
    });
}

// 模組載入時自動綁 document 事件委派
if (typeof window !== 'undefined') {
    _initAdminAttendanceActions();
}

/**
 * 在管理員日曆上方顯示一列星期標頭（與月份檢視相同）
 * @param {number} year - 年份
 * @param {number} month - 月份 (0-11)
 */
function _addWeekdayLabelsToAdminCalendar(year, month) {
    const grid = document.getElementById('admin-calendar-grid');
    if (!grid) return;
    const parent = grid.parentNode;
    if (!parent) return;

    // 如果已經存在 header，就更新，否則建立一個放在 grid 之前
    let header = parent.querySelector('.admin-weekday-header');
    if (!header) {
        header = document.createElement('div');
        header.className = 'admin-weekday-header grid grid-cols-7 gap-1 mb-2 text-center text-sm text-gray-600 dark:text-gray-300';
        parent.insertBefore(header, grid);
    } else {
        header.replaceChildren();
    }

    const lang = (typeof currentLang !== 'undefined' && currentLang) ? currentLang : 'zh-TW';
    const fallbackWeek = ['日', '一', '二', '三', '四', '五', '六'];

    // 使用固定週起始日期 (2021-08-01 為週日)，用 toLocaleDateString 取得短週名稱
    for (let i = 0; i < 7; i++) {
        let label = '';
        try {
            const d = new Date(Date.UTC(2021, 7, 1 + i)); // 2021-08-01 ~ Sun
            label = d.toLocaleDateString(lang, { weekday: 'short' });
        } catch (e) {
            label = `週${ fallbackWeek[i] } `;
        }
        const cell = document.createElement('div');
        cell.className = 'py-1';
        cell.textContent = label;
        header.appendChild(cell);
    }
}
// #endregion

// ===================================
// #region 2. 待審核請求與審批
// ===================================

/**
 * 取得並渲染所有待審核的請求。
 */
async function fetchAndRenderReviewRequests() {
    // 🌟 修正點 (問題1.1)：在獲取審核請求前驗證管理員權限
    const isAdmin = await verifyAdminPermission();
    if (!isAdmin) {
        console.error("非管理員用戶嘗試獲取待審核請求");
        if (typeof notifyAdminDenied === 'function') notifyAdminDenied(); else showNotification(t('ERR_NO_PERMISSION'), 'error');
        return;
    }

    // 修正：使用全域變數 (來自 state.js 並在 app.js/getDOMElements 中賦值)
    const loadingEl = requestsLoading;
    const emptyEl = requestsEmpty;
    const listEl = pendingRequestsList; // 假設您在 state.js 中正確宣告了這些變數

    loadingEl.style.display = 'block';
    emptyEl.style.display = 'none';
    listEl.replaceChildren();

    try {
        // 60 秒 cache：admin 切 tab 回來不重抓；approve/reject 後會 invalidate
        const cacheKey = 'all-pending';
        let res = cacheManager.get('reviewRequest', cacheKey);
        if (!res) {
            res = await callApifetch({ action: 'getReviewRequest' }); // 來自 core.js
            if (res && res.ok) cacheManager.set('reviewRequest', cacheKey, res);
        }
        if (res.ok && Array.isArray(res.reviewRequest)) {
            pendingRequests = res.reviewRequest; // 來自 state.js

            if (pendingRequests.length === 0) {
                emptyEl.style.display = 'block';
            } else {
                renderReviewRequests(pendingRequests);
            }
        } else {
            // U-M8：MSG_FETCH_REVIEW_FAILED 文案帶 {msg} 佔位，直接接後端原文會露出英文碼
            showNotification(_errText(res, 'MSG_FETCH_REVIEW_NETWORK_ERROR'), "error"); // 來自 core.js
            // R4：失敗不可顯示「太棒了！沒有待審」（會漏審）。沿用月曆的「載入失敗，點此重試」鈕
            renderCalendarLoadError(listEl, fetchAndRenderReviewRequests);
        }
    } catch (error) {
        showNotification(t("MSG_FETCH_REVIEW_NETWORK_ERROR"), "error");
        renderCalendarLoadError(listEl, fetchAndRenderReviewRequests);
        console.error("Failed to fetch review requests:", error);
    } finally {
        loadingEl.style.display = 'none';
    }
}

/**
 * 根據資料渲染待審核列表。
 * 修正: 使用全域變數 pendingRequestsList
 * @param {Array<Object>} requests - 請求資料陣列。
 */
function renderReviewRequests(requests) {
    const listEl = pendingRequestsList; // 修正：使用全域變數
    listEl.replaceChildren();

    requests.forEach((req, index) => {
        const li = document.createElement('li');
        li.className = 'p-4 bg-gray-50 rounded-lg shadow-sm flex flex-col space-y-2 dark:bg-gray-700';

        // 判斷是補打卡還是請假/休假
        const isLeaveRequest = req.remark && req.remark !== "補打卡";

        // 構建詳情文字（U-L5：硬編中文改走 i18n）
        const unknownText = _tt('UNKNOWN', '（未知）');
        const noReasonText = _tt('VALUE_NO_REASON', '（無原因）');
        let detailText = req.name || unknownText;
        if (isLeaveRequest) {
            // 請假/休假記錄：顯示 "姓名 - 假別"
            // U-M4：remark 是假別（可能是舊的各語言文字或新的固定代碼），
            // 一律過 leaveKindLabel：代碼翻成當前語言、舊值原樣顯示。
            detailText = `${req.name || unknownText} - ${req.remark ? leaveKindLabel(req.remark) : noReasonText}`;
        }
        const labelTimeKey = isLeaveRequest ? 'LABEL_LEAVE_VACATION_TIME' : 'LABEL_REPAIR_TIME';
        const badgeKey = isLeaveRequest ? 'BADGE_LEAVE_VACATION' : 'BADGE_REPAIR';
        // E10：自己的申請不顯示核准 / 拒絕（後端本來就擋）
        const isOwnRequest = !!req.userId && req.userId === _adminSelfUserId();

        // 將 prefix label 與 badge 用 data-i18n 包起，讓切換語言後 renderTranslations 自動更新
        // ✅ XSS防護：使用 DOMPurify 淨化 HTML
        const requestItemHtml = `
        <div class="flex flex-col space-y-1">
            <div class="flex items-start justify-between gap-2 w-full">
                <div class="min-w-0">
                    <p class="text-sm font-semibold text-gray-800 dark:text-white break-words">${escapeHtml(detailText)}</p>
                    <p class="text-xs text-gray-500 dark:text-gray-400"><span data-i18n="LABEL_APPLICATION_TIME">申請時間</span>：${escapeHtml(req.applicationTime || unknownText)}</p>
                    <p class="text-xs text-gray-500 dark:text-gray-400"><span data-i18n="${labelTimeKey}">${isLeaveRequest ? '請假/休假時間' : '補打卡時間'}</span>：${escapeHtml(req.targetTime || unknownText)}</p>
                </div>
                <span data-i18n="${badgeKey}" class="shrink-0 whitespace-nowrap text-xs font-semibold px-2 py-1 rounded-md ${isLeaveRequest ? 'bg-orange-100 text-orange-800' : 'bg-blue-100 text-blue-800'}">${escapeHtml(_tt(badgeKey, isLeaveRequest ? '請假/休假' : '補打卡'))}</span>
            </div>
        </div>

        ${req.note ? `<p class="text-xs text-gray-600 dark:text-gray-300 break-words"><span data-i18n="ADMIN_REQ_NOTE_PREFIX">${escapeHtml(_tt('ADMIN_REQ_NOTE_PREFIX', '原因／備註：'))}</span>${escapeHtml(req.note)}</p>` : ''}

        <div class="flex flex-wrap items-center justify-between gap-2 w-full mt-2">
            <p class="text-sm text-indigo-600 dark:text-indigo-400 font-medium">${escapeHtml(_adminRecordTypeLabel(req.type))}</p>

            <div class="flex flex-wrap gap-2">
                ${req.hasProof ? `<button data-i18n="BTN_VIEW_PROOF" data-proof-id="${(req.id || '').replace(/[^a-zA-Z0-9_-]/g, '')}" class="view-proof-btn min-h-11 px-3 py-1 rounded-md text-sm font-bold bg-purple-100 text-purple-700 hover:bg-purple-200 dark:bg-purple-800 dark:text-purple-100">📎 查看證明</button>` : ''}
                ${isOwnRequest
                    ? `<p class="text-xs font-medium text-gray-600 dark:text-gray-300 self-center" data-i18n="ERR_CANNOT_SELF_APPROVE">${escapeHtml(_tt('ERR_CANNOT_SELF_APPROVE', '不能審核自己的申請'))}</p>`
                    : `<button data-i18n="ADMIN_APPROVE_BUTTON" data-id="${(req.id || '').replace(/[^a-zA-Z0-9_-]/g, '')}" class="approve-btn min-h-11 px-4 py-1 rounded-md text-sm font-bold btn-primary">核准</button>
                <button data-i18n="ADMIN_REJECT_BUTTON" data-id="${(req.id || '').replace(/[^a-zA-Z0-9_-]/g, '')}" class="reject-btn min-h-11 px-4 py-1 rounded-md text-sm font-bold text-white bg-orange-700 hover:bg-orange-800">拒絕</button>`}
            </div>
        </div>
    `;
        li.innerHTML = DOMPurify.sanitize(requestItemHtml);
        listEl.appendChild(li);
        renderTranslations(li); // 來自 core.js
    });

    // 事件綁定 (審批動作)
    listEl.querySelectorAll('.approve-btn').forEach(button => {
        button.addEventListener('click', (e) => handleReviewAction(e.currentTarget, e.currentTarget.dataset.id, 'approve'));
    });

    listEl.querySelectorAll('.reject-btn').forEach(button => {
        button.addEventListener('click', (e) => handleReviewAction(e.currentTarget, e.currentTarget.dataset.id, 'reject'));
    });

    // 2026-06-10：查看病假證明照片（按需呼叫 getLeaveProof，不在清單預載）
    listEl.querySelectorAll('.view-proof-btn').forEach(button => {
        button.addEventListener('click', (e) => _showLeaveProofLightbox(e.currentTarget.dataset.proofId));
    });
}

/**
 * 病假證明照片燈箱：按需呼叫 getLeaveProof 取得 base64 後全螢幕顯示
 */
async function _showLeaveProofLightbox(docId) {
    if (!docId) return;
    const tt = (k, fb) => _tt(k, fb);   // 見上方 _tt 說明（t 找不到會回 key 本身）
    try {
        const res = await callApifetch({ action: 'getLeaveProof', id: docId });
        if (!res || !res.ok || !res.photo) {
            showNotification(_errText(res, 'MSG_PROOF_LOAD_FAILED'), 'error');
            return;
        }
        const existing = document.getElementById('proof-lightbox');
        if (existing) existing.remove();
        const overlay = document.createElement('div');
        overlay.id = 'proof-lightbox';
        // 用 inline style 處理 overlay/z-index/背景（Tailwind 編譯不含 arbitrary/opacity
        // class，動態注入的 overlay 不能依賴它們）。z-index 設 10000 蓋過浮動 LINE 按鈕(9999)
        overlay.style.cssText =
            'position:fixed;inset:0;z-index:10000;display:flex;align-items:center;' +
            'justify-content:center;padding:1rem;background:rgba(0,0,0,0.8);';
        // 圖片 src 用 JS 直接賦值（非 innerHTML），避免 DOMPurify 砍 data: URL
        overlay.innerHTML = DOMPurify.sanitize(`
            <div class="w-full" style="max-width:42rem;position:relative;">
                <div class="flex items-center justify-between mb-2">
                    <h3 class="font-bold" style="color:#fff;" data-i18n="PROOF_MODAL_TITLE">${tt('PROOF_MODAL_TITLE', '病假證明')}</h3>
                    <button id="proof-lightbox-close" class="min-w-11 min-h-11 text-3xl leading-none" style="color:#fff;" aria-label="${escapeHtml(tt('BTN_CLOSE', '關閉'))}">&times;</button>
                </div>
                <img id="proof-lightbox-img" alt="proof" class="w-full rounded-lg" style="max-height:80vh;object-fit:contain;background:#fff;">
            </div>
        `);
        document.body.appendChild(overlay);
        const img = document.getElementById('proof-lightbox-img');
        if (img) img.src = res.photo;
        // U-M12：焦點移到關閉鈕、Esc 可關、關閉後焦點還原
        const removeOverlay = () => overlay.remove();
        const close = (typeof attachModalA11y === 'function')
            ? attachModalA11y(overlay, removeOverlay, { initialFocus: '#proof-lightbox-close' })
            : removeOverlay;
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
        const closeBtn = document.getElementById('proof-lightbox-close');
        if (closeBtn) closeBtn.addEventListener('click', close);
    } catch (err) {
        console.error('載入證明照片失敗:', err);
        showNotification(tt('MSG_PROOF_LOAD_FAILED', '無法載入證明照片'), 'error');
    }
}

/**
 * U-L12：審核完成後只更新該筆，不整批重抓
 *
 * 從 pendingRequests 移除該 id，並把對應的 <li> 從 DOM 拿掉；
 * 清空時顯示既有的空狀態元素。
 *
 * @param {string} recordId 已審核的申請 id
 */
function _removeReviewRequestFromList(recordId) {
    const safeId = String(recordId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) return;

    pendingRequests = (pendingRequests || []).filter(
        (r) => r && String(r.id).replace(/[^a-zA-Z0-9_-]/g, '') !== safeId
    );

    const listEl = pendingRequestsList;
    if (listEl) {
        const btn = listEl.querySelector(`.approve-btn[data-id="${safeId}"]`);
        const li = btn && btn.closest('li');
        if (li) li.remove();
    }
    if (requestsEmpty && (!pendingRequests || pendingRequests.length === 0)) {
        requestsEmpty.style.display = 'block';
    }
}

/**
 * 處理審核動作（核准或拒絕）。
 * 🌟 修正點 (問題1.1)：在執行操作前驗證管理員權限
 * 🌟 修正點 (問題8.6)：添加二次確認對話框
 */
async function handleReviewAction(button, id, action) {
    // 🌟 驗證管理員權限
    const isAdmin = await verifyAdminPermission();
    if (!isAdmin) {
        if (typeof notifyAdminDenied === 'function') notifyAdminDenied(); else showNotification(t('ERR_NO_PERMISSION'), 'error');
        return;
    }

    // ⚠️ 依 id 尋找（而非陣列 index）：清單若在點擊前被背景重整/重排，
    // 用 index 會指到不同的申請而誤審他人。
    const request = (pendingRequests || []).find(
        (r) => r && String(r.id).replace(/[^a-zA-Z0-9_-]/g, '') === String(id)
    );
    if (!request) {
        showNotification(_tt('MSG_REVIEW_RECORD_NOT_FOUND', '找不到該申請，請重新整理後再試'), 'error');
        return;
    }

    const recordId = request.id;
    const endpoint = action === 'approve' ? 'approveReview' : 'rejectReview';
    const loadingText = t('LOADING') || '處理中...';

    // 退回：詢問原因（員工會在「我的申請」看到）；核准：一般二次確認
    // U-L8：改用自製對話框（原生 prompt 在 iOS PWA 會被瀏覽器封鎖、也無法翻譯/套主題）
    let rejectReason = '';
    if (action === 'reject') {
        const input = await showReasonDialog({
            titleKey: 'ENTER_REJECTION_REASON',
            titleFallback: '請輸入退回原因（員工會看到，可留空）',
            detail: [request.name || '', _adminRecordTypeLabel(request.type), request.targetTime || '']
                .filter(Boolean).join(' · '),
        });
        if (input === null) {
            return; // 取消退回
        }
        rejectReason = input;
    } else {
        // E9：確認框寫出是誰、哪一天、哪一種申請
        const confirmed = await showConfirmDialog(_adminApproveConfirmText(request));
        if (!confirmed) {
            return; // 用戶取消操作
        }
    }

    // generalButtonState 來自 ui.js
    generalButtonState(button, 'processing', loadingText);

    try {
        const res = await callApifetch({
            action: endpoint,
            id: recordId,
            reason: action === 'reject' ? rejectReason : undefined
        });
        if (res.ok) {
            const translationKey = action === 'approve' ? 'REQUEST_APPROVED' : 'REQUEST_REJECTED';
            showNotification(t(translationKey), "success");
            // 列表已變更，清快取讓重抓拿到新狀態
            cacheManager.invalidate('reviewRequest');
            // 2026-06-10：審核會改變該日 reason（如 STATUS_LEAVE_APPROVED），
            // 月曆/enriched 薪資快取也要清，否則月曆與薪資 Excel 顯示舊狀態直到 reload
            _invalidateAdminCaches();
            // E3：審的剛好是「員工報表」正在看的那位 → 那邊的月曆 / 工時 / 估算也要重畫
            if (request.userId && request.userId === adminSelectedUserId) {
                _refreshAdminAfterMutation(request.userId);
                renderEmployeeRequestHistory(request.userId, '?').catch(console.error);
            }
            // U-L12：舊版固定等 500ms 再整批重抓（30 筆待審 = 每審一筆重讀一次全表，
            // 畫面還會整個閃掉）。改成只把這一筆從清單移除；後端寫入已完成，
            // 不需要延遲，也不需要重抓。
            _removeReviewRequestFromList(recordId);
        } else {
            showNotification(_errText(res, 'REVIEW_FAILED_GENERIC'), "error");
        }
    } catch (err) {
        showNotification(_errText(err, 'REVIEW_NETWORK_ERROR'), "error");
        console.error(err);
    } finally {
        generalButtonState(button, 'idle'); // generalButtonState 來自 ui.js
    }
}
// #endregion

// ===================================
// #region 3. 員工列表與管理員初始化
// ===================================

/**
 * 載入員工列表 (新增一個 GAS 函式來獲取所有員工)
 * 修正: 使用全域變數 adminSelectEmployee
 */
async function loadEmployeeList() {
    const loadingId = "loading-employees";

    // 2026-04-27：員工列表 10 分鐘快取（資料變更時由 mutation 端 invalidate）。
    // 30 員工 × 反覆重整 = 大量 reads，加快取省下整批。
    const cached = cacheManager.get('employeeList', 'all');
    let data = cached;
    if (!data) {
        try {
            data = await callApifetch({ action: 'getEmployeeList' }, loadingId);
            if (data && data.ok === true) {
                cacheManager.set('employeeList', 'all', data);
            }
        } catch (e) {
            console.error("loadEmployeeList 呼叫流程錯誤:", e);
            return;
        }
    }

    try {
        if (data && data.ok === true) {
            const employees = data.employeesList;
            // allEmployeeList 仍存全部員工資料（給其他模組依 userId 反查名字等用，
            // 例如顯示歷史打卡紀錄裡離職員工的姓名）
            allEmployeeList = employees;

            // Phase 1：合併員工選擇器，只填充唯一的 mgmt select
            // 啟用員工放在最上面；停用/未啟用/已離職員工放進一個 optgroup 並標註狀態，
            // 讓 admin 能在 App 內選取他們並於員工設定頁「重新啟用」（免進 Firestore Console）。
            // 這同時解掉 onboarding 死鎖：verifySession 擋非啟用帳號後，新員工
            // （LINE 首次登入預設「未啟用」）必須能在選單中被選到才有路徑可啟用。
            _adminPopulateEmployeeSelect(employees, adminSelectedUserId || '');
        } else {
            // U-M8：data.message 是後端英文原文，data.code 是代碼，都不能直接顯示
            console.error("載入員工列表時 API 回傳失敗:", data?.code || '');
            showNotification(_errText(data, 'FAILED_TO_LOAD_EMPLOYEES'), "error");
        }
    } catch (e) {
        console.error("loadEmployeeList 呼叫流程錯誤:", e);
    }
}


/**
 * 設置待審核請求區塊的收合/展開功能。
 */
function setupRequestToggle() {
    // 修正：使用全域變數 (來自 state.js 並在 app.js/getDOMElements 中賦值)
    const toggleButton = toggleRequestsBtn;
    const contentDiv = pendingRequestsContent;
    const iconSpan = toggleRequestsIcon; // 假設您在 state.js 中宣告了這些變數

    if (!toggleButton || !contentDiv || !iconSpan) {
        return;
    }

    function toggleCollapse() {
        // ... (收合/展開邏輯與您提供的相同) ...
        contentDiv.classList.toggle('hidden');

        if (contentDiv.classList.contains('hidden')) {
            toggleButton.classList.add('rotate-180');
        } else {
            toggleButton.classList.remove('rotate-180');
        }
        toggleButton.setAttribute('aria-expanded', contentDiv.classList.contains('hidden') ? 'false' : 'true');
    }

    toggleButton.addEventListener('click', toggleCollapse);
}


/** 員工狀態（後端存中文）→ 目前語言 */
function _adminEmployeeStatusLabel(status) {
    const KEY = {
        '啟用': 'STATUS_ENABLED', '停用': 'ADMIN_EMP_STATUS_DISABLED',
        '已離職': 'ADMIN_EMP_STATUS_RESIGNED', '未啟用': 'EMPLOYEE_STATUS_INACTIVE',
    };
    return KEY[status] ? _tt(KEY[status], status) : String(status || '');
}

/**
 * B17：開關要有自己的名稱。UIComponentGenerator 產生的 checkbox 被包在只含
 * 「啟用 / 關閉」文字的 <label> 裡，讀屏只會念「啟用，核取方塊」，聽不出是哪個設定。
 */
function _adminLabelToggle(wrapper, id, labelText) {
    const cb = wrapper.querySelector(`#${id}`);
    if (cb) {
        cb.setAttribute('role', 'switch');
        cb.setAttribute('aria-label', labelText);
    }
    const lab = wrapper.querySelector('.setting-label');
    if (lab) lab.htmlFor = id;
}

/**
 * 重填員工下拉選單（啟用的在上面；停用 / 未啟用 / 已離職放進 optgroup 並標註狀態）。
 * B13：狀態一變就重填，選單上的「（停用）」才會即時出現 / 消失。
 * @param {Array} employees
 * @param {string} [selectedId] 重填後要維持選中的員工
 */
function _adminPopulateEmployeeSelect(employees, selectedId) {
    const activeEmployees = employees.filter((e) => (e.status || '啟用') === '啟用');
    const inactiveEmployees = employees.filter((e) => (e.status || '啟用') !== '啟用');

    // ✅ XSS防護：使用 DOM API 代替 innerHTML
    adminSelectEmployeeMgmt.replaceChildren();
    const mgmtOption0 = document.createElement('option');
    mgmtOption0.value = '';
    mgmtOption0.textContent = t('OPT_SELECT_EMPLOYEE') || '-- 請選擇一位員工 --';
    adminSelectEmployeeMgmt.appendChild(mgmtOption0);

    const optionOf = (employee, withStatus) => {
        const option = document.createElement('option');
        option.value = employee.userId;
        const st = (withStatus && employee.status) ? `（${_adminEmployeeStatusLabel(employee.status)}）` : '';
        option.textContent = `${employee.name} (${employee.userId.substring(0, 8)}...)${st}`;
        return option;
    };
    activeEmployees.forEach((employee) => adminSelectEmployeeMgmt.appendChild(optionOf(employee, false)));

    if (inactiveEmployees.length > 0) {
        const group = document.createElement('optgroup');
        group.label = t('OPTGROUP_INACTIVE_EMPLOYEES') || '停用 / 已離職員工';
        inactiveEmployees.forEach((employee) => group.appendChild(optionOf(employee, true)));
        adminSelectEmployeeMgmt.appendChild(group);
        debugLog(`員工選單：${activeEmployees.length} 位啟用 + ${inactiveEmployees.length} 位停用/離職（可於設定頁重新啟用）`);
    }
    if (selectedId) adminSelectEmployeeMgmt.value = selectedId;
}

/**
 * 畫「員工詳情」：頭像 / 姓名 / 年資・入職・狀態 / 三個開關 / 離職按鈕。
 * B13：選員工、標記離職、切換啟用狀態後都走這裡，一律以員工資料為準重畫，
 * 各處的狀態文字才不會互相打架。不碰薪資表單（避免洗掉還沒存的修改）。
 * @param {object|null} employee
 */
function _adminRenderEmployeeDetail(employee) {
    if (employee) {
        // 修正屬性名稱：src 和您的資料屬性
        mgmtEmployeeName.textContent = employee.name;
        //mgmtEmployeeId.textContent = employee.userId;
        const joinTimeSource = employee.firstLoginTime;
        const naText = t('VALUE_NA') || 'N/A';
        let seniorityText = naText;
        let joinDateText = naText;

        // 防 Invalid Date：缺值或解析失敗均顯示 N/A，不嘗試 toLocaleDateString
        const joinDate = joinTimeSource ? new Date(joinTimeSource) : null;
        const hasValidJoinDate = joinDate && !isNaN(joinDate.getTime());

        if (hasValidJoinDate) {
            // 假設 currentLang 已經定義 (在 state.js 中)
            const formattedDate = joinDate.toLocaleDateString(currentLang, {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            });
            // B29：入職日期只顯示日期（原本連時分秒都印出來）
            joinDateText = formattedDate;
            const today = new Date();

            // 計算總月份數 (更精確的年資計算方法)
            const totalMonths = (today.getFullYear() - joinDate.getFullYear()) * 12 + (today.getMonth() - joinDate.getMonth());

            let years = Math.floor(totalMonths / 12);
            let months = totalMonths % 12;

            // 如果當前日期比入職日期的當月日期早，則月份減一
            if (today.getDate() < joinDate.getDate()) {
                months--;
                if (months < 0) {
                    months += 12;
                    years--;
                }
            }

            seniorityText = '';
            if (years > 0) seniorityText += `${ years } ${ t("YEAR") || '年' } `;
            // 只有當月份 > 0 或者總年資不到一年時才顯示月份
            if (months > 0 || (years === 0 && months === 0)) seniorityText += `${ months } ${ t("MONTH") || '個月' } `;
            seniorityText = seniorityText.trim() || naText;
        }

        // P2-3 優化：動態生成 Info Items
        const infoContainer = document.getElementById('employee-info-container');
        if (infoContainer) {
            infoContainer.replaceChildren();

            // 年資 Info Item
            const seniorityItem = UIComponentGenerator.createInfoItem({
                icon: 'fa-crown',
                label: t('SENIORITY') || '年資',
                value: seniorityText,
                colorScheme: 'yellow',
                i18nKey: 'SENIORITY'
            });
            infoContainer.appendChild(seniorityItem);

            // 入職日期 Info Item
            const joinDateItem = UIComponentGenerator.createInfoItem({
                icon: 'far fa-calendar-alt',
                label: t('JOIN_DATE') || '入職日期',
                value: joinDateText,
                colorScheme: 'blue',
                i18nKey: 'JOIN_DATE'
            });
            infoContainer.appendChild(joinDateItem);

            // 職務狀態 Info Item
            // B10 / B13：不寫死「正式員工」；離職 / 停用 / 未啟用時直接顯示該狀態
            const positionText = (employee.status || '啟用') === '啟用'
                ? (employee.position || _tt('ADMIN_POSITION_REGULAR', '正式員工'))
                : _adminEmployeeStatusLabel(employee.status);
            const positionItem = UIComponentGenerator.createInfoItem({
                icon: 'fa-briefcase',
                label: t('EMPLOYEE_TYPE') || '職務狀態',
                value: positionText,
                colorScheme: 'indigo',
                i18nKey: 'EMPLOYEE_TYPE'
            });
            infoContainer.appendChild(positionItem);
        }

        // B23：沒有頭像（或網址失效）用預設頭像，不要顯示破圖
        const fallbackAvatar = (typeof DEFAULT_AVATAR_SRC !== 'undefined') ? DEFAULT_AVATAR_SRC : '';
        mgmtEmployeeAvatar.onerror = () => {
            mgmtEmployeeAvatar.onerror = null;
            if (fallbackAvatar) mgmtEmployeeAvatar.src = fallbackAvatar;
        };
        mgmtEmployeeAvatar.src = employee.picture || fallbackAvatar;
        mgmtEmployeeAvatar.alt = employee.name || '';

        // P2-3 優化：動態生成 Toggle 設定項
        const settingsContainer = document.getElementById('employee-settings-container');
        if (settingsContainer) {
            settingsContainer.replaceChildren();

            // 管理員權限 Toggle（修：用 isAdmin 取代 position）
            const isCurrentlyAdmin = employee.isAdmin === true || employee.dept === "管理員";
            const adminToggle = UIComponentGenerator.createToggleSetting({
                id: 'toggle-admin',
                label: t('IS_ADMIN') || '管理員權限',
                checked: isCurrentlyAdmin,
                colorScheme: 'yellow',
                statusText: { on: _tt('STATUS_ENABLED', '啟用'), off: _tt('STATUS_DISABLED', '關閉') },
                i18nKey: 'IS_ADMIN',
                onchange: (e) => toggleAdminStatus(currentManagingEmployee.userId, e.target.checked, e.target)
            });
            _adminLabelToggle(adminToggle, 'toggle-admin', t('IS_ADMIN') || '管理員權限');
            settingsContainer.appendChild(adminToggle);

            // 帳號啟用狀態 Toggle
            const activeToggle = UIComponentGenerator.createToggleSetting({
                id: 'toggle-active',
                label: t('ACCOUNT_STATUS') || '帳號啟用狀態',
                checked: employee.status === "啟用",
                colorScheme: 'green',
                statusText: { on: _tt('STATUS_ENABLED', '啟用'), off: _tt('STATUS_DISABLED', '關閉') },
                i18nKey: 'ACCOUNT_STATUS',
                onchange: (e) => toggleAccountStatus(currentManagingEmployee.userId, e.target.checked, e.target)
            });
            _adminLabelToggle(activeToggle, 'toggle-active', t('ACCOUNT_STATUS') || '帳號啟用狀態');
            settingsContainer.appendChild(activeToggle);

            // LINE 漏打卡提醒 Toggle（opt-in：缺值 = 關；員工端也能自己開）
            const reminderToggle = UIComponentGenerator.createToggleSetting({
                id: 'toggle-punch-reminder',
                label: t('PUNCH_REMINDER') || 'LINE 漏打卡提醒',
                checked: employee.punchReminder === true,
                colorScheme: 'blue',
                statusText: { on: _tt('STATUS_ENABLED', '啟用'), off: _tt('STATUS_DISABLED', '關閉') },
                i18nKey: 'PUNCH_REMINDER',
                onchange: (e) => togglePunchReminder(currentManagingEmployee.userId, e.target.checked, e.target)
            });
            _adminLabelToggle(reminderToggle, 'toggle-punch-reminder', t('PUNCH_REMINDER') || 'LINE 漏打卡提醒');
            // E15：停用 / 離職的帳號不會收到提醒 → 開關顯示為關閉且不可操作，並說明原因
            if ((employee.status || '啟用') !== '啟用') {
                const cb = reminderToggle.querySelector('#toggle-punch-reminder');
                if (cb) {
                    cb.checked = false;
                    cb.disabled = true;
                    cb.setAttribute('aria-describedby', 'toggle-punch-reminder-hint');
                }
                const st = reminderToggle.querySelector('#toggle-punch-reminder-status');
                if (st) st.textContent = _tt('STATUS_DISABLED', '關閉');
                const sw = cb && cb.closest('label');
                if (sw) { sw.classList.remove('cursor-pointer'); sw.classList.add('opacity-50', 'cursor-not-allowed'); }
                const hint = document.createElement('p');
                hint.id = 'toggle-punch-reminder-hint';
                hint.className = 'mt-1 px-4 text-xs text-gray-600 dark:text-gray-300';
                hint.setAttribute('data-i18n', 'ADMIN_PUNCH_REMINDER_INACTIVE');
                hint.textContent = _tt('ADMIN_PUNCH_REMINDER_INACTIVE', '帳號已停用或離職，不會發送漏打卡提醒。');
                settingsContainer.appendChild(reminderToggle);
                settingsContainer.appendChild(hint);
            } else {
                settingsContainer.appendChild(reminderToggle);
            }

            // 員工離職按鈕（軟刪除：status='已離職'，attendance 紀錄保留）
            // 已離職員工：顯示「重新啟用」提示；其他：顯示「標記為離職」紅色按鈕
            const resignWrapper = document.createElement('div');
            resignWrapper.className = 'mt-3 pt-3 border-t border-gray-200 dark:border-gray-700';
            if (employee.status === '已離職') {
                const resignedDate = _adminToDateSafe(employee.resignedAt);
                const resignedAt = resignedDate ? resignedDate.toLocaleDateString(currentLang || 'zh-TW') : '';
                // U-L5：硬編中文改走 i18n，{date} 由前端代入（可空）
                const resignedNoticeTpl = _tt(
                    'ADMIN_EMPLOYEE_RESIGNED_NOTICE',
                    '此員工已標記為「已離職」{date}。如需重新啟用，請開啟上方「帳號啟用狀態」。');
                const resignedNotice = resignedNoticeTpl
                    .replace('{date}', resignedAt ? `（${resignedAt}）` : '');
                resignWrapper.innerHTML = DOMPurify.sanitize(
                    `<p class="text-sm text-gray-600 dark:text-gray-400">
                        <i class="fas fa-info-circle mr-1"></i>
                        ${escapeHtml(resignedNotice)}
                    </p>`
                );
            } else {
                const resignBtn = document.createElement('button');
                resignBtn.type = 'button';
                resignBtn.id = 'btn-resign-employee';
                resignBtn.className =
                    'w-full px-4 py-2 text-sm font-medium text-red-700 dark:text-red-300 ' +
                    'bg-red-50 dark:bg-red-900/30 hover:bg-red-100 dark:hover:bg-red-900/50 ' +
                    'border border-red-300 dark:border-red-700 rounded-lg transition';
                resignBtn.innerHTML = DOMPurify.sanitize(
                    `<i class="fas fa-user-slash mr-2"></i>${t('BTN_MARK_RESIGNED')}`);
                resignBtn.addEventListener('click', () =>
                    handleResignEmployee(currentManagingEmployee.userId, employee.name || '')
                );
                resignWrapper.appendChild(resignBtn);
                const hint = document.createElement('p');
                hint.className = 'mt-1 text-xs text-gray-500 dark:text-gray-400';
                hint.textContent = t('HINT_MARK_RESIGNED');
                resignWrapper.appendChild(hint);
            }
            settingsContainer.appendChild(resignWrapper);

            // 更新全域參考（以兼容舊代碼）
            toggleAdmin = document.getElementById('toggle-admin');
            toggleActive = document.getElementById('toggle-active');
        }

        employeeDetailCard.style.display = 'block';
        mgmtPlaceholder.style.display = 'none';

    } else {
        // 處理未選擇或找不到的情況
        employeeDetailCard.style.display = 'none';
        mgmtPlaceholder.style.display = 'block';
    }
}

/**
 * 統一管理員頁面事件的綁定
 */
function initAdminEvents() {
    // Phase 1：合併員工選擇器
    // 一個 select 觸發：員工資料設定卡 + 員工日曆卡 + 後續所有 dashboard 卡
    adminSelectEmployeeMgmt.addEventListener('change', async (e) => {
        const selectedUserId = e.target.value;

        // B15：薪資表單改了還沒存就換員工 → 先問一次；取消就把選單切回原本那位
        const prevUserId = adminSelectedUserId || '';
        if (selectedUserId !== prevUserId && _adminIsSalaryFormDirty()) {
            const leave = await showConfirmDialog(
                t('ADMIN_CONFIRM_DISCARD_SALARY', { name: _adminEmployeeName(prevUserId) }),
                { variant: 'warning' });
            if (!leave) {
                e.target.value = prevUserId;
                return;
            }
        }

        const employee = allEmployeeList.find(emp => emp.userId === selectedUserId);

        // B4：上一位員工的「當日打卡紀錄」卡片（與開著的編輯 / 代補卡彈窗）先收掉
        if (selectedUserId !== prevUserId) _resetAdminDailyRecords();

        // 全域 state（給其他模組用）
        adminSelectedUserId = selectedUserId || null;
        currentManagingEmployee = employee || null;

        // 同步顯示／隱藏員工日曆卡（原本在獨立 handler 內）
        if (selectedUserId) {
            // Phase L2：預熱公司休息時段 cache（fire-and-forget；後續 enrich 取 getCachedBreakTimes()）
            loadBreakTimes().catch((err) => console.error('預熱 breakTimes cache 失敗：', err));

            adminEmployeeCalendarCard.style.display = 'block';
            renderAdminCalendar(selectedUserId, adminCurrentDate).catch((err) =>
                console.error('renderAdminCalendar 失敗：', err)
            );
            // Phase 3：載入並計算當月 KPI
            renderEmployeeKpi(selectedUserId, adminCurrentDate).catch((err) =>
                console.error('renderEmployeeKpi 失敗：', err)
            );
            // Phase 4：載入該員工申請紀錄（預設「待審核」tab）
            renderEmployeeRequestHistory(selectedUserId, '?').catch((err) =>
                console.error('renderEmployeeRequestHistory 失敗：', err)
            );
            // Phase 5：連續上工 + 請假統計
            renderEmployeeStreakAndLeaveStats(selectedUserId, adminCurrentDate).catch((err) =>
                console.error('renderEmployeeStreakAndLeaveStats 失敗：', err)
            );
            // Phase 6：本月打卡紀錄表格
            renderEmployeePunchTable(selectedUserId, adminCurrentDate).catch((err) =>
                console.error('renderEmployeePunchTable 失敗：', err)
            );
        } else {
            adminEmployeeCalendarCard.style.display = 'none';
            renderEmployeeKpi(null);
            renderEmployeeRequestHistory(null);
            renderEmployeeStreakAndLeaveStats(null);
            renderEmployeePunchTable(null);
        }

        _adminRenderEmployeeDetail(employee);
        // Phase L7：填薪資設定表單（只在選員工時填；狀態重畫不重填，以免洗掉未存的修改）
        if (employee) _fillSalaryProfileForm(employee);

        // Phase L0：跨 tab 共用員工選擇 → 同步顯示員工設定內容
        syncEmployeeSettingsVisibility();
    });

    // Y1：重新整理 = 清掉後台快取，重抓目前這位員工、這個月的所有卡片（不動未儲存的薪資表單）
    document.getElementById('admin-refresh-btn')?.addEventListener('click', () => {
        if (!adminSelectedUserId) return;
        _refreshAdminAfterMutation();
        cacheManager.invalidate('reviewRequest');   // 申請紀錄卡有 60 秒快取，一起清
        renderEmployeeRequestHistory(adminSelectedUserId, '?').catch(console.error);
    });

    // 2. 處理月份切換事件
    adminPrevMonthBtn.addEventListener('click', () => {
        adminCurrentDate.setMonth(adminCurrentDate.getMonth() - 1);
        _resetAdminDailyRecords();   // B4：換月份後卡片上的日期已不在畫面上
        if (adminSelectedUserId) {
            renderAdminCalendar(adminSelectedUserId, adminCurrentDate);
            renderEmployeeKpi(adminSelectedUserId, adminCurrentDate).catch(console.error);
            renderEmployeeStreakAndLeaveStats(adminSelectedUserId, adminCurrentDate).catch(console.error);
            renderEmployeePunchTable(adminSelectedUserId, adminCurrentDate).catch(console.error);
        }
    });

    adminNextMonthBtn.addEventListener('click', () => {
        adminCurrentDate.setMonth(adminCurrentDate.getMonth() + 1);
        _resetAdminDailyRecords();   // B4
        if (adminSelectedUserId) {
            renderAdminCalendar(adminSelectedUserId, adminCurrentDate);
            renderEmployeeKpi(adminSelectedUserId, adminCurrentDate).catch(console.error);
            renderEmployeeStreakAndLeaveStats(adminSelectedUserId, adminCurrentDate).catch(console.error);
            renderEmployeePunchTable(adminSelectedUserId, adminCurrentDate).catch(console.error);
        }
    });

    // 3. 設置待審核請求收合功能
    setupRequestToggle();



    // 若新增按鈕為 disabled 時，點擊 wrapper 顯示具體提示（未輸入名稱 / 未取得位置）
    const addWrapper = document.getElementById('add-location-wrapper');
    if (addWrapper) {
        addWrapper.addEventListener('click', (e) => {
            const addBtnEl = document.getElementById('add-location-btn');
            if (!addBtnEl) return;
            if (!addBtnEl.disabled) return;

            const nameEl = document.getElementById('location-name');
            const latEl = document.getElementById('location-lat');
            const lngEl = document.getElementById('location-lng');

            let msg = '';
            if (!nameEl || !nameEl.value.trim()) {
                msg = (typeof t === 'function') ? (t('ADD_LOCATION_NAME_REQUIRED') || '請輸入地點名稱') : '請輸入地點名稱';
            } else if (!latEl || !latEl.value.trim() || !lngEl || !lngEl.value.trim()) {
                msg = (typeof t === 'function') ? (t('ADD_LOCATION_COORDS_REQUIRED') || '請先取得位置或在地圖上點選地點') : '請先取得位置或在地圖上點選地點';
            } else {
                msg = (typeof t === 'function') ? (t('ADD_LOCATION_DISABLED_HINT') || '請檢查欄位') : '請檢查欄位';
            }

            showNotification(msg, 'info');
            e.preventDefault();
            e.stopPropagation();
        });
    }

    // 5. 處理新增打卡地點
    // 🌟 修正點 (問題1.1)：在新增地點前驗證管理員權限
    // 🌟 修正點 (問題8.6)：添加確認對話框
    addLocationBtn.addEventListener('click', async () => {
        const name = locationName.value; // 假設您有宣告 locationName
        const lat = locationLatInput.value;
        const lng = locationLngInput.value;

        if (!name || !lat || !lng) {
            showNotification(t("MSG_FILL_FIELDS_AND_LOCATION"), "error");
            return;
        }

        // 編輯模式：清單「修改」會把 doc id 填進 #editing-location-id，此時改走 updateLocation
        const editingId = _editingLocationId();
        // 修復：取出 radius slider 的值傳給後端（後端已支援，但前端原本沒帶）
        const radiusSliderEl = document.getElementById('location-radius-slider');
        const radiusVal = radiusSliderEl ? Number(radiusSliderEl.value) || 100 : 100;

        // B25：確認框先出來（原本要等 checkSession 來回一趟才出現，按了像沒反應）；
        // B24：確認框寫出打卡範圍，半徑設錯當場看得到。
        const confirmMsg = editingId
            ? t('ADMIN_CONFIRM_UPDATE_LOCATION', { name: name, radius: radiusVal })
            : t('ADMIN_CONFIRM_ADD_LOCATION', { name: name, radius: radiusVal });
        const confirmed = await showConfirmDialog(confirmMsg);

        if (!confirmed) {
            return; // 用戶取消操作
        }

        // 權限驗證放在確認之後（後端仍會再擋一次，這裡只是提早給明確訊息）
        const isAdmin = await verifyAdminPermission();
        if (!isAdmin) {
            if (typeof notifyAdminDenied === 'function') notifyAdminDenied(); else showNotification(t('ERR_NO_PERMISSION'), 'error');
            return;
        }

        try {
            const payload = {
                action: editingId ? 'updateLocation' : 'addLocation',
                name: name,
                lat: encodeURIComponent(lat),
                lng: encodeURIComponent(lng),
                radius: radiusVal,
            };
            if (editingId) payload.id = editingId;
            const res = await callApifetch(payload);
            if (res.ok) {
                showNotification(t(editingId ? "MSG_LOCATION_UPDATED" : "MSG_LOCATION_ADDED"), "success");
                resetLocationForm();
                refreshLocationsEverywhere();
            } else {
                // U-M8：MSG_ADD_LOCATION_FAILED 帶 {msg} 佔位，接後端原文會露出英文碼
                showNotification(
                    _errText(res, editingId ? 'MSG_UPDATE_LOCATION_FAILED_GENERIC' : 'MSG_ADD_LOCATION_FAILED_GENERIC'),
                    "error");
            }
        } catch (err) {
            console.error(err);
        }
    });

    const cancelEditBtn = document.getElementById('cancel-edit-location-btn');
    if (cancelEditBtn) cancelEditBtn.addEventListener('click', resetLocationForm);
    // 地點清單的「修改 / 刪除」按鈕走事件委派（清單會重畫）
    const locationListEl = document.getElementById('location-list');
    if (locationListEl) {
        locationListEl.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-loc-action]');
            if (!btn) return;
            const loc = _locationListCache.find((l) => l.id === btn.dataset.locId);
            if (!loc) return;
            if (btn.dataset.locAction === 'edit') startEditLocation(loc);
            else if (btn.dataset.locAction === 'delete') deleteLocationById(loc).catch(console.error);
        });
    }

    // 註冊月薪收折與匯出功能（確保 DOM 元素已存在）
    setupAdminExport();
    setupTestNotificationButton();
    setupBreakTimesEditor();
    // Phase L0：員工設定 sub-tab 切換
    setupEmployeeSettingTabs();
    // Phase L5 add-on：勞基法工時詳細「計算說明」彈窗
    setupKpiLaborHelpModal();
    // Phase L7：員工薪資設定表單事件
    setupSalaryProfileForm();
    // Phase M3：詳細薪資 Excel 匯出
    setupDetailedPayrollExport();
}

// F-L1（2026-09-09）：移除 ensureWeeklyChartLoaded()。
// 原本用 fetch + indirect eval `(0, eval)(txt)` 在 global scope 重跑
// weekly-chart.js，補 vite dev mode 偶發沒掛上 window.renderWeeklyChart 的問題。
// 移除理由：
//   1. 正式環境 CSP 沒有 'unsafe-eval'，這段從來不會成功執行；
//   2. `?_ensure=<timestamp>` 每次都是新 URL，會在 Service Worker 快取塞進
//      無上限的同檔副本；
//   3. 部署是直接推根目錄、不走 vite build，dev mode 的那個 bug 不影響上線。
// 真的遇到 dev mode 沒掛上時，重新整理即可（index.html 的 <script defer> 會載）。

// ===================================
// #region 員工帳號狀態：管理員權限 / 帳號啟用 toggle
// ===================================

/**
 * 通用 toggle handler：呼叫 setEmployeeStatus，失敗時 rollback checkbox
 * @param {string} userId
 * @param {'isAdmin'|'active'} field
 * @param {boolean} value 新值
 * @param {HTMLInputElement} checkbox 來源 checkbox（用於 rollback 與暫時 disable）
 * @param {object} updates 成功後要套回 currentManagingEmployee 的 patch
 */
async function _setEmployeeStatusField(userId, field, value, checkbox, updates, confirmMsg) {
    if (!userId) {
        _adminRollbackToggle(checkbox, !value);
        return;
    }
    // 授權/停用是敏感操作 → 二次確認；取消則還原開關
    if (confirmMsg) {
        const ok = await showConfirmDialog(confirmMsg);
        if (!ok) {
            _adminRollbackToggle(checkbox, !value);
            return;
        }
    }
    if (checkbox) checkbox.disabled = true;
    try {
        const res = await callApifetch({
            action: 'setEmployeeStatus',
            userId,
            field,
            value,
        });
        if (res && res.ok) {
            // 同步本地 state（避免下次切員工時顯示舊值）
            if (currentManagingEmployee && currentManagingEmployee.userId === userId) {
                Object.assign(currentManagingEmployee, updates);
            }
            const emp = (allEmployeeList || []).find((e) => e && e.userId === userId);
            if (emp) Object.assign(emp, updates);
            // 員工列表已變更，清快取讓下次 loadEmployeeList 重新拿
            cacheManager.invalidate('employeeList');
            showNotification(t('MSG_EMPLOYEE_STATUS_UPDATED') || '更新成功', 'success');
            // B13：啟用狀態變了 → 下拉選單的「（停用）」、職務狀態、離職提示 / 離職鈕都要跟著變
            if (field === 'active') _adminRerenderEmployeeStatusUI(userId);
        } else {
            showNotification(_errText(res, 'MSG_EMPLOYEE_STATUS_UPDATE_FAILED'), 'error');
            _adminRollbackToggle(checkbox, !value);
        }
    } catch (err) {
        console.error('setEmployeeStatus 失敗：', err);
        showNotification(t('NETWORK_ERROR') || '網路錯誤', 'error');
        _adminRollbackToggle(checkbox, !value);
    } finally {
        if (checkbox) checkbox.disabled = false;
    }
}

/**
 * B13：開關還原時，旁邊的「啟用 / 關閉」文字要一起還原
 * （那段文字只在 change 事件更新，直接改 checked 不會觸發）。
 */
function _adminRollbackToggle(checkbox, checked) {
    if (!checkbox) return;
    checkbox.checked = checked;
    const statusEl = document.getElementById(`${checkbox.id}-status`);
    if (statusEl) statusEl.textContent = checked ? _tt('STATUS_ENABLED', '啟用') : _tt('STATUS_DISABLED', '關閉');
}

/**
 * B13：員工啟用 / 離職狀態改變後，以員工資料為準重畫所有顯示狀態的地方
 * （下拉選單標註、職務狀態、三個開關、離職提示或離職鈕）。不重抓月曆、不動薪資表單。
 */
function _adminRerenderEmployeeStatusUI(userId) {
    _adminPopulateEmployeeSelect(allEmployeeList || [], adminSelectedUserId || '');
    if (adminSelectedUserId !== userId) return;
    const emp = (allEmployeeList || []).find((e) => e && e.userId === userId) || currentManagingEmployee;
    _adminRenderEmployeeDetail(emp);
}

/**
 * 切換管理員權限
 */
async function toggleAdminStatus(userId, value, checkbox) {
    // B24：確認框寫出是哪一位（原本只寫「此員工」）
    const name = _adminEmployeeName(userId);
    const confirmMsg = value
        ? t('ADMIN_CONFIRM_GRANT_ADMIN', { name })
        : t('ADMIN_CONFIRM_REVOKE_ADMIN', { name });
    return _setEmployeeStatusField(userId, 'isAdmin', value, checkbox, {
        isAdmin: value,
        dept: value ? '管理員' : '一般員工',
    }, confirmMsg);
}

/**
 * 切換帳號啟用狀態
 */
async function toggleAccountStatus(userId, value, checkbox) {
    // E9：確認框寫出是哪一位（原本只寫「此帳號」）
    const name = _adminEmployeeName(userId);
    const confirmMsg = value
        ? t('ADMIN_CONFIRM_ENABLE_ACCOUNT', { name })
        : t('ADMIN_CONFIRM_DISABLE_ACCOUNT', { name });
    // 重新啟用會清掉離職日（後端同步清 resignedAt）
    const updates = value ? { status: '啟用', resignedAt: null } : { status: '停用' };
    return _setEmployeeStatusField(userId, 'active', value, checkbox, updates, confirmMsg);
}

/**
 * 切換 LINE 漏打卡提醒（不需二次確認）
 */
async function togglePunchReminder(userId, value, checkbox) {
    return _setEmployeeStatusField(userId, 'punchReminder', value, checkbox, {
        punchReminder: value,
    });
}

/**
 * 標記員工離職（軟刪除）
 *   - status='已離職'，attendance 紀錄保留
 *   - 雙重確認，操作不可一鍵還原（要重新啟用須改 active=true）
 */
async function handleResignEmployee(userId, employeeName) {
    if (!userId) return;
    const name = employeeName || userId.slice(0, 8);
    // U-L5：五點清單全部走 i18n（{name} 由此代入）
    const confirmMsg = _tt(
        'ADMIN_CONFIRM_RESIGN',
        '確定將「{name}」標記為離職？\n\n離職後：\n' +
        '• 員工無法登入打卡\n' +
        '• 不會收到 LINE 漏打卡提醒\n' +
        '• 出勤紀錄保留（勞基法要求 5 年）\n' +
        '• 可由管理員重新啟用'
    ).replace('{name}', name);
    const ok = typeof showConfirmDialog === 'function'
        ? await showConfirmDialog(confirmMsg, { variant: 'danger' })
        : window.confirm(confirmMsg);
    if (!ok) return;

    try {
        const res = await callApifetch({
            action: 'setEmployeeStatus',
            userId,
            field: 'resign',
            value: true,
        });
        if (res && res.ok) {
            // 同步本地 state
            if (currentManagingEmployee && currentManagingEmployee.userId === userId) {
                currentManagingEmployee.status = '已離職';
                currentManagingEmployee.resignedAt = new Date();
            }
            const emp = (allEmployeeList || []).find((e) => e && e.userId === userId);
            if (emp) {
                emp.status = '已離職';
                emp.resignedAt = new Date();
            }
            cacheManager.invalidate('employeeList');
            showNotification(t('MSG_EMPLOYEE_RESIGNED', { name }), 'success');
            // B13：重畫所有顯示狀態的地方（下拉標註、職務狀態、開關、離職提示）
            _adminRerenderEmployeeStatusUI(userId);
        } else {
            showNotification(_errText(res, 'MSG_RESIGN_FAILED'), 'error');
        }
    } catch (err) {
        console.error('handleResignEmployee 失敗：', err);
        showNotification(t('NETWORK_ERROR') || '網路錯誤', 'error');
    }
}

if (typeof window !== 'undefined') {
    window.toggleAdminStatus = toggleAdminStatus;
    window.toggleAccountStatus = toggleAccountStatus;
    window.togglePunchReminder = togglePunchReminder;
    window.handleResignEmployee = handleResignEmployee;
}

// #endregion
// ===================================

// ===================================
// #region Phase L7：員工薪資與勞保設定
// ===================================

// 勞基法常數統一定義在 js/labor-hours.js 的 LABOR_CONSTANTS（單一來源）。
// 這裡只取別名，數值本身不在 admin.js 維護 —— 過去兩檔各寫一份，
// 調基本工資或倍率時很容易只改一邊，Excel 薪資就靜默算錯。
// labor-hours.js 在 index.html 早於 admin.js 載入，取用時必定已存在。
const LABOR = (typeof LABOR_CONSTANTS !== 'undefined')
    ? LABOR_CONSTANTS
    : (typeof window !== 'undefined' ? window.LABOR_CONSTANTS : undefined);
// 基本工資每年不同：一律問 labor-hours.js 的 laborYearConfig()（省略年度 = 今年）
const _minWage = () => window.laborYearConfig();

/**
 * 切換薪資制度顯示（monthly / hourly）
 */
function _setSalaryTypeUI(type) {
    const monthlyBlock = document.getElementById('salary-monthly-block');
    const hourlyBlock = document.getElementById('salary-hourly-block');
    if (!monthlyBlock || !hourlyBlock) return;
    if (type === 'hourly') {
        monthlyBlock.style.display = 'none';
        hourlyBlock.style.display = 'block';
    } else {
        monthlyBlock.style.display = 'block';
        hourlyBlock.style.display = 'none';
    }
}

/**
 * 國籍切換時更新勞退提繳的 UI 鎖定狀態
 *   - 外籍：強制 hasLaborPension=false、disable checkbox 與自提率
 *   - 台灣：解除 disable
 */
function _applyNationalityUI(nationality) {
    const isForeign = nationality === 'foreign';
    const pensionOn = document.getElementById('salary-pension-on');
    const pensionRate = document.getElementById('salary-pension-rate');
    if (pensionOn) {
        if (isForeign) {
            pensionOn.checked = false;
            pensionOn.disabled = true;
        } else {
            pensionOn.disabled = false;
        }
    }
    if (pensionRate) {
        if (isForeign) {
            pensionRate.value = 0;
            pensionRate.disabled = true;
        } else {
            pensionRate.disabled = false;
        }
    }
}

/**
 * 用 LABOR_INSURANCE_GRADES 填等級下拉
 */
function _populateGradeOptions() {
    const sel = document.getElementById('salary-grade-select');
    if (!sel || sel.options.length > 1) return; // 已填過跳過
    // 選項顯示「今年」的官方分級表；value 放投保金額（存檔時再換成等級代碼）
    window.laborGradesForYear().forEach((g) => {
        const opt = document.createElement('option');
        opt.value = String(g.salary);
        opt.textContent = t('LABOR_GRADE_OPTION', { grade: g.grade, salary: g.salary.toLocaleString() });
        sel.appendChild(opt);
    });
}

/**
 * 即時換算：月薪 → 時薪、警告基本工資、扣繳預覽
 */
function _refreshSalaryPreview() {
    const isMonthly = document.getElementById('salary-type-monthly')?.checked;
    const monthlyInput = document.getElementById('salary-monthly-input');
    const hourlyInput = document.getElementById('salary-hourly-input');
    const gradeSel = document.getElementById('salary-grade-select');
    const autoChk = document.getElementById('salary-grade-auto');
    const pensionOn = document.getElementById('salary-pension-on');
    const pensionRateInput = document.getElementById('salary-pension-rate');
    const previewLaborEl = document.getElementById('salary-preview-labor');
    const previewHealthEl = document.getElementById('salary-preview-health');
    const previewPensionEl = document.getElementById('salary-preview-pension');
    const previewTotalEl = document.getElementById('salary-preview-total');
    const previewHourlyEl = document.getElementById('salary-hourly-preview');
    const minWageWarn = document.getElementById('salary-min-wage-warn');

    // 月薪 → 時薪換算
    let monthlyVal = 0;
    if (isMonthly && monthlyInput) {
        monthlyVal = Number(monthlyInput.value) || 0;
        const hourly = (typeof window.monthlyToHourly === 'function')
            ? window.monthlyToHourly(monthlyVal)
            : Math.round(monthlyVal / LABOR.HOURLY_DIVISOR);
        if (previewHourlyEl) {
            previewHourlyEl.textContent = hourly > 0 ? t('LABOR_HOURLY_UNIT', { hourly }) : '--';
        }
        if (minWageWarn) {
            minWageWarn.style.display = (monthlyVal > 0 && monthlyVal < _minWage().minMonthly) ? 'block' : 'none';
        }
    }

    // 基本工資文字帶年度與金額（不能用 data-i18n，會被原樣蓋成 {year}）；明年數字已公告就一併顯示
    const mw = _minWage();
    const nextMw = window.laborYearConfig(mw.year + 1);
    const _setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    _setText('salary-min-wage-warn-text', t('LABOR_BELOW_MIN_WAGE', { year: mw.year, wage: mw.minMonthly.toLocaleString() }));
    _setText('salary-min-hourly-warn-text', t('LABOR_BELOW_MIN_HOURLY', { year: mw.year, wage: mw.minHourly }));
    _setText('salary-hourly-min-hint', [mw, nextMw]
        .filter((c, i) => i === 0 || c.year !== mw.year)
        .map((c) => t('LABOR_HOURLY_MIN_HINT', { year: c.year, wage: c.minHourly })).join(' ／ '));
    const hourlyWarn = document.getElementById('salary-min-hourly-warn');
    if (hourlyWarn) {
        const hv = Number(hourlyInput?.value) || 0;
        hourlyWarn.style.display = (!isMonthly && hv > 0 && hv < mw.minHourly) ? 'block' : 'none';
    }

    // 自動推算等級：只負責填預設值，select 永遠保持可手動覆寫。
    // （之前 auto 勾選會 disable select，導致月薪 > 29500 時無法手動選回 grade 1。
    //  系統不該幫使用者鎖死合法/非合法的選擇，由使用者自負責任。）
    if (isMonthly && autoChk?.checked && monthlyVal > 0 && typeof window.inferGradeFromSalary === 'function') {
        const inferred = window.inferGradeFromSalary(monthlyVal);
        if (inferred && gradeSel) {
            gradeSel.value = String(inferred.salary);
        }
    }
    if (gradeSel) gradeSel.disabled = false;

    // 扣繳預覽：自訂投保薪資 > 0 時優先使用，否則用分級表
    const customInsured = Math.max(0, Number(document.getElementById('salary-insured-custom-input')?.value) || 0);
    const insuredSalary = customInsured > 0 ? customInsured : (Number(gradeSel?.value) || 0);
    const pensionRate = pensionOn?.checked ? (Number(pensionRateInput?.value) || 0) : 0;

    const housingDed = Math.max(0, Number(document.getElementById('salary-housing-input')?.value) || 0);
    const taxRate = Math.max(0, Math.min(30, Number(document.getElementById('salary-tax-rate-input')?.value) || 0));
    const previewHousingEl = document.getElementById('salary-preview-housing');
    const previewTaxEl = document.getElementById('salary-preview-tax');

    if (insuredSalary > 0 && typeof window.calcEmployeeDeductions === 'function') {
        // 國籍從 form radio 取（外籍勞保費率較低 11.5% vs 本國 12.5%）
        const nationality = document.getElementById('nationality-foreign')?.checked
            ? 'foreign' : 'taiwanese';
        const ded = window.calcEmployeeDeductions(insuredSalary, pensionRate, { nationality });
        // 所得稅以「月薪」估，避免每月加班費浮動讓預覽不穩；實際匯出會用該月應發總額算
        const taxEstimate = Math.round(monthlyVal * (taxRate / 100));
        const totalWithExtras = ded.total + housingDed + taxEstimate;
        if (previewLaborEl) previewLaborEl.textContent = ded.labor.toLocaleString();
        if (previewHealthEl) previewHealthEl.textContent = ded.health.toLocaleString();
        if (previewPensionEl) previewPensionEl.textContent = ded.pension.toLocaleString();
        if (previewHousingEl) previewHousingEl.textContent = housingDed.toLocaleString();
        if (previewTaxEl) previewTaxEl.textContent = taxEstimate.toLocaleString();
        if (previewTotalEl) previewTotalEl.textContent = totalWithExtras.toLocaleString();
    } else {
        [previewLaborEl, previewHealthEl, previewPensionEl, previewHousingEl, previewTaxEl, previewTotalEl].forEach((el) => {
            if (el) el.textContent = '--';
        });
    }

    // 啟停勞退率輸入
    if (pensionRateInput) pensionRateInput.disabled = !pensionOn?.checked;
}

/**
 * 點員工 → 把該員工的 salary profile 填入 form
 */
function _fillSalaryProfileForm(employee) {
    if (!employee) return;
    _populateGradeOptions();

    // 國籍：預設台灣，外籍會自動鎖定勞退
    const nationality = employee.nationality || 'taiwanese';
    const natTw = document.getElementById('nationality-taiwanese');
    const natFg = document.getElementById('nationality-foreign');
    if (natTw) natTw.checked = (nationality === 'taiwanese');
    if (natFg) natFg.checked = (nationality === 'foreign');

    const type = employee.salaryType || 'monthly';
    const monthlyInput = document.getElementById('salary-type-monthly');
    const hourlyInput = document.getElementById('salary-type-hourly');
    if (monthlyInput) monthlyInput.checked = (type === 'monthly');
    if (hourlyInput) hourlyInput.checked = (type === 'hourly');
    _setSalaryTypeUI(type);

    const monthlyEl = document.getElementById('salary-monthly-input');
    const hourlyEl = document.getElementById('salary-hourly-input');
    if (monthlyEl) monthlyEl.value = employee.monthlySalary || '';
    if (hourlyEl) hourlyEl.value = employee.hourlyRate || '';

    const gradeSel = document.getElementById('salary-grade-select');
    // 存的是等級代碼 → 換成今年的投保金額來選（選單 value 是金額）
    if (gradeSel) gradeSel.value = employee.laborInsuranceGrade != null ? String(window.insuredSalaryForGrade(employee.laborInsuranceGrade)) : '';

    const autoChk = document.getElementById('salary-grade-auto');
    if (autoChk) autoChk.checked = false; // 預設不自動

    const pensionOn = document.getElementById('salary-pension-on');
    if (pensionOn) {
        // 外籍員工：強制關閉勞退；台灣員工：依現有 hasLaborPension（預設 true）
        pensionOn.checked = (nationality === 'foreign')
            ? false
            : (employee.hasLaborPension !== false);
    }

    const pensionRate = document.getElementById('salary-pension-rate');
    if (pensionRate) pensionRate.value = employee.laborPensionRate || 0;

    // 套用國籍對應的 UI 鎖定狀態
    _applyNationalityUI(nationality);

    const housingEl = document.getElementById('salary-housing-input');
    if (housingEl) housingEl.value = employee.housingExpense || 0;

    const taxRateEl = document.getElementById('salary-tax-rate-input');
    if (taxRateEl) taxRateEl.value = employee.incomeTaxRate || 0;

    const customInsuredEl = document.getElementById('salary-insured-custom-input');
    if (customInsuredEl) customInsuredEl.value = employee.customInsuredSalary || 0;

    _refreshSalaryPreview();
    _adminSalaryFormBaseline = _adminSalaryFormSnapshot();   // B15：之後跟這份比，就知道有沒有未存的修改
}

/** B15：薪資表單目前的內容（所有欄位的值 / 勾選狀態）串成字串，用來比對是否改過 */
let _adminSalaryFormBaseline = null;
function _adminSalaryFormSnapshot() {
    const form = document.getElementById('form-salary-profile');
    if (!form) return '';
    return Array.from(form.querySelectorAll('input, select'))
        .map((el) => `${el.id}=${(el.type === 'checkbox' || el.type === 'radio') ? el.checked : el.value}`)
        .join('|');
}
/**
 * E14：薪資表單有未存修改時，離開前先問一次。
 * 確定離開 → 表單還原成已儲存的內容（不留著看起來像存過的數字）。
 * @returns {Promise<boolean>} true = 可以離開
 */
async function _adminConfirmLeaveSalary() {
    if (!_adminIsSalaryFormDirty()) return true;
    const leave = await showConfirmDialog(
        t('ADMIN_CONFIRM_LEAVE_SALARY', { name: _adminEmployeeName(adminSelectedUserId) }),
        { variant: 'warning' });
    if (leave && currentManagingEmployee) _fillSalaryProfileForm(currentManagingEmployee);
    return !!leave;
}
function _adminIsSalaryFormDirty() {
    return _adminSalaryFormBaseline !== null && !!adminSelectedUserId && _adminSalaryFormSnapshot() !== _adminSalaryFormBaseline;
}

/**
 * 表單提交：呼叫 setEmployeeSalaryProfile
 */
async function handleSalaryProfileSubmit(e) {
    e.preventDefault();
    if (!adminSelectedUserId) {
        showNotification(t('MSG_PLEASE_SELECT_EMPLOYEE_ALERT') || '請先選擇員工', 'error');
        return false;
    }
    const isMonthly = document.getElementById('salary-type-monthly')?.checked;
    const monthly = Number(document.getElementById('salary-monthly-input')?.value) || 0;
    const hourlyVal = Number(document.getElementById('salary-hourly-input')?.value) || 0;
    const mw = _minWage();
    if (isMonthly && monthly > 0 && monthly < mw.minMonthly) {
        showNotification(t('LABOR_BELOW_MIN_WAGE', { year: mw.year, wage: mw.minMonthly.toLocaleString() }), 'error');
        return false;
    }
    if (!isMonthly && hourlyVal > 0 && hourlyVal < mw.minHourly) {
        showNotification(t('LABOR_BELOW_MIN_HOURLY', { year: mw.year, wage: mw.minHourly }), 'error');
        return false;
    }

    const isForeign = !!document.getElementById('nationality-foreign')?.checked;
    const nationality = isForeign ? 'foreign' : 'taiwanese';
    // 外籍員工強制 hasLaborPension=false（即使前端 UI checkbox 因 disabled 沒去 uncheck）
    const hasLaborPension = isForeign
        ? false
        : !!document.getElementById('salary-pension-on')?.checked;

    const payload = {
        action: 'setEmployeeSalaryProfile',
        userId: adminSelectedUserId,
        nationality,
        salaryType: isMonthly ? 'monthly' : 'hourly',
        monthlySalary: monthly,
        hourlyRate: hourlyVal,
        hasLaborPension,
        laborPensionRate: hasLaborPension
            ? Number(document.getElementById('salary-pension-rate')?.value) || 0
            : 0,
        housingExpense: Math.max(0, Number(document.getElementById('salary-housing-input')?.value) || 0),
        incomeTaxRate: Math.max(0, Math.min(30, Number(document.getElementById('salary-tax-rate-input')?.value) || 0)),
        customInsuredSalary: Math.max(0, Number(document.getElementById('salary-insured-custom-input')?.value) || 0),
    };
    // 選單 value 是投保金額 → 換回等級代碼。金額沒變就沿用原代碼：
    // 否則一月重存一次，29,500 的人會被改成 30,300 的代碼，補匯出十二月薪資就多扣。
    const insuredPick = Number(document.getElementById('salary-grade-select')?.value) || 0;
    if (insuredPick > 0) {
        const oldCode = currentManagingEmployee?.laborInsuranceGrade;
        payload.laborInsuranceGrade = (oldCode != null && window.insuredSalaryForGrade(oldCode) === insuredPick)
            ? Number(oldCode)
            : window.gradeCodeForSalary(insuredPick);
    }

    const submitBtn = document.getElementById('salary-submit-btn');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = t('LOADING') || '處理中...';
    }
    try {
        const res = await callApifetch(payload);
        if (res && res.ok) {
            showNotification(t('MSG_SALARY_SAVED') || '薪資設定已儲存', 'success');
            // 同步更新 currentManagingEmployee（之後切員工再切回來會看到新值）
            // ⚠️ allEmployeeList 與 currentManagingEmployee 共用同一物件參考，
            //    這裡 mutate 會同步改 allEmployeeList[i]，避免切員工讀到舊值
            if (currentManagingEmployee) {
                Object.assign(currentManagingEmployee, {
                    nationality: payload.nationality,
                    salaryType: payload.salaryType,
                    monthlySalary: payload.monthlySalary,
                    hourlyRate: payload.hourlyRate,
                    laborInsuranceGrade: payload.laborInsuranceGrade ?? currentManagingEmployee.laborInsuranceGrade,
                    hasLaborPension: payload.hasLaborPension,
                    laborPensionRate: payload.laborPensionRate,
                    housingExpense: payload.housingExpense,
                    incomeTaxRate: payload.incomeTaxRate,
                    customInsuredSalary: payload.customInsuredSalary,
                });
            }
            // 員工列表已變更，清快取讓下次 loadEmployeeList 重新拿
            cacheManager.invalidate('employeeList');
            _adminSalaryFormBaseline = _adminSalaryFormSnapshot();   // B15：存好了，不算未存修改
            // 重 render KPI（會顯示新的估算月薪）
            renderEmployeeKpi(adminSelectedUserId, adminCurrentDate).catch(console.error);
        } else {
            showNotification(_errText(res, 'MSG_SALARY_SAVE_FAILED'), 'error');
        }
    } catch (err) {
        console.error('handleSalaryProfileSubmit 失敗：', err);
        showNotification(t('NETWORK_ERROR') || '網路錯誤', 'error');
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = t('BTN_SAVE_SALARY') || '儲存薪資設定';
        }
    }
    return false;
}

/**
 * 綁 form 內各輸入的 input/change 事件 → 即時換算
 */
function setupSalaryProfileForm() {
    const form = document.getElementById('form-salary-profile');
    if (!form || form.dataset.bound === '1') return;
    form.dataset.bound = '1';

    _populateGradeOptions();

    const fields = [
        'nationality-taiwanese', 'nationality-foreign',
        'salary-type-monthly', 'salary-type-hourly',
        'salary-monthly-input', 'salary-hourly-input',
        'salary-grade-select', 'salary-grade-auto',
        'salary-insured-custom-input',
        'salary-pension-on', 'salary-pension-rate',
        'salary-housing-input', 'salary-tax-rate-input',
    ];
    fields.forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        const evt = (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio'))
            ? 'change'
            : (el.tagName === 'SELECT' ? 'change' : 'input');
        el.addEventListener(evt, () => {
            if (id === 'salary-type-monthly' || id === 'salary-type-hourly') {
                _setSalaryTypeUI(document.getElementById('salary-type-monthly')?.checked ? 'monthly' : 'hourly');
            }
            if (id === 'nationality-taiwanese' || id === 'nationality-foreign') {
                const nat = document.getElementById('nationality-foreign')?.checked ? 'foreign' : 'taiwanese';
                _applyNationalityUI(nat);
            }
            _refreshSalaryPreview();
        });
    });
}

if (typeof window !== 'undefined') {
    window.handleSalaryProfileSubmit = handleSalaryProfileSubmit;
    window.setupSalaryProfileForm = setupSalaryProfileForm;
}

// #endregion
// ===================================

/**
 * Phase L5 add-on：勞基法工時詳細的「計算說明」modal
 *  - 點 summary 內 ❓ 按鈕 → 不觸發 details toggle，彈出 modal
 *  - 點背景 / 關閉鈕 / ESC → 關閉
 *  - 內容多段落，從 i18n 取（含計算公式）
 */
function setupKpiLaborHelpModal() {
    const helpBtn = document.getElementById('kpi-labor-help-btn');
    const modal = document.getElementById('kpi-labor-help-modal');
    const closeBtn = document.getElementById('kpi-labor-help-close-btn');
    const okBtn = document.getElementById('kpi-labor-help-ok-btn');
    const body = document.getElementById('kpi-labor-help-body');
    if (!helpBtn || !modal || !closeBtn || !okBtn || !body) return;

    // 計算說明內容用一個 i18n key 帶 markdown-like 區段，
    // 由 JS 渲染為段落。維持 i18n 友善（單 key 多行）。
    const sections = [
        { titleKey: 'LABOR_HELP_RULE_DAYKIND', bodyKey: 'LABOR_HELP_RULE_DAYKIND_BODY' },
        { titleKey: 'LABOR_HELP_RULE_NET',     bodyKey: 'LABOR_HELP_RULE_NET_BODY' },
        { titleKey: 'LABOR_HELP_RULE_PLAIN',   bodyKey: 'LABOR_HELP_RULE_PLAIN_BODY' },
        { titleKey: 'LABOR_HELP_RULE_REST',    bodyKey: 'LABOR_HELP_RULE_REST_BODY' },
        { titleKey: 'LABOR_HELP_RULE_PUBLIC',  bodyKey: 'LABOR_HELP_RULE_PUBLIC_BODY' },
        { titleKey: 'LABOR_HELP_RULE_REGULAR', bodyKey: 'LABOR_HELP_RULE_REGULAR_BODY' },
        { titleKey: 'LABOR_HELP_RULE_EQUIV',   bodyKey: 'LABOR_HELP_RULE_EQUIV_BODY' },
    ];

    const renderBody = () => {
        body.innerHTML = sections.map((s) => `
            <div>
                <h4 class="text-sm font-semibold text-indigo-700 dark:text-indigo-300 mb-1"
                    data-i18n="${s.titleKey}">${t(s.titleKey)}</h4>
                <p class="text-xs sm:text-sm" style="white-space: pre-line;"
                    data-i18n="${s.bodyKey}">${t(s.bodyKey)}</p>
            </div>
        `).join('');
        renderTranslations(body);
    };

    // U-M12：開啟時把焦點移進 modal、Esc 可關、關閉後焦點還原。
    // 每次 open 重新掛（attachModalA11y 會在它回傳的 close 裡自行解除監聽）。
    const hide = () => { modal.style.display = 'none'; };
    let wrappedClose = null;
    const close = () => {
        const fn = wrappedClose || hide;
        wrappedClose = null;
        fn();
    };
    const open = () => {
        renderBody();
        modal.style.display = 'flex';
        wrappedClose = (typeof attachModalA11y === 'function')
            ? attachModalA11y(modal, hide, { initialFocus: '#kpi-labor-help-ok-btn' })
            : hide;
    };

    helpBtn.addEventListener('click', (e) => {
        // 阻止 details toggle（summary 內按鈕點擊會冒泡觸發 details 開關）
        e.preventDefault();
        e.stopPropagation();
        open();
    });
    closeBtn.addEventListener('click', close);
    okBtn.addEventListener('click', close);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) close();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal.style.display === 'flex') close();
    });
}

/**
 * 管理員儀表板的總啟動函式 (供 app.js 呼叫)
 * 🌟 修正點 (問題1.1)：在載入前驗證管理員權限
 */
async function loadAdminDashboard() {
    // 🌟 新增驗證：確保用戶真的有管理員權限
    const isAdmin = await verifyAdminPermission();
    if (!isAdmin) {
        console.error("非管理員用戶嘗試訪問管理員儀表板");
        if (typeof notifyAdminDenied === 'function') notifyAdminDenied(); else showNotification(t('ERR_NO_PERMISSION'), 'error');
        // 隱藏管理員 Tab
        const tabAdminBtn = document.getElementById('tab-admin-btn');
        if (tabAdminBtn) tabAdminBtn.style.display = 'none';
        return;
    }

    // 確保 adminEventsBound 在 state.js 中被宣告為 let adminEventsBound = false;
    if (!adminEventsBound) {
        initAdminEvents();
        adminEventsBound = true;
    }

    // 1. 載入員工列表並填充下拉選單
    await loadEmployeeList();

    // 2. 載入待審核請求
    await fetchAndRenderReviewRequests();
}
// #endregion

// ===================================
// #region 4.5 打卡地點清單（修改 / 刪除）
// ===================================
//
// 流程：
//   loadLocationList() → getLocations → renderLocationList()
//   「修改」→ startEditLocation(loc)：把 name/lat/lng/radius 填進上方表單、地圖放標記、
//            #editing-location-id 記 doc id，送出鍵改走 updateLocation
//   「刪除」→ deleteLocationById(loc)：危險色確認框 → deleteLocation
//   成功後 refreshLocationsEverywhere()：清單 + 員工端地圖一起重畫

let _locationListCache = [];

function _editingLocationId() {
    const el = document.getElementById('editing-location-id');
    return el ? el.value.trim() : '';
}

/** 表單回到「新增」模式並清空欄位 */
function resetLocationForm() {
    const idEl = document.getElementById('editing-location-id');
    if (idEl) idEl.value = '';
    const nameEl = document.getElementById('location-name');
    const latEl = document.getElementById('location-lat');
    const lngEl = document.getElementById('location-lng');
    if (nameEl) nameEl.value = '';
    if (latEl) latEl.value = '';
    if (lngEl) lngEl.value = '';
    const addBtn = document.getElementById('add-location-btn');
    if (addBtn) {
        addBtn.disabled = true;
        setTranslatedTextSafe(addBtn, 'ADD_LOCATION_BTN', '新增地點');
    }
    const getBtn = document.getElementById('get-location-btn');
    if (getBtn) {
        getBtn.disabled = false;
        setTranslatedTextSafe(getBtn, 'GET_LOCATION_BTN', '取得當前位置');
    }
    const cancelBtn = document.getElementById('cancel-edit-location-btn');
    if (cancelBtn) cancelBtn.style.display = 'none';
    setTranslatedTextSafe(document.getElementById('location-form-title'), 'ADD_LOCATION_TITLE', '新增打卡地點');
    const descEl = document.getElementById('location-form-desc');
    if (descEl) {
        descEl.setAttribute('data-i18n', 'ADD_LOCATION_DESCRIPTION');
        descEl.textContent = _tt('ADD_LOCATION_DESCRIPTION', '搜尋地標、在地圖上點選，或按「取得當前位置」設定座標，再輸入地點名稱。');
    }
    // B26：搜尋框與搜尋結果清掉、半徑滑桿回到預設（編輯過大半徑地點時上限會被放寬）
    const searchEl = document.getElementById('admin-map-search-input');
    if (searchEl) searchEl.value = '';
    const resultsEl = document.getElementById('admin-map-search-results');
    if (resultsEl) { resultsEl.replaceChildren(); resultsEl.style.display = 'none'; }
    const clearEl = document.getElementById('admin-map-search-clear');
    if (clearEl) clearEl.style.display = 'none';
    const slider = document.getElementById('location-radius-slider');
    if (slider) {
        slider.max = '500';
        slider.value = '100';
        // location.js 聽 input 事件更新顯示文字與地圖上的圓
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        const display = document.getElementById('location-radius-display');
        if (display) display.textContent = '100 m';
    }
    if (typeof window.adminMapClearPoint === 'function') window.adminMapClearPoint();
    document.querySelectorAll('#location-list [data-loc-editing]').forEach((el) => el.removeAttribute('data-loc-editing'));
}

/** 設定文字並同步 data-i18n，切換語言時 renderTranslations 才會用對的 key 重翻 */
function setTranslatedTextSafe(el, key, fallback) {
    if (!el) return;
    el.setAttribute('data-i18n', key);
    el.textContent = _tt(key, fallback);
}

/** 「修改」：把地點帶入表單，切成編輯模式 */
function startEditLocation(loc) {
    const idEl = document.getElementById('editing-location-id');
    if (!idEl) return;
    idEl.value = loc.id;
    const nameEl = document.getElementById('location-name');
    const latEl = document.getElementById('location-lat');
    const lngEl = document.getElementById('location-lng');
    if (nameEl) nameEl.value = loc.name || '';
    if (latEl) latEl.value = Number(loc.lat).toFixed(6);
    if (lngEl) lngEl.value = Number(loc.lng).toFixed(6);
    // 地圖標記 + 半徑滑桿（location.js 內閉包，透過 window 提供；地圖尚未初始化時僅填欄位）
    if (typeof window.adminMapSetPoint === 'function') {
        window.adminMapSetPoint(loc.lat, loc.lng, loc.radius);
    } else {
        const slider = document.getElementById('location-radius-slider');
        const display = document.getElementById('location-radius-display');
        if (slider && loc.radius) {
            if (Number(loc.radius) > Number(slider.max)) slider.max = String(loc.radius);
            slider.value = String(loc.radius);
        }
        if (display && loc.radius) display.textContent = `${loc.radius} m`;
    }
    const addBtn = document.getElementById('add-location-btn');
    if (addBtn) {
        addBtn.disabled = false;
        setTranslatedTextSafe(addBtn, 'BTN_SAVE', '儲存修改');
    }
    const cancelBtn = document.getElementById('cancel-edit-location-btn');
    if (cancelBtn) cancelBtn.style.display = '';
    setTranslatedTextSafe(document.getElementById('location-form-title'), 'EDIT_LOCATION_TITLE', '修改打卡地點');
    const descEl = document.getElementById('location-form-desc');
    if (descEl) {
        // 含 {name} 參數，切語言時 renderTranslations 會失去參數，故拿掉 data-i18n 改手動填
        descEl.removeAttribute('data-i18n');
        descEl.textContent = t('EDIT_LOCATION_DESCRIPTION', { name: loc.name || '' });
    }
    document.querySelectorAll('#location-list [data-loc-editing]').forEach((el) => el.removeAttribute('data-loc-editing'));
    const row = document.querySelector(`#location-list [data-loc-row="${CSS.escape(loc.id)}"]`);
    if (row) row.setAttribute('data-loc-editing', '1');
    const formTitle = document.getElementById('location-form-title');
    if (formTitle && typeof formTitle.scrollIntoView === 'function') {
        formTitle.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (nameEl) nameEl.focus({ preventScroll: true });
}

/** 「刪除」：危險色確認框後呼叫 deleteLocation */
async function deleteLocationById(loc) {
    // B25：確認框先出來，權限驗證放在確認之後
    const ok = typeof showConfirmDialog === 'function'
        ? await showConfirmDialog(t('CONFIRM_DELETE_LOCATION', { name: loc.name || '' }), { variant: 'danger' })
        : true;
    if (!ok) return;
    const isAdmin = await verifyAdminPermission();
    if (!isAdmin) {
        if (typeof notifyAdminDenied === 'function') notifyAdminDenied(); else showNotification(t('ERR_NO_PERMISSION'), 'error');
        return;
    }
    const res = await callApifetch({ action: 'deleteLocation', id: loc.id });
    if (res && res.ok) {
        showNotification(t('MSG_LOCATION_DELETED'), 'success');
        if (_editingLocationId() === loc.id) resetLocationForm();
        refreshLocationsEverywhere();
    } else {
        showNotification(_errText(res, 'MSG_DELETE_LOCATION_FAILED_GENERIC'), 'error');
    }
}

/** 清單 + 員工端地圖（若已初始化）一起重畫 */
function refreshLocationsEverywhere() {
    // B25：getLocations 只打一次，清單與員工端地圖共用同一份回應
    loadLocationList().then((res) => {
        if (res && res.ok && typeof fetchAndRenderLocationsOnMap === 'function' &&
            typeof mapInstance !== 'undefined' && mapInstance) {
            return fetchAndRenderLocationsOnMap(res);
        }
        return null;
    }).catch(console.error);
}

/** @returns {Promise<object|undefined>} getLocations 的回應（給員工端地圖共用） */
async function loadLocationList() {
    const listEl = document.getElementById('location-list');
    if (!listEl) return undefined;
    let res;
    try {
        res = await callApifetch({ action: 'getLocations' });
    } catch (err) {
        console.error('loadLocationList 失敗：', err);
        res = { ok: false, code: 'ERR_FIRESTORE_CALL_FAILED' };
    }
    if (!res || !res.ok || !Array.isArray(res.locations)) {
        _locationListCache = [];
        listEl.replaceChildren();
        const p = document.createElement('p');
        p.className = 'text-center text-red-600 dark:text-red-300 py-4';
        p.textContent = _errText(res, 'ERROR_FETCH_LOCATIONS');
        listEl.appendChild(p);
        return res;
    }
    _locationListCache = res.locations
        .map((l) => ({
            id: String(l.id || ''),
            name: String(l.name || ''),
            lat: Number(l.lat),
            lng: Number(l.lng),
            radius: Number(l.radius || l.scope || 100),
        }))
        .filter((l) => l.id)
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
    renderLocationList(listEl, _locationListCache);
    return res;
}

function renderLocationList(listEl, locations) {
    const editingId = _editingLocationId();
    const rows = locations.map((loc) => {
        const editing = loc.id === editingId ? ' data-loc-editing="1"' : '';
        return `
            <div data-loc-row="${escapeHtml(loc.id)}"${editing}
                 class="location-row flex flex-wrap items-center gap-2 p-3 rounded-lg bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700">
                <div class="flex-1 min-w-0">
                    <p class="font-semibold text-gray-800 dark:text-gray-100 break-words">${escapeHtml(loc.name)}</p>
                    <p class="text-xs text-gray-500 dark:text-gray-400">
                        ${escapeHtml(loc.lat.toFixed(6))}, ${escapeHtml(loc.lng.toFixed(6))}
                        · ${escapeHtml(t('LOCATION_RADIUS_SHORT', { radius: String(loc.radius) }))}
                    </p>
                </div>
                <div class="flex gap-2 shrink-0">
                    <button type="button" data-loc-action="edit" data-loc-id="${escapeHtml(loc.id)}"
                        class="py-2 px-3 rounded-md text-sm font-semibold btn-secondary">${escapeHtml(_tt('BTN_EDIT', '修改'))}</button>
                    <button type="button" data-loc-action="delete" data-loc-id="${escapeHtml(loc.id)}"
                        class="py-2 px-3 rounded-md text-sm font-semibold bg-red-100 text-red-700 hover:bg-red-200 dark:bg-red-900/40 dark:text-red-200 dark:hover:bg-red-900/60">${escapeHtml(_tt('BTN_DELETE', '刪除'))}</button>
                </div>
            </div>`;
    });
    if (!rows.length) {
        listEl.replaceChildren();
        const p = document.createElement('p');
        p.className = 'text-center text-gray-500 dark:text-gray-400 py-4';
        p.setAttribute('data-i18n', 'LOCATION_LIST_EMPTY');
        p.textContent = _tt('LOCATION_LIST_EMPTY', '尚未建立任何打卡地點。');
        listEl.appendChild(p);
        return;
    }
    // ✅ XSS 防護：所有使用者可控欄位已 escapeHtml，再過一次 DOMPurify
    const html = rows.join('');
    listEl.innerHTML = (typeof DOMPurify !== 'undefined') ? DOMPurify.sanitize(html) : html;
}
// #endregion

// ===================================
// #region 5. 管理員子頁籤切換邏輯
// ===================================
/**
 * 切換管理員頁面內的子頁籤 (Admin Sub-Tab Switcher)
 * @param {string} subTabId - 要切換到的子頁籤 ID (例如: 'review-requests')
 */

const switchAdminSubTab = async (subTabId) => {
    // E14：離開「員工設定」時薪資表單有未存修改 → 比照換員工，先問一次
    const settingsView = document.getElementById('employee-settings-view');
    if (subTabId !== 'employee-settings-view' && settingsView && settingsView.style.display !== 'none'
        && !(await _adminConfirmLeaveSalary())) return;
    const subTabs = [
        'employee-mgmt-view',
        'employee-settings-view',
        'punch-mgmt-view',
        'form-review-view',
        'scheduling-view'
    ];
    const subBtns = [
        'tab-employee-mgmt-btn',
        'tab-employee-settings-btn',
        'tab-punch-mgmt-btn',
        'tab-form-review-btn',
        'tab-scheduling-btn'
    ];

    // 1. 移除所有子頁籤內容的顯示
    subTabs.forEach(id => {
        const tabElement = document.getElementById(id);
        if (tabElement) {
            tabElement.style.display = 'none';
        }
    });

    // B17 / B31：選中狀態只用 aria-selected 表示（樣式由 index.html 的 aria-selected: 變體決定）
    subBtns.forEach(id => {
        const btnElement = document.getElementById(id);
        if (btnElement) btnElement.setAttribute('aria-selected', 'false');
    });

    // 3. 顯示新頁籤並新增 active 類別
    const newTabElement = document.getElementById(subTabId);
    if (newTabElement) {
        newTabElement.style.display = 'block'; // 顯示內容
    }
    // 打卡管理：每次進來都重抓地點清單（可能剛在別處新增/修改）
    if (subTabId === 'punch-mgmt-view') loadLocationList().catch(console.error);

    // 4. 設定新頁籤按鈕的選中狀態
    const newBtnElement = document.getElementById(`tab-${subTabId.replace('-view', '-btn')}`);
    if (newBtnElement) newBtnElement.setAttribute('aria-selected', 'true');

    // 5. 員工選擇器只與「員工報表 / 員工設定」相關，其他 tab 隱藏
    const selectorCard = document.getElementById('admin-employee-selector-card');
    if (selectorCard) {
        const needSelector = (subTabId === 'employee-mgmt-view' || subTabId === 'employee-settings-view');
        selectorCard.style.display = needSelector ? 'block' : 'none';
    }

    // 6. 根據子頁籤 ID 執行特定動作 (例如：載入資料)
    debugLog(`切換到管理員子頁籤: ${ subTabId } `);
    if (subTabId === 'form-review-view') {
        fetchAndRenderReviewRequests(); // 切到表單審核就重抓，避免顯示過時清單而漏審/重複審
    } else if (subTabId === 'employee-settings-view') {
        // 切到員工設定 tab：依當前選擇狀態同步顯示
        syncEmployeeSettingsVisibility();
    }
};

/**
 * Phase L0：依目前選擇的員工，同步顯示「員工設定」內容或空狀態
 */
function syncEmployeeSettingsVisibility() {
    const content = document.getElementById('employee-settings-content');
    const empty = document.getElementById('employee-settings-empty');
    if (!content || !empty) return;
    if (adminSelectedUserId) {
        content.style.display = 'block';
        empty.style.display = 'none';
    } else {
        content.style.display = 'none';
        empty.style.display = 'block';
    }
}

/**
 * Phase L0：員工設定 sub-tab 切換（帳號權限 / 打卡政策 / 薪資與勞保）
 */
function setupEmployeeSettingTabs() {
    const tabs = document.querySelectorAll('#employee-settings-content .emp-setting-tab');
    if (!tabs.length) return;
    const panels = document.querySelectorAll('#employee-settings-content .emp-setting-panel');

    tabs.forEach(tab => {
        tab.addEventListener('click', async () => {
            const target = tab.dataset.panel;
            // E14：從「薪資與勞保」切走時有未存修改 → 先問一次
            const current = Array.from(tabs).find((x) => x.classList.contains('active'));
            if (current && current.dataset.panel === 'salary' && target !== 'salary'
                && !(await _adminConfirmLeaveSalary())) return;
            // 切換 active 狀態
            tabs.forEach(t => {
                t.classList.remove('active');
                t.setAttribute('aria-selected', 'false');
            });
            tab.classList.add('active');
            tab.setAttribute('aria-selected', 'true');
            // 切換 panel 顯示
            panels.forEach(p => {
                if (p.dataset.panel === target) {
                    p.removeAttribute('hidden');
                } else {
                    p.setAttribute('hidden', '');
                }
            });
        });
    });
}
// #endregion
// ===================================

// ===================================
// #region 6. 管理員 Excel 匯出（完整打卡紀錄）
// ===================================

// ponytail: SheetJS 約 1MB，只有匯出 Excel 才需要 → 按需載入，不再每次開頁都下載
let _xlsxLoading = null;
function ensureXLSX() {
    if (window.XLSX) return Promise.resolve();
    if (_xlsxLoading) return _xlsxLoading;
    _xlsxLoading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
        s.integrity = 'sha384-vtjasyidUo0kW94K5MXDXntzOJpQgBKXmE7e2Ga4LG0skTTLeBi97eFAXsqewJjw';
        s.crossOrigin = 'anonymous';
        s.onload = () => resolve();
        s.onerror = () => {
            _xlsxLoading = null;
            s.remove();
            const e = new Error('SheetJS 載入失敗');
            e.isXlsxLoad = true;
            reject(e);
        };
        document.head.appendChild(s);
    });
    return _xlsxLoading;
}

/**
 * 匯出失敗要直接說原因（B14）：手機看不到 console，「請看 console」等於沒說。
 * @param {Error} err
 * @returns {string}
 */
function _adminExportErrorText(err) {
    if (err && err.isXlsxLoad) {
        return _tt('ADMIN_EXPORT_XLSX_LOAD_FAILED', '無法載入 Excel 元件，請確認網路後再試一次。');
    }
    const reason = (err && err.message) ? err.message : String(err || '');
    return t('ADMIN_EXPORT_FAILED_REASON', { reason });
}

/**
 * 按鈕進入「處理中」：停用 + 換文字；回傳還原函式。
 * 不用 generalButtonState：它用 textContent 存/還原，會把按鈕裡的圖示與內層 span 抹掉。
 * @param {HTMLElement} btn
 * @returns {Function} restore
 */
function _adminSetButtonBusy(btn) {
    const nodes = Array.from(btn.childNodes);
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.classList.add('opacity-50', 'cursor-not-allowed');
    btn.textContent = _tt('LOADING', '處理中...');
    return () => {
        btn.replaceChildren(...nodes);
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        btn.classList.remove('opacity-50', 'cursor-not-allowed');
    };
}

function setupAdminExport() {
    const btn = document.getElementById('export-admin-month-excel-btn');
    if (!btn) return;

    const pad = n => String(n).padStart(2, '0');

    btn.addEventListener('click', async () => {
        const selectEl = document.getElementById('admin-select-employee-mgmt');
        const userId = selectEl && selectEl.value
            ? selectEl.value
            : (currentManagingEmployee && currentManagingEmployee.userId);
        if (!userId) {
            // U-L8：原生 alert 會鎖住整個分頁，改用專案的 toast
            showNotification(t('MSG_PLEASE_SELECT_EMPLOYEE_ALERT'), 'error');
            return;
        }

        // 直接讀權威狀態 adminCurrentDate（月份切換時即時維護）。
        // 不從翻譯後的 UI 文字反解析：vi/en/id 的月份模板年份在末尾，
        // 舊 regex 必定匹配失敗 fallback 到今天，導致靜默匯出錯誤月份。
        const exportDate = adminCurrentDate || new Date();
        const year = exportDate.getFullYear();
        const month = exportDate.getMonth();

        const monthParam = `${year}-${pad(month + 1)}`;

        // B22：與薪資匯出一致 —— 按下去就換成「處理中」，成功給提示
        const restoreBtn = _adminSetButtonBusy(btn);
        try {
            // 2026-04-27 合併：改走 getCalendarSummary（與 getAttendanceDetails 回傳相同 dailyStatus）
            const response = await callApifetch({
                action: 'getCalendarSummary',
                month: monthParam,
                userId: userId
            });
            if (!response.ok) {
                showNotification(_errText(response, 'MSG_FETCH_RECORDS_FAILED'), 'error');
                return;
            }

            // 只輸出完整打卡紀錄（薪資與加班分類已於重新設計前移除）
            const completeRecordRows = [
                ['日期', '時間', '打卡類型', '地點', '備註', '審核狀態']
            ];

            const dailyStatus = response.records?.dailyStatus || [];
            dailyStatus.forEach(day => {
                if (!Array.isArray(day.record)) return;
                day.record.forEach(punch => {
                    const dateStr = normalizeDateKey(day.date) || day.date || '';
                    const timeStr = punch.time || '';
                    const punchType = punch.type || '未知';
                    const location = punch.location || '';
                    const recordNote = punch.note || '';
                    const auditStatus = punch.audit === '?' ? '審核中'
                        : (punch.audit === 'v' ? '已批准'
                            : (punch.audit === 'x' ? '已拒絕' : ''));

                    completeRecordRows.push([
                        dateStr,
                        timeStr,
                        punchType,
                        location,
                        recordNote,
                        auditStatus
                    ]);
                });
            });

            try {
                await ensureXLSX();
                const ws = XLSX.utils.aoa_to_sheet(completeRecordRows);
                const wb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(wb, ws, '完整打卡紀錄');
                const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
                const blob = new Blob([wbout], { type: 'application/octet-stream' });

                // 檔名用員工姓名（過濾非法字元）
                let employeeName = (currentManagingEmployee && currentManagingEmployee.name) || '';
                if (!employeeName && Array.isArray(allEmployeeList)) {
                    const found = allEmployeeList.find(e => e.userId === userId);
                    if (found) employeeName = found.name || '';
                }
                if (!employeeName) employeeName = userId ? userId.slice(0, 8) : 'unknown';
                employeeName = String(employeeName)
                    .replace(/[\/\\:\*\?"<>\|]/g, '')
                    .replace(/\s+/g, '_');

                const filename = `${employeeName}-${year}-${pad(month + 1)}.xlsx`;
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
                showNotification(_tt('MSG_EXPORT_SUCCESS', '匯出成功'), 'success');
            } catch (err) {
                console.error('Excel 匯出失敗', err);
                showNotification(_adminExportErrorText(err), 'error');
            }
        } catch (err) {
            console.error('取得打卡記錄失敗', err);
            showNotification(t('MSG_FETCH_RECORDS_RETRY'), 'error');
        } finally {
            restoreBtn();
        }
    });
}

// ===================================
// #region Phase M3：詳細薪資 Excel 匯出
// ===================================

/**
 * 把當天 record array 配對為「上下班班次」。
 * 規則：
 *   - 依時間排序
 *   - 上班 配 下一筆 下班；中間有缺則該班缺打卡
 *   - 一天可有多班（早班 + 晚班、跨午休、加班補回等）
 *
 * @returns {Array<{ inTime, outTime, complete: boolean }>}
 */
function _pairShifts(record) {
    const arr = (record || []).filter((r) => r && r.time)
        .map((r) => ({ time: String(r.time), type: r.type }))
        .sort((a, b) => a.time.localeCompare(b.time));
    const shifts = [];
    let pending = null;
    for (const r of arr) {
        if (r.type === '上班') {
            if (pending) {
                // 連兩個上班 → 把舊的當缺下班
                shifts.push({ inTime: pending.time, outTime: '', complete: false });
            }
            pending = r;
        } else if (r.type === '下班') {
            if (pending) {
                shifts.push({ inTime: pending.time, outTime: r.time, complete: true });
                pending = null;
            } else {
                // 只有下班 → 缺上班
                shifts.push({ inTime: '', outTime: r.time, complete: false });
            }
        }
    }
    if (pending) {
        shifts.push({ inTime: pending.time, outTime: '', complete: false });
    }
    return shifts;
}

/**
 * 這筆紀錄計不計入工時：未核准（'?'）或已退回（'x'）的補打卡不採計
 * （與 labor-hours.js _pairShiftRanges、後端 summarizeByDay 同一規則）。
 */
function _adminRecordCountable(r) {
    return !r || r.adjustmentType !== '補打卡' || r.audit === 'v';
}

/**
 * 當日「扣休息分鐘」：逐班計算與休息時段的重疊（支援雙班）
 *
 * 2026-06-03：雙班 bug 修正 — 舊版用 punchInTime(首上班)→punchOutTime(末下班)
 * 整段算重疊，休息時段若落在班距空檔內（員工根本不在班）也被算成「扣休息」。
 * 改為對 _pairShifts 配對出的每個完整班次各算重疊再加總。
 */
function _dayBreakMinutes(day, breakTimes) {
    // E5：只看「採計」的紀錄 —— 審核中 / 已退回的補卡不計工時，也就不該扣休息
    const completeShifts = _pairShifts((day.record || []).filter(_adminRecordCountable)).filter((s) => s.complete);
    if (completeShifts.length > 0) {
        return completeShifts.reduce(
            (acc, s) => acc + _overlapBreakMinutes(s.inTime, s.outTime, breakTimes), 0);
    }
    // 有紀錄但配不出採計的完整班次（例：下班卡是被退回的補卡）→ 當日不計工時，休息 0
    if (Array.isArray(day.record) && day.record.length > 0) return 0;
    // fallback：舊聚合 doc 無 record 時退回整段法
    return (day.punchInTime && day.punchOutTime)
        ? _overlapBreakMinutes(day.punchInTime, day.punchOutTime, breakTimes)
        : 0;
}

/**
 * 計算「上下班區間 [in, out] 與休息時段」的重疊分鐘加總
 */
function _overlapBreakMinutes(inTime, outTime, breakTimes) {
    const toMin = (s) => {
        const m = String(s || '').match(/^(\d{1,2}):(\d{2})/);
        return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    };
    const inM = toMin(inTime);
    const outM = toMin(outTime);
    if (inM == null || outM == null || outM <= inM) return 0;
    let total = 0;
    for (const b of (breakTimes || [])) {
        const bs = toMin(b.start);
        const be = toMin(b.end);
        if (bs == null || be == null || be <= bs) continue;
        total += Math.max(0, Math.min(outM, be) - Math.max(inM, bs));
    }
    return total;
}

/** Date → 'YYYY-MM-DD'（本地時區） */
function _adminLocalDateKey(dt) {
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/** 各種時間表示（Date / ISO 字串 / 毫秒 / Firestore Timestamp）→ Date；解析不了回 null */
function _adminToDateSafe(v) {
    if (!v) return null;
    if (typeof v === 'object' && !(v instanceof Date)) {
        const sec = v.seconds != null ? v.seconds : v._seconds;
        if (sec != null) v = Number(sec) * 1000;
    }
    const d = (v instanceof Date) ? v : new Date(v);
    return isNaN(d.getTime()) ? null : d;
}

/**
 * 員工在職期間（薪資結算用）：到職日 = firstLoginTime；離職日 = 狀態為「已離職」時的 resignedAt。
 * @returns {{joinKey:string, resignKey:string}} 'YYYY-MM-DD'；沒有資料回空字串（＝不設界線）
 */
function _adminEmploymentRangeKeys(employee) {
    const join = _adminToDateSafe(employee && employee.firstLoginTime);
    const resign = (employee && employee.status === '已離職') ? _adminToDateSafe(employee.resignedAt) : null;
    return { joinKey: join ? _adminLocalDateKey(join) : '', resignKey: resign ? _adminLocalDateKey(resign) : '' };
}

/**
 * Phase M3：產生詳細薪資 Excel（3 sheet：摘要+結算 / 每日打卡 / 公司休息時段）
 *
 * @param {string} userId
 * @param {number} year
 * @param {number} month  0-indexed
 */
async function handleDetailedPayrollExport(userId, year, month) {
    const pad = (n) => String(n).padStart(2, '0');
    const monthKey = `${year}-${pad(month + 1)}`;

    // 匯出一律重抓：月曆 / enriched 快取沒有 TTL，只在「管理員自己」改資料時才清。
    // 員工在手機上新送的補打卡不會清到管理員這邊的快取 → 開著頁面匯出就缺那筆。
    // ponytail: 匯出很少按，多 1 次 getCalendarSummary（聚合 doc 1 read）換正確
    invalidateEnrichedMonthCache(userId, monthKey);
    delete adminMonthDataCache[adminMonthCacheKey(userId, monthKey)];
    delete _adminMonthFetchPromises[adminMonthCacheKey(userId, monthKey)];

    // 取資料（E1：失敗會丟錯 → 整個匯出中止，不產生檔案）
    const [dailyStatusRaw, breakTimes] = await Promise.all([
        loadEnrichedMonthData(monthKey, userId),
        loadBreakTimes(),
    ]);

    const employee = (allEmployeeList || []).find((e) => e && e.userId === userId)
        || currentManagingEmployee
        || {};
    const employeeName = employee.name || userId.slice(0, 8) || 'unknown';

    // 月度合計
    const sum = (typeof window.aggregateMonthLaborStats === 'function')
        ? window.aggregateMonthLaborStats(dailyStatusRaw || [])
        : { equivalentHours: 0 };

    // dailyStatusRaw 只含有打卡的日子 → 補成整月（國定假日 / 例假日沒上班也要列出來）
    const fullDays = window.fillMonthDays(dailyStatusRaw || [], year, month, breakTimes);

    // 薪資結算：與管理員 KPI 的「估算薪資」共用 labor-hours.js calcMonthlyPayroll（B7），
    // 兩邊數字才會一致。規則摘要：
    //   - 加班費各段倍率取自 LABOR_CONSTANTS.OT_RATE；分級表與費率依「薪資所屬年度」
    //   - 缺勤 / 請假倒扣僅月薪制（日薪 = 月薪 ÷ 30）：病假 0.5 日、事假 / 曠職 1 日、休假不扣
    //   - 曠職只算「今天以前」且在職期間的平日（B8）：還沒到的日子、到職前、離職後都不扣
    //   - 所得稅基數 = 應發總額 − 缺勤倒扣
    const R = LABOR.OT_RATE;
    const employment = _adminEmploymentRangeKeys(employee);
    const payroll = window.calcMonthlyPayroll(employee, sum, fullDays, {
        year, todayKey: _adminLocalDateKey(new Date()), joinKey: employment.joinKey, resignKey: employment.resignKey,
    });
    const {
        salaryType, monthlySalary, otRates, pay, otTotal,
        regularDays, publicDays, regularBasePay, regularCompPay, publicBasePay,
        basePay, grossTotal, insuredSalary, pensionRate, ded, housingDed, incomeTaxRate,
        absenceDeductDays, absenceDed, incomeTaxDed, totalDed, netPay,
        notEmployedMonth, notEmployedWorkdays,
    } = payroll;
    // E2：月中到職 / 離職時本薪沒有折算 → 在本薪那一列旁邊與表尾都提醒
    const partialMonthNote = (salaryType === 'monthly' && !notEmployedMonth && notEmployedWorkdays > 0)
        ? `⚠️ 本薪未按在職天數折算，有 ${notEmployedWorkdays} 個工作日不在職（到職前或離職後），請自行調整`
        : '';
    const notEmployedMonthNote = notEmployedMonth
        ? '⚠️ 該月不在職（已離職或尚未到職）：本薪 0，勞健保 / 勞退 / 住宿費不扣'
        : '';
    const empNationality = employee.nationality === 'foreign' ? 'foreign' : 'taiwanese';

    // ===== Sheet 1: 個人薪資詳細（A~V 欄；H/I 為計薪推估時間）=====
    // 'HH:MM' → Excel 時間值 (一日 = 1)
    const _toExcelTime = (hhmm) => {
        if (!hhmm) return null;
        const m = String(hhmm).match(/^(\d{1,2}):(\d{2})/);
        if (!m) return null;
        return (Number(m[1]) * 60 + Number(m[2])) / 1440;
    };
    const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

    // 計算 ROC 年（民國 = 西元 - 1911）
    const rocYear = year - 1911;
    const monthLabel = `${rocYear}年`;

    // 表頭（H/I 欄：計薪推估上下班；S 欄：每日扣休息分鐘；T 欄：突發事件工時；
    //       U 欄：月薪標籤；V 欄：月薪數值）
    // 「突發事件工時」涵蓋兩類：每日 > 12h（§32 §36）或例假日出勤（§36）
    // 不直接稱「違法」——可能是 §40 天災 / 事變 / 突發事件之合法停假，由業主判斷
    const personalRows = [
        ['', employeeName, monthLabel, '上班', '下班', '上班', '下班',
         // H1, I1: 計薪實際採用的班表時間（labor-hours.js estimateShiftStart/End）
         //   上班進位、下班四捨五入到 30 分刻度；緊接 D~G 原始打卡時間便於對照
         '推估上班', '推估下班',
         '加班時數', '平日2H以內', '平日3~4H以上',      // J, K, L
         '休息日2H以內', '休息日3~8H', '休息日9H以上',   // M, N, O
         '例假日8H以上', '國定假日9~10H', '國定假日11~12H以上',  // P, Q, R
         '扣休息(分)',  // S1
         '突發事件工時(h)',  // T1: > 12h 或例假日出勤需審查的工時
         '月薪', monthlySalary,    // U1, V1: 月薪標籤 + 數值
         '備註'],                  // W1: 不採計的補卡（審核中 / 已退回）
    ];

    // 加班時薪參考（範本放在 Q4~R12）— 我先放每日資料下方統一處理
    // 這裡先填每日資料 R2~R(N+1)
    const dayRowStart = personalRows.length + 1;  // 第幾列開始（Excel 1-indexed）
    let dayCount = 0;

    fullDays.forEach((day) => {
        const dateKey = day.date || '';
        const m = dateKey.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
        let weekday = '';
        let dateLabel = '';
        if (m) {
            const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
            weekday = WEEKDAYS[dt.getDay()];
            dateLabel = `${Number(m[2])}/${Number(m[3])}`;
        }
        // E5：D~G 只印「採計」的打卡；審核中 / 已退回的補卡不印時間，改寫在 W 欄備註
        const shifts = _pairShifts((day.record || []).filter(_adminRecordCountable));
        const uncountedNote = (day.record || [])
            .filter((r) => r && !_adminRecordCountable(r))
            .map((r) => `${r.audit === 'x' ? '補卡已退回' : '補卡審核中'}（${r.type || ''} ${r.time || ''}，不計工時）`)
            .join('；');
        const s = day.laborStats || {};

        // A 欄日類型標記
        let kindMark = '';
        if (s.kind === 'public') kindMark = '國定假日';
        else if (s.kind === 'regular') kindMark = '例';
        else if (s.kind === 'rest') kindMark = '休';

        // D/E = 第 1 班 上下班；F/G = 第 2 班 上下班
        const sh1 = shifts[0] || {};
        const sh2 = shifts[1] || {};
        const dIn = _toExcelTime(sh1.inTime);
        const dOut = _toExcelTime(sh1.outTime);
        const fIn = _toExcelTime(sh2.inTime);
        const fOut = _toExcelTime(sh2.outTime);

        // H/I 欄：計薪實際採用的推估班表時間（第 1 班），讓管理員能核對加班時數
        // 從何而來。雙班日第 2 班的推估不另外列欄，但工時計算同樣有套用。
        //
        // 用 labor-hours 的 pairShiftRanges 而非上面 D~G 的 _pairShifts：兩者對誤觸
        // 打卡（上班→下班→下班）配出的班次不同，S/T 必須跟計薪同一套，否則會顯示
        // 成 08:00~08:00 而實際是以 08:00~16:30 計薪。D~G 仍用 _pairShifts，因為
        // 那要呈現「打了哪些卡」（含缺上/下班的殘段）供管理員查缺卡。
        const _payShift1 = (typeof window.pairShiftRanges === 'function')
            ? (window.pairShiftRanges(day.record || [])[0] || {})
            : sh1;
        const _estIn = (typeof window.estimateShiftStart === 'function')
            ? window.estimateShiftStart(_payShift1.inTime) : _payShift1.inTime;
        const _estOut = (typeof window.estimateShiftEnd === 'function')
            ? window.estimateShiftEnd(_payShift1.outTime) : _payShift1.outTime;
        const sEstIn = _toExcelTime(_estIn);
        const tEstOut = _toExcelTime(_estOut);

        // J 欄「加班時數」= **實際工時**（非等價時數）：
        //   - 平日（workday）：扣掉法定正常 8h 後的 OT 段（ot1 + ot2）
        //   - 假日（rest / public / regular）：整天淨工時 net
        //
        // 關鍵：H 必須是「實際出勤時數」，不是「應給付的等價時數」。
        // 例假日的 8h base + 8h 補休折現（法定加倍）顯示在下方「應發項目區」，
        // J 欄不重複加總這些「非實際工時」的法定給付。
        //
        // 範例：例假日工作 4.18h
        //   錯誤設計：J = 8 + 8 + 0 = 16（會誤以為員工工作 16h）
        //   正確設計：J = 4.18（實際工時），16 在應發項目區另列
        //
        // rest_ot3 已移除 12h cap（保留違法工時計薪）→ M+N+O 自然等於 net，
        // 與 J 對齊；不需要把 J 改成 sum(K:R)。
        let hVal;
        if (s.kind === 'workday') {
            hVal = (s.ot1 || 0) + (s.ot2 || 0);
        } else if (s.kind === 'rest' || s.kind === 'public' || s.kind === 'regular') {
            hVal = s.net || 0;
        } else {
            hVal = 0;
        }
        hVal = Math.round(hVal * 100) / 100;

        // S 欄：當日扣休息分鐘數（透明度：讓使用者看到午休/晚休扣了多少）
        // 逐班計算（雙班日休息時段落在班距空檔不誤算）
        const breakMin = _dayBreakMinutes(day, breakTimes);

        personalRows.push([
            kindMark, weekday, dateLabel,
            dIn != null ? dIn : '',
            dOut != null ? dOut : '',
            fIn != null ? fIn : '',
            fOut != null ? fOut : '',
            sEstIn != null ? sEstIn : '',      // H 欄 推估上班
            tEstOut != null ? tEstOut : '',    // I 欄 推估下班
            hVal,                              // J 欄 加班時數
            s.ot1 || '',                       // K
            s.ot2 || '',                       // L
            s.rest_ot1 || '',                  // M
            s.rest_ot2 || '',                  // N
            s.rest_ot3 || '',                  // O
            s.regular_ot || '',                // P
            s.public_ot1 || '',                // Q
            s.public_ot2 || '',                // R
            breakMin || '',  // S 欄
            // T 欄：突發事件工時警告（> 12h 或例假日出勤）
            // 帶 ⚠️ 圖示提醒業主審查，依勞基法 §40 由業主判斷是否為合法之
            // 天災／事變／突發事件停假
            s.illegalHours > 0 ? `⚠️ ${s.illegalHours}h` : '',
            '', '',            // U, V（第 1 列放月薪，其餘留空）
            uncountedNote,     // W 欄 備註
        ]);
        dayCount++;
    });

    // 合計列（範本 R30）：G=每日 J 加總、K~R=月度各段時數、S=扣休息分鐘合計、U='加班總時'、V=數值
    const totalBreakMin = fullDays.reduce(
        (acc, day) => acc + _dayBreakMinutes(day, breakTimes), 0);
    // G 欄合計 = 每日 J 欄（實際工時）加總，與 J 欄計算邏輯一致：
    //   - workday：ot1 + ot2（扣掉法定 8h 正常工時）
    //   - rest / public / regular：整天淨工時 net
    // 例假日的 8h base + 8h 補休折現顯示在應發項目區，不在此重複算。
    const sumH = (fullDays || []).reduce((acc, day) => {
        const s = day.laborStats || {};
        if (s.kind === 'workday') {
            return acc + (s.ot1 || 0) + (s.ot2 || 0);
        } else if (s.kind === 'rest' || s.kind === 'public' || s.kind === 'regular') {
            return acc + Number(s.net || 0);
        }
        return acc;
    }, 0);
    // 月度突發事件工時加總（含 ⚠️ 警告，業主自行依 §40 判斷是否合法）
    const totalIllegalHours = (fullDays || []).reduce((acc, day) => {
        return acc + (day.laborStats?.illegalHours || 0);
    }, 0);
    const illegalDayCount = (fullDays || []).filter(
        (day) => (day.laborStats?.illegalHours || 0) > 0
    ).length;

    personalRows.push([
        '', '', '', '', '', '',
        Math.round(sumH * 100) / 100,                // G: 每日 J 欄加總（公式會覆寫）
        '', '',                                       // H, I: 推估時間欄，合計列不適用
        '加班時數',                                    // J
        sum.ot1 || 0, sum.ot2 || 0,                   // K, L
        sum.rest_ot1 || 0, sum.rest_ot2 || 0, sum.rest_ot3 || 0,  // M, N, O
        sum.regular_ot || 0,                          // P
        sum.public_ot1 || 0, sum.public_ot2 || 0,     // Q, R
        totalBreakMin,  // S
        // T: 違法工時月度合計（提示審查業主）
        totalIllegalHours > 0
            ? `⚠️ ${Math.round(totalIllegalHours * 100) / 100}h / ${illegalDayCount}天`
            : '',
        '加班總時',  // U
        Math.round((sum.ot1 + sum.ot2 + sum.rest_ot1 + sum.rest_ot2 + sum.rest_ot3 +
                    sum.regular_ot + sum.public_ot1 + sum.public_ot2) * 100) / 100,  // V
    ]);

    // 加班時薪列（範本 R31）：J='加班時薪'、K~R 各段時薪
    personalRows.push([
        '', '', '', '', '', '', '', '', '',
        '加班時薪',
        otRates.plain1, otRates.plain2,
        otRates.rest1, otRates.rest2, otRates.rest3,
        otRates.regular,
        otRates.public1, otRates.public2,
    ]);

    // 加班費列（範本 R32）：J='加班費'、K~R 各段工資、S=空、T=空、U='合計'、V=加班費合計
    personalRows.push([
        '', '', '', '', '', '', '', '', '',
        '加班費',
        pay.ot1, pay.ot2,
        pay.rest_ot1, pay.rest_ot2, pay.rest_ot3,
        pay.regular_ot,
        pay.public_ot1, pay.public_ot2,
        '',  // S
        '',  // T（違法工時欄此列保留空）
        '合計', Math.round(otTotal * 100) / 100,  // U, V
    ]);

    // 空白列
    personalRows.push([]);

    // 突發事件工時警告區（單獨一列醒目顯示，業主審查 §40 合法事由）
    if (totalIllegalHours > 0) {
        personalRows.push([
            '⚠️ 提醒',
            `本月突發事件工時 ${Math.round(totalIllegalHours * 100) / 100} 小時，分布於 ${illegalDayCount} 天`,
            '勞基法 §32 §36：每日含加班最多 12 小時、例假日不得出勤',
            '請業主依 §40 判斷是否為天災/事變/突發事件之合法停假，或員工誤打卡',
        ]);
    }
    personalRows.push([]);

    // 應發項目區（範本 R35~R47）
    personalRows.push(['', '應發項目']);
    personalRows.push(['', '項目', '金額', '加班別', '', '倍率', '時數', '加班費']);
    // I 欄留空、J 欄放 E2 提醒（加在同一列的右邊，不會讓下方公式列位移）
    personalRows.push(['', salaryType === 'monthly'
        ? (notEmployedMonth ? '本薪（月薪）— 該月不在職' : '本薪（月薪）')
        : '本薪（時薪 × 正常工時）',
        basePay, '平日加班', '', '1又1/3', sum.ot1 || 0, pay.ot1,
        ...((notEmployedMonthNote || partialMonthNote) ? ['', notEmployedMonthNote || partialMonthNote] : [])]);
    if (regularDays > 0) {
        // 例假日勞基法第 39 條：base 出勤工資 + comp 補休折現（兩者各 8h × 時薪）
        // 早期版本只顯示 base，補休折現隱藏在右側「例假日出勤 8 小時以內」格，
        // 容易誤會。合併顯示 base + comp，名稱明示「含補休折現」。
        personalRows.push(['', `例假日 ${regularDays} 天（含補休折現）`,
            regularBasePay + regularCompPay,
            '', '', '1又2/3', sum.ot2 || 0, pay.ot2]);
    } else {
        personalRows.push(['', '', '', '', '', '1又2/3', sum.ot2 || 0, pay.ot2]);
    }
    if (publicDays > 0) {
        personalRows.push(['', `國定假日 ${publicDays} 天`, publicBasePay,
            '休息日加班', '8小時以內', '1又1/3', sum.rest_ot1 || 0, pay.rest_ot1]);
    } else {
        personalRows.push(['', '', '', '休息日加班', '8小時以內', '1又1/3', sum.rest_ot1 || 0, pay.rest_ot1]);
    }
    personalRows.push(['', '', '', '', '', '1又2/3', sum.rest_ot2 || 0, pay.rest_ot2]);
    personalRows.push(['', '', '', '', '逾8小時', '2又2/3', sum.rest_ot3 || 0, pay.rest_ot3]);
    // 例假日 8 小時內金額已合併到上方左側「例假日 N 天（含補休折現）」，這格留空避免重複
    personalRows.push(['', '', '', '例假日出勤', '8小時以內', '1', regularDays * 8 || '', '']);
    personalRows.push(['', '', '', '', '逾8小時', '2', sum.regular_ot || 0, pay.regular_ot]);
    personalRows.push(['', '', '', '國定假日出勤', '8小時以內', '1', publicDays * 8 || '', '']);
    personalRows.push(['', '', '', '', '逾8小時', '1又1/3', sum.public_ot1 || 0, pay.public_ot1]);
    personalRows.push(['', '', '', '', '', '1又2/3', sum.public_ot2 || 0, pay.public_ot2]);

    // 應發合計
    personalRows.push(['', '合計', basePay + regularBasePay + regularCompPay + publicBasePay,
        '', '', '合計', '', Math.round(otTotal * 100) / 100]);

    // 空白列
    personalRows.push([]);

    // 應扣金額區
    const insuredLabel = insuredSalary > 0 ? insuredSalary.toLocaleString()
        : (notEmployedMonth ? '（該月不在職，不扣）' : '未設定');
    personalRows.push(['', '應扣金額', '', '', '', '', '', grossTotal]);
    personalRows.push(['', `勞保費 ${insuredLabel}`, '', -ded.labor]);
    personalRows.push(['', `健保費 ${insuredLabel}`, '', -ded.health]);
    if (pensionRate > 0) {
        personalRows.push(['', `自提勞退 ${pensionRate}%`, '', -ded.pension]);
    }
    if (housingDed > 0) {
        personalRows.push(['', '住宿費', '', -housingDed]);
    }
    if (incomeTaxRate > 0 && incomeTaxDed > 0) {
        personalRows.push(['', `所得稅 ${incomeTaxRate}%`, '', -incomeTaxDed]);
    }
    // 缺勤 / 請假倒扣（月薪制；日薪 = 月薪/30）
    if (salaryType === 'monthly' && absenceDed > 0) {
        personalRows.push(['', `缺勤/請假扣薪 ${absenceDeductDays} 天`, '', -absenceDed]);
    }
    personalRows.push([]);
    personalRows.push(['', '合計', '', -totalDed]);
    personalRows.push([]);
    personalRows.push(['', '小計', '', netPay]);
    personalRows.push(['', '實支額', '', netPay]);
    // B8：到職前 / 離職後的平日不再當曠職扣薪；但本薪也沒有按比例折算，提醒管理員自行調整。
    // 放在最後面：上方各列的公式位置是由上往下算的，加在尾端不會位移。
    if (notEmployedMonthNote || partialMonthNote) {
        personalRows.push([]);
        personalRows.push(['⚠️ 提醒', notEmployedMonthNote || partialMonthNote,
            '', notEmployedMonth ? '' : '不在職的平日未列入曠職扣薪；本薪仍為整月月薪']);
    }

    // ===== Sheet 2: 規則說明 =====
    // 倍率/費率一律由 LABOR_CONSTANTS 代入，避免說明文字與實際計算漂移
    const _pct = (v) => `${Math.round(v * 100000) / 1000}%`;
    const _ins = LABOR.INSURANCE;
    const _yc = window.laborYearConfig(year);
    const rulesRows = [
        ['【勞基法工時計算規則】'],
        [],
        ['日期類型分類'],
        ['平日',     '週一～週五，且非國定假日 / 非補班日'],
        ['休息日',   '週六（無國定假日覆蓋）'],
        ['例假日',   '週日（強制休）'],
        ['國定假日', '依台灣勞動部公告（春節、清明、端午、中秋、雙十、元旦等）'],
        [],
        ['平日工時段（淨工時）'],
        [`0–${LABOR.STANDARD_HOURS}h`,  '正常工資 ×1.0'],
        [`${LABOR.STANDARD_HOURS}–10h`, `加班 OT1 ×${R.WORKDAY_1}`],
        ['10h+',  `加班 OT2 ×${R.WORKDAY_2}`],
        [],
        ['休息日工時段（全部視為加班）'],
        ['0–2h',  `×${R.REST_1}`],
        ['2–8h',  `×${R.REST_2}`],
        [`${LABOR.OT_TIER.REST_OT2_END_HOURS}h 以上`,
            `×${R.REST_3}（合法上限 ${LABOR.DAILY_LEGAL_MAX_HOURS}h，超過列入「突發事件工時」警告但仍計薪）`],
        [],
        [`國定假日工時段（出勤即至少給 ${LABOR.STANDARD_HOURS}h）`],
        ['出勤',  `保證 ${LABOR.STANDARD_HOURS}h 工資`],
        ['9–10h', `加班 ×${R.PUBLIC_1}`],
        ['10h+',  `加班 ×${R.PUBLIC_2}`],
        [],
        ['例假日工時段（強制休）'],
        ['出勤',  `1 日工資 = ${LABOR.STANDARD_HOURS}h × 時薪`],
        ['補休',  `折現 ${LABOR.STANDARD_HOURS}h × 時薪`],
        [`超 ${LABOR.STANDARD_HOURS}h`, `×${R.REGULAR} 倍工資`],
        [],
        ['淨工時計算（前端介面預設使用）'],
        ['公式',  '總工時 = 下班 − 上班 (同日內，分鐘級)'],
        ['',      '扣除 = 與「公司休息時段」設定重疊的分鐘'],
        ['',      '淨工時 = 總工時 − 重疊休息分鐘'],
        [],
        ['等價工時（僅工資計算用，介面會明確標示 ⚠️）'],
        ['定義',  '等價工時 = 各段淨工時 × 對應倍率'],
        ['範例',  `平日加班 2h（×${R.WORKDAY_1}）→ 等價 ${Math.round(2 * R.WORKDAY_1 * 100) / 100}h`],
        ['',      `休息日 2H + 6H + 4H → 等價 2×${R.REST_1} + 6×${R.REST_2} + 4×${R.REST_3}`
                  + ` = ${Math.round((2 * R.REST_1 + 6 * R.REST_2 + 4 * R.REST_3) * 100) / 100}h`],
        ['',      `例假日 出勤 ${LABOR.STANDARD_HOURS}h+ 4h → 等價 ${LABOR.STANDARD_HOURS}（base）`
                  + `+ ${LABOR.STANDARD_HOURS}（補休折現）+ 4×${R.REGULAR}`
                  + ` = ${LABOR.STANDARD_HOURS * 2 + 4 * R.REGULAR}h`],
        ['用途',  '× 一倍時薪 = 該段加班費；前端 KPI / 月曆 / 週圖表預設不顯示'],
        [],
        ['月薪 → 時薪換算'],
        ['公式', `勞基法施行細則第 31 條：時薪 = 月薪 ÷ ${LABOR.MONTHLY_DAYS} ÷ ${LABOR.STANDARD_HOURS}`
                 + ` = 月薪 ÷ ${LABOR.HOURLY_DIVISOR}`],
        [],
        [`員工自付費率（${_yc.year} 年）`],
        ['勞保（本國）', `投保薪資 × ${_pct(_yc.laborOrdinary + _ins.EMPLOYMENT_TOTAL)}（普通 ${_pct(_yc.laborOrdinary)}`
                        + ` + 就保 ${_pct(_ins.EMPLOYMENT_TOTAL)}）`
                        + `× 員工 ${_pct(_ins.LABOR_EMPLOYEE_SHARE)} = ${_pct(_yc.laborEmployeeTw)}`],
        ['勞保（外籍）', `投保薪資 × ${_pct(_yc.laborOrdinary)}（無就保）`
                        + `× 員工 ${_pct(_ins.LABOR_EMPLOYEE_SHARE)} = ${_pct(_yc.laborEmployeeForeign)}`],
        ['健保',         `投保薪資 × ${_pct(_ins.HEALTH_TOTAL)} × 員工 ${_pct(_ins.HEALTH_EMPLOYEE_SHARE)}`
                        + ` = ${_pct(_ins.HEALTH_TOTAL * _ins.HEALTH_EMPLOYEE_SHARE)}（不分國籍）`],
        ['自提勞退',     '投保薪資 × 員工自選提繳率 0~6%（外籍移工通常無）'],
    ];

    // 寫 Excel
    await ensureXLSX();
    const wb = XLSX.utils.book_new();
    const ws1 = XLSX.utils.aoa_to_sheet(personalRows);
    const ws2 = XLSX.utils.aoa_to_sheet(rulesRows);

    // 對 D~G（原始打卡）與 H/I（推估班表時間）套用 hh:mm 格式
    for (let i = 0; i < dayCount; i++) {
        const rowNum = dayRowStart + i;  // Excel 1-indexed
        ['D', 'E', 'F', 'G', 'H', 'I'].forEach((col) => {
            const addr = `${col}${rowNum}`;
            const cell = ws1[addr];
            if (cell && typeof cell.v === 'number') {
                cell.t = 'n';
                cell.z = 'hh:mm';
            }
        });
    }

    // ===== 公式注入：讓 admin 在 Excel 改月薪 / 時數時自動重算 =====
    // 設計：每日 K~R 欄（各段時數）保持「輸入」，下方合計、加班時薪、加班費、
    // 應發項目、應扣總額、實支額全部公式化。
    // 月薪 cell = $V$1（H/I 欄插入「推估上班/下班」後，時數區整體右移 2 欄；
    // 月薪 label 與數值仍在 U/V）。
    // 投保薪資與固定扣款（住宿、稅率）為當下匯出時的快照常數，admin 想長期改
    // 應該在系統內改員工資料、重新匯出。
    {
        const SAL = '$V$1';                              // 月薪參照（絕對位址）
        const dayEndRow = dayCount + 1;                  // 最後一天的 Excel row
        const sumRow = dayCount + 2;                     // 各段合計列
        const rateRow = dayCount + 3;                    // 加班時薪列
        const payRow = dayCount + 4;                     // 加班費列

        const setF = (addr, formula) => {
            const cur = ws1[addr];
            if (!cur) return;
            ws1[addr] = { t: 'n', f: formula, v: typeof cur.v === 'number' ? cur.v : 0 };
        };

        // (1) 第 sumRow 列：G 欄=每日 J 加總、K~S 各欄合計、V 欄加班總時
        // （U 欄是「加班總時」label，V 才是值）
        setF(`G${sumRow}`, `SUM(J2:J${dayEndRow})`);
        ['K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S'].forEach((col) => {
            setF(`${col}${sumRow}`, `SUM(${col}2:${col}${dayEndRow})`);
        });
        setF(`V${sumRow}`, `SUM(K${sumRow}:R${sumRow})`);

        // (2) 第 rateRow 列：加班時薪 = 月薪/240 × 倍率（倍率取自 LABOR_CONSTANTS）
        const RT = LABOR.OT_RATE;
        const DIV = LABOR.HOURLY_DIVISOR;
        const RATES = {
            K: RT.WORKDAY_1, L: RT.WORKDAY_2,
            M: RT.REST_1, N: RT.REST_2, O: RT.REST_3,
            P: RT.REGULAR,
            Q: RT.PUBLIC_1, R: RT.PUBLIC_2,
        };
        Object.entries(RATES).forEach(([col, rate]) => {
            setF(`${col}${rateRow}`, `${SAL}/${DIV}*${rate}`);
        });

        // (3) 第 payRow 列：各段加班費 = 時數 × 時薪 + V 欄合計
        ['K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R'].forEach((col) => {
            setF(`${col}${payRow}`, `${col}${sumRow}*${col}${rateRow}`);
        });
        setF(`V${payRow}`, `SUM(K${payRow}:R${payRow})`);

        // (4) 應發項目區（layout 跟著 personalRows push 順序）
        // 警告區會多吃 1 行（突發事件工時 > 0 時 push warning row）→ 所有後續
        // row 都要往下挪 1，否則 SAL 公式會落在「項目 / 金額」表頭那行，造成
        // 表頭 cell 被覆寫成數字、本薪 cell 拿到例假日的金額、整區錯位。
        const warningOffset = totalIllegalHours > 0 ? 1 : 0;
        const applyBaseRow  = payRow + 5 + warningOffset;  // 本薪 row
        const applyOt2Row   = applyBaseRow + 1;       // 例假日 N 天 / ot2
        const applyRest1Row = applyBaseRow + 2;       // 國定假日 N 天 / rest_ot1
        const applyRest2Row = applyBaseRow + 3;
        const applyRest3Row = applyBaseRow + 4;
        const applyReg1Row  = applyBaseRow + 5;       // 例假日出勤 8h 以內
        const applyReg2Row  = applyBaseRow + 6;       // 例假日出勤 逾 8h
        const applyPub0Row  = applyBaseRow + 7;       // 國定假日出勤 8h 以內
        const applyPub1Row  = applyBaseRow + 8;       // 國定 1.34
        const applyPub2Row  = applyBaseRow + 9;       // 國定 1.67
        const applyTotalRow = applyBaseRow + 10;

        // 左側「金額」C 欄（E2：整月不在職的月薪制本薪固定為 0，不連動月薪）
        setF(`C${applyBaseRow}`, (notEmployedMonth && salaryType === 'monthly') ? '0' : `${SAL}`);
        if (regularDays > 0) {
            // 例假日 N 天 = 月薪/240 × 8h × 2（base + comp）× 天數
            setF(`C${applyOt2Row}`, `${SAL}/${DIV}*${LABOR.STANDARD_HOURS}*${RT.REGULAR}*${regularDays}`);
        }
        if (publicDays > 0) {
            // 國定假日 N 天 = 月薪/240 × 8h × 天數
            setF(`C${applyRest1Row}`, `${SAL}/${DIV}*${LABOR.STANDARD_HOURS}*${publicDays}`);
        }

        // 右側「時數」G 欄：直接引用 sumRow 對應段（時數區已右移 2 欄 → K~R）
        const HOUR_REF = [
            [applyBaseRow,  'K'], [applyOt2Row,   'L'],
            [applyRest1Row, 'M'], [applyRest2Row, 'N'], [applyRest3Row, 'O'],
            [applyReg2Row,  'P'],
            [applyPub1Row,  'Q'], [applyPub2Row,  'R'],
        ];
        HOUR_REF.forEach(([r, col]) => setF(`G${r}`, `${col}${sumRow}`));

        // 右側「加班費」H 欄：引用 payRow 對應段
        const PAY_REF = [
            [applyBaseRow,  'K'], [applyOt2Row,   'L'],
            [applyRest1Row, 'M'], [applyRest2Row, 'N'], [applyRest3Row, 'O'],
            [applyReg2Row,  'P'],
            [applyPub1Row,  'Q'], [applyPub2Row,  'R'],
        ];
        PAY_REF.forEach(([r, col]) => setF(`H${r}`, `${col}${payRow}`));

        // 例假日出勤 8h 以內 H 欄不設金額：base+comp 已合併到左側 C 欄
        // 「例假日 N 天（含補休折現）」（避免在右側再算一次 3000 變成重複）。

        // 應發合計：C 欄 = 三個項目加總；H 欄 = 加班費合計（所有 H 加總）
        setF(`C${applyTotalRow}`, `SUM(C${applyBaseRow}:C${applyRest1Row})`);
        setF(`H${applyTotalRow}`, `SUM(H${applyBaseRow}:H${applyPub2Row})`);

        // (5) 應扣金額區
        const deductTitleRow = applyTotalRow + 2;       // 「應扣金額」+ grossTotal
        // grossTotal = 應發左側 + 加班費合計
        setF(`H${deductTitleRow}`, `C${applyTotalRow}+H${applyTotalRow}`);

        // 各扣款行：勞保 / 健保 / (自提) / (住宿) / (所得稅)
        // 費率取自 js/labor-hours.js 的 laborYearConfig(薪資年度)；健保 5.17% × 員工 30%（不分國籍）
        //
        // ⚠️ 全部用 ROUND(...,0) 包起來：政府規定保費四捨五入到「元」（整數），
        //    沒 ROUND 會在 29,500 級顯示 678.5 等小數，與官方分擔金額表不符。
        let curRow = deductTitleRow + 1;
        // 員工自付率取自 labor-hours.js（0.023 / 0.025 字面值，見該檔註解說明
        // 為何不寫成 0.115 × 0.20 —— 浮點乘積差一個 ulp，Math.round 會差 1 元）
        const laborRateExcel = empNationality === 'foreign'
            ? _yc.laborEmployeeForeign
            : _yc.laborEmployeeTw;
        setF(`D${curRow}`, `-ROUND(${insuredSalary}*${laborRateExcel},0)`); curRow++;
        setF(`D${curRow}`,
            `-ROUND(${insuredSalary}*${LABOR.INSURANCE.HEALTH_TOTAL}*${LABOR.INSURANCE.HEALTH_EMPLOYEE_SHARE},0)`);
        curRow++;
        if (pensionRate > 0) {
            setF(`D${curRow}`, `-ROUND(${insuredSalary}*${pensionRate}/100,0)`); curRow++;
        }
        if (housingDed > 0) {
            setF(`D${curRow}`, `-${housingDed}`); curRow++;
        }
        // 所得稅 = -(應發總額 − 缺勤/請假扣薪) × 稅率。
        // 缺勤扣薪就排在所得稅的下一列且 D 欄為負值，故直接相加即為稅基
        // （Excel 可往下參照，非循環參照）；沒有缺勤列時退回只用應發總額。
        if (incomeTaxRate > 0 && incomeTaxDed > 0) {
            const hasAbsenceRow = salaryType === 'monthly' && absenceDed > 0;
            const taxBase = hasAbsenceRow
                ? `H${deductTitleRow}+D${curRow + 1}`
                : `H${deductTitleRow}`;
            setF(`D${curRow}`, `-ROUND((${taxBase})*${incomeTaxRate}/100,0)`); curRow++;
        }
        // 缺勤/請假倒扣（月薪制）：日薪 = 月薪($V$1)/30 × 扣薪日數。與 personalRows
        // 同條件、同位置，維持 aoa 與公式列對齊。
        if (salaryType === 'monthly' && absenceDed > 0) {
            setF(`D${curRow}`, `-ROUND(${SAL}/30*${absenceDeductDays},0)`); curRow++;
        }

        // 應扣合計（curRow 是空白行的下一行）
        const deductTotalRow = curRow + 1;
        setF(`D${deductTotalRow}`, `SUM(D${deductTitleRow + 1}:D${curRow - 1})`);

        // 小計 / 實支額
        const subtotalRow = deductTotalRow + 2;
        const finalRow = subtotalRow + 1;
        setF(`D${subtotalRow}`, `H${deductTitleRow}+D${deductTotalRow}`);
        setF(`D${finalRow}`, `D${subtotalRow}`);
    }

    // 欄寬（A~W 共 23 欄）
    ws1['!cols'] = [
        { wch: 8 },   // A 日類型標記
        { wch: 6 },   // B 星期 / 員工名
        { wch: 10 },  // C 日期 / 年份
        { wch: 7 },   // D 上班1
        { wch: 7 },   // E 下班1
        { wch: 7 },   // F 上班2
        { wch: 7 },   // G 下班2
        { wch: 10 },  // H 推估上班
        { wch: 10 },  // I 推估下班
        { wch: 11 },  // J 加班時數
        { wch: 12 },  // K 平日2H以內
        { wch: 14 },  // L 平日3~4H以上
        { wch: 14 },  // M 休息日2H以內
        { wch: 12 },  // N 休息日3~8H
        { wch: 13 },  // O 休息日9H以上
        { wch: 13 },  // P 例假日8H以上
        { wch: 16 },  // Q 國定假日9~10H
        { wch: 18 },  // R 國定假日11~12H以上
        { wch: 11 },  // S 扣休息(分)
        { wch: 14 },  // T 突發事件工時(h)
        { wch: 10 },  // U 月薪標籤／合計列的「加班總時」標籤
        { wch: 12 },  // V 月薪數值／合計列的加班總時數值
        { wch: 44 },  // W 備註（不採計的補卡）
    ];
    ws2['!cols'] = [{ wch: 16 }, { wch: 60 }];

    // sheet 名用員工名（範本習慣）
    const sheetName = String(employeeName).replace(/[\/\\:\*\?"<>\|\[\]]/g, '').slice(0, 31) || '薪資';
    XLSX.utils.book_append_sheet(wb, ws1, sheetName);
    XLSX.utils.book_append_sheet(wb, ws2, '規則說明');

    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([wbout], { type: 'application/octet-stream' });

    // 安全檔名
    const safeName = String(employeeName).replace(/[\/\\:\*\?"<>\|]/g, '').replace(/\s+/g, '_');
    const filename = `${safeName}-${monthKey}-薪資詳細.xlsx`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

/**
 * 註冊「詳細薪資 Excel」按鈕事件
 */
function setupDetailedPayrollExport() {
    const btn = document.getElementById('export-detailed-payroll-btn');
    if (!btn || btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';

    btn.addEventListener('click', async () => {
        const userId = adminSelectedUserId
            || (currentManagingEmployee && currentManagingEmployee.userId)
            || (document.getElementById('admin-select-employee-mgmt')?.value);
        if (!userId) {
            showNotification(t('MSG_PLEASE_SELECT_EMPLOYEE_ALERT') || '請先選擇員工', 'error');
            return;
        }

        // 直接讀權威狀態 adminCurrentDate，理由同 setupAdminExport
        const exportDate = adminCurrentDate || new Date();
        const year = exportDate.getFullYear();
        const month = exportDate.getMonth();

        const restoreBtn = _adminSetButtonBusy(btn);
        try {
            // B2：SheetJS 是按需載入的，要先等它載完才能檢查 / 使用
            // （原本先檢查 typeof XLSX，第一次按一定失敗）
            await ensureXLSX();
            await handleDetailedPayrollExport(userId, year, month);
            showNotification(_tt('MSG_EXPORT_SUCCESS', '匯出成功'), 'success');
        } catch (err) {
            console.error('詳細薪資 Excel 匯出失敗', err);
            showNotification(_adminExportErrorText(err), 'error');
        } finally {
            restoreBtn();
        }
    });
}

if (typeof window !== 'undefined') {
    window.handleDetailedPayrollExport = handleDetailedPayrollExport;
}

// #endregion
// ===================================

function setupTestNotificationButton() {
    const btn = document.getElementById('test-notification-btn');
    if (!btn || btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';

    btn.addEventListener('click', async () => {
        const loadingText = t('LOADING') || '處理中...';
        generalButtonState(btn, 'processing', loadingText);
        try {
            const res = await callApifetch({ action: 'testNotification' }, 'loadingMsg');
            if (res && res.ok) {
                const adminCount = res.adminCount != null ? res.adminCount : '';
                // U-M8：res.msg 是後端訊息（可能是英文），一律用本地文案
                showNotification(
                    `${t('TEST_NOTIFICATION_SUCCESS')}${t('TEST_NOTIFICATION_ADMIN_COUNT', { count: adminCount })}`,
                    'success'
                );
            } else {
                showNotification(_errText(res, 'TEST_NOTIFICATION_FAILED'), 'error');
            }
        } catch (err) {
            console.error('testNotification 失敗', err);
            showNotification(t('NETWORK_ERROR') || '網路錯誤', 'error');
        } finally {
            generalButtonState(btn, 'idle');
        }
    });
}

// 休息時間設定編輯器
/**
 * 等資料的期間管理員已經換了員工或月份 → 這次結果過期，不要畫上去
 * （否則慢的那次回來會把畫面蓋回上一位員工 / 上個月，B4）。
 */
function _isStaleAdminRender(userId, monthKey) {
    return userId !== adminSelectedUserId || monthKey !== formatAdminMonthKey(adminCurrentDate);
}

/**
 * Phase 6：本月打卡紀錄表格（含篩選與排序）
 *
 * 桌機：HTML table（日期 / 上班 / 下班 / 工時 / 地點 / 狀態），點表頭可切換排序
 * 手機：每筆 card（垂直堆疊欄位）
 * Toolbar：狀態篩選 dropdown + 排序欄位 dropdown + 升降序切換
 *
 * 來源：dailyStatus（與其他卡共用 loadMonthDetailData cache）
 */
async function renderEmployeePunchTable(userId, date) {
    const card = document.getElementById('employee-punch-table-card');
    if (!card) return;
    const titleHtml = `
        <h3 data-i18n="PUNCH_TABLE_TITLE"
            class="text-base font-semibold text-gray-700 dark:text-gray-200 mb-3">
            <i class="fas fa-table mr-2 text-emerald-500"></i>${t('PUNCH_TABLE_TITLE')}
        </h3>`;

    if (!userId) {
        card.innerHTML = titleHtml +
            `<p class="dashboard-placeholder">${t('MSG_PLEASE_SELECT_EMPLOYEE') || '請先選擇員工'}</p>`;
        renderTranslations(card);
        return;
    }

    card.innerHTML = titleHtml + `<p class="dashboard-placeholder">…</p>`;

    const d = date || new Date();
    const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

    let dailyStatus = [];
    try {
        // Phase L3：取 enriched 版本（含 laborStats），cache 與其他 render 共用
        dailyStatus = await loadEnrichedMonthData(month, userId);
    } catch (err) {
        console.error('renderEmployeePunchTable fetch 失敗：', err);
        if (_isStaleAdminRender(userId, month)) return;
        // E1：取不到資料 ≠ 本月無打卡紀錄
        card.innerHTML = titleHtml + _adminMonthErrHtml(err);
        renderTranslations(card);
        return;
    }
    if (_isStaleAdminRender(userId, month)) return;

    if (!dailyStatus || dailyStatus.length === 0) {
        card.innerHTML = titleHtml +
            `<p class="dashboard-placeholder">${t('TABLE_NO_DATA') || '本月無打卡紀錄'}</p>`;
        renderTranslations(card);
        return;
    }

    // ===== 篩選/排序 state（card scope，每次 dropdown change 直接重渲染 rows）=====
    // 從 dailyStatus 萃取出現過的 reason 作為 filter options（避免顯示無資料的選項）
    const seenReasons = [...new Set(dailyStatus.map((d) => d.reason).filter(Boolean))];
    let filterReason = 'ALL';
    // Phase L4：sortBy 增加勞基法分段欄位
    let sortBy = 'date';   // 'date' | 'punchInTime' | 'punchOutTime' | 'hours' | 'plainOt' | 'restTotal'
    let sortDir = 'desc';  // 'asc' | 'desc'

    // Phase L4：從 laborStats 取分段加總（給排序用）
    const plainOtOf = (day) => {
        const s = day && day.laborStats;
        return s ? Number(s.ot1 || 0) + Number(s.ot2 || 0) : 0;
    };
    const restTotalOf = (day) => {
        const s = day && day.laborStats;
        return s ? Number(s.rest_ot1 || 0) + Number(s.rest_ot2 || 0) + Number(s.rest_ot3 || 0) : 0;
    };

    // 比較函式：時間/字串字典序、數字比大小、勞基法分段加總
    // 注意：sortBy === 'hours' 用 net（laborStats.net 已扣休息），與表格顯示一致
    const netOf = (day) => {
        const s = day && day.laborStats;
        return s && typeof s.net === 'number' ? s.net : Number(day.hours || 0);
    };
    const cmp = (a, b) => {
        let av, bv;
        if (sortBy === 'hours') {
            av = netOf(a); bv = netOf(b);
        } else if (sortBy === 'plainOt') {
            av = plainOtOf(a); bv = plainOtOf(b);
        } else if (sortBy === 'restTotal') {
            av = restTotalOf(a); bv = restTotalOf(b);
        } else {
            av = String(a[sortBy] || ''); bv = String(b[sortBy] || '');
        }
        if (av < bv) return sortDir === 'asc' ? -1 : 1;
        if (av > bv) return sortDir === 'asc' ? 1 : -1;
        return 0;
    };
    const applyFilterSort = () => {
        let rows = dailyStatus;
        if (filterReason !== 'ALL') rows = rows.filter((r) => r.reason === filterReason);
        return [...rows].sort(cmp);
    };

    // Phase L4：依日期類型把 laborStats 簡化成可讀字串
    //   workday: 「平日 8 +OT 0.5」
    //   rest:    「休息日 4」
    //   public:  「國定 6」
    //   regular: 「例假 +16」
    const laborBreakdownText = (day) => {
        const s = day && day.laborStats;
        if (!s) return '';
        const fmt = (n) => {
            const v = Number(n || 0);
            return v % 1 === 0 ? String(v) : v.toFixed(1);
        };
        switch (s.kind) {
            case 'workday': {
                const ot = Number(s.ot1 || 0) + Number(s.ot2 || 0);
                const normal = Number(s.normal || 0);
                if (normal === 0 && ot === 0) return '';
                return ot > 0
                    ? `${t('LABOR_NORMAL_HOURS')} ${fmt(normal)} + OT ${fmt(ot)}`
                    : `${t('LABOR_NORMAL_HOURS')} ${fmt(normal)}`;
            }
            case 'rest': {
                const total = Number(s.rest_ot1 || 0) + Number(s.rest_ot2 || 0) + Number(s.rest_ot3 || 0);
                if (total === 0) return '';
                return `${t('DAY_KIND_REST_DAY')} ${fmt(total)}`;
            }
            case 'public': {
                // 統一顯示「實際淨工時」（不混入 base 8h 保證概念）
                const net = Number(s.net || 0);
                if (net === 0) return '';
                return `${t('DAY_KIND_PUBLIC_HOLIDAY')} ${fmt(net)}`;
            }
            case 'regular': {
                // 統一顯示「實際淨工時」（base + comp 是工資保證，不算工時）
                const net = Number(s.net || 0);
                if (net === 0) return '';
                return `${t('DAY_KIND_REGULAR_LEAVE')} +${fmt(net)}`;
            }
            default:
                return '';
        }
    };

    // 每筆萃取地點：去重 record.location，取非空
    // B10：「系統虛擬卡」與請假紀錄的假別（存在 location 欄）要翻成目前語言
    const locationOf = (day) => {
        const set = new Set();
        (day.record || []).forEach((r) => {
            let loc = (r.location || '').trim();
            if (loc === '系統虛擬卡') loc = _tt('LOCATION_VIRTUAL_PUNCH', loc);
            else if (loc && r.adjustmentType === '系統請假記錄') loc = leaveKindLabel(loc);
            if (loc) set.add(loc);
        });
        const arr = [...set];
        if (arr.length === 0) return '–';
        if (arr.length === 1) return arr[0];
        return `${arr[0]} (+${arr.length - 1})`;
    };

    const reasonBadge = (reason) => {
        if (!reason) return '–';
        // 使用既有 STATUS_* i18n keys
        const cls = (() => {
            switch (reason) {
                case 'STATUS_PUNCH_NORMAL':
                case 'STATUS_LEAVE_APPROVED':
                case 'STATUS_VACATION_APPROVED':
                case 'STATUS_REPAIR_APPROVED':
                    return 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-200';
                case 'STATUS_LEAVE_PENDING':
                case 'STATUS_VACATION_PENDING':
                case 'STATUS_REPAIR_PENDING':
                    return 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900 dark:text-yellow-200';
                case 'STATUS_BOTH_MISSING':
                case 'STATUS_PUNCH_IN_MISSING':
                case 'STATUS_PUNCH_OUT_MISSING':
                    return 'bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-200';
                default:
                    return 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200';
            }
        })();
        return `<span data-i18n="${reason}" class="text-xs font-semibold px-2 py-0.5 rounded ${cls}">${t(reason) || reason}</span>`;
    };

    // ===== Toolbar HTML =====
    const filterOptions = `<option value="ALL" data-i18n="TABLE_FILTER_ALL">${t('TABLE_FILTER_ALL')}</option>` +
        seenReasons.map((reason) => `<option value="${reason}" data-i18n="${reason}">${t(reason) || reason}</option>`).join('');

    const sortFields = [
        { val: 'date', i18n: 'TABLE_HEADER_DATE' },
        { val: 'punchInTime', i18n: 'TABLE_HEADER_PUNCH_IN' },
        { val: 'punchOutTime', i18n: 'TABLE_HEADER_PUNCH_OUT' },
        { val: 'hours', i18n: 'TABLE_HEADER_HOURS' },
        // Phase L4：依勞基法分段加總排序
        { val: 'plainOt', i18n: 'TABLE_SORT_PLAIN_OT' },
        { val: 'restTotal', i18n: 'TABLE_SORT_REST_TOTAL' },
    ];
    const sortFieldOptions = sortFields.map((s) =>
        `<option value="${s.val}" data-i18n="${s.i18n}">${t(s.i18n)}</option>`
    ).join('');

    const inputCls = 'p-2 text-sm rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-800 dark:text-white';
    const toolbarHtml = `
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:end;margin-bottom:0.75rem;">
            <div style="flex:1 1 160px;min-width:140px;">
                <label for="emp-punch-filter" class="block text-xs text-gray-500 dark:text-gray-400 mb-1" data-i18n="TABLE_FILTER_LABEL">${t('TABLE_FILTER_LABEL')}</label>
                <select id="emp-punch-filter" class="${inputCls}" style="width:100%;">${filterOptions}</select>
            </div>
            <div style="flex:1 1 140px;min-width:120px;">
                <label for="emp-punch-sort-by" class="block text-xs text-gray-500 dark:text-gray-400 mb-1" data-i18n="TABLE_SORT_LABEL">${t('TABLE_SORT_LABEL')}</label>
                <select id="emp-punch-sort-by" class="${inputCls}" style="width:100%;">${sortFieldOptions}</select>
            </div>
            <div style="flex:0 0 auto;">
                <button id="emp-punch-sort-dir" type="button"
                    class="${inputCls}"
                    style="cursor:pointer;font-weight:600;min-width:60px;"
                    title="${t('TABLE_SORT_DESC')}" aria-label="${t('TABLE_SORT_DESC')}">↓</button>
            </div>
        </div>`;

    // 表頭可點切換排序：點擊欄位設定 sortBy；同欄再點切換方向
    const headerHtml = (i18n, field) => {
        const arrow = (sortBy === field) ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
        const clickable = field !== '_';
        return `<th data-sort="${field}" class="py-2 px-3 text-left text-xs font-semibold text-gray-600 dark:text-gray-300"
            style="${clickable ? 'cursor:pointer;user-select:none;' : ''}">
            <span data-i18n="${i18n}">${t(i18n)}</span>${arrow}
        </th>`;
    };

    function rerenderTableBodies(rows) {
        const tableRowsHtml = rows.map((day) => {
            const breakdown = laborBreakdownText(day);
            const breakdownHtml = breakdown
                ? `<div class="text-gray-500 dark:text-gray-400" style="font-size:0.7rem;margin-top:2px;">${escapeHtml(breakdown)}</div>`
                : '';
            return `
            <tr class="border-b border-gray-200 dark:border-gray-700">
                <td class="py-2 px-3 text-sm font-medium text-gray-700 dark:text-gray-200">${escapeHtml(day.date || '')}</td>
                <td class="py-2 px-3 text-sm text-gray-600 dark:text-gray-300">${escapeHtml(day.punchInTime || '–')}</td>
                <td class="py-2 px-3 text-sm text-gray-600 dark:text-gray-300">${escapeHtml(day.punchOutTime || '–')}</td>
                <td class="py-2 px-3 text-sm text-gray-600 dark:text-gray-300">
                    <div>${netOf(day).toFixed(1)}</div>
                    ${breakdownHtml}
                </td>
                <td class="py-2 px-3 text-sm text-gray-600 dark:text-gray-300">${escapeHtml(locationOf(day))}</td>
                <td class="py-2 px-3">${reasonBadge(day.reason)}</td>
            </tr>`;
        }).join('');
        const cardRowsHtml = rows.map((day) => {
            const breakdown = laborBreakdownText(day);
            const breakdownLine = breakdown
                ? `<div class="text-gray-500 dark:text-gray-400" style="font-size:0.7rem;margin-top:6px;">
                    <i class="fas fa-balance-scale mr-1"></i>${escapeHtml(breakdown)}
                   </div>`
                : '';
            return `
            <li class="emp-punch-card-row p-3 bg-gray-50 dark:bg-gray-700 rounded-md">
                <div class="flex justify-between items-center mb-2">
                    <span class="text-sm font-semibold text-gray-700 dark:text-gray-200">${day.date || ''}</span>
                    ${reasonBadge(day.reason)}
                </div>
                <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;font-size:0.75rem;" class="text-gray-500 dark:text-gray-400">
                    <div><span data-i18n="TABLE_HEADER_PUNCH_IN">${t('TABLE_HEADER_PUNCH_IN')}</span><br><span class="text-gray-800 dark:text-gray-100" style="font-weight:600;">${day.punchInTime || '–'}</span></div>
                    <div><span data-i18n="TABLE_HEADER_PUNCH_OUT">${t('TABLE_HEADER_PUNCH_OUT')}</span><br><span class="text-gray-800 dark:text-gray-100" style="font-weight:600;">${day.punchOutTime || '–'}</span></div>
                    <div><span data-i18n="TABLE_HEADER_HOURS">${t('TABLE_HEADER_HOURS')}</span><br><span class="text-gray-800 dark:text-gray-100" style="font-weight:600;">${netOf(day).toFixed(1)}</span></div>
                </div>
                ${breakdownLine}
                <div style="font-size:0.75rem;margin-top:6px;" class="text-gray-500 dark:text-gray-400">
                    <span data-i18n="TABLE_HEADER_LOCATION">${t('TABLE_HEADER_LOCATION')}</span>：<span class="text-gray-800 dark:text-gray-100">${escapeHtml(locationOf(day))}</span>
                </div>
            </li>`;
        }).join('');
        const tbody = card.querySelector('table tbody');
        const cardList = card.querySelector('.emp-punch-card-list');
        // ✅ XSS 防護：locationOf(day) 內容源自 attendance.locationName（admin 可任填），需淨化
        // B1：DOMPurify 淨化「單獨的 <tr> 片段」時，解析器會把 <tr>/<td> 當成不合法的位置而剝掉，
        // 表格只剩一坨文字。所以連同 <table><tbody> 一起淨化，再把淨化後的列搬進真正的 tbody。
        if (tbody) {
            const holder = document.createElement('template');
            holder.innerHTML = DOMPurify.sanitize(`<table><tbody>${tableRowsHtml}</tbody></table>`);
            tbody.replaceChildren(...holder.content.querySelectorAll('tbody > tr'));
        }
        if (cardList) cardList.innerHTML = DOMPurify.sanitize(cardRowsHtml);
        // table 內的 badge 仍含 data-i18n，確保切語言時有效
        renderTranslations(tbody);
        renderTranslations(cardList);
    }

    function rerenderHeaders() {
        const thead = card.querySelector('table thead');
        if (!thead) return;
        thead.innerHTML = `<tr style="background:rgba(99,102,241,0.06);">
            ${headerHtml('TABLE_HEADER_DATE', 'date')}
            ${headerHtml('TABLE_HEADER_PUNCH_IN', 'punchInTime')}
            ${headerHtml('TABLE_HEADER_PUNCH_OUT', 'punchOutTime')}
            ${headerHtml('TABLE_HEADER_HOURS', 'hours')}
            ${headerHtml('TABLE_HEADER_LOCATION', '_')}
            ${headerHtml('TABLE_HEADER_STATUS', '_')}
        </tr>`;
        thead.querySelectorAll('th[data-sort]').forEach((th) => {
            const field = th.dataset.sort;
            if (field === '_') return;
            th.addEventListener('click', () => {
                if (sortBy === field) sortDir = (sortDir === 'asc' ? 'desc' : 'asc');
                else { sortBy = field; sortDir = (field === 'date' ? 'desc' : 'asc'); }
                syncToolbarFromState();
                rerenderHeaders();
                rerenderTableBodies(applyFilterSort());
            });
        });
    }

    function syncToolbarFromState() {
        const sortBySel = card.querySelector('#emp-punch-sort-by');
        const sortDirBtn = card.querySelector('#emp-punch-sort-dir');
        if (sortBySel) sortBySel.value = sortBy;
        if (sortDirBtn) {
            sortDirBtn.textContent = sortDir === 'asc' ? '↑' : '↓';
            sortDirBtn.title = sortDir === 'asc' ? (t('TABLE_SORT_ASC') || 'Asc') : (t('TABLE_SORT_DESC') || 'Desc');
            sortDirBtn.setAttribute('aria-label', sortDirBtn.title);
        }
    }

    card.innerHTML = titleHtml + toolbarHtml + `
        <!-- 桌機 table -->
        <div class="emp-punch-table-wrap" style="overflow-x:auto;">
            <table style="width:100%;border-collapse:collapse;">
                <thead></thead>
                <tbody></tbody>
            </table>
        </div>
        <!-- 手機 card 列表 -->
        <ul class="emp-punch-card-list" style="display:none;list-style:none;padding:0;margin:0;"></ul>`;
    rerenderHeaders();
    rerenderTableBodies(applyFilterSort());
    renderTranslations(card);

    // toolbar 事件綁定
    const filterSel = card.querySelector('#emp-punch-filter');
    const sortBySel = card.querySelector('#emp-punch-sort-by');
    const sortDirBtn = card.querySelector('#emp-punch-sort-dir');
    if (filterSel) {
        filterSel.addEventListener('change', () => {
            filterReason = filterSel.value;
            rerenderTableBodies(applyFilterSort());
        });
    }
    if (sortBySel) {
        sortBySel.addEventListener('change', () => {
            sortBy = sortBySel.value;
            rerenderHeaders();
            rerenderTableBodies(applyFilterSort());
        });
    }
    if (sortDirBtn) {
        sortDirBtn.addEventListener('click', () => {
            sortDir = sortDir === 'asc' ? 'desc' : 'asc';
            syncToolbarFromState();
            rerenderHeaders();
            rerenderTableBodies(applyFilterSort());
        });
    }
}

/**
 * Phase 5：連續上工天數 + 請假/休假統計（純前端從 dailyStatus 推導）
 *
 * 連續上工：從今天反向掃描，連續 STATUS_PUNCH_NORMAL 的天數
 *   中斷規則：
 *   - PUNCH_NORMAL                    → +1
 *   - LEAVE/VACATION_APPROVED         → skip 不算也不中斷
 *   - 國定假日 / 例假日 (週日)         → skip
 *   - 其他狀態（缺打卡/異常/未來日）    → 中斷
 *
 * 請假統計：scan dailyStatus，找出 reason='STATUS_LEAVE_APPROVED' /
 *   'STATUS_VACATION_APPROVED' 的日子，從 record 裡 adjustmentType=
 *   '系統請假記錄' 的 location 欄位取請假類別（年假/病假/事假/...），
 *   按類別計天數。
 *
 * @param {string|null} userId
 * @param {Date}        date
 */
async function renderEmployeeStreakAndLeaveStats(userId, date) {
    const streakCard = document.getElementById('employee-streak-card');
    const leaveCard = document.getElementById('employee-leave-stats-card');
    if (!streakCard || !leaveCard) return;

    const titleStreak = `<h3 data-i18n="CONSECUTIVE_WORKDAYS_TITLE"
        class="text-base font-semibold text-gray-700 dark:text-gray-200 mb-2">
        <i class="fas fa-fire mr-2 text-orange-500"></i>${t('CONSECUTIVE_WORKDAYS_TITLE')}</h3>`;
    const titleLeave = `<h3 data-i18n="LEAVE_STATS_TITLE"
        class="text-base font-semibold text-gray-700 dark:text-gray-200 mb-2">
        <i class="fas fa-umbrella-beach mr-2 text-cyan-500"></i>${t('LEAVE_STATS_TITLE')}</h3>`;

    if (!userId) {
        streakCard.innerHTML = titleStreak +
            `<p class="dashboard-placeholder">${t('MSG_PLEASE_SELECT_EMPLOYEE') || '請先選擇員工'}</p>`;
        leaveCard.innerHTML = titleLeave +
            `<p class="dashboard-placeholder">${t('MSG_PLEASE_SELECT_EMPLOYEE') || '請先選擇員工'}</p>`;
        renderTranslations(streakCard);
        renderTranslations(leaveCard);
        return;
    }

    // 載入中
    streakCard.innerHTML = titleStreak + `<p class="dashboard-placeholder">…</p>`;
    leaveCard.innerHTML = titleLeave + `<p class="dashboard-placeholder">…</p>`;

    const d = date || new Date();
    const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

    let dailyStatus = [];
    try {
        // Phase L3：取 enriched 版本，cache 與其他 render 共用
        dailyStatus = await loadEnrichedMonthData(month, userId);
    } catch (err) {
        console.error('renderEmployeeStreakAndLeaveStats fetch 失敗：', err);
        if (_isStaleAdminRender(userId, month)) return;
        // E1：取不到資料不可顯示成 0 天
        streakCard.innerHTML = titleStreak + _adminMonthErrHtml(err);
        leaveCard.innerHTML = titleLeave + _adminMonthErrHtml(err);
        renderTranslations(streakCard);
        renderTranslations(leaveCard);
        return;
    }
    if (_isStaleAdminRender(userId, month)) return;

    // ===== 連續上工：從「昨天」往前掃 =====
    // 規則：當天有「上班」或「下班」其一打卡即算 +1；
    // 完全沒打卡（含請假/休假/國定假日）→ 中斷
    // 起點為昨天：今天還沒過完，無從判斷
    const byDate = {};
    (dailyStatus || []).forEach((day) => { if (day.date) byDate[day.date] = day; });
    const fmtKey = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    const today = new Date();
    let streak = 0;
    const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    for (let i = 0; i < 60; i++) {
        const key = fmtKey(cursor);
        const day = byDate[key];
        if (day && (day.punchInTime || day.punchOutTime)) {
            streak += 1;
            cursor.setDate(cursor.getDate() - 1);
        } else {
            break;
        }
    }

    // 連續上工：大數字置中顯示
    streakCard.innerHTML = titleStreak + `
        <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:1rem 0;">
            <div style="font-size:4rem;font-weight:800;line-height:1;color:#ea580c;">${streak}</div>
            <div data-i18n="CONSECUTIVE_DAYS_UNIT" class="text-gray-500 dark:text-gray-400" style="font-size:0.95rem;margin-top:0.5rem;">${t('CONSECUTIVE_DAYS_UNIT') || '天'}</div>
        </div>`;
    renderTranslations(streakCard);

    // ===== 請假/休假統計：請假與休假分開計 =====
    // attendance.type 是中文「請假」/「休假」（submitLeave 寫入）
    // 請假組：員工提出的「不可預期/個人事務」(病假/事假/其他)
    // 休假組：使用「年假/特休/補休」等假別（休息日）
    const leaveStats = {};
    const vacationStats = {};
    (dailyStatus || []).forEach((day) => {
        if (day.reason !== 'STATUS_LEAVE_APPROVED' && day.reason !== 'STATUS_VACATION_APPROVED') return;
        const leaveRec = (day.record || []).find((r) => r.adjustmentType === '系統請假記錄');
        if (!leaveRec) return;
        // U-M4：leaveRec.location 可能是舊的各語言文字（'Nghỉ ốm'/'Izin Sakit'）
        // 或新的固定代碼（'sick'）。先正規化成代碼再累加，否則同一種病假會被
        // 拆成好幾類；認不出的自由文字保留原樣當一類。
        const raw = leaveRec.location || '';
        const category = raw ? leaveKindStatKey(raw) : _tt('LEAVE_OTHER', '其他');
        if (leaveRec.type === '休假') {
            vacationStats[category] = (vacationStats[category] || 0) + 1;
        } else {
            // 預設視為請假（含 type 為空或 '請假'）
            leaveStats[category] = (leaveStats[category] || 0) + 1;
        }
    });

    const leaveEntries = Object.entries(leaveStats).sort((a, b) => b[1] - a[1]);
    const vacationEntries = Object.entries(vacationStats).sort((a, b) => b[1] - a[1]);

    // ===== 異常統計：scan 月初 ~ 昨天 =====
    // 完全沒記錄 → 算「未打卡」(STATUS_BOTH_MISSING)
    // 有部分記錄但缺上/下班 → 各別算
    const abnormalStats = { both: 0, in: 0, out: 0 };
    const monthFirst = new Date(d.getFullYear(), d.getMonth(), 1);
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    // 只 scan 該月內 + 不超過昨天的日子
    const monthEndExclusive = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const scanEnd = yesterday < monthEndExclusive ? yesterday : new Date(monthEndExclusive.getTime() - 86400000);
    // B9：完全沒紀錄的日子，只有「應上班的平日」才算未打卡。
    // 週末、國定假日（getDayKind 不是 workday）不算；補班日 getDayKind 會回 workday，照算。
    // 到職前 / 離職後也不算。未來日本來就不在掃描範圍（只掃到昨天）。
    const isExpectedWorkday = (key) => _adminIsExpectedWorkday(userId, key);
    for (let scan = new Date(monthFirst); scan <= scanEnd; scan.setDate(scan.getDate() + 1)) {
        const key = fmtKey(scan);
        const day = byDate[key];
        if (!day) {
            if (isExpectedWorkday(key)) abnormalStats.both += 1;
        } else if (day.reason === 'STATUS_BOTH_MISSING') {
            abnormalStats.both += 1;
        } else if (day.reason === 'STATUS_PUNCH_IN_MISSING') {
            abnormalStats.in += 1;
        } else if (day.reason === 'STATUS_PUNCH_OUT_MISSING') {
            abnormalStats.out += 1;
        }
    }
    const abnormalEntries = [
        ['ABNORMAL_BOTH_MISSING', abnormalStats.both],
        ['ABNORMAL_IN_MISSING', abnormalStats.in],
        ['ABNORMAL_OUT_MISSING', abnormalStats.out],
    ].filter(([, n]) => n > 0);
    // 異常總數，0 也要顯示讓管理員確認
    const abnormalTotal = abnormalStats.both + abnormalStats.in + abnormalStats.out;

    if (leaveEntries.length === 0 && vacationEntries.length === 0 && abnormalTotal === 0) {
        leaveCard.innerHTML = titleLeave +
            `<p class="dashboard-placeholder">${t('LEAVE_NO_RECORDS') || '本月無紀錄'}</p>`;
        renderTranslations(leaveCard);
        return;
    }

    const unit = t('CONSECUTIVE_DAYS_UNIT') || '天';
    // B18：顏色改用有深色版本的 class（原本寫死的 #4b5563 在深色卡片上對比只有 1.94）
    const LABEL_CLS = 'text-gray-700 dark:text-gray-200';
    const TOTAL_CLS = 'text-gray-500 dark:text-gray-400';
    const sectionHtml = (groupKey, colorCls, entries, useI18nKeyAsLabel = false) => {
        if (entries.length === 0) return '';
        const total = entries.reduce((s, [, n]) => s + n, 0);
        const itemsHtml = entries.map(([cat, days]) => {
            // U-M4：假別分組 key 是代碼時，掛上對應的 i18n key，切語言會自動更新；
            // 認不出的舊自由文字則原樣顯示（不硬翻）。
            const kindI18nKey = LEAVE_KIND_I18N[cat] || null;
            const label = useI18nKeyAsLabel
                ? `<span data-i18n="${escapeHtml(cat)}" class="${LABEL_CLS}">${escapeHtml(t(cat))}</span>`
                : (kindI18nKey
                    ? `<span data-i18n="${escapeHtml(kindI18nKey)}" class="${LABEL_CLS}">${escapeHtml(_tt(kindI18nKey, cat))}</span>`
                    : `<span class="${LABEL_CLS}">${escapeHtml(cat)}</span>`);
            return `
            <li style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid rgba(156,163,175,0.18);font-size:0.875rem;">
                ${label}
                <span class="${colorCls} whitespace-nowrap" style="font-weight:700;">${days} ${unit}</span>
            </li>`;
        }).join('');
        return `
            <div style="margin-top:0.75rem;">
                <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:4px;">
                    <span data-i18n="${groupKey}" class="${colorCls}" style="font-size:0.8rem;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;">${t(groupKey)}</span>
                    <span class="${TOTAL_CLS}" style="font-size:0.75rem;">${total} ${unit}</span>
                </div>
                <ul style="margin:0;padding:0;list-style:none;">${itemsHtml}</ul>
            </div>`;
    };

    // 異常組永遠顯示：即使 0 天也讓管理員看到本月「無異常」
    const abnormalSectionHtml = (() => {
        const colorCls = 'text-purple-700 dark:text-purple-300';
        if (abnormalEntries.length === 0) {
            const unitTxt = t('CONSECUTIVE_DAYS_UNIT') || '天';
            return `
            <div style="margin-top:0.75rem;">
                <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:4px;">
                    <span data-i18n="ABNORMAL_GROUP" class="${colorCls}" style="font-size:0.8rem;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;">${t('ABNORMAL_GROUP')}</span>
                    <span class="${TOTAL_CLS}" style="font-size:0.75rem;">0 ${unitTxt}</span>
                </div>
            </div>`;
        }
        return sectionHtml('ABNORMAL_GROUP', colorCls, abnormalEntries, true);
    })();

    leaveCard.innerHTML = DOMPurify.sanitize(titleLeave +
        sectionHtml('LEAVE_GROUP_LEAVE', 'text-red-700 dark:text-red-300', leaveEntries) +
        sectionHtml('LEAVE_GROUP_VACATION', 'text-cyan-700 dark:text-cyan-300', vacationEntries) +
        abnormalSectionHtml);
    renderTranslations(leaveCard);
}

/**
 * Phase 4：員工申請紀錄整合（待審核 / 已批准 / 已拒絕 三 tab）
 *
 * 從擴充後的 getReviewRequest（接 userId + audit 參數）拉資料，
 * 渲染到員工 dashboard 的「申請紀錄」卡，待審核項目可直接 approve/reject。
 *
 * @param {string|null} userId       選中的員工 ID；null 重設為 placeholder
 * @param {string}      audit        '?' | 'v' | 'x'，預設 '?' (待審核)
 */
async function renderEmployeeRequestHistory(userId, audit = '?') {
    const card = document.getElementById('employee-request-history-card');
    if (!card) return;

    const titleHtml = `
        <h3 data-i18n="REQUEST_HISTORY_TITLE"
            class="text-base font-semibold text-gray-700 dark:text-gray-200 mb-3">
            <i class="fas fa-clipboard-list mr-2 text-indigo-500"></i>${t('REQUEST_HISTORY_TITLE')}
        </h3>`;

    if (!userId) {
        card.innerHTML = titleHtml +
            `<p class="dashboard-placeholder">${t('MSG_PLEASE_SELECT_EMPLOYEE') || '請先選擇員工'}</p>`;
        renderTranslations(card);
        return;
    }

    const tabs = [
        { audit: '?', i18n: 'REQUEST_TAB_PENDING' },
        { audit: 'v', i18n: 'REQUEST_TAB_APPROVED' },
        { audit: 'x', i18n: 'REQUEST_TAB_REJECTED' },
    ];
    const tabsHtml = tabs.map((tabItem) => {
        const active = tabItem.audit === audit;
        return `<button type="button" role="tab" aria-selected="${active ? 'true' : 'false'}" data-audit="${tabItem.audit}"
            class="emp-req-tab min-h-11${active ? ' active' : ''}">
            <span data-i18n="${tabItem.i18n}">${t(tabItem.i18n)}</span>
        </button>`;
    }).join('');

    card.innerHTML = titleHtml +
        `<div class="flex flex-wrap gap-2 mb-3" role="tablist">${tabsHtml}</div>` +
        `<div id="employee-request-body" class="dashboard-placeholder">…</div>`;

    // tab 切換
    card.querySelectorAll('.emp-req-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
            renderEmployeeRequestHistory(userId, btn.dataset.audit);
        });
    });
    renderTranslations(card);

    // 取資料（60 秒 cache：切 tab 回來不重抓；approve/reject 後會 invalidate）
    let res;
    try {
        const cacheKey = `${userId}-${audit}`;
        res = cacheManager.get('reviewRequest', cacheKey);
        if (!res) {
            res = await callApifetch({ action: 'getReviewRequest', userId, audit });
            if (res && res.ok) cacheManager.set('reviewRequest', cacheKey, res);
        }
    } catch (err) {
        console.error('renderEmployeeRequestHistory fetch 失敗：', err);
    }

    const body = card.querySelector('#employee-request-body');
    if (!body) return;
    if (!res || !res.ok) {
        body.textContent = t('MSG_FETCH_REVIEW_NETWORK_ERROR') || '載入失敗';
        return;
    }
    const items = res.reviewRequest || [];
    if (items.length === 0) {
        // U-L12：舊版顯示 VALUE_NA（「N/A」/「尚未提供」），使用者看不出是「沒有資料」
        // 還是「載入失敗」。依目前 tab 給明確的空狀態文案。
        const EMPTY_KEY = {
            '?': 'REQUEST_EMPTY_PENDING',
            'v': 'REQUEST_EMPTY_APPROVED',
            'x': 'REQUEST_EMPTY_REJECTED',
        };
        const EMPTY_FALLBACK = {
            '?': '目前沒有待審核的申請',
            'v': '目前沒有已批准的申請',
            'x': '目前沒有已退回的申請',
        };
        const key = EMPTY_KEY[audit] || 'REQUEST_EMPTY_PENDING';
        body.textContent = _tt(key, EMPTY_FALLBACK[audit] || '目前沒有申請紀錄');
        body.setAttribute('data-i18n', key);
        return;
    }

    // 顯示 list（每筆：類型 badge + 狀態 badge + 時間 + 動作）
    const STATUS_BADGE = {
        '?': { i18n: 'REQUEST_TAB_PENDING', cls: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900 dark:text-yellow-200' },
        'v': { i18n: 'REQUEST_TAB_APPROVED', cls: 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-200' },
        'x': { i18n: 'REQUEST_TAB_REJECTED', cls: 'bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-200' },
    };

    const itemsHtml = items.map((req) => {
        const isLeave = req.remark && req.remark !== '補打卡';
        const labelTimeKey = isLeave ? 'LABEL_LEAVE_VACATION_TIME' : 'LABEL_REPAIR_TIME';
        const typeBadgeKey = isLeave ? 'BADGE_LEAVE_VACATION' : 'BADGE_REPAIR';
        const typeBadgeCls = isLeave
            ? 'bg-orange-100 text-orange-700 dark:bg-orange-900 dark:text-orange-200'
            : 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-200';
        const statusBadge = STATUS_BADGE[req.audit] || STATUS_BADGE['?'];
        // E10：自己的申請不顯示按鈕（後端本來就擋，按了才說不能審很怪）
        const isOwn = req.audit === '?' && !!req.userId && req.userId === _adminSelfUserId();
        const showActions = req.audit === '?' && !isOwn;
        // E11：已退回的要看得到退回原因
        const rejectLine = (req.audit === 'x' && req.rejectReason)
            ? `<p class="text-xs text-red-700 dark:text-red-200 mt-1 break-words"><span data-i18n="MY_REQUESTS_REJECT_REASON">${escapeHtml(_tt('MY_REQUESTS_REJECT_REASON', '退回原因：'))}</span>${escapeHtml(req.rejectReason)}</p>`
            : '';
        // U-M4：假別代碼翻成當前語言；舊的各語言文字原樣顯示
        const remarkLine = (isLeave && req.remark)
            ? `<p class="text-xs text-gray-500 dark:text-gray-400 mt-1">${escapeHtml(leaveKindLabel(req.remark))}</p>`
            : '';
        return `
        <li class="p-3 bg-gray-50 dark:bg-gray-700 rounded-md flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div class="flex-grow min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                    <span data-i18n="${typeBadgeKey}" class="text-xs font-semibold px-2 py-0.5 rounded ${typeBadgeCls}">${t(typeBadgeKey)}</span>
                    <span class="text-xs font-medium text-gray-600 dark:text-gray-300">${escapeHtml(_adminRecordTypeLabel(req.type))}</span>
                    <span data-i18n="${statusBadge.i18n}" class="text-xs font-semibold px-2 py-0.5 rounded ${statusBadge.cls}">${t(statusBadge.i18n)}</span>
                </div>
                <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    <span data-i18n="${labelTimeKey}">${t(labelTimeKey)}</span>：${escapeHtml(req.targetTime || '')}
                    <span class="mx-1">·</span>
                    <span data-i18n="LABEL_APPLICATION_TIME">${t('LABEL_APPLICATION_TIME')}</span>：${escapeHtml(req.applicationTime || '')}
                </p>
                ${remarkLine}
                ${req.note ? `<p class="text-xs text-gray-600 dark:text-gray-300 mt-1 break-words"><span data-i18n="ADMIN_REQ_NOTE_PREFIX">${escapeHtml(_tt('ADMIN_REQ_NOTE_PREFIX', '原因／備註：'))}</span>${escapeHtml(req.note)}</p>` : ''}
                ${rejectLine}
            </div>
            ${showActions ? `
            <div class="flex gap-2 shrink-0">
                <button type="button" data-action="approve" data-id="${escapeHtml(req.id || '')}"
                    class="emp-req-act min-h-11 px-4 py-1 rounded text-sm font-bold btn-primary"
                    data-i18n="ADMIN_APPROVE_BUTTON">${t('ADMIN_APPROVE_BUTTON') || '核准'}</button>
                <button type="button" data-action="reject" data-id="${escapeHtml(req.id || '')}"
                    class="emp-req-act min-h-11 px-4 py-1 rounded text-sm font-bold text-white bg-orange-700 hover:bg-orange-800"
                    data-i18n="ADMIN_REJECT_BUTTON">${t('ADMIN_REJECT_BUTTON') || '拒絕'}</button>
            </div>` : ''}
            ${isOwn ? `<p class="shrink-0 text-xs font-medium text-gray-600 dark:text-gray-300" data-i18n="ERR_CANNOT_SELF_APPROVE">${escapeHtml(_tt('ERR_CANNOT_SELF_APPROVE', '不能審核自己的申請'))}</p>` : ''}
        </li>`;
    }).join('');

    // ✅ XSS 防護：itemsHtml 內插了員工可控的 req.remark / req.type / req.targetTime
    // （submitLeave 的 reason/note 只 clampText 截長度、不做 HTML 轉義），
    // 未消毒直接寫入會造成儲存型 XSS 竊取管理員 session。改由 DOMPurify 淨化。
    body.outerHTML = DOMPurify.sanitize(`<ul id="employee-request-body" class="space-y-2">${itemsHtml}</ul>`);
    const newBody = card.querySelector('#employee-request-body');
    if (newBody) renderTranslations(newBody);

    // 綁 approve/reject
    card.querySelectorAll('.emp-req-act').forEach((btn) => {
        const req = items.find((it) => String(it.id) === btn.dataset.id) || null;
        btn.addEventListener('click', () => handleEmployeeRequestAction(btn, userId, audit, req));
    });
}

/** 目前登入的管理員自己的 userId（判斷「這是不是我自己的申請」用） */
function _adminSelfUserId() {
    return localStorage.getItem('sessionUserId') || '';
}

/**
 * E9：核准確認框的文字，寫出是誰、哪一天、哪一種申請。
 * @param {object|null} req getReviewRequest 的一筆
 */
function _adminApproveConfirmText(req) {
    if (!req) return t('CONFIRM_REVIEW_ACTION', { action: t('ACTION_APPROVE') });
    const isLeave = req.remark && req.remark !== '補打卡';
    const type = isLeave
        ? leaveKindLabel(req.remark)
        : `${_tt('BADGE_REPAIR', '補打卡')}（${_adminRecordTypeLabel(req.type)}）`;
    return t('ADMIN_CONFIRM_APPROVE_REQUEST', {
        name: req.name || _adminEmployeeName(req.userId),
        time: req.targetTime || req.date || '',
        type,
    });
}

async function handleEmployeeRequestAction(button, userId, currentAudit, req) {
    const action = button.dataset.action;
    const id = button.dataset.id;
    if (!id || !action) return;

    const isAdmin = await verifyAdminPermission();
    if (!isAdmin) {
        if (typeof notifyAdminDenied === 'function') notifyAdminDenied(); else showNotification(t('ERR_NO_PERMISSION'), 'error');
        return;
    }

    // U-M1：退回一律問原因（員工會在「我的申請」看到），與表單審核路徑
    // handleReviewAction 用同一套自製對話框；核准維持一般二次確認。
    let rejectReason = '';
    if (action === 'reject') {
        const input = await showReasonDialog({
            titleKey: 'ENTER_REJECTION_REASON',
            titleFallback: '請輸入退回原因（員工會看到，可留空）',
            detail: req ? [req.name || '', _adminRecordTypeLabel(req.type), req.targetTime || '']
                .filter(Boolean).join(' · ') : '',
        });
        if (input === null) return;
        rejectReason = input;
    } else {
        const confirmed = await showConfirmDialog(_adminApproveConfirmText(req));
        if (!confirmed) return;
    }

    const loadingText = t('LOADING') || '處理中...';
    generalButtonState(button, 'processing', loadingText);
    try {
        const endpoint = action === 'approve' ? 'approveReview' : 'rejectReview';
        const res = await callApifetch({
            action: endpoint,
            id,
            reason: action === 'reject' ? rejectReason : undefined,
        });
        if (res && res.ok) {
            const key = action === 'approve' ? 'REQUEST_APPROVED' : 'REQUEST_REJECTED';
            showNotification(t(key) || (action === 'approve' ? '已批准' : '已拒絕'), 'success');
            // 列表已變更，清快取讓重抓拿到新狀態（含月曆與 enriched 薪資快取）
            cacheManager.invalidate('reviewRequest');
            // E3：審核會改變當日狀態、工時與估算薪資 → 清快取並重畫該員工該月
            // （月曆 / KPI / 連續上工與請假統計 / 表格 / 開著的當日卡片）
            _invalidateAdminCaches(userId);
            _refreshAdminAfterMutation(userId);
            await renderEmployeeRequestHistory(userId, currentAudit);
        } else {
            showNotification(_errText(res, 'REVIEW_FAILED_GENERIC'), 'error');
        }
    } catch (err) {
        showNotification(_errText(err, 'REVIEW_NETWORK_ERROR'), 'error');
        console.error(err);
    } finally {
        generalButtonState(button, 'idle');
    }
}

/**
 * Phase 3：員工本月 KPI（總工時 / 正常 / 加班 / 請假天數）
 *
 * 從 loadMonthDetailData 拿 dailyStatus 算 4 個數字並寫入 #kpi-* span。
 * 標準工時 8 小時/天（與 weekly-chart 一致）。
 *
 * @param {string|null} userId  選中的員工 ID；null 重設 KPI 為 --
 * @param {Date}        date    決定月份（year/month）
 */
/** 依 id 顯示 / 隱藏元素（元素不存在就略過） */
function _adminShowEl(id, show) {
    const el = document.getElementById(id);
    if (el) el.style.display = show ? '' : 'none';
}

async function renderEmployeeKpi(userId, date) {
    const STANDARD = 8;
    const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };

    // Phase L5：勞基法工時詳細 12 格 + 等價時數
    const LABOR_IDS = [
        'kpi-l-normal', 'kpi-l-ot1', 'kpi-l-ot2',
        'kpi-l-rest-ot1', 'kpi-l-rest-ot2', 'kpi-l-rest-ot3',
        'kpi-l-public-base', 'kpi-l-public-ot1', 'kpi-l-public-ot2',
        'kpi-l-regular-base', 'kpi-l-regular-comp', 'kpi-l-regular-ot',
        'kpi-l-equiv',
    ];

    if (!userId) {
        ['kpi-total-hours', 'kpi-normal-hours', 'kpi-overtime-hours', 'kpi-leave-days']
            .forEach((id) => setVal(id, '--'));
        LABOR_IDS.forEach((id) => setVal(id, '--'));
        ['kpi-load-error', 'kpi-salary-estimation', 'kpi-salary-note'].forEach((id) => _adminShowEl(id, false));
        return;
    }

    const d = date || new Date();
    const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

    // 重設為 loading 狀態
    ['kpi-total-hours', 'kpi-normal-hours', 'kpi-overtime-hours', 'kpi-leave-days']
        .forEach((id) => setVal(id, '…'));
    LABOR_IDS.forEach((id) => setVal(id, '…'));

    let dailyStatus = [];
    try {
        // Phase L3：取 enriched 版本（含 laborStats）
        dailyStatus = await loadEnrichedMonthData(month, userId);
    } catch (err) {
        console.error('renderEmployeeKpi loadEnrichedMonthData 失敗：', err);
        if (_isStaleAdminRender(userId, month)) return;
        // E1：取不到資料不可顯示成 0 小時 / 整月月薪扣到剩幾千
        ['kpi-total-hours', 'kpi-normal-hours', 'kpi-overtime-hours', 'kpi-leave-days']
            .forEach((id) => setVal(id, '--'));
        LABOR_IDS.forEach((id) => setVal(id, '--'));
        _adminShowEl('kpi-illegal-warning', false);
        _adminShowEl('kpi-salary-estimation', false);
        _adminShowEl('kpi-salary-note', false);
        setVal('kpi-load-error', _adminMonthErrText(err));
        _adminShowEl('kpi-load-error', true);
        return;
    }
    if (_isStaleAdminRender(userId, month)) return;
    _adminShowEl('kpi-load-error', false);

    // 上層 4 格 KPI：用 enriched 後的 laborStats 才會扣休息時段
    // 後端 day.hours 是上下班時差（不扣休息）；laborStats.net 才是淨工時
    //
    // 設計原則（2026-04-27）：所有 KPI 統一用「實際工時」（淨工時），不混入
    // 等價時數。前端各處（KPI / 日曆格子 / 週圖表預設）都顯示實際工時，
    // 等價工時只在「週圖表 → 等價工時 mode」與「Excel 匯出加班費計算」中
    // 出現，且明確標示。
    let total = 0, normal = 0, overtime = 0, leaveDays = 0;
    for (const day of (dailyStatus || [])) {
        const s = day.laborStats || null;
        if (s) {
            // 淨工時（已扣休息）
            const net = Number(s.net || 0);
            total += net;
            // 正常：純平日 normal（與 Excel G30「上班時數合計」對齊；
            // 假日 kind 的 normal=0，所以不會把假日當天算進正常工時）
            normal += Number(s.normal || 0);
            // 加班 = 淨工時 - 正常 8h 部分（實際時數，所有 kind 通用）
            // 平日：net - min(net,8) = max(net-8, 0) = ot1+ot2 ✓
            // 休息日 / 國定 / 例假日：normal=0，net - 0 = net（整天淨工時）✓
            overtime += Math.max(0, net - Number(s.normal || 0));
        } else {
            // fallback: 沒 enriched 時用 raw（可能 enrich lib 未載入）
            const h = Number(day.hours || 0);
            total += h;
            normal += Math.min(h, STANDARD);
            overtime += Math.max(0, h - STANDARD);
        }
        if (day.reason === 'STATUS_LEAVE_APPROVED' || day.reason === 'STATUS_VACATION_APPROVED') {
            leaveDays += 1;
        }
    }

    setVal('kpi-total-hours', total.toFixed(1));
    setVal('kpi-normal-hours', normal.toFixed(1));
    setVal('kpi-overtime-hours', overtime.toFixed(1));
    setVal('kpi-leave-days', String(leaveDays));

    // Phase L5：勞基法分段詳細（aggregateMonthLaborStats 來自 labor-hours.js）
    const fmt = (n) => {
        const v = Number(n || 0);
        return (v % 1 === 0 ? v.toFixed(0) : v.toFixed(1)) + 'h';
    };
    let sum = null;
    if (typeof window.aggregateMonthLaborStats === 'function') {
        sum = window.aggregateMonthLaborStats(dailyStatus || []);
        // 平日
        setVal('kpi-l-normal', fmt(sum.normal));
        setVal('kpi-l-ot1', fmt(sum.ot1));
        setVal('kpi-l-ot2', fmt(sum.ot2));
        // 休息日
        setVal('kpi-l-rest-ot1', fmt(sum.rest_ot1));
        setVal('kpi-l-rest-ot2', fmt(sum.rest_ot2));
        setVal('kpi-l-rest-ot3', fmt(sum.rest_ot3));
        // 國定假日
        setVal('kpi-l-public-base', fmt(sum.public_base));
        setVal('kpi-l-public-ot1', fmt(sum.public_ot1));
        setVal('kpi-l-public-ot2', fmt(sum.public_ot2));
        // 例假日
        setVal('kpi-l-regular-base', fmt(sum.regular_base));
        setVal('kpi-l-regular-comp', fmt(sum.regular_comp));
        setVal('kpi-l-regular-ot', fmt(sum.regular_ot));
        // 等價時數
        setVal('kpi-l-equiv', fmt(sum.equivalentHours));

        // 違法工時警告（> 0 才顯示，否則隱藏整塊）
        const warnEl = document.getElementById('kpi-illegal-warning');
        if (warnEl) {
            const illegalH = Number(sum.illegalHours || 0);
            const illegalD = Number(sum.illegalDays || 0);
            if (illegalH > 0) {
                setVal('kpi-illegal-summary',
                    t('KPI_ILLEGAL_SUMMARY', { hours: illegalH.toFixed(1), days: illegalD }));
                warnEl.style.display = 'block';
            } else {
                warnEl.style.display = 'none';
            }
        }
    } else {
        console.warn('aggregateMonthLaborStats 未載入，跳過勞基法詳細');
        LABOR_IDS.forEach((id) => setVal(id, '--'));
        const warnEl = document.getElementById('kpi-illegal-warning');
        if (warnEl) warnEl.style.display = 'none';
    }

    // Phase L7：薪資估算（員工有薪資設定才顯示）
    // B7：與詳細薪資 Excel 共用 calcMonthlyPayroll —— 月薪制本薪是固定月薪（不是等價時數 × 時薪），
    // 住宿費、所得稅、缺勤倒扣都算進去，畫面與 Excel 的應發 / 應扣 / 實領才會一致。
    const estimationEl = document.getElementById('kpi-salary-estimation');
    if (!estimationEl) return;
    const emp = (allEmployeeList || []).find((e) => e && e.userId === userId) || currentManagingEmployee;
    const hasPay = emp && (emp.salaryType === 'hourly' ? Number(emp.hourlyRate || 0) > 0 : Number(emp.monthlySalary || 0) > 0);
    // 未來月份不估算：還沒發生的月份只會算出「整月扣繳、零出勤」的負數實領
    const now = new Date();
    const isFutureMonth = d.getFullYear() > now.getFullYear()
        || (d.getFullYear() === now.getFullYear() && d.getMonth() > now.getMonth());
    if (!hasPay || !sum || isFutureMonth || typeof window.calcMonthlyPayroll !== 'function') {
        estimationEl.style.display = 'none';
        _adminShowEl('kpi-salary-note', false);
        return;
    }
    const breakTimes = await loadBreakTimes();
    if (_isStaleAdminRender(userId, month)) return;   // 等待期間換了員工 / 月份：不要把舊的數字畫上去
    const fullDays = window.fillMonthDays(dailyStatus || [], d.getFullYear(), d.getMonth(), breakTimes);
    const employment = _adminEmploymentRangeKeys(emp);
    const payroll = window.calcMonthlyPayroll(emp, sum, fullDays, {
        year: d.getFullYear(), todayKey: _adminLocalDateKey(now),
        joinKey: employment.joinKey, resignKey: employment.resignKey,
    });
    // E2：整個月都不在職 → 不顯示估算，只寫「該月不在職」；
    //     月中到職 / 離職 → 估算照舊（本薪沒有折算），旁邊加醒目提醒寫出幾個工作日不在職
    if (payroll.notEmployedMonth) {
        estimationEl.style.display = 'none';
        setVal('kpi-salary-note-text', t('ADMIN_PAYROLL_NOT_EMPLOYED_MONTH'));
        _adminShowEl('kpi-salary-note', true);
        return;
    }
    if (payroll.salaryType === 'monthly' && payroll.notEmployedWorkdays > 0) {
        setVal('kpi-salary-note-text', t('ADMIN_PAYROLL_PARTIAL_MONTH', { n: payroll.notEmployedWorkdays }));
        _adminShowEl('kpi-salary-note', true);
    } else {
        _adminShowEl('kpi-salary-note', false);
    }
    estimationEl.style.display = 'grid';
    setVal('kpi-salary-gross', `NT$ ${payroll.grossTotal.toLocaleString()}`);
    // B29：0 不加負號（時薪制沒設投保等級時原本顯示「-0」）
    setVal('kpi-salary-deduct', payroll.totalDed > 0 ? `-${payroll.totalDed.toLocaleString()}` : '0');
    setVal('kpi-salary-net', `NT$ ${payroll.netPay.toLocaleString()}`);
}

// ===================================
// #region Phase L2：公司休息時段 cache（給 labor-hours / dashboard 共用）
// ===================================

/**
 * 公司休息時段 cache（module-level，全部管理員 dashboard 共用）。
 * 與 setupBreakTimesEditor 的編輯區同步：editor 儲存成功後 invalidate。
 */
let _breakTimesCache = null;          // null = 尚未載入；Array = 已載入結果
let _breakTimesLoadingPromise = null; // 正在 fetch 的 Promise，併發去重用

/**
 * 載入公司休息時段（預設 cache，多次呼叫只 fetch 一次）。
 * @param {boolean} force  傳 true 強制重抓（編輯後用）
 * @returns {Promise<Array<{name,start,end}>>}
 */
async function loadBreakTimes(force = false) {
    if (!force && Array.isArray(_breakTimesCache)) return _breakTimesCache;
    if (_breakTimesLoadingPromise) return _breakTimesLoadingPromise;
    _breakTimesLoadingPromise = (async () => {
        try {
            const res = await callApifetch({ action: 'getBreakTimes' });
            if (res && res.ok && Array.isArray(res.breaks)) {
                _breakTimesCache = res.breaks;
            } else {
                _breakTimesCache = [];
                console.warn('loadBreakTimes：API 回傳異常，使用空陣列', res);
            }
        } catch (err) {
            console.error('loadBreakTimes 失敗', err);
            _breakTimesCache = [];
        } finally {
            _breakTimesLoadingPromise = null;
        }
        return _breakTimesCache;
    })();
    return _breakTimesLoadingPromise;
}

/**
 * 同步取得 cache（未載入回空陣列）。給 render function 使用。
 */
function getCachedBreakTimes() {
    return Array.isArray(_breakTimesCache) ? _breakTimesCache : [];
}

/**
 * 編輯休息時段成功時呼叫，使下次取得自動重 fetch。
 */
function invalidateBreakTimesCache() {
    _breakTimesCache = null;
    _breakTimesLoadingPromise = null;
}

if (typeof window !== 'undefined') {
    window.loadBreakTimes = loadBreakTimes;
    window.getCachedBreakTimes = getCachedBreakTimes;
    window.invalidateBreakTimesCache = invalidateBreakTimesCache;
}

// #endregion
// ===================================

// ===================================
// #region Phase L3：月度 enriched dailyStatus cache（補上勞基法分段工時）
// ===================================

/**
 * 月度 enriched dailyStatus cache。
 * key 格式：`${userId}-${monthKey}` (monthKey = 'YYYY-MM')
 * value：Array<{ ...rawDay, laborStats }>
 *
 * 每月一個鍵；切月時 key 不同會自動重算。
 * 編輯休息時段時應呼叫 invalidateEnrichedMonthCache() 清空。
 */
const _enrichedMonthCache = {};

function _enrichedCacheKey(userId, monthKey) {
    return `${userId}-${monthKey}`;
}

/**
 * 取得指定月份 enriched dailyStatus（每筆已加 laborStats 分段工時）。
 *
 * - 自動 ensure breakTimes cache 已載入
 * - 結果 cache 在 module-level；同月份重複呼叫不重新 enrich
 * - 若 enrichDayWithLaborStats 未載入會 fallback 回 raw（不阻塞）
 *
 * @param {string} monthKey 'YYYY-MM'
 * @param {string} userId
 * @returns {Promise<Array>} enriched days
 * @throws {Error} 取不到資料（斷線 / 後端錯誤）時丟錯，**不回空陣列**（空陣列＝整月沒出勤）
 */
async function loadEnrichedMonthData(monthKey, userId) {
    if (!monthKey || !userId) return [];
    const ck = _enrichedCacheKey(userId, monthKey);
    if (Array.isArray(_enrichedMonthCache[ck])) return _enrichedMonthCache[ck];

    // E1：_adminFetchMonthData 失敗會丟錯 → 這裡不接，讓呼叫者顯示錯誤；失敗結果不進快取
    const [rawDays, breakTimes] = await Promise.all([
        _adminFetchMonthData(userId, monthKey),
        loadBreakTimes(),
    ]);

    if (typeof window.enrichDayWithLaborStats !== 'function') {
        console.warn('enrichDayWithLaborStats 未載入，回傳 raw dailyStatus');
        return rawDays || [];
    }

    const enriched = (rawDays || []).map((d) => window.enrichDayWithLaborStats(d, breakTimes));
    _enrichedMonthCache[ck] = enriched;
    return enriched;
}

/**
 * Invalidate enriched cache。
 *   - (userId, monthKey)：清單一月份
 *   - (userId)：清該員工所有月份
 *   - 無參數：清全部
 */
function invalidateEnrichedMonthCache(userId, monthKey) {
    if (userId && monthKey) {
        delete _enrichedMonthCache[_enrichedCacheKey(userId, monthKey)];
        return;
    }
    if (userId) {
        const prefix = `${userId}-`;
        Object.keys(_enrichedMonthCache).forEach((k) => {
            if (k.startsWith(prefix)) delete _enrichedMonthCache[k];
        });
        return;
    }
    Object.keys(_enrichedMonthCache).forEach((k) => delete _enrichedMonthCache[k]);
}

if (typeof window !== 'undefined') {
    window.loadEnrichedMonthData = loadEnrichedMonthData;
    window.invalidateEnrichedMonthCache = invalidateEnrichedMonthCache;
}

// #endregion
// ===================================

function setupBreakTimesEditor() {
    const listEl = document.getElementById('break-times-list');
    const addBtn = document.getElementById('break-times-add-btn');
    const saveBtn = document.getElementById('break-times-save-btn');
    if (!listEl || !addBtn || !saveBtn || listEl.dataset.bound === '1') return;
    listEl.dataset.bound = '1';

    function rowHtml(b) {
        const name = (b && b.name) || '';
        const start = (b && b.start) || '';
        const end = (b && b.end) || '';
        const nameLabel = t('BREAK_NAME_LABEL') || '休息名稱';
        const startLabel = t('BREAK_START_LABEL') || '開始時間';
        const endLabel = t('BREAK_END_LABEL') || '結束時間';
        const removeLabel = t('BTN_REMOVE_BREAK') || '移除';
        const inputCls = 'p-2 text-sm rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-800 dark:text-white';
        // 兩列：第一列 = 休息名稱（填滿）+ 移除按鈕
        // 第二列 = 開始時間 + 結束時間（左右並列）
        return `
            <div class="break-row p-3 rounded-md bg-gray-50 dark:bg-gray-700"
                 style="display:flex;flex-direction:column;gap:8px;">
                <div style="display:flex;gap:8px;align-items:flex-end;">
                    <div style="flex:1 1 auto;min-width:0;">
                        <label class="block text-xs text-gray-500 dark:text-gray-400 mb-1">${escapeHtml(nameLabel)}
                        <input type="text" class="break-name ${inputCls}" style="width:100%;box-sizing:border-box;margin-top:4px;" value="${escapeHtml(name)}" /></label>
                    </div>
                    <div style="flex:0 0 auto;">
                        <button type="button" class="break-remove-btn text-sm font-semibold rounded text-red-600 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-900"
                                style="padding:8px 10px;" title="${escapeHtml(removeLabel)}" aria-label="${escapeHtml(removeLabel)}">✕</button>
                    </div>
                </div>
                <div style="display:flex;gap:8px;">
                    <div style="flex:1 1 0;min-width:0;">
                        <label class="block text-xs text-gray-500 dark:text-gray-400 mb-1">${escapeHtml(startLabel)}
                        <input type="time" class="break-start ${inputCls}" style="width:100%;box-sizing:border-box;margin-top:4px;" value="${escapeHtml(start)}" /></label>
                    </div>
                    <div style="flex:1 1 0;min-width:0;">
                        <label class="block text-xs text-gray-500 dark:text-gray-400 mb-1">${escapeHtml(endLabel)}
                        <input type="time" class="break-end ${inputCls}" style="width:100%;box-sizing:border-box;margin-top:4px;" value="${escapeHtml(end)}" /></label>
                    </div>
                </div>
            </div>`;
    }

    function render(breaks) {
        const safeHtml = (breaks || []).map(rowHtml).join('');
        // DOMPurify 不可用時不回退為原始 HTML（避免注入未消毒內容）；改為不渲染，
        // 管理員重新整理待 DOMPurify 載入即可（L7）。
        if (typeof DOMPurify !== 'undefined') listEl.innerHTML = DOMPurify.sanitize(safeHtml);
        else listEl.textContent = '';
    }

    function collect() {
        return [...listEl.querySelectorAll('.break-row')].map((row) => ({
            name: (row.querySelector('.break-name')?.value || '').trim(),
            start: (row.querySelector('.break-start')?.value || '').trim(),
            end: (row.querySelector('.break-end')?.value || '').trim(),
        }));
    }

    listEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.break-remove-btn');
        if (!btn) return;
        const row = btn.closest('.break-row');
        if (row) row.remove();
    });

    addBtn.addEventListener('click', () => {
        const current = collect();
        // B11：新的一列接在「最晚結束的那一段」之後 30 分鐘，
        // 不再固定 12:00–13:00（那會跟既有的午休重疊）。完全沒有時段才用 12:00–13:00。
        const toMin = (s) => { const m = String(s || '').match(/^(\d{1,2}):(\d{2})/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
        const toHHMM = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
        const ends = current.map((b) => toMin(b.end)).filter((n) => n != null);
        let next = { name: '', start: '12:00', end: '13:00' };
        if (ends.length) {
            const startMin = Math.min(Math.max(...ends), 23 * 60 + 29);
            next = { name: '', start: toHHMM(startMin), end: toHHMM(Math.min(startMin + 30, 23 * 60 + 59)) };
        }
        current.push(next);
        render(current);
        const rows = listEl.querySelectorAll('.break-row');
        const last = rows[rows.length - 1];
        if (last) last.querySelector('.break-name')?.focus();
    });

    // B11：儲存前先檢查「結束早於開始」與「互相重疊」，並指出是哪一列
    // （規則與後端 setBreakTimes 相同：頭尾相接不算重疊）
    function showProblem(breaks, problem) {
        const rowName = (i) => (breaks[i] && breaks[i].name) || t('ADMIN_BREAK_ROW_N', { n: i + 1 });
        let msg;
        if (problem.code === 'OVERLAP') {
            msg = t('ERR_BREAK_OVERLAP', { a: rowName(problem.other), b: rowName(problem.index) });
        } else if (problem.code === 'END_BEFORE_START') {
            msg = t('ADMIN_BREAK_ERR_END_BEFORE_START', { row: rowName(problem.index) });
        } else {
            msg = t('ADMIN_BREAK_ERR_MISSING', { row: rowName(problem.index) });
        }
        showNotification(msg, 'error');
        const rows = listEl.querySelectorAll('.break-row');
        rows.forEach((r) => { r.style.outline = ''; });
        [problem.index, problem.other].forEach((i) => {
            if (i != null && rows[i]) rows[i].style.outline = '2px solid #dc2626';
        });
        const bad = rows[problem.index];
        if (bad) {
            bad.scrollIntoView({ block: 'nearest' });
            bad.querySelector(problem.code === 'MISSING' ? '.break-start' : '.break-end')?.focus();
        }
    }

    saveBtn.addEventListener('click', async () => {
        const breaks = collect();
        listEl.querySelectorAll('.break-row').forEach((r) => { r.style.outline = ''; });
        const problem = (typeof window.findBreakTimeProblem === 'function') ? window.findBreakTimeProblem(breaks) : null;
        if (problem) { showProblem(breaks, problem); return; }
        const loadingText = t('LOADING') || '處理中...';
        generalButtonState(saveBtn, 'processing', loadingText);
        try {
            const res = await callApifetch({ action: 'setBreakTimes', breaks }, 'loadingMsg');
            if (res && res.ok) {
                showNotification(t('MSG_BREAK_TIMES_SAVED'), 'success');
                if (Array.isArray(res.breaks)) render(res.breaks);
                // Phase L2：儲存後 invalidate module-level cache，下次 dashboard 取會重抓
                invalidateBreakTimesCache();
                // Phase L3：休息時段改變 → enriched 結果失效，全部清空
                invalidateEnrichedMonthCache();
                loadBreakTimes(true).catch(() => { /* 已記錄 */ });
            } else {
                // U-M8：只用翻譯過的訊息，不接後端 msg
                showNotification(_errText(res, 'MSG_BREAK_TIMES_SAVE_FAILED_GENERIC'), 'error');
            }
        } catch (err) {
            console.error('setBreakTimes 失敗', err);
            showNotification(t('NETWORK_ERROR') || '網路錯誤', 'error');
        } finally {
            generalButtonState(saveBtn, 'idle');
        }
    });

    // 首次載入：用 module-level cache（與 dashboard 共用，不會重複 fetch）
    (async () => {
        try {
            const breaks = await loadBreakTimes();
            render(breaks);
            if (!Array.isArray(breaks) || breaks.length === 0) {
                // 空陣列可能代表 API 失敗 — 顯示警告但不阻塞 UI
                console.warn('setupBreakTimesEditor：cache 為空');
            }
        } catch (err) {
            console.error('setupBreakTimesEditor 載入失敗', err);
            render([]);
            showNotification(t('MSG_BREAK_TIMES_LOAD_FAILED'), 'error');
        }
    })();
}
// #endregion
// ===================================

/* ===== 新增：共用 Helper 函式，放在檔案靠近開頭（或 renderAdminCalendar 之前） ===== */

/**
 * 將各種可能的日期表示正規化為 YYYY-MM-DD
 * @param {string|number} raw
 * @returns {string} YYYY-MM-DD 或空字串
 */
function normalizeDateKey(raw) {
    if (!raw && raw !== 0) return '';
    let s = String(raw);
    // 已經是 YYYY-M-D 或 YYYY-MM-DD
    const m1 = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m1) {
        const y = m1[1], mo = String(m1[2]).padStart(2, '0'), d = String(m1[3]).padStart(2, '0');
        return `${y}-${mo}-${d}`;
    }
    // YYYYMMDD
    const m2 = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m2) return `${m2[1]}-${m2[2]}-${m2[3]}`;
    // 嘗試用 Date 解析
    const dt = new Date(s);
    if (!isNaN(dt.getTime())) {
        const y = dt.getFullYear(), mo = String(dt.getMonth() + 1).padStart(2, '0'), d = String(dt.getDate()).padStart(2, '0');
        return `${y}-${mo}-${d}`;
    }
    return '';
}
// #endregion
// ===================================
