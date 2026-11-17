// 영상 카드와 재생. 홈·영상 페이지가 같이 쓴다. 로드 순서: core.js → api.js → media-lightbox.js → 이 파일

const VideoState = {
    data: { channels: {}, videos: [], picks: [], top: [], shorts: [], total: 0 },
    channelKeys: [], // 등록 순서
    channel: '', // '' = 전체
    next: null,
    client: null,
    requestSeq: 0,
    loading: false,
    failed: false,
};

// DB 행을 카드 계약으로 한 번만 변환한다. 편집 화면도 같은 행의 원래 열을 쓴다.
function videoRow(v) {
    return {
        ...v,
        channel: v.channel_url || '',
        group: v.group_name || '',
        views: Number(v.views) || 0,
    };
}

// api_videos 첫 쪽 요약의 채널 목록 → 채널 주소별 정보
const videoChannelMap = channels =>
    Object.fromEntries(channels.map(ch => [ch.channel_url, { ...ch, name: ch.display_name || ch.title || '' }]));

// bySoopId: 응답마다 한 번 만든 소문자 SOOP ID → 멤버
function memberVideoRow(kind, r, bySoopId) {
    const m = bySoopId.get(String(r.soop_id || '').toLowerCase());
    const soop = kind === 'soop';
    return {
        id: soop ? `soop:${r.video_id}` : String(r.video_id),
        kind,
        title: r.title || '',
        thumb: r.thumb,
        views: Number(r.views) || 0,
        duration: Number(r.duration_sec) || 0,
        short: !!r.short,
        published: r.published || '',
        dateText: soop ? videoBroadcastTime(r.published) : '',
        author: m ? m['이름'] : r.soop_id,
        soopId: r.soop_id,
    };
}

function videoFormatViews(n) {
    n = Number(n) || 0;
    const trim = x => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10).toString();
    if (n >= 1e8) return `${trim(n / 1e8)}억회`;
    if (n >= 1e4) return `${trim(n / 1e4)}만회`;
    if (n >= 1e3) return `${trim(n / 1e3)}천회`;
    return `${n}회`;
}

// RSS 시각은 UTC라 끝에 Z를 붙여 읽는다.
function videoDate(published) {
    const d = new Date(String(published || '') + (/[zZ]|[+-]\d\d:?\d\d$/.test(published || '') ? '' : 'Z'));
    return isNaN(d) ? null : d;
}

function videoAgo(published) {
    const d = videoDate(published);
    if (!d) return '';
    const sec = Math.max(0, (Date.now() - d.getTime()) / 1000);
    if (sec < 3600) return `${Math.max(1, Math.floor(sec / 60))}분 전`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}시간 전`;
    const days = Math.floor(sec / 86400);
    if (days < 7) return `${days}일 전`;
    if (days < 30) return `${Math.floor(days / 7)}주 전`;
    if (days < 365) return `${Math.floor(days / 30)}개월 전`;
    return `${Math.floor(days / 365)}년 전`;
}

// 1:02:03 / 4:05
function videoDuration(sec) {
    sec = Math.floor(Number(sec) || 0);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const ss = String(sec % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

// 다시보기는 언제 방송인지가 중요해 한국 시간으로 날짜·요일·시각을 적는다. 올해가 아니면 연도도.
function videoBroadcastTime(published) {
    const kst = formatKstDateTime(published, true); // YYYY-MM-DD HH:MM:SS KST
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(kst)) return '';
    const year = kst.slice(0, 4) === todayStr().slice(0, 4) ? '' : `${kst.slice(0, 4)}.`;
    const weekday = WEEKDAYS[new Date(`${kst.slice(0, 10)}T00:00:00`).getDay()];
    return `${year}${kst.slice(5, 7)}.${kst.slice(8, 10)}(${weekday}) ${kst.slice(11, 16)}`;
}

function videoChannel(key) {
    return (VideoState.data.channels || {})[key] || {};
}

function videoChannelName(ch) {
    return ch.name || ch.title || '채널';
}

// 데이터에 이상한 주소가 섞여도 따라가지 않게 유튜브·숲 이미지 서버만 쓴다.
// 숲 VOD 썸네일이 없으면 빈 값을 주고 카드가 글자 썸네일로 대신한다.
function videoThumb(v) {
    const t = String(v.thumb || '');
    if (videoIsSoop(v)) return /^https:\/\/[\w.-]+\.(afreecatv\.com|sooplive\.co\.kr|sooplive\.com)\//.test(t) ? t : '';
    return /^https:\/\/i\d?\.ytimg\.com\//.test(t) ? t : `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
}

// kind가 없는 항목은 유튜브다.
function videoIsSoop(v) {
    return v.kind === 'soop' || /^soop:/.test(String(v.id || ''));
}

const soopVodNo = v => String(v.id || '').replace(/^soop:/, '');

function videoChannelAvatar(ch, cls) {
    const t = String(ch.thumb || '');
    const ok = /^https:\/\/(yt\d\.ggpht\.com|yt\d\.googleusercontent\.com|i\d?\.ytimg\.com)\//.test(t);
    const name1 = videoChannelName(ch).slice(0, 1);
    const initial = escapeHTML(name1);
    return ok
        ? `<img class="${cls}" src="${escapeHTML(t)}" alt="" loading="lazy"${actOn('error', 'imgSwap', ACT.el, cls, name1)}>`
        : `<span class="${cls}">${initial}</span>`;
}

// ----- 카드 -----
// 그린 카드의 영상. 카드를 누르면 여기서 찾아 연다
const videoShown = new Map();

function videoCardHtml(v, opts) {
    opts = opts || {};
    videoShown.set(String(v.id), v);
    const ch = videoChannel(v.channel);
    const channelName = v.channel ? videoChannelName(ch) : v.author || (videoIsSoop(v) ? '숲 VOD' : '');
    // 줄을 나눠 쓰면 카드가 길어져 한 줄에 점으로 잇는다.
    // 홈(brief)은 칸이 좁아 조회수를 뺀다.
    // 추천영상은 추가한 날짜를 보여주지 않는다(정렬에만 쓴다).
    const meta = [
        channelName,
        v.views && !opts.brief ? `조회수 ${videoFormatViews(v.views)}` : '',
        opts.pick ? '' : v.dateText || videoAgo(v.published),
    ]
        .filter(Boolean)
        .map(escapeHTML)
        .join(' · ');
    const avatar = v.channel
        ? videoChannelAvatar(ch, 'video-card-avatar')
        : v.soopId
          ? avatarHtml(v.soopId, 'video-card-avatar')
          : '';
    return `
        <article class="video-card${VideoState.client && v.hidden ? ' admin-config-hidden' : ''}">
            <button type="button" class="video-thumb"${act('videoPlay', v.id)} aria-label="${escapeHTML(v.title)} 재생">
                ${videoHiResThumbHtml(v, 'hq720')}
                ${v.duration ? `<span class="video-badge">${videoDuration(v.duration)}</span>` : v.short ? '<span class="video-badge">쇼츠</span>' : ''}
                <span class="video-play" aria-hidden="true"></span>
            </button>
            <div class="video-card-body">
                ${avatar}
                <div class="video-card-text">
                    <button type="button" class="video-card-title"${act('videoPlay', v.id)}>${escapeHTML(v.title)}</button>
                    ${meta ? `<div class="video-card-meta">${meta}</div>` : ''}
                    ${opts.pick && v.note ? `<p class="video-card-note">${escapeHTML(v.note)}</p>` : ''}
                </div>
            </div>
            ${!opts.member && typeof window.videoCardAdminExtra === 'function' ? window.videoCardAdminExtra(v, opts) : ''}
        </article>`;
}

function videoShortHtml(v) {
    videoShown.set(String(v.id), v);
    return `
        <button type="button" class="video-short"${act('videoPlay', v.id)}>
            <span class="video-short-thumb">${videoHiResThumbHtml(v, 'oardefault')}</span>
            <span class="video-short-title">${escapeHTML(v.title)}</span>
            <span class="video-short-meta">${v.views ? `조회수 ${videoFormatViews(v.views)}` : escapeHTML(videoChannelName(videoChannel(v.channel)))}</span>
        </button>`;
}

function videoThumbInnerHtml(v) {
    const t = videoThumb(v);
    return t
        ? `<img src="${escapeHTML(t)}" alt="" loading="lazy"${actOn('error', 'imgSwap', ACT.el, 'media-thumb-blank', '숲')}>`
        : '<span class="media-thumb-blank">숲</span>';
}

// hqdefault(480×360)는 큰 칸에서 흐릿해 더 큰 썸네일을 쓰고, 없으면(120px 이하 회색 그림이나 오류) 되돌린다.
// 같은 크기의 JPG보다 60%쯤 작은 WebP로 받는다(JPG가 있으면 WebP도 있다).
// 카드(16:9): hq720. 쇼츠(9:16): oardefault - hqdefault는 가로 그림 안에 세로 화면이 있어 자르면 흐려진다.
function videoHiResThumbHtml(v, file) {
    if (videoIsSoop(v) || !/^[\w-]{6,}$/.test(String(v.id || ''))) return videoThumbInnerHtml(v);
    const fallback = videoThumb(v);
    return (
        `<img src="https://i.ytimg.com/vi_webp/${v.id}/${file}.webp" alt="" loading="lazy"` +
        `${actOn('error', 'imgSrc', ACT.el, fallback)} data-load="videoThumbCheck">`
    );
}
function videoThumbCheck(img, fallback) {
    if (img.naturalWidth && img.naturalWidth <= 120 && img.src !== fallback) img.src = fallback;
}

function videoPlay(id) {
    const v = videoShown.get(String(id));
    if (!v) return;
    const ch = v.channel ? videoChannelName(videoChannel(v.channel)) : v.author || '';
    const caption = ch ? `${ch} · ${v.title}` : v.title;
    if (videoIsSoop(v)) {
        mediaLightboxOpen({ caption, soopVodNo: soopVodNo(v) });
        return;
    }
    mediaLightboxOpen({ caption, youtubeId: v.id, vertical: !!v.short });
}
