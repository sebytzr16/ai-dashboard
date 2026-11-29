import type {
  AdapterCapabilities, AgentStatus, DashboardSettings, IntegrationsResponse, NotificationSettings,
  PairedDeviceSummary, ThresholdSettings, Timestamp, ToolIntegration, UpdateSettingsRequest,
} from '@aidash/contracts';
import QRCode from 'qrcode';
import { ApiRequestError } from '../../net/api';

/** Only the browser-side setup flag is stored locally; nothing else is persisted by this screen. */
export const SETUP_DONE_KEY = 'aidash.setupDone';

export const CONNECTION_NOTICE = 'Local network only · No internet required · Traffic is not encrypted on plain HTTP (metadata only)';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Pairing may only be started from the host's own loopback browser session. */
export function isHostDevice(hostname: string): boolean {
  return LOOPBACK_HOSTNAMES.has(hostname.trim().toLowerCase());
}

export function currentHostname(): string {
  return typeof window === 'undefined' ? '' : window.location.hostname;
}

function currentStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    // Private browsing modes can deny storage access; setup simply stays unset.
    return null;
  }
}

export function readSetupDone(storage: Storage | null = currentStorage()): boolean {
  try {
    return storage?.getItem(SETUP_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markSetupDone(storage: Storage | null = currentStorage()): void {
  try {
    storage?.setItem(SETUP_DONE_KEY, '1');
  } catch {
    // A blocked storage write must not break the wizard.
  }
}

export interface SettingsChangeResult {
  settings: DashboardSettings;
  error: string | null;
}

export function errorText(error: unknown, fallback = 'The host rejected the change.'): string {
  if (error instanceof ApiRequestError) {
    if (error.status === 403 || error.code === 'loopback_only') return 'Change this on the host PC';
    return error.message;
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Applies a settings patch only after the host confirms it. The previous document is
 * returned untouched on failure so a rejected toggle never looks applied.
 */
export async function applySettingsChange(
  current: DashboardSettings,
  patch: UpdateSettingsRequest,
  save: (patch: UpdateSettingsRequest) => Promise<DashboardSettings>,
): Promise<SettingsChangeResult> {
  try {
    const next = await save(patch);
    return { settings: next, error: null };
  } catch (error) {
    return { settings: current, error: errorText(error) };
  }
}

export function notificationPatch(
  settings: DashboardSettings,
  key: keyof NotificationSettings,
  value: boolean,
): UpdateSettingsRequest {
  const notifications: NotificationSettings = { ...settings.notifications };
  notifications[key] = value;
  return { notifications };
}

export function thresholdPatch(
  settings: DashboardSettings,
  patch: Partial<ThresholdSettings>,
): UpdateSettingsRequest {
  return { thresholds: { ...settings.thresholds, ...patch } };
}

export type IntegrationState = 'connected' | 'degraded' | 'connecting' | 'detected' | 'missing' | 'unknown';

export const INTEGRATION_STATE_CHIP: Readonly<Record<IntegrationState, { status: AgentStatus; label: string }>> = {
  connected: { status: 'active', label: 'Connected' },
  degraded: { status: 'blocked', label: 'Degraded' },
  connecting: { status: 'connecting', label: 'Connecting' },
  detected: { status: 'idle', label: 'Detected, not enabled' },
  missing: { status: 'disconnected', label: 'Not found' },
  unknown: { status: 'unknown', label: 'Detection unavailable' },
};

export interface IntegrationRow {
  id: string;
  name: string;
  detectedVersion: string | null;
  lastSeen: Timestamp | null;
  capabilities: AdapterCapabilities | null;
  enabled: boolean;
  /** Enabling requires a positive detection; disabling an enabled tool stays allowed. */
  canToggle: boolean;
  state: IntegrationState;
  label: string;
  reason: string | null;
}

/** Merges the snapshot tool list with host detection, connection health and enablement. */
export function buildIntegrationRows(
  data: IntegrationsResponse | null,
  fallback: readonly ToolIntegration[],
): IntegrationRow[] {
  const tools = data && data.integrations.length > 0 ? data.integrations : fallback;
  return tools.map((tool): IntegrationRow => {
    const detection = data?.detected.find((entry) => entry.integrationId === tool.id);
    const connection = data?.connections.find((entry) => entry.integrationId === tool.id);
    const health = connection?.health ?? data?.health[tool.id];
    const enabled = Boolean(connection);
    let state: IntegrationState = 'unknown';
    let reason: string | null = null;

    if (data) {
      if (connection) {
        switch (health?.status) {
          case 'healthy': state = 'connected'; break;
          case 'connecting': state = 'connecting'; break;
          case 'degraded':
          case 'failed': state = 'degraded'; reason = health?.reason ?? null; break;
          case 'disconnected': state = 'degraded'; reason = health?.reason ?? 'Not connected'; break;
          default: state = 'connecting'; break;
        }
      } else if (detection?.found) {
        state = 'detected';
      } else if (data.discovery === 'degraded') {
        state = 'unknown';
      } else {
        state = 'missing';
      }
      reason = reason ?? detection?.reason ?? null;
    }

    const chip = INTEGRATION_STATE_CHIP[state];
    return {
      id: tool.id,
      name: tool.name || tool.id,
      detectedVersion: tool.detectedVersion,
      lastSeen: detection?.lastSeen ?? health?.lastEventAt ?? null,
      capabilities: tool.capabilities,
      enabled,
      canToggle: enabled || state === 'detected' || state === 'degraded' || state === 'connected' || state === 'connecting',
      state,
      label: chip.label,
      reason,
    };
  });
}

/** Compact capability line for one tool, e.g. "tokens: exact · context: unavailable". */
export function capabilitySummary(capabilities: AdapterCapabilities | null): string {
  if (!capabilities) return 'capabilities unknown';
  const tokens = capabilities.tokenTotals ? 'exact' : 'unavailable';
  const context = capabilities.contextCapacity ? 'available' : 'unavailable';
  const content = capabilities.messageContents ? 'available' : 'unavailable';
  return `tokens: ${tokens} · context: ${context} · content: ${content}`;
}

export function deviceCountLabel(count: number | null): string {
  if (count === null) return 'Device count available on the host PC';
  return `${count} device${count === 1 ? '' : 's'}`;
}

export function formatTimestamp(value: Timestamp | null): string {
  if (!value) return 'Unknown';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : 'Unknown';
}

export function remainingSeconds(expiresAt: Timestamp, now = Date.now()): number | null {
  const parsed = Date.parse(expiresAt);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.round((parsed - now) / 1000));
}

export function formatCountdown(seconds: number | null): string {
  if (seconds === null) return 'Expiry unknown';
  if (seconds <= 0) return 'Expired';
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? `${minutes}m ${String(rest).padStart(2, '0')}s` : `${rest}s`;
}

/** Pairing QR: white modules on a dark tile. */
export async function renderPairingQr(pairingUrl: string, width = 220): Promise<string> {
  return QRCode.toString(pairingUrl, {
    type: 'svg',
    margin: 1,
    width,
    errorCorrectionLevel: 'M',
    color: { dark: '#FFFFFF', light: '#080E18' },
  });
}

export function requiresCaptureConfirmation(current: boolean, next: boolean): boolean {
  return next && !current;
}

/** Revocation always runs from the confirmation dialog, never from the row button itself. */
export async function confirmRevoke(
  target: PairedDeviceSummary | null,
  revoke: (deviceId: string) => Promise<void>,
): Promise<boolean> {
  if (!target) return false;
  await revoke(target.deviceId);
  return true;
}

export function elapsedMs(startedAt: Timestamp | null, now = Date.now()): number | null {
  if (!startedAt) return null;
  const parsed = Date.parse(startedAt);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, now - parsed);
}

export const WIZARD_STEPS = ['detect', 'monitor', 'pair', 'done'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export const WIZARD_STEP_LABELS: Readonly<Record<WizardStep, string>> = {
  detect: 'Detect tools',
  monitor: 'Choose what to monitor',
  pair: 'Pair tablet',
  done: 'Done',
};

export function wizardStepIndex(step: WizardStep): number {
  const index = WIZARD_STEPS.indexOf(step);
  return index < 0 ? 0 : index;
}

export function nextWizardStep(step: WizardStep): WizardStep {
  return WIZARD_STEPS[Math.min(WIZARD_STEPS.length - 1, wizardStepIndex(step) + 1)] ?? 'done';
}

export function previousWizardStep(step: WizardStep): WizardStep {
  return WIZARD_STEPS[Math.max(0, wizardStepIndex(step) - 1)] ?? 'detect';
}

export function wizardProgress(step: WizardStep): string {
  return `Step ${wizardStepIndex(step) + 1} of ${WIZARD_STEPS.length}`;
}

export interface SetupVisibilityInput {
  setupRequested: boolean;
  setupDone: boolean;
  /** True once the integration list has been loaded (successfully or not). */
  ready: boolean;
  enabledIntegrations: number;
  agentCount: number;
}

/** First run: no enabled tool and no agents yet, unless the user asked for the wizard explicitly. */
export function shouldAutoOpenSetup(input: SetupVisibilityInput): boolean {
  if (input.setupRequested) return true;
  if (!input.ready) return false;
  return !input.setupDone && input.enabledIntegrations === 0 && input.agentCount === 0;
}
