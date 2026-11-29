import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  AgentInstance, DashboardSnapshot, Measured, MetricRollup, MetricSample,
} from '@aidash/contracts';
import { METRIC_NAMES, seriesKey } from '../../src/store/metrics';
import type { MetricPoint } from '../../src/store/metrics';
import { PerformanceKpiRow } from '../../src/screens/performance/parts';
import {
  EMPTY_FILTERS, OTHERS_SERIES_ID, contextRows, filterAgents, historyRetentionOn, latencyValues,
  performanceTotals, quotaRows, rateMeasurement, speedSeries, uniqueSorted,
} from '../../src/screens/performance/helpers';

const WORK_SESSION = {
  id: 'ws1',
  startedAt: '2026-11-28T09:00:00.000Z',
  status: 'active' as const,
  captureContent: false,
  retainAnonymousAggregates: false,
};

function makeSnapshot(overrides: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
  return {
    schemaVersion: 1,
    mode: 'demo',
    asOf: '2026-11-28T10:00:00.000Z',
    throughHostSequence: 10,
    workSession: WORK_SESSION,
    integrations: [],
    connections: [],
    projects: [],
    runtimeSessions: [],
    agents: [],
    groups: [],
    panels: [],
    tasks: [],
    worktrees: [],
    alerts: [],
    notes: [],
    rollups: [],
    samples: [],
    recentEvents: [],
    ...overrides,
  };
}

function agent(id: string, overrides: Partial<AgentInstance> = {}): AgentInstance {
  return {
    id,
    workSessionId: 'ws1',
    connectionId: 'connection:1',
    name: `Agent ${id}`,
    runtimeSessionIds: [],
    parentAgentId: null,
    status: 'active',
    statusProvenance: { quality: 'exact', method: 'reported' },
    lastObservedAt: '2026-11-28T09:59:00.000Z',
    ...overrides,
  };
}

function measured(value: number | null): Measured<number> {
  return { value, quality: value === null ? 'unavailable' : 'exact' };
}

function rollup(scopeId: string, overrides: Partial<MetricRollup> = {}): MetricRollup {
  return {
    scope: { kind: 'agent', id: scopeId },
    inputTokens: measured(null),
    outputTokens: measured(null),
    totalTokens: measured(null),
    cacheReadTokens: measured(null),
    cacheWriteTokens: measured(null),
    reasoningTokens: measured(null),
    tokensPerSecond: measured(null),
    firstTokenLatencyMs: measured(null),
    responseDurationMs: measured(null),
    contextUsedTokens: measured(null),
    contextMaxTokens: measured(null),
    quotaUsedPercent: measured(null),
    cost: { value: null, quality: 'unavailable' },
    requests: measured(null),
    errors: measured(null),
    retries: measured(null),
    activeAgents: measured(null),
    ...overrides,
  };
}

function timingSample(metric: string, value: number | null, agentId: string): MetricSample {
  return {
    workSessionId: 'ws1',
    metric,
    scope: { kind: 'agent', id: agentId },
    source: {
      integrationId: 'integration:1',
      sourceVersion: null,
      connectionId: 'connection:1',
      sourceSessionId: null,
      method: 'synthetic',
    },
    measurement: { value, quality: 'exact' },
    unit: 'ms',
    periodStart: '2026-11-28T10:00:00.000Z',
    periodEnd: '2026-11-28T10:00:01.000Z',
    mode: 'delta',
  };
}

const agents = [
  agent('a1', { provider: 'anthropic', model: 'opus' }),
  agent('a2', { provider: 'openai', model: 'gpt' }),
];

const seriesIndex: Record<string, MetricPoint[]> = {
  [seriesKey('agent', 'a1', METRIC_NAMES.tokensPerSecond)]: [{ t: 1_000, v: 10 }, { t: 2_000, v: 12 }],
  [seriesKey('agent', 'a2', METRIC_NAMES.tokensPerSecond)]: [{ t: 1_000, v: 4 }, { t: 2_000, v: 5 }],
};

describe('performance filters', () => {
  it('changes the plotted series set when a provider chip is applied', () => {
    const all = filterAgents(agents, null, EMPTY_FILTERS);
    expect(speedSeries(all, seriesIndex, (_agent, index) => `Agent ${index}`).series.map((entry) => entry.id))
      .toEqual(['a1', 'a2']);

    const openai = filterAgents(agents, null, { ...EMPTY_FILTERS, provider: 'openai' });
    expect(speedSeries(openai, seriesIndex, (_agent, index) => `Agent ${index}`).series.map((entry) => entry.id))
      .toEqual(['a2']);
  });

  it('applies the global project filter before local chips', () => {
    const projectAgents = [
      agent('a1', { projectId: 'p1', provider: 'anthropic' }),
      agent('a2', { projectId: 'p2', provider: 'anthropic' }),
    ];
    expect(filterAgents(projectAgents, 'p2', EMPTY_FILTERS).map((entry) => entry.id)).toEqual(['a2']);
    expect(filterAgents(projectAgents, 'p2', { ...EMPTY_FILTERS, provider: 'openai' })).toEqual([]);
  });

  it('lists filter options once and sorted', () => {
    expect(uniqueSorted(['openai', 'anthropic', 'openai', null, undefined])).toEqual(['anthropic', 'openai']);
  });
});

describe('speed series', () => {
  it('caps the chart at six series and folds the rest into Others', () => {
    const many = Array.from({ length: 8 }, (_, index) => agent(`a${index}`, { provider: 'p' }));
    const manySeries: Record<string, MetricPoint[]> = {};
    many.forEach((entry, index) => {
      manySeries[seriesKey('agent', entry.id, METRIC_NAMES.tokensPerSecond)] = [{ t: 1_000, v: index + 1 }];
    });
    const result = speedSeries(many, manySeries, (entry) => entry.name);
    expect(result.series).toHaveLength(6);
    expect(result.foldedCount).toBe(3);
    expect(result.series[5]?.id).toBe(OTHERS_SERIES_ID);
    expect(result.series[5]?.label).toBe('Others (3)');
  });
});

describe('performance totals', () => {
  it('never reports an unknown aggregate as zero', () => {
    const snapshot = makeSnapshot({
      agents: [agents[0] as AgentInstance],
      rollups: [rollup('a1', { totalTokens: measured(null) })],
    });
    const totals = performanceTotals(snapshot, [agents[0] as AgentInstance], { ...EMPTY_FILTERS, provider: 'anthropic' }, null);
    expect(totals.total.value).toBeNull();
    expect(totals.total.quality).toBe('unavailable');
    expect(totals.cost.value).toBeNull();

    const html = renderToStaticMarkup(
      <PerformanceKpiRow totals={totals} rate={rateMeasurement(totals.rate, false)} />,
    );
    expect(html).toContain('—');
    expect(html).not.toMatch(/>0</);
  });

  it('marks an estimated cost with the est. badge', () => {
    const snapshot = makeSnapshot({
      agents: [agents[0] as AgentInstance],
      rollups: [rollup('a1', {
        totalTokens: measured(1_000),
        cost: { value: { amount: 1.25, currency: 'USD' }, quality: 'estimated' },
      })],
    });
    const totals = performanceTotals(snapshot, [agents[0] as AgentInstance], { ...EMPTY_FILTERS, provider: 'anthropic' }, null);
    const html = renderToStaticMarkup(
      <PerformanceKpiRow totals={totals} rate={rateMeasurement(totals.rate, false)} />,
    );
    expect(html).toContain('est.');
    expect(html).toContain('$1.25');
  });

  it('labels streaming versus average versus absent throughput honestly', () => {
    expect(rateMeasurement({ value: 10, quality: 'exact' }, true)).toBe('streaming');
    expect(rateMeasurement({ value: 10, quality: 'derived' }, false)).toBe('average');
    expect(rateMeasurement({ value: null, quality: 'unavailable' }, true)).toBe('absent');
  });
});

describe('context and quota panels data', () => {
  it('sorts known context first and leaves unknown rows blank', () => {
    const rows = contextRows(
      [agents[0] as AgentInstance, agents[1] as AgentInstance],
      [
        rollup('a1', { contextUsedTokens: measured(110_000), contextMaxTokens: measured(160_000) }),
        rollup('a2', { contextUsedTokens: measured(null), contextMaxTokens: measured(200_000) }),
      ],
    );
    expect(rows[0]?.agent.id).toBe('a1');
    expect(rows[0]?.context?.percent).toBeCloseTo(68.75, 2);
    expect(rows[1]?.context).toBeNull();
  });

  it('keeps only source-reported quotas', () => {
    const rows = quotaRows(
      [agents[0] as AgentInstance, agents[1] as AgentInstance],
      [
        rollup('a1', { quotaUsedPercent: { value: 42, quality: 'exact', note: 'Resets 12:00' } }),
        rollup('a2', { quotaUsedPercent: measured(null) }),
      ],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.percent).toBe(42);
    expect(rows[0]?.note).toBe('Resets 12:00');
  });

  it('reads retention only from the snapshot WorkSession', () => {
    expect(historyRetentionOn(makeSnapshot())).toBe(false);
    expect(historyRetentionOn(makeSnapshot({
      workSession: { ...WORK_SESSION, retainAnonymousAggregates: true },
    }))).toBe(true);
    expect(historyRetentionOn(null)).toBe(false);
  });

  it('collects timing samples for the filtered agents only', () => {
    const snapshot = makeSnapshot({
      samples: [
        timingSample('firstTokenLatencyMs', 120, 'a1'),
        timingSample('responseDurationMs', 900, 'a1'),
        timingSample('responseDurationMs', 400, 'a2'),
        timingSample('responseDurationMs', 700, 'a2'),
      ],
    });
    expect(latencyValues(snapshot.samples, new Set(['a1']))).toEqual([120, 900]);
    expect(latencyValues(snapshot.samples, new Set(['a1', 'a2']))).toEqual([120, 900, 400, 700]);
  });
});
