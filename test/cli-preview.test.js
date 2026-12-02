import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));

function project(t, dependency) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-preview-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { [dependency]: '1' } }));
  const run = (...args) => execFileSync(process.execPath, [cli, 'add', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  return { root, run };
}

for (const [scenario, flags, copiesComponent, copiesTest] of [
  ['stack templates', [], true, true],
  ['--no-files', ['--no-files'], false, true],
  ['--tests agent', ['--tests', 'agent'], false, false],
]) {
  test('add preview matches installed files for ' + scenario, (t) => {
    const { root, run } = project(t, '@prisma/client');
    const args = ['undo-delete', '--on', 'Record', ...flags];
    const output = run(...args, '--dry-run');
    assert.deepEqual(fs.readdirSync(root), ['package.json']);
    assert.equal(output.includes('would write src/Record.undo.js'), copiesComponent);
    assert.match(output, copiesTest ? /Test files: verify\/undo-delete\.test\.js\n/ : /Test files: none/);
    assert.match(output, /Check files: checks\/undo-delete\.yaml\n/);
    assert.doesNotMatch(output, /\.tmpl\b/);

    run(...args);
    const { installs } = JSON.parse(fs.readFileSync(path.join(root, 'abilities.lock'), 'utf8'));
    const install = installs['undo-delete@Record'];
    assert.deepEqual(Object.keys(install.files), copiesComponent ? ['src/Record.undo.js'] : []);
    const generated = Object.keys(install.generated);
    assert.deepEqual(generated, ['checks/undo-delete.yaml', ...(copiesTest ? ['verify/undo-delete.test.js'] : [])]);
  });
}

test('dependency preview identifies missing installs and never applies them', (t) => {
  const { root, run } = project(t, 'drizzle-orm');
  const args = ['search', '--on', 'records', '--with-requires', '--dry-run'];
  assert.match(run(...args), /Required installs: undo-delete@records[\s\S]*preview covers the requested ability only/);
  assert.deepEqual(fs.readdirSync(root), ['package.json']);
  run('undo-delete', '--on', 'records');
  assert.doesNotMatch(run(...args), /Required installs:/);
});

function sameBlocker(run, args, expected) {
  const getMessage = (...flags) => {
    let message;
    assert.throws(() => run(...args, ...flags), error => {
      assert.equal(error.status, 1);
      message = error.stderr.trim();
      assert.match(message, expected);
      return true;
    });
    return message;
  };
  assert.equal(getMessage('--dry-run'), getMessage());
}

test('existing installs and incompatible bindings block preview and add alike', (t) => {
  const { root, run } = project(t, 'drizzle-orm');
  run('tenant-scope', '--on', 'projects');
  const lock = fs.readFileSync(path.join(root, 'abilities.lock'));
  sameBlocker(run, ['tenant-scope', '--on', 'projects'], /already installed.*exoskill verify tenant-scope@projects/);
  sameBlocker(run, ['audit-log', '--on', 'projects'], /conflicts with tenant-scope@projects[\s\S]*different binding/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'abilities.lock')), lock);
  assert.deepEqual(fs.readdirSync(path.join(root, '.abilities')), ['tenant-scope@projects']);
});

test('local file collisions identify the path and honor component opt-outs', (t) => {
  const { root, run } = project(t, 'drizzle-orm');
  const src = path.join(root, 'src');
  fs.mkdirSync(src);
  const target = path.join(src, 'api.rate-limit.js');
  fs.writeFileSync(target, 'existing implementation\n');
  const args = ['rate-limit', '--on', 'api'];
  sameBlocker(run, args, /would overwrite src\/api\.rate-limit\.js.*--no-files/);
  for (const flags of [['--no-files'], ['--tests', 'agent']]) {
    assert.match(run(...args, ...flags, '--dry-run'), /Component files: none/);
  }
  assert.equal(fs.readFileSync(target, 'utf8'), 'existing implementation\n');
  assert.deepEqual(fs.readdirSync(root).sort(), ['package.json', 'src']);
});

test('component directories and blocking parent files fail before install', (t) => {
  const { root, run } = project(t, 'drizzle-orm');
  const src = path.join(root, 'src');
  fs.writeFileSync(src, 'existing file');
  const args = ['rate-limit', '--on', 'api'];
  sameBlocker(run, args, /src blocks src\/api\.rate-limit\.js/);
  fs.unlinkSync(src);
  fs.mkdirSync(path.join(src, 'api.rate-limit.js'), { recursive: true });
  sameBlocker(run, args, /would overwrite src\/api\.rate-limit\.js/);
  assert.deepEqual(fs.readdirSync(root).sort(), ['package.json', 'src']);
});

test('a root component collision stops --with-requires before any dependency is added', (t) => {
  const { root, run } = project(t, 'drizzle-orm');
  const pkg = path.join(root, 'abilities-catalog', 'composed-example');
  fs.mkdirSync(pkg, { recursive: true });
  const contract = {
    ability: 'composed-example', kind: 'code', version: '1.0.0',
    requires: { abilities: ['rate-limit@api'] },
    provides: { any: [{ from: 'example.js', to: 'example.js' }] },
  };
  fs.writeFileSync(path.join(pkg, 'ability.yaml'), JSON.stringify(contract));
  fs.writeFileSync(path.join(pkg, 'example.js'), 'export default 1;\n');
  fs.writeFileSync(path.join(root, 'example.js'), 'export default 2;\n');
  sameBlocker(run, ['composed-example', '--with-requires'], /would overwrite example\.js/);
  assert.equal(fs.existsSync(path.join(root, 'abilities.lock')), false);
  assert.equal(fs.existsSync(path.join(root, '.abilities')), false);
  assert.equal(fs.existsSync(path.join(root, 'src')), false);
});

test('adoption preserves identical read-only components and records their merge base', (t) => {
  const source = project(t, 'drizzle-orm');
  const target = project(t, 'drizzle-orm');
  const args = ['rate-limit', '--on', 'api'];
  source.run(...args);
  fs.cpSync(path.join(source.root, 'src'), path.join(target.root, 'src'), { recursive: true });
  const relative = 'src/api.rate-limit.js';
  const component = path.join(target.root, relative);
  fs.utimesSync(component, 1000, 1000);
  fs.chmodSync(component, 0o444);
  const originalTime = fs.statSync(component).mtimeMs;
  const preview = target.run(...args, '--dry-run');
  assert.match(preview, /would keep src\/api\.rate-limit\.js \(identical\)/);
  assert.doesNotMatch(preview, /would write|│/);
  target.run(...args);
  const lock = JSON.parse(fs.readFileSync(path.join(target.root, 'abilities.lock'), 'utf8'));
  assert.deepEqual(Object.keys(lock.installs), ['rate-limit@api']);
  assert.equal(fs.statSync(component).mtimeMs, originalTime);
  const base = path.join(target.root, '.abilities/rate-limit@api/base', relative);
  assert.deepEqual(fs.readFileSync(component), fs.readFileSync(base));
});
