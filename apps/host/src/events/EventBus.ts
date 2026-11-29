import type { AdapterEvent, NormalizedEvent } from '@aidash/contracts';

export type EnqueueResult = 'queued' | 'duplicate' | 'inactive' | 'sensitive' | 'too_large' | 'overloaded';

export class EventBus {
  private queue: AdapterEvent[] = [];
  private readonly seen = new Set<string>();
  private scheduled = false;
  private sequence = 0;

  constructor(
    private readonly acceptSession: (id: string) => boolean,
    private readonly deliver: (event: NormalizedEvent) => void,
    private readonly maxPending = 128,
    private readonly maxSeen = 2048,
    private readonly maxEventBytes = 4096,
  ) {}

  /** Accepts trusted, normalized adapter output. Adapter boundaries must validate raw input. */
  enqueue(event: AdapterEvent): EnqueueResult {
    if (!this.acceptSession(event.workSessionId)) return 'inactive';
    if (event.containsSensitiveContent) return 'sensitive';
    if (Buffer.byteLength(JSON.stringify(event)) > this.maxEventBytes) return 'too_large';
    if (this.seen.has(event.eventId)) return 'duplicate';
    if (this.queue.length >= this.maxPending) return 'overloaded';

    this.seen.add(event.eventId);
    if (this.seen.size > this.maxSeen) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    this.queue.push(event);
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
      if (!this.acceptSession(event.workSessionId)) continue;
      this.deliver({
        ...event,
        observedTimestamp: new Date().toISOString(),
        hostSequence: ++this.sequence,
      });
    }
  }

  /** Called after closing blocks ingestion and before a new session can start. */
  purge(): void {
    this.queue = [];
    this.seen.clear();
  }
}
