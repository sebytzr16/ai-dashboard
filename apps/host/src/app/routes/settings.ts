import type { DashboardSettings, DashboardSnapshot, SettingsResponse } from '@aidash/contracts';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { requireAuth } from '../../auth/AuthService.js';
import type { AuthService } from '../../auth/AuthService.js';
import type { SettingsPatch, SettingsService } from '../../settings/SettingsService.js';
import { CaptureChangeError, LanUnavailableError } from '../../settings/SettingsService.js';
import { SettingsValidationError } from '../../settings/schema.js';

export interface SettingsRouteOptions {
  /** Shared instances so pairing/auth and settings agree on the data directory. */
  settings: SettingsService;
  auth: AuthService;
  startupNetworkSettings?: Pick<DashboardSettings, 'lanEnabled' | 'lanInterface' | 'port'>;
}

const DEVICE_PREFERENCES = new Set([
  'theme', 'reducedMotion', 'panels', 'agentRoles',
]);

export function registerSettingsRoutes(
  app: FastifyInstance,
  snapshot: () => DashboardSnapshot,
  { settings, auth, startupNetworkSettings = settings.read() }: SettingsRouteOptions,
): void {
  // The snapshot provider stays in the signature for W1 composition; the
  // persisted settings document is the source of truth for the panels list.
  void snapshot;
  async function response(current: DashboardSettings): Promise<SettingsResponse> {
    const { interfaces, automaticLanAddress } = await settings.discoverLan();
    return {
      ...current,
      lanInterfaces: interfaces.map(({ name, address, family, virtual }) => ({ name, address, family, virtual })),
      automaticLanAddress,
      lanResolvable: current.lanInterface === null
        ? automaticLanAddress !== null
        : interfaces.some(({ address }) => address === current.lanInterface),
      restartRequired: current.lanEnabled !== startupNetworkSettings.lanEnabled ||
        current.lanInterface !== startupNetworkSettings.lanInterface || current.port !== startupNetworkSettings.port,
    };
  }
  const preHandler = requireAuth(auth);
  const writeGuard = requireAuth(auth, ({ body }) => typeof body === 'object' && body !== null &&
    Object.keys(body).some((key) => !DEVICE_PREFERENCES.has(key)));

  function reject(reply: FastifyReply, error: unknown): FastifyReply {
    if (error instanceof CaptureChangeError) {
      return reply.code(500).send({ code: 'capture_change_failed', message: error.message });
    }
    if (error instanceof LanUnavailableError) {
      return reply.code(409).send({ code: 'lan_unavailable', message: error.message });
    }
    if (error instanceof SettingsValidationError) {
      return reply.code(400).send({ code: error.code, message: 'Settings request is invalid' });
    }
    return reply.code(500).send({ code: 'settings_failed', message: 'Could not save settings' });
  }

  app.get('/api/v1/settings', { preHandler }, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return response(settings.read());
  });

  app.patch('/api/v1/settings', { preHandler: writeGuard, bodyLimit: 16_384 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const body = request.body;
      if (body === undefined) throw new SettingsValidationError('body', 'Settings body must be a JSON object');
      const updated = await settings.update(body as SettingsPatch);
      return reply.send(await response(updated));
    } catch (error) {
      return reject(reply, error);
    }
  });
}
