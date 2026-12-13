'use strict';

const screenTutorQuestionLimit = 4000;
const screenTutorGuides = Object.freeze({
  question: 'Ask me one guiding question about my work so I can find the next step.',
  hint: 'Ask what I have tried, then offer one small hint about the next step.',
  strategy: 'Suggest a strategy for my problem and ask me to try its first step.',
  concept: 'Give me a direct conceptual explanation of the topic in my question or visible work. Explain the idea that helps me take the next step.',
  simpler: 'Explain the main idea in simpler words and a few short steps.',
  rephrase: 'Rephrase the main idea in a different way while keeping its meaning.',
  example: 'Show one short worked example using a different problem or material. Then ask how I would apply that idea to my work.',
  practice: 'Give me one similar practice question and wait for my attempt before giving the answer.',
});

function composeScreenTutorQuestion(draft, context) {
  return [draft.trim(), context.trim()].filter(Boolean).join('\n\n');
}

function buildScreenTutorPrompt(guide, draft, previous, inserted) {
  if (!Object.hasOwn(screenTutorGuides, guide)) return null;
  const original = inserted?.text === draft ? inserted.original : draft;
  const typed = Boolean(original.trim());
  const aboutReply = guide === 'simpler' || guide === 'rephrase' || (!typed && (guide === 'example' || guide === 'practice'));
  const pastQuestion = !typed || aboutReply ? (previous?.question || '').slice(0, 1500) : '';
  const excerpt = aboutReply ? (previous?.reply || '').slice(0, 1800) : '';
  const text = [screenTutorGuides[guide], typed ? 'My question:\n' + original : ''].filter(Boolean).join('\n\n');
  const context = [
    pastQuestion ? 'My previous question:\n' + pastQuestion : '',
    excerpt ? 'Excerpt from the previous explanation:\n' + excerpt : '',
  ].filter(Boolean).join('\n\n');
  if (composeScreenTutorQuestion(text, context).length > screenTutorQuestionLimit) return null;
  return { text, context, original, topic: typed ? original.trim() : pastQuestion };
}

if (typeof module === 'object') module.exports = { buildScreenTutorPrompt, composeScreenTutorQuestion };
