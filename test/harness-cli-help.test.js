import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));

function invoke(cwd, ...args) {
  const result = spawnSync(process.execPath, [cli, 'harness', ...args], { cwd, input: '', encoding: 'utf8', timeout: 5000 });
  assert.ifError(result.error);
  return result;
}

test('harness help covers pack and capability commands without starting them', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-harness-help-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const overview = invoke(cwd);
  assert.equal(overview.status, 0, overview.stderr);
  assert.match(overview.stdout, /exoskill harness <command>/);
  assert.match(overview.stdout, /discover\s+Test/);
  assert.match(overview.stdout, /verify-blender/);
  assert.equal(invoke(cwd, 'help').stdout, overview.stdout);
  for (const command of ['add', 'hook', 'discover', 'install-video']) {
    const result = invoke(cwd, command, '--help');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`Usage: exoskill harness ${command}\\b`));
    assert.equal(invoke(cwd, 'help', command).stdout, result.stdout);
    assert.equal(invoke(cwd, command, '-h').stdout, result.stdout);
    assert.equal(result.stderr, '');
  }
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('harness rejects unknown commands and invalid arguments before running a tool', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-harness-usage-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const invalid = [
    [['bogus'], /Unknown harness command "bogus"/],
    [['help', 'bogus'], /Unknown harness command "bogus"/],
    [['bogus', '--help'], /Unknown harness command "bogus"/],
    [['add', 'code-reliability', 'extra'], /Unexpected argument "extra"/],
    [['install-video'], /Missing <pack-dir>/],
    [['import', 'url', '--args', '{}'], /Unknown option '--args'/],
    [['add', '--root'], /--root/],
  ];
  for (const [args, message] of invalid) {
    const result = invoke(cwd, ...args);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
    assert.match(result.stderr, /exoskill harness .*--help/);
  }
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('follow-up commands keep the selected workspace and host', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-harness-next-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "owner's project");
  const bin = path.join(base, 'bin');
  fs.mkdirSync(root);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(root, 'app.js'), 'export const answer = 42;\n');
  fs.symlinkSync(cli, path.join(bin, 'exoskill'));

  const runNext = (command) => {
    const result = spawnSync(command, {
      shell: true, cwd: base, encoding: 'utf8', env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH },
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const plan = invoke(base, 'plan', '--root', root, '--host', 'claude');
  assert.equal(plan.status, 0, plan.stderr);
  const configured = runNext(JSON.parse(plan.stdout).next);
  assert.equal(configured.capabilities.host, 'claude');
  assert.equal(fs.existsSync(configured.hooksFile), true);
  assert.equal(runNext(configured.next).state, 'pass');
  assert.equal(invoke(base, 'status', '--host', 'codex', '--root', root).status, 0);
  assert.equal(fs.existsSync(path.join(base, '.harnesses')), false);
});

test('unsupported pack hosts cannot write a pack or receipt', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-harness-host-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  for (const command of ['add', 'verify', 'status', 'hook']) {
    const result = invoke(cwd, command, '--host', 'misspelled');
    assert.equal(result.status, command === 'hook' ? 2 : 1, result.stderr);
    assert.match(result.stderr, /Unknown host/);
    assert.equal(result.stdout, '');
  }
  assert.deepEqual(fs.readdirSync(cwd), []);
});
