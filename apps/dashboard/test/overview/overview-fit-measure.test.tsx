// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import type { AgentGroup, AgentInstance, DashboardSnapshot, Measured, MetricRollup, Quality } from '@aidash/contracts';
import { GroupPanel } from '../../src/screens/overview/GroupPanel';

// uPlot reads matchMedia at import time; jsdom has none.
vi.hoisted(() => Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) }));

/**
 * The tablet report: the worker group cell had ~250 px free below its three
 * rendered rows, so the panel must derive the row count from the measured table
 * area (real row pitch, header and rendered footer subtracted), not from the
 * panel height divided by the old 70 px heuristic.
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

const MEMBER_IDS = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8'];

const GROUPS: AgentGroup[] = [
  { id: 'group:wrapper', name: 'Worker group team', agentIds: MEMBER_IDS, runtimeSessionIds: [] },
];

function agent(id: string, parentAgentId: string | null = null): AgentInstance {
  return {
    id,
    workSessionId: 'ws1',
    connectionId: 'mock:demo',
    name: `Agent ${id}`,
    runtimeSessionIds: [],
    parentAgentId,
    status: 'active',
    statusProvenance: { quality: 'exact', method: 'reported' },
    lastObservedAt: '2026-11-28T09:59:00.000Z',
  };
}

function rollup(id: string): MetricRollup {
  const unavailable = measured<number>(null, 'unavailable');
  return {
    scope: { kind: 'agent', id },
    inputTokens: unavailable,
    outputTokens: unavailable,
    totalTokens: measured(1000, 'exact'),
    cacheReadTokens: unavailable,
    cacheWriteTokens: unavailable,
    reasoningTokens: unavailable,
    tokensPerSecond: measured(4, 'derived'),
    firstTokenLatencyMs: unavailable,
    responseDurationMs: unavailable,
    contextUsedTokens: unavailable,
    contextMaxTokens: unavailable,
    quotaUsedPercent: unavailable,
    cost: measured<{ amount: number; currency: string }>(null, 'unavailable'),
    requests: unavailable,
    errors: unavailable,
    retries: unavailable,
    activeAgents: measured(8, 'derived'),
  };
}

function rect(height: number, top = 0): DOMRect {
  return {
    x: 0, y: top, width: 400, height, top, bottom: top + height, left: 0, right: 400,
    toJSON: () => ({}),
  } as DOMRect;
}

/** Tablet portrait cell by default; the short-cell test flips this on. */
let shortCell = false;
/** Stretched portrait footer: the summary's grid row is taller than its content. */
let stretchedFooter = false;

function geometry(element: Element): DOMRect {
  if (shortCell) {
    if (element.classList.contains('group-body')) return rect(142);
    if (element.classList.contains('group-table')) return rect(100, 40);
    if (element.classList.contains('group-summary')) return rect(0);
    if (element.classList.contains('group-table-head')) return rect(22, 40);
    if (element.classList.contains('group-row')) return rect(26, 70);
    return rect(0);
  }
  if (stretchedFooter) {
    if (element.classList.contains('group-body')) return rect(300);
    if (element.classList.contains('group-table')) return rect(80, 60);
    if (element.classList.contains('group-summary')) return rect(150, 150);
    if (element.classList.contains('group-summary-metric')) {
      const index = Array.from(element.parentElement?.children ?? []).indexOf(element);
      return rect(30, 150 + index * 36);
    }
    if (element.classList.contains('group-table-head')) return rect(22, 60);
    if (element.classList.contains('group-row')) return rect(26, 90);
    return rect(0);
  }
  if (element.classList.contains('group-body')) return rect(480);
  if (element.classList.contains('group-table')) return rect(300, 60);
  if (element.classList.contains('group-summary')) return rect(90, 380);
  if (element.classList.contains('group-table-head')) return rect(22, 60);
  if (element.classList.contains('group-row')) return rect(26, 90);
  return rect(0);
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  observe(): void { /* geometry is read synchronously by the panel */ }

  unobserve(): void { /* nothing to release */ }

  disconnect(): void { /* nothing to release */ }

  trigger(height: number): void {
    this.callback(
      [{ contentRect: { height } }] as unknown as ResizeObserverEntry[],
      this as unknown as ResizeObserver,
    );
  }
}

let container: HTMLDivElement;
let root: Root;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
  shortCell = false;
  stretchedFooter = false;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return geometry(this);
  });
  MockResizeObserver.instances = [];
  holder.state = {
    snapshot: snapshot({
      agents: [agent('wrapper'), ...MEMBER_IDS.map((id) => agent(id, 'wrapper'))],
      groups: GROUPS,
      rollups: MEMBER_IDS.map(rollup),
    }),
    events: [],
    samples: [],
    series: {},
    connection: 'connected',
    privacyMode: false,
  };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('group panel measured fit', () => {
  it('shows every subagent that fits the measured table area', async () => {
    await act(async () => {
      root.render(<GroupPanel groupId="group:wrapper" />);
    });
    // Re-measure through the observer, as the tablet does on resize/fullscreenchange.
    await act(async () => {
      for (const observer of MockResizeObserver.instances) observer.trigger(480);
    });

    expect(container.querySelectorAll('.group-row')).toHaveLength(MEMBER_IDS.length);
    expect(container.textContent ?? '').not.toContain('more');
  });

  it('still hides members and reserves the +N more line when the cell is short', async () => {
    shortCell = true;

    await act(async () => {
      root.render(<GroupPanel groupId="group:wrapper" />);
    });
    await act(async () => {
      for (const observer of MockResizeObserver.instances) observer.trigger(150);
    });

    expect(container.querySelectorAll('.group-row')).toHaveLength(3);
    expect(container.textContent ?? '').toContain('+5 more');
  });

  it('fits one more row when the portrait summary row is taller than its content', async () => {
    stretchedFooter = true;

    await act(async () => {
      root.render(<GroupPanel groupId="group:wrapper" />);
    });
    await act(async () => {
      for (const observer of MockResizeObserver.instances) observer.trigger(300);
    });

    // The footer's 150 px grid row carries ~48 px of stretch below its 102 px of
    // content; only the rendered content may be subtracted from the row budget.
    expect(container.querySelectorAll('.group-row')).toHaveLength(5);
    expect(container.textContent ?? '').toContain('+3 more');
  });
});
