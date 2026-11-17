(function () {
    'use strict';
    const C = () => window.AdminCore;
    const RACE_CHOICES = ['테란', '저그', '프로토스', '랜덤'];
    const S = {
        page: 0,
        size: 25,
        count: 0,
        rows: [],
        expanded: new Map(),
        opening: new Set(),
        loadSeq: 0,
        members: [],
        roundCounts: {},
        options: null,
        people: null,
        loaded: false,
    };

    function esc(v) {
        return C().esc(v);
    }
    function resultKind(v) {
        const s = String(v || '')
            .trim()
            .toLowerCase();
        if (['승', '승리', 'win', 'w'].includes(s)) return 'win';
        if (['패', '패배', 'loss', 'lose', 'l'].includes(s)) return 'loss';
        return '';
    }
    // 세트 스코어는 라운드 수가 아니라 세트(세트명이 같은 라운드 묶음, 비우면 '단일') 수다.
    // 세트마다 라운드를 더 많이 이긴 쪽이 그 세트를 가져가고, '번외'는 스코어에 넣지 않는다.
    function validateScore(match, rounds) {
        const sets = new Map();
        rounds.forEach(r => {
            const k = resultKind(r.result);
            const name = String(r.set_name || '').trim() || '단일';
            if (!k || name === '번외') return;
            const s = sets.get(name) || { win: 0, loss: 0 };
            s[k]++;
            sets.set(name, s);
        });
        if (!sets.size) return null;
        let w = 0,
            l = 0;
        sets.forEach(s => {
            if (s.win > s.loss) w++;
            if (s.loss > s.win) l++;
        });
        const score = `${w}:${l}`,
            final = w > l ? '승' : w < l ? '패' : '무';
        const mismatches = [];
        if (match.set_result && String(match.set_result).replace(/\s/g, '') !== score)
            mismatches.push(`세트 스코어 ${match.set_result} ↔ ${score}`);
        if (
            match.final_result &&
            resultKind(match.final_result) &&
            resultKind(match.final_result) !== resultKind(final)
        )
            mismatches.push(`결과 ${match.final_result} ↔ ${final}`);
        return { w, l, score, final, mismatches };
    }
    const Combo = window.AdminCombo;
    // 추천에 쓰는 최근 기록. 선수 명단은 티어표에서 받는다.
    async function loadChoices() {
        if (S.options) return;
        const [matches, rounds, people] = await Promise.all([
            AdminApi.matches.recentChoices(),
            AdminApi.rounds.recentChoices(),
            S.people || AdminApi.tierMembers.all('nickname,soop_id,race,tier,affiliation'),
        ]);
        S.people = people;
        const recent = (rows, key) => Combo.byFrequency(rows.map(r => r[key]));
        S.options = {
            opponents: recent(matches, 'opponent_team'),
            formats: recent(matches, 'match_format'),
            methods: recent(matches, 'method'),
            sets: recent(rounds, 'set_name'),
            rounds: recent(rounds, 'round_name').sort((x, y) => x.localeCompare(y, 'ko', { numeric: true })),
            maps: recent(rounds.slice(0, 200), 'map_name'), // 요즘 쓰는 맵만
            rivals: rounds.filter(r => r.opponent_player),
        };
    }
    const choice = key => ({ items: () => S.options?.[key] || [] });
    Combo.define('record-opponent', {
        items: () => [...(S.options?.opponents || []), ...Combo.byFrequency((S.people || []).map(p => p.affiliation))],
    });
    Combo.define('record-format', choice('formats'));
    Combo.define('record-method', choice('methods'));
    Combo.define('record-set', choice('sets'));
    Combo.define('record-round', choice('rounds'));
    Combo.define('record-map', choice('maps'));
    // 고른 선수의 종족·티어를 옆 칸에 채운다
    const fillPlayer = side => (item, el) => {
        const card = el.closest('.admin-round-row');
        [
            ['race', item.race],
            ['tier', item.tier],
        ].forEach(([k, v]) => {
            const box = card.querySelector(`[data-k="${side}_${k}"]`);
            if (v && [...box.options].some(o => o.value === String(v))) box.value = v;
        });
    };
    const ourPlayers = () => Combo.membersOn(C().value('ar_date')).map(Combo.memberItem);
    Combo.define('record-our-player', { items: ourPlayers, pick: fillPlayer('our') });
    // 상대 대학 선수부터. 적기 시작하면 다른 소속과 예전 상대까지 찾는다. 내전은 우리 멤버가 상대다.
    Combo.define('record-rival', {
        items: (el, query) => {
            const team = C().value('ar_opp').trim();
            if (team === '내전') return ourPlayers();
            const people = (S.people || []).map(p => ({
                ...Combo.memberItem(p),
                note: [p.affiliation, p.race, Combo.tierText(p.tier)].filter(Boolean).join(' · '),
                team: p.affiliation,
            }));
            const mates = people
                .filter(p => team && p.team === team)
                .map(p => ({ ...p, note: Combo.memberItem(p).note }));
            if (!query && mates.length) return mates;
            const past = (S.options?.rivals || []).map(r => ({
                value: r.opponent_player,
                note: '이전 상대',
                race: r.opponent_race,
                tier: r.opponent_tier,
            }));
            return query ? [...mates, ...people, ...past] : past;
        },
        pick: fillPlayer('opponent'),
    });
    // 목록 위 검색 칸. 고르면 바로 찾는다. 지난 기록을 찾는 칸이라 퇴단 멤버도 뒤에 붙인다.
    const search = { pick: () => report(load(0)) };
    Combo.define('find-opponent', { ...choice('opponents'), ...search });
    Combo.define('find-format', { ...choice('formats'), ...search });
    Combo.define('find-player', {
        items: () => [
            ...Combo.membersOn('').map(Combo.memberItem),
            ...S.members.filter(m => m.left_date).map(m => ({ ...Combo.memberItem(m), note: '퇴단' })),
        ],
        ...search,
    });
    // 같은 세트의 다음 라운드 이름(1R → 2R). 규칙에 안 맞는 이름이면 비워 둔다.
    function nextRoundName(setName, before) {
        const last = before.filter(r => (r.set_name || '') === (setName || '')).pop();
        if (!last) return '1R';
        const n = /^(\d+)R$/i.exec(last.round_name || '');
        return n ? `${Number(n[1]) + 1}R` : '';
    }
    // 서랍(540px)에 12칸 표는 너무 좁아서 라운드 하나를 카드 하나로 세운다.
    function roundRow(r = {}, idx = 0) {
        const f = (label, k, attrs = '', cls = '') =>
            `<label class="admin-round-field${cls}"><span>${label}</span><input class="admin-input" data-k="${k}" value="${esc(r[k] || '')}"${attrs}></label>`;
        const tierField = (label, k) =>
            `<label class="admin-round-field"><span>${label}</span><select class="admin-input" data-k="${k}">${C().selectOptions(C().tierChoices(r[k]), r[k])}</select></label>`;
        // 목록에 없는 값은 지우지 않게 끝에 그대로 보여 준다.
        const raceField = (label, k) => {
            const v = r[k] || '';
            const list = ['', ...RACE_CHOICES, ...(v && !RACE_CHOICES.includes(v) ? [v] : [])];
            return `<label class="admin-round-field"><span>${label}</span><select class="admin-input" data-k="${k}">${list
                .map(x => `<option value="${esc(x)}"${x === v ? ' selected' : ''}>${esc(x || '-')}</option>`)
                .join('')}</select></label>`;
        };
        return `<div class="admin-round-row admin-round-card">
      <div class="admin-round-head">
        <b><span class="admin-round-no">${idx + 1}</span>라운드</b>
        <select class="admin-input admin-round-result" data-k="result" aria-label="결과"><option value="">결과</option><option${r.result === '승' ? ' selected' : ''}>승</option><option${r.result === '패' ? ' selected' : ''}>패</option></select>
        <button type="button" class="admin-btn danger admin-round-delete">삭제</button>
      </div>
      <div class="admin-round-grid">
        ${f('세트명', 'set_name', ' data-combo="record-set"')}${f('라운드명', 'round_name', ' data-combo="record-round"', ' is-wide')}
        ${f('캄몬 선수', 'our_player', ' data-combo="record-our-player"')}${raceField('종족', 'our_race')}${tierField('티어', 'our_tier')}
        ${f('상대 선수', 'opponent_player', ' data-combo="record-rival"')}${raceField('종족', 'opponent_race')}${tierField('티어', 'opponent_tier')}
        ${f('맵', 'map_name', ' data-combo="record-map"', ' is-full')}
      </div>
    </div>`;
    }
    // 결과·세트 스코어는 라운드 결과가 있으면 자동 계산한다(라운드가 없는 기록만 직접 적는다).
    function editorHtml(match = {}, rounds = [], nextNo = null) {
        const isNew = match.match_no == null;
        return `
      <div class="admin-form-grid">
        ${C().field('경기번호', C().input('ar_no', match.match_no ?? nextNo ?? '', 'number', 'min="1"'), isNew ? '다음 번호로 자동' : '')}
        ${C().field('날짜', C().input('ar_date', match.match_date || '', 'date', 'required'))}
        ${C().field('상대 대학', C().input('ar_opp', match.opponent_team || '', 'text', 'required data-combo="record-opponent"'))}
        ${C().field('형식', C().input('ar_format', match.match_format || '', 'text', 'data-combo="record-format"'))}
        ${C().field('진행 방식', C().input('ar_method', match.method || '', 'text', 'data-combo="record-method"'))}
        ${C().field('결과', C().input('ar_result', match.final_result || ''))}
        ${C().field('세트 스코어', C().input('ar_set', match.set_result || ''), '라운드 결과를 세트명별로 묶어 자동 계산')}
      </div>
      ${C().field('비고', C().textarea('ar_note', match.note || '', 'rows="2" placeholder="대회 이름·CK 이름 등"'))}
      <div class="admin-section-head"><b>라운드</b></div>
      <div class="admin-round-list" id="ar_rounds">${rounds.map(roundRow).join('')}</div>
      <button type="button" class="admin-btn admin-round-add" id="ar_add_round">+ 라운드 추가</button>`;
    }
    function collectRounds() {
        return [...document.querySelectorAll('#ar_rounds .admin-round-row')].map((tr, i) => {
            const r = {};
            tr.querySelectorAll('[data-k]').forEach(el => (r[el.dataset.k] = C().empty(el.value)));
            r.source_order = i + 1;
            return r;
        });
    }
    function refreshRounds() {
        document.querySelectorAll('#ar_rounds .admin-round-no').forEach((el, i) => {
            el.textContent = i + 1;
        });
        const check = validateScore({}, collectRounds());
        const set = document.getElementById('ar_set'),
            res = document.getElementById('ar_result');
        if (!set || !res) return;
        if (check) {
            set.value = check.score;
            res.value = check.final;
        }
        set.readOnly = res.readOnly = !!check;
    }
    async function nextMatchNo() {
        const { data, error } = await AdminApi.matches.nextNo();
        if (error) return null;
        return Number(data?.[0]?.match_no || 0) + 1;
    }
    async function getRounds(matchNo) {
        const { data, error } = await AdminApi.rounds.ofMatch(matchNo);
        if (error) throw error;
        return data || [];
    }
    async function openEditor(match) {
        match = match || {};
        const sourceNo = match.match_no;
        const rounds = sourceNo ? await getRounds(sourceNo) : [];
        const removeMatch = async () => {
            const { error } = await AdminApi.matches.remove(sourceNo);
            if (error) throw error;
            await load(S.page);
        };
        try {
            await loadChoices();
        } catch (err) {
            C().toast('추천 목록을 읽지 못했습니다. 직접 입력은 계속 사용할 수 있습니다', 'error');
        }
        const nextNo = match.match_no == null ? await nextMatchNo() : null;
        C().openDrawer({
            title: sourceNo ? '매치 수정' : '새 매치',
            html: editorHtml(match, rounds, nextNo),
            onSubmit: async () => {
                const p_match = {
                    match_no: C().intOrNull(C().value('ar_no')),
                    source_order: match.source_order || null,
                    match_date: C().value('ar_date'),
                    opponent_team: C().value('ar_opp').trim(),
                    match_format: C().empty(C().value('ar_format')),
                    method: C().empty(C().value('ar_method')),
                    final_result: C().empty(C().value('ar_result')),
                    set_result: C().empty(C().value('ar_set')),
                    note: C().empty(C().value('ar_note')),
                };
                if (!p_match.match_date || !p_match.opponent_team) throw new Error('날짜와 상대 대학은 필수입니다');
                const p_rounds = collectRounds();
                const check = validateScore(p_match, p_rounds);
                if (
                    check?.mismatches.length &&
                    !confirm(`라운드 결과와 매치 결과가 다릅니다.\n${check.mismatches.join('\n')}\n그래도 저장할까요?`)
                )
                    throw new Error('결과 불일치로 저장을 취소했습니다');
                const { data, error } = await AdminApi.matches.save(p_match, p_rounds);
                if (error) throw error;
                S.options = null;
                C().toast(`경기 ${data}번을 저장했습니다`);
                await load(S.page);
            },
            onDelete: sourceNo ? removeMatch : null,
        });
        document.getElementById('ar_add_round').onclick = () => {
            const tb = document.getElementById('ar_rounds');
            const before = collectRounds();
            const set_name = before.length ? before[before.length - 1].set_name : '단일';
            tb.insertAdjacentHTML(
                'beforeend',
                roundRow({ set_name, round_name: nextRoundName(set_name, before) }, tb.children.length)
            );
            refreshRounds();
            C().markDirty(true);
            tb.lastElementChild.querySelector('[data-k="our_player"]').focus();
        };
        const tbody = document.getElementById('ar_rounds');
        tbody.addEventListener('click', ev => {
            const b = ev.target.closest('.admin-round-delete');
            if (!b) return;
            b.closest('.admin-round-row').remove();
            refreshRounds();
            C().markDirty(true);
        });
        tbody.addEventListener('change', ev => {
            if (ev.target.matches('[data-k="set_name"]')) {
                // 세트를 바꾸면 라운드 번호도 그 세트에서 이어 센다
                const card = ev.target.closest('.admin-round-row');
                const round = card.querySelector('[data-k="round_name"]');
                const before = collectRounds().slice(0, [...tbody.children].indexOf(card));
                if (!round.value || /^\d+R$/i.test(round.value))
                    round.value = nextRoundName(ev.target.value.trim(), before) || round.value;
            }
            if (ev.target.matches('[data-k="result"], [data-k="set_name"]')) refreshRounds();
        });
        refreshRounds();
    }
    // 검색을 빨리 바꾸면 늦게 온 앞선 결과가 덮지 않게 마지막 요청만 그린다
    async function load(page = 0) {
        const seq = ++S.loadSeq;
        S.page = Math.max(0, page);
        let allowed = null;
        const player = C().value('recordsPlayer').trim();
        if (player) {
            const { data, error } = await AdminApi.rounds.matchNosOfPlayer(player);
            if (seq !== S.loadSeq) return;
            if (error) throw error;
            allowed = [...new Set((data || []).map(x => x.match_no))];
            if (!allowed.length) {
                S.rows = [];
                S.count = 0;
                render();
                return;
            }
        }
        const from = S.page * S.size,
            to = from + S.size - 1;
        const { data, count, error } = await AdminApi.matches.page({
            from,
            to,
            opponent: C().value('recordsOpponent').trim(),
            format: C().value('recordsFormat').trim(),
            matchNos: allowed,
        });
        if (seq !== S.loadSeq) return;
        if (error) throw error;
        S.rows = data || [];
        S.count = count || 0;
        S.roundCounts = {};
        const matchNos = S.rows.map(r => r.match_no).filter(v => v !== null && v !== undefined);
        if (matchNos.length) {
            const { data: roundRows, error: roundError } = await AdminApi.rounds.matchNosIn(matchNos);
            if (seq !== S.loadSeq) return;
            if (roundError) throw roundError;
            (roundRows || []).forEach(r => {
                const k = String(r.match_no);
                S.roundCounts[k] = (S.roundCounts[k] || 0) + 1;
            });
        }
        render();
    }
    async function toggleRounds(no, tr) {
        if (S.expanded.has(no)) {
            S.expanded.delete(no);
            tr.nextElementSibling?.remove();
            return;
        }
        // 받는 동안 다시 누르면 줄이 두 번 붙으므로 무시하고, 그 사이 표를 새로 그렸으면 붙이지 않는다
        if (S.opening.has(no)) return;
        S.opening.add(no);
        let rows;
        try {
            rows = await getRounds(no);
        } finally {
            S.opening.delete(no);
        }
        if (!tr.isConnected) return;
        S.expanded.set(no, rows);
        const detail = document.createElement('tr');
        detail.className = 'admin-expand-row';
        detail.innerHTML = `<td colspan="9"><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>순서</th><th>세트명</th><th>라운드명</th><th>캄몬 선수</th><th>종족</th><th>티어</th><th>상대 선수</th><th>상대 종족</th><th>상대 티어</th><th>맵</th><th>결과</th></tr></thead><tbody>${rows.map(r => `<tr><td>${r.source_order}</td><td>${esc(r.set_name)}</td><td>${esc(r.round_name)}</td><td>${esc(r.our_player)}</td><td>${esc(r.our_race)}</td><td>${esc(r.our_tier)}</td><td>${esc(r.opponent_player)}</td><td>${esc(r.opponent_race)}</td><td>${esc(r.opponent_tier)}</td><td>${esc(r.map_name)}</td><td>${wl(r.result)}</td></tr>`).join('')}</tbody></table></div></td>`;
        tr.after(detail);
    }
    function wl(v) {
        const t = String(v ?? '');
        const c = t.includes('승') ? 'h2h-win' : t.includes('패') ? 'h2h-lose' : '';
        return c ? `<span class="${c}">${esc(t)}</span>` : esc(t);
    }
    async function show() {
        render();
        if (S.loaded) return;
        S.loaded = true;
        try {
            if (!S.members.length) S.members = await C().loadMembers();
            loadChoices().catch(e => console.warn('추천 목록 조회 실패', e)); // 편집 창을 열 때 다시 받는다
            await load(0);
        } catch (e) {
            S.loaded = false;
            C().toast(`전적 조회 실패: ${C().errorText(e)}`, 'error');
        }
    }
    // 실패를 알리지 않으면 버튼이 멈춘 것처럼 보인다
    const report = p => p.catch(e => C().toast(C().errorText(e), 'error'));
    function render() {
        // 새로 그리면 펼친 라운드 줄도 사라지므로 펼침 기록도 비운다
        S.expanded.clear();
        const root = document.getElementById('adminMatchesRoot');
        root.innerHTML = `
      <div class="admin-filter-grid admin-records-filter">
        <input class="admin-input" id="recordsOpponent" data-combo="find-opponent" placeholder="상대 대학" value="${esc(C().value('recordsOpponent'))}">
        <input class="admin-input" id="recordsFormat" data-combo="find-format" placeholder="경기 형식" value="${esc(C().value('recordsFormat'))}">
        <input type="search" class="admin-input" id="recordsPlayer" data-combo="find-player" placeholder="선수 검색" value="${esc(C().value('recordsPlayer'))}">
        <button class="admin-btn primary" id="recordsSearch">조회</button>
      </div>
      <div class="admin-table-wrap"><table class="admin-table admin-table-actions"><thead><tr><th>경기번호</th><th>날짜</th><th>상대 대학</th><th>형식</th><th>진행 방식</th><th>결과</th><th>세트 스코어</th><th>라운드 수</th><th>관리</th></tr></thead><tbody>${S.rows.map(r => `<tr data-match="${r.match_no}"><td>${r.match_no}</td><td>${esc(r.match_date)}</td><td><b>${esc(r.opponent_team)}</b></td><td>${esc(r.match_format)}</td><td>${esc(r.method)}</td><td>${wl(r.final_result)}</td><td>${esc(r.set_result)}</td><td>${S.roundCounts[String(r.match_no)] || 0}</td><td><button class="admin-btn" data-edit="${r.match_no}">수정</button></td></tr>`).join('') || '<tr><td colspan="9">검색 결과가 없습니다</td></tr>'}</tbody></table></div>
      ${matchPaginationHtml(S.count, S.page + 1, S.size, 'adminRecordsPage', '경기')}`;
        root.querySelector('#recordsSearch').onclick = () => report(load(0));
        root.querySelector('.admin-records-filter').onkeydown = ev => {
            if (ev.key === 'Enter' && !ev.isComposing && ev.target.matches('input')) report(load(0));
        };
        root.querySelectorAll('[data-edit]').forEach(
            b =>
                (b.onclick = ev => {
                    ev.stopPropagation();
                    report(openEditor(S.rows.find(r => String(r.match_no) === b.dataset.edit)));
                })
        );
        root.querySelectorAll('tr[data-match]').forEach(
            tr => (tr.onclick = () => report(toggleRounds(Number(tr.dataset.match), tr)))
        );
    }
    async function init() {
        if (document.body.dataset.adminPage !== 'records') return;
        C().addPageTool({
            id: 'recordsAdd',
            label: '새 매치',
            icon: 'plus',
            scope: '#view-record-matches',
            onClick: () => report(openEditor(null)),
        });
        await show();
    }
    window.adminRecordsPage = page => report(load(page - 1));
    bootPage(() => {}, { siteData: false });
    document.addEventListener('admin:ready', init);
})();
