import { CHART_COLORS } from '../../components/charts/palette';

export interface MinuteChartProps {
  /** One count per observed minute, oldest first. */
  values: readonly number[];
  label: string;
  height?: number;
  tone?: keyof typeof CHART_COLORS;
}

/**
 * Plots the per-minute count series directly (one bar per observed minute).
 * Generic histograms bin a value distribution, which would bin minute counts a
 * second time and paint a full-height bar for an all-zero series.
 */
export function MinuteChart({ values, label, height = 92, tone = 'cyan' }: MinuteChartProps) {
  const peak = values.reduce((highest, value) => (
    Number.isFinite(value) ? Math.max(highest, value) : highest
  ), 0);
  if (values.length === 0 || peak <= 0) {
    return <div className="chart-empty" role="img" aria-label={`${label}: no data`}>No data</div>;
  }

  const width = 240;
  const padding = 2;
  const gap = 2;
  const barWidth = Math.max(1, (width - padding * 2 - gap * (values.length - 1)) / values.length);
  const chartHeight = height - padding * 2 - 12;

  return (
    <svg
      className="histogram"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`${label}: peak ${peak} per minute over ${values.length} observed minute${values.length === 1 ? '' : 's'}`}
    >
      <title>{label}</title>
      <line className="histogram-axis" x1={padding} x2={width - padding} y1={height - padding} y2={height - padding} />
      {values.map((value, index) => {
        const count = Number.isFinite(value) ? value : 0;
        const barHeight = (count / peak) * chartHeight;
        const x = padding + index * (barWidth + gap);
        const y = height - padding - barHeight;
        return (
          <rect
            key={index}
            className="histogram-bar"
            x={x}
            y={y}
            width={barWidth}
            height={Math.max(count > 0 ? 2 : 0, barHeight)}
            rx={2}
            fill={CHART_COLORS[tone]}
          >
            <title>{`${count} event${count === 1 ? '' : 's'} in this minute`}</title>
          </rect>
        );
      })}
    </svg>
  );
}
