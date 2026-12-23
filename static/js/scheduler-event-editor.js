(function () {
  'use strict';
  const panel = document.getElementById('eventEditor');
  const form = document.getElementById('eventEditorForm');
  const day = document.getElementById('agendaDate');
  if (!panel || !form || !day) return;
  const status = document.getElementById('eventEditorStatus');
  const preview = document.getElementById('eventEditorPreview');
  const previewTitle = document.getElementById('eventEditorPreviewTitle');
  const currentTime = document.getElementById('eventEditorCurrentTime');
  const proposedTime = document.getElementById('eventEditorProposedTime');
  const previewNote = document.getElementById('eventEditorPreviewNote');
  const review = document.getElementById('eventEditorReview');
  const save = document.getElementById('eventEditorSave');
  const refresh = document.getElementById('eventEditorRefresh');
  const windowFilter = document.getElementById('eventEditorWindow');
  const windowLabel = document.getElementById('eventEditorWindowLabel');
  const showAll = document.getElementById('eventEditorShowAll');
  const browseControls = ['BrowseHelp', 'Account', 'Calendar'].map(name => document.getElementById('eventEditor' + name));
  const source = document.getElementById('eventEditorSource');
  const searchWarning = document.getElementById('eventEditorSearchWarning');
  const restore = document.getElementById('eventEditorRestore');
  const adjustment = document.getElementById('eventEditorAdjustment');
  const adjustmentNote = document.getElementById('eventEditorNote');
  const seriesHandoff = document.getElementById('eventSeriesHandoff');
  const seriesHandoffLink = document.getElementById('eventSeriesHandoffLink');
  const repeatLoad = document.getElementById('eventRepeatLoad');
  const repeatFields = document.getElementById('eventRepeatFields');
  const repeatCurrent = document.getElementById('eventRepeatCurrent');
  const repeatInterval = document.getElementById('eventRepeatInterval');
  const repeatFrequency = document.getElementById('eventRepeatFrequency');
  const repeatWeekdays = document.getElementById('eventRepeatWeekdays');
  const weekdayInputs = Array.from(repeatWeekdays.querySelectorAll('input[type=checkbox]'));
  const repeatHelp = document.getElementById('eventRepeatHelp');
  const repeatEndMode = document.getElementById('eventRepeatEndMode');
  const repeatEndDate = document.getElementById('eventRepeatEndDate');
  const repeatEndDateLabel = document.getElementById('eventRepeatEndDateLabel');
  const repeatEndCount = document.getElementById('eventRepeatEndCount');
  const repeatEndCountLabel = document.getElementById('eventRepeatEndCountLabel');
  const repeatReview = document.getElementById('eventRepeatReview');
  const repeatSave = document.getElementById('eventRepeatSave');
  const repeatPreview = document.getElementById('eventRepeatPreview');
  const seriesTimeFields = document.getElementById('eventSeriesTimeFields');
  const seriesTimeUnavailable = document.getElementById('eventSeriesTimeUnavailable');
  const seriesTimeZone = document.getElementById('eventSeriesTimeZone');
  const seriesDateLabel = document.getElementById('eventSeriesDateLabel');
  const seriesDate = document.getElementById('eventSeriesDate');
  const seriesStart = document.getElementById('eventSeriesStart');
  const seriesDuration = document.getElementById('eventSeriesDuration');
  const seriesTimeReview = document.getElementById('eventSeriesTimeReview');
  const seriesTimeSave = document.getElementById('eventSeriesTimeSave');
  const seriesTimePreview = document.getElementById('eventSeriesTimePreview');
  const seriesDayFields = document.getElementById('eventSeriesDayFields');
  const seriesAllDayDateLabel = document.getElementById('eventSeriesAllDayDateLabel');
  const seriesAllDayDate = document.getElementById('eventSeriesAllDayDate');
  const seriesAllDayDateHelp = document.getElementById('eventSeriesAllDayDateHelp');
  const seriesDays = document.getElementById('eventSeriesDays');
  const seriesDaysReview = document.getElementById('eventSeriesDaysReview');
  const seriesDaysSave = document.getElementById('eventSeriesDaysSave');
  const seriesDaysPreview = document.getElementById('eventSeriesDaysPreview');
  const timedFields = document.getElementById('eventEditorTimedFields');
  const allDayFields = document.getElementById('eventEditorAllDayFields');
  const moveEarlier = document.getElementById('eventMoveEarlier');
  const moveLater = document.getElementById('eventMoveLater');
  const weekdayMove = document.getElementById('eventMoveWeekday');
  const earlier = document.getElementById('eventEarlier');
  const later = document.getElementById('eventLater');
  const lengthSelect = document.getElementById('eventLength');
  const nextOpening = document.getElementById('eventNextOpening');
  const shorter = document.getElementById('eventShorter');
  const longer = document.getElementById('eventLonger');
  const fields = form.elements;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let accounts = [], events = [], generation = 0, reviewed = null, busy = false;
  let saving = false, retryList = null;
  let seriesGeneration = 0, series = null, repeatDraft = null;
  let seriesTimeDraft = null, seriesDaysDraft = null;
  const refreshTargets = new Set();
  let lastLoadedDate = null;
  let busyWindow = null, busySearch = null, partialSearch = false;
  let previousTimedStart = '', previousFirstDay = '';

  function placeholder(select, message) {
    select.replaceChildren(new Option(message, ''));
    select.disabled = true;
  }
  function resetReview() {
    reviewed = null;
    save.hidden = true;
    preview.hidden = true;
  }
  function resetSeries() {
    seriesGeneration++;
    series = repeatDraft = null;
    seriesTimeDraft = null;
    seriesDaysDraft = null;
    repeatLoad.hidden = true;
    repeatFields.hidden = true;
    repeatSave.hidden = true;
    repeatPreview.hidden = true;
    seriesTimeFields.hidden = true;
    seriesDateLabel.hidden = true;
    seriesDate.value = '';
    seriesTimeUnavailable.hidden = true;
    seriesTimeSave.hidden = seriesTimePreview.hidden = true;
    seriesDayFields.hidden = true;
    seriesDaysSave.hidden = seriesDaysPreview.hidden = true;
  }
  function account() { return accounts[Number(fields.account.value)]; }
  function activeCalendar() {
    const item = hasSelection(fields.account) && account();
    const calendar = fields.calendar.value;
    return item && calendar ? { provider: item.provider, account: item.id, calendar } : null;
  }
  function selected() { return hasSelection(fields.event) ? events[Number(fields.event.value)] : null; }
  function calendarKey({ provider, account, calendar }) { return JSON.stringify([provider, account, calendar]); }
  function requiresRefresh() {
    const identity = busyWindow ? selected() : activeCalendar();
    return !!identity && refreshTargets.has(calendarKey(identity));
  }
  function providerName(provider) { return provider === 'google' ? 'Google Calendar' : 'Outlook'; }
  function sourceLabel(row) { return [row.calendar_name, row.account_name, providerName(row.provider)].join(' · '); }
  function warnSearch(message) {
    searchWarning.textContent = message;
    searchWarning.hidden = !message;
  }
  function hasSelection(select) { return select.value !== ''; }
  function trustedEventLink(value, provider) {
    if (typeof value !== 'string') return null;
    try {
      const url = new URL(value);
      if (url.href !== value || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return null;
      if (provider === 'google' && ['www.google.com', 'calendar.google.com'].includes(url.hostname) &&
          /^\/calendar\/(?:u\/[0-9]+\/)?event$/.test(url.pathname) && /^\?eid=[A-Za-z0-9_-]+(?:%3D){0,2}$/.test(url.search)) {
        return url;
      }
      if (provider === 'outlook' && ['outlook.office365.com', 'outlook.live.com'].includes(url.hostname) &&
          /^\/calendar\/item\/(?:[A-Za-z0-9_-]|%2F|%2B)+(?:%3D){0,2}$/.test(url.pathname) && !url.search) {
        return url;
      }
    } catch (_) { return null; }
    return null;
  }
  function updateSeriesHandoff() {
    const item = !busy && !requiresRefresh() && selected();
    const url = item && item.series_id && trustedEventLink(item.event_url, selection().provider);
    seriesHandoff.hidden = !url;
    if (url) {
      seriesHandoffLink.href = url.href;
      seriesHandoffLink.textContent = 'Open in ' + providerName(selection().provider);
    } else {
      seriesHandoffLink.removeAttribute('href');
    }
  }
  function canReview() {
    const item = hasSelection(fields.event) && selected();
    if (!item || requiresRefresh() || item.event_type && !['default', 'singleInstance', 'occurrence', 'exception'].includes(item.event_type)) return false;
    return item.all_day ? !!allDayRange(item) : !!eventDate(item.start) && !!eventDate(item.end);
  }
  function setBusy(loading) {
    const value = saving || loading;
    busy = value;
    const editable = canReview();
    review.disabled = restore.disabled = value || !editable;
    save.disabled = value;
    fields.account.disabled = value || !!busyWindow || !accounts.length;
    fields.calendar.disabled = value || !!busyWindow || fields.calendar.options.length <= 1;
    fields.event.disabled = value || fields.event.options.length <= 1;
    fields.eventSearch.disabled = value || !events.length;
    refresh.textContent = retryList === 'accounts' ? 'Retry accounts' :
      retryList === 'calendars' ? 'Retry calendars' : 'Refresh events';
    refresh.disabled = value || (!retryList && !busyWindow && (!hasSelection(fields.account) || !fields.calendar.value));
    showAll.disabled = saving;
    const isAllDay = editable && !!selected().all_day;
    lengthSelect.disabled = fields.start.disabled = fields.end.disabled = value || !editable || isAllDay;
    fields.firstDay.disabled = fields.lastDay.disabled = value || !isAllDay;
    nextOpening.hidden = moveEarlier.hidden = moveLater.hidden = !editable || isAllDay;
    nextOpening.disabled = moveEarlier.disabled = moveLater.disabled = value || !editable || isAllDay;
    weekdayMove.disabled = earlier.disabled = later.disabled = shorter.disabled = longer.disabled = value || !editable;
    shorter.textContent = isAllDay ? '1 day shorter' : '15 minutes shorter';
    longer.textContent = isAllDay ? '1 day longer' : '15 minutes longer';
    const lockSeries = value || requiresRefresh();
    repeatLoad.disabled = repeatReview.disabled = repeatSave.disabled = repeatInterval.disabled = repeatFrequency.disabled = lockSeries;
    repeatEndMode.disabled = lockSeries;
    repeatEndDate.disabled = lockSeries || repeatEndMode.value !== 'on';
    repeatEndCount.disabled = lockSeries || repeatEndMode.value !== 'count';
    seriesDate.disabled = lockSeries || seriesDateLabel.hidden;
    seriesStart.disabled = seriesDuration.disabled = seriesTimeReview.disabled = seriesTimeSave.disabled = lockSeries;
    seriesDays.disabled = seriesDaysReview.disabled = seriesDaysSave.disabled = lockSeries;
    seriesAllDayDate.disabled = lockSeries || seriesAllDayDateLabel.hidden;
    weekdayInputs.forEach(input => { input.disabled = lockSeries; });
    updateSeriesHandoff();
  }
  async function read(path, options) {
    const response = await fetch('/api/calendar/editor/' + path, options);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message || 'The calendar could not finish that request.');
    return body;
  }
  function appendOptions(select, prompt, rows, label) {
    select.replaceChildren(new Option(prompt, ''));
    rows.forEach((row, i) => select.add(new Option(label(row), String(i))));
    select.disabled = !rows.length;
  }
  function renderEvents() {
    const query = fields.eventSearch.value.trim().toLocaleLowerCase();
    fields.event.replaceChildren(new Option('Choose an event', ''));
    let count = 0;
    events.forEach((row, index) => {
      const start = eventDate(row.start), end = eventDate(row.end);
      const range = row.all_day && allDayRange(row);
      if (busyWindow && !row.all_day && !(start && end && start < end && start < busyWindow.end && end > busyWindow.start)) return;
      const when = range ? 'All day, ' + range.first + (range.last === range.first ? '' : ' through ' + range.last) :
        start ? start.toLocaleString() + (end ? ' to ' + end.toLocaleString() : '') : 'Unsupported time';
      const label = [row.title, when, busyWindow && sourceLabel(row)].filter(Boolean).join(' · ');
      if (!label.toLocaleLowerCase().includes(query)) return;
      fields.event.add(new Option(label, String(index)));
      count++;
    });
    status.textContent = query && !count ? 'No events match your search.' :
      busyWindow && !count ? partialSearch ? 'No matches in the calendars that responded.' :
        'No matching events were found. Try browsing by calendar.' :
      !events.length ? 'No events in these seven days.' :
      busyWindow || query ? count + (count === 1 ? ' event matches.' : ' events match.') : '';
  }
  function setBusyWindow(detail) {
    busyWindow = null;
    const { day: date, startMinute, endMinute, label, searchWindow } = detail || {};
    if (date === day.value && Number.isInteger(startMinute) && Number.isInteger(endMinute) &&
        startMinute >= 0 && startMinute < endMinute && endMinute <= 1440) {
      const boundary = minute => {
        const datePart = minute === 1440 ? shiftDate(date, 1) : date;
        const hour = String(Math.floor(minute / 60) % 24).padStart(2, '0');
        return new Date(offsetTime(datePart + 'T' + hour + ':' + String(minute % 60).padStart(2, '0')));
      };
      try {
        const start = searchWindow ? eventDate({ dateTime: searchWindow.start }) : boundary(startMinute);
        const end = searchWindow ? eventDate({ dateTime: searchWindow.end }) : boundary(endMinute);
        if (!start || !end || +end <= +start || end - start > 26 * 3600000) throw new Error('Invalid busy window.');
        const firstDate = searchWindow ? localValue(start).slice(0, 10) : date;
        const lastDate = searchWindow ? localValue(new Date(+end - 1)).slice(0, 10) : date;
        const queryDate = shiftDate(firstDate, -1);
        const queryDays = 3 + Math.round((Date.parse(lastDate) - Date.parse(firstDate)) / 86400000);
        busyWindow = { date, start, end, queryDate, queryDays };
        const when = searchWindow ? reviewTime(start) + ' to ' + reviewTime(end) + ' (' + zone + ')' : label;
        windowLabel.textContent = 'Timed events overlapping ' + when + ' and nearby all-day events from writable Google and Outlook calendars.';
      } catch (_) {
        // Keep the full list if the agenda's wall time is ambiguous.
      }
    }
    windowFilter.hidden = !busyWindow;
    browseControls.forEach(control => { control.hidden = !!busyWindow; });
    fields.eventSearch.placeholder = busyWindow ? 'Search by name, time, or calendar' : 'Search by name or time';
    if (!busyWindow) warnSearch('');
  }
  function localValue(date) {
    const pad = n => String(n).padStart(2, '0');
    const base = date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
    return base + (date.getSeconds() || date.getMilliseconds() ? ':' + pad(date.getSeconds()) : '') +
      (date.getMilliseconds() ? '.' + String(date.getMilliseconds()).padStart(3, '0') : '');
  }
  function eventDate(boundary) {
    let raw = boundary && boundary.dateTime;
    if (!raw) return null;
    if (!/(Z|[+-]\d\d:\d\d)$/i.test(raw)) return null;
    const fraction = raw.match(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/i);
    if (fraction && /[1-9]/.test(fraction[1].slice(3))) return null;
    const date = new Date(raw);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  function shiftDate(value, days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) throw new Error('Choose valid event dates.');
    const date = new Date(value + 'T00:00:00Z');
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error('Choose valid event dates.');
    date.setUTCDate(date.getUTCDate() + days);
    const shifted = date.toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(shifted)) throw new Error('Choose valid event dates.');
    return shifted;
  }
  function allDayRange(item) {
    const first = item.start_date || (item.start && item.start.date);
    const exclusive = item.end_date || (item.end && item.end.date);
    try {
      if (!first || !exclusive || first >= exclusive) return null;
      return { first: shiftDate(first, 0), last: shiftDate(exclusive, -1) };
    } catch (_) { return null; }
  }
  function offsetTime(value) {
    const parsed = new Date(value);
    const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?$/.exec(value || '');
    const seconds = parts ? Number(parts[2] || 0) : 0;
    const millis = parts ? Number((parts[3] || '').padEnd(3, '0')) : 0;
    const normalized = parts && parts[1] + (seconds || millis ? ':' + String(seconds).padStart(2, '0') : '') +
      (millis ? '.' + String(millis).padStart(3, '0') : '');
    if (!parts || Number.isNaN(parsed.getTime()) || localValue(parsed) !== normalized) {
      throw new Error('That local time does not exist. Choose another time.');
    }
    // A repeated wall time has two valid offsets. Do not guess which one.
    const nearby = [new Date(parsed.getTime() - 86400000), new Date(parsed.getTime() + 86400000)];
    for (const date of nearby) {
      const candidate = new Date(parsed.getTime() + (date.getTimezoneOffset() - parsed.getTimezoneOffset()) * 60000);
      if (candidate.getTime() !== parsed.getTime() && localValue(candidate) === localValue(parsed)) {
        throw new Error('That time occurs twice when clocks change. Choose an unambiguous time.');
      }
    }
    const offset = -parsed.getTimezoneOffset();
    const sign = offset < 0 ? '-' : '+';
    const absolute = Math.abs(offset);
    const local = localValue(parsed);
    return local + (local.length === 16 ? ':00' : '') + sign + String(Math.floor(absolute / 60)).padStart(2, '0') + ':' + String(absolute % 60).padStart(2, '0');
  }
  function reviewTime(value) {
    const date = new Date(value);
    if (!date.getSeconds() && !date.getMilliseconds()) return date.toLocaleString();
    const options = { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' };
    if (date.getMilliseconds()) options.fractionalSecondDigits = 3;
    return date.toLocaleString(undefined, options);
  }
  function reviewDates(first, last) {
    return 'All day, ' + first + (last === first ? '' : ' through ' + last);
  }
  function clearEventFields() {
    fields.start.value = fields.end.value = '';
    fields.firstDay.value = fields.lastDay.value = '';
    previousTimedStart = previousFirstDay = '';
    adjustment.hidden = timedFields.hidden = allDayFields.hidden = source.hidden = true;
  }
  async function loadAccounts() {
    retryList = null;
    const request = ++generation;
    resetReview();
    resetSeries();
    accounts = [];
    events = [];
    fields.eventSearch.value = '';
    placeholder(fields.account, 'Loading accounts…');
    placeholder(fields.calendar, 'Choose an account');
    placeholder(fields.event, 'Choose a calendar');
    clearEventFields();
    setBusy(true);
    status.textContent = 'Loading connected accounts…';
    try {
      const data = await read('accounts', { cache: 'no-store' });
      if (request !== generation) return;
      accounts = data.accounts || [];
      appendOptions(fields.account, 'Choose an account', accounts, row => row.name + ' · ' + (row.provider === 'google' ? 'Google' : 'Outlook'));
      status.textContent = accounts.length ? '' : 'Connect a calendar in Settings to edit its events.';
      if (accounts.length === 1) {
        fields.account.value = '0';
        await loadCalendars();
      }
    } catch (error) {
      if (request === generation) {
        retryList = 'accounts';
        placeholder(fields.account, 'Accounts unavailable');
        status.textContent = error.message;
      }
    }
    finally { if (request === generation) setBusy(false); }
  }
  async function loadCalendars() {
    retryList = null;
    const request = ++generation;
    resetReview();
    resetSeries();
    events = [];
    fields.eventSearch.value = '';
    placeholder(fields.calendar, 'Loading calendars…');
    placeholder(fields.event, 'Choose a calendar');
    clearEventFields();
    setBusy(true);
    if (!hasSelection(fields.account)) {
      placeholder(fields.calendar, 'Choose an account');
      status.textContent = '';
      setBusy(false);
      return;
    }
    const item = account();
    status.textContent = 'Loading calendars…';
    try {
      const data = await calendarList(item);
      if (request !== generation) return;
      fields.calendar.replaceChildren(new Option('Choose a calendar', ''));
      (data.calendars || []).forEach(row => fields.calendar.add(new Option(row.name, row.id)));
      status.textContent = data.calendars.length ? '' : 'No writable calendars were found.';
      if (Array.isArray(data.calendars) && data.calendars.length === 1) {
        fields.calendar.value = data.calendars[0].id;
        await loadEvents();
      }
    } catch (error) {
      if (request === generation) {
        retryList = 'calendars';
        placeholder(fields.calendar, 'Calendars unavailable');
        status.textContent = error.message;
      }
    }
    finally { if (request === generation) setBusy(false); }
  }
  async function eventRequest(query, signal) {
    const { events } = await read('events', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(query), cache: 'no-store', signal });
    if (!Array.isArray(events)) throw new Error('The calendar did not return an event list.');
    return events;
  }
  function calendarList(item, signal) {
    return read('calendars?' + new URLSearchParams({ account: item.id, provider: item.provider }),
      { cache: 'no-store', signal });
  }
  function cancelBusySearch() {
    if (!busySearch) return;
    generation++;
    busySearch.controller.abort();
    busySearch = null;
    setBusy(false);
  }
  async function loadBusyEvents(savedCalendar) {
    retryList = null;
    const request = ++generation, date = day.value;
    // Include the days on both sides of the whole local interval for provider
    // all-day dates, including when the account and browser dates differ.
    const { queryDate, queryDays } = busyWindow;
    const controller = new AbortController(), { signal } = controller;
    busySearch = { date, controller };
    const deadline = setTimeout(() => controller.abort(), 30000);
    resetReview();
    resetSeries();
    events = [];
    fields.eventSearch.value = '';
    lastLoadedDate = null;
    placeholder(fields.event, 'Searching calendars…');
    clearEventFields();
    setBusy(true);
    warnSearch('');
    status.textContent = 'Searching connected calendars…';
    let incomplete = false, accountIndex = 0, remainingReads = 60;
    const checked = new Set();
    function canReadCalendar() {
      if (!signal.aborted && remainingReads > 0) {
        remainingReads--;
        return true;
      }
      incomplete = true;
      return false;
    }
    try {
      const { accounts: connected } = await read('accounts', { cache: 'no-store', signal });
      const results = connected.map(() => []);
      async function scanAccount() {
        while (accountIndex < connected.length && canReadCalendar()) {
          const index = accountIndex++;
          const item = connected[index];
          try {
            const { calendars } = await calendarList(item, signal);
            for (const calendar of calendars) {
              if (!canReadCalendar()) break;
              const identity = { account: item.id, provider: item.provider, calendar: calendar.id };
              try {
                const rows = await eventRequest({ ...identity, date: queryDate, days: queryDays, tz: zone }, signal);
                for (const event of rows) {
                  results[index].push({ ...event, ...identity, account_name: item.name, calendar_name: calendar.name });
                }
                checked.add(calendarKey(identity));
              } catch (_) { incomplete = true; }
            }
          } catch (_) { incomplete = true; }
        }
      }
      // Keep the provider reads sequential within an account (including token
      // refresh) and limit the number of accounts queried at the same time.
      await Promise.all([scanAccount(), scanAccount()]);
      if (request !== generation) return false;
      if (date !== day.value) return await loadEvents(savedCalendar);
      events = results.flat();
      lastLoadedDate = date;
      const unresolved = events.some(item => {
        if (item.all_day) return false;
        const start = eventDate(item.start), end = eventDate(item.end);
        return !start || !end || start >= end;
      });
      partialSearch = incomplete || signal.aborted;
      warnSearch([
        partialSearch && (checked.size ? 'Some calendars could not be searched. Results may be incomplete.' : 'Calendar search could not finish. Refresh events to retry.'),
        unresolved && 'Some event times could not be matched. Browse by calendar to see those events.'
      ].filter(Boolean).join(' '));
      checked.forEach(key => refreshTargets.delete(key));
      renderEvents();
      if (!partialSearch && !checked.size) status.textContent = 'No writable calendars are available. Check your connections in Settings.';
      if (partialSearch && !checked.size) status.textContent = 'No calendars could be searched.';
      return savedCalendar ? checked.has(calendarKey(savedCalendar)) : !partialSearch;
    } catch (_) {
      if (request === generation) status.textContent = 'Calendar search could not finish. Refresh events to retry.';
      return false;
    } finally {
      clearTimeout(deadline);
      if (request === generation) {
        busySearch = null;
        setBusy(false);
      }
    }
  }
  async function loadEvents(savedCalendar) {
    retryList = null;
    if (busyWindow && busyWindow.date === day.value) return loadBusyEvents(savedCalendar);
    if (busyWindow) {
      setBusyWindow(null);
      cancelBusySearch();
      await loadAccounts();
      const identity = activeCalendar();
      return lastLoadedDate === day.value && (!savedCalendar || !!identity && calendarKey(identity) === calendarKey(savedCalendar));
    }
    const request = ++generation;
    resetReview();
    resetSeries();
    events = [];
    fields.eventSearch.value = '';
    lastLoadedDate = null;
    placeholder(fields.event, 'Loading events…');
    clearEventFields();
    setBusy(true);
    const identity = activeCalendar();
    if (!identity || !day.value || !zone) { setBusy(false); return false; }
    status.textContent = 'Loading events…';
    const query = { ...identity, date: day.value, days: 7, tz: zone };
    try {
      const rows = await eventRequest(query);
      if (request !== generation) return;
      if (query.date !== day.value) {
        if (panel.open) return await loadEvents(savedCalendar);
        return false;
      }
      events = rows;
      lastLoadedDate = query.date;
      refreshTargets.delete(calendarKey(query));
      renderEvents();
      return !savedCalendar || calendarKey(query) === calendarKey(savedCalendar);
    } catch (error) {
      if (request === generation) {
        if (query.date !== day.value && panel.open) return await loadEvents(savedCalendar);
        placeholder(fields.event, 'Events unavailable');
        status.textContent = error.message;
      }
      return false;
    } finally { if (request === generation) setBusy(false); }
  }
  function chooseEvent() {
    resetReview();
    resetSeries();
    clearEventFields();
    const item = selected();
    if (item && busyWindow) {
      source.textContent = sourceLabel(item);
      source.hidden = false;
    }
    if (requiresRefresh()) {
      status.textContent = 'Refresh events before trying again.';
      setBusy(false);
      return;
    }
    if (!canReview()) {
      status.textContent = hasSelection(fields.event) ? 'This event must be edited in its calendar.' : '';
      setBusy(false);
      return;
    }
    fillEventFields(item);
    adjustment.hidden = false;
    timedFields.hidden = !!item.all_day;
    allDayFields.hidden = !item.all_day;
    adjustmentNote.textContent = item.all_day ?
      'Changing the first day keeps the same length. Dates use the event’s calendar time zone.' :
      'Changing the start keeps the same length. Times use your device’s time zone.';
    repeatLoad.hidden = false;
    repeatLoad.textContent = item.series_id ? 'Edit recurring series' : 'Make this repeat';
    status.textContent = item.series_id ? 'This changes only the selected occurrence.' : '';
    setBusy(false);
  }
  function fillEventFields(item) {
    if (item.all_day) {
      const range = allDayRange(item);
      fields.firstDay.value = range.first;
      fields.lastDay.value = range.last;
      previousFirstDay = range.first;
    } else {
      const start = eventDate(item.start), end = eventDate(item.end);
      fields.start.step = start.getMilliseconds() ? '0.001' : start.getSeconds() ? '1' : '60';
      fields.end.step = end.getMilliseconds() ? '0.001' : end.getSeconds() ? '1' : '60';
      fields.start.value = localValue(start);
      fields.end.value = localValue(end);
      previousTimedStart = fields.start.value;
      syncLength();
    }
  }
  function draft() {
    const item = selected();
    let start, end;
    if (item.all_day) {
      start = shiftDate(fields.firstDay.value, 0);
      end = shiftDate(fields.lastDay.value, 1);
      if (end <= start) throw new Error('Choose a last day on or after the first day.');
    } else {
      start = offsetTime(fields.start.value);
      end = offsetTime(fields.end.value);
      if (new Date(end) <= new Date(start)) throw new Error('Choose an end time after the start.');
    }
    return { ...selection(), start, end, all_day: !!item.all_day, confirm: true };
  }
  function selection() {
    const item = selected();
    const { provider, account: identity, calendar } = busyWindow ? item : activeCalendar();
    return { provider, account: identity, calendar, event: item.id, version: item.version, tz: zone };
  }
  function syncLength() {
    lengthSelect.value = '';
    lengthSelect.options[0].textContent = 'Custom';
    const start = fields.start.value;
    const end = fields.end.value;

    try {
      const startTime = new Date(offsetTime(start));
      const endTime = new Date(offsetTime(end));

      const diffMs = endTime - startTime;
      const minutes = diffMs / 60000;
      if (!Number.isInteger(minutes) || minutes <= 0) return;
      const option = Array.from(lengthSelect.options).find(opt => opt.value === String(minutes));
      if (option) lengthSelect.value = option.value;
      else lengthSelect.options[0].textContent = minutes + (minutes === 1 ? ' minute' : ' minutes') + ' (custom)';
    } catch {
      // An incomplete or ambiguous date cannot determine a length.
    }
  }

  function applyLength() {
    if (busy || !canReview() || selected().all_day) return;
    if (!lengthSelect.value) {
      syncLength();
      fields.end.focus();
      return;
    }
    resetReview();
    const minutes = Number(lengthSelect.value);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return;
    try {
      const startStr = fields.start.value;
      const startTime = new Date(offsetTime(startStr));

      const newEndTime = new Date(startTime.getTime() + minutes * 60000);
      const newEndStr = localValue(newEndTime);

      if (new Date(offsetTime(newEndStr)).getTime() !== newEndTime.getTime()) {
        throw new Error('Choose an unambiguous end time.');
      }
      fields.end.step = newEndTime.getMilliseconds() ? '0.001' : newEndTime.getSeconds() ? '1' : '60';
      previousTimedStart = fields.start.value;
      fields.end.value = newEndStr;
      status.textContent = 'Length updated. Review before saving.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      syncLength();
    }
  }
  lengthSelect.addEventListener('change', applyLength);

  function quickAdjust(days, minutes, shiftMinutes = 0) {
    if (busy || !canReview()) return;
    try {
      if (selected().all_day) {
        if (shiftMinutes !== 0) return;
        const first = shiftDate(fields.firstDay.value, days);
        const last = shiftDate(fields.lastDay.value, days + Math.sign(minutes));
        if (last < first) throw new Error('An all-day event must be at least one day.');
        fields.firstDay.value = first;
        fields.lastDay.value = last;
        previousFirstDay = first;
      } else {
        const start = new Date(offsetTime(fields.start.value));
        const end = new Date(offsetTime(fields.end.value));
        const duration = end - start;
        if (duration <= 0) throw new Error('Choose an end time after the start.');
        const base = days ? new Date(offsetTime(shiftDate(fields.start.value.slice(0, 10), days) +
          fields.start.value.slice(10))) : start;
        const nextStart = new Date(base.getTime() + shiftMinutes * 60000);
        const nextStartValue = localValue(nextStart);
        if (new Date(offsetTime(nextStartValue)).getTime() !== nextStart.getTime()) throw new Error('Choose an unambiguous start time.');
        const nextEnd = new Date(nextStart.getTime() + duration + minutes * 60000);
        if (nextEnd <= nextStart) throw new Error('The event must be longer than 15 minutes to shorten it.');
        const nextEndValue = localValue(nextEnd);
        if (new Date(offsetTime(nextEndValue)).getTime() !== nextEnd.getTime()) throw new Error('Choose an unambiguous end time.');
        fields.start.value = nextStartValue;
        fields.end.value = nextEndValue;
        previousTimedStart = fields.start.value;
        syncLength();
      }
      resetReview();
      status.textContent = 'Adjustment ready. Review the change before saving.';
    } catch (error) { status.textContent = error.message; }
  }
  weekdayMove.addEventListener('change', (e) => {
    const val = e.target.value;
    weekdayMove.value = '';
    if (busy || !canReview() || !/^(?:[0-6]|-7)$/.test(val)) return;
    try {
      const dateStr = selected().all_day ? fields.firstDay.value : fields.start.value.slice(0, 10);
      const dateObj = new Date(shiftDate(dateStr, 0) + 'T00:00:00Z');
      const currentWeekday = dateObj.getUTCDay();
      const days = val === '-7' ? -7 : ((Number(val) - currentWeekday + 7) % 7 || 7);
      quickAdjust(days, 0);
    } catch (error) { status.textContent = error.message; }
  });
  earlier.addEventListener('click', () => quickAdjust(-1, 0));
  later.addEventListener('click', () => quickAdjust(1, 0));
  shorter.addEventListener('click', () => quickAdjust(0, -15));
  longer.addEventListener('click', () => quickAdjust(0, 15));
  moveEarlier.addEventListener('click', () => quickAdjust(0, 0, -15));
  moveLater.addEventListener('click', () => quickAdjust(0, 0, 15));
  nextOpening.addEventListener('click', async () => {
    if (busy || !canReview() || selected().all_day) return;
    const item = selected(), request = generation, agendaDate = day.value;
    const current = () => request === generation && selected() === item && day.value === agendaDate;
    resetReview();
    setBusy(true);
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 15000);
    try {
      const { start, end } = draft();
      const duration = (Date.parse(end) - Date.parse(start)) / 60000;
      if (!Number.isInteger(duration) || duration < 15 || duration > 240) {
        throw new Error('Choose a whole-minute length from 15 minutes to 4 hours to find an opening.');
      }
      const local = new Date(start);
      const date = start.slice(0, 10);
      const query = new URLSearchParams({
        date, tz: zone, duration, after_minute: local.getHours() * 60 + local.getMinutes(),
      });
      status.textContent = 'Checking for a later opening on ' + date + '…';
      const response = await fetch('/api/scheduler/calendar?' + query, {
        signal: controller.signal, cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!current()) return;
      if (!response.ok || data?.calendar_unavailable !== false || data.date !== date) {
        throw new Error('Could not check all calendars. Your draft is unchanged.');
      }
      let responseZone;
      try {
        const label = data.calendar_timezone_label;
        if (label) responseZone = new Intl.DateTimeFormat('en', {
          timeZone: label === 'UTC+00:00' ? 'UTC' : label,
        }).resolvedOptions().timeZone;
      } catch (_) { /* An unknown clock cannot be used for a local suggestion. */ }
      if (!zone || responseZone !== zone) throw new Error('Your planner and device time zones differ. Choose a time manually.');
      const opening = data.opening;
      if (!opening) throw new Error('No later opening before 10 PM. Try a shorter length or another day.');
      const proposedStart = date + 'T' + opening.start;
      const proposedEnd = date + 'T' + opening.end;
      const from = Date.parse(offsetTime(proposedStart));
      const to = Date.parse(offsetTime(proposedEnd));
      if (from <= Date.parse(start) || to - from !== duration * 60000) {
        throw new Error('The opening did not match the requested timing. Choose a time manually.');
      }
      fields.start.value = previousTimedStart = proposedStart;
      fields.end.value = proposedEnd;
      syncLength();
      status.textContent = 'Found a later opening in your agenda. Review the time before saving.';
    } catch (error) {
      if (current()) status.textContent = controller.signal.aborted
        ? 'Calendar check timed out. Try again.' : error.message;
    } finally {
      clearTimeout(deadline);
      if (generation === request) setBusy(false);
    }
  });
  restore.addEventListener('click', () => {
    if (busy || !canReview()) return;
    fillEventFields(selected());
    resetReview();
    status.textContent = 'Original timing restored.';
  });
  function unit(frequency, count) {
    const units = {daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year',
                   absoluteMonthly: 'month', relativeMonthly: 'month', absoluteYearly: 'year', relativeYearly: 'year'};
    const name = units[frequency] || 'period';
    return name + (count === 1 ? '' : 's');
  }
  function describeEnd(end) {
    if (!end || !end.kind) return 'Check the current end rule in your calendar.';
    switch (end.kind) {
      case 'none': return 'The repeat rule has no end date.';
      case 'count': return `The repeat rule ends after ${end.value} occurrences; excluded dates may reduce the number shown.`;
      case 'date': return `The repeat rule ends on or before ${end.value}.`;
      case 'utc': return `The repeat rule ends on or before ${end.value} (UTC).`;
      default: return 'Check the current end rule in your calendar.';
    }
  }
  panel.addEventListener('toggle', () => {
    if (!panel.open) {
      if (!saving) cancelBusySearch();
      return;
    }
    if (busy) return;
    if (busyWindow) {
      if (busyWindow.date !== day.value) reloadForAgendaDate();
      else if (lastLoadedDate !== day.value) loadBusyEvents();
    } else if (!accounts.length) loadAccounts();
    else if (fields.calendar.value && lastLoadedDate !== day.value) loadEvents();
  });
  fields.account.addEventListener('change', loadCalendars);
  fields.calendar.addEventListener('change', () => loadEvents());
  function applyEventFilters() {
    resetReview();
    resetSeries();
    clearEventFields();
    renderEvents();
    setBusy(false);
  }
  fields.eventSearch.addEventListener('input', () => {
    if (!busy && events.length) applyEventFilters();
  });
  showAll.addEventListener('click', async () => {
    if (saving) return;
    setBusyWindow(null);
    cancelBusySearch();
    await loadAccounts();
    if (panel.open && !busy) fields.account.focus();
  });
  fields.event.addEventListener('change', chooseEvent);
  refresh.addEventListener('click', () => {
    if (busy) return;
    if (retryList === 'accounts') return loadAccounts();
    if (retryList === 'calendars') return loadCalendars();
    loadEvents();
  });
  function reloadForAgendaDate() {
    if (saving) return;
    if (busyWindow && busyWindow.date !== day.value) {
      setBusyWindow(null);
      cancelBusySearch();
      if (panel.open) loadAccounts();
      else {
        accounts = [];
        events = [];
        lastLoadedDate = null;
        resetReview();
        resetSeries();
        clearEventFields();
        placeholder(fields.event, 'Choose a calendar');
        setBusy(false);
      }
    } else if (!busyWindow && panel.open && fields.calendar.value) loadEvents();
  }
  day.addEventListener('change', reloadForAgendaDate);
  document.addEventListener('scheduler:agenda-date-selected', reloadForAgendaDate);
  document.addEventListener('scheduler:choose-calendar-event', event => {
    if (saving) return;
    const previousWindow = busyWindow;
    setBusyWindow(event.detail);
    if (busyWindow) {
      // The in-flight results can be reused when the new filter scans the same dates.
      if (busySearch && busySearch.date === day.value && previousWindow &&
          previousWindow.queryDate === busyWindow.queryDate && previousWindow.queryDays === busyWindow.queryDays) return;
      cancelBusySearch();
      loadBusyEvents();
    } else if (previousWindow || !busy) {
      cancelBusySearch();
      loadAccounts();
    }
  });
  ['agendaPrev', 'agendaNext', 'agendaToday'].forEach(id => {
    const button = document.getElementById(id);
    if (button) button.addEventListener('click', reloadForAgendaDate);
  });
  fields.start.addEventListener('input', resetReview);
  fields.start.addEventListener('input', syncLength);
  fields.end.addEventListener('input', syncLength);
  fields.end.addEventListener('input', resetReview);
  fields.firstDay.addEventListener('input', resetReview);
  fields.lastDay.addEventListener('input', resetReview);
  fields.start.addEventListener('change', () => {
    if (busy || !canReview() || !previousTimedStart || fields.start.value === previousTimedStart) return;
    try {
      const oldStart = new Date(offsetTime(previousTimedStart));
      const oldEnd = new Date(offsetTime(fields.end.value));
      const nextStart = new Date(offsetTime(fields.start.value));
      const duration = oldEnd - oldStart;
      if (duration <= 0) throw new Error('Choose an end time after the start.');
      const nextEnd = new Date(nextStart.getTime() + duration);
      const nextEndValue = localValue(nextEnd);
      if (new Date(offsetTime(nextEndValue)).getTime() !== nextEnd.getTime()) throw new Error('Choose an unambiguous end time.');
      fields.end.step = nextEnd.getMilliseconds() ? '0.001' : nextEnd.getSeconds() ? '1' : '60';
      fields.end.value = nextEndValue;
      previousTimedStart = fields.start.value;
      status.textContent = 'End time moved to keep the same length. Review before saving.';
    } catch (error) {
      status.textContent = error.message + ' Check the end time before reviewing.';
    }
  });
  fields.start.addEventListener('change', syncLength);
  fields.firstDay.addEventListener('change', () => {
    if (busy || !canReview() || !previousFirstDay || fields.firstDay.value === previousFirstDay) return;
    try {
      const first = shiftDate(fields.firstDay.value, 0);
      const last = shiftDate(fields.lastDay.value, 0);
      if (last < previousFirstDay) throw new Error('Choose a last day on or after the first day.');
      const delta = (new Date(first + 'T00:00:00Z') - new Date(previousFirstDay + 'T00:00:00Z')) / 86400000;
      fields.lastDay.value = shiftDate(last, delta);
      previousFirstDay = first;
      status.textContent = 'Last day moved to keep the same length. Review before saving.';
    } catch (error) {
      status.textContent = error.message + ' Check the last day before reviewing.';
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || !canReview()) return;
    try {
      reviewed = draft();
      const item = selected();
      previewTitle.textContent = busyWindow ? item.title + ' · ' + sourceLabel(item) : item.title;
      if (reviewed.all_day) {
        const { first, last } = allDayRange(item);
        currentTime.textContent = reviewDates(first, last);
        proposedTime.textContent = reviewDates(reviewed.start, fields.lastDay.value);
      } else {
        currentTime.textContent = reviewTime(item.start.dateTime) + ' to ' + reviewTime(item.end.dateTime);
        proposedTime.textContent = reviewTime(reviewed.start) + ' to ' + reviewTime(reviewed.end);
      }
      previewNote.textContent = [
        item.series_id && 'Only this occurrence changes.',
        item.has_attendees && 'Attendees may be notified.'
      ].filter(Boolean).join(' ');
      previewNote.hidden = !previewNote.textContent;
      preview.hidden = false;
      save.hidden = false;
      status.textContent = 'Review the change, then confirm.';
      save.focus();
    } catch (error) { resetReview(); status.textContent = error.message; }
  });
  async function saveChange(path, change, savingMessage, savedMessage, subject) {
    if (!change || busy || refreshTargets.has(calendarKey(change))) return;
    const date = day.value;
    saving = true;
    setBusy(true);
    status.textContent = savingMessage;
    try {
      const data = await read(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) });
      if (data?.saved !== true) throw new Error('The calendar did not confirm the change.');
      const refreshed = await loadEvents(change);
      status.textContent = data.reconnect_required ? subject + ' updated. Reconnect your calendar before the next change.' :
        refreshed ? savedMessage : subject + ' updated, but the event list could not refresh.';
      document.dispatchEvent(new CustomEvent('scheduler:calendar'));
    } catch (error) {
      const key = calendarKey(change);
      refreshTargets.add(key);
      resetReview();
      resetSeries();
      if (day.value !== date) await loadEvents();
      status.textContent = error.message +
        (refreshTargets.has(key) ? ' Refresh events before trying again.' : ' Review the event before trying again.');
    } finally {
      saving = false;
      setBusy(false);
    }
  }
  save.addEventListener('click', () => {
    saveChange('move', reviewed, 'Saving the selected event…', 'Event updated.', 'Event');
  });
  repeatLoad.addEventListener('click', async () => {
    if (busy || !hasSelection(fields.event) || !canReview()) return;
    const request = ++seriesGeneration, chosen = selection();
    repeatFields.hidden = true;
    repeatSave.hidden = true;
    repeatPreview.hidden = true;
    status.textContent = 'Loading the repeat pattern…';
    try {
      const data = await read('series/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(chosen) });
      if (request !== seriesGeneration) return;
      series = data.series;
      repeatInterval.value = String(series.interval);
      const options = series.frequencies || [series.frequency];
      repeatFrequency.replaceChildren(...options.map(value => new Option(unit(value, 1), value)));
      repeatFrequency.value = series.is_new ? options[0] : series.frequency;
      weekdayInputs.forEach(input => { input.checked = (series.weekly_days || []).includes(input.value); });
      repeatWeekdays.hidden = repeatFrequency.value !== 'weekly' || !Array.isArray(series.weekly_days);
      repeatEndMode.replaceChildren(new Option(series.is_new ? 'No end date' : 'Keep current end rule', 'keep'), new Option('End on a date', 'on'), new Option('After a number of occurrences', 'count'));
      if (!series.is_new) repeatEndMode.add(new Option('Repeat without an end date', 'never'));
      repeatEndDate.value = '';
      repeatEndDate.disabled = true;
      repeatEndDateLabel.hidden = true;
      repeatEndCount.value = '';
      repeatEndCount.disabled = true;
      repeatEndCountLabel.hidden = true;
      repeatHelp.textContent = series.is_new ?
        'This will create a repeating series. It starts on ' + series.anchor_date +
        (series.recurrence_zone ? ' in ' + series.recurrence_zone : '') + '. Attendees may be notified.' : options.length > 1 ?
        'Changes apply to the whole series. Changing the unit uses the series start date. Occurrence dates may change. Attendees may be notified.' :
        'Changes apply to the whole series. Occurrence dates may change. Change complex patterns in your calendar. Attendees may be notified.';
      if (selection().provider === 'google' && Array.isArray(series.weekly_days)) {
        repeatHelp.textContent += ' A Google weekly pattern must include the weekday of the series start.';
      }
      if (selection().provider === 'outlook' && !series.is_new) {
        repeatHelp.textContent += ' Series with changed or canceled occurrences need to be edited in Outlook.';
      }
      repeatCurrent.textContent = series.is_new ? 'This event does not currently repeat.' :
        'Currently repeats every ' + series.interval + ' ' + unit(series.frequency, series.interval) + '. ' + describeEnd(series.end_rule);
      seriesTimeDraft = null;
      seriesTimeSave.hidden = seriesTimePreview.hidden = true;
      seriesTimeFields.hidden = !series.time_edit;
      seriesDayFields.hidden = !series.day_edit;
      seriesDaysDraft = null;
      seriesDaysSave.hidden = seriesDaysPreview.hidden = true;
      seriesTimeUnavailable.hidden = !!series.time_edit || !!series.day_edit || !!series.is_new;
      if (series.day_edit) {
        seriesDays.value = String(series.day_edit.duration_days);
        const minDate = series.day_edit.min_start_date;
        seriesAllDayDateLabel.hidden = seriesAllDayDateHelp.hidden = !minDate;
        seriesAllDayDate.min = minDate || '';
        seriesAllDayDate.max = series.day_edit.max_start_date || '';
        seriesAllDayDate.value = minDate ? series.anchor_date : '';
        seriesAllDayDateHelp.textContent = selection().provider === 'google'
          ? 'Choose a first date on or after ' + minDate + ' to keep the entire series in the future across calendar time zones.'
          : 'Choose a first date after today in the series time zone.';
        if (seriesAllDayDate.max) seriesAllDayDateHelp.textContent += ' Occurrences can start through ' + seriesAllDayDate.max + '.';
        seriesDaysReview.textContent = minDate ? 'Review series dates' : 'Review series length';
        seriesDaysSave.textContent = minDate ? 'Confirm series dates' : 'Confirm series length';
      }
      if (series.time_edit) {
        seriesDateLabel.hidden = !series.time_edit.min_start_date;
        seriesDate.min = series.time_edit.min_start_date || '';
        seriesDate.max = series.time_edit.max_start_date || '';
        seriesDate.value = seriesDateLabel.hidden ? '' : series.anchor_date;
        seriesStart.value = series.time_edit.wall_time;
        seriesDuration.value = String(series.time_edit.duration_minutes);
        seriesTimeZone.textContent = 'Times use the series time zone: ' + series.time_edit.zone + '.';
        if (seriesDate.max) seriesTimeZone.textContent += ' Occurrences can start through ' + seriesDate.max + '.';
      }
      repeatFields.hidden = false;
      setBusy(busy);
      status.textContent = '';
    } catch (error) { if (request === seriesGeneration) status.textContent = error.message; }
  });
  repeatInterval.addEventListener('input', () => { repeatDraft = null; repeatSave.hidden = repeatPreview.hidden = true; });
  repeatFrequency.addEventListener('change', () => {
    repeatDraft = null; repeatSave.hidden = repeatPreview.hidden = true;
    repeatWeekdays.hidden = repeatFrequency.value !== 'weekly' || !Array.isArray(series && series.weekly_days);
  });
  weekdayInputs.forEach(input => input.addEventListener('change', () => {
    repeatDraft = null; repeatSave.hidden = repeatPreview.hidden = true;
  }));
  repeatEndMode.addEventListener('change', () => {
    repeatDraft = null;
    repeatSave.hidden = repeatPreview.hidden = true;
    const isOn = repeatEndMode.value === 'on';
    const isCount = repeatEndMode.value === 'count';
    repeatEndDateLabel.hidden = !isOn;
    repeatEndDate.disabled = !isOn;
    repeatEndCountLabel.hidden = !isCount;
    repeatEndCount.disabled = !isCount;
  });
  repeatEndDate.addEventListener('input', () => { repeatDraft = null; repeatSave.hidden = repeatPreview.hidden = true; });
  repeatEndCount.addEventListener('input', () => { repeatDraft = null; repeatSave.hidden = repeatPreview.hidden = true; });
  repeatReview.addEventListener('click', () => {
    if (!series || busy) return;
    seriesDaysDraft = null;
    seriesDaysSave.hidden = seriesDaysPreview.hidden = true;
    seriesTimeDraft = null;
    seriesTimeSave.hidden = seriesTimePreview.hidden = true;
    const interval = Number(repeatInterval.value);
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) {
      status.textContent = 'Choose an interval from 1 to 365.';
      return;
    }
    const frequency = repeatFrequency.value;
    repeatDraft = { ...selection(), series_version: series.version, interval, frequency, confirm: true };
    let daysDescription = '';
    if (frequency === 'weekly' && !repeatWeekdays.hidden) {
      const days = weekdayInputs.filter(input => input.checked).map(input => input.value);
      if (!days.length) { repeatDraft = null; status.textContent = 'Choose at least one weekday.'; return; }
      if (selection().provider === 'google') {
        try {
          const anchor = shiftDate(series.anchor_date, 0);
          const weekday = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
            [new Date(anchor + 'T00:00:00Z').getUTCDay()];
          if (!days.includes(weekday)) {
            repeatDraft = null;
            status.textContent = 'Include the series start weekday (' + weekday + ') or change the start in Google Calendar.';
            return;
          }
        } catch (_) {
          repeatDraft = null;
          status.textContent = 'The series start date needs to be reviewed in Google Calendar.';
          return;
        }
      }
      repeatDraft.weekdays = days;
      daysDescription = ' on ' + days.map(day => day.charAt(0).toUpperCase() + day.slice(1)).join(', ');
    }
    let ending = series.is_new ? ' It has no end date.' : ' The current end rule stays.';
    if (repeatEndMode.value === 'never') {
      repeatDraft.remove_end = true;
      ending = ' The existing end rule will be removed. This series will continue indefinitely and may add future occurrences.';
    }
    if (repeatEndMode.value === 'on') {
      try {
        const endDate = shiftDate(repeatEndDate.value, 0);
        if (!series.anchor_date || endDate < series.anchor_date) throw new Error('Choose a last date on or after the series start.');
        repeatDraft.end_date = endDate;
        ending = ' The last allowed date is ' + endDate + (series.recurrence_zone ? ' in ' + series.recurrence_zone : '') +
          '. Later occurrences may disappear, including the selected occurrence if it falls later.';
        if (!series.is_new) ending += ' Replacing the existing end rule can also add occurrences.';
      } catch (error) {
        repeatDraft = null;
        status.textContent = error.message;
        return;
      }
    }
    if (repeatEndMode.value === 'count') {
      const count = Number(repeatEndCount.value);
      if (!Number.isInteger(count) || count < 1 || count > 9999) {
        repeatDraft = null;
        status.textContent = 'Choose a count from 1 to 9999.';
        return;
      }
      repeatDraft.occurrence_count = count;
      ending = ' The repeat rule ends after ' + count + ' occurrences from the series start. Excluded dates may reduce the number shown; changing the end may add or remove occurrences.';
    }
    repeatPreview.textContent = 'Repeat every ' + interval + ' ' + unit(frequency, interval) + daysDescription +
      (series.is_new ? '. This creates a series starting ' + series.anchor_date + '.' + ending +
        (series.recurrence_zone ? ' Time zone: ' + series.recurrence_zone + '.' : '') :
        '. This changes the whole series. Occurrences, including the selected one, may move or disappear.' + ending + (frequency !== series.frequency ? ' The new pattern uses the series start date ' + series.anchor_date + '.' : '')) +
      (series.has_attendees ? ' Attendees may be notified.' : '');
    repeatPreview.hidden = repeatSave.hidden = false;
    status.textContent = 'Review the repeat change, then confirm.';
    repeatSave.focus();
  });
  repeatSave.addEventListener('click', () => {
    saveChange('series/interval', repeatDraft, 'Saving the repeat change…',
      series && series.is_new ? 'Repeating series created.' : 'Repeat interval updated.', 'Series');
  });
  [seriesDate, seriesStart, seriesDuration].forEach(input => input.addEventListener('input', () => {
    seriesTimeDraft = null;
    seriesTimeSave.hidden = seriesTimePreview.hidden = true;
  }));
  function reviewedFirstDate(input) {
    const firstDate = shiftDate(input.value, 0);
    if (firstDate < input.min) throw new Error('Choose a first date on or after ' + input.min + '.');
    if (input.max && firstDate > input.max) throw new Error('Choose a first date on or before ' + input.max + '.');
    return firstDate;
  }
  function describeFirstDateMove(firstDate, lastDate) {
    let schedule = ' The first date changes from ' + series.anchor_date + ' to ' + firstDate + '.';
    if (series.frequency === 'weekly') {
      const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long', timeZone: 'UTC' });
      const previous = weekday.format(new Date(series.anchor_date + 'T00:00:00Z'));
      const next = weekday.format(new Date(firstDate + 'T00:00:00Z'));
      schedule += next === previous ? ' The series still repeats on ' + next + '.' :
        ' The repeat weekday changes from ' + previous + ' to ' + next + '.';
    }
    return schedule + (lastDate
      ? ' Occurrences can still start through ' + lastDate + '. Upcoming occurrences may move, be added, or disappear.'
      : ' Upcoming occurrences will move.');
  }
  seriesTimeReview.addEventListener('click', () => {
    if (!series || !series.time_edit || busy || requiresRefresh()) return;
    seriesDaysDraft = null;
    seriesDaysSave.hidden = seriesDaysPreview.hidden = true;
    const minutes = Number(seriesDuration.value);
    if (!seriesStart.value || !seriesStart.validity.valid || !Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
      status.textContent = 'Choose a valid start time and a length from 1 to 10080 minutes.';
      return;
    }
    repeatDraft = null;
    repeatSave.hidden = repeatPreview.hidden = true;
    let firstDate = series.anchor_date;
    if (!seriesDateLabel.hidden) {
      try {
        firstDate = reviewedFirstDate(seriesDate);
      } catch (error) {
        status.textContent = error.message;
        return;
      }
    }
    const movingDate = firstDate !== series.anchor_date;
    seriesTimeDraft = { ...selection(), series_version: series.version, wall_time: seriesStart.value,
      duration_minutes: minutes, confirm: true };
    let schedule = ' The first date is ' + firstDate + '.';
    if (movingDate) {
      seriesTimeDraft.start_date = firstDate;
      schedule = describeFirstDateMove(firstDate, seriesDate.max);
    }
    seriesTimePreview.textContent = 'Change the whole series to ' + seriesStart.value + ' for ' + minutes +
      ' minutes in ' + series.time_edit.zone + '.' + schedule +
      (movingDate ? '' : ' Occurrences may move or disappear. Your calendar may handle exceptions and extra dates differently.') +
      ' Clock changes can affect local duration. Attendees may be notified.';
    seriesTimePreview.hidden = seriesTimeSave.hidden = false;
    status.textContent = 'Review the series time, then confirm.';
    seriesTimeSave.focus();
  });
  seriesTimeSave.addEventListener('click', () => {
    saveChange('series/time', seriesTimeDraft, 'Saving the series time…', 'Series time updated.', 'Series');
  });
  [seriesDays, seriesAllDayDate].forEach(input => input.addEventListener('input', () => {
    seriesDaysDraft = null;
    seriesDaysSave.hidden = seriesDaysPreview.hidden = true;
  }));
  seriesDaysReview.addEventListener('click', () => {
    if (!series || !series.day_edit || busy || requiresRefresh()) return;
    const days = Number(seriesDays.value);
    if (!Number.isInteger(days) || days < 1 || days > 366) {
      status.textContent = 'Choose a length from 1 to 366 days.';
      return;
    }
    let firstDate = series.anchor_date;
    if (!seriesAllDayDateLabel.hidden) {
      try {
        firstDate = reviewedFirstDate(seriesAllDayDate);
        shiftDate(firstDate, days);
      } catch (error) {
        status.textContent = error.message;
        return;
      }
    }
    const movingDate = firstDate !== series.anchor_date;
    repeatDraft = seriesTimeDraft = null;
    repeatSave.hidden = repeatPreview.hidden = true;
    seriesTimeSave.hidden = seriesTimePreview.hidden = true;
    seriesDaysDraft = { ...selection(), series_version: series.version, duration_days: days, confirm: true };
    if (movingDate) seriesDaysDraft.start_date = firstDate;
    seriesDaysPreview.textContent = 'Make each occurrence in the whole all-day series ' + days +
      (days === 1 ? ' day' : ' days') + ' long.' +
      (movingDate ? describeFirstDateMove(firstDate, seriesAllDayDate.max) : ' The first date is ' + firstDate + '.') +
      (movingDate ? '' : ' Extra days may overlap other events. Exceptions may stay different or change.') +
      ' Attendees may be notified.';
    seriesDaysPreview.hidden = seriesDaysSave.hidden = false;
    status.textContent = movingDate ? 'Review the series date and length, then confirm.' : 'Review the series length, then confirm.';
    seriesDaysSave.focus();
  });
  seriesDaysSave.addEventListener('click', () => {
    const movingDate = seriesDaysDraft && seriesDaysDraft.start_date;
    saveChange('series/days', seriesDaysDraft,
      movingDate ? 'Saving the all-day series…' : 'Saving the series length…',
      movingDate ? 'All-day series updated.' : 'Series length updated.', 'Series');
  });
  function openLinkedEditor() {
    if (window.location?.hash !== '#eventEditor') return;
    panel.open = true;
    panel.scrollIntoView({block: 'center'});
  }
  window.addEventListener('hashchange', openLinkedEditor);
  openLinkedEditor();
}());
