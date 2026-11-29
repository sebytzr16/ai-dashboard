import { describe, expect, it } from 'vitest';
import type { WorkSession } from '@aidash/contracts';
import { Projection } from '../../src/state/Projection.js';
import { normalizedEvent, resetIds, statusProvenance, WS } from './helpers.js';

const ACTIVE_SESSION: WorkSession = {
  id: WS,
  startedAt: '2026-11-28T09:00:00.000Z',
  status: 'active',
  captureContent: false,
  retainAnonymousAggregates: false,
};

describe('tool failure rollups', () => {
  it('counts only failed calls whose outcome is an error', () => {
    resetIds();
    const projection = new Projection();
    projection.reset(WS);
    projection.apply(normalizedEvent('agent.started', {
      status: 'active', statusProvenance: statusProvenance(),
    }, {
      agentId: 'agent:errors', connectionId: 'adapter:opencode', integrationId: 'opencode', hostSequence: 1,
    }));
    projection.apply(normalizedEvent('tool.failed', { tool: 'read', outcome: 'denied' }, {
      agentId: 'agent:errors', hostSequence: 2,
    }));
    projection.apply(normalizedEvent('tool.failed', { tool: 'write', outcome: 'interrupted' }, {
      agentId: 'agent:errors', hostSequence: 3,
    }));
    projection.apply(normalizedEvent('tool.failed', { tool: 'bash', outcome: 'cancelled' }, {
      agentId: 'agent:errors', hostSequence: 4,
    }));
    projection.apply(normalizedEvent('tool.failed', { tool: 'edit', outcome: 'error' }, {
      agentId: 'agent:errors', hostSequence: 5,
    }));
    // Older adapters omit the outcome; those calls still count as failures.
    projection.apply(normalizedEvent('tool.failed', { tool: 'grep' }, {
      agentId: 'agent:errors', hostSequence: 6,
    }));

    const snapshot = projection.snapshot(ACTIVE_SESSION, []);
    const rollup = snapshot.rollups.find((entry) =>
      entry.scope.kind === 'agent' && entry.scope.id === 'agent:errors');
    expect(rollup?.errors.value).toBe(2);
  });
});
