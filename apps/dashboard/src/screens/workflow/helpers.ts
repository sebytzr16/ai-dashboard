import type { AgentInstance, MetricRollup, NormalizedEvent, Task, Worktree } from '@aidash/contracts';
import type { MetricPoint } from '../../store/metrics';
import { isBusyStatus } from '../../store/selectors';
import { maskPath, maskWorktreeLabel } from '../../store/privacy';
import { formatDuration } from '../../components/ui/format';
import type { TimelineCategory } from '../overview/helpers';
import { eventCategory, eventSummary, eventTime, isFeedEvent } from '../overview/helpers';

export type StageKey = 'queued' | 'working' | 'reviewing' | 'blocked' | 'completed';
export type StageCounts = Readonly<Record<StageKey, number>>;

export interface StageDefinition {
  key: StageKey;
  label: string;
  status: Task['status'];
}

export const PIPELINE_STAGES: readonly StageDefinition[] = [
  { key: 'queued', label: 'Queued', status: 'queued' },
  { key: 'working', label: 'Working', status: 'active' },
  { key: 'reviewing', label: 'Reviewing', status: 'reviewing' },
  { key: 'blocked', label: 'Blocked', status: 'blocked' },
  { key: 'completed', label: 'Completed', status: 'completed' },
];

export const STAGE_LABEL: Readonly<Record<StageKey, string>> = {
  queued: 'Queued',
  working: 'Working',
  reviewing: 'Reviewing',
  blocked: 'Blocked',
  completed: 'Completed',
};

export const TASK_STATUS_LABEL: Readonly<Record<Task['status'], string>> = {
  queued: 'Queued',
  active: 'Working',
  reviewing: 'Reviewing',
  blocked: 'Blocked',
  completed: 'Completed',
  failed: 'Failed',
  unknown: 'Unknown',
};

export const TASK_STATUS_TONE: Readonly<Record<Task['status'], 'neutral' | 'iris' | 'cyan' | 'mint' | 'amber' | 'coral'>> = {
  queued: 'neutral',
  active: 'iris',
  reviewing: 'cyan',
  blocked: 'amber',
  completed: 'mint',
  failed: 'coral',
  unknown: 'neutral',
};

export const EVENT_CATEGORIES: readonly TimelineCategory[] = [
  'agent', 'task', 'tool', 'git', 'review', 'alert', 'message', 'health',
];

export type EventTag =
  | 'Test' | 'Build' | 'Change' | 'Task' | 'Tool' | 'Review' | 'Git' | 'Alert'
  | 'Agent' | 'Message' | 'Health';

export const EVENT_TAG_TONE: Readonly<Record<EventTag, 'neutral' | 'iris' | 'cyan' | 'mint' | 'amber' | 'coral'>> = {
  Test: 'mint',
  Build: 'cyan',
  Change: 'amber',
  Task: 'cyan',
  Tool: 'mint',
  Review: 'amber',
  Git: 'iris',
  Alert: 'coral',
  Agent: 'iris',
  Message: 'neutral',
  Health: 'amber',
};

const TEST_TOOL = /test|spec|jest|vitest|pytest|check/i;
const BUILD_TOOL = /build|compile|tsc|cargo|make|bundle|vite/i;
const CHANGE_TOOL = /write|edit|patch|apply|format|rename|move/i;

/** Display tag for an event; tool invocations are refined into Test/Build/Change by name. */
export function eventTag(event: NormalizedEvent): EventTag {
  switch (event.type) {
    case 'task.assigned':
    case 'task.started':
    case 'task.updated':
    case 'task.blocked':
    case 'task.completed':
    case 'task.failed':
      return 'Task';
    case 'review.requested':
    case 'review.passed':
    case 'review.rejected':
      return 'Review';
    case 'git.changed':
      return 'Git';
    case 'alert.raised':
      return 'Alert';
    case 'tool.started':
    case 'tool.completed':
    case 'tool.failed': {
      const tool = event.payload.tool;
      if (TEST_TOOL.test(tool)) return 'Test';
      if (BUILD_TOOL.test(tool)) return 'Build';
      if (CHANGE_TOOL.test(tool)) return 'Change';
      return 'Tool';
    }
    case 'agent.started':
    case 'agent.status':
    case 'agent.idle':
    case 'agent.stopped':
    case 'metric.usage':
    case 'metric.context':
      return 'Agent';
    case 'prompt.created':
    case 'response.started':
    case 'response.delta':
    case 'response.completed':
      return 'Message';
    case 'process.resource':
    case 'adapter.health':
      return 'Health';
    default:
      return 'Tool';
  }
}

/** Only explicit or credibly derived statuses map to a pipeline stage. */
export function stageOf(status: Task['status']): StageKey | null {
  switch (status) {
    case 'queued': return 'queued';
    case 'active': return 'working';
    case 'reviewing': return 'reviewing';
    case 'blocked': return 'blocked';
    case 'completed': return 'completed';
    default: return null;
  }
}

export function countStages(tasks: readonly Task[]): StageCounts {
  const counts: Record<StageKey, number> = {
    queued: 0, working: 0, reviewing: 0, blocked: 0, completed: 0,
  };
  for (const task of tasks) {
    const stage = stageOf(task.status);
    if (stage !== null) counts[stage] += 1;
  }
  return counts;
}

export function tasksInStage(tasks: readonly Task[], stage: StageKey | null): Task[] {
  if (stage === null) return [...tasks];
  return tasks.filter((task) => stageOf(task.status) === stage);
}

/** Busiest working agent; falls back to the most recently observed agent. */
export function pickBusiestAgent(
  agents: readonly AgentInstance[],
  rollups: readonly MetricRollup[],
): string | null {
  if (agents.length === 0) return null;
  const byId = new Map(
    rollups
      .filter((rollup) => rollup.scope.kind === 'agent')
      .map((rollup) => [rollup.scope.id, rollup]),
  );
  const busy = agents.filter((agent) => isBusyStatus(agent.status));
  const pool = busy.length ? busy : agents;
  const sorted = [...pool].sort((left, right) => {
    const leftRollup = byId.get(left.id);
    const rightRollup = byId.get(right.id);
    const leftRate = leftRollup?.tokensPerSecond.value ?? -1;
    const rightRate = rightRollup?.tokensPerSecond.value ?? -1;
    if (rightRate !== leftRate) return rightRate - leftRate;
    const leftTokens = leftRollup?.totalTokens.value ?? -1;
    const rightTokens = rightRollup?.totalTokens.value ?? -1;
    if (rightTokens !== leftTokens) return rightTokens - leftTokens;
    return (right.lastObservedAt ?? '').localeCompare(left.lastObservedAt ?? '');
  });
  return sorted[0]?.id ?? null;
}

export const WORKFLOW_WINDOW_MS = 10 * 60 * 1000;

export function lastTenMinutes(points: readonly MetricPoint[]): MetricPoint[] {
  const last = points[points.length - 1];
  const end = last && Number.isFinite(last.t) ? last.t : Date.now();
  return points.filter((point) => point.t >= end - WORKFLOW_WINDOW_MS);
}

export interface SeriesDelta {
  current: number | null;
  first: number | null;
  percent: number | null;
  average: number | null;
}

export function seriesDelta(points: readonly MetricPoint[]): SeriesDelta {
  const values: number[] = [];
  for (const point of points) {
    if (Number.isFinite(point.v)) values.push(point.v);
  }
  if (values.length === 0) return { current: null, first: null, percent: null, average: null };
  const first = values[0] ?? null;
  const current = values[values.length - 1] ?? null;
  const percent = first !== null && current !== null && first > 0
    ? ((current - first) / first) * 100
    : null;
  const total = values.reduce((sum, value) => sum + value, 0);
  return { current, first, percent, average: total / values.length };
}

export interface TotalChange {
  delta: number | null;
  percent: number | null;
  current: number | null;
}

export function totalChange(points: readonly MetricPoint[]): TotalChange {
  const delta = seriesDelta(points);
  if (delta.current === null || delta.first === null) return { delta: null, percent: null, current: delta.current };
  return { delta: delta.current - delta.first, percent: delta.percent, current: delta.current };
}

export interface GitView {
  branch: string | null;
  path: string | null;
  files: number | null;
  insertions: number | null;
  deletions: number | null;
  dirty: boolean | null;
}

/** Attribution is display-only; masking never mutates the snapshot. */
export function gitView(
  worktree: Worktree | null,
  privacyMode: boolean,
  index: number,
): GitView | null {
  if (!worktree) return null;
  return {
    branch: maskWorktreeLabel(worktree.branch.value, index, privacyMode),
    path: maskPath(worktree.rootPath, privacyMode),
    files: worktree.changedFiles.value,
    insertions: worktree.insertions.value,
    deletions: worktree.deletions.value,
    dirty: worktree.dirty.value,
  };
}

export interface RelationshipNode {
  agent: AgentInstance;
  index: number;
  children: RelationshipNode[];
}

/**
 * Parent/child tree from `parentAgentId`. Agents without a reported parent are
 * roots, so a flat list is rendered plainly instead of inventing a hierarchy.
 */
export function relationshipTree(
  agents: readonly AgentInstance[],
  maxDepth = 4,
): RelationshipNode[] {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const indexById = new Map(agents.map((agent, index) => [agent.id, index]));
  const childrenByParent = new Map<string, AgentInstance[]>();
  for (const agent of agents) {
    const parentId = agent.parentAgentId;
    if (!parentId || !byId.has(parentId)) continue;
    const list = childrenByParent.get(parentId);
    if (list) list.push(agent);
    else childrenByParent.set(parentId, [agent]);
  }

  function build(agent: AgentInstance, depth: number, visited: ReadonlySet<string>): RelationshipNode {
    const nextVisited = new Set(visited);
    nextVisited.add(agent.id);
    const children: RelationshipNode[] = [];
    if (depth < maxDepth) {
      for (const child of childrenByParent.get(agent.id) ?? []) {
        if (nextVisited.has(child.id)) continue;
        children.push(build(child, depth + 1, nextVisited));
      }
    }
    return { agent, index: indexById.get(agent.id) ?? 0, children };
  }

  return agents
    .filter((agent) => !agent.parentAgentId || !byId.has(agent.parentAgentId))
    .map((agent) => build(agent, 0, new Set<string>()));
}

export function reviewerIds(tasks: readonly Task[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const task of tasks) {
    for (const review of task.reviews ?? []) {
      if (review.reviewerAgentId) ids.add(review.reviewerAgentId);
    }
  }
  return ids;
}

const BLOCKED_HINT_MS = 10 * 60 * 1000;

/** Bottleneck hints only from real counts or reported block timestamps. */
export function bottleneck(
  tasks: readonly Task[],
  events: readonly NormalizedEvent[],
  now = Date.now(),
): string | null {
  const reviewing = tasks.filter((task) => task.status === 'reviewing').length;
  if (reviewing >= 3) return `${reviewing} tasks waiting for review`;

  const blockedAt = new Map<string, number>();
  for (const event of events) {
    if (event.type !== 'task.blocked' || !event.taskId) continue;
    const parsed = Date.parse(event.observedTimestamp);
    if (!Number.isFinite(parsed)) continue;
    if (parsed > (blockedAt.get(event.taskId) ?? 0)) blockedAt.set(event.taskId, parsed);
  }
  const longBlocked = tasks.filter((task) => {
    if (task.status !== 'blocked') return false;
    const since = blockedAt.get(task.id);
    return since !== undefined && now - since > BLOCKED_HINT_MS;
  }).length;
  if (longBlocked > 0) {
    return `${longBlocked} task${longBlocked === 1 ? '' : 's'} blocked for more than 10 minutes`;
  }
  return null;
}

/** Metadata-only detail line; prompts, responses and tool output never appear here. */
export function eventDetail(event: NormalizedEvent): string | null {
  switch (event.type) {
    case 'tool.started':
    case 'tool.completed':
    case 'tool.failed': {
      const parts = [event.payload.tool];
      if (event.payload.summary) parts.push(event.payload.summary);
      if (event.payload.durationMs !== undefined) {
        const duration = formatDuration(event.payload.durationMs);
        if (duration) parts.push(duration);
      }
      return parts.join(' · ');
    }
    case 'task.assigned':
    case 'task.started':
    case 'task.updated':
    case 'task.blocked':
    case 'task.completed':
    case 'task.failed': {
      const parts: string[] = [];
      if (event.payload.stage) parts.push(`Stage: ${event.payload.stage}`);
      if (event.payload.reason) parts.push(event.payload.reason);
      return parts.length ? parts.join(' · ') : null;
    }
    case 'review.requested':
    case 'review.passed':
    case 'review.rejected': {
      const parts: string[] = [];
      if (event.payload.stage) parts.push(`Stage: ${event.payload.stage}`);
      if (event.payload.summary) parts.push(event.payload.summary);
      return parts.length ? parts.join(' · ') : null;
    }
    case 'git.changed': {
      const parts: string[] = [];
      if (event.payload.branch) parts.push(event.payload.branch);
      if (event.payload.changedFiles !== null) parts.push(`${event.payload.changedFiles} files`);
      if (event.payload.insertions !== null) parts.push(`+${event.payload.insertions}`);
      if (event.payload.deletions !== null) parts.push(`−${event.payload.deletions}`);
      return parts.length ? parts.join(' · ') : null;
    }
    case 'adapter.health': {
      return event.payload.reason ?? `Adapter ${event.payload.status}`;
    }
    case 'process.resource': {
      const parts: string[] = [];
      if (event.payload.cpuPercent !== null) parts.push(`CPU ${event.payload.cpuPercent.toFixed(0)}%`);
      if (event.payload.gpuPercent !== null) parts.push(`GPU ${event.payload.gpuPercent.toFixed(0)}%`);
      return parts.length ? parts.join(' · ') : null;
    }
    case 'agent.status':
    case 'agent.started':
    case 'agent.idle':
    case 'agent.stopped': {
      return event.payload.activity ?? null;
    }
    default:
      return null;
  }
}

export interface EventRow {
  id: string;
  time: string;
  text: string;
  category: TimelineCategory;
  tag: EventTag;
  detail: string | null;
}

export function eventRows(
  events: readonly NormalizedEvent[],
  agentId: string,
  agents: readonly AgentInstance[],
  privacyMode: boolean,
  category: TimelineCategory | 'all',
  limit = 30,
): EventRow[] {
  const index = new Map(agents.map((agent, position) => [agent.id, { agent, index: position }]));
  return events
    .filter((event) => event.agentId === agentId && isFeedEvent(event))
    .filter((event) => category === 'all' || eventCategory(event.type) === category)
    .slice(-limit)
    .reverse()
    .map((event) => ({
      id: event.eventId,
      time: eventTime(event),
      text: eventSummary(event, index, privacyMode),
      category: eventCategory(event.type),
      tag: eventTag(event),
      detail: eventDetail(event),
    }));
}
