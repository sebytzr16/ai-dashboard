import fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { Connection, DashboardSnapshot } from '@aidash/contracts';
import { registerIntegrationRoutes } from '../../src/app/routes/integrations.js';

function snapshotWith(connections: readonly Connection[]): DashboardSnapshot {
  return {
    schemaVersion: 1,
    mode: 'live',
    asOf: new Date().toISOString(),
    throughHostSequence: 0,
    workSession: null,
    integrations: [],
    connections,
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

const opencodeConnection: Connection = {
  id: 'integration:opencode',
  integrationId: 'opencode',
  label: 'OpenCode local',
  health: { status: 'healthy', lastEventAt: '2026-11-28T09:00:00.000Z' },
};

const codexConnection: Connection = {
  id: 'integration:codex',
  integrationId: 'codex',
  label: 'Codex local',
  health: { status: 'healthy', lastEventAt: '2026-11-28T09:05:00.000Z' },
};

function buildApp(connections: readonly Connection[]) {
  const app = fastify({ logger: false });
  registerIntegrationRoutes(app, () => snapshotWith(connections), {
    detect: async () => [
      { integrationId: 'opencode', found: true, lastSeen: '2026-11-28T00:00:00.000Z' },
      { integrationId: 'codex', found: true, lastSeen: '2026-11-28T00:00:00.000Z' },
    ],
    setEnabled: (integrationId, _enabled, label): Connection => ({
      id: `integration:${integrationId}`,
      integrationId,
      label: label ?? integrationId,
      health: { status: 'healthy', lastEventAt: null },
    }),
  });
  return app;
}

describe('authoritative integration enablement', () => {
  it('hides a disabled snapshot connection so the switch does not flip back after refresh', async () => {
    const app = buildApp([opencodeConnection]);
    const disabled = await app.inject({
      method: 'POST',
      url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true, enabled: false },
    });
    expect(disabled.statusCode).toBe(200);
    expect(disabled.json().connection).toMatchObject({
      id: 'integration:opencode',
      integrationId: 'opencode',
      label: 'OpenCode local',
      health: { status: 'disconnected' },
    });

    const listed = await app.inject({ method: 'GET', url: '/api/v1/integrations' });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().connections).toHaveLength(0);
    expect(listed.json().health.opencode).toMatchObject({
      status: 'disconnected',
      reason: 'Integration disabled locally',
    });
    await app.close();
  });

  it('keeps other snapshot connections and can re-enable the disabled integration', async () => {
    const app = buildApp([opencodeConnection, codexConnection]);
    await app.inject({
      method: 'POST',
      url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true, enabled: false },
    });

    const afterDisable = await app.inject({ method: 'GET', url: '/api/v1/integrations' });
    expect(afterDisable.json().connections).toHaveLength(1);
    expect(afterDisable.json().connections[0].integrationId).toBe('codex');
    expect(afterDisable.json().health.codex.status).toBe('healthy');

    const reEnabled = await app.inject({
      method: 'POST',
      url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true, enabled: true },
    });
    expect(reEnabled.statusCode).toBe(200);
    expect(reEnabled.json().connection).toMatchObject({ integrationId: 'opencode', health: { status: 'healthy' } });

    const afterEnable = await app.inject({ method: 'GET', url: '/api/v1/integrations' });
    const ids = (afterEnable.json().connections as Connection[]).map((connection) => connection.integrationId).sort();
    expect(ids).toEqual(['codex', 'opencode']);
    await app.close();
  });

  it('does not call the adapter for a disable request', async () => {
    const app = fastify({ logger: false });
    const setEnabled = vi.fn((integrationId: string, _enabled: boolean, label?: string): Connection => ({
      id: `integration:${integrationId}`,
      integrationId,
      label: label ?? integrationId,
      health: { status: 'healthy', lastEventAt: null },
    }));
    registerIntegrationRoutes(app, () => snapshotWith([opencodeConnection]), {
      detect: async () => [{ integrationId: 'opencode', found: true, lastSeen: null }],
      setEnabled,
    });

    await app.inject({
      method: 'POST',
      url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true, enabled: false },
    });
    expect(setEnabled).not.toHaveBeenCalled();
    await app.close();
  });
});
