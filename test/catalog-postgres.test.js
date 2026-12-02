import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { loadCatalog, loadEntry, PKG_ROOT } from '../src/abilities/catalog.js';
import { add, readLock, runTests, upgrade, verify } from '../src/abilities/code.js';

const bin = process.env.REFLEXES_PG_BIN;
const deps = process.env.REFLEXES_PG_NODE_MODULES;
const skip = !(bin && deps) && 'set REFLEXES_PG_BIN and REFLEXES_PG_NODE_MODULES for native PostgreSQL';
const catalog = loadCatalog([{ dir: path.join(PKG_ROOT, 'catalog'), origin: 'shipped' }]);
const load = (file) => import(pathToFileURL(file).href);

async function interceptCommitReply(t, listenPath, databasePath, { disconnect = true } = {}) {
  let withheld = false;
  let observeReply;
  const reply = new Promise((resolve) => { observeReply = resolve; });
  const connections = new Set();
  const server = createServer((client) => {
    const database = createConnection(databasePath);
    connections.add(client);
    client.once('close', () => {
      connections.delete(client);
      database.destroy();
    });
    database.once('close', () => client.destroy());
    client.on('error', () => database.destroy());
    database.on('error', () => client.destroy());
    client.pipe(database);

    // PostgreSQL backend frames start with a type byte and a length that includes its four bytes.
    let pending = Buffer.alloc(0);
    database.on('data', (chunk) => {
      if (withheld) return;
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 5) {
        const size = 1 + pending.readUInt32BE(1);
        if (pending.length < size) break;
        const frame = pending.subarray(0, size);
        pending = pending.subarray(size);
        if (frame[0] === 0x43 && frame.toString('utf8', 5) === 'COMMIT\0') {
          // Withhold CommandComplete and all subsequent bytes after PostgreSQL has committed.
          withheld = true;
          observeReply();
          if (disconnect) {
            client.destroy();
            database.destroy();
          }
          return;
        }
        client.write(frame);
      }
    });
  });
  const listening = once(server, 'listening');
  server.listen(listenPath);
  await listening;
  t.after(async () => {
    for (const client of connections) client.destroy();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  return { reply, get withheld() { return withheld; } };
}

test('catalog on native PostgreSQL', { skip, timeout: 60_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join('/tmp', 'reflex-pg-')); // Unix socket paths have a short OS limit.
  const data = path.join(root, 'data');
  const socket = path.join(root, 'sock');
  const serverLog = path.join(root, 'postgres.log');
  fs.mkdirSync(socket, { mode: 0o700 });
  const cli = (command, args) => {
    const r = spawnSync(path.join(bin, command), args, { encoding: 'utf8', timeout: 25_000 });
    assert.equal(r.status, 0, [command, r.error, r.stdout, r.stderr].filter(Boolean).join('\n'));
    return r.stdout;
  };
  const clients = [];
  let started = false;
  const startServer = () => {
    cli('pg_ctl', ['-D', data, '-l', serverLog, '-o', `-h '' -k ${socket}`, '-w', 'start']);
    started = true;
  };
  const stopServerImmediately = () => {
    cli('pg_ctl', ['-D', data, '-w', '-m', 'immediate', 'stop']);
    started = false;
  };
  function recoveryLogSince(offset) {
    const log = fs.readFileSync(serverLog).subarray(offset).toString('utf8');
    assert.match(log, /automatic recovery in progress/);
    return log;
  }
  try {
    cli('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
    startServer();
    const options = { host: socket, database: 'postgres', user: 'postgres', statement_timeout: 10_000 };
    const { default: pg } = await load(path.join(deps, 'pg/lib/index.js'));
    const { drizzle } = await load(path.join(deps, 'drizzle-orm/node-postgres/index.js'));
    const connect = async (overrides = {}) => {
      const client = new pg.Client({ ...options, ...overrides });
      clients.push(client);
      await client.connect();
      return client;
    };
    const app = path.join(root, 'app');
    fs.mkdirSync(path.join(app, 'src'), { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), '{"type":"module","dependencies":{"drizzle-orm":"*"}}');
    fs.symlinkSync(deps, path.join(app, 'node_modules'));
    const install = (ability, on) => add(catalog.find((entry) => entry.id === ability), { root: app, on });
    let admin = await connect();
    t.diagnostic((await admin.query('show server_version')).rows[0].server_version);

    const worker = (client, withIdempotency) => ({
      client,
      call: (key, operation) => withIdempotency(drizzle(client), 'customer-a', key, operation),
    });

    async function assertBlockedBy(blocker, ...waiters) {
      for (let i = 0; i < 100; i++) {
        const { rows } = await admin.query(`
          select bool_and($1::int = any(pg_blocking_pids(pid))) as blocked
          from unnest($2::int[]) as waiting(pid)`, [blocker.processID, waiters.map((client) => client.processID)]);
        if (rows[0].blocked) return;
        await delay(20);
      }
      assert.fail('all waiting connections must be blocked by the expected connection');
    }

    async function contendForKey(first, second, key, firstOperation, secondOperation, afterBlocked = () => {}) {
      let enter, release;
      const entered = new Promise((done) => { enter = done; });
      const held = new Promise((done) => { release = done; });
      const original = first.call(key, (tx) => firstOperation(tx, async () => {
        enter();
        await held;
      }));
      let waiting;
      try {
        await Promise.race([entered, original]);
        waiting = second.call(key, secondOperation);
        waiting.catch(() => {});
        await assertBlockedBy(first.client, second.client);
        await afterBlocked();
      } finally {
        release();
        await Promise.allSettled([original, waiting]);
      }
      return { original, waiting };
    }

    async function replayWhileInFlight(first, second, key, operation) {
      const { original, waiting } = await contendForKey(first, second, key, async (tx, waitForBlock) => {
        const result = await operation(tx);
        await waitForBlock();
        return result;
      }, () => assert.fail('waiting caller must replay without running the operation'));
      const result = await original;
      assert.deepEqual(await waiting, result);
      return result;
    }

    await t.test('idempotency serializes separate connections and isolates callers', async () => {
      const schema = 'src/idempotency-schema.js';
      fs.copyFileSync(path.join(PKG_ROOT, 'demo/catalog/idempotency-keys/implementation/src/schema.js'), path.join(app, schema));
      add(catalog.find(({ id }) => id === 'idempotency-keys'), { root: app, on: 'payments', params: { schema } });
      const { withIdempotency } = await load(path.join(app, 'src/payments.idempotency.js'));
      const { charges } = await load(path.join(app, schema));
      await admin.query(`
        create table charges (id serial primary key, customer_id text not null, amount integer not null);
        create table idempotency_keys (scope text not null, key text not null, result jsonb,
          created_at timestamptz not null default now(), primary key (scope, key));
      `);
      await admin.query('insert into idempotency_keys (scope, key, result) values ($1, $2, null)', [JSON.stringify(['payments', 'customer-a']), 'legacy-null']);
      await admin.query('alter table idempotency_keys add column completed boolean not null default true');
      const first = await connect();
      const second = await connect();
      const charge = (customerId) => async (tx) => {
        const [row] = await tx.insert(charges).values({ customerId, amount: 500 }).returning();
        return row;
      };
      const original = await replayWhileInFlight(worker(first, withIdempotency), worker(second, withIdempotency), 'shared', charge('customer-a'));
      const other = await withIdempotency(drizzle(second), 'customer-b', 'shared', charge('customer-b'));
      assert.equal(other.customerId, 'customer-b');
      assert.notEqual(other.id, original.id);
      assert.deepEqual((await admin.query('select customer_id from charges order by id')).rows.map((row) => row.customer_id), ['customer-a', 'customer-b']);
    });

    await t.test('idempotency rejects same-transaction in-flight reuse and replays completed null', async () => {
      const { withIdempotency } = await load(path.join(app, 'src/payments.idempotency.js'));
      const db = drizzle(admin);
      const unexpected = () => assert.fail('replay must never run the callback');
      await db.transaction(async (tx) => {
        const result = await withIdempotency(tx, 'customer-a', 'new-null', async (opTx) => {
          await assert.rejects(opTx.transaction((savepoint) =>
            withIdempotency(savepoint, 'customer-a', 'new-null', unexpected)), { code: 'IDEMPOTENCY_IN_FLIGHT' });
          return null;
        });
        assert.equal(result, null);
        assert.equal(await withIdempotency(tx, 'customer-a', 'new-null', unexpected), null);
      });
      assert.equal(await withIdempotency(db, 'customer-a', 'new-null', unexpected), null);
      assert.equal(await withIdempotency(db, 'customer-a', 'legacy-null', unexpected), null);

      await db.transaction(async (tx) => {
        let enter, release;
        const entered = new Promise((resolve) => { enter = resolve; });
        const held = new Promise((resolve) => { release = resolve; });
        const first = withIdempotency(tx, 'customer-a', 'same-handle', async () => {
          enter();
          await held;
          return 'done';
        });
        try {
          await Promise.race([entered, first]);
          await assert.rejects(withIdempotency(tx, 'customer-a', 'same-handle', unexpected), { code: 'IDEMPOTENCY_IN_FLIGHT' });
        } finally {
          release();
          await first;
        }
        assert.equal(await withIdempotency(tx, 'customer-a', 'same-handle', unexpected), 'done');
      });

      await assert.rejects(withIdempotency(db, 'customer-a', 'retry-after-rollback', (tx) =>
        withIdempotency(tx, 'customer-a', 'retry-after-rollback', unexpected)), { code: 'IDEMPOTENCY_IN_FLIGHT' });
      const retry = await withIdempotency(db, 'customer-a', 'retry-after-rollback', () => ({ retried: true }));
      assert.deepEqual(retry, { retried: true });
    });

    await t.test('upgrades installed idempotency keys from 0.2.0 to 0.3.0 without replaying work', async (upgradeTest) => {
      const appRoot = path.join(root, 'upgrade-app');
      const src = path.join(appRoot, 'src');
      fs.mkdirSync(src, { recursive: true });
      fs.copyFileSync(path.join(app, 'package.json'), path.join(appRoot, 'package.json'));
      fs.symlinkSync(deps, path.join(appRoot, 'node_modules'));
      fs.writeFileSync(path.join(appRoot, '.gitignore'), '/node_modules\n');
      const schemaPath = path.join(src, 'schema.js');
      const schema = fs.readFileSync(path.join(app, 'src/idempotency-schema.js'), 'utf8');
      fs.writeFileSync(schemaPath, schema.replace(/^  completed:.*\n/m, ''));
      const dbPath = path.join(src, 'db.js');
      const dbModule = `
        import { createHash, randomUUID } from 'node:crypto';
        import pg from 'pg';
        import { drizzle } from 'drizzle-orm/node-postgres';
        import * as schema from './schema.js';
        const options = ${JSON.stringify(options)};
        export async function openDb(dir) {
          const name = 'replay_' + createHash('sha256').update(dir ?? randomUUID()).digest('hex').slice(0, 24);
          const client = new pg.Pool({ ...options, options: '-c search_path=' + name });
          try {
            await client.query('create schema if not exists ' + name);
            await client.query(\`
              create table if not exists charges (id serial primary key, customer_id text not null, amount integer not null);
              create table if not exists idempotency_keys (scope text not null, key text not null, result jsonb,
                created_at timestamptz not null default now(), primary key (scope, key));
            \`);
            return { db: drizzle(client, { schema }), client, close: () => client.end() };
          } catch (error) { await client.end(); throw error; }
        }
      `;
      fs.writeFileSync(dbPath, dbModule);
      const run = (command, args) => {
        const r = spawnSync(command, args, { cwd: appRoot, encoding: 'utf8', timeout: 15_000 });
        assert.equal(r.status, 0, [r.error, r.stdout, r.stderr].filter(Boolean).join('\n'));
        return r.stdout;
      };
      run('git', ['init', '-q']);
      run('git', ['add', '.']);
      run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline']);
      const previous = loadEntry(path.join(PKG_ROOT, 'test/fixtures/idempotency-keys-0.2.0/ability.yaml'), 'fixture');
      const { id } = add(previous, { root: appRoot, on: 'payments' });
      const installed = () => readLock(appRoot).installs[id];
      assert.equal(installed().version, '0.2.0');
      assert.equal(installed().contractHash, '316f72762a67214b6352a29898b79e9ce2eebb833d093142cbd651670f752558');
      const before = verify(appRoot, id, { doProve: true });
      assert.deepEqual(before.problems, [], before.testOutput);
      const previousWorker = path.join(appRoot, 'previous-worker');
      fs.cpSync(src, previousWorker, { recursive: true });

      const onExistingDatabase = (body) => run(process.execPath, ['--input-type=module', '-e', `
        import assert from 'node:assert/strict';
        import { openDb } from './src/db.js';
        import { charges } from './src/schema.js';
        import { withIdempotency } from './src/payments.idempotency.js';
        const { db, client, close } = await openDb('upgrade-existing-keys');
        try { ${body} } finally { await close(); }
      `]);
      onExistingDatabase(`
        const charge = (amount, result) => async (tx) => {
          await tx.insert(charges).values({ customerId: 'customer-a', amount });
          return result;
        };
        assert.deepEqual(await withIdempotency(db, 'customer-a', 'saved-object', charge(500, { receipt: 'original' })), { receipt: 'original' });
        assert.equal(await withIdempotency(db, 'customer-a', 'saved-null', charge(600, null)), null);
        assert.equal(await withIdempotency(db, 'customer-a', 'saved-undefined', charge(700, undefined)), null);
        assert.equal(await withIdempotency(db, 'customer-a', 'saved-json-null', charge(800, { toJSON: () => null })), null);
        const legacy = await client.query('select key, result is null as sql_null from idempotency_keys order by key');
        assert.deepEqual(legacy.rows, [
          { key: 'saved-json-null', sql_null: false }, { key: 'saved-null', sql_null: true },
          { key: 'saved-object', sql_null: false }, { key: 'saved-undefined', sql_null: true },
        ]);
      `);
      // Run the documented DDL against those same rows before deploying the new package.
      onExistingDatabase(`await client.query('alter table idempotency_keys add column completed boolean not null default true');`);
      fs.writeFileSync(schemaPath, schema);
      fs.writeFileSync(dbPath, dbModule.replace('result jsonb,', 'result jsonb, completed boolean not null default true,'));
      const component = path.join(src, 'payments.idempotency.js');
      const localEdit = '// Kept by the app owner';
      fs.writeFileSync(component, fs.readFileSync(component, 'utf8').replace(/^.*\n/, `${localEdit}\n`));
      const next = catalog.find(({ id }) => id === 'idempotency-keys');
      const updated = upgrade(appRoot, id, next);
      assert.deepEqual([updated.from, updated.to, updated.conflicts, updated.files[0].state], ['0.2.0', '0.3.0', 0, 'merged']);
      assert.ok(fs.readFileSync(component, 'utf8').startsWith(localEdit));
      assert.equal(installed().version, '0.3.0');

      onExistingDatabase(`
        const unexpected = () => assert.fail('upgraded replay reran an existing operation');
        assert.deepEqual(await withIdempotency(db, 'customer-a', 'saved-object', unexpected), { receipt: 'original' });
        assert.equal(await withIdempotency(db, 'customer-a', 'saved-null', unexpected), null);
        assert.equal(await withIdempotency(db, 'customer-a', 'saved-undefined', unexpected), null);
        assert.equal(await withIdempotency(db, 'customer-a', 'saved-json-null', unexpected), null);
        assert.deepEqual((await client.query('select amount from charges order by id')).rows, [500, 600, 700, 800].map((amount) => ({ amount })));
        assert.deepEqual((await client.query('select completed from idempotency_keys order by key')).rows, [
          { completed: true }, { completed: true }, { completed: true }, { completed: true },
        ]);
      `);
      const after = verify(appRoot, id, { doProve: true });
      assert.deepEqual(after.problems, [], after.testOutput);

      const databaseSchema = onExistingDatabase("console.log((await client.query('select current_schema() as name')).rows[0].name);").trim();
      assert.match(databaseSchema, /^replay_[a-f0-9]{24}$/);
      const oldComponent = await load(path.join(previousWorker, 'payments.idempotency.js'));
      const newComponent = await load(component);
      const connectWorker = async ({ withIdempotency }, overrides = {}) =>
        worker(await connect({ options: `-c search_path=${databaseSchema}`, ...overrides }), withIdempotency);
      const oldWorker = await connectWorker(oldComponent);
      const newWorker = await connectWorker(newComponent);
      const { charges } = await load(schemaPath);

      await upgradeTest.test('old and new workers share keys safely on separate connections during a rolling deploy', async () => {
        const charge = (amount, result) => async (tx) => {
          await tx.insert(charges).values({ customerId: 'customer-a', amount });
          return result;
        };

        assert.equal(await replayWhileInFlight(oldWorker, newWorker, 'old-claims-first', charge(900, null)), null);
        const receipt = { receipt: 'from-new-worker' };
        assert.deepEqual(await replayWhileInFlight(newWorker, oldWorker, 'new-claims-first', charge(1000, receipt)), receipt);
        const unexpected = () => assert.fail('completed replay must leave the charges unchanged');
        assert.equal(await newWorker.call('old-claims-first', unexpected), null);
        assert.deepEqual(await oldWorker.call('new-claims-first', unexpected), receipt);
        assert.deepEqual((await newWorker.client.query('select amount from charges order by id')).rows,
          [500, 600, 700, 800, 900, 1000].map((amount) => ({ amount })));
      });

      const insertCharge = (amount) => async (tx) => {
        const [row] = await tx.insert(charges).values({ customerId: 'customer-a', amount })
          .returning({ id: charges.id });
        return { chargeId: row.id };
      };
      const assertTakeover = async (key, amount, abandoned, committed) => {
        assert.notEqual(committed.chargeId, abandoned.chargeId);
        assert.deepEqual((await newWorker.client.query('select id from charges where amount = $1', [amount])).rows,
          [{ id: committed.chargeId }]);
        const unexpected = () => assert.fail('the takeover result must replay without another charge');
        assert.deepEqual(await oldWorker.call(key, unexpected), committed);
        assert.deepEqual(await newWorker.call(key, unexpected), committed);
      };

      function chargeState(key, amount) {
        const readCharges = async () => (await admin.query(
          `select id from ${databaseSchema}.charges where amount = $1`, [amount])).rows;
        const readKey = async () => (await admin.query(
          `select result, completed from ${databaseSchema}.idempotency_keys where scope = $1 and key = $2`,
          [JSON.stringify(['payments', 'customer-a']), key])).rows;
        return { readCharges, readKey };
      }

      function expectDisconnected(...connections) {
        const connectionLost = /connection error|connection terminated|terminating connection|EPIPE|ECONNRESET/i;
        const transportErrors = [];
        const disconnected = Promise.all(connections.map((client) => new Promise((resolve) => {
          client.on('error', (error) => transportErrors.push(error));
          client.once('end', resolve);
        })));
        return async (...attempts) => {
          for (const attempt of attempts) await assert.rejects(attempt, connectionLost);
          await disconnected;
          for (const error of transportErrors) assert.match(error.message, connectionLost);
        };
      }

      async function recoverFromCrash(crash) {
        const logOffset = fs.statSync(serverLog).size;
        try {
          await crash();
        } finally {
          if (!started) {
            startServer();
            admin = await connect();
          }
        }
        recoveryLogSince(logOffset);
      }

      async function crashWithClaimant() {
        await admin.end();
        stopServerImmediately();
      }

      async function crashBeforeCommit(firstComponent, secondComponent, key, amount) {
        const charge = insertCharge(amount);
        await Promise.all(clients.map((client) => client.end()));
        clients.length = 0;
        admin = await connect();
        const originalWorker = await connectWorker(firstComponent);
        const waitingWorker = await connectWorker(secondComponent);
        const assertDisconnected = expectDisconnected(originalWorker.client, waitingWorker.client);
        let waitingCalls = 0;
        await recoverFromCrash(async () => {
          const { original, waiting } = await contendForKey(originalWorker, waitingWorker, key, async (tx, waitForBlock) => {
            const uncommitted = await charge(tx);
            await waitForBlock();
            return uncommitted;
          }, (tx) => {
            waitingCalls++;
            return charge(tx);
          }, crashWithClaimant);
          await assertDisconnected(original, waiting);
          assert.equal(waitingCalls, 0, 'the blocked worker lost its connection before it could run the charge');
        });

        const retryingWaiter = await connectWorker(secondComponent);
        const retryingOriginal = await connectWorker(firstComponent);
        const { readCharges, readKey } = chargeState(key, amount);
        assert.deepEqual(await readCharges(), [], 'the uncommitted charge did not survive recovery');
        assert.deepEqual(await readKey(), [], 'the uncommitted claim did not survive recovery');
        return { retryingWaiter, retryingOriginal, readCharges, readKey };
      }

      async function raceForCharge(workers, key, charge, afterBlocked = () => {}) {
        let claimed, release;
        const winner = new Promise((resolve) => { claimed = resolve; });
        const holdCommit = new Promise((resolve) => { release = resolve; });
        let chargeCalls = 0;
        const attempts = workers.map((worker, index) => worker.call(key, async (tx) => {
          assert.equal(++chargeCalls, 1, 'only the claimant may run the charge callback');
          const receipt = await charge(tx);
          claimed(index);
          await holdCommit;
          return receipt;
        }));
        let winningIndex;
        try {
          winningIndex = await Promise.race([
            winner,
            ...attempts.map((attempt) => attempt.then(() => assert.fail('a retry returned before either version claimed the key'))),
          ]);
          await assertBlockedBy(workers[winningIndex].client, workers[1 - winningIndex].client);
          await afterBlocked();
        } finally {
          release();
          await Promise.allSettled(attempts);
        }
        assert.equal(chargeCalls, 1);
        return { attempts, winningIndex };
      }

      async function raceForReplay(workers, key, unexpected, afterBlocked = () => {}) {
        let attempts = [];
        await admin.query('begin');
        try {
          await admin.query(`lock table ${databaseSchema}.idempotency_keys in share mode`);
          attempts = workers.map((worker) => worker.call(key, unexpected));
          for (const attempt of attempts) attempt.catch(() => {});
          await assertBlockedBy(admin, ...workers.map(({ client }) => client));
          await afterBlocked();
        } finally {
          if (started) await admin.query('rollback');
          await Promise.allSettled(attempts);
        }
        return attempts;
      }

      async function crashAfterCommit(crashTest, firstComponent, key, amount) {
        const socketName = `.s.PGSQL.${admin.port}`;
        await Promise.all(clients.map((client) => client.end()));
        clients.length = 0;
        const proxyDir = fs.mkdtempSync(path.join(root, 'crash-proxy-'));
        const proxy = await interceptCommitReply(crashTest, path.join(proxyDir, socketName), path.join(socket, socketName), { disconnect: false });
        const originalWorker = await connectWorker(firstComponent, { host: proxyDir, ssl: false });
        originalWorker.client.on('error', (error) => assert.match(error.message, /connection terminated/i));
        assert.equal((await originalWorker.client.query('show synchronous_commit')).rows[0].synchronous_commit, 'on');
        assert.equal((await originalWorker.client.query('show fsync')).rows[0].fsync, 'on');
        let committed;
        const original = originalWorker.call(key, async (tx) => {
          committed = await insertCharge(amount)(tx);
          return committed;
        });
        await Promise.race([
          proxy.reply,
          original.then(() => assert.fail('the first worker received its commit reply')),
          delay(5_000, undefined, { ref: false }).then(() => assert.fail('PostgreSQL did not send a COMMIT reply to the proxy')),
        ]);
        assert.ok(proxy.withheld);

        const logOffset = fs.statSync(serverLog).size;
        stopServerImmediately();
        try {
          await assert.rejects(original, /connection error|connection terminated/i);
        } finally {
          startServer();
          admin = await connect();
        }
        assert.match(recoveryLogSince(logOffset), /redo starts at/);

        return committed;
      }

      for (const [version, first, second, firstComponent, amount] of [
        ['0.2.0', oldWorker, newWorker, oldComponent, 1100],
        ['0.3.0', newWorker, oldWorker, newComponent, 1200],
      ]) {
        await upgradeTest.test(`waiting worker takes over when ${version} rolls back`, async () => {
          const key = `rollback-${version}`;
          const rollback = new Error('force first worker to roll back');
          const charge = insertCharge(amount);
          let abandoned;
          const { original, waiting } = await contendForKey(first, second, key, async (tx, waitForBlock) => {
            abandoned = await charge(tx);
            await waitForBlock();
            throw rollback;
          }, charge);

          await assert.rejects(original, (error) => error === rollback);
          await assertTakeover(key, amount, abandoned, await waiting);
        });

        await upgradeTest.test(`waiting worker takes over when ${version} loses its connection before commit`, async () => {
          const key = `disconnect-${version}`;
          const disconnectAmount = amount + 200;
          const charge = insertCharge(disconnectAmount);
          const disconnectedWorker = await connectWorker(firstComponent);
          const connection = disconnectedWorker.client;
          const connectionErrors = [];
          // The server error and the subsequent socket close can both emit errors on this client.
          connection.on('error', (error) => connectionErrors.push(error));
          let abandoned;
          const { original, waiting } = await contendForKey(disconnectedWorker, second, key, async (tx, waitForBlock) => {
            abandoned = await charge(tx);
            await waitForBlock();
            return abandoned;
          }, charge, async () => {
            const signal = AbortSignal.timeout(5_000);
            const failure = once(connection, 'error', { signal });
            failure.catch(() => {});
            const { rows } = await admin.query('select pg_terminate_backend($1::int) as terminated', [connection.processID]);
            assert.equal(rows[0].terminated, true);
            await failure;
          });

          await assert.rejects(original, /connection error|connection terminated/i);
          assert.equal(connectionErrors[0]?.code, '57P01', 'PostgreSQL terminated the first connection');
          await assertTakeover(key, disconnectAmount, abandoned, await waiting);
        });

        await upgradeTest.test(`both versions replay when ${version} commits and loses the reply`, async (lostReplyTest) => {
          const key = `lost-reply-${version}`;
          const committedAmount = amount + 400;
          const proxyDir = fs.mkdtempSync(path.join(root, 'proxy-'));
          const socketName = `.s.PGSQL.${admin.port}`;
          const proxy = await interceptCommitReply(lostReplyTest, path.join(proxyDir, socketName), path.join(socket, socketName));
          const originalWorker = await connectWorker(firstComponent, { host: proxyDir, ssl: false });
          originalWorker.client.on('error', (error) => assert.match(error.message, /connection terminated/i));
          const unexpected = () => assert.fail('a committed transaction must replay without another charge');
          let committed;
          const { original, waiting } = await contendForKey(originalWorker, second, key, async (tx, waitForBlock) => {
            committed = await insertCharge(committedAmount)(tx);
            await waitForBlock();
            return committed;
          }, unexpected);

          await assert.rejects(original, /connection error|connection terminated/i);
          assert.ok(proxy.withheld, 'the proxy intercepted a successful COMMIT reply');
          assert.deepEqual(await waiting, committed);
          const retry = await connectWorker(firstComponent);
          assert.deepEqual(await retry.call(key, unexpected), committed);
          assert.deepEqual(await second.call(key, unexpected), committed);
          assert.deepEqual((await second.client.query('select id from charges where amount = $1', [committedAmount])).rows,
            [{ id: committed.chargeId }]);
        });
      }

      for (const [version, firstComponent, secondComponent, amount] of [
        ['0.2.0', oldComponent, newComponent, 1700],
        ['0.3.0', newComponent, oldComponent, 1800],
      ]) {
        await upgradeTest.test(`both versions replay after database crash and recovery when ${version} commits first`, async (crashTest) => {
          const key = `crash-after-commit-${version}`;
          const committed = await crashAfterCommit(crashTest, firstComponent, key, amount);
          const retryA = await connectWorker(firstComponent);
          const retryB = await connectWorker(secondComponent);
          const unexpected = () => assert.fail('retry after crash recovery must replay without another charge');
          assert.deepEqual(await retryA.call(key, unexpected), committed);
          assert.deepEqual(await retryB.call(key, unexpected), committed);
          assert.deepEqual((await retryB.client.query('select id from charges where amount = $1', [amount])).rows,
            [{ id: committed.chargeId }]);
        });

        await upgradeTest.test(`both versions retry together after ${version} commits, loses the reply and PostgreSQL restarts`, async (crashTest) => {
          const key = `concurrent-replay-${version}`;
          const chargeAmount = amount + 600;
          const committed = await crashAfterCommit(crashTest, firstComponent, key, chargeAmount);
          const retryA = await connectWorker(firstComponent);
          const retryB = await connectWorker(secondComponent);
          const unexpected = () => assert.fail('neither retry may run the operation after a recovered commit');

          const attempts = await raceForReplay([retryA, retryB], key, unexpected);
          const { readCharges, readKey } = chargeState(key, chargeAmount);
          assert.deepEqual(await Promise.all(attempts), [committed, committed]);
          assert.deepEqual(await readKey(), [{ result: committed, completed: true }]);
          assert.deepEqual(await readCharges(), [{ id: committed.chargeId }]);
        });

        await upgradeTest.test(`both versions replay after a second crash during retries of ${version}'s committed charge`, async (crashTest) => {
          const key = `second-crash-after-commit-${version}`;
          const chargeAmount = amount + 800;
          const committed = await crashAfterCommit(crashTest, firstComponent, key, chargeAmount);
          const { readCharges, readKey } = chargeState(key, chargeAmount);
          const retryA = await connectWorker(firstComponent);
          const retryB = await connectWorker(secondComponent);
          const unexpected = () => assert.fail('retries of a durable charge must replay without running the operation');

          await recoverFromCrash(async () => {
            const assertDisconnected = expectDisconnected(admin, retryA.client, retryB.client);
            const attempts = await raceForReplay([retryA, retryB], key, unexpected, stopServerImmediately);
            await assertDisconnected(...attempts);
          });

          const finalA = await connectWorker(firstComponent);
          const finalB = await connectWorker(secondComponent);
          const results = await raceForReplay([finalA, finalB], key, unexpected);
          assert.deepEqual(await Promise.all(results), [committed, committed]);
          assert.deepEqual(await readKey(), [{ result: committed, completed: true }]);
          assert.deepEqual(await readCharges(), [{ id: committed.chargeId }]);
        });

        await upgradeTest.test(`waiting version takes over after database crash before ${version} commits`, async () => {
          const key = `crash-before-commit-${version}`;
          const chargeAmount = amount + 200;
          const charge = insertCharge(chargeAmount);
          const { retryingWaiter, retryingOriginal, readCharges, readKey } =
            await crashBeforeCommit(firstComponent, secondComponent, key, chargeAmount);

          const committed = await retryingWaiter.call(key, charge);
          const unexpected = () => assert.fail('the recovered takeover result must replay without another charge');
          assert.deepEqual(await retryingOriginal.call(key, unexpected), committed);
          assert.deepEqual(await retryingWaiter.call(key, unexpected), committed);
          assert.deepEqual(await readKey(), [{ result: committed, completed: true }]);
          assert.deepEqual(await readCharges(), [{ id: committed.chargeId }]);
        });

        await upgradeTest.test(`both versions retry together after database crash before ${version} commits`, async (retryTest) => {
          const key = `concurrent-retry-${version}`;
          const chargeAmount = amount + 400;
          const { retryingOriginal, retryingWaiter, readCharges, readKey } =
            await crashBeforeCommit(firstComponent, secondComponent, key, chargeAmount);
          const charge = insertCharge(chargeAmount);
          const { attempts, winningIndex } = await raceForCharge([retryingOriginal, retryingWaiter], key, charge);
          const [originalResult, waitingResult] = await Promise.all(attempts);
          assert.deepEqual(waitingResult, originalResult);
          assert.deepEqual(await readKey(), [{ result: originalResult, completed: true }]);
          assert.deepEqual(await readCharges(), [{ id: originalResult.chargeId }]);
          const otherVersion = version === '0.2.0' ? '0.3.0' : '0.2.0';
          retryTest.diagnostic(`Post-restart claimant: ${[version, otherVersion][winningIndex]}`);
        });

        await upgradeTest.test(`both versions retry successfully after two pre-commit crashes with ${version} first`, async () => {
          const key = `second-crash-before-commit-${version}`;
          const chargeAmount = amount + 1000;
          const { retryingOriginal, retryingWaiter, readKey, readCharges } =
            await crashBeforeCommit(firstComponent, secondComponent, key, chargeAmount);
          const charge = insertCharge(chargeAmount);

          await recoverFromCrash(async () => {
            const assertDisconnected = expectDisconnected(retryingOriginal.client, retryingWaiter.client);
            const { attempts } = await raceForCharge([retryingOriginal, retryingWaiter], key, charge, crashWithClaimant);
            await assertDisconnected(...attempts);
          });

          assert.deepEqual(await readCharges(), [], 'neither uncommitted charge survived the second recovery');
          assert.deepEqual(await readKey(), [], 'neither uncommitted claim survived the second recovery');
          const finalA = await connectWorker(firstComponent);
          const finalB = await connectWorker(secondComponent);
          const { attempts } = await raceForCharge([finalA, finalB], key, charge);
          const [committed, replayed] = await Promise.all(attempts);
          assert.deepEqual(replayed, committed);
          assert.deepEqual(await readKey(), [{ result: committed, completed: true }]);
          assert.deepEqual(await readCharges(), [{ id: committed.chargeId }]);
        });
      }
    });

    await t.test('shipped pagination tests pass for UUID and bigint keys', async () => {
      fs.writeFileSync(path.join(app, 'src/schema.js'), `
        import { bigint, pgTable, text, uuid } from 'drizzle-orm/pg-core';
        export const articlesUuid = pgTable('articles_uuid', { id: uuid().primaryKey(), title: text().notNull() });
        export const articlesBig = pgTable('articles_big', { id: bigint({ mode: 'bigint' }).primaryKey(), title: text().notNull() });
      `);
      await admin.query('create table articles_uuid (id uuid primary key, title text not null); create table articles_big (id bigint primary key, title text not null)');
      fs.writeFileSync(path.join(app, 'src/db.js'), `
        import pg from 'pg';
        import { drizzle } from 'drizzle-orm/node-postgres';
        export async function openDb() {
          const client = new pg.Client(${JSON.stringify(options)});
          await client.connect();
          await client.query('truncate articles_uuid, articles_big');
          return { db: drizzle(client), close: () => client.end() };
        }
      `);
      for (const table of ['articlesUuid', 'articlesBig']) {
        const { dir, id } = install('cursor-pagination', table);
        const result = runTests(app, [path.join(dir, 'verify/cursor-pagination.test.js')]);
        assert.equal(result.error, null, result.output);
        assert.equal(result.results.size, 5, `${id}\n${result.output}`);
        assert.ok([...result.results.values()].every(({ result }) => result === 'pass'), `${id}\n${result.output}`);
      }
    });

    await t.test('tenant queries, audited writes and idempotency compose across distinct tables', async () => {
      fs.writeFileSync(path.join(app, 'src/tenant-audit-schema.js'), `
        import { jsonb, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
        export const projects = pgTable('projects', { id: serial().primaryKey(), name: text().notNull(), tenantId: text('tenant_id').notNull() });
        export const tasks = pgTable('tasks', { id: serial().primaryKey(), title: text().notNull() });
        export const auditLog = pgTable('audit_log', {
          id: serial().primaryKey(), tableName: text('table_name').notNull(), rowId: text('row_id').notNull(),
          action: text().notNull(), actor: text().notNull(), before: jsonb(), after: jsonb(),
          at: timestamp({ withTimezone: true }).notNull().defaultNow(),
        });
      `);
      await admin.query(`
        create table projects (id serial primary key, name text not null, tenant_id text not null);
        create table tasks (id serial primary key, title text not null);
        create table audit_log (id serial primary key, table_name text not null, row_id text not null, action text not null,
          actor text not null check (actor <> 'inactive'), before jsonb, after jsonb, at timestamptz not null default now());
      `);
      for (const [ability, on] of [['tenant-scope', 'projects'], ['audit-log', 'tasks']]) {
        add(catalog.find((entry) => entry.id === ability), { root: app, on, params: { schema: 'src/tenant-audit-schema.js' } });
      }
      const { sql } = await load(path.join(deps, 'drizzle-orm/index.js'));
      const { projects, tasks } = await load(path.join(app, 'src/tenant-audit-schema.js'));
      const { insertScoped, selectScoped, updateScoped, deleteScoped } = await load(path.join(app, 'src/projects.tenant.js'));
      const { auditedCreate, auditedUpdate, auditedDelete } = await load(path.join(app, 'src/tasks.audit.js'));
      const { withIdempotency } = await load(path.join(app, 'src/payments.idempotency.js'));
      const db = drizzle(admin);
      await insertScoped(db, 'north', [{ name: 'planning' }, { name: 'review' }]);
      await insertScoped(db, 'south', { name: 'review' });
      const stages = sql`${projects.name} = ${'planning'} or ${projects.name} = ${'review'}`;
      assert.deepEqual((await selectScoped(db, 'north').where(stages).orderBy(projects.id)).map((row) => row.name), ['planning', 'review']);
      assert.equal((await updateScoped(db, 'north', stages, { name: 'done' })).length, 2);
      assert.equal((await deleteScoped(db, 'south', stages)).length, 1);
      assert.deepEqual((await selectScoped(db, 'north')).map((row) => row.name), ['done', 'done']);

      const rows = await auditedCreate(db, 'author', [{ title: 'planning' }, { title: 'review' }]);
      const titles = sql`${tasks.title} = ${'planning'} or ${tasks.title} = ${'review'}`;
      await assert.rejects(() => auditedUpdate(db, 'inactive', rows[0].id, { title: 'done' }, titles));
      assert.equal((await admin.query('select title from tasks where id = $1', [rows[0].id])).rows[0].title, 'planning');
      assert.equal((await auditedDelete(db, 'author', rows[0].id, titles)).id, rows[0].id);
      assert.deepEqual((await admin.query('select id from tasks')).rows, [{ id: rows[1].id }]);
      assert.deepEqual((await admin.query('select action from audit_log order by id')).rows.map((row) => row.action), ['create', 'create', 'delete']);

      const submit = (tenantId, fail = false) => withIdempotency(db, tenantId, 'submission', async (tx) => {
        const [project] = await insertScoped(tx, tenantId, { name: 'submitted' });
        await auditedCreate(tx, tenantId, { title: `Review project ${project.id}` });
        if (fail) throw new Error('submission failed');
        return { id: project.id, owner: tenantId };
      });
      await assert.rejects(submit('north', true), /submission failed/);
      assert.equal((await admin.query('select count(*)::int as n from tasks')).rows[0].n, 1);
      assert.equal((await admin.query('select count(*)::int as n from audit_log')).rows[0].n, 3);
      assert.equal((await selectScoped(db, 'north')).length, 2);
      const north = await submit('north');
      const south = await submit('south');
      assert.deepEqual(await submit('north'), north);
      assert.notEqual(north.id, south.id);
      assert.equal(south.owner, 'south');
      assert.equal((await admin.query('select count(*)::int as n from audit_log')).rows[0].n, 5);
    });

    await t.test('audit history preserves bigint precision and stable row identity', async () => {
      const schema = 'src/audit-bigint-schema.js';
      fs.writeFileSync(path.join(app, schema), `
        import { bigint, pgTable, text } from 'drizzle-orm/pg-core';
        export { auditLog } from './tenant-audit-schema.js';
        export const ledger = pgTable('ledger', {
          id: bigint({ mode: 'bigint' }).primaryKey(),
          amount: bigint({ mode: 'bigint' }).notNull(),
          title: text().notNull(),
        });
      `);
      await admin.query('create table ledger (id bigint primary key, amount bigint not null, title text not null)');
      add(catalog.find(({ id }) => id === 'audit-log'), { root: app, on: 'ledger', params: { schema } });
      const { auditedCreate, auditedUpdate, auditedDelete, history } = await load(path.join(app, 'src/ledger.audit.js'));
      const db = drizzle(admin);
      const id = 9007199254740993n;
      const amount = 9007199254740995n;

      assert.equal((await auditedCreate(db, 'author', { id, amount, title: 'entry' })).amount, amount);
      await assert.rejects(auditedUpdate(db, 'author', id, { id: id + 1n, title: 'renamed' }), /row ID cannot change/);
      await admin.query(`
        create function renumber_ledger() returns trigger language plpgsql as $$
        begin new.id := new.id + 1; return new; end $$;
        create trigger renumber_ledger before update of title on ledger
          for each row execute function renumber_ledger();
      `);
      await assert.rejects(auditedUpdate(db, 'author', id, { title: 'renamed' }), /row ID cannot change/);
      assert.deepEqual((await admin.query('select id::text, title from ledger')).rows, [{ id: String(id), title: 'entry' }]);
      assert.deepEqual((await history(db, id)).map((entry) => entry.action), ['create']);
      assert.deepEqual(await history(db, id + 1n), []);
      await auditedUpdate(db, 'author', id, { id, amount: amount + 2n });
      await auditedDelete(db, 'author', id);

      const entries = await history(db, id);
      assert.deepEqual(entries.map((entry) => entry.action), ['create', 'update', 'delete']);
      assert.ok(entries.every((entry) => entry.rowId === String(id)));
      assert.deepEqual(entries[0].after, { id: String(id), amount: String(amount), title: 'entry' });
      assert.deepEqual(entries[1].before, entries[0].after);
      assert.equal(entries[1].after.amount, String(amount + 2n));
      assert.deepEqual(entries[2].before, entries[1].after);
    });
  } finally {
    try {
      await Promise.allSettled(clients.map((client) => client.end()));
      if (started) stopServerImmediately();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});
