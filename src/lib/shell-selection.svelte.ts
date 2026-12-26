import type { TextSelection } from './formatting';

/**
 * Cross-pane selection state owned by the shell: the authoritative source
 * caret/range, the rendered block under the pointer, and the selected block.
 * Grouping the five fields keeps the "select this mapped block everywhere"
 * assignment sequence in one place.
 */
export class ShellSelection {
  editor = $state.raw<TextSelection>({ from: 0, to: 0 });
  /** True while the user's last selection originated in the source editor. */
  sourceActive = $state(false);
  hoveredMapId = $state<string | undefined>();
  selectedMapId = $state<string | undefined>();
  /** Source range projected from the rendered pane (or a Find/issue reveal). */
  selectedVisual = $state.raw<TextSelection | undefined>();
  /** Counts caret moves on the rendered page: inside one block the selection itself stays the same. */
  caretMoves = $state(0);
  /** Where the rendered page puts the caret after its next render, so typing can go on. */
  caretRequest = $state.raw<TextSelection | null>(null);

  /** Reset everything when the visible document changes. */
  clear(): void {
    this.editor = { from: 0, to: 0 };
    this.sourceActive = false;
    this.caretRequest = null;
    this.hoveredMapId = undefined;
    this.selectedMapId = undefined;
    this.selectedVisual = undefined;
  }

  /** Drop pointer/selection identity that belonged to a previous source revision. */
  clearMapped(): void {
    this.hoveredMapId = undefined;
    this.selectedMapId = undefined;
    this.selectedVisual = undefined;
  }

  /** Select a mapped block and mirror its source range into the editor selection. */
  selectBlock(mapId: string | undefined, selection: TextSelection): void {
    this.selectedMapId = mapId;
    this.selectedVisual = selection;
    this.editor = selection;
  }

  /** Mirror a new source range after an edit without changing the selected block. */
  moveTo(selection: TextSelection, options?: { visual?: boolean }): void {
    this.editor = selection;
    if (options?.visual) this.selectedVisual = selection;
  }
}
