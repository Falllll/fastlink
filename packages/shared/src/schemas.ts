import { z } from 'zod';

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

export interface LinkPage {
  links: Link[];
  nextCursor: string | null;
}
