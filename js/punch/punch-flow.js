/**
 * 打卡流程模組（從 punch.js Region 1 抽出）
 *
 * 職責：
 * - 打卡主入口 doPunch（含 GPS 快取邏輯、API 提交、效能紀錄）
 * - 權限被拒絕時的降級流程
 * - 無定位打卡（管理員權限）
 *
 * 依賴全域：
 * - state.js：punchInBtn、punchOutBtn
 * - core.js：callApifetch、showNotification、verifyAdminPermission
 * - i18n.js：t
 * - ui.js：generalButtonState
 * - geolocation.js：requestGeolocationPermission、getAccurateLocation、
 *                   lastPunchPosition、PUNCH_GEOLOCATION_OPTIONS、
 *                   GPS_ACCURACY_THRESHOLDS、geolocationPermissionStatus
 *
 * 載入順序：必須在 geolocation.js 之後、punch.js 之前。
 */

// ===================================
// #region 主打卡流程
// ===================================

// === 防重複打卡：1 分鐘冷卻 + 進行中 flag ===
const PUNCH_COOLDOWN_MS = 60 * 1000;        // 60 秒冷卻（兩次打卡間隔下限）
const _lastPunchTimes = {};                  // { '上班': 1733000000, '下班': ... }
const _punchInProgress = {};                 // { '上班': true/false, '下班': ... }

// 後端回這兩個碼代表「人不在打卡範圍內」
const OUT_OF_RANGE_CODES = ['ERR_OUT_OF_RANGE', 'ERR_OUT_OF_RANGE_WITH_DISTANCE'];

/**
 * U-H2：超出範圍的訊息補一句可執行建議。
 * 原本只說「不在允許的打卡地點範圍內」，員工不知道要往哪走、還差多遠。
 * @param {string} msg 已翻譯的原始訊息
 * @param {{ok?: boolean, code?: string, params?: {location?: string}}} res 後端回應
 * @returns {string}
 */
function withOutOfRangeTip(msg, res) {
    if (!res || res.ok || !OUT_OF_RANGE_CODES.includes(res.code)) return msg;
    const location = res.params && res.params.location;
    const tip = location
        ? tOr('MSG_OUT_OF_RANGE_TIP', '請走近「{location}」再按一次打卡。', { location })
        : tOr('MSG_OUT_OF_RANGE_TIP_NO_LOCATION', '請確認您已到打卡地點附近再試一次。');
    return `${msg} ${tip}`;
}

async function doPunch(type) {
    const punchButtonId = type === '上班' ? 'punch-in-btn' : 'punch-out-btn';

    // 🌟 修正點：使用全域變數，而非 document.getElementById 🌟
    // punchInBtn 和 punchOutBtn 已在 state.js 宣告並在 app.js 中賦值
    const button = (punchButtonId === 'punch-in-btn' ? punchInBtn : punchOutBtn);
    const loadingText = t('LOADING') || '處理中...';

    if (!button) return;

    // 防重入：上一次打卡還在 API call 中
    // D1：任何一顆在處理中，兩顆都擋（上班處理中按下班，會在同一分鐘打出兩筆）
    if (_punchInProgress['上班'] || _punchInProgress['下班']) {
        showNotification(t('MSG_PUNCH_IN_PROGRESS') || '正在打卡中，請稍候...', 'warning');
        return;
    }
    // 冷卻檢查：同類型打卡 60 秒內拒絕（防止意外連點 / 雙擊重複寫入）
    const lastTime = _lastPunchTimes[type] || 0;
    const elapsed = Date.now() - lastTime;
    if (elapsed < PUNCH_COOLDOWN_MS) {
        const remainSec = Math.ceil((PUNCH_COOLDOWN_MS - elapsed) / 1000);
        showNotification(
            t('MSG_PUNCH_COOLDOWN', { sec: remainSec }) || `請等待 ${remainSec} 秒後再打卡（避免重複）`,
            'warning'
        );
        return;
    }
    // Y3：今天已有同一種卡 → 先問一次。下班後誤按上班會變成「缺下班」異常，還要補卡、等審核。
    // 一天多班的人會多按一下確認，訊息裡有上一筆的時間可以對照。
    const sameToday = Array.from(document.querySelectorAll('#today-punches-list li'))
        .filter((li) => li.dataset.punchType === type).pop();
    if (sameToday) {
        const again = await showConfirmDialog(
            tOr('CONFIRM_PUNCH_AGAIN', '今天 {time} 已經打過「{type}」卡了。\n確定要再打一次嗎？',
                { type: t(type), time: sameToday.dataset.punchTime }),
            { variant: 'warning' });
        if (!again) return;
    }
    _punchInProgress[type] = true;
    // D1：另一顆打卡鈕一起鎖住（畫面上也看得出來不能按）
    const otherButton = (button === punchInBtn) ? punchOutBtn : punchInBtn;
    _setPunchButtonLocked(otherButton, true);
    // 包成函式確保結束時清 timeout、解開另一顆
    const _clearProgress = () => {
        _punchInProgress[type] = false;
        clearTimeout(_progressTimeout);
        _setPunchButtonLocked(otherButton, false);
    };
    // 兜底：30 秒後強制解 flag，避免邏輯 bug 卡住按鈕
    const _progressTimeout = setTimeout(_clearProgress, 30 * 1000);

    // 🚀 P5-1 性能計時：記錄打卡開始時間
    const punchStartTime = performance.now();
    const punchMetrics = { start: punchStartTime };

    // A. 進入處理中狀態 (generalButtonState 來自 ui.js)
    generalButtonState(button, 'processing', loadingText);

    // B. 檢查地理位置權限
    const hasPermission = await requestGeolocationPermission();
    if (!hasPermission) {
        // 權限被拒絕，提供降級方案
        _clearProgress(); // 解除「處理中」flag，避免按鈕卡住
        await handleLocationPermissionDenied(button, type);
        return;
    }

    const submitPunch = async (lat, lng, accuracy, geoTime) => {
        try {
            const apiStart = performance.now();
            const res = await callApifetch({
                action: 'punch',
                type: type,
                lat: lat,
                lng: lng,
                // F-L5：原本把整串 navigator.userAgent 存進打卡備註（人資紀錄，管理員畫面
                // 會整串顯示）。改成極簡裝置標記，排查夠用又不留瀏覽器指紋。
                note: `精確度: ${Math.round(accuracy)}m | ${typeof deviceTag === 'function' ? deviceTag() : ''}`
            });
            const apiEnd = performance.now();
            const apiTime = apiEnd - apiStart;

            // U-H2：「超出範圍」只講失敗、沒講下一步。補一句可執行建議
            // （後端 ERR_OUT_OF_RANGE_WITH_DISTANCE 會帶 params.location）。
            const msg = withOutOfRangeTip(resCodeText(res), res);
            showNotification(msg, res.ok ? "success" : "error");
            generalButtonState(button, 'idle');
            if (!res.ok) {
                // R1：被拒絕就丟掉記住的位置，下一次按一定重新定位（見 geolocation.js）
                lastPunchPosition = null;
                forcePunchRelocate = true;
            }

            if (res.ok) {
                // 記錄成功時間 → 啟動 60 秒冷卻
                _lastPunchTimes[type] = Date.now();

                // 立即在今日紀錄區追加一筆（樂觀更新；下次 fetch 會用後端真實資料覆蓋）
                if (typeof appendTodayPunch === 'function') {
                    appendTodayPunch(type, new Date());
                }
                // 2026-04-27 合併：summary/detail 統一寫到 'month' cache，清這一個就夠
                if (typeof cacheManager !== 'undefined' && typeof cacheManager.invalidate === 'function') {
                    cacheManager.invalidate('month');
                }
                // A18：打卡成功後重算異常清單（今天的「本日未打卡」要馬上消失）
                _refreshAbnormalAfterPunch();

                const totalTime = apiEnd - punchStartTime;
                // 🚀 P5-1 性能統計輸出
                debugLog(`✅ 打卡成功！`);
                debugLog(`   總耗時: ${totalTime.toFixed(0)}ms`);
                debugLog(`   ├─ GPS獲取: ${geoTime.toFixed(0)}ms`);
                debugLog(`   ├─ API提交: ${apiTime.toFixed(0)}ms`);
                debugLog(`   └─ 其他: ${(totalTime - geoTime - apiTime).toFixed(0)}ms`);

                // 🚀 P5-3 優化：顯示後端詳細計時
                if (res.backend_timings) {
                    debugLog(`\n🔍 後端耗時分析:`);
                    debugLog(`   ├─ checkSession: ${res.backend_timings.session}ms`);
                    debugLog(`   ├─ validateCoordinates: ${res.backend_timings.validate}ms`);
                    debugLog(`   ├─ getLocationsCached: ${res.backend_timings.locations}ms`);
                    debugLog(`   ├─ 距離計算: ${res.backend_timings.distance}ms`);
                    debugLog(`   └─ appendRow: ${res.backend_timings.append}ms`);
                }
            }
        } catch (err) {
            console.error(err);
            generalButtonState(button, 'idle');
        } finally {
            // 釋放進行中 flag（無論成功失敗）
            _clearProgress();
        }
    };

    // 檢查快取位置是否仍然有效
    const canUseCachedPosition = lastPunchPosition &&
        (Date.now() - lastPunchPosition.timestamp < PUNCH_GEOLOCATION_OPTIONS.maximumAge) &&
        lastPunchPosition.accuracy <= GPS_ACCURACY_THRESHOLDS.FAIR;

    if (canUseCachedPosition) {
        // 🚀 P5-1 優化：使用快取位置時，立即提交（最快路徑）
        await submitPunch(lastPunchPosition.latitude, lastPunchPosition.longitude, lastPunchPosition.accuracy, 0);
        return;
    }

    // 記錄 GPS 獲取時間
    const geoStart = performance.now();

    // 獲取新位置
    // ⚠️ 必須 try/catch：GPS 逾時/抓不到時 getAccurateLocation 會 reject，
    // 此時 submitPunch 的 finally 不會執行，若不在這裡補 _clearProgress()，
    // _punchInProgress[type] 會卡住到 30 秒保險才解除（期間無法重試打卡）。
    try {
        await getAccurateLocation(async (lat, lng, accuracy) => {
            const geoEnd = performance.now();
            const geoTime = geoEnd - geoStart;
            await submitPunch(lat, lng, accuracy, geoTime);
        }, button);
    } catch (err) {
        // getAccurateLocation 內部已顯示錯誤並將按鈕重置為 idle，這裡只需解除進行中 flag
        console.warn('打卡定位失敗:', err);
        _clearProgress();
        // D16：逾時／訊號不足（code 2、3）只有一行提示，員工沒有下一步。
        // 比照定位被拒：給「重新嘗試」與「改用今日補卡」（管理員是手動打卡）。
        if (err && (err.code === 2 || err.code === 3)) {
            await handleLocationPermissionDenied(button, type, {
                title: tOr(typeof geolocationErrorKey === 'function' ? geolocationErrorKey(err) : '', '無法取得定位'),
                intro: tOr('GPS_TIP_OPEN_SKY', '請走到窗邊或空曠處，再按一次打卡。'),
                steps: [],
            });
        }
    }
}

/** D1：鎖住／解開一顆打卡鈕（另一顆正在處理中時用；不動按鈕文字） */
function _setPunchButtonLocked(btn, locked) {
    if (!btn) return;
    btn.disabled = !!locked;
    btn.classList.toggle('opacity-50', !!locked);
    btn.classList.toggle('cursor-not-allowed', !!locked);
}

// ===================================
// #region 權限拒絕降級
// ===================================

/** 打卡成功後重算異常清單（A18）；失敗只記錄，不影響打卡結果 */
function _refreshAbnormalAfterPunch() {
    if (typeof checkAbnormal !== 'function') return;
    try {
        if (typeof cacheManager !== 'undefined' && cacheManager?.clear) cacheManager.clear('abnormal');
    } catch (_) { /* ignore */ }
    checkAbnormal(1, true).catch((err) => console.warn('打卡後刷新異常清單失敗:', err));
}

// 處理地理位置權限被拒絕的情況
// helpOpts（D16）：定位逾時／訊號不足時共用同一個彈窗，只換標題與說明、不列開權限步驟
async function handleLocationPermissionDenied(button, type, helpOpts) {
    generalButtonState(button, 'idle');

    // 友善引導：跳出平台對應的「如何開啟定位」步驟 + 「重新嘗試」。
    // A8：次要選項依身分不同 —— 管理員才看得到「管理員手動打卡（無定位）」；
    // 一般員工按那顆只會得到「僅限管理員」，是死路，改給「改用今日補卡」。
    // （localStorage 的 userDept 只決定顯示哪顆鈕，真正的權限由後端驗證）
    if (typeof showLocationPermissionHelp === 'function') {
        let isAdminUser = false;
        try { isAdminUser = localStorage.getItem('userDept') === '管理員'; } catch (_) { /* ignore */ }
        const todayMakeupBtn = document.getElementById('today-makeup-btn');
        let secondary = null;
        if (isAdminUser) {
            secondary = {
                label: t('PROCEED_WITHOUT_LOCATION_BTN') || '管理員手動打卡（無定位）',
                onClick: () => submitPunchWithoutLocation(button)
            };
        } else if (todayMakeupBtn) {
            secondary = {
                label: tOr('LOC_HELP_USE_TODAY_MAKEUP', '改用今日補卡'),
                onClick: () => todayMakeupBtn.click()
            };
        }
        showLocationPermissionHelp({
            ...(helpOpts || {}),
            onRetry: () => {
                geolocationPermissionStatus = null; // 清權限快取再試
                if (typeof type === 'string') doPunch(type);
            },
            secondary: secondary
        });
        return;
    }

    // 後備（理論上 geolocation.js 已載入，不會走到這）：純文字通知
    const permissionMsg = t('LOCATION_PERMISSION_DENIED_DETAIL') ||
        '地理位置權限已被拒絕。請在瀏覽器設定中允許此網站存取您的位置，或聯繫管理員進行手動打卡。';
    showNotification(permissionMsg, "warning");
}

// ===================================
// #region 無定位打卡（管理員）
// ===================================

// 無定位打卡功能（管理員專用）
async function submitPunchWithoutLocation(button) {
    try {
        // 🌟 修正點 (問題1.1)：使用新的驗證函數
        const isAdmin = await verifyAdminPermission();
        if (!isAdmin) {
            // B14：登入過期時不要說「僅限管理員」，由 notifyAdminDenied 區分原因
            if (typeof notifyAdminDenied === 'function') notifyAdminDenied('ADMIN_ONLY_FEATURE');
            else showNotification(t('ADMIN_ONLY_FEATURE') || '此功能僅限管理員使用', "error");
            generalButtonState(button, 'idle');
            return;
        }

        // 獲取打卡類型
        const punchType = button === punchInBtn ? '上班' : '下班';

        // D17：沒有定位就直接寫入打卡，先確認一次（避免誤觸）
        const confirmed = await showConfirmDialog(tOr('CONFIRM_PUNCH_WITHOUT_LOCATION',
            '確定要不經定位，直接打「{type}」卡嗎？', { type: t(punchType) }));
        if (!confirmed) {
            generalButtonState(button, 'idle');
            return;
        }

        // 提交無定位打卡
        const res = await callApifetch({
            action: 'punchWithoutLocation',
            type: punchType,
            // F-L5：同上，不再把整串 userAgent 寫進人資紀錄
            note: '管理員手動授權 - 無GPS定位 | ' + (typeof deviceTag === 'function' ? deviceTag() : '')
        });

        const msg = resCodeText(res);
        showNotification(msg, res.ok ? "success" : "error");
        generalButtonState(button, 'idle');

        if (res.ok) {
            // B20：成功後今日紀錄要多一筆（與一般打卡相同的樂觀更新），並啟動 60 秒冷卻
            _lastPunchTimes[punchType] = Date.now();
            if (typeof appendTodayPunch === 'function') appendTodayPunch(punchType, new Date());
            if (typeof cacheManager !== 'undefined' && typeof cacheManager.invalidate === 'function') {
                cacheManager.invalidate('month');
            }
            _refreshAbnormalAfterPunch();
        }
    } catch (err) {
        console.error('無定位打卡失敗:', err);
        showNotification(t('PUNCH_FAILED') || '打卡失敗', "error");
        generalButtonState(button, 'idle');
    }
}
// #endregion


// CommonJS export（僅 Node.js/Jest，瀏覽器無影響）
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        doPunch,
        handleLocationPermissionDenied,
        submitPunchWithoutLocation,
        withOutOfRangeTip,
    };
}
