import { useCallback, useState } from 'react';

/**
 * Per-card collapse preference. The flag lives in localStorage so a tablet keeps its
 * layout across reloads; every storage access is optional because the browser may block
 * it (private mode, embedded frames, denied site data).
 */

export const COLLAPSE_STORAGE_PREFIX = 'aidash.collapse.';

/** Last known value when localStorage cannot be read or written (blocked storage). */
const storedFlagOverrides = new Map<string, boolean>();

function fullKey(storageKey: string): string {
  return `${COLLAPSE_STORAGE_PREFIX}${storageKey}`;
}

function localStore(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function readCollapsed(storageKey: string, fallback: boolean): boolean {
  if (!storageKey) return fallback;
  if (storedFlagOverrides.has(storageKey)) return storedFlagOverrides.get(storageKey)!;
  try {
    const raw = localStore()?.getItem(fullKey(storageKey));
    if (raw === '1') return true;
    if (raw === '0') return false;
    return fallback;
  } catch {
    return fallback;
  }
}

function writeCollapsed(storageKey: string, collapsed: boolean): void {
  if (!storageKey) return;
  try {
    const storage = localStore();
    if (!storage) {
      storedFlagOverrides.set(storageKey, collapsed);
      return;
    }
    storage.setItem(fullKey(storageKey), collapsed ? '1' : '0');
    storedFlagOverrides.delete(storageKey);
  } catch {
    storedFlagOverrides.set(storageKey, collapsed);
  }
}

/** Collapsed flag for one card, persisted under `aidash.collapse.<storageKey>`. */
export function useCollapsed(storageKey: string, defaultCollapsed = true): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState<boolean>(() => readCollapsed(storageKey, defaultCollapsed));

  const toggle = useCallback(() => {
    setCollapsed((previous) => {
      const next = !previous;
      writeCollapsed(storageKey, next);
      return next;
    });
  }, [storageKey]);

  return [collapsed, toggle];
}
