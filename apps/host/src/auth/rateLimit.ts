/** Bounded sliding-window counter used for pairing and auth attempt rate limits. */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 1024,
    private readonly now: () => number = Date.now,
  ) {}

  /** Record an attempt. Returns false when this attempt exceeds the window. */
  consume(key: string): boolean {
    const now = this.now();
    const bucket = this.prune(key, now);
    if (bucket.length >= this.limit) return false;
    if (!this.hits.has(key)) this.ensureCapacity(now);
    bucket.push(now);
    this.hits.set(key, bucket);
    return true;
  }

  /** Whether the key has already exhausted its window without recording a new hit. */
  isBlocked(key: string): boolean {
    return this.prune(key, this.now()).length >= this.limit;
  }

  private prune(key: string, now: number): number[] {
    const cutoff = now - this.windowMs;
    const bucket = this.hits.get(key);
    if (bucket === undefined) return [];
    const retained = bucket.filter((at) => at > cutoff);
    if (retained.length === 0) this.hits.delete(key);
    else this.hits.set(key, retained);
    return retained;
  }

  /** Drop expired buckets first, then the oldest live bucket, to keep memory bounded. */
  private ensureCapacity(now: number): void {
    if (this.hits.size < this.maxKeys) return;
    const cutoff = now - this.windowMs;
    for (const [key, bucket] of this.hits) {
      if (!bucket.some((at) => at > cutoff)) this.hits.delete(key);
    }
    while (this.hits.size >= this.maxKeys) {
      const oldest = this.hits.keys().next();
      if (oldest.done) break;
      this.hits.delete(oldest.value);
    }
  }
}
