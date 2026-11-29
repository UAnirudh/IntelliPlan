const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('a saved session warns when its plan could not be updated', () => {
  const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
  const start = source.indexOf("      var learned = $('ipaLearned');");
  const end = source.indexOf("      $('ipaEmpty').hidden = false;", start);
  assert.ok(start >= 0 && end > start);
  const learned = {hidden: true, textContent: ''};
  const context = {$: () => learned, data: {plan_update: 'unavailable'}};
  vm.runInNewContext(source.slice(start, end), context);
  assert.equal(learned.hidden, false);
  assert.match(learned.textContent, /Session saved.*plan could not be updated/);
});
