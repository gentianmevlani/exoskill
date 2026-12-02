import { and, eq, isNull } from 'drizzle-orm';
import { records } from './schema.js';
import { softRemove, restoreRemoved } from './records.undo.js';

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

// The component does the soft delete and restore; this app's policy is "owner only".
export async function remove(db, id, userId) {
  await softRemove(db, id, eq(records.ownerId, userId));
}

export async function restore(db, id, userId) {
  return restoreRemoved(db, id, eq(records.ownerId, userId));
}
