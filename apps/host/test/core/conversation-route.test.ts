import { describe, expect, it } from 'vitest';
import fastify from 'fastify';
import type { AgentInstance, ConversationMessage, DashboardSnapshot } from '@aidash/contracts';
import { ContentStore } from '../../src/privacy/ContentStore.js';
import { WorkSessionManager } from '../../src/privacy/WorkSessionManager.js';
import { registerConversationRoutes } from '../../src/app/routes/conversation.js';

const AGENT_ID = 'agent-1';
const RUNTIME_ID = 'runtime-1';

function message(id: string, text: string, observedAt: string, kind: 'prompt' | 'response' = 'response'): ConversationMessage {
  return { id, kind, observedAt, text, state: 'complete' };
}

function snapshotFor(workSessionId: string, runtimeSessionIds: readonly string[] = [RUNTIME_ID]): DashboardSnapshot {
  const agent = {
    id: AGENT_ID,
    workSessionId,
    connectionId: 'conn:1',
    name: 'Worker',
    runtimeSessionIds,
    parentAgentId: null,
    status: 'active',
    statusProvenance: { quality: 'exact', method: 'reported' },
    lastObservedAt: null,
  } satisfies AgentInstance;
  return { agents: [agent] } as unknown as DashboardSnapshot;
}

function harness(options: { captureContent: boolean; maxMessages?: number }) {
  const sessions = new WorkSessionManager();
  const content = new ContentStore(
    1_000_000,
    options.maxMessages ?? 200,
    4096,
    (id) => sessions.accepts(id) && (sessions.current()?.captureContent ?? false),
  );
  const session = sessions.start({ captureContent: options.captureContent });
  const app = fastify({ logger: false });
  registerConversationRoutes(app, {
    content,
    sessions,
    snapshot: () => snapshotFor(sessions.current()?.id ?? session.id),
  });
  return { app, sessions, content, session };
}

describe('GET /api/v1/agents/:id/conversation', () => {
  it('reports capture disabled with no entries and no-store', async () => {
    const { app, content, session } = harness({ captureContent: false });
    content.append(session.id, RUNTIME_ID, message('m1', 'secret', '2026-11-28T10:00:00.000Z'));

    const response = await app.inject({ method: 'GET', url: `/api/v1/agents/${AGENT_ID}/conversation` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ agentId: AGENT_ID, captureEnabled: false, entries: [] });
    await app.close();
  });

  it('returns 404 for an unknown agent and still sets no-store', async () => {
    const { app } = harness({ captureContent: true });
    const response = await app.inject({ method: 'GET', url: '/api/v1/agents/missing/conversation' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ code: 'not_found' });
    await app.close();
  });

  it('caps the requested limit at 50 and returns the most recent entries', async () => {
    const { app, content, session } = harness({ captureContent: true });
    for (let index = 1; index <= 60; index += 1) {
      const minute = String(index).padStart(2, '0');
      content.append(
        session.id,
        RUNTIME_ID,
        message(`m${index}`, `text ${index}`, `2026-11-28T10:${minute}:00.000Z`, index % 2 === 0 ? 'response' : 'prompt'),
      );
    }

    const capped = await app.inject({ method: 'GET', url: `/api/v1/agents/${AGENT_ID}/conversation?limit=100` });
    expect(capped.statusCode).toBe(200);
    const body = capped.json() as { captureEnabled: boolean; entries: { id: string; role: string }[] };
    expect(body.captureEnabled).toBe(true);
    expect(body.entries).toHaveLength(50);
    expect(body.entries[0]?.id).toBe('m11');
    expect(body.entries[49]?.id).toBe('m60');
    expect(body.entries[49]?.role).toBe('response');

    const small = await app.inject({ method: 'GET', url: `/api/v1/agents/${AGENT_ID}/conversation?limit=3` });
    const smallBody = small.json() as { entries: { id: string }[] };
    expect(smallBody.entries.map((entry) => entry.id)).toEqual(['m58', 'm59', 'm60']);
    await app.close();
  });

  it('never returns content captured before the current WorkSession', async () => {
    const { app, sessions, content } = harness({ captureContent: true });
    const first = sessions.current();
    expect(first).not.toBeNull();
    if (!first) return;
    content.append(first.id, RUNTIME_ID, message('old', 'previous session content', '2026-11-28T09:00:00.000Z'));

    await sessions.end({ workSessionId: first.id, confirm: 'DELETE' });
    // The store is deliberately left uncleared: scoping, not deletion, must hide old content.
    const second = sessions.start({ captureContent: true });
    content.append(second.id, RUNTIME_ID, message('new', 'current session content', '2026-11-28T11:00:00.000Z'));

    const response = await app.inject({ method: 'GET', url: `/api/v1/agents/${AGENT_ID}/conversation?limit=10` });
    const body = response.json() as { entries: { id: string; text: string }[] };
    expect(body.entries.map((entry) => entry.id)).toEqual(['new']);
    expect(body.entries[0]?.text).toBe('current session content');
    await app.close();
  });
});
