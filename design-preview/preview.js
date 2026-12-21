/**
 * 設計預覽：全部是假資料，不連後端。規格見 docs/design-direction.md。
 * 畫面由網址參數決定，方便逐一截圖：
 *   ?screen=employee|supervisor|admin
 *   &state=normal|late|missing|loading|error
 *   &theme=light|dark
 * 不帶 screen 會列出全部畫面的連結。
 *
 * 下面用 innerHTML 組畫面：內容全是這個檔裡寫死的字串，網址參數只拿來查表，不會拼進 HTML。
 */
(() => {
    'use strict';

    const SCREENS = { employee: '員工打卡首頁', supervisor: '現場主管今日出勤', admin: '管理員出勤列表' };
    const STATES = { normal: '正常', late: '遲到', missing: '未打卡', loading: '載入中', error: '網路錯誤' };
    const THEMES = { light: '日間', dark: '夜間' };
    const SIZES = { employee: '375×812', supervisor: '375×812', admin: '1366×768' };

    const q = new URLSearchParams(location.search);
    const pick = (key, table, fallback) => (Object.hasOwn(table, q.get(key)) ? q.get(key) : fallback);
    const screen = pick('screen', SCREENS, null);
    const state = pick('state', STATES, 'normal');
    const theme = pick('theme', THEMES, 'light');
    document.documentElement.dataset.theme = theme;

    const TODAY = '12 月 22 日 週二';
    const SITE = '高雄巨蛋';
    const CALL = '08:30'; // 上班時間（系統目前沒有這個設定，見 design-direction.md 第 11 節）

    // ---------- 圖示 ----------
    const svg = (body) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
    const ico = {
        in: svg('<path d="M11 4h7a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-7"/><path d="M3 12h11m-4-4 4 4-4 4"/>'),
        out: svg('<path d="M13 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7"/><path d="M10 12h11m-4-4 4 4-4 4"/>'),
        pin: svg('<path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>'),
        menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>'),
        edit: svg('<path d="M4 20h4L19 9l-4-4L4 16v4z"/>'),
        leave: svg('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4m8-4v4M4 10h16"/>'),
        month: svg('<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9.5h16M9.5 4v16M14.5 4v16M4 14.5h16"/>'),
        refresh: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>'),
        phone: svg('<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2z"/>'),
        chat: svg('<path d="M4 5h16v11H9l-5 4V5z"/>'),
        nowifi: svg('<path d="M5.5 12a10 10 0 0 1 4-2.2M14 9.6a10 10 0 0 1 4.5 2.4M2 8.5A15 15 0 0 1 7 5.6M11 4.5a15 15 0 0 1 11 4M9 15.5a5 5 0 0 1 6 0"/><circle cx="12" cy="19" r="1"/><path d="M3 3l18 18"/>'),
        down: svg('<path d="M12 5v14m-5-5 5 5 5-5"/>'),
        sort: svg('<path d="M8 9l4-4 4 4M8 15l4 4 4-4"/>'),
        file: svg('<path d="M12 4v11m-4-4 4 4 4-4M5 19h14"/>'),
    };

    // 狀態標記：圓＝到、三角＝遲到、方＝沒到、菱形＝待審、虛線圓＝讀取中
    const MARKS = {
        ok: '<circle class="mark-shape" cx="12" cy="12" r="11"/><path class="mark-glyph" d="m7 12.5 3.5 3.5L17 9"/>',
        late: '<path class="mark-shape" d="M12 2.5 22.5 21h-21z"/><path class="mark-glyph" d="M12 9.5v5"/><circle class="mark-dot" cx="12" cy="17.8" r="1.3"/>',
        miss: '<rect class="mark-shape" x="1.5" y="1.5" width="21" height="21" rx="3"/><path class="mark-glyph" d="m7.5 7.5 9 9m0-9-9 9"/>',
        pending: '<path class="mark-shape" d="M12 1.5 22.5 12 12 22.5 1.5 12z"/><path class="mark-glyph" d="M12 7.5V12l2.5 2"/>',
        wait: '<circle class="mark-shape" cx="12" cy="12" r="10"/>',
    };
    const mark = (kind) => `<svg class="mark mark--${kind}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${MARKS[kind]}</svg>`;

    // ---------- 員工打卡首頁 ----------
    function employee() {
        const S = {
            normal: { kind: 'ok', label: '已上班', big: '08:02', sub: `上班時間 ${CALL}，準時`, inAt: '08:02', next: 'out' },
            late: { kind: 'late', label: '已上班，遲到 12 分鐘', big: '08:42', sub: `上班時間 ${CALL}`, inAt: '08:42', next: 'out' },
            missing: { kind: 'miss', label: '還沒打上班卡', bigText: '未打卡', sub: `上班時間 ${CALL}，已經過了 17 分鐘`, next: 'in' },
        }[state];

        let status;
        let primary;
        if (state === 'loading') {
            status = `
                <section class="status" aria-busy="true">
                    <p class="status-label"><span class="spin"></span>正在讀取今天的紀錄</p>
                    <p class="status-big num status-big--dim" aria-hidden="true">--:--</p>
                    <p class="status-sub">讀完才能打卡，請等一下。</p>
                </section>`;
            primary = `<button class="btn btn--primary btn--xl" disabled>請稍等</button>`;
        } else if (state === 'error') {
            status = `
                <section class="status status--error" role="alert">
                    <p class="status-label">${ico.nowifi}沒有網路</p>
                    <p class="status-big status-big--text">卡還沒送出</p>
                    <p class="status-sub">剛才的上班卡沒有打進去。走到訊號好的地方，再按一次。</p>
                </section>`;
            primary = `<button class="btn btn--primary btn--xl">${ico.refresh}再試一次</button>`;
        } else {
            const big = S.big
                ? `<p class="status-big num">${S.big}</p>`
                : `<p class="status-big status-big--text">${S.bigText}</p>`;
            status = `
                <section class="status status--${S.kind}" aria-live="polite">
                    <p class="status-label">${mark(S.kind)}${S.label}</p>
                    ${big}
                    <p class="status-sub">${S.sub}</p>
                </section>`;
            primary = S.next === 'in'
                ? `<button class="btn btn--primary btn--xl">${ico.in}上班打卡</button>`
                : `<button class="btn btn--primary btn--xl">${ico.out}下班打卡</button>`;
        }

        const inAt = S && S.inAt;
        const cell = (v) => (v ? `<dd class="num">${v}</dd>` : `<dd class="is-empty">${state === 'loading' ? '讀取中' : '尚未打卡'}</dd>`);
        const place = state === 'error'
            ? `<p class="place">${ico.pin}<span>定位正常<small>在「${SITE}」範圍內</small></span></p>`
            : state === 'loading'
                ? `<p class="place">${ico.pin}<span>正在定位</span></p>`
                : `<p class="place">${ico.pin}<span>在「${SITE}」範圍內<small>誤差約 12 公尺</small></span></p>`;

        return `
            <div class="phone">
                <header class="phone-head">
                    <div>
                        <h1 class="phone-title">陳小明</h1>
                        <p class="phone-sub">${TODAY}</p>
                    </div>
                    <button class="icon-btn" aria-label="開啟選單（語言、提醒、登出）">${ico.menu}</button>
                </header>
                <main class="phone-body">
                    ${status}
                    <dl class="today">
                        <div><dt>上班</dt>${cell(inAt)}</div>
                        <div><dt>下班</dt>${cell(null)}</div>
                    </dl>
                    ${place}
                </main>
                <footer class="actions">
                    ${primary}
                    <div class="actions-more">
                        <button class="btn btn--lg">${ico.edit}補卡</button>
                        <button class="btn btn--lg">${ico.leave}請假</button>
                        <button class="btn btn--lg">${ico.month}月曆</button>
                    </div>
                </footer>
            </div>`;
    }

    // ---------- 現場主管今日出勤 ----------
    // [姓名, 狀態, 到的時間, 遲到幾分鐘]
    const CREW = [
        ['林阿華', 'miss'],
        ['Trần Văn Minh', 'miss'],
        ['Budi Santoso', 'late', '08:42', 12],
        ['陳小明', 'ok', '08:02'],
        ['王建宏', 'ok', '08:05'],
        ['張雅婷', 'ok', '08:11'],
        ['李志豪', 'ok', '08:14'],
        ['黃美玲', 'ok', '08:15'],
        ['Nguyễn Thị Phương Thảo', 'ok', '08:19'],
        ['Siti Rahayu', 'ok', '08:21'],
        ['吳俊傑', 'ok', '08:24'],
        ['蔡佩珊', 'ok', '08:27'],
    ];
    function crewFor(st) {
        const onTime = ['08:20', '08:22', '08:26'];
        return CREW.map((c, i) => {
            if (st === 'normal' && c[1] !== 'ok') return [c[0], 'ok', onTime[i]];
            if (st === 'late' && c[1] === 'miss') return [c[0], 'ok', onTime[i]];
            return c;
        });
    }

    function supervisor() {
        const head = (updated) => `
            <header class="phone-head">
                <div>
                    <h1 class="phone-title">今日出勤</h1>
                    <p class="phone-sub">${TODAY}　${updated}</p>
                </div>
                <button class="icon-btn" aria-label="重新整理">${ico.refresh}</button>
            </header>`;
        const site = `
            <label class="sr" for="site">場地</label>
            <select id="site" class="field site"><option>${SITE}（12 人）</option><option>文輝舞台技術（公司）（4 人）</option></select>`;

        if (state === 'loading') {
            const sk = '<li class="sk-row"><span class="sk" style="width:45%"></span><span class="sk" style="width:70%"></span></li>';
            return `<div class="phone">${head('讀取中')}
                <main class="phone-body" aria-busy="true">${site}
                    <p class="loading-line"><span class="spin"></span>正在讀取今日出勤</p>
                    <ul aria-hidden="true">${sk.repeat(5)}</ul>
                </main></div>`;
        }
        if (state === 'error') {
            return `<div class="phone">${head('08:31 更新')}
                <main class="phone-body">${site}
                    <section class="notice" role="alert">
                        <h2 class="notice-title">${ico.nowifi}讀不到今日出勤</h2>
                        <p>沒有網路，或系統正在忙。</p>
                        <p>上一次成功更新是 08:31，那之後的打卡這裡還看不到。</p>
                        <button class="btn btn--primary btn--lg">${ico.refresh}再試一次</button>
                    </section>
                </main></div>`;
        }

        const crew = crewFor(state);
        const by = (k) => crew.filter((c) => c[1] === k);
        const miss = by('miss');
        const late = by('late');
        const ok = by('ok');

        const tally = (kind, n, word, pressed) => `
            <button class="tally-btn${n ? '' : ' tally-btn--zero'}" aria-pressed="${pressed}">
                <span class="tally-num num">${mark(kind)}${n}</span>
                <span class="tally-word">${word}</span>
            </button>`;
        const roll = [...miss, ...late, ...ok].map((c) => mark(c[1])).join('');

        const row = (c) => {
            const [name, kind, at, mins] = c;
            if (kind === 'miss') {
                return `<li class="crew-row crew-row--miss">
                    <p class="crew-name">${name}</p>
                    <p class="crew-note">上班時間 ${CALL}，還沒打卡</p>
                    <div class="crew-acts">
                        <button class="btn">${ico.chat}LINE</button>
                        <button class="btn">${ico.phone}電話</button>
                        <button class="btn">${ico.edit}補登</button>
                    </div>
                </li>`;
            }
            const note = kind === 'late' ? `<p class="crew-note">遲到 ${mins} 分鐘</p>` : '';
            return `<li class="crew-row${kind === 'late' ? ' crew-row--late' : ''}">
                <div class="crew-line"><p class="crew-name">${name}</p><p class="crew-time num">${at}</p></div>
                ${note}
            </li>`;
        };
        const group = (kind, word, list) => (list.length
            ? `<h2 class="group-head">${mark(kind)}${word} ${list.length} 人</h2><ul class="crew">${list.map(row).join('')}</ul>`
            : '');

        const allIn = !miss.length && !late.length;
        return `<div class="phone">${head('08:47 更新')}
            <main class="phone-body">${site}
                ${allIn ? `<p class="banner">${mark('ok')}12 人全部準時到齊</p>` : `
                <div class="tally" role="group" aria-label="依狀態篩選">
                    ${tally('miss', miss.length, '未到', false)}
                    ${tally('late', late.length, '遲到', false)}
                    ${tally('ok', ok.length, '已到', false)}
                </div>
                <p class="roll" aria-hidden="true">${roll}</p>`}
                ${group('miss', '未到', miss)}
                ${group('late', '遲到', late)}
                ${group('ok', '已到', ok)}
            </main></div>`;
    }

    // ---------- 管理員出勤列表 ----------
    // [狀態, 文字, 日期, 員工, 場地, 上班, 下班, 工時, 說明, 動作]
    const OFFICE = '公司';
    const OK_ROWS = [
        ['ok', '正常', '12/22', '陳小明', SITE, '08:02', '—', '—', '上班中', '詳情'],
        ['ok', '正常', '12/22', '王建宏', SITE, '08:05', '—', '—', '上班中', '詳情'],
        ['ok', '正常', '12/22', '張雅婷', SITE, '08:11', '—', '—', '上班中', '詳情'],
        ['ok', '正常', '12/22', '黃美玲', SITE, '08:15', '—', '—', '上班中', '詳情'],
        ['ok', '正常', '12/22', 'Nguyễn Thị Phương Thảo', SITE, '08:19', '—', '—', '上班中', '詳情'],
        ['ok', '正常', '12/22', 'Siti Rahayu', SITE, '08:21', '—', '—', '上班中', '詳情'],
        ['ok', '正常', '12/21', '陳小明', OFFICE, '08:25', '18:04', '8.6', '', '詳情'],
        ['ok', '正常', '12/21', '王建宏', OFFICE, '08:28', '18:10', '8.7', '', '詳情'],
        ['ok', '正常', '12/21', '張雅婷', OFFICE, '08:19', '17:58', '8.6', '', '詳情'],
        ['ok', '正常', '12/21', '黃美玲', OFFICE, '08:22', '18:01', '8.6', '', '詳情'],
    ];
    const LATE_ROWS = [
        ['late', '遲到', '12/22', 'Budi Santoso', SITE, '08:42', '—', '—', '遲到 12 分鐘', '詳情'],
        ['late', '遲到', '12/21', '李志豪', OFFICE, '08:55', '18:02', '8.1', '遲到 25 分鐘', '詳情'],
    ];
    const MISS_ROWS = [
        ['miss', '未打卡', '12/22', '林阿華', SITE, '—', '—', '—', '今天還沒有任何打卡', '代補卡'],
        ['miss', '未打卡', '12/22', 'Trần Văn Minh', SITE, '—', '—', '—', '今天還沒有任何打卡', '代補卡'],
        ['miss', '缺下班卡', '12/21', '吳俊傑', OFFICE, '08:24', '—', '—', '有上班卡，沒有下班卡', '代補卡'],
    ];
    const PENDING_ROWS = [
        ['pending', '待審補卡', '12/21', '蔡佩珊', OFFICE, '08:30', '18:00', '8.5', '補下班卡：手機沒電', '審核'],
    ];
    const FILL_ROWS = [
        ['ok', '正常', '12/22', '林阿華', SITE, '08:20', '—', '—', '上班中', '詳情'],
        ['ok', '正常', '12/22', 'Trần Văn Minh', SITE, '08:22', '—', '—', '上班中', '詳情'],
        ['ok', '正常', '12/22', 'Budi Santoso', SITE, '08:26', '—', '—', '上班中', '詳情'],
        ['ok', '正常', '12/21', '李志豪', OFFICE, '08:27', '18:02', '8.6', '', '詳情'],
        ['ok', '正常', '12/21', '吳俊傑', OFFICE, '08:24', '18:06', '8.7', '', '詳情'],
        ['ok', '正常', '12/21', '蔡佩珊', OFFICE, '08:30', '18:00', '8.5', '', '詳情'],
    ];

    function admin() {
        const rows = {
            normal: [...FILL_ROWS.slice(0, 3), ...OK_ROWS.slice(0, 6), ...FILL_ROWS.slice(3), ...OK_ROWS.slice(6)],
            late: [...LATE_ROWS, ...FILL_ROWS.slice(0, 2), ...OK_ROWS.slice(0, 6), ...FILL_ROWS.slice(4), ...OK_ROWS.slice(6)],
            missing: [...MISS_ROWS, ...LATE_ROWS, ...PENDING_ROWS, ...OK_ROWS],
        }[state] || [];
        const n = (k) => rows.filter((r) => r[0] === k).length;
        const ready = state !== 'loading' && state !== 'error';
        const count = (v) => (ready ? `<b>${v}</b>` : '<b>–</b>');
        const chip = (kind, word) => `<button class="chip${ready && !n(kind) ? ' chip--zero' : ''}" aria-pressed="false">${mark(kind)}${word} ${count(n(kind))}</button>`;

        const bar = `
            <div class="desk-bar">
                <h1 class="desk-title">出勤列表</h1>
                <div class="range">
                    <label class="sr" for="from">開始日期</label><input id="from" class="field" type="date" value="2026-12-21">
                    <span aria-hidden="true">到</span>
                    <label class="sr" for="to">結束日期</label><input id="to" class="field" type="date" value="2026-12-22">
                </div>
                <label class="sr" for="place">場地</label>
                <select id="place" class="field"><option>全部場地</option><option>${SITE}</option><option>${OFFICE}</option></select>
                <label class="sr" for="who">搜尋姓名</label>
                <input id="who" class="field" type="search" placeholder="搜尋姓名">
                <button class="icon-btn" aria-label="重新整理">${ico.refresh}</button>
                <button class="btn btn--primary btn--sm">${ico.file}匯出 Excel</button>
            </div>
            <div class="chips" role="group" aria-label="依狀態篩選">
                <button class="chip" aria-pressed="true">全部 ${count(rows.length)}</button>
                ${chip('miss', '未打卡')}${chip('late', '遲到')}${chip('pending', '待審')}${chip('ok', '正常')}
            </div>`;

        const th = (label, sort) => (sort
            ? `<th scope="col" aria-sort="${sort === 'desc' ? 'descending' : 'none'}"><button class="th-btn">${label}${sort === 'desc' ? ico.down : ico.sort}</button></th>`
            : `<th scope="col">${label}</th>`);
        const thead = `<thead><tr>
            ${th('狀態')}${th('日期', 'desc')}${th('員工', 'none')}${th('場地', 'none')}${th('上班', 'none')}${th('下班', 'none')}${th('工時', 'none')}${th('說明')}${th('動作')}
        </tr></thead>`;

        let body;
        let caption;
        if (state === 'loading') {
            caption = `<span class="cell-status"><span class="spin"></span>正在載入出勤紀錄</span>`;
            const tr = `<tr>${'<td><span class="sk"></span></td>'.repeat(9)}</tr>`;
            body = `<tbody aria-hidden="true">${tr.repeat(9)}</tbody>`;
        } else if (state === 'error') {
            return `<div class="desk">${bar}
                <div class="table-wrap">
                    <section class="notice" role="alert">
                        <h2 class="notice-title">${ico.nowifi}出勤紀錄載入失敗</h2>
                        <p>連不上伺服器。這不代表沒有紀錄，請不要當成「沒有異常」。</p>
                        <p>確認網路後再試一次。一直失敗的話，把這個代碼給工程人員：ERR_FIRESTORE_CALL_FAILED</p>
                        <button class="btn btn--primary btn--sm">${ico.refresh}再試一次</button>
                    </section>
                </div></div>`;
        } else {
            const todo = n('miss') + n('late') + n('pending');
            caption = todo
                ? `有 ${todo} 筆要處理，已經排在最上面。`
                : '這段期間沒有要處理的紀錄。';
            body = `<tbody>${rows.map((r) => `
                <tr class="is-${r[0]}">
                    <td><span class="cell-status">${mark(r[0])}${r[1]}</span></td>
                    <td>${r[2]}</td><td>${r[3]}</td><td>${r[4]}</td><td>${r[5]}</td><td>${r[6]}</td><td>${r[7]}</td>
                    <td class="wrap">${r[8]}</td>
                    <td><button class="btn btn--sm${r[9] === '詳情' ? '' : ' btn--primary'}" aria-label="${r[9]}：${r[3]} ${r[2]}">${r[9]}</button></td>
                </tr>`).join('')}</tbody>`;
        }

        return `<div class="desk">${bar}
            <div class="table-wrap">
                <table class="grid"${state === 'loading' ? ' aria-busy="true"' : ''}>
                    <caption>${caption}</caption>
                    ${thead}${body}
                </table>
            </div>
            <div class="desk-foot">
                <p>${ready ? `共 ${rows.length} 筆` : ''}</p>
                <div><button class="btn btn--sm" disabled>上一頁</button><button class="btn btn--sm" disabled>下一頁</button></div>
            </div></div>`;
    }

    // ---------- 預覽清單 ----------
    function index() {
        const link = (s, st, th) => `<a href="?screen=${s}&state=${st}&theme=${th}">${THEMES[th]}</a>`;
        const table = (s) => `
            <h2>${SCREENS[s]}（${SIZES[s]}）</h2>
            <table>
                <thead><tr><th scope="col">狀態</th><th scope="col">日間</th><th scope="col">夜間</th></tr></thead>
                <tbody>${Object.keys(STATES).map((st) => `
                    <tr><th scope="row">${STATES[st]}</th><td>${link(s, st, 'light')}</td><td>${link(s, st, 'dark')}</td></tr>`).join('')}
                </tbody>
            </table>`;
        return `<main class="index">
            <h1>設計預覽</h1>
            <p>這裡全部是假資料，不會連到後端，也不會真的打卡。規格在 docs/design-direction.md。</p>
            ${Object.keys(SCREENS).map(table).join('')}
        </main>`;
    }

    const render = { employee, supervisor, admin }[screen] || index;
    document.getElementById('app').innerHTML = render();
    if (screen) document.title = `${SCREENS[screen]}・${STATES[state]}・${THEMES[theme]}｜設計預覽`;
})();
