import { test } from 'node:test';
import assert from 'node:assert/strict';
import { supportedRepository, buildScript } from '../src/capability/compiler.js';
import { expandArgv, validateArgs } from '../src/capability/argv-runtime.js';
import { ANALYZER_PIN, validateEvidence } from '../src/capability/source-analysis.js';

test('independent native projects use the same declarative adapter class', () => {
  const brotli = supportedRepository('https://github.com/google/brotli');
  const jq = supportedRepository('https://github.com/jqlang/jq');
  assert.equal(brotli.adapter, 'argv/v1');
  assert.equal(jq.adapter, brotli.adapter);
  assert.ok(buildScript(brotli).includes("'cmake'"));
  assert.ok(buildScript(jq).includes("'autoreconf'"));
  assert.throws(() => buildScript({ ...brotli, steps: [['curl', 'https://bad/install.sh']] }), /Unsupported/);
});

test('argument templates preserve jq expressions as one token and cannot select host commands', () => {
  const tool = supportedRepository('https://github.com/jqlang/jq').tools[0];
  const filter = '.items | map(.price) | add';
  const args = validateArgs(tool, { input: 'a.json', output: 'out.json', filter });
  assert.deepEqual(expandArgv(tool.argv, { ...args, input: '/input/source', output: '/output/result' }), ['-c', filter, '/input/source']);
  const text = '; $(touch /tmp/nope)';
  assert.deepEqual(expandArgv(['{filter}'], { filter: text }), [text]);
  assert.throws(() => expandArgv(['{missing}'], {}), /Unbound/);
  assert.throws(() => validateArgs(tool, { ...args, hostCommand: 'sh' }), /Unknown/);
});

test('Brotli quality defaults and bounds are enforced before execution', () => {
  const tool = supportedRepository('https://github.com/google/brotli').tools[0];
  assert.equal(validateArgs(tool, { input: 'a', output: 'b' }).quality, 5);
  for (const quality of [-1, 12, 1.5, '5', Infinity]) assert.throws(() => validateArgs(tool, { input: 'a', output: 'b', quality }));
  assert.throws(() => validateArgs(tool, JSON.parse('{"__proto__":{},"input":"a","output":"b"}')), /Unknown/);
});

const subject = 'a'.repeat(64);
const evidence = () => ({ schema: 'exo-skeleton.analysis-evidence/v1', producer: { name: 'exo-skeleton', version: ANALYZER_PIN.version }, subjectSha256: subject,
  elapsedMs: 4, status: 'completed', raw: { evidence_id: 'ev_fixture', normalized_result: { command: 'do-not-execute' } }, unknowns: [] });

test('optional artifact analysis evidence is artifact-bound and never promotes observations into authority', () => {
  const result = validateEvidence(evidence(), subject);
  assert.equal(result.authority, 'observation-only');
  assert.equal(result.epistemic, 'observed-output');
  assert.equal(result.command, undefined);
  assert.equal(result.evidenceId, 'ev_fixture');
  assert.throws(() => validateEvidence(evidence(), 'b'.repeat(64)), /does not match/);
  assert.throws(() => validateEvidence({ ...evidence(), producer: { name: 'exo-skeleton', version: 'latest' } }, subject), /Unreviewed/);
  assert.throws(() => validateEvidence({ ...evidence(), elapsedMs: -1 }, subject), /timing/);
  assert.throws(() => validateEvidence({ ...evidence(), raw: { subject: { digest: { sha256: 'b'.repeat(64) } } } }, subject), /different artifact/);
});

test('provider failures remain explicit, with time charged to analysis', () => {
  const result = validateEvidence({ ...evidence(), status: 'unavailable', elapsedMs: 1234, raw: null, unknowns: ['Native provider unavailable'] }, subject);
  assert.equal(result.status, 'unavailable');
  assert.equal(result.elapsedMs, 1234);
  assert.equal(result.evidenceId, null);
  assert.deepEqual(result.unknowns, ['Native provider unavailable']);
});

test('binary evidence preserves its own digest and source/image derivation', () => {
  const derived = { ...evidence(), subjectSha256: 'b'.repeat(64), sourceSha256: subject, derivation: { kind: 'compiled-from', sourceSha256: subject, imageId: 'sha256:' + 'c'.repeat(64) } };
  const result = validateEvidence(derived, subject);
  assert.equal(result.subjectSha256, 'b'.repeat(64));
  assert.equal(result.sourceSha256, subject);
  assert.throws(() => validateEvidence({ ...derived, derivation: null }, subject), /provenance/);
});
