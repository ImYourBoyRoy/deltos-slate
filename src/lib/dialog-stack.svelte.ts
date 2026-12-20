import { getContext, setContext } from 'svelte';

export interface DialogEntry {
  id: string;
  /** True for native <dialog> modals (the platform handles focus + inertness). */
  native: boolean;
  /** Return false for dialogs that must not be dismissed (busy or mandatory). */
  dismissible: () => boolean;
  close: () => void;
  /** Element that had focus when the dialog opened; focus returns there. */
  opener: HTMLElement | null;
}

/**
 * Ordered stack of open dialogs. Only the top entry may be closed by Escape
 * or a backdrop click; dialogs below it stay open.
 */
export class DialogStack {
  entries = $state.raw<readonly DialogEntry[]>([]);
  /** Opener of the dialog that closed in this task, handed to a successor. */
  #handoff: HTMLElement | null = null;
  #handoffTimer: ReturnType<typeof setTimeout> | undefined;

  get top(): DialogEntry | undefined {
    return this.entries.at(-1);
  }

  get depth(): number {
    return this.entries.length;
  }

  get hasNative(): boolean {
    return this.entries.some((entry) => entry.native);
  }

  isTop(id: string): boolean {
    return this.top?.id === id;
  }

  has(id: string): boolean {
    return this.entries.some((entry) => entry.id === id);
  }

  /**
   * Choose the opener for a dialog that is opening now. A dialog that replaces
   * one closed in the same task inherits that dialog's opener, so a chained
   * flow (About -> Install confirm) still returns focus to the real control.
   */
  resolveOpener(): HTMLElement | null {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) return active;
    return this.#handoff;
  }

  push(entry: DialogEntry): () => void {
    this.entries = [...this.entries, entry];
    return () => this.remove(entry);
  }

  remove(entry: DialogEntry): void {
    if (!this.entries.includes(entry)) return;
    this.entries = this.entries.filter((candidate) => candidate !== entry);
    this.#handoff = entry.opener;
    if (this.#handoffTimer !== undefined) clearTimeout(this.#handoffTimer);
    this.#handoffTimer = setTimeout(() => { this.#handoff = null; }, 0);
  }

  /**
   * Ask the top dialog to close. Returns true when a dialog was on top (the
   * Escape key is then consumed even if that dialog refuses to close).
   */
  closeTop(): boolean {
    const top = this.top;
    if (!top) return false;
    if (top.dismissible()) top.close();
    return true;
  }

  /** Close `id` only if it is the top dialog and dismissible. */
  requestClose(id: string): void {
    const top = this.top;
    if (top?.id === id && top.dismissible()) top.close();
  }
}

export const DIALOG_STACK_CONTEXT = Symbol('markdown-desktop.dialog-stack');
const fallbackStack = new DialogStack();

export function provideDialogStack(stack: DialogStack = new DialogStack()): DialogStack {
  setContext(DIALOG_STACK_CONTEXT, stack);
  return stack;
}

/** The nearest provided stack, or a module-level one for stand-alone dialogs. */
export function useDialogStack(): DialogStack {
  return getContext<DialogStack | undefined>(DIALOG_STACK_CONTEXT) ?? fallbackStack;
}
