import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AdapterEvent } from '@aidash/contracts';
import { createCopilotAdapter } from '../../src/adapters/copilot/index.js';
import { copilotRoots } from '../../src/adapters/copilot/paths.js';
import {
  cleanupTempDirs, copyFixture, ensureFile, eventsOfType, FIXTURES, jsonLine, makeConnection, makeHome,
} from './support.js';

afterAll(cleanupTempDirs);

const SESSION_ID = '33333333-3333-3333-3333-333333333333';
const SESSION_ID_2 = '44444444-4444-4444-4444-444444444444';
const RUNTIME_ID = `copilot:conn-test:${SESSION_ID}`;
const RUNTIME_ID_2 = `copilot:conn-test:${SESSION_ID_2}`;
const BOUNDARY = '2026-11-28T09:00:00.000Z';
const MAIN_FIXTURE = 'copilot/session-main/events.jsonl';
const CUMULATIVE_FIXTURE = 'copilot/session-cumulative/events.jsonl';

async function fixtureText(relativePath: string): Promise<string> {
  return readFile(join(FIXTURES, relativePath), 'utf8');
}

async function emptySessionFile(home: string, sessionId: string): Promise<string> {
  const file = join(home, '.copilot', 'session-state', sessionId, 'events.jsonl');
  await mkdir(join(home, '.copilot', 'session-state', sessionId), { recursive: true });
  await ensureFile(file);
  return file;
}

function usageLine(id: string, inputTokens: number, outputTokens: number, timestamp: string): Record<string, unknown> {
  return {
    type: 'assistant.usage',
    data: { model: 'claude-sonnet-4.5', inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
    id,
    timestamp,
    parentId: null,
  };
}

describe('copilotRoots', () => {
  it('returns only the session-state candidate on every platform', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      expect(copilotRoots({ home: join('/home', 'demo'), platform, env: {} }))
        .toEqual([join('/home', 'demo', '.copilot', 'session-state')]);
    }
    expect(copilotRoots({ home: join('/home', 'demo'), env: { COPILOT_HOME: join('/opt', 'copilot') } }))
      .toEqual([join('/opt', 'copilot', 'session-state')]);
    // Credentials and config live one level up and must never be a read root.
    expect(copilotRoots({ home: join('/home', 'demo'), env: {} })[0]).not.toBe(join('/home', 'demo', '.copilot'));
  });
});

describe('CopilotAdapter', () => {
  it('detects present and absent session-state directories', async () => {
    const home = await makeHome('copilot-detect');
    const adapter = createCopilotAdapter({ homeDir: home });
    const controller = new AbortController();

    expect(await adapter.detect(controller.signal)).toMatchObject({ detected: false, permissionRequired: false });

    await mkdir(join(home, '.copilot', 'session-state'), { recursive: true });
    expect(await adapter.detect(controller.signal)).toMatchObject({ detected: true, permissionRequired: false });
  });

  it('backfills usage, model, tools and session lifecycle from events.jsonl', async () => {
    const home = await makeHome('copilot-main');
    await emptySessionFile(home, SESSION_ID);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createCopilotAdapter({ homeDir: home, discoveryIntervalMs: 0 });

    await adapter.connect(options);
    await copyFixture(home, join('.copilot', 'session-state', SESSION_ID, 'events.jsonl'), MAIN_FIXTURE);
    const events = await adapter.collect();

    const usage = eventsOfType(events, 'metric.usage');
    expect(usage).toHaveLength(2);
    expect(usage.every((event) => event.payload.usageMode === 'delta')).toBe(true);
    expect(usage[0]?.payload).toMatchObject({
      usageMode: 'delta',
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
      reasoningTokens: null,
      usageKey: 'evt-usage-1',
      model: 'claude-sonnet-4.5',
      provider: 'github',
    });
    expect(usage[1]?.payload).toMatchObject({ usageKey: 'evt-usage-2', inputTokens: 20, outputTokens: 6 });

    const started = eventsOfType(events, 'agent.started');
    expect(started).toHaveLength(1);
    expect(started[0]?.payload).toMatchObject({ status: 'active', name: 'GitHub Copilot CLI', model: 'claude-sonnet-4.5' });
    expect(eventsOfType(events, 'agent.stopped')).toHaveLength(1);
    expect(eventsOfType(events, 'agent.stopped')[0]?.payload.status).toBe('completed');

    const context = eventsOfType(events, 'metric.context');
    expect(context).toHaveLength(1);
    expect(context[0]).toMatchObject({ quality: 'derived', payload: { usedTokens: 4200, maxTokens: null } });

    const toolStarted = eventsOfType(events, 'tool.started');
    const toolCompleted = eventsOfType(events, 'tool.completed');
    expect(toolStarted).toHaveLength(1);
    expect(toolStarted[0]?.payload).toMatchObject({ tool: 'bash', invocationId: 'evt-tool-start-1' });
    expect(toolCompleted).toHaveLength(1);
    expect(toolCompleted[0]?.payload).toMatchObject({ invocationId: 'evt-tool-start-1' });
    expect(toolCompleted[0]?.payload.durationMs).toBe(3000);

    for (const event of events) expect(event.containsSensitiveContent).toBe(false);

    const sessions = await adapter.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      id: RUNTIME_ID,
      sourceSessionId: SESSION_ID,
      startedAt: '2026-11-28T10:00:00.000Z',
      endedAt: '2026-11-28T10:00:12.000Z',
      lastObservedAt: '2026-11-28T10:00:12.000Z',
    });
    expect(sessions[0]?.projectId).toBeDefined();

    const totals = await adapter.getUsage(RUNTIME_ID);
    expect(totals).toMatchObject({
      usageMode: 'cumulative',
      inputTokens: 30,
      outputTokens: 11,
      cacheReadTokens: 4,
      cacheWriteTokens: 2,
      model: 'claude-sonnet-4.5',
      provider: 'github',
    });

    expect(adapter.getCapabilities()).toMatchObject({
      sessions: true,
      messageContents: true,
      tokenTotals: true,
      toolCalls: true,
      status: true,
      contextCapacity: false,
      costs: false,
      quota: false,
      messageMetadata: false,
    });
    expect(adapter.getDiagnostics().sourceVersion).toBe('0.0.353');

    expect(await adapter.collect()).toHaveLength(0);
  });

  it('uses shutdown modelMetrics only when the session reported no assistant.usage', async () => {
    const home = await makeHome('copilot-cumulative');
    await emptySessionFile(home, SESSION_ID_2);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createCopilotAdapter({ homeDir: home, discoveryIntervalMs: 0 });

    await adapter.connect(options);
    await copyFixture(home, join('.copilot', 'session-state', SESSION_ID_2, 'events.jsonl'), CUMULATIVE_FIXTURE);
    const events = await adapter.collect();

    const usage = eventsOfType(events, 'metric.usage');
    expect(usage).toHaveLength(2);
    expect(usage.every((event) => event.payload.usageMode === 'cumulative')).toBe(true);
    expect(usage.map((event) => event.payload.usageKey)).toEqual([`${SESSION_ID_2}:model-a`, `${SESSION_ID_2}:model-b`]);
    expect(usage[0]?.payload).toMatchObject({
      inputTokens: 100, outputTokens: 40, cacheReadTokens: 5, cacheWriteTokens: 0, model: 'model-a',
    });
    expect(usage[1]?.payload).toMatchObject({
      inputTokens: 50, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 3, model: 'model-b',
    });
    expect(eventsOfType(events, 'agent.stopped')).toHaveLength(1);

    expect(await adapter.getUsage(RUNTIME_ID_2)).toMatchObject({
      usageMode: 'cumulative',
      inputTokens: 150,
      outputTokens: 50,
      cacheReadTokens: 5,
      cacheWriteTokens: 3,
      model: 'gpt-5',
    });

    expect(await adapter.collect()).toHaveLength(0);
  });

  it('T13 never ingests pre-boundary lines and seeds existing files at EOF', async () => {
    const home = await makeHome('copilot-boundary');
    const file = join(home, '.copilot', 'session-state', SESSION_ID, 'events.jsonl');
    await mkdir(join(home, '.copilot', 'session-state', SESSION_ID), { recursive: true });
    await writeFile(file, await fixtureText(MAIN_FIXTURE), 'utf8');

    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createCopilotAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);

    expect(await adapter.collect()).toHaveLength(0);

    await appendFile(file, jsonLine(usageLine('evt-old', 1, 1, '2026-11-28T08:00:00.000Z')), 'utf8');
    expect(await adapter.collect()).toHaveLength(0);

    await appendFile(file, jsonLine(usageLine('evt-late', 7, 4, '2026-11-28T10:30:00.000Z')), 'utf8');
    const events = await adapter.collect();
    const usage = eventsOfType(events, 'metric.usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]?.payload.usageKey).toBe('evt-late');
    expect(adapter.getDiagnostics().outOfBoundaryLines).toBeGreaterThan(0);
  });

  it('resumes after truncation without double-counting and survives malformed lines', async () => {
    const home = await makeHome('copilot-truncate');
    const file = await emptySessionFile(home, SESSION_ID);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createCopilotAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);

    await copyFixture(home, join('.copilot', 'session-state', SESSION_ID, 'events.jsonl'), MAIN_FIXTURE);
    expect(eventsOfType(await adapter.collect(), 'metric.usage')).toHaveLength(2);

    const text = await fixtureText(MAIN_FIXTURE);
    const firstLine = `${text.split('\n')[0] ?? ''}\n`;
    await writeFile(file, firstLine, 'utf8');
    const afterTruncation = await adapter.collect();
    expect(eventsOfType(afterTruncation, 'metric.usage')).toHaveLength(0);
    expect(eventsOfType(afterTruncation, 'agent.started')).toHaveLength(0);

    await appendFile(file, '{ this is not json\n', 'utf8');
    await expect(adapter.collect()).resolves.toHaveLength(0);

    await appendFile(file, jsonLine(usageLine('evt-truncate-1', 40, 9, '2026-11-28T10:00:20.000Z')), 'utf8');
    const resumed = eventsOfType(await adapter.collect(), 'metric.usage');
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.payload.usageKey).toBe('evt-truncate-1');

    expect(await adapter.getUsage(RUNTIME_ID)).toMatchObject({ inputTokens: 70, outputTokens: 20 });
  });

  it('keeps prompt, system and response text only in the opt-in bounded buffer', async () => {
    const home = await makeHome('copilot-content');
    await emptySessionFile(home, SESSION_ID);
    const { options } = makeConnection({ startedAt: BOUNDARY, captureContent: true });
    const adapter = createCopilotAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    await copyFixture(home, join('.copilot', 'session-state', SESSION_ID, 'events.jsonl'), MAIN_FIXTURE);
    await adapter.collect();

    const page = await adapter.getMessageHistory(RUNTIME_ID, null, 50);
    expect(page.availability).toBe('available');
    expect(page.messages.map((message) => message.kind)).toEqual(['prompt', 'prompt', 'response']);
    expect(page.messages[0]?.text).toBe('Synthetic prompt for copilot fixture.');
    expect(page.messages[1]?.text).toBe('Synthetic system context line.');
    expect(page.messages[2]?.text).toBe('Synthetic answer from copilot fixture.');

    const disabledHome = await makeHome('copilot-no-content');
    await emptySessionFile(disabledHome, SESSION_ID);
    const disabled = makeConnection({ startedAt: BOUNDARY });
    const capturedOff = createCopilotAdapter({ homeDir: disabledHome, discoveryIntervalMs: 0 });
    await capturedOff.connect(disabled.options);
    await copyFixture(disabledHome, join('.copilot', 'session-state', SESSION_ID, 'events.jsonl'), MAIN_FIXTURE);
    const events: readonly AdapterEvent[] = await capturedOff.collect();

    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('Synthetic prompt for copilot fixture.');
    expect(serialized).not.toContain('Synthetic system context line.');
    expect(serialized).not.toContain('Synthetic answer from copilot fixture.');
    expect(await capturedOff.getMessageHistory(RUNTIME_ID, null, 50))
      .toMatchObject({ messages: [], availability: 'capture_disabled' });
  });

  it('skips garbage and oversize lines without stalling the tail', async () => {
    const home = await makeHome('copilot-oversize');
    const file = await emptySessionFile(home, SESSION_ID);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createCopilotAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);

    await appendFile(
      file,
      `{ this is not json\n42\n${jsonLine(usageLine('evt-garbage-1', 1, 1, '2026-11-28T10:00:00.000Z'))}`,
      'utf8',
    );
    expect(eventsOfType(await adapter.collect(), 'metric.usage')).toHaveLength(1);
    expect(adapter.getDiagnostics().invalidLines).toBeGreaterThan(0);

    // Larger than the tailer's bounded partial-line buffer (1 MiB) so the line
    // is dropped instead of being buffered whole.
    const oversize = JSON.stringify({
      type: 'user.message',
      data: { content: 'x'.repeat(2_097_152) },
      id: 'evt-oversize',
      timestamp: '2026-11-28T10:00:01.000Z',
      parentId: null,
    });
    await appendFile(
      file,
      `${oversize}\n${jsonLine(usageLine('evt-after-oversize', 2, 2, '2026-11-28T10:00:02.000Z'))}`,
      'utf8',
    );

    let usage: Array<Extract<AdapterEvent, { type: 'metric.usage' }>> = [];
    for (let attempt = 0; attempt < 12; attempt++) {
      usage = eventsOfType(await adapter.collect(), 'metric.usage');
      if (usage.length > 0) break;
    }
    expect(usage).toHaveLength(1);
    expect(usage[0]?.payload.usageKey).toBe('evt-after-oversize');
  });
});
