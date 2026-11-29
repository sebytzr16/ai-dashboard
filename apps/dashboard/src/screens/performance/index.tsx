import { Radio, Sparkles } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import type { AgentInstance } from '@aidash/contracts';
import { useDashboard } from '../../store';
import { maskAgentName, maskProjectName } from '../../store/privacy';
import { selectWorkSessionCostSample } from '../../store/selectors';
import { requestReconnect } from '../../net/stream';
import { EmptyState, Panel, SkeletonPanel, Tag } from '../../components/ui';
import {
  ContextOccupancyPanel, FilterChips, LatencyPanel, PerformanceKpiRow, PeriodSelector, QuotaPanel,
  ResourcesPanel, TokenBreakdownPanel,
} from './parts';
import type { ChipOption, Period } from './parts';
import { SpeedSeriesPanel } from './SpeedSeriesPanel';
import {
  EMPTY_FILTERS, agentTokenShares, breakdownBy, contextRows, filterAgents, hasActiveFilters,
  historyRetentionOn, latestResources, performanceTotals, projectScopedAgents, quotaRows, rateMeasurement,
  selectResourceEvents, speedSeries, timingValues, uniqueSorted,
} from './helpers';
import type { PerformanceFilters } from './helpers';
import './performance.css';

function RateBadge({ rate }: { rate: ReturnType<typeof rateMeasurement> }) {
  const tone = rate === 'streaming' ? 'mint' : rate === 'average' ? 'cyan' : 'neutral';
  return (
    <Tag tone={tone}>
      {rate === 'streaming' ? 'Streaming measured' : rate === 'average' ? 'Per-completion average' : 'Absent'}
    </Tag>
  );
}

/**
 * Resource rows are isolated in their own subscriber so event batches that carry no
 * hardware sample do not rebuild the KPI row, bars or time series on this screen.
 */
function ResourcesSection({ agents }: { agents: readonly AgentInstance[] }) {
  const resourceEvents = useDashboard(selectResourceEvents);
  const agentIds = useMemo(() => new Set(agents.map((agent) => agent.id)), [agents]);
  const rows = useMemo(
    () => latestResources(resourceEvents, 4, agentIds),
    [resourceEvents, agentIds],
  );
  return <ResourcesPanel rows={rows} />;
}

export function Performance() {
  const snapshot = useDashboard((state) => state.snapshot);
  const seriesIndex = useDashboard((state) => state.series);
  const privacyMode = useDashboard((state) => state.privacyMode);
  const connection = useDashboard((state) => state.connection);
  const globalProjectId = useDashboard((state) => state.projectId);
  const costSample = useDashboard(selectWorkSessionCostSample);

  const [filters, setFilters] = useState<PerformanceFilters>(EMPTY_FILTERS);
  const [period, setPeriod] = useState<Period>('session');

  const agentIndex = useMemo(
    () => new Map((snapshot?.agents ?? []).map((agent, index) => [agent.id, index])),
    [snapshot],
  );
  const nameOf = useCallback(
    (agent: AgentInstance, index: number) => maskAgentName(agent.name, agentIndex.get(agent.id) ?? index, privacyMode),
    [agentIndex, privacyMode],
  );

  const agents = useMemo(
    () => (snapshot ? filterAgents(snapshot.agents, globalProjectId, filters) : []),
    [snapshot, globalProjectId, filters],
  );
  const baseAgents = useMemo(
    () => projectScopedAgents(snapshot?.agents ?? [], globalProjectId),
    [snapshot, globalProjectId],
  );
  const totals = useMemo(
    () => (snapshot ? performanceTotals(snapshot, agents, filters, globalProjectId) : null),
    [snapshot, agents, filters, globalProjectId],
  );
  const speed = useMemo(
    () => speedSeries(agents, seriesIndex, nameOf),
    [agents, seriesIndex, nameOf],
  );

  const providerOptions = useMemo<ChipOption[]>(
    () => uniqueSorted(baseAgents.map((agent) => agent.provider)).map((value) => ({ value, label: value })),
    [baseAgents],
  );
  const modelOptions = useMemo<ChipOption[]>(
    () => uniqueSorted(baseAgents.map((agent) => agent.model)).map((value) => ({ value, label: value })),
    [baseAgents],
  );
  const agentOptions = useMemo<ChipOption[]>(
    () => baseAgents
      .map((agent) => ({ value: agent.id, label: maskAgentName(agent.name, agentIndex.get(agent.id) ?? 0, privacyMode) }))
      .sort((left, right) => left.label.localeCompare(right.label)),
    [baseAgents, agentIndex, privacyMode],
  );
  const projectOptions = useMemo<ChipOption[]>(() => {
    const projects = snapshot?.projects ?? [];
    return uniqueSorted(baseAgents.map((agent) => agent.projectId)).map((projectId) => {
      const index = projects.findIndex((project) => project.id === projectId);
      const project = index >= 0 ? projects[index] : undefined;
      return {
        value: projectId,
        label: maskProjectName(project?.name ?? projectId, Math.max(index, 0), privacyMode),
      };
    });
  }, [baseAgents, snapshot, privacyMode]);

  const agentIds = useMemo(() => new Set(agents.map((agent) => agent.id)), [agents]);
  const modelRows = useMemo(
    () => (snapshot ? breakdownBy(agents, snapshot.rollups, 'model') : []),
    [snapshot, agents],
  );
  const providerRows = useMemo(
    () => (snapshot ? breakdownBy(agents, snapshot.rollups, 'provider') : []),
    [snapshot, agents],
  );
  const shares = useMemo(
    () => (snapshot ? agentTokenShares(agents, snapshot.rollups) : []),
    [snapshot, agents],
  );
  const contexts = useMemo(
    () => (snapshot ? contextRows(agents, snapshot.rollups) : []),
    [snapshot, agents],
  );
  const timing = useMemo(
    () => (snapshot ? timingValues(snapshot.rollups, agentIds) : { firstTokenMs: [], responseDurationMs: [] }),
    [snapshot, agentIds],
  );
  const quotas = useMemo(
    () => (snapshot ? quotaRows(agents, snapshot.rollups) : []),
    [snapshot, agents],
  );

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
        <SkeletonPanel label="Loading performance" />
      </div>
    );
  }

  const retention = historyRetentionOn(snapshot);
  const filtered = hasActiveFilters(filters);
  const scoped = filtered || globalProjectId !== null;
  const rate = totals ? rateMeasurement(totals.rate, speed.sampleCount > 0) : 'absent';

  function update(patch: Partial<PerformanceFilters>): void {
    setFilters((current) => ({ ...current, ...patch }));
  }

  return (
    <div className="page performance-page">
      <header className="page-header">
        <div className="grow">
          <h1 className="page-title">Performance</h1>
          <p className="page-subtitle">
            {filtered
              ? `${agents.length} of ${snapshot.agents.length} agents match these filters.`
              : 'Token usage, throughput and context for the current WorkSession.'}
          </p>
        </div>
        <Tag tone={connection === 'connected' ? 'mint' : 'amber'}>
          <Radio size={12} aria-hidden="true" />
          {connection === 'connected' ? 'Live' : connection === 'reconnecting' ? 'Reconnecting' : 'Offline'}
        </Tag>
      </header>

      <section className="perf-toolbar" aria-label="Performance filters and period">
        <PeriodSelector snapshot={snapshot} period={period} onChange={setPeriod} />
        <FilterChips
          label="Provider"
          options={providerOptions}
          value={filters.provider}
          onChange={(value) => update({ provider: value })}
        />
        <FilterChips
          label="Model"
          options={modelOptions}
          value={filters.model}
          onChange={(value) => update({ model: value })}
        />
        <FilterChips
          label="Agent"
          options={agentOptions}
          value={filters.agentId}
          onChange={(value) => update({ agentId: value })}
        />
        <FilterChips
          label="Project"
          options={projectOptions}
          value={filters.projectId}
          onChange={(value) => update({ projectId: value })}
        />
        {filtered ? (
          <button type="button" className="btn btn-quiet xs perf-clear" onClick={() => setFilters(EMPTY_FILTERS)}>
            Clear filters
          </button>
        ) : null}
      </section>

      {snapshot.agents.length === 0 ? (
        <EmptyState
          title="No agents detected yet"
          description="Connect a coding tool or start the demo source, then keep a WorkSession open while you work. Performance metrics appear once activity arrives."
          icon={<Sparkles size={20} />}
        />
      ) : period !== 'session' ? (
        <Panel title={period === 'today' ? 'Today (retained)' : 'History (retained)'}>
          <EmptyState
            title="Retained history is aggregate-only"
            description="Anonymous aggregate history is retained, but this view only shows detailed metrics for the current WorkSession. Switch back to this session to see per-agent usage."
            action={<button type="button" className="btn btn-primary" onClick={() => setPeriod('session')}>This session</button>}
          />
        </Panel>
      ) : (
        <>
          {totals ? (
            <PerformanceKpiRow
              totals={totals}
              rate={rate}
              costSample={scoped ? null : costSample}
            />
          ) : null}

          <div className="perf-panels">
            <Panel
              className="perf-wide"
              title="Live speed"
              subtitle="Tokens per second over the last 10 minutes"
              badge={<RateBadge rate={rate} />}
            >
              <SpeedSeriesPanel series={speed.series} foldedCount={speed.foldedCount} />
            </Panel>

            {totals ? (
              <TokenBreakdownPanel
                totals={totals}
                byModel={modelRows}
                byProvider={providerRows}
                shares={shares}
                nameOf={nameOf}
              />
            ) : null}

            <ContextOccupancyPanel rows={contexts} nameOf={nameOf} />
            <LatencyPanel
              firstTokenMs={timing.firstTokenMs}
              responseDurationMs={timing.responseDurationMs}
            />
            <QuotaPanel rows={quotas} nameOf={nameOf} />
            <ResourcesSection agents={agents} />
          </div>

          <p className="xs muted">
            {retention
              ? 'History retention is on. Retained values are anonymous aggregates only.'
              : 'History retention is off: only this WorkSession is available.'}
          </p>
        </>
      )}
    </div>
  );
}
