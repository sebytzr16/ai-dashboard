import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdapterEvent, ConnectionOptions } from '@aidash/contracts';
import { createOpenCodeAdapter } from '../../src/adapters/opencode/index.js';
import type { OpenCodeAdapterOptions } from '../../src/adapters/opencode/index.js';

const adapters: Array<ReturnType<typeof createOpenCodeAdapter>> = [];
const writers: DatabaseSync[] = [];

function fixtureDirectory(): string {
  return mkdtempSync(join(tmpdir(), 'aidash-opencode-'));
}

function createV2Database(directory: string): { db: DatabaseSync; path: string } {
  const path = join(directory, 'opencode.db');
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, name TEXT);
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      parent_id TEXT,
      directory TEXT NOT NULL,
      title TEXT,
      version TEXT NOT NULL,
      agent TEXT,
      model TEXT,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      tokens_input INTEGER,
      tokens_output INTEGER,
      tokens_reasoning INTEGER,
      tokens_cache_read INTEGER,
      tokens_cache_write INTEGER,
      cost REAL
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `);
  writers.push(db);
  return { db, path };
}

function insertSession(
  db: DatabaseSync,
  values: { id: string; parentId?: string; title?: string; time: number; tokens?: number },
): void {
  db.prepare(`INSERT INTO session_v2
    (id, project_id, parent_id, directory, title, version, agent, model, time_created, time_updated,
     tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, cost)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      values.id, 'p1', values.parentId ?? null, 'C:/work/project', values.title ?? 'Session title',
      '2.3.2', null, JSON.stringify({ id: 'deepseek-v4.1-flash', providerID: 'opencode-go' }),
      values.time - 1000, values.time, values.tokens ?? 0, 0, 0, 0, 0, 0,
    );
}

function insertAssistantMessage(
  db: DatabaseSync,
  values: { id: string; sessionId: string; time: number; content?: unknown[]; tokens?: unknown },
): void {
  const data = {
    time: { created: values.time - 4000, completed: values.time },
    tokens: values.tokens ?? { input: 120, output: 45, reasoning: 7, cache: { read: 30, write: 11 } },
    cost: 0.0042,
    model: { id: 'deepseek-v4.1-flash', providerID: 'opencode-go' },
    finish: 'stop',
    content: values.content ?? [{ type: 'text', text: 'result' }],
  };
  db.prepare('INSERT INTO session_message (id, session_id, type, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)')
    .run(values.id, values.sessionId, 'assistant', values.time - 4000, values.time, JSON.stringify(data));
}

function options(dbPath: string, overrides: OpenCodeAdapterOptions = {}): OpenCodeAdapterOptions {
  return { dbPath, activePollMs: 25, maxPollMs: 50, overlapMs: 120_000, ...overrides };
}

function connection(signal: AbortSignal, startedAt: number, captureContent = false): ConnectionOptions {
  return {
    connectionId: 'conn1',
    workSessionId: 'ws1',
    boundary: { startedAt: new Date(startedAt).toISOString(), sourceCursor: null },
    captureContent,
    signal,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for adapter event');
    await delay(10);
  }
}

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.disconnect();
  for (const writer of writers.splice(0)) writer.close();
});

describe('OpenCode readonly adapter', () => {
  it('captures a late-committing row exactly once through the overlap window', async () => {
    const directory = fixtureDirectory();
    const { db, path } = createV2Database(directory);
    db.prepare('INSERT INTO project (id, worktree, name) VALUES (?, ?, ?)').run('p1', directory, 'project');
    const now = Date.now();
    insertSession(db, { id: 'sess-parent', time: now });

    const controller = new AbortController();
    const adapter = createOpenCodeAdapter(options(path));
    adapters.push(adapter);
    expect(await adapter.detect(controller.signal)).toMatchObject({ detected: true, sourceVersion: '2.3.2' });

    await adapter.connect(connection(controller.signal, now - 3_600_000));
    expect(adapter.getHealth()).toMatchObject({ status: 'healthy' });
    expect(adapter.getCapabilities()).toMatchObject({ sessions: true, tokenTotals: true, toolCalls: true });

    const sessions = await adapter.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.worktreeId).toMatch(/^wt:/);

    const events: AdapterEvent[] = [];
    await adapter.subscribe((event) => events.push(event));
    await waitFor(() => events.some((event) => event.type === 'agent.started'));

    // Commits after the session watermark but inside the two-minute safety overlap (T5).
    insertAssistantMessage(db, {
      id: 'msg-late',
      sessionId: 'sess-parent',
      time: now - 30_000,
      content: [
        { type: 'text', text: 'result' },
        { type: 'tool', id: 'part-1', name: 'bash', state: { status: 'completed' } },
      ],
    });

    await waitFor(() => events.filter((event) => event.type === 'metric.usage').length === 1);
    await delay(180);

    const usage = events.filter((event) => event.type === 'metric.usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]?.payload).toMatchObject({
      usageMode: 'delta', inputTokens: 120, outputTokens: 45, cacheReadTokens: 30,
      cacheWriteTokens: 11, reasoningTokens: 7, model: 'deepseek-v4.1-flash', provider: 'opencode-go',
    });
    expect(events.filter((event) => event.type === 'tool.completed')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'response.completed')).toHaveLength(1);
    expect(events.every((event) => event.containsSensitiveContent === false)).toBe(true);

    const usageEvent = usage[0];
    if (!usageEvent) throw new Error('missing usage');
    const getUsage = adapter.getUsage;
    if (!getUsage) throw new Error('adapter must expose getUsage');
    const usageResult = await getUsage.call(adapter, usageEvent.runtimeSessionId ?? '');
    expect(usageResult).toMatchObject({ usageMode: 'cumulative', inputTokens: 0 });
    controller.abort();
  });

  it('classifies failed tool outcomes from the error envelope without copying its text', async () => {
    const directory = fixtureDirectory();
    const { db, path } = createV2Database(directory);
    db.prepare('INSERT INTO project (id, worktree, name) VALUES (?, ?, ?)').run('p1', directory, 'project');
    const now = Date.now();
    insertSession(db, { id: 'sess-parent', time: now });
    insertAssistantMessage(db, {
      id: 'msg-tools',
      sessionId: 'sess-parent',
      time: now - 1_000,
      content: [
        { type: 'tool', id: 'part-error', name: 'bash', state: { status: 'error', error: { type: 'tool.execution', message: 'exit 1' } } },
        { type: 'tool', id: 'part-denied', name: 'bash', state: { status: 'error', error: { type: 'permission.rejected', message: 'denied by user' } } },
        { type: 'tool', id: 'part-aborted', name: 'bash', state: { status: 'error', error: { type: 'aborted', message: 'Tool execution interrupted: cancel requested' } } },
        { type: 'tool', id: 'part-cancelled', name: 'web_search', state: { status: 'error', error: { type: 'unknown', message: 'Web search cancelled' } } },
        { type: 'tool', id: 'part-failed', name: 'read', state: { status: 'failed', error: { type: 'tool.execution', message: 'boom' } } },
        { type: 'tool', id: 'part-done', name: 'read', state: { status: 'completed' } },
      ],
    });

    const controller = new AbortController();
    const adapter = createOpenCodeAdapter(options(path));
    adapters.push(adapter);
    await adapter.connect(connection(controller.signal, now - 300_000));
    const page = await adapter.backfill(null, 10);

    const failed = page.events.filter((event) => event.type === 'tool.failed');
    const outcomeOf = (partId: string): unknown => {
      const event = failed.find((candidate) => candidate.eventId.endsWith(`:${partId}`));
      if (!event || typeof event.payload !== 'object' || event.payload === null) return undefined;
      return 'outcome' in event.payload ? event.payload.outcome : undefined;
    };
    expect(outcomeOf('part-error')).toBe('error');
    expect(outcomeOf('part-denied')).toBe('denied');
    expect(outcomeOf('part-aborted')).toBe('interrupted');
    expect(outcomeOf('part-cancelled')).toBe('cancelled');
    expect(outcomeOf('part-failed')).toBe('error');
    expect(page.events.filter((event) => event.type === 'tool.completed')).toHaveLength(1);
    expect(page.events.filter((event) => event.type === 'tool.failed')).toHaveLength(5);

    const serialized = JSON.stringify(failed.map((event) => event.payload));
    expect(serialized).not.toContain('Web search cancelled');
    expect(serialized).not.toContain('Tool execution interrupted');
    expect(serialized).not.toContain('denied by user');
    expect(page.events.every((event) => event.containsSensitiveContent === false)).toBe(true);
    controller.abort();
  });

  it('does not claim exact usage when a response row reports no token counters', async () => {
    const directory = fixtureDirectory();
    const { db, path } = createV2Database(directory);
    db.prepare('INSERT INTO project (id, worktree, name) VALUES (?, ?, ?)').run('p1', directory, 'project');
    const now = Date.now();
    insertSession(db, { id: 'sess-parent', time: now });
    insertAssistantMessage(db, {
      id: 'msg-empty', sessionId: 'sess-parent', time: now - 1_000, tokens: {},
    });

    const controller = new AbortController();
    const adapter = createOpenCodeAdapter(options(path));
    adapters.push(adapter);
    await adapter.connect(connection(controller.signal, now - 3_600_000));
    const events: AdapterEvent[] = [];
    await adapter.subscribe((event) => events.push(event));

    await waitFor(() => events.some((event) => event.type === 'metric.usage'));
    const usage = events.find((event) => event.type === 'metric.usage');
    expect(usage?.quality).toBe('unavailable');
    expect(usage?.payload).toMatchObject({
      inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null,
    });
    controller.abort();
  });

  it('maps parent and child sessions and hides titles unless capture is enabled', async () => {
    const directory = fixtureDirectory();
    const { db, path } = createV2Database(directory);
    db.prepare('INSERT INTO project (id, worktree, name) VALUES (?, ?, ?)').run('p1', directory, 'project');
    const now = Date.now();
    insertSession(db, { id: 'sess-orchestrator', time: now - 10_000, title: 'Orchestrator title' });
    insertSession(db, { id: 'sess-child', parentId: 'sess-orchestrator', time: now, title: 'Secret child title' });

    const controller = new AbortController();
    const adapter = createOpenCodeAdapter(options(path));
    adapters.push(adapter);
    const events: AdapterEvent[] = [];
    await adapter.connect(connection(controller.signal, now - 3_600_000));
    await adapter.subscribe((event) => events.push(event));

    await waitFor(() => events.filter((event) => event.type === 'agent.started').length === 2);
    const child = events.find((event) => event.agentId?.endsWith('sess-child'));
    expect(child).toMatchObject({
      type: 'agent.started',
      parentAgentId: 'opencode:conn1:agent:sess-orchestrator',
      quality: 'derived',
    });
    expect(child?.payload).toMatchObject({ status: 'active' });
    expect((child?.payload as { name?: string }).name).not.toContain('Secret child title');

    const captureController = new AbortController();
    const captureAdapter = createOpenCodeAdapter(options(path, { activePollMs: 100, maxPollMs: 100 }));
    adapters.push(captureAdapter);
    const captured: AdapterEvent[] = [];
    await captureAdapter.connect(connection(captureController.signal, now - 3_600_000, true));
    await captureAdapter.subscribe((event) => captured.push(event));
    await waitFor(() => captured.some((event) => event.agentId?.endsWith('sess-child')));
    const capturedChild = captured.find((event) => event.agentId?.endsWith('sess-child'));
    expect((capturedChild?.payload as { name?: string }).name).toBe('Secret child title');
    controller.abort();
    captureController.abort();
  });

  it('reports absent and corrupt databases as degraded without throwing', async () => {
    const directory = fixtureDirectory();
    const missing = createOpenCodeAdapter(options(join(directory, 'absent.db')));
    adapters.push(missing);
    const controller = new AbortController();
    expect(await missing.detect(controller.signal)).toMatchObject({ detected: false });
    await missing.connect(connection(controller.signal, Date.now() - 60_000));
    expect(missing.getHealth()).toMatchObject({ status: 'degraded', reason: 'OpenCode database not found' });
    expect(await missing.listSessions()).toEqual([]);
    expect(await missing.backfill(null, 10)).toMatchObject({ events: [] });

    const corruptPath = join(directory, 'corrupt.db');
    writeFileSync(corruptPath, 'this is not a sqlite database');
    const corrupt = createOpenCodeAdapter(options(corruptPath));
    adapters.push(corrupt);
    expect(await corrupt.detect(controller.signal)).toMatchObject({ detected: false, reason: 'OpenCode database unreadable' });
    await corrupt.connect(connection(controller.signal, Date.now() - 60_000));
    expect(corrupt.getHealth()).toMatchObject({ status: 'degraded', reason: 'OpenCode database unreadable' });
    expect(await corrupt.subscribe(() => undefined)).toBeTypeOf('function');
    controller.abort();
  });

  it('backfills only after the WorkSession boundary and honours the limit', async () => {
    const directory = fixtureDirectory();
    const { db, path } = createV2Database(directory);
    db.prepare('INSERT INTO project (id, worktree, name) VALUES (?, ?, ?)').run('p1', directory, 'project');
    const now = Date.now();
    insertSession(db, { id: 'sess-parent', time: now });
    insertAssistantMessage(db, { id: 'msg-old', sessionId: 'sess-parent', time: now - 600_000 });
    insertAssistantMessage(db, { id: 'msg-new', sessionId: 'sess-parent', time: now - 1_000 });

    const controller = new AbortController();
    const adapter = createOpenCodeAdapter(options(path));
    adapters.push(adapter);
    await adapter.connect(connection(controller.signal, now - 300_000));
    const page = await adapter.backfill(null, 10);
    const eventIds = page.events.map((event) => event.eventId);
    expect(eventIds.some((id) => id.includes(':msg-new'))).toBe(true);
    expect(eventIds.some((id) => id.includes(':msg-old'))).toBe(false);
    expect(page.hasMore).toBe(false);
    controller.abort();
  });
});
