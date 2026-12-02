import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';

// openDb() → in-memory; openDb(dir) → persisted on disk.
export async function openDb(dataDir) {
  const client = new PGlite(dataDir);
  await client.exec(`
    CREATE TABLE IF NOT EXISTS tasks (id serial PRIMARY KEY, title text NOT NULL, done boolean NOT NULL DEFAULT false);
  `);
  return { db: drizzle(client), close: () => client.close() };
}
