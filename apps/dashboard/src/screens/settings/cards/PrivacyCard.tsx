import { useState } from 'react';
import type { DashboardSettings } from '@aidash/contracts';
import { ConfirmDialog, Panel } from '../../../components/ui';
import { useDashboard } from '../../../store';
import { requiresCaptureConfirmation } from '../logic';
import { useSettingsSave } from '../useSettingsSave';
import { SavingStatus, SettingToggle, SettingsError } from '../ui';

const CAPTURE_CONFIRMATION = 'Conversation capture stores prompts, responses and tool output in a bounded in-memory buffer on the host, only for the active WorkSession. '
  + 'Nothing is written to logs, SQLite, URLs or browser caches. Everything captured is deleted when you press Done Working for Today. '
  + 'The host service keeps capturing while this device is offline. Enable capture only if you accept that content stays in host RAM until then.';

export interface PrivacyCardProps {
  settings: DashboardSettings;
  onSaved: (settings: DashboardSettings) => void;
}

export function PrivacyCard({ settings, onSaved }: PrivacyCardProps) {
  const { savingKey, error, save } = useSettingsSave(settings, onSaved);
  const [captureDialogOpen, setCaptureDialogOpen] = useState(false);

  async function applyPrivacyMode(next: boolean): Promise<void> {
    const applied = await save('privacyMode', { privacyMode: next });
    if (applied) useDashboard.getState().setPrivacyMode(next);
  }

  function handleCaptureToggle(next: boolean): void {
    if (requiresCaptureConfirmation(settings.captureContent, next)) {
      setCaptureDialogOpen(true);
      return;
    }
    void save('captureContent', { captureContent: next });
  }

  return (
    <Panel title="Privacy & Data" subtitle="Control what is visible and how content is stored">
      <SettingsError message={captureDialogOpen ? null : error} />
      <SavingStatus active={savingKey !== null} />
      <div className="settings-stack">
        <SettingToggle
          title="Privacy Mode"
          help="Hides agent and project names, file paths and captured content on every screen. Metrics stay visible."
          checked={settings.privacyMode}
          busy={savingKey === 'privacyMode'}
          onChange={(next) => { void applyPrivacyMode(next); }}
        />
        <SettingToggle
          title="Hide project names"
          help="Replace project names with generic labels."
          checked={settings.hideProjectNames}
          busy={savingKey === 'hideProjectNames'}
          onChange={(next) => { void save('hideProjectNames', { hideProjectNames: next }); }}
        />
        <SettingToggle
          title="Mask code snippets"
          help="Hide or truncate code shown in conversation views."
          checked={settings.maskCode}
          busy={savingKey === 'maskCode'}
          onChange={(next) => { void save('maskCode', { maskCode: next }); }}
        />
        <SettingToggle
          title="Conversation capture"
          help="Off by default. Prompts, responses and tool output stay in bounded host memory for the current WorkSession only."
          checked={settings.captureContent}
          busy={savingKey === 'captureContent'}
          onChange={handleCaptureToggle}
        />
      </div>

      <ConfirmDialog
        open={captureDialogOpen}
        title="Enable conversation capture?"
        confirmLabel="Enable capture"
        busy={savingKey === 'captureContent'}
        error={error}
        onConfirm={() => {
          void save('captureContent', { captureContent: true }).then((applied) => {
            if (applied) setCaptureDialogOpen(false);
          });
        }}
        onClose={() => {
          if (savingKey === 'captureContent') return;
          setCaptureDialogOpen(false);
        }}
      >
        {CAPTURE_CONFIRMATION}
      </ConfirmDialog>
    </Panel>
  );
}
