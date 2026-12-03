// End-to-end test of the shipped `role-check` package: install into an empty repo, verify with the
// before-install proof, mutate the guard to prove each behavior fails individually, and verify its check.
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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-role-check-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'role-check');
const BEHAVIORS = ['admin-allowed', 'non-admin-refused', 'unauthenticated-refused', 'unknown-action-denied'];
const ID = 'role-check@projects';
const FILE = 'src/projects.role-check.js';

test('role-check: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined, 'stack-independent');
    const r = code.add(e, { root, on: 'projects' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /adminRole = 'admin'/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/, 'no unfilled template params');

    const checks = code.loadInstallChecks(code.loadInstall(root, ID));
    assert.deepEqual(checks.map((c) => [c.id, c.invariant, c.files, validateCheck(c).ok]), [['no-boolean-admin-flag', 'no-boolean-admin-flag', [FILE], true]]);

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

test('role-check: custom params set path and admin role', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const r = code.add(entry(), { root, on: 'billing', params: { component: 'lib/auth/billing-guard.js', admin_role: 'owner' } });
    assert.deepEqual(r.files, ['lib/auth/billing-guard.js']);
    assert.match(fs.readFileSync(path.join(root, 'lib/auth/billing-guard.js'), 'utf8'), /adminRole = 'owner'/);
    assert.deepEqual(code.verify(root, r.id, { doProve: true }).problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('role-check: breaking the guard turns verify red on the exact broken behavior or check', () => {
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
    code.add(entry(), { root, on: 'projects' });
    assert.deepEqual(failing(), []);

    // Allow any authenticated role to perform known actions.
    let undo = mutate('if (!matched) {', 'if (false) {');
    assert.deepEqual(failing(), ['non-admin-refused']);
    undo();

    // Treat unauthenticated callers as admin.
    undo = mutate('if (!callerRoles) {', 'if (false && !callerRoles) {');
    let undoFallback = mutate('const callerRoles = extractRoles(actor);', "const callerRoles = extractRoles(actor) ?? ['admin'];");
    assert.deepEqual(failing(), ['unauthenticated-refused']);
    undoFallback(); undo();

    // Default-allow unknown actions instead of default-deny.
    undo = mutate('if (!knownAction) {', 'if (false) {\n');
    let undoKnown = mutate('const allowedRoles = rules[action];', "const allowedRoles = rules[action] ?? ['admin'];");
    assert.ok(failing().includes('unknown-action-denied'));
    undoKnown(); undo();

    // Boolean admin flag triggers the static invariant check.
    undo = mutate('const matched = callerRoles.find((role) => allowedRoles.includes(role));', 'const matched = actor.isAdmin ? adminRole : callerRoles.find((role) => allowedRoles.includes(role));');
    const v = code.verify(root, ID);
    assert.equal(v.ok, false);
    assert.deepEqual(v.findings.map((f) => [f.file, f.check, f.invariant]), [[FILE, 'no-boolean-admin-flag', 'no-boolean-admin-flag']]);
    undo();

    assert.deepEqual(code.verify(root, ID).problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
