import { describe, expect, it } from 'vitest';
import { MetricAggregator } from '../../src/metrics/MetricAggregator.js';
import { DEMO_PRICE_TABLE } from '../../src/metrics/demoPrices.js';
import { normalizedEvent, resetIds, usagePayload } from './helpers.js';

const BASE = Date.parse('2026-11-28T00:00:00.000Z');
const DEFAULT_WS = 'ws:series';

interface UsageOptions {
  agentId: string;
  sequence: number;
  workSessionId?: string;
  offsetMs?: number;
  mode?: 'cumulative' | 'delta';
  usageKey?: string;
  counterEpoch?: string;
  input?: number;
  output?: number;
  model?: string | null;
}

function usage(options: UsageOptions) {
  return normalizedEvent('metric.usage', usagePayload(options.mode ?? 'cumulative', {
    ...(options.usageKey ? { usageKey: options.usageKey } : {}),
    ...(options.counterEpoch ? { counterEpoch: options.counterEpoch } : {}),
    inputTokens: options.input ?? 0,
    outputTokens: options.output ?? 0,
    ...(options.model ? { model: options.model } : {}),
  }), {
    agentId: options.agentId,
    hostSequence: options.sequence,
    workSessionId: options.workSessionId ?? DEFAULT_WS,
    observedTimestamp: new Date(BASE + (options.offsetMs ?? 0)).toISOString(),
  });
}

function values(
  samples: ReturnType<MetricAggregator['read']>['samples'],
  metric: string,
  agentId: string,
): (number | null)[] {
  return samples
    .filter((sample) => sample.metric === metric && sample.scope.kind === 'agent' && sample.scope.id === agentId)
    .map((sample) => sample.measurement.value);
}

describe('per-agent series', () => {
  it('publishes cumulative totalTokens and delta tokensPerSecond for the workflow change indicator', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    aggregator.apply(usage({ agentId: 'a1', sequence: 1, offsetMs: 0, mode: 'delta', input: 10 }));
    aggregator.apply(usage({ agentId: 'a1', sequence: 2, offsetMs: 1000, mode: 'delta', input: 20 }));
    // The pending bucket is published on read instead of waiting for a later event.
    aggregator.apply(usage({ agentId: 'a1', sequence: 3, offsetMs: 2000, mode: 'delta', input: 30 }));

    const { samples } = aggregator.read();
    expect(values(samples, 'tokensPerSecond', 'a1')).toEqual([10, 20, 30]);
    // totalTokens is a running total: the workflow card sees 60, not the last 30-token delta.
    expect(values(samples, 'totalTokens', 'a1')).toEqual([10, 30, 60]);
    const totalModes = samples
      .filter((sample) => sample.metric === 'totalTokens' && sample.scope.kind === 'agent' && sample.scope.id === 'a1')
      .map((sample) => sample.mode);
    expect(totalModes).toEqual(['cumulative', 'cumulative', 'cumulative']);
  });
});

describe('counter epochs', () => {
  it('counts a resumed cumulative counter from zero and keeps the lifetime cost', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    const price = DEMO_PRICE_TABLE['deepseek-v4.1-flash']!;
    aggregator.apply(usage({
      agentId: 'a1', sequence: 1, offsetMs: 0, usageKey: 'a1:usage', counterEpoch: 'e1',
      input: 1000, model: 'deepseek-v4.1-flash',
    }));
    // A resumed/compacted session restarts the cumulative counter below the old high-water mark.
    aggregator.apply(usage({
      agentId: 'a1', sequence: 2, offsetMs: 1000, usageKey: 'a1:usage', counterEpoch: 'e2',
      input: 200, model: 'deepseek-v4.1-flash',
    }));
    // A later observation closes the restarted bucket; the newest one stays pending.
    aggregator.apply(usage({
      agentId: 'a1', sequence: 3, offsetMs: 2000, usageKey: 'a1:usage', counterEpoch: 'e2',
      input: 500, model: 'deepseek-v4.1-flash',
    }));

    const { samples } = aggregator.read();
    expect(values(samples, 'tokensPerSecond', 'a1')).toEqual([1000, 200, 300]);
    // The cumulative series keeps the restarted epoch counted from zero.
    expect(values(samples, 'totalTokens', 'a1')).toEqual([1000, 1200, 1500]);
    const cost = samples.find((sample) =>
      sample.metric === 'cost' && sample.scope.kind === 'agent' && sample.scope.id === 'a1');
    // Lifetime cost keeps the old epoch plus the restarted one instead of dropping backwards.
    expect(cost?.measurement.value).toBeCloseTo((1500 * price.inputPerMillion) / 1_000_000, 8);
  });
});

describe('sample budget', () => {
  it('keeps the first agents trending when many WorkSessions would overflow the budget', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    const agentCount = 100;
    let sequence = 0;
    for (let second = 0; second < 20; second++) {
      for (let index = 0; index < agentCount; index++) {
        aggregator.apply(usage({
          agentId: `agent-${index}`,
          workSessionId: `ws:${index}`,
          sequence: ++sequence,
          offsetMs: second * 1000,
          mode: 'delta',
          usageKey: `usage:${index}`,
          counterEpoch: 'e1',
          input: 10,
          output: 10,
          model: 'deepseek-v4.1-flash',
        }));
      }
    }

    const { samples } = aggregator.read();
    expect(samples.length).toBeLessThanOrEqual(460);
    // The old front slice removed the first agents' entire series when session samples overflowed.
    for (const metric of ['tokensPerSecond', 'totalTokens']) {
      expect(samples.some((sample) =>
        sample.metric === metric && sample.scope.kind === 'agent' && sample.scope.id === 'agent-0')).toBe(true);
    }
  });

  it('keeps the WorkSession trend at the per-agent bucket resolution', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    const agentCount = 100;
    let sequence = 0;
    for (let second = 0; second < 20; second++) {
      for (let index = 0; index < agentCount; index++) {
        aggregator.apply(usage({
          agentId: `agent-${index}`,
          workSessionId: 'ws:shared',
          sequence: ++sequence,
          offsetMs: second * 1000,
          mode: 'delta',
          usageKey: `usage:${index}`,
          counterEpoch: 'e1',
          input: 10,
          output: 10,
          model: 'deepseek-v4.1-flash',
        }));
      }
    }

    const { samples } = aggregator.read();
    // At 100 agents each agent trend keeps one bucket, so the session trend must not
    // publish 79 points that no agent trend can explain.
    const sessionRate = samples.filter((sample) =>
      sample.metric === 'tokensPerSecond' && sample.scope.kind === 'workSession');
    expect(sessionRate).toHaveLength(1);
    expect(samples.length).toBeLessThanOrEqual(460);
  });
});

describe('baseline eviction', () => {
  it('refreshes a live cumulative key so the cap evicts the least recently used one', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    aggregator.apply(usage({
      agentId: 'a1', sequence: 1, offsetMs: 0, usageKey: 'live:0', counterEpoch: 'e1', input: 100,
    }));
    for (let index = 1; index <= 15; index++) {
      aggregator.apply(usage({
        agentId: 'a1', sequence: index + 1, offsetMs: index * 1000, usageKey: `other:${index}`,
        counterEpoch: 'e1', input: 10,
      }));
    }
    // Refresh the live key while at the 16-key cap; insertion order must move it to the end.
    aggregator.apply(usage({
      agentId: 'a1', sequence: 17, offsetMs: 16_000, usageKey: 'live:0', counterEpoch: 'e1', input: 101,
    }));
    // A new key exceeds the cap and must evict an idle key, not the live one.
    aggregator.apply(usage({
      agentId: 'a1', sequence: 18, offsetMs: 17_000, usageKey: 'other:16', counterEpoch: 'e1', input: 10,
    }));
    // The live key reports again: only its advance counts, not the whole counter.
    aggregator.apply(usage({
      agentId: 'a1', sequence: 19, offsetMs: 18_000, usageKey: 'live:0', counterEpoch: 'e1', input: 102,
    }));
    // A later bucket closes the one above so it is published.
    aggregator.apply(usage({
      agentId: 'a1', sequence: 20, offsetMs: 19_000, usageKey: 'close', counterEpoch: 'e1', input: 10,
    }));

    const { samples } = aggregator.read();
    const deltas = values(samples, 'tokensPerSecond', 'a1');
    expect(deltas).toContain(1);
    // Evicting the live baseline would count the full 102-token counter again.
    expect(deltas).not.toContain(102);
  });
});

describe('idle buckets', () => {
  it('publishes the pending bucket on read without waiting for another event', () => {
    resetIds();
    const aggregator = new MetricAggregator();
    aggregator.apply(usage({ agentId: 'a1', sequence: 1, offsetMs: 0, mode: 'delta', input: 5 }));

    const { samples } = aggregator.read();
    expect(values(samples, 'tokensPerSecond', 'a1')).toEqual([5]);
    expect(values(samples, 'totalTokens', 'a1')).toEqual([5]);
  });

  it('prunes expired buckets even when a report adds no new tokens', () => {
    resetIds();
    const aggregator = new MetricAggregator(2, 120);
    aggregator.apply(usage({ agentId: 'a1', sequence: 1, offsetMs: 0, mode: 'delta', input: 5 }));
    aggregator.apply(usage({ agentId: 'a1', sequence: 2, offsetMs: 1000, mode: 'delta', input: 5 }));
    // An unchanged (zero-delta) report must still advance the window.
    aggregator.apply(usage({ agentId: 'a1', sequence: 3, offsetMs: 10_000, mode: 'delta', input: 0 }));

    expect(aggregator.count()).toBe(0);
  });
});
