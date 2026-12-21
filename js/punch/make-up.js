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
// 補打卡模組（原 punch.js Region 4）
//
// 職責：
// - validateAdjustTime：驗證補打卡日期時間是否在合法範圍內
// - bindPunchEvents：綁定補打卡 Modal、請假/休假按鈕等 UI 事件
//
// 依賴全域：state.js 的 DOM 綁定、core.js 的 callApifetch/showNotification、
//           ui.js 的 generalButtonState、checkAbnormal（abnormal-records.js）
//
// 被 app.js:296 呼叫進行事件綁定初始化。
// ===================================

// ===================================
// #region 補打卡 UI 與 API 邏輯
// ===================================

/**
 * U-H1：可補卡的回溯天數。
 *
 * 原本下限寫死「本月 1 日」，於是每月 1 號依 LINE 漏打卡提醒回來補「上個月最後一天」
 * 一定被擋死，而且填完送出才跳錯，也沒說該怎麼辦。舞台場次常壓在月底，這條路很常走到。
 * 45 天足以涵蓋跨月結算（月底的班到次月中旬仍可補）；要調整改這一個數字即可。
 */
const MAKEUP_MAX_BACKDAYS = 45;

/** 今天 00:00（本地時區） */
function _startOfToday(now = new Date()) {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** 可補卡的最早時間：今天往前 MAKEUP_MAX_BACKDAYS 天的 00:00 */
function getMakeupMinDate(now = new Date()) {
    const d = _startOfToday(now);
    d.setDate(d.getDate() - MAKEUP_MAX_BACKDAYS);
    return d;
}

/** 可補卡的最晚時間：現在（A3：不能補還沒發生的時間，今天稍晚的也不行） */
function getMakeupMaxDate(now = new Date()) {
    return new Date(now.getTime());
}

/**
 * 轉成 datetime-local / date 需要的本地時間字串。
 * 不能用 toISOString()（那是 UTC，台灣會整整差 8 小時，跨日就選錯天）。
 * @param {Date} d
 * @param {boolean} [dateOnly] true 時只回 'YYYY-MM-DD'
 */
function _toLocalInputValue(d, dateOnly = false) {
    const p = (n) => String(n).padStart(2, '0');
    const date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    return dateOnly ? date : `${date}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 給 datetime-local 輸入框套上 min/max，手機原生選單直接就選不到不可補的日期
 * （U-H1：把「送出才知道」提前成「根本選不到」）。
 * @param {HTMLElement} container 表單容器
 */
function _applyMakeupDateLimits(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return;
    const min = _toLocalInputValue(getMakeupMinDate());
    const max = _toLocalInputValue(getMakeupMaxDate());
    container.querySelectorAll('input[type="datetime-local"]').forEach((el) => {
        el.min = min;
        el.max = max;
    });
}

/**
 * 驗證補卡時間是否落在可補範圍內。
 * @param {string} value datetime-local 的值（'YYYY-MM-DDTHH:mm'）
 * @param {Date} [now] 測試用；預設為現在
 */
function validateAdjustTime(value, now = new Date()) {
    const selected = new Date(value);
    if (isNaN(selected.getTime())) {
        showNotification(t("MSG_PLEASE_SELECT_REPAIR_DATETIME"), "error");
        return false;
    }

    const minDate = getMakeupMinDate(now);
    const maxDate = getMakeupMaxDate(now);

    // 太舊：訊息要講清楚「可以補哪一段」，否則員工只知道被拒絕
    if (selected < minDate) {
        showNotification(tOr("ERR_MAKEUP_OUT_OF_WINDOW",
            "只能補最近 {days} 天（{from} ~ {to}）的打卡，更早的請找管理員處理。", {
            days: MAKEUP_MAX_BACKDAYS,
            from: _toLocalInputValue(minDate, true),
            to: _toLocalInputValue(maxDate, true),
        }), "error");
        return false;
    }
    // 不允許晚於現在
    if (selected > maxDate) {
        showNotification(tOr("ERR_PUNCH_TIME_FUTURE", "補卡時間不能晚於現在。"), "error");
        return false;
    }
    return true;
}

/** 本地日期 'YYYY-MM-DD' */
function _makeupLocalDateKey(d = new Date()) {
    return _toLocalInputValue(d, true);
}

/**
 * 補卡表單的預設時間 'HH:mm'。
 * 上班預設 08:00、下班預設 18:00；但若補的是「今天」且預設時間還沒到
 * （下午三點補下班），就用現在時間，免得員工沒注意送出一個未來的下班卡。
 * @param {string} date 'YYYY-MM-DD'
 * @param {'in'|'out'} kind
 * @param {Date} [now]
 */
function _defaultMakeupTime(date, kind, now = new Date()) {
    const preset = kind === 'in' ? '08:00' : '18:00';
    if (date !== _makeupLocalDateKey(now)) return preset;
    const p = (n) => String(n).padStart(2, '0');
    const nowHm = `${p(now.getHours())}:${p(now.getMinutes())}`;
    return preset > nowHm ? nowHm : preset;
}

/**
 * 「今日補卡」預設模式：今天還沒有上班卡 → 'in'；有上班沒下班 → 'out'；都有 → 'in'
 * （都有還要補，通常是雙班的第二段上班）。被退回（audit 'x'）的不算。
 * @param {Array<{type:string, audit?:string}>} records 今天的打卡紀錄
 */
function getTodayMakeupMode(records) {
    const valid = (records || []).filter((r) => r && r.audit !== 'x');
    const hasIn = valid.some((r) => r.type === '上班');
    const hasOut = valid.some((r) => r.type === '下班');
    if (!hasIn) return 'in';
    if (!hasOut) return 'out';
    return 'in';
}

/**
 * 補卡原因快選（固定代碼，後端 _helpers.MAKEUP_REASONS 轉成中文存檔）。
 * 員工用自己的語言選，資料庫與管理端一律中文，與假別同一做法。
 */
const MAKEUP_REASON_CODES = ['phone', 'forgot', 'gps', 'network', 'app', 'other'];

// U-M3：補卡送出中的防重入旗標（補全日會連打兩支 API，中途重按會重複申請）
let _adjustSubmitInFlight = false;

// U-M3：{ 'YYYY-MM-DD': true } — 該日「上班」補卡申請已成功送出。
// 補全日的下班那筆失敗時保留，使用者重送時就只補下班，不會再送一次上班。
const _fullDayInSubmitted = {};

// ===================================
// 2026-05-14：月曆獨立補卡 Modal helpers
// ===================================

/**
 * 渲染補卡表單 HTML（mode = 'in' | 'out' | 'full'）
 *
 * @param {HTMLElement} container 目標容器
 * @param {string} date 'YYYY-MM-DD'
 * @param {string} mode 'in' | 'out' | 'full'
 * @param {boolean} showModeSelector 是否顯示模式切換按鈕（月曆／今日補卡觸發 true，異常清單觸發 false）
 */
function _renderMakeupFormHtml(container, date, mode, showModeSelector, preset = {}) {
    const tt = (k, fallback) => (typeof t === 'function' ? (t(k) || fallback) : fallback);
    const esc = (v) => (typeof escapeHtml === 'function' ? escapeHtml(v) : String(v));
    const isIn = mode === 'in';
    const isOut = mode === 'out';
    const isFull = mode === 'full';

    let formTitle, buttonsHtml, inputsHtml;

    if (isFull) {
        formTitle = tt('STATUS_BOTH_MISSING', '本日未打卡');
        inputsHtml = `
            <div class="form-group mb-3">
                <label for="adjustInTime" class="block text-sm font-medium text-gray-700 mb-1 dark:text-gray-300">${tt('LABEL_PUNCH_IN_TIME', '上班時間：')}</label>
                <input id="adjustInTime" type="datetime-local"
                    class="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm dark:bg-gray-700 dark:text-white focus:ring-indigo-500 focus:border-indigo-500">
            </div>
            <div class="form-group mb-3">
                <label for="adjustOutTime" class="block text-sm font-medium text-gray-700 mb-1 dark:text-gray-300">${tt('LABEL_PUNCH_OUT_TIME', '下班時間：')}</label>
                <input id="adjustOutTime" type="datetime-local"
                    class="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm dark:bg-gray-700 dark:text-white focus:ring-indigo-500 focus:border-indigo-500">
            </div>`;
        buttonsHtml = `<button data-type="full" data-i18n="BTN_ADJUST_FULL"
                                class="submit-adjust-btn w-full py-2 px-4 rounded-lg font-bold btn-primary">
                            ${tt('BTN_ADJUST_FULL', '補全日打卡')}
                        </button>`;
    } else {
        formTitle = isIn ? tt('STATUS_PUNCH_IN_MISSING', '未打上班卡') : tt('STATUS_PUNCH_OUT_MISSING', '未打下班卡');
        inputsHtml = `
            <div class="form-group mb-3">
                <label for="adjustDateTime" data-i18n="SELECT_DATETIME_LABEL" class="block text-sm font-medium text-gray-700 mb-1 dark:text-gray-300">${tt('SELECT_DATETIME_LABEL', '選擇日期與時間：')}</label>
                <input id="adjustDateTime" type="datetime-local"
                    class="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm dark:bg-gray-700 dark:text-white focus:ring-indigo-500 focus:border-indigo-500">
            </div>`;
        if (isIn) {
            buttonsHtml = `<button data-type="in" data-i18n="BTN_ADJUST_IN"
                                    class="submit-adjust-btn w-full py-2 px-4 rounded-lg font-bold btn-primary">
                                ${tt('BTN_ADJUST_IN', '補全上班打卡')}
                            </button>`;
        } else {
            buttonsHtml = `<button data-type="out" data-i18n="BTN_ADJUST_OUT"
                                    class="submit-adjust-btn w-full py-2 px-4 rounded-lg font-bold btn-primary">
                                ${tt('BTN_ADJUST_OUT', '補全下班打卡')}
                            </button>`;
        }
    }

    // Mode selector（3 個 segmented button）
    const activeCls = 'bg-indigo-600 text-white';
    const inactiveCls = 'bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-600';
    const selectorHtml = showModeSelector ? `
        <div class="grid grid-cols-3 gap-1 mb-3 p-1 bg-gray-100 dark:bg-gray-800 rounded-lg" role="group">
            <button type="button" class="makeup-mode-btn px-2 py-1 rounded text-sm font-medium transition ${isIn ? activeCls : inactiveCls}"
                    data-mode="in" data-date="${date}" aria-pressed="${isIn}" data-i18n="MAKEUP_MODE_IN_ONLY">${tt('MAKEUP_MODE_IN_ONLY', '只補上班')}</button>
            <button type="button" class="makeup-mode-btn px-2 py-1 rounded text-sm font-medium transition ${isOut ? activeCls : inactiveCls}"
                    data-mode="out" data-date="${date}" aria-pressed="${isOut}" data-i18n="MAKEUP_MODE_OUT_ONLY">${tt('MAKEUP_MODE_OUT_ONLY', '只補下班')}</button>
            <button type="button" class="makeup-mode-btn px-2 py-1 rounded text-sm font-medium transition ${isFull ? activeCls : inactiveCls}"
                    data-mode="full" data-date="${date}" aria-pressed="${isFull}" data-i18n="MAKEUP_MODE_FULL">${tt('MAKEUP_MODE_FULL', '補全日')}</button>
        </div>` : '';

    // 補卡原因快選：一排 chip，點一下就選好（手機上比下拉選單快）；值存在隱藏欄位
    const reasonChipCls = 'makeup-reason-btn px-3 py-1.5 rounded-full text-sm font-medium border transition';
    const reasonChipsHtml = MAKEUP_REASON_CODES.map((code) => {
        const key = `MAKEUP_REASON_${code.toUpperCase()}`;
        return `<button type="button" class="${reasonChipCls}" data-reason="${code}" data-i18n="${key}"
                    aria-pressed="false">${esc(tt(key, code))}</button>`;
    }).join('');
    const reasonHtml = `
        <div class="form-group mb-3">
            <p class="block text-sm font-medium text-gray-700 mb-1 dark:text-gray-300" data-i18n="MAKEUP_REASON_LABEL">${esc(tt('MAKEUP_REASON_LABEL', '補卡原因：'))}</p>
            <div id="makeupReasonChips" class="flex flex-wrap gap-2" role="group">${reasonChipsHtml}</div>
            <input type="hidden" id="adjustReason" value="">
        </div>
        <div class="form-group mb-3">
            <input id="adjustNote" type="text" maxlength="200"
                data-i18n-placeholder="MAKEUP_NOTE_PLACEHOLDER" placeholder="${esc(tt('MAKEUP_NOTE_PLACEHOLDER', '補充說明（可不填）'))}"
                class="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm dark:bg-gray-700 dark:text-white focus:ring-indigo-500 focus:border-indigo-500">
        </div>`;

    // A21：使用者自己開的補卡（今日補卡／月曆明細）用中性標題；
    // 只有異常清單帶進來的（系統判定缺哪一張）才寫「未打上班卡」。
    if (showModeSelector) formTitle = _makeupNeutralTitle(date);

    const formHtml = `
        <div class="p-4 fade-in ">
            ${selectorHtml}
            <p class="font-semibold mb-2"><span class="makeup-form-title-label" data-neutral="${showModeSelector ? '1' : ''}">${formTitle}</span>：<span class="makeup-form-date text-indigo-700 dark:text-indigo-300">${date}</span></p>
            <div id="timeInputsContainer">${inputsHtml}</div>
            ${reasonHtml}
            <div class="grid grid-cols-1 sm:grid-cols-1 gap-2">${buttonsHtml}</div>
        </div>`;

    container.innerHTML = DOMPurify.sanitize(formHtml);
    if (typeof renderTranslations === 'function') renderTranslations(container);

    // U-H1：min/max 用 JS 設（而非寫在 HTML 字串裡），確保不受 DOMPurify 屬性白名單影響
    _applyMakeupDateLimits(container);

    // 設置默認時間值（補今天時不會預設到未來，見 _defaultMakeupTime）
    if (isFull) {
        const inEl = container.querySelector('#adjustInTime');
        const outEl = container.querySelector('#adjustOutTime');
        if (inEl) inEl.value = `${date}T${_defaultMakeupTime(date, 'in')}`;
        if (outEl) outEl.value = `${date}T${_defaultMakeupTime(date, 'out')}`;
    } else {
        const el = container.querySelector('#adjustDateTime');
        if (el) el.value = `${date}T${_defaultMakeupTime(date, isIn ? 'in' : 'out')}`;
    }

    // 原因 chip 先全部設成未選樣式；切換 上班/下班/全日 會整個重畫，把剛才選的原因與備註帶回來
    _selectMakeupReason(container, preset.reason || '');
    const noteEl = container.querySelector('#adjustNote');
    if (noteEl && preset.note) noteEl.value = preset.note;
}

/** A21：使用者自己開的補卡表單標題 —— 補今天寫「今日補卡」，其他日子寫「補卡日期」 */
function _makeupNeutralTitle(date) {
    return date === _makeupLocalDateKey()
        ? tOr('BTN_TODAY_MAKEUP', '今日補卡')
        : tOr('MAKEUP_FORM_DATE_LABEL', '補卡日期');
}

// D14：表單標題寫著某一天，使用者把日期改掉後標題要跟著變，
// 否則標題說 12/18、實際送出的是 12/17。（補全日以上班時間的日期為準）
document.addEventListener('change', (e) => {
    const el = e.target;
    if (!el || (el.id !== 'adjustDateTime' && el.id !== 'adjustInTime')) return;
    const host = el.closest('#makeup-modal-form-container');
    const newDate = String(el.value || '').slice(0, 10);
    if (!host || !/^\d{4}-\d{2}-\d{2}$/.test(newDate)) return;
    const dateEl = host.querySelector('.makeup-form-date');
    if (dateEl) dateEl.textContent = newDate;
    const labelEl = host.querySelector('.makeup-form-title-label');
    if (labelEl && labelEl.dataset.neutral) labelEl.textContent = _makeupNeutralTitle(newDate);
    // 之後切換 上班／下班／全日 會整個重畫，要用新的日期
    host.querySelectorAll('.makeup-mode-btn').forEach((b) => { b.dataset.date = newDate; });
});

/** 讀取表單目前的原因代碼與備註（給 mode 切換保留用） */
function _readMakeupFormPreset(container) {
    if (!container) return {};
    return {
        reason: container.querySelector('#adjustReason')?.value || '',
        note: container.querySelector('#adjustNote')?.value || '',
    };
}

/** 把某個原因 chip 設成選取（同時寫入隱藏欄位）；傳空字串＝全部未選 */
function _selectMakeupReason(container, code) {
    if (!container) return;
    const hidden = container.querySelector('#adjustReason');
    const value = MAKEUP_REASON_CODES.includes(code) ? code : '';
    if (hidden) hidden.value = value;
    const activeCls = ['bg-indigo-600', 'text-white', 'border-indigo-600'];
    const idleCls = ['bg-white', 'dark:bg-gray-700', 'text-gray-700', 'dark:text-gray-200', 'border-gray-300', 'dark:border-gray-600'];
    container.querySelectorAll('.makeup-reason-btn').forEach((btn) => {
        const on = value !== '' && btn.dataset.reason === value;
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.classList.remove(...activeCls, ...idleCls);
        btn.classList.add(...(on ? activeCls : idleCls));
    });
}

// 2026-06-10：病假證明照片暫存（壓縮後的 base64 data URL，提交時帶給 submitLeave）
// 每次開「請假」表單時重置為 null
let _pendingLeaveProof = null;

let _makeupModalOpener = null; // D15：開啟補卡彈窗前的焦點所在

/**
 * 開啟月曆 modal 並回傳 modal 內表單容器
 * @param {string} [titleKey] i18n 鍵（補打卡 / 請假 / 休假各自標題），預設補卡申請
 * @param {string} [titleFallback] 對應 fallback 文字
 */
function _openMakeupModal(titleKey, titleFallback) {
    const modal = document.getElementById('makeup-modal');
    if (!modal) return null;
    // D15：記住是誰開的，關閉後把焦點還回去；開啟後焦點移進彈窗（讀屏與鍵盤才知道換畫面了）
    if (modal.style.display === 'none') _makeupModalOpener = document.activeElement;
    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
    const closeBtn = document.getElementById('makeup-modal-close');
    if (closeBtn) { try { closeBtn.focus({ preventScroll: true }); } catch (_) { /* ignore */ } }
    const titleEl = document.getElementById('makeup-modal-title');
    if (titleEl) {
        const key = titleKey || 'MAKEUP_MODAL_TITLE';
        titleEl.setAttribute('data-i18n', key);
        titleEl.textContent = (typeof t === 'function' ? (t(key) || titleFallback) : titleFallback) || '補卡申請';
    }
    return document.getElementById('makeup-modal-form-container');
}

/**
 * 把圖檔壓縮成 JPEG base64 data URL（resize ≤ maxDim、quality 自適應）
 * 目標 < ~525KB（base64 ≤ ~700k 字元），確保 Firestore doc 遠低於 1MiB。
 * @returns {Promise<string>} data URL
 */
function _compressImageToDataUrl(file, maxDim = 1280, quality = 0.6) {
    return new Promise((resolve, reject) => {
        if (!file || !/^image\//.test(file.type)) {
            reject(new Error('not-image'));
            return;
        }
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('read-fail'));
        reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error('decode-fail'));
            img.onload = () => {
                let { width, height } = img;
                if (width > maxDim || height > maxDim) {
                    if (width >= height) {
                        height = Math.round((height * maxDim) / width);
                        width = maxDim;
                    } else {
                        width = Math.round((width * maxDim) / height);
                        height = maxDim;
                    }
                }
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                // 白底（避免 PNG 透明轉 JPEG 變黑）
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, width, height);
                ctx.drawImage(img, 0, 0, width, height);
                let q = quality;
                let dataUrl = canvas.toDataURL('image/jpeg', q);
                while (dataUrl.length > 700000 && q > 0.3) {
                    q -= 0.1;
                    dataUrl = canvas.toDataURL('image/jpeg', q);
                }
                resolve(dataUrl);
            };
            img.src = reader.result;
        };
        reader.readAsDataURL(file);
    });
}

// 病假證明照片：選檔 / 換檔 / 移除（document 事件委派，涵蓋兩個 host container）
document.addEventListener('click', (e) => {
    if (e.target.closest('#leaveProofPick')) {
        const input = document.getElementById('leaveProofInput');
        if (input) input.click();
    } else if (e.target.closest('#leaveProofRemove')) {
        _pendingLeaveProof = null;
        const preview = document.getElementById('leaveProofPreview');
        const removeBtn = document.getElementById('leaveProofRemove');
        const input = document.getElementById('leaveProofInput');
        if (preview) { preview.classList.add('hidden'); preview.src = ''; }
        if (removeBtn) removeBtn.classList.add('hidden');
        if (input) input.value = '';
    }
});
document.addEventListener('change', async (e) => {
    if (e.target && e.target.id === 'leaveProofInput') {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const tt = (k, fb) => (typeof t === 'function' ? (t(k) || fb) : fb);
        try {
            const preview = document.getElementById('leaveProofPreview');
            const removeBtn = document.getElementById('leaveProofRemove');
            showNotification(tt('MSG_PHOTO_PROCESSING', '照片處理中...'), 'info');
            const dataUrl = await _compressImageToDataUrl(file);
            if (dataUrl.length > 700000) {
                showNotification(tt('MSG_PHOTO_TOO_LARGE', '照片太大，請重拍或換一張'), 'error');
                return;
            }
            _pendingLeaveProof = dataUrl;
            if (preview) { preview.src = dataUrl; preview.classList.remove('hidden'); }
            if (removeBtn) removeBtn.classList.remove('hidden');
        } catch (err) {
            console.error('壓縮照片失敗:', err);
            showNotification(tt('MSG_PHOTO_FAILED', '照片讀取失敗，請換一張'), 'error');
        }
    }
});

/** 產生病假證明照片區塊 HTML */
function _leaveProofSectionHtml() {
    const tt = (k, fb) => (typeof t === 'function' ? (t(k) || fb) : fb);
    return `
        <div class="form-group mb-3">
            <label class="block text-sm font-medium text-gray-700 mb-1 dark:text-gray-300" data-i18n="LEAVE_PROOF_LABEL">${tt('LEAVE_PROOF_LABEL', '證明照片（病假請附，其他選填）')}</label>
            <input type="file" id="leaveProofInput" accept="image/*" class="hidden">
            <div class="flex items-center gap-2">
                <button type="button" id="leaveProofPick"
                        class="px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-600">
                    <span aria-hidden="true">📷</span> <span data-i18n="BTN_ADD_PHOTO">${tt('BTN_ADD_PHOTO', '拍照 / 選擇照片')}</span>
                </button>
                <button type="button" id="leaveProofRemove"
                        class="hidden px-3 py-2 text-sm rounded-lg border border-rose-300 dark:border-rose-700 text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-900/30">
                    <span data-i18n="LEAVE_PROOF_REMOVE">${tt('LEAVE_PROOF_REMOVE', '移除')}</span>
                </button>
            </div>
            <img id="leaveProofPreview" alt="proof" class="hidden mt-2 max-h-40 rounded border border-gray-200 dark:border-gray-700">
            <p class="text-xs text-gray-400 dark:text-gray-500 mt-1" data-i18n="LEAVE_PROOF_HINT">${tt('LEAVE_PROOF_HINT', '建議拍攝診斷證明或就醫單據，上傳後會壓縮')}</p>
        </div>`;
}

/** 關閉月曆補卡 modal 並清空表單 */
function _closeMakeupModal() {
    const modal = document.getElementById('makeup-modal');
    if (!modal) return;
    const wasOpen = modal.style.display !== 'none';
    modal.style.display = 'none';
    document.body.style.overflow = '';
    const c = document.getElementById('makeup-modal-form-container');
    if (c) c.replaceChildren();
    // D15：焦點還給開啟它的按鈕（按鈕可能已被重畫移除，先確認還在）
    const opener = _makeupModalOpener;
    _makeupModalOpener = null;
    if (wasOpen && opener && typeof opener.focus === 'function' && document.contains(opener)) {
        try { opener.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    }
}

// 點 backdrop / 關閉按鈕關閉 modal
document.addEventListener('click', (e) => {
    if (e.target.id === 'makeup-modal-backdrop' || e.target.id === 'makeup-modal-close') {
        _closeMakeupModal();
    }
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const modal = document.getElementById('makeup-modal');
        if (modal && modal.style.display !== 'none') _closeMakeupModal();
    }
});

// ===================================
// LINE 漏打卡提醒深層連結：?makeup=YYYY-MM-DD&mode=in|out|full
// LINE OAuth 回跳會丟掉 query string，所以載入時先暫存到 sessionStorage，登入完成後再開表單。
// ===================================
(function stashMakeupDeepLink() {
    try {
        const p = new URLSearchParams(window.location.search);
        const date = p.get('makeup');
        if (date) sessionStorage.setItem('makeupDeepLink', JSON.stringify({ date, mode: p.get('mode') || 'full' }));
    } catch (_) { /* ignore */ }
})();

/**
 * 登入成功後呼叫：若有暫存的深層連結，開補卡 modal 並帶入日期與模式，使用者只需改時間按送出。
 * 供 app.js 登入完成區塊呼叫（與 checkAutoPunch 同位置）。
 */
function checkMakeupDeepLink() {
    let raw = null;
    try {
        raw = sessionStorage.getItem('makeupDeepLink');
        sessionStorage.removeItem('makeupDeepLink');
    } catch (_) { /* ignore */ }
    if (!raw) return;
    let date, mode;
    try { ({ date, mode } = JSON.parse(raw)); } catch (_) { return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return;
    if (!['in', 'out', 'full'].includes(mode)) mode = 'full';
    const container = _openMakeupModal();
    if (!container) return;
    _renderMakeupFormHtml(container, date, mode, /* showModeSelector */ true);
    history.replaceState(null, '', window.location.pathname);
}

/** A16：屬於「休假」群組的假別代碼（其餘為「請假」）；送出時 type 依此決定，資料格式不變 */
const VACATION_KIND_CODES = ['annual', 'special', 'compensatory', 'typhoon'];

/** 補卡確認框用：'2026-12-20T08:00' → '2026-12-20 08:00'（A21） */
function _fmtConfirmDateTime(v) {
    return String(v || '').replace('T', ' ');
}

/**
 * 產生請假表單（A16：請假與休假合成一個表單，假別用分組選單）。
 * @param {HTMLElement} container 彈窗內的表單容器
 * @param {string} date 'YYYY-MM-DD'
 */
function _renderLeaveFormHtml(container, date) {
    const esc = (v) => (typeof escapeHtml === 'function' ? escapeHtml(v) : String(v));
    const opt = (code, key, zh) => `<option value="${code}">${esc(tOr(key, zh))}</option>`;
    _pendingLeaveProof = null; // 重置上一次的照片

    // U-M4：option 的 value 是固定代碼，不是翻譯後的文字；
    // 後端 _helpers.js normalizeLeaveKind() 會把代碼正規化成中文再存。
    const formHtml = `
        <div class="p-4 fade-in">
            <p class="font-semibold mb-2 text-orange-700 dark:text-orange-300">${esc(tOr('LEAVE_TITLE', '請假：'))}<span>${esc(date)}</span></p>
            <div class="form-group mb-3">
                <label for="leaveReason" class="block text-sm font-medium text-gray-700 mb-1 dark:text-gray-300">${esc(tOr('LEAVE_REASON_LABEL', '請假原因：'))}</label>
                <select id="leaveReason" required
                        class="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm dark:bg-gray-700 dark:text-white">
                    <option value="">${esc(tOr('SELECT_LEAVE_REASON', '請選擇請假原因'))}</option>
                    <optgroup label="${esc(tOr('LEAVE_GROUP_LEAVE', '請假'))}">
                        ${opt('sick', 'LEAVE_SICK', '病假')}
                        ${opt('personal', 'LEAVE_PERSONAL', '事假')}
                        ${opt('other', 'LEAVE_OTHER', '其他')}
                    </optgroup>
                    <optgroup label="${esc(tOr('LEAVE_GROUP_VACATION', '休假'))}">
                        ${opt('annual', 'VACATION_ANNUAL', '年假')}
                        ${opt('special', 'VACATION_SPECIAL', '特休')}
                        ${opt('compensatory', 'VACATION_COMPENSATORY', '補休')}
                        ${opt('typhoon', 'VACATION_TYPHOON', '颱風假')}
                    </optgroup>
                </select>
            </div>
            <div class="form-group mb-3">
                <label for="leaveNote" class="block text-sm font-medium text-gray-700 mb-1 dark:text-gray-300">${esc(tOr('NOTE_LABEL', '備註：'))}</label>
                <textarea id="leaveNote" maxlength="200"
                          class="w-full p-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm dark:bg-gray-700 dark:text-white"
                          rows="3" placeholder="${esc(tOr('LEAVE_PLACEHOLDER', '請輸入請假備註...'))}"></textarea>
            </div>
            ${_leaveProofSectionHtml()}
            <button data-type="leave" data-date="${esc(date)}"
                    class="submit-leave-btn w-full py-2 px-4 rounded-lg font-bold bg-orange-700 hover:bg-orange-800 text-white">
                ${esc(tOr('SUBMIT_LEAVE', '提交請假'))}
            </button>
        </div>
    `;
    // ✅ XSS防護：使用 DOMPurify 淨化 HTML（保留 data-*）
    container.innerHTML = DOMPurify.sanitize(formHtml);
    if (typeof renderTranslations === 'function') renderTranslations(container);
    // U-L7：預設停在「請選擇」（空值），逼使用者自己選，避免整批請假都被記成「病假」。
    // 用 JS 設而非 selected 屬性，不受淨化影響。
    const sel = container.querySelector('#leaveReason');
    if (sel) sel.value = '';
}

/**
 * 集中綁定所有與打卡、異常相關的事件
 * 供 app.js 的 bindEvents 呼叫
 *
 * A1：補打卡／請假表單一律開在獨立彈窗（#makeup-modal）。
 * 以前異常清單的表單長在頁面最底下（#adjustment-form-container），手機上在畫面外，
 * 按了像沒反應；現在三個來源（異常清單、月曆明細、今日補卡）走同一個彈窗。
 * admin 月曆「代員工補卡」(.adjust-btn-as-admin) 由 admin.js 自己處理。
 */
function bindPunchEvents() {
    const modalFormContainer = () => document.getElementById('makeup-modal-form-container');

    // 1. 開啟表單／表單內的切換
    document.addEventListener('click', (e) => {
        // 排除 admin 代補卡（由 admin.js 自己 handler）
        if (e.target.classList.contains('adjust-btn-as-admin')) return;

        // 補卡原因 chip：點一下選取（可換），值寫進 #adjustReason
        if (e.target.classList.contains('makeup-reason-btn')) {
            const host = e.target.closest('#makeup-modal-form-container');
            if (host) _selectMakeupReason(host, e.target.dataset.reason);
            return;
        }

        // mode 切換按鈕（上班 / 下班 / 全日）
        if (e.target.classList.contains('makeup-mode-btn')) {
            const newMode = e.target.dataset.mode;
            const date = e.target.dataset.date;
            const container = e.target.closest('#makeup-modal-form-container');
            if (container && newMode && date) {
                _renderMakeupFormHtml(container, date, newMode, /* showModeSelector */ true,
                    _readMakeupFormPreset(container));
            }
            return;
        }

        // 儀表板「今日補卡」：開 modal，預設模式依今天已打的卡決定（沒上班卡 → 補上班）
        if (e.target.id === 'today-makeup-btn') {
            const todayKey = _makeupLocalDateKey();
            const container = _openMakeupModal();
            if (!container) return;
            _renderMakeupFormHtml(container, todayKey, 'in', /* showModeSelector */ true);
            // 預設模式要看今天的紀錄，非同步取；取不到就維持「補上班」
            const monthKey = todayKey.slice(0, 7);
            if (typeof loadMonthDetailData === 'function') {
                loadMonthDetailData(monthKey).then((days) => {
                    const rec = (days || []).find((d) => d.date === todayKey);
                    const mode = getTodayMakeupMode((rec && rec.record) || []);
                    // 使用者可能已經動手了：只在還是初始狀態時才改預設
                    const preset = _readMakeupFormPreset(container);
                    if (mode !== 'in' && !preset.reason && !preset.note && container.querySelector('#timeInputsContainer')) {
                        _renderMakeupFormHtml(container, todayKey, mode, true);
                    }
                }).catch(() => { /* 維持預設 */ });
            }
            return;
        }

        if (e.target.classList.contains('adjust-btn')) {
            // 補打卡按鈕（異常清單或月曆明細）
            const date = e.target.dataset.date;
            const reason = e.target.dataset.reason;
            const isFromCalendar = e.target.classList.contains('makeup-from-calendar-btn');
            const targetContainer = _openMakeupModal();
            if (!targetContainer) return;

            // 預設 mode：
            //   - STATUS_PUNCH_IN_MISSING → 'in'
            //   - STATUS_PUNCH_OUT_MISSING → 'out'
            //   - 其他（含月曆預設 STATUS_BOTH_MISSING）→ 'full'
            let initialMode = 'full';
            if (reason === 'STATUS_PUNCH_IN_MISSING') initialMode = 'in';
            else if (reason === 'STATUS_PUNCH_OUT_MISSING') initialMode = 'out';

            // 月曆觸發的補卡才顯示 mode selector（讓使用者切換 上/下/全日）
            // 異常清單觸發的不顯示（reason 由系統判定，使用者不該切換）
            // 例外：補「今天」永遠給 selector —— 今天還沒過完，系統判的「本日未打卡」
            // 不代表要補全日，手機壞掉打不了上班卡時只需要補上班那一筆。
            const isToday = date === _makeupLocalDateKey();
            if (isToday && initialMode === 'full') initialMode = 'in';
            _renderMakeupFormHtml(targetContainer, date, initialMode, isFromCalendar || isToday);
        } else if (e.target.classList.contains('leave-btn')) {
            // 請假按鈕（A16：請假與休假同一個表單）
            const targetContainer = _openMakeupModal('LEAVE_MODAL_TITLE', '請假申請');
            if (!targetContainer) return;
            _renderLeaveFormHtml(targetContainer, e.target.dataset.date);
        }
    });

    // 2. 處理補打卡、請假表單的提交（document delegation）
    document.addEventListener('click', async (e) => {
        const adjustButton = e.target.closest('.submit-adjust-btn');
        const leaveButton = e.target.closest('.submit-leave-btn');
        if (!adjustButton && !leaveButton) return;

        const hostContainer = modalFormContainer();
        if (!hostContainer || !hostContainer.contains(e.target)) return;
        // 送出成功：清表單、關彈窗、重抓資料（月曆＋當日明細＋異常清單）
        const finishSuccess = () => {
            _closeMakeupModal();
            _refreshAfterApplication();
        };

        if (adjustButton) {
            // 🌟 修正點 (問題8.6)：補打卡前添加確認
            const loadingText = t('LOADING') || '處理中...';
            const type = adjustButton.dataset.type;

            // U-M3 防重入：補全日會連打兩支 API，中途再點一次按鈕就會重複送出上班申請
            if (_adjustSubmitInFlight) {
                showNotification(t('MSG_PUNCH_IN_PROGRESS') || '正在提交中，請稍候...', 'warning');
                return;
            }

            // 補卡原因必選（chip 快選），備註可空
            const makeupReason = hostContainer.querySelector('#adjustReason')?.value || '';
            if (!makeupReason) {
                showNotification(tOr('MSG_SELECT_MAKEUP_REASON', '請先選擇補卡原因'), 'error');
                hostContainer.querySelector('#makeupReasonChips')?.scrollIntoView?.({ block: 'center' });
                return;
            }
            const makeupNote = (hostContainer.querySelector('#adjustNote')?.value || '').trim();

            // 判斷是否為全日打卡（兩個時間輸入框都存在）
            const adjustInTimeInput = document.getElementById("adjustInTime");
            const adjustOutTimeInput = document.getElementById("adjustOutTime");
            const isBothTimeInputs = adjustInTimeInput && adjustOutTimeInput;

            let inDateTime, outDateTime;

            if (isBothTimeInputs) {
                // 全日打卡：需要兩個時間
                inDateTime = adjustInTimeInput?.value;
                outDateTime = adjustOutTimeInput?.value;

                if (!inDateTime || !outDateTime) {
                    showNotification(t("MSG_PLEASE_SELECT_PUNCH_TIMES"), "error");
                    return;
                }
                if (!validateAdjustTime(inDateTime)) return;
                // 補全日但下班時間還沒到：後端會拒絕那一張（ERR_PUNCH_TIME_FUTURE），
                // 先在這裡擋下並講清楚該怎麼做，免得上班送出去、下班被退
                if (new Date(outDateTime) > getMakeupMaxDate()) {
                    showNotification(tOr('MAKEUP_ERR_OUT_NOT_YET',
                        '下班時間還沒到，不能先補。請改選「只補上班」，下班後再打卡或補下班。'), 'error');
                    return;
                }
                if (!validateAdjustTime(outDateTime)) return;

                // 檢查下班時間是否晚於上班時間
                if (new Date(outDateTime) <= new Date(inDateTime)) {
                    showNotification(t("MSG_OUT_BEFORE_IN"), "error");
                    return;
                }

                // 添加確認對話框
                const confirmMsg = t('CONFIRM_REPAIR_BOTH', {
                    in: _fmtConfirmDateTime(inDateTime), out: _fmtConfirmDateTime(outDateTime),
                });
                const confirmed = await showConfirmDialog(confirmMsg);
                if (!confirmed) return;

            } else {
                // 單次打卡
                const adjustDateTimeInput = document.getElementById("adjustDateTime");
                const datetime = adjustDateTimeInput?.value;
                if (!datetime) {
                    showNotification(t("MSG_PLEASE_SELECT_REPAIR_DATETIME"), "error");
                    return;
                }
                if (!validateAdjustTime(datetime)) return;
                inDateTime = type === 'in' ? datetime : null;
                outDateTime = type === 'out' ? datetime : null;

                // 添加確認對話框
                const typeText = t(type === 'in' ? 'PUNCH_IN' : 'PUNCH_OUT');
                const confirmMsg = t('CONFIRM_REPAIR_SINGLE', { type: typeText, datetime: _fmtConfirmDateTime(datetime) });
                const confirmed = await showConfirmDialog(confirmMsg);
                if (!confirmed) return;
            }

            generalButtonState(adjustButton, 'processing', loadingText);
            _adjustSubmitInFlight = true;

            const lat = 0; // 補卡不需精確 GPS
            const lng = 0;
            // F-L5：備註只留極簡裝置標記（例：iOS/LINE），不再把整串 userAgent
            // 寫進人資紀錄並顯示給管理員
            const noteTag = (typeof deviceTag === 'function') ? deviceTag() : '';
            // 備註 = 員工補充說明 +（裝置標記）；原因另以代碼送，後端轉中文一起寫進 note
            const noteText = makeupNote ? (noteTag ? `${makeupNote}（${noteTag}）` : makeupNote) : noteTag;

            try {
                if (type === 'full') {
                    // 全日打卡：需要提交上班和下班兩次
                    // U-M3：上班成功、下班失敗時，若使用者直接再按一次「補全日」，
                    // 上班那筆會被重複送出（後端會多一筆待審核）。用 _fullDayInSubmitted
                    // 記住「這一天的上班已經送出去了」，重送時只補下班。
                    const dayKey = String(inDateTime).slice(0, 10);

                    if (!_fullDayInSubmitted[dayKey]) {
                        const inRes = await callApifetch({
                            action: 'adjustPunch',
                            type: "上班",
                            lat: lat,
                            lng: lng,
                            datetime: new Date(inDateTime).toISOString(),
                            note: noteText,
                            reason: makeupReason,
                        }, "loadingMsg");

                        if (!inRes.ok) {
                            const msg = resCodeText(inRes);
                            showNotification(t("MSG_PUNCH_IN_FAILED", { msg: msg }), "error");
                            return;
                        }
                        _fullDayInSubmitted[dayKey] = true;
                    }

                    const outRes = await callApifetch({
                        action: 'adjustPunch',
                        type: "下班",
                        lat: lat,
                        lng: lng,
                        datetime: new Date(outDateTime).toISOString(),
                        note: noteText,
                        reason: makeupReason,
                    }, "loadingMsg");

                    if (outRes.ok) {
                        delete _fullDayInSubmitted[dayKey];
                        showNotification(t("MSG_FULL_DAY_MAKEUP_SUCCESS"), "success");
                        finishSuccess();
                    } else {
                        // 下班失敗：上班已經送出去了，所以把表單自動切成「只補下班」，
                        // 使用者按第二次就只會補下班，不會再送一次上班。
                        const msg = resCodeText(outRes);
                        showNotification(tOr("MSG_PUNCH_IN_SENT_RETRY_OUT",
                            "上班補卡已送出，只差下班：{msg}。請確認下班時間後再送一次。", { msg }), "warning");
                        _renderMakeupFormHtml(hostContainer, dayKey, 'out', true,
                            { reason: makeupReason, note: makeupNote });
                        const outEl = hostContainer.querySelector('#adjustDateTime');
                        if (outEl) outEl.value = outDateTime;
                    }
                } else {
                    // 單次打卡
                    const datetime = inDateTime || outDateTime;
                    const res = await callApifetch({
                        action: 'adjustPunch',
                        type: type === 'in' ? "上班" : "下班",
                        lat: lat,
                        lng: lng,
                        datetime: new Date(datetime).toISOString(),
                        note: noteText,
                        reason: makeupReason,
                    }, "loadingMsg");
                    const msg = resCodeText(res);
                    showNotification(msg, res.ok ? "success" : "error");

                    if (res.ok) {
                        // 只補下班成功 → 這一天的「上班已送出」旗標可以清掉了
                        delete _fullDayInSubmitted[String(datetime).slice(0, 10)];
                        finishSuccess();
                    }
                }

            } catch (err) {
                console.error(err);
                showNotification(t('NETWORK_ERROR') || '網絡錯誤', 'error');
            } finally {
                _adjustSubmitInFlight = false;
                if (hostContainer.children.length > 0) {
                    generalButtonState(adjustButton, 'idle');
                }
            }
        } else if (leaveButton) {
            // 🌟 修正點 (問題8.6)：請假申請前添加確認
            const loadingText = tOr('MSG_SUBMITTING', '提交中...'); // U-L5：改走 i18n
            const date = leaveButton.dataset.date;
            const reasonSel = document.getElementById("leaveReason");
            const reason = reasonSel ? reasonSel.value : '';
            const note = document.getElementById("leaveNote")?.value || '';

            if (!reason) {
                showNotification(t('SELECT_LEAVE_REASON') || "請選擇請假原因", "error");
                return;
            }
            // A16：假別代碼決定送「請假」還是「休假」，後端資料格式不變
            const isVacation = VACATION_KIND_CODES.includes(reason);
            // A4：確認框顯示翻譯後的假別名稱，不是代碼（sick / annual）
            const reasonLabel = (reasonSel.selectedOptions[0]?.textContent || reason).trim();

            // 病假未附證明 → 二次確認（鼓勵附但不強制）
            if (reason === 'sick' && !_pendingLeaveProof) {
                const proofConfirm = t('MSG_SICK_NO_PROOF_CONFIRM') || '病假未附證明照片，確定要提交嗎？';
                const proceed = await showConfirmDialog(proofConfirm);
                if (!proceed) return;
            }

            const confirmMsg = t('CONFIRM_LEAVE_VACATION', { date: date, reason: reasonLabel });
            const confirmed = await showConfirmDialog(confirmMsg);
            if (!confirmed) return; // 用戶取消操作

            generalButtonState(leaveButton, 'processing', loadingText);

            try {
                const res = await callApifetch({
                    action: 'submitLeave',
                    date: date,
                    type: isVacation ? 'vacation' : 'leave',
                    reason: reason,
                    note: note,
                    photo: _pendingLeaveProof || ''
                }, "loadingMsg");

                const msg = res.ok
                    ? tOr(isVacation ? 'VACATION_SUBMIT_SUCCESS' : 'LEAVE_SUBMIT_SUCCESS', '請假申請已提交')
                    : apiErrorText(res, 'LEAVE_SUBMIT_FAILURE');
                showNotification(msg, res.ok ? "success" : "error");

                if (res.ok) {
                    _pendingLeaveProof = null;
                    finishSuccess();
                }

            } catch (err) {
                console.error(err);
                showNotification(t('MSG_NETWORK_ERROR_RETRY'), 'error');
            } finally {
                if (hostContainer.children.length > 0) {
                    generalButtonState(leaveButton, 'idle');
                }
            }
        }
    });
}

/**
 * 補打卡／請假送出成功後，重抓一次資料並重畫所有會受影響的畫面。
 *
 * A30：以前「刷新異常清單」與「刷新月曆」各自清快取、各打一次 getCalendarSummary，
 * 同一個月連打兩次。現在先等月曆重抓（結果會寫回 month 快取），異常清單與今日紀錄
 * 直接讀快取；月曆正在看別的月份時才會多打一次當月。
 * A2：月曆重畫後，把目前開著的「當日明細」也重畫（按鈕要跟著消失、狀態要更新）。
 */
async function _refreshAfterApplication() {
    try {
        if (typeof cacheManager !== 'undefined' && cacheManager?.clear) {
            // month 一定要清：異常清單走 loadMonthDetailData，快取若是送出前的舊資料，
            // 員工看不到「審核中」而重複申請
            cacheManager.clear('month');
            cacheManager.clear('abnormal');
        }
    } catch (_) { /* cache 失敗不影響流程 */ }

    if (typeof renderCalendar === 'function') {
        try {
            const dateToRender = (typeof currentMonthDate !== 'undefined' && currentMonthDate)
                ? currentMonthDate : new Date();
            await renderCalendar(dateToRender, true);
            const card = document.getElementById('daily-records-card');
            if (card && card.style.display !== 'none' && card.dataset.date
                && typeof renderDailyRecords === 'function') {
                await renderDailyRecords(card.dataset.date);
            }
        } catch (_) { /* ignore */ }
    }
    if (typeof checkAbnormal === 'function') {
        checkAbnormal(1, true).catch(err => console.error('刷新異常記錄失敗:', err));
    }
    if (typeof renderTodayPunches === 'function') {
        renderTodayPunches().catch(() => { /* ignore */ });
    }
}

// 舊名稱保留（其他模組若還在呼叫不會壞），一律走合併後的流程
function refreshAbnormalAfterApplication() {
    return _refreshAfterApplication();
}
// #endregion


// CommonJS export（僅 Node.js/Jest，瀏覽器無影響）
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        validateAdjustTime,
        bindPunchEvents,
        checkMakeupDeepLink,
        MAKEUP_MAX_BACKDAYS,
        getMakeupMinDate,
        getMakeupMaxDate,
        MAKEUP_REASON_CODES,
        getTodayMakeupMode,
        _defaultMakeupTime,
    };
}