import { eq } from 'drizzle-orm';
import { tasks } from './schema.js';

// `actor` is passed by every caller; nothing records it yet.
export async function create(db, values, actor) {
  const [row] = await db.insert(tasks).values(values).returning();
  return row;
}

export async function get(db, id) {
  const [row] = await db.select().from(tasks).where(eq(tasks.id, id));
  return row ?? null;
}

export async function update(db, id, values, actor) {
  const [row] = await db.update(tasks).set(values).where(eq(tasks.id, id)).returning();
  return row ?? null;
}

export async function remove(db, id, actor) {
  await db.delete(tasks).where(eq(tasks.id, id));
}
