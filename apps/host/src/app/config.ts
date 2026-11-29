import type { MockScenario } from '../mock/MockSource.js';

export interface AppConfig {
  /** Only a single loopback listener is available until LAN pairing is implemented. */
  bindAddress?: string;
  port?: number;
  allowedOrigins?: readonly string[];
  staticRoot?: string;
  demoScenario?: MockScenario;
}

export const DEFAULT_BIND_ADDRESS = '127.0.0.1';
export const DEFAULT_PORT = 4317;
