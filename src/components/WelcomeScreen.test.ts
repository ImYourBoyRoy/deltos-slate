import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import WelcomeScreen, { shortLocation } from './WelcomeScreen.svelte';

const shortcuts = { open: 'Ctrl+O', quickOpen: 'Ctrl+P', commands: 'Ctrl+Shift+P' };
function mount(recentDocuments: string[] = []) {
  const handlers = { onOpenFile: vi.fn(), onOpenFolder: vi.fn(), onOpenRecent: vi.fn() };
  const view = render(WelcomeScreen, { props: { recentDocuments, shortcuts, ...handlers } });
  return { view, handlers };
}

describe('WelcomeScreen', () => {
  it('offers one primary action, a quiet second action and the shortcuts as text', async () => {
    const { view, handlers } = mount();
    expect(screen.getByRole('heading', { level: 1, name: 'Markdown Desktop' })).toBeTruthy();
    const open = screen.getByRole('button', { name: 'Open file' });
    expect(open.classList.contains('primary-button')).toBe(true);
    await fireEvent.click(open);
    await fireEvent.click(screen.getByRole('button', { name: 'Open folder' }));
    expect(handlers.onOpenFile).toHaveBeenCalledTimes(1);
    expect(handlers.onOpenFolder).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('.welcome-recent')).toBeNull();
    expect(view.container.querySelector('.eyebrow, .welcome-copy')).toBeNull();
    expect([...view.container.querySelectorAll('.welcome-hints kbd')].map((kbd) => kbd.textContent)).toEqual(['Ctrl+O', 'Ctrl+P', 'Ctrl+Shift+P']);
  });

  it('lists recent documents with a short location and the full path as a tooltip', async () => {
    const { handlers } = mount(['C:\\Users\\me\\Documents\\notes\\plan.md', '/home/me/reading/list.md']);
    const row = screen.getByRole('button', { name: /plan\.md/ });
    expect(row.getAttribute('title')).toBe('C:\\Users\\me\\Documents\\notes\\plan.md');
    expect(row.querySelector('.welcome-recent-dir')?.textContent).toBe('Documents › notes');
    await fireEvent.click(row);
    expect(handlers.onOpenRecent).toHaveBeenCalledWith('C:\\Users\\me\\Documents\\notes\\plan.md');
    expect(shortLocation('/home/me/reading/list.md')).toBe('me › reading');
    expect(shortLocation('C:\\notes\\a.md')).toBe('notes');
  });
});
