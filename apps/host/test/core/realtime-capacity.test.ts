import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import type { DashboardSnapshot, ServerMessage } from '@aidash/contracts';
import type { WebSocket } from 'ws';
import { EventStore } from '../../src/events/EventStore.js';
import { IntegrationEnablement } from '../../src/observers/IntegrationEnablement.js';
import { RealtimeHub } from '../../src/realtime/RealtimeHub.js';
import { Projection } from '../../src/state/Projection.js';
import { normalizedEvent, statusProvenance } from './helpers.js';

class TestSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  readonly close = vi.fn();
  readonly terminate = vi.fn();
  readonly send = vi.fn<(data: string) => void>();
}

let hub: RealtimeHub;
afterEach(() => {
  hub?.close();
  vi.useRealTimers();
});

function createHub(): RealtimeHub {
  return new RealtimeHub(new EventStore(), vi.fn(), () => false);
}

function attachDevice(deviceId: string): TestSocket {
  const socket = new TestSocket();
  hub.attach(socket as unknown as WebSocket, { role: 'device', transport: 'lan-http', deviceId });
  return socket;
}

it('caps each device at two streams and releases the quota when one closes', () => {
  hub = createHub();
  const first = attachDevice('tablet');
  expect(first.close).not.toHaveBeenCalled();
  expect(attachDevice('tablet').close).not.toHaveBeenCalled();
  expect(attachDevice('tablet').close).toHaveBeenCalledWith(1013, 'Too many clients');
  expect(attachDevice('phone').close).not.toHaveBeenCalled();
  first.emit('close');
  expect(attachDevice('tablet').close).not.toHaveBeenCalled();
});

it('reserves capacity for the local dashboard when paired devices fill their share', () => {
  hub = createHub();
  for (let device = 0; device < 15; device += 1) {
    expect(attachDevice(`device-${device}`).close).not.toHaveBeenCalled();
  }
  expect(attachDevice('extra-device').close).toHaveBeenCalledWith(1013, 'Too many clients');
  const local = new TestSocket();
  hub.attach(local as unknown as WebSocket, { role: 'local', transport: 'loopback' });
  expect(local.close).not.toHaveBeenCalled();
});

it('filters retained replay and discards disabled events from backpressured batches and snapshots', async () => {
  vi.useFakeTimers();
  const enablement = new IntegrationEnablement();
  await enablement.record('codex', true, null);
  await enablement.record('opencode', true, null);
  const keep = enablement.acceptsEvent.bind(enablement);
  const session = {
    id: 'ws-1', status: 'active' as const, startedAt: new Date().toISOString(),
    captureContent: false, retainAnonymousAggregates: false,
  };
  const store = new EventStore(16, keep);
  const projection = new Projection();
  store.reset(session.id);
  projection.reset(session.id);
  for (const [index, integrationId] of ['codex', 'opencode'].entries()) {
    const event = normalizedEvent('agent.started', {
      name: integrationId, status: 'active', statusProvenance: statusProvenance(),
    }, { integrationId, workSessionId: session.id, agentId: integrationId, hostSequence: index + 1 });
    store.append(event);
    projection.apply(event);
  }
  hub = new RealtimeHub(store, () => projection.snapshot(session, store.recent()), () => false);
  const hello = JSON.stringify({ type: 'hello', workSessionId: session.id, lastHostSequence: 0 });
  function expectOnlyCodex(socket: TestSocket): void {
    const messages = socket.send.mock.calls.map(([data]) => JSON.parse(data) as ServerMessage);
    const batch = messages.find((message) => message.type === 'event.batch');
    expect(batch?.events.map((event) => event.source.integrationId)).toEqual(['codex']);
    expect(batch?.throughHostSequence).toBe(2);
    const snapshot = messages.find((message) => message.type === 'snapshot');
    expect(snapshot?.snapshot.recentEvents.map((event) => event.source.integrationId)).toEqual(['codex']);
  }

  const queued = attachDevice('tablet');
  queued.bufferedAmount = 2 * 1024 * 1024;
  queued.emit('message', hello, false);
  expect(queued.send).not.toHaveBeenCalled();
  await enablement.record('opencode', false, null);
  hub.filterQueuedEvents(keep);
  const reconnecting = attachDevice('tablet');
  reconnecting.emit('message', hello, false);
  expectOnlyCodex(reconnecting);

  await enablement.record('opencode', true, null);
  queued.bufferedAmount = 0;
  vi.advanceTimersByTime(300);
  expectOnlyCodex(queued);
});

it('replays events past the peer cursor before a resnapshot moves it forward', () => {
  const session = {
    id: 'ws-1', status: 'active' as const, startedAt: '2026-11-28T09:00:00.000Z',
    captureContent: false, retainAnonymousAggregates: false,
  };
  const store = new EventStore();
  store.reset(session.id);
  const first = normalizedEvent('agent.started', {
    name: 'first', status: 'active', statusProvenance: statusProvenance(),
  }, { workSessionId: session.id, agentId: 'a1', hostSequence: 1 });
  store.append(first);
  hub = new RealtimeHub(store, (): DashboardSnapshot => ({
    schemaVersion: 1,
    mode: 'live',
    asOf: new Date().toISOString(),
    throughHostSequence: store.highWaterMark(),
    workSession: session,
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
    recentEvents: store.recent(),
  }), () => false);

  const socket = attachDevice('tablet');
  socket.emit('message', JSON.stringify({ type: 'hello', workSessionId: null, lastHostSequence: null }), false);
  expect(socket.send.mock.calls.map(([data]) => (JSON.parse(data) as ServerMessage).type)).toEqual(['hello', 'snapshot']);
  socket.send.mockClear();

  // The event lands after the peer's last replay, before the next resnapshot.
  const second = normalizedEvent('agent.status', {
    status: 'idle', statusProvenance: statusProvenance(),
  }, { workSessionId: session.id, agentId: 'a1', hostSequence: 2 });
  store.append(second);
  hub.resnapshotAll();

  const messages = socket.send.mock.calls.map(([data]) => JSON.parse(data) as ServerMessage);
  expect(messages.map((message) => message.type)).toEqual(['event.batch', 'snapshot']);
  const batch = messages[0];
  expect(batch?.type === 'event.batch' ? batch.events.map((event) => event.hostSequence) : []).toEqual([2]);
});

it('drops queued events across a session reset and sends the final close control message under backpressure', () => {
  vi.useFakeTimers();
  const store = new EventStore();
  const projection = new Projection();
  const createSession = (id: string) => ({
    id, status: 'active' as const, startedAt: new Date().toISOString(),
    captureContent: false, retainAnonymousAggregates: false,
  });
  let session = createSession('old-session');
  store.reset(session.id);
  projection.reset(session.id);
  hub = new RealtimeHub(store, () => projection.snapshot(session, store.recent()), () => false);
  const socket = attachDevice('tablet');
  socket.emit('message', JSON.stringify({ type: 'hello', workSessionId: null, lastHostSequence: null }), false);

  const messages = () => socket.send.mock.calls.map(([data]) => JSON.parse(data) as ServerMessage);
  function queueCapturedEvent(hostSequence: number): void {
    socket.send.mockClear();
    socket.bufferedAmount = 2 * 1024 * 1024;
    const event = normalizedEvent('agent.started', {
      name: 'Captured title', status: 'active', statusProvenance: statusProvenance(),
    }, { workSessionId: session.id, agentId: 'a1', hostSequence });
    store.append(event);
    projection.apply(event);
    vi.advanceTimersByTime(300);
    expect(messages()).toEqual([]);
  }

  queueCapturedEvent(1);
  session = createSession('new-session');
  store.reset(session.id);
  projection.reset(session.id);
  hub.reset('session_started');
  socket.bufferedAmount = 0;
  vi.advanceTimersByTime(300);
  expect(messages()).toMatchObject([
    { type: 'reset', reason: 'session_started', workSessionId: session.id },
    { type: 'snapshot', snapshot: { workSession: { id: session.id }, recentEvents: [] } },
  ]);

  queueCapturedEvent(2);
  const at = new Date().toISOString();
  hub.reset('session_closed', { id: session.id, at });
  expect(messages()).toEqual([{ type: 'session.closed', workSessionId: session.id, closedAt: at }]);
  expect(socket.close).toHaveBeenCalledWith(1000, 'WorkSession ended');
});
