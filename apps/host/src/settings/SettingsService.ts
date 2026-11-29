import type { DashboardSettings, UpdateSettingsRequest } from '@aidash/contracts';

/** Validates and applies configuration changes transactionally. */
export class SettingsService {
  read(): DashboardSettings { throw new Error('not implemented'); }
  async update(_changes: UpdateSettingsRequest): Promise<DashboardSettings> { throw new Error('not implemented'); }
}
