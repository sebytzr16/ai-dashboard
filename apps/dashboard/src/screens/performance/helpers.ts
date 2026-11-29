import type {
  AgentInstance, DashboardSnapshot, Measured, MetricRollup, MetricSample, NormalizedEvent, Quality, Timestamp,
} from '@aidash/contracts';
import type { MetricPoint } from '../../store/metrics';
import { METRIC_NAMES, seriesKey } from '../../store/metrics';
import type { ContextUsage } from '../../store/selectors';
import { contextFromRollup } from '../../store/selectors';
import type { ChartTone } from '../../components/charts/palette';

const QUALITY_RANK: Readonly<Record<Quality, number>> = {
  exact: 0, derived: 1, estimated: 2, stale: 3, unavailable: 4,
};

/** Upper bound of plotted speed series, matching the spec's "max 6 series". */
export const MAX_SPEED_SERIES = 6;
export const SPEED_WINDOW_MS = 10 * 60 * 1000;
/** Metric name the host uses when a context compaction is reported. */
export const COMPACTION_METRIC = 'contextCompaction';
export const OTHERS_SERIES_ID = '__others__';

const SERIES_TONES: readonly ChartTone[] = ['iris', 'cyan', 'mint', 'amber', 'coral'];
const TIMING_METRICS: ReadonlySet<string> = new Set(['firstTokenLatencyMs', 'responseDurationMs']);

export interface PerformanceFilters {
  provider: string | null;
  model: string | null;
  agentId: string | null;
  projectId: string | null;
}

export const EMPTY_FILTERS: PerformanceFilters = {
  provider: null, model: null, agentId: null, projectId: null,
};

export function worstQuality(left: Quality, right: Quality): Quality {
  return QUALITY_RANK[left] >= QUALITY_RANK[right] ? left : right;
}

export function hasActiveFilters(filters: PerformanceFilters): boolean {
  return filters.provider !== null || filters.model !== null ||
    filters.agentId !== null || filters.projectId !== null;
}

export function uniqueSorted(values: readonly (string | null | undefined)[]): string[] {
  const set = new Set<string>();
  for (const value of values) if (value) set.add(value);
  return [...set].sort((left, right) => left.localeCompare(right));
}

/** Applies the global project filter first, then the screen's own chips. */
export function filterAgents(
  agents: readonly AgentInstance[],
  globalProjectId: string | null,
  filters: PerformanceFilters,
): AgentInstance[] {
  return agents.filter((agent) =>
    (globalProjectId === null || agent.projectId === globalProjectId) &&
    (filters.provider === null || agent.provider === filters.provider) &&
    (filters.model === null || agent.model === filters.model) &&
    (filters.agentId === null || agent.id === filters.agentId) &&
    (filters.projectId === null || agent.projectId === filters.projectId));
}

export interface PerfValue {
  value: number | null;
  quality: Quality;
  asOf?: Timestamp;
}

export interface PerfCostValue {
  value: { amount: number; currency: string } | null;
  quality: Quality;
  asOf?: Timestamp;
}

export interface PerfTotals {
  total: PerfValue;
  input: PerfValue;
  output: PerfValue;
  cacheRead: PerfValue;
  cacheWrite: PerfValue;
  rate: PerfValue;
  cost: PerfCostValue;
  errors: PerfValue;
  requests: PerfValue;
}

function fromMeasured(measurement: Measured<number>): PerfValue {
  return {
    value: measurement.value,
    quality: measurement.quality,
    ...(measurement.asOf === undefined ? {} : { asOf: measurement.asOf }),
  };
}

function unknownValue(): PerfValue {
  return { value: null, quality: 'unavailable' };
}

/**
 * Sum a field across rollups. A partial sum is never presented as a total: if any
 * included rollup lacks the value the aggregate is unknown. Multi-rollup sums are
 * marked derived because the host did not report that aggregate directly.
 */
function sumNumbers(
  rollups: readonly MetricRollup[],
  pick: (rollup: MetricRollup) => Measured<number>,
): PerfValue {
  const first = rollups[0];
  if (!first) return unknownValue();
  if (rollups.length === 1) return fromMeasured(pick(first));
  let total = 0;
  let quality: Quality = 'exact';
  for (const rollup of rollups) {
    const measurement = pick(rollup);
    if (measurement.value === null || measurement.quality === 'unavailable') return unknownValue();
    total += measurement.value;
    quality = worstQuality(quality, measurement.quality);
  }
  return { value: total, quality: quality === 'exact' ? 'derived' : quality };
}

function sumCost(rollups: readonly MetricRollup[]): PerfCostValue {
  const first = rollups[0];
  if (!first) return { value: null, quality: 'unavailable' };
  if (rollups.length === 1) {
    const measurement = first.cost;
    return {
      value: measurement.value,
      quality: measurement.quality,
      ...(measurement.asOf === undefined ? {} : { asOf: measurement.asOf }),
    };
  }
  let total = 0;
  let currency: string | null = null;
  let quality: Quality = 'exact';
  for (const rollup of rollups) {
    const measurement = rollup.cost;
    if (measurement.value === null || measurement.quality === 'unavailable') {
      return { value: null, quality: 'unavailable' };
    }
    if (currency !== null && currency !== measurement.value.currency) {
      // Mixed currencies are not comparable; never invent a conversion.
      return { value: null, quality: 'unavailable' };
    }
    currency = measurement.value.currency;
    total += measurement.value.amount;
    quality = worstQuality(quality, measurement.quality);
  }
  return {
    value: currency === null ? null : { amount: total, currency },
    quality: quality === 'exact' ? 'derived' : quality,
  };
}

function totals(rollups: readonly MetricRollup[]): PerfTotals {
  return {
    total: sumNumbers(rollups, (rollup) => rollup.totalTokens),
    input: sumNumbers(rollups, (rollup) => rollup.inputTokens),
    output: sumNumbers(rollups, (rollup) => rollup.outputTokens),
    cacheRead: sumNumbers(rollups, (rollup) => rollup.cacheReadTokens),
    cacheWrite: sumNumbers(rollups, (rollup) => rollup.cacheWriteTokens),
    rate: sumNumbers(rollups, (rollup) => rollup.tokensPerSecond),
    cost: sumCost(rollups),
    errors: sumNumbers(rollups, (rollup) => rollup.errors),
    requests: sumNumbers(rollups, (rollup) => rollup.requests),
  };
}

/**
 * KPI totals for the filtered agents. An unfiltered session uses the host's
 * WorkSession rollup (already reconciled for parent/child attribution); filtered
 * views sum the matching agent rollups and label the result derived.
 */
export function performanceTotals(
  snapshot: DashboardSnapshot,
  agents: readonly AgentInstance[],
  filters: PerformanceFilters,
  globalProjectId: string | null,
): PerfTotals {
  const ids = new Set(agents.map((agent) => agent.id));
  const agentRollups = snapshot.rollups.filter(
    (rollup) => rollup.scope.kind === 'agent' && ids.has(rollup.scope.id),
  );
  const scoped = hasActiveFilters(filters) || globalProjectId !== null;
  const workSessionId = snapshot.workSession?.id ?? null;
  if (!scoped && workSessionId !== null) {
    const sessionRollup = snapshot.rollups.find(
      (rollup) => rollup.scope.kind === 'workSession' && rollup.scope.id === workSessionId,
    );
    if (sessionRollup) return totals([sessionRollup]);
  }
  return totals(agentRollups);
}

export interface BreakdownRow {
  label: string;
  value: number;
}

function rollupsByAgent(rollups: readonly MetricRollup[]): ReadonlyMap<string, MetricRollup> {
  return new Map(
    rollups
      .filter((rollup) => rollup.scope.kind === 'agent')
      .map((rollup) => [rollup.scope.id, rollup]),
  );
}

export function breakdownBy(
  agents: readonly AgentInstance[],
  rollups: readonly MetricRollup[],
  attribute: 'provider' | 'model',
): BreakdownRow[] {
  const byId = rollupsByAgent(rollups);
  const totalsByName = new Map<string, number>();
  for (const agent of agents) {
    const value = byId.get(agent.id)?.totalTokens.value;
    if (value === null || value === undefined) continue;
    const name = agent[attribute] ?? 'Unknown';
    totalsByName.set(name, (totalsByName.get(name) ?? 0) + value);
  }
  return [...totalsByName]
    .map(([label, value]) => ({ label, value }))
    .sort((left, right) => right.value - left.value || left.label.localeCompare(right.label));
}

export interface TokenSegment {
  key: 'input' | 'output' | 'cacheRead' | 'cacheWrite';
  label: string;
  value: number | null;
}

export function tokenSegments(totalsValue: PerfTotals): TokenSegment[] {
  return [
    { key: 'input', label: 'Input', value: totalsValue.input.value },
    { key: 'output', label: 'Output', value: totalsValue.output.value },
    { key: 'cacheRead', label: 'Cache read', value: totalsValue.cacheRead.value },
    { key: 'cacheWrite', label: 'Cache write', value: totalsValue.cacheWrite.value },
  ];
}

export interface AgentShare {
  agent: AgentInstance;
  index: number;
  value: number;
}

export function agentTokenShares(
  agents: readonly AgentInstance[],
  rollups: readonly MetricRollup[],
): AgentShare[] {
  const byId = rollupsByAgent(rollups);
  const shares: AgentShare[] = [];
  agents.forEach((agent, index) => {
    const value = byId.get(agent.id)?.totalTokens.value;
    if (value === null || value === undefined || value <= 0) return;
    shares.push({ agent, index, value });
  });
  return shares.sort((left, right) => right.value - left.value);
}

export interface AgentContextRow {
  agent: AgentInstance;
  index: number;
  context: ContextUsage | null;
}

export function contextRows(
  agents: readonly AgentInstance[],
  rollups: readonly MetricRollup[],
): AgentContextRow[] {
  const byId = rollupsByAgent(rollups);
  const rows: AgentContextRow[] = agents.map((agent, index) => ({
    agent,
    index,
    context: contextFromRollup(byId.get(agent.id) ?? null),
  }));
  return rows.sort((left, right) => {
    if (left.context && right.context) return right.context.percent - left.context.percent;
    if (left.context) return -1;
    if (right.context) return 1;
    return left.index - right.index;
  });
}

export interface SpeedSeries {
  id: string;
  label: string;
  points: readonly MetricPoint[];
  latest: number | null;
  tone: ChartTone;
}

export interface SpeedSeriesResult {
  series: SpeedSeries[];
  windowEnd: number;
  foldedCount: number;
  sampleCount: number;
}

function latestFinite(points: readonly MetricPoint[]): number | null {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const value = points[index]?.v;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

export function lastTenMinutes(points: readonly MetricPoint[], end?: number): MetricPoint[] {
  const last = points[points.length - 1];
  const windowEnd = end ?? (last && Number.isFinite(last.t) ? last.t : Date.now());
  const floor = windowEnd - SPEED_WINDOW_MS;
  return points.filter((point) => point.t >= floor && point.t <= windowEnd);
}

function foldPoints(lists: readonly (readonly MetricPoint[])[]): MetricPoint[] {
  const byTime = new Map<number, number>();
  for (const points of lists) {
    for (const point of points) {
      if (!Number.isFinite(point.v)) continue;
      byTime.set(point.t, (byTime.get(point.t) ?? 0) + point.v);
    }
  }
  return [...byTime]
    .map(([t, v]) => ({ t, v }))
    .sort((left, right) => left.t - right.t);
}

/**
 * One series per agent for the live speed chart. Series are capped at `maxSeries`;
 * the remainder is folded into a single "Others" series so nothing is silently lost.
 */
export function speedSeries(
  agents: readonly AgentInstance[],
  seriesIndex: Readonly<Record<string, readonly MetricPoint[]>>,
  nameOf: (agent: AgentInstance, index: number) => string,
  maxSeries: number = MAX_SPEED_SERIES,
): SpeedSeriesResult {
  const candidates = agents.flatMap((agent, index) => {
    const points = seriesIndex[seriesKey('agent', agent.id, METRIC_NAMES.tokensPerSecond)] ?? [];
    if (!points.length) return [];
    return [{ agent, index, points }];
  });

  let windowEnd = 0;
  for (const candidate of candidates) {
    const last = candidate.points[candidate.points.length - 1];
    if (last && Number.isFinite(last.t)) windowEnd = Math.max(windowEnd, last.t);
  }
  if (windowEnd === 0) windowEnd = Date.now();

  const entries = candidates.map((candidate) => {
    const recent = lastTenMinutes(candidate.points, windowEnd);
    return {
      id: candidate.agent.id,
      label: nameOf(candidate.agent, candidate.index),
      points: recent,
      latest: latestFinite(recent),
    };
  });
  entries.sort((left, right) => {
    if (left.latest === null && right.latest === null) return left.label.localeCompare(right.label);
    if (left.latest === null) return 1;
    if (right.latest === null) return -1;
    return right.latest - left.latest || left.label.localeCompare(right.label);
  });

  const limit = Math.max(1, maxSeries);
  let visible = entries;
  let foldedCount = 0;
  if (entries.length > limit) {
    const keep = limit > 1 ? limit - 1 : 1;
    visible = entries.slice(0, keep);
    const folded = entries.slice(keep);
    foldedCount = folded.length;
    const points = foldPoints(folded.map((entry) => entry.points));
    visible.push({
      id: OTHERS_SERIES_ID,
      label: `Others (${folded.length})`,
      points,
      latest: latestFinite(points),
    });
  }

  const series: SpeedSeries[] = visible.map((entry, index) => ({
    ...entry,
    tone: SERIES_TONES[index % SERIES_TONES.length] ?? 'iris',
  }));
  const sampleCount = series.reduce((sum, entry) => sum + entry.points.length, 0);
  return { series, windowEnd, foldedCount, sampleCount };
}

export type RateMeasurement = 'streaming' | 'average' | 'absent';

export const RATE_LABEL: Readonly<Record<RateMeasurement, string>> = {
  streaming: 'Streaming measured',
  average: 'Per-completion average',
  absent: 'Absent',
};

/**
 * True streaming throughput requires exact timing while samples exist. A known rate
 * without separate samples is a per-completion average; no rate is absent.
 */
export function rateMeasurement(rate: PerfValue, hasSamples: boolean): RateMeasurement {
  if (rate.value === null) return 'absent';
  return rate.quality === 'exact' && hasSamples ? 'streaming' : 'average';
}

export function latencyValues(
  samples: readonly MetricSample[],
  agentIds: ReadonlySet<string>,
): number[] {
  const values: number[] = [];
  for (const sample of samples) {
    if (!TIMING_METRICS.has(sample.metric)) continue;
    if (sample.scope.kind === 'agent' && !agentIds.has(sample.scope.id)) continue;
    const value = sample.measurement.value;
    if (value !== null && Number.isFinite(value) && value >= 0) values.push(value);
  }
  return values;
}

export interface QuotaRow {
  agent: AgentInstance;
  index: number;
  percent: number;
  note?: string;
  asOf?: Timestamp;
}

export function quotaRows(
  agents: readonly AgentInstance[],
  rollups: readonly MetricRollup[],
): QuotaRow[] {
  const byId = rollupsByAgent(rollups);
  const rows: QuotaRow[] = [];
  agents.forEach((agent, index) => {
    const measurement = byId.get(agent.id)?.quotaUsedPercent;
    if (!measurement || measurement.value === null || measurement.quality === 'unavailable') return;
    rows.push({
      agent,
      index,
      percent: measurement.value,
      ...(measurement.note === undefined ? {} : { note: measurement.note }),
      ...(measurement.asOf === undefined ? {} : { asOf: measurement.asOf }),
    });
  });
  return rows;
}

export interface ResourceRow {
  key: string;
  pid: number | null;
  cpuPercent: number | null;
  ramBytes: number | null;
  gpuPercent: number | null;
  vramBytes: number | null;
}

function isResourceEvent(event: NormalizedEvent): event is NormalizedEvent<'process.resource'> {
  return event.type === 'process.resource';
}

/** Latest resource sample per process, in arrival order. Host-wide samples have no agentId. */
export function latestResources(
  events: readonly NormalizedEvent[],
  limit = 4,
  agentIds?: ReadonlySet<string>,
): ResourceRow[] {
  const byKey = new Map<string, ResourceRow>();
  for (const event of events) {
    if (!isResourceEvent(event)) continue;
    if (agentIds && event.agentId && !agentIds.has(event.agentId)) continue;
    const pid = event.payload.pid ?? null;
    const key = pid === null ? 'process:unknown' : `process:${pid}`;
    byKey.set(key, {
      key,
      pid,
      cpuPercent: event.payload.cpuPercent,
      ramBytes: event.payload.ramBytes,
      gpuPercent: event.payload.gpuPercent,
      vramBytes: event.payload.vramBytes,
    });
  }
  return [...byKey.values()].slice(-limit);
}

/** Compaction timestamps only when a source reports the contextCompaction metric. */
export function compactionTimestamps(
  samples: readonly MetricSample[],
  agentIds: ReadonlySet<string>,
): Timestamp[] {
  const stamps: Timestamp[] = [];
  for (const sample of samples) {
    if (sample.metric !== COMPACTION_METRIC) continue;
    if (sample.scope.kind === 'agent' && !agentIds.has(sample.scope.id)) continue;
    if (sample.measurement.value === null) continue;
    stamps.push(sample.periodEnd);
  }
  return stamps.slice(-6);
}

export function historyRetentionOn(snapshot: DashboardSnapshot | null): boolean {
  return snapshot?.workSession?.retainAnonymousAggregates === true;
}
