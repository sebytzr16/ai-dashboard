import { describe, expect, it } from 'vitest';
import { Projection } from '../../src/state/Projection.js';
import { normalizedEvent, resetIds, statusProvenance, WS } from './helpers.js';

describe('context percentage', () => {
  it('reports null percent when capacity is unknown and a derived percent when both are known', () => {
    resetIds();
    const projection = new Projection();
    projection.reset(WS);
    projection.apply(normalizedEvent('agent.started', {
      name: 'A', status: 'active', statusProvenance: statusProvenance(),
    }, { agentId: 'a1', hostSequence: 1 }));

    projection.apply(normalizedEvent('metric.context', { usedTokens: 1000, maxTokens: null }, {
      agentId: 'a1', hostSequence: 2,
    }));
    let snapshot = projection.snapshot(null, []);
    let sample = snapshot.samples.find((item) => item.metric === 'context.percent' && item.agentId === 'a1');
    expect(sample?.measurement.value).toBeNull();
    expect(sample?.measurement.quality).toBe('unavailable');

    projection.apply(normalizedEvent('metric.context', { usedTokens: 1000, maxTokens: 2000 }, {
      agentId: 'a1', hostSequence: 3,
    }));
    snapshot = projection.snapshot(null, []);
    sample = snapshot.samples.find((item) => item.metric === 'context.percent' && item.agentId === 'a1');
    expect(sample?.measurement.value).toBe(50);
    expect(sample?.measurement.quality).toBe('derived');
    expect(sample?.unit).toBe('percent');
  });
});
