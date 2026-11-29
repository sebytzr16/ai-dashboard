import { ChevronDown, ChevronUp, Users } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useDashboard } from '../../store';
import { maskAgentName, maskWorktreeLabel } from '../../store/privacy';
import {
  contextFromRollup, findRollup, groupAggregate, isBusyStatus, selectAgent, selectAgentSeries, selectGroup,
} from '../../store/selectors';
import {
  ContextMeter, EmptyState, MeasuredValue, Panel, QualityBadge, StatusChip, Tag, formatCompact,
} from '../../components/ui';
import { Sparkline, lastValue } from '../../components/charts';

const VISIBLE_ROWS = 4;

interface GroupRowProps {
  agentId: string;
  index: number;
}

const GroupRow = memo(function GroupRow({ agentId, index }: GroupRowProps) {
  const agent = useDashboard((state) => selectAgent(state, agentId));
  const rollup = useDashboard((state) => findRollup(state.snapshot, 'agent', agentId));
  const series = useDashboard((state) => selectAgentSeries(state, agentId));
  const privacyMode = useDashboard((state) => state.privacyMode);
  const worktreeId = agent?.worktreeId;
  const worktreeLabel = useDashboard((state) => {
    if (!worktreeId) return null;
    const worktree = state.snapshot?.worktrees.find((candidate) => candidate.id === worktreeId);
    return worktree?.branch.value ?? null;
  });

  if (!agent) return null;
  const name = maskAgentName(agent.name, index, privacyMode);
  const context = contextFromRollup(rollup);
  const rate = lastValue(series.map((point) => point.v)) ?? rollup?.tokensPerSecond.value ?? null;
  const label = maskWorktreeLabel(worktreeLabel, index, privacyMode);

  return (
    <div className="group-row" role="row">
      <span className="group-cell group-cell-name" role="cell" title={name}>
        <span className="status-dot" data-status={agent.status} aria-hidden="true" />
        <span className="truncate">{name}</span>
      </span>
      <span className="group-cell group-col-worktree" role="cell">
        {label ? <Tag>{label}</Tag> : <span className="faint">—</span>}
      </span>
      <span className="group-cell" role="cell"><StatusChip status={agent.status} compact /></span>
      <span className="group-cell group-cell-tokens" role="cell">{formatCompact(rate) ?? '—'}</span>
      <span className="group-cell group-cell-context group-col-context" role="cell">
        {context ? `${Math.round(context.percent)}%` : '—'}
      </span>
      <span className="group-cell group-col-trend" role="cell" aria-hidden="true">
        <Sparkline values={series.map((point) => point.v)} label={`${name} trend`} width={64} height={20} tone="iris" />
      </span>
    </div>
  );
});

export const GroupPanel = memo(function GroupPanel({ groupId }: { groupId: string }) {
  const group = useDashboard((state) => selectGroup(state, groupId));
  const snapshot = useDashboard((state) => state.snapshot);
  const series = useDashboard((state) => state.series);
  const [expanded, setExpanded] = useState(false);

  // Streamed events replace the snapshot wrapper but leave rollups/groups/agents
  // untouched, so memoize on those identities instead of the wrapper.
  const aggregate = useMemo(
    () => groupAggregate({ snapshot, series }, groupId),
    [snapshot?.rollups, snapshot?.groups, snapshot?.agents, series, groupId],
  );

  const activeCount = useDashboard((state) => {
    if (!state.snapshot) return 0;
    const ids = new Set(state.snapshot.groups.find((candidate) => candidate.id === groupId)?.agentIds ?? []);
    return state.snapshot.agents.filter((agent) => ids.has(agent.id) && isBusyStatus(agent.status)).length;
  });

  if (!group) {
    return (
      <Panel>
        <EmptyState title="Group unavailable" description="This group is not part of the active WorkSession." />
      </Panel>
    );
  }

  const members = group.agentIds;
  const visible = expanded ? members : members.slice(0, VISIBLE_ROWS);
  const hiddenCount = members.length - visible.length;

  return (
    <Panel
      title={group.name}
      subtitle="Worker group"
      badge={(
        <Tag tone="iris">
          <Users size={12} aria-hidden="true" />
          {`${activeCount} active subagent${activeCount === 1 ? '' : 's'}`}
        </Tag>
      )}
    >
      <div className="group-body">
        <div className="group-table" role="table" aria-label={`${group.name} subagents`}>
          <div className="group-table-head" role="row">
            <span role="columnheader">Subagent</span>
            <span role="columnheader" className="group-col-worktree">Worktree</span>
            <span role="columnheader">Status</span>
            <span role="columnheader" className="group-cell-tokens">Tokens/s</span>
            <span role="columnheader" className="group-col-context group-cell-context">Context</span>
            <span role="columnheader" className="group-col-trend">Trend</span>
          </div>
          {visible.map((agentId, index) => (
            <GroupRow key={agentId} agentId={agentId} index={index} />
          ))}
          {members.length === 0 ? (
            <p className="muted xs">No subagents reported for this group.</p>
          ) : null}
          {members.length > VISIBLE_ROWS ? (
            <button
              type="button"
              className="btn btn-quiet xs group-more"
              onClick={(event) => {
                event.stopPropagation();
                setExpanded((value) => !value);
              }}
              aria-expanded={expanded}
            >
              {expanded
                ? <><ChevronUp size={13} aria-hidden="true" /> Show fewer</>
                : <><ChevronDown size={13} aria-hidden="true" /> +{hiddenCount} more</>}
            </button>
          ) : null}
        </div>

        <div className="group-summary">
          <div className="group-summary-metric">
            <span className="group-summary-label">Group tokens</span>
            <div className="group-summary-value">
              <MeasuredValue value={aggregate.totalTokens.value} format={formatCompact} unavailableReason="No member token totals reported" />
              <QualityBadge quality={aggregate.totalTokens.quality} />
            </div>
          </div>
          <div className="group-summary-metric">
            <span className="group-summary-label">Group tokens/s</span>
            <div className="group-summary-value">
              <MeasuredValue value={aggregate.tokensPerSecond.value} format={formatCompact} unavailableReason="No member throughput reported" />
              <QualityBadge quality={aggregate.tokensPerSecond.quality} />
            </div>
          </div>
          <div className="group-summary-metric">
            <span className="group-summary-label">Group context avg</span>
            <div className="group-summary-value">
              <ContextMeter
                used={aggregate.context?.used}
                max={aggregate.context?.max}
                label=""
                segments={14}
                {...(aggregate.context ? { quality: aggregate.context.quality } : {})}
              />
            </div>
          </div>
        </div>
      </div>
    </Panel>
  );
});
