import { memo } from 'react';
import { CHART_COLORS } from './palette';

export interface BarItem {
  label: string;
  value: number | null;
  color?: string;
  /** Pre-formatted value label; defaults to the raw number. */
  display?: string;
}

export interface BarBreakdownProps {
  items: readonly BarItem[];
  label: string;
  unit?: string;
  tone?: keyof typeof CHART_COLORS;
}

/** Horizontal breakdown bars for model/provider/agent splits. */
export const BarBreakdown = memo(function BarBreakdown({
  items, label, unit, tone = 'iris',
}: BarBreakdownProps) {
  const known = items.filter((item): item is BarItem & { value: number } =>
    typeof item.value === 'number' && Number.isFinite(item.value) && item.value >= 0);
  if (!known.length) {
    return <div className="chart-empty" role="img" aria-label={`${label}: no data`}>No data</div>;
  }
  const max = known.reduce((highest, item) => Math.max(highest, item.value), 0);

  return (
    <div className="bar-breakdown" role="list" aria-label={label}>
      {known.map((item, index) => {
        const percent = max === 0 ? 0 : Math.max(2, (item.value / max) * 100);
        const color = item.color ?? CHART_COLORS[tone];
        return (
          <div className="bar-row" role="listitem" key={`${item.label}-${index}`}>
            <span className="bar-label" title={item.label}>{item.label}</span>
            <span
              className="bar-track"
              role="meter"
              aria-valuemin={0}
              aria-valuemax={max}
              aria-valuenow={item.value}
              aria-label={`${item.label}: ${item.display ?? item.value}${unit ? ` ${unit}` : ''}`}
            >
              <span className="bar-fill" style={{ width: `${percent}%`, background: color }} />
            </span>
            <span className="bar-value">{item.display ?? item.value}{unit ? ` ${unit}` : ''}</span>
          </div>
        );
      })}
    </div>
  );
});
