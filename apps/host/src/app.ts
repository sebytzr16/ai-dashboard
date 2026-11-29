import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import type { AdapterHealthPayload, DashboardSettings, StartWorkSessionRequest } from '@aidash/contracts';
import { AuthService } from './auth/AuthService.js';
import { DEFAULT_BIND_ADDRESS, DEFAULT_PORT } from './app/config.js';
import type { AppConfig } from './app/config.js';
import { EventBus } from './events/EventBus.js';
import { EventStore } from './events/EventStore.js';
import { Projection } from './state/Projection.js';
import { WorkSessionManager } from './privacy/WorkSessionManager.js';
import { ContentStore } from './privacy/ContentStore.js';
import { MetricAggregator } from './metrics/MetricAggregator.js';
import { AlertEngine } from './alerts/AlertEngine.js';
import { AggregateHistory } from './db/AggregateHistory.js';
import { DiagnosticsService } from './diagnostics/DiagnosticsService.js';
import { RealtimeHub } from './realtime/RealtimeHub.js';
import { MockSource } from './mock/MockSource.js';
import { registerHealthRoutes } from './app/routes/health.js';
import { registerSnapshotRoutes } from './app/routes/snapshot.js';
import { registerTelemetryRoutes } from './app/routes/telemetry.js';
import { registerWorkSessionRoutes } from './app/routes/work-sessions.js';
import { registerIntegrationRoutes } from './app/routes/integrations.js';
import { registerConversationRoutes } from './app/routes/conversations.js';
import { registerSettingsRoutes } from './app/routes/settings.js';
import { registerPairingRoutes } from './app/routes/pairing.js';
import { registerStreamRoutes } from './app/routes/stream.js';

const DEMO_SETTINGS: DashboardSettings = {
  privacyMode: false, captureContent: false, retainAnonymousAggregates: false, resourceSampling: false,
  lanEnabled: false, panels: [
    { id: 'panel:1', slot: 1, target: null }, { id: 'panel:2', slot: 2, target: null },
    { id: 'panel:3', slot: 3, target: null }, { id: 'panel:4', slot: 4, target: null },
  ],
  alertSound: false, suppressedAlertRules: [],
};

const ALERT_SWEEP_MS = 15_000;

export async function buildApp(config: AppConfig = {}) {
  if ((config.bindAddress ?? DEFAULT_BIND_ADDRESS) !== DEFAULT_BIND_ADDRESS) {
    throw new Error('LAN binding requires device pairing support');
  }
  const mode = config.mode ?? 'demo';
  const app = fastify({ logger: false, bodyLimit: 16_384 });
  const port = config.port ?? DEFAULT_PORT;
  const auth = new AuthService(config.allowedOrigins ?? [
    `http://127.0.0.1:${port}`, `http://localhost:${port}`,
    'http://127.0.0.1:5173', 'http://localhost:5173',
  ]);
  const store = new EventStore();
  const projection = new Projection(config.stalenessMs);
  projection.setMode(mode);
  const sessions = new WorkSessionManager();
  const metrics = new MetricAggregator();
  const alerts = new AlertEngine(config.stallMs);
  const diagnostics = new DiagnosticsService();
  const aggregateHistory = new AggregateHistory({ enabled: config.aggregateHistory === true, ...(config.dbPath ? { path: config.dbPath } : {}) });
  const content = new ContentStore(1_048_576, 256, 16_384,
    (id) => sessions.accepts(id) && (sessions.current()?.captureContent ?? false));
  const mock = new MockSource(config.demoScenario);
  let hub: RealtimeHub | null = null;
  const settings: DashboardSettings = { ...DEMO_SETTINGS, captureContent: false };

  const bus = new EventBus((id) => sessions.accepts(id), (event) => {
    store.append(event);
    projection.apply(event);
    metrics.apply(event);
    if (event.type === 'adapter.health') {
      diagnostics.reportAdapter(event.source.connectionId, event.payload as AdapterHealthPayload);
    }
    for (const alert of alerts.evaluate(event, settings)) {
      projection.applyAlert(alert);
      hub?.publishAlert(alert, event.hostSequence);
    }
  });

  const snapshot = () => projection.snapshot(sessions.current(), store.recent(64), metrics.read().samples);
  hub = new RealtimeHub(
    store,
    snapshot,
    () => sessions.isClosing(),
    undefined,
    undefined,
    () => metrics.read().samples,
  );

  let stopDemo: (() => void) | undefined;
  let sourceAbort: AbortController | undefined;
  let sweepTimer: NodeJS.Timeout | undefined;

  async function startDemo(options: StartWorkSessionRequest = {}): Promise<void> {
    const session = sessions.start(options);
    store.reset(session.id);
    projection.reset(session.id);
    metrics.purge(session.id);
    alerts.purge(session.id);
    sourceAbort = new AbortController();
    await mock.connect({
      workSessionId: session.id, connectionId: 'mock:demo', captureContent: session.captureContent,
      boundary: { startedAt: session.startedAt, sourceCursor: null }, signal: sourceAbort.signal,
    });
    stopDemo = await mock.subscribe((event) => bus.enqueue(event));
    bus.flush();
  }

  function publishBoundary(closed?: { id: string; at: string }): void {
    hub?.reset(closed ? 'session_closed' : 'session_started', closed);
  }

  function sweepAlerts(): void {
    for (const alert of alerts.sweep(projection.agentList(), settings)) {
      projection.applyAlert(alert);
      hub?.publishAlert(alert, store.highWaterMark());
    }
  }

  sessions.registerPurgeHook('pause', async () => {
    sourceAbort?.abort();
    stopDemo?.();
    await mock.disconnect();
  });
  sessions.registerPurgeHook('purge', async (session) => {
    // Aggregate the session before clearing the projection so opt-in totals survive.
    if (aggregateHistory.enabled) {
      if (session.retainAnonymousAggregates) {
        const aggregate = projection.snapshot({ ...session, status: 'active' }, []).rollups;
        await aggregateHistory.retain(session.id, aggregate);
      } else {
        await aggregateHistory.purge(session.id);
      }
    }
    content.purge(session.id);
    bus.purge();
    store.clear(session.id);
    store.reset(null);
    projection.reset(null);
    metrics.purge(session.id);
    alerts.purge(session.id);
  });
  sessions.registerVerification((session) =>
    content.count(session.id) === 0 && store.count() === 0 && projection.isEmpty() &&
    metrics.count() === 0 && alerts.count() === 0);

  app.addHook('onRequest', async (request, reply) => {
    // W2 plugs in here: requireAuth preHandler for HTTP and authorizeUpgrade for the WS route.
    const authorization = auth.authorize(request);
    if (!authorization) return reply.code(403).send({ code: 'forbidden', message: 'Request not authorized' });
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });
  app.addHook('preClose', async () => {
    if (sweepTimer) clearInterval(sweepTimer);
    hub?.close();
  });
  app.addHook('onClose', async () => {
    sourceAbort?.abort();
    stopDemo?.();
    await mock.disconnect();
    await aggregateHistory.close();
  });

  try {
    await app.register(websocket, { options: { maxPayload: 4096 } });
    registerHealthRoutes(app, diagnostics, {
      mode, aggregateHistory: aggregateHistory.enabled,
    });
    registerSnapshotRoutes(app, snapshot);
    registerTelemetryRoutes(app, store, snapshot);
    registerWorkSessionRoutes(app, sessions, startDemo, publishBoundary, {
      aggregateHistoryEnabled: aggregateHistory.enabled,
    });
    registerIntegrationRoutes(app, snapshot);
    registerConversationRoutes(app, content, sessions);
    registerSettingsRoutes(app, snapshot);
    registerPairingRoutes(app);
    registerStreamRoutes(app, hub!);
    // W8 plugs in here: the adapter registry registers connections and forwards AdapterEvents to bus.enqueue.

    if (config.staticRoot && existsSync(join(config.staticRoot, 'index.html'))) {
      await app.register(fastifyStatic, { root: config.staticRoot });
      app.setNotFoundHandler((request, reply) => {
        if (request.method === 'GET' &&
            (/^\/(overview|performance|workflow|timeline|settings)\/?$/.test(request.url) ||
             /^\/agents\/[^/?]+\/?(?:\?.*)?$/.test(request.url))) return reply.sendFile('index.html');
        return reply.code(404).send({ code: 'not_found', message: 'Route not found' });
      });
    }
    if (mode === 'demo') await startDemo();
    sweepTimer = setInterval(sweepAlerts, ALERT_SWEEP_MS).unref();
    await app.ready();
    return app;
  } catch (error) {
    if (sweepTimer) clearInterval(sweepTimer);
    hub?.close();
    await app.close();
    throw error;
  }
}
