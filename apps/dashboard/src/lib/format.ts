function pad2(value: number): string {
  return value.toString().padStart(2, '0');
}

/**
 * One shared 24-hour clock label (HH:MM:SS in local time) for every screen.
 * Falls back to the raw value when it cannot be parsed, so a malformed
 * timestamp is never rendered as "Invalid Date".
 */
export function formatClock24h(timestamp: string): string {
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return timestamp;
  const date = new Date(parsed);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}
