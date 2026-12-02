import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readLock, remove, writeLock } from '../src/abilities/code.js';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));
const emptyLock = { version: 1, installs: {} };

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-lock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'abilities.lock');
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
  return { root, file, run };
}

test('missing lock is empty; old records and extra metadata survive atomic replacement', (t) => {
  const { root, file } = project(t);
  assert.deepEqual(readLock(root), emptyLock);
  assert.ok(!fs.existsSync(file));
  const old = { installs: { 'legacy@api': { version: '0.1.0' } }, metadata: { keep: true } };
  fs.writeFileSync(file, JSON.stringify(old));
  fs.chmodSync(file, 0o600);
  const original = path.join(root, 'original');
  fs.linkSync(file, original);
  const updated = readLock(root);
  updated.installs['new@api'] = {};
  writeLock(root, updated);
  assert.deepEqual(readLock(root), updated);
  assert.deepEqual(JSON.parse(fs.readFileSync(original)), old);
  assert.equal(fs.statSync(file).mode & 0o777, fs.statSync(original).mode & 0o777);
});

test('invalid registry stops add and remove without changing project state', (t) => {
  const { root, file, run } = project(t);
  const dir = path.join(root, '.abilities', 'rate-limit@api');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'marker'), 'keep');
  for (const content of ['{broken', 'null', '{"installs":[]}', '{"installs":{"rate-limit@api":null}}', '{"version":2,"installs":{}}']) {
    fs.writeFileSync(file, content);
    for (const args of [['add', 'rate-limit', '--on', 'api'], ['remove', 'rate-limit@api']]) {
      const result = run(...args);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /abilities\.lock/);
      assert.ok(!result.stderr.includes(root));
      assert.equal(fs.readFileSync(file, 'utf8'), content);
      assert.equal(fs.readFileSync(path.join(dir, 'marker'), 'utf8'), 'keep');
      assert.ok(!fs.existsSync(path.join(root, 'src')));
    }
    assert.throws(() => writeLock(root, emptyLock), /abilities\.lock/);
  }
});

test('invalid replacement data and dangling links cannot reset the registry', (t) => {
  const { root, file } = project(t);
  fs.writeFileSync(file, JSON.stringify(emptyLock));
  assert.throws(() => writeLock(root, { installs: [] }), /Invalid abilities.lock format/);
  assert.deepEqual(readLock(root), emptyLock);
  fs.unlinkSync(file);
  fs.symlinkSync('missing-lock', file);
  assert.throws(() => readLock(root), /regular file/);
  assert.throws(() => writeLock(root, emptyLock), /regular file/);
  assert.equal(fs.readlinkSync(file), 'missing-lock');
});

test('failed atomic replacement leaves original and cleans up its temporary file', (t) => {
  const { root, file } = project(t);
  const existing = { version: 1, installs: { 'rate-limit@api': {} } };
  fs.writeFileSync(file, JSON.stringify(existing));
  const dir = path.join(root, '.abilities', 'rate-limit@api');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'original'), 'keep');
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file) throw Object.assign(new Error('test failure'), { code: 'EACCES' });
    return rename(from, to);
  });
  assert.throws(() => remove(root, 'rate-limit@api'), /Cannot save abilities\.lock \(EACCES\)/);
  assert.deepEqual(fs.readdirSync(root), ['.abilities', 'abilities.lock']);
  assert.equal(fs.readFileSync(path.join(dir, 'original'), 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(path.dirname(dir)), ['rate-limit@api']);
  assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(existing));
});

test('failed registry save preserves any new live directory during rollback', (t) => {
  const { root, file, run } = project(t);
  const id = 'rate-limit@api';
  assert.equal(run('add', 'rate-limit', '--on', 'api').status, 0);
  const dir = path.join(root, '.abilities', id);
  fs.writeFileSync(path.join(dir, 'old-marker'), 'old');
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file) {
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'replacement'), 'new');
      throw Object.assign(new Error('save failed'), { code: 'EACCES' });
    }
    return rename(from, to);
  });
  assert.throws(() => remove(root, id), /inspect.*\.removing-/i);
  assert.deepEqual(fs.readdirSync(dir), ['replacement']);
  const detached = fs.readdirSync(path.dirname(dir)).find((name) => name.startsWith('.removing-'));
  assert.equal(fs.readFileSync(path.join(path.dirname(dir), detached, 'old-marker'), 'utf8'), 'old');
});

test('failed removal keeps the install registered for retry', (t) => {
  const { root, file } = project(t);
  const lock = { version: 1, installs: { 'rate-limit@api': { version: '0.1.1' } } };
  fs.writeFileSync(file, JSON.stringify(lock));
  const dir = path.join(root, '.abilities', 'rate-limit@api');
  fs.mkdirSync(dir, { recursive: true });
  const original = fs.rmSync;
  t.mock.method(fs, 'rmSync', (target, options) => {
    if (path.dirname(target) === path.dirname(dir)) throw Object.assign(new Error('cannot remove test directory'), { code: 'EACCES' });
    return original(target, options);
  });
  fs.writeFileSync(path.join(dir, 'original'), 'keep');
  assert.throws(() => remove(root, 'rate-limit@api'), { code: 'EACCES' });
  assert.equal(fs.readFileSync(path.join(dir, 'original'), 'utf8'), 'keep');
  assert.deepEqual(readLock(root), lock);
});

for (const cleanupFails of [false, true]) {
  test(`concurrent install survives ${cleanupFails ? 'failed' : 'successful'} removal cleanup`, (t) => {
    const { root, run } = project(t);
    const id = 'rate-limit@api';
    assert.equal(run('add', 'rate-limit', '--on', 'api').status, 0);
    const dir = path.join(root, '.abilities', id);
    fs.writeFileSync(path.join(dir, 'old-marker'), 'old');
    const rm = fs.rmSync;
    let detached;
    t.mock.method(fs, 'rmSync', (target, options) => {
      if (path.dirname(target) === path.dirname(dir)) {
        detached = target;
        assert.equal(fs.existsSync(dir), false);
        const replacement = run('add', 'rate-limit', '--on', 'api', '--no-files');
        assert.equal(replacement.status, 0, replacement.stderr);
        fs.writeFileSync(path.join(dir, 'new-marker'), 'new');
        if (cleanupFails) throw Object.assign(new Error('cleanup failed'), { code: 'EACCES' });
      }
      return rm(target, options);
    });
    if (cleanupFails) {
      assert.throws(() => remove(root, id), /inspect.*\.removing-/i);
      assert.equal(fs.readFileSync(path.join(detached, 'old-marker'), 'utf8'), 'old');
    } else {
      remove(root, id);
      assert.equal(fs.existsSync(detached), false);
    }
    assert.deepEqual(readLock(root).installs[id].files, {});
    assert.equal(fs.readFileSync(path.join(dir, 'new-marker'), 'utf8'), 'new');
    assert.equal(fs.existsSync(path.join(dir, 'old-marker')), false);
  });
}

test('read-only registry allows inspection and stops installation before files are created', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, (t) => {
  const { root, file, run } = project(t);
  fs.writeFileSync(file, JSON.stringify(emptyLock), { mode: 0o400 });
  assert.deepEqual(readLock(root), emptyLock);
  const result = run('add', 'rate-limit', '--on', 'api');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cannot update abilities\.lock/);
  assert.deepEqual(fs.readdirSync(root), ['abilities.lock']);
  fs.chmodSync(file, 0);
  assert.throws(() => readLock(root), /Cannot read abilities\.lock/);
});
