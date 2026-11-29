import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Candidate LM Studio conversation roots.
 *
 * LM Studio writes one whole-file JSON document per chat under the user's home
 * directory on win32, darwin and linux (`~/.lmstudio/conversations/`), with the
 * older `~/.cache/lm-studio/conversations/` layout kept as a legacy candidate.
 * `appData` is accepted so discovery can call every adapter helper the same way;
 * LM Studio does not place conversations under %APPDATA%, so it does not change
 * the result. Never touches the filesystem.
 */
export interface LmStudioPathOptions {
  home?: string;
  appData?: string | null;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

function homeFrom(options: LmStudioPathOptions): string {
  if (options.home) return options.home;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const preferred = platform === 'win32' ? env['USERPROFILE'] : env['HOME'];
  const fallback = platform === 'win32' ? env['HOME'] : env['USERPROFILE'];
  return preferred ?? fallback ?? homedir();
}

/** Returns the candidate conversation roots, most likely first. */
export function lmStudioRoots(options: LmStudioPathOptions = {}): string[] {
  const home = homeFrom(options);
  // Uniform discovery signature; LM Studio never stores chats under %APPDATA%.
  void options.appData;
  return [
    join(home, '.lmstudio', 'conversations'),
    join(home, '.cache', 'lm-studio', 'conversations'),
  ];
}
