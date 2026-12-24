/**
 * The mounted source (Raw) editor's scroll position, in authored source offsets.
 *
 * `MarkdownEditor` registers itself here once its CodeMirror view exists so the shell can carry the
 * reading position across a Rendered <-> Raw switch without importing CodeMirror itself.
 */
export interface SourceViewport {
  /** Authored source offset of the line at the top of the editor, or null when it cannot be told. */
  topOffset(): number | null;
  /** Scroll so the line holding `offset` is at the top of the editor. */
  reveal(offset: number): void;
  /** The element that scrolls the editor (CodeMirror's scroller). */
  scroller(): HTMLElement | null;
  /**
   * Fractional authored source offset at the top edge of the editor: the line there, plus how far
   * through that (possibly wrapped) line the edge sits. Null when it cannot be told.
   */
  topPosition(): number | null;
  /** Scroll so the fractional authored `offset` sits at the top edge; returns the scrollTop it set. */
  scrollToPosition(offset: number): number | null;
  /** Whether the whole of `from..to` (authored offsets) is inside the visible area, minus `margin` px. */
  rangeVisible(from: number, to: number, margin: number): boolean;
}

let current: SourceViewport | null = null;

/** Register the live editor; the returned function unregisters it (only if it is still current). */
export function registerSourceViewport(viewport: SourceViewport): () => void {
  current = viewport;
  return () => {
    if (current === viewport) current = null;
  };
}

export function sourceViewport(): SourceViewport | null {
  return current;
}
