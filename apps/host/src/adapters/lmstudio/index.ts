import { createHash } from 'node:crypto';
import { opendirSync } from 'node:fs';
import type { Dir, Dirent, Stats } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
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

const MAX_LISTED_ENTRIES = 5000;
const MAX_FILES = 500;
const MAX_LISTED_SESSIONS = 128;
const MAX_SESSIONS = 256;
const MAX_BASELINES = 512;
const MAX_USAGE_TOTALS = 64;
const MAX_CONTENT_AGENTS = 32;
const MAX_MESSAGE_TEXT = 16_384;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
/** Shared read allowance for one poll; files beyond it are deferred to later polls. */
const MAX_POLL_READ_BYTES = 16 * 1024 * 1024;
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

interface PollBudget {
  remainingBytes: number;
}

/** Raw shape of one message at the moment the WorkSession started. */
interface BaselineMessage {
  /** Number of versions the source entry carried. */
  versionCount: number;
  /** Version that was selected then. */
  versionIndex: number;
  /** Steps in that selected version. */
  stepCount: number;
}

/** Metadata-only snapshot of a conversation as it existed before the boundary. */
interface ConversationBaseline {
  /** Number of raw message entries, including shapes the parser skips. */
  messageCount: number;
  messages: Map<number, BaselineMessage>;
}

/** Per-session counters plus which of them the source has actually reported. */
interface SessionUsage {
  totals: UsageTotals;
  inputObserved: boolean;
  outputObserved: boolean;
}

export interface LmStudioAdapterOptions extends PassiveAdapterOptions {
  /** Explicit conversation roots; defaults to lmStudioRoots({ home: homeDir }). */
  roots?: readonly string[];
  /** Refuse to parse files larger than this many bytes; clamped to the 8 MiB ceiling. */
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
 * Whole-file JSON is re-read only when mtime or size changed; files above the
 * hard 8 MiB ceiling are skipped and counted in diagnostics. Reads share a
 * 16 MiB per-poll allowance, and files that do not fit are retried on a later
 * poll. One runtime session and agent map to one conversation file; the session
 * id is a hash of the file path relative to its root, never the chat name.
 *
 * WorkSession boundary: connect() records a metadata-only baseline for every
 * existing conversation (message count and, per message, version/step counts).
 * Only turns and steps beyond that baseline are emitted, so an old conversation
 * that receives a new message never republishes its history or its text. A
 * conversation first seen after connect counts as new only when its createdAt is
 * at or after the boundary; otherwise it is baselined the same way. Stable event
 * and usage identities keep a re-read from double counting.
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
  private readonly baselines = new Map<string, ConversationBaseline>();
  private readonly usageBySession = new Map<Id, SessionUsage>();
  private readonly contentByAgent = new Map<Id, BoundedContentBuffer>();
  private readonly seenEvents = new BoundedIdSet(20_000);
  private readonly seenUsage = new BoundedIdSet(20_000);
  private readonly seenContent = new BoundedIdSet(5000);
  private connection: ConnectionOptions | null = null;
  private health: AdapterHealthPayload = { status: 'disconnected', lastEventAt: null };
  private boundaryMs = Number.NaN;
  private lastDiscoveryAt = 0;
  /** Rotating start offset so a poll that exhausts the read budget resumes fairly. */
  private pollCursor = 0;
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
    // The configurable limit can only tighten the hard ceiling, never raise it.
    const requested = options.maxFileBytes !== undefined && Number.isFinite(options.maxFileBytes)
      ? Math.trunc(options.maxFileBytes)
      : MAX_FILE_BYTES;
    this.maxFileBytes = Math.min(Math.max(1, requested), MAX_FILE_BYTES);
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
    this.baselines.clear();
    this.usageBySession.clear();
    this.purgeContent();
    this.seenEvents.clear();
    this.seenUsage.clear();
    this.seenContent.clear();
    this.seededFiles = 0;
    this.seededBytes = 0;
    this.pollCursor = 0;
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
    const usage = this.usageBySession.get(runtimeSessionId);
    if (!usage) return null;
    const state = this.sessions.get(runtimeSessionId);
    return {
      usageMode: 'cumulative',
      // A counter the source never reported stays unavailable; it is not zero.
      inputTokens: usage.inputObserved ? usage.totals.inputTokens : null,
      outputTokens: usage.outputObserved ? usage.totals.outputTokens : null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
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
      if (this.files.size === 0) {
        this.pushHealth(events, 'degraded', 'No readable LM Studio conversations found');
      }
      const now = Date.now();
      if (now - this.lastDiscoveryAt >= this.discoveryIntervalMs) {
        this.lastDiscoveryAt = now;
        await this.discover(false);
      }
      const entries = [...this.files];
      // One shared allowance per poll: files that do not fit are retried on a later
      // poll, starting where this one stopped.
      const budget: PollBudget = { remainingBytes: MAX_POLL_READ_BYTES };
      const start = entries.length > 0 ? this.pollCursor % entries.length : 0;
      this.pollCursor = entries.length > 0 ? (start + 1) % entries.length : 0;
      for (let offset = 0; offset < entries.length; offset++) {
        if (connection.signal.aborted) break;
        const entry = entries[(start + offset) % entries.length];
        if (!entry) continue;
        await this.pollFile(entry[0], entry[1], events, budget);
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

  private async pollFile(
    filePath: string, state: FileState, events: AdapterEvent[], budget: PollBudget,
  ): Promise<void> {
    if (this.isHiddenSourcePath(filePath)) return;
    let info: Stats;
    try {
      info = await this.guard.statFile(filePath);
    } catch (error) {
      if (isMissingFile(error)) {
        this.files.delete(filePath);
        this.baselines.delete(state.fileId);
        return;
      }
      this.noteReadFailure(error, events);
      return;
    }
    if (info.mtimeMs === state.mtimeMs && info.size === state.size) return;

    if (info.size > this.maxFileBytes) {
      // The signature is consumed so an oversize document is not re-read every poll.
      state.mtimeMs = info.mtimeMs;
      state.size = info.size;
      this.oversizeFiles++;
      return;
    }
    // Not enough allowance left in this poll: leave the signature untouched and retry
    // the change on a later poll instead of reading past the budget.
    if (info.size > budget.remainingBytes) return;

    // The signature is consumed even when the file is unreadable or malformed, so a
    // permanently broken document cannot turn every poll into a full re-read.
    state.mtimeMs = info.mtimeMs;
    state.size = info.size;

    let text: string;
    try {
      const read = await this.readFileText(filePath, Math.min(this.maxFileBytes, budget.remainingBytes));
      text = read.text;
      budget.remainingBytes = Math.max(0, budget.remainingBytes - read.bytesRead);
    } catch (error) {
      if (isMissingFile(error)) {
        this.files.delete(filePath);
        this.baselines.delete(state.fileId);
        return;
      }
      this.noteReadFailure(error, events);
      return;
    }

    const conversation = parseDocument(text);
    if (!conversation) {
      this.invalidFiles++;
      return;
    }
    try {
      this.processConversation(state.fileId, conversation, events);
    } catch (error) {
      this.noteReadFailure(error, events);
    }
  }

  private async discover(seed: boolean): Promise<void> {
    const discovered = await this.discoverFiles();
    const present = new Set(discovered.map((file) => file.path));
    for (const [filePath, state] of [...this.files]) {
      if (present.has(filePath)) continue;
      this.files.delete(filePath);
      this.baselines.delete(state.fileId);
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
    for (const item of pending) {
      const handled = await this.seedFile(item.path, item.state);
      // A file the seed budget did not reach is read (and baselined) by the first poll.
      if (!handled) {
        item.state.mtimeMs = -1;
        item.state.size = -1;
      }
    }
  }

  /**
   * Records the metadata-only baseline of a pre-existing document: how many
   * messages it had and, per message, how many versions/steps. A later re-read
   * of the same conversation therefore only reports turns added during this
   * WorkSession, and content of the baselined turns is never captured.
   *
   * Bounded by file count and total bytes. Returns true when the document was
   * consumed (including invalid ones), false when the seed budget deferred it.
   */
  private async seedFile(filePath: string, state: FileState): Promise<boolean> {
    if (this.isHiddenSourcePath(filePath)) return true;
    // Out of seed slots: leave the file for the first poll instead of pretending it was read.
    if (this.seededFiles >= MAX_SEED_FILES) return false;
    if (state.size > this.maxFileBytes) {
      this.oversizeFiles++;
      return true;
    }
    if (this.seededBytes + state.size > MAX_SEED_BYTES) return false;
    this.seededFiles++;
    this.seededBytes += state.size;
    let text: string;
    try {
      text = (await this.readFileText(filePath, this.maxFileBytes)).text;
    } catch (error) {
      if (!isMissingFile(error)) this.noteReadFailure(error);
      return true;
    }
    const conversation = parseDocument(text);
    if (!conversation) return true;
    this.recordBaseline(state.fileId, conversation);
    return true;
  }

  /**
   * Bounded discovery that walks one directory entry at a time instead of
   * materializing whole listings. Dot-prefixed segments (LM Studio's
   * `.internal`) are rejected, as are symlinked/junctioned directories.
   */
  private async discoverFiles(): Promise<DiscoveredFile[]> {
    const files: DiscoveredFile[] = [];
    let listed = 0;

    const visit = async (root: string, directory: string, realDirectory: string, depth: number): Promise<void> => {
      if (depth > MAX_DEPTH || listed >= MAX_LISTED_ENTRIES || files.length >= MAX_FILES) return;
      let handle: Dir;
      try {
        handle = opendirSync(directory);
      } catch {
        return;
      }
      try {
        for (;;) {
          if (listed >= MAX_LISTED_ENTRIES || files.length >= MAX_FILES) return;
          let entry: Dirent | null;
          try {
            entry = handle.readSync();
          } catch {
            return;
          }
          if (entry === null) return;
          listed++;
          // Directories and files below a dot segment are never inspected.
          if (entry.name.startsWith('.')) continue;
          if (entry.isSymbolicLink()) continue;
          const fullPath = join(directory, entry.name);
          if (entry.isDirectory()) {
            if (!this.guard.isAllowed(fullPath)) continue;
            // Never descend into a linked directory (junctions included on Windows).
            const childReal = await this.unalteredRealPath(realDirectory, entry.name, fullPath);
            if (childReal === null) continue;
            await visit(root, fullPath, childReal, depth + 1);
          } else if (entry.isFile() && entry.name.toLowerCase().endsWith(LM_STUDIO_CONVERSATION_SUFFIX)) {
            if (!this.guard.isAllowed(fullPath) || this.isHiddenSourcePath(fullPath)) continue;
            files.push({ path: fullPath, fileId: fileIdFor(root, fullPath) });
          }
        }
      } finally {
        try {
          handle.closeSync();
        } catch {
          // Already closed or unreadable: nothing left to release.
        }
      }
    };

    for (const root of this.roots) {
      if (files.length >= MAX_FILES) break;
      const realRoot = (await this.realPathOrNull(root)) ?? resolve(root);
      await visit(root, root, realRoot, 0);
    }
    return files;
  }

  /** True when any path segment below a known root starts with a dot. */
  private isHiddenSourcePath(filePath: string): boolean {
    for (const root of this.roots) {
      const rel = relative(resolve(root), resolve(filePath));
      if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
      return rel.split(/[\\/]+/).some((segment) => segment.length > 0 && segment.startsWith('.'));
    }
    // Not under any root: treat as unreadable rather than trusting the caller.
    return true;
  }

  private async realPathOrNull(filePath: string): Promise<string | null> {
    try {
      return await realpath(filePath);
    } catch {
      return null;
    }
  }

  /**
   * Returns the real path of a child directory, or null when the entry is
   * linked/junctioned and must not be descended into.
   */
  private async unalteredRealPath(parentReal: string, name: string, fullPath: string): Promise<string | null> {
    let info: Stats;
    try {
      info = await lstat(fullPath);
    } catch {
      return null;
    }
    if (info.isSymbolicLink()) return null;
    if (process.platform !== 'win32') return resolve(fullPath);
    const real = await this.realPathOrNull(fullPath);
    if (real === null) return null;
    // A junction's real path points somewhere else; a short-name prefix is
    // expected to differ, so compare against the parent's real path instead.
    return real.toLowerCase() === join(parentReal, name).toLowerCase() ? real : null;
  }

  /** Reads at most `maxBytes` from the start of the file, never past the allowance. */
  private async readFileText(filePath: string, maxBytes: number): Promise<{ text: string; bytesRead: number }> {
    const handle = await this.guard.openReadOnly(filePath);
    try {
      const chunks: Buffer[] = [];
      let total = 0;
      for (;;) {
        const remaining = maxBytes - total;
        if (remaining <= 0) break;
        const size = Math.min(this.chunkBytes, remaining);
        const buffer = Buffer.allocUnsafe(size);
        const { bytesRead } = await handle.read(buffer, 0, size, null);
        if (bytesRead <= 0) break;
        chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
        total += bytesRead;
      }
      return { text: Buffer.concat(chunks, total).toString('utf8'), bytesRead: total };
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  private processConversation(
    fileId: string, conversation: LmStudioConversation, events: AdapterEvent[],
  ): void {
    const connection = this.connection;
    if (!connection) return;
    const activityMs = latestActivityMs(conversation);
    if (activityMs === null || !this.withinBoundaryMs(activityMs)) {
      this.outOfBoundaryFiles++;
      if (!this.baselines.has(fileId)) this.recordBaseline(fileId, conversation);
      return;
    }

    const baseline = this.baselines.get(fileId) ?? null;
    if (baseline === null && !this.withinBoundaryMs(conversation.createdAtMs)) {
      // First sighting after connect: only a conversation created at or after the
      // boundary is new. An older one is baselined so its historical turns are never
      // republished with the latest activity timestamp.
      this.recordBaseline(fileId, conversation);
      return;
    }

    const plan = conversation.messages.map((message) => {
      const seen = baseline?.messages.get(message.index);
      const isNew = baseline === null
        || message.index >= baseline.messageCount
        || (seen !== undefined && message.versionCount > seen.versionCount);
      // Steps present at baseline stay baselined. Selecting a version that already
      // existed then reveals nothing new, so its steps are ignored too.
      const stepFloor = isNew
        ? 0
        : seen === undefined || message.versionIndex !== seen.versionIndex
          ? Number.POSITIVE_INFINITY
          : seen.stepCount;
      return { message, isNew, stepFloor };
    });

    const hasNewTurn = plan.some(({ message, isNew, stepFloor }) => {
      if (message.role === 'user') return isNew;
      if (message.role !== 'assistant') return false;
      return isNew || message.steps.some((step, index) => index >= stepFloor && step.stats !== null);
    });
    if (!hasNewTurn) {
      this.recordBaseline(fileId, conversation);
      return;
    }

    const timestamp = new Date(activityMs).toISOString();
    const runtimeSessionId = this.runtimeIdFor(connection, fileId);
    const context = this.eventContext(fileId);
    const state = this.ensureSession(fileId, conversation, timestamp, events);
    const model = conversation.modelIdentifier ?? state.model;
    const usage = this.usageFor(runtimeSessionId);

    for (const { message, isNew, stepFloor } of plan) {
      const messageId = `${fileId}:${message.index}`;
      if (message.role === 'user') {
        if (!isNew) continue;
        const created = this.emit(events, 'prompt.created', { messageId, redacted: true }, {
          eventId: `prompt:${runtimeSessionId}:${messageId}`,
          sourceTimestamp: timestamp,
          runtimeSessionId,
          agentId: runtimeSessionId,
        }, context);
        if (created) this.captureContent(runtimeSessionId, 'prompt', messageId, timestamp, message.content);
        continue;
      }
      if (message.role !== 'assistant') continue;

      if (isNew) {
        this.emit(events, 'response.completed', {
          messageId,
          ...(model ? { model } : {}),
          redacted: true,
        }, {
          eventId: `response:${runtimeSessionId}:${messageId}:completed`,
          sourceTimestamp: timestamp,
          runtimeSessionId,
          agentId: runtimeSessionId,
        }, context);
      }

      for (const [stepIndex, step] of message.steps.entries()) {
        if (stepIndex < stepFloor) continue;
        const stats = step.stats;
        if (!stats) continue;
        const inputTokens = stats.promptTokensCount;
        const outputTokens = stats.predictedTokensCount;
        // No counter at all is an observation of nothing, not a zero.
        if (inputTokens === null && outputTokens === null) continue;
        const usageKey = `${fileId}:${message.index}:${message.versionIndex}:${stepIndex}`;
        if (!this.seenUsage.add(usageKey)) continue;

        addUsage(usage.totals, {
          inputTokens, outputTokens, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null,
        });
        if (inputTokens !== null) usage.inputObserved = true;
        if (outputTokens !== null) usage.outputObserved = true;
        this.rememberUsage(runtimeSessionId, usage);

        this.emit(events, 'metric.usage', {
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

      // Content is captured for turns reported during this WorkSession only.
      if (isNew && message.steps.some((step) => step.stats !== null)) {
        this.captureContent(runtimeSessionId, 'response', messageId, timestamp, responseText(message));
      }
    }

    if (conversation.tokenCount !== null) {
      this.emit(events, 'metric.context', {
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

    this.recordBaseline(fileId, conversation);
  }

  /** Stores the metadata-only shape a conversation had before this WorkSession saw it. */
  private recordBaseline(fileId: string, conversation: LmStudioConversation): void {
    const messages = new Map<number, BaselineMessage>();
    for (const message of conversation.messages) {
      messages.set(message.index, {
        versionCount: message.versionCount,
        versionIndex: message.versionIndex,
        stepCount: message.steps.length,
      });
    }
    if (!this.baselines.has(fileId) && this.baselines.size >= MAX_BASELINES) {
      const oldest = this.baselines.keys().next().value;
      if (oldest !== undefined) this.baselines.delete(oldest);
    }
    this.baselines.set(fileId, { messageCount: conversation.messageCount, messages });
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
      this.emit(events, 'agent.started', {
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
        this.emit(events, 'agent.status', {
          status: 'active',
          statusProvenance: { quality: 'exact', method: 'reported' },
          name: AGENT_NAME,
          model,
        }, {
          // The source model string is hashed like every other source value in an id.
          eventId: `agent:${runtimeSessionId}:model:${digest16(model)}`,
          sourceTimestamp: timestamp,
          runtimeSessionId,
          agentId: runtimeSessionId,
        }, context);
      }
    }
    return state;
  }

  private usageFor(runtimeSessionId: Id): SessionUsage {
    return this.usageBySession.get(runtimeSessionId) ?? {
      totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
      inputObserved: false,
      outputObserved: false,
    };
  }

  private rememberUsage(runtimeSessionId: Id, usage: SessionUsage): void {
    if (!this.usageBySession.has(runtimeSessionId) && this.usageBySession.size >= MAX_USAGE_TOTALS) {
      const oldest = this.usageBySession.keys().next().value;
      if (oldest !== undefined) this.usageBySession.delete(oldest);
    }
    this.usageBySession.set(runtimeSessionId, usage);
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
    events: AdapterEvent[], type: K, payload: EventPayloads[K], details: EventDetails, context: EventContext,
  ): boolean {
    if (!this.seenEvents.add(details.eventId)) return false;
    events.push(makeEvent(context, type, payload, details));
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
    this.emit(events, 'adapter.health', { status, lastEventAt: this.health.lastEventAt, reason }, {
      eventId: `health:${this.id}:${connection.connectionId}:${this.readFailures}:${status}`,
      severity: status === 'failed' ? 'critical' : 'warning',
    }, this.eventContext(null));
  }
}

/** Opaque identity for a source string: sha256 hex, first 16 chars. */
function digest16(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/** Stable conversation identity: a digest of the path relative to its root, never the chat name. */
function fileIdFor(root: string, filePath: string): string {
  const relativePath = relative(root, filePath).replace(/\\/g, '/');
  return digest16(process.platform === 'win32' ? relativePath.toLowerCase() : relativePath);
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
