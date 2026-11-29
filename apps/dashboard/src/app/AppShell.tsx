import { Activity, Bell, Circle, Clock3, Eye, EyeOff, GitFork, LayoutGrid, Settings } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import type { EndWorkSessionRequest } from '@aidash/contracts';
import { Agent } from '../screens/agent';
import { Overview } from '../screens/overview';
import { Performance } from '../screens/performance';
import { DashboardSettingsScreen } from '../screens/settings';
import { Timeline } from '../screens/timeline';
import { Workflow } from '../screens/workflow';
import { useDashboard } from '../store';

const tabs = [
  { path: '/overview', label: 'Overview', Icon: LayoutGrid },
  { path: '/performance', label: 'Performance', Icon: Activity },
  { path: '/workflow', label: 'Workflow', Icon: GitFork },
  { path: '/timeline', label: 'Timeline', Icon: Clock3 },
] as const;

function readPath(): string {
  return window.location.pathname.replace(/\/$/, '') || '/overview';
}

/** Use with app-local anchor clicks to preserve the live store across views. */
export function navigate(path: string): void {
  window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function screen(path: string): ReactNode {
  switch (path) {
    case '/overview': return <Overview />;
    case '/performance': return <Performance />;
    case '/workflow': return <Workflow />;
    case '/timeline': return <Timeline />;
    case '/settings': return <DashboardSettingsScreen />;
  }
  const agentId = /^\/agents\/([^/]+)$/.exec(path)?.[1];
  if (agentId) {
    try { return <Agent agentId={decodeURIComponent(agentId)} />; }
    catch { return <p>Invalid agent address.</p>; }
  }
  return <p>Page unavailable.</p>;
}

export function AppShell() {
  const [path, setPath] = useState(readPath);
  const [ending, setEnding] = useState(false);
  const [endResult, setEndResult] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const snapshot = useDashboard((state) => state.snapshot);
  const status = useDashboard((state) => state.connection);
  const hasGap = useDashboard((state) => state.hasGap);
  const projectId = useDashboard((state) => state.projectId);
  const selectProject = useDashboard((state) => state.selectProject);
  const privacyMode = useDashboard((state) => state.privacyMode);
  const setPrivacyMode = useDashboard((state) => state.setPrivacyMode);
  const workSessionId = snapshot?.workSession?.id;
  const [confirmedSessionId, setConfirmedSessionId] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => setPath(readPath());
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  function follow(event: MouseEvent<HTMLAnchorElement>): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(event.currentTarget.pathname);
  }

  async function endSession(): Promise<void> {
    if (!confirmedSessionId || ending) return;
    setEnding(true);
    setEndResult('');
    const body: EndWorkSessionRequest = { workSessionId: confirmedSessionId, confirm: 'delete-and-reset' };
    try {
      const response = await fetch('/api/v1/work-sessions/end', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error('Cleanup failed');
      const state = useDashboard.getState();
      if (state.cursor.workSessionId === confirmedSessionId) state.reset();
      dialog.current?.close();
      setEndResult('Ready for a new session.');
    } catch {
      setEndResult('Session cleanup could not be confirmed. Check the connection and try again.');
    } finally {
      setEnding(false);
    }
  }

  return (
    <div className="app-shell">
      <header className="shell-top">
        <a className="shell-brand" href="/overview" onClick={follow}><Activity size={20} aria-hidden="true" /> AI Dashboard</a>
        <select className="shell-control" aria-label="Project" value={projectId ?? ''} onChange={(event) => selectProject(event.target.value || null)}>
          <option value="">All projects</option>
          {snapshot?.projects.map((project, index) => (
            <option key={project.id} value={project.id}>{privacyMode ? `Project ${index + 1}` : project.name}</option>
          ))}
        </select>
        <span className="shell-status" data-status={status} role="status">
          <Circle size={8} fill="currentColor" aria-hidden="true" />
          {status === 'reconnecting' ? 'Reconnecting' : status === 'connected' ? 'Connected' : status === 'connecting' ? 'Connecting' : 'Disconnected'}
        </span>
        <a href="/timeline" aria-label="Alerts" onClick={follow}><Bell size={20} aria-hidden="true" /></a>
        <button className="shell-control" type="button" aria-label="Privacy mode" aria-pressed={privacyMode} onClick={() => setPrivacyMode(!privacyMode)}>
          {privacyMode ? <EyeOff size={20} aria-hidden="true" /> : <Eye size={20} aria-hidden="true" />}
        </button>
        <a href="/settings" aria-label="Settings" aria-current={path === '/settings' ? 'page' : undefined} onClick={follow}><Settings size={20} aria-hidden="true" /></a>
      </header>
      <main className="shell-main">
        {snapshot?.mode === 'demo' && <p className="shell-notice">Demo mode</p>}
        {hasGap && <p className="shell-notice" role="status">Some events are unavailable.</p>}
        {endResult && <p className="shell-notice" role="status">{endResult}</p>}
        {screen(path)}
      </main>
      <nav className="shell-nav" aria-label="Dashboard">
        {tabs.map(({ path: target, Icon, label }) => (
          <a key={target} href={target} onClick={follow} aria-current={path === target ? 'page' : undefined}>
            <Icon size={18} aria-hidden="true" /> {label}
          </a>
        ))}
        {workSessionId && <button className="shell-control shell-end" type="button" onClick={() => {
          setEndResult('');
          setConfirmedSessionId(workSessionId);
          dialog.current?.showModal();
        }}>Done Working for Today</button>}
      </nav>
      <dialog ref={dialog} className="shell-dialog" aria-labelledby="end-title">
        <h2 id="end-title">End this monitoring session?</h2>
        <p>Delete collected prompts, responses, timeline details, notes, and session data from AI Dashboard. Original coding-tool histories, source code, and Git worktrees stay in place.</p>
        {endResult && ending === false && <p role="status">{endResult}</p>}
        <div className="shell-dialog-actions">
          <button className="shell-control" type="button" onClick={() => dialog.current?.close()} disabled={ending}>Cancel</button>
          <button className="shell-control" type="button" onClick={() => void endSession()} disabled={ending}>
            {ending ? 'Deleting…' : 'Delete and reset'}
          </button>
        </div>
      </dialog>
    </div>
  );
}
