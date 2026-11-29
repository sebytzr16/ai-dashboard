import { lstat, open, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

/**
 * Read-only filesystem guard for passive adapters.
 *
 * Every file open must pass through this guard. Two independent checks apply:
 *  - a positive allowlist of roots (nothing outside `roots` is readable), and
 *  - a negative denylist for credential/keychain/token material.
 * Symlinks are rejected so a link inside an allowed root cannot escape it.
 *
 * The open function is injectable so tests can prove with a spy that denied
 * files are never opened.
 */

export type OpenReadOnlyFile = (filePath: string, flags: 'r') => Promise<FileHandle>;

export interface PathGuardOptions {
  roots: readonly string[];
  openFn?: OpenReadOnlyFile;
  statFn?: (filePath: string) => Promise<Stats>;
}

export class PathDeniedError extends Error {
  constructor(readonly filePath: string, readonly reason: string) {
    super(`Path denied (${reason}): ${filePath}`);
    this.name = 'PathDeniedError';
  }
}

const DENIED_BASENAMES: readonly RegExp[] = [
  /^auth\.json$/i,
  /^auth\.lock$/i,
  /^credentials(?:[.\-_].*)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /^\.env(?:[.\-_].*)?$/i,
  /^installation_id$/i,
  /^cap_sid$/i,
  /(?:^|[.\-_])(?:keychain|keytar)(?:$|[.\-_])/i,
  /(?:^|[.\-_])(?:token|tokens|secret|secrets|apikey|api-key|api_key|password|passwd)(?:$|[.\-_])/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/i,
  /\.(?:pfx|p12|jks|kdbx)$/i,
];

const DENIED_SEGMENTS: readonly RegExp[] = [
  /^\.ssh$/i,
  /^\.gnupg$/i,
  /^keychains$/i,
  /^credentials$/i,
  /^secrets$/i,
];

function isDeniedPath(absolutePath: string): string | null {
  const segments = absolutePath.split(/[\\/]+/).filter((segment) => segment.length > 0);
  const name = segments.at(-1) ?? '';
  for (const pattern of DENIED_BASENAMES) {
    if (pattern.test(name)) return 'denylisted file name';
  }
  for (const segment of segments) {
    for (const pattern of DENIED_SEGMENTS) {
      if (pattern.test(segment)) return 'denylisted path segment';
    }
  }
  return null;
}

function isWithin(root: string, candidate: string, caseInsensitive: boolean): boolean {
  const from = caseInsensitive ? root.toLowerCase() : root;
  const to = caseInsensitive ? candidate.toLowerCase() : candidate;
  const rel = relative(from, to);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export class PathGuard {
  private readonly roots: readonly string[];
  private readonly openFn: OpenReadOnlyFile;
  private readonly statFn: (filePath: string) => Promise<Stats>;
  private readonly caseInsensitive = process.platform === 'win32';

  constructor(options: PathGuardOptions) {
    if (options.roots.length === 0) throw new Error('PathGuard requires at least one allowlist root');
    this.roots = options.roots.map((root) => resolve(root));
    this.openFn = options.openFn ?? ((filePath, flags) => open(filePath, flags));
    this.statFn = options.statFn ?? ((filePath) => stat(filePath));
  }

  /** Resolves an absolute path that is inside an allowlist root and not denylisted. */
  resolve(filePath: string): string {
    const absolutePath = resolve(filePath);
    const allowed = this.roots.some((root) => isWithin(root, absolutePath, this.caseInsensitive));
    if (!allowed) throw new PathDeniedError(absolutePath, 'outside allowlist roots');
    const denied = isDeniedPath(absolutePath);
    if (denied) throw new PathDeniedError(absolutePath, denied);
    return absolutePath;
  }

  isAllowed(filePath: string): boolean {
    try {
      this.resolve(filePath);
      return true;
    } catch {
      return false;
    }
  }

  /** Validates a regular, non-symlink file and returns its absolute path. */
  async assertFile(filePath: string): Promise<string> {
    const absolutePath = this.resolve(filePath);
    const info = await lstat(absolutePath);
    if (info.isSymbolicLink()) throw new PathDeniedError(absolutePath, 'symbolic link');
    if (!info.isFile()) throw new PathDeniedError(absolutePath, 'not a regular file');
    return absolutePath;
  }

  /** Opens an allowed regular file read-only. This is the only file-open path. */
  async openReadOnly(filePath: string): Promise<FileHandle> {
    const absolutePath = await this.assertFile(filePath);
    return this.openFn(absolutePath, 'r');
  }

  /** Stats an allowed regular file. */
  async statFile(filePath: string): Promise<Stats> {
    const absolutePath = await this.assertFile(filePath);
    return this.statFn(absolutePath);
  }

  /** Stats an allowed path that may be a directory (no open happens here). */
  async statPath(filePath: string): Promise<Stats> {
    return this.statFn(this.resolve(filePath));
  }
}
