import fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { CAPABILITY_KEYS } from '@aidash/contracts';
import type {
  Adapter, AdapterBackfill, AdapterCapabilities, AdapterDetection, AdapterEvent, AdapterHealthPayload,
  Connection, ConnectionOptions, DashboardSnapshot, RuntimeSession, WorkSession,
} from '@aidash/contracts';
import { registerIntegrationRoutes } from '../../src/app/routes/integrations.js';
import { AdapterRegistry } from '../../src/adapters/registry.js';
import { EventBus } from '../../src/events/EventBus.js';
import { EventStore } from '../../src/events/EventStore.js';
import { IntegrationEnablement } from '../../src/observers/IntegrationEnablement.js';
import { IntegrationSupervisor } from '../../src/observers/IntegrationSupervisor.js';
import { Projection } from '../../src/state/Projection.js';
import { adapterEvent, statusProvenance } from '../core/helpers.js';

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

  it('records disable and re-enable in the shared enablement so the host can stop collection', async () => {
    const enablement = new IntegrationEnablement();
    const changes: Array<[string, boolean]> = [];
    enablement.onChange((integrationId, enabled) => changes.push([integrationId, enabled]));
    const app = fastify({ logger: false });
    registerIntegrationRoutes(app, () => snapshotWith([opencodeConnection]), {
      detect: async () => [{ integrationId: 'opencode', found: true, lastSeen: null }],
      setEnabled: (integrationId, _enabled, label): Connection => ({
        id: `integration:${integrationId}`,
        integrationId,
        label: label ?? integrationId,
        health: { status: 'healthy', lastEventAt: null },
      }),
      enablement,
    });

    await app.inject({
      method: 'POST', url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true, enabled: false },
    });
    expect(enablement.isDisabled('opencode')).toBe(true);
    expect(enablement.isDisabledForAdapter('opencode')).toBe(true);

    await app.inject({
      method: 'POST', url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true, enabled: true },
    });
    expect(enablement.isDisabled('opencode')).toBe(false);
    expect(changes).toEqual([['opencode', false], ['opencode', true]]);
    await app.close();
  });

  it('treats a suffixed adapter id as the integration label (claude -> claude-code)', () => {
    const enablement = new IntegrationEnablement();
    enablement.record('claude', false, null);
    expect(enablement.isDisabled('claude')).toBe(true);
    expect(enablement.isDisabledForAdapter('claude-code')).toBe(true);
    expect(enablement.isDisabledForAdapter('codex')).toBe(false);
  });
});

class FakeAdapter implements Adapter {
  readonly name = 'Fake adapter';
  readonly supportedVersions = ['1'];
  listener: ((event: AdapterEvent) => void) | null = null;
  subscribes = 0;
  disconnects = 0;
  connection: ConnectionOptions | null = null;

  constructor(readonly id: string) {}

  async detect(): Promise<AdapterDetection> {
    return { detected: true, sourceVersion: '1', permissionRequired: false };
  }
  async connect(options: ConnectionOptions): Promise<void> {
    this.connection = options;
  }
  async disconnect(): Promise<void> {
    this.disconnects++;
  }
  async listSessions(): Promise<readonly RuntimeSession[]> {
    return [];
  }
  async backfill(): Promise<AdapterBackfill> {
    return { events: [], nextCursor: null, hasMore: false };
  }
  async subscribe(onEvent: (event: AdapterEvent) => void): Promise<() => void> {
    this.listener = onEvent;
    this.subscribes++;
    return () => {
      if (this.listener === onEvent) this.listener = null;
    };
  }
  getCapabilities(): AdapterCapabilities {
    return Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, false])) as AdapterCapabilities;
  }
  getHealth(): AdapterHealthPayload {
    return { status: 'healthy', lastEventAt: null };
  }
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition was not met');
}

describe('integration supervision', () => {
  it('stops delivering events after disable, resumes on enable, and survives a WorkSession', async () => {
    const enablement = new IntegrationEnablement();
    const registry = new AdapterRegistry(() => undefined);
    const created: FakeAdapter[] = [];
    registry.register('opencode', () => {
      const adapter = new FakeAdapter('opencode');
      created.push(adapter);
      return adapter;
    });

    const store = new EventStore(64);
    const projection = new Projection();
    projection.setMode('live');
    let activeSession = 'ws-1';
    const bus = new EventBus((id) => id === activeSession, (event) => {
      store.append(event);
      projection.apply(event);
    });
    const supervisor = new IntegrationSupervisor(registry, enablement, (event) => bus.enqueue(event));
    const unsubscribe = enablement.onChange((integrationId, enabled) => {
      if (integrationId !== 'opencode') return;
      if (enabled) supervisor.start('opencode');
      else supervisor.stop('opencode');
    });
    const app = fastify({ logger: false });
    registerIntegrationRoutes(app, () => snapshotWith([opencodeConnection]), {
      detect: async () => [{ integrationId: 'opencode', found: true, lastSeen: null }],
      setEnabled: (integrationId, _enabled, label): Connection => ({
        id: `integration:${integrationId}`,
        integrationId,
        label: label ?? integrationId,
        health: { status: 'healthy', lastEventAt: null },
      }),
      enablement,
    });
    const connect = (enabled: boolean) => app.inject({
      method: 'POST', url: '/api/v1/integrations/connect',
      payload: { integrationId: 'opencode', approved: true, enabled },
    });

    const session: WorkSession = {
      id: 'ws-1', startedAt: '2026-11-28T09:00:00.000Z', status: 'active',
      captureContent: false, retainAnonymousAggregates: false,
    };
    let currentSession = session;
    const source = new AbortController();
    store.reset(session.id);
    projection.reset(session.id);
    supervisor.startSession(session, source.signal);
    await waitFor(() => created[0]?.listener !== null && created[0]?.listener !== undefined);

    let events = 0;
    const emit = (workSessionId: string): void => {
      created.at(-1)?.listener?.(adapterEvent('agent.started', {
        name: 'OpenCode agent', status: 'active', statusProvenance: statusProvenance(),
      }, {
        integrationId: 'opencode', connectionId: 'adapter:opencode', workSessionId,
        agentId: 'agent:1', eventId: `evt:${++events}`,
      }));
      bus.flush();
    };
    const snapshot = () => projection.snapshot(currentSession, store.recent(64), []);

    emit(session.id);
    expect(snapshot().recentEvents).toHaveLength(1);
    expect(created[0]?.connection?.workSessionId).toBe('ws-1');

    const staleListener = created[0]?.listener;
    await connect(false);
    await waitFor(() => (created[0]?.disconnects ?? 0) >= 1);
    staleListener?.(adapterEvent('agent.started', {
      name: 'Late agent', status: 'active', statusProvenance: statusProvenance(),
    }, {
      integrationId: 'opencode', connectionId: 'adapter:opencode', workSessionId: 'ws-1',
      agentId: 'agent:late', eventId: `evt:${++events}`,
    }));
    bus.flush();
    expect(snapshot().recentEvents).toHaveLength(1);

    await connect(true);
    await waitFor(() => created.length === 2 && created[1]?.listener !== null && created[1]?.listener !== undefined);
    emit('ws-1');
    expect(snapshot().recentEvents).toHaveLength(2);

    const second: WorkSession = {
      id: 'ws-2', startedAt: '2026-11-28T10:00:00.000Z', status: 'active',
      captureContent: false, retainAnonymousAggregates: false,
    };
    activeSession = second.id;
    currentSession = second;
    store.reset(second.id);
    projection.reset(second.id);
    const secondSource = new AbortController();
    await connect(false);
    await waitFor(() => (created[1]?.disconnects ?? 0) >= 1);
    supervisor.startSession(second, secondSource.signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(created).toHaveLength(2);
    expect(snapshot().recentEvents).toHaveLength(0);

    await connect(true);
    await waitFor(() => created.length === 3 && created[2]?.listener !== null && created[2]?.listener !== undefined);
    expect(created[2]?.connection?.workSessionId).toBe('ws-2');
    emit('ws-2');
    expect(snapshot().recentEvents).toHaveLength(1);

    unsubscribe();
    enablement.record('opencode', false, null);
    secondSource.abort();
    source.abort();
    supervisor.stopAll();
    await app.close();
  });
});
