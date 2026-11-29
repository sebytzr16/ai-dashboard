import fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { registerWorkSessionRoutes } from '../../src/app/routes/work-sessions.js';
import type { WorkSessionRouteOptions } from '../../src/app/routes/work-sessions.js';
import { WorkSessionManager } from '../../src/privacy/WorkSessionManager.js';

it('requires a local authorization hook before registering work-session routes', async () => {
  const app = fastify();
  try {
    const sessions = new WorkSessionManager();
    expect(() => registerWorkSessionRoutes(app, sessions, vi.fn(), vi.fn(), {} as WorkSessionRouteOptions))
      .toThrow('WorkSession routes require a local authorization hook');
    expect(app.hasRoute({ method: 'POST', url: '/api/v1/work-sessions/start' })).toBe(false);
  } finally {
    await app.close();
  }
});
