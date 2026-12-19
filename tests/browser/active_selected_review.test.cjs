
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
const revision = '1'.repeat(64);
const offer = { block_id: 'selected & block', date: '2026-12-06', plan_revision: revision, title: 'Selected' };

function scenario(responses) {
  const nodes = new Map();
  const requests = [];
  const context = {
    IPA: {},
    assignmentGeneration: 0,
    URLSearchParams,
    $: id => {
      if (!nodes.has(id)) nodes.set(id, {});
      return nodes.get(id);
    },
    status: message => { context.message = message; },
    hideStudyBreak() {},
    showAdhoc() {},
    setControls: mode => { context.mode = mode; },
    renderPlan: block => { context.IPA.plan = block; },
    resume: session => { context.IPA.session = session; },
    syncMediaPermission() {},
    paintCanvasTools() {},
    paintInstructions() {},
    api: async (path, options) => {
      requests.push({ path, body: options && JSON.parse(options.body) });
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return response;
    },
  };
  const review = source.slice(source.indexOf('  function showChangedReview('), source.indexOf('  function showAdhoc('));
  const start = source.slice(source.indexOf('  function start()'), source.indexOf('  function beginTicking()'));
  const recovery = source.slice(source.indexOf('  function recoverStart('), source.indexOf('  function adhocStart('));
  vm.runInNewContext(review + recovery + start.replace("    api('/api/active/start'", "    return api('/api/active/start'"), context);
  return { ...context, context, requests };
}

test('review loads the exact block and writes only on explicit Start', async () => {
  const { context, requests } = scenario([{}, { next: offer }, { session: { title: 'Selected' } }]);
  await context.loadNext(offer.block_id, offer.date, null, revision);
  assert.equal(context.IPA.plan.title, 'Selected');
  assert.equal(requests.length, 2);
  assert.deepEqual(Object.fromEntries(new URL(requests[1].path, 'https://example.test').searchParams), {
    block_id: offer.block_id, date: offer.date, revision,
  });
  await context.start();
  assert.equal(requests[2].path, '/api/active/start');
  assert.deepEqual(requests[2].body, {
    reviewed_block: { block_id: offer.block_id, date: offer.date, revision }, if_no_active: true,
  });
  assert.equal(context.message, 'Session started.');
});

test('stale review does not fall back to starting the next block', async () => {
  const { context, requests } = scenario([{}, { next: { ...offer, plan_revision: '2'.repeat(64) } }]);
  await context.loadNext(offer.block_id, offer.date, null, revision);
  await context.start();
  assert.equal(requests.length, 2);
  assert.equal(context.mode, 'none');
  assert.match(context.$('ipaEmptyMsg').textContent, /Open Today again/);
});

test('Start recovers a concurrent timer and refuses a stale reviewed offer', async () => {
  const existing = { title: 'Already active', id: 89 };
  const conflict = Object.assign(new Error('session_in_progress'), { status: 409, session: existing });
  const stale = Object.assign(new Error('study_block_changed'), { status: 409 });
  for (const error of [conflict, stale]) {
    const { context, requests } = scenario([{}, { next: offer }, error]);
    await context.loadNext(offer.block_id, offer.date, null, revision);
    await context.start();
    assert.equal(requests.length, 3);
    if (error === conflict) {
      assert.equal(context.IPA.session, existing);
      assert.match(context.message, /already in progress/);
    } else {
      assert.equal(context.mode, 'none');
      assert.match(context.$('ipaEmptyMsg').textContent, /Open Today again/);
    }
  }
});


test('lost start response restores the active session without issuing a second start', async () => {
  const saved = { id: 75, title: 'Selected' };
  const { context, requests } = scenario([{}, { next: offer }, new TypeError('Network lost'), { session: saved }]);
  await context.loadNext(offer.block_id, offer.date, null, revision);
  await context.start();
  assert.equal(requests.filter(request => request.path === '/api/active/start').length, 1);
  assert.equal(requests.at(-1).path, '/api/active/current');
  assert.equal(context.IPA.session, saved);
});
