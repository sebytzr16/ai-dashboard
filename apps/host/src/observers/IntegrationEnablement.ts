import type { AdapterEvent, Connection, Id } from '@aidash/contracts';

export interface IntegrationEnablementState {
  enabled: boolean;
  connection: Connection | null;
}

export type IntegrationEnablementListener = (integrationId: Id, enabled: boolean, wasDisabled: boolean) => void;

export const DEMO_INTEGRATIONS: ReadonlyMap<Id, Id> = new Map([
  ['demo-claude-code', 'claude'],
  ['demo-codex', 'codex'],
  ['demo-opencode', 'opencode'],
]);

/**
 * Integrations whose adapters stay stopped until the user explicitly enables
 * them. Newly registered transcript adapters must not read anything on a fresh
 * install; the long-standing default integrations keep their enabled-unless-
 * disabled behaviour.
 */
export const OPT_IN_INTEGRATIONS: readonly Id[] = [
  'gemini', 'qwen', 'copilot', 'lmstudio', 'cline', 'roo', 'kilo',
];

/**
 * Whether a registered adapter serves an integration label. Discovery reports the
 * Claude integration as `claude` while its passive adapter registers as
 * `claude-code`, so a dashed adapter suffix is treated as an alias of the label.
 */
export function adapterServesIntegration(adapterId: Id, integrationId: Id): boolean {
  return adapterId === integrationId || adapterId.startsWith(`${integrationId}-`);
}

/**
 * Authoritative per-integration enablement shared by the connect route, the host
 * event intake and the adapter supervisor. It lives for the host process, so a
 * disabled integration stays disabled across WorkSession boundaries.
 */
export class IntegrationEnablement {
  private readonly states = new Map<Id, IntegrationEnablementState>();
  private readonly listeners = new Set<IntegrationEnablementListener>();

  get(integrationId: Id): IntegrationEnablementState | null {
    return this.states.get(integrationId) ?? null;
  }

  /** Snapshot of the recorded states for snapshot/health views. */
  entries(): ReadonlyArray<readonly [Id, IntegrationEnablementState]> {
    return [...this.states.entries()];
  }

  isDisabled(integrationId: Id): boolean {
    return this.states.get(integrationId)?.enabled === false;
  }

  /** True when any recorded integration label for this adapter is disabled. */
  isDisabledForAdapter(adapterId: Id): boolean {
    for (const [integrationId, state] of this.states) {
      if (!state.enabled && adapterServesIntegration(adapterId, integrationId)) return true;
    }
    return false;
  }

  /**
   * Whether an adapter may start for the active WorkSession. Adapters serving an
   * opt-in integration start only after an explicit enable of that integration;
   * every other adapter keeps the default enabled-unless-disabled behaviour.
   */
  isEnabledForAdapter(adapterId: Id): boolean {
    if (this.isDisabledForAdapter(adapterId)) return false;
    const optInLabels = OPT_IN_INTEGRATIONS.filter((integrationId) => adapterServesIntegration(adapterId, integrationId));
    if (optInLabels.length === 0) return true;
    return optInLabels.some((integrationId) => this.states.get(integrationId)?.enabled === true);
  }

  /** True while the integration label (or an adapter that serves it) is enabled. */
  acceptsIntegration(integrationId: Id): boolean {
    const label = DEMO_INTEGRATIONS.get(integrationId) ?? integrationId;
    if (this.isDisabled(label) || this.isDisabledForAdapter(label)) return false;
    // Defense in depth: opt-in integrations are accepted only after an explicit enable.
    return this.isEnabledForAdapter(label);
  }

  acceptsEvent(event: AdapterEvent): boolean {
    return this.acceptsIntegration(event.source.integrationId);
  }

  /** Records a state change and notifies listeners only when enablement actually flips. */
  record(integrationId: Id, enabled: boolean, connection: Connection | null): void {
    const previous = this.states.get(integrationId);
    this.states.set(integrationId, { enabled, connection });
    if (previous?.enabled === enabled) return;
    for (const listener of [...this.listeners]) listener(integrationId, enabled, previous?.enabled === false);
  }

  onChange(listener: IntegrationEnablementListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
