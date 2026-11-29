import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AdapterEvent } from '@aidash/contracts';
import { createLmStudioAdapter, LmStudioAdapter } from '../../src/adapters/lmstudio/index.js';
import { lmStudioRoots } from '../../src/adapters/lmstudio/paths.js';
import { cleanupTempDirs, copyFixture, eventsOfType, FIXTURES, makeConnection, makeHome } from './support.js';

afterAll(cleanupTempDirs);

const BOUNDARY = '2026-11-09T00:00:00.000Z';
const CREATED_AT = '2026-11-09T04:53:20.000Z';
const LAST_ACTIVITY_AT = '2026-11-09T04:58:20.000Z';
const ALPHA_FIXTURE = 'lmstudio/chat-alpha.conversation.json';
const UPDATED_FIXTURE = 'lmstudio/chat-alpha-updated.conversation.json';

function conversationsDir(home: string): string {
  return join(home, '.lmstudio', 'conversations');
}

async function copyConversation(home: string, relativePath: string, fixture: string): Promise<string> {
  return copyFixture(home, join('.lmstudio', 'conversations', relativePath), fixture);
}

function nonHealth(events: readonly AdapterEvent[]): readonly AdapterEvent[] {
  return events.filter((event) => event.type !== 'adapter.health');
}

describe('lmStudioRoots', () => {
  it('offers the current and legacy conversation roots on every platform', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      expect(lmStudioRoots({ home: 'C:\\Users\\synthetic', platform })).toEqual([
        join('C:\\Users\\synthetic', '.lmstudio', 'conversations'),
        join('C:\\Users\\synthetic', '.cache', 'lm-studio', 'conversations'),
      ]);
    }
    expect(lmStudioRoots({ home: '/home/synthetic', env: {} })[0]).toBe(join('/home/synthetic', '.lmstudio', 'conversations'));
  });
});

describe('LmStudioAdapter', () => {
  it('detects present and absent conversation roots', async () => {
    const home = await makeHome('lmstudio-detect');
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    expect(adapter).toBeInstanceOf(LmStudioAdapter);
    const absent = await adapter.detect(new AbortController().signal);
    expect(absent).toMatchObject({ detected: false, permissionRequired: false });

    await mkdir(conversationsDir(home), { recursive: true });
    const present = await adapter.detect(new AbortController().signal);
    expect(present).toMatchObject({ detected: true, sourceVersion: null });
  });

  it('backfills usage, model, session start and activity from a conversation file', async () => {
    const home = await makeHome('lmstudio-usage');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    await copyConversation(home, 'chat-alpha.conversation.json', ALPHA_FIXTURE);

    const events = await adapter.collect();

    const usage = eventsOfType(events, 'metric.usage');
    expect(usage).toHaveLength(3);
    expect(usage[0]?.payload).toMatchObject({
      usageMode: 'delta', inputTokens: 100, outputTokens: 40, model: 'synthetic/model-c',
      cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, attribution: 'self',
    });
    expect(usage.map((event) => event.payload.usageKey)).toEqual([
      expect.stringMatching(/^[0-9a-f]{16}:1:1:0$/),
      expect.stringMatching(/^[0-9a-f]{16}:1:1:2$/),
      expect.stringMatching(/^[0-9a-f]{16}:2:0:0$/),
    ]);

    const started = eventsOfType(events, 'agent.started');
    expect(started).toHaveLength(1);
    expect(started[0]?.payload).toMatchObject({ status: 'active', name: 'LM Studio', model: 'synthetic/model-c' });
    expect(eventsOfType(events, 'prompt.created')).toHaveLength(1);
    expect(eventsOfType(events, 'response.completed')).toHaveLength(2);

    const context = eventsOfType(events, 'metric.context');
    expect(context).toHaveLength(1);
    expect(context[0]?.payload).toMatchObject({ usedTokens: 4200, maxTokens: null });
    expect(context[0]?.quality).toBe('derived');

    for (const event of nonHealth(events)) {
      expect(event.containsSensitiveContent).toBe(false);
      expect(event.source.integrationId).toBe('lmstudio');
      expect(event.source.sourceSessionId).toMatch(/^[0-9a-f]{16}$/);
    }

    const sessions = await adapter.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      sourceSessionId: expect.stringMatching(/^[0-9a-f]{16}$/),
      startedAt: CREATED_AT,
      lastObservedAt: LAST_ACTIVITY_AT,
    });
    expect(sessions[0]?.sourceSessionId).not.toContain('Synthetic');

    const totals = await adapter.getUsage(sessions[0]?.id ?? '');
    expect(totals).toMatchObject({
      usageMode: 'cumulative', inputTokens: 470, outputTokens: 130, cacheReadTokens: 0, cacheWriteTokens: 0,
      reasoningTokens: 0, model: 'synthetic/model-c', attribution: 'self',
    });

    expect(adapter.getCapabilities()).toMatchObject({
      sessions: true, messageContents: true, messageMetadata: true, tokenTotals: true, status: true,
      toolCalls: false, subagents: false, costs: false, quota: false, contextCapacity: false,
    });
  });

  it('discovers conversations recursively inside folders', async () => {
    const home = await makeHome('lmstudio-nested');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    await copyConversation(home, join('folder', 'chat-beta.conversation.json'), 'lmstudio/nested/chat-beta.conversation.json');
    await copyConversation(home, 'chat-alpha.conversation.json', ALPHA_FIXTURE);

    const events = await adapter.collect();
    expect(eventsOfType(events, 'metric.usage')).toHaveLength(4);
    expect(await adapter.listSessions()).toHaveLength(2);
    expect(adapter.getDiagnostics()).toMatchObject({ files: 2, sessions: 2 });
  });

  it('drops conversations whose latest activity precedes the boundary', async () => {
    const home = await makeHome('lmstudio-boundary');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    await copyConversation(home, 'old-chat.conversation.json', 'lmstudio/old-chat.conversation.json');

    const events = await adapter.collect();
    expect(nonHealth(events)).toHaveLength(0);
    expect(adapter.getDiagnostics().outOfBoundaryFiles).toBeGreaterThan(0);
    expect(await adapter.listSessions()).toHaveLength(0);
  });

  it('does not double count when the same conversation is rewritten', async () => {
    const home = await makeHome('lmstudio-idempotent');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    const target = await copyConversation(home, 'chat-alpha.conversation.json', ALPHA_FIXTURE);
    const first = await adapter.collect();
    expect(eventsOfType(first, 'metric.usage')).toHaveLength(3);

    // Same data, different byte layout: the whole file is re-read, nothing is recounted.
    const parsed = JSON.parse(await readFile(target, 'utf8')) as Record<string, unknown>;
    await writeFile(target, `${JSON.stringify(parsed, null, 4)}\n`, 'utf8');
    const second = await adapter.collect();
    expect(nonHealth(second)).toHaveLength(0);

    const sessions = await adapter.listSessions();
    expect(await adapter.getUsage(sessions[0]?.id ?? '')).toMatchObject({ inputTokens: 470, outputTokens: 130 });
  });

  it('skips malformed files and only reports steps added by a rewrite', async () => {
    const home = await makeHome('lmstudio-rewrite');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    const target = await copyConversation(home, 'chat-alpha.conversation.json', ALPHA_FIXTURE);
    await adapter.collect();

    await writeFile(target, await readFile(join(FIXTURES, 'lmstudio', 'garbage.conversation.json'), 'utf8'), 'utf8');
    const broken = await adapter.collect();
    expect(nonHealth(broken)).toHaveLength(0);
    expect(adapter.getDiagnostics().invalidFiles).toBeGreaterThan(0);

    await copyConversation(home, 'chat-alpha.conversation.json', UPDATED_FIXTURE);
    const grown = await adapter.collect();
    const grownUsage = eventsOfType(grown, 'metric.usage');
    expect(grownUsage).toHaveLength(1);
    expect(grownUsage[0]?.payload).toMatchObject({ inputTokens: 10, outputTokens: 5 });
    expect(grownUsage[0]?.payload.usageKey).toMatch(/:3:0:0$/);
    expect(eventsOfType(grown, 'metric.context').map((event) => event.payload.usedTokens)).toEqual([5000]);

    // Truncating back to the earlier document must not recount anything.
    await copyConversation(home, 'chat-alpha.conversation.json', ALPHA_FIXTURE);
    const truncated = await adapter.collect();
    expect(nonHealth(truncated)).toHaveLength(0);
  });

  it('seeds pre-existing conversations so a resumed chat only reports new turns', async () => {
    const home = await makeHome('lmstudio-seed');
    await mkdir(conversationsDir(home), { recursive: true });
    await copyConversation(home, 'chat-alpha.conversation.json', ALPHA_FIXTURE);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);

    expect(nonHealth(await adapter.collect())).toHaveLength(0);
    expect(adapter.getDiagnostics().seededFiles).toBe(1);

    await copyConversation(home, 'chat-alpha.conversation.json', UPDATED_FIXTURE);
    const resumed = await adapter.collect();
    const usage = eventsOfType(resumed, 'metric.usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]?.payload.usageKey).toMatch(/:3:0:0$/);
    expect(eventsOfType(resumed, 'prompt.created')).toHaveLength(0);
    expect(eventsOfType(resumed, 'agent.started')).toHaveLength(1);
  });

  it('keeps chat text out of events and only in the opt-in content buffer', async () => {
    const home = await makeHome('lmstudio-content');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY, captureContent: true });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    await copyConversation(home, 'chat-alpha.conversation.json', ALPHA_FIXTURE);
    const events = await adapter.collect();

    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('Synthetic');
    expect(eventsOfType(events, 'prompt.created')).toHaveLength(1);

    const [session] = await adapter.listSessions();
    const page = await adapter.getMessageHistory(session?.id ?? '', null, 50);
    expect(page.availability).toBe('available');
    expect(page.messages.map((message) => message.kind)).toEqual(['prompt', 'response', 'response']);
    expect(page.messages[0]?.text).toBe('Synthetic LM Studio prompt');
    expect(page.messages[1]?.text).toContain('Synthetic LM Studio answer');
    expect(page.messages[1]?.text).toContain('Synthetic follow-up');

    await adapter.disconnect();

    const disabledHome = await makeHome('lmstudio-no-content');
    await mkdir(conversationsDir(disabledHome), { recursive: true });
    const disabled = makeConnection({ startedAt: BOUNDARY });
    const capturedOff = createLmStudioAdapter({ homeDir: disabledHome, discoveryIntervalMs: 0 });
    await capturedOff.connect(disabled.options);
    await copyConversation(disabledHome, 'chat-alpha.conversation.json', ALPHA_FIXTURE);
    const noContentEvents: readonly AdapterEvent[] = await capturedOff.collect();
    expect(JSON.stringify(noContentEvents)).not.toContain('Synthetic');
    expect(noContentEvents.length).toBeGreaterThan(0);

    const offSessions = await capturedOff.listSessions();
    const denied = await capturedOff.getMessageHistory(offSessions[0]?.id ?? '', null, 50);
    expect(denied).toMatchObject({ messages: [], availability: 'capture_disabled' });
  });

  it('skips documents larger than the configured limit and notes it in diagnostics', async () => {
    const home = await makeHome('lmstudio-oversize');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0, maxFileBytes: 256 });
    await adapter.connect(options);
    await copyConversation(home, 'chat-alpha.conversation.json', ALPHA_FIXTURE);

    const events = await adapter.collect();
    expect(nonHealth(events)).toHaveLength(0);
    expect(adapter.getDiagnostics()).toMatchObject({ oversizeFiles: 1, sessions: 0 });
  });

  it('skips unrecognized message shapes without inventing usage', async () => {
    const home = await makeHome('lmstudio-shapes');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    await copyConversation(home, 'unknown-shapes.conversation.json', 'lmstudio/unknown-shapes.conversation.json');

    const events = await adapter.collect();
    expect(eventsOfType(events, 'metric.usage')).toHaveLength(0);
    expect(eventsOfType(events, 'metric.context')).toHaveLength(0);
    expect(eventsOfType(events, 'prompt.created')).toHaveLength(1);
    expect(eventsOfType(events, 'response.completed')).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain('Synthetic');
  });
});
