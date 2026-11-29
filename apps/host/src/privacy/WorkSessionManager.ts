import { randomUUID } from 'node:crypto';
import type { EndWorkSessionRequest, EndWorkSessionResponse, StartWorkSessionRequest, WorkSession } from '@aidash/contracts';

type PurgeHook = (session: Readonly<WorkSession>) => void | Promise<void>;
type PurgeVerification = (session: Readonly<WorkSession>) => boolean | Promise<boolean>;
export type PurgePhase = 'pause' | 'purge' | 'reset';

export class WorkSessionManager {
  private session: WorkSession | null = null;
  private readonly hooks: Record<PurgePhase, Set<PurgeHook>> = {
    pause: new Set(), purge: new Set(), reset: new Set(),
  };
  private readonly verifications = new Set<PurgeVerification>();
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

  isClosing(): boolean {
    return this.session?.status === 'closing';
  }

  registerPurgeHook(phase: PurgePhase, hook: PurgeHook): () => void {
    this.hooks[phase].add(hook);
    return () => this.hooks[phase].delete(hook);
  }

  /** Purge verification must prove counts are zero before success is reported. */
  registerVerification(check: PurgeVerification): () => void {
    this.verifications.add(check);
    return () => this.verifications.delete(check);
  }

  /** Marks closing before yielding. Failed cleanup leaves ingestion blocked and permits retry. */
  end(confirmation: EndWorkSessionRequest): Promise<EndWorkSessionResponse> {
    const session = this.session;
    if (confirmation.confirm !== 'DELETE' || !session || session.id !== confirmation.workSessionId) {
      return Promise.reject(new Error('WorkSession confirmation does not match'));
    }
    if (this.closing) return this.closing;
    // Atomic transition before any await: intake checks `accepts`, which now fails.
    session.status = 'closing';
    this.closing = this.cleanup({ ...session }).finally(() => { this.closing = null; });
    return this.closing;
  }

  /** After the host has cleared volatile data, release a failed automatic boundary. */
  discardFailedRotation(workSessionId: string): void {
    if (this.closing || this.session?.id !== workSessionId || this.session.status !== 'closing') {
      throw new Error('WorkSession is not a failed rotation');
    }
    this.session = null;
  }

  private async cleanup(session: WorkSession): Promise<EndWorkSessionResponse> {
    // Steps 2-4: pause collection, purge session state, reset live buffers.
    for (const phase of ['pause', 'purge', 'reset'] as const) {
      const results = await Promise.allSettled([...this.hooks[phase]].map(async (hook) => hook(session)));
      if (results.some((result) => result.status === 'rejected')) throw new Error('WorkSession cleanup failed');
    }
    // Step 5: verify before reporting success.
    const checks = await Promise.all([...this.verifications].map(async (check) => {
      try {
        return await check(session);
      } catch {
        return false;
      }
    }));
    if (checks.some((passed) => !passed)) throw new Error('WorkSession purge verification failed');

    this.session = null;
    return {
      workSessionId: session.id,
      closedAt: new Date().toISOString(),
      retainedAnonymousAggregates: session.retainAnonymousAggregates,
    };
  }
}
