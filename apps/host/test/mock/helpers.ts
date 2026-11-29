import type { AdapterEvent } from '@aidash/contracts';
import { ManualClock } from '../../src/mock/clock.js';
import { MockSource } from '../../src/mock/MockSource.js';
import type { MockScenario } from '../../src/mock/MockSource.js';

export interface ScenarioHarness {
  source: MockSource;
  clock: ManualClock;
  events: AdapterEvent[];
  unsubscribe: () => void;
  stop: () => Promise<void>;
}

export interface StartOptions {
  seed?: number;
  captureContent?: boolean;
  clock?: ManualClock;
}

const TEST_START = '2026-02-01T09:00:00.000Z';

export async function startScenario(scenario: MockScenario, options: StartOptions = {}): Promise<ScenarioHarness> {
  const clock = options.clock ?? new ManualClock(TEST_START);
  const source = new MockSource(scenario, { seed: options.seed ?? 7, clock });
  const controller = new AbortController();
  const events: AdapterEvent[] = [];
  await source.connect({
    connectionId: 'test:connection',
    workSessionId: 'test:session',
    boundary: { startedAt: new Date(clock.now()).toISOString(), sourceCursor: null },
    captureContent: options.captureContent ?? false,
    signal: controller.signal,
  });
  const unsubscribe = await source.subscribe((event) => {
    events.push(event);
  });
  return {
    source,
    clock,
    events,
    unsubscribe,
    stop: async () => {
      controller.abort();
      unsubscribe();
      await source.disconnect();
    },
  };
}

export function collectNumbers(value: unknown, out: number[] = []): number[] {
  if (typeof value === 'number') {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectNumbers(entry, out);
    return out;
  }
  if (value !== null && typeof value === 'object') {
    for (const entry of Object.values(value)) collectNumbers(entry, out);
    return out;
  }
  return out;
}

export function isStarted(event: AdapterEvent): event is AdapterEvent<'agent.started'> {
  return event.type === 'agent.started';
}
