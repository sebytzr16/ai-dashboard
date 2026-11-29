import { LineChart } from '../../components/charts/LineChart';
import type { SpeedSeries } from './helpers';
import { RateLegend } from './parts';

export interface SpeedSeriesPanelProps {
  series: readonly SpeedSeries[];
  foldedCount: number;
}

/** One compact uPlot per agent; extra agents are folded into the "Others" series. */
export function SpeedSeriesPanel({ series, foldedCount }: SpeedSeriesPanelProps) {
  if (series.length === 0) {
    return (
      <div className="chart-empty" role="status">
        No throughput samples yet.
      </div>
    );
  }
  return (
    <>
      <div className="perf-series-grid">
        {series.map((entry) => (
          <div className="perf-series" key={entry.id}>
            <RateLegend label={entry.label} latest={entry.latest} />
            <LineChart
              points={entry.points}
              label={`${entry.label} tokens per second, last 10 minutes`}
              height={104}
              tone={entry.tone}
              unit="t/s"
            />
          </div>
        ))}
      </div>
      {foldedCount > 0 ? (
        <p className="xs muted">
          {`${foldedCount} more agent${foldedCount === 1 ? '' : 's'} folded into Others.`}
        </p>
      ) : null}
    </>
  );
}
