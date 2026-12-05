// End-to-end test of the shipped `session-cookie` package.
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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-session-cookie-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'session-cookie');
const BEHAVIORS = ['stores-only-digests', 'enforces-idle-and-absolute-expiry', 'rotates-on-privilege-change', 'secure-cookie-attributes'];
const ID = 'session-cookie@dashboard';
const FILE = 'src/dashboard.session-cookie.js';

test('session-cookie: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined);
    const r = code.add(e, { root, on: 'dashboard' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /IDLE_MS = 30 \* 60 \* 1000/);
    assert.match(src, /ABSOLUTE_MS = 12 \* 60 \* 60 \* 1000/);
    assert.match(src, /COOKIE_NAME = 'session'/);
    assert.match(src, /performance\.now/);
    assert.doesNotMatch(src, /Date\.now/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/);

    const checks = code.loadInstallChecks(code.loadInstall(root, ID));
    assert.deepEqual(checks.map((c) => [c.id, c.invariant, c.files, validateCheck(c).ok]), [['no-raw-session-token-storage', 'no-raw-session-token-storage', ['src/**/*.js'], true]]);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.findings, [], 'the shipped store must not trip its own check');
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['store', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('session-cookie: breaking digest storage, absolute expiry, old-token invalidation, or Secure turns exactly that behavior red; raw-token keys are flagged', () => {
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
    code.add(entry(), { root, on: 'dashboard', params: { idle_minutes: 15, absolute_hours: 8, cookie_name: 'sid' } });
    const src = fs.readFileSync(file, 'utf8');
    assert.match(src, /IDLE_MS = 15 \* 60 \* 1000/);
    assert.match(src, /ABSOLUTE_MS = 8 \* 60 \* 60 \* 1000/);
    assert.match(src, /COOKIE_NAME = 'sid'/);
    assert.deepEqual(failing(), []);

    // The raw token becomes the storage key.
    let undo = mutate("crypto.createHash('sha256').update(Buffer.from(String(token), 'base64url')).digest('hex')", 'String(token)');
    assert.deepEqual(failing(), ['stores-only-digests']);
    undo();

    // The absolute lifetime is no longer enforced.
    undo = mutate('t - rec.createdAt >= absoluteMs ||', '');
    assert.deepEqual(failing(), ['enforces-idle-and-absolute-expiry']);
    undo();

    // The old token survives a rotate.
    undo = mutate('storage.delete(oldKey);', '');
    assert.deepEqual(failing(), ['rotates-on-privilege-change']);
    undo();

    // The cookie loses Secure.
    undo = mutate("'HttpOnly; Secure; SameSite=Lax; Path=/'", "'HttpOnly; SameSite=Lax; Path=/'");
    assert.deepEqual(failing(), ['secure-cookie-attributes']);
    undo();

    assert.deepEqual(code.verify(root, ID).problems, []);

    // Raw session tokens used as storage keys in the scoped modules are flagged; digested keys are not.
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src/ok.js'), 'export const save = (sessions, digest, user) => sessions.set(digest, user);\n');
    fs.writeFileSync(path.join(root, 'src/leaky.js'), 'export const save = (sessions, token, user) => sessions.set(token, user);\n');
    const v = code.verify(root, ID);
    assert.equal(v.ok, false);
    assert.deepEqual(v.findings.map((f) => [f.file, f.check, f.invariant]), [['src/leaky.js', 'no-raw-session-token-storage', 'no-raw-session-token-storage']]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
