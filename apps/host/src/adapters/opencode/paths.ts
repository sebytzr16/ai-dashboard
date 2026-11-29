import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface OpenCodePathOptions {
  /** Explicit database path from host configuration; never from a client request. */
  dbPath?: string;
  home?: string;
  appData?: string | null;
  /** Environment source for OPENCODE_DB; pass {} to ignore the process environment. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Known OpenCode database locations only. The home directory is never crawled.
 * A non-existent candidate is skipped without touching the surrounding folders.
 */
export function openCodeDatabaseCandidates(options: OpenCodePathOptions = {}): string[] {
  if (options.dbPath) return [options.dbPath];
  const env = options.env ?? process.env;
  const envPath = env.OPENCODE_DB;
  if (envPath) return [envPath];

  const home = options.home ?? homedir();
  const appData = options.appData === undefined ? process.env.APPDATA ?? null : options.appData;
  const candidates = [
    join(home, '.local', 'share', 'opencode', 'opencode.db'),
  ];
  if (appData) candidates.push(join(appData, 'opencode', 'opencode.db'));
  return candidates;
}

export interface ResolvedOpenCodeDatabase {
  path: string;
  lastModifiedAt: string | null;
}

/** Returns the first readable candidate, or null. Uses stat only; opens nothing here. */
export function resolveOpenCodeDatabase(options: OpenCodePathOptions = {}): ResolvedOpenCodeDatabase | null {
  for (const candidate of openCodeDatabaseCandidates(options)) {
    try {
      if (!existsSync(candidate)) continue;
      const stats = statSync(candidate);
      if (!stats.isFile()) continue;
      return { path: candidate, lastModifiedAt: new Date(stats.mtimeMs).toISOString() };
    } catch {
      continue;
    }
  }
  return null;
}
