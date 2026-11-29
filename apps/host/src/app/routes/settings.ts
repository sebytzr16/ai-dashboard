import type { DashboardSnapshot } from '@aidash/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AuthService, requireAuth } from '../../auth/AuthService.js';
import { SettingsService } from '../../settings/SettingsService.js';
import type { SettingsPatch } from '../../settings/SettingsService.js';
import { SettingsValidationError } from '../../settings/schema.js';

export interface SettingsRouteOptions {
  /** Shared instances so pairing/auth and settings agree on the data directory. */
  settings?: SettingsService;
  auth?: AuthService;
}

export function registerSettingsRoutes(
  app: FastifyInstance,
  snapshot: () => DashboardSnapshot,
  options: SettingsRouteOptions = {},
): void {
  let settings = options.settings;
  const getSettings = (): SettingsService => {
    settings ??= new SettingsService();
    return settings;
  };
  // The snapshot provider stays in the signature for W1 composition; the
  // persisted settings document is the source of truth for the panels list.
  void snapshot;
  let authInstance = options.auth;
  const getAuth = (): AuthService => {
    authInstance ??= new AuthService([], {
      allowLoopbackWithoutToken: () => getSettings().read().allowLoopbackWithoutToken,
    });
    return authInstance;
  };
  let guard: ReturnType<typeof requireAuth> | undefined;
  const getGuard = (): ReturnType<typeof requireAuth> => {
    guard ??= requireAuth(getAuth());
    return guard;
  };
  const preHandler = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await getGuard()(request, reply);
  };

  function reject(reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof SettingsValidationError) {
      return reply.code(400).send({ code: error.code, message: error.message, field: error.field });
    }
    throw error;
  }

  app.get('/api/v1/settings', { preHandler }, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return getSettings().read();
  });

  app.patch('/api/v1/settings', { preHandler, bodyLimit: 16_384 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const body = request.body;
      if (body === undefined) throw new SettingsValidationError('body', 'Settings body must be a JSON object');
      const updated = await getSettings().update(body as SettingsPatch);
      return reply.send(updated);
    } catch (error) {
      return reject(reply, error);
    }
  });
}
