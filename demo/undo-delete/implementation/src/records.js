import { and, eq, isNull, isNotNull } from 'drizzle-orm';
import { records } from './schema.js';

export async function create(db, { title, ownerId }) {
  const [row] = await db.insert(records).values({ title, ownerId }).returning();
  return row;
}

export async function list(db) {
  return db.select().from(records).where(isNull(records.deletedAt)).orderBy(records.id);
}

export async function get(db, id) {
  const [row] = await db.select().from(records).where(and(eq(records.id, id), isNull(records.deletedAt)));
  return row ?? null;
}

export async function remove(db, id, userId) {
  await db.update(records).set({ deletedAt: new Date() })
    .where(and(eq(records.id, id), eq(records.ownerId, userId), isNull(records.deletedAt)));
}

export async function restore(db, id, userId) {
  const [row] = await db.update(records).set({ deletedAt: null })
    .where(and(eq(records.id, id), eq(records.ownerId, userId), isNotNull(records.deletedAt)))
    .returning();
  return row ?? null;
}
