// End-to-end test of the shipped `feature-flag` package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
function tmpRepo(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-feature-flag-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'feature-flag');
const BEHAVIORS = ['kill-switch-wins', 'allowlist-always-on', 'deterministic-bucketing', 'rollout-bounds-and-monotonic'];
const ID = 'feature-flag@checkout';
const FILE = 'src/checkout.feature-flag.js';

test('feature-flag: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    const r = code.add(e, { root, on: 'checkout' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /createHash\('sha256'\)/);
    assert.match(src, /BUCKETS = 10000/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['flags', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('feature-flag: one targeted mutation per behavior turns exactly that behavior red', () => {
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
    code.add(entry(), { root, on: 'checkout' });
    assert.deepEqual(failing(), []);

    // The kill switch no longer disables the flag.
    let undo = mutate('if (!f || !f.enabled) return false;', 'if (!f) return false;');
    assert.deepEqual(failing(), ['kill-switch-wins']);
    undo();

    // The allowlist is ignored.
    undo = mutate('if (f.allow.has(actorId)) return true;', '');
    assert.deepEqual(failing(), ['allowlist-always-on']);
    undo();

    // Bucketing is no longer salted by flag name.
    undo = mutate('`${flagName}:${actorId}`', '`${actorId}`');
    assert.deepEqual(failing(), ['deterministic-bucketing']);
    undo();

    // rolloutBps above 10000 is accepted at creation.
    undo = mutate('rolloutBps > BUCKETS', 'rolloutBps > BUCKETS * 2');
    assert.deepEqual(failing(), ['rollout-bounds-and-monotonic']);
    undo();

    assert.deepEqual(code.verify(root, ID).problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
