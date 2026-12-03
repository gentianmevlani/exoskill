// End-to-end test of the shipped `password-reset` package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';
import { validateCheck } from '../src/checks.js';

const sh = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
function tmpRepo(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-password-reset-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'password-reset');
const BEHAVIORS = ['valid-token-consumes', 'single-use', 'expires-after-ttl', 'hashed-at-rest'];
const ID = 'password-reset@auth';
const FILE = 'src/auth.password-reset.js';

test('password-reset: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined);
    const r = code.add(e, { root, on: 'auth' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /ttlMs = 900000/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/);

    const checks = code.loadInstallChecks(code.loadInstall(root, ID));
    assert.deepEqual(checks.map((c) => [c.id, c.invariant, c.files, validateCheck(c).ok]), [['constant-time-digest-compare', 'constant-time-digest-compare', [FILE], true]]);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.findings, []);
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['reset', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('password-reset: breaking single-use, TTL, hashing, or constant-time compare turns verify red', () => {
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
    code.add(entry(), { root, on: 'auth', params: { ttl_ms: 300000 } });
    assert.match(fs.readFileSync(file, 'utf8'), /ttlMs = 300000/);
    assert.deepEqual(failing(), []);

    // Do not mark consumed: token replay succeeds.
    let undo = mutate('if (record.used) {', 'if (false) {');
    assert.deepEqual(failing(), ['single-use']);
    undo();

    // Skip TTL check: expired tokens still consume.
    undo = mutate('if (t >= record.expiresAt) {', 'if (false) {');
    assert.deepEqual(failing(), ['expires-after-ttl']);
    undo();

    // Store raw secret alongside the record: hashed-at-rest fails.
    undo = mutate('used: false,', 'used: false, rawSecret: secret,');
    assert.deepEqual(failing(), ['hashed-at-rest']);
    undo();

    // Replace timingSafeEqual with string equality: behavior tests still pass, static check catches timing leak.
    undo = mutate('if (!timingSafeEqual(given, stored)) {', "if (given.toString('hex') !== stored.toString('hex')) {");
    const v = code.verify(root, ID);
    assert.equal(v.ok, false);
    assert.deepEqual(v.behaviors.filter((b) => b.result !== 'pass'), []);
    assert.deepEqual(v.findings.map((f) => [f.file, f.check, f.invariant]), [[FILE, 'constant-time-digest-compare', 'constant-time-digest-compare']]);
    undo();

    assert.deepEqual(code.verify(root, ID).problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
