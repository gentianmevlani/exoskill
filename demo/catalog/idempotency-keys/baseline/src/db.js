import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';

// openDb() → in-memory; openDb(dir) → persisted on disk.
export async function openDb(dataDir) {
  const client = new PGlite(dataDir);
  await client.exec(`
    CREATE TABLE IF NOT EXISTS charges (id serial PRIMARY KEY, customer_id text NOT NULL, amount integer NOT NULL);
  `);
  return { db: drizzle(client), close: () => client.close() };
}
