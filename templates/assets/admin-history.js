(function () {
    'use strict';
    const C = () => window.AdminCore;
    let rows = [];

    function normalize(item) {
        return {
            id: item.id,
            entry_kind: item.entry_kind || 'manual',
            date: item.event_date || '',
            type: item.event_type || 'event',
            title: item.title || '',
            desc: item.description || '',
            members: Array.isArray(item.members) ? item.members : [],
            youtube: item.youtube_url || '',
            image: item.image_path || '',
            order: item.sort_order ?? 0,
            hidden: !!item.hidden,
        };
    }

    // 한 번 읽어 화면에 넘기고, 직접 추가한 항목(manual)은 편집용으로 rows에 둔다
    async function timeline() {
        const data = (await AdminApi.history.timeline()) || [];
        rows = data.filter(r => (r.entry_kind || 'manual') === 'manual').map(normalize);
        return data;
    }

    async function load() {
        await render();
    }

    async function render() {
        const root = document.getElementById('history-root');
        if (!root) return;
        let data;
        try {
            data = await histLoadData(timeline);
        } catch (e) {
            console.error('연혁 조회 실패:', e);
            root.innerHTML = histLoadFailedHtml();
            return;
        }
        const merged = histMergeItems(data, SiteData.members, true);
        histRegisterItems(merged);
        histRenderTypeBar(merged);
        window.histRedraw = render;
        root.innerHTML = histTimelineHtml(histFilterItems(merged), {
            members: SiteData.members,
            avatarUrl: getProfileImgUrl,
            admin: true,
        });
        C().addPageTool({
            id: 'adminHistoryAdd',
            label: '연혁 추가',
            icon: 'plus',
            scope: '#view-history',
            onClick: () => open(null),
        });
    }

    function participantRows(selected, locked) {
        const rows = (selected || []).map(entry => {
            const parsed = histParseMember(entry); // history.js
            return { name: parsed.name || '', note: parsed.note || '' };
        });
        if (!rows.length && !locked) rows.push({ name: '', note: '' });
        return `
      <div class="admin-participants${locked ? ' is-locked' : ''}" id="ahParticipants">
        ${rows.map((r, i) => participantRowHtml(r, i, locked)).join('')}
      </div>
      <div class="admin-participant-tools">
        ${locked ? '' : '<button type="button" class="admin-btn admin-btn-compact" id="ahAddParticipant">참여 인원 추가</button>'}
        <span class="admin-help">${
            locked
                ? '자동 항목의 인원은 멤버 데이터(입단일·퇴단일)로 정해집니다. 이름 뒤 괄호 설명만 붙일 수 있습니다'
                : '멤버가 아니어도 직접 입력할 수 있고, 설명은 이름 뒤 괄호로 표시됩니다'
        }</span>
      </div>`;
    }

    function participantRowHtml(row, index, locked) {
        return `<div class="admin-participant-row" data-participant-row>
      <input class="admin-input" name="ah_member_name" value="${C().esc(row.name || '')}" placeholder="이름" data-combo="history-member" aria-label="참여 인원 이름"${locked ? ' readonly' : ''}>
      <input class="admin-input" name="ah_member_note" value="${C().esc(row.note || '')}" placeholder="설명 (예: 게스트, 코치)" aria-label="참여 인원 설명">
      ${locked ? '<span></span>' : '<button type="button" class="admin-icon-btn" data-remove-participant aria-label="참여 인원 삭제">×</button>'}
    </div>`;
    }

    // 공개 화면 뱃지(HISTORY_TYPES · .hist-type-*)와 같은 이름·색
    const TYPE_ORDER = ['founding', 'join', 'leave', 'match', 'event', 'broadcast', 'other'];
    function typePicker(selected) {
        const labels = HISTORY_TYPES;
        const key = TYPE_ORDER.includes(selected) ? selected : 'event';
        return `<div class="admin-type-grid">${TYPE_ORDER.map(
            t =>
                `<label class="admin-type-option"><input type="radio" name="ah_type" value="${t}"${t === key ? ' checked' : ''}><span class="admin-type-dot hist-type-${t}"></span><b>${C().esc(labels[t] || t)}</b></label>`
        ).join('')}</div>`;
    }

    function collectParticipants() {
        return [...document.querySelectorAll('#ahParticipants [data-participant-row]')]
            .map(row => {
                const name = row.querySelector('[name="ah_member_name"]')?.value.trim() || '';
                const note = row.querySelector('[name="ah_member_note"]')?.value.trim() || '';
                if (!name) return '';
                return histFormatMember(name, note);
            })
            .filter(Boolean);
    }

    // 그 날짜에 있던 멤버만, 이미 적은 사람은 빼고
    window.AdminCombo.define('history-member', {
        items: el => {
            const used = new Set(
                [...document.querySelectorAll('#ahParticipants [name="ah_member_name"]')]
                    .filter(x => x !== el)
                    .map(x => x.value.trim())
            );
            return window.AdminCombo.membersOn(C().value('ah_date'))
                .map(window.AdminCombo.memberItem)
                .filter(x => !used.has(x.value));
        },
    });
    function bindParticipantEditor() {
        const box = document.getElementById('ahParticipants');
        const add = document.getElementById('ahAddParticipant');
        const bindRemove = () =>
            box?.querySelectorAll('[data-remove-participant]').forEach(btn => {
                btn.onclick = () => {
                    const rows = box.querySelectorAll('[data-participant-row]');
                    if (rows.length === 1) {
                        rows[0].querySelectorAll('input').forEach(x => (x.value = ''));
                        C().markDirty(true);
                        return;
                    }
                    btn.closest('[data-participant-row]')?.remove();
                    C().markDirty(true);
                };
            });
        add?.addEventListener('click', () => {
            box?.insertAdjacentHTML(
                'beforeend',
                participantRowHtml({ name: '', note: '' }, box.querySelectorAll('[data-participant-row]').length)
            );
            bindRemove();
            box?.lastElementChild?.querySelector('input')?.focus();
            C().markDirty(true);
        });
        bindRemove();
    }

    function open(row) {
        if (row && row.auto) return openAuto(row);
        row = row || {
            entry_kind: 'manual',
            date: '',
            type: 'event',
            title: '',
            desc: '',
            members: [],
            youtube: '',
            image: '',
            order: 0,
            hidden: false,
        };
        C().openDrawer({
            title: row.id ? '연혁 수정' : '연혁 추가',
            html: `
        <div class="admin-form-grid">
          ${C().field('날짜', C().input('ah_date', row.date, 'date', 'required'))}
          ${C().field('숨김', C().checkbox('ah_hidden', row.hidden, '공개 화면에서 숨김'))}
        </div>
        <div class="admin-field"><span>형식</span>${typePicker(row.type)}</div>
        ${C().field('제목', C().input('ah_title', row.title, 'text', 'required maxlength="120"'))}
        ${C().field('설명', C().textarea('ah_desc', row.desc, 'rows="4"'))}
        <div class="admin-field"><span>참여 인원</span>${participantRows(row.members)}</div>
        ${C().field('영상 링크(YouTube·숲 다시보기)', C().input('ah_youtube', row.youtube, 'url', 'placeholder="https://..."'), '숲 다시보기 썸네일은 저장 후 다음 정기 수집 때 반영')}
        <div class="admin-preview-row">
          <div><b>영상 미리보기</b><div id="ahYoutubePreview" class="admin-media-preview"></div></div>
          <div><b>사진 미리보기</b><div id="ahImagePreview" class="admin-media-preview">${row.image ? `<img src="${C().esc(C().mediaUrl(row.image) || row.image)}" alt="">` : ''}</div></div>
        </div>
        ${C().field('사진', `<input class="admin-input" id="ah_image" type="file" accept="image/*">`)}
      `,
            onSubmit: async () => {
                const id = row.id || `h-${Date.now().toString(36)}`;
                const eventDate = C().value('ah_date');
                const title = C().value('ah_title').trim();
                // 검사에 걸리면 올린 사진만 남으므로 올리기 전에 확인한다
                if (!eventDate || !title) throw new Error('날짜와 제목은 필수입니다');
                let image = row.image || null;
                const file = document.getElementById('ah_image')?.files?.[0];
                if (file) image = await C().uploadMedia(file, 'history', id);
                // 같은 날 순서는 ▲▼로 정한다. 새 항목이나 날짜를 옮긴 항목은 그날 맨 뒤에 붙인다.
                let order = row.order;
                if (!row.id || row.date !== eventDate) {
                    const day = (await dayItems(eventDate)).filter(x => String(x.id) !== String(row.id));
                    order = day.length ? Math.max(...day.map((x, i) => (Number.isFinite(x.ord) ? x.ord : i))) + 1 : 0;
                }
                const payload = {
                    id,
                    entry_kind: 'manual',
                    event_date: eventDate,
                    event_type: document.querySelector('input[name="ah_type"]:checked')?.value || 'event',
                    title,
                    description: C().empty(C().value('ah_desc')),
                    members: collectParticipants(),
                    youtube_url: C().empty(C().value('ah_youtube')),
                    image_path: image,
                    sort_order: order,
                    hidden: !!document.getElementById('ah_hidden')?.checked,
                    updated_at: new Date().toISOString(),
                };
                const { error } = await AdminApi.history.upsert(payload);
                if (error) throw error;
                C().toast('연혁을 저장했습니다');
                await load();
            },
            onDelete: row.id
                ? async () => {
                      const { error } = await AdminApi.history.remove(row.id);
                      if (error) throw error;
                      C().toast('연혁을 삭제했습니다');
                      await load();
                  }
                : null,
        });
        bindParticipantEditor();
        bindMediaPreview();
    }

    function bindMediaPreview() {
        const yt = document.getElementById('ah_youtube');
        const img = document.getElementById('ah_image');
        // 연혁 화면과 같은 규칙(history.js histVideo)으로 읽는다
        const refreshYt = () => {
            const { youtubeId, soopVodNo } = histVideo(yt?.value);
            const box = document.getElementById('ahYoutubePreview');
            if (box)
                box.innerHTML = youtubeId
                    ? `<img src="https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg" alt="">`
                    : soopVodNo
                      ? '<span class="media-thumb-blank">숲</span>'
                      : '';
        };
        yt?.addEventListener('input', refreshYt);
        refreshYt();
        img?.addEventListener('change', () => {
            const f = img.files?.[0],
                box = document.getElementById('ahImagePreview');
            if (f && box) {
                // 그려진 뒤에는 미리보기 주소가 필요 없어 바로 놓아 준다
                const url = URL.createObjectURL(f);
                box.innerHTML = `<img src="${url}" alt="">`;
                box.querySelector('img').onload = () => URL.revokeObjectURL(url);
            }
        });
    }

    // 자동 항목(입단·퇴단 등)은 날짜·형식·인원을 멤버 데이터가 정해서 나머지만 override 줄에 덮어쓴다.
    function openAuto(item) {
        const labels = HISTORY_TYPES;
        C().openDrawer({
            title: '자동 연혁 수정',
            html: `
        <p class="admin-help">멤버 데이터에서 자동으로 만들어진 항목입니다. 날짜·형식·인원은 멤버의 입단일·퇴단일을 따르고, 여기서는 보이는 내용만 바꿉니다</p>
        <div class="admin-form-grid">
          ${C().field('날짜', C().input('ah_date', item.date, 'date', 'readonly'))}
          ${C().field('형식', C().input('ah_type_label', labels[item.type] || item.type, 'text', 'readonly'))}
        </div>
        ${C().field('숨김', C().checkbox('ah_hidden', item.hidden, '공개 화면에서 숨김'))}
        ${C().field('제목', C().input('ah_title', item.title, 'text', 'maxlength="120"'))}
        ${C().field('설명', C().textarea('ah_desc', item.desc, 'rows="4"'))}
        <div class="admin-field"><span>참여 인원</span>${participantRows(item.members, true)}</div>
        ${C().field('영상 링크(YouTube·숲 다시보기)', C().input('ah_youtube', item.youtube, 'url', 'placeholder="https://..."'), '숲 다시보기 썸네일은 저장 후 다음 정기 수집 때 반영')}
        <div class="admin-preview-row">
          <div><b>영상 미리보기</b><div id="ahYoutubePreview" class="admin-media-preview"></div></div>
          <div><b>사진 미리보기</b><div id="ahImagePreview" class="admin-media-preview">${item.image ? `<img src="${C().esc(C().mediaUrl(item.image) || item.image)}" alt="">` : ''}</div></div>
        </div>
        ${C().field('사진', `<input class="admin-input" id="ah_image" type="file" accept="image/*">`)}
      `,
            onSubmit: async () => {
                let image = item.image || null;
                const file = document.getElementById('ah_image')?.files?.[0];
                if (file) image = await C().uploadMedia(file, 'history', item.id);
                await saveItem(item, {
                    title: C().empty(C().value('ah_title').trim()),
                    description: C().empty(C().value('ah_desc')),
                    members: collectParticipants(),
                    youtube_url: C().empty(C().value('ah_youtube')),
                    image_path: image,
                    hidden: !!document.getElementById('ah_hidden')?.checked,
                });
                C().toast('자동 연혁을 수정했습니다');
                await load();
            },
        });
        bindParticipantEditor();
        bindMediaPreview();
    }

    async function dayItems(date) {
        const merged = histMergeItems(await histLoadData(timeline), SiteData.members, true);
        return merged.filter(x => x.date === date);
    }
    async function saveItem(item, fields) {
        const now = new Date().toISOString();
        const { error } = item.auto
            ? await AdminApi.history.upsert({
                  id: item.id,
                  entry_kind: 'override',
                  event_date: item.date,
                  ...fields,
                  updated_at: now,
              })
            : await AdminApi.history.update(item.id, { ...fields, updated_at: now });
        if (error) throw error;
    }
    // 그날 항목 전체를 다시 번호 매긴다(sort_order만 맞바꾸면 모두 0일 때 그대로이고 자동 항목이 빠진다).
    async function move(id, dir) {
        const all = histMergeItems(await histLoadData(timeline), SiteData.members, true);
        const item = all.find(x => String(x.id) === String(id));
        if (!item) return;
        const day = all.filter(x => x.date === item.date);
        const idx = day.findIndex(x => String(x.id) === String(id)),
            to = idx + dir;
        if (to < 0 || to >= day.length) return;
        [day[idx], day[to]] = [day[to], day[idx]];
        for (let i = 0; i < day.length; i++) {
            if (day[i].ord !== i) await saveItem(day[i], { sort_order: i });
        }
        await load();
    }
    async function toggle(id) {
        const all = histMergeItems(await histLoadData(timeline), SiteData.members, true);
        const item = all.find(x => String(x.id) === String(id));
        if (!item) return;
        await saveItem(item, { hidden: !item.hidden });
        await load();
    }

    window.StarUnivAdminHistory = { render };

    async function init() {
        if (document.body.dataset.adminPage !== 'schedule') return;
        await C().loadMembers();
        window.histAdminEdit = async id => {
            const manual = rows.find(x => String(x.id) === String(id) && x.entry_kind === 'manual');
            if (manual) return open(manual);
            const all = histMergeItems(await histLoadData(timeline), SiteData.members, true);
            const item = all.find(x => String(x.id) === String(id));
            if (item) open(item);
        };
        window.histAdminToggleHidden = id => toggle(id).catch(e => C().toast(C().errorText(e), 'error'));
        window.histAdminMove = (id, dir) => move(id, dir).catch(e => C().toast(C().errorText(e), 'error'));
        // 연혁 탭은 열 때 그린다(page-schedule.js). 로그인 확인 전에 이미 열렸으면 관리자 데이터로 다시 그린다.
        if (historyRendered) await load();
    }
    document.addEventListener('admin:ready', init);
})();
