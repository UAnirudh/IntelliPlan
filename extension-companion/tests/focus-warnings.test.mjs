import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pauseUntil, warningHost, validTargets } from '../src/focus-warnings.ts';

test('only warn on matching HTTPS study distractions', () => {
  const check = url => warningHost(url, ['games.example', 'google.com', 'intelliplan.tech']);
  assert.equal(check('https://notgames.example'), null);
  assert.equal(check('https://games.example.evil.com'), null);
  // Valid matches (exact, subdomains, trailing dots, case insensitive)
  assert.strictEqual(check('https://games.example'), 'games.example');
  assert.strictEqual(check('https://sub.games.example'), 'sub.games.example');
  assert.strictEqual(check('https://games.example.'), 'games.example');
  assert.strictEqual(check('HTTPS://GAMES.EXAMPLE'), 'games.example');
  assert.strictEqual(check('https://www.games.example'), 'www.games.example');

  // Rejections
  assert.strictEqual(check(null), null);
  assert.strictEqual(check(undefined), null);
  assert.strictEqual(check(''), null);
  assert.strictEqual(check('not-a-url'), null);
  assert.strictEqual(check('http://games.example'), null);
  assert.strictEqual(check('https://games.example:8443'), null);
  assert.strictEqual(check('https://user:pass@games.example'), null);
  assert.strictEqual(check('https://chrome.google.com'), null);
  assert.strictEqual(check('https://login.games.example'), null);
  assert.strictEqual(check('https://accounts.google.com'), null);
  assert.strictEqual(check('https://intelliplan.tech'), null);
});

test('reject invalid or excessive lists', () => {
  // Valid
  assert.strictEqual(validTargets(['games.example']), true);
  assert.strictEqual(validTargets(['a.com', 'b.com']), true);

  // Rejections
  assert.equal(validTargets([]), false);
  assert.equal(validTargets(['games.example', 'games.example']), false);
  assert.equal(validTargets(['GAMES.EXAMPLE']), false);
  assert.equal(validTargets(['https://games.example']), false);
  assert.equal(validTargets(['games.*']), false);
  assert.equal(validTargets(['-games.example']), false);
  assert.equal(validTargets(['games.example!']), false);
  assert.equal(validTargets(['127.0.0.1']), false);

  const manyHosts = Array.from({ length: 61 }, (_, i) => `host${i}.com`);
  assert.equal(validTargets(manyHosts), false);
});

test('pause is bound to its reminder and expires after ten minutes', () => {
  const now = 1000000;
  const valid = pauseUntil({ key: 'a', until: now + 600000 }, 'a', now);
  assert.strictEqual(valid, now + 600000);

  const stale = pauseUntil({ key: 'a', until: now + 100 }, 'b', now);
  assert.strictEqual(stale, 0);

  const expired = pauseUntil({ key: 'a', until: now + 100 }, 'a', now + 100);
  assert.strictEqual(expired, 0);

  const fractional = pauseUntil({ key: 'a', until: now + 600000.5 }, 'a', now);
  assert.strictEqual(fractional, 0);

  const nullKey = pauseUntil(null, 'a', now);
  assert.strictEqual(nullKey, 0);

  const arrayKey = pauseUntil([], 'a', now);
  assert.strictEqual(arrayKey, 0);

  const overTenMin = pauseUntil({ key: 'a', until: now + 600001 }, 'a', now);
  assert.strictEqual(overTenMin, 0);

  const stringTs = pauseUntil({ key: 'a', until: "1600000" }, 'a', now);
  assert.strictEqual(stringTs, 0);

  const missing = pauseUntil({}, 'a', now);
  assert.strictEqual(missing, 0);
});
