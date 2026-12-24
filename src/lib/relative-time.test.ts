import { describe, expect, it } from 'vitest';
import { formatLastOpened } from './relative-time';

const NOW = 1_800_000_000;

describe('formatLastOpened', () => {
  it('is empty for documents that were never opened here', () => {
    expect(formatLastOpened(0, NOW)).toBe('');
    expect(formatLastOpened(Number.NaN, NOW)).toBe('');
  });

  it('steps through minutes, hours, yesterday and days', () => {
    expect(formatLastOpened(NOW - 5, NOW)).toBe('just now');
    expect(formatLastOpened(NOW - 12 * 60, NOW)).toBe('12 min ago');
    expect(formatLastOpened(NOW - 3 * 3600, NOW)).toBe('3 h ago');
    expect(formatLastOpened(NOW - 30 * 3600, NOW)).toBe('yesterday');
    expect(formatLastOpened(NOW - 5 * 86400, NOW)).toBe('5 d ago');
  });

  it('falls back to a plain date after two weeks and tolerates clock skew', () => {
    expect(formatLastOpened(NOW - 40 * 86400, NOW, 'en-US')).toMatch(/\d{4}/);
    expect(formatLastOpened(NOW + 500, NOW)).toBe('just now');
  });
});
