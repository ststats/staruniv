// 멀티뷰어 창(multiview.html) 스크립트. CSP가 인라인 스크립트를 막아 파일로 둔다.
// ===== 상태 =====
// order: [{ soopId, name, isMember }] - 화면 순서 그대로. 공용 마크업·계산은 mv-shared.js에 있다.
const mvEsc = mvSharedEscapeHTML;
let mvOrder = [];
let mvCols = MV_AUTO_COLS;
let mvFocus = true;
let mvFocusId = null; // 포커스 모드에서 크게 볼 soopId(목록 순서와 무관)
let mvMembers = []; // 활동 중이고 숲 아이디가 있는 멤버
let mvLiveMap = null; // soopId(소문자) -> 방송 중. 아직 못 받았으면 null

function mvSaveState() {
    try {
        localStorage.setItem('mv-order', JSON.stringify(mvOrder));
        localStorage.setItem('mv-grid-cols', String(mvCols));
        localStorage.setItem('mv-focus', mvFocus ? '1' : '0');
        localStorage.setItem('mv-focus-id', mvFocusId || '');
    } catch (e) {}
    mvSyncUrl();
}

// 새로고침하면 주소의 목록이 먼저라, 창에서 바꾼 상태를 주소에도 적는다(창을 여러 개 띄워도 서로 섞이지 않는다)
function mvSyncUrl() {
    const params = new URLSearchParams({
        list: JSON.stringify(mvOrder.map(e => ({ id: e.soopId, name: e.name, isMember: e.isMember }))),
        cols: String(mvCols),
        theme: document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light',
        focus: mvFocus ? '1' : '0',
        focusId: mvFocusId || '',
    });
    history.replaceState(null, '', location.pathname + (mvOrder.length ? `?${params}` : ''));
}

function mvInit() {
    const params = new URLSearchParams(location.search);
    let list = null;
    if (params.has('list')) {
        try {
            list = JSON.parse(params.get('list'));
        } catch (e) {
            list = null;
        }
    }
    if (Array.isArray(list) && list.length > 0) {
        mvOrder = list
            .filter(e => e && typeof e.id === 'string' && /^[a-z0-9_-]+$/i.test(e.id))
            .map(e => ({ soopId: e.id.toLowerCase(), name: e.name || e.id, isMember: !!e.isMember }))
            .filter((e, i, arr) => arr.findIndex(x => x.soopId === e.soopId) === i);
        mvCols = mvParseCols(params.get('cols'));
        mvFocus = params.get('focus') === '1';
        mvFocusId = params.get('focusId') || null;
        // 도구 탭이 넘긴 테마가 있으면 저장된 값보다 우선한다
        if (params.get('theme') === 'dark' || params.get('theme') === 'light') {
            mvApplyTheme(params.get('theme'));
        }
    } else {
        // URL이 비었으면(직접 열기) 마지막 저장 상태를 잇는다.
        try {
            mvOrder = JSON.parse(localStorage.getItem('mv-order') || '[]').filter(
                (e, i, arr) => e && typeof e.soopId === 'string' && arr.findIndex(x => x && x.soopId === e.soopId) === i
            );
            mvCols = mvParseCols(localStorage.getItem('mv-grid-cols'));
            mvFocus = localStorage.getItem('mv-focus') !== null ? localStorage.getItem('mv-focus') === '1' : true;
            mvFocusId = localStorage.getItem('mv-focus-id') || null;
        } catch (e) {
            mvOrder = [];
            mvCols = MV_AUTO_COLS;
            mvFocus = true;
            mvFocusId = null;
        }
    }
    mvApplyModeButtons();
}

// ===== 다크모드 (도구 탭과 같은 버튼형 스위치) =====
function mvApplyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const btn = document.getElementById('mv-theme-toggle');
    if (btn) btn.setAttribute('aria-pressed', btn.classList.toggle('active', theme === 'dark'));
    try {
        localStorage.setItem('mv-theme', theme);
    } catch (e) {}
}
// 저장소가 막힌 브라우저에선 읽기도 오류를 내 창 전체가 멈추므로 감싼다
function mvStoredTheme() {
    try {
        return localStorage.getItem('mv-theme') || 'light';
    } catch (e) {
        return 'light';
    }
}
function mvToggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    mvApplyTheme(current === 'dark' ? 'light' : 'dark');
    mvSyncUrl();
}

// ===== 설정 패널 여닫기 =====
function mvApplySettingsPanel(open) {
    document.getElementById('mv-settings-panel').classList.toggle('is-open', open);
    const fab = document.getElementById('mv-fab');
    fab.classList.toggle('active', open);
    fab.setAttribute('aria-expanded', String(open));
    fab.setAttribute('aria-label', open ? '설정 닫기' : '설정 열기');
}
function mvToggleSettingsPanel() {
    const isOpen = document.getElementById('mv-settings-panel').classList.contains('is-open');
    mvApplySettingsPanel(!isOpen);
}
document.addEventListener('keydown', e => {
    if (e.key === 'Escape') mvApplySettingsPanel(false);
});

// ===== 전체 화면 =====
function mvToggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
}
document.getElementById('mv-fullscreen-row').hidden = !document.fullscreenEnabled;
document.addEventListener('fullscreenchange', () => {
    const btn = document.getElementById('mv-fullscreen-toggle');
    btn.setAttribute('aria-pressed', btn.classList.toggle('active', !!document.fullscreenElement));
});

// ===== 열 개수 =====
function mvCurrentAutoCols() {
    const area = document.getElementById('mv-grid-area');
    return mvAutoGridCols(Math.max(1, mvOrder.length), area.clientWidth, area.clientHeight);
}
function mvChangeCols(delta) {
    mvCols = mvStepCols(mvCols, delta, mvCurrentAutoCols());
    document.getElementById('mv-cols-value').innerText = mvColsLabel(mvCols);
    mvRelayoutGridDims();
    mvSaveState();
}

// 포커스 모드: 메인은 여러 칸, 나머지는 1칸씩. 나머지가 가장 크게 보이는 배치를 먼저, 그중 메인이 큰 것, 빈 칸이 적은 것을 고른다.
// 후보는 메인 옆에 한 줄, 메인 아래에 한 줄, 메인을 ㄱ자로 둘러싸기 세 가지다(메인은 가로·세로로 2~3배).
const MV_FOCUS_MAX_CELLS = 8;
function mvComputeFocusGridDims(totalW, totalH, restCount) {
    const W = totalW || 1,
        H = totalH || 1;
    const candidates = [];
    for (const size of [2, 3]) {
        candidates.push(
            { cols: size + 1, rows: restCount, mainCols: size, mainRows: restCount },
            { cols: restCount, rows: size + 1, mainCols: restCount, mainRows: size }
        );
        for (let cols = size; cols <= MV_FOCUS_MAX_CELLS; cols++) {
            const rows = Math.max(size, Math.ceil((size * size + restCount) / cols));
            candidates.push({ cols, rows, mainCols: size, mainRows: size });
        }
    }
    let best = null;
    for (const dims of candidates) {
        const { cols, rows, mainCols, mainRows } = dims;
        const shownWidth = (c, r) => Math.round(Math.min((W / cols) * c, (H / rows) * r * MV_VIDEO_AR));
        const key = [
            shownWidth(1, 1),
            shownWidth(mainCols, mainRows),
            -(cols * rows - mainCols * mainRows - restCount),
            W >= H ? cols : rows,
        ];
        const diff = best ? key.findIndex((v, i) => v !== best.key[i]) : 0;
        if (!best || (diff !== -1 && key[diff] > best.key[diff])) best = { key, dims };
    }
    return best.dims;
}

function mvApplyModeButtons() {
    const toggle = document.getElementById('mv-mode-toggle');
    if (toggle) toggle.setAttribute('aria-pressed', toggle.classList.toggle('active', !mvFocus));
}
function mvSetFocusMode(isFocus) {
    if (isFocus === mvFocus) return;
    mvFocus = isFocus;
    mvApplyModeButtons();
    mvApplyColsGroupVisibility();
    mvRenderOrderRow();
    mvRenderGrid();
    mvSaveState();
}
function mvToggleFocusMode() {
    mvSetFocusMode(!mvFocus);
}
function mvApplyColsGroupVisibility() {
    // 레이아웃이 흔들리지 않게 숨기지 않고 비활성화만 한다(포커스 모드에선 쓰이지 않는다).
    document.getElementById('mv-col-tile').classList.toggle('disabled', mvFocus);
}

// ===== 멤버 선택 칩 =====
function mvRenderMemberChips() {
    const container = document.getElementById('mv-chip-row');
    if (!container) return;
    container.innerHTML = mvMembers.length
        ? mvMembers
              .map(m =>
                  mvChipHtml(
                      m,
                      mvOrder.some(e => e.soopId === m['SOOP ID']),
                      !!mvLiveMap?.[m['SOOP ID']]
                  )
              )
              .join('')
        : '<div class="content-state">멤버 목록을 불러오지 못했습니다</div>';
    document.getElementById('mv-add-live').hidden = !mvLiveToAdd().length;
    document.getElementById('mv-drop-offline').hidden = !mvOfflineEntries().length;
}
// 방송 중인데 아직 안 담은 멤버
function mvLiveToAdd() {
    return mvMembers.filter(m => mvLiveMap?.[m['SOOP ID']] && !mvOrder.some(e => e.soopId === m['SOOP ID']));
}
function mvAddLive() {
    mvOrder.push(...mvLiveToAdd().map(m => ({ soopId: m['SOOP ID'], name: m['이름'], isMember: true })));
    mvAfterOrderChange();
}
// 방송이 꺼진 멤버. 직접 넣은 아이디는 방송 중인지 알 수 없어 건드리지 않는다.
function mvOfflineEntries() {
    if (!mvLiveMap) return [];
    return mvOrder.filter(e => !mvLiveMap[e.soopId] && mvMembers.some(m => m['SOOP ID'] === e.soopId));
}
function mvDropOffline() {
    const offline = mvOfflineEntries();
    mvOrder = mvOrder.filter(e => !offline.includes(e));
    if (offline.some(e => e.soopId === mvFocusId)) mvFocusId = null;
    mvAfterOrderChange();
}
function mvToggleMember(soopId, name) {
    const idx = mvOrder.findIndex(e => e.soopId === soopId);
    if (idx !== -1) {
        mvRemove(idx);
        return;
    }
    mvOrder.push({ soopId, name, isMember: true });
    mvAfterOrderChange();
}
async function mvLoadMembers() {
    try {
        const data = await Api.members();
        mvMembers = (Array.isArray(data.members) ? data.members : [])
            .filter(
                m =>
                    m &&
                    !m['퇴단일'] &&
                    MV_SHARED_SOOP_ID_PATTERN.test(
                        String(m['SOOP ID'] || '')
                            .trim()
                            .toLowerCase()
                    )
            )
            .map(m => ({ '이름': m['이름'] || '', 'SOOP ID': String(m['SOOP ID']).trim().toLowerCase() }));
    } catch (e) {
        mvMembers = [];
    }
    mvRenderMemberChips();
    mvCheckLiveMembers();
}
// 멤버마다 SOOP에 묻지 않고 ststat가 1분마다 채우는 방송 중 목록을 한 번 받는다.
// 꺼져 있던 칸은 방송이 켜져도 플레이어가 스스로 이어지지 않아 그 칸만 다시 부른다.
// 수집이 한 번 빠진 것을 방송 종료로 보고 잘 나오던 칸을 다시 부르지 않게, 두 번 이어서 꺼져 있던 칸만 그렇게 한다.
const MV_OFFLINE_CHECKS = 2;
const mvOfflineChecks = {}; // soopId -> 이어서 꺼져 있던 횟수
async function mvCheckLiveMembers() {
    if (!mvMembers.length) return;
    try {
        const rows = await Api.liveSoopIds();
        const first = !mvLiveMap;
        let changed = first;
        mvLiveMap = Object.fromEntries(rows.filter(r => r && r.soop_id).map(r => [mvSoopKey(r.soop_id), true]));
        mvMembers.forEach(m => {
            const id = m['SOOP ID'];
            const missed = mvOfflineChecks[id] || 0;
            if (!mvLiveMap[id]) {
                changed ||= !missed;
                mvOfflineChecks[id] = first ? MV_OFFLINE_CHECKS : missed + 1;
                return;
            }
            changed ||= missed > 0;
            mvOfflineChecks[id] = 0;
            const cell = document.querySelector(`#mv-grid [data-soop-id="${id}"]`);
            if (cell && missed >= MV_OFFLINE_CHECKS) mvReloadCell(cell);
        });
        if (changed) mvRenderMemberChips(); // 그대로면 다시 그리지 않는다(누르던 칸의 초점이 빠진다)
    } catch (e) {}
}

// ===== 순서 목록 =====
function mvRenderOrderRow() {
    const row = document.getElementById('mv-order-row');
    const focusEntryId = mvFocusEntryId(mvOrder, mvFocusId);
    row.innerHTML = mvOrder.length
        ? mvOrder.map((entry, idx) => mvOrderItemHtml(entry, idx, mvOrder, mvFocus, focusEntryId)).join('')
        : '<div class="content-state">선택된 방송이 없습니다</div>';
}

// 칸 요소는 옮기지 않고 위치는 CSS order로만 바꾼다. iframe을 DOM에서 떼었다 붙이면 방송이 다시 로드된다.
function mvAfterOrderChange() {
    mvRenderGrid();
    mvRenderMemberChips();
    mvRenderOrderRow();
    mvSaveState();
}

// 새 메인과 지금 메인이 자리만 맞바꾼다. 나머지 칸은 움직이지 않는다.
function mvSetFocusTarget(soopId) {
    const mainId = mvFocusEntryId(mvOrder, mvFocusId);
    if (soopId === mainId) return;
    if (mvFocus) {
        const sequence = mvDisplaySequence();
        const idx = sequence.findIndex(e => e.soopId === soopId);
        [sequence[0], sequence[idx]] = [sequence[idx], sequence[0]];
        mvOrder = sequence;
    }
    mvFocusId = soopId;
    if (mvFocus) mvRenderGrid();
    mvRenderOrderRow();
    mvSaveState();
}

function mvMove(idx, dir) {
    if (!mvMoveEntry(mvOrder, idx, dir)) return;
    mvRenderGrid();
    mvRenderOrderRow();
    mvSaveState();
}

function mvRemove(idx) {
    const removed = mvOrder[idx];
    if (!removed) return;
    mvOrder.splice(idx, 1);
    // 메인을 지우면 목록 1번이 메인이 된다.
    if (mvFocusId === removed.soopId) mvFocusId = null;
    mvAfterOrderChange();
}

function mvRelayoutGridDims() {
    const grid = document.getElementById('mv-grid');
    if (!grid) return;
    const count = grid.children.length;
    if (count === 0) return;
    const area = document.getElementById('mv-grid-area');
    let cols,
        rows,
        mainCols = 1,
        mainRows = 1;
    if (mvFocus && count > 1) {
        ({ cols, rows, mainCols, mainRows } = mvComputeFocusGridDims(area.clientWidth, area.clientHeight, count - 1));
    } else {
        // 칸이 열 수보다 적으면 그만큼만 열을 쓰고, 행 수를 고정해 세로도 뷰포트에 맞춘다.
        const want = mvFocus ? 1 : mvCols || mvAutoGridCols(count, area.clientWidth, area.clientHeight);
        cols = Math.max(1, Math.min(want, count));
        rows = Math.ceil(count / cols);
    }
    const colsValue = `repeat(${cols}, 1fr)`,
        rowsValue = `repeat(${rows}, 1fr)`;
    if (grid.style.gridTemplateColumns !== colsValue) grid.style.gridTemplateColumns = colsValue;
    if (grid.style.gridTemplateRows !== rowsValue) grid.style.gridTemplateRows = rowsValue;
    grid.style.setProperty('--mv-main-cols', mainCols);
    grid.style.setProperty('--mv-main-rows', mainRows);
}

function mvAddCustom() {
    const input = document.getElementById('mv-add-input');
    const result = mvResolveCustomInput(input.value, mvOrder, mvMembers);
    if (!result) return;
    if (result.error) {
        alert(result.error);
        return;
    }
    mvOrder.push(result.entry);
    mvAfterOrderChange();
    input.value = '';
}

// ===== 그리드 =====
const MV_PLAYER_ORIGIN = 'https://play.sooplive.com';
function mvEmbedUrl(soopId) {
    const params = new URLSearchParams({ showChat: 'false', autoPlay: 'true' });
    return `${MV_PLAYER_ORIGIN}/${encodeURIComponent(soopId)}/embed?${params.toString()}`;
}

const mvLineIcon = (path, cls = '') =>
    `<svg${cls && ` class="${cls}"`} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
const MV_ICON_REFRESH = mvLineIcon('M21 12a9 9 0 1 1-2.64-6.36M21 4v5h-5');
const MV_ICON_MUTE = mvLineIcon('M11 5L6 9H3v6h3l5 4V5zM22 9l-6 6M16 9l6 6');
const MV_ICON_CLOSE = mvLineIcon('M6 6l12 12M18 6L6 18');
const MV_ICON_ENLARGE = mvLineIcon('M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7', 'mv-icon-enlarge');
const MV_ICON_SHRINK = mvLineIcon('M20 10h-6V4M14 10l7-7M4 14h6v6M10 14l-7 7', 'mv-icon-shrink');

// 새 iframe으로 통째로 바꾼다. src를 비웠다 다시 넣으면 load가 두 번 와서 로딩 끝을 알 수 없다.
const MV_SPIN_MIN_MS = 500,
    MV_SPIN_MAX_MS = 10000;

// local-network-access/loopback-network는 SOOP의 '고화질 스트리머'(PC에 깔린 프로그램)에 연결하는 권한이다. 없으면 고화질이 안 나온다.
const MV_IFRAME_ALLOW = 'autoplay; encrypted-media; fullscreen; local-network-access; loopback-network';
function mvReloadCell(cell, src = mvEmbedUrl(cell.dataset.soopId)) {
    const oldFrame = cell.querySelector('iframe');
    const btn = cell.querySelector('.mv-cell-refresh');
    const startedAt = Date.now();
    const stopSpin = () => {
        const wait = Math.max(0, MV_SPIN_MIN_MS - (Date.now() - startedAt));
        setTimeout(() => btn && btn.classList.remove('is-loading'), wait);
    };
    if (btn) btn.classList.add('is-loading');

    const frame = oldFrame.cloneNode(false);
    frame.removeAttribute('loading'); // 보이는 칸이라 지연 로딩할 이유가 없다
    frame.addEventListener('load', stopSpin, { once: true });
    setTimeout(stopSpin, MV_SPIN_MAX_MS);
    frame.src = src;
    oldFrame.replaceWith(frame);
    return frame;
}

// ===== 고화질 연결 =====
// SOOP은 고화질 프로그램 연결에 한 번 실패하면 화질을 540p로 낮춰 사이트별로 저장하고, 그 뒤로는 고화질을 시도하지도 알리지도 않는다.
// 저장소가 따로인 credentialless로 열어 저장된 화질을 피하고(대신 로그인이 풀린다), 외부 삽입용 주소(direct)에 showQualityBox를
// 넘겨 embed가 숨기는 고화질 안내 창을 띄운다. 창이 칸마다 뜨지 않게 한 칸만 먼저 열고, 그 칸이 재생되면 나머지도 연다.
let mvQualityFrame = null;
function mvConnectQuality() {
    const offline = new Set(mvOfflineEntries().map(e => e.soopId));
    const entry = mvDisplaySequence().find(e => !offline.has(e.soopId));
    if (!entry) return;
    mvApplySettingsPanel(false);
    const cell = document.querySelector(`.mv-cell[data-soop-id="${CSS.escape(entry.soopId)}"]`);
    cell.querySelector('iframe').setAttribute('credentialless', '');
    mvQualityFrame = mvReloadCell(cell, `${MV_PLAYER_ORIGIN}/${encodeURIComponent(entry.soopId)}/direct?fromApi=1`);
}
window.addEventListener('message', e => {
    if (e.origin !== MV_PLAYER_ORIGIN || !mvQualityFrame || e.source !== mvQualityFrame.contentWindow) return;
    const cell = mvQualityFrame.closest('.mv-cell');
    if (e.data.cmd === 'PonReady') {
        const options = { autoPlay: true, isAdShow: true, showChat: false, showQualityBox: true };
        e.source.postMessage({ cmd: 'Pload', id: cell.dataset.soopId, ...options }, MV_PLAYER_ORIGIN);
    } else if (e.data.cmd === 'PupdateMediaEvent' && e.data.event.type === 'play') {
        mvQualityFrame = null;
        document.querySelectorAll('.mv-cell').forEach(other => {
            if (other === cell) return;
            other.querySelector('iframe').setAttribute('credentialless', '');
            mvReloadCell(other);
        });
    }
});
function mvRefreshCell(btn) {
    mvReloadCell(btn.closest('.mv-cell'));
}
// 칸 위 버튼: 작은 칸은 메인으로 키우고, 메인 칸은 나란히 보기로 돌아간다
function mvEnlargeCell(btn) {
    const cell = btn.closest('.mv-cell');
    if (cell.classList.contains('mv-cell-main')) {
        mvSetFocusMode(false);
        return;
    }
    if (mvFocus) {
        mvSetFocusTarget(cell.dataset.soopId);
        return;
    }
    mvFocusId = cell.dataset.soopId;
    mvSetFocusMode(true);
}
// 폰의 SOOP 플레이어에는 소리 조절이 없어 음소거 버튼을 단다(PC 플레이어에는 음량 조절이 있다). 폰인지는 SOOP처럼 UA로 가린다.
// 음소거로 다시 연결하라는 신호만 보내므로 칸은 다시 열지 않는다. 소리는 플레이어가 띄우는 '탭하여 음소거 해제'로 켠다.
const MV_MOBILE_PLAYER = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const MV_MUTE_RESUME_MS = 1500;
function mvMuteCell(btn) {
    const cell = btn.closest('.mv-cell');
    const player = cell.querySelector('iframe').contentWindow;
    const send = message => player.postMessage(message, MV_PLAYER_ORIGIN);
    send({ cmd: 'Pload', id: cell.dataset.soopId, mutePlay: true, autoPlay: true, isAdShow: true, showChat: false });
    // 폰 플레이어는 연결한 뒤 '재생'을 누를 때까지 멈춰 있어 이어서 재생시킨다
    setTimeout(() => send({ cmd: 'Pplay' }), MV_MUTE_RESUME_MS);
}
function mvCloseCell(btn) {
    mvRemove(mvOrder.findIndex(e => e.soopId === btn.closest('.mv-cell').dataset.soopId));
}

// scrolling="no": 크로스 오리진 임베드의 스크롤바를 CSS로는 못 없애서 쓴다(deprecated지만 모두 지원).
// SOOP은 로그인 세션당 동시 재생을 4개로 제한해 5번째부터 credentialless로 연다(크롬·엣지만 지원).
const MV_LOGGED_IN_LIMIT = 4;
function mvCellHtml(entry, anonymous = false) {
    return `
    <div class="mv-cell" data-soop-id="${mvEsc(entry.soopId)}">
        <div class="mv-cell-header">
            <span class="mv-cell-name">${mvEsc(entry.name)}</span>
            <div class="mv-cell-actions">
                ${MV_MOBILE_PLAYER ? `<button type="button" class="mv-cell-btn mv-cell-mute" title="음소거" aria-label="음소거" ${act('mvMuteCell', ACT.el)}>${MV_ICON_MUTE}</button>` : ''}
                <button type="button" class="mv-cell-btn mv-cell-enlarge" ${act('mvEnlargeCell', ACT.el)}>${MV_ICON_ENLARGE}${MV_ICON_SHRINK}</button>
                <button type="button" class="mv-cell-btn mv-cell-refresh" title="새로고침" aria-label="새로고침" ${act('mvRefreshCell', ACT.el)}>${MV_ICON_REFRESH}</button>
                <button type="button" class="mv-cell-btn" title="닫기" aria-label="닫기" ${act('mvCloseCell', ACT.el)}>${MV_ICON_CLOSE}</button>
            </div>
        </div>
        <div class="mv-cell-body">
            <div class="mv-cell-video-wrap">
                <iframe src="${mvEmbedUrl(entry.soopId)}" title="${mvEsc(entry.name)} 방송" scrolling="no" allowfullscreen loading="lazy" allow="${MV_IFRAME_ALLOW}"${anonymous ? ' credentialless' : ''}></iframe>
            </div>
        </div>
    </div>`;
}
function mvDisplaySequence() {
    if (!mvFocus) return mvOrder.slice();
    const focusId = mvFocusEntryId(mvOrder, mvFocusId);
    const main = mvOrder.find(e => e.soopId === focusId);
    return main ? [main, ...mvOrder.filter(e => e !== main)] : mvOrder.slice();
}

// 멱등. 빠진 칸만 지우고 새 칸만 끝에 붙이며, 순서는 style.order, 메인은 클래스로만 바꾼다.
function mvRenderGrid() {
    const area = document.getElementById('mv-grid-area');
    if (mvOrder.length === 0) {
        area.innerHTML = '<div class="mv-empty">선택된 방송이 없습니다</div>';
        return;
    }
    let grid = document.getElementById('mv-grid');
    if (!grid) {
        area.innerHTML = '<div class="mv-grid" id="mv-grid"></div>';
        grid = document.getElementById('mv-grid');
    }

    const cellsById = new Map(Array.from(grid.children).map(cell => [cell.dataset.soopId, cell]));
    const wanted = new Set(mvOrder.map(e => e.soopId));
    cellsById.forEach((cell, soopId) => {
        if (!wanted.has(soopId)) {
            cell.remove();
            cellsById.delete(soopId);
        }
    });

    const sequence = mvDisplaySequence();
    const showMainSpan = mvFocus && sequence.length > 1;
    sequence.forEach((entry, i) => {
        let cell = cellsById.get(entry.soopId);
        if (!cell) {
            const loggedIn = grid.querySelectorAll('iframe:not([credentialless])').length;
            grid.insertAdjacentHTML('beforeend', mvCellHtml(entry, loggedIn >= MV_LOGGED_IN_LIMIT));
            cell = grid.lastElementChild;
        }
        if (cell.style.order !== String(i)) cell.style.order = String(i);
        const isMain = showMainSpan && i === 0;
        cell.classList.toggle('mv-cell-main', isMain);
        const enlarge = cell.querySelector('.mv-cell-enlarge');
        enlarge.hidden = sequence.length < 2;
        enlarge.title = isMain ? '나란히 보기' : '크게 보기';
        enlarge.setAttribute('aria-label', enlarge.title);
    });
    mvRelayoutGridDims();
}

// 열/행 수만 다시 계산한다. 그리드를 다시 그리면 모바일에서 resize가 잦아 방송이 계속 다시 로드된다.
let mvResizeScheduled = false;
window.addEventListener('resize', () => {
    if (mvResizeScheduled) return;
    mvResizeScheduled = true;
    requestAnimationFrame(() => {
        mvResizeScheduled = false;
        mvRelayoutGridDims();
        mvMarkCornerCell();
    });
});

// 설정 버튼 자리에 오는 칸을 표시한다. 자동배치라 실제 렌더링 위치(맨 윗줄 가장 오른쪽)로 판단한다.
function mvMarkCornerCell() {
    const cells = Array.from(document.querySelectorAll('#mv-grid-area .mv-cell'));
    let corner = null,
        best = null;
    cells.forEach(cell => {
        const r = cell.getBoundingClientRect();
        if (!best || r.top < best.top - 1 || (Math.abs(r.top - best.top) <= 1 && r.right > best.right)) {
            best = r;
            corner = cell;
        }
    });
    const MV_CORNER_MIN_WIDTH = 190; // 이름+버튼 세 개+설정 버튼이 한 줄에 들어가는 폭
    cells.forEach(cell => {
        cell.classList.toggle('mv-cell-corner', cell === corner);
        cell.classList.toggle('mv-cell-corner-compact', cell === corner && best.width < MV_CORNER_MIN_WIDTH);
    });
}
// 칸이나 그리드 style이 바뀌면 다시 계산한다(class는 관찰하지 않아 무한 반복이 없다).
let mvCornerScheduled = false;
new MutationObserver(() => {
    if (mvCornerScheduled) return;
    mvCornerScheduled = true;
    requestAnimationFrame(() => {
        mvCornerScheduled = false;
        mvMarkCornerCell();
    });
}).observe(document.getElementById('mv-grid-area'), {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style'],
});

// 크롬은 PC 프로그램 연결을 사이트마다 허용받는다. 막아 둔 사이트에서는 고화질이 안 나오는데 플레이어가 이유를 알려 주지 않는다.
async function mvCheckQualityPermission() {
    try {
        const status = await navigator.permissions.query({ name: 'loopback-network' });
        const show = () => {
            document.getElementById('mv-quality-note').hidden = status.state !== 'denied';
        };
        status.addEventListener('change', show);
        show();
    } catch (e) {} // 이 권한이 없는 브라우저
}

// ===== 초기화 =====
// 폰에는 고화질 프로그램이 없다
for (const id of ['mv-quality-row', 'mv-quality-help']) document.getElementById(id).hidden = MV_MOBILE_PLAYER;
mvCheckQualityPermission();
mvApplyTheme(mvStoredTheme());
mvInit();
document.getElementById('mv-cols-value').innerText = mvColsLabel(mvCols);
mvApplyColsGroupVisibility();
mvRenderOrderRow();
mvRenderGrid();
mvLoadMembers();
// 오래 켜 두는 창이라 보고 있는 동안 1분마다 방송 중 표시를 새로 받는다
setInterval(() => {
    if (!document.hidden) mvCheckLiveMembers();
}, 60 * 1000);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) mvCheckLiveMembers();
});
