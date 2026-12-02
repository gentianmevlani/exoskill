import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));

test('shallow clones can reuse a cached proof but fresh proof requires the baseline commit', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-shallow-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const seed = path.join(temp, 'seed');
  const clone = path.join(temp, 'clone');
  fs.mkdirSync(seed);
  const env = { ...process.env, HOME: temp };
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const commit = (message) => git(seed, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', message);
  const verify = (cwd, ...flags) => {
    const result = spawnSync(process.execPath, [cli, 'verify', 'rate-limit@api', '--json', ...flags], { cwd, env, encoding: 'utf8' });
    assert.ifError(result.error);
    const [report] = JSON.parse(result.stdout);
    return { status: result.status, report };
  };

  git(seed, 'init', '-q');
  fs.writeFileSync(path.join(seed, 'package.json'), '{"type":"module"}');
  git(seed, 'add', 'package.json');
  commit('Before install');
  const baseline = git(seed, 'rev-parse', 'HEAD');
  execFileSync(process.execPath, [cli, 'add', 'rate-limit', '--on', 'api'], { cwd: seed, env, stdio: 'pipe' });
  const initial = verify(seed);
  assert.equal(initial.status, 0);
  assert.equal(initial.report.proof.baseline, baseline);
  git(seed, 'add', '.');
  commit('Install and verify limiter');
  git(temp, 'clone', '-q', '--depth=1', pathToFileURL(seed).href, clone);

  const cached = verify(clone);
  assert.equal(cached.status, 0);
  assert.deepEqual(cached.report.proof, initial.report.proof);
  const lockPath = path.join(clone, 'abilities.lock');
  const legacy = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  delete legacy.installs['rate-limit@api'].proof.baseline;
  const missing = verify(clone, '--prove');
  assert.equal(missing.status, 1);
  assert.equal(missing.report.proof.ok, false);
  assert.deepEqual(missing.report.proof.rows, []);
  assert.match(missing.report.proof.reason, new RegExp(baseline));
  assert.match(missing.report.proof.reason, /git fetch --unshallow/);

  fs.writeFileSync(lockPath, JSON.stringify(legacy));
  const stale = verify(clone);
  assert.equal(stale.status, 1);
  assert.equal(stale.report.proof.reason, missing.report.proof.reason);

  git(clone, 'fetch', '-q', '--unshallow');
  const restored = verify(clone);
  assert.equal(restored.status, 0, restored.report.problems.join('\n'));
  assert.equal(restored.report.proof.ok, true);
  assert.equal(restored.report.proof.baseline, baseline);
});
