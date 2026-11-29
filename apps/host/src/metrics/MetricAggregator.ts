import type { EventSource, MetricRollup, MetricSample, NormalizedEvent, Quality, Timestamp, UsagePayload } from '@aidash/contracts';

const DEFAULT_BUCKET_SECONDS = 1800; // last 30 minutes at 1 Hz
const DEFAULT_READ_LIMIT = 120;
const MAX_AGENTS = 256;

interface Bucket {
  second: number;
  tokens: number;
  source: EventSource;
  quality: Quality;
}

interface AgentSeries {
  workSessionId: string;
  agentId: string;
  buckets: Bucket[];
  current: Bucket | null;
  baselines: Map<string, number>;
  source: EventSource;
}

function usageTotal(payload: UsagePayload): number {
  return (payload.inputTokens ?? 0) + (payload.outputTokens ?? 0);
}

function isoFromSecond(second: number): Timestamp {
  return new Date(second * 1000).toISOString();
}

function parseMs(timestamp: Timestamp): number | null {
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : null;
}

function qualityRank(quality: Quality): number {
  switch (quality) {
    case 'exact': return 0;
    case 'derived': return 1;
    case 'estimated': return 2;
    case 'stale': return 3;
    default: return 4;
  }
}

/**
 * Downsamples usage into 1 Hz per-agent series. Charts query at ~1 Hz, so a second of raw
 * activity becomes one bounded bucket instead of one point per event.
 */
export class MetricAggregator {
  private readonly agents = new Map<string, AgentSeries>();

  constructor(
    private readonly bucketSeconds = DEFAULT_BUCKET_SECONDS,
    private readonly readLimit = DEFAULT_READ_LIMIT,
  ) {}

  apply(event: NormalizedEvent): void {
    if (event.type !== 'metric.usage') return;
    const agentId = event.agentId ?? event.runtimeSessionId;
    if (!agentId) return;
    const ms = parseMs(event.observedTimestamp);
    if (ms === null) return;
    const second = Math.floor(ms / 1000);
    const payload = event.payload as UsagePayload;
    const series = this.seriesFor(agentId, event.workSessionId, event.source);

    const baselineKey = payload.usageKey ?? `${event.source.integrationId}:${event.source.connectionId}:${payload.model ?? ''}`;
    const total = usageTotal(payload);
    const previous = series.baselines.get(baselineKey);
    let delta = 0;
    if (payload.usageMode === 'cumulative') {
      // The first cumulative observation of a key is the session's opening value;
      // count it from the implicit zero baseline so charts are not blank until a
      // second update arrives. Later updates contribute only their advance.
      delta = previous === undefined ? total : Math.max(0, total - previous);
      series.baselines.set(baselineKey, Math.max(previous ?? 0, total));
    } else if (payload.usageMode === 'delta') {
      delta = Math.max(0, total);
    } else {
      delta = previous === undefined ? 0 : Math.max(0, total - previous);
      series.baselines.set(baselineKey, total);
    }
    if (series.baselines.size > 16) {
      const oldest = series.baselines.keys().next().value;
      if (oldest !== undefined) series.baselines.delete(oldest);
    }
    if (delta <= 0) return;

    const quality = event.quality;
    if (series.current && series.current.second === second) {
      series.current.tokens += delta;
      if (qualityRank(quality) >= qualityRank(series.current.quality)) series.current.quality = quality;
    } else {
      this.closeBucket(series);
      series.current = { second, tokens: delta, source: event.source, quality };
    }
    this.prune(series, second);
  }

  /** Rollups are produced by the projection; this module owns the bounded 1 Hz series. */
  read(): { rollups: readonly MetricRollup[]; samples: readonly MetricSample[] } {
    const samples: MetricSample[] = [];
    // Names match the dashboard store (store/metrics.ts) so Overview charts receive data.
    const kinds: readonly { metric: string; unit: 'tokens' | 'tokens/s' }[] = [
      { metric: 'totalTokens', unit: 'tokens' },
      { metric: 'tokensPerSecond', unit: 'tokens/s' },
    ];
    const sessionBuckets = new Map<string, Map<number, Bucket>>();
    for (const series of this.agents.values()) {
      const recent = series.buckets.slice(-this.readLimit);
      for (const bucket of recent) {
        const periodStart = isoFromSecond(bucket.second);
        const periodEnd = isoFromSecond(bucket.second + 1);
        const asOf = periodEnd;
        for (const kind of kinds) {
          samples.push({
            workSessionId: series.workSessionId,
            agentId: series.agentId,
            metric: kind.metric,
            scope: { kind: 'agent', id: series.agentId },
            source: bucket.source,
            measurement: {
              value: bucket.tokens,
              quality: bucket.quality,
              asOf,
              note: kind.unit === 'tokens'
                ? 'delta tokens observed in one second bucket'
                : 'derived: tokens per one-second bucket',
            },
            unit: kind.unit,
            periodStart,
            periodEnd,
            mode: 'delta',
          });
          if (samples.length >= 512) return { rollups: [], samples };
        }
        const perSession = sessionBuckets.get(series.workSessionId) ?? new Map<number, Bucket>();
        const existing = perSession.get(bucket.second);
        if (existing) {
          existing.tokens += bucket.tokens;
          if (qualityRank(bucket.quality) >= qualityRank(existing.quality)) existing.quality = bucket.quality;
        } else {
          perSession.set(bucket.second, { ...bucket });
        }
        sessionBuckets.set(series.workSessionId, perSession);
      }
    }
    for (const [workSessionId, buckets] of sessionBuckets) {
      const source = [...this.agents.values()].find((series) => series.workSessionId === workSessionId)?.source;
      if (!source) continue;
      const ordered = [...buckets.values()].sort((left, right) => left.second - right.second).slice(-this.readLimit);
      for (const bucket of ordered) {
        const periodStart = isoFromSecond(bucket.second);
        const periodEnd = isoFromSecond(bucket.second + 1);
        for (const kind of kinds) {
          samples.push({
            workSessionId,
            metric: kind.metric,
            scope: { kind: 'workSession', id: workSessionId },
            source,
            measurement: {
              value: bucket.tokens,
              quality: bucket.quality,
              asOf: periodEnd,
              note: kind.unit === 'tokens'
                ? 'derived: sum of agent token deltas in one second bucket'
                : 'derived: aggregate tokens per one-second bucket',
            },
            unit: kind.unit,
            periodStart,
            periodEnd,
            mode: 'delta',
          });
          if (samples.length >= 512) return { rollups: [], samples };
        }
      }
    }
    return { rollups: [], samples };
  }

  purge(workSessionId: string): void {
    for (const [key, series] of this.agents) {
      if (series.workSessionId === workSessionId) this.agents.delete(key);
    }
  }

  count(): number {
    let total = 0;
    for (const series of this.agents.values()) {
      total += series.buckets.length + (series.current ? 1 : 0);
    }
    return total;
  }

  private seriesFor(agentId: string, workSessionId: string, source: EventSource): AgentSeries {
    const key = `${workSessionId}:${agentId}`;
    const existing = this.agents.get(key);
    if (existing) {
      existing.source = source;
      return existing;
    }
    if (this.agents.size >= MAX_AGENTS) {
      const oldest = this.agents.keys().next().value;
      if (oldest !== undefined) this.agents.delete(oldest);
    }
    const created: AgentSeries = {
      workSessionId, agentId, buckets: [], current: null, baselines: new Map(), source,
    };
    this.agents.set(key, created);
    return created;
  }

  private closeBucket(series: AgentSeries): void {
    if (!series.current || series.current.tokens <= 0) {
      series.current = null;
      return;
    }
    series.buckets.push(series.current);
    series.current = null;
  }

  private prune(series: AgentSeries, latestSecond: number): void {
    const cutoff = latestSecond - this.bucketSeconds;
    while (series.buckets.length > 0 && (series.buckets[0]?.second ?? latestSecond) < cutoff) {
      series.buckets.shift();
    }
    while (series.buckets.length > this.bucketSeconds) series.buckets.shift();
  }
}
