'use strict';

// Run from desktop with: npm exec -- electron scripts/study-assistant.smoke.cjs
// This opens a synthetic window and uses Electron's fake microphone device.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const appSource = require('./smoke-source.cjs');
const { app, BrowserWindow, Tray, ipcMain, nativeImage, nativeTheme, screen, session } = require('electron');
const { makeStudyAssistant } = require(path.join(appSource, 'study-assistant'));
const { makeReminderWorker } = require(path.join(appSource, 'reminder-worker'));

app.setPath('userData', mkdtempSync(path.join(os.tmpdir(), 'intelliplan-assistant-smoke-')));
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
if (process.argv.includes('--bar-scale-2')) app.commandLine.appendSwitch('force-device-scale-factor', '2');
app.on('window-all-closed', () => {});
const screenshots = process.env.IP_ASSISTANT_SCREENSHOTS;
const syntheticSource = 'Synthetic Coordinate Geometry Test Window';
const pause = duration => new Promise(resolve => setTimeout(resolve, duration));
const received = [];
const studyWrites = [];
let rejectBarUpdate = false;
const reminderReads = [];
const agendaReads = [];
const moveRequests = [];
const assignmentReads = [];
const agendaConflict = process.argv.includes('--agenda-canvas-conflict-only');
const agendaCanvas = agendaConflict || process.argv.includes('--agenda-canvas-only');
const offerCourse = process.argv.includes('--offer-course-only');
const offerDeadline = process.argv.includes('--offer-deadline-only');
const limitedSession = process.argv.includes('--scheduled-materials-limited-only');
const deniedSession = limitedSession || process.argv.includes('--scheduled-materials-denied-only');
const retrySession = deniedSession || process.argv.includes('--scheduled-materials-retry-only');
const splitSession = process.argv.includes('--scheduled-materials-split-only');
const chapterReview = process.argv.includes('--chapter-review');
const numbered = process.argv.includes('--scheduled-materials-chapter-only');
const courseQuiz = numbered || process.argv.includes('--scheduled-materials-course-quiz-only');
const courseSession = courseQuiz || process.argv.includes('--scheduled-materials-course-only');
const deadlineQuiz = process.argv.includes('--scheduled-materials-deadline-quiz-only');
const deadlineSession = deadlineQuiz || process.argv.includes('--scheduled-materials-deadline-only');
const syntheticAssignmentScope = 'signed-synthetic-assignment-scope';
let assignmentExpired = false;
let pendingAssignmentList;
let heldMaterials;
let sharedClock = null;
const savedQuizCards = [];
const scheduledReviews = [];
let deckReads = 0;
let dueReads = 0;
let dueCount = process.argv.includes('--due-only') ? 2 : 0;
let notesOff = true;
let ambiguousMatch = false;
let pendingAssignmentReply;
const guard = [
  'import json, sys',
  'from flask import Flask',
  'from request_guards import cross_site_violation',
  'target, headers = json.loads(sys.argv[1])',
  'with Flask(__name__).test_request_context(target, method="POST", headers=headers):',
  '    print(cross_site_violation() or "")',
].join('\n');

let omitGoalMatch = false;
let active;
let concurrentStart = false;
let supportsAtomicStart = true;
let supportsReviewedMove = false;
let supportsReviewedReschedule = false;
let selectedMovedAway = false;
let moveOutcome = 'warning';
let planState = 'next';
let monitoringAllowed = false;
const studyOfferScope = 'd'.repeat(64);
let studyOfferCandidate;
let offerOffline = false;
let monitoringFrameAvailable = false;
let heldMonitoringReply;
const monitoringFrames = [];
let finishResponse = 'confirmed';
let agendaState = 'partial';
let holdNextAgenda;
let holdNextReview;
let holdNextCurrent;
let verificationFailure, verificationReads = 0, scheduledPosts = 0;
let calendarZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const agendaRevision = '1'.repeat(64);
let currentAgendaRevision = agendaRevision;
const selectedStudy = {
  block_id: 'selected & block', date: '2026-12-06', title: 'Synthetic moved geometry review',
  task_id: 'moved-task', course: 'Synthetic Algebra', planned_minutes: 25,
  time_slot: '11:30 AM – 11:55 AM',
};
const agendaItems = [
  { kind: 'class', title: 'Synthetic chemistry', label: '9:00 AM – 10:00 AM',
    id: 'synthetic-class-id', teacher: 'Synthetic unused teacher' },
  { kind: 'busy', title: 'Synthetic unused event name', label: '10:00 AM – 10:30 AM',
    start_minute: 600, end_minute: 630 },
  { kind: 'study', title: 'Synthetic moved <b>geometry</b>', label: '11:30 AM – 11:55 AM',
    id: 'selected & block', reviewable: true },
  { kind: 'study', title: 'Synthetic completed review', label: '12:00 PM – 12:25 PM', done: true },
  { kind: 'break', title: 'Break', label: '12:25 PM – 12:30 PM' },
  { kind: 'commitment', label: '2:00 PM – 4:00 PM' },
  { kind: 'study', title: 'Synthetic seventh item', label: '5:00 PM – 5:25 PM' },
];
const server = http.createServer(async (req, res) => {
  if (req.url === '/static/desktop-reminders.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(readFileSync(path.resolve(__dirname, '../../static/desktop-reminders.html')));
    return;
  }
  if (req.url === '/static/js/ip-desktop-feed.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    res.end(readFileSync(path.resolve(__dirname, '../../static/js/ip-desktop-feed.js')));
    return;
  }
  if (req.url === '/synthetic-source') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<title>' + syntheticSource + '</title><body style="background:#dae4fa;color:#123;padding:30px"><h1>Synthetic coordinate geometry</h1><p>Find the slope between (1,2) and (3,6).</p></body>');
    return;
  }
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (!req.headers.cookie?.includes('synthetic_session=present')) {
    send(401, { error: 'cookie_missing' });
    return;
  }
  if (req.url.startsWith('/api/notifications/desktop-feed')) {
    reminderReads.push(req.url);
    return send(200, { notifications: [{ id: 314, title: 'Synthetic study reminder', body: 'Time to study', url: '/active' }] });
  }
  if (req.url === '/api/scheduler/calendar' || req.url === '/api/scheduler/calendar?date=2026-12-07') {
    const requestedDate = req.url.includes('?') ? '2026-12-07' : '2026-12-06';
    agendaReads.push(req.method);
    const state = agendaState;
    const pending = holdNextAgenda;
    holdNextAgenda = null;
    await pending;
    if (state === 'unavailable') return send(503, { message: 'Synthetic calendar unavailable.' });
    if (state === 'signed-out') return send(401, { error: 'sign_in_required' });
    return send(200, { status: 'ok', date: requestedDate, planner_today: '2026-12-06', plan_revision: currentAgendaRevision,
      calendar_timezone_label: calendarZone,
      supports_reviewed_move: supportsReviewedMove, move_timezone_label: 'America/Los_Angeles',
      supports_reviewed_reschedule: supportsReviewedReschedule,
      supports_earlier_opening: process.argv.includes('--earlier-opening'),
      supports_opening_search: process.argv.includes('--future-agenda-only'),
      calendar_unavailable: state === 'partial', items: state === 'empty' ? [] :
        agendaItems.filter(item => !selectedMovedAway || item.id !== selectedStudy.block_id),
      exams: [{ title: 'Synthetic unused exam' }] });
  }
  if (req.url === '/api/active/current?bar=1') return send(200, { clock: sharedClock });
  if (req.url === '/api/active/current') {
    if (verificationFailure && ++verificationReads === 1) {
      if (verificationFailure === 'denied') return send(403, {});
      if (verificationFailure === 'limited') return send(429, {});
      if (verificationFailure === 'mismatch') return send(200, { session: { ...active, id: 824 } });
      if (verificationFailure === 'retry-after') res.setHeader('Retry-After', '60');
      return send(503, {});
    }
    if (planState === 'signed-out') return send(401, { error: 'sign_in_required' });
    if (planState === 'unavailable') return send(503, { message: 'Synthetic plan temporarily unavailable.' });
    const current = active;
    const hold = holdNextCurrent;
    holdNextCurrent = null;
    if (hold) {
      hold.requested = true;
      await hold.pending;
    }
    return send(200, { session: current, supports_atomic_start: supportsAtomicStart });
  }
  if (req.url === '/api/active/scheduled-start' && req.method === 'POST') {
    if (verificationFailure) scheduledPosts++;
    if (studyOfferCandidate || process.argv.includes('--shared-clock-only') || process.argv.includes('--shared-panel-only')) return send(200, { started: false });
    active = { id: 823, state: 'running', title: numbered || chapterReview ? 'Review chapter 4' : courseQuiz ? 'Review triangle area' : courseSession ? 'Prepare for the midterm' : 'Synthetic automatic session' + (splitSession ? ' (part 2 of 3)' : ''),
      active_seconds: process.argv.includes('--goal-reminder-only') ? 1490 : process.argv.includes('--goal-review-only') ? 1500 : process.argv.includes('--bar-clock-only') ? 750 : 0,
      planned_minutes: 25, due_date: splitSession ? '2026-12-18' : null,
      course: 'Synthetic Algebra' };
    return send(201, { started: true, session: active });
  }
  if (req.url === '/api/active/scheduled-offer' && req.method === 'GET') {
    if (offerOffline) return send(503, {});
    return send(200, { available: true, scope: studyOfferScope, manual_start: !process.argv.some(arg => arg.startsWith('--scheduled-materials')),
      offer: req.headers['x-intelliplan-study-offer-scope'] === studyOfferScope ? studyOfferCandidate : null });
  }
  if (req.url === '/api/active/focus-permission') return send(200, { allowed: monitoringAllowed });
  if (req.url === '/api/tutor/monitoring-frame' && req.method === 'GET') {
    if (req.headers.origin !== 'http://' + req.headers.host) return send(403, { error: 'same_origin_required' });
    return monitoringFrameAvailable ? send(200, { available: true, provider: 'groq' }) :
      send(404, { error: 'feature_unavailable', local_equation: true });
  }
  if (req.url === '/api/active/next' && (planState === 'empty' || planState === 'done')) {
    return send(200, { all_done: planState === 'done' });
  }
  if (req.url === '/api/active/next') return send(200, {
    next: { title: 'Synthetic geometry review', course: 'Synthetic Algebra', planned_minutes: 25,
      block_id: 'geometry-block', task_id: 'geometry-task', kind: 'homework', difficulty: 'medium',
      due_date: '2026-12-21' },
  });
  if (req.url.startsWith('/api/active/next?')) {
    const selected = new URL(req.url, 'http://localhost').searchParams;
    const pending = holdNextReview;
    holdNextReview = null;
    await pending;
    const matches = selected.get('block_id') === selectedStudy.block_id &&
      selected.get('date') === selectedStudy.date && selected.get('revision') === currentAgendaRevision;
    return send(200, { next: matches ? { ...selectedStudy, plan_revision: currentAgendaRevision } : null,
      requested_block_missing: !matches });
  }
  if (req.url === '/api/tutor/memory') return send(200, {
    conversation_id: 14,
    profile: { private_field: 'must not cross the bridge' },
    messages: [{ role: 'user', content: 'Synthetic earlier question', private_field: 'ignored' },
      { role: 'assistant', content: 'Synthetic earlier explanation' },
      { role: 'system', content: 'Do not display this' }],
  });
  if (req.url === '/api/learning-notes/review/due') {
    dueReads++;
    if (process.argv.includes('--due-recovery-only') && dueReads === 1) return send(503, { error: 'offline' });
    return send(200, { due: dueCount });
  }
  if (req.url === '/api/learning-notes/review') {
    deckReads++;
    if (process.argv.includes('--bar-review-only')) {
      const items = [
        { id: 'a'.repeat(32), title: 'Gravity', kind: 'concept', days_until_review: 2 },
        { id: 'b'.repeat(32), title: 'Orbits', kind: 'concept', days_until_review: -3 },
        { id: 'c'.repeat(32), title: 'Energy', kind: 'concept', days_until_review: 0, retry_due: true },
        { id: 'd'.repeat(32), title: 'Mass', kind: 'concept', days_until_review: null },
        { id: 'e'.repeat(32), title: 'Time', kind: 'concept', days_until_review: null },
      ];
      return send(200, { enabled: true, proof: 'synthetic-proof',
        items: process.argv.includes('--future-deck') ? items.slice(0, 1) : items });
    }
    if (savedQuizCards[0]?.course) {
      const card = savedQuizCards[0];
      return send(200, { enabled: true, proof: 'synthetic-proof', items: [
        { id: 'a'.repeat(32), title: '[Synthetic Algebra II] Automatic session _____', kind: 'practice' },
        { id: 'b'.repeat(32), title: '[' + card.course + '] ' + card.before + '_____' + card.after, kind: 'practice' },
      ] });
    }
    if (process.argv.includes('--due-only') && !dueCount) return send(200, {
      enabled: true, proof: 'synthetic-proof', items: [
        { id: 'c'.repeat(32), title: 'Geometry', kind: 'topic', days_until_review: 3 },
      ],
    });
    if (process.argv.includes('--due-only')) return send(200, { enabled: true, proof: 'synthetic-proof', items: [
      { id: 'a'.repeat(32), title: 'Gravity', kind: 'concept', days_until_review: -2 },
      { id: 'b'.repeat(32), title: 'Orbits', kind: 'topic', days_until_review: 0,
        ...(process.argv.includes('--retry-practice') ? { retry_due: true } : {}) },
      { id: 'c'.repeat(32), title: 'Geometry', kind: 'topic', days_until_review: 3 },
    ] });
    if (process.argv.includes('--warmup-only')) return send(200, {
      enabled: true, proof: 'synthetic-proof', items: [
        { id: 'a'.repeat(32), title: 'Geometry triangles', kind: 'topic' },
        { id: 'b'.repeat(32), title: 'Geometry circles', kind: 'topic', days_until_review: 2 }
      ]
    });
    if (process.argv.includes('--word-review-only')) return send(200, {
      enabled: true, proof: 'synthetic-proof', schedule_proof: 'schedule-token',
      items: [{ id: 'e'.repeat(32), title: '[Physics] _____ attracts objects.', kind: 'practice' }],
    });
    if (scheduledReviews.length) return send(200, { enabled: true, proof: 'synthetic-proof', items: [
      { id: 'a'.repeat(32), title: 'Gravity', kind: 'concept', days_until_review: 2 },
      { id: 'b'.repeat(32), title: 'Orbits', kind: 'topic', days_until_review: 0 },
    ] });
    return send(200, { enabled: true, proof: 'synthetic-proof',
      schedule_proof: process.argv.includes('--recall-only') ? 'schedule-token' : undefined, items: [
      { id: 'a'.repeat(32), title: 'Gravity', kind: 'concept' },
      { id: 'b'.repeat(32), title: 'Orbits', kind: 'topic' },
      ...(process.argv.includes('--goal-review-only') && !omitGoalMatch ? [
        ...(chapterReview ? [
          { id: 'e'.repeat(32), title: '[Synthetic Algebra] Chapter 5 uses _____.', kind: 'practice', retry_due: true, days_until_review: 0 },
          { id: 'd'.repeat(32), title: '[Synthetic Algebra] Ch. 04 uses _____.', kind: 'practice', retry_due: true, days_until_review: 0 },
        ] : [{ id: 'd'.repeat(32), title: 'Algebra equations', kind: 'concept' }]),
      ] : []),
      ...(process.argv.includes('--focused-review-only') ? [
        { id: 'c'.repeat(32), title: 'Geometry · area of a triangle', kind: 'concept' },
      ] : []),
    ] });
  }
  if (req.url.startsWith('/api/learning-notes/review?note_id=')) {
    if (req.headers['x-review-proof'] !== 'synthetic-proof') return send(409, {});
    if (req.url.endsWith('e'.repeat(32))) return send(200, { text: 'Gravity attracts objects.' });
    if (req.url.endsWith('c'.repeat(32))) return send(200, { text: 'Multiply the base by the perpendicular height, then divide by two.' });
    return send(200, { text: req.url.endsWith('a'.repeat(32)) ? 'Synthetic <b>answer</b>' : 'Motion' });
  }
  if (req.url === '/api/tutor/assignments?desktop=1' && req.method === 'GET') {
    assignmentReads.push(req.method);
    await pendingAssignmentList;
    if (retrySession && assignmentReads.length === 1) return send(limitedSession ? 429 : deniedSession ? 403 : 503, { message: 'Canvas unavailable' });
    return send(200, { assignment_selection: syntheticAssignmentScope, assignments: [
      { id: '823', course_id: '413', title: 'Synthetic <b>geometry</b>', course: 'Synthetic math',
        due_date: '2026-12-12', private_field: 'ignored' },
      { id: 'malformed', course_id: '413', title: 'Malformed assignment' },
      ...(offerCourse ? [
        { id: '27', course_id: '98', title: 'Practice exam', course: selectedStudy.course, due_date: '2099-12-08' },
        { id: '25', course_id: '98', title: 'Vectors', course: selectedStudy.course, due_date: '2099-12-07' },
      ] : offerDeadline ? [
        { id: '25', course_id: '98', title: selectedStudy.title, course: selectedStudy.course, due_date: '2099-12-07' },
        { id: '26', course_id: '98', title: selectedStudy.title, course: selectedStudy.course, due_date: '2099-12-09' },
      ] : agendaCanvas || process.argv.includes('--study-offers-only') ? [
        { id: '25', course_id: '98', title: selectedStudy.title, course: selectedStudy.course },
      ] : []),
      ...(process.argv.some(flag => flag.startsWith('--scheduled-materials')) ? [
        ...(courseSession ? [
          { id: '28', course_id: '98', title: 'Linear equations', course: 'Synthetic Algebra', due_date: '2099-12-21' },
          { id: '29', course_id: '98', title: 'Practice exam', course: 'Synthetic Algebra', due_date: '2099-12-22' },
          { id: '30', course_id: '98', title: 'Old exam', course: 'Synthetic Algebra', due_date: '2020-12-22' },
        ] : []),
        ...(splitSession || deadlineSession ? [{ id: '26', course_id: '98', title: 'Synthetic automatic session',
          course: 'Synthetic Algebra', due_date: '2026-12-11' }] : []),
        { id: '25', course_id: '98', title: numbered ? 'Ch. 04 geometry' : courseQuiz ? 'Triangle area and height' : 'Synthetic automatic session',
          course: 'Synthetic Algebra', due_date: courseQuiz ? '2099-12-29' : courseSession ? '2099-12-18' : '2026-12-18' },
      ] : []),
      ...(ambiguousMatch ? [{ id: '26', course_id: '98', title: 'Synthetic geometry review', course: 'Synthetic Algebra' }] : []),
      ...(process.argv.includes('--course-practice-only') || process.argv.includes('--shared-panel-only') ? [
        { id: '24', course_id: '98', title: 'Another exercise', course: 'Synthetic Algebra' },
        { id: '25', course_id: '98', title: 'Synthetic geometry review', course: 'synthetic   algebra' },
      ] : []),
    ] });
  }

  const check = spawnSync('python', ['-c', guard, JSON.stringify([
    'http://' + req.headers.host + req.url,
    Object.fromEntries(Object.entries(req.headers).filter(([name]) => ['origin', 'referer'].includes(name))),
  ])], { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', timeout: 5000, windowsHide: true });
  if (check.status !== 0 || check.stdout.trim()) {
    send(403, { reply: check.status === 0 ? check.stdout.trim() : 'Synthetic CSRF check failed' });
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  if (req.url === '/api/tutor/voice') {
    received.push({ route: 'voice', contentType: req.headers['content-type'], length: raw.length });
    return send(200, { text: process.argv.includes('--voice-command-only') ? 'Start studying.' : 'Explain the synthetic parabola.' });
  }
  const body = JSON.parse(raw.toString('utf8'));
  if (req.url === '/api/learning-notes/review/schedule') {
    scheduledReviews.push(body);
    return send(200, { saved: true });
  }
  if (req.url === '/api/tutor/assignment-materials/desktop/card') {
    if (notesOff) return send(409, { error: 'notes_disabled' });
    savedQuizCards.push(body);
    return send(200, body.review_tomorrow === true ? { saved: true, review_due: '2026-12-19' } : { saved: true });
  }
  if (req.url === '/api/tutor/assignment-materials/desktop') {
    if (body.assignment_selection !== syntheticAssignmentScope ||
        body.assignment_ref?.course_id !== '98' || body.assignment_ref?.assignment_id !== '25') {
      return send(409, { message: 'Wrong assignment' });
    }
    if (heldMaterials) {
      const hold = heldMaterials;
      hold.started = true;
      await new Promise(resolve => {
        hold.release = resolve;
        res.once('close', () => { hold.aborted = !res.writableFinished; resolve(); });
      });
      if (res.destroyed) return;
    }
    return send(200, {
      title: 'Triangle area and height',
      supports_course_labels: true,
      ...(!splitSession ? { supports_card_review: true } : {}),
      content: (offerCourse || splitSession || courseQuiz || deadlineQuiz || process.argv.includes('--scheduled-materials-quiz-only') ?
        'A triangle is a polygon with three sides. ' : '') + 'Assignment directions: Draw a triangle and label its base.\n\nGeometry guide: The height is perpendicular to the base.\n\nCompare <b>two triangles</b> with the same area.' +
        (splitSession ? ' A wall can be perpendicular to a flat base.' : ''),
      skipped_count: 1,
    });
  }
  if (req.url === '/api/tutor/monitoring-frame') {
    if (req.headers.origin !== 'http://' + req.headers.host) return send(403, { error: 'same_origin_required' });
    monitoringFrames.push(body);
    if (heldMonitoringReply) {
      const hold = heldMonitoringReply;
      heldMonitoringReply = undefined;
      await new Promise(resolve => {
        hold.release = resolve;
        res.once('close', () => { hold.aborted = !res.writableFinished; resolve(); });
      });
      if (res.destroyed) return;
    }
    return send(200, { reply: 'What operation would you try on both sides?' });
  }
  if (req.url === '/api/today/timeline/move') {
    moveRequests.push(body);
    if (body.expected_plan_revision !== currentAgendaRevision || moveOutcome === 'stale') {
      return send(409, { message: 'This study block changed. Review the updated schedule.',
        error_code: 'move_review_changed', saved: false });
    }
    if ((moveOutcome.startsWith('morning') && body.preview && body.start !== '07:45') ||
        moveOutcome === 'both-full' || (moveOutcome === 'no-opening' && body.destination_date === '2026-12-06')) {
      return send(422, { message: 'No opening.', error_code: 'no_study_opening', saved: false });
    }
    if (moveOutcome === 'unavailable') {
      return send(503, { message: 'Calendar availability could not be checked.', saved: false });
    }
    const block = { start: moveOutcome === 'morning-invalid' ? '07:59' : moveOutcome === 'morning' ? '08:00' : body.earlier && moveOutcome !== 'wrong-direction' ? '13:30' : body.find_opening ? '15:00' : body.start, label: '3:00 PM – 3:25 PM' };
    const reviewed = { block_id: selectedStudy.block_id, date: selectedStudy.date,
      plan_revision: currentAgendaRevision, timezone_label: 'America/Los_Angeles', marker: 'server-owned-review-payload' };
    const expanded = body.destination_date !== undefined || body.duration_minutes !== undefined;
    if (expanded) {
      const duration = body.find_opening && (body.allow_shorter || moveOutcome === 'fit-forced') && moveOutcome.startsWith('fit-')
        ? 12 : body.duration_minutes ?? selectedStudy.planned_minutes;
      const [hour, minute] = block.start.split(':').map(Number);
      const endMinute = hour * 60 + minute + duration;
      const end = [Math.floor(endMinute / 60), endMinute % 60].map(part => String(part).padStart(2, '0')).join(':');
      Object.assign(block, { date: body.destination_date ?? selectedStudy.date, duration_minutes: duration,
        end, label: block.start === '08:00' ? '8:00 AM - 8:15 AM' : block.start === '13:30' ? '1:30 PM - 1:45 PM' : '3:00 PM – 3:' + String(endMinute % 60).padStart(2, '0') + ' PM' });
      Object.assign(reviewed, { destination_date: block.date, duration_minutes: duration, details: { block } });
      if (moveOutcome === 'mismatched') reviewed.destination_date = selectedStudy.date;
    }
    if (body.preview === true) {
      const allowed = moveOutcome !== 'denied';
      return send(200, { preview: true, saved: false, allowed, reviewed, block,
        found_opening: body.find_opening, warnings: [], conflicts: [],
        ...(moveOutcome === 'fit-forced' || (moveOutcome === 'fit-shorter' && body.allow_shorter) ? { shortened: true } : {}),
        summary: allowed ? 'Moves to ' + block.label + (expanded ? ' on ' + block.date : '') +
          (body.find_opening ? '.' : '. It overlaps a busy time on your calendar.') :
          'That would overlap another study block.' });
    }
    if (moveOutcome === 'uncertain') {
      return send(500, { message: 'Synthetic response lost' });
    }
    if (expanded) {
      selectedMovedAway = block.date !== selectedStudy.date;
      currentAgendaRevision = '5'.repeat(64);
      return send(200, { saved: true, block, placed: { block_id: selectedStudy.block_id, date: block.date,
        duration_minutes: block.duration_minutes } });
    }
    selectedStudy.time_slot = block.label;
    agendaItems[2].label = block.label;
    const [hour, minute] = body.start.split(':').map(Number);
    agendaItems[2].start_minute = hour * 60 + minute;
    currentAgendaRevision = '4'.repeat(64);
    return send(200, { saved: true, block });
  }
  if (req.url === '/api/active/start') {
    studyWrites.push({ route: 'start', body });
    if (body.reviewed_block && (body.reviewed_block.block_id !== selectedStudy.block_id ||
        body.reviewed_block.date !== selectedStudy.date || body.reviewed_block.revision !== currentAgendaRevision)) {
      return send(409, { error: 'study_block_changed' });
    }
    if (concurrentStart) {
      concurrentStart = false;
      active = { id: 91, title: 'Synthetic concurrent session', state: 'running', active_seconds: 12 };
      return send(409, { error: 'session_in_progress', session: active });
    }
    active = { ...(body.reviewed_block ? selectedStudy : body),
      id: 92, state: 'running', active_seconds: 0, paused_seconds: 0, pause_count: 0 };
    return send(201, { session: active });
  }
  if (active && req.url === '/api/active/' + active.id + '/heartbeat') {
    if (rejectBarUpdate) return send(503, { error: 'Synthetic failure' });
    studyWrites.push({ route: 'heartbeat', body });
    active = { ...active, ...body };
    return send(200, { session: active });
  }
  if (req.url === '/api/active/92/finish') {
    studyWrites.push({ route: 'finish', body });
    const session = { ...active, ...body, state: body.completed ? 'completed' : 'abandoned' };
    if (finishResponse === 'mismatched') return send(200, { session: { ...session, id: 93 } });
    active = null;
    return send(200, { session, plan_update: finishResponse === 'plan-unavailable' ? 'unavailable' : undefined });
  }
  if (req.url === '/api/tutor/vision') {
    received.push({ route: 'vision', body });
    return send(200, { reply: 'Start with rise over run.', conversation_id: 14,
      step_token: 'synthetic-step-' + received.length });
  }
  if (req.url === '/api/tutor') {
    received.push({ route: 'tutor', body });
    await pendingAssignmentReply;
    if (assignmentExpired && body.assignment_selection) {
      return send(409, { error: 'assignment_selection_changed', message: 'Your Canvas selection expired.' });
    }
    return send(200, { reply: 'Synthetic tutor response.', conversation_id: 14 });
  }
  return send(404, { error: 'unknown_route' });
});

async function until(f, description) {
  for (let count = 0; count < 110; count++) {
    const result = await f();
    if (result) return result;
    await pause(50);
  }
  throw new Error('Timed out waiting for ' + description);
}

async function click(window, selector, { allowDisabled = false } = {}) {
  window.focus();
  const contents = window.webContents;
  const point = await until(() => contents.executeJavaScript(
    '(async () => { const target = document.querySelector(' + JSON.stringify(selector) + ');' +
    'if (!document.hasFocus() || !target || (target.disabled && !' + allowDisabled + ')' +
    ' || target.closest("[hidden]")) return null;' +
    'target.scrollIntoView({ block: "nearest" });' +
    'await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));' +
    'const r = target.getBoundingClientRect();' +
    'const x = Math.floor(r.x + r.width / 2); const y = Math.floor(r.y + r.height / 2);' +
    'return target.contains(document.elementFromPoint(x, y)) ? { x, y } : null; })()'
  ), 'a focused and hit-testable ' + selector);
  contents.sendInputEvent({ type: 'mouseMove', ...point });
  contents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
  contents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
  if (process.argv.includes('--screen-monitoring-only') && !contents.isDestroyed()) {
    await pause(50);
  }
}

function script(window, source) {
  return window.webContents.executeJavaScript(source);
}

async function setQuestion(window, question) {
  await script(window, 'document.querySelector("#question").value = ' + JSON.stringify(question) +
    '; document.querySelector("#question").dispatchEvent(new Event("input"));');
}

function readText(window, selector) {
  return script(window, 'document.querySelector(' + JSON.stringify(selector) + ').textContent');
}

function shownControl(window, id) {
  return script(window, '!document.getElementById(' + JSON.stringify(id) + ').hidden');
}

async function checkLocalReader(panel, expected, id = 'read-reply') {
  if (!process.argv.includes('--test-local-speech')) return;
  await until(() => shownControl(panel, id), 'installed local voice');
  await script(panel, `(() => {
    const speak = window.nativeSpeak ??= speechSynthesis.speak.bind(speechSynthesis);
    window.played = [];
    speechSynthesis.speak = utterance => {
      window.played.push({ local: utterance.voice?.localService, text: utterance.text });
      utterance.volume = 0;
      speak(utterance);
    };
    document.getElementById('${id}').click();
  })()`);
  assert.deepEqual(await script(panel, 'window.played'), []);
  await click(panel, '#' + id);
  await until(() => script(panel, 'document.getElementById("' + id + '").dataset.playback === "speaking"'), 'local speech started');
  assert.deepEqual(await script(panel, 'window.played'), [{ local: true, text: expected }]);
  await click(panel, '#' + id);
  await until(() => script(panel, 'document.getElementById("' + id + '").dataset.playback === "idle"'), 'local speech stopped');
  await script(panel, 'speechSynthesis.speak = window.nativeSpeak; true');
  console.log('PASS installed local speech start and stop on synthetic reply at zero volume');
}

async function dragSelection(win, selector, expression, move = false) {
  const { rect, initial } = await script(win, `(async () => {
    const el = document.querySelector('${selector}');
    el.scrollIntoView({ block: 'center' });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { rect: el.getBoundingClientRect().toJSON(), initial: ${expression} };
  })()`);
  const anchorX = move ? (initial.left + initial.right) / 2 : initial.right;
  const anchorY = move ? (initial.top + initial.bottom) / 2 : initial.bottom;
  const startX = Math.round(rect.left + anchorX * rect.width / 100);
  const startY = Math.round(rect.top + anchorY * rect.height / 100);
  const x = startX + (move ? 1 : -1) * Math.round(.08 * rect.width);
  const y = startY - Math.round(.08 * rect.height);
  win.webContents.sendInputEvent({ type: 'mouseMove', x: startX, y: startY });
  await pause(40);
  win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: startX, y: startY });
  await pause(40);
  win.webContents.sendInputEvent({ type: 'mouseMove', modifiers: ['leftButtonDown'], x, y });
  await pause(40);
  win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x, y });
  await pause(40);
  const final = await script(win, expression);
  if (move) {
    assert.ok(Math.abs(final.right - final.left - (initial.right - initial.left)) < 1e-6);
    assert.ok(Math.abs(final.bottom - final.top - (initial.bottom - initial.top)) < 1e-6);
  } else {
    assert.equal(final.left, initial.left);
    assert.equal(final.top, initial.top);
  }
  assert.ok(Math.abs(initial.right - final.right - (move ? -8 : 8)) < 2);
  assert.ok(Math.abs(initial.bottom - final.bottom - 8) < 2);
}

async function captureForReview(window, filename) {
  if (!screenshots) return;
  mkdirSync(screenshots, { recursive: true });
  const result = await window.webContents.capturePage();
  assert.ok(!result.isEmpty(), 'synthetic visual capture returned a frame');
  const target = path.join(screenshots, filename);
  writeFileSync(target, result.toPNG());
  console.log('Wrote ' + target);
}

function workingSet() {
  const kilobytes = app.getAppMetrics().reduce((sum, process) => sum + process.memory.workingSetSize, 0);
  return Math.round(kilobytes / 1024) + ' MiB';
}

async function checkOverlayMove(reviewPanel) {
  const initialRevision = currentAgendaRevision;
  const priorWrites = studyWrites.length;
  assert.ok((await script(reviewPanel, 'window.studyAssistant.previewMove("synthetic-class-id", "15:00")')).error);
  assert.ok((await script(reviewPanel, 'window.studyAssistant.confirmMove("selected & block")')).error);
  assert.equal(moveRequests.length, 0, 'raw calendar and plan identifiers cannot access the move API');
  const reloadToday = async () => {
    await click(reviewPanel, '#show-agenda');
    await until(async () => !(await shownControl(reviewPanel, 'today-agenda')), 'close Today after move review');
    await click(reviewPanel, '#show-agenda');
    await until(() => shownControl(reviewPanel, 'agenda-items'), 'reopen Today for move review');
  };
  await click(reviewPanel, '.agenda-review');
  await until(() => shownControl(reviewPanel, 'study-review'), 'review with older server');
  assert.equal(await shownControl(reviewPanel, 'begin-study-move'), false, 'requires advertised reviewed-move support');
  supportsReviewedMove = true;
  await reloadToday();
  const beginMove = async () => {
    await click(reviewPanel, '.agenda-review');
    await until(async () => (await shownControl(reviewPanel, 'study-review')) &&
      (await shownControl(reviewPanel, 'begin-study-move')), 'Reschedule available');
    await click(reviewPanel, '#begin-study-move');
    await until(() => shownControl(reviewPanel, 'study-move'), 'same-day time entry');
    assert.equal(await script(reviewPanel, 'document.activeElement.id'), 'study-move-time');
  };
  const setMoveTime = async time => {
    await script(reviewPanel, '(() => { const input = document.querySelector("#study-move-time"); input.value = ' +
      JSON.stringify(time) + '; input.dispatchEvent(new Event("input")); })()');
  };
  await beginMove();
  assert.equal(await script(reviewPanel, 'document.getElementById("study-move-time").value'), '',
    'a display label alone cannot seed the start time');
  assert.equal(await script(reviewPanel, 'document.getElementById("preview-study-move").disabled'), true);
  assert.equal(await shownControl(reviewPanel, 'find-study-opening'), false);
  assert.match(await readText(reviewPanel, '#study-move-scope'), /another day/);
  assert.equal(await shownControl(reviewPanel, 'study-move-date-field'), false, 'older move server stays on Today');
  assert.equal(await shownControl(reviewPanel, 'study-move-duration-field'), false, 'older move server keeps length');
  assert.equal(await shownControl(reviewPanel, 'move-shorter'), false);
  assert.equal(await shownControl(reviewPanel, 'move-next'), false);
  assert.match(await readText(reviewPanel, '#study-move-zone'), /America\/Los_Angeles/);
  await setMoveTime('15:00');
  await captureForReview(reviewPanel, 'study-move-time.png');
  moveOutcome = 'denied';
  await click(reviewPanel, '#preview-study-move');
  await until(async () => /overlap another study block/.test(await readText(reviewPanel, '#study-move-status')),
    'hard conflict shown');
  assert.equal(await shownControl(reviewPanel, 'confirm-study-move'), false);
  moveOutcome = 'unavailable';
  await click(reviewPanel, '#preview-study-move');
  await until(async () => /Calendar availability/.test(await readText(reviewPanel, '#study-move-status')),
    'provider unavailable');
  assert.equal(await shownControl(reviewPanel, 'confirm-study-move'), false);

  moveOutcome = 'warning';
  await click(reviewPanel, '#preview-study-move');
  await until(() => shownControl(reviewPanel, 'confirm-study-move'), 'warning can be reviewed');
  assert.match(await readText(reviewPanel, '#study-move-status'), /overlaps a busy time/);
  assert.equal(await script(reviewPanel, 'document.activeElement.id'), 'confirm-study-move');
  await captureForReview(reviewPanel, 'study-move-preview.png');
  await script(reviewPanel, 'document.getElementById("confirm-study-move").click()');
  assert.ok(moveRequests.every(request => request.preview === true), 'review and synthetic click write nothing');
  await setMoveTime('15:10');
  assert.equal(await shownControl(reviewPanel, 'confirm-study-move'), false, 'editing the time cancels its review');
  reviewPanel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await until(async () => !(await shownControl(reviewPanel, 'study-move')), 'Escape cancels time change');
  assert.equal(await script(reviewPanel, 'document.activeElement.id'), 'begin-study-move');
  await click(reviewPanel, '#cancel-study-review');
  await until(() => shownControl(reviewPanel, 'agenda-items'), 'Today after canceling the review');

  agendaItems[2].start_minute = 1440;
  await reloadToday();
  await beginMove();
  assert.equal(await script(reviewPanel, 'document.getElementById("study-move-time").value'), '',
    'an out-of-range planner minute leaves manual entry available');
  await setMoveTime('15:00');
  const beforeStalePreview = moveRequests.length;
  currentAgendaRevision = '2'.repeat(64);
  await click(reviewPanel, '#preview-study-move');
  await until(async () => (await shownControl(reviewPanel, 'agenda-items')) &&
    /block changed/.test(await readText(reviewPanel, '#study-status')), 'stale preview reloads Today');
  assert.equal(await shownControl(reviewPanel, 'confirm-study-move'), false);
  assert.deepEqual(moveRequests.slice(beforeStalePreview).map(request => request.preview), [true],
    'a stale revision never offers or sends a save');
  currentAgendaRevision = initialRevision;
  await reloadToday();

  await beginMove();
  await setMoveTime('15:00');
  await click(reviewPanel, '#preview-study-move');
  await until(() => shownControl(reviewPanel, 'confirm-study-move'), 'review before stale confirmation');
  moveOutcome = 'stale';
  await click(reviewPanel, '#confirm-study-move');
  await until(async () => (await shownControl(reviewPanel, 'agenda-items')) &&
    /block changed/.test(await readText(reviewPanel, '#study-status')), 'stale confirmation reloads Today');

  moveOutcome = 'uncertain';
  await beginMove();
  await setMoveTime('15:00');
  await click(reviewPanel, '#preview-study-move');
  await until(() => shownControl(reviewPanel, 'confirm-study-move'), 'review before an uncertain confirmation');
  await click(reviewPanel, '#confirm-study-move');
  await until(async () => (await shownControl(reviewPanel, 'agenda-items')) &&
    /could not confirm the move/.test(await readText(reviewPanel, '#study-status')), 'unknown outcome refreshes Today');

  moveOutcome = 'warning';
  await beginMove();
  await setMoveTime('15:00');
  await click(reviewPanel, '#preview-study-move');
  await until(() => shownControl(reviewPanel, 'confirm-study-move'), 'review before successful confirmation');
  await click(reviewPanel, '#confirm-study-move');
  await until(async () => /Session moved to 3:00 PM/.test(await readText(reviewPanel, '#study-status')) &&
    /3:00 PM/.test(await readText(reviewPanel, '#agenda-items')), 'confirmed time and refreshed Today');
  await until(() => script(reviewPanel, 'document.activeElement.id === "agenda-date"'),
    'focus returns to Today after confirming');
  const confirms = moveRequests.filter(request => request.preview === false);
  assert.equal(confirms.length, 3, 'one request for each explicit confirmation');
  assert.deepEqual(confirms.at(-1), {
    block_id: selectedStudy.block_id, date: selectedStudy.date, start: '15:00',
    expected_plan_revision: initialRevision, expected_timezone_label: 'America/Los_Angeles',
    reviewed: { block_id: selectedStudy.block_id, date: selectedStudy.date,
      plan_revision: initialRevision, timezone_label: 'America/Los_Angeles', marker: 'server-owned-review-payload' },
    preview: false,
  });
  assert.equal(studyWrites.length, priorWrites, 'rescheduling writes no timer state');

  supportsReviewedReschedule = true;
  await reloadToday();
  await beginMove();
  assert.equal(await shownControl(reviewPanel, 'study-move-date-field'), true);
  assert.equal(await shownControl(reviewPanel, 'study-move-duration-field'), true);
  assert.equal(await script(reviewPanel, 'document.getElementById("study-move-time").value'), '15:00',
    'reschedule starts with the current planner time');
  assert.equal(await script(reviewPanel, 'document.getElementById("preview-study-move").disabled'), true,
    'unchanged values cannot be previewed as a move');
  assert.equal(await script(reviewPanel, 'document.querySelector("#study-move-date").value'), selectedStudy.date);
  assert.equal(await script(reviewPanel, 'document.querySelector("#study-move-duration").value'), '25');
  const beforeShortcuts = moveRequests.length;
  await script(reviewPanel, '$("move-later").click()');
  assert.equal(await script(reviewPanel, '$("study-move-time").value'), '15:00');
  for (const id of ['later', 'shorter', 'next']) await click(reviewPanel, '#move-' + id);
  await until(() => script(reviewPanel, '$("study-move-date").value === "2026-12-07"'), 'next day shortcut');
  assert.equal(await script(reviewPanel, '$("study-move-time").value'), '15:15');
  assert.equal(await script(reviewPanel, '$("study-move-duration").value'), '15');
  assert.equal(moveRequests.length, beforeShortcuts);
  await script(reviewPanel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await captureForReview(reviewPanel, 'study-shortcuts.png');
  for (const id of ['previous', 'earlier', 'longer']) await click(reviewPanel, '#move-' + id);
  assert.equal(await script(reviewPanel, '$("study-move-date").value'), selectedStudy.date);
  assert.equal(await script(reviewPanel, '$("study-move-time").value'), '15:00');
  assert.equal(await script(reviewPanel, '$("study-move-duration").value'), '25');
  assert.equal(await script(reviewPanel, '$("move-previous").disabled'), true);
  assert.equal(moveRequests.length, beforeShortcuts);
  const setField = async (id, value) => script(reviewPanel, '(() => { const input = document.getElementById(' +
    JSON.stringify(id) + '); input.value = ' + JSON.stringify(value) +
    '; input.dispatchEvent(new Event("input")); })()');
  await setField('study-move-date', '2026-12-07');
  await setField('study-move-duration', '40');
  await setMoveTime('16:00');
  await click(reviewPanel, '#cancel-study-move');
  await click(reviewPanel, '#begin-study-move');
  assert.equal(await script(reviewPanel, 'document.getElementById("study-move-date").value'), '2026-12-07');
  assert.equal(await script(reviewPanel, 'document.getElementById("study-move-duration").value'), '40');
  assert.equal(await script(reviewPanel, 'document.getElementById("study-move-time").value'), '16:00',
    'returning to Reschedule after Back preserves unconfirmed edits for the same session');
  assert.equal(await shownControl(reviewPanel, 'confirm-study-move'), false);
  await click(reviewPanel, '#cancel-study-move');
  await click(reviewPanel, '#cancel-study-review');
  await beginMove();
  assert.equal(await script(reviewPanel, 'document.getElementById("study-move-date").value'), selectedStudy.date);
  assert.equal(await script(reviewPanel, 'document.getElementById("study-move-duration").value'), '25');
  assert.equal(await script(reviewPanel, 'document.getElementById("study-move-time").value'), '15:00',
    'choosing a session again restores planner values');
  await setField('study-move-date', '2026-12-07');
  await setField('study-move-duration', '40');
  assert.equal(await shownControl(reviewPanel, 'confirm-study-move'), false, 'no save before previewing the exact slot');
  moveOutcome = 'mismatched';
  await click(reviewPanel, '#preview-study-move');
  await until(async () => /Refresh IntelliPlan/.test(await readText(reviewPanel, '#study-move-status')),
    'server preview with a different date is rejected');
  assert.equal(await shownControl(reviewPanel, 'confirm-study-move'), false);
  moveOutcome = 'warning';
  await click(reviewPanel, '#preview-study-move');
  await until(() => shownControl(reviewPanel, 'confirm-study-move'), 'review date and length change');
  assert.match(await readText(reviewPanel, '#study-move-status'), /3:40 PM.*2026-12-07/);
  await click(reviewPanel, '#move-shorter');
  await until(async () => !await shownControl(reviewPanel, 'confirm-study-move'), 'shortcut invalidates preview');
  await setField('study-move-duration', '45');
  assert.equal(await shownControl(reviewPanel, 'confirm-study-move'), false, 'editing the length invalidates review');
  await click(reviewPanel, '#preview-study-move');
  await until(() => shownControl(reviewPanel, 'confirm-study-move'), 'review changed length');
  await setField('study-move-date', '2026-12-08');
  assert.equal(await shownControl(reviewPanel, 'confirm-study-move'), false, 'editing the day invalidates review');
  await click(reviewPanel, '#preview-study-move');
  await until(() => shownControl(reviewPanel, 'confirm-study-move'), 'review changed day');
  await captureForReview(reviewPanel, 'study-reschedule-preview.png');
  await click(reviewPanel, '#confirm-study-move');
  await until(async () => /Session moved to 3:00 PM.*3:45 PM.*Dec 8/.test(await readText(reviewPanel, '#study-status')) &&
    !(await readText(reviewPanel, '#agenda-items')).includes('Synthetic moved'), 'rescheduled slot and refreshed Today');
  const expanded = moveRequests.at(-1);
  assert.equal(expanded.preview, false);
  assert.equal(expanded.date, selectedStudy.date);
  assert.equal(expanded.start, '15:00', 'changing the day and length preserves the current start time');
  assert.equal(expanded.destination_date, '2026-12-08');
  assert.equal(expanded.duration_minutes, 45);
  assert.equal(expanded.reviewed.details.block.end, '15:45');
  assert.equal(expanded.reviewed.marker, 'server-owned-review-payload');
  assert.equal(studyWrites.length, priorWrites, 'cross-day reschedule writes no timer state');

  selectedMovedAway = false;
  await reloadToday();
  console.log('PASS same-day fallback and exact reviewed date, start, and length changes');
}

async function checkStudyStarters(panel) {
  const hint = '[data-starter^="Help"]';
  const quiz = '[data-starter^="Quiz"]';
  const draft = () => script(panel, 'document.querySelector("#question").value');
  await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'next session for starter');
  await click(panel, hint);
  assert.equal(await draft(), 'Help me get started with ');
  assert.deepEqual(received, [], 'an idle starter does not send a tutor request');

  const title = 'Synthetic <img src=x onerror="window.syntheticInjected=true">\n  "orbital" mechanics';
  active = { id: 41, title, state: 'running', planned_minutes: 15 };
  await click(panel, '#refresh-session');
  await until(async () => (await readText(panel, '#session-title')) === title, 'active session for starter');
  const expectedQuiz = 'Quiz me on “' + title.replace(/\s+/g, ' ') + '”';
  await setQuestion(panel, 'My question about gravity');
  await click(panel, quiz);
  assert.equal(await draft(), 'My question about gravity');
  await setQuestion(panel, '');
  await script(panel, `document.querySelector(${JSON.stringify(quiz)}).click()`);
  assert.equal(await draft(), '', 'a synthetic starter click cannot insert context');
  await click(panel, quiz);
  assert.equal(await draft(), expectedQuiz);
  assert.equal(await script(panel, 'document.activeElement.id'), 'question');
  assert.equal(await script(panel, 'document.querySelector(".session img") === null && !window.syntheticInjected'), true);
  assert.deepEqual(received, [], 'preparing a contextual draft does not send it');

  active.state = 'paused';
  await click(panel, '#refresh-session');
  await until(async () => (await readText(panel, '#session-label')) === 'Paused', 'paused session for starter');
  assert.equal(await draft(), expectedQuiz, 'pausing retains the same session’s suggestion');
  active.id = 42;
  await click(panel, '#send');
  await until(async () => /active session changed/.test(await readText(panel, '#status')), 'stale contextual draft rejected');
  assert.equal(await draft(), '');
  assert.deepEqual(received, [], 'a replacement session with the same title is still different');

  await click(panel, hint);
  assert.equal(await draft(), 'Help me get started with “' + title.replace(/\s+/g, ' ') + '”');
  await setQuestion(panel, 'My revised question about gravity');
  active = null;
  await click(panel, '#refresh-session');
  await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'session ended before send');
  assert.equal(await draft(), 'My revised question about gravity');

  await setQuestion(panel, '');
  active = { id: 43, title, state: 'paused', planned_minutes: 15 };
  await click(panel, '#refresh-session');
  await until(async () => (await readText(panel, '#session-label')) === 'Paused', 'current session to send');
  await click(panel, quiz);
  await click(panel, '#send');
  await until(async () => (await readText(panel, '#conversation')).includes('Synthetic tutor response.'), 'sent starter reply');
  assert.equal(received.length, 1);
  assert.equal(received[0].body.messages[0].content, expectedQuiz);
  assert.equal(await script(panel, 'document.querySelector("#conversation img") === null && !window.syntheticInjected'), true);
  assert.deepEqual(studyWrites, [], 'study prompts do not write to the study session');
  console.log('PASS active study starters, draft preservation, plain-text titles, stale session checks, and explicit send');
}

async function checkAssignmentTutor(panel, assistant, origin) {
  assert.deepEqual(assignmentReads, [], 'opening Ask Plani never lists connected assignments');
  await script(panel, 'document.getElementById("open-assignments").click()');
  assert.deepEqual(assignmentReads, [], 'only a student click opens the Canvas picker');
  const choose = async () => {
    await click(panel, '#open-assignments');
    await until(() => shownControl(panel, 'assignment-picker'), 'Canvas assignment picker');
    assert.match(await readText(panel, '#assignment-options'), /Synthetic math.*Due.*Dec 12/);
    const options = await script(panel, 'Array.from(document.getElementById("assignment-options").options, o => o.value)');
    assert.equal(options.length, 2);
    assert.match(options[1], /^[a-f0-9-]{36}$/);
    await script(panel, '(() => { const picker = document.getElementById("assignment-options");' +
      'picker.selectedIndex = 1; picker.dispatchEvent(new Event("change")); })()');
    await click(panel, '#choose-assignment');
    await until(() => shownControl(panel, 'assignment-selected'), 'selected Canvas assignment');
    assert.equal(await readText(panel, '#assignment-title'), 'Synthetic <b>geometry</b>');
    assert.equal(await script(panel, 'document.querySelector("#assignment-title b")'), null);
    assert.match(await readText(panel, '#assignment-disclosure'), /When you send.*AI provider/);
    return options[1];
  };
  await click(panel, '#open-assignments');
  await until(() => shownControl(panel, 'assignment-picker'), 'Canvas assignment picker before canceling');
  await click(panel, '#cancel-assignment');
  assert.equal(await shownControl(panel, 'assignment-selected'), false);
  const selection = await choose();
  assert.deepEqual(received, [], 'listing and selecting do not call the tutor');
  assert.equal(await script(panel, 'document.getElementById("screen").disabled'), true);
  const combined = await script(panel, 'window.studyAssistant.ask("Question", "/9j/AAAA", ' +
    JSON.stringify(selection) + ')');
  assert.match(combined.error, /text question/);
  assert.deepEqual(received, [], 'an assignment cannot be combined with image tutoring');

  await setQuestion(panel, 'What is a perpendicular bisector?');
  await click(panel, '#send');
  await until(async () => (await readText(panel, '#conversation')).includes('Synthetic tutor response.'), 'Canvas tutor reply');
  assert.deepEqual(received[0], { route: 'tutor', body: {
    messages: [{ role: 'user', content: 'What is a perpendicular bisector?' }], conversation_id: null,
    assignment_ref: { course_id: '413', assignment_id: '823' }, assignment_selection: syntheticAssignmentScope,
  } });
  await click(panel, '#remove-assignment');
  await until(async () => !await shownControl(panel, 'assignment-selected'), 'Canvas assignment removed');
  await setQuestion(panel, 'Why does the Sun shine?');
  await click(panel, '#send');
  await until(() => received.length === 2, 'unattached text question');
  assert.equal(Object.hasOwn(received[1].body, 'assignment_ref'), false);
  assert.equal(received[1].body.conversation_id, null);
  await until(() => script(panel, '!document.getElementById("open-assignments").disabled'), 'plain reply completed');

  await choose();
  assignmentExpired = true;
  await setQuestion(panel, 'Another synthetic assignment question');
  await click(panel, '#send');
  await until(async () => /selection expired/.test(await readText(panel, '#status')), 'stale selection feedback');
  assert.equal(await shownControl(panel, 'assignment-selected'), false);
  assert.equal(await script(panel, 'document.getElementById("question").value'), '');
  console.log('PASS opt-in assignment picker, disclosure, explicit text send, removal, and stale selection');

  assignmentExpired = false;
  const cookies = session.defaultSession.cookies;
  const accountCookie = { url: origin, name: 'session', httpOnly: true };
  await cookies.set({ ...accountCookie, value: 'synthetic-owner-one' });
  assistant.setBar(true);
  const waitForBar = () => until(() => panel.isVisible() && panel.webContents.getURL().endsWith('/study-assistant-bar.html'),
    'return to bar after authentication changed');
  const reopen = async () => {
    await click(panel, '#expand');
    await until(() => panel.isVisible() && panel.webContents.getURL().endsWith('/study-assistant.html'),
      'fresh panel after authentication changed');
  };
  const releaseList = Promise.withResolvers();
  pendingAssignmentList = releaseList.promise;
  const expectedReads = assignmentReads.length + 1;
  await click(panel, '#open-assignments');
  await until(() => assignmentReads.length === expectedReads, 'in-flight Canvas list');
  await cookies.remove(origin, accountCookie.name);
  await waitForBar();
  pendingAssignmentList = undefined;
  releaseList.resolve();
  await cookies.set({ ...accountCookie, value: 'synthetic-owner-two' });
  await reopen();
  assert.equal(await shownControl(panel, 'assignment-picker'), false);

  await choose();
  const releaseReply = Promise.withResolvers();
  pendingAssignmentReply = releaseReply.promise;
  const expectedReplies = received.length + 1;
  await setQuestion(panel, 'Synthetic question from old account');
  await click(panel, '#send');
  await until(() => received.length === expectedReplies, 'in-flight assignment tutor reply');
  await cookies.set({ ...accountCookie, value: 'synthetic-owner-three' });
  await waitForBar();
  pendingAssignmentReply = undefined;
  releaseReply.resolve();
  await reopen();
  assert.equal(await shownControl(panel, 'assignment-selected'), false);
  assert.doesNotMatch(await readText(panel, '#conversation'), /old account|Synthetic tutor response/);
  console.log('PASS real desktop cookie logout and replacement suppress late Canvas data and replies');
}

async function main() {
  const origin = await new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port));
  });
  await session.defaultSession.cookies.set({ url: origin, name: 'synthetic_session',
    value: 'present', httpOnly: true, sameSite: 'lax' });
  const tray = new Tray(nativeImage.createFromPath(path.resolve(__dirname,
    '../../static/icons/icon-512.png')).resize({ width: 18, height: 18 }));
  tray.setToolTip('Synthetic IntelliPlan test');
  const opened = [];
  let selectedTextSize;
  let scheduledClick;
  const goalClicks = [];
  let goalDismissed = false;
  let proactiveSetting;
  let styleRecords = {};
  let levelRecords = {};
  let reviewRecords = {};
  const assistant = makeStudyAssistant({
    readStyles: () => styleRecords,
    writeStyles: value => { styleRecords = value; return true; },
    readReviews: () => reviewRecords,
    writeReviews: value => { reviewRecords = value; return true; },
    readLevels: () => levelRecords,
    writeLevels: value => { levelRecords = value; return true; },
    origin: () => origin,
    userAgent: () => 'IntelliPlanSyntheticDesktopTest',
    openActive: (_reload, selection) => opened.push(selection || 'active'),
    openTutor: () => opened.push('tutor'),
    openCalendar: pathname => opened.push(pathname),
    openLogin: () => opened.push('login'),
    openApp: () => opened.push('app'),
    hideBar: () => assistant.setBar(false),
    readTextSize: () => selectedTextSize,
    writeTextSize: value => {
      selectedTextSize = value;
      return true;
    },
    onStudyGoal: open => { goalClicks.push(open); return () => { goalDismissed = true; }; },
    onScheduledStart: open => { scheduledClick = open; },
    readProactive: () => proactiveSetting,
    writeProactive: value => { proactiveSetting = value; return true; },
  });
  if (agendaCanvas) {
    active = null;
    agendaState = 'ready';
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    await until(() => shownControl(panel, 'show-agenda'), 'agenda ready');
    await setQuestion(panel, 'Keep my draft');
    await click(panel, '#show-agenda');
    await until(() => shownControl(panel, 'agenda-items'), 'items');
    await click(panel, '.agenda-review');
    await until(() => shownControl(panel, 'offer-materials'), 'materials option');
    const isChecked = await script(panel, 'document.querySelector("#offer-canvas").checked');
    assert.equal(isChecked, false);
    await click(panel, '#offer-canvas');
    assert.deepEqual(assignmentReads, []);
    concurrentStart = agendaConflict;
    await click(panel, '#start-reviewed-study');
    if (agendaConflict) {
      await until(async () => (await readText(panel, '#session-title')) === 'Synthetic concurrent session' &&
        await shownControl(panel, 'agenda-items'), 'existing session');
      assert.equal(assistant.hasManagedSession(), false);
      assert.deepEqual(assignmentReads, []);
      assert.equal(await shownControl(panel, 'assignment-picker'), false);
      assistant.suspend();
      tray.destroy();
      console.log('PASS no Canvas lookup for concurrent start');
      return;
    }
    await until(() => shownControl(panel, 'assignment-match'), 'match');
    const matchTitle = await readText(panel, '#assignment-match-title');
    assert.equal(matchTitle, selectedStudy.title);
    await click(panel, '#cancel-assignment');
    const currentDraft = await script(panel, 'document.querySelector("#question").value');
    assert.equal(currentDraft, 'Keep my draft');
    assert.deepEqual(assignmentReads, ['GET']);
    assistant.suspend();
    tray.destroy();
    console.log('PASS agenda Canvas');
    return;
  }
  if (process.argv.includes('--skill-panel-only')) {
    const mixed = process.argv.includes('--mixed-round');
    const negative = process.argv.includes('--negative-coefficients');
    const memory = process.argv.includes('--skill-memory');
    reviewRecords[studyOfferScope] = [{ level: negative ? 11 : 6, stage: 0, due: 1 }];
    if (memory) Object.assign(reviewRecords[studyOfferScope][0], { recent: '11001', lastDay: 5 });
    if (mixed) {
      reviewRecords[studyOfferScope].push({level: 2, stage: 3, due: 2}, {level: 1, stage: 0, due: 3});
      assistant.setBar(true);
    }
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    await until(() => shownControl(panel, 'skill-launch'), 'ready');
    await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(panel, 'skill-launch.png');
    if (mixed) {
      assistant.dismiss();
      await until(() => shownControl(panel, 'expand'), 'collapsed bar');
      assistant.toggle();
      await until(() => shownControl(panel, 'skill-launch'), 'due reviews after reopening');
    }
    await click(panel, '#skill-launch');
    await until(() => script(panel, 'document.getElementById("skill-dialog").open'), 'practice');
    assert.equal(await shownControl(panel, 'skill-memory'), memory);
    if (memory) {
      assert.match(await readText(panel, '#skill-feedback'), negative ? /negative coefficient/ : /fraction alone/);
      assert.equal(await readText(panel, '#skill-memory'), 'Independent on 3 of 5 practice days');
      assert.equal(await script(panel, 'document.querySelectorAll("#skill-memory .independent").length'), 3);
      await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await captureForReview(panel, 'skill-memory.png');
    }
    await panel.webContents.insertText('999');
    await click(panel, '#skill-check');
    assert.match(await readText(panel, '#skill-feedback'), /Subtract|Add/);
    assert.equal(await shownControl(panel, 'skill-save'), false);
    panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await until(() => script(panel, 'document.getElementById("skill-input").value === "" && !document.getElementById("skill-dialog").open'), 'discarded answer');
    assert.equal(reviewRecords[studyOfferScope][0].stage, 0);
    await click(panel, '#skill-launch');
    await until(() => script(panel, 'document.getElementById("skill-dialog").open'), 'retry');
    const eq = await readText(panel, '#skill-equation');
    const match = negative ? eq.match(/^(-\d+)x ([+-]) (\d+) = (-?\d+)$/)
      : eq.match(/^x \/ (\d+) ([+-]) (\d+) = (-?\d+)$/);
    if (negative) assert.equal(await readText(panel, '#skill-heading'), 'Review negative coefficients');
    const divisor = parseInt(match[1]);
    const operator = match[2];
    const offset = parseInt(match[3]);
    const rhs = parseInt(match[4]);
    const isolated = operator === '+' ? rhs - offset : rhs + offset;
    const answer = negative ? isolated / divisor : isolated * divisor;
    await click(panel, '#skill-input');
    await panel.webContents.insertText(String(answer));
    if (process.argv.includes('--guided-only')) {
      await click(panel, '#skill-hint');
      const feedback = await readText(panel, '#skill-feedback');
      assert.match(feedback, /Add|Subtract/);
      const inputValue = await script(panel, 'document.getElementById("skill-input").value');
      assert.strictEqual(inputValue, String(answer));
      await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await captureForReview(panel, 'skill-guided.png');
      await click(panel, '#skill-hint');
      const feedback2 = await readText(panel, '#skill-feedback');
      assert.match(feedback2, /Multiply/);
      const hintVisible = await shownControl(panel, 'skill-hint');
      assert.strictEqual(hintVisible, false);
      await click(panel, '#skill-check');
      const checkFeedback = await readText(panel, '#skill-feedback');
      assert.match(checkFeedback, /Correct/);
      if (process.argv.includes('--retry-only')) {
        assert.strictEqual(await shownControl(panel, 'skill-again'), true);
        await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        await captureForReview(panel, 'skill-again.png');
        await click(panel, '#skill-again');
        await until(() => script(panel, 'document.activeElement.id === "skill-input"'), 'input focus');
        assert.strictEqual(reviewRecords[studyOfferScope][0].stage, 0);

        await captureForReview(panel, 'skill-retry.png');
        const equation = await readText(panel, '#skill-equation');
        const match = equation.match(/^x \/ (\d+) ([+-]) (\d+) = (-?\d+)$/);
        const divisor = parseInt(match[1]);
        const operator = match[2];
        const offset = parseInt(match[3]);
        const rhs = parseInt(match[4]);

        const newAnswer = (operator === '+' ? rhs - offset : rhs + offset) * divisor;

        assert.notStrictEqual(newAnswer, answer);

        await panel.webContents.insertText(String(newAnswer));
        await click(panel, '#skill-check');
        assert.strictEqual(await shownControl(panel, 'skill-again'), false);
        await click(panel, '#skill-save');
        await until(() => reviewRecords[studyOfferScope][0].stage === 1, 'saved');
        if (memory) assert.equal(reviewRecords[studyOfferScope][0].recent, '10010', 'retry preserves guided first solve');
      } else {
        await click(panel, '#skill-save');
        await until(() => reviewRecords[studyOfferScope][0].due > 1, 'saved');
        assert.strictEqual(reviewRecords[studyOfferScope][0].stage, 0);
        const skillLaunchVisible = await shownControl(panel, 'skill-launch');
        assert.strictEqual(skillLaunchVisible, true);
      }
      console.log('Guided workflow passed');
      assistant.suspend();
      tray.destroy();
      return;
    }
    await click(panel, '#skill-check');
    assert.match(await readText(panel, '#skill-feedback'), /Correct/);
    assert.equal(reviewRecords[studyOfferScope][0].stage, 0);
    await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(panel, 'skill-solved.png');
    if (mixed) {
      assert.match(await readText(panel, '#skill-next'), /review addition/);
      await click(panel, '#skill-next');
      await until(async () => (await readText(panel, '#skill-progress')) === 'Skill 2 of 3', 'round advanced');
      assert.equal(await readText(panel, '#skill-heading'), 'Review addition');
      assert.equal(await shownControl(panel, 'skill-memory'), false);
      if (memory) assert.equal(reviewRecords[studyOfferScope].find(row => row.level === 6).recent, '10011');
      assert.equal(reviewRecords[studyOfferScope].find(row => row.level === 6).stage, 1);
      assert.equal(await script(panel, 'document.getElementById("skill-input").value'), '');
      await click(panel, '#skill-close');
      assert.equal(reviewRecords[studyOfferScope].find(row => row.level === 1).stage, 0);
      assistant.suspend();
      tray.destroy();
      console.log('PASS mixed review and panel reopen');
      return;
    }
    await click(panel, '#skill-save');
    await until(() => reviewRecords[studyOfferScope][0].stage === 1, 'saved');
    await until(() => script(panel, 'document.getElementById("skill-launch").hidden'), 'hidden');
    assistant.suspend();
    tray.destroy();
    console.log('PASS panel skill review');
    return;
  }
  const earlyOffer = process.argv.includes('--early-offer-only');
  if (offerDeadline || offerCourse || earlyOffer || process.argv.includes('--study-offers-only') || process.argv.includes('--stale-offer-only')) {
    active = null;
    supportsReviewedMove = supportsReviewedReschedule = true;
    agendaState = 'ready';
    selectedStudy.date = '2026-12-07';
    agendaItems.push(...agendaItems.splice(2, 1));
    studyOfferCandidate = { block: selectedStudy.block_id, date: selectedStudy.date, revision: agendaRevision,
      occurrence: 'f'.repeat(64), seconds_until: 180, seconds_remaining: 270 };
    const imminent = process.argv.includes('--stale-offer-only');
    if (imminent) Object.assign(studyOfferCandidate, { seconds_until: 2, seconds_remaining: 92 });
    if (earlyOffer) Object.assign(studyOfferCandidate, { seconds_until: 900, seconds_remaining: 990 });
    proactiveSetting = { scope: studyOfferScope, mode: earlyOffer ? 'active' : 'gentle' };
    assistant.setBar(true);
    const bar = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'visible Study Bar');
    assert.equal(await shownControl(bar, 'review-study-offer'), false);
    await assistant.checkScheduled();
    await until(() => shownControl(bar, 'review-study-offer'), 'real upcoming offer in Study Bar');
    assert.equal(await readText(bar, '#review-study-offer'), imminent ? 'Study in 1m' : earlyOffer ? 'Study in 15m' : 'Study in 3m');
    assert.equal(await script(bar, 'review.title'), 'Review study session starting in ' + (imminent ? '1 minute' : earlyOffer ? '15 minutes' : '3 minutes'));
    assert.equal(await script(bar, 'review.scrollWidth <= review.clientWidth && document.body.scrollWidth <= document.body.clientWidth'), true);
    if (imminent) {
      await until(async () => (await readText(bar, '#review-study-offer')) === 'Study now', 'minute countdown reaches start');
      assert.equal(await script(bar, 'review.hasAttribute("data-now")'), true);
    }
    await script(bar, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(bar, imminent ? 'bar-now.png' : earlyOffer ? 'bar-early.png' : 'bar-countdown.png');
    if (earlyOffer) {
      await click(bar, '#dismiss-study-offer');
      await until(() => shownControl(bar, 'expand'), 'compact bar restored on dismissal');
      assert.equal(await script(bar, 'document.activeElement === expand'), true);
      assert.equal(await script(bar, 'window.studyAssistant.studyOfferStatus()'), null);
      assert.deepEqual(studyWrites, []);
      assistant.suspend();
      tray.destroy();
      console.log('PASS 15-minute reminder fits and dismisses without starting a session');
      return;
    }
    assert.deepEqual(opened, []);
    if (process.argv.includes('--offer-outage')) {
      offerOffline = true;
      await assistant.checkScheduled();

      assert.equal(await readText(bar, '#review-study-offer'), 'Study in 3m');
      await click(bar, '#review-study-offer');

      await until(async () => (await readText(bar, '#review-study-offer')) === 'Retry', 'retry available');

      assert.deepEqual(studyWrites, []);
      assert.equal(proactiveSetting.history.length, 1);

      await pause(160);
      await captureForReview(bar, 'bar-retry.png');

      offerOffline = false;
    }
    await script(bar, 'document.getElementById("review-study-offer").click()');
    assert.deepEqual(opened, [], 'scripted click does not open the app');
    if (process.argv.includes('--stale-offer-only')) {
      currentAgendaRevision = '2'.repeat(64);
      await click(bar, '#review-study-offer');
      await until(() => readText(bar, '#agenda-status').then(status => status.includes('changed')).catch(() => false),
        'changed schedule rejected');
      assert.equal(await shownControl(bar, 'study-review'), false);
      assert.deepEqual(studyWrites, []);
      assert.deepEqual(assignmentReads, []);
      assert.deepEqual(opened, []);
      await click(bar, '#show-agenda');
      await until(async () => (await readText(bar, '#session-label')) === 'Up next', 'return to regular plan');
      assistant.suspend();
      tray.destroy();
      console.log('PASS changed reminder cannot select or start a replacement block');
      return;
    }
    await click(bar, '#review-study-offer');
    await until(() => script(bar, 'document.getElementById("study-review")?.hidden === false').catch(() => false),
      'the bar becomes a review panel');
    await script(bar, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(bar, 'study-offer-review.png');
    assert.equal(await readText(bar, '#study-review-title'), selectedStudy.title);
    assert.equal(opened.length, 0);
    assert.equal(active, null);
    assert.equal(studyWrites.length, 0);

    await click(bar, '#begin-study-move');
    await until(() => shownControl(bar, 'study-move'), 'reschedule available');
    await click(bar, '#cancel-study-move');

    assert.deepEqual(assignmentReads, []);
    assert.equal(await script(bar, 'document.querySelector("#offer-canvas").checked'), false);
    await click(bar, '#offer-canvas');
    await click(bar, '#start-reviewed-study');
    await until(() => assistant.hasManagedSession(), 'managed clock');
    assert.equal(studyWrites[0].body.reviewed_block.block_id, selectedStudy.block_id);
    assert.equal(studyWrites[0].body.reviewed_block.date, selectedStudy.date);
    assert.equal(studyWrites[0].body.reviewed_block.revision, agendaRevision);

    await until(() => shownControl(bar, 'tutor-panel'), 'tutor ready');
    if (offerCourse) {
      await until(() => shownControl(bar, 'course-options'), 'course suggestions');
      assert.deepEqual(await script(bar, 'Array.from(document.querySelectorAll("#course-options strong"), el => el.textContent)'), ['Vectors', 'Practice exam']);
      assert.equal(await script(bar, '!document.querySelector("#course-options input:checked") && $("quiz-deadline").disabled'), true);
      await captureForReview(bar, 'offer-course.png');
      await click(bar, '#course-options input');
      await click(bar, '#quiz-deadline');
      await until(() => shownControl(bar, 'drill'), 'course quiz');
    } else if (offerDeadline) {
      await until(() => shownControl(bar, 'deadline-choice'), 'choose deadline');
      assert.equal(await script(bar, '$("deadline-choice").options.length === 3 && $("read-deadline").disabled'), true);
      await click(bar, '#browse-assignments');
      assert.equal(await shownControl(bar, 'assignment-options'), true);
    } else {
      await until(() => shownControl(bar, 'assignment-match'), 'Canvas match offered');
      assert.equal(await readText(bar, '#assignment-match-title'), selectedStudy.title);
    }
    assert.deepEqual(assignmentReads, ['GET']);
    assert.equal(await readText(bar, '#session-title'), selectedStudy.title);
    assert.equal(studyWrites.length, 1);
    assert.deepEqual(opened, []);
    assistant.suspend();
    assert.equal(bar.isDestroyed(), true);
    tray.destroy();
    console.log('PASS Study Bar reviews a next-day block beyond the agenda limit, then starts it directly on confirmation');
    return;
  }
  if (process.argv.includes('--assignment-tutor-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'assignment panel');
    await checkAssignmentTutor(panel, assistant, origin);
    tray.destroy();
    return;
  }
  if (process.argv.includes('--due-recovery-only')) {
    await assistant.checkScheduled();
    await scheduledClick();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');

    await until(() => dueReads === 1, 'dueReads');

    await pause(100);
    assert.equal(await shownControl(panel, 'review-due'), false);

    dueCount = 2;

    await assistant.checkScheduled();

    await until(() => shownControl(panel, 'review-due'), 'badge');

    assert.equal(await readText(panel, '#review-due-label'), '2 cards due');
    assert.equal(deckReads, 0);

    await assistant.checkScheduled();
    await pause(100);
    assert.equal(dueReads, 2, 'successful count cached');
    await script(panel, 'dueCheckedAt = Date.now() - 15 * 60_000');
    dueCount = 0;
    await assistant.checkScheduled();
    await until(async () => !await shownControl(panel, 'review-due'), 'reviewed on another device');
    await assistant.checkScheduled();
    await pause(100);
    assert.equal(dueReads, 3, 'zero is a valid cached count');
    assert.equal(deckReads, 0);
    assistant.suspend();
    tray.destroy();
    console.log('PASS due badge recovers during running session');
    return;
  }
  if (process.argv.includes('--due-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    await until(() => shownControl(panel, 'review-due'), 'due badge');
    assert.equal(await readText(panel, '#review-due-label'), '2 cards due');
    assert.equal(deckReads, 0);
    await captureForReview(panel, 'study-due.png');
    await click(panel, '#review-due');
    await until(() => shownControl(panel, 'recall-reveal'), 'recall reveal');
    if (process.argv.includes('--retry-practice')) {
      assert.equal(await readText(panel, '#recall-title'), 'Orbits');
      assert.ok((await readText(panel, '#recall-count')).includes('Retry due'));
      assert.ok((await readText(panel, '#recall-body')).includes('example'));
      await captureForReview(panel, 'study-retry.png');
      await click(panel, '#recall-reveal');
      await until(() => shownControl(panel, 'recall-actions'), 'reveal retry');
      await click(panel, '#recall-got');
      await until(async () => (await readText(panel, '#recall-title')) === 'Gravity', 'Gravity');
      assert.equal(received.length, 0);
      assert.equal(scheduledReviews.length, 0);
      assistant.suspend();
      tray.destroy();
      console.log('PASS previously retried card precedes older due cards without saving or calling tutor');
      return;
    }
    assert.equal(await readText(panel, '#recall-title'), 'Gravity');
    assert.ok((await readText(panel, '#recall-count')).includes('0 of 2 recalled'));
    const reads = dueReads;
    await click(panel, '#recall-close');
    await until(() => dueReads > reads, 'count refreshed after review');
    dueCount = 0;
    await click(panel, '#review-due');
    await until(async () => (await readText(panel, '#recall-title')) === 'No cards due', 'stale count');
    assert.equal(await shownControl(panel, 'recall-reveal'), false);
    await click(panel, '#recall-close');
    await until(async () => !await shownControl(panel, 'review-due'), 'due badge hidden');
    await click(panel, '#review-notes');
    await until(() => shownControl(panel, 'recall-reveal'), 'deck title');
    assert.equal(await readText(panel, '#recall-title'), 'Geometry');
    assistant.suspend();
    tray.destroy();
    console.log('PASS count-only reminder, due review across courses and topic fallback');
    return;
  }
  if (process.argv.includes('--focused-review-only')) {
    reviewRecords[studyOfferScope] = [{ level: 5, stage: 0, due: 5 }];
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'next course loaded');
    await click(panel, '#review-notes');
    await until(() => shownControl(panel, 'recall-reveal'), 'focused deck');
    assert.match(await readText(panel, '#recall-title'), /^Geometry/);
    assert.equal(await readText(panel, '#recall-count'), '0 of 1 recalled');
    await click(panel, '#recall-attempt');
    panel.webContents.insertText('Half the base times the height.');
    const answer = () => script(panel, 'document.querySelector("#recall-attempt").value');
    await until(async () => (await answer()).includes('Half'), 'student attempt');
    await click(panel, '#recall-reveal');
    await until(() => shownControl(panel, 'recall-actions'), 'answer comparison');
    assert.equal(await answer(), 'Half the base times the height.');
    assert.match(await readText(panel, '#recall-body'), /perpendicular/);
    await captureForReview(panel, 'study-focused.png');
    await click(panel, '#recall-got');
    await until(async () => (await readText(panel, '#recall-title')) === 'Review complete', 'focused round complete');
    assert.equal(await answer(), '');
    await until(() => shownControl(panel, 'recall-skill'), 'post-review skill');
    assert.match(await readText(panel, '#recall-skill'), /parentheses/);
    await click(panel, '#recall-all');
    await until(async () => (await readText(panel, '#recall-title')) === 'Gravity', 'other notes');
    assert.equal(await readText(panel, '#recall-count'), '1 of 3 recalled');
    assert.equal(await shownControl(panel, 'recall-skill'), false);
    assert.equal(await shownControl(panel, 'recall-focus'), false);
    assert.deepEqual(received, []);
    assistant.suspend();
    tray.destroy();
    console.log('PASS focused note ranking, private answer comparison and extending a finished round');
    return;
  }
  if (process.argv.includes('--bar-review-only')) {
    const history = process.argv.includes('--history');
    if (history || process.argv.includes('--skill-bridge')) reviewRecords[studyOfferScope] = [
      { level: 11, stage: 0, due: 5, recent: '11001', lastDay: 4 },
      { level: 6, stage: 1, due: 6, recent: '11', lastDay: 5 },
      { level: 5, stage: 2, due: Math.floor(Date.now() / 86400000) + 5, recent: '10111', lastDay: 5 },
    ];
    assistant.setBar(true);
    const bar = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'bar');
    await until(() => shownControl(bar, 'quick-review'), 'review shortcut');
    await script(bar, 'document.getElementById("quick-review").click()');
    assert.equal(await shownControl(bar, 'quick-review'), true);
    await click(bar, '#quick-review');
    await until(() => bar.webContents.getURL().endsWith('study-assistant.html') && !bar.webContents.isLoading(), 'review panel loaded');
    if (process.argv.includes('--future-deck')) {
      await until(async () => (await readText(bar, '#recall-title')) === 'No cards due', 'caught up');
      assert.equal(await shownControl(bar, 'recall-reveal'), false);
      assert.match(await readText(bar, '#recall-body'), /in 2 days/);
      if (process.argv.includes('--skill-bridge')) {
        await until(async () => (await readText(bar, '#recall-skill')).includes('negative coefficients'), 'due algebra');
        assert.match(await readText(bar, '#recall-skill-reason'), /Guided on 2 of your last 3/);
        await captureForReview(bar, 'skill-bridge.png');
        await script(bar, 'document.getElementById("recall-skill").click()');
        assert.equal(await script(bar, 'document.getElementById("skill-dialog").open'), false);
        await click(bar, '#recall-skill');
        await until(() => script(bar, 'document.getElementById("skill-dialog").open'), "open due skill");
        assert.match(await readText(bar, '#skill-heading'), /negative coefficients/);
        await click(bar, '#skill-close');
        await until(() => shownControl(bar, 'recall-skill'), 'back to notes');
        reviewRecords[studyOfferScope].shift();
        await click(bar, '#recall-skill');
        await until(async () => (await readText(bar, '#recall-skill')).includes('division'), 'stale choice refreshed');
        assert.equal(await script(bar, 'document.getElementById("skill-dialog").open'), false);
        await click(bar, '#recall-skill');
        await until(() => script(bar, 'document.getElementById("skill-dialog").open'), "new choice");
        assert.match(await readText(bar, '#skill-heading'), /division/);
        await click(bar, '#skill-close');
        assert.equal(reviewRecords[studyOfferScope].length, 2);
      } else assert.equal(await shownControl(bar, 'recall-skill'), false);
      await click(bar, '#recall-all');
      await until(() => shownControl(bar, 'recall-reveal'), 'early');
      assert(await readText(bar, '#recall-title') === 'Gravity');
      assert.equal(await shownControl(bar, 'recall-skill'), false);
    } else {
      await until(() => shownControl(bar, 'recall-reveal'), 'reveal');
      assert(await readText(bar, '#recall-title') === 'Energy');
      assert.match(await readText(bar, '#recall-count'), /^0 of 3/);
      assert.equal(await readText(bar, '#recall-context'), 'Retry first');
      await click(bar, '#recall-all');
      await until(async () => (await readText(bar, '#recall-count')).startsWith('0 of 5'), 'expanded deck');
    }
    if (history) {
      await click(bar, '#recall-attempt');
      await bar.webContents.insertText('Synthetic draft');
      await click(bar, '#open-history');
      const rowCount = () => script(bar, 'document.querySelectorAll("#skill-list li").length');
      await until(async () => await rowCount() === 3, 'history loaded');
      assert.match(await readText(bar, '#skill-list'), /negative coefficients/);
      assert.match(await readText(bar, '#skill-list li:last-child'), /In [456] days/);
      assert.equal(await script(bar, 'document.querySelectorAll("#skill-list .history-start").length'), 2);
      await script(bar, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await captureForReview(bar, 'practice-history.png');
      await click(bar, '#skill-list li:first-child .history-forget');
      await click(bar, '#keep-skill');
      assert.equal(reviewRecords[studyOfferScope].length, 3);
      await click(bar, '#skill-list li:first-child .history-forget');
      await script(bar, '$("forget-skill").click()');
      assert.equal(reviewRecords[studyOfferScope].length, 3);
      await click(bar, '#forget-skill');
      await until(async () => await rowCount() === 2, 'one skill removed');
      assert.equal(reviewRecords[studyOfferScope][0].level, 6);
      await click(bar, '#skill-list .history-start');
      await until(() => script(bar, '$("skill-dialog").open && !$("practice-history").open'), 'review from history');
      assert.equal(await readText(bar, '#skill-heading'), 'Review division');
      await click(bar, '#skill-close');
      assert.equal(await script(bar, 'document.getElementById("recall-attempt").value'), 'Synthetic draft');
    }
    assert.doesNotMatch(await readText(bar, '#recall-body'), /Synthetic|Motion/);
    assert.deepEqual(scheduledReviews, []);
    assistant.suspend();
    tray.destroy();
    console.log('PASS one-click practice from bar, answer stays hidden');
    return;
  }
  if (process.argv.includes('--recall-only') || process.argv.includes('--word-review-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'next course loaded');
    await session.defaultSession.cookies.set({ url: origin, name: 'session', httpOnly: true, value: 'synthetic-note-owner' });
    await setQuestion(panel, 'Preserve this draft');
    await click(panel, '#review-notes');
    await until(() => shownControl(panel, 'recall-reveal'), 'ready');
    const reveal = async () => {
      assert.doesNotMatch(await readText(panel, '#recall-body'), /Synthetic|Motion/);
      await click(panel, '#recall-reveal');
      await until(() => shownControl(panel, 'recall-actions'), 'actions shown');
    };
    if (process.argv.includes('--word-review-only')) {
      assert.equal(await shownControl(panel, 'recall-hint'), false);
      const feedback = await readText(panel, '#recall-feedback');
      assert.strictEqual(feedback.trim(), '', 'Feedback should be empty before reveal');

      await click(panel, '#recall-attempt');
      panel.webContents.insertText('gravty');
      await until(async () => (await script(panel, 'document.querySelector("#recall-attempt").value')) === 'gravty', 'typed');
      await reveal();

      const feedbackAfterTypo = await readText(panel, '#recall-feedback');
      assert.match(feedbackAfterTypo, /Gravity/, 'Feedback should show correct answer on typo');
      const primary = () => script(panel, 'document.querySelector("#recall-actions .primary").id');
      assert.equal(await primary(), 'recall-again');
      await captureForReview(panel, 'study-word.png');

      await click(panel, '#recall-again');
      await until(() => shownControl(panel, 'recall-reveal'), 'ready');
      assert.equal(await readText(panel, '#recall-feedback'), '');
      assert.equal(await script(panel, 'document.querySelector("#recall-attempt").value'), '');

      assert.equal(await shownControl(panel, 'recall-hint'), true);
      await click(panel, '#recall-hint');
      assert.equal(await readText(panel, '#recall-clue'), '7 letters · Starts with G');

      assert.equal(await shownControl(panel, 'recall-hint'), true);
      await click(panel, '#recall-hint');
      assert.equal(await readText(panel, '#recall-clue'), 'G r _ _ _ _ y');
      assert.equal(await shownControl(panel, 'recall-hint'), false);

      const focusId = await script(panel, 'document.activeElement.id');
      assert.equal(focusId, 'recall-attempt');

      await pause(150);
      await captureForReview(panel, 'study-hints.png');
      await reveal();
      assert.equal(await readText(panel, '#recall-clue'), '');
      await click(panel, '#recall-again');
      await until(() => shownControl(panel, 'recall-hint'), 'retry after blank answer');
      assert.equal(await readText(panel, '#recall-clue'), '');
      await click(panel, '#recall-hint');
      assert.equal(await readText(panel, '#recall-clue'), '7 letters · Starts with G');
      assert.deepEqual(received, []);
      panel.webContents.insertText('GRAVITY');
      await until(async () => (await script(panel, 'document.querySelector("#recall-attempt").value')) === 'GRAVITY', 'typed');
      await reveal();

      assert.equal(await primary(), 'recall-got');
      assert.equal(await readText(panel, '#recall-clue'), '');
      const feedbackAfterCorrect = await readText(panel, '#recall-feedback');
      assert.strictEqual(feedbackAfterCorrect.trim(), 'Exact match', 'Feedback should show success');

      await click(panel, '#recall-got');
      await until(() => shownControl(panel, 'recall-save'), 'ready');
      assert.deepEqual(scheduledReviews, []);
      assert.match(await readText(panel, '#recall-summary'), /0 of 1 matched the source/,
        'a successful retry cannot replace the initial miss');
      assert.match(await readText(panel, '#recall-independent'), /1 card without hints/);
      await script(panel, 'document.getElementById("recall-independent").click()');
      assert.equal(await shownControl(panel, 'recall-save'), true);
      await click(panel, '#recall-independent');
      await until(() => shownControl(panel, 'recall-reveal'), 'no-hint check');
      assert.equal(await shownControl(panel, 'recall-hint'), false);
      assert.equal(await script(panel, 'document.getElementById("recall-save").getClientRects().length'), 0);
      assert.match(await readText(panel, '#recall-count'), /Without hints/);
      assert.equal(await script(panel, 'document.querySelector("#recall-attempt").value'), '');
      await click(panel, '#recall-return');
      await until(() => shownControl(panel, 'recall-independent'), 'interrupted check can resume');
      assert.doesNotMatch(await readText(panel, '#recall-summary'), /without hints/);
      assert.equal(await shownControl(panel, 'recall-schedule'), true);
      await click(panel, '#recall-independent');
      await until(() => shownControl(panel, 'recall-reveal'), 'restart');
      await pause(160);
      await captureForReview(panel, 'no-hints.png');
      await click(panel, '#recall-attempt');
      await panel.webContents.insertText('Gravity');
      await reveal();
      assert.equal(await readText(panel, '#recall-feedback'), 'Exact match');
      await click(panel, '#recall-got');
      await until(() => shownControl(panel, 'recall-save'), 'original schedule available');
      assert.equal(await shownControl(panel, 'recall-independent'), false);
      const summary = await readText(panel, '#recall-summary');
      assert.ok(summary.includes('0 of 1 matched the source'));
      assert.ok(summary.includes('1 of 1 without hints'));
      assert.deepEqual(scheduledReviews, []);
      await pause(160);
      await captureForReview(panel, 'no-hints-summary.png');
      await click(panel, '#recall-save');

      await until(() => scheduledReviews.length, 'schedule saved');
      assert.deepStrictEqual(scheduledReviews, [{proof: 'schedule-token', grades: [{id: 'e'.repeat(32), again: true}]}]);
      assert.deepEqual(received, []);
      assistant.suspend();
      tray.destroy();
      console.log('PASS word review');
      return;
    }
    assert.equal(await readText(panel, '#recall-title'), 'Gravity');
    await captureForReview(panel, 'study-recall.png');
    assert.deepEqual(received, [], 'review does not ask the tutor');
    assert.equal(await script(panel, "window.studyAssistant.revealNote('a'.repeat(32)).then(r => !!r.error)"),
      true, 'raw note IDs are not renderer selections');
    await reveal();
    assert.equal(await readText(panel, '#recall-body'), 'Synthetic <b>answer</b>');
    assert.equal(await script(panel, 'document.querySelector("#recall-body").childElementCount'), 0);
    await click(panel, '#recall-again');
    await until(async () => (await readText(panel, '#recall-title')) === 'Orbits', 'next title Orbits');
    await reveal();
    assert.equal(await readText(panel, '#recall-body'), 'Motion');
    await click(panel, '#recall-got');
    await until(async () => (await readText(panel, '#recall-title')) === 'Gravity', 'retry Gravity');
    assert.equal(await readText(panel, '#recall-count'), '1 of 2 recalled');
    await reveal();
    await click(panel, '#recall-got');
    await until(async () => (await readText(panel, '#recall-title')) === 'Review complete', 'review complete');
    assert.match(await readText(panel, '#recall-summary'), /1 of 2 recalled on the first try/);
    assert.deepEqual(scheduledReviews, [], 'completion does not save automatically');
    await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(panel, 'study-schedule.png');
    await click(panel, '#recall-independent');
    await until(() => shownControl(panel, 'recall-reveal'), 'self-check missed concept');
    assert.equal(await readText(panel, '#recall-title'), 'Gravity');
    await reveal();
    assert.equal(await readText(panel, '#recall-again'), 'Still learning');
    await click(panel, '#recall-again');
    await until(() => shownControl(panel, 'recall-schedule'), 'finish without looping');
    assert.match(await readText(panel, '#recall-summary'), /0 of 1 without hints/);
    assert.equal(await shownControl(panel, 'recall-independent'), false);
    assert.deepEqual(scheduledReviews, []);
    await click(panel, '#recall-save');
    await until(async () => (await readText(panel, '#recall-schedule-status')).includes('Schedule saved'), 'saved dates');
    assert.deepEqual(scheduledReviews, [{ proof: 'schedule-token', grades: [
      { id: 'a'.repeat(32), again: true }, { id: 'b'.repeat(32), again: false },
    ] }]);
    await click(panel, '#recall-close');
    await until(async () => !(await readText(panel, '#recall-title')), 'cleared');
    assert.equal(await script(panel, 'document.querySelector("#question").value'), 'Preserve this draft');
    await click(panel, '#review-notes');
    await until(() => shownControl(panel, 'recall-reveal'), 'new round');
    assert.equal(await readText(panel, '#recall-title'), 'Orbits');
    assert.match(await readText(panel, '#recall-count'), /0 of 1 recalled · Due now/);
    assert.equal(await shownControl(panel, 'recall-all'), true);
    await click(panel, '#recall-all');
    assert.match(await readText(panel, '#recall-count'), /0 of 2 recalled/);
    assert.equal(await shownControl(panel, 'recall-schedule'), false);
    await reveal();
    await session.defaultSession.cookies.remove(origin, 'session');
    await until(() => panel.isDestroyed() || !panel.isVisible(), 'sign out removes the revealed note');
    assistant.suspend();
    tray.destroy();
    assert.deepEqual(received, [], 'no note sent to tutor');
    console.log('PASS recall');
    return;
  }
  if (process.argv.includes('--course-practice-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'next course loaded');
    const choose = async () => {
      await click(panel, '#open-assignments');
      await until(() => shownControl(panel, 'assignment-picker'), 'assignment options');
      assert.equal(await script(panel, 'document.querySelector("#assignment-options").value'), '');
      assert.deepEqual(await script(panel, 'Array.from(document.querySelectorAll("optgroup"), group => group.label)'),
        ['Matches your next block', 'Other assignments']);
      assert.match(await script(panel, 'document.querySelector("#assignment-options").options[1].text'), /^Synthetic geometry review/);
      await script(panel, `(() => {
        const picker = document.querySelector('#assignment-options');
        picker.selectedIndex = 1;
        picker.dispatchEvent(new Event('change'));
      })()`);
      await click(panel, '#choose-assignment');
      await until(() => shownControl(panel, 'assignment-selected'), 'topic chosen');
    };
    ambiguousMatch = true;
    await click(panel, '#open-assignments');
    await until(() => shownControl(panel, 'assignment-picker'), 'ambiguous choices');
    assert.equal(await shownControl(panel, 'assignment-match'), false);
    await click(panel, '#cancel-assignment');
    ambiguousMatch = false;
    await click(panel, '#open-assignments');
    await until(() => shownControl(panel, 'assignment-match'), 'unique match');
    assert.equal(await readText(panel, '#assignment-match-title'), 'Synthetic geometry review');
    active = { id: 302, state: 'paused', title: 'Different session', planned_minutes: 15 };
    await click(panel, '#refresh-session');
    await until(async () => (await readText(panel, '#session-title')) === 'Different session', 'new session while picking');
    assert.equal(await shownControl(panel, 'assignment-match'), false);
    await click(panel, '#cancel-assignment');
    active = null;
    await click(panel, '#refresh-session');
    await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'restore upcoming block');
    await click(panel, '#open-assignments');
    await until(() => shownControl(panel, 'assignment-match'), 'restored match');
    await captureForReview(panel, 'study-match.png');
    const draft = () => script(panel, 'document.querySelector("#question").value');
    heldMaterials = {};
    await click(panel, '#assignment-match');
    await until(() => heldMaterials.started, 'pending material lookup');
    await click(panel, '#materials-close');
    try {
      await until(() => heldMaterials.aborted, 'closing the reader aborts pending retrieval');
    } finally {
      heldMaterials.release();
      heldMaterials = null;
    }
    await click(panel, '#assignment-materials');
    await until(() => shownControl(panel, 'materials-text'), 'materials preview');
    assert.equal(await script(panel, 'document.querySelector("#materials-text").childElementCount'), 0);
    assert.match(await readText(panel, '#materials-status'), /1 file was skipped/);
    const highlight = () => script(panel, `(() => {
      const node = document.querySelector("#materials-text").firstChild;
      const start = node.data.indexOf("The height");
      window.getSelection().setBaseAndExtent(node, start, node, node.data.indexOf(".", start) + 1);
    })()`);
    await highlight();
    await until(async () => (await readText(panel, '#materials-practice')).includes('passage'), 'quiz selection');
    await click(panel, '#materials-practice');
    await until(() => shownControl(panel, 'drill'), 'inline quiz');
    assert.equal(await readText(panel, '#drill-sentence'), 'The height is _____ to the base.');
    await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(panel, 'study-quiz.png');
    const answerQuiz = async value => {
      await click(panel, '#drill-input');
      await panel.webContents.insertText(value);
      await click(panel, '#drill-check');
      await until(() => shownControl(panel, 'drill-next'), 'review result');
    };
    await answerQuiz('parallel');
    assert.match(await readText(panel, '#drill-result'), /perpendicular/);
    await script(panel, 'document.getElementById("drill-save").click()');
    assert.deepEqual(savedQuizCards, [], 'no automatic or synthetic save');
    assert.equal(await script(panel, 'document.querySelector("#drill-include-course").checked'), false);
    await click(panel, '#drill-save');
    await until(() => shownControl(panel, 'drill-settings'), 'saving disabled offers Learning notes settings');
    assert.equal(savedQuizCards.length, 0);
    notesOff = false;
    await click(panel, '#drill-save');
    await until(async () => (await readText(panel, '#drill-save-status')).includes('Saved in'), 'card saved');
    assert.deepEqual(savedQuizCards, [{
      assignment_ref: { course_id: '98', assignment_id: '25' },
      assignment_selection: syntheticAssignmentScope,
      before: 'The height is ', answer: 'perpendicular', after: ' to the base.',
    }], 'save only the source sentence and scope');
    await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(panel, 'study-quiz-saved.png');
    await click(panel, '#drill-next');
    await until(() => shownControl(panel, 'drill-check'), 'retry');
    assert.match(await readText(panel, '#drill-result'), /Starts with “p”/);
    await answerQuiz('PERPENDICULAR');
    assert.equal(await shownControl(panel, 'drill-save'), false);
    assert.equal(savedQuizCards.length, 1);
    await click(panel, '#drill-next');
    await until(async () => (await readText(panel, '#drill-sentence')) === 'Round complete', 'quiz summary');
    assert.match(await readText(panel, '#drill-result'), /another try/);
    await click(panel, '#drill-retry');
    await answerQuiz('perpendicular');
    assert.equal(await shownControl(panel, 'drill-save'), false);
    assert.equal(savedQuizCards.length, 1);
    await click(panel, '#drill-next');
    assert.equal(await draft(), '');
    assert.equal(received.length, 0);
    await click(panel, '#drill-back');
    await until(() => shownControl(panel, 'materials-text'), 'return to reading');
    assert.equal(await readText(panel, '#drill-sentence'), '');
    await highlight();
    await until(async () => (await readText(panel, '#materials-hint')).includes('passage'), 'passage selected');
    await captureForReview(panel, 'study-materials.png');
    await click(panel, '#materials-hint');
    await until(async () => (await draft()).includes('The height is perpendicular'), 'passage in draft');
    assert.doesNotMatch(await draft(), /two triangles/);
    assert.equal(received.length, 0);
    await until(async () => !(await readText(panel, '#materials-text')), 'preview cleared');
    await click(panel, '#remove-assignment');
    await until(async () => !(await draft()), 'clear untouched hint prompt');
    await choose();
    await setQuestion(panel, 'Keep this question');
    await click(panel, '#assignment-materials');
    await until(() => shownControl(panel, 'materials-text'), 'preview with draft');
    assert.equal(await shownControl(panel, 'materials-hint'), false);
    await click(panel, '#materials-practice');
    await until(() => shownControl(panel, 'drill'), 'full reading quiz');
    assert.match(await readText(panel, '#drill-sentence'), /height is _____ to the base/);
    await answerQuiz('parallel');
    await click(panel, '#drill-next');
    await click(panel, '#drill-input');
    await panel.webContents.insertText('perpendicular');
    await click(panel, '#drill-check');
    await click(panel, '#drill-next');
    await until(async () => (await readText(panel, '#drill-sentence')) === 'Round complete', 'quiz with draft');
    await click(panel, '#drill-retry');
    await answerQuiz('perpendicular');
    await click(panel, '#drill-next');
    assert.equal(await draft(), 'Keep this question');
    assert.equal(await shownControl(panel, 'drill-apply'), false);
    await click(panel, '#drill-back');
    await click(panel, '#materials-practice');
    await click(panel, '#drill-input');
    await panel.webContents.insertText('unsent private guess');
    await click(panel, '#materials-close');
    await until(async () => !(await readText(panel, '#drill-sentence')), 'clear quiz on close');
    assert.equal(await script(panel, 'document.querySelector("#drill-input").value'), '');
    assert.equal(await draft(), 'Keep this question');
    await click(panel, '#assignment-practice');
    await until(async () => (await readText(panel, '#status')).includes('clear your draft'), 'draft protected');
    assert.equal(await draft(), 'Keep this question');
    await setQuestion(panel, '');
    await click(panel, '#assignment-practice');
    await until(async () => /Wait for my attempt/.test(await draft()), 'practice request inserted');
    await click(panel, '#remove-assignment');
    await until(async () => !(await draft()), 'clear untouched practice prompt');
    await choose();
    await click(panel, '#assignment-practice');
    assert.equal(received.length, 0, 'course suggestions never send automatically');
    await until(async () => /Wait for my attempt/.test(await draft()), 'practice request inserted');
    await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(panel, 'study-practice.png');
    await click(panel, '#send');
    await until(() => received.length === 1, 'submit practice');
    assert.deepEqual(received[0].body.assignment_ref, { course_id: '98', assignment_id: '25' });
    assert.match(received[0].body.messages[0].content, /without solving the assignment/);
    console.log('PASS course matches, explicit assignment selection, practice request and draft preservation');
    assistant.suspend();
    tray.destroy();
    return;
  }
  if (process.argv.includes('--future-agenda-only')) {
    active = null;
    supportsReviewedMove = supportsReviewedReschedule = true;
    selectedStudy.date = '2026-12-07';
    agendaItems[2].start_minute = 690;
    agendaState = 'complete';
    agendaItems[2].title = 'Synthetic geometry review';
    assistant.toggle();

    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');

    await click(panel, '#show-agenda');
    await click(panel, '#agenda-next');
    await until(() => script(panel, 'document.querySelector("#agenda-day").value === "2026-12-07"'), 'agenda-day');

    await until(() => shownControl(panel, 'agenda-items'), 'future rows ready');
    await captureForReview(panel, 'study-future.png');
    const prior = await script(panel, 'window.studyAssistant.agenda("2027-02-31")');
    assert.ok(prior.error);
    assert.equal(agendaReads.length, 2, 'invalid dates do not reach the server');
    await click(panel, '.agenda-review');
    if (process.argv.includes('--quick-opening')) {
      await until(() => shownControl(panel, 'quick-study-opening'), 'direct opening search');
      await script(panel, '$("quick-study-opening").click()');
      assert.equal(moveRequests.length, 0);
      await click(panel, '#quick-study-opening');
      await until(() => shownControl(panel, 'confirm-study-move'), 'direct preview');
      assert.equal(moveRequests.length, 1);
      assert.equal(moveRequests[0].start, '11:30');
      assert.equal(moveRequests[0].destination_date, selectedStudy.date);
      assert.equal(moveRequests[0].find_opening, true);
      assert.equal(moveRequests[0].preview, true);
      await captureForReview(panel, 'quick-opening.png');
      const normal = panel.getBounds();
      panel.setBounds({ ...normal, width: 330 });
      await script(panel, 'document.documentElement.dataset.textSize = "extra-large"');
      await pause(180);
      assert.equal(await script(panel, 'Array.from(document.querySelectorAll(".move-row")).every(row => ' +
        'row.scrollWidth <= row.clientWidth && row.getBoundingClientRect().right <= innerWidth)'), true);
      assert.equal(await script(panel, 'Array.from(document.querySelectorAll(".move-row input")).every(input => ' +
        'input.offsetWidth >= input.parentElement.clientWidth - 1)'), true, 'large fields use the full narrow row');
      await captureForReview(panel, 'quick-opening-large.png');
      await script(panel, 'delete document.documentElement.dataset.textSize');
      panel.setBounds(normal);
      await pause(180);
      await click(panel, '#move-earlier');
      assert.equal(await shownControl(panel, 'confirm-study-move'), false);
      await click(panel, '#cancel-study-move');
      assert.equal(moveRequests.length, 1);
      assistant.suspend();
      tray.destroy();
      console.log('PASS direct search previews the selected session and edits invalidate confirmation');
      return;
    }
    await click(panel, '#begin-study-move');

    assert.equal(await script(panel, 'document.querySelector("#study-move-date").min'), '2026-12-06');
    await script(panel, `(() => {
      const dateInput = document.querySelector('#study-move-date');
      const durationInput = document.querySelector('#study-move-duration');
      const timeInput = document.querySelector('#study-move-time');

      const today = '2026-12-06';

      dateInput.value = today;
      durationInput.value = '15';
      timeInput.value = '14:00';

      [dateInput, durationInput, timeInput].forEach(el => {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
    })()`);

    if (process.argv.includes('--earlier-opening')) {
      await script(panel, `
        $("move-phrase").value = "Next Monday, at five PM for 30 minutes.";
        $("move-phrase").dispatchEvent(new Event("input"));
      `);
      assert.match(await readText(panel, '#move-phrase-hint'), /Mon 2026-12-07.*17:00.*30 min/);
      assert.equal(await script(panel, '$("study-move-time").value'), '14:00');
      assert.equal(moveRequests.length, 0);
      await pause(140);
      await captureForReview(panel, 'move-dictation.png');
      await click(panel, '#apply-phrase');

      // Assertions for updated values
      assert.equal(await script(panel, '$("study-move-time").value'), '17:00');
      assert.equal(await script(panel, '$("study-move-date").value'), '2026-12-07');
      assert.equal(await script(panel, '$("study-move-duration").value'), '30');
      assert.equal(moveRequests.length, 0);

      // Restore via "at 2pm for 15 min"
      await script(panel, `
        $("move-phrase").value = "at 2pm for 15 min";
        $("move-phrase").dispatchEvent(new Event("input"));
      `);
      await click(panel, '#apply-phrase');
      await click(panel, '#move-previous');

      // Assert original date restored
      assert.equal(await script(panel, '$("study-move-date").value'), '2026-12-06');
      moveOutcome = 'both-full';
      await click(panel, '#find-earlier');
      await until(async () => (await readText(panel, '#study-move-status')).includes('No opening'), 'blocked');
      assert.equal(moveRequests.length, 1);
      assert.equal(await shownControl(panel, 'confirm-study-move'), false);

      moveOutcome = 'wrong-direction';
      await click(panel, '#find-earlier');
      await until(async () => (await readText(panel, '#study-move-status')).includes('verify'), 'reject later time');
      assert.equal(await shownControl(panel, 'confirm-study-move'), false);
      assert.equal(await script(panel, '$("study-move-time").value'), '14:00');

      moveOutcome = 'earlier';
      await click(panel, '#find-earlier');
      await until(() => shownControl(panel, 'confirm-study-move'), 'earlier preview');

      assert.equal(moveRequests.length, 3);
      assert.equal(moveRequests[2].earlier, true);
      assert.equal(moveRequests[2].allow_shorter, undefined);
      assert.equal(await script(panel, '$("study-move-time").value'), '13:30');
      await captureForReview(panel, 'study-earlier.png');

      await click(panel, '#confirm-study-move');
      await until(async () => moveRequests.length === 4, 'saved');

      assert.equal(moveRequests[3].start, '13:30');
      assert.equal(moveRequests[3].earlier, undefined);
      assert.strictEqual(moveRequests[3].find_opening, undefined);
      assert.ok(moveRequests[3].reviewed);

      assistant.suspend();
      tray.destroy();
      console.log('PASS earlier opening');
      return;
    }
    assert.equal(await shownControl(panel, 'find-earlier'), false);
    if (process.argv.includes('--blocked-openings')) {
      moveOutcome = 'unavailable';
      await click(panel, '#find-study-opening');
      await until(async () => (await readText(panel, '#study-move-status')).includes('availability'), 'calendar failure');
      assert.equal(moveRequests.length, 1);
      assert.equal(await shownControl(panel, 'confirm-study-move'), false);
      moveOutcome = 'both-full';
      await click(panel, '#find-study-opening');
      await until(async () => (await readText(panel, '#study-move-status')).includes('next day'), 'bounded search');
      assert.equal(moveRequests.length, 4);
      assert.ok(moveRequests.every(request => request.preview === true));
      assert.equal(await shownControl(panel, 'confirm-study-move'), false);
      assert.equal(await script(panel, '$("study-move-date").value'), '2026-12-06');
      assistant.suspend();
      tray.destroy();
      console.log('PASS calendar errors stop search and two full days leave the draft unchanged');
      return;
    }
    if (process.argv.includes('--morning-opening')) {
      moveOutcome = 'morning-invalid';
      await click(panel, '#find-study-opening');
      await until(async () => (await readText(panel, '#study-move-status')).includes('Could not verify'), 'before morning boundary');
      assert.equal(await shownControl(panel, 'confirm-study-move'), false);
      assert.equal(await script(panel, '$("study-move-time").value'), '14:00');
      assert.ok(moveRequests.every(r => r.preview));
      moveRequests.length = 0;
      moveOutcome = 'morning';
      await click(panel, '#find-study-opening');
      await until(() => shownControl(panel, 'confirm-study-move'), 'morning preview');
      assert.deepEqual(moveRequests.map(r => r.start), ['14:00', '14:00', '07:45']);
      assert.ok(moveRequests.every(request => request.preview === true));
      assert.equal(moveRequests[2].destination_date, '2026-12-07');
      assert.equal(moveRequests[2].duration_minutes, 15);
      assert.equal(moveRequests[2].allow_shorter, undefined);
      assert.equal(await script(panel, '$("study-move-time").value'), '08:00');
      await captureForReview(panel, 'morning-opening.png');
      await click(panel, '#confirm-study-move');
      await until(() => moveRequests.length === 4, 'confirmed');
      const saved = moveRequests[3];
      assert.equal(saved.preview, false);
      assert.equal(saved.destination_date, '2026-12-07');
      assert.equal(saved.start, '08:00');
      assert.equal(saved.duration_minutes, 15);
      assert.equal(saved.find_opening, undefined);
      assistant.suspend();
      tray.destroy();
      console.log('PASS morning preview and confirmation');
      return;
    }
    if (process.argv.includes('--no-opening')) {
      moveOutcome = 'no-opening';
      await click(panel, '#find-study-opening');
      await until(() => shownControl(panel, 'confirm-study-move'), 'next day');

      assert.equal(moveRequests.length, 2);
      assert.equal(moveRequests[0].preview, true);
      assert.equal(moveRequests[0].destination_date, '2026-12-06');
      assert.equal(moveRequests[0].allow_shorter, true);
      assert.equal(moveRequests[1].preview, true);
      assert.equal(moveRequests[1].destination_date, '2026-12-07');
      assert.equal(moveRequests[1].allow_shorter, undefined);
      assert.equal(moveRequests[1].find_opening, true);
      assert.equal(moveRequests[1].duration_minutes, 15);
      assert.equal(moveRequests[1].start, '14:00');

      assert.equal(await script(panel, 'document.querySelector("#study-move-date").value'), '2026-12-07');

      await captureForReview(panel, 'next-day.png');
      await click(panel, '#confirm-study-move');
      await until(() => moveRequests.length === 3, 'next day');

      const finalRequest = moveRequests[2];
      assert.equal(finalRequest.preview, false);
      assert.equal(finalRequest.destination_date, '2026-12-07');
      assert.equal(finalRequest.start, '15:00');

      assistant.suspend();
      tray.destroy();
      console.log('PASS only a verified next-day opening can be confirmed');
      return;
    }
    const shorter = process.argv.includes('--fit-shorter');
    if (shorter) {
      moveOutcome = 'fit-unverified';
      await click(panel, '#find-study-opening');
      await until(async () => (await readText(panel, '#study-move-status')).includes('Could not verify'), 'unverified fit');
      assert.equal(await shownControl(panel, 'confirm-study-move'), false);
      assert.equal(await script(panel, 'document.querySelector("#study-move-duration").value'), '15');
      moveOutcome = 'fit-shorter';
    }
    await click(panel, '#find-study-opening');
    await until(() => shownControl(panel, 'confirm-study-move'), 'opening preview');
    assert.equal(moveRequests.at(-1).allow_shorter, true);
    if (shorter) assert.match(await readText(panel, '#study-move-status'), /12 min available of 15 requested/);
    assert.equal(await script(panel, 'document.querySelector("#study-move-duration").value'), shorter ? '12' : '15');
    assert.equal(moveRequests.at(-1).find_opening, true);
    assert.equal(moveRequests.at(-1).start, '14:00');
    assert.ok(moveRequests.every(request => request.preview === true));
    assert.equal(await script(panel, 'document.querySelector("#study-move-time").value'), '15:00');
    await captureForReview(panel, shorter ? 'study-fit.png' : 'study-opening.png');
    assert.equal(await shownControl(panel, 'find-full-next'), shorter);
    if (shorter && process.argv.includes('--forced-short')) {
      moveOutcome = 'fit-forced';
      await click(panel, '#find-full-next');
      await until(async () => (await readText(panel, '#study-move-status')).includes('Could not verify'), 'reject second shortening');
      assert.equal(await shownControl(panel, 'confirm-study-move'), false);
      assert.equal(await shownControl(panel, 'find-full-next'), false);
      assert.equal(await script(panel, 'document.querySelector("#study-move-date").value'), '2026-12-06');
      assert.equal(await script(panel, 'document.querySelector("#study-move-duration").value'), '12');
      assert.ok(moveRequests.every(request => request.preview === true));
      assistant.suspend();
      tray.destroy();
      console.log('PASS full-length search rejects a forced cut and clears stale confirmation');
      return;
    }
    const fullNext = shorter && process.argv.includes('--full-next');
    if (fullNext) {
      await click(panel, '#find-full-next');
      await until(async () => {
        const req = moveRequests.at(-1);
        return req && req.destination_date === '2026-12-07' && await shownControl(panel, 'confirm-study-move');
      }, 'confirm visible and correct date');
      assert.equal(moveRequests.at(-1).allow_shorter, undefined);
      assert.equal(moveRequests.at(-1).find_opening, true);
      assert.equal(moveRequests.at(-1).start, '14:00');
      assert.equal(moveRequests.at(-1).duration_minutes, 15);
      assert.equal(moveRequests.at(-1).preview, true);
      assert.equal(await shownControl(panel, 'find-full-next'), false);
      assert.equal(await script(panel, 'document.querySelector("#study-move-date").value'), '2026-12-07');
      assert.equal(await script(panel, 'document.querySelector("#study-move-duration").value'), '15');
      await captureForReview(panel, 'study-full-next.png');
    }
    await click(panel, '#confirm-study-move');

    await until(() => moveRequests.at(-1)?.preview === false, 'move-confirmed');

    assert.equal(moveRequests.at(-1).find_opening, undefined);
    assert.equal(moveRequests.at(-1).allow_shorter, undefined);
    assert.equal(moveRequests.at(-1).start, '15:00');
    assert.equal(moveRequests.at(-1).date, '2026-12-07');
    assert.equal(moveRequests.at(-1).destination_date, fullNext ? '2026-12-07' : '2026-12-06');
    assert.equal(moveRequests.at(-1).duration_minutes, shorter && !fullNext ? 12 : 15);
    assert.equal(moveRequests.at(-1).reviewed.duration_minutes, moveRequests.at(-1).duration_minutes);
    assert.equal(studyWrites.length, 0);
    await click(panel, '#agenda-today');
    await until(() => script(panel, 'document.querySelector("#agenda-day").value === "2026-12-06"'), 'agenda-today-loaded');

    assistant.suspend();
    tray.destroy();
    console.log(fullNext ? 'PASS next-day search restores the requested length and confirms the reviewed time' :
      'PASS future agenda moves tomorrow’s session to today and shortens it after review');
    return;
  }
  if (process.argv.includes('--external-pause-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'initial plan');
    await assistant.checkScheduled();
    await until(async () => (await readText(panel, '#session-label')) === 'In progress', 'desktop managed session');
    await setQuestion(panel, 'Keep this draft through an external pause');
    const writes = studyWrites.length;
    active = { ...active, state: 'paused', pause_count: 1, active_seconds: 12 };
    // Keep the same window focused throughout a real 20-second desktop heartbeat.
    await pause(19500);
    await until(async () => (await readText(panel, '#session-label')) === 'Paused', 'remote pause');
    assert.equal(await shownControl(panel, 'study-controls'), false);
    assert.match(await readText(panel, '#session-timer'), /saved/);
    assert.equal(studyWrites.length, writes, 'never overwrite the other client’s change');
    assert.equal(await script(panel, 'document.querySelector("#question").value'), 'Keep this draft through an external pause');
    assistant.suspend();
    tray.destroy();
    console.log('PASS external pause refreshes visible panel without overwriting the session or draft');
    return;
  }
  if (process.argv.includes('--bar-external-only')) {
    assistant.setBar(true);
    const bar = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'bar');
    await assistant.checkScheduled();
    await until(() => shownControl(bar, 'bar-toggle'), 'managed');
    const oldToken = await script(bar, 'clockControl');
    const writes = studyWrites.length;
    const replaced = process.argv.includes('--replaced-clock');
    active = { ...active, state: 'paused', pause_count: 1, active_seconds: 754 };
    if (replaced) {
      active.id++;
      active.active_seconds = 300;
      sharedClock = { state: 'paused', seconds: 754 };
    }
    if (process.argv.includes('--wait-for-pulse')) await pause(19500);
    else await click(bar, '#bar-toggle');
    await until(async () => await readText(bar, '#clock-caption') === 'Paused', 'external pause');
    assert.equal(await readText(bar, '#expand span'), '12:34');
    assert.equal(await shownControl(bar, 'bar-toggle'), false);
    assert.equal(assistant.hasManagedSession(), false);
    assert.equal((await script(bar, 'window.studyAssistant.toggleClock(' + JSON.stringify(oldToken) + ')')).ok, false);
    assert.equal(studyWrites.length, writes);
    await pause(1100);
    assert.equal(await readText(bar, '#expand span'), '12:34');
    await captureForReview(bar, 'study-external-pause.png');
    assistant.suspend();
    tray.destroy();
    console.log('PASS external pause');
    return;
  }
  if (process.argv.includes('--shared-clock-only')) {
    sharedClock = { state: 'running', seconds: 754 };
    assistant.setBar(true);
    const bar = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'bar');
    const label = () => readText(bar, '#expand span');
    await until(async () => await label() === '12:34', 'shared elapsed time');
    const title = await script(bar, 'document.querySelector("#expand").title');
    assert.match(title, /running.*saved/);
    await pause(1100);
    assert.equal(await label(), '12:34', 'saved time does not tick locally');
    assert.equal(await shownControl(bar, 'bar-toggle'), false);
    assert.equal(await readText(bar, '#clock-caption'), 'Saved');
    await captureForReview(bar, 'study-shared.png');
    sharedClock = { state: 'paused', seconds: 900 };
    await assistant.checkScheduled();
    await until(async () => await label() === '15:00', 'paused time');
    assert.match(await script(bar, 'document.querySelector("#expand").title'), /paused.*saved/);
    assert.equal(assistant.hasManagedSession(), false);
    sharedClock = null;
    await assistant.checkScheduled();
    await until(async () => await label() === 'Plani', 'finished externally');
    assert.equal(assistant.hasManagedSession(), false);
    assert.deepEqual(studyWrites, []);
    assistant.suspend();
    tray.destroy();
    console.log('PASS compact bar displays saved companion time without taking over');
    return;
  }
  if (process.argv.includes('--goal-reminder-only')) {
    proactiveSetting = { mode: 'active', scope: studyOfferScope };
    assistant.setBar(true);
    const bar = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'bar');
    await assistant.checkScheduled();
    assert.equal(goalClicks.length, 0);
    await pause(19500);
    await until(() => goalClicks.length === 1, 'goal after heartbeat');
    assert.equal(studyWrites.length, 1);
    assert.equal(studyWrites[0].route, 'heartbeat');
    await goalClicks[0]();
    await until(() => shownControl(bar, 'review-goal'), 'goal review');
    assert.equal(active.state, 'running');
    assert.equal(received.length, 0);
    assistant.suspend();
    assert.equal(goalDismissed, true);
    tray.destroy();
    console.log('PASS verified goal reminder opens review with timer running');
    return;
  }
  if (process.argv.includes('--warmup-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    await until(() => shownControl(panel, 'session-practice'), 'warm up');
    assert.equal((await readText(panel, '#session-practice')).trim(), 'Warm up from memory');
    await captureForReview(panel, 'study-warmup.png');
    await setQuestion(panel, 'Keep my draft');
    await script(panel, '$("session-practice").click()');
    assert.equal(await script(panel, '$("recall").open'), false);
    await click(panel, '#session-practice');
    await until(() => shownControl(panel, 'recall-reveal'), 'recall-reveal');
    assert.equal(await readText(panel, '#recall-title'), 'Geometry triangles');
    assert.equal(await readText(panel, '#recall-count'), '0 of 1 recalled');
    await click(panel, '#recall-close');
    assert.equal(await script(panel, '$("question").value'), 'Keep my draft');
    active = { id: 77, title: 'Saturn', state: 'running', planned_minutes: 25 };
    await click(panel, '#refresh-session');
    await until(async () => (await readText(panel, '#session-practice')).trim() === 'Check your understanding', 'running practice');
    await click(panel, '#session-practice');
    await until(async () => (await readText(panel, '#recall-title')).trim() === 'Recall without notes', 'recall-title');
    assert.match(await readText(panel, '#recall-body'), /Saturn/);
    await click(panel, '#recall-attempt');
    await panel.webContents.insertText('A private answer');
    await click(panel, '#recall-close');
    await until(() => script(panel, '!$("recall-attempt").value'), 'private answer cleared');
    assert.equal(await script(panel, '$("question").value'), 'Keep my draft');
    assert.deepEqual(received, []);
    assert.deepEqual(studyWrites, []);
    assistant.suspend();
    tray.destroy();
    console.log('PASS warmup');
    return;
  }
  if (process.argv.includes('--goal-review-only')) {
    assistant.setBar(true);
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'bar');
    await assistant.checkScheduled();

    await until(() => script(panel, 'document.querySelector("#bar-toggle[data-complete]") !== null'), 'goal');
    assert.equal(await readText(panel, '#clock-caption'), 'Goal met');
    await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(panel, 'study-bar-goal.png');
    await click(panel, '#expand');
    await until(() => script(panel, 'document.querySelector("#review-goal:enabled:not([hidden])") !== null'), 'review-goal');
    await captureForReview(panel, 'study-goal.png');
    await click(panel, '#review-goal');
    await until(() => shownControl(panel, 'recall-reveal'), 'recall-reveal');

    const title = await readText(panel, '#recall-title');
    const count = await readText(panel, '#recall-count');
    assert.equal(title, chapterReview ? '[Synthetic Algebra] Ch. 04 uses _____.' : 'Algebra equations');
    assert.equal(count, chapterReview ? '0 of 1 recalled · Retry due' : '0 of 1 recalled');

    await click(panel, '#recall-reveal');
    await until(() => shownControl(panel, 'recall-actions'), 'recall-actions');
    await click(panel, '#recall-got');
    await until(async () => (await readText(panel, '#recall-title')) === 'Review complete', 'complete');
    await click(panel, '#recall-close');
    omitGoalMatch = true;
    await click(panel, '#review-goal');
    await until(async () => (await readText(panel, '#recall-title')) === 'Recall without notes', 'fallback prompt');
    assert.equal(await shownControl(panel, 'recall-reveal'), false);
    await click(panel, '#recall-attempt');
    panel.webContents.insertText('Synthetic reflection');
    const attempt = () => script(panel, 'document.getElementById("recall-attempt").value');
    await until(async () => (await attempt()) === 'Synthetic reflection', 'local reflection');
    await click(panel, '#recall-close');
    await until(async () => (await attempt()) === '', 'reflection cleared');
    assert.equal(active.state, 'running');
    assert.deepEqual(received, []);
    assert.deepEqual(studyWrites, []);
    assistant.suspend();
    tray.destroy();
    console.log('PASS scheduled goal opens only relevant notes and leaves timer running');
    return;
  }

  if (process.argv.includes('--bar-clock-only')) {
    assistant.setBar(true);
    const bar = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'bar');
    await pause(180);
    await captureForReview(bar, 'study-bar-idle.png');
    await assistant.checkScheduled();
    await until(async () => (await readText(bar, '#expand span')) === '12:31', 'compact running timer');
    assert.match(await script(bar, 'document.getElementById("expand").title'), /13 min left/);
    assert(await script(bar, 'document.getElementById("timer-progress").getBoundingClientRect().width === 28'));
    assert.equal(await readText(bar, '#clock-caption'), '13m left');
    assert.ok(await script(bar, 'document.getElementById("expand").scrollWidth <= document.getElementById("expand").clientWidth'));
    if (process.argv.includes('--bar-scale-2')) assert.equal(await script(bar, 'devicePixelRatio'), 2);
    await captureForReview(bar, 'study-bar-live.png');
    const oldToken = await script(bar, 'clockControl');
    rejectBarUpdate = true;
    await click(bar, '#bar-toggle');
    await until(() => script(bar, 'document.querySelector("#bar-toggle[data-error]:enabled") !== null'), 'retry available');
    assert.equal(active.state, 'running');
    assert.equal(await script(bar, 'document.getElementById("expand").dataset.clock'), 'running');
    assert.equal(await readText(bar, '#clock-caption'), 'Try again');
    await pause(140);
    await captureForReview(bar, 'study-bar-retry.png');
    rejectBarUpdate = false;
    await script(bar, 'document.getElementById("bar-toggle").click()');
    assert.equal(studyWrites.length, 0);
    await click(bar, '#bar-toggle');
    await until(() => script(bar, 'document.getElementById("expand").dataset.clock === "paused"'), 'paused');
    assert((await script(bar, 'window.studyAssistant.toggleClock(' + JSON.stringify(oldToken) + ')')).ok === false);
    assert(studyWrites.length === 1);
    assert.equal(await readText(bar, '#clock-caption'), 'Paused');
    await captureForReview(bar, 'study-bar-paused.png');
    await click(bar, '#bar-toggle');
    await until(() => script(bar, 'document.getElementById("expand").dataset.clock === "running"'), 'running');
    assert(studyWrites.length === 2);
    assert(await script(bar, 'window.innerHeight <= 45'));
    assert(await script(bar, 'document.body.scrollWidth <= document.body.clientWidth'));
    assert.equal(await script(bar, 'document.body.innerText.includes("Synthetic")'), false);
    await click(bar, '#expand');
    await until(async () => bar.getBounds().height > 140 && await shownControl(bar, 'pause-study'), 'pause ready');
    await click(bar, '#pause-study');
    await until(async () => (await readText(bar, '#session-label')) === 'Paused', 'session paused');
    await click(bar, '#close');
    await until(() => bar.getBounds().height <= 45 && script(bar,
      'document.querySelector("#expand")?.dataset.clock === "paused"'), 'paused compact timer');
    const frozen = await readText(bar, '#expand span');
    const offset = () => script(bar, 'Number(document.getElementById("progress-bar").getAttribute("stroke-dashoffset"))');
    const pausedOffset = await offset();
    assert(pausedOffset > 48 && pausedOffset < 50);
    await pause(1200);
    assert.equal(await offset(), pausedOffset);
    assert.equal(await readText(bar, '#expand span'), frozen);
    assistant.releaseSession();
    await until(async () => (await readText(bar, '#expand span')) === 'Plani', 'released clock');
    assistant.suspend();
    tray.destroy();
    console.log('PASS compact timer ticks, freezes, and clears without exposing the session title');
    return;
  }
  if (process.argv.includes('--compare-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'panel');
    await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'plan');
    const showWork = async equation => {
      await script(panel, `(() => {
        const c = document.createElement('canvas');
        c.width = 360; c.height = 100;
        const ctx = c.getContext('2d');
        ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 360, 100);
        ctx.fillStyle = 'black'; ctx.font = '22px sans-serif';
        ctx.fillText(${JSON.stringify(equation)}, 20, 54);
        showScreenshot(fullScreenshot = c.toDataURL('image/jpeg'));
      })()`);
      await until(() => shownControl(panel, 'snapshot-preview'), 'new screenshot');
    };
    const draft = () => script(panel, 'document.querySelector("#question").value');
    await showWork('Find the slope from (2,3) to (5,9)');
    assert.equal(await shownControl(panel, 'comparison'), false);
    await setQuestion(panel, 'How do I start?');
    await click(panel, '#send');
    await until(async () => !await shownControl(panel, 'snapshot-preview'), 'first step answered');
    assert.equal(received[0].body.compare_step, undefined);
    await showWork('(9 − 3) / (5 − 2) = 2');
    assert.equal(await shownControl(panel, 'comparison'), true);
    assert.equal(await readText(panel, '#compare-excerpt'), 'Start with rise over run.');
    assert.equal(await script(panel, 'document.querySelector("#compare-step").checked'), false);
    await click(panel, '#compare-step');
    await until(async () => (await draft()).includes('next step'), 'editable comparison');
    await setQuestion(panel, 'Did I use the right points?');
    await click(panel, '#compare-step');
    assert.equal(await draft(), 'Did I use the right points?');
    await click(panel, '#compare-step');
    await until(() => script(panel, 'document.querySelector("#compare-step").checked'), 'opted in');
    await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(panel, 'study-compare.png');
    assert.equal(received.length, 1);
    await click(panel, '#send');
    await until(async () => !await shownControl(panel, 'snapshot-preview'), 'compared');
    assert.equal(received[1].body.conversation_id, 14);
    assert.equal(received[1].body.compare_step, 'synthetic-step-1');
    assert.notEqual(received[1].body.image_b64, received[0].body.image_b64);
    assert.equal(received[1].body.question, 'Did I use the right points?');
    await showWork('New exercise');
    assert.equal(await script(panel, 'document.querySelector("#compare-step").checked'), false);
    await click(panel, '#remove-snapshot');
    await setQuestion(panel, 'Can I try again?');
    await click(panel, '#send');
    await until(async () => received.length === 3 && !(await draft()), 'normal text reply');
    assert.equal(received[2].body.compare_step, undefined);
    await showWork('Different exercise');
    assert.equal(await shownControl(panel, 'comparison'), false);
    assistant.suspend();
    tray.destroy();
    console.log('PASS explicit follow-up compares only the new screenshot, preserves edits and resets after sending');
    return;
  }
  if (process.argv.includes('--circle-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'panel');
    await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'plan');
    await script(panel, `(() => {
      const c = document.createElement('canvas');
      c.width = 600; c.height = 360;
      const ctx = c.getContext('2d');
      ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 600, 360);
      ctx.fillStyle = 'black'; ctx.font = '30px sans-serif';
      ctx.fillText('3x + 4 = 19', 210, 185);
      ctx.fillText('Other work', 20, 42);
      showScreenshot(fullScreenshot = c.toDataURL('image/jpeg'));
    })()`);
    await until(() => script(panel, 'document.querySelector("#snapshot").naturalWidth === 600'), 'loaded screenshot');
    const beforeCrop = panel.getBounds();
    const draft = () => script(panel, 'document.querySelector("#question").value');
    const startCircle = async () => {
      await click(panel, '#circle-problem');
      await until(() => shownControl(panel, 'crop-area'), 'circle tool opened');
      await until(() => panel.getBounds().width > beforeCrop.width, 'expanded selection workspace');
    };
    const restored = async () => {
      await until(() => panel.getBounds().width === beforeCrop.width, 'restored panel');
      assert.deepEqual(panel.getBounds(), beforeCrop);
    };
    await setQuestion(panel, 'Is my first step valid?');
    await startCircle();
    assert.equal(await shownControl(panel, 'selection-goal'), false);
    panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await restored();
    assert.equal(await draft(), 'Is my first step valid?');
    assert.equal(await script(panel, 'document.activeElement.id'), 'circle-problem');
    await setQuestion(panel, '');
    await startCircle();
    const draw = async steps => {
      const box = await until(() => script(panel, `(async () => {
        const area = document.querySelector('#crop-area');
        area.scrollIntoView({ block: 'center' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const rect = area.getBoundingClientRect();
        return document.elementFromPoint(rect.x + .75 * rect.width, rect.y + .5 * rect.height) === area
          ? rect.toJSON() : null;
      })()`), 'circle selection hit target');
      for (let i = 0; i <= steps; i++) {
        const angle = i * Math.PI / 10;
        const point = { x: Math.round(box.x + box.width * (.5 + .25 * Math.cos(angle))),
          y: Math.round(box.y + box.height * (.5 + .22 * Math.sin(angle))) };
        panel.webContents.sendInputEvent({ type: 'mouseMove', modifiers: i ? ['leftButtonDown'] : [], ...point });
        if (!i || i === steps) panel.webContents.sendInputEvent({
          type: i ? 'mouseUp' : 'mouseDown', button: 'left', clickCount: 1, ...point });
        await pause(24);
      }
    };
    for (const [goal, prompt] of [['hint', /one small hint/], ['check', /visible steps/]]) {
      await click(panel, '#selection-goal label:has(input[value="' + goal + '"])');
      await draw(20);
      await dragSelection(panel, '#crop-area', 'crop');
      await dragSelection(panel, '#crop-area', 'crop', true);
      await click(panel, '#apply-crop');
      await restored();
      assert.match(await draft(), prompt);
      await click(panel, '#restore-snapshot');
      await until(async () => !(await draft()), 'only the generated draft is cleared');
      await startCircle();
    }
    await draw(10);
    await until(async () => (await readText(panel, '#status')).includes('complete loop'), 'reject open arc');
    assert.equal(await script(panel, 'document.querySelector("#apply-crop").disabled'), true);
    await draw(20);
    await until(() => script(panel, '!document.querySelector("#apply-crop").disabled'), 'selection ready');
    panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right', modifiers: ['control'] });
    await until(async () => (await readText(panel, '#snapshot-dimensions')).includes('299 ×'), 'one pixel trim');
    panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right', modifiers: ['control', 'shift'] });
    await until(async () => (await readText(panel, '#snapshot-dimensions')).includes('300 ×'), 'one pixel extension');
    await captureForReview(panel, 'study-circle.png');
    await click(panel, '#apply-crop');
    await until(() => script(panel, 'document.querySelector("#snapshot").naturalWidth === 300'), 'exact crop');
    assert.match(await script(panel, 'document.querySelector("#question").value'), /wait for my attempt/);
    assert.equal(received.length, 0);
    await click(panel, '#send');
    await until(() => received.some(call => call.route === 'vision'), 'selected problem sent');
    const image = nativeImage.createFromDataURL('data:image/jpeg;base64,' + received[0].body.image_b64);
    assert.equal(image.getSize().width, 300);
    assert.ok(image.getSize().height < 180);
    await click(panel, '.practice-actions button:last-child');
    assert.match(await script(panel, 'document.querySelector("#question").value'), /Wait for my attempt/);
    assert.equal(received.length, 1, 'practice stays editable until submitted');
    await setQuestion(panel, 'My attempt');
    await click(panel, '.practice-actions button:first-child');
    assert.equal(await script(panel, 'document.querySelector("#question").value'), 'My attempt');
    await click(panel, '#send');
    await until(() => received.length === 2, 'text follow-up');
    assert.equal(received[1].body.conversation_id, 14);
    assert.equal(received[1].body.image_b64, undefined);
    console.log('PASS circle selection rejects open arcs, prepares a guided draft and sends only reviewed crop');
    assistant.suspend();
    tray.destroy();
    return;
  }
  if (process.argv.includes('--shared-panel-only')) {
    await session.defaultSession.cookies.set({ url: origin, name: 'session', httpOnly: true, value: 'synthetic-shared' });
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    const expectLabel = label => until(async () => (await readText(panel, '#session-label')) === label, label);
    await expectLabel('Up next');
    const remote = { id: 431, title: 'Synthetic geometry review', course: 'Synthetic Algebra', state: 'running', active_seconds: 60, planned_minutes: 20 };
    if (process.argv.includes('--shared-prep')) {
      proactiveSetting = { scope: studyOfferScope, prepareShared: true };
      await setQuestion(panel, 'Keep this draft');
      active = remote;
      await assistant.checkScheduled();
      await expectLabel('In progress');
      assert.equal(assignmentReads.length, 0);
      assert.equal(await script(panel, 'question.value'), 'Keep this draft');
      await setQuestion(panel, '');
      await assistant.checkScheduled();
      await until(() => shownControl(panel, 'assignment-match'), 'automatic shared match');
      assert.equal(await readText(panel, '#assignment-match-title'), remote.title);
      assert.equal(assignmentReads.length, 1);
      assert.equal(assistant.hasManagedSession(), false);
      await click(panel, '#cancel-assignment');
      await assistant.checkScheduled();
      await pause(350);
      assert.equal(assignmentReads.length, 1);
      assert.equal(await shownControl(panel, 'assignment-picker'), false);
      proactiveSetting = {scope: 'b'.repeat(64), prepareShared: true};
      active = {...remote, id: 432};
      await assistant.checkScheduled();
      await until(() => script(panel, 'sessionView.sessionId === 432 && !busy'), 'different scope');
      assert.equal(assignmentReads.length, 1);
      proactiveSetting = {scope: studyOfferScope, prepareShared: true};
      const gate = Promise.withResolvers();
      pendingAssignmentList = gate.promise;
      await assistant.checkScheduled();
      await until(() => assignmentReads.length === 2, 'shared lookup pending');
      proactiveSetting.prepareShared = false;
      gate.resolve();
      await until(() => script(panel, '!busy'), 'preference revoked');
      assert.equal(await shownControl(panel, 'assignment-picker'), false);
      assert.equal(assistant.hasManagedSession(), false);
      assistant.suspend();
      tray.destroy();
      console.log('PASS shared Canvas prep, draft protection, account isolation, opt-out and deduplication');
      return;
    }
    await setQuestion(panel, 'Keep this draft');
    active = remote;
    await assistant.checkScheduled();
    await expectLabel('In progress');
    assert.equal(await shownControl(panel, 'study-controls'), false);
    assert.equal(await readText(panel, '#session-timer'), '01:00 saved');
    assert.strictEqual(assignmentReads.length, 0);
    await script(panel, 'document.getElementById("shared-materials").click()');
    assert.strictEqual(assignmentReads.length, 0);

    await click(panel, '#shared-materials');
    await until(() => shownControl(panel, 'assignment-match'), 'shared match');
    assert.strictEqual(await readText(panel, '#assignment-match-title'), 'Synthetic geometry review');
    await pause(140);
    await captureForReview(panel, 'shared-materials.png');
    await click(panel, '#cancel-assignment');

    const gate = Promise.withResolvers();
    pendingAssignmentList = gate.promise;
    await click(panel, '#shared-materials');
    await until(() => assignmentReads.length === 2, 'held');
    active = { ...remote, state: 'paused' };
    gate.resolve();
    pendingAssignmentList = undefined;
    await until(() => script(panel, '!busy'), 'lookup settled');
    assert.strictEqual(await shownControl(panel, 'assignment-picker'), false);
    assert.strictEqual(assistant.hasManagedSession(), false);
    active = { ...remote, state: 'paused', active_seconds: 89 };
    const held = Promise.withResolvers();
    const pending = { pending: held.promise };
    holdNextCurrent = pending;
    await assistant.checkScheduled();
    await until(() => pending.requested, 'pending shared read');
    await click(panel, '#review-notes');
    await until(() => shownControl(panel, 'recall-reveal'), 'review open');
    held.resolve();
    await pause(200);
    assert.equal(await readText(panel, '#session-label'), 'In progress', 'late result ignored during review');
    await click(panel, '#recall-close');
    await assistant.checkScheduled();
    await expectLabel('Paused');
    assert.equal(await readText(panel, '#session-timer'), '01:29 saved');
    await captureForReview(panel, 'study-shared-panel.png');
    const stale = Promise.withResolvers();
    const staleRead = { pending: stale.promise };
    active = remote;
    holdNextCurrent = staleRead;
    await assistant.checkScheduled();
    await until(() => staleRead.requested, 'pending older running status');
    active = { ...remote, title: 'New session', id: 433, state: 'paused' };
    await click(panel, '#refresh-session');
    await until(async () => (await readText(panel, '#session-title')) === 'New session', 'manual refresh');
    stale.resolve();
    await pause(200);
    assert.equal(await readText(panel, '#session-title'), 'New session');
    active = null;
    await assistant.checkScheduled();
    await expectLabel('Up next');
    assert.equal(await script(panel, 'document.querySelector("#question").value'), 'Keep this draft');
    assert.equal(assistant.hasManagedSession(), false);
    assert.deepEqual(studyWrites, []);
    await session.defaultSession.cookies.remove(origin, 'session');
    await until(() => panel.isDestroyed() || !panel.isVisible(), 'clear shared study data on logout');
    assistant.suspend();
    tray.destroy();
    console.log('PASS visible shared session sync, late read guards and draft preservation');
    return;
  }
  if (process.argv.includes('--companion-return-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'study panel');
    await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'initial plan');
    await script(panel, 'document.querySelector("#question").value = "Keep this draft"');
    const other = new BrowserWindow({ width: 320, height: 180, show: true });
    const returnAfterChange = async (session, expected) => {
      other.focus();
      await until(() => !panel.isFocused(), 'working in another window');
      active = session;
      await pause(3100);
      panel.focus();
      await until(async () => (await readText(panel, '#session-label')) === expected, 'shared session ' + expected);
      assert.equal(assistant.hasManagedSession(), false);
      assert.equal(await script(panel, 'document.querySelector("#question").value'), 'Keep this draft');
    };
    const remote = { id: 431, title: 'Synthetic browser study', state: 'running', planned_minutes: 20 };
    await returnAfterChange(remote, 'In progress');
    await returnAfterChange({ ...remote, state: 'paused' }, 'Paused');
    await returnAfterChange(null, 'Up next');
    assert.equal(studyWrites.length, 0, 'returning to the panel never writes to the remote session');
    other.destroy();
    assistant.suspend();
    tray.destroy();
    console.log('PASS shared session refresh on return, draft preserved, no timer takeover');
    return;
  }
  const wrongAccount = process.argv.includes('--scheduled-materials-mismatch-only');
  if (wrongAccount || process.argv.includes('--scheduled-materials-off-only')) {
    proactiveSetting = { mode: 'off', scope: wrongAccount ? 'b'.repeat(64) : studyOfferScope, prepareCanvas: wrongAccount };
    await assistant.checkScheduled();
    await scheduledClick();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    await until(() => shownControl(panel, 'pause-study'), 'started');
    await until(() => script(panel, '!document.querySelector("#open-assignments").disabled'), 'idle');
    assert.deepEqual(assignmentReads, []);
    assert.equal(await shownControl(panel, 'assignment-picker'), false);
    assistant.suspend();
    tray.destroy();
    console.log('PASS Canvas lookup skipped for disabled or mismatched settings');
    return;
  }
  const directQuiz = splitSession || process.argv.includes('--scheduled-materials-quiz-only');
  const labelled = process.argv.includes('--scheduled-materials-label-only');
  if (retrySession || courseSession || process.argv.includes('--scheduled-materials-only') || directQuiz || labelled || deadlineSession) {
    proactiveSetting = { scope: studyOfferScope, mode: 'off', prepareCanvas: true };
    if (process.argv.includes('--verify-after-outage')) verificationFailure = 'offline';
    await assistant.checkScheduled();
    if (verificationFailure) {
      assert.equal(verificationReads, 2);
      assert.equal(scheduledPosts, 1);
      assert.equal(assistant.hasManagedSession(), true);
    }
    assert.equal(assignmentReads.length, 0);
    await scheduledClick();
    let panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    if (retrySession) {
      await until(async () => (await readText(panel, '#status')).includes('Canvas unavailable'), 'outage');
      assert.deepEqual(assignmentReads, ['GET']);
      if (deniedSession) {
        await script(panel, 'refreshPlan()');
        assert.equal(await script(panel, 'Boolean(sessionView.prepareCanvas || busy)'), false);
        assert.deepEqual(assignmentReads, ['GET']);
        assistant.suspend();
        tray.destroy();
        console.log('PASS Canvas access denial suppresses retries');
        return;
      }
      assistant.toggle();
      await until(() => panel.isDestroyed(), 'close after outage');
      await scheduledClick();
      panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'reopened panel');
      await until(() => shownControl(panel, 'assignment-match'), 'recovered');
      const title = await readText(panel, '#assignment-match-title');
      assert.equal(title, 'Synthetic automatic session');
      await click(panel, '#cancel-assignment');
      await script(panel, 'refreshPlan()');
      assert.equal(await script(panel, 'Boolean(sessionView.prepareCanvas || busy)'), false);
      assert.deepEqual(assignmentReads, ['GET', 'GET']);
      assert.deepEqual(received, []);
      assistant.suspend();
      tray.destroy();
      console.log('PASS scheduled Canvas retry');
      return;
    }
    if (courseSession) {
      await until(() => shownControl(panel, 'course-options'), 'same-course suggestions');
      assert.deepEqual(await script(panel, 'Array.from(document.querySelectorAll("#course-options strong"), el => el.textContent)'),
        [numbered ? 'Ch. 04 geometry' : courseQuiz ? 'Triangle area and height' : 'Synthetic automatic session', 'Linear equations', 'Practice exam']);
      const reason = await readText(panel, '#course-options small');
      if (numbered) assert.match(reason, /^Chapter 4 .*Due/);
      else assert.equal(reason.includes('Related topic'), courseQuiz);
      assert.equal(await script(panel, '$("read-deadline").disabled && $("quiz-deadline").disabled'), true);
      assert.equal(await script(panel, 'document.querySelector("#course-options input:checked")'), null);
      await click(panel, '#course-options input');
      await until(() => script(panel, '!$("read-deadline").disabled && !$("quiz-deadline").disabled'), 'course selection ready');
      await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await captureForReview(panel, 'course-options.png');
      assert.deepEqual(assignmentReads, ['GET']);
      assert.deepEqual(received, []);
      if (courseQuiz) {
        await click(panel, '#quiz-deadline');
        await until(() => shownControl(panel, 'drill'), 'selected course quiz');
      } else {
        await click(panel, '#read-deadline');
        await until(() => shownControl(panel, 'materials-text'), 'selected course materials');
        assert.match(await readText(panel, '#materials-text'), /perpendicular/);
      }
      assistant.suspend();
      tray.destroy();
      console.log('PASS scheduled course suggestions require a choice before opening Canvas materials');
      return;
    }
    if (deadlineSession) {
      await until(() => script(panel, 'document.querySelector("#deadline-choice")?.checkVisibility()'), 'picker');
      const optionCount = await script(panel, 'document.querySelector("#deadline-choice").options.length');
      assert.equal(optionCount, 3);
      const placeholderOption = await script(panel, 'document.querySelector("#deadline-choice").options[0].text');
      assert.equal(placeholderOption, 'Choose a due date');
      const emptyValue = await script(panel, 'document.querySelector("#deadline-choice").value');
      assert.equal(emptyValue, '');
      const disabledButton = await script(panel, 'document.querySelector("#read-deadline").disabled');
      assert.equal(disabledButton, true);
      const hiddenMatch = await script(panel, 'document.querySelector("#assignment-match").hidden');
      assert.equal(hiddenMatch, true);
      assert.equal(await script(panel, 'document.querySelector("#quiz-deadline").disabled'), true);
      await script(panel, 'document.querySelector("#deadline-choice").selectedIndex=2');
      await script(panel, 'document.querySelector("#deadline-choice").dispatchEvent(new Event("change"))');
      await captureForReview(panel, 'study-deadlines.png');
      await click(panel, deadlineQuiz ? '#quiz-deadline' : '#read-deadline');
      if (deadlineQuiz) {
        await until(() => shownControl(panel, 'drill'), 'quiz for selected deadline');
      } else {
        await until(() => shownControl(panel, 'materials-text'), 'materials');
        assert.match(await readText(panel, '#materials-text'), /perpendicular/);
      }
      assert.deepEqual(assignmentReads, ['GET']);
      assert.deepEqual(received, []);
      assistant.suspend();
      tray.destroy();
      console.log('PASS repeated Canvas assignment requires an explicit deadline before reading materials');
      return;
    }
    await until(() => shownControl(panel, 'assignment-match'), 'automatic Canvas match');
    assert.equal(await readText(panel, '#assignment-match-title'), 'Synthetic automatic session');
    if (splitSession) {
      assert.match(await readText(panel, '#assignment-match-action'), /Part 2 of 3 · Due /);
      await captureForReview(panel, 'study-split-match.png');
    }
    assert.deepEqual(assignmentReads, ['GET']);
    assert.equal(await script(panel, 'document.querySelector("#assignment-options").checkVisibility()'), false);
    await captureForReview(panel, 'study-scheduled.png');
    if (labelled) {
      notesOff = false;
      await click(panel, '#quiz-match');
      await until(() => shownControl(panel, 'drill'), 'quiz');
      await click(panel, '#drill-input');
      await panel.webContents.insertText('private guess');
      await click(panel, '#drill-check');
      await until(() => shownControl(panel, 'drill-course'), 'course label');
      await click(panel, '#drill-include-course');
      assert.equal(await script(panel, 'document.querySelector("#drill-tomorrow").checked'), false);
      assert.equal(await script(panel, 'document.querySelector("#drill-tomorrow").checkVisibility()'), true);
      await click(panel, '#drill-tomorrow');
      await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await captureForReview(panel, 'study-course-card.png');
      await click(panel, '#drill-save');
      await until(async () => (await readText(panel, '#drill-save-status')).includes('Saved in'), 'card saved');
      assert.equal(savedQuizCards[0].course, 'Synthetic Algebra');
      assert.equal(savedQuizCards[0].review_tomorrow, true);
      const saveStatus = await readText(panel, '#drill-save-status');
      assert.match(saveStatus, /2026-12-19 UTC/);
      assert.doesNotMatch(saveStatus, /private guess/);
      assert.doesNotMatch(JSON.stringify(savedQuizCards), /private guess/);
      await click(panel, '#materials-close');
      await until(() => script(panel, '!document.querySelector("#drill-include-course").checked'), 'label reset');
      assert.equal(await script(panel, 'document.querySelector("#drill-tomorrow").checked'), false);
      await click(panel, '#remove-assignment');
      await until(() => shownControl(panel, 'review-notes'), 'review available');
      await click(panel, '#review-notes');
      await until(() => shownControl(panel, 'recall-reveal'), 'course deck');
      assert.match(await readText(panel, '#recall-title'), /^\[Synthetic Algebra\] Geometry guide/);
      assert.equal(await readText(panel, '#recall-count'), '0 of 1 recalled');
      assert.deepEqual(received, []);
      assistant.suspend();
      tray.destroy();
      console.log('PASS opt-in course label, private guess omitted, label reset, exact course review');
      return;
    }
    if (directQuiz) {
      await script(panel, 'document.querySelector("#quiz-match").click()');
      assert.equal(await script(panel, 'document.querySelector("#materials").open'), false);
      await click(panel, '#quiz-match');
      await until(() => shownControl(panel, 'drill'), 'quiz');
      assert.match(await readText(panel, '#drill-sentence'), /_____/);
      await captureForReview(panel, 'study-direct-quiz.png');
      assert.deepEqual(received, []);
      await click(panel, '#drill-back');
      await until(() => shownControl(panel, 'materials-text'), 'visible');
      assert.match(await readText(panel, '#materials-text'), /perpendicular/);
      await click(panel, '#materials-practice');
      const stuck = process.argv.includes('--repeated-miss');
      for (const word of ['triangle', 'private guess', stuck ? 'second guess' : 'perpendicular']) {
        await until(() => shownControl(panel, 'drill-input'), 'quiz input');
        await click(panel, '#drill-input');
        await panel.webContents.insertText(word);
        await click(panel, '#drill-check');
        const scheduleVisible = await script(panel, 'document.querySelector("#drill-tomorrow").checkVisibility()');
        assert.equal(scheduleVisible, !splitSession && word !== 'triangle');
        if (scheduleVisible) {
          assert.equal(await script(panel, 'document.querySelector("#drill-tomorrow").checked'), false);
          if (word === 'private guess') await click(panel, '#drill-tomorrow');
        }
        await click(panel, '#drill-next');
      }
      await until(() => shownControl(panel, 'drill-apply'), 'targeted practice');
      assert.equal(await shownControl(panel, 'drill-recap'), stuck);
      if (stuck) {
        assert.equal(await readText(panel, '#drill-recap strong'), 'perpendicular');
        assert.doesNotMatch(await readText(panel, '#drill-recap'), /guess|triangle/i);
        assert.match(await readText(panel, '#drill-label'), /1 of 2 recalled/);
      }
      assert.match(await readText(panel, '#drill-apply'), /tricky terms/);
      assert.doesNotMatch(await readText(panel, '#materials-status'), /perpendicular/);
      await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await captureForReview(panel, 'study-quiz-transfer.png');
      if (splitSession || process.argv.includes('--scheduled-materials-quiz-only')) {
        await click(panel, '#drill-retry');
        assert.equal(await readText(panel, '#drill-recap'), '');
        assert.doesNotMatch(await readText(panel, '#materials-status'), /perpendicular/);
        assert.equal(await readText(panel, '#drill-result'), '');
        assert.match(await readText(panel, '#drill-sentence'), /_____/);
        assert.doesNotMatch(await readText(panel, '#drill-sentence'), /triangle|perpendicular/);
        assert.match(await readText(panel, '#drill-label'), /0 of 1/);
        if (splitSession) {
          assert.equal(await readText(panel, '#drill-sentence'), 'A wall can be _____ to a flat base.');
          assert.match(await readText(panel, '#materials-status'), /new sentence/);
          await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
          await captureForReview(panel, 'new-example.png');
        }
        await click(panel, '#drill-input');
        await panel.webContents.insertText(splitSession ? 'perpendicular' : 'private guess again');
        await click(panel, '#drill-check');
        assert.match(await readText(panel, '#drill-label'), /1 of 1 checked/);
        await click(panel, '#drill-next');
        assert.equal(await shownControl(panel, 'drill-retry'), false);
        assert.equal(await shownControl(panel, 'drill-recap'), !splitSession);
        assert.match(await readText(panel, '#drill-result'), splitSession ? /1 of 1 without hints/ : /0 of 1 without hints/);
        await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        await captureForReview(panel, 'study-retry-result.png');
        assert.deepEqual(savedQuizCards, []);
        assert.deepEqual(received, []);
      }
      await click(panel, '#drill-apply');
      await until(() => script(panel, '!document.querySelector("#materials").open'), 'reader closed');
      const draft = await script(panel, 'document.querySelector("#question").value');
      assert.match(draft, /perpendicular/);
      assert.doesNotMatch(draft, /private guess|triangle|polygon/i);
      await setQuestion(panel, '');
      await click(panel, '#assignment-materials');
      await until(() => shownControl(panel, 'materials-text'), 'second round ready');
      await click(panel, '#materials-practice');
      for (const word of ['triangle', 'perpendicular']) {
        await click(panel, '#drill-input');
        await panel.webContents.insertText(word);
        await click(panel, '#drill-check');
        await click(panel, '#drill-next');
      }
      assert.match(await readText(panel, '#drill-apply'), /new challenge/);
      assert.equal(await shownControl(panel, 'drill-retry'), false);
      await click(panel, '#drill-apply');
      const challenge = await script(panel, 'document.querySelector("#question").value');
      assert.match(challenge, /triangle/);
      assert.match(challenge, /perpendicular/);
      await click(panel, '#remove-assignment');
      await until(() => script(panel, '!document.querySelector("#question").value'), 'clear untouched draft');
      assert.deepEqual(savedQuizCards, []);
      assert.deepEqual(received, []);
      assistant.suspend();
      tray.destroy();
      console.log('PASS quiz directly from a scheduled match, source reading, no tutor request or automatic save');
      return;
    }
    await click(panel, '#browse-assignments');
    assert.equal(await script(panel, 'document.querySelector("#assignment-options").checkVisibility()'), true);
    await click(panel, '#cancel-assignment');
    await setQuestion(panel, 'Keep draft');
    await scheduledClick();
    assert.equal(await script(panel, 'document.querySelector("#question").value'), 'Keep draft');
    assert.deepEqual(assignmentReads, ['GET']);
    assert.deepEqual(opened, []);
    assistant.suspend();
    await scheduledClick();
    assert.ok(panel.isDestroyed(), 'expired notification does not reopen a session');
    tray.destroy();
    console.log('PASS scheduled notification opens the exact session with one opted-in Canvas lookup and preserves drafts');
    return;
  }
  if (process.argv.includes('--scheduled-verification-only')) {
    for (const failure of ['denied', 'limited', 'retry-after', 'mismatch', 'offline']) {
      verificationFailure = failure;
      verificationReads = 0;
      scheduledPosts = 0;
      scheduledClick = null;
      active = null;

      await assistant.checkScheduled();

      assert.equal(verificationReads, failure === 'offline' ? 2 : 1);
      assert.equal(scheduledPosts, 1);
      assert.equal(assistant.hasManagedSession(), failure === 'offline');
      assert.equal(typeof scheduledClick === 'function', failure === 'offline');
    }
    assistant.suspend();
    tray.destroy();
    console.log('PASS scheduled verification retries only transient reads, never the start');
    return;
  }
  if (process.argv.includes('--scheduled-refresh-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'study panel');
    await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'initial plan');
    let release;
    const stale = { pending: new Promise(resolve => { release = resolve; }) };
    holdNextCurrent = stale;
    await click(panel, '#refresh-session');
    await until(() => stale.requested, 'in-flight pre-start plan refresh');
    try {
      await assistant.checkScheduled();
      assert.equal(assistant.hasManagedSession(), true);
    } finally {
      release();
    }
    await until(async () => (await readText(panel, '#session-title')) === active.title, 'visible automatic session');
    assert.equal(await shownControl(panel, 'pause-study'), true);
    assert.equal(assistant.hasManagedSession(), true, 'stale refresh does not release the scheduled timer');
    assistant.suspend();
    console.log('PASS an open panel refreshes after scheduled start and retains the managed timer');
    tray.destroy();
    return;
  }
  if (process.argv.includes('--panel-text-size-only')) {
    assistant.setBar(true);
    const panel = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'compact bar');
    assert.equal(await script(panel, 'document.querySelector("#panel-text-size")'), null);
    const openPanel = async () => {
      await click(panel, '#expand');
      await until(() => panel.isVisible() && panel.webContents.getURL().endsWith('/study-assistant.html'), 'panel shown');
      await until(() => script(panel, '!document.querySelector("#panel-text-size").disabled'), 'loaded text size');
    };
    await openPanel();
    const questionSize = () => script(panel, 'parseFloat(getComputedStyle(document.querySelector("#question")).fontSize)');
    const initialSize = await questionSize();
    assert.equal(initialSize, 13);
    panel.focus();
    await script(panel, 'document.querySelector("#panel-text-size").focus()');
    await until(() => script(panel, 'document.hasFocus() && document.activeElement.id === "panel-text-size"'), 'keyboard focus');
    panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
    await until(() => selectedTextSize === 'large', 'large text selected with keyboard');
    assert.equal(await questionSize(), 16);
    panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
    await until(() => selectedTextSize === 'extra-large', 'extra large text selected with keyboard');
    assert.equal(await questionSize(), 19);
    assert.equal(await script(panel, 'document.body.scrollWidth <= document.body.clientWidth + 1'), true);
    assistant.dismiss();
    await until(() => panel.isVisible() && panel.webContents.getURL().endsWith('/study-assistant-bar.html'), 'bar restored');
    assert.equal(await script(panel, 'getComputedStyle(document.documentElement).fontSize'), '13px');
    await openPanel();
    assert.equal(await questionSize(), 19);
    console.log('PASS keyboard-controlled text sizing, narrow panel fitting, fixed bar size, and saved preference reload');
    tray.destroy();
    return;
  }
  if (process.argv.includes('--panel-resize-only')) {
    assistant.setBar(true);
    const panel = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'compact bar');
    const compact = panel.getSize();
    const panelReady = () => panel.isVisible() && panel.webContents.getURL().endsWith('/study-assistant.html');
    await click(panel, '#expand');
    await until(panelReady, 'expanded resize control');
    await until(async () => (await readText(panel, '#session-label')) === 'Up next', 'panel loaded');
    const initial = panel.getSize();
    const display = screen.getDisplayMatching(panel.getBounds()).workArea;
    assert.ok(display.width > initial[0] + 100 && display.height > initial[1] + 80, 'test needs room to resize');

    const contents = panel.webContents;
    panel.focus();
    await script(panel, 'document.querySelector("#resize-panel").focus()');
    await until(() => script(panel, 'document.hasFocus() && document.activeElement.id === "resize-panel"'),
      'resize grip keyboard focus');
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Right' });
    await until(() => panel.getSize()[0] > initial[0], 'keyboard resize');
    await until(async () => (await readText(panel, '#resize-panel-status')).includes(String(initial[0] + 24)),
      'keyboard resize announcement');
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await until(() => panel.getSize()[0] === initial[0], 'keyboard size reset');

    const point = await script(panel, '(() => { const grip = document.querySelector("#resize-panel");' +
      'grip.scrollIntoView({ block: "nearest" }); const rect = grip.getBoundingClientRect();' +
      'return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }; })()');
    contents.sendInputEvent({ type: 'mouseMove', ...point });
    contents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
    const moved = { x: point.x + 12, y: point.y + 10 };
    contents.sendInputEvent({ type: 'mouseMove', ...moved, modifiers: ['leftButtonDown'] });
    await until(() => panel.getSize()[0] > initial[0] && panel.getSize()[1] > initial[1], 'drag resize');
    contents.sendInputEvent({ type: 'mouseUp', ...moved, button: 'left', clickCount: 1 });
    const larger = panel.getSize();
    assistant.dismiss();
    await until(() => panel.isVisible() && panel.getSize()[0] === compact[0], 'compact size after close');
    assert.deepEqual(panel.getSize(), compact);
    await click(panel, '#expand');
    await until(panelReady, 'resized panel reopened');
    assert.deepEqual(panel.getSize(), larger);
    console.log('PASS trusted keyboard and drag resizing, size reset, fixed compact bar, and retained panel size');
    tray.destroy();
    return;
  }
  if (process.argv.includes('--screen-monitoring-only')) {
    const syntheticAuth = { url: origin, name: 'session', value: 'synthetic', httpOnly: true };
    await session.defaultSession.cookies.set(syntheticAuth);
    async function openFixture() {
      const fixture = new BrowserWindow({ title: syntheticSource, width: 600, height: 420,
        webPreferences: { backgroundThrottling: false } });
      await fixture.loadURL(origin + '/synthetic-source');
      return fixture;
    }
    async function openIndicator(fixture) {
      assistant.toggle();
      const panel = await until(() => BrowserWindow.getAllWindows().find(window =>
        window.isVisible() && window !== fixture), 'monitoring launcher');
      await click(panel, '#open-monitoring');
      return until(() => BrowserWindow.getAllWindows().find(window =>
        window.isVisible() && window.getTitle() === 'Plani Screen Monitoring'), 'monitoring indicator');
    }
    const fixture = await openFixture();
    if (process.argv.includes('--local-coach')) {
      reviewRecords[studyOfferScope] = [{ level: 3, stage: 0, due: 1 }, { level: 5, stage: 0, due: 5, recent: '100', lastDay: 4 }];
    }
    const indicator = await openIndicator(fixture);
    assert.equal(indicator.isContentProtected(), false, 'the monitoring indicator is visible in capture');
    await until(async () => /unavailable for this account/.test(await readText(indicator, '#message')),
      'server policy denies capture before source listing');
    assert.equal(await script(indicator, 'Boolean(stream)'), false);
    if (process.argv.includes('--reasoning-only')) {
      for (const [index, subject, first, last] of [
        [2, 'writing', 'The narrator is unreliable.', 'The accounts contradict each other.'],
        [3, 'reading', 'Trees cool streets.', 'Shade reduces direct sunlight.'],
        [4, 'science', 'The shaded surface will be cooler.', 'It absorbs less energy from sunlight.']
      ]) {
        await click(indicator, '#guide-open');
        await click(indicator, '#guide-subject');
        for (const keyCode of [...Array(index).fill('Down'), 'Enter']) {
          indicator.webContents.sendInputEvent({ type: 'keyDown', keyCode });
          indicator.webContents.sendInputEvent({ type: 'keyUp', keyCode });
        }
        await until(async () => (await script(indicator, '$("guide-subject").value')) === subject, 'subject');
        for (const answer of [first, subject === 'science' ? '' : first, last]) {
          await click(indicator, '#guide-scratch');
          if (answer) await indicator.webContents.insertText(answer);
          await click(indicator, '#retry-coach');
        }
        assert.equal(await readText(indicator, '#retry-title'), 'Review your reasoning');
        assert.match(await readText(indicator, '#retry-advice'), subject === 'science' ? /blank/ : /repeats/);
        assert.equal(await script(indicator, '$("guide-review").children[1].classList.contains("suggested")'), true);
        await click(indicator, '.reason-step.suggested');
        assert.equal(await script(indicator, '$("guide-scratch").value'), subject === 'science' ? '' : first);
        await script(indicator, '$("guide-scratch").select()');
        await indicator.webContents.insertText(subject === 'writing' ? '<b>Chapter 2</b>' : 'The shaded surface measured 5 degrees cooler.');
        await click(indicator, '#retry-coach');
        assert.equal(await script(indicator, '$("guide-scratch").value'), last);
        await click(indicator, '#retry-coach');
        assert.doesNotMatch(await readText(indicator, '#retry-advice'), /blank|repeats/);
        assert.equal(await script(indicator, '$("guide-review").querySelectorAll("b").length'), 0);
        await captureForReview(indicator, 'reasoning-' + subject + '.png');
        await click(indicator, '#retry-coach');
        assert.equal(await script(indicator, 'offer.hidden && !$("guide-review").childElementCount && !$("guide-scratch").value && !stream && !cloudAllowed'), true);
      }
      assert.equal(monitoringFrames.length, 0);
      assistant.suspend();
      fixture.destroy();
      tray.destroy();
      console.log('PASS writing, reading and science self-checks, revision and clearing without capture');
      return;
    }
    if (process.argv.includes('--local-coach')) {
      await until(() => shownControl(indicator, 'due-review'), 'due review shortcut');
      await script(indicator, '$("next-skill").click()');
      assert.match(await readText(indicator, '.review-title'), /negative solutions/);
      await click(indicator, '#next-skill');
      assert.match(await readText(indicator, '.review-title'), /parentheses/);
      await script(indicator, '$("due-review").click()');
      assert.equal(await shownControl(indicator, 'equation-panel'), false);
      await script(indicator, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await captureForReview(indicator, 'due-shortcut.png');
      assert.ok(await script(indicator, '(() => { const b = $("due-review"); return b.scrollHeight <= b.clientHeight && b.scrollWidth <= b.clientWidth; })()'), 'review label fits');
      await click(indicator, '#due-review');
      await until(() => shownControl(indicator, 'equation-panel'), 'started due skill');
      assert.equal(await readText(indicator, '#equation-level'), 'Level 5');
      assert.match(await readText(indicator, '#equation-result'), /parentheses multiply/);
      assert.equal(await script(indicator, '!stream && !cloudAllowed'), true);
      await click(indicator, '#clear-review');
      await until(() => !reviewRecords[studyOfferScope], 'cleared initial reviews');
      await click(indicator, '#retry-dismiss');
      assert.equal(await script(indicator, '$("due-review").hidden'), true);
      async function openMath() {
        await click(indicator, '#guide-open');
        await until(() => shownControl(indicator, 'guide-subject'), 'local walkthrough before capture');
        await click(indicator, '#guide-subject');
        indicator.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
        indicator.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
        indicator.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
        indicator.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
        await until(async () => (await readText(indicator, '#retry-title')) === 'Identify the goal', 'equation guide');
      }
      await openMath();
      await click(indicator, '#retry-coach');
      await click(indicator, '#guide-scratch');
      await until(() => script(indicator, 'document.activeElement === $("guide-scratch")'), 'scratch focused');
      await indicator.webContents.insertText('Subtract four');
      await until(() => script(indicator, '$("guide-scratch").value === "Subtract four"'), 'scratch entered');
      await click(indicator, '#retry-back');
      await until(() => script(indicator, '$("guide-scratch").value === ""'), 'guide step restored');
      await click(indicator, '#retry-coach');
      await until(() => script(indicator, '$("guide-scratch").value === "Subtract four"'), 'guide step restored');
      assert.match(await readText(indicator, '#guide-count'), /1 of 2 written/);
      const example = await readText(indicator, '#retry-advice');
      assert.match(example, /2x/);
      await checkLocalReader(indicator, (await readText(indicator, '#retry-title')) + '. ' + example, 'guide-read');
      await script(indicator, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await captureForReview(indicator, 'guide-math.png');
      await click(indicator, '#retry-coach');
      const equation = await readText(indicator, '#equation-prompt');
      const [, coefficient, offset, rhs] = equation.match(/^(\d+)x \+ (\d+) = (\d+)$/);
      const solution = String((rhs - offset) / coefficient);
      await script(indicator, '$("equation-check").click()');
      assert.equal(await readText(indicator, '#equation-result'), '');
      await click(indicator, '#equation-input');
      await indicator.webContents.insertText('99');
      if (process.argv.includes('--practice-hints')) {
        await script(indicator, '$("equation-hint").click()');
        assert.equal(await readText(indicator, '#equation-result'), '');
        await click(indicator, '#equation-hint');
        const hint = await readText(indicator, '#equation-result');
        assert.match(hint, /Subtract/);
        assert.equal(await script(indicator, '$("equation-input").value'), '99');
        assert.ok(await script(indicator, 'document.activeElement === $("equation-input")'));
        const title = await readText(indicator, '#retry-title');
        const advice = await readText(indicator, '#retry-advice');
        await checkLocalReader(indicator, title + '. ' + advice + ' ' + equation + '. ' + hint, 'guide-read');
        await script(indicator, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        await captureForReview(indicator, 'practice-hint.png');

        await click(indicator, '#equation-hint');
        assert.match(await readText(indicator, '#equation-result'), /Divide/);
        assert.equal(await shownControl(indicator, 'equation-hint'), false);
      } else {
        await click(indicator, '#equation-check');
        assert.match(await readText(indicator, '#equation-result'), /Subtract/);
      }
      await click(indicator, '#retry-back');
      await until(() => script(indicator, '$("guide-scratch").value === "Subtract four"'), 'guide step restored');
      await click(indicator, '#retry-coach');
      assert.equal(await readText(indicator, '#equation-prompt'), equation);
      await script(indicator, '$("equation-input").select()');
      await indicator.webContents.insertText(solution);
      indicator.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      indicator.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
      await until(async () => (await readText(indicator, '#equation-result')).startsWith('Correct'), 'verified substitution');
      await script(indicator, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await captureForReview(indicator, 'guide-practice.png');
      await script(indicator, '$("save-review").click()');
      assert.deepEqual(reviewRecords, {});
      await click(indicator, '#save-review');
      await until(() => reviewRecords[studyOfferScope]?.[0]?.stage === 0, 'missed skill due');
      await until(() => shownControl(indicator, 'clear-review'), 'review stored');
      await click(indicator, '#equation-check');
      assert.notEqual(await readText(indicator, '#equation-prompt'), equation);
      assert.equal(await readText(indicator, '#equation-level'), 'Level 1');
      assert.equal(await script(indicator, '$("equation-input").value'), '');
      await until(() => shownControl(indicator, 'start-review'), 'due skill available');
      await click(indicator, '#start-review');
      const second = await readText(indicator, '#equation-prompt');
      const [, a, b, c] = second.match(/^(\d+)x \+ (\d+) = (\d+)$/);
      const x = (c - b) / a;

      await click(indicator, '#equation-input');
      await until(() => script(indicator, 'document.activeElement === $("equation-input")'), 'review input focus');
      await indicator.webContents.insertText(String(x));
      await until(() => script(indicator, '$("equation-input").value === ' + JSON.stringify(String(x))), 'review answer entered');
      await click(indicator, '#equation-check');

      await click(indicator, '#save-review');
      await until(() => reviewRecords[studyOfferScope]?.[0]?.stage === 1, 'independent solution');
      await until(async () => (await readText(indicator, '#review-status')).includes('tomorrow'), 'spaced review');
      assert.equal(await readText(indicator, '#save-level'), 'Save level 2');
      assert.deepEqual(levelRecords, {});

      await script(indicator, '$("save-level").click()');
      assert.deepEqual(levelRecords, {});
      await click(indicator, '#save-level');
      await until(() => levelRecords[studyOfferScope] === 2, 'saved');
      await click(indicator, '#retry-dismiss');

      await openMath();
      for (let i = 0; i < 2; i++) {
        await click(indicator, '#retry-coach');
      }

      await until(() => shownControl(indicator, 'resume-level'), 'resume available');
      await click(indicator, '#resume-level');
      assert.equal(await readText(indicator, '#equation-level'), 'Level 2');

      for (const level of [2, 3]) {
        const prompt = await readText(indicator, '#equation-prompt');
        const match = prompt.match(/(-?\d+)x\s*([+-])\s*(\d+)\s*=\s*(-?\d+)/);
        const coeff = parseInt(match[1]);
        const sign = match[2] === '-' ? -1 : 1;
        const offset = parseInt(match[3]);
        const rhs = parseInt(match[4]);
        const x = (rhs - (sign * offset)) / coeff;

        await click(indicator, '#equation-input');
        await until(() => script(indicator, 'document.activeElement === $("equation-input")'), 'review input focus');
        await indicator.webContents.insertText(String(x));
        await until(() => script(indicator, '$("equation-input").value === ' + JSON.stringify(String(x))), 'review answer entered');
        await click(indicator, '#equation-check');

        assert.equal(await readText(indicator, '#save-level'), 'Save level ' + (level + 1));

        if (level === 2) {
          await click(indicator, '#equation-check');
        }
      }

      await click(indicator, '#save-level');
      await until(() => levelRecords[studyOfferScope] === 4, 'saved level 4');
      await click(indicator, '#retry-dismiss');
      await openMath();
      await click(indicator, '#retry-coach');
      await click(indicator, '#retry-coach');
      await until(() => shownControl(indicator, 'resume-level'), 'resume');
      await click(indicator, '#resume-level');

      assert.equal(await readText(indicator, '#equation-level'), 'Level 4');
      const promptFinal = await readText(indicator, '#equation-prompt');
      const [left, right] = promptFinal.split(' = ').map(side => side.replaceAll(' ', '').split('x').map(Number));
      const levelFourAnswer = (right[1] - left[1]) / (left[0] - right[0]);
      assert.ok(Number.isInteger(levelFourAnswer));
      await click(indicator, '#equation-input');
      await indicator.webContents.insertText(String(levelFourAnswer));
      await click(indicator, '#equation-check');
      await click(indicator, '#save-level');
      await until(() => levelRecords[studyOfferScope] === 5, 'saved level 5');
      await click(indicator, '#retry-dismiss');
      await openMath();
      await click(indicator, '#retry-coach');
      await click(indicator, '#retry-coach');
      await until(() => shownControl(indicator, 'resume-level'), 'resume');
      await click(indicator, '#resume-level');
      assert.equal(await readText(indicator, '#equation-level'), 'Level 5');
      assert.ok((await readText(indicator, '#equation-prompt')).includes('(x'));
      await script(indicator, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await captureForReview(indicator, 'practice-distribution.png');
      assert.match(await readText(indicator, '#review-status'), /addition due tomorrow/);
      await click(indicator, '#clear-review');
      await until(() => !reviewRecords[studyOfferScope], 'review history removed');
      assert.equal(levelRecords[studyOfferScope], 5);
      await click(indicator, '#forget-level');
      await until(() => levelRecords[studyOfferScope] === undefined, 'forgot');
      await click(indicator, '#retry-dismiss');
      await until(() => script(indicator, '$("guide-scratch").value === ""'), 'guide step restored');
      assert.equal(await readText(indicator, '#equation-prompt'), '');
      assert.equal(await script(indicator, '!stream && !tips.checked && !cloudAllowed && offer.hidden'), true);
      assert.equal(monitoringFrames.length, 0);
    }
    monitoringAllowed = true;
    await click(indicator, '#refresh');
    const selectFixture = monitor => until(() => script(monitor, '(() => {' +
      'const picker = document.getElementById("source");' +
      'const choice = Array.from(picker.options).find(o => o.textContent === ' +
      JSON.stringify('Window · ' + syntheticSource) + ');' +
      'if (!choice) return false; picker.value = choice.value; picker.dispatchEvent(new Event("change"));' +
      'return !document.getElementById("start").disabled; })()'), 'synthetic capture source');
    const expectActive = monitor => until(() => script(monitor, 'Boolean(stream && frame.width && frame.height && ' +
      'document.getElementById("status").textContent === "Screen monitoring active")'), 'scoped native screen capture');
    await selectFixture(indicator);
    assert.equal(await script(indicator, 'Array.from(document.getElementById("source").options)' +
      '.some(option => /Plani Screen Monitoring|IntelliPlan Study Assistant|Plani setup/.test(option.textContent))'), false);
    await script(indicator, 'document.getElementById("start").click()');
    assert.equal(await readText(indicator, '#status'), 'Monitoring off');
    await click(indicator, '#start');
    await expectActive(indicator);
    await until(async () => /unavailable on this server/.test(await readText(indicator, '#cloud-unavailable')),
      'disabled route shows frame-free availability result');
    assert.equal(await readText(indicator, '#cloud-status'), 'Monitoring stays on this device.');
    assert.equal(await shownControl(indicator, 'screen-tutor'), false);
    assert.equal((await script(indicator, 'screenObservation.askScreen("Synthetic test", "/9j/AAAA")')).reply, undefined);
    assert.equal(monitoringFrames.length, 0, 'disabled capability never receives screen content');
    assert.equal(await script(indicator, 'stream.getAudioTracks().length'), 0);
    assert.equal(await script(indicator, 'Math.max(frame.width, frame.height) <= 320'), true);
    fixture.focus();
    await until(() => !indicator.isFocused(), 'captured window is focused');
    assistant.dismiss();
    assert.equal(indicator.isVisible(), true, 'indicator remains open independently of the panel');
    const tipsOn = () => script(indicator, 'document.querySelector("#retry-enabled").checked');
    assert.equal(await tipsOn(), false);
    await click(indicator, '#retry-enabled');
    const autoPop = process.argv.includes('--auto-pop');
    if (autoPop) await click(indicator, '#pop-tip');
    const originalSize = indicator.getSize();
    const compactMonitor = async () => {
      await click(indicator, '#compact');
      await until(() => script(indicator, 'document.body.classList.contains("strip")'), 'compact indicator');
      assert.ok(indicator.getSize()[1] <= 58, 'indicator fits its compact height');
      assert.equal(await script(indicator, '["compact","pause","stop"].every(id => { const r = document.getElementById(id).getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })'), true);
    };
    await compactMonitor();
    assert.equal(await shownControl(indicator, 'strip-circle'), true);
    await click(indicator, '#strip-circle');
    await until(() => script(indicator, 'selectionMode === "editing" && !compact'), 'local crop from compact bar');
    await click(indicator, '#confirm-selection');
    assert.equal(await shownControl(indicator, 'crop-read'), true);
    assert.equal(await shownControl(indicator, 'screen-tutor'), false);
    assert.equal(await script(indicator, '$("screen-draft").value'), '');
    if (process.argv.includes('--test-local-ocr')) await exerciseCropCoach(true);
    await click(indicator, '#clear-selection');
    assert.equal(monitoringFrames.length, 0, 'local practice never shares a crop');
    await compactMonitor();
    assert.equal(await readText(indicator, '#compact-status'), 'On device');
    fixture.focus();
    await script(fixture, `const patch = document.createElement('div');
      patch.style.cssText = 'position:fixed;left:26%;top:62%;height:12%;background:#e00040';
      document.body.appendChild(patch);`);
    for (const width of [0, 14, 0, 21, 0]) {
      await script(fixture, 'patch.style.width = "' + width + '%"');
      // Keep each synthetic edit visible across a full two-second sampling interval.
      await pause(2400);
      const sampled = await script(indicator, 'frameSampledAt');
      await until(() => script(indicator, 'frameSampledAt > ' + sampled + ' && ' +
        '(() => { const data = frame.getContext("2d").getImageData(0,0,frame.width,frame.height).data;' +
        'let red = 0; for (let i=0; i<data.length; i+=4) if(data[i]>160 && data[i+1]<60 && data[i+2]<120) red++;' +
        'return (red > frame.width * frame.height * .006) === ' + Boolean(width) + '; })()'), 'sample synthetic change ' + width);
    }
    assert.equal(await shownControl(indicator, 'retry-offer'), true);
    assert.equal(await readText(indicator, '#retry-hint'), 'Review equation area');
    assert.equal(indicator.isFocused(), false, 'local tip did not steal focus');
    assert.equal(monitoringFrames.length, 0);
    if (autoPop) {
      assert.equal(await readText(indicator, '#compact'), 'Compact');
    } else {
      assert.equal(await readText(indicator, '#compact'), 'View tip');
      await captureForReview(indicator, 'study-monitor-strip.png');
      await click(indicator, '#compact');
    }
    await until(() => script(indicator, '!document.body.classList.contains("strip")'), 'expanded indicator');
    assert.deepEqual(indicator.getSize(), originalSize);
    await captureForReview(indicator, 'study-local-tip.png');
    if (autoPop && process.argv.includes('--expire-tip')) {
      await pause(46_000);
      assert.equal(await script(indicator, 'compact && offer.hidden'), true);
      assert.equal(indicator.isFocused(), false, 'automatic return never takes focus');
      assert.equal(await tipsOn(), true);
      assert.equal(await script(indicator, '$("pop-tip").checked'), true);
      await click(indicator, '#compact');
      await until(() => script(indicator, '!compact'), 'reopen after timeout');
      await click(indicator, '#retry-enabled');
    } else if (autoPop && process.argv.includes('--skip-tip')) {
      await script(indicator, 'document.getElementById("retry-later").click()');
      assert.equal(await shownControl(indicator, 'retry-offer'), true);
      await click(indicator, '#retry-later');
      await until(() => script(indicator, 'compact && offer.hidden'), 'return to strip');
      assert.equal(await tipsOn(), true);
      assert.equal(await script(indicator, '$("pop-tip").checked'), true);
      assert.equal(monitoringFrames.length, 0);
      await click(indicator, '#compact');
      await until(() => script(indicator, '!compact'), 'reopen after postponing');
      await click(indicator, '#retry-enabled');
    } else if (process.argv.includes('--local-coach')) {
      await script(indicator, 'document.getElementById("retry-coach").click()');
      assert.equal(await shownControl(indicator, 'retry-progress'), false);
      const advance = () => click(indicator, '#retry-coach');
      await advance();
      assert.match(await readText(indicator, '#retry-progress'), /Step 1 of 3/);
      assert.equal(await shownControl(indicator, 'retry-back'), false);
      assert.equal(await script(indicator, 'retrySuggestion === null'), true);
      await advance();
      await advance();
      assert.equal(await readText(indicator, '#retry-coach'), 'Done');
      await click(indicator, '#retry-back');
      assert.match(await readText(indicator, '#retry-progress'), /Step 2 of 3/);
      await script(indicator, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await captureForReview(indicator, 'study-coach.png');
      await advance();
      await advance();
      assert.equal(await shownControl(indicator, 'retry-offer'), false);
      assert.equal(await tipsOn(), true);
      assert.equal(monitoringFrames.length, 0);
      await click(indicator, '#retry-enabled');
    } else await click(indicator, '#retry-dismiss');
    assert.equal(await tipsOn(), false);
    assert.equal(await shownControl(indicator, 'retry-offer'), false);
    await click(indicator, '#retry-enabled');
    assert.equal(await readText(indicator, '#status'), 'Screen monitoring active');
    await compactMonitor();
    await script(indicator, 'window.observedTrack = stream.getVideoTracks()[0]');
    await click(indicator, '#pause');
    assert.equal(await readText(indicator, '#status'), 'Monitoring paused');
    await until(() => indicator.getSize()[1] === originalSize[1], 'pause restores indicator');
    assert.equal(await readText(indicator, '#cloud-status'), 'Cloud sharing is off.');
    assert.equal(await script(indicator, 'observedTrack.readyState === "ended" && frame.width === 0 && frame.height === 0'), true);
    monitoringFrameAvailable = true;
    await click(indicator, '#start');
    await until(async () => (await readText(indicator, '#status')) === 'Screen monitoring active', 'explicit resume');
    await until(() => shownControl(indicator, 'screen-tutor'), 'eligible screen tutor controls');
    assert.equal(await tipsOn(), false, 'pause clears the tip permission');
    const writeDraft = (monitor, value) => script(monitor, '(() => {const draft = document.getElementById("screen-draft");' +
      'draft.value = ' + JSON.stringify(value) + '; draft.dispatchEvent(new Event("input")); })()');
    const readDraft = monitor => script(monitor, 'document.getElementById("screen-draft").value');
    const readContext = monitor => script(monitor, 'document.getElementById("screen-context").value');
    const selectGuide = (monitor, value) => script(monitor, '(() => {const guide = document.getElementById("screen-guide");' +
      'guide.value = ' + JSON.stringify(value) + '; guide.dispatchEvent(new Event("change")); })()');
    const enableSharing = async monitor => {
      await click(monitor, '#cloud-consent');
      await until(async () => /sharing is on/i.test(await readText(monitor, '#cloud-status')), 'explicit cloud consent');
    };
    const simulateReversals = (delay, monitor = indicator) => script(monitor, `(() => {
      // A live sample can land between enabling tips and this synthetic sequence.
      // Start with a clean frame baseline, preserving the real cooldown and tip count.
      retries.reset();
      const context = frame.getContext('2d');
      const start = performance.now() + ${delay};
      [0, .12, 0, .19, 0].forEach((size, index) => {
        context.fillStyle = 'white';
        context.fillRect(0, 0, frame.width, frame.height);
        context.fillStyle = 'black';
        context.fillRect(12, 16, frame.width * size, frame.height * .1);
        checkForTip(context, start + index * 2000);
      });
    })()`);
    await click(indicator, '#retry-enabled');
    await simulateReversals(0);
    assert.equal(await shownControl(indicator, 'retry-offer'), false, 'cooldown across pause');
    await writeDraft(indicator, 'keep this draft');
    await simulateReversals(610000);
    assert.equal(await shownControl(indicator, 'retry-offer'), false, 'draft blocks tips');
    await writeDraft(indicator, '');
    await simulateReversals(620000);
    assert.equal(await shownControl(indicator, 'retry-hint'), true);
    await script(indicator, '$("retry-hint").click()');
    assert.equal(await script(indicator, 'selectionMode'), 'live');
    await click(indicator, '#retry-hint');
    assert.match(await readDraft(indicator), /one small hint/);
    assert.equal(await script(indicator, 'selectionMode'), 'editing');
    assert.equal(await script(indicator, 'bounds.left === 0 && bounds.top === 0'), true);
    assert.equal(await script(indicator, '$("ask-screen").disabled && !$("cloud-consent").checked'), true);
    await script(indicator, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(indicator, 'study-suggested-area.png');
    await click(indicator, '#confirm-selection');
    assert.equal(await script(indicator, 'selectionMode'), 'selected');
    if (process.argv.includes('--test-local-ocr')) await exerciseCropCoach();
    async function exerciseCropCoach(fraction = false) {
      const negative = !fraction && process.argv.includes('--negative-coefficients');
      const simple = !fraction && process.argv.includes('--one-step');
      const quotient = !fraction && process.argv.includes('--quotient');
      const distribute = !fraction && process.argv.includes('--distribute');
      const both = !fraction && process.argv.includes('--both-sides');
      await script(indicator, `
        (() => {
          const canvas = preview;
          const ctx = canvas.getContext('2d');
          canvas.width = 520;
          canvas.height = 120;
          ctx.fillStyle = 'white';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = 'black';
          ctx.font = '32px "Times New Roman"';
          ctx.fillText('${negative ? '-3x + 4 = 19' : simple ? '3x = 12' : quotient ? 'x / 3 + 4 = 9' : distribute ? '3(x + 4) = 21' : both ? '5x + 3 = 2x + 15' : fraction ? '6x + 2 = 6' : '3x + 12 = 27'}', 15, 65);
        })()`);
      await script(indicator, '$("crop-read").scrollIntoView({ block: "center" })');
      await click(indicator, '#crop-read');
      await until(() => shownControl(indicator, 'crop-work'), 'OCR finished');

      const equationValue = await script(indicator, '$("crop-equation").value.toLowerCase()');
      assert.equal(equationValue.replaceAll(' ', '').replace(/[−–]/g, '-'), negative ? '-3x+4=19' : simple ? '3x=12' : quotient ? 'x/3+4=9' : distribute ? '3(x+4)=21' : both ? '5x+3=2x+15' : fraction ? '6x+2=6' : '3x+12=27');
      if (negative || simple || both || distribute || quotient) {
        const steps = negative ? ['15', '-5'] : simple ? ['4'] : quotient ? ['5', '15'] : distribute ? ['12', '9', '3'] : ['3', '12', '4'];
        await click(indicator, '#crop-start');
        for (const [index, step] of steps.entries()) {
          assert.match(await readText(indicator, '#coach-display'), new RegExp('Step ' + (index + 1) + ' of ' + steps.length));
          const targets = negative ? ['+ 4', '-3'] : simple ? ['3'] : quotient ? ['+ 4', '/ 3'] :
            distribute ? ['3', '+ 12', '3'] : ['2x', '+ 3', '3'];
          assert.equal(await readText(indicator, '#coach-focus mark'), targets[index]);
          await click(indicator, '#crop-answer');
          await indicator.webContents.insertText(step);
          await click(indicator, '#crop-check');
          if (index === 0) {
            await pause(150);
            await captureForReview(indicator, negative ? 'crop-negative.png' : simple ? 'crop-one-step.png' : quotient ? 'crop-quotient.png' : distribute ? 'crop-distribute.png' : 'crop-both.png');
          }
        }
        assert.match(await readText(indicator, '#crop-status'), /Correct/);
        assert.equal(await script(indicator, '$("coach-focus").hidden && !$("coach-focus").textContent'), true);
        await click(indicator, '#crop-similar');
        const result = await script(indicator, '$("crop-equation").value');
        if (negative) {
          const [, offset, rhs] = result.match(/^-3x \+ (\d+) = (-?\d+)$/);
          const answer = (Number(rhs) - Number(offset)) / -3;
          assert.notEqual(answer, -5);
          await click(indicator, '#crop-answer');
          await indicator.webContents.insertText(String(answer));
          await click(indicator, '#crop-check');
          assert.match(await readText(indicator, '#crop-status'), /Correct/);
          await click(indicator, '#crop-schedule');
          await until(() => reviewRecords[studyOfferScope]?.some(r => r.level === 11 && r.stage === 1), 'negative review saved');
        } else if (simple) {
          assert.match(result, /^3x = /);
          const parts = result.split('=');
          const rightSide = parseInt(parts[1].trim());
          const answer = rightSide / 3;

          await click(indicator, '#crop-answer');
          await indicator.webContents.insertText(String(answer));
          await click(indicator, '#crop-check');
          assert.match(await readText(indicator, '#crop-status'), /Correct/);
          await click(indicator, '#crop-schedule');
          await until(() => reviewRecords[studyOfferScope]?.some(r => r.level === 9 && r.stage === 1), 'one-step review scheduled');
        } else if (quotient) {
          assert.ok(['x/3+4=8', 'x/3+4=10'].includes(result.replaceAll(' ', '')));
          for (const value of ['999', '998']) {
            await click(indicator, '#crop-answer');
            await script(indicator, '$("crop-answer").select()');
            await indicator.webContents.insertText(value);
            await click(indicator, '#crop-check');
          }
          assert.match(await readText(indicator, '#coach-display'), /Step 1/);
          assert.equal(await script(indicator, '$("crop-equation").value'), result);
          await pause(150);
          await captureForReview(indicator, 'crop-adaptive.png');
          await click(indicator, '#crop-solo');
          assert.match(await readText(indicator, '#coach-display'), /on your own/);
          assert.equal(await shownControl(indicator, 'coach-focus'), false);
          const correctAnswer = String((Number(result.split('=')[1]) - 4) * 3);
          await click(indicator, '#crop-answer');
          await script(indicator, '$("crop-answer").select()');
          await indicator.webContents.insertText(correctAnswer);
          await click(indicator, '#crop-check');
          assert.match(await readText(indicator, '#crop-status'), /Correct/);
          await click(indicator, '#crop-schedule');
          await until(() => reviewRecords[studyOfferScope]?.some(r => r.level === 6 && r.stage === 0), 'division review saved');
          assert.match(await readText(indicator, '#crop-status'), /division due now/);
          await pause(150);
          await captureForReview(indicator, 'crop-scheduled.png');
          await click(indicator, '#crop-similar');
          const fresh = await script(indicator, '$("crop-equation").value');
          await click(indicator, '#crop-answer');
          await indicator.webContents.insertText(String((Number(fresh.split('=')[1]) - 4) * 3));
          await click(indicator, '#crop-check');
          await click(indicator, '#crop-schedule');
          await until(async () => /division due tomorrow/.test(await readText(indicator, '#crop-status')), 'division review advanced');
          assert.equal(reviewRecords[studyOfferScope].find(r => r.level === 6).stage, 1);
        } else if (distribute) assert.ok(['3(x + 4) = 18', '3(x + 4) = 24'].includes(result));
        else assert.equal(result.match(/x/g).length, 2);
      } else if (fraction) {
        await click(indicator, '#crop-start');

        await click(indicator, '#crop-answer');
        await indicator.webContents.insertText('4');
        await click(indicator, '#crop-check');
        assert.match(await readText(indicator, '#coach-display'), /fraction/i);
        assert.equal(await readText(indicator, '#coach-focus'), '6x = 4');
        assert.equal(await readText(indicator, '#coach-focus mark'), '6');

        await click(indicator, '#crop-answer');
        await indicator.webContents.insertText('0.666667');
        await click(indicator, '#crop-check');
        assert.match(await readText(indicator, '#crop-status'), /fraction/i);
        await script(indicator, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        await captureForReview(indicator, 'crop-fraction.png');

        await click(indicator, '#crop-answer');
        await script(indicator, '$("crop-answer").select()');
        await indicator.webContents.insertText('4/6');
        await click(indicator, '#crop-check');
        assert.match(await readText(indicator, '#crop-status'), /2\/3/);

        await click(indicator, '#crop-similar');
        const newEquation = await script(indicator, '$("crop-equation").value');
        const [, addend, total] = newEquation.match(/^6x \+ (\d+) = (\d+)$/);
        assert.ok([2, 4].includes((Number(total) - Number(addend)) % 6));
      } else {
        await click(indicator, '#crop-start');
        await click(indicator, '#crop-answer');
        await indicator.webContents.insertText('15');
        await click(indicator, '#crop-check');

        await script(indicator, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        await captureForReview(indicator, 'crop-steps.png');
        const step2Text = await readText(indicator, '#coach-display');
        assert.match(step2Text, /Step 2/);

        await click(indicator, '#crop-answer');
        await indicator.webContents.insertText('5');
        await click(indicator, '#crop-check');

        const statusText = await readText(indicator, '#crop-status');
        assert.match(statusText, /Correct/);

        await click(indicator, '#crop-similar');
        const practiceText = await script(indicator, '$("crop-equation").value');
        const match = practiceText.match(/(\d+)x\s*\+\s*(\d+)\s*=\s*(\d+)/);
        const offset = parseInt(match[2]);
        const rhs = parseInt(match[3]);
        const answer = (rhs - offset) / 3;
        assert.notEqual(answer, 5);
        await click(indicator, '#crop-answer');
        await indicator.webContents.insertText(String(answer * 3));
        await click(indicator, '#crop-check');
        assert.match(await readText(indicator, '#crop-status'), /divid/i);
        await script(indicator, '$("crop-answer").select()');
        await indicator.webContents.insertText(String(answer));
        await click(indicator, '#crop-check');
        assert.match(await readText(indicator, '#crop-status'), /Correct/i);
        await click(indicator, '#crop-similar');
        await click(indicator, '#crop-start');
        assert.match(await readText(indicator, '#coach-display'), /Step 1/);
      }
      assert.equal(monitoringFrames.length, 0);
    }
    await click(indicator, '#clear-selection');
    assert.equal(await script(indicator, '$("crop-equation").value + $("crop-answer").value + $("crop-status").textContent'), '');
    assert.equal(monitoringFrames.length, 0, 'accepting the tip only drafts');
    await writeDraft(indicator, '');
    await simulateReversals(1300000);
    assert.equal(await shownControl(indicator, 'retry-offer'), false, 'two tips per monitoring window');
    await writeDraft(indicator, 'How can I start solving this synthetic problem?');
    await selectGuide(indicator, 'hint');
    await script(indicator, 'document.getElementById("insert-screen-guide").click()');
    assert.equal(await readDraft(indicator), 'How can I start solving this synthetic problem?');
    await click(indicator, '#insert-screen-guide');
    await until(() => script(indicator, 'document.activeElement.id === "screen-draft"'), 'hint inserted into draft');
    assert.match(await readDraft(indicator), /one small hint.*My question:\s*How can I start/s);
    assert.equal(await script(indicator, 'document.activeElement.id'), 'screen-draft');
    assert.equal(monitoringFrames.length, 0, 'a guide edits the draft and never sends');
    assert.equal(await script(indicator, 'document.getElementById("ask-screen").disabled'), true);
    await writeDraft(indicator, 'How can I start solving this synthetic problem?');
    await compactMonitor();
    assert.equal(await shownControl(indicator, 'strip-circle'), true);
    await script(indicator, 'document.getElementById("strip-circle").click()');
    assert.equal(await script(indicator, 'compact && !frozen.width'), true);
    await captureForReview(indicator, 'study-circle-strip.png');
    await click(indicator, '#strip-circle');
    await until(() => script(indicator, 'selectionMode === "editing" && !compact && frozen.width > 0'), 'compact circle');
    assert.equal(await script(indicator, 'document.activeElement === preview && !cloudAllowed'), true);
    assert.equal(monitoringFrames.length, 0);
    assert.equal(await readDraft(indicator), 'How can I start solving this synthetic problem?');
    await compactMonitor();
    assert.equal(await shownControl(indicator, 'strip-circle'), false);
    await click(indicator, '#compact');
    await until(() => script(indicator, '!compact && selectionMode === "editing"'), 'unchanged selection');
    await click(indicator, '#clear-selection');
    await until(() => script(indicator, 'selectionMode === "live"'), 'selectionMode live');
    await enableSharing(indicator);
    await script(indicator, `window.realTimer = window.setTimeout;
      window.setTimeout = (callback, delay, ...args) => {
        if (delay === 120000) { window.expireSelection = callback; return; }
        return window.realTimer(callback, delay, ...args);
      }; true;`);
    await click(indicator, '#select-problem');
    await script(indicator, 'window.setTimeout = window.realTimer; preview.focus()');
    indicator.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
    indicator.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Right' });
    await until(() => script(indicator, 'bounds.left === 17'), 'keyboard crop movement');
    await click(indicator, '#confirm-selection');
    await script(indicator, 'window.expireSelection()');
    assert.equal(await script(indicator, 'preview.width === 0 && frozen.width === 0 && $("ask-screen").disabled'), true);
    await click(indicator, '#select-problem');
    assert.equal(await script(indicator, '$("ask-screen").disabled'), true);
    const draw = async steps => {
      const box = await until(() => script(indicator, `(async () => {
        const area = document.querySelector('#selection-preview');
        area.scrollIntoView({ block: 'center' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const rect = area.getBoundingClientRect();
        return document.elementFromPoint(rect.x + .75 * rect.width, rect.y + .5 * rect.height) === area
          ? rect.toJSON() : null;
      })()`), 'circle selection hit target');
      for (let i = 0; i <= steps; i++) {
        const angle = i * Math.PI / 10;
        const point = { x: Math.round(box.x + box.width * (.28 + .25 * Math.cos(angle))),
          y: Math.round(box.y + box.height * (.35 + .1 * Math.sin(angle))) };
        indicator.webContents.sendInputEvent({ type: 'mouseMove', modifiers: i ? ['leftButtonDown'] : [], ...point });
        if (!i || i === steps) indicator.webContents.sendInputEvent({
          type: i ? 'mouseUp' : 'mouseDown', button: 'left', clickCount: 1, ...point });
        await pause(24);
      }
    };
    await draw(10);
    assert.equal(await script(indicator, '$("confirm-selection").disabled'), true);
    await script(indicator, `window.strokePositions = [];
      preview.addEventListener('pointermove', () => {
        if (stroke) strokePositions.push(preview.getBoundingClientRect().top);
      });`);
    await draw(20);
    const positions = await script(indicator, 'strokePositions');
    assert.ok(positions.length > 2 && new Set(positions).size === 1, 'canvas stays still during a retry');
    await dragSelection(indicator, '#selection-preview', 'bounds');
    await dragSelection(indicator, '#selection-preview', 'bounds', true);
    await captureForReview(indicator, 'study-monitor-circle.png');
    const fullSize = await script(indicator, '[frozen.width, frozen.height]');
    await click(indicator, '#confirm-selection');
    const selectedSize = await script(indicator, '[preview.width, preview.height]');
    const expectedImage = await script(indicator, 'preview.toDataURL("image/jpeg", .82).split(",")[1]');
    assert.ok(selectedSize[0] < fullSize[0] * .55 && selectedSize[1] < fullSize[1] * .5);
    assert.equal(await script(indicator, 'frozen.width'), 0);
    assert.equal(await readDraft(indicator), 'How can I start solving this synthetic problem?');
    await script(indicator, 'document.getElementById("screen-question").requestSubmit()');
    await script(indicator, 'document.getElementById("ask-screen").click()');
    assert.equal(monitoringFrames.length, 0, 'opting in and scripted send controls send nothing');
    monitoringFrameAvailable = false;
    await click(indicator, '#ask-screen');
    await until(async () => /unavailable on this server/.test(await readText(indicator, '#cloud-message')),
      'policy is rechecked before each send');
    assert.equal(monitoringFrames.length, 0, 'loss of capability after opt-in never receives frame bytes');
    monitoringFrameAvailable = true;
    const withTopic = process.argv.includes('--study-topic');
    if (withTopic) {
      active = { id: 402, state: 'running', title: 'Slope\npractice', course: 'Algebra', private: 'excluded' };
      await script(indicator, '$("add-topic").click()');
      assert.equal(await shownControl(indicator, 'study-topic'), false);
      const attach = async () => {
        await click(indicator, '#add-topic');
        await until(() => shownControl(indicator, 'study-topic'), 'topic loaded');
        assert.equal(await readText(indicator, '#study-topic'), 'Study topic · Algebra · Slope practice');
      };
      await attach();
      active.id++;
      await click(indicator, '#ask-screen');
      await until(async () => (await readText(indicator, '#cloud-message')).includes('Cannot verify'), 'reject stale topic');
      assert.equal(monitoringFrames.length, 0);
      await click(indicator, '#add-topic');
      await attach();
      await captureForReview(indicator, 'study-screen-topic.png');
    }
    await click(indicator, '#ask-screen');
    await until(() => shownControl(indicator, 'screen-reply'), 'screen tutor response');
    assert.equal(monitoringFrames.length, 1);
    assert.deepEqual(Object.keys(monitoringFrames[0]).sort(), ['image_b64', 'image_mime', 'question', 'share_frame']);
    assert.equal(monitoringFrames[0].share_frame, true);
    assert.equal(monitoringFrames[0].question, 'How can I start solving this synthetic problem?' +
      (withTopic ? '\n\nStudy topic · Algebra · Slope practice' : ''));
    assert.equal(await shownControl(indicator, 'study-topic'), false);
    if (withTopic) active = null;
    assert.equal(monitoringFrames[0].image_mime, 'image/jpeg');
    const frameSize = nativeImage.createFromBuffer(Buffer.from(monitoringFrames[0].image_b64, 'base64')).getSize();
    assert.deepEqual([frameSize.width, frameSize.height], selectedSize);
    assert.ok(monitoringFrames[0].image_b64 === expectedImage, 'only reviewed pixels submitted');
    await checkLocalReader(indicator, await readText(indicator, '#screen-reply'));
    await captureForReview(indicator, 'study-screen-follow-up.png');
    await script(indicator, '$("quick-practice").click()');
    assert.equal(await readDraft(indicator), '');
    await click(indicator, '#quick-practice');
    assert.match(await readDraft(indicator), /wait for my attempt/);
    assert.match(await readContext(indicator), /What operation/);
    assert.equal(monitoringFrames.length, 1);
    assert.equal(await readText(indicator, '#ask-screen'), 'Send question and selected area');
    await click(indicator, '#remove-screen-context');
    await writeDraft(indicator, '');
    await click(indicator, '#screen-attempt');
    await indicator.webContents.insertText('I divided the change in y by the change in x.');
    await writeDraft(indicator, 'Keep my question');
    assert.equal(await script(indicator, '$("review-attempt").disabled'), true);
    assert.equal(await script(indicator, '$("ask-screen").disabled'), true);
    await writeDraft(indicator, '');
    await script(indicator, '$("review-attempt").click()');
    assert.equal(await readDraft(indicator), '');
    await script(indicator, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(indicator, 'study-screen-reasoning.png');
    await click(indicator, '#review-attempt');
    assert.match(await readDraft(indicator), /I divided the change/);
    assert.match(await readContext(indicator), /How can I start/);
    assert.match(await readContext(indicator), /What operation/);
    assert.equal(monitoringFrames.length, 1);
    await click(indicator, '#ask-screen');
    await until(() => monitoringFrames.length === 2 && shownControl(indicator, 'screen-reply'), 'reasoning check');
    assert.match(monitoringFrames[1].question, /I divided the change/);
    assert.doesNotMatch(monitoringFrames[1].question, /Study topic/);
    assert.ok(monitoringFrames[1].image_b64 === expectedImage);
    await compactMonitor();
    assert.equal(await readText(indicator, '#compact'), 'Reply');
    await click(indicator, '#compact');
    await until(() => script(indicator, '!document.body.classList.contains("strip")'), 'open reply');
    await click(indicator, '#clear-selection');
    assert.equal(await script(indicator, 'preview.width'), 0);
    assert.ok(frameSize.width > 0 && frameSize.height > 0 && Math.max(frameSize.width, frameSize.height) <= 960);
    await selectGuide(indicator, 'simpler');
    await click(indicator, '#insert-screen-guide');
    const followUp = await readDraft(indicator);
    const context = await readContext(indicator);
    assert.match(followUp, /simpler words/);
    assert.match(context, /My previous question:\s*How can I start/);
    assert.match(context, /Excerpt from the previous explanation:\s*What operation would you try on both sides\?/);
    await click(indicator, '#remove-screen-context');
    assert.equal(await readDraft(indicator), followUp);
    assert.equal(await readContext(indicator), '');
    assert.equal(await script(indicator, 'document.activeElement.id'), 'screen-draft');
    await click(indicator, '#insert-screen-guide');
    assert.equal(monitoringFrames.length, 2);
    await writeDraft(indicator, 'x'.repeat(4000));
    assert.equal(await script(indicator, 'document.getElementById("ask-screen").disabled'), true);
    assert.equal(await shownControl(indicator, 'screen-length-error'), true);
    const editedFollowUp = followUp + '\n\nUse the same notation.';
    await writeDraft(indicator, editedFollowUp);
    await script(indicator, 'document.getElementById("ask-screen").focus()');
    indicator.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    indicator.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
    await until(() => monitoringFrames.length === 3 && shownControl(indicator, 'screen-reply'), 'editable follow-up response');
    assert.equal(monitoringFrames[2].question, editedFollowUp + '\n\n' + context);
    const liveSize = nativeImage.createFromBuffer(Buffer.from(monitoringFrames[2].image_b64, 'base64')).getSize();
    assert.deepEqual([liveSize.width, liveSize.height], fullSize);
    assert.deepEqual(Object.keys(monitoringFrames[2]).sort(), ['image_b64', 'image_mime', 'question', 'share_frame']);
    for (const count of [4, 5]) {
      await click(indicator, '#quick-simpler');
      await click(indicator, '#ask-screen');
      await until(() => monitoringFrames.length === count && shownControl(indicator, 'screen-reply'), 'simplify follow-up');
      assert.equal(await shownControl(indicator, 'offer-style'), count === 5);
    }
    await captureForReview(indicator, 'study-tutor-style.png');
    await script(indicator, '$("accept-style").click()');
    assert.equal(await shownControl(indicator, 'active-style'), false);
    await click(indicator, '#accept-style');
    assert.equal(await shownControl(indicator, 'active-style'), true);
    assert.equal(monitoringFrames.length, 5);
    await writeDraft(indicator, 'x'.repeat(3999));
    assert.equal(await script(indicator, '$("ask-screen").disabled'), true);
    const heldReply = {};
    heldMonitoringReply = heldReply;
    await writeDraft(indicator, 'Help me reason through my next step.');
    await selectGuide(indicator, 'rephrase');
    await click(indicator, '#insert-screen-guide');
    assert.match(await readContext(indicator), /previous explanation/);
    await writeDraft(indicator, 'Help me reason through my next step using the same notation.');
    await click(indicator, '#ask-screen');
    await until(() => heldReply.release, 'synthetic Groq response pending');
    assert.equal(monitoringFrames[5].question, 'Help me reason through my next step using the same notation.\n\n' +
      await readContext(indicator) + '\n\nUse plain words and short steps.');
    assert.match(await readText(indicator, '#cloud-status'), /Request in progress/);
    await compactMonitor();
    assert.match(await readText(indicator, '#compact-status'), /Groq/);
    await click(indicator, '#compact');
    await until(() => script(indicator, '!document.body.classList.contains("strip")'), 'restore pending question');
    await click(indicator, '#cloud-consent');
    await until(() => heldReply.aborted, 'revocation cancels the in-flight frame request');
    assert.equal(await readDraft(indicator), 'Help me reason through my next step using the same notation.');
    assert.equal(await readContext(indicator), '');
    assert.equal(await shownControl(indicator, 'screen-reply'), false, 'a canceled response is discarded');
    assert.equal(await readText(indicator, '#cloud-status'), 'Cloud sharing is off.');
    assert.equal(monitoringFrames.length, 6);
    assert.equal(await shownControl(indicator, 'active-style'), false);
    await compactMonitor();
    fixture.focus();
    fixture.destroy();
    await until(async () => (await readText(indicator, '#status')) === 'Monitoring paused', 'source loss');
    assert.equal(await script(indicator, 'Boolean(stream)'), false);
    await until(() => indicator.getSize()[1] === originalSize[1], 'source loss restores full panel');
    const newFixture = await openFixture();
    await click(indicator, '#style-summary');
    await script(indicator, '$("saved-style").value = "hint"; $("saved-style").dispatchEvent(new Event("change")); $("save-style").click()');
    assert.deepEqual(styleRecords, {});
    await click(indicator, '#save-style');
    await until(() => styleRecords[studyOfferScope] === 'hint', 'saved');
    assert.deepEqual(styleRecords, { [studyOfferScope]: 'hint' });
    await captureForReview(indicator, 'study-tutor-preference.png');
    await click(indicator, '#style-summary');
    await click(indicator, '#refresh');
    await selectFixture(indicator);
    await click(indicator, '#start');
    await expectActive(indicator);
    await until(() => shownControl(indicator, 'screen-tutor'), 'eligible new source');
    assert.equal(await script(indicator, 'document.getElementById("cloud-consent").checked'), false);
    await selectGuide(indicator, 'simpler');
    await click(indicator, '#insert-screen-guide');
    assert.equal(await readContext(indicator), '');
    await writeDraft(indicator, 'Help me reason through my next step.');
    await enableSharing(indicator);
    assert.equal(await readText(indicator, '#style-instruction'), 'Prefer one small hint at a time unless I ask for more.');
    const logoutReply = {};
    heldMonitoringReply = logoutReply;
    await click(indicator, '#ask-screen');
    await until(() => logoutReply.release, 'frame request before account cookie removal');
    await session.defaultSession.cookies.remove(origin, 'session');
    await until(() => indicator.isDestroyed(), 'logout during capture closes the indicator');
    await until(() => logoutReply.aborted, 'logout cancels frame request in flight');

    await session.defaultSession.cookies.set(syntheticAuth);
    const secondIndicator = await openIndicator(newFixture);
    await selectFixture(secondIndicator);
    await click(secondIndicator, '#start');
    await expectActive(secondIndicator);
    await until(() => script(secondIndicator, '$("saved-style").value === "hint"'), 'reopened preference');
    await until(() => shownControl(secondIndicator, 'screen-tutor'), 'tutor');
    await enableSharing(secondIndicator);
    assert.equal(await readText(secondIndicator, '#style-instruction'), 'Prefer one small hint at a time unless I ask for more.');
    await click(secondIndicator, '#style-summary');
    await script(secondIndicator, '$("saved-style").value = "practice"; $("saved-style").dispatchEvent(new Event("change"))');
    await click(secondIndicator, '#save-style');
    await until(() => script(secondIndicator, 'savedStyle === "practice"'), 'practice default saved');
    await click(secondIndicator, '#retry-enabled');
    await simulateReversals(0, secondIndicator);
    assert.equal(await shownControl(secondIndicator, 'retry-hint'), true, 'practice suggestion visible');
    assert.match(await readText(secondIndicator, '#retry-hint'), /practice/);
    const beforeReview = monitoringFrames.length;
    await click(secondIndicator, '#retry-hint');
    assert.match(await readDraft(secondIndicator), /similar practice question/);
    assert.equal(await script(secondIndicator, '$("ask-screen").disabled'), true);
    assert.equal(monitoringFrames.length, beforeReview);
    await click(secondIndicator, '#forget-style');
    await until(async () => !await shownControl(secondIndicator, 'active-style'), 'forget active preference');
    assert.deepEqual(styleRecords, {});
    await click(secondIndicator, '#compact');
    await until(() => secondIndicator.getSize()[1] <= 78, 'compact stop test');
    await click(secondIndicator, '#stop');
    await until(() => secondIndicator.isDestroyed(), 'compact stop closes capture');
    assistant.dismiss();
    const thirdIndicator = await openIndicator(newFixture);
    await until(() => script(thirdIndicator, '!$("saved-style").disabled'), 'preference loaded');
    assert.equal(await script(thirdIndicator, '$("saved-style").value'), '');
    await selectFixture(thirdIndicator);
    await click(thirdIndicator, '#start');
    await expectActive(thirdIndicator);
    assistant.suspend();
    assert.equal(thirdIndicator.isDestroyed(), true, 'suspend destroys the capture renderer immediately');
    newFixture.destroy();
    assert.equal(received.length, 0, 'observation never sends frames or audio to tutor routes');
    console.log('PASS Windows monitoring consent, local frames, explicit Groq sharing, revocation and logout cancellation');
    tray.destroy();
    return;
  }
  if (process.argv.includes('--voice-command-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');
    await until(() => shownControl(panel, 'start-study'), 'ready');
    await click(panel, '#mic');
    await until(async () => (await readText(panel, '#mic-label')) === 'Stop recording', 'record');
    await pause(600);
    await click(panel, '#mic');
    await until(() => shownControl(panel, 'voice-preview'), 'clip');
    await click(panel, '#transcribe');
    await until(() => shownControl(panel, 'command-action'), 'ready');
    await script(panel, 'document.getElementById("command-action").click()');
    assert.equal(studyWrites.length, 0);
    assert.match(await readText(panel, '#command-action'), /Synthetic geometry review/);
    await setQuestion(panel, 'Start studying tomorrow');
    assert.equal(await shownControl(panel, 'command-action'), false);
    await setQuestion(panel, 'Start studying.');
    await captureForReview(panel, 'study-command.png');
    await click(panel, '#command-action');
    await until(async () => (await readText(panel, '#session-label')) === 'In progress', 'started');
    assert.equal(studyWrites[0].body.block_id, 'geometry-block');

    assert.equal(await script(panel, 'document.getElementById("question").value'), '');
    await setQuestion(panel, 'Resume studying');
    assert.equal(await shownControl(panel, 'command-action'), false);
    await setQuestion(panel, 'Pause studying');
    await until(() => shownControl(panel, 'command-action'), 'ready');
    await click(panel, '#command-action');
    await until(async () => (await readText(panel, '#session-label')) === 'Paused', 'paused');

    await setQuestion(panel, 'Resume studying');
    await until(() => shownControl(panel, 'command-action'), 'ready');
    await click(panel, '#command-action');
    await until(async () => (await readText(panel, '#session-label')) === 'In progress', 'started');

    await setQuestion(panel, 'Open my agenda');
    await until(() => shownControl(panel, 'command-action'), 'ready');
    await click(panel, '#command-action');
    await until(() => shownControl(panel, 'agenda-items'), 'ready');
    tray.destroy();
    return;
  }

  if (process.argv.includes('--voice-edit-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(w => w.isVisible()), 'panel');

    await until(() => shownControl(panel, 'start-study'), 'session ready');
    const draft = 'x'.repeat(3990);
    await setQuestion(panel, draft);
    const toggleMic = async () => {
      panel.focus();
      await until(() => script(panel, 'document.hasFocus() && !document.getElementById("mic").disabled'), 'mic ready');
      await script(panel, 'document.getElementById("mic").focus()');
      panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
      panel.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
    };
    await toggleMic();
    await until(async () => (await readText(panel, '#mic-label')) === 'Stop recording', 'record');
    await pause(600);
    await toggleMic();
    await until(() => shownControl(panel, 'voice-preview'), 'clip');

    await click(panel, '#transcribe');
    await until(() => shownControl(panel, 'voice-edit'), 'voice-edit shown');

    const textValue = await script(panel, 'document.getElementById("voice-text").value');
    assert.equal(textValue, 'Explain the synthetic parabola.');

    const addVoiceDisabled = await script(panel, 'document.getElementById("add-voice").disabled');
    const sendDisabled = await script(panel, 'document.getElementById("send").disabled');
    assert.equal(addVoiceDisabled, true);
    assert.equal(sendDisabled, true);

    assert.equal(await script(panel, 'document.getElementById("question").value'), draft);
    await setQuestion(panel, 'What is a vertex?');
    const addDisabled = await script(panel, 'document.getElementById("add-voice").disabled');
    assert.equal(addDisabled, false);

    await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(panel, 'study-voice-edit.png');
    await script(panel, 'document.getElementById("add-voice").click()');
    assert.equal(await shownControl(panel, 'voice-edit'), true);
    await script(panel, 'document.getElementById("voice-text").value = "Explain this graph.";' +
      'document.getElementById("voice-text").dispatchEvent(new Event("input"))');
    assert.match(await readText(panel, '#voice-count'), /^37 \/ 4,000/);

    await click(panel, '#add-voice');
    await until(async () => !await shownControl(panel, 'voice-preview'), 'voice added to draft');
    const combinedQuestion = await script(panel, 'document.getElementById("question").value');
    assert.equal(combinedQuestion, 'What is a vertex?\nExplain this graph.');
    assert.equal(await shownControl(panel, 'voice-preview'), false);
    assert.deepEqual(received.map(r => r.route), ['voice']);

    assistant.suspend();
    tray.destroy();
    console.log('PASS voice transcript preserves long drafts and merges after review');
    return;
  }

  if (process.argv.includes('--study-starters-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'study starters panel');
    await checkStudyStarters(panel);
    tray.destroy();
    return;
  }
  if (process.argv.includes('--browse-calendar-only')) {
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()),  'calendar panel');
    assert.match((await script(panel, 'window.studyAssistant.browseCalendar()')).error, /Refresh Agenda/);
    await click(panel, '#show-agenda');
    await until(() => shownControl(panel, 'agenda-browse'), 'partial');
    await captureForReview(panel, 'study-browse.png');
    await script(panel, '$("agenda-browse").click()');
    assert.deepEqual(opened, []);
    await setQuestion(panel, 'Keep my draft');
    await click(panel, '#agenda-browse');
    await until(() => script(panel, '$("calendar-warning").open'), 'warning');
    await click(panel, '#calendar-keep');
    await until(() => script(panel, '$("today-agenda").hidden'), 'hidden');
    assert.equal(await script(panel, '$("question").value'), 'Keep my draft');
    assert.deepEqual(opened, []);
    await setQuestion(panel, '');
    agendaState = 'empty';
    await click(panel, '#show-agenda');
    await until(() => shownControl(panel, 'agenda-browse'), 'empty schedule');
    await click(panel, '#agenda-browse');
    await until(() => opened.length === 1, 'editor');
    assert.deepEqual(opened, ['/scheduler?view=calendar#eventEditor']);
    tray.destroy();
    return;
  }

  if (process.argv.includes('--calendar-handoff-only')) {
    const localZone = calendarZone;
    calendarZone = localZone === 'UTC' ? 'America/Los_Angeles' : 'UTC';
    agendaItems[1].calendar_search_window = null;
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'calendar panel');
    await click(panel, '#show-agenda');
    await until(() => shownControl(panel, 'agenda-items'), 'Today with an ambiguous busy time');
    const searchButton = 'button[aria-label^="Find a calendar event"]';
    assert.equal(await script(panel, `document.querySelector('${searchButton}') === null`), true);
    await click(panel, '#show-agenda');
    const proof = 'a'.repeat(64);
    agendaItems[1].calendar_search_window = { start: '2026-12-06T10:00:00+00:00',
      end: '2026-12-06T10:30:00+00:00', proof };
    await click(panel, '#show-agenda');
    await until(() => shownControl(panel, 'agenda-items'), 'Today in another time zone');
    const agenda = await script(panel, 'window.studyAssistant.agenda()');
    const interval = agenda.items[1].calendarInterval;
    assert.equal(typeof interval, 'string');
    assert.equal(agenda.items[1].title, 'Busy');
    assert.equal(Object.hasOwn(agenda.items[1], 'start_minute'), false);
    assert.equal(Object.hasOwn(agenda.items[1], 'calendar_search_window'), false);
    const forged = await script(panel, 'window.studyAssistant.findCalendarEvent("/settings")');
    assert.match(forged.error, /Refresh Agenda/);
    await click(panel, '#show-agenda');
    const stale = await script(panel, `window.studyAssistant.findCalendarEvent('${interval}')`);
    assert.match(stale.error, /Refresh Agenda/);
    assert.deepEqual(opened, []);
    await click(panel, '#show-agenda');
    await until(() => shownControl(panel, 'agenda-items'), 'reopened Today');
    await setQuestion(panel, 'Keep my draft');
    await click(panel, searchButton);
    await until(() => script(panel, '$("calendar-warning").open'), 'warning');
    assert.equal(await script(panel, 'document.activeElement.id'), 'calendar-keep');
    await script(panel, '$("calendar-discard").click()');
    assert.equal(await script(panel, '$("calendar-warning").open'), true);
    await script(panel, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await captureForReview(panel, 'study-calendar-warning.png');
    panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    panel.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until(() => script(panel, '!$("calendar-warning").open'), 'dialog closed');
    await click(panel, searchButton);
    await click(panel, '#calendar-keep');
    await until(() => script(panel, '$("today-agenda").hidden'), 'agenda hidden');
    assert.equal(await script(panel, '$("question").value'), 'Keep my draft');
    await click(panel, '#open-planner');
    await until(() => script(panel, '$("calendar-warning").open'), 'planner warning');
    assert.match(await readText(panel, '#calendar-discard'), /Planner/);
    await click(panel, '#calendar-keep');
    await until(() => script(panel, 'document.activeElement.id === "question"'), 'draft focus');
    assert.equal(await script(panel, '$("question").value'), 'Keep my draft');
    assert.deepEqual(opened, []);
    await click(panel, '#show-agenda');
    await until(() => shownControl(panel, 'agenda-items'), 'agenda restored');
    await click(panel, searchButton);
    await click(panel, '#calendar-discard');
    await until(() => opened.length === 1, 'open event chooser');
    const target = new URL(opened[0], origin);
    assert.equal(target.pathname, '/scheduler');
    assert.equal(target.search, '?view=calendar');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(target.hash.slice(1))), {
      busy_date: '2026-12-06', busy_start: '600', busy_end: '630', busy_zone: calendarZone, busy_proof: proof,
    });
    assert.deepEqual(moveRequests, []);
    assert.deepEqual(studyWrites, []);
    console.log('PASS reviewed cross-zone calendar handoff, ambiguous time, stale token and forged path');
    tray.destroy();
    return;
  }
  if (process.argv.includes('--study-move-only')) {
    active = null;
    agendaState = 'complete';
    assistant.toggle();
    const panel = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'move panel');
    await click(panel, '#show-agenda');
    await until(() => shownControl(panel, 'agenda-items'), 'Today before move');
    await checkOverlayMove(panel);
    tray.destroy();
    return;
  }
  assert.equal(BrowserWindow.getAllWindows().length, 0, 'tray-only creates no renderer');
  await pause(750);
  console.log('MEMORY tray only: ' + workingSet());

  const shown = [];
  const worker = makeReminderWorker({ BrowserWindow, origin: () => origin,
    userAgent: () => 'IntelliPlanSyntheticDesktopTest', preloadPath: path.resolve(appSource, 'reminder-preload.js') });
  ipcMain.handle('app:reminder-worker-ready', event => worker.markReady(event.sender));
  ipcMain.handle('notify', (_event, payload) => { shown.push(payload); return true; });
  worker.start();
  await until(() => worker.isReady(), 'initial background reminder worker handshake');
  await pause(750);
  console.log('MEMORY tray and reminder worker: ' + workingSet());
  worker.destroy();
  await until(() => BrowserWindow.getAllWindows().length === 0, 'background worker closed');

  assistant.setBar(true);
  const bar = await until(() => BrowserWindow.getAllWindows().find(window => window.isVisible()), 'top bar');
  assert.ok(bar.getBounds().height <= 45, JSON.stringify(bar.getBounds()));
  assert.equal((await script(bar, 'window.studyAssistant.plan()')).error,
    'The study assistant is unavailable.', 'compact bar cannot access study APIs');
  assert.equal((await script(bar, 'window.studyAssistant.agenda()')).error,
    'The study assistant is unavailable.', 'compact bar cannot access agenda');
  assert.deepEqual(agendaReads, []);
  await pause(500);
  console.log('MEMORY tray and compact bar: ' + workingSet());
  await captureForReview(bar, 'study-bar.png');
  if (process.argv.includes('--bar-motion-only')) {
    const reduced = await script(bar, 'matchMedia("(prefers-reduced-motion: reduce)").matches');
    const animation = 'getComputedStyle(document.body).animationName';
    assert.equal(await script(bar, animation), reduced ? 'none' : 'unfold');
    bar.focus();
    for (const [id, hint] of [['quick-review', 'Review'], ['quick-screen', 'Screen'], ['quick-voice', 'Voice']]) {
      const point = await script(bar, `(() => {
        const r = document.getElementById('${id}').getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()`);
      bar.webContents.sendInputEvent({ type: 'mouseMove', ...point });
      await until(() => script(bar, `getComputedStyle(document.querySelector('.clock-copy'), '::after').content === '"${hint}"'`), hint);
      await pause(260);
      await captureForReview(bar, id + '.png');
    }
    await click(bar, '#expand');
    await until(() => bar.isVisible() && bar.getBounds().height > 140, 'expanded bar window');
    assert.equal(await script(bar, animation), reduced ? 'none' : 'reveal-coach');
    await pause(400);
    await captureForReview(bar, 'expanded-coach.png');
    console.log('PASS bar hints and expansion, reduced motion = ' + reduced);
    return;
  }
  nativeTheme.themeSource = 'light';
  await pause(200);
  await captureForReview(bar, 'study-bar-light.png');
  nativeTheme.themeSource = 'system';
  await click(bar, '#open-app');
  await until(() => opened.includes('app'), 'full app shortcut');
  await click(bar, '#expand');
  await until(() => bar.isVisible() && bar.getBounds().height > 140, 'expanded bar window');
  await until(async () => (await readText(bar, '#session-title')) === 'Synthetic geometry review', 'expanded plan');
  await until(() => script(bar, 'document.querySelector(".conversation-starters").getBoundingClientRect().bottom <= ' +
    'document.querySelector("#question").getBoundingClientRect().top'), 'compact layout above composer');
  await pause(500);
  console.log('MEMORY tray and expanded assistant: ' + workingSet());
  assert.equal(await script(bar, 'document.querySelector("#send").getBoundingClientRect().bottom <= ' +
    'document.querySelector("footer").getBoundingClientRect().top'), true, 'send visible without scrolling');
  await captureForReview(bar, 'study-assistant.png');
  nativeTheme.themeSource = 'light';
  await pause(200);
  await captureForReview(bar, 'study-assistant-light.png');
  nativeTheme.themeSource = 'system';
  await click(bar, '#close');
  await until(() => bar.isVisible() && bar.getBounds().height <= 45, 'return to the bar');
  assert.equal(await script(bar, 'document.body.scrollWidth <= document.body.clientWidth'), true);
  await script(bar, 'document.querySelector("#quick-voice").click(); document.querySelector("#quick-screen").click()');
  await pause(100);
  assert.ok(bar.getBounds().height <= 45, 'ignore synthetic quick actions');
  for (const tool of ['voice', 'screen']) {
    await click(bar, '#quick-' + tool);
    await until(() => bar.isVisible() && bar.getBounds().height > 140, 'open ' + tool);
    if (tool === 'voice') {
      await until(() => script(bar, 'document.activeElement.id === "mic"'), 'voice ready');
      assert.equal(await shownControl(bar, 'capture-status'), false);
    } else {
      await until(() => shownControl(bar, 'source-picker'), 'screen picker ready');
      assert.equal(await script(bar, 'document.querySelector("#screen-source").value'), '');
      assert.equal(await script(bar, 'document.querySelector("#capture").disabled'), true);
      assert.equal(await shownControl(bar, 'snapshot-preview'), false);
    }
    await click(bar, '#close');
    await until(() => bar.isVisible() && bar.getBounds().height <= 45, 'return after ' + tool);
  }
  console.log('PASS voice and screen shortcuts require deliberate capture');
  if (process.argv.includes('--quick-tools-only')) {
    assistant.setBar(false);
    tray.destroy();
    return;
  }
  await click(bar, '#hide');
  await until(() => bar.isDestroyed(), 'hide bar releasing renderer');
  console.log('PASS top bar toggle, one native window, full app shortcut, compact IPC isolation, and Hide');
  const fixture = new BrowserWindow({
    width: 480, height: 280, x: 64, y: 64, show: true,
    webPreferences: { sandbox: true, contextIsolation: true,
      preload: path.resolve(appSource, 'study-assistant-preload.js') },
  });
  await fixture.loadURL(origin + '/synthetic-source');
  assert.equal((await script(fixture, 'window.studyAssistant.plan()')).error,
    'The study assistant is unavailable.', 'IPC rejects another window with the same bridge');
  assert.equal((await script(fixture, 'window.studyAssistant.agenda()')).error,
    'The study assistant is unavailable.', 'IPC rejects agenda from another window');

  assistant.toggle();
  const panel = await until(() => BrowserWindow.getAllWindows()
    .find(window => window !== fixture && window.isVisible()), 'visible panel');
  await until(async () => (await readText(panel, '#session-title')) === 'Synthetic geometry review', 'next session');
  assert.equal(await shownControl(panel, 'start-study'), true);
  assert.equal(await script(panel, 'document.querySelector("#open-active").classList.contains("quiet")'), true);
  const normalBounds = panel.getBounds();
  const readViewport = () => script(panel, '({ width: innerWidth, height: innerHeight })');
  const normalViewport = await readViewport();
  assert.deepEqual(agendaReads, [], 'opening the panel does not fetch the agenda');
  await script(panel, 'document.getElementById("show-agenda").click()');
  assert.deepEqual(agendaReads, [], 'a synthetic click cannot open Today');
  await script(panel, 'document.getElementById("question").value = "Synthetic unsent draft"');
  await click(panel, '#show-agenda');
  await until(() => shownControl(panel, 'agenda-items'), 'Today agenda populated');
  assert.equal(await shownControl(panel, 'tutor-panel'), false);
  assert.deepEqual(agendaReads, ['GET']);
  assert.match(await readText(panel, '#agenda-date'), /Dec 6/);
  assert.equal(await script(panel, 'document.activeElement.id'), 'agenda-date');
  const scheduled = await readText(panel, '#agenda-items');
  assert.match(scheduled, /Synthetic moved <b>geometry<\/b>11:30 AM/);
  assert.match(scheduled, /Synthetic completed review.*Completed/);
  assert.match(scheduled, /Busy10:00 AM/);
  assert.doesNotMatch(scheduled, /unused|seventh/);
  assert.equal(await script(panel, 'document.querySelector("#agenda-items b") === null'), true);
  assert.equal(await shownControl(panel, 'agenda-planner'), true);
  assert.match(await readText(panel, '#agenda-status'), /could not refresh/);
  const agenda = await script(panel, 'window.studyAssistant.agenda()');
  assert.deepEqual(agenda.items[0], { title: 'Synthetic chemistry', when: '9:00 AM – 10:00 AM', done: false });
  assert.equal(agenda.items.length, 6);
  assert.doesNotMatch(JSON.stringify(agenda), /unused|synthetic-class-id/);
  assert.ok(agenda.more && agenda.incomplete);
  await captureForReview(panel, 'study-assistant-today.png');

  const readsBeforeRefresh = agendaReads.length;
  await script(panel, 'document.getElementById("agenda-refresh").click()');
  assert.equal(agendaReads.length, readsBeforeRefresh, 'a synthetic click cannot refresh Today');
  let releaseOldAgenda;
  holdNextAgenda = new Promise(resolve => { releaseOldAgenda = resolve; });
  agendaState = 'unavailable';
  await click(panel, '#agenda-refresh');
  await until(() => agendaReads.length === readsBeforeRefresh + 1, 'refresh reads the schedule again');
  assert.equal(await script(panel, 'document.activeElement.id'), 'agenda-date');
  assert.equal(await script(panel, 'document.getElementById("agenda-refresh").disabled'), true);
  assert.match(await readText(panel, '#agenda-status'), /Loading today/);
  assert.equal(await script(panel, 'document.getElementById("today-agenda").getAttribute("aria-busy")'), 'true');
  await click(panel, '#agenda-refresh', { allowDisabled: true });
  assert.equal(agendaReads.length, readsBeforeRefresh + 1, 'loading schedule cannot be refreshed twice');
  panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await until(() => shownControl(panel, 'tutor-panel'), 'Escape returns to Ask Plani');
  assert.equal(await script(panel, 'document.getElementById("today-agenda").getAttribute("aria-busy")'), 'false');
  assert.equal(await script(panel, 'document.activeElement.id'), 'show-agenda');
  assert.equal(await script(panel, 'document.getElementById("question").value'), 'Synthetic unsent draft');
  await script(panel, 'document.getElementById("question").value = ""');
  agendaState = 'complete';
  await click(panel, '#show-agenda');
  await until(() => shownControl(panel, 'agenda-items'), 'Today reopened before the earlier refresh finished');
  releaseOldAgenda();
  await pause(100);
  assert.equal(await readText(panel, '#agenda-status'), '', 'a late error does not replace the current schedule');
  assert.equal(await script(panel, 'document.getElementById("today-agenda").getAttribute("aria-busy")'), 'false');
  assert.equal(await shownControl(panel, 'agenda-retry'), false);
  assert.equal(await script(panel, 'document.getElementById("agenda-refresh").disabled'), false);
  assert.equal(await shownControl(panel, 'open-planner'), false, 'Today shows its own Planner link');
  agendaState = 'unavailable';
  await click(panel, '#agenda-refresh');
  await until(() => shownControl(panel, 'agenda-retry'), 'a failed refresh offers retry');
  assert.equal(await shownControl(panel, 'open-planner'), true, 'the Planner remains reachable after a failed refresh');
  agendaState = 'complete';
  await click(panel, '#agenda-retry');
  await until(() => shownControl(panel, 'agenda-items'), 'successful retry restores Today');
  panel.setBounds({ ...normalBounds, width: 330, height: 420 });
  await pause(150);
  assert.equal(await script(panel, 'document.body.scrollWidth <= document.body.clientWidth'), true);
  await click(panel, '#show-agenda');
  assert.equal(await readText(panel, '#agenda-items'), '', 'closing Today clears the rows');
  await until(() => panel.getBounds().height === normalBounds.height, 'return to compact height');
  panel.setBounds({ ...normalBounds, width: 330, height: 420 });
  assert.equal(await script(panel, 'document.querySelector("#refresh-session").getBoundingClientRect().bottom <= ' +
    'document.querySelector("#start-study").getBoundingClientRect().top'), true);
  await click(panel, '#question');
  const composerVisible = await script(panel, '(() => { const r = document.querySelector("#question").getBoundingClientRect();' +
    'return r.top >= 0 && r.bottom <= innerHeight; })()');
  assert.equal(composerVisible, true, 'the composer remains reachable on a small screen');
  assert.equal(await script(panel, 'document.querySelector("#send").getBoundingClientRect().bottom <= innerHeight'),
    true, 'Send fits in the small window alongside the question field');
  await captureForReview(panel, 'study-assistant-small.png');
  panel.setBounds(normalBounds);
  await until(async () => {
    const { width, height } = await readViewport();
    return Math.abs(width - normalViewport.width) <= 2 && Math.abs(height - normalViewport.height) <= 2;
  }, 'renderer restores normal viewport at native DPI');
  agendaState = 'unavailable';
  await click(panel, '#show-agenda');
  await until(() => shownControl(panel, 'agenda-retry'), 'Today agenda retry');
  assert.equal(await readText(panel, '#agenda-status'), 'Synthetic calendar unavailable.');
  assert.equal(await shownControl(panel, 'agenda-refresh'), false);
  agendaState = 'empty';
  await click(panel, '#agenda-retry');
  await until(async () => (await readText(panel, '#agenda-status')) === 'Nothing scheduled for today.', 'Today agenda empty');
  assert.equal(await script(panel, 'document.activeElement.id'), 'agenda-date');
  assert.equal(await shownControl(panel, 'agenda-refresh'), true);
  await click(panel, '#show-agenda');
  agendaState = 'signed-out';
  await click(panel, '#show-agenda');
  await until(() => shownControl(panel, 'agenda-sign-in'), 'Today agenda sign-in');
  assert.equal(await shownControl(panel, 'agenda-retry'), false);
  assert.equal(await shownControl(panel, 'agenda-refresh'), false);
  await click(panel, '#show-agenda');
  await until(async () => !(await shownControl(panel, 'today-agenda')), 'close Today');
  assert.equal(await shownControl(panel, 'tutor-panel'), true);
  assert.deepEqual(studyWrites, [], 'agenda interactions do not write study state');
  console.log('PASS on-demand Today agenda, field filtering, bounded rows, partial, empty, retry and signed-out states');
  planState = 'unavailable';
  await click(panel, '#refresh-session');
  await until(() => shownControl(panel, 'retry-session'), 'explicit plan retry');
  assert.equal(await shownControl(panel, 'start-study'), false);
  assert.equal(await shownControl(panel, 'open-active'), false);
  assert.equal(await readText(panel, '#session-info'), 'Synthetic plan temporarily unavailable.');
  for (const [state, title] of [['empty', 'No session scheduled'], ['done', 'Plan complete']]) {
    planState = state;
    await click(panel, state === 'empty' ? '#retry-session' : '#refresh-session');
    await until(async () => (await readText(panel, '#session-title')) === title, 'plan state ' + state);
    assert.equal(await shownControl(panel, 'open-study-planner'), true);
    assert.equal(await shownControl(panel, 'retry-session'), false);
  }
  planState = 'next';
  active = { title: 'Synthetic orbital mechanics', state: 'paused', planned_minutes: 15 };
  await click(panel, '#refresh-session');
  await until(async () => (await readText(panel, '#session-title')) === active.title, 'current session');
  assert.equal(await readText(panel, '#session-label'), 'Paused');
  assert.equal(await shownControl(panel, 'study-controls'), false);
  assert.equal(await script(panel, 'document.querySelector("#open-active").classList.contains("primary")'), true);
  const unauthorized = await script(panel, 'navigator.mediaDevices.getUserMedia({audio:true})' +
    '.then(stream => {stream.getTracks().forEach(track => track.stop()); return "opened"}).catch(error => error.name)');
  assert.equal(unauthorized, 'NotAllowedError', 'microphone is denied before the Record button');
  console.log('PASS lazy window, sandbox IPC sender guard, signed-in current/next');

  active = null;
  supportsAtomicStart = false;
  await click(panel, '#refresh-session');
  await until(async () => (await readText(panel, '#session-title')) === 'Synthetic geometry review', 'old server next session');
  assert.equal(await script(panel, 'document.querySelector("#start-study").hidden'), true);
  assert.ok((await script(panel, 'window.studyAssistant.startStudy()')).error);
  assert.equal(studyWrites.length, 0, 'old servers cannot receive an unsafe start');
  supportsAtomicStart = true;
  await click(panel, '#refresh-session');
  await until(() => script(panel, '!document.querySelector("#start-study").hidden'), 'supported start button');
  concurrentStart = true;
  await click(panel, '#start-study');
  await until(async () => (await readText(panel, '#session-title')) === active?.title, 'concurrent session');
  assert.equal(await script(panel, 'document.querySelector("#study-controls").hidden'), true);
  assert.equal(studyWrites[0].body.if_no_active, true);
  assert.equal(studyWrites[0].body.block_id, 'geometry-block');
  assert.equal(studyWrites[0].body.task_id, 'geometry-task');
  assert.equal(studyWrites[0].body.focus_enabled, false);

  active = null;
  await click(panel, '#refresh-session');
  await until(() => script(panel, '!document.querySelector("#start-study").hidden'), 'new start button');
  await click(panel, '#start-study');
  await until(async () => (await readText(panel, '#session-label')) === 'In progress', 'started timer');
  await until(async () => (await readText(panel, '#session-timer')) === '00:01', 'elapsed study time');
  await click(panel, '#pause-study');
  await until(async () => (await readText(panel, '#session-label')) === 'Paused', 'paused on server');
  const pauseWrite = studyWrites.at(-1);
  assert.equal(pauseWrite.body.pause_count, 1);
  assert.ok(pauseWrite.body.active_seconds >= 1);
  assert.equal(pauseWrite.body.paused_seconds, 0);
  await until(() => script(panel, 'document.querySelector(".conversation-starters").getBoundingClientRect().bottom <= ' +
    'document.querySelector("#question").getBoundingClientRect().top'), 'paused layout above composer');
  await captureForReview(panel, 'study-assistant-paused.png');
  await pause(1100);
  await click(panel, '#pause-study');
  await until(async () => (await readText(panel, '#session-label')) === 'In progress', 'resumed on server');
  assert.equal(studyWrites.at(-1).body.state, 'running');
  assert.ok(studyWrites.at(-1).body.paused_seconds >= 1);
  await click(panel, '#finish-study');
  await until(() => script(panel, '!document.querySelector("#finish-confirmation").hidden'), 'finish confirmation');
  assert.equal(studyWrites.at(-1).route, 'heartbeat');
  finishResponse = 'mismatched';
  await click(panel, '#complete-study');
  await until(async () => /could not confirm/i.test(await readText(panel, '#study-status')) &&
    !(await shownControl(panel, 'finish-confirmation')), 'unconfirmed finish recovered through refresh');
  assert.equal(await readText(panel, '#session-label'), 'In progress');
  assert.equal(await script(panel, 'document.querySelector("#study-status").dataset.error'), 'true');
  finishResponse = 'plan-unavailable';
  await click(panel, '#finish-study');
  await until(() => shownControl(panel, 'finish-confirmation'), 'finish confirmation after refresh');
  await click(panel, '#complete-study');
  await until(async () => studyWrites.at(-1).route === 'finish' &&
    (await readText(panel, '#session-label')) === 'Up next', 'finished session');
  assert.equal(studyWrites.at(-1).body.completed, true);
  assert.match(await readText(panel, '#study-status'), /plan could not be updated/i);
  assert.equal(await script(panel, 'document.querySelector("#study-status").dataset.error'), 'false');
  console.log('PASS capability-gated atomic start, conflict recovery, real elapsed time, pause/resume and confirmed finish');

  const firstQuestion = '<b>Explain synthetic geometry</b>';
  await setQuestion(panel, firstQuestion);
  await click(panel, '#send');
  await until(async () => (await readText(panel, '#conversation')).includes('Synthetic tutor response.'), 'text reply');
  assert.equal(received[0].route, 'tutor');
  assert.equal(received[0].body.messages[0].content, firstQuestion);
  assert.equal(await script(panel, 'document.querySelector("#conversation b") === null'), true);
  await captureForReview(panel, 'study-assistant-conversation.png');
  await checkLocalReader(panel, await readText(panel, '.turn[data-role="assistant"] p'));
  console.log('PASS cookie-authenticated text POST and real CSRF guard');

  await script(panel, `(() => {
    const devices = navigator.mediaDevices;
    const getAudio = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async constraints => {
      if (window.syntheticDenyMic) throw new DOMException('Synthetic denied microphone', 'NotAllowedError');
      const stream = await getAudio(constraints);
      window.syntheticMicStream = stream;
      if (window.syntheticGateMic) await new Promise(resolve => { window.syntheticReleaseMic = resolve; });
      return stream;
    };
    window.syntheticGateMic = true;
  })()`);
  await click(panel, '#mic');
  await until(() => script(panel, 'typeof window.syntheticReleaseMic === "function"'), 'pending microphone response');
  assert.equal(await readText(panel, '#capture-message'), 'Opening microphone…');
  fixture.focus();
  await until(async () => (await readText(panel, '#status')).includes('lost focus'), 'blur canceling pending microphone');
  assert.match(await readText(panel, '#status'), /allow access and choose Record again/);
  await script(panel, 'window.syntheticGateMic = false; window.syntheticReleaseMic();');
  await until(() => script(panel,
    'window.syntheticMicStream.getTracks().every(track => track.readyState === "ended")'), 'late stream cleanup');
  assert.equal(await shownControl(panel, 'voice-preview'), false);
  assert.equal(await shownControl(panel, 'capture-status'), false);
  assert.equal(received.length, 1, 'focus loss during microphone startup uploads no media');
  await until(() => script(panel, '!document.getElementById("mic").disabled'), 'microphone can be retried');

  await script(panel, 'window.syntheticDenyMic = true;');
  await click(panel, '#mic');
  await until(async () => (await readText(panel, '#status')).includes('system settings'), 'permission denial recovery');
  assert.equal(await shownControl(panel, 'capture-status'), false);
  assert.equal(received.length, 1);
  await script(panel, 'window.syntheticDenyMic = false;');
  await until(() => script(panel, '!document.getElementById("mic").disabled'), 'retry after permission denial');

  await click(panel, '#mic');
  await until(async () => (await readText(panel, '#capture-message')) === 'Microphone recording', 'microphone recording');
  assert.equal(await readText(panel, '#escape-action'), 'Cancel recording');
  assert.match(await readText(panel, '#capture-countdown'), /^30s left$/);
  const recordingProbe = { pending: Promise.resolve() };
  holdNextCurrent = recordingProbe;
  panel.webContents.send('study-assistant:session-changed', 'poll');
  await pause(200);
  assert.equal(recordingProbe.requested, undefined, 'background session check skips voice capture');
  holdNextCurrent = null;
  assert.equal(await readText(panel, '#capture-message'), 'Microphone recording');
  await captureForReview(panel, 'study-assistant-recording.png');
  await click(panel, '#cancel-recording');
  await until(() => script(panel, 'document.getElementById("capture-status").hidden && ' +
    'window.syntheticMicStream.getTracks().every(track => track.readyState === "ended")'), 'explicit cancel and cleanup');
  assert.equal(await shownControl(panel, 'voice-preview'), false);

  await click(panel, '#mic');
  await until(() => shownControl(panel, 'capture-countdown'), 'microphone recording for active blur');
  fixture.focus();
  await until(() => script(panel, 'document.getElementById("capture-status").hidden && ' +
    'window.syntheticMicStream.getTracks().every(track => track.readyState === "ended")'), 'active microphone stopped on blur');
  assert.equal(await shownControl(panel, 'voice-preview'), false);
  assert.equal(received.length, 1, 'canceling a recording uploads no media');

  await click(panel, '#mic');
  await until(() => shownControl(panel, 'capture-countdown'), 'microphone recording for keyboard cancel');
  panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await until(() => script(panel, 'document.getElementById("capture-status").hidden && ' +
    'window.syntheticMicStream.getTracks().every(track => track.readyState === "ended")'), 'Escape cancels capture');
  assert.equal(panel.isDestroyed(), false);

  await click(panel, '#mic');
  await until(() => shownControl(panel, 'capture-countdown'), 'microphone recording for time limit');
  await until(async () => Number.parseInt(await readText(panel, '#capture-countdown'), 10) < 30, 'countdown tick');
  await pause(30_000);
  await until(() => shownControl(panel, 'voice-preview'), 'time limit stops with local clip');
  assert.equal(await shownControl(panel, 'capture-status'), false);
  assert.equal(await script(panel,
    'window.syntheticMicStream.getTracks().every(track => track.readyState === "ended")'), true);
  assert.equal(received.length, 1, 'time limit uploads no media');
  await click(panel, '#discard-voice');
  await until(() => script(panel, '!document.getElementById("mic").disabled'), 'discarding timed clip allows retry');

  await click(panel, '#mic');
  await until(async () => (await readText(panel, '#mic-label')) === 'Stop recording', 'microphone recording for transcription');
  await pause(600);
  await click(panel, '#mic');
  await until(() => script(panel, '!document.querySelector("#voice-preview").hidden'), 'voice clip review');
  assert.equal(received.length, 1, 'recording stays on device until transcription');
  await click(panel, '#transcribe');
  await until(() => script(panel, 'document.querySelector("#question").value.includes("synthetic parabola")'), 'transcribed draft');
  assert.equal(received[1].route, 'voice');
  assert.match(received[1].contentType, /^multipart\/form-data; boundary=/);
  assert.ok(received[1].length > 200);
  console.log('PASS microphone countdown, focus and Escape cancellation, track cleanup, 30-second cap, and explicit transcription');

  await click(panel, '#screen');
  const fixtureSource = await until(() => script(panel,
    'Array.from(document.querySelector("#screen-source").options).find(o => o.textContent === ' +
    JSON.stringify(syntheticSource) + ')?.value'), 'synthetic window source');
  assert.match(fixtureSource, /^window:/);
  await script(panel, 'document.querySelector("#screen-source").value = ' + JSON.stringify(fixtureSource) +
    '; document.querySelector("#screen-source").dispatchEvent(new Event("change"));');
  await script(panel, `(() => {
    const devices = navigator.mediaDevices;
    const getScreen = devices.getDisplayMedia.bind(devices);
    devices.getDisplayMedia = async constraints => {
      const stream = await getScreen(constraints);
      window.syntheticScreenStream = stream;
      await new Promise(resolve => { window.syntheticReleaseScreen = resolve; });
      return stream;
    };
  })()`);
  await click(panel, '#capture');
  await until(() => script(panel, 'typeof window.syntheticReleaseScreen === "function"'), 'pending screenshot frame');
  assert.equal(await readText(panel, '#capture-message'), 'Capturing one screenshot…');
  assert.equal(received.length, 2, 'capturing a screenshot uploads no media');
  await script(panel, 'window.syntheticReleaseScreen();');
  await until(() => script(panel, 'document.querySelector("#snapshot").naturalWidth > 0'), 'local screenshot');
  assert.equal(await shownControl(panel, 'capture-status'), false);
  assert.equal(await script(panel,
    'window.syntheticScreenStream.getTracks().every(track => track.readyState === "ended")'), true);
  const fullImage = await script(panel, 'document.querySelector("#snapshot").src');
  await click(panel, '#begin-crop');
  await until(() => shownControl(panel, 'crop-area'), 'keyboard crop selection');
  assert.equal(await script(panel, 'document.activeElement.id'), 'crop-area');
  assert.equal(await script(panel, 'document.querySelector("#send").disabled'), true);
  panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
  panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Up', modifiers: ['shift'] });
  await until(() => script(panel, '!document.querySelector("#apply-crop").disabled'), 'keyboard crop ready');
  await click(panel, '#apply-crop');
  await until(() => script(panel, 'document.querySelector("#snapshot").src !== ' + JSON.stringify(fullImage) +
    ' && !document.querySelector("#restore-snapshot").disabled'), 'locally cropped keyboard screenshot');
  await click(panel, '#restore-snapshot');
  await until(() => script(panel, 'document.querySelector("#snapshot").src === ' + JSON.stringify(fullImage) +
    ' && !document.querySelector("#begin-crop").disabled'), 'full screenshot restored without uploading');
  await click(panel, '#begin-crop');
  await until(() => shownControl(panel, 'crop-area'), 'pointer crop selection');
  const selection = await script(panel, '(() => { const area = document.querySelector("#crop-area");' +
    'area.scrollIntoView({ block: "nearest" }); const r = area.getBoundingClientRect();' +
    'return [0.25, 0.75].map(f => ({ x: Math.round(r.x + r.width * f), y: Math.round(r.y + r.height * f) })); })()');
  const [start, end] = selection;
  panel.webContents.sendInputEvent({ type: 'mouseMove', ...start });
  panel.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...start });
  panel.webContents.sendInputEvent({ type: 'mouseMove', ...end });
  panel.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...end });
  await until(() => script(panel, '!document.querySelector("#apply-crop").disabled'), 'pointer crop ready');
  assert.match(await readText(panel, '#snapshot-dimensions'), /^Selected area: \d+ × \d+ px$/);
  if (screenshots) await pause(150);
  await captureForReview(panel, 'study-assistant-crop.png');
  await click(panel, '#apply-crop');
  const croppedImage = await until(async () => {
    const src = await script(panel, 'document.querySelector("#snapshot").src');
    return src !== fullImage && src;
  }, 'locally cropped pointer screenshot');
  assert.equal(received.length, 2, 'capture, crop and restore stay on device until Send');
  await click(panel, '#send');
  try {
    await until(() => received.some(call => call.route === 'vision'), 'vision request');
  } catch (error) {
    throw new Error(error.message + ': ' + (await readText(panel, '#status') || 'the composer reported no status'));
  }
  const vision = received.find(call => call.route === 'vision').body;
  assert.equal(vision.source, 'tab_snapshot');
  assert.equal(vision.image_mime, 'image/jpeg');
  assert.match(vision.image_b64, /^\/9j\//);
  assert.equal('data:image/jpeg;base64,' + vision.image_b64, croppedImage);
  const fullSize = nativeImage.createFromDataURL(fullImage).getSize();
  const uploadedSize = nativeImage.createFromDataURL(croppedImage).getSize();
  assert.ok(uploadedSize.width >= fullSize.width * 0.45 && uploadedSize.width <= fullSize.width * 0.55,
    'pointer crop uploads only the selected half of the source width');
  assert.ok(uploadedSize.height >= fullSize.height * 0.45 && uploadedSize.height <= fullSize.height * 0.55,
    'pointer crop uploads only the selected half of the source height');
  assert.equal(vision.conversation_id, 14);
  await until(async () => (await readText(panel, '#conversation')).includes('Start with rise over run.'), 'vision reply');
  console.log('PASS explicitly selected synthetic window, local screenshot review, and policy-tagged vision POST');

  panel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await until(() => panel.isDestroyed(), 'Escape releasing renderer');
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  console.log('PASS overlay destroyed on Escape');
  assistant.toggle();
  const reopened = await until(() => BrowserWindow.getAllWindows()
    .find(window => window !== fixture && window.isVisible()), 'reopened panel');
  await click(reopened, '#resume-chat');
  await until(async () => (await readText(reopened, '#conversation')).includes('Synthetic earlier explanation'), 'recent chat');
  const conversation = await readText(reopened, '#conversation');
  assert.ok(conversation.includes('Synthetic earlier question'));
  assert.ok(!conversation.includes('Do not display this'));
  assert.ok(!conversation.includes('must not cross the bridge'));
  await setQuestion(reopened, 'Continue the synthetic explanation');
  await click(reopened, '#send');
  await until(() => received.some(call => call.body?.messages?.[0]?.content === 'Continue the synthetic explanation'), 'continued tutor request');
  assert.equal(received.at(-1).body.conversation_id, 14);
  console.log('PASS recent conversation restore and continued tutor request');
  await until(() => script(reopened, '!document.getElementById("mic").disabled'), 'composer ready after tutor response');
  await click(reopened, '#mic');
  await until(() => shownControl(reopened, 'capture-countdown'), 'microphone recording before close');
  await click(reopened, '#close');
  await until(() => reopened.isDestroyed(), 'close releases the active recording renderer');
  assert.equal(received.length, 4, 'closing a recording uploads no media');
  assistant.toggle();
  const activePanel = await until(() => BrowserWindow.getAllWindows()
    .find(window => window !== fixture && window.isVisible()), 'panel after recording close');
  assert.equal(await shownControl(activePanel, 'voice-preview'), false);
  assert.equal(await shownControl(activePanel, 'capture-status'), false);
  await click(activePanel, '#open-active');
  await until(() => opened.includes('active'), 'Active Study handoff');
  assert.ok(activePanel.isDestroyed());
  console.log('PASS Active Study handoff');

  planState = 'signed-out';
  assistant.toggle();
  const signedOut = await until(() => BrowserWindow.getAllWindows()
    .find(window => window !== fixture && window.isVisible()), 'signed-out panel');
  await until(() => shownControl(signedOut, 'study-sign-in'), 'study sign-in action');
  assert.equal(await readText(signedOut, '#session-title'), 'Sign in to see your study plan');
  assert.equal(await shownControl(signedOut, 'open-active'), false);
  await click(signedOut, '#study-sign-in');
  await until(() => opened.includes('login'), 'sign-in handoff');
  assert.ok(signedOut.isDestroyed());
  planState = 'next';
  console.log('PASS study plan retry, empty and completed states, and sign-in recovery');

  agendaState = 'partial';
  assistant.toggle();
  const reviewPanel = await until(() => BrowserWindow.getAllWindows()
    .find(window => window !== fixture && window.isVisible()), 'panel for selected study handoff');
  const priorWrites = studyWrites.length;
  assert.ok((await script(reviewPanel, 'window.studyAssistant.openActive("unissued")')).error,
    'the bridge must verify that an offer was actually loaded before accepting the row');
  await click(reviewPanel, '#show-agenda');
  await until(() => shownControl(reviewPanel, 'agenda-items'), 'today available before review');
  assert.deepEqual(await script(reviewPanel, 'Array.from(document.querySelectorAll(".agenda-review"), ' +
    'button => button.getAttribute("aria-label"))'), ['Review session for Synthetic moved <b>geometry</b>']);
  const reviewToken = (await script(reviewPanel, 'window.studyAssistant.agenda()')).items[2].review;
  const invokeReviewed = (method, token = reviewToken) => script(reviewPanel,
    'window.studyAssistant.' + method + '(' + JSON.stringify(token) + ')');
  assert.ok((await invokeReviewed('startReviewedStudy')).error, 'a Today token requires a canonical review');
  assert.equal((await invokeReviewed('reviewStudy')).review.title, selectedStudy.title);
  await script(reviewPanel, 'window.studyAssistant.cancelReview()');
  assert.ok((await invokeReviewed('startReviewedStudy')).error, 'Cancel invalidates a reviewed offer');
  await click(reviewPanel, '#show-agenda');
  await until(async () => !(await shownControl(reviewPanel, 'today-agenda')), 'initial Today review closes');
  await click(reviewPanel, '#show-agenda');
  await until(() => shownControl(reviewPanel, 'agenda-items'), 'Today review reloaded');
  const staleOffer = await script(reviewPanel,
    'window.studyAssistant.openActive(' + JSON.stringify(reviewToken) + ')');
  assert.ok(staleOffer.error, 'an older row identifier cannot open a replacement offer');
  assert.equal(studyWrites.length, priorWrites, 'viewing Today writes nothing');
  const reviewSelected = async () => {
    await click(reviewPanel, '.agenda-review');
    await until(() => shownControl(reviewPanel, 'study-review'), 'selected study confirmation');
    assert.equal(await readText(reviewPanel, '#study-review-title'), selectedStudy.title);
    assert.ok((await readText(reviewPanel, '#study-review-info')).includes('25 min · ' + selectedStudy.time_slot));
    assert.equal(await shownControl(reviewPanel, 'start-study'), false, 'the unrelated Start is hidden during review');
    assert.equal(await shownControl(reviewPanel, 'open-active'), false, 'review presents one Active Study handoff');
    assert.equal(await shownControl(reviewPanel, 'open-reviewed-study'), true);
    assert.equal(await readText(reviewPanel, '#escape-action'), 'Cancel review');
  };
  supportsAtomicStart = false;
  let releaseReview;
  holdNextReview = new Promise(resolve => { releaseReview = resolve; });
  const pendingReview = reviewSelected();
  await until(() => !holdNextReview, 'selected review request is pending');
  assert.equal(await script(reviewPanel, 'document.getElementById("agenda-refresh").disabled'), true);
  await click(reviewPanel, '#show-agenda', { allowDisabled: true });
  reviewPanel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  assert.equal(await shownControl(reviewPanel, 'today-agenda'), true, 'pending review keeps Today open');
  releaseReview();
  await pendingReview;
  assert.equal(await shownControl(reviewPanel, 'agenda-refresh'), false);
  assert.equal(await shownControl(reviewPanel, 'start-reviewed-study'), false, 'unsupported server hides Start');
  assert.equal(await shownControl(reviewPanel, 'begin-study-move'), false, 'unsupported server hides Reschedule');
  reviewPanel.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  await until(async () => !(await shownControl(reviewPanel, 'study-review')), 'Escape cancels selected review');
  assert.equal(await script(reviewPanel, 'document.activeElement.classList.contains("agenda-review")'), true);
  assert.equal(await readText(reviewPanel, '#escape-action'), 'Back to Ask Plani');
  assert.equal(await shownControl(reviewPanel, 'agenda-refresh'), true);
  assert.equal(await shownControl(reviewPanel, 'open-active'), true);
  await reviewSelected();
  await click(reviewPanel, '#cancel-study-review');
  assert.equal(studyWrites.length, priorWrites, 'canceling review writes nothing');
  supportsAtomicStart = true;

  currentAgendaRevision = '2'.repeat(64);
  await click(reviewPanel, '.agenda-review');
  await until(async () => /block changed/.test(await readText(reviewPanel, '#study-status')) &&
    (await shownControl(reviewPanel, 'agenda-items')), 'stale agenda reloads before confirmation');
  assert.equal(studyWrites.length, priorWrites, 'an out-of-date row writes nothing');

  await reviewSelected();
  assert.equal(await script(reviewPanel, 'document.activeElement.id'), 'study-review-heading');
  assert.equal(studyWrites.length, priorWrites, 'confirmation writes nothing until Start');
  await script(reviewPanel, 'document.getElementById("start-reviewed-study").click()');
  assert.equal(studyWrites.length, priorWrites, 'a synthetic DOM click cannot start the session');
  currentAgendaRevision = '3'.repeat(64);
  await click(reviewPanel, '#start-reviewed-study');
  await until(async () => /block changed/.test(await readText(reviewPanel, '#study-status')) &&
    (await shownControl(reviewPanel, 'agenda-items')), 'stale start rejected with refreshed agenda');
  assert.equal(active, null, 'stale selected block is never started');
  assert.deepEqual(studyWrites.at(-1).body, {
    reviewed_block: { block_id: selectedStudy.block_id, date: selectedStudy.date, revision: '2'.repeat(64) },
    if_no_active: true, focus_enabled: false,
  });

  await reviewSelected();
  concurrentStart = true;
  await click(reviewPanel, '#start-reviewed-study');
  await until(async () => (await readText(reviewPanel, '#session-title')) === 'Synthetic concurrent session' &&
    (await shownControl(reviewPanel, 'agenda-items')), 'existing session preserved by atomic conflict');
  assert.equal(active.id, 91);
  assert.equal(assistant.hasManagedSession(), false);

  active = null;
  await reviewSelected();
  await click(reviewPanel, '#start-reviewed-study');
  await until(async () => (await readText(reviewPanel, '#session-title')) === selectedStudy.title &&
    (await shownControl(reviewPanel, 'study-controls')), 'exact selected study starts in overlay');
  assert.deepEqual(studyWrites.at(-1).body, {
    reviewed_block: { block_id: selectedStudy.block_id, date: selectedStudy.date, revision: currentAgendaRevision },
    if_no_active: true, focus_enabled: false,
  });
  assert.equal(opened.some(entry => entry.block), false);
  await click(reviewPanel, '#finish-study');
  await click(reviewPanel, '#end-study');
  await until(async () => !assistant.hasManagedSession() && (await shownControl(reviewPanel, 'agenda-items')),
    'finished selected session');
  assert.equal(opened.some(entry => entry.block), false);

  await checkOverlayMove(reviewPanel);

  const handoffWrites = studyWrites.length;
  await reviewSelected();
  await click(reviewPanel, '#open-reviewed-study');
  await until(() => opened.some(entry => entry.block), 'selected Active Study handoff');
  assert.deepEqual(opened.find(entry => entry.block),
    { block: selectedStudy.block_id, date: selectedStudy.date, revision: currentAgendaRevision });
  assert.equal(studyWrites.length, handoffWrites, 'full-app review handoff writes nothing');
  console.log('PASS exact-block Today review, explicit start, stale rejection, active conflict, and full-app handoff');

  worker.start();
  await until(() => worker.isReady(), 'background reminder worker handshake');
  const hidden = BrowserWindow.getAllWindows().find(window => worker.owns(window.webContents));
  assert.ok(hidden && !hidden.isVisible(), 'background reminder window remains hidden');
  await script(hidden, 'localStorage.setItem("ip_desktopInstallId", "synthetic-install")');
  await script(hidden, 'window.IPDesktopFeed.poll()');
  await until(() => shown.length === 1, 'background reminder notification');
  assert.equal(shown[0].id, 314);
  assert.equal(shown[0].url, '/active');
  assert.match(reminderReads[0], /install=synthetic-install/);
  await script(hidden, 'window.IPDesktopFeed.poll()');
  assert.equal(shown.length, 1, 'already shown reminders are deduplicated');
  worker.destroy();
  console.log('PASS signed-in reminders in hidden background worker');
  tray.destroy();
}

app.whenReady().then(main).then(
  () => { server.close(); app.exit(0); },
  error => { console.error(error); server.close(); app.exit(1); },
);
