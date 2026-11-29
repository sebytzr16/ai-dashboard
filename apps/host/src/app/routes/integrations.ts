import type { DashboardSnapshot, IntegrationsResponse } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';

export function registerIntegrationRoutes(app: FastifyInstance, snapshot: () => DashboardSnapshot): void {
  app.get('/api/v1/integrations', (): IntegrationsResponse => {
    const { integrations, connections } = snapshot();
    return { integrations, connections };
  });
  app.post('/api/v1/integrations/connect', (_request, reply) =>
    reply.code(501).send({ code: 'unsupported', message: 'Real integrations are disabled in demo mode' }));
}
