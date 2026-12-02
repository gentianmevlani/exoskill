import { sql } from 'drizzle-orm';

export async function customerCount(db, tenantId) {
  const r = await db.execute(sql`select count(*)::int as n from customers where tenant_id = ${tenantId} and deleted_at is null`);
  return r.rows[0].n;
}
