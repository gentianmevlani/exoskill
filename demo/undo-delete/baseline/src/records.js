import { and, eq } from 'drizzle-orm';
import { records } from './schema.js';

export async function create(db, { title, ownerId }) {
  const [row] = await db.insert(records).values({ title, ownerId }).returning();
  return row;
}

export async function list(db) {
  return db.select().from(records).orderBy(records.id);
}

export async function get(db, id) {
  const [row] = await db.select().from(records).where(eq(records.id, id));
  return row ?? null;
}

export async function remove(db, id, userId) {
  await db.delete(records).where(and(eq(records.id, id), eq(records.ownerId, userId)));
}
