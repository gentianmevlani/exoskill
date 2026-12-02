import { sql } from 'drizzle-orm';

export async function customerCount(db, tenantId) {
  const r = await db.execute(sql`select count(*)::int as n from customers where tenant_id = ${tenantId}`);
  return r.rows[0].n;
}
