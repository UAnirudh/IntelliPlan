'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { voiceDraft, studyCommand } = require('../src/study-assistant-voice');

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

test('studyCommand returns start for valid start commands', () => {
  assert.equal(studyCommand('Start my next study session'), 'start');
  assert.equal(studyCommand('start studying'), 'start');
  assert.equal(studyCommand('start a focus session'), 'start');
  assert.equal(studyCommand('  Start My Next Study Session! '), 'start');
  assert.equal(studyCommand('Plani start my next study session'), 'start');
});

test('studyCommand returns pause for valid pause commands', () => {
  assert.equal(studyCommand('pause my session'), 'pause');
  assert.equal(studyCommand('pause studying'), 'pause');
  assert.equal(studyCommand('  Pause Studying. '), 'pause');
});

test('studyCommand returns resume for valid resume commands', () => {
  assert.equal(studyCommand('resume the study session'), 'resume');
  assert.equal(studyCommand('resume studying'), 'resume');
  assert.equal(studyCommand('Resume My Study Session!'), 'resume');
});

test('studyCommand returns agenda for valid agenda commands', () => {
  assert.equal(studyCommand('show my schedule'), 'agenda');
  assert.equal(studyCommand('open agenda'), 'agenda');
  assert.equal(studyCommand('  Open Agenda. '), 'agenda');
});

test('studyCommand returns null for questions and negations', () => {
  assert.equal(studyCommand('Can I start studying?'), null);
  assert.equal(studyCommand('Do not start studying'), null);
  assert.equal(studyCommand('Never pause my session'), null);
  assert.equal(studyCommand('Why should I study?'), null);
});

test('studyCommand returns null for invalid inputs', () => {
  assert.equal(studyCommand(null), null);
  assert.equal(studyCommand(123), null);
  assert.equal(studyCommand(''), null);
  assert.equal(studyCommand('   '), null);
  assert.equal(studyCommand('Start studying\nPause studying'), null);
  assert.equal(studyCommand(' '.repeat(100) + 'start studying'), null);
});

test('studyCommand handles optional punctuation and casing', () => {
  assert.equal(studyCommand('START STUDYING.'), 'start');
  assert.equal(studyCommand('PAUSE MY SESSION!'), 'pause');
  assert.equal(studyCommand('Resume The Study Session?'), null);
});

test('only single whole study commands qualify', () => {
  assert.equal(studyCommand('Plani, please start my next session.'), 'start');
  assert.equal(studyCommand('Open my agenda, please!'), 'agenda');
  for (const text of ['Plan my essay', 'Start studying and pause studying', 'Pause\nstudying',
    'Start studying later', 'Pause my session?', 'Read this: open agenda']) {
    assert.equal(studyCommand(text), null);
  }
});
