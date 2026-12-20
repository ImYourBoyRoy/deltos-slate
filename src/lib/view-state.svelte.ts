import { readBrowserSetting, writeBrowserSetting } from './browser-settings';
import type { ViewMode } from './types';
import {
  compactSurfaceForState,
  effectiveViewModeForState,
  initialViewStateForPreference,
  sourceViewVisibleForState,
  type StartupViewPreference,
} from './view-mode';

const MODE_KEY = 'markdown-native-mode';
const SOURCE_DRAWER_KEY = 'markdown-native-source-drawer';

export interface ViewSnapshot {
  mode: ViewMode;
  sourceVisible: boolean;
  sourceEditorMounted: boolean;
}

/**
 * Render / Source / Split layout. The startup preference is independent from
 * `mode`, which changes freely during a session; `sourceVisible` is the
 * collapsible drawer used in Render. `sourceEditorMounted` keeps CodeMirror
 * lazy until first needed and then alive while the drawer is collapsed.
 * Mode and drawer visibility persist from `apply`, not from component effects.
 */
export class ViewState {
  readonly #getEditing: () => boolean;
  readonly #getCompact: () => boolean;
  mode = $state<ViewMode>('rendered');
  sourceVisible = $state(false);
  sourceEditorMounted = $state(false);

  constructor(startup: StartupViewPreference, getEditing: () => boolean, getCompact: () => boolean = () => false) {
    const initial = initialViewStateForPreference(
      startup,
      readBrowserSetting(MODE_KEY),
      readBrowserSetting(SOURCE_DRAWER_KEY) === 'true',
    );
    this.mode = initial.mode;
    this.sourceVisible = initial.sourceVisible;
    this.sourceEditorMounted = initial.sourceEditorMounted;
    this.#getEditing = getEditing;
    this.#getCompact = getCompact;
  }

  /** A compact shell shows one surface; the persisted mode (e.g. Split) is kept for rotation. */
  #compactSurface = $derived.by(() => (this.#getCompact() ? compactSurfaceForState(this.mode, this.#getEditing(), this.sourceVisible) : undefined));
  renderedViewVisible: boolean = $derived(this.#compactSurface !== undefined ? this.#compactSurface === 'rendered' : this.mode !== 'source');
  sourceViewVisible: boolean = $derived.by(() => (this.#compactSurface !== undefined ? this.#compactSurface === 'source' : sourceViewVisibleForState(this.mode, this.#getEditing(), this.sourceVisible)));
  effectiveMode: ViewMode = $derived.by(() => this.#compactSurface ?? effectiveViewModeForState(this.mode, this.#getEditing(), this.sourceVisible));
  splitViewVisible: boolean = $derived(this.renderedViewVisible && this.sourceViewVisible);

  snapshot(): ViewSnapshot {
    return { mode: this.mode, sourceVisible: this.sourceVisible, sourceEditorMounted: this.sourceEditorMounted };
  }

  /** Change any part of the layout and persist what changed. */
  apply(next: Partial<ViewSnapshot>): void {
    if (next.mode !== undefined && next.mode !== this.mode) {
      this.mode = next.mode;
      writeBrowserSetting(MODE_KEY, next.mode);
    }
    if (next.sourceVisible !== undefined && next.sourceVisible !== this.sourceVisible) {
      this.sourceVisible = next.sourceVisible;
      writeBrowserSetting(SOURCE_DRAWER_KEY, String(next.sourceVisible));
    }
    if (next.sourceEditorMounted !== undefined) this.sourceEditorMounted = next.sourceEditorMounted;
  }

  /** Switch layout the way the Render/Source/Split switcher does. */
  setMode(next: ViewMode): void {
    this.apply(next === 'rendered'
      ? { mode: next, sourceVisible: false }
      : { mode: next, sourceVisible: true, sourceEditorMounted: true });
  }
}
