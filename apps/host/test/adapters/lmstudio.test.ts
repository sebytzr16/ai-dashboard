import { mkdir, open, readFile, utimes, writeFile } from 'node:fs/promises';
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
      usageMode: 'cumulative', inputTokens: 470, outputTokens: 130, cacheReadTokens: null, cacheWriteTokens: null,
      reasoningTokens: null, model: 'synthetic/model-c', attribution: 'self',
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

  it('baselines a pre-existing conversation at connect and only reports turns added later', async () => {
    const home = await makeHome('lmstudio-seeded-old');
    await mkdir(conversationsDir(home), { recursive: true });
    await copyConversation(home, 'old-chat.conversation.json', 'lmstudio/old-chat.conversation.json');
    const { options } = makeConnection({ startedAt: BOUNDARY, captureContent: true });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    expect(adapter.getDiagnostics().seededFiles).toBe(1);
    expect(nonHealth(await adapter.collect())).toHaveLength(0);

    await copyConversation(home, 'old-chat.conversation.json', 'lmstudio/old-chat-resumed.conversation.json');
    const events = await adapter.collect();
    expect(eventsOfType(events, 'prompt.created')).toHaveLength(1);
    expect(eventsOfType(events, 'response.completed')).toHaveLength(1);
    expect(eventsOfType(events, 'metric.usage')).toHaveLength(1);

    const [session] = await adapter.listSessions();
    const page = await adapter.getMessageHistory(session?.id ?? '', null, 50);
    expect(page.messages.map((message) => message.kind)).toEqual(['prompt', 'response']);
    expect(page.messages[0]?.text).toBe('Synthetic resumed prompt');
  });

  it('only emits turns added after connect when the seed budget skipped an old conversation', async () => {
    const home = await makeHome('lmstudio-unseeded');
    await mkdir(conversationsDir(home), { recursive: true });
    const target = await copyConversation(home, 'old-chat.conversation.json', 'lmstudio/old-chat.conversation.json');
    // Oldest document: the newest-first seed budget (50 files) reaches only the fillers,
    // so the target is read and baselined by the first poll instead.
    const old = new Date('2020-01-01T00:00:00.000Z');
    await utimes(target, old, old);
    for (let index = 0; index < 50; index++) {
      await copyConversation(
        home, `filler-${String(index).padStart(2, '0')}.conversation.json`, 'lmstudio/old-chat.conversation.json',
      );
    }
    const { options } = makeConnection({ startedAt: BOUNDARY, captureContent: true });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    expect(adapter.getDiagnostics().seededFiles).toBe(50);

    expect(nonHealth(await adapter.collect())).toHaveLength(0);

    await copyConversation(home, 'old-chat.conversation.json', 'lmstudio/old-chat-resumed.conversation.json');
    const resumed = await adapter.collect();

    const prompts = eventsOfType(resumed, 'prompt.created');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.payload.messageId).toMatch(/:2$/);
    expect(eventsOfType(resumed, 'response.completed')).toHaveLength(1);
    const usage = eventsOfType(resumed, 'metric.usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]?.payload).toMatchObject({ inputTokens: 5, outputTokens: 3 });
    expect(usage[0]?.payload.usageKey).toMatch(/:3:0:0$/);

    // Historical text stayed baselined: only the resumed turn is in the buffer.
    const [session] = await adapter.listSessions();
    const page = await adapter.getMessageHistory(session?.id ?? '', null, 50);
    expect(page.messages.map((message) => message.kind)).toEqual(['prompt', 'response']);
    expect(page.messages[0]?.text).toBe('Synthetic resumed prompt');
    expect(page.messages[1]?.text).toBe('Synthetic resumed answer');
  });

  it('baselines an old conversation first seen after connect instead of publishing its history', async () => {
    const home = await makeHome('lmstudio-late-old');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY, captureContent: true });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);

    // Created long before the boundary, but its latest message is recent.
    await copyConversation(home, 'old-chat.conversation.json', 'lmstudio/old-chat-resumed.conversation.json');
    const events = await adapter.collect();
    expect(nonHealth(events)).toHaveLength(0);
    expect(await adapter.listSessions()).toHaveLength(0);
  });

  it('never enumerates or opens dot-prefixed paths, including under overridden roots', async () => {
    const root = await makeHome('lmstudio-hidden-root');
    const opened: string[] = [];
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({
      roots: [root],
      discoveryIntervalMs: 0,
      openFn: async (filePath, flags) => {
        opened.push(filePath);
        return open(filePath, flags);
      },
    });
    await adapter.connect(options);
    const visible = await copyFixture(root, 'chat.conversation.json', ALPHA_FIXTURE);
    await copyFixture(root, join('.internal', 'chat-internal.conversation.json'), ALPHA_FIXTURE);
    await copyFixture(root, join('folder', '.cache', 'chat-nested.conversation.json'), ALPHA_FIXTURE);
    const events = await adapter.collect();

    expect(eventsOfType(events, 'metric.usage')).toHaveLength(3);
    expect(await adapter.listSessions()).toHaveLength(1);
    expect(opened.map((filePath) => filePath.toLowerCase())).toEqual([visible.toLowerCase()]);
  });

  it('clamps maxFileBytes to the hard 8 MiB ceiling and never reads the file', async () => {
    const home = await makeHome('lmstudio-clamp');
    await mkdir(conversationsDir(home), { recursive: true });
    await writeFile(join(conversationsDir(home), 'oversize.conversation.json'), 'x'.repeat(8 * 1024 * 1024 + 4096), 'utf8');
    const opened: string[] = [];
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({
      homeDir: home,
      discoveryIntervalMs: 0,
      maxFileBytes: 32 * 1024 * 1024,
      openFn: async (filePath, flags) => {
        opened.push(filePath);
        return open(filePath, flags);
      },
    });
    await adapter.connect(options);
    await adapter.collect();

    expect(adapter.getDiagnostics()).toMatchObject({ oversizeFiles: 1, invalidFiles: 0, sessions: 0 });
    expect(opened).toHaveLength(0);
  });

  it('shares one 16 MiB read budget per poll and continues on later polls', async () => {
    const home = await makeHome('lmstudio-budget');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);

    const base = JSON.parse(
      await readFile(join(FIXTURES, 'lmstudio', 'chat-alpha.conversation.json'), 'utf8'),
    ) as Record<string, unknown>;
    const padded = JSON.stringify({ ...base, name: 'x'.repeat(6 * 1024 * 1024) });
    for (const name of ['pad-1.conversation.json', 'pad-2.conversation.json', 'pad-3.conversation.json']) {
      await writeFile(join(conversationsDir(home), name), padded, 'utf8');
    }

    const first = await adapter.collect();
    // Two ~6 MiB documents fit in 16 MiB; the third is deferred to the next poll.
    expect(eventsOfType(first, 'metric.usage')).toHaveLength(6);
    const second = await adapter.collect();
    expect(eventsOfType(second, 'metric.usage')).toHaveLength(3);
    expect(await adapter.listSessions()).toHaveLength(3);
  });

  it('reports counters the source never reported as unavailable, not zero', async () => {
    const home = await makeHome('lmstudio-partial-usage');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    await writeFile(join(conversationsDir(home), 'partial.conversation.json'), JSON.stringify({
      name: 'Synthetic partial usage',
      createdAt: 1794200000000,
      userLastMessagedAt: 1794200100000,
      assistantLastMessagedAt: 1794200200000,
      messages: [
        {
          currentlySelected: 0,
          versions: [{
            type: 'multiStep',
            role: 'assistant',
            steps: [{
              type: 'contentBlock',
              content: 'Synthetic partial answer',
              genInfo: { identifier: 'synthetic/model-p', stats: { predictedTokensCount: 7 } },
            }],
          }],
        },
      ],
    }), 'utf8');

    expect(eventsOfType(await adapter.collect(), 'metric.usage')).toHaveLength(1);
    const [session] = await adapter.listSessions();
    const usage = await adapter.getUsage(session?.id ?? '');
    expect(usage).toMatchObject({
      inputTokens: null, outputTokens: 7, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null,
    });
  });

  it('derives every id from opaque digests, never from source names', async () => {
    const home = await makeHome('lmstudio-ids');
    await mkdir(conversationsDir(home), { recursive: true });
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createLmStudioAdapter({ homeDir: home, discoveryIntervalMs: 0 });
    await adapter.connect(options);
    await copyConversation(home, 'chat-alpha.conversation.json', ALPHA_FIXTURE);
    const events = await adapter.collect();

    const status = eventsOfType(events, 'agent.status')[0];
    expect(status?.eventId).toMatch(/^agent:lmstudio:conn-test:[0-9a-f]{16}:model:[0-9a-f]{16}$/);
    for (const event of nonHealth(events)) {
      expect(event.eventId).not.toContain('chat-alpha');
      expect(event.eventId).not.toContain('synthetic/model');
      expect(event.source.sourceSessionId).toMatch(/^[0-9a-f]{16}$/);
      expect(JSON.stringify({ runtimeSessionId: event.runtimeSessionId, agentId: event.agentId })).not.toContain('alpha');
    }
    const [session] = await adapter.listSessions();
    expect(session?.id).toMatch(/^lmstudio:conn-test:[0-9a-f]{16}$/);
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
