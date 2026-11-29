import fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { Connection, DashboardSnapshot } from '@aidash/contracts';
import { registerIntegrationRoutes } from '../../src/app/routes/integrations.js';

function emptySnapshot(): DashboardSnapshot {
  return {
    schemaVersion: 1,
    mode: 'live',
    asOf: new Date().toISOString(),
    throughHostSequence: 0,
    workSession: null,
    integrations: [],
    connections: [],
    projects: [],
    runtimeSessions: [],
    agents: [],
    groups: [],
    panels: [],
    tasks: [],
    worktrees: [],
    alerts: [],
    notes: [],
    rollups: [],
    samples: [],
    recentEvents: [],
  };
}

function buildApp(overrides: { detected?: boolean; enable?: boolean } = {}) {
  const app = fastify({ logger: false });
  registerIntegrationRoutes(app, emptySnapshot, {
    detect: async () => [{
      integrationId: 'opencode',
      found: overrides.detected ?? true,
      lastSeen: '2026-11-28T00:00:00.000Z',
    }],
    setEnabled: (integrationId, _enabled, label): Connection => ({
      id: `integration:${integrationId}`,
      integrationId,
      label: label ?? integrationId,
      health: { status: overrides.enable === false ? 'degraded' : 'connecting', lastEventAt: null },
    }),
  });
  return app;
}

describe('integration routes', () => {
  it('returns detected integrations, capability view and health', async () => {
    const app = buildApp();
    const response = await app.inject({ method: 'GET', url: '/api/v1/integrations' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      discovery: 'ok',
      detected: [{ integrationId: 'opencode', found: true }],
      health: { opencode: { status: 'disconnected' } },
    });
    await app.close();
  });

  it('validates hostile connect requests before enabling anything', async () => {
    const app = buildApp();
    const unapproved = await app.inject({
      method: 'POST', url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode' },
    });
    expect(unapproved.statusCode).toBe(400);

    const oversized = await app.inject({
      method: 'POST', url: '/api/v1/integrations/connect',
      payload: { integrationId: 'x'.repeat(300), approved: true },
    });
    expect(oversized.statusCode).toBe(400);

    const unknown = await app.inject({
      method: 'POST', url: '/api/v1/integrations/connect',
      payload: { integrationId: 'other-tool', approved: true },
    });
    expect(unknown.statusCode).toBe(404);

    const notDetected = buildApp({ detected: false });
    const missing = await notDetected.inject({
      method: 'POST', url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true },
    });
    expect(missing.statusCode).toBe(404);
    await notDetected.close();
    await app.close();
  });

  it('enables idempotently and disables a detected integration', async () => {
    const app = buildApp();
    const first = await app.inject({
      method: 'POST', url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true, label: 'OpenCode local' },
    });
    expect(first.statusCode).toBe(200);
    const connection = first.json().connection as Connection;
    expect(connection).toMatchObject({ id: 'integration:opencode', label: 'OpenCode local' });

    const second = await app.inject({
      method: 'POST', url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true },
    });
    expect(second.json().connection.id).toBe(connection.id);

    const listed = await app.inject({ method: 'GET', url: '/api/v1/integrations' });
    expect(listed.json().connections).toHaveLength(1);

    const disabled = await app.inject({
      method: 'POST', url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true, enabled: false },
    });
    expect(disabled.statusCode).toBe(200);
    expect(disabled.json().connection.health.status).toBe('disconnected');
    const afterDisable = await app.inject({ method: 'GET', url: '/api/v1/integrations' });
    expect(afterDisable.json().connections).toHaveLength(0);
    await app.close();
  });

  it('falls back to local discovery and reports degraded wiring when no adapter is injected', async () => {
    const app = fastify({ logger: false });
    registerIntegrationRoutes(app, emptySnapshot, {
      detect: async () => [{
        integrationId: 'opencode',
        found: true,
        lastSeen: '2026-11-28T00:00:00.000Z',
      }],
    });
    const listed = await app.inject({ method: 'GET', url: '/api/v1/integrations' });
    expect(listed.json()).toMatchObject({ detected: [{ integrationId: 'opencode', found: true }], discovery: 'ok' });
    const connect = await app.inject({
      method: 'POST', url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true },
    });
    expect(connect.statusCode).toBe(200);
    expect(connect.json().connection.health).toMatchObject({
      status: 'degraded', reason: 'Adapter startup requires host wiring',
    });
    await app.close();
  });
});
