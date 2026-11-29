import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import { relative, join } from 'node:path';
import { CAPABILITY_KEYS } from '@aidash/contracts';
import type {
  Adapter, AdapterBackfill, AdapterCapabilities, AdapterDetection, AdapterEvent, AdapterHealthPayload,
  ConnectionOptions, ConversationPage, EventPayloads, EventType, Id, RuntimeSession, Timestamp, UsagePayload,
} from '@aidash/contracts';
import {
  BoundedContentBuffer, BoundedIdSet, addUsage, contentFingerprint, makeEvent,
  type EventContext, type EventDetails, type UsageTotals,
} from '../shared/eventSupport.js';
import { PathDeniedError, PathGuard } from '../shared/pathGuard.js';
import type { PassiveAdapterOptions } from '../shared/passiveOptions.js';
import { PollScheduler } from '../shared/pollScheduler.js';
import {
  LM_STUDIO_CONVERSATION_SUFFIX, latestActivityMs, parseConversation, responseText,
  type LmStudioConversation,
} from './parse.js';
import { lmStudioRoots } from './paths.js';

const MAX_DIRS = 200;
const MAX_FILES = 500;
const MAX_LISTED_SESSIONS = 128;
const MAX_SESSIONS = 256;
const MAX_USAGE_TOTALS = 64;
const MAX_CONTENT_AGENTS = 32;
const MAX_MESSAGE_TEXT = 16_384;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const DEFAULT_READ_CHUNK_BYTES = 65_536;
const DEFAULT_DISCOVERY_INTERVAL_MS = 5000;
const MAX_DEPTH = 8;
/** Bounded effort spent at connect() to learn which steps predate the boundary. */
const MAX_SEED_FILES = 50;
const MAX_SEED_BYTES = 32 * 1024 * 1024;

/** Chat name, system prompt and message text never appear in an agent name. */
const AGENT_NAME = 'LM Studio';

interface FileState {
  fileId: string;
  mtimeMs: number;
  size: number;
}

interface SessionState {
  runtimeSessionId: Id;
  sourceSessionId: string;
  agentId: Id;
  model: string | null;
  announcedModel: string | null;
  startedAt: Timestamp | null;
  lastObservedAt: Timestamp | null;
}

interface DiscoveredFile {
  path: string;
  fileId: string;
}

export interface LmStudioAdapterOptions extends PassiveAdapterOptions {
  /** Explicit conversation roots; defaults to lmStudioRoots({ home: homeDir }). */
  roots?: readonly string[];
  /** Refuse to parse files larger than this many bytes (default 8 MiB). */
  maxFileBytes?: number;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

function validEpochMs(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Passive read-only LM Studio adapter.
 *
 * Sources: `*.conversation.json` files under `~/.lmstudio/conversations/`
 * (recursively) and the legacy `~/.cache/lm-studio/conversations/` root. The
 * local inference server on 127.0.0.1:1234 is never contacted, and
 * `~/.lmstudio/.internal`, settings and credential files are never read.
 *
 * Whole-file JSON is re-read only when mtime or size changed; files above 8 MiB
 * are skipped and counted in diagnostics. One runtime session and agent map to
 * one conversation file; the session id is a hash of the file path relative to
 * its root, never the chat name.
 *
 * WorkSession boundary: connect() seeds existing files (their usage identities
 * are recorded without emitting) and any conversation whose latest activity is
 * older than the boundary is dropped, so a new session never imports prior
 * turns. Stable event and usage identities keep a re-read from double counting.
 *
 * Chat name, system prompt and message text are never placed in an event
 * payload. With capture enabled they live only in a bounded per-agent RAM
 * buffer served through getMessageHistory; without capture the buffer stays empty.
 */
export class LmStudioAdapter implements Adapter {
  readonly id: Id = 'lmstudio';
  readonly name = 'LM Studio';
  /** Conversation files carry no version marker, so no source version is claimed. */
  readonly supportedVersions: readonly string[] = [];

  private readonly roots: readonly string[];
  private readonly guard: PathGuard;
  private readonly discoveryIntervalMs: number;
  private readonly chunkBytes: number;
  private readonly maxFileBytes: number;
  private readonly files = new Map<string, FileState>();
  private readonly sessions = new Map<Id, SessionState>();
  private readonly usageTotals = new Map<Id, UsageTotals>();
  private readonly contentByAgent = new Map<Id, BoundedContentBuffer>();
  private readonly seenEvents = new BoundedIdSet(20_000);
  private readonly seenUsage = new BoundedIdSet(20_000);
  private readonly seenContent = new BoundedIdSet(5000);
  private connection: ConnectionOptions | null = null;
  private health: AdapterHealthPayload = { status: 'disconnected', lastEventAt: null };
  private boundaryMs = Number.NaN;
  private lastDiscoveryAt = 0;
  private outOfBoundaryFiles = 0;
  private invalidFiles = 0;
  private oversizeFiles = 0;
  private readFailures = 0;
  private seededFiles = 0;
  private seededBytes = 0;

  constructor(options: LmStudioAdapterOptions = {}) {
    this.roots = options.roots && options.roots.length > 0
      ? options.roots.map((root) => join(root))
      : lmStudioRoots(options.homeDir ? { home: options.homeDir } : {});
    this.guard = new PathGuard({
      roots: this.roots,
      ...(options.openFn ? { openFn: options.openFn } : {}),
    });
    this.discoveryIntervalMs = Math.max(0, options.discoveryIntervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS);
    this.chunkBytes = Math.max(1, options.chunkBytes ?? DEFAULT_READ_CHUNK_BYTES);
    this.maxFileBytes = Math.max(1, options.maxFileBytes ?? MAX_FILE_BYTES);
  }

  async detect(signal: AbortSignal): Promise<AdapterDetection> {
    if (signal.aborted) return { detected: false, sourceVersion: null, permissionRequired: false, reason: 'Aborted' };
    for (const root of this.roots) {
      try {
        const info = await this.guard.statPath(root);
        if (info.isDirectory()) return { detected: true, sourceVersion: null, permissionRequired: false };
      } catch {
        continue;
      }
    }
    return {
      detected: false,
      sourceVersion: null,
      permissionRequired: false,
      reason: 'LM Studio conversation directory not found or not readable',
    };
  }

  async connect(options: ConnectionOptions): Promise<void> {
    if (this.connection && !this.connection.signal.aborted) throw new Error('LM Studio adapter is already connected');
    await this.disconnect();
    this.connection = options;
    this.boundaryMs = Date.parse(options.boundary.startedAt);
    this.health = { status: 'connecting', lastEventAt: null };
    await this.discover(true);
    this.lastDiscoveryAt = Date.now();
    this.health = this.files.size > 0
      ? { status: 'healthy', lastEventAt: null }
      : { status: 'degraded', lastEventAt: null, reason: 'No readable LM Studio conversations found' };
  }

  async disconnect(): Promise<void> {
    this.connection = null;
    this.files.clear();
    this.sessions.clear();
    this.usageTotals.clear();
    this.purgeContent();
    this.seenEvents.clear();
    this.seenUsage.clear();
    this.seenContent.clear();
    this.seededFiles = 0;
    this.seededBytes = 0;
    this.boundaryMs = Number.NaN;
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
    // Passive file read only: no historical backfill is claimed for this adapter.
    return { events: [], nextCursor: null, hasMore: false };
  }

  async subscribe(onEvent: (event: AdapterEvent) => void): Promise<() => void> {
    const connection = this.connection;
    if (!connection || connection.signal.aborted) throw new Error('LM Studio adapter is not connected');
    const scheduler = new PollScheduler();
    return scheduler.start(async () => {
      const events = await this.collect();
      for (const event of events) {
        try {
          onEvent(event);
        } catch {
          // A consumer failure must never break polling or the coding tool.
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
    const state = this.sessions.get(runtimeSessionId);
    return {
      usageMode: 'cumulative',
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      cacheReadTokens: totals.cacheReadTokens,
      cacheWriteTokens: totals.cacheWriteTokens,
      reasoningTokens: totals.reasoningTokens,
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
      if (this.files.size === 0) {
        this.pushHealth(events, 'degraded', 'No readable LM Studio conversations found');
      }
      const now = Date.now();
      if (now - this.lastDiscoveryAt >= this.discoveryIntervalMs) {
        this.lastDiscoveryAt = now;
        await this.discover(false);
      }
      for (const [filePath, state] of [...this.files]) {
        if (connection.signal.aborted) break;
        await this.pollFile(filePath, state, events);
      }
    } catch (error) {
      this.noteReadFailure(error, events);
    }

    if (events.some((event) => event.type !== 'adapter.health')) {
      this.health = { status: 'healthy', lastEventAt: events.at(-1)?.sourceTimestamp ?? new Date().toISOString() };
    }
    return events;
  }

  /** Diagnostics without exposing paths or content. */
  getDiagnostics(): {
    files: number; sessions: number; seededFiles: number; outOfBoundaryFiles: number;
    invalidFiles: number; oversizeFiles: number; readFailures: number;
  } {
    return {
      files: this.files.size,
      sessions: this.sessions.size,
      seededFiles: this.seededFiles,
      outOfBoundaryFiles: this.outOfBoundaryFiles,
      invalidFiles: this.invalidFiles,
      oversizeFiles: this.oversizeFiles,
      readFailures: this.readFailures,
    };
  }

  private async pollFile(filePath: string, state: FileState, events: AdapterEvent[]): Promise<void> {
    let info: Stats;
    try {
      info = await this.guard.statFile(filePath);
    } catch (error) {
      if (isMissingFile(error)) {
        this.files.delete(filePath);
        return;
      }
      this.noteReadFailure(error, events);
      return;
    }
    if (info.mtimeMs === state.mtimeMs && info.size === state.size) return;

    // The signature is consumed even when the file is unreadable or malformed, so a
    // permanently broken document cannot turn every poll into a full re-read.
    state.mtimeMs = info.mtimeMs;
    state.size = info.size;

    if (info.size > this.maxFileBytes) {
      this.oversizeFiles++;
      return;
    }

    let text: string | null;
    try {
      text = await this.readFileText(filePath);
    } catch (error) {
      if (isMissingFile(error)) {
        this.files.delete(filePath);
        return;
      }
      this.noteReadFailure(error, events);
      return;
    }
    if (text === null) {
      this.oversizeFiles++;
      return;
    }

    const conversation = parseDocument(text);
    if (!conversation) {
      this.invalidFiles++;
      return;
    }
    try {
      this.processConversation(state.fileId, conversation, events, true);
    } catch (error) {
      this.noteReadFailure(error, events);
    }
  }

  private async discover(seed: boolean): Promise<void> {
    const discovered = await this.discoverFiles();
    const present = new Set(discovered.map((file) => file.path));
    for (const filePath of [...this.files.keys()]) {
      if (!present.has(filePath)) this.files.delete(filePath);
    }
    const pending: Array<{ path: string; state: FileState; mtimeMs: number }> = [];
    for (const file of discovered) {
      if (this.files.has(file.path)) continue;
      let info: Stats;
      try {
        info = await this.guard.statFile(file.path);
      } catch (error) {
        if (!isMissingFile(error)) this.noteReadFailure(error);
        continue;
      }
      const state: FileState = {
        fileId: file.fileId,
        // A file that appeared after connect has not been read yet: force one read.
        mtimeMs: seed ? info.mtimeMs : -1,
        size: seed ? info.size : -1,
      };
      this.files.set(file.path, state);
      if (seed) pending.push({ path: file.path, state, mtimeMs: info.mtimeMs });
    }
    if (!seed) return;
    // Newest conversations first, so the bounded seed budget covers what is most
    // likely to continue during this WorkSession.
    pending.sort((left, right) => right.mtimeMs - left.mtimeMs);
    for (const item of pending) await this.seedFile(item.path, item.state);
  }

  /**
   * Registers the identities a pre-existing document would emit, so a later
   * re-read of the same conversation only reports turns from this WorkSession.
   * Bounded by file count and total bytes; oversize or unreadable files are left
   * to the boundary filter.
   */
  private async seedFile(filePath: string, state: FileState): Promise<void> {
    if (this.seededFiles >= MAX_SEED_FILES || state.size > this.maxFileBytes) return;
    if (this.seededBytes + state.size > MAX_SEED_BYTES) return;
    let text: string | null;
    try {
      text = await this.readFileText(filePath);
    } catch (error) {
      if (!isMissingFile(error)) this.noteReadFailure(error);
      return;
    }
    if (text === null) return;
    const conversation = parseDocument(text);
    if (!conversation) return;
    this.seededFiles++;
    this.seededBytes += state.size;
    this.processConversation(state.fileId, conversation, [], false);
  }

  private async discoverFiles(): Promise<DiscoveredFile[]> {
    const files: DiscoveredFile[] = [];
    let directories = 0;

    const visit = async (root: string, directory: string, depth: number): Promise<void> => {
      if (depth > MAX_DEPTH || directories >= MAX_DIRS || files.length >= MAX_FILES) return;
      directories++;
      let entries: Dirent[];
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((left, right) => left.name.localeCompare(right.name));
      for (const entry of entries) {
        if (files.length >= MAX_FILES) return;
        if (entry.isSymbolicLink()) continue;
        const fullPath = join(directory, entry.name);
        if (entry.isDirectory()) {
          await visit(root, fullPath, depth + 1);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith(LM_STUDIO_CONVERSATION_SUFFIX)) {
          if (!this.guard.isAllowed(fullPath)) continue;
          files.push({ path: fullPath, fileId: fileIdFor(root, fullPath) });
        }
      }
    };

    for (const root of this.roots) {
      if (files.length >= MAX_FILES) break;
      await visit(root, root, 0);
    }
    return files;
  }

  private async readFileText(filePath: string): Promise<string | null> {
    const handle = await this.guard.openReadOnly(filePath);
    try {
      const chunks: Buffer[] = [];
      let total = 0;
      for (;;) {
        const remaining = this.maxFileBytes + 1 - total;
        if (remaining <= 0) break;
        const size = Math.min(this.chunkBytes, remaining);
        const buffer = Buffer.allocUnsafe(size);
        const { bytesRead } = await handle.read(buffer, 0, size, total);
        if (bytesRead <= 0) break;
        chunks.push(buffer.subarray(0, bytesRead));
        total += bytesRead;
      }
      if (total > this.maxFileBytes) return null;
      return Buffer.concat(chunks, total).toString('utf8');
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  private processConversation(
    fileId: string, conversation: LmStudioConversation, events: AdapterEvent[], live: boolean,
  ): void {
    const connection = this.connection;
    if (!connection) return;
    const activityMs = latestActivityMs(conversation);
    if (activityMs === null || !this.withinBoundaryMs(activityMs)) {
      this.outOfBoundaryFiles++;
      return;
    }
    const timestamp = new Date(activityMs).toISOString();
    const runtimeSessionId = this.runtimeIdFor(connection, fileId);
    const context = this.eventContext(fileId);
    const state = live ? this.ensureSession(fileId, conversation, timestamp, events) : null;
    const model = conversation.modelIdentifier ?? state?.model ?? null;

    for (const message of conversation.messages) {
      const messageId = `${fileId}:${message.index}`;
      if (message.role === 'user') {
        const created = this.emit(events, live, 'prompt.created', { messageId, redacted: true }, {
          eventId: `prompt:${runtimeSessionId}:${messageId}`,
          sourceTimestamp: timestamp,
          runtimeSessionId,
          agentId: runtimeSessionId,
        }, context);
        if (created && live) this.captureContent(runtimeSessionId, 'prompt', messageId, timestamp, message.content);
        continue;
      }
      if (message.role !== 'assistant') continue;

      const completed = this.emit(events, live, 'response.completed', {
        messageId,
        ...(model ? { model } : {}),
        redacted: true,
      }, {
        eventId: `response:${runtimeSessionId}:${messageId}:completed`,
        sourceTimestamp: timestamp,
        runtimeSessionId,
        agentId: runtimeSessionId,
      }, context);

      for (const [stepIndex, step] of message.steps.entries()) {
        const stats = step.stats;
        if (!stats) continue;
        const inputTokens = stats.promptTokensCount;
        const outputTokens = stats.predictedTokensCount;
        // No counter at all is an observation of nothing, not a zero.
        if (inputTokens === null && outputTokens === null) continue;
        const usageKey = `${fileId}:${message.index}:${message.versionIndex}:${stepIndex}`;
        if (!this.seenUsage.add(usageKey)) continue;
        if (!live) continue;

        const totals = this.usageTotals.get(runtimeSessionId) ?? {
          inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
        };
        addUsage(totals, {
          inputTokens, outputTokens, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null,
        });
        this.rememberUsage(runtimeSessionId, totals);

        this.emit(events, live, 'metric.usage', {
          usageMode: 'delta',
          inputTokens,
          outputTokens,
          cacheReadTokens: null,
          cacheWriteTokens: null,
          reasoningTokens: null,
          usageKey,
          attribution: 'self',
          ...(model ? { model } : {}),
        }, {
          eventId: `usage:${runtimeSessionId}:${usageKey}`,
          sourceTimestamp: timestamp,
          runtimeSessionId,
          agentId: runtimeSessionId,
        }, context);
      }

      if (completed && live && message.steps.some((step) => step.stats !== null)) {
        this.captureContent(runtimeSessionId, 'response', messageId, timestamp, responseText(message));
      }
    }

    if (conversation.tokenCount !== null) {
      this.emit(events, live, 'metric.context', {
        usedTokens: conversation.tokenCount,
        maxTokens: null,
      }, {
        eventId: `context:${runtimeSessionId}:${conversation.tokenCount}`,
        sourceTimestamp: timestamp,
        runtimeSessionId,
        agentId: runtimeSessionId,
        quality: 'derived',
      }, context);
    }
  }

  private ensureSession(
    fileId: string, conversation: LmStudioConversation, timestamp: Timestamp, events: AdapterEvent[],
  ): SessionState {
    const connection = this.connection;
    if (!connection) throw new Error('not connected');
    const runtimeSessionId = this.runtimeIdFor(connection, fileId);
    const context = this.eventContext(fileId);
    const createdMs = conversation.createdAtMs;
    const createdIso = createdMs === null ? null : new Date(createdMs).toISOString();

    let state = this.sessions.get(runtimeSessionId);
    if (!state) {
      if (this.sessions.size >= MAX_SESSIONS) {
        const oldest = this.sessions.keys().next().value;
        if (oldest !== undefined) this.sessions.delete(oldest);
      }
      state = {
        runtimeSessionId,
        sourceSessionId: fileId,
        agentId: runtimeSessionId,
        model: conversation.modelIdentifier,
        announcedModel: null,
        startedAt: createdIso ?? timestamp,
        lastObservedAt: timestamp,
      };
      this.sessions.set(runtimeSessionId, state);
      this.emit(events, true, 'agent.started', {
        status: 'active',
        statusProvenance: {
          quality: 'derived',
          method: 'inferred',
          note: 'Conversation activity time; LM Studio exposes no explicit lifecycle state',
        },
        name: AGENT_NAME,
        ...(conversation.modelIdentifier ? { model: conversation.modelIdentifier } : {}),
      }, {
        eventId: `agent:${runtimeSessionId}:started`,
        sourceTimestamp: timestamp,
        runtimeSessionId,
        agentId: runtimeSessionId,
      }, context);
    }

    if (createdIso && (state.startedAt === null || Date.parse(createdIso) < Date.parse(state.startedAt))) {
      state.startedAt = createdIso;
    }
    if (state.lastObservedAt === null || Date.parse(timestamp) > Date.parse(state.lastObservedAt)) {
      state.lastObservedAt = timestamp;
    }
    const model = conversation.modelIdentifier;
    if (model) {
      state.model = model;
      if (state.announcedModel !== model) {
        state.announcedModel = model;
        this.emit(events, true, 'agent.status', {
          status: 'active',
          statusProvenance: { quality: 'exact', method: 'reported' },
          name: AGENT_NAME,
          model,
        }, {
          eventId: `agent:${runtimeSessionId}:model:${model}`,
          sourceTimestamp: timestamp,
          runtimeSessionId,
          agentId: runtimeSessionId,
        }, context);
      }
    }
    return state;
  }

  private rememberUsage(runtimeSessionId: Id, totals: UsageTotals): void {
    if (!this.usageTotals.has(runtimeSessionId) && this.usageTotals.size >= MAX_USAGE_TOTALS) {
      const oldest = this.usageTotals.keys().next().value;
      if (oldest !== undefined) this.usageTotals.delete(oldest);
    }
    this.usageTotals.set(runtimeSessionId, totals);
  }

  private captureContent(
    agentId: Id, kind: 'prompt' | 'response', messageId: string, timestamp: Timestamp, text: string | null,
  ): void {
    if (!this.connection?.captureContent || !text) return;
    const key = contentFingerprint(agentId, kind, messageId, text);
    if (!this.seenContent.add(key)) return;
    this.contentFor(agentId).append({
      id: `${this.id}:${agentId}:${kind}:${messageId}`,
      kind,
      observedAt: timestamp,
      text: text.slice(0, MAX_MESSAGE_TEXT),
      state: 'complete',
    });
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

  private runtimeIdFor(connection: ConnectionOptions, fileId: string): Id {
    return `${this.id}:${connection.connectionId}:${fileId}`;
  }

  private eventContext(sourceSessionId: string | null): EventContext {
    const connection = this.connection;
    return {
      integrationId: this.id,
      connectionId: connection?.connectionId ?? 'unknown',
      workSessionId: connection?.workSessionId ?? 'unknown',
      sourceVersion: null,
      method: 'custom',
      sourceSessionId,
    };
  }

  private emit<K extends EventType>(
    events: AdapterEvent[], live: boolean, type: K, payload: EventPayloads[K], details: EventDetails, context: EventContext,
  ): boolean {
    if (!this.seenEvents.add(details.eventId)) return false;
    if (live) events.push(makeEvent(context, type, payload, details));
    return true;
  }

  private withinBoundaryMs(ms: number | null): boolean {
    if (!Number.isFinite(this.boundaryMs)) return false;
    const parsed = validEpochMs(ms);
    return parsed !== null && parsed >= this.boundaryMs;
  }

  private noteReadFailure(error: unknown, events?: AdapterEvent[]): void {
    this.readFailures++;
    const reason = error instanceof PathDeniedError
      ? 'A denied LM Studio source path was skipped'
      : 'An LM Studio conversation file could not be read';
    this.health = { status: 'degraded', lastEventAt: this.health.lastEventAt, reason };
    if (events) this.pushHealth(events, 'degraded', reason);
  }

  private pushHealth(events: AdapterEvent[], status: AdapterHealthPayload['status'], reason: string): void {
    const connection = this.connection;
    if (!connection) return;
    this.emit(events, true, 'adapter.health', { status, lastEventAt: this.health.lastEventAt, reason }, {
      eventId: `health:${this.id}:${connection.connectionId}:${this.readFailures}:${status}`,
      severity: status === 'failed' ? 'critical' : 'warning',
    }, this.eventContext(null));
  }
}

/** Stable conversation identity: a digest of the path relative to its root, never the chat name. */
function fileIdFor(root: string, filePath: string): string {
  const relativePath = relative(root, filePath).replace(/\\/g, '/');
  const normalized = process.platform === 'win32' ? relativePath.toLowerCase() : relativePath;
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

function parseDocument(text: string): LmStudioConversation | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return parseConversation(value);
}

export function createLmStudioAdapter(options: LmStudioAdapterOptions = {}): LmStudioAdapter {
  return new LmStudioAdapter(options);
}
