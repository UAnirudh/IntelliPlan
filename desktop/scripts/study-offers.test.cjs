'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { prioritizeOffer, makeStudyOffers, setStudyOfferMode } = require('../src/study-offers');

const scope = 'a'.repeat(64);
const revision = 'b'.repeat(64);
const candidate = {
  block: 'synthetic-geometry', date: '2026-12-11', revision, seconds_until: 180, seconds_remaining: 270,
};

function fixture(mode = 'gentle') {
  const state = {
    config: { scope, mode }, live: { scope, offer: { ...candidate } }, visible: true,
    now: Date.UTC(2026, 11, 11), reads: [], bar: [], native: [], reviews: [],
  };
  const read = () => state.config;
  const write = value => { state.config = value; return true; };
  const start = () => makeStudyOffers({
    read, write,
    now: () => state.now,
    fetchOffer: (owner, signal) => {
      state.reads.push({ owner, signal });
      return state.fetch ? state.fetch(signal) : Promise.resolve(state.live);
    },
    showInBar: visible => state.bar.push(visible),
    barVisible: () => state.visible,
    canNotify: () => true,
    notify: review => {
      const notice = { review, closed: false };
      state.native.push(notice);
      return () => { notice.closed = true; };
    },
    openReview: offer => state.reviews.push(offer),
  });
  return { state, read, write, start, offers: start() };
}

test('offers are off by default and Gentle waits for a visible bar and an upcoming block', async () => {
  const { state, read, write, offers } = fixture('off');
  await offers.check();
  assert.deepEqual(state.reads, []);
  assert.equal(setStudyOfferMode(read, write, scope, 'gentle'), true);
  state.visible = false;
  await offers.check();
  assert.deepEqual(state.reads, []);
  state.visible = true;
  state.live.offer.seconds_until = 301;
  await offers.check();
  assert.deepEqual(state.bar, []);
  state.live.offer.seconds_until = 300;
  await offers.check();
  assert.deepEqual(state.bar, [true]);
  assert.equal(offers.showingInBar(), true);
  assert.deepEqual(state.reviews, [], 'checking never opens or starts the session');
  offers.dismiss();
  assert.deepEqual(state.bar, [true, false]);
});

test('dismissal and cooldown survive app restart without storing assignment details', async () => {
  const { state, offers, start } = fixture();
  await offers.check();
  offers.dismiss();
  assert.equal(Object.hasOwn(state.config.history[0], 'block'), false);
  assert.match(state.config.history[0].key, /^[a-f0-9]{64}$/);
  const restarted = start();
  state.now += 31 * 60_000;
  state.live.offer = { ...candidate, block: 'synthetic-writing' };
  await restarted.check();
  assert.equal(restarted.showingInBar(), false, 'Gentle cooldown applies to different blocks');
  state.now += 30 * 60_000;
  state.live.offer = { ...candidate, revision: 'c'.repeat(64) };
  await restarted.check();
  assert.equal(restarted.showingInBar(), false, 'a dismissed block is suppressed after revision changes');
  state.live.offer = { ...candidate, block: 'synthetic-history' };
  await restarted.check();
  assert.deepEqual(state.bar, [true, false, true]);
  restarted.cancel();
});

test('legacy history keeps its dismissal when occurrence IDs become available', async () => {
  const { state, offers } = fixture();
  await offers.check();
  offers.dismiss();
  state.now += 61 * 60_000;
  state.live.offer.occurrence = 'f'.repeat(64);
  await offers.check();
  assert.equal(offers.showingInBar(), false);

  state.live.offer.block = 'another-block';
  state.live.offer.occurrence = 'invalid';
  await offers.check();
  assert.equal(offers.showingInBar(), false);
  assert.equal(state.config.history.length, 1);
  state.live.offer.occurrence = 'd'.repeat(64);
  await offers.check();
  assert.equal(offers.showingInBar(), true);
  offers.cancel();
});

test('an old notification cannot review the rescheduled occurrence', async () => {
  const active = fixture('active');
  active.state.visible = false;
  active.state.live.offer.occurrence = '1'.repeat(64);
  await active.offers.check();
  assert.strictEqual(active.state.native.length, 1);

  active.state.now += 31 * 60000;
  active.state.live.offer = { ...active.state.live.offer, occurrence: '2'.repeat(64) };
  await active.offers.check();
  assert.strictEqual(active.state.native.length, 2);

  await active.state.native[0].review();
  assert.strictEqual(active.state.reviews.length, 0);

  await active.state.native[1].review();
  assert.strictEqual(active.state.reviews.length, 1);
});

test('only a new start can resurface a dismissed session after cooldown', async () => {
  const gentle = fixture('gentle');
  gentle.state.live.offer.occurrence = '1'.repeat(64);
  await gentle.offers.check();
  assert.strictEqual(gentle.offers.showingInBar(), true);
  gentle.offers.dismiss();

  const restarted = gentle.start();
  gentle.state.now += 61 * 60000;
  gentle.state.live.offer.revision = 'c'.repeat(64);
  await restarted.check();
  assert.strictEqual(restarted.showingInBar(), false);

  gentle.state.live.offer.occurrence = 'd'.repeat(64);
  await restarted.check();
  assert.strictEqual(restarted.showingInBar(), true);

  gentle.state.live.offer.occurrence = 'e'.repeat(64);
  await restarted.review();
  assert.strictEqual(gentle.state.reviews.length, 0);
});

test('Active can deliver a background offer and only opens an exact reviewed block on click', async () => {
  const { state, offers } = fixture('active');
  state.visible = false;
  state.live.offer.seconds_until = 600;
  await offers.check();
  assert.equal(state.native.length, 1);
  assert.deepEqual(state.bar, []);
  assert.deepEqual(state.reviews, []);
  assert.equal(offers.showingInBar(), false);
  await state.native[0].review();
  assert.equal(state.native[0].closed, true);
  assert.deepEqual(state.reviews, [{ block: candidate.block, date: candidate.date, revision }]);
  await state.native[0].review();
  assert.equal(state.reviews.length, 1);
});

test('stale revisions, account changes and canceled requests cannot open a review', async () => {
  const { state, offers, start } = fixture();
  await offers.check();
  state.live.offer = { ...candidate, revision: 'c'.repeat(64) };
  await offers.review();
  assert.deepEqual(state.reviews, []);
  state.live = { scope: 'd'.repeat(64), offer: { ...candidate } };
  const restarted = start();
  state.now += 90 * 60_000;
  await restarted.check();
  assert.equal(restarted.showingInBar(), false);
  let release;
  state.fetch = () => new Promise(resolve => { release = resolve; });
  const reading = restarted.check();
  restarted.cancel();
  assert.equal(state.reads.at(-1).signal.aborted, true);
  release({ scope, offer: { ...candidate, block: 'synthetic-different' } });
  await reading;
  assert.equal(restarted.showingInBar(), false);
  assert.deepEqual(state.reviews, []);
});

test('an offer beyond the short agenda is included without altering the schedule', () => {
  const study = { kind: 'study', id: candidate.block, label: '9 AM', reviewable: true };
  const other = { kind: 'class', id: candidate.block };
  const data = { date: candidate.date, plan_revision: revision, items: [other, other, study] };
  assert.deepEqual(prioritizeOffer(data, candidate, 2), [other, study, other]);
  assert.deepEqual(data.items, [other, other, study]);
  for (const changes of [{ date: '2026-12-12' }, { plan_revision: scope }, { items: [] },
    { items: [study, study] }, { items: [{ ...study, done: true }] },
    { items: [{ ...study, reviewable: false }] }, { items: [{ ...study, label: ' ' }] }]) {
    assert.equal(prioritizeOffer({ ...data, ...changes }, candidate, 2), null);
  }
});

test('bar timing exposes only the start and expiry anchored before a slow fetch', async () => {
  const { state, offers } = fixture();
  const checkedAt = state.now;
  state.fetch = () => {
    state.now += 12_000;
    return state.live;
  };
  await offers.check();
  const startsAt = checkedAt + state.live.offer.seconds_until * 1000;
  const expiresAt = checkedAt + state.live.offer.seconds_remaining * 1000;
  assert.deepEqual(offers.barTiming(), { startsAt, expiresAt });
  state.now = expiresAt;
  assert.equal(offers.barTiming(), null);
});

test('native notifications never expose timing in the bar', async () => {
  const { state, offers } = fixture('active');
  state.visible = false;
  await offers.check();
  assert.equal(state.native.length, 1);
  assert.equal(offers.barTiming(), null);
});

test('late offers show until dismissed', async () => {
  const { state, offers } = fixture();
  state.live.offer.seconds_until = -30;
  state.live.offer.seconds_remaining = 60;
  await offers.check();
  assert.equal(offers.barTiming().startsAt, state.now - 30_000);
  offers.dismiss();
  assert.equal(offers.barTiming(), null);
});

test('temporary errors preserve the original reminder and permit retry', async () => {
  const { state, offers } = fixture();
  await offers.check();
  const saved = offers.barTiming();
  state.fetch = async () => ({ error: 'offline', retryOffer: true });
  await offers.check();
  assert.deepEqual(offers.barTiming(), saved);
  await offers.review();
  assert.equal(offers.barTiming().retry, true);
  state.fetch = null;
  await offers.review();
  assert.equal(state.reviews.length, 1);
  assert.equal(state.config.history.length, 1);
});

test('same occurrence can refresh its revision before review', async () => {
  const { state, offers } = fixture();
  state.live.offer.occurrence = 'd'.repeat(64);
  await offers.check();
  state.live.offer.revision = 'e'.repeat(64);
  await offers.check();
  await offers.review();
  assert.equal(state.reviews[0].revision, 'e'.repeat(64));
});

test('sign-out removes the reminder', async () => {
  const { state, offers } = fixture();
  await offers.check();
  state.fetch = async () => ({ error: 'signed out', signIn: true });
  await offers.check();
  assert.equal(offers.barTiming(), null);
});

test('dismissal during a failed recheck wins', async () => {
  const { state, offers } = fixture();
  await offers.check();
  let release;
  state.fetch = () => new Promise(resolve => { release = resolve; });
  const pending = offers.review();
  offers.dismiss();
  release({ error: 'offline', retryOffer: true });
  await pending;
  assert.equal(state.reviews.length, 0);
  assert.equal(offers.barTiming(), null);
});

test('review uses a fresh revision only for the original bar occurrence', async () => {
  for (const moved of [true, false]) {
    const { state, offers } = fixture();
    state.live.offer.occurrence = 'd'.repeat(64);
    await offers.check();
    state.live.offer.revision = 'e'.repeat(64);
    if (moved) state.live.offer.occurrence = 'f'.repeat(64);
    await offers.review();
    assert.equal(state.reviews.length, moved ? 0 : 1);
    if (!moved) assert.equal(state.reviews[0].revision, state.live.offer.revision);
  }
});

test('an outage never extends the countdown or transfers it between accounts', async () => {
  for (const expired of [true, false]) {
    const { state, offers } = fixture();
    await offers.check();
    if (expired) state.now = offers.barTiming().expiresAt;
    else state.config.scope = 'd'.repeat(64);
    state.fetch = async () => ({ error: 'offline', retryOffer: true });
    await offers.check();
    assert.equal(offers.barTiming(), null);
    assert.deepEqual(state.reviews, []);
  }
});
