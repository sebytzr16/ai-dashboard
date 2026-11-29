import type { Quality, Timestamp } from '@aidash/contracts';
import { formatRelativeAge } from './format';

export interface QualityBadgeProps {
  quality: Quality;
  asOf?: Timestamp;
  /** Override the derived label, e.g. "est." for a cost figure. */
  label?: string;
}

/**
 * Quality marker required on every metric. Exact values render nothing; estimated,
 * derived, stale and unavailable values always carry a visible text label.
 */
export function QualityBadge({ quality, asOf, label }: QualityBadgeProps) {
  if (quality === 'exact') return null;
  let text = label ?? '?';
  switch (quality) {
    case 'estimated': text = label ?? 'est.'; break;
    case 'derived': text = label ?? 'derived'; break;
    case 'stale': {
      const age = formatRelativeAge(asOf);
      text = age ? `stale ${age}` : 'stale';
      break;
    }
    case 'unavailable': text = label ?? '?'; break;
  }
  const description = quality === 'unavailable'
    ? 'Not available from this source'
    : quality === 'estimated'
      ? 'Estimated value'
      : quality === 'derived'
        ? 'Derived value'
        : 'Stale value: the last observation is delayed';
  return (
    <span className="quality-badge" data-quality={quality} title={description} aria-label={description}>
      {text}
    </span>
  );
}
