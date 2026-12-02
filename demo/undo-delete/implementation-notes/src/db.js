import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';

// openDb() → in-memory; openDb(dir) → persisted on disk.
export async function openDb(dataDir) {
  const client = new PGlite(dataDir);
  await client.exec(`
    CREATE TABLE IF NOT EXISTS records (id serial PRIMARY KEY, title text NOT NULL, owner_id text NOT NULL);
    CREATE TABLE IF NOT EXISTS notes (id serial PRIMARY KEY, body text NOT NULL, owner_id text NOT NULL);
    ALTER TABLE records ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
    ALTER TABLE notes ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
  `);
  return { db: drizzle(client), close: () => client.close() };
}
