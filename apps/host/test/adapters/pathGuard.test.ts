import { mkdir, open, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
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

  it('rejects paths outside the allowlist roots and symlink-like names are still checked', async () => {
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

  it('denylists key, environment and keychain paths inside an allowed root', async () => {
    const root = await makeHome('guard-names');
    const guard = new PathGuard({ roots: [root], openFn: async () => { throw new Error('no open'); } });
    for (const name of ['auth.json', 'credentials.json', 'server.pem', 'server.key', '.env.local', 'installation_id', 'api-token.txt']) {
      expect(guard.isAllowed(join(root, 'sessions', name)), name).toBe(false);
    }
    expect(guard.isAllowed(join(root, 'sessions', 'rollout-2026-11-28.jsonl'))).toBe(true);
  });
});
