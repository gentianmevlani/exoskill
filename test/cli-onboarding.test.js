import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));
const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function workspace(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-first-run-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd, env: { ...process.env, HOME: cwd }, encoding: 'utf8', input: '', timeout: 10000,
    });
    assert.ifError(result.error);
    return result;
  }
  return { cwd, run };
}

test('version and help resolve before any command runs', (t) => {
  const { cwd, run } = workspace(t);
  assert.equal(run('--version').stdout.trim(), version);
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /exoskill show rate-limit/);
  assert.equal(run().stdout, help.stdout);
  for (const name of ['add', 'remove', 'invoke', 'mcp']) {
    const result = run(name, '--help');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp('Usage: exoskill ' + name));
    assert.equal(run('help', name).stdout, result.stdout);
  }
  assert.equal(run('help', 'harness', 'verify').stdout, run('harness', 'verify', '-h').stdout);
  for (const args of [['ad'], ['help', 'ad'], ['add'], ['remove', 'rate-limit@api', 'extra'], ['invoke', 'abilities_verify_result']]) {
    const result = run(...args);
    assert.notEqual(result.status, 0, args.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /exoskill/);
  }
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('catalog inspection and preview explain code and agent tools without writing', (t) => {
  const { cwd, run } = workspace(t);
  const show = run('show', 'rate-limit');
  assert.equal(show.status, 0, show.stderr);
  assert.match(show.stdout, /name \(required\)/);
  assert.match(show.stdout, /--dry-run/);
  assert.match(run('show', 'search').stdout, /Requires: undo-delete@/);
  assert.match(run('show', 'taste').stdout, /--harness codex --dry-run/);
  const row = JSON.parse(run('show', 'rate-limit', '--json').stdout);
  assert.equal(row.kind, 'code');
  assert.equal(row.params.name.required, true);
  assert.notEqual(run('show', 'absent').status, 0);
  assert.match(run('add', 'rate-limit', '--on', 'api', '--dry-run').stdout, /src\/api\.rate-limit\.js/);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('empty and multiple installs yield parseable JSON and preserve single-upgrade shape', (t) => {
  const { run } = workspace(t);
  for (const cmd of ['upgrade', 'verify']) {
    const result = run(cmd, '--json');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), []);
  }
  for (const scope of ['api', 'login']) {
    const result = run('add', 'rate-limit', '--on', scope);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(JSON.parse(run('upgrade', 'rate-limit@api', '--json').stdout).upToDate, true);
  const results = JSON.parse(run('upgrade', '--json').stdout);
  assert.deepEqual(results.map(row => row.id), ['rate-limit@api', 'rate-limit@login']);
});
