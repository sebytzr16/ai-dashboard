import { describe, expect, it } from 'vitest';
import { EventBus } from '../../src/events/EventBus.js';
import { Projection } from '../../src/state/Projection.js';
import { adapterEvent, normalizedEvent, resetIds, usagePayload, WS } from './helpers.js';

describe('usage deduplication', () => {
  it('counts a repeated cumulative usage update once at the bus boundary', () => {
    resetIds();
    const delivered: number[] = [];
    const bus = new EventBus(() => true, (event) => delivered.push(event.hostSequence));
    const base = { usageKey: 'turn-1', counterEpoch: 'e1' };
    const first = adapterEvent('metric.usage', usagePayload('cumulative', { ...base, outputTokens: 100 }), { agentId: 'a1' });
    const replay = adapterEvent('metric.usage', usagePayload('cumulative', { ...base, outputTokens: 100 }), { agentId: 'a1' });
    const advance = adapterEvent('metric.usage', usagePayload('cumulative', { ...base, outputTokens: 150 }), { agentId: 'a1' });

    expect(bus.enqueue(first)).toBe('queued');
    expect(bus.enqueue(replay)).toBe('semantic_duplicate');
    expect(bus.enqueue(advance)).toBe('queued');
    bus.flush();

    expect(delivered).toEqual([1, 2]);
    expect(bus.statsSnapshot().semanticDuplicates).toBe(1);
  });

  it('does not add a repeated cumulative snapshot twice in the projection', () => {
    resetIds();
    const projection = new Projection();
    projection.reset(WS);
    const payload = usagePayload('cumulative', { usageKey: 'turn-1', outputTokens: 100, inputTokens: 10 });
    projection.apply(normalizedEvent('metric.usage', payload, { agentId: 'a1', hostSequence: 1 }));
    projection.apply(normalizedEvent('metric.usage', payload, { agentId: 'a1', hostSequence: 2 }));
    projection.apply(normalizedEvent('agent.started', { name: 'A1', status: 'active', statusProvenance: { quality: 'exact', method: 'reported' } }, { agentId: 'a1', hostSequence: 3 }));

    const snapshot = projection.snapshot(null, []);
    const agentRollup = snapshot.rollups.find((rollup) => rollup.scope.kind === 'agent' && rollup.scope.id === 'a1');
    expect(agentRollup?.outputTokens.value).toBe(100);
    expect(agentRollup?.inputTokens.value).toBe(10);
  });
});
