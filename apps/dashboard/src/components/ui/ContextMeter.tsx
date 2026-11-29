import type { Quality } from '@aidash/contracts';
import { clampPercent, formatCompact, formatPercent, isKnownNumber } from './format';
import { QualityBadge } from './QualityBadge';
import { Tooltip } from './Tooltip';

export interface ContextMeterProps {
  used: number | null | undefined;
  max: number | null | undefined;
  quality?: Quality;
  asOf?: string;
  label?: string;
  segments?: number;
  compact?: boolean;
  /** Set false when the surrounding tile already shows the percent and totals. */
  showValue?: boolean;
}

function level(percent: number): 'ok' | 'warn' | 'danger' {
  if (percent >= 90) return 'danger';
  if (percent >= 70) return 'warn';
  return 'ok';
}

/**
 * Segmented context occupancy bar. Unknown used/capacity renders "Not available"
 * and an empty track; a ratio is never claimed without both measured values.
 */
export function ContextMeter({
  used, max, quality, asOf, label = 'Context', segments = 20, compact, showValue = true,
}: ContextMeterProps) {
  const known = isKnownNumber(used) && isKnownNumber(max) && max > 0 && used >= 0;
  if (!known || !isKnownNumber(used) || !isKnownNumber(max)) {
    return (
      <div className="context-meter" data-empty="true">
        {label && !compact ? <div className="context-meter-head"><span>{label}</span></div> : null}
        <span className="context-meter-empty">Not available</span>
      </div>
    );
  }
  const usedValue = used;
  const maxValue = max;

  const percent = clampPercent((usedValue / maxValue) * 100);
  const filled = percent > 0 ? Math.max(1, Math.round((percent / 100) * segments)) : 0;
  const valueLabel = `${formatPercent(percent)} (${formatCompact(usedValue)} / ${formatCompact(maxValue)})`;
  const showHead = showValue || Boolean(label);

  if (compact) {
    return (
      <Tooltip content={`${usedValue.toLocaleString()} / ${maxValue.toLocaleString()} tokens`}>
        <span className="measured-value" aria-label={`Context usage ${valueLabel}`}>{formatPercent(percent)}</span>
      </Tooltip>
    );
  }

  return (
    <div className="context-meter" data-level={level(percent)}>
      {showHead ? (
        <div className="context-meter-head">
          <span>{label}</span>
          {showValue ? <span className="context-meter-value">{valueLabel}</span> : null}
        </div>
      ) : null}
      <div
        className="context-meter-segments"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        aria-label={showValue ? `${label}: ${valueLabel}` : `${label || 'Context'} usage`}
      >
        {Array.from({ length: segments }, (_, index) => (
          <span key={index} data-filled={index < filled ? 'true' : 'false'} aria-hidden="true" />
        ))}
      </div>
      {quality && quality !== 'exact' ? (
        <div className="row xs">
          <QualityBadge quality={quality} {...(asOf === undefined ? {} : { asOf })} />
        </div>
      ) : null}
    </div>
  );
}
