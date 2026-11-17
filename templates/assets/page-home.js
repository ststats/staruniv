/**
 * 홈 페이지: 멤버 띠 + 방송 중 + 오늘 일정 + 기념일 + 최신 영상 + 최근 공지 + 최근 전적.
 * 로드 순서: core.js → api.js → soop.js → media-lightbox.js → video-card.js → 이 파일
 */

// /?/records&view=solo 꼴 공유 링크를 실제 페이지 주소(records/?view=solo)로 보낸다.
(function (l) {
    if (l.search[1] !== '/') return;
    var decoded = l.search
        .slice(1)
        .split('&')
        .map(function (s) {
            return s.replace(/~and~/g, '&');
        })
        .join('?');
    var path = decoded.slice(1),
        q = path.indexOf('?');
    var page = (q === -1 ? path : path.slice(0, q)).replace(/\/+$/, '');
    l.replace(l.pathname + (page ? page + '/' : '') + (q === -1 ? '' : path.slice(q)) + l.hash);
})(window.location);

// <base>가 사이트 루트라 상대 경로가 GitHub Pages(/staruniv/)와 루트 배포 양쪽에서 맞는다.
function newsPageHref(memberName) {
    const qs = new URLSearchParams({ view: 'news' });
    if (memberName) qs.set('member', memberName);
    return `members/?${qs.toString()}`;
}

// ----- 맨 위 띠: 멤버 사진·영상이 비스듬한 칸으로 천천히 흐른다 -----
const HOME_BAND_SEC_PER_MEMBER = 2;
const HOME_BAND_AHEAD = 3;

function renderHomeBand() {
    // 입단순. 입단일을 모르면 뒤로
    const joined = m => m['입단일'] || '9999';
    const members = [...activeMembersWithSoopId()].sort((a, b) => joined(a).localeCompare(joined(b)));
    if (!members.length) return;
    const track = document.getElementById('home-band-track');
    const small = window.matchMedia('(max-width: 767.98px)').matches; // 휴대폰은 칸이 작아 작은 영상으로 충분하다
    const tiles = members.map(m => `<span class="home-band-tile">${memberPhotoHtml(m, small)}</span>`).join('');
    track.innerHTML = tiles + tiles; // 같은 줄을 둘 이어 절반만큼 흐르면 처음과 겹친다
    track.style.animationDuration = `${members.length * HOME_BAND_SEC_PER_MEMBER}s`;
    // 다음 칸이 빈 채로 들어오지 않게 몇 칸 앞서 받아 둔다
    track.addEventListener(
        'play',
        e => {
            let tile = e.target.parentElement;
            for (let i = 0; i < HOME_BAND_AHEAD && (tile = tile.nextElementSibling); i++) {
                const video = tile.querySelector('video');
                if (video) loadPhotoVideo(video);
            }
        },
        true
    );
    watchMemberPhotos(track);
    document.getElementById('home-band-count').textContent = `멤버 ${members.length}명`;
}

// ----- 방송 중 -----
const HOME_LIVE_REFRESH_MS = 60 * 1000;

// 시청자 수 앞 사람 그림
const VIEWER_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="7.5" r="4.5"/><path d="M3.5 21a8.5 8.5 0 0 1 17 0z"/></svg>';

// 시청자 수와 방송 시간은 방송 화면 오른쪽 아래에 얹는다. 방송 화면이 막힌 방송은 멤버 사진으로 대신한다
function homeLiveCardHtml({ member: m, live }) {
    const { broad_no: no, broad_title: title, current_sum_viewer: viewers } = live.broad;
    const elapsed = formatLiveElapsed(live.broadStart);
    const info = [
        viewers != null &&
            `${VIEWER_ICON}<span class="sr-only">시청자 </span>${formatNum(viewers)}<span class="sr-only">명</span>`,
        elapsed,
    ]
        .filter(Boolean)
        .join(' · ');
    return `
        <a class="screen-card" data-broad="${escapeHTML(no)}" href="https://play.sooplive.co.kr/${encodeURIComponent(m['SOOP ID'])}" target="_blank" rel="noopener">
            <span class="screen-card-media">
                <img class="screen-card-img" src="${escapeHTML(liveThumbUrl(no))}" alt=""${actOn('error', 'imgSrc', ACT.el, getProfileImgUrl(m['SOOP ID']) || '')}>
                <span class="live-badge">ON</span>
                <span class="home-live-info">${info}</span>
            </span>
            <span class="screen-card-body">
                <b class="screen-card-name">${nameAvatarHtml(m['SOOP ID'])}${escapeHTML(m['이름'])}</b>
                <span class="screen-card-sub"><span>${escapeHTML(title || '')}</span></span>
            </span>
        </a>`;
}

// 보던 방송은 카드를 그대로 두고 그림과 글만 바꾼다(다시 그리면 깜빡인다)
function drawHomeLive(list) {
    const grid = document.getElementById('home-live-grid');
    const next = document.createElement('template');
    next.innerHTML = list.map(homeLiveCardHtml).join('');
    const cards = [...next.content.children].map(card => {
        const old = grid.querySelector(`[data-broad="${card.dataset.broad}"]`);
        if (!old) return card;
        old.querySelector('img').src = card.querySelector('img').src;
        ['.home-live-info', '.screen-card-body'].forEach(part =>
            old.querySelector(part).replaceWith(card.querySelector(part))
        );
        return old;
    });
    grid.replaceChildren(...cards);
}

// refresh: 이미 그린 화면을 새 값으로 바꾸는 중이라, 실패하면 보던 화면을 둔다
async function renderLiveBroadcasts(refresh = false) {
    const members = SiteDataLoad.errors.has('members') ? [] : activeMembersWithSoopId();
    const settled = await Promise.allSettled(
        members.map(m => getLiveRealtimeStatus(m['SOOP ID']).then(result => ({ member: m, ...result })))
    );
    const results = settled.filter(r => r.status === 'fulfilled' && r.value.ok).map(r => r.value);
    if (refresh && !results.length) return;
    // 시청자가 많은 순. 같으면 멤버 순서, 시청자 수를 모르면 뒤로
    const viewers = r => Number(r.live.broad?.current_sum_viewer ?? -1);
    const list = results.filter(r => r.live).sort((a, b) => viewers(b) - viewers(a));
    const grid = document.getElementById('home-live-grid');
    document.getElementById('home-live-count').textContent = list.length ? `${list.length}명` : '';
    if (list.length) drawHomeLive(list);
    else
        grid.innerHTML = `<p class="home-none">${results.length ? '방송 중인 사람 없음' : '방송 상태를 불러오지 못했습니다'}</p>`;
    grid.setAttribute('aria-busy', 'false');
}

// ----- 오늘 일정 -----
// 명단이 필요 없어 기다리지 않는다. 날짜는 보는 사람의 달력 날짜다.
async function renderHomeToday() {
    const today = todayStr();
    const grid = document.getElementById('home-today-grid');
    document.getElementById('home-today-date').textContent = dayLabel(today);
    let events;
    try {
        events = (await Api.scheduleOn(today)) || [];
    } catch (_) {
        grid.innerHTML = '<p class="home-none">일정을 불러오지 못했습니다</p>';
        return;
    } finally {
        grid.setAttribute('aria-busy', 'false');
    }
    grid.innerHTML = events.length
        ? events
              .sort((a, b) => String(a.event_time || '').localeCompare(String(b.event_time || '')))
              .map(e => {
                  const until = e.end_date && e.end_date > today ? `${dayLabel(e.end_date)}까지` : '';
                  const sub = [e.title ? e.person : '', until].filter(Boolean).join(' · ');
                  return `
        <div class="home-today-card">
            <span class="home-today-time">${escapeHTML(e.event_time || '하루')}</span>
            <span class="home-today-text"><b>${escapeHTML(e.title || e.person || '')}</b>${sub ? `<span>${escapeHTML(sub)}</span>` : ''}</span>
        </div>`;
              })
              .join('')
        : '<p class="home-none">오늘 등록된 일정이 없습니다</p>';
}

// ----- 기념일(생일·입단) -----
// 활동 멤버의 생일과 입단 100일 단위·주년. 오늘부터 7일 안의 것은 사진 카드로 보이고, 오늘 것은 색으로 띄운다.
// 입단 일수는 프로필과 같은 daysBetween(입단일이 1일째). 날짜는 보는 사람의 달력 날짜다.
const ANNIV_DAYS = 7;

function annivDate(text) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(text || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

// 그해의 같은 달·일. 2월 29일은 평년에 2월 28일로 친다.
function sameDayIn(date, year) {
    const d = new Date(year, date.getMonth(), date.getDate());
    return d.getMonth() === date.getMonth() ? d : new Date(year, date.getMonth() + 1, 0);
}

function memberAnniversaries(today) {
    const out = [];
    activeMembersWithSoopId().forEach(m => {
        const birth = annivDate(m['생년월일']);
        const join = annivDate(m['입단일']);
        for (let i = 0; i < ANNIV_DAYS; i++) {
            const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
            const at = { m, i, date: todayStr(d) };
            if (birth && sameDayIn(birth, d.getFullYear()).getTime() === d.getTime())
                out.push({ ...at, kind: '생일', text: '' });
            if (!join || d <= join) continue;
            const years = d.getFullYear() - join.getFullYear();
            const days = daysBetween(m['입단일'], at.date);
            // 주년과 100일 단위가 같은 날이면 주년만
            if (sameDayIn(join, d.getFullYear()).getTime() === d.getTime())
                out.push({ ...at, kind: '입단', text: `${years}주년` });
            else if (days % 100 === 0) out.push({ ...at, kind: '입단', text: `${formatNum(days)}일` });
        }
    });
    return out.sort((a, b) => a.i - b.i || (a.kind === '생일' ? -1 : 1) - (b.kind === '생일' ? -1 : 1));
}

const annivProfileHref = m => `members/?profile=${encodeURIComponent(m['이름'])}`;

// 생년월일은 프로필 묶음에 있다. 명단만으로 다른 구역을 먼저 그리고, 못 받으면 기념일만 조용히 뺀다.
async function renderAnniversaries() {
    await loadSiteData(['profiles']);
    if (SiteDataLoad.errors.has('profiles')) return;
    const events = memberAnniversaries(annivDate(todayStr()));
    if (!events.length) return;
    const grid = document.getElementById('home-anniv-grid');
    grid.innerHTML = events
        .map(
            e => `
        <a class="screen-card" href="${annivProfileHref(e.m)}">
            <span class="screen-card-media">
                ${memberPhotoHtml(e.m, true)}
                <span class="photo-badge${e.i ? '' : ' is-today'}">${e.i ? `D-${e.i}` : '오늘'}</span>
            </span>
            <span class="screen-card-body">
                <b class="screen-card-name">${escapeHTML(e.m['이름'])}</b>
                <span class="screen-card-sub"><span>${e.kind === '생일' ? '생일' : `입단 ${e.text}`} · ${dayLabel(e.date)}</span></span>
            </span>
        </a>`
        )
        .join('');
    watchMemberPhotos(grid);
    document.getElementById('home-anniv').hidden = false;
}

// ----- 최신 영상 -----
// 팬채널과 멤버 유튜브에서 반씩. 팬채널은 드물게 올라와 한데 섞어 최신순으로 뽑으면 늘 밀린다.
// 세로 쇼츠는 가로 칸에 맞지 않아 뺀다. 한쪽이 모자라면 다른 쪽으로 채운다.
const HOME_VIDEOS_SHOWN = 4;

// 채널마다 가장 새 영상 하나씩(최신순)
function latestPerChannel(rows) {
    const latest = new Map();
    rows.forEach(v => {
        const channel = v.channel || v.soopId;
        if (!v.short && !latest.has(channel)) latest.set(channel, v);
    });
    return [...latest.values()];
}

async function renderHomeVideos() {
    const grid = document.getElementById('home-video-grid');
    const [fan, member] = await Promise.allSettled([Api.videos({ p_limit: 20 }), Api.memberVideos('youtube')]);
    let fanRows = [];
    let memberRows = [];
    if (fan.status === 'fulfilled') {
        VideoState.data.channels = videoChannelMap(fan.value.summary?.channels || []);
        fanRows = latestPerChannel(fan.value.videos.map(videoRow));
    }
    if (member.status === 'fulfilled') {
        const bySoopId = new Map(activeMembersWithSoopId().map(m => [String(m['SOOP ID']).toLowerCase(), m]));
        memberRows = latestPerChannel(member.value.videos.map(v => memberVideoRow('youtube', v, bySoopId)));
    }
    const half = HOME_VIDEOS_SHOWN / 2;
    const rest = [...memberRows.slice(half), ...fanRows.slice(half)];
    const time = v => videoDate(v.published)?.getTime() || 0;
    const shown = [...memberRows.slice(0, half), ...fanRows.slice(0, half), ...rest]
        .slice(0, HOME_VIDEOS_SHOWN)
        .sort((a, b) => time(b) - time(a));
    const failed = fan.status === 'rejected' && member.status === 'rejected';
    grid.innerHTML = shown.length
        ? shown.map(v => videoCardHtml(v, { brief: true })).join('')
        : emptyStateHtml(failed ? '영상을 불러오지 못했습니다' : '아직 영상이 없습니다');
    grid.setAttribute('aria-busy', 'false');
}

// ----- 최근 공지 -----
// 한 명이 몰아 쓴 글이 목록을 다 차지하지 않게 멤버당 3개까지
const HOME_NOTICES_PER_MEMBER = 3;
const HOME_NOTICES_SHOWN = 4;
const HOME_NOTICES_FETCH = 30;

// 모아 둔 표(member_posts)에서 최신 글 몇 개만 받아 고른다.
// 걸러서 5개가 안 찼는데 받은 수 = 요청 수라 뒤에 글이 더 있을 수 있으면 null을 돌려 멤버별 조회로 넘긴다.
// 받기는 명단을 기다리지 않고 prefetch에서 시작한다(한 번만 쓴다). 실패하면 null이라 멤버별 조회로 넘어간다.
let recentPostsPrefetch = null;
async function recentNoticesFromStore(activeMembers) {
    const rows = await (recentPostsPrefetch || fetchRecentStoredPosts(HOME_NOTICES_FETCH));
    recentPostsPrefetch = null;
    if (!rows) return null;
    const bySoop = new Map(activeMembers.map(m => [String(m['SOOP ID']).toLowerCase(), m]));
    const perMember = new Map();
    const picked = [];
    sortNewsByDateDesc(rows).forEach(({ soopId, post }) => {
        const m = bySoop.get(soopId);
        const n = perMember.get(soopId) || 0;
        if (!m || n >= HOME_NOTICES_PER_MEMBER) return;
        perMember.set(soopId, n + 1);
        picked.push({ member: m, post });
    });
    if (picked.length < HOME_NOTICES_SHOWN && rows.length >= HOME_NOTICES_FETCH) return null;
    return picked;
}

// 표를 못 읽을 때: 멤버마다 첫 페이지를 받아 섞는다.
async function recentNoticesPerMember(activeMembers) {
    const stored = await fetchStoredMemberPosts();
    const settled = await Promise.allSettled(
        activeMembers.map(async m => {
            const { posts } = await fetchMemberFeed(m['SOOP ID'], 1, stored);
            return posts.slice(0, HOME_NOTICES_PER_MEMBER).map(post => ({ member: m, post }));
        })
    );
    return sortNewsByDateDesc(settled.filter(r => r.status === 'fulfilled').flatMap(r => r.value));
}

// 먼저 모아 둔 표에서, 안 되면 멤버별 조회로.
async function renderLatestNotices() {
    const container = document.getElementById('home-notice-list');
    if (!container) return;
    container.setAttribute('aria-busy', 'true');
    const noNoticeHtml = emptyStateHtml('최근 공지가 없습니다');
    if (typeof SiteDataLoad !== 'undefined' && SiteDataLoad.errors.has('members')) {
        container.innerHTML = emptyStateHtml('멤버 정보를 불러오지 못해 최근 공지를 확인할 수 없습니다');
        container.setAttribute('aria-busy', 'false');
        return;
    }
    const activeMembers = activeMembersWithSoopId();

    if (activeMembers.length === 0) {
        container.innerHTML = noNoticeHtml;
        container.setAttribute('aria-busy', 'false');
        return;
    }

    const latest = (await recentNoticesFromStore(activeMembers)) || (await recentNoticesPerMember(activeMembers));

    container.innerHTML = latest.length
        ? latest
              .slice(0, HOME_NOTICES_SHOWN)
              .map(({ member: m, post }) =>
                  noticeCardHtml(noticeCardFields(m, post), { href: newsPageHref(m['이름']) })
              )
              .join('')
        : noNoticeHtml;
    container.setAttribute('aria-busy', 'false');
}

// ----- 최근 전적: 승패가 난 최근 경기(내전처럼 승패가 없는 경기는 뺀다)와 그 승률 -----
const HOME_RECORD_MATCHES = 10;
async function renderHomeRecord() {
    const root = document.getElementById('home-record');
    await loadSiteData(['records']);
    root.setAttribute('aria-busy', 'false');
    if (!SiteData.matches.length) {
        root.innerHTML = '<div class="content-state">전적을 불러오지 못했습니다</div>';
        return;
    }
    const recent = newestFirst(SiteData.matches.filter(m => ['승', '패'].includes(m['최종 결과']))).slice(
        0,
        HOME_RECORD_MATCHES
    );
    const count = result => recent.filter(m => m['최종 결과'] === result).length;
    const st = { wins: count('승'), losses: count('패') };
    root.innerHTML = `
        <div class="home-record-total"><b>${rateText(st)}</b><span>${winLossText(st)}</span>${winLossBar(st)}</div>
        <ul class="home-record-matches">${recent.map(homeMatchHtml).join('')}</ul>`;
    await loadTeamLogos(recent.map(m => m['상대팀']));
    swapTeamLogoFallbacks(root);
}

function homeMatchHtml(m) {
    const cls = { 승: ' is-win', 패: ' is-lose' }[m['최종 결과']] || '';
    return `<li class="home-record-match">
        ${teamLogoHtml(m['상대팀'], 32)}
        <span class="home-record-text">
            <b>${escapeHTML(m['상대팀'])}</b>
            <span><b class="home-record-score${cls}">${escapeHTML(m['최종 결과'])} ${escapeHTML(m['세트 결과'])}</b> · ${escapeHTML(String(m['날짜']).slice(5).replace('-', '.'))}</span>
        </span>
    </li>`;
}

// 위 칸이 뒤늦게 커져 아래가 밀리지 않게, 오늘 일정이 정해지면 방송 중을, 방송·기념일까지 정해지면 나머지를 보인다.
// 늦으면 기다리지 않는다
const HOME_REST_WAIT_MS = 4000;
const showHomeLive = () => document.getElementById('home-body').classList.remove('is-today-pending');
const showHomeRest = () => document.getElementById('home-body').classList.remove('is-pending');
setTimeout(() => {
    showHomeLive();
    showHomeRest();
}, HOME_REST_WAIT_MS);

const homeToday = renderHomeToday()
    .catch(e => console.error('오늘 일정 표시 실패:', e))
    .finally(showHomeLive);
bootPage(
    () => {
        safeInit('멤버 띠', renderHomeBand);
        const live = renderLiveBroadcasts()
            .catch(e => console.error('방송 중 표시 실패:', e))
            .finally(() =>
                refreshWhileVisible(() => renderLiveBroadcasts(true).catch(e => console.warn(e)), HOME_LIVE_REFRESH_MS)
            );
        const anniv = renderAnniversaries().catch(e => console.error('기념일 표시 실패:', e));
        Promise.all([homeToday, live, anniv]).then(showHomeRest);
        reloadOnNewDay();
        safeInit('최신 영상', renderHomeVideos);
        safeInit('최근 공지', renderLatestNotices);
        safeInit('최근 전적', renderHomeRecord);
    },
    {
        prefetch: () => {
            recentPostsPrefetch = fetchRecentStoredPosts(HOME_NOTICES_FETCH);
            fetchLiveBroadcasts().catch(() => {});
            loadSiteData(['profiles']);
        },
    }
); // 명단을 기다리지 않고 받아 둔다
