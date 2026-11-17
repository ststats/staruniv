/**
 * 티어표 페이지 - 스타 커뮤니티 전체 명단을 티어별로, 티어 안에서는 종족 순으로 보여준다.
 * (core.js → api.js → 이 파일) 상대전적·분석·엔트리 코드는 그 탭을 열 때 불러온다.
 * 방송 상태는 ststat 서버 수집(live/live_status.mjs)이 1분마다 채우는 api_live를 받아 쓴다(브라우저의 개별 SOOP 호출 없음).
 */

// 수집 주기(1분)보다 자주 받아도 같은 목록이라 egress만 는다. 화면 반영은 최악 약 2분.
const TIER_LIVE_REFRESH_MS = 60 * 1000;

// 티어표에서 빼는 소속. 막는 목록이라 여기 없는 팀은 자동으로 들어온다.
const TIER_HIDDEN_TEAMS = new Set(['휴면']);

// 여기 없는 종족(랜덤 등)은 뒤로 간다.
const TIER_RACE_ORDER = ['테란', '저그', '프로토스'];

const TierState = {
    members: [],
    byId: {}, // soopId(소문자) -> member
    live: {}, // soopId(소문자) -> { id, member, broadNo, title, viewers }
    liveOnly: true,
    query: '', // 검색어(소문자). 있으면 방송중 보기여도 전체에서 찾는다
    visibleThumbs: new Set(),
    thumbObserver: null,
    view: '', // 방송 상태는 list일 때만 갱신
    requestSeq: 0, // 탭·선택 변경 뒤 이전 요청의 화면 갱신을 막는다
    listInit: null,
};

// ---------------------------------------------------------------------------
// 소분류 탭
// ---------------------------------------------------------------------------
const TIER_TABS = {
    list: ['tab-tier-list', 'view-tier-list'],
    board: ['tab-tier-board', 'view-tier-board'],
    h2h: ['tab-tier-h2h', 'view-tier-h2h'],
    analysis: ['tab-tier-analysis', 'view-tier-analysis'],
    entry: ['tab-tier-entry', 'view-tier-entry'],
};

const tierScriptUrls = { ...document.currentScript.dataset };
const tierScriptLoads = new Map();
function loadTierScript(name) {
    if (!tierScriptLoads.has(name)) {
        const script = document.createElement('script');
        script.src = tierScriptUrls[name];
        const pending = new Promise((resolve, reject) => {
            script.onload = resolve;
            script.onerror = () => reject(new Error(`${name} 코드를 불러오지 못했습니다`));
        }).catch(error => {
            script.remove();
            tierScriptLoads.delete(name);
            throw error;
        });
        tierScriptLoads.set(name, pending);
        document.head.appendChild(script);
    }
    return tierScriptLoads.get(name);
}

async function loadTierCode(view) {
    if (view === 'list') return;
    if (view === 'board') return loadTierScript('board');
    await loadTierScript('h2h'); // 분석·엔트리가 상대전적의 선수/기간 처리를 같이 쓴다
    if (view !== 'h2h') await loadTierScript(view);
}

function tierViewKey(view) {
    view = view || runtimeDefaultSubtab('tier', 'list');
    return hasOwn(TIER_TABS, view) ? view : 'list';
}

function tierViewRequest(view) {
    const sequence = ++TierState.requestSeq;
    return () => TierState.view === view && TierState.requestSeq === sequence;
}

function switchTierView(view, restoreParams = null) {
    const key = tierViewKey(view);
    const sequence = ++TierState.requestSeq;
    TierState.view = key;
    closeProfilePage();
    activateTabView(TIER_TABS, key);
    // 복원할 주소는 스냅샷으로 넘긴다. 비동기 초기화가 끝난 뒤 주소를 다시 쓰지 않는다.
    if (!restoreParams) {
        if (key === 'h2h' && typeof h2hSyncUrl === 'function') h2hSyncUrl();
        else if (key === 'analysis' && typeof analysisSyncUrl === 'function') analysisSyncUrl();
        else PageState.update(key === 'list' && runtimeDefaultSubtab('tier', 'list') === 'list' ? {} : { view: key });
    }
    if (key === 'list') safeInit('티어표', enterTierList);
    else
        safeInit('티어 탭', async () => {
            await loadTierCode(key);
            if (TierState.view !== key || TierState.requestSeq !== sequence) return;
            if (key === 'h2h') return h2hEnter(restoreParams);
            if (key === 'analysis') return analysisEnter(restoreParams);
            if (key === 'board') return boardEnter(restoreParams);
            return entryEnsureLoaded();
        });
}

// ---------------------------------------------------------------------------
// 데이터
// ---------------------------------------------------------------------------
// bootPage prefetch에서 시작해 두고 목록을 그릴 때 쓴다. 실패하면 비워서 다음에 다시 받는다.
let _tierMembersRequest = null;
function requestTierMembers() {
    if (!_tierMembersRequest) {
        _tierMembersRequest = Api.tierMembers();
        _tierMembersRequest.catch(() => {
            _tierMembersRequest = null;
        });
    }
    return _tierMembersRequest;
}

// 비었거나 조회에 실패하면 null.
async function fetchTierMembers() {
    try {
        const data = await requestTierMembers();
        const members = asArray(data)
            .map(r => ({
                id: String(r.soop_id || '').trim(),
                nickname: String(r.nickname || '').trim(),
                team: String(r.affiliation || '').trim(),
                tier: r.tier == null ? '' : String(r.tier).trim(),
                race: String(r.race || '').trim(),
                role: String(r.role || '').trim(),
                eloId: r.elo_id == null ? '' : String(r.elo_id),
                // 현황판 프로필 화면 칸(멤버 페이지와 같다). MBTI·유튜브는 캄몬 멤버만 있다
                gender: r.gender || '',
                birthDate: r.birth_date || '',
                mbti: r.mbti || '',
                youtube: r.youtube_url || '',
                memberName: r.member_name || '',
            }))
            .filter(m => isValidSoopId(m.id) && m.nickname && !TIER_HIDDEN_TEAMS.has(m.team));
        return members.length ? members : null;
    } catch (e) {
        console.error('[티어표] Supabase 명단 조회 실패:', e);
        return null;
    }
}

// ---------------------------------------------------------------------------
// 카드
// ---------------------------------------------------------------------------
function tierGroupKey(member) {
    const raw = member.tier === null || member.tier === undefined ? '' : String(member.tier).trim();
    // DB의 '체크'는 아직 티어를 안 매긴 사람이라 미분류로 보낸다.
    if (!raw || TIER_UNRANKED.has(raw)) return '미분류';
    return raw;
}

function tierIdKey(member) {
    return String(member.id).trim().toLowerCase();
}

// 숫자 티어는 "3"만 쓰면 인원수와 헷갈려 "3티어"로 적는다. 이름 있는 티어("갓")는 그대로.
function tierDisplayName(tier) {
    const label = tier === null || tier === undefined ? '' : String(tier);
    return /^\d+$/.test(label) ? `${label}티어` : label;
}

function tierMediaHtml(member, live) {
    const soopId = String(member.id).trim();
    if (!live) return avatarHtml(soopId, 'tier-tile-avatar');
    const fallback = getProfileImgUrl(soopId) || '';
    return `
            <img class="screen-card-img" src="${escapeHTML(liveThumbUrl(live.broadNo))}" alt="" loading="lazy" decoding="async"
                 ${fallback ? actOn('error', 'imgSrc', ACT.el, fallback) : ''}>`;
}

const tierHref = (soopId, live) => `https://${live ? 'play' : 'ch'}.sooplive.co.kr/${encodeURIComponent(soopId)}`;

// 방송 중이면 방송 화면, 아니면 같은 자리 가운데에 얼굴
function tierCardHtml(member) {
    const soopId = String(member.id).trim();
    const live = TierState.live[tierIdKey(member)];
    return `
    <a class="screen-card tier-tile${live ? ' is-live' : ''}${live && !live.isStar ? ' is-offcate' : ''}" data-tier-id="${escapeHTML(tierIdKey(member))}"
       href="${tierHref(soopId, live)}" target="_blank" rel="noopener">
        <span class="screen-card-media">${tierMediaHtml(member, live)}</span>
        <span class="screen-card-body">
            <b class="screen-card-name">${live ? nameAvatarHtml(soopId) : ''}${escapeHTML(member.nickname || soopId)}</b>
            <span class="screen-card-sub">${member.race ? raceBadgeHtml(member.race) : ''}<span>${escapeHTML(member.team)}</span></span>
        </span>
    </a>`;
}

// ---------------------------------------------------------------------------
// 방송 미리보기 (마우스를 올린 방송 중 카드)
// ---------------------------------------------------------------------------
// 마우스가 있는 화면에서만 쓴다(터치는 누르면 바로 방송으로 간다). 스칠 때 뜨지 않게 잠깐 머물러야 뜬다.
const TIER_PEEK_DELAY_MS = 250;
const tierPeekHover = window.matchMedia('(hover: hover) and (pointer: fine)');
const TierPeek = { el: null, card: null, timer: 0, x: 0, y: 0, frame: 0, inside: false, scrollTimer: 0 };
const TIER_PEEK_OFFSET = 16; // 커서가 미리보기를 가리지 않게

function tierPeekEl() {
    if (!TierPeek.el) {
        TierPeek.el = document.createElement('div');
        TierPeek.el.className = 'tier-peek';
        TierPeek.el.setAttribute('aria-hidden', 'true'); // 카드 링크와 같은 내용을 크게 보여 줄 뿐이다
        document.body.appendChild(TierPeek.el);
    }
    return TierPeek.el;
}

function tierPeekHtml(member, live) {
    const elapsed = formatLiveElapsed(live.start);
    return `
        <img class="tier-peek-img" src="${escapeHTML(liveThumbUrl(live.broadNo))}" alt=""${actOn('error', 'imgHide', ACT.el)}>
        <div class="tier-peek-body">
            <b>${escapeHTML(member.nickname || member.id)}</b>
            <div>${escapeHTML(live.title || '')}</div>
            <small>${escapeHTML([`${formatNum(live.viewers)}명`, elapsed && `${elapsed}째`].filter(Boolean).join(' · '))}</small>
        </div>`;
}

// 오른쪽 끝에 닿으면 커서 왼쪽으로 넘기고, 위아래는 화면 안으로 밀어 넣는다.
function tierPeekPlace() {
    TierPeek.frame = 0;
    const el = TierPeek.el;
    if (!el || !el.classList.contains('is-open')) return;
    const w = el.offsetWidth,
        h = el.offsetHeight,
        off = TIER_PEEK_OFFSET,
        pad = 8;
    let left = TierPeek.x + off;
    if (left + w > window.innerWidth - pad) left = TierPeek.x - off - w;
    const top = Math.min(Math.max(pad, TierPeek.y - h / 2), window.innerHeight - h - pad);
    el.style.transform = `translate(${Math.round(Math.max(pad, left))}px, ${Math.round(top)}px)`;
}

function tierPeekShow(card) {
    const key = card.dataset.tierId;
    const live = TierState.live[key];
    const member = TierState.byId[key];
    if (!live || !member) return;
    const el = tierPeekEl();
    el.classList.toggle('is-offcate', !live.isStar);
    el.innerHTML = tierPeekHtml(member, live);
    el.classList.add('is-open');
    tierPeekPlace();
}

function tierPeekHide() {
    clearTimeout(TierPeek.timer);
    TierPeek.card = null;
    if (TierPeek.el) TierPeek.el.classList.remove('is-open');
}

function tierPeekTrack(card) {
    if (card === TierPeek.card) return;
    tierPeekHide();
    if (!card) return;
    TierPeek.card = card;
    TierPeek.timer = setTimeout(() => {
        if (TierPeek.card === card) tierPeekShow(card);
    }, TIER_PEEK_DELAY_MS);
}

function initTierPeek() {
    const root = document.getElementById('tier-root');
    if (!root || !tierPeekHover.matches) return;
    // mouseover만으로는 스크롤·갱신으로 닫힌 뒤 같은 카드 위에서 다시 뜨지 않아 mousemove도 본다.
    const onPointer = e => {
        TierPeek.x = e.clientX;
        TierPeek.y = e.clientY;
        tierPeekTrack(e.target.closest('.tier-tile.is-live'));
        if (TierPeek.el && TierPeek.el.classList.contains('is-open') && !TierPeek.frame) {
            TierPeek.frame = requestAnimationFrame(tierPeekPlace);
        }
    };
    root.addEventListener('mouseover', onPointer);
    root.addEventListener('mousemove', onPointer, { passive: true });
    root.addEventListener('mouseenter', () => {
        TierPeek.inside = true;
    });
    root.addEventListener('mouseleave', () => {
        TierPeek.inside = false;
        tierPeekHide();
    });
    // 스크롤하면 닫고, 멈추면 마우스 아래 카드를 다시 찾는다
    window.addEventListener(
        'scroll',
        () => {
            tierPeekHide();
            clearTimeout(TierPeek.scrollTimer);
            TierPeek.scrollTimer = setTimeout(() => {
                if (!TierPeek.inside) return;
                const under = document.elementFromPoint(TierPeek.x, TierPeek.y);
                tierPeekTrack(under && under.closest('#tier-root .tier-tile.is-live'));
            }, 150);
        },
        { passive: true }
    );
}

// ---------------------------------------------------------------------------
// 그리드
// ---------------------------------------------------------------------------
function tierVisibleMembers() {
    const q = TierState.query;
    if (q) return TierState.members.filter(m => searchRank([m.nickname, m.team, m.id], q) < 2);
    if (!TierState.liveOnly) return TierState.members;
    return TierState.members.filter(m => TierState.live[tierIdKey(m)]);
}

// 한 티어를 종족별 줄로 나눈다. 같은 종족은 방송 중인 사람 먼저
function tierRacesHtml(members) {
    const offline = m => (TierState.live[tierIdKey(m)] ? 0 : 1);
    const byRace = new Map(TIER_RACE_ORDER.map(race => [race, []]));
    members.forEach(m => (byRace.get(m.race) || byRace.set(m.race, []).get(m.race)).push(m));
    return [...byRace.values()]
        .filter(list => list.length)
        .map(list => {
            const cards = list.sort((a, b) => offline(a) - offline(b)).map(tierCardHtml);
            return `<div class="screen-grid">${cards.join('')}</div>`;
        })
        .join('');
}

function renderTierGroups() {
    // 다시 그리면 문서 높이가 바뀌므로 보던 티어의 위치를 먼저 재둔다.
    const anchor = captureTierAnchor();
    const list = tierVisibleMembers();

    const groups = new Map();
    list.forEach(m => {
        const key = tierGroupKey(m);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(m);
    });

    // 모르는 티어 값도 버리지 않고 맨 뒤로 보낸다(tierIndex). 데이터가 어긋나도 사람이 사라지면 안 된다.
    const tiers = Array.from(groups.keys()).sort((a, b) => {
        const diff = tierIndex(a) - tierIndex(b);
        return diff !== 0 ? diff : a.localeCompare(b, 'ko');
    });

    // id는 선택자로 쓰기 편하게 순번이다. count는 지금 보기('방송중'/'전체')에 그려지는 인원.
    const sections = tiers.map((tier, i) => ({
        tier,
        id: `tier-sec-${i}`,
        label: tierDisplayName(tier),
        count: groups.get(tier).length,
    }));

    tierPeekHide();
    document.getElementById('tier-root').innerHTML = sections.length
        ? sections
              .map(
                  sec => `
            <section class="tier-row" id="${sec.id}" aria-labelledby="${sec.id}-name">
                <div class="tier-row-head"><h2 class="tier-row-name" id="${sec.id}-name">${escapeHTML(sec.label)}</h2><span class="title-count">${sec.count}명</span></div>
                <div class="tier-row-races">${tierRacesHtml(groups.get(sec.tier))}</div>
            </section>`
              )
              .join('')
        : `<div class="content-state">${TierState.query ? '찾는 선수가 없습니다' : TierState.liveOnly ? '방송 중인 사람이 없습니다' : '표시할 인원이 없습니다'}</div>`;

    observeTierThumbs();
    syncTierCardHeight();
    tierBar.render(sections);
    restoreTierAnchor(anchor);
    tierBar.highlight();
}

function observeTierThumbs() {
    if (!TierState.thumbObserver) return;
    TierState.thumbObserver.disconnect();
    TierState.visibleThumbs.clear();
    document.querySelectorAll('#tier-root .screen-card-img').forEach(img => TierState.thumbObserver.observe(img));
}

// ---------------------------------------------------------------------------
// 티어 바로가기 줄
// ---------------------------------------------------------------------------
// 화면 위에 붙어 본문을 가려서 높이를 --tier-bar-h로 넘긴다.
const tierBar = {
    sections: [], // [{ id, tier, label, count }] - id는 본문 섹션 요소의 id
    activeId: null,
    jump: null, // 바로가기로 이동한 직후 { id, y } - 스크롤하기 전까지 그 섹션을 강조한다

    get el() {
        return document.getElementById('tier-bar');
    },

    // 숨은 탭에서는 높이·강조를 건드리지 않는다
    get shown() {
        return !!(this.el && this.el.offsetParent);
    },

    render(sections) {
        this.sections = sections;
        const list = this.el.querySelector('.tier-bar-list');
        list.innerHTML = sections
            .map(
                sec =>
                    `<button type="button" class="tier-bar-item" data-target="${sec.id}">${escapeHTML(sec.label)}<span class="tier-bar-count">${sec.count}</span></button>`
            )
            .join('');
        this.activeId = null;
        attachBarScroll(list);
        this.syncHeight();
    },

    syncHeight() {
        if (!this.shown) return;
        document.documentElement.style.setProperty('--tier-bar-h', `${this.el.offsetHeight}px`);
    },

    stickyOffset() {
        return stickyNavHeight() + (this.shown ? this.el.offsetHeight : 0);
    },

    onClick(event) {
        const btn = event.target.closest('.tier-bar-item');
        const target = btn && document.getElementById(btn.dataset.target);
        if (!target) return;
        centerBarItem(btn);
        this.scrollIntoPlace(target);
    },

    // content-visibility로 건너뛴 카드가 스크롤 순간 그려지며 위치가 밀려서 두 프레임 더 보정한다.
    scrollIntoPlace(target, tries = 2) {
        const gap = target.getBoundingClientRect().top - this.stickyOffset();
        if (Math.abs(gap) > 1) window.scrollBy({ top: gap, behavior: 'instant' });
        this.jump = { id: target.id, y: window.scrollY };
        this.highlight();
        if (tries > 0 && Math.abs(gap) > 1) requestAnimationFrame(() => this.scrollIntoPlace(target, tries - 1));
    },

    // 판정선은 보이는 영역 위에서 35%다. 바 바로 아래로 잡으면 화면 대부분이 다음 섹션이어도 이전 섹션이 켜져 있다.
    currentId() {
        if (this.sections.length === 0) return null;
        const offset = this.stickyOffset();
        const viewport = window.innerHeight || document.documentElement.clientHeight;
        // 바로가기 직후에는 누른 섹션을 강조한다. 짧은 섹션은 다음 섹션이 판정선 위로 올라온다.
        if (this.jump && Math.abs(window.scrollY - this.jump.y) < 2) return this.jump.id;
        this.jump = null;
        const line = offset + (viewport - offset) * 0.35;

        let currentId = this.sections[0].id;
        for (const sec of this.sections) {
            const el = document.getElementById(sec.id);
            if (!el) continue;
            if (el.getBoundingClientRect().top <= line) currentId = sec.id;
            else break;
        }
        // 맨 아래에서는 짧은 마지막 섹션이 판정선까지 못 올라온다.
        const docHeight = document.documentElement.scrollHeight;
        if (window.scrollY + viewport >= docHeight - 2) currentId = this.sections[this.sections.length - 1].id;
        return currentId;
    },

    highlight() {
        if (!this.shown) return;
        const currentId = this.currentId();
        // 그대로면 건드리지 않는다. 매번 smooth 스크롤을 다시 부르면 바를 손으로 밀 때 서로 잡아당긴다.
        if (!currentId || currentId === this.activeId) return;
        this.activeId = currentId;

        this.el.querySelectorAll('.tier-bar-item').forEach(btn => {
            const on = btn.dataset.target === currentId;
            btn.classList.toggle('active', on);
            // scrollIntoView는 조상까지 움직여 페이지가 세로로 튀므로 바의 scrollLeft만 맞춘다.
            if (on) centerBarItem(btn);
        });
    },

    // 스크롤·크기 변화를 따라간다(프레임당 한 번)
    watch() {
        this.el.addEventListener('click', e => this.onClick(e));
        window.addEventListener(
            'scroll',
            rafThrottle(() => this.highlight()),
            { passive: true }
        );
        window.addEventListener('resize', () => this.syncHeight());
    },
};
// 화면 밖 카드(content-visibility로 건너뛴 카드)의 예상 높이(--tier-tile-h)를 실제 카드로 잰다. 건너뛰는 카드를 재면
// 예상 높이가 그대로 돌아오므로 맨 앞 카드에 is-measure를 달아 건너뛰기를 끈다.
function syncTierCardHeight() {
    const card = document.querySelector('#tier-root .tier-tile');
    if (!card) return;
    card.classList.add('is-measure');
    // 건너뛸지 판정 전이라 바로 재면 예상 높이가 나온다. 한 번 그려진 다음 프레임에 잰다.
    requestAnimationFrame(() =>
        requestAnimationFrame(() => {
            const h = Math.round(card.getBoundingClientRect().height);
            const root = document.documentElement;
            if (h > 0 && root.style.getPropertyValue('--tier-tile-h') !== `${h}px`) {
                root.style.setProperty('--tier-tile-h', `${h}px`);
            }
        })
    );
}

// 한글 글꼴은 글자 묶음별로 나뉘어 있어, 내리다 새 이름이 나올 때마다 하나씩 도착하면 그때마다 화면 전체를 다시 배치해
// 스크롤이 끊긴다. 명단에 나오는 글자를 처음에 한 번에 받는다.
function loadTierFonts() {
    const all = pick => TierState.members.map(pick).join('');
    const labels = all(m => tierLabel(tierGroupKey(m))) + '0123456789';
    [
        [400, all(m => m.team || '')],
        [600, labels], // 위에 붙는 티어 고르기 칸
        [700, all(m => m.nickname || '') + labels],
    ].forEach(([weight, text]) => document.fonts.load(`${weight} 16px "IBM Plex Sans KR"`, text).catch(() => {}));
}

// ---------------------------------------------------------------------------
// 방송 중만 보기 (끄면 전체)
// ---------------------------------------------------------------------------
function renderTierToggle() {
    document.getElementById('tier-live-count').textContent = formatNum(Object.keys(TierState.live).length);
    // 검색은 늘 전체에서 찾는다
    document
        .getElementById('tier-live-toggle')
        .setAttribute('aria-pressed', String(TierState.liveOnly && !TierState.query));
}

// 검색 중에 누르면 검색을 끝내고 방송 중인 사람만 보여준다
function toggleTierLive() {
    TierState.liveOnly = !!TierState.query || !TierState.liveOnly;
    TierState.query = '';
    document.getElementById('tier-search').value = '';
    if (!TierState.members.length) return;
    renderTierToggle();
    renderTierGroups();
}

function tierSearch(value) {
    const query = value.trim().toLowerCase();
    if (query === TierState.query) return;
    TierState.query = query;
    if (!TierState.members.length) return; // 명단이 오면 initTierList가 이 검색어로 그린다
    renderTierToggle();
    renderTierGroups();
}

// ---------------------------------------------------------------------------
// 다시 그릴 때 보던 자리 지키기
// ---------------------------------------------------------------------------
// 보기를 바꾸면 문서 높이가 크게 변해 스크롤이 다른 티어로 튄다. 보던 티어의 위치를 재두고 되돌린다.
// 섹션 id는 순번이라 티어 이름으로 찾는다.
function captureTierAnchor() {
    const id = tierBar.activeId || tierBar.currentId();
    const sec = tierBar.sections.find(s => s.id === id);
    const el = sec && document.getElementById(sec.id);
    if (!el) return null;
    return { tier: sec.tier, top: el.getBoundingClientRect().top };
}

function restoreTierAnchor(anchor) {
    if (!anchor) return;
    const offset = tierBar.stickyOffset();
    const sections = tierBar.sections;

    let sec = sections.find(s => s.tier === anchor.tier);
    let keepOffset = true;
    if (!sec) {
        // 보던 티어가 사라졌으면 순서상 다음 티어(없으면 마지막 티어)의 처음으로 간다.
        const idx = tierIndex(anchor.tier);
        sec = sections.find(s => tierIndex(s.tier) >= idx) || sections[sections.length - 1];
        keepOffset = false;
    }
    const el = sec && document.getElementById(sec.id);
    if (!el) return;

    // 티어가 짧아졌으면 지나쳐 가지 않게 잡아둔다.
    const top = keepOffset ? Math.max(anchor.top, offset + 80 - el.offsetHeight) : offset;
    const delta = el.getBoundingClientRect().top - top;
    if (Math.abs(delta) < 1) return;
    window.scrollBy({ top: delta, behavior: 'auto' }); // 순간 이동이어야 자리가 안 흔들려 보인다
}

// ---------------------------------------------------------------------------
// 카테고리 (스타크래프트인지)
// ---------------------------------------------------------------------------
// 번호 체계는 SOOP이 바꿀 수 있어 이름을 먼저 보고, 이름이 없을 때만 번호로 판단한다.
const TIER_STARCRAFT_CATE_NOS = new Set(['00040001']);
const TIER_STARCRAFT_NAME_RE = /스타\s*크래프트|starcraft|브루드\s*워|brood\s*war/i;

// 근거가 없으면 스타로 친다. 수집이 카테고리를 못 실을 때 방송이 전부 회색이 되면 안 된다.
function isStarcraftCategory(name, no) {
    if (name) return TIER_STARCRAFT_NAME_RE.test(name);
    if (no) return TIER_STARCRAFT_CATE_NOS.has(no);
    return true;
}

// ---------------------------------------------------------------------------
// 방송 상태
// ---------------------------------------------------------------------------
async function refreshTierLive() {
    if (TierState.members.length === 0 || TierState.view !== 'list') return;

    let merged;
    try {
        merged = await fetchLiveBroadcasts();
    } catch (e) {
        // 실패하면 직전 표시를 두고 다음 주기에 다시 받는다.
        return;
    }

    const next = {};
    Object.keys(merged).forEach(id => {
        const info = merged[id];
        const key = String(id).toLowerCase();
        const member = TierState.byId[key];
        if (!member || !info || !info.broad_no) return;
        const categoryName = String(info.category_name || '').trim();
        const categoryNo = String(info.broad_cate_no || '').trim();
        next[key] = {
            id: info.soop_id || id,
            member,
            broadNo: info.broad_no,
            title: info.broad_title || '',
            viewers: Number(info.current_sum_viewer) || 0,
            start: info.broad_start || '',
            isStar: isStarcraftCategory(categoryName, categoryNo),
        };
    });

    const changed = liveSetChanged(TierState.live, next);
    TierState.live = next;
    renderTierToggle();

    // 누가 켜거나 껐을 때만 다시 그린다. 매번 그리면 수백 장의 이미지를 다시 받는다.
    if (changed) renderTierGroups();
    else refreshTierCards();
}

function liveSetChanged(prev, next) {
    return Object.keys(prev).sort().join(',') !== Object.keys(next).sort().join(',');
}

function refreshTierCards() {
    document.querySelectorAll('#tier-root .tier-tile.is-live').forEach(card => {
        const live = TierState.live[card.dataset.tierId];
        // 방송 중 카테고리 변경(스타 → 저챗 등)도 따라간다.
        card.classList.toggle('is-offcate', !live.isStar);
        // 썸네일은 화면에 보이는 것만 다시 받는다.
        const img = card.querySelector('.screen-card-img');
        if (img && TierState.visibleThumbs.has(img)) img.src = liveThumbUrl(live.broadNo);
    });
}

// 이 탭을 처음 열 때 한 번만 한다. 다른 탭 주소로 들어오면 쓰지 않는 명단을 받지 않는다.
function enterTierList() {
    if (TierState.listInit) {
        tierBar.syncHeight();
        refreshTierLive(); // 다른 탭에 있던 사이에는 방송 상태를 갱신하지 않는다
        return TierState.listInit;
    }
    TierState.listInit = initTierList();
    return TierState.listInit;
}

async function initTierList() {
    let members;
    try {
        members = await fetchTierMembers();
        if (!members) throw new Error('티어 명단이 비어 있습니다');
    } catch (e) {
        console.error('티어 명단을 불러오지 못했습니다:', e);
        document.getElementById('tier-root').innerHTML = loadFailedHtml('티어 명단을 불러오지 못했습니다');
        TierState.listInit = null;
        return;
    }

    TierState.members = members;
    TierState.byId = {};
    TierState.members.forEach(m => {
        TierState.byId[tierIdKey(m)] = m;
    });

    loadTierFonts();

    // 방송 중이 100명을 넘으면 갱신마다 썸네일을 전부 받는 데 수 MB가 나가서 보이는 것만 갱신한다.
    if ('IntersectionObserver' in window) {
        TierState.thumbObserver = new IntersectionObserver(
            entries => {
                entries.forEach(e => {
                    if (e.isIntersecting) TierState.visibleThumbs.add(e.target);
                    else TierState.visibleThumbs.delete(e.target);
                });
            },
            { rootMargin: '200px' }
        );
    }

    initTierPeek();

    tierBar.watch();
    window.addEventListener('resize', syncTierCardHeight);

    renderTierToggle();
    renderTierGroups();

    refreshTierLive();
    refreshWhileVisible(refreshTierLive, TIER_LIVE_REFRESH_MS);
}

// ---------------------------------------------------------------------------
// 시작
// ---------------------------------------------------------------------------
// 티어표는 우리 팀 멤버·경기 기록을 쓰지 않는다(siteData: false).
bootPage(
    async () => {
        safeInit('URL 상태 복원', () =>
            PageState.bindRestore(params => {
                switchTierView(params.get('view'), params);
            })
        );
    },
    {
        siteData: false,
        view: params => activateTabView(TIER_TABS, tierViewKey(params.get('view'))),
        // 설정을 기다리지 않고 받기 시작한다. 실패하면 탭이 다시 받는다.
        prefetch: () => {
            seedRuntimeConfigFromCache();
            const params = new URLSearchParams(location.search);
            const view = tierViewKey(params.get('view'));
            if (view !== 'list')
                loadTierCode(view)
                    .then(() => {
                        if (view === 'h2h' || view === 'analysis') h2hLoadIndex().catch(() => {});
                        if (view === 'analysis' && params.get('p')) analysisLoadRating(params.get('p'));
                    })
                    .catch(() => {});
            if (view === 'list') {
                requestTierMembers().catch(() => {});
                fetchLiveBroadcasts().catch(() => {});
            }
        },
    }
);
