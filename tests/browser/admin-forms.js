// 관리자 입력 폼 테스트: 가짜 로그인·DB로 관리자 화면을 열어 자동완성과 자동 채우기를 확인한다(npm run test:pages).
// 사이트를 한 번만 빌드하게 pages.test.js가 불러 쓴다.
const assert = require('node:assert/strict');

const MEMBERS = [
    { id: 1, name: '김가온', nickname: '가온', soop_id: 'gaon', race: '테란', tier: '3', joined_date: '2025-01-01' },
    { id: 2, name: '이나래', nickname: '나래', soop_id: 'narae', race: '저그', tier: '5', joined_date: '2025-01-01' },
    {
        id: 3,
        name: '박다온',
        nickname: '다온',
        soop_id: 'daon',
        race: '프로토스',
        tier: '7',
        joined_date: '2025-01-01',
        left_date: '2025-06-30',
    },
];
const TABLES = {
    admin_users: { role: 'admin', is_active: true },
    members: MEMBERS,
    matches: [
        { match_no: 9, match_date: '2026-10-01', opponent_team: '드림즈', match_format: '미니', method: '7/4' },
        { match_no: 8, match_date: '2026-09-01', opponent_team: '와플대', match_format: 'CK', method: '9/5' },
    ],
    rounds: [
        { match_no: 9, set_name: '1SET', round_name: '1R', map_name: '라데온', opponent_player: '옛상대' },
        { match_no: 8, set_name: '단일', round_name: '1R', map_name: '녹아웃', opponent_player: '옛상대' },
    ],
    tier_members: [
        { id: 1, nickname: '다라츄', soop_id: 'darachu', race: '저그', tier: '8', affiliation: '드림즈' },
        { id: 2, nickname: '두디', soop_id: 'dudi', race: '테란', tier: '6', affiliation: '와플대' },
    ],
};

// supabase-js 대신 쓰는 최소 클라이언트. 어떤 조건을 걸어도 그 표의 줄을 그대로 준다.
function fakeSupabase(tables) {
    const session = { access_token: 't', user: { id: 'u' } };
    const query = table => {
        const result = { data: tables[table] || [], error: null, count: (tables[table] || []).length };
        return new Proxy(() => {}, {
            get: (_, key) => (key === 'then' ? (ok, no) => Promise.resolve(result).then(ok, no) : () => query(table)),
        });
    };
    const client = {
        auth: {
            getUser: async () => ({ data: { user: session.user } }),
            getSession: async () => ({ data: { session } }),
            onAuthStateChange: () => {},
        },
        from: query,
        rpc: (name, args) => {
            (window.savedCalls ||= []).push({ name, args });
            return Promise.resolve({ data: 1, error: null });
        },
    };
    window.supabase = { createClient: () => client };
}

module.exports = (check, { base, browser, routeFixtures }) => {
    const openAdmin = async path => {
        const ctx = await browser.newContext();
        await routeFixtures(ctx, base);
        await ctx.addInitScript(fakeSupabase, TABLES);
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(base + path);
        await page.locator('#adminView:not(.admin-hidden)').waitFor();
        return { page, done: () => ctx.close().then(() => assert.deepEqual(errors, [])) };
    };
    const items = page => page.locator('#adminCombo:visible .admin-combo-item b').allTextContents();

    check('관리자 전적: 그날 있던 멤버와 상대 대학 선수만 추천하고 종족·티어·다음 라운드를 채운다', async () => {
        const { page, done } = await openAdmin('admin-records.html');
        await page.locator('#recordsAdd').click();
        await page.locator('#ar_date').fill('2026-10-10');
        await page.locator('#ar_opp').fill('드림');
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('#ar_opp').inputValue(), '드림즈');
        assert.ok(await page.evaluate(() => AdminCore.state.drawer), '목록에서 고르는 Enter는 저장하지 않는다');
        await page.locator('#ar_add_round').click();
        const card = page.locator('.admin-round-row').first();
        assert.deepEqual(await items(page), ['가온', '나래'], '퇴단 멤버는 나오지 않는다');
        await card.locator('[data-k="our_player"]').fill('ㄴㄹ');
        await page.keyboard.press('Enter');
        assert.equal(await card.locator('[data-k="our_player"]').inputValue(), '나래');
        assert.equal(await card.locator('[data-k="our_race"]').inputValue(), '저그');
        assert.equal(await card.locator('[data-k="our_tier"]').inputValue(), '5');
        await card.locator('[data-k="opponent_player"]').focus();
        assert.deepEqual(await items(page), ['다라츄'], '상대 대학 선수만 먼저 보인다');
        await card.locator('[data-k="opponent_player"]').fill('두');
        assert.deepEqual(await items(page), ['두디'], '적으면 다른 소속도 찾는다');
        await card.locator('[data-k="opponent_player"]').fill('새사람');
        await page.keyboard.press('Tab');
        assert.equal(await card.locator('[data-k="opponent_player"]').inputValue(), '새사람', '목록에 없어도 된다');
        await page.locator('#ar_add_round').click();
        const names = page.locator('[data-k="round_name"]');
        assert.equal(await names.nth(1).inputValue(), '2R');
        await page.locator('[data-k="set_name"]').nth(1).fill('2SET');
        await page.keyboard.press('Tab');
        assert.equal(await names.nth(1).inputValue(), '1R', '새 세트는 1R부터');
        await page.locator('#ar_date').fill('2025-03-01');
        await card.locator('[data-k="our_player"]').click();
        assert.deepEqual(await items(page), ['가온', '나래', '다온'], '지난 날짜면 그때 멤버가 나온다');
        await page.keyboard.press('Escape');
        assert.ok(await page.evaluate(() => AdminCore.state.drawer), 'Esc는 목록만 닫는다');
        await page.locator('#adminDrawerSave').click();
        await page.waitForFunction(() => window.savedCalls?.some(c => c.name === 'admin_save_match'));
        const saved = await page.evaluate(() => savedCalls.find(c => c.name === 'admin_save_match').args.p_rounds);
        assert.deepEqual(
            saved.map(r => [r.set_name, r.round_name, r.our_player, r.opponent_player]),
            [
                ['단일', '1R', '나래', '새사람'],
                ['2SET', '1R', null, null],
            ]
        );
        await done();
    });

    check('관리자 일정: 주체를 고르면 유형·색·본인 참가가 맞춰지고 전체 선택이 된다', async () => {
        const { page, done } = await openAdmin('admin-schedule.html');
        await page.waitForFunction(() => calLoadState.hasData && AdminCore.state.members);
        await page.evaluate(() => {
            const day = { startDate: '2026-10-01', endDate: '2026-10-01', time: '19:00', participants: [] };
            calEvents = [
                { ...day, id: 1, person: '나래', title: '개인 방송', subjectType: 'person', color: 'red' },
                { ...day, id: 2, person: '다온', title: '옛 일정', subjectType: 'person', color: 'red' },
                { ...day, id: 3, person: '캄몬', title: '반배치고사', subjectType: 'group', color: 'orange' },
            ];
            calRenderCalendar();
        });
        await page.locator('.cal-day-cell[data-date]').first().click();
        await page.locator('#as_person').click();
        const subjects = await items(page);
        assert.ok(subjects.includes('캄몬') && subjects.includes('나래') && subjects.includes('가온'));
        assert.ok(!subjects.includes('다온'), '퇴단 멤버는 주체로 추천하지 않는다');
        await page.locator('#as_person').fill('나래');
        await page.keyboard.press('Tab');
        assert.equal(await page.locator('#as_subject_type').inputValue(), 'person');
        assert.equal(await page.locator('input[name="schedule_color"]:checked').inputValue(), 'red');
        assert.equal(await page.locator('#as_count').textContent(), '1명');
        await page.locator('#as_title').click();
        assert.deepEqual(await items(page), ['개인 방송'], '같은 주체의 일정명만');
        await page.keyboard.press('Escape');
        await page.locator('#as_all').click();
        assert.equal(await page.locator('#as_count').textContent(), '2명');
        const chips = () => page.locator('#as_external_list [data-name]').evaluateAll(x => x.map(e => e.dataset.name));
        await page.locator('#as_external').fill('두');
        await page.keyboard.press('Enter');
        await page.locator('#as_external').fill('손님');
        await page.keyboard.press('Enter');
        assert.deepEqual(await chips(), ['두디', '손님'], '티어표 선수는 골라 넣고, 없는 이름은 그대로 넣는다');
        assert.ok(await page.evaluate(() => AdminCore.state.drawer), 'Enter는 저장하지 않는다');
        await page.locator('#as_all').click();
        await page.locator('#as_all').click();
        await page.locator('#as_external').fill('가온');
        await page.keyboard.press('Tab');
        assert.deepEqual(await chips(), ['두디', '손님'], '우리 멤버는 참가 멤버에서 고른다');
        await page.locator('#as_external_list [data-name="두디"]').click();
        assert.deepEqual(await chips(), ['손님']);
        await page.locator('#as_start').fill('2026-11-03');
        assert.equal(await page.locator('#as_end').inputValue(), '2026-11-03');
        await page.evaluate(() => {
            AdminCore.closeDrawer(true);
            const ev = calEvents.find(x => x.id === 3);
            Object.assign(ev, { endDate: '2026-10-02', participants: [{ name: '두디' }] });
            calSelectDate('2026-10-01');
        });
        await page.locator('#selectedDateList [data-admin-event-id="3"]').click();
        await page.locator('#as_copy').click();
        assert.equal(await page.locator('#adminDrawerTitle').textContent(), '일정 추가');
        assert.equal(await page.locator('#as_title').inputValue(), '반배치고사');
        assert.equal(await page.locator('#as_start').inputValue(), '2026-10-08');
        assert.equal(await page.locator('#as_end').inputValue(), '2026-10-09');
        assert.deepEqual(await chips(), ['두디'], '외부 참가자도 복사된다');
        await done();
    });

    check('관리자 이달의 학생·코치: 달을 추가해 저장하면 다른 설정은 두고 프로필에 트로피가 붙는다', async () => {
        const { page, done } = await openAdmin('admin-members.html');
        await page.evaluate(() => {
            AdminApi.siteConfig.get = async () => ({
                data: { config_value: window.savedConfig || { hidden: ['video'] } },
            });
            AdminApi.siteConfig.save = async value => ((window.savedConfig = value), {});
            Api.navConfig = async () => window.savedConfig || {};
        });
        await page.locator('#adminAwards').click();
        await page.locator('#awardAdd').click();
        await page.locator('[data-award="month"]').fill('2026-10');
        await page.locator('[data-award="student"]').selectOption('gaon');
        await page.locator('#awardAdd').click();
        assert.equal(await page.locator('[data-award="month"]').first().inputValue(), '2026-11');
        await page.locator('#adminDrawerSave').click();
        await page.waitForFunction(() => window.savedConfig && !AdminCore.state.drawer);
        assert.deepEqual(await page.evaluate(() => window.savedConfig), {
            hidden: ['video'],
            awards: [{ month: '2026-10', student: 'gaon', coach: '' }],
        });
        const awards = await page.evaluate(() => {
            _profileSoopId = 'GAON';
            renderProfileAwards();
            return [...document.querySelectorAll('#mp-awards button')].map(b => b.getAttribute('aria-label'));
        });
        assert.deepEqual(awards, ['이달의 학생 2026년 10월']);
        await done();
    });
};
