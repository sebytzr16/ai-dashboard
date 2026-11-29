import { beforeEach, describe, expect, it } from 'vitest';
import type {
  AgentGroup, AgentInstance, DashboardSnapshot, Measured, MetricRollup, MetricSample, NormalizedEvent, Quality,
} from '@aidash/contracts';
import { useDashboard } from '../src/store';
import { maskAgentName, maskPath, maskProjectName, maskWorktreeLabel, PRIVACY_PLACEHOLDER } from '../src/store/privacy';
import { pointsFromSamples } from '../src/store/metrics';
import { resolvePanels, selectGroupAggregate, selectWorkSessionCost } from '../src/store/selectors';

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
    connectionId: 'connection:1',
    name: `Agent ${id}`,
    runtimeSessionIds: [],
    parentAgentId,
    status,
    statusProvenance: { quality: 'exact', method: 'reported' },
    lastObservedAt: '2026-11-28T09:59:00.000Z',
  };
}

function agentEvent(sequence: number, name = 'Claude'): NormalizedEvent<'agent.status'> {
  return {
    eventId: `event:${sequence}`,
    schemaVersion: 1,
    type: 'agent.status',
    source: {
      integrationId: 'integration:1',
      sourceVersion: null,
      connectionId: 'connection:1',
      sourceSessionId: null,
      method: 'synthetic',
    },
    observedTimestamp: new Date(Date.UTC(2026, 10, 28, 10, 0, sequence)).toISOString(),
    severity: 'info',
    quality: 'exact',
    containsSensitiveContent: false,
    workSessionId: 'ws1',
    agentId: 'agent-1',
    payload: {
      status: 'active',
      statusProvenance: { quality: 'exact', method: 'reported' },
      name,
    },
    hostSequence: sequence,
  };
}

function sample(metric: string, value: number | null, seconds: number): MetricSample {
  return {
    workSessionId: 'ws1',
    metric,
    scope: { kind: 'agent', id: 'agent-1' },
    source: {
      integrationId: 'integration:1',
      sourceVersion: null,
      connectionId: 'connection:1',
      sourceSessionId: null,
      method: 'synthetic',
    },
    measurement: { value, quality: 'exact' },
    unit: 'tokens/s',
    periodStart: new Date(Date.UTC(2026, 10, 28, 10, 0, seconds)).toISOString(),
    periodEnd: new Date(Date.UTC(2026, 10, 28, 10, 0, seconds)).toISOString(),
    mode: 'delta',
  };
}

function agentRateSample(agentId: string, value: number, seconds: number): MetricSample {
  return {
    ...sample('tokensPerSecond', value, seconds),
    scope: { kind: 'agent', id: agentId },
    agentId,
  };
}

function measured<T>(value: T | null, quality: Quality = 'exact'): Measured<T> {
  return { value, quality };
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
    activeAgents: measured(0, 'derived'),
  };
}

function costSample(amount: number, seconds: number, scope: MetricSample['scope'] = { kind: 'workSession', id: 'ws1' }): MetricSample {
  return {
    workSessionId: 'ws1',
    metric: 'cost',
    scope,
    source: {
      integrationId: 'demo-opencode',
      sourceVersion: '1',
      connectionId: 'mock:demo',
      sourceSessionId: null,
      method: 'synthetic',
    },
    measurement: { value: amount, quality: 'estimated', note: 'Estimated from the synthetic demo price table' },
    unit: 'currency',
    currency: 'USD',
    periodStart: new Date(Date.UTC(2026, 10, 28, 10, 0, seconds)).toISOString(),
    periodEnd: new Date(Date.UTC(2026, 10, 28, 10, 0, seconds)).toISOString(),
    mode: 'cumulative',
    assumptions: 'Demo price table; not a billed amount.',
  };
}

describe('dashboard state', () => {
  beforeEach(() => useDashboard.getState().reset());

  it('retains the cursor across a transport interruption and clears it on a gap', () => {
    const store = useDashboard.getState();
    store.applyBatch([], { workSessionId: null, lastHostSequence: 15 });
    store.setConnection('reconnecting');
    expect(useDashboard.getState().cursor.lastHostSequence).toBe(15);
    store.reset(true);
    expect(useDashboard.getState()).toMatchObject({
      cursor: { workSessionId: null, lastHostSequence: null },
      snapshot: null, events: [], samples: [], hasGap: true,
    });
  });

  it('deduplicates event batches by host sequence and event id', () => {
    const store = useDashboard.getState();
    store.applySnapshot(makeSnapshot());
    const first = agentEvent(11);
    const second = agentEvent(12);
    store.applyEventBatch([first, second], { workSessionId: 'ws1', lastHostSequence: 12 });
    store.applyEventBatch([first, second], { workSessionId: 'ws1', lastHostSequence: 12 });
    expect(useDashboard.getState().events.map((event) => event.hostSequence)).toEqual([11, 12]);

    // An event at or behind the applied cursor is stale even in a fresh batch.
    store.applyEventBatch([agentEvent(10)], { workSessionId: 'ws1', lastHostSequence: 12 });
    expect(useDashboard.getState().events).toHaveLength(2);
    expect(useDashboard.getState().cursor.lastHostSequence).toBe(12);
  });

  it('projects agent events into the snapshot without touching other entities', () => {
    const store = useDashboard.getState();
    store.applySnapshot(makeSnapshot({ agents: [agent('agent-1', 'idle'), agent('agent-2', 'idle')] }));
    const untouched = useDashboard.getState().snapshot?.agents[1];
    store.applyEventBatch([agentEvent(11, 'Renamed')], { workSessionId: 'ws1', lastHostSequence: 11 });
    const snapshot = useDashboard.getState().snapshot;
    expect(snapshot?.agents[0]?.status).toBe('active');
    expect(snapshot?.agents[0]?.name).toBe('Renamed');
    expect(snapshot?.agents[1]).toBe(untouched);
  });

  it('reset clears snapshot, events, series and the project filter', () => {
    const store = useDashboard.getState();
    store.applySnapshot(makeSnapshot({ agents: [agent('agent-1', 'active')] }));
    store.applyMetrics([sample('tokensPerSecond', 12, 1)], 'ws1');
    store.applyEventBatch([agentEvent(11)], { workSessionId: 'ws1', lastHostSequence: 11 });
    store.selectProject('project:1');
    store.setPrivacyMode(true);

    expect(Object.keys(useDashboard.getState().series).length).toBeGreaterThan(0);
    store.reset();

    const state = useDashboard.getState();
    expect(state.snapshot).toBeNull();
    expect(state.events).toEqual([]);
    expect(state.samples).toEqual([]);
    expect(state.series).toEqual({});
    expect(state.projectId).toBeNull();
    expect(state.cursor).toEqual({ workSessionId: null, lastHostSequence: null });
    // The privacy preference is a device setting, not session data.
    expect(state.privacyMode).toBe(true);
  });

  it('skips unavailable metric values so charts show a gap, not a zero', () => {
    const points = pointsFromSamples([
      sample('tokensPerSecond', 10, 1),
      sample('tokensPerSecond', null, 2),
      sample('tokensPerSecond', 14, 3),
    ], 600);
    expect(points).toHaveLength(2);
    expect(points.map((point) => point.v)).toEqual([10, 14]);

    const store = useDashboard.getState();
    store.applySnapshot(makeSnapshot());
    store.applyMetrics([sample('tokensPerSecond', null, 1)], 'ws1');
    expect(Object.values(useDashboard.getState().series)[0] ?? []).toEqual([]);
  });
});

describe('privacy masking', () => {
  it('masks names, projects and paths when privacy mode is on', () => {
    expect(maskAgentName('Claude', 0, false)).toBe('Claude');
    expect(maskAgentName('Claude', 0, true)).toBe('Agent 1');
    expect(maskProjectName('On-Device LLM', 2, true)).toBe('Project 3');
    expect(maskPath('/home/dev/secret', true)).toBe(PRIVACY_PLACEHOLDER);
    expect(maskPath('/home/dev/project', false)).toBe('/home/dev/project');
    expect(maskWorktreeLabel('feature/auth', 0, true)).toBe('worktree-1');
    expect(maskWorktreeLabel(null, 0, true)).toBeNull();
  });
});

describe('panel resolution', () => {
  it('promotes a team only when it has two or more worker children', () => {
    const agents = [
      agent('orchestrator', 'active'),
      agent('wrapper', 'active', 'orchestrator'),
      agent('w1', 'active', 'wrapper'),
      agent('w2', 'idle', 'wrapper'),
      agent('reviewer', 'idle'),
    ];
    const groups: AgentGroup[] = [
      { id: 'group:orchestrator', name: 'Orchestrator team', agentIds: ['wrapper'], runtimeSessionIds: [] },
      { id: 'group:wrapper', name: 'Worker group', agentIds: ['w1', 'w2'], runtimeSessionIds: [] },
    ];
    const panels = resolvePanels(makeSnapshot({ agents, groups }), null);
    expect(panels.map((panel) => panel.target)).toEqual([
      { kind: 'group', id: 'group:wrapper' },
      { kind: 'agent', id: 'orchestrator' },
      { kind: 'agent', id: 'reviewer' },
      null,
    ]);
  });

  it('never shows the same agent in two panels', () => {
    const agents = [
      agent('lead', 'active'),
      agent('w1', 'active', 'lead'),
      agent('w2', 'active', 'lead'),
      agent('w3', 'active', 'lead'),
    ];
    const groups: AgentGroup[] = [
      { id: 'group:lead', name: 'Lead team', agentIds: ['w1', 'w2', 'w3'], runtimeSessionIds: [] },
    ];
    const targets = resolvePanels(makeSnapshot({ agents, groups }), null)
      .flatMap((panel) => (panel.target ? [panel.target] : []));
    const shown = targets.flatMap((target) => (target.kind === 'group' ? ['w1', 'w2', 'w3', target.id] : [target.id]));
    expect(new Set(shown).size).toBe(shown.length);
    expect(targets[0]).toEqual({ kind: 'group', id: 'group:lead' });
  });

  it('keeps single agents when no hierarchy is reported', () => {
    const agents = [agent('solo-a', 'active'), agent('solo-b', 'idle'), agent('solo-c', 'blocked')];
    const panels = resolvePanels(makeSnapshot({ agents }), null);
    expect(panels.map((panel) => panel.target)).toEqual([
      { kind: 'agent', id: 'solo-a' },
      { kind: 'agent', id: 'solo-b' },
      { kind: 'agent', id: 'solo-c' },
      null,
    ]);
  });

  it('keeps configured targets when the snapshot has none', () => {
    const snapshot = makeSnapshot();
    const panels = resolvePanels(snapshot, [
      { id: 'panel:1', slot: 2, target: { kind: 'agent', id: 'a9' } },
    ]);
    expect(panels[1]?.target).toEqual({ kind: 'agent', id: 'a9' });
    expect(panels[0]?.target).toBeNull();
  });
});

describe('group aggregates', () => {
  function storeWithMembers() {
    const agents = [agent('w1', 'active', 'lead'), agent('w2', 'active', 'lead'), agent('w3', 'idle', 'lead')];
    const groups: AgentGroup[] = [
      { id: 'group:lead', name: 'Lead team', agentIds: ['w1', 'w2', 'w3'], runtimeSessionIds: [] },
    ];
    const rollups = [
      agentRollup('w1', { tokens: 1000, quality: 'exact', rate: 5, context: { used: 100_000, max: 200_000 } }),
      agentRollup('w2', { tokens: 2000, quality: 'derived', rate: 9, context: { used: 120_000, max: 200_000 } }),
      agentRollup('w3', { tokens: null, quality: 'unavailable', rate: null }),
    ];
    const store = useDashboard.getState();
    store.applySnapshot(makeSnapshot({ agents, groups, rollups }));
    store.applyMetrics([
      agentRateSample('w1', 5, 1),
      agentRateSample('w2', 9, 1),
      agentRateSample('w1', 7, 2),
      agentRateSample('w2', 11, 2),
    ], 'ws1');
    return useDashboard.getState();
  }

  it('sums member totals and current rates instead of reporting nothing', () => {
    const aggregate = selectGroupAggregate(storeWithMembers(), 'group:lead');
    expect(aggregate.totalTokens.value).toBe(3000);
    expect(aggregate.totalTokens.quality).toBe('derived');
    // Latest series points (7 + 11) win over older values.
    expect(aggregate.tokensPerSecond.value).toBe(18);
    expect(aggregate.tokensPerSecond.quality).toBe('derived');
  });

  it('averages context over members with a known capacity', () => {
    const aggregate = selectGroupAggregate(storeWithMembers(), 'group:lead');
    expect(aggregate.context?.used).toBe(110_000);
    expect(aggregate.context?.max).toBe(200_000);
    expect(aggregate.context?.percent).toBeCloseTo(55, 5);
  });

  it('reports exact group tokens only when every member is exact', () => {
    const agents = [agent('w1', 'active', 'lead'), agent('w2', 'active', 'lead')];
    const groups: AgentGroup[] = [
      { id: 'group:lead', name: 'Lead team', agentIds: ['w1', 'w2'], runtimeSessionIds: [] },
    ];
    const store = useDashboard.getState();
    store.applySnapshot(makeSnapshot({
      agents,
      groups,
      rollups: [
        agentRollup('w1', { tokens: 10, quality: 'exact', rate: 1 }),
        agentRollup('w2', { tokens: 5, quality: 'exact', rate: 2 }),
      ],
    }));
    const aggregate = selectGroupAggregate(useDashboard.getState(), 'group:lead');
    expect(aggregate.totalTokens).toEqual({ value: 15, quality: 'exact' });
    expect(aggregate.tokensPerSecond.value).toBe(3);
  });

  it('keeps unknown values null instead of zero', () => {
    const agents = [agent('w1', 'idle', 'lead'), agent('w2', 'idle', 'lead')];
    const groups: AgentGroup[] = [
      { id: 'group:lead', name: 'Lead team', agentIds: ['w1', 'w2'], runtimeSessionIds: [] },
    ];
    const store = useDashboard.getState();
    store.applySnapshot(makeSnapshot({
      agents,
      groups,
      rollups: [
        agentRollup('w1', { tokens: null, quality: 'unavailable', rate: null }),
        agentRollup('w2', { tokens: null, quality: 'unavailable', rate: null }),
      ],
    }));
    const aggregate = selectGroupAggregate(useDashboard.getState(), 'group:lead');
    expect(aggregate.totalTokens).toEqual({ value: null, quality: 'unavailable' });
    expect(aggregate.tokensPerSecond).toEqual({ value: null, quality: 'unavailable' });
    expect(aggregate.context).toBeNull();
  });
});

describe('estimated cost', () => {
  it('picks the latest WorkSession cost sample with its estimated quality', () => {
    const store = useDashboard.getState();
    store.applySnapshot(makeSnapshot({
      samples: [costSample(1.25, 1), costSample(2.46, 5)],
    }));
    const cost = selectWorkSessionCost(useDashboard.getState());
    expect(cost?.amount).toBe(2.46);
    expect(cost?.currency).toBe('USD');
    expect(cost?.quality).toBe('estimated');
    expect(cost?.note).toContain('not a billed amount');
  });

  it('ignores unavailable cost samples and other scopes', () => {
    const store = useDashboard.getState();
    store.applySnapshot(makeSnapshot({
      samples: [
        { ...costSample(4, 9), measurement: { value: null, quality: 'unavailable' } },
        costSample(7, 9, { kind: 'agent', id: 'agent-1' }),
      ],
    }));
    expect(selectWorkSessionCost(useDashboard.getState())).toBeNull();
  });
});
