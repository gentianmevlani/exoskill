import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';
import { loadCatalog, fill, resolveParams, PKG_ROOT } from '../src/abilities/catalog.js';
import * as code from '../src/abilities/code.js';
import { normalizeCheck, validateCheck } from '../src/checks.js';

const shipped = [{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }];
const fixture = path.join(PKG_ROOT, 'demo', 'catalog', 'cursor-pagination');
const deps = path.join(PKG_ROOT, 'demo', 'undo-delete', 'node_modules');
const skip = !fs.existsSync(path.join(deps, 'drizzle-orm')) && 'run npm install in demo/undo-delete';
const ID = 'cursor-pagination@articles';
const BEHAVIORS = ['stable-pages', 'limit-capped', 'malformed-cursor-rejected', 'last-page-ends', 'where-respected'];
const all = (result) => Object.fromEntries(BEHAVIORS.map((b) => [b, result]));

function makeApp() {
  const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ab-page-')));
  fs.cpSync(path.join(fixture, 'baseline'), app, { recursive: true });
  fs.symlinkSync(deps, path.join(app, 'node_modules'));
  const g = (...a) => spawnSync('git', a, { cwd: app });
  g('init', '-q'); g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
  return app;
}
const entry = () => loadCatalog(shipped).find((e) => e.id === 'cursor-pagination');
const results = (v) => Object.fromEntries(v.behaviors.map((b) => [b.id, b.result]));

function checks() {
  const e = entry();
  const { params } = resolveParams(e.doc.params, { table: 'articles' });
  const doc = YAML.parse(fill(fs.readFileSync(path.join(e.dir, 'checks', 'cursor-pagination.yaml.tmpl'), 'utf8'), params));
  return doc.checks.map((c) => ({ ...normalizeCheck(c, doc.skill, 't'), invariant: c.invariant }));
}

test('cursor-pagination checks pass their own examples and fire on deliberately bad files only', () => {
  const cs = checks();
  assert.deepEqual(cs.map((c) => c.id), ['no-offset-select', 'no-offset-query']);
  for (const c of cs) assert.deepEqual(validateCheck(c), { ok: true }, c.id);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-page-checks-'));
  try {
    fs.writeFileSync(path.join(dir, 'bad-select.js'), [
      'export const a = (db) => db.select().from(articles).orderBy(articles.id).limit(10).offset(20);',
      'export const b = (db, n) => db.select({ id: articles.id }).from(articles)',
      '  .where(eq(articles.authorId, "x"))',
      '  .offset(n);',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'bad-query.js'), [
      'export const a = (db) => db.query.articles.findMany({ limit: 10, offset: 20 });',
      'export const b = (db, offset) => db.query.articles.findMany({ offset, limit: 10 });',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'fine.js'), [
      'export const a = (db) => db.select().from(articles).orderBy(articles.id).limit(10);',
      'export const b = (db) => db.select().from(comments).limit(10).offset(20);', // another table
      'export const c = (db) => db.query.articles.findMany({ limit: 10 });',
      'export const d = (db) => db.query.comments.findMany({ limit: 10, offset: 20 });',
      'export const e = (list) => list.offset(3);',
      '',
    ].join('\n'));
    assert.deepEqual(code.runChecks(dir, cs).map((f) => `${f.file}:${f.line} ${f.check}`), [
      'bad-query.js:1 no-offset-query', 'bad-query.js:2 no-offset-query',
      'bad-select.js:1 no-offset-select', 'bad-select.js:2 no-offset-select',
    ]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  // The fixture app: offset paging before, none after.
  const hits = (d) => code.runChecks(path.join(fixture, d), cs).map((f) => `${f.file}:${f.line} ${f.check}`);
  assert.deepEqual(hits('baseline'), ['src/articles.js:11 no-offset-select']);
  assert.deepEqual(hits('implementation'), []);
});

test('cursor-pagination: component is written, the wired app verifies, every behavior is proven against the tree before install', { skip }, () => {
  const app = makeApp();
  try {
    const r = code.add(entry(), { root: app, on: 'articles' });
    assert.equal(r.id, ID);
    assert.deepEqual(r.files, ['src/articles.pagination.js']);
    const component = fs.readFileSync(path.join(app, 'src/articles.pagination.js'), 'utf8');
    assert.match(component, /import \{ articles \} from '\.\/schema\.js'/);
    assert.match(component, /export const MAX_LIMIT = 100;/);
    assert.doesNotMatch(component, /\{\{/, 'no unfilled template slots');

    // The component works on its own, but the app still pages by offset: the invariant keeps verify red.
    const unwired = code.verify(app, ID);
    assert.equal(unwired.ok, false);
    assert.deepEqual(results(unwired), all('pass'));
    assert.deepEqual(unwired.findings.map((f) => `${f.file}:${f.line} ${f.check} ${f.invariant}`), ['src/articles.js:11 no-offset-select no-offset']);

    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const v = code.verify(app, ID, { doProve: true });
    assert.deepEqual(v.problems, []);
    assert.equal(v.state, 'pass');
    assert.deepEqual(v.findings, []);
    assert.deepEqual(v.anchors.filter((a) => !a.ok), []);
    assert.deepEqual(results(v), all('pass'));
    assert.equal(v.proof.ok, true);
    assert.deepEqual(v.proof.rows.map((p) => [p.behavior, p.kind, p.before, p.ok]), BEHAVIORS.map((b) => [b, 'adds', 'fail', true]));
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('cursor-pagination mutations: verify goes red on the behavior each break violates', { skip }, () => {
  const app = makeApp();
  try {
    code.add(entry(), { root: app, on: 'articles' });
    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const f = path.join(app, 'src/articles.pagination.js');
    const good = fs.readFileSync(f, 'utf8');
    const mutate = (from, to) => {
      const next = good.replace(from, to);
      assert.notEqual(next, good, `mutation applied: ${from}`);
      fs.writeFileSync(f, next);
      const v = code.verify(app, ID);
      assert.equal(v.ok, false);
      return results(v);
    };

    // The cursor row is included again: every page repeats the last row of the one before.
    assert.deepEqual(mutate("import { and, asc, gt, sql } from 'drizzle-orm';", "import { and, asc, gte as gt, sql } from 'drizzle-orm';"), {
      'stable-pages': 'fail', 'limit-capped': 'fail', 'malformed-cursor-rejected': 'fail', 'last-page-ends': 'fail', 'where-respected': 'fail',
    });
    // No cap on the page size.
    assert.deepEqual(mutate('Math.min(limit, MAX_LIMIT)', 'limit'), { ...all('pass'), 'limit-capped': 'fail' });
    // A cursor that does not decode is treated as "first page" instead of being refused.
    assert.deepEqual(mutate('const afterId = after === undefined || after === null ? null : decodeCursor(after);',
      'let afterId = null;\n  try { afterId = after === undefined || after === null ? null : decodeCursor(after); } catch { afterId = null; }'),
    { ...all('pass'), 'malformed-cursor-rejected': 'fail' });
    // The last page still hands out a cursor.
    assert.deepEqual(mutate('rows.length > size ? encodeCursor', 'items.length ? encodeCursor'), { ...all('pass'), 'last-page-ends': 'fail' });
    // The where condition is dropped once a cursor is given.
    assert.deepEqual(mutate('and(where === undefined ? undefined : sql`(${where})`, afterId === null ? undefined : gt(articles.id, afterId))', 'afterId === null ? where : gt(articles.id, afterId)'),
      { ...all('pass'), 'where-respected': 'fail' });
    assert.equal(mutate('.orderBy(asc(articles.id))', '')['stable-pages'], 'fail');

    // Wiring break: the app goes back to offset paging.
    fs.writeFileSync(f, good);
    assert.deepEqual(code.verify(app, ID).problems, []);
    fs.copyFileSync(path.join(fixture, 'baseline', 'src', 'articles.js'), path.join(app, 'src', 'articles.js'));
    const back = code.verify(app, ID);
    assert.equal(back.ok, false);
    assert.ok(back.problems.some((p) => /^src\/articles\.js:11 no-offset-select: OFFSET paging on articles/.test(p)), back.problems.join('\n'));
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});

test('cursor-pagination: the wired fixture app lists by cursor', { skip }, () => {
  const app = makeApp();
  try {
    code.add(entry(), { root: app, on: 'articles' });
    fs.cpSync(path.join(fixture, 'implementation'), app, { recursive: true });
    const script = `
      import { openDb } from './src/db.js';
      import { create, list } from './src/articles.js';
      const { db, close } = await openDb();
      for (let i = 0; i < 5; i++) await create(db, { title: 't' + i, authorId: i % 2 ? 'bob' : 'ann' });
      const p1 = await list(db, { authorId: 'ann', limit: 2 });
      const p2 = await list(db, { authorId: 'ann', limit: 2, after: p1.nextCursor });
      console.log(JSON.stringify({ p1: p1.items.map((r) => r.title), p2: p2.items.map((r) => r.title), end: p2.nextCursor }));
      await close();
    `;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: app, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { p1: ['t0', 't2'], p2: ['t4'], end: null });
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
});
