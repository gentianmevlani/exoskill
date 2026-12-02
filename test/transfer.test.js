import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCatalog, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';

const shipped = [{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }];
const crm = path.join(PKG_ROOT, 'demo', 'crm');
const haveDeps = fs.existsSync(path.join(crm, 'node_modules', 'drizzle-orm'));

function tree(files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-tree-')));
  for (const [f, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), src);
  }
  return root;
}

test('Class.method anchors resolve to the method line, and report a missing method', () => {
  const root = tree({ 'r.js': 'export class Repo {\n  constructor() {}\n  async restore(id) {}\n}\n' });
  assert.deepEqual(code.resolveAnchor(root, { kind: 'symbol', name: 'Repo.restore', file: 'r.js' }), { ok: true, where: 'r.js:3' });
  assert.match(code.resolveAnchor(root, { kind: 'symbol', name: 'Repo.purge', file: 'r.js' }).reason, /has no method purge/);
});

test('behaviors with `when` apply only when their param is set', () => {
  const bs = [{ id: 'a' }, { id: 'rel', when: 'related' }];
  assert.deepEqual(code.activeBehaviors(bs, {}).map((b) => b.id), ['a']);
  assert.deepEqual(code.activeBehaviors(bs, { related: 'orders' }).map((b) => b.id), ['a', 'rel']);
});

test('raw SQL on a bound table is reported as unknown, using the SQL table name', () => {
  const root = tree({
    's.js': "export const people = pgTable('customers', {});\n",
    'q.js': 'const a = db.select().from(people);\nconst b = await db.execute(sql`select * from customers`);\n',
  });
  const r = code.resolveAnchor(root, { kind: 'query_on', table: 'people', file: 's.js' });
  assert.match(r.where, /1 ORM queries on people, 1 raw SQL/);
  assert.equal(r.unknown.length, 1);
  assert.match(r.unknown[0], /^q\.js:2 /);
});

function crmApp() {
  const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-crm-')));
  fs.cpSync(path.join(crm, 'baseline'), app, { recursive: true });
  fs.symlinkSync(path.join(crm, 'node_modules'), path.join(app, 'node_modules'));
  const g = (...a) => spawnSync('git', a, { cwd: app });
  g('init', '-q'); g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
  return app;
}
const UD = { restore_policy: 'inline: admin of same tenant', schema: 'src/db/schema.js', module: 'src/repo/customers.js', db: 'src/db/client.js', remove: 'CustomerRepo.delete', restore: 'CustomerRepo.restore', related: 'orders' };

test('search cannot be added without undo-delete on the same table', { skip: !haveDeps && 'npm install in demo/crm' }, () => {
  const app = crmApp();
  try {
    const search = loadCatalog(shipped).find((e) => e.id === 'search');
    assert.throws(() => code.add(search, { root: app, on: 'customers', params: { schema: 'src/db/schema.js', module: 'src/repo/customers.js' }, tests: 'agent' }), /requires undo-delete@customers/);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('CRM mutation: restore without tenant scope goes red, scoped restore goes green', { skip: !haveDeps && 'npm install in demo/crm' }, () => {
  const app = crmApp();
  try {
    const ud = loadCatalog(shipped).find((e) => e.id === 'undo-delete');
    const { dir } = code.add(ud, { root: app, on: 'customers', params: UD, tests: 'agent' });
    fs.cpSync(path.join(crm, 'implementation'), app, { recursive: true });
    fs.copyFileSync(path.join(crm, 'agent-tests', 'undo-delete.test.js'), path.join(dir, 'verify', 'undo-delete.test.js'));
    const f = path.join(app, 'src', 'repo', 'customers.js');
    const good = fs.readFileSync(f, 'utf8');
    const broken = good.replace('.where(and(this.inTenant(), eq(customers.id, id), isNotNull(customers.deletedAt)))', '.where(and(eq(customers.id, id), isNotNull(customers.deletedAt)))');
    assert.notEqual(broken, good, 'mutation applied');
    fs.writeFileSync(f, broken);
    const red = code.verify(app, 'undo-delete@customers');
    assert.equal(red.behaviors.find((b) => b.id === 'restore-authorized').result, 'fail');
    fs.writeFileSync(f, good);
    const green = code.verify(app, 'undo-delete@customers');
    assert.deepEqual(green.problems, []);
    assert.ok(green.unknowns.some((u) => /stats\.js/.test(u)));
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('restore policy: unbound is unknown; bound doc/section and enforcer must exist', () => {
  const root = tree({ 'docs/P.md': '## Restore\nadmins only\n', 'r.js': 'export class Repo {\n  restore() {}\n}\n' });
  const a = (rule) => code.resolveAnchor(root, { kind: 'policy', rule, enforced_by: 'Repo.restore', file: 'r.js' });
  const unbound = a('{{restore_policy}}');
  assert.equal(unbound.ok, true);
  assert.match(unbound.unknown[0], /authorization model not bound/);
  assert.match(a('docs/P.md#Restore').where, /enforced by r\.js:2/);
  assert.match(a('docs/P.md#Nope').reason, /no section/);
  assert.match(a('docs/Missing.md').reason, /not found/);
  assert.equal(a('inline: admins').ok, true);
});

test('before-install proof keeps helper files next to the tests', { skip: !haveDeps && 'npm install in demo/crm' }, () => {
  const app = crmApp();
  try {
    const ud = loadCatalog(shipped).find((e) => e.id === 'undo-delete');
    const { dir } = code.add(ud, { root: app, on: 'customers', params: UD, tests: 'agent' });
    fs.cpSync(path.join(crm, 'implementation'), app, { recursive: true });
    const t = fs.readFileSync(path.join(crm, 'agent-tests', 'undo-delete.test.js'), 'utf8');
    fs.writeFileSync(path.join(dir, 'verify', 'helper.js'), "export const ADMIN = { tenantId: 'acme', role: 'admin' };\n");
    fs.writeFileSync(path.join(dir, 'verify', 'undo-delete.test.js'), "import { ADMIN } from './helper.js';\n" + t.replace("const admin = { tenantId: 'acme', role: 'admin' };", 'const admin = ADMIN;'));
    const r = code.verify(app, 'undo-delete@customers', { doProve: true });
    assert.deepEqual(r.problems, []);
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});
