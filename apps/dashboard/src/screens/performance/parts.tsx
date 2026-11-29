import {
  AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Coins, Cpu, Database, Gauge, HardDrive, Hash,
  MemoryStick, Radio, Save, Timer,
} from 'lucide-react';
import type { AgentInstance, DashboardSnapshot, Quality, Timestamp } from '@aidash/contracts';
import {
  ContextMeter, EmptyState, MeasuredValue, Panel, QualityBadge, StatTile, Tag, Tooltip,
  formatClock, formatCompact, formatCurrency, formatNumber, formatPercent, formatRate,
} from '../../components/ui';
import { BarBreakdown } from '../../components/charts/BarBreakdown';
import type { BarItem } from '../../components/charts/BarBreakdown';
import { Donut } from '../../components/charts/Donut';
import { Histogram } from '../../components/charts/Histogram';
import { CHART_COLORS } from '../../components/charts/palette';
import type {
  AgentContextRow, AgentShare, BreakdownRow, PerfTotals, PerfValue, QuotaRow, RateMeasurement,
  ResourceRow, TokenSegment,
} from './helpers';
import { RATE_LABEL, historyRetentionOn } from './helpers';

export type Period = 'session' | 'today' | 'history';

export interface ChipOption {
  value: string;
  label: string;
}

export interface FilterChipsProps {
  label: string;
  options: readonly ChipOption[];
  value: string | null;
  allLabel?: string;
  onChange: (value: string | null) => void;
}

export function FilterChips({ label, options, value, allLabel = 'All', onChange }: FilterChipsProps) {
  return (
    <div className="perf-filter" role="group" aria-label={`Filter by ${label.toLowerCase()}`}>
      <span className="perf-filter-label">{label}</span>
      <button
        type="button"
        className="perf-chip"
        aria-pressed={value === null}
        onClick={() => onChange(null)}
      >
        {allLabel}
      </button>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="perf-chip"
          aria-pressed={value === option.value}
          title={option.label}
          onClick={() => onChange(value === option.value ? null : option.value)}
        >
          <span className="truncate">{option.label}</span>
        </button>
      ))}
    </div>
  );
}

export interface PeriodSelectorProps {
  snapshot: DashboardSnapshot;
  period: Period;
  onChange: (period: Period) => void;
}

export function PeriodSelector({ snapshot, period, onChange }: PeriodSelectorProps) {
  const retention = historyRetentionOn(snapshot);
  const retentionHint = retention ? 'Show retained aggregate history' : 'History retention off';
  return (
    <div className="perf-filter perf-period" role="group" aria-label="Time period">
      <span className="perf-filter-label">Period</span>
      <button
        type="button"
        className="perf-chip"
        aria-pressed={period === 'session'}
        onClick={() => onChange('session')}
      >
        This session
      </button>
      <Tooltip content={retentionHint} label="Today">
        <button
          type="button"
          className="perf-chip"
          disabled={!retention}
          aria-pressed={period === 'today'}
          onClick={() => onChange('today')}
        >
          Today
        </button>
      </Tooltip>
      <Tooltip content={retentionHint} label="History">
        <button
          type="button"
          className="perf-chip"
          disabled={!retention}
          aria-pressed={period === 'history'}
          onClick={() => onChange('history')}
        >
          History
        </button>
      </Tooltip>
      {!retention ? <span className="perf-filter-note">History retention off</span> : null}
    </div>
  );
}

function QualityNote({ value, label }: { value: PerfValue; label?: string }) {
  if (value.value === null || value.quality === 'exact') return null;
  return (
    <QualityBadge
      quality={value.quality}
      {...(value.asOf === undefined ? {} : { asOf: value.asOf })}
      {...(label === undefined ? {} : { label })}
    />
  );
}

function CostNote({ quality, asOf }: { quality: Quality; asOf?: Timestamp }) {
  if (quality === 'exact') return null;
  return (
    <QualityBadge
      quality={quality}
      {...(asOf === undefined ? {} : { asOf })}
      {...(quality === 'estimated' ? { label: 'est.' } : {})}
    />
  );
}

export interface PerformanceKpiRowProps {
  totals: PerfTotals;
  rate: RateMeasurement;
}

export function PerformanceKpiRow({ totals, rate }: PerformanceKpiRowProps) {
  const errorsKnown = totals.errors.value !== null;
  const requestsKnown = totals.requests.value !== null;
  return (
    <section className="stat-grid" aria-label="Performance summary">
      <StatTile
        label="Total tokens"
        icon={<Hash size={15} />}
        value={<MeasuredValue value={totals.total.value} format={formatCompact} unavailableReason="Token totals are not reported by this source" />}
        meta={<QualityNote value={totals.total} />}
      />
      <StatTile
        label="Input"
        icon={<ArrowDownToLine size={15} />}
        value={<MeasuredValue value={totals.input.value} format={formatCompact} unavailableReason="Input token counts are not reported" />}
        meta={<QualityNote value={totals.input} />}
      />
      <StatTile
        label="Output"
        icon={<ArrowUpFromLine size={15} />}
        value={<MeasuredValue value={totals.output.value} format={formatCompact} unavailableReason="Output token counts are not reported" />}
        meta={<QualityNote value={totals.output} />}
      />
      <StatTile
        label="Cache read"
        icon={<Database size={15} />}
        value={<MeasuredValue value={totals.cacheRead.value} format={formatCompact} unavailableReason="Cache reads are not reported" />}
        meta={<QualityNote value={totals.cacheRead} />}
      />
      <StatTile
        label="Cache write"
        icon={<Save size={15} />}
        value={<MeasuredValue value={totals.cacheWrite.value} format={formatCompact} unavailableReason="Cache writes are not reported" />}
        meta={<QualityNote value={totals.cacheWrite} />}
      />
      <StatTile
        label="Avg tokens/s"
        icon={<Gauge size={15} />}
        value={(
          <MeasuredValue
            value={totals.rate.value}
            format={formatCompact}
            unit="t/s"
            unavailableReason="Throughput needs measured generation intervals"
          />
        )}
        meta={(
          <>
            <QualityNote value={totals.rate} />
            <Tag tone={rate === 'streaming' ? 'mint' : rate === 'average' ? 'cyan' : 'neutral'}>
              {RATE_LABEL[rate]}
            </Tag>
          </>
        )}
      />
      <StatTile
        label="Est. cost"
        icon={<Coins size={15} />}
        value={(
          <MeasuredValue
            value={totals.cost.value?.amount ?? null}
            format={(value) => formatCurrency(value, totals.cost.value?.currency) ?? '—'}
            unavailableReason="No pricing data for this source"
          />
        )}
        meta={(
          <>
            <CostNote quality={totals.cost.quality} {...(totals.cost.asOf === undefined ? {} : { asOf: totals.cost.asOf })} />
            {totals.cost.value ? <span>{totals.cost.value.currency}</span> : null}
            {totals.cost.quality === 'estimated' ? <span>estimated from catalog</span> : null}
          </>
        )}
      />
      <StatTile
        label="Errors"
        icon={<AlertTriangle size={15} />}
        tone={errorsKnown && (totals.errors.value ?? 0) > 0 ? 'danger' : 'neutral'}
        value={<MeasuredValue value={totals.errors.value} format={formatNumber} unavailableReason="Error counts are not reported" />}
        meta={(
          <>
            <QualityNote value={totals.errors} />
            <span>{requestsKnown ? `${formatNumber(totals.requests.value)} requests` : 'requests not reported'}</span>
          </>
        )}
      />
    </section>
  );
}

function barItems(rows: readonly BreakdownRow[]): BarItem[] {
  return rows.map((row) => {
    const display = formatCompact(row.value);
    return {
      label: row.label,
      value: row.value,
      ...(display === null ? {} : { display }),
    };
  });
}

const SEGMENT_COLORS: Readonly<Record<TokenSegment['key'], string>> = {
  input: CHART_COLORS.cyan,
  output: CHART_COLORS.mint,
  cacheRead: CHART_COLORS.iris,
  cacheWrite: CHART_COLORS.amber,
};

export interface TokenBreakdownPanelProps {
  totals: PerfTotals;
  byModel: readonly BreakdownRow[];
  byProvider: readonly BreakdownRow[];
  shares: readonly AgentShare[];
  nameOf: (agent: AgentInstance, index: number) => string;
}

export function TokenBreakdownPanel({
  totals, byModel, byProvider, shares, nameOf,
}: TokenBreakdownPanelProps) {
  const segments = [
    { label: 'Input', value: totals.input.value, color: SEGMENT_COLORS.input },
    { label: 'Output', value: totals.output.value, color: SEGMENT_COLORS.output },
    { label: 'Cache read', value: totals.cacheRead.value, color: SEGMENT_COLORS.cacheRead },
    { label: 'Cache write', value: totals.cacheWrite.value, color: SEGMENT_COLORS.cacheWrite },
  ];
  const segmentItems = segments.map((segment) => {
    const display = segment.value === null ? null : formatCompact(segment.value);
    return {
      label: segment.label,
      value: segment.value,
      color: segment.color,
      ...(display === null ? {} : { display }),
    };
  });
  const totalKnown = totals.total.value;
  return (
    <Panel
      className="perf-wide"
      title="Token breakdown"
      subtitle="Filtered agents; the host reconciles duplicate usage"
    >
      <div className="perf-breakdown">
        <div className="perf-breakdown-col">
          <h3 className="perf-subhead">By model</h3>
          <BarBreakdown items={barItems(byModel)} label="Tokens by model" unit="tokens" />
        </div>
        <div className="perf-breakdown-col">
          <h3 className="perf-subhead">By provider</h3>
          <BarBreakdown items={barItems(byProvider)} label="Tokens by provider" unit="tokens" tone="cyan" />
        </div>
        <div className="perf-breakdown-col">
          <h3 className="perf-subhead">Segments</h3>
          <BarBreakdown items={segmentItems} label="Token segments" unit="tokens" />
        </div>
        <div className="perf-breakdown-col perf-share">
          <h3 className="perf-subhead">Agent share</h3>
          <Donut
            segments={shares.map((share) => ({
              label: nameOf(share.agent, share.index),
              value: share.value,
            }))}
            label="Share of total tokens by agent"
            size={124}
            {...(totalKnown === null ? {} : { centerValue: formatCompact(totalKnown) ?? '' })}
            centerLabel="tokens"
          />
        </div>
      </div>
    </Panel>
  );
}

export interface ContextOccupancyPanelProps {
  rows: readonly AgentContextRow[];
  nameOf: (agent: AgentInstance, index: number) => string;
  compactions: readonly string[];
}

export function ContextOccupancyPanel({ rows, nameOf, compactions }: ContextOccupancyPanelProps) {
  const compact = compactions[compactions.length - 1];
  return (
    <Panel title="Context occupancy" subtitle="Sorted by usage; ratios need both used and capacity">
      {rows.length === 0 ? (
        <p className="muted small">No agents match these filters.</p>
      ) : (
        <div className="perf-context-list">
          {rows.map((row) => (
            <ContextMeter
              key={row.agent.id}
              used={row.context?.used}
              max={row.context?.max}
              label={nameOf(row.agent, row.index)}
              segments={18}
              {...(row.context === null ? {} : { quality: row.context.quality })}
            />
          ))}
        </div>
      )}
      {compactions.length > 0 ? (
        <div className="perf-compactions">
          <Tag tone="amber">Compaction</Tag>
          <span className="xs muted">
            {`${compactions.length} reported by the source${compact ? ` · last at ${formatClock(compact)}` : ''}`}
          </span>
        </div>
      ) : null}
    </Panel>
  );
}

export interface LatencyPanelProps {
  values: readonly number[];
}

export function LatencyPanel({ values }: LatencyPanelProps) {
  return (
    <Panel title="Latency / request duration" subtitle="Per-request timing samples from the source">
      {values.length === 0 ? (
        <EmptyState
          title="No timing data from these tools"
          description="First-token latency and request duration appear only when a source reports measurable timing."
          icon={<Timer size={20} />}
        />
      ) : (
        <Histogram values={values} label="Request duration samples" unit="ms" tone="cyan" buckets={10} />
      )}
    </Panel>
  );
}

export interface QuotaPanelProps {
  rows: readonly QuotaRow[];
  nameOf: (agent: AgentInstance, index: number) => string;
}

export function QuotaPanel({ rows, nameOf }: QuotaPanelProps) {
  return (
    <Panel
      title="Quotas"
      subtitle="Only values the source reports"
      badge={rows.length > 0 ? <Tag tone="cyan">reported by source</Tag> : null}
    >
      {rows.length === 0 ? (
        <EmptyState
          title="No quota data reported"
          description="This dashboard never infers provider or subscription quotas."
        />
      ) : (
        <div className="perf-quota-list">
          {rows.map((row) => (
            <div className="perf-quota" key={row.agent.id}>
              <div className="row">
                <span className="bold truncate">{nameOf(row.agent, row.index)}</span>
                <span className="push tabular">{formatPercent(row.percent)}</span>
              </div>
              <span className="perf-quota-track" aria-hidden="true">
                <span style={{ width: `${Math.min(100, Math.max(0, row.percent))}%` }} />
              </span>
              <span className="xs muted">
                {row.note ?? 'Reset time not reported'}
                {row.asOf ? ` · as of ${row.asOf}` : ''}
              </span>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function formatBytes(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  const gigabytes = value / 1_073_741_824;
  if (gigabytes >= 1) return `${gigabytes.toFixed(1)} GB`;
  const megabytes = value / 1_048_576;
  return `${megabytes.toFixed(0)} MB`;
}

export interface ResourcesPanelProps {
  rows: readonly ResourceRow[];
}

export function ResourcesPanel({ rows }: ResourcesPanelProps) {
  return (
    <Panel title="Local resources" subtitle="Opt-in hardware sampling, shown per process">
      {rows.length === 0 ? (
        <EmptyState
          title="No hardware samples yet"
          description="Enable hardware sampling in Settings to see CPU, RAM, GPU and VRAM for this host."
          icon={<Cpu size={20} />}
        />
      ) : (
        <div className="perf-resources">
          {rows.map((row) => (
            <div className="perf-resource" key={row.key}>
              <span className="perf-resource-name">
                <HardDrive size={13} aria-hidden="true" />
                {row.pid === null ? 'Host process' : `Process ${row.pid}`}
              </span>
              <span className="perf-resource-metric">
                <Cpu size={13} aria-hidden="true" />
                <MeasuredValue value={row.cpuPercent} format={formatPercent} unavailableReason="CPU usage is not reported" />
              </span>
              <span className="perf-resource-metric">
                <MemoryStick size={13} aria-hidden="true" />
                <MeasuredValue
                  value={row.ramBytes}
                  format={(value) => formatBytes(value) ?? '—'}
                  unavailableReason="RAM usage is not reported"
                />
              </span>
              <span className="perf-resource-metric">
                <Gauge size={13} aria-hidden="true" />
                <MeasuredValue value={row.gpuPercent} format={formatPercent} unavailableReason="GPU usage is not reported" />
              </span>
              <span className="perf-resource-metric">
                <Database size={13} aria-hidden="true" />
                <MeasuredValue
                  value={row.vramBytes}
                  format={(value) => formatBytes(value) ?? '—'}
                  unavailableReason="VRAM usage is not reported"
                />
              </span>
            </div>
          ))}
          <p className="xs muted">
            <Radio size={12} aria-hidden="true" /> Sampled locally from this host only.
          </p>
        </div>
      )}
    </Panel>
  );
}

export interface RateLegendProps {
  label: string;
  latest: number | null;
}

export function RateLegend({ label, latest }: RateLegendProps) {
  return (
    <span className="perf-series-head">
      <span className="truncate">{label}</span>
      <span className="perf-series-latest">
        <MeasuredValue value={latest} format={formatRate} unavailableReason="No recent samples" />
      </span>
    </span>
  );
}
