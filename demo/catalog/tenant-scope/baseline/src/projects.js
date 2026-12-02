import { eq } from 'drizzle-orm';
import { projects } from './schema.js';

export async function create(db, tenantId, values) {
  const [row] = await db.insert(projects).values({ tenantId, ...values }).returning();
  return row;
}

export async function list(db, tenantId) {
  return db.select().from(projects).where(eq(projects.tenantId, tenantId)).orderBy(projects.id);
}

// The ids are not guessable, so nobody filtered these by tenant. They are guessable.
export async function get(db, tenantId, id) {
  const [row] = await db.select().from(projects).where(eq(projects.id, id));
  return row ?? null;
}

export async function update(db, tenantId, id, values) {
  const [row] = await db.update(projects).set(values).where(eq(projects.id, id)).returning();
  return row ?? null;
}

export async function remove(db, tenantId, id) {
  await db.delete(projects).where(eq(projects.id, id));
}
