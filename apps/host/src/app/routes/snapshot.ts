import type { DashboardSnapshot, ProjectsResponse } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';

export function registerSnapshotRoutes(app: FastifyInstance, snapshot: () => DashboardSnapshot): void {
  app.get('/api/v1/snapshot', () => snapshot());
  app.get('/api/v1/projects', (): ProjectsResponse => ({ projects: snapshot().projects }));
}
