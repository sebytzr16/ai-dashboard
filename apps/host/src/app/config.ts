import type { DashboardSettings } from '@aidash/contracts';
import type { MockScenario } from '../mock/MockSource.js';
import { isLanAddress, listLanInterfaces, primaryLanAddress } from '../settings/LanInterfaces.js';
import type { SettingsService } from '../settings/SettingsService.js';

export type AppMode = 'demo' | 'live';

export interface AppConfig {
  /**
   * Optional extra listener address. LAN binding is normally driven by settings;
   * wildcard addresses (0.0.0.0 / ::) are always rejected.
   */
  bindAddress?: string | null;
  port?: number;
  allowedOrigins?: readonly string[];
  dev?: boolean;
  staticRoot?: string;
  demoScenario?: MockScenario;
  /** Demo starts the synthetic source only; live starts the real adapter registry. Defaults to AIDASH_MODE or 'live'. */
  mode?: AppMode;
  /** Private data directory for settings and device identities. */
  dataDir?: string;
  /** Shared settings instance (used by the listener to resolve the LAN interface). */
  settings?: SettingsService;
  /** Opt-in anonymous aggregate retention. Default off. */
  aggregateHistory?: boolean;
  /** SQLite location for aggregate history; ignored unless aggregateHistory is true. */
  dbPath?: string;
  /** Age after which a measured value is labelled stale. */
  stalenessMs?: number;
  /** Silence before a known-running agent is flagged as possibly stalled. */
  stallMs?: number;
}

/** Env value wins only for the exact literal `demo`; everything else is live. */
export function resolveMode(value: string | undefined = process.env.AIDASH_MODE): AppMode {
  return value?.trim().toLowerCase() === 'demo' ? 'demo' : 'live';
}

export const DEFAULT_BIND_ADDRESS = '127.0.0.1';
export const DEFAULT_PORT = 4317;

export async function resolveLanAddress(settings: DashboardSettings, override?: string | null): Promise<string | null> {
  if (override === undefined && !settings.lanEnabled) return null;
  const address = override === undefined ? settings.lanInterface ?? await primaryLanAddress() : override;
  if (address !== null && !isLanAddress(address)) {
    throw new Error('The LAN listener requires a private interface address');
  }
  if (override === undefined && settings.lanInterface !== null && address !== null &&
      !listLanInterfaces().some((entry) => entry.address === address)) {
    return null;
  }
  return address;
}
