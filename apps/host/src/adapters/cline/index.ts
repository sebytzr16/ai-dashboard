import { createHash } from 'node:crypto';
import { lstatSync, opendirSync, realpathSync } from 'node:fs';
import type { Dirent, Dir, Stats } from 'node:fs';
import { basename, join } from 'node:path';
import { CAPABILITY_KEYS } from '@aidash/contracts';
import type {
  Adapter, AdapterBackfill, AdapterCapabilities, AdapterDetection, AdapterEvent, AdapterHealthPayload,
  ConnectionOptions, ConversationPage, EventPayloads, EventType, Id, RuntimeSession, Timestamp, UsagePayload,
} from '@aidash/contracts';
import {
  BoundedContentBuffer, BoundedIdSet, REPORTED_PROVENANCE, addUsage, contentFingerprint, makeEvent,
  type EventContext, type EventDetails, type UsageTotals,
} from '../shared/eventSupport.js';
import { DEFAULT_READ_CHUNK_BYTES } from '../shared/incrementalJsonl.js';
import { PathDeniedError, PathGuard } from '../shared/pathGuard.js';
import type { PassiveAdapterOptions } from '../shared/passiveOptions.js';
import { PollScheduler } from '../shared/pollScheduler.js';
import {
  SUPPORTED_CLINE_VERSIONS, TASK_METADATA_FILE, UI_MESSAGES_FILE, parseClineTaskMetadata, parseClineUiMessages,
  type ClineTaskMessage,
} from './parse.js';
import { clineRoots, kiloRoots, rooRoots, type AdapterPathOptions } from './paths.js';

const MAX_TASK_DIRS = 200;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_METADATA_BYTES = 1024 * 1024;
/** Total source bytes one poll may read, so many changed tasks cannot stall the host. */
const MAX_POLL_BYTES = 16 * 1024 * 1024;
const MAX_LISTED_SESSIONS = 128;
const MAX_SESSIONS = 256;
const MAX_CONTENT_TASKS = 32;
const MAX_MESSAGE_TEXT = 16_384;

interface TaskState {
  runtimeSessionId: Id;
  sourceSessionId: string;
  taskDir: string;
  agentId: Id;
  name: string;
  model: string | null;
  announcedModel: string | null;
  startedAt: Timestamp | null;
  lastObservedAt: Timestamp | null;
}

interface TaskFileState {
  uiMtimeMs: number;
  uiSize: number;
  uiOversize: boolean;
  metaMtimeMs: number;
  metaSize: number;
  metaLoaded: boolean;
  model: string | null;
}

/** Byte allowance shared by every task read in one poll. */
interface PollBudget {
  remainingBytes: number;
}

/** Which token counters the source actually reported for a task. */
interface UsageObserved {
  inputTokens: boolean;
  outputTokens: boolean;
  cacheReadTokens: boolean;
  cacheWriteTokens: boolean;
}

export interface ClineAdapterConfig {
  id: Id;
  name: string;
  roots: readonly string[];
}

/** PassiveAdapterOptions plus the path overrides needed for hermetic tests. */
export interface ClineAdapterOptions extends PassiveAdapterOptions {
  appData?: string | null;
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

/** Opaque, stable identity for a task directory name; the raw name never leaves here. */
function opaqueTaskId(taskId: string): string {
  return createHash('sha256').update(taskId).digest('hex').slice(0, 16);
}

function resolveRealPath(pathValue: string): string | null {
  try {
    return realpathSync(pathValue);
  } catch {
    return null;
  }
}

/** Opens a directory for streaming; a missing or unreadable root is simply absent. */
function openDirectory(root: string): Dir | null {
  try {
    return opendirSync(root);
  } catch {
    return null;
  }
}

/** Reads the next streamed entry; a vanished directory ends the listing. */
function nextDirectoryEntry(directory: Dir): Dirent | null {
  try {
    return directory.readSync();
  } catch {
    return null;
  }
}

/**
 * True when a listed directory is a link, a junction or another reparse point,
 * so it is never treated as (or descended into as) a task directory.
 */
function isLinkedDirectory(taskDir: string, expectedRealPath: string | null): boolean {
  try {
    if (lstatSync(taskDir).isSymbolicLink()) return true;
  } catch {
    return true; // Vanished or unreadable between listing and inspection.
  }
  if (process.platform !== 'win32' || expectedRealPath === null) return false;
  const realPath = resolveRealPath(taskDir);
  return realPath === null || realPath.toLowerCase() !== expectedRealPath.toLowerCase();
}

function pathOptions(options: ClineAdapterOptions): AdapterPathOptions {
  return {
    ...(options.homeDir !== undefined ? { home: options.homeDir } : {}),
    ...(options.appData !== undefined ? { appData: options.appData } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.platform !== undefined ? { platform: options.platform } : {}),
  };
}

function contentKind(message: ClineTaskMessage): 'prompt' | 'response' | null {
  if (message.type === 'say' && (message.say === 'task' || message.say === 'user_feedback')) return 'prompt';
  if (message.type === 'say' && (message.say === 'text' || message.say === 'completion_result')) return 'response';
  if (message.type === 'ask' && (message.ask === 'completion_result' || message.ask === 'followup')) return 'response';
  return null;
}

function isRequestError(message: ClineTaskMessage): boolean {
  return message.type === 'say' && (message.say === 'error' || message.say === 'api_req_failed');
}

/**
 * Passive read-only adapter for the Cline task format used by Cline, Roo Code
 * and Kilo Code (and the Cline CLI for the Cline variant).
 *
 * Per task it reads only `ui_messages.json` and, when present, the model ids in
 * `task_metadata.json`. `api_conversation_history.json`, settings, secrets and
 * checkpoints are never opened: the PathGuard allowlist is limited to task
 * directories and only these two file names are requested. Whole-file JSON is
 * re-read only when mtime or size changed and never above 8 MiB.
 *
 * Events are metadata only. Prompt/response text lives solely in a bounded
 * per-task RAM buffer served through getMessageHistory when captureContent is
 * enabled; the `request` blob inside api_req_started rows is never used.
 *
 * Usage rows are deltas keyed `${taskHash}:${ts}`, so a reseed after a rewrite
 * cannot double count. Task start is the first in-boundary timestamp and
 * activity is the last one. Session, agent, message and usage ids carry a
 * digest of the task directory name, never the name itself.
 */
export class ClineAdapter implements Adapter {
  readonly id: Id;
  readonly name: string;
  readonly supportedVersions: readonly string[] = SUPPORTED_CLINE_VERSIONS;

  private readonly roots: readonly string[];
  private readonly discoveryIntervalMs: number;
  private readonly chunkBytes: number;
  private readonly guard: PathGuard;
  private readonly taskDirs = new Set<string>();
  private readonly taskFiles = new Map<string, TaskFileState>();
  private readonly sessions = new Map<Id, TaskState>();
  private readonly usageTotals = new Map<Id, UsageTotals>();
  private readonly usageObserved = new Map<Id, UsageObserved>();
  private readonly contentByAgent = new Map<Id, BoundedContentBuffer>();
  private readonly seenEvents = new BoundedIdSet(20_000);
  private readonly seenUsage = new BoundedIdSet(20_000);
  private readonly seenContent = new BoundedIdSet(5000);
  private connection: ConnectionOptions | null = null;
  private health: AdapterHealthPayload = { status: 'disconnected', lastEventAt: null };
  private sourceVersion: string | null = null;
  private boundaryMs = Number.NaN;
  private lastDiscoveryAt = 0;
  private outOfBoundaryMessages = 0;
  private invalidFiles = 0;
  private oversizeFiles = 0;
  private readFailures = 0;
  private costedRequests = 0;
  private reportedCostUsd = 0;

  constructor(config: ClineAdapterConfig, options: ClineAdapterOptions = {}) {
    this.id = config.id;
    this.name = config.name;
    this.roots = [...new Set(config.roots)];
    this.discoveryIntervalMs = Math.max(0, options.discoveryIntervalMs ?? 5000);
    this.chunkBytes = Math.max(1, options.chunkBytes ?? DEFAULT_READ_CHUNK_BYTES);
    this.guard = new PathGuard({
      roots: this.roots,
      ...(options.openFn ? { openFn: options.openFn } : {}),
    });
  }

  async detect(signal: AbortSignal): Promise<AdapterDetection> {
    if (signal.aborted) return { detected: false, sourceVersion: null, permissionRequired: false, reason: 'Aborted' };
    for (const root of this.roots) {
      try {
        const info = await this.guard.statPath(root);
        if (info.isDirectory()) {
          return { detected: true, sourceVersion: this.sourceVersion, permissionRequired: false };
        }
      } catch {
        // A missing candidate root is not a failure; the next editor may exist.
      }
    }
    return {
      detected: false,
      sourceVersion: null,
      permissionRequired: false,
      reason: `${this.name} task directory not found or not readable`,
    };
  }

  async connect(options: ConnectionOptions): Promise<void> {
    if (this.connection && !this.connection.signal.aborted) throw new Error(`${this.name} adapter is already connected`);
    await this.disconnect();
    this.connection = options;
    this.boundaryMs = Date.parse(options.boundary.startedAt);
    this.health = { status: 'connecting', lastEventAt: null };
    await this.refreshTasks();
    this.lastDiscoveryAt = Date.now();
    this.health = this.taskDirs.size > 0
      ? { status: 'healthy', lastEventAt: null }
      : { status: 'degraded', lastEventAt: null, reason: `No readable ${this.name} task directories found` };
  }

  async disconnect(): Promise<void> {
    this.connection = null;
    this.taskDirs.clear();
    this.taskFiles.clear();
    this.sessions.clear();
    this.usageTotals.clear();
    this.usageObserved.clear();
    this.purgeContent();
    this.seenEvents.clear();
    this.seenUsage.clear();
    this.seenContent.clear();
    this.sourceVersion = null;
    this.boundaryMs = Number.NaN;
    this.outOfBoundaryMessages = 0;
    this.invalidFiles = 0;
    this.oversizeFiles = 0;
    this.readFailures = 0;
    this.costedRequests = 0;
    this.reportedCostUsd = 0;
    this.health = { status: 'disconnected', lastEventAt: null };
  }

  async listSessions(): Promise<readonly RuntimeSession[]> {
    const connection = this.connection;
    if (!connection) return [];
    const result: RuntimeSession[] = [];
    for (const state of this.sessions.values()) {
      if (result.length >= MAX_LISTED_SESSIONS) break;
      result.push({
        id: state.runtimeSessionId,
        workSessionId: connection.workSessionId,
        connectionId: connection.connectionId,
        sourceSessionId: state.sourceSessionId,
        agentIds: [state.agentId],
        ...(state.startedAt ? { startedAt: state.startedAt } : {}),
        lastObservedAt: state.lastObservedAt,
      });
    }
    return result;
  }

  async backfill(_sinceCursor: string | null, _limit: number): Promise<AdapterBackfill> {
    // Passive whole-file observer: no historical backfill is claimed.
    return { events: [], nextCursor: null, hasMore: false };
  }

  async subscribe(onEvent: (event: AdapterEvent) => void): Promise<() => void> {
    const connection = this.connection;
    if (!connection || connection.signal.aborted) throw new Error(`${this.name} adapter is not connected`);
    const scheduler = new PollScheduler();
    return scheduler.start(async () => {
      const events = await this.collect();
      for (const event of events) {
        try {
          onEvent(event);
        } catch {
          // A consumer failure must never break observation of the coding tool.
        }
      }
      return events.length > 0 ? 'changed' : 'unchanged';
    }, connection.signal);
  }

  getCapabilities(): AdapterCapabilities {
    const supported = new Set<string>(['sessions', 'messageContents', 'messageMetadata', 'tokenTotals', 'status']);
    return Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, supported.has(key)])) as AdapterCapabilities;
  }

  getHealth(): AdapterHealthPayload {
    return { ...this.health };
  }

  async getMessageHistory(runtimeSessionId: Id, cursor: string | null, limit: number): Promise<ConversationPage> {
    if (!this.connection?.captureContent) return { messages: [], nextCursor: null, availability: 'capture_disabled' };
    const buffer = this.contentByAgent.get(runtimeSessionId);
    if (!buffer) return { messages: [], nextCursor: null, availability: 'available' };
    return buffer.page(cursor, limit);
  }

  async getUsage(runtimeSessionId: Id): Promise<UsagePayload | null> {
    const totals = this.usageTotals.get(runtimeSessionId);
    if (!totals) return null;
    const observed = this.usageObserved.get(runtimeSessionId);
    const state = this.sessions.get(runtimeSessionId);
    return {
      usageMode: 'cumulative',
      // A counter the source never reported stays unknown, never a zero.
      inputTokens: observed?.inputTokens ? totals.inputTokens : null,
      outputTokens: observed?.outputTokens ? totals.outputTokens : null,
      cacheReadTokens: observed?.cacheReadTokens ? totals.cacheReadTokens : null,
      cacheWriteTokens: observed?.cacheWriteTokens ? totals.cacheWriteTokens : null,
      // The task format reports no reasoning counters.
      reasoningTokens: null,
      usageKey: runtimeSessionId,
      attribution: 'self',
      ...(state?.model ? { model: state.model } : {}),
    };
  }

  /** Runs one bounded poll. Public for deterministic tests and the supervisor's wiring. */
  async collect(): Promise<readonly AdapterEvent[]> {
    const connection = this.connection;
    if (!connection || connection.signal.aborted) return [];
    const events: AdapterEvent[] = [];

    try {
      const now = Date.now();
      if (now - this.lastDiscoveryAt >= this.discoveryIntervalMs) {
        this.lastDiscoveryAt = now;
        await this.refreshTasks(events);
      }
      if (this.taskDirs.size === 0) {
        this.pushHealth(events, 'degraded', `No readable ${this.name} task directories found`);
      }
      const taskDirs = [...this.taskDirs].sort((left, right) => left.localeCompare(right));
      const budget: PollBudget = { remainingBytes: MAX_POLL_BYTES };
      for (const taskDir of taskDirs) {
        if (connection.signal.aborted) break;
        await this.processTask(taskDir, events, budget);
      }
    } catch (error) {
      this.noteReadFailure(error, events);
    }

    if (events.some((event) => event.type !== 'adapter.health')) {
      this.health = { status: 'healthy', lastEventAt: events.at(-1)?.sourceTimestamp ?? new Date().toISOString() };
    }
    return events;
  }

  private async refreshTasks(events?: AdapterEvent[]): Promise<void> {
    try {
      const discovered = this.discoverTaskDirs();
      if (discovered === null) return; // No candidate root was readable; keep the last known set.
      this.taskDirs.clear();
      for (const taskDir of discovered) this.taskDirs.add(taskDir);
      this.pruneMissingTasks();
    } catch (error) {
      this.noteReadFailure(error, events);
    }
  }

  /** Bounded discovery: streams the listing and stops at MAX_TASK_DIRS non-link task directories. */
  private discoverTaskDirs(): Set<string> | null {
    const dirs = new Set<string>();
    let readableRoots = 0;
    for (const root of this.roots) {
      if (dirs.size >= MAX_TASK_DIRS) break;
      const directory = openDirectory(root);
      if (directory === null) continue;
      readableRoots++;
      // Comparing against the resolved root keeps an allowed root that lives
      // behind its own reparse point from looking like a linked task directory.
      const resolvedRoot = resolveRealPath(root);
      try {
        for (;;) {
          if (dirs.size >= MAX_TASK_DIRS) break;
          const entry = nextDirectoryEntry(directory);
          if (entry === null) break;
          if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
          const taskDir = join(root, entry.name);
          const expectedRealPath = resolvedRoot === null ? null : join(resolvedRoot, entry.name);
          if (isLinkedDirectory(taskDir, expectedRealPath)) continue;
          if (!this.guard.isAllowed(taskDir)) continue;
          dirs.add(taskDir);
        }
      } finally {
        directory.closeSync();
      }
    }
    return readableRoots > 0 ? dirs : null;
  }

  private pruneMissingTasks(): void {
    for (const taskDir of [...this.taskFiles.keys()]) {
      if (!this.taskDirs.has(taskDir)) this.taskFiles.delete(taskDir);
    }
    for (const state of [...this.sessions.values()]) {
      if (this.taskDirs.has(state.taskDir)) continue;
      this.sessions.delete(state.runtimeSessionId);
      this.usageTotals.delete(state.runtimeSessionId);
      this.usageObserved.delete(state.runtimeSessionId);
      const buffer = this.contentByAgent.get(state.runtimeSessionId);
      if (buffer) {
        buffer.purge();
        this.contentByAgent.delete(state.runtimeSessionId);
      }
    }
  }

  private async processTask(taskDir: string, events: AdapterEvent[], budget: PollBudget): Promise<void> {
    const taskId = basename(taskDir);
    if (taskId.length === 0) return;
    // Every id below is derived from this digest: the directory name never reaches an event.
    const taskHash = opaqueTaskId(taskId);
    const fileState = this.taskFileStateFor(taskDir);
    const model = await this.readModel(taskDir, fileState, events, budget);

    const filePath = join(taskDir, UI_MESSAGES_FILE);
    let info: Stats;
    try {
      info = await this.guard.statFile(filePath);
    } catch (error) {
      if (!isMissingFile(error) && !(error instanceof PathDeniedError)) this.noteReadFailure(error, events);
      return;
    }
    if (info.size > MAX_FILE_BYTES) {
      if (!fileState.uiOversize) {
        fileState.uiOversize = true;
        this.oversizeFiles++;
      }
      fileState.uiMtimeMs = info.mtimeMs;
      fileState.uiSize = info.size;
      return;
    }
    fileState.uiOversize = false;
    if (fileState.uiMtimeMs === info.mtimeMs && fileState.uiSize === info.size) return;
    // Defer to the next poll without recording the identity; the change is retried.
    const allowance = Math.min(MAX_FILE_BYTES, budget.remainingBytes);
    if (info.size > allowance) return;

    let text: string;
    try {
      text = await this.readText(filePath, allowance);
    } catch (error) {
      this.noteReadFailure(error, events);
      return;
    }
    budget.remainingBytes = Math.max(0, budget.remainingBytes - info.size);
    // Record the source identity after a successful read so a garbage file is not re-read
    // every poll but an unreadable file is retried.
    fileState.uiMtimeMs = info.mtimeMs;
    fileState.uiSize = info.size;

    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      this.invalidFiles++;
      return;
    }
    const messages = parseClineUiMessages(parsed);
    if (messages === null) {
      this.invalidFiles++;
      return;
    }
    for (let index = 0; index < messages.length; index++) {
      if (this.connection?.signal.aborted) return;
      const message = messages[index];
      if (message) this.handleMessage(taskHash, taskDir, message, index, model, events);
    }
  }

  private taskFileStateFor(taskDir: string): TaskFileState {
    let state = this.taskFiles.get(taskDir);
    if (!state) {
      state = {
        uiMtimeMs: -1, uiSize: -1, uiOversize: false,
        metaMtimeMs: -1, metaSize: -1, metaLoaded: false, model: null,
      };
      this.taskFiles.set(taskDir, state);
    }
    return state;
  }

  private async readModel(
    taskDir: string,
    fileState: TaskFileState,
    events: AdapterEvent[],
    budget: PollBudget,
  ): Promise<string | null> {
    const filePath = join(taskDir, TASK_METADATA_FILE);
    let info: Stats;
    try {
      info = await this.guard.statFile(filePath);
    } catch (error) {
      if (!isMissingFile(error) && !(error instanceof PathDeniedError)) this.noteReadFailure(error, events);
      fileState.metaLoaded = false;
      fileState.model = null;
      return null;
    }
    if (info.size > MAX_METADATA_BYTES) {
      fileState.metaLoaded = false;
      return null;
    }
    if (fileState.metaLoaded && fileState.metaMtimeMs === info.mtimeMs && fileState.metaSize === info.size) {
      return fileState.model;
    }
    const allowance = Math.min(MAX_METADATA_BYTES, budget.remainingBytes);
    if (info.size > allowance) return fileState.model;

    let text: string;
    try {
      text = await this.readText(filePath, allowance);
    } catch (error) {
      this.noteReadFailure(error, events);
      fileState.metaLoaded = false;
      return null;
    }
    budget.remainingBytes = Math.max(0, budget.remainingBytes - info.size);
    fileState.metaMtimeMs = info.mtimeMs;
    fileState.metaSize = info.size;

    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      // Cache the identity anyway so a malformed metadata file is not re-read every poll.
      this.invalidFiles++;
      fileState.model = null;
      fileState.metaLoaded = true;
      return null;
    }
    fileState.model = parseClineTaskMetadata(parsed).model;
    fileState.metaLoaded = true;
    return fileState.model;
  }

  /**
   * Reads at most `maxBytes` of a file. No single read asks for more than the
   * remaining allowance plus one overflow-probe byte, so the hard ceiling and
   * the poll budget are never exceeded by a whole chunk.
   */
  private async readText(filePath: string, maxBytes: number): Promise<string> {
    const handle = await this.guard.openReadOnly(filePath);
    try {
      const chunks: Buffer[] = [];
      let total = 0;
      for (;;) {
        const allowance = maxBytes + 1 - total;
        if (allowance <= 0) break;
        const size = Math.min(this.chunkBytes, allowance);
        const buffer = Buffer.allocUnsafe(size);
        const { bytesRead } = await handle.read(buffer, 0, size, null);
        if (bytesRead <= 0) break;
        total += bytesRead;
        if (total > maxBytes) throw new Error('Source file exceeds the bounded read cap');
        chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
      }
      return Buffer.concat(chunks, total).toString('utf8');
    } finally {
      await handle.close();
    }
  }

  private handleMessage(
    taskHash: string,
    taskDir: string,
    message: ClineTaskMessage,
    index: number,
    model: string | null,
    events: AdapterEvent[],
  ): void {
    const connection = this.connection;
    if (!connection) return;
    if (message.partial) return;
    const timestamp = new Date(message.ts).toISOString();
    if (!this.withinBoundary(timestamp)) {
      this.outOfBoundaryMessages++;
      return;
    }

    const state = this.ensureTask(taskHash, taskDir, timestamp, model, events);
    const context = this.eventContext(taskHash);
    const messageId = `${message.ts}:${index}`;

    if (isRequestError(message)) {
      // Error rows carry tool detail; only a fixed description is ever emitted.
      this.push(events, 'adapter.health', {
        status: 'degraded',
        lastEventAt: state.lastObservedAt,
        reason: `${this.name} reported a request error`,
      }, {
        eventId: `error:${state.runtimeSessionId}:${messageId}`,
        sourceTimestamp: timestamp,
        severity: 'warning',
        runtimeSessionId: state.runtimeSessionId,
        agentId: state.agentId,
      }, context);
    }

    const usage = message.usage;
    if (message.type === 'say' && message.say === 'api_req_started' && usage) {
      const counted = usage.inputTokens !== null || usage.outputTokens !== null
        || usage.cacheReadTokens !== null || usage.cacheWriteTokens !== null;
      const usageKey = `${taskHash}:${message.ts}`;
      if (counted && this.seenUsage.add(usageKey)) {
        const emitted = this.push(events, 'metric.usage', {
          usageMode: 'delta',
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cacheReadTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          reasoningTokens: null,
          usageKey,
          attribution: 'self',
          ...(state.model ? { model: state.model } : {}),
        }, {
          eventId: `usage:${state.runtimeSessionId}:${usageKey}`,
          sourceTimestamp: timestamp,
          runtimeSessionId: state.runtimeSessionId,
          agentId: state.agentId,
          // A tool-computed cost is an estimate, never an exact charge.
          ...(usage.cost !== null ? { quality: 'estimated' as const } : {}),
        }, context);
        if (emitted) {
          const totals = this.usageTotals.get(state.runtimeSessionId) ?? {
            inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
          };
          addUsage(totals, {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cacheReadTokens: usage.cacheReadTokens,
            cacheWriteTokens: usage.cacheWriteTokens,
            reasoningTokens: null,
          });
          this.usageTotals.set(state.runtimeSessionId, totals);
          const observed = this.usageObserved.get(state.runtimeSessionId) ?? {
            inputTokens: false, outputTokens: false, cacheReadTokens: false, cacheWriteTokens: false,
          };
          observed.inputTokens = observed.inputTokens || usage.inputTokens !== null;
          observed.outputTokens = observed.outputTokens || usage.outputTokens !== null;
          observed.cacheReadTokens = observed.cacheReadTokens || usage.cacheReadTokens !== null;
          observed.cacheWriteTokens = observed.cacheWriteTokens || usage.cacheWriteTokens !== null;
          this.usageObserved.set(state.runtimeSessionId, observed);
          if (usage.cost !== null) {
            this.costedRequests++;
            this.reportedCostUsd += usage.cost;
          }
        }
      }
    }

    const kind = contentKind(message);
    if (kind === 'prompt') {
      this.push(events, 'prompt.created', { messageId }, {
        eventId: `prompt:${state.runtimeSessionId}:${messageId}`,
        sourceTimestamp: timestamp,
        runtimeSessionId: state.runtimeSessionId,
        agentId: state.agentId,
      }, context);
    } else if (kind === 'response') {
      this.push(events, 'response.completed', {
        messageId,
        ...(state.model ? { model: state.model } : {}),
      }, {
        eventId: `response:${state.runtimeSessionId}:${messageId}:completed`,
        sourceTimestamp: timestamp,
        runtimeSessionId: state.runtimeSessionId,
        agentId: state.agentId,
      }, context);
    }

    if (kind !== null && message.text && this.connection?.captureContent) {
      const fingerprint = contentFingerprint(state.runtimeSessionId, kind, messageId, message.text);
      if (this.seenContent.add(fingerprint)) {
        this.contentFor(state.runtimeSessionId).appendOrExtend({
          id: `${this.id}:${state.runtimeSessionId}:${kind}:${messageId}`,
          kind,
          observedAt: timestamp,
          text: message.text.slice(0, MAX_MESSAGE_TEXT),
          state: 'complete',
          ...(state.model ? { model: state.model } : {}),
        });
      }
    }
  }

  private ensureTask(
    taskHash: string,
    taskDir: string,
    timestamp: Timestamp,
    model: string | null,
    events: AdapterEvent[],
  ): TaskState {
    const connection = this.connection;
    if (!connection) throw new Error('not connected');
    const runtimeSessionId = `${this.id}:${connection.connectionId}:${taskHash}`;
    let state = this.sessions.get(runtimeSessionId);
    if (!state) {
      if (this.sessions.size >= MAX_SESSIONS) {
        const oldest = this.sessions.keys().next().value;
        if (oldest !== undefined) this.sessions.delete(oldest);
      }
      state = {
        runtimeSessionId,
        sourceSessionId: taskHash,
        taskDir,
        agentId: runtimeSessionId,
        name: this.name,
        model,
        announcedModel: model,
        startedAt: timestamp,
        lastObservedAt: timestamp,
      };
      this.sessions.set(runtimeSessionId, state);
      this.push(events, 'agent.started', {
        status: 'active',
        statusProvenance: REPORTED_PROVENANCE,
        name: this.name,
        ...(model ? { model } : {}),
      }, {
        eventId: `agent:${runtimeSessionId}:started`,
        sourceTimestamp: timestamp,
        runtimeSessionId,
        agentId: runtimeSessionId,
      }, this.eventContext(taskHash));
      return state;
    }

    state.lastObservedAt = timestamp;
    if (state.startedAt === null || Date.parse(timestamp) < Date.parse(state.startedAt)) state.startedAt = timestamp;
    if (model && model !== state.model) state.model = model;
    if (model && state.announcedModel !== model) {
      state.announcedModel = model;
      this.push(events, 'agent.status', {
        status: 'active',
        statusProvenance: REPORTED_PROVENANCE,
        name: state.name,
        model,
      }, {
        eventId: `agent:${runtimeSessionId}:model:${model}`,
        sourceTimestamp: timestamp,
        runtimeSessionId,
        agentId: state.agentId,
      }, this.eventContext(taskHash));
    }
    return state;
  }

  private contentFor(agentId: Id): BoundedContentBuffer {
    let buffer = this.contentByAgent.get(agentId);
    if (!buffer) {
      if (this.contentByAgent.size >= MAX_CONTENT_TASKS) {
        const oldest = this.contentByAgent.keys().next().value;
        if (oldest !== undefined) {
          this.contentByAgent.get(oldest)?.purge();
          this.contentByAgent.delete(oldest);
        }
      }
      buffer = new BoundedContentBuffer();
      this.contentByAgent.set(agentId, buffer);
    }
    return buffer;
  }

  private purgeContent(): void {
    for (const buffer of this.contentByAgent.values()) buffer.purge();
    this.contentByAgent.clear();
  }

  private eventContext(sourceSessionId: string | null): EventContext {
    const connection = this.connection;
    return {
      integrationId: this.id,
      connectionId: connection?.connectionId ?? 'unknown',
      workSessionId: connection?.workSessionId ?? 'unknown',
      sourceVersion: this.sourceVersion,
      method: 'jsonl',
      sourceSessionId,
    };
  }

  private push<K extends EventType>(
    events: AdapterEvent[], type: K, payload: EventPayloads[K], details: EventDetails, context: EventContext,
  ): boolean {
    if (!this.seenEvents.add(details.eventId)) return false;
    events.push(makeEvent(context, type, payload, details));
    return true;
  }

  private withinBoundary(timestamp: Timestamp): boolean {
    if (!Number.isFinite(this.boundaryMs)) return false;
    const parsed = Date.parse(timestamp);
    return Number.isFinite(parsed) && parsed >= this.boundaryMs;
  }

  private noteReadFailure(error: unknown, events?: AdapterEvent[]): void {
    this.readFailures++;
    const reason = error instanceof PathDeniedError
      ? 'A denied source path was skipped'
      : `A ${this.name} task file could not be read`;
    this.health = { status: 'degraded', lastEventAt: this.health.lastEventAt, reason };
    if (events) this.pushHealth(events, 'degraded', reason);
  }

  private pushHealth(events: AdapterEvent[], status: AdapterHealthPayload['status'], reason: string): void {
    const connection = this.connection;
    if (!connection) return;
    this.push(events, 'adapter.health', { status, lastEventAt: this.health.lastEventAt, reason }, {
      eventId: `health:${this.id}:${connection.connectionId}:${this.readFailures}:${status}`,
      severity: status === 'failed' ? 'critical' : 'warning',
    }, this.eventContext(null));
  }

  /** Diagnostics without paths or content. */
  getDiagnostics(): {
    tasks: number; files: number; sessions: number; outOfBoundaryMessages: number; invalidFiles: number;
    oversizeFiles: number; readFailures: number; costedRequests: number; reportedCostUsd: number;
    sourceVersion: string | null;
  } {
    return {
      tasks: this.taskDirs.size,
      files: this.taskFiles.size,
      sessions: this.sessions.size,
      outOfBoundaryMessages: this.outOfBoundaryMessages,
      invalidFiles: this.invalidFiles,
      oversizeFiles: this.oversizeFiles,
      readFailures: this.readFailures,
      costedRequests: this.costedRequests,
      reportedCostUsd: Math.round(this.reportedCostUsd * 1e6) / 1e6,
      sourceVersion: this.sourceVersion,
    };
  }
}

export function createClineAdapter(options: ClineAdapterOptions = {}): ClineAdapter {
  return new ClineAdapter({ id: 'cline', name: 'Cline', roots: clineRoots(pathOptions(options)) }, options);
}

export function createRooAdapter(options: ClineAdapterOptions = {}): ClineAdapter {
  return new ClineAdapter({ id: 'roo', name: 'Roo Code', roots: rooRoots(pathOptions(options)) }, options);
}

export function createKiloAdapter(options: ClineAdapterOptions = {}): ClineAdapter {
  return new ClineAdapter({ id: 'kilo', name: 'Kilo Code', roots: kiloRoots(pathOptions(options)) }, options);
}
