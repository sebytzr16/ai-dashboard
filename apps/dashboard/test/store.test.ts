import { afterEach, describe, expect, it } from 'vitest';
import { useDashboard } from '../src/store';

describe('dashboard state', () => {
  afterEach(() => useDashboard.getState().reset());

  it('retains the cursor across a transport interruption and clears it on a gap', () => {
    const store = useDashboard.getState();
    store.applyBatch([], { workSessionId: null, lastHostSequence: 15 });
    store.setConnection('reconnecting');
    expect(useDashboard.getState().cursor.lastHostSequence).toBe(15);
    store.reset(true);
    expect(useDashboard.getState()).toMatchObject({
      cursor: { workSessionId: null, lastHostSequence: null },
      snapshot: null, events: [], samples: [], hasGap: true,
    });
  });
});
