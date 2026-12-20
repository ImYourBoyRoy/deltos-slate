import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StatusLine, STATUS_RESET_MS, statusIsSticky } from './status-line.svelte';

describe('StatusLine', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('settles action feedback back to Ready', () => {
    const status = new StatusLine();
    status.message = 'Saved atomically';
    expect(status.message).toBe('Saved atomically');
    vi.advanceTimersByTime(STATUS_RESET_MS - 1);
    expect(status.message).toBe('Saved atomically');
    vi.advanceTimersByTime(1);
    expect(status.message).toBe('Ready');
    expect(status.ready).toBe(true);
  });

  it('keeps busy messages until the operation publishes a result', () => {
    const status = new StatusLine();
    status.message = 'Opening document…';
    vi.advanceTimersByTime(STATUS_RESET_MS * 3);
    expect(status.message).toBe('Opening document…');
    status.message = 'Rendered from the current source';
    vi.advanceTimersByTime(STATUS_RESET_MS);
    expect(status.message).toBe('Ready');
  });

  it('restarts the timer for each new message and never clobbers a newer one', () => {
    const status = new StatusLine();
    status.message = 'first';
    vi.advanceTimersByTime(STATUS_RESET_MS - 10);
    status.message = 'second';
    vi.advanceTimersByTime(20);
    expect(status.message).toBe('second');
    vi.advanceTimersByTime(STATUS_RESET_MS);
    expect(status.message).toBe('Ready');
  });

  it('classifies sticky messages and clears timers on dispose', () => {
    expect(statusIsSticky('Ready')).toBe(true);
    expect(statusIsSticky('Saving…')).toBe(true);
    expect(statusIsSticky('Saved')).toBe(false);
    const status = new StatusLine(50);
    status.message = 'x';
    status.dispose();
    vi.advanceTimersByTime(100);
    expect(status.message).toBe('x');
  });
});
