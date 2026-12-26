/**
 * Layout policy: which shell the available space calls for.
 *
 * Decided from the real viewport, not a device flag, so tablets, foldables and
 * narrow desktop windows behave sensibly:
 *
 * - `compact`: narrower than a phone in portrait (Material "compact" width,
 *   under 600 CSS px). One document surface at a time; sidebars are drawers.
 * - `short`: a touch device that is wide but not tall, i.e. a phone in
 *   landscape (height at most 600 CSS px). Split is allowed; chrome is slimmed
 *   to leave the vertical space to the document.
 * - `regular`: everything else, including every desktop window (the native
 *   window floor is 920 x 600+, and desktop pointers are not coarse).
 */
export type LayoutKind = 'regular' | 'compact' | 'short';

export const COMPACT_MAX_WIDTH = 599;
export const SHORT_MAX_HEIGHT = 600;

export interface ViewportMetrics {
  width: number;
  height: number;
  /** Primary pointer is a finger (`pointer: coarse`). */
  coarsePointer: boolean;
}

export function layoutKindFor({ width, height, coarsePointer }: ViewportMetrics): LayoutKind {
  if (width <= COMPACT_MAX_WIDTH) return 'compact';
  if (coarsePointer && height <= SHORT_MAX_HEIGHT && width > height) return 'short';
  return 'regular';
}

/** Split needs two usable panes side by side; a compact portrait shell has one. */
export function splitAllowedFor(kind: LayoutKind): boolean {
  return kind !== 'compact';
}

/** Sidebars become overlay drawers whenever the document needs the full width. */
export function sidebarsAreDrawersFor(kind: LayoutKind): boolean {
  return kind !== 'regular';
}

/** Where an opened document starts. The product is reader-first, so reading is the default. */
export type OpenDocumentsIn = 'reading' | 'editing';

export function normalizeOpenDocumentsIn(value: unknown): OpenDocumentsIn {
  return value === 'editing' ? 'editing' : 'reading';
}

/**
 * Whether opening a document starts in visual editing. Every layout opens to the rendered reader
 * unless the user chose "Editing view" in Settings, and even then only a roomy window with a
 * physical keyboard does: a phone never raises the soft keyboard over a document the user only
 * wants to read. Editing is one click (or Ctrl+E) away.
 */
export function editsOnOpenFor(kind: LayoutKind, openIn: OpenDocumentsIn = 'reading'): boolean {
  return openIn === 'editing' && kind === 'regular';
}

/** Below this the visual viewport is just a URL bar or rounding, not a soft keyboard. */
export const KEYBOARD_MIN_INSET = 120;

export interface VisualViewportMetrics {
  /** `window.innerHeight`: the layout viewport. */
  layoutHeight: number;
  /** `visualViewport.height`. */
  visualHeight: number;
  /** `visualViewport.scale` (1 unless pinch-zoomed). */
  scale: number;
}

/**
 * Height of the on-screen keyboard that covers the page, in CSS px (0 when none).
 *
 * Android WebView honours `interactive-widget=resizes-content` only when the host
 * window itself resizes; an edge-to-edge activity does not, so the layout viewport
 * stays full height while the *visual* viewport shrinks. Where the layout viewport
 * does shrink, both heights match and this is 0, so the two behaviours never add up.
 * How far the visual viewport is panned does not matter: the keyboard is just as tall.
 */
export function keyboardInsetFor({ layoutHeight, visualHeight, scale }: VisualViewportMetrics): number {
  if (!(scale <= 1.01)) return 0; // pinch zoom also shrinks the visual viewport
  const inset = Math.round(layoutHeight - visualHeight);
  return inset >= KEYBOARD_MIN_INSET ? inset : 0;
}
