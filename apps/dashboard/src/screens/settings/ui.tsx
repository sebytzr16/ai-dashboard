import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';

export interface SwitchProps {
  checked: boolean;
  /** Accessible name for the icon-only control. */
  label: string;
  disabled?: boolean;
  busy?: boolean;
  onChange: (next: boolean) => void;
}

/** Dark-theme switch with a real role="switch" and a 44px hit area. */
export function Switch({ checked, label, disabled, busy, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      className="settings-switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled || busy}
      data-checked={checked ? 'true' : 'false'}
      onClick={() => onChange(!checked)}
    >
      <span className="settings-switch-track" aria-hidden="true">
        <span className="settings-switch-thumb" />
      </span>
    </button>
  );
}

export interface SettingToggleProps {
  title: string;
  help?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  onChange: (next: boolean) => void;
}

export function SettingToggle({ title, help, checked, disabled, busy, onChange }: SettingToggleProps) {
  return (
    <div className="settings-row">
      <span className="settings-row-text">
        <span className="settings-row-title">{title}</span>
        {help ? <span className="settings-row-help">{help}</span> : null}
      </span>
      <Switch
        checked={checked}
        label={title}
        {...(disabled === undefined ? {} : { disabled })}
        {...(busy === undefined ? {} : { busy })}
        onChange={onChange}
      />
    </div>
  );
}

export interface CheckRowProps {
  label: string;
  help?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  onChange: (next: boolean) => void;
}

export function CheckRow({ label, help, checked, disabled, busy, onChange }: CheckRowProps) {
  return (
    <label className="settings-check">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled || busy}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="settings-check-text">
        <span className="settings-row-title">{label}</span>
        {help ? <span className="settings-row-help">{help}</span> : null}
      </span>
      {busy ? <Loader2 size={14} className="settings-spin" aria-label="Saving" /> : null}
    </label>
  );
}

export function SettingsError({ message }: { message: string | null }) {
  if (!message) return null;
  return <p className="settings-error" role="alert">{message}</p>;
}

export function InlineSpinner({ label = 'Saving' }: { label?: string }) {
  return <Loader2 size={14} className="settings-spin" role="status" aria-label={label} />;
}

/** Small "Saving…" line shown while a PATCH is in flight; the old value stays visible. */
export function SavingStatus({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <p className="settings-saving xs muted" role="status">
      <Loader2 size={13} className="settings-spin" aria-hidden="true" /> Saving…
    </p>
  );
}

export interface FieldRowProps {
  label: string;
  htmlFor: string;
  help?: ReactNode;
  children: ReactNode;
}

/** Label plus control for selects and number inputs. */
export function FieldRow({ label, htmlFor, help, children }: FieldRowProps) {
  return (
    <div className="settings-field">
      <label className="settings-row-title" htmlFor={htmlFor}>{label}</label>
      {children}
      {help ? <span className="settings-row-help">{help}</span> : null}
    </div>
  );
}
