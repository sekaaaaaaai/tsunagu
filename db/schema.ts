import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';

export const cards = sqliteTable('cards', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(),
  name: text('name').notNull(), company: text('company').notNull().default(''),
  department: text('department').notNull().default(''), role: text('role').notNull().default(''),
  email: text('email').notNull().default(''), phone: text('phone').notNull().default(''),
  metOn: text('met_on').notNull().default(''), tag: text('tag').notNull().default(''),
  note: text('note').notNull().default(''), searchText: text('search_text').notNull(),
  favorite: integer('favorite', { mode: 'boolean' }).notNull().default(false),
  imageKey: text('image_key'), imageType: text('image_type'),
  version: integer('version').notNull().default(1),
  createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(),
}, t => [index('cards_owner_created').on(t.ownerId, t.createdAt, t.id), index('cards_owner_tag').on(t.ownerId, t.tag)]);

export const imageGarbage = sqliteTable('image_garbage', {
  key: text('key').primaryKey(), createdAt: text('created_at').notNull(),
});
