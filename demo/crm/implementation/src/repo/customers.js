import { and, eq, isNull, isNotNull } from 'drizzle-orm';
import { customers, orders } from '../db/schema.js';

export class Forbidden extends Error {}

/** All access is scoped to the caller's tenant. ctx = { tenantId, role: 'admin' | 'viewer' }. */
export class CustomerRepo {
  constructor(db, ctx) {
    this.db = db;
    this.ctx = ctx;
  }

  inTenant() {
    return eq(customers.tenantId, this.ctx.tenantId);
  }

  async create({ name, email }) {
    const [c] = await this.db.insert(customers).values({ tenantId: this.ctx.tenantId, name, email }).returning();
    return c;
  }

  async addOrder(customerId, total) {
    const [o] = await this.db.insert(orders).values({ tenantId: this.ctx.tenantId, customerId, total }).returning();
    return o;
  }

  async findAll() {
    return this.db.query.customers.findMany({ where: and(this.inTenant(), isNull(customers.deletedAt)), orderBy: customers.id });
  }

  async findById(id) {
    return (await this.db.query.customers.findFirst({
      where: and(this.inTenant(), eq(customers.id, id), isNull(customers.deletedAt)),
    })) ?? null;
  }

  async ordersOf(customerId) {
    return this.db.query.orders.findMany({
      where: and(eq(orders.tenantId, this.ctx.tenantId), eq(orders.customerId, customerId)),
      orderBy: orders.id,
    });
  }

  /** Soft delete: the customer is hidden, its orders are kept untouched for restore. */
  async delete(id) {
    if (this.ctx.role !== 'admin') throw new Forbidden('admin only');
    await this.db.update(customers).set({ deletedAt: new Date() })
      .where(and(this.inTenant(), eq(customers.id, id), isNull(customers.deletedAt)));
  }

  /** Admins restore a deleted customer of their own tenant. Returns it, or null if there is nothing to restore. */
  async restore(id) {
    if (this.ctx.role !== 'admin') throw new Forbidden('admin only');
    const [c] = await this.db.update(customers).set({ deletedAt: null })
      .where(and(this.inTenant(), eq(customers.id, id), isNotNull(customers.deletedAt)))
      .returning();
    return c ?? null;
  }
}
