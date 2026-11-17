(function () {
    'use strict';
    const C = () => window.AdminCore;
    const COLORS = [
        ['red', '빨강'],
        ['orange', '주황'],
        ['yellow', '노랑'],
        ['green', '초록'],
        ['blue', '파랑'],
        ['indigo', '남색'],
        ['purple', '보라'],
        ['light_gray', '연한 회색'],
    ];

    function colorPicker(selected) {
        const key = COLORS.some(x => x[0] === selected) ? selected : 'blue';
        return `<div class="admin-color-grid">${COLORS.map(
            ([v, l]) =>
                `<label class="admin-color-option"><input type="radio" name="schedule_color" value="${v}"${v === key ? ' checked' : ''}><span class="admin-color-swatch" style="--ev-light:${CAL_COLOR_PALETTE[v][0]};--ev-dark:${CAL_COLOR_PALETTE[v][1]}"></span><b>${l}</b></label>`
        ).join('')}</div>`;
    }

    const Combo = window.AdminCombo;
    // 최근에 넣은 일정부터(날짜가 아니라 등록 순서라 앞으로의 일정도 앞에 온다)
    const recentEvents = () => calEvents.slice().sort((a, b) => Number(b.id) - Number(a.id));
    const subjectOf = () => C().value('as_person').trim();
    const eventsOf = subject => recentEvents().filter(ev => ev.person === subject);
    const memberOfSubject = subject =>
        subject &&
        Combo.membersOn('').find(m => [m.nickname, m.name, calName(m.name, m.soop_id)].some(v => v && v === subject));
    // 자주 쓴 주체부터, 아직 안 쓴 멤버는 뒤에. 퇴단한 멤버는 뺀다.
    Combo.define('schedule-subject', {
        items: () => {
            const used = Combo.byFrequency(recentEvents().map(ev => ev.person)).map(value => {
                const type = eventsOf(value)[0].subjectType;
                const member = memberOfSubject(value);
                const name = member && (member.nickname || member.name);
                return {
                    value,
                    gone: type === 'person' && !member,
                    note: member ? (name === value ? '' : name) : { group: '단체', competition: '대회' }[type],
                    keys: member ? [member.nickname, member.name] : [],
                    id: member?.soop_id,
                };
            });
            const ids = new Set(used.map(x => x.id).filter(Boolean));
            const rest = Combo.membersOn('')
                .filter(m => !ids.has(m.soop_id))
                .map(Combo.memberItem);
            return [...used.filter(x => !x.gone), ...rest];
        },
    });
    // 같은 주체의 일정명만. 주체를 비웠으면 전체에서 고른다.
    Combo.define('schedule-title', {
        items: () => {
            const mine = eventsOf(subjectOf());
            return Combo.byFrequency((mine.length ? mine : recentEvents()).map(ev => ev.title));
        },
    });
    Combo.define('schedule-time', { items: () => [...Combo.byFrequency(recentEvents().map(ev => ev.time)), '미정'] });
    // 새 일정에서 주체를 정하면 유형·색을 그 주체의 지난 일정대로 맞추고, 멤버 개인 일정이면 본인을 참가자로 고른다.
    function applySubject() {
        const last = eventsOf(subjectOf())[0];
        const member = memberOfSubject(subjectOf());
        const type = last ? last.subjectType : member ? 'person' : '';
        if (type) document.getElementById('as_subject_type').value = type;
        const color = last && document.querySelector(`input[name="schedule_color"][value="${CSS.escape(last.color)}"]`);
        if (color) color.checked = true;
        const self =
            type === 'person' &&
            member &&
            document.querySelector(`#as_members [value="${CSS.escape(member.soop_id)}"]`);
        if (self && !document.querySelector('#as_members input:checked')) self.click();
    }

    async function refresh(date) {
        const keep = date || (typeof calSelectedDateStr !== 'undefined' ? calSelectedDateStr : '') || todayStr();
        await calLoadPublicData();
        if (keep) calSelectDate(keep);
    }

    const activeScheduleMember = m => m.soop_id && !String(m.left_date || '').trim();
    // 체크박스 묶음에서 고른 순서를 기억한다(목록 순서가 아니라 고른 순서로 저장한다). initial은 이미 저장된 순서.
    function trackPickOrder(list, initial = []) {
        const checked = () => [...list.querySelectorAll('input:checked')].map(el => el.value);
        let order = [];
        const reset = (saved = []) => {
            const now = checked();
            order = [...saved.filter(id => now.includes(id)), ...now.filter(id => !saved.includes(id))];
        };
        reset(initial);
        list.addEventListener('change', ev => {
            if (!ev.target.matches('input[type="checkbox"]')) return;
            order = order.filter(id => id !== ev.target.value);
            if (ev.target.checked) order.push(ev.target.value);
        });
        return { picked: () => order.filter(id => checked().includes(id)), reset };
    }
    function participantRows(row) {
        const selected = Array.isArray(row?.participants) ? row.participants : [];
        const known = C().state.members || [];
        return `<div class="admin-pick-grid" id="as_members">${known
            .filter(activeScheduleMember)
            .map(m => {
                const p = selected.find(x => x.soop_id === m.soop_id);
                return `<label class="admin-pick-item"><input type="checkbox" value="${C().esc(m.soop_id)}"${p ? ' checked' : ''}><span>${C().esc(m.nickname || m.name || m.soop_id)}</span></label>`;
            })
            .join('')}</div>`;
    }

    function readParticipants(row, selected) {
        const members = C().state.members || [];
        const previous = Array.isArray(row?.participants) ? row.participants : [];
        const participants = selected.map(id => {
            const member = members.find(m => m.soop_id === id && activeScheduleMember(m));
            if (!member) throw new Error('현재 소속 멤버만 참가자로 선택할 수 있습니다');
            return { soop_id: id, name: member.name || member.nickname || id };
        });
        // 기존 일정에 등록된 퇴단 멤버는 선택 목록에서 숨기되 저장할 때 보존한다.
        for (const old of previous) {
            if (!old.soop_id || selected.includes(old.soop_id)) continue;
            if (members.some(m => m.soop_id === old.soop_id && activeScheduleMember(m))) continue;
            participants.push({ soop_id: old.soop_id, name: old.name || old.soop_id });
        }
        return [...participants, ...externalNames().map(name => ({ name }))];
    }

    // 외부 참가자: 이름을 적고 Enter(또는 목록에서 고르기)하면 아래에 하나씩 붙는다. 누르면 빠진다.
    const externalChip = name =>
        `<button type="button" class="admin-chip" data-name="${C().esc(name)}" aria-label="${C().esc(name)} 빼기">${C().esc(name)}<span aria-hidden="true">×</span></button>`;
    const externalNames = () =>
        [...document.querySelectorAll('#as_external_list [data-name]')].map(x => x.dataset.name);
    let people = null; // 티어표 선수
    Combo.define('schedule-external', {
        items: (el, query) => {
            const added = new Set(externalNames());
            const ours = new Set(Combo.membersOn('').map(m => m.nickname || m.name));
            // 전에 부른 사람을 자주 부른 순서로, 적기 시작하면 티어표 전체에서 찾는다
            const past = Combo.byFrequency(
                recentEvents().flatMap(ev => ev.participants.filter(p => p && !p.soop_id).map(p => p.name))
            );
            const known = new Map((people || []).map(p => [p.nickname, p]));
            const item = name => {
                const p = known.get(name);
                return p
                    ? {
                          ...Combo.memberItem(p),
                          note: [p.affiliation, p.race, Combo.tierText(p.tier)].filter(Boolean).join(' · '),
                      }
                    : { value: name };
            };
            return [...past, ...(query ? known.keys() : [])].filter(n => !added.has(n) && !ours.has(n)).map(item);
        },
        pick: (_, el) => addExternal(el.value),
    });
    // 여러 명을 쉼표나 줄바꿈으로 붙여 넣어도 된다. 우리 멤버 이름이면 위의 참가 멤버에서 고른다.
    function addExternal(text) {
        const names = text.split(/[,\n]/).map(x => x.trim());
        document.getElementById('as_external').value = '';
        for (const name of names) {
            if (!name || externalNames().includes(name)) continue;
            const member = Combo.membersOn('').find(m => m.soop_id && (m.nickname || m.name) === name);
            const box = member && document.querySelector(`#as_members [value="${CSS.escape(member.soop_id)}"]`);
            if (box) box.checked || box.click();
            else document.getElementById('as_external_list').insertAdjacentHTML('beforeend', externalChip(name));
        }
    }
    function bindExternal() {
        const el = document.getElementById('as_external');
        el.addEventListener('keydown', ev => {
            if (ev.key !== 'Enter' || ev.isComposing || !el.value.trim()) return;
            ev.preventDefault(); // 저장이 아니라 추가
            addExternal(el.value);
        });
        // 붙여 넣은 줄바꿈은 한 줄 입력창에서 사라지므로 쉼표로 바꿔 받는다
        el.addEventListener('paste', ev => {
            const text = ev.clipboardData.getData('text');
            if (!/[,\n]/.test(text)) return;
            ev.preventDefault();
            addExternal(text);
            C().markDirty(true);
        });
        el.addEventListener('blur', () => addExternal(el.value)); // 적다 만 이름을 잃지 않게
        document.getElementById('as_external_list').addEventListener('click', ev => {
            const chip = ev.target.closest('[data-name]');
            if (!chip) return;
            chip.remove();
            C().markDirty(true);
        });
        if (!people)
            AdminApi.tierMembers
                .all('nickname,soop_id,race,tier,affiliation')
                .then(rows => (people = rows))
                .catch(e => console.warn('티어표 선수 추천 조회 실패', e));
    }

    const shiftDay = (date, days) => {
        const [y, m, d] = date.split('-').map(Number);
        return todayStr(new Date(y, m - 1, d + days));
    };
    // from: 복사할 일정. 내용은 그대로 두고 날짜만 일주일 뒤로 채운 새 일정으로 연다.
    function openEvent(row, date, from = null) {
        const isNew = !row;
        const base =
            row || (from && { ...from, startDate: shiftDay(from.startDate, 7), endDate: shiftDay(from.endDate, 7) });
        const start = base?.startDate || date || window.calSelectedDateStr || todayStr();
        const end = base?.endDate || start;
        const selectedColor = base?.color || 'blue';
        const otherParticipants = Array.isArray(base?.participants) ? base.participants.filter(p => !p.soop_id) : [];
        C().openDrawer({
            title: isNew ? '일정 추가' : '일정 수정',
            html: `
        ${isNew ? '' : '<button type="button" class="admin-btn admin-btn-compact admin-copy" id="as_copy">복사해서 새 일정</button>'}
        <div class="admin-form-grid">
          ${C().field('시작일', C().input('as_start', start, 'date', 'required'))}
          ${C().field('종료일', C().input('as_end', end, 'date', 'required'))}
          ${C().field('시간', C().input('as_time', base?.time || '', 'text', 'data-combo="schedule-time" placeholder="19:00 또는 미정 (비우면 숨김)"'))}
          ${C().field('주체', C().input('as_person', base?.person || '', 'text', 'required maxlength="60" data-combo="schedule-subject" placeholder="예: 캄몬, ASL22, 윤환"'))}
        </div>
        ${C().field(
            '주체 유형',
            C().select(
                'as_subject_type',
                [
                    ['other', '미분류 (기존)'],
                    ['person', '개인'],
                    ['group', '단체'],
                    ['competition', '대회'],
                ],
                base?.subjectType || 'other'
            )
        )}
        ${C().field('일정명', C().input('as_title', base?.title || '', 'text', 'required maxlength="120" data-combo="schedule-title"'))}
        ${C().field('상세 설명', C().textarea('as_detail', base?.detail || '', 'rows="4"'))}
        <div class="admin-field"><span>참가 멤버 <em class="admin-pick-count" id="as_count"></em><button type="button" class="admin-btn admin-btn-compact" id="as_all"></button></span>${participantRows(base)}</div>
        ${C().field('외부 참가자', C().input('as_external', '', 'text', 'data-combo="schedule-external" placeholder="이름을 적고 Enter"'))}
        <div class="admin-chip-list" id="as_external_list">${otherParticipants.map(p => externalChip(p.name)).join('')}</div>
        <div class="admin-field"><span>색상</span>${colorPicker(selectedColor)}</div>`,
            onSubmit: async () => {
                const startDate = C().value('as_start'),
                    endDate = C().value('as_end') || startDate;
                if (!startDate || !endDate) throw new Error('시작일과 종료일이 필요합니다');
                if (endDate < startDate) throw new Error('종료일은 시작일보다 빠를 수 없습니다');
                if (!C().value('as_person').trim()) throw new Error('주체를 입력하세요');
                if (!C().value('as_title').trim()) throw new Error('일정명을 입력하세요');
                const color = document.querySelector('input[name="schedule_color"]:checked')?.value || 'blue';
                const dbRow = {
                    start_date: startDate,
                    end_date: endDate,
                    event_time: C().empty(C().value('as_time')),
                    person: C().value('as_person').trim(),
                    title: C().value('as_title').trim(),
                    subject_type: C().value('as_subject_type'),
                    participants: readParticipants(row, picks.picked()),
                    detail: C().empty(C().value('as_detail')),
                    color,
                };
                let error;
                if (row?.id) ({ error } = await AdminApi.schedule.update(row.id, dbRow));
                else {
                    dbRow.id = Date.now();
                    dbRow.source_order = await C().nextSourceOrder('calendar_events');
                    ({ error } = await AdminApi.schedule.insert(dbRow));
                }
                if (error) throw error;
                C().toast('일정을 저장했습니다');
                await refresh(startDate);
            },
            onDelete: row?.id
                ? async () => {
                      const { error } = await AdminApi.schedule.remove(row.id);
                      if (error) throw error;
                      C().toast('일정을 삭제했습니다');
                      await refresh(start);
                  }
                : null,
            deleteConfirm: '이 일정을 삭제할까요?',
        });
        const picks = trackPickOrder(
            document.getElementById('as_members'),
            (base?.participants || []).map(p => p.soop_id).filter(Boolean)
        );
        bindExternal();
        document.getElementById('as_copy')?.addEventListener('click', () => {
            if (C().closeDrawer()) openEvent(null, '', row);
        });
        const boxes = () => [...document.querySelectorAll('#as_members input')];
        const all = document.getElementById('as_all');
        const count = () => {
            const n = boxes().filter(x => x.checked).length;
            document.getElementById('as_count').textContent = `${n}명`;
            all.textContent = n === boxes().length ? '전체 해제' : '전체 선택';
        };
        count();
        document.getElementById('as_members').addEventListener('change', count);
        all.onclick = () => {
            const on = boxes().some(x => !x.checked);
            boxes().forEach(x => x.checked !== on && x.click());
        };
        if (isNew) document.getElementById('as_person').addEventListener('change', applySubject);
        // 시작일을 옮기면 하루짜리 일정의 종료일도 같이 옮긴다
        let lastStart = start;
        document.getElementById('as_start').addEventListener('change', ev => {
            const endBox = document.getElementById('as_end');
            if (endBox.value === lastStart || endBox.value < ev.target.value) endBox.value = ev.target.value;
            lastStart = ev.target.value;
        });
    }

    // 그날 이미 휴방으로 등록된 사람은 퇴단했어도 선택지에 남겨 둔다.
    function offAirChecklist(date) {
        const current = new Set(calOffAirForDate(date));
        const members = (C().state.members || []).filter(m => m.soop_id && (!m.left_date || current.has(m.soop_id)));
        if (!members.length) return '<p class="admin-help">선택할 수 있는 멤버가 없습니다</p>';
        return members
            .map(
                m =>
                    `<label class="admin-pick-item"><input type="checkbox" value="${C().esc(m.soop_id)}"${current.has(m.soop_id) ? ' checked' : ''}><span>${C().esc(m.nickname || m.name || m.soop_id)}</span></label>`
            )
            .join('');
    }

    function openOffAir(date) {
        let shownDate = date || calSelectedDateStr || todayStr();
        C().openDrawer({
            title: '휴방 관리',
            html: `
        ${C().field('날짜', C().input('ao_date', shownDate, 'date', 'required'))}
        <div class="admin-field"><span>휴방 멤버 <em class="admin-pick-count" id="ao_count"></em></span>
          <div class="admin-pick-grid" id="ao_members">${offAirChecklist(shownDate)}</div>
        </div>
        <p class="admin-help">체크한 멤버가 그날 휴방으로 표시됩니다. 체크를 풀면 휴방에서 빠집니다</p>
      `,
            onSubmit: async () => {
                const offDate = C().value('ao_date');
                if (!offDate) throw new Error('날짜를 선택하세요');
                const before = new Set(calOffAirForDate(offDate));
                const after = new Set(picks.picked());
                const add = [...after].filter(id => !before.has(id));
                const remove = [...before].filter(id => !after.has(id));
                if (!add.length && !remove.length) throw new Error('바뀐 내용이 없습니다');
                let removed = false;
                try {
                    if (remove.length) {
                        const { error } = await AdminApi.schedule.removeOffAir(offDate, remove);
                        if (error) throw error;
                        removed = true;
                    }
                    if (add.length) {
                        const start = await C().nextSourceOrder('calendar_off_air');
                        const { error } = await AdminApi.schedule.addOffAir(
                            add.map((soop_id, i) => ({ off_date: offDate, soop_id, source_order: start + i }))
                        );
                        if (error) throw error;
                    }
                } catch (err) {
                    // 빼기는 됐는데 넣기에서 실패하면 DB는 이미 바뀌었으므로 달력을 다시 받아 화면을 맞춘다
                    if (removed) await refresh(offDate).catch(() => {});
                    throw err;
                }
                C().toast(`휴방을 저장했습니다. (추가 ${add.length} · 삭제 ${remove.length})`);
                await refresh(offDate);
            },
        });
        const list = document.getElementById('ao_members');
        const picks = trackPickOrder(list, calOffAirForDate(shownDate));
        const count = () => {
            const el = document.getElementById('ao_count');
            if (el) el.textContent = `${list.querySelectorAll('input:checked').length}명`;
        };
        count();
        list?.addEventListener('change', count);
        document.getElementById('ao_date')?.addEventListener('change', ev => {
            const d = ev.target.value;
            if (!d || d === shownDate) return;
            shownDate = d;
            list.innerHTML = offAirChecklist(d);
            picks.reset(calOffAirForDate(d));
            count();
        });
    }

    async function init() {
        if (document.body.dataset.adminPage !== 'schedule') return;
        await C().loadMembers();
        const publicOffAirExtra = window.calOffAirExtra;
        window.calCardExtra = item =>
            C().state.editMode
                ? `<button type="button" class="admin-inline-edit" data-admin-event-id="${C().esc(item.id)}">수정</button>`
                : '';
        window.calOffAirExtra = (date, type) => {
            const publicHtml = typeof publicOffAirExtra === 'function' ? publicOffAirExtra(date, type) : '';
            const addHtml =
                C().state.editMode && type === 'selected'
                    ? `<button type="button" class="admin-inline-add" data-admin-offair-add="${C().esc(date)}">휴방 관리</button>`
                    : '';
            return publicHtml + addHtml;
        };
        document.addEventListener(
            'click',
            ev => {
                if (!C().state.editMode) return;
                const edit = ev.target.closest('[data-admin-event-id]');
                if (edit) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const row = (typeof calEvents !== 'undefined' ? calEvents : []).find(
                        x => String(x.id) === String(edit.dataset.adminEventId)
                    );
                    if (row) openEvent(row, row.startDate);
                    return;
                }
                const off = ev.target.closest('.cal-offair-chips[data-offair-date]');
                if (off) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    openOffAir(off.dataset.offairDate);
                    return;
                }
                const addOff = ev.target.closest('[data-admin-offair-add]');
                if (addOff) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    openOffAir(addOff.dataset.adminOffairAdd);
                    return;
                }
                const cell = ev.target.closest('.cal-day-cell[data-date]');
                if (cell && !ev.target.closest('.cal-cell-event')) {
                    setTimeout(() => openEvent(null, cell.dataset.date), 0);
                }
            },
            true
        );
        if (typeof calRenderSelectedDateSchedules === 'function') calRenderSelectedDateSchedules();
        if (typeof calRenderTodaySchedules === 'function') calRenderTodaySchedules();
    }
    document.addEventListener('admin:ready', init);
})();
