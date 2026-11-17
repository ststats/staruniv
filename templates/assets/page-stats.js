/**
 * 방송통계 페이지: 남/여 멤버별 방송 지표 순위. (core.js → api.js → 이 파일)
 * URL: /stats/[?view=hours|viewers|viewership|sponsor|winrate][&month=YYYY-MM]  (month가 없으면 가장 최근 달)
 */

// 스폰승률 순위에 올리는 최소 판수(이보다 적으면 승률 순위 뒤로)
const SPONSOR_RATE_MIN = 10;
// format은 행(멤버 객체)을, formatValue는 요약 타일 합계(숫자 하나)를 받는다.
const SYNERGY_METRICS = {
    balloons: {
        label: '별풍선',
        url: 'balloons',
        format: m => formatCount(m.balloons, '개'),
        formatValue: v => formatCount(v, '개'),
    },
    broadcast_seconds: {
        label: '방송시간',
        url: 'hours',
        format: m => formatSecondsToHM(m.broadcast_seconds),
        formatValue: v => formatSecondsToHM(v),
    },
    cumulative_viewers: {
        label: '누적시청자',
        url: 'viewers',
        format: m => formatCount(m.cumulative_viewers, '명'),
        formatValue: v => formatCount(v, '명'),
    },
    // 뷰어십 = 시청자 수 × 방송 시간(시너지와 같은 값). 집계 시작 전 달은 null이라 '-'.
    viewership_seconds: {
        label: '뷰어십',
        url: 'viewership',
        format: m => (m.viewership_seconds === null ? '-' : formatViewershipHours(m.viewership_seconds)),
        summarize: rows => {
            const values = rows.map(m => m.viewership_seconds).filter(v => v !== null);
            const total = values.reduce((n, v) => n + v, 0);
            return values.length
                ? { total: formatViewershipHours(total), avg: formatViewershipHours(total / values.length) }
                : { total: '-', avg: '-' };
        },
    },
    sponsor: {
        label: '스폰판수',
        url: 'sponsor',
        format: m => formatCount(sponsorGames(m), '판'),
        sortValue: sponsorGames,
        formatValue: v => formatCount(v, '판'),
    },
    // 판수가 적으면 승률이 튀므로(1전 1승 = 100%) SPONSOR_RATE_MIN판 미만은 승률순 뒤에 판수순으로 둔다.
    sponsor_rate: {
        label: '스폰승률',
        url: 'winrate',
        format: m => (sponsorGames(m) ? formatSponsorRecord(m.sponsor_wins, m.sponsor_losses) : '-'),
        sortValue: m => {
            const games = sponsorGames(m);
            if (games >= SPONSOR_RATE_MIN) return 2 + (m.sponsor_wins || 0) / games + games * 1e-9;
            return games * 1e-6;
        },
        totals: { total: '전체 승률', avg: '평균 승률' },
        help: {
            title: '스폰승률',
            lead: '고른 달의 스폰 경기 승패와 승률입니다',
            rows: [
                ['순위', `${SPONSOR_RATE_MIN}판 이상 둔 멤버를 승률순으로, 그보다 적은 멤버는 그 뒤에 판수순`],
                ['0판', '목록에 - 로 표시'],
                ['전체 승률', '모든 멤버의 승 합 ÷ 판 합'],
                ['평균 승률', `${SPONSOR_RATE_MIN}판 이상 둔 멤버 승률의 평균`],
            ],
            note: `판수가 적으면 승률이 크게 흔들려(1전 1승 = 100%) 순위 기준을 ${SPONSOR_RATE_MIN}판으로 뒀습니다`,
        },
        summarize: rows => {
            const wins = rows.reduce((n, m) => n + (m.sponsor_wins || 0), 0);
            const games = rows.reduce((n, m) => n + sponsorGames(m), 0);
            const rated = rows.filter(m => sponsorGames(m) >= SPONSOR_RATE_MIN);
            const avg = rated.reduce((n, m) => n + (m.sponsor_wins || 0) / sponsorGames(m), 0) / (rated.length || 1);
            return {
                total: games ? `${((wins / games) * 100).toFixed(1)}%` : '-',
                avg: rated.length ? `${(avg * 100).toFixed(1)}%` : '-',
            };
        },
    },
};
function sponsorGames(m) {
    return (m.sponsor_wins || 0) + (m.sponsor_losses || 0);
}

// 주소에 없으면 어드민 기본 탭. 모르는 값('constructor' 같은 프로토타입 이름 포함)은 별풍선.
function synergyMetricFromUrl(urlValue) {
    urlValue = urlValue || runtimeDefaultSubtab('stats', 'balloons');
    const found = Object.keys(SYNERGY_METRICS).find(key => SYNERGY_METRICS[key].url === urlValue);
    return found || 'balloons';
}

function synergyMetricConfig(metric) {
    return hasOwn(SYNERGY_METRICS, metric) ? SYNERGY_METRICS[metric] : null;
}

// 최신순. 받기 전이나 실패하면 빈 목록이라 달 고르기를 숨긴다.
let SynergyMonths = [];
// 요청이 겹칠 때(달을 빨리 여러 번 누름) 마지막으로 고른 달의 결과만 그린다.
let _synergyLoadSeq = 0;

async function loadSynergyData(month = SynergyState.month) {
    const seq = ++_synergyLoadSeq;
    SynergyState.loading = true;
    renderSynergyLists();
    try {
        const result = await fetchSynergyResult(month);
        if (seq !== _synergyLoadSeq) return;
        SynergyState.loading = false;
        applySynergyResult(month, result);
        const updated = formatKstDateTime(SynergyState.updatedAt, false);
        document.getElementById('synergy-updated').textContent = updated ? `${updated.replace(/-/g, '.')} 기준` : '';
        renderSynergyMonthSelect();
        renderSynergyLists();
    } catch (e) {
        if (seq !== _synergyLoadSeq) return;
        SynergyState.loading = false;
        SynergyState.failed = true;
        console.error(e);
        document.getElementById('synergy-updated').textContent = '';
        renderSynergyLists();
    }
}

function loadSynergyMonths() {
    return fetchSynergyMonths().then(
        months => {
            SynergyMonths = months;
            const key = synergyMonthKey(SynergyState.month);
            if (key !== SynergyState.month) setSynergyMonth(key);
            else renderSynergyMonthSelect();
        },
        err => console.error(err)
    );
}

// 최근 달은 month 값을 비운다(주소에 안 남고, 새 달이 되면 자연히 그 달을 보게). 목록에 없는 달도 최근 달로 본다.
function synergyMonthKey(month) {
    if (!SynergyMonths.length) return month || '';
    return SynergyMonths.slice(1).some(m => m.month === month) ? month : '';
}

function synergyMonthLabel(month) {
    const [y, m] = String(month).split('-').map(Number);
    return `${y}년 ${m}월`;
}

function renderSynergyMonthSelect() {
    const select = document.getElementById('synergy-month');
    if (!select || !SynergyMonths.length) return;
    select.hidden = SynergyMonths.length < 2;
    if (select.options.length !== SynergyMonths.length)
        select.innerHTML = SynergyMonths.map(
            ({ month }) => `<option value="${escapeHTML(month)}">${synergyMonthLabel(month)}</option>`
        ).join('');
    select.value = SynergyState.month || SynergyMonths[0].month;
}

function setSynergyMonth(month) {
    const key = synergyMonthKey(month);
    if (key === SynergyState.month && SynergyState.data && !SynergyState.failed && isSynergyResultFresh(key)) return;
    SynergyState.month = key;
    renderSynergyMonthSelect();
    syncSynergyUrl();
    loadSynergyData(key);
}

// 주소를 처음 읽기 전에 쓰면 주소의 month가 읽히기도 전에 지워진다.
let synergyUrlRestored = false;
function syncSynergyUrl() {
    if (!synergyUrlRestored) return;
    const config = synergyMetricConfig(SynergyState.metric);
    const view = config ? config.url : SynergyState.metric;
    PageState.update({
        view: view !== runtimeDefaultSubtab('stats', 'balloons') ? view : '',
        month: SynergyState.month,
    });
}

function setSynergyMetric(metric, refresh = true) {
    SynergyState.metric = metric;
    staticAll('#synergy-metric-filter .sub-tab').forEach(el => {
        const on = el.dataset.metric === metric;
        el.classList.toggle('active', on);
        el.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (refresh && SynergyState.data && !isSynergyResultFresh(SynergyState.month)) loadSynergyData();
    else renderSynergyLists();
    syncSynergyUrl();
}

const synergySortValue = m => {
    const config = synergyMetricConfig(SynergyState.metric);
    return config && config.sortValue ? config.sortValue(m) : m[SynergyState.metric] || 0;
};

// 막대는 그 목록 1위 대비 길이
function synergyRowHtml(m, idx, max) {
    const ours = m.ourMember;
    // 알 수 없는 지표(직접 호출)면 스폰판수 형식으로 표시
    const config = synergyMetricConfig(SynergyState.metric) || SYNERGY_METRICS.sponsor;
    const width = max ? (synergySortValue(m) / max) * 100 : 0;
    return `
        <li class="synergy-row">
            <span class="synergy-rank">${idx + 1}</span>
            ${avatarHtml(ours['SOOP ID'], 'synergy-avatar')}
            <span class="synergy-row-main">
                <span class="synergy-row-text"><b>${escapeHTML(ours['이름'] || m.nickname)}</b><b>${escapeHTML(config.format(m))}</b></span>
                <span class="rate-bar"><span style="width:${width.toFixed(1)}%"></span></span>
            </span>
        </li>`;
}

function sortSynergyRows(rows) {
    return rows.slice().sort((a, b) => synergySortValue(b) - synergySortValue(a));
}

function renderSynergyTopPhoto(top) {
    const box = document.getElementById('synergy-top-photo');
    const ours = top ? top.ourMember : null;
    const plain = !memberPhotoUrl(ours);
    const html = !ours ? '' : plain ? profileAvatarInnerHtml(ours['SOOP ID']) : memberPhotoHtml(ours);
    if (box.dataset.html === html) return; // 같은 사진이면 다시 그리지 않는다(영상이 처음부터 다시 돌지 않게)
    box.dataset.html = html;
    box.classList.toggle('is-plain', plain);
    box.innerHTML = html;
    watchMemberPhotos(box);
}

// 합계·평균은 정렬 기준값(readValue)으로 센다(스폰판수는 승+패).
function renderSynergySummary(rows) {
    const config = synergyMetricConfig(SynergyState.metric) || SYNERGY_METRICS.sponsor;
    const fmt = v => (config.formatValue ? config.formatValue(v) : formatNum(Number(v)));
    const setText = (id, text) => {
        document.getElementById(`synergy-sum-${id}`).textContent = text;
    };
    const month = SynergyState.month || (SynergyMonths[0] && SynergyMonths[0].month) || todayStr().slice(0, 7);
    const monthText = `${Number(month.slice(5))}월`;
    const labels = { total: '합계', avg: '한 사람 평균', ...config.totals };
    setText('label', `${monthText} ${config.label} 1위`);
    setText('total-label', `${monthText} ${labels.total}`);
    setText('avg-label', labels.avg);
    // 지표가 바뀔 때만 다시 그린다(열어 둔 설명이 데이터 갱신에 닫히지 않게)
    const helpBox = document.getElementById('synergy-summary-help');
    if (helpBox.dataset.metric !== SynergyState.metric) {
        helpBox.dataset.metric = SynergyState.metric;
        helpBox.innerHTML = config.help ? helpBadgeHtml(config.help) : '';
    }

    const top = rows[0];
    let sum = { total: '-', avg: '-' };
    if (rows.length && config.summarize) sum = config.summarize(rows);
    else if (rows.length) {
        const total = rows.reduce((acc, m) => acc + (Number(synergySortValue(m)) || 0), 0);
        sum = { total: fmt(total), avg: fmt(Math.round(total / rows.length)) };
    }
    setText('total', sum.total);
    setText('avg', sum.avg);
    setText('count', rows.length ? `${rows.length}명` : '-');
    setText('top', top ? top.ourMember['이름'] || top.nickname || '-' : '-');
    setText('top-value', top ? config.format(top) : '');
    renderSynergyTopPhoto(top);
}

function renderSynergyLists() {
    // 실패하면 이전 달 데이터가 남아 있어도 그리지 않는다(새 달 수치처럼 보이지 않게)
    if (SynergyState.loading || SynergyState.failed) {
        renderSynergySummary([]);
        const note = SynergyState.loading ? '불러오는 중' : loadFailedHtml('데이터를 불러오지 못했습니다', '');
        ['male', 'female'].forEach(key => {
            document.getElementById(`synergy-list-${key}`).innerHTML = `<li class="content-state">${note}</li>`;
        });
        return;
    }
    if (!SynergyState.data) return;
    const active = SynergyState.data.filter(m => m.active);
    // 요약은 남녀를 합친 전체 순위를 기준으로 한다.
    renderSynergySummary(sortSynergyRows(active));
    [
        ['male', '남자'],
        ['female', '여자'],
    ].forEach(([key, gender]) => {
        const rows = sortSynergyRows(active.filter(m => m.ourMember['성별'] === gender));
        const max = rows.length ? synergySortValue(rows[0]) : 0;
        document.getElementById(`synergy-list-${key}`).innerHTML = rows.length
            ? rows.map((m, i) => synergyRowHtml(m, i, max)).join('')
            : '<li class="content-state">표시할 멤버가 없습니다</li>';
    });
}

bootPage(
    () => {
        // 주소의 달을 먼저 읽고 그 달을 받는다(뒤로·앞으로 갈 때도 같은 순서)
        safeInit('URL 상태 복원', () =>
            PageState.bindRestore(params => {
                const month = synergyMonthKey(
                    /^\d{4}-\d{2}$/.test(params.get('month') || '') ? params.get('month') : ''
                );
                const changed = month !== SynergyState.month;
                SynergyState.month = month;
                synergyUrlRestored = true;
                setSynergyMetric(synergyMetricFromUrl(params.get('view')), false);
                if (changed || !SynergyState.data || !isSynergyResultFresh(month)) {
                    renderSynergyMonthSelect();
                    loadSynergyData(month);
                }
            })
        );
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && !isSynergyResultFresh(SynergyState.month)) loadSynergyData();
        });
        safeInit('방송통계 달 목록', loadSynergyMonths);
    },
    {
        prefetch: () => fetchSynergyMonths().catch(() => {}),
        view: params => {
            const metric = synergyMetricFromUrl(params.get('view'));
            staticAll('#synergy-metric-filter .sub-tab').forEach(el => {
                el.classList.toggle('active', el.dataset.metric === metric);
                el.setAttribute('aria-selected', el.dataset.metric === metric ? 'true' : 'false');
            });
        },
    }
);
