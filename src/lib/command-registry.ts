/**
 * One registry for every user-invokable shell command.
 *
 * The command palette, the native menu bridge (`menu-action` events whose ids
 * are defined in src-tauri/src/lib.rs) and the global keyboard shortcuts all
 * resolve through the same table so a command cannot drift between surfaces.
 */

export type CommandSource = 'menu' | 'palette' | 'keyboard';

export interface CommandInvocation {
  source: CommandSource;
  event?: KeyboardEvent;
}

export interface AppCommand {
  /** Stable identifier. When `menu` is true this is the native menu item id. */
  id: string;
  title: string;
  /** True when the Rust menu emits `id` through the `menu-action` event. */
  menu?: boolean;
  /** Listed in the command palette (default: false). */
  palette?: boolean;
  /**
   * Keyboard accelerators such as `Mod+Shift+P`, `Alt+ArrowLeft` or `F11`.
   * `Mod` is Ctrl on Windows/Linux and Cmd on macOS (either is accepted, as
   * the shell has always done). Modifiers must match exactly.
   */
  shortcut?: string | readonly string[];
  /** Return false to make the command unavailable for this invocation. */
  when?: (invocation: CommandInvocation) => boolean;
  run: (invocation: CommandInvocation) => void | Promise<void>;
}

export interface ParsedShortcut {
  mod: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

export function parseShortcut(shortcut: string): ParsedShortcut {
  const parts = shortcut.split('+').map((part) => part.trim()).filter(Boolean);
  const key = parts.pop() ?? '';
  const modifiers = new Set(parts.map((part) => part.toLowerCase()));
  return {
    mod: modifiers.has('mod') || modifiers.has('ctrl') || modifiers.has('cmd'),
    shift: modifiers.has('shift'),
    alt: modifiers.has('alt'),
    key,
  };
}

type ShortcutEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

export function matchesShortcut(event: ShortcutEvent, shortcut: string): boolean {
  const parsed = parseShortcut(shortcut);
  if ((event.ctrlKey || event.metaKey) !== parsed.mod) return false;
  if (event.altKey !== parsed.alt) return false;
  if (event.shiftKey !== parsed.shift) return false;
  const key = parsed.key.length === 1 ? parsed.key.toLowerCase() : parsed.key;
  const pressed = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  return pressed === key;
}

const MAC_GLYPHS: Record<string, string> = { mod: '⌘', shift: '⇧', alt: '⌥' };
const KEY_LABELS: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
};

/** Human-readable accelerator: `Ctrl+Shift+P` or `⌘⇧P`. */
export function formatShortcut(shortcut: string, mac: boolean): string {
  const parsed = parseShortcut(shortcut);
  const key = KEY_LABELS[parsed.key] ?? (parsed.key.length === 1 ? parsed.key.toUpperCase() : parsed.key);
  if (mac) {
    return `${parsed.mod ? MAC_GLYPHS.mod : ''}${parsed.alt ? MAC_GLYPHS.alt : ''}${parsed.shift ? MAC_GLYPHS.shift : ''}${key}`;
  }
  return [parsed.mod ? 'Ctrl' : '', parsed.alt ? 'Alt' : '', parsed.shift ? 'Shift' : '', key]
    .filter(Boolean)
    .join('+');
}

export function shortcutsOf(command: AppCommand): readonly string[] {
  if (!command.shortcut) return [];
  return typeof command.shortcut === 'string' ? [command.shortcut] : command.shortcut;
}

/** A palette row: title, action, and the display label of its first shortcut (empty when it has none). */
export type PaletteEntry = readonly [title: string, run: () => void, shortcut?: string];

export interface CommandRegistry {
  readonly commands: readonly AppCommand[];
  get(id: string): AppCommand | undefined;
  /** Run by id; returns false when unknown or currently unavailable. */
  run(id: string, invocation: CommandInvocation): boolean;
  /** Native menu bridge: run the command whose menu id is `menuId`. */
  runMenu(menuId: string): boolean;
  /** Keyboard bridge: run the first enabled command bound to the event. */
  runKey(event: KeyboardEvent): AppCommand | undefined;
  /** Palette rows (in registration order) filtered by a case-insensitive title match. */
  paletteEntries(query?: string, mac?: boolean): PaletteEntry[];
  /** Display label for a command accelerator. */
  shortcutLabel(id: string, mac: boolean, index?: number): string;
}

export function createCommandRegistry(commands: readonly AppCommand[]): CommandRegistry {
  const byId = new Map<string, AppCommand>();
  for (const command of commands) {
    if (byId.has(command.id)) throw new Error(`Duplicate command id: ${command.id}`);
    byId.set(command.id, command);
  }

  function available(command: AppCommand, invocation: CommandInvocation): boolean {
    return command.when ? command.when(invocation) : true;
  }

  function run(id: string, invocation: CommandInvocation): boolean {
    const command = byId.get(id);
    if (!command || !available(command, invocation)) return false;
    void command.run(invocation);
    return true;
  }

  return {
    commands,
    get: (id) => byId.get(id),
    run,
    runMenu(menuId) {
      const command = byId.get(menuId);
      if (!command?.menu) return false;
      return run(menuId, { source: 'menu' });
    },
    runKey(event) {
      for (const command of commands) {
        if (!shortcutsOf(command).some((shortcut) => matchesShortcut(event, shortcut))) continue;
        const invocation: CommandInvocation = { source: 'keyboard', event };
        if (!available(command, invocation)) continue;
        event.preventDefault();
        void command.run(invocation);
        return command;
      }
      return undefined;
    },
    paletteEntries(query = '', mac = false) {
      const needle = query.toLowerCase();
      return commands
        .filter((command) => command.palette && command.title.toLowerCase().includes(needle) && available(command, { source: 'palette' }))
        .map((command): PaletteEntry => {
          const first = shortcutsOf(command)[0];
          return [command.title, () => { run(command.id, { source: 'palette' }); }, first ? formatShortcut(first, mac) : ''];
        });
    },
    shortcutLabel(id, mac, index = 0) {
      const shortcut = shortcutsOf(byId.get(id) ?? { id, title: '', run: () => undefined })[index];
      return shortcut ? formatShortcut(shortcut, mac) : '';
    },
  };
}
