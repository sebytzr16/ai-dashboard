import { readdir } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CAPABILITY_KEYS } from '@aidash/contracts';
import type {
  Adapter, AdapterBackfill, AdapterCapabilities, AdapterDetection, AdapterEvent, AdapterHealthPayload,
  ConnectionOptions, ConversationPage, EventPayloads, EventType, Id, RuntimeSession, Timestamp, UsagePayload,
} from '@aidash/contracts';
import {
  BoundedContentBuffer, BoundedIdSet, DERIVED_PROVENANCE, REPORTED_PROVENANCE, addUsage, contentFingerprint,
  makeEvent, projectIdFor, type EventContext, type EventDetails, type UsageTotals,
} from '../shared/eventSupport.js';
import { IncrementalJsonlTailer, DEFAULT_READ_CHUNK_BYTES, type JsonlPollResult } from '../shared/incrementalJsonl.js';
import { PathDeniedError, PathGuard } from '../shared/pathGuard.js';
import { createRootGuard, type PassiveAdapterOptions } from '../shared/passiveOptions.js';
import { PollScheduler } from '../shared/pollScheduler.js';
import {
  SUPPORTED_CLAUDE_VERSIONS, parseClaudeLine, sessionIdFromPath, textFromBlocks, type ClaudeLine,
} from './parse.js';

const MAX_PROJECT_DIRS = 200;
const MAX_FILES = 500;
const MAX_LISTED_SESSIONS = 128;
const MAX_TOOL_STATE = 2048;
const MAX_CONTENT_AGENTS = 32;
const MAX_MESSAGE_TEXT = 16_384;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface SessionState {
  runtimeSessionId: Id;
  sourceSessionId: string;
  agentId: Id;
  parentAgentId: Id | null;
  projectId?: Id;
  name: string;
  model: string | null;
  announcedModel: string | null;
  startedAt: Timestamp | null;
  lastObservedAt: Timestamp | null;
  inferred: boolean;
}

interface ToolState {
  name: string;
  startedAt: number | null;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}

/**
 * Passive read-only Claude Code adapter.
 *
 * Sources: ~/.claude/projects/<slug>/*.jsonl and optional
 * <slug>/<sessionId>/subagents/*.jsonl. Field mapping was verified read-only
 * against this machine's installed format on 2026-11-28 (key names/types only);
 * no transcript content was copied. Writes nothing and sends nothing.
 *
 * WorkSession boundary: connect() seeds every existing file at EOF, and any
 * line older than the boundary is discarded, so a new session never re-imports
 * prior prompts (T13). Truncation/rotation reseeds from byte 0; stable event
 * and usage identities keep already-counted usage from being counted twice.
 *
 * Prompt/response text is never placed in an event payload. With capture
 * enabled it lives only in a bounded per-agent RAM buffer served through
 * getMessageHistory; without capture the buffer stays empty.
 */
export class ClaudeCodeAdapter implements Adapter {
  readonly id: Id = 'claude-code';
  readonly name = 'Claude Code';
  readonly supportedVersions: readonly string[] = SUPPORTED_CLAUDE_VERSIONS;

  private readonly rootDir: string;
  private readonly discoveryIntervalMs: number;
  private readonly chunkBytes: number;
  private readonly maxTailers: number;
  private readonly guard: PathGuard;
  private readonly tailers = new Map<string, IncrementalJsonlTailer>();
  private readonly sessions = new Map<Id, SessionState>();
  private readonly toolState = new Map<string, ToolState>();
  private readonly usageTotals = new Map<Id, UsageTotals>();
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
    this.rootDir = join(options.homeDir ?? homedir(), '.claude', 'projects');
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
        return { detected: false, sourceVersion: this.sourceVersion, permissionRequired: false, reason: 'Claude Code project path is not a directory' };
      }
      return { detected: true, sourceVersion: this.sourceVersion, permissionRequired: false };
    } catch {
      return { detected: false, sourceVersion: null, permissionRequired: false, reason: 'Claude Code project directory not found or not readable' };
    }
  }

  async connect(options: ConnectionOptions): Promise<void> {
    if (this.connection && !this.connection.signal.aborted) throw new Error('Claude Code adapter is already connected');
    await this.disconnect();
    this.connection = options;
    this.boundaryMs = Date.parse(options.boundary.startedAt);
    this.health = { status: 'connecting', lastEventAt: null };
    await this.discover(true);
    this.lastDiscoveryAt = Date.now();
    const found = this.tailers.size;
    this.health = found > 0
      ? { status: 'healthy', lastEventAt: null }
      : { status: 'degraded', lastEventAt: null, reason: 'No readable Claude Code session logs found' };
  }

  async disconnect(): Promise<void> {
    this.connection = null;
    this.tailers.clear();
    this.sessions.clear();
    this.toolState.clear();
    this.usageTotals.clear();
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
    if (!connection || connection.signal.aborted) throw new Error('Claude Code adapter is not connected');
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
    const supported = new Set<string>(['sessions', 'messageContents', 'messageMetadata', 'tokenTotals', 'toolCalls', 'subagents', 'status']);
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
      provider: 'anthropic',
    };
  }

  /** Runs one bounded poll. Public for deterministic tests and the supervisor's wiring. */
  async collect(): Promise<readonly AdapterEvent[]> {
    const connection = this.connection;
    if (!connection || connection.signal.aborted) return [];
    const events: AdapterEvent[] = [];

    try {
      if (this.tailers.size === 0) {
        this.pushHealth(events, 'degraded', 'No readable Claude Code session logs found');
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
          const line = parseClaudeLine(record.value);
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
        this.noteReadFailure(error, events);
      }
    }
  }

  private async discoverFiles(): Promise<string[]> {
    const files: string[] = [];
    const add = (filePath: string): void => {
      if (files.length >= MAX_FILES) return;
      if (!filePath.toLowerCase().endsWith('.jsonl')) return;
      if (!this.guard.isAllowed(filePath)) return;
      if (!files.includes(filePath)) files.push(filePath);
    };

    let projectEntries: Dirent[];
    try {
      projectEntries = await readdir(this.rootDir, { withFileTypes: true });
    } catch {
      return files;
    }

    let projectCount = 0;
    let subagentDirs = 0;
    for (const projectEntry of projectEntries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (projectCount >= MAX_PROJECT_DIRS || files.length >= MAX_FILES) break;
      if (!projectEntry.isDirectory() || projectEntry.isSymbolicLink()) continue;
      projectCount++;
      const projectDir = join(this.rootDir, projectEntry.name);
      let entries: Dirent[];
      try {
        entries = await readdir(projectDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        if (entry.isFile()) add(join(projectDir, entry.name));
        else if (entry.isDirectory() && UUID_PATTERN.test(entry.name) && subagentDirs < MAX_PROJECT_DIRS) {
          subagentDirs++;
          await this.addSubagentFiles(join(projectDir, entry.name, 'subagents'), add);
        }
      }
    }
    return files;
  }

  private async addSubagentFiles(subagentsDir: string, add: (filePath: string) => void): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(subagentsDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isFile() && !entry.isSymbolicLink()) add(join(subagentsDir, entry.name));
    }
  }

  private handleLine(filePath: string, line: ClaudeLine, events: AdapterEvent[]): void {
    const connection = this.connection;
    if (!connection) return;
    if (line.version) this.sourceVersion = line.version;
    const timestamp = line.timestamp;
    if (!timestamp || !this.withinBoundary(timestamp)) {
      this.outOfBoundaryLines++;
      return;
    }

    const pathInfo = sessionIdFromPath(filePath);
    const sessionId = line.sessionId ?? pathInfo.sessionId;
    const state = this.ensureSession(sessionId, pathInfo, line, timestamp, events);

    if (line.type === 'assistant' || line.role === 'assistant') {
      this.handleAssistant(state, sessionId, line, timestamp, events);
    } else if (line.type === 'user' || line.role === 'user') {
      this.handleUser(state, sessionId, line, timestamp, events);
    }
  }

  private ensureSession(
    sessionId: string,
    pathInfo: ReturnType<typeof sessionIdFromPath>,
    line: ClaudeLine,
    timestamp: Timestamp,
    events: AdapterEvent[],
  ): SessionState {
    const connection = this.connection;
    if (!connection) throw new Error('not connected');
    const context = this.eventContext(sessionId);

    const agentKey = pathInfo.subagent
      ? `${sessionId}:sub:${pathInfo.agentKey}`
      : line.isSidechain
        ? `${sessionId}:side:${line.agentId ?? 'sidechain'}`
        : sessionId;
    const runtimeSessionId = `${this.id}:${connection.connectionId}:${agentKey}`;
    const parentAgentId = pathInfo.subagent || line.isSidechain
      ? `${this.id}:${connection.connectionId}:${sessionId}`
      : null;
    const inferred = !pathInfo.subagent && line.isSidechain;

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
        parentAgentId,
        ...(projectId ? { projectId } : {}),
        name: pathInfo.subagent ? 'Claude Code subagent' : inferred ? 'Claude Code sidechain' : 'Claude Code',
        model: line.model,
        announcedModel: null,
        startedAt: timestamp,
        lastObservedAt: timestamp,
        inferred,
      };
      this.sessions.set(runtimeSessionId, state);
      this.push(events, 'agent.started', {
        status: 'active',
        statusProvenance: inferred ? DERIVED_PROVENANCE : REPORTED_PROVENANCE,
        name: state.name,
        ...(line.model ? { model: line.model } : {}),
      }, {
        eventId: `agent:${runtimeSessionId}:started`,
        sourceTimestamp: timestamp,
        projectId: state.projectId,
        runtimeSessionId,
        agentId: runtimeSessionId,
        parentAgentId: parentAgentId ?? undefined,
      }, context);
    }

    state.lastObservedAt = timestamp;
    if (state.startedAt === null || Date.parse(timestamp) < Date.parse(state.startedAt)) state.startedAt = timestamp;
    if (line.model && line.model !== state.model) state.model = line.model;
    if (line.cwd && !state.projectId) {
      const projectId = projectIdFor(this.id, line.cwd);
      if (projectId) state.projectId = projectId;
    }
    if (line.model && state.announcedModel !== line.model) {
      state.announcedModel = line.model;
      this.push(events, 'agent.status', {
        status: 'active',
        statusProvenance: state.inferred ? DERIVED_PROVENANCE : REPORTED_PROVENANCE,
        name: state.name,
        model: line.model,
      }, {
        eventId: `agent:${runtimeSessionId}:model:${line.model}`,
        sourceTimestamp: timestamp,
        projectId: state.projectId,
        runtimeSessionId,
        agentId: runtimeSessionId,
        parentAgentId: state.parentAgentId ?? undefined,
      }, context);
    }
    return state;
  }

  private handleAssistant(state: SessionState, sessionId: string, line: ClaudeLine, timestamp: Timestamp, events: AdapterEvent[]): void {
    const context = this.eventContext(sessionId);
    const usage = line.usage;
    const messageId = line.messageId ?? line.requestId ?? line.uuid
      ?? `${timestamp}:${usage?.inputTokens ?? 'na'}:${usage?.outputTokens ?? 'na'}`;

    if (line.messageId) {
      this.push(events, 'response.started', {
        messageId: line.messageId,
        ...(line.model ? { model: line.model } : {}),
      }, {
        eventId: `response:${state.runtimeSessionId}:${line.messageId}:started`,
        sourceTimestamp: timestamp,
        projectId: state.projectId,
        runtimeSessionId: state.runtimeSessionId,
        agentId: state.agentId,
        parentAgentId: state.parentAgentId ?? undefined,
      }, context);
    }

    if (line.messageId && line.stopReason) {
      this.push(events, 'response.completed', {
        messageId: line.messageId,
        ...(line.model ? { model: line.model } : {}),
      }, {
        eventId: `response:${state.runtimeSessionId}:${line.messageId}:completed`,
        sourceTimestamp: timestamp,
        projectId: state.projectId,
        runtimeSessionId: state.runtimeSessionId,
        agentId: state.agentId,
        parentAgentId: state.parentAgentId ?? undefined,
      }, context);
    }

    if (usage && this.seenUsage.add(`claude-code:${sessionId}:${messageId}`)) {
      const emitted = this.push(events, 'metric.usage', {
        usageMode: 'delta',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        reasoningTokens: usage.reasoningTokens,
        usageKey: `claude-code:${sessionId}:${messageId}`,
        attribution: 'self',
        ...(line.model ? { model: line.model } : {}),
        provider: 'anthropic',
      }, {
        eventId: `usage:${state.runtimeSessionId}:${messageId}`,
        sourceTimestamp: timestamp,
        projectId: state.projectId,
        runtimeSessionId: state.runtimeSessionId,
        agentId: state.agentId,
        parentAgentId: state.parentAgentId ?? undefined,
      }, context);
      if (emitted) {
        const parts = [usage.inputTokens, usage.cacheReadTokens, usage.cacheWriteTokens];
        const usedTokens = parts.some((value) => value === null) ? null : parts.reduce<number>((sum, value) => sum + (value ?? 0), 0);
        this.push(events, 'metric.context', { usedTokens, maxTokens: null }, {
          eventId: `context:${state.runtimeSessionId}:${messageId}`,
          sourceTimestamp: timestamp,
          projectId: state.projectId,
          runtimeSessionId: state.runtimeSessionId,
          agentId: state.agentId,
          parentAgentId: state.parentAgentId ?? undefined,
          quality: 'derived',
        }, context);

        const totals = this.usageTotals.get(state.runtimeSessionId) ?? {
          inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
        };
        addUsage(totals, usage);
        this.usageTotals.set(state.runtimeSessionId, totals);
      }
    }

    for (const block of line.blocks) {
      if (block.type === 'tool_use' && block.id && block.name) {
        this.recordToolStart(state, sessionId, block.id, block.name, timestamp, events);
      }
    }

    const text = textFromBlocks(line.blocks, 'text');
    if (text && line.messageId && this.connection?.captureContent) {
      const key = contentFingerprint(state.runtimeSessionId, 'response', line.messageId, text);
      if (this.seenContent.add(key)) {
        this.contentFor(state.runtimeSessionId).appendOrExtend({
          id: `claude:${state.runtimeSessionId}:response:${line.messageId}`,
          kind: 'response',
          observedAt: timestamp,
          text: text.slice(0, MAX_MESSAGE_TEXT),
          state: line.stopReason ? 'complete' : 'partial',
          ...(line.model ? { model: line.model } : {}),
        });
      }
    }
  }

  private handleUser(state: SessionState, sessionId: string, line: ClaudeLine, timestamp: Timestamp, events: AdapterEvent[]): void {
    const context = this.eventContext(sessionId);
    for (const block of line.blocks) {
      if (block.type === 'tool_result' && block.toolUseId) {
        this.recordToolResult(state, sessionId, block.toolUseId, block.isError, timestamp, events);
      }
    }

    const text = textFromBlocks(line.blocks, 'text');
    if (!text) return;
    const messageId = line.uuid ?? `${sessionId}:${timestamp}`;
    this.push(events, 'prompt.created', {
      messageId,
      ...(line.model ? { model: line.model } : {}),
    }, {
      eventId: `prompt:${state.runtimeSessionId}:${messageId}`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      parentAgentId: state.parentAgentId ?? undefined,
    }, context);

    if (this.connection?.captureContent) {
      const key = contentFingerprint(state.runtimeSessionId, 'prompt', messageId, text);
      if (this.seenContent.add(key)) {
        this.contentFor(state.runtimeSessionId).appendOrExtend({
          id: `claude:${state.runtimeSessionId}:prompt:${messageId}`,
          kind: 'prompt',
          observedAt: timestamp,
          text: text.slice(0, MAX_MESSAGE_TEXT),
          state: 'complete',
        });
      }
    }
  }

  private recordToolStart(
    state: SessionState, sessionId: string, toolUseId: string, tool: string, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    const key = `${state.runtimeSessionId}:${toolUseId}`;
    if (this.toolState.size >= MAX_TOOL_STATE) {
      const oldest = this.toolState.keys().next().value;
      if (oldest !== undefined) this.toolState.delete(oldest);
    }
    this.toolState.set(key, { name: tool, startedAt: Date.parse(timestamp) });
    this.push(events, 'tool.started', { tool, invocationId: toolUseId }, {
      eventId: `tool:${state.runtimeSessionId}:${toolUseId}:started`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      parentAgentId: state.parentAgentId ?? undefined,
      correlationId: `${this.id}:${sessionId}:${toolUseId}`,
    }, this.eventContext(sessionId));
  }

  private recordToolResult(
    state: SessionState, sessionId: string, toolUseId: string, failed: boolean, timestamp: Timestamp, events: AdapterEvent[],
  ): void {
    const key = `${state.runtimeSessionId}:${toolUseId}`;
    const known = this.toolState.get(key);
    this.toolState.delete(key);
    const durationMs = known !== undefined && known.startedAt !== null
      ? Math.max(0, Date.parse(timestamp) - known.startedAt)
      : null;
    const payload = {
      tool: known?.name ?? 'tool',
      invocationId: toolUseId,
      ...(durationMs !== null ? { durationMs } : {}),
    };
    this.push(events, failed ? 'tool.failed' : 'tool.completed', payload, {
      eventId: `tool:${state.runtimeSessionId}:${toolUseId}:${failed ? 'failed' : 'completed'}`,
      sourceTimestamp: timestamp,
      projectId: state.projectId,
      runtimeSessionId: state.runtimeSessionId,
      agentId: state.agentId,
      parentAgentId: state.parentAgentId ?? undefined,
      correlationId: `${this.id}:${sessionId}:${toolUseId}`,
      severity: failed ? 'warning' : 'info',
    }, this.eventContext(sessionId));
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
    const reason = error instanceof PathDeniedError ? 'A denied source path was skipped' : 'A Claude Code session log could not be read';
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

export function createClaudeCodeAdapter(options: PassiveAdapterOptions = {}): ClaudeCodeAdapter {
  return new ClaudeCodeAdapter(options);
}
