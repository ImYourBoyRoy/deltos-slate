import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Toast from './Toast.svelte';

describe('Toast', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows news with its tone and stays out of the way for idle or busy messages', async () => {
    const view = render(Toast, { props: { message: 'Ready', onDismiss: vi.fn() } });
    expect(view.container.querySelector('.toast')).toBeNull();
    await view.rerender({ message: 'Scanning workspace…', onDismiss: vi.fn() });
    expect(view.container.querySelector('.toast')).toBeNull();
    await view.rerender({ message: 'Could not open that file', onDismiss: vi.fn() });
    const toast = view.container.querySelector('.toast');
    expect(toast?.getAttribute('data-tone')).toBe('error');
    expect(toast?.querySelector('svg.icon')).toBeTruthy();
    expect(screen.getByText('Could not open that file')).toBeTruthy();
    // Visual only: the status bar owns the live region.
    expect(toast?.getAttribute('role')).toBeNull();
    expect(toast?.querySelector('[aria-live]')).toBeNull();
  });

  it('fades out and unmounts after the message settles, and dismisses on request', async () => {
    const onDismiss = vi.fn();
    const view = render(Toast, { props: { message: 'Saved atomically', onDismiss } });
    expect(view.container.querySelector('.toast')?.getAttribute('data-tone')).toBe('success');
    await fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await view.rerender({ message: 'Ready', onDismiss });
    expect(view.container.querySelector('.toast')?.classList.contains('leaving')).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
    expect(view.container.querySelector('.toast')).toBeNull();
  });
});
