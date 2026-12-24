'use strict';

const assistant = window.studyAssistant;
const $ = id => document.getElementById(id);
const question = $('question');
const snapshot = $('snapshot');
const cropArea = $('crop-area');
const jpegPrefix = 'data:image/jpeg;base64,';
const conversation = $('conversation');
const sourceSelect = $('screen-source');
const studySection = document.querySelector('.session');
const agenda = $('today-agenda');
const agendaDate = new Intl.DateTimeFormat(undefined, {
  weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC',
});
const maxRecordingMs = 30_000;
let busy = false;
let recording = null;
let capturingScreen = false;
let clip = null;
let screenshot = null;
let fullScreenshot = null;
let assignment = null;
let assignmentDraft = null;
let assignmentMatch = null;
let crop = null;
let spokenReply = '';
const reader = attachLocalReader($('read-reply'), () => spokenReply, () => !busy && !recording && !crop);
let cropDrag = null;
let circling = false;
const guidance = {
  hint: 'Give me one small hint for the selected problem. Ask me a question that helps me take the next step, then wait. Do not reveal the answer.',
  check: 'Check the visible steps in my work. If a step is unclear, ask me about it. Point me to the first step that needs another look and let me correct it before continuing.',
  guide: 'Guide me through the selected problem one step at a time. Ask what I notice, give one hint, then wait for my attempt. Check my reasoning before moving on. Finish with a similar practice problem.',
};
let preparedPrompt = '';
let previousExplanation = '';
const comparePrompt = 'Check my next step against your previous explanation. Give one hint and wait for my correction.';
const cropHelp = $('crop-help').textContent;
let layout = 'compact';
let sessionView;
let suggestedQuestion;
let sessionBusy = false;
let sessionRefreshPending = false;
let sessionClock;
let agendaGeneration = 0;
let agendaLoading = false;
let agendaToday = '';
let agendaDay = '';
let requestedDay = '';
let reviewSelection;
let moveReady = false;
let fullNext = null;

function feedback(message = '', error = false, signIn = false) {
  $('status').textContent = message;
  $('status').dataset.error = String(error);
  $('sign-in').hidden = !signIn;
}

function escapeAction() {
  if (crop) return 'crop';
  if (recording) return 'recording';
  if (!$('assignment-picker').hidden && agenda.hidden) return busy ? 'wait' : 'assignment';
  if (!agenda.hidden) {
    if (sessionBusy) return 'wait';
    if (reviewSelection) return $('study-move').hidden ? 'review' : 'move';
    return 'agenda';
  }
  return 'close';
}

function updateEscapeHint() {
  const labels = { crop: 'Cancel selection', recording: 'Cancel recording', review: 'Cancel review', move: 'Cancel move',
    assignment: 'Cancel assignment selection', agenda: 'Back to Ask Plani',
    wait: 'Update in progress', close: 'Close' };
  $('escape-action').textContent = labels[escapeAction()];
}

function updateSharedMaterials() {
  $('shared-materials').disabled = $('open-assignments').disabled || sessionBusy || !agenda.hidden ||
    Boolean(clip || capturingScreen || reviewSelection);
}

function updateControls() {
  reader.update();
  const recordingNow = recording?.phase === 'recording';
  const captureMessage = recordingNow ? 'Microphone recording' :
    recording?.phase === 'opening' ? 'Opening microphone…' :
    recording ? 'Finishing recording…' :
    capturingScreen ? 'Capturing one screenshot…' : '';
  $('capture-status').hidden = !captureMessage;
  $('capture-status').dataset.recording = String(recordingNow);
  if ($('capture-message').textContent !== captureMessage) {
    $('capture-message').textContent = captureMessage;
    $('capture-announcement').textContent = captureMessage;
  }
  $('capture-countdown').hidden = !recordingNow;
  $('cancel-recording').hidden = !recording;
  updateEscapeHint();
  $('open-planner').hidden = sessionView?.kind === 'done' || sessionView?.kind === 'empty' ||
    (!agenda.hidden && !$('agenda-planner').hidden);
  const choosingAssignment = !$('assignment-picker').hidden;
  $('send').disabled = busy || choosingAssignment || Boolean(recording || crop) || !$('voice-edit').hidden || !question.value.trim();
  const reviewBusy = busy || choosingAssignment || Boolean(recording || crop || screenshot || clip);
  $('review-notes').disabled = $('review-due').disabled = reviewBusy;
  $('session-practice').disabled = $('review-goal').disabled = reviewBusy || sessionBusy;
  $('resume-chat').disabled = busy || Boolean(recording || assignment);
  $('mic').disabled = !recordingNow && (busy || Boolean(recording || crop || clip) ||
    !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder);
  $('screen').disabled = busy || choosingAssignment || Boolean(recording || crop || assignment) ||
    !navigator.mediaDevices?.getDisplayMedia;
  $('open-assignments').hidden = Boolean(assignment);
  $('open-assignments').disabled = busy || choosingAssignment || Boolean(recording || crop || screenshot) ||
    !$('source-picker').hidden;
  $('shared-materials').hidden = !sessionView?.sessionId || sessionView.managed ||
    sessionView.kind !== 'running' || Boolean(assignment) || choosingAssignment;
  updateSharedMaterials();
  $('browse-assignments').disabled = busy;
  $('assignment-options').disabled = busy;
  $('course-options').disabled = $('deadline-choice').disabled = busy || sessionBusy;
  $('quiz-deadline').disabled = $('read-deadline').disabled = busy || sessionBusy || !selectedDeadline();
  $('quiz-match').disabled = $('assignment-match').disabled = busy || sessionBusy;
  $('quiz-match').hidden = $('assignment-match').hidden = !assignmentMatch || Boolean($('assignment-options').value);
  $('choose-assignment').disabled = busy || !$('assignment-options').value;
  $('cancel-assignment').disabled = busy;
  $('remove-assignment').disabled = busy;
  $('assignment-materials').disabled = busy || Boolean(recording) || !assignment;
  $('assignment-practice').disabled = busy || Boolean(recording) || !assignment;
  $('mic').dataset.recording = String(recordingNow);
  $('mic-label').textContent = recordingNow ? 'Stop recording' : 'Record';
  $('capture').disabled = busy || Boolean(recording || crop) || !sourceSelect.value;
  $('transcribe').disabled = busy;
  updateVoiceEdit();
  updateCommand();
  $('cancel-source').disabled = busy;
  $('discard-voice').disabled = busy;
  $('remove-snapshot').disabled = busy;
  $('compare-step').disabled = busy;
  $('circle-problem').disabled = $('begin-crop').disabled = busy || Boolean(recording) || !snapshot.complete || !snapshot.naturalWidth;
  $('restore-snapshot').disabled = busy || !snapshot.complete;
  sourceSelect.disabled = busy;
  $('attachment').hidden = ['source-picker', 'snapshot-preview', 'voice-preview'].every(id => $(id).hidden);
  const needsRoom = Boolean(captureMessage || assignment) || choosingAssignment || !$('attachment').hidden ||
    $('empty-chat').hidden || !$('finish-confirmation').hidden || !agenda.hidden;
  const suggested = agenda.hidden && $('assignment-picker').classList.contains('suggested');
  const shortReview = !agenda.hidden && sessionView?.kind === 'reminder' && $('study-move').hidden;
  const nextLayout = crop ? 'crop' : shortReview ? 'reminder' : suggested ? 'compact' :
    needsRoom ? 'expanded' : sessionView?.managed ? 'session' : 'compact';
  if (layout !== nextLayout) {
    layout = nextLayout;
    assistant.layout(layout);
  }
}

async function run(action) {
  if (busy) return;
  reader.stop();
  busy = true;
  updateControls();
  try {
    await action();
  } catch {
    feedback('That action could not be completed. Try again.', true);
  } finally {
    busy = false;
    updateControls();
  }
}

function showProblem(result) {
  feedback(result.error, true, result.signIn);
}

function addPracticeActions(entry) {
  const container = document.createElement('div');
  container.className = 'conversation-starters practice-actions';

  const prompts = [
    { label: 'Hint', text: 'Can you give me a small hint about the next step?' },
    { label: 'Check my work', text: 'Check my reasoning one step at a time. Here is what I tried: ' },
    { label: 'Practice', text: 'Give me one similar practice problem with different details. Wait for my attempt before giving feedback.' }
  ];

  prompts.forEach(prompt => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiet';
    btn.textContent = prompt.label;

    btn.addEventListener('click', event => {
      if (!event.isTrusted || busy || recording || crop || screenshot || !$('assignment-picker').hidden) return;
      if (!question.value.trim()) {
        question.value = prompt.text;
        updateControls();
      } else feedback('Send or clear your draft before choosing a follow-up.');
      question.focus();
    });

    container.appendChild(btn);
  });

  entry.appendChild(container);
}

function addTurn(speaker, message, followUp = false) {
  reader.stop();
  spokenReply = speaker === 'Plani' ? message : '';
  reader.update();
  conversation.querySelector('.practice-actions')?.remove();
  const entry = document.createElement('article');
  entry.className = 'turn';
  entry.dataset.role = speaker === 'You' ? 'user' : 'assistant';
  const heading = document.createElement('h3');
  heading.textContent = speaker;
  const content = document.createElement('p');
  content.textContent = message;
  entry.append(heading, content);
  if (followUp) addPracticeActions(entry);
  $('empty-chat').hidden = true;
  conversation.append(entry);
  conversation.scrollTop = conversation.scrollHeight;
}

function showAssignment(value) {
  reader.stop();
  spokenReply = '';
  reader.update();
  previousExplanation = '';
  resetComparison();
  if (assignmentDraft && question.value === assignmentDraft) question.value = '';
  assignmentDraft = null;
  assignment = value;
  $('assignment-selected').hidden = !value;
  $('assignment-title').textContent = value?.title || '';
  $('assignment-details').textContent = value ? assignmentDetails(value) : '';
  if (value) $('send').setAttribute('aria-describedby', 'assignment-disclosure');
  else $('send').removeAttribute('aria-describedby');
  conversation.querySelectorAll('.turn').forEach(turn => turn.remove());
  $('empty-chat').hidden = false;
}

let deadlineChoices = [];

function renderCourseOptions(choices) {
  const fieldset = $('course-options');

  fieldset.replaceChildren();

  if (choices.length === 0) {
    fieldset.hidden = true;
    return;
  }

  fieldset.hidden = false;

  choices.forEach(choice => {
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'course-choice';
    input.value = choice.selection;

    const label = document.createElement('label');
    label.appendChild(input);

    const title = document.createElement('strong');
    title.textContent = choice.title;
    label.appendChild(title);

    const due = document.createElement('small');
    const reason = choice.unitLabel || (choice.topicMatch ? 'Related topic' : '');
    due.textContent = reason ? reason + ' · ' + choice.due : choice.due;
    label.appendChild(due);

    input.addEventListener('change', updateControls);
    fieldset.appendChild(label);
  });
}

function selectedDeadline() {
  return $('course-options').hidden ? $('deadline-choice').value :
    $('course-options').querySelector('input:checked')?.value;
}

function showDeadlinePicker(choices, courseChoices = []) {
  const picker = $('deadline-picker');
  const select = $('deadline-choice');

  renderCourseOptions(courseChoices);
  select.hidden = courseChoices.length > 0;
  deadlineChoices = select.hidden ? courseChoices : choices;
  picker.hidden = deadlineChoices.length === 0;
  select.replaceChildren();
  $('quiz-deadline').disabled = $('read-deadline').disabled = true;
  if (picker.hidden) return;
  if (select.hidden) {
    $('deadline-label').textContent = courseChoices.some(choice => choice.topicMatch)
      ? 'Suggested for this session' : 'Coming up in this course';
    return;
  }
  $('deadline-label').textContent = choices.length + ' Canvas assignments share this title';
  select.append(new Option('Choose a due date', ''));
  choices.forEach(choice => {
    const option = new Option(choice.label, choice.selection);
    select.append(option);
  });
}

function fillAssignmentOptions(select, assignments, sessionView, targetId) {
  const currentSelection = sessionView?.kind === 'next' ? 'Matches your next block' : 'Matches your session';

  const { matches, others, match, part, byDate, choices, courseChoices } =
    groupCanvasAssignments(assignments, sessionView, new Date().toISOString().slice(0, 10));
  showDeadlinePicker(targetId ? choices : [], targetId ? courseChoices : []);
  assignmentMatch = match;
  $('assignment-match-title').textContent = match?.title || '';
  const due = byDate ? 'Due ' + new Date(match.dueDate).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', timeZone: 'UTC',
  }) : '';
  $('assignment-match-action').textContent = ['Read Canvas materials', part, due].filter(Boolean).join(' · ');

  const placeholder = new Option('Select an assignment', '');
  select.replaceChildren(placeholder);

  const addGroup = (title, items) => {
    if (items.length === 0) return;
    const group = title ? document.createElement('optgroup') : select;
    if (title) group.label = title;
    items.forEach(item => {
      const opt = new Option(item.title + ' · ' + assignmentDetails(item), item.selection);
      group.appendChild(opt);
    });
    if (title) select.appendChild(group);
  };

  addGroup(currentSelection, matches);
  addGroup(matches.length ? 'Other assignments' : '', others);
  return matches.length;
}

function assignmentDetails(item) {
  const deadline = item.dueDate && new Date(item.dueDate + 'T00:00:00Z');
  const due = deadline && !Number.isNaN(deadline.getTime()) ? 'Due ' + agendaDate.format(deadline) : 'No due date';
  return [item.course, due].filter(Boolean).join(' · ');
}

function clearAssignmentMatch() {
  showDeadlinePicker([]);
  $('assignment-picker').classList.remove('suggested');
  assignmentMatch = null;
  $('assignment-match-title').textContent = '';
  $('quiz-match').hidden = $('assignment-match').hidden = true;
}

function closeAssignmentPicker() {
  clearAssignmentMatch();
  $('assignment-options').replaceChildren();
  $('assignment-picker').hidden = true;
  $('open-assignments').setAttribute('aria-expanded', 'false');
  feedback();
  updateControls();
}

function studyStatus(message = '', error = false) {
  $('study-status').textContent = message;
  $('study-status').hidden = !message;
  $('study-status').dataset.error = String(error);
}

const moveFields = {
  previous: 'date', next: 'date', earlier: 'time', later: 'time', shorter: 'duration', longer: 'duration',
};

function moveShortcut(action, parse = studyMoveShortcut) {
  if (!reviewSelection || sessionBusy) return null;
  const date = $('study-move-date');
  const extended = reviewSelection.canChangeDateDuration;
  return parse(action, {
    date: date.value, time: $('study-move-time').value,
    minutes: extended ? Number($('study-move-duration').value) : reviewSelection.minutes,
  }, { extended, minDate: date.min, maxDate: date.max });
}

function refreshMovePhrase(pendingPhrase, extendedMove) {
  const input = $('move-phrase');
  const hint = $('move-phrase-hint');
  hint.hidden = sessionBusy || moveReady;

  if (hint.hidden) return;

  if (!pendingPhrase) {
    const platformText = navigator.platform.startsWith('Win')
      ? 'Type a change or press Win + H to dictate.'
      : 'Type a change or use system dictation.';
    hint.textContent = platformText;
    return;
  }

  const draft = moveShortcut(input.value, parseStudyMove);

  if (!draft) {
    hint.textContent = extendedMove
      ? 'Try "next Monday at 4 PM" or "15 minutes later".'
      : 'Try "15 minutes later" or "at five PM".';
  } else {
    const parts = [
      extendedMove ? new Date(draft.date).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) + ' ' + draft.date : '',
      draft.time,
      draft.minutes + ' min'
    ].filter(Boolean);
    hint.textContent = 'Preview · ' + parts.join(' · ');
  }
}

function updateStudyControls() {
  updateSharedMaterials();
  $('session-practice').disabled = $('review-goal').disabled = sessionBusy || $('review-notes').disabled;
  $('offer-canvas').disabled = sessionBusy;
  $('quiz-match').disabled = $('assignment-match').disabled = busy || sessionBusy;
  studySection.setAttribute('aria-busy', String(sessionBusy));
  for (const id of ['refresh-session', 'retry-session', 'start-study', 'open-active', 'pause-study',
    'finish-study', 'complete-study', 'end-study', 'cancel-finish', 'study-sign-in', 'open-study-planner',
    'start-reviewed-study', 'open-reviewed-study', 'cancel-study-review', 'begin-study-move', 'quick-study-opening',
    'study-move-time', 'move-phrase', 'cancel-study-move']) {
    $(id).disabled = sessionBusy;
  }
  const startTime = $('study-move-time');
  const date = $('study-move-date');
  const duration = $('study-move-duration');
  const extendedMove = Boolean(reviewSelection?.canChangeDateDuration);
  const changed = reviewSelection && (startTime.value !== reviewSelection.startTime ||
    (extendedMove && (date.value !== reviewSelection.date || Number(duration.value) !== reviewSelection.minutes)));
  date.disabled = duration.disabled = sessionBusy || !extendedMove;
  for (const [action, field] of Object.entries(moveFields)) {
    const button = $('move-' + action);
    button.hidden = !extendedMove && field !== 'time';
    const proposed = moveShortcut(action);
    button.disabled = !proposed;
    if (field === 'duration') {
      const change = proposed ? Math.abs(proposed.minutes - Number(duration.value)) : 10;
      button.textContent = (action === 'shorter' ? '−' : '+') + change + 'm';
      button.setAttribute('aria-label', (action === 'shorter' ? 'Shorten' : 'Extend') +
        (proposed ? ' to ' + proposed.minutes + ' minutes' : ' session'));
    }
  }
  const pendingPhrase = Boolean($('move-phrase').value.trim());
  refreshMovePhrase(pendingPhrase, extendedMove);
  $('apply-phrase').disabled = sessionBusy || !pendingPhrase;
  $('move-phrase').placeholder = extendedMove ? 'Next Monday at 5pm for 30 min' : '5pm or 15 min later';
  const invalid = sessionBusy || pendingPhrase || !startTime.validity.valid ||
    (extendedMove && (!date.validity.valid || !duration.validity.valid));
  $('preview-study-move').disabled = invalid || !changed;
  $('find-study-opening').hidden = !reviewSelection?.canFindOpening || Boolean(fullNext);
  $('find-earlier').hidden = !reviewSelection?.canFindEarlier || Boolean(fullNext);
  $('find-earlier').disabled = invalid || !reviewSelection?.canFindEarlier;
  $('find-full-next').hidden = !fullNext;
  $('find-full-next').disabled = !fullNext || sessionBusy || !moveReady;
  $('find-study-opening').disabled = invalid || !reviewSelection?.canFindOpening;
  $('confirm-study-move').disabled = sessionBusy || !moveReady;
  $('preview-study-move').hidden = moveReady;
  $('confirm-study-move').hidden = !moveReady;
  $('start-study').hidden = Boolean(reviewSelection) || !sessionView?.canStart;
  $('open-active').hidden = Boolean(reviewSelection) ||
    !['running', 'paused', 'next'].includes(sessionView?.kind);
  agenda.setAttribute('aria-busy', String(agendaLoading));
  syncAgendaNav();
  $('show-agenda').disabled = !agenda.hidden && sessionBusy;
  for (const id of ['agenda-refresh', 'agenda-retry']) {
    $(id).disabled = agendaLoading || sessionBusy;
  }
  $('agenda-refresh').hidden = Boolean(reviewSelection) ||
    !$('agenda-retry').hidden || !$('agenda-sign-in').hidden;
  $('agenda-browse').hidden = !agendaToday || agendaLoading || $('agenda-refresh').hidden;
  $('agenda-browse').disabled = sessionBusy;
  updateCommand();
  for (const review of $('agenda-items').querySelectorAll('button')) review.disabled = sessionBusy;
  updateEscapeHint();
}

function displayTime(seconds) {
  const parts = [Math.floor(seconds / 60), seconds % 60];
  return parts.map(part => String(part).padStart(2, '0')).join(':');
}

function agendaStatus(message) {
  $('agenda-status').textContent = message;
  $('agenda-status').hidden = !message;
}

function resetAgenda() {
  $('agenda-items').replaceChildren();
  for (const id of ['agenda-items', 'agenda-retry', 'agenda-sign-in', 'agenda-planner']) $(id).hidden = true;
  agendaStatus('');
  resetStudyReview();
}

function resetStudyReview() {
  reviewSelection = null;
  $('study-review').hidden = true;
  resetMove();
  $('agenda-items').hidden = !$('agenda-items').childElementCount;
  updateStudyControls();
}

async function reviewAgenda(item, trigger) {
  const generation = agendaGeneration;
  const result = await studyAction(() => assistant.reviewStudy(item.review));
  if (!result?.review || generation !== agendaGeneration) return;
  const { title, course, minutes, time, canStart, moveZone, date, startTime = '', canChangeDateDuration } = result.review;
  const extendedMove = canChangeDateDuration === true && /^\d{4}-\d{2}-\d{2}$/.test(date || '') &&
    Number.isInteger(minutes);
  reviewSelection = { token: item.review, trigger, canChangeDateDuration: extendedMove, date, minutes, startTime,
    canFindEarlier: extendedMove && result.review.canFindEarlier === true,
    canFindOpening: extendedMove && result.review.canFindOpening === true };
  $('study-review-title').textContent = title;
  $('study-review-info').textContent = [course, minutes + ' min', time].filter(Boolean).join(' · ');
  $('start-reviewed-study').hidden = !canStart;
  $('offer-materials').hidden = !canStart || Boolean(assignment) || $('open-assignments').disabled;
  $('offer-canvas').checked = false;
  $('study-review-heading').textContent = item.fromOffer ? 'Starting soon' : 'Review study session';
  $('begin-study-move').hidden = !moveZone;
  $('quick-study-opening').hidden = !moveZone || !reviewSelection.canFindOpening || !startTime;
  $('study-move-zone').textContent = moveZone ? 'Planner time zone ' + moveZone : '';
  $('study-move-date-field').hidden = $('study-move-duration-field').hidden = !extendedMove;
  $('preview-study-move').textContent = extendedMove ? 'Review changes' : 'Check time';
  $('study-move-scope').textContent = reviewSelection.canFindEarlier ?
    'Search at least 15 minutes earlier or later. Earlier keeps the full length. Later can suggest a shorter session or the next day.' :
    reviewSelection.canFindOpening ?
    'Search 15+ minutes later, then try a shorter slot. If needed, check the full length next day, including mornings from 8 AM.' : extendedMove ?
    'Choose a day and a length from 5 to 300 minutes. Check the time before saving.' :
    'Keeps the session length. Open Planner to choose another day.';
  if (extendedMove) {
    const limit = new Date(agendaToday + 'T00:00:00Z');
    limit.setUTCDate(limit.getUTCDate() + 366);
    $('study-move-date').min = agendaToday;
    $('study-move-date').max = limit.toISOString().slice(0, 10);
    $('study-move-date').value = date;
    $('study-move-duration').value = String(minutes);
  }
  $('study-move-time').value = startTime;
  $('agenda-items').hidden = true;
  $('study-review').hidden = false;
  updateStudyControls();
  $('study-review-heading').focus();
}

function cancelStudyReview() {
  const trigger = reviewSelection?.trigger;
  assistant.cancelReview();
  resetStudyReview();
  trigger?.focus();
}

function moveStatus(message = '', confirmable = false) {
  fullNext = null;
  moveReady = confirmable;
  $('study-move-status').textContent = message;
  $('study-move-status').hidden = !message;
  updateStudyControls();
}

function resetMove() {
  $('study-move').hidden = true;
  $('study-review-actions').hidden = false;
  moveStatus();
}

function cancelMove() {
  if (!reviewSelection) return;
  assistant.cancelMove(reviewSelection.token);
  resetMove();
  updateControls();
  $('begin-study-move').focus();
}

function shiftAgendaDay(day, n) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

function syncAgendaNav() {
  const nav = $('agenda-nav');
  nav.hidden = !agendaToday || Boolean(reviewSelection) || !$('agenda-sign-in').hidden;
  if (nav.hidden) return;
  const input = $('agenda-day');
  const disabled = agendaLoading || sessionBusy;
  input.min = agendaToday;
  input.max = shiftAgendaDay(agendaToday, 366);
  input.value = agendaDay;
  input.disabled = disabled;
  $('agenda-prev').disabled = disabled || agendaDay <= agendaToday;
  $('agenda-today').disabled = disabled || agendaDay === agendaToday;
  $('agenda-next').disabled = disabled || agendaDay >= input.max;
}

function navigateAgenda(event, day) {
  if (!event.isTrusted || agendaLoading || sessionBusy || reviewSelection || agenda.hidden || !agendaToday) return;
  if (!day || day < agendaToday || day > shiftAgendaDay(agendaToday, 366)) {
    syncAgendaNav();
    return;
  }
  loadAgenda({ day: day === agendaToday ? '' : day, focusHeading: true });
}

$('agenda-day').addEventListener('change', event => navigateAgenda(event, event.target.value));
$('agenda-today').addEventListener('click', event => navigateAgenda(event, agendaToday));
for (const [id, offset] of [['agenda-prev', -1], ['agenda-next', 1]]) {
  $(id).addEventListener('click', event => {
    if (agendaDay) navigateAgenda(event, shiftAgendaDay(agendaDay, offset));
  });
}

function showAgenda(result) {
  if (result.error) {
    agendaStatus(result.signIn ? 'Sign in to see your schedule.' : result.error);
    $('agenda-retry').hidden = Boolean(result.signIn);
    $('agenda-sign-in').hidden = !result.signIn;
    return;
  }
  agendaToday = result.today;
  agendaDay = result.date;
  const date = new Date(result.date + 'T00:00:00Z');
  if (!Number.isNaN(date.getTime())) $('agenda-date').textContent = agendaDate.format(date);
  let offered;
  const rows = result.items.map(item => {
    const row = document.createElement('li');
    const title = document.createElement('strong');
    const timing = document.createElement('span');
    title.textContent = item.title;
    timing.textContent = item.when + (item.done ? ' · Completed' : '');
    row.append(title, timing);
    if (typeof item.review === 'string') {
      const review = document.createElement('button');
      review.type = 'button';
      review.className = 'quiet agenda-review';
      review.textContent = 'Review session';
      review.setAttribute('aria-label', 'Review session for ' + item.title);
      review.addEventListener('click', event => {
        if (event.isTrusted) reviewAgenda(item, review);
      });
      if (item.fromOffer) offered = { item, trigger: review };
      row.append(review);
    }
    if (typeof item.calendarInterval === 'string') {
      const find = document.createElement('button');
      find.type = 'button';
      find.className = 'quiet agenda-calendar-edit';
      find.textContent = 'Find event to edit';
      find.setAttribute('aria-label', 'Find a calendar event to edit during ' + item.when);
      find.addEventListener('click', event => openEventEditor(event, item.calendarInterval));
      row.append(find);
    }
    return row;
  });
  $('agenda-items').replaceChildren(...rows);
  $('agenda-items').hidden = !rows.length;
  $('agenda-planner').hidden = !result.more;
  agendaStatus(result.incomplete ? 'Some connected calendars could not refresh.' :
    rows.length ? '' : agendaDay === agendaToday ? 'Nothing scheduled for today.' : 'Nothing scheduled for this day.');
  return offered;
}

$('agenda-browse').addEventListener('click', event => openEventEditor(event));

async function openEventEditor(event, interval) {
  const button = event.currentTarget;
  const unavailable = () => !button.isConnected || button.hidden || button.disabled || agenda.hidden;
  if (!event.isTrusted || unavailable() || !await confirmCalendarHandoff('calendar') || unavailable()) return;
  try {
    const result = interval ? await assistant.findCalendarEvent(interval) : await assistant.browseCalendar();
    if (result?.error && !agenda.hidden) agendaStatus(result.error);
  } catch {
    if (!agenda.hidden) agendaStatus('Could not open the calendar editor.');
  }
}

function confirmCalendarHandoff(destination) {
  if (busy || recording || capturingScreen || crop || sessionBusy) {
    const message = recording ? 'Finish recording before leaving Plani.' : 'Finish the current action before leaving Plani.';
    if (agenda.hidden) feedback(message);
    else agendaStatus(message);
    return Promise.resolve(false);
  }
  if (!question.value.trim() && !screenshot && !clip && !assignment) {
    return Promise.resolve(true);
  }

  const controller = new AbortController();
  const dialog = document.getElementById('calendar-warning');
  const keepButton = document.getElementById('calendar-keep');
  const discardButton = document.getElementById('calendar-discard');

  if (dialog.open) return Promise.resolve(false);
  discardButton.textContent = 'Discard and open ' + destination;
  return new Promise((resolve) => {
    const options = { signal: controller.signal };

    const cleanup = () => {
      controller.abort();
      dialog.close();
    };

    keepButton.addEventListener('click', event => {
      if (!event.isTrusted) return;
      cleanup();
      if (!agenda.hidden) setAgendaOpen(false);
      question.focus();
      resolve(false);
    }, options);
    discardButton.addEventListener('click', event => {
      if (!event.isTrusted || !dialog.open || !document.hasFocus()) return;
      cleanup();
      resolve(true);
    }, options);
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      controller.abort();
      resolve(false);
    }, options);
    dialog.showModal();
    keepButton.focus();
  });
}

async function loadAgenda({ focusHeading = false, day = requestedDay } = {}) {
  requestedDay = day;
  if (agendaToday) {
    agendaDay = day || agendaToday;
    $('agenda-date').textContent = agendaDate.format(new Date(agendaDay + 'T00:00:00Z'));
  }
  const generation = ++agendaGeneration;
  agendaLoading = true;
  if (focusHeading) $('agenda-date').focus();
  resetAgenda();
  agendaStatus(day ? 'Loading schedule…' : 'Loading today’s schedule…');
  try {
    const result = await assistant.agenda(day);
    if (generation !== agendaGeneration) return;
    const offered = showAgenda(result);
    if (offered) {
      requestedDay = result.date === result.today ? '' : result.date;
      await reviewAgenda(offered.item, offered.trigger);
    }
  } catch {
    if (generation === agendaGeneration) showAgenda({ error: 'Could not load the schedule.' });
  } finally {
    if (generation === agendaGeneration) {
      agendaLoading = false;
      updateStudyControls();
      updateControls();
    }
  }
}

function setAgendaOpen(open) {
  if (open) reader.stop();
  agenda.hidden = !open;
  $('tutor-panel').hidden = open;
  $('show-agenda').setAttribute('aria-expanded', String(open));
  if (open) {
    loadAgenda({ focusHeading: true });
  } else {
    agendaGeneration++;
    agendaToday = agendaDay = requestedDay = '';
    agendaLoading = false;
    assistant.closeAgenda();
    $('agenda-date').textContent = 'Today’s schedule';
    resetAgenda();
    $('show-agenda').focus();
    if (sessionView?.kind === 'reminder') void refreshPlan();
  }
  updateControls();
}

let dueRequest = 0;
let dueCheckedAt;
function clearDueCount() {
  dueRequest++;
  $('review-due').hidden = true;
  $('review-due-label').textContent = '';
}

async function refreshDueCount() {
  if (!sessionView || sessionView.signIn || sessionView.error || document.hidden || $('recall').open) return;
  const startedAt = Date.now();
  const request = ++dueRequest;
  const count = await assistant.dueCount().catch(() => null);
  if (request !== dueRequest) return;
  const valid = Number.isInteger(count) && count >= 0 && count <= 24;
  dueCheckedAt = valid ? startedAt : undefined;
  if (!valid || count === 0) return clearDueCount();
  $('review-due-label').textContent = count === 1 ? '1 card due' : count + ' cards due';
  $('review-due').hidden = false;
}

function showSession(plan) {
  if ((assignmentMatch || deadlineChoices.length) && ['sessionId', 'title', 'course', 'kind', 'date', 'time', 'dueDate'].some(key =>
    plan[key] !== sessionView?.[key])) clearAssignmentMatch();
  if (suggestedQuestion &&
      (plan.sessionId !== suggestedQuestion.sessionId || plan.title !== suggestedQuestion.title)) {
    if (question.value === suggestedQuestion.draft) {
      question.value = '';
      feedback(plan.error ? 'The active session could not be confirmed. Refresh Active Study and try again.' :
        'The active session changed. Choose a starter again or write a question.');
    }
    suggestedQuestion = null;
  }
  sessionView = plan;
  if (plan.error || plan.signIn) clearDueCount();
  studySection.dataset.state = plan.signIn ? 'signed-out' : plan.error ? 'error' : plan.kind;
  const sessionStates = { running: 'In progress', paused: 'Paused', next: 'Up next' };
  const active = plan.kind === 'running' || plan.kind === 'paused';
  const needsPlan = plan.kind === 'done' || plan.kind === 'empty';
  const retry = Boolean(plan.error && !plan.signIn);
  $('session-label').textContent = sessionStates[plan.kind] || 'Active Study';
  const fallback = plan.signIn ? 'Sign in to see your study plan' :
    retry ? 'Could not load your study plan' :
    plan.kind === 'done' ? 'Plan complete' : 'No session scheduled';
  $('session-title').textContent = plan.title || fallback;
  const minutes = Number.isInteger(plan.minutes) && plan.minutes > 0 ? plan.minutes + ' min' : '';
  const metadata = retry ? plan.error : [plan.course, minutes, plan.date, plan.time].filter(Boolean).join(' · ');
  $('session-info').textContent = metadata;
  $('session-info').hidden = !metadata;
  $('study-controls').hidden = !plan.managed;
  $('study-sign-in').hidden = !plan.signIn;
  $('open-study-planner').hidden = !needsPlan;
  const activeButton = $('open-active');
  const opensFullSession = !plan.canStart && !plan.managed;
  activeButton.textContent = active ? 'Open session' : 'Open Active Study';
  activeButton.classList.toggle('quiet', !opensFullSession);
  activeButton.classList.toggle('primary', opensFullSession);
  $('refresh-session').hidden = Boolean(plan.error || plan.signIn);
  $('retry-session').hidden = !retry;
  $('finish-confirmation').hidden = true;
  $('pause-study').textContent = plan.kind === 'paused' ? 'Resume' : 'Pause';
  updateControls();
  const timer = $('session-timer');
  timer.hidden = !active;
  clearInterval(sessionClock);
  const practice = sessionPractice(plan);
  $('session-practice').hidden = !practice;
  $('practice-label').textContent = practice?.label || '';
  $('review-goal').hidden = true;
  if (!active) return;
  const anchor = performance.now();
  timer.title = plan.managed ? 'Desktop study timer' : 'Last saved study time from your account';
  const tick = () => {
    const elapsed = plan.kind === 'running' && plan.managed
      ? Math.floor((performance.now() - anchor) / 1000) : 0;
    const total = (plan.seconds || 0) + elapsed;
    timer.textContent = displayTime(total);
    if ($('review-goal').hidden && goalReached(plan, total)) {
      $('session-label').textContent = plan.kind === 'paused' ? 'Goal reached · Paused' : 'Goal reached';
      $('review-goal').hidden = false;
      $('session-practice').hidden = true;
    }
    if (!plan.managed) {
      const saved = document.createElement('span');
      saved.textContent = ' saved';
      timer.append(saved);
    }
  };
  tick();
  if (plan.kind === 'running' && plan.managed) sessionClock = setInterval(tick, 1000);
}

async function refreshPlan() {
  if (sessionBusy) return;
  sessionRefreshPending = false;
  sessionBusy = true;
  updateStudyControls();
  try {
    showSession(await assistant.plan());
    if (sessionView?.kind === 'reminder') setAgendaOpen(true);
    else void refreshDueCount();
  } catch {
    showSession({ error: 'Could not check your plan.' });
  } finally {
    sessionBusy = false;
    updateStudyControls();
    if (sessionRefreshPending) void refreshPlan();
    else prepareSessionMaterials();
  }
}

function prepareSessionMaterials() {
  if (!(sessionView?.prepareCanvas || sessionView?.prepareShared) || !canRefreshSession() || !document.hasFocus() ||
      question.value.trim() || assignment || $('empty-chat').hidden) return;
  if (sessionView.prepareShared) {
    sessionView = { ...sessionView, prepareShared: false };
    void openAssignments({ shared: sessionView, automatic: true });
    return;
  }
  sessionView = { ...sessionView, prepareCanvas: false };
  void openAssignments({ scheduledId: sessionView.sessionId });
}

async function studyAction(action) {
  if (sessionBusy) return;
  sessionBusy = true;
  updateStudyControls();
  studyStatus();
  let result;
  try {
    result = await action();
    if (result.view) showSession(result.view);
    if (result.signIn) showSession(result);
    if (!result.signIn && (result.notice || result.error)) studyStatus(result.notice || result.error, Boolean(result.error));
  } catch {
    studyStatus('Could not update the study session. Try Refresh.', true);
  } finally {
    sessionBusy = false;
    updateStudyControls();
  }
  if (result?.refreshAgenda && !agenda.hidden) loadAgenda();
  if (result?.refresh || sessionRefreshPending) await refreshPlan();
  return result;
}

function resetComparison() {
  if (preparedPrompt === comparePrompt) clearWalkthrough();
  $('compare-step').checked = false;
  $('comparison').hidden = true;
  $('compare-excerpt').title = $('compare-excerpt').textContent = '';
}

$('compare-step').addEventListener('change', event => {
  if (!event.isTrusted || !screenshot || !previousExplanation) return;
  if (event.target.checked && !question.value.trim()) {
    question.value = preparedPrompt = comparePrompt;
  } else if (!event.target.checked && preparedPrompt === comparePrompt) {
    clearWalkthrough();
  }
  updateControls();
});

function showScreenshot(dataUrl) {
  screenshot = dataUrl.slice(jpegPrefix.length);
  snapshot.src = dataUrl;
  if (previousExplanation) {
    $('comparison').hidden = false;
    $('compare-excerpt').textContent = previousExplanation.length > 100
      ? previousExplanation.slice(0, 100) + '…' : previousExplanation;
    $('compare-excerpt').title = previousExplanation;
  }
  $('snapshot-preview').hidden = false;
  $('restore-snapshot').hidden = dataUrl === fullScreenshot;
  $('snapshot-dimensions').textContent = '';
  updateControls();
}

function clearWalkthrough() {
  if (preparedPrompt && question.value === preparedPrompt) question.value = '';
  preparedPrompt = '';
}
function removeScreenshot() {
  resetComparison();
  clearWalkthrough();
  screenshot = null;
  fullScreenshot = null;
  snapshot.removeAttribute('src');
  $('snapshot-preview').hidden = true;
  $('snapshot-dimensions').textContent = '';
  updateControls();
}

function showImageSize(width, height, selection = false) {
  $('snapshot-dimensions').textContent = width && height
    ? (selection ? 'Selected area: ' : 'Image: ') + width + ' × ' + height + ' px'
    : 'Drag to select a larger area.';
}

function cropSize() {
  const { naturalWidth: width, naturalHeight: height } = snapshot;
  const x = Math.round(crop.left * width / 100);
  const y = Math.round(crop.top * height / 100);
  return {
    x, y,
    width: Math.round(crop.right * width / 100) - x,
    height: Math.round(crop.bottom * height / 100) - y,
  };
}

function updateCrop() {
  const { left, top, right, bottom } = crop;
  const box = $('crop-box');
  box.setAttribute('x', left);
  box.setAttribute('y', top);
  box.setAttribute('width', right - left);
  box.setAttribute('height', bottom - top);
  $('crop-mask').setAttribute('d', 'M0 0H100V100H0Z M' + left + ' ' + top +
    'H' + right + 'V' + bottom + 'H' + left + 'Z');
  const { width, height } = cropSize();
  $('apply-crop').disabled = width < 1 || height < 1 ||
    (width === snapshot.naturalWidth && height === snapshot.naturalHeight);
  const corners = $('crop-corners');
  corners.setAttribute('d', $('apply-crop').disabled ? '' :
    [left, right].flatMap(x => [top, bottom].map(y => 'M' + x + ' ' + y + 'h0')).join(' '));
  showImageSize(width, height, true);
}

function setCropMode(enabled, circle = false) {
  circling = enabled && circle;
  document.body.classList.toggle('cropping', enabled);
  $('selection-heading').hidden = !enabled;
  $('selection-title').textContent = circling ? 'Circle a problem' : 'Select an area';
  $('selection-goal').hidden = !circling || Boolean(question.value.trim() && !preparedPrompt);
  if (circling) {
    const selected = Object.keys(guidance).find(key => guidance[key] === preparedPrompt);
    $('composer').elements.guidance.value = selected || 'guide';
  }
  $('problem-loop').removeAttribute('points');
  $('crop-help').textContent = circling
    ? 'Circle one problem. Drag inside to move or drag corners to resize. Arrow keys adjust its start, Shift + arrows adjust its end.'
    : cropHelp;
  if (enabled) $('crop-help').textContent += navigator.platform.startsWith('Mac')
    ? ' Hold ⌘ for single pixels.' : ' Hold Ctrl for single pixels.';
  $('apply-crop').textContent = circling ? 'Use selected area' : 'Apply crop';
  crop = enabled ? { left: 0, top: 0, right: 100, bottom: 100 } : null;
  cropDrag = null;
  for (const id of ['crop-area', 'crop-help', 'crop-actions']) $(id).hidden = !enabled;
  $('snapshot-actions').hidden = enabled;
  cropArea.style.cursor = '';
  if (enabled) updateCrop();
  else showImageSize(snapshot.naturalWidth, snapshot.naturalHeight);
  updateControls();
}

function positionInImage(event) {
  const box = cropArea.getBoundingClientRect();
  return {
    x: Math.round(Math.max(0, Math.min(100, 100 * (event.clientX - box.left) / box.width))),
    y: Math.round(Math.max(0, Math.min(100, 100 * (event.clientY - box.top) / box.height))),
  };
}

snapshot.addEventListener('load', () => {
  if (crop) updateCrop();
  else showImageSize(snapshot.naturalWidth, snapshot.naturalHeight);
  updateControls();
});

$('circle-problem').addEventListener('click', event => {
  if (!event.isTrusted) return;
  setCropMode(true, true);
  feedback('Your image stays here until you send it.');
  cropArea.focus();
});

$('begin-crop').addEventListener('click', event => {
  if (!event.isTrusted) return;
  setCropMode(true);
  feedback('Select the part of the screenshot you want to send.');
  cropArea.focus({ preventScroll: true });
});

cropArea.addEventListener('pointerdown', event => {
  if (!crop || cropDrag || !event.isPrimary || event.button !== 0) return;
  cropDrag = { id: event.pointerId, start: positionInImage(event), previous: crop };
  if (!$('apply-crop').disabled) {
    cropDrag.handle = cropHandle(crop, cropDrag.start, cropArea.getBoundingClientRect());
  }
  if (circling && !cropDrag.handle) {
    cropDrag.points = [cropDrag.start];
    $('apply-crop').disabled = true;
  }
  cropArea.setPointerCapture(event.pointerId);
});
cropArea.addEventListener('pointermove', event => {
  if (crop && !cropDrag) {
    const handle = $('apply-crop').disabled ? null : cropHandle(crop, positionInImage(event), cropArea.getBoundingClientRect());
    cropArea.style.cursor = cropCursor(handle);
    return;
  }
  if (event.pointerId !== cropDrag?.id) return;
  const end = positionInImage(event);
  if (cropDrag.handle) {
    crop = dragCrop(cropDrag.previous, cropDrag.handle, cropDrag.start, end);
    updateCrop();
    return;
  }
  if (circling) {
    const points = cropDrag.points;
    const last = points.at(-1);
    if (points.length < 1024 && (end.x !== last.x || end.y !== last.y)) {
      points.push(end);
      $('problem-loop').setAttribute('points', points.map(p => p.x + ',' + p.y).join(' '));
    }
    return;
  }
  const start = cropDrag.start;
  crop = {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    right: Math.max(start.x, end.x),
    bottom: Math.max(start.y, end.y),
  };
  updateCrop();
});
cropArea.addEventListener('pointerup', event => {
  if (event.pointerId !== cropDrag?.id) return;
  if (cropDrag.handle) {
    crop = dragCrop(cropDrag.previous, cropDrag.handle, cropDrag.start, positionInImage(event));
  }
  if (!circling || cropDrag.handle) {
    if (crop.left === crop.right || crop.top === crop.bottom) crop = cropDrag.previous;
    cropDrag = null;
    updateCrop();
    return;
  }
  const selected = circleBounds([...cropDrag.points, positionInImage(event)]);
  $('problem-loop').removeAttribute('points');
  crop = selected || { left: 0, top: 0, right: 100, bottom: 100 };
  cropDrag = null;
  updateCrop();
  feedback(selected ? 'Only the highlighted rectangle will be attached.' : 'Draw a complete loop around the problem and try again.', !selected);
});
function cancelCropDrag(event) {
  if (event.pointerId !== cropDrag?.id) return;
  $('problem-loop').removeAttribute('points');
  crop = cropDrag.previous;
  cropDrag = null;
  updateCrop();
}
cropArea.addEventListener('lostpointercapture', cancelCropDrag);
cropArea.addEventListener('pointercancel', cancelCropDrag);
cropArea.addEventListener('keydown', event => {
  const direction = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[event.key];
  if (!crop || cropDrag || !direction) return;
  event.preventDefault();
  const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
  const start = horizontal ? 'left' : 'top';
  const end = horizontal ? 'right' : 'bottom';
  const dimension = horizontal ? snapshot.naturalWidth : snapshot.naturalHeight;
  const delta = direction * (event.ctrlKey || event.metaKey ? 1 : Math.max(1, Math.round(dimension * .02)));
  const first = Math.round(crop[start] * dimension / 100);
  const last = Math.round(crop[end] * dimension / 100);
  if (event.shiftKey) crop[end] = Math.min(dimension, Math.max(first + 1, last + delta)) * 100 / dimension;
  else crop[start] = Math.max(0, Math.min(last - 1, first + delta)) * 100 / dimension;
  updateCrop();
});

$('apply-crop').addEventListener('click', event => {
  if (!event.isTrusted || !crop || cropDrag) return;
  const { x, y, width, height } = cropSize();
  if (!width || !height) return;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(snapshot, x, y, width, height, 0, 0, width, height);
  if (circling && (!question.value.trim() || question.value === preparedPrompt)) {
    preparedPrompt = guidance[$('composer').elements.guidance.value] || guidance.guide;
    question.value = preparedPrompt;
  }
  setCropMode(false);
  showScreenshot(canvas.toDataURL('image/jpeg', .82));
  feedback(preparedPrompt ? 'Review the image and edit your question before sending.' :
    'Crop applied. Review the screenshot before sending.');
  question.focus();
});

function cancelCrop() {
  const trigger = circling ? 'circle-problem' : 'begin-crop';
  setCropMode(false);
  feedback('Review the screenshot before sending.');
  $(trigger).focus();
}
$('cancel-crop').addEventListener('click', cancelCrop);

$('restore-snapshot').addEventListener('click', () => {
  clearWalkthrough();
  showScreenshot(fullScreenshot);
  feedback('Full screenshot restored. Review it before sending.');
  question.focus();
});

function availableCommand() {
  if (busy || sessionBusy || recording || clip || screenshot || crop || assignment || capturingScreen ||
      !agenda.hidden || !$('finish-confirmation').hidden || !$('assignment-picker').hidden ||
      !$('source-picker').hidden) return null;
  const action = studyCommand(question.value);
  if (action === 'agenda') return { action, label: 'Open Agenda' };
  const plan = sessionView;
  if (!plan?.title) return null;
  if (action === 'start' && plan.canStart) return { action, label: 'Start · ' + plan.title };
  if (plan.managed && action === 'pause' && plan.kind === 'running') return { action, label: 'Pause · ' + plan.title };
  if (plan.managed && action === 'resume' && plan.kind === 'paused') return { action, label: 'Resume · ' + plan.title };
  return null;
}

function updateCommand() {
  const button = $('command-action');
  const command = availableCommand();
  button.hidden = !command;
  button.textContent = button.title = command?.label || '';
}

$('command-action').addEventListener('click', async event => {
  const button = event.currentTarget;
  if (!event.isTrusted || button.hidden) return;
  const command = availableCommand();
  if (!command || command.label !== button.textContent) return;
  const draft = question.value;
  feedback();
  if (command.action !== 'agenda') {
    const result = await studyAction(command.action === 'start' ? assistant.startStudy :
      () => assistant.updateStudy(command.action));
    if (!result || result.error || result.signIn || result.refresh) return;
  }
  if (question.value === draft) {
    question.value = '';
    question.dispatchEvent(new Event('input'));
  }
  if (command.action === 'agenda') setAgendaOpen(true);
  else if (agenda.hidden && !question.value) question.focus();
});

function updateVoiceEdit() {
  const editing = !$('voice-edit').hidden;
  $('transcribe').hidden = editing;
  $('add-voice').hidden = !editing;
  if (!editing) return;
  const draft = voiceDraft(question.value, $('voice-text').value);
  $('add-voice').disabled = busy || !clip || draft.empty || draft.over > 0;
  const count = $('voice-count');
  count.toggleAttribute('data-over', draft.over > 0);
  count.textContent = draft.over ? 'Shorten by ' + draft.over + ' to fit the question.' :
    draft.text.length + ' / 4,000 characters combined';
}

function applyTranscript(text) {
  question.value = text;
  question.dispatchEvent(new Event('input'));
  discardClip();
  feedback(studyCommand(text) ? 'Review the request before choosing an action.' : 'Review the transcript before asking Plani.');
  question.focus();
}

$('voice-text').addEventListener('input', updateVoiceEdit);
$('add-voice').addEventListener('click', event => {
  if (!event.isTrusted || busy || !clip || $('voice-edit').hidden) return;
  const draft = voiceDraft(question.value, $('voice-text').value);
  if (!draft.empty && !draft.over) applyTranscript(draft.text);
});

function discardClip() {
  clip = null;
  $('voice-text').value = '';
  $('voice-edit').hidden = true;
  const audio = $('voice-clip');
  if (audio.src) URL.revokeObjectURL(audio.src);
  audio.removeAttribute('src');
  audio.load();
  $('voice-preview').hidden = true;
  updateControls();
}

function stopTracks(stream) {
  for (const track of stream.getTracks()) track.stop();
}

function releaseMicrophone(current) {
  clearTimeout(current.timer);
  clearInterval(current.countdown);
  if (current.recorder && current.recorder.state !== 'inactive') current.recorder.stop();
  if (current.stream) stopTracks(current.stream);
}

function stopRecording() {
  if (recording?.phase !== 'recording') return;
  recording.phase = 'stopping';
  releaseMicrophone(recording);
  updateControls();
}

function discardRecording(message) {
  const current = recording;
  if (!current) return;
  recording = null;
  releaseMicrophone(current);
  if (current.phase === 'opening') assistant.endAudio();
  feedback(message);
  updateControls();
}

function updateCountdown(deadline) {
  const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
  $('capture-countdown').textContent = seconds + 's left';
}

$('mic').addEventListener('click', event => {
  if (!event.isTrusted) return;
  if (recording) {
    stopRecording();
    return;
  }
  run(async () => {
    const current = { phase: 'opening' };
    recording = current;
    feedback();
    updateControls();
    try {
      const access = await assistant.beginAudio();
      if (recording !== current) return;
      if (!access.allowed) {
        recording = null;
        showProblem(access);
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (recording !== current) {
        stopTracks(stream);
        return;
      }
      current.stream = stream;
      if (!document.hasFocus() || document.hidden) {
        cancelUnfocusedRecording();
        return;
      }
      const recorder = current.recorder = new MediaRecorder(stream);
      const chunks = [];
      recorder.addEventListener('dataavailable', event => {
        if (recording === current && event.data.size) chunks.push(event.data);
      });
      recorder.addEventListener('stop', () => {
        if (recording !== current) return;
        recording = null;
        releaseMicrophone(current);
        if (!document.hasFocus() || document.hidden) {
          feedback('Recording canceled when the assistant lost focus.');
          updateControls();
          return;
        }
        const audio = new Blob(chunks, { type: recorder.mimeType.split(';')[0] });
        if (!audio.size) {
          feedback('The recording was empty. Try again.', true);
        } else {
          clip = audio;
          $('voice-clip').src = URL.createObjectURL(clip);
          $('voice-preview').hidden = false;
          feedback('Review the clip and choose Transcribe to send it to IntelliPlan.');
        }
        updateControls();
      }, { once: true });
      recorder.addEventListener('error', () => {
        if (recording !== current) return;
        discardRecording();
        feedback('The recording stopped unexpectedly.', true);
      }, { once: true });
      recorder.start();
      current.phase = 'recording';
      const deadline = performance.now() + maxRecordingMs;
      updateCountdown(deadline);
      current.countdown = setInterval(() => updateCountdown(deadline), 1000);
      current.timer = setTimeout(stopRecording, maxRecordingMs);
      updateControls();
    } catch {
      if (recording !== current) return;
      discardRecording();
      feedback('Microphone unavailable. Check microphone access in system settings, then choose Record again or type your question.', true);
    } finally {
      await assistant.endAudio();
    }
  });
});

$('cancel-recording').addEventListener('click', () => {
  discardRecording('Recording canceled.');
  question.focus();
});

$('transcribe').addEventListener('click', event => {
  if (!event.isTrusted || !clip || !$('voice-edit').hidden) return;
  run(async () => {
    feedback('Transcribing clip…');
    const transcription = await assistant.transcribe(clip.type, new Uint8Array(await clip.arrayBuffer()));
    if (transcription.error) {
      showProblem(transcription);
      return;
    }
    const draft = voiceDraft(question.value, transcription.text);
    if (draft.empty) {
      feedback('The clip contained no speech. Try recording again.', true);
      return;
    }
    if (!question.value.trim() && !draft.over) return applyTranscript(draft.text);
    $('voice-text').value = transcription.text;
    $('voice-edit').hidden = false;
    updateVoiceEdit();
    feedback('Edit the transcript, then add it to your question or discard it.');
    $('voice-text').focus();
  });
});

$('screen').addEventListener('click', event => {
  if (event.isTrusted) openScreenPicker();
});

function openScreenPicker() {
  run(async () => {
    feedback('Finding available windows and displays…');
    const result = await assistant.sources();
    if (result.error) {
      showProblem(result);
      return;
    }
    if (!result.sources.length) {
      feedback('No windows or displays are available to capture.', true);
      return;
    }
    sourceSelect.replaceChildren(new Option('Select a source', ''));
    for (const source of result.sources) sourceSelect.add(new Option(source.name, source.id));
    $('source-picker').hidden = false;
    feedback('The screenshot stays in this panel until you send it.');
    sourceSelect.focus();
  });
}

const unsubscribeQuickTool = assistant.onQuickTool(tool => {
  if (tool === 'screen') {
    if (!$('screen').disabled) openScreenPicker();
    else feedback('Screen capture is unavailable.', true);
  } else if (tool === 'voice') {
    if ($('mic').disabled) return feedback('Microphone unavailable. Type your question instead.', true);
    $('mic').focus();
    feedback('Choose Record to start a voice question.');
  }
});
window.addEventListener('pagehide', unsubscribeQuickTool, { once: true });

sourceSelect.addEventListener('change', updateControls);
$('capture').addEventListener('click', event => {
  if (!event.isTrusted) return;
  run(async () => {
    capturingScreen = true;
    feedback();
    updateControls();
    let stream;
    const video = document.createElement('video');
    try {
      const selection = await assistant.chooseSource(sourceSelect.value);
      if (!selection.allowed) {
        feedback('Choose a window or display and try again.', true);
        return;
      }
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      video.muted = true;
      video.srcObject = stream;
      const firstFrame = AbortSignal.timeout(3500);
      await Promise.race([
        video.play(),
        new Promise((_, reject) => firstFrame.addEventListener('abort', () => reject(firstFrame.reason), { once: true })),
      ]);
      if (!video.videoWidth || !video.videoHeight) throw new Error('No capture frame');
      const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      clearWalkthrough();
      resetComparison();
      fullScreenshot = canvas.toDataURL('image/jpeg', .82);
      showScreenshot(fullScreenshot);
      $('source-picker').hidden = true;
      feedback('Review the screenshot, then add your question.');
      question.focus();
    } catch {
      $('source-picker').hidden = true;
      feedback('The screenshot could not be captured. Check screen permissions or select another window.', true);
    } finally {
      if (stream) stopTracks(stream);
      video.srcObject = null;
      capturingScreen = false;
    }
  });
});

$('composer').addEventListener('submit', event => {
  event.preventDefault();
  sendQuestion(event);
});

function sendQuestion(event) {
  if (!event.isTrusted) return;
  run(async () => {
    const draft = question.value.trim();
    if (!draft || recording || crop || !$('voice-edit').hidden || !$('assignment-picker').hidden) return;
    if (suggestedQuestion?.draft === draft) {
      if (sessionBusy) {
        feedback('Wait for Active Study to finish updating, then send your question.');
        return;
      }
      feedback('Checking the active session…');
      await refreshPlan();
      if (question.value.trim() !== draft || suggestedQuestion?.draft !== draft) {
        if (question.value.trim()) feedback('Review your question, then send it.');
        return;
      }
    }
    feedback('Waiting for Plani…');
    const compare = Boolean(screenshot && previousExplanation && $('compare-step').checked);
    const result = await assistant.ask(draft, screenshot || undefined, assignment?.selection, compare);
    if (result.cancelled) return;
    if (result.assignmentChanged) {
      showAssignment(null);
      question.value = '';
      suggestedQuestion = null;
    }
    if (result.error) {
      showProblem(result);
      return;
    }
    previousExplanation = result.canCompare ? result.reply : '';
    addTurn('You', draft + (compare ? ' [screenshot compared with last reply]' : screenshot ? ' [screenshot attached]' : ''));
    addTurn('Plani', result.reply, result.canFollowUp);
    if (question.value.trim() === draft) question.value = '';
    suggestedQuestion = null;
    removeScreenshot();
    feedback('');
    question.focus();
  });
}

$('open-assignments').addEventListener('click', async event => {
  if (event.isTrusted) await openAssignments();
});

$('shared-materials').addEventListener('click', event => {
  if (!event.isTrusted || event.currentTarget.hidden || !canRefreshSession() || sessionView.managed ||
      sessionView.kind !== 'running' || !sessionView.sessionId || !document.hasFocus()) return;
  void openAssignments({ shared: sessionView });
});

async function openAssignments({ scheduledId, startedId, shared, automatic = false } = {}) {
  if ($('open-assignments').disabled || assignment || !agenda.hidden) return;
  const targetId = scheduledId ?? startedId ?? shared?.sessionId;
  await run(async () => {
    feedback('Loading Canvas assignments…');
    const result = await assistant.listAssignments(shared ? { shared, automatic } : scheduledId);

    if (result.cancelled || !agenda.hidden || (targetId && (sessionView?.sessionId !== targetId ||
        (shared ? sessionView !== shared : !sessionView.managed) || sessionView.kind !== 'running' || !document.hasFocus() || ((scheduledId || automatic) && question.value.trim())))) {
      feedback(shared && !automatic ? 'Refresh your session and try finding materials again.' : '');
      return;
    }
    if (automatic && (result.error || !result.assignments?.length)) {
      feedback('');
      return;
    }
    if (result.error) { showProblem(result); return; }
    if (!result.assignments?.length) {
      feedback('No Canvas assignments are available.');
      return;
    }
    const options = $('assignment-options');
    const matches = fillAssignmentOptions(options, result.assignments, sessionView, targetId);

    const suggested = Boolean(targetId && (assignmentMatch || deadlineChoices.length));
    if ((scheduledId || automatic) && !suggested) {
      closeAssignmentPicker();
      return;
    }

    $('assignment-picker').classList.toggle('suggested', suggested);
    $('assignment-picker').hidden = false;
    $('open-assignments').setAttribute('aria-expanded', 'true');
    feedback(!suggested && matches ? 'Assignments from ' + sessionView.course + ' appear first.' : '');
  });
  if (!automatic && !$('assignment-picker').hidden) {
    if (!$('course-options').hidden) return $('course-options').querySelector('input').focus();
    $(deadlineChoices.length ? 'deadline-choice' : targetId && assignmentMatch ? 'assignment-match' : 'assignment-options').focus();
  }
}
$('browse-assignments').addEventListener('click', () => {
  clearAssignmentMatch();
  $('assignment-options').focus();
});
$('assignment-options').addEventListener('change', updateControls);
$('deadline-choice').addEventListener('change', updateControls);
for (const id of ['read-deadline', 'quiz-deadline']) {
  $(id).addEventListener('click', event => {
    if (!event.isTrusted || $(id).disabled || $('deadline-picker').hidden) return;
    const choice = deadlineChoices.find(item => item.selection === selectedDeadline());
    if (choice) void useMatchedMaterials(event, id === 'quiz-deadline', choice);
  });
}
$('assignment-match').addEventListener('click', event => useMatchedMaterials(event, false));
$('quiz-match').addEventListener('click', event => useMatchedMaterials(event, true));
async function useMatchedMaterials(event, quizFirst, choice) {
  if (!event.isTrusted || busy || sessionBusy || (!choice && (!assignmentMatch || $('assignment-match').hidden))) return;
  const selected = choice || assignmentMatch;
  let openReader = false;
  await run(async () => {
    const result = await assistant.chooseAssignment(selected.selection);
    if (result.error) { showProblem(result); return; }
    if (choice ? !deadlineChoices.includes(selected) : selected !== assignmentMatch) {
      await assistant.clearAssignment();
      closeAssignmentPicker();
      feedback('Your session changed. Reopen Canvas to refresh the list.');
      return;
    }
    showAssignment(result.assignment);
    closeAssignmentPicker();
    openReader = true;
  });
  if (openReader) void openMaterials(quizFirst);
}
$('choose-assignment').addEventListener('click', event => {
  if (!event.isTrusted || $('choose-assignment').disabled) return;
  run(async () => {
    const result = await assistant.chooseAssignment($('assignment-options').value);
    if (result.error) { showProblem(result); return; }
    showAssignment(result.assignment);
    closeAssignmentPicker();
    question.focus();
  });
});
$('assignment-practice').addEventListener('click', event => {
  if (!event.isTrusted || !assignment || busy || recording) return;
  if (question.value.trim()) {
    feedback('Send or clear your draft before starting practice.');
  } else {
    question.value = 'Give me a similar problem without solving the assignment. Wait for my attempt, then check my reasoning and adapt the next problem.';
    assignmentDraft = question.value;
    feedback('Review your practice request before sending.');
    updateControls();
  }
  question.focus();
});
$('cancel-assignment').addEventListener('click', () => {
  closeAssignmentPicker();
  $('open-assignments').focus();
});
$('remove-assignment').addEventListener('click', async event => {
  if (!event.isTrusted || $('remove-assignment').disabled) return;
  await run(async () => {
    const result = await assistant.clearAssignment();
    if (result.error) { showProblem(result); return; }
    showAssignment(null);
    feedback();
  });
  if (!assignment) $('open-assignments').focus();
});

$('cancel-source').addEventListener('click', () => {
  sourceSelect.replaceChildren();
  $('source-picker').hidden = true;
  feedback();
  updateControls();
});
$('remove-snapshot').addEventListener('click', () => { removeScreenshot(); feedback(); });
$('resume-chat').addEventListener('click', () => run(async () => {
  feedback('Loading your recent chat…');
  const result = await assistant.recentChat();
  if (result.error) { showProblem(result); return; }
  if (!result.messages?.length) {
    feedback('No saved chat found. Start a new question here.');
    return;
  }
  for (const message of result.messages) addTurn(message.role === 'user' ? 'You' : 'Plani', message.content);
  feedback('Recent chat loaded.');
  question.focus();
}));
$('discard-voice').addEventListener('click', () => { discardClip(); feedback(); });
for (const id of ['refresh-session', 'retry-session']) {
  $(id).addEventListener('click', () => {
    studyStatus();
    refreshPlan();
  });
}
$('close').addEventListener('click', () => assistant.close());
$('open-active').addEventListener('click', () => studyAction(assistant.openActive));
$('start-study').addEventListener('click', () => studyAction(assistant.startStudy));
$('pause-study').addEventListener('click', () => studyAction(() =>
  assistant.updateStudy(sessionView.kind === 'paused' ? 'resume' : 'pause')));
$('finish-study').addEventListener('click', () => {
  $('study-controls').hidden = true;
  $('finish-confirmation').hidden = false;
  updateControls();
  $('complete-study').focus();
});
$('cancel-finish').addEventListener('click', () => {
  $('finish-confirmation').hidden = true;
  $('study-controls').hidden = false;
  updateControls();
  $('finish-study').focus();
});
$('complete-study').addEventListener('click', () => studyAction(() => assistant.updateStudy('complete')));
$('end-study').addEventListener('click', () => studyAction(() => assistant.updateStudy('end')));
$('open-tutor').addEventListener('click', () => assistant.openTutor());
for (const id of ['open-planner', 'agenda-planner', 'open-study-planner']) {
  $(id).addEventListener('click', async event => {
    if (event.isTrusted && await confirmCalendarHandoff('Planner')) assistant.openPlanner();
  });
}
$('start-reviewed-study').addEventListener('click', async event => {
  if (!event.isTrusted || !reviewSelection) return;
  const fromReminder = sessionView?.kind === 'reminder';
  const findAssignments = !$('offer-materials').hidden && $('offer-canvas').checked;
  const returnToTutor = fromReminder || findAssignments;
  const result = await studyAction(async () => {
    const started = await assistant.startReviewedStudy(reviewSelection.token);
    return returnToTutor && started?.started && started.view?.managed ? { ...started, refreshAgenda: false } : started;
  });

  if (returnToTutor && result?.started && result.view?.managed &&
      sessionView?.sessionId === result.view.sessionId && sessionView.kind === 'running') {
    setAgendaOpen(false);
    question.focus();
    void refreshDueCount();
    if (findAssignments) await openAssignments({ startedId: result.view.sessionId });
  } else if (result?.view) {
    $('open-active').focus();
  }
});
$('open-reviewed-study').addEventListener('click', event => {
  if (event.isTrusted && reviewSelection) studyAction(() => assistant.openActive(reviewSelection.token));
});
$('cancel-study-review').addEventListener('click', cancelStudyReview);
function beginMove(event, findOpening) {
  if (!event.isTrusted || !reviewSelection || sessionBusy) return;
  if ($('study-review-actions').hidden || $('begin-study-move').hidden) return;

  if (findOpening) {
    if (!reviewSelection.canFindOpening || $('quick-study-opening').hidden || $('quick-study-opening').disabled) return;
    $('study-move-time').value = reviewSelection.startTime;
    $('study-move-date').value = reviewSelection.date;
    $('study-move-duration').value = reviewSelection.minutes;
  }
  $('study-review-actions').hidden = true;
  movePhrase.value = '';
  movePhrase.setCustomValidity('');
  $('study-move').hidden = false;
  updateStudyControls();
  updateControls();

  if (findOpening && !$('find-study-opening').disabled) previewStudyMove(true);
  else $('study-move-time').focus();
}

$('begin-study-move').addEventListener('click', event => {
  beginMove(event, false);
});

$('quick-study-opening').addEventListener('click', event => {
  beginMove(event, true);
});
for (const [action, field] of Object.entries(moveFields)) {
  const button = $('move-' + action);
  button.addEventListener('click', event => {
    if (!event.isTrusted || button.disabled || button.hidden || $('study-move').hidden) return;
    const proposed = moveShortcut(action);
    if (!proposed) return;
    const input = $('study-move-' + field);
    input.value = proposed[field === 'duration' ? 'minutes' : field];
    input.dispatchEvent(new Event('input'));
  });
}
const movePhrase = $('move-phrase');
const applyPhraseBtn = $('apply-phrase');

function applyMovePhrase(event) {
  if (!event.isTrusted || sessionBusy || !reviewSelection || $('study-move').hidden) return;
  const result = moveShortcut(movePhrase.value, parseStudyMove);
  if (!result) {
    movePhrase.setCustomValidity('Check the date and length, or try “15 min later”.');
    movePhrase.reportValidity();
    return;
  }
  const timeInput = $('study-move-time');
  const dateInput = $('study-move-date');
  const durationInput = $('study-move-duration');

  timeInput.value = result.time;
  if (reviewSelection.canChangeDateDuration) {
    dateInput.value = result.date;
    durationInput.value = result.minutes;
  }

  movePhrase.value = '';
  movePhrase.dispatchEvent(new Event('input', { bubbles: true }));
  timeInput.focus();
}

movePhrase.addEventListener('input', () => {
  movePhrase.setCustomValidity('');
  const timeInput = $('study-move-time');
  timeInput.dispatchEvent(new Event('input', { bubbles: true }));
});

applyPhraseBtn.addEventListener('click', applyMovePhrase);
movePhrase.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  applyMovePhrase(event);
});

for (const id of ['study-move-time', 'study-move-date', 'study-move-duration']) {
  $(id).addEventListener('input', () => {
    if (reviewSelection) assistant.cancelMove(reviewSelection.token);
    moveStatus();
  });
}
$('study-move').addEventListener('submit', event => {
  event.preventDefault();
  if (event.isTrusted && !$('preview-study-move').disabled) previewStudyMove(false);
});
$('find-earlier').addEventListener('click', event => {
  if (event.isTrusted && !event.currentTarget.hidden && !event.currentTarget.disabled) previewStudyMove(true, null, true);
});
$('find-study-opening').addEventListener('click', event => {
  if (event.isTrusted && !$('find-study-opening').disabled) previewStudyMove(true);
});
$('find-full-next').addEventListener('click', event => {
  if (event.isTrusted && fullNext && moveReady && !sessionBusy) previewStudyMove(true, fullNext);
});
async function previewStudyMove(findOpening, nextDraft = null, earlier = false) {
  const selection = reviewSelection;
  if (!selection || sessionBusy) return;
  const date = $('study-move-date');
  const draft = nextDraft || {
    date: date.value, time: $('study-move-time').value, minutes: Number($('study-move-duration').value),
  };
  moveStatus(nextDraft ? 'Checking the next day for the full session…' :
    earlier ? 'Looking for an earlier opening…' : findOpening ? 'Looking for a later opening…' : 'Checking this time…');
  const options = selection.canChangeDateDuration ? {
    findOpening, earlier,
    destinationDate: draft.date,
    durationMinutes: draft.minutes,
    fullLength: Boolean(nextDraft),
  } : undefined;
  const result = await studyAction(() => assistant.previewMove(selection.token, draft.time, options));
  if (result?.refreshAgenda && !agenda.hidden) $('agenda-date').focus();
  if (selection !== reviewSelection) return;
  if (result?.suggestedStart) {
    date.value = result.destinationDate;
    $('study-move-time').value = result.suggestedStart;
    $('study-move-duration').value = result.durationMinutes;
  }
  moveStatus(result?.summary || result?.denied || result?.error || 'Could not check this time.',
    Boolean(result?.summary));
  if (result?.suggestedStart && result.durationMinutes < draft.minutes) {
    fullNext = studyMoveShortcut('next', draft, { extended: true, minDate: date.min, maxDate: date.max });
    if (fullNext) {
      $('find-full-next').textContent = 'Find ' + fullNext.minutes + ' min next day';
      $('find-full-next').title = 'Search ' + agendaDate.format(new Date(fullNext.date)) +
        ' after ' + fullNext.time + ', then from 8 AM if needed, in the planner time zone';
      updateStudyControls();
    }
  }
  (result?.summary ? $('confirm-study-move') : $('study-move-time')).focus();
}
$('confirm-study-move').addEventListener('click', async event => {
  if (!event.isTrusted || !reviewSelection || !moveReady || sessionBusy) return;
  moveStatus('Moving this session…');
  const result = await studyAction(() => assistant.confirmMove(reviewSelection.token));
  if (!agenda.hidden && result?.refreshAgenda) $('agenda-date').focus();
});
$('cancel-study-move').addEventListener('click', cancelMove);
$('show-agenda').addEventListener('click', event => {
  if (event.isTrusted) setAgendaOpen(agenda.hidden);
});
const setSkillOffer = setupSkillReview($, assistant);
$('open-monitoring').hidden = !navigator.platform.startsWith('Win');
$('open-monitoring').addEventListener('click', async event => {
  if (!event.isTrusted) return;
  const result = await assistant.openMonitoring();
  if (result?.error) studyStatus(result.error, true);
});
for (const id of ['agenda-refresh', 'agenda-retry']) {
  $(id).addEventListener('click', event => {
    if (event.isTrusted && !agendaLoading && !sessionBusy && !reviewSelection) {
      loadAgenda({ focusHeading: true });
    }
  });
}
$('agenda-sign-in').addEventListener('click', () => assistant.openLogin());
$('sign-in').addEventListener('click', () => assistant.openLogin());
$('study-sign-in').addEventListener('click', () => assistant.openLogin());
const textSize = $('panel-text-size');
const textSizeStatus = $('panel-text-size-status');
function showTextSize(value) {
  textSize.value = value;
  document.documentElement.dataset.textSize = value;
}
async function loadTextSize() {
  try {
    const saved = await assistant.textSize();
    showTextSize(saved?.textSize || 'default');
  } finally {
    textSize.disabled = false;
  }
}
textSize.addEventListener('change', async event => {
  if (!event.isTrusted) return;
  const result = await assistant.setTextSize(textSize.value);
  textSizeStatus.textContent = result?.error || '';
  showTextSize(result?.textSize || document.documentElement.dataset.textSize);
});
loadTextSize().catch(() => showTextSize('default'));

const resizeGrip = $('resize-panel');
let resizePointer;
let resizeFrame;
let pendingWidth = 0;
let pendingHeight = 0;

resizeGrip.addEventListener('pointerdown', event => {
  if (!event.isTrusted || event.button !== 0 || !event.isPrimary) return;
  resizeGrip.setPointerCapture(event.pointerId);
  resizePointer = { id: event.pointerId, x: window.screenX + event.clientX, y: window.screenY + event.clientY };
});
resizeGrip.addEventListener('pointermove', event => {
  if (!event.isTrusted || !resizePointer || resizePointer.id !== event.pointerId) return;
  // The panel can shift while clamping to its display. Measure the pointer
  // in display coordinates so that translation does not become resize delta.
  const x = window.screenX + event.clientX;
  const y = window.screenY + event.clientY;
  pendingWidth += x - resizePointer.x;
  pendingHeight += y - resizePointer.y;
  resizePointer.x = x;
  resizePointer.y = y;
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    const dx = Math.round(pendingWidth);
    const dy = Math.round(pendingHeight);
    pendingWidth -= dx;
    pendingHeight -= dy;
    resizeFrame = undefined;
    if (dx || dy) assistant.resize(dx, dy);
  });
});
resizeGrip.addEventListener('lostpointercapture', () => { resizePointer = undefined; });

const resizeKeys = new Map([
  ['ArrowLeft', [-24, 0]], ['ArrowRight', [24, 0]],
  ['ArrowUp', [0, -24]], ['ArrowDown', [0, 24]],
]);
async function announceSize(action) {
  const result = await action;
  $('resize-panel-status').textContent = result?.error ||
    'Panel size ' + result.width + ' by ' + result.height + ' pixels.';
}
resizeGrip.addEventListener('keydown', event => {
  if (!event.isTrusted) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    announceSize(assistant.resetSize());
    return;
  }
  const delta = resizeKeys.get(event.key);
  if (!delta) return;
  event.preventDefault();
  announceSize(assistant.resize(...delta));
});
resizeGrip.addEventListener('click', event => {
  if (event.isTrusted && event.detail === 0) announceSize(assistant.resetSize());
});

question.addEventListener('input', () => {
  preparedPrompt = '';
  assignmentDraft = null;
  suggestedQuestion = null;
  updateControls();
});
document.addEventListener('keydown', event => {
  if ($('skill-dialog').open || $('recall').open || $('materials').open || $('calendar-warning').open) return;
  if (event.isTrusted && event.key === 'Escape') {
    const action = escapeAction();
    if (action === 'crop') {
      cancelCrop();
    } else if (action === 'recording') {
      discardRecording('Recording canceled.');
      question.focus();
    } else if (action === 'move') {
      cancelMove();
    } else if (action === 'review') {
      cancelStudyReview();
    } else if (action === 'assignment') {
      closeAssignmentPicker();
      $('open-assignments').focus();
    } else if (action === 'agenda') {
      setAgendaOpen(false);
    } else if (action === 'close') {
      assistant.close();
    }
  }
  if (event.target === question && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    // Keep the same form path and validation as the Send button.
    if (!$('send').disabled) sendQuestion(event);
  }
});
window.addEventListener('pagehide', () => {
  discardRecording();
  clearInterval(sessionClock);
});
function cancelUnfocusedRecording() {
  discardRecording(recording?.phase === 'opening'
    ? 'Microphone setup canceled when the assistant lost focus. If prompted, allow access and choose Record again.'
    : 'Recording canceled when the assistant lost focus.');
}
// The browser companion and desktop share Active Study via the signed-in account.
// The existing tray check and focus return both skip interactive work.
function canRefreshSession() {
  return sessionView && !sessionView.signIn && !sessionBusy && !busy && !recording &&
    !capturingScreen && !clip && !screenshot && !crop && !reviewSelection && agenda.hidden &&
    $('source-picker').hidden && $('assignment-picker').hidden && $('finish-confirmation').hidden &&
    !$('recall').open && !$('materials').open && !document.hidden;
}

let sharedReadPending = false;
async function refreshSharedSession() {
  if (sharedReadPending || !canRefreshSession() || sessionView.managed) return;
  const previous = sessionView;
  sharedReadPending = true;
  try {
    const result = await assistant.sharedSession().catch(() => null);
    if (!result || result.cancelled || result.error || previous !== sessionView || !canRefreshSession()) return;
    if (result.view) {
      showSession(result.view);
      updateStudyControls();
      prepareSessionMaterials();
    } else if (result.view === null && previous.sessionId) {
      await refreshPlan();
    }
  } finally {
    sharedReadPending = false;
  }
}

let lastTrustedBlurTime = null;
window.addEventListener('blur', event => {
  cancelUnfocusedRecording();
  if (event.isTrusted) lastTrustedBlurTime = performance.now();
});
window.addEventListener('focus', event => {
  if (event.isTrusted) prepareSessionMaterials();
  if (!event.isTrusted || lastTrustedBlurTime === null) return;
  const timeAway = performance.now() - lastTrustedBlurTime;
  lastTrustedBlurTime = null;
  if (timeAway >= 3000 && canRefreshSession()) {
    void refreshPlan();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearDueCount();
    cancelUnfocusedRecording();
  } else {
    // Electron can focus the panel before it reports the page as visible.
    prepareSessionMaterials();
    void refreshDueCount();
  }
});

$('send-key').textContent = navigator.platform.startsWith('Mac') ? '⌘ + Enter' : 'Ctrl + Enter';
for (const starter of document.querySelectorAll('[data-starter]')) {
  starter.addEventListener('click', event => {
    if (!event.isTrusted) return;
    if (!question.value.trim()) {
      const { sessionId, title } = sessionView || {};
      question.value = starter.dataset.starter;
      if (sessionId && title?.trim()) {
        question.value += '“' + title.trim().replace(/\s+/g, ' ') + '”';
        suggestedQuestion = { sessionId, title, draft: question.value };
      }
    }
    updateControls();
    question.focus();
  });
}
updateControls();
const unsubscribeSessionChanges = assistant.onSessionChanged(reason => {
  if (reason === 'poll') {
    if (canRefreshSession() && mayRefreshDueCount(dueCheckedAt, Date.now())) void refreshDueCount();
    return void refreshSharedSession();
  }
  sessionRefreshPending = true;
  void refreshPlan();
});
window.addEventListener('pagehide', unsubscribeSessionChanges, { once: true });
const initialPlan = refreshPlan();

function setupRecall() {
  const dialog = $('recall');
  const closeBtn = $('recall-close');
  const revealBtn = $('recall-reveal');
  const gotBtn = $('recall-got');
  const againBtn = $('recall-again');
  const countEl = $('recall-count');
  const progressEl = $('recall-progress');
  const titleEl = $('recall-title');
  const bodyEl = $('recall-body');
  const actionsEl = $('recall-actions');

  const feedback = $('recall-feedback');
  const scratch = $('recall-scratch');
  const attempt = $('recall-attempt');
  const focus = $('recall-focus');
  const includeAll = $('recall-all');
  const schedule = $('recall-schedule');
  const saveReview = $('recall-save');
  const scheduleStatus = $('recall-schedule-status');
  const grades = new Map();
  const firstChecks = new Map();
  const hinted = new Set();
  const checked = new Set();
  const independentBtn = $('recall-independent');
  const returnBtn = $('recall-return');
  let independent = null;
  let recalled = 0;
  const nextCheck = () => makeIndependentCheck(reviewedCards, grades, firstChecks, hinted, checked);
  const currentCard = () => independent?.current() || round.current();
  const summary = $('recall-summary');
  let reviewedCards = [];
  let canSchedule = false;
  let round;
  let generation = 0;

  const hintBtn = $('recall-hint');
  const clue = $('recall-clue');
  const hints = new Map();
  let hintIndex = 0;

  function clearHint() {
    hintBtn.hidden = true;
    clue.textContent = '';
    clue.hidden = true;
    hintIndex = 0;
  }

  function offerHint(item) {
    const itemHints = hints.get(item);
    if (itemHints && itemHints.length > 0) {
      hintBtn.hidden = false;
      hintBtn.textContent = 'Hint';
    }
  }

  hintBtn.addEventListener('click', (event) => {
    if (!event.isTrusted || !dialog.open || hintBtn.hidden || revealBtn.hidden || revealBtn.disabled) return;

    const itemHints = hints.get(round.current());
    if (!itemHints || hintIndex >= itemHints.length) return;
    clue.hidden = false;
    hinted.add(round.current().selection);
    clue.textContent = itemHints[hintIndex++];
    hintBtn.hidden = hintIndex === itemHints.length;
    hintBtn.textContent = 'Another hint';
    attempt.focus({ preventScroll: true });
  });

  function message(title, body) {
    setSkillOffer(false);
    independentBtn.hidden = true;
    independentBtn.textContent = '';
    returnBtn.hidden = !independent;
    againBtn.textContent = independent ? 'Still learning' : 'Try again';
    summary.hidden = true;
    summary.textContent = '';
    clearHint();
    againBtn.classList.remove('primary');
    gotBtn.classList.add('primary');
    feedback.hidden = true;
    feedback.textContent = '';
    schedule.hidden = true;
    titleEl.textContent = title;
    bodyEl.textContent = body;
    actionsEl.hidden = revealBtn.hidden = scratch.hidden = true;
    attempt.value = '';
    attempt.readOnly = false;
    dialog.scrollTop = 0;
  }

  function updateProgress() {
    progressEl.max = round.total;
    progressEl.value = round.total - round.remaining;
    progressEl.hidden = false;
    focus.hidden = !round.omitted;
    countEl.textContent = `${progressEl.value} of ${round.total} recalled`;
  }

  function renderNote() {
    updateProgress();
    if (independent) {
      const item = independent.current();
      const position = independent.total - independent.remaining + 1;
      focus.hidden = true;
      progressEl.max = independent.total;
      progressEl.value = position - 1;
      countEl.textContent = `Without hints · ${position} of ${independent.total}`;
      message(item.title, 'Answer from memory, then compare with the original note.');
      scratch.hidden = revealBtn.disabled = revealBtn.hidden = false;
      attempt.focus({ preventScroll: true });
      return;
    }
    if (!round.remaining) {
      const retryCount = round.retries;
      message('Review complete', retryCount
        ? retryCount === 1 ? 'You revisited one tricky card.' : `You revisited ${retryCount} tricky cards.`
        : 'You finished this round without retries.');
      summary.textContent = [recallSummary(grades, reviewedCards), wordCheckSummary(firstChecks)]
        .filter(Boolean).join(' ');
      if (checked.size) {
        summary.textContent += `\nYou marked ${recalled} of ${checked.size} without hints. First attempts unchanged.`;
      }
      summary.hidden = !summary.textContent;
      const check = nextCheck();
      if (check) {
        independentBtn.hidden = false;
        independentBtn.textContent = `Try ${check.total} card${check.total === 1 ? '' : 's'} without hints`;
      }
      if (canSchedule) {
        schedule.hidden = saveReview.hidden = saveReview.disabled = false;
        scheduleStatus.textContent = 'Save dates and intervals to Learning notes. Cards you retry are due the next UTC day. Typed answers stay here.';
      }
      setSkillOffer(true);
      (round.omitted ? includeAll : canSchedule ? saveReview : closeBtn).focus();
      return;
    }
    const item = round.current();
    if (Number.isInteger(item.daysUntilReview)) {
      const days = item.daysUntilReview;
      countEl.textContent += item.retryDue ? ' · Retry due' : days <= 0 ? ' · Due now' :
        days === 1 ? ' · Due tomorrow' : ' · Due in ' + days + ' days';
    }
    const prompts = {
      recap: 'What do you remember from this session?',
      practice: 'What would you practice next?',
      topic: 'What are the key ideas?',
    };
    const missingWord = item.kind === 'practice' && item.title.includes('_____');
    message(item.title, item.retryDue ? (missingWord
      ? 'Fill in the blank from memory. What clue helped you choose that word?'
      : 'Explain this from memory, then give a new example.') :
      missingWord ? 'Which word completes this sentence?' :
      prompts[item.kind] || 'Explain it in your own words before looking.');
    offerHint(item);
    scratch.hidden = revealBtn.disabled = revealBtn.hidden = false;
    revealBtn.focus({ preventScroll: true });
  }

  $('session-practice').addEventListener('click', event => {
    if (!event.currentTarget.hidden && !event.currentTarget.disabled && sessionPractice(sessionView)) {
      openReview(event, { plan: sessionView });
    }
  });
  $('review-notes').addEventListener('click', event => openReview(event));
  $('review-goal').addEventListener('click', event => {
    if (!$('review-goal').hidden && !$('review-goal').disabled) openReview(event, { plan: sessionView, goal: true });
  });
  $('review-due').addEventListener('click', event => openReview(event, { dueOnly: true }));

  function openReview(event, options) {
    if (event.isTrusted) return startReview(options);
  }

  const unsubscribeReview = assistant.onQuickTool(tool => {
    if (tool === 'review' && !document.querySelector('dialog[open]')) void startReview({ quick: true });
  });
  window.addEventListener('pagehide', unsubscribeReview, { once: true });

  async function startReview({ quick = false, dueOnly = false, plan = null, goal = false } = {}) {
    if (dialog.open || (dueOnly && $('review-due').hidden)) return;
    dueRequest++;
    const currentGen = ++generation;
    message('Opening notes…', '');
    dialog.showModal();
    const result = await assistant.reviewNotes().catch(() => null);
    if (quick && !sessionView) {
      await Promise.race([initialPlan, new Promise(resolve => setTimeout(resolve, 750))]);
    }
    if (currentGen !== generation || !dialog.open) return;
    reviewedCards = Array.isArray(result?.items) ? result.items : [];
    if (plan) {
      if (goal ? plan.sessionId !== sessionView?.sessionId || $('review-goal').hidden :
          !samePracticePlan(plan, sessionView)) {
        message('Session changed', 'Close review and check your study plan.');
        return;
      }
      const cards = result?.enabled && !result.error && !result.cancelled && Array.isArray(result.items)
        ? goalReview(result.items, plan) : [];
      if (!cards.length) {
        message('Recall without notes', !goal ? plan.title.trim() + '\n' + sessionPractice(plan).prompt :
          'What was the main idea from this session? Explain it in your own words, then give an example without looking back.');
        scratch.hidden = false;
        attempt.focus();
        return;
      }
      canSchedule = result.canSchedule === true;
      round = makeReviewRound(cards, []);
      renderNote();
      return;
    }
    if (!result || result.error || result.cancelled) {
      message('Review unavailable', result?.error || 'Close review and try again.');
    } else if (!result.enabled) {
      message('Review is off', 'Check your learning notes settings. Your school may limit this feature.');
    } else if (!result.items.length && !dueOnly) {
      message('Make your first card', 'Save a learning note with a question as the title and an answer in the note.');
      setSkillOffer(true);
    } else {
      canSchedule = result.canSchedule === true;
      const matches = dueOnly ? [] : relatedNotes(result.items, sessionView);
      const { ordered, selection, dueCount, label } = quick
        ? quickReview(result.items, matches)
        : chooseReview(result.items, matches, dueOnly);
      if (quick && !selection.length) {
        const days = ordered[0].daysUntilReview;
        message('No cards due', days === 1 ? 'Your next review is tomorrow.' : 'Your next review is in ' + days + ' days.');
        focus.hidden = false;
        $('recall-context').textContent = 'Optional practice';
        setSkillOffer(true);
        includeAll.textContent = 'Review early';
        closeBtn.focus();
        return;
      }
      if (dueOnly && !dueCount) {
        message('No cards due', 'Check back after your next study session.');
      setSkillOffer(true);
        return;
      }
      round = makeReviewRound(ordered, selection);
      if (round.omitted) {
        const context = dueCount ? 'Due now' : sessionView?.kind === 'next' ? 'Next up' : 'Studying';
        $('recall-context').textContent = quick ? label : matches.length ? context + ' · ' + (sessionView.title || sessionView.course) : context;
        includeAll.textContent = 'Include all (' + result.items.length + ')';
      }
      renderNote();
    }
  }

  function finishCheck() {
    recalled += independent.recalled;
    independent = null;
    renderNote();
  }

  returnBtn.addEventListener('click', event => {
    if (!event.isTrusted || !dialog.open || !independent || returnBtn.hidden) return;
    generation++; // Ignore any note reveal still in flight.
    finishCheck();
  });

  independentBtn.addEventListener('click', event => {
    if (!event.isTrusted || !dialog.open || !round || round.remaining ||
        independent || independentBtn.hidden || !document.hasFocus()) return;
    independent = nextCheck();
    if (independent) renderNote();
  });

  includeAll.addEventListener('click', event => {
    if (!event.isTrusted || !dialog.open || focus.hidden) return;
    if (!round && reviewedCards.length) {
      round = makeReviewRound([...reviewedCards].sort(byDue), []);
      renderNote();
      return;
    }
    if (!round?.omitted) return;
    const finished = !round.remaining;
    round.includeAll();
    if (finished) renderNote();
    else {
      updateProgress();
      (actionsEl.hidden ? revealBtn : againBtn).focus();
    }
  });

  revealBtn.addEventListener('click', async event => {
    if (!event.isTrusted || !dialog.open || !(independent || round?.remaining) || revealBtn.disabled || revealBtn.hidden) return;
    const currentGen = generation;
    revealBtn.disabled = true;
    clearHint();
    const result = await assistant.revealNote(currentCard().selection).catch(() => null);
    if (currentGen !== generation || !dialog.open) return;
    if (!result?.text) {
      focus.hidden = true;
      message('Note unavailable', result?.error || 'Reopen review to refresh your notes.');
      return;
    }
    bodyEl.textContent = result.text;
    attempt.readOnly = true;
    scratch.hidden = !attempt.value.trim();
    revealBtn.hidden = true;
    actionsEl.hidden = false;
    const check = checkRecallWord(currentCard(), result.text, attempt.value);
    if (check) {
      const { selection } = currentCard();
      if (!grades.has(selection)) firstChecks.set(selection, check.matched);
      feedback.textContent = check.matched ? 'Exact match' : `The source uses “${check.answer}”.`;
      feedback.hidden = false;
      againBtn.classList.toggle('primary', !check.matched);
      gotBtn.classList.toggle('primary', check.matched);
    }
    (check?.matched ? gotBtn : againBtn).focus({ preventScroll: true });
    dialog.scrollTop = 0;
  });

  for (const button of [againBtn, gotBtn]) {
    button.addEventListener('click', event => {
      if (!event.isTrusted || !dialog.open || actionsEl.hidden) return;
      if (independent) {
        independent.mark(button === gotBtn);
        if (!independent.remaining) finishCheck();
        else renderNote();
        return;
      }
      const card = round.current();
      const { selection } = card;
      if (button === againBtn) hints.set(card, recallHints(recallAnswer(card, bodyEl.textContent)));
      else hints.delete(card);
      grades.set(selection, button === againBtn || grades.get(selection) === true);
      round.grade(button === againBtn);
      renderNote();
    });
  }

  saveReview.addEventListener('click', async event => {
    if (!event.isTrusted || !dialog.open || !canSchedule || !round || round.remaining || schedule.hidden) return;
    const currentGen = generation;
    canSchedule = false;
    independentBtn.hidden = true;
    saveReview.disabled = includeAll.disabled = true;
    scheduleStatus.textContent = 'Saving review dates…';
    const entries = Array.from(grades, ([selection, again]) => ({ selection, again }));
    const result = await assistant.scheduleReview(entries).catch(() => null);
    if (!dialog.open || currentGen !== generation) return;
    saveReview.hidden = true;
    focus.hidden = true;
    scheduleStatus.textContent = result?.saved
      ? 'Schedule saved. Due cards appear first within your topic. Manage dates in Learning notes.'
      : 'Could not confirm the schedule. Reopen review to check your dates.';
    closeBtn.focus({ preventScroll: true });
  });

  closeBtn.addEventListener('click', () => dialog.close());
  $('manage-notes').addEventListener('click', event => {
    if (!event.isTrusted) return;
    dialog.close();
    assistant.manageNotes();
  });
  dialog.addEventListener('close', () => {
    generation++;
    round = null;
    focus.hidden = true;
    canSchedule = includeAll.disabled = false;
    hints.clear();
    grades.clear();
    firstChecks.clear();
    hinted.clear();
    checked.clear();
    independent = null;
    recalled = 0;
    reviewedCards = [];
    scheduleStatus.textContent = '';
    $('recall-context').textContent = '';
    message('', '');
    countEl.textContent = '';
    progressEl.hidden = true;
    assistant.closeNotes();
    void refreshDueCount();
  });
}
setupRecall();

function setupDrill() {
  const drill = $('drill');
  const label = $('drill-label');
  const sentence = $('drill-sentence');
  const input = $('drill-input');
  const check = $('drill-check');
  const result = $('drill-result');
  const next = $('drill-next');

  let reviewRound;
  let roundCards = [];
  let quizSource = '';
  let isSecondPass = false;
  const retry = $('drill-retry');
  const apply = $('drill-apply');
  let revealedCard;
  const save = $('drill-save');
  const saveStatus = $('drill-save-status');
  const includeCourse = $('drill-include-course');
  const tomorrow = $('drill-tomorrow');
  const scheduleLabel = $('drill-schedule');
  let canSchedule = false;

  function showSave(card) {
    if (revealedCard !== card) tomorrow.checked = false;
    revealedCard = card;
    scheduleLabel.hidden = !canSchedule || !card?.missed || Boolean(card.saved);
    tomorrow.disabled = Boolean(card?.saving);
    $('drill-memory').hidden = !card;
    $('drill-settings').hidden = true;
    $('drill-course').hidden = !card || card.saved || !$('drill-course-label').textContent;
    includeCourse.disabled = Boolean(card?.saving);
    save.hidden = Boolean(card?.saved);
    save.disabled = Boolean(card?.saving);
    saveStatus.textContent = !card ? '' : card.saved ? card.savedMessage :
      card.saving ? 'Saving…' : 'Saves the source sentence to your account. Your attempt stays here.';
  }

  save.addEventListener('click', async event => {
    const card = revealedCard;
    if (!event.isTrusted || !card || !assignment || card.saved || card.saving || !$('materials').open) return;
    const { before, answer, after } = card;
    card.saving = true;
    showSave(card);
    const response = await assistant.saveQuizCard(assignment.selection, {
      before, answer, after, includeCourse: includeCourse.checked,
      reviewTomorrow: !scheduleLabel.hidden && tomorrow.checked,
    }).catch(() => null);
    card.saving = false;
    card.saved = response?.saved === true;
    if (card.saved) {
      card.savedMessage = response.reviewDue ? `Saved in Learning notes. Review due ${response.reviewDue} UTC.` :
        response.reviewUnconfirmed ? 'Card saved. Check your review date in Learning notes.' : 'Saved in Learning notes.';
    }
    if (revealedCard !== card || !$('materials').open) return;
    showSave(card);
    $('drill-settings').hidden = !response?.notesDisabled;
    if (!card.saved) saveStatus.textContent = response?.error || 'Could not save this card. Try again.';
    else if (document.activeElement === document.body) next.focus();
  });

  $('drill-settings').addEventListener('click', event => {
    if (event.isTrusted && !$('drill-settings').hidden) assistant.manageNotes();
  });

  const normalize = word => word.normalize('NFKC').toLowerCase().trim();

  function showCard() {
    showSave(null);
    const card = reviewRound.current();
    const { total, remaining, retries, unresolved } = reviewRound;
    renderQuizRecap($('drill-recap'), card ? [] : roundCards.filter(item => reviewRound.needsReview(item)));
    if (!card) {
      $('materials-status').textContent = !retries ? 'Try using the same ideas in a new situation.' :
        isSecondPass ? 'Read the highlighted words in context before trying a new question.' :
        'Check the words you missed once more, without clues.';
    }
    if (card && isSecondPass) {
      $('materials-status').textContent = card.newExample
        ? 'Same word, new sentence from the reading. Try it without hints.'
        : 'One try per word. No hints this time.';
    }
    retry.hidden = Boolean(card || isSecondPass || !retries);
    apply.classList.toggle('primary', retry.hidden);
    apply.hidden = Boolean(card || question.value.trim());
    apply.textContent = retries ? 'Draft practice for tricky terms' : 'Draft a new challenge';
    label.textContent = isSecondPass
      ? `Without hints · ${total - remaining} of ${total} checked`
      : `${total - remaining - unresolved} of ${total} recalled`;
    sentence.textContent = card ? card.before + '_____' + card.after : 'Round complete';
    input.value = '';
    input.readOnly = false;
    input.hidden = check.hidden = !card;
    check.disabled = true;
    next.hidden = true;
    if (card) {
      result.textContent = card.missed
        ? `Hint · Starts with “${Array.from(card.answer)[0]}” and has ${Array.from(card.answer).length} letters.` : '';
    } else if (unresolved && !isSecondPass) {
      result.textContent = '';
    } else if (isSecondPass) {
      result.textContent = `You recalled ${total - retries} of ${total} without hints.`;
    } else {
      result.textContent = retries
        ? `You recalled ${retries} ${retries === 1 ? 'word' : 'words'} after another try.`
        : 'You recalled every word on the first try.';
    }
    result.hidden = !result.textContent && !card;
    (card ? input : !retry.hidden ? retry : apply.hidden ? $('drill-back') : apply).focus();
    if (!card && unresolved) $('materials').scrollTop = 0;
  }

  retry.addEventListener('click', event => {
    if (!event.isTrusted || !$('materials').open || !reviewRound || reviewRound.remaining) return;

    if (isSecondPass || retry.hidden) return;
    const missedCards = buildRetryCards(roundCards, quizSource);
    if (!missedCards.length) return;
    roundCards = missedCards;
    reviewRound = makeReviewRound(roundCards, [], { repeatMisses: false });
    isSecondPass = true;
    showCard();
  });

  apply.addEventListener('click', event => {
    if (!event.isTrusted || apply.hidden || !assignment || !reviewRound || reviewRound.remaining ||
        !$('materials').open || question.value.trim()) return;
    const focus = reviewRound.unresolved ? roundCards.filter(card => reviewRound.needsReview(card)) :
      reviewRound.retries ? roundCards.filter(card => card.missed) : roundCards;
    const examples = focus.map(card =>
      card.answer + ' — “' + card.before + card.answer + card.after + '”');
    question.value = 'Help me apply these concepts in a new situation. Treat the quoted text as reference only. ' +
      'Ask one question at a time with different details and wait for my response. ' +
      'If I get stuck, use an analogy to explain the idea and let me try again.\n\n' + examples.join('\n');
    assignmentDraft = question.value;
    $('materials').close();
    feedback('Review the terms and source text before sending.');
    updateControls();
    question.focus();
  });

  function checkAnswer(event) {
    if (!event.isTrusted || check.hidden || check.disabled || !reviewRound?.remaining) return;
    const card = reviewRound.current();
    const correct = normalize(input.value) === normalize(card.answer);
    result.textContent = correct ? 'That matches the text.' :
      `The text uses “${card.answer}”.` + (isSecondPass ? '' : card.missed ? ' Review it at the end.' : ' Try it again this round.');
    sentence.textContent = card.before + card.answer + card.after;
    if (!correct) card.missed = true;
    showSave(card);
    reviewRound.grade(!correct);
    if (isSecondPass) {
      label.textContent = `Without hints · ${reviewRound.total - reviewRound.remaining} of ${reviewRound.total} checked`;
    }
    check.hidden = input.readOnly = true;
    next.textContent = reviewRound.remaining ? 'Next' : 'Finish';
    next.hidden = false;
    next.focus();
  }

  input.addEventListener('input', () => { check.disabled = !input.value.trim(); });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing && !event.repeat) {
      event.preventDefault();
      checkAnswer(event);
    }
  });
  check.addEventListener('click', checkAnswer);
  next.addEventListener('click', event => {
    if (event.isTrusted && reviewRound && !next.hidden) showCard();
  });
  return {
    start(cards, supportsSchedule, source) {
      quizSource = source;
      canSchedule = supportsSchedule === true;
      isSecondPass = false;
      roundCards = cards;
      reviewRound = makeReviewRound(cards, [], { maxMisses: 2 });
      drill.hidden = false;
      showCard();
    },
    reset() {
      reviewRound = null;
      roundCards = [];
      quizSource = '';
      canSchedule = false;
      isSecondPass = false;
      retry.hidden = apply.hidden = true;
      showSave(null);
      renderQuizRecap($('drill-recap'), []);
      drill.hidden = true;
      input.value = label.textContent = sentence.textContent = result.textContent = '';
    },
  };
}

function renderQuizRecap(container, cards) {
  container.replaceChildren();

  if (cards.length === 0) {
    container.hidden = true;
    return;
  }

  container.hidden = false;
  const heading = document.createElement('h4');
  heading.textContent = 'Worth another look';
  container.append(heading);

  const list = document.createElement('ul');
  container.append(list);

  cards.forEach(card => {
    const li = document.createElement('li');

    const before = document.createTextNode(card.before);
    li.append(before);

    const strong = document.createElement('strong');
    strong.textContent = card.answer;
    li.append(strong);

    const after = document.createTextNode(card.after);
    li.append(after);

    list.append(li);
  });
}

function setupMaterials() {
  const dialog = $('materials');
  const status = $('materials-status');
  const title = $('materials-title');
  const body = $('materials-text');
  const hintBtn = $('materials-hint');
  const actions = $('materials-actions');
  const quiz = $('materials-practice');
  const drill = setupDrill();
  let canScheduleCard = false;
  let readingStatus = '';
  let readingTitle = '';
  let generation = 0;
  let excerpt = '';

  $('assignment-materials').addEventListener('click', event => {
    if (event.isTrusted) void openMaterials();
  });
  async function openMaterials(quizFirst = false) {
    if (busy || !assignment || dialog.open) return;
    const selected = assignment;
    const current = ++generation;
    title.textContent = selected.title;
    status.textContent = 'Looking for directions and matching files…';
    dialog.showModal();
    const result = await assistant.assignmentMaterials(selected.selection).catch(() => null);
    if (generation !== current || !dialog.open || selected !== assignment) return;
    if (!result?.content) {
      status.textContent = result?.error || 'Could not load materials. Close and try again.';
      return;
    }
    title.textContent = result.title || selected.title;
    canScheduleCard = result.canScheduleCard === true;
    $('drill-course-label').textContent = result.courseLabel ? 'Label saved cards with ' + result.courseLabel : '';
    body.textContent = result.content;
    body.hidden = actions.hidden = false;
    body.scrollTop = 0;
    hintBtn.hidden = Boolean(question.value.trim());
    status.textContent = (result.skippedCount ? `${result.skippedCount} ${result.skippedCount === 1 ? 'file was' : 'files were'} skipped. ` : '') +
      (hintBtn.hidden ? 'Your draft is unchanged.' : 'Highlight a passage for a quiz or hint.');
    readingTitle = title.textContent;
    readingStatus = status.textContent;
    body.focus({ preventScroll: true });
    if (quizFirst) startQuiz();
  }

  quiz.addEventListener('click', event => {
    if (!event.isTrusted || !dialog.open || body.hidden) return;
    startQuiz();
  });

  function startQuiz() {
    const source = excerpt || body.textContent;
    const cards = makeClozeCards(source);
    if (!cards.length) {
      status.textContent = 'Choose a longer passage with an explanation to make a quiz.';
      return;
    }
    body.hidden = actions.hidden = true;
    title.textContent = 'Quick quiz';
    status.textContent = 'Recall the missing word from the reading. Your attempt stays in this window.';
    drill.start(cards, canScheduleCard, source);
  }
  $('drill-back').addEventListener('click', () => {
    drill.reset();
    title.textContent = readingTitle;
    status.textContent = readingStatus;
    excerpt = '';
    window.getSelection()?.removeAllRanges();
    quiz.textContent = 'Quick quiz';
    hintBtn.disabled = false;
    hintBtn.textContent = 'Draft a hint request';
    body.hidden = actions.hidden = false;
    body.focus();
  });

  document.addEventListener('selectionchange', () => {
    if (!dialog.open || body.hidden) return;
    const range = window.getSelection();
    excerpt = range && body.contains(range.anchorNode) && body.contains(range.focusNode)
      ? range.toString().trim() : '';
    quiz.textContent = excerpt ? 'Quiz this passage' : 'Quick quiz';
    hintBtn.disabled = excerpt.length > 600;
    hintBtn.textContent = hintBtn.disabled ? 'Select up to 600 characters' :
      excerpt ? 'Draft a hint for this passage' : 'Draft a hint request';
  });
  hintBtn.addEventListener('click', event => {
    if (!event.isTrusted || !dialog.open || !assignment || hintBtn.disabled || hintBtn.hidden || question.value.trim()) return;
    question.value = 'Give me one hint and wait for my attempt. ' + (excerpt
      ? 'Help me understand this passage from the assignment: ' + JSON.stringify(excerpt)
      : 'How should I start this assignment?');
    assignmentDraft = question.value;
    dialog.close();
    feedback('Review your hint request before sending.');
    updateControls();
    question.focus();
  });
  $('materials-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    generation++;
    assistant.closeMaterials();
    canScheduleCard = false;
    $('drill-include-course').checked = false;
    $('drill-course-label').textContent = '';
    drill.reset();
    readingStatus = readingTitle = '';
    actions.hidden = true;
    quiz.textContent = 'Quick quiz';
    title.textContent = body.textContent = status.textContent = excerpt = '';
    body.hidden = hintBtn.hidden = true;
    hintBtn.disabled = false;
    hintBtn.textContent = 'Draft a hint request';
  });
  return openMaterials;
}
const openMaterials = setupMaterials();
