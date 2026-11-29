import type { ReactNode } from 'react';
import { isKnownNumber } from './format';
import { Tooltip } from './Tooltip';

export interface MeasuredValueProps {
  value: number | null | undefined;
  /** Formats a known value; defaults to the raw number. */
  format?: (value: number) => string | null;
  /** Suffix appended after the formatted value (unit, e.g. "t/s"). */
  unit?: string;
  /** Text rendered for an unknown value. */
  fallback?: string;
  /** Tooltip shown when the value is unknown. */
  unavailableReason?: string;
  className?: string;
  prefix?: ReactNode;
}

/**
 * Renders a measured value or an em dash with a tap-to-open tooltip.
 * Unknown values must never fall back to 0.
 */
export function MeasuredValue({
  value,
  format,
  unit,
  fallback = '—',
  unavailableReason = 'Not available',
  className,
  prefix,
}: MeasuredValueProps) {
  const baseClass = `measured-value${className ? ` ${className}` : ''}`;
  if (!isKnownNumber(value)) {
    return (
      <Tooltip content={unavailableReason} label={`${fallback}: ${unavailableReason}`}>
        <span className={baseClass} data-unknown="true" aria-label={`Not available: ${unavailableReason}`}>
          {fallback}
        </span>
      </Tooltip>
    );
  }
  const text = (format ? format(value) : String(value)) ?? String(value);
  return (
    <span className={baseClass}>
      {prefix ?? null}
      {text}
      {unit ? <span className="xs muted"> {unit}</span> : null}
    </span>
  );
}
