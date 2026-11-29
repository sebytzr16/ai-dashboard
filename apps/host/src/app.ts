import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { AuthService } from './auth/AuthService.js';
import { DEFAULT_BIND_ADDRESS, DEFAULT_PORT } from './app/config.js';
import type { AppConfig } from './app/config.js';
import { EventBus } from './events/EventBus.js';
import { EventStore } from './events/EventStore.js';
import { Projection } from './state/Projection.js';
import { WorkSessionManager } from './privacy/WorkSessionManager.js';
import { ContentStore } from './privacy/ContentStore.js';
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

export async function buildApp(config: AppConfig = {}) {
  if ((config.bindAddress ?? DEFAULT_BIND_ADDRESS) !== DEFAULT_BIND_ADDRESS) {
    throw new Error('LAN binding requires device pairing support');
  }
  const app = fastify({ logger: false, bodyLimit: 16_384 });
  const port = config.port ?? DEFAULT_PORT;
  const auth = new AuthService(config.allowedOrigins ?? [
    `http://127.0.0.1:${port}`, `http://localhost:${port}`,
    'http://127.0.0.1:5173', 'http://localhost:5173',
  ]);
  const store = new EventStore();
  const projection = new Projection();
  const sessions = new WorkSessionManager();
  const content = new ContentStore();
  const mock = new MockSource(config.demoScenario);
  const bus = new EventBus((id) => sessions.accepts(id), (event) => {
    store.append(event);
    projection.apply(event);
  });
  const snapshot = () => projection.snapshot(sessions.current(), store.recent(64));
  const hub = new RealtimeHub(store, snapshot, () => sessions.current()?.status === 'closing');
  let stopDemo: (() => void) | undefined;
  let sourceAbort: AbortController | undefined;

  async function startDemo(): Promise<void> {
    const session = sessions.start();
    store.reset(session.id);
    projection.reset(session.id);
    sourceAbort = new AbortController();
    await mock.connect({
      workSessionId: session.id, connectionId: 'mock:demo', captureContent: false,
      boundary: { startedAt: session.startedAt, sourceCursor: null }, signal: sourceAbort.signal,
    });
    stopDemo = await mock.subscribe((event) => bus.enqueue(event));
    bus.flush();
  }

  sessions.registerPurgeHook('pause', async () => {
    sourceAbort?.abort();
    stopDemo?.();
    await mock.disconnect();
  });
  sessions.registerPurgeHook('purge', (session) => {
    content.purge(session.id);
    bus.purge();
    store.reset(null);
    projection.reset(null);
  });

  app.addHook('onRequest', async (request, reply) => {
    const authorization = auth.authorize(request);
    if (!authorization) return reply.code(403).send({ code: 'forbidden', message: 'Request not authorized' });
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });
  app.addHook('preClose', async () => hub.close());
  app.addHook('onClose', async () => {
    sourceAbort?.abort();
    stopDemo?.();
    await mock.disconnect();
  });

  try {
    await app.register(websocket, { options: { maxPayload: 4096 } });
    registerHealthRoutes(app);
    registerSnapshotRoutes(app, snapshot);
    registerTelemetryRoutes(app, store, snapshot);
    registerWorkSessionRoutes(app, sessions, startDemo, (closed) => {
      hub.reset(closed ? 'session_closed' : 'session_started', closed);
    });
    registerIntegrationRoutes(app, snapshot);
    registerConversationRoutes(app);
    registerSettingsRoutes(app, snapshot);
    registerPairingRoutes(app);
    registerStreamRoutes(app, hub);

    if (config.staticRoot && existsSync(join(config.staticRoot, 'index.html'))) {
      await app.register(fastifyStatic, { root: config.staticRoot });
      app.setNotFoundHandler((request, reply) => {
        if (request.method === 'GET' &&
            (/^\/(overview|performance|workflow|timeline|settings)\/?$/.test(request.url) ||
             /^\/agents\/[^/?]+\/?(?:\?.*)?$/.test(request.url))) return reply.sendFile('index.html');
        return reply.code(404).send({ code: 'not_found', message: 'Route not found' });
      });
    }
    await startDemo();
    await app.ready();
    return app;
  } catch (error) {
    hub.close();
    await app.close();
    throw error;
  }
}
