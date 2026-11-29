import { describe, expect, it } from 'vitest';
import { EventStore } from '../../src/events/EventStore.js';
import { normalizedEvent, resetIds, statusProvenance } from './helpers.js';

const payload = { name: 'A', status: 'active' as const, statusProvenance: statusProvenance() };

describe('reconnect cursors', () => {
  it('replays within the retained window and reports a gap only when the cursor aged out', () => {
    resetIds();
    const store = new EventStore(4);
    store.reset('s1');
    for (let sequence = 1; sequence <= 6; sequence++) {
      store.append(normalizedEvent('agent.started', payload, {
        workSessionId: 's1', agentId: 'a1', hostSequence: sequence,
      }));
    }

    const within = store.since({ workSessionId: 's1', lastHostSequence: 5 });
    expect(within.kind).toBe('events');
    if (within.kind === 'events') {
      expect(within.events.map((event) => event.hostSequence)).toEqual([6]);
      expect(within.hasMore).toBe(false);
    }

    const partial = store.since({ workSessionId: 's1', lastHostSequence: 2 });
    expect(partial.kind).toBe('events');
    if (partial.kind === 'events') expect(partial.events).toHaveLength(4);

    const aged = store.since({ workSessionId: 's1', lastHostSequence: 1 });
    expect(aged.kind).toBe('gap');
    if (aged.kind === 'gap') expect(aged.reason).toBe('retention');

    const ahead = store.since({ workSessionId: 's1', lastHostSequence: 99 });
    expect(ahead.kind).toBe('gap');
    if (ahead.kind === 'gap') expect(ahead.reason).toBe('cursor_ahead');

    const changed = store.since({ workSessionId: 's2', lastHostSequence: 4 });
    expect(changed.kind).toBe('gap');
    if (changed.kind === 'gap') expect(changed.reason).toBe('session_changed');

    const current = store.since({ workSessionId: 's1', lastHostSequence: 6 });
    expect(current.kind).toBe('events');
    if (current.kind === 'events') expect(current.events).toHaveLength(0);
  });
});
