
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
// #region 1. 月曆
// ===================================

// 月曆載入序號（U-L12 競態保護）：每次 renderCalendar 遞增，
// API 回來時若序號已被更新的請求蓋過，代表使用者已切到別的月份 → 整批結果丟棄。
// 沒有這道保護，慢回應的舊月份會覆蓋掉新月份的畫面。
let _calendarRequestSeq = 0;

/**
 * 月曆載入失敗時，把「正在載入…」換成可點擊的重試提示（U-M9）
 *
 * 舊版失敗只跳 toast、catch 完全靜默，格子永遠停在「正在載入…」，
 * 使用者沒有任何辦法讓它重來。
 *
 * @param {HTMLElement} grid  #calendar-grid
 * @param {Function} onRetry  點擊時要重跑的函式
 * @param {string} [detail]   技術原因（例外訊息）。手機看不到 console，
 *                            管理員回報時只能靠這行；一般員工端不傳。
 */
function renderCalendarLoadError(grid, onRetry, detail) {
    if (!grid) return;
    grid.replaceChildren();
    const wrap = document.createElement('div');
    wrap.className = 'col-span-full text-center py-6';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
        'calendar-retry-btn px-4 py-3 text-sm font-medium rounded-lg border ' +
        'border-red-300 dark:border-red-700 text-red-700 dark:text-red-300 ' +
        'bg-red-50 dark:bg-red-900/30 hover:bg-red-100 dark:hover:bg-red-900/50 transition';
    // i18n key 尚未加入 i18n/*.json 時 t() 會回 key 本身，退回中文文案
    const RETRY_KEY = 'CALENDAR_LOAD_FAILED_RETRY';
    const retryText = (typeof t === 'function') ? t(RETRY_KEY) : RETRY_KEY;
    btn.setAttribute('data-i18n', RETRY_KEY);
    btn.textContent = (retryText && retryText !== RETRY_KEY) ? retryText : '載入失敗，點此重試';
    btn.addEventListener('click', () => { if (typeof onRetry === 'function') onRetry(); });
    wrap.appendChild(btn);
    if (detail) {
        const note = document.createElement('p');
        note.className = 'mt-2 text-xs text-gray-500 dark:text-gray-400 break-words';
        note.textContent = String(detail).slice(0, 200);
        wrap.appendChild(note);
    }
    grid.appendChild(wrap);
    if (typeof renderTranslations === 'function') renderTranslations(wrap);
}

// 渲染日曆的函式
async function renderCalendar(date, isrefresh = false) {
    const monthTitle = document.getElementById('month-title');
    const calendarGrid = document.getElementById('calendar-grid');
    const year = date.getFullYear();
    const month = date.getMonth();
    const today = new Date();

    // 生成 monthKey
    const monthkey = year + "-" + String(month + 1).padStart(2, "0");

    // A26：標題先換成目標月份，不要等資料載完（慢網路時按了 ► 標題不動，像沒反應）
    if (monthTitle) {
        monthTitle.textContent = t("MONTH_YEAR_TEMPLATE", { year: year, month: month + 1 });
    }

    // D13：當日明細若是別的月份的，換月時收起來（不然上個月的明細會留在這個月下面）
    const dailyCard = document.getElementById('daily-records-card');
    if (dailyCard && dailyCard.dataset.date && !String(dailyCard.dataset.date).startsWith(monthkey)) {
        dailyCard.style.display = 'none';
        delete dailyCard.dataset.date;
    }

    // 本次請求的序號；回應處理前先確認自己還是最新的那一個
    const mySeq = ++_calendarRequestSeq;
    const isStale = () => mySeq !== _calendarRequestSeq;

    // 檢查快取中是否已有該月份資料
    const cachedData = cacheManager.get('month', monthkey);
    if (cachedData && !isrefresh) {
        // 如果有，直接從快取讀取資料並渲染
        const records = cachedData;
        renderCalendarWithData(year, month, today, records, calendarGrid, monthTitle);
        recordMonthNavigation(date);
        // 預加載已停用（2026-04-27）：與 getCalendarSummary 重複燒 reads，
        // detail 與相鄰月份改為 lazy load。詳見 admin.js 同處註解。
    } else {
        // 如果沒有，才發送 API 請求
        // 清空日曆，顯示載入狀態，並確保置中
        // ✅ XSS防護：使用 DOMPurify 淨化 HTML
        calendarGrid.innerHTML = DOMPurify.sanitize('<div data-i18n="LOADING" class="col-span-full text-center text-gray-500 dark:text-gray-400 py-4">正在載入...</div>');
        renderTranslations(calendarGrid);
        // D13：載入中不要留著上個月的「本月累計時數」
        if (calendarGrid.parentNode) {
            calendarGrid.parentNode.querySelectorAll('.total-hours-row, .calendar-empty-note').forEach((el) => el.remove());
        }
        try {
            const res = await callApifetch({
                action: 'getCalendarSummary',
                month: monthkey,
                userId: userId
            });
            // 使用者已切到別的月份：這批結果過期，不能蓋畫面
            if (isStale()) return;
            if (res.ok) {
                cacheMonthData(monthkey, res.records.dailyStatus);

                // 收到資料後，清空載入訊息
                // ✅ XSS防護：使用 replaceChildren() 替代 innerHTML
                calendarGrid.replaceChildren();

                const records = cacheManager.get('month', monthkey) || [];
                renderCalendarWithData(year, month, today, records, calendarGrid, monthTitle);
                recordMonthNavigation(date);

                // 預加載已停用（2026-04-27），同上方註解。
            } else {
                console.error("Failed to fetch attendance records:", res.code || '');
                showNotification(apiErrorText(res, 'ERROR_FETCH_RECORDS'), "error");
                // U-M9：不能只跳 toast，格子要換成可重試
                renderCalendarLoadError(calendarGrid, () => renderCalendar(date, true));
            }
        } catch (err) {
            console.error(err);
            if (isStale()) return;
            showNotification(apiErrorText(err, 'ERROR_FETCH_RECORDS'), "error");
            renderCalendarLoadError(calendarGrid, () => renderCalendar(date, true));
        }
    }
}

/**
 * 🚀 預加載相鄰月份資料
 * 當用戶查看當前月份時，異步加載上一個月和下一個月
 * 預加載靜默進行，不會阻塞 UI
 * @param {Date} currentDate - 當前查看的月份
 */
async function preloadAdjacentMonths(currentDate) {
    try {
        const userId = localStorage.getItem("sessionUserId");
        if (!userId) return; // 未登入，不預加載

        // 計算上一個月和下一個月
        const prevMonth = new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1);
        const nextMonth = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1);

        // 生成月份鍵值
        const prevKey = formatMonthKey(prevMonth);
        const nextKey = formatMonthKey(nextMonth);
        const predictedKeys = getPredictedMonthKeys(currentDate);
        const uniqueKeys = [prevKey, nextKey, ...predictedKeys].filter((key, idx, arr) => key && arr.indexOf(key) === idx);

        uniqueKeys.forEach((key, index) => {
            if (cacheManager.get('month', key)) return;
            const delay = PRELOAD_BASE_DELAY + index * PRELOAD_INCREMENT_DELAY;
            setTimeout(async () => {
                try {
                    const res = await callApifetch({
                        action: 'getCalendarSummary',
                        month: key,
                        userId: userId
                    });

                    if (res.ok) {
                        cacheMonthData(key, res.records.dailyStatus);
                        debugLog(`✅ 預加載 ${key} 成功`);
                    }
                } catch (err) {
                    console.warn(`⚠️ 預加載 ${key} 失敗:`, err.message);
                }
            }, delay);
        });
    } catch (err) {
        console.warn("⚠️ 預加載相鄰月份出錯:", err.message);
    }
}

function cacheMonthData(monthkey, data) {
    // 🌟 P1-3 改進：使用統一的 CacheManager
    cacheManager.set('month', monthkey, data);
}

async function loadMonthDetailData(monthkey, targetUserId = null) {
    const userId = targetUserId || localStorage.getItem("sessionUserId") || window.userId;
    if (!userId) return [];

    // 2026-04-27 合併：getCalendarSummary 與 getAttendanceDetails 後端產生
    // 完全相同的 dailyStatus；不再呼叫 getAttendanceDetails，改從既有月曆快取取，
    // 沒有再呼叫 getCalendarSummary 補上。
    if (targetUserId) {
        // admin 模式：先看 admin 月曆快取（key 統一走 adminMonthCacheKey，定義在 admin.js）
        const adminKey = adminMonthCacheKey(targetUserId, monthkey);
        if (typeof adminMonthDataCache !== 'undefined' && adminMonthDataCache[adminKey]) {
            return adminMonthDataCache[adminKey];
        }
    } else {
        // 員工自己模式：先看員工月曆快取（key = monthkey）
        const cached = cacheManager.get('month', monthkey);
        if (cached) return cached;
    }

    // 進行中的同月份載入：等同一個 promise，避免重複發請求
    const promiseKey = `${userId}-${monthkey}`;
    if (monthDetailLoadPromises[promiseKey]) {
        const res = await monthDetailLoadPromises[promiseKey];
        return res.ok ? (res.records.dailyStatus || []) : [];
    }

    try {
        monthDetailLoadPromises[promiseKey] = callApifetch({
            action: 'getCalendarSummary',
            month: monthkey,
            userId: userId,
        });
        const res = await monthDetailLoadPromises[promiseKey];
        if (res.ok) {
            const details = res.records.dailyStatus || [];
            // 寫回對應的月曆快取，下次切月份就能直接命中
            if (targetUserId && typeof adminMonthDataCache !== 'undefined') {
                adminMonthDataCache[adminMonthCacheKey(targetUserId, monthkey)] = details;
            } else {
                cacheManager.set('month', monthkey, details);
            }
            return details;
        }
    } catch (err) {
        console.error('Failed to load month data:', err);
    } finally {
        delete monthDetailLoadPromises[promiseKey];
    }
    return [];
}

function formatMonthKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function parseMonthKey(monthKey) {
    const [year, month] = monthKey.split('-').map(Number);
    return new Date(year, month - 1, 1);
}

function recordMonthNavigation(date) {
    const monthKey = formatMonthKey(date);
    if (monthNavigationHistory[monthNavigationHistory.length - 1] !== monthKey) {
        monthNavigationHistory.push(monthKey);
    }
    if (monthNavigationHistory.length > 6) {
        monthNavigationHistory.shift();
    }
}

function getPredictedMonthKeys(currentDate) {
    if (monthNavigationHistory.length < 2) return [];

    const last = parseMonthKey(monthNavigationHistory[monthNavigationHistory.length - 1]);
    const prev = parseMonthKey(monthNavigationHistory[monthNavigationHistory.length - 2]);
    const direction = (last.getFullYear() - prev.getFullYear()) * 12 + (last.getMonth() - prev.getMonth());

    if (Math.abs(direction) !== 1) return [];

    const next1 = new Date(currentDate.getFullYear(), currentDate.getMonth() + direction, 1);
    const next2 = new Date(currentDate.getFullYear(), currentDate.getMonth() + direction * 2, 1);
    const nextKeys = [formatMonthKey(next1)];

    // 只有當預測方向持續一致時才額外預載第二個月
    if (monthNavigationHistory.length >= 3) {
        const prev2 = parseMonthKey(monthNavigationHistory[monthNavigationHistory.length - 3]);
        const direction2 = (prev.getFullYear() - prev2.getFullYear()) * 12 + (prev.getMonth() - prev2.getMonth());
        if (direction2 === direction) {
            nextKeys.push(formatMonthKey(next2));
        }
    }
    return nextKeys;
}

// 新增一個獨立的渲染函式，以便從快取或 API 回應中調用
function renderCalendarWithData(year, month, today, records, calendarGrid, monthTitle, isForAdmin = false) {
    // 後端回應是信任邊界：dailyStatus 只要有一列少了 date（舊 schema 的聚合 doc、
    // 半寫入的紀錄），下面的 recordsByDate[r.date] / r.date.startsWith() 就丟 TypeError，
    // 整個月曆炸成空白 + 「發生系統錯誤」。這裡是管理員月曆與員工月份檢視的唯一匯流點，
    // 過濾一次兩邊都受保護（下方 defaultDateKey 早就有同樣的 r.date && 判斷，補齊即可）。
    records = Array.isArray(records)
        ? records.filter((r) => r && typeof r.date === 'string' && r.date)
        : [];

    // 確保日曆網格在每次渲染前被清空
    calendarGrid.replaceChildren();
    monthTitle.textContent = t("MONTH_YEAR_TEMPLATE", {
        year: year,
        month: month + 1
    });

    // 預載當年（與相鄰年）國定假日，第一次有等待，後續從 cache 取
    if (typeof ensureHolidaysLoaded === 'function') {
        ensureHolidaysLoaded(year).then(() => {
            // 載入完後若日曆還在頁面上，補標紅字
            calendarGrid.querySelectorAll('.day-cell[data-date]').forEach((cell) => {
                const dk = cell.dataset.date;
                if (typeof isHoliday === 'function' && isHoliday(dk)) {
                    cell.classList.add('holiday-text');
                    const name = (typeof getHolidayName === 'function') ? getHolidayName(dk) : '';
                    if (name) {
                        cell.title = name;
                        // D15：假日表晚到時，讀屏用的 aria-label 也要補上假日名稱
                        const label = cell.getAttribute('aria-label') || '';
                        if (label && !label.includes(name)) {
                            cell.setAttribute('aria-label', label.replace(dk, `${dk} ${name}`));
                        }
                    }
                }
            });
        });
    }

    // 移除舊的累計時數行
    const existingTotalRows = calendarGrid.parentNode.querySelectorAll('.total-hours-row');
    existingTotalRows.forEach(row => row.remove());

    // 計算本月累計時數：毛時（含休息）與淨時（扣休息，與薪資/週圖一致）都算
    const currentMonthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
    let totalHours = 0;      // 毛時（punchOut − punchIn，未扣休息）
    let totalNetHours = 0;   // 淨時（扣除休息時間）
    const _breakTimes = (typeof window !== 'undefined' && typeof window.getCachedBreakTimes === 'function')
        ? window.getCachedBreakTimes() : [];
    const _enrichFn = (typeof window !== 'undefined' && typeof window.enrichDayWithLaborStats === 'function')
        ? window.enrichDayWithLaborStats : null;

    // 🚀 P4-2 優化：提前建立 recordsByDate Map
    const recordsByDate = {};
    records.forEach(r => {
        if (!recordsByDate[r.date]) recordsByDate[r.date] = [];
        recordsByDate[r.date].push(r);
        // 同時計算時數（避免第二次循環）
        if (r.date.startsWith(currentMonthKey)) {
            const gross = parseFloat(r.hours || 0);
            totalHours += gross;
            // 淨時：優先用已 enriched 的 laborStats.net，否則即時 enrich（與 weekly-chart 一致）
            let net = null;
            if (r.laborStats && typeof r.laborStats.net === 'number') net = r.laborStats.net;
            else if (_enrichFn) {
                const e = _enrichFn(r, _breakTimes);
                net = (e && e.laborStats && typeof e.laborStats.net === 'number') ? e.laborStats.net : null;
            }
            totalNetHours += (typeof net === 'number' ? net : gross); // 無 break 資料時退回毛時
        }
    });
    totalHours = totalHours.toFixed(2);
    totalNetHours = totalNetHours.toFixed(2);

    // 取得該月第一天是星期幾
    const firstDayOfMonth = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    // 🚀 P4-2 優化：使用 DocumentFragment 批量插入日期格子
    const fragment = document.createDocumentFragment();

    // 填補月初的空白格子
    for (let i = 0; i < firstDayOfMonth; i++) {
        const emptyCell = document.createElement('div');
        emptyCell.className = 'day-cell';
        fragment.appendChild(emptyCell);
    }

    // 根據資料渲染每一天的顏色
    for (let i = 1; i <= daysInMonth; i++) {
        const dayCell = document.createElement('div');
        const cellDate = new Date(year, month, i);
        dayCell.textContent = i;
        let dateKey = `${year}-${String(month + 1).padStart(2, '0')}-${String(i).padStart(2, '0')}`;
        let dateClass = 'normal-day';

        const todayRecords = recordsByDate[dateKey] || [];
        // 假日判斷：優先從 holidays-client 取（台灣國定假日 + 補假），
        // 退路用 dailyStatus.isHoliday（GS 後端標記）。
        let isHolidayDay = false;
        if (typeof window !== 'undefined' && typeof window.isHoliday === 'function') {
            isHolidayDay = window.isHoliday(dateKey);
        }

        if (todayRecords.length > 0) {
            const record = todayRecords[0];
            const reason = record.reason;

            // dailyStatus.isHoliday 作為退路（若 holidays-client 還沒 ready）
            if (!isHolidayDay) isHolidayDay = record.isHoliday || false;

            // 設定背景顏色 (根據打卡狀態)；顏色與 renderCalendarLegend 的圖例一一對應
            switch (reason) {
                case "STATUS_PUNCH_IN_MISSING":
                case "STATUS_PUNCH_OUT_MISSING":
                case "STATUS_BOTH_MISSING":
                    dateClass = 'abnormal-day';
                    break;
                case "STATUS_PUNCH_NORMAL":
                    dateClass = 'day-off';
                    break;
                case "STATUS_REPAIR_PENDING":
                    dateClass = 'pending-virtual';
                    break;
                case "STATUS_REPAIR_APPROVED":
                    dateClass = 'approved-virtual';
                    break;
                case "STATUS_LEAVE_PENDING":
                    dateClass = 'leave-pending';
                    break;
                case "STATUS_LEAVE_APPROVED":
                    dateClass = 'leave-approved';
                    break;
                case "STATUS_VACATION_PENDING":
                    dateClass = 'vacation-pending';
                    break;
                case "STATUS_VACATION_APPROVED":
                    dateClass = 'vacation-approved';
                    break;
                default:
                    if (reason && reason !== "") {
                        dateClass = 'pending-adjustment'; // 假設所有有備註的都算 pending
                    }
                    break;
            }
        }
        if (isHolidayDay) {
            // 由於是假日，將日期文字設為紅色 (需在 CSS 中定義 .holiday-text)
            dayCell.classList.add('holiday-text');
            // 顯示假日名稱（hover tooltip）
            if (typeof window !== 'undefined' && typeof window.getHolidayName === 'function') {
                const name = window.getHolidayName(dateKey);
                if (name) dayCell.title = name;
            }
        }

        const isToday = (year === today.getFullYear() && month === today.getMonth() && i === today.getDate());
        // 未來日期以「本地日期」比較：cellDate 由 new Date(year, month, i) 建立
        // 已是本地 00:00，today 則含時分秒，直接比會把今天判成過去 → 用 isFutureDateKey
        const isFuture = (typeof isFutureDateKey === 'function')
            ? isFutureDateKey(dateKey, today)
            : cellDate > today;
        // A11：員工月曆的未來日期可以點（預先請假）；管理員月曆維持不可點
        const futureClickable = isFuture && !isForAdmin;
        if (isToday) {
            dayCell.classList.add('today');
        } else if (isFuture) {
            // 未來日期已經有假單（審核中／已核准）就照假單上色，否則灰底
            dayCell.classList.add(/^(leave|vacation)-/.test(dateClass) ? dateClass : 'future-day');
            if (!futureClickable) dayCell.style.pointerEvents = 'none'; // 未來日期不可點擊
        } else {
            dayCell.classList.add(dateClass);
        }

        // U-L3：日期格原本是純 div + click 委派，鍵盤與讀屏完全操作不到。
        // 可點的日子補上 button 語意與 tab 焦點（不可點的未來日期不進 tab 序）
        if (!isFuture || futureClickable) {
            dayCell.setAttribute('role', 'button');
            dayCell.setAttribute('tabindex', '0');
            const holidayName = dayCell.title || '';
            // D15：aria-label 原本只有日期，讀屏聽不出這天是缺卡、審核中還是正常
            const dayReason = todayRecords.length > 0 ? todayRecords[0].reason : '';
            const statusText = dayReason ? tOr(dayReason, '') : '';
            dayCell.setAttribute('aria-label', [
                dateKey,
                isToday ? tOr('CAL_LEGEND_TODAY', '今天') : '',
                holidayName,
                statusText,
            ].filter(Boolean).join(' '));
        } else {
            dayCell.setAttribute('aria-disabled', 'true');
        }

        // 2026-05-14：含「系統虛擬卡」的日子加紫色角標（不影響 reason 顏色）
        // record.hasVirtual flag 由後端 summarizeByDay 設置
        if (todayRecords.length > 0 && todayRecords[0].hasVirtual) {
            dayCell.classList.add('has-virtual');
        }

        dayCell.classList.add('day-cell');
        dayCell.dataset.date = dateKey;
        dayCell.dataset.records = JSON.stringify(todayRecords); // 儲存當天資料

        fragment.appendChild(dayCell);
    }

    // 填補月末的空白格子，使日曆填滿完整的行數
    const cellsAdded = firstDayOfMonth + daysInMonth;
    const rowsNeeded = Math.ceil(cellsAdded / 7);
    const totalCells = rowsNeeded * 7;
    const remainingCells = totalCells - cellsAdded;

    for (let i = 0; i < remainingCells; i++) {
        const emptyCell = document.createElement('div');
        emptyCell.className = 'day-cell empty';
        fragment.appendChild(emptyCell);
    }

    calendarGrid.appendChild(fragment);

    // 🚀 優化：使用事件委托替代 31 個個別監聽器
    // 先移除舊的監聽器（如果存在），避免重複添加
    const oldListener = calendarGrid._calendarClickListener;
    if (oldListener) {
        calendarGrid.removeEventListener('click', oldListener);
    }

    // 創建新的事件監聽器函數
    const activateCell = (dayCell) => {
        if (!dayCell) return;
        const dateStr = dayCell.dataset.date;
        if (!dateStr) return;

        // 排除未來日期
        // ⚠️ U-M2：舊版寫 new Date(dateStr)，'YYYY-MM-DD' 依規範以 UTC 午夜解析，
        //    在台灣（UTC+8）等於當地 08:00；凌晨 00:00–07:59 點「今天」會被判成
        //    未來日期而完全沒反應。一律用本地解析的 isFutureDateKey。
        const future = (typeof isFutureDateKey === 'function')
            ? isFutureDateKey(dateStr, today)
            : false;
        // A11：員工月曆的未來日期可點（明細只給請假鈕）；管理員月曆不行
        if (future && isForAdmin) return;

        // 判斷是否為管理員日曆
        if (isForAdmin && adminSelectedUserId) {
            renderAdminDailyRecords(dateStr, adminSelectedUserId);
        } else if (!isForAdmin) {
            // A10：明細卡在週工時圖下面，點了日期要把它捲進畫面，否則像沒反應。
            // 卡片要等資料載完才顯示，所以等 renderDailyRecords 完成再捲。
            Promise.resolve(renderDailyRecords(dateStr)).catch(() => {}).then(() => {
                const detailCard = document.getElementById('daily-records-card');
                if (detailCard && detailCard.offsetParent && typeof detailCard.scrollIntoView === 'function') {
                    detailCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            });
        }

        // 同步渲染週工時長條圖
        if (typeof renderWeeklyChart === 'function') {
            const chartCard = isForAdmin
                ? document.getElementById('admin-weekly-chart-card')
                : document.getElementById('weekly-chart-card');
            if (chartCard) renderWeeklyChart(chartCard, records, dateStr, 'total');
        }
    };

    const newListener = (event) => {
        activateCell(event.target.closest('.day-cell:not(.empty)'));
    };

    // U-L3：Enter / Space 等同點擊（讀屏與鍵盤使用者的唯一入口）
    const oldKeyListener = calendarGrid._calendarKeyListener;
    if (oldKeyListener) {
        calendarGrid.removeEventListener('keydown', oldKeyListener);
    }
    const keyListener = (event) => {
        if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
        const dayCell = event.target.closest('.day-cell[role="button"]');
        if (!dayCell) return;
        event.preventDefault(); // Space 會捲動頁面
        activateCell(dayCell);
    };
    calendarGrid._calendarKeyListener = keyListener;
    calendarGrid.addEventListener('keydown', keyListener);

    // 保存監聽器引用以便後續移除
    calendarGrid._calendarClickListener = newListener;
    calendarGrid.addEventListener('click', newListener);

    // 在日曆最下面一行顯示本月累計時數（作為獨立的全寬行）
    const totalRow = document.createElement('div');
    totalRow.className = 'total-hours-row mt-2 p-2 bg-gray-100 dark:bg-gray-700 text-center rounded-lg';

    // 🚀 優化：簡單的數字不需要 DOMPurify 掃描
    // 使用 textContent 設置文本內容，避免 XSS 風險且性能更好
    const hourLabel = document.createElement('span');
    hourLabel.setAttribute('data-i18n', 'MONTH_TOTAL_HOURS_PREFIX');
    hourLabel.textContent = t('MONTH_TOTAL_HOURS_PREFIX');

    const hourValue = document.createElement('span');
    const hoursUnit = (typeof t === 'function' && t('UNIT_HOURS')) || '小時';
    // 淨時為主（與薪資一致），毛時（含休息）括號附註
    const netLabel = (typeof t === 'function' && t('LABEL_NET_HOURS')) || '淨時';
    const grossLabel = (typeof t === 'function' && t('LABEL_GROSS_HOURS')) || '毛時';
    hourValue.textContent = `${totalNetHours} ${hoursUnit}（${netLabel}）／ ${totalHours} ${hoursUnit}（${grossLabel}）`;

    totalRow.appendChild(hourLabel);
    totalRow.appendChild(hourValue);

    calendarGrid.parentNode.appendChild(totalRow);
    renderTranslations(totalRow); // 如果有翻譯需求，渲染翻譯

    // 員工月曆：空月份提示（A26）與顏色圖例（A10）。管理員月曆由 admin.js 自己呼叫 renderCalendarLegend。
    if (!isForAdmin) {
        const parent = calendarGrid.parentNode;
        parent.querySelectorAll('.calendar-empty-note').forEach((el) => el.remove());
        const hasMonthRecords = records.some((r) => r.date.startsWith(currentMonthKey));
        if (!hasMonthRecords) {
            const note = document.createElement('p');
            note.className = 'calendar-empty-note text-center text-sm text-gray-500 dark:text-gray-400 mt-2';
            note.setAttribute('data-i18n', 'TABLE_NO_DATA');
            note.textContent = tOr('TABLE_NO_DATA', '本月無打卡紀錄');
            parent.insertBefore(note, totalRow);
        }
        renderCalendarLegend(parent);
    }

    // 預設渲染週工時長條圖：若所在月為當月則 default 為今天，否則該月最後有資料的一天
    if (typeof renderWeeklyChart === 'function') {
        const chartCard = isForAdmin
            ? document.getElementById('admin-weekly-chart-card')
            : document.getElementById('weekly-chart-card');
        if (chartCard) {
            const isCurrentMonth = (year === today.getFullYear() && month === today.getMonth());
            let defaultDateKey = null;
            if (isCurrentMonth) {
                defaultDateKey = `${year}-${String(month + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
            } else {
                // 找該月最後一筆有資料的日期
                const inMonth = (records || []).filter((r) => r.date && r.date.startsWith(currentMonthKey));
                if (inMonth.length) {
                    defaultDateKey = inMonth[inMonth.length - 1].date;
                }
            }
            renderWeeklyChart(chartCard, records, defaultDateKey, 'total');

            // 監聽 chart 內 column 點擊，同步切換打卡紀錄（避免重複綁定：先解綁舊的）
            if (chartCard._weeklyChartSelectListener) {
                chartCard.removeEventListener('weeklyChart:select', chartCard._weeklyChartSelectListener);
            }
            const listener = (e) => {
                const dk = e.detail?.date;
                if (!dk) return;
                if (isForAdmin && adminSelectedUserId) {
                    renderAdminDailyRecords(dk, adminSelectedUserId);
                } else if (!isForAdmin) {
                    renderDailyRecords(dk);
                }
            };
            chartCard.addEventListener('weeklyChart:select', listener);
            chartCard._weeklyChartSelectListener = listener;
        }
    }
}

/**
 * A10：月曆顏色圖例（員工月曆與管理員月曆共用）。
 * 會先移除 containerEl 內既有的圖例再重畫，所以每次重畫月曆都可以直接呼叫。
 * 色塊直接套用日期格的 class（.day-cell.xxx），圖例與格子顏色永遠一致。
 * @param {HTMLElement} containerEl 圖例要加在哪個容器的最後面（通常是月曆格線的父層）
 */
function renderCalendarLegend(containerEl) {
    if (!containerEl) return;
    containerEl.querySelectorAll('.calendar-legend').forEach((el) => el.remove());
    // [色塊 class, i18n key, 中文後備, 色塊內文字]
    const items = [
        ['today', 'CAL_LEGEND_TODAY', '今天'],
        ['day-off', 'STATUS_PUNCH_NORMAL', '打卡正常'],
        ['abnormal-day', 'CAL_LEGEND_MISSING', '缺卡'],
        ['pending-virtual', 'STATUS_REPAIR_PENDING', '補卡(審核中)'],
        ['approved-virtual', 'STATUS_REPAIR_APPROVED', '補卡通過'],
        ['leave-pending', 'STATUS_LEAVE_PENDING', '請假(審核中)'],
        ['leave-approved', 'STATUS_LEAVE_APPROVED', '請假已批准'],
        ['normal-day holiday-text', 'CAL_LEGEND_HOLIDAY', '假日', '1'],
        ['normal-day has-virtual', 'BADGE_SOURCE_VIRTUAL', '虛擬卡'],
    ];
    const legend = document.createElement('div');
    legend.className = 'calendar-legend';
    items.forEach(([cls, key, zh, text]) => {
        const item = document.createElement('span');
        item.className = 'calendar-legend-item';
        const swatch = document.createElement('span');
        swatch.className = `day-cell calendar-legend-swatch ${cls}`;
        swatch.setAttribute('aria-hidden', 'true');
        if (text) swatch.textContent = text;
        const label = document.createElement('span');
        label.setAttribute('data-i18n', key);
        label.textContent = tOr(key, zh);
        item.appendChild(swatch);
        item.appendChild(label);
        legend.appendChild(item);
    });
    containerEl.appendChild(legend);
}

// 共用 helper：在指定 title 元素之後插入「假日類型」badge
// （國定假日 / 例假日 / 休息日 / 工作日 + 假日名稱 hover 顯示）
function renderDayKindBadge(titleEl, dateKey) {
    if (!titleEl || !dateKey) return;
    // 移除舊 badge（如果有）
    const next = titleEl.nextElementSibling;
    if (next && next.classList && next.classList.contains('day-kind-badge-row')) {
        next.remove();
    }
    if (typeof window.getDayKind !== 'function') return;
    const info = window.getDayKind(dateKey);
    const KIND_KEY = {
        public: 'DAY_KIND_PUBLIC_HOLIDAY',
        regular: 'DAY_KIND_REGULAR_LEAVE',
        rest: 'DAY_KIND_REST_DAY',
        workday: 'DAY_KIND_WORKDAY',
    };
    const COLORS = {
        public: 'bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-200',
        regular: 'bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-200',
        rest: 'bg-orange-100 text-orange-700 dark:bg-orange-900 dark:text-orange-200',
        workday: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300',
    };
    const i18nKey = KIND_KEY[info.kind] || 'DAY_KIND_WORKDAY';
    const colorClass = COLORS[info.kind] || COLORS.workday;
    const labelText = t(i18nKey) || info.kind;
    const row = document.createElement('div');
    row.className = 'day-kind-badge-row flex items-center gap-2 mb-3 -mt-1';
    const badge = document.createElement('span');
    badge.setAttribute('data-i18n', i18nKey);
    badge.className = `text-xs font-semibold px-2 py-1 rounded-md ${colorClass}`;
    badge.textContent = labelText;
    row.appendChild(badge);
    if (info.name) {
        const nameSpan = document.createElement('span');
        nameSpan.className = 'text-sm font-medium text-red-600 dark:text-red-300';
        nameSpan.textContent = info.name;
        row.appendChild(nameSpan);
    }
    titleEl.parentNode.insertBefore(row, titleEl.nextSibling);
}

// 新增：渲染每日紀錄的函式 (修正非同步問題)
async function renderDailyRecords(dateKey) {
    const dailyRecordsCard = document.getElementById('daily-records-card');
    const dailyRecordsTitle = document.getElementById('daily-records-title');
    const dailyRecordsList = document.getElementById('daily-records-list');
    const dailyRecordsEmpty = document.getElementById('daily-records-empty');
    const dailyRecordsLoading = document.getElementById('daily-records-loading');

    dailyRecordsTitle.textContent = t("DAILY_RECORDS_TITLE", {
        dateKey: dateKey
    });
    renderDayKindBadge(dailyRecordsTitle, dateKey);

    // A2：記住目前顯示的是哪一天，送出補卡／請假後 make-up.js 會用它重畫這張卡
    dailyRecordsCard.dataset.date = dateKey;
    dailyRecordsCard.style.display = 'block';
    dailyRecordsList.replaceChildren();
    dailyRecordsEmpty.style.display = 'none';
    if (dailyRecordsLoading) {
        dailyRecordsLoading.style.display = 'block';
    }


    // U-M2：dateKey 是 'YYYY-MM-DD'，直接切字串取月份鍵，不要 new Date(dateKey)
    // （UTC 解析在負時區會落到前一天，月份跟著錯）
    const month = String(dateKey).slice(0, 7);
    const userId = localStorage.getItem("sessionUserId");

    try {
        // 2026-04-27 合併：直接從 'month' 月曆快取取（loadMonthDetailData 也會走這個快取）
        const cachedDetails = cacheManager.get('month', month);
        if (cachedDetails) {
            if (dailyRecordsLoading) dailyRecordsLoading.style.display = 'none';
            return renderRecords(cachedDetails);
        }

        const details = await loadMonthDetailData(month);
        if (dailyRecordsLoading) dailyRecordsLoading.style.display = 'none';
        renderRecords(details);
    } catch (err) {
        if (dailyRecordsLoading) dailyRecordsLoading.style.display = 'none';
        console.error('API call failed:', err);
        showNotification(t("ERROR_FETCH_RECORDS"), "error");
    }

    /**
     * 渲染指定月份的出席記錄，過濾出所選日期的紀錄，並在畫面上顯示。
     * 每個打卡記錄獨立渲染成一張卡片，上班與下班使用不同顏色。
     * 系統判斷與當日工作時數顯示在卡片列表外部。
     * @param {Array} records - 出席記錄陣列，每個元素包含 date, record, reason, hours 等資訊。
     */
    function renderRecords(records) {
        // 從該月份的所有紀錄中，過濾出所選日期的紀錄
        const dailyRecords = records.filter(record => {
            return record.date === dateKey;
        });

        debugLog('Filtered dailyRecords for', dateKey, ':', dailyRecords);

        // 清空現有列表
        dailyRecordsList.replaceChildren();

        // 移除舊的 externalInfo（假設 className 為 'daily-summary' 以便識別）
        const existingSummaries = dailyRecordsList.parentNode.querySelectorAll('.daily-summary');
        existingSummaries.forEach(summary => summary.remove());

        if (dailyRecords.length > 0) {
            dailyRecordsEmpty.style.display = 'none';

            // 假設 dailyRecords 通常只有一個（單一日期），但以 forEach 處理可能多個
            dailyRecords.forEach(dailyRecord => {
                debugLog('Processing dailyRecord:', dailyRecord);
                // 安全檢查：確保 record 存在且為數組
                if (!dailyRecord.record || !Array.isArray(dailyRecord.record)) {
                    console.warn('記錄數據結構異常:', dailyRecord);
                    return;
                }

                // 為每個打卡記錄創建獨立卡片
                dailyRecord.record.forEach(r => {
                    const li = document.createElement('li');
                    li.className = 'p-3 rounded-lg';

                    // 🌟 檢查是否為請假/休假記錄
                    // A5：後端把標記放在 adjustmentType（舊資料在 note），兩個都認
                    if (_isLeaveRecord(r)) {
                        // 請假/休假特殊處理：不顯示時間，顯示假別與審核狀態
                        // '請假'/'休假' 已是語系檔 key，t() 會翻成使用者語言
                        const leaveType = t(r.type || "請假");
                        // A14：假別（病假／年假…）後端存中文，顯示時翻成使用者語言
                        const kindRaw = (r.location && r.location !== r.type) ? r.location : '';
                        const kindText = kindRaw
                            ? ((typeof leaveKindLabel === 'function') ? leaveKindLabel(kindRaw) : kindRaw)
                            : '';
                        const statusKey = r.audit === 'v' ? 'STATUS_APPROVED'
                            : (r.audit === 'x' ? 'STATUS_REJECTED' : 'STATUS_PENDING');
                        const statusCls = r.audit === 'v' ? 'text-green-700 dark:text-green-300'
                            : (r.audit === 'x' ? 'text-red-700 dark:text-red-300' : 'text-amber-700 dark:text-amber-300');
                        const userNote = (r.note && r.note !== '系統請假記錄') ? r.note : '';

                        li.classList.add('bg-orange-50', 'dark:bg-orange-900/40'); // 請假/休假顏色（橙色系）
                        // D20：有附證明照片的假單加一個小標記（後端紀錄帶 hasProof 才會出現）
                        const proofBadge = r.hasProof
                            ? `<span class="ml-1 px-2 py-0.5 text-xs font-medium rounded-full bg-sky-100 dark:bg-sky-900/60 text-sky-800 dark:text-sky-100">📎 ${escapeHtml(tOr('BADGE_PROOF_ATTACHED', '已附證明'))}</span>`
                            : '';
                        // ✅ XSS防護：使用者輸入先 escapeHtml，再過 DOMPurify
                        // D5：次要文字在有色底上對比不足（深色 1.9～2.9），改 gray-600 / gray-200
                        const leaveHtml = `
                        <p class="font-medium text-gray-800 dark:text-white">${escapeHtml(leaveType)}${kindText ? '・' + escapeHtml(kindText) : ''}
                            <span class="ml-1 font-bold ${statusCls}">${escapeHtml(t(statusKey))}</span>${proofBadge}</p>
                        <p class="text-sm text-gray-600 dark:text-gray-200">${escapeHtml(t('LEAVE_REQUEST_RECORD'))}</p>
                        ${userNote ? `<p class="text-sm text-gray-600 dark:text-gray-200 break-words"><span data-i18n="RECORD_NOTE_PREFIX">備註：</span>${escapeHtml(userNote)}</p>` : ''}
                    `;
                        li.innerHTML = DOMPurify.sanitize(leaveHtml);
                    } else {
                        // 普通打卡記錄：顯示時間、位置等
                        // 根據 type 設定不同顏色
                        // D5：深色底原本是 blue-700 / green-700，上面的灰字對比只有 1.9～2.9；
                        // 改成和請假列同一套「900/40」深底
                        if (r.type === '上班') {
                            li.classList.add('bg-blue-50', 'dark:bg-blue-900/40'); // 上班顏色（藍色系）
                        } else if (r.type === '下班') {
                            li.classList.add('bg-green-50', 'dark:bg-green-900/40'); // 下班顏色（綠色系）
                        } else {
                            li.classList.add('bg-gray-50', 'dark:bg-gray-700'); // 其他類型（灰色系）
                        }

                        // 根據 r.type 的值來選擇正確的翻譯鍵值
                        const typeKey = r.type === '上班' ? 'PUNCH_IN' : 'PUNCH_OUT';

                        // 系統虛擬卡是 dailyVirtualPunch 寫入的特殊 locationName 標記，
                        // 對使用者顯示時需翻譯（i18n 鍵 LOCATION_VIRTUAL_PUNCH）
                        const locationDisplay = r.location === '系統虛擬卡'
                            ? (typeof t === 'function' ? t('LOCATION_VIRTUAL_PUNCH') : r.location)
                            : r.location;

                        // 2026-05-15：來源類型 badge（員工端也顯示，方便員工識別 admin 代補等）
                        const sourceBadge = (typeof recordSourceBadgeHtml === 'function')
                            ? recordSourceBadgeHtml(r) : '';

                        // 產生單一打卡記錄的 HTML
                        // ✅ XSS防護：使用 DOMPurify 淨化 HTML
                        // D3：補卡的審核狀態要看得出來；被退回的不是有效紀錄 → 淡色＋刪除線
                        const isRejected = r.audit === 'x';
                        const auditBadge = r.audit === '?'
                            ? `<span class="px-2 py-0.5 ml-2 text-xs font-bold rounded-full bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-100">${escapeHtml(t('STATUS_PENDING'))}</span>`
                            : (isRejected
                                ? `<span class="px-2 py-0.5 ml-2 text-xs font-bold rounded-full bg-red-100 dark:bg-red-900/60 text-red-800 dark:text-red-100">${escapeHtml(t('STATUS_REJECTED'))}</span>`
                                : '');
                        const strike = isRejected ? ' line-through' : '';
                        if (isRejected) {
                            // 整列換成中性灰底，不再像一筆有效的上班／下班
                            li.classList.remove('bg-blue-50', 'dark:bg-blue-900/40', 'bg-green-50', 'dark:bg-green-900/40');
                            li.classList.add('daily-record-rejected', 'bg-gray-100', 'dark:bg-gray-700');
                        }
                        const punchHtml = `
                        <p class="font-medium text-gray-800 dark:text-white"><span class="${isRejected ? 'line-through text-gray-600 dark:text-gray-300' : ''}">${escapeHtml(r.time)} - ${escapeHtml(t(typeKey))}</span>${sourceBadge}${auditBadge}</p>
                        <p class="text-sm text-gray-600 dark:text-gray-200${strike}">${escapeHtml(locationDisplay)}</p>
                        <p class="text-sm text-gray-600 dark:text-gray-200${strike}"><span data-i18n="RECORD_NOTE_PREFIX">備註：</span>${escapeHtml(r.note)}</p>
                    `;
                        li.innerHTML = DOMPurify.sanitize(punchHtml);
                    }

                    dailyRecordsList.appendChild(li);
                    renderTranslations(li);  // 渲染翻譯
                });

                // 在卡片列表外部顯示系統判斷與時數
                const externalInfo = document.createElement('div');
                externalInfo.className = 'daily-summary mt-4 p-3 bg-gray-100 dark:bg-gray-700 rounded-lg'; // D5：gray-600 底配灰字只有 2.9

                let hoursHtml = '';
                if (dailyRecord.hours > 0) {
                    // U-L5：單位走 i18n（admin.js 同處已用 UNIT_HOURS）
                    const hoursUnit = (typeof t === 'function' && t('UNIT_HOURS')) || '小時';
                    hoursHtml = `
                    <p class="text-sm text-gray-600 dark:text-gray-200">
                        <span data-i18n="RECORD_HOURS_PREFIX">當日工作時數：</span>
                        ${dailyRecord.hours} ${hoursUnit}
                    </p>
                `;
                }

                // ✅ XSS防護：使用 DOMPurify 淨化 HTML
                const externalInfoHtml = `
                <p class="text-sm text-gray-600 dark:text-gray-200">
                    <span data-i18n="RECORD_REASON_PREFIX">系統判斷：</span>
                    ${t(dailyRecord.reason)}
                </p>
                ${hoursHtml}
            `;
                externalInfo.innerHTML = DOMPurify.sanitize(externalInfoHtml);

                // append 到 dailyRecordsList 後面
                dailyRecordsList.parentNode.appendChild(externalInfo);
                renderTranslations(externalInfo);  // 渲染翻譯
            });
        } else {
            dailyRecordsEmpty.style.display = 'block';
        }

        // 2026-05-14：員工月曆點某天 → 詳情卡末尾加「+ 補打卡」按鈕
        // 允許員工針對非異常日（譬如雙班、午休下班、特殊加班）主動補卡
        // class 'adjust-btn' 跟既有 make-up.js handler 相容（事件委派接管）
        const dayPunches = dailyRecords.reduce(
            (all, d) => all.concat(Array.isArray(d.record) ? d.record : []), []);
        _appendMakeupButtonToDailyCard(dailyRecordsList.parentNode, dateKey, dayPunches);

        dailyRecordsCard.style.display = 'block';
    }
}

/**
 * 2026-05-15：依 record 屬性產生「來源類型 badge」HTML
 *
 * 五種來源（依優先順序判斷）：
 *   1. adjustmentType === '系統虛擬卡' → 紫色「虛擬卡」
 *   2. adjustmentType === '系統請假記錄' → 橘色「請假」
 *   3. adjustmentType === '補打卡' + createdByAdmin 不為空 → 琥珀色「Admin 代補」
 *      （fallback：note 開頭含 '[Admin '）
 *   4. adjustmentType === '補打卡' → 靛色「員工補卡」
 *   5. 其他（adjustmentType === ''） → 灰色「正常打卡」
 *
 * @param {object} r record 物件（含 adjustmentType / createdByAdmin / note）
 * @returns {string} <span class="..."> 之 HTML 片段
 */
function recordSourceBadgeHtml(r) {
    // ⚠️ t(k) 找不到翻譯會回傳 k 本身（truthy），要明確比對才算沒翻到
    const tt = (k, fb) => {
        if (typeof t !== 'function') return fb;
        const v = t(k);
        return (v && v !== k) ? v : fb;
    };
    const adjType = r?.adjustmentType || '';
    const createdByAdmin = r?.createdByAdmin || '';
    const note = r?.note || '';
    // fallback：note 開頭含 '[Admin ' 或 '[由 admin '（舊版 suffix tag 也接住）
    const isAdminMakeup = !!createdByAdmin || /^\[Admin\s/.test(note) || /\[由 admin/.test(note);

    let label, classes;
    if (adjType === '系統虛擬卡') {
        label = tt('BADGE_SOURCE_VIRTUAL', '虛擬卡');
        classes = 'bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-200';
    } else if (adjType === '系統請假記錄') {
        label = tt('BADGE_SOURCE_LEAVE', '請假');
        classes = 'bg-orange-100 dark:bg-orange-900/40 text-orange-700 dark:text-orange-200';
    } else if (adjType === '補打卡' && isAdminMakeup) {
        label = tt('BADGE_SOURCE_ADMIN_MAKEUP', 'Admin 代補');
        classes = 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-200';
    } else if (adjType === '補打卡') {
        label = tt('BADGE_SOURCE_EMPLOYEE_MAKEUP', '員工補卡');
        classes = 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-200';
    } else {
        label = tt('BADGE_SOURCE_NORMAL', '正常打卡');
        classes = 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200';
    }
    return `<span class="px-2 py-0.5 ml-2 text-xs font-medium rounded-full ${classes}">${label}</span>`;
}

if (typeof window !== 'undefined') {
    window.recordSourceBadgeHtml = recordSourceBadgeHtml;
}

/** 這筆紀錄是不是請假／休假單（後端標在 adjustmentType，舊資料標在 note） */
function _isLeaveRecord(r) {
    return !!r && (r.adjustmentType === '系統請假記錄' || r.note === '系統請假記錄');
}

/**
 * 在「某日詳情卡」末尾附加操作按鈕：「+ 補打卡」與「請假」
 *
 * 顯示規則：
 *   - 未來日期：只給「請假」（A11，預先請假；補打卡不能補未來）
 *   - 該日已有待審或已核准的假單：不給「請假」（A2，避免重複送；後端另外也會擋）
 *   - 該日假單已核准：也不給「補打卡」（已核准請假日不計工時）
 *   - A16：請假與休假合成一顆「請假」，假別在表單裡選
 *
 * @param {HTMLElement} container 詳情卡父節點（按鈕會 append 進去）
 * @param {string} dateKey 'YYYY-MM-DD'
 * @param {Array<object>} [dayRecords] 該日的打卡／假單紀錄（沒給就當作沒有假單）
 */
function _appendMakeupButtonToDailyCard(container, dateKey, dayRecords) {
    if (!container || !dateKey) return;
    // 移除舊按鈕群組（避免重複）
    const old = container.querySelector('.calendar-action-group');
    if (old) old.remove();

    const isFuture = (typeof isFutureDateKey === 'function') ? isFutureDateKey(dateKey) : false;
    const leaveRecs = (Array.isArray(dayRecords) ? dayRecords : []).filter(_isLeaveRecord);
    const hasApprovedLeave = leaveRecs.some((r) => r.audit === 'v');
    const hasActiveLeave = hasApprovedLeave || leaveRecs.some((r) => r.audit === '?');
    const showMakeup = !isFuture && !hasApprovedLeave;
    const showLeave = !hasActiveLeave;
    if (!showMakeup && !showLeave) return;

    // 按鈕都帶 class 'from-calendar'；make-up.js 以事件委派接手，表單開在獨立彈窗
    // D2：reason 依該日實際缺的卡決定（和異常清單一致），補卡表單的預設模式跟著走。
    // 以前寫死 STATUS_BOTH_MISSING → 一律預設補全日，只缺下班照送會多一筆上班補卡。
    // 被退回的補卡與假單不算有效的卡；上下班都有（雙班再補）或都沒有 → 維持全日。
    const validPunches = (Array.isArray(dayRecords) ? dayRecords : [])
        .filter((r) => r && !_isLeaveRecord(r) && r.audit !== 'x');
    const hasIn = validPunches.some((r) => r.type === '上班');
    const hasOut = validPunches.some((r) => r.type === '下班');
    const makeupReason = (hasIn && !hasOut) ? 'STATUS_PUNCH_OUT_MISSING'
        : ((!hasIn && hasOut) ? 'STATUS_PUNCH_IN_MISSING' : 'STATUS_BOTH_MISSING');
    const group = document.createElement('div');
    group.className = `calendar-action-group grid ${showMakeup && showLeave ? 'grid-cols-2' : 'grid-cols-1'} gap-2 mt-3`;

    const mkBtn = (cls, color, i18nKey, fallback) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className =
            `${cls} from-calendar px-2 py-2 text-sm font-medium rounded-lg border transition ` +
            color;
        b.dataset.date = dateKey;
        b.dataset.reason = makeupReason;
        b.setAttribute('data-i18n', i18nKey);
        b.textContent = fallback;
        return b;
    };

    if (showMakeup) {
        group.appendChild(mkBtn(
            'makeup-from-calendar-btn adjust-btn',
            'text-indigo-700 dark:text-indigo-200 bg-indigo-50 dark:bg-indigo-900/30 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 border-indigo-300 dark:border-indigo-700',
            'BTN_MAKEUP_FROM_CALENDAR', '+ 補打卡'));
    }
    if (showLeave) {
        group.appendChild(mkBtn(
            'leave-btn',
            'text-orange-700 dark:text-orange-200 bg-orange-50 dark:bg-orange-900/30 hover:bg-orange-100 dark:hover:bg-orange-900/50 border-orange-300 dark:border-orange-700',
            'BTN_LEAVE', '請假'));
    }

    container.appendChild(group);
    if (typeof renderTranslations === 'function') renderTranslations(group);
}

// 暴露給 admin.js 共用
if (typeof window !== 'undefined') {
    window._appendMakeupButtonToDailyCard = _appendMakeupButtonToDailyCard;
    window.renderCalendarLegend = renderCalendarLegend;
}

// #endregion
// ===================================

// ===================================
// #region Modal 焦點管理（U-M12）
// ===================================

/**
 * 幫動態產生的 modal 補上鍵盤與讀屏該有的行為
 *
 * 專案裡的 modal 都是 `document.createElement + innerHTML + appendChild`，
 * 一律缺三件事：開啟時焦點沒進去（讀屏還停在背景頁）、Esc 沒反應、
 * 關閉後焦點掉回 <body>（鍵盤使用者要從頭 Tab 一次）。這裡一次補齊：
 *
 *   1. role="dialog" aria-modal="true"
 *   2. 開啟時 focus 第一個可操作元素（優先 opts.initialFocus）
 *   3. Esc 關閉
 *   4. Tab / Shift+Tab 在 modal 內循環（focus trap）
 *   5. 關閉時把焦點還給開啟前那顆按鈕
 *
 * @param {HTMLElement} modal      已經 append 到 document 的 modal 根節點
 * @param {Function} close         關閉函式（呼叫端自己的 remove/hide）
 * @param {object} [opts]
 * @param {string} [opts.initialFocus] 想先聚焦的元素 selector
 * @param {string} [opts.labelledBy]   標題元素 id（供 aria-labelledby）
 * @returns {Function} 包好的 close：會先解除監聽並還原焦點
 */
const _modalA11yStack = []; // 目前開著的 modal（最後一個是最上層）
function attachModalA11y(modal, close, opts = {}) {
    if (!modal) return close;
    const previouslyFocused = (typeof document !== 'undefined')
        ? document.activeElement : null;

    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    if (opts.labelledBy) modal.setAttribute('aria-labelledby', opts.labelledBy);

    const FOCUSABLE = [
        'a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
        'select:not([disabled])', 'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
    ].join(',');
    const focusables = () => Array.from(modal.querySelectorAll(FOCUSABLE))
        .filter((el) => el.offsetParent !== null || el === document.activeElement);

    // D15：Esc 原本只綁在 modal 上，焦點不在裡面（背景分頁、點了遮罩、focus 失敗）就收不到，
    // 「修改補卡申請」因此關不掉。改成 document 也聽；只有最上層的 modal 回應，
    // 而且確認框（#confirm-dialog）開著時讓給它處理。
    const onDocKeydown = (e) => {
        if (e.key !== 'Escape' && e.key !== 'Esc') return;
        if (e.defaultPrevented) return;
        if (_modalA11yStack[_modalA11yStack.length - 1] !== modal) return;
        const confirmDlg = document.getElementById('confirm-dialog');
        if (confirmDlg && confirmDlg.style.display === 'flex') return;
        e.preventDefault();
        wrappedClose();
    };

    const onKeydown = (e) => {
        if (e.key === 'Escape' || e.key === 'Esc') {
            if (e.defaultPrevented) return; // 呼叫端自己先處理過了
            e.preventDefault();
            wrappedClose();
            return;
        }
        if (e.key !== 'Tab') return;
        const list = focusables();
        if (list.length === 0) return;
        const first = list[0];
        const last = list[list.length - 1];
        if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    };

    function wrappedClose() {
        modal.removeEventListener('keydown', onKeydown);
        document.removeEventListener('keydown', onDocKeydown);
        const stackIdx = _modalA11yStack.indexOf(modal);
        if (stackIdx >= 0) _modalA11yStack.splice(stackIdx, 1);
        try { close(); } catch (err) { console.error('modal close 失敗:', err); }
        // 關閉後把焦點還給開啟它的按鈕，鍵盤使用者不用從頭 Tab
        if (previouslyFocused && typeof previouslyFocused.focus === 'function'
            && document.contains(previouslyFocused)) {
            previouslyFocused.focus();
        }
    }

    modal.addEventListener('keydown', onKeydown);
    document.addEventListener('keydown', onDocKeydown);
    _modalA11yStack.push(modal);

    // 開啟時把焦點移進 modal
    const target = (opts.initialFocus && modal.querySelector(opts.initialFocus))
        || focusables()[0]
        || modal;
    if (target === modal && !modal.hasAttribute('tabindex')) modal.setAttribute('tabindex', '-1');
    // 等 layout 完成再 focus（剛 append 的節點在部分瀏覽器 focus 會失敗）
    const raf = (typeof requestAnimationFrame === 'function')
        ? requestAnimationFrame : ((fn) => setTimeout(fn, 0));
    raf(() => {
        try { target.focus(); } catch (_) { /* ignore */ }
    });

    return wrappedClose;
}

if (typeof window !== 'undefined') {
    window.attachModalA11y = attachModalA11y;
    window.renderCalendarLoadError = renderCalendarLoadError;
}

// #endregion
// ===================================

// UI切換邏輯
const TAB_IDS = ['dashboard-view', 'monthly-view', 'my-requests-view', 'location-view', 'Form-view', 'admin-view'];

/**
 * 切換分頁（U-L10：支援瀏覽器/手機返回鍵）
 *
 * 舊版純粹切 display，沒有任何 history 紀錄 —— 手機使用者在「月曆」按返回鍵
 * 會直接離開 App（LINE 內建瀏覽器則退回聊天室），而不是回到上一個分頁。
 *
 * 用 hash（#monthly-view）而非 query string：OAuth 回跳與 ?makeup= 深層連結都靠
 * query string，動它會踩到登入流程。
 *
 * @param {string} tabId
 * @param {{fromHistory?: boolean, replace?: boolean}} [opts]
 *        fromHistory=true 代表是 popstate 觸發的，不可再 push（否則返回鍵會卡住）
 */
const switchTab = (tabId, opts = {}) => {
    if (!TAB_IDS.includes(tabId)) return;
    const tabs = TAB_IDS;
    const btns = ['tab-dashboard-btn', 'tab-monthly-btn', 'tab-my-requests-btn', 'tab-location-btn', 'tab-Form-btn', 'tab-admin-btn'];

    // 1. 移除舊的 active 類別和 CSS 屬性
    //    加 null 檢查：tab-my-requests-btn 等按鈕在某些權限下不會渲染，
    //    舊版會在此丟 TypeError 而讓整個切換中斷。
    tabs.forEach(id => {
        const tabElement = document.getElementById(id);
        if (!tabElement) return;
        tabElement.style.display = 'none'; // 隱藏內容
        tabElement.classList.remove('active'); // 移除 active 類別
    });

    // 2. 移除按鈕的選中狀態
    btns.forEach(id => {
        const btnElement = document.getElementById(id);
        if (!btnElement) return;
        btnElement.classList.replace('bg-indigo-600', 'bg-gray-200');
        btnElement.classList.replace('text-white', 'text-gray-600');
        btnElement.setAttribute('aria-selected', 'false'); // D15
    });

    // 3. 顯示新頁籤並新增 active 類別
    const newTabElement = document.getElementById(tabId);
    if (!newTabElement) return;
    newTabElement.style.display = 'block'; // 顯示內容
    newTabElement.classList.add('active'); // 新增 active 類別

    // 4. 設定新頁籤按鈕的選中狀態
    const newBtnElement = document.getElementById(`tab-${tabId.replace('-view', '-btn')}`);
    if (newBtnElement) {
        newBtnElement.classList.replace('bg-gray-200', 'bg-indigo-600');
        newBtnElement.classList.replace('text-gray-600', 'text-white');
        newBtnElement.setAttribute('aria-selected', 'true'); // D15
    }

    // 4b. 寫入瀏覽器歷史，讓返回鍵回到上一個分頁而不是離開 App
    _recordTabInHistory(tabId, opts);

    // 5. 根據頁籤 ID 執行特定動作
    if (tabId === 'monthly-view') {
        renderCalendar(currentMonthDate);
    } else if (tabId === 'location-view' || tabId === 'dashboard-view') {
        // 🚀 P2-1 優化：改用 ensureMapInitialized() 實現延遲加載
        // 只在用戶點擊 location-view 時才初始化地圖，而不是立即初始化
        if (typeof ensureMapInitialized === 'function') {
            ensureMapInitialized();
        } else {
            // 降級方案：如果 ensureMapInitialized 未定義，直接初始化
            initLocationMap();
        }
        // 切到 dashboard 時刷新今日打卡紀錄
        if (tabId === 'dashboard-view' && typeof renderTodayPunches === 'function') {
            renderTodayPunches().catch(console.warn);
        }
    } else if (tabId === 'admin-view') {
        fetchAndRenderReviewRequests();
    } else if (tabId === 'my-requests-view') {
        // 2026-05-15：切到「我的補卡申請」tab → 觸發載入
        if (typeof loadMyRequests === 'function') {
            loadMyRequests({ force: false });
        }
    }
};

/**
 * 把目前分頁寫進 history（U-L10 的內部細節）
 *
 * 規則：
 *  - popstate 觸發的切換不再 push，否則按返回鍵會在兩頁之間彈跳而永遠出不去
 *  - 切到同一個分頁不重複 push，避免要按好幾次返回才動
 *  - 第一次（頁面剛載入）用 replaceState，不製造多餘的一筆歷史
 */
function _recordTabInHistory(tabId, opts = {}) {
    if (opts.fromHistory) return;
    try {
        const current = (history.state && history.state.tab) || null;
        if (current === tabId) return;
        const url = `${location.pathname}${location.search}#${tabId}`;
        if (opts.replace || current === null) {
            history.replaceState({ tab: tabId }, '', url);
        } else {
            history.pushState({ tab: tabId }, '', url);
        }
    } catch (_) { /* 某些 webview 會擋 history API，切換照常運作即可 */ }
}

// 返回/前進鍵：切回對應分頁。沒有 state 就看 hash，都沒有就回儀表板。
window.addEventListener('popstate', (e) => {
    // A29：還在登入頁（沒有 session）時不切分頁，否則會對後端發
    // getLocations／getCalendarSummary 而在 console 報錯
    try { if (!localStorage.getItem('sessionToken')) return; } catch (_) { return; }
    const fromState = e.state && e.state.tab;
    const fromHash = (location.hash || '').replace('#', '');
    const target = TAB_IDS.includes(fromState) ? fromState
        : (TAB_IDS.includes(fromHash) ? fromHash : 'dashboard-view');
    switchTab(target, { fromHistory: true });
});

function generalButtonState(button, state, loadingText = '處理中...') {
    if (!button) return;
    const loadingClasses = 'opacity-50 cursor-not-allowed';

    if (state === 'processing') {
        // --- 進入處理中狀態 ---

        // 1. 儲存原始文本 (用於恢復)
        // Y5：存整組子節點（圖示＋文字 span）。只存文字的話，恢復時圖示會被洗掉。
        // 已經在處理中就不再存，否則會把「處理中...」當成原本的內容
        if (!button._originalNodes) button._originalNodes = Array.from(button.childNodes);

        // 2. 儲存原始類別 (用於恢復樣式)
        // 這是為了在恢復時移除我們為了禁用而添加的類別
        button.dataset.loadingClasses = 'opacity-50 cursor-not-allowed';

        // 3. 禁用並設置處理中文字
        button.disabled = true;
        button.textContent = loadingText; // 使用傳入的 loadingText

        // 4. 添加視覺反饋 (禁用時的樣式)
        button.classList.add(...loadingClasses.split(' '));

        // 可選：移除 hover 效果，防止滑鼠移動時顏色變化
        // 假設您的按鈕有 hover:opacity-100 之類的類別，這裡需要調整

    } else {
        // --- 恢復到原始狀態 ---

        // 1. 移除視覺反饋
        if (button.dataset.loadingClasses) {
            button.classList.remove(...button.dataset.loadingClasses.split(' '));
        }

        // 2. 恢復禁用狀態
        button.disabled = false;

        // 3. 恢復原始文本
        if (button._originalNodes) {
            button.replaceChildren(...button._originalNodes);
            delete button._originalNodes; // 清除儲存，讓它在下一次點擊時再次儲存
        }
    }
}

// ===================================
// 今日打卡紀錄即時回饋（P2 防重複打卡 + UI 反饋）
// ===================================

/**
 * 樂觀更新：立即在「今日打卡紀錄」區塊追加一筆
 * @param {string} type   '上班' / '下班'
 * @param {Date} when     打卡時間（預設 now）
 */
function appendTodayPunch(type, when = new Date()) {
    const list = document.getElementById('today-punches-list');
    const empty = document.getElementById('today-punches-empty');
    if (!list) return;
    const hh = String(when.getHours()).padStart(2, '0');
    const mm = String(when.getMinutes()).padStart(2, '0');
    const li = document.createElement('li');
    li.className = 'flex items-center justify-between p-2 rounded bg-white dark:bg-gray-800';
    // Y3：記下類型與時間，doPunch 用它判斷「今天是不是已經打過同一種卡」
    li.dataset.punchType = type;
    li.dataset.punchTime = `${hh}:${mm}`;
    const typeColor = type === '上班' ? 'text-blue-600 dark:text-blue-400' : 'text-orange-700 dark:text-orange-400';
    li.innerHTML = `
        <span class="${typeColor} font-semibold">
            <i class="fas fa-${type === '上班' ? 'sign-in-alt' : 'sign-out-alt'} mr-1"></i>
            ${t(type)}
        </span>
        <span class="text-gray-700 dark:text-gray-200 font-mono">${hh}:${mm}</span>
    `;
    list.appendChild(li);
    if (empty) empty.style.display = 'none';
}

/**
 * 從 API（或 cache）讀今日的打卡 record，重 render 整個列表
 */
async function renderTodayPunches() {
    const list = document.getElementById('today-punches-list');
    const empty = document.getElementById('today-punches-empty');
    if (!list) return;

    const today = new Date();
    const monthKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    const dateKey = `${monthKey}-${String(today.getDate()).padStart(2, '0')}`;

    // Y2：載入中不可顯示「尚未打卡」（明明打過卻看到尚未打卡，會再打一次）
    list.replaceChildren();
    if (empty) empty.style.display = 'none';
    const loading = document.createElement('li');
    loading.className = 'text-xs text-gray-600 dark:text-gray-300';
    loading.setAttribute('data-i18n', 'RECORDS_LOADING');
    loading.textContent = t('RECORDS_LOADING');
    list.appendChild(loading);

    try {
        const days = await loadMonthDetailData(monthKey);
        list.replaceChildren();
        // loadMonthDetailData 失敗也回 []；成功一定會寫進 month 快取，用它分辨「失敗」和「真的沒打」
        if (!cacheManager.get('month', monthKey)) {
            renderCalendarLoadError(list, renderTodayPunches);
            return;
        }
        const todayRec = (days || []).find(d => d.date === dateKey);
        const records = (todayRec && todayRec.record) || [];
        // 排序按時間
        const sorted = records
            .filter(r => r && r.time)
            .sort((a, b) => String(a.time).localeCompare(String(b.time)));
        if (sorted.length === 0) {
            if (empty) empty.style.display = 'block';
            return;
        }
        sorted.forEach(r => {
            const m = String(r.time).match(/^(\d{1,2}):(\d{2})/);
            const hhmm = m ? `${m[1].padStart(2, '0')}:${m[2]}` : r.time;
            const li = document.createElement('li');
            li.className = 'flex items-center justify-between p-2 rounded bg-white dark:bg-gray-800';
            const isIn = r.type === '上班';
            // Y3：被退回的不算「已打過」
            if (r.audit !== 'x') { li.dataset.punchType = r.type || ''; li.dataset.punchTime = hhmm; }
            const typeColor = isIn ? 'text-blue-600 dark:text-blue-400' : 'text-orange-700 dark:text-orange-400';
            const audit = r.audit === '?' ? ` <span class="text-xs text-yellow-700 dark:text-yellow-300">(${t('STATUS_PENDING')})</span>`
                : (r.audit === 'x' ? ` <span class="text-xs text-red-600">(${t('STATUS_REJECTED')})</span>` : '');
            li.innerHTML = `
                <span class="${typeColor} font-semibold">
                    <i class="fas fa-${isIn ? 'sign-in-alt' : 'sign-out-alt'} mr-1"></i>
                    ${r.type ? t(r.type) : '?'}${audit}
                </span>
                <span class="text-gray-700 dark:text-gray-200 font-mono">${hhmm}</span>
            `;
            list.appendChild(li);
        });
    } catch (err) {
        console.warn('renderTodayPunches 失敗：', err);
        renderCalendarLoadError(list, renderTodayPunches);
    }
}

if (typeof window !== 'undefined') {
    window.appendTodayPunch = appendTodayPunch;
    window.renderTodayPunches = renderTodayPunches;
}