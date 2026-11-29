import { beforeEach, describe, expect, it } from 'vitest';
import type {
  AgentGroup, AgentInstance, DashboardSnapshot, MetricSample, NormalizedEvent,
} from '@aidash/contracts';
import { useDashboard } from '../src/store';
import { maskAgentName, maskPath, maskProjectName, maskWorktreeLabel, PRIVACY_PLACEHOLDER } from '../src/store/privacy';
import { pointsFromSamples } from '../src/store/metrics';
import { resolvePanels } from '../src/store/selectors';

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
  it('auto-assigns the largest group first, then the busiest agents', () => {
    const groups: AgentGroup[] = [
      { id: 'group:big', name: 'Big group', agentIds: ['a1', 'a2', 'a3'], runtimeSessionIds: [] },
      { id: 'group:small', name: 'Small group', agentIds: ['a4'], runtimeSessionIds: [] },
    ];
    const snapshot = makeSnapshot({
      agents: [agent('a1', 'active'), agent('a2', 'active'), agent('a3', 'idle'), agent('a4', 'idle'), agent('a5', 'blocked')],
      groups,
    });
    const panels = resolvePanels(snapshot, null);
    expect(panels.map((panel) => panel.target)).toEqual([
      { kind: 'group', id: 'group:big' },
      { kind: 'group', id: 'group:small' },
      { kind: 'agent', id: 'a5' },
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
