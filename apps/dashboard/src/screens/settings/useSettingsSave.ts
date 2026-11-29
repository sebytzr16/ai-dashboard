import { useCallback, useEffect, useState } from 'react';
import type { DashboardSettings, UpdateSettingsRequest } from '@aidash/contracts';
import { updateSettings } from './api';
import { applySettingsChange } from './logic';

export interface SettingsSaver {
  savingKey: string | null;
  error: string | null;
  save: (key: string, patch: UpdateSettingsRequest) => Promise<boolean>;
  clearError: () => void;
}

/**
 * Saves one control at a time. The new document is adopted only after the host
 * confirms it; a failure keeps the previous value and surfaces the host message.
 */
export function useSettingsSave(
  current: DashboardSettings,
  onSaved: (settings: DashboardSettings) => void,
): SettingsSaver {
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = useCallback(async (key: string, patch: UpdateSettingsRequest): Promise<boolean> => {
    setSavingKey(key);
    setError(null);
    const result = await applySettingsChange(current, patch, updateSettings);
    setSavingKey(null);
    if (result.error !== null) {
      setError(result.error);
      return false;
    }
    onSaved(result.settings);
    return true;
  }, [current, onSaved]);

  const clearError = useCallback(() => setError(null), []);
  return { savingKey, error, save, clearError };
}
