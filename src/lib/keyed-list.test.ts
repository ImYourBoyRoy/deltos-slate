import { describe, expect, it } from 'vitest';
import { uniqueKeyed } from './keyed-list';

describe('uniqueKeyed', () => {
  it('keeps unique base keys unchanged', () => {
    expect(uniqueKeyed(['a', 'b'], (value) => value).map((entry) => entry.key)).toEqual(['a', 'b']);
  });

  it('suffixes repeated keys so each stays unique and stable for the first occurrence', () => {
    const keys = uniqueKeyed(['x', 'y', 'x', 'x'], (value) => value).map((entry) => entry.key);
    expect(new Set(keys).size).toBe(4);
    expect(keys[0]).toBe('x');
    expect(keys[1]).toBe('y');
  });
});
