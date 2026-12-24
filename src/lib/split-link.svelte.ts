// ./src/lib/split-link.svelte.ts
import { persistAppSetting, readAppSetting } from './app-settings';

const SPLIT_LINK_KEY = 'splitLinkScroll';

/**
 * Split view's "Link scrolling" preference: while on, scrolling either pane moves the other to the
 * same document position. On by default and stored through the native settings boundary (validated
 * in `settings.rs`).
 */
class SplitLinkState {
  enabled = $state(true);
  loaded = $state(false);

  async load(): Promise<void> {
    try {
      const saved = await readAppSetting<unknown>(SPLIT_LINK_KEY);
      this.enabled = saved !== false;
    } catch {
      // An unavailable store leaves the default.
    }
    this.loaded = true;
  }

  set(enabled: boolean): void {
    this.enabled = enabled;
    persistAppSetting(SPLIT_LINK_KEY, enabled);
  }

  toggle(): void {
    this.set(!this.enabled);
  }
}

export const splitLink = new SplitLinkState();
