// 연혁 탭(관리자 편집은 admin-history.js가 얹는다).
// 자동 항목은 멤버 입단일/퇴단일에서 만들고 관리자 덧붙임은 overrides에, 수동 항목은 items에 있다.

// 키는 CSS .hist-type-*와 맞춘다
const HISTORY_TYPES = {
    founding: '창단',
    join: '입단',
    leave: '퇴단',
    match: '대회',
    event: '경기',
    broadcast: '방송',
    other: '기타',
};

// 영상 링크(YouTube·숲 다시보기)를 팝업(media-lightbox.js)이 받는 값으로. 모르는 주소면 빈 객체
function histVideo(url) {
    const s = String(url || '').trim();
    const yt = s.match(
        /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/
    );
    if (yt) return { youtubeId: yt[1] };
    const soop = soopVodNoFromUrl(s);
    return soop ? { soopVodNo: soop } : {};
}

// javascript: 같은 값을 막으려고 알려진 경로와 https만 받는다
function histSafeImage(path) {
    const s = String(path || '').trim();
    if (/^history\/[\w.-]+\.(jpe?g|png|webp|gif)$/i.test(s)) return storageMediaUrl(s);
    return /^https:\/\//i.test(s) ? s : '';
}

// 관리자 사진 → 숲 미리보기(ststat이 채움) → 유튜브 썸네일
function histThumbUrl(item) {
    const img = histSafeImage(item.image) || histSafeImage(item.videoThumb);
    if (img) return img;
    const { youtubeId } = histVideo(item.youtube);
    return youtubeId ? `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg` : '';
}

function histAutoItems(members) {
    const groups = new Map();
    (members || []).forEach(m => {
        [
            ['join', m['입단일']],
            ['leave', m['퇴단일']],
        ].forEach(([type, date]) => {
            const d = String(date || '').trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
            const id = `auto-${type}-${d}`;
            if (!groups.has(id)) groups.set(id, { id, auto: true, date: d, type, members: [] });
            groups.get(id).members.push(m['이름']);
        });
    });
    return [...groups.values()].map(item => ({
        ...item,
        title:
            item.members.length > 1
                ? `${item.members.length}명 ${HISTORY_TYPES[item.type]}`
                : `${item.members[0]} ${HISTORY_TYPES[item.type]}`,
        desc: '',
    }));
}

function histMergeItems(data, members, includeHidden) {
    const overrides = (data && data.overrides) || {};
    const auto = histAutoItems(members).map(item => {
        const o = overrides[item.id] || {};
        // 멤버는 DB가 정하고, 관리자 괄호 설명은 이름으로 맞춰 붙여 사람이 바뀌어도 어긋나지 않게 한다
        const notes = new Map(
            (Array.isArray(o.members) ? o.members : []).map(e => {
                const p = histParseMember(e);
                return [p.name, p.note];
            })
        );
        return {
            ...item,
            members: item.members.map(name => histFormatMember(name, notes.get(name) || '')),
            title: o.title || item.title,
            desc: o.desc || '',
            youtube: o.youtube || '',
            videoThumb: o.videoThumb || '',
            image: o.image || '',
            ord: o.ord,
            hidden: !!o.hidden,
        };
    });
    const manual = ((data && data.items) || []).map(item => ({
        ...item,
        auto: false,
        members: Array.isArray(item.members) ? item.members : [],
    }));
    return [...auto, ...manual]
        .filter(item => includeHidden || !item.hidden)
        .filter(item => /^\d{4}-\d{2}-\d{2}$/.test(String(item.date || '')))
        .sort((a, b) => b.date.localeCompare(a.date) || histOrder(a) - histOrder(b));
}

// 같은 날 안의 순서. 관리자가 옮기지 않았으면 창단 → 입단 → 그 밖 → 퇴단 순이다.
function histOrder(item) {
    return Number.isFinite(item.ord) ? item.ord : 10 - histTypeOrder(item.type);
}

function histTypeOrder(type) {
    return { leave: 0, event: 1, broadcast: 1, match: 1, join: 2, founding: 3 }[type] ?? 1;
}

// "토마토(선수)" → { name, note }. 그날의 역할이 현재 직책과 다를 수 있어 note는 관리자만 적는다.
function histParseMember(entry) {
    const s = String(entry || '').trim();
    const m = s.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
    return m ? { name: m[1].trim(), note: m[2].trim() } : { name: s, note: '' };
}

function histFormatMember(name, note) {
    return note ? `${name}(${note})` : name;
}

// 단체 입단처럼 이름이 수십 개인 날이 있어 다섯 뒤로는 '+N명' 칸으로 접는다
const HIST_CHIP_VISIBLE = 5;
const HIST_STACK_FACES = 3;

// 참가자 → 멤버: SOOP ID가 있으면 그것으로, 없으면 이름으로 찾는다
function histFindMember(entry, name, members) {
    return (members || []).find(x =>
        entry?.soop_id ? String(x['SOOP ID']) === String(entry.soop_id) : x['이름'] === name
    );
}

function histAvatarSrc(entry, members, avatarUrlFn) {
    const name = typeof entry === 'string' ? entry : (entry && entry.name) || '';
    const m = histFindMember(entry, name, members);
    return m && avatarUrlFn ? avatarUrlFn(m['SOOP ID']) : '';
}

function histMoreChipHtml(rest, members, avatarUrlFn, key) {
    const faces = rest
        .slice(0, HIST_STACK_FACES)
        .map(e => {
            const url = histAvatarSrc(e, members, avatarUrlFn);
            return url
                ? `<img class="hist-stack-face" src="${escapeHTML(url)}" alt="" loading="lazy"${actOn('error', 'imgSwap', ACT.el, 'hist-stack-face', '')}>`
                : `<span class="hist-stack-face"></span>`;
        })
        .join('');
    return `<button type="button" class="hist-chip hist-chip-more" data-hist-more="${key}"
                ${act('histToggleMembers', key)} aria-expanded="false">
                <span class="hist-stack">${faces}</span>
                <span>+${rest.length}명</span>
            </button>`;
}

// 접힌 이름은 펼칠 때 만든다(다 만들어 두면 안 보이는 칸이 전체의 절반이다). 키 → HTML을 만드는 함수
const histRestHtml = new Map();
// 토글로 두면 잘못 눌러 닫히는 일이 잦아 한 번 펼치면 접지 않는다
function histToggleMembers(key) {
    const rest = document.querySelector(`[data-hist-rest="${key}"]`);
    const btn = document.querySelector(`[data-hist-more="${key}"]`);
    if (rest && histRestHtml.has(key)) {
        rest.innerHTML = histRestHtml.get(key)();
        rest.hidden = false;
    }
    if (btn) btn.remove();
}

function histMemberChipHtml(entry, members, avatarUrlFn) {
    const { name, note } =
        entry && typeof entry === 'object' ? { name: String(entry.name || ''), note: '' } : histParseMember(entry);
    const m = histFindMember(entry, name, members);
    const url = m && avatarUrlFn ? avatarUrlFn(m['SOOP ID']) : '';
    const ava = url
        ? `<img class="hist-chip-ava" src="${escapeHTML(url)}" alt="" loading="lazy"${actOn('error', 'imgSwap', ACT.el, 'hist-chip-ava', '')}>`
        : `<span class="hist-chip-ava"></span>`;
    const noteHtml = note ? `<span class="hist-chip-role">${escapeHTML(note)}</span>` : '';
    return `<span class="hist-chip${m ? '' : ' is-unknown'}">${ava}<span>${escapeHTML(name)}</span>${noteHtml}</span>`;
}

// 연혁 참여자 칩 줄. 여섯 명까지는 다 펼치고, 넘으면 다섯 명 뒤를 '+N명' 칸으로 접는다
// ('+N명' 칸이 이름 칸만큼 자리를 먹어 한 명만 남을 때는 접지 않는다).
function histChipsHtml(entries, members, avatarUrlFn, key) {
    if (!entries.length) return '';
    const shown = entries.length <= HIST_CHIP_VISIBLE + 1 ? entries : entries.slice(0, HIST_CHIP_VISIBLE);
    const rest = entries.slice(shown.length);
    const chip = entry => histMemberChipHtml(entry, members, avatarUrlFn);
    if (rest.length) histRestHtml.set(key, () => rest.map(chip).join(''));
    return (
        '<div class="hist-chips">' +
        shown.map(chip).join('') +
        (rest.length
            ? '<span class="hist-chips-rest" data-hist-rest="' +
              escapeHTML(key) +
              '" hidden></span>' +
              histMoreChipHtml(rest, members, avatarUrlFn, escapeHTML(key))
            : '') +
        '</div>'
    );
}

// 일정·휴방의 사람 줄: 겹친 얼굴(최대 넷) + '가 · 나 외 N명' 한 줄. 셋 이상이면 눌러서 전체 이름을 편다
// (연혁 칩처럼 한 번 펼치면 접지 않는다).
const PEOPLE_FACES = 4;
const PEOPLE_NAMES = 2;
function histPeopleRowHtml(entries, members, avatarUrlFn) {
    if (!entries.length) return '';
    const people = entries.map(entry => {
        const name = String(entry.name || entry.soop_id || '');
        return { name, url: histAvatarSrc(entry, members, avatarUrlFn) };
    });
    const faces = people
        .slice(0, PEOPLE_FACES)
        .map(p =>
            p.url
                ? `<img class="people-face" src="${escapeHTML(p.url)}" alt="" loading="lazy"${actOn('error', 'imgSwap', ACT.el, 'people-face', '')}>`
                : '<span class="people-face"></span>'
        )
        .join('');
    const extra = people.length - PEOPLE_NAMES;
    const short =
        people
            .slice(0, PEOPLE_NAMES)
            .map(p => p.name)
            .join(' · ') + (extra > 0 ? ` 외 ${extra}명` : '');
    const body = `<span class="people-faces">${faces}</span><span class="people-names">${escapeHTML(short)}</span>`;
    if (extra <= 0) return `<div class="people-row">${body}</div>`;
    const all = people.map(p => p.name).join(' · ');
    return `<button type="button" class="people-row" data-people-all="${escapeHTML(all)}" aria-expanded="false"${act('histShowPeople', ACT.el)}>${body}</button>`;
}

function histShowPeople(btn) {
    btn.querySelector('.people-names').textContent = btn.dataset.peopleAll;
    btn.setAttribute('aria-expanded', 'true');
    btn.disabled = true;
}

// 형식 필터. 공개·관리자 페이지가 각자 등록한 histRedraw로 다시 그린다.
let histTypeFilter = '';
function histFilterItems(items) {
    return histTypeFilter ? items.filter(x => x.type === histTypeFilter) : items;
}
function histRenderTypeBar(items) {
    const list = document.getElementById('history-type-list');
    if (!list || typeof renderAvatarBar !== 'function') return;
    const types = Object.keys(HISTORY_TYPES).filter(t => items.some(x => x.type === t));
    if (!types.includes(histTypeFilter)) histTypeFilter = '';
    renderAvatarBar(
        'history-type-list',
        avatarSelectAllItemHtml('history-type-all', act('histPickType', ''), `${items.length}`),
        types
            .map(
                t => `<div class="avatar-select-item" id="history-type-${t}" role="button" tabindex="0"${act('histPickType', t)}>
                <span class="avatar-select-name">${HISTORY_TYPES[t]}</span>
                <span class="avatar-select-tier">${items.filter(x => x.type === t).length}</span>
            </div>`
            )
            .join('')
    );
    setActiveAvatarItem(
        'history-type-list',
        document.getElementById(histTypeFilter ? `history-type-${histTypeFilter}` : 'history-type-all')
    );
}
function histPickType(type) {
    histTypeFilter = HISTORY_TYPES[type] ? type : '';
    if (typeof window.histRedraw === 'function') window.histRedraw();
}

const histLoadFailedHtml = () => loadFailedHtml('연혁을 불러오지 못했습니다');

// opts: { members, avatarUrl(soopId), admin }
function histTimelineHtml(items, opts) {
    opts = opts || {};
    if (!items.length) return '<div class="content-state is-boxed">등록된 연혁이 없습니다</div>';
    const byYear = new Map();
    items.forEach(item => {
        const y = item.date.slice(0, 4);
        if (!byYear.has(y)) byYear.set(y, []);
        byYear.get(y).push(item);
    });
    // 최근 해만 펼쳐 두고, 형식을 골랐거나 관리자 화면이면 다 펼친다
    const openAll = !!histTypeFilter || !!opts.admin;
    return [...byYear]
        .map(([year, list], yearIndex) => {
            const rows = list
                .map((item, i) =>
                    histItemHtml(item, {
                        ...opts,
                        firstOfDay: !list[i - 1] || list[i - 1].date !== item.date,
                        lastOfDay: !list[i + 1] || list[i + 1].date !== item.date,
                    })
                )
                .join('');
            const label = `${escapeHTML(year)}년`;
            return yearIndex && !openAll
                ? `<details class="hist-year-fold"><summary>${label}<span>${list.length}건 펼치기</span></summary><ol class="hist-list">${rows}</ol></details>`
                : `<div class="section-title${yearIndex ? ' section-title-spaced' : ''}"><h2 class="section-title-label">${label}</h2><span class="title-count">${list.length}건</span></div><ol class="hist-list">${rows}</ol>`;
        })
        .join('');
}

function histItemHtml(item, opts) {
    const type = HISTORY_TYPES[item.type] ? item.type : 'event';
    const d = new Date(item.date + 'T00:00:00');
    const dateText = isNaN(d) ? item.date : `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAYS[d.getDay()]}`;
    const thumb = histThumbUrl(item);
    const video = histVideo(item.youtube);
    const isVideo = !!(video.youtubeId || video.soopVodNo);
    const key = escapeHTML(item.id);
    // 숲 미리보기는 저장 뒤 ststat 정기 수집이 채운다. 그 전에는 이름만 넣은 판을 둔다(영상 페이지와 같다)
    const media =
        thumb || isVideo
            ? `
            <button type="button" class="hist-media"${act('histOpenMedia', key)} aria-label="${isVideo ? '영상 보기' : '사진 크게 보기'}">
                ${thumb ? `<img src="${escapeHTML(thumb)}" alt="" loading="lazy">` : '<span class="media-thumb-blank">숲</span>'}
                ${isVideo ? '<span class="video-play" aria-hidden="true"></span>' : ''}
            </button>`
            : '';
    const members = (item.members || []).filter(Boolean);
    const chips = histChipsHtml(members, opts.members, opts.avatarUrl, key);
    const adminBar = opts.admin
        ? `
            <div class="hist-admin-bar">
                <span class="hist-move">
                    <button type="button" aria-label="위로" ${opts.firstOfDay ? 'disabled' : ''} ${act('histAdminMove', key, -1)}>▲</button>
                    <button type="button" aria-label="아래로" ${opts.lastOfDay ? 'disabled' : ''} ${act('histAdminMove', key, 1)}>▼</button>
                </span>
                ${item.auto ? '<span class="hist-auto">자동</span>' : ''}${item.hidden ? '<span class="hist-auto is-hidden">숨김</span>' : ''}
                <button type="button" class="edit-btn"${act('histAdminEdit', key)}>수정</button>
                <button type="button" class="delete-btn"${act('histAdminToggleHidden', key)}>${item.hidden ? '보이기' : '숨기기'}</button>
            </div>`
        : '';
    return `
        <li class="hist-item hist-type-${type}${item.hidden ? ' is-hidden' : ''}">
          <div class="hist-card">
            <time class="hist-date" datetime="${escapeHTML(item.date)}">${dateText}</time>
            <div class="hist-main">
                <div class="hist-title">${escapeHTML(item.title || HISTORY_TYPES[type])}<span class="hist-type">${HISTORY_TYPES[type]}</span></div>
                ${item.desc ? `<div class="hist-desc">${escapeHTML(item.desc)}</div>` : ''}
                ${chips}
                ${adminBar}
            </div>
            ${media}
          </div>
        </li>`;
}

let _histItemsById = new Map();
function histRegisterItems(items) {
    _histItemsById = new Map(items.map(it => [String(it.id), it]));
}

function histOpenMedia(id) {
    const item = _histItemsById.get(String(id));
    if (!item) return;
    mediaLightboxOpen({
        caption: `${item.date.replace(/-/g, '.')} · ${item.title || ''}`,
        ...histVideo(item.youtube),
        image: histThumbUrl(item),
    });
}

// 관리자는 숨긴 항목까지 주는 load를 넘긴다. 빈 목록으로 바꾸면 관리자가 그 위에 순서를 저장하게 되므로 실패는 그대로 던진다.
async function histLoadData(load) {
    const data = await (load ? load() : Api.history());
    const out = { items: [], overrides: {} };
    (data || []).forEach(r => {
        const value = {
            title: r.title || '',
            desc: r.description || '',
            members: Array.isArray(r.members) ? r.members : [],
            youtube: r.youtube_url || '',
            videoThumb: r.video_thumb || '',
            image: r.image_path || '',
            hidden: !!r.hidden,
        };
        if (Number.isFinite(r.sort_order)) value.ord = r.sort_order;
        if (r.entry_kind === 'override') out.overrides[r.id] = value;
        else out.items.push({ id: r.id, date: String(r.event_date || ''), type: r.event_type || 'event', ...value });
    });
    return out;
}
