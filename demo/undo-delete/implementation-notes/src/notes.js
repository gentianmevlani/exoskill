import { and, eq, isNull, isNotNull } from 'drizzle-orm';
import { notes } from './schema.js';

export async function create(db, { body, ownerId }) {
  const [row] = await db.insert(notes).values({ body, ownerId }).returning();
  return row;
}

export async function list(db) {
  return db.select().from(notes).where(isNull(notes.deletedAt)).orderBy(notes.id);
}

export async function get(db, id) {
  const [row] = await db.select().from(notes).where(and(eq(notes.id, id), isNull(notes.deletedAt)));
  return row ?? null;
}

export async function remove(db, id, userId) {
  await db.update(notes).set({ deletedAt: new Date() })
    .where(and(eq(notes.id, id), eq(notes.ownerId, userId), isNull(notes.deletedAt)));
}

export async function restore(db, id, userId) {
  const [row] = await db.update(notes).set({ deletedAt: null })
    .where(and(eq(notes.id, id), eq(notes.ownerId, userId), isNotNull(notes.deletedAt)))
    .returning();
  return row ?? null;
}
