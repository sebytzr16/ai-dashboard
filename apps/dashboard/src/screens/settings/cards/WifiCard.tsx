import { Loader2, QrCode, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DashboardSettings, PairedDeviceSummary } from '@aidash/contracts';
import { ConfirmDialog, Panel, StatusChip, Tag, formatRelativeAge } from '../../../components/ui';
import { beginPairing, loadPairedDevices, revokePairedDevice } from '../api';
import {
  CONNECTION_NOTICE, confirmRevoke, deviceCountLabel, errorText, formatCountdown, formatTimestamp,
  isHostDevice, remainingSeconds, renderPairingQr,
} from '../logic';
import { useNow } from '../useNow';
import { useSettingsSave } from '../useSettingsSave';
import { FieldRow, InlineSpinner, SavingStatus, SettingToggle, SettingsError } from '../ui';

export interface WifiCardProps {
  settings: DashboardSettings;
  hostname: string;
  onSaved: (settings: DashboardSettings) => void;
}

interface PairingInvite {
  url: string;
  code: string;
  expiresAt: string;
  qrSvg: string;
}

export function WifiCard({ settings, hostname, onSaved }: WifiCardProps) {
  const { savingKey, error, save } = useSettingsSave(settings, onSaved);
  const host = isHostDevice(hostname);
  const [devices, setDevices] = useState<readonly PairedDeviceSummary[] | null>(null);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [devicesTick, setDevicesTick] = useState(0);
  const [invite, setInvite] = useState<PairingInvite | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [revokeTarget, setRevokeTarget] = useState<PairedDeviceSummary | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revokeNotice, setRevokeNotice] = useState<string | null>(null);
  const now = useNow(invite ? 1000 : null);

  useEffect(() => {
    if (!host) return;
    let cancelled = false;
    loadPairedDevices()
      .then((response) => {
        if (cancelled) return;
        setDevices(response.devices);
        setDevicesError(null);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setDevices([]);
        setDevicesError(errorText(caught, 'Paired devices are not available.'));
      });
    return () => { cancelled = true; };
  }, [host, devicesTick]);

  async function startPairing(): Promise<void> {
    setPairingBusy(true);
    setPairingError(null);
    setCopyState('idle');
    try {
      const result = await beginPairing();
      const qrSvg = await renderPairingQr(result.pairingUrl);
      setInvite({
        url: result.pairingUrl,
        code: result.code.trim(),
        expiresAt: result.expiresAt,
        qrSvg,
      });
    } catch (caught) {
      setPairingError(errorText(caught, 'Pairing could not be started.'));
    } finally {
      setPairingBusy(false);
    }
  }

  async function copyUrl(): Promise<void> {
    if (!invite) return;
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(invite.url);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  }

  async function handleRevoke(): Promise<void> {
    if (!revokeTarget || revoking) return;
    const target = revokeTarget;
    setRevoking(true);
    setRevokeError(null);
    try {
      await confirmRevoke(target, async (deviceId) => {
        await revokePairedDevice(deviceId);
      });
      setRevokeTarget(null);
      setRevokeNotice(`${target.name || 'The device'} was revoked.`);
      setDevicesTick((tick) => tick + 1);
    } catch (caught) {
      setRevokeError(errorText(caught, 'The device could not be revoked.'));
    } finally {
      setRevoking(false);
    }
  }

  const remaining = invite ? remainingSeconds(invite.expiresAt, now) : null;
  const deviceCount = devices === null ? null : devices.length;
  const saving = savingKey !== null;

  return (
    <Panel
      title="Local Wi-Fi Connection"
      subtitle="Tablet and devices on your local network"
      badge={(
        <span className="settings-status-inline">
          <StatusChip status={settings.lanEnabled ? 'active' : 'idle'} label={settings.lanEnabled ? 'Connected' : 'Loopback only'} />
          <span className="xs muted">{deviceCountLabel(deviceCount)}</span>
        </span>
      )}
    >
      <SettingsError message={error} />
      <SavingStatus active={savingKey !== null} />
      <div className="settings-stack">
        <SettingToggle
          title="Local network (LAN)"
          help="The host stays on 127.0.0.1 until you enable LAN access. Only this dashboard is exposed, never the coding tools."
          checked={settings.lanEnabled}
          busy={savingKey === 'lanEnabled'}
          onChange={(next) => { void save('lanEnabled', { lanEnabled: next }); }}
        />
        <FieldRow
          label="Network interface"
          htmlFor="settings-lan-interface"
          help="The host binds the saved interface. Automatic uses the primary local address."
        >
          <select
            id="settings-lan-interface"
            className="settings-select"
            value={settings.lanInterface ?? ''}
            disabled={!settings.lanEnabled || saving}
            onChange={(event) => { void save('lanInterface', { lanInterface: event.target.value || null }); }}
          >
            <option value="">Automatic (primary interface)</option>
            {settings.lanInterface
              ? <option value={settings.lanInterface}>{settings.lanInterface}</option>
              : null}
          </select>
        </FieldRow>

        <hr className="divider" />

        {host ? (
          <div className="pairing-block">
            <div className="pairing-head">
              <span className="settings-row-title">Pair a tablet</span>
              {invite && remaining !== null
                ? <Tag tone={remaining <= 0 ? 'coral' : 'amber'}>{remaining <= 0 ? 'Invitation expired' : `Expires in ${formatCountdown(remaining)}`}</Tag>
                : null}
            </div>
            <SettingsError message={pairingError} />
            {invite ? (
              <div className="pairing-layout">
                <div className="pairing-qr">
                  {/*
                    QRCode emits a standalone <svg> of paths/rects with no scripts. The
                    pairing URL is generated by the host; the dashboard never stores it.
                  */}
                  <span
                    className="pairing-qr-svg"
                    role="img"
                    aria-label="Pairing QR code"
                    dangerouslySetInnerHTML={{ __html: invite.qrSvg }}
                  />
                </div>
                <div className="pairing-details">
                  <span className="settings-row-help">Scan with the tablet camera, or open this URL on the tablet. The code is single-use.</span>
                  <code className="pairing-url break-anywhere">{invite.url}</code>
                  <div className="row">
                    <button type="button" className="btn btn-quiet" onClick={() => void copyUrl()}>
                      Copy URL
                    </button>
                    <button type="button" className="btn" onClick={() => void startPairing()} disabled={pairingBusy}>
                      {pairingBusy ? <InlineSpinner label="Creating code" /> : null}
                      New code
                    </button>
                  </div>
                  {copyState === 'copied' ? <span className="xs" role="status">Copied to the clipboard.</span> : null}
                  {copyState === 'failed' ? <span className="xs" role="status">Clipboard unavailable — select the URL manually.</span> : null}
                  {invite.code ? (
                    <span className="settings-row-help">
                      Confirmation code: <span className="mono bold">{invite.code}</span>
                    </span>
                  ) : null}
                  {remaining === 0
                    ? <span className="settings-error" role="status">This invitation expired. Create a new code.</span>
                    : null}
                </div>
              </div>
            ) : (
              <div className="pairing-start">
                <button type="button" className="btn btn-primary" onClick={() => void startPairing()} disabled={pairingBusy}>
                  {pairingBusy ? <InlineSpinner label="Preparing pairing" /> : <QrCode size={16} aria-hidden="true" />}
                  Pair a tablet
                </button>
                <span className="xs muted">A short-lived, single-use pairing code is shown here; it never leaves this screen.</span>
              </div>
            )}
          </div>
        ) : (
          <div className="settings-notice" role="note">
            <WifiOff size={18} aria-hidden="true" />
            <span className="settings-notice-text">
              <span className="settings-row-title">Open Settings on the host PC to pair</span>
              <span className="settings-row-help">Pairing can only be started from the computer that runs the AI Dashboard host service.</span>
            </span>
          </div>
        )}

        {host ? (
          <div className="pairing-devices">
            <span className="settings-row-title">Paired devices</span>
            {devicesError ? <SettingsError message={devicesError} /> : null}
            {devices === null ? (
              <span className="xs muted">Loading paired devices…</span>
            ) : devices.length === 0 ? (
              <span className="xs muted">No tablet is paired yet.</span>
            ) : (
              <ul className="pairing-device-list" aria-label="Paired devices">
                {devices.map((device) => (
                  <li className="pairing-device" key={device.deviceId}>
                    <span className="pairing-device-text">
                      <span className="bold truncate">{device.name || 'Paired device'}</span>
                      <span className="xs muted">
                        {`Paired ${formatTimestamp(device.createdAt)} · Last seen ${device.lastSeen ? `${formatRelativeAge(device.lastSeen)} ago` : 'never'}`}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="btn btn-quiet"
                      onClick={() => {
                        setRevokeNotice(null);
                        setRevokeError(null);
                        setRevokeTarget(device);
                      }}
                    >
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {revokeNotice ? <p className="xs" role="status">{revokeNotice}</p> : null}
          </div>
        ) : null}

        <p className="settings-info xs muted">{CONNECTION_NOTICE}</p>
      </div>

      <ConfirmDialog
        open={revokeTarget !== null}
        title="Revoke this device?"
        confirmLabel="Revoke device"
        destructive
        busy={revoking}
        error={revokeError}
        onConfirm={() => void handleRevoke()}
        onClose={() => {
          if (revoking) return;
          setRevokeTarget(null);
          setRevokeError(null);
        }}
      >
        {revokeTarget
          ? `${revokeTarget.name || 'This device'} loses access immediately and must pair again with a new code. Its already-received plaintext stays in that browser until it is closed.`
          : null}
      </ConfirmDialog>
    </Panel>
  );
}
