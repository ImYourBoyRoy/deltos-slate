import { describe, expect, it, vi } from 'vitest';
import {
  createCommandRegistry,
  formatShortcut,
  matchesShortcut,
  parseShortcut,
  type AppCommand,
} from './command-registry';
import { defined } from '../test-support';

function key(init: Partial<KeyboardEventInit> & { key: string }): KeyboardEvent {
  return new KeyboardEvent('keydown', { cancelable: true, ...init });
}

describe('shortcut parsing', () => {
  it('parses modifiers and keys', () => {
    expect(parseShortcut('Mod+Shift+P')).toEqual({ mod: true, shift: true, alt: false, key: 'P' });
    expect(parseShortcut('Alt+ArrowLeft')).toEqual({ mod: false, shift: false, alt: true, key: 'ArrowLeft' });
    expect(parseShortcut('F11')).toEqual({ mod: false, shift: false, alt: false, key: 'F11' });
  });

  it('accepts either Ctrl or Cmd for Mod and matches letters case-insensitively', () => {
    expect(matchesShortcut(key({ key: 's', ctrlKey: true }), 'Mod+S')).toBe(true);
    expect(matchesShortcut(key({ key: 'S', metaKey: true }), 'Mod+S')).toBe(true);
    expect(matchesShortcut(key({ key: 'S', ctrlKey: true, shiftKey: true }), 'Mod+S')).toBe(false);
    expect(matchesShortcut(key({ key: 'S', ctrlKey: true, shiftKey: true }), 'Mod+Shift+S')).toBe(true);
    expect(matchesShortcut(key({ key: 's' }), 'Mod+S')).toBe(false);
  });

  it('keeps Alt shortcuts exact so AltGr text entry is not captured', () => {
    expect(matchesShortcut(key({ key: 's', ctrlKey: true, altKey: true }), 'Mod+S')).toBe(false);
    expect(matchesShortcut(key({ key: 's', ctrlKey: true, altKey: true }), 'Mod+Alt+S')).toBe(true);
    expect(matchesShortcut(key({ key: 'ArrowLeft', altKey: true }), 'Alt+ArrowLeft')).toBe(true);
  });

  it('formats platform labels', () => {
    expect(formatShortcut('Mod+Shift+P', false)).toBe('Ctrl+Shift+P');
    expect(formatShortcut('Mod+Shift+P', true)).toBe('⌘⇧P');
    expect(formatShortcut('Mod+K', true)).toBe('⌘K');
    expect(formatShortcut('Alt+ArrowLeft', false)).toBe('Alt+←');
  });
});

describe('command registry', () => {
  function commands(run = vi.fn()): AppCommand[] {
    return [
      { id: 'new-document', title: 'New Document', menu: true, palette: true, shortcut: 'Mod+N', run },
      { id: 'command-palette', title: 'Command Palette', menu: true, shortcut: ['Mod+K', 'Mod+Shift+P'], run },
      { id: 'save', title: 'Save Document', menu: true, palette: true, shortcut: 'Mod+S', run },
      { id: 'undo', title: 'Undo', menu: true, shortcut: 'Mod+Z', when: (invocation) => invocation.source !== 'keyboard', run },
      { id: 'insert-math', title: 'Insert Math Block', palette: true, run },
    ];
  }

  it('rejects duplicate ids', () => {
    expect(() => createCommandRegistry([
      { id: 'a', title: 'A', run: () => undefined },
      { id: 'a', title: 'B', run: () => undefined },
    ])).toThrow(/Duplicate command id/);
  });

  it('feeds the palette in order with case-insensitive filtering and only palette commands', () => {
    const registry = createCommandRegistry(commands());
    expect(registry.paletteEntries().map(([title]) => title)).toEqual(['New Document', 'Save Document', 'Insert Math Block']);
    expect(registry.paletteEntries('SAVE').map(([title]) => title)).toEqual(['Save Document']);
    // The third element is the first shortcut as the platform shows it ('' when a command has none).
    expect(registry.paletteEntries().map(([, , shortcut]) => shortcut)).toEqual(['Ctrl+N', 'Ctrl+S', '']);
    expect(registry.paletteEntries('new', true).map(([, , shortcut]) => shortcut)).toEqual(['⌘N']);
  });

  it('runs palette rows with the palette invocation source', () => {
    const run = vi.fn();
    const registry = createCommandRegistry(commands(run));
    defined(registry.paletteEntries('new')[0], 'palette entry')[1]();
    expect(run).toHaveBeenCalledWith({ source: 'palette' });
  });

  it('only exposes menu-flagged commands to the native menu bridge', () => {
    const run = vi.fn();
    const registry = createCommandRegistry(commands(run));
    expect(registry.runMenu('save')).toBe(true);
    expect(run).toHaveBeenCalledWith({ source: 'menu' });
    expect(registry.runMenu('insert-math')).toBe(false);
    expect(registry.runMenu('missing')).toBe(false);
  });

  it('dispatches keyboard shortcuts, honours when(), and prevents default only when handled', () => {
    const run = vi.fn();
    const registry = createCommandRegistry(commands(run));
    const save = key({ key: 's', ctrlKey: true });
    expect(registry.runKey(save)?.id).toBe('save');
    expect(save.defaultPrevented).toBe(true);

    const palette = key({ key: 'p', ctrlKey: true, shiftKey: true });
    expect(registry.runKey(palette)?.id).toBe('command-palette');

    const undo = key({ key: 'z', ctrlKey: true });
    expect(registry.runKey(undo)).toBeUndefined();
    expect(undo.defaultPrevented).toBe(false);
    expect(registry.run('undo', { source: 'menu' })).toBe(true);
  });

  it('labels accelerators per platform and index', () => {
    const registry = createCommandRegistry(commands());
    expect(registry.shortcutLabel('command-palette', false)).toBe('Ctrl+K');
    expect(registry.shortcutLabel('command-palette', false, 1)).toBe('Ctrl+Shift+P');
    expect(registry.shortcutLabel('command-palette', true, 1)).toBe('⌘⇧P');
    expect(registry.shortcutLabel('insert-math', false)).toBe('');
  });
});
