// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import type {
  AgentInstance, DashboardSnapshot, NormalizedEvent, Task,
} from '@aidash/contracts';
import { Panel } from '../../src/components/ui/Panel';
import { AgentEventsPanel, RelationshipList, WorkflowTaskList, relationshipRows } from '../../src/screens/workflow/parts';
import { relationshipTree } from '../../src/screens/workflow/helpers';
import { Workflow } from '../../src/screens/workflow';

// uPlot reads matchMedia at import time; jsdom has none.
vi.hoisted(() => Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) }));

/**
 * The Workflow list cards (Tasks, Agent relationships, Agent Events) start collapsed:
 * the header chevron keeps the first three rows visible and the header reports
 * "3 of N"; expanding restores the full list.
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

const ROW_COUNT = 6;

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

function agent(id: string): AgentInstance {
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
  };
}

function task(id: string): Task {
  return {
    id,
    workSessionId: 'ws1',
    title: `Task ${id}`,
    status: 'active',
    ownerAgentId: 'a1',
  };
}

function statusEvent(sequence: number): NormalizedEvent {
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
    observedTimestamp: `2026-11-28T09:5${sequence}:00.000Z`,
    severity: 'info',
    quality: 'exact',
    containsSensitiveContent: false,
    workSessionId: 'ws1',
    agentId: 'a1',
    payload: { status: 'active', statusProvenance: { quality: 'exact', method: 'reported' } },
    hostSequence: sequence,
  };
}

const AGENTS = Array.from({ length: ROW_COUNT }, (_, index) => agent(`a${index + 1}`));
const TASKS = Array.from({ length: ROW_COUNT }, (_, index) => task(`t${index + 1}`));
const EVENTS = Array.from({ length: ROW_COUNT }, (_, index) => statusEvent(index + 1));

function workflowState(): Record<string, unknown> {
  return {
    snapshot: makeSnapshot({ agents: AGENTS, tasks: TASKS }),
    series: {},
    events: EVENTS,
    projectId: null,
    privacyMode: false,
    connection: 'connected',
  };
}

const eventPanelProps = {
  agentId: 'a1',
  agents: AGENTS,
  worktrees: [],
  privacyMode: false,
  maskIndex: new Map<string, number>(),
  pill: { status: 'connected' as const, label: 'Live' },
};

let container!: HTMLDivElement;
let root!: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  window.localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

async function render(ui: ReactElement): Promise<void> {
  await act(async () => {
    root.render(ui);
  });
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

function count(selector: string): number {
  return container.querySelectorAll(selector).length;
}

function chevron(): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('button.panel-collapse');
  expect(button).not.toBeNull();
  return button!;
}

describe('workflow list card collapse', () => {
  it('renders Tasks, Agent relationships and Agent Events collapsed with 3 of 6', () => {
    holder.state = workflowState();
    const html = renderToStaticMarkup(<Workflow />);

    expect((html.match(/class="wf-task"/g) ?? [])).toHaveLength(3);
    expect((html.match(/class="wf-tree-row"/g) ?? [])).toHaveLength(3);
    expect((html.match(/class="wf-event"/g) ?? [])).toHaveLength(3);
    expect((html.match(/class="panel-collapse-count"/g) ?? [])).toHaveLength(3);
    expect(html).toContain('aria-label="Expand Tasks"');
    expect(html).toContain('aria-label="Expand Agent relationships"');
    expect(html).toContain('aria-label="Expand Agent Events"');
  });

  it('shows every task after the header chevron is clicked', async () => {
    await render(
      <WorkflowTaskList
        tasks={TASKS}
        agents={AGENTS}
        worktrees={[]}
        privacyMode={false}
        maskIndex={new Map<string, number>()}
        selectedAgentId={null}
        stage={null}
        onSelectAgent={() => {}}
        onClearStage={() => {}}
      />,
    );

    expect(count('.wf-task')).toBe(3);
    expect(container.querySelector('.panel-collapse-count')?.textContent?.trim()).toBe('3 of 6');

    await click(chevron());
    expect(count('.wf-task')).toBe(ROW_COUNT);
    expect(container.querySelector('.panel-collapse-count')).toBeNull();
  });

  it('keeps the task list expanded when localStorage says so', async () => {
    window.localStorage.setItem('aidash.collapse.workflow.tasks', '0');
    await render(
      <WorkflowTaskList
        tasks={TASKS}
        agents={AGENTS}
        worktrees={[]}
        privacyMode={false}
        maskIndex={new Map<string, number>()}
        selectedAgentId={null}
        stage={null}
        onSelectAgent={() => {}}
        onClearStage={() => {}}
      />,
    );
    expect(count('.wf-task')).toBe(ROW_COUNT);
  });

  it('shows every relationship row after the header chevron is clicked', async () => {
    const nodes = relationshipTree(AGENTS);
    await render(
      <Panel
        title="Agent relationships"
        collapsible={{ storageKey: 'workflow.relationships', total: relationshipRows(nodes).length }}
      >
        <RelationshipList
          nodes={nodes}
          privacyMode={false}
          maskIndex={new Map<string, number>()}
          selectedAgentId={null}
          reviewerAgentIds={new Set<string>()}
          onSelectAgent={() => {}}
        />
      </Panel>,
    );

    expect(count('.wf-tree-row')).toBe(3);
    expect(container.querySelector('.panel-collapse-count')?.textContent?.trim()).toBe('3 of 6');
    expect(container.querySelector('.wf-tree')?.getAttribute('data-flat')).toBe('true');

    await click(chevron());
    expect(count('.wf-tree-row')).toBe(ROW_COUNT);
    expect(container.querySelector('.wf-tree')?.getAttribute('data-flat')).toBeNull();
  });

  it('shows every event after the header chevron is clicked, without collapsed detail blocks', async () => {
    await render(<AgentEventsPanel events={EVENTS} {...eventPanelProps} />);

    expect(count('.wf-event')).toBe(3);
    expect(container.querySelector('.panel-collapse-count')?.textContent?.trim()).toBe('3 of 6');
    expect(count('.wf-event-detail')).toBe(0);
    expect(count('.wf-event[data-static="true"]')).toBe(3);

    await click(chevron());
    expect(count('.wf-event')).toBe(ROW_COUNT);
    expect(count('.wf-event-detail')).toBe(ROW_COUNT);
    expect(count('.wf-event[data-static="true"]')).toBe(0);
  });
});
