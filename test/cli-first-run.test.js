import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));
const terminal = 'data:text/javascript,' + encodeURIComponent(
  'for (const stream of [process.stdin, process.stdout, process.stderr]) stream.isTTY = true;'
);

function fixture(t, { committed = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-guide-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'project');
  const temp = path.join(root, 'temp');
  for (const dir of [home, cwd, temp]) fs.mkdirSync(dir);
  const env = { ...process.env, HOME: home, TMPDIR: temp, NO_COLOR: '1', TERM: 'dumb', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  if (committed) {
    git('init', '-q');
    fs.writeFileSync(path.join(cwd, 'package.json'), '{"type":"module"}\n');
    git('add', 'package.json');
    git('-c', 'user.name=First Run', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Initial project');
  }
  return { cwd, env, git };
}

// Set only the terminal flags. The CLI still receives answers through stdin and runs its real commands.
async function runGuide({ cwd, env }, steps) {
  const child = spawn(process.execPath, ['--import', terminal, cli], {
    cwd, env, stdio: ['pipe', 'pipe', 'pipe'], timeout: 20_000,
  });
  let output = '', cursor = 0, next = 0;
  function receive(chunk) {
    output += chunk;
    if (next === steps.length) return;
    const [prompt, answer, beforeAnswer] = steps[next];
    const match = prompt.exec(output.slice(cursor));
    if (!match) return;
    cursor += match.index + match[0].length;
    next++;
    beforeAnswer?.();
    if (answer === null) child.stdin.end();
    else child.stdin.write(answer + '\n');
  }
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', receive);
  }
  const [code, signal] = await once(child, 'close');
  assert.equal(signal, null, output);
  assert.equal(next, steps.length, output);
  return { code, output };
}

const ability = /Choose an ability \[1\]:/i;
const project = /Choose a project \[1\]:/i;
const scope = /Scope \[api\]:/i;
const apply = /Install and verify\? \[y\/N\]/i;

test('a pipe on either side keeps bare invocation equivalent to help', (t) => {
  const { cwd, env } = fixture(t);
  for (const stream of ['stdin', 'stdout']) {
    const oneTerminal = 'data:text/javascript,' + encodeURIComponent(`process.${stream}.isTTY = true; process.stderr.isTTY = true;`);
    const run = (...args) => execFileSync(process.execPath, ['--import', oneTerminal, cli, ...args], {
      cwd, env, encoding: 'utf8', input: '', timeout: 10000,
    });
    assert.equal(run(), run('--help'));
  }
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('quit, EOF and declining the preview leave a committed project untouched', async (t) => {
  const app = fixture(t, { committed: true });
  for (const steps of [
    [[ability, 'q']],
    [[ability, null]],
    [[ability, ''], [project, ''], [scope, ''], [apply, 'v'], [apply, '']],
  ]) {
    const result = await runGuide(app, steps);
    assert.equal(result.code, 0, result.output);
    assert.equal(app.git('status', '--porcelain', '--ignored'), '');
    if (steps.length > 1) {
      assert.match(result.output, /src\/api\.rate-limit\.js/);
      assert.match(result.output, /export function createRateLimiter/);
    }
  }
});

test('guided install writes the previewed component and verifies against the project baseline', async (t) => {
  const app = fixture(t, { committed: true });
  const baseline = app.git('rev-parse', 'HEAD');
  const result = await runGuide(app, [[ability, '1'], [project, '1'], [scope, 'orders'], [apply, 'y']]);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /src\/orders\.rate-limit\.js/);
  assert.match(result.output, /PASS\s+rate-limit@orders/);
  const entry = JSON.parse(fs.readFileSync(path.join(app.cwd, 'abilities.lock'), 'utf8')).installs['rate-limit@orders'];
  assert.equal(entry.lastVerify.ok, true);
  assert.equal(entry.proof.baseline, baseline);
  const component = path.join(app.cwd, 'src', 'orders.rate-limit.js');
  assert.ok(fs.statSync(component).isFile());
  const recheck = () => runGuide(app, [
    [ability, ''], [project, ''], [scope, 'orders'], [/Verify this install\? \[y\/N\]/i, 'y'],
  ]);
  const repeat = await recheck();
  assert.equal(repeat.code, 0, repeat.output);
  assert.match(repeat.output, /PASS\s+rate-limit@orders/);

  const edit = "export const limiter = { check() { return { allowed: false }; } };\n";
  fs.writeFileSync(component, edit);
  const broken = await recheck();
  assert.equal(broken.code, 1, broken.output);
  assert.match(broken.output, /FAIL\s+rate-limit@orders/);
  assert.equal(fs.readFileSync(component, 'utf8'), edit);
});

test('invalid scopes and file collisions allow another preview without overwriting existing work', async (t) => {
  const app = fixture(t, { committed: true });
  const ownFile = path.join(app.cwd, 'src', 'api.rate-limit.js');
  fs.mkdirSync(path.dirname(ownFile));
  fs.writeFileSync(ownFile, 'export const myLimiter = 1;\n');
  const before = app.git('status', '--porcelain', '--untracked-files=all', '--ignored');
  const result = await runGuide(app, [
    [ability, 'rate-limit'], [project, 'current'], [scope, '..'], [scope, 'api'], [scope, 'jobs'], [apply, 'n'],
  ]);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /would overwrite.*src\/api\.rate-limit\.js/);
  assert.match(result.output, /src\/jobs\.rate-limit\.js/);
  assert.equal(fs.readFileSync(ownFile, 'utf8'), 'export const myLimiter = 1;\n');
  assert.equal(app.git('status', '--porcelain', '--untracked-files=all', '--ignored'), before);
});

test('a first run outside a project uses an isolated demo only when accepted', async (t) => {
  const app = fixture(t);
  const billing = /Scope \[billing\]:/i;
  const declined = await runGuide(app, [[ability, '2'], [billing, ''], [apply, 'n']]);
  assert.equal(declined.code, 0, declined.output);
  const demos = () => fs.readdirSync(app.env.TMPDIR).filter(name => name.startsWith('exoskill-demo-'));
  assert.deepEqual(demos(), []);
  assert.deepEqual(fs.readdirSync(app.cwd), []);
  const accepted = await runGuide(app, [[ability, '2'], [billing, ''], [apply, 'yes']]);
  assert.equal(accepted.code, 0, accepted.output);
  assert.match(accepted.output, /PASS\s+webhook-signature@billing/);
  assert.deepEqual(fs.readdirSync(app.cwd), []);
  assert.equal(demos().length, 1);
  const demo = path.join(app.env.TMPDIR, demos()[0]);
  assert.ok(accepted.output.includes(demo));
  const entry = JSON.parse(fs.readFileSync(path.join(demo, 'abilities.lock'), 'utf8')).installs['webhook-signature@billing'];
  assert.equal(entry.lastVerify.ok, true);
  assert.equal(entry.proof.baseline, execFileSync('git', ['rev-parse', 'HEAD'], { cwd: demo, encoding: 'utf8' }).trim());
});

test('installation refuses an unregistered directory created after the preview', async (t) => {
  const app = fixture(t, { committed: true });
  const destination = path.join(app.cwd, '.abilities', 'rate-limit@api');
  const sentinel = path.join(destination, 'notes.txt');
  function createUnrelatedWork() {
    fs.mkdirSync(destination, { recursive: true });
    fs.writeFileSync(sentinel, 'Unrelated project work\n');
  }
  const result = await runGuide(app, [
    [ability, ''], [project, ''], [scope, ''], [apply, 'y', createUnrelatedWork],
  ]);
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /rate-limit@api/);
  assert.deepEqual(fs.readdirSync(destination), ['notes.txt']);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'Unrelated project work\n');
  assert.equal(fs.existsSync(path.join(app.cwd, 'src')), false);
  assert.equal(fs.existsSync(path.join(app.cwd, 'abilities.lock')), false);
});

test('a null package manifest falls back to the demo without changing the project', async (t) => {
  const app = fixture(t, { committed: true });
  const manifest = path.join(app.cwd, 'package.json');
  fs.writeFileSync(manifest, 'null\n');
  const before = app.git('status', '--porcelain', '--untracked-files=all');
  const result = await runGuide(app, [[ability, '1'], [scope, ''], [apply, 'n']]);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /temporary demo/i);
  assert.equal(fs.readFileSync(manifest, 'utf8'), 'null\n');
  assert.equal(app.git('status', '--porcelain', '--untracked-files=all'), before);
  assert.deepEqual(fs.readdirSync(app.env.TMPDIR).filter(name => name.startsWith('exoskill-demo-')), []);
});
