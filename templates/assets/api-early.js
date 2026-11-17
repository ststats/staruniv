// 데이터 기억과 이른 요청. <head>의 작은 파일이라 큰 스크립트(core.js 등)를 받는 동안 첫 데이터 요청이 먼저 떠난다.
// 받은 결과와 기억해 둔 값은 api.js(apiCall)가 쓴다.

// 페이지를 옮길 때마다 같은 목록을 다시 받지 않게 이 탭에 잠깐 기억한다(초). 여기 없는 함수는 늘 새로 받는다.
// 새로고침하면 새로 받는다.
const API_CACHE_SECONDS = {
    api_site_members: 120,
    api_member_profiles: 120,
    api_site_nav: 120,
    api_university_logos: 120,
    api_tier_members: 120,
    api_team_order: 120,
    api_tools: 120,
    api_holidays: 3600,
    api_history: 60,
    api_schedule: 60,
    api_schedule_on: 60,
    api_recent_posts: 60,
    api_member_posts: 60,
    api_member_videos: 60,
    api_stats_dates: 60,
    player_stats: 60,
    api_live: 20,
    api_live_ids: 20,
};
const API_CACHE_PREFIX = 'staruniv-api:';
const apiCacheSince = performance.getEntriesByType?.('navigation')[0]?.type === 'reload' ? performance.timeOrigin : 0;
function clearApiCache() {
    try {
        Object.keys(sessionStorage)
            .filter(k => k.startsWith(API_CACHE_PREFIX))
            .forEach(k => sessionStorage.removeItem(k));
    } catch (_) {}
}
const apiCacheKey = (fn, values) => `${API_CACHE_PREFIX}${fn}:${JSON.stringify(values)}`;
// 아직 쓸 수 있는 기억이면 { data }, 아니면 null
function readApiCache(fn, values = {}) {
    try {
        const saved = JSON.parse(sessionStorage.getItem(apiCacheKey(fn, values)) || 'null');
        const age = saved ? Date.now() - saved.at : -1;
        return age >= 0 && age < API_CACHE_SECONDS[fn] * 1000 && saved.at >= apiCacheSince ? saved : null;
    } catch (_) {
        return null;
    }
}
function writeApiCache(fn, values, data) {
    const text = JSON.stringify({ at: Date.now(), data });
    try {
        sessionStorage.setItem(apiCacheKey(fn, values), text);
    } catch (_) {
        clearApiCache(); // 자리가 없으면 비우고 다음 응답부터 다시 담는다
    }
}

// 주소 → 떠난 요청. api.js가 같은 주소를 부르면 한 번만 꺼내 쓴다.
const earlyApiRequests = new Map();
function takeEarlyApiRequest(url) {
    const request = earlyApiRequests.get(url);
    earlyApiRequests.delete(url);
    return request;
}
// base.html이 data-rpc에 그 페이지가 꼭 부르는 함수(인자 없는 것만)를 적는다.
// 이름 끝의 ?는 기본 탭에서만 쓴다는 뜻이라 주소에 view가 있으면 보내지 않는다.
(() => {
    const names = (document.currentScript?.dataset.rpc || '').split(' ').filter(Boolean);
    const { url, key } = window.STARUNIV_SUPABASE_CONFIG || {};
    if (!names.length || !url || !key) return;
    const hasView = new URLSearchParams(location.search).has('view');
    names.forEach(name => {
        const fn = name.replace('?', '');
        if ((name !== fn && hasView) || readApiCache(fn)) return;
        const href = `${url.replace(/\/$/, '')}/rest/v1/rpc/${fn}?apikey=${encodeURIComponent(key)}`;
        const controller = new AbortController();
        const response = fetch(href, { signal: controller.signal });
        response.catch(() => {}); // 실패하면 api.js가 새로 보낸다
        earlyApiRequests.set(href, { response, controller });
    });
})();
