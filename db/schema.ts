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
}, t => [index('cards_owner_created').on(t.ownerId, t.createdAt, t.id), index('cards_owner_tag').on(t.ownerId, t.tag),
  index('cards_owner_name').on(t.ownerId, t.name, t.id), index('cards_owner_company').on(t.ownerId, t.company, t.id),
  index('cards_owner_met_on').on(t.ownerId, t.metOn, t.id)]);

export const imageGarbage = sqliteTable('image_garbage', {
  key: text('key').primaryKey(), createdAt: text('created_at').notNull(),
});

export const drafts = sqliteTable('drafts', {
  ownerId: text('owner_id').primaryKey(), id: text('id').notNull(),
  cardId: text('card_id'), cardVersion: integer('card_version'), fieldsJson: text('fields_json').notNull(),
  version: integer('version').notNull().default(1), updatedAt: text('updated_at').notNull(),
});
