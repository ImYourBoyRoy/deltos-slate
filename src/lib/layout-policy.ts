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
