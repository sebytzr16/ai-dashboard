import { Panel, Tag, MeasuredValue } from '../../../components/ui';
import type { SettingsResponse } from '@aidash/contracts';
import { autoDeleteOptions, maxStorageOptions } from '../logic';
import { useSettingsSave } from '../useSettingsSave';
import { FieldRow, SavingStatus, SettingsError } from '../ui';

export interface ConversationsCardProps {
  settings: SettingsResponse;
  onSaved: (settings: SettingsResponse) => void;
}

export function ConversationsCard({ settings, onSaved }: ConversationsCardProps) {
  const { savingKey, error, save } = useSettingsSave(settings, onSaved);
  const autoDelete = settings.autoDeleteHours === null ? 'session' : String(settings.autoDeleteHours);
  const autoDeleteChoices = autoDeleteOptions(settings.autoDeleteHours);
  const storageChoices = maxStorageOptions(settings.maxContentMB);

  return (
    <Panel title="Temporary Conversations" subtitle="Bounded, session-scoped conversation storage">
      <SettingsError message={error} />
      <SavingStatus active={savingKey !== null} />
      <div className="settings-stack">
        <div className="settings-row">
          <span className="settings-row-text">
            <span className="settings-row-title">Storage used this session</span>
            <span className="settings-row-help">Bounded host memory; reported by the host only when known.</span>
          </span>
          <span className="settings-metric">
            <MeasuredValue
              value={null}
              format={(value) => `${value} MB`}
              unavailableReason="The host does not report conversation storage usage"
            />
          </span>
        </div>

        <FieldRow label="Auto-delete after" htmlFor="settings-auto-delete">
          <select
            id="settings-auto-delete"
            className="settings-select"
            value={autoDelete}
            disabled={savingKey !== null}
            onChange={(event) => {
              const value = event.target.value;
              void save('autoDeleteHours', { autoDeleteHours: value === 'session' ? null : Number(value) });
            }}
          >
            {autoDeleteChoices.map(({ value, label }) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </FieldRow>

        <FieldRow label="Maximum storage" htmlFor="settings-max-storage">
          <select
            id="settings-max-storage"
            className="settings-select"
            value={String(settings.maxContentMB)}
            disabled={savingKey !== null}
            onChange={(event) => { void save('maxContentMB', { maxContentMB: Number(event.target.value) }); }}
          >
            {storageChoices.map(({ value, label }) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </FieldRow>

        <p className="settings-info xs muted">
          <Tag tone={settings.captureContent ? 'mint' : 'neutral'}>
            {settings.captureContent ? 'Default capture on' : 'Default capture off'}
          </Tag>
          {' '}Captured content is cleared when capture changes or when you select Done Working for Today. A separate
          “keep recent conversations” setting is not stored by this host yet.
        </p>
      </div>
    </Panel>
  );
}
