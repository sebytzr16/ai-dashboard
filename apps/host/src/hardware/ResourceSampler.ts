import type { AdapterEvent } from '@aidash/contracts';

export class ResourceSampler {
  /** Opt-in bounded sampling. Unattributed GPU data stays at host scope. */
  async start(
    _workSessionId: string,
    _emit: (event: AdapterEvent<'process.resource'>) => void,
    _signal: AbortSignal,
  ): Promise<() => void> {
    throw new Error('not implemented');
  }
}
