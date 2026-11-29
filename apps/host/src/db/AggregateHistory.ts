import type { MetricRollup } from '@aidash/contracts';

/** Open node:sqlite lazily after consent. Only anonymized aggregate rows may enter this module. */
export class AggregateHistory {
  async retain(_workSessionId: string, _rollups: readonly MetricRollup[]): Promise<void> {
    throw new Error('not implemented');
  }

  async purge(_workSessionId: string): Promise<void> { throw new Error('not implemented'); }
}
