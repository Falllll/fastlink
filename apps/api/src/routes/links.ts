import type { FastifyInstance } from 'fastify';
import {
  createLinkSchema,
  listLinksQuerySchema,
  updateLinkSchema,
  uuidParamSchema,
  type ApiDataBody,
  type Link,
  type LinkPage,
} from '@fastlink/shared';
import { parse } from '../lib/errors.js';
import { currentUser, requireUser } from '../plugins/auth.js';
import { createLink, deleteOwnLink, getOwnLink, listLinks, updateOwnLink } from '../services/links.js';

export async function linkRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.database;
  const base = app.config.publicBaseUrl;

  app.addHook('preHandler', requireUser);

  app.post('/api/links', async (request, reply) => {
    const input = parse(createLinkSchema, request.body);
    const link = await createLink(db, currentUser(request).id, input, base);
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

  app.patch('/api/links/:id', async (request) => {
    const { id } = parse(uuidParamSchema, request.params);
    const input = parse(updateLinkSchema, request.body);
    const body: ApiDataBody<Link> = { data: await updateOwnLink(db, currentUser(request).id, id, input, base) };
    return body;
  });

  app.delete('/api/links/:id', async (request, reply) => {
    const { id } = parse(uuidParamSchema, request.params);
    await deleteOwnLink(db, currentUser(request).id, id);
    return reply.status(204).send();
  });
}
