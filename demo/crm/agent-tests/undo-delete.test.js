// Agent-written behavior tests for undo-delete@customers in the CRM app.
// The package's template assumes create/list/get/remove/restore module functions; this app has a
// tenant-scoped repository behind an API router, so the tests drive the API like a client would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (p) => import(pathToFileURL(path.resolve(process.cwd(), p)).href);
const { connect } = await load('src/db/client.js');
const { handle } = await load('src/api.js');
const { CustomerRepo } = await load('src/repo/customers.js');

const admin = { tenantId: 'acme', role: 'admin' };
const viewer = { tenantId: 'acme', role: 'viewer' };
const otherAdmin = { tenantId: 'globex', role: 'admin' };
const call = (db, ctx, method, p, body) => handle(db, ctx, { method, path: p, body });
const newCustomer = async (db) => (await call(db, admin, 'POST', '/customers', { name: 'Ada', email: 'ada@acme.test' })).body;

test('delete-hides: deleted customer is gone from list and lookup', async () => {
  const { db, close } = await connect();
  try {
    const c = await newCustomer(db);
    assert.equal((await call(db, admin, 'DELETE', `/customers/${c.id}`)).status, 204);
    assert.equal((await call(db, admin, 'GET', `/customers/${c.id}`)).status, 404);
    assert.equal((await call(db, admin, 'GET', '/customers')).body.some((x) => x.id === c.id), false);
  } finally { await close(); }
});

test('restore-keeps-identity: admin restores the same customer', async () => {
  const { db, close } = await connect();
  try {
    const c = await newCustomer(db);
    await call(db, admin, 'DELETE', `/customers/${c.id}`);
    assert.equal((await call(db, admin, 'POST', `/customers/${c.id}/restore`)).status, 200);
    const back = (await call(db, admin, 'GET', `/customers/${c.id}`)).body;
    assert.deepEqual({ id: back.id, name: back.name, email: back.email, tenantId: back.tenantId },
      { id: c.id, name: c.name, email: c.email, tenantId: c.tenantId });
  } finally { await close(); }
});

test('restore-authorized: viewers and other tenants cannot restore; admins can', async () => {
  const { db, close } = await connect();
  try {
    const c = await newCustomer(db);
    await call(db, admin, 'DELETE', `/customers/${c.id}`);
    assert.equal((await call(db, viewer, 'POST', `/customers/${c.id}/restore`)).status, 403);
    assert.notEqual((await call(db, otherAdmin, 'POST', `/customers/${c.id}/restore`)).status, 200);
    assert.equal((await call(db, admin, 'GET', `/customers/${c.id}`)).status, 404, 'still hidden');
    // Positive control, so this test cannot pass on an app with no restore at all.
    assert.equal((await call(db, admin, 'POST', `/customers/${c.id}/restore`)).status, 200);
  } finally { await close(); }
});

test('survives-restart: deleted and restored state persist across reconnect', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-restart-'));
  try {
    let { db, close } = await connect({ dataDir });
    const c = await newCustomer(db);
    await call(db, admin, 'DELETE', `/customers/${c.id}`);
    await close();
    ({ db, close } = await connect({ dataDir }));
    assert.equal((await call(db, admin, 'GET', `/customers/${c.id}`)).status, 404);
    assert.equal((await call(db, admin, 'POST', `/customers/${c.id}/restore`)).status, 200);
    await close();
    ({ db, close } = await connect({ dataDir }));
    assert.equal((await call(db, admin, 'GET', `/customers/${c.id}`)).status, 200);
    await close();
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('restore-keeps-relationships: orders survive delete and restore unchanged', async () => {
  const { db, close } = await connect();
  try {
    const repo = new CustomerRepo(db, admin);
    const c = await newCustomer(db);
    await repo.addOrder(c.id, 120);
    await repo.addOrder(c.id, 80);
    const before = (await call(db, admin, 'GET', `/customers/${c.id}/orders`)).body;
    await call(db, admin, 'DELETE', `/customers/${c.id}`);
    assert.equal((await call(db, admin, 'POST', `/customers/${c.id}/restore`)).status, 200);
    const after = (await call(db, admin, 'GET', `/customers/${c.id}/orders`)).body;
    assert.deepEqual(after, before);
    assert.equal(after.length, 2);
  } finally { await close(); }
});
