import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layout } from '../lib/layout-policy.svelte';
import ReaderFullscreenBar, { OVERLAY_HIDE_MS } from './ReaderFullscreenBar.svelte';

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
  it('desktop bar: the title, icon toggles for the two sidebars and Exit focus with its F11 hint', async () => {
    const handlers = props();
    const { container } = render(ReaderFullscreenBar, { props: handlers });
    expect(container.querySelector('.eyebrow')).toBeNull();
    expect(screen.getByText('Notes')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Exit focus/ }).textContent).toContain('F11');
    const files = screen.getByRole('button', { name: 'Show files' });
    expect(files.querySelector('svg.icon')).toBeTruthy();
    expect(files.getAttribute('aria-pressed')).toBe('false');
    expect(files.getAttribute('title')).toBe('Show files');
    await fireEvent.click(files);
    expect(handlers.onToggleLeft).toHaveBeenCalledTimes(1);
  });

  it('is a translucent overlay on phones: exit, find, outline and text size, with progress under the title', async () => {
    layout.kind = 'compact';
    const handlers = { ...props(), summary: '42% · 3 min left', onFind: vi.fn(), onOutline: vi.fn(), onOpenSettings: vi.fn() };
    const { container } = render(ReaderFullscreenBar, { props: handlers });

    expect(container.querySelector('.eyebrow, kbd')).toBeNull();
    expect(screen.getByText('Notes')).toBeTruthy();
    expect(screen.getByText('42% · 3 min left')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show files' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Find in document' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Outline' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
    expect(handlers.onFind).toHaveBeenCalledTimes(1);
    expect(handlers.onOutline).toHaveBeenCalledTimes(1);
    expect(handlers.onExit).toHaveBeenCalledTimes(1);
    expect(container.querySelector('#reader-fullscreen-exit')).toBeTruthy();
  });

  it('shows the text-size stepper from the Aa button', async () => {
    layout.kind = 'compact';
    render(ReaderFullscreenBar, { props: { ...props(), onOpenSettings: vi.fn() } });
    expect(screen.queryByRole('group', { name: 'Reading text size' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Reading text size' }));
    expect(screen.getByRole('group', { name: 'Reading text size' })).toBeTruthy();
  });

  it('a tap on the page hides the overlay, the next one shows it, and it hides itself after a few seconds', async () => {
    vi.useFakeTimers();
    try {
      layout.kind = 'compact';
      const { container } = render(ReaderFullscreenBar, { props: props() });
      const bar = container.querySelector('.reader-fullscreen-bar-phone') as HTMLElement;
      const page = document.createElement('p');
      document.body.append(page);
      expect(bar.classList.contains('is-hidden')).toBe(false);
      await fireEvent.click(page);
      expect(bar.classList.contains('is-hidden')).toBe(true);
      await fireEvent.click(page);
      expect(bar.classList.contains('is-hidden')).toBe(false);
      await vi.advanceTimersByTimeAsync(OVERLAY_HIDE_MS + 50);
      expect(bar.classList.contains('is-hidden')).toBe(true);
      // Links, buttons and other controls on the page keep their own meaning.
      await fireEvent.click(page);
      const link = document.createElement('a');
      document.body.append(link);
      await fireEvent.click(link);
      expect(bar.classList.contains('is-hidden')).toBe(false);
      page.remove(); link.remove();
    } finally {
      vi.useRealTimers();
    }
  });
});
