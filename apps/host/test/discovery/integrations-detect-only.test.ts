import fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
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

function buildApp(setEnabled = vi.fn((integrationId: string, _enabled: boolean, label?: string): Connection => ({
  id: `integration:${integrationId}`,
  integrationId,
  label: label ?? integrationId,
  health: { status: 'connecting', lastEventAt: null },
}))) {
  const app = fastify({ logger: false });
  registerIntegrationRoutes(app, emptySnapshot, {
    detect: async () => [
      { integrationId: 'opencode', found: true, lastSeen: '2026-11-28T00:00:00.000Z' },
      { integrationId: 'cursor', found: true, lastSeen: '2026-11-28T01:00:00.000Z' },
      { integrationId: 'zed', found: false, lastSeen: null, reason: 'Source not found' },
    ],
    setEnabled,
  });
  return { app, setEnabled };
}

describe('detect-only integrations', () => {
  it('lists a found detect-only tool with no capabilities and hides an absent one', async () => {
    const { app } = buildApp();
    const response = await app.inject({ method: 'GET', url: '/api/v1/integrations' });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      integrations: { id: string; name: string; capabilities: Record<string, boolean> }[];
      detected: { integrationId: string; found: boolean }[];
      connections: unknown[];
    };
    const ids = body.integrations.map((tool) => tool.id);
    expect(ids).toContain('cursor');
    expect(ids).toContain('opencode');
    expect(ids).not.toContain('zed');
    const cursor = body.integrations.find((tool) => tool.id === 'cursor');
    expect(cursor?.name).toBe('Cursor');
    expect(Object.values(cursor?.capabilities ?? {})).not.toHaveLength(0);
    expect(Object.values(cursor?.capabilities ?? {}).every((value) => value === false)).toBe(true);
    expect(body.detected).toContainEqual(expect.objectContaining({ integrationId: 'cursor', found: true }));
    expect(body.connections).toHaveLength(0);
    await app.close();
  });

  it('rejects an enable request for a detect-only tool with 409 and starts nothing', async () => {
    const { app, setEnabled } = buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/integrations/connect',
      payload: { integrationId: 'cursor', approved: true, enabled: true },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'This tool is detected, but live telemetry is not supported yet.' });
    expect(setEnabled).not.toHaveBeenCalled();

    const listed = await app.inject({ method: 'GET', url: '/api/v1/integrations' });
    expect((listed.json() as { connections: unknown[] }).connections).toHaveLength(0);
    await app.close();
  });
});
