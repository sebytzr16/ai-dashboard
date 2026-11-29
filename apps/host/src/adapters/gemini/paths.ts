import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Pure path helpers for the passive Gemini CLI / Qwen Code transcript adapters.
 * No filesystem access happens here; only known configuration roots are
 * proposed. The adapter's PathGuard still enforces the allowlist.
 */
export interface GeminiPathOptions {
  home?: string;
  appData?: string | null;
  /** Environment source; pass {} to ignore the process environment. */
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

function baseHome(options: GeminiPathOptions): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform === 'win32') {
    return options.home ?? env['USERPROFILE'] ?? homedir();
  }
  return options.home ?? env['HOME'] ?? homedir();
}

/** Candidate transcript roots for Gemini CLI: <home>/.gemini/tmp/<projectHash>/chats. */
export function geminiRoots(options: GeminiPathOptions = {}): string[] {
  const env = options.env ?? process.env;
  const override = env['GEMINI_CLI_HOME'];
  const home = override !== undefined && override.length > 0 ? override : baseHome(options);
  return [join(home, '.gemini', 'tmp')];
}

/** Candidate transcript roots for Qwen Code CLI: <home>/.qwen/tmp/<projectHash>/chats. */
export function qwenRoots(options: GeminiPathOptions = {}): string[] {
  return [join(baseHome(options), '.qwen', 'tmp')];
}
