import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import OutlineList from './OutlineList.svelte';

const headings = [
  { level: 1, text: 'Field notes', slug: 'field-notes' },
  { level: 2, text: 'Route', slug: 'route' },
  { level: 3, text: 'Water', slug: 'water' },
];

describe('OutlineList', () => {
  it('marks only the active heading as the current location', () => {
    render(OutlineList, { props: { headings, activeSlug: 'route', onSelect: vi.fn() } });
    const current = screen.getAllByRole('button').filter((button) => button.getAttribute('aria-current') === 'location');
    expect(current).toHaveLength(1);
    expect(current[0]!.textContent).toContain('Route');
    expect(screen.getAllByRole('button')).toHaveLength(3);
  });

  it('selects by slug and explains an empty outline', async () => {
    const onSelect = vi.fn();
    const { unmount } = render(OutlineList, { props: { headings, onSelect } });
    await fireEvent.click(screen.getByRole('button', { name: /Water/ }));
    expect(onSelect).toHaveBeenCalledWith('water');
    expect(screen.getAllByRole('button').some((button) => button.hasAttribute('aria-current'))).toBe(false);
    unmount();
    render(OutlineList, { props: { headings: [], onSelect } });
    expect(screen.getByText('No headings in this document.')).toBeTruthy();
  });
});

describe('OutlineList windowing', () => {
  const many = Array.from({ length: 3000 }, (_unused, index) => ({ level: 2, text: `Heading ${index}`, slug: `h-${index}` }));

  it('builds only the rows near the viewport of a long outline and exposes its size and positions', async () => {
    render(OutlineList, { props: { headings: many, onSelect: vi.fn() } });
    await Promise.resolve();
    const rows = screen.getAllByRole('button');
    expect(rows.length).toBeLessThan(80);
    expect(rows[0]!.textContent).toContain('Heading 0');
    const list = screen.getByRole('list', { name: 'Document outline' });
    const slots = [...list.querySelectorAll('[role="listitem"]')];
    expect(slots[0]!.getAttribute('aria-setsize')).toBe('3000');
    expect(slots[0]!.getAttribute('aria-posinset')).toBe('1');
    expect(list.querySelectorAll('.windowed-spacer')).toHaveLength(2);
  });

  it('moves focus through the whole list with the arrow keys, rendering the row it lands on', async () => {
    render(OutlineList, { props: { headings: many, onSelect: vi.fn() } });
    await Promise.resolve();
    const first = screen.getAllByRole('button')[0]!;
    first.focus();
    await fireEvent.keyDown(first, { key: 'ArrowDown' });
    await vi.waitFor(() => expect(document.activeElement?.textContent).toContain('Heading 1'));
    await fireEvent.keyDown(document.activeElement!, { key: 'End' });
    await vi.waitFor(() => expect(document.activeElement?.textContent).toContain('Heading 2999'));
    expect(screen.getAllByRole('button').length).toBeLessThan(80);
  });

  it('keeps a short outline flat, with no list wrapper', () => {
    render(OutlineList, { props: { headings, onSelect: vi.fn() } });
    expect(screen.queryByRole('list')).toBeNull();
  });
});
