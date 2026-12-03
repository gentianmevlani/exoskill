// End-to-end test of the shipped `input-validation` package.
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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-input-validation-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'input-validation');
const BEHAVIORS = ['valid-input-passes', 'type-and-bounds-enforced', 'unknown-keys-rejected', 'prototype-pollution-blocked'];
const ID = 'input-validation@signup';
const FILE = 'src/signup.input-validation.js';

test('input-validation: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined);
    const r = code.add(e, { root, on: 'signup' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /maxStringLength = 1000/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/);

    const checks = code.loadInstallChecks(code.loadInstall(root, ID));
    assert.deepEqual(checks.map((c) => [c.id, c.invariant, c.files, validateCheck(c).ok]), [['no-dynamic-code-eval', 'no-dynamic-code-eval', [FILE], true]]);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.findings, []);
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['validator', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('input-validation: breaking unknown-key rejection, type bounds, prototype guard, or eval check turns verify red', () => {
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
    code.add(entry(), { root, on: 'signup', params: { max_string_length: 500 } });
    assert.match(fs.readFileSync(file, 'utf8'), /maxStringLength = 500/);
    assert.deepEqual(failing(), []);

    // Silently ignore unknown keys even in strict mode.
    let undo = mutate("if (!Object.hasOwn(shape, key)) {\n          if (unknown === 'reject') {", 'if (false) { if (false) {');
    assert.deepEqual(failing(), ['unknown-keys-rejected']);
    undo();

    // Skip length cap on strings.
    undo = mutate('if (next.length > max)', 'if (false)');
    assert.deepEqual(failing(), ['type-and-bounds-enforced']);
    undo();

    // Copy __proto__ onto output prototype in strip mode: prototype-pollution-blocked catches it.
    undo = mutate('if (FORBIDDEN_KEYS.has(key)) {', "if (key === '__proto__' && unknown === 'strip') Object.setPrototypeOf(out, input[key]); if (FORBIDDEN_KEYS.has(key)) {");
    assert.deepEqual(failing(), ['prototype-pollution-blocked']);
    undo();

    // Dynamic Function compilation triggers the static check.
    undo = mutate('const schemaKeys = Object.keys(shape).filter((k) => !FORBIDDEN_KEYS.has(k));', "const _compiled = new Function('x', 'return x'); const schemaKeys = Object.keys(shape).filter((k) => !FORBIDDEN_KEYS.has(k));");
    const v = code.verify(root, ID);
    assert.equal(v.ok, false);
    assert.deepEqual(v.findings.map((f) => [f.file, f.check, f.invariant]), [[FILE, 'no-dynamic-code-eval', 'no-dynamic-code-eval']]);
    undo();

    assert.deepEqual(code.verify(root, ID).problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
