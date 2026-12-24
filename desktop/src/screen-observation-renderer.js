'use strict';

function compactEquation(source, target) {
  const sCtx = source.getContext('2d', { willReadFrequently: true });
  const tCtx = target.getContext('2d');
  const w = source.width;
  const h = source.height;

  if (!sCtx?.getImageData || !tCtx || w > 1024 || h > 512) return false;

  const imgData = sCtx.getImageData(0, 0, w, h).data;
  const columns = [];

  // Identify ink columns
  for (let x = 0; x < w; x++) {
    let hasInk = false;
    for (let y = 0; y < h; y++) {
      const i = (y * w + x) * 4;
      const r = imgData[i], g = imgData[i + 1], b = imgData[i + 2];
      const avg = (r + g + b) / 3;
      // Check for dark ink on white background
      if (avg < 160) {
        hasInk = true;
        break;
      }
    }
    if (hasInk) columns.push(x);
  }

  if (columns.length === 0) return false;

  // Bail out if corners are not white (simple check)
  const corners = [0, w - 1, w * h - 1, (h - 1) * w];
  for (let i = 0; i < 4; i++) {
    const idx = corners[i] * 4;
    if (imgData[idx + 3] !== 255 || imgData[idx] < 230 || imgData[idx + 1] < 230 || imgData[idx + 2] < 230) return false;
  }

  if (!columns.some((x, i) => i && x - columns[i - 1] > 5)) return false;
  target.width = w;
  target.height = h;
  tCtx.fillStyle = 'white';
  tCtx.fillRect(0, 0, w, h);
  let start = columns[0], dest = start;
  for (let i = 1; i <= columns.length; i++) {
    const end = columns[i - 1] + 1;
    if (i < columns.length && columns[i] - end <= 3) continue;
    tCtx.drawImage(source, start, 0, end - start, h, dest, 0, end - start, h);
    dest += end - start + 3;
    start = columns[i];
  }
  return true;
}


const bridge = window.screenObservation;
const $ = id => document.getElementById(id);
const video = document.createElement('video');
video.muted = true;
video.playsInline = true;
const frame = document.createElement('canvas');
frame.width = frame.height = 0;
const sampleInterval = 2_000;
const longestSide = 320;
let stream;
let sampler;
let captureGeneration = 0;
let pending = false;
let paused = false;
let loading = false;
let frameSampledAt = -Infinity;
let cloudGeneration = 0;
let cloudCapability = 'idle';
let cloudAllowed = false;
let checkingCloudConsent = false;
let asking = false;
let studyTopic = '';
let loadingTopic = false;
let lastTutorTurn;
const tutorStyle = createTutorStyle();
const replyGuides = ['hint', 'simpler', 'practice'];
let insertedTutorPrompt;

const preview = $('selection-preview');
const frozen = document.createElement('canvas');
let selectionMode = 'live';
let selectionTimer;
let bounds;
let stroke;

function setupCropTutor($, bridge, preview, canUse) {
  let generation = 0;
  let currentCoach = null;
  let solo = false;
  let keepSolo = false;
  let lastMiss = null;
  const soloBtn = $('crop-solo');
  let completed = null;
  let missed = false;

  const scheduleBtn = $('crop-schedule');
  let scheduleBusy = false;

  function syncSchedule() {
    scheduleBtn.disabled = scheduleBusy;
    scheduleBtn.hidden = !completed?.level || Boolean(completed.scheduled);
  }

  syncSchedule();

  scheduleBtn.addEventListener('click', async event => {
    const snapshot = completed;

    if (event.isTrusted && canUse() && !scheduleBusy && !scheduleBtn.hidden && completed?.level) {
      scheduleBusy = true;
      syncSchedule();

      try {
        const { level, independent } = snapshot;
        const result = await reviewRequest({ level, independent });
        const record = result?.records?.find(item => item.level === level);

        if (!record) throw new Error('No record found');

        reviewEntry.show(result);

        if (completed !== snapshot) return;

        snapshot.scheduled = true;
        const days = record.due - result.today;
        const when = days <= 0 ? 'now' : days === 1 ? 'tomorrow' : `in ${days} days`;
        updateStatus(`Review saved \u00b7 ${skillNames[level]} due ${when}.`);
      } catch (error) {
        if (completed === snapshot) {
          updateStatus('Could not save review. Check your account and try again.');
        }
      } finally {
        scheduleBusy = false;
        syncSchedule();
      }
    }
  });

  const similarBtn = $('crop-similar');
  similarBtn.hidden = true;
  similarBtn.addEventListener('click', event => {
    if (!event.isTrusted || !canUse() || !completed) return;
    const next = completed.similar();
    clearSteps();
    elements.equation.value = next;
    currentCoach = makeCircleCoach(next);
    solo = true;
    elements.answerRow.hidden = false;
    elements.answer.focus();
    elements.coachDisplay.textContent = 'Try this one on your own. What is x?';
  });

  const elements = {
    readBtn: $('crop-read'),
    startBtn: $('crop-start'),
    checkBtn: $('crop-check'),
    work: $('crop-work'),
    answerRow: $('crop-answer-row'),
    status: $('crop-status'),
    equation: $('crop-equation'),
    answer: $('crop-answer'),
    coachDisplay: $('coach-display')
  };

  const reset = () => {
    generation++;
    clearSteps();
    elements.readBtn.disabled = false;
    elements.readBtn.hidden = false;
    elements.equation.value = '';
    elements.work.hidden = true;
  };

  const updateStatus = (msg) => {
    elements.status.textContent = msg;
  };

  elements.readBtn.addEventListener('click', async (e) => {
    if (!e.isTrusted || !canUse()) return;

    const request = ++generation;
    elements.readBtn.disabled = true;
    updateStatus('Reading on this device…');
    let text;
    try {
      const data = preview.toDataURL('image/png').split(',')[1];
      text = await bridge.readEquation(data);
      if (!text && request === generation && canUse() &&
          preview.width >= 16 && preview.height >= 16 && preview.width <= 1024 && preview.height <= 512) {
        const canvas = document.createElement('canvas');
        try {
          const width = preview.width * 2;
          const height = preview.height * 2;
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(preview, 0, 0, width, height);
          text = await bridge.readEquation(canvas.toDataURL('image/png').split(',')[1]);
          if (!text && request === generation && canUse() && compactEquation(preview, canvas)) {
            text = await bridge.readEquation(canvas.toDataURL('image/png').split(',')[1]);
          }
        } finally {
          canvas.width = canvas.height = 0;
        }
      }
    } catch {
      // The student can still type an equation if Windows OCR is unavailable.
    }
    if (request !== generation) return;
    elements.readBtn.disabled = false;
    if (!canUse()) return updateStatus('');
    elements.readBtn.hidden = true;
    elements.work.hidden = false;
    elements.equation.value = makeCircleCoach(text) ? text.trim() : '';
    updateStatus(elements.equation.value ? 'Check the equation before starting.' : 'Type an equation like 3x + 4 = 19, x / 3 + 4 = 9, 3(x + 4) = 21 or 5x + 3 = 2x + 15.');
    elements.equation.focus();
  });

  function showCoachStep() {
    const [before, term, after] = currentCoach.focus();
    const mark = document.createElement('mark');
    mark.textContent = term;
    const line = $('coach-focus');
    line.replaceChildren(before, mark, after);
    line.hidden = false;
    line.setAttribute('aria-label', before + term + after + '. Focus on ' + term);
    elements.coachDisplay.textContent = currentCoach.prompt();
  }

  function clearFocus() {
    const line = $('coach-focus');
    line.hidden = true;
    line.replaceChildren();
    line.removeAttribute('aria-label');
  }

  function clearSteps() {
    clearFocus();
    keepSolo = false;
    lastMiss = null;
    soloBtn.hidden = true;
    elements.startBtn.hidden = false;
    solo = false;
    completed = null;
    missed = false;
    syncSchedule();
    similarBtn.hidden = true;
    currentCoach = null;
    elements.answerRow.hidden = true;
    elements.answer.value = '';
    elements.coachDisplay.textContent = '';
    updateStatus('');
  }
  elements.equation.addEventListener('input', clearSteps);

  function start(e) {
    if (!e.isTrusted || !canUse()) return;
    clearSteps();
    currentCoach = makeCircleCoach(elements.equation.value);
    if (!currentCoach) {
      updateStatus('Use whole numbers in the equation, like 3x + 4 = 19.');
      elements.equation.focus();
      return;
    }
    showCoachStep();
    elements.answerRow.hidden = false;
    elements.answer.focus();
  }

  function needsSteps() {
    if (!solo || keepSolo) return false;
    const value = makeCircleCoach.readNumber(elements.answer.value);
    if (!value) return false;
    if (!lastMiss) {
      lastMiss = value;
      return false;
    }
    return BigInt(value.n) * BigInt(lastMiss.d) !== BigInt(lastMiss.n) * BigInt(value.d);
  }

  function check(e) {
    if (!e.isTrusted || !canUse() || !currentCoach) return;
    const { correct, done, message } = solo
      ? currentCoach.checkSolo(elements.answer.value) : currentCoach.check(elements.answer.value);
    if (!correct) missed = true;
    if (done) {
      const tempCoach = { ...currentCoach, independent: solo && !missed };
      clearSteps();
      completed = tempCoach;
      syncSchedule();
      similarBtn.hidden = false;
      similarBtn.focus();
    }
    updateStatus(message);
    if (!done) {
      if (correct) {
        showCoachStep();
        elements.answer.value = '';
      }
      if (!correct && needsSteps()) {
        solo = false;
        soloBtn.hidden = false;
        elements.startBtn.hidden = true;
        showCoachStep();
        elements.answer.value = '';
        updateStatus('Let’s try one step at a time.');
      }
      elements.answer.focus();
      elements.answer.select();
    }
  }

  soloBtn.addEventListener('click', event => {
    if (event.isTrusted && canUse() && !soloBtn.hidden && currentCoach) {
      currentCoach = makeCircleCoach(elements.equation.value);
      solo = true;
      keepSolo = true;
      clearFocus();
      elements.startBtn.hidden = false;
      lastMiss = null;
      soloBtn.hidden = true;
      elements.answer.value = '';
      updateStatus('');
      elements.answer.focus();
      elements.coachDisplay.textContent = 'Try this one on your own. What is x?';
    }
  });

  for (const [button, field, action] of [
    [elements.startBtn, elements.equation, start], [elements.checkBtn, elements.answer, check]
  ]) {
    button.addEventListener('click', action);
    field.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.repeat || event.isComposing) return;
      event.preventDefault();
      action(event);
    });
  }
  return reset;
}

const resetCropTutor = setupCropTutor($, bridge, preview, () =>
  selectionMode === 'selected' && !asking && !compact && !pending && !document.hidden && document.hasFocus());

function clearSelection(mode = 'live') {
  resetCropTutor();
  $('crop-overlay').hidden = true;
  clearTimeout(selectionTimer);
  frozen.width = frozen.height = preview.width = preview.height = 0;
  bounds = stroke = null;
  selectionMode = mode;
  $('selection').hidden = mode === 'live';
  preview.hidden = $('confirm-selection').hidden = mode !== 'editing';
  $('selection-help').textContent = mode === 'expired' ? 'Snapshot expired. Circle again or clear the selection.' : '';
}

let canDragSelection = false;

function redraw() {
  paintSelection(preview, frozen, bounds, stroke?.points || []);
  const rect = cropPixels(bounds, frozen.width, frozen.height);
  $('confirm-selection').disabled = Boolean(stroke) || !rect;
  // Keep the canvas stationary while retrying after an incomplete circle.
  if (stroke) return;
  $('selection-help').textContent = bounds && !rect ? 'Choose a smaller area at least 16 pixels wide and high.' :
    canDragSelection ? 'Drag inside to move or corners to resize. Arrows move it, Shift + arrows resize it.' :
      'Circle one problem or adjust the box. Arrows move it, Shift + arrows resize it.';
}

function beginSelection(initialBounds) {
  if (!stream || pending || asking || compact || !canSelectProblem()) return false;
  clearSelection('editing');
  clearTip();

  try {
    drawCurrentFrame(frozen);
    preview.width = frozen.width;
    preview.height = frozen.height;

    canDragSelection = Boolean(initialBounds);
    bounds = initialBounds || { left: 15, top: 25, right: 85, bottom: 75 };
    redraw();
    if (initialBounds) $('selection-help').textContent =
      'Review the area near your recent edits. Redraw it or adjust with the arrow keys.';
    preview.focus();
    selectionTimer = setTimeout(() => { clearSelection('expired'); controls(); }, 120000);
    return true;
  } catch {
    clearSelection('expired');
    return false;
  } finally {
    controls();
  }
}

$('select-problem').addEventListener('click', event => {
  if (event.isTrusted) beginSelection();
});

function selectionHandle(point) {
  const handle = cropHandle(bounds, point, preview.getBoundingClientRect());
  return handle === 'move' && !canDragSelection ? null : handle;
}

function cursor(event) {
  const rect = preview.getBoundingClientRect();
  const clamp = n => Math.max(0, Math.min(100, n * 100));
  return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
}

preview.addEventListener('pointerdown', event => {
  if (!event.isTrusted || event.button !== 0 || stroke || selectionMode !== 'editing') return;
  preview.setPointerCapture(event.pointerId);
  const point = cursor(event);
  stroke = { id: event.pointerId, points: [point], previous: bounds, start: point,
    handle: selectionHandle(point) };
  if (!stroke.handle) bounds = null;
  redraw();
});
preview.addEventListener('pointermove', event => {
  if (!stroke && selectionMode === 'editing') {
    preview.style.cursor = cropCursor(selectionHandle(cursor(event)));
    return;
  }
  if (event.pointerId !== stroke?.id || stroke.points.length >= 1024) return;
  const current = cursor(event);
  if (stroke.handle) {
    bounds = dragCrop(stroke.previous, stroke.handle, stroke.start, current);
  } else {
    stroke.points.push(current);
  }
  redraw();
});
preview.addEventListener('pointerup', event => {
  if (event.pointerId !== stroke?.id) return;
  stroke.points.push(cursor(event));
  if (stroke.handle) {
    bounds = dragCrop(stroke.previous, stroke.handle, stroke.start, stroke.points.at(-1));
  } else {
    bounds = circleBounds(stroke.points);
  }
  canDragSelection = Boolean(bounds);
  stroke = null;
  redraw();
  if (!bounds) $('selection-help').textContent = 'Draw a closed loop around the problem to try again.';
});
preview.addEventListener('lostpointercapture', () => {
  if (stroke) { bounds = stroke.handle ? stroke.previous : null; stroke = null; redraw(); }
});
preview.addEventListener('keydown', event => {
  if (selectionMode !== 'editing' || stroke || !event.key.startsWith('Arrow')) return;
  event.preventDefault();
  canDragSelection = true;
  bounds = moveCrop(bounds || { left: 15, top: 25, right: 85, bottom: 75 }, event.key, event.shiftKey);
  redraw();
});

$('confirm-selection').addEventListener('click', event => {
  const rect = cropPixels(bounds, frozen.width, frozen.height);
  if (!event.isTrusted || stroke || !rect || selectionMode !== 'editing' || asking) return;
  preview.style.cursor = '';
  preview.width = rect.width;
  preview.height = rect.height;
  preview.getContext('2d').drawImage(frozen, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
  frozen.width = frozen.height = 0;
  selectionMode = 'selected';
  $('crop-overlay').hidden = false;
  $('confirm-selection').hidden = true;

  if (cloudCapability === 'local') {
    $('selection-help').textContent = 'Check this crop, then read the equation on this device. It expires two minutes after capture.';
    controls();
    $('crop-read').focus();
    return;
  }

  $('selection-help').textContent = 'Only this frozen area will accompany your question. Expires two minutes after capture.';
  if (!$('screen-draft').value.trim() && !$('screen-context').value.trim()) {
    $('screen-draft').value = 'Guide me through this problem one step at a time. Ask what I have tried, then wait for my answer.';
  }
  controls();
  $('screen-draft').focus();
});
$('clear-selection').addEventListener('click', event => {
  if (!event.isTrusted || asking) return;
  clearSelection();
  controls();
  $('select-problem').focus();
});

const retries = makeRetryDetector();
const tips = $('retry-enabled');
const offer = $('retry-offer');
let nextTipAt = 0;
let tipCount = 0;
let tipExpiry;
let retrySuggestion = null;
let compact = false;
const reader = attachLocalReader($('read-reply'), () => $('screen-reply').textContent,
  () => !compact && !asking && cloudAllowed && !$('screen-turn').hidden);
let layoutRequest = 0;

function canSelectProblem() {
  return cloudCapability === 'available' || cloudCapability === 'local';
}

function updateStrip() {
  $('strip-circle').hidden = !compact || !canSelectProblem() ||
    (selectionMode !== 'live' && selectionMode !== 'expired');
  $('strip-circle').disabled = !canCircleFromStrip() || $('compact').disabled;
  const label = !compact ? 'Compact' : !$('screen-turn').hidden ? 'Reply' : offer.hidden ? 'Open' : 'View tip';
  if ($('compact').textContent !== label) $('compact').textContent = label;
  const status = asking ? 'Groq request…' :
    checkingCloudConsent ? 'Checking sharing…' : cloudAllowed ? 'Sharing enabled' : 'On device';
  if ($('compact-status').textContent !== status) $('compact-status').textContent = status;
}

function canCircleFromStrip() {
  return stream && !pending && !asking && !checkingCloudConsent && canSelectProblem() &&
    (selectionMode === 'live' || selectionMode === 'expired');
}

function showLayout(value) {
  reader.stop();
  guideReader.stop();
  compact = value;
  guideReader.update();
  reader.update();
  document.body.classList.toggle('strip', value);
  $('monitor-body').hidden = value;
  $('compact-status').hidden = !value;
  $('compact').setAttribute('aria-expanded', String(!value));
  if (stream && !pending) title(value ? 'Screen capture' : 'Screen monitoring active');
  $('stop').textContent = value ? 'Stop' : 'Stop monitoring';
  updateStrip();
  if (!value && !offer.hidden) offer.scrollIntoView({ block: 'start' });
  if (!value && !$('screen-turn').hidden) $('screen-turn').scrollIntoView({ block: 'start' });
}

bridge.onExpand(() => {
  layoutRequest++;
  $('compact').disabled = false;
  showLayout(false);
});
$('compact').addEventListener('click', event => changeLayout(event, false));
$('strip-circle').addEventListener('click', event => changeLayout(event, true));

async function changeLayout(event, circle) {
  if (!event.isTrusted || !stream || pending || $('compact').disabled) return;
  if (circle && (!compact || !canCircleFromStrip() || document.hidden || !document.hasFocus())) return;
  const captureGen = captureGeneration;
  const cloudGen = cloudGeneration;
  const request = ++layoutRequest;
  $('compact').disabled = true;
  updateStrip();
  const result = await bridge.compact(!compact).catch(() => null);
  if (request !== layoutRequest) return;
  $('compact').disabled = false;
  if (typeof result?.compact === 'boolean') showLayout(result.compact);
  else pause('Could not resize monitoring. Resume to try again.');
  if (circle && !compact && captureGen === captureGeneration && cloudGen === cloudGeneration &&
      document.hasFocus() && !document.hidden && canCircleFromStrip() && beginSelection()) {
    preview.scrollIntoView({ block: 'center' });
    return;
  }
  if (document.hasFocus() && stream) $('compact').focus({ preventScroll: true });
}

function setupEquationPractice() {
  let game = null;
  const panel = $('equation-panel');
  const input = $('equation-input');
  const promptEl = $('equation-prompt');
  const result = $('equation-result');
  const checkBtn = $('equation-check');
  const hintBtn = $('equation-hint');
  const levelEl = $('equation-level');
  const saveBtn = $('save-level');
  const forgetBtn = $('forget-level');
  const statusEl = $('level-status');
  const resumeBtn = $('resume-level');
  let savedLevel = '', busy = false, touched = false, ready = false;

  const saveReview = $('save-review');
  const clearReview = $('clear-review');
  const startReview = $('start-review');
  const reviewStatus = $('review-status');
  let reviews = null, reviewBusy = false, recorded = false, problem = 0;

  function refreshReview() {
    if (!reviews) {
      saveReview.hidden = true;
      clearReview.hidden = true;
      startReview.hidden = true;
      reviewStatus.textContent = '';
      return;
    }

    const today = reviews.today;
    const records = reviews.records;
    const nextRecord = records[0];

    saveReview.hidden = !(game.current().solved && !recorded);
    clearReview.hidden = records.length === 0;

    startReview.hidden = !(records.length > 0 && nextRecord && !touched && nextRecord.due <= today && !game.current().solved);

    for (const btn of [saveReview, clearReview, startReview]) btn.disabled = reviewBusy || busy;
    if (nextRecord) {
      const skillName = skillNames[nextRecord.level] || '';
      startReview.textContent = 'Review ' + skillName;

      const daysLeft = nextRecord.due - today;
      reviewStatus.textContent = startReview.hidden ? skillName + (daysLeft <= 0 ? ' due now' : daysLeft === 1 ? ' due tomorrow' : ' due in ' + daysLeft + ' days') : '';
    } else {
      reviewStatus.textContent = '';
    }
  }

  async function syncReview(action) {
    const snapshot = game;
    const selectedProblem = problem;
    reviewBusy = true;

    refreshControls();

    try {
      const result = await reviewRequest(action);
      reviewEntry.show(result);

      if (game !== snapshot) return;
      if (!result?.records) throw new Error();
      if (action === '' && problem === selectedProblem) {
        const prompt = reflectionQuestion(reviews?.records.find(item => item.level === game.current().level));
        if (prompt && $('equation-result').textContent === prompt) $('equation-result').textContent = '';
      }
      reviews = result;
      recorded = Boolean(action) && problem === selectedProblem;
    } catch {
      if (game === snapshot) {
        reviews = null;
        reviewEntry.show(null);
        statusEl.textContent = 'Reviews unavailable. Reopen the guide to retry.';
      }
    } finally {
      if (game === snapshot) {
        reviewBusy = false;
        refreshControls();
      }
    }
  }

  function canReview(event, button) {
    return game && !panel.hidden && canCoach(event) && !busy && !reviewBusy && reviews && !button.hidden;
  }

  saveReview.onclick = event => {
    if (canReview(event, saveReview) && game.current().solved) {
      syncReview({ level: game.current().level, independent: game.independent() });
    }
  };
  clearReview.onclick = event => {
    if (canReview(event, clearReview)) syncReview('');
  };
  startReview.onclick = event => {
    if (!canReview(event, startReview)) return;
    game = makeEquationPractice(Math.random, reviews.records[0].level);
    touched = true;
    render();
    input.focus();
  };

  function refreshControls() {
    refreshReview();
    hintBtn.hidden = !game.canHint();
    const recommended = game.recommendedLevel();
    saveBtn.textContent = `Save level ${recommended}`;
    saveBtn.hidden = recommended > 6 || !ready || recommended === savedLevel;
    resumeBtn.hidden = !savedLevel || touched || game.current().level === savedLevel;
    resumeBtn.textContent = `Start level ${savedLevel}`;
    forgetBtn.hidden = !savedLevel;
    saveBtn.disabled = busy;
    forgetBtn.disabled = busy;
    resumeBtn.disabled = busy || reviewBusy;
  }

  async function syncLevel(value) {
    busy = true;
    refreshControls();
    const snapshot = game;
    try {
      const result = await bridge.level(value);
      if (game !== snapshot) return;
      if (result?.error || result?.level === undefined) {
        statusEl.textContent = result?.error || 'Level unavailable.';
        return;
      }
      savedLevel = result.level;
      statusEl.textContent = savedLevel ? `Level ${savedLevel} saved on this device` :
        value === '' ? 'Saved level removed.' : '';
      ready = true;
    } catch {
      if (game === snapshot) statusEl.textContent = 'Could not access saved level.';
    } finally {
      if (game === snapshot) {
        busy = false;
        refreshControls();
      }
    }
  }

  saveBtn.onclick = event => {
    if (game && !panel.hidden && canCoach(event) && !busy && ready && !saveBtn.hidden) {
      syncLevel(game.recommendedLevel());
    }
  };

  forgetBtn.onclick = event => {
    if (game && !panel.hidden && canCoach(event) && !busy && ready && !forgetBtn.hidden) {
      syncLevel('');
    }
  };

  resumeBtn.onclick = event => {
    if (game && !panel.hidden && canCoach(event) && !busy && !reviewBusy && ready && !resumeBtn.hidden) {
      game = makeEquationPractice(Math.random, savedLevel);
      render();
      input.focus();
    }
  };

  input.oninput = () => {
    if (!game) return;
    touched = true;
    refreshControls();
  };

  function render() {
    if (!game) return;
    const { equation, level } = game.current();

    promptEl.textContent = equation;
    levelEl.textContent = level > 6 ? skillNames[level] : `Level ${level}`;
    result.textContent = reflectionQuestion(reviews?.records.find(item => item.level === level));

    input.value = '';
    input.readOnly = false;
    checkBtn.textContent = 'Check';
    refreshControls();
  }

  function act(event) {
    if (!game || panel.hidden || !canCoach(event)) return;

    guideReader.stop();
    touched = true;
    const current = game.current();

    if (current.solved) {
      // Keep practice usable while an earlier review is saving.
      problem++;
      recorded = false;
      touched = false;
      game.next();
      render();
      input.focus();
      return;
    }

    const { correct, message } = game.check(input.value);
    result.textContent = message;
    refreshControls();

    if (correct) {
      input.readOnly = true;
      checkBtn.textContent = 'Next problem';
      checkBtn.focus();
    } else {
      input.focus();
      input.select();
    }
  }

  hintBtn.addEventListener('click', event => {
    if (!game || panel.hidden || !canCoach(event) || !game.canHint()) return;

    guideReader.stop();
    touched = true;
    result.textContent = game.hint();
    refreshControls();
    input.focus();
  });

  checkBtn.addEventListener('click', act);

  input.addEventListener('keydown', event => {
    if (event.repeat || event.isComposing) return;

    if (event.key === 'Enter') {
      event.preventDefault();
      act(event);
    }
  });

  return {
    show(level, schedule) {
      if (!game) {
        game = makeEquationPractice(Math.random, level);
        reviews = schedule || null;
        touched = Boolean(level);
        render();
        if (bridge.level) syncLevel();
        if (!schedule && bridge.reviews) syncReview();
      }
      panel.hidden = false;
    },
    hide() {
      panel.hidden = true;
    },
    clear() {
      panel.hidden = true;
      game = null;
      busy = touched = ready = false;
      reviews = null;
      reviewBusy = recorded = false;
      refreshReview();
      savedLevel = statusEl.textContent = "";
      input.value = '';
      result.textContent = '';
      promptEl.textContent = '';
      levelEl.textContent = '';
    }
  };
}

const equations = setupEquationPractice();
let coachIndex = -1;
let coachGuide;
let manualGuide = false;
const subject = $('guide-subject');
const guideScratch = makeGuideScratch($('guide-scratch'), $('guide-count'), () => subject.value === 'math' ? 2 : 3);
const guideReader = attachLocalReader($('guide-read'),
  () => coachIndex < 0 ? '' : $('retry-title').textContent + '. ' + $('retry-advice').textContent +
    ($('equation-panel').hidden ? '' : ' ' + $('equation-prompt').textContent + '. ' + $('equation-result').textContent),
  () => coachIndex >= 0 && !compact && !offer.hidden && !pending && !asking);

let readingReviews;
function reviewRequest(action) {
  if (action !== undefined) return bridge.reviews(action);
  readingReviews ??= bridge.reviews().finally(() => { readingReviews = null; });
  return readingReviews;
}

const reviewEntry = createReviewEntry($('due-review'), { reviews: reviewRequest }, openManualGuide, $('next-skill'));
$('guide-open').addEventListener('click', event => {
  if (event.isTrusted) openManualGuide();
});

function openManualGuide(level, schedule) {
  if (compact || pending || asking || !offer.hidden ||
      document.hidden || !document.hasFocus() || $('guide-open').disabled) return;
  clearTip();
  manualGuide = true;
  coachGuide = retryPlan(cloudAllowed ? tutorStyle.activeGuide() : savedStyle).guide;
  coachIndex = level ? 2 : 0;
  if (level) subject.value = 'math';
  $('retry-hint').hidden = true;
  $('retry-dismiss').textContent = 'Close guide';
  offer.hidden = false;
  renderCoachingStep(level, schedule);
  if (!level) subject.focus();
  updateStrip();
}

subject.addEventListener('change', event => {
  if (coachIndex < 0 || !canCoach(event)) return;
  equations.clear();
  guideScratch.clear();
  coachIndex = 0;
  renderCoachingStep();
  subject.focus();
});

function renderReasoningReview(review) {
  const field = $('guide-scratch');
  const guideCount = $('guide-count');
  const guideReview = $('guide-review');
  const retryTitle = $('retry-title');
  const retryAdvice = $('retry-advice');
  const retryProgress = $('retry-progress');
  const retryCoach = $('retry-coach');
  const retryBack = $('retry-back');

  guideReader.stop();
  field.hidden = true;
  guideCount.hidden = true;
  guideReview.hidden = false;
  guideReview.replaceChildren();

  retryTitle.textContent = 'Review your reasoning';
  retryAdvice.textContent = review.prompt;
  retryProgress.textContent = 'Select a step to revise · Clears on close';
  retryCoach.textContent = 'Done';
  retryBack.hidden = true;

  review.rows.forEach((row, index) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reason-step';
    if (index === review.target) btn.classList.add('suggested');

    const strong = document.createElement('strong');
    strong.textContent = `${index + 1} · ${row.label}`;
    btn.appendChild(strong);

    const span = document.createElement('span');
    span.textContent = row.text || 'Add a response';
    btn.appendChild(span);

    btn.addEventListener('click', event => {
      if (!canCoach(event) || guideReview.hidden) return;
      coachIndex = index;
      renderCoachingStep();
      field.focus();
    });
    guideReview.appendChild(btn);
  });
  guideReader.update();
  guideReview.children[review.target].focus({ preventScroll: true });
  offer.scrollIntoView({ block: 'start' });
}

function clearReasoningReview() {
  $('guide-review').hidden = true;
  $('guide-review').replaceChildren();
}

function resetCoaching() {
  clearReasoningReview();
  coachIndex = -1;
  equations.clear();
  guideScratch.clear();
  guideReader.stop();
  guideReader.update();
  manualGuide = false;
  subject.hidden = true;
  subject.value = '';
  $('retry-dismiss').textContent = 'Turn tips off';
  coachGuide = null;
  $('retry-title').textContent = 'Want to check that step?';
  $('retry-coach').textContent = 'Walk me through it';
  $('retry-progress').hidden = $('retry-back').hidden = true;
}

function renderCoachingStep(level, schedule) {
  clearReasoningReview();
  guideReader.stop();
  subject.hidden = false;
  const practice = coachIndex === 2 && subject.value === 'math';
  if (practice) {
    equations.show(level, schedule);
    $('guide-scratch').hidden = $('guide-count').hidden = true;
  } else {
    equations.hide();
    guideScratch.show(coachIndex);
  }
  const stepData = subjectCoachingStep(subject.value, coachIndex) || localCoachingStep(coachGuide, coachIndex);
  $('retry-title').textContent = stepData.title;
  $('retry-advice').textContent = stepData.prompt;
  $('retry-progress').textContent = 'Step ' + (coachIndex + 1) + ' of 3 · On device';
  $('retry-progress').hidden = false;
  $('retry-back').hidden = coachIndex === 0;
  $('retry-coach').textContent = coachIndex !== 2 ? 'Next'
    : guideScratch.review(subject.value) ? 'Review steps' : 'Done';
  guideReader.update();
  $(practice ? 'equation-input' : 'retry-coach').focus({ preventScroll: true });
}

function canCoach(event) {
  return event.isTrusted && !offer.hidden && !compact && (manualGuide || (tips.checked && stream)) && !pending &&
    !asking && !document.hidden && document.hasFocus() && selectionMode === 'live';
}

$('retry-coach').addEventListener('click', event => {
  if (!canCoach(event)) return;
  if (coachIndex < 0) {
    if (!retrySuggestion || performance.now() >= retrySuggestion.expires) return clearTip();
    coachGuide = retrySuggestion.guide;
    $('retry-later').hidden = true;
    retrySuggestion = null;
    clearTimeout(tipExpiry);
    $('retry-hint').hidden = true;
  }
  if (coachIndex === 2) {
    const review = $('guide-review').hidden && guideScratch.review(subject.value);
    if (review) return renderReasoningReview(review);
    const target = manualGuide ? $('guide-open') : tips;
    clearTip();
    target.focus();
    return;
  }
  coachIndex++;
  renderCoachingStep();
});

$('retry-back').addEventListener('click', event => {
  if (!canCoach(event) || coachIndex <= 0) return;
  coachIndex--;
  renderCoachingStep();
});

function clearTip() {
  if (coachIndex >= 0) resetCoaching();
  retrySuggestion = null;
  $('retry-later').hidden = true;
  clearTimeout(tipExpiry);
  retries.reset();
  offer.hidden = true;
  updateStrip();
}

function checkForTip(context, now) {
  if (manualGuide) return;
  if (selectionMode !== 'live' || !tips.checked || !stream || pending || document.hidden || asking || checkingCloudConsent ||
      $('screen-draft').value.trim() || $('screen-context').value.trim() || !$('screen-reply').hidden) {
    clearTip();
    return;
  }
  if (!offer.hidden || now < nextTipAt || tipCount >= 2) return;
  const { width, height } = frame;
  const pixels = context.getImageData(0, 0, width, height).data;
  let area;
  if (!retries.sample(pixels, width, height, now, value => { area = value; }) || !area) return;
  offerTip(area, now);
}

function offerTip(area, now) {
  const plan = retryPlan(cloudAllowed ? tutorStyle.activeGuide() : savedStyle);
  const suggestion = { bounds: area, guide: plan.guide, expires: performance.now() + 45_000 };
  retrySuggestion = suggestion;
  $('retry-later').hidden = false;
  $('retry-advice').textContent = plan.tip;
  $('retry-hint').textContent = cloudCapability === 'local' ? 'Review equation area' : plan.label;
  tipCount++;
  nextTipAt = now + 10 * 60_000;
  $('retry-hint').hidden = !canSelectProblem();
  offer.hidden = false;
  updateStrip();
  if (compact && $('pop-tip').checked && !$('compact').disabled) {
    const request = ++layoutRequest;
    $('compact').disabled = true;
    bridge.compact('tip-open').then(result => {
      if (request !== layoutRequest || result?.compact !== false) return;
      suggestion.layout = request;
      showLayout(false);
      if (!offer.hidden) offer.scrollIntoView({ block: 'nearest' });
    }).catch(() => {}).finally(() => {
      if (request === layoutRequest) $('compact').disabled = false;
    });
  }
  tipExpiry = setTimeout(() => finishSuggestion(suggestion), 45_000);
}

async function finishSuggestion(suggestion, dismissed = false) {
  if (!suggestion || retrySuggestion !== suggestion) return;
  const restore = suggestion.layout === layoutRequest && stream && !pending && !compact &&
    !asking && !checkingCloudConsent && selectionMode === 'live' && (dismissed || !document.hasFocus());
  clearTip();
  if (!restore) {
    if (dismissed) tips.focus();
    return;
  }
  const request = ++layoutRequest;
  $('compact').disabled = true;
  const result = await bridge.compact('tip-return').catch(() => null);
  if (request !== layoutRequest) return;
  $('compact').disabled = false;
  if (result?.compact) showLayout(true);
  if (dismissed && document.hasFocus()) (compact ? $('compact') : tips).focus({ preventScroll: true });
}

$('retry-later').addEventListener('click', event => {
  if (canCoach(event) && retrySuggestion) void finishSuggestion(retrySuggestion, true);
});

tips.addEventListener('change', () => {
  clearTip();
  $('pop-setting').hidden = !tips.checked;
  if (!tips.checked) $('pop-tip').checked = false;
});
$('retry-dismiss').addEventListener('click', event => {
  if (!event.isTrusted || offer.hidden) return;
  const target = manualGuide ? $('guide-open') : tips;
  if (!manualGuide) {
    tips.checked = false;
    $('pop-setting').hidden = true;
    $('pop-tip').checked = false;
  }
  clearTip();
  target.focus();
});
$('retry-hint').addEventListener('click', event => {
  const suggestion = retrySuggestion;
  if (!event.isTrusted || !suggestion || offer.hidden || !stream || !tips.checked || asking || document.hidden ||
      compact || pending || checkingCloudConsent || !document.hasFocus() || selectionMode !== 'live' ||
      !canSelectProblem() || $('screen-draft').value.trim() || $('screen-context').value.trim()) return;
  if (performance.now() >= suggestion.expires) return clearTip();
  if (beginSelection(suggestion.bounds)) {
    if (cloudCapability === 'available') {
      $('screen-guide').value = suggestion.guide;
    }
    controls();
    if (cloudCapability === 'available') insertTutorGuide(event);
    preview.focus();
    preview.scrollIntoView({ block: 'center' });
  }
});

function title(message) {
  $('status').textContent = message;
}

for (const id of ['accept-style', 'dismiss-style', 'remove-style']) {
  $(id).addEventListener('click', event => {
    if (!event.isTrusted || document.hidden || compact || asking || !cloudAllowed || !stream) return;
    if (id === 'remove-style' ? $('active-style').hidden : $('offer-style').hidden || $('screen-turn').hidden) return;
    if (id === 'accept-style') tutorStyle.accept();
    else tutorStyle.dismiss();
    controls();
    if (id === 'remove-style') $('screen-draft').focus();
    else $('screen-attempt').focus();
  });
}

let savedStyle = '', styleReady = false, styleBusy = false;

async function syncStyle(value) {
  if (styleBusy) return;
  styleBusy = true;
  controls();
  const status = $('saved-status');
  try {
    const result = await bridge.style(value);
    if (typeof result?.style !== 'string') {
      status.textContent = result?.error || 'Saved preference unavailable.';
      return;
    }
    savedStyle = result.style;
    styleReady = true;
    $('saved-style').value = savedStyle;
    status.textContent = savedStyle ? 'Saved for this account.' : 'No saved preference.';
    if (cloudAllowed && (value !== undefined || (!asking && !lastTutorTurn && savedStyle))) tutorStyle.restore(savedStyle);
  } catch {
    status.textContent = 'Saved preference unavailable.';
  } finally {
    styleBusy = false;
    controls();
  }
}

function styleControls() {
  const select = $('saved-style');
  const saveBtn = $('save-style');
  const forgetBtn = $('forget-style');

  if (!styleReady || styleBusy || asking) {
    select.disabled = true;
    saveBtn.disabled = true;
    forgetBtn.disabled = true;
    return;
  }

  select.disabled = false;
  saveBtn.disabled = select.value === savedStyle;
  forgetBtn.disabled = !savedStyle;
}

for (const id of ['save-style', 'forget-style']) {
  $(id).addEventListener('click', event => {
    if (!event.isTrusted || document.hidden || compact || $(id).disabled) return;
    void syncStyle(id === 'save-style' ? $('saved-style').value : '');
  });
}
$('saved-style').addEventListener('change', styleControls);

function controls() {
  styleControls();
  const { suggestion, instruction } = tutorStyle.snapshot();
  $('offer-style').hidden = !suggestion;
  $('style-suggestion').textContent = suggestion;
  $('active-style').hidden = !instruction;
  $('style-instruction').textContent = instruction;
  $('remove-style').disabled = asking;
  reader.update();
  const capturing = Boolean(stream);
  const attempt = $('screen-attempt').value;
  const hasAttempt = Boolean(attempt.trim());
  const occupied = Boolean($('screen-draft').value.trim() || $('screen-context').value.trim());
  const check = hasAttempt && buildReasoningCheck(attempt, lastTutorTurn);
  for (const guide of replyGuides) {
    $('quick-' + guide).disabled = occupied || hasAttempt || !cloudAllowed || asking || !lastTutorTurn || !capturing;
  }
  $('review-attempt').disabled = !check || occupied || asking || !cloudAllowed;
  $('attempt-help').textContent = occupied ? 'Clear the question and context above to draft a check.' :
    hasAttempt && !check ? 'Shorten your attempt to leave room for the earlier explanation.' :
    'Review your step and the earlier explanation before sending.';
  $('compact').hidden = $('retry-settings').hidden = pending || !capturing;
  updateStrip();
  $('guide-open').disabled = pending || asking || occupied || !$('screen-reply').hidden || selectionMode !== 'live';
  if (asking || occupied) clearTip();
  const draft = $('screen-draft').value;
  $('topic-tools').hidden = !cloudAllowed;
  $('add-topic').disabled = asking || loadingTopic || !cloudAllowed;
  $('add-topic').textContent = loadingTopic ? 'Checking session…' :
    studyTopic ? 'Remove study topic' : 'Include current study topic';
  const topicLength = studyTopic ? studyTopic.length + 2 : 0;
  const tooLong = composeScreenTutorQuestion(draft, $('screen-context').value, instruction).length + topicLength > screenTutorQuestionLimit;
  $('source').disabled = loading || pending || capturing;
  $('refresh').disabled = loading || pending || capturing;
  $('start').disabled = loading || pending || capturing || !$('source').value;
  $('start').textContent = paused ? 'Resume monitoring' : 'Start monitoring';
  $('pause').hidden = !pending && !capturing;
  $('stop').textContent = compact ? 'Stop' : capturing || pending || paused ? 'Stop monitoring' : 'Close';
  const selected = selectionMode === 'selected';
  $('select-problem').disabled = $('clear-selection').disabled = asking;
  const sendLabel = selected ? 'Send question and selected area' :
    selectionMode === 'live' ? 'Send question and live frame' : 'Choose an area before sending';
  if ($('ask-screen').textContent !== sendLabel) $('ask-screen').textContent = sendLabel;
  $('ask-screen').disabled = !capturing || pending || !cloudAllowed || asking || loadingTopic || (styleBusy && styleReady) || !draft.trim() || tooLong || hasAttempt ||
    (!selected && selectionMode !== 'live');
  $('screen-length-error').hidden = !tooLong;
  $('attempt-conflict').hidden = !occupied || !hasAttempt;
  $('screen-guide').disabled = !capturing || pending || asking;
  $('insert-screen-guide').disabled = $('screen-guide').disabled || !$('screen-guide').value;
  const cloudStatus = asking ? 'Request in progress. It may send one frame to Groq.' :
    checkingCloudConsent ? 'Checking permission to share…' :
    cloudAllowed ? 'Cloud sharing is on for questions you send.' :
    cloudCapability === 'checking' ? 'Checking screen tutoring availability…' :
    cloudCapability === 'unavailable' || cloudCapability === 'local' ? 'Monitoring stays on this device.' :
    'Cloud sharing is off.';
  if ($('cloud-status').textContent !== cloudStatus) $('cloud-status').textContent = cloudStatus;
}

function renderPracticeReference(turn) {
  const details = $('practice-reference');
  const problem = $('practice-problem');

  if (turn?.practice && !turn.freshPractice) {
    problem.textContent = turn.question;
    if (details.hidden) details.open = true;
    details.hidden = false;
  } else {
    problem.textContent = '';
    details.hidden = true;
    details.open = false;
  }
}

function clearCloudReply() {
  renderPracticeReference();
  reader.stop();
  $('screen-turn').hidden = true;
  $('screen-attempt').value = '';
  $('screen-reply').textContent = '';
  $('screen-reply').hidden = true;
}

function setTutorContext(context) {
  $('screen-context').value = context;
  $('screen-context-fields').hidden = !context;
}

function showStudyTopic(text) {
  studyTopic = text;
  $('study-topic').textContent = text;
  $('study-topic').hidden = !text;
}

$('add-topic').addEventListener('click', async event => {
  if (!event.isTrusted || !document.hasFocus() || document.hidden || !cloudAllowed ||
      asking || loadingTopic || compact || !stream) return;
  $('cloud-message').textContent = '';
  if (studyTopic) {
    showStudyTopic('');
    controls();
    return;
  }
  const generation = cloudGeneration;
  loadingTopic = true;
  controls();
  try {
    const result = await bridge.studyTopic().catch(() => null);
    if (generation !== cloudGeneration || !cloudAllowed || !document.hasFocus() || compact) return;
    if (result?.text) showStudyTopic(result.text);
    else $('cloud-message').textContent = 'No current study topic available. Start a session or continue without it.';
  } finally {
    if (generation === cloudGeneration) {
      loadingTopic = false;
      controls();
    }
  }
});

function clearTutorContext() {
  loadingTopic = false;
  showStudyTopic('');
  tutorStyle.reset();
  setTutorContext('');
  insertedTutorPrompt = undefined;
  lastTutorTurn = undefined;
  $('screen-guide').value = '';
}

function release() {
  clearSelection();
  layoutRequest++;
  $('compact').disabled = false;
  if (compact) showLayout(false);
  tips.checked = false;
  $('pop-setting').hidden = true;
  $('pop-tip').checked = false;
  clearTip();
  captureGeneration++;
  cloudGeneration++;
  cloudCapability = 'idle';
  cloudAllowed = checkingCloudConsent = asking = false;
  $('cloud-consent').checked = false;
  $('cloud-consent').disabled = false;
  $('problem-tools').hidden = true;
  $('screen-tutor').hidden = true;
  $('cloud-unavailable').textContent = '';
  $('cloud-unavailable').hidden = true;
  $('cloud-message').textContent = '';
  clearTutorContext();
  clearCloudReply();
  pending = false;
  clearInterval(sampler);
  for (const track of stream?.getTracks() || []) track.stop();
  stream = undefined;
  video.srcObject = null;
  frame.width = 0;
  frame.height = 0;
  frameSampledAt = -Infinity;
}

function pause(message = '') {
  release();
  paused = true;
  void bridge.pause();
  title('Monitoring paused');
  $('message').textContent = message;
  controls();
  if (!$('start').disabled && document.hasFocus()) $('start').focus();
}

function sample() {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    clearTip();
    return;
  }
  const scale = Math.min(1, longestSide / Math.max(width, height));
  const sampleWidth = Math.max(1, Math.round(width * scale));
  const sampleHeight = Math.max(1, Math.round(height * scale));
  if (frame.width !== sampleWidth || frame.height !== sampleHeight) {
    frame.width = sampleWidth;
    frame.height = sampleHeight;
  }
  const context = frame.getContext('2d', { willReadFrequently: true });
  context.drawImage(video, 0, 0, sampleWidth, sampleHeight);
  frameSampledAt = performance.now();
  checkForTip(context, frameSampledAt);
}

async function showCloudCapability(generation) {
  let result;
  try {
    result = await bridge.cloudStatus();
  } catch {
    result = { error: 'Could not check screen tutoring. Pause and resume monitoring to retry.' };
  }
  if (generation !== captureGeneration) return;
  const available = result?.available === true;

  if (available) {
    cloudCapability = 'available';
  } else if (result?.localEquation === true) {
    cloudCapability = 'local';
  } else {
    cloudCapability = 'unavailable';
  }

  $('problem-tools').hidden = !canSelectProblem();
  $('screen-tutor').hidden = cloudCapability !== 'available';
  $('select-problem').textContent = cloudCapability === 'local' ? 'Circle an equation' : 'Circle a problem';
  $('clear-selection').textContent = cloudCapability === 'local' ? 'Clear area' : 'Use live window';

  $('cloud-unavailable').textContent = available ? '' : result?.error || 'Pause and resume monitoring to check again.';
  $('cloud-unavailable').hidden = available;
  controls();
}

async function setCloudConsent(event) {
  if (!event.isTrusted || !stream || pending) return;
  const allowed = event.target.checked;
  const wasAsking = asking;
  const generation = ++cloudGeneration;
  cloudAllowed = asking = false;
  checkingCloudConsent = allowed;
  $('cloud-message').textContent = !allowed && wasAsking ? 'Sharing canceled. Groq may already have received the frame.' : '';
  if (!allowed) {
    clearTutorContext();
    if (selectionMode !== 'live') clearSelection('expired');
  }
  clearCloudReply();
  controls();
  try {
    const result = await bridge.cloudConsent(allowed);
    if (generation !== cloudGeneration || !allowed) return;
    cloudAllowed = result.allowed === true;
    if (cloudAllowed && savedStyle) tutorStyle.restore(savedStyle);
    if (!cloudAllowed) $('cloud-message').textContent = result.error || 'Could not enable sharing. Try again.';
  } catch {
    if (generation === cloudGeneration) $('cloud-message').textContent = 'Could not update sharing. Try again.';
  } finally {
    if (generation === cloudGeneration) {
      checkingCloudConsent = false;
      $('cloud-consent').checked = cloudAllowed;
      controls();
    }
  }
}

function drawCurrentFrame(upload) {
  const track = stream?.getVideoTracks()[0];
  if (track?.readyState !== 'live' || track.muted || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
      performance.now() - frameSampledAt > 3_500) throw new Error('Current screen frame unavailable');
  const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
  upload.width = Math.max(1, Math.round(video.videoWidth * scale));
  upload.height = Math.max(1, Math.round(video.videoHeight * scale));
  upload.getContext('2d').drawImage(video, 0, 0, upload.width, upload.height);
}

function captureCloudFrame() {
  if (selectionMode === 'selected') return preview.toDataURL('image/jpeg', .82).slice('data:image/jpeg;base64,'.length);
  if (selectionMode !== 'live') throw new Error('Choose an area first.');
  const upload = document.createElement('canvas');
  try {
    drawCurrentFrame(upload);
    return upload.toDataURL('image/jpeg', .82).slice('data:image/jpeg;base64,'.length);
  } finally {
    upload.width = upload.height = 0;
  }
}

for (const guide of replyGuides) {
  const button = $('quick-' + guide);
  button.addEventListener('click', event => {
    if (!event.isTrusted || document.hidden || compact || button.disabled || $('screen-turn').hidden) return;
    $('screen-guide').value = guide;
    controls();
    insertTutorGuide(event);
  });
}

function insertTutorGuide(event) {
  if (!event.isTrusted || $('insert-screen-guide').disabled || document.hidden) return;
  const draft = $('screen-draft');
  const prompt = buildScreenTutorPrompt($('screen-guide').value, draft.value, lastTutorTurn, insertedTutorPrompt);
  if (!prompt) {
    $('cloud-message').textContent = 'Shorten the question to add this prompt.';
    draft.focus();
    return;
  }
  insertedTutorPrompt = prompt;
  draft.value = prompt.text;
  setTutorContext(prompt.context);
  $('cloud-message').textContent = 'Prompt inserted. Review or edit your question before sending.';
  controls();
  draft.focus();
}

$('screen-attempt').addEventListener('input', controls);
$('review-attempt').addEventListener('click', event => {
  if (!event.isTrusted || !stream || !cloudAllowed || asking || document.hidden || compact ||
      $('screen-turn').hidden || $('screen-draft').value.trim() || $('screen-context').value.trim()) return;
  const check = buildReasoningCheck($('screen-attempt').value, lastTutorTurn);
  if (!check) return;
  insertedTutorPrompt = check;
  $('screen-draft').value = check.text;
  setTutorContext(check.context);
  $('screen-attempt').value = '';
  $('cloud-message').textContent = 'Review your reasoning and the included context before sending.';
  controls();
  $('screen-draft').focus();
});

async function askAboutScreen(event) {
  event.preventDefault();
  if (!event.isTrusted || $('ask-screen').disabled || checkingCloudConsent || document.hidden) return;
  const draft = $('screen-draft');
  const submittedDraft = draft.value;
  const submittedContext = $('screen-context').value;
  const question = composeScreenTutorQuestion(submittedDraft, submittedContext, tutorStyle.snapshot().instruction);
  const submittedGuide = insertedTutorPrompt?.text === submittedDraft ? insertedTutorPrompt.guide : undefined;
  if (!submittedDraft.trim() || question.length > screenTutorQuestionLimit) return;
  // A student can edit or remove context before sending. Never restore the
  // discarded topic in the next reasoning check.
  const continued = insertedTutorPrompt?.text === submittedDraft && insertedTutorPrompt.context === submittedContext;
  const topic = continued ? insertedTutorPrompt.topic || submittedDraft : submittedDraft;
  const generation = cloudGeneration;
  asking = true;
  reader.stop();
  $('cloud-message').textContent = '';
  $('screen-turn').hidden = $('screen-reply').hidden = true;
  controls();
  try {
    const result = await bridge.askScreen(question, captureCloudFrame(), studyTopic);
    if (generation !== cloudGeneration) return;
    if (!result.reply) {
      $('cloud-message').textContent = result.error || 'Could not complete your question. Try again.';
      return;
    }
    showStudyTopic('');
    tutorStyle.record(submittedGuide);
    $('screen-reply').textContent = result.reply;
    lastTutorTurn = buildScreenTutorTurn(topic, result.reply, submittedGuide, lastTutorTurn, continued);
    renderPracticeReference(lastTutorTurn);
    if (draft.value === submittedDraft && $('screen-context').value === submittedContext) {
      draft.value = '';
      insertedTutorPrompt = undefined;
      setTutorContext('');
      if (!compact && document.hasFocus()) {
        $('screen-turn').hidden = false;
        $('screen-turn').scrollIntoView({ block: 'start' });
      }
    }
  } catch {
    if (generation === cloudGeneration) $('cloud-message').textContent =
      'Could not use the current screen frame. Check the source and try again.';
  } finally {
    if (generation === cloudGeneration) {
      asking = false;
      $('screen-turn').hidden = $('screen-reply').hidden = !$('screen-reply').textContent;
      controls();
    }
  }
}

async function loadSources() {
  if (loading || pending || stream) return;
  loading = true;
  const picker = $('source');
  picker.replaceChildren(new Option('Select a window or display', ''));
  $('message').textContent = 'Checking permission and available sources…';
  controls();
  try {
    const result = await bridge.sources();
    for (const source of result.sources || []) {
      const type = source.display ? 'Display' : 'Window';
      picker.add(new Option(type + ' · ' + (source.name || 'Untitled'), source.token));
    }
    $('message').textContent = result.error || (result.sources?.length ? '' : 'No windows or displays are available.');
  } catch {
    $('message').textContent = 'Could not load available sources.';
  } finally {
    loading = false;
    controls();
  }
}

async function start() {
  if ($('start').disabled || document.hidden) return;
  clearTip();
  const generation = ++captureGeneration;
  pending = true;
  title('Starting screen monitoring…');
  $('message').textContent = '';
  controls();
  try {
    const grant = await bridge.choose($('source').value);
    if (generation !== captureGeneration) return;
    if (!grant.allowed) {
      pause('Screen access needs to be checked again. Choose Resume monitoring.');
      const pausedGeneration = captureGeneration;
      const permission = await bridge.refreshPermission();
      if (pausedGeneration === captureGeneration && !permission.allowed && document.hasFocus()) {
        $('message').textContent = 'Screen monitoring is unavailable for this account.';
      }
      return;
    }
    const captured = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { max: 960 }, height: { max: 540 }, frameRate: { max: 2 } }, audio: false,
    });
    if (generation !== captureGeneration || document.hidden || captured.getAudioTracks().length) {
      for (const track of captured.getTracks()) track.stop();
      if (generation === captureGeneration) pause('Screen capture could not be kept visible.');
      return;
    }
    stream = captured;
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState !== 'live') throw new Error('Capture unavailable');
    for (const event of ['ended', 'mute']) {
      track.addEventListener(event, () => {
        if (generation === captureGeneration) pause('The selected window or display is unavailable.');
      }, { once: true });
    }
    video.srcObject = captured;
    const startupTimeout = AbortSignal.timeout(3_500);
    await Promise.race([video.play(), new Promise((_, reject) => {
      startupTimeout.addEventListener('abort', () => reject(startupTimeout.reason), { once: true });
    })]);
    if (generation !== captureGeneration) return;
    if (!video.videoWidth || !video.videoHeight) throw new Error('Capture frame unavailable');
    sample();
    sampler = setInterval(() => {
      try {
        sample();
      } catch {
        pause('Local sampling stopped. Choose Resume monitoring to try again.');
      }
    }, sampleInterval);
    pending = false;
    paused = false;
    cloudCapability = 'checking';
    title('Screen monitoring active');
    $('message').textContent = $('source').selectedOptions[0].textContent;
    controls();
    $('pause').focus();
    void showCloudCapability(generation);
  } catch {
    if (generation === captureGeneration) pause('Screen capture could not start. Check permissions or choose another source.');
  }
}

$('start').addEventListener('click', event => { if (event.isTrusted) void start(); });
$('pause').addEventListener('click', event => { if (event.isTrusted) pause(); });
$('refresh').addEventListener('click', event => { if (event.isTrusted) void loadSources(); });
$('source').addEventListener('change', controls);
$('cloud-consent').addEventListener('change', event => void setCloudConsent(event));
$('screen-guide').addEventListener('change', controls);
$('insert-screen-guide').addEventListener('click', insertTutorGuide);
$('remove-screen-context').addEventListener('click', event => {
  if (!event.isTrusted || document.hidden) return;
  setTutorContext('');
  $('cloud-message').textContent = 'Previous context removed from the question.';
  controls();
  $('screen-draft').focus();
});
$('screen-context').addEventListener('input', controls);
$('screen-question').addEventListener('submit', event => event.preventDefault());
$('ask-screen').addEventListener('click', event => void askAboutScreen(event));
$('screen-draft').addEventListener('input', controls);
$('stop').addEventListener('click', event => {
  if (!event.isTrusted) return;
  release();
  paused = false;
  title('Monitoring off');
  controls();
  void bridge.stop();
});
bridge.onEnded(message => pause(message));
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (pending || stream)) pause();
});
window.addEventListener('pagehide', release);
void loadSources();
void syncStyle();
void reviewEntry.refresh();
