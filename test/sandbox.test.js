import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCatalog, fetchPackage, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';

const noBox = code.sandboxImage().reason;
const skip = noBox ? `no sandbox: ${noBox}` : false;
const demo = path.join(PKG_ROOT, 'demo', 'undo-delete');
const skipDemo = skip || (!fs.existsSync(path.join(demo, 'node_modules', 'drizzle-orm')) && 'run npm install in demo/undo-delete');
// Trees mounted into the container must be visible to the Docker daemon; on macOS the OS temp dir often is not.
const TMP = path.join(PKG_ROOT, 'node_modules', '.cache', 'abilities-sandbox-test');
fs.mkdirSync(TMP, { recursive: true });
const sh = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8' });
function tmpRepo(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'ab-box-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}

// A package whose tests do what a hostile package would try. Each test passes only if the attempt is stopped.
const HOST_SECRET = path.join(os.homedir(), `.abilities-sandbox-probe-${process.pid}`);
const probe = {
  'probe/ability.yaml': `ability: probe\nversion: 1.0.0\nkind: code\nsummary: probes the sandbox\nparams:\n  name: { required: true }\nbehaviors:\n  - { id: no-repo-write, kind: preserves, says: cannot write into the repo }\n  - { id: no-host-read, kind: preserves, says: cannot read files outside the repo }\n  - { id: no-network, kind: preserves, says: has no network interface but loopback }\n  - { id: not-root, kind: preserves, says: does not run as root }\n`,
  'probe/verify/any/probe.test.js.tmpl': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
test('no-repo-write: writing into the repo fails', () => { assert.throws(() => fs.writeFileSync('package.json', 'owned')); });
test('no-host-read: a file in the host home directory is not visible', () => { assert.equal(fs.existsSync(${JSON.stringify(HOST_SECRET)}), false); });
test('no-network: only loopback', () => { assert.deepEqual(Object.keys(os.networkInterfaces()).filter((k) => k !== 'lo'), []); });
test('not-root: uid is not 0', () => { assert.notEqual(process.getuid(), 0); });
`,
};

test('sandbox: package tests cannot write the repo, read host files, reach the network, or run as root', { skip }, () => {
  const cat = tmpRepo(probe);
  const app = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  fs.writeFileSync(HOST_SECRET, 'secret');
  try {
    const entry = loadCatalog([{ dir: cat, origin: 'user' }]).find((e) => e.id === 'probe');
    code.add(entry, { root: app, on: 'x' });
    const boxed = code.verify(app, 'probe@x', { sandbox: true, doProve: true });
    assert.deepEqual(boxed.problems, [], boxed.testOutput);
    assert.match(boxed.tests, /^container \(/);
    assert.equal(fs.readFileSync(path.join(app, 'package.json'), 'utf8'), '{"type":"module"}\n');
    // The same tests on the host: the repo write and the host read both succeed, so those behaviors fail.
    const host = code.verify(app, 'probe@x', { sandbox: false });
    assert.equal(host.tests, 'host');
    const failed = host.behaviors.filter((b) => b.result === 'fail').map((b) => b.id);
    assert.ok(failed.includes('no-repo-write') && failed.includes('no-host-read'), JSON.stringify(host.behaviors));
  } finally { for (const d of [cat, app]) fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(HOST_SECRET, { force: true }); }
});

test('sandbox: a package from git runs in the container by default, and its tests do not run at all without one', { skip }, () => {
  const remote = tmpRepo(probe);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-home-'));
  const app = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  const saved = process.env.ABILITIES_SANDBOX_IMAGE;
  try {
    code.add(fetchPackage(`file://${remote}`, { home, sub: 'probe' }), { root: app, on: 'x' });
    const v = code.verify(app, 'probe@x');
    assert.deepEqual([v.ok, v.tests.startsWith('container')], [true, true], v.problems.join('\n'));
    assert.equal(code.readLock(app).installs['probe@x'].lastVerify.tests, 'container');

    process.env.ABILITIES_SANDBOX_IMAGE = 'abilities-no-such-image:none';
    const none = code.verify(app, 'probe@x');
    assert.equal(none.ok, false);
    assert.match(none.problems[0], /tests not run: probe@x comes from git[\s\S]*not present locally[\s\S]*--no-sandbox/);
    assert.ok(none.behaviors.every((b) => b.result === 'not-run'));
    assert.equal(code.verify(app, 'probe@x', { sandbox: false }).tests, 'host'); // the user's explicit choice
  } finally {
    if (saved === undefined) delete process.env.ABILITIES_SANDBOX_IMAGE; else process.env.ABILITIES_SANDBOX_IMAGE = saved;
    for (const d of [remote, home, app]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('sandbox: a real package (undo-delete on Drizzle + PGlite) verifies inside the container, proof included', { skip: skipDemo }, () => {
  const app = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'ab-box-app-')));
  fs.cpSync(path.join(demo, 'baseline'), app, { recursive: true });
  fs.symlinkSync(path.join(demo, 'node_modules'), path.join(app, 'node_modules'));
  sh(app, 'init', '-q'); sh(app, 'add', '-A'); sh(app, 'commit', '-qm', 'base');
  try {
    const entry = loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'undo-delete');
    code.add(entry, { root: app, on: 'records', params: { restore_policy: 'inline: owner only' } });
    for (const d of ['implementation', 'wiring']) fs.cpSync(path.join(demo, d), app, { recursive: true });
    const v = code.verify(app, 'undo-delete@records', { sandbox: true, doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.deepEqual(v.proof.rows.map((p) => [p.behavior, p.before, p.ok]), [['delete-hides', 'pass', true], ['restore-keeps-identity', 'fail', true], ['restore-authorized', 'fail', true], ['survives-restart', 'fail', true]]);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});
