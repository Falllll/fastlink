import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { User } from '@fastlink/shared';
import { errors } from '../lib/errors.js';
import { findSessionUser } from '../services/auth.js';

export const SESSION_COOKIE = 'fl_session';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `requireUser`. */
    user: User | null;
  }
}

/** preHandler: resolves the session cookie to a user or answers 401. */
export async function requireUser(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const token = request.cookies[SESSION_COOKIE];
  const user = token ? await findSessionUser(request.server.database.db, token) : null;
  if (!user) throw errors.unauthorized();
  request.user = user;
}

/** Narrow `request.user` after `requireUser` ran. */
export function currentUser(request: FastifyRequest): User {
  if (!request.user) throw errors.unauthorized();
  return request.user;
}

export const authPlugin = fp(async (app: FastifyInstance) => {
  app.decorateRequest('user', null);
});
