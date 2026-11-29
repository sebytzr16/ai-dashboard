import { Plus, Sparkles } from 'lucide-react';
import { useMemo } from 'react';
import { useDashboard } from '../../store';
import { resolvePanels } from '../../store/selectors';
import { navigate } from '../../app/router';
import { requestReconnect } from '../../net/stream';
import {
  EmptyState, SkeletonPanel,
} from '../../components/ui';
import { AgentPanel } from './AgentPanel';
import { GroupPanel } from './GroupPanel';
import { StatRow } from './StatRow';
import { TimelineStrip } from './TimelineStrip';
import './overview.css';

function AddPanelTile() {
  return (
    <button
      type="button"
      className="add-panel"
      onClick={() => navigate('/settings')}
      aria-label="Add panel — choose an agent, group or project in Settings"
    >
      <span className="add-panel-icon" aria-hidden="true"><Plus size={18} /></span>
      <span className="bold">Add panel</span>
      <span className="xs">Choose an agent, group or project in Settings.</span>
    </button>
  );
}

function OverviewSkeleton() {
  return (
    <div className="page" aria-busy="true">
      <div className="stat-grid overview-stats" aria-hidden="true">
        <SkeletonPanel label="Loading summary" />
        <SkeletonPanel label="Loading summary" />
        <SkeletonPanel label="Loading summary" />
      </div>
      <div className="overview-panels" aria-hidden="true">
        <SkeletonPanel label="Loading panel" />
        <SkeletonPanel label="Loading panel" />
      </div>
    </div>
  );
}

export function Overview() {
  const snapshot = useDashboard((state) => state.snapshot);
  const connection = useDashboard((state) => state.connection);
  const configuredPanels = useDashboard((state) => state.configuredPanels);
  const hasData = Boolean(snapshot && (
    snapshot.agents.length > 0 ||
    snapshot.groups.length > 0 ||
    snapshot.recentEvents.length > 0 ||
    snapshot.rollups.length > 0
  ));

  const panels = useMemo(
    () => resolvePanels(snapshot, configuredPanels),
    [snapshot, configuredPanels],
  );

  if (!snapshot) {
    if (connection === 'disconnected' || connection === 'reconnecting') {
      return (
        <div className="page">
          <EmptyState
            title="Waiting for the host"
            description="The dashboard has no snapshot yet. Keep the host service running on this computer and reconnect."
            action={<button type="button" className="btn btn-primary" onClick={requestReconnect}>Retry now</button>}
          />
        </div>
      );
    }
    return <OverviewSkeleton />;
  }

  if (!hasData) {
    return (
      <div className="page">
        <EmptyState
          title="No agents detected yet"
          description="Connect a coding tool or start the demo source, then keep a WorkSession open while you work. Panels appear automatically once activity arrives."
          icon={<Sparkles size={20} />}
          action={<a className="btn btn-primary" href="/settings" onClick={(event) => {
            event.preventDefault();
            navigate('/settings');
          }}>Open settings</a>}
        />
      </div>
    );
  }

  return (
    <div className="page">
      <StatRow />
      <div className="overview-panels" aria-label="Monitoring panels">
        {panels.map((panel) => {
          if (panel.target?.kind === 'agent') {
            return <AgentPanel key={panel.panelId} agentId={panel.target.id} />;
          }
          if (panel.target?.kind === 'group') {
            return <GroupPanel key={panel.panelId} groupId={panel.target.id} />;
          }
          return <AddPanelTile key={panel.panelId} />;
        })}
      </div>
      <TimelineStrip />
    </div>
  );
}
