import { homedir } from 'node:os';
import { join } from 'node:path';

export interface CopilotPathOptions {
  /** Home directory override; defaults to the OS home directory. */
  home?: string;
  /** Accepted for the shared adapter-path helper signature; Copilot has no AppData layout. */
  appData?: string | null;
  /** Environment source for COPILOT_HOME; pass {} to ignore the process environment. */
  env?: NodeJS.ProcessEnv;
  /** Accepted for the shared adapter-path helper signature; the location is identical on every platform. */
  platform?: NodeJS.Platform;
}

/**
 * Candidate GitHub Copilot CLI session roots, newest layout only:
 * `<home>/.copilot/session-state` with one directory per session UUID.
 *
 * COPILOT_HOME relocates the `~/.copilot` directory on every platform, so it
 * replaces the home-based candidate. Deliberately never returns the `.copilot`
 * parent: config.json, databases, logs and workspace metadata live there and
 * must stay outside the adapter's read allowlist.
 */
export function copilotRoots(options: CopilotPathOptions = {}): string[] {
  const env = options.env ?? process.env;
  const override = env.COPILOT_HOME;
  if (typeof override === 'string' && override.trim().length > 0) {
    return [join(override, 'session-state')];
  }
  return [join(options.home ?? homedir(), '.copilot', 'session-state')];
}
