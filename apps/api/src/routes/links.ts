import type { FastifyInstance } from 'fastify';
import {
  createLinkSchema,
  linkStatsQuerySchema,
  listLinksQuerySchema,
  updateLinkSchema,
  uuidParamSchema,
  type ApiDataBody,
  type Link,
  type LinkPage,
  type LinkStats,
  utcDay,
} from '@fastlink/shared';
import { parse } from '../lib/errors.js';
import { perMinute, userKey } from '../lib/rate-limits.js';
import { currentUser, requireUserOrApiKey } from '../plugins/auth.js';
import { createLink, deleteOwnLink, getOwnLink, listLinks, updateOwnLink } from '../services/links.js';
import { getOwnLinkStats } from '../services/stats.js';

export async function linkRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.database;
  const base = app.config.publicBaseUrl;
  const resolver = app.linkResolver;

  // Session cookie or API key (Bearer) for every /api/links route.
  app.addHook('preHandler', requireUserOrApiKey);

  // Per user, not per IP or per key: the limiter runs as a route preHandler, i.e. after the
  // auth hook above, so cookie and API-key calls of one user share one budget.
  const createLimit = perMinute(app.config.rateLimits.linkCreatePerMin, { hook: 'preHandler', keyGenerator: userKey });

  app.post('/api/links', { config: createLimit }, async (request, reply) => {
    const input = parse(createLinkSchema, request.body);
    const link = await createLink(db, currentUser(request).id, input, base);
    // The code may sit in the negative cache if someone requested it before it existed.
    await resolver.invalidate(link.code);
    const body: ApiDataBody<Link> = { data: link };
    return reply.status(201).send(body);
  });

  app.get('/api/links', async (request) => {
    const query = parse(listLinksQuerySchema, request.query);
    const body: ApiDataBody<LinkPage> = { data: await listLinks(db, currentUser(request).id, query, base) };
    return body;
  });

  app.get('/api/links/:id', async (request) => {
    const { id } = parse(uuidParamSchema, request.params);
    const body: ApiDataBody<Link> = { data: await getOwnLink(db, currentUser(request).id, id, base) };
    return body;
  });

  app.get('/api/links/:id/stats', async (request) => {
    const { id } = parse(uuidParamSchema, request.params);
    const query = parse(linkStatsQuerySchema(utcDay(app.now())), request.query);
    const body: ApiDataBody<LinkStats> = { data: await getOwnLinkStats(db, currentUser(request).id, id, query) };
    return body;
  });

  app.patch('/api/links/:id', async (request) => {
    const { id } = parse(uuidParamSchema, request.params);
    const input = parse(updateLinkSchema, request.body);
    const link = await updateOwnLink(db, currentUser(request).id, id, input, base);
    await resolver.invalidate(link.code); // after the commit, never before
    const body: ApiDataBody<Link> = { data: link };
    return body;
  });

  app.delete('/api/links/:id', async (request, reply) => {
    const { id } = parse(uuidParamSchema, request.params);
    const { code } = await deleteOwnLink(db, currentUser(request).id, id);
    await resolver.invalidate(code); // after the commit, never before
    return reply.status(204).send();
  });
}
