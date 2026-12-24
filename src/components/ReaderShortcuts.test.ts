import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import { READER_SHORTCUTS } from '../lib/reader-keys';
import ReaderShortcuts from './ReaderShortcuts.svelte';

describe('ReaderShortcuts', () => {
  it('lists every single-key shortcut and says how to turn them off', async () => {
    const onClose = vi.fn();
    const onOpenSettings = vi.fn();
    render(ReaderShortcuts, { props: { onClose, onOpenSettings } });
    expect(screen.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeTruthy();
    for (const shortcut of READER_SHORTCUTS) expect(screen.getByText(shortcut.label), shortcut.label).toBeTruthy();
    expect(document.querySelectorAll('.reader-shortcut-list kbd').length).toBeGreaterThanOrEqual(READER_SHORTCUTS.length);
    await fireEvent.click(screen.getByRole('button', { name: 'Turn them off in Settings' }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
    await fireEvent.click(screen.getByRole('button', { name: 'Close keyboard shortcuts' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
