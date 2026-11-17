// 사이트 공용 코어. 로드 순서: core.js → api.js → [soop.js 등] → page-<메뉴>.js
// data-click이나 다른 파일이 이름으로 부르는 함수는 전역 function으로 둔다.

// =====================================================================
// 1. 공용 유틸
// =====================================================================

function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(
        /[&<>'"]/g,
        tag =>
            ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                "'": '&#39;',
                '"': '&quot;',
            })[tag]
    );
}

// SOOP 시각은 오프셋 없는 한국 시간 글자라 +09:00을 붙인다(안 붙이면 보는 사람의 시간대로 읽힌다).
// 공백 구분 형식은 사파리에서 Invalid Date가 되므로 'T'로 바꾼다.
function parseSoopDate(value) {
    const text = String(value || '')
        .trim()
        .replace(' ', 'T');
    return new Date(/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text) ? `${text}+09:00` : text);
}

function formatLiveElapsed(broadStart) {
    if (!broadStart) return '';
    const startDate = parseSoopDate(broadStart);
    if (isNaN(startDate.getTime())) return '';
    const elapsedSec = Math.max(0, Math.floor((Date.now() - startDate.getTime()) / 1000));
    const eh = Math.floor(elapsedSec / 3600);
    const em = Math.floor((elapsedSec % 3600) / 60);
    return eh > 0 ? `${eh}시간 ${em}분` : `${em}분`;
}

function soopDateMs(value) {
    return parseSoopDate(value).getTime();
}

// "2025-01-02 ..." -> "25-01-02"
function shortMatchDate(value) {
    return value ? String(value).split(' ')[0].substring(2) : '';
}

function emptyStateHtml(text, extraClass) {
    return `<div class="content-state${extraClass ? ' ' + extraClass : ''}">${escapeHTML(text)}</div>`;
}

// 불러오기에 실패한 자리. 바로 다시 해 볼 수 있게 새로고침 링크를 붙인다.
function loadFailedHtml(text, className = 'content-state is-boxed') {
    return `<div class="${className}">${escapeHTML(text)}. <a href="${escapeHTML(location.href)}">새로고침</a></div>`;
}

function emptyRowHtml(colspan, text, cellClass) {
    return `<tr><td colspan="${colspan}" class="text-center text-muted ${cellClass || 'py-4'}">${text}</td></tr>`;
}

function chevronDownSvg(size, extraAttrs) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"${extraAttrs || ''}><polyline points="6 9 12 15 18 9"></polyline></svg>`;
}

// 표시/숨김은 인라인 style 대신 d-none 클래스 하나로 한다
function setVisible(el, visible) {
    if (el) el.classList.toggle('d-none', !visible);
}

function isVisible(el) {
    return !!el && !el.classList.contains('d-none');
}

function toggleMainMenu(force) {
    const bar = document.querySelector('.site-nav');
    const btn = document.getElementById('navDrawerBtn');
    if (!bar) return;
    const open = typeof force === 'boolean' ? force : !bar.classList.contains('is-open');
    bar.classList.toggle('is-open', open);
    if (btn) {
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        btn.setAttribute('aria-label', open ? '메뉴 닫기' : '메뉴 열기');
    }
}
document.addEventListener('click', e => {
    const bar = document.querySelector('.site-nav');
    if (!bar || !bar.classList.contains('is-open')) return;
    if (e.target.closest('.nav-item') || !e.target.closest('.site-nav-bar, .nav-menu')) toggleMainMenu(false);
});
document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !document.querySelector('.site-nav.is-open')) return;
    toggleMainMenu(false);
    document.getElementById('navDrawerBtn')?.focus();
});
window.addEventListener('resize', () => {
    if (window.innerWidth > 767.98) toggleMainMenu(false);
});

// 화면 위에 붙어 있는 줄(폰 상단바)의 높이. PC는 메뉴가 옆에 있어 0이다
function stickyNavHeight() {
    return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--nav-h')) || 0;
}

function scrollPageTo(where) {
    window.scrollTo({ top: where === 'top' ? 0 : document.documentElement.scrollHeight, behavior: 'smooth' });
}

// 시스템 설정은 저장된 테마가 없을 때의 기본값으로만 쓴다
function applyTheme(theme) {
    const dark = theme === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#151b26' : '#ffffff');
    const button = document.getElementById('themeToggle');
    if (button) button.setAttribute('aria-label', dark ? '밝은 모드로 바꾸기' : '어두운 모드로 바꾸기');
}
function toggleTheme() {
    const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try {
        localStorage.setItem('staruniv-theme', theme);
    } catch (_) {}
    applyTheme(theme);
}
function storedTheme() {
    try {
        return localStorage.getItem('staruniv-theme');
    } catch (_) {
        return null;
    }
}
applyTheme(
    storedTheme() || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
);
function toggleCollapsible(areaId, chevronId) {
    const area = document.getElementById(areaId);
    const chevron = document.getElementById(chevronId);
    const nowOpen = !isVisible(area);
    setVisible(area, nowOpen);
    if (chevron) chevron.classList.toggle('is-open', nowOpen);
    return nowOpen;
}

// 다시 그려지지 않는 정적 요소 전용. 다시 그려지는 요소에 쓰면 지워진 노드를 붙잡는다.
const _staticQueryCache = new Map();

function staticAll(selector) {
    if (!_staticQueryCache.has(selector))
        _staticQueryCache.set(selector, Array.from(document.querySelectorAll(selector)));
    return _staticQueryCache.get(selector);
}

function rafThrottle(fn) {
    let scheduled = false;
    return (...args) => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
            scheduled = false;
            fn(...args);
        });
    };
}

function rafThrottleByKey(fn) {
    const scheduled = new WeakSet();
    return (key, ...args) => {
        if (scheduled.has(key)) return;
        scheduled.add(key);
        requestAnimationFrame(() => {
            scheduled.delete(key);
            fn(key, ...args);
        });
    };
}

// tabs = { 키: [탭 id, 뷰 id] }
function activateTabView(tabs, activeKey) {
    Object.entries(tabs).forEach(([key, [tabId, viewId]]) => {
        const on = key === activeKey;
        const tab = document.getElementById(tabId);
        if (tab) {
            tab.classList.toggle('active', on);
            tab.setAttribute('aria-selected', on ? 'true' : 'false');
        }
        setVisible(document.getElementById(viewId), on);
        if (on) centerBarItem(tab); // 폰에서는 탭 줄이 옆으로 넘친다
    });
}

function isTabActive(tabId) {
    const tab = document.getElementById(tabId);
    return !!tab && tab.classList.contains('active');
}

// 모달·접기: 부트스트랩 JS(80KB) 대신 직접 구현한다. 열림 상태는 .is-open이다.
const UI_FADE_MS = 300;
let openModalEl = null;
let modalBackdrop = null;
let modalReturnFocus = null;

function afterTransition(el, fn) {
    let done = false;
    const finish = () => {
        if (done) return;
        done = true;
        el.removeEventListener('transitionend', finish);
        fn();
    };
    el.addEventListener('transitionend', finish);
    setTimeout(finish, UI_FADE_MS + 50); // 애니메이션을 끈 환경에서는 transitionend가 안 온다
}

// 창이 열려 있을 때 뒤로가기(폰의 뒤로 동작)는 페이지를 떠나지 않고 창만 닫는다.
// 열 때 방문 기록을 한 칸 넣고, 버튼으로 닫으면 그 칸을 되돌린다.
let backLayerClose = null;
let backLayerUndoing = false; // 우리가 부른 history.back()이 끝나기를 기다리는 중
function openBackLayer(close) {
    if (!backLayerClose && !backLayerUndoing) history.pushState({ backLayer: true }, '');
    backLayerClose = close;
}
function closeBackLayer() {
    if (!backLayerClose) return;
    backLayerClose = null;
    if (backLayerUndoing || !history.state?.backLayer) return;
    backLayerUndoing = true;
    history.back();
}
// PageState보다 먼저 등록돼 있어야 창을 닫을 때 페이지 상태까지 되돌리지 않는다
window.addEventListener('popstate', ev => {
    if (backLayerUndoing) {
        backLayerUndoing = false;
        ev.stopImmediatePropagation();
        if (backLayerClose) history.pushState({ backLayer: true }, ''); // 되돌리는 사이에 새 창이 열렸다
        return;
    }
    if (!backLayerClose) return;
    const close = backLayerClose;
    backLayerClose = null;
    ev.stopImmediatePropagation();
    close();
});

function showModal(id) {
    const el = document.getElementById(id);
    if (!el || el === openModalEl) return;
    // 창에서 창으로 넘어갈 때는 처음 연 요소를 그대로 둔다
    if (!openModalEl) {
        const active = document.activeElement;
        modalReturnFocus = active && active !== document.body ? active : null;
    }
    if (openModalEl) hideModal(openModalEl, true);
    openModalEl = el;
    openBackLayer(() => hideModal(el));
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    document.body.classList.add('modal-open');
    document.body.style.overflow = 'hidden';
    // 폭이 바뀌면 전체 재배치로 멈칫한다. scrollbar-gutter를 못 쓰는 브라우저만 여백으로 메운다.
    if (scrollbar > 0 && !(CSS.supports && CSS.supports('scrollbar-gutter', 'stable')))
        document.body.style.paddingRight = `${scrollbar}px`;
    if (!modalBackdrop) {
        modalBackdrop = document.createElement('div');
        modalBackdrop.className = 'modal-backdrop fade';
        document.body.appendChild(modalBackdrop);
        void modalBackdrop.offsetWidth;
        modalBackdrop.classList.add('is-open');
    }
    el.style.display = 'block';
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('role', 'dialog');
    void el.offsetWidth;
    el.classList.add('is-open');
    afterTransition(el, () => {
        if (openModalEl === el) el.focus({ preventScroll: true });
    });
}

function hideModal(el, keepBackdrop) {
    if (!el || !el.classList.contains('is-open')) return;
    // 숨긴 창 안에 포커스가 남지 않게 먼저 뺀다
    if (el.contains(document.activeElement)) document.activeElement.blur();
    el.classList.remove('is-open');
    if (openModalEl === el) openModalEl = null;
    afterTransition(el, () => {
        if (el.classList.contains('is-open')) return;
        el.style.display = 'none';
        el.removeAttribute('aria-modal');
        el.removeAttribute('role');
    });
    if (keepBackdrop) return;
    closeBackLayer();
    const back = modalReturnFocus;
    modalReturnFocus = null;
    if (back && back.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
    if (!modalBackdrop) return;
    const backdrop = modalBackdrop;
    modalBackdrop = null;
    backdrop.classList.remove('is-open');
    // 사라지는 도중에 스크롤바를 돌려놓으면 창이 왼쪽으로 밀린다
    afterTransition(backdrop, () => {
        backdrop.remove();
        if (openModalEl) return;
        document.body.classList.remove('modal-open');
        document.body.style.overflow = '';
        document.body.style.paddingRight = '';
    });
}

function toggleCollapse(target, trigger) {
    if (!target || target.classList.contains('collapsing')) return;
    const opening = !target.classList.contains('is-open');
    if (trigger) {
        trigger.setAttribute('aria-expanded', opening ? 'true' : 'false');
        trigger.classList.toggle('collapsed', !opening);
    }
    if (opening) {
        target.classList.remove('collapse');
        target.classList.add('collapsing');
        target.style.height = '0px';
        void target.offsetHeight;
        target.style.height = `${target.scrollHeight}px`;
    } else {
        target.style.height = `${target.getBoundingClientRect().height}px`;
        void target.offsetHeight;
        target.classList.add('collapsing');
        target.classList.remove('collapse', 'is-open');
        target.style.height = '0px';
    }
    afterTransition(target, () => {
        target.classList.remove('collapsing');
        target.classList.add('collapse');
        if (opening) target.classList.add('is-open');
        target.style.height = '';
    });
}

document.addEventListener('click', ev => {
    const dismiss = ev.target.closest('[data-dismiss="modal"]');
    if (dismiss) {
        hideModal(dismiss.closest('.modal'));
        return;
    }
    if (openModalEl && ev.target === openModalEl) {
        hideModal(openModalEl);
        return;
    }
    const toggle = ev.target.closest('[data-toggle="collapse"]');
    if (toggle) {
        ev.preventDefault();
        toggleCollapse(document.querySelector(toggle.dataset.target), toggle);
    }
});
document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && openModalEl) hideModal(openModalEl);
});
// 포커스 가두기
const MODAL_FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
document.addEventListener('keydown', ev => {
    if (ev.key !== 'Tab' || !openModalEl) return;
    const items = [...openModalEl.querySelectorAll(MODAL_FOCUSABLE)].filter(
        x => !x.hidden && x.getClientRects().length > 0
    );
    if (!items.length) {
        ev.preventDefault();
        openModalEl.focus({ preventScroll: true });
        return;
    }
    const first = items[0],
        last = items[items.length - 1];
    const active = document.activeElement;
    if (!openModalEl.contains(active) || active === openModalEl) {
        ev.preventDefault();
        (ev.shiftKey ? last : first).focus();
    } else if (ev.shiftKey && active === first) {
        ev.preventDefault();
        last.focus();
    } else if (!ev.shiftKey && active === last) {
        ev.preventDefault();
        first.focus();
    }
});

// 한 단계가 실패해도 다음 단계가 돌도록 격리한다(async 실패도 잡는다)
function safeInit(label, fn) {
    const report = e => console.error(`${label} 초기화 중 오류가 발생했습니다:`, e);
    try {
        const result = fn();
        if (result && typeof result.then === 'function') result.catch(report);
    } catch (e) {
        report(e);
    }
}

// WAI-ARIA 탭 패턴의 화살표 키. Enter/Space는 core.js가 없는 멀티뷰어도 되도록 actions.js가 처리한다.
const TAB_KEYS = { ArrowLeft: -1, ArrowRight: 1, Home: 'first', End: 'last' };
document.addEventListener('keydown', e => {
    const el = e.target;
    if (!el || !el.matches) return;
    if (e.key in TAB_KEYS && el.matches('[role="tablist"] > [role="tab"]') && !e.altKey && !e.ctrlKey && !e.metaKey) {
        const list = el.parentElement;
        const visibleTabs = () =>
            [...list.children].filter(t => t.matches('[role="tab"]') && t.getClientRects().length);
        const tabs = visibleTabs();
        const step = TAB_KEYS[e.key];
        const i =
            step === 'first'
                ? 0
                : step === 'last'
                  ? tabs.length - 1
                  : (tabs.indexOf(el) + step + tabs.length) % tabs.length;
        e.preventDefault();
        if (tabs[i] === el) return;
        tabs[i].click();
        // 클릭으로 탭 목록이 다시 그려졌으면 같은 자리의 새 탭으로 옮긴다
        (tabs[i].isConnected ? tabs[i] : visibleTabs()[i])?.focus();
    }
});

// =====================================================================
// 2. 페이지별 사이트 데이터
// =====================================================================
// 계속 커지는 데이터라 HTML에 넣지 않고 필요한 묶음만 받는다(records는 빌드 파일).
const SiteData = {
    members: [],
    matches: [],
    rounds: [],
    playersStats: [],
    profiles: null,
};

// 종류별로 따로 관리해 부가 정보 실패가 명단을 지우지 않게 한다
const SiteDataLoad = { loaded: new Set(), pending: new Map(), errors: new Map() };

const asArray = v => (Array.isArray(v) ? v : []);

async function loadSiteData(parts) {
    const load = {
        members: () => Api.members(),
        profiles: () => Api.memberProfiles(),
        records: () => Api.siteData('records'),
    };
    await Promise.all(
        (Array.isArray(parts) ? parts : ['members']).map(part => {
            if (SiteDataLoad.loaded.has(part)) return;
            if (SiteDataLoad.pending.has(part)) return SiteDataLoad.pending.get(part);
            SiteDataLoad.errors.delete(part);
            const pending = Promise.resolve()
                .then(() => load[part]())
                .then(data => {
                    if (part === 'members') {
                        // _id는 화면에 칸으로 나오지 않게 열거되지 않는 속성으로 둔다
                        SiteData.members = asArray(data && data.members).map(({ _id, ...m }) =>
                            Object.defineProperty(m, '_id', { value: _id })
                        );
                    } else if (part === 'profiles') {
                        SiteData.profiles = (data && data.profiles) || {};
                    } else if (part === 'records') {
                        SiteData.matches = asArray(data && data.matches);
                        SiteData.rounds = asArray(data && data.rounds);
                        SiteData.playersStats = asArray(data && data.playersStats);
                    }
                    SiteDataLoad.loaded.add(part);
                    // 응답 순서와 무관하게 둘 다 준비되면 합친다
                    if (SiteData.profiles && SiteDataLoad.loaded.has('members')) {
                        SiteData.members.forEach(m => Object.assign(m, SiteData.profiles[m._id] || {}));
                        SiteData.profiles = null;
                    }
                })
                .catch(error => {
                    SiteDataLoad.errors.set(part, error);
                    console.error(`사이트 데이터(${part})를 불러오지 못했습니다:`, error);
                })
                .finally(() => {
                    SiteDataLoad.pending.delete(part);
                });
            SiteDataLoad.pending.set(part, pending);
            return pending;
        })
    );
}

// 데이터를 못 받았는데 화면이 '기록 없음'으로만 보이지 않게, 본문 맨 위에 알리고 새로고침 링크를 둔다
const SITE_DATA_NAMES = { members: '멤버', profiles: '멤버 프로필', records: '전적' };
function showSiteDataErrors(parts) {
    const failed = parts.filter(part => SiteDataLoad.errors.has(part));
    const main = document.querySelector('main');
    if (!failed.length || !main || main.querySelector('.site-data-error')) return;
    const box = document.createElement('div');
    box.className = 'content-state is-boxed site-data-error';
    box.setAttribute('role', 'alert');
    box.append(
        `${failed.map(part => SITE_DATA_NAMES[part] || part).join(', ')} 데이터를 불러오지 못했습니다. `,
        Object.assign(document.createElement('a'), { href: location.href, textContent: '새로고침' })
    );
    (main.querySelector('.page-section.active > .container') || main).prepend(box);
}

function findMemberById(id) {
    return SiteData.members.find(x => String(x._id) === String(id));
}

// 과거 경기와 공지 URL은 이름으로 저장되어 있다
function findMemberByName(name) {
    return SiteData.members.find(x => x['이름'] === name);
}

function findMemberBySoopId(soopId) {
    return SiteData.members.find(x => x['SOOP ID'] === soopId);
}

function findPlayerStats(name) {
    return SiteData.playersStats.find(x => x['이름'] === name) || {};
}

// { soop_id(소문자): 방송 행 }. 수집이 5분 넘게 멈추면 빈 목록이 온다. 여러 화면이 부르므로 20초 재사용한다.
const LIVE_BROADCASTS_TTL_MS = 20 * 1000;
let _liveBroadcasts = { at: 0, promise: null };
function fetchLiveBroadcasts() {
    if (_liveBroadcasts.promise && Date.now() - _liveBroadcasts.at < LIVE_BROADCASTS_TTL_MS)
        return _liveBroadcasts.promise;
    const promise = Api.liveBroadcasts().then(data => {
        if (!Array.isArray(data)) throw new Error('Invalid live status');
        const live = {};
        data.forEach(row => {
            if (row.soop_id && row.broad_no) live[String(row.soop_id).toLowerCase()] = row;
        });
        return live;
    });
    _liveBroadcasts = { at: Date.now(), promise };
    promise.catch(() => {
        if (_liveBroadcasts.promise === promise) _liveBroadcasts = { at: 0, promise: null };
    });
    return promise;
}

// LIVE 점만 찍는 화면용 가벼운 조회. 전체 방송 정보를 이미 받았으면 그걸 쓴다.
let _liveIds = { at: 0, promise: null };
function fetchLiveIds() {
    if (_liveBroadcasts.promise && Date.now() - _liveBroadcasts.at < LIVE_BROADCASTS_TTL_MS)
        return _liveBroadcasts.promise;
    if (_liveIds.promise && Date.now() - _liveIds.at < LIVE_BROADCASTS_TTL_MS) return _liveIds.promise;
    const promise = Api.liveSoopIds().then(data => {
        if (!Array.isArray(data)) throw new Error('Invalid live status');
        const live = {};
        data.forEach(row => {
            if (row.soop_id) live[String(row.soop_id).toLowerCase()] = true;
        });
        return live;
    });
    _liveIds = { at: Date.now(), promise };
    promise.catch(() => {
        if (_liveIds.promise === promise) _liveIds = { at: 0, promise: null };
    });
    return promise;
}

async function refreshSidebarLiveIndicators() {
    const dots = Array.from(document.querySelectorAll('.avatar-select-live[data-soop-id]'));
    if (!dots.length) return;
    const ids = [...new Set(dots.map(dot => dot.dataset.soopId).filter(Boolean))];
    const update = (id, live) => {
        document.querySelectorAll('.avatar-select-live[data-soop-id]').forEach(dot => {
            if (dot.dataset.soopId === id) dot.hidden = !live;
        });
    };
    try {
        const live = await fetchLiveIds();
        ids.forEach(id => update(id, Boolean(live[id.toLowerCase()])));
    } catch (_) {
        // 실패를 방송 종료로 보지 않고 직전 표시를 둔다
    }
}

// =====================================================================
// 3. 요청 시간 제한
// =====================================================================
// Api의 wrap 옵션. 재시도·본문 읽기까지 같은 시간 예산으로 취소된다.
function withTimeout(query, label, ms) {
    return query.run({ timeoutMs: ms, label });
}

// AbortSignal.timeout이 없는 브라우저(iOS 15 이하 사파리와 그 위의 카카오톡 등)에서도 쓰게 직접 만든다.
// 없으면 바로 TypeError가 나서 전적 데이터를 통째로 못 불러왔다. api.js도 이걸 쓴다(core.js가 먼저 실린다).
function timeoutSignal(ms) {
    if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('요청 시간이 초과되었습니다', 'TimeoutError')), ms);
    return controller.signal;
}

// =====================================================================
// 4. 공용 표시 헬퍼
// =====================================================================

// 경기 결과 동그라미. 글자(승·무·패)만으로 뜻이 전해진다
function resultBadgeHtml(resText) {
    const res = String(resText == null ? '' : resText).trim();
    if (res === '승') return '<span class="match-badge badge-win">승</span>';
    if (res === '무' || res === '무승부') return '<span class="match-badge">무</span>';
    if (res === '패') return '<span class="match-badge badge-lose">패</span>';
    // 결과가 비었거나 오타인 경기는 집계에서 빠지므로 '패'로 보이지 않게 따로 표시한다
    return '<span class="match-badge" title="결과 미기재">-</span>';
}

const SOOP_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

function isValidSoopId(soopId) {
    return !!soopId && SOOP_ID_PATTERN.test(String(soopId).trim());
}

// SOOP이 주는 그대로(움직이는 사진은 움직인다). 크게 보이는 자리에만 쓴다
function originalProfileImgUrl(soopId) {
    const id = String(soopId ?? '')
        .trim()
        .toLowerCase();
    // 형식이 이상한 값은 URL에 넣지 않는다
    if (!/^[a-z0-9_-]+$/.test(id)) return null;
    return `https://stimg.sooplive.com/LOGO/${id.substring(0, 2)}/${id}/m/${id}.webp`;
}
// 작은 얼굴용. 움직이거나 무거운 사진은 배포할 때 만든 정지 사진(scripts/still_avatars.py)을 쓴다
let _stillAvatars = null;
function getProfileImgUrl(soopId) {
    _stillAvatars = _stillAvatars || JSON.parse(document.body.dataset.stillAvatars || '{}');
    const id = String(soopId ?? '')
        .trim()
        .toLowerCase();
    const version = Object.hasOwn(_stillAvatars, id) && _stillAvatars[id];
    return version ? `images/still/${id}.webp?v=${version}` : originalProfileImgUrl(soopId);
}

function avatarHtml(soopId, cls) {
    const url = getProfileImgUrl(soopId);
    if (!url) return `<span class="${cls} d-flex align-items-center justify-content-center"></span>`;
    return `<img src="${url}" class="${cls}" alt="" loading="lazy" decoding="async"${actOn('error', 'imgSwap', ACT.el, `${cls} d-flex align-items-center justify-content-center`, '')}>`;
}

// 방송 화면만 있는 카드에서 이름 앞에 붙이는 글자 크기 얼굴
function nameAvatarHtml(soopId) {
    const url = getProfileImgUrl(soopId);
    return url
        ? `<img class="name-avatar" src="${url}" alt="" loading="lazy" decoding="async"${actOn('error', 'imgRemove', ACT.el)}>`
        : '';
}

function profileAvatarInnerHtml(soopId) {
    const url = originalProfileImgUrl(soopId);
    return url ? `<img src="${url}" alt=""${actOn('error', 'imgSwap', ACT.el, '', '')}>` : '';
}

// 로고가 없는 팀은 이름 첫 글자 배지로 대신한다
function teamLogoFallback(imgEl, teamName) {
    const initial =
        String(teamName || '')
            .trim()
            .charAt(0) || '?';
    const span = document.createElement('span');
    span.className = 'team-logo-fallback';
    const size = imgEl.dataset.logoSize;
    if (size) {
        span.dataset.logoSize = size;
        span.style.setProperty('--logo-size', `${size}px`);
    }
    span.textContent = initial;
    imgEl.replaceWith(span);
}

// 대학 로고. 각 화면이 그 화면에 나오는 대학 이름으로 loadTeamLogos를 부른다.
const TeamLogos = { map: {}, pending: {} };
const LOGO_CACHE_KEY = 'staruniv-logos-v2'; // { 대학 이름: Storage 경로('' = 로고 없음) }
function teamLogoSrc(name) {
    return TeamLogos.map[name] || '';
}
// 올린 미디어 주소: 저장소에 둔 대표 영상(templates/static/media/members/)은 사이트 파일 그대로, 나머지는 Storage
function siteMediaUrl(path) {
    const raw = String(path || '');
    return /^media\/members\/[a-z0-9_-]+\.[a-z0-9]+(\?v=[0-9a-f]+)?$/.test(raw) ? raw : storageMediaUrl(raw);
}
// 방송 화면 그림(480×270이 가장 크다). 주소는 방송번호로 만들고, 분 단위 값으로 캐시를 1분에 한 번만 비운다.
const liveThumbUrl = broadNo =>
    `https://liveimg.sooplive.co.kr/m/${encodeURIComponent(broadNo)}?t=${Math.floor(Date.now() / 60000)}`;

const memberPhotoUrl = m => siteMediaUrl(m && m['대표 사진']);
const isVideoUrl = src => /\.(mp4|webm)(\?|$)/i.test(src);

// 칸을 채우는 멤버 사진. 대표 사진(영상이면 보이는 동안 돈다)이 없으면 SOOP 프로필 사진.
// 그린 뒤 watchMemberPhotos를 부른다. small: 카드처럼 작은 칸. 여러 개가 같이 돌아도 가볍게 480폭 영상을 쓴다
// (저장소 영상은 media/members/small/에 같은 이름으로 두고, 관리자에서 올린 것은 배포할 때 scripts/small_photos.py가 만든다).
let _smallPhotos = null;
function smallPhotoUrl(m, full) {
    _smallPhotos = _smallPhotos || JSON.parse(document.body.dataset.smallPhotos || '{}');
    const path = String(m['대표 사진'] || '').split('?')[0];
    if (Object.hasOwn(_smallPhotos, path)) return _smallPhotos[path];
    return full.replace(/^media\/members\/(?=[^/]+\.mp4)/, 'media/members/small/');
}
function memberPhotoHtml(m, small = false) {
    const full = memberPhotoUrl(m);
    const src = small && full ? smallPhotoUrl(m, full) : full;
    const at = src && photoFocus()[String(m['대표 사진']).split('?')[0]];
    const focus = at ? ` data-focus="${at.map(Number).join(' ')}"` : '';
    if (src && isVideoUrl(src))
        return `<video class="photo-fill"${focus} data-src="${escapeHTML(src)}#t=0.1" muted loop playsinline preload="metadata" aria-hidden="true"></video>`;
    const url = src || originalProfileImgUrl(m && m['SOOP ID']);
    return url
        ? `<img class="photo-fill"${focus} src="${escapeHTML(url)}" alt="" loading="lazy"${actOn('error', 'imgRemove', ACT.el)}>`
        : '';
}
// 배포할 때 찾아 둔 얼굴 자리(scripts/photo_focus.py): 경로 → [가로, 세로, 화면비]
let _photoFocus = null;
const photoFocus = () => (_photoFocus = _photoFocus || JSON.parse(document.body.dataset.photoFocus || '{}'));

// 칸보다 넘치는 쪽을 얼굴이 가운데(세로는 가운데보다 조금 위) 오게 자른다. 칸 크기가 바뀌면 다시 맞춘다
const FACE_AT = { x: 0.5, y: 0.42 };
function placeMemberPhoto(el) {
    const { clientWidth: w, clientHeight: h } = el;
    if (!w || !h) return;
    const [x, y, ratio] = el.dataset.focus.split(' ').map(Number);
    const percent = (face, box, full, at) =>
        full - box < 1 ? 50 : Math.max(0, Math.min(100, ((face * full - at * box) / (full - box)) * 100));
    el.style.objectPosition = `${percent(x, w, Math.max(w, h * ratio), FACE_AT.x).toFixed(1)}% ${percent(y, h, Math.max(h, w / ratio), FACE_AT.y).toFixed(1)}%`;
}
const _photoResize = new ResizeObserver(entries => entries.forEach(e => placeMemberPhoto(e.target)));

let _photoLoader = null;
let _photoPlayer = null;
// '동작 줄이기'나 데이터 절약 모드에서는 첫 장면만 보여준다
const _photoStill = () =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches || !!navigator.connection?.saveData;
// 재생을 시작한 뒤에 주소를 넣으면 재생이 취소돼 멈춘 채로 남는다. 두 관찰자 중 무엇이 먼저 불려도 주소를 먼저, 한 번만 넣는다
function loadPhotoVideo(video) {
    if (!video.src) video.src = video.dataset.src;
}
// 영상은 화면에 가까워질 때 받고, 실제로 보이는 것만 모두 같이 돌린다
function watchMemberPhotos(root) {
    _photoLoader =
        _photoLoader ||
        new IntersectionObserver(
            entries =>
                entries.forEach(({ target: video, isIntersecting }) => {
                    if (!isIntersecting) return;
                    loadPhotoVideo(video);
                    _photoLoader.unobserve(video);
                }),
            { rootMargin: '200px' }
        );
    _photoPlayer =
        _photoPlayer ||
        new IntersectionObserver(entries =>
            entries.forEach(({ target: video, isIntersecting }) => {
                if (!isIntersecting || _photoStill()) return video.pause();
                loadPhotoVideo(video);
                video.play()?.catch(() => {});
            })
        );
    root.querySelectorAll('.photo-fill[data-focus]').forEach(el => _photoResize.observe(el));
    root.querySelectorAll('video.photo-fill').forEach(video => {
        if (!video.src) _photoLoader.observe(video);
        _photoPlayer.observe(video);
    });
}

function setTeamLogos(paths) {
    Object.entries(paths).forEach(([name, path]) => {
        const url = storageMediaUrl(path);
        if (url) TeamLogos.map[name] = url;
        else delete TeamLogos.map[name];
    });
}
// 저장해 둔 대학은 바로 쓰고 뒤에서 다시 받는다. 처음 보는 대학이 있을 때만 기다린다.
async function loadTeamLogos(names) {
    const wanted = [
        ...new Set(
            asArray(names)
                .map(n => String(n || '').trim())
                .filter(Boolean)
        ),
    ];
    if (!wanted.length) return;
    let cached = {};
    try {
        cached = JSON.parse(localStorage.getItem(LOGO_CACHE_KEY) || '{}') || {};
    } catch (_) {}
    const known = wanted.filter(n => Object.prototype.hasOwnProperty.call(cached, n));
    setTeamLogos(Object.fromEntries(known.map(n => [n, cached[n]])));
    const ask = wanted.filter(n => !TeamLogos.pending[n]);
    if (ask.length) {
        const request = Api.universityLogos(ask).then(rows => {
            const paths = Object.fromEntries(ask.map(n => [n, '']));
            asArray(rows).forEach(r => {
                if (r && r.name && ask.includes(r.name)) paths[r.name] = r.path || '';
            });
            setTeamLogos(paths);
            try {
                const all = JSON.parse(localStorage.getItem(LOGO_CACHE_KEY) || '{}') || {};
                localStorage.setItem(LOGO_CACHE_KEY, JSON.stringify(Object.assign(all, paths)));
            } catch (_) {}
        });
        ask.forEach(n => {
            TeamLogos.pending[n] = request;
        });
        request.catch(() =>
            ask.forEach(n => {
                if (TeamLogos.pending[n] === request) delete TeamLogos.pending[n];
            })
        );
    }
    const waits = [...new Set(wanted.filter(n => !known.includes(n)).map(n => TeamLogos.pending[n]))];
    try {
        await Promise.all(waits);
    } catch (e) {
        console.warn('대학 로고를 불러오지 못했습니다. 이름 첫 글자 배지로 대신합니다.', e);
    }
}

function teamLogoHtml(teamName, sizePx) {
    const name = String(teamName || '').trim();
    if (!name) return '';
    const fileName = name === '내전' ? '캄몬스타즈' : name;
    const size = sizePx || 16;
    const src = teamLogoSrc(fileName);
    // 로고 목록이 늦게 오면 swapTeamLogoFallbacks가 data-logo-team으로 찾아 바꾼다
    if (!src) {
        const initial = escapeHTML(Array.from(name)[0] || '?');
        return `<span class="team-logo-fallback" data-logo-team="${escapeHTML(name)}" data-logo-size="${size}" style="--logo-size:${size}px">${initial}</span>`;
    }
    // 크기는 변수로만 넘겨 CSS가 !important 없이 줄일 수 있게 한다
    return `<img src="${escapeHTML(src)}" alt="" class="team-logo-icon" loading="lazy" data-logo-size="${size}" style="--logo-size:${size}px"${actOn('error', 'teamLogoFallback', ACT.el, name)}>`;
}

function swapTeamLogoFallbacks(root = document) {
    root.querySelectorAll('.team-logo-fallback[data-logo-team]').forEach(el => {
        const name = el.dataset.logoTeam;
        if (!teamLogoSrc(name === '내전' ? '캄몬스타즈' : name)) return;
        el.outerHTML = teamLogoHtml(name, Number(el.dataset.logoSize) || 16);
    });
}

// staruniv.sql의 tier_ladder·멤버 목록 정렬과 같아야 한다(npm test가 확인한다). ststat의 티어 순서와도 같아야 한다.
// prettier-ignore
const SITE_ORDER = {
    "tiers": ["갓", "킹", "잭", "조커", "스페이드", "0", "1", "2", "3", "4", "5", "6", "7", "8", "베이비"],
    "roles": ["감독", "코치", "선수"]
};
const TIER_ORDER = SITE_ORDER.tiers;
// DB의 '체크'는 아직 티어를 매기지 않은 사람이다
const TIER_UNRANKED = new Set(['체크', '미분류']);

function tierIndex(tier) {
    const idx = TIER_ORDER.indexOf(String(tier));
    return idx === -1 ? TIER_ORDER.length : idx;
}

// EloBoard 값과 티어표 값을 같은 기준으로 비교하려고 한 글자로 맞춘다
function raceCode(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    const upper = raw.toUpperCase();
    if (upper === 'T' || upper === 'TERRAN' || raw === '테란') return 'T';
    if (upper === 'P' || upper === 'PROTOSS' || raw === '프로토스') return 'P';
    if (upper === 'Z' || upper === 'ZERG' || raw === '저그') return 'Z';
    if (upper === 'R' || upper === 'RANDOM' || raw === '랜덤') return 'R';
    return upper;
}

// 화면에 적는 종족 글자. 모르면 '-'
function raceShortLabel(race) {
    return raceCode(race) || '-';
}
// 화면에 보이는 종족 이름. 뱃지 길이가 같게 프로토스는 '토스'로 쓴다(DB 값은 '프로토스')
const RACE_NAMES = { T: '테란', Z: '저그', P: '토스', R: '랜덤' };

function raceBadgeClass(race) {
    const letter = raceShortLabel(race);
    return ['T', 'Z', 'P'].includes(letter) ? ` race-badge race-${letter}` : '';
}

// 종족은 색을 입힌 이름으로 적는다. 좁은 칸(inline)은 한 글자
function raceBadgeHtml(race, extraClass = '', short = false) {
    const code = raceShortLabel(race);
    return `<span class="tag-badge${raceBadgeClass(race)}${extraClass}">${escapeHTML(short ? code : RACE_NAMES[code] || code)}</span>`;
}

// 이름 · 승률 막대 · 'NN% N승 N패' 한 줄(선수분석·프로필). label은 이미 만든 HTML
function rateRowHtml(label, wins, losses) {
    const total = wins + losses;
    const rate = total ? (wins / total) * 100 : 0;
    return `<div class="rate-row">
        <span class="rate-row-name">${label}</span>
        <span class="rate-bar"><span style="width:${rate.toFixed(1)}%"></span></span>
        <span class="rate-row-text">${total ? `<b>${Math.round(rate)}%</b>${wins}승 ${losses}패` : '기록 없음'}</span>
    </div>`;
}

// 표·카드의 선수 이름 + 종족 글자. 종족을 모르면 이름만. badgeAfter면 뱃지를 이름 뒤에 두고, 이름이 잘릴 자리면 뱃지를 뺀다.
function raceNameHtml(race, name, badgeAfter = false) {
    const badge = race ? raceBadgeHtml(race, ' race-inline', true) : '';
    const text = `<span class="race-name-text">${escapeHTML(name)}</span>`;
    return badgeAfter
        ? `<span class="race-name is-after">${text + badge}</span>`
        : `<span class="race-name">${badge + text}</span>`;
}

// 이름이 길어 '티어'를 붙이면 뱃지가 혼자 길어지는 티어. 이름만 적는다
const TIER_NO_SUFFIX = new Set(['스페이드', '베이비']);

function tierLabel(tier) {
    const raw = tier === undefined || tier === null ? '' : String(tier).trim();
    if (!raw || TIER_UNRANKED.has(raw)) return '미분류';
    return TIER_NO_SUFFIX.has(raw) ? raw : `${raw}티어`;
}

// 반(우등·중등·열등) 값 목록은 staruniv.sql class_group 제약과 같아야 한다(npm test가 확인). 어드민 선택지가 이것을 쓴다.
const CLASS_GROUPS = ['우등반', '중등반', '열등반'];

function isActiveMember(m) {
    return !m['퇴단일'] || String(m['퇴단일']).trim() === '';
}

function activeMembersWithSoopId() {
    return SiteData.members.filter(m => isActiveMember(m) && isValidSoopId(m['SOOP ID']));
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

// 'YYYY-MM-DD' → '10월 16일 금요일'(일정 날짜·홈 이번 주 일정)
function dayLabel(dateStr) {
    if (!dateStr) return '';
    const [y, m, d] = dateStr.split('-').map(Number);
    return `${m}월 ${d}일 ${WEEKDAYS[new Date(y, m - 1, d).getDay()]}요일`;
}

// 날짜(기본 오늘)를 YYYY-MM-DD로. 로컬 기준이다. toISOString()은 UTC라 한국 시간 0~9시에 어제가 된다.
function todayStr(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysBetween(startStr, endStr) {
    if (!startStr || !endStr) return null;
    const start = new Date(startStr);
    const end = new Date(endStr);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return null;
    return Math.floor((end - start) / 86400000) + 1;
}

// 뱃지 한 칸에 들어가도록 일수만 적고 기간 범위는 title에 둔다
function memberPeriodHtml(m) {
    const join = m && m['입단일'];
    if (!join) return '';
    const active = isActiveMember(m);
    const end = active ? '현재' : m['퇴단일'] || '-';
    const range = `${String(join).replace(/-/g, '.')} ~ ${String(end).replace(/-/g, '.')}`;
    const days = daysBetween(join, active ? todayStr() : m['퇴단일'] || null);
    const text = days === null ? range : `${formatNum(days)}일${active ? '째' : ''}`;
    return `<span title="활동기간 ${escapeHTML(range)}">${escapeHTML(text)}</span>`;
}

// 실제 youtube.com / youtu.be 주소일 때만 주소를 준다. "@핸들"은 채널 주소로 바꾼다.
function memberYoutubeUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    if (/^@[\w.\-]+$/.test(raw)) return 'https://www.youtube.com/' + raw;
    try {
        const url = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
        const host = url.hostname.toLowerCase().replace(/^(www|m)\./, '');
        if (host !== 'youtube.com' && host !== 'youtu.be') return '';
        url.protocol = 'https:';
        return url.href;
    } catch (e) {
        return '';
    }
}

// 숲 다시보기(vod.sooplive·옛 afreecatv) 주소에서 VOD 번호만 꺼낸다(연혁·추천영상 공용). 모르는 주소면 ''
function soopVodNoFromUrl(url) {
    const m = String(url || '').match(/vod\.(?:sooplive\.(?:co\.kr|com)|afreecatv\.com)\/player\/(\d{1,20})/);
    return m ? m[1] : '';
}

// onclickFn은 함수 이름이나 [함수 이름, 이름 앞에 넘길 값…]. side는 오른쪽 글자(기본은 티어, ''면 비움)
function avatarSelectItemHtml(idPrefix, name, soopId, onclickFn, member, side) {
    const [fn, ...lead] = [].concat(onclickFn);
    const tierText = side ?? tierLabel((member || {})['티어']);
    return `<div class="avatar-select-item" id="${idPrefix}${escapeHTML(name)}" role="button" tabindex="0"${act(fn, ...lead, name)}>
                            ${soopId ? avatarHtml(soopId, 'avatar-select-photo') : ''}
                            <span class="avatar-select-name">${escapeHTML(name)}</span>
                            <span class="avatar-select-live" data-soop-id="${escapeHTML(soopId || '')}" hidden></span>
                            <span class="avatar-select-tier">${escapeHTML(tierText)}</span>
                        </div>`;
}

function avatarSelectAllItemHtml(id, action, countText) {
    return `<div class="avatar-select-item avatar-select-all active" id="${id}" role="button" tabindex="0"${action}>
                            <span class="avatar-select-name">전체</span>
                            <span class="avatar-select-tier">${escapeHTML(countText || '')}</span>
                       </div>`;
}

// '전체' 칸은 가로 스크롤과 같이 흘러가지 않도록 스크롤 영역 밖에 둔다
function renderAvatarBar(listId, allItemHtml, itemsHtml) {
    const list = document.getElementById(listId);
    if (!list) return;
    avatarBarTools(list).innerHTML = allItemHtml;
    list.innerHTML = itemsHtml;
    attachBarScroll(list.parentElement);
}

// 폰에서는 줄 대신 지금 고른 항목을 적은 선택칸(.bar-pick)만 보이고, 누르면 항목이 아래로 모두 펼쳐진다.
function attachBarPick(bar) {
    const panel = bar.querySelector('.bar-panel');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bar-pick';
    bar.prepend(btn);

    const open = on => {
        bar.classList.toggle('is-open', on);
        btn.setAttribute('aria-expanded', String(on));
    };
    const update = () => {
        const active = panel.querySelector('.active');
        const html = `${active ? active.innerHTML : ''}${chevronDownSvg(16)}`;
        if (btn._html !== html) btn.innerHTML = btn._html = html;
    };
    btn.addEventListener('click', () => open(!bar.classList.contains('is-open')));
    panel.addEventListener('click', e => {
        // '이전 멤버'처럼 목록을 더 펼치는 칸은 고른 게 아니다
        const item = e.target.closest('.avatar-select-item, .tier-bar-item');
        if (item && !item.querySelector('.chevron-rotatable')) open(false);
    });
    document.addEventListener('click', e => {
        if (!bar.contains(e.target)) open(false);
    });
    bar.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !bar.classList.contains('is-open')) return;
        open(false);
        btn.focus();
    });
    new MutationObserver(update).observe(panel, { childList: true, subtree: true, attributeFilter: ['class'] });
    open(false);
    update();
}

// 가로 바는 마우스로 끌어 넘긴다. 5px 넘게 끌었으면 뗄 때의 클릭은 버린다.
function attachBarScroll(el) {
    if (!el || el._barScroll) return;
    const bar = el.closest('.avatar-bar, .tier-bar');
    if (!bar) return;
    el._barScroll = true;
    attachBarPick(bar);

    const update = () => bar.classList.toggle('is-scrollable', el.scrollWidth - el.clientWidth > 1);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(update).observe(el);
    else window.addEventListener('resize', update);
    new MutationObserver(update).observe(el, { childList: true, subtree: true });

    let startX = 0,
        startLeft = 0,
        moved = false,
        id = null;
    el.addEventListener('pointerdown', e => {
        if (e.pointerType !== 'mouse' || e.button !== 0 || !bar.classList.contains('is-scrollable')) return;
        id = e.pointerId;
        startX = e.clientX;
        startLeft = el.scrollLeft;
        moved = false;
    });
    el.addEventListener('pointermove', e => {
        if (e.pointerId !== id) return;
        const dx = e.clientX - startX;
        if (!moved && Math.abs(dx) < 5) return;
        if (!moved) {
            moved = true;
            el.setPointerCapture(id);
            bar.classList.add('is-dragging');
        }
        el.scrollLeft = startLeft - dx;
    });
    const end = e => {
        if (e.pointerId !== id) return;
        id = null;
        bar.classList.remove('is-dragging');
        if (moved) el._dragged = true;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener(
        'click',
        e => {
            if (!el._dragged) return;
            el._dragged = false;
            e.preventDefault();
            e.stopPropagation();
        },
        true
    );
    el.addEventListener('dragstart', e => e.preventDefault());
    update();
}

// 바가 position:sticky라 offsetLeft는 고정 칸 폭만큼 어긋난다. 목록 기준 좌표를 직접 구한다.
function centerBarItem(item) {
    if (!item) return;
    const bar = item.closest('.avatar-bar, .tier-bar');
    const list =
        item.closest('.avatar-selector-scroll, .tier-bar-list, .sub-tabs') ||
        (bar && bar.querySelector('.avatar-selector-scroll, .tier-bar-list'));
    if (!list || list.scrollWidth <= list.clientWidth) return;
    let left = 0;
    if (list.contains(item)) {
        const listRect = list.getBoundingClientRect();
        const itemRect = item.getBoundingClientRect();
        const itemLeft = itemRect.left - listRect.left + list.scrollLeft;
        left = itemLeft - (list.clientWidth - itemRect.width) / 2;
        left = Math.max(0, Math.min(left, list.scrollWidth - list.clientWidth));
    }
    if (Math.abs(left - list.scrollLeft) < 1) return;
    list.scrollTo({ left, behavior: 'smooth' });
}

function avatarBarTools(list) {
    const scroll = list.parentElement;
    const parent = scroll.parentElement;
    if (parent && parent.classList.contains('bar-panel')) {
        return parent.querySelector('.avatar-bar-tools');
    }
    const bar = document.createElement('div');
    bar.className = 'avatar-bar';
    const tools = document.createElement('div');
    tools.className = 'avatar-bar-tools';
    const panel = document.createElement('div');
    panel.className = 'bar-panel';
    scroll.replaceWith(bar);
    bar.appendChild(panel);
    panel.append(tools, scroll);
    return tools;
}

// '전체'는 목록 밖에 있어 바 전체에서 active를 지운다
function setActiveAvatarItem(listId, activeEl) {
    const list = document.getElementById(listId);
    const scope = list && (list.closest('.avatar-bar') || list);
    if (scope) scope.querySelectorAll('.avatar-select-item').forEach(el => el.classList.remove('active'));
    if (activeEl) activeEl.classList.add('active');
    centerBarItem(activeEl);
}

// 얇은 줄에는 스크롤바 자리가 없어 넘치는 쪽 끝을 흐리게 한다. CSS는 스크롤 위치를 몰라 클래스로 알린다.
function attachEdgeFade(el) {
    if (!el) return null;
    if (el._edgeFadeUpdate) return el._edgeFadeUpdate;

    const update = () => {
        const max = el.scrollWidth - el.clientWidth;
        // 배율 소수점 오차로 끝에 닿아도 1px쯤 남는다
        el.classList.toggle('is-fade-start', el.scrollLeft > 1);
        el.classList.toggle('is-fade-end', max > 1 && el.scrollLeft < max - 1);
    };
    el.addEventListener('scroll', update, { passive: true });

    // 숨은 탭 안의 줄은 폭이 0이라, 처음 보일 때를 잡으려면 ResizeObserver가 필요하다
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(update).observe(el);
    else window.addEventListener('resize', update);

    el._edgeFadeUpdate = update;
    update();
    return update;
}

function initEdgeFades(root) {
    (root || document).querySelectorAll('.tab-scroll').forEach(attachEdgeFade);
}

// =====================================================================
// 5. 방송통계 데이터
// =====================================================================
const SynergyState = {
    data: null,
    updatedAt: '',
    month: '', // ''이면 가장 최근 달
    statDate: '', // 그달 1일부터 이날까지의 누적
    failed: false,
    loading: false,
    metric: 'balloons',
};

function formatSecondsToHM(sec) {
    sec = sec || 0;
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return `${formatNum(h)}시간 ${m}분`; // 합계는 1만 시간을 넘는다
}

// toLocaleString('ko-KR')은 첫 호출에 수십 ms 멈춰서 정수는 직접 쉼표를 넣는다
function formatNum(value) {
    const n = Number(value) || 0;
    if (!Number.isSafeInteger(n)) return n.toLocaleString('ko-KR');
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatCount(value, unit) {
    return formatNum(value || 0) + unit;
}
// 뷰어십(시청자 수 × 방송 초)을 시간으로. 통계 페이지와 선수 창이 같이 쓴다
function formatViewershipHours(seconds) {
    return formatCount(Math.round(seconds / 3600), '시간');
}

function formatSponsorRecord(wins, losses) {
    wins = wins || 0;
    losses = losses || 0;
    const total = wins + losses;
    const rate = total > 0 ? ((wins / total) * 100).toFixed(1) : '0.0';
    return `${wins}승 ${losses}패 (${rate}%)`;
}

// =====================================================================
// 6. 선수 프로필 화면 (partials/profile_page.html) - 멤버 페이지와 티어표 현황판
// =====================================================================
// p: { name, sub, member, back, facts: [[이름, 값]], period, eloId, recordName, youtube, activity, notices, close }
// 소속 전적(recordName)·공지(notices)가 없으면 그 카드를 숨긴다. 주소는 부르는 쪽이 바꾼다.
// activity(): 이번 달 방송통계 한 줄(없으면 null), notices(): 공지 줄 HTML. 둘 다 Promise를 돌려준다.
let _profileSeq = 0;
let _profileClose = null;
function isProfileOpen() {
    return isVisible(document.getElementById('profile-view'));
}
// 프로필을 열면 목록이 숨어 스크롤이 맨 위로 가므로, 닫을 때 보던 자리로 되돌린다.
// 뒤로가기는 브라우저도 기억한 자리로 옮기는데 그 시점이 이 뒤라, 다음 화면에서 한 번 더 맞춘다
let _profileReturnY = 0;
function closeProfilePage() {
    _profileSeq++;
    if (!isProfileOpen()) return;
    setVisible(document.getElementById('profile-view'), false);
    const toList = () => window.scrollTo({ top: _profileReturnY, behavior: 'instant' });
    toList();
    requestAnimationFrame(() => isProfileOpen() || toList());
}
// '멤버' 단추: 화면을 닫고 주소에서도 뺀다
function leaveProfilePage() {
    closeProfilePage();
    _profileClose?.();
}
function openProfilePage(p) {
    if (!isProfileOpen()) _profileReturnY = window.scrollY;
    const seq = ++_profileSeq;
    const el = id => document.getElementById(`mp-${id}`);
    const current = () => seq === _profileSeq;
    _profileClose = p.close;
    el('back').textContent = p.back;
    el('name').textContent = p.name;
    el('sub').textContent = p.sub.filter(Boolean).join(' · ');

    // 등록한 사진이 없으면 작은 프로필 사진을 크게 늘리지 않고 얼굴 원으로 보여준다
    const plain = !memberPhotoUrl(p.member);
    el('hero').classList.toggle('is-plain', plain);
    el('photo').innerHTML = plain ? profileAvatarInnerHtml(p.member['SOOP ID']) : memberPhotoHtml(p.member);
    watchMemberPhotos(el('photo'));

    el('info-body').innerHTML = p.facts
        .map(([label, value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value || '-')}</dd></div>`)
        .join('');
    el('period').hidden = !p.period;
    el('period').textContent = p.period || '';

    _profileSoopId = p.member['SOOP ID'];
    renderProfileAwards();

    // href 없는 a에는 target·rel을 둘 수 없다
    const setLink = (id, url, external) => {
        const a = el(id);
        a.hidden = !url;
        ['href', 'target', 'rel'].forEach(k => a.removeAttribute(k));
        if (url) Object.assign(a, external ? { href: url, target: '_blank', rel: 'noopener' } : { href: url });
    };
    // 이 입단 때 쓴 ELO ID로만 간다. 같은 사람의 다른 계정이 섞이지 않게 티어표 메인 계정으로 대신 가지 않는다.
    // 어드민에서 티어표 '선수분석' 서브탭을 숨겼으면 바로가기도 숨긴다(관리자 화면은 그대로 보인다).
    const eloId = String(p.eloId ?? '').trim();
    const analysisHidden =
        runtimeSubtabConfig('tier').hidden.includes('analysis') && !document.body.classList.contains('admin-mode');
    setLink(
        'analysis-link',
        /^\d+$/.test(eloId) && !analysisHidden ? 'tier/?view=analysis&p=' + encodeURIComponent(eloId) : ''
    );
    const soopId = String(p.member['SOOP ID'] || '').trim();
    setLink(
        'station-link',
        isValidSoopId(soopId) ? 'https://www.sooplive.com/station/' + encodeURIComponent(soopId) : '',
        true
    );
    setLink('youtube-link', memberYoutubeUrl(p.youtube), true);

    // 이번 달 방송. 늦게 온 이전 선수의 값은 버리고, 기록이 없으면 '-'로 둔다.
    const showActivity = entry => {
        // 달이 막 바뀌어 새 달 집계가 아직 없으면 지난달 값이 오므로, 값이 나온 달을 적는다
        el('month').textContent = Number(String(entry?.stat_date || todayStr()).slice(5, 7));
        const values = entry
            ? [
                  formatCount(entry.balloons, '개'),
                  formatSecondsToHM(entry.broadcast_seconds),
                  formatCount(entry.cumulative_viewers, '명'),
                  // 집계 시작 전 달은 null
                  entry.viewership_seconds == null ? '-' : formatViewershipHours(Number(entry.viewership_seconds)),
                  formatSponsorRecord(entry.sponsor_wins, entry.sponsor_losses),
              ]
            : ['-', '-', '-', '-', '-'];
        ['balloons', 'broadcast-hours', 'viewers', 'viewership', 'sponsor-record'].forEach((id, i) => {
            el(id).textContent = values[i];
        });
    };
    showActivity(null);
    el('activity-status').textContent = '';
    Promise.resolve()
        .then(p.activity)
        .then(entry => current() && showActivity(entry))
        .catch(err => {
            console.error(err);
            if (current()) el('activity-status').textContent = '불러오지 못했습니다';
        });

    el('records').hidden = !p.recordName;
    setLink('records-link', p.recordName ? 'records/?view=solo&member=' + encodeURIComponent(p.recordName) : '');
    if (p.recordName) {
        showProfileRecords(null);
        loadSiteData(['records']).then(() => current() && showProfileRecords(findPlayerStats(p.recordName)));
    }

    el('notices').hidden = !p.notices;
    setLink('notices-link', p.notices ? 'members/?view=news&member=' + encodeURIComponent(p.name) : '');
    if (p.notices) {
        el('notice-list').innerHTML = emptyStateHtml('불러오는 중');
        p.notices()
            .catch(() => emptyStateHtml('글을 불러오지 못했습니다'))
            .then(html => {
                if (current()) el('notice-list').innerHTML = html || emptyStateHtml('작성된 글이 없습니다');
            });
    }

    setVisible(document.getElementById('profile-view'), true);
    window.scrollTo({ top: 0, behavior: 'instant' });
    el('name').focus({ preventScroll: true });
}

// 종족 옆 이달의 학생·코치 트로피. 여러 번 받아도 하나에 횟수만 붙인다. 마우스를 대거나 누르면 받은 달이 도움말 상자로 뜬다.
// 관리자 멤버 화면에서 적는다(site_config.nav의 awards: [{ month: 'YYYY-MM', student, coach }], 값은 SOOP ID)
const AWARD_LABELS = { student: '이달의 학생', coach: '이달의 코치' };
let _profileSoopId = '';
function renderProfileAwards() {
    const id = String(_profileSoopId || '').toLowerCase();
    const box = document.getElementById('mp-awards');
    box.innerHTML = Object.entries(AWARD_LABELS)
        .map(([kind, label]) => {
            const months = (SiteRuntimeConfig.awards || [])
                .filter(a => id && String(a[kind] || '').toLowerCase() === id)
                .map(a => a.month)
                .sort();
            if (!months.length) return '';
            // 최근 해부터 한 줄씩: ['2026년', '10월, 11월']
            const rows = [...new Set(months.map(month => month.slice(0, 4)))].reverse().map(year => [
                `${year}년`,
                months
                    .filter(month => month.startsWith(year))
                    .map(month => `${Number(month.slice(5))}월`)
                    .join(', '),
            ]);
            const count = months.length > 1 ? months.length : '';
            const help = JSON.stringify({ title: count ? `${label} ${count}회` : label, rows });
            return `<button type="button" class="help-btn profile-award" id="mp-award-${kind}" aria-expanded="false" aria-label="${label} ${rows.map(row => row.join(' ')).join(', ')}" data-help="${escapeHTML(help)}"${act('toggleHelp', ACT.el)}><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0zM7 5.5H4V7a3 3 0 0 0 3.2 3M17 5.5h3V7a3 3 0 0 1-3.2 3M12 14v3.5M8.5 20h7M10 20l.5-2.5h3l.5 2.5"/></svg>${count}</button>`;
        })
        .join('');
    box.querySelectorAll('button').forEach(button => {
        button.onpointerenter = e => {
            if (e.pointerType === 'mouse' && button.getAttribute('aria-expanded') === 'false') toggleHelp(button);
        };
        button.onpointerleave = e => {
            if (e.pointerType === 'mouse') closeAllHelp();
        };
    });
}
// 프로필을 연 뒤에 새 설정이 와도 맞춘다
document.addEventListener('site:config', () => {
    if (document.getElementById('mp-awards')) renderProfileAwards();
});

// 큰 승률은 대회 + 대학만 센다(개인 전적 화면의 합계와 같다). 경기 수가 훨씬 많은 미니·CK를 섞으면 대회 성적이 묻힌다.
function showProfileRecords(stats) {
    const count = keys =>
        keys.reduce(
            ([w, l], key) => [w + (stats?.[`${key} 전적`]?.wins || 0), l + (stats?.[`${key} 전적`]?.losses || 0)],
            [0, 0]
        );
    const [wins, losses] = count(['대회', '대학']);
    const total = wins + losses;
    const rate = total ? (wins / total) * 100 : 0;
    document.getElementById('mp-rate').textContent = total ? `${rate.toFixed(1)}%` : '-';
    document.getElementById('mp-wl').textContent = stats
        ? `대회+대학 ${total ? `${wins}승 ${losses}패` : '기록 없음'}`
        : '';
    document.getElementById('mp-rate-bar').style.width = `${rate.toFixed(1)}%`;
    document.getElementById('mp-format-rates').innerHTML = ['대회', '대학', '미니', 'CK']
        .map(format => rateRowHtml(format, ...count([format])))
        .join('');
}

function formatKstDateTime(value, includeTime) {
    if (!value) return '';
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) return String(value).slice(0, includeTime ? 19 : 10);
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        ...(includeTime ? { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' } : {}),
    })
        .formatToParts(parsed)
        .reduce((out, part) => {
            if (part.type !== 'literal') out[part.type] = part.value;
            return out;
        }, {});
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    return includeTime ? `${date} ${parts.hour}:${parts.minute}:${parts.second} KST` : date;
}

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// 하루치 행은 월 누적이라 각 달의 마지막 날짜가 그달 최종 기록이다
let _synergyMonthsRequest = null;
let _synergyMonthsExpiresAt = 0;
const STATS_LATEST_CACHE_MS = 5 * 60 * 1000;
const STATS_HISTORY_CACHE_MS = 60 * 60 * 1000;
function fetchSynergyMonths() {
    if (_synergyMonthsRequest && Date.now() < _synergyMonthsExpiresAt) return _synergyMonthsRequest;
    _synergyMonthsExpiresAt = Infinity; // 진행 중인 요청도 공유한다
    _synergyMonthsRequest = (async () => {
        const rows = await Api.statsDates();
        const months = [];
        rows.forEach(r => {
            const date = String((r && r.stat_date) || '');
            if (date && (!months.length || months[months.length - 1].month !== date.slice(0, 7))) {
                months.push({ month: date.slice(0, 7), date });
            }
        });
        _synergyMonthsExpiresAt = Date.now() + STATS_LATEST_CACHE_MS;
        return months;
    })();
    _synergyMonthsRequest.catch(() => {
        _synergyMonthsRequest = null;
    });
    return _synergyMonthsRequest;
}

// 월 결산은 말일 기준이다
function memberAtMonthEnd(m, month) {
    const joined = String(m['입단일'] || '').trim() || '0000-00-00';
    const left = String(m['퇴단일'] || '').trim() || '9999-99-99';
    return joined.slice(0, 7) <= month && left.slice(0, 7) > month;
}

// fetchSynergyResult는 상태를 바꾸지 않는다. 늦게 온 응답이 덮지 않게 부르는 쪽이 확인 후 적용한다.
const _synergyRequests = new Map();
function isSynergyResultFresh(month = '') {
    const entry = _synergyRequests.get(month);
    return !!entry && Date.now() < entry.expiresAt;
}
function fetchSynergyData(month = '') {
    return fetchSynergyResult(month).then(
        result => applySynergyResult(month, result),
        err => {
            SynergyState.failed = true;
            throw err;
        }
    );
}

function fetchSynergyResult(month = '') {
    if (isSynergyResultFresh(month)) {
        const entry = _synergyRequests.get(month);
        _synergyRequests.delete(month);
        _synergyRequests.set(month, entry);
        return entry.request;
    }

    const request = (async () => {
        // 재입단으로 같은 SOOP ID 기록이 여럿일 수 있어 활동 중 → 입단일이 늦은 기록 순으로 고른다
        const joinedAt = m => String(m['입단일'] || '').trim();
        const better = (a, b) =>
            !month && isActiveMember(a) !== isActiveMember(b) ? isActiveMember(a) : joinedAt(a) > joinedAt(b);
        const idToMember = new Map();
        SiteData.members.forEach(m => {
            const originalId = String(m['SOOP ID'] || '').trim();
            const soopId = originalId.toLowerCase();
            if (!soopId) return;
            if (month && !memberAtMonthEnd(m, month)) {
                if (!idToMember.has(soopId)) idToMember.set(soopId, null);
                return;
            }
            const prev = idToMember.get(soopId);
            if (!prev || better(m, prev)) idToMember.set(soopId, m);
        });
        const memberIds = [...idToMember.values()]
            .filter(Boolean)
            .map(m => String(m['SOOP ID'] || '').trim())
            .filter(Boolean);
        if (!memberIds.length) throw new Error('조회할 StarUniv 선수 ID가 없습니다');

        // 최근 달은 날짜 목록을 기다리지 않고 한 번에 받고, 실패하면 달 목록 경로로 받는다
        let latestDate = '';
        let rows = null;
        if (!month) {
            try {
                rows = await Api.statsLatest(memberIds);
                latestDate = rows.length ? String(rows[0].stat_date || '') : '';
            } catch (_) {
                /* 아래 경로로 받는다 */
            }
            if (!latestDate) rows = null;
        }
        if (!rows) {
            const months = await fetchSynergyMonths();
            const found = month ? months.find(m => m.month === month) : months[0];
            if (month && !found) throw new Error(`${month} 방송통계가 없습니다`);
            latestDate = found && found.date ? String(found.date) : '';
            if (!latestDate) throw new Error('사용 가능한 방송통계 날짜가 없습니다');
            rows = await Api.stats(latestDate, memberIds);
        }
        if (!rows.length) throw new Error(`${latestDate} 방송통계 데이터가 없습니다`);

        const data = rows
            .map(row => {
                const soopId = String((row && row.soop_id) || '')
                    .trim()
                    .toLowerCase();
                const ours = idToMember.get(soopId);
                if (!ours) return null;
                return {
                    id: row.soop_id,
                    stat_date: row.stat_date,
                    nickname: row.nickname,
                    balloons: Number(row.balloons || 0),
                    broadcast_seconds: Number(row.broadcast_seconds || 0),
                    cumulative_viewers: Number(row.cumulative_viewers || 0),
                    // 집계 시작 전 날짜는 null이라 0과 구분한다
                    viewership_seconds: row.viewership_seconds == null ? null : Number(row.viewership_seconds),
                    sponsor_wins: Number(row.sponsor_wins || 0),
                    sponsor_losses: Number(row.sponsor_losses || 0),
                    ourMember: ours,
                    active: month ? true : isActiveMember(ours),
                };
            })
            .filter(Boolean);

        const latestUpdated = rows.reduce((acc, row) => {
            const value = String(row.updated_at || '');
            return value > acc ? value : acc;
        }, '');
        return { data, statDate: latestDate, updatedAt: latestUpdated || latestDate };
    })();

    const entry = { request, expiresAt: Infinity };
    _synergyRequests.delete(month);
    _synergyRequests.set(month, entry);
    request.then(
        () => {
            entry.expiresAt = Date.now() + (month ? STATS_HISTORY_CACHE_MS : STATS_LATEST_CACHE_MS);
            // 최근 32개월만 두고, 진행 중인 요청은 지우지 않는다
            for (const [key, value] of _synergyRequests) {
                if (_synergyRequests.size <= 32) break;
                if (value.expiresAt !== Infinity) _synergyRequests.delete(key);
            }
        },
        () => {
            if (_synergyRequests.get(month) === entry) _synergyRequests.delete(month);
        }
    );
    return request;
}

function applySynergyResult(month, result) {
    SynergyState.month = month;
    SynergyState.data = result.data;
    SynergyState.statDate = result.statDate;
    SynergyState.updatedAt = result.updatedAt;
    SynergyState.failed = false;
    return SynergyState.data;
}

// =====================================================================
// 7. 페이지 상태(URL 쿼리) / 페이지 시작
// =====================================================================

// 페이지 안 상태를 쿼리에 반영한다. 뒤로·앞으로 복원 중에는 앞으로가기 기록이 지워지지 않게 replaceState를 쓴다.
const PageState = {
    restoring: false,
    // replace: 방문 기록을 늘리지 않는다(달을 넘기는 것처럼 여러 번 이어 누르는 것)
    update(params, replace = false) {
        const qs = new URLSearchParams();
        Object.entries(params || {}).forEach(([k, v]) => {
            if (v) qs.set(k, v);
        });
        const qsStr = qs.toString();
        const url = location.pathname + (qsStr ? '?' + qsStr : '');
        if (url === location.pathname + location.search) return;
        if (this.restoring || replace) history.replaceState(null, '', url);
        else history.pushState(null, '', url);
    },
    bindRestore(restore) {
        const run = () => {
            this.restoring = true;
            try {
                restore(new URLSearchParams(location.search));
            } finally {
                this.restoring = false;
            }
        };
        window.addEventListener('popstate', run);
        run();
    },
};

// ---------------------------------------------------------------------------
// 메뉴·서브탭 표시 설정(site_config.nav)
// ---------------------------------------------------------------------------
// 실패하면 메뉴가 사라지지 않도록 HTML 기본 상태를 그대로 둔다.
let SiteRuntimeConfig = {};
function runtimePageId() {
    return (
        document.body.dataset.adminPage ||
        document.querySelector('.page-section.active')?.id?.replace(/^page-/, '') ||
        location.pathname.split('/').filter(Boolean).pop() ||
        'home'
    );
}
function runtimeSubtabConfig(pageId, fallbackDefault) {
    const raw = SiteRuntimeConfig?.subtabs?.[pageId] || {};
    return {
        hidden: Array.isArray(raw.hidden) ? raw.hidden.map(String) : [],
        default: String(raw.default || fallbackDefault || ''),
    };
}
function runtimeDefaultSubtab(pageId, fallbackDefault) {
    return runtimeSubtabConfig(pageId, fallbackDefault).default || fallbackDefault;
}
function publicSubtabKey(id) {
    return id.replace(/^tab-(?:member-|tools-|video-|tier-|stats-)?/, '');
}

// 요청을 기다리지 않도록 마지막 값을 기억해 두고 바로 쓴다. 관리자 화면은 늘 최신 값을 쓴다.
const NAV_CACHE_KEY = 'staruniv-nav-config';
async function fetchNavConfig() {
    const data = await Api.navConfig();
    try {
        localStorage.setItem(NAV_CACHE_KEY, JSON.stringify(data));
    } catch (_) {}
    return data;
}

// 설정 응답 전에도 runtimeDefaultSubtab이 기억해 둔 값을 읽게 한다
function seedRuntimeConfigFromCache() {
    if (document.body.classList.contains('admin-mode') || Object.keys(SiteRuntimeConfig).length) return;
    const cached = cachedNavConfig();
    if (cached) SiteRuntimeConfig = cached;
}
// 브라우저에 기억해 둔 값, 없으면 빌드가 넣은 <meta name="nav-config">
function cachedNavConfig() {
    if (document.body.classList.contains('admin-mode')) return null;
    for (const read of [
        () => localStorage.getItem(NAV_CACHE_KEY),
        () => document.querySelector('meta[name="nav-config"]')?.content,
    ]) {
        try {
            const value = JSON.parse(read() || 'null');
            if (value && typeof value === 'object') return value;
        } catch (_) {}
    }
    return null;
}

async function applyNavVisibility() {
    const cached = cachedNavConfig();
    const fresh = fetchNavConfig();
    if (cached) {
        applyNavConfig(cached);
        fresh
            .then(data => {
                if (JSON.stringify(data) !== JSON.stringify(cached)) applyNavConfig(data);
            })
            .catch(e => console.warn('사이트 표시 설정을 새로 받지 못했습니다.', e));
        return;
    }
    let data = null;
    try {
        data = await fresh;
    } catch (e) {
        console.warn('사이트 표시 설정을 불러오지 못했습니다.', e);
    }
    if (data) applyNavConfig(data);
    delete document.documentElement.dataset.navPending;
}

function applyNavConfig(data) {
    try {
        SiteRuntimeConfig = data;

        const isAdmin = document.body.classList.contains('admin-mode');
        const hidden = new Set((Array.isArray(data.hidden) ? data.hidden : []).map(String));
        const order = Array.isArray(data.order) ? data.order.map(String) : [];
        const menu = document.getElementById('mainMenu');
        const navItems = [...document.querySelectorAll('.site-nav .nav-item[data-page]')];
        navItems.forEach(el => {
            const isHidden = hidden.has(el.dataset.page);
            el.hidden = isHidden && !isAdmin;
            el.classList.toggle('admin-config-hidden', isHidden && isAdmin);
        });
        if (menu && order.length) {
            order.forEach(pageId => {
                const el = navItems.find(x => x.dataset.page === pageId);
                if (el) menu.appendChild(el);
            });
        }

        const pageId = runtimePageId();
        const sub = runtimeSubtabConfig(pageId, '');
        document.querySelectorAll('.sub-tabs .sub-tab[id]').forEach(el => {
            const key = publicSubtabKey(el.id);
            const hiddenSub = sub.hidden.includes(key);
            el.hidden = hiddenSub && !isAdmin;
            el.classList.toggle('admin-config-hidden', hiddenSub && isAdmin);
        });

        document.dispatchEvent(new CustomEvent('site:config', { detail: data }));
    } catch (e) {
        console.warn('사이트 표시 설정을 적용하지 못했습니다.', e);
    } finally {
        delete document.documentElement.dataset.navPending;
    }
}

// .section-title은 div·span이라 화면 읽기 프로그램이 제목으로 알도록 role을 단다
function markSectionHeadings(root = document) {
    root.querySelectorAll('.section-title .section-title-label:not([role])').forEach(el => {
        if (el.closest('h1, h2, h3, h4, h5, h6')) return;
        el.setAttribute('role', 'heading');
        el.setAttribute('aria-level', '2');
    });
}

// ----- 이름 검색(티어표·상대전적·선수분석·엔트리·관리자 자동완성 공용) -----
// 초성만 적어도('ㅂㅎㅈ'), 글자를 치는 중이어도('변ㅎ', '벼') 찾는다. 띄어쓰기와 대소문자는 가리지 않는다.
const SEARCH_INITIALS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const searchKey = v =>
    String(v ?? '')
        .toLowerCase()
        .replace(/\s+/g, '');
function searchCharMatches(q, ch, isLast) {
    if (q === ch) return true;
    const code = ch.charCodeAt(0) - 0xac00;
    if (code < 0 || code > 11171) return false;
    const initial = SEARCH_INITIALS.indexOf(q);
    if (initial >= 0) return Math.floor(code / 588) === initial;
    // 마지막 글자는 받침을 아직 안 쳤을 수 있다
    const typed = q.charCodeAt(0) - 0xac00;
    return isLast && typed >= 0 && typed <= 11171 && typed % 28 === 0 && Math.floor(code / 28) === typed / 28;
}
// 0: 앞부분이 맞음, 1: 가운데가 맞음, 2: 안 맞음
function searchRank(words, query) {
    const q = searchKey(query);
    let rank = 2;
    for (const word of words) {
        const w = searchKey(word);
        for (let at = 0; at + q.length <= w.length; at++) {
            let i = 0;
            while (i < q.length && searchCharMatches(q[i], w[at + i], i === q.length - 1)) i++;
            if (i < q.length) continue;
            if (at === 0) return 0;
            rank = 1;
            break;
        }
    }
    return rank;
}

// 화면을 보는 동안만 ms마다 부르고, 다른 탭에 있다가 돌아오면 바로 한 번 부른다.
function refreshWhileVisible(fn, ms) {
    let timer = null;
    const sync = () => {
        clearInterval(timer);
        timer = document.hidden ? null : setInterval(fn, ms);
    };
    document.addEventListener('visibilitychange', () => {
        sync();
        if (!document.hidden) fn();
    });
    sync();
}

// 켜 둔 채 날짜가 바뀌면 '오늘'이 어제로 남으므로, 돌아왔을 때 새로 연다. 편집 중일 수 있는 관리자 화면은 빼고.
function reloadOnNewDay() {
    const day = todayStr();
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && todayStr() !== day && !document.body.classList.contains('admin-mode'))
            location.reload();
    });
}

// 사이트 데이터를 받은 뒤 페이지 초기화를 실행한다.
// opts.siteData: false면 받지 않고 배열이면 그 묶음만(기본 ['members']). SiteData를 쓰는 페이지는 맞춰야 한다.
// opts.logos: 로고가 필요한 대학 이름 목록을 돌려주는 함수. 없으면 첫 글자 배지로 그린다.
function bootPage(init, opts) {
    // opts.prefetch: 설정을 기다리지 않고 바로 시작할 요청. 결과는 조회 함수의 캐시가 들고 있다가 init이 쓴다.
    if (opts && typeof opts.prefetch === 'function') {
        try {
            opts.prefetch();
        } catch (e) {
            console.warn('미리 받기 실패', e);
        }
    }
    // opts.view(params): 기본 탭이 잠깐 보이지 않도록 데이터를 기다리기 전에 탭 모양만 맞춘다
    if (opts && typeof opts.view === 'function') {
        seedRuntimeConfigFromCache();
        try {
            opts.view(new URLSearchParams(location.search));
        } catch (e) {
            console.warn('탭 먼저 맞추기 실패', e);
        }
    }
    delete document.documentElement.dataset.viewPending; // actions.js가 걸어 둔 탭 가림을 푼다
    const siteDataParts =
        opts && opts.siteData === false ? [] : opts && Array.isArray(opts.siteData) ? opts.siteData : ['members'];
    const start = async () => {
        initEdgeFades();
        // 서브탭 기본값을 초기화 전에 확정한다
        await Promise.all([applyNavVisibility(), siteDataParts.length ? loadSiteData(siteDataParts) : null]);
        showSiteDataErrors(siteDataParts);
        // 로고는 본문을 막지 않는다. 처음 보는 대학은 배지로 그렸다가 도착하면 바꾼다.
        const logosReady = opts && typeof opts.logos === 'function' ? loadTeamLogos(opts.logos()) : null;
        safeInit('페이지', init);
        if (logosReady) logosReady.then(() => swapTeamLogoFallbacks());
        markSectionHeadings();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
}

// 물음표 도움말. 카드 안에서 잘리지 않도록 상자는 <body>에 띄운다.
let helpSeq = 0;

// help: 문자열 또는 { title, lead, rows: [[이름, 값], ...], note }. 열 때 textContent로 그린다.
function helpBadgeHtml(help) {
    const uid = `help-${++helpSeq}`;
    const payload = typeof help === 'string' ? { lead: help } : help || {};
    return `<span class="help-pop"><button type="button" class="help-btn" id="${uid}"
            aria-expanded="false" aria-label="설명 보기"
            data-help="${escapeHTML(JSON.stringify(payload))}"${act('toggleHelp', ACT.el)}><i class="i-info" aria-hidden="true"></i></button></span>`;
}

function helpEl(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null && text !== '') el.textContent = text;
    return el;
}

function helpFill(box, raw) {
    let data;
    try {
        data = JSON.parse(raw);
    } catch (e) {
        data = { lead: raw || '' };
    }
    if (!data || typeof data !== 'object') data = { lead: String(raw || '') };
    box.textContent = '';
    if (data.title) box.appendChild(helpEl('div', 'help-head', data.title));
    if (data.lead) box.appendChild(helpEl('p', 'help-lead', data.lead));
    if (Array.isArray(data.rows) && data.rows.length) {
        const dl = helpEl('dl', 'help-rows');
        data.rows.forEach(pair => {
            if (!Array.isArray(pair)) return;
            dl.appendChild(helpEl('dt', null, pair[0]));
            dl.appendChild(helpEl('dd', null, pair[1]));
        });
        box.appendChild(dl);
    }
    if (data.note) box.appendChild(helpEl('p', 'help-note', data.note));
}

function helpBox() {
    let box = document.getElementById('help-floating');
    if (!box) {
        box = document.createElement('div');
        box.id = 'help-floating';
        box.className = 'help-body';
        box.setAttribute('role', 'tooltip');
        box.hidden = true;
        document.body.appendChild(box);
    }
    return box;
}

function closeAllHelp() {
    const box = document.getElementById('help-floating');
    if (box) {
        box.hidden = true;
        box.removeAttribute('data-owner');
    }
    document
        .querySelectorAll('.help-btn[data-help][aria-expanded="true"]')
        .forEach(el => el.setAttribute('aria-expanded', 'false'));
}

function toggleHelp(btn) {
    const box = helpBox();
    const wasOpen = !box.hidden && box.dataset.owner === btn.id;
    closeAllHelp();
    if (wasOpen) return; // 같은 단추를 다시 누르면 닫기만 한다

    helpFill(box, btn.dataset.help || '');
    box.dataset.owner = btn.id;
    box.hidden = false;
    btn.setAttribute('aria-expanded', 'true');

    // 오른쪽으로 삐져나가면 단추 오른쪽 끝에 맞춘다
    const r = btn.getBoundingClientRect();
    box.style.left = '0px';
    box.style.top = '0px';
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const fits = r.left + w <= document.documentElement.clientWidth - 8;
    box.style.left = `${Math.round(Math.max(8, fits ? r.left : r.right - w))}px`;
    const below = r.bottom + 6;
    box.style.top = `${Math.round(below + h > window.innerHeight - 8 && r.top - 6 - h > 8 ? r.top - 6 - h : below)}px`;
}

// 위치를 열 때 한 번만 계산하므로 스크롤·크기 변경에도 닫는다
document.addEventListener('click', e => {
    if (e.target.closest && (e.target.closest('.help-pop') || e.target.closest('#help-floating'))) return;
    closeAllHelp();
});
document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeAllHelp();
});
window.addEventListener('scroll', () => closeAllHelp(), { passive: true });
window.addEventListener('resize', () => closeAllHelp());

// 계산은 ststat 파이프라인이 한다
const RANK_HELP = {
    title: '티어 랭킹',
    lead: '상대의 강함과 경기 중요도까지 반영한 실력 추정치로, 같은 티어 안에서 매긴 순위입니다',
    rows: [
        ['순위 범위', '현재 티어 안에서만 비교'],
        ['계산', '상대가 강할수록 승리 가치가 커짐'],
        ['종족 상성', '종족 간 공통 유불리를 빼고 실력만 비교'],
        ['최근성', '개인 폼 90일 · 티어 간격 540일 반감기'],
        ['승급 반영', '티어 기준선은 당시 티어, 개인 폼은 지금 티어 기준'],
        ['적은 표본', '기록이 적을수록 티어 평균 쪽으로 당겨짐'],
        ['형식 비중', '대회 › 대학 › 미니 › 리그·CK › 스폰'],
        ['예상 승률과의 차이', '랭킹은 기본 실력 순위이며, 엔트리 승률은 별도 모델로 상대 종족과 선택 맵을 반영'],
    ],
    note: "맵이나 상대를 선택해도 랭킹은 바뀌지 않습니다. 최근 1년 10판 미만이거나 휴면이면 '기록 없음'입니다",
};

// '갓티어 · 3위/16명'. 뱃지 줄에 같이 두면 좁은 화면에서 넘쳐서 셋째 줄에 따로 둔다.
function playerRankBadgeHtml(tier, rank, tierTotal) {
    const label = escapeHTML(tierLabel(tier));
    const body = rank && tierTotal ? `${rank}위/${formatNum(Number(tierTotal))}명` : '기록 없음';
    return `<span class="tag-badge rank-badge">${label} · ${body}</span>`;
}

// 사이트 어디서나 '20승 19패' 꼴로 적는다('20-19'와 섞지 않는다)
function winLoseText(win, lose) {
    return `<span class="h2h-win">${win}</span>승 ` + `<span class="h2h-lose">${lose}</span>패`;
}

// ----- 팀 전적 공용(홈 · 전적): st는 { wins, losses } -----
const statTotal = st => st.wins + st.losses;
const rateText = st => (statTotal(st) ? `${Math.round((st.wins / statTotal(st)) * 100)}%` : '-');
const winLossText = st => (statTotal(st) ? winLoseText(st.wins, st.losses) : '기록 없음');
// 승은 파랑, 패는 빨강인 한 줄 막대. 기록이 없으면 빈 막대
const winLossBar = st =>
    `<span class="record-bar${statTotal(st) ? '' : ' is-empty'}" style="--win:${statTotal(st) ? ((st.wins / statTotal(st)) * 100).toFixed(1) : 0}%"></span>`;
const rateClass = st => (!statTotal(st) ? '' : st.wins >= st.losses ? ' is-up' : ' is-down');

// 최신 경기가 앞. 같은 날은 매치 번호, 같은 매치는 나중 라운드가 최신이다
function newestFirst(rows) {
    return rows
        .map((r, i) => [r, i])
        .sort(
            ([a, i], [b, j]) =>
                String(b['날짜']).localeCompare(String(a['날짜'])) ||
                (b['매치 번호'] || 0) - (a['매치 번호'] || 0) ||
                j - i
        )
        .map(([r]) => r);
}

// 맵별 전적 카드(전적 · 선수분석). maps: [맵 이름, 승, 패] 목록, 많이 한 순서로 넘긴다.
const MAP_CARD_STEP = 8; // 한 번에 보여줄 개수(4열 x 2줄)
function mapCardsHtml(maps, shown, moreHandler) {
    return `<div class="h2h-maps">${maps
        .slice(0, shown)
        .map(
            ([name, w, l]) => `
            <div class="h2h-map">
                <span class="h2h-map-name">${escapeHTML(name)}</span>
                <span class="h2h-map-rec">${winLoseText(w, l)}<span class="h2h-rate-sub"> · ${((w / (w + l)) * 100).toFixed(1)}%</span></span>
                <span class="rate-bar"><span style="width:${(w / (w + l)) * 100}%"></span></span>
            </div>`
        )
        .join('')}</div>${
        maps.length > shown
            ? `<div class="news-load-more-wrap h2h-more-wrap">
            <button type="button" class="news-load-more"${act(moreHandler)}>더 보기 ${chevronDownSvg(14)}</button>
        </div>`
            : ''
    }`;
}

function playerBadgesHtml(p) {
    return `${p.r ? raceBadgeHtml(p.r) : ''}${p.t !== undefined && p.t !== '' ? `<span class="tag-badge tier-badge">${escapeHTML(tierLabel(p.t))}</span>` : ''}${p.tm ? `<span class="tag-badge team-badge">${escapeHTML(p.tm)}</span>` : ''}`;
}
// 티어는 순위 뱃지(킹티어 · 18위/18명)가 같이 보여주므로 따로 넣지 않는다
function playerSummaryHtml(p, rec, close = '', opts = {}) {
    return `<div class="player-summary">
        <div class="player-summary-avatar">${avatarHtml(p.s || '', 'player-summary-image')}</div>
        <div class="player-summary-id">
            <div class="player-summary-name">${escapeHTML(p.n)}${helpBadgeHtml(RANK_HELP)}</div>
            <div class="player-summary-badges">${playerBadgesHtml({ ...p, t: '' })}${playerRankBadgeHtml(p.t, opts.rank, opts.tierTotal)}</div>
        </div>
        <div class="player-summary-stats">
            <div class="player-summary-rate">${rec.total ? `${Math.round((rec.win / rec.total) * 1000) / 10}%` : '-'}</div>
            <div class="player-summary-wl">${rec.win}승 ${rec.lose}패</div>
            <div class="player-summary-total">총 전적 ${formatNum(rec.total)}전</div>
        </div>${close}</div>`;
}
function matchPaginationHtml(total, page, size, handler, unit = '경기') {
    const count = Math.max(1, Math.ceil(total / size));
    const cur = Math.min(Math.max(1, page), count);
    const start = Math.floor((cur - 1) / 5) * 5 + 1;
    const end = Math.min(count, start + 4);
    const num = n =>
        `<button type="button" class="match-page${n === cur ? ' active' : ''}"${n === cur ? ' aria-current="page"' : ''}${act(handler, n)}>${n}</button>`;
    const step = (n, label, aria, disabled) =>
        `<button type="button" class="match-page is-edge" aria-label="${aria}"${disabled ? ' disabled' : act(handler, n)}>${label}</button>`;
    return `<nav class="match-pagination" aria-label="페이지">
        <span class="match-pagination-nav">
            ${step(1, '&laquo;', '첫 페이지', cur === 1)}
            ${step(cur - 1, '&lsaquo;', '이전 페이지', cur === 1)}
        </span>
        <span class="match-page-nums">
            ${start > 1 ? `<button type="button" class="match-page is-gap"${act(handler, start - 1)} aria-label="이전 묶음">…</button>` : ''}
            ${Array.from({ length: end - start + 1 }, (_, i) => num(start + i)).join('')}
            ${end < count ? `<button type="button" class="match-page is-gap"${act(handler, end + 1)} aria-label="다음 묶음">…</button>` : ''}
        </span>
        <span class="match-pagination-nav">
            ${step(cur + 1, '&rsaquo;', '다음 페이지', cur === count)}
            ${step(count, '&raquo;', '마지막 페이지', cur === count)}
        </span>
        <span class="match-pagination-info">${cur} / ${count} 페이지 · ${formatNum(total)}${escapeHTML(unit)}</span>
    </nav>`;
}

// ---------------------------------------------------------------------------
// 이미지 저장(엔트리 포스터 · 리캡): canvas에 그리는 공용 부품
// ---------------------------------------------------------------------------
const POSTER_FONT = "'IBM Plex Sans KR', sans-serif";
// 프로필 사진은 다른 도메인이라 CORS가 막히면 null을 돌려 캔버스를 더럽히지 않는다(이니셜 원으로 대신).
function posterLoadImage(url) {
    return new Promise(resolve => {
        if (!url) {
            resolve(null);
            return;
        }
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => resolve(im);
        im.onerror = () => resolve(null);
        im.src = url;
    });
}

// 포스터는 테마와 상관없이 흰 바탕이라 지금 테마가 아니라 :root(라이트) 토큰 값을 읽는다.
let posterPaletteCache = null;
function posterPalette() {
    if (posterPaletteCache) return posterPaletteCache;
    const vars = {};
    for (const sheet of document.styleSheets) {
        let rules;
        try {
            rules = sheet.cssRules;
        } catch (e) {
            continue;
        }
        for (const r of rules) {
            if (r.selectorText !== ':root') continue;
            for (const p of r.style) if (p.startsWith('--')) vars[p] = r.style.getPropertyValue(p).trim();
        }
    }
    const tok = (name, depth = 0) => {
        const v = vars[name] || '';
        const ref = v.match(/^var\((--[\w-]+)\)$/);
        return ref && depth < 5 ? tok(ref[1], depth + 1) : v;
    };
    posterPaletteCache = {
        race: { T: tok('--color-race-t'), Z: tok('--color-race-z'), P: tok('--color-race-p') },
        bg: tok('--color-card'),
        head: tok('--color-photo-bg'),
        headText: '#ffffff',
        headMuted: '#a3afc1', // 어두운 테마의 보조 글자색
        accent: tok('--color-accent'),
        onAccent: tok('--color-on-accent'),
        accentText: tok('--color-accent-text'),
        text: tok('--color-text-main'),
        sub: tok('--color-text-sub'),
        faint: tok('--color-text-faint'),
        empty: tok('--color-icon-faint'),
        stripe: tok('--color-bg-subtle'),
        foot: tok('--color-bg'),
        bar: tok('--color-bar'),
        line: tok('--color-border'),
    };
    return posterPaletteCache;
}

function posterRoundPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
}

// 글자의 실제 잉크 높이를 재어 cy에 세로 가운데를 맞춘다(textBaseline middle은 글꼴에 따라 치우친다).
function posterFillMiddle(ctx, text, x, cy) {
    ctx.textBaseline = 'alphabetic';
    const m = ctx.measureText(text);
    ctx.fillText(text, x, cy + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
}

// 둥근 뱃지. 그린 폭을 돌려준다.
function posterDrawBadge(ctx, text, x, y, h, bg, fg, fixedW) {
    const label = String(text || '');
    if (!label) return 0;
    const fontSize = Math.round(h * 0.6);
    ctx.save();
    ctx.font = `700 ${fontSize}px ${POSTER_FONT}`;
    const w = fixedW || Math.max(h, Math.ceil(ctx.measureText(label).width) + h * 0.7);
    posterRoundPath(ctx, x, y, w, h, h / 2);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    posterFillMiddle(ctx, label, x + w / 2, y + h / 2);
    ctx.restore();
    return w;
}

function posterDrawRaceBadge(ctx, letter, x, y, size) {
    const pal = posterPalette();
    const bg = pal.race[letter];
    if (!bg) return 0;
    return posterDrawBadge(ctx, letter, x, y, size, bg, '#fff', size);
}

function posterInitialColor(name) {
    let h = 0;
    String(name || '?')
        .split('')
        .forEach(c => {
            h = (h * 31 + c.charCodeAt(0)) % 360;
        });
    return `hsl(${h} 45% 42%)`;
}

function posterDrawAvatar(ctx, img, name, x, y, d) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x + d / 2, y + d / 2, d / 2, 0, Math.PI * 2);
    ctx.clip();
    if (img) {
        ctx.drawImage(img, x, y, d, d);
    } else {
        ctx.fillStyle = posterInitialColor(name);
        ctx.fillRect(x, y, d, d);
        ctx.fillStyle = '#fff';
        ctx.font = `700 ${Math.round(d * 0.42)}px ${POSTER_FONT}`;
        ctx.textAlign = 'center';
        posterFillMiddle(ctx, String(name || '?').slice(0, 1), x + d / 2, y + d / 2);
    }
    ctx.restore();
}
