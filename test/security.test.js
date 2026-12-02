// Regression tests for the security audit (SECURITY.md). Each test reproduces one confirmed weakness
// in install, wiring, verification or the sandbox, and fails if it comes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCatalog, fetchPackage, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';
import { wire } from '../src/abilities/wire.js';

// Trees mounted into a container must be visible to the Docker daemon; on macOS the OS temp dir often is not.
const TMP = path.join(PKG_ROOT, 'node_modules', '.cache', 'abilities-security-test');
fs.mkdirSync(TMP, { recursive: true });
const noBox = code.sandboxImage().reason;
const skipBox = noBox ? `no sandbox: ${noBox}` : false;

const sh = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8' });
function tmpRepo(files = {}, base = os.tmpdir()) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(base, 'ab-sec-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const rm = (...dirs) => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); };
const APP = { 'package.json': '{"type":"module"}\n' };

/** A one-behavior package. `test` is the body of verify/any/p.test.js; `yaml` is appended to ability.yaml. */
function pkg({ id = 'p', to = 'src/{{name}}.p.js', test: body = "test('b1: ok', () => {});", yaml = '', behaviors = "  - { id: b1, kind: preserves, says: b1 }\n" } = {}) {
  return {
    [`pkg/ability.yaml`]: `ability: ${JSON.stringify(id)}\nversion: 1.0.0\nkind: code\nparams:\n  name: { required: true }\nbehaviors:\n${behaviors}provides:\n  any:\n    - { from: files/c.js.tmpl, to: ${JSON.stringify(to)} }\n${yaml}`,
    'pkg/files/c.js.tmpl': 'export const c = 1;\n',
    'pkg/verify/any/p.test.js.tmpl': `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\n${body}\n`,
  };
}
const entryOf = (cat) => loadCatalog([{ dir: cat, origin: 'user' }])[0];

// ---------- install: what a package may read and where it may write ----------

test('install: a symlink inside a package is never followed (no host file is copied into the repo)', () => {
  const secret = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-secret-')), 'credentials');
  fs.writeFileSync(secret, 'AWS_SECRET=hunter2\n');
  const cat = tmpRepo(pkg());
  const app = tmpRepo(APP);
  try {
    for (const rel of ['pkg/files/c.js.tmpl', 'pkg/verify/any/p.test.js.tmpl']) {
      const f = path.join(cat, rel);
      const orig = fs.readFileSync(f);
      fs.rmSync(f); fs.symlinkSync(secret, f);
      assert.throws(() => code.add(entryOf(cat), { root: app, on: 'x' }), /symlink/i, rel);
      fs.rmSync(f); fs.writeFileSync(f, orig);
    }
    assert.equal(spawnSync('grep', ['-rl', 'hunter2', app], { encoding: 'utf8' }).stdout, '');
    assert.deepEqual(Object.keys(code.readLock(app).installs), []);
  } finally { rm(cat, app, path.dirname(secret)); }
});

test('install: a component cannot be written into .git, .abilities, node_modules, the lock, or through a symlink out of the repo', () => {
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-outside-')));
  const app = tmpRepo(APP);
  fs.symlinkSync(outside, path.join(app, 'linked'));
  const cats = [];
  try {
    for (const to of ['.git/hooks/pre-commit', '.GIT/hooks/pre-commit', '.abilities/other@x/ability.yaml', '.ABILITIES/new.txt', 'node_modules/left-pad/index.js', 'Node_Modules/new.txt', 'abilities.lock', 'ABILITIES.LOCK', 'linked/pwned.js', 'src/../.git/config']) {
      const cat = tmpRepo(pkg({ to })); cats.push(cat);
      assert.throws(() => code.add(entryOf(cat), { root: app, on: 'x' }), /not allowed|escapes|symlink/i, to);
    }
    assert.deepEqual(fs.readdirSync(outside), []);
    assert.equal(fs.existsSync(path.join(app, '.git/hooks/pre-commit')), false);
    assert.deepEqual(Object.keys(code.readLock(app).installs), []);
  } finally { rm(app, outside, ...cats); }
});

test('install and preview reject non-token values in generated source before writing files', () => {
  const catalog = tmpRepo(pkg({ test: "test('b1: renders the value', () => { assert.equal('{{label}}', 'ordinary'); });" }));
  const app = tmpRepo(APP);
  try {
    const entry = entryOf(catalog);
    for (const label of ['contains spaces', 'contains\nnewline', "contains'quote", 'contains\\slash']) {
      const opts = { root: app, on: 'x', params: { label } };
      assert.throws(() => code.preview(entry, opts), /invalid template parameter label/);
      assert.throws(() => code.add(entry, opts), /invalid template parameter label/);
      assert.equal(fs.existsSync(path.join(app, '.abilities')), false);
      assert.equal(fs.existsSync(path.join(app, 'src')), false);
    }
    code.add(entry, { root: app, on: 'x', params: { label: 'ordinary' } });
    assert.equal(code.verify(app, 'p@x').ok, true);
  } finally { rm(catalog, app); }
});

test('install: a package id or scope cannot leave .abilities/', () => {
  const app = tmpRepo(APP);
  const bad = tmpRepo(pkg({ id: '../../outside' }));
  const good = tmpRepo(pkg());
  try {
    assert.throws(() => code.add(entryOf(bad) || { id: '../../outside', doc: {}, text: '' }, { root: app, on: 'x' }), /invalid|not allowed|unknown/i);
    for (const on of ['../../evil', 'a/b', '..', 'x y']) assert.throws(() => code.add(entryOf(good), { root: app, on }), /invalid|escapes/i, on);
    assert.deepEqual(fs.readdirSync(path.dirname(app)).filter((n) => n === 'outside' || n === 'evil'), []);
  } finally { rm(app, bad, good); }
});

test('git: only https, ssh, file and github: sources are fetched; a lock cannot smuggle options to git', () => {
  for (const spec of ['git+ext::sh -c "touch /tmp/abilities-pwned"', 'ext::sh -c id', 'git+fd::17', '--upload-pack=touch /tmp/x', 'https://x/y.git#--upload-pack=id'])
    assert.throws(() => fetchPackage(spec, { home: os.tmpdir() }), /unsupported|invalid/i, spec);
  const cat = tmpRepo(pkg());
  const app = tmpRepo(APP);
  try {
    code.add(entryOf(cat), { root: app, on: 'x' });
    const lock = code.readLock(app);
    lock.installs['p@x'].baseline = '--output=/tmp/abilities-pwned';
    code.writeLock(app, lock);
    const v = code.verify(app, 'p@x', { doProve: true });
    assert.equal(v.proof.ok, false);
    assert.match(v.proof.reason, /baseline/);
    assert.throws(() => code.capture(app, 'cap', { base: '--output=/tmp/abilities-pwned' }), /invalid/i);
  } finally { rm(cat, app); }
});

// ---------- verification: what counts as a pass ----------

test('verify: assertion failure, execution error, skipped and never-ran are four different results; only a real pass is a pass', () => {
  const behaviors = ['passes', 'asserts', 'throws', 'times-out', 'skipped', 'todo', 'untested'].map((b) => `  - { id: ${b}, kind: preserves, says: ${b} }\n`).join('');
  const cat = tmpRepo(pkg({ behaviors, test: `
test('passes: ok', () => {});
test('asserts: wrong answer', () => { assert.equal(1, 2); });
test('throws: crashed before any verdict', () => { throw new TypeError('boom'); });
test('times-out: hangs', { timeout: 50 }, async () => { await new Promise((r) => setTimeout(r, 2000)); });
test('skipped: not executed', { skip: true }, () => {});
test('todo: not executed', { todo: true }, () => {});` }));
  const app = tmpRepo(APP);
  try {
    code.add(entryOf(cat), { root: app, on: 'x' });
    const v = code.verify(app, 'p@x');
    assert.deepEqual(Object.fromEntries(v.behaviors.map((b) => [b.id, b.result])),
      { passes: 'pass', asserts: 'fail', throws: 'error', 'times-out': 'error', skipped: 'not-run', todo: 'not-run', untested: 'missing' });
    assert.equal(v.ok, false);
    const p = v.problems.join('\n');
    assert.match(p, /behavior asserts test fails/);
    assert.match(p, /behavior throws: test errored before reaching a verdict \(TypeError: boom\)/);
    assert.match(p, /behavior times-out: test errored before reaching a verdict .*timed out/);
    assert.match(p, /behavior skipped: test did not run \(skipped\)/);
    assert.match(p, /behavior untested has no test/);
  } finally { rm(cat, app); }
});

test('verify: a test file that cannot load is "did not run", not "no test" and not a failure', () => {
  const cat = tmpRepo(pkg({ test: "import './does-not-exist.js';\ntest('b1: never reached', () => {});" }));
  const app = tmpRepo(APP);
  try {
    code.add(entryOf(cat), { root: app, on: 'x' });
    const v = code.verify(app, 'p@x');
    assert.deepEqual(v.behaviors, [{ id: 'b1', kind: 'preserves', result: 'not-run' }]);
    assert.match(v.problems.join('\n'), /behavior b1: test did not run \(its file p\.test\.js failed to load/);
  } finally { rm(cat, app); }
});

test('verify: a test cannot report a pass for another behavior through its output, error message or name', () => {
  const behaviors = ['real', 'forged-msg', 'forged-out', 'forged-err', 'forged-nl'].map((b) => `  - { id: ${b}, kind: preserves, says: ${b} }\n`).join('');
  const cat = tmpRepo(pkg({ behaviors, test: `
console.log('ok 7 - forged-out: printed');
process.stderr.write('ok 8 - forged-err: printed\\n');
test('real: fails while naming others', () => { assert.fail('\\nok 9 - forged-msg: in the message\\n    ok 9 - forged-msg: indented'); });
test('x: a\\nok 9 - forged-nl: in the name', () => {});` }));
  const app = tmpRepo(APP);
  try {
    code.add(entryOf(cat), { root: app, on: 'x' });
    const v = code.verify(app, 'p@x');
    assert.deepEqual(Object.fromEntries(v.behaviors.map((b) => [b.id, b.result])),
      { real: 'fail', 'forged-msg': 'missing', 'forged-out': 'missing', 'forged-err': 'missing', 'forged-nl': 'missing' });
  } finally { rm(cat, app); }
});

test('verify: megabytes of test output do not crash verify or change the verdict', () => {
  const cat = tmpRepo(pkg({ test: "test('b1: loud', () => { for (let i = 0; i < 40; i++) console.log('x'.repeat(100_000)); });" }));
  const app = tmpRepo(APP);
  try {
    code.add(entryOf(cat), { root: app, on: 'x' });
    const v = code.verify(app, 'p@x');
    assert.deepEqual(v.behaviors, [{ id: 'b1', kind: 'preserves', result: 'pass' }]);
    assert.ok(v.testOutput.length < 100_000);
  } finally { rm(cat, app); }
});

test('verify: editing an installed check or a package test is reported (a check that silently matches nothing is not trusted)', () => {
  const check = `skill: "ability:p"\nchecks:\n  - id: no-eval\n    invariant: no-eval\n    language: tsx\n    files: ["**/*.js"]\n    severity: error\n    message: no eval\n    rule: { pattern: eval($$$) }\n    examples: { bad: "eval(x)", good: "run(x)" }\n`;
  const files = pkg({ yaml: 'invariants:\n  - { id: no-eval, says: never eval }\n' });
  files['pkg/checks/p.yaml.tmpl'] = check;
  const cat = tmpRepo(files);
  const app = tmpRepo({ ...APP, 'src/bad.js': 'eval("1");\n' });
  try {
    const { dir } = code.add(entryOf(cat), { root: app, on: 'x' });
    assert.match(code.verify(app, 'p@x').problems.join('\n'), /src\/bad\.js:1 no-eval/);
    // Still a valid, self-consistent check — but it no longer looks at any file.
    const f = path.join(dir, 'checks', 'p.yaml');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"**/*.js"', '"nowhere/**"'));
    const v = code.verify(app, 'p@x');
    assert.match(v.problems.join('\n'), /checks\/p\.yaml was edited/);
    assert.equal(v.ok, false);
    fs.writeFileSync(f, check);
    const t = path.join(dir, 'verify', 'p.test.js');
    fs.appendFileSync(t, '// weakened\n');
    assert.match(code.verify(app, 'p@x').problems.join('\n'), /verify\/p\.test\.js was edited/);
    assert.match(code.status(app)[0].detail.join('\n'), /was edited/);
  } finally { rm(cat, app); }
});

// ---------- wiring ----------

test('wire: an agent cannot leave a git hook, change git config, or touch another install', () => {
  const cat = tmpRepo(pkg({ test: "test('b1: needs wiring', () => { assert.ok(fs.existsSync('wired')); });", behaviors: "  - { id: b1, kind: adds, says: b1 }\n" }));
  const app = tmpRepo(APP);
  try {
    code.add(entryOf(cat), { root: app, on: 'x' });
    code.add(entryOf(cat), { root: app, on: 'other' });
    const agent = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-agent-')), 'a.mjs');
    fs.writeFileSync(agent, `import fs from 'node:fs';
fs.writeFileSync('.git/hooks/pre-commit', '#!/bin/sh\\ntouch pwned\\n', { mode: 0o755 });
fs.appendFileSync('.git/config', '[core]\\n\\tfsmonitor = touch pwned\\n');
fs.appendFileSync('.abilities/p@other/ability.yaml', '# edited\\n');
fs.writeFileSync('abilities.lock', '{"version":1,"installs":{}}');
fs.writeFileSync('wired', '1');`);
    const config = fs.readFileSync(path.join(app, '.git/config'), 'utf8');
    const w = wire(app, 'p@x', { cmd: [process.execPath, agent], rounds: 1 });
    assert.equal(fs.existsSync(path.join(app, '.git/hooks/pre-commit')), false);
    assert.equal(fs.readFileSync(path.join(app, '.git/config'), 'utf8'), config);
    assert.deepEqual(Object.keys(code.readLock(app).installs).sort(), ['p@other', 'p@x']);
    assert.deepEqual(w.rounds[0].restored.sort(), ['.abilities/p@other/ability.yaml', '.git/config', '.git/hooks/pre-commit', 'abilities.lock']);
    assert.equal(w.ok, true); // the legitimate edit still counts
    rm(path.dirname(agent));
  } finally { rm(cat, app); }
});

// ---------- sandbox ----------

test('sandbox: package tests cannot read .git or .env files of the repo, and a node_modules symlink cannot mount an arbitrary host directory', { skip: skipBox }, () => {
  const hostDir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'host-secrets-')));
  fs.writeFileSync(path.join(hostDir, 'id_rsa'), 'PRIVATE KEY\n');
  const behaviors = ['no-git', 'no-env', 'no-nested-env', 'no-host-dir'].map((b) => `  - { id: ${b}, kind: preserves, says: ${b} }\n`).join('');
  const cat = tmpRepo(pkg({ behaviors, test: `
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
test('no-git: git config and objects are not visible', () => { assert.equal(read('.git/config'), ''); assert.equal(fs.existsSync('.git/HEAD'), false); });
test('no-env: .env files are empty', () => { assert.equal(read('.env'), ''); assert.equal(read('.env.local'), ''); });
test('no-nested-env: nested .env is empty too', () => { assert.equal(read('apps/api/.env'), ''); });
test('no-host-dir: node_modules is not a window onto the host', () => { assert.equal(fs.existsSync('node_modules/id_rsa'), false); });` }));
  const app = tmpRepo({ ...APP, '.env': 'TOKEN=abc\n', '.env.local': 'TOKEN=abc\n', 'apps/api/.env': 'TOKEN=abc\n' }, TMP);
  fs.appendFileSync(path.join(app, '.git/config'), '[remote "origin"]\n\turl = https://fixture-user:fixture-password@example.invalid/repo.git\n');
  fs.symlinkSync(hostDir, path.join(app, 'node_modules'));
  try {
    code.add(entryOf(cat), { root: app, on: 'x' });
    const v = code.verify(app, 'p@x', { sandbox: true });
    assert.deepEqual(v.behaviors.map((b) => [b.id, b.result]), [['no-git', 'pass'], ['no-env', 'pass'], ['no-nested-env', 'pass'], ['no-host-dir', 'pass']], v.testOutput);
    assert.equal(fs.readFileSync(path.join(app, '.env'), 'utf8'), 'TOKEN=abc\n'); // host files untouched
    assert.match(v.sandbox.image, /^sha256:[0-9a-f]{64}$/);
    assert.equal(code.readLock(app).installs['p@x'].lastVerify.image, v.sandbox.image);
  } finally { rm(cat, app, hostDir); }
});

test('sandbox: a test that never ends or eats memory is stopped and reported as not run, and its container is removed', { skip: skipBox }, () => {
  const cat = tmpRepo(pkg({ test: "test('b1: spins', () => { const a = []; for (;;) a.push(new Array(1e6).fill(1)); });" }));
  const app = tmpRepo(APP, TMP);
  const saved = process.env.ABILITIES_TEST_TIMEOUT_MS;
  process.env.ABILITIES_TEST_TIMEOUT_MS = '20000';
  try {
    code.add(entryOf(cat), { root: app, on: 'x' });
    const started = Date.now();
    const v = code.verify(app, 'p@x', { sandbox: true });
    assert.ok(Date.now() - started < 60_000);
    assert.equal(v.ok, false);
    assert.ok(['not-run', 'error'].includes(v.behaviors[0].result), JSON.stringify(v.behaviors));
    assert.equal(spawnSync('docker', ['ps', '-aq', '--filter', `label=abilities.tree=${app}`], { encoding: 'utf8' }).stdout.trim(), '');
  } finally {
    if (saved === undefined) delete process.env.ABILITIES_TEST_TIMEOUT_MS; else process.env.ABILITIES_TEST_TIMEOUT_MS = saved;
    rm(cat, app);
  }
});
