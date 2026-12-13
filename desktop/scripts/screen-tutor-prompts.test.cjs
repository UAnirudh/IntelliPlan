'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildScreenTutorPrompt, composeScreenTutorQuestion } = require('../src/screen-tutor-prompts');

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
