import { randomUUID } from 'node:crypto';
import type { EndWorkSessionRequest, EndWorkSessionResponse, StartWorkSessionRequest, WorkSession } from '@aidash/contracts';

type PurgeHook = (session: Readonly<WorkSession>) => void | Promise<void>;
export type PurgePhase = 'pause' | 'purge' | 'reset';

export class WorkSessionManager {
  private session: WorkSession | null = null;
  private readonly hooks: Record<PurgePhase, Set<PurgeHook>> = {
    pause: new Set(), purge: new Set(), reset: new Set(),
  };
  private closing: Promise<EndWorkSessionResponse> | null = null;

  /** Establishes a fresh ID. Source cursors must be captured by the collector before it emits. */
  start(options: StartWorkSessionRequest = {}): WorkSession {
    if (this.session) throw new Error('A WorkSession already exists');
    this.session = {
      id: randomUUID(), startedAt: new Date().toISOString(), status: 'active',
      captureContent: options.captureContent ?? false,
      retainAnonymousAggregates: options.retainAnonymousAggregates ?? false,
    };
    return { ...this.session };
  }

  current(): WorkSession | null {
    return this.session && { ...this.session };
  }

  accepts(workSessionId: string): boolean {
    return this.session?.status === 'active' && this.session.id === workSessionId;
  }

  registerPurgeHook(phase: PurgePhase, hook: PurgeHook): () => void {
    this.hooks[phase].add(hook);
    return () => this.hooks[phase].delete(hook);
  }

  /** Marks closing before yielding. Failed cleanup leaves ingestion blocked and permits retry. */
  end(confirmation: EndWorkSessionRequest): Promise<EndWorkSessionResponse> {
    if (confirmation.confirm !== 'delete-and-reset' || this.session?.id !== confirmation.workSessionId) {
      return Promise.reject(new Error('WorkSession confirmation does not match'));
    }
    if (this.closing) return this.closing;
    this.session.status = 'closing';
    this.closing = this.cleanup({ ...this.session }).finally(() => { this.closing = null; });
    return this.closing;
  }

  private async cleanup(session: WorkSession): Promise<EndWorkSessionResponse> {
    for (const phase of ['pause', 'purge', 'reset'] as const) {
      const results = await Promise.allSettled([...this.hooks[phase]].map(async (hook) => hook(session)));
      if (results.some((result) => result.status === 'rejected')) throw new Error('WorkSession cleanup failed');
    }
    this.session = null;
    return {
      workSessionId: session.id, closedAt: new Date().toISOString(), retainedAnonymousAggregates: false,
    };
  }
}
