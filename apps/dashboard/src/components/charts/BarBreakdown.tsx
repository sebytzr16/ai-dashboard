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
  if (!items.length) {
    return <div className="chart-empty" role="img" aria-label={`${label}: no data`}>No data</div>;
  }
  const max = items.reduce((highest, item) =>
    typeof item.value === 'number' && Number.isFinite(item.value) && item.value >= 0
      ? Math.max(highest, item.value)
      : highest, 0);

  return (
    <div className="bar-breakdown" role="list" aria-label={label}>
      {items.map((item, index) => {
        const value = typeof item.value === 'number' && Number.isFinite(item.value) && item.value >= 0 ? item.value : null;
        const known = value !== null;
        const percent = !known || value === 0 || max === 0
          ? 0
          : Math.max(2, ((value ?? 0) / max) * 100);
        const color = item.color ?? CHART_COLORS[tone];
        const display = known ? (item.display ?? item.value) : '—';
        return (
          <div className="bar-row" role="listitem" key={`${item.label}-${index}`} data-unknown={known ? 'false' : 'true'}>
            <span className="bar-label" title={item.label}>{item.label}</span>
            <span
              className="bar-track"
              role={known ? 'meter' : undefined}
              aria-valuemin={known ? 0 : undefined}
              aria-valuemax={known ? max : undefined}
              aria-valuenow={value ?? undefined}
              aria-label={`${item.label}: ${display}${unit ? ` ${unit}` : ''}`}
            >
              <span className="bar-fill" style={{ width: `${percent}%`, background: color }} />
            </span>
            <span className="bar-value">{display}{unit ? ` ${unit}` : ''}</span>
          </div>
        );
      })}
    </div>
  );
});
