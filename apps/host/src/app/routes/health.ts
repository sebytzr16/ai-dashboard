import { SCHEMA_VERSION } from '@aidash/contracts';
import type { CapabilitiesResponse, HealthResponse } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';

export function registerHealthRoutes(app: FastifyInstance): void {
  app.get('/api/v1/health', (): HealthResponse => ({ status: 'ok', version: '0.1.0', schemaVersion: SCHEMA_VERSION }));
  app.get('/api/v1/capabilities', (): CapabilitiesResponse => ({
    mode: 'demo', lan: false, secureChat: false, resourceSampling: false, aggregateHistory: false,
  }));
}
