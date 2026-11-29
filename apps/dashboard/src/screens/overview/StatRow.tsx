import { useMemo } from 'react';
import { Activity, AlertTriangle, Bell, Coins, Gauge, Hash, Users } from 'lucide-react';
import type { AgentInstance, Alert, MetricRollup, Task } from '@aidash/contracts';
import { useDashboard } from '../../store';
import { contextFromRollup, isBusyStatus, selectWorkSessionSeries, workSessionRollup } from '../../store/selectors';
import { METRIC_NAMES } from '../../store/metrics';
import {
  ContextMeter, MeasuredValue, QualityBadge, StatTile, formatCompact, formatCurrency, formatPercent,
} from '../../components/ui';
import { Sparkline, lastValue } from '../../components/charts';

const EMPTY_AGENTS: readonly AgentInstance[] = [];
const EMPTY_ALERTS: readonly Alert[] = [];
const EMPTY_ROLLUPS: readonly MetricRollup[] = [];
const EMPTY_TASKS: readonly Task[] = [];

function contextAverage(rollups: readonly MetricRollup[], agents: readonly AgentInstance[]): {
  used: number; max: number; percent: number;
} | null {
  let used = 0;
  let max = 0;
  let count = 0;
  for (const agent of agents) {
    const rollup = rollups.find((candidate) => candidate.scope.kind === 'agent' && candidate.scope.id === agent.id);
    const context = contextFromRollup(rollup ?? null);
    if (!context) continue;
    used += context.used;
    max += context.max;
    count += 1;
  }
  if (!count || max <= 0) return null;
  return { used, max, percent: Math.min(100, (used / max) * 100) };
}

export function StatRow() {
  const agents = useDashboard((state) => state.snapshot?.agents ?? EMPTY_AGENTS);
  const alerts = useDashboard((state) => state.snapshot?.alerts ?? EMPTY_ALERTS);
  const rollups = useDashboard((state) => state.snapshot?.rollups ?? EMPTY_ROLLUPS);
  const tasks = useDashboard((state) => state.snapshot?.tasks ?? EMPTY_TASKS);
  const rollup = useDashboard(workSessionRollup);
  const tokenSeries = useDashboard((state) => selectWorkSessionSeries(state, METRIC_NAMES.totalTokens));
  const rateSeries = useDashboard((state) => selectWorkSessionSeries(state, METRIC_NAMES.tokensPerSecond));

  const activeAgents = agents.filter((agent) => isBusyStatus(agent.status)).length;
  const activeAlerts = alerts.filter((alert) => alert.state === 'active' && !alert.suppressed);
  const warningAlerts = activeAlerts.filter((alert) => alert.severity !== 'info').length;
  const reviewTasks = tasks.filter((task) => task.status === 'reviewing').length;
  const context = useMemo(() => contextAverage(rollups, agents), [rollups, agents]);

  const tokenValues = tokenSeries.map((point) => point.v);
  const rateValues = rateSeries.map((point) => point.v);
  const currentRate = lastValue(rateValues);
  const activePercent = agents.length === 0 ? 0 : Math.min(100, (activeAgents / agents.length) * 100);

  return (
    <section className="stat-grid" aria-label="Session summary">
      <StatTile
        label="Total tokens"
        icon={<Hash size={15} />}
        value={<MeasuredValue value={rollup?.totalTokens.value} format={formatCompact} unavailableReason="Token totals are not reported by this source" />}
        meta={(
          <>
            <QualityBadge
              quality={rollup?.totalTokens.quality ?? 'unavailable'}
              {...(rollup?.totalTokens.asOf === undefined ? {} : { asOf: rollup.totalTokens.asOf })}
            />
            <span>{tokenSeries.length > 1 ? 'session trend' : 'no samples yet'}</span>
          </>
        )}
        spark={tokenSeries.length > 1
          ? <Sparkline values={tokenValues} label="Total tokens trend" height={26} />
          : null}
      />
      <StatTile
        label="Avg tokens/s"
        icon={<Gauge size={15} />}
        value={(
          <MeasuredValue
            value={rollup?.tokensPerSecond.value ?? currentRate}
            format={(value) => formatCompact(value) ?? '—'}
            unit="t/s"
            unavailableReason="Throughput needs measured generation intervals"
          />
        )}
        meta={(
          <QualityBadge
            quality={rollup?.tokensPerSecond.quality ?? (currentRate === null ? 'unavailable' : 'derived')}
            {...(rollup?.tokensPerSecond.asOf === undefined ? {} : { asOf: rollup.tokensPerSecond.asOf })}
          />
        )}
        spark={rateSeries.length > 1
          ? <Sparkline values={rateValues} label="Throughput trend" tone="cyan" height={26} />
          : null}
      />
      <StatTile
        label="Active agents"
        icon={<Users size={15} />}
        value={<span>{agents.length === 0 ? '—' : activeAgents}</span>}
        meta={(
          <>
            <span>{agents.length === 0 ? 'No agents detected' : `${activeAgents} / ${agents.length} configured`}</span>
            <span className="mini-segments" aria-hidden="true">
              {Array.from({ length: Math.min(Math.max(agents.length, 1), 12) }, (_, index) => (
                <span key={index} data-filled={index < Math.round((activePercent / 100) * Math.min(Math.max(agents.length, 1), 12)) ? 'true' : 'false'} />
              ))}
            </span>
          </>
        )}
      />
      <StatTile
        label="Estimated cost"
        icon={<Coins size={15} />}
        value={(
          <MeasuredValue
            value={rollup?.cost.value?.amount ?? null}
            format={(value) => formatCurrency(value, rollup?.cost.value?.currency) ?? '—'}
            unavailableReason="No pricing data for this source"
          />
        )}
        meta={(
          <>
            <QualityBadge
              quality={rollup?.cost.quality ?? 'unavailable'}
              {...(rollup?.cost.quality === 'estimated' ? { label: 'est.' } : {})}
              {...(rollup?.cost.asOf === undefined ? {} : { asOf: rollup.cost.asOf })}
            />
            {rollup?.cost.value?.currency ? <span>{rollup.cost.value.currency}</span> : null}
            {rollup?.cost.quality === 'estimated' ? <span>estimated from catalog</span> : null}
          </>
        )}
      />
      <StatTile
        label="Context avg"
        icon={<Activity size={15} />}
        value={context
          ? <span>{formatPercent(context.percent)}</span>
          : <MeasuredValue value={null} unavailableReason="Context capacity is not reported for these agents" />}
        meta={context
          ? (
              <>
                <span>{formatCompact(context.used)} / {formatCompact(context.max)}</span>
                <QualityBadge quality="derived" />
              </>
            )
          : null}
        spark={context
          ? (
              <ContextMeter
                used={context.used}
                max={context.max}
                label=""
                segments={16}
                quality="derived"
              />
            )
          : null}
      />
      <StatTile
        label="Alerts"
        icon={<Bell size={15} />}
        tone={activeAlerts.length > 0 ? 'danger' : 'neutral'}
        value={activeAlerts.length === 0 ? <span>0</span> : <span>{activeAlerts.length}</span>}
        meta={(
          <>
            <AlertTriangle size={12} aria-hidden="true" />
            <span>{`${warningAlerts} warning${warningAlerts === 1 ? '' : 's'} · ${reviewTasks} review request${reviewTasks === 1 ? '' : 's'}`}</span>
          </>
        )}
      />
    </section>
  );
}
