import {
  AlertTriangle, ArrowDownToLine, ArrowUpFromLine, ChevronDown, Coins, Cpu, Database, Filter, Gauge,
  HardDrive, Hash, MemoryStick, Radio, Save, Timer,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AgentInstance, DashboardSnapshot, Measured, MetricSample } from '@aidash/contracts';
import {
  ContextMeter, EmptyState, MeasuredValue, Panel, QualityBadge, StatTile, Tag, Tooltip,
  collapseRows, formatClock, formatCompact, formatCurrency, formatNumber, formatPercent, formatRate,
  usePanelCollapsed,
} from '../../components/ui';
import { BarBreakdown } from '../../components/charts/BarBreakdown';
import type { BarItem } from '../../components/charts/BarBreakdown';
import { Donut } from '../../components/charts/Donut';
import { Histogram } from '../../components/charts/Histogram';
import { CHART_COLORS } from '../../components/charts/palette';
import { costTileModel } from '../overview/StatRow';
import type {
  AgentContextRow, AgentShare, BreakdownRow, PerfTotals, PerfValue, PerformanceFilters, QuotaRow,
  RateMeasurement, ResourceRow, TokenSegment,
} from './helpers';
import { RATE_LABEL, historyRetentionOn } from './helpers';

export type Period = 'session' | 'today' | 'history';

export interface ChipOption {
  value: string;
  label: string;
  /** Optional tooltip; project chips keep the raw id here while showing the display name. */
  title?: string;
}

export interface FilterChipsProps {
  label: string;
  options: readonly ChipOption[];
  value: string | null;
  allLabel?: string;
  onChange: (value: string | null) => void;
  /** Keep the chips on one non-wrapping, horizontally scrollable row. */
  scroll?: boolean;
}

export function FilterChips({
  label, options, value, allLabel = 'All', onChange, scroll = false,
}: FilterChipsProps) {
  const chips = (
    <>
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
          title={option.title ?? option.label}
          onClick={() => onChange(value === option.value ? null : option.value)}
        >
          <span className="truncate">{option.label}</span>
        </button>
      ))}
    </>
  );
  return (
    <div
      className={scroll ? 'perf-filter perf-filter-scroll' : 'perf-filter'}
      role="group"
      aria-label={`Filter by ${label.toLowerCase()}`}
    >
      <span className="perf-filter-label">{label}</span>
      {scroll ? <div className="perf-chip-scroll">{chips}</div> : chips}
    </div>
  );
}

export interface PeriodSelectorProps {
  workSession: DashboardSnapshot['workSession'];
  period: Period;
  onChange: (period: Period) => void;
}

export function PeriodSelector({ workSession, period, onChange }: PeriodSelectorProps) {
  const retention = historyRetentionOn({ workSession });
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

/** Page width at which the Performance screen switches to its two-column wall layout. */
export const PERFORMANCE_WIDE_MIN_WIDTH = 900;

/** Tracks the window width for layout choices that must match the page container queries. */
export function useWideViewport(minWidth: number): boolean {
  const [wide, setWide] = useState(
    () => (typeof window === 'undefined' ? true : window.innerWidth >= minWidth),
  );
  useEffect(() => {
    const update = (): void => setWide(window.innerWidth >= minWidth);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [minWidth]);
  return wide;
}

export interface PerformanceFilterBarProps {
  workSession: DashboardSnapshot['workSession'];
  period: Period;
  onPeriodChange: (period: Period) => void;
  providerOptions: readonly ChipOption[];
  modelOptions: readonly ChipOption[];
  agentOptions: readonly ChipOption[];
  projectOptions: readonly ChipOption[];
  filters: PerformanceFilters;
  onFiltersChange: (patch: Partial<PerformanceFilters>) => void;
  /** One-line text of the active chips, e.g. "All providers · All models · …". */
  summary: string;
  onClear: () => void;
  showClear: boolean;
}

/**
 * Filters collapse into a single summary row on the wall tablet: the eleven agent
 * chips used to wrap into three rows and push the KPIs below the fold. The detail
 * section starts collapsed at every width and opens on tap; the summary row stays
 * visible either way so the active filters are never hidden.
 */
export function PerformanceFilterBar({
  workSession, period, onPeriodChange, providerOptions, modelOptions, agentOptions,
  projectOptions, filters, onFiltersChange, summary, onClear, showClear,
}: PerformanceFilterBarProps) {
  // Collapsed on load; the open state is local, so a reload always starts collapsed.
  const [open, setOpen] = useState(false);
  return (
    <section className="perf-toolbar" aria-label="Performance filters and period">
      <div className="perf-summary">
        <p className="perf-summary-text" title={summary}>{summary}</p>
        <button
          type="button"
          className="btn btn-quiet xs perf-summary-toggle"
          aria-expanded={open}
          aria-controls="perf-filter-detail"
          onClick={() => setOpen(!open)}
        >
          <Filter size={14} aria-hidden="true" />
          Filters
          <ChevronDown size={14} aria-hidden="true" className="perf-summary-chevron" />
        </button>
      </div>
      {open ? (
        <div className="perf-filter-detail" id="perf-filter-detail">
          <PeriodSelector workSession={workSession} period={period} onChange={onPeriodChange} />
          <FilterChips
            label="Provider"
            options={providerOptions}
            value={filters.provider}
            onChange={(value) => onFiltersChange({ provider: value })}
            scroll
          />
          <FilterChips
            label="Model"
            options={modelOptions}
            value={filters.model}
            onChange={(value) => onFiltersChange({ model: value })}
            scroll
          />
          <FilterChips
            label="Agent"
            options={agentOptions}
            value={filters.agentId}
            onChange={(value) => onFiltersChange({ agentId: value })}
            scroll
          />
          <FilterChips
            label="Project"
            options={projectOptions}
            value={filters.projectId}
            onChange={(value) => onFiltersChange({ projectId: value })}
            scroll
          />
          {showClear ? (
            <button type="button" className="btn btn-quiet xs perf-clear" onClick={onClear}>
              Clear filters
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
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

export interface PerformanceKpiRowProps {
  totals: PerfTotals;
  rate: RateMeasurement;
  /** Host-published estimated cost; preferred over the (always unavailable) rollup cost. */
  costSample?: MetricSample | null;
}

export function PerformanceKpiRow({ totals, rate, costSample = null }: PerformanceKpiRowProps) {
  const errorsKnown = totals.errors.value !== null;
  const requestsKnown = totals.requests.value !== null;
  const reportedValue = totals.cost.value;
  const reportedCost: Measured<{ amount: number; currency: string }> | null = reportedValue === null
    ? null
    : {
        value: reportedValue,
        quality: totals.cost.quality,
        ...(totals.cost.asOf === undefined ? {} : { asOf: totals.cost.asOf }),
      };
  const cost = costTileModel(reportedCost, costSample);
  return (
    <section className="stat-grid perf-kpis" aria-label="Performance summary">
      <StatTile
        compact
        label="Total tokens"
        icon={<Hash size={15} />}
        value={<MeasuredValue value={totals.total.value} format={formatCompact} unavailableReason="Token totals are not reported by this source" />}
        meta={<QualityNote value={totals.total} />}
      />
      <StatTile
        compact
        label="Input"
        icon={<ArrowDownToLine size={15} />}
        value={<MeasuredValue value={totals.input.value} format={formatCompact} unavailableReason="Input token counts are not reported" />}
        meta={<QualityNote value={totals.input} />}
      />
      <StatTile
        compact
        label="Output"
        icon={<ArrowUpFromLine size={15} />}
        value={<MeasuredValue value={totals.output.value} format={formatCompact} unavailableReason="Output token counts are not reported" />}
        meta={<QualityNote value={totals.output} />}
      />
      <StatTile
        compact
        label="Cache read"
        icon={<Database size={15} />}
        value={<MeasuredValue value={totals.cacheRead.value} format={formatCompact} unavailableReason="Cache reads are not reported" />}
        meta={<QualityNote value={totals.cacheRead} />}
      />
      <StatTile
        compact
        label="Cache write"
        icon={<Save size={15} />}
        value={<MeasuredValue value={totals.cacheWrite.value} format={formatCompact} unavailableReason="Cache writes are not reported" />}
        meta={<QualityNote value={totals.cacheWrite} />}
      />
      <StatTile
        compact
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
            <Tag tone={rate === 'streaming' ? 'mint' : rate === 'average' || rate === 'series' ? 'cyan' : 'neutral'}>
              {RATE_LABEL[rate]}
            </Tag>
          </>
        )}
      />
      <StatTile
        compact
        label="Est. cost"
        icon={<Coins size={15} />}
        value={(
          <MeasuredValue
            value={cost.amount}
            format={(value) => formatCurrency(value, cost.currency) ?? '—'}
            unavailableReason="No pricing data for this source"
          />
        )}
        meta={(
          <>
            <QualityBadge
              quality={cost.quality}
              {...(cost.estimated ? { label: 'est.' } : {})}
              {...(cost.asOf === undefined ? {} : { asOf: cost.asOf })}
            />
            {cost.currency ? <span>{cost.currency}</span> : null}
          </>
        )}
      />
      <StatTile
        compact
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

/** Same rotation the Donut paints its arcs with, so legend swatches stay in sync. */
const SHARE_SWATCHES: readonly string[] = [
  CHART_COLORS.iris, CHART_COLORS.cyan, CHART_COLORS.mint, CHART_COLORS.amber, CHART_COLORS.coral,
];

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
  const shareSegments = shares.map((share) => ({
    label: nameOf(share.agent, share.index),
    value: share.value,
  }));
  const modelItems = barItems(byModel);
  const providerItems = barItems(byProvider);
  const rowTotal = Math.max(modelItems.length, providerItems.length, segmentItems.length, shareSegments.length);
  return (
    <Panel
      className="perf-wide"
      title="Token breakdown"
      subtitle="Filtered agents; the host reconciles duplicate usage"
      collapsible={{ storageKey: 'performance.token-breakdown', total: rowTotal }}
    >
      <TokenBreakdownBody
        modelItems={modelItems}
        providerItems={providerItems}
        segmentItems={segmentItems}
        shareSegments={shareSegments}
        totalKnown={totalKnown}
      />
    </Panel>
  );
}

interface TokenBreakdownBodyProps {
  modelItems: readonly BarItem[];
  providerItems: readonly BarItem[];
  segmentItems: readonly BarItem[];
  shareSegments: readonly { label: string; value: number }[];
  totalKnown: number | null;
}

/** Collapsed cards keep the three biggest rows of every list, including the share legend. */
function TokenBreakdownBody({
  modelItems, providerItems, segmentItems, shareSegments, totalKnown,
}: TokenBreakdownBodyProps) {
  const collapsed = usePanelCollapsed();
  const model = collapseRows([...modelItems], collapsed, 3).visible;
  const provider = collapseRows([...providerItems], collapsed, 3).visible;
  const segments = collapseRows([...segmentItems], collapsed, 3).visible;
  const legend = collapseRows([...shareSegments], collapsed, 3).visible;
  return (
    <div className="perf-breakdown">
      <div className="perf-breakdown-col">
        <h3 className="perf-subhead">By model</h3>
        <BarBreakdown items={model} label="Tokens by model" unit="tokens" />
      </div>
      <div className="perf-breakdown-col">
        <h3 className="perf-subhead">By provider</h3>
        <BarBreakdown items={provider} label="Tokens by provider" unit="tokens" tone="cyan" />
      </div>
      <div className="perf-breakdown-col">
        <h3 className="perf-subhead">Segments</h3>
        <BarBreakdown items={segments} label="Token segments" unit="tokens" />
      </div>
      <div className="perf-breakdown-col perf-share">
        <h3 className="perf-subhead">Agent share</h3>
        <div className="perf-share-body">
          <Donut
            segments={[...shareSegments]}
            label="Share of total tokens by agent"
            size={124}
            showLegend={false}
            {...(totalKnown === null ? {} : { centerValue: formatCompact(totalKnown) ?? '' })}
            centerLabel="tokens"
          />
          {legend.length > 0 ? (
            <ul className="donut-legend perf-share-legend" aria-label="Token share by agent">
              {legend.map((segment, index) => (
                <li className="donut-legend-row" key={`${segment.label}-${index}`}>
                  <span
                    className="donut-legend-swatch"
                    aria-hidden="true"
                    style={{ background: SHARE_SWATCHES[index % SHARE_SWATCHES.length] }}
                  />
                  <span className="donut-legend-label" title={segment.label}>{segment.label}</span>
                  <span className="donut-legend-value">{formatCompact(segment.value)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export interface ContextOccupancyPanelProps {
  rows: readonly AgentContextRow[];
  nameOf: (agent: AgentInstance, index: number) => string;
}

/** Agents lacking either context value are grouped, not given a two-line blank row each. */
type ReportedContextRow = AgentContextRow & { context: NonNullable<AgentContextRow['context']> };

export function ContextOccupancyPanel({ rows, nameOf }: ContextOccupancyPanelProps) {
  const reportedCount = rows.filter((row) => row.context !== null).length;
  // The grouped "Not reported" line counts as one visible entry, never collapsed away.
  const total = reportedCount + (reportedCount < rows.length ? 1 : 0);
  return (
    <Panel
      title="Context occupancy"
      subtitle="Sorted by usage; ratios need both used and capacity"
      collapsible={{ storageKey: 'performance.context', total }}
    >
      <ContextOccupancyBody rows={rows} nameOf={nameOf} />
    </Panel>
  );
}

/** Collapsed keeps the three highest-usage agents; the grouped missing line stays visible. */
function ContextOccupancyBody({ rows, nameOf }: ContextOccupancyPanelProps) {
  const collapsed = usePanelCollapsed();
  const reported = rows.filter((row): row is ReportedContextRow => row.context !== null);
  const missing = rows.filter((row) => row.context === null);
  const visible = collapseRows(reported, collapsed, 3).visible;
  return rows.length === 0 ? (
    <p className="muted small">No agents match these filters.</p>
  ) : (
    <div className="perf-context-list">
      {visible.map((row) => (
        <ContextMeter
          key={row.agent.id}
          used={row.context.used}
          max={row.context.max}
          label={nameOf(row.agent, row.index)}
          segments={18}
          quality={row.context.quality}
        />
      ))}
      {missing.length > 0 ? (
        <p className="perf-context-missing xs muted">
          <span className="bold">Not reported:</span>{' '}
          {missing.map((row) => nameOf(row.agent, row.index)).join(', ')}
        </p>
      ) : null}
    </div>
  );
}

export interface LatencyPanelProps {
  firstTokenMs: readonly number[];
  responseDurationMs: readonly number[];
}

/**
 * The host reports only the latest completed response duration per agent, so these
 * values are a per-agent snapshot, not a request sample distribution.
 */
function durationSummary(values: readonly number[]): { min: number; max: number; count: number } | null {
  const known = values.filter((value) => Number.isFinite(value));
  if (!known.length) return null;
  return { min: Math.min(...known), max: Math.max(...known), count: known.length };
}

export function LatencyPanel({ firstTokenMs, responseDurationMs }: LatencyPanelProps) {
  const summary = durationSummary(responseDurationMs);
  return (
    <Panel title="Timing" subtitle="Per-metric timing; the host reports one latest request duration per agent">
      <div className="perf-timing">
        <div className="perf-timing-metric">
          <h3 className="perf-subhead">Request duration</h3>
          {summary === null ? (
            <EmptyState
              title="No request duration reported"
              description="The host publishes the latest response duration on the agent rollup once a response completes."
              icon={<Timer size={20} />}
            />
          ) : (
            <div className="perf-timing-latest">
              <span className="bold tabular">
                {formatNumber(summary.min)}–{formatNumber(summary.max)} <span className="xs muted">ms</span>
              </span>
              <span className="xs muted">
                Latest reported duration for {summary.count} agent{summary.count === 1 ? '' : 's'}.
                {' '}One value per agent, not a sample distribution.
              </span>
            </div>
          )}
        </div>
        <div className="perf-timing-metric">
          <h3 className="perf-subhead">First-token latency</h3>
          {firstTokenMs.length === 0 ? (
            <EmptyState
              title="First-token latency not reported"
              description="No source in this session emits first-token timing, so this metric stays unavailable instead of being derived."
              icon={<Timer size={20} />}
            />
          ) : (
            <Histogram
              values={firstTokenMs}
              label="First-token latency samples"
              unit="ms"
              tone="iris"
              buckets={10}
            />
          )}
        </div>
      </div>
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
      collapsible={{ storageKey: 'performance.quotas', total: rows.length }}
    >
      <QuotaBody rows={rows} nameOf={nameOf} />
    </Panel>
  );
}

/** One row per reporting agent; a collapsed card keeps the first three. */
function QuotaBody({ rows, nameOf }: QuotaPanelProps) {
  const collapsed = usePanelCollapsed();
  const visible = collapseRows([...rows], collapsed, 3).visible;
  return rows.length === 0 ? (
    <EmptyState
      title="No quota data reported"
      description="This dashboard never infers provider or subscription quotas."
    />
  ) : (
    <div className="perf-quota-list">
      {visible.map((row) => (
        <div className="perf-quota" key={row.agent.id}>
          <div className="row">
            <span className="bold truncate">{nameOf(row.agent, row.index)}</span>
            <span className="push tabular">
              {formatPercent(row.percent)}
              <QualityBadge
                quality={row.quality}
                {...(row.asOf === undefined ? {} : { asOf: row.asOf })}
              />
            </span>
          </div>
          <span className="perf-quota-track" aria-hidden="true">
            <span style={{ width: `${Math.min(100, Math.max(0, row.percent))}%` }} />
          </span>
          <span className="xs muted">
            {row.note ?? 'Reset time not reported'}
            {row.asOf ? ` · as of ${formatClock(row.asOf)}` : ''}
          </span>
        </div>
      ))}
    </div>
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
              <span className="perf-resource-meta">
                <QualityBadge
                  quality={row.quality}
                  {...(row.quality === 'exact' ? {} : { asOf: row.observedTimestamp })}
                />
                <span className="xs muted">as of {formatClock(row.observedTimestamp)}</span>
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
