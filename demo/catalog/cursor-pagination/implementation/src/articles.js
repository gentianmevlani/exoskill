import { eq } from 'drizzle-orm';
import { articles } from './schema.js';
import { paginate } from './articles.pagination.js';

export async function create(db, { title, authorId }) {
  const [row] = await db.insert(articles).values({ title, authorId }).returning();
  return row;
}

// The component pages by cursor; this app's only filter is the author.
export async function list(db, { authorId, after, limit } = {}) {
  return paginate(db, { after, limit, where: authorId ? eq(articles.authorId, authorId) : undefined });
}
