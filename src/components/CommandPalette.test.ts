import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import { defined } from '../test-support';
import CommandPalette from './CommandPalette.svelte';

function mount(index: number) {
  const [open, save, settings] = [vi.fn(), vi.fn(), vi.fn()];
  const props = {
    commands: [['Open file', open], ['Save', save], ['Settings', settings]] as const,
    query: '',
    index,
    onQueryChange: vi.fn(),
    onKeydown: vi.fn(),
    onSelect: vi.fn(),
    onClose: vi.fn(),
  };
  render(CommandPalette, { props });
  return { props, settings };
}

describe('CommandPalette combobox', () => {
  it('wires the input to the listbox and the active option', () => {
    mount(1);
    const input = screen.getByRole('combobox', { name: 'Command search' });
    const listbox = screen.getByRole('listbox', { name: 'Commands' });
    expect(input.getAttribute('aria-controls')).toBe(listbox.id);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    const [first, second] = options;
    expect(defined(second, 'second option').getAttribute('aria-selected')).toBe('true');
    expect(defined(first, 'first option').getAttribute('aria-selected')).toBe('false');
    expect(input.getAttribute('aria-activedescendant')).toBe(defined(second, 'second option').id);
  });

  it('omits aria-activedescendant when nothing is active and forwards selection', async () => {
    const { props, settings } = mount(-1);
    expect(screen.getByRole('combobox').getAttribute('aria-activedescendant')).toBeNull();
    await fireEvent.click(defined(screen.getAllByRole('option')[2], 'third option'));
    expect(props.onSelect).toHaveBeenCalledWith(settings);
  });
});
