import { eq } from 'drizzle-orm';
import { articles } from './schema.js';

export async function create(db, { title, authorId }) {
  const [row] = await db.insert(articles).values({ title, authorId }).returning();
  return row;
}

// Page numbers: an article published while a reader pages through shifts every later page.
export async function list(db, { authorId, page = 0, pageSize = 20 } = {}) {
  return db.select().from(articles)
    .where(authorId ? eq(articles.authorId, authorId) : undefined)
    .orderBy(articles.id).limit(pageSize).offset(page * pageSize);
}
