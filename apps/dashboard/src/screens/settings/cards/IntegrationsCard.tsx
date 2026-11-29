import { Loader2, RefreshCw, Terminal } from 'lucide-react';
import { useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import type { AdapterCapabilities, IntegrationsResponse, ToolIntegration } from '@aidash/contracts';
import { EmptyState, Panel, StatusChip, Tag, formatRelativeAge } from '../../../components/ui';
import { connectIntegration } from '../api';
import {
  INTEGRATION_STATE_CHIP, buildIntegrationRows, capabilitySummary, errorText,
} from '../logic';
import type { IntegrationRow } from '../logic';
import { SettingsError, Switch } from '../ui';

export interface IntegrationsCardProps {
  data: IntegrationsResponse | null;
  fallback: readonly ToolIntegration[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void | Promise<void>;
}

function hasLiveCapabilities(capabilities: AdapterCapabilities | null): boolean {
  if (!capabilities) return false;
  return Object.values(capabilities).some((supported) => supported);
}

/**
 * A tool that discovery found but that exposes no live capability has no telemetry
 * adapter yet: it is detection-only and must not offer an enable control.
 */
function isDetectOnlyRow(row: IntegrationRow): boolean {
  return row.state === 'detected' && !hasLiveCapabilities(row.capabilities);
}

export function IntegrationsCard({ data, fallback, loading, error, onRefresh }: IntegrationsCardProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const rows = buildIntegrationRows(data, fallback);
  const liveRows = rows.filter((row) => !isDetectOnlyRow(row));
  const detectionRows = rows.filter(isDetectOnlyRow);

  async function toggle(row: IntegrationRow): Promise<void> {
    if (busyId !== null) return;
    setBusyId(row.id);
    setActionError(null);
    try {
      await connectIntegration(row.id, !row.enabled);
      await Promise.resolve(onRefresh());
    } catch (caught) {
      setActionError(errorText(caught, 'The integration could not be changed.'));
    } finally {
      setBusyId(null);
    }
  }

  function renderRow(row: IntegrationRow): ReactElement {
    const detectOnly = isDetectOnlyRow(row);
    const chip = INTEGRATION_STATE_CHIP[row.state];
    const seen = formatRelativeAge(row.lastSeen);
    let action: ReactNode = null;
    if (!detectOnly) {
      action = busyId === row.id
        ? <Loader2 size={16} className="settings-spin" aria-label="Saving" />
        : (
          <Switch
            checked={row.enabled}
            label={`${row.enabled ? 'Disable' : 'Enable'} ${row.name}`}
            disabled={!row.canToggle || !data}
            onChange={() => { void toggle(row); }}
          />
        );
    }
    return (
      <li className="integration-row" key={row.id} data-detect-only={detectOnly ? 'true' : undefined}>
        <span className="integration-icon" aria-hidden="true">
          <Terminal size={18} />
        </span>
        <span className="integration-identity">
          <span className="integration-name">{row.name}</span>
          {detectOnly ? null : (
            <span className="integration-meta">
              {row.detectedVersion ? <Tag tone="cyan">{`v${row.detectedVersion}`}</Tag> : <span className="xs muted">Version unknown</span>}
              <span className="integration-caps" title={capabilitySummary(row.capabilities)}>{capabilitySummary(row.capabilities)}</span>
            </span>
          )}
          <span className="integration-status-line">
            {detectOnly
              ? <Tag tone="neutral">Detection only</Tag>
              : <StatusChip status={chip.status} label={row.label} compact />}
            <span className="xs muted">
              {seen
                ? `Last seen ${seen} ago`
                : row.state === 'missing' && !detectOnly ? 'Not installed' : 'Never observed'}
            </span>
          </span>
          {row.reason ? <span className="xs settings-reason">{row.reason}</span> : null}
        </span>
        <span className="integration-action">{action}</span>
      </li>
    );
  }

  return (
    <Panel
      title="Connected Coding Tools"
      subtitle="Read-only discovery of the tools installed on this computer"
      actions={(
        <button
          type="button"
          className="btn btn-quiet settings-compact-btn"
          onClick={() => void Promise.resolve(onRefresh())}
          disabled={loading}
        >
          {loading
            ? <Loader2 size={15} className="settings-spin" aria-hidden="true" />
            : <RefreshCw size={15} aria-hidden="true" />}
          Rescan
        </button>
      )}
    >
      <SettingsError message={error} />
      <SettingsError message={actionError} />
      {rows.length === 0 ? (
        <EmptyState
          title="No coding tools detected"
          description="Install or open Claude Code, Codex or OpenCode on this computer, then rescan. AI Dashboard never edits their configuration."
          icon={<Terminal size={20} />}
          action={(
            <button type="button" className="btn" onClick={() => void Promise.resolve(onRefresh())} disabled={loading}>
              Rescan
            </button>
          )}
        />
      ) : (
        <div className="integration-groups">
          {liveRows.length > 0 ? (
            <section className="integration-group">
              <h3 className="integration-group-title">Live telemetry</h3>
              <ul className="integration-list" aria-label="Tools with live telemetry">
                {liveRows.map(renderRow)}
              </ul>
            </section>
          ) : null}
          {detectionRows.length > 0 ? (
            <section className="integration-group">
              <h3 className="integration-group-title">Detected (no live telemetry yet)</h3>
              <ul className="integration-list" aria-label="Detected tools without live telemetry">
                {detectionRows.map(renderRow)}
              </ul>
            </section>
          ) : null}
        </div>
      )}
      <p className="settings-info xs muted">
        Discovery is read-only. AI Dashboard never writes to a coding tool&apos;s files or configuration and never sends it commands.
      </p>
    </Panel>
  );
}
