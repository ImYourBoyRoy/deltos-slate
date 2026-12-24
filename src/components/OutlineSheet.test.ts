import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import { DIALOG_STACK_CONTEXT, DialogStack } from '../lib/dialog-stack.svelte';
import OutlineSheet from './OutlineSheet.svelte';

const headings = [
  { level: 1, text: 'Field notes', slug: 'field-notes' },
  { level: 2, text: 'Route', slug: 'route' },
  { level: 2, text: 'Water', slug: 'water' },
];

function mount(props: { activeSlug?: string; headings?: typeof headings } = {}) {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  render(OutlineSheet, {
    props: { headings, onSelect, onClose, ...props },
    context: new Map([[DIALOG_STACK_CONTEXT, new DialogStack()]]),
  });
  return { onSelect, onClose };
}

describe('OutlineSheet', () => {
  it('lists the headings under an Outline title and marks the current one', () => {
    mount({ activeSlug: 'route' });
    expect(screen.getByRole('heading', { name: 'Outline' })).toBeTruthy();
    const current = screen.getAllByRole('button').filter((button) => button.getAttribute('aria-current') === 'location');
    expect(current.map((button) => button.textContent)).toEqual([expect.stringContaining('Route')]);
  });

  it('closes the sheet first, then asks the reader to go to the heading', async () => {
    const order: string[] = [];
    const { onSelect, onClose } = mount();
    onClose.mockImplementation(() => order.push('close'));
    onSelect.mockImplementation((slug: string) => order.push(`select:${slug}`));
    await fireEvent.click(screen.getByRole('button', { name: /Water/ }));
    expect(order).toEqual(['close', 'select:water']);
  });

  it('says so when the document has no headings', () => {
    mount({ headings: [] });
    expect(screen.getByText('This document has no headings.')).toBeTruthy();
  });
});
