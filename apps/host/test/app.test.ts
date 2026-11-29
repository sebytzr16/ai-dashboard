import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { DashboardSnapshot, ServerMessage } from '@aidash/contracts';
import { buildApp } from '../src/app.js';

const allowedOrigin = 'http://127.0.0.1:5173';
let app: Awaited<ReturnType<typeof buildApp>>;
let base: string;
let dataDir: string;
const sockets = new Set<WebSocket>();

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'aidash-app-'));
  app = await buildApp({ allowedOrigins: [allowedOrigin], mode: 'demo', demoScenario: 'solo', dataDir });
  base = await app.listen({ host: '127.0.0.1', port: 0 });
});

afterAll(async () => {
  for (const socket of sockets) socket.terminate();
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('loopback demo', () => {
  it('serves health and the seeded snapshot', async () => {
    const health = await fetch(`${base}/api/v1/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: 'ok', schemaVersion: 1 });
    const snapshot = await fetch(`${base}/api/v1/snapshot`);
    expect(snapshot.headers.get('cache-control')).toBe('no-store');
    const body = await snapshot.json() as DashboardSnapshot;
    expect(body.mode).toBe('demo');
    expect(body.workSession?.id).toEqual(expect.any(String));
    expect(body.agents).toHaveLength(1);
    expect(body.agents[0]).toMatchObject({ name: 'Codex demo agent' });
    expect(body.recentEvents.some((event) => event.type === 'agent.started')).toBe(true);
  });

  it('serves hello and the same snapshot by WebSocket', async () => {
    const socket = new WebSocket(`${base.replace('http:', 'ws:')}/api/v1/stream`, ['aidash.v1'], { origin: allowedOrigin });
    sockets.add(socket);
    const messages = new Promise<ServerMessage[]>((resolve, reject) => {
      const received: ServerMessage[] = [];
      socket.once('error', reject);
      socket.on('message', (data) => {
        received.push(JSON.parse(data.toString()) as ServerMessage);
        if (received.length === 2) resolve(received);
      });
    });
    await once(socket, 'open');
    expect(socket.protocol).toBe('aidash.v1');
    socket.send(JSON.stringify({ type: 'hello', workSessionId: null, lastHostSequence: null }));
    const received = await messages;
    expect(received[0]).toMatchObject({ type: 'hello', schemaVersion: 1, throughHostSequence: expect.any(Number) });
    const snapshotMessage = received[1];
    if (snapshotMessage?.type !== 'snapshot') throw new Error('expected a snapshot message');
    expect(snapshotMessage.snapshot.mode).toBe('demo');
    expect(snapshotMessage.snapshot.recentEvents.some((event) => event.type === 'agent.started')).toBe(true);
    socket.close();
  });

  it('rejects a foreign Origin', async () => {
    const response = await fetch(`${base}/api/v1/snapshot`, { headers: { origin: 'https://foreign.example' } });
    expect(response.status).toBe(403);
  });
});
