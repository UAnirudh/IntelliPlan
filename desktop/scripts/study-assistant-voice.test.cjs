'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { voiceDraft } = require('../src/study-assistant-voice');

test('Normal case with both draft and transcript', () => {
  const result = voiceDraft('Hello', 'World', 4000);
  assert.ok(result.text === 'Hello\nWorld', 'Should combine draft and transcript with newline');
  assert.ok(result.over === 0, 'Should have zero overflow');
  assert.ok(result.empty === false, 'Should not be empty');
});

test('Exactly 4000 characters', () => {
  const longText = 'a'.repeat(4000);
  const result = voiceDraft('', longText, 4000);
  assert.ok(result.text === longText, 'Should handle exact limit');
  assert.ok(result.over === 0, 'Should have zero overflow at exact limit');
});

test('Combined overflow with emoji', () => {
  const emojiText = '😀'.repeat(2000); // Each emoji is 2 UTF16 units
  const result = voiceDraft('draft', emojiText, 4000);
  assert.ok(result.over === 6, 'Should count emoji as 2 UTF16 units each');
  assert.equal(result.text, 'draft\n' + emojiText);
});

test('Empty transcript', () => {
  const result = voiceDraft('Hello World', '', 4000);
  assert.ok(result.text === 'Hello World', 'Should return just draft when transcript is empty');
  assert.ok(result.over === 0, 'Should have zero overflow');
  assert.ok(result.empty === true, 'Should be empty when transcript is blank');
});

test('Empty draft', () => {
  const result = voiceDraft('', 'Hello World', 4000);
  assert.ok(result.text === 'Hello World', 'Should return just transcript when draft is empty');
  assert.ok(result.over === 0, 'Should have zero overflow');
  assert.ok(result.empty === false, 'Should not be empty when transcript has content');
});

test('Both empty', () => {
  const result = voiceDraft('', '', 4000);
  assert.ok(result.text === '', 'Should return empty string when both are empty');
  assert.ok(result.over === 0, 'Should have zero overflow');
  assert.ok(result.empty === true, 'Should be empty when both are blank');
});

test('CRLF normalization', () => {
  const result = voiceDraft('Hello\r\nWorld', 'Test\r\nCase', 4000);
  assert.ok(result.text === 'Hello\nWorld\nTest\nCase', 'Should normalize CRLF to LF');
  assert.ok(result.over === 0, 'Should have zero overflow after normalization');
});

test('invalid inputs return empty drafts', () => {
  for (const args of [[null, 'test'], ['test', undefined]]) {
    assert.deepEqual(voiceDraft(...args), { text: '', over: 0, empty: true });
  }
});
