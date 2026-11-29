import { createHash } from 'node:crypto';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AdapterEvent } from '@aidash/contracts';
import {
  createClineAdapter, createKiloAdapter, createRooAdapter, type ClineAdapterOptions,
} from '../../src/adapters/cline/index.js';
import { clineRoots, kiloRoots, rooRoots } from '../../src/adapters/cline/paths.js';
import {
  cleanupTempDirs, copyFixture, eventsOfType, FIXTURES, makeConnection, makeHome,
} from './support.js';

afterAll(cleanupTempDirs);

const TASK_ID = 'task-alpha';
const TASK_HASH = taskHash(TASK_ID);
const RUNTIME_ID = `cline:conn-test:${TASK_HASH}`;
const BOUNDARY = '2026-11-28T09:59:00.000Z';
const CLINE_TASKS = 'appdata/Code/User/globalStorage/saoudrizwan.claude-dev/tasks';
const ROO_TASKS = 'appdata/Code/User/globalStorage/rooveterinaryinc.roo-cline/tasks';

/** Mirrors the adapter's opaque id derivation. */
function taskHash(taskId: string): string {
  return createHash('sha256').update(taskId).digest('hex').slice(0, 16);
}

const PROMPT_MARKER = 'Synthetic prompt text alpha';
const REQUEST_MARKER = 'SYNTHETIC REQUEST BODY alpha';
const TOOL_MARKER = 'SYNTHETIC TOOL OUTPUT gamma';
const ERROR_MARKER = 'SYNTHETIC ERROR DETAIL alpha';
const FAILURE_MARKER = 'SYNTHETIC FAILURE DETAIL beta';
const GARBAGE_MARKER = 'SYNTHETIC GARBAGE text';
const FILE_MARKER = '/synthetic/secret-file-alpha.ts';

function optionsFor(home: string): ClineAdapterOptions {
  return {
    homeDir: home,
    appData: join(home, 'appdata'),
    env: {},
    platform: 'win32',
    discoveryIntervalMs: 0,
  };
}

async function installTask(home: string, tasksRelative = CLINE_TASKS): Promise<string> {
  const relative = `${tasksRelative}/${TASK_ID}`;
  await copyFixture(home, `${relative}/ui_messages.json`, 'cline/task-alpha/ui_messages.json');
  await copyFixture(home, `${relative}/task_metadata.json`, 'cline/task-alpha/task_metadata.json');
  return join(home, relative, 'ui_messages.json');
}

async function fixtureRows(): Promise<Record<string, unknown>[]> {
  return JSON.parse(await readFile(join(FIXTURES, 'cline/task-alpha/ui_messages.json'), 'utf8')) as Record<string, unknown>[];
}

describe('ClineAdapter', () => {
  it('detects an installed task directory only when one root exists', async () => {
    const home = await makeHome('cline-detect');
    const adapter = createClineAdapter(optionsFor(home));
    const controller = new AbortController();

    await expect(adapter.detect(controller.signal)).resolves.toMatchObject({ detected: false });

    await installTask(home);
    await expect(adapter.detect(new AbortController().signal)).resolves.toMatchObject({ detected: true, permissionRequired: false });
  });

  it('backfills delta usage, the model id and the task session without prompt content', async () => {
    const home = await makeHome('cline-usage');
    await installTask(home);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClineAdapter(optionsFor(home));

    await adapter.connect(options);
    const events = await adapter.collect();

    const usage = eventsOfType(events, 'metric.usage');
    expect(usage).toHaveLength(2);
    expect(usage[0]?.payload).toMatchObject({
      usageMode: 'delta',
      inputTokens: 120,
      outputTokens: 30,
      cacheReadTokens: 5,
      cacheWriteTokens: 10,
      reasoningTokens: null,
      usageKey: `${TASK_HASH}:1795860001000`,
      model: 'synthetic-model-1',
    });
    expect(usage[0]?.quality).toBe('estimated');
    expect(usage[1]?.payload).toMatchObject({ inputTokens: 50, outputTokens: 20, usageKey: `${TASK_HASH}:1795860002500` });

    const started = eventsOfType(events, 'agent.started');
    expect(started).toHaveLength(1);
    expect(started[0]?.payload).toMatchObject({ status: 'active', name: 'Cline', model: 'synthetic-model-1' });
    expect(eventsOfType(events, 'prompt.created')).toHaveLength(1);
    expect(eventsOfType(events, 'response.completed')).toHaveLength(2);
    const health = eventsOfType(events, 'adapter.health');
    expect(health).toHaveLength(2);
    expect(health.map((event) => event.payload.reason)).toEqual([
      'Cline reported a request error',
      'Cline reported a request error',
    ]);
    for (const event of events) expect(event.containsSensitiveContent).toBe(false);

    const sessions = await adapter.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      id: RUNTIME_ID,
      sourceSessionId: TASK_HASH,
      startedAt: '2026-11-28T10:00:00.000Z',
      lastObservedAt: '2026-11-28T10:00:06.000Z',
    });
    expect(sessions[0]?.projectId).toBeUndefined();

    await expect(adapter.getUsage(RUNTIME_ID)).resolves.toMatchObject({
      usageMode: 'cumulative',
      inputTokens: 170,
      outputTokens: 50,
      cacheReadTokens: 7,
      cacheWriteTokens: 11,
      // The task format never reports reasoning counters: unknown, not zero.
      reasoningTokens: null,
      usageKey: RUNTIME_ID,
      model: 'synthetic-model-1',
    });

    expect(adapter.getCapabilities()).toMatchObject({
      sessions: true, messageContents: true, messageMetadata: true, tokenTotals: true, status: true,
      toolCalls: false, subagents: false, contextCapacity: false, quota: false, costs: false,
    });
    expect(adapter.getDiagnostics()).toMatchObject({
      tasks: 1, invalidFiles: 0, oversizeFiles: 0, readFailures: 0, outOfBoundaryMessages: 0,
      costedRequests: 2, reportedCostUsd: 0.0052,
    });
  });

  it('never ingests rows older than the WorkSession boundary and discovers new tasks', async () => {
    const home = await makeHome('cline-boundary');
    await installTask(home);
    const { options } = makeConnection({ startedAt: '2026-11-28T10:00:08.000Z' });
    const adapter = createClineAdapter(optionsFor(home));
    await adapter.connect(options);

    await expect(adapter.collect()).resolves.toHaveLength(0);
    expect(adapter.getDiagnostics().outOfBoundaryMessages).toBeGreaterThan(0);
    await expect(adapter.getUsage(RUNTIME_ID)).resolves.toBeNull();
    expect(await adapter.listSessions()).toHaveLength(0);

    const taskDir = join(home, CLINE_TASKS, 'task-beta');
    await mkdir(taskDir, { recursive: true });
    await writeFile(
      join(taskDir, 'ui_messages.json'),
      JSON.stringify([{
        ts: 1795860300000,
        type: 'say',
        say: 'api_req_started',
        text: JSON.stringify({ tokensIn: 1, tokensOut: 1, cacheWrites: 0, cacheReads: 0 }),
      }]),
      'utf8',
    );

    const events = await adapter.collect();
    const usage = eventsOfType(events, 'metric.usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]?.payload.usageKey).toBe(`${taskHash('task-beta')}:1795860300000`);
    // No tool-reported cost on this row: token counters stay exact.
    expect(usage[0]?.quality).toBe('exact');
    expect(eventsOfType(events, 'agent.started')).toHaveLength(1);
  });

  it('re-polling and a rewrite never double count usage', async () => {
    const home = await makeHome('cline-idempotent');
    const file = await installTask(home);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClineAdapter(optionsFor(home));
    await adapter.connect(options);

    expect(eventsOfType(await adapter.collect(), 'metric.usage')).toHaveLength(2);
    await expect(adapter.collect()).resolves.toHaveLength(0);

    const rows = await fixtureRows();
    await writeFile(file, JSON.stringify(rows.slice(0, 3)), 'utf8');
    await expect(adapter.collect()).resolves.toHaveLength(0);

    const added: Record<string, unknown> = {
      ts: 1795860009000,
      type: 'say',
      say: 'api_req_started',
      text: JSON.stringify({ tokensIn: 10, tokensOut: 5, cacheWrites: 0, cacheReads: 0 }),
    };
    await writeFile(file, JSON.stringify([...rows.slice(0, 3), added]), 'utf8');
    const resumed = await adapter.collect();
    const usage = eventsOfType(resumed, 'metric.usage');
    expect(usage).toHaveLength(1);
    expect(usage[0]?.payload.usageKey).toBe(`${TASK_HASH}:1795860009000`);

    await expect(adapter.getUsage(RUNTIME_ID)).resolves.toMatchObject({
      inputTokens: 180, outputTokens: 55, cacheReadTokens: 7, cacheWriteTokens: 11,
    });
  });

  it('reports only rows added after the boundary in a task that existed before connect', async () => {
    const home = await makeHome('cline-grown');
    const file = await installTask(home);
    const { options } = makeConnection({ startedAt: '2026-11-28T10:00:07.000Z' });
    const adapter = createClineAdapter(optionsFor(home));
    await adapter.connect(options);

    // Every fixture row predates the boundary, so the pre-existing task emits nothing.
    await expect(adapter.collect()).resolves.toHaveLength(0);
    expect(adapter.getDiagnostics().outOfBoundaryMessages).toBeGreaterThan(0);
    await expect(adapter.getUsage(RUNTIME_ID)).resolves.toBeNull();

    const rows = await fixtureRows();
    const appended: Record<string, unknown> = {
      ts: 1795860008000, type: 'say', say: 'task', text: 'Synthetic prompt text delta',
    };
    await writeFile(file, JSON.stringify([...rows, appended]), 'utf8');

    const events = await adapter.collect();
    expect(eventsOfType(events, 'prompt.created')).toHaveLength(1);
    expect(eventsOfType(events, 'response.completed')).toHaveLength(0);
    expect(eventsOfType(events, 'metric.usage')).toHaveLength(0);
    expect(eventsOfType(events, 'agent.started')).toHaveLength(1);
    expect(eventsOfType(events, 'prompt.created')[0]?.sourceTimestamp).toBe('2026-11-28T10:00:08.000Z');
    expect(await adapter.listSessions()).toMatchObject([{
      id: RUNTIME_ID,
      startedAt: '2026-11-28T10:00:08.000Z',
      lastObservedAt: '2026-11-28T10:00:08.000Z',
    }]);
  });

  it('derives opaque session, agent and usage ids instead of the task directory name', async () => {
    const home = await makeHome('cline-opaque');
    await installTask(home);
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClineAdapter(optionsFor(home));
    await adapter.connect(options);
    const events = await adapter.collect();

    const sessions = await adapter.listSessions();
    expect(sessions[0]?.id).toBe(RUNTIME_ID);
    expect(sessions[0]?.sourceSessionId).toBe(TASK_HASH);
    expect(sessions[0]?.agentIds).toEqual([RUNTIME_ID]);
    for (const event of eventsOfType(events, 'metric.usage')) {
      expect(event.payload.usageKey).toMatch(/^[0-9a-f]{16}:\d+$/);
    }
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(TASK_ID);
    expect(JSON.stringify(sessions)).not.toContain(TASK_ID);
  });

  it('leaves counters the source never reported unknown instead of zero', async () => {
    const home = await makeHome('cline-observed');
    const tasksRoot = join(home, CLINE_TASKS);
    await mkdir(join(tasksRoot, 'task-uncached'), { recursive: true });
    await writeFile(
      join(tasksRoot, 'task-uncached', 'ui_messages.json'),
      JSON.stringify([{
        ts: 1795860005000,
        type: 'say',
        say: 'api_req_started',
        text: JSON.stringify({ tokensIn: 7, tokensOut: 3 }),
      }]),
      'utf8',
    );

    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClineAdapter(optionsFor(home));
    await adapter.connect(options);
    expect(eventsOfType(await adapter.collect(), 'metric.usage')).toHaveLength(1);

    await expect(adapter.getUsage(`cline:conn-test:${taskHash('task-uncached')}`)).resolves.toMatchObject({
      inputTokens: 7,
      outputTokens: 3,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
    });
  });

  it('never asks for more bytes than the remaining read allowance', async () => {
    const home = await makeHome('cline-read-cap');
    await installTask(home);
    const metadataPath = join(home, CLINE_TASKS, TASK_ID, 'task_metadata.json');
    // Exactly at the 1 MiB metadata ceiling: the old chunk read overshot it by a full chunk.
    await writeFile(metadataPath, 'x'.repeat(1024 * 1024), 'utf8');

    const requested: number[] = [];
    const openFn = async (filePath: string, flags: 'r'): Promise<FileHandle> => {
      const handle = await open(filePath, flags);
      if (!filePath.endsWith('task_metadata.json')) return handle;
      return {
        read: (buffer: Buffer, offset: number, length: number, position: number | null) => {
          requested.push(length);
          return handle.read(buffer, offset, length, position);
        },
        stat: (opts?: { bigint?: boolean }) => handle.stat(opts as { bigint: true }),
        close: () => handle.close(),
      } as unknown as FileHandle;
    };
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClineAdapter({ ...optionsFor(home), chunkBytes: 256 * 1024, openFn });
    await adapter.connect(options);
    await adapter.collect();

    expect(requested.length).toBeGreaterThan(0);
    expect(requested.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(1024 * 1024 + 1);
    expect(adapter.getDiagnostics().readFailures).toBe(0);
  });

  it('reads one 16 MiB poll budget and continues with the remaining tasks next poll', async () => {
    const home = await makeHome('cline-poll-budget');
    const tasksRoot = join(home, CLINE_TASKS);
    const padding = 'x'.repeat(5 * 1024 * 1024 + 512 * 1024);
    for (const [index, taskId] of ['task-a', 'task-b', 'task-c'].entries()) {
      await mkdir(join(tasksRoot, taskId), { recursive: true });
      await writeFile(
        join(tasksRoot, taskId, 'ui_messages.json'),
        JSON.stringify([{ ts: 1795860010000 + index, type: 'say', say: 'task', text: padding }]),
        'utf8',
      );
    }

    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClineAdapter(optionsFor(home));
    await adapter.connect(options);

    const first = await adapter.collect();
    expect(eventsOfType(first, 'prompt.created')).toHaveLength(2);
    expect(adapter.getDiagnostics().tasks).toBe(3);

    const second = await adapter.collect();
    expect(eventsOfType(second, 'prompt.created')).toHaveLength(1);
    expect(eventsOfType(second, 'agent.started')).toHaveLength(1);
  });

  it('caps discovery at 200 task directories while streaming the listing', async () => {
    const home = await makeHome('cline-listing');
    const tasksRoot = join(home, CLINE_TASKS);
    for (let index = 0; index < 205; index++) {
      await mkdir(join(tasksRoot, `task-${String(index).padStart(3, '0')}`), { recursive: true });
    }

    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClineAdapter(optionsFor(home));
    await adapter.connect(options);
    await adapter.collect();

    expect(adapter.getDiagnostics()).toMatchObject({ tasks: 200, readFailures: 0 });
  });

  it('skips garbage and oversize JSON without emitting events', async () => {
    const home = await makeHome('cline-bad');
    const tasksRoot = join(home, CLINE_TASKS);
    await mkdir(join(tasksRoot, 'task-garbage'), { recursive: true });
    await writeFile(join(tasksRoot, 'task-garbage', 'ui_messages.json'), 'this is not json', 'utf8');
    await mkdir(join(tasksRoot, 'task-oversize'), { recursive: true });
    await writeFile(join(tasksRoot, 'task-oversize', 'ui_messages.json'), 'x'.repeat(8 * 1024 * 1024 + 1), 'utf8');

    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClineAdapter(optionsFor(home));
    await adapter.connect(options);

    await expect(adapter.collect()).resolves.toHaveLength(0);
    expect(adapter.getDiagnostics()).toMatchObject({ invalidFiles: 1, oversizeFiles: 1 });
  });

  it('captureContent off keeps prompts, request blobs, tool text and secrets out of every event', async () => {
    const home = await makeHome('cline-privacy');
    await installTask(home);
    const taskDir = join(home, CLINE_TASKS, TASK_ID);
    await writeFile(join(taskDir, 'api_conversation_history.json'), 'SYNTHETIC HISTORY alpha', 'utf8');
    await writeFile(join(taskDir, 'settings.json'), '{"apiKey":"SYNTHETIC SETTING SECRET"}', 'utf8');

    const opened: string[] = [];
    const openFn = async (filePath: string, flags: 'r'): Promise<FileHandle> => {
      opened.push(filePath);
      return open(filePath, flags);
    };
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const adapter = createClineAdapter({ ...optionsFor(home), openFn });
    await adapter.connect(options);
    const events: readonly AdapterEvent[] = await adapter.collect();

    expect(eventsOfType(events, 'metric.usage')).toHaveLength(2);
    const serialized = JSON.stringify(events);
    for (const marker of [
      PROMPT_MARKER, REQUEST_MARKER, TOOL_MARKER, ERROR_MARKER, FAILURE_MARKER, GARBAGE_MARKER,
      FILE_MARKER, 'SYNTHETIC HISTORY alpha', 'SYNTHETIC SETTING SECRET',
    ]) {
      expect(serialized).not.toContain(marker);
    }
    expect(opened.every((path) => !path.endsWith('api_conversation_history.json') && !path.endsWith('settings.json'))).toBe(true);
    expect(opened.some((path) => path.endsWith('ui_messages.json'))).toBe(true);

    await expect(adapter.getMessageHistory(RUNTIME_ID, null, 50)).resolves.toMatchObject({
      messages: [], availability: 'capture_disabled',
    });
  });

  it('captureContent on serves only prompts and responses from the bounded buffer', async () => {
    const home = await makeHome('cline-content');
    await installTask(home);
    const { options } = makeConnection({ startedAt: BOUNDARY, captureContent: true });
    const adapter = createClineAdapter(optionsFor(home));
    await adapter.connect(options);
    const events = await adapter.collect();

    const page = await adapter.getMessageHistory(RUNTIME_ID, null, 50);
    expect(page.availability).toBe('available');
    expect(page.messages.map((message) => message.kind)).toEqual(['prompt', 'response', 'response']);
    expect(page.messages[0]?.text).toContain(PROMPT_MARKER);
    expect(page.messages[1]?.text).toContain('Synthetic answer part one');
    expect(page.messages[2]?.text).toContain('Synthetic answer part two');

    const history = JSON.stringify(page);
    expect(history).not.toContain(REQUEST_MARKER);
    expect(history).not.toContain(TOOL_MARKER);
    expect(JSON.stringify(events)).not.toContain(PROMPT_MARKER);
  });

  it('serves Roo Code and Kilo Code from the same task format', async () => {
    const home = await makeHome('cline-siblings');
    await copyFixture(home, `${ROO_TASKS}/task-roo/ui_messages.json`, 'cline/task-alpha/ui_messages.json');
    const { options } = makeConnection({ startedAt: BOUNDARY });
    const roo = createRooAdapter(optionsFor(home));
    expect(roo.id).toBe('roo');
    expect(roo.name).toBe('Roo Code');
    await roo.connect(options);
    const events = await roo.collect();
    expect(eventsOfType(events, 'metric.usage')).toHaveLength(2);
    expect(eventsOfType(events, 'agent.started')[0]?.payload).toMatchObject({ name: 'Roo Code' });
    expect((await roo.listSessions())[0]?.id).toBe(`roo:conn-test:${taskHash('task-roo')}`);

    const kilo = createKiloAdapter(optionsFor(home));
    expect(kilo.id).toBe('kilo');
    expect(kilo.name).toBe('Kilo Code');
    await expect(kilo.detect(new AbortController().signal)).resolves.toMatchObject({ detected: false });
  });

  it('resolves candidate roots for win32, darwin and linux and only Cline has a CLI root', async () => {
    const home = await makeHome('cline-roots');
    const win = { home, appData: join(home, 'appdata'), env: {}, platform: 'win32' as const };
    expect(clineRoots(win)).toContain(join(home, 'appdata', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'tasks'));
    expect(clineRoots(win)).toContain(join(home, '.cline', 'data', 'tasks'));
    expect(rooRoots(win)).toContain(join(home, 'appdata', 'Cursor', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'tasks'));
    expect(rooRoots(win)).not.toContain(join(home, '.cline', 'data', 'tasks'));
    expect(kiloRoots(win)).toContain(join(home, 'appdata', 'Code - Insiders', 'User', 'globalStorage', 'kilocode.kilo-code', 'tasks'));

    const linux = rooRoots({ home, env: { XDG_CONFIG_HOME: join(home, 'xdg') }, platform: 'linux' });
    expect(linux[0]).toBe(join(home, 'xdg', 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'tasks'));
    const darwin = kiloRoots({ home, env: {}, platform: 'darwin' });
    expect(darwin[0]).toBe(join(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage', 'kilocode.kilo-code', 'tasks'));
  });
});
