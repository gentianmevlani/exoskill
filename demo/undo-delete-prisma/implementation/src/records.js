import { softRemove, restoreRemoved } from './Record.undo.js';

export async function create(db, { title, ownerId }) {
  return db.record.create({ data: { title, ownerId } });
}

export async function list(db) {
  return db.record.findMany({ where: { deletedAt: null }, orderBy: { id: 'asc' } });
}

export async function get(db, id) {
  return db.record.findFirst({ where: { id, deletedAt: null } });
}

// The component does the soft delete and restore; this app's policy is "owner only".
export async function remove(db, id, userId) {
  await softRemove(db, id, { ownerId: userId });
}

export async function restore(db, id, userId) {
  return restoreRemoved(db, id, { ownerId: userId });
}
