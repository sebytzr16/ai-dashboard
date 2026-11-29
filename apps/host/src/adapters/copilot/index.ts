import { readdir } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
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

interface SessionState {
  runtimeSessionId: Id;
  sourceSessionId: string;
  agentId: Id;
  projectId?: Id;
  name: string;
  model: string | null;
  announcedModel: string | null;
  startedAt: Timestamp | null;
  lastObservedAt: Timestamp | null;
  endedAt: Timestamp | null;
  /** assistant.usage lines seen for this session (delta mode wins). */
  sawDeltaUsage: boolean;
  /** shutdown modelMetrics were already used for this session (never both modes). */
  sawCumulativeUsage: boolean;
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
 * Usage mode is per session: assistant.usage deltas when they exist, otherwise
 * session.shutdown.modelMetrics as cumulative values. The two are never mixed.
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
  private readonly cumulativeUsage = new Map<Id, Map<string, UsageTotals>>();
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

  constructor(options: PassiveAdapterOptions = {}) {
    const roots = options.homeDir
      // An explicit home must stay hermetic: do not let the process environment redirect it.
      ? copilotRoots({ home: options.homeDir, env: {}, platform: process.platform })
      : copilotRoots({ home: homedir(), env: process.env, platform: process.platform });
    this.rootDir = roots[0] ?? join(homedir(), '.copilot', 'session-state');
    this.discoveryIntervalMs = Math.max(0, options.discoveryIntervalMs ?? 5000);
    this.chunkBytes = Math.max(1, options.chunkBytes ?? DEFAULT_READ_CHUNK_BYTES);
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
    this.cumulativeUsage.clear();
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
    let totals: UsageTotals | null = null;
    if (cumulative) {
      totals = emptyTotals();
      for (const entry of cumulative.values()) addUsage(totals, entry);
    } else {
      totals = this.usageTotals.get(runtimeSessionId) ?? null;
    }
    if (!totals) return null;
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
      for (const [filePath, tailer] of [...this.tailers]) {
        if (connection.signal.aborted) break;
        let result: JsonlPollResult;
        try {
          result = await tailer.poll();
        } catch (error) {
          if (isMissingFile(error)) {
            this.tailers.delete(filePath);
            continue;
          }
          this.noteReadFailure(error, events);
          continue;
        }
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
    } catch (error) {
      this.noteReadFailure(error, events);
    }

    if (events.some((event) => event.type !== 'adapter.health')) {
      this.health = { status: 'healthy', lastEventAt: events.at(-1)?.sourceTimestamp ?? new Date().toISOString() };
    }
    return events;
  }

  private async discover(seedAtEnd: boolean, events?: AdapterEvent[]): Promise<void> {
    const files = await this.discoverFiles();
    for (const filePath of files) {
      if (this.tailers.has(filePath)) continue;
      if (this.tailers.size >= this.maxTailers) break;
      const tailer = new IncrementalJsonlTailer(filePath, this.guard, this.chunkBytes);
      try {
        await tailer.seed(seedAtEnd);
        this.tailers.set(filePath, tailer);
      } catch (error) {
        if (isMissingFile(error)) continue;
        // A symlinked events.jsonl is skipped by policy, not reported as a failure.
        if (error instanceof PathDeniedError && error.reason === 'symbolic link') continue;
        this.noteReadFailure(error, events);
      }
    }
  }

  private async discoverFiles(): Promise<string[]> {
    let entries: Dirent[];
    try {
      entries = await readdir(this.rootDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const files: string[] = [];
    let sessionDirs = 0;
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (sessionDirs >= MAX_SESSION_DIRS || files.length >= MAX_FILES) break;
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      sessionDirs++;
      const filePath = join(this.rootDir, entry.name, SESSION_EVENTS_FILE);
      if (!this.guard.isAllowed(filePath)) continue;
      files.push(filePath);
    }
    return files;
  }

  private handleLine(filePath: string, line: CopilotLine, events: AdapterEvent[]): void {
    const connection = this.connection;
    if (!connection) return;
    if (line.copilotVersion) this.sourceVersion = line.copilotVersion;
    const timestamp = line.timestamp;
    if (!timestamp || !this.withinBoundary(timestamp)) {
      this.outOfBoundaryLines++;
      return;
    }

    const sessionId = line.sessionId ?? sessionIdFromPath(filePath);
    const state = this.ensureSession(sessionId, line, timestamp, events);
    const context = this.eventContext(sessionId);

    if (line.currentTokens !== null) {
      this.push(events, 'metric.context', { usedTokens: line.currentTokens, maxTokens: null }, {
        eventId: `context:${state.runtimeSessionId}:${line.id ?? timestamp}`,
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
          eventId: `abort:${state.runtimeSessionId}:${line.id ?? timestamp}`,
          sourceTimestamp: timestamp,
          projectId: state.projectId,
          runtimeSessionId: state.runtimeSessionId,
          agentId: state.agentId,
        }, context);
        break;
      case 'session.shutdown':
        this.handleShutdown(state, sessionId, line, timestamp, events);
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
    const runtimeSessionId = `${this.id}:${connection.connectionId}:${sessionId}`;
    const context = this.eventContext(sessionId);
    const model = line.selectedModel ?? line.usage?.model ?? null;

    let state = this.sessions.get(runtimeSessionId);
    if (!state) {
      if (this.sessions.size >= 256) {
        const oldest = this.sessions.keys().next().value;
        if (oldest !== undefined) this.sessions.delete(oldest);
      }
      const projectId = projectIdFor(this.id, line.cwd);
      state = {
        runtimeSessionId,
        sourceSessionId: sessionId,
        agentId: runtimeSessionId,
        ...(projectId ? { projectId } : {}),
        name: this.name,
        model,
        announcedModel: null,
        startedAt: line.startedAt ?? timestamp,
        lastObservedAt: timestamp,
        endedAt: null,
        sawDeltaUsage: false,
        sawCumulativeUsage: false,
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
    const observedStart = line.startedAt ?? timestamp;
    if (state.startedAt === null || Date.parse(observedStart) < Date.parse(state.startedAt)) state.startedAt = observedStart;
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
        eventId: `agent:${runtimeSessionId}:model:${model}`,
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
      eventId: `activity:${state.runtimeSessionId}:${activityKey}:${status}`,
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
    if (state.sawCumulativeUsage) return;
    const usageKey = line.id ?? `${sessionId}:usage:${timestamp}`;
    if (!this.seenUsage.add(usageKey)) return;
    state.sawDeltaUsage = true;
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
      eventId: `usage:${state.runtimeSessionId}:${usageKey}`,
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
      eventId: `tool:${state.runtimeSessionId}:${invocationId}:started`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      correlationId: `${this.id}:${sessionId}:${invocationId}`,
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
      eventId: `tool:${state.runtimeSessionId}:${invocationId}:${failed ? 'failed' : 'completed'}`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      correlationId: `${this.id}:${sessionId}:${invocationId}`,
      severity: failed ? 'warning' : 'info',
    }, this.eventContext(sessionId));
  }

  private recordSessionError(
    state: SessionState, sessionId: string, line: CopilotLine, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    // errorType and statusCode only; the free-text message is never parsed.
    const detail = line.errorType ?? 'unknown error';
    const reason = line.statusCode !== null
      ? `Copilot session error: ${detail} (${line.statusCode})`
      : `Copilot session error: ${detail}`;
    this.health = { status: 'degraded', lastEventAt: this.health.lastEventAt, reason };
    this.push(events, 'adapter.health', { status: 'degraded', lastEventAt: this.health.lastEventAt, reason }, {
      eventId: `error:${state.runtimeSessionId}:${line.id ?? timestamp}`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      severity: 'warning',
    }, this.eventContext(sessionId));
  }

  private handleShutdown(
    state: SessionState, sessionId: string, line: CopilotLine, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    state.endedAt = timestamp;
    this.push(events, 'agent.stopped', {
      status: 'completed',
      statusProvenance: REPORTED_PROVENANCE,
      name: state.name,
      ...(state.model ? { model: state.model } : {}),
    }, {
      eventId: `agent:${state.runtimeSessionId}:stopped:${line.id ?? timestamp}`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
    }, this.eventContext(sessionId));

    if (state.sawDeltaUsage || state.sawCumulativeUsage) return;
    if (line.modelUsage.length === 0) return;
    state.sawCumulativeUsage = true;
    for (const entry of line.modelUsage) {
      this.emitCumulativeUsage(state, sessionId, entry, timestamp, events);
    }
  }

  private emitCumulativeUsage(
    state: SessionState, sessionId: string, entry: CopilotModelUsage, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    const perModel = this.cumulativeFor(state.runtimeSessionId);
    perModel.set(entry.model, {
      inputTokens: entry.inputTokens ?? 0,
      outputTokens: entry.outputTokens ?? 0,
      cacheReadTokens: entry.cacheReadTokens ?? 0,
      cacheWriteTokens: entry.cacheWriteTokens ?? 0,
      reasoningTokens: 0,
    });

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
      usageKey: `${sessionId}:${entry.model}`,
      counterEpoch: `${sessionId}:${entry.model}`,
      attribution: 'self',
      model: entry.model,
      provider: 'github',
    }, {
      eventId: `usage:${state.runtimeSessionId}:cumulative:${entry.model}:${fingerprint}`,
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

  private cumulativeFor(runtimeSessionId: Id): Map<string, UsageTotals> {
    let perModel = this.cumulativeUsage.get(runtimeSessionId);
    if (!perModel) {
      if (this.cumulativeUsage.size >= MAX_USAGE_TOTALS) {
        const oldest = this.cumulativeUsage.keys().next().value;
        if (oldest !== undefined) this.cumulativeUsage.delete(oldest);
      }
      perModel = new Map<string, UsageTotals>();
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
