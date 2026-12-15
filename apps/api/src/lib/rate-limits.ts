import type { RateLimitOptions } from '@fastify/rate-limit';
import type { FastifyRequest } from 'fastify';

/**
 * Size of each route's in-memory limiter store. @fastify/rate-limit gives every route with its
 * own `config.rateLimit` a separate LocalStore (an LRU of this many keys; the plugin default is
 * 5 000 and the register-level `cache` option does not reach per-route stores, so it is set here).
 * Bounded memory: past this many distinct clients the least recently seen ones are forgotten.
 */
export const RATE_LIMIT_STORE_ENTRIES = 100_000;

/** Route config for "max requests per minute", or no limiter at all when max is 0. */
export function perMinute(max: number, options: Omit<RateLimitOptions, 'max' | 'timeWindow'> = {}): {
  rateLimit?: RateLimitOptions;
} {
  // max: 0 would make the plugin reject every request, so 0 means "do not attach the limiter".
  if (max === 0) return {};
  return { rateLimit: { max, timeWindow: '1 minute', cache: RATE_LIMIT_STORE_ENTRIES, ...options } };
}

/** Key for per-user limits; runs after authentication (hook: 'preHandler'). */
export function userKey(request: FastifyRequest): string {
  return request.user ? `user:${request.user.id}` : `ip:${request.ip}`;
}
