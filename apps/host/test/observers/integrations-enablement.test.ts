import fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { CAPABILITY_KEYS } from '@aidash/contracts';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  Adapter, AdapterBackfill, AdapterCapabilities, AdapterDetection, AdapterEvent, AdapterHealthPayload,
  Connection, ConnectionOptions, DashboardSnapshot, RuntimeSession, WorkSession,
} from '@aidash/contracts';
import { registerIntegrationRoutes } from '../../src/app/routes/integrations.js';
import { buildApp as buildHost } from '../../src/app.js';
import { AdapterRegistry } from '../../src/adapters/registry.js';
import { DiscoveryService } from '../../src/discovery/DiscoveryService.js';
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
  it('drops pending events immediately even if the integration is re-enabled before flush', () => {
    const enablement = new IntegrationEnablement();
    const delivered = vi.fn();
    const keep = enablement.acceptsEvent.bind(enablement);
    const bus = new EventBus((_id, event) => keep(event), delivered);
    const event = (integrationId: string) => adapterEvent('agent.started', {
      name: integrationId, status: 'active', statusProvenance: statusProvenance(),
    }, { integrationId });

    expect(bus.enqueue(event('claude-code'))).toBe('queued');
    expect(bus.enqueue(event('codex'))).toBe('queued');
    enablement.record('claude', false, null);
    bus.discardPending(keep);
    expect(bus.enqueue(event('demo-claude-code'))).toBe('inactive');
    enablement.record('claude', true, null);
    bus.flush();
    expect(delivered).toHaveBeenCalledTimes(1);
    expect(delivered).toHaveBeenCalledWith(expect.objectContaining({
      source: expect.objectContaining({ integrationId: 'codex' }),
    }));
  });

  it('lists and disables an automatically supervised tool when discovery is unavailable', async () => {
    const app = fastify({ logger: false });
    const enablement = new IntegrationEnablement();
    const detect = vi.fn(async () => { throw new Error('Discovery failed'); });
    registerIntegrationRoutes(app, () => snapshotWith([]), {
      detect, enablement,
      automaticConnection: (id) => id === 'opencode' ? opencodeConnection : null,
    });
    try {
      const before = await app.inject({ method: 'GET', url: '/api/v1/integrations' });
      expect(before.json()).toMatchObject({
        integrations: expect.arrayContaining([expect.objectContaining({ id: 'opencode', name: 'OpenCode' })]),
        connections: [opencodeConnection],
        discovery: 'degraded',
      });
      detect.mockClear();
      const disable = (integrationId: string) => app.inject({
        method: 'POST', url: '/api/v1/integrations/connect',
        payload: { integrationId, enabled: false, approved: true },
      });
      expect((await disable('opencode')).statusCode).toBe(200);
      expect((await disable('unknown')).statusCode).toBe(404);
      expect(detect).not.toHaveBeenCalled();
      expect(enablement.isDisabled('opencode')).toBe(true);
      const after = await app.inject({ method: 'GET', url: '/api/v1/integrations' });
      expect(after.json()).toMatchObject({ connections: [], health: { opencode: { status: 'disconnected' } } });
    } finally {
      await app.close();
    }
  });

  it('filters disabled demo tools from retained events and from a new WorkSession', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'aidash-demo-toggle-'));
    const app = await buildHost({ mode: 'demo', demoScenario: 'founder', dataDir });
    try {
      const snapshot = async () => (await app.inject('/api/v1/snapshot')).json<DashboardSnapshot>();
      const first = await snapshot();
      expect(first.recentEvents.some((event) => event.source.integrationId === 'demo-claude-code')).toBe(true);
      const response = await app.inject({
        method: 'POST', url: '/api/v1/integrations/connect',
        payload: { integrationId: 'claude', enabled: false, approved: true },
      });
      expect(response.statusCode).toBe(200);
      const hidden = await snapshot();
      const claudeAgentId = first.agents.find((agent) => agent.name === 'Claude Code orchestrator')?.id;
      expect(claudeAgentId).toBeDefined();
      expect(hidden.agents.some((agent) => agent.id === claudeAgentId)).toBe(false);
      expect(hidden.samples.some((sample) => sample.agentId === claudeAgentId)).toBe(false);
      expect(hidden.rollups.some((rollup) => rollup.scope.kind === 'agent' && rollup.scope.id === claudeAgentId)).toBe(false);
      expect((await snapshot()).recentEvents.every((event) => event.source.integrationId !== 'demo-claude-code')).toBe(true);
      const replay = (await app.inject('/api/v1/events')).json<{ events: DashboardSnapshot['recentEvents'] }>();
      expect(replay.events.some((event) => event.source.integrationId === 'demo-opencode')).toBe(true);
      expect(replay.events.every((event) => event.source.integrationId !== 'demo-claude-code')).toBe(true);

      const ended = await app.inject({
        method: 'POST', url: '/api/v1/work-sessions/end',
        payload: { workSessionId: first.workSession?.id, confirm: 'DELETE' },
      });
      expect(ended.statusCode).toBe(200);
      const restarted = await app.inject({ method: 'POST', url: '/api/v1/work-sessions/start', payload: {} });
      expect(restarted.statusCode).toBe(201);
      const second = await snapshot();
      expect(second.workSession?.id).not.toBe(first.workSession?.id);
      expect(second.recentEvents.some((event) => event.source.integrationId === 'demo-opencode')).toBe(true);
      expect(second.recentEvents.every((event) => event.source.integrationId !== 'demo-claude-code')).toBe(true);
      expect(second.agents.some((agent) => agent.name === 'Claude Code orchestrator')).toBe(false);
    } finally {
      await app.close();
      for (const file of ['devices.json', 'settings.json']) rmSync(join(dataDir, file), { force: true });
      rmdirSync(dataDir);
    }
  });

  it('does not report automatic connections before the user enables a tool', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'aidash-fresh-install-'));
    const app = await buildHost({ mode: 'demo', demoScenario: 'solo', dataDir });
    try {
      const listed = (await app.inject('/api/v1/integrations')).json<{
        connections: Connection[];
        detected: { integrationId: string }[];
      }>();
      // Auto-supervised adapters must not count as user-enabled integrations, or
      // the first-run setup wizard never opens on a fresh install.
      expect(listed.connections).toEqual([]);
      expect(listed.detected.length).toBeGreaterThan(0);
    } finally {
      await app.close();
      for (const file of ['devices.json', 'settings.json']) rmSync(join(dataDir, file), { force: true });
      rmdirSync(dataDir);
    }
  });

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
  it('starts a first-time opt-in adapter at enable time during an active WorkSession', async () => {
    const startedAt = '2026-11-28T09:00:00.000Z';
    const enabledAt = '2026-11-28T10:00:00.000Z';
    const dataDir = mkdtempSync(join(tmpdir(), 'aidash-first-enable-'));
    const adapter = new FakeAdapter('gemini');
    const register = AdapterRegistry.prototype.register;
    const registration = vi.spyOn(AdapterRegistry.prototype, 'register').mockImplementation(function (this: AdapterRegistry, id) {
      if (id === adapter.id) register.call(this, id, () => adapter);
    });
    const discovery = vi.spyOn(DiscoveryService.prototype, 'detectDetailed').mockResolvedValue([
      { integrationId: 'gemini', found: true, lastSeen: null, kind: 'directory' },
    ]);
    let app: Awaited<ReturnType<typeof buildHost>> | undefined;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(startedAt));
      app = await buildHost({ mode: 'live', dataDir });
      const current = (await app.inject('/api/v1/work-sessions/current')).json<{ workSession: WorkSession }>();
      expect(current.workSession).toMatchObject({ status: 'active', startedAt });
      expect(adapter.connection).toBeNull();

      vi.setSystemTime(new Date(enabledAt));
      const response = await app.inject({
        method: 'POST', url: '/api/v1/integrations/connect',
        payload: { integrationId: 'gemini', approved: true, enabled: true },
      });
      expect(response.statusCode).toBe(200);
      await waitFor(() => adapter.connection !== null);
      expect(adapter.connection).toMatchObject({
        workSessionId: current.workSession.id,
        boundary: { startedAt: enabledAt, sourceCursor: null },
      });
    } finally {
      vi.useRealTimers();
      registration.mockRestore();
      discovery.mockRestore();
      await app?.close();
      for (const file of ['devices.json', 'settings.json']) rmSync(join(dataDir, file), { force: true });
      rmdirSync(dataDir);
    }
  });

  it('keeps the enable-time OpenCode boundary across a failed connection and retry', async () => {
    const enablement = new IntegrationEnablement();
    const registry = new AdapterRegistry(() => undefined);
    const boundaries: string[] = [];
    registry.register('opencode', () => {
      const adapter = new FakeAdapter('opencode');
      vi.spyOn(adapter, 'connect').mockImplementation(async (options) => {
        boundaries.push(options.boundary.startedAt);
        if (boundaries.length === 1) throw new Error('Open failed');
      });
      return adapter;
    });
    const supervisor = new IntegrationSupervisor(registry, enablement, () => undefined);
    const source = new AbortController();
    enablement.record('opencode', false, null);
    supervisor.startSession({ id: 'ws-1', startedAt: '2026-11-28T09:00:00.000Z', captureContent: false }, source.signal);
    const enabledAt = '2026-11-28T10:00:00.000Z';
    try {
      enablement.record('opencode', true, null);
      supervisor.start('opencode', enabledAt);
      await vi.waitFor(() => expect(boundaries).toEqual([enabledAt, enabledAt]), { timeout: 3000 });
    } finally {
      source.abort();
      supervisor.stopAll();
    }
  });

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

  it('does not start opt-in adapters on a fresh WorkSession but starts the default ones', async () => {
    const enablement = new IntegrationEnablement();
    const registry = new AdapterRegistry(() => undefined);
    const created: string[] = [];
    const adapterIds = ['claude-code', 'codex', 'opencode', 'gemini', 'qwen', 'copilot', 'lmstudio', 'cline', 'roo', 'kilo'];
    for (const adapterId of adapterIds) {
      registry.register(adapterId, () => {
        created.push(adapterId);
        return new FakeAdapter(adapterId);
      });
    }
    const supervisor = new IntegrationSupervisor(registry, enablement, () => undefined);
    const source = new AbortController();
    try {
      supervisor.startSession({ id: 'ws-1', startedAt: '2026-11-28T09:00:00.000Z', captureContent: false }, source.signal);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(created.sort()).toEqual(['claude-code', 'codex', 'opencode']);
    } finally {
      source.abort();
      supervisor.stopAll();
    }
  });

  it('starts a copilot adapter only after it is enabled and stops it when disabled', async () => {
    const enablement = new IntegrationEnablement();
    const registry = new AdapterRegistry(() => undefined);
    const adapters = new Map<string, FakeAdapter>();
    for (const adapterId of ['claude-code', 'codex', 'opencode', 'copilot']) {
      registry.register(adapterId, () => {
        const adapter = new FakeAdapter(adapterId);
        adapters.set(adapterId, adapter);
        return adapter;
      });
    }
    const supervisor = new IntegrationSupervisor(registry, enablement, () => undefined);
    const unsubscribe = enablement.onChange((integrationId, enabled) => {
      if (integrationId !== 'copilot') return;
      if (enabled) supervisor.start('copilot');
      else supervisor.stop('copilot');
    });
    const source = new AbortController();
    try {
      supervisor.startSession({ id: 'ws-1', startedAt: '2026-11-28T09:00:00.000Z', captureContent: false }, source.signal);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(adapters.has('copilot')).toBe(false);
      expect(supervisor.currentAdapter('copilot')).toBeNull();

      enablement.record('copilot', true, null);
      await waitFor(() => supervisor.currentAdapter('copilot') !== null);
      expect(adapters.get('copilot')?.subscribes).toBe(1);

      const adapter = adapters.get('copilot');
      enablement.record('copilot', false, null);
      await waitFor(() => (adapter?.disconnects ?? 0) >= 1);
      expect(supervisor.currentAdapter('copilot')).toBeNull();
    } finally {
      unsubscribe();
      source.abort();
      supervisor.stopAll();
    }
  });
});
