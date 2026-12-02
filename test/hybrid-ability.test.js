import assert from 'node:assert/strict';
import test from 'node:test';
import { compileAbility, compileSkill, executeAbility } from '../src/abilities/hybrid.js';
import { checkCompactReply } from '../src/abilities/compact-check.js';
import { measureAudit, prepareWriting } from '../src/abilities/hybrid-operations.js';

const registry = {
  checkInput: { kind: 'input', run: (_, { input }) => input },
  evidence: { kind: 'deterministic', run: ({ input }) => ({ needsModel: !input.exact, exact: input.exact }) },
  reason: { kind: 'model', run: (_, { host }) => host() },
  verify: { kind: 'verify', run: ({ evidence, draft }) => ({ pass: Boolean(evidence.exact ?? draft), value: evidence.exact ?? draft }) },
  deliver: { kind: 'output', run: ({ check }) => check.pass ? check.value : null },
};
const spec = { version: 1, output: 'result', requirements: {
  outputConstraints: [{ id: 'result', operation: 'deliver', needs: ['check'] }],
  verification: [{ id: 'check', operation: 'verify', needs: ['evidence', 'draft'] }],
  reasoning: [{ id: 'draft', operation: 'reason', needs: ['evidence'], when: { step: 'evidence', field: 'needsModel', equals: true } }],
  deterministicOperations: [{ id: 'evidence', operation: 'evidence', needs: ['input'] }],
  inputConstraints: [{ id: 'input', operation: 'checkInput' }],
} };

test('compiler lowers requirements and skips model only when local evidence resolves output', async () => {
  const plan = compileSkill(spec, registry);
  assert.deepEqual(plan.modelIndependent, ['input', 'evidence']);
  assert.deepEqual(plan.steps.map(({ id }) => id), ['input', 'evidence', 'draft', 'check', 'result']);
  const local = await executeAbility(plan, registry, { exact: 'computed' }, () => assert.fail('unexpected model call'));
  assert.equal(local.value, 'computed');
  assert.equal(local.trace[2].status, 'skipped');
  assert.equal(local.trace[3].status, 'completed');
  assert.equal((await executeAbility(plan, registry, {}, () => 'reasoned')).value, 'reasoned');
});

test('compiler rejects cycles, undeclared operations, and incorrect operation kinds', () => {
  const step = { id: 'x', kind: 'input', operation: 'checkInput' };
  for (const [change, diagnostic] of [[{ deps: ['x'] }, /cycle/], [{ operation: 'shell' }, /invalid/], [{ kind: 'model' }, /invalid/]]) {
    assert.throws(() => compileAbility({ version: 1, output: 'x', steps: [{ ...step, ...change }] }, registry), diagnostic);
  }
});

test('independent branch runs before an earlier-listed model branch', () => {
  const plan = compileAbility({ version: 1, output: 'result', steps: [
    { id: 'reason', kind: 'model', operation: 'reason' },
    { id: 'input', kind: 'input', operation: 'checkInput' },
    { id: 'evidence', kind: 'deterministic', operation: 'evidence', deps: ['input'] },
    { id: 'result', kind: 'output', operation: 'deliver', deps: ['reason', 'evidence'] },
  ] }, registry);
  assert.deepEqual(plan.steps.map(({ id }) => id), ['input', 'evidence', 'reason', 'result']);
});

test('case-insensitive equivalence is opt-in and does not affect exact tokens or code', () => {
  const fence = '```sh\nnode check.js\n```';
  const source = 'cache is read only. use --DRY.\n' + fence;
  const draft = 'Cache is read only. use --DRY.\n' + fence;
  const contract = { source, draft, required: ['--DRY'], caseInsensitiveRequired: ['cache is read only'], maxWords: 10 };
  assert.ok(checkCompactReply(contract).pass);
  assert.equal(checkCompactReply({ ...contract, draft: draft.replace('--DRY', '--dry') }).pass, false);
  assert.equal(checkCompactReply({ ...contract, required: ['cache is read only'], caseInsensitiveRequired: [] }).pass, false);
  assert.equal(checkCompactReply({ ...contract, draft: draft.replace('check.js', 'check.JS') }).pass, false);
  assert.deepEqual(prepareWriting(contract).code, [fence]);
});

test('audit evidence uses measured geometry and retains the first minimum on ties', () => {
  const viewports = [{ width: 360, scrollWidth: 370, findings: [
    { code: 'target', selector: '#first', width: 20, height: 30, referenceSize: 44 },
    { code: 'target', selector: '#second', width: 30, height: 20, referenceSize: 44 },
  ] }];
  const q = (metric) => ({ width: 360, code: 'target', metric });
  assert.deepEqual(measureAudit({ viewports }, { min: q('minimum-area-selector'), overflow: q('overflow-pixels'), under: q('both-dimensions-under-reference') }),
    { min: '#first', overflow: 10, under: 2 });
});
