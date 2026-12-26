import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layout } from '../lib/layout-policy.svelte';
import HomeScreen, { placeOf } from './HomeScreen.svelte';

const handlers = () => ({ onNew: vi.fn(), onOpenFile: vi.fn(), onOpenRecent: vi.fn(), onTour: vi.fn() });
const PLAN = 'C:\\Users\\me\\Documents\\notes\\plan.md';
const COPY = '/data/data/com.deltos.slate/imports/0123456789abcdef0123456789abcdef/Trip.md';
afterEach(() => { layout.kind = 'regular'; });

describe('HomeScreen', () => {
  it('invites a first document when there is nothing to go back to', async () => {
    const props = handlers();
    render(HomeScreen, { props: { recent: [], previews: [], ...props } });
    await fireEvent.click(screen.getByRole('button', { name: 'New document' }));
    await fireEvent.click(screen.getByRole('button', { name: 'See what a document can do' }));
    expect(props.onNew).toHaveBeenCalledOnce();
    expect(props.onTour).toHaveBeenCalledOnce();
    expect(screen.queryByRole('heading', { name: 'Recent' })).toBeNull();
  });

  it('shows recent documents by title, first words, place and time', async () => {
    const props = handlers();
    const hourAgo = Math.floor(Date.now() / 1000) - 3700;
    render(HomeScreen, { props: { recent: [PLAN, '/w/gone.md'], previews: [
      { path: PLAN, title: 'Spring plan', excerpt: 'We start in March.', modified: hourAgo, missing: false },
      { path: '/w/gone.md', title: '', excerpt: '', modified: 0, missing: true },
    ], ...props } });
    const card = screen.getByRole('button', { name: /Spring plan/ });
    expect(card.textContent).toContain('We start in March.');
    expect(card.querySelector('small')?.textContent).toBe('plan · notes · 1 h ago');
    expect(card.getAttribute('title')).toBe(PLAN);
    expect(screen.getByRole('button', { name: /gone/ }).textContent).toContain('moved or been deleted');
    await fireEvent.click(card);
    expect(props.onOpenRecent).toHaveBeenCalledWith(PLAN);
  });

  it('never shows a private path on a phone, and works before previews arrive', () => {
    layout.kind = 'compact';
    const { container } = render(HomeScreen, { props: { recent: [COPY], previews: [], ...handlers() } });
    expect(container.textContent).not.toContain('/data');
    expect(screen.getByRole('button', { name: /Trip/ }).getAttribute('title')).toBeNull();
    expect(placeOf(COPY)).toBe('Opened file');
  });
});
