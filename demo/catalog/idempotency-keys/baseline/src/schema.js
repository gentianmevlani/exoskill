import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core';

export const charges = pgTable('charges', {
  id: serial('id').primaryKey(),
  customerId: text('customer_id').notNull(),
  amount: integer('amount').notNull(),
});
