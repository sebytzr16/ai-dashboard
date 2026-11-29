import { Bot, MessageSquare, Radio, Sparkles, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Measured } from '@aidash/contracts';
import { useDashboard } from '../../store';
import { METRIC_NAMES, seriesKey } from '../../store/metrics';
import {
  contextFromRollup, findRollup, isBusyStatus, selectWorkSessionSeries,
} from '../../store/selectors';
import { navigate } from '../../app/router';
import { requestReconnect } from '../../net/stream';
import {
  EmptyState, MeasuredValue, Panel, QualityBadge, SkeletonPanel, StatusChip, Tag,
  formatCompact, formatPercent,
} from '../../components/ui';
import {
  AgentContextSummary, AgentEventsPanel, BottleneckBanner, GitPanel, RelationshipList,
  WorkflowKpiRow, WorkflowProgress, WorkflowTaskList,
} from './parts';
import { AgentTrend } from './AgentTrend';
import {
  agentMaskIndex, bottleneck, countStages, currentTaskFor, gitView, lastTenMinutes, maskedAgentName,
  pickBusiestAgent, relationshipTree, reviewerIds, seriesDelta, totalChange, workflowTotals,
} from './helpers';
import type { StageKey } from './helpers';
import './workflow.css';

function deltaDirection(value: number | null): 'up' | 'down' | 'flat' {
  if (value === null || value === 0) return 'flat';
  return value > 0 ? 'up' : 'down';
}

const UNKNOWN_MEASURED: Measured<number> = { value: null, quality: 'unavailable' };

export function Workflow() {
  const snapshot = useDashboard((state) => state.snapshot);
  const events = useDashboard((state) => state.events);
  const seriesIndex = useDashboard((state) => state.series);
  const privacyMode = useDashboard((state) => state.privacyMode);
  const connection = useDashboard((state) => state.connection);
  const globalProjectId = useDashboard((state) => state.projectId);
  const sessionRateSeries = useDashboard((state) => selectWorkSessionSeries(state, METRIC_NAMES.tokensPerSecond));

  const [pickedAgentId, setPickedAgentId] = useState<string | null>(null);
  const [stage, setStage] = useState<StageKey | null>(null);

  const agents = useMemo(() => {
    const list = snapshot?.agents ?? [];
    return globalProjectId ? list.filter((agent) => agent.projectId === globalProjectId) : [...list];
  }, [snapshot, globalProjectId]);

  const tasks = useMemo(() => {
    const list = snapshot?.tasks ?? [];
    return globalProjectId ? list.filter((task) => task.projectId === globalProjectId) : [...list];
  }, [snapshot, globalProjectId]);

  const counts = useMemo(() => countStages(tasks), [tasks]);
  const maskIndex = useMemo(() => agentMaskIndex(snapshot?.agents ?? []), [snapshot]);
  const totals = useMemo(
    () => (snapshot ? workflowTotals(snapshot, agents, globalProjectId) : null),
    [snapshot, agents, globalProjectId],
  );
  const busiestAgentId = useMemo(
    () => pickBusiestAgent(agents, snapshot?.rollups ?? []),
    [agents, snapshot],
  );
  const selectedAgentId = pickedAgentId !== null && agents.some((agent) => agent.id === pickedAgentId)
    ? pickedAgentId
    : busiestAgentId;
  const selectedAgent = selectedAgentId === null
    ? null
    : agents.find((agent) => agent.id === selectedAgentId) ?? null;

  const selectedRollup = useMemo(
    () => findRollup(snapshot, 'agent', selectedAgentId ?? ''),
    [snapshot, selectedAgentId],
  );
  const rateSeries = useMemo(
    () => (selectedAgentId === null
      ? []
      : seriesIndex[seriesKey('agent', selectedAgentId, METRIC_NAMES.tokensPerSecond)] ?? []),
    [seriesIndex, selectedAgentId],
  );
  const totalSeries = useMemo(
    () => (selectedAgentId === null
      ? []
      : seriesIndex[seriesKey('agent', selectedAgentId, METRIC_NAMES.totalTokens)] ?? []),
    [seriesIndex, selectedAgentId],
  );
  const recentRate = useMemo(() => lastTenMinutes(rateSeries), [rateSeries]);
  const rateDelta = useMemo(() => seriesDelta(recentRate), [recentRate]);
  const tokenChange = useMemo(() => totalChange(lastTenMinutes(totalSeries)), [totalSeries]);
  const context = contextFromRollup(selectedRollup);

  const currentTask = selectedAgent ? currentTaskFor(selectedAgent, tasks) : undefined;

  const worktree = selectedAgent?.worktreeId
    ? snapshot?.worktrees.find((candidate) => candidate.id === selectedAgent.worktreeId)
    : currentTask?.worktreeId
      ? snapshot?.worktrees.find((candidate) => candidate.id === currentTask.worktreeId)
      : undefined;
  const worktreeIndex = worktree && snapshot
    ? snapshot.worktrees.findIndex((candidate) => candidate.id === worktree.id)
    : -1;
  const git = gitView(worktree ?? null, privacyMode, Math.max(worktreeIndex, 0));

  const nodes = useMemo(() => relationshipTree(agents), [agents]);
  const reviewers = useMemo(() => reviewerIds(tasks), [tasks]);
  const hint = useMemo(() => bottleneck(tasks, events), [tasks, events]);

  if (!snapshot) {
    if (connection === 'disconnected' || connection === 'reconnecting') {
      return (
        <div className="page">
          <EmptyState
            title="Waiting for the host"
            description="The dashboard has no snapshot yet. Keep the host service running on this computer and reconnect."
            action={<button type="button" className="btn btn-primary" onClick={requestReconnect}>Retry now</button>}
          />
        </div>
      );
    }
    return (
      <div className="page" aria-busy="true">
        <SkeletonPanel label="Loading workflow" />
      </div>
    );
  }

  const activeAlerts = snapshot.alerts.filter((alert) =>
    alert.state === 'active' && !alert.suppressed &&
    (globalProjectId === null || alert.projectId === globalProjectId));
  const warningAlerts = activeAlerts.filter((alert) => alert.severity !== 'info').length;
  const activeAgents = agents.filter((agent) => isBusyStatus(agent.status)).length;
  const reviewTasks = tasks.filter((task) => task.status === 'reviewing').length;
  const selectedName = selectedAgent
    ? maskedAgentName(selectedAgent, maskIndex, privacyMode)
    : null;
  const currentSessionRate = seriesDelta(sessionRateSeries).current;
  const scopedTotals = totals ?? { totalTokens: UNKNOWN_MEASURED, tokensPerSecond: UNKNOWN_MEASURED };
  const tokensPerSecond: Measured<number> = scopedTotals.tokensPerSecond.value !== null
    ? scopedTotals.tokensPerSecond
    : globalProjectId === null && currentSessionRate !== null
      ? { value: currentSessionRate, quality: 'derived' }
      : scopedTotals.tokensPerSecond;

  function openChat(agentId: string): void {
    navigate(`/agents/${encodeURIComponent(agentId)}?tab=chat`);
  }

  return (
    <div className="page workflow-page">
      <header className="page-header">
        <div className="grow">
          <h1 className="page-title">Workflow</h1>
          <p className="page-subtitle">Task pipeline, agent relationships and worktree changes for the current WorkSession.</p>
        </div>
        <Tag tone={connection === 'connected' ? 'mint' : 'amber'}>
          <Radio size={12} aria-hidden="true" />
          {connection === 'connected' ? 'Live' : connection === 'reconnecting' ? 'Reconnecting' : 'Offline'}
        </Tag>
      </header>

      {snapshot.agents.length === 0 ? (
        <EmptyState
          title="No agents detected yet"
          description="Connect a coding tool or start the demo source, then keep a WorkSession open while you work. Tasks and worktrees appear once activity arrives."
          icon={<Sparkles size={20} />}
        />
      ) : (
        <>
          <WorkflowKpiRow
            activeAgents={activeAgents}
            configuredAgents={agents.length}
            totalTokens={scopedTotals.totalTokens}
            tokensPerSecond={tokensPerSecond}
            activeAlerts={activeAlerts.length}
            warningAlerts={warningAlerts}
            reviewTasks={reviewTasks}
          />

          <WorkflowProgress
            counts={counts}
            selected={stage}
            onSelect={setStage}
            live={connection === 'connected'}
          />

          <BottleneckBanner hint={hint} />

          <WorkflowTaskList
            tasks={tasks}
            agents={agents}
            worktrees={snapshot.worktrees}
            privacyMode={privacyMode}
            maskIndex={maskIndex}
            selectedAgentId={selectedAgentId}
            stage={stage}
            onSelectAgent={setPickedAgentId}
            onClearStage={() => setStage(null)}
          />

          <div className="wf-primary">
            <Panel
              className="wf-agent-card"
              title={(
                <span className="wf-agent-title">
                  <span className="wf-avatar" aria-hidden="true"><Bot size={18} /></span>
                  <span className="truncate">{selectedName ?? 'No agent selected'}</span>
                </span>
              )}
              subtitle={selectedAgent
                ? selectedAgent.role ?? selectedAgent.model ?? selectedAgent.provider ?? 'Agent'
                : 'Tap an agent to inspect it'}
              badge={selectedAgent ? (
                <StatusChip
                  status={selectedAgent.status}
                  {...(selectedAgent.activity ? { label: selectedAgent.activity } : {})}
                />
              ) : null}
              actions={selectedAgent ? (
                <button type="button" className="btn btn-quiet xs" onClick={() => openChat(selectedAgent.id)}>
                  <MessageSquare size={14} aria-hidden="true" /> Open chat
                </button>
              ) : null}
            >
              {!selectedAgent ? (
                <EmptyState
                  title="No agent selected"
                  description="Pick an agent from the task list or the relationship list to see its throughput, context and worktree."
                  icon={<Users size={20} />}
                />
              ) : (
                <div className="wf-agent-body">
                  <div className="wf-agent-meta">
                    <div className="wf-agent-meta-item">
                      <span className="metric-label">Worktree</span>
                      <span className="truncate">
                        {git?.branch ? <Tag tone="iris">{git.branch}</Tag> : <span className="faint">—</span>}
                      </span>
                    </div>
                    <div className="wf-agent-meta-item">
                      <span className="metric-label">Current task</span>
                      <span className="truncate" {...(currentTask?.title === undefined ? {} : { title: currentTask.title })}>
                        {currentTask?.title ?? 'No task reported'}
                      </span>
                    </div>
                  </div>

                  <div className="wf-agent-stats">
                    <div className="metric-block">
                      <span className="metric-label">Tokens/s</span>
                      <span className="metric-value">
                        <MeasuredValue
                          value={rateDelta.current ?? selectedRollup?.tokensPerSecond.value ?? null}
                          format={formatCompact}
                          unit="t/s"
                          unavailableReason="No throughput samples in this window"
                        />
                        {rateDelta.percent !== null ? (
                          <span className="metric-delta" data-direction={deltaDirection(rateDelta.percent)}>
                            {rateDelta.percent >= 0 ? '+' : ''}{formatPercent(rateDelta.percent)}
                          </span>
                        ) : null}
                      </span>
                    </div>
                    <div className="metric-block">
                      <span className="metric-label">Tokens total</span>
                      <span className="metric-value">
                        <MeasuredValue
                          value={tokenChange.current ?? selectedRollup?.totalTokens.value ?? null}
                          format={formatCompact}
                          unavailableReason="Token totals are not reported for this agent"
                        />
                        {tokenChange.delta !== null ? (
                          <span className="metric-delta" data-direction={deltaDirection(tokenChange.delta)}>
                            {tokenChange.delta >= 0 ? '+' : ''}{formatCompact(tokenChange.delta)}
                            {tokenChange.percent !== null ? ` (${formatPercent(tokenChange.percent)})` : ''}
                          </span>
                        ) : null}
                        <QualityBadge
                          quality={selectedRollup?.totalTokens.quality ?? 'unavailable'}
                          {...(selectedRollup?.totalTokens.asOf === undefined ? {} : { asOf: selectedRollup.totalTokens.asOf })}
                        />
                      </span>
                    </div>
                  </div>

                  <AgentContextSummary context={context} />

                  <div className="wf-agent-chart">
                    <div className="agent-chart-head">
                      <span>Tokens/s · last 10 min</span>
                      <span>
                        Avg: <MeasuredValue value={rateDelta.average} format={formatCompact} unit="t/s" unavailableReason="No throughput samples in this window" />
                      </span>
                    </div>
                    <AgentTrend
                      points={recentRate}
                      label={`${selectedName ?? 'Agent'} tokens per second, last 10 minutes`}
                    />
                  </div>
                </div>
              )}
            </Panel>

            <GitPanel data={git} />
          </div>

          <Panel title="Agent relationships" subtitle="Built from reported parent/child links; flat agents stay flat">
            <RelationshipList
              nodes={nodes}
              privacyMode={privacyMode}
              maskIndex={maskIndex}
              selectedAgentId={selectedAgentId}
              reviewerAgentIds={reviewers}
              onSelectAgent={setPickedAgentId}
            />
          </Panel>

          {selectedAgentId ? (
            <AgentEventsPanel
              events={events}
              agentId={selectedAgentId}
              agents={snapshot.agents}
              privacyMode={privacyMode}
              maskIndex={maskIndex}
              connected={connection === 'connected'}
            />
          ) : (
            <Panel title="Agent Events">
              <EmptyState title="No agent selected" description="Select an agent to see its chronological events." />
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
