import { CustomerRepo, Forbidden } from './repo/customers.js';
import { customerCount } from './repo/stats.js';

/** Tiny router: handle(db, ctx, { method, path, body }) → { status, body? }. */
export async function handle(db, ctx, { method, path, body }) {
  const repo = new CustomerRepo(db, ctx);
  let m;
  try {
    if (method === 'GET' && path === '/customers') return { status: 200, body: await repo.findAll() };
    if (method === 'POST' && path === '/customers') return { status: 201, body: await repo.create(body) };
    if (method === 'GET' && (m = path.match(/^\/customers\/(\d+)$/))) {
      const c = await repo.findById(Number(m[1]));
      return c ? { status: 200, body: c } : { status: 404 };
    }
    if (method === 'GET' && (m = path.match(/^\/customers\/(\d+)\/orders$/))) return { status: 200, body: await repo.ordersOf(Number(m[1])) };
    if (method === 'DELETE' && (m = path.match(/^\/customers\/(\d+)$/))) {
      await repo.delete(Number(m[1]));
      return { status: 204 };
    }
    if (method === 'POST' && (m = path.match(/^\/customers\/(\d+)\/restore$/))) {
      const c = await repo.restore(Number(m[1]));
      return c ? { status: 200, body: c } : { status: 404 };
    }
    if (method === 'GET' && path === '/stats') return { status: 200, body: { customers: await customerCount(db, ctx.tenantId) } };
    return { status: 404 };
  } catch (e) {
    if (e instanceof Forbidden) return { status: 403 };
    throw e;
  }
}
