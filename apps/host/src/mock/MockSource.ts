import { CAPABILITY_KEYS, SCHEMA_VERSION } from '@aidash/contracts';
import type {
  Adapter, AdapterBackfill, AdapterCapabilities, AdapterEvent, AdapterHealthPayload, ConnectionOptions,
  EventPayloads, EventType, RuntimeSession, Scope,
} from '@aidash/contracts';

export const MOCK_SCENARIOS = ['solo', 'founder', 'swarm20', 'unsupported-telemetry'] as const;
export type MockScenario = (typeof MOCK_SCENARIOS)[number];

interface MockAgent {
  name: string;
  key: string;
  parentKey?: string;
  role?: string;
  model?: string;
  worktree?: string;
}

function agentsFor(scenario: MockScenario): MockAgent[] {
  switch (scenario) {
    case 'solo': return [{ name: 'Demo agent', key: 'solo' }];
    case 'unsupported-telemetry': return [{ name: 'Metadata-only demo agent', key: 'unsupported' }];
    case 'swarm20': return Array.from({ length: 20 }, (_, i) => ({ name: `Demo agent ${i + 1}`, key: `swarm-${i + 1}` }));
    case 'founder': return [
      { name: 'Claude Code', key: 'orchestrator', role: 'Orchestrator' },
      { name: 'Codex', key: 'reviewer', role: 'Reviewer' },
      ...Array.from({ length: 8 }, (_, i) => ({
        name: `OpenCode worker ${i + 1}`, key: `worker-${i + 1}`, parentKey: 'orchestrator',
        role: 'Worker', model: 'DeepSeek', worktree: `demo/worktree-${i + 1}`,
      })),
    ];
  }
}

/** Deterministic, bounded synthetic metadata. W3 owns time-varying scenario streams. */
export class MockSource implements Adapter {
  readonly id = 'mock';
  readonly name = 'Synthetic demo';
  readonly supportedVersions = ['1'];
  private options: ConnectionOptions | null = null;

  constructor(readonly scenario: MockScenario = 'solo') {}

  async detect() {
    return { detected: true, sourceVersion: '1', permissionRequired: false };
  }

  async connect(options: ConnectionOptions): Promise<void> {
    this.options = options;
  }

  async disconnect(): Promise<void> {
    this.options = null;
  }

  async listSessions(): Promise<readonly RuntimeSession[]> {
    const options = this.options;
    if (!options || options.signal.aborted) return [];
    const scopeId = (key: string) => `mock:${options.connectionId}:${key}`;
    return agentsFor(this.scenario).map((agent) => ({
      id: scopeId(agent.key), workSessionId: options.workSessionId, connectionId: options.connectionId,
      sourceSessionId: agent.key, agentIds: [scopeId(agent.key)],
      startedAt: options.boundary.startedAt, lastObservedAt: null,
      ...(agent.worktree ? { worktreeId: scopeId(agent.worktree) } : {}),
    }));
  }

  async backfill(_sinceCursor: string | null, _limit: number): Promise<AdapterBackfill> {
    return { events: [], nextCursor: null, hasMore: false };
  }

  async subscribe(onEvent: (event: AdapterEvent) => void): Promise<() => void> {
    const options = this.options;
    if (!options || options.signal.aborted) throw new Error('Mock source is disconnected');

    const scopeId = (key: string) => `mock:${options.connectionId}:${key}`;
    const statusProvenance = { quality: 'exact', method: 'reported' } as const;
    const emit = <K extends EventType>(type: K, key: string, payload: EventPayloads[NoInfer<K>], scope: Partial<Scope> = {}): void => {
      if (options.signal.aborted) return;
      const agentId = scopeId(key);
      const event = {
        ...scope, type, payload, eventId: `${agentId}:${type}:${scope.taskId ?? 'root'}`, schemaVersion: SCHEMA_VERSION,
        source: { integrationId: 'mock', sourceVersion: '1', connectionId: options.connectionId, sourceSessionId: key, method: 'synthetic' },
        workSessionId: options.workSessionId, runtimeSessionId: agentId, agentId, sourceTimestamp: options.boundary.startedAt,
        severity: type === 'review.rejected' ? 'warning' : 'info', quality: 'exact', containsSensitiveContent: false,
      } as AdapterEvent;
      onEvent(event);
    };

    for (const agent of agentsFor(this.scenario)) {
      const worktreeId = agent.worktree ? scopeId(agent.worktree) : null;
      emit('agent.started', agent.key, {
        name: agent.name, status: 'active', statusProvenance,
        ...(agent.role ? { role: agent.role } : {}),
        ...(agent.model ? { model: agent.model, provider: 'DeepSeek' } : {}),
      }, {
        ...(agent.parentKey ? { parentAgentId: scopeId(agent.parentKey) } : {}),
        ...(worktreeId ? { worktreeId } : {}),
      });
      if (worktreeId) {
        emit('git.changed', agent.key, {
          branch: agent.worktree ?? null, dirty: true, changedFiles: 1, insertions: 12, deletions: 3,
          attribution: statusProvenance,
        }, { worktreeId });
      }
    }

    if (this.scenario === 'founder') {
      const scope = { taskId: scopeId('task:auth'), worktreeId: scopeId('demo/worktree-1') };
      emit('task.assigned', 'orchestrator', { title: 'Implement authentication', ownerAgentId: scopeId('worker-1') }, scope);
      emit('task.started', 'worker-1', { stage: 'implementation' }, scope);
      emit('review.passed', 'worker-1', { stage: 'self-audit', reviewerAgentId: scopeId('worker-1'), provenance: statusProvenance }, scope);
      emit('review.requested', 'worker-1', { stage: 'peer review', reviewerAgentId: scopeId('reviewer'), provenance: statusProvenance }, scope);
      emit('review.rejected', 'reviewer', {
        stage: 'peer review', reviewerAgentId: scopeId('reviewer'), escalationAgentId: scopeId('orchestrator'),
        summary: 'Authentication edge case needs an orchestration decision.', provenance: statusProvenance,
      }, scope);
    }
    return () => {};
  }

  getCapabilities(): AdapterCapabilities {
    const supported = new Set<string>(['sessions', 'status']);
    if (this.scenario === 'founder') {
      for (const key of ['subagents', 'fileChanges', 'worktrees', 'taskRelationships', 'reviewEvents']) supported.add(key);
    }
    return Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, supported.has(key)])) as AdapterCapabilities;
  }

  getHealth(): AdapterHealthPayload {
    return { status: this.options ? 'healthy' : 'disconnected', lastEventAt: null };
  }
}
