// 일정 페이지(캘린더 · 연혁 탭). 로드 순서: core.js → api.js → calendar.js → media-lightbox.js → history.js → 이 파일

// calendar.js는 멤버 정보를 모르므로 휴방 멤버 줄은 이 훅이 채운다(참가자와 같은 사람 줄).
// 휴방자가 없어도 줄은 남겨 날마다 레이아웃이 같게 한다. 관리자는 이 줄을 눌러 그날 휴방을 고친다(data-offair-date).
window.calOffAirExtra = dateStr => {
    const soopIds = calOffAirForDate(dateStr);
    const people = soopIds.length
        ? histPeopleRowHtml(
              soopIds.map(soopId => ({ name: findMemberBySoopId(soopId)?.['이름'] || soopId, soop_id: soopId })),
              SiteData.members,
              getProfileImgUrl
          )
        : '<span class="cal-offair-none">없음</span>';
    const editable = soopIds.length ? ` data-offair-date="${escapeHTML(dateStr)}"` : '';
    return `<div class="cal-offair-section"><div class="cal-offair-label">휴방</div><div class="cal-offair-chips"${editable}>${people}</div></div>`;
};

const SCHEDULE_TABS = { calendar: ['tab-calendar', 'view-calendar'], history: ['tab-history', 'view-history'] };
let historyRendered = false;

// 멤버나 달을 고른 주소(?member=, ?month=)는 기본 탭 설정과 상관없이 달력을 연다
const scheduleViewFromUrl = params =>
    params.get('view') ||
    (params.get('member') || params.get('month') ? 'calendar' : runtimeDefaultSubtab('schedule', 'calendar'));

function renderCalMemberOptions() {
    const options = SiteData.members
        .filter(m => isActiveMember(m) && m['SOOP ID'])
        .map(m => `<option value="${escapeHTML(m['SOOP ID'])}">${escapeHTML(m['이름'])}</option>`);
    document.getElementById('calMemberSelect').innerHTML = `<option value="">전체 멤버</option>${options.join('')}`;
}

function filterCalendarMember(soopId) {
    const select = document.getElementById('calMemberSelect');
    select.value = soopId;
    calMemberFilter = select.value || ''; // 목록에 없는 아이디면 전체로 본다
    if (!calMemberFilter) select.value = '';
    calRenderCalendar();
    PageState.update(calUrlState());
}

function switchScheduleView(view) {
    const key = view === 'history' ? 'history' : 'calendar';
    activateTabView(SCHEDULE_TABS, key);
    if (key === 'history' && !historyRendered) {
        historyRendered = true;
        safeInit('연혁', renderHistory);
    }
    PageState.update(key === 'history' ? historyUrlState() : calUrlState());
}

// 이번 달은 주소에 남기지 않는다
const calUrlState = () => {
    const month = todayStr(calCurrentDate).slice(0, 7);
    return { member: calMemberFilter, month: month === todayStr().slice(0, 7) ? '' : month };
};
window.calMonthChanged = () => PageState.update(calUrlState(), true);

function restoreCalMonth(month) {
    const valid = /^20\d{2}-(0[1-9]|1[0-2])$/.test(month || '');
    calCurrentDate = valid ? new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 1) : new Date();
}

const historyUrlState = () => ({ view: 'history', type: histTypeFilter });

async function renderHistory() {
    const root = document.getElementById('history-root');
    if (!root) return;
    if (document.body.dataset.adminPage === 'schedule' && window.StarUnivAdminHistory?.render) {
        await window.StarUnivAdminHistory.render();
        return;
    }
    let data;
    try {
        data = await histLoadData();
    } catch (e) {
        console.error('연혁 조회 실패:', e);
        root.innerHTML = histLoadFailedHtml();
        historyRendered = false; // 탭을 다시 열면 다시 받는다
        return;
    }
    const items = histMergeItems(data, SiteData.members, false);
    histRegisterItems(items);
    window.histRedraw = () => {
        histRenderTypeBar(items);
        root.innerHTML = histTimelineHtml(histFilterItems(items), {
            members: SiteData.members,
            avatarUrl: getProfileImgUrl,
        });
        if (!document.getElementById('view-history').classList.contains('d-none')) PageState.update(historyUrlState());
    };
    window.histRedraw();
}

bootPage(
    () => {
        reloadOnNewDay();
        safeInit('일정 멤버 목록', renderCalMemberOptions);
        safeInit('일정표', () => {
            calSelectedDateStr = todayStr();
            return calLoadPublicData();
        });
        safeInit('URL 상태 복원', () =>
            PageState.bindRestore(params => {
                const view = scheduleViewFromUrl(params);
                if (view === 'history') {
                    histTypeFilter = HISTORY_TYPES[params.get('type')] ? params.get('type') : '';
                    window.histRedraw?.();
                } else {
                    restoreCalMonth(params.get('month'));
                    filterCalendarMember(params.get('member') || '');
                }
                switchScheduleView(view);
            })
        );
    },
    {
        prefetch: calPrefetchPublicData,
        view: params =>
            activateTabView(SCHEDULE_TABS, scheduleViewFromUrl(params) === 'history' ? 'history' : 'calendar'),
    }
);
