/**
 * Injectable time source for the synthetic adapter. Tests drive scenario time
 * through `ManualClock` so no real timer, network or wall clock is involved.
 */
export type MockTimer = unknown;

export interface MockClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): MockTimer;
  clearTimeout(timer: MockTimer): void;
}

export const systemClock: MockClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

interface ManualTimer {
  at: number;
  run: () => void;
}

const MAX_TIMERS_PER_ADVANCE = 250_000;

/** Deterministic clock: time only moves when `advance` is called. */
export class ManualClock implements MockClock {
  private current: number;
  private nextId = 1;
  private readonly timers = new Map<number, ManualTimer>();

  constructor(start: string | number = '2026-01-01T00:00:00.000Z') {
    this.current = typeof start === 'number' ? Math.floor(start) : Date.parse(start);
    if (!Number.isFinite(this.current)) throw new RangeError('Invalid manual clock start value');
  }

  now(): number {
    return this.current;
  }

  setTimeout(callback: () => void, delayMs: number): MockTimer {
    const delay = Number.isFinite(delayMs) ? Math.max(1, Math.floor(delayMs)) : 1;
    const id = this.nextId++;
    this.timers.set(id, { at: this.current + delay, run: callback });
    return id;
  }

  clearTimeout(timer: MockTimer): void {
    if (typeof timer === 'number') this.timers.delete(timer);
  }

  get pendingTimers(): number {
    return this.timers.size;
  }

  /** Runs every timer due up to `target`, in deadline order. Returns timers fired. */
  advance(ms: number): number {
    const target = this.current + (Number.isFinite(ms) ? Math.max(0, Math.floor(ms)) : 0);
    let fired = 0;
    for (;;) {
      let nextId: number | null = null;
      let nextAt = Number.POSITIVE_INFINITY;
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && (timer.at < nextAt || (timer.at === nextAt && nextId !== null && id < nextId))) {
          nextId = id;
          nextAt = timer.at;
        }
      }
      if (nextId === null) break;
      const timer = this.timers.get(nextId);
      this.timers.delete(nextId);
      if (!timer) continue;
      this.current = timer.at;
      timer.run();
      fired += 1;
      if (fired > MAX_TIMERS_PER_ADVANCE) throw new Error('ManualClock.advance exceeded its timer budget');
    }
    this.current = target;
    return fired;
  }
}
