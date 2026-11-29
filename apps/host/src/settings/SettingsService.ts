import { join } from 'node:path';
import {
  SettingsValidationError, defaultSettings, sanitizePersistedSettings, validateSettingsPatch,
} from './schema.js';
import type { HostSettings } from './schema.js';
import { listLanInterfaces } from './LanInterfaces.js';
import { readJsonIfExists, resolveDataDir, writeJsonAtomic } from './storage.js';

export { listLanInterfaces, primaryLanAddress } from './LanInterfaces.js';
export type { LanInterface } from './LanInterfaces.js';

export interface SettingsChange {
  previous: HostSettings;
  current: HostSettings;
  changedKeys: readonly string[];
}

export type SettingsChangeListener = (change: SettingsChange) => void;

export class LanUnavailableError extends Error {
  constructor() {
    super('No available LAN interface matches this setting. Connect to a network and select an available interface.');
  }
}

/** Runtime-validated patch; the index signature lets new typed fields be added without a contract release. */
export type SettingsPatch = Partial<HostSettings> & Record<string, unknown>;

export interface SettingsServiceOptions {
  /** Override the private data directory (tests, portable installs). */
  dataDir?: string;
}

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

  constructor(options: SettingsServiceOptions = {}) {
    const dataDir = resolveDataDir(options.dataDir);
    this.filePath = join(dataDir, 'settings.json');
    this.current = SettingsService.load(this.filePath);
  }

  read(): HostSettings {
    return structuredClone(this.current);
  }

  /** Subscribe to committed changes; returns an unsubscribe function. */
  onChange(listener: SettingsChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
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
    if (next.lanEnabled && (patch.lanEnabled !== undefined || patch.lanInterface !== undefined) &&
        !listLanInterfaces().some(({ address }) => next.lanInterface === null || address === next.lanInterface)) {
      throw new LanUnavailableError();
    }
    // The legacy contract fields mirror the canonical values.
    if (patch.notifications !== undefined && patch.alertSound === undefined) next.alertSound = next.notifications.sound;
    if (patch.alertSound !== undefined) next.notifications = { ...next.notifications, sound: patch.alertSound };
    await writeJsonAtomic(this.filePath, next);
    this.current = next;
    const changedKeys = Object.keys(patch);
    const change: SettingsChange = { previous: structuredClone(previous), current: structuredClone(next), changedKeys };
    for (const listener of this.listeners) {
      try {
        listener(change);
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
