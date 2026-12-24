'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const { composeScreenTutorQuestion, buildReasoningCheck } = require('../src/screen-tutor-prompts');

const source = fs.readFileSync(path.join(__dirname, '../src/screen-observation-renderer.js'), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

async function fixture(overrides) {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      const handlers = new Map();
      elements.set(id, {
        value: '', textContent: '', hidden: false, disabled: false, checked: false,
        selectedOptions: [{ textContent: 'Window · Example worksheet' }],
        addEventListener: (name, callback) => handlers.set(name, callback),
        dispatch(name) {
          return handlers.get(name)?.({ target: this, isTrusted: true, preventDefault() {} });
        },
        querySelector: element,
        add() {}, replaceChildren() {}, focus() {}, select() {}, scrollIntoView() {}, setAttribute() {}, removeAttribute() {},
      });
    }
    return elements.get(id);
  }
  const endedTracks = [];
  const bridge = {
    async sources() { return { sources: [{ name: 'Example worksheet', token: 'synthetic-window' }] }; },
    async choose() { return { allowed: true }; },
    async cloudStatus() { return { available: true }; },
    async pause() {},
    async stop() {},
    onExpand() {},
    onEnded() {},
    ...overrides,
  };
  const app = {
    window: { screenObservation: bridge, addEventListener() {} },
    document: {
      body: { classList: { toggle() {} } },
      hidden: false,
      hasFocus: () => true,
      getElementById: element,
      addEventListener() {},
      createElement(tag) {
        if (tag === 'video') return { videoWidth: 128, videoHeight: 72, readyState: 2, async play() {} };
        return { getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/jpeg;base64,/9j/synthetic' };
      },
    },
    navigator: {
      mediaDevices: {
        async getDisplayMedia() {
          const track = { readyState: 'live', addEventListener() {}, stop() { endedTracks.push(track); } };
          return { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] };
        },
      },
    },
    Option: class {},
    ...require('../src/screen-retry'),
    makeCircleCoach: require('../src/screen-circle-coach'),
    attachLocalReader: () => ({ update() {}, stop() {} }),
    clearTimeout, setTimeout,
    composeScreenTutorQuestion,
    buildScreenTutorTurn: require('../src/screen-tutor-prompts').buildScreenTutorTurn,
    buildScreenTutorPrompt: require('../src/screen-tutor-prompts').buildScreenTutorPrompt,
    createTutorStyle: require('../src/screen-tutor-style').createTutorStyle,
    buildReasoningCheck,
    screenTutorQuestionLimit: 4000,
    HTMLMediaElement: { HAVE_CURRENT_DATA: 2 },
    performance: { now: () => 100 },
    AbortSignal,
    clearInterval() {},
    setInterval() {},
  };
  element('screen-tutor').hidden = true;
  element('screen-turn').hidden = element('screen-reply').hidden = true;
  element('selection').hidden = true;
  runInNewContext(fs.readFileSync(path.join(__dirname, '../src/review-entry.js'), 'utf8'), app);
  runInNewContext(source, app);
  await settle();
  element('source').value = 'synthetic-window';
  element('source').dispatch('change');
  return {
    element, endedTracks,
    async triggerTip() {
      app.setTimeout = (callback, delay) => {
        assert.equal(delay, 45_000);
        app.fireExpiry = callback;
      };
      runInNewContext("tips.checked = $('pop-tip').checked = true; offerTip({}, 100);", app);
      await settle();
    },
    expireTip: () => app.fireExpiry(),
    expireCrop() { runInNewContext("clearSelection('expired')", app); },
    selectCrop() {
      element('selection-preview').toDataURL = () => 'data:image/png;base64,synthetic';
      runInNewContext('clearSelection(); selectionMode = "selected";', app);
    },
    blur() { app.document.hasFocus = () => false; },
    status: () => element('cloud-status').textContent,
    start: async () => {
      element('start').dispatch('click');
      await settle();
    },
  };
}

for (const revoke of [false, true]) test('practice reference clears on ' + (revoke ? 'revocation' : 'context removal'), async () => {
  const questions = [];
  const app = await fixture({
    cloudConsent: async () => ({ allowed: true }),
    askScreen: async question => {
      questions.push(question);
      return { reply: ['Isolate the variable.', 'Solve 2x + 4 = 10', 'Good start, what now?', 'Divide by two.'][questions.length - 1] };
    },
  });
  await app.start();

  const consent = app.element('cloud-consent');
  consent.checked = true;
  consent.dispatch('change');
  await settle();

  const askScreen = app.element('ask-screen');
  const draft = app.element('screen-draft');
  draft.value = 'How do I solve equations?';
  draft.dispatch('input');
  askScreen.dispatch('click');
  await settle();
  app.element('quick-practice').dispatch('click');
  askScreen.dispatch('click');
  await settle();

  const reference = app.element('practice-reference');
  const problem = app.element('practice-problem');
  assert.equal(reference.hidden, true);
  const attempt = app.element('screen-attempt');
  attempt.value = 'Subtract four';
  attempt.dispatch('input');
  await settle();

  const reviewButton = app.element('review-attempt');
  reviewButton.dispatch('click');
  await settle();

  assert.equal(questions.length, 2);
  assert.equal(app.element('screen-context').value.split('Solve 2x + 4 = 10').length, 2);
  askScreen.dispatch('click');
  await settle();

  assert.equal(reference.hidden, false);
  assert.equal(reference.open, true);
  assert.equal(problem.textContent, 'Solve 2x + 4 = 10');
  if (revoke) {
    consent.checked = false;
    consent.dispatch('change');
    await settle();
    assert.equal(reference.hidden, true);
    assert.equal(reference.open, false);
    assert.equal(problem.textContent, '');
    return;
  }
  attempt.value = '2x = 6';
  attempt.dispatch('input');
  await settle();

  reviewButton.dispatch('click');
  await settle();

  const context = app.element('screen-context').value;
  assert.match(context, /Solve 2x \+ 4 = 10/);
  assert.match(context, /Good start, what now\?/);
  assert.equal(context.split('Solve 2x + 4 = 10').length - 1, 1); // Exactly once

  assert.doesNotMatch(context, /How do I solve equations/);
  assert.equal(questions.length, 3);

  app.element('remove-screen-context').dispatch('click');
  askScreen.dispatch('click');
  await settle();
  app.element('quick-hint').dispatch('click');
  assert.doesNotMatch(questions[3], /Solve 2x/);
  assert.equal(reference.hidden, true);
  assert.equal(problem.textContent, '');
  assert.doesNotMatch(app.element('screen-context').value, /Solve 2x/);
  assert.match(app.element('screen-context').value, /Divide by two/);
});

for (const [guide, expected] of [['hint', /one small hint/], ['simpler', /simpler words/], ['practice', /wait for my attempt/]]) {
  test('reply guide drafts ' + guide + ' without sending or replacing an attempt', async () => {
    const questions = [];
    const app = await fixture({
      cloudConsent: async () => ({ allowed: true }),
      askScreen: async question => {
        questions.push(question);
        return { reply: 'Synthetic reply' };
      },
    });
    await app.start();
    const draft = app.element('screen-draft');
    const button = app.element('quick-' + guide);
    const consent = app.element('cloud-consent');
    consent.checked = true;
    consent.dispatch('change');
    await settle();
    draft.value = 'Why is the slope positive?';
    draft.dispatch('input');
    assert.equal(button.disabled, true);
    app.element('ask-screen').dispatch('click');
    await settle();
    const attempt = app.element('screen-attempt');
    attempt.value = 'The line rises';
    attempt.dispatch('input');
    assert.equal(button.disabled, true);
    button.dispatch('click');
    assert.equal(draft.value, '');
    attempt.value = '';
    attempt.dispatch('input');
    assert.equal(button.disabled, false);
    button.dispatch('click');
    assert.match(draft.value, expected);
    assert.match(app.element('screen-context').value, /Why is the slope positive\?[\s\S]*Synthetic reply/);
    assert.equal(button.disabled, true);
    assert.deepEqual(questions, ['Why is the slope positive?']);
  });
}

test('removing a session preference preserves the draft and stops including it', async () => {
  const questions = [];
  const app = await fixture({
    cloudConsent: async () => ({ allowed: true }),
    askScreen: async question => {
      questions.push(question);
      return { reply: 'Consider the slope.' };
    },
  });
  await app.start();
  const el = app.element;
  el('cloud-consent').checked = true;
  el('cloud-consent').dispatch('change');
  await settle();
  for (let i = 0; i < 2; i++) {
    el('screen-guide').value = 'hint';
    el('screen-guide').dispatch('change');
    el('insert-screen-guide').dispatch('click');
    el('ask-screen').dispatch('click');
    await settle();
  }
  assert.equal(el('offer-style').hidden, false);
  el('accept-style').dispatch('click');
  assert.equal(el('active-style').hidden, false);
  el('screen-draft').value = 'Why is it positive?';
  el('screen-draft').dispatch('input');
  el('remove-style').dispatch('click');
  assert.equal(el('active-style').hidden, true);
  assert.equal(el('style-instruction').textContent, '');
  el('ask-screen').dispatch('click');
  await settle();
  assert.equal(questions.length, 3);
  assert.equal(questions[2], 'Why is it positive?');
});

test('monitoring remains active and local when cloud capability cannot be checked', async () => {
  const check = Promise.withResolvers();
  const app = await fixture({ cloudStatus: () => check.promise });
  assert.equal(app.status(), 'Cloud sharing is off.');
  await app.start();
  assert.equal(app.element('status').textContent, 'Screen monitoring active');
  assert.equal(app.status(), 'Checking screen tutoring availability…');
  assert.equal(app.element('screen-tutor').hidden, true);
  check.reject(new Error('Synthetic IPC failure'));
  await settle();
  assert.equal(app.status(), 'Monitoring stays on this device.');
  assert.match(app.element('cloud-unavailable').textContent, /pause and resume/i);
  assert.equal(app.element('status').textContent, 'Screen monitoring active');
  assert.equal(app.endedTracks.length, 0);
});

for (const interrupt of ['pause', 'blur']) {
  test('compact circle does not start selection after ' + interrupt + ' during expansion', async () => {
    const expansion = Promise.withResolvers();
    const app = await fixture({
      compact: value => value ? Promise.resolve({ compact: true }) : expansion.promise,
    });
    await app.start();
    await app.element('compact').dispatch('click');
    const circle = app.element('strip-circle');
    assert.equal(circle.hidden, false);
    const opening = circle.dispatch('click');
    assert.equal(circle.disabled, true);
    if (interrupt === 'pause') app.element('pause').dispatch('click');
    else app.blur();
    expansion.resolve({ compact: false });
    await opening;
    assert.equal(app.element('selection').hidden, true);
    assert.equal(circle.hidden, true);
    assert.equal(app.endedTracks.length, interrupt === 'pause' ? 1 : 0);
  });
}

test('cloud consent enables topic study and submission flow', async () => {
  const studyTopic = Promise.withResolvers();
  const submissions = [];

  const app = await fixture({
    cloudConsent: async allowed => ({ allowed }),
    studyTopic: () => studyTopic.promise,
    askScreen: (question, image, topic) => {
      submissions.push(topic);
      return Promise.resolve({ reply: 'Great' });
    },
  });

  await app.start();
  const consent = app.element('cloud-consent');
  consent.checked = true;
  consent.dispatch('change');
  await settle();
  assert.equal(app.element('add-topic').disabled, false);
  app.element('add-topic').dispatch('click');

  // Simulate studyTopic resolving
  studyTopic.resolve({ text: 'Study topic · Algebra' });
  await settle();

  const studyTopicElement = app.element('study-topic');
  assert.equal(studyTopicElement.textContent, 'Study topic · Algebra');
  assert.equal(studyTopicElement.hidden, false);

  // Click again to remove
  app.element('add-topic').dispatch('click');
  assert.equal(studyTopicElement.hidden, true);

  await app.element('add-topic').dispatch('click');
  app.element('screen-draft').value = 'How do I begin?';
  app.element('screen-draft').dispatch('input');
  const send = app.element('ask-screen');
  assert.deepEqual(submissions, []);
  await send.dispatch('click');

  // Verify submission with correct topic text
  await settle();
  assert.deepEqual(submissions, ['Study topic · Algebra']);
  assert.equal(studyTopicElement.textContent, '');
  assert.equal(studyTopicElement.hidden, true);
});

test('cloud consent disabled stops topic study and submission', async () => {
  const studyTopic = Promise.withResolvers();

  const app = await fixture({
    cloudConsent: async allowed => ({ allowed }),
    studyTopic: () => studyTopic.promise,
    askScreen: (question, image, topic) => {
      assert.fail('Should not call askScreen when consent is off');
    },
  });

  await app.start();
  const consent = app.element('cloud-consent');
  consent.checked = true;
  consent.dispatch('change');
  await settle();
  assert.equal(app.element('add-topic').disabled, false);
  app.element('add-topic').dispatch('click');

  // Resolve studyTopic after consent turned off
  consent.checked = false;
  consent.dispatch('change');
  studyTopic.resolve({ text: 'Study topic · Algebra' });
  await settle();

  const studyTopicElement = app.element('study-topic');
  assert.equal(studyTopicElement.hidden, true);
  assert.equal(studyTopicElement.textContent, '');
});

test('cloud status distinguishes consent checks, request progress and stopping', async () => {
  const permission = Promise.withResolvers();
  const request = Promise.withResolvers();
  const questions = [];
  const app = await fixture({
    cloudConsent: allowed => allowed ? permission.promise : Promise.resolve({}),
    askScreen: question => { questions.push(question); return request.promise; },
  });
  await app.start();
  assert.equal(app.status(), 'Cloud sharing is off.');
  assert.equal(app.element('screen-tutor').hidden, false);
  app.element('screen-draft').value = 'Why is the slope positive?';
  app.element('screen-draft').dispatch('input');
  const send = app.element('ask-screen');
  assert.equal(send.disabled, true);
  const consent = app.element('cloud-consent');
  consent.checked = true;
  consent.dispatch('change');
  assert.match(app.status(), /checking permission/i);
  assert.equal(send.disabled, true);
  permission.resolve({ allowed: true });
  await settle();
  assert.match(app.status(), /sharing is on/i);
  assert.equal(send.disabled, false);
  send.dispatch('click');
  assert.deepEqual(questions, ['Why is the slope positive?']);
  assert.match(app.status(), /may send one frame to Groq/i);
  assert.equal(send.disabled, true);
  app.element('stop').dispatch('click');
  request.resolve({ reply: 'Synthetic reply' });
  await settle();
  assert.equal(app.status(), 'Cloud sharing is off.');
  assert.equal(app.element('status').textContent, 'Monitoring off');
  assert.equal(app.element('screen-reply').hidden, true);
  assert.equal(app.endedTracks.length, 1);
});

test('permission results for a released capture cannot replace current statuses', async () => {
  const stalePermission = Promise.withResolvers();
  const staleCheck = Promise.withResolvers();
  let choices = 0;
  let checks = 0;
  const app = await fixture({
    choose: async () => ({ allowed: ++choices > 1 }),
    refreshPermission: () => stalePermission.promise,
    cloudStatus: () => ++checks === 1 ? staleCheck.promise : Promise.resolve({ available: true }),
  });
  await app.start();
  assert.equal(app.element('status').textContent, 'Monitoring paused');
  await app.start();
  assert.equal(app.status(), 'Checking screen tutoring availability…');
  app.element('pause').dispatch('click');
  assert.equal(app.status(), 'Cloud sharing is off.');
  await app.start();
  stalePermission.resolve({ allowed: false });
  staleCheck.resolve({ error: 'Old source unavailable.' });
  await settle();
  assert.equal(app.element('status').textContent, 'Screen monitoring active');
  assert.equal(app.element('message').textContent, 'Window · Example worksheet');
  assert.equal(app.element('screen-tutor').hidden, false);
  assert.equal(app.status(), 'Cloud sharing is off.');
});

test('late local OCR cannot refill a cleared selection', async () => {
  let finish;
  const app = await fixture({ readEquation: () => new Promise(resolve => { finish = resolve; }) });
  app.selectCrop();
  const read = app.element('crop-read').dispatch('click');
  app.element('clear-selection').dispatch('click');
  finish('3x + 4 = 19');
  await read;
  assert.equal(app.element('crop-equation').value, '');
  assert.equal(app.element('crop-work').hidden, true);
});

test('unrecognized text stays out of the form and manual edits reset coaching', async () => {
  const app = await fixture({ readEquation: async () => 'unrelated worksheet text' });
  app.selectCrop();
  const $ = app.element;
  await $('crop-read').dispatch('click');
  assert.equal($('crop-equation').value, '');
  assert.equal($('crop-work').hidden, false);
  $('crop-equation').value = '3x + 4 = 19';
  $('crop-start').dispatch('click');
  assert.match($('coach-display').textContent, /Step 1/);
  $('crop-answer').value = '15';
  $('crop-equation').dispatch('input');
  assert.equal($('crop-answer').value, '');
  assert.equal($('crop-answer-row').hidden, true);
  assert.equal($('coach-display').textContent, '');
});

test('similar practice stays local, preserves the draft and clears on expiry', async () => {
  const app = await fixture({ readEquation: async () => '3x + 4 = 19' });
  const $ = app.element;
  app.selectCrop();
  $('screen-draft').value = 'Give one hint';
  await $('crop-read').dispatch('click');
  $('crop-start').dispatch('click');
  $('crop-answer').value = '15';
  $('crop-check').dispatch('click');
  assert.equal($('crop-similar').hidden, true);
  $('crop-answer').value = '5';
  $('crop-check').dispatch('click');
  assert.equal($('crop-similar').hidden, false);
  $('crop-similar').dispatch('click');
  assert.match($('coach-display').textContent, /on your own/);
  assert.notEqual($('crop-equation').value, '3x + 4 = 19');
  assert.equal($('screen-draft').value, 'Give one hint');
  app.expireCrop();
  assert.equal($('crop-similar').hidden, true);
  assert.equal($('crop-equation').value, '');
  assert.equal($('coach-display').textContent, '');
  $('crop-similar').dispatch('click');
  assert.equal($('crop-equation').value, '');
});

test('local-only selection hides sharing and resets on pause', async () => {
  const app = await fixture({
    cloudStatus: async () => ({ localEquation: true, error: 'Cloud unavailable' }),
    compact: async value => ({ compact: value })
  });
  await app.start();
  const $ = app.element;
  assert.equal($('problem-tools').hidden, false);
  assert.equal($('screen-tutor').hidden, true);
  assert.equal($('select-problem').textContent, 'Circle an equation');
  assert.equal($('screen-draft').value, '');
  await $('compact').dispatch('click');
  assert.equal($('strip-circle').hidden, false);
  await $('pause').dispatch('click');
  assert.equal($('problem-tools').hidden, true);
});

test('missing or restricted capabilities keep both selection and sharing hidden', async () => {
  for (const result of [{}, { error: 'Restricted' }, { localEquation: 'yes' }]) {
    const app = await fixture({
      cloudStatus: async () => result,
      compact: async value => ({ compact: value })
    });
    await app.start();
    const $ = app.element;
    assert.equal($('problem-tools').hidden, true);
    assert.equal($('screen-tutor').hidden, true);
    await $('compact').dispatch('click');
    assert.equal($('strip-circle').hidden, true);
  }
});

test('local OCR retries a small crop once without changing the preview', async () => {
  let reads = 0;
  const app = await fixture({ readEquation: async () => ++reads === 1 ? '' : '6x + 2 = 6' });
  app.selectCrop();
  const $ = app.element;
  Object.assign($('selection-preview'), { width: 520, height: 120 });
  await $('crop-read').dispatch('click');
  assert.equal(reads, 2);
  assert.equal($('crop-equation').value, '6x + 2 = 6');
  assert.equal($('selection-preview').width, 520);
});

test('local OCR skips upscaling large crops', async () => {
  let reads = 0;
  const app = await fixture({ readEquation: async () => { reads++; return ''; } });
  app.selectCrop();
  const $ = app.element;
  Object.assign($('selection-preview'), { width: 1500, height: 500 });
  await $('crop-read').dispatch('click');
  assert.equal(reads, 1);
  assert.equal($('crop-equation').value, '');
});

test('Solo practice switches to steps after two distinct misses and respects Try solo', async () => {
  const app = await fixture({ readEquation: async () => '3x + 4 = 19' });
  const $ = app.element;
  app.selectCrop();
  await $('crop-read').dispatch('click');
  $('crop-start').dispatch('click');
  const submit = value => { $('crop-answer').value = value; $('crop-check').dispatch('click'); };
  submit('15'); submit('5');
  $('crop-similar').dispatch('click');

  const equation = $('crop-equation').value;
  submit('900');
  assert.strictEqual($('crop-answer').value, '900');
  submit('oops');
  assert.strictEqual($('crop-answer').value, 'oops');
  submit('1800/2');
  assert.strictEqual($('crop-answer').value, '1800/2');
  submit('900.0');
  assert.strictEqual($('crop-answer').value, '900.0');
  assert.match($('coach-display').textContent, /on your own/);

  submit('901');
  assert.match($('coach-display').textContent, /Step 1/);
  assert.equal($('crop-answer').value, '');
  assert.strictEqual($('crop-equation').value, equation);
  assert.strictEqual($('crop-solo').hidden, false);

  await $('crop-solo').dispatch('click');
  assert.match($('coach-display').textContent, /on your own/);
  submit('902');
  submit('903');
  assert.equal($('crop-solo').hidden, true);
  assert.match($('coach-display').textContent, /on your own/);

  const match = equation.match(/(\d+)x\s*\+\s*(\d+)\s*=\s*(\d+)/);
  const a = parseInt(match[1]);
  const b = parseInt(match[2]);
  const c = parseInt(match[3]);
  const correct = (c - b) / a;

  submit(correct.toString());
  assert.strictEqual($('crop-similar').hidden, false);
  assert.strictEqual($('crop-solo').hidden, true);

  await app.expireCrop();
  assert.strictEqual($('crop-answer').value, '');
});

test('scheduling a circled skill sends only level and outcome', async () => {
  const actions = [];
  const app = await fixture({
    readEquation: async () => 'x / 3 + 4 = 9',
    reviews: async action => {
      if (action) actions.push({ ...action });
      return {
        today: 100,
        records: action ? [
          { level: 1, due: 100, stage: 0 },
          { ...action, due: action.independent ? 101 : 100, stage: 0 }
        ] : []
      };
    }
  });

  const $ = app.element;
  app.selectCrop();
  await $('crop-read').dispatch('click');
  $('crop-start').dispatch('click');

  const submit = value => {
    $('crop-answer').value = value;
    $('crop-check').dispatch('click');
  };

  submit('5');
  submit('15');
  assert.equal(actions.length, 0);

  await $('crop-schedule').dispatch('click');
  assert.deepEqual(actions, [{ level: 6, independent: false }]);
  assert.match($('crop-status').textContent, /division.*now/);
  assert.strictEqual($('crop-schedule').hidden, true);

  $('crop-similar').dispatch('click');
  const solution = String((Number($('crop-equation').value.split('=')[1]) - 4) * 3);
  submit(solution);

  await $('crop-schedule').dispatch('click');
  assert.equal(actions[1].level, 6);
  assert.equal(actions[1].independent, true);
  assert.match($('crop-status').textContent, /division.*tomorrow/);

  app.expireCrop();
});

test('crop review retries errors and never overwrites a newer equation', async () => {
  let resolveSave;
  let saves = 0;
  const app = await fixture({
    readEquation: async () => '3x + 4 = 19',
    reviews: async action => {
      if (!action) return { today: 100, records: [] };
      if (++saves === 1) return { error: 'offline' };
      return new Promise(resolve => { resolveSave = resolve; });
    }
  });
  const $ = app.element;
  app.selectCrop();
  await $('crop-read').dispatch('click');
  $('crop-start').dispatch('click');
  for (const value of ['15', '5']) {
    $('crop-answer').value = value;
    $('crop-check').dispatch('click');
  }
  const save = $('crop-schedule');
  await save.dispatch('click');
  assert.match($('crop-status').textContent, /try again/);
  const pending = save.dispatch('click');
  await save.dispatch('click');
  assert.equal(saves, 2);
  $('crop-similar').dispatch('click');
  resolveSave({ today: 100, records: [{ level: 1, due: 100, stage: 0 }] });
  await pending;
  assert.equal($('crop-status').textContent, '');
  assert.equal(save.hidden, true);
  app.expireCrop();
});

async function expandedTip() {
  const app = await fixture({ compact: async value => ({ compact: value === true || value === 'tip-return' }) });
  await app.start();
  const $ = app.element;

  await $('compact').dispatch('click');
  await app.triggerTip();
  assert.equal($('compact').textContent, 'Compact');
  return app;
}

test('an unattended tip returns to the strip and keeps preferences', async () => {
  const app = await expandedTip();
  const $ = app.element;

  app.blur();
  await app.expireTip();
  assert.equal($('retry-offer').hidden, true);
  assert.equal($('retry-enabled').checked, true);
  assert.equal($('pop-tip').checked, true);
  assert.equal($('compact').textContent, 'Open');
});

test('Not now restores compact mode without disabling future tips', async () => {
  const app = await expandedTip();
  const $ = app.element;

  await $('retry-later').dispatch('click');
  await settle();
  assert.equal($('compact').textContent, 'Open');
  assert.equal($('retry-offer').hidden, true);
  assert.equal($('retry-enabled').checked, true);
  assert.equal($('pop-tip').checked, true);
});

test('an active walkthrough survives the previous tip timer', async () => {
  const app = await expandedTip();
  const $ = app.element;

  await $('retry-coach').dispatch('click');
  assert.equal($('retry-later').hidden, true);

  await app.expireTip();
  assert.equal($('retry-offer').hidden, false);
  assert.equal($('compact').textContent, 'Compact');
});

test('retry-dismiss disables both', async () => {
  const app = await expandedTip();
  const $ = app.element;

  await $('retry-dismiss').dispatch('click');

  assert.equal($('retry-enabled').checked, false);
  assert.equal($('pop-tip').checked, false);
});

test('a focused student keeps the expanded monitor when the suggestion expires', async () => {
  const app = await expandedTip();
  await app.expireTip();
  assert.equal(app.element('compact').textContent, 'Compact');
  assert.equal(app.element('retry-offer').hidden, true);
});

test('a late resize response after pause cannot revive the strip', async () => {
  const returning = Promise.withResolvers();
  const app = await fixture({
    compact: async value => value === 'tip-return' ? returning.promise : { compact: value === true }
  });
  await app.start();
  const $ = app.element;
  await $('compact').dispatch('click');
  await app.triggerTip();
  app.blur();
  const expiry = app.expireTip();
  assert.equal($('compact').disabled, true);
  $('pause').dispatch('click');
  returning.resolve({ compact: true });
  await expiry;
  assert.equal($('compact').hidden, true);
  assert.equal($('monitor-body').hidden, false);
  assert.equal($('retry-enabled').checked, false);
});

test('closing a manual guide preserves automatic tip preferences', async () => {
  const app = await fixture({});
  await app.start();
  const $ = app.element;
  $('retry-enabled').checked = true;
  $('retry-enabled').dispatch('change');
  $('pop-tip').checked = true;
  $('guide-open').dispatch('click');
  assert.equal($('retry-dismiss').textContent, 'Close guide');
  $('retry-dismiss').dispatch('click');
  assert.equal($('pop-setting').hidden, false);
  assert.equal($('pop-tip').checked, true);
});
