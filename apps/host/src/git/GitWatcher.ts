import type { AdapterEvent, Project } from '@aidash/contracts';

export class GitWatcher {
  /** Inspect approved repositories with debounced, read-only observations and bounded command timeouts. */
  async start(
    _workSessionId: string,
    _projects: readonly Project[],
    _emit: (event: AdapterEvent<'git.changed'>) => void,
    _signal: AbortSignal,
  ): Promise<() => void> {
    throw new Error('not implemented');
  }
}
