// End-to-end test of the shipped `circuit-breaker` package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';

const sh = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
function tmpRepo(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-circuit-breaker-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'circuit-breaker');
const BEHAVIORS = ['opens-after-threshold', 'fails-fast-when-open', 'half-open-probe', 'probe-outcome-decides'];
const ID = 'circuit-breaker@billing';
const FILE = 'src/billing.circuit-breaker.js';

test('circuit-breaker: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined);
    const r = code.add(e, { root, on: 'billing' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /failureThreshold = 5/);
    assert.match(src, /resetTimeoutMs = 30000/);
    assert.match(src, /halfOpenMaxCalls = 1/);
    assert.doesNotMatch(src, /Date\.now/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['breaker', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('circuit-breaker: breaking the success reset, fail-fast, probe cap, or probe outcome turns exactly that behavior red', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  const file = path.join(root, FILE);
  const failing = () => code.verify(root, ID).behaviors.filter((b) => b.result !== 'pass').map((b) => b.id);
  const mutate = (from, to) => {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(src.includes(from), `component still contains: ${from}`);
    fs.writeFileSync(file, src.replace(from, to));
    return () => fs.writeFileSync(file, src);
  };
  try {
    code.add(entry(), { root, on: 'billing', params: { failure_threshold: 7 } });
    assert.match(fs.readFileSync(file, 'utf8'), /failureThreshold = 7/);
    assert.deepEqual(failing(), []);

    // A success while closed no longer resets the consecutive-failure count.
    let undo = mutate('failures = failed ? failures + 1 : 0;', 'failures = failed ? failures + 1 : failures;');
    assert.deepEqual(failing(), ['opens-after-threshold']);
    undo();

    // Open breaker lets calls through to the wrapped function.
    undo = mutate("if (s === 'open') throw new CircuitOpenError(name);", "if (s === 'open' && false) throw new CircuitOpenError(name);");
    assert.deepEqual(failing(), ['fails-fast-when-open']);
    undo();

    // Half-open admits one more concurrent probe than allowed.
    undo = mutate('if (probes >= halfOpenMaxCalls)', 'if (probes > halfOpenMaxCalls)');
    assert.deepEqual(failing(), ['half-open-probe']);
    undo();

    // A successful probe re-opens instead of closing.
    undo = mutate("failed ? transition('open') : transition('closed');", "transition('open');");
    assert.deepEqual(failing(), ['probe-outcome-decides']);
    undo();

    assert.deepEqual(code.verify(root, ID).problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
