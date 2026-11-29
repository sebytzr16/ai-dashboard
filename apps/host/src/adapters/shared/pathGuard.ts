import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type { BigIntStats, Dirent, Stats } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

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
type CheckAccess = () => void;

export interface PathGuardOptions {
  roots: readonly string[];
  openFn?: OpenReadOnlyFile;
  statFn?: (filePath: string) => Promise<Stats>;
}

export interface DirectoryPage {
  children: readonly string[];
  /** True when the raw allowance was consumed before observing end of directory. */
  truncated: boolean;
}

export interface DirectoryCursor {
  read(maxEntries: number): Promise<DirectoryPage>;
  close(): Promise<void>;
}

function assertEntryLimit(maxEntries: number): void {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new RangeError('Invalid directory entry limit');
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

// Nonblocking open prevents a concurrent replacement with a FIFO from hanging the guard.
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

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

interface CheckedPath {
  realRoot: string;
  rootInfo: BigIntStats;
  realPath: string;
  info: BigIntStats;
}

function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

export class PathGuard {
  private readonly roots: readonly string[];
  private readonly openFn: OpenReadOnlyFile | undefined;
  private readonly statFn: (filePath: string) => Promise<Stats>;
  private readonly caseInsensitive = process.platform === 'win32';

  constructor(options: PathGuardOptions) {
    if (options.roots.length === 0) throw new Error('PathGuard requires at least one allowlist root');
    this.roots = options.roots.map((root) => resolve(root)).sort((a, b) => a.length - b.length);
    this.openFn = options.openFn;
    this.statFn = options.statFn ?? ((filePath) => lstat(filePath));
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

  private async checkPath(absolutePath: string, checkAccess?: CheckAccess): Promise<CheckedPath> {
    // Start at the outermost matching root so overlapping roots cannot hide a link.
    const root = this.roots.find((entry) => isWithin(entry, absolutePath, this.caseInsensitive));
    if (root === undefined) throw new PathDeniedError(absolutePath, 'outside allowlist roots');

    const suffix = relative(root, absolutePath);
    const segments = suffix === '' ? [] : suffix.split(sep);
    let current = root;
    checkAccess?.();
    const rootInfo = await lstat(root, { bigint: true });
    if (rootInfo.isSymbolicLink()) throw new PathDeniedError(root, 'symbolic link or junction');
    checkAccess?.();
    const realRoot = await realpath(root);
    checkAccess?.();
    const expectedRoot = this.caseInsensitive ? root : join(await realpath(dirname(root)), basename(root));
    if (this.caseInsensitive ? realRoot.toLowerCase() !== expectedRoot.toLowerCase() : realRoot !== expectedRoot) {
      throw new PathDeniedError(root, 'path resolves through a link or junction');
    }

    let info = rootInfo;
    let realPath = realRoot;
    for (const segment of segments) {
      if (!info.isDirectory()) throw new PathDeniedError(current, 'not a directory');
      current = join(current, segment);
      checkAccess?.();
      info = await lstat(current, { bigint: true });
      if (info.isSymbolicLink()) throw new PathDeniedError(current, 'symbolic link or junction');
      if (this.caseInsensitive) {
        checkAccess?.();
        realPath = await realpath(current);
        if (realPath.toLowerCase() !== current.toLowerCase()) {
          throw new PathDeniedError(current, 'path resolves through a link or junction');
        }
      }
    }
    if (!this.caseInsensitive && segments.length > 0) {
      checkAccess?.();
      realPath = await realpath(absolutePath);
    }

    // Canonical paths must agree component by component, including on case-sensitive
    // Windows directories. Native realpath supplies the on-disk casing for the root.
    const rootPrefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
    if ((realPath !== realRoot && !realPath.startsWith(rootPrefix)) ||
        (!this.caseInsensitive && realPath !== resolve(realRoot, suffix))) {
      throw new PathDeniedError(absolutePath, 'resolved path escapes its allowlist or follows a link');
    }
    const denied = isDeniedPath(realPath);
    if (denied) throw new PathDeniedError(absolutePath, denied);
    return { realRoot, rootInfo, realPath, info };
  }

  private async checkFile(absolutePath: string, checkAccess?: CheckAccess): Promise<CheckedPath> {
    const checked = await this.checkPath(absolutePath, checkAccess);
    if (!checked.info.isFile()) throw new PathDeniedError(absolutePath, 'not a regular file');
    return checked;
  }

  private async recheckPath(absolutePath: string, before: CheckedPath, checkAccess?: CheckAccess): Promise<void> {
    const after = await this.checkPath(absolutePath, checkAccess);
    if (after.realRoot !== before.realRoot || after.realPath !== before.realPath ||
        !sameIdentity(before.rootInfo, after.rootInfo) || !sameIdentity(before.info, after.info)) {
      throw new PathDeniedError(absolutePath, 'path changed during access');
    }
  }

  /** Validates a regular, non-symlink file and returns its absolute path. */
  async assertFile(filePath: string, checkAccess?: CheckAccess): Promise<string> {
    const absolutePath = this.resolve(filePath);
    await this.checkFile(absolutePath, checkAccess);
    return absolutePath;
  }

  /** Opens an allowed regular file read-only. This is the only file-open path. */
  async openReadOnly(filePath: string, checkAccess?: CheckAccess): Promise<FileHandle> {
    const absolutePath = this.resolve(filePath);
    const before = await this.checkFile(absolutePath, checkAccess);
    checkAccess?.();
    const handle = await (this.openFn ? this.openFn(absolutePath, 'r') : open(absolutePath, READ_FLAGS));
    try {
      checkAccess?.();
      const info = await handle.stat({ bigint: true });
      if (!info.isFile() || !sameIdentity(info, before.info)) {
        throw new PathDeniedError(absolutePath, 'opened file differs from the validated file');
      }
      await this.recheckPath(absolutePath, before, checkAccess);
      checkAccess?.();
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  /** Stats an allowed regular file. */
  async statFile(filePath: string, checkAccess?: CheckAccess): Promise<Stats> {
    const absolutePath = await this.assertFile(filePath, checkAccess);
    checkAccess?.();
    return this.statFn(absolutePath);
  }

  /** Stats an allowed path that may be a directory (no open happens here). */
  async statPath(filePath: string, checkAccess?: CheckAccess): Promise<Stats> {
    const absolutePath = this.resolve(filePath);
    await this.checkPath(absolutePath, checkAccess);
    checkAccess?.();
    return this.statFn(absolutePath);
  }

  /** Lists allowed immediate children, scanning at most maxEntries raw directory entries. */
  async listDirectory(directoryPath: string, maxEntries = 1024, checkAccess?: CheckAccess): Promise<readonly string[]> {
    return (await this.listDirectoryPage(directoryPath, maxEntries, checkAccess)).children;
  }

  async listDirectoryPage(directoryPath: string, maxEntries = 1024, checkAccess?: CheckAccess): Promise<DirectoryPage> {
    const cursor = await this.openDirectoryCursor(directoryPath, maxEntries, checkAccess);
    try {
      return await cursor.read(maxEntries);
    } finally {
      await cursor.close();
    }
  }

  /** Opens one guarded scan whose successive reads each have their own raw-entry allowance. */
  async openDirectoryCursor(directoryPath: string, maxEntries: number, checkAccess?: CheckAccess): Promise<DirectoryCursor> {
    assertEntryLimit(maxEntries);
    const absolutePath = this.resolve(directoryPath);
    const before = await this.checkPath(absolutePath, checkAccess);
    if (!before.info.isDirectory()) throw new PathDeniedError(absolutePath, 'not a directory');

    checkAccess?.();
    const directory = await opendir(absolutePath, { bufferSize: Math.min(maxEntries, 32) });
    let closing: Promise<void> | undefined;
    /** A raw entry read one place ahead to tell "more to come" from "ended at the limit". */
    let peeked: Dirent | null = null;
    return {
      read: async (limit) => {
        assertEntryLimit(limit);
        if (limit > maxEntries) throw new RangeError('Directory page exceeds cursor limit');
        await this.recheckPath(absolutePath, before, checkAccess);
        const children: string[] = [];
        let scanned = 0;
        let exhausted = false;
        while (scanned < limit) {
          checkAccess?.();
          let entry = peeked;
          peeked = null;
          if (entry === null) entry = await directory.read();
          if (entry === null) {
            exhausted = true;
            break;
          }
          scanned += 1;
          if (!entry.isFile() && !entry.isDirectory()) continue;
          const child = join(absolutePath, entry.name);
          try {
            const { info } = await this.checkPath(this.resolve(child), checkAccess);
            if (info.isFile() || info.isDirectory()) children.push(child);
          } catch (error) {
            if (!(error instanceof PathDeniedError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
        if (!exhausted) {
          // One raw entry past the allowance distinguishes a directory that ends
          // exactly at the limit from one that has more: only the latter is truncated.
          checkAccess?.();
          const next = await directory.read();
          if (next === null) exhausted = true;
          else peeked = next;
        }
        await this.recheckPath(absolutePath, before, checkAccess);
        return { children, truncated: !exhausted };
      },
      close: () => closing ??= directory.close(),
    };
  }
}
