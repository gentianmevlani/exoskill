import { and, eq } from 'drizzle-orm';
import { notes } from './schema.js';

export async function create(db, { body, ownerId }) {
  const [row] = await db.insert(notes).values({ body, ownerId }).returning();
  return row;
}

export async function list(db) {
  return db.select().from(notes).orderBy(notes.id);
}

export async function get(db, id) {
  const [row] = await db.select().from(notes).where(eq(notes.id, id));
  return row ?? null;
}

export async function remove(db, id, userId) {
  await db.delete(notes).where(and(eq(notes.id, id), eq(notes.ownerId, userId)));
}
