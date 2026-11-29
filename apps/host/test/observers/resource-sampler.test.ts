import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import type { AdapterEvent } from '@aidash/contracts';
import { ResourceSampler } from '../../src/hardware/ResourceSampler.js';

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for resource sample');
    await delay(10);
  }
}

describe('ResourceSampler', () => {
  it('samples CPU and RAM in a bounded loop and reports GPU only from the probe', async () => {
    const sampler = new ResourceSampler({
      intervalMs: 20,
      gpuIntervalMs: 20,
      gpuProbe: async () => ({ gpuPercent: 12, vramBytes: 1_048_576 }),
    });
    const controller = new AbortController();
    const events: AdapterEvent<'process.resource'>[] = [];
    const stop = await sampler.start('ws1', (event) => events.push(event), controller.signal);

    await waitFor(() => events.length >= 3);
    stop();
    controller.abort();
    const countAtStop = events.length;
    await delay(80);

    expect(events.length).toBe(countAtStop);
    expect(countAtStop).toBeLessThan(20);
    expect(sampler.getCapabilities()).toMatchObject({ cpu: true, ram: true, gpu: true, vram: true });
    expect(events[0]?.payload.cpuPercent).toBeNull();
    for (const event of events) {
      expect(event.type).toBe('process.resource');
      expect(event.containsSensitiveContent).toBe(false);
      expect(event.payload.ramBytes).toBeGreaterThan(0);
      expect(event.payload.gpuPercent).toBe(12);
      expect(event.payload.vramBytes).toBe(1_048_576);
      if (event.payload.cpuPercent !== null) {
        expect(event.payload.cpuPercent).toBeGreaterThanOrEqual(0);
        expect(event.payload.cpuPercent).toBeLessThanOrEqual(100);
      }
    }
  });

  it('keeps GPU unavailable when the probe is absent', async () => {
    const sampler = new ResourceSampler({
      intervalMs: 20,
      gpuProbe: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
    });
    const controller = new AbortController();
    const events: AdapterEvent<'process.resource'>[] = [];
    const stop = await sampler.start('ws1', (event) => events.push(event), controller.signal);
    await waitFor(() => events.length >= 2);
    stop();
    controller.abort();
    expect(sampler.getCapabilities()).toMatchObject({ gpu: false, vram: false });
    expect(events[0]?.payload.gpuPercent).toBeNull();
    expect(events[0]?.payload.vramBytes).toBeNull();
  });
});
