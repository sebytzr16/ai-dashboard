import type { AdapterHealthPayload, HealthResponse, Id } from '@aidash/contracts';

export class DiagnosticsService {
  /** Record bounded, redacted diagnostics without raw exception messages or source paths. */
  reportAdapter(_adapterId: Id, _health: AdapterHealthPayload): void { throw new Error('not implemented'); }
  health(): HealthResponse { throw new Error('not implemented'); }
}
