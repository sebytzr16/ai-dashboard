import type {
  EventSource, MetricRollup, MetricSample, MetricScope, NormalizedEvent, Quality, Timestamp, UsagePayload,
} from '@aidash/contracts';
import { DEMO_PRICE_CURRENCY, DEMO_PRICE_NOTE, demoPriceFor } from './demoPrices.js';

const DEFAULT_BUCKET_SECONDS = 1800; // last 30 minutes at 1 Hz
const DEFAULT_READ_LIMIT = 120;
const MAX_AGENTS = 256;
/** Sample budget per read, leaving headroom under the projection's 512-sample cap. */
const SAMPLE_BUDGET = 460;
/** Agent series carry tokens per one-second bucket; overview sparklines read this name. */
const AGENT_METRIC = 'tokensPerSecond';
/** WorkSession series keep both the running token total and the aggregate rate. */
const SESSION_KINDS: readonly { metric: string; unit: 'tokens' | 'tokens/s'; note: string }[] = [
  {
    metric: 'totalTokens',
    unit: 'tokens',
    note: 'derived: sum of agent token deltas in one second bucket',
  },
  {
    metric: 'tokensPerSecond',
    unit: 'tokens/s',
    note: 'derived: aggregate tokens per one-second bucket',
  },
];

interface Bucket {
  second: number;
  tokens: number;
  source: EventSource;
  quality: Quality;
}

interface UsageTotals {
  model: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
}

interface AgentSeries {
  workSessionId: string;
  agentId: string;
  buckets: Bucket[];
  current: Bucket | null;
  baselines: Map<string, number>;
  /** Cumulative counters per usage key, used only for the estimated demo cost. */
  totals: Map<string, UsageTotals>;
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
    this.trackTotals(series, baselineKey, payload);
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
    const now = new Date().toISOString();
    const agents = [...this.agents.values()];
    const sessionBuckets = new Map<string, Map<number, Bucket>>();
    const sessionCosts = new Map<string, { amount: number; source: EventSource }>();
    const budget = this.readBudget(agents.length);

    // Per-agent series first so every agent in a group gets a trend, then session rollups.
    for (const series of agents) {
      const recent = series.buckets.slice(-budget.perAgent);
      for (const bucket of recent) {
        const periodStart = isoFromSecond(bucket.second);
        const periodEnd = isoFromSecond(bucket.second + 1);
        samples.push({
          workSessionId: series.workSessionId,
          agentId: series.agentId,
          metric: AGENT_METRIC,
          scope: { kind: 'agent', id: series.agentId },
          source: bucket.source,
          measurement: {
            value: bucket.tokens,
            quality: bucket.quality,
            asOf: periodEnd,
            note: 'derived: tokens per one-second bucket',
          },
          unit: 'tokens/s',
          periodStart,
          periodEnd,
          mode: 'delta',
        });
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

      const estimated = this.estimatedCost(series);
      if (estimated !== null) {
        samples.push(this.costSample(series.workSessionId, { kind: 'agent', id: series.agentId }, estimated, series.source, now));
        const entry = sessionCosts.get(series.workSessionId);
        if (entry) entry.amount += estimated;
        else sessionCosts.set(series.workSessionId, { amount: estimated, source: series.source });
      }
    }

    for (const [workSessionId, buckets] of sessionBuckets) {
      const source = agents.find((series) => series.workSessionId === workSessionId)?.source;
      if (!source) continue;
      const ordered = [...buckets.values()]
        .sort((left, right) => left.second - right.second)
        .slice(-budget.sessionBuckets);
      for (const bucket of ordered) {
        const periodStart = isoFromSecond(bucket.second);
        const periodEnd = isoFromSecond(bucket.second + 1);
        for (const kind of SESSION_KINDS) {
          samples.push({
            workSessionId,
            metric: kind.metric,
            scope: { kind: 'workSession', id: workSessionId },
            source,
            measurement: {
              value: bucket.tokens,
              quality: bucket.quality,
              asOf: periodEnd,
              note: kind.note,
            },
            unit: kind.unit,
            periodStart,
            periodEnd,
            mode: 'delta',
          });
        }
      }
    }
    for (const [workSessionId, entry] of sessionCosts) {
      samples.push(this.costSample(
        workSessionId,
        { kind: 'workSession', id: workSessionId },
        Math.round(entry.amount * 1e6) / 1e6,
        entry.source,
        now,
      ));
    }
    if (samples.length > SAMPLE_BUDGET) return { rollups: [], samples: samples.slice(-SAMPLE_BUDGET) };
    return { rollups: [], samples };
  }

  /**
   * Splits the sample budget so every agent keeps a usable trend. Agents get a
   * fair share first and the rest of the budget feeds the WorkSession series.
   */
  private readBudget(agentCount: number): { perAgent: number; sessionBuckets: number } {
    const count = Math.max(1, agentCount);
    const resourceSamples = count + 1; // one cost sample per agent plus the session total
    const perAgent = Math.max(1, Math.min(this.readLimit, Math.floor((SAMPLE_BUDGET * 0.55) / count)));
    const sessionBudget = SAMPLE_BUDGET - perAgent * count - resourceSamples;
    const sessionBuckets = Math.max(1, Math.min(this.readLimit, Math.floor(sessionBudget / SESSION_KINDS.length)));
    return { perAgent, sessionBuckets };
  }

  private costSample(
    workSessionId: string,
    scope: MetricScope,
    amount: number,
    source: EventSource,
    asOf: Timestamp,
  ): MetricSample {
    return {
      workSessionId,
      ...(scope.kind === 'agent' ? { agentId: scope.id } : {}),
      metric: 'cost',
      scope,
      source,
      measurement: { value: amount, quality: 'estimated', asOf, note: DEMO_PRICE_NOTE },
      unit: 'currency',
      currency: DEMO_PRICE_CURRENCY,
      periodStart: asOf,
      periodEnd: asOf,
      mode: 'cumulative',
      assumptions: DEMO_PRICE_NOTE,
    };
  }

  /** Estimated session cost for one agent; null when nothing is priced. */
  private estimatedCost(series: AgentSeries): number | null {
    if (series.source.method !== 'synthetic') return null;
    let amount = 0;
    let priced = 0;
    for (const totals of series.totals.values()) {
      const price = demoPriceFor(totals.model);
      if (!price) continue;
      const input = totals.input + totals.cacheRead + totals.cacheWrite;
      const output = totals.output + totals.reasoning;
      amount += (input * price.inputPerMillion + output * price.outputPerMillion) / 1_000_000;
      priced += 1;
    }
    if (priced === 0) return null;
    return Math.round(amount * 1e6) / 1e6;
  }

  private trackTotals(series: AgentSeries, key: string, payload: UsagePayload): void {
    const previous = series.totals.get(key);
    const model = payload.model ?? previous?.model ?? null;
    const values = {
      input: Math.max(0, payload.inputTokens ?? 0),
      output: Math.max(0, payload.outputTokens ?? 0),
      cacheRead: Math.max(0, payload.cacheReadTokens ?? 0),
      cacheWrite: Math.max(0, payload.cacheWriteTokens ?? 0),
      reasoning: Math.max(0, payload.reasoningTokens ?? 0),
    };
    if (payload.usageMode === 'delta' && previous) {
      series.totals.set(key, {
        model,
        input: previous.input + values.input,
        output: previous.output + values.output,
        cacheRead: previous.cacheRead + values.cacheRead,
        cacheWrite: previous.cacheWrite + values.cacheWrite,
        reasoning: previous.reasoning + values.reasoning,
      });
    } else {
      series.totals.set(key, { model, ...values });
    }
    while (series.totals.size > 16) {
      const oldest = series.totals.keys().next().value;
      if (oldest === undefined) break;
      series.totals.delete(oldest);
    }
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
      workSessionId, agentId, buckets: [], current: null, baselines: new Map(), totals: new Map(), source,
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
