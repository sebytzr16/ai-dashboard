import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Candidate task roots for the Cline task-format extensions.
 *
 * Cline, Roo Code and Kilo Code all store one directory per task under a
 * VS Code-family extension's `globalStorage`. The roots are pure candidate
 * paths: nothing is read here, and a missing root is simply not detected.
 * Only the task directory itself is exposed; settings, secrets and
 * checkpoints live as siblings and are never included.
 */

/** VS Code-family editor folders that can host these extensions. */
export const CLINE_EDITOR_FOLDERS = [
  'Code', 'Code - Insiders', 'Cursor', 'Windsurf', 'VSCodium', 'Trae', 'Kiro',
] as const;

export const CLINE_EXTENSION_FOLDER = 'saoudrizwan.claude-dev';
export const ROO_EXTENSION_FOLDER = 'rooveterinaryinc.roo-cline';
export const KILO_EXTENSION_FOLDER = 'kilocode.kilo-code';

export interface AdapterPathOptions {
  home?: string;
  /** `%APPDATA%` override on win32. */
  appData?: string | null;
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
}

function editorUserDirs(options: AdapterPathOptions): string[] {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  if (platform === 'win32') {
    const appData = options.appData ?? env['APPDATA'] ?? join(home, 'AppData', 'Roaming');
    return CLINE_EDITOR_FOLDERS.map((editor) => join(appData, editor, 'User'));
  }
  if (platform === 'darwin') {
    return CLINE_EDITOR_FOLDERS.map((editor) => join(home, 'Library', 'Application Support', editor, 'User'));
  }
  const configured = env['XDG_CONFIG_HOME'];
  const configHome = configured !== undefined && configured.length > 0 ? configured : join(home, '.config');
  return CLINE_EDITOR_FOLDERS.map((editor) => join(configHome, editor, 'User'));
}

function unique(paths: readonly string[]): string[] {
  return [...new Set(paths)];
}

/** `<editorUserDir>/globalStorage/<extensionFolder>/tasks` for every known editor. */
export function extensionTaskRoots(options: AdapterPathOptions, extensionFolder: string): string[] {
  return unique(editorUserDirs(options).map((userDir) => join(userDir, 'globalStorage', extensionFolder, 'tasks')));
}

/** Cline task roots, including the Cline CLI data directory. */
export function clineRoots(options: AdapterPathOptions = {}): string[] {
  const home = options.home ?? homedir();
  return unique([...extensionTaskRoots(options, CLINE_EXTENSION_FOLDER), join(home, '.cline', 'data', 'tasks')]);
}

/** Roo Code task roots (extension storage only; there is no Roo CLI directory). */
export function rooRoots(options: AdapterPathOptions = {}): string[] {
  return extensionTaskRoots(options, ROO_EXTENSION_FOLDER);
}

/** Kilo Code task roots (extension storage only; there is no Kilo CLI directory). */
export function kiloRoots(options: AdapterPathOptions = {}): string[] {
  return extensionTaskRoots(options, KILO_EXTENSION_FOLDER);
}
