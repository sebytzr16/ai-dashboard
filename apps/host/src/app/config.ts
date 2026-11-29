import type { MockScenario } from '../mock/MockSource.js';

export interface AppConfig {
  /** Only a single loopback listener is available until LAN pairing is implemented. */
  bindAddress?: string;
  port?: number;
  allowedOrigins?: readonly string[];
  staticRoot?: string;
  demoScenario?: MockScenario;
  /** Demo mode starts the synthetic source; live mode waits for the W8 adapter registry. */
  mode?: 'demo' | 'live';
  /** Opt-in anonymous aggregate retention. Default off. */
  aggregateHistory?: boolean;
  /** SQLite location for aggregate history; ignored unless aggregateHistory is true. */
  dbPath?: string;
  /** Age after which a measured value is labelled stale. */
  stalenessMs?: number;
  /** Silence before a known-running agent is flagged as possibly stalled. */
  stallMs?: number;
}

export const DEFAULT_BIND_ADDRESS = '127.0.0.1';
export const DEFAULT_PORT = 4317;
