import { describe, expect, it } from 'vitest';
import { EVENT_FEED_CLASS, EVENT_TYPES, isEventType } from '../src/index.js';

describe('event feed contract', () => {
  it('classifies every event type exactly once', () => {
    expect(new Set(EVENT_TYPES).size).toBe(EVENT_TYPES.length);
    expect(Object.keys(EVENT_FEED_CLASS).sort()).toEqual([...EVENT_TYPES].sort());
    for (const type of EVENT_TYPES) {
      expect(['render', 'ignore']).toContain(EVENT_FEED_CLASS[type]);
      expect(isEventType(type)).toBe(true);
    }
    expect(isEventType('response.unknown')).toBe(false);
  });
});
