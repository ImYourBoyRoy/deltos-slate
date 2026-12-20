import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layout } from '../lib/layout-policy.svelte';
import ReaderFullscreenBar from './ReaderFullscreenBar.svelte';

const props = () => ({
  title: 'Notes',
  leftCollapsed: true,
  rightCollapsed: false,
  onToggleLeft: vi.fn(),
  onToggleRight: vi.fn(),
  onExit: vi.fn(),
});

afterEach(() => { layout.kind = 'regular'; });

describe('ReaderFullscreenBar', () => {
  it('keeps the desktop bar: eyebrow, text buttons and the F11 hint', () => {
    const { container } = render(ReaderFullscreenBar, { props: props() });
    expect(container.querySelector('.eyebrow')?.textContent).toBe('Reader focus');
    expect(screen.getByRole('button', { name: /^Exit focus/ }).textContent).toContain('F11');
    expect(screen.getByRole('button', { name: 'Show files' }).textContent).toBe('Show files');
  });

  it('is a quiet icon bar on phones with the same accessible names and handlers', async () => {
    layout.kind = 'compact';
    const handlers = props();
    const { container } = render(ReaderFullscreenBar, { props: handlers });

    expect(container.querySelector('.eyebrow, kbd')).toBeNull();
    expect(container.querySelectorAll('button svg.icon')).toHaveLength(3);
    expect(screen.getByText('Notes')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Show files' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Hide inspect' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Exit focus' }));
    expect(handlers.onToggleLeft).toHaveBeenCalledTimes(1);
    expect(handlers.onToggleRight).toHaveBeenCalledTimes(1);
    expect(handlers.onExit).toHaveBeenCalledTimes(1);
    expect(container.querySelector('#reader-fullscreen-exit')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide inspect' }).getAttribute('aria-pressed')).toBe('true');
  });
});
