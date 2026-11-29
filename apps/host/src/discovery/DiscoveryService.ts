import type { AdapterDetection, Id } from '@aidash/contracts';

export class DiscoveryService {
  /** Probe only approved local locations with bounded time and I/O. */
  async detect(_signal: AbortSignal): Promise<Readonly<Record<Id, AdapterDetection>>> {
    throw new Error('not implemented');
  }
}
