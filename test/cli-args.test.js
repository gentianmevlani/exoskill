import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCliArgs } from '../src/abilities/cli-args.js';

test('parses interleaved flags, repeated parameters, and literal positional arguments', () => {
  const { positional, opts } = parseCliArgs('add', [
    '--dry-run', 'undo-delete', '--on=records', '--param', 'module=records.js',
    '--param=policy=x=y', '--param', 'optional=', '--no-files',
  ]);
  assert.deepEqual(positional, ['undo-delete']);
  assert.equal(opts['dry-run'], true);
  assert.equal(opts['no-files'], true);
  assert.equal(opts.on, 'records');
  assert.deepEqual({ ...opts.param }, { module: 'records.js', policy: 'x=y', optional: '' });
  assert.deepEqual(parseCliArgs('search', ['--json', '--', '--layout']).positional, ['--layout']);
  assert.equal(parseCliArgs('catalog', ['--kind=agent']).opts.kind, 'agent');
});

test('rejects unsupported flags, missing values, and ambiguous or malformed inputs', () => {
  for (const [command, args, message] of [
    ['list', ['--harness', 'claude'], /--harness/],
    ['list', ['--kind'], /--kind/],
    ['list', ['--kind', '--json'], /--kind/],
    ['list', ['--kind=widget'], /--kind/],
    ['add', ['--param', 'table'], /KEY=VALUE/],
    ['add', ['--param', '=foo'], /KEY=VALUE/],
    ['add', ['--on='], /--on/],
    ['add', ['--expect=no-hash'], /--expect/],
    ['add', ['--harness', 'cdoex'], /--harness/],
    ['wire', ['--rounds', 'Infinity'], /--rounds/],
    ['verify', ['--no-sandbox', '--sandbox'], /--sandbox/],
    ['add', ['--yes=false'], /--yes/],
  ]) {
    assert.throws(() => parseCliArgs(command, args), message);
  }
});

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exoskill-args-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../src/abilities/cli.js', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
    cwd: root, env: { ...process.env, HOME: root }, encoding: 'utf8',
  });
  return { root, run };
}

test('CLI applies a boolean flag before search terms and reports flag errors without side effects', (t) => {
  const { root, run } = workspace(t);
  const search = run('search', '--json', 'caveman');
  assert.equal(search.status, 0, search.stderr);
  assert.deepEqual(JSON.parse(search.stdout).map((row) => row.id), ['caveman']);
  const invalid = run('add', 'undo-delete', '--on', 'records', '--dry-rnu');
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /--dry-rnu/);
  assert.equal(invalid.stdout, '');
  assert.deepEqual(fs.readdirSync(root), []);
});

test('add checks entry-specific options and the expected digest before installing', (t) => {
  const { root, run } = workspace(t);
  const wrongHash = '0'.repeat(64);
  for (const [args, message] of [
    [['taste', '--expect', wrongHash, '--harness', 'codex', '--dry-run'], /taste.*agent tool.*--expect/],
    [['rate-limit', '--on', 'api', '--harness', 'codex'], /rate-limit.*code ability.*--harness/],
    [['rate-limit', '--on', 'api', '--expect', wrongHash], /package sha256/],
    [['rate-limit', '--on', 'api', '--agent', 'codex'], /Add --wire/],
  ]) {
    const result = run('add', ...args);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, message);
    assert.deepEqual(fs.readdirSync(root), []);
  }
  const valid = run('add', 'taste', '--harness', 'codex', '--dry-run');
  assert.equal(valid.status, 0, valid.stderr);
});
