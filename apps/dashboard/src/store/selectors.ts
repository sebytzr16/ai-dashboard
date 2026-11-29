import type {
  AgentGroup, AgentInstance, AgentStatus, DashboardPanel, DashboardSnapshot, Id, MetricRollup,
  MetricScope, PanelTarget, Quality,
} from '@aidash/contracts';
import type { DashboardStore } from './index';
import type { MetricPoint } from './metrics';
import { METRIC_NAMES, seriesKey } from './metrics';

const EMPTY_POINTS: readonly MetricPoint[] = [];
const BUSY_STATUSES: ReadonlySet<AgentStatus> = new Set(['active', 'awaiting_tool', 'awaiting_other_agent']);
const PANEL_SLOTS = [1, 2, 3, 4] as const;

const QUALITY_RANK: Readonly<Record<Quality, number>> = {
  exact: 0, derived: 1, estimated: 2, stale: 3, unavailable: 4,
};

export interface ResolvedPanel {
  slot: 1 | 2 | 3 | 4;
  panelId: Id;
  target: PanelTarget | null;
}

export interface ContextUsage {
  used: number;
  max: number;
  percent: number;
  quality: Quality;
}

export function isBusyStatus(status: AgentStatus): boolean {
  return BUSY_STATUSES.has(status);
}

export function findRollup(
  snapshot: DashboardSnapshot | null,
  kind: MetricScope['kind'],
  id: Id,
): MetricRollup | null {
  if (!snapshot) return null;
  return snapshot.rollups.find((rollup) => rollup.scope.kind === kind && rollup.scope.id === id) ?? null;
}

export function workSessionRollup(state: DashboardStore): MetricRollup | null {
  const workSessionId = state.snapshot?.workSession?.id;
  if (!workSessionId) return null;
  return findRollup(state.snapshot, 'workSession', workSessionId);
}

export function selectActiveAgentCount(state: DashboardStore): number {
  return (state.snapshot?.agents ?? []).filter((agent) => isBusyStatus(agent.status)).length;
}

export function selectAgents(state: DashboardStore): AgentInstance[] {
  const agents = state.snapshot?.agents ?? [];
  return state.projectId ? agents.filter((agent) => agent.projectId === state.projectId) : [...agents];
}

export function selectGroups(state: DashboardStore): AgentGroup[] {
  return [...(state.snapshot?.groups ?? [])];
}

export function selectAgent(state: DashboardStore, agentId: Id): AgentInstance | null {
  return state.snapshot?.agents.find((agent) => agent.id === agentId) ?? null;
}

export function selectGroup(state: DashboardStore, groupId: Id): AgentGroup | null {
  return state.snapshot?.groups.find((group) => group.id === groupId) ?? null;
}

export function selectGroupMembers(state: DashboardStore, groupId: Id): AgentInstance[] {
  const group = selectGroup(state, groupId);
  if (!group) return [];
  const members = new Map((state.snapshot?.agents ?? []).map((agent) => [agent.id, agent]));
  return group.agentIds.flatMap((id) => {
    const agent = members.get(id);
    return agent ? [agent] : [];
  });
}

export function selectAgentSeries(state: DashboardStore, agentId: Id): readonly MetricPoint[] {
  return state.series[seriesKey('agent', agentId, METRIC_NAMES.tokensPerSecond)] ?? EMPTY_POINTS;
}

export function selectGroupSeries(state: DashboardStore, groupId: Id): readonly MetricPoint[] {
  const direct = state.series[seriesKey('group', groupId, METRIC_NAMES.tokensPerSecond)];
  if (direct) return direct;
  // The host aggregates at agent granularity; sum member agent series per bucket.
  const group = selectGroup(state, groupId);
  if (!group) return EMPTY_POINTS;
  const byTime = new Map<number, number>();
  for (const agentId of group.agentIds) {
    const points = state.series[seriesKey('agent', agentId, METRIC_NAMES.tokensPerSecond)];
    if (!points) continue;
    for (const point of points) byTime.set(point.t, (byTime.get(point.t) ?? 0) + point.v);
  }
  if (byTime.size === 0) return EMPTY_POINTS;
  return [...byTime].map(([t, v]) => ({ t, v })).sort((left, right) => left.t - right.t);
}

export function selectWorkSessionSeries(
  state: DashboardStore,
  metric: string = METRIC_NAMES.tokensPerSecond,
): readonly MetricPoint[] {
  const workSessionId = state.snapshot?.workSession?.id;
  if (!workSessionId) return EMPTY_POINTS;
  return state.series[seriesKey('workSession', workSessionId, metric)] ?? EMPTY_POINTS;
}

/** Context ratio is only reported when both sides are measured and the capacity is usable. */
export function contextFromRollup(rollup: MetricRollup | null): ContextUsage | null {
  if (!rollup) return null;
  const used = rollup.contextUsedTokens;
  const max = rollup.contextMaxTokens;
  const usedValue = used.value;
  const maxValue = max.value;
  if (usedValue === null || maxValue === null || maxValue <= 0 || usedValue < 0) return null;
  if (used.quality === 'unavailable' || max.quality === 'unavailable') return null;
  const quality = QUALITY_RANK[used.quality] >= QUALITY_RANK[max.quality] ? used.quality : max.quality;
  return {
    used: usedValue,
    max: maxValue,
    percent: Math.min(100, (usedValue / maxValue) * 100),
    quality,
  };
}

function busyScore(agent: AgentInstance, rollups: Map<string, MetricRollup>): number {
  const rollup = rollups.get(`agent:${agent.id}`);
  const rate = rollup?.tokensPerSecond.value ?? 0;
  const tokens = rollup?.totalTokens.value ?? 0;
  return rate * 1000 + tokens + (isBusyStatus(agent.status) ? 1_000_000 : 0);
}

function autoTargets(snapshot: DashboardSnapshot | null): PanelTarget[] {
  if (!snapshot) return [];
  const groups = [...snapshot.groups].sort((a, b) => b.agentIds.length - a.agentIds.length || a.name.localeCompare(b.name));
  const targets: PanelTarget[] = groups.slice(0, PANEL_SLOTS.length).map((group) => ({ kind: 'group', id: group.id }));
  if (targets.length >= PANEL_SLOTS.length) return targets;

  const rollups = new Map(snapshot.rollups.map((rollup) => [`${rollup.scope.kind}:${rollup.scope.id}`, rollup]));
  const groupedIds = new Set(groups.flatMap((group) => group.agentIds));
  const ungrouped = snapshot.agents.filter((agent) => !groupedIds.has(agent.id));
  const pool = ungrouped.length ? ungrouped : snapshot.agents;
  const sorted = [...pool].sort((a, b) =>
    busyScore(b, rollups) - busyScore(a, rollups) ||
    (b.lastObservedAt ?? '').localeCompare(a.lastObservedAt ?? ''));
  for (const agent of sorted) {
    if (targets.length >= PANEL_SLOTS.length) break;
    targets.push({ kind: 'agent', id: agent.id });
  }
  return targets;
}

/**
 * Panel targets in slot order. Configured targets win; when none are configured the
 * dashboard auto-assigns the largest groups first, then the busiest agents.
 */
export function resolvePanels(
  snapshot: DashboardSnapshot | null,
  configured: readonly DashboardPanel[] | null,
): ResolvedPanel[] {
  const source = configured ?? snapshot?.panels ?? [];
  const hasConfiguredTarget = source.some((panel) => panel.target !== null);
  if (!hasConfiguredTarget) {
    const targets = autoTargets(snapshot);
    return PANEL_SLOTS.map((slot, index) => ({
      slot,
      panelId: `auto-${slot}`,
      target: targets[index] ?? null,
    }));
  }
  return PANEL_SLOTS.map((slot) => {
    const panel = source.find((candidate) => candidate.slot === slot);
    return {
      slot,
      panelId: panel?.id ?? `empty-${slot}`,
      target: panel?.target ?? null,
    };
  });
}

export function selectPanels(state: DashboardStore): ResolvedPanel[] {
  return resolvePanels(state.snapshot, state.configuredPanels);
}
