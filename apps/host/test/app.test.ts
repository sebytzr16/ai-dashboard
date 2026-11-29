import { once } from 'node:events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { ServerMessage } from '@aidash/contracts';
import { buildApp } from '../src/app.js';

const allowedOrigin = 'http://127.0.0.1:5173';
let app: Awaited<ReturnType<typeof buildApp>>;
let base: string;
const sockets = new Set<WebSocket>();

beforeAll(async () => {
  app = await buildApp({ allowedOrigins: [allowedOrigin] });
  base = await app.listen({ host: '127.0.0.1', port: 0 });
});

afterAll(async () => {
  for (const socket of sockets) socket.terminate();
  await app?.close();
});

describe('loopback demo', () => {
  it('serves health and the seeded snapshot', async () => {
    const health = await fetch(`${base}/api/v1/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: 'ok', schemaVersion: 1 });
    const snapshot = await fetch(`${base}/api/v1/snapshot`);
    expect(snapshot.headers.get('cache-control')).toBe('no-store');
    expect(await snapshot.json()).toMatchObject({
      mode: 'demo', throughHostSequence: 1,
      agents: [{ name: 'Demo agent' }], recentEvents: [{ type: 'agent.started' }],
    });
  });

  it('serves hello and the same snapshot by WebSocket', async () => {
    const socket = new WebSocket(`${base.replace('http:', 'ws:')}/api/v1/stream`, { origin: allowedOrigin });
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
    socket.send(JSON.stringify({ type: 'hello', workSessionId: null, lastHostSequence: null }));
    expect(await messages).toMatchObject([
      { type: 'hello', schemaVersion: 1, throughHostSequence: 1 },
      { type: 'snapshot', snapshot: { mode: 'demo', recentEvents: [{ hostSequence: 1 }] } },
    ]);
    socket.close();
  });

  it('rejects a foreign Origin', async () => {
    const response = await fetch(`${base}/api/v1/snapshot`, { headers: { origin: 'https://foreign.example' } });
    expect(response.status).toBe(403);
  });
});
