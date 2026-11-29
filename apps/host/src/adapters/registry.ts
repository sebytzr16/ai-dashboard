import { setTimeout as delay } from 'node:timers/promises';
import type { Adapter, AdapterHealthPayload } from '@aidash/contracts';

export interface RetryOptions { signal: AbortSignal; attempts?: number; initialDelayMs?: number; maxDelayMs?: number }

export class AdapterRegistry {
  private readonly factories = new Map<string, () => Adapter>();

  constructor(private readonly reportHealth: (adapterId: string, health: AdapterHealthPayload) => void) {}

  /** Register audited built-in factories only. Instances are isolated per connection. */
  register(adapterId: string, create: () => Adapter): void {
    if (this.factories.has(adapterId)) throw new Error('Adapter ID already registered');
    this.factories.set(adapterId, create);
  }

  create(adapterId: string): Adapter | null {
    try {
      return this.factories.get(adapterId)?.() ?? null;
    } catch {
      this.reportHealth(adapterId, { status: 'failed', lastEventAt: null, reason: 'Adapter initialization failed' });
      return null;
    }
  }

  /** The caller classifies retryable I/O and provides its cancellation signal. */
  async run<T>(adapterId: string, operation: () => Promise<T>, options: RetryOptions): Promise<T | null> {
    const attempts = options.attempts ?? 3;
    let backoff = options.initialDelayMs ?? 250;
    const ceiling = options.maxDelayMs ?? 5000;

    for (let attempt = 1; attempt <= attempts && !options.signal.aborted; attempt++) {
      try {
        return await operation();
      } catch {
        if (options.signal.aborted) return null;
        const lastAttempt = attempt === attempts;
        const wait = Math.min(ceiling, backoff);
        this.reportHealth(adapterId, {
          status: lastAttempt ? 'failed' : 'degraded', lastEventAt: null, reason: 'Adapter operation failed',
          ...(!lastAttempt ? { retryAt: new Date(Date.now() + wait).toISOString() } : {}),
        });
        if (lastAttempt) break;
        try {
          await delay(wait, undefined, { signal: options.signal });
        } catch {
          return null;
        }
        backoff = wait * 2;
      }
    }
    return null;
  }
}
