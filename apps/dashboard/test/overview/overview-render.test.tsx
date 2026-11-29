import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  AgentGroup, AgentInstance, DashboardSnapshot, Measured, MetricRollup, MetricSample, Quality,
} from '@aidash/contracts';
import { GroupPanel } from '../../src/screens/overview/GroupPanel';
import { StatRow } from '../../src/screens/overview/StatRow';
import { Overview } from '../../src/screens/overview';
import { METRIC_NAMES, seriesKey } from '../../src/store/metrics';

/**
 * The screen components subscribe through `useDashboard`; server rendering cannot
 * seed a zustand store, so this suite swaps the hook for a fixed store state and
 * still exercises the real selectors and widgets.
 */
const holder = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));

vi.mock('../../src/store', () => ({
  useDashboard: (selector: (state: unknown) => unknown) => selector(holder.state),
}));

const WORK_SESSION = {
  id: 'ws1',
  startedAt: '2026-11-28T09:00:00.000Z',
  status: 'active' as const,
  captureContent: false,
  retainAnonymousAggregates: false,
};

function measured<T>(value: T | null, quality: Quality = 'exact'): Measured<T> {
  return { value, quality };
}

function snapshot(overrides: Partial<DashboardSnapshot> = {}): DashboardSnapshot {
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
    panels: [
      { id: 'panel:1', slot: 1, target: null },
      { id: 'panel:2', slot: 2, target: null },
      { id: 'panel:3', slot: 3, target: null },
      { id: 'panel:4', slot: 4, target: null },
    ],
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

function agent(id: string, status: AgentInstance['status'], parentAgentId: string | null = null): AgentInstance {
  return {
    id,
    workSessionId: 'ws1',
    connectionId: 'mock:demo',
    name: `Agent ${id}`,
    runtimeSessionIds: [],
    parentAgentId,
    status,
    statusProvenance: { quality: 'exact', method: 'reported' },
    lastObservedAt: '2026-11-28T09:59:00.000Z',
  };
}

function agentRollup(
  id: string,
  totals: { tokens?: number | null; quality?: Quality; rate?: number | null; context?: { used: number; max: number } },
): MetricRollup {
  const unavailable = measured<number>(null, 'unavailable');
  return {
    scope: { kind: 'agent', id },
    inputTokens: unavailable,
    outputTokens: unavailable,
    totalTokens: measured(totals.tokens ?? null, totals.quality ?? 'exact'),
    cacheReadTokens: unavailable,
    cacheWriteTokens: unavailable,
    reasoningTokens: unavailable,
    tokensPerSecond: measured(totals.rate ?? null, totals.rate === null ? 'unavailable' : 'derived'),
    firstTokenLatencyMs: unavailable,
    responseDurationMs: unavailable,
    contextUsedTokens: measured(totals.context?.used ?? null, totals.context ? 'exact' : 'unavailable'),
    contextMaxTokens: measured(totals.context?.max ?? null, totals.context ? 'exact' : 'unavailable'),
    quotaUsedPercent: unavailable,
    cost: measured<{ amount: number; currency: string }>(null, 'unavailable'),
    requests: unavailable,
    errors: unavailable,
    retries: unavailable,
    activeAgents: measured(2, 'derived'),
  };
}

function seriesPoint(seconds: number, value: number) {
  return { t: Date.UTC(2026, 10, 28, 10, 0, seconds), v: value };
}

const COST_SAMPLE: MetricSample = {
  workSessionId: 'ws1',
  metric: 'cost',
  scope: { kind: 'workSession', id: 'ws1' },
  source: {
    integrationId: 'demo-opencode',
    sourceVersion: '1',
    connectionId: 'mock:demo',
    sourceSessionId: null,
    method: 'synthetic',
  },
  measurement: { value: 2.46, quality: 'estimated', note: 'Estimated from the synthetic demo price table' },
  unit: 'currency',
  currency: 'USD',
  periodStart: '2026-11-28T10:00:00.000Z',
  periodEnd: '2026-11-28T10:00:00.000Z',
  mode: 'cumulative',
  assumptions: 'Demo price table; not a billed amount.',
};

describe('overview KPI row', () => {
  it('renders six stat tiles with the estimated cost and a single quality marker', () => {
    holder.state = {
      snapshot: snapshot({
        agents: [
          agent('a1', 'active'),
          agent('a2', 'awaiting_tool'),
          agent('a3', 'idle'),
        ],
        rollups: [
          agentRollup('a1', { tokens: 4000, rate: 12, context: { used: 100_000, max: 200_000 } }),
          agentRollup('a2', { tokens: 2000, rate: 4 }),
          agentRollup('a3', { tokens: 1000, rate: 2 }),
        ],
        samples: [COST_SAMPLE],
      }),
      events: [],
      samples: [COST_SAMPLE],
      series: {},
      connection: 'connected',
      privacyMode: false,
    };

    const html = renderToStaticMarkup(<StatRow />);
    expect((html.match(/class="stat-tile"/g) ?? []).length).toBe(6);
    expect(html).toContain('Estimated cost');
    expect(html).toContain('$2.46');
    expect(html).toContain('est.');

    // The derived context marker appears once: the tile meta badge, not the meter too.
    const contextTile = html.split('Context avg')[1]?.split('Alerts')[0] ?? '';
    expect(contextTile.match(/data-quality="derived"/g) ?? []).toHaveLength(1);
    expect(contextTile).toContain('100K');
    // The value, unit and used/capacity appear once; the meter no longer repeats them.
    expect(contextTile.match(/50\.0%/g) ?? []).toHaveLength(1);
    expect(contextTile.match(/100K/g) ?? []).toHaveLength(1);
    expect(contextTile).not.toContain('(100K / 200K)');
  });

  it('derives the Tokens/s tile from the last minute of the WorkSession series', () => {
    holder.state = {
      snapshot: snapshot({
        rollups: [
          {
            ...agentRollup('ws1', { rate: 8 }),
            // The rollup claims an exact whole-session rate; the window mean must still
            // be labelled derived rather than borrowing the rollup's quality.
            tokensPerSecond: measured(8, 'exact'),
            scope: { kind: 'workSession', id: 'ws1' },
          },
        ],
      }),
      events: [],
      samples: [],
      series: {
        [seriesKey('workSession', 'ws1', METRIC_NAMES.tokensPerSecond)]: [
          seriesPoint(30, 1_500),
          seriesPoint(59, 4_500),
        ],
      },
      connection: 'connected',
      privacyMode: false,
    };

    const html = renderToStaticMarkup(<StatRow />);
    expect(html).toContain('Tokens/s');
    expect(html).not.toContain('Avg tokens/s');
    expect(html).toContain('last 1 min');
    const rateTile = html.split('Tokens/s')[1]?.split('Active agents')[0] ?? '';
    // 6,000 tokens over the 60 s window, not the 8 t/s whole-session rollup.
    expect(rateTile).toContain('100');
    expect(rateTile).not.toContain('>8<');
    expect(rateTile).toContain('data-quality="derived"');
  });

  it('falls back to the WorkSession rollup rate when the series is empty', () => {
    holder.state = {
      snapshot: snapshot({
        rollups: [
          {
            ...agentRollup('ws1', { rate: 8 }),
            tokensPerSecond: measured(8, 'estimated'),
            scope: { kind: 'workSession', id: 'ws1' },
          },
        ],
      }),
      events: [],
      samples: [],
      series: {},
      connection: 'connected',
      privacyMode: false,
    };

    const html = renderToStaticMarkup(<StatRow />);
    const rateTile = html.split('Tokens/s')[1]?.split('Active agents')[0] ?? '';
    // The rollup value and its own quality are shown, without the window label.
    expect(rateTile).toContain('>8<');
    expect(rateTile).toContain('data-quality="estimated"');
    expect(rateTile).not.toContain('last 1 min');
  });

  it('renders an em dash when no cost is reported', () => {
    holder.state = {
      snapshot: snapshot({ agents: [agent('a1', 'active')] }),
      events: [],
      samples: [],
      series: {},
      connection: 'connected',
      privacyMode: false,
    };
    const html = renderToStaticMarkup(<StatRow />);
    expect(html).toContain('Estimated cost');
    expect(html).toContain('—');
  });
});

describe('group panel', () => {
  it('sums member tokens and rates and draws a trend for every subagent', () => {
    const groups: AgentGroup[] = [
      { id: 'group:wrapper', name: 'Worker group team', agentIds: ['w1', 'w2'], runtimeSessionIds: [] },
    ];
    holder.state = {
      snapshot: snapshot({
        agents: [agent('wrapper', 'active'), agent('w1', 'active', 'wrapper'), agent('w2', 'active', 'wrapper')],
        groups,
        rollups: [
          agentRollup('w1', { tokens: 2000, rate: 5 }),
          agentRollup('w2', { tokens: 1000, rate: 7 }),
        ],
      }),
      events: [],
      samples: [],
      series: {
        'tokensPerSecond|agent:w1': [seriesPoint(1, 5), seriesPoint(2, 7)],
        'tokensPerSecond|agent:w2': [seriesPoint(1, 9), seriesPoint(2, 11)],
      },
      connection: 'connected',
      privacyMode: false,
    };

    const html = renderToStaticMarkup(<GroupPanel groupId="group:wrapper" />);
    // 2000 + 1000 tokens, 7 + 11 tokens/s from the latest series points.
    expect(html).toContain('>3K<');
    expect(html).toContain('>18<');
    expect(html).not.toContain('No samples');
    expect((html.match(/sparkline-line/g) ?? []).length).toBe(2);
  });

  it('renders the group context as not available when a member does not report it', () => {
    const groups: AgentGroup[] = [
      { id: 'group:wrapper', name: 'Worker group team', agentIds: ['w1', 'w2'], runtimeSessionIds: [] },
    ];
    holder.state = {
      snapshot: snapshot({
        agents: [agent('w1', 'active', 'wrapper'), agent('w2', 'active', 'wrapper')],
        groups,
        rollups: [
          agentRollup('w1', { tokens: 2000, rate: 5, context: { used: 100_000, max: 200_000 } }),
          agentRollup('w2', { tokens: 1000, rate: 7 }),
        ],
      }),
      events: [],
      samples: [],
      series: {},
      connection: 'connected',
      privacyMode: false,
    };

    const html = renderToStaticMarkup(<GroupPanel groupId="group:wrapper" />);
    // One of two members reporting must not be presented as the whole group's average.
    expect(html).toContain('Not available');
  });
});

describe('overview panel slots', () => {
  it('collapses empty slots into one Add panel placeholder so panels can span', () => {
    holder.state = {
      snapshot: snapshot({
        agents: [agent('a1', 'active')],
        panels: [
          { id: 'panel:1', slot: 1, target: { kind: 'agent', id: 'a1' } },
          { id: 'panel:2', slot: 2, target: null },
          { id: 'panel:3', slot: 3, target: null },
          { id: 'panel:4', slot: 4, target: null },
        ],
      }),
      configuredPanels: null,
      events: [],
      samples: [],
      series: {},
      connection: 'connected',
      privacyMode: false,
    };

    const html = renderToStaticMarkup(<Overview />);
    expect(html).toContain('data-filled="1"');
    expect((html.match(/class="add-panel"/g) ?? [])).toHaveLength(1);
    expect((html.match(/>Add a panel</g) ?? [])).toHaveLength(1);
    expect(html).toContain('aria-label="Pin an agent or group to this slot"');
  });
});
