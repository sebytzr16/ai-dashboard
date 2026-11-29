import { Bot, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { AgentGroup, AgentInstance } from '@aidash/contracts';
import { useDashboard } from '../../store';
import { maskAgentName } from '../../store/privacy';
import { isBusyStatus } from '../../store/selectors';
import {
  MeasuredValue, Panel, QualityBadge, StatusChip, Tag, formatCompact,
} from '../../components/ui';
import { LineChart } from '../../components/charts/LineChart';
import { CurrentTaskCard } from './TaskTab';
import { ToolIntegrationCard, WorktreeCard } from './cards';
import { ResourcesCard } from './ResourcesTab';
import { ToolLog } from './LogsTab';
import { RecentEvents } from './EventsTab';
import {
  ACTIVITY_METRICS, contextFor, rateFor, seriesFor,
} from './helpers';

const EMPTY_AGENTS: readonly AgentInstance[] = [];

function AgentMiniRow({ agent, index }: { agent: AgentInstance; index: number }) {
  const series = useDashboard((state) => state.series);
  const snapshot = useDashboard((state) => state.snapshot);
  const privacyMode = useDashboard((state) => state.privacyMode);
  const name = maskAgentName(agent.name, index, privacyMode);
  const rate = rateFor(series, agent.id);
  const context = contextFor(snapshot, agent.id);

  return (
    <li className="dr-mini-row">
      <span className="dr-mini-icon" aria-hidden="true"><Bot size={14} /></span>
      <a className="dr-mini-name truncate" href={`/agents/${encodeURIComponent(agent.id)}`}>{name}</a>
      <StatusChip status={agent.status} compact />
      <span className="dr-mini-rate tabular">
        <MeasuredValue value={rate} format={formatCompact} unit="t/s" unavailableReason="Throughput not reported" />
      </span>
      <span className="dr-mini-context tabular">
        <MeasuredValue
          value={context?.percent ?? null}
          format={(value) => `${Math.round(value)}%`}
          unavailableReason="Context capacity not reported"
        />
        {context && context.quality !== 'exact' ? <QualityBadge quality={context.quality} /> : null}
      </span>
    </li>
  );
}

function ChildAgentList({ title, agents }: { title: string; agents: readonly AgentInstance[] }) {
  if (agents.length === 0) return null;
  const busy = agents.filter((agent) => isBusyStatus(agent.status)).length;
  return (
    <Panel
      title={title}
      subtitle={`${agents.length} agent${agents.length === 1 ? '' : 's'}`}
      badge={<Tag tone="iris"><Users size={12} aria-hidden="true" /> {busy} active</Tag>}
      className="dr-card"
    >
      <ul className="dr-mini-list">
        {agents.map((agent, index) => <AgentMiniRow key={agent.id} agent={agent} index={index} />)}
      </ul>
    </Panel>
  );
}

function ActivityChart({ agentId }: { agentId: string }) {
  const series = useDashboard((state) => state.series);
  const [metric, setMetric] = useState(ACTIVITY_METRICS[0]?.id ?? 'tokensPerSecond');
  const selected = ACTIVITY_METRICS.find((option) => option.id === metric) ?? ACTIVITY_METRICS[0];

  const points = useMemo(() => {
    const cutoff = Date.now() - 30 * 60_000;
    return seriesFor(series, agentId, metric).filter((point) => point.t >= cutoff);
  }, [series, agentId, metric]);

  return (
    <Panel
      title="Activity"
      subtitle="Last 30 minutes"
      className="dr-card"
      actions={(
        <>
          <label className="sr-only" htmlFor="dr-metric">Metric</label>
          <select
            id="dr-metric"
            className="dr-select"
            value={metric}
            onChange={(event) => setMetric(event.target.value)}
          >
            {ACTIVITY_METRICS.map((option) => (
              <option key={option.id} value={option.id}>{option.label}</option>
            ))}
          </select>
        </>
      )}
    >
      <LineChart
        points={points}
        label={`${selected?.label ?? 'Activity'} for this agent, last 30 minutes`}
        height={180}
        tone={metric === 'contextPercent' ? 'amber' : 'iris'}
        {...(selected ? { unit: selected.unit } : {})}
      />
      <p className="xs muted">
        {points.length > 0
          ? `${points.length} samples · ${selected?.label ?? 'metric'}`
          : 'No samples in the last 30 minutes for this metric.'}
      </p>
    </Panel>
  );
}

export function OverviewTab({ agent, group, members }: {
  agent: AgentInstance | null;
  group: AgentGroup | null;
  members: readonly AgentInstance[];
}) {
  const agents = useDashboard((state) => state.snapshot?.agents ?? EMPTY_AGENTS);

  if (group) {
    const busy = members.filter((member) => isBusyStatus(member.status)).length;
    return (
      <div className="dr-tab-grid">
        <Panel title="Group overview" className="dr-card">
          <div className="dr-group-summary">
            <span className="dr-stat-value">{`${members.length} agents`}</span>
            <span className="xs muted">{`${busy} active · ${members.length - busy} idle or otherwise`}</span>
            <div className="row">
              <Tag tone={busy > 0 ? 'mint' : 'neutral'}>{busy > 0 ? 'Working' : 'Idle'}</Tag>
              <Tag tone="neutral">{group.name}</Tag>
            </div>
          </div>
        </Panel>
        <ChildAgentList title="Subagents" agents={members} />
        <Panel title="Group metrics" className="dr-card">
          <p className="small muted">
            Group totals are shown when the host reports a group rollup. Per-agent values stay authoritative
            and parent usage is never double counted.
          </p>
        </Panel>
      </div>
    );
  }

  if (!agent) {
    return (
      <Panel title="Overview">
        <p className="muted small">This agent is not part of the active WorkSession.</p>
      </Panel>
    );
  }

  const children = agents.filter((candidate) => candidate.parentAgentId === agent.id);

  return (
    <div className="dr-tab-grid">
      <CurrentTaskCard agent={agent} />
      <ActivityChart agentId={agent.id} />
      <div className="dr-two-col">
        <ToolIntegrationCard agent={agent} />
        <WorktreeCard agent={agent} />
      </div>
      <ResourcesCard agentId={agent.id} />
      <ChildAgentList title="Child agents" agents={children} />
      <ToolLog agentId={agent.id} limit={5} title="Live Logs" />
      <RecentEvents agentId={agent.id} />
    </div>
  );
}
