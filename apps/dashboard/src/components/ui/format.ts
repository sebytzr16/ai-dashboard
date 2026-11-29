const numberFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const compactFormatter = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

export function isKnownNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function formatNumber(value: number | null | undefined): string | null {
  return isKnownNumber(value) ? numberFormatter.format(value) : null;
}

export function formatCompact(value: number | null | undefined): string | null {
  return isKnownNumber(value) ? compactFormatter.format(value) : null;
}

/** "128.4M", "12.3K", "942" — never fakes a zero for unknown values. */
export function formatTokens(value: number | null | undefined): string | null {
  return formatCompact(value);
}

export function formatRate(value: number | null | undefined): string | null {
  const compact = formatCompact(value);
  return compact === null ? null : `${compact}/s`;
}

export function formatPercent(value: number | null | undefined, digits = 1): string | null {
  return isKnownNumber(value) ? `${value.toFixed(digits)}%` : null;
}

export function formatCurrency(amount: number | null | undefined, currency?: string): string | null {
  if (!isKnownNumber(amount)) return null;
  const code = currency && /^[A-Z]{3}$/.test(currency) ? currency : 'USD';
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency', currency: code, maximumFractionDigits: amount >= 100 ? 0 : 2,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${code}`;
  }
}

/** "68.9% (110K / 160K)" or null when either side is unknown. */
export function formatContext(used: number | null | undefined, max: number | null | undefined): string | null {
  if (!isKnownNumber(used) || !isKnownNumber(max) || max <= 0) return null;
  const percent = Math.min(100, (used / max) * 100);
  return `${percent.toFixed(1)}% (${formatCompact(used)} / ${formatCompact(max)})`;
}

export function formatDuration(ms: number | null | undefined): string | null {
  if (!isKnownNumber(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${Math.round(seconds % 60)}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

/** Compact age of a stale observation: "2m", "3h", "5d". */
export function formatRelativeAge(asOf: string | undefined | null, now = Date.now()): string | null {
  if (!asOf) return null;
  const then = Date.parse(asOf);
  if (!Number.isFinite(then)) return null;
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** Local clock label for timeline rows; falls back to the raw value when unparsable. */
export function formatClock(timestamp: string): string {
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return timestamp;
  return new Date(parsed).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function clampPercent(percent: number): number {
  return Math.min(100, Math.max(0, percent));
}
