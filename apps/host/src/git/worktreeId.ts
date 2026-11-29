import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

/**
 * Stable, non-reversible worktree identity shared by the Git watcher and source adapters.
 * Raw filesystem paths stay on the host; only this token may leave through client DTOs.
 */
export function worktreeIdFor(directory: string): string {
  const normalized = resolve(directory);
  const digest = createHash('sha256').update(normalized).digest('hex');
  return `wt:${digest.slice(0, 16)}`;
}
