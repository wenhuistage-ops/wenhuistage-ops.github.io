/**
 * 地理位置模組（從 punch.js Region 1 抽出）
 *
 * 職責：
 * - Permissions API 查詢/請求
 * - 高精度 GPS 定位與重試
 * - 最近定位快取
 *
 * 依賴全域：showNotification、t、generalButtonState（core.js / i18n.js / ui.js）
 *
 * 載入順序：必須在 punch-flow.js 之前載入。
 */

// ===================================
// #region 地理位置常數與快取
// ===================================

let lastPunchPosition = null;
// R1：上一次打卡被後端拒絕（例如超出範圍）時設為 true，下一次定位不吃瀏覽器的舊位置。
// 否則員工照提示「走近再按一次」，5 分鐘內送出的都還是原地的座標。拿到新位置後自動復原。
let forcePunchRelocate = false;
const PUNCH_GEOLOCATION_OPTIONS = {
    enableHighAccuracy: true,  // 改為高精確度模式
    timeout: 15000,            // 增加超時時間到15秒
    maximumAge: 300000         // 5 分鐘內的快取位置
};

// GPS 精確度閾值設定
const GPS_ACCURACY_THRESHOLDS = {
    EXCELLENT: 10,   // 10公尺以內 - 優秀
    GOOD: 25,        // 25公尺以內 - 良好
    FAIR: 50,        // 50公尺以內 - 一般
    POOR: 100        // 100公尺以上 - 較差
};

// 地理位置權限狀態快取
let geolocationPermissionStatus = null;

// ===================================
// #region 權限查詢與請求
// ===================================

// 檢查地理位置權限狀態
async function checkGeolocationPermission() {
    if (!navigator.permissions) {
        // 不支持 Permissions API 的瀏覽器
        return 'unknown';
    }

    try {
        const result = await navigator.permissions.query({ name: 'geolocation' });
        geolocationPermissionStatus = result.state;

        // 監聽權限變化
        result.addEventListener('change', () => {
            geolocationPermissionStatus = result.state;
            debugLog('地理位置權限狀態變更:', result.state);
        });

        return result.state; // 'granted', 'denied', 'prompt'
    } catch (error) {
        console.warn('檢查地理位置權限失敗:', error);
        return 'unknown';
    }
}

// 請求地理位置權限（優化用戶體驗）
async function requestGeolocationPermission() {
    return new Promise((resolve) => {
        // 先檢查權限狀態
        checkGeolocationPermission().then(permission => {
            if (permission === 'granted') {
                // 權限已授予，直接解析
                resolve(true);
            } else if (permission === 'denied') {
                // 權限被拒絕
                resolve(false);
            } else {
                // 需要請求權限，嘗試獲取一次位置來觸發權限請求
                navigator.geolocation.getCurrentPosition(
                    () => resolve(true),  // 成功
                    (error) => {
                        // 只有「真的被拒絕」(code 1) 才當作沒有權限；
                        // GPS 抓不到 / 逾時 (code 2/3) 不是權限問題 —— 放行讓後續正式定位
                        // (getAccurateLocation) 顯示真正的錯誤，避免把訊號問題誤報成「使用者拒絕」。
                        if (error.code === error.PERMISSION_DENIED) {
                            resolve(false); // 使用者/系統拒絕
                        } else {
                            resolve(true);  // 非權限錯誤：放行，由正式定位流程回報真正原因
                        }
                    },
                    { timeout: 10000, enableHighAccuracy: false } // 快速檢查
                );
            }
        });
    });
}

// ===================================
// #region 精確定位（含重試）
// ===================================

/**
 * U-H2：把 GeolocationPositionError.code 對應到既有的 5 語 i18n key。
 * 原本直接顯示 `err.message`（瀏覽器英文原文）＋ `[code N]`，越南／印尼員工
 * 看到的是三種語言混在一起的字串。code 是標準值：1 拒絕 / 2 抓不到 / 3 逾時。
 * @param {{code?: number}} err
 * @returns {string} 已翻譯的錯誤訊息
 */
function geolocationErrorKey(err) {
    switch (err && err.code) {
        case 1: return 'ERROR_GEOLOCATION_PERMISSION_DENIED';
        case 2: return 'ERROR_GEOLOCATION_UNAVAILABLE';
        case 3: return 'ERROR_GEOLOCATION_TIMEOUT';
        default: return 'ERROR_GEOLOCATION_UNKNOWN';
    }
}

/**
 * 定位失敗訊息 ＋ 一句可執行的建議。
 * code 2/3（訊號不足、逾時）走空曠處提示；code 1 是權限問題，另有引導彈窗，不加。
 */
function geolocationErrorMessage(err) {
    const key = geolocationErrorKey(err);
    const base = tr_geo(key, '無法取得定位');
    if (key === 'ERROR_GEOLOCATION_UNAVAILABLE' || key === 'ERROR_GEOLOCATION_TIMEOUT') {
        return `${base} ${tr_geo('GPS_TIP_OPEN_SKY', '請走到窗邊或空曠處，再按一次打卡。')}`;
    }
    return base;
}

// 獲取精確位置的函數，包含精確度檢查和重試機制
async function getAccurateLocation(onSuccess, button, retryCount = 0) {
    const MAX_RETRIES = 1; // 🚀 P5-1 優化：只在完全失敗時重試一次
    const RETRY_DELAY = 500; // 500ms 快速重試

    return new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
            async (pos) => {
                const accuracy = pos.coords.accuracy;
                const lat = pos.coords.latitude;
                const lng = pos.coords.longitude;

                // 儲存位置資訊
                lastPunchPosition = {
                    latitude: lat,
                    longitude: lng,
                    accuracy: accuracy,
                    timestamp: Date.now()
                };
                forcePunchRelocate = false;

                // 🚀 P5-1 優化：移除精確度檢查，直接使用獲取的位置
                // 精確度驗證交由後端處理（後端知道公司位置和允許範圍）
                // 評估精確度品質（僅用於通知，不影響是否提交）
                let quality;
                if (accuracy <= GPS_ACCURACY_THRESHOLDS.EXCELLENT) {
                    quality = 'excellent';
                } else if (accuracy <= GPS_ACCURACY_THRESHOLDS.GOOD) {
                    quality = 'good';
                } else if (accuracy <= GPS_ACCURACY_THRESHOLDS.FAIR) {
                    quality = 'fair';
                } else {
                    quality = 'poor';
                }

                // 只在精確度太差時提示，但仍然提交
                if (quality === 'poor') {
                    // U-H2：光講「精確度 120m（較差）」員工不知道要做什麼，補一句可執行建議
                    const accuracyMsg = t('GPS_ACCURACY_WARNING', {
                        accuracy: Math.round(accuracy),
                        quality: t(`GPS_QUALITY_${quality.toUpperCase()}`) || quality
                    }) || `GPS精確度: ${Math.round(accuracy)}m (${quality})`;
                    showNotification(
                        `${accuracyMsg} ${tr_geo('GPS_TIP_OPEN_SKY', '請走到窗邊或空曠處，再按一次打卡。')}`,
                        "info"
                    );
                }

                // 呼叫成功回調
                await onSuccess(lat, lng, accuracy);
                resolve();
            },
            (err) => {
                // 🚀 P5-1 優化：只在網路錯誤時重試，不在精確度差時重試
                if (retryCount < MAX_RETRIES) {
                    // U-H2：改走帶參數的既有 key（{retry}/{max}）。原本還傳了 error: err.message，
                    // 但文案裡沒有 {error} 佔位符，那串英文本來就被丟掉，拿掉以免誤導。
                    const retryMsg = tr_geo('GPS_RETRY_ON_ERROR',
                        `GPS獲取失敗，正在重試 (${retryCount + 1}/${MAX_RETRIES})...`,
                        { retry: retryCount + 1, max: MAX_RETRIES });

                    showNotification(retryMsg, "warning");

                    setTimeout(() => {
                        getAccurateLocation(onSuccess, button, retryCount + 1)
                            .then(resolve)
                            .catch(reject);
                    }, RETRY_DELAY);
                    return;
                }

                // 達到最大重試次數，顯示錯誤
                // U-H2：改用依 err.code 對應的 5 語 key（不再拼瀏覽器英文原文與 [code N]）；
                // 原始 code/message 只留在 console 供排查。
                console.warn('定位失敗:', err && err.code, err && err.message);
                showNotification(geolocationErrorMessage(err), "error");
                generalButtonState(button, 'idle');
                reject(err);
            },
            forcePunchRelocate ? { ...PUNCH_GEOLOCATION_OPTIONS, maximumAge: 0 } : PUNCH_GEOLOCATION_OPTIONS
        );
    });
}
// #endregion

// ===================================
// #region 定位權限引導（被拒絕 code 1 時的友善說明）
// ===================================

let _geoHelpEl = null;

function _detectGeoPlatform() {
    const ua = navigator.userAgent || '';
    const isIOS = /iphone|ipad|ipod/i.test(ua) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = /android/i.test(ua);
    const isStandalone = window.navigator.standalone === true ||
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    return { isIOS, isAndroid, isStandalone };
}

function _closeGeoHelp() {
    if (_geoHelpEl && _geoHelpEl.parentNode) _geoHelpEl.parentNode.removeChild(_geoHelpEl);
    _geoHelpEl = null;
    document.removeEventListener('keydown', _onGeoHelpKeydown, true);
}

// A8：Esc 可以關掉定位引導視窗
function _onGeoHelpKeydown(e) {
    if (e.key === 'Escape' || e.key === 'Esc') {
        e.preventDefault();
        _closeGeoHelp();
    }
}

// 定位引導步驟：[翻譯鍵, 中文 fallback]，i18n 未載入時仍可顯示
const GEO_HELP_STEPS = {
    ios: [
        ['LOC_HELP_IOS_1', '開啟 iPhone 的「設定」App'],
        ['LOC_HELP_IOS_2', '點「隱私權與安全性」→「定位服務」，確認最上方總開關為開啟'],
        ['LOC_HELP_IOS_3', '往下找到 {app}，點進去選「使用 App 期間」，並開啟「精確位置」'],
        ['LOC_HELP_IOS_4', '回到本頁，點下方「重新嘗試」'],
    ],
    android: [
        ['LOC_HELP_ANDROID_1', '開啟手機「設定」→「位置」，確認定位已開啟'],
        ['LOC_HELP_ANDROID_2', '在瀏覽器點網址列左側的鎖頭圖示 →「權限」→「位置」→ 改為「允許」'],
        ['LOC_HELP_ANDROID_3', '（或：Chrome 選單 →「設定」→「網站設定」→「位置」→ 允許）'],
        ['LOC_HELP_ANDROID_4', '回到本頁，點下方「重新嘗試」'],
    ],
    desktop: [
        ['LOC_HELP_DESKTOP_1', '點瀏覽器網址列旁的鎖頭／資訊圖示'],
        ['LOC_HELP_DESKTOP_2', '找到「位置」權限，改為「允許」'],
        ['LOC_HELP_DESKTOP_3', '重新整理頁面後再試一次'],
    ],
};

/**
 * 顯示「如何開啟定位權限」引導彈窗（平台對應步驟 + 重新嘗試）
 * @param {Object} [opts]
 * @param {Function} [opts.onRetry] - 點「重新嘗試」時呼叫
 * @param {{label:string, onClick:Function}} [opts.secondary] - 次要動作（如管理員手動打卡）
 */
function showLocationPermissionHelp(opts) {
    opts = opts || {};
    if (_geoHelpEl) return; // 避免重複開啟
    const { isIOS, isAndroid, isStandalone } = _detectGeoPlatform();

    const appName = isStandalone
        ? tr_geo('LOC_HELP_APP_STANDALONE', '「文輝考勤」')
        : tr_geo('LOC_HELP_APP_SAFARI', '「Safari 網站」');
    const platform = isIOS ? 'ios' : (isAndroid ? 'android' : 'desktop');
    // D16：呼叫端可換掉標題／說明／步驟（定位逾時、訊號不足時共用這個彈窗，不列開權限步驟）
    const steps = Array.isArray(opts.steps)
        ? opts.steps
        : GEO_HELP_STEPS[platform].map(([key, zh]) => tr_geo(key, zh, { app: appName }));

    // 遮罩
    const overlay = document.createElement('div');
    overlay.style.cssText = [
        'position:fixed', 'inset:0', 'z-index:10000',
        'background:rgba(0,0,0,.45)', 'display:flex',
        'align-items:center', 'justify-content:center', 'padding:16px'
    ].join(';');

    // G4：這個彈窗全是內嵌樣式，吃不到 Tailwind 的 dark:，自己看 html.dark 換色
    const dark = document.documentElement.classList.contains('dark');

    // 卡片
    const card = document.createElement('div');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.style.cssText = [
        dark ? 'background:#1f2937' : 'background:#fff', dark ? 'color:#f3f4f6' : 'color:#1f2937', 'border-radius:16px',
        'max-width:440px', 'width:100%', 'padding:22px',
        'box-shadow:0 20px 60px rgba(0,0,0,.3)',
        'max-height:90vh', 'overflow:auto', 'font-size:15px', 'line-height:1.6'
    ].join(';');

    const title = document.createElement('div');
    title.textContent = opts.title || tr_geo('LOCATION_HELP_TITLE', '需要開啟定位權限');
    title.style.cssText = 'font-size:18px;font-weight:800;margin-bottom:6px';

    const intro = document.createElement('div');
    intro.textContent = opts.intro || tr_geo('LOCATION_HELP_INTRO', '打卡需要您的位置，但目前定位權限被關閉了。請依下列步驟開啟：');
    intro.style.cssText = `color:${dark ? '#d1d5db' : '#4b5563'};margin-bottom:14px`;

    const ol = document.createElement('ol');
    // A8：Tailwind 的 preflight 會把 ol 的編號拿掉，這裡明確指定 decimal 才看得到 1. 2. 3.
    ol.style.cssText = 'margin:0 0 18px 0;padding-left:24px;display:flex;flex-direction:column;gap:8px;list-style:decimal outside';
    steps.forEach((s) => {
        const li = document.createElement('li');
        li.textContent = s; // textContent：避免任何 XSS
        ol.appendChild(li);
    });

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;flex-direction:column;gap:10px';

    const retryBtn = document.createElement('button');
    retryBtn.textContent = tr_geo('LOCATION_HELP_RETRY', '重新嘗試');
    retryBtn.style.cssText = 'background:#4f46e5;color:#fff;border:none;border-radius:12px;padding:12px;font-weight:700;font-size:15px;cursor:pointer';
    retryBtn.onclick = () => { _closeGeoHelp(); if (typeof opts.onRetry === 'function') opts.onRetry(); };
    btnRow.appendChild(retryBtn);

    if (opts.secondary && typeof opts.secondary.onClick === 'function') {
        const secBtn = document.createElement('button');
        secBtn.textContent = opts.secondary.label || tr_geo('LOC_HELP_SECONDARY_DEFAULT', '其他方式');
        secBtn.style.cssText = (dark ? 'background:#374151;color:#f3f4f6;' : 'background:#f3f4f6;color:#374151;') + 'border:none;border-radius:12px;padding:11px;min-height:44px;font-weight:600;font-size:14px;cursor:pointer';
        secBtn.onclick = () => { _closeGeoHelp(); opts.secondary.onClick(); };
        btnRow.appendChild(secBtn);
    }

    const closeBtn = document.createElement('button');
    closeBtn.textContent = tr_geo('LOCATION_HELP_CLOSE', '關閉');
    // A15：觸控目標至少 44px 高
    closeBtn.style.cssText = `background:transparent;color:${dark ? '#d1d5db' : '#4b5563'};border:none;padding:6px;min-height:44px;font-size:14px;cursor:pointer`;
    closeBtn.onclick = _closeGeoHelp;
    btnRow.appendChild(closeBtn);

    card.appendChild(title);
    card.appendChild(intro);
    if (steps.length) card.appendChild(ol);
    card.appendChild(btnRow);
    overlay.appendChild(card);
    // 點遮罩空白處關閉
    overlay.addEventListener('click', (e) => { if (e.target === overlay) _closeGeoHelp(); });
    document.body.appendChild(overlay);
    _geoHelpEl = overlay;
    document.addEventListener('keydown', _onGeoHelpKeydown, true);
    try { retryBtn.focus(); } catch (_) { /* ignore */ }
}

// 取翻譯（無 i18n 時用中文 fallback），params 用於 {app} 之類的變數替換
function tr_geo(key, fallback, params) {
    let text = fallback;
    try {
        if (typeof t === 'function') {
            const v = t(key, params || {});
            if (v && v !== key) return v;
        }
    } catch (_) { /* ignore */ }
    for (const k in (params || {})) {
        text = text.replace(`{${k}}`, params[k]);
    }
    return text;
}
// #endregion


// CommonJS export（僅 Node.js/Jest，瀏覽器無影響）
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        PUNCH_GEOLOCATION_OPTIONS,
        GPS_ACCURACY_THRESHOLDS,
        checkGeolocationPermission,
        requestGeolocationPermission,
        getAccurateLocation,
        showLocationPermissionHelp,
        geolocationErrorKey,
        geolocationErrorMessage,
    };
}
