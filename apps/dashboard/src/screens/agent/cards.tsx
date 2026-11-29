import { useMemo } from 'react';
import { Cpu, GitBranch } from 'lucide-react';
import type { AgentInstance, DashboardSnapshot, Worktree } from '@aidash/contracts';
import { useDashboard } from '../../store';
import { maskPath, maskProjectName, maskWorktreeLabel } from '../../store/privacy';
import {
  buildPseudonymIndex, projectPseudonymIndex, worktreePseudonymIndex,
} from '../../lib/pseudonyms';
import type { PseudonymIndex } from '../../lib/pseudonyms';
import {
  EmptyState, MeasuredValue, Panel, QualityBadge, Tag, formatCompact, formatNumber,
} from '../../components/ui';
import { ageLabel, capabilityLabel } from './helpers';

const HEALTH_TONE: Readonly<Record<string, 'mint' | 'amber' | 'coral' | 'cyan' | 'neutral'>> = {
  healthy: 'mint',
  connecting: 'cyan',
  degraded: 'amber',
  failed: 'coral',
  disconnected: 'neutral',
};

function worktreeFor(snapshot: DashboardSnapshot | null, agent: AgentInstance): Worktree | null {
  if (agent.worktreeId) {
    const direct = snapshot?.worktrees.find((candidate) => candidate.id === agent.worktreeId);
    if (direct) return direct;
  }
  return snapshot?.worktrees.find((candidate) => candidate.ownerAgentId === agent.id) ?? null;
}

/** Branch names can carry the repository name, so privacy mode masks them too. */
function branchLabel(worktree: Worktree, pseudonyms: PseudonymIndex, privacyMode: boolean): string {
  const branch = worktree.branch.value;
  if (branch === null) return 'Unknown branch';
  return maskWorktreeLabel(branch, worktreePseudonymIndex(pseudonyms, worktree.id), privacyMode) ?? 'Unknown branch';
}

export function ToolIntegrationCard({ agent }: { agent: AgentInstance }) {
  const snapshot = useDashboard((state) => state.snapshot);
  const privacyMode = useDashboard((state) => state.privacyMode);
  const pseudonyms = useMemo(() => buildPseudonymIndex(snapshot), [snapshot]);
  const worktree = worktreeFor(snapshot, agent);
  const connection = snapshot?.connections.find((candidate) => candidate.id === agent.connectionId) ?? null;
  const integration = connection
    ? snapshot?.integrations.find((candidate) => candidate.id === connection.integrationId) ?? null
    : null;
  const health = connection?.health ?? null;

  return (
    <Panel title="Tool Integration" subtitle={integration?.name ?? 'Source'} className="dr-card">
      <dl className="dr-facts">
        <div>
          <dt>Integration</dt>
          <dd>{integration?.name ?? '—'}</dd>
        </div>
        <div>
          <dt>Version</dt>
          <dd>{integration?.detectedVersion ?? '—'}</dd>
        </div>
        <div>
          <dt>Connection</dt>
          <dd className="truncate" title={connection?.label}>{connection?.label ?? '—'}</dd>
        </div>
        <div>
          <dt>Adapter health</dt>
          <dd>
            {health ? (
              <Tag tone={HEALTH_TONE[health.status] ?? 'neutral'}>{health.status}</Tag>
            ) : '—'}
            {health?.lastEventAt ? <span className="xs faint"> · {ageLabel(health.lastEventAt)}</span> : null}
          </dd>
        </div>
        <div>
          <dt>Message content</dt>
          <dd className="xs muted">{capabilityLabel(integration?.capabilities, 'messageContents')}</dd>
        </div>
        <div>
          <dt>Tool calls</dt>
          <dd className="xs muted">{capabilityLabel(integration?.capabilities, 'toolCalls')}</dd>
        </div>
        <div>
          <dt>Git observation</dt>
          <dd className="xs muted">{capabilityLabel(integration?.capabilities, 'fileChanges')}</dd>
        </div>
        <div>
          <dt>Worktree</dt>
          <dd>{worktree ? branchLabel(worktree, pseudonyms, privacyMode) : 'Not observed'}</dd>
        </div>
      </dl>
      {health?.reason ? <p className="xs muted">Adapter note: {health.reason}</p> : null}
    </Panel>
  );
}

export function WorktreeCard({ agent }: { agent: AgentInstance }) {
  const snapshot = useDashboard((state) => state.snapshot);
  const privacyMode = useDashboard((state) => state.privacyMode);
  const pseudonyms = useMemo(() => buildPseudonymIndex(snapshot), [snapshot]);
  const worktree = worktreeFor(snapshot, agent);
  const project = worktree
    ? snapshot?.projects.find((candidate) => candidate.id === worktree.projectId) ?? null
    : snapshot?.projects.find((candidate) => candidate.id === agent.projectId) ?? null;

  if (!worktree) {
    return (
      <Panel title="Git Worktree" className="dr-card">
        <EmptyState
          title="No worktree observed"
          description="This tool does not report a Git worktree for the agent, or none is active in this WorkSession."
          icon={<GitBranch size={18} />}
        />
      </Panel>
    );
  }

  const dirty = worktree.dirty.value;
  const path = maskPath(worktree.rootPath, privacyMode);

  return (
    <Panel
      title="Git Worktree"
      subtitle={project ? maskProjectName(project.name, projectPseudonymIndex(pseudonyms, project.id), privacyMode) : 'Project'}
      className="dr-card"
    >
      <div className="dr-worktree">
        <div className="dr-worktree-head">
          <Tag tone="iris">
            <GitBranch size={12} aria-hidden="true" /> {branchLabel(worktree, pseudonyms, privacyMode)}
          </Tag>
          {dirty === null ? (
            <Tag tone="neutral">Unknown state</Tag>
          ) : dirty ? (
            <Tag tone="amber">Dirty</Tag>
          ) : (
            <Tag tone="mint">Clean</Tag>
          )}
        </div>

        <div className="dr-worktree-path">
          <span className="dr-fact-label">Path</span>
          <span className="mono xs truncate" title={path ?? undefined}>{path ?? '—'}</span>
        </div>

        <div className="dr-worktree-stats">
          <div>
            <span className="dr-fact-label">Files</span>
            <span className="dr-stat-value">
              <MeasuredValue value={worktree.changedFiles.value} format={formatNumber} unavailableReason="Changed file count not reported" />
            </span>
            <QualityBadge quality={worktree.changedFiles.quality} />
          </div>
          <div>
            <span className="dr-fact-label">Insertions</span>
            <span className="dr-stat-value" data-tone="mint">
              <MeasuredValue
                value={worktree.insertions.value}
                format={(value) => `+${formatCompact(value) ?? ''}`}
                unavailableReason="Insertions not reported"
              />
            </span>
            <QualityBadge quality={worktree.insertions.quality} />
          </div>
          <div>
            <span className="dr-fact-label">Deletions</span>
            <span className="dr-stat-value" data-tone="coral">
              <MeasuredValue
                value={worktree.deletions.value}
                format={(value) => `−${formatCompact(value) ?? ''}`}
                unavailableReason="Deletions not reported"
              />
            </span>
            <QualityBadge quality={worktree.deletions.quality} />
          </div>
        </div>

        <p className="xs faint">
          <Cpu size={11} aria-hidden="true" /> Git metadata is read-only and refreshed on a debounced cadence.
        </p>
      </div>
    </Panel>
  );
}
