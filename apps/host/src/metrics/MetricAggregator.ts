import type { MetricRollup, MetricSample, NormalizedEvent } from '@aidash/contracts';

export class MetricAggregator {
  /** Reconcile cumulative/delta updates and parent/child coverage before producing rollups. */
  apply(_event: NormalizedEvent): void { throw new Error('not implemented'); }
  read(): { rollups: readonly MetricRollup[]; samples: readonly MetricSample[] } { throw new Error('not implemented'); }
  purge(_workSessionId: string): void { throw new Error('not implemented'); }
}
