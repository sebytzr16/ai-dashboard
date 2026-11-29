import { Users } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useDashboard } from '../../store';
import { maskAgentName, maskWorktreeLabel } from '../../store/privacy';
import {
  contextFromRollup, findRollup, groupAggregate, isBusyStatus, selectAgent, selectAgentSeries, selectGroup,
} from '../../store/selectors';
import {
  ContextMeter, EmptyState, MeasuredValue, Panel, QualityBadge, StatusChip, Tag, formatCompact,
} from '../../components/ui';
import { Sparkline, lastValue } from '../../components/charts';
import { groupVisibleRows } from './helpers';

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

export interface GroupPanelProps {
  groupId: string;
  /** Available cell height; the panel otherwise measures its own height. */
  availableHeight?: number;
  /** Alias for availableHeight, matching the panel/cell `height` prop convention. */
  height?: number;
}

export const GroupPanel = memo(function GroupPanel({ groupId, availableHeight, height }: GroupPanelProps) {
  const group = useDashboard((state) => selectGroup(state, groupId));
  const snapshot = useDashboard((state) => state.snapshot);
  const series = useDashboard((state) => state.series);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);

  useEffect(() => {
    const element = bodyRef.current;
    const panel = element?.closest<HTMLElement>('.panel');
    if (!panel) return;
    const apply = (height: number): void => {
      if (!Number.isFinite(height) || height <= 0) return;
      const next = Math.round(height);
      setMeasuredHeight((previous) => (previous === next ? previous : next));
    };
    const measureFallback = (): void => {
      apply(panel.clientHeight || panel.getBoundingClientRect().height);
    };
    measureFallback();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect.height ?? 0;
      if (height > 0) apply(height);
      else measureFallback();
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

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
      <Panel className="group-panel">
        <EmptyState title="Group unavailable" description="This group is not part of the active WorkSession." />
      </Panel>
    );
  }

  const members = group.agentIds;
  const visibleCount = groupVisibleRows(availableHeight ?? height ?? measuredHeight, members.length);
  const visible = members.slice(0, visibleCount);
  const hiddenCount = members.length - visibleCount;

  return (
    <Panel
      className="group-panel"
      title={group.name}
      subtitle="Worker group"
      badge={(
        <Tag tone="iris">
          <Users size={12} aria-hidden="true" />
          {`${activeCount} active subagent${activeCount === 1 ? '' : 's'}`}
        </Tag>
      )}
    >
      <div className="group-body" ref={bodyRef}>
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
          {hiddenCount > 0 ? (
            <span className="group-more xs" role="note">
              {`+${hiddenCount} more`}
            </span>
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
