import type { FastifyInstance } from 'fastify';
import type { HealthResponse } from '@fastlink/shared';

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health', async (_request, reply) => {
    const dbUp = await app.database.ping();
    const res: HealthResponse = { ok: dbUp, db: dbUp ? 'up' : 'down' };
    return reply.status(dbUp ? 200 : 503).send(res);
  });
}
