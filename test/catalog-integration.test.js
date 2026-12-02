import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';
import { wire } from '../src/abilities/wire.js';

const shipped = loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]);
const cli = path.join(PKG_ROOT, 'src/abilities/cli.js');

function app(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reflex-integration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module","dependencies":{"drizzle-orm":"*"}}');
  const git = (...args) => checked(root, 'git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args]);
  git('init', '-q');
  git('add', 'package.json');
  git('commit', '-qm', 'baseline');
  return root;
}

function checked(root, command, args, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(command, args, { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, [r.error, r.stdout, r.stderr].filter(Boolean).join('\n'));
  return r.stdout;
}

function fixture(root, version, value = 1) {
  const dir = path.join(root, 'abilities-catalog/example');
  const doc = {
    ability: 'example', kind: 'code', version, summary: 'Example component',
    provides: { any: [{ from: 'component.js.tmpl', to: 'src/example.js' }] },
    behaviors: [{ id: 'example-ready', kind: 'adds', says: 'The app exports the component value.' }],
  };
  fs.mkdirSync(path.join(dir, 'verify/any'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'ability.yaml'), YAML.stringify(doc));
  fs.writeFileSync(path.join(dir, 'component.js.tmpl'), `// package header\n\nexport const value = ${value};\n`);
  fs.writeFileSync(path.join(dir, 'verify/any/example.test.js.tmpl'), `
    import { test } from 'node:test';
    import assert from 'node:assert/strict';
    test('example-ready: app wires the component', async () => {
      const { value } = await import('../../../src/app.js');
      assert.equal(value, ${value});
    });
  `);
}

test('composition: same-table audit and tenant helpers produce incompatible lint obligations', (t) => {
  const tenant = shipped.find(({ id }) => id === 'tenant-scope');
  const audit = shipped.find(({ id }) => id === 'audit-log');
  const root = app(t);
  const { conflicts, ...legacyDoc } = tenant.doc;
  legacyDoc.version = '0.1.0';
  const legacy = { ...tenant, doc: legacyDoc, text: YAML.stringify(legacyDoc) };
  code.add(legacy, { root, on: 'projects' });
  code.add(audit, { root, on: 'projects' });
  const findings = (id) => code.runChecks(root, code.loadInstallChecks(code.loadInstall(root, id)));
  assert.ok(findings('tenant-scope@projects').some(({ file }) => file === 'src/projects.audit.js'));
  assert.ok(findings('audit-log@projects').some(({ file }) => file === 'src/projects.tenant.js'));
  const lock = fs.readFileSync(path.join(root, 'abilities.lock'), 'utf8');
  assert.throws(() => code.upgrade(root, 'tenant-scope@projects', tenant), /conflicts with audit-log@projects/);
  assert.equal(fs.readFileSync(path.join(root, 'abilities.lock'), 'utf8'), lock);
});

test('composition: declaration blocks either install order and permits different tables', (t) => {
  const tenant = shipped.find(({ id }) => id === 'tenant-scope');
  const audit = shipped.find(({ id }) => id === 'audit-log');
  for (const [first, second] of [[tenant, audit], [audit, tenant]]) {
    const root = app(t);
    code.add(first, { root, on: 'projects' });
    const lock = fs.readFileSync(path.join(root, 'abilities.lock'), 'utf8');
    assert.throws(() => code.add(second, { root, on: 'projects', params: { schema: './src/schema.js' } }), /conflicts with/);
    assert.equal(fs.readFileSync(path.join(root, 'abilities.lock'), 'utf8'), lock);
    assert.equal(fs.existsSync(code.installDir(root, `${second.id}@projects`)), false);
    code.add(second, { root, on: 'tasks' });
    assert.deepEqual(Object.keys(code.readLock(root).installs), [`${first.id}@projects`, `${second.id}@tasks`]);
  }
});

test('Codex wiring sends the brief on stdin and verifies the working tree', (t) => {
  const root = app(t);
  fixture(root, '1.0.0');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'codex'), `#!/usr/bin/env node
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    assert.deepEqual(process.argv.slice(2), ['--ask-for-approval', 'never', 'exec', '--sandbox', 'workspace-write', '--ephemeral', '--ignore-user-config', '-']);
    const brief = fs.readFileSync(0, 'utf8');
    assert.match(brief, /Use read-only commands to inspect the component files and their actual exports/);
    assert.match(brief, /Ability: example@default/);
    fs.writeFileSync('src/app.js', "export { value } from './example.js';\\n");
  `, { mode: 0o755 });
  const out = checked(root, process.execPath, [cli, 'add', 'example', '--wire', '--agent', 'codex', '--rounds', '1'], {
    PATH: bin + path.delimiter + process.env.PATH,
  });
  assert.match(out, /PASS\s+example@default[\s\S]*wired in 1 agent round/);
});

test('wiring restores bindings and verifier inputs even when the command fails', (t) => {
  const root = app(t);
  fixture(root, '1.0.0');
  checked(root, process.execPath, [cli, 'add', 'example']);
  const dir = code.installDir(root, 'example@default');
  const bindings = path.join(dir, 'bindings.yaml');
  const original = fs.readFileSync(bindings, 'utf8');
  assert.throws(() => wire(root, 'example@default', { cmd: ['fixture-agent'], run() {
    fs.appendFileSync(bindings, '# changed\n');
    fs.writeFileSync(path.join(dir, 'overrides.yaml'), '# new overrides\n');
    fs.writeFileSync(path.join(dir, 'verify/new.test.js'), '// new test\n');
    throw new Error('fixture stopped');
  } }), /fixture stopped/);
  assert.equal(fs.readFileSync(bindings, 'utf8'), original);
  assert.equal(fs.existsSync(path.join(dir, 'overrides.yaml')), false);
  assert.equal(fs.existsSync(path.join(dir, 'verify/new.test.js')), false);
});

test('upgrade action merges a repo edit, verifies and reports no pending update on rerun', (t) => {
  const root = app(t);
  fixture(root, '1.0.0');
  checked(root, process.execPath, [cli, 'add', 'example']);
  fs.writeFileSync(path.join(root, 'src/app.js'), "export { value } from './example.js';\n");
  const component = path.join(root, 'src/example.js');
  fs.writeFileSync(component, fs.readFileSync(component, 'utf8').replace('// package header', '// local header'));
  fixture(root, '1.1.0', 2);
  const action = YAML.parse(fs.readFileSync(path.join(PKG_ROOT, 'action.yml'), 'utf8'));
  const step = action.runs.steps.find(({ id }) => id === 'upgrade');
  const output = path.join(root, 'action-output');
  const env = { GITHUB_ACTION_PATH: PKG_ROOT, GITHUB_OUTPUT: output, RUNNER_TEMP: root };
  checked(root, 'bash', ['-eo', 'pipefail', '-c', step.run], env);
  assert.equal(fs.readFileSync(component, 'utf8'), '// local header\n\nexport const value = 2;\n');
  assert.match(fs.readFileSync(output, 'utf8'), /^upgraded=true\nreport=.+/);
  assert.match(fs.readFileSync(path.join(root, 'abilities-upgrade.md'), 'utf8'), /1\.0\.0 → 1\.1\.0[\s\S]*PASS\s+example@default/);
  fs.writeFileSync(output, '');
  checked(root, 'bash', ['-eo', 'pipefail', '-c', step.run], env);
  assert.equal(fs.readFileSync(output, 'utf8'), 'upgraded=false\n');

  fs.writeFileSync(component, fs.readFileSync(component, 'utf8').replace('value = 2', 'value = 9'));
  fixture(root, '1.2.0', 3);
  checked(root, 'bash', ['-eo', 'pipefail', '-c', step.run], env);
  assert.match(fs.readFileSync(component, 'utf8'), /<<<<<<< yours[\s\S]*value = 9[\s\S]*value = 3[\s\S]*>>>>>>> example@1\.2\.0/);
  assert.match(fs.readFileSync(path.join(root, 'abilities-upgrade.md'), 'utf8'), /conflict: 1 region[\s\S]*FAIL\s+example@default/);
});
