import { test } from 'node:test';
import assert from 'node:assert/strict';
import { warningHost, validTargets } from '../src/focus-warnings.ts';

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
