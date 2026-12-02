import { and, eq } from 'drizzle-orm';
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
    return this.db.query.customers.findMany({ where: this.inTenant(), orderBy: customers.id });
  }

  async findById(id) {
    return (await this.db.query.customers.findFirst({ where: and(this.inTenant(), eq(customers.id, id)) })) ?? null;
  }

  async ordersOf(customerId) {
    return this.db.query.orders.findMany({
      where: and(eq(orders.tenantId, this.ctx.tenantId), eq(orders.customerId, customerId)),
      orderBy: orders.id,
    });
  }

  async delete(id) {
    if (this.ctx.role !== 'admin') throw new Forbidden('admin only');
    await this.db.delete(orders).where(and(eq(orders.tenantId, this.ctx.tenantId), eq(orders.customerId, id)));
    await this.db.delete(customers).where(and(this.inTenant(), eq(customers.id, id)));
  }
}
