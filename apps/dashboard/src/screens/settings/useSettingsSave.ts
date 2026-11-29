import { useCallback, useEffect, useRef, useState } from 'react';
import type { DashboardSettings, SettingsResponse, UpdateSettingsRequest } from '@aidash/contracts';
import { updateSettings } from './api';
import { applySettingsChange } from './logic';

export interface SettingsSaver {
  savingKey: string | null;
  error: string | null;
  save: (key: string, patch: UpdateSettingsRequest) => Promise<boolean>;
  clearError: () => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Rebases a patch built from an older document onto the latest confirmed one.
 * Only leaf values that the caller actually changed are written, so a second
 * toggle never reverts a first toggle whose response is already known.
 */
export function rebaseSettingsPatch(
  latest: DashboardSettings,
  base: DashboardSettings,
  patch: UpdateSettingsRequest,
): UpdateSettingsRequest {
  const rebased: Record<string, unknown> = {};
  const baseRecord = base as unknown as Record<string, unknown>;
  const latestRecord = latest as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    const baseValue = baseRecord[key];
    if (isPlainObject(value) && isPlainObject(baseValue)) {
      const latestValue = latestRecord[key];
      const next: Record<string, unknown> = isPlainObject(latestValue) ? { ...latestValue } : {};
      for (const [nestedKey, nestedValue] of Object.entries(value)) {
        if (nestedValue !== baseValue[nestedKey]) next[nestedKey] = nestedValue;
      }
      rebased[key] = next;
    } else {
      rebased[key] = value;
    }
  }
  return rebased as UpdateSettingsRequest;
}

/**
 * Saves one control at a time. The new document is adopted only after the host
 * confirms it; a failure keeps the previous value and surfaces the host message.
 * Nested patches are rebased onto the latest confirmed document so rapid edits
 * to sibling fields compose instead of overwriting each other. A null document
 * (settings not loaded yet) makes `save` a no-op.
 */
export function useSettingsSave(
  current: SettingsResponse | null,
  onSaved: (settings: SettingsResponse) => void,
): SettingsSaver {
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef<SettingsResponse | null>(current);
  const inFlight = useRef(false);

  useEffect(() => {
    latest.current = current;
  }, [current]);

  const save = useCallback(async (key: string, patch: UpdateSettingsRequest): Promise<boolean> => {
    const latestSettings = latest.current;
    // A second save started before this one settles would race the PATCH responses.
    if (inFlight.current || current === null || latestSettings === null) return false;
    inFlight.current = true;
    setSavingKey(key);
    setError(null);
    try {
      const request = rebaseSettingsPatch(latestSettings, current, patch);
      const result = await applySettingsChange(latestSettings, request, updateSettings);
      if (result.error !== null) {
        setError(result.error);
        return false;
      }
      latest.current = result.settings;
      onSaved(result.settings);
      return true;
    } finally {
      inFlight.current = false;
      setSavingKey(null);
    }
  }, [current, onSaved]);

  const clearError = useCallback(() => setError(null), []);
  return { savingKey, error, save, clearError };
}
