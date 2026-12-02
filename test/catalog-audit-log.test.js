// End-to-end test of the audit-log package on its fixture app (demo/catalog/audit-log).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';
import { validateCheck } from '../src/checks.js';

const shipped = [{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }];
const fixture = path.join(PKG_ROOT, 'demo', 'catalog', 'audit-log');
const deps = path.join(PKG_ROOT, 'demo', 'undo-delete', 'node_modules');
const skip = !fs.existsSync(path.join(deps, 'drizzle-orm')) && 'run npm install in demo/undo-delete';
const ID = 'audit-log@tasks';

function makeApp() {
  const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-audit-')));
  fs.cpSync(path.join(fixture, 'baseline'), app, { recursive: true });
  fs.symlinkSync(deps, path.join(app, 'node_modules'));
  const g = (...a) => spawnSync('git', a, { cwd: app });
  g('init', '-q'); g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
  return app;
}
const entry = () => loadCatalog(shipped).find((e) => e.id === 'audit-log');
const results = (v) => Object.fromEntries(v.behaviors.map((b) => [b.id, b.result]));
const ADDS = ['create-audited', 'update-audited', 'delete-audited', 'audit-survives-restart', 'failed-write-leaves-no-entry'];
const ALL_PASS = Object.fromEntries(['writes-still-work', ...ADDS].map((b) => [b, 'pass']));

test('audit-log: component is written, the wired app verifies, every test is proven on the baseline', { skip }, () => {
  const app = makeApp();
  try {
    const r = code.add(entry(), { root: app, on: 'tasks' });
    assert.deepEqual(r.files, ['src/tasks.audit.js']);
    const component = fs.readFileSync(path.join(app, 'src/tasks.audit.js'), 'utf8');
    assert.match(component, /import \{ tasks, auditLog \} from '\.\/schema\.js'/);
    assert.doesNotMatch(component, /\{\{/);

    // Before wiring: no audit table (drift), direct writes (findings), nothing logged (adds fail).
    const before = code.verify(app, ID, { doProve: true });
    assert.equal(before.ok, false);
    assert.deepEqual(results(before), { ...Object.fromEntries(ADDS.map((b) => [b, 'fail'])), 'writes-still-work': 'pass' });
    assert.deepEqual(before.anchors.filter((a) => !a.ok).map((a) => a.name), ['audit_table', 'actor']);
    assert.deepEqual(before.findings.map((f) => `${f.file}:${f.line} ${f.check}`), [
      'src/tasks.js:6 audited-writes-only', 'src/tasks.js:16 audited-writes-only', 'src/tasks.js:21 audited-writes-only',
    ]);

    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const v = code.verify(app, ID, { doProve: true });
    assert.deepEqual(v.problems, []);
    assert.equal(v.state, 'pass');
    assert.deepEqual(results(v), ALL_PASS);
    assert.deepEqual(v.proof.rows.map((p) => [p.behavior, p.kind, p.before, p.ok]), [
      ['writes-still-work', 'preserves', 'pass', true],
      ...ADDS.map((b) => [b, 'adds', 'fail', true]),
    ]);
    assert.ok(v.anchors.every((a) => a.ok), JSON.stringify(v.anchors));
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('audit-log mutations: verify goes red on the behavior that was broken', { skip }, () => {
  const app = makeApp();
  try {
    code.add(entry(), { root: app, on: 'tasks' });
    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const componentPath = path.join(app, 'src/tasks.audit.js');
    const component = fs.readFileSync(componentPath, 'utf8');
    const mutate = (edit) => {
      const next = edit(component);
      assert.notEqual(next, component, 'mutation changed the component');
      fs.writeFileSync(componentPath, next);
      const v = code.verify(app, ID);
      fs.writeFileSync(componentPath, component);
      return v;
    };
    const swap = (from, to) => (src) => { assert.ok(src.includes(from), `component contains: ${from}`); return src.replace(from, to); };

    // 1. The actor is dropped: every entry is attributed to the same placeholder.
    let v = mutate(swap('actor: requireActor(actor),', "actor: 'system',"));
    assert.deepEqual(results(v), { ...ALL_PASS, 'create-audited': 'fail', 'update-audited': 'fail', 'delete-audited': 'fail', 'audit-survives-restart': 'fail', 'failed-write-leaves-no-entry': 'fail' });

    // 2. Deletes are no longer recorded: only the delete behaviors go red.
    v = mutate(swap("await record(tx, { rowId: id, action: 'delete', actor, before });", ''));
    assert.deepEqual(results(v), { ...ALL_PASS, 'delete-audited': 'fail', 'audit-survives-restart': 'fail' });

    // 3. The entry is written first and outside a transaction: a rejected create leaves an orphan entry.
    v = mutate((src) => {
      const start = src.indexOf('export async function auditedCreate');
      const end = src.indexOf('/**', start);
      return src.slice(0, start) + [
        'export async function auditedCreate(db, actor, values) {',
        "  await record(db, { rowId: 'pending', action: 'create', actor, after: values });",
        '  // abilities-ignore audited-writes-only',
        '  const [row] = await db.insert(tasks).values(values).returning();',
        '  return row;',
        '}',
        '',
        '',
      ].join('\n') + src.slice(end);
    });
    assert.equal(results(v)['failed-write-leaves-no-entry'], 'fail');
    assert.equal(results(v)['writes-still-work'], 'pass');

    v = mutate((src) => 'const withoutTransaction = (db, work) => work(db);\n' +
      src.replaceAll('return db.transaction(async (tx) => {', 'return withoutTransaction(db, async (tx) => {'));
    assert.equal(results(v)['failed-write-leaves-no-entry'], 'fail');

    // 4. The wiring writes directly again: the check names the line and the create behavior goes red.
    const modulePath = path.join(app, 'src/tasks.js');
    const wired = fs.readFileSync(modulePath, 'utf8');
    fs.writeFileSync(modulePath, wired.replace('return auditedCreate(db, actor, values);', 'const [row] = await db.insert(tasks).values(values).returning();\n  return row;'));
    v = code.verify(app, ID);
    assert.equal(results(v)['create-audited'], 'fail');
    assert.equal(results(v)['writes-still-work'], 'pass');
    assert.deepEqual(v.findings.map((f) => `${f.file}:${f.line} ${f.check}`), ['src/tasks.js:7 audited-writes-only']);
    fs.writeFileSync(modulePath, wired);

    assert.deepEqual(code.verify(app, ID).problems, []);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('audit-log check: trusted, fires on direct writes anywhere but the component', { skip }, () => {
  const app = makeApp();
  try {
    code.add(entry(), { root: app, on: 'tasks' });
    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const checks = code.loadInstallChecks(code.loadInstall(app, ID));
    assert.deepEqual(checks.map((c) => [c.id, c.invariant]), [['audited-writes-only', 'writes-go-through-audit']]);
    for (const c of checks) assert.deepEqual(validateCheck(c), { ok: true }, c.id);
    assert.deepEqual(code.runChecks(app, checks), [], 'component (opted out line by line) and wired module are clean');

    fs.writeFileSync(path.join(app, 'src/admin.js'), [
      "import { eq } from 'drizzle-orm';",
      "import { tasks, auditLog } from './schema.js';",
      "export const seed = (db) => db.insert(tasks).values({ title: 'seed' });",
      'export const finish = (db, id) => db.update(tasks).set({ done: true }).where(eq(tasks.id, id));',
      'export const purge = (db) => db.delete(tasks);',
      'export const read = (db) => db.select().from(tasks);',
      "export const note = (db) => db.insert(auditLog).values({ tableName: 'x', rowId: '1', action: 'note', actor: 'a' });",
      '',
    ].join('\n'));
    assert.deepEqual(code.runChecks(app, checks).map((f) => `${f.file}:${f.line} ${f.check}`), [
      'src/admin.js:3 audited-writes-only', 'src/admin.js:4 audited-writes-only', 'src/admin.js:5 audited-writes-only',
    ]);
    const v = code.verify(app, ID);
    assert.equal(v.ok, false);
    assert.equal(v.problems.filter((p) => p.startsWith('src/admin.js:')).length, 3);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});
