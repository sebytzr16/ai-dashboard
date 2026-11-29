import { useState } from 'react';
import type { SettingsResponse } from '@aidash/contracts';
import { ConfirmDialog, Panel } from '../../../components/ui';
import { useDashboard } from '../../../store';
import { requiresCaptureConfirmation } from '../logic';
import { useSettingsSave } from '../useSettingsSave';
import { SavingStatus, SettingToggle, SettingsError } from '../ui';

const CAPTURE_CONFIRMATION = 'Changing capture clears the current WorkSession’s dashboard history and captured content, then starts a new WorkSession.';
const CAPTURE_ON = ' The host keeps new conversation content in bounded memory while capture is on, even when this device is offline.';

export interface PrivacyCardProps {
  settings: SettingsResponse;
  onSaved: (settings: SettingsResponse) => void;
}

export function PrivacyCard({ settings, onSaved }: PrivacyCardProps) {
  const { savingKey, error, save, clearError } = useSettingsSave(settings, onSaved);
  const [pendingCapture, setPendingCapture] = useState<boolean | null>(null);

  async function applyPrivacyMode(next: boolean): Promise<void> {
    const applied = await save('privacyMode', { privacyMode: next });
    if (applied) useDashboard.getState().setPrivacyMode(next);
  }

  function handleCaptureToggle(next: boolean): void {
    if (requiresCaptureConfirmation(settings.captureContent, next)) {
      clearError();
      setPendingCapture(next);
    }
  }

  return (
    <Panel title="Privacy & Data" subtitle="Control what is visible and how content is stored">
      <SettingsError message={pendingCapture !== null ? null : error} />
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
          help="Prompts, responses and tool output stay in bounded host memory. Changing capture starts a new WorkSession and clears the current dashboard data."
          checked={settings.captureContent}
          busy={savingKey === 'captureContent'}
          onChange={handleCaptureToggle}
        />
      </div>

      <ConfirmDialog
        open={pendingCapture !== null}
        title={pendingCapture ? 'Enable conversation capture?' : 'Turn off conversation capture?'}
        confirmLabel={pendingCapture ? 'Enable capture and clear session' : 'Turn off capture and clear session'}
        busy={savingKey === 'captureContent'}
        error={error}
        onConfirm={() => {
          if (pendingCapture !== null) {
            void save('captureContent', { captureContent: pendingCapture }).then((applied) => {
              if (applied) setPendingCapture(null);
            });
          }
        }}
        onClose={() => {
          if (savingKey === 'captureContent') return;
          setPendingCapture(null);
        }}
      >
        {CAPTURE_CONFIRMATION}{pendingCapture ? CAPTURE_ON : ''}
      </ConfirmDialog>
    </Panel>
  );
}
