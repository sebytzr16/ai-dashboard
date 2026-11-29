import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Bot, ChevronRight, Circle, GitBranch, MessageSquare, Radio,
} from 'lucide-react';
import type { AgentInstance, Measured, Task, Worktree } from '@aidash/contracts';
import type { ContextUsage } from '../../store/selectors';
import type { ConnectionPill } from '../../store/selectors';
import { maskWorktreeLabel } from '../../store/privacy';
import {
  ContextMeter, EmptyState, MeasuredValue, Panel, QualityBadge, StatTile, StatusChip, Tag,
  formatCompact, formatNumber, formatRelativeAge,
} from '../../components/ui';
import type { NormalizedEvent } from '@aidash/contracts';
import {
  EVENT_CATEGORIES, EVENT_TAG_TONE, PIPELINE_STAGES, STAGE_LABEL, TASK_STATUS_LABEL, TASK_STATUS_TONE,
  eventRows, maskTaskTitle, maskedAgentName, tasksInStage,
} from './helpers';
import type {
  EventRow, GitView, RelationshipNode, StageCounts, StageKey,
} from './helpers';
import { CATEGORY_LABEL } from '../overview/helpers';
import type { TimelineCategory } from '../overview/helpers';

function qualityNote(quality: Measured<number>): ReactNode {
  if (quality.value === null || quality.quality === 'exact') return null;
  return (
    <QualityBadge
      quality={quality.quality}
      {...(quality.asOf === undefined ? {} : { asOf: quality.asOf })}
    />
  );
}

export interface WorkflowKpiRowProps {
  activeAgents: number;
  configuredAgents: number;
  totalTokens: Measured<number>;
  tokensPerSecond: Measured<number>;
  activeAlerts: number;
  warningAlerts: number;
  reviewTasks: number;
}

export function WorkflowKpiRow({
  activeAgents, configuredAgents, totalTokens, tokensPerSecond, activeAlerts, warningAlerts, reviewTasks,
}: WorkflowKpiRowProps) {
  return (
    <section className="stat-grid" aria-label="Workflow summary">
      <StatTile
        compact
        label="Active agents"
        value={configuredAgents === 0 ? '—' : `${activeAgents} / ${configuredAgents}`}
        meta={configuredAgents === 0 ? 'No agents configured' : `${configuredAgents} configured`}
      />
      <StatTile
        compact
        label="Total tokens"
        value={<MeasuredValue value={totalTokens.value} format={formatCompact} unavailableReason="Token totals are not reported by this source" />}
        meta={qualityNote(totalTokens)}
      />
      <StatTile
        compact
        label="Avg tokens/s"
        value={<MeasuredValue value={tokensPerSecond.value} format={formatCompact} unit="t/s" unavailableReason="Throughput needs measured generation intervals" />}
        meta={qualityNote(tokensPerSecond)}
      />
      <StatTile
        compact
        label="Alerts"
        tone={activeAlerts > 0 ? 'danger' : 'neutral'}
        value={String(activeAlerts)}
        meta={`${warningAlerts} warning${warningAlerts === 1 ? '' : 's'} · ${reviewTasks} review${reviewTasks === 1 ? '' : 's'}`}
      />
    </section>
  );
}

export interface WorkflowProgressProps {
  counts: StageCounts;
  selected: StageKey | null;
  onSelect: (stage: StageKey | null) => void;
  pill: ConnectionPill;
}

function ConnectionBadge({ pill }: { pill: ConnectionPill }) {
  const tone = pill.status === 'demo' ? 'iris' : pill.status === 'connected' ? 'mint' : 'amber';
  return (
    <Tag tone={tone}>
      <Radio size={12} aria-hidden="true" />
      {pill.label}
    </Tag>
  );
}

export function WorkflowProgress({ counts, selected, onSelect, pill }: WorkflowProgressProps) {
  return (
    <Panel
      className="wf-progress"
      title="Workflow Progress"
      subtitle="Task pipeline across all agents"
      badge={<ConnectionBadge pill={pill} />}
    >
      <div className="wf-stages" role="group" aria-label="Task pipeline stages">
        {PIPELINE_STAGES.map((stage) => (
          <button
            key={stage.key}
            type="button"
            className="wf-stage"
            data-stage={stage.key}
            aria-pressed={selected === stage.key}
            aria-label={`${stage.label}: ${counts[stage.key]} task${counts[stage.key] === 1 ? '' : 's'}`}
            onClick={() => onSelect(selected === stage.key ? null : stage.key)}
          >
            <span className="wf-stage-head">
              <span className="wf-stage-count">{counts[stage.key]}</span>
              <span className="wf-stage-label">{stage.label}</span>
            </span>
          </button>
        ))}
      </div>
      <p className="xs muted wf-stage-help">
        {selected === null
          ? 'Only explicit or credibly derived task statuses are counted. Tap a stage to filter the task list.'
          : `Showing ${STAGE_LABEL[selected]} tasks. Tap the stage again to clear the filter.`}
      </p>
    </Panel>
  );
}

export interface WorkflowTaskListProps {
  tasks: readonly Task[];
  agents: readonly AgentInstance[];
  worktrees: readonly Worktree[];
  privacyMode: boolean;
  maskIndex: ReadonlyMap<string, number>;
  selectedAgentId: string | null;
  stage: StageKey | null;
  onSelectAgent: (agentId: string) => void;
  onClearStage: () => void;
}

export function WorkflowTaskList({
  tasks, agents, worktrees, privacyMode, maskIndex, selectedAgentId, stage, onSelectAgent, onClearStage,
}: WorkflowTaskListProps) {
  const visible = useMemo(() => tasksInStage(tasks, stage), [tasks, stage]);
  const agentIndex = new Map(agents.map((agent, index) => [agent.id, { agent, index }]));
  const worktreeIndex = new Map(worktrees.map((worktree, index) => [worktree.id, index]));

  return (
    <Panel
      className="wf-tasks"
      title="Tasks"
      subtitle={stage === null ? 'All reported tasks' : `${STAGE_LABEL[stage]} tasks`}
      actions={stage === null ? null : (
        <button type="button" className="btn btn-quiet xs" onClick={onClearStage}>Show all</button>
      )}
    >
      {visible.length === 0 ? (
        <p className="muted small">
          {stage === null ? 'No tasks reported in this session yet.' : `No ${STAGE_LABEL[stage].toLowerCase()} tasks right now.`}
        </p>
      ) : (
        <div className="wf-task-list">
          {visible.map((task) => {
            const owner = task.ownerAgentId ? agentIndex.get(task.ownerAgentId) : undefined;
            const name = owner ? maskedAgentName(owner.agent, maskIndex, privacyMode) : 'Unassigned';
            const worktree = task.worktreeId ? worktrees.find((candidate) => candidate.id === task.worktreeId) : undefined;
            const worktreeLabel = worktree
              ? maskWorktreeLabel(worktree.branch.value, worktreeIndex.get(worktree.id) ?? 0, privacyMode)
              : null;
            const age = formatRelativeAge(task.startedAt ?? task.assignedAt ?? null);
            const selectable = Boolean(task.ownerAgentId);
            const taskTitle = maskTaskTitle(task.title, privacyMode);
            return (
              <button
                key={task.id}
                type="button"
                className="wf-task"
                aria-pressed={Boolean(task.ownerAgentId && task.ownerAgentId === selectedAgentId)}
                onClick={() => {
                  if (task.ownerAgentId) onSelectAgent(task.ownerAgentId);
                }}
                disabled={!selectable}
                title={selectable ? `Select ${name}` : 'No owner agent reported'}
              >
                <span className="wf-task-title truncate" title={taskTitle}>{taskTitle}</span>
                <span className="wf-task-agent truncate" title={name}>{name}</span>
                <span className="wf-task-worktree">
                  {worktreeLabel ? <Tag title={worktreeLabel}>{worktreeLabel}</Tag> : <span className="faint">—</span>}
                </span>
                <span className="wf-task-status"><Tag tone={TASK_STATUS_TONE[task.status]}>{TASK_STATUS_LABEL[task.status]}</Tag></span>
                <span className="wf-task-age tabular">{age ?? '—'}</span>
              </button>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

export interface AgentContextSummaryProps {
  context: ContextUsage | null;
}

/** Percentage and bar only when both used and capacity are measured. */
export function AgentContextSummary({ context }: AgentContextSummaryProps) {
  if (!context) {
    return (
      <div className="wf-context" data-empty="true">
        <div className="row">
          <span className="metric-label">Context usage</span>
          <MeasuredValue value={null} unavailableReason="Context capacity is not reported for this agent" />
        </div>
        <span className="xs muted">Not available</span>
      </div>
    );
  }
  return (
    <div className="wf-context">
      <ContextMeter
        used={context.used}
        max={context.max}
        label="Context usage"
        segments={18}
        quality={context.quality}
      />
    </div>
  );
}

export interface GitPanelProps {
  data: GitView | null;
}

export function GitPanel({ data }: GitPanelProps) {
  return (
    <Panel
      className="wf-git"
      title="Git / Worktree"
      subtitle="Changes for this agent"
      badge={<GitBranch size={14} aria-hidden="true" />}
    >
      {!data ? (
        <EmptyState
          title="No git data"
          description="No worktree is attributed to this agent in the current WorkSession."
        />
      ) : (
        <div className="wf-git-body">
          <div className="row">
            {data.branch ? <Tag tone="iris"><GitBranch size={12} aria-hidden="true" />{data.branch}</Tag> : <span className="faint">Branch not reported</span>}
            {data.dirty.value === null ? (
              <span className="faint" data-unknown="true" title="Uncommitted state not reported">—</span>
            ) : (
              <>
                <Tag tone={data.dirty.value ? 'amber' : 'mint'}>{data.dirty.value ? 'Uncommitted changes' : 'Clean'}</Tag>
                <QualityBadge
                  quality={data.dirty.quality}
                  {...(data.dirty.asOf === undefined ? {} : { asOf: data.dirty.asOf })}
                />
              </>
            )}
          </div>
          {data.path ? <span className="wf-git-path mono xs" title={data.path}>{data.path}</span> : null}
          <div className="wf-git-stats">
            <div className="wf-git-stat">
              <span className="metric-label">Files changed</span>
              <MeasuredValue value={data.files.value} format={formatNumber} unavailableReason="Changed-file count is not reported" />
              <QualityBadge
                quality={data.files.quality}
                {...(data.files.asOf === undefined ? {} : { asOf: data.files.asOf })}
              />
            </div>
            <div className="wf-git-stat">
              <span className="metric-label">Additions</span>
              <span className="wf-git-add">
                <MeasuredValue value={data.insertions.value} format={(value) => `+${formatNumber(value)}`} unavailableReason="Insertions are not reported" />
              </span>
              <QualityBadge
                quality={data.insertions.quality}
                {...(data.insertions.asOf === undefined ? {} : { asOf: data.insertions.asOf })}
              />
            </div>
            <div className="wf-git-stat">
              <span className="metric-label">Deletions</span>
              <span className="wf-git-del">
                <MeasuredValue value={data.deletions.value} format={(value) => `−${formatNumber(value)}`} unavailableReason="Deletions are not reported" />
              </span>
              <QualityBadge
                quality={data.deletions.quality}
                {...(data.deletions.asOf === undefined ? {} : { asOf: data.deletions.asOf })}
              />
            </div>
          </div>
          <p className="xs muted">
            Per-file details are not reported by this adapter; no paths are inferred.
          </p>
        </div>
      )}
    </Panel>
  );
}

export interface RelationshipListProps {
  nodes: readonly RelationshipNode[];
  privacyMode: boolean;
  maskIndex: ReadonlyMap<string, number>;
  selectedAgentId: string | null;
  reviewerAgentIds: ReadonlySet<string>;
  onSelectAgent: (agentId: string) => void;
}

function RelationshipNodeRow({
  node, privacyMode, maskIndex, selectedAgentId, reviewerAgentIds, onSelectAgent, depth,
}: {
  node: RelationshipNode;
  privacyMode: boolean;
  maskIndex: ReadonlyMap<string, number>;
  selectedAgentId: string | null;
  reviewerAgentIds: ReadonlySet<string>;
  onSelectAgent: (agentId: string) => void;
  depth: number;
}) {
  const name = maskedAgentName(node.agent, maskIndex, privacyMode);
  const isReviewer = reviewerAgentIds.has(node.agent.id);
  return (
    <li className="wf-tree-item">
      <button
        type="button"
        className="wf-tree-row"
        data-depth={depth}
        aria-pressed={node.agent.id === selectedAgentId}
        onClick={() => onSelectAgent(node.agent.id)}
      >
        <Bot size={14} aria-hidden="true" />
        <span className="truncate" title={name}>{name}</span>
        {node.children.length > 0 ? <Tag tone="iris">{node.children.length} report{node.children.length === 1 ? '' : 's'}</Tag> : null}
        {isReviewer ? <Tag tone="amber">reviewer</Tag> : null}
        <StatusChip status={node.agent.status} compact />
      </button>
      {node.children.length > 0 ? (
        <ul
          className="wf-tree-children"
          data-columns={node.children.every((child) => child.children.length === 0) ? 'true' : undefined}
        >
          {node.children.map((child) => (
            <RelationshipNodeRow
              key={child.agent.id}
              node={child}
              privacyMode={privacyMode}
              maskIndex={maskIndex}
              selectedAgentId={selectedAgentId}
              reviewerAgentIds={reviewerAgentIds}
              onSelectAgent={onSelectAgent}
              depth={depth + 1}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function RelationshipList({
  nodes, privacyMode, maskIndex, selectedAgentId, reviewerAgentIds, onSelectAgent,
}: RelationshipListProps) {
  if (nodes.length === 0) return <p className="muted small">No agent relationships reported.</p>;
  return (
    <ul className="wf-tree">
      {nodes.map((node) => (
        <RelationshipNodeRow
          key={node.agent.id}
          node={node}
          privacyMode={privacyMode}
          maskIndex={maskIndex}
          selectedAgentId={selectedAgentId}
          reviewerAgentIds={reviewerAgentIds}
          onSelectAgent={onSelectAgent}
          depth={0}
        />
      ))}
    </ul>
  );
}

export function BottleneckBanner({ hint }: { hint: string | null }) {
  if (!hint) return null;
  return (
    <p className="banner" data-tone="warning" role="status">
      <Circle size={10} aria-hidden="true" />
      {hint}
    </p>
  );
}

export interface AgentEventsPanelProps {
  events: readonly NormalizedEvent[];
  agentId: string;
  agents: readonly AgentInstance[];
  worktrees?: readonly Worktree[];
  privacyMode: boolean;
  maskIndex: ReadonlyMap<string, number>;
  pill: ConnectionPill;
}

export function AgentEventsPanel({
  events, agentId, agents, worktrees = [], privacyMode, maskIndex, pill,
}: AgentEventsPanelProps) {
  const [category, setCategory] = useState<TimelineCategory | 'all'>('all');
  const worktreeIndex = useMemo(
    () => new Map(worktrees.map((worktree, index) => [worktree.id, index])),
    [worktrees],
  );
  const rows = useMemo(
    () => eventRows(events, agentId, agents, privacyMode, category, worktreeIndex),
    [events, agentId, agents, privacyMode, category, worktreeIndex],
  );
  const agent = agents.find((candidate) => candidate.id === agentId);
  const name = agent ? maskedAgentName(agent, maskIndex, privacyMode) : 'this agent';

  return (
    <Panel
      className="wf-events"
      title="Agent Events"
      subtitle={`Chronological events for ${name}`}
      badge={<ConnectionBadge pill={pill} />}
      actions={(
        <>
          <label className="sr-only" htmlFor="wf-event-filter">Filter agent events</label>
          <select
            id="wf-event-filter"
            className="shell-control xs wf-event-filter"
            value={category}
            onChange={(event) => setCategory(event.target.value as TimelineCategory | 'all')}
          >
            <option value="all">All Events</option>
            {EVENT_CATEGORIES.map((value) => (
              <option key={value} value={value}>{CATEGORY_LABEL[value]}</option>
            ))}
          </select>
        </>
      )}
    >
      {rows.length === 0 ? (
        <p className="muted small">No matching events for {name} in this session yet.</p>
      ) : (
        <div className="wf-event-list">
          {rows.map((row: EventRow) => (
            <details className="wf-event" key={row.id}>
              <summary className="wf-event-summary">
                <span className="wf-event-time tabular">{row.time}</span>
                <Tag tone={EVENT_TAG_TONE[row.tag]}>{row.tag}</Tag>
                <span className="wf-event-text">{row.text}</span>
                <ChevronRight className="wf-event-chevron" size={15} aria-hidden="true" />
              </summary>
              <p className="wf-event-detail">
                <MessageSquare size={12} aria-hidden="true" />
                {row.detail ?? 'No additional metadata for this event.'}
              </p>
            </details>
          ))}
        </div>
      )}
    </Panel>
  );
}
