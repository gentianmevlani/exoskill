import { eq } from 'drizzle-orm';
import { charges } from './schema.js';
import { withIdempotency } from './payments.idempotency.js';

// customerId comes from the caller's authenticated context in the application.
export async function charge(db, { customerId, amount }, idempotencyKey) {
  return withIdempotency(db, customerId, idempotencyKey, async (tx) => {
    const [row] = await tx.insert(charges).values({ customerId, amount }).returning();
    return row;
  });
}

export async function chargesFor(db, customerId) {
  return db.select().from(charges).where(eq(charges.customerId, customerId)).orderBy(charges.id);
}
