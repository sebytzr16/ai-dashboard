import { useMemo } from 'react';
import { useDashboard } from '../../store';
import {
  EmptyState, MeasuredValue, Panel, QualityBadge, StatTile, formatPercent,
} from '../../components/ui';
import { LineChart } from '../../components/charts/LineChart';
import type { ChartPoint } from '../../components/charts/LineChart';
import { formatBytes, resourceSamples } from './helpers';

/** Hidden entirely when the agent has no per-process samples (opt-in resource sampling). */
export function ResourcesCard({ agentId }: { agentId: string }) {
  const events = useDashboard((state) => state.events);
  const samples = useMemo(() => resourceSamples(events, agentId), [events, agentId]);
  if (samples.length === 0) return null;

  const latest = samples[samples.length - 1];
  return (
    <Panel title="Resources" subtitle="Per-process samples" className="dr-card">
      <div className="dr-resource-grid">
        <StatTile
          label="CPU"
          value={<MeasuredValue value={latest?.cpuPercent} format={(value) => formatPercent(value) ?? '—'} unavailableReason="CPU not reported" />}
          meta={latest ? <QualityBadge quality={latest.quality} /> : null}
        />
        <StatTile
          label="RAM"
          value={<MeasuredValue value={latest?.ramBytes} format={formatBytes} unavailableReason="RAM not reported" />}
          meta={latest ? <QualityBadge quality={latest.quality} /> : null}
        />
        {latest?.gpuPercent !== null && latest?.gpuPercent !== undefined ? (
          <StatTile
            label="GPU"
            value={<MeasuredValue value={latest.gpuPercent} format={(value) => formatPercent(value) ?? '—'} unavailableReason="GPU not reported" />}
            meta={<QualityBadge quality={latest.quality} />}
          />
        ) : null}
        {latest?.vramBytes !== null && latest?.vramBytes !== undefined ? (
          <StatTile
            label="VRAM"
            value={<MeasuredValue value={latest.vramBytes} format={formatBytes} unavailableReason="VRAM not reported" />}
            meta={<QualityBadge quality={latest.quality} />}
          />
        ) : null}
      </div>
      <p className="xs faint">Resource sampling is opt-in and attributed only when the source proves the process.</p>
    </Panel>
  );
}

export function ResourcesTab({ agentId }: { agentId: string }) {
  const events = useDashboard((state) => state.events);
  const samples = useMemo(() => resourceSamples(events, agentId), [events, agentId]);

  const cpuPoints = useMemo<ChartPoint[]>(() => samples
    .filter((sample) => sample.cpuPercent !== null)
    .map((sample) => ({ t: Date.parse(sample.at), v: sample.cpuPercent }))
    .filter((point) => Number.isFinite(point.t)), [samples]);
  const ramPoints = useMemo<ChartPoint[]>(() => samples
    .filter((sample) => sample.ramBytes !== null)
    .map((sample) => ({ t: Date.parse(sample.at), v: sample.ramBytes }))
    .filter((point) => Number.isFinite(point.t)), [samples]);

  if (samples.length === 0) {
    return (
      <Panel title="Resources">
        <EmptyState
          title="Not available for this tool"
          description="No per-process CPU, RAM, GPU or VRAM samples were reported. Resource sampling is opt-in in Settings."
        />
      </Panel>
    );
  }

  const latest = samples[samples.length - 1];

  return (
    <div className="dr-tab-grid">
      <ResourcesCard agentId={agentId} />
      <Panel title="CPU over time" subtitle="Per-process samples" className="dr-card">
        <LineChart points={cpuPoints} label="CPU percent for this agent" height={140} tone="cyan" unit="%" />
        <p className="xs muted">Latest: {formatPercent(latest?.cpuPercent ?? null) ?? '—'}</p>
      </Panel>
      <Panel title="RAM over time" subtitle="Per-process samples" className="dr-card">
        <LineChart points={ramPoints} label="RAM bytes for this agent" height={140} tone="iris" unit="bytes" />
        <p className="xs muted">Latest: {formatBytes(latest?.ramBytes) ?? '—'}</p>
      </Panel>
      <p className="xs faint">
        Shared GPU utilization often cannot be attributed to one agent; GPU values are shown only when the
        source reports them per process.
      </p>
    </div>
  );
}
