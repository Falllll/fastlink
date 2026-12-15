import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('sessions_user_id_idx').on(t.userId)],
);

export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('api_keys_user_id_idx').on(t.userId)],
);

export const links = pgTable(
  'links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    code: text('code').notNull().unique(),
    targetUrl: text('target_url').notNull(),
    isCustom: boolean('is_custom').notNull().default(false),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    totalClicks: bigint('total_clicks', { mode: 'number' }).notNull().default(0),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('links_code_format', sql`${t.code} ~ '^[A-Za-z0-9_-]{4,32}$'`),
    check('links_target_url_scheme', sql`${t.targetUrl} ~* '^https?://'`),
    index('links_user_id_created_at_idx').on(t.userId, t.createdAt.desc()),
  ],
);

export const clicks = pgTable(
  'clicks',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    linkId: uuid('link_id')
      .notNull()
      .references(() => links.id, { onDelete: 'cascade' }),
    clickedAt: timestamp('clicked_at', { withTimezone: true }).notNull(),
    referrerHost: text('referrer_host'),
    device: text('device', { enum: ['mobile', 'desktop', 'bot', 'other'] }).notNull(),
    ipHash: text('ip_hash'),
  },
  (t) => [
    check('clicks_device_values', sql`${t.device} in ('mobile','desktop','bot','other')`),
    index('clicks_link_id_clicked_at_idx').on(t.linkId, t.clickedAt),
    index('clicks_clicked_at_brin').using('brin', t.clickedAt),
  ],
);

export const linkDailyStats = pgTable(
  'link_daily_stats',
  {
    linkId: uuid('link_id')
      .notNull()
      .references(() => links.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    clicks: integer('clicks').notNull(),
    uniqueVisitors: integer('unique_visitors').notNull(),
    topReferrers: jsonb('top_referrers')
      .$type<{ host: string; clicks: number }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Clicks per device class, bots included: { mobile, desktop, bot, other }. */
    devices: jsonb('devices')
      .$type<Partial<Record<'mobile' | 'desktop' | 'bot' | 'other', number>>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.day] })],
);

/** Small key/value state for background jobs (e.g. the stats rollup watermark). */
export const jobState = pgTable('job_state', {
  name: text('name').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
