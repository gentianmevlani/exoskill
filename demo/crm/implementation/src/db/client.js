import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from './schema.js';

export const DDL = `
  CREATE TABLE IF NOT EXISTS customers (
    id serial PRIMARY KEY, tenant_id text NOT NULL, name text NOT NULL, email text NOT NULL);
  CREATE TABLE IF NOT EXISTS orders (
    id serial PRIMARY KEY, tenant_id text NOT NULL,
    customer_id integer NOT NULL REFERENCES customers(id), total integer NOT NULL);
  ALTER TABLE customers ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
`;

export async function connect({ dataDir } = {}) {
  const client = new PGlite(dataDir);
  await client.exec(DDL);
  return { db: drizzle(client, { schema }), close: () => client.close() };
}
