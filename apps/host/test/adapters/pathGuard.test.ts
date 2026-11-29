import { mkdir, mkdtemp, open, rename, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PathDeniedError, PathGuard } from '../../src/adapters/shared/pathGuard.js';
import { cleanupTempDirs, makeHome } from './support.js';

afterAll(cleanupTempDirs);

describe('PathGuard', () => {
  it('T3 never opens a denylisted credential file and reports the denial', async () => {
    const root = await makeHome('guard');
    const sessionFile = join(root, 'sessions', 'rollout-synthetic.jsonl');
    const authFile = join(root, 'sessions', 'auth.json');
    await mkdir(join(root, 'sessions'), { recursive: true });
    await writeFile(sessionFile, '{}\n', 'utf8');
    await writeFile(authFile, '{"token":"never-read"}\n', 'utf8');

    const opened: string[] = [];
    const openFn = async (filePath: string, flags: 'r'): Promise<FileHandle> => {
      opened.push(filePath);
      return open(filePath, flags);
    };
    const guard = new PathGuard({ roots: [root], openFn });

    const handle = await guard.openReadOnly(sessionFile);
    await handle.close();
    expect(opened).toEqual([sessionFile]);

    await expect(guard.openReadOnly(authFile)).rejects.toBeInstanceOf(PathDeniedError);
    expect(opened).toEqual([sessionFile]);
    expect(guard.isAllowed(authFile)).toBe(false);
  });

  it('rejects paths outside the allowlist before opening', async () => {
    const root = await makeHome('guard-root');
    const outside = await makeHome('guard-outside');
    const outsideFile = join(outside, 'session.jsonl');
    await writeFile(outsideFile, '{}\n', 'utf8');

    const openFn = vi.fn(async (_filePath: string, _flags: 'r'): Promise<FileHandle> => {
      throw new Error('must not be called');
    });
    const guard = new PathGuard({ roots: [root], openFn });

    await expect(guard.openReadOnly(outsideFile)).rejects.toBeInstanceOf(PathDeniedError);
    expect(openFn).not.toHaveBeenCalled();
  });

  it('rejects linked roots and intermediate directories and skips them during enumeration', async ({ skip }) => {
    const fixture = await mkdtemp(join(tmpdir(), 'aidash-guard-links-'));
    const root = join(fixture, 'root');
    const target = join(fixture, 'target');
    const targetFile = join(target, 'session.jsonl');
    const link = join(root, 'linked');
    const allowed = join(root, 'allowed.jsonl');
    const denied = join(root, 'auth.json');
    let linked = false;
    try {
      await mkdir(root);
      await mkdir(target);
      await writeFile(targetFile, '{}\n');
      await writeFile(allowed, '{}\n');
      await writeFile(denied, '{}\n');
      try {
        await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
        linked = true;
      } catch (error) {
        if (!['EACCES', 'EPERM', 'ENOSYS', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        skip();
        return;
      }

      const openFn = vi.fn(open);
      const guard = new PathGuard({ roots: [root], openFn });
      const linkedFile = join(link, 'session.jsonl');
      const linkedRoot = new PathGuard({ roots: [link], openFn });
      await expect(linkedRoot.openReadOnly(linkedFile)).rejects.toBeInstanceOf(PathDeniedError);
      await expect(guard.openReadOnly(linkedFile)).rejects.toBeInstanceOf(PathDeniedError);
      await expect(guard.statPath(link)).rejects.toBeInstanceOf(PathDeniedError);
      await expect(guard.listDirectory(link)).rejects.toBeInstanceOf(PathDeniedError);
      expect(openFn).not.toHaveBeenCalled();
      await expect(guard.listDirectory(root)).resolves.toEqual([allowed]);
    } finally {
      if (linked) await unlink(link);
      for (const file of [allowed, denied, targetFile]) await unlink(file);
      for (const directory of [root, target, fixture]) await rmdir(directory);
    }
  });

  it('bounds enumeration and returns only immediate children', async () => {
    const root = await makeHome('guard-list');
    const nested = join(root, 'sessions');
    const file = join(root, 'session.jsonl');
    await mkdir(nested);
    await writeFile(join(nested, 'nested.jsonl'), '{}\n');
    await writeFile(file, '{}\n');

    const guard = new PathGuard({ roots: [root] });
    expect(await guard.listDirectory(root, 1)).toHaveLength(1);
    expect((await guard.listDirectory(root)).slice().sort()).toEqual([file, nested].sort());
    await expect(guard.listDirectory(root, Infinity)).rejects.toBeInstanceOf(RangeError);
  });

  it('closes the handle if it refers to a different file than the validated path', async () => {
    const fixture = await makeHome('guard-fd');
    const root = join(fixture, 'root');
    const requested = join(root, 'session.jsonl');
    const outside = join(fixture, 'outside.jsonl');
    await mkdir(root);
    await writeFile(requested, '{}\n');
    await writeFile(outside, '{}\n');

    const handle = await open(outside, 'r');
    const guard = new PathGuard({ roots: [root], openFn: async () => handle });
    try {
      await expect(guard.openReadOnly(requested)).rejects.toThrow('opened file differs');
      expect(handle.fd).toBe(-1);
    } finally {
      await handle.close();
    }
  });

  it('closes the validated handle if its path changes during open', async () => {
    const root = await makeHome('guard-swap');
    const requested = join(root, 'session.jsonl');
    const original = join(root, 'original.jsonl');
    await writeFile(requested, '{}\n');

    const handle = await open(requested, 'r');
    const guard = new PathGuard({ roots: [root], openFn: async () => {
      await rename(requested, original);
      await writeFile(requested, '{}\n');
      return handle;
    } });
    try {
      await expect(guard.openReadOnly(requested)).rejects.toThrow('path changed during access');
      expect(handle.fd).toBe(-1);
    } finally {
      await handle.close();
    }
  });

  it('denylists key, environment and keychain paths inside an allowed root', async () => {
    const root = await makeHome('guard-names');
    const guard = new PathGuard({ roots: [root], openFn: async () => { throw new Error('no open'); } });
    for (const name of ['auth.json', 'credentials.json', 'server.pem', 'server.key', '.env.local', 'installation_id', 'api-token.txt']) {
      expect(guard.isAllowed(join(root, 'sessions', name)), name).toBe(false);
    }
    expect(guard.isAllowed(join(root, 'sessions', 'rollout-2026-11-28.jsonl'))).toBe(true);
  });
});
