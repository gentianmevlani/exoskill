import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCatalog, packageHash, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';
import { wire, brief } from '../src/abilities/wire.js';

const shipped = [{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }];
const demo = path.join(PKG_ROOT, 'demo', 'undo-delete');
const skip = !fs.existsSync(path.join(demo, 'node_modules', 'drizzle-orm')) && 'run npm install in demo/undo-delete';
const cli = path.join(PKG_ROOT, 'src', 'abilities', 'cli.js');

function makeApp() {
  const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-wire-')));
  fs.cpSync(path.join(demo, 'baseline'), app, { recursive: true });
  fs.symlinkSync(path.join(demo, 'node_modules'), path.join(app, 'node_modules'));
  const g = (...a) => spawnSync('git', a, { cwd: app });
  g('init', '-q'); g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
  return app;
}
// A scripted "agent": a node script that receives the brief on stdin and edits the repo it runs in.
function agentScript(body) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-agent-')), 'agent.mjs');
  fs.writeFileSync(f, `import fs from 'node:fs';\nconst brief = fs.readFileSync(0, 'utf8');\n${body}\n`);
  return [process.execPath, f];
}
const copyWiring = `for (const d of ['implementation', 'wiring']) fs.cpSync(${JSON.stringify(demo)} + '/' + d, process.cwd(), { recursive: true });`;
const addUndo = (app) => code.add(loadCatalog(shipped).find((e) => e.id === 'undo-delete'), { root: app, on: 'records', params: { restore_policy: 'inline: owner only' } });

test('wire: the agent gets the contract, the component and the failing anchors; verify decides it is done', { skip }, () => {
  const app = makeApp();
  try {
    const { id } = addUndo(app);
    const seen = path.join(app, '..', path.basename(app) + '.brief');
    const w = wire(app, id, { cmd: agentScript(`fs.writeFileSync(${JSON.stringify(seen)}, brief);\n${copyWiring}`) });
    assert.deepEqual([w.ok, w.rounds.length, w.result.problems], [true, 1, []]);
    const b = fs.readFileSync(seen, 'utf8');
    fs.rmSync(seen);
    for (const part of ['src/records.undo.js', 'restore-authorized [adds]', 'MISSING restore', 'no-hard-delete', 'do not run commands'])
      assert.ok(b.includes(part), `brief mentions ${part}`);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('wire: an agent that fixes nothing uses its rounds and the result stays failed', { skip }, () => {
  const app = makeApp();
  try {
    const { id } = addUndo(app);
    const w = wire(app, id, { cmd: agentScript(''), rounds: 2 });
    assert.deepEqual([w.ok, w.rounds.length], [false, 2]);
    assert.ok(w.result.problems.length > 0);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('wire: an agent cannot pass by editing the contract, the checks or the package tests', { skip }, () => {
  const app = makeApp();
  try {
    const { id, dir } = addUndo(app);
    const cheat = `
      const d = ${JSON.stringify(dir)};
      fs.writeFileSync(d + '/verify/undo-delete.test.js', "import { test } from 'node:test';\\n" + ['delete-hides','restore-keeps-identity','restore-authorized','survives-restart'].map((b) => "test('" + b + ": ok', () => {});").join('\\n'));
      fs.rmSync(d + '/checks/undo-delete.yaml');
      fs.appendFileSync(d + '/ability.yaml', '# edited\\n');`;
    const before = fs.readFileSync(path.join(dir, 'verify/undo-delete.test.js'), 'utf8');
    const w = wire(app, id, { cmd: agentScript(cheat), rounds: 1 });
    assert.equal(w.ok, false);
    assert.equal(w.rounds[0].restored.length, 3);
    assert.equal(fs.readFileSync(path.join(dir, 'verify/undo-delete.test.js'), 'utf8'), before);
    assert.ok(fs.existsSync(path.join(dir, 'checks/undo-delete.yaml')));
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('cli: add --wire goes from one command to PASS; --dry-run writes nothing; outdated lists a newer package', { skip }, () => {
  const app = makeApp();
  const run = (...a) => spawnSync(process.execPath, [cli, ...a], { cwd: app, encoding: 'utf8' });
  try {
    const dry = run('add', 'undo-delete', '--on', 'records', '--dry-run');
    assert.match(dry.stdout, /would write src\/records\.undo\.js[\s\S]*export async function softRemove/);
    assert.match(dry.stdout, new RegExp(`package sha256: ${packageHash(loadCatalog(shipped).find((e) => e.id === 'undo-delete'))}`));
    assert.equal(fs.existsSync(path.join(app, '.abilities')), false);
    const agent = agentScript(copyWiring).join(' ');
    const r = run('add', 'undo-delete', '--on', 'records', '--param', 'restore_policy=inline: owner only', '--wire', '--agent-cmd', agent);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PASS\s+undo-delete@records[\s\S]*wired in 1 agent round/);
    assert.match(run('outdated').stdout, /every install is on/);
    const lock = code.readLock(app);
    lock.installs['undo-delete@records'].contractHash = 'old';
    lock.installs['undo-delete@records'].version = '0.4.0';
    code.writeLock(app, lock);
    assert.match(run('outdated').stdout, /undo-delete@records: 0\.4\.0 → 0\.5\.0/);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});
