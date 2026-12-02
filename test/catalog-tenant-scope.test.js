// End-to-end test of the tenant-scope package on its fixture app (demo/catalog/tenant-scope).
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
const fixture = path.join(PKG_ROOT, 'demo', 'catalog', 'tenant-scope');
const deps = path.join(PKG_ROOT, 'demo', 'undo-delete', 'node_modules');
const skip = !fs.existsSync(path.join(deps, 'drizzle-orm')) && 'run npm install in demo/undo-delete';
const ID = 'tenant-scope@projects';

function makeApp() {
  const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-tenant-')));
  fs.cpSync(path.join(fixture, 'baseline'), app, { recursive: true });
  fs.symlinkSync(deps, path.join(app, 'node_modules'));
  const g = (...a) => spawnSync('git', a, { cwd: app });
  g('init', '-q'); g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
  return app;
}
const entry = () => loadCatalog(shipped).find((e) => e.id === 'tenant-scope');
const results = (v) => Object.fromEntries(v.behaviors.map((b) => [b.id, b.result]));
const ALL_PASS = { 'tenant-reads-own': 'pass', 'tenant-isolated-reads': 'pass', 'tenant-isolated-writes': 'pass', 'create-stamps-tenant': 'pass' };

test('tenant-scope: component is written, the wired app verifies, every test is proven on the baseline', { skip }, () => {
  const app = makeApp();
  try {
    const r = code.add(entry(), { root: app, on: 'projects' });
    assert.deepEqual(r.files, ['src/projects.tenant.js']);
    const component = fs.readFileSync(path.join(app, 'src/projects.tenant.js'), 'utf8');
    assert.match(component, /import \{ projects \} from '\.\/schema\.js'/);
    assert.doesNotMatch(component, /\{\{/);

    // Before wiring: the leaky app is red on the behaviors and on the checks.
    const before = code.verify(app, ID, { doProve: true });
    assert.equal(before.ok, false);
    assert.deepEqual(results(before), { 'tenant-reads-own': 'pass', 'tenant-isolated-reads': 'fail', 'tenant-isolated-writes': 'fail', 'create-stamps-tenant': 'fail' });
    assert.deepEqual(before.findings.map((f) => `${f.file}:${f.line} ${f.check}`), [
      'src/projects.js:15 reads-scoped-to-tenant-select', 'src/projects.js:20 writes-scoped-to-tenant', 'src/projects.js:25 writes-scoped-to-tenant',
    ]);

    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const v = code.verify(app, ID, { doProve: true });
    assert.deepEqual(v.problems, []);
    assert.equal(v.state, 'pass');
    assert.deepEqual(results(v), ALL_PASS);
    assert.deepEqual(v.proof.rows.map((p) => [p.behavior, p.kind, p.before, p.ok]), [
      ['tenant-reads-own', 'preserves', 'pass', true],
      ['tenant-isolated-reads', 'adds', 'fail', true],
      ['tenant-isolated-writes', 'adds', 'fail', true],
      ['create-stamps-tenant', 'adds', 'fail', true],
    ]);
    assert.ok(v.anchors.every((a) => a.ok), JSON.stringify(v.anchors));
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('tenant-scope mutations: verify goes red on the behavior that was broken', { skip }, () => {
  const app = makeApp();
  try {
    code.add(entry(), { root: app, on: 'projects' });
    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const componentPath = path.join(app, 'src/projects.tenant.js');
    const component = fs.readFileSync(componentPath, 'utf8');
    const mutate = (from, to) => {
      assert.ok(component.includes(from), `component contains: ${from}`);
      fs.writeFileSync(componentPath, component.replace(from, to));
      const v = code.verify(app, ID);
      fs.writeFileSync(componentPath, component);
      return v;
    };

    // 1. The component stops filtering: reads and writes cross tenants. The checks cannot see it; the tests do.
    let v = mutate('return and(eq(projects.tenantId, requireTenant(tenantId)), where == null ? undefined : sql`(${where})`);', 'requireTenant(tenantId); return where;');
    assert.deepEqual(v.findings, []);
    // (create-stamps-tenant also fails: it ends by listing the other tenant, which now sees the row.)
    assert.deepEqual(results(v), { 'tenant-reads-own': 'pass', 'tenant-isolated-reads': 'fail', 'tenant-isolated-writes': 'fail', 'create-stamps-tenant': 'fail' });

    // 2. Insert trusts the caller's values again: only stamping goes red.
    v = mutate('.map((v) => ({ ...v, tenantId: own }))', '.map((v) => ({ tenantId: own, ...v }))');
    assert.deepEqual(results(v), { ...ALL_PASS, 'create-stamps-tenant': 'fail' });
    assert.deepEqual(v.problems, ['behavior create-stamps-tenant test fails']);

    // 3. The wiring reads by id without the tenant: the read behavior and the read check both say so.
    const modulePath = path.join(app, 'src/projects.js');
    const wired = fs.readFileSync(modulePath, 'utf8');
    fs.writeFileSync(modulePath, wired.replace('await selectScoped(db, tenantId, eq(projects.id, id))', 'await db.select().from(projects).where(eq(projects.id, id))'));
    v = code.verify(app, ID);
    assert.deepEqual(results(v), { ...ALL_PASS, 'tenant-isolated-reads': 'fail' });
    assert.deepEqual(v.findings.map((f) => f.check), ['reads-scoped-to-tenant-select']);
    fs.writeFileSync(modulePath, wired);

    assert.deepEqual(code.verify(app, ID).problems, []);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('tenant-scope checks: each is trusted, fires on an unscoped query and is silent on a scoped one', { skip }, () => {
  const app = makeApp();
  try {
    code.add(entry(), { root: app, on: 'projects' });
    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const checks = code.loadInstallChecks(code.loadInstall(app, ID));
    assert.deepEqual(checks.map((c) => c.id), ['reads-scoped-to-tenant-select', 'reads-scoped-to-tenant-query', 'writes-scoped-to-tenant']);
    for (const c of checks) assert.deepEqual(validateCheck(c), { ok: true }, c.id);
    assert.deepEqual(code.runChecks(app, checks), [], 'component and wired module are clean');

    fs.writeFileSync(path.join(app, 'src/report.js'), [
      "import { eq } from 'drizzle-orm';",
      "import { projects } from './schema.js';",
      "import { scoped } from './projects.tenant.js';",
      'export const all = (db) => db.select().from(projects);',
      'export const first = (db) => db.query.projects.findFirst();',
      "export const rename = (db, id) => db.update(projects).set({ name: 'x' }).where(eq(projects.id, id));",
      'export const purge = (db) => db.delete(projects);',
      'export const mine = (db, t) => db.select().from(projects).where(eq(projects.tenantId, t));',
      'export const one = (db, t, id) => db.select().from(projects).where(scoped(t, eq(projects.id, id))).limit(1);',
      'export const some = (db, t) => db.query.projects.findMany({ where: (p, { eq }) => eq(p.tenantId, t) });',
      'export const drop = (db, t, id) => db.delete(projects).where(scoped(t, eq(projects.id, id)));',
      '',
    ].join('\n'));
    assert.deepEqual(code.runChecks(app, checks).map((f) => `${f.file}:${f.line} ${f.check} ${f.invariant}`), [
      'src/report.js:4 reads-scoped-to-tenant-select reads-scoped-to-tenant',
      'src/report.js:5 reads-scoped-to-tenant-query reads-scoped-to-tenant',
      'src/report.js:6 writes-scoped-to-tenant writes-scoped-to-tenant',
      'src/report.js:7 writes-scoped-to-tenant writes-scoped-to-tenant',
    ]);
    const v = code.verify(app, ID);
    assert.equal(v.ok, false);
    assert.equal(v.problems.filter((p) => p.startsWith('src/report.js:')).length, 4);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});
