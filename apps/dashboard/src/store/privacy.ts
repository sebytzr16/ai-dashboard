/**
 * Privacy masking helpers. Masking is a display transform only: masked values are
 * never written back to the snapshot, so turning privacy mode off restores labels.
 */
export const PRIVACY_PLACEHOLDER = 'Hidden';

/** Task titles, stages, and milestone labels can contain user or tool input. */
export function maskTaskText(text: string, privacyMode: boolean): string {
  return privacyMode ? PRIVACY_PLACEHOLDER : text;
}

export function maskAgentName(name: string, index: number, privacyMode: boolean): string {
  if (!privacyMode) return name;
  return `Agent ${index + 1}`;
}

export function maskProjectName(name: string, index: number, privacyMode: boolean): string {
  if (!privacyMode) return name;
  return `Project ${index + 1}`;
}

export function maskWorktreeLabel(label: string | null, index: number, privacyMode: boolean): string | null {
  if (label === null) return null;
  if (!privacyMode) return label;
  return `worktree-${index + 1}`;
}

/** Local filesystem paths are never rendered while privacy mode is on. */
export function maskPath(path: string | null | undefined, privacyMode: boolean): string | null {
  if (path === null || path === undefined) return null;
  return privacyMode ? PRIVACY_PLACEHOLDER : path;
}
