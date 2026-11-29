import { useEffect, useState } from 'react';
import type { DashboardSettings, NotificationSettings } from '@aidash/contracts';
import { Panel, Tag } from '../../../components/ui';
import { notificationPatch, thresholdPatch } from '../logic';
import { useSettingsSave } from '../useSettingsSave';
import { CheckRow, SavingStatus, SettingsError } from '../ui';

const CHECKBOXES: readonly { key: keyof NotificationSettings; label: string; help?: string }[] = [
  { key: 'agentErrors', label: 'Agent errors or failures' },
  { key: 'stalled', label: 'Stalled or inactive agents' },
  { key: 'taskCompleted', label: 'Task completions' },
  { key: 'contextWarnings', label: 'Context window warnings', help: 'Uses the percentage threshold below.' },
  { key: 'budgetAlerts', label: 'Budget or token limit alerts' },
];

export interface NotificationsCardProps {
  settings: DashboardSettings;
  onSaved: (settings: DashboardSettings) => void;
}

export function NotificationsCard({ settings, onSaved }: NotificationsCardProps) {
  const { savingKey, error, save } = useSettingsSave(settings, onSaved);
  const [contextDraft, setContextDraft] = useState(() => String(settings.thresholds.contextWarnPct));
  const [inputError, setInputError] = useState<string | null>(null);

  useEffect(() => {
    setContextDraft(String(settings.thresholds.contextWarnPct));
  }, [settings.thresholds.contextWarnPct]);

  function commitContextWarn(): void {
    const parsed = Number(contextDraft);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 100) {
      setInputError('Enter a percentage between 1 and 100.');
      return;
    }
    setInputError(null);
    if (parsed === settings.thresholds.contextWarnPct) return;
    void save('contextWarnPct', thresholdPatch(settings, { contextWarnPct: parsed }));
  }

  return (
    <Panel title="Notifications" subtitle="Choose what raises an alert">
      <SettingsError message={error} />
      <SettingsError message={inputError} />
      <SavingStatus active={savingKey !== null} />
      <div className="settings-stack">
        <div className="settings-checks">
          {CHECKBOXES.map(({ key, label, help }) => (
            <CheckRow
              key={key}
              label={label}
              {...(help === undefined ? {} : { help })}
              checked={settings.notifications[key]}
              disabled={savingKey !== null}
              busy={savingKey === `notifications.${key}`}
              onChange={(next) => { void save(`notifications.${key}`, notificationPatch(settings, key, next)); }}
            />
          ))}
        </div>
        <div className="settings-threshold">
          <label className="settings-row-title" htmlFor="settings-context-warn">Context warning threshold</label>
          <div className="settings-threshold-input">
            <input
              id="settings-context-warn"
              className="settings-input tabular"
              type="number"
              min={1}
              max={100}
              step={1}
              inputMode="numeric"
              value={contextDraft}
              disabled={savingKey !== null}
              onChange={(event) => setContextDraft(event.target.value)}
              onBlur={commitContextWarn}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitContextWarn();
              }}
            />
            <span className="muted" aria-hidden="true">%</span>
          </div>
          <span className="settings-row-help">Warn when a tool reports context usage at or above this percentage.</span>
        </div>
        <p className="settings-info xs muted">
          <Tag tone="amber">Budget</Tag>
          {' '}This host stores no numeric token budget, so only the alert switch is available. The switch is saved with your notifications.
        </p>
      </div>
    </Panel>
  );
}
