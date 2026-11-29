import { describe, expect, it } from 'vitest';
import { Projection } from '../../src/state/Projection.js';
import { normalizedEvent, resetIds, statusProvenance, usagePayload, WS } from './helpers.js';

describe('parent/child aggregation', () => {
  it('does not double count 8 workers covered by an inclusive parent', () => {
    resetIds();
    const projection = new Projection();
    projection.reset(WS);
    let sequence = 0;
    const started = (id: string, parentAgentId?: string) => {
      projection.apply(normalizedEvent('agent.started', {
        name: id, status: 'active', statusProvenance: statusProvenance(),
      }, { agentId: id, ...(parentAgentId ? { parentAgentId } : {}), hostSequence: ++sequence }));
    };
    const usage = (id: string, outputTokens: number, attribution?: 'includes_descendants') => {
      projection.apply(normalizedEvent('metric.usage', usagePayload('cumulative', {
        usageKey: `turn:${id}`, counterEpoch: 'e1', outputTokens,
        ...(attribution ? { attribution } : {}),
      }), { agentId: id, hostSequence: ++sequence }));
    };

    started('parent-1');
    started('parent-2');
    started('parent-3');
    for (let index = 1; index <= 8; index++) started(`worker-${index}`, 'parent-1');

    // The first parent reports totals that already include its eight workers.
    usage('parent-1', 1000, 'includes_descendants');
    usage('parent-2', 50);
    usage('parent-3', 50);
    for (let index = 1; index <= 8; index++) usage(`worker-${index}`, 100);

    const snapshot = projection.snapshot(null, []);
    const workSession = snapshot.rollups.find((rollup) => rollup.scope.kind === 'workSession');
    expect(workSession?.outputTokens.value).toBe(1100);
    expect(workSession?.outputTokens.quality).toBe('exact');

    const parentRollup = snapshot.rollups.find((rollup) => rollup.scope.kind === 'agent' && rollup.scope.id === 'parent-1');
    expect(parentRollup?.outputTokens.value).toBe(1000);

    const workerRollup = snapshot.rollups.find((rollup) => rollup.scope.kind === 'agent' && rollup.scope.id === 'worker-1');
    expect(workerRollup?.outputTokens.value).toBe(100);

    const groupRollup = snapshot.rollups.find((rollup) => rollup.scope.kind === 'group' && rollup.scope.id === 'group:parent-1');
    expect(groupRollup?.outputTokens.value).toBe(800);
    expect(snapshot.groups.find((group) => group.id === 'group:parent-1')?.agentIds).toHaveLength(8);
  });
});
