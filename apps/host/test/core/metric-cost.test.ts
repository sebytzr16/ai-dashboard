import { describe, expect, it } from 'vitest';
import { MetricAggregator } from '../../src/metrics/MetricAggregator.js';
import { DEMO_PRICE_NOTE, DEMO_PRICE_TABLE } from '../../src/metrics/demoPrices.js';
import { normalizedEvent, resetIds, usagePayload } from './helpers.js';

// read() prunes against wall-clock time, so observed timestamps must stay inside the
// default bucket window instead of being a fixed date that ages out of it.
const BASE = Date.now() - 60_000;
const WS = 'ws:metrics';

function usage(
  agentId: string,
  model: string | null,
  inputTokens: number,
  outputTokens: number,
  sequence: number,
  offsetMs = 0,
  mode: 'cumulative' | 'delta' = 'cumulative',
) {
  return normalizedEvent('metric.usage', usagePayload(mode, {
    usageKey: `${agentId}:usage`,
    counterEpoch: 'e1',
    inputTokens,
    outputTokens,
    ...(model ? { model } : {}),
  }), {
    agentId,
    hostSequence: sequence,
    workSessionId: WS,
    observedTimestamp: new Date(BASE + offsetMs).toISOString(),
  });
}

function costOf(samples: ReturnType<MetricAggregator['read']>['samples'], kind: 'agent' | 'workSession', id: string) {
  return samples.find((sample) => sample.metric === 'cost' && sample.scope.kind === kind && sample.scope.id === id);
}

describe('estimated demo cost', () => {
  it('publishes an estimated per-agent and WorkSession cost with a pricing note', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    aggregator.apply(usage('a1', 'deepseek-v4.1-flash', 1000, 500, 1));
    aggregator.apply(usage('a2', 'gpt-6.2-sol', 2000, 1000, 2));

    const { samples } = aggregator.read();
    const flash = DEMO_PRICE_TABLE['deepseek-v4.1-flash']!;
    const sol = DEMO_PRICE_TABLE['gpt-6.2-sol']!;
    const first = (1000 * flash.inputPerMillion + 500 * flash.outputPerMillion) / 1_000_000;
    const second = (2000 * sol.inputPerMillion + 1000 * sol.outputPerMillion) / 1_000_000;

    const a1 = costOf(samples, 'agent', 'a1');
    expect(a1?.measurement.value).toBeCloseTo(first, 8);
    expect(a1?.measurement.quality).toBe('estimated');
    expect(a1?.unit).toBe('currency');
    expect(a1?.currency).toBe('USD');
    expect(a1?.assumptions).toBe(DEMO_PRICE_NOTE);

    const a2 = costOf(samples, 'agent', 'a2');
    expect(a2?.measurement.value).toBeCloseTo(second, 8);

    const session = samples.find((sample) => sample.metric === 'cost' && sample.scope.kind === 'workSession');
    expect(session?.measurement.value).toBeCloseTo(first + second, 8);
    expect(session?.measurement.quality).toBe('estimated');
    expect(session?.measurement.note).toMatch(/estimate/i);
  });

  it('keeps cost unavailable for an unpriced model instead of guessing zero', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    aggregator.apply(usage('a1', null, 500, 500, 1));

    const { samples } = aggregator.read();
    expect(costOf(samples, 'agent', 'a1')).toBeUndefined();
    expect(samples.some((sample) => sample.metric === 'cost' && sample.scope.kind === 'workSession')).toBe(false);
  });

  it('tracks cumulative counters, not the sum of every report', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    aggregator.apply(usage('a1', 'deepseek-v4.1-flash', 1000, 1000, 1, 0));
    aggregator.apply(usage('a1', 'deepseek-v4.1-flash', 3000, 3000, 2, 1000));

    const price = DEMO_PRICE_TABLE['deepseek-v4.1-flash']!;
    const expected = (3000 * price.inputPerMillion + 3000 * price.outputPerMillion) / 1_000_000;
    const { samples } = aggregator.read();
    expect(costOf(samples, 'agent', 'a1')?.measurement.value).toBeCloseTo(expected, 8);
  });

  it('accumulates delta-mode usage reports', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    aggregator.apply(usage('a1', 'deepseek-v4.1-flash', 1000, 0, 1, 0, 'delta'));
    aggregator.apply(usage('a1', 'deepseek-v4.1-flash', 1000, 0, 2, 1000, 'delta'));

    const price = DEMO_PRICE_TABLE['deepseek-v4.1-flash']!;
    const { samples } = aggregator.read();
    expect(costOf(samples, 'agent', 'a1')?.measurement.value)
      .toBeCloseTo((2000 * price.inputPerMillion) / 1_000_000, 8);
  });
});

describe('per-agent series coverage', () => {
  it('keeps a tokensPerSecond series for every agent inside the sample budget', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    const agentIds = Array.from({ length: 12 }, (_, index) => `agent-${index + 1}`);
    let sequence = 0;
    for (let second = 0; second < 20; second++) {
      for (const agentId of agentIds) {
        aggregator.apply(usage(agentId, 'deepseek-v4.1-flash', 10, 10, ++sequence, second * 1000, 'delta'));
      }
    }

    const { samples } = aggregator.read();
    expect(samples.length).toBeLessThanOrEqual(460);
    const withSeries = new Set(
      samples
        .filter((sample) => sample.metric === 'tokensPerSecond' && sample.scope.kind === 'agent')
        .map((sample) => sample.scope.id),
    );
    for (const agentId of agentIds) expect(withSeries.has(agentId)).toBe(true);
    // The WorkSession trend still receives points.
    expect(samples.some((sample) => sample.metric === 'totalTokens' && sample.scope.kind === 'workSession')).toBe(true);
  });
});
