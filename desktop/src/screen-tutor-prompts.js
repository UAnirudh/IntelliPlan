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

function composeScreenTutorQuestion(draft, context, instruction = '') {
  return [draft.trim(), context.trim(), instruction].filter(Boolean).join('\n\n');
}

function buildScreenTutorTurn(topic, reply, guide, previous, continued = false) {
  const practice = guide === 'practice' ||
    (continued && previous?.practice === true && topic === previous.question);

  return {
    question: (guide === 'practice' ? reply : topic).slice(0, 1500).replace(/[\uD800-\uDBFF]$/, ''),
    reply,
    practice,
    freshPractice: guide === 'practice'
  };
}

function buildScreenTutorPrompt(guide, draft, previous, inserted) {
  if (!Object.hasOwn(screenTutorGuides, guide)) return null;
  const original = inserted?.text === draft ? inserted.original : draft;
  const typed = Boolean(original.trim());
  const aboutReply = guide === 'simpler' || guide === 'rephrase' || (!typed && ['hint', 'example', 'practice'].includes(guide));
  const pastQuestion = !typed || aboutReply ? (previous?.question || '').slice(0, 1500) : '';
  const excerpt = aboutReply ? (previous?.reply || '').slice(0, 1800) : '';
  const text = [screenTutorGuides[guide], typed ? 'My question:\n' + original : ''].filter(Boolean).join('\n\n');
  const context = previous?.freshPractice && pastQuestion ? 'Practice question:\n' + pastQuestion : [
    pastQuestion ? 'My previous question:\n' + pastQuestion : '',
    excerpt ? 'Excerpt from the previous explanation:\n' + excerpt : '',
  ].filter(Boolean).join('\n\n');
  if (composeScreenTutorQuestion(text, context).length > screenTutorQuestionLimit) return null;
  return { text, context, original, guide, topic: typed ? original.trim() : pastQuestion };
}

function buildReasoningCheck(attempt, previous) {
  if (![attempt, previous?.question, previous?.reply].every(value => typeof value === 'string' && value.trim())) return null;
  const topic = previous.question;
  const text = 'Check my reasoning one step at a time. Point out the first issue or confirm what works. ' +
    'Ask one question to help me continue, then wait for me to try.\n\nMy attempt:\n' + attempt;
  const header = previous.freshPractice ? 'Practice question:\n' : 'Original question:\n' + topic + '\n\nPrevious explanation:\n';
  const room = screenTutorQuestionLimit - text.length - 2 - header.length;
  if (room < Math.min(80, previous.reply.length)) return null;
  const excerpt = previous.reply.length > room
    ? previous.reply.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, '') + '…' : previous.reply;
  return { text, context: header + excerpt, original: attempt, topic };
}

if (typeof module === 'object') module.exports = { buildScreenTutorTurn, buildScreenTutorPrompt, composeScreenTutorQuestion, buildReasoningCheck };
