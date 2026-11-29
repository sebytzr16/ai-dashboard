import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AdapterEvent } from '@aidash/contracts';
import {
  GeminiAdapter, QwenAdapter, createGeminiAdapter, createQwenAdapter,
} from '../../src/adapters/gemini/index.js';
import { geminiRoots, qwenRoots } from '../../src/adapters/gemini/paths.js';
import {
  cleanupTempDirs, copyFixture, ensureFile, eventsOfType, FIXTURES, makeConnection, makeHome,
} from './support.js';

afterAll(cleanupTempDirs);

const BOUNDARY = '2026-11-28T09:00:00.000Z';
const LEGACY_FIXTURE = 'gemini/project-alpha/chats/session-legacy-0001.json';
const JSONL_FIXTURE = 'gemini/project-beta/chats/session-jsonl-0002.jsonl';
const LEGACY_RUNTIME = 'gemini:conn-test:gemini-session-1';
const JSONL_RUNTIME = 'gemini:conn-test:gemini-session-2';

function chatsPath(home: string, configDirectory: '.gemini' | '.qwen', projectHash: string, file: string): string {
  return join(home, configDirectory, 'tmp', projectHash, 'chats', file);
}

function subagentText(): string {
  return JSON.stringify({
    sessionId: 'gemini-sub-1',
    projectHash: 'hash-sub',
    kind: 'subagent',
    parentSessionId: 'gemini-parent-1',
    startTime: '2026-11-28T10:00:00.000Z',
    lastUpdated: '2026-11-28T10:00:05.000Z',
    messages: [
      {
        id: 'gs-1',
        timestamp: '2026-11-28T10:00:05.000Z',
        type: 'gemini',
        content: 'Synthetic subagent answer.',
        model: 'gemini-synthetic',
        tokens: { input: 1, output: 1, cached: 0, thoughts: 0, tool: 0, total: 2 },
      },
    ],
  });
}

describe('Gemini/Qwen transcript adapter', () => {
  it('proposes platform roots and honors GEMINI_CLI_HOME', () => {
    expect(geminiRoots({ home: 'C:\\dev\\home', env: {}, platform: 'win32' }))
      .toEqual([join('C:\\dev\\home', '.gemini', 'tmp')]);
    expect(geminiRoots({ home: 'C:\\dev\\home', env: { GEMINI_CLI_HOME: 'D:\\cfg' }, platform: 'win32' }))
      .toEqual([join('D:\\cfg', '.gemini', 'tmp')]);
    expect(qwenRoots({ home: '/home/dev', env: {}, platform: 'linux' }))
      .toEqual([join('/home/dev', '.qwen', 'tmp')]);
  });

  it('detects present and absent transcript roots', async () => {
    const home = await makeHome('gemini-detect');
    const adapter: GeminiAdapter = createGeminiAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    const signal = new AbortController().signal;

    await expect(adapter.detect(signal)).resolves.toMatchObject({ detected: false });
    await mkdir(chatsPath(home, '.gemini', 'hash-alpha', ''), { recursive: true });
    await expect(adapter.detect(signal)).resolves.toMatchObject({ detected: true, permissionRequired: false });
  });

  it('backfills a legacy session with usage, model, tools, error and session bounds', async () => {
    const home = await makeHome('gemini-legacy');
    await copyFixture(home, join('.gemini', 'tmp', 'hash-alpha', 'chats', 'session-legacy-0001.json'), LEGACY_FIXTURE);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createGeminiAdapter({ homeDir: home, discoveryIntervalMs: 0 });

    await adapter.connect(options);
    const events = await adapter.collect();

    const usage = eventsOfType(events, 'metric.usage');
    expect(usage).toHaveLength(2);
    expect(usage[0]?.payload).toMatchObject({
      usageMode: 'delta', inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, reasoningTokens: 2,
    });
    expect(usage[0]?.payload.usageKey).toBe('gemini:gemini-session-1:g-gemini-1');
    expect(eventsOfType(events, 'metric.context')[0]?.payload).toMatchObject({ usedTokens: 21, maxTokens: null });

    expect(eventsOfType(events, 'agent.started')).toHaveLength(1);
    expect(eventsOfType(events, 'agent.started')[0]?.payload).toMatchObject({ name: 'Gemini CLI' });
    expect(eventsOfType(events, 'agent.status')[0]?.payload).toMatchObject({ model: 'gemini-synthetic' });
    expect(eventsOfType(events, 'prompt.created')).toHaveLength(1);
    expect(eventsOfType(events, 'response.completed')).toHaveLength(2);

    const tools = eventsOfType(events, 'tool.completed');
    expect(tools).toHaveLength(1);
    expect(tools[0]?.payload).toMatchObject({ tool: 'read_file', invocationId: 'tool-g-1' });
    expect(eventsOfType(events, 'tool.failed')).toHaveLength(0);

    const alerts = eventsOfType(events, 'alert.raised');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.payload).toMatchObject({ ruleId: 'gemini:session-error', title: 'Gemini CLI reported an error' });

    const sessions = await adapter.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      id: LEGACY_RUNTIME,
      sourceSessionId: 'gemini-session-1',
      startedAt: '2026-11-28T10:00:00.000Z',
      lastObservedAt: '2026-11-28T10:00:30.000Z',
    });
    expect(sessions[0]?.projectId).toBeUndefined();

    const totals = await adapter.getUsage(LEGACY_RUNTIME);
    expect(totals).toMatchObject({
      usageMode: 'cumulative', inputTokens: 14, outputTokens: 11, cacheReadTokens: 3, reasoningTokens: 2,
      model: 'gemini-synthetic',
    });
    expect(adapter.getCapabilities()).toMatchObject({
      sessions: true, tokenTotals: true, toolCalls: true, messageContents: true, subagents: true,
      contextCapacity: false, quota: false, costs: false,
    });
  });

  it('tails JSONL replacements and never double-counts a repeated $set', async () => {
    const home = await makeHome('gemini-jsonl');
    const file = chatsPath(home, '.gemini', 'hash-beta', 'session-jsonl-0002.jsonl');
    await ensureFile(file);

    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createGeminiAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    await writeFile(file, await readFile(join(FIXTURES, JSONL_FIXTURE), 'utf8'), 'utf8');

    const first = await adapter.collect();
    const usage = eventsOfType(first, 'metric.usage');
    expect(usage).toHaveLength(2);
    expect(usage[0]?.payload.usageKey).toBe('gemini:gemini-session-2:g2-gemini-1');
    expect(eventsOfType(first, 'tool.failed')[0]?.payload).toMatchObject({ tool: 'shell', invocationId: 'tool-q-1' });

    const lines = (await readFile(join(FIXTURES, JSONL_FIXTURE), 'utf8')).split(/\r?\n/).filter((line) => line.length > 0);
    const setLine = lines[1];
    if (setLine === undefined) throw new Error('fixture is missing the replacement line');
    await appendFile(file, `${setLine}\n`, 'utf8');

    const repeated = await adapter.collect();
    expect(repeated.filter((event) => event.type !== 'adapter.health')).toHaveLength(0);

    const totals = await adapter.getUsage(JSONL_RUNTIME);
    expect(totals).toMatchObject({ inputTokens: 10, outputTokens: 7, cacheReadTokens: 2, reasoningTokens: 1 });
  });

  it('drops messages older than the WorkSession boundary but keeps later rows', async () => {
    const home = await makeHome('gemini-boundary');
    await copyFixture(home, join('.gemini', 'tmp', 'hash-alpha', 'chats', 'session-legacy-0001.json'), LEGACY_FIXTURE);
    const { options } = makeConnection({ startedAt: '2026-11-28T10:00:06.000Z' });
    const adapter = createGeminiAdapter({ homeDir: home, discoveryIntervalMs: 0 });

    await adapter.connect(options);
    const events = await adapter.collect();

    expect(eventsOfType(events, 'metric.usage')).toHaveLength(1);
    expect(eventsOfType(events, 'metric.usage')[0]?.payload.usageKey).toBe('gemini:gemini-session-1:g-gemini-2');
    expect(eventsOfType(events, 'prompt.created')).toHaveLength(0);
    const started = eventsOfType(events, 'agent.started');
    expect(started).toHaveLength(1);
    expect(started[0]?.sourceTimestamp).toBe('2026-11-28T10:00:20.000Z');
    expect(adapter.getDiagnostics().outOfBoundaryMessages).toBeGreaterThanOrEqual(2);
  });

  it('re-reads a changed whole-file session without duplicating known usage', async () => {
    const home = await makeHome('gemini-rewrite');
    const target = join('.gemini', 'tmp', 'hash-alpha', 'chats', 'session-legacy-0001.json');
    const file = await copyFixture(home, target, LEGACY_FIXTURE);
    const text = await readFile(join(FIXTURES, LEGACY_FIXTURE), 'utf8');
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createGeminiAdapter({ homeDir: home, discoveryIntervalMs: 0 });

    await adapter.connect(options);
    expect(eventsOfType(await adapter.collect(), 'metric.usage')).toHaveLength(2);

    await writeFile(file, `${text}\n`, 'utf8');
    const unchanged = await adapter.collect();
    expect(unchanged.filter((event) => event.type !== 'adapter.health')).toHaveLength(0);

    const parsed = JSON.parse(text) as { messages: Array<Record<string, unknown>> } & Record<string, unknown>;
    parsed.messages.push({
      id: 'g-gemini-3',
      timestamp: '2026-11-28T10:00:40.000Z',
      type: 'gemini',
      content: 'Synthetic appended answer.',
      model: 'gemini-synthetic',
      tokens: { input: 1, output: 2, cached: 0, thoughts: 0, tool: 0, total: 3 },
    });
    await writeFile(file, JSON.stringify(parsed), 'utf8');

    const appended = eventsOfType(await adapter.collect(), 'metric.usage');
    expect(appended).toHaveLength(1);
    expect(appended[0]?.payload.usageKey).toBe('gemini:gemini-session-1:g-gemini-3');
    const totals = await adapter.getUsage(LEGACY_RUNTIME);
    expect(totals).toMatchObject({ inputTokens: 15, outputTokens: 13 });
  });

  it('reseeds a truncated JSONL file without double-counting and resumes with new rows', async () => {
    const home = await makeHome('gemini-truncate');
    const file = chatsPath(home, '.gemini', 'hash-beta', 'session-jsonl-0002.jsonl');
    await ensureFile(file);
    const fixture = await readFile(join(FIXTURES, JSONL_FIXTURE), 'utf8');
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createGeminiAdapter({ homeDir: home, discoveryIntervalMs: 0 });

    await adapter.connect(options);
    await writeFile(file, fixture, 'utf8');
    expect(eventsOfType(await adapter.collect(), 'metric.usage')).toHaveLength(2);

    await writeFile(file, '', 'utf8');
    expect(eventsOfType(await adapter.collect(), 'metric.usage')).toHaveLength(0);

    await writeFile(file, fixture, 'utf8');
    const replayed = await adapter.collect();
    expect(replayed.filter((event) => event.type !== 'adapter.health')).toHaveLength(0);

    await appendFile(file, `${JSON.stringify({
      id: 'g2-gemini-3',
      timestamp: '2026-11-28T11:00:30.000Z',
      type: 'gemini',
      content: 'Synthetic resumed answer.',
      model: 'qwen-synthetic',
      tokens: { input: 1, output: 2, cached: 0, thoughts: 0, tool: 0, total: 3 },
    })}\n`, 'utf8');

    const resumed = eventsOfType(await adapter.collect(), 'metric.usage');
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.payload.usageKey).toBe('gemini:gemini-session-2:g2-gemini-3');
    expect(await adapter.getUsage(JSONL_RUNTIME)).toMatchObject({ inputTokens: 11, outputTokens: 9 });
  });

  it('keeps content out of events when capture is off and serves it only when capture is on', async () => {
    const home = await makeHome('gemini-content-off');
    await copyFixture(home, join('.gemini', 'tmp', 'hash-alpha', 'chats', 'session-legacy-0001.json'), LEGACY_FIXTURE);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const off = createGeminiAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await off.connect(options);
    const events: readonly AdapterEvent[] = await off.collect();

    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('Synthetic Gemini prompt');
    expect(serialized).not.toContain('Synthetic Gemini answer');
    expect(serialized).not.toContain('Synthetic reasoning detail');
    expect(serialized).not.toContain('Sensitive synthetic error detail');
    for (const event of events) expect(event.containsSensitiveContent).toBe(false);
    await expect(off.getMessageHistory(LEGACY_RUNTIME, null, 50))
      .resolves.toMatchObject({ messages: [], availability: 'capture_disabled' });

    const captureHome = await makeHome('gemini-content-on');
    await copyFixture(captureHome, join('.gemini', 'tmp', 'hash-alpha', 'chats', 'session-legacy-0001.json'), LEGACY_FIXTURE);
    const capture = makeConnection({ startedAt: BOUNDARY, captureContent: true });
    const on = createGeminiAdapter({ homeDir: captureHome, discoveryIntervalMs: 0 });
    await on.connect(capture.options);
    await on.collect();

    const page = await on.getMessageHistory(LEGACY_RUNTIME, null, 50);
    expect(page.availability).toBe('available');
    expect(page.messages.map((message) => message.kind)).toEqual(['prompt', 'response', 'response']);
    expect(page.messages[0]?.text).toContain('Synthetic Gemini prompt');
    expect(page.messages[1]?.text).toContain('Synthetic Gemini answer part one');
    expect(page.messages[1]?.text).toContain('Synthetic reasoning detail');
  });

  it('maps a subagent session to a parent agent when the metadata links one', async () => {
    const home = await makeHome('gemini-subagent');
    const file = chatsPath(home, '.gemini', 'hash-sub', 'session-sub-0003.json');
    await mkdir(join(home, '.gemini', 'tmp', 'hash-sub', 'chats'), { recursive: true });
    await writeFile(file, subagentText(), 'utf8');
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createGeminiAdapter({ homeDir: home, discoveryIntervalMs: 0 });

    await adapter.connect(options);
    const events = await adapter.collect();
    const started = eventsOfType(events, 'agent.started');
    expect(started).toHaveLength(1);
    expect(started[0]?.payload).toMatchObject({ name: 'Gemini CLI subagent' });
    expect(started[0]?.payload.statusProvenance.quality).toBe('derived');
    expect(started[0]?.parentAgentId).toBe('gemini:conn-test:gemini-parent-1');
    expect(started[0]?.agentId).toBe('gemini:conn-test:gemini-sub-1');
  });

  it('runs Qwen Code over the same parser and roots', async () => {
    const home = await makeHome('qwen-legacy');
    await copyFixture(home, join('.qwen', 'tmp', 'hash-alpha', 'chats', 'session-legacy-0001.json'), LEGACY_FIXTURE);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter: QwenAdapter = createQwenAdapter({ homeDir: home, discoveryIntervalMs: 0 });

    await adapter.connect(options);
    const events = await adapter.collect();
    expect(adapter.id).toBe('qwen');
    const usage = eventsOfType(events, 'metric.usage');
    expect(usage).toHaveLength(2);
    expect(usage[0]?.payload.usageKey).toBe('qwen:gemini-session-1:g-gemini-1');
    expect(eventsOfType(events, 'agent.started')[0]?.payload).toMatchObject({ name: 'Qwen Code' });
    expect(eventsOfType(events, 'alert.raised')[0]?.payload.title).toBe('Qwen Code reported an error');
    await expect(adapter.detect(new AbortController().signal)).resolves.toMatchObject({ detected: true });
  });

  it('skips oversize files and garbage records without failing the poll', async () => {
    const home = await makeHome('gemini-skips');
    const chats = join(home, '.gemini', 'tmp', 'hash-gamma', 'chats');
    await mkdir(chats, { recursive: true });
    await writeFile(join(chats, 'session-big-0004.json'), Buffer.alloc(8 * 1024 * 1024 + 1, 0x7b));
    const jsonl = join(chats, 'session-garbage-0005.jsonl');
    await ensureFile(jsonl);

    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createGeminiAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    await writeFile(
      jsonl,
      '{ not json\n{"unknown":true}\n'
      + `${JSON.stringify({
        id: 'g5-1',
        timestamp: '2026-11-28T12:00:00.000Z',
        type: 'gemini',
        content: 'Synthetic garbage test.',
        tokens: { input: 1, output: 1, cached: 0, thoughts: 0, tool: 0, total: 2 },
      })}\n`,
      'utf8',
    );

    const events = await adapter.collect();
    expect(eventsOfType(events, 'metric.usage')).toHaveLength(1);
    const diagnostics = adapter.getDiagnostics();
    expect(diagnostics.oversizeFiles).toBeGreaterThanOrEqual(1);
    expect(diagnostics.invalidRecords).toBeGreaterThanOrEqual(1);
  });
});
