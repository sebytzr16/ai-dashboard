import { Loader2, RefreshCw, Terminal } from 'lucide-react';
import { useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import type { AgentRole, IntegrationsResponse, SettingsResponse, ToolIntegration } from '@aidash/contracts';
import { EmptyState, Panel, StatusChip, Tag, formatRelativeAge } from '../../../components/ui';
import { connectIntegration } from '../api';
import {
  AGENT_ROLE_OPTIONS, INTEGRATION_STATE_CHIP, agentRolePatch, buildIntegrationRows, capabilitySummary, errorText,
  isDetectOnlyRow,
} from '../logic';
import type { IntegrationRow } from '../logic';
import { useSettingsSave } from '../useSettingsSave';
import { SettingsError, Switch } from '../ui';

export interface IntegrationsCardProps {
  data: IntegrationsResponse | null;
  fallback: readonly ToolIntegration[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void | Promise<void>;
  /** Settings are optional so the card keeps rendering before the document loads. */
  settings?: SettingsResponse | null;
  onSaved?: (settings: SettingsResponse) => void;
}

interface IntegrationRoleProps {
  row: IntegrationRow;
  value: AgentRole;
  savingKey: string | null;
  onSelect: (role: AgentRole) => void;
}

/** Per-tool role select; the same save path as the other settings controls. */
function IntegrationRole({ row, value, savingKey, onSelect }: IntegrationRoleProps) {
  return (
    <span className="integration-role">
      <label className="integration-role-label" htmlFor={`integration-role-${row.id}`}>Role</label>
      <select
        id={`integration-role-${row.id}`}
        className="settings-select integration-role-select"
        value={value}
        disabled={savingKey !== null}
        onChange={(event) => onSelect(event.target.value as AgentRole)}
      >
        {AGENT_ROLE_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </span>
  );
}

const noop = (): void => undefined;

export function IntegrationsCard({
  data, fallback, loading, error, onRefresh, settings = null, onSaved,
}: IntegrationsCardProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // One saver for the whole role map: two rows must not race each other's patches.
  const { savingKey, error: roleError, save } = useSettingsSave(settings, onSaved ?? noop);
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
          {!detectOnly && settings && onSaved ? (
            <IntegrationRole
              row={row}
              value={(settings.agentRoles ?? {})[row.id] ?? 'none'}
              savingKey={savingKey}
              onSelect={(role) => {
                void save(`agentRoles.${row.id}`, agentRolePatch(settings, row.id, role));
              }}
            />
          ) : null}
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
      <SettingsError message={roleError} />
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
