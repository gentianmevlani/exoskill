import { eq } from 'drizzle-orm';
import { projects } from './schema.js';
import { selectScoped, insertScoped, updateScoped, deleteScoped } from './projects.tenant.js';

// The component confines every query to the tenant; this module only says which rows.
export async function create(db, tenantId, values) {
  const [row] = await insertScoped(db, tenantId, values);
  return row;
}

export async function list(db, tenantId) {
  return selectScoped(db, tenantId).orderBy(projects.id);
}

export async function get(db, tenantId, id) {
  const [row] = await selectScoped(db, tenantId, eq(projects.id, id));
  return row ?? null;
}

export async function update(db, tenantId, id, values) {
  const [row] = await updateScoped(db, tenantId, eq(projects.id, id), values);
  return row ?? null;
}

export async function remove(db, tenantId, id) {
  await deleteScoped(db, tenantId, eq(projects.id, id));
}
