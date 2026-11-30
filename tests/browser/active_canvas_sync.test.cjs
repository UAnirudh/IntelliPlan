const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
const apiStart = source.indexOf('  function api(path, options, onResponse) {');
const apiEnd = source.indexOf('\n  function status(', apiStart);
const loadStart = source.indexOf('  var assignmentChoices = [];');
const loadEnd = source.indexOf('\n  var requestedStudyDate', loadStart);
assert.ok(apiStart >= 0 && apiEnd > apiStart && loadStart >= 0 && loadEnd > loadStart);

async function load(sync, rows) {
  const status = { textContent: '' };
  const options = [];
  const select = { lastElementChild: {}, insertBefore(option) { options.push(option); }, addEventListener() {} };
  const context = {
    document: { body: { dataset: { userId: 'synthetic' } }, createElement() { return {}; } },
    fetch: async () => ({ ok: true, headers: { get: () => sync }, json: async () => rows }),
    $: id => id === 'ipaAssignmentSelect' ? select : status,
    paintCanvasTools() {}, paintInstructions() {},
  };
  vm.runInNewContext(source.slice(apiStart, apiEnd) + source.slice(loadStart, loadEnd) + '\nloadAssignments();', context);
  await new Promise(resolve => setImmediate(resolve));
  return { status: status.textContent, options };
}

test('incomplete Canvas sync warns while preserving available choices', async () => {
  const result = await load('incomplete', [{ title: 'Available work', course: 'Geometry' }]);
  assert.match(result.status, /Canvas assignments may be missing/);
  assert.equal(result.options[0].textContent, 'Available work · Geometry');
});

test('recovered sync shows normal picker status', async () => {
  const result = await load(null, [{ title: 'Recovered work' }]);
  assert.equal(result.status, 'Pick the work you want to focus on.');
});

test('unavailable Canvas checklist warns without hiding available work', async () => {
  const result = await load('checklist-unavailable', [{ title: 'Available work' }]);
  assert.match(result.status, /checklist status is unavailable/);
  assert.equal(result.options[0].textContent, 'Available work');
});

test('combined Canvas failure explains both limitations', async () => {
  const result = await load('incomplete-and-checklist', []);
  assert.match(result.status, /assignments may be missing/);
  assert.match(result.status, /checked-off work may appear/);
});
