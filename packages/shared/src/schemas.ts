import { z } from 'zod';
import { addDays, daysBetween } from './days.js';

/** Aliases that would collide with app routes or look official. Compared case-insensitively. */
export const RESERVED_ALIASES: readonly string[] = [
  'api', 'app', 'admin', 'auth', 'dashboard', 'health', 'login', 'logout', 'register',
  'signup', 'signin', 'settings', 'static', 'assets', 'public', 'favicon.ico', 'robots.txt',
  '_next', 'www', 'help', 'about', 'docs', 'status', 'keys', 'links', 'stats',
];

export const CODE_PATTERN = /^[A-Za-z0-9_-]{4,32}$/;
export const GENERATED_CODE_LENGTH = 7;

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: 'must be a valid email address' }));

export const passwordSchema = z
  .string()
  .min(8, 'must be at least 8 characters')
  .max(128, 'must be at most 128 characters');

export const credentialsSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});
export type Credentials = z.infer<typeof credentialsSchema>;

export const targetUrlSchema = z
  .string()
  .trim()
  .max(2048, 'must be at most 2048 characters')
  .pipe(z.url({ protocol: /^https?$/, message: 'must be an http(s) URL' }));

export const aliasSchema = z
  .string()
  .trim()
  .regex(CODE_PATTERN, 'must be 4-32 characters: letters, digits, "-" or "_"')
  .refine((a) => !RESERVED_ALIASES.includes(a.toLowerCase()), 'is reserved');

export const expiresAtSchema = z.iso
  .datetime({ offset: true, message: 'must be an ISO 8601 date-time' })
  .refine((v) => Date.parse(v) > Date.now(), 'must be in the future');

export const createLinkSchema = z.object({
  targetUrl: targetUrlSchema,
  alias: aliasSchema.optional(),
  expiresAt: expiresAtSchema.optional(),
});
export type CreateLinkInput = z.infer<typeof createLinkSchema>;

export const updateLinkSchema = z
  .object({
    targetUrl: targetUrlSchema.optional(),
    expiresAt: expiresAtSchema.nullable().optional(),
  })
  .refine((v) => v.targetUrl !== undefined || v.expiresAt !== undefined, 'nothing to update');
export type UpdateLinkInput = z.infer<typeof updateLinkSchema>;

export const listLinksQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const uuidParamSchema = z.object({ id: z.uuid() });

/** Longest range the stats endpoint serves, in days (both ends inclusive). */
export const MAX_STATS_DAYS = 90;
/** Range used when `from` is omitted: `to` and the 6 days before it. */
export const DEFAULT_STATS_DAYS = 7;

const isoDaySchema = z.iso.date({ message: 'must be a YYYY-MM-DD date' });

/**
 * Query for GET /api/links/:id/stats. Days are UTC and inclusive. `today` (UTC) supplies the
 * defaults: to = today, from = to - 6.
 */
export function linkStatsQuerySchema(today: string) {
  return z
    .object({
      from: isoDaySchema.optional(),
      to: isoDaySchema.optional(),
      includeBots: z.stringbool().default(false),
    })
    .transform((q) => {
      const to = q.to ?? today;
      return { from: q.from ?? addDays(to, -(DEFAULT_STATS_DAYS - 1)), to, includeBots: q.includeBots };
    })
    .refine((q) => q.from <= q.to, { message: 'from must not be after to', path: ['from'] })
    .refine((q) => daysBetween(q.from, q.to) < MAX_STATS_DAYS, {
      message: `range must be at most ${MAX_STATS_DAYS} days`,
      path: ['from'],
    });
}
export type LinkStatsQuery = z.output<ReturnType<typeof linkStatsQuerySchema>>;

/** Every API key starts with this, so leaked keys are easy to recognise and scan for. */
export const API_KEY_PREFIX = 'fl_';
/** Characters of a key shown in the UI (`fl_` + 8). */
export const API_KEY_DISPLAY_LENGTH = 11;
/** Most unrevoked keys one user may hold. */
export const MAX_ACTIVE_API_KEYS = 20;

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1, 'is required').max(50, 'must be at most 50 characters'),
});
export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;

/** An API key as listed: never contains the key itself. */
export interface ApiKey {
  id: string;
  name: string;
  /** First 11 characters of the key (`fl_` + 8), for recognising it. */
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** Returned once, by POST /api/keys: the only time the full key is visible. */
export interface CreatedApiKey extends ApiKey {
  key: string;
}

export interface User {
  id: string;
  email: string;
  createdAt: string;
}

export interface Link {
  id: string;
  code: string;
  shortUrl: string;
  targetUrl: string;
  isCustom: boolean;
  expiresAt: string | null;
  totalClicks: number;
  createdAt: string;
  updatedAt: string;
}

export interface DeviceCounts {
  mobile: number;
  desktop: number;
  bot: number;
  other: number;
}

export interface ReferrerCount {
  host: string;
  clicks: number;
}

export interface DailyClicks {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  clicks: number;
  /** Distinct hashed IPs among non-bot clicks that day. */
  uniqueVisitors: number;
}

/**
 * Stats for one link over an inclusive UTC day range. With `includeBots: false`, `totals.clicks`
 * and `daily[].clicks` leave bot clicks out; `devices` always includes them; unique visitors and
 * referrers never count bots.
 */
export interface LinkStats {
  from: string;
  to: string;
  includeBots: boolean;
  totals: { clicks: number };
  /** One entry per day in the range, zero-filled. */
  daily: DailyClicks[];
  devices: DeviceCounts;
  /** Top 10 referrer hosts over the range. */
  topReferrers: ReferrerCount[];
}

export interface LinkPage {
  links: Link[];
  nextCursor: string | null;
}
