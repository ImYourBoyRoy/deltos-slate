/* ./src/lib/caret-reveal.test.ts */
import { describe, expect, it } from 'vitest';
import { revealOffset } from './caret-reveal';

describe('revealOffset', () => {
  const area = { top: 100, bottom: 500 };
  it('leaves a visible caret alone', () => {
    expect(revealOffset({ top: 200, bottom: 224 }, area)).toBe(0);
  });
  it('lifts a caret the keyboard covers, with room below it', () => {
    expect(revealOffset({ top: 640, bottom: 664 }, area)).toBe(192);
  });
  it('brings back a caret above the area', () => {
    expect(revealOffset({ top: 60, bottom: 84 }, area)).toBe(-68);
  });
  it('keeps the start of a line taller than the area', () => {
    expect(revealOffset({ top: 120, bottom: 900 }, area)).toBe(20);
  });
});
