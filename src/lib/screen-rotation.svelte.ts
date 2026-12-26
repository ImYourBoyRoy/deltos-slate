/**
 * Which way up the app stays on a phone: with the phone, upright, or on its side.
 * Android keeps its own copy (SystemChromePlugin.kt) so the next start is already turned;
 * this one only says what the controls show.
 */
import { invoke } from '@tauri-apps/api/core';
import { isAndroidWebview } from './android-chrome';
import { readBrowserSetting, writeBrowserSetting } from './browser-settings';
import { isTauri } from './ipc';
import type { IconName } from '../components/Icon.svelte';

export type ScreenRotation = 'auto' | 'portrait' | 'landscape';

export const SCREEN_ROTATIONS: readonly { id: ScreenRotation; label: string; icon: IconName }[] = [
  { id: 'auto', label: 'Auto', icon: 'screenAuto' },
  { id: 'portrait', label: 'Portrait', icon: 'screenPortrait' },
  { id: 'landscape', label: 'Landscape', icon: 'screenLandscape' },
];

const KEY = 'markdown-native-screen-rotation';

function remembered(): ScreenRotation {
  const value = readBrowserSetting(KEY);
  return value === 'portrait' || value === 'landscape' ? value : 'auto';
}

class ScreenRotationState {
  mode = $state<ScreenRotation>(remembered());

  /** Only phones and tablets turn; a window is whatever shape its owner gives it. */
  get available(): boolean {
    return isAndroidWebview();
  }

  async set(mode: ScreenRotation): Promise<void> {
    const before = this.mode;
    this.mode = mode;
    writeBrowserSetting(KEY, mode);
    if (!isTauri) return;
    try {
      await invoke('set_orientation', { mode });
    } catch {
      this.mode = before;
      writeBrowserSetting(KEY, before);
    }
  }

  /** The one-tap lock: hold the screen the way it is now, or let it turn again. */
  toggleLock(landscape: boolean): Promise<void> {
    return this.set(this.mode === 'auto' ? (landscape ? 'landscape' : 'portrait') : 'auto');
  }
}

export const screenRotation = new ScreenRotationState();
