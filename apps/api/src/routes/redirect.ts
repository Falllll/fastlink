import type { FastifyInstance } from 'fastify';
import { CODE_PATTERN } from '@fastlink/shared';
import { AppError, errors } from '../lib/errors.js';
import { findRedirectTarget } from '../services/links.js';

/**
 * GET /:code → 302. M1: reads Postgres directly (no cache, no click tracking yet).
 * Never writes to the database in the request path.
 */
export async function redirectRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.database;

  app.get<{ Params: { code: string } }>('/:code', async (request, reply) => {
    const { code } = request.params;
    if (!CODE_PATTERN.test(code)) throw errors.notFound('Short link not found');

    const target = await findRedirectTarget(db, code);
    if (!target) throw errors.notFound('Short link not found');
    if (target.expiresAt && target.expiresAt.getTime() <= Date.now()) {
      throw new AppError(410, 'GONE', 'This short link has expired');
    }

    // 302, not 301: browsers cache 301s forever and later clicks would never reach us.
    return reply
      .header('cache-control', 'private, max-age=0')
      .redirect(target.targetUrl, 302);
  });
}
