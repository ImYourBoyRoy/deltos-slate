import { describe, expect, it } from 'vitest';
import { nextRadioIndex } from './radio-group';

describe('nextRadioIndex', () => {
  it('moves with the arrows and wraps at both ends', () => {
    expect(nextRadioIndex('ArrowRight', 0, 3)).toBe(1);
    expect(nextRadioIndex('ArrowDown', 2, 3)).toBe(0);
    expect(nextRadioIndex('ArrowLeft', 0, 3)).toBe(2);
    expect(nextRadioIndex('ArrowUp', 1, 3)).toBe(0);
  });

  it('jumps with Home and End and ignores other keys', () => {
    expect(nextRadioIndex('Home', 2, 5)).toBe(0);
    expect(nextRadioIndex('End', 0, 5)).toBe(4);
    expect(nextRadioIndex('a', 0, 5)).toBeNull();
    expect(nextRadioIndex('Tab', 0, 5)).toBeNull();
    expect(nextRadioIndex('ArrowRight', 0, 0)).toBeNull();
  });

  it('swaps the horizontal arrows in right-to-left layouts', () => {
    expect(nextRadioIndex('ArrowLeft', 0, 3, true)).toBe(1);
    expect(nextRadioIndex('ArrowRight', 0, 3, true)).toBe(2);
    expect(nextRadioIndex('ArrowDown', 0, 3, true)).toBe(1);
  });
});
