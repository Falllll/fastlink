import type { FastifyInstance, FastifyReply } from 'fastify';
import { credentialsSchema, type ApiDataBody, type User } from '@fastlink/shared';
import { parse } from '../lib/errors.js';
import { perMinute } from '../lib/rate-limits.js';
import { currentUser, requireUser, SESSION_COOKIE } from '../plugins/auth.js';
import { authenticate, createSession, deleteSession, registerUser, SESSION_TTL_MS } from '../services/auth.js';

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app.database;

  async function startSession(reply: FastifyReply, userId: string): Promise<void> {
    const session = await createSession(db, userId);
    reply.setCookie(SESSION_COOKIE, session.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: app.config.cookieSecure,
      path: '/',
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });
  }

  // Per-IP limits on credential endpoints (in-memory store; see DESIGN §5).
  const authRateLimit = perMinute(10);

  app.post('/api/auth/register', { config: authRateLimit }, async (request, reply) => {
    const { email, password } = parse(credentialsSchema, request.body);
    const user = await registerUser(db, email, password);
    await startSession(reply, user.id);
    const body: ApiDataBody<User> = { data: user };
    return reply.status(201).send(body);
  });

  app.post('/api/auth/login', { config: authRateLimit }, async (request, reply) => {
    const { email, password } = parse(credentialsSchema, request.body);
    const user = await authenticate(db, email, password);
    await startSession(reply, user.id);
    const body: ApiDataBody<User> = { data: user };
    return reply.send(body);
  });

  app.post('/api/auth/logout', { preHandler: requireUser }, async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) await deleteSession(db, token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.status(204).send();
  });

  app.get('/api/me', { preHandler: requireUser }, async (request) => {
    const body: ApiDataBody<User> = { data: currentUser(request) };
    return body;
  });
}
