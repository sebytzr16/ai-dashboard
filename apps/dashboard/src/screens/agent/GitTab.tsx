import { useMemo } from 'react';
import type { AgentInstance } from '@aidash/contracts';
import { useDashboard } from '../../store';
import { maskProjectName } from '../../store/privacy';
import { buildPseudonymIndex, projectPseudonymIndex } from '../../lib/pseudonyms';
import { EmptyState, Panel, Tag, formatNumber } from '../../components/ui';
import { WorktreeCard } from './cards';
import { ageLabel } from './helpers';

export function GitTab({ agent }: { agent: AgentInstance }) {
  const snapshot = useDashboard((state) => state.snapshot);
  const privacyMode = useDashboard((state) => state.privacyMode);
  const pseudonyms = useMemo(() => buildPseudonymIndex(snapshot), [snapshot]);
  const worktree = snapshot?.worktrees.find((candidate) => candidate.ownerAgentId === agent.id) ??
    (agent.worktreeId ? snapshot?.worktrees.find((candidate) => candidate.id === agent.worktreeId) : undefined) ??
    null;

  if (!worktree) {
    return (
      <Panel title="Git">
        <EmptyState
          title="Not available for this tool"
          description="No Git worktree, branch or diff was reported for this agent in the current WorkSession."
        />
      </Panel>
    );
  }

  const project = snapshot?.projects.find((candidate) => candidate.id === worktree.projectId) ?? null;

  return (
    <div className="dr-tab-grid">
      <WorktreeCard agent={agent} />
      <Panel title="Repository" className="dr-card">
        <dl className="dr-facts">
          <div>
            <dt>Project</dt>
            <dd>{project ? maskProjectName(project.name, projectPseudonymIndex(pseudonyms, project.id), privacyMode) : '—'}</dd>
          </div>
          <div>
            <dt>Working tree</dt>
            <dd>{worktree.dirty.value === null ? 'Unknown' : worktree.dirty.value ? 'Dirty' : 'Clean'}</dd>
          </div>
          <div>
            <dt>Changed files</dt>
            <dd>{formatNumber(worktree.changedFiles.value) ?? '—'}</dd>
          </div>
          <div>
            <dt>Line delta</dt>
            <dd className="tabular">
              {`+${formatNumber(worktree.insertions.value) ?? '—'} / −${formatNumber(worktree.deletions.value) ?? '—'}`}
            </dd>
          </div>
          <div>
            <dt>Attribution</dt>
            <dd><Tag tone="neutral">{worktree.attribution.method}</Tag></dd>
          </div>
          <div>
            <dt>Observed</dt>
            <dd>{ageLabel(worktree.attribution.asOf)}</dd>
          </div>
        </dl>
      </Panel>
      <Panel title="Unavailable Git data" className="dr-card">
        <p className="small muted">
          Commit history, test results and review status are only shown when an adapter reports them.
          This dashboard never runs Git commands against your repositories.
        </p>
      </Panel>
    </div>
  );
}
