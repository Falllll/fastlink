import type { FastifyInstance } from 'fastify';
import { CODE_PATTERN } from '@fastlink/shared';
import { classifyDevice, referrerHost } from '../clicks/classify.js';
import { AppError, errors } from '../lib/errors.js';
import { perMinute } from '../lib/rate-limits.js';

/**
 * GET /:code → 302. Cache first (LinkResolver), database only on a miss. The click goes to the
 * in-process batcher; nothing is written to the database in the request path (except in the
 * benchmark-only CLICK_SINK=sync mode).
 */
export async function redirectRoutes(app: FastifyInstance): Promise<void> {
  const resolver = app.linkResolver;
  const { clickSink, ipHasher, syncClickWriter } = app;

  // Per client IP, checked in onRequest before any lookup, so unknown codes (404) count too:
  // that is what bounds a flood of unique random codes, which the negative cache cannot absorb.
  const limit = perMinute(app.config.rateLimits.redirectPerMin);

  app.get<{ Params: { code: string } }>('/:code', { config: limit }, async (request, reply) => {
    const { code } = request.params;
    if (!CODE_PATTERN.test(code)) throw errors.notFound('Short link not found');

    const result = await resolver.resolve(code);
    if (result.kind === 'missing') throw errors.notFound('Short link not found');
    if (result.kind === 'expired') throw new AppError(410, 'GONE', 'This short link has expired');

    // Record the click without waiting for the database; a broken sink must never fail the redirect.
    try {
      const event = {
        linkId: result.link.linkId,
        clickedAt: new Date(),
        referrerHost: referrerHost(request.headers.referer),
        device: classifyDevice(request.headers['user-agent']),
        ipHash: ipHasher.hash(request.ip),
      };
      // CLICK_SINK=sync is the benchmark-only exception: it awaits one database write per click.
      if (syncClickWriter) await syncClickWriter.record(event);
      else clickSink.push(event);
    } catch (err) {
      request.log.warn({ err }, 'click not recorded');
    }

    // 302, not 301: browsers cache 301s forever and later clicks would never reach us.
    return reply
      .header('cache-control', 'private, max-age=0')
      .redirect(result.link.targetUrl, 302);
  });
}
