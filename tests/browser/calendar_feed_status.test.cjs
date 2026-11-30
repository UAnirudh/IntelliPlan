const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('Main_Project/templates/settings.html', 'utf8');
const start = source.indexOf('function calFeedRender(d) {');
const end = source.indexOf('\nfunction calFeedSay(', start);
assert.ok(start >= 0 && end > start);

test('calendar settings explain a skipped time and clear the warning after repair', () => {
  const elements = Object.fromEntries([
    'calFeedOn', 'calFeedOff', 'calFeedApple', 'calFeedGoogle', 'calFeedOutlook',
    'calFeedUrl', 'calFeedPrivate', 'calFeedLastCheck', 'calFeedIssue',
    'calFeedIssueText', 'calFeedIssueLink',
  ].map(id => [id, {hidden: false, textContent: '', value: ''}]));
  const context = {document: {getElementById: id => elements[id] || null}, Date, Number};
  vm.runInNewContext(source.slice(start, end) + '\nthis.render = calFeedRender;', context);
  const status = {active: true, detail: 'private', urls: {
    webcal: 'webcal://example.test/feed', google: 'https://example.test/google',
    outlook: 'https://example.test/outlook', https: 'https://example.test/feed',
  }};
  context.render({...status, issue: {code: 'invalid_local_time', date: '2026-03-08'}});
  assert.equal(elements.calFeedIssue.hidden, false);
  assert.equal(elements.calFeedIssueLink.hidden, false);
  assert.match(elements.calFeedIssueText.textContent, /2026-03-08.*clock change/);
  context.render({...status, issue: {code: 'invalid_schedule_time', date: '2026-03-09'}});
  assert.equal(elements.calFeedIssueLink.hidden, false);
  assert.match(elements.calFeedIssueText.textContent, /2026-03-09.*no readable start time/);
  context.render({...status, issue: {code: 'unavailable'}});
  assert.equal(elements.calFeedIssueLink.hidden, true);
  assert.match(elements.calFeedIssueText.textContent, /temporarily unavailable/);
  context.render({...status, issue: null});
  assert.equal(elements.calFeedIssue.hidden, true);
});
