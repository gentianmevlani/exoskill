import { eq } from 'drizzle-orm';
import { tasks } from './schema.js';
import { auditedCreate, auditedUpdate, auditedDelete } from './tasks.audit.js';

// The component writes the row and its audit entry together; this module only passes the actor on.
export async function create(db, values, actor) {
  return auditedCreate(db, actor, values);
}

export async function get(db, id) {
  const [row] = await db.select().from(tasks).where(eq(tasks.id, id));
  return row ?? null;
}

export async function update(db, id, values, actor) {
  return auditedUpdate(db, actor, id, values);
}

export async function remove(db, id, actor) {
  await auditedDelete(db, actor, id);
}
