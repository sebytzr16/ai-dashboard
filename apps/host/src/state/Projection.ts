import { SCHEMA_VERSION } from '@aidash/contracts';
import type { AgentInstance, DashboardSnapshot, NormalizedEvent, WorkSession } from '@aidash/contracts';

export class Projection {
  private readonly agents = new Map<string, AgentInstance>();
  private throughHostSequence = 0;
  private workSessionId: string | null = null;

  /** Extend with usage reconciliation by semantic key/epoch and non-overlapping parent/child attribution. */
  apply(event: NormalizedEvent): void {
    if (event.workSessionId !== this.workSessionId || event.hostSequence <= this.throughHostSequence) return;
    this.throughHostSequence = event.hostSequence;
    if (!event.agentId || !['agent.started', 'agent.status', 'agent.idle', 'agent.stopped'].includes(event.type)) return;
    if (!('statusProvenance' in event.payload)) return;

    const previous = this.agents.get(event.agentId);
    if (!previous && this.agents.size >= 256) return;
    const runtimeSessionIds = new Set(previous?.runtimeSessionIds);
    if (event.runtimeSessionId && runtimeSessionIds.size < 32) runtimeSessionIds.add(event.runtimeSessionId);
    this.agents.set(event.agentId, {
      ...previous,
      id: event.agentId,
      workSessionId: event.workSessionId,
      connectionId: event.source.connectionId,
      name: event.payload.name ?? previous?.name ?? event.agentId,
      runtimeSessionIds: [...runtimeSessionIds],
      parentAgentId: event.parentAgentId ?? previous?.parentAgentId ?? null,
      status: event.payload.status,
      statusProvenance: event.payload.statusProvenance,
      lastObservedAt: event.observedTimestamp,
      ...(event.projectId ? { projectId: event.projectId } : {}),
      ...(event.worktreeId ? { worktreeId: event.worktreeId } : {}),
      ...(event.payload.role ? { role: event.payload.role } : {}),
      ...(event.payload.model ? { model: event.payload.model } : {}),
      ...(event.payload.provider ? { provider: event.payload.provider } : {}),
    });
  }

  /** Clears session-scoped state, retaining the host high-water mark. */
  reset(workSessionId: string | null): void {
    this.agents.clear();
    this.workSessionId = workSessionId;
  }

  snapshot(workSession: WorkSession | null, recentEvents: readonly NormalizedEvent[]): DashboardSnapshot {
    const closing = workSession?.status === 'closing';
    return {
      schemaVersion: SCHEMA_VERSION, mode: 'demo', asOf: new Date().toISOString(),
      throughHostSequence: this.throughHostSequence, workSession,
      integrations: [], connections: [], projects: [], runtimeSessions: [],
      agents: closing ? [] : [...this.agents.values()], groups: [], panels: [
        { id: 'panel:1', slot: 1, target: null }, { id: 'panel:2', slot: 2, target: null },
        { id: 'panel:3', slot: 3, target: null }, { id: 'panel:4', slot: 4, target: null },
      ],
      tasks: [], worktrees: [], alerts: [], notes: [], rollups: [], samples: [],
      recentEvents: closing ? [] : recentEvents,
    };
  }
}
