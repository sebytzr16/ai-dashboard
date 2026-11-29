import { createHash } from 'node:crypto';
import { opendirSync } from 'node:fs';
import type { Dir } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CAPABILITY_KEYS } from '@aidash/contracts';
import type {
  Adapter, AdapterBackfill, AdapterCapabilities, AdapterDetection, AdapterEvent, AdapterHealthPayload, AgentStatus,
  ConnectionOptions, ConversationPage, EventPayloads, EventType, Id, RuntimeSession, Timestamp, UsagePayload,
} from '@aidash/contracts';
import {
  BoundedContentBuffer, BoundedIdSet, REPORTED_PROVENANCE, addUsage, contentFingerprint, makeEvent, projectIdFor,
  type EventContext, type EventDetails, type UsageTotals,
} from '../shared/eventSupport.js';
import { IncrementalJsonlTailer, DEFAULT_READ_CHUNK_BYTES, type JsonlPollResult } from '../shared/incrementalJsonl.js';
import { PathDeniedError, PathGuard } from '../shared/pathGuard.js';
import { createRootGuard, type PassiveAdapterOptions } from '../shared/passiveOptions.js';
import { PollScheduler } from '../shared/pollScheduler.js';
import {
  SUPPORTED_COPILOT_VERSIONS, parseCopilotLine, sessionIdFromPath,
  type CopilotLine, type CopilotModelUsage,
} from './parse.js';
import { isLinkedDirectory } from './links.js';
import { copilotRoots } from './paths.js';

export { copilotRoots } from './paths.js';
export type { CopilotPathOptions } from './paths.js';

const SESSION_EVENTS_FILE = 'events.jsonl';
const MAX_SESSION_DIRS = 200;
const MAX_FILES = 500;
const MAX_LISTED_SESSIONS = 128;
const MAX_TOOL_STATE = 2048;
const MAX_CONTENT_AGENTS = 32;
const MAX_MESSAGE_TEXT = 16_384;
const MAX_USAGE_TOTALS = 64;
const MAX_USAGE_MODES = 5000;
/** Hard per-file read ceiling and shared per-poll read budget. */
const MAX_READ_BYTES = 8 * 1024 * 1024;
const POLL_BYTE_BUDGET = 16 * 1024 * 1024;

type UsageMode = 'delta' | 'cumulative';

interface SessionState {
  runtimeSessionId: Id;
  sessionHash: string;
  sourceSessionId: string;
  agentId: Id;
  projectId?: Id;
  name: string;
  model: string | null;
  announcedModel: string | null;
  startedAt: Timestamp | null;
  /** A session.start/resume/sessionStartTime was actually observed. */
  startObserved: boolean;
  lastObservedAt: Timestamp | null;
  endedAt: Timestamp | null;
  /** The session was already known before its evicted metadata was recreated. */
  reappeared: boolean;
}

interface UsageObservation {
  inputTokens: boolean;
  outputTokens: boolean;
  cacheReadTokens: boolean;
  cacheWriteTokens: boolean;
  reasoningTokens: boolean;
}

interface ToolState {
  name: string;
  invocationId: string;
  startedAt: number;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

function emptyTotals(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 };
}

function emptyObservation(): UsageObservation {
  return {
    inputTokens: false, outputTokens: false, cacheReadTokens: false, cacheWriteTokens: false, reasoningTokens: false,
  };
}

/** Stable opaque identity for a raw source value (never the source string itself). */
function opaqueId(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/** Fixed reason codes only: the source error text is never published. */
function sessionErrorCode(statusCode: number | null): string {
  if (statusCode === 429) return 'rate_limited';
  if (statusCode === 401 || statusCode === 403) return 'auth';
  if (statusCode !== null && statusCode >= 500 && statusCode < 600) return 'server';
  if (statusCode !== null && statusCode >= 400 && statusCode < 500) return 'client';
  return 'error';
}

/**
 * Passive read-only GitHub Copilot CLI adapter.
 *
 * Sources: `~/.copilot/session-state/<sessionUuid>/events.jsonl` (or
 * `$COPILOT_HOME/session-state/...`), one JSONL file per session. Field mapping
 * was verified read-only against this machine's installed format on 2026-11-29
 * (key names/types only); no session content was copied. Reads nothing else in
 * `~/.copilot` (no config, databases, logs or workspace metadata), writes
 * nothing and sends nothing.
 *
 * WorkSession boundary: connect() seeds every existing file at EOF and lines
 * older than the boundary are discarded, so a new session never re-imports
 * earlier prompts (T13). Truncation/rotation reseeds from byte 0; stable event
 * and usage identities keep already-counted usage from being counted twice.
 *
 * Usage mode is per session and survives metadata eviction: assistant.usage
 * deltas when they exist, otherwise session.shutdown.modelMetrics as cumulative
 * values, but only for a full-file read of a session that began after the
 * boundary. The two modes are never mixed.
 *
 * Prompt/response/system text is never placed in an event payload. With
 * capture enabled it lives only in a bounded per-agent RAM buffer served through
 * getMessageHistory; without capture the buffer stays empty.
 */
export class CopilotAdapter implements Adapter {
  readonly id: Id = 'copilot';
  readonly name = 'GitHub Copilot CLI';
  readonly supportedVersions: readonly string[] = SUPPORTED_COPILOT_VERSIONS;

  private readonly rootDir: string;
  private readonly discoveryIntervalMs: number;
  private readonly chunkBytes: number;
  private readonly maxTailers: number;
  private readonly guard: PathGuard;
  private readonly tailers = new Map<string, IncrementalJsonlTailer>();
  private readonly sessions = new Map<Id, SessionState>();
  private readonly toolState = new Map<string, ToolState>();
  private readonly usageTotals = new Map<Id, UsageTotals>();
  private readonly deltaObserved = new Map<Id, UsageObservation>();
  private readonly cumulativeUsage = new Map<Id, Map<string, CopilotModelUsage>>();
  /** Usage mode survives session-metadata eviction; keyed by opaque session hash (LRU). */
  private readonly usageModeBySession = new Map<string, UsageMode>();
  private readonly knownSessionHashes = new BoundedIdSet(MAX_USAGE_MODES);
  private readonly startedBeforeBoundary = new BoundedIdSet(MAX_USAGE_MODES);
  private readonly fileFromZero = new Map<string, boolean>();
  private readonly contentByAgent = new Map<Id, BoundedContentBuffer>();
  private readonly seenEvents = new BoundedIdSet(20_000);
  private readonly seenUsage = new BoundedIdSet(20_000);
  private readonly seenContent = new BoundedIdSet(5000);
  private connection: ConnectionOptions | null = null;
  private health: AdapterHealthPayload = { status: 'disconnected', lastEventAt: null };
  private sourceVersion: string | null = null;
  private boundaryMs = Number.NaN;
  private lastDiscoveryAt = 0;
  private outOfBoundaryLines = 0;
  private invalidLines = 0;
  private readFailures = 0;
  private pollContinuation: string | null = null;

  constructor(options: PassiveAdapterOptions = {}) {
    const roots = options.homeDir
      // An explicit home must stay hermetic: do not let the process environment redirect it.
      ? copilotRoots({ home: options.homeDir, env: {}, platform: process.platform })
      : copilotRoots({ home: homedir(), env: process.env, platform: process.platform });
    this.rootDir = roots[0] ?? join(homedir(), '.copilot', 'session-state');
    this.discoveryIntervalMs = Math.max(0, options.discoveryIntervalMs ?? 5000);
    this.chunkBytes = Math.max(1, Math.min(options.chunkBytes ?? DEFAULT_READ_CHUNK_BYTES, MAX_READ_BYTES));
    this.maxTailers = Math.max(1, options.maxTailers ?? 200);
    this.guard = createRootGuard(this.rootDir, options);
  }

  async detect(signal: AbortSignal): Promise<AdapterDetection> {
    if (signal.aborted) return { detected: false, sourceVersion: null, permissionRequired: false, reason: 'Aborted' };
    try {
      const info = await this.guard.statPath(this.rootDir);
      if (!info.isDirectory()) {
        return { detected: false, sourceVersion: this.sourceVersion, permissionRequired: false, reason: 'Copilot session-state path is not a directory' };
      }
      return { detected: true, sourceVersion: this.sourceVersion, permissionRequired: false };
    } catch {
      return { detected: false, sourceVersion: null, permissionRequired: false, reason: 'Copilot session-state directory not found or not readable' };
    }
  }

  async connect(options: ConnectionOptions): Promise<void> {
    if (this.connection && !this.connection.signal.aborted) throw new Error('Copilot adapter is already connected');
    await this.disconnect();
    this.connection = options;
    this.boundaryMs = Date.parse(options.boundary.startedAt);
    this.pollContinuation = null;
    this.health = { status: 'connecting', lastEventAt: null };
    await this.discover(true);
    this.lastDiscoveryAt = Date.now();
    this.health = this.tailers.size > 0
      ? { status: 'healthy', lastEventAt: null }
      : { status: 'degraded', lastEventAt: null, reason: 'No readable Copilot session events found' };
  }

  async disconnect(): Promise<void> {
    this.connection = null;
    this.tailers.clear();
    this.sessions.clear();
    this.toolState.clear();
    this.usageTotals.clear();
    this.deltaObserved.clear();
    this.cumulativeUsage.clear();
    this.usageModeBySession.clear();
    this.knownSessionHashes.clear();
    this.startedBeforeBoundary.clear();
    this.fileFromZero.clear();
    this.pollContinuation = null;
    this.purgeContent();
    this.seenEvents.clear();
    this.seenUsage.clear();
    this.seenContent.clear();
    this.sourceVersion = null;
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
        ...(state.projectId ? { projectId: state.projectId } : {}),
        ...(state.startedAt ? { startedAt: state.startedAt } : {}),
        ...(state.endedAt ? { endedAt: state.endedAt } : {}),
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
    if (!connection || connection.signal.aborted) throw new Error('Copilot adapter is not connected');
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
    const supported = new Set<string>(['sessions', 'messageContents', 'tokenTotals', 'toolCalls', 'status']);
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
    const state = this.sessions.get(runtimeSessionId);
    const cumulative = this.cumulativeUsage.get(runtimeSessionId);
    if (cumulative && cumulative.size > 0) {
      const totals = emptyTotals();
      const observed = emptyObservation();
      for (const entry of cumulative.values()) {
        if (entry.inputTokens !== null) {
          totals.inputTokens += entry.inputTokens;
          observed.inputTokens = true;
        }
        if (entry.outputTokens !== null) {
          totals.outputTokens += entry.outputTokens;
          observed.outputTokens = true;
        }
        if (entry.cacheReadTokens !== null) {
          totals.cacheReadTokens += entry.cacheReadTokens;
          observed.cacheReadTokens = true;
        }
        if (entry.cacheWriteTokens !== null) {
          totals.cacheWriteTokens += entry.cacheWriteTokens;
          observed.cacheWriteTokens = true;
        }
      }
      return {
        usageMode: 'cumulative',
        inputTokens: observed.inputTokens ? totals.inputTokens : null,
        outputTokens: observed.outputTokens ? totals.outputTokens : null,
        cacheReadTokens: observed.cacheReadTokens ? totals.cacheReadTokens : null,
        cacheWriteTokens: observed.cacheWriteTokens ? totals.cacheWriteTokens : null,
        reasoningTokens: null,
        usageKey: runtimeSessionId,
        attribution: 'self',
        ...(state?.model ? { model: state.model } : {}),
        provider: 'github',
      };
    }

    const totals = this.usageTotals.get(runtimeSessionId);
    if (!totals) return null;
    const observed = this.deltaObserved.get(runtimeSessionId) ?? emptyObservation();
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
      provider: 'github',
    };
  }

  /** Runs one bounded poll. Public for deterministic tests and the supervisor's wiring. */
  async collect(): Promise<readonly AdapterEvent[]> {
    const connection = this.connection;
    if (!connection || connection.signal.aborted) return [];
    const events: AdapterEvent[] = [];

    try {
      if (this.tailers.size === 0) {
        this.pushHealth(events, 'degraded', 'No readable Copilot session events found');
      }
      const now = Date.now();
      if (now - this.lastDiscoveryAt >= this.discoveryIntervalMs) {
        this.lastDiscoveryAt = now;
        await this.discover(false, events);
      }
      const entries = [...this.tailers];
      let start = 0;
      if (this.pollContinuation !== null) {
        const found = entries.findIndex(([filePath]) => filePath === this.pollContinuation);
        start = found >= 0 ? found : 0;
      }
      let remaining = POLL_BYTE_BUDGET;
      let continuation: string | null = null;
      for (let index = start; index < entries.length; index++) {
        if (connection.signal.aborted) {
          continuation = entries[index]?.[0] ?? null;
          break;
        }
        const pair = entries[index];
        if (!pair) break;
        const [filePath, tailer] = pair;
        // The tailer reads at most chunkBytes, so this check guarantees the
        // shared budget is never exceeded; unread files resume next poll.
        if (remaining < this.chunkBytes) {
          continuation = filePath;
          break;
        }
        let result: JsonlPollResult;
        try {
          result = await tailer.poll();
        } catch (error) {
          if (isMissingFile(error)) {
            this.tailers.delete(filePath);
            this.fileFromZero.delete(filePath);
            continue;
          }
          this.noteReadFailure(error, events);
          continue;
        }
        remaining = Math.max(0, remaining - result.bytesRead);
        if (result.truncated || result.rotated) this.fileFromZero.set(filePath, true);
        for (const record of result.records) {
          if (connection.signal.aborted) break;
          const line = parseCopilotLine(record.value);
          if (!line) {
            this.invalidLines++;
            continue;
          }
          this.handleLine(filePath, line, events);
        }
      }
      this.pollContinuation = continuation;
    } catch (error) {
      this.noteReadFailure(error, events);
    }

    if (events.some((event) => event.type !== 'adapter.health')) {
      this.health = { status: 'healthy', lastEventAt: events.at(-1)?.sourceTimestamp ?? new Date().toISOString() };
    }
    return events;
  }

  private async discover(seedAtEnd: boolean, events?: AdapterEvent[]): Promise<void> {
    const files = this.discoverFiles();
    for (const filePath of files) {
      if (this.tailers.has(filePath)) continue;
      if (this.tailers.size >= this.maxTailers) break;
      const tailer = new IncrementalJsonlTailer(filePath, this.guard, this.chunkBytes);
      try {
        await tailer.seed(seedAtEnd);
        this.tailers.set(filePath, tailer);
        this.fileFromZero.set(filePath, !seedAtEnd || tailer.position === 0);
      } catch (error) {
        if (isMissingFile(error)) continue;
        // A symlinked events.jsonl is skipped by policy, not reported as a failure.
        if (error instanceof PathDeniedError && error.reason === 'symbolic link') continue;
        this.noteReadFailure(error, events);
      }
    }
  }

  /** Iterates the session-state directory without materializing the whole listing. */
  private discoverFiles(): string[] {
    const files: string[] = [];
    let sessionDirs = 0;
    let opened: Dir | null = null;
    try {
      opened = opendirSync(this.rootDir);
    } catch {
      return [];
    }
    if (opened === null) return [];
    const dir = opened;
    try {
      for (;;) {
        const entry = dir.readSync();
        if (entry === null) break;
        if (sessionDirs >= MAX_SESSION_DIRS || files.length >= MAX_FILES) break;
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const sessionDir = join(this.rootDir, entry.name);
        if (isLinkedDirectory(sessionDir)) continue;
        sessionDirs++;
        const filePath = join(sessionDir, SESSION_EVENTS_FILE);
        if (!this.guard.isAllowed(filePath)) continue;
        files.push(filePath);
      }
    } finally {
      dir.closeSync();
    }
    return files;
  }

  private handleLine(filePath: string, line: CopilotLine, events: AdapterEvent[]): void {
    const connection = this.connection;
    if (!connection) return;
    if (line.copilotVersion) this.sourceVersion = line.copilotVersion;
    const timestamp = line.timestamp;
    const sessionId = line.sessionId ?? sessionIdFromPath(filePath);
    if (!timestamp || !this.withinBoundary(timestamp)) {
      if (line.startedAt !== null) {
        const startedMs = Date.parse(line.startedAt);
        if (Number.isFinite(startedMs) && startedMs < this.boundaryMs) {
          this.startedBeforeBoundary.add(opaqueId(sessionId));
        }
      }
      this.outOfBoundaryLines++;
      return;
    }

    const state = this.ensureSession(sessionId, line, timestamp, events);
    const context = this.eventContext(sessionId);

    if (line.currentTokens !== null) {
      this.push(events, 'metric.context', { usedTokens: line.currentTokens, maxTokens: null }, {
        eventId: `context:${state.runtimeSessionId}:${opaqueId(line.id ?? timestamp)}`,
        sourceTimestamp: timestamp,
        projectId: state.projectId,
        runtimeSessionId: state.runtimeSessionId,
        agentId: state.agentId,
        quality: 'derived',
      }, context);
    }

    switch (line.type) {
      case 'assistant.turn_start':
        this.recordActivity(state, sessionId, line, timestamp, events, 'turn started', 'active');
        break;
      case 'assistant.turn_end':
        this.recordActivity(state, sessionId, line, timestamp, events, 'turn ended', 'idle');
        break;
      case 'assistant.usage':
        this.handleDeltaUsage(state, sessionId, line, timestamp, events);
        break;
      case 'assistant.message':
        this.captureMessage(state, line, timestamp, 'response');
        break;
      case 'user.message':
      case 'system.message':
        this.captureMessage(state, line, timestamp, 'prompt');
        break;
      case 'tool.execution_start':
        this.recordToolStart(state, sessionId, line, timestamp, events);
        break;
      case 'tool.execution_complete':
        this.recordToolResult(state, sessionId, line, timestamp, events);
        break;
      case 'session.error':
        this.recordSessionError(state, sessionId, line, timestamp, events);
        break;
      case 'abort':
        // Only that the turn was aborted; the reason text is never parsed.
        this.push(events, 'agent.status', {
          status: 'idle',
          statusProvenance: REPORTED_PROVENANCE,
          name: state.name,
          activity: 'aborted',
          ...(state.model ? { model: state.model } : {}),
        }, {
          eventId: `abort:${state.runtimeSessionId}:${opaqueId(line.id ?? timestamp)}`,
          sourceTimestamp: timestamp,
          projectId: state.projectId,
          runtimeSessionId: state.runtimeSessionId,
          agentId: state.agentId,
        }, context);
        break;
      case 'session.shutdown':
        this.handleShutdown(state, sessionId, line, timestamp, events, this.fileFromZero.get(filePath) ?? false);
        break;
      default:
        // session.start/resume only establish the session above; hook, mode and
        // unknown types carry nothing this adapter can map honestly.
        break;
    }
  }

  private ensureSession(sessionId: string, line: CopilotLine, timestamp: Timestamp, events: AdapterEvent[]): SessionState {
    const connection = this.connection;
    if (!connection) throw new Error('not connected');
    const sessionHash = opaqueId(sessionId);
    const runtimeSessionId = `${this.id}:${connection.connectionId}:${sessionHash}`;
    const context = this.eventContext(sessionId);
    const model = line.selectedModel ?? line.usage?.model ?? null;

    let state = this.sessions.get(runtimeSessionId);
    if (!state) {
      const reappeared = this.knownSessionHashes.has(sessionHash);
      this.knownSessionHashes.add(sessionHash);
      if (this.sessions.size >= 256) {
        const oldest = this.sessions.keys().next().value;
        if (oldest !== undefined) this.sessions.delete(oldest);
      }
      const projectId = projectIdFor(this.id, line.cwd);
      state = {
        runtimeSessionId,
        sessionHash,
        sourceSessionId: sessionHash,
        agentId: runtimeSessionId,
        ...(projectId ? { projectId } : {}),
        name: this.name,
        model,
        announcedModel: null,
        startedAt: line.startedAt ?? timestamp,
        startObserved: line.startedAt !== null,
        lastObservedAt: timestamp,
        endedAt: null,
        reappeared,
      };
      this.sessions.set(runtimeSessionId, state);
      this.push(events, 'agent.started', {
        status: 'active',
        statusProvenance: REPORTED_PROVENANCE,
        name: state.name,
        ...(model ? { model } : {}),
      }, {
        eventId: `agent:${runtimeSessionId}:started`,
        sourceTimestamp: timestamp,
        projectId: state.projectId,
        runtimeSessionId,
        agentId: runtimeSessionId,
      }, context);
    }

    if (state.lastObservedAt === null || Date.parse(timestamp) > Date.parse(state.lastObservedAt)) {
      state.lastObservedAt = timestamp;
    }
    if (state.endedAt !== null && Date.parse(timestamp) > Date.parse(state.endedAt)) state.endedAt = null;
    if (line.startedAt !== null) {
      state.startObserved = true;
      if (state.startedAt === null || Date.parse(line.startedAt) < Date.parse(state.startedAt)) {
        state.startedAt = line.startedAt;
      }
    }
    if (model && model !== state.model) state.model = model;
    if (line.cwd && !state.projectId) {
      const projectId = projectIdFor(this.id, line.cwd);
      if (projectId) state.projectId = projectId;
    }
    if (model && state.announcedModel !== model) {
      state.announcedModel = model;
      this.push(events, 'agent.status', {
        status: 'active',
        statusProvenance: REPORTED_PROVENANCE,
        name: state.name,
        model,
      }, {
        eventId: `agent:${runtimeSessionId}:model:${opaqueId(model)}`,
        sourceTimestamp: timestamp,
        projectId: state.projectId,
        runtimeSessionId,
        agentId: runtimeSessionId,
      }, context);
    }
    return state;
  }

  private recordActivity(
    state: SessionState, sessionId: string, line: CopilotLine, timestamp: Timestamp,
    events: AdapterEvent[], activity: string, status: AgentStatus,
  ): void {
    const activityKey = line.turnId ?? line.id ?? timestamp;
    this.push(events, 'agent.status', {
      status,
      statusProvenance: REPORTED_PROVENANCE,
      name: state.name,
      activity,
      ...(state.model ? { model: state.model } : {}),
    }, {
      eventId: `activity:${state.runtimeSessionId}:${opaqueId(activityKey)}:${status}`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
    }, this.eventContext(sessionId));
  }

  private handleDeltaUsage(
    state: SessionState, sessionId: string, line: CopilotLine, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    const usage = line.usage;
    if (!usage) return;
    // Per-session usage mode is fixed by the first usage source seen; never both.
    // The mode map survives session-metadata eviction.
    if (this.usageModeFor(state.sessionHash) === 'cumulative') return;
    this.rememberUsageMode(state.sessionHash, 'delta');
    const usageKey = line.id ?? `${state.sessionHash}:usage:${timestamp}`;
    if (!this.seenUsage.add(usageKey)) return;
    const model = usage.model ?? state.model;

    const emitted = this.push(events, 'metric.usage', {
      usageMode: 'delta',
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      reasoningTokens: null,
      usageKey,
      attribution: 'self',
      ...(model ? { model } : {}),
      provider: 'github',
    }, {
      eventId: `usage:${state.runtimeSessionId}:${opaqueId(usageKey)}`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
    }, this.eventContext(sessionId));
    if (!emitted) return;

    const totals = this.usageTotals.get(state.runtimeSessionId) ?? emptyTotals();
    addUsage(totals, {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      reasoningTokens: null,
    });
    this.rememberDeltaTotals(state.runtimeSessionId, totals);
    const observed = this.deltaObserved.get(state.runtimeSessionId) ?? emptyObservation();
    if (usage.inputTokens !== null) observed.inputTokens = true;
    if (usage.outputTokens !== null) observed.outputTokens = true;
    if (usage.cacheReadTokens !== null) observed.cacheReadTokens = true;
    if (usage.cacheWriteTokens !== null) observed.cacheWriteTokens = true;
    this.rememberDeltaObserved(state.runtimeSessionId, observed);
  }

  private recordToolStart(
    state: SessionState, sessionId: string, line: CopilotLine, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    const tool = line.tool;
    if (!tool) return;
    const key = `${state.runtimeSessionId}:${tool.name}`;
    const invocationId = line.id ?? `${timestamp}:${tool.name}`;
    if (this.toolState.size >= MAX_TOOL_STATE) {
      const oldest = this.toolState.keys().next().value;
      if (oldest !== undefined) this.toolState.delete(oldest);
    }
    this.toolState.set(key, { name: tool.name, invocationId, startedAt: Date.parse(timestamp) });
    this.push(events, 'tool.started', { tool: tool.name, invocationId }, {
      eventId: `tool:${state.runtimeSessionId}:${opaqueId(invocationId)}:started`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      correlationId: `${this.id}:${state.sessionHash}:${opaqueId(invocationId)}`,
    }, this.eventContext(sessionId));
  }

  private recordToolResult(
    state: SessionState, sessionId: string, line: CopilotLine, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    const tool = line.tool;
    if (!tool) return;
    const key = `${state.runtimeSessionId}:${tool.name}`;
    const known = this.toolState.get(key);
    this.toolState.delete(key);
    const invocationId = known?.invocationId ?? line.id ?? `${timestamp}:${tool.name}`;
    const durationMs = known !== undefined && Number.isFinite(known.startedAt)
      ? Math.max(0, Date.parse(timestamp) - known.startedAt)
      : null;
    const failed = tool.success === false;
    this.push(events, failed ? 'tool.failed' : 'tool.completed', {
      tool: known?.name ?? tool.name,
      invocationId,
      ...(durationMs !== null ? { durationMs } : {}),
    }, {
      eventId: `tool:${state.runtimeSessionId}:${opaqueId(invocationId)}:${failed ? 'failed' : 'completed'}`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      correlationId: `${this.id}:${state.sessionHash}:${opaqueId(invocationId)}`,
      severity: failed ? 'warning' : 'info',
    }, this.eventContext(sessionId));
  }

  private recordSessionError(
    state: SessionState, sessionId: string, line: CopilotLine, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    // Only statusCode selects a fixed reason code; error text is never published.
    const reason = sessionErrorCode(line.statusCode);
    this.health = { status: 'degraded', lastEventAt: this.health.lastEventAt, reason };
    this.push(events, 'adapter.health', { status: 'degraded', lastEventAt: this.health.lastEventAt, reason }, {
      eventId: `error:${state.runtimeSessionId}:${opaqueId(line.id ?? timestamp)}`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      severity: 'warning',
    }, this.eventContext(sessionId));
  }

  private handleShutdown(
    state: SessionState, sessionId: string, line: CopilotLine, timestamp: Timestamp, events: AdapterEvent[],
    fromZero: boolean,
  ): void {
    state.endedAt = timestamp;
    this.push(events, 'agent.stopped', {
      status: 'completed',
      statusProvenance: REPORTED_PROVENANCE,
      name: state.name,
      ...(state.model ? { model: state.model } : {}),
    }, {
      eventId: `agent:${state.runtimeSessionId}:stopped:${opaqueId(line.id ?? timestamp)}`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
    }, this.eventContext(sessionId));

    const mode = this.usageModeFor(state.sessionHash);
    if (mode !== undefined) return;
    // An evicted session that reappears without a remembered usage mode may have
    // emitted deltas earlier; never fall back to its lifetime totals.
    if (state.reappeared) return;
    if (this.startedBeforeBoundary.has(state.sessionHash)) return;
    if (line.modelUsage.length === 0) return;
    // Lifetime modelMetrics are only safe when this poll saw the whole file and
    // the session itself began at/after the WorkSession boundary.
    if (!fromZero) return;
    if (!this.startedWithinBoundary(state)) return;
    this.rememberUsageMode(state.sessionHash, 'cumulative');
    for (const entry of line.modelUsage) {
      this.emitCumulativeUsage(state, sessionId, entry, timestamp, events);
    }
  }

  private emitCumulativeUsage(
    state: SessionState, sessionId: string, entry: CopilotModelUsage, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    const perModel = this.cumulativeFor(state.runtimeSessionId);
    perModel.set(entry.model, { ...entry });

    // The cumulative value can grow after a resume, so identity includes the
    // reported totals; a re-read of the same shutdown still deduplicates.
    const fingerprint = [
      entry.inputTokens ?? 'n', entry.outputTokens ?? 'n',
      entry.cacheReadTokens ?? 'n', entry.cacheWriteTokens ?? 'n',
    ].join(':');
    this.push(events, 'metric.usage', {
      usageMode: 'cumulative',
      inputTokens: entry.inputTokens,
      outputTokens: entry.outputTokens,
      cacheReadTokens: entry.cacheReadTokens,
      cacheWriteTokens: entry.cacheWriteTokens,
      reasoningTokens: null,
      usageKey: `${state.sessionHash}:${entry.model}`,
      counterEpoch: `${state.sessionHash}:${entry.model}`,
      attribution: 'self',
      model: entry.model,
      provider: 'github',
    }, {
      eventId: `usage:${state.runtimeSessionId}:cumulative:${opaqueId(entry.model)}:${fingerprint}`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
    }, this.eventContext(sessionId));
  }

  private rememberDeltaTotals(runtimeSessionId: Id, totals: UsageTotals): void {
    if (!this.usageTotals.has(runtimeSessionId) && this.usageTotals.size >= MAX_USAGE_TOTALS) {
      const oldest = this.usageTotals.keys().next().value;
      if (oldest !== undefined) this.usageTotals.delete(oldest);
    }
    this.usageTotals.set(runtimeSessionId, totals);
  }

  private rememberDeltaObserved(runtimeSessionId: Id, observed: UsageObservation): void {
    if (!this.deltaObserved.has(runtimeSessionId) && this.deltaObserved.size >= MAX_USAGE_TOTALS) {
      const oldest = this.deltaObserved.keys().next().value;
      if (oldest !== undefined) this.deltaObserved.delete(oldest);
    }
    this.deltaObserved.set(runtimeSessionId, observed);
  }

  private usageModeFor(sessionHash: string): UsageMode | undefined {
    const mode = this.usageModeBySession.get(sessionHash);
    if (mode === undefined) return undefined;
    // Refresh LRU position.
    this.usageModeBySession.delete(sessionHash);
    this.usageModeBySession.set(sessionHash, mode);
    return mode;
  }

  private rememberUsageMode(sessionHash: string, mode: UsageMode): void {
    this.usageModeBySession.delete(sessionHash);
    this.usageModeBySession.set(sessionHash, mode);
    while (this.usageModeBySession.size > MAX_USAGE_MODES) {
      const oldest = this.usageModeBySession.keys().next().value;
      if (oldest === undefined) break;
      this.usageModeBySession.delete(oldest);
    }
  }

  private startedWithinBoundary(state: SessionState): boolean {
    if (!state.startObserved || state.startedAt === null || !Number.isFinite(this.boundaryMs)) return false;
    const startedMs = Date.parse(state.startedAt);
    return Number.isFinite(startedMs) && startedMs >= this.boundaryMs;
  }

  private cumulativeFor(runtimeSessionId: Id): Map<string, CopilotModelUsage> {
    let perModel = this.cumulativeUsage.get(runtimeSessionId);
    if (!perModel) {
      if (this.cumulativeUsage.size >= MAX_USAGE_TOTALS) {
        const oldest = this.cumulativeUsage.keys().next().value;
        if (oldest !== undefined) this.cumulativeUsage.delete(oldest);
      }
      perModel = new Map<string, CopilotModelUsage>();
      this.cumulativeUsage.set(runtimeSessionId, perModel);
    }
    return perModel;
  }

  private captureMessage(state: SessionState, line: CopilotLine, timestamp: Timestamp, kind: 'prompt' | 'response'): void {
    const text = line.content;
    if (!text || !this.connection?.captureContent) return;
    const messageId = line.id ?? `${state.sourceSessionId}:${kind}:${timestamp}`;
    const key = contentFingerprint(state.runtimeSessionId, kind, messageId, text);
    if (!this.seenContent.add(key)) return;
    this.contentFor(state.runtimeSessionId).appendOrExtend({
      id: `copilot:${state.runtimeSessionId}:${kind}:${messageId}`,
      kind,
      observedAt: timestamp,
      text: text.slice(0, MAX_MESSAGE_TEXT),
      state: 'complete',
      ...(state.model ? { model: state.model } : {}),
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

  private eventContext(sourceSessionId: string | null): EventContext {
    const connection = this.connection;
    return {
      integrationId: this.id,
      connectionId: connection?.connectionId ?? 'unknown',
      workSessionId: connection?.workSessionId ?? 'unknown',
      sourceVersion: this.sourceVersion,
      method: 'jsonl',
      sourceSessionId: sourceSessionId === null ? null : opaqueId(sourceSessionId),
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
      ? 'A denied Copilot source path was skipped'
      : 'A Copilot session events file could not be read';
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
    tailers: number; sessions: number; outOfBoundaryLines: number; invalidLines: number;
    readFailures: number; sourceVersion: string | null;
  } {
    return {
      tailers: this.tailers.size,
      sessions: this.sessions.size,
      outOfBoundaryLines: this.outOfBoundaryLines,
      invalidLines: this.invalidLines,
      readFailures: this.readFailures,
      sourceVersion: this.sourceVersion,
    };
  }
}

export function createCopilotAdapter(options: PassiveAdapterOptions = {}): CopilotAdapter {
  return new CopilotAdapter(options);
}
