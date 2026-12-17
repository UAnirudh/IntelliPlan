'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildScreenTutorTurn, buildScreenTutorPrompt, composeScreenTutorQuestion, buildReasoningCheck } = require('../src/screen-tutor-prompts');

test('practice hints include the exercise once unless a new question is typed', () => {
  const turn = buildScreenTutorTurn('old', 'Solve y=4', 'practice');
  const prompt1 = buildScreenTutorPrompt('hint', '', turn);
  const prompt2 = buildScreenTutorPrompt('hint', 'my own question', turn);
  assert.strictEqual(prompt1.context, 'Practice question:\nSolve y=4', 'Prompt context should match practice question format');
  assert.strictEqual(prompt2.context, '', 'Prompt context should be empty for non-empty draft');
});

test('practice keeps Unicode intact and fits the reasoning check budget', () => {
  const longReply = 'a'.repeat(1499) + '😀' + 'x'.repeat(4000);
  const practiceTurn = buildScreenTutorTurn('old', longReply, 'practice');
  const reasoningCheck = buildReasoningCheck('test', practiceTurn);
  assert.strictEqual(practiceTurn.question.length, 1499, 'Question should contain exactly 1499 "a" characters');
  assert.ok(reasoningCheck.text.length + 2 + reasoningCheck.context.length <= 4000, 'Total length should not exceed 4000 characters');
  assert.ok(reasoningCheck.context.endsWith('…'), 'Context should end with ellipsis');
});

test('buildScreenTutorTurn - fresh practice', () => {
  const result = buildScreenTutorTurn('topic1', 'reply1', 'practice');
  assert.strictEqual(result.practice, true);
});

test('buildScreenTutorTurn - continued with matching topic', () => {
  const previous = { question: 'topic1', practice: true };
  const result = buildScreenTutorTurn('topic1', 'reply1', 'hint', previous, true);
  assert.strictEqual(result.practice, true);
  assert.strictEqual(result.freshPractice, false);
});

test('buildScreenTutorTurn - continued with different topic', () => {
  const previous = { question: 'topic1', practice: true };
  const result = buildScreenTutorTurn('topic2', 'reply1', 'hint', previous, true);
  assert.strictEqual(result.practice, false);
});

test('buildScreenTutorTurn - not continued with matching topic', () => {
  const previous = { question: 'topic1', practice: true };
  const result = buildScreenTutorTurn('topic1', 'reply1', 'hint', previous, false);
  assert.strictEqual(result.practice, false);
});

test('buildReasoningCheck returns null for empty attempt', () => {
  const result = buildReasoningCheck('', { question: 'Why?', reply: 'Try again.' }, 4000);
  assert.strictEqual(result, null);
});

test('buildReasoningCheck returns null for attempt too large', () => {
  const largeAttempt = 'x'.repeat(3990);
  const result = buildReasoningCheck(largeAttempt, { question: 'Why?', reply: 'Try again.' }, 4000);
  assert.strictEqual(result, null);
});

test('buildReasoningCheck processes small valid inputs correctly', () => {
  const attempt = 'small attempt';
  const previous = { question: 'what is this?', reply: 'this is a test' };
  const result = buildReasoningCheck(attempt, previous, 4000);

  assert.ok(result);
  assert.ok(result.text.endsWith(attempt));
  assert.strictEqual(result.original, attempt);
  assert.strictEqual(result.topic, previous.question);
  assert.ok(result.context.includes(previous.question));
  assert.ok(result.context.includes(previous.reply));
  assert.ok(composeScreenTutorQuestion(result.text, result.context).length <= 4000);
  assert.ok(result.context.isWellFormed());
  assert.ok(result.context.includes('\n\n'));
});

test('buildReasoningCheck handles emoji-rich large previous reply', () => {
  const attempt = 'test';
  const previous = {
    question: 'question',
    reply: '😀'.repeat(2500)
  };
  const result = buildReasoningCheck(attempt, previous, 4000);

  assert.ok(result);
  assert.ok(result.text.endsWith(attempt));
  assert.strictEqual(result.original, attempt);
  assert.strictEqual(result.topic, previous.question);
  assert.ok(result.context.includes(previous.question));
  assert.ok(composeScreenTutorQuestion(result.text, result.context).length <= 4000);
  assert.ok(result.context.isWellFormed());
  assert.ok(result.context.includes('\n\n'));
});

test('screen tutor guides express a question, hint, strategy, explanation, example and practice', () => {
  const prompts = new Map([
    ['question', /one guiding question/],
    ['hint', /one small hint/],
    ['strategy', /try its first step/],
    ['concept', /direct conceptual explanation/],
    ['simpler', /simpler words/],
    ['rephrase', /Rephrase the main idea/],
    ['example', /different problem or material/],
    ['practice', /wait for my attempt/],
  ]);
  for (const [kind, expected] of prompts) assert.match(buildScreenTutorPrompt(kind, '').text, expected);
  assert.equal(buildScreenTutorPrompt('toString', ''), null);
});

test('changing a guide preserves the authored question without accumulating generated text', () => {
  const original = 'What happens to the slope when x doubles?';
  const hint = buildScreenTutorPrompt('hint', original);
  const concept = buildScreenTutorPrompt('concept', hint.text, undefined, hint);
  assert.equal(concept.original, original);
  assert.match(concept.text, /My question:\nWhat happens to the slope when x doubles\?/);
  assert.doesNotMatch(concept.text, /one small hint/);
  const edited = original + '\nPlease keep the notation I used.';
  const custom = buildScreenTutorPrompt('example', edited, undefined, concept);
  assert.equal(custom.original, edited);
  assert.ok(custom.text.endsWith(edited));
});

test('follow-up prompts carry bounded, visibly labeled context and retain a separate authored draft', () => {
  const past = { question: 'Why does the line rise?', reply: 'It rises because the slope is positive.' };
  const simple = buildScreenTutorPrompt('simpler', '', past);
  assert.equal(simple.original, '');
  assert.doesNotMatch(simple.text, /previous question|previous explanation/);
  assert.match(simple.context, /My previous question:\nWhy does the line rise\?/);
  assert.match(simple.context, /Excerpt from the previous explanation:\nIt rises because the slope is positive/);
  const authored = 'Use fewer unfamiliar terms.';
  const rephrase = buildScreenTutorPrompt('rephrase', authored, past);
  assert.equal(rephrase.original, authored);
  assert.match(rephrase.text, /My question:\nUse fewer unfamiliar terms/);
  assert.match(rephrase.context, /Excerpt from the previous explanation/);
  assert.equal(composeScreenTutorQuestion(rephrase.text, ''), rephrase.text);
  assert.equal(composeScreenTutorQuestion('  ' + rephrase.text, '  ' + rephrase.context + '  '),
    rephrase.text + '\n\n' + rephrase.context);
  const bounded = buildScreenTutorPrompt('example', '', { question: 'q'.repeat(4000), reply: 'r'.repeat(6000) });
  assert.ok(composeScreenTutorQuestion(bounded.text, bounded.context).length < 4000);
  assert.equal(bounded.topic.length, 1500);
  assert.equal(buildScreenTutorPrompt('hint', 'x'.repeat(4000)), null);
});
