import { memo } from 'react';
import { CHART_COLORS } from './palette';

export interface HistogramProps {
  values: readonly (number | null)[];
  label: string;
  buckets?: number;
  height?: number;
  tone?: keyof typeof CHART_COLORS;
  unit?: string;
}

/** Sparse activity histogram. Unknown samples are skipped; empty input renders a placeholder. */
export const Histogram = memo(function Histogram({
  values, label, buckets = 8, height = 84, tone = 'cyan', unit,
}: HistogramProps) {
  const known = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (!known.length) {
    return <div className="chart-empty" role="img" aria-label={`${label}: no data`}>No data</div>;
  }

  const width = 240;
  const padding = 2;
  const low = Math.min(...known);
  const high = Math.max(...known);
  const span = high - low || 1;
  const counts = new Array<number>(buckets).fill(0);
  for (const value of known) {
    const index = Math.min(buckets - 1, Math.max(0, Math.floor(((value - low) / span) * buckets)));
    counts[index] = (counts[index] ?? 0) + 1;
  }
  const peak = Math.max(...counts, 1);
  const gap = 3;
  const barWidth = (width - padding * 2 - gap * (buckets - 1)) / buckets;

  return (
    <svg
      className="histogram"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`${label}: ${known.length} samples from ${low.toFixed(1)} to ${high.toFixed(1)}${unit ? ` ${unit}` : ''}`}
    >
      <title>{label}</title>
      <line className="histogram-axis" x1={padding} x2={width - padding} y1={height - padding} y2={height - padding} />
      {counts.map((count, index) => {
        const barHeight = (count / peak) * (height - padding * 2 - 12);
        const x = padding + index * (barWidth + gap);
        const y = height - padding - barHeight;
        return (
          <rect
            key={index}
            className="histogram-bar"
            x={x}
            y={y}
            width={Math.max(1, barWidth)}
            height={Math.max(count > 0 ? 2 : 0, barHeight)}
            rx={2}
            fill={CHART_COLORS[tone]}
          >
            <title>{`${count} samples`}</title>
          </rect>
        );
      })}
      <text className="histogram-label" x={padding} y={height - 1}>{low.toFixed(1)}</text>
      <text className="histogram-label" x={width - padding} y={height - 1} textAnchor="end">{high.toFixed(1)}</text>
    </svg>
  );
});
