import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AdapterEvent } from '@aidash/contracts';
import { ClaudeCodeAdapter, createClaudeCodeAdapter } from '../../src/adapters/claude-code/index.js';
import { cleanupTempDirs, ensureFile, eventsOfType, FIXTURES, jsonLine, makeConnection, makeHome } from './support.js';

afterAll(cleanupTempDirs);

const SESSION_ID = '11111111-1111-1111-1111-111111111111';
const RUNTIME_ID = `claude-code:conn-test:${SESSION_ID}`;
const BOUNDARY = '2026-11-28T09:00:00.000Z';
const fixturePath = 'claude-code/project-alpha/session.jsonl';

async function fixtureText(): Promise<string> {
  return readFile(join(FIXTURES, fixturePath), 'utf8');
}

async function emptyTranscript(home: string): Promise<string> {
  const file = join(home, '.claude', 'projects', 'project-alpha', 'session.jsonl');
  await mkdir(join(home, '.claude', 'projects', 'project-alpha'), { recursive: true });
  await ensureFile(file);
  return file;
}

function assistantLine(id: string, inputTokens: number, outputTokens: number, timestamp: string): Record<string, unknown> {
  return {
    type: 'assistant',
    sessionId: SESSION_ID,
    cwd: 'C:\\dev\\demo-project',
    timestamp,
    uuid: `uuid-${id}`,
    isSidechain: false,
    version: '2.1.330',
    message: {
      id,
      role: 'assistant',
      model: 'claude-sonnet-4',
      content: [{ type: 'text', text: `Synthetic ${id}` }],
      usage: { input_tokens: inputTokens, output_tokens: outputTokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      stop_reason: 'end_turn',
    },
  };
}

describe('ClaudeCodeAdapter', () => {
  it('counts streamed duplicate message usage once and maps tools', async () => {
    const home = await makeHome('claude');
    const file = await emptyTranscript(home);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClaudeCodeAdapter({ homeDir: home, discoveryIntervalMs: 0 });

    await adapter.connect(options);
    await writeFile(file, await fixtureText(), 'utf8');
    const events = await adapter.collect();

    const usage = eventsOfType(events, 'metric.usage');
    expect(usage).toHaveLength(2);
    expect(usage.filter((event) => event.payload.usageKey === `claude-code:${SESSION_ID}:msg-synthetic-1`)).toHaveLength(1);
    expect(usage[0]?.payload).toMatchObject({
      usageMode: 'delta', inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheWriteTokens: 2, reasoningTokens: 1,
    });

    expect(eventsOfType(events, 'metric.context')).toHaveLength(2);
    expect(eventsOfType(events, 'agent.started')).toHaveLength(1);
    expect(eventsOfType(events, 'prompt.created')).toHaveLength(1);
    expect(eventsOfType(events, 'response.completed')).toHaveLength(2);

    const started = eventsOfType(events, 'tool.started');
    const completed = eventsOfType(events, 'tool.completed');
    expect(started).toHaveLength(1);
    expect(started[0]?.payload).toMatchObject({ tool: 'Read', invocationId: 'toolu-synthetic-1' });
    expect(completed).toHaveLength(1);
    expect(completed[0]?.payload).toMatchObject({ invocationId: 'toolu-synthetic-1' });
    expect(completed[0]?.payload.durationMs).toBe(3000);

    for (const event of events) expect(event.containsSensitiveContent).toBe(false);

    const sessions = await adapter.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.projectId).toBeDefined();
    expect(sessions[0]?.lastObservedAt).toBe('2026-11-28T10:00:12.000Z');

    const totals = await adapter.getUsage(RUNTIME_ID);
    expect(totals).toMatchObject({
      usageMode: 'cumulative', inputTokens: 22, outputTokens: 13, cacheReadTokens: 8, cacheWriteTokens: 2, reasoningTokens: 1,
    });
    expect(adapter.getCapabilities()).toMatchObject({
      sessions: true, tokenTotals: true, toolCalls: true, subagents: true, messageContents: true,
      contextCapacity: false, quota: false, costs: false,
    });
  });

  it('T13 never ingests pre-boundary lines and seeds existing files at EOF', async () => {
    const home = await makeHome('claude-boundary');
    const file = join(home, '.claude', 'projects', 'project-alpha', 'session.jsonl');
    await mkdir(join(home, '.claude', 'projects', 'project-alpha'), { recursive: true });
    await writeFile(file, await fixtureText(), 'utf8');

    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClaudeCodeAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);

    expect(await adapter.collect()).toHaveLength(0);

    await appendFile(file, jsonLine(assistantLine('msg-old', 1, 1, '2026-11-28T08:00:00.000Z')), 'utf8');
    expect(await adapter.collect()).toHaveLength(0);

    await appendFile(file, jsonLine(assistantLine('msg-new', 7, 4, '2026-11-28T10:30:00.000Z')), 'utf8');
    const events = await adapter.collect();
    const usage = eventsOfType(events, 'metric.usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]?.payload.usageKey).toBe(`claude-code:${SESSION_ID}:msg-new`);
    expect(adapter.getDiagnostics().outOfBoundaryLines).toBeGreaterThan(0);
  });

  it('T2 reseeds after truncation without double-counting usage and survives malformed lines', async () => {
    const home = await makeHome('claude-truncate');
    const file = await emptyTranscript(home);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClaudeCodeAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);

    const first = assistantLine('msg-t1', 10, 5, '2026-11-28T10:00:00.000Z');
    const second = assistantLine('msg-t2', 20, 6, '2026-11-28T10:00:01.000Z');
    await appendFile(file, jsonLine(first) + jsonLine(second), 'utf8');
    const initial = await adapter.collect();
    expect(eventsOfType(initial, 'metric.usage')).toHaveLength(2);

    await writeFile(file, jsonLine(first), 'utf8');
    const afterTruncation = await adapter.collect();
    expect(eventsOfType(afterTruncation, 'metric.usage')).toHaveLength(0);

    await appendFile(file, '{ this is not json\n', 'utf8');
    await expect(adapter.collect()).resolves.toHaveLength(0);

    const third = assistantLine('msg-t3', 30, 7, '2026-11-28T10:00:02.000Z');
    await appendFile(file, jsonLine(third), 'utf8');
    const resumed = await adapter.collect();
    const usage = eventsOfType(resumed, 'metric.usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]?.payload.usageKey).toBe(`claude-code:${SESSION_ID}:msg-t3`);

    const totals = await adapter.getUsage(RUNTIME_ID);
    expect(totals).toMatchObject({ inputTokens: 60, outputTokens: 18 });
  });

  it('keeps prompt/response text only in the opt-in bounded buffer', async () => {
    const home = await makeHome('claude-content');
    const file = await emptyTranscript(home);
    const { options } = makeConnection({ startedAt: BOUNDARY, captureContent: true });
    const adapter = createClaudeCodeAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    await writeFile(file, await fixtureText(), 'utf8');
    await adapter.collect();

    const page = await adapter.getMessageHistory(RUNTIME_ID, null, 50);
    expect(page.availability).toBe('available');
    expect(page.messages.map((message) => message.kind)).toEqual(['prompt', 'response', 'response']);
    expect(page.messages[0]?.text).toContain('Synthetic prompt');
    expect(page.messages[1]?.text).toContain('Synthetic answer part one');

    const disabledHome = await makeHome('claude-no-content');
    const disabledFile = await emptyTranscript(disabledHome);
    const disabled = makeConnection({ startedAt: BOUNDARY });
    const capturedOff: ClaudeCodeAdapter = createClaudeCodeAdapter({ homeDir: disabledHome, discoveryIntervalMs: 0 });
    await capturedOff.connect(disabled.options);
    await writeFile(disabledFile, await fixtureText(), 'utf8');
    const events: readonly AdapterEvent[] = await capturedOff.collect();
    expect(eventsOfType(events, 'prompt.created')).toHaveLength(1);
    const denied = await capturedOff.getMessageHistory(RUNTIME_ID, null, 50);
    expect(denied).toMatchObject({ messages: [], availability: 'capture_disabled' });
  });
});
