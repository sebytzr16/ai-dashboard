import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AdapterDetection, Id, Timestamp } from '@aidash/contracts';
import { openCodeDatabaseCandidates } from '../adapters/opencode/paths.js';
import type { OpenCodePathOptions } from '../adapters/opencode/paths.js';

export type DiscoveryPathOptions = Pick<OpenCodePathOptions, 'home' | 'appData' | 'env'>;

export interface DiscoveryProbeResult {
  exists: boolean;
  lastModifiedAt: Timestamp | null;
}

/** Injected filesystem seam: the service must never touch a path outside its known list. */
export type DiscoveryProbe = (path: string, kind: DiscoveryEntry['kind']) => DiscoveryProbeResult;

export interface DiscoveryEntry {
  integrationId: Id;
  found: boolean;
  lastSeen: Timestamp | null;
  kind: 'directory' | 'database';
  reason?: string;
}

export const DISCOVERY_INTEGRATION_NAMES: Readonly<Record<Id, string>> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  dsh: 'DeepSeek Harness',
};

interface KnownLocation {
  integrationId: Id;
  path: string;
  kind: 'directory' | 'database';
}

function defaultProbe(path: string, kind: DiscoveryEntry['kind']): DiscoveryProbeResult {
  try {
    const stats = statSync(path);
    const exists = kind === 'database' ? stats.isFile() : stats.isDirectory();
    return { exists, lastModifiedAt: exists ? new Date(stats.mtimeMs).toISOString() : null };
  } catch {
    return { exists: false, lastModifiedAt: null };
  }
}

/** Probe only approved local locations with bounded time and I/O. */
export class DiscoveryService {
  private readonly home: string;
  private readonly appData: string | null;
  private readonly env: NodeJS.ProcessEnv;
  private readonly probe: DiscoveryProbe;

  constructor(options: DiscoveryPathOptions = {}, probe: DiscoveryProbe = defaultProbe) {
    this.home = options.home ?? homedir();
    this.appData = options.appData === undefined ? process.env.APPDATA ?? null : options.appData;
    this.env = options.env ?? process.env;
    this.probe = probe;
  }

  async detect(signal: AbortSignal): Promise<Readonly<Record<Id, AdapterDetection>>> {
    const entries = await this.detectDetailed(signal);
    const result: Record<Id, AdapterDetection> = {};
    for (const entry of entries) {
      result[entry.integrationId] = {
        detected: entry.found,
        sourceVersion: null,
        permissionRequired: false,
        ...(entry.found ? {} : { reason: 'Source not found' }),
      };
    }
    return result;
  }

  /** Extended, host-side view. Absolute paths are never part of this result. */
  async detectDetailed(signal: AbortSignal): Promise<readonly DiscoveryEntry[]> {
    const locations = this.knownLocations();
    const entries = new Map<Id, DiscoveryEntry>();
    for (const location of locations) {
      if (signal.aborted) break;
      const existing = entries.get(location.integrationId);
      if (existing?.found) continue;
      const probed = this.probe(location.path, location.kind);
      if (!probed.exists) {
        if (!existing) {
          entries.set(location.integrationId, {
            integrationId: location.integrationId,
            found: false,
            lastSeen: null,
            kind: location.kind,
            reason: 'Source not found',
          });
        }
        continue;
      }
      entries.set(location.integrationId, {
        integrationId: location.integrationId,
        found: true,
        lastSeen: probed.lastModifiedAt,
        kind: location.kind,
      });
    }
    return [...entries.values()];
  }

  private knownLocations(): readonly KnownLocation[] {
    const locations: KnownLocation[] = [
      { integrationId: 'claude', path: join(this.home, '.claude', 'projects'), kind: 'directory' },
      { integrationId: 'codex', path: join(this.home, '.codex', 'sessions'), kind: 'directory' },
      { integrationId: 'dsh', path: join(this.home, '.dsh', 'sessions'), kind: 'directory' },
    ];
    for (const candidate of openCodeDatabaseCandidates({ home: this.home, appData: this.appData, env: this.env })) {
      locations.push({ integrationId: 'opencode', path: candidate, kind: 'database' });
    }
    return locations;
  }
}
