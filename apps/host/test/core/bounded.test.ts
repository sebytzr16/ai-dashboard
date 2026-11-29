import { describe, expect, it } from 'vitest';
import { EventBus } from '../../src/events/EventBus.js';
import { EventStore } from '../../src/events/EventStore.js';
import { MetricAggregator } from '../../src/metrics/MetricAggregator.js';
import { adapterEvent, normalizedEvent, resetIds, statusProvenance, usagePayload } from './helpers.js';

const payload = { name: 'A', status: 'active' as const, statusProvenance: statusProvenance() };

describe('bounded buffers', () => {
  it('keeps the event ring fixed under a 10k-event burst', () => {
    resetIds();
    const store = new EventStore(64);
    store.reset('s1');
    for (let sequence = 1; sequence <= 10_000; sequence++) {
      store.append(normalizedEvent('agent.started', payload, {
        workSessionId: 's1', agentId: `a${sequence % 50}`, hostSequence: sequence,
      }));
    }
    const recent = store.recent(1000);
    expect(store.count()).toBe(64);
    expect(recent).toHaveLength(64);
    expect(recent[0]?.hostSequence).toBe(9_937);
    expect(recent.at(-1)?.hostSequence).toBe(10_000);
    expect(store.since({ workSessionId: 's1', lastHostSequence: 1 }).kind).toBe('gap');
  });

  it('refuses new work when the pending queue is full', () => {
    resetIds();
    const delivered: number[] = [];
    const bus = new EventBus(() => true, (event) => delivered.push(event.hostSequence), 8, 32, 4096);
    const results: string[] = [];
    for (let index = 0; index < 20; index++) {
      results.push(bus.enqueue(adapterEvent('agent.started', payload, { agentId: `a${index}` })));
    }
    expect(results.filter((result) => result === 'queued')).toHaveLength(8);
    expect(results.filter((result) => result === 'overloaded')).toHaveLength(12);
    expect(bus.pending()).toBe(8);
    bus.flush();
    expect(delivered).toHaveLength(8);
  });

  it('keeps the 1 Hz metric series inside the 30-minute ring', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    // read() prunes on wall clock, so end the burst near now to keep the recent ring.
    const base = Date.now() - 10_000 * 1000;
    for (let index = 0; index < 10_000; index++) {
      aggregator.apply(normalizedEvent('metric.usage', usagePayload('delta', { outputTokens: 5 }), {
        agentId: 'a1', hostSequence: index + 1,
        observedTimestamp: new Date(base + index * 1000).toISOString(),
      }));
    }
    expect(aggregator.count()).toBeLessThanOrEqual(1801);
    const { samples } = aggregator.read();
    expect(samples.length).toBeLessThanOrEqual(512);
    // The dashboard store reads these exact names (store/metrics.ts).
    expect(samples.some((sample) => sample.metric === 'tokensPerSecond' && sample.scope.kind === 'agent')).toBe(true);
    expect(samples.some((sample) => sample.metric === 'totalTokens' && sample.scope.kind === 'workSession')).toBe(true);
  });
});
