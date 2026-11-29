import { create } from 'zustand';
import type { DashboardSnapshot, MetricSample, NormalizedEvent, StreamCursor } from '@aidash/contracts';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

interface DashboardStore {
  snapshot: DashboardSnapshot | null;
  events: readonly NormalizedEvent[];
  samples: readonly MetricSample[];
  cursor: StreamCursor;
  connection: ConnectionState;
  hasGap: boolean;
  projectId: string | null;
  privacyMode: boolean;
  setConnection(connection: ConnectionState): void;
  selectProject(projectId: string | null): void;
  setPrivacyMode(privacyMode: boolean): void;
  applySnapshot(snapshot: DashboardSnapshot): void;
  applyBatch(events: readonly NormalizedEvent[], cursor: StreamCursor): void;
  applyMetrics(samples: readonly MetricSample[], workSessionId: string | null): void;
  reset(hasGap?: boolean): void;
}

const EMPTY_CURSOR: StreamCursor = { workSessionId: null, lastHostSequence: null };
const MAX_EVENTS = 256;
const MAX_SAMPLES = 600;

function mergeEvents(previous: readonly NormalizedEvent[], next: readonly NormalizedEvent[]): NormalizedEvent[] {
  const byId = new Map([...previous, ...next].map((event) => [event.eventId, event]));
  return [...byId.values()].sort((a, b) => a.hostSequence - b.hostSequence).slice(-MAX_EVENTS);
}

export const useDashboard = create<DashboardStore>((set) => ({
  snapshot: null, events: [], samples: [], cursor: EMPTY_CURSOR, connection: 'connecting',
  hasGap: false, projectId: null, privacyMode: false,
  setConnection: (connection) => set({ connection }),
  selectProject: (projectId) => set({ projectId }),
  setPrivacyMode: (privacyMode) => set({ privacyMode }),
  applySnapshot: (snapshot) => set((state) => {
    const workSessionId = snapshot.workSession?.id ?? null;
    const sameSession = workSessionId === state.cursor.workSessionId;
    return {
      snapshot,
      events: mergeEvents(sameSession && snapshot.workSession?.status === 'active' ? state.events : [], snapshot.recentEvents),
      samples: snapshot.samples.slice(-MAX_SAMPLES),
      projectId: snapshot.projects.some(({ id }) => id === state.projectId) ? state.projectId : null,
      cursor: { workSessionId, lastHostSequence: snapshot.throughHostSequence },
    };
  }),
  applyBatch: (events, cursor) => set((state) => {
    if (state.cursor.workSessionId !== cursor.workSessionId ||
        (cursor.lastHostSequence ?? 0) < (state.cursor.lastHostSequence ?? 0)) return state;
    return { events: mergeEvents(state.events, events), cursor };
  }),
  applyMetrics: (samples, workSessionId) => set((state) =>
    state.cursor.workSessionId === workSessionId
      ? { samples: [...state.samples, ...samples].slice(-MAX_SAMPLES) }
      : state),
  reset: (hasGap = false) => set({ snapshot: null, events: [], samples: [], cursor: EMPTY_CURSOR, projectId: null, hasGap }),
}));
