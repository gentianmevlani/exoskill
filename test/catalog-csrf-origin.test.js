// End-to-end test of the shipped `csrf-origin` package.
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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-csrf-origin-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'csrf-origin');
const BEHAVIORS = ['safe-methods-pass', 'rejects-cross-site', 'requires-valid-double-submit-token', 'rejects-forged-or-cross-session-token'];
const ID = 'csrf-origin@dashboard';
const FILE = 'src/dashboard.csrf-origin.js';

test('csrf-origin: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined);
    const r = code.add(e, { root, on: 'dashboard' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /TOKEN_HEADER = 'x-csrf-token'/);
    assert.match(src, /COOKIE_NAME = 'csrf-token'/);
    assert.match(src, /timingSafeEqual/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/);

    const checks = code.loadInstallChecks(code.loadInstall(root, ID));
    assert.deepEqual(checks.map((c) => [c.id, c.invariant, c.files, validateCheck(c).ok]), [['no-samesite-none-without-secure', 'no-samesite-none-without-secure', ['src/**/*.js'], true]]);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.findings, []);
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['guard', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('csrf-origin: breaking safe methods, cross-site, double-submit, or session binding turns exactly that behavior red; SameSite=None without Secure is flagged', () => {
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
    code.add(entry(), { root, on: 'dashboard', params: { header_name: 'x-xsrf-token', cookie_name: 'xsrf' } });
    assert.match(fs.readFileSync(file, 'utf8'), /TOKEN_HEADER = 'x-xsrf-token'/);
    assert.deepEqual(failing(), []);

    // Safe methods are no longer exempt.
    let undo = mutate('if (SAFE_METHODS.has(method)) return allow();', '');
    assert.deepEqual(failing(), ['safe-methods-pass']);
    undo();

    // Sec-Fetch-Site: cross-site is ignored (Origin check still catches foreign origins, but not the same-origin-header case).
    undo = mutate("if (site === 'cross-site') return deny('cross-site');", '');
    assert.deepEqual(failing(), ['rejects-cross-site']);
    undo();

    // Header token is no longer required to equal the cookie token.
    undo = mutate('if (!same(header, cookie)) return bad', 'if (false) return bad');
    assert.deepEqual(failing(), ['requires-valid-double-submit-token']);
    undo();

    // Tokens are no longer bound to the session id.
    undo = mutate('.update(String(sessionId))', ".update('')");
    assert.deepEqual(failing(), ['rejects-forged-or-cross-session-token']);
    undo();

    assert.deepEqual(code.verify(root, ID).problems, []);

    // SameSite=None without Secure is flagged; with Secure it is not.
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src/ok.js'), "export const c = 'sid=1; HttpOnly; SameSite=None; Secure';\n");
    fs.writeFileSync(path.join(root, 'src/login.js'), "export const c = `sid=1; HttpOnly; SameSite=None`;\n");
    const v = code.verify(root, ID);
    assert.equal(v.ok, false);
    assert.deepEqual(v.findings.map((f) => [f.file, f.check, f.invariant]), [['src/login.js', 'no-samesite-none-without-secure', 'no-samesite-none-without-secure']]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
