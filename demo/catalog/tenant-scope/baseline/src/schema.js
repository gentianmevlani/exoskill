import { pgTable, serial, text } from 'drizzle-orm/pg-core';

export const projects = pgTable('projects', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  tenantId: text('tenant_id').notNull(),
});
