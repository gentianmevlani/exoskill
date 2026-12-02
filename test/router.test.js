import assert from 'node:assert/strict';
import test from 'node:test';
import { executePlan, parseRouterReply, routerPrompt, routerSample } from '../src/abilities/router.js';

const source = '=== FILE app.log\nERROR db down\nINFO ok\nERROR disk full\nWARN slow';
const count = (pattern) => ({ op: 'count', args: [pattern] });

test('router answers only when two different specs agree on a typed value', async () => {
  assert.deepEqual(await executePlan({ primary: count('^ERROR '), check: { op: 'matches', args: ['^ERROR\\b'] } }, source, 'integer'), { value: 2, op: 'count' });
  assert.match((await executePlan({ primary: count('^ERROR '), check: count('ERROR') }, source + '\nINFO no ERROR here', 'integer')).abstain, /disagree/);
  assert.match((await executePlan({ primary: count('^ERROR '), check: count('^ERROR ') }, source, 'integer')).abstain, /identical/);
  assert.match((await executePlan('model', source, 'integer')).abstain, /model/);
  assert.match((await executePlan({ primary: { op: 'shell', args: [] }, check: count('x') }, source, 'integer')).abstain, /invalid/);
  assert.match((await executePlan({ primary: { op: 'first', args: ['^(ERROR)'] }, check: { op: 'first', args: ['^(\\w+) db'] } }, source, 'integer')).abstain, /type/);
  assert.deepEqual(await executePlan({ primary: { op: 'list', args: ['^(\\w+) '] }, check: { op: 'list', args: ['^([A-Z]+)\\b'] } }, source, 'list'), { value: ['ERROR', 'INFO', 'WARN'], op: 'list' });
});

test('a catastrophic pattern times out instead of hanging', async () => {
  const evil = '=== FILE x\n' + 'a'.repeat(40) + '!';
  const result = await executePlan({ primary: count('^(a+)+$'), check: count('^(a|a)+$') }, evil, 'integer', { timeoutMs: 300 });
  assert.match(result.abstain, /timeout/);
});

test('router prompt carries a sample, not the whole input, and replies parse leniently', () => {
  const long = '=== FILE big.txt\n' + Array.from({ length: 500 }, (_, i) => `row ${i}`).join('\n');
  const sample = routerSample(long, [{ key: 'rows', ask: 'how many rows' }]);
  assert.match(sample, /big\.txt \(500 lines\)/);
  assert.doesNotMatch(sample, /row 499/);
  assert.match(routerPrompt([{ id: 't1', about: 'a file', questions: [{ key: 'rows', ask: 'how many rows', type: 'integer' }], sample }]), /## Task t1/);
  assert.deepEqual(parseRouterReply('```json\n{"t1":{"rows":"model"}}\n```'), { t1: { rows: 'model' } });
});
