import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

export interface LinkProbe {
  lstat(path: string): { isSymbolicLink(): boolean };
  realpath(path: string): string;
}

const DEFAULT_PROBE: LinkProbe = {
  lstat: (path) => lstatSync(path),
  realpath: (path) => realpathSync(path),
};

/**
 * True when a directory entry must not be followed: a symlink, a Windows
 * junction (reported through realpath), or an entry that cannot be inspected.
 */
export function isLinkedDirectory(
  dirPath: string,
  probe: LinkProbe = DEFAULT_PROBE,
  platform: NodeJS.Platform = process.platform,
): boolean {
  let info: { isSymbolicLink(): boolean };
  try {
    info = probe.lstat(dirPath);
  } catch {
    return true;
  }
  if (info.isSymbolicLink()) return true;
  if (platform !== 'win32') return false;
  try {
    // A junction can resolve elsewhere while lstat still reports a directory.
    const actual = resolve(probe.realpath(dirPath)).toLowerCase();
    const joined = resolve(dirPath).toLowerCase();
    return actual !== joined;
  } catch {
    return true;
  }
}
