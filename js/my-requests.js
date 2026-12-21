/**
 * 我的補卡申請（員工自助管理）
 *
 * 職責：
 *   - loadMyRequests(): 呼叫 getReviewRequest({ userId: self, audit: 'all' })
 *   - renderMyRequests(items, filter): 依篩選 chip 顯示，audit='?' 顯示 編輯 / 刪除 按鈕
 *   - 編輯 modal：修改 datetime + note，提交 updateAdjustRequest
 *   - 刪除 confirm：呼叫 deleteAdjustRequest
 *
 * 依賴全域：callApifetch、showNotification、showConfirmDialog、DOMPurify、
 *           renderTranslations、t（i18n）、cacheManager
 *
 * 被 app.js 在 bindEvents 時掛 tab click handler + refresh button
 */

(function () {
    'use strict';

    let _currentFilter = '?'; // 預設先看待審核（員工最常需要動作的）
    let _cachedItems = [];

    const $ = (id) => document.getElementById(id);
    // ⚠️ t(key) 找不到翻譯時會回傳 key 本身（truthy），不能寫 `t(key) || fallback`，
    //    否則新加的 key 還沒進 i18n 檔時，畫面會直接顯示大寫代碼。
    const tt = (key, fallback) => {
        if (typeof t !== 'function') return fallback;
        const v = t(key);
        return (v && v !== key) ? v : fallback;
    };
    // U-M8：一律把後端錯誤碼翻成人話，找不到翻譯就退回通用文案。
    // 絕不把 res.code / res.msg / err.message 直接顯示給員工。
    // 錯誤碼帶參數時（例：ERR_MAKEUP_OUT_OF_WINDOW 的 {days}/{from}/{to}）要把 res.params
    // 一起交給 t()，否則佔位符會原樣露出來。
    const errText = (err, fallbackKey) => {
        const code = err && typeof err === 'object' ? err.code : '';
        if (code && /^[A-Z][A-Z0-9_]{2,}$/.test(code) && typeof t === 'function') {
            const v = t(code, err.params || {});
            if (v && v !== code) return v;
        }
        return (typeof apiErrorText === 'function')
            ? apiErrorText(err, fallbackKey)
            : tt(fallbackKey || 'UNKNOWN_ERROR', '發生未知錯誤，請稍後重試');
    };

    // 後端存的補卡原因是中文（_helpers.js MAKEUP_REASONS），反查代碼才能翻成使用者的語言
    const MAKEUP_REASON_ZH_TO_CODE = {
        '手機異常': 'phone', '忘記打卡': 'forgot', '定位失敗': 'gps',
        '網路異常': 'network', '系統異常': 'app', '其他': 'other',
    };

    /**
     * 拆開補卡備註。後端格式：`[員工補卡] 原因｜備註`（原因與備註都可缺）。
     * @returns {{reasonText: string, note: string}} reasonText 已翻成目前語言
     */
    function _splitMakeupNote(raw) {
        const parts = String(raw || '').replace(/^\[員工補卡\]\s*/, '').split('｜');
        let reasonText = '';
        const code = MAKEUP_REASON_ZH_TO_CODE[parts[0]];
        if (code) {
            reasonText = tt('MAKEUP_REASON_' + code.toUpperCase(), parts[0]);
            parts.shift();
        }
        return { reasonText, note: parts.join('｜').trim() };
    }

    /** 假別（病假／年假…）翻成目前語言；admin.js 的 leaveKindLabel 沒載到時原樣顯示 */
    const leaveKindText = (raw) => (typeof leaveKindLabel === 'function' ? leaveKindLabel(raw) : String(raw || ''));
    /** 類型（上班／下班／請假／休假）翻成目前語言 */
    const typeLabel = (type) => (type ? tt(type, type) : '');

    /**
     * 載入「我的申請」列表
     */
    async function loadMyRequests({ force = false } = {}) {
        const loading = $('my-requests-loading');
        const empty = $('my-requests-empty');
        const list = $('my-requests-list');
        if (!list) return;

        if (loading) loading.style.display = 'block';
        if (empty) empty.style.display = 'none';
        list.innerHTML = '';

        try {
            const sessionUserId = localStorage.getItem('sessionUserId');
            if (!sessionUserId) {
                if (loading) loading.style.display = 'none';
                if (empty) {
                    empty.textContent = tt('MY_REQUESTS_NOT_LOGGED_IN', '請先登入');
                    empty.style.display = 'block';
                }
                return;
            }

            const res = await callApifetch({
                action: 'getReviewRequest',
                userId: sessionUserId,
                audit: 'all',
                limit: 200,
            });

            if (!res || !res.ok) {
                console.error('loadMyRequests 失敗:', res?.code || '');
                if (loading) loading.style.display = 'none';
                if (empty) {
                    empty.textContent = errText(res, 'MY_REQUESTS_LOAD_ERROR');
                    empty.style.display = 'block';
                }
                return;
            }

            // 顯示員工自己的所有申請：補打卡 + 請假/休假。
            // 後端 getReviewRequest 已只回傳補打卡與假單兩類，並帶 kind 欄位供前端區分。
            _cachedItems = (res.reviewRequest || []);

            if (loading) loading.style.display = 'none';
            renderMyRequests();
        } catch (err) {
            console.error('loadMyRequests 失敗:', err);
            if (loading) loading.style.display = 'none';
            if (empty) {
                empty.textContent = errText(err, 'MY_REQUESTS_LOAD_ERROR');
                empty.style.display = 'block';
            }
        }
    }

    /**
     * 依當前 filter 渲染清單
     */
    function renderMyRequests() {
        const list = $('my-requests-list');
        const empty = $('my-requests-empty');
        if (!list) return;

        const items = _cachedItems.filter((r) => {
            if (_currentFilter === 'all') return true;
            return (r.audit || '?') === _currentFilter;
        });

        list.innerHTML = '';
        if (items.length === 0) {
            if (empty) {
                empty.textContent = tt('MY_REQUESTS_EMPTY', '目前沒有符合條件的申請。');
                empty.style.display = 'block';
            }
            return;
        }
        if (empty) empty.style.display = 'none';

        // 按時間倒序（已經是後端 orderBy timestamp desc）
        items.forEach((r) => {
            const li = document.createElement('li');
            li.className = 'p-4 border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-50 dark:bg-gray-800/50';

            const audit = r.audit || '?';
            const statusInfo = _statusBadge(audit);
            const typeText = r.type || '';
            const targetTime = r.targetTime || '';
            const appTime = r.applicationTime || '';
            const isPending = audit === '?';

            const safeId = String(r.id || '').replace(/[^a-zA-Z0-9_-]/g, '');

            // 區分假單（請假/休假）與補打卡：假單標題顯示類型＋假別。
            // 待審的補卡可以修改與刪除；待審的假單只能刪除（A31：員工自己取消），
            // 不能修改（updateAdjustRequest 只收補打卡，會回 ERR_NOT_ADJUSTMENT）。
            // kind 來自新版後端；未部署前用 type（請假/休假）當後備判斷，確保前後端部署順序無關
            const isLeave = r.kind === 'leave' || r.type === '請假' || r.type === '休假';
            // A14：類型與假別都翻成使用者的語言
            const titleText = isLeave
                ? (typeLabel(typeText) + (r.remark ? '：' + leaveKindText(r.remark) : ''))
                : tt('PUNCH_' + (typeText === '上班' ? 'IN' : 'OUT'), typeText);
            const canEdit = isPending && !isLeave;
            const canDelete = isPending;
            // A17：列表要看得到原因與備註
            const noteInfo = isLeave ? { reasonText: '', note: String(r.note || '').trim() } : _splitMakeupNote(r.note);
            const noteHtml = (noteInfo.reasonText || noteInfo.note)
                ? `<p class="text-xs text-gray-600 dark:text-gray-300 mt-1 break-words">${[
                    noteInfo.reasonText ? escapeHtml(tt('MAKEUP_REASON_LABEL', '補卡原因：') + noteInfo.reasonText) : '',
                    noteInfo.note ? escapeHtml(tt('RECORD_NOTE_PREFIX', '備註：') + noteInfo.note) : '',
                ].filter(Boolean).join('<br>')}</p>`
                : '';
            // D11：假單的時間是系統填的 08:00，沒有意義 → 只顯示日期，標籤也換成「請假日期」
            const targetLabel = isLeave
                ? tt('MY_REQUESTS_LEAVE_DATE', '請假日期：')
                : tt('MY_REQUESTS_TARGET_TIME', '目標時間：');
            const targetText = isLeave ? (r.date || String(targetTime).slice(0, 10)) : targetTime;
            // D20：有附證明照片的假單加一個小標記
            const proofBadge = (isLeave && r.hasProof)
                ? `<span class="px-2 py-0.5 text-xs font-medium rounded-full bg-sky-100 dark:bg-sky-900/60 text-sky-800 dark:text-sky-100">📎 ${escapeHtml(tt('BADGE_PROOF_ATTACHED', '已附證明'))}</span>`
                : '';
            const rejectReasonHtml = (audit === 'x' && r.rejectReason)
                ? `<p class="text-xs text-red-600 dark:text-red-300 mt-1">${tt('MY_REQUESTS_REJECT_REASON', '退回原因：')}${escapeHtml(r.rejectReason)}</p>`
                : '';

            // XSS safe: 透過 DOMPurify
            const html = `
                <div class="flex items-start justify-between gap-3">
                    <div class="flex-1 min-w-0">
                        <div class="flex flex-wrap items-center gap-2 mb-1">
                            <span class="text-base font-bold text-gray-800 dark:text-white">${escapeHtml(titleText)}</span>
                            ${statusInfo}
                            ${proofBadge}
                        </div>
                        <p class="text-sm text-gray-700 dark:text-gray-200">
                            <span class="text-gray-500 dark:text-gray-400">${escapeHtml(targetLabel)}</span>
                            ${escapeHtml(targetText)}
                        </p>
                        <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            ${tt('MY_REQUESTS_APPLY_TIME', '申請時間：')}${appTime}
                        </p>
                        ${noteHtml}
                        ${rejectReasonHtml}
                    </div>
                    ${canDelete ? `
                        <div class="flex flex-col gap-2 shrink-0">
                            ${canEdit ? `
                            <button class="my-req-edit-btn px-3 py-1 text-sm font-medium rounded
                                           bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-200
                                           border border-indigo-300 dark:border-indigo-700
                                           hover:bg-indigo-100 dark:hover:bg-indigo-900/50"
                                    data-id="${safeId}">
                                ${tt('BTN_EDIT', '修改')}
                            </button>` : ''}
                            <button class="my-req-delete-btn px-3 py-1 text-sm font-medium rounded
                                           bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-200
                                           border border-red-300 dark:border-red-700
                                           hover:bg-red-100 dark:hover:bg-red-900/50"
                                    data-id="${safeId}">
                                ${tt('BTN_DELETE', '刪除')}
                            </button>
                        </div>
                    ` : ''}
                </div>
            `;
            li.innerHTML = DOMPurify.sanitize(html);
            list.appendChild(li);
        });
    }

    function _statusBadge(audit) {
        if (audit === 'v') {
            return `<span class="px-2 py-0.5 text-xs font-medium rounded-full bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300">${tt('STATUS_APPROVED', '已核准')}</span>`;
        }
        if (audit === 'x') {
            return `<span class="px-2 py-0.5 text-xs font-medium rounded-full bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300">${tt('STATUS_REJECTED', '已退回')}</span>`;
        }
        return `<span class="px-2 py-0.5 text-xs font-medium rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300">${tt('STATUS_PENDING', '待審核')}</span>`;
    }

    /**
     * 開啟編輯 modal
     */
    function _openEditModal(id) {
        const item = _cachedItems.find((r) => String(r.id) === String(id));
        if (!item) {
            showNotification(tt('MSG_NOT_FOUND', '找不到該申請'), 'error');
            return;
        }

        // 移除既有 modal
        let modal = $('my-req-edit-modal');
        if (modal) modal.remove();

        // 將 targetTime ('YYYY-MM-DD HH:mm:ss') 轉為 datetime-local 格式 'YYYY-MM-DDTHH:mm'
        const tt2dt = (s) => {
            if (!s) return '';
            const m = s.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
            return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}` : '';
        };

        modal = document.createElement('div');
        modal.id = 'my-req-edit-modal';
        modal.className = 'fixed inset-0 z-[1200] flex items-center justify-center bg-black/50 p-4';
        modal.innerHTML = DOMPurify.sanitize(`
            <div class="bg-white dark:bg-gray-800 rounded-xl p-5 w-full max-w-md shadow-2xl">
                <div class="flex items-center justify-between mb-3">
                    <h3 id="my-req-edit-title" class="text-lg font-bold text-gray-900 dark:text-white">
                        ${tt('MY_REQUESTS_EDIT_TITLE', '修改補卡申請')}
                    </h3>
                    <button id="my-req-edit-close" class="text-gray-500 hover:text-gray-800 dark:text-gray-300 dark:hover:text-white text-2xl leading-none" aria-label="${escapeHtml(tt('BTN_CLOSE', '關閉'))}">&times;</button>
                </div>
                <p class="text-sm text-gray-600 dark:text-gray-300 mb-1">
                    ${tt('LABEL_TYPE', '類型')}：<span class="font-semibold">${escapeHtml(typeLabel(item.type))}</span>
                </p>
                <p class="text-xs text-gray-500 dark:text-gray-400 mb-3">
                    ${tt('MY_REQUESTS_ORIGINAL', '原時間')}：${escapeHtml(item.targetTime || '')}
                </p>
                <div class="space-y-3">
                    <div>
                        <label class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                            ${tt('SELECT_DATETIME_LABEL', '選擇日期與時間')}
                        </label>
                        <input type="datetime-local" id="my-req-edit-datetime"
                               value="${escapeHtml(tt2dt(item.targetTime))}"
                               class="w-full p-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                    </div>
                    <div>
                        <label class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                            ${tt('NOTE_LABEL', '備註（可選）')}
                        </label>
                        <input type="text" id="my-req-edit-note" maxlength="200"
                               value="${escapeHtml(_splitMakeupNote(item.note).note)}"
                               placeholder="${escapeHtml(tt('MY_REQUESTS_NOTE_PLACEHOLDER', '修改原因 / 補充說明'))}"
                               class="w-full p-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                    </div>
                </div>
                <div class="mt-4 flex gap-2">
                    <button id="my-req-edit-submit"
                            class="flex-1 py-2 px-4 rounded-lg font-bold bg-indigo-600 hover:bg-indigo-700 text-white transition">
                        ${tt('BTN_SAVE', '儲存修改')}
                    </button>
                    <button id="my-req-edit-cancel"
                            class="px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition">
                        ${tt('BTN_CANCEL', '取消')}
                    </button>
                </div>
            </div>
        `);
        document.body.appendChild(modal);
        // A3：與送出補卡同一套時間限制（最近 45 天～現在）；min/max 用 JS 設，不受 DOMPurify 影響
        if (typeof _applyMakeupDateLimits === 'function') _applyMakeupDateLimits(modal);

        // U-M12：開啟時焦點移進 modal、Esc 可關、關閉後焦點還原
        const removeModal = () => modal.remove();
        const close = (typeof attachModalA11y === 'function')
            ? attachModalA11y(modal, removeModal, {
                initialFocus: '#my-req-edit-datetime',
                labelledBy: 'my-req-edit-title',
            })
            : removeModal;
        modal.addEventListener('click', (e) => {
            if (e.target === modal) close();
        });
        $('my-req-edit-close').addEventListener('click', close);
        $('my-req-edit-cancel').addEventListener('click', close);

        $('my-req-edit-submit').addEventListener('click', async () => {
            const datetime = $('my-req-edit-datetime').value;
            const note = $('my-req-edit-note').value;
            if (!datetime) {
                showNotification(tt('MSG_PLEASE_SELECT_REPAIR_DATETIME', '請選擇日期時間'), 'error');
                return;
            }
            // A3：修改後的時間一樣不能是未來、也不能超出可補範圍（validateAdjustTime 會自己提示）
            if (typeof validateAdjustTime === 'function' && !validateAdjustTime(datetime)) return;

            const submitBtn = $('my-req-edit-submit');
            submitBtn.disabled = true;
            submitBtn.textContent = tt('LOADING', '處理中...');

            try {
                const isoStr = new Date(datetime).toISOString();
                const res = await callApifetch({
                    action: 'updateAdjustRequest',
                    id: item.id,
                    datetime: isoStr,
                    note: note || '',
                });
                if (!res || !res.ok) {
                    showNotification(errText(res, 'MY_REQUESTS_UPDATE_FAILED'), 'error');
                    submitBtn.disabled = false;
                    submitBtn.textContent = tt('BTN_SAVE', '儲存修改');
                    return;
                }
                showNotification(tt('MY_REQUESTS_UPDATE_SUCCESS', '已更新申請'), 'success');
                close();
                // 重新載入（後端有快取失效，安全起見也清前端 month cache）
                try {
                    if (typeof cacheManager !== 'undefined' && cacheManager?.clear) {
                        cacheManager.clear('month');
                        cacheManager.clear('abnormal');
                    }
                } catch (_) { /* ignore */ }
                await loadMyRequests({ force: true });
            } catch (err) {
                console.error('updateAdjustRequest 失敗:', err);
                showNotification(tt('NETWORK_ERROR', '網路錯誤'), 'error');
                submitBtn.disabled = false;
                submitBtn.textContent = tt('BTN_SAVE', '儲存修改');
            }
        });
    }

    /**
     * 刪除單筆（confirm + API call）
     */
    async function _confirmDelete(id) {
        const item = _cachedItems.find((r) => String(r.id) === String(id));
        if (!item) {
            showNotification(tt('MSG_NOT_FOUND', '找不到該申請'), 'error');
            return;
        }
        const isLeave = item.kind === 'leave' || item.type === '請假' || item.type === '休假';
        // 假單只有日期有意義（時間是系統填的），補卡才顯示到分鐘
        const confirmMsg = (isLeave
            ? tt('MY_REQUESTS_DELETE_LEAVE_CONFIRM', '確定要刪除這筆請假申請嗎？') +
                `\n\n${typeLabel(item.type)}${item.remark ? '：' + leaveKindText(item.remark) : ''} @ ${item.date || String(item.targetTime || '').slice(0, 10)}`
            : tt('MY_REQUESTS_DELETE_CONFIRM', '確定要刪除這筆補卡申請？此操作無法復原。') +
                `\n\n${typeLabel(item.type)} @ ${item.targetTime || ''}`);
        const confirmed = typeof showConfirmDialog === 'function'
            ? await showConfirmDialog(confirmMsg, { variant: 'danger' })
            : window.confirm(confirmMsg);
        if (!confirmed) return;

        try {
            const res = await callApifetch({
                action: 'deleteAdjustRequest',
                id: item.id,
            });
            if (!res || !res.ok) {
                showNotification(errText(res, 'MY_REQUESTS_DELETE_FAILED'), 'error');
                return;
            }
            showNotification(tt('MY_REQUESTS_DELETE_SUCCESS', '已刪除申請'), 'success');
            try {
                if (typeof cacheManager !== 'undefined' && cacheManager?.clear) {
                    cacheManager.clear('month');
                    cacheManager.clear('abnormal');
                }
            } catch (_) { /* ignore */ }
            await loadMyRequests({ force: true });
        } catch (err) {
            console.error('deleteAdjustRequest 失敗:', err);
            showNotification(tt('NETWORK_ERROR', '網路錯誤'), 'error');
        }
    }

    /**
     * 切換 filter chip active 樣式 + 重 render
     */
    function _setFilter(newFilter) {
        _currentFilter = newFilter;
        const buttons = document.querySelectorAll('.my-req-filter-btn');
        buttons.forEach((btn) => {
            const isActive = btn.dataset.filter === newFilter;
            // 移掉所有 ring 與 active bg，再依 newFilter 加回 active style
            btn.classList.remove('ring-2', 'ring-amber-500', 'ring-green-500', 'ring-red-500', 'ring-indigo-500',
                'bg-amber-100', 'dark:bg-amber-900/40', 'text-amber-700', 'dark:text-amber-200',
                'bg-green-100', 'dark:bg-green-900/40', 'text-green-700', 'dark:text-green-200',
                'bg-red-100', 'dark:bg-red-900/40', 'text-red-700', 'dark:text-red-200',
                'bg-indigo-100', 'dark:bg-indigo-900/40', 'text-indigo-700', 'dark:text-indigo-200',
                'bg-gray-100', 'dark:bg-gray-800', 'text-gray-700', 'dark:text-gray-300');

            if (isActive) {
                if (newFilter === '?') btn.classList.add('bg-amber-100', 'dark:bg-amber-900/40', 'text-amber-700', 'dark:text-amber-200', 'ring-2', 'ring-amber-500');
                else if (newFilter === 'v') btn.classList.add('bg-green-100', 'dark:bg-green-900/40', 'text-green-700', 'dark:text-green-200', 'ring-2', 'ring-green-500');
                else if (newFilter === 'x') btn.classList.add('bg-red-100', 'dark:bg-red-900/40', 'text-red-700', 'dark:text-red-200', 'ring-2', 'ring-red-500');
                else btn.classList.add('bg-indigo-100', 'dark:bg-indigo-900/40', 'text-indigo-700', 'dark:text-indigo-200', 'ring-2', 'ring-indigo-500');
            } else {
                btn.classList.add('bg-gray-100', 'dark:bg-gray-800', 'text-gray-700', 'dark:text-gray-300');
            }
        });
        renderMyRequests();
    }

    /**
     * 初始化事件委派（在 DOMContentLoaded 或 app.js bindEvents 內呼叫一次）
     */
    function initMyRequests() {
        // 篩選 chip
        document.addEventListener('click', (e) => {
            const filterBtn = e.target.closest('.my-req-filter-btn');
            if (filterBtn) {
                _setFilter(filterBtn.dataset.filter);
                return;
            }
            const editBtn = e.target.closest('.my-req-edit-btn');
            if (editBtn) {
                _openEditModal(editBtn.dataset.id);
                return;
            }
            const deleteBtn = e.target.closest('.my-req-delete-btn');
            if (deleteBtn) {
                _confirmDelete(deleteBtn.dataset.id);
                return;
            }
        });

        // refresh button
        const refreshBtn = $('my-requests-refresh');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', () => loadMyRequests({ force: true }));
        }
    }

    // 暴露給 ui.js switchTab 與 app.js
    window.loadMyRequests = loadMyRequests;
    window.initMyRequests = initMyRequests;

    // module 載入時自動 init（事件委派只綁一次）
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initMyRequests);
    } else {
        initMyRequests();
    }
})();

