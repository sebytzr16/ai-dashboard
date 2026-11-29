export type ChartTone = 'iris' | 'cyan' | 'mint' | 'amber' | 'coral';

export const CHART_COLORS: Readonly<Record<ChartTone, string>> = {
  iris: '#9e6aff',
  cyan: '#30c9ef',
  mint: '#41d9a3',
  amber: '#f5b85c',
  coral: '#fb6b7c',
};

export const CHART_FILLS: Readonly<Record<ChartTone, string>> = {
  iris: 'rgba(158, 106, 255, .16)',
  cyan: 'rgba(48, 201, 239, .16)',
  mint: 'rgba(65, 217, 163, .16)',
  amber: 'rgba(245, 184, 92, .16)',
  coral: 'rgba(251, 107, 124, .16)',
};

export function lastValue(values: readonly (number | null)[]): number | null {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const value = values[index];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}
