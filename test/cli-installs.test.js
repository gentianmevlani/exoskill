import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));

function project(t, scopes) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-targets-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, 'package.json'), '{"type":"module"}');
  const env = { ...process.env, HOME: cwd };
  const git = (...args) => execFileSync('git', args, { cwd, env, stdio: 'pipe' });
  git('init', '-q');
  git('add', 'package.json');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'baseline');
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd, env, encoding: 'utf8', input: '', timeout: 15000,
    });
    assert.ifError(result.error);
    return result;
  }
  function success(...args) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return result.stdout;
  }
  for (const scope of scopes) success('add', 'rate-limit', '--on', scope);
  return { run, success, lock: path.join(cwd, 'abilities.lock') };
}

test('all installed-ability commands accept a unique bare name', (t) => {
  const { success, lock } = project(t, ['api']);
  assert.match(success('bind', 'rate-limit'), /^rate-limit@api\n/);
  const [verified] = JSON.parse(success('verify', 'rate-limit', '--json'));
  assert.equal(verified.id, 'rate-limit@api');
  assert.equal(JSON.parse(success('upgrade', 'rate-limit', '--json')).id, verified.id);
  assert.match(success('wire', 'rate-limit', '--agent-cmd', 'node --version', '--rounds', '1'), /rate-limit@api/);
  assert.match(success('remove', 'rate-limit'), /removed rate-limit@api/);
  assert.deepEqual(JSON.parse(fs.readFileSync(lock)).installs, {});
});

test('ambiguous names list every scope and full IDs still resolve', (t) => {
  const { run, success, lock } = project(t, ['api', 'jobs']);
  const before = fs.readFileSync(lock, 'utf8');
  for (const cmd of ['verify', 'bind', 'wire', 'upgrade', 'remove']) {
    const args = cmd === 'wire' ? ['--agent-cmd', 'node --version'] : [];
    const result = run(cmd, 'rate-limit', ...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /multiple scopes.*rate-limit@api.*rate-limit@jobs/);
  }
  assert.equal(fs.readFileSync(lock, 'utf8'), before);
  success('remove', 'rate-limit@api');
  assert.equal(JSON.parse(success('upgrade', 'rate-limit', '--json')).id, 'rate-limit@jobs');
});

test('multi-target commands reject a missing install before acting on earlier targets', (t) => {
  const { run, lock } = project(t, ['api']);
  const state = JSON.parse(fs.readFileSync(lock));
  state.installs['rate-limit@api'].contractHash = 'outdated';
  fs.writeFileSync(lock, JSON.stringify(state));
  const before = fs.readFileSync(lock, 'utf8');
  for (const cmd of ['bind', 'verify', 'upgrade']) {
    const result = run(cmd, 'rate-limit@api', 'missing@api');
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /missing@api.*exoskill status/);
    assert.equal(fs.readFileSync(lock, 'utf8'), before);
  }
});
