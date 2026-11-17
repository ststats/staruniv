// 페이지 연기 테스트: 가짜 데이터로 공개 페이지를 열어 오류·로딩 멈춤 없이 그려지는지 본다.
// 브라우저가 필요해 npm test와 따로 돈다(npm run test:pages). 브라우저: CHROME 환경 변수, 없으면 설치된 크롬.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium, devices } = require('playwright-core');
const fixture = require('../fixtures/supabase-fake.js');
const adminForms = require('./admin-forms.js');

const ROOT = path.join(__dirname, '..', '..');
const DOCS = path.join(ROOT, 'docs');
const FAKE = 'https://fake.supabase.co';

const PAGES = [
    'index.html',
    'members/',
    'members/?view=news',
    'records/',
    'records/?view=solo',
    'stats/',
    'schedule/',
    'schedule/?view=history',
    'video/',
    'video/?view=pick',
    'video/?view=replay',
    'video/?view=replay&member=' + encodeURIComponent('나래'),
    'video/?view=youtube',
    'video/?view=youtube&member=' + encodeURIComponent('나래'),
    'tier/',
    'tier/?view=board',
    'tier/?view=h2h&p1=1000&p2=1003',
    'tier/?view=analysis&p=1000',
    'tier/?view=entry',
    'tools/',
    'tools/?view=recap',
    // 리캡: SOOP 통계 페이지 코드가 넘겨 주는 모양 그대로
    'tools/?view=recap#recap=%7B%22v%22%3A1%2C%22s%22%3A1791817200000%2C%22b%22%3A%5B%5B%22Calm_%EB%82%98%EB%9E%98%22%2C%5B5400%2C0%2C1200%2C0%2C0%2C600%2C3000%5D%2C%22%22%5D%2C%5B%22%EB%8B%A4%EC%98%A8%E2%99%A5%22%2C%5B0%2C900%2C0%2C0%2C0%2C0%2C0%5D%2C%22%22%5D%2C%5B%22%EB%8B%A4%EB%A5%B8%EB%B0%A9%EC%86%A1%22%2C%5B0%2C0%2C0%2C300%2C0%2C0%2C0%5D%2C%22abc123%22%5D%2C%5B%22%EA%B8%B0%ED%83%80%22%2C%5B0%2C0%2C10%2C0%2C0%2C0%2C0%5D%2C%22%22%5D%5D%7D',
];

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const PIXEL = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64'
);

function build() {
    const env = { ...process.env, SUPABASE_URL: FAKE, SUPABASE_PUBLISHABLE_KEY: 'fakekey' };
    fs.mkdirSync(path.join(DOCS, 'data'), { recursive: true });
    fs.writeFileSync(path.join(DOCS, 'data', 'site_records_v2.json'), JSON.stringify(fixture.siteData().records));
    const python = process.env.PYTHON || 'python3';
    execFileSync(python, ['scripts/build_html.py'], { cwd: ROOT, env, stdio: 'ignore' });
    execFileSync(python, ['scripts/write_supabase_browser_config.py'], { cwd: ROOT, env, stdio: 'ignore' });
}

function serve() {
    const server = http.createServer((req, res) => {
        let file = path.join(DOCS, decodeURIComponent(new URL(req.url, 'http://x').pathname));
        if (file.endsWith(path.sep)) file = path.join(file, 'index.html');
        if (!file.startsWith(DOCS) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            res.writeHead(404);
            return res.end();
        }
        res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function routeFixtures(ctx, base, navConfig) {
    await ctx.route('**/*', route => {
        const u = route.request().url();
        if (u.startsWith(base)) return route.continue();
        if (navConfig && u.includes('/rpc/api_site_nav')) return route.fulfill({ json: navConfig });
        if (u.startsWith(`${FAKE}/rest/v1/`)) return route.fulfill({ json: fixture.respond(u) });
        if (u.startsWith(`${FAKE}/functions/v1/member-notices`)) {
            const params = new URL(u).searchParams;
            const id = params.get('soop_id');
            const page = Number(params.get('page'));
            const rows = fixture.respond(`${FAKE}/rest/v1/rpc/api_member_posts`).filter(r => r.soop_id === id);
            const posts = rows.map(r => ({ ...r.post, titleNo: r.post.titleNo + (page - 1) * 10000 }));
            return route.fulfill({ json: { posts, totalPages: 2 } });
        }
        if (route.request().resourceType() === 'image') return route.fulfill({ body: PIXEL, contentType: 'image/png' });
        return route.abort();
    });
}

const STUCK = () =>
    [...document.querySelectorAll('body *')]
        .filter(el => el.children.length === 0 && el.offsetParent !== null)
        .map(el => el.textContent.trim())
        .filter(t => /불러오는 중|불러오지 못했습니다/.test(t));

// 하위 시험은 저마다 새 브라우저 컨텍스트를 써서 서로 영향이 없다. 넷씩 나란히 돌린다
test('공개 페이지가 오류 없이 다 그려진다', { timeout: 300000, concurrency: 4 }, async t => {
    build();
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}/`;
    const browser = await chromium.launch(
        process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }
    );
    t.after(async () => {
        await browser.close();
        server.close();
    });

    const runs = [];
    const check = (...args) => runs.push(t.test(...args));
    for (const url of PAGES) {
        check(url, async () => {
            const ctx = await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
            const errors = [];
            await routeFixtures(ctx, base);
            const page = await ctx.newPage();
            page.on('pageerror', e => errors.push(`오류: ${e.message}`));
            page.on('console', m => {
                // 바깥 주소를 막아서 생기는 '리소스를 못 받음'은 뺀다
                if (m.type() === 'error' && !/Failed to load resource/.test(m.text()))
                    errors.push(`console.error: ${m.text()}`);
            });
            await page.goto(base + url);
            await page.waitForLoadState('networkidle');
            const stuck = await page
                .waitForFunction(`!(${STUCK})().length`, null, { timeout: 8000 })
                .then(() => [])
                .catch(() => page.evaluate(STUCK));
            if (url.includes('#recap=')) {
                // 기록은 주소에서 지우고, 멤버는 이름으로 알아본다
                assert.equal(await page.evaluate(() => location.hash), '');
                assert.equal(await page.locator('.recap-row').count(), 3);
                assert.match(await page.locator('.recap-members').textContent(), /나래/);
                // 멤버가 아니어도 SOOP 검색으로 찾은 아이디가 있으면 프로필 사진을 쓴다
                assert.equal(await page.locator('.recap-row img[src*="abc123"]').count(), 1);
                assert.match(await page.locator('.recap-member').first().textContent(), /나래/);
            }
            if (url === 'tier/?view=board') {
                // 대학은 창단일 순, 카드를 누르면 선수 명단이, 선수를 누르면 프로필이 열린다(활동기간은 숨김)
                assert.ok((await page.locator('.board-team').count()) > 0);
                assert.match(
                    await page.locator('.board-team-meta').first().textContent(),
                    /[\d.]+ 창단\s*·\s*우승 \d+회/
                );
                await page.locator('.board-team-head').first().click();
                await page.locator('.board-card:visible').first().click();
                await page.locator('#profile-view').waitFor({ state: 'visible' });
                assert.equal(await page.locator('#mp-period').isHidden(), true);
                assert.notEqual((await page.locator('#mp-name').textContent()).trim(), '');
            }
            if (url === 'tier/') {
                await page.locator('.tier-tile.is-live').first().hover();
                const peek = page.locator('.tier-peek.is-open');
                await peek.waitFor({ state: 'visible' });
                const layout = await peek.evaluate(el => {
                    const image = el.querySelector('.tier-peek-img').getBoundingClientRect();
                    const box = el.getBoundingClientRect();
                    return {
                        ratio: image.width / image.height,
                        inside: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
                    };
                });
                assert.ok(Math.abs(layout.ratio - 16 / 9) < 0.01, '미리보기 썸네일 비율');
                assert.ok(layout.inside, '미리보기가 화면 밖으로 잘리지 않음');
                await page.mouse.move(0, 0);
                await page.locator('.tier-peek').waitFor({ state: 'hidden' });
            }
            if (url === 'tier/?view=entry') {
                await page.waitForFunction(() => EntryState.index?.prediction?.modelVersion === 'joint-map-v1');
                const before = await page.evaluate(() => {
                    EntryState.matches = [{ a: '1000', b: '1001', map: '' }];
                    EntryState.analysisOpen[0] = true;
                    renderEntry();
                    return {
                        probability: entryWinProb('1000', '1001', '').p,
                        rank: EntryState.index.players['1000'].k,
                    };
                });
                await page.evaluate(() => entrySetMatchMap(0, '투혼', true));
                assert.match(await page.locator('.entry-analysis-panel').textContent(), /랭킹과 별도로/);
                const after = await page.evaluate(() => ({
                    probability: entryWinProb('1000', '1001', '투혼').p,
                    rank: EntryState.index.players['1000'].k,
                }));
                assert.ok(after.probability > before.probability, '선택 맵의 종족 효과가 승률을 바꾼다');
                assert.equal(after.rank, before.rank, '맵을 선택해도 랭킹은 그대로다');
            }
            if (url === 'schedule/') {
                assert.equal(await page.locator('#todayList, #todayDateLabel').count(), 2);
                await page.evaluate(() => {
                    calSelectedDateStr = '2026-10-14';
                    calOffAir = { '2026-10-14': Array.from({ length: 17 }, (_, i) => 'member' + i) };
                    calRenderSelectedDateSchedules();
                });
                const offAir = page.locator('#selectedDateList .cal-offair-section');
                assert.equal(await offAir.locator('.people-face').count(), 4);
                assert.match(await offAir.locator('.people-names').textContent(), /외 15명$/);
                const alignment = await offAir.evaluate(section => {
                    const label = section.querySelector('.cal-offair-label').getBoundingClientRect();
                    const face = section.querySelector('.people-face').getBoundingClientRect();
                    return { labelY: (label.top + label.bottom) / 2, faceY: (face.top + face.bottom) / 2 };
                });
                assert.ok(Math.abs(alignment.labelY - alignment.faceY) <= 1, '휴방 글자와 첫 얼굴의 세로 중심이 같다');
                await offAir.locator('.people-row').click();
                assert.equal((await offAir.locator('.people-names').textContent()).split(' · ').length, 17);
                const layout = await page.locator('#selectedDateList').evaluate(el => ({
                    maxHeight: getComputedStyle(el).maxHeight,
                    overflow: getComputedStyle(el).overflowY,
                    fits: el.scrollHeight <= el.clientHeight + 1,
                }));
                assert.equal(layout.maxHeight, 'none');
                assert.equal(layout.overflow, 'visible');
                assert.equal(layout.fits, true);
                const columns = await page.evaluate(() => {
                    const list = document.getElementById('selectedDateList');
                    list.innerHTML = ['', '9:00', '19:00', '시간미정']
                        .map((time, id) =>
                            calEventCardHtml(
                                { id, time, person: '캄몬', title: '정렬 확인', participants: [] },
                                '2026-10-14',
                                'selected'
                            )
                        )
                        .join('');
                    return [...list.querySelectorAll('.cal-day-event')].map(el => ({
                        time: el.querySelector('.cal-card-time').textContent,
                        titleX: el.querySelector('.cal-card-desc').getBoundingClientRect().left,
                    }));
                });
                assert.equal(columns[0].time, '하루');
                assert.ok(columns.every(c => c.titleX === columns[0].titleX));
            }
            await ctx.close();
            assert.deepEqual(errors, [], `${url} 스크립트 오류`);
            assert.deepEqual(stuck, [], `${url} 다 그려지지 않음`);
        });
    }
    check('홈 방송 카드는 켜 둔 채로 새로워지고, 날짜가 바뀐 뒤 돌아오면 다시 연다', async () => {
        const ctx = await browser.newContext({ timezoneId: 'Asia/Seoul' });
        await routeFixtures(ctx, base);
        const { members } = fixture.respond(`${FAKE}/rest/v1/rpc/api_site_members`);
        const live = members
            .filter(m => m['SOOP ID'] && !m['퇴단일'])
            .slice(0, 1)
            .map(m => ({ soop_id: m['SOOP ID'], broad_no: 1, broad_title: '첫 제목', current_sum_viewer: 10 }));
        await ctx.route('**/rpc/api_live?*', route => route.fulfill({ json: live }));
        const page = await ctx.newPage();
        await page.clock.install({ time: new Date('2026-10-14T23:30:00+09:00') });
        await page.goto(base);
        await page.locator('#home-live-grid .screen-card-sub', { hasText: '첫 제목' }).waitFor();
        await page.evaluate(() => (document.querySelector('#home-live-grid .screen-card').dataset.kept = '1'));
        live[0].broad_title = '바뀐 제목';
        await page.clock.runFor(61000);
        await page.locator('#home-live-grid .screen-card-sub', { hasText: '바뀐 제목' }).waitFor();
        assert.equal(
            await page.locator('#home-live-grid .screen-card[data-kept]').count(),
            1,
            '같은 방송이면 카드는 그대로 둔다'
        );
        await page.clock.setSystemTime(new Date('2026-10-15T08:00:00+09:00'));
        await Promise.all([
            page.waitForEvent('load'),
            page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
        ]);
        await ctx.close();
    });

    adminForms(check, { base, browser, routeFixtures });
    check('멀티뷰어 창에서 바꾼 목록·테마는 새로고침해도 남는다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        const list = ['aa', 'bb', 'cc'].map(id => ({ id, name: id }));
        await page.goto(`${base}multiview.html?list=${encodeURIComponent(JSON.stringify(list))}&theme=light&focus=0`);
        await page.locator('#mv-fab').click();
        await page.locator('[data-click=mvRemove]').first().click();
        await page.locator('#mv-theme-toggle').click();
        await page.reload();
        assert.deepEqual(await page.evaluate(() => mvOrder.map(e => e.soopId)), ['bb', 'cc']);
        assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
        // 다 빼면 새로고침해도 빈 채로 있다
        await page.locator('#mv-fab').click();
        for (let i = 0; i < 2; i++) await page.locator('[data-click=mvRemove]').first().click();
        await page.reload();
        assert.equal(await page.evaluate(() => mvOrder.length), 0);
        await ctx.close();
    });

    check('명단은 페이지를 옮겨도 다시 받지 않고, 새로고침하면 새로 받는다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        let calls = 0;
        page.on('request', r => r.url().includes('/rpc/api_site_members') && calls++);
        const open = async go => {
            await go();
            await page.waitForLoadState('networkidle');
        };
        await open(() => page.goto(`${base}records/`));
        await open(() => page.goto(`${base}schedule/`));
        assert.equal(calls, 1);
        await open(() => page.reload());
        assert.equal(calls, 2);
        await ctx.close();
    });

    check('첫 데이터는 큰 스크립트보다 먼저 부르고, 같은 요청을 두 번 보내지 않는다', async () => {
        for (const path of ['', 'members/', 'records/', 'schedule/', 'stats/', 'tier/', 'tools/', 'video/']) {
            const ctx = await browser.newContext();
            await routeFixtures(ctx, base);
            const page = await ctx.newPage();
            const calls = [];
            page.on('request', r => /\/rpc\/\w+\?apikey=[^&]+$/.test(r.url()) && calls.push(r.url()));
            await page.goto(base + path);
            await page.waitForLoadState('networkidle');
            assert.deepEqual(calls, [...new Set(calls)], `${path} 중복 요청`);
            assert.equal(await page.evaluate(() => earlyApiRequests.size), 0, `${path} 안 쓰는 이른 요청`);
            await ctx.close();
        }
    });

    check('승패를 가르지 않은 내전은 무 0:0 대신 치른 경기 수를 보인다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        await page.goto(`${base}records/`);
        await page.locator('.record-match').first().waitFor();
        const rows = await page.evaluate(() => {
            const match = { 상대팀: '내전', 형식: 'CK', 날짜: '2026-12-17', _match_key: 'k' };
            SiteData.rounds = [{ _match_key: 'k' }, { _match_key: 'k' }, { _match_key: 'k', _mirrored: true }];
            return ['0:0', '1:1'].map(score => {
                const box = document.createElement('div');
                box.innerHTML = teamMatchHtml({ ...match, '최종 결과': '무', '세트 결과': score }, 'x');
                return ['.match-badge', '.record-match-score'].map(sel => box.querySelector(sel).textContent);
            });
        });
        assert.deepEqual(rows, [
            ['-', '2경기'],
            ['무', '1:1'],
        ]);
        await ctx.close();
    });

    check('형식 칸을 고르면 그 선수의 맵·종족·최근 경기가 함께 걸러지고, 맵은 더 보기로 이어진다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        await page.goto(`${base}records/?view=solo`);
        await page.locator('#indiv-summary-grid .record-member').first().click();
        await page.locator('#indiv-map-wrap > *').first().waitFor();
        await page.evaluate(() => {
            const r = (맵, 결과, 형식, 선수 = RecordsState.player) => ({
                맵,
                결과,
                형식,
                '우리 선수': 선수,
                '상대 종족': '저그',
            });
            SiteData.rounds = [
                r('투혼', '승', '미니'),
                r('투혼', '패', 'CK'),
                r('투혼', '패', '미니', '다른 선수'),
                r('라데온', '승', '대회'),
                r('라데온', '', '대회'),
                ...Array.from({ length: 10 }, (_, i) => r(`맵${i}`, '패', '대학')),
            ];
            renderPlayerRecords();
        });
        const texts = sel => page.locator(sel).evaluateAll(x => x.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
        const maps = () => texts('#indiv-map-wrap .record-row');
        assert.equal((await maps())[0], '투혼 1승 1패 50%');
        assert.equal((await maps()).length, 10);
        await page.locator('#indiv-map-wrap button').click();
        assert.equal((await maps()).length, 12);
        const hero = await page.locator('#indiv-hero').textContent();
        assert.match(hero, /대회\+대학 전적/);
        await page.locator('#indiv-tiles .record-tile', { hasText: /^\s*대회\s/ }).click();
        assert.equal(await page.locator('#indiv-hero').textContent(), hero, '머리판은 고른 형식과 상관없다');
        assert.deepEqual(await maps(), ['라데온 1승 0패 100%']);
        assert.equal((await texts('#indiv-races .record-race'))[1], '저그100%1승 0패');
        assert.equal(await page.locator('#indiv-recent-list .record-match').count(), 2);
        await ctx.close();
    });

    check('선수 검색은 초성과 치는 중인 글자로도 찾고, Enter로 고른다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        await page.goto(`${base}tier/?view=h2h`);
        await page.locator('#h2h-input-0').waitFor();
        assert.deepEqual(
            await page.evaluate(() =>
                [
                    ['변현제', 'ㅂㅎㅈ'],
                    ['변현제', '변ㅎ'],
                    ['변현제', '벼'],
                    ['변현제', '현제'],
                    ['변현제', '벼현'],
                    ['By Moon', 'bymoon'],
                ].map(([word, q]) => searchRank([word], q))
            ),
            [0, 0, 0, 1, 2, 0]
        );
        await page.waitForFunction(() => H2hState.index);
        const [a, b] = await page.evaluate(() =>
            Object.values(H2hState.index.players)
                .slice(0, 2)
                .map(p => p.n)
        );
        await page.locator('#h2h-input-0').fill(a);
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.activeElement?.id === 'h2h-input-1');
        await page.keyboard.type(b);
        await page.keyboard.press('ArrowDown');
        assert.ok(await page.evaluate(() => document.activeElement.matches('.h2h-suggest-item')));
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => /p1=.+p2=/.test(location.search));
        await ctx.close();
    });

    check('연혁 분류는 새로고침과 뒤로가기로 이어진다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        await page.goto(`${base}schedule/?view=history`);
        const items = page.locator('.hist-item');
        await items.first().waitFor();
        const all = await items.count();
        await page.evaluate(() =>
            histPickType(Object.keys(HISTORY_TYPES).find(t => document.getElementById(`history-type-${t}`)))
        );
        const url = page.url();
        const count = await items.count();
        assert.match(url, /type=/);
        await page.reload();
        await items.first().waitFor();
        assert.equal(await items.count(), count);
        await page.goBack();
        await page.waitForFunction(n => document.querySelectorAll('.hist-item').length === n, all);
        await ctx.close();
    });

    check('짜던 엔트리는 새로고침해도 남고, 초기화하면 지워진다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        await page.goto(`${base}tier/?view=entry`);
        const ready = () =>
            page.waitForFunction(() => typeof EntryState !== 'undefined' && EntryState.index && !EntryState.loading);
        await ready();
        await page.evaluate(() => {
            const [a, b] = Object.keys(entryPlayers());
            entryTogglePlayer(0, a);
            entryTogglePlayer(1, b);
        });
        await page.locator('#entry-title').fill('결승전');
        await page.reload();
        await ready();
        assert.equal(await page.evaluate(() => EntryState.matches.length), 1);
        assert.equal(await page.locator('#entry-title').inputValue(), '결승전');
        await page.locator('#entry-title').fill('');
        await page.evaluate(() => entryReset());
        await page.reload();
        await ready();
        assert.equal(await page.evaluate(() => EntryState.matches.length), 0);
        assert.equal(await page.evaluate(() => localStorage.getItem('entry:draft')), null);
        await ctx.close();
    });

    check('멤버 영상은 받기와 재생 신호가 어떤 순서로 와도 멈춘 채로 남지 않는다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        await page.goto(`${base}members/`);
        const paused = await page.evaluate(() => {
            const callbacks = [];
            window.IntersectionObserver = class {
                constructor(callback) {
                    callbacks.push(callback);
                }
                observe() {}
                unobserve() {}
            };
            _photoLoader = _photoPlayer = null;
            return [false, true].map(reverse => {
                const root = document.createElement('div');
                root.innerHTML = '<video class="photo-fill" data-src="media/members/small/minchul.mp4" muted></video>';
                document.body.append(root);
                watchMemberPhotos(root);
                const entry = { target: root.firstChild, isIntersecting: true };
                (reverse ? [...callbacks].reverse() : callbacks).forEach(callback => callback([entry]));
                return root.firstChild.paused;
            });
        });
        assert.deepEqual(paused, [false, false]);
        await ctx.close();
    });

    check('프로필은 따로 열리는 화면이라 뒤로가기로 목록에 돌아오고, 목록 단추로도 돌아온다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        await page.goto(`${base}members/`);
        const profile = page.locator('#profile-view');
        const card = page.locator('#view-member-status .screen-card').first();
        await card.waitFor();
        await page.setViewportSize({ width: 390, height: 300 });
        await page.evaluate(() => window.scrollTo(0, 60));
        const before = await page.evaluate(() => window.scrollY);
        assert.ok(before > 0);
        await card.evaluate(el => el.click());
        await profile.waitFor();
        assert.match(page.url(), /members\/\?profile=/);
        await page.goBack();
        await profile.waitFor({ state: 'hidden' });
        await page.waitForTimeout(200);
        assert.equal(await page.evaluate(() => window.scrollY), before);
        assert.match(page.url(), /members\/$/);
        await card.click();
        await profile.waitFor();
        await page.locator('.profile-back').click();
        await profile.waitFor({ state: 'hidden' });
        assert.match(page.url(), /members\/$/);
        await ctx.close();
    });

    check('일정은 멤버별로 좁히고 새로고침해도 남으며, 오늘 버튼으로 이번 달에 돌아온다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        await page.goto(`${base}schedule/`);
        await page.waitForLoadState('networkidle');
        const [mine, other] = await page.evaluate(() => {
            const [a, b] = SiteData.members.filter(m => isActiveMember(m) && m['SOOP ID']);
            const day = { startDate: todayStr(), endDate: todayStr(), title: '필터 확인', participants: [] };
            calEvents = [
                { ...day, id: 1, person: a['이름'] },
                { ...day, id: 2, person: '캄몬', participants: [{ name: a['이름'], soop_id: a['SOOP ID'] }] },
                { ...day, id: 3, person: b['이름'] },
            ];
            calRenderCalendar();
            return [a['SOOP ID'], b['SOOP ID']];
        });
        const listed = () => page.locator('#selectedDateList [data-event-id]').count();
        assert.equal(await listed(), 3);
        await page.locator('#calMemberSelect').selectOption(mine);
        assert.equal(await listed(), 2);
        await page.locator('#calMemberSelect').selectOption(other);
        assert.equal(await listed(), 1);
        assert.equal(await page.locator('#todayList [data-event-id]').count(), 3);
        await page.reload();
        await page.waitForLoadState('networkidle');
        assert.equal(await page.locator('#calMemberSelect').inputValue(), other);
        const title = await page.locator('#monthTitle').textContent();
        const today = page.locator('#calTodayBtn');
        assert.equal(await today.isVisible(), false);
        await page.evaluate(() => changeMonth(1));
        const next = await page.locator('#monthTitle').textContent();
        assert.match(page.url(), /[?&]month=\d{4}-\d{2}/);
        await page.reload();
        await page.waitForLoadState('networkidle');
        assert.equal(await page.locator('#monthTitle').textContent(), next);
        await today.click();
        assert.equal(await page.locator('#monthTitle').textContent(), title);
        assert.doesNotMatch(page.url(), /month=/);
        await ctx.close();
    });

    check('티어표 검색은 방송중 보기에서도 전체에서 찾고, 보기를 누르면 끝난다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        await ctx.route('**/rpc/api_live?*', route => route.fulfill({ json: [] }));
        const page = await ctx.newPage();
        await page.goto(`${base}tier/`);
        await page.waitForLoadState('networkidle');
        assert.equal(await page.locator('.tier-tile').count(), 0);
        const member = await page.evaluate(() => TierState.members[0]);
        await page.locator('#tier-search').fill(` ${member.nickname} `);
        assert.ok((await page.locator('.tier-tile').allTextContents()).some(t => t.includes(member.nickname)));
        await page.locator('#tier-search').fill('없는선수');
        assert.match(await page.locator('#tier-root').textContent(), /찾는 선수가 없습니다/);
        await page.locator('#tier-live-toggle').click();
        assert.equal(await page.locator('#tier-search').inputValue(), '');
        assert.equal(await page.locator('.tier-tile').count(), 0);
        await page.locator('#tier-live-toggle').click();
        assert.equal(await page.locator('.tier-tile').count(), await page.evaluate(() => TierState.members.length));
        await ctx.close();
    });

    check('멀티뷰어는 방송 중인 멤버를 한 번에 담고, 다 담으면 버튼을 숨긴다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        await ctx.route('**/rpc/api_live_ids*', async route => {
            const { members } = fixture.respond(`${FAKE}/rest/v1/rpc/api_site_members`);
            const ids = members.filter(m => m['SOOP ID'] && !m['퇴단일']).slice(0, 2);
            await route.fulfill({ json: ids.map(m => ({ soop_id: m['SOOP ID'] })) });
        });
        const page = await ctx.newPage();
        await page.goto(`${base}tools/`);
        await page.locator('#mv-add-live').click();
        assert.equal(await page.locator('#mv-order-count').textContent(), '2명 선택됨');
        assert.equal(await page.locator('#mv-add-live').isVisible(), false);
        await ctx.close();
    });

    check('영상·홈·전적: 데이터가 늦게 와도 화면이 밀리지 않고, 썸네일은 WebP 먼저 · 없으면 JPG', async () => {
        for (const url of ['index.html', 'video/', 'records/']) {
            const ctx = await browser.newContext({ viewport: { width: 1366, height: 850 } });
            await routeFixtures(ctx, base);
            await ctx.route(`${FAKE}/**`, async route => {
                await new Promise(r => setTimeout(r, 400));
                await route.fallback();
            });
            await ctx.route('**/vi_webp/**', route => route.fulfill({ status: 404 }));
            const page = await ctx.newPage();
            await page.addInitScript(() => {
                window.shift = 0;
                new PerformanceObserver(l => l.getEntries().forEach(e => (window.shift += e.value))).observe({
                    type: 'layout-shift',
                    buffered: true,
                });
            });
            await page.goto(base + url);
            await page.waitForLoadState('networkidle');
            await page.waitForTimeout(300);
            const shift = await page.evaluate(() => window.shift);
            assert.ok(shift < 0.05, `${url} 밀림 ${shift}`);
            if (url === 'video/') {
                const src = await page.locator('#video-latest-grid .video-thumb img').first().getAttribute('src');
                assert.match(src, /i\.ytimg\.com\/vi\/|hqdefault|mqdefault/);
            }
            await ctx.close();
        }
    });

    check('개인 공지 진입·더 보기·멤버 전환은 그 멤버만 요청하고 전체 선택에서만 묶음을 받는다', async () => {
        const ctx = await browser.newContext();
        try {
            await routeFixtures(ctx, base);
            const page = await ctx.newPage();
            const calls = [];
            page.on('request', request => {
                const url = new URL(request.url());
                if (url.pathname.endsWith('/api_member_posts') || url.pathname.endsWith('/member-notices'))
                    calls.push(url);
            });
            await page.goto(`${base}members/?view=news&member=${encodeURIComponent('가람')}`);
            await page.locator('#news-feed-content .featured-post').waitFor();
            assert.equal(calls.filter(u => u.pathname.endsWith('/api_member_posts')).length, 0);
            assert.deepEqual(
                calls.map(u => [u.searchParams.get('soop_id'), u.searchParams.get('page')]),
                [['user0', '1']]
            );
            await page.locator('.news-load-more').click();
            await page.waitForFunction(() => document.querySelectorAll('#news-feed-content .notice-card').length === 3);
            assert.deepEqual(
                calls.map(u => [u.searchParams.get('soop_id'), u.searchParams.get('page')]),
                [
                    ['user0', '1'],
                    ['user0', '2'],
                ]
            );
            await page.locator('[id="news-side-player-나래"]').click();
            await page.waitForFunction(
                () =>
                    document.getElementById('news-content-title').textContent === '나래의 공지' &&
                    document.getElementById('news-feed-content').getAttribute('aria-busy') === 'false'
            );
            assert.equal(calls.filter(u => u.pathname.endsWith('/api_member_posts')).length, 0);
            assert.equal(calls.at(-1).searchParams.get('soop_id'), 'user1');
            await page.locator('#news-side-btn-all').click();
            await page.waitForFunction(
                () =>
                    document.getElementById('news-content-title').textContent === '전체 공지' &&
                    document.getElementById('news-feed-content').getAttribute('aria-busy') === 'false'
            );
            assert.equal(calls.filter(u => u.pathname.endsWith('/api_member_posts')).length, 1);
        } finally {
            await ctx.close();
        }
    });
    check('방문자 글 때문에 비거나 고정글이 반복되는 쪽도 한 번의 더 보기로 건너뛴다', async () => {
        const ctx = await browser.newContext();
        try {
            await routeFixtures(ctx, base);
            const calls = [];
            await ctx.route('**/functions/v1/member-notices*', route => {
                const url = new URL(route.request().url());
                const p = Number(url.searchParams.get('page'));
                calls.push({ id: url.searchParams.get('soop_id'), page: p });
                const titles =
                    p === 1 ? [1, 2] : p === 2 ? [] : p === 3 ? [1, 2] : p === 4 ? [3, 4] : [5, 6, 7, 8, 9, 10, 11, 12];
                return route.fulfill({
                    json: {
                        posts: titles.map(titleNo => ({
                            titleNo,
                            titleName: '공지 ' + titleNo,
                            userId: 'user0',
                            regDate: '2026-10-14 10:00:00',
                        })),
                        totalPages: 10,
                    },
                });
            });
            const page = await ctx.newPage();
            await page.goto(`${base}members/?view=news&member=${encodeURIComponent('가람')}`);
            await page.locator('#news-feed-content .featured-post').waitFor();
            await page.locator('.news-load-more').click();
            await page.waitForFunction(
                () => document.querySelectorAll('#news-feed-content .notice-card').length === 11
            );
            assert.deepEqual(
                calls.map(c => c.page),
                [1, 2, 3, 4, 5]
            );
            assert.ok(calls.every(c => c.id === 'user0'));
        } finally {
            await ctx.close();
        }
    });
    for (const [route, defaultKey, hiddenKey, prefix, explicit] of [
        ['records', 'individual', 'team', 'tab-', 'team'],
        ['tier', 'h2h', 'list', 'tab-tier-', 'list'],
    ]) {
        check(`${route}: saved public subtab settings`, async () => {
            const ctx = await browser.newContext();
            try {
                const nav = { subtabs: { [route]: { default: defaultKey, hidden: [hiddenKey] } } };
                await routeFixtures(ctx, base, nav);
                await ctx.addInitScript(config => {
                    localStorage.setItem('staruniv-nav-config', JSON.stringify(config));
                }, nav);
                const page = await ctx.newPage();
                const errors = [];
                page.on('pageerror', e => errors.push(e.message));
                await page.goto(`${base}${route}/`);
                await page.waitForFunction(
                    id => document.getElementById(id)?.classList.contains('active'),
                    prefix + defaultKey
                );
                assert.equal(await page.locator('#' + prefix + hiddenKey).isVisible(), false);
                await page.goto(`${base}${route}/?view=${explicit}`);
                await page.waitForFunction(
                    id => document.getElementById(id)?.classList.contains('active'),
                    prefix + hiddenKey
                );
                await page.reload();
                await page.waitForFunction(
                    id => document.getElementById(id)?.classList.contains('active'),
                    prefix + hiddenKey
                );
                assert.deepEqual(errors, []);
            } finally {
                await ctx.close();
            }
        });
    }
    // 멀티뷰어 창은 화면을 남김없이 쓰고, 메인을 바꿔도 나머지 칸과 방송은 그대로다
    check('멀티뷰어 창의 칸 배치와 메인 바꾸기', async () => {
        const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'];
        const list = JSON.stringify(ids.map(id => ({ id, name: id })));
        await page.goto(`${base}multiview.html?focus=1&list=${encodeURIComponent(list)}`);
        const boxes = () =>
            page.evaluate(() =>
                Object.fromEntries(
                    [...document.querySelectorAll('.mv-cell')].map(cell => {
                        const r = cell.getBoundingClientRect();
                        return [cell.dataset.soopId, [r.x, r.y, r.width, r.height].map(Math.round)];
                    })
                )
            );
        const before = await boxes();
        assert.deepEqual(before.a1, [0, 0, 1440, 810]);
        assert.deepEqual(before.a8, [1440, 810, 480, 270]);
        await page.evaluate(() => document.querySelectorAll('iframe').forEach(frame => (frame.kept = true)));
        await page.click('[data-soop-id="a5"] .mv-cell-enlarge');
        const after = await boxes();
        assert.deepEqual(after, { ...before, a1: before.a5, a5: before.a1 });
        assert.ok(await page.evaluate(() => [...document.querySelectorAll('iframe')].every(frame => frame.kept)));
        await page.click('[data-soop-id="a5"] .mv-cell-enlarge'); // 메인 칸에서는 나란히 보기로
        assert.equal(await page.locator('.mv-cell-main').count(), 0);
        await page.click('[data-soop-id="a5"] [aria-label="닫기"]');
        assert.equal(await page.locator('.mv-cell').count(), 7);
        assert.equal(await page.locator('.mv-cell-mute').count(), 0); // PC 플레이어에는 음량 조절이 있다
        assert.deepEqual(errors, []);
        await ctx.close();
    });
    check('폰의 멀티뷰어 음소거는 그 칸에만 신호를 보내고 칸을 다시 열지 않는다', async () => {
        const ctx = await browser.newContext({ ...devices['Galaxy S9+'] });
        await routeFixtures(ctx, base);
        await ctx.route('https://play.sooplive.com/**', route =>
            route.fulfill({
                contentType: 'text/html',
                body: '<script>got = []; addEventListener("message", e => got.push(e.data.cmd + ":" + !!e.data.mutePlay))</script>',
            })
        );
        const page = await ctx.newPage();
        const list = JSON.stringify(['a1', 'a2'].map(id => ({ id, name: id })));
        await page.goto(`${base}multiview.html?focus=1&list=${encodeURIComponent(list)}`);
        await page.tap('[data-soop-id="a1"] .mv-cell-mute');
        const player = id => page.frames().find(frame => frame.url().includes(`/${id}/`));
        await player('a1').waitForFunction('got.length === 2');
        assert.deepEqual(await player('a1').evaluate('got'), ['Pload:true', 'Pplay:false']);
        assert.deepEqual(await player('a2').evaluate('got'), []);
        await ctx.close();
    });
    check('멀티뷰어 고화질 연결은 한 칸만 안내 창이 뜨게 열고, 재생되면 나머지를 새로고침한다', async () => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        const opened = [];
        await ctx.route('https://play.sooplive.com/**', route => {
            opened.push(new URL(route.request().url()).pathname);
            return route.fulfill({
                contentType: 'text/html',
                body: `<script>
                    got = [];
                    const send = data => parent.postMessage(data, '*');
                    addEventListener('message', e => got.push(e.data));
                    if (location.pathname.endsWith('/direct')) send({ cmd: 'PonReady' });
                    play = () => send({ cmd: 'PupdateMediaEvent', event: { type: 'play' } });
                </script>`,
            });
        });
        const page = await ctx.newPage();
        const list = JSON.stringify(['a1', 'a2'].map(id => ({ id, name: id })));
        await page.goto(`${base}multiview.html?focus=1&list=${encodeURIComponent(list)}`);
        await page.waitForFunction(() => frames.length === 2);
        await page.click('#mv-fab');
        await page.click('#mv-quality-row button');
        await page.waitForSelector('[data-soop-id="a1"] iframe[src*="/direct"]');
        const player = () => page.frames().find(frame => frame.url().includes('/direct'));
        while (!player()) await page.waitForTimeout(50);
        await player().waitForFunction('got.length === 1');
        assert.equal(await player().evaluate('got[0].showQualityBox'), true);
        assert.deepEqual(opened.sort(), ['/a1/direct', '/a1/embed', '/a2/embed']);
        const reloaded = page.waitForRequest(/\/a2\/embed/);
        await player().evaluate('play()');
        await reloaded;
        assert.equal(await page.locator('.mv-cell iframe[credentialless]').count(), 2);
        assert.equal(opened.filter(path => path.startsWith('/a1/')).length, 2); // 연결한 칸은 그대로 둔다
        await ctx.close();
    });
    check('캄몬라이더 한 경기가 끝까지 돌고 결과가 나온다', async () => {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        await routeFixtures(ctx, base);
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${base}calmmon-rider.html`);
        await page.fill('#driverName', '손님하나, 손님둘');
        await page.click('.add-driver button');
        await page.waitForFunction(() => !document.getElementById('start').disabled);
        await page.selectOption('#laps', '1');
        await page.click('#start');
        const count = await page.locator('#leaderList .leader').count();
        assert.ok(count >= 2);
        await page.keyboard.press('Space');
        assert.equal(await page.evaluate('state'), 'paused');
        await page.keyboard.press('Space');
        await page.evaluate("for (let i = 0; i < 20000 && state !== 'finished'; i++) tick(1 / 60)");
        assert.equal(await page.locator('#ceremony').isVisible(), true);
        await page.click('#ceremonyRanking');
        assert.equal(await page.locator('.ceremony-result-row').count(), count);
        assert.deepEqual(errors, []);
        await ctx.close();
    });
    await Promise.all(runs);
});
