const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('Main_Project/templates/settings.html', 'utf8');
const platforms = fs.readFileSync('static/js/calendar-subscription.js', 'utf8');
const start = source.indexOf('function calFeedRender(d) {');
const end = source.indexOf('\nfunction calFeedSay(', start);
assert.ok(start >= 0 && end > start);

const subscription = {active: true, detail: 'private', urls: {
  webcal: 'webcal://example.test/feed', google: 'https://example.test/google',
  outlook: 'https://example.test/outlook', https: 'https://example.test/feed',
}};

function calendarSettings(navigator) {
  const elements = Object.fromEntries([
    'calFeedOn', 'calFeedOff', 'calFeedApple', 'calFeedGoogle', 'calFeedOutlook',
    'calFeedUrl', 'calFeedPrivate', 'calFeedLastCheck', 'calFeedIssue',
    'calFeedIssueText', 'calFeedIssueLink',
  ].map(id => [id, {hidden: false, textContent: '', value: ''}]));
  elements.calFeedApple.removeAttribute = name => delete elements.calFeedApple[name];
  const context = {document: {getElementById: id => elements[id] || null}, navigator, Date, Number};
  vm.runInNewContext(platforms + source.slice(start, end) + '\nthis.render = calFeedRender;', context);
  return {context, elements};
}

test('calendar settings explain a skipped time and clear the warning after repair', () => {
  const {context, elements} = calendarSettings({platform: 'Win32'});
  const status = subscription;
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

test('calendar settings keep the feed copyable across platforms and enable the Apple link on Apple devices', () => {
  for (const [navigator, apple] of [
    [{userAgentData: {platform: 'Windows'}, platform: 'Win32'}, false],
    [{platform: 'Linux x86_64'}, false],
    [{userAgentData: {platform: 'macOS'}, platform: 'MacIntel'}, true],
    [{platform: 'MacIntel'}, true],
    [{platform: 'iPhone'}, true],
    [{platform: 'iPad'}, true],
  ]) {
    const {context, elements} = calendarSettings(navigator);
    context.render(subscription);
    assert.equal(elements.calFeedApple.hidden, !apple);
    assert.equal(elements.calFeedApple.href, apple ? subscription.urls.webcal : undefined);
    assert.equal(elements.calFeedUrl.value, subscription.urls.https);
  }
});

test('scheduler prepares the same private subscription and offers a device-appropriate next action', async () => {
  const scheduler = fs.readFileSync('Main_Project/templates/scheduler.html', 'utf8');
  const start = scheduler.indexOf('async function prepareAppleCalendar() {');
  const end = scheduler.indexOf('\n}', start) + 2;
  assert.ok(start >= 0 && end > start);
  for (const [platform, apple] of [['Win32', false], ['iPhone', true]]) {
    const elements = {
      appleCalendarSetup: {disabled: false},
      calExportStatus: {},
      appleCalendarLink: {
        hidden: true,
        replaceChildren(...elements) { this.children = elements; },
        prepend(element) { this.children.unshift(element); },
      },
    };
    let focused;
    const context = {
      navigator: {platform},
      URL,
      document: {
        getElementById: id => elements[id],
        createElement: () => ({focus() { focused = this; }}),
      },
      fetch: async (url, request) => {
        assert.equal(url, '/api/calendar/feed');
        assert.deepEqual(JSON.parse(request.body), {detail: 'private', create_only: true});
        return {ok: true, json: async () => subscription};
      },
    };
    vm.runInNewContext(platforms + scheduler.slice(start, end), context);
    await context.prepareAppleCalendar();
    const links = elements.appleCalendarLink.children.map(link => link.href);
    assert.deepEqual(links, apple
      ? [subscription.urls.webcal, '/settings#calendarFeedCard']
      : ['/settings#calendarFeedCard']);
    assert.equal(elements.appleCalendarLink.hidden, false);
    assert.equal(focused.href, links[0]);
    assert.match(elements.calExportStatus.textContent, apple ? /Choose iCloud/ : /copy the link in Settings/);
  }
});
