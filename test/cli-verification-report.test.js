import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));

function project(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-report-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  function run(program, args, env = {}) {
    const result = spawnSync(program, args, {
      cwd, env: { ...process.env, HOME: cwd, GITHUB_ACTIONS: 'false', ...env },
      encoding: 'utf8', timeout: 10000,
    });
    assert.ifError(result.error);
    return result;
  }
  fs.writeFileSync(path.join(cwd, 'package.json'), '{"type":"module"}');
  for (const args of [['init', '-q'], ['add', 'package.json'], [
    '-c', 'user.email=fixture@example.invalid', '-c', 'user.name=fixture', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline',
  ]]) assert.equal(run('git', args).status, 0);
  return { cwd, exo: (args, env) => run(process.execPath, [cli, ...args], env) };
}

test('reports distinguish successful checks, current drift and missing metadata without rerunning tests for status', (t) => {
  const { cwd, exo } = project(t);
  for (const scope of ['api', 'login']) assert.equal(exo(['add', 'rate-limit', '--on', scope]).status, 0);
  const id = 'rate-limit@api';
  const success = exo(['verify', id]);
  assert.equal(success.status, 0, success.stderr);
  const count = JSON.parse(exo(['show', 'rate-limit', '--json']).stdout).behaviors.length;
  assert.match(success.stdout, /^PASS  rate-limit@api\n/);
  assert.ok(success.stdout.includes(`${count}/${count} behaviors passed`));
  assert.doesNotMatch(success.stdout, /under-limit-passes/);
  const verbose = exo(['verify', id, '--verbose', '--json']);
  assert.equal(JSON.parse(verbose.stdout)[0].state, 'pass');
  assert.match(verbose.stderr, /PASS\s+under-limit-passes/);
  const lockPath = path.join(cwd, 'abilities.lock');
  const lock = fs.readFileSync(lockPath, 'utf8');
  const status = exo(['status', id]);
  assert.equal(status.status, 0);
  assert.match(status.stdout, /Last verification:/);
  assert.doesNotMatch(status.stdout, /Agent tools|rate-limit@login/);
  const legacy = JSON.parse(lock);
  delete legacy.installs[id].proof.baseline;
  fs.writeFileSync(lockPath, JSON.stringify(legacy));
  assert.equal(JSON.parse(exo(['status', id, '--json']).stdout).code[0].state, 'unverified');
  fs.writeFileSync(lockPath, lock);
  const overrides = path.join(cwd, '.abilities', id, 'overrides.yaml');
  fs.writeFileSync(overrides, 'disable: [\n');
  const invalid = exo(['verify', id]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Invalid .*overrides.yaml at line \d+/);
  fs.unlinkSync(overrides);
  const contract = path.join(cwd, '.abilities', id, 'ability.yaml');
  fs.appendFileSync(contract, '\n# edit\n');
  const drift = exo(['status', id, '--json']);
  assert.equal(drift.status, 1);
  assert.equal(JSON.parse(drift.stdout).code[0].state, 'drifted');
  assert.match(JSON.parse(drift.stdout).code[0].detail.join('\n'), /ability.yaml was edited/);
  fs.unlinkSync(contract);
  const broken = exo(['status', id]);
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /\.abilities[/\\]rate-limit@api[/\\]ability.yaml/);
  assert.match(broken.stdout, /Restore the missing file/);
  assert.equal(exo(['status', 'rate-limit@login']).status, 0);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), lock);
});

test('strict verification reports unknowns consistently in the terminal, exit code and CI summary', (t) => {
  const { cwd, exo } = project(t);
  const catalog = path.join(cwd, 'abilities-catalog', 'policy-check');
  fs.mkdirSync(catalog, { recursive: true });
  fs.writeFileSync(path.join(catalog, 'ability.yaml'), [
    'ability: policy-check', 'kind: code', 'version: 1.0.0', 'anchors:', '  authorization: { kind: policy }', '',
  ].join('\n'));
  assert.equal(exo(['add', 'policy-check']).status, 0);
  const normal = exo(['verify', 'policy-check']);
  assert.equal(normal.status, 0, normal.stderr);
  assert.match(normal.stdout, /^PASS WITH UNKNOWNS  policy-check@default/);
  const summary = path.join(cwd, 'job-summary');
  const strict = exo(['verify', 'policy-check', '--strict'], { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary });
  assert.equal(strict.status, 1);
  assert.match(strict.stdout, /^FAIL \(strict\)  policy-check@default/);
  assert.match(strict.stdout, /Unverified.*authorization model/s);
  assert.match(fs.readFileSync(summary, 'utf8'), /❌.*policy-check@default/);
});
