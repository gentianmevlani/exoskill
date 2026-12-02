import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';

// openDb() → in-memory; openDb(dir) → persisted on disk.
export async function openDb(dataDir) {
  const client = new PGlite(dataDir);
  await client.exec(`
    CREATE TABLE IF NOT EXISTS charges (id serial PRIMARY KEY, customer_id text NOT NULL, amount integer NOT NULL);
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      scope text NOT NULL, key text NOT NULL, result jsonb,
      created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (scope, key));
    ALTER TABLE IF EXISTS idempotency_keys ADD COLUMN IF NOT EXISTS completed boolean NOT NULL DEFAULT true;
  `);
  return { db: drizzle(client), close: () => client.close() };
}
