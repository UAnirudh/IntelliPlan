const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
const start = source.indexOf('  function baseAssignmentInstructions(block) {');
const end = source.indexOf('\n  function paintInstructions()', start);
assert.ok(start >= 0 && end > start);

function instructions(row, block = {}) {
  const context = { linkedAssignment: () => row, resourceAddress: value => {
    try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; }
    catch (_) { return null; }
  }, URL };
  vm.runInNewContext(source.slice(start, end) + '\nthis.render = assignmentInstructions; this.base = baseAssignmentInstructions;', context);
  return { display: context.render(block), base: context.base(block) };
}

test('Canvas resource links appear alongside plain-text instructions', () => {
  const row = { source: 'canvas', description: 'Read the worksheet.',
    resource_links: ['https://school.example/worksheet?signature=synthetic', 'javascript:alert(1)'] };
  const result = instructions(row);
  const text = result.display;
  assert.equal(result.base, 'Read the worksheet.');
  assert.match(text, /^Read the worksheet\.\nLinked resources:/);
  assert.match(text, /https:\/\/school\.example\/worksheet\?signature=synthetic/);
  assert.doesNotMatch(text, /javascript:/);
});

test('non-Canvas assignment links are not pulled from other sources', () => {
  assert.equal(instructions({ source: 'manual', description: 'Personal notes',
    resource_links: ['https://example.test/unexpected'] }).display, 'Personal notes');
});

test('long instructions do not hide or truncate resource links', () => {
  const link = 'https://school.example/worksheet?signature=' + 'x'.repeat(800);
  const text = instructions({ source: 'canvas', description: 'a'.repeat(12010), resource_links: [link] }).display;
  assert.equal(text, 'a'.repeat(12000) + '\nLinked resources:\n' + link);
});

test('resource links stay whole and bounded even for unexpected client data', () => {
  const first = 'https://school.example/' + 'x'.repeat(3000);
  const second = 'https://school.example/' + 'y'.repeat(1000);
  const text = instructions({ source: 'canvas', resource_links: [first, second] }).display;
  assert.equal(text, 'Linked resources:\n' + first);
});
