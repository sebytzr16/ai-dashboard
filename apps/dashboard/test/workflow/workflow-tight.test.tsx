import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentInstance, DashboardSnapshot, Task } from '@aidash/contracts';
import { Workflow } from '../../src/screens/workflow';

/**
 * Same fixed-store approach as workflow-render.test.tsx: zustand answers server
 * renders from `getInitialState()`, so the hook is swapped for a fixed state and
 * the real selectors and panels still run.
 */
const holder = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));

vi.mock('../../src/store', () => ({
  useDashboard: (selector: (state: unknown) => unknown) => selector(holder.state),
}));

const workflowCss = readFileSync(new URL('../../src/screens/workflow/workflow.css', import.meta.url), 'utf8');

const WORK_SESSION = {
  id: 'ws1',
  startedAt: '2026-11-28T09:00:00.000Z',
  status: 'active' as const,
  captureContent: false,
  retainAnonymousAggregates: false,
};

const LONG_AGENT_NAME = 'Claude Code reviewer agent on the tablet branch';
const LONG_TASK_TITLE = 'Refactor the workflow header so the wall tablet fits one screen';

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

function agent(overrides: Partial<AgentInstance> = {}): AgentInstance {
  return {
    id: 'a1',
    workSessionId: 'ws1',
    connectionId: 'connection:1',
    name: LONG_AGENT_NAME,
    runtimeSessionIds: [],
    parentAgentId: null,
    status: 'active',
    statusProvenance: { quality: 'exact', method: 'reported' },
    lastObservedAt: '2026-11-28T09:59:00.000Z',
    ...overrides,
  };
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    workSessionId: 'ws1',
    title: LONG_TASK_TITLE,
    status: 'active',
    ownerAgentId: 'a1',
    ...overrides,
  };
}

/** Store state the screen reads: snapshot, series, events, scope and privacy. */
function storeState(privacyMode = false): Record<string, unknown> {
  return {
    snapshot: makeSnapshot({ agents: [agent()], tasks: [task()] }),
    series: {},
    events: [],
    projectId: null,
    privacyMode,
    connection: 'connected',
  };
}

function workflowHeader(html: string): string {
  const start = html.indexOf('<header');
  const end = html.indexOf('</header>');
  return start === -1 || end === -1 ? '' : html.slice(start, end);
}

describe('tight workflow header', () => {
  it('renders title, Demo pill and subtitle in one header row', () => {
    holder.state = storeState();
    const html = renderToStaticMarkup(<Workflow />);
    const header = workflowHeader(html);

    expect(header).toContain('class="page-header wf-header"');
    expect(header).toContain('>Workflow<');
    expect(header).toContain('wf-header-subtitle');
    expect(header).toContain('Task pipeline');
    expect(header).toContain('Demo');
    // One row: a single heading, no nested flex wrapper around title + subtitle.
    expect((header.match(/<h1\b/g) ?? []).length).toBe(1);
    expect(header).not.toContain('<div');
  });

  it('keeps the fill root and measures the progress panel from the viewport', () => {
    holder.state = storeState();
    const html = renderToStaticMarkup(<Workflow />);

    expect(html).toContain('class="page workflow-page wf-fill"');
    expect(workflowCss).toMatch(/\.workflow-page\s*\{[^}]*--wf-fill-height:\s*calc\(100dvh/);
    expect(workflowCss).toMatch(/\.workflow-page\s*\{[^}]*min-width: 0/);
    expect(workflowCss).toMatch(/\.workflow-page\s*\{[^}]*max-width: 100%/);
    expect(workflowCss).toMatch(/\.workflow-page\.wf-fill\s*\{[^}]*min-height:\s*var\(--wf-fill-height/);
    expect(workflowCss).toMatch(/\.workflow-page\.wf-fill > \.wf-progress\s*\{[^}]*flex: 1 1 auto/);
    expect(workflowCss).toMatch(/\.workflow-page\.wf-fill > \.wf-progress > \.panel-body\s*\{[^}]*flex: 1 1 auto/);
  });

  it('uses the smaller spacing token steps for cards and stage tiles', () => {
    expect(workflowCss).toMatch(/\.workflow-page\.wf-fill\s*\{[^}]*gap:\s*var\(--space-2\)/);
    expect(workflowCss).toMatch(/\.workflow-page \.panel-head\s*\{[^}]*padding:\s*var\(--space-3\)/);
    expect(workflowCss).toMatch(/\.workflow-page \.panel-body\s*\{[^}]*padding:\s*var\(--space-2\)/);
    expect(workflowCss).toMatch(/\.wf-stage\s*\{[^}]*min-height: 56px/);
  });
});

describe('truncated agent and task names', () => {
  it('exposes the full name through title attributes when privacy mode is off', () => {
    holder.state = storeState();
    const html = renderToStaticMarkup(<Workflow />);
    expect(html).toContain('class="truncate"');
    expect(html).toContain(`title="${LONG_AGENT_NAME}"`);
    expect(html).toContain(`title="${LONG_TASK_TITLE}"`);
  });

  it('never puts the raw name or title in a title attribute in privacy mode', () => {
    holder.state = storeState(true);
    const html = renderToStaticMarkup(<Workflow />);
    expect(html).not.toContain(LONG_AGENT_NAME);
    expect(html).not.toContain(LONG_TASK_TITLE);
    expect(html).toContain('title="Agent 1"');
    expect(html).toContain('title="Hidden"');
  });
});
