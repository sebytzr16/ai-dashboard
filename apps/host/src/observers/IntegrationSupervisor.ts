import type { Adapter, AdapterEvent } from '@aidash/contracts';
import type { AdapterRegistry } from '../adapters/registry.js';
import type { IntegrationEnablement } from './IntegrationEnablement.js';

export interface SupervisedSession {
  id: string;
  startedAt: string;
  captureContent: boolean;
}

interface RunningSupervision {
  controller: AbortController;
  detach: () => void;
  adapter: Adapter | null;
}

const INITIAL_RESTART_DELAY_MS = 1_000;
const RESTART_MAX_DELAY_MS = 30_000;

/**
 * Keeps one passive adapter instance per registered integration alive for the
 * active WorkSession. Disabling an integration aborts its instance and unsubscribes
 * its listener; the intake filter also drops anything the adapter still emits.
 */
export class IntegrationSupervisor {
  private readonly running = new Map<string, RunningSupervision>();
  private session: SupervisedSession | null = null;
  private sessionSignal: AbortSignal | null = null;

  constructor(
    private readonly registry: AdapterRegistry,
    private readonly enablement: IntegrationEnablement,
    private readonly onEvent: (event: AdapterEvent) => void,
  ) {}

  /** Starts every enabled adapter for a fresh WorkSession. Disabled ones stay stopped. */
  startSession(session: SupervisedSession, sessionSignal: AbortSignal): void {
    this.stopAll();
    if (sessionSignal.aborted) return;
    this.session = session;
    this.sessionSignal = sessionSignal;
    for (const adapterId of this.registry.ids()) this.start(adapterId);
  }

  /** Starts supervision for one adapter unless it is already running or not enabled. */
  start(adapterId: string, startedAt?: string): void {
    const session = this.session;
    const sessionSignal = this.sessionSignal;
    if (!session || !sessionSignal || sessionSignal.aborted) return;
    if (this.running.has(adapterId)) return;
    if (!this.enablement.isEnabledForAdapter(adapterId)) return;

    const controller = new AbortController();
    const abort = (): void => controller.abort();
    sessionSignal.addEventListener('abort', abort, { once: true });
    const supervision: RunningSupervision = {
      controller,
      detach: () => sessionSignal.removeEventListener('abort', abort),
      adapter: null,
    };
    this.running.set(adapterId, supervision);

    void this.registry.supervise(adapterId, async (adapter) => {
      if (controller.signal.aborted) throw new Error('Adapter supervision was stopped');
      await adapter.connect({
        connectionId: `adapter:${adapterId}`,
        workSessionId: session.id,
        boundary: { startedAt: startedAt ?? session.startedAt, sourceCursor: null },
        captureContent: session.captureContent,
        signal: controller.signal,
      });
      const unsubscribe = await adapter.subscribe((event) => {
        // A stopped instance may still emit after a replacement has started.
        if (controller.signal.aborted) return;
        this.onEvent(event);
      });
      return () => unsubscribe();
    }, {
      signal: controller.signal,
      initialDelayMs: INITIAL_RESTART_DELAY_MS,
      restartMaxDelayMs: RESTART_MAX_DELAY_MS,
      onReady: (adapter) => { supervision.adapter = adapter; },
    }).catch(() => undefined).finally(() => this.finish(adapterId, controller));
  }

  currentAdapter(adapterId: string): Adapter | null {
    return this.running.get(adapterId)?.adapter ?? null;
  }

  /** Stops one adapter: unsubscribes, disconnects and drops any late events. */
  stop(adapterId: string): void {
    const current = this.running.get(adapterId);
    if (!current) return;
    this.running.delete(adapterId);
    current.detach();
    current.controller.abort();
  }

  stopAll(): void {
    for (const adapterId of [...this.running.keys()]) this.stop(adapterId);
    this.session = null;
    this.sessionSignal = null;
  }

  private finish(adapterId: string, controller: AbortController): void {
    const current = this.running.get(adapterId);
    if (current?.controller !== controller) return;
    current.detach();
    this.running.delete(adapterId);
  }
}
