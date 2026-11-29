import { PathGuard } from './pathGuard.js';
import type { OpenReadOnlyFile } from './pathGuard.js';

/** Shared construction options for passive filesystem adapters (tests override homeDir/spies). */
export interface PassiveAdapterOptions {
  homeDir?: string;
  discoveryIntervalMs?: number;
  chunkBytes?: number;
  maxTailers?: number;
  openFn?: OpenReadOnlyFile;
}

export function createRootGuard(root: string, options: PassiveAdapterOptions): PathGuard {
  return new PathGuard({
    roots: [root],
    ...(options.openFn ? { openFn: options.openFn } : {}),
  });
}
