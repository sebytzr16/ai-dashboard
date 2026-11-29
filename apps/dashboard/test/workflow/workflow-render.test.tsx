import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  AgentInstance, Alert, DashboardSnapshot, Task,
} from '@aidash/contracts';
import { Workflow } from '../../src/screens/workflow';

/**
 * `Workflow` subscribes through `useDashboard`. Zustand answers server renders from
 * `getInitialState()`, so a store seeded with `applySnapshot` only ever reaches the
 * loading skeleton; this suite swaps the hook for the fixed store state the fixture
 * describes and still exercises the real selectors and panels.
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

function agent(id: string, status: AgentInstance['status'] = 'active', overrides: Partial<AgentInstance> = {}): AgentInstance {
  return {
    id,
    workSessionId: 'ws1',
    connectionId: 'connection:1',
    name: `Agent ${id}`,
    runtimeSessionIds: [],
    parentAgentId: null,
    status,
    statusProvenance: { quality: 'exact', method: 'reported' },
    lastObservedAt: '2026-11-28T09:59:00.000Z',
    ...overrides,
  };
}

function task(id: string, status: Task['status'], overrides: Partial<Task> = {}): Task {
  return {
    id,
    workSessionId: 'ws1',
    title: `Task ${id}`,
    status,
    ...overrides,
  };
}

function alert(id: string, projectId?: string): Alert {
  return {
    id,
    ruleId: 'rule:1',
    title: `Alert ${id}`,
    severity: 'warning',
    state: 'active',
    raisedAt: '2026-11-28T09:59:00.000Z',
    acknowledged: false,
    suppressed: false,
    workSessionId: 'ws1',
    ...(projectId === undefined ? {} : { projectId }),
  };
}

/** Store state the screen actually reads: snapshot, series, events and the scope. */
function storeState(projectId: string | null): Record<string, unknown> {
  return {
    snapshot: makeSnapshot({
      projects: [{ id: 'p1', name: 'Alpha', provenance: { quality: 'exact', method: 'reported' } }],
      agents: [agent('a1', 'active', { projectId: 'p1' })],
      tasks: [
        task('t1', 'active', { title: 'Unattributed task' }),
        task('t2', 'active', { title: 'Other project task', projectId: 'p2' }),
      ],
      alerts: [alert('unattributed'), alert('other', 'p2')],
    }),
    series: {},
    events: [],
    projectId,
    privacyMode: false,
    connection: 'connected',
  };
}

describe('workflow project scope render', () => {
  it('keeps unattributed tasks and alerts in a project-scoped view', () => {
    holder.state = storeState('p1');
    const html = renderToStaticMarkup(<Workflow />);
    expect(html).not.toContain('Loading workflow');
    expect(html).toContain('Unattributed task');
    expect(html).not.toContain('Other project task');
    expect(html).toContain('1 warning');
  });

  it('keeps every task visible when no project is selected', () => {
    holder.state = storeState(null);
    const html = renderToStaticMarkup(<Workflow />);
    expect(html).not.toContain('Loading workflow');
    expect(html).toContain('Unattributed task');
    expect(html).toContain('Other project task');
    expect(html).toContain('2 warnings');
  });

  it('shows the Demo pill instead of Live on every workflow status badge', () => {
    holder.state = storeState(null);
    const html = renderToStaticMarkup(<Workflow />);
    expect((html.match(/>Demo</g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(html).not.toContain('>Live<');
  });
});
