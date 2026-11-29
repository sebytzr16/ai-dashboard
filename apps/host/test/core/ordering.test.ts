import { describe, expect, it } from 'vitest';
import { orderTimeline } from '../../src/state/Timeline.js';
import { normalizedEvent, resetIds, statusProvenance } from './helpers.js';

const payload = { name: 'A', status: 'active' as const, statusProvenance: statusProvenance() };

describe('timeline ordering', () => {
  it('orders by trusted source time, uses host sequence for ties and flags late or skewed clocks', () => {
    resetIds();
    const first = normalizedEvent('agent.started', payload, {
      agentId: 'e1', hostSequence: 2,
      sourceTimestamp: '2026-11-28T10:00:10.000Z', observedTimestamp: '2026-11-28T10:00:10.000Z',
    });
    const tie = normalizedEvent('agent.started', payload, {
      agentId: 'e2', hostSequence: 1,
      sourceTimestamp: '2026-11-28T10:00:10.000Z', observedTimestamp: '2026-11-28T10:00:10.000Z',
    });
    const late = normalizedEvent('agent.started', payload, {
      agentId: 'e3', hostSequence: 3,
      sourceTimestamp: '2026-11-28T10:00:00.000Z', observedTimestamp: '2026-11-28T10:02:00.000Z',
    });
    const ahead = normalizedEvent('agent.started', payload, {
      agentId: 'e4', hostSequence: 4,
      sourceTimestamp: '2026-11-28T10:16:39.000Z', observedTimestamp: '2026-11-28T10:00:00.000Z',
    });

    const ordered = orderTimeline([first, tie, late, ahead]);
    expect(ordered.map((event) => event.agentId)).toEqual(['e3', 'e4', 'e2', 'e1']);
    expect(ordered[0]?.provenance?.note).toContain('delayed delivery');
    expect(ordered[1]?.provenance?.note).toContain('source clock ahead');
    expect(ordered[2]?.provenance?.note).toBeUndefined();
    expect(ordered[3]?.provenance?.note).toBeUndefined();
  });
});
