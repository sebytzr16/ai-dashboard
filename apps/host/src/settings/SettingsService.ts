import { join } from 'node:path';
import {
  SettingsValidationError, defaultSettings, sanitizePersistedSettings, validateSettingsPatch,
} from './schema.js';
import type { HostSettings } from './schema.js';
import { listLanInterfaces, primaryLanAddress } from './LanInterfaces.js';
import type { LanInterface } from './LanInterfaces.js';
import { readJsonIfExists, resolveDataDir, writeJsonAtomic } from './storage.js';

export { listLanInterfaces, primaryLanAddress } from './LanInterfaces.js';
export type { LanInterface } from './LanInterfaces.js';

export interface SettingsChange {
  previous: HostSettings;
  current: HostSettings;
  changedKeys: readonly string[];
}

export type SettingsChangeListener = (change: SettingsChange) => void | Promise<void>;

export class LanUnavailableError extends Error {
  constructor() {
    super('No available LAN interface matches this setting. Connect to a network and select an available interface.');
  }
}

export class CaptureChangeError extends Error {
  constructor() {
    super('Could not change conversation capture because WorkSession cleanup failed. Retry the capture change.');
  }
}

/** Runtime-validated patch; the index signature lets new typed fields be added without a contract release. */
export type SettingsPatch = Partial<HostSettings> & Record<string, unknown>;

export interface SettingsServiceOptions {
  /** Override the private data directory (tests, portable installs). */
  dataDir?: string;
}

interface LanDiscovery {
  interfaces: readonly LanInterface[];
  automaticLanAddress: string | null;
}

const LAN_DISCOVERY_TTL_MS = 30_000;

/**
 * Validates and applies configuration changes transactionally. Updates are
 * serialized, written atomically to <dataDir>/settings.json and only then
 * committed in memory; failed writes leave both memory and disk unchanged.
 * Settings never contain secrets.
 */
export class SettingsService {
  readonly filePath: string;
  private current: HostSettings;
  private writeChain: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<SettingsChangeListener>();
  private readonly appliers = new Set<SettingsChangeListener>();
  private lanDiscovery: { expiresAt: number; value: Promise<LanDiscovery> } | undefined;

  constructor(options: SettingsServiceOptions = {}) {
    const dataDir = resolveDataDir(options.dataDir);
    this.filePath = join(dataDir, 'settings.json');
    this.current = SettingsService.load(this.filePath);
  }

  read(): HostSettings {
    return structuredClone(this.current);
  }

  discoverLan(): Promise<LanDiscovery> {
    if (this.lanDiscovery && Date.now() < this.lanDiscovery.expiresAt) return this.lanDiscovery.value;
    return this.refreshLanDiscovery();
  }

  private refreshLanDiscovery(): Promise<LanDiscovery> {
    const interfaces = listLanInterfaces();
    const value = primaryLanAddress(interfaces).then((automaticLanAddress) => ({ interfaces, automaticLanAddress }));
    // Share the in-flight lookup. The TTL starts when discovery finishes.
    const entry = { expiresAt: Infinity, value };
    this.lanDiscovery = entry;
    void value.then(() => {
      entry.expiresAt = Date.now() + LAN_DISCOVERY_TTL_MS;
    }, () => {
      if (this.lanDiscovery === entry) this.lanDiscovery = undefined;
    });
    return value;
  }

  /** Subscribers finish applying committed changes before update resolves. */
  onChange(listener: SettingsChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Apply required runtime changes before publishing a saved settings document. */
  onApply(listener: SettingsChangeListener): () => void {
    this.appliers.add(listener);
    return () => { this.appliers.delete(listener); };
  }

  async update(changes: SettingsPatch): Promise<HostSettings> {
    const patch = validateSettingsPatch(changes);
    if (Object.keys(patch).length === 0) return this.read();
    const run = this.writeChain.then(() => this.apply(patch));
    // Keep the chain usable after a rejected update without swallowing the error for callers.
    this.writeChain = run.then(() => undefined, () => undefined);
    return run;
  }

  private async apply(patch: Partial<HostSettings>): Promise<HostSettings> {
    const previous = this.current;
    const next = Object.assign(structuredClone(previous), patch);
    // A role patch names the tool it changes; omitted tools keep their saved role.
    if (patch.agentRoles !== undefined) {
      next.agentRoles = { ...previous.agentRoles, ...patch.agentRoles };
    }
    const changesLanChoice = patch.lanEnabled !== undefined || patch.lanInterface !== undefined;
    if (changesLanChoice || patch.port !== undefined) {
      const { interfaces, automaticLanAddress } = await this.refreshLanDiscovery();
      if (next.lanEnabled && changesLanChoice) {
        const available = next.lanInterface === null
          ? automaticLanAddress !== null
          : interfaces.some(({ address }) => address === next.lanInterface);
        if (!available) throw new LanUnavailableError();
      }
    }
    // The legacy contract fields mirror the canonical values.
    if (patch.notifications !== undefined && patch.alertSound === undefined) next.alertSound = next.notifications.sound;
    if (patch.alertSound !== undefined) next.notifications = { ...next.notifications, sound: patch.alertSound };
    const changedKeys = Object.keys(patch);
    const change: SettingsChange = { previous: structuredClone(previous), current: structuredClone(next), changedKeys };
    await writeJsonAtomic(this.filePath, next);
    try {
      for (const apply of this.appliers) await apply(change);
    } catch (error) {
      await writeJsonAtomic(this.filePath, previous);
      throw error;
    }
    this.current = next;
    for (const listener of this.listeners) {
      try {
        await listener(change);
      } catch (error) {
        // A faulty subscriber must not roll back a persisted, valid update.
        console.error('Settings change listener failed:', error instanceof Error ? error.message : 'unknown error');
      }
    }
    return structuredClone(next);
  }

  private static load(path: string): HostSettings {
    try {
      const raw = readJsonIfExists(path);
      if (raw === undefined) return defaultSettings();
      return sanitizePersistedSettings(raw);
    } catch (error) {
      if (error instanceof SettingsValidationError) return defaultSettings();
      console.warn('AI Dashboard settings file is unreadable; falling back to defaults');
      return defaultSettings();
    }
  }
}
