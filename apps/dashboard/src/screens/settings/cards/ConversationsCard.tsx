import { Panel, Tag, MeasuredValue } from '../../../components/ui';
import type { DashboardSettings } from '@aidash/contracts';
import { useSettingsSave } from '../useSettingsSave';
import { FieldRow, SavingStatus, SettingsError } from '../ui';

const AUTO_DELETE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'session', label: 'When the WorkSession ends' },
  { value: '1', label: 'After 1 hour' },
  { value: '24', label: 'After 24 hours' },
  { value: '168', label: 'After 7 days' },
];

const MAX_STORAGE_OPTIONS = [16, 64, 256, 1024] as const;

export interface ConversationsCardProps {
  settings: DashboardSettings;
  onSaved: (settings: DashboardSettings) => void;
}

export function ConversationsCard({ settings, onSaved }: ConversationsCardProps) {
  const { savingKey, error, save } = useSettingsSave(settings, onSaved);
  const autoDelete = settings.autoDeleteHours === null ? 'session' : String(settings.autoDeleteHours);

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
            {AUTO_DELETE_OPTIONS.map(({ value, label }) => (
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
            {MAX_STORAGE_OPTIONS.map((size) => (
              <option key={size} value={String(size)}>{size >= 1024 ? `${size / 1024} GB` : `${size} MB`}</option>
            ))}
          </select>
        </FieldRow>

        <p className="settings-info xs muted">
          <Tag tone={settings.captureContent ? 'mint' : 'neutral'}>
            {settings.captureContent ? 'Capture on' : 'Capture off'}
          </Tag>
          {' '}Content is kept only for the active WorkSession and is deleted by Done Working for Today. A separate
          “keep recent conversations” setting is not stored by this host yet.
        </p>
      </div>
    </Panel>
  );
}
