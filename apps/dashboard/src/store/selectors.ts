import type {
  AgentGroup, AgentInstance, AgentRole, AgentStatus, DashboardPanel, DashboardSnapshot, Id, MetricRollup,
  MetricSample, MetricScope, PanelTarget, Project, Quality,
} from '@aidash/contracts';
import { DEFAULT_AGENT_ROLES, catalogIntegrationId } from '@aidash/contracts';
import type { ConnectionState, DashboardStore } from './index';
import type { MetricPoint } from './metrics';
import { METRIC_NAMES, seriesKey } from './metrics';
import { PRIVACY_PLACEHOLDER, maskProjectName } from './privacy';

const EMPTY_POINTS: readonly MetricPoint[] = [];
const BUSY_STATUSES: ReadonlySet<AgentStatus> = new Set(['active', 'awaiting_tool', 'awaiting_other_agent']);
const PANEL_SLOTS = [1, 2, 3, 4] as const;

const QUALITY_RANK: Readonly<Record<Quality, number>> = {
  exact: 0, derived: 1, estimated: 2, stale: 3, unavailable: 4,
};

/** Worst measured quality wins: a group is only as trustworthy as its weakest member. */
function worstQuality(left: Quality, right: Quality): Quality {
  return QUALITY_RANK[left] >= QUALITY_RANK[right] ? left : right;
}

export type ConnectionPillStatus = ConnectionState | 'demo';

export interface ConnectionPill {
  status: ConnectionPillStatus;
  label: string;
}

/**
 * Top-bar connection pill. Demo snapshots are not a live connection even though the
 * websocket is connected, so they get their own iris "Demo" state.
 */
export function connectionPill(connection: ConnectionState, mode: string | null | undefined): ConnectionPill {
  if (connection === 'connected' && mode === 'demo') return { status: 'demo', label: 'Demo' };
  switch (connection) {
    case 'connected': return { status: 'connected', label: 'Live' };
    case 'connecting': return { status: 'connecting', label: 'Connecting' };
    case 'reconnecting': return { status: 'reconnecting', label: 'Reconnecting' };
    default: return { status: 'disconnected', label: 'Offline' };
  }
}

const PROJECT_ACRONYMS = new Set(['ai', 'api', 'ci', 'cd', 'cpu', 'db', 'gpu', 'id', 'llm', 'ui', 'ux']);

/** Readable fallback for demo project ids that only carry a slug as their name. */
function humanizeProjectId(projectId: string): string {
  const tail = projectId.split(':').filter(Boolean).pop() ?? projectId;
  const words = tail.split(/[-_]+/).filter(Boolean);
  if (words.length === 0) return projectId;
  return words
    .map((word) => (PROJECT_ACRONYMS.has(word.toLowerCase())
      ? word.toUpperCase()
      : `${word.charAt(0).toUpperCase()}${word.slice(1)}`))
    .join(' ');
}

/**
 * One project label for the top-bar switcher and the Performance chips. The snapshot's
 * project name wins; a project whose stored name is still its raw id (the demo source)
 * falls back to a readable slug, and a missing project keeps its id.
 */
export function projectDisplayName(
  projectId: string,
  projects: readonly Project[],
  privacyMode: boolean,
): string {
  const index = projects.findIndex((project) => project.id === projectId);
  if (index < 0) return privacyMode ? PRIVACY_PLACEHOLDER : projectId;
  const project = projects[index];
  if (!project) return privacyMode ? PRIVACY_PLACEHOLDER : projectId;
  const name = project.name && project.name !== project.id
    ? project.name
    : humanizeProjectId(project.id);
  return maskProjectName(name, index, privacyMode);
}

/** Latest cost sample per WorkSession, cached by the samples array identity. */
const costSampleCache = new WeakMap<readonly MetricSample[], Map<string, MetricSample | null>>();

export interface ResolvedPanel {
  slot: 1 | 2 | 3 | 4;
  panelId: Id;
  target: PanelTarget | null;
  /** True when the target comes from a saved pin rather than auto-assignment. */
  pinned: boolean;
}

export interface ContextUsage {
  used: number;
  max: number;
  percent: number;
  quality: Quality;
}

export interface MetricSummary {
  value: number | null;
  quality: Quality;
}

/** Member-derived totals for a group panel: host group rollup when present, else member sums. */
export interface GroupAggregate {
  totalTokens: MetricSummary;
  tokensPerSecond: MetricSummary;
  context: ContextUsage | null;
}

/** Estimated cost published as a metric sample by the host (demo price table). */
export interface CostEstimate {
  amount: number;
  currency: string;
  quality: Quality;
  asOf?: string;
  note?: string;
}

export function isBusyStatus(status: AgentStatus): boolean {
  return BUSY_STATUSES.has(status);
}

export type AgentRoleLabel = 'Orchestrator' | 'Worker' | 'Reviewer' | 'Subagent';

export interface AgentRoleSettings {
  agentRoles?: Readonly<Record<string, AgentRole>> | null;
}

/**
 * The integration a connection belongs to; agent ids carry it before the first
 * colon. Adapter ids resolve to their catalog id, because settings and the host
 * snapshot are keyed on the catalog id (`claude`, not the `claude-code` adapter).
 */
export function agentIntegrationId(
  snapshot: Pick<DashboardSnapshot, 'connections'> | null,
  agent: Pick<AgentInstance, 'connectionId' | 'id'>,
): string | null {
  const connection = snapshot?.connections.find((candidate) => candidate.id === agent.connectionId);
  const integrationId = connection?.integrationId ?? agent.id.split(':')[0];
  return integrationId ? catalogIntegrationId(integrationId) : null;
}

/**
 * Card role for one agent. A child of another agent is always a Subagent; every
 * other agent uses the configured role for its integration, and `none` renders
 * no chip at all.
 */
export function agentRole(
  agent: Pick<AgentInstance, 'parentAgentId'>,
  integrationId: string | null | undefined,
  settings?: AgentRoleSettings | null,
): AgentRoleLabel | null {
  if (agent.parentAgentId) return 'Subagent';
  const roles = settings?.agentRoles ?? DEFAULT_AGENT_ROLES;
  const catalogId = integrationId ? catalogIntegrationId(integrationId) : null;
  const configured = (catalogId ? roles[catalogId] : undefined) ?? 'none';
  switch (configured) {
    case 'orchestrator': return 'Orchestrator';
    case 'worker': return 'Worker';
    case 'reviewer': return 'Reviewer';
    default: return null;
  }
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

function lastSeriesValue(points: readonly MetricPoint[]): number | null {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const value = points[index]?.v;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

/**
 * Newest WorkSession cost sample. Components subscribe to the sample (stable
 * reference) and read fields during render; `selectWorkSessionCost` wraps it for
 * non-React consumers and tests.
 */
export function selectWorkSessionCostSample(state: DashboardStore): MetricSample | null {
  const workSessionId = state.snapshot?.workSession?.id ?? null;
  const cacheKey = workSessionId ?? '';
  let bySession = costSampleCache.get(state.samples);
  if (!bySession) {
    bySession = new Map();
    costSampleCache.set(state.samples, bySession);
  } else if (bySession.has(cacheKey)) {
    return bySession.get(cacheKey) ?? null;
  }
  let best: MetricSample | null = null;
  for (const sample of state.samples) {
    if (sample.metric !== METRIC_NAMES.cost || sample.scope.kind !== 'workSession') continue;
    if (workSessionId !== null && sample.scope.id !== workSessionId) continue;
    const amount = sample.measurement.value;
    if (amount === null || !Number.isFinite(amount)) continue;
    if (best && best.periodEnd >= sample.periodEnd) continue;
    best = sample;
  }
  bySession.set(cacheKey, best);
  return best;
}

/** Latest WorkSession cost estimate; the host publishes it with quality `estimated`. */
export function selectWorkSessionCost(state: DashboardStore): CostEstimate | null {
  const sample = selectWorkSessionCostSample(state);
  if (!sample) return null;
  const amount = sample.measurement.value;
  if (amount === null || !Number.isFinite(amount)) return null;
  const note = sample.assumptions ?? sample.measurement.note;
  return {
    amount,
    currency: sample.currency ?? 'USD',
    quality: sample.measurement.quality,
    asOf: sample.periodEnd,
    ...(note ? { note } : {}),
  };
}

/**
 * Group tokens. The host group rollup already skips members covered by an
 * inclusive ancestor, so prefer it; only sum member rollups when it is missing.
 * A member with an unknown total makes the whole group unavailable, never zero.
 */
function groupTotalTokens(
  groupRollup: MetricRollup | undefined,
  memberIds: readonly Id[],
  rollups: ReadonlyMap<string, MetricRollup>,
): MetricSummary {
  const rolled = groupRollup?.totalTokens;
  if (rolled && rolled.value !== null && rolled.quality !== 'unavailable') {
    return { value: rolled.value, quality: rolled.quality };
  }
  if (memberIds.length === 0) return { value: null, quality: 'unavailable' };
  let sum = 0;
  let quality: Quality = 'exact';
  for (const id of memberIds) {
    const measured = rollups.get(`agent:${id}`)?.totalTokens;
    if (!measured || measured.value === null || measured.quality === 'unavailable') {
      return { value: null, quality: 'unavailable' };
    }
    sum += measured.value;
    quality = worstQuality(quality, measured.quality);
  }
  return { value: sum, quality };
}

/**
 * Group totals built from member agents. Token totals come from the host group
 * rollup when it exists (so inclusive ancestors are not counted twice), rates are
 * summed over members and context is only averaged when every member reports both
 * sides of the ratio. Quality is the worst member measurement, never a hard-coded
 * `derived`.
 */
export function groupAggregate(
  state: Pick<DashboardStore, 'snapshot' | 'series'>,
  groupId: Id,
): GroupAggregate {
  const snapshot = state.snapshot;
  const group = (snapshot?.groups ?? []).find((candidate) => candidate.id === groupId) ?? null;
  if (!group) {
    return {
      totalTokens: { value: null, quality: 'unavailable' },
      tokensPerSecond: { value: null, quality: 'unavailable' },
      context: null,
    };
  }

  const agentIds = new Set((snapshot?.agents ?? []).map((agent) => agent.id));
  const memberCount = group.agentIds.length;
  const memberIds = group.agentIds.filter((id) => agentIds.has(id));
  const rollups = new Map<string, MetricRollup>(
    (snapshot?.rollups ?? []).map((rollup) => [`${rollup.scope.kind}:${rollup.scope.id}`, rollup]),
  );
  const totalTokens = groupTotalTokens(rollups.get(`group:${group.id}`), memberIds, rollups);

  let rate = 0;
  let rateCount = 0;
  let rateQuality: Quality = 'exact';
  let usedSum = 0;
  let maxSum = 0;
  let contextCount = 0;
  let contextQuality: Quality = 'exact';

  for (const id of memberIds) {
    const rollup = rollups.get(`agent:${id}`);
    const seriesRate = lastSeriesValue(state.series[seriesKey('agent', id, METRIC_NAMES.tokensPerSecond)] ?? EMPTY_POINTS);
    const rollupRate = rollup?.tokensPerSecond.value ?? null;
    const memberRate = seriesRate ?? rollupRate;
    if (memberRate !== null) {
      rate += memberRate;
      rateCount += 1;
      const rollupQuality = rollup?.tokensPerSecond.quality;
      rateQuality = worstQuality(
        rateQuality,
        rollupQuality && rollupQuality !== 'unavailable' ? rollupQuality : 'derived',
      );
    }
    const context = contextFromRollup(rollup ?? null);
    if (context) {
      usedSum += context.used;
      maxSum += context.max;
      contextCount += 1;
      contextQuality = worstQuality(contextQuality, context.quality);
    }
  }

  // A member the group declares but the snapshot no longer lists is unreported, not zero.
  const rateKnown = memberCount > 0 && rateCount === memberCount;
  // A partial average would present three of five members as the whole group, so the
  // group context stays unavailable until every declared member reports used and capacity.
  const context: ContextUsage | null = memberCount > 0 &&
    contextCount === memberCount && maxSum > 0
    ? {
        used: usedSum / contextCount,
        max: maxSum / contextCount,
        percent: Math.min(100, (usedSum / maxSum) * 100),
        quality: contextQuality,
      }
    : null;

  return {
    totalTokens,
    tokensPerSecond: {
      value: rateKnown ? rate : null,
      quality: rateKnown ? rateQuality : 'unavailable',
    },
    context,
  };
}

export function selectGroupAggregate(state: DashboardStore, groupId: Id): GroupAggregate {
  return groupAggregate(state, groupId);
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

const ORCHESTRATOR_WINDOW_MS = 10 * 60 * 1000;
const RECENT_BUSY_WINDOW_MS = 2 * 60 * 1000;
const RATE_FRESH_WINDOW_MS = 2 * 60 * 1000;

function observedAtMs(agent: AgentInstance): number {
  const parsed = agent.lastObservedAt ? Date.parse(agent.lastObservedAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function observedWithin(agent: AgentInstance, nowMs: number, windowMs: number): boolean {
  if (!Number.isFinite(nowMs)) return false;
  const observed = observedAtMs(agent);
  if (!Number.isFinite(observed)) return false;
  // A timestamp ahead of the host clock is not evidence of recent activity.
  const age = nowMs - observed;
  return age >= 0 && age <= windowMs;
}

/**
 * A rollup rate is only a live signal while its asOf is fresh; a finished agent
 * keeps publishing its last rate long after it stopped working.
 */
function freshRate(agent: AgentInstance, rollups: Map<string, MetricRollup>, nowMs: number): number {
  const measured = rollups.get(`agent:${agent.id}`)?.tokensPerSecond;
  const value = measured?.value;
  if (value === null || value === undefined || !Number.isFinite(value)) return 0;
  // A timestamped rate older than the recent window is a finished agent's last
  // rate, not a live signal. Older payloads without asOf keep their derived rate.
  const asOfRaw = measured?.asOf;
  if (asOfRaw !== undefined) {
    const asOf = Date.parse(asOfRaw);
    if (!Number.isFinite(nowMs) || !Number.isFinite(asOf)) return 0;
    // A rate timestamped in the future cannot stay fresh forever on a skewed clock.
    const age = nowMs - asOf;
    if (age < 0 || age > RATE_FRESH_WINDOW_MS) return 0;
  }
  return value;
}

/**
 * Auto-slot priority: orchestrators first, then agents that are provably working
 * now. A rate whose asOf is stale never lifts a finished agent above a runner.
 */
function autoRank(
  agent: AgentInstance,
  snapshot: DashboardSnapshot,
  roles: Readonly<Record<string, AgentRole>>,
  nowMs: number,
): number {
  const role = agentRole(agent, agentIntegrationId(snapshot, agent), { agentRoles: roles });
  const busy = isBusyStatus(agent.status);
  if (role === 'Orchestrator' && (busy || observedWithin(agent, nowMs, ORCHESTRATOR_WINDOW_MS))) return 0;
  if (busy && observedWithin(agent, nowMs, RECENT_BUSY_WINDOW_MS)) return 1;
  if (busy) return 2;
  return 3;
}

interface GroupCandidate {
  group: AgentGroup;
  parentId: Id | null;
  workers: number;
}

/**
 * A group panel is only useful when the parent really coordinates workers. One
 * child is a wrapper (a worker group behind an orchestrator), not a team.
 */
function groupCandidates(snapshot: DashboardSnapshot): GroupCandidate[] {
  const byId = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
  const children = new Map<Id, number>();
  for (const agent of snapshot.agents) {
    if (!agent.parentAgentId) continue;
    children.set(agent.parentAgentId, (children.get(agent.parentAgentId) ?? 0) + 1);
  }
  return snapshot.groups
    .map((group) => {
      const parents = new Set<Id | null>(group.agentIds.map((id) => byId.get(id)?.parentAgentId ?? null));
      const [onlyParent] = parents;
      const parentId = parents.size === 1 && onlyParent !== undefined ? onlyParent : null;
      const workers = group.agentIds.filter((id) => (children.get(id) ?? 0) === 0).length;
      return { group, parentId, workers };
    })
    .filter((candidate) => candidate.workers >= 2)
    .sort((left, right) =>
      right.group.agentIds.length - left.group.agentIds.length ||
      right.workers - left.workers ||
      left.group.name.localeCompare(right.group.name));
}

function autoTargets(
  snapshot: DashboardSnapshot | null,
  agentRoles?: Readonly<Record<string, AgentRole>> | null,
): PanelTarget[] {
  if (!snapshot) return [];
  const targets: PanelTarget[] = [];
  const shown = new Set<Id>();
  const roles = agentRoles ?? DEFAULT_AGENT_ROLES;
  const agentsById = new Map(snapshot.agents.map((agent) => [agent.id, agent]));

  for (const candidate of groupCandidates(snapshot)) {
    if (targets.length >= PANEL_SLOTS.length) break;
    // Never nest a group inside itself or repeat a member already on screen.
    if (candidate.parentId && shown.has(candidate.parentId)) continue;
    if (candidate.group.agentIds.some((id) => shown.has(id))) continue;
    targets.push({ kind: 'group', id: candidate.group.id });
    for (const id of candidate.group.agentIds) shown.add(id);
    // The group title already represents its parent agent, except an orchestrator
    // parent: the spec wants both its team tile and its own Orchestrator tile.
    if (candidate.parentId) {
      const parent = agentsById.get(candidate.parentId);
      const parentRole = parent
        ? agentRole(parent, agentIntegrationId(snapshot, parent), { agentRoles: roles })
        : null;
      if (parentRole !== 'Orchestrator') shown.add(candidate.parentId);
    }
  }
  if (targets.length >= PANEL_SLOTS.length) return targets;

  const rollups = new Map(snapshot.rollups.map((rollup) => [`${rollup.scope.kind}:${rollup.scope.id}`, rollup]));
  const nowMs = Date.parse(snapshot.asOf);
  const originalOrder = new Map(snapshot.agents.map((agent, index) => [agent.id, index]));
  const sorted = snapshot.agents
    .filter((agent) => !shown.has(agent.id))
    .sort((a, b) => {
      const rankA = autoRank(a, snapshot, roles, nowMs);
      const rankB = autoRank(b, snapshot, roles, nowMs);
      if (rankA !== rankB) return rankA - rankB;
      // Only "busy in the last two minutes" ranks by throughput; everything else
      // is recent first, so a stale high rate cannot outrank a running agent.
      const rateA = rankA === 1 ? freshRate(a, rollups, nowMs) : 0;
      const rateB = rankB === 1 ? freshRate(b, rollups, nowMs) : 0;
      if (rateB !== rateA) return rateB - rateA;
      const observedA = observedAtMs(a);
      const observedB = observedAtMs(b);
      if (observedA !== observedB) return observedB > observedA ? 1 : -1;
      return (originalOrder.get(a.id) ?? 0) - (originalOrder.get(b.id) ?? 0);
    });
  for (const agent of sorted) {
    if (targets.length >= PANEL_SLOTS.length) break;
    targets.push({ kind: 'agent', id: agent.id });
  }
  return targets;
}

/**
 * A persisted panel target is only usable while its agent/group still exists in
 * the snapshot. Other target kinds stay as configured; the snapshot does not
 * always materialise them.
 */
function targetInSnapshot(snapshot: DashboardSnapshot, target: PanelTarget): boolean {
  switch (target.kind) {
    case 'agent': return snapshot.agents.some((agent) => agent.id === target.id);
    case 'group': return snapshot.groups.some((group) => group.id === target.id);
    default: return true;
  }
}

function targetKey(target: PanelTarget): string {
  return `${target.kind}:${target.id}`;
}

/**
 * Panel targets in slot order. A configured target whose agent/group is still in
 * the snapshot is pinned to its slot. Every other slot auto-fills: teams (a parent
 * with at least two worker children) from the largest down, then orchestrators and
 * agents that are working now, skipping anything a pinned or earlier panel shows.
 */
export function resolvePanels(
  snapshot: DashboardSnapshot | null,
  configured: readonly DashboardPanel[] | null,
  agentRoles?: Readonly<Record<string, AgentRole>> | null,
): ResolvedPanel[] {
  const source = configured ?? snapshot?.panels ?? [];
  const pinned = new Map<number, DashboardPanel & { target: PanelTarget }>();
  for (const panel of source) {
    const target = panel.target;
    if (!target || pinned.has(panel.slot)) continue;
    if (snapshot && !targetInSnapshot(snapshot, target)) continue;
    pinned.set(panel.slot, { ...panel, target });
  }
  const used = new Set<string>();
  const usedAgents = new Set<Id>();
  for (const { target } of pinned.values()) {
    used.add(targetKey(target));
    if (target.kind === 'agent') usedAgents.add(target.id);
    if (target.kind === 'group') {
      const group = snapshot?.groups.find((candidate) => candidate.id === target.id);
      for (const id of group?.agentIds ?? []) usedAgents.add(id);
    }
  }
  const knownGroups = snapshot?.groups ?? [];
  const available = autoTargets(snapshot, agentRoles).filter((target) => {
    if (used.has(targetKey(target))) return false;
    if (target.kind === 'agent') return !usedAgents.has(target.id);
    const group = knownGroups.find((candidate) => candidate.id === target.id);
    return !group || !group.agentIds.some((id) => usedAgents.has(id));
  });
  let cursor = 0;
  return PANEL_SLOTS.map((slot) => {
    const panel = pinned.get(slot);
    if (panel) return { slot, panelId: panel.id, target: panel.target, pinned: true };
    return { slot, panelId: `auto-${slot}`, target: available[cursor++] ?? null, pinned: false };
  });
}

/**
 * The configured panel list after pinning `target` into `slot` (or unpinning the
 * slot when `target` is null). The same target is unpinned from any other slot,
 * so each entity shows once; ids stay unique and at most four panels remain.
 */
export function pinPanelTarget(
  current: readonly DashboardPanel[] | null,
  slot: 1 | 2 | 3 | 4,
  target: PanelTarget | null,
): DashboardPanel[] {
  const key = target ? targetKey(target) : null;
  const kept = (current ?? []).filter((panel) =>
    panel.target !== null &&
    panel.slot !== slot &&
    targetKey(panel.target) !== key);
  if (target) {
    const ids = new Set(kept.map((panel) => panel.id));
    let id = `pin-${slot}`;
    for (let n = 2; ids.has(id); n += 1) id = `pin-${slot}-${n}`;
    kept.push({ id, slot, target });
  }
  return kept.sort((a, b) => a.slot - b.slot).slice(0, PANEL_SLOTS.length);
}

export function selectPanels(state: DashboardStore): ResolvedPanel[] {
  return resolvePanels(state.snapshot, state.configuredPanels, state.agentRoles);
}
