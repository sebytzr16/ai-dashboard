import { setTimeout as delay } from 'node:timers/promises';

/**
 * Adaptive poll cadence for passive adapters.
 *
 * 1 s while the source keeps changing, back off to 15 s while it is unchanged,
 * and an exponential cooldown (bounded) after errors. The scheduler owns only
 * timing; the task classifies each poll outcome.
 */

export type PollOutcome = 'changed' | 'unchanged' | 'error';

export interface PollSchedulerOptions {
  fastDelayMs?: number;
  idleDelayMs?: number;
  errorInitialDelayMs?: number;
  errorMaxDelayMs?: number;
}

export class PollScheduler {
  readonly fastDelayMs: number;
  readonly idleDelayMs: number;
  readonly errorInitialDelayMs: number;
  readonly errorMaxDelayMs: number;
  private lastOutcome: PollOutcome = 'unchanged';
  private errorStreak = 0;

  constructor(options: PollSchedulerOptions = {}) {
    this.fastDelayMs = Math.max(1, options.fastDelayMs ?? 1000);
    this.idleDelayMs = Math.max(this.fastDelayMs, options.idleDelayMs ?? 15_000);
    this.errorInitialDelayMs = Math.max(1, options.errorInitialDelayMs ?? 2000);
    this.errorMaxDelayMs = Math.max(this.errorInitialDelayMs, options.errorMaxDelayMs ?? 60_000);
  }

  get errorCount(): number {
    return this.errorStreak;
  }

  /** Delay for the next poll based on the most recent outcome. */
  get delayMs(): number {
    if (this.lastOutcome === 'error') {
      const factor = 2 ** Math.max(0, this.errorStreak - 1);
      return Math.min(this.errorMaxDelayMs, this.errorInitialDelayMs * factor);
    }
    return this.lastOutcome === 'changed' ? this.fastDelayMs : this.idleDelayMs;
  }

  record(outcome: PollOutcome): number {
    this.lastOutcome = outcome;
    this.errorStreak = outcome === 'error' ? this.errorStreak + 1 : 0;
    return this.delayMs;
  }

  /** Runs until the signal aborts. Task exceptions are classified as poll errors. */
  async run(task: () => Promise<PollOutcome> | PollOutcome, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let outcome: PollOutcome;
      try {
        outcome = await task();
      } catch {
        outcome = 'error';
      }
      if (signal.aborted) return;
      try {
        await delay(this.record(outcome), undefined, { signal });
      } catch {
        return;
      }
    }
  }

  /** Starts the loop and returns a stop function. Stops if the external signal aborts. */
  start(task: () => Promise<PollOutcome> | PollOutcome, signal?: AbortSignal): () => void {
    const controller = new AbortController();
    const onAbort = (): void => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    void this.run(task, controller.signal);
    return () => {
      signal?.removeEventListener('abort', onAbort);
      controller.abort();
    };
  }
}
