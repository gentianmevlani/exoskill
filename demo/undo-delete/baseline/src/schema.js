import { pgTable, serial, text } from 'drizzle-orm/pg-core';

export const records = pgTable('records', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  ownerId: text('owner_id').notNull(),
});

export const notes = pgTable('notes', {
  id: serial('id').primaryKey(),
  body: text('body').notNull(),
  ownerId: text('owner_id').notNull(),
});
