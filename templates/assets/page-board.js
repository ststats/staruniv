/**
 * 티어표 > 현황판 - 대학 카드(로고 · 창단일 · 우승 횟수 · 인원)를 창단일 순(api_team_order)으로 보여주고,
 * 누르면 그 자리에서 선수 명단이 펼쳐진다. 선수를 누르면 멤버 페이지와 같은 프로필 화면(core.js openProfilePage)을 연다.
 * 주소: tier/?view=board[&profile=SOOP아이디]
 */

const BoardState = {
    init: null,
    byKey: {}, // soopId(소문자) -> 선수
};

async function boardEnter(params) {
    BoardState.init = BoardState.init || boardInit();
    await BoardState.init;
    const key = params && params.get('profile');
    if (key && BoardState.byKey[key]) boardOpenProfile(key);
    else closeProfilePage();
}

async function boardInit() {
    const root = document.getElementById('board-root');
    let members, teams;
    try {
        [members, teams] = await Promise.all([fetchTierMembers(), Api.teamOrder()]);
        if (!members) throw new Error('티어 명단이 비어 있습니다');
    } catch (e) {
        console.error('현황판을 불러오지 못했습니다:', e);
        root.innerHTML = loadFailedHtml('현황판을 불러오지 못했습니다');
        BoardState.init = null;
        return;
    }
    members.forEach(m => {
        BoardState.byKey[tierIdKey(m)] = m;
    });

    // 표에 있는 대학만, 창단일 순
    const byTeam = new Map();
    members.forEach(m => {
        if (!byTeam.has(m.team)) byTeam.set(m.team, []);
        byTeam.get(m.team).push(m);
    });
    const shown = teams.filter(t => byTeam.has(t.name));
    // 저장해 둔 로고는 바로 나오고, 처음 받는 로고는 도착하면 첫 글자 배지와 바뀐다
    const logos = loadTeamLogos(shown.map(t => t.name));
    root.innerHTML = shown.length
        ? shown.map((t, i) => boardTeamHtml(t, `board-team-${i}`, byTeam.get(t.name))).join('')
        : emptyStateHtml('표시할 대학이 없습니다');
    logos.then(() => swapTeamLogoFallbacks(root));
}

// 현황판 직책은 대학 기준이다: 직책이 없으면 학생, 코치는 교수(선수도 학생)로 센다.
// 캄몬의 감독·코치·선수는 야구단 컨셉이라 멤버 페이지에서만 쓴다. 수장 > 교수 > 학생 순이고, 그 밖의 직책은 맨 끝
const BOARD_ROLE_ALIAS = { 코치: '교수', 선수: '학생' };
const BOARD_ROLE_RANK = { 수장: 0, 교수: 1, 학생: 2 };
function boardRole(m) {
    const role = m.role || '학생';
    return BOARD_ROLE_ALIAS[role] || role;
}
function boardRoleRank(role) {
    return BOARD_ROLE_RANK[role] ?? 3;
}

function boardRoleCounts(list) {
    const count = new Map();
    list.forEach(m => count.set(boardRole(m), (count.get(boardRole(m)) || 0) + 1));
    return [...count].sort(([a], [b]) => boardRoleRank(a) - boardRoleRank(b) || a.localeCompare(b, 'ko'));
}

// 대학 칸은 펨코 티어표의 그 대학 구역 색(teams.board_color)으로 칠한다. 색이 없는 대학은 흰 카드.
// 글씨는 흰색이 기본이고, 흰 글씨가 거의 안 보이는 아주 밝은 색(더블비 노랑 등)만 어두운 글씨(대비 2 미만)
function boardColorAttrs(hex) {
    if (!/^#[0-9a-f]{6}$/i.test(String(hex || ''))) return 'class="board-team-head"';
    const [r, g, b] = [1, 3, 5].map(i => {
        const v = parseInt(hex.slice(i, i + 2), 16) / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    const light = 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) < 2;
    return `class="board-team-head has-color${light ? ' is-light' : ''}" style="--board-color:${hex}"`;
}

function boardTeamHtml(team, id, list) {
    const founded = String(team.founded || '').replace(/-/g, '.');
    // 명단은 직책 순, 같은 직책은 티어 순(같은 티어는 받은 순서)
    const members = [...list].sort(
        (a, b) =>
            boardRoleRank(boardRole(a)) - boardRoleRank(boardRole(b)) ||
            tierIndex(tierGroupKey(a)) - tierIndex(tierGroupKey(b))
    );
    return `
    <section class="board-team">
        <button type="button" ${boardColorAttrs(team.color)} aria-expanded="false" aria-controls="${id}"${act('toggleBoardTeam', ACT.el)}>
            <span class="board-team-logo">${teamLogoHtml(team.name, 42)}</span>
            <span class="board-team-line"><strong>${escapeHTML(team.name)}</strong><strong>${list.length}명</strong></span>
            <span class="board-team-meta">${founded ? `${escapeHTML(founded)} 창단 · ` : ''}우승 ${team.wins || 0}회</span>
            <span class="board-team-roles">${boardRoleCounts(list)
                .map(([role, n]) => `<span>${escapeHTML(role)} ${n}</span>`)
                .join('')}</span>
        </button>
        <div class="tier-chip-list board-members" id="${id}" hidden>${members.map(boardCardHtml).join('')}</div>
    </section>`;
}

function toggleBoardTeam(btn) {
    const open = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(open));
    const team = btn.closest('.board-team');
    team.classList.toggle('is-open', open);
    document.getElementById(btn.getAttribute('aria-controls')).hidden = !open;
    // 펼친 카드가 한 줄을 다 쓰며 아래로 내려갈 수 있다
    if (open) team.scrollIntoView({ block: 'nearest' });
}

function boardCardHtml(m) {
    return `
            <button type="button" class="tier-card board-card"${act('boardOpenProfile', tierIdKey(m))}>
                <span class="tier-card-media">${avatarHtml(m.id, 'tier-card-avatar')}</span>
                <span class="tier-card-text">
                    <b class="tier-card-name">${escapeHTML(m.nickname)}</b>
                    <span class="tier-card-sub">${m.race ? raceBadgeHtml(m.race) : ''}<span>${escapeHTML(tierLabel(m.tier))}</span></span>
                </span>
            </button>`;
}

// 입단 티어·활동기간은 캄몬 입단 기록이라 없고, 소속 전적은 캄몬 멤버만 있다
function boardOpenProfile(key) {
    const m = BoardState.byKey[key];
    openProfilePage({
        name: m.nickname,
        sub: [boardRole(m), tierLabel(m.tier), RACE_NAMES[raceShortLabel(m.race)]],
        member: { 'SOOP ID': m.id },
        back: '현황판',
        facts: [
            ['소속', m.team],
            ['성별', m.gender],
            ['생년월일', m.birthDate],
            ['MBTI', m.mbti],
        ],
        eloId: m.eloId,
        recordName: m.memberName,
        youtube: m.youtube,
        activity: async () =>
            (await Api.statsLatest([m.id])).find(r => String(r.soop_id || '').toLowerCase() === key) || null,
        close: () => PageState.update({ view: 'board' }),
    });
    PageState.update({ view: 'board', profile: key });
}
