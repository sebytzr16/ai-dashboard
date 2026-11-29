import type { ReactNode } from 'react';

export interface StatTileProps {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
  meta?: ReactNode;
  spark?: ReactNode;
  tone?: 'neutral' | 'danger' | 'warning';
  ariaLabel?: string;
  /** One-line, ~84 px tile for the Overview row; other screens keep the default. */
  compact?: boolean;
}

export function StatTile({ label, value, icon, meta, spark, tone = 'neutral', ariaLabel, compact }: StatTileProps) {
  return (
    <article
      className="stat-tile"
      data-tone={tone === 'neutral' ? undefined : tone}
      data-compact={compact ? 'true' : undefined}
      aria-label={ariaLabel}
    >
      <div className="stat-head">
        {icon ? <span aria-hidden="true">{icon}</span> : null}
        <span className="truncate">{label}</span>
      </div>
      <div className="stat-value">{value}</div>
      {meta ? <div className="stat-meta">{meta}</div> : null}
      {spark ? <div className="stat-spark">{spark}</div> : null}
    </article>
  );
}
