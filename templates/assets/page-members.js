/**
 * 멤버 페이지: 현황(멤버 카드 + 프로필 화면) + 공지(SOOP 게시판 피드). 로드 순서: core.js → api.js → soop.js → 이 파일
 * URL: /members/ (현황), /members/?view=news[&member=이름] (공지), /members/?profile=이름 (프로필)
 */

const MEMBER_TABS = {
    status: ['tab-member-status', 'view-member-status'],
    news: ['tab-member-news', 'view-member-news'],
};

const ROLE_ORDER_BASE = SITE_ORDER.roles;
// 현황 탭에서 받은 방송 상태를 공지 탭 사이드바가 나중에 그려질 때도 쓴다.
let MEMBER_LIVE_IDS = [];
const MEMBER_LIVE_DATA = new Map();

function updateMembersHash() {
    const params = {};
    if (isTabActive('tab-member-news')) {
        params.view = 'news';
        if (NewsState.player) params.member = NewsState.player['이름'];
    } else if (isProfileOpen()) params.profile = document.getElementById('mp-name').textContent;
    PageState.update(params);
}

function switchMemberView(viewType, skipHashUpdate, selectedMember = null) {
    activateTabView(MEMBER_TABS, viewType);
    if (viewType === 'news') {
        if (!NewsState.sidebarRendered) {
            renderNewsSidebar();
            NewsState.sidebarRendered = true;
            if (!selectedMember) showNewsAll(true);
        } else {
            // 숨겨져 있던 동안 그려졌거나 창 크기가 바뀌었으면 PC/모바일 레이아웃을 다시 맞춘다.
            refreshNewsLayoutIfNeeded();
        }
        safeInit('사이드바 방송 상태', refreshSidebarLiveIndicators);
    }
    if (!skipHashUpdate) updateMembersHash();
}

function memberCardHtml(m) {
    const sub = [tierLabel(m['티어']), m['반']].filter(Boolean).join(' · ');
    return `
        <div class="screen-card" data-member="${escapeHTML(m['이름'])}" data-member-id="${escapeHTML(m._id)}" data-soop-id="${escapeHTML(m['SOOP ID'] || '')}" role="button" tabindex="0"${act('openMemberProfile', m._id)}>
            <span class="screen-card-media">${memberPhotoHtml(m, true)}<span class="live-badge" hidden>ON</span></span>
            <span class="screen-card-body">
                <b class="screen-card-name">${escapeHTML(m['이름'])}</b>
                <span class="screen-card-sub">${m['종족'] ? raceBadgeHtml(m['종족']) : ''}<span>${escapeHTML(sub)}</span></span>
            </span>
        </div>`;
}

// 현황 묶음: 직책 여럿을 한 제목 아래 모은다. 여기 없는 직책은 자기 이름으로 따로 나온다.
const MEMBER_GROUPS = [
    ['감독과 코치', ['감독', '코치']],
    ['선수와 유스', ['선수', '유스']],
];

function renderMemberGroup(title, roles, members) {
    if (members.length === 0) return '';
    const sorted = [...members].sort(
        (a, b) =>
            roles.indexOf(memberRole(a)) - roles.indexOf(memberRole(b)) ||
            tierIndex(a['티어']) - tierIndex(b['티어']) ||
            String(a['입단일'] || '9999').localeCompare(String(b['입단일'] || '9999')) ||
            String(a['이름']).localeCompare(String(b['이름']), 'ko')
    );

    return `
        <section class="member-group">
            <div class="section-title"><h2 class="section-title-label">${escapeHTML(title)}</h2><span class="title-count">${sorted.length}명</span></div>
            <div class="screen-grid">${sorted.map(memberCardHtml).join('')}</div>
        </section>`;
}
const memberRole = m => m['직책'] || '기타';

// 머리의 인원 · 방송 중 수. 조회에 실패하면 '-' 또는 직전 값을 유지한다.
function renderMemberHeadCounts(activeMembers) {
    const activeEl = document.getElementById('member-count-active');
    if (activeEl) activeEl.innerText = activeMembers.length;

    const liveEl = document.getElementById('member-count-live');
    if (!liveEl) return;
    const targets = activeMembersWithSoopId();
    if (!targets.length) {
        liveEl.innerText = '0';
        return;
    }
    return fetchLiveBroadcasts()
        .then(live => {
            MEMBER_LIVE_DATA.clear();
            targets.forEach(m => {
                const id = String(m['SOOP ID']);
                const row = live[id.toLowerCase()];
                if (row) MEMBER_LIVE_DATA.set(id, row);
            });
            MEMBER_LIVE_IDS = [...MEMBER_LIVE_DATA.keys()];
            liveEl.innerText = MEMBER_LIVE_IDS.length;
            markLiveMembers(MEMBER_LIVE_IDS);
        })
        .catch(() => {
            /* 실패하면 '-' 유지 */
        });
}

// 조회가 느리거나 실패하면 표시가 켜지지 않을 뿐 카드는 그대로 보인다.
function markLiveMembers(liveIds) {
    const set = new Set(liveIds.map(String));
    document.querySelectorAll('.screen-card[data-soop-id]').forEach(card => {
        card.querySelector('.live-badge').hidden = !set.has(String(card.dataset.soopId));
    });
    document.querySelectorAll('.avatar-select-live[data-soop-id]').forEach(dot => {
        dot.hidden = !set.has(String(dot.dataset.soopId));
    });
}

function renderMembersPage() {
    const groups = document.getElementById('members-groups');
    if (typeof SiteDataLoad !== 'undefined' && SiteDataLoad.errors.has('members')) {
        groups.innerHTML = emptyStateHtml('멤버 정보를 불러오지 못했습니다');
        groups.setAttribute('aria-busy', 'false');
        return;
    }
    const activeMembers = SiteData.members.filter(isActiveMember);
    const formerMembers = SiteData.members.filter(m => !isActiveMember(m));
    const grouped = MEMBER_GROUPS.flatMap(([, roles]) => roles);
    const others = [...new Set([...ROLE_ORDER_BASE, ...activeMembers.map(memberRole)])].filter(
        r => !grouped.includes(r)
    );

    renderMemberHeadCounts(activeMembers);

    let html = [...MEMBER_GROUPS, ...others.map(role => [role, [role]])]
        .map(([title, roles]) =>
            renderMemberGroup(
                title,
                roles,
                activeMembers.filter(m => roles.includes(memberRole(m)))
            )
        )
        .join('');

    // 이전 멤버는 한 줄로 접어 둔다
    if (formerMembers.length > 0) {
        const sortedFormer = [...formerMembers].sort((a, b) => {
            const ad = String(a['퇴단일'] || '');
            const bd = String(b['퇴단일'] || '');
            return bd.localeCompare(ad) || String(a['이름']).localeCompare(String(b['이름']), 'ko');
        });
        html += `
            <button type="button" class="former-members-toggle" id="former-members-toggle-btn"
                aria-expanded="false" aria-controls="former-members-section"${act('toggleFormerMembersSection')}>
                <span>이전 멤버 <span class="title-count">${sortedFormer.length}명</span></span>
                <span class="former-members-action"><span id="former-members-toggle-text">보기</span>${chevronDownSvg(16, ' id="former-members-toggle-chevron" class="chevron-rotatable"')}</span>
            </button>
            <div id="former-members-section" class="d-none">
                <div class="screen-grid">${sortedFormer.map(memberCardHtml).join('')}</div>
            </div>`;
    }

    groups.innerHTML = html || emptyStateHtml('등록된 멤버가 없습니다');
    watchMemberPhotos(groups);
    groups.setAttribute('aria-busy', 'false');
}

function toggleFormerMembersSection() {
    const nowOpen = toggleCollapsible('former-members-section', 'former-members-toggle-chevron');
    document.getElementById('former-members-toggle-btn')?.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
    const label = document.getElementById('former-members-toggle-text');
    if (label) label.textContent = nowOpen ? '접기' : '보기';
}

function openMemberProfile(id) {
    const m = findMemberById(id);
    if (!m) return;
    const active = isActiveMember(m);
    const soopKey = value =>
        String(value || '')
            .trim()
            .toLowerCase();
    // 이번 달 방송 활동은 시너지표(ststats) 데이터로 채운다. 이미 받았으면 바로 쓴다.
    const entry = () => SynergyState.data.find(s => soopKey(s.id) === soopKey(m['SOOP ID'])) || null;
    const days = m['입단일'] ? daysBetween(m['입단일'], active ? todayStr() : m['퇴단일'] || null) : null;
    openProfilePage({
        name: m['이름'],
        sub: [m['직책'], tierLabel(m['티어']), RACE_NAMES[raceShortLabel(m['종족'])]],
        member: m,
        back: '멤버',
        // 위 티어는 현재 티어, 입단 티어는 이 입단 때 티어다
        facts: [
            ['성별', m['성별']],
            ['생년월일', m['생년월일']],
            ['MBTI', m['MBTI']],
            ['입단 티어', String(m['입단 티어'] ?? '').trim() && tierLabel(m['입단 티어'])],
            ['반', m['반']],
            ['활동기간', Number.isFinite(days) ? `${formatNum(days)}일` : ''],
        ],
        period: m['입단일'] ? `${m['입단일']} ~ ${active ? '현재' : m['퇴단일'] || '-'}` : '',
        eloId: m['ELO ID'],
        recordName: m['이름'],
        youtube: m['YouTube'],
        activity: () => (SynergyState.data ? entry() : fetchSynergyData().then(entry)),
        notices: m['SOOP ID']
            ? async () => {
                  const { posts } = await fetchMemberFeed(m['SOOP ID'], 1);
                  return sortNewsByDateDesc(posts.map(post => ({ member: m, post })))
                      .slice(0, 3)
                      .map(({ post }) =>
                          noticeCardHtml(noticeCardFields(m, post), {
                              href: `members/?${new URLSearchParams({ view: 'news', member: m['이름'] })}`,
                          })
                      )
                      .join('');
              }
            : null,
        close: updateMembersHash,
    });
    updateMembersHash();
}

// "전체 공지"/"멤버별 공지"가 같은 상태를 쓴다.
const NewsState = {
    sidebarRendered: false,
    player: null, // null = 전체 공지
    mode: 'all', // 더 보기 때 어느 API를 부를지 정한다
    items: [],
    featuredKey: null, // 리스트 클릭 시 이 값만 바뀐다
    hasMore: false,
    loading: false,
    memberPage: 1,
    memberTotalPages: 1,
    allPool: [], // 멤버별로 모아 날짜순 정렬한 후보
    allShownCount: 0,
    // 전체 모드: Map<soopId, { nextPage, totalPages }>
    allMemberState: new Map(),
    // 목록 API의 content.content가 이미 전체 본문이라 상세 API 없이 titleNo로 기억해 둔다.
    fullContent: {},
    // 늦게 온 이전 요청의 응답이 다른 멤버 이름으로 그려지지 않게, 번호가 바뀌었으면 버린다.
    requestSeq: 0,
};

function renderNewsSidebar() {
    renderAvatarBar(
        'news-avatar-list',
        avatarSelectAllItemHtml('news-side-btn-all', act('showNewsAll'), `${activeMembersWithSoopId().length}`),
        activeMembersWithSoopId()
            .map(mem => avatarSelectItemHtml('news-side-player-', mem['이름'], mem['SOOP ID'], 'selectNewsPlayer', mem))
            .join('')
    );
    // 방송 상태 조회가 사이드바보다 먼저 끝났을 때도 LIVE 표시를 켠다.
    if (MEMBER_LIVE_IDS.length) markLiveMembers(MEMBER_LIVE_IDS);
}

// 전체 공지에서 한 번에 그리는 글 수. 다 그리면 200개쯤이라 열 때도 글을 고를 때도 걸린다
const NEWS_ALL_STEP = 30;
function newsAnyMemberHasMorePages() {
    for (const st of NewsState.allMemberState.values()) {
        if (st.nextPage <= st.totalPages) return true;
    }
    return false;
}

function newsItemKey(item) {
    const soopId = item.member ? item.member['SOOP ID'] : item.post.userId;
    return soopId + '_' + item.post.titleNo;
}

// 받는 동안 높이를 붙잡아 둔다. 내용이 짧아지면 브라우저가 스크롤을 위로 끌어올린다.
function showNewsLoading(content) {
    content.style.minHeight = `${content.offsetHeight}px`;
    content.innerHTML = emptyStateHtml('불러오는 중');
}
function releaseNewsHeight(content) {
    content.style.minHeight = '';
}

async function showNewsAll(skipHashUpdate) {
    setActiveAvatarItem('news-avatar-list', document.getElementById('news-side-btn-all'));
    document.getElementById('news-content-title').innerText = '전체 공지';
    NewsState.player = null;
    if (!skipHashUpdate) updateMembersHash();

    const content = document.getElementById('news-feed-content');
    content.setAttribute('aria-busy', 'true');
    if (typeof SiteDataLoad !== 'undefined' && SiteDataLoad.errors.has('members')) {
        content.innerHTML = emptyStateHtml('멤버 정보를 불러오지 못해 공지를 확인할 수 없습니다');
        content.setAttribute('aria-busy', 'false');
        return;
    }
    showNewsLoading(content);
    const token = ++NewsState.requestSeq;

    const stored = await fetchStoredMemberPosts();
    if (token !== NewsState.requestSeq) return;
    // 고정 공지를 합쳐 10개보다 많이 올 수 있으니 자르지 않고 담는다.
    const memberState = new Map();
    const settled = await Promise.allSettled(
        activeMembersWithSoopId().map(async m => {
            const { posts, totalPages } = await fetchMemberFeed(m['SOOP ID'], 1, stored);
            memberState.set(m['SOOP ID'], { nextPage: 2, totalPages });
            return posts.map(post => ({ member: m, post }));
        })
    );
    if (token !== NewsState.requestSeq) return; // 그 사이 다른 목록이 선택됨

    NewsState.allMemberState = memberState;
    NewsState.allPool = sortNewsByDateDesc(settled.filter(r => r.status === 'fulfilled').flatMap(r => r.value));
    NewsState.mode = 'all';
    NewsState.featuredKey = null;
    NewsState.allShownCount = Math.min(NEWS_ALL_STEP, NewsState.allPool.length);
    NewsState.items = NewsState.allPool.slice(0, NewsState.allShownCount);
    NewsState.hasMore = NewsState.allShownCount < NewsState.allPool.length || newsAnyMemberHasMorePages();
    renderNewsLayout(content);
    releaseNewsHeight(content);
    content.setAttribute('aria-busy', 'false');
}

function selectNewsPlayer(name, skipHashUpdate) {
    setActiveAvatarItem('news-avatar-list', document.getElementById(`news-side-player-${name}`));
    document.getElementById('news-content-title').innerText = `${name}의 공지`;

    const m = findMemberByName(name);
    if (!m) return;
    NewsState.player = m;
    NewsState.memberPage = 1;
    NewsState.memberTotalPages = 1;
    if (!skipHashUpdate) updateMembersHash();

    const content = document.getElementById('news-feed-content');
    content.setAttribute('aria-busy', 'true');
    showNewsLoading(content);
    loadNewsFeed();
}

async function loadNewsFeed() {
    const member = NewsState.player;
    if (!member) return;
    const content = document.getElementById('news-feed-content');
    const token = ++NewsState.requestSeq;

    try {
        const { posts, totalPages } = await fetchMemberFeed(member['SOOP ID'], 1);
        if (token !== NewsState.requestSeq) return;

        NewsState.memberPage = 1;
        NewsState.memberTotalPages = totalPages;
        NewsState.mode = 'member';
        NewsState.featuredKey = null;
        NewsState.items = posts.map(post => ({ member, post }));
        NewsState.hasMore = NewsState.memberPage < NewsState.memberTotalPages;
        renderNewsLayout(content);
        releaseNewsHeight(content);
        content.setAttribute('aria-busy', 'false');
    } catch (e) {
        if (token === NewsState.requestSeq) {
            releaseNewsHeight(content);
            content.innerHTML = emptyStateHtml('글을 불러오지 못했습니다');
            content.setAttribute('aria-busy', 'false');
        }
    }
}

// 풀이 한 페이지어치보다 적으면 남은 멤버의 다음 페이지를 받아 채운다.
async function loadMoreAllNews(token) {
    const S = NewsState;
    if (S.allPool.length - S.allShownCount < NEWS_ALL_STEP && newsAnyMemberHasMorePages()) {
        const membersToFetch = activeMembersWithSoopId().filter(m => {
            const st = S.allMemberState.get(m['SOOP ID']);
            return st && st.nextPage <= st.totalPages;
        });
        const settled = await Promise.allSettled(
            membersToFetch.map(async m => {
                const st = S.allMemberState.get(m['SOOP ID']);
                const { posts, totalPages } = await fetchMemberFeed(m['SOOP ID'], st.nextPage);
                st.totalPages = totalPages;
                st.nextPage += 1;
                return posts.map(post => ({ member: m, post }));
            })
        );
        if (token !== S.requestSeq) return false;
        // 공지가 페이지마다 딸려올 수 있어 이미 있는 글은 건너뛴다.
        const existingKeys = new Set(S.allPool.map(newsItemKey));
        const fetched = settled
            .filter(r => r.status === 'fulfilled')
            .flatMap(r => r.value)
            .filter(item => !existingKeys.has(newsItemKey(item)));
        S.allPool = sortNewsByDateDesc(S.allPool.concat(fetched));
    }
    S.allShownCount = Math.min(S.allShownCount + NEWS_ALL_STEP, S.allPool.length);
    S.items = S.allPool.slice(0, S.allShownCount);
    S.hasMore = S.allShownCount < S.allPool.length || newsAnyMemberHasMorePages();
    return true;
}

async function loadMoreMemberNews(token) {
    const S = NewsState;
    const member = S.player;
    const existingKeys = new Set(S.items.map(newsItemKey));
    let added = 0;
    let scanned = 0;
    // 원본에는 방문자 글과 반복 고정글도 있다. 새 본인 글 한 묶음이
    // 찰 때까지 빈 쪽을 넘긴다. 매우 드문 글 때문에 무한히 읽지는 않는다.
    while (added < NEWS_PAGE_SIZE && S.memberPage < S.memberTotalPages && scanned < 50) {
        const page = S.memberPage + 1;
        let feed;
        try {
            feed = await fetchMemberFeed(member['SOOP ID'], page);
        } catch (error) {
            if (token !== S.requestSeq) return false;
            if (!added) throw error;
            break; // 받은 글은 표시하고, 실패한 쪽은 다음 클릭에서 다시 읽는다.
        }
        if (token !== S.requestSeq) return false;
        S.memberPage = page;
        S.memberTotalPages = feed.totalPages;
        scanned++;
        for (const post of feed.posts) {
            const item = { member, post };
            const key = newsItemKey(item);
            if (existingKeys.has(key)) continue;
            existingKeys.add(key);
            S.items.push(item);
            added++;
        }
    }
    S.hasMore = S.memberPage < S.memberTotalPages;
    return true;
}

async function loadMoreNewsFeed() {
    if (NewsState.loading) return;
    NewsState.loading = true;
    const token = NewsState.requestSeq;
    const button = document.querySelector('.news-load-more');
    if (button) {
        button.disabled = true;
        button.textContent = '지난 공지 찾는 중';
    }
    try {
        let updated = false;
        if (NewsState.mode === 'all') updated = await loadMoreAllNews(token);
        else if (NewsState.mode === 'member' && NewsState.player) updated = await loadMoreMemberNews(token);
        if (!updated) return;
        renderNewsLayout(document.getElementById('news-feed-content'));
    } catch (_error) {
        if (token === NewsState.requestSeq && button && button.isConnected) button.textContent = '다시 시도';
    } finally {
        NewsState.loading = false;
        if (button && button.isConnected) button.disabled = false;
    }
}

// 목록에서 고른 글을 그 자리에서 펼치고, 펼친 글의 머리가 고정된 메뉴·멤버 바에 가리지 않게 맞춘다
function setNewsFeatured(key) {
    NewsState.featuredKey = key;
    renderNewsLayout(document.getElementById('news-feed-content'));
    const card = document.querySelector('#news-feed-content .featured-post');
    const bar = document.querySelector('#view-member-news .avatar-bar');
    const barHeight = bar && getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
    const top = window.scrollY + card.getBoundingClientRect().top - stickyNavHeight() - barHeight - 12;
    window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
}

const NEWS_LOAD_MORE_HTML = `<div class="news-load-more-wrap"><button type="button" class="news-load-more" data-click="loadMoreNewsFeed">더 보기 ${chevronDownSvg(14)}</button></div>`;

// 고른 글(기본은 가장 최신 글)은 큰 카드, 그 앞뒤 글은 목록 카드로 그린다
function renderNewsLayout(content) {
    content.setAttribute('aria-busy', 'false');
    if (NewsState.items.length === 0) {
        content.innerHTML = emptyStateHtml('작성된 글이 없습니다');
        return;
    }
    const sorted = sortNewsByDateDesc(NewsState.items);
    let at = sorted.findIndex(it => newsItemKey(it) === NewsState.featuredKey);
    if (at < 0) {
        at = 0;
        NewsState.featuredKey = newsItemKey(sorted[0]);
    }
    const listHtml = items =>
        items.length ? `<div class="clean-card panel">${items.map(renderPastNoticeHtml).join('')}</div>` : '';
    content.innerHTML =
        listHtml(sorted.slice(0, at)) +
        renderFeaturedPostHtml(sorted[at]) +
        listHtml(sorted.slice(at + 1)) +
        (NewsState.hasMore ? NEWS_LOAD_MORE_HTML : '');
    checkNewsClampButton(content);
}

// ----- 공지 본문(외부 HTML) 정제 -----
// [보안] SOOP 외부 HTML은 차단 목록 대신 DOMPurify 허용 목록으로 정제한다.
// - class 금지: 사이트/부트스트랩 클래스(position-fixed 등)로 화면을 덮는 가짜 UI를 막는다.
// - style은 허용하되 화면 위에 뜰 수 있는 위치 속성은 뺀다.
// - 문자열로 다시 직렬화하지 않고 DOM 조각을 붙인다(mutation XSS 방지).
// - DOMPurify가 없으면 순수 텍스트로 보여준다.
const NEWS_ALLOWED_TAGS = [
    'p',
    'br',
    'div',
    'span',
    'strong',
    'b',
    'em',
    'i',
    'u',
    's',
    'strike',
    'del',
    'ins',
    'sub',
    'sup',
    'small',
    'mark',
    'font',
    'a',
    'ul',
    'ol',
    'li',
    'blockquote',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'hr',
    'pre',
    'code',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'th',
    'td',
    'caption',
    'colgroup',
    'col',
    'figure',
    'figcaption', // 통째로 지우려고 허용한다(안 하면 캡션 글자만 남는다)
];

const NEWS_ALLOWED_ATTR = [
    'href',
    'target',
    'title',
    'style',
    'align',
    'color',
    'size',
    'face',
    'colspan',
    'rowspan',
    'dir',
    'lang',
];

const NEWS_STRIPPED_STYLE_PROPS = [
    'position',
    'top',
    'right',
    'bottom',
    'left',
    'inset',
    'z-index',
    'transform',
    'color',
    'background',
    'background-color',
    '-webkit-text-fill-color',
];

// DOMPurify가 없을 때. .news-post-body가 pre-wrap이라 줄바꿈이 보인다.
function newsPlainTextFragment(html) {
    const withBreaks = String(html)
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n');
    const doc = new DOMParser().parseFromString(withBreaks, 'text/html'); // 스크립트가 실행되지 않는 문서
    doc.querySelectorAll('figure, script, style, noscript, template').forEach(el => el.remove()); // 사진 캡션·코드 글자 제외
    const text = doc.body.textContent || '';
    const frag = document.createDocumentFragment();
    frag.append(document.createTextNode(text.replace(/\n{3,}/g, '\n\n').trim()));
    return frag;
}

function sanitizeNewsFragment(html) {
    if (!html) return document.createDocumentFragment();
    const purifier = window.DOMPurify;
    if (!purifier || !purifier.isSupported || typeof purifier.sanitize !== 'function')
        return newsPlainTextFragment(html);

    const frag = purifier.sanitize(String(html), {
        ALLOWED_TAGS: NEWS_ALLOWED_TAGS,
        ALLOWED_ATTR: NEWS_ALLOWED_ATTR,
        ALLOW_DATA_ATTR: false,
        RETURN_DOM_FRAGMENT: true,
    });
    // 사진은 하단 갤러리가 보여주므로 캡션까지 뺀다.
    frag.querySelectorAll('figure').forEach(el => el.remove());
    // 외부 에디터의 고정 글자/배경색은 사이트 테마를 따르게 한다.
    frag.querySelectorAll('[color], [bgcolor]').forEach(el => {
        el.removeAttribute('color');
        el.removeAttribute('bgcolor');
    });
    frag.querySelectorAll('[style]').forEach(el => {
        NEWS_STRIPPED_STYLE_PROPS.forEach(prop => el.style.removeProperty(prop));
        if (!el.getAttribute('style').trim()) el.removeAttribute('style');
    });
    frag.querySelectorAll('a[target]').forEach(a => a.setAttribute('rel', 'noopener noreferrer'));
    // 사진을 지우고 남은 빈 문단을 정리한다.
    frag.querySelectorAll('p').forEach(p => {
        const onlyBr = p.children.length === 1 && p.children[0].tagName === 'BR';
        if (!p.textContent.trim() && (p.children.length === 0 || onlyBr)) p.remove();
    });
    return frag;
}

// 3줄을 넘거나, 목록 API가 이미 "..."로 자른 미리보기면 "더 보기"가 필요하다.
function checkNewsClampButton(container) {
    const body = container.querySelector('.news-post-body-clamp');
    if (!body) return;
    const overflowed = body.scrollHeight > body.clientHeight + 1;
    const looksApiTruncated = /(\.\.\.|…)\s*$/.test(body.textContent.trim());
    if (overflowed || looksApiTruncated) body.nextElementSibling.hidden = false;
}

// DOMPurify(9KB)는 처음 펼칠 때 받는다(주소는 스크립트 태그의 data-purify).
const PURIFY_SRC = document.currentScript && document.currentScript.dataset.purify;
let purifyLoading = null;
function loadPurify() {
    if (window.DOMPurify || !PURIFY_SRC) return Promise.resolve();
    if (!purifyLoading) {
        purifyLoading = new Promise(resolve => {
            const s = document.createElement('script');
            s.src = PURIFY_SRC;
            s.onload = s.onerror = () => resolve();
            document.head.appendChild(s);
        });
    }
    return purifyLoading;
}

async function expandNewsPost(btn, titleNo) {
    const body = btn.previousElementSibling;
    const fullHtml = NewsState.fullContent[String(titleNo)];
    if (!fullHtml || !body || btn.disabled) return;
    btn.disabled = true;
    await loadPurify();
    body.replaceChildren(sanitizeNewsFragment(fullHtml));
    body.classList.remove('news-post-body-clamp');
    btn.remove();
}

// 스와이프 중 scroll이 여러 번 와도 갤러리마다 한 프레임에 한 번만 계산한다.
// data-scroll이 이름으로 부르므로 전역 var로 둔다.
var updateNewsPhotoDots = rafThrottleByKey(scroller => {
    const wrap = scroller.parentElement;
    if (!wrap || !wrap.classList.contains('news-post-photos-wrap')) return;
    const idx = Math.round(scroller.scrollLeft / scroller.clientWidth);
    const total = scroller.children.length;

    wrap.querySelectorAll('.news-photo-dot').forEach((d, i) => d.classList.toggle('active', i === idx));
    const prevBtn = wrap.querySelector('.news-photo-nav-prev');
    const nextBtn = wrap.querySelector('.news-photo-nav-next');
    if (prevBtn) prevBtn.classList.toggle('is-hidden', idx <= 0);
    if (nextBtn) nextBtn.classList.toggle('is-hidden', idx >= total - 1);
});

function scrollNewsPhotos(btn, dir) {
    const wrap = btn.closest('.news-post-photos-wrap');
    const scroller = wrap && wrap.querySelector('.news-post-photos');
    if (scroller) scroller.scrollBy({ left: dir * scroller.clientWidth, behavior: 'smooth' });
}

// 첫 사진만 즉시 로드하고 나머지는 지연 로딩한다. 화살표는 hover 기기에서만 보인다(CSS).
function newsPhotosHtml(photos) {
    if (!photos.length) return '';
    const multi = photos.length > 1;
    const dotsHtml = multi
        ? `<div class="news-post-photos-dots">${photos.map((_, i) => `<span class="news-photo-dot${i === 0 ? ' active' : ''}"></span>`).join('')}</div>`
        : '';
    const navHtml = multi
        ? `<button type="button" class="news-photo-nav news-photo-nav-prev is-hidden"${act('scrollNewsPhotos', ACT.el, -1)} aria-label="이전 사진">‹</button>
               <button type="button" class="news-photo-nav news-photo-nav-next"${act('scrollNewsPhotos', ACT.el, 1)} aria-label="다음 사진">›</button>`
        : '';
    return `<div class="news-post-photos-wrap">
                    <div class="news-post-photos"${multi ? actOn('scroll', 'updateNewsPhotoDots', ACT.el) : ''}>${photos.map((p, i) => `<img src="${escapeHTML(p && p.url)}" alt=""${i > 0 ? ' loading="lazy"' : ''}${actOn('error', 'imgRemove', ACT.el)}>`).join('')}</div>
                    ${navHtml}
                    ${dotsHtml}
               </div>`;
}

function renderFeaturedPostHtml(item) {
    const { member, post } = item;
    const snippet = (post.content && post.content.textContent) || '';
    const fullHtml = (post.content && post.content.content) || '';
    if (fullHtml) NewsState.fullContent[String(post.titleNo)] = fullHtml;
    const soopId = member ? member['SOOP ID'] : post.userId;
    const name = member ? member['이름'] : post.userNick || '';
    const meta = [post.display && post.display.bbsName, formatRelativeTime(post.regDate)].filter(Boolean);
    const counts = [
        ['추천', post.count && post.count.likeCnt],
        ['조회', post.count && post.count.readCnt],
    ].filter(([, n]) => n);
    const postUrl = `https://www.sooplive.co.kr/station/${encodeURIComponent(soopId)}/post/${encodeURIComponent(post.titleNo)}`;

    return `
        <article class="clean-card featured-post">
            <div class="news-post-author">
                ${avatarHtml(soopId, 'notice-avatar')}
                <div class="news-post-who"><b>${escapeHTML(name)}</b><span class="news-post-meta">${escapeHTML(meta.join(' · '))}</span></div>
            </div>
            ${newsPhotosHtml(asArray(post.photos))}
            <div class="news-post-text">
                ${post.titleName ? `<h2 class="news-post-title">${escapeHTML(post.titleName)}</h2>` : ''}
                ${snippet ? `<div class="news-post-body news-post-body-clamp">${formatNewsContent(snippet)}</div><button type="button" class="text-action news-post-more-btn" hidden${act('expandNewsPost', ACT.el, post.titleNo)}>더 보기 ${chevronDownSvg(14)}</button>` : ''}
                <div class="news-post-foot">
                    ${counts.length ? `<span class="news-post-stats">${counts.map(([label, n]) => `${label} ${formatNum(Number(n))}`).join(' · ')}</span>` : ''}
                    <a class="text-action news-post-link" href="${postUrl}" target="_blank" rel="noopener">원글 보기</a>
                </div>
            </div>
        </article>`;
}

// 홈 "최근 공지"와 같은 줄이지만, 누르면 원글 대신 그 자리에서 큰 카드로 펼친다.
function renderPastNoticeHtml(item) {
    const key = newsItemKey(item);
    return noticeCardHtml(noticeCardFields(item.member, item.post), {
        action: act('setNewsFeatured', key),
    });
}

bootPage(
    () => {
        safeInit('멤버 페이지', renderMembersPage);
        safeInit('URL 상태 복원', () =>
            PageState.bindRestore(params => {
                const rawView = params.get('view') || runtimeDefaultSubtab('members', 'status');
                const view = rawView === 'news' ? 'news' : 'status';
                const member = params.get('member');
                switchMemberView(view, true, member);
                const profile = view === 'status' && params.get('profile');
                const pm =
                    profile &&
                    (SiteData.members.find(x => x['이름'] === profile && isActiveMember(x)) ||
                        findMemberByName(profile));
                if (pm) openMemberProfile(pm._id);
                else closeProfilePage();
                if (view === 'news' && member) selectNewsPlayer(member);
                // 뒤로가기로 "전체 공지" 주소에 돌아오면 화면도 되돌린다
                else if (view === 'news' && NewsState.player && NewsState.sidebarRendered) showNewsAll(true);
            })
        );
    },
    {
        siteData: ['members', 'profiles'], // profiles: 프로필 화면에서만 보이는 칸
        prefetch: () => {
            fetchLiveBroadcasts().catch(() => {});
            // 전체 공지로 들어오면 공지 묶음을 명단과 같이 받는다(fetchStoredMemberPosts가 1분 동안 같은 요청을 돌려준다).
            // 개인 공지(?member=)는 그 멤버만 요청하므로 받지 않는다.
            seedRuntimeConfigFromCache();
            const params = new URLSearchParams(location.search);
            const view = params.get('view') || runtimeDefaultSubtab('members', 'status');
            if (view === 'news' && !params.get('member')) fetchStoredMemberPosts();
        },
        view: params =>
            activateTabView(
                MEMBER_TABS,
                (params.get('view') || runtimeDefaultSubtab('members', 'status')) === 'news' ? 'news' : 'status'
            ),
    }
);
