import { useEffect, useState } from 'react';

/** Re-renders on an interval while `intervalMs` is a positive number; used for live elapsed time. */
export function useNow(intervalMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (intervalMs === null || intervalMs <= 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);

  return now;
}
