import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyDraft } from '../src/abilities/verified-draft.js';
import { countLogEvidence, unwrapJsonFence } from '../src/abilities/draft-preparation.js';

test('passing draft never starts a repair', async () => {
  const draft = { value: 'correct' };
  const result = await verifyDraft({ draft, check: () => ({ pass: true }), repair: () => assert.fail('unexpected repair') });
  assert.deepEqual(result, { draft, accepted: true, receipts: [{ pass: true }] });
});

test('only one repair runs and its draft must pass separately', async () => {
  let calls = 0;
  const result = await verifyDraft({
    draft: 1,
    check: (value) => ({ pass: value === 3, value }),
    repair: ({ draft, receipt }) => { calls++; assert.equal(draft, receipt.value); return 2; },
  });
  assert.equal(calls, 1);
  assert.equal(result.accepted, false);
  assert.deepEqual(result.receipts.map((receipt) => receipt.value), [1, 2]);
});

test('verifier failure surfaces without asking the model to repair', async () => {
  await assert.rejects(verifyDraft({ draft: {}, check: () => { throw new Error('unavailable'); }, repair: () => assert.fail() }), /unavailable/);
});

test('local preparation can pass a draft with zero agent retries and also runs after a real retry', async () => {
  const check = (draft) => ({ pass: draft === '{"ok":true}' });
  const fenced = '```json\n{"ok":true}\n```';
  const local = await verifyDraft({ draft: fenced, prepare: unwrapJsonFence, check, repair: () => assert.fail('unexpected repair') });
  assert.equal(local.accepted, true);
  assert.equal(local.draft, '{"ok":true}');
  const retried = await verifyDraft({ draft: '{}', prepare: unwrapJsonFence, check, repair: () => fenced });
  assert.equal(retried.accepted, true);
  assert.deepEqual(retried.receipts, [{ pass: false }, { pass: true }]);
});

test('strips an isolated JSON fence while preserving prose, malformed JSON and multiple blocks', () => {
  assert.equal(unwrapJsonFence(' ~~~~JSON\r\n{"note":"```"}\r\n~~~~ '), '{"note":"```"}');
  for (const draft of ['prose\n```json\n{}\n```', '```json\n{bad}\n```', '```json\n{}\n~~~', '```json\n{}\n```\n```json\n{}\n```']) {
    assert.equal(unwrapJsonFence(draft), draft);
  }
});

test('counts final TAP summaries and package entries exactly and rejects incomplete evidence', () => {
  const passingTap = 'TAP version 13\n    # pass 99\n1..1\n# tests 3\n# suites 1\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 1.2\n';
  const browserTap = '1..2\n# tests 2\n# suites 0\n# pass 1\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 2\n';
  const packageInventory = JSON.stringify([{ path: 'src/test.js', size: 31 }, { path: 'src/test.js.map', size: 19 }]);
  const evidence = { passingTap, browserTap, packageInventory };
  assert.deepEqual(countLogEvidence(evidence), {
    fullSuiteTests: 3, fullSuitePassed: 2, fullSuiteSkipped: 1, browserSuiteTests: 2, browserSuiteFailed: 1,
    packedFiles: 2, packedJavaScriptFiles: 1, totalPackedFileBytes: 50,
  });
  assert.throws(() => countLogEvidence({ ...evidence, passingTap: passingTap + 'incomplete run\n' }), /missing final/);
  assert.throws(() => countLogEvidence({ ...evidence, browserTap: browserTap.replace('# fail 1', '# fail 0') }), /inconsistent/);
  assert.throws(() => countLogEvidence({ ...evidence, packageInventory: '[{"path":"x.js","size":-1}]' }), /nonnegative/);
});
