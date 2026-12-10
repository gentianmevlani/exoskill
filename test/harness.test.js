import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { addPack, capabilities, completionHook, hooksConfig, loadPack, statusPack, verifyPack } from '../src/harness.js';

const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));

test('npm installs and the checkout lock use the exact version required by the harness', () => {
  const pins = JSON.parse(fs.readFileSync(new URL('../harnesses/tools.lock.json', import.meta.url), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const locked = JSON.parse(fs.readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')).packages['node_modules/@ast-grep/napi'];
  assert.equal(manifest.peerDependencies['@ast-grep/napi'], pins['@ast-grep/napi'].version);
  assert.equal(manifest.devDependencies['@ast-grep/napi'], pins['@ast-grep/napi'].version);
  assert.equal(pins['@ast-grep/napi'].version, locked.version);
  assert.equal(pins['@ast-grep/napi'].integrity, locked.integrity);
});

test('packaged layout works without package-lock.json and rejects missing tools or changed pins', (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-distribution-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dist = path.join(base, 'package');
  fs.mkdirSync(path.join(dist, 'src'), { recursive: true });
  for (const name of ['harness.js', 'harness-cli.js', 'route.js', 'text.js']) fs.copyFileSync(new URL(`../src/${name}`, import.meta.url), path.join(dist, 'src', name));
  fs.cpSync(new URL('../harnesses', import.meta.url), path.join(dist, 'harnesses'), { recursive: true });
  fs.writeFileSync(path.join(dist, 'package.json'), '{"type":"module"}');
  const root = path.join(base, 'app');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'app.js'), 'const ok = true;');
  const invoke = (cmd) => spawnSync(process.execPath, [path.join(dist, 'src/harness-cli.js'), cmd, '--root', root], { encoding: 'utf8' });
  const added = invoke('add');
  assert.equal(added.status, 0, added.stderr);
  assert.equal(invoke('verify').status, 1, 'A missing native tool must not pass.');
  fs.symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), path.join(dist, 'node_modules'));
  const verified = invoke('verify');
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(fs.existsSync(path.join(dist, 'package-lock.json')), false);
  fs.appendFileSync(path.join(dist, 'src/text.js'), '\n// Runtime changed.\n');
  assert.equal(JSON.parse(invoke('status').stdout).state, 'stale');
  assert.equal(invoke('verify').status, 0);
  fs.writeFileSync(path.join(dist, 'harnesses/tools.lock.json'), '{"@ast-grep/napi":{"version":"0.0.0","integrity":"wrong"}}');
  assert.equal(invoke('status').status, 1);
  assert.match(invoke('verify').stderr, /does not match the pack/);
});
function app(t, source = 'export const answer = 42;\n') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'app.js'), source);
  addPack(root);
  return root;
}
const stop = (root, extra = {}) => ({ hook_event_name: 'Stop', cwd: root, stop_hook_active: false, ...extra });

test('real ast-grep failure blocks completion; a clean rerun releases it', (t) => {
  const root = app(t, 'export function run() {\n debugger;\n}\n');
  assert.equal(statusPack(root).state, 'unverified');
  assert.equal(completionHook(root, 'code-reliability', stop(root)).decision, 'block');
  const failed = verifyPack(root);
  assert.equal(failed.state, 'fail');
  assert.deepEqual(failed.findings.map(({ file, line, check }) => ({ file, line, check })), [{ file: 'src/app.js', line: 2, check: 'no-debugger' }]);
  fs.writeFileSync(path.join(root, 'src/app.js'), "export const text = 'debugger;';\n");
  assert.equal(statusPack(root).state, 'stale');
  assert.equal(verifyPack(root).state, 'pass');
  assert.equal(completionHook(root, 'code-reliability', stop(root)), null);
});

test('edits, added files, deleted files and repeated Stop invalidate or retain the right evidence', (t) => {
  const root = app(t);
  verifyPack(root);
  fs.writeFileSync(path.join(root, 'src/extra.ts'), 'debugger;\n');
  assert.equal(statusPack(root).state, 'stale');
  assert.equal(completionHook(root, 'code-reliability', stop(root, { stop_hook_active: true })).decision, 'block');
  assert.equal(verifyPack(root).state, 'fail');
  fs.unlinkSync(path.join(root, 'src/extra.ts'));
  assert.equal(statusPack(root).state, 'stale');
  verifyPack(root);
  fs.unlinkSync(path.join(root, 'src/app.js'));
  assert.equal(statusPack(root).state, 'stale');
  assert.equal(verifyPack(root).state, 'fail');
});

test('changing a clean input still needs new verification; excluded files do not', (t) => {
  const root = app(t);
  verifyPack(root);
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'node_modules/vendor.js'), 'debugger;');
  assert.equal(statusPack(root).state, 'pass');
  fs.writeFileSync(path.join(root, 'src/app.js'), 'export const answer = 43;');
  assert.equal(statusPack(root).state, 'stale');
  assert.equal(verifyPack(root).state, 'pass');
});

test('broken syntax, changed pinned contract and malformed receipts never pass', (t) => {
  const root = app(t, 'const = ;');
  assert.throws(() => verifyPack(root), /could not be parsed/);
  fs.writeFileSync(path.join(root, 'src/app.js'), 'export const ok = true;');
  verifyPack(root);
  const dir = path.join(root, '.harnesses/code-reliability');
  fs.writeFileSync(path.join(dir, 'receipt.json'), '{}');
  assert.equal(statusPack(root).state, 'fail');
  verifyPack(root);
  fs.appendFileSync(path.join(dir, 'pack.json'), '\n');
  assert.equal(statusPack(root).state, 'fail');
  assert.throws(() => loadPack(root), /pinned contract/);
});

test('source and state symlinks are rejected, including dangling state links', (t) => {
  const root = app(t);
  fs.symlinkSync(path.join(root, 'src/app.js'), path.join(root, 'src/link.js'));
  assert.throws(() => verifyPack(root), /Symlink/);
  fs.unlinkSync(path.join(root, 'src/link.js'));
  fs.symlinkSync(path.join(root, 'missing'), path.join(root, '.harnesses/code-reliability/receipt.json'));
  assert.equal(statusPack(root).state, 'fail');
  assert.throws(() => verifyPack(root), /Symlink/);
});

test('capability report refuses unsupported hooks without inventing host parity', () => {
  assert.equal(capabilities('cli').verification.state, 'enforced');
  assert.equal(capabilities('claude').completion_gate.state, 'available');
  assert.equal(capabilities('codex').completion_gate.state, 'unsupported');
  assert.equal(capabilities('claude').permission_isolation.state, 'unsupported');
  assert.throws(() => hooksConfig(process.cwd(), 'code-reliability', 'codex'), /unsupported/);
  assert.throws(() => capabilities('unknown'), /Unknown host/);
});

test('CLI and emitted hook command exercise the full receipt lifecycle', (t) => {
  const root = app(t);
  const invoke = (...args) => spawnSync(process.execPath, [cli, 'harness', ...args, '--root', root], { encoding: 'utf8' });
  assert.equal(invoke('verify').status, 0);
  const config = hooksConfig(root);
  const command = config.hooks.Stop[0].hooks[0].command;
  const hook = (payload = stop(root)) => spawnSync(command, { shell: true, encoding: 'utf8', input: JSON.stringify(payload) });
  assert.equal(hook().stdout, '');
  fs.appendFileSync(path.join(root, 'src/app.js'), '\ndebugger;');
  assert.equal(invoke('status').status, 1);
  assert.equal(JSON.parse(hook().stdout).decision, 'block');
  assert.equal(invoke('verify').status, 1);
  assert.equal(hook(stop(root, { cwd: path.dirname(root) })).status, 2);
  assert.equal(hook({ ...stop(root), hook_event_name: 'PreToolUse' }).status, 2);
  assert.equal(invoke('hooks', '--host', 'codex').status, 1);
  assert.equal(invoke('verify', '--typo').status, 1);
});

test('emitted command handles apostrophes and spaces in a workspace path', (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-quote-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "owner's app");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'app.js'), 'const ok = true;');
  const installed = addPack(root, 'code-reliability', 'claude');
  assert.equal(fs.existsSync(installed.hooksFile), true);
  const config = JSON.parse(fs.readFileSync(installed.hooksFile, 'utf8'));
  const result = spawnSync(config.hooks.Stop[0].hooks[0].command, { shell: true, encoding: 'utf8', input: JSON.stringify(stop(root)) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).decision, 'block');
});
