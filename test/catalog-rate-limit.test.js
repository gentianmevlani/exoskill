// End-to-end test of the shipped `rate-limit` package: install into an empty repo, verify with the
// before-install proof, then break the component and watch verify go red on the right behavior.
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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-rate-limit-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'rate-limit');
const BEHAVIORS = ['under-limit-passes', 'over-limit-refused', 'recovers-after-window', 'per-key'];
const FILE = 'src/api.rate-limit.js';

test('rate-limit: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined, 'stack-independent');
    const r = code.add(e, { root, on: 'api' });
    assert.equal(r.id, 'rate-limit@api');
    assert.deepEqual(r.files, [FILE]);
    assert.equal(r.stack, 'any');
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /limit = 60, windowMs = 60000/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/, 'no unfilled template params');

    const v = code.verify(root, r.id, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['limiter', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('rate-limit: params set the path and the defaults', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const r = code.add(entry(), { root, on: 'login', params: { component: 'lib/limits/login.js', limit: 5, window_ms: 900000 } });
    assert.deepEqual(r.files, ['lib/limits/login.js']);
    assert.match(fs.readFileSync(path.join(root, 'lib/limits/login.js'), 'utf8'), /limit = 5, windowMs = 900000/);
    assert.deepEqual(code.verify(root, r.id, { doProve: true }).problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('rate-limit: a broken limiter turns verify red on the behavior it broke', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  const file = path.join(root, FILE);
  const failing = () => code.verify(root, 'rate-limit@api').behaviors.filter((b) => b.result !== 'pass').map((b) => b.id);
  const mutate = (from, to) => {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(src.includes(from), `component still contains: ${from}`);
    fs.writeFileSync(file, src.replace(from, to));
    return () => fs.writeFileSync(file, src);
  };
  try {
    code.add(entry(), { root, on: 'api' });
    assert.deepEqual(failing(), []);

    // Always allow.
    let undo = mutate('if (hits.length >= limit) {', 'if (false) {');
    const v = code.verify(root, 'rate-limit@api');
    assert.equal(v.ok, false);
    assert.ok(v.problems.includes('behavior over-limit-refused test fails'), v.problems.join('\n'));
    assert.equal(v.behaviors.find((b) => b.id === 'under-limit-passes').result, 'pass');
    undo();

    // One budget shared by every caller.
    undo = mutate('const k = keyOf(key);', "const k = (keyOf(key), 'everyone');");
    assert.deepEqual(failing(), ['per-key']);
    undo();

    // Never forgets: old requests stay in the window forever.
    undo = mutate('while (i < hits.length && hits[i] <= t - windowMs) i++;', '');
    assert.deepEqual(failing(), ['recovers-after-window']);
    undo();

    // Refused requests are counted, so hammering extends the wait.
    undo = mutate('store.set(k, hits); // a refused', 'store.set(k, [...hits, t]); // a refused');
    assert.ok(failing().includes('over-limit-refused'));
    undo();

    // The limiter is gone: the symbol anchor drifts.
    undo = mutate('export function createRateLimiter(', 'function createRateLimiter(');
    assert.ok(code.verify(root, 'rate-limit@api').problems.some((p) => /drift: anchor limiter/.test(p)));
    undo();
    assert.deepEqual(code.verify(root, 'rate-limit@api').problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
