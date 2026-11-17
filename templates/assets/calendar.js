// 캘린더 로직. page-schedule.js와 admin-schedule.js가 같이 쓰며, 전역 이름(cal*, changeMonth, 훅 calCardExtra·calOffAirExtra)을 직접 쓰므로 바꾸면 깨진다.
let calCurrentDate = new Date();
let calSelectedDateStr = '';
// 하루짜리 일정은 startDate === endDate인 기간 일정으로 다룬다
let calEvents = [];
const calLoadState = { status: 'idle', hasData: false, pending: null };

// { "YYYY-MM-DD": [soopId…] }. 휴방은 일정이 아니라 그날의 멤버 상태라 따로 둔다.
let calOffAir = {};
const calOffAirForDate = dateStr => (calOffAir && Array.isArray(calOffAir[dateStr]) ? calOffAir[dateStr] : []);

// 일정의 시간 글자와 옅은 칩 바탕에 쓴다. [밝은 화면, 어두운 화면] 모두 칩 바탕과 4.5:1(WCAG)을 넘는다
const CAL_COLOR_PALETTE = {
    red: ['#b3261e', '#ff8f85'],
    orange: ['#8f4a00', '#ffb27a'],
    yellow: ['#735800', '#ffd479'],
    green: ['#1b6b39', '#86d9a4'],
    blue: ['#1558a6', '#7ab8ff'],
    indigo: ['#4545b0', '#b0b4ff'],
    purple: ['#7a2fb0', '#cda4ff'],
    light_gray: ['#4d586b', '#cdd6e3'],
};
const CAL_DEFAULT_EVENT_COLOR = 'blue';
const CAL_DEFAULT_LONGTERM_COLOR = 'orange';

const calGetFormatDate = (year, month, day) => todayStr(new Date(year, month - 1, day));

// 색은 팔레트 키로 저장된다(DB가 그 8가지만 받는다)
const calColorVars = (color, fallback) => {
    const [light, dark] = CAL_COLOR_PALETTE[hasOwn(CAL_COLOR_PALETTE, color) ? color : fallback];
    return `--ev-light:${light};--ev-dark:${dark}`;
};

// edge: 기간 일정이 이 칸에서 시작·끝나는지. 이어지는 쪽은 칸 밖으로 번져 옆 칸 막대와 붙는다(07-schedule.css)
const calCellEventHtml = ({ timeText, personText, descText, colorVars, edge }) => {
    const timeHtml = timeText ? `<span class="cal-event-time">${escapeHTML(timeText)}</span>` : '';
    const personHtml = personText ? `<span class="cal-event-person">${escapeHTML(personText)}</span>` : '';
    const descHtml = descText ? `<div class="cal-event-desc">${escapeHTML(descText)}</div>` : '';
    const edgeClass = edge
        ? ` cal-longterm-bar${edge.start ? '' : ' is-cont-left'}${edge.end ? '' : ' is-cont-right'}`
        : '';
    return `
            <div class="cal-cell-event${edgeClass}" style="${colorVars}">
                <div class="cal-cell-top">${timeHtml}${personHtml}</div>
                ${descHtml}
            </div>
        `;
};

let calPublicHolidays = {};
const loadPublicHolidays = async () => {
    try {
        const data = await Api.holidays();
        calPublicHolidays = data && typeof data === 'object' ? data : {};
    } catch (e) {
        console.error('공휴일 데이터를 불러오지 못했습니다:', e);
    }
};

const calSortByTime = items => {
    return items.slice().sort((a, b) => {
        const aHas = !!a.time,
            bHas = !!b.time;
        if (aHas !== bHas) return aHas ? 1 : -1;
        if (!aHas) return 0;
        return String(a.time).localeCompare(String(b.time));
    });
};

// endDate는 calLoadPublicData가 늘 채운다
const calEventCoversDate = (ev, dateStr) => dateStr >= ev.startDate && dateStr <= ev.endDate;
const calIsMultiDay = ev => ev.endDate !== ev.startDate;

const calEventsForDate = (dateStr, source) =>
    calSortByTime((source || calEvents).filter(ev => ev && calEventCoversDate(ev, dateStr)));

// 미리 받은 결과는 한 번만 쓴다(관리자가 편집 뒤 다시 부르면 다시 받는다)
let calPublicPrefetch = null;
const calPrefetchPublicData = () => {
    if (calPublicPrefetch) return;
    calPublicPrefetch = Promise.all([loadPublicHolidays(), Api.schedule()]);
    calPublicPrefetch.catch(() => {}); // 실패는 calLoadPublicData가 처리한다
};
const calLoadPublicData = () => {
    if (calLoadState.pending) return calLoadState.pending;
    const request = calPublicPrefetch || Promise.all([loadPublicHolidays(), Api.schedule()]);
    calPublicPrefetch = null;
    calLoadState.status = 'loading';
    calRenderCalendar();
    calLoadState.pending = request
        .then(([, { events, offAir }]) => {
            const nextEvents = (events || []).map(r => ({
                id: r.id,
                startDate: r.start_date,
                endDate: r.end_date || r.start_date,
                time: r.event_time || '',
                person: r.person || '',
                title: r.title || '',
                detail: r.detail || '',
                subjectType: r.subject_type || 'other',
                participants: Array.isArray(r.participants) ? r.participants : [],
                color: r.color || '',
            }));
            const nextOffAir = {};
            (offAir || []).forEach(r => {
                (nextOffAir[r.off_date] ||= []).push(r.soop_id);
            });
            calEvents = nextEvents;
            calOffAir = nextOffAir;
            calLoadState.hasData = true;
            calLoadState.status = 'ready';
        })
        .catch(e => {
            console.error('Supabase 일정 조회 실패:', e);
            calLoadState.status = 'error';
            throw e;
        })
        .finally(() => {
            calLoadState.pending = null;
            calRenderCalendar();
        });
    return calLoadState.pending;
};

// 달력과 선택한 날짜 목록을 한 멤버의 일정만으로 좁힌다(SOOP ID, 빈 값이면 전체). '오늘의 일정'은 늘 전체다.
let calMemberFilter = '';
const calFilterEvents = events =>
    calMemberFilter
        ? events.filter(ev =>
              [calMember(ev.person), ...ev.participants.map(p => p && calMember(p.name, p.soop_id))].some(
                  m => m && m['SOOP ID'] === calMemberFilter
              )
          )
        : events;

// 참가자 목록에서 같은 사람(SOOP ID, 없으면 이름)은 한 번만 센다.
const calParticipants = item => {
    const seen = new Set();
    return item.participants.filter(p => {
        if (!p || typeof p !== 'object') return false;
        const key = String(p.soop_id || p.name || '')
            .trim()
            .toLowerCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};
const calMembers = () => (typeof SiteData !== 'undefined' && Array.isArray(SiteData.members) ? SiteData.members : []);
const calMember = (name, soopId) => {
    const members = calMembers();
    const value = String(name || '').trim();
    return (
        (soopId && members.find(m => m['SOOP ID'] === soopId)) ||
        members.find(m => m['이름'] === value || m['SOOP ID'] === value) ||
        (value.length === 2 ? members.find(m => String(m['이름'] || '').slice(-2) === value) : null)
    );
};
const calName = (name, soopId) => {
    const member = calMember(name, soopId);
    return member ? String(member['이름'] || name).slice(-2) : String(name || '').trim();
};
// 주체 옆 인원: 개인은 본인을 뺀 '외 N인', 단체·대회는 참가자 전원 'N인'.
const calSubjectLabel = item => {
    const participants = calParticipants(item);
    const subject = calName(item.person);
    if (!participants.length) return subject;
    if (item.subjectType === 'person') {
        const owner = calMember(item.person);
        const ownerIndex = participants.findIndex(p =>
            owner && p.soop_id ? p.soop_id === owner['SOOP ID'] : calName(p.name || p.soop_id, p.soop_id) === subject
        );
        const extras = participants.length - (ownerIndex < 0 ? 0 : 1);
        return extras ? `${subject} 외 ${extras}인` : subject;
    }
    return `${subject} · ${participants.length}인`;
};
const calEventTitle = item => item.title || item.person;
const calDisplayTime = item => {
    const time = String(item.time || '').trim();
    return time === '시간미정' ? '미정' : time;
};

// 달력 칸은 좁아 주체 이름만 적는다. 인원은 날짜를 눌러 나오는 카드에 있다
const calGetEventHTML = item =>
    calCellEventHtml({
        timeText: calDisplayTime(item),
        personText: calName(item.person),
        descText: calEventTitle(item),
        colorVars: calColorVars(item.color, CAL_DEFAULT_EVENT_COLOR),
    });

const calGetLongTermBarHTML = (ev, dateStr, isWeekStart, isWeekEnd) =>
    calCellEventHtml({
        timeText: calDisplayTime(ev),
        personText: calName(ev.person),
        descText: calEventTitle(ev),
        colorVars: calColorVars(ev.color, CAL_DEFAULT_LONGTERM_COLOR),
        edge: { start: dateStr === ev.startDate || isWeekStart, end: dateStr === ev.endDate || isWeekEnd },
    });

const CAL_DOTS_PER_ROW = 4; // style/07-schedule.css와 맞춘다

const calDayCellHtml = (dateStr, dayNum, dayOfWeek, today, monthEvents) => {
    const classes = ['cal-day-cell'];
    if (dateStr === today) classes.push('today');
    if (dateStr === calSelectedDateStr) classes.push('active');
    if (calPublicHolidays[dateStr]) classes.push('holiday');
    const isWeekStart = dayOfWeek === 0,
        isWeekEnd = dayOfWeek === 6;

    const todayAttr = dateStr === today ? ` aria-current="date" aria-label="오늘, ${dateStr}"` : '';
    let html = `<span class="cal-day-number"${todayAttr}>${dayNum}</span>`;
    // 칸마다 순서가 같아야 기간 막대가 옆 칸과 이어진다
    const dayEvents = calEventsForDate(dateStr, monthEvents);
    const items = [
        ...dayEvents.filter(calIsMultiDay).map(ev => calGetLongTermBarHTML(ev, dateStr, isWeekStart, isWeekEnd)),
        ...dayEvents.filter(ev => !calIsMultiDay(ev)).map(calGetEventHTML),
    ];
    // 좁은 화면 점 달력의 줄바꿈 칸(PC에서는 숨김)
    items.forEach((item, i) => {
        if (i === CAL_DOTS_PER_ROW) html += '<span class="cal-cell-break" aria-hidden="true"></span>';
        html += item;
    });

    return `<div class="${classes.join(' ')}" data-date="${dateStr}">${html}</div>`;
};

let calGridClickBound = false;
const calBindGridClick = daysGrid => {
    if (calGridClickBound) return;
    calGridClickBound = true;
    daysGrid.addEventListener('click', e => {
        const cell = e.target.closest('.cal-day-cell[data-date]');
        if (cell && daysGrid.contains(cell)) calSelectDate(cell.dataset.date);
    });
};

const calRenderCalendar = () => {
    const year = calCurrentDate.getFullYear();
    const month = calCurrentDate.getMonth();
    const titleEl = document.getElementById('monthTitle');
    const daysGrid = document.getElementById('daysGrid');
    if (!titleEl || !daysGrid) return;
    const failed = calLoadState.status === 'error';
    daysGrid.dataset.loadState = calLoadState.status;
    titleEl.textContent = `${year}년 ${month + 1}월`;
    const now = new Date();
    const todayBtn = document.getElementById('calTodayBtn');
    if (todayBtn) todayBtn.hidden = year === now.getFullYear() && month === now.getMonth();

    if (!calLoadState.hasData) {
        daysGrid.setAttribute('aria-busy', String(!failed));
        daysGrid.innerHTML = `<div class="cal-days-loading">${failed ? '일정을 확인할 수 없습니다' : '달력을 불러오는 중'}</div>`;
        calRenderTodaySchedules();
        calRenderSelectedDateSchedules();
        return;
    }

    const firstDayIndex = new Date(year, month, 1).getDay();
    const lastDay = new Date(year, month + 1, 0).getDate();
    const prevLastDay = new Date(year, month, 0).getDate();
    const today = todayStr();

    const monthStart = calGetFormatDate(year, month + 1, 1);
    const monthEnd = calGetFormatDate(year, month + 1, lastDay);
    const monthEvents = calFilterEvents(
        calEvents.filter(ev => ev && ev.startDate <= monthEnd && ev.endDate >= monthStart)
    );

    const cells = [];
    for (let i = firstDayIndex; i > 0; i--) {
        cells.push(
            `<div class="cal-day-cell other-month"><span class="cal-day-number">${prevLastDay - i + 1}</span></div>`
        );
    }
    for (let i = 1; i <= lastDay; i++) {
        const dayOfWeek = (firstDayIndex + i - 1) % 7;
        cells.push(calDayCellHtml(calGetFormatDate(year, month + 1, i), i, dayOfWeek, today, monthEvents));
    }
    const totalCellsCount = firstDayIndex + lastDay;
    const nextDaysCount = totalCellsCount % 7 === 0 ? 0 : 7 - (totalCellsCount % 7);
    for (let i = 1; i <= nextDaysCount; i++) {
        cells.push(`<div class="cal-day-cell other-month"><span class="cal-day-number">${i}</span></div>`);
    }
    daysGrid.innerHTML = cells.join('');
    daysGrid.setAttribute('aria-busy', 'false');
    calBindGridClick(daysGrid);
    calRenderTodaySchedules();
    calRenderSelectedDateSchedules();
};

// data-click이 이름으로 부르므로 전역 function이어야 한다
function changeMonth(direction) {
    // 31일에 setMonth(+1)하면 한 달을 건너뛴다
    calCurrentDate.setDate(1);
    calCurrentDate.setMonth(calCurrentDate.getMonth() + direction);
    calRenderCalendar();
    window.calMonthChanged?.();
}

function goCalendarToday() {
    calCurrentDate = new Date();
    calSelectedDateStr = todayStr();
    calRenderCalendar();
    window.calMonthChanged?.();
}

const calSelectDate = dateStr => {
    calSelectedDateStr = dateStr;
    document.querySelectorAll('.cal-day-cell.active').forEach(el => el.classList.remove('active'));
    document.querySelectorAll(`.cal-day-cell[data-date="${dateStr}"]`).forEach(el => el.classList.add('active'));
    calRenderSelectedDateSchedules();
};

// 참가자는 휴방과 같은 사람 줄(history.js histPeopleRowHtml)로 그린다. 주체 혼자인 일정은 이름이 겹쳐 뺀다.
const calEventCardHtml = (item, dateStr, type) => {
    const people = calParticipants(item).map(p => ({
        name: calMember(p.name, p.soop_id)?.['이름'] || String(p.name || p.soop_id || '').trim(),
    }));
    const solo = people.length === 1 && calName(people[0].name) === calName(item.person);
    const badges = solo
        ? ''
        : histPeopleRowHtml(people, calMembers(), typeof getProfileImgUrl === 'function' ? getProfileImgUrl : null);
    const subject = calSubjectLabel(item);
    return `
            <div class="cal-day-event" data-event-id="${escapeHTML(item.id)}">
                <div class="cal-card-main">
                    <span class="cal-card-time" style="${calColorVars(item.color, calIsMultiDay(item) ? CAL_DEFAULT_LONGTERM_COLOR : CAL_DEFAULT_EVENT_COLOR)}">${escapeHTML(calDisplayTime(item) || '하루')}</span>
                    <span class="cal-card-text">
                        ${subject ? `<span class="cal-card-sub">${escapeHTML(subject)}</span>` : ''}
                        <span class="cal-card-desc">${escapeHTML(calEventTitle(item))}</span>
                        ${item.detail ? `<span class="cal-card-sub">${escapeHTML(item.detail)}</span>` : ''}
                    </span>
                    ${typeof window.calCardExtra === 'function' ? window.calCardExtra(item, dateStr, type) : ''}
                </div>
                ${badges}
            </div>
        `;
};

// 멤버 정보를 아는 페이지만 훅을 정의한다. type('today'·'selected')으로 관리자가 '휴방 관리' 버튼 붙일 칸을 고른다.
const calOffAirExtraHtml = (dateStr, type) =>
    typeof window.calOffAirExtra === 'function' ? window.calOffAirExtra(dateStr, type) : '';

const calRenderScheduleList = (containerId, dateStr, type, emptyText) => {
    const container = document.getElementById(containerId);
    if (!container) return;
    if (!calLoadState.hasData) {
        const failed = calLoadState.status === 'error';
        container.setAttribute('aria-busy', String(!failed));
        container.innerHTML = `<div class="cal-no-schedule">${failed ? '일정을 확인할 수 없습니다' : '일정을 불러오는 중'}</div>`;
        return;
    }
    const events = calEventsForDate(dateStr);
    const items = type === 'selected' ? calFilterEvents(events) : events;
    container.setAttribute('aria-busy', 'false');
    const eventsHtml = items.length
        ? items.map(item => calEventCardHtml(item, dateStr, type)).join('')
        : `<div class="cal-no-schedule">${emptyText}</div>`;
    container.innerHTML = eventsHtml + calOffAirExtraHtml(dateStr, type);
};

const calSetDayLabel = (id, dateStr) => {
    const el = document.getElementById(id);
    if (el) el.textContent = dayLabel(dateStr);
};

const calRenderTodaySchedules = () => {
    calSetDayLabel('todayDateLabel', todayStr());
    calRenderScheduleList('todayList', todayStr(), 'today', '오늘 등록된 일정이 없습니다');
};

// 날짜를 고르기 전에는 칸을 숨긴다
const calRenderSelectedDateSchedules = () => {
    const card = document.getElementById('selectedCard');
    if (!card) return;
    card.hidden = !calSelectedDateStr;
    // 오늘을 고르면 같은 내용이 두 번 나오지 않게 오늘 칸을 접는다
    const todayCard = document.querySelector('.cal-today');
    if (todayCard) todayCard.hidden = calSelectedDateStr === todayStr();
    if (!calSelectedDateStr) return;
    calSetDayLabel('selectedDateLabel', calSelectedDateStr);
    calRenderScheduleList(
        'selectedDateList',
        calSelectedDateStr,
        'selected',
        calMemberFilter ? '이 멤버의 일정이 없습니다' : '등록된 일정이 없습니다'
    );
};
