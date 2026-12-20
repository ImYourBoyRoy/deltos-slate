import { describe, expect, it } from 'vitest';
import { AppDialogState } from './app-dialogs.svelte';

describe('AppDialogState', () => {
  it('registers the legacy palette and recent overlays on the stack so Escape closes only the top one', () => {
    const dialogs = new AppDialogState();
    dialogs.openRecent();
    dialogs.openPalette();
    expect(dialogs.stack.depth).toBe(2);
    expect(dialogs.legacyOverlayOpen).toBe(true);

    expect(dialogs.stack.closeTop()).toBe(true);
    expect(dialogs.palette).toBe(false);
    expect(dialogs.recent).toBe(true);
    dialogs.closeRecent();
    expect(dialogs.stack.depth).toBe(0);
    expect(dialogs.legacyOverlayOpen).toBe(false);
  });

  it('opening an overlay twice does not stack it twice', () => {
    const dialogs = new AppDialogState();
    dialogs.openPalette();
    dialogs.openPalette();
    expect(dialogs.stack.depth).toBe(1);
  });

  it('treats shutdown, recovery, conflict and recovery errors as blocking', () => {
    const dialogs = new AppDialogState();
    expect(dialogs.blocking).toBe(false);
    dialogs.shutdownConfirm = true;
    expect(dialogs.blocking).toBe(true);
    dialogs.shutdownConfirm = false;
    dialogs.recoveryError = 'disk full';
    expect(dialogs.blocking).toBe(true);
    dialogs.recoveryError = undefined;
    dialogs.conflict = { tabId: 'a', diskSource: '', currentRevision: 'r', diskMeta: {} as never };
    expect(dialogs.blocking).toBe(true);
  });
});
