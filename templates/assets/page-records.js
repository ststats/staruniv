/**
 * 전적 페이지: 팀(형식 칸/경기 기록/상대 전적) + 개인(전체 멤버/선수별 전적). 로드 순서: core.js → api.js → 이 파일
 * URL: /records/ (팀), /records/?view=solo[&member=이름] (개인)
 */

// 팀 매치 → 세트 목록 인덱스. 매치마다 전체 라운드를 filter하면 O(매치 × 라운드)라 한 번만 묶어 둔다.
// - _match_key(원본 매치 번호, match_link.py가 검증)로 찾으므로 날짜·상대팀 오기에도 정확히 붙는다.
// - 내전 미러 라운드(_mirrored)는 개인 통계 전용이라 뺀다.
let _roundIndex = { source: null, byMatchKey: new Map() };

function buildRoundIndex() {
    const byMatchKey = new Map();
    SiteData.rounds.forEach(r => {
        if (r['_mirrored']) return;
        const key = r['_match_key'];
        if (!byMatchKey.has(key)) byMatchKey.set(key, []);
        byMatchKey.get(key).push(r);
    });
    _roundIndex = { source: SiteData.rounds, byMatchKey };
}

function roundsForMatch(m) {
    if (_roundIndex.source !== SiteData.rounds) buildRoundIndex();

    return _roundIndex.byMatchKey.get(m['_match_key']) || [];
}

// 형식(format)은 팀 · 전체 멤버 · 선수 화면이 같이 쓴다. 화면을 옮겨도 고른 형식이 남는다.
const RecordsState = {
    player: '', // '' = 전체 멤버
    format: '전체',
    teamPage: 1,
    playerPage: 1,
    oppShown: 0,
    mapShown: 0,
};
const RECORD_TEAM = '캄몬스타즈';
const RECORD_PAGE = 10; // 경기 목록 한 쪽
const RECORD_STEP = 10; // 상대 · 맵 목록에서 한 번에 더 보여줄 줄 수

const RECORD_TABS = { team: ['tab-team', 'view-team-stat'], individual: ['tab-individual', 'view-indiv-stat'] };
function recordViewFromParams(params) {
    const view = params.get('view') || runtimeDefaultSubtab('records', 'team');
    return view === 'solo' || view === 'individual' ? 'individual' : 'team';
}

const FORMAT_KEYS = ['대회', '대학', '미니', 'CK'];
// 필터 칸에서 여러 형식을 묶어 보는 것('전체'는 형식을 가리지 않는다)
const FORMAT_GROUPS = { '대회+대학': ['대회', '대학'] };
const formatIncludes = (filter, format) => filter === '전체' || (FORMAT_GROUPS[filter] || [filter]).includes(format);

function updateStatsHash() {
    const params = {};
    if (isTabActive('tab-individual')) {
        params.view = 'solo';
        if (RecordsState.player) params.member = RecordsState.player;
    } else if (runtimeDefaultSubtab('records', 'team') !== 'team') params.view = 'team';
    PageState.update(params);
}

function switchStatView(viewType) {
    activateTabView(RECORD_TABS, viewType);
    if (viewType === 'individual') {
        renderIndividualSidebar();
        showIndivSummary();
        safeInit('사이드바 방송 상태', refreshSidebarLiveIndicators);
    }
    updateStatsHash();
}

function recordStat(counts) {
    return { wins: counts?.wins || 0, losses: counts?.losses || 0 };
}

// rows를 key별 승패로 묶어 많이 붙은 순서로 준다. 결과가 승·패가 아니거나 key가 빈 줄은 세지 않는다.
function groupStats(rows, key, resultKey) {
    const by = new Map();
    rows.forEach(r => {
        const name = String(r[key] || '').trim();
        const result = String(r[resultKey] || '').trim();
        if (!name || (result !== '승' && result !== '패')) return;
        if (!by.has(name)) by.set(name, { name, wins: 0, losses: 0 });
        by.get(name)[result === '승' ? 'wins' : 'losses']++;
    });
    return [...by.values()].sort((a, b) => statTotal(b) - statTotal(a));
}

// ----- 형식 칸: 승률을 보여주는 필터 -----
const SUMMARY_FORMATS = ['전체', ...Object.keys(FORMAT_GROUPS), ...FORMAT_KEYS];

function recordTilesHtml(getCounts) {
    return SUMMARY_FORMATS.map(f => {
        const st = statFor(getCounts, f);
        const active = f === RecordsState.format;
        return `
        <button type="button" class="record-tile${active ? ' active' : ''}" role="tab" aria-selected="${active}"${act('setRecordFormat', f)}>
            <span class="record-tile-label">${escapeHTML(f)}</span>
            <b class="record-tile-rate">${rateText(st)}</b>
            <span class="record-tile-text">${winLossText(st)}</span>
            ${winLossBar(st)}
        </button>`;
    }).join('');
}

// '전체'면 네 형식, 묶음(대회+대학)이면 그 형식들을 다 더한다.
function statFor(getCounts, format) {
    return (format === '전체' ? FORMAT_KEYS : FORMAT_GROUPS[format] || [format]).reduce(
        (acc, f) => {
            const st = recordStat(getCounts(f));
            return { wins: acc.wins + st.wins, losses: acc.losses + st.losses };
        },
        { wins: 0, losses: 0 }
    );
}

function summaryFilterHtml(current, handler) {
    return SUMMARY_FORMATS.map(
        f => `
        <div class="filter-item${f === current ? ' active' : ''}" role="tab" tabindex="0"
             aria-selected="${f === current}"${act(handler, f)}>${escapeHTML(f)}</div>`
    ).join('');
}

function setRecordFormat(format) {
    RecordsState.format = format;
    renderTeamRecords();
    if (RecordsState.player) renderPlayerRecords();
    else renderIndivSummary();
    // 다시 그리면 누른 칸의 초점이 빠진다
    [...document.querySelectorAll('.record-tile.active, .record-summary-filters .active')]
        .find(x => x.getClientRects().length)
        ?.focus({ preventScroll: true });
}

// ----- 머리판: 사진 · 이름 · 대회+대학 승률 -----
// 고른 형식과 상관없이 대회+대학만 센다. 경기 수가 훨씬 많은 미니·CK를 섞으면 대회 성적이 묻힌다.
const HERO_FORMAT = '대회+대학';
function fillRecordHero(id, { photo, name, badges, st }) {
    document.getElementById(id).innerHTML = `
        <div class="record-hero-photo">${photo}</div>
        <div class="record-hero-id">
            <h2 class="record-hero-name">${escapeHTML(name)}</h2>
            ${badges ? `<div class="record-hero-badges">${badges}</div>` : ''}
        </div>
        <div class="record-hero-score">
            <b class="record-hero-rate">${rateText(st)}</b>
            <span>${HERO_FORMAT} 전적<br><b>${winLossText(st)}</b></span>
        </div>
        ${winLossBar(st)}`;
}

// 이름 · 승패 · 승률 한 줄과 막대. attrs를 주면 누를 수 있다
function recordRowHtml(label, st, attrs = '') {
    const tag = attrs ? 'button' : 'div';
    return `<${tag}${attrs ? ' type="button"' : ''} class="record-row"${attrs}>
        <span class="record-row-name">${label}</span>
        <span class="record-row-text">${winLossText(st)}</span>
        <b class="record-row-rate${rateClass(st)}">${rateText(st)}</b>
        ${winLossBar(st)}
    </${tag}>`;
}

function recordRowsHtml(rows, shown, moreHandler, rowHtml) {
    if (!rows.length) return '<div class="content-state">이 형식의 전적이 없습니다</div>';
    return `<div class="record-list">${rows.slice(0, shown).map(rowHtml).join('')}</div>${
        rows.length > shown
            ? `<div class="news-load-more-wrap"><button type="button" class="news-load-more"${act(moreHandler)}>더 보기 ${chevronDownSvg(14)}</button></div>`
            : ''
    }`;
}

// ----- 팀 -----
function teamSetDetailsHtml(m) {
    const sets = roundsForMatch(m);
    if (!sets.length) return '<div class="content-state">상세 세트 기록이 없습니다</div>';
    return sets
        .map(r => {
            const win = r['결과'] === '승';
            const lose = r['결과'] === '패';
            return `
            <div class="record-set">
                <span class="record-set-label">${escapeHTML(`${r['세트'] || ''} ${r['라운드'] || ''}`.trim())}</span>
                <span class="record-set-player${win ? ' is-win' : ''}">${raceNameHtml(r['우리 종족'], r['우리 선수'] || '-', true)}</span>
                <span class="record-set-result${win ? ' is-win' : lose ? ' is-lose' : ''}">${win ? '승' : lose ? '패' : '무'}</span>
                <span class="record-set-player${lose ? ' is-win' : ''}">${raceNameHtml(r['상대 종족'], r['상대 선수'] || '-')}</span>
                <span class="record-set-map">${escapeHTML(r['맵']) || '-'}</span>
            </div>`;
        })
        .join('');
}

const resultClass = result => ({ 승: ' is-win', 패: ' is-lose' })[result] || '';

function teamMatchHtml(m, detailId) {
    // 내전·끝장전처럼 승패를 가르지 않은 경기는 '무 0:0' 대신 치른 경기 수를 보인다
    const undecided = m['최종 결과'] === '무' && m['세트 결과'] === '0:0';
    const score = undecided ? `${roundsForMatch(m).length}경기` : m['세트 결과'];
    return `
        <button type="button" class="record-match match-row${resultClass(m['최종 결과'])}" data-toggle="collapse" data-target="#${detailId}" aria-expanded="false">
            ${undecided ? '<span class="match-badge" title="승패 없음">-</span>' : resultBadgeHtml(m['최종 결과'])}
            ${teamLogoHtml(m['상대팀'], 36)}
            <span class="record-match-main"><b>${escapeHTML(m['상대팀'])}</b><span>${escapeHTML(m['형식'])} · ${escapeHTML(shortMatchDate(m['날짜']))}</span></span>
            <span class="record-match-score">${escapeHTML(score) || '-'}</span>
            <span class="m-arrow">${chevronDownSvg(14)}</span>
        </button>
        <div class="collapse" id="${detailId}"><div class="record-sets">${teamSetDetailsHtml(m)}</div></div>`;
}

function teamMatches(opponent) {
    return newestFirst(
        SiteData.matches.filter(
            m => formatIncludes(RecordsState.format, m['형식']) && (!opponent || m['상대팀'] === opponent)
        )
    );
}

function fillTeamMatches(containerId, matches) {
    document.getElementById(containerId).innerHTML = matches.length
        ? matches.map((m, i) => teamMatchHtml(m, `${containerId}-${i}`)).join('')
        : '<div class="content-state">이 형식의 경기가 없습니다</div>';
}

function renderTeamRecords() {
    const byFormat = new Map(groupStats(SiteData.matches, '형식', '최종 결과').map(st => [st.name, st]));
    document.getElementById('team-tiles').innerHTML = recordTilesHtml(f => byFormat.get(f));
    fillRecordHero('team-hero', {
        // 대학 로고 저장본은 작아서 크게 쓰면 흐리다. 여기만 원본에서 뽑은 264px
        photo: '<img class="record-hero-logo" src="images/calmmon-logo.webp" alt="">',
        name: RECORD_TEAM,
        badges: '',
        st: statFor(f => byFormat.get(f), HERO_FORMAT),
    });
    RecordsState.teamPage = 1;
    RecordsState.oppShown = RECORD_STEP;
    renderTeamMatchPage();
    renderOpponents();
}

function renderTeamMatchPage() {
    const matches = teamMatches();
    const page = RecordsState.teamPage;
    fillTeamMatches('team-recent-list', matches.slice((page - 1) * RECORD_PAGE, page * RECORD_PAGE));
    document.getElementById('team-recent-pagination').innerHTML = matchPaginationHtml(
        matches.length,
        page,
        RECORD_PAGE,
        'setTeamPage'
    );
}

function setTeamPage(page) {
    RecordsState.teamPage = page;
    renderTeamMatchPage();
}

function renderOpponents() {
    document.getElementById('team-opp-wrap').innerHTML = recordRowsHtml(
        groupStats(teamMatches(), '상대팀', '최종 결과'),
        RecordsState.oppShown,
        'showMoreOpponents',
        st =>
            recordRowHtml(
                `${teamLogoHtml(st.name, 24)}<span class="ellipsis-text">${escapeHTML(st.name)}</span>`,
                st,
                act('openTeamOpponentModal', st.name)
            )
    );
}

function showMoreOpponents() {
    RecordsState.oppShown += RECORD_STEP;
    renderOpponents();
}

// 지금 고른 형식의 경기만 보여준다.
function openTeamOpponentModal(opponent) {
    const { format } = RecordsState;
    document.getElementById('teamModalTitle').innerHTML =
        `<span class="modal-title-vs">vs${teamLogoHtml(opponent, 20)}${escapeHTML(opponent)} ${format === '전체' ? '전체 전적' : `${escapeHTML(format)} 전적`}</span>`;
    fillTeamMatches('team-modal-list', teamMatches(opponent));
    showModal('teamMatchesModal');
}

// ----- 개인 -----
function renderIndividualSidebar() {
    // '전체'는 renderAvatarBar가 만드는 고정 칸으로 들어간다.
    const html = [];
    const formerHtml = [];
    SiteData.members.forEach(m => {
        const item = avatarSelectItemHtml('side-player-', m['이름'], m['SOOP ID'], 'selectPlayer', m);
        (isActiveMember(m) ? html : formerHtml).push(item);
    });

    html.push(`<div class="avatar-select-item" id="indiv-toggle-former" role="button" tabindex="0" data-click="toggleFormerMembers">
                        <span class="avatar-select-name">이전 멤버</span>
                        ${chevronDownSvg(14, ' id="indiv-toggle-chevron" class="chevron-rotatable"')}
                   </div>`);
    html.push(`<span id="indiv-former-wrap" class="d-none">${formerHtml.join('')}</span>`);

    renderAvatarBar(
        'indiv-avatar-list',
        avatarSelectAllItemHtml(
            'side-btn-summary',
            act('showIndivSummary'),
            `${SiteData.members.filter(isActiveMember).length}`
        ),
        html.join('')
    );
}

function toggleFormerMembers() {
    toggleCollapsible('indiv-former-wrap', 'indiv-toggle-chevron');
}

function showIndivSummary() {
    RecordsState.player = '';
    setVisible(document.getElementById('statContent'), false);
    setVisible(document.getElementById('indiv-summary-content'), true);
    setActiveAvatarItem('indiv-avatar-list', document.getElementById('side-btn-summary'));
    renderIndivSummary();
    updateStatsHash();
}

function selectPlayer(name) {
    RecordsState.player = name;
    setVisible(document.getElementById('indiv-summary-content'), false);
    setVisible(document.getElementById('statContent'), true);

    const sideItem = document.getElementById(`side-player-${name}`);
    setActiveAvatarItem('indiv-avatar-list', sideItem);
    const formerWrap = document.getElementById('indiv-former-wrap');
    if (sideItem && formerWrap && formerWrap.contains(sideItem) && !isVisible(formerWrap)) {
        toggleFormerMembers();
    }

    renderPlayerRecords();
    updateStatsHash();
}

function playerRounds() {
    return newestFirst(
        SiteData.rounds.filter(
            r => r['우리 선수'] === RecordsState.player && formatIncludes(RecordsState.format, r['형식'])
        )
    );
}

function renderPlayerRecords() {
    const stats = findPlayerStats(RecordsState.player);
    const rounds = playerRounds();
    document.getElementById('indiv-tiles').innerHTML = recordTilesHtml(f => stats[`${f} 전적`]);
    const m = findMemberByName(RecordsState.player) || {};
    const race = raceShortLabel(m['종족']);
    const tier = tierLabel(m['티어']);
    fillRecordHero('indiv-hero', {
        photo: avatarHtml(m['SOOP ID'], 'record-hero-avatar'),
        name: RecordsState.player,
        badges: [escapeHTML(RACE_NAMES[race] || ''), escapeHTML(tier), memberPeriodHtml(m)].filter(Boolean).join(' · '),
        st: statFor(f => stats[`${f} 전적`], HERO_FORMAT),
    });

    const byRace = new Map(groupStats(rounds, '상대 종족', '결과').map(st => [raceShortLabel(st.name), st]));
    document.getElementById('indiv-races').innerHTML = ['T', 'Z', 'P']
        .map(race => {
            const st = recordStat(byRace.get(race));
            return `<div class="record-race is-${race.toLowerCase()}">${raceBadgeHtml(race)}<b class="record-race-rate">${rateText(st)}</b><span class="record-race-text">${winLossText(st)}</span>${winLossBar(st)}</div>`;
        })
        .join('');

    RecordsState.playerPage = 1;
    RecordsState.mapShown = RECORD_STEP;
    renderPlayerRoundPage();
    renderPlayerMaps();
}

function renderPlayerRoundPage() {
    const rounds = playerRounds();
    const page = RecordsState.playerPage;
    document.getElementById('indiv-recent-list').innerHTML = rounds.length
        ? rounds
              .slice((page - 1) * RECORD_PAGE, page * RECORD_PAGE)
              .map(
                  r => `
        <div class="record-match${resultClass(r['결과'])}">
            ${resultBadgeHtml(r['결과'])}
            <span class="record-match-main"><b>${raceNameHtml(r['상대 종족'], r['상대 선수'] || '-', true)}</b><span class="record-match-team">${teamLogoHtml(r['상대팀'], 16)}${escapeHTML(r['상대팀'])}</span></span>
            <span class="record-match-info"><b>${escapeHTML(r['맵']) || '-'}</b><span>${escapeHTML(r['형식'])} · ${escapeHTML(shortMatchDate(r['날짜']))}</span></span>
        </div>`
              )
              .join('')
        : '<div class="content-state">이 형식의 경기가 없습니다</div>';
    document.getElementById('indiv-pagination').innerHTML = matchPaginationHtml(
        rounds.length,
        page,
        RECORD_PAGE,
        'setPlayerPage'
    );
}

function setPlayerPage(page) {
    RecordsState.playerPage = page;
    renderPlayerRoundPage();
}

function renderPlayerMaps() {
    document.getElementById('indiv-map-wrap').innerHTML = recordRowsHtml(
        groupStats(playerRounds(), '맵', '결과'),
        RecordsState.mapShown,
        'showMoreMaps',
        st => recordRowHtml(`<span class="ellipsis-text">${escapeHTML(st.name)}</span>`, st)
    );
}

function showMoreMaps() {
    RecordsState.mapShown += RECORD_STEP;
    renderPlayerMaps();
}

// 전체 멤버: 기록 없는 멤버도 남기고 로스터 순서를 따른다.
// 이전 멤버는 접어 두고(옆 선수 목록과 같다), 형식을 바꿔 다시 그려도 펼친 상태를 지킨다.
function memberRecordHtml(m) {
    const stats = findPlayerStats(m['이름']);
    const st = statFor(f => stats[`${f} 전적`], RecordsState.format);
    return `
        <button type="button" class="record-member"${act('selectPlayer', m['이름'])}>
            <span class="record-ring${statTotal(st) ? '' : ' is-empty'}" style="--win:${statTotal(st) ? ((st.wins / statTotal(st)) * 100).toFixed(1) : 0}%">${avatarHtml(m['SOOP ID'], 'record-member-avatar')}</span>
            <span class="record-member-name">${raceNameHtml(m['종족'], m['이름'], true)}</span>
            <b class="record-member-rate${rateClass(st)}">${rateText(st)}</b>
            <span class="record-member-text">${winLossText(st)}</span>
        </button>`;
}

// 지금 멤버 중 형식별 1위 세 명: 최다 승 · 최고 승률 · 최다 경기
const LEADER_MIN_GAMES = 10;
function renderLeaders() {
    const rows = SiteData.members.filter(isActiveMember).map(m => {
        const stats = findPlayerStats(m['이름']);
        return { m, st: statFor(f => stats[`${f} 전적`], RecordsState.format) };
    });
    const top = (score, list) => list.reduce((a, b) => (score(b.st) > (a ? score(a.st) : 0) ? b : a), null);
    const cards = [
        ['최다 승', top(st => st.wins, rows), st => `${st.wins}승`],
        [
            `승률 1위·${LEADER_MIN_GAMES}경기+`,
            top(
                st => st.wins / statTotal(st),
                rows.filter(x => statTotal(x.st) >= LEADER_MIN_GAMES)
            ),
            rateText,
        ],
        ['최다 경기', top(statTotal, rows), st => `${statTotal(st)}경기`],
    ].filter(([, x]) => x);
    const root = document.getElementById('indiv-leaders');
    root.innerHTML = `<div class="record-leaders">${cards
        .map(
            ([label, { m, st }, value]) => `
        <button type="button" class="record-leader"${act('selectPlayer', m['이름'])}>
            ${memberPhotoHtml(m)}
            <span class="record-leader-body"><span>${label}</span><b class="record-leader-value">${value(st)}</b><b>${escapeHTML(m['이름'])}</b></span>
        </button>`
        )
        .join('')}</div>`;
    watchMemberPhotos(root);
}

function renderIndivSummary() {
    renderLeaders();
    document.getElementById('indiv-summary-filters').innerHTML = summaryFilterHtml(
        RecordsState.format,
        'setRecordFormat'
    );
    const former = SiteData.members.filter(m => !isActiveMember(m));
    const open = !!RecordsState.summaryFormerOpen;
    const grid = (members, attrs = '', cls = '') =>
        `<div class="record-members${cls}"${attrs}>${members.map(memberRecordHtml).join('')}</div>`;
    document.getElementById('indiv-summary-grid').innerHTML =
        grid(SiteData.members.filter(isActiveMember)) +
        (former.length
            ? `<div class="news-load-more-wrap">
            <button type="button" class="news-load-more" aria-expanded="${open}"${act('toggleSummaryFormer', ACT.el)}>이전 멤버 ${chevronDownSvg(14, ` id="indiv-summary-former-chevron" class="chevron-rotatable${open ? ' is-open' : ''}"`)}</button>
        </div>${grid(former, ' id="indiv-summary-former"', ` indiv-summary-former${open ? '' : ' d-none'}`)}`
            : '');
}

function toggleSummaryFormer(btn) {
    RecordsState.summaryFormerOpen = toggleCollapsible('indiv-summary-former', 'indiv-summary-former-chevron');
    btn.setAttribute('aria-expanded', String(RecordsState.summaryFormerOpen));
}

// 전적 화면에 나오는 대학('내전'은 캄몬스타즈 로고)
const recordLogoNames = () => [...SiteData.matches.map(m => m['상대팀']), RECORD_TEAM];

bootPage(
    () => {
        safeInit('팀 전적', renderTeamRecords);
        safeInit('URL 상태 복원', () =>
            PageState.bindRestore(params => {
                const view = recordViewFromParams(params);
                switchStatView(view);
                const member = params.get('member');
                if (view === 'individual' && member) selectPlayer(member);
            })
        );
    },
    {
        siteData: ['members', 'records'],
        logos: recordLogoNames,
        // 로고 목록은 명단을 기다리지 않고 전적 파일이 오면 바로 묻는다(같은 요청은 loadTeamLogos가 같이 쓴다)
        prefetch: () => loadSiteData(['records']).then(() => loadTeamLogos(recordLogoNames())),
        view: params => activateTabView(RECORD_TABS, recordViewFromParams(params)),
    }
);
