import type { FastifyInstance } from 'fastify';
import { createApiKeySchema, uuidParamSchema, type ApiDataBody, type ApiKey, type CreatedApiKey } from '@fastlink/shared';
import { parse } from '../lib/errors.js';
import { perMinute, userKey } from '../lib/rate-limits.js';
import { currentUser, requireUser } from '../plugins/auth.js';
import { createApiKey, listApiKeys, revokeOwnApiKey } from '../services/api-keys.js';

/** Key creations per minute per user (fixed; not a load-test knob). */
export const KEY_CREATE_PER_MIN = 10;

/** API key management. Session cookie only: an API key can never mint or revoke keys. */
export async function keyRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.database;
  app.addHook('preHandler', requireUser);

  app.get('/api/keys', async (request) => {
    const body: ApiDataBody<ApiKey[]> = { data: await listApiKeys(db, currentUser(request).id) };
    return body;
  });

  // The 20-active cap does not stop a revoke/create loop from growing the table; this does.
  const createLimit = perMinute(KEY_CREATE_PER_MIN, { hook: 'preHandler', keyGenerator: userKey });

  app.post('/api/keys', { config: createLimit }, async (request, reply) => {
    const { name } = parse(createApiKeySchema, request.body);
    const body: ApiDataBody<CreatedApiKey> = { data: await createApiKey(db, currentUser(request).id, name) };
    return reply.status(201).header('cache-control', 'no-store').send(body);
  });

  app.delete('/api/keys/:id', async (request, reply) => {
    const { id } = parse(uuidParamSchema, request.params);
    await revokeOwnApiKey(db, currentUser(request).id, id);
    return reply.status(204).send();
  });
}
