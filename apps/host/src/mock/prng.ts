/** Small seeded PRNG (mulberry32) so every synthetic run is reproducible. */
export interface MockRng {
  next(): number;
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  chance(probability: number): boolean;
}

export function createRng(seed: number): MockRng {
  let state = (Number.isFinite(seed) ? seed : 0) >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(min, max) {
      if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
        throw new RangeError(`Invalid integer range ${min}..${max}`);
      }
      return min + Math.floor(next() * (max - min + 1));
    },
    pick(items) {
      const count = items.length;
      if (count === 0) throw new RangeError('Cannot pick from an empty list');
      return items[Math.min(count - 1, Math.floor(next() * count))]!;
    },
    chance(probability) {
      return next() < probability;
    },
  };
}

/** FNV-1a 32-bit hash used to turn a text seed into a numeric PRNG state. */
export function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
