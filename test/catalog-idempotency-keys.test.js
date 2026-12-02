import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';

const shipped = [{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }];
const fixture = path.join(PKG_ROOT, 'demo', 'catalog', 'idempotency-keys');
const deps = path.join(PKG_ROOT, 'demo', 'undo-delete', 'node_modules');
const skip = !fs.existsSync(path.join(deps, 'drizzle-orm')) && 'run npm install in demo/undo-delete';
const ID = 'idempotency-keys@payments';
const BEHAVIORS = ['replay-returns-stored', 'keys-independent', 'survives-restart', 'failure-not-stored', 'concurrent-runs-once'];

function makeApp() {
  const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-idem-')));
  fs.cpSync(path.join(fixture, 'baseline'), app, { recursive: true });
  fs.symlinkSync(deps, path.join(app, 'node_modules'));
  const g = (...a) => spawnSync('git', a, { cwd: app });
  g('init', '-q'); g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
  return app;
}
const entry = () => loadCatalog(shipped).find((e) => e.id === 'idempotency-keys');
// 'fail' (assertion) and 'error' (threw before a verdict) both count as red here.
const red = (r) => (r === 'fail' || r === 'error' ? 'red' : r);
const results = (v) => Object.fromEntries(v.behaviors.map((b) => [b.id, red(b.result)]));

test('idempotency-keys: component is written, the wired app verifies, every behavior is proven against the tree before install', { skip }, () => {
  const app = makeApp();
  try {
    const r = code.add(entry(), { root: app, on: 'payments' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, ['src/payments.idempotency.js']);
    const component = fs.readFileSync(path.join(app, 'src/payments.idempotency.js'), 'utf8');
    assert.match(component, /import \{ idempotencyKeys \} from '\.\/schema\.js'/);
    assert.match(component, /const SCOPE = 'payments'/);
    assert.doesNotMatch(component, /\{\{/, 'no unfilled template slots');

    // Before the app provides the table: the anchors say what is missing and every behavior is red.
    const before = code.verify(app, ID);
    assert.equal(before.ok, false);
    assert.ok(before.problems.some((p) => /drift: anchor table — no pgTable export idempotencyKeys in src\/schema\.js/.test(p)), before.problems.join('\n'));
    assert.deepEqual(results(before), Object.fromEntries(BEHAVIORS.map((b) => [b, 'red'])));

    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const v = code.verify(app, ID, { doProve: true });
    assert.deepEqual(v.problems, []);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.anchors.filter((a) => !a.ok), []);
    assert.deepEqual(results(v), Object.fromEntries(BEHAVIORS.map((b) => [b, 'pass'])));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows.map((p) => [p.behavior, p.kind, red(p.before), p.ok]), BEHAVIORS.map((b) => [b, 'adds', 'red', true]));
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('idempotency-keys mutations: verify goes red on the behavior each break violates', { skip }, () => {
  const app = makeApp();
  try {
    code.add(entry(), { root: app, on: 'payments' });
    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const f = path.join(app, 'src/payments.idempotency.js');
    const good = fs.readFileSync(f, 'utf8');

    // A component that forgets the key: runs the operation every time.
    fs.writeFileSync(f, 'export async function withIdempotency(db, caller, key, fn) { return fn(db); }\n');
    const forgets = code.verify(app, ID);
    assert.equal(forgets.ok, false);
    assert.deepEqual(results(forgets), {
      'replay-returns-stored': 'red', 'keys-independent': 'red', 'survives-restart': 'red',
      'failure-not-stored': 'red', 'concurrent-runs-once': 'red',
    });

    // A component that keeps the key even when the operation throws: the retry never runs.
    const keepsFailures = good.replace('const result = await fn(tx);', 'let result = null;\n    try { result = await fn(tx); } catch { /* swallowed */ }');
    assert.notEqual(keepsFailures, good, 'mutation applied');
    fs.writeFileSync(f, keepsFailures);
    const sticky = code.verify(app, ID);
    assert.equal(sticky.ok, false);
    assert.deepEqual(results(sticky), {
      'replay-returns-stored': 'pass', 'keys-independent': 'pass', 'survives-restart': 'pass',
      'failure-not-stored': 'red', 'concurrent-runs-once': 'pass',
    });

    // Wiring break: the app stops creating the key table.
    fs.writeFileSync(f, good);
    const dbFile = path.join(app, 'src/db.js');
    const db = fs.readFileSync(dbFile, 'utf8');
    const noTable = db.replace(/\s*CREATE TABLE IF NOT EXISTS idempotency_keys[\s\S]*?\);/, '');
    assert.notEqual(noTable, db, 'mutation applied');
    fs.writeFileSync(dbFile, noTable);
    const missing = code.verify(app, ID);
    assert.equal(missing.ok, false);
    assert.deepEqual(results(missing), Object.fromEntries(BEHAVIORS.map((b) => [b, 'red'])));

    // Schema drift: the result column is dropped from the Drizzle table.
    fs.writeFileSync(dbFile, db);
    const schemaFile = path.join(app, 'src/schema.js');
    const schema = fs.readFileSync(schemaFile, 'utf8');
    fs.writeFileSync(schemaFile, schema.replace("  result: jsonb('result'),\n", ''));
    const drift = code.verify(app, ID);
    assert.ok(drift.problems.some((p) => /drift: anchor result — idempotencyKeys has no column result/.test(p)), drift.problems.join('\n'));

    fs.writeFileSync(schemaFile, schema);
    assert.deepEqual(code.verify(app, ID).problems, []);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('idempotency-keys: the wired fixture app charges once per key', { skip }, () => {
  const app = makeApp();
  try {
    code.add(entry(), { root: app, on: 'payments' });
    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const script = `
      import { openDb } from './src/db.js';
      import { charge, chargesFor } from './src/payments.js';
      const { db, close } = await openDb();
      const a = await charge(db, { customerId: 'c1', amount: 500 }, 'retry-1');
      const b = await charge(db, { customerId: 'c1', amount: 500 }, 'retry-1');
      const c = await charge(db, { customerId: 'c1', amount: 500 }, 'other');
      console.log(JSON.stringify({ same: a.id === b.id, other: c.id !== a.id, rows: (await chargesFor(db, 'c1')).length }));
      await close();
    `;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: app, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { same: true, other: true, rows: 2 });
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});
