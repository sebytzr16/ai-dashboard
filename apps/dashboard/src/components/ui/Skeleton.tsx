export interface SkeletonProps {
  width?: string;
  height?: string;
  label?: string;
  className?: string;
}

/** Loading placeholder with an explicit accessible label; never shows invented values. */
export function Skeleton({ width = '100%', height = '1rem', label = 'Loading', className }: SkeletonProps) {
  return (
    <span
      className={`skeleton${className ? ` ${className}` : ''}`}
      style={{ width, height }}
      role="status"
      aria-label={label}
    />
  );
}

export function SkeletonPanel({ label = 'Loading panel' }: { label?: string }) {
  return (
    <div className="panel" aria-busy="true" aria-label={label} role="status">
      <div className="panel-head">
        <div className="panel-heading grow">
          <Skeleton width="40%" height="1rem" label="" />
          <Skeleton width="25%" height=".75rem" label="" />
        </div>
      </div>
      <div className="panel-body stack">
        <Skeleton height="2.5rem" label="" />
        <Skeleton height="5rem" label="" />
        <Skeleton width="60%" height=".75rem" label="" />
      </div>
    </div>
  );
}
