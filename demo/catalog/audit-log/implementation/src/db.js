import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';

// openDb() → in-memory; openDb(dir) → persisted on disk.
export async function openDb(dataDir) {
  const client = new PGlite(dataDir);
  await client.exec(`
    CREATE TABLE IF NOT EXISTS tasks (id serial PRIMARY KEY, title text NOT NULL, done boolean NOT NULL DEFAULT false);
    CREATE TABLE IF NOT EXISTS audit_log (
      id serial PRIMARY KEY, table_name text NOT NULL, row_id text NOT NULL, action text NOT NULL,
      actor text NOT NULL, at timestamptz NOT NULL DEFAULT now(), before jsonb, after jsonb
    );
  `);
  return { db: drizzle(client), close: () => client.close() };
}
