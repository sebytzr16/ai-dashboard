import { createHash } from 'node:crypto';
import { lstatSync, opendirSync, realpathSync } from 'node:fs';
import type { Dir, Stats } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CAPABILITY_KEYS } from '@aidash/contracts';
import type {
  Adapter, AdapterBackfill, AdapterCapabilities, AdapterDetection, AdapterEvent, AdapterHealthPayload,
  ConnectionOptions, ConversationPage, EventPayloads, EventType, Id, RuntimeSession, Timestamp, UsagePayload,
} from '@aidash/contracts';
import {
  BoundedContentBuffer, BoundedIdSet, DERIVED_PROVENANCE, REPORTED_PROVENANCE, addUsage, contentFingerprint,
  makeEvent, type EventContext, type EventDetails, type UsageTotals,
} from '../shared/eventSupport.js';
import { IncrementalJsonlTailer, DEFAULT_READ_CHUNK_BYTES, type JsonlPollResult } from '../shared/incrementalJsonl.js';
import { PathDeniedError, PathGuard } from '../shared/pathGuard.js';
import { createRootGuard, type PassiveAdapterOptions } from '../shared/passiveOptions.js';
import { PollScheduler } from '../shared/pollScheduler.js';
import {
  SUPPORTED_GEMINI_VERSIONS, parseGeminiJsonlRecord, parseGeminiSessionFile, sessionIdFromFilename,
  type GeminiMessage, type GeminiSessionMeta, type GeminiUsageSummary,
} from './parse.js';
import { geminiRoots, qwenRoots, type GeminiPathOptions } from './paths.js';

export { geminiRoots, qwenRoots } from './paths.js';
export type { GeminiPathOptions } from './paths.js';

const MAX_PROJECT_DIRS = 200;
const MAX_FILES = 500;
const MAX_LISTED_SESSIONS = 128;
const MAX_SESSIONS = 256;
const MAX_USAGE_TOTALS = 64;
const MAX_CONTENT_AGENTS = 32;
const MAX_MESSAGE_TEXT = 16_384;
const MAX_MESSAGES_PER_FILE = 10_000;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
/** Total source bytes one poll may read; unread files continue on later polls. */
const MAX_POLL_BYTES = 16 * 1024 * 1024;

interface AdapterIdentity {
  id: 'gemini' | 'qwen';
  name: string;
  configDirectory: string;
  errorTitle: string;
  roots: (options: GeminiPathOptions) => string[];
}

const GEMINI_IDENTITY: AdapterIdentity = {
  id: 'gemini',
  name: 'Gemini CLI',
  configDirectory: '.gemini',
  errorTitle: 'Gemini CLI reported an error',
  roots: geminiRoots,
};

const QWEN_IDENTITY: AdapterIdentity = {
  id: 'qwen',
  name: 'Qwen Code',
  configDirectory: '.qwen',
  errorTitle: 'Qwen Code reported an error',
  roots: qwenRoots,
};

interface SessionState {
  runtimeSessionId: Id;
  sourceSessionId: string;
  agentId: Id;
  parentAgentId: Id | null;
  name: string;
  model: string | null;
  announcedModel: string | null;
  startedAt: Timestamp | null;
  lastObservedAt: Timestamp | null;
  startedEmitted: boolean;
}

interface JsonFileState {
  mtimeMs: number;
  size: number;
}

interface FileMeta {
  sourceSessionId: string;
  /** Session metadata only: ids, times, kind and counts. Message text is never retained here. */
  meta: FileSessionMeta;
}

interface FileSessionMeta {
  sessionId: string | null;
  startTime: Timestamp | null;
  lastUpdated: Timestamp | null;
  kind: string | null;
  parentSessionId: string | null;
  messageCount: number;
}

interface UsageObservation {
  inputTokens: boolean;
  outputTokens: boolean;
  cacheReadTokens: boolean;
  cacheWriteTokens: boolean;
  reasoningTokens: boolean;
}

interface UsageState {
  totals: UsageTotals;
  observed: UsageObservation;
}

/** Byte allowance shared by every file read in one poll. */
interface PollBudget {
  remainingBytes: number;
}

type ToolEventType = 'tool.started' | 'tool.completed' | 'tool.failed';

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

/** Opaque identity for a source-supplied value; the raw string never reaches an id. */
function opaqueId(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function fileMetaFrom(meta: GeminiSessionMeta): FileSessionMeta {
  return {
    sessionId: meta.sessionId,
    startTime: meta.startTime,
    lastUpdated: meta.lastUpdated,
    kind: meta.kind,
    parentSessionId: meta.parentSessionId,
    messageCount: meta.messages?.length ?? 0,
  };
}

function samePath(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const trimmed = value.replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
  };
  return normalize(left) === normalize(right);
}

/** Opens a directory for streaming iteration; unreadable directories are skipped. */
function openDirectory(dirPath: string): Dir | null {
  try {
    return opendirSync(dirPath);
  } catch {
    return null;
  }
}

/**
 * True when a directory entry is a symlink/junction (or cannot be inspected), so
 * discovery never descends into, or reads through, a linked directory. On Windows
 * a directory whose resolved target leaves its real parent is skipped as well.
 */
function isLinkedEntry(parentDir: string, name: string): boolean {
  const joined = join(parentDir, name);
  let info: Stats;
  try {
    info = lstatSync(joined);
  } catch {
    return true;
  }
  if (info.isSymbolicLink()) return true;
  if (process.platform !== 'win32' || !info.isDirectory()) return false;
  try {
    const resolvedParent = realpathSync(parentDir);
    return !samePath(realpathSync(joined), join(resolvedParent, name));
  } catch {
    return true;
  }
}

function noteObservedUsage(observed: UsageObservation, usage: GeminiUsageSummary): void {
  if (usage.inputTokens !== null) observed.inputTokens = true;
  if (usage.outputTokens !== null) observed.outputTokens = true;
  if (usage.cacheReadTokens !== null) observed.cacheReadTokens = true;
  if (usage.cacheWriteTokens !== null) observed.cacheWriteTokens = true;
  if (usage.reasoningTokens !== null) observed.reasoningTokens = true;
}

function toolEventType(status: string | null): ToolEventType {
  const normalized = status?.toLowerCase() ?? '';
  if (normalized === 'success' || normalized === 'completed' || normalized === 'done') return 'tool.completed';
  if (
    normalized === 'error' || normalized === 'failed' || normalized === 'failure'
    || normalized === 'cancelled' || normalized === 'canceled'
  ) return 'tool.failed';
  return 'tool.started';
}

/** Joins assistant text and its reported thoughts into one buffered response. */
function mergeText(...parts: Array<string | null>): string | null {
  const joined = parts.filter((part): part is string => part !== null && part.length > 0).join('\n');
  return joined.length === 0 ? null : joined;
}

/**
 * Passive read-only Gemini CLI / Qwen Code transcript adapter.
 *
 * Sources: <home>/.gemini/tmp/<projectHash>/chats/session-*.{json,jsonl} and the
 * equivalent .qwen tree. Field mapping follows the documented shapes; message
 * text, thoughts and tool output never enter an event payload. Writes nothing,
 * spawns nothing and opens no sockets.
 *
 * Whole-file JSON is re-read only when mtime or size changed and is capped at
 * 8 MiB (larger files are skipped and counted in diagnostics). JSONL files are
 * tailed from EOF and deduplicated by stable message ids, so a `$set` rewrite
 * never double-counts usage.
 */
class GeminiTranscriptAdapter implements Adapter {
  readonly id: Id;
  readonly name: string;
  readonly supportedVersions: readonly string[] = SUPPORTED_GEMINI_VERSIONS;

  private readonly identity: AdapterIdentity;
  private readonly rootDir: string;
  private readonly discoveryIntervalMs: number;
  private readonly chunkBytes: number;
  private readonly maxFiles: number;
  private readonly guard: PathGuard;
  private readonly tailers = new Map<string, IncrementalJsonlTailer>();
  private readonly jsonFiles = new Map<string, JsonFileState>();
  private readonly fileMeta = new Map<string, FileMeta>();
  private readonly sessions = new Map<Id, SessionState>();
  private readonly usageTotals = new Map<Id, UsageState>();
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
  private invalidRecords = 0;
  private invalidFiles = 0;
  private oversizeFiles = 0;
  private readFailures = 0;

  constructor(identity: AdapterIdentity, options: PassiveAdapterOptions = {}) {
    this.identity = identity;
    this.id = identity.id;
    this.name = identity.name;
    const pathOptions: GeminiPathOptions = options.homeDir !== undefined
      ? { home: options.homeDir, env: {} }
      : {};
    const roots = identity.roots(pathOptions);
    this.rootDir = roots[0] ?? join(homedir(), identity.configDirectory, 'tmp');
    this.discoveryIntervalMs = Math.max(0, options.discoveryIntervalMs ?? 5000);
    this.chunkBytes = Math.max(1, Math.min(options.chunkBytes ?? DEFAULT_READ_CHUNK_BYTES, MAX_JSON_BYTES));
    this.maxFiles = Math.max(1, Math.min(options.maxTailers ?? MAX_FILES, MAX_FILES));
    this.guard = createRootGuard(this.rootDir, options);
  }

  async detect(signal: AbortSignal): Promise<AdapterDetection> {
    if (signal.aborted) return { detected: false, sourceVersion: null, permissionRequired: false, reason: 'Aborted' };
    try {
      const info = await this.guard.statPath(this.rootDir);
      if (!info.isDirectory()) {
        return {
          detected: false, sourceVersion: this.sourceVersion, permissionRequired: false,
          reason: `${this.name} transcript path is not a directory`,
        };
      }
      return { detected: true, sourceVersion: this.sourceVersion, permissionRequired: false };
    } catch {
      return {
        detected: false, sourceVersion: null, permissionRequired: false,
        reason: `${this.name} transcript directory not found or not readable`,
      };
    }
  }

  async connect(options: ConnectionOptions): Promise<void> {
    if (this.connection && !this.connection.signal.aborted) throw new Error(`${this.name} adapter is already connected`);
    await this.disconnect();
    this.connection = options;
    this.boundaryMs = Date.parse(options.boundary.startedAt);
    this.health = { status: 'connecting', lastEventAt: null };
    await this.discover(true);
    this.lastDiscoveryAt = Date.now();
    this.health = this.fileCount() > 0
      ? { status: 'healthy', lastEventAt: null }
      : { status: 'degraded', lastEventAt: null, reason: `No readable ${this.name} session logs found` };
  }

  async disconnect(): Promise<void> {
    this.connection = null;
    this.tailers.clear();
    this.jsonFiles.clear();
    this.fileMeta.clear();
    this.sessions.clear();
    this.usageTotals.clear();
    this.purgeContent();
    this.seenEvents.clear();
    this.seenUsage.clear();
    this.seenContent.clear();
    this.sourceVersion = null;
    this.boundaryMs = Number.NaN;
    this.lastDiscoveryAt = 0;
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
    // Passive tail only: no historical backfill is claimed for this adapter.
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
          // A consumer failure must never break tailing or the coding tool.
        }
      }
      return events.length > 0 ? 'changed' : 'unchanged';
    }, connection.signal);
  }

  getCapabilities(): AdapterCapabilities {
    const supported = new Set<string>([
      'sessions', 'messageContents', 'messageMetadata', 'tokenTotals', 'toolCalls', 'subagents', 'status',
    ]);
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
    const entry = this.usageTotals.get(runtimeSessionId);
    if (!entry) return null;
    const { totals, observed } = entry;
    const state = this.sessions.get(runtimeSessionId);
    return {
      usageMode: 'cumulative',
      inputTokens: observed.inputTokens ? totals.inputTokens : null,
      outputTokens: observed.outputTokens ? totals.outputTokens : null,
      cacheReadTokens: observed.cacheReadTokens ? totals.cacheReadTokens : null,
      cacheWriteTokens: observed.cacheWriteTokens ? totals.cacheWriteTokens : null,
      reasoningTokens: observed.reasoningTokens ? totals.reasoningTokens : null,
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
      if (this.fileCount() === 0) {
        this.pushHealth(events, 'degraded', `No readable ${this.name} session logs found`);
      }
      const now = Date.now();
      if (now - this.lastDiscoveryAt >= this.discoveryIntervalMs) {
        this.lastDiscoveryAt = now;
        await this.discover(false, events);
      }
      const budget: PollBudget = { remainingBytes: MAX_POLL_BYTES };
      for (const [filePath, tailer] of [...this.tailers]) {
        if (connection.signal.aborted) break;
        // Defer to a later poll when a full chunk no longer fits: the read never
        // crosses the remaining allowance, and the file stays queued.
        if (budget.remainingBytes < this.chunkBytes) break;
        let result: JsonlPollResult;
        try {
          result = await tailer.poll();
        } catch (error) {
          if (isMissingFile(error)) {
            this.tailers.delete(filePath);
            this.fileMeta.delete(filePath);
            continue;
          }
          this.noteReadFailure(error, events);
          continue;
        }
        budget.remainingBytes = Math.max(0, budget.remainingBytes - result.bytesRead);
        for (const record of result.records) {
          if (connection.signal.aborted) break;
          this.handleJsonlRecord(filePath, record.value, events);
        }
      }
      for (const [filePath, state] of [...this.jsonFiles]) {
        if (connection.signal.aborted) break;
        await this.pollJsonFile(filePath, state, events, budget);
      }
    } catch (error) {
      this.noteReadFailure(error, events);
    }

    if (events.some((event) => event.type !== 'adapter.health')) {
      this.health = { status: 'healthy', lastEventAt: events.at(-1)?.sourceTimestamp ?? new Date().toISOString() };
    }
    return events;
  }

  private fileCount(): number {
    return this.tailers.size + this.jsonFiles.size;
  }

  private async discover(seedAtEnd: boolean, events?: AdapterEvent[]): Promise<void> {
    const files = this.discoverFiles();
    for (const filePath of files) {
      if (this.tailers.has(filePath) || this.jsonFiles.has(filePath)) continue;
      if (this.fileCount() >= this.maxFiles) break;
      if (filePath.toLowerCase().endsWith('.jsonl')) {
        const tailer = new IncrementalJsonlTailer(filePath, this.guard, this.chunkBytes);
        try {
          await tailer.seed(seedAtEnd);
          this.tailers.set(filePath, tailer);
        } catch (error) {
          this.noteReadFailure(error, events);
        }
      } else {
        this.jsonFiles.set(filePath, { mtimeMs: -1, size: -1 });
      }
    }
  }

  /**
   * Bounded, streaming discovery: directory handles are iterated entry by entry,
   * the caps count every entry examined (not only matches), and symlinked or
   * junctioned directories are never descended into.
   */
  private discoverFiles(): string[] {
    const files: string[] = [];
    const root = openDirectory(this.rootDir);
    if (!root) return files;
    let rootEntries = 0;
    try {
      while (rootEntries < MAX_PROJECT_DIRS && files.length < MAX_FILES) {
        const entry = root.readSync();
        if (!entry) break;
        rootEntries++;
        if (!entry.isDirectory()) continue;
        if (isLinkedEntry(this.rootDir, entry.name)) continue;
        this.listChatFiles(join(this.rootDir, entry.name), files);
      }
    } finally {
      root.closeSync();
    }
    return files;
  }

  /** Lists `session-*.json[l]` files of one project, bounded by MAX_FILES entries. */
  private listChatFiles(projectDir: string, files: string[]): void {
    if (isLinkedEntry(projectDir, 'chats')) return;
    const chatsDir = join(projectDir, 'chats');
    const dir = openDirectory(chatsDir);
    if (!dir) return;
    let entriesSeen = 0;
    try {
      while (entriesSeen < MAX_FILES && files.length < MAX_FILES) {
        const entry = dir.readSync();
        if (!entry) break;
        entriesSeen++;
        if (!entry.isFile()) continue;
        if (!/^session-.+\.(?:json|jsonl)$/i.test(entry.name)) continue;
        if (isLinkedEntry(chatsDir, entry.name)) continue;
        const filePath = join(chatsDir, entry.name);
        if (!this.guard.isAllowed(filePath)) continue;
        if (!files.includes(filePath)) files.push(filePath);
      }
    } finally {
      dir.closeSync();
    }
  }

  private async pollJsonFile(
    filePath: string,
    state: JsonFileState,
    events: AdapterEvent[],
    budget: PollBudget,
  ): Promise<void> {
    let info: Stats;
    try {
      info = await this.guard.statFile(filePath);
    } catch (error) {
      if (isMissingFile(error)) {
        this.jsonFiles.delete(filePath);
        this.fileMeta.delete(filePath);
        return;
      }
      this.noteReadFailure(error, events);
      return;
    }

    if (info.size > MAX_JSON_BYTES) {
      if (state.size !== info.size || state.mtimeMs !== info.mtimeMs) this.oversizeFiles++;
      state.size = info.size;
      state.mtimeMs = info.mtimeMs;
      return;
    }
    if (state.size === info.size && state.mtimeMs === info.mtimeMs) return;
    // Defer to a later poll without recording the identity; the change is retried.
    if (info.size > budget.remainingBytes) return;

    let text: string | null;
    try {
      text = await this.readWholeFile(filePath, info.size);
    } catch (error) {
      this.noteReadFailure(error, events);
      return;
    }
    budget.remainingBytes = Math.max(0, budget.remainingBytes - info.size);
    // A file that changed under the reader is retried on the next poll.
    if (text === null) return;
    state.size = info.size;
    state.mtimeMs = info.mtimeMs;

    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      this.invalidFiles++;
      return;
    }
    const meta = parseGeminiSessionFile(parsed);
    if (!meta) {
      this.invalidFiles++;
      return;
    }
    // Only metadata survives this call; the parsed messages are handled once and dropped.
    const fileMeta = this.rememberFileMeta(filePath, meta);
    const session = this.ensureSession(fileMeta.sourceSessionId, fileMeta.meta);
    this.applyMeta(session, fileMeta.meta, events);
    if (meta.messages) this.handleMessages(session, meta.messages, events);
  }

  private async readWholeFile(filePath: string, size: number): Promise<string | null> {
    const handle = await this.guard.openReadOnly(filePath);
    try {
      const buffer = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const result = await handle.read(buffer, offset, size - offset, offset);
        if (result.bytesRead <= 0) break;
        offset += result.bytesRead;
      }
      if (offset !== size) return null;
      return buffer.toString('utf8');
    } finally {
      await handle.close();
    }
  }

  private handleJsonlRecord(filePath: string, value: unknown, events: AdapterEvent[]): void {
    const record = parseGeminiJsonlRecord(value);
    if (!record) {
      this.invalidRecords++;
      return;
    }

    if (record.kind === 'metadata') {
      const fileMeta = this.rememberFileMeta(filePath, record.meta);
      const session = this.ensureSession(fileMeta.sourceSessionId, fileMeta.meta);
      this.applyMeta(session, fileMeta.meta, events);
      if (record.meta.messages) this.handleMessages(session, record.meta.messages, events);
      return;
    }

    const known = this.fileMeta.get(filePath);
    const sourceSessionId = known?.sourceSessionId ?? sessionIdFromFilename(filePath);
    const session = this.ensureSession(sourceSessionId, known?.meta ?? null);

    if (record.kind === 'replace') {
      if (record.lastUpdated) this.observeLastUpdated(session, record.lastUpdated);
      this.handleMessages(session, record.messages, events);
      return;
    }
    this.handleMessage(session, record.message, events);
  }

  /**
   * Stores only the session metadata for a file; parsed message objects (and the
   * prompt/response text they carry) are never kept beyond the current poll.
   */
  private rememberFileMeta(filePath: string, meta: GeminiSessionMeta): FileMeta {
    const existing = this.fileMeta.get(filePath);
    const fileMeta: FileMeta = {
      sourceSessionId: meta.sessionId ?? existing?.sourceSessionId ?? sessionIdFromFilename(filePath),
      meta: fileMetaFrom(meta),
    };
    this.fileMeta.set(filePath, fileMeta);
    return fileMeta;
  }

  private ensureSession(sourceSessionId: string, meta: FileSessionMeta | null): SessionState {
    const connection = this.connection;
    if (!connection) throw new Error('not connected');
    const runtimeSessionId = `${this.id}:${connection.connectionId}:${opaqueId(sourceSessionId)}`;

    let state = this.sessions.get(runtimeSessionId);
    if (!state) {
      if (this.sessions.size >= MAX_SESSIONS) {
        const oldest = this.sessions.keys().next().value;
        if (oldest !== undefined) this.sessions.delete(oldest);
      }
      const parentSourceId = meta?.parentSessionId ?? null;
      const isSubagent = parentSourceId !== null && meta?.kind !== 'main';
      state = {
        runtimeSessionId,
        sourceSessionId,
        agentId: runtimeSessionId,
        parentAgentId: isSubagent
          ? `${this.id}:${connection.connectionId}:${opaqueId(parentSourceId)}`
          : null,
        name: isSubagent ? `${this.name} subagent` : this.name,
        model: null,
        announcedModel: null,
        startedAt: meta?.startTime ?? null,
        lastObservedAt: meta?.lastUpdated ?? null,
        startedEmitted: false,
      };
      this.sessions.set(runtimeSessionId, state);
    }
    return state;
  }

  private applyMeta(state: SessionState, meta: FileSessionMeta, events: AdapterEvent[]): void {
    if (meta.startTime) this.noteStartedAt(state, meta.startTime);
    if (meta.lastUpdated) this.observeLastUpdated(state, meta.lastUpdated);
    if (meta.parentSessionId && meta.kind !== 'main' && state.parentAgentId === null) {
      const connection = this.connection;
      if (connection) {
        state.parentAgentId = `${this.id}:${connection.connectionId}:${opaqueId(meta.parentSessionId)}`;
        state.name = `${this.name} subagent`;
      }
    }
    if (meta.startTime && this.withinBoundary(meta.startTime)) {
      this.startAgent(state, meta.startTime, events);
    }
  }

  private handleMessages(state: SessionState, messages: readonly GeminiMessage[], events: AdapterEvent[]): void {
    const bounded = messages.length > MAX_MESSAGES_PER_FILE ? messages.slice(-MAX_MESSAGES_PER_FILE) : messages;
    for (const message of bounded) {
      if (this.connection?.signal.aborted) break;
      this.handleMessage(state, message, events);
    }
  }

  private handleMessage(state: SessionState, message: GeminiMessage, events: AdapterEvent[]): void {
    const timestamp = message.timestamp;
    if (!timestamp || !this.withinBoundary(timestamp)) {
      this.outOfBoundaryMessages++;
      return;
    }

    this.noteStartedAt(state, timestamp);
    this.observeLastUpdated(state, timestamp);
    if (message.model) state.model = message.model;
    this.startAgent(state, timestamp, events);
    this.announceModel(state, timestamp, events);

    // Source ids never reach an id string directly: the message key is a digest.
    const messageKey = opaqueId(message.id ?? `${state.sourceSessionId}:${message.type}:${timestamp}`);
    if (message.type === 'user') {
      this.handlePrompt(state, message, messageKey, timestamp, events);
    } else if (message.type === 'gemini') {
      this.handleResponse(state, message, messageKey, timestamp, events);
    } else if (message.type === 'error') {
      this.handleError(state, messageKey, timestamp, events);
    }
  }

  private startAgent(state: SessionState, timestamp: Timestamp, events: AdapterEvent[]): void {
    if (state.startedEmitted) return;
    state.startedEmitted = true;
    if (state.startedAt === null) state.startedAt = timestamp;
    if (state.model) state.announcedModel = state.model;
    this.push(events, 'agent.started', {
      status: 'active',
      statusProvenance: state.parentAgentId ? DERIVED_PROVENANCE : REPORTED_PROVENANCE,
      name: state.name,
      ...(state.model ? { model: state.model } : {}),
    }, {
      eventId: `agent:${state.runtimeSessionId}:started`,
      sourceTimestamp: timestamp,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      ...(state.parentAgentId ? { parentAgentId: state.parentAgentId } : {}),
    }, this.eventContext(state.sourceSessionId));
  }

  private announceModel(state: SessionState, timestamp: Timestamp, events: AdapterEvent[]): void {
    const model = state.model;
    if (!model || !state.startedEmitted || state.announcedModel === model) return;
    state.announcedModel = model;
    this.push(events, 'agent.status', {
      status: 'active',
      statusProvenance: state.parentAgentId ? DERIVED_PROVENANCE : REPORTED_PROVENANCE,
      name: state.name,
      model,
    }, {
      eventId: `agent:${state.runtimeSessionId}:model:${opaqueId(model)}`,
      sourceTimestamp: timestamp,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      ...(state.parentAgentId ? { parentAgentId: state.parentAgentId } : {}),
    }, this.eventContext(state.sourceSessionId));
  }

  private handlePrompt(
    state: SessionState, message: GeminiMessage, messageKey: string, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    const model = message.model ?? state.model;
    this.push(events, 'prompt.created', {
      messageId: messageKey,
      ...(model ? { model } : {}),
    }, {
      eventId: `prompt:${state.runtimeSessionId}:${messageKey}`,
      sourceTimestamp: timestamp,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      ...(state.parentAgentId ? { parentAgentId: state.parentAgentId } : {}),
    }, this.eventContext(state.sourceSessionId));

    if (this.connection?.captureContent && message.content) {
      this.capture(state, 'prompt', messageKey, message.content, timestamp, model);
    }
  }

  private handleResponse(
    state: SessionState, message: GeminiMessage, messageKey: string, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    const model = message.model ?? state.model;
    this.push(events, 'response.completed', {
      messageId: messageKey,
      ...(model ? { model } : {}),
    }, {
      eventId: `response:${state.runtimeSessionId}:${messageKey}:completed`,
      sourceTimestamp: timestamp,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      ...(state.parentAgentId ? { parentAgentId: state.parentAgentId } : {}),
    }, this.eventContext(state.sourceSessionId));

    const tokens = message.tokens;
    const usageKey = `${this.id}:${opaqueId(state.sourceSessionId)}:${messageKey}`;
    if (tokens && this.seenUsage.add(usageKey)) {
      const emitted = this.push(events, 'metric.usage', {
        usageMode: 'delta',
        inputTokens: tokens.inputTokens,
        outputTokens: tokens.outputTokens,
        cacheReadTokens: tokens.cacheReadTokens,
        cacheWriteTokens: tokens.cacheWriteTokens,
        reasoningTokens: tokens.reasoningTokens,
        usageKey,
        attribution: 'self',
        ...(model ? { model } : {}),
      }, {
        eventId: `usage:${state.runtimeSessionId}:${messageKey}`,
        sourceTimestamp: timestamp,
        runtimeSessionId: state.runtimeSessionId,
        agentId: state.agentId,
        ...(state.parentAgentId ? { parentAgentId: state.parentAgentId } : {}),
      }, this.eventContext(state.sourceSessionId));

      if (emitted) {
        const entry = this.usageTotals.get(state.runtimeSessionId) ?? {
          totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
          observed: {
            inputTokens: false, outputTokens: false, cacheReadTokens: false, cacheWriteTokens: false,
            reasoningTokens: false,
          },
        };
        addUsage(entry.totals, tokens);
        noteObservedUsage(entry.observed, tokens);
        this.rememberUsage(state.runtimeSessionId, entry);

        if (tokens.totalTokens !== null) {
          this.push(events, 'metric.context', { usedTokens: tokens.totalTokens, maxTokens: null }, {
            eventId: `context:${state.runtimeSessionId}:${messageKey}`,
            sourceTimestamp: timestamp,
            runtimeSessionId: state.runtimeSessionId,
            agentId: state.agentId,
            ...(state.parentAgentId ? { parentAgentId: state.parentAgentId } : {}),
            quality: 'derived',
          }, this.eventContext(state.sourceSessionId));
        }
      }
    }

    message.toolCalls.forEach((call, index) => {
      this.recordTool(
        state, call.id ?? `${messageKey}:tool:${index}`, call.name, call.status, call.timestamp, timestamp, events,
      );
    });

    if (this.connection?.captureContent) {
      const responseText = mergeText(message.content, message.thoughts);
      if (responseText) this.capture(state, 'response', messageKey, responseText, timestamp, model);
    }
  }

  private handleError(state: SessionState, messageKey: string, timestamp: Timestamp, events: AdapterEvent[]): void {
    const alertId = `alert:${state.runtimeSessionId}:error:${messageKey}`;
    this.push(events, 'alert.raised', {
      alertId,
      ruleId: `${this.id}:session-error`,
      title: this.identity.errorTitle,
    }, {
      eventId: alertId,
      sourceTimestamp: timestamp,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      ...(state.parentAgentId ? { parentAgentId: state.parentAgentId } : {}),
      severity: 'warning',
    }, this.eventContext(state.sourceSessionId));
  }

  private recordTool(
    state: SessionState,
    invocationId: string,
    tool: string,
    status: string | null,
    callTimestamp: Timestamp | null,
    parentTimestamp: Timestamp,
    events: AdapterEvent[],
  ): void {
    const type = toolEventType(status);
    const suffix = type === 'tool.started' ? 'started' : type === 'tool.completed' ? 'completed' : 'failed';
    // A call that carries its own timestamp is published at that time only: one that
    // happened before the boundary belongs to an earlier session and is dropped, never
    // re-stamped with the parent message's newer time.
    let sourceTimestamp: Timestamp;
    if (callTimestamp !== null) {
      if (!this.withinBoundary(callTimestamp)) return;
      sourceTimestamp = callTimestamp;
    } else {
      sourceTimestamp = this.withinBoundary(parentTimestamp)
        ? parentTimestamp
        : (state.lastObservedAt ?? parentTimestamp);
    }
    const invocationKey = opaqueId(invocationId);
    const payload: EventPayloads['tool.completed'] = { tool, invocationId: invocationKey };
    const details: EventDetails = {
      eventId: `tool:${state.runtimeSessionId}:${invocationKey}:${suffix}`,
      sourceTimestamp,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      ...(state.parentAgentId ? { parentAgentId: state.parentAgentId } : {}),
      correlationId: `${this.id}:${opaqueId(state.sourceSessionId)}:${invocationKey}`,
      severity: type === 'tool.failed' ? 'warning' : 'info',
    };
    const context = this.eventContext(state.sourceSessionId);
    if (type === 'tool.completed') this.push(events, 'tool.completed', payload, details, context);
    else if (type === 'tool.failed') this.push(events, 'tool.failed', payload, details, context);
    else this.push(events, 'tool.started', payload, details, context);
  }

  private capture(
    state: SessionState,
    kind: 'prompt' | 'response',
    messageId: string,
    text: string,
    timestamp: Timestamp,
    model: string | null,
  ): void {
    if (!this.connection?.captureContent) return;
    const key = contentFingerprint(state.runtimeSessionId, kind, messageId, text);
    if (!this.seenContent.add(key)) return;
    this.contentFor(state.runtimeSessionId).appendOrExtend({
      id: `${state.runtimeSessionId}:${kind}:${messageId}`,
      kind,
      observedAt: timestamp,
      text: text.slice(0, MAX_MESSAGE_TEXT),
      state: 'complete',
      ...(model ? { model } : {}),
    });
  }

  private rememberUsage(runtimeSessionId: Id, entry: UsageState): void {
    if (!this.usageTotals.has(runtimeSessionId) && this.usageTotals.size >= MAX_USAGE_TOTALS) {
      const oldest = this.usageTotals.keys().next().value;
      if (oldest !== undefined) this.usageTotals.delete(oldest);
    }
    this.usageTotals.set(runtimeSessionId, entry);
  }

  private contentFor(agentId: Id): BoundedContentBuffer {
    let buffer = this.contentByAgent.get(agentId);
    if (!buffer) {
      if (this.contentByAgent.size >= MAX_CONTENT_AGENTS) {
        const oldest = this.contentByAgent.keys().next().value;
        if (oldest !== undefined) this.contentByAgent.delete(oldest);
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

  private noteStartedAt(state: SessionState, timestamp: Timestamp): void {
    const parsed = Date.parse(timestamp);
    if (!Number.isFinite(parsed)) return;
    if (state.startedAt === null || parsed < Date.parse(state.startedAt)) state.startedAt = timestamp;
  }

  private observeLastUpdated(state: SessionState, timestamp: Timestamp): void {
    const parsed = Date.parse(timestamp);
    if (!Number.isFinite(parsed)) return;
    if (state.lastObservedAt === null || parsed > Date.parse(state.lastObservedAt)) state.lastObservedAt = timestamp;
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
      : `A ${this.name} session log could not be read`;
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

  /** Diagnostics without exposing paths or content. */
  getDiagnostics(): {
    files: number; jsonlFiles: number; jsonFiles: number; sessions: number; outOfBoundaryMessages: number;
    invalidRecords: number; invalidFiles: number; oversizeFiles: number; readFailures: number;
    sourceVersion: string | null;
  } {
    return {
      files: this.fileCount(),
      jsonlFiles: this.tailers.size,
      jsonFiles: this.jsonFiles.size,
      sessions: this.sessions.size,
      outOfBoundaryMessages: this.outOfBoundaryMessages,
      invalidRecords: this.invalidRecords,
      invalidFiles: this.invalidFiles,
      oversizeFiles: this.oversizeFiles,
      readFailures: this.readFailures,
      sourceVersion: this.sourceVersion,
    };
  }
}

export class GeminiAdapter extends GeminiTranscriptAdapter {
  constructor(options: PassiveAdapterOptions = {}) {
    super(GEMINI_IDENTITY, options);
  }
}

export class QwenAdapter extends GeminiTranscriptAdapter {
  constructor(options: PassiveAdapterOptions = {}) {
    super(QWEN_IDENTITY, options);
  }
}

export function createGeminiAdapter(options: PassiveAdapterOptions = {}): GeminiAdapter {
  return new GeminiAdapter(options);
}

export function createQwenAdapter(options: PassiveAdapterOptions = {}): QwenAdapter {
  return new QwenAdapter(options);
}
