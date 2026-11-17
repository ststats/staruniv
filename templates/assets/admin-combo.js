/**
 * 관리자 입력창 공용 자동완성. 브라우저 datalist 대신 쓴다(순서·조건을 정할 수 없고 브라우저가 기억한 옛 입력까지 섞인다).
 * 입력창에 data-combo="이름"을 적고 AdminCombo.define(이름, { items, pick })으로 목록을 정한다.
 *   items(el, query): 문자열 또는 { value, note, keys } 배열. 앞에 있을수록 먼저 나온다. keys는 value 말고 검색에 쓸 말
 *   pick(item, el): 목록에서 골랐을 때(직접 적으면 안 부른다)
 * 고르면 input·change 이벤트가 나가므로 폼의 다른 처리는 직접 적은 때와 같다. 목록에 없는 값도 그대로 쓸 수 있다.
 */
(function () {
    'use strict';
    const MAX_ITEMS = 50;
    const sources = new Map();
    let open = null; // { el, items, index, typed }
    let box = null;

    // 앞부분이 맞으면 먼저, 가운데가 맞으면 그다음(searchRank). 같은 등급은 원래 순서를 지킨다.
    function filterItems(items, query) {
        if (!searchKey(query)) return items;
        const ranked = items.map(item => [searchRank([item.value, ...(item.keys || [])], query), item]);
        return [0, 1].flatMap(rank => ranked.filter(([r]) => r === rank).map(([, item]) => item));
    }

    function itemsFor(el, query) {
        const source = sources.get(el.dataset.combo);
        if (!source) return [];
        const seen = new Set();
        const items = source
            .items(el, query)
            .map(x => (typeof x === 'string' ? { value: x } : x))
            .filter(x => x.value && !seen.has(x.value) && seen.add(x.value));
        return filterItems(items, query).slice(0, MAX_ITEMS);
    }

    function place() {
        if (!open) return;
        if (!open.el.isConnected) return close();
        const r = open.el.getBoundingClientRect();
        const bottom = window.visualViewport ? visualViewport.offsetTop + visualViewport.height : innerHeight;
        const below = bottom - r.bottom - 8;
        const up = below < 180 && r.top > below;
        const width = Math.min(Math.max(r.width, 200), innerWidth - 16);
        box.style.width = `${width}px`;
        box.style.left = `${Math.max(8, Math.min(r.left, innerWidth - width - 8))}px`;
        box.style.maxHeight = `${Math.min(280, Math.max(80, up ? r.top - 8 : below))}px`;
        box.style.top = up ? 'auto' : `${r.bottom + 4}px`;
        box.style.bottom = up ? `${innerHeight - r.top + 4}px` : 'auto';
    }

    function highlight(index) {
        open.index = index;
        [...box.children].forEach((el, i) => {
            el.classList.toggle('active', i === index);
            el.setAttribute('aria-selected', String(i === index));
        });
        const on = box.children[index];
        on?.scrollIntoView({ block: 'nearest' });
        if (on) open.el.setAttribute('aria-activedescendant', on.id);
        else open.el.removeAttribute('aria-activedescendant');
    }

    function show(el, typed) {
        const items = itemsFor(el, typed ? el.value : '');
        const value = searchKey(el.value);
        // 이미 다 적은 값 하나만 남으면 더 고를 것이 없다
        if (!items.length || (typed && items.length === 1 && searchKey(items[0].value) === value)) return close();
        if (open && open.el !== el) close();
        if (!box) {
            box = document.createElement('div');
            box.className = 'admin-combo';
            box.id = 'adminCombo';
            box.setAttribute('role', 'listbox');
            // 누르는 동안 입력창 포커스를 잃지 않게 한다
            box.addEventListener('mousedown', ev => ev.preventDefault());
            box.addEventListener('click', ev => {
                const item = ev.target.closest('.admin-combo-item');
                if (item && open) pick([...box.children].indexOf(item));
            });
            document.body.appendChild(box);
        }
        open = { el, items, index: -1, typed };
        const esc = window.AdminCore.esc;
        box.innerHTML = items
            .map(
                (item, i) =>
                    `<div class="admin-combo-item" role="option" id="adminCombo-${i}"><b>${esc(item.value)}</b>${item.note ? `<span>${esc(item.note)}</span>` : ''}</div>`
            )
            .join('');
        box.hidden = false;
        box.scrollTop = 0;
        el.setAttribute('aria-expanded', 'true');
        place();
        const current = items.findIndex(item => searchKey(item.value) === value);
        highlight(typed ? 0 : current);
    }

    function close() {
        if (!open) return;
        open.el.setAttribute('aria-expanded', 'false');
        open.el.removeAttribute('aria-activedescendant');
        open = null;
        box.hidden = true;
    }

    function pick(index) {
        const { el, items } = open;
        const item = items[index];
        close();
        el.value = item.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        close(); // 위 input 이벤트로 다시 열린 목록을 닫는다
        sources.get(el.dataset.combo).pick?.(item, el);
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    const comboOf = ev => (ev.target instanceof Element ? ev.target.closest('input[data-combo]') : null);
    document.addEventListener('focusin', ev => {
        const el = comboOf(ev);
        if (!el || el.readOnly) return;
        el.autocomplete = 'off';
        el.setAttribute('role', 'combobox');
        el.setAttribute('aria-controls', 'adminCombo');
        show(el, false);
    });
    document.addEventListener('focusout', ev => {
        if (open && ev.target === open.el) close();
    });
    // 고른 뒤 다시 누르면 목록을 다시 연다
    document.addEventListener('click', ev => {
        const el = comboOf(ev);
        if (el && !el.readOnly && !open) show(el, false);
    });
    document.addEventListener('input', ev => {
        const el = comboOf(ev);
        if (el && el === document.activeElement) show(el, true);
    });
    // 서랍의 Esc(닫기)와 폼의 Enter(저장)보다 먼저 받는다. 한글 조합 중에는 건드리지 않는다.
    document.addEventListener(
        'keydown',
        ev => {
            const el = comboOf(ev);
            if (!el || el.readOnly || ev.isComposing) return;
            const step = { ArrowDown: 1, ArrowUp: -1 }[ev.key];
            if (step) {
                ev.preventDefault();
                if (!open) return show(el, false);
                const n = open.items.length;
                highlight(open.index < 0 ? (step > 0 ? 0 : n - 1) : (open.index + step + n) % n);
            } else if (open && ev.key === 'Enter') {
                ev.preventDefault();
                ev.stopImmediatePropagation();
                if (open.index >= 0) pick(open.index);
                else close();
            } else if (open && ev.key === 'Escape') {
                ev.preventDefault();
                ev.stopImmediatePropagation();
                close();
            }
        },
        true
    );
    document.addEventListener('scroll', ev => ev.target !== box && place(), true);
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);

    // 많이 나온 값부터. rows가 최신순이면 같은 횟수에서는 최근 값이 앞선다.
    function byFrequency(values) {
        const count = new Map();
        values.forEach(v => {
            const key = String(v ?? '').trim();
            if (key) count.set(key, (count.get(key) || 0) + 1);
        });
        return [...count].sort((a, b) => b[1] - a[1]).map(([v]) => v);
    }

    // 그날 소속이던 멤버(날짜가 없으면 지금 멤버). 재입단한 사람은 그날의 입단 기록 하나만 나온다.
    const day = v => String(v || '').slice(0, 10);
    function membersOn(date) {
        return (window.AdminCore.state.members || []).filter(m =>
            date
                ? (!m.joined_date || day(m.joined_date) <= date) && (!m.left_date || day(m.left_date) >= date)
                : !day(m.left_date)
        );
    }
    const tierText = t => (/^\d$/.test(String(t ?? '')) ? `${t}티어` : t || '');
    const memberItem = m => ({
        value: m.nickname || m.name || '',
        note: [m.race, tierText(m.tier)].filter(Boolean).join(' · '),
        keys: [m.name, m.soop_id].filter(Boolean),
        race: m.race,
        tier: m.tier,
    });

    window.AdminCombo = {
        define: (key, source) => sources.set(key, source),
        byFrequency,
        membersOn,
        memberItem,
        tierText,
    };
})();
