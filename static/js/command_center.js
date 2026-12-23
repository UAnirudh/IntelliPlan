/* Command Center chat. Talks to /api/plani/agent, the same agent as the
 * floating Plani, so every tool it has (tasks, schedules, calendar export,
 * notes, navigation) works here.
 *
 * The conversation is kept in sessionStorage so following a link Plani
 * offers and coming back does not wipe it. "New chat" clears it.
 */
(function () {
  'use strict';

  var STORE = 'ip_cc_thread_v2';
  var owner = '';
  var requestSerial = 0;
  var MAX_KEEP = 40;
  var thread, inner, input, send;
  var history = [];      // {role, content} sent to the agent
  var log = [];          // rendered items, persisted: {t:'msg'|'action'|'schedule', ...}
  var sending = false;

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Minimal, safe formatting: **bold**, `code`, line breaks, and in-app
  // links like /scheduler. Everything is escaped first.
  function format(text) {
    if (window.IPRichText) return window.IPRichText.render(text);
    return esc(text)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/(^|\s)(\/[a-z][a-z0-9\-\/]*)(?=[\s.,;:!?)]|$)/g, '$1<a href="$2">$2</a>')
      .replace(/\n/g, '<br>');
  }

  function save() {
    if (!owner) return;
    try {
      sessionStorage.setItem(STORE, JSON.stringify({
        owner: owner,
        history: history.slice(-MAX_KEEP), log: log.slice(-MAX_KEEP)
      }));
    } catch (e) { /* storage full or blocked: session-only */ }
  }

  function scrollDown() { thread.scrollTop = thread.scrollHeight; }

  // What the student named their assistant; the page carries it.
  function assistantName() {
    var host = document.querySelector('[data-assistant-name]');
    return (host && host.getAttribute('data-assistant-name')) || 'Plani';
  }

  function dropIntro() {
    var intro = document.getElementById('chatIntro');
    if (intro) intro.remove();
    var newChat = document.getElementById('newConversation');
    if (newChat) newChat.hidden = false;
  }

  function renderMsg(role, text) {
    var el = document.createElement('article');
    el.className = 'command-chat__message command-chat__message--' + role;
    el.innerHTML = role === 'assistant' ? format(text) : esc(text).replace(/\n/g, '<br>');
    inner.appendChild(el);
    return el;
  }

  function renderAction(text) {
    var el = document.createElement('p');
    var clean = String(text || '').replace(/^[✓→]\s*/, '');
    el.className = 'command-chat__action' + (/no calendar connected|failed|couldn/i.test(clean) ? ' command-chat__action--warn' : '');
    el.textContent = clean;
    inner.appendChild(el);
  }

  // Buttons a tool asked for: "Connect Canvas", a course search page.
  // Same-origin paths and https links only; anything else is dropped.
  function renderLinks(links) {
    var safe = (links || []).filter(function (l) {
      return l && typeof l.url === 'string' && typeof l.label === 'string' &&
        (/^\/(?:[a-z0-9][a-z0-9/-]*)?$/i.test(l.url) || /^https:\/\//i.test(l.url)
          || l.url === '/scheduler/calendar#eventEditor' || /^\/active\?block=[\w%+.-]+&date=\d{4}-\d{2}-\d{2}$/.test(l.url));
    });
    if (!safe.length) return;
    var row = document.createElement('div');
    row.className = 'command-chat__links';
    safe.forEach(function (l) {
      var a = document.createElement('a');
      a.className = 'command-chat__link';
      a.textContent = l.label;
      a.href = l.url;
      if (/^https:/i.test(l.url)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      row.appendChild(a);
    });
    inner.appendChild(row);
  }

  function renderSchedule(schedule) {
    if (!schedule || !Array.isArray(schedule.schedule)) return;
    var days = schedule.schedule.slice(0, 7).map(function (day) {
      var blocks = (day.blocks || []).filter(function (b) { return !b.is_break && !b.unplaced; }).map(function (b) {
        return '<li><time>' + esc(String(b.time_slot || '').split(/\s*[-–]\s*/)[0]) + '</time><span>' + esc(b.assignment || b.title) + '</span></li>';
      }).join('');
      return '<div><h3>' + esc(day.day_name || day.date) + '</h3><ul>' + (blocks || '<li>No study block scheduled</li>') + '</ul></div>';
    }).join('');
    var card = document.createElement('section');
    card.className = 'command-chat__schedule';
    var preview = schedule.preview === true;
    card.innerHTML = '<header><div><p>' + (preview ? 'Preview · not saved' : 'Saved study plan') + '</p><h2>' + esc(schedule.total_study_time || 'Study plan') +
      '</h2></div>' + (preview ? '' : '<a href="/scheduler">Open in Scheduler</a>') + '</header>' +
      renderCoverage(schedule) + (days ? '<div class="command-chat__schedule-days">' + days + '</div>' : '');
    inner.appendChild(card);
  }

  function renderCoverage(schedule) {
    var coverage = window.IPPlanCoverage;
    if (!coverage) return '';
    var remaining = coverage.summarize(schedule);
    if (!remaining.tasks.length) return '';
    var label = remaining.minutes ? coverage.duration(remaining.minutes) + ' still needs time' : 'Work still needs time';
    var rows = remaining.tasks.map(function (task) {
      var details = [];
      if (task.minutes) details.push(coverage.duration(task.minutes) + ' to schedule');
      if (task.deadline) details.push('due ' + coverage.due(task.deadline));
      return '<li><strong>' + esc(task.title) + '</strong>' +
        (details.length ? '<span>' + esc(details.join(' · ')) + '</span>' : '') +
        (task.reasons.length ? '<small>' + esc(task.reasons.join(' ')) + '</small>' : '') + '</li>';
    });
    var more = rows.length > 3 ? '<details><summary>Show ' + (rows.length - 3) +
      ' more</summary><ul>' + rows.slice(3).join('') + '</ul></details>' : '';
    return '<section class="command-chat__coverage" aria-label="Unscheduled work"><h3>' + esc(label) +
      '</h3><ul>' + rows.slice(0, 3).join('') + '</ul>' + more +
      '<a href="/settings#pane-schedule">Review study availability</a></section>';
  }

  async function showUpcomingCoverage() {
    var holder = document.getElementById('commandSavedCoverage');
    if (!holder || !window.IPPlanCoverage) return;
    var coverageRequest = requestSerial;
    holder.replaceChildren();
    try {
      var response = await fetch('/schedule/saved', { cache: 'no-store' });
      if (!response.ok) return;
      var saved = await response.json();
      if (coverageRequest !== requestSerial) return;
      var deferred = saved.data && saved.data.deferred;
      if (saved.status !== 'ok' || !Array.isArray(deferred)) return;
      var now = new Date();
      var end = new Date(now);
      end.setDate(end.getDate() + 7);
      var dateKey = function (date) {
        return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'),
          String(date.getDate()).padStart(2, '0')].join('-');
      };
      var startKey = dateKey(now), endKey = dateKey(end);
      var upcoming = deferred.filter(function (item) {
        var due = item?.deadline_at || item?.due_date;
        var day = typeof due === 'string' ? due.slice(0, 10) : '';
        return day >= startKey && day <= endKey;
      });
      if (upcoming.length) {
        holder.innerHTML = '<p class="command-chat__saved-label">From your saved plan</p>' +
          renderCoverage({ deferred: upcoming });
      }
    } catch (_) {
      // A saved-plan preview is optional; the composer still works on its own.
    }
  }

  function renderConfirmations(events) {
    if (!Array.isArray(events)) return;
    events.forEach(function (event) {
      var card = document.createElement('section');
      card.className = 'command-chat__confirmation';
      var title = document.createElement('strong');
      title.textContent = event.title;
      var time = document.createElement('p');
      time.textContent = event.date + ' · ' + event.start + ' to ' + event.end
        + (event.timezone ? ' · ' + event.timezone : '');
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'command-chat__link';
      button.textContent = 'Add to Google Calendar';
      var status = document.createElement('p');
      status.setAttribute('role', 'status');
      button.addEventListener('click', async function () {
        button.disabled = true;
        status.textContent = 'Adding event…';
        try {
          var response = await fetch('/api/plani/confirm-calendar', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-IntelliPlan-Chat-Owner': owner },
            body: JSON.stringify({ token: event.token })
          });
          var result = await response.json();
          if (result.error === 'account_changed') {
            sessionStorage.removeItem(STORE);
            location.reload();
            return;
          }
          if (!response.ok) throw new Error(result.message || 'Could not add this event. Try again.');
          if (!result.created && !result.skipped) throw new Error('Google Calendar did not return a save confirmation.');
          var receipt = result.created ? 'Added to Google Calendar' : 'Already in Google Calendar';
          card.remove();
          push({ t: 'action', text: receipt + ': ' + event.title });
          save();
        } catch (error) {
          status.textContent = error.message || 'Could not add this event. Try again.';
          button.disabled = false;
        }
      });
      [title, time, button, status].forEach(function (element) { card.appendChild(element); });
      inner.appendChild(card);
    });
  }

  function push(item) {
    if (item.t === 'action' && /^[✓→\s]*saved to memories\b/i.test(item.text)) return;
    log.push(item);
    if (item.t === 'msg') return renderMsg(item.role, item.text);
    else if (item.t === 'action') renderAction(item.text);
    else if (item.t === 'schedule') renderSchedule(item.schedule);
    else if (item.t === 'links') renderLinks(item.links);
  }

  function removePendingUser(content, element) {
    var lastHistory = history[history.length - 1];
    if (lastHistory && lastHistory.role === 'user' && lastHistory.content === content) history.pop();
    var lastLog = log[log.length - 1];
    if (lastLog && lastLog.t === 'msg' && lastLog.role === 'user' && lastLog.text === content) log.pop();
    if (element && element.remove) element.remove();
  }

  function restoreDraft(content) {
    if (!input.value.trim()) input.value = content;
    input.style.height = 'auto';
  }

  function typing(show) {
    var old = document.getElementById('chatTyping');
    if (old) old.remove();
    if (!show) return;
    var template = document.getElementById('chatTypingTemplate');
    if (template) inner.appendChild(template.content.cloneNode(true));
    scrollDown();
  }

  function update() { send.disabled = sending || !input.value.trim(); }

  function submit(text) {
    var content = String(text || input.value).trim();
    if (!content || sending) return;
    input.value = '';
    input.style.height = 'auto';
    sending = true;
    var requestId = ++requestSerial;
    update();
    dropIntro();
    var userMessage = push({ t: 'msg', role: 'user', text: content });
    history.push({ role: 'user', content: content });
    save();
    typing(true);

    fetch('/api/plani/agent', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-IntelliPlan-Chat-Owner': owner,
        'X-Timezone': Intl.DateTimeFormat().resolvedOptions().timeZone || '' },
      body: JSON.stringify({ messages: history.slice(-12) })
    })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) { return { status: r.status, data: data }; });
      })
      .then(function (res) {
        if (requestId !== requestSerial) return;
        typing(false);
        var data = res.data || {};
        if (data.error === 'account_changed') {
          ++requestSerial;
          history = [];
          log = [];
          try { sessionStorage.removeItem(STORE); } catch (e) {}
          location.reload();
          return;
        }
        if (res.status === 401) {
          removePendingUser(content, userMessage);
          restoreDraft(content);
          push({ t: 'msg', role: 'assistant', text: 'Sign in so I can work with your tasks and calendar: /login' });
          save();
          return;
        }
        if (res.status >= 400 || data.status === 'error') {
          var reply = data.reply || data.message || 'Plani could not complete that. Please try again.';
          var actions = data.actions || [];
          actions.forEach(function (a) { push({ t: 'action', text: a }); });
          if (actions.length || data.refresh) {
            // A tool may have completed before the model/provider failed.
            // Close that turn in history so the next request does not repeat
            // the original action without the user asking again.
            history.push({ role: 'assistant', content: reply });
            push({ t: 'msg', role: 'assistant', text: reply });
          } else {
            removePendingUser(content, userMessage);
            restoreDraft(content);
            push({ t: 'msg', role: 'assistant', text: reply +
                (data.retryable === false ? '' : ' You can retry from the composer.') });
          }
          if (data.schedule) push({ t: 'schedule', schedule: data.schedule });
          save();
          return;
        }
        (data.actions || []).forEach(function (a) { push({ t: 'action', text: a }); });
        var reply = data.reply || data.message || 'I could not complete that. Try again.';
        push({ t: 'msg', role: 'assistant', text: reply });
        if (data.status === 'ok') history.push({ role: 'assistant', content: reply });
        if (data.schedule) push({ t: 'schedule', schedule: data.schedule });
        if (data.links && data.links.length) push({ t: 'links', links: data.links });
        else if (data.navigate) push({ t: 'links', links: [{ label: 'Open page', url: data.navigate }] });
        renderConfirmations(data.confirmations);
        save();
      })
      .catch(function () {
        if (requestId !== requestSerial) return;
        typing(false);
        removePendingUser(content, userMessage);
        restoreDraft(content);
        push({ t: 'msg', role: 'assistant', text: 'I could not reach IntelliPlan. Check your connection and try again.' });
        save();
      })
      .finally(function () {
        if (requestId !== requestSerial) return;
        sending = false;
        update();
        scrollDown();
        input.focus();
      });
    scrollDown();
  }

  function restore() {
    try {
      // Legacy entries have no account provenance and cannot be migrated.
      sessionStorage.removeItem('ip_cc_thread_v1');
      var saved = JSON.parse(sessionStorage.getItem(STORE) || 'null');
      if (!owner || (saved && saved.owner !== owner)) {
        sessionStorage.removeItem(STORE);
        return;
      }
      if (!saved || !Array.isArray(saved.log) || !saved.log.length) return;
      history = Array.isArray(saved.history) ? saved.history : [];
      dropIntro();
      saved.log.forEach(push);
      scrollDown();
    } catch (e) { /* corrupt entry: start fresh */ }
  }

  function measurePhoneTop() {
    var header = document.querySelector('body > header');
    var h = header && window.matchMedia('(max-width: 768px)').matches
      ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
    document.documentElement.style.setProperty('--cc-top', h + 'px');
  }

  function showCalendarState() {
    fetch('/calendar/connections', { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var state = document.getElementById('calendarState');
        var names = [];
        if (data.google) names.push('Google Calendar');
        if (data.outlook) names.push('Outlook');
        if (state) {
          state.dataset.connected = String(names.length > 0);
          state.textContent = names.length ? names.join(' · ') : 'IntelliPlan calendar';
          state.title = names.length
            ? 'Connected calendars for your study plan'
            : 'Plans stay in IntelliPlan until you connect an external calendar.';
          state.hidden = false;
        }
        var link = document.getElementById('outlookConnect');
        if (link && data.outlook_configured && !data.outlook) link.hidden = false;
      })
      .catch(function () {});
  }

  document.addEventListener('DOMContentLoaded', function () {
    thread = document.getElementById('chatThread');
    inner = document.getElementById('chatInner');
    input = document.getElementById('chatInput');
    send = document.getElementById('sendMessage');
    if (!thread || !inner || !input || !send) return;
    var host = document.querySelector('[data-chat-owner]');
    owner = host ? (host.getAttribute('data-chat-owner') || '') : '';

    document.getElementById('chatComposer').addEventListener('submit', function (e) {
      e.preventDefault();
      submit();
    });
    input.addEventListener('input', function () {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 180) + 'px';
      update();
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    });
    var guide = document.getElementById('commandGuide');
    function promptClick(e) {
      var b = e.target.closest('[data-prompt]');
      if (!b || sending || input.value.trim()) return;
      if (guide && guide.open) guide.close();
      if (b.hasAttribute('data-run-prompt')) {
        submit(b.dataset.prompt);
        return;
      }
      input.value = b.dataset.prompt;
      input.dispatchEvent(new Event('input'));
      input.focus();
    }
    inner.addEventListener('click', promptClick);
    if (guide) {
      document.getElementById('commandCapabilities').addEventListener('click', function () { guide.showModal(); });
      guide.addEventListener('click', promptClick);
    }
    var newChat = document.getElementById('newConversation');
    var intro = document.getElementById('chatIntro');
    newChat.addEventListener('click', function () {
      ++requestSerial;
      history = [];
      log = [];
      sending = false;
      try { sessionStorage.removeItem(STORE); } catch (e) {}
      inner.replaceChildren();
      if (intro) inner.appendChild(intro);
      newChat.hidden = true;
      input.value = '';
      input.style.height = 'auto';
      update();
      showUpcomingCoverage();
      input.focus({ preventScroll: true });
    });

    measurePhoneTop();
    window.addEventListener('resize', measurePhoneTop);
    restore();
    showCalendarState();
    showUpcomingCoverage();
    if (window.matchMedia('(pointer: fine)').matches) input.focus({ preventScroll: true });
  });
})();
