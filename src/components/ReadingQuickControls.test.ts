import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readingPrefs } from '../lib/reading-prefs.svelte';
import ReadingQuickControls from './ReadingQuickControls.svelte';

beforeEach(() => {
  readingPrefs.reset();
  localStorage.clear();
});

describe('ReadingQuickControls', () => {
  it('steps the shared text size and disables the buttons at the limits', async () => {
    render(ReadingQuickControls);
    expect(screen.getByRole('group', { name: 'Reading text size' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Larger text' }));
    expect(readingPrefs.size).toBe(110);
    expect(screen.getByText('110%')).toBeTruthy();
    for (let index = 0; index < 8; index += 1) await fireEvent.click(screen.getByRole('button', { name: 'Larger text' }));
    expect((screen.getByRole('button', { name: 'Larger text' }) as HTMLButtonElement).disabled).toBe(true);
    expect(readingPrefs.size).toBe(150);
    for (let index = 0; index < 12; index += 1) await fireEvent.click(screen.getByRole('button', { name: 'Smaller text' }));
    expect((screen.getByRole('button', { name: 'Smaller text' }) as HTMLButtonElement).disabled).toBe(true);
    expect(readingPrefs.size).toBe(85);
  });

  it('offers the full settings only when a handler is supplied', async () => {
    const onOpenSettings = vi.fn();
    const { unmount } = render(ReadingQuickControls);
    expect(screen.queryByRole('button', { name: /More reading settings/ })).toBeNull();
    unmount();
    render(ReadingQuickControls, { props: { onOpenSettings } });
    await fireEvent.click(screen.getByRole('button', { name: /More reading settings/ }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });
});
