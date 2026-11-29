import { LineChart } from '../../components/charts/LineChart';
import type { MetricPoint } from '../../store/metrics';

export interface AgentTrendProps {
  points: readonly MetricPoint[];
  label: string;
}

/** uPlot trend for the selected agent's tokens/s over the last 10 minutes. */
export function AgentTrend({ points, label }: AgentTrendProps) {
  return (
    <LineChart
      points={points}
      label={label}
      height={112}
      tone="iris"
      unit="t/s"
    />
  );
}
