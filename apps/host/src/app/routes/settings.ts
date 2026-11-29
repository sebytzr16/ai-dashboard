import type { DashboardSnapshot, SettingsResponse } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';

export function registerSettingsRoutes(app: FastifyInstance, snapshot: () => DashboardSnapshot): void {
  app.get('/api/v1/settings', (): SettingsResponse => ({
    privacyMode: false, captureContent: false, retainAnonymousAggregates: false, resourceSampling: false,
    lanEnabled: false, panels: snapshot().panels, alertSound: false, suppressedAlertRules: [],
  }));
  app.patch('/api/v1/settings', (_request, reply) =>
    reply.code(501).send({ code: 'unsupported', message: 'Settings changes are not available yet' }));
}
