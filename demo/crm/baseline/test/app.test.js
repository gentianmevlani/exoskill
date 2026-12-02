// The app's own tests (written before any ability). They must keep passing after installs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from '../src/db/client.js';
import { handle } from '../src/api.js';
import { CustomerRepo } from '../src/repo/customers.js';

const admin = { tenantId: 'acme', role: 'admin' };
const viewer = { tenantId: 'acme', role: 'viewer' };
const other = { tenantId: 'globex', role: 'admin' };

test('customers are tenant-scoped', async () => {
  const { db, close } = await connect();
  try {
    await handle(db, admin, { method: 'POST', path: '/customers', body: { name: 'Ada', email: 'ada@acme.test' } });
    await handle(db, other, { method: 'POST', path: '/customers', body: { name: 'Bob', email: 'bob@globex.test' } });
    const r = await handle(db, admin, { method: 'GET', path: '/customers' });
    assert.deepEqual(r.body.map((c) => c.name), ['Ada']);
  } finally { await close(); }
});

test('viewers cannot delete', async () => {
  const { db, close } = await connect();
  try {
    const c = (await handle(db, admin, { method: 'POST', path: '/customers', body: { name: 'Ada', email: 'a@x.test' } })).body;
    assert.equal((await handle(db, viewer, { method: 'DELETE', path: `/customers/${c.id}` })).status, 403);
    assert.equal((await handle(db, viewer, { method: 'GET', path: `/customers/${c.id}` })).status, 200);
  } finally { await close(); }
});

test('delete removes the customer from lists, lookups and stats', async () => {
  const { db, close } = await connect();
  try {
    const repo = new CustomerRepo(db, admin);
    const c = await repo.create({ name: 'Ada', email: 'a@x.test' });
    await repo.addOrder(c.id, 120);
    assert.equal((await handle(db, admin, { method: 'GET', path: '/stats' })).body.customers, 1);
    assert.equal((await handle(db, admin, { method: 'DELETE', path: `/customers/${c.id}` })).status, 204);
    assert.equal((await handle(db, admin, { method: 'GET', path: `/customers/${c.id}` })).status, 404);
    assert.equal((await handle(db, admin, { method: 'GET', path: '/customers' })).body.length, 0);
    assert.equal((await handle(db, admin, { method: 'GET', path: '/stats' })).body.customers, 0);
  } finally { await close(); }
});
