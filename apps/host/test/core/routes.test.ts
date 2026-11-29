import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';

const origin = 'http://127.0.0.1:5173';
let app: Awaited<ReturnType<typeof buildApp>>;
let base: string;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'aidash-routes-'));
  app = await buildApp({ allowedOrigins: [origin], mode: 'demo', dataDir });
  base = await app.listen({ host: '127.0.0.1', port: 0 });
});

afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const write = (path: string, body: unknown) => fetch(`${base}${path}`, {
  method: 'POST',
  headers: { origin, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

describe('work-session and telemetry routes', () => {
  it('requires the explicit DELETE confirmation and verified cleanup', async () => {
    const current = await (await fetch(`${base}/api/v1/work-sessions/current`)).json() as { workSession: { id: string } };
    const id = current.workSession.id;

    const wrong = await write('/api/v1/work-sessions/end', { workSessionId: id, confirm: 'delete-and-reset' });
    expect(wrong.status).toBe(400);
    const foreign = await write('/api/v1/work-sessions/end', { workSessionId: 'other', confirm: 'DELETE' });
    expect(foreign.status).toBe(400);

    const ended = await write('/api/v1/work-sessions/end', { workSessionId: id, confirm: 'DELETE' });
    expect(ended.status).toBe(200);
    expect(await ended.json()).toMatchObject({ workSessionId: id, retainedAnonymousAggregates: false });

    const snapshot = await (await fetch(`${base}/api/v1/snapshot`)).json() as {
      workSession: unknown; agents: unknown[]; recentEvents: unknown[];
    };
    expect(snapshot.workSession).toBeNull();
    expect(snapshot.agents).toHaveLength(0);
    expect(snapshot.recentEvents).toHaveLength(0);

    expect((await write('/api/v1/work-sessions/end', { workSessionId: id, confirm: 'DELETE' })).status).toBe(404);

    const started = await write('/api/v1/work-sessions/start', {});
    expect(started.status).toBe(201);
    const next = await started.json() as { workSession: { id: string } };
    expect(next.workSession.id).not.toBe(id);
  });

  it('serves conversations with no-store and validates metric scopes', async () => {
    const conversation = await fetch(`${base}/api/v1/conversations/runtime-1`);
    expect(conversation.headers.get('cache-control')).toBe('no-store');
    expect(await conversation.json()).toMatchObject({ availability: 'capture_disabled', messages: [] });

    expect((await fetch(`${base}/api/v1/metrics?scope=not-a-scope`)).status).toBe(400);
    const metrics = await fetch(`${base}/api/v1/metrics?limit=10`);
    expect(metrics.status).toBe(200);
    expect(await metrics.json()).toMatchObject({ rollups: expect.any(Array), samples: expect.any(Array) });
  });
});
