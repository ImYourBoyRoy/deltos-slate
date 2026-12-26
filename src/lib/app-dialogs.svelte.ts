import { getContext, setContext, tick } from 'svelte';
import type { ConflictState, PendingAssetDrop } from './app-shell';
import { DialogStack, type DialogEntry } from './dialog-stack.svelte';
import type { RecoveryInfo } from './types';

/**
 * Which application dialogs are open and the data each one needs.
 *
 * Every native <dialog> is mounted by AppDialogs.svelte from this state. The
 * command palette and Open Recent still render their own overlay markup (they
 * belong to another owner), so they register with the same stack here; Escape
 * therefore closes only the topmost dialog of either kind.
 */
export class AppDialogState {
  settings = $state(false);
  about = $state(false);
  /** Earlier versions of this document. */
  versionsTabId = $state<string | undefined>();
  defaultApp = $state(false);
  palette = $state(false);
  recent = $state(false);
  closeTabId = $state<string | undefined>();
  reloadTabId = $state<string | undefined>();
  assetDrop = $state.raw<PendingAssetDrop | null>(null);
  recoveryItems = $state.raw<RecoveryInfo[]>([]);
  selectedRecoveryId = $state<string | undefined>();
  recoveryError = $state<string | undefined>();
  conflict = $state.raw<ConflictState | null>(null);
  shutdownConfirm = $state(false);
  shutdownBusy = $state(false);
  shutdownError = $state<string | undefined>();

  readonly stack: DialogStack;
  #legacy = new Map<string, DialogEntry>();

  constructor(stack: DialogStack = new DialogStack()) {
    this.stack = stack;
  }

  /** Dialogs that must interrupt the shell until resolved. */
  get blocking(): boolean {
    return this.shutdownConfirm
      || this.shutdownBusy
      || this.recoveryItems.length > 0
      || this.conflict !== null
      || Boolean(this.recoveryError);
  }

  /** True while a non-native overlay (palette, recent) owns the screen. */
  get legacyOverlayOpen(): boolean {
    return this.palette || this.recent;
  }

  openPalette(): void {
    if (this.palette) return;
    this.palette = true;
    this.#register('palette', () => this.closePalette());
  }

  closePalette(): void {
    this.palette = false;
    this.#unregister('palette');
  }

  openRecent(): void {
    if (this.recent) return;
    this.recent = true;
    this.#register('recent', () => this.closeRecent());
  }

  closeRecent(): void {
    this.recent = false;
    this.#unregister('recent');
  }

  closeReload(): void {
    this.reloadTabId = undefined;
  }

  #register(id: string, close: () => void): void {
    const entry: DialogEntry = {
      id,
      native: false,
      dismissible: () => true,
      close,
      opener: this.stack.resolveOpener(),
    };
    this.#legacy.set(id, entry);
    this.stack.push(entry);
  }

  #unregister(id: string): void {
    const entry = this.#legacy.get(id);
    if (!entry) return;
    this.#legacy.delete(id);
    this.stack.remove(entry);
    const opener = entry.opener;
    if (opener?.isConnected && !this.stack.hasNative) void tick().then(() => { if (opener.isConnected) opener.focus(); });
  }
}

const APP_DIALOGS = Symbol('deltos-slate.app-dialogs');

export function provideAppDialogs(state: AppDialogState): AppDialogState {
  setContext(APP_DIALOGS, state);
  return state;
}

export function useAppDialogs(): AppDialogState {
  const state = getContext<AppDialogState | undefined>(APP_DIALOGS);
  if (!state) throw new Error('AppDialogState context is not provided');
  return state;
}

/** Intents emitted by AppDialogs.svelte; the shell implements them. */
export interface AppDialogActions {
  cancelCloseTab(): void;
  confirmCloseTab(): void;
  cancelReload(): void;
  confirmReload(): void;
  cancelAssetDrop(): void;
  chooseAssetDrop(mode: 'copy' | 'link'): void;
  cancelDefaultApp(): void;
  confirmDefaultApp(): void;
  closeAbout(): void;
  keepMine(): void;
  reloadFromConflict(): void;
  restoreRecovery(): void;
  discardRecovery(): void;
  discardAllRecovery(): void;
  retryRecovery(): void;
  dismissRecoveryError(): void;
  cancelShutdown(): void;
  finishShutdown(choice: 'save' | 'recover'): void;
  openGithub(): void;
  openProjectLink(url: string, label: string): void;
  checkForUpdates(): void;
}
