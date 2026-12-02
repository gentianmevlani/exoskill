import { records } from './schema.js';

export async function recordCount(db) {
  const rows = await db.select().from(records);
  return rows.length;
}
