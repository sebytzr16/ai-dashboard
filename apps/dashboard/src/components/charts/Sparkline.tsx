import { memo, useId } from 'react';

export type SparkTone = 'iris' | 'cyan' | 'mint' | 'amber' | 'coral';

export interface SparklineProps {
  /** Bounded series; null entries break the line instead of drawing a zero. */
  values: readonly (number | null)[];
  label: string;
  width?: number;
  height?: number;
  tone?: SparkTone;
  className?: string;
}

function finitePoints(values: readonly (number | null)[]): { index: number; value: number }[] {
  const points: { index: number; value: number }[] = [];
  values.forEach((value, index) => {
    if (typeof value === 'number' && Number.isFinite(value)) points.push({ index, value });
  });
  return points;
}

/** Inline-SVG trend line for tiny spaces. Memoized: repaint only when the values change. */
export const Sparkline = memo(function Sparkline({
  values, label, width = 120, height = 32, tone = 'iris', className,
}: SparklineProps) {
  const gradientId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const points = finitePoints(values);
  const padding = 2;
  const innerWidth = Math.max(1, width - padding * 2);
  const innerHeight = Math.max(1, height - padding * 2);

  if (points.length === 0) {
    return (
      <span className={`chart-empty${className ? ` ${className}` : ''}`} role="img" aria-label={`${label}: no samples`}>
        No samples
      </span>
    );
  }

  const low = points.reduce((min, point) => Math.min(min, point.value), points[0]?.value ?? 0);
  const high = points.reduce((max, point) => Math.max(max, point.value), points[0]?.value ?? 0);
  const span = high - low;
  const xAt = (index: number): number => {
    if (values.length <= 1) return padding + innerWidth / 2;
    return padding + (index / (values.length - 1)) * innerWidth;
  };
  const yAt = (value: number): number => {
    if (span === 0) return padding + innerHeight / 2;
    return padding + innerHeight - ((value - low) / span) * innerHeight;
  };

  const line = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${xAt(point.index).toFixed(2)},${yAt(point.value).toFixed(2)}`).join(' ');
  const first = points[0];
  const last = points[points.length - 1];
  const area = first && last && points.length > 1
    ? `${line} L${xAt(last.index).toFixed(2)},${(padding + innerHeight).toFixed(2)} L${xAt(first.index).toFixed(2)},${(padding + innerHeight).toFixed(2)} Z`
    : '';

  return (
    <svg
      className={`sparkline${className ? ` ${className}` : ''}`}
      data-tone={tone === 'iris' ? undefined : tone}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role="img"
      aria-label={`${label}: ${last ? String(last.value) : 'no samples'}`}
      preserveAspectRatio="none"
    >
      <title>{label}</title>
      <defs>
        <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="var(--spark-color, var(--iris))" stopOpacity="0.35" />
          <stop offset="100%" stopColor="var(--spark-color, var(--iris))" stopOpacity="0" />
        </linearGradient>
      </defs>
      <line className="sparkline-baseline" x1={padding} x2={width - padding} y1={height - padding} y2={height - padding} />
      {points.length > 1 ? (
        <>
          <path className="sparkline-area" d={area} fill={`url(#${gradientId})`} />
          <path className="sparkline-line" d={line} />
        </>
      ) : null}
      {last ? <circle className="sparkline-dot" cx={xAt(last.index)} cy={yAt(last.value)} r={2.2} /> : null}
    </svg>
  );
});
