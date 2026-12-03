// End-to-end test of the shipped `retry-backoff` package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';

const sh = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
function tmpRepo(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-retry-backoff-')));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  sh(dir, 'init', '-q'); sh(dir, 'add', '-A'); sh(dir, 'commit', '-qm', 'base');
  return dir;
}
const entry = () => loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]).find((e) => e.id === 'retry-backoff');
const BEHAVIORS = ['retries-transient-until-success', 'preserves-idempotency-key', 'no-retry-on-permanent-error', 'stops-at-max-attempts'];
const ID = 'retry-backoff@billing';
const FILE = 'src/billing.retry-backoff.js';

test('retry-backoff: installs into a bare repo and verifies, with every behavior failing before install', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  try {
    const e = entry();
    assert.equal(e.kind, 'code');
    assert.equal(e.doc.requires, undefined);
    const r = code.add(e, { root, on: 'billing' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, [FILE]);
    const src = fs.readFileSync(path.join(root, FILE), 'utf8');
    assert.match(src, /maxAttempts = 4/);
    assert.match(src, /baseDelayMs = 200/);
    assert.match(src, /maxDelayMs = 5000/);
    assert.doesNotMatch(src, /\{\{\s*[\w:.-]+\s*\}\}/);

    const v = code.verify(root, ID, { doProve: true });
    assert.deepEqual(v.problems, [], v.testOutput);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.anchors.map((a) => [a.name, a.ok]), [['retry', true], [`file:${FILE}`, true]]);
    assert.deepEqual(v.behaviors, BEHAVIORS.map((id) => ({ id, kind: 'adds', result: 'pass' })));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows, BEHAVIORS.map((behavior) => ({ behavior, kind: 'adds', before: 'error', ok: true })));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('retry-backoff: breaking idempotency-key reuse, 4xx classification, or attempt cap turns verify red', () => {
  const root = tmpRepo({ 'package.json': '{"type":"module"}\n' });
  const file = path.join(root, FILE);
  const failing = () => code.verify(root, ID).behaviors.filter((b) => b.result !== 'pass').map((b) => b.id);
  const mutate = (from, to) => {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(src.includes(from), `component still contains: ${from}`);
    fs.writeFileSync(file, src.replace(from, to));
    return () => fs.writeFileSync(file, src);
  };
  try {
    code.add(entry(), { root, on: 'billing', params: { max_attempts: 5 } });
    assert.match(fs.readFileSync(file, 'utf8'), /maxAttempts = 5/);
    assert.deepEqual(failing(), []);

    // Mint a new UUID on every attempt instead of reusing the operation's key.
    let undo = mutate('return await operation({ attempt, idempotencyKey: key, signal });', 'return await operation({ attempt, idempotencyKey: randomUUID(), signal });');
    assert.deepEqual(failing(), ['preserves-idempotency-key']);
    undo();

    // Retry every HTTP status, even 4xx client errors.
    undo = mutate('if (typeof status === \'number\') return RETRYABLE_STATUSES.has(status);', "if (typeof status === 'number') return true;");
    assert.deepEqual(failing(), ['no-retry-on-permanent-error']);
    undo();

    // Ignore maxAttempts cap by retrying extra times.
    undo = mutate('for (let attempt = 1; attempt <= maxAttempts; attempt++) {', 'for (let attempt = 1; attempt <= maxAttempts + 2; attempt++) {');
    let undoInner = mutate('attempt >= maxAttempts', 'attempt >= maxAttempts + 2');
    assert.deepEqual(failing(), ['stops-at-max-attempts']);
    undoInner(); undo();

    assert.deepEqual(code.verify(root, ID).problems, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
