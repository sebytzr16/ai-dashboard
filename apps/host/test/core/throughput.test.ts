import { describe, expect, it } from 'vitest';
import { Projection } from '../../src/state/Projection.js';
import { normalizedEvent, resetIds, statusProvenance, usagePayload, WS } from './helpers.js';

const base = Date.now();
const at = (offsetMs: number) => new Date(base + offsetMs).toISOString();

function agentRollup(projection: Projection) {
  return projection.snapshot(null, []).rollups.find(
    (rollup) => rollup.scope.kind === 'agent' && rollup.scope.id === 'a1',
  );
}

describe('throughput labelling', () => {
  it('labels a measured streaming interval as streaming throughput', () => {
    resetIds();
    const projection = new Projection();
    projection.reset(WS);
    projection.apply(normalizedEvent('agent.started', {
      name: 'A', status: 'active', statusProvenance: statusProvenance(),
    }, { agentId: 'a1', hostSequence: 1, observedTimestamp: at(0) }));
    projection.apply(normalizedEvent('response.started', { messageId: 'm1' }, {
      agentId: 'a1', hostSequence: 2, observedTimestamp: at(0),
    }));
    projection.apply(normalizedEvent('metric.usage', usagePayload('delta', { outputTokens: 100 }), {
      agentId: 'a1', hostSequence: 3, observedTimestamp: at(1000),
    }));
    projection.apply(normalizedEvent('response.completed', { messageId: 'm1', durationMs: 2000 }, {
      agentId: 'a1', hostSequence: 4, observedTimestamp: at(2000),
    }));

    const throughput = agentRollup(projection)?.tokensPerSecond;
    expect(throughput?.value).toBeCloseTo(50, 5);
    expect(throughput?.quality).toBe('derived');
    expect(throughput?.note).toContain('streaming');
  });

  it('labels completion-only timing as average response throughput', () => {
    resetIds();
    const projection = new Projection();
    projection.reset(WS);
    projection.apply(normalizedEvent('agent.started', {
      name: 'A', status: 'active', statusProvenance: statusProvenance(),
    }, { agentId: 'a1', hostSequence: 1, observedTimestamp: at(0) }));
    projection.apply(normalizedEvent('metric.usage', usagePayload('delta', { outputTokens: 100 }), {
      agentId: 'a1', hostSequence: 2, observedTimestamp: at(0),
    }));
    projection.apply(normalizedEvent('response.completed', { messageId: 'm1', durationMs: 2000 }, {
      agentId: 'a1', hostSequence: 3, observedTimestamp: at(0),
    }));

    const throughput = agentRollup(projection)?.tokensPerSecond;
    expect(throughput?.value).toBeCloseTo(50, 5);
    expect(throughput?.quality).toBe('derived');
    expect(throughput?.note).toContain('average response');
  });

  it('reports unavailable throughput when no generation interval was measured', () => {
    resetIds();
    const projection = new Projection();
    projection.reset(WS);
    projection.apply(normalizedEvent('agent.started', {
      name: 'A', status: 'active', statusProvenance: statusProvenance(),
    }, { agentId: 'a1', hostSequence: 1 }));

    const throughput = agentRollup(projection)?.tokensPerSecond;
    expect(throughput?.value).toBeNull();
    expect(throughput?.quality).toBe('unavailable');
  });
});
