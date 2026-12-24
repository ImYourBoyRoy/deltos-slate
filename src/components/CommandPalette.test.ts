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

describe('CommandPalette chrome', () => {
  it('draws the search icon as SVG and marks the Enter hint as decorative', () => {
    const { container } = render(CommandPalette, { props: { commands: [['New Document', vi.fn()]], query: '', index: 0, onQueryChange: vi.fn(), onKeydown: vi.fn(), onSelect: vi.fn(), onClose: vi.fn() } });
    expect(container.querySelector('.palette-glyph')).toBeNull();
    expect(container.querySelector('.palette-input svg.icon')).toBeTruthy();
    expect(container.querySelector('.palette-list kbd[aria-hidden="true"]')).toBeTruthy();
  });
});

describe('CommandPalette rows', () => {
  it('shows an optional shortcut as plain text and keeps option names clean', () => {
    render(CommandPalette, { props: { commands: [['Save', vi.fn(), 'Ctrl+S'], ['Settings', vi.fn()]] as const, query: '', index: 0, onQueryChange: vi.fn(), onKeydown: vi.fn(), onSelect: vi.fn(), onClose: vi.fn() } });
    const save = screen.getByRole('option', { name: 'Save' });
    expect(save.querySelector('.palette-shortcut')?.textContent).toBe('Ctrl+S');
    expect(screen.getByRole('option', { name: 'Settings' }).querySelector('.palette-shortcut')).toBeNull();
  });

  it('says so when nothing matches', () => {
    render(CommandPalette, { props: { commands: [] as const, query: 'zzz', index: 0, onQueryChange: vi.fn(), onKeydown: vi.fn(), onSelect: vi.fn(), onClose: vi.fn() } });
    expect(screen.getByRole('status').textContent).toContain('No commands match');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  it('lists the footer hints in reading order: navigate, select, close', () => {
    const { container } = render(CommandPalette, { props: { commands: [['Save', vi.fn()]] as const, query: '', index: 0, onQueryChange: vi.fn(), onKeydown: vi.fn(), onSelect: vi.fn(), onClose: vi.fn() } });
    expect([...container.querySelectorAll('.palette-footer > span')].map((span) => span.textContent?.replace(/[↑↓↵]/g, '').trim())).toEqual(['Navigate', 'Select', 'Esc Close']);
  });
});
