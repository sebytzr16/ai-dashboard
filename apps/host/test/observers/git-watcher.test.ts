import { execFileSync } from 'node:child_process';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import type { AdapterEvent, Project } from '@aidash/contracts';
import { GitWatcher } from '../../src/git/GitWatcher.js';

const runGitSync = (args: string[], cwd: string): void => {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
};

function createRepository(): string {
  const directory = mkdtempSync(join(tmpdir(), 'aidash-git-'));
  runGitSync(['init'], directory);
  runGitSync(['config', 'user.email', 'test@example.com'], directory);
  runGitSync(['config', 'user.name', 'Test'], directory);
  writeFileSync(join(directory, 'file.txt'), 'first\n');
  runGitSync(['add', '-A'], directory);
  runGitSync(['commit', '-m', 'initial'], directory);
  runGitSync(['branch', '-M', 'main'], directory);
  return directory;
}

function project(rootPath: string): Project {
  return { id: 'project-1', name: 'Fixture', rootPath, provenance: { quality: 'exact', method: 'reported' } };
}

async function waitFor(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for git event');
    await delay(20);
  }
}

describe('GitWatcher', () => {
  it('observes read-only status without touching .git/index and coalesces bursts', async () => {
    const repository = createRepository();
    const index = join(repository, '.git', 'index');
    const indexBefore = statSync(index).mtimeMs;

    const watcher = new GitWatcher({ minIntervalMs: 50, tickMs: 10, maxConcurrent: 2, timeoutMs: 5_000 });
    const controller = new AbortController();
    const events: AdapterEvent<'git.changed'>[] = [];
    const stop = await watcher.start('ws1', [project(repository)], (event) => events.push(event), controller.signal);

    await waitFor(() => events.length >= 1);
    expect(events[0]?.payload).toMatchObject({ branch: 'main', dirty: false, changedFiles: 0 });

    const startedAt = Date.now();
    writeFileSync(join(repository, 'file.txt'), 'second\nthird\n');
    await waitFor(() => events.some((event) => event.payload.dirty && (event.payload.changedFiles ?? 0) >= 1));

    const dirty = events.find((event) => event.payload.dirty);
    expect(dirty?.payload).toMatchObject({ changedFiles: 1, insertions: 2, deletions: 1 });
    expect(dirty?.quality).toBe('derived');
    expect(dirty?.payload.attribution).toMatchObject({ quality: 'unavailable' });

    await delay(200);
    const elapsed = Date.now() - startedAt;
    const stats = watcher.stats();
    expect(stats.statusRuns).toBeLessThanOrEqual(Math.ceil(elapsed / 50) + 4);
    expect(stats.failures).toBe(0);

    stop();
    controller.abort();
    expect(statSync(index).mtimeMs).toBe(indexBefore);
  }, 20_000);

  it('ignores relative or nonexistent project roots', async () => {
    const watcher = new GitWatcher({ minIntervalMs: 20, tickMs: 10 });
    const controller = new AbortController();
    const events: AdapterEvent<'git.changed'>[] = [];
    const stop = await watcher.start('ws1', [
      project('relative/path'),
      project(join(mkdtempSync(join(tmpdir(), 'aidash-missing-')), 'missing')),
    ], (event) => events.push(event), controller.signal);
    await delay(100);
    stop();
    controller.abort();
    expect(events).toHaveLength(0);
    expect(watcher.stats().statusRuns).toBe(0);
  });
});
