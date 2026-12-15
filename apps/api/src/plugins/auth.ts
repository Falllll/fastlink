import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { User } from '@fastlink/shared';
import { errors } from '../lib/errors.js';
import { findApiKeyUser, LastUsedThrottle, touchApiKey } from '../services/api-keys.js';
import { findSessionUser } from '../services/auth.js';

export const SESSION_COOKIE = 'fl_session';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `requireUser` / `requireUserOrApiKey`. */
    user: User | null;
  }
  interface FastifyInstance {
    apiKeyLastUsed: LastUsedThrottle;
  }
}

/** preHandler: resolves the session cookie to a user or answers 401. */
export async function requireUser(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const token = request.cookies[SESSION_COOKIE];
  const user = token ? await findSessionUser(request.server.database.db, token) : null;
  if (!user) throw errors.unauthorized();
  request.user = user;
}

/**
 * preHandler for the REST API (/api/links*): a session cookie OR `Authorization: Bearer fl_...`.
 * When an Authorization header is present it must be a valid, unrevoked API key, otherwise 401,
 * and the cookie is ignored (no silent fallback to a browser session).
 */
export async function requireUserOrApiKey(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = request.headers.authorization;
  if (header === undefined) return requireUser(request, reply);

  const match = /^Bearer (\S+)$/.exec(header);
  const { db } = request.server.database;
  const found = match?.[1] ? await findApiKeyUser(db, match[1]) : null;
  if (!found) throw errors.unauthorized('Invalid or revoked API key');
  request.user = found.user;

  const now = request.server.now();
  if (request.server.apiKeyLastUsed.shouldWrite(found.keyId, now.getTime())) {
    // Bookkeeping only: a failed write must not fail the API call.
    await touchApiKey(db, found.keyId, now).catch((err: unknown) => request.log.warn({ err }, 'last_used_at not saved'));
  }
}

/** Narrow `request.user` after `requireUser` ran. */
export function currentUser(request: FastifyRequest): User {
  if (!request.user) throw errors.unauthorized();
  return request.user;
}

export const authPlugin = fp(async (app: FastifyInstance) => {
  app.decorateRequest('user', null);
  app.decorate('apiKeyLastUsed', new LastUsedThrottle());
});
