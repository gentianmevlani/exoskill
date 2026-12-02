import assert from 'node:assert/strict';
import test from 'node:test';
import { checkConsistency } from '../src/abilities/consistency.js';

const contract = {
  keys: ['risk', 'path', 'blocked', 'count'],
  fields: { risk: { type: { enum: ['leak', 'none'] } }, path: { type: 'token' }, blocked: { type: 'boolean' }, count: { type: 'integer' } },
  source: '120  .env\n900  src/index.js\nWARN only',
  computed: { count: 2 },
  rules: [
    { when: { risk: ['leak'] }, require: { blocked: [true] }, why: 'leaks block' },
    { when: { risk: ['leak'] }, forbid: { path: ['none'] }, why: 'leak names a file' },
    { when: { risk: ['leak'] }, pattern: { path: String.raw`(^|/)\.env$` }, why: 'secret-bearing file' },
    { evidence: String.raw`^\d+  {path}$`, why: 'listed file' },
    { when: { risk: ['none'] }, absent: String.raw`^\d+  \.env$`, why: '.env listed contradicts none' },
    { evidence: String.raw`{unrequested}`, why: 'skipped: field not requested' },
  ],
};

test('rules check consistency, support and contradiction without an answer key', () => {
  assert.equal(checkConsistency(contract, { risk: 'leak', path: '.env', blocked: true, count: 2 }).pass, true);
  const codes = (value) => checkConsistency(contract, value).violations.map(({ code }) => code);
  assert.deepEqual(codes({ risk: 'leak', path: '.env', blocked: false, count: 2 }), ['inconsistent']);
  assert.deepEqual(codes({ risk: 'leak', path: 'src/index.js', blocked: true, count: 2 }), ['inconsistent']);
  assert.deepEqual(codes({ risk: 'none', path: 'none', blocked: false, count: 2 }), ['contradicted']);
  assert.deepEqual(codes({ risk: 'leak', path: 'WARN', blocked: true, count: 2 }), ['inconsistent', 'unsupported']);
  assert.deepEqual(codes({ risk: 'leak', path: '.env', blocked: true, count: 3 }), ['computed-mismatch']);
  const result = checkConsistency(contract, { risk: 'leak', path: '.env', blocked: false, count: 2 });
  assert.deepEqual(result.failed, ['risk', 'blocked'], 'a correct computed key is never sent for repair');
});
