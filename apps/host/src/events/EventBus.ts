import { isEventType, isQuality, SCHEMA_VERSION } from '@aidash/contracts';
import type { AdapterEvent, NormalizedEvent, Quality } from '@aidash/contracts';

export type EnqueueResult =
  | 'queued' | 'duplicate' | 'semantic_duplicate' | 'inactive' | 'sensitive' | 'too_large' | 'invalid' | 'overloaded';

export interface EventBusStats {
  enqueued: number;
  delivered: number;
  duplicates: number;
  semanticDuplicates: number;
  lateDiscarded: number;
  overloaded: number;
  sensitive: number;
  tooLarge: number;
  truncated: number;
  invalid: number;
}

interface UsageSemantic {
  integrationId: string;
  mode: 'cumulative' | 'delta' | 'snapshot';
  fingerprint: string;
  total: number;
}

function byteLength(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value));
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Recursively clones a value, shortening every string to `limit` characters. */
function truncateDeep<T>(value: T, limit: number): T {
  if (typeof value === 'string') return (value.length > limit ? value.slice(0, limit) : value) as T;
  if (Array.isArray(value)) return value.map((item) => truncateDeep(item, limit)) as T;
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source)) out[key] = truncateDeep(source[key], limit);
    return out as T;
  }
  return value;
}

function usageTotal(payload: { inputTokens?: number | null; outputTokens?: number | null; cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null; reasoningTokens?: number | null }): number {
  return (payload.inputTokens ?? 0) + (payload.outputTokens ?? 0) + (payload.cacheReadTokens ?? 0) +
    (payload.cacheWriteTokens ?? 0) + (payload.reasoningTokens ?? 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isQualityValue(value: unknown): value is Quality {
  return isQuality(value);
}

/** Bounded ingestion queue. The host alone assigns observation time and sequence. */
export class EventBus {
  private queue: AdapterEvent[] = [];
  private readonly seen = new Set<string>();
  private readonly usageSeen = new Map<string, UsageSemantic>();
  private scheduled = false;
  private sequence = 0;
  private stats: EventBusStats = {
    enqueued: 0, delivered: 0, duplicates: 0, semanticDuplicates: 0, lateDiscarded: 0,
    overloaded: 0, sensitive: 0, tooLarge: 0, truncated: 0, invalid: 0,
  };

  constructor(
    private readonly acceptEvent: (workSessionId: string, event: AdapterEvent) => boolean,
    private readonly deliver: (event: NormalizedEvent) => void,
    private readonly maxPending = 128,
    private readonly maxSeen = 2048,
    private readonly maxEventBytes = 4096,
    private readonly maxUsageSeen = 2048,
  ) {}

  /** Accepts trusted, normalized adapter output. Adapter boundaries must validate raw input. */
  enqueue(event: AdapterEvent): EnqueueResult {
    if (!this.validate(event)) return this.reject('invalid');
    if (!this.acceptEvent(event.workSessionId, event)) return this.reject('inactive');
    if (event.containsSensitiveContent) return this.reject('sensitive');
    if (this.seen.has(event.eventId)) return this.reject('duplicate');
    if (this.isSemanticDuplicate(event)) return this.reject('semantic_duplicate');

    const fitted = this.fit(event);
    if (!fitted) return this.reject('too_large');
    if (fitted !== event) this.stats.truncated++;

    if (this.queue.length >= this.maxPending) return this.reject('overloaded');

    this.remember(this.seen, event.eventId, this.maxSeen);
    this.rememberUsage(event);
    this.queue.push(fitted);
    this.stats.enqueued++;
    if (!this.scheduled) {
      this.scheduled = true;
      queueMicrotask(() => this.flush());
    }
    return 'queued';
  }

  /** Runs synchronously so acceptance, projection, and in-memory retention share an ordering boundary. */
  flush(): void {
    const pending = this.queue;
    this.queue = [];
    this.scheduled = false;
    for (const event of pending) {
      // Session or integration enablement may have changed while queued.
      if (!this.acceptEvent(event.workSessionId, event)) {
        this.stats.lateDiscarded++;
        continue;
      }
      this.deliver({
        ...event,
        observedTimestamp: new Date().toISOString(),
        hostSequence: ++this.sequence,
      });
      this.stats.delivered++;
    }
  }

  discardPending(keep: (event: AdapterEvent) => boolean): void {
    const previousSize = this.queue.length;
    this.queue = this.queue.filter(keep);
    this.stats.lateDiscarded += previousSize - this.queue.length;
  }

  /**
   * Forgets duplicate-detection watermarks whose integration is rejected by
   * `keep`. After a disable, the next cumulative observation from that source
   * must be accepted and re-baselined instead of being treated as a duplicate.
   */
  forgetUsage(keep: (integrationId: string) => boolean): void {
    for (const [key, semantic] of [...this.usageSeen]) {
      if (!keep(semantic.integrationId)) this.usageSeen.delete(key);
    }
  }

  /** Called after closing blocks ingestion and before a new session can start. */
  purge(): void {
    this.queue = [];
    this.seen.clear();
    this.usageSeen.clear();
    this.stats = {
      enqueued: 0, delivered: 0, duplicates: 0, semanticDuplicates: 0, lateDiscarded: 0,
      overloaded: 0, sensitive: 0, tooLarge: 0, truncated: 0, invalid: 0,
    };
  }

  statsSnapshot(): Readonly<EventBusStats> {
    return { ...this.stats };
  }

  pending(): number {
    return this.queue.length;
  }

  private reject(result: EnqueueResult): EnqueueResult {
    switch (result) {
      case 'duplicate': this.stats.duplicates++; break;
      case 'semantic_duplicate': this.stats.semanticDuplicates++; break;
      case 'inactive': this.stats.lateDiscarded++; break;
      case 'overloaded': this.stats.overloaded++; break;
      case 'sensitive': this.stats.sensitive++; break;
      case 'too_large': this.stats.tooLarge++; break;
      case 'invalid': this.stats.invalid++; break;
      default: break;
    }
    return result;
  }

  private validate(event: AdapterEvent): boolean {
    if (!isRecord(event)) return false;
    if (typeof event.eventId !== 'string' || event.eventId.length === 0 || event.eventId.length > 512) return false;
    if (typeof event.workSessionId !== 'string' || event.workSessionId.length === 0 || event.workSessionId.length > 256) {
      return false;
    }
    if (!isEventType(event.type)) return false;
    if (event.schemaVersion !== SCHEMA_VERSION) return false;
    if (typeof event.containsSensitiveContent !== 'boolean') return false;
    if (!isRecord(event.source) || typeof event.source.integrationId !== 'string' ||
        typeof event.source.connectionId !== 'string') return false;
    if (!isRecord(event.payload)) return false;
    if (!['info', 'warning', 'critical'].includes(event.severity)) return false;
    if (!isQualityValue(event.quality)) return false;
    const sourceTimestamp = event.sourceTimestamp;
    if (sourceTimestamp !== undefined &&
        (typeof sourceTimestamp !== 'string' || !Number.isFinite(Date.parse(sourceTimestamp)))) return false;
    return true;
  }

  /** Same semantic usage step arriving from overlapping source paths is counted once. */
  private isSemanticDuplicate(event: AdapterEvent): boolean {
    const semantic = this.usageSemantic(event);
    if (!semantic) return false;
    const previous = this.usageSeen.get(semantic.key);
    if (!previous) return false;
    if (semantic.value.mode === 'cumulative') return semantic.value.total <= previous.total;
    return previous.fingerprint === semantic.value.fingerprint;
  }

  private usageSemantic(event: AdapterEvent): { key: string; value: UsageSemantic } | null {
    if (event.type !== 'metric.usage') return null;
    const payload = event.payload;
    const turn = payload.usageKey ?? event.correlationId;
    if (!turn) return null;
    const key = [
      event.source.integrationId, event.source.connectionId,
      event.agentId ?? event.runtimeSessionId ?? 'root', turn, payload.counterEpoch ?? '0',
    ].join(':');
    return {
      key,
      value: {
        integrationId: event.source.integrationId,
        mode: payload.usageMode,
        fingerprint: [payload.inputTokens, payload.outputTokens, payload.cacheReadTokens,
          payload.cacheWriteTokens, payload.reasoningTokens, payload.usageMode].join('|'),
        total: usageTotal(payload),
      },
    };
  }

  private rememberUsage(event: AdapterEvent): void {
    const semantic = this.usageSemantic(event);
    if (!semantic) return;
    this.usageSeen.delete(semantic.key);
    this.usageSeen.set(semantic.key, semantic.value);
    this.trim(this.usageSeen, this.maxUsageSeen);
  }

  private remember<T>(set: Set<T>, value: T, max: number): void {
    set.add(value);
    while (set.size > max) {
      const oldest = set.values().next().value;
      if (oldest === undefined) break;
      set.delete(oldest);
    }
  }

  private trim<K, V>(map: Map<K, V>, max: number): void {
    while (map.size > max) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  /** Truncates oversized payloads instead of silently dropping a lifecycle observation. */
  private fit(event: AdapterEvent): AdapterEvent | null {
    if (byteLength(event) <= this.maxEventBytes) return event;
    // Keep a complete milestone replacement atomic. Check its byte budget separately
    // from the envelope so ordinary events retain the existing size limit.
    if ((event.type === 'task.started' || event.type === 'task.updated' || event.type === 'task.completed')
      && event.payload.milestones !== undefined) {
      const { milestones, ...payload } = event.payload;
      const bounded = Array.isArray(milestones) && milestones.length <= 50
        && milestones.every((item) => typeof item?.label === 'string' && item.label.length <= 200);
      if (bounded && byteLength(milestones) <= 36 * 1024
        && byteLength({ ...event, payload }) <= this.maxEventBytes) return event;
      return null;
    }
    for (const limit of [512, 128, 32, 8]) {
      const candidate = truncateDeep(event, limit);
      const provenance = {
        ...(candidate.provenance ?? { quality: candidate.quality, method: 'derived' as const }),
        note: 'payload truncated to host size cap',
      };
      const marked = { ...candidate, provenance } as unknown as AdapterEvent;
      if (byteLength(marked) <= this.maxEventBytes) return marked;
    }
    return null;
  }
}
