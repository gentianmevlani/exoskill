import { eq } from 'drizzle-orm';
import { charges } from './schema.js';

// A client that retries after a timeout charges the customer twice.
export async function charge(db, { customerId, amount }) {
  const [row] = await db.insert(charges).values({ customerId, amount }).returning();
  return row;
}

export async function chargesFor(db, customerId) {
  return db.select().from(charges).where(eq(charges.customerId, customerId)).orderBy(charges.id);
}
