import { setTimeout as delay } from 'node:timers/promises';
import type { Adapter, AdapterHealthPayload } from '@aidash/contracts';
import { createClaudeCodeAdapter } from './claude-code/index.js';
import { createCodexAdapter } from './codex/index.js';

export interface RetryOptions { signal: AbortSignal; attempts?: number; initialDelayMs?: number; maxDelayMs?: number }

export interface SuperviseOptions extends RetryOptions {
  /** Invoked after a successful open, before the adapter run loop waits for abort. */
  onReady?: (adapter: Adapter) => void;
  /** Extra delay ceiling for restart attempts after `open` fails. */
  restartMaxDelayMs?: number;
}

export interface BuiltInAdapterRegistration {
  adapterId: string;
  registered: boolean;
  reason?: string;
}

function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

export class AdapterRegistry {
  private readonly factories = new Map<string, () => Adapter>();
  private readonly unavailable = new Map<string, string>();

  constructor(private readonly reportHealth: (adapterId: string, health: AdapterHealthPayload) => void) {}

  /** Register audited built-in factories only. Instances are isolated per connection. */
  register(adapterId: string, create: () => Adapter): void {
    if (this.factories.has(adapterId)) throw new Error('Adapter ID already registered');
    this.factories.set(adapterId, create);
    this.unavailable.delete(adapterId);
  }

  has(adapterId: string): boolean {
    return this.factories.has(adapterId);
  }

  ids(): readonly string[] {
    return [...this.factories.keys()];
  }

  /** Records an honest "not available in this build" state for diagnostics. */
  markUnavailable(adapterId: string, reason: string): void {
    this.unavailable.set(adapterId, reason);
    this.reportHealth(adapterId, { status: 'disconnected', lastEventAt: null, reason });
  }

  unavailableReason(adapterId: string): string | null {
    return this.unavailable.get(adapterId) ?? null;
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

  /**
   * Keeps one adapter instance alive with bounded exponential restart backoff.
   *
   * `open` must connect and subscribe the instance, then return a closer. A
   * failed open is isolated: health is degraded, the caller gets a retryAt, and
   * the loop restarts after the bounded delay. The returned promise settles when
   * the signal aborts (the run is owned by the caller's connection lifecycle).
   */
  async supervise(
    adapterId: string,
    open: (adapter: Adapter) => Promise<() => void | Promise<void>>,
    options: SuperviseOptions,
  ): Promise<void> {
    const initialDelay = Math.max(1, options.initialDelayMs ?? 500);
    const ceiling = Math.max(initialDelay, options.restartMaxDelayMs ?? options.maxDelayMs ?? 30_000);
    let backoff = initialDelay;

    while (!options.signal.aborted) {
      if (!this.factories.has(adapterId)) {
        this.reportHealth(adapterId, { status: 'failed', lastEventAt: null, reason: 'Adapter is not registered' });
        return;
      }

      const adapter = this.create(adapterId);
      if (!adapter) {
        this.reportHealth(adapterId, {
          status: 'failed', lastEventAt: null, reason: 'Adapter initialization failed',
          retryAt: new Date(Date.now() + backoff).toISOString(),
        });
        try {
          await delay(backoff, undefined, { signal: options.signal });
        } catch {
          return;
        }
        backoff = Math.min(ceiling, backoff * 2);
        continue;
      }

      let close: (() => void | Promise<void>) | null = null;
      try {
        close = await open(adapter);
        this.reportHealth(adapterId, { status: 'healthy', lastEventAt: null });
        options.onReady?.(adapter);
        backoff = initialDelay;
        await untilAborted(options.signal);
      } catch {
        if (options.signal.aborted) break;
        this.reportHealth(adapterId, {
          status: 'degraded', lastEventAt: null, reason: 'Adapter start failed; restart scheduled',
          retryAt: new Date(Date.now() + backoff).toISOString(),
        });
        try {
          await delay(backoff, undefined, { signal: options.signal });
        } catch {
          break;
        }
        backoff = Math.min(ceiling, backoff * 2);
      } finally {
        if (close) {
          try {
            await close();
          } catch {
            this.reportHealth(adapterId, { status: 'degraded', lastEventAt: null, reason: 'Adapter stop failed' });
          }
        }
        try {
          await adapter.disconnect();
        } catch {
          // Disconnect failures are surfaced as health, never thrown to the host.
          this.reportHealth(adapterId, { status: 'degraded', lastEventAt: null, reason: 'Adapter disconnect failed' });
        }
      }
    }
  }
}

/**
 * Registers the audited built-in passive adapters. Registration is isolated per
 * adapter so one broken factory cannot prevent the others from starting.
 */
export async function registerBuiltInAdapters(registry: AdapterRegistry): Promise<readonly BuiltInAdapterRegistration[]> {
  const results: BuiltInAdapterRegistration[] = [];

  const register = (adapterId: string, create: () => Adapter): void => {
    try {
      registry.register(adapterId, create);
      results.push({ adapterId, registered: true });
    } catch {
      const reason = 'Adapter registration failed';
      registry.markUnavailable(adapterId, reason);
      results.push({ adapterId, registered: false, reason });
    }
  };

  register('claude-code', () => createClaudeCodeAdapter());
  register('codex', () => createCodexAdapter());

  // W8B INTEGRATION POINT — W8b owns ./opencode/.
  // Once that module exists its intended static registration is exactly:
  //   import { createOpenCodeAdapter } from './opencode/index.js';
  // Until then a non-literal, bundler-ignored dynamic import keeps this branch
  // buildable while resolving to the real factory automatically once it lands.
  const openCodeSpecifier = ['./opencode', 'index.js'].join('/');
  try {
    const module = await import(/* @vite-ignore */ openCodeSpecifier) as { createOpenCodeAdapter?: unknown };
    if (typeof module.createOpenCodeAdapter !== 'function') throw new Error('missing factory');
    const createOpenCodeAdapter = module.createOpenCodeAdapter as () => Adapter;
    register('opencode', createOpenCodeAdapter);
  } catch {
    const reason = 'OpenCode adapter module is not available in this build';
    registry.markUnavailable('opencode', reason);
    results.push({ adapterId: 'opencode', registered: false, reason });
  }

  return results;
}
