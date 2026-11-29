import type { DashboardSettings, NormalizedEvent, Alert } from '@aidash/contracts';

export class AlertEngine {
  /** Apply suppression and avoid inferring failure from silence. */
  evaluate(_event: NormalizedEvent, _settings: DashboardSettings): readonly Alert[] {
    throw new Error('not implemented');
  }

  purge(_workSessionId: string): void { throw new Error('not implemented'); }
}
