const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../../static/js/ip-active.js'), 'utf8');
const start = source.indexOf('  function resourceAddress(value) {');
const end = source.indexOf('\n  function canvasLink()', start);
assert.ok(start >= 0 && end > start);

function check(candidate, instructions) {
  const elements = {
    ipaResourceUrl: {value: candidate},
    ipaResourceResult: {hidden: true, textContent: ''},
  };
  const context = {
    URL, $: id => elements[id], IPA: {plan: {}},
    assignmentInstructions: () => instructions,
    canvasLink: () => null,
  };
  vm.runInNewContext(source.slice(start, end) + '\nthis.check = checkResource;', context);
  context.check({preventDefault() {}});
  assert.equal(elements.ipaResourceResult.hidden, false);
  return elements.ipaResourceResult.textContent;
}

test('resource checks compare the full assigned URL', () => {
  const assigned = 'https://school.example/read?id=assigned#chapter-1';
  const instructions = `Read ${assigned}.`;
  assert.match(check(assigned, instructions), /appears in the instructions/);
  assert.match(check('https://school.example/read?id=different#chapter-1', instructions), /not listed/);
  assert.match(check('https://school.example/read?id=assigned#chapter-2', instructions), /not listed/);
  assert.match(check('https://school.example/read', instructions), /not listed/);
});

test('resource checks refuse unsafe addresses', () => {
  assert.match(check('http://school.example/read', ''), /secure https/);
  assert.match(check('https://user:password@school.example/read', ''), /secure https/);
});


test('a listed URL ending in punctuation can still match exactly', () => {
  const assigned = 'https://school.example/read/section(1)';
  assert.match(check(assigned, `Linked resources:\n${assigned}\n`), /appears in the instructions/);
  assert.match(check('https://school.example/read/section(2)', `Linked resources:\n${assigned}\n`), /not listed/);
});
