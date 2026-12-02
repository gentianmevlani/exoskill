export async function create(db, { title, ownerId }) {
  return db.record.create({ data: { title, ownerId } });
}

export async function list(db) {
  return db.record.findMany({ orderBy: { id: 'asc' } });
}

export async function get(db, id) {
  return db.record.findUnique({ where: { id } });
}

export async function remove(db, id, userId) {
  await db.record.deleteMany({ where: { id, ownerId: userId } });
}
