const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Exercise the same matching function used by both instructions and Canvas
// tools, with synthetic assignment records and no account or network access.
const source = fs.readFileSync(require.resolve('../../static/js/ip-active.js'), 'utf8');
const start = source.indexOf('  function linkedAssignment(block) {');
const end = source.indexOf('\n  function baseAssignmentInstructions(block)', start);
assert.ok(start >= 0 && end > start);

function match(block, choices) {
  const context = { assignmentChoices: choices };
  vm.runInNewContext(source.slice(start, end) + '\nthis.match = linkedAssignment;', context);
  return context.match(block);
}

test('scheduled stages resolve the parent Canvas assignment', () => {
  const canvas = { source: 'canvas', id: '11', title: 'Proof', course: 'Geometry', description: 'Explain the proof.' };
  assert.equal(match({ task_id: 'canvas:11::draft::steps:2', title: 'Proof', course: 'Geometry' }, [canvas]), canvas);
  assert.equal(match({ task_id: '11', title: 'Proof', course: 'Geometry' }, [canvas]), canvas);
});

test('matching does not attach a different source, title or course', () => {
  const canvas = { source: 'canvas', id: '11', title: 'Proof', course: 'Geometry' };
  assert.equal(match({ task_id: 'other:11::draft', title: 'Proof', course: 'Geometry' }, [canvas]), null);
  assert.equal(match({ task_id: 'canvas:11::draft', title: 'Other', course: 'Geometry' }, [canvas]), null);
  assert.equal(match({ task_id: 'canvas:11::draft', title: 'Proof', course: 'Algebra' }, [canvas]), null);
});

test('a specific stage match wins over its parent', () => {
  const parent = { source: 'canvas', id: '11', title: 'Proof', course: 'Geometry' };
  const stage = { source: 'canvas', id: '11::draft', title: 'Proof', course: 'Geometry' };
  assert.equal(match({ task_id: 'canvas:11::draft', title: 'Proof', course: 'Geometry' }, [parent, stage]), stage);
});

test('an ambiguous unqualified ID does not attach an arbitrary source', () => {
  const canvas = { source: 'canvas', id: '11', title: 'Proof', course: 'Geometry' };
  const manual = { source: 'manual', id: '11', title: 'Proof', course: 'Geometry' };
  assert.equal(match({ task_id: '11', title: 'Proof', course: 'Geometry' }, [manual, canvas]), null);
  assert.equal(match({ task_id: 'canvas:11', title: 'Proof', course: 'Geometry' }, [manual, canvas]), canvas);
});
