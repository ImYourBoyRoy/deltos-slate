import { readBrowserSetting, writeBrowserSetting } from './browser-settings';
import type { ViewMode } from './types';
import type { DocumentView } from './view-labels';
import {
  compactSurfaceForState,
  initialViewStateForPreference,
  type StartupViewPreference,
} from './view-mode';

const MODE_KEY = 'markdown-native-mode';

export interface ViewSnapshot {
  mode: ViewMode;
  sourceEditorMounted: boolean;
}

/**
 * Which surface shows the document. `mode` is the page, its Markdown, or both; together with the
 * shell's editing flag it gives the four choices of the view switcher (read, write, raw, split).
 * `sourceEditorMounted` keeps the Markdown editor lazy until it is first needed.
 */
export class ViewState {
  readonly #getEditing: () => boolean;
  readonly #getCompact: () => boolean;
  mode = $state<ViewMode>('rendered');
  sourceEditorMounted = $state(false);

  constructor(startup: StartupViewPreference, getEditing: () => boolean, getCompact: () => boolean = () => false) {
    const initial = initialViewStateForPreference(
      startup,
      readBrowserSetting(MODE_KEY),
    );
    this.mode = initial.mode;
    this.sourceEditorMounted = initial.sourceEditorMounted;
    this.#getEditing = getEditing;
    this.#getCompact = getCompact;
  }

  /** Writing on the page itself: the editor shows the document the way it reads. */
  writing: boolean = $derived.by(() => this.#getEditing() && (this.mode === 'rendered' || (this.mode === 'split' && this.#getCompact())));
  /** A compact shell shows one surface; the persisted mode (e.g. Split) is kept for rotation. */
  #compactSurface = $derived.by(() => (this.#getCompact() ? compactSurfaceForState(this.mode) : undefined));
  renderedViewVisible: boolean = $derived(!this.writing && (this.#compactSurface !== undefined ? this.#compactSurface === 'rendered' : this.mode !== 'source'));
  sourceViewVisible: boolean = $derived.by(() => (this.#compactSurface !== undefined ? this.#compactSurface === 'source' : this.mode !== 'rendered'));
  effectiveMode: ViewMode = $derived.by(() => this.#compactSurface ?? this.mode);
  /** The one choice the view switcher shows. */
  choice: DocumentView = $derived.by(() => (this.writing ? 'write' : this.effectiveMode === 'rendered' ? 'read' : this.effectiveMode));
  splitViewVisible: boolean = $derived(this.renderedViewVisible && this.sourceViewVisible);

  snapshot(): ViewSnapshot {
    return { mode: this.mode, sourceEditorMounted: this.sourceEditorMounted };
  }

  /** Change any part of the layout and persist what changed. */
  apply(next: Partial<ViewSnapshot>): void {
    if (next.mode !== undefined && next.mode !== this.mode) {
      this.mode = next.mode;
      writeBrowserSetting(MODE_KEY, next.mode);
    }
    if (next.sourceEditorMounted !== undefined) this.sourceEditorMounted = next.sourceEditorMounted;
  }

  /** Switch layout the way the Render/Source/Split switcher does. */
  setMode(next: ViewMode): void {
    this.apply(next === 'rendered'
      ? { mode: next }
      : { mode: next, sourceEditorMounted: true });
  }
}
