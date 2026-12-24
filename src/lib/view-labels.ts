import type { ViewMode } from './types';

/**
 * The words the UI uses for the three view modes. The internal mode ids
 * ('rendered' | 'source' | 'split') never change; only these strings do.
 *
 * "Raw" is the user-facing name of the plain-Markdown view. Preferring
 * "Source" again is a one-line change here (`source: 'Source'`) plus the
 * matching strings in the tests and gates that assert the visible label.
 * "Show source" / "Hide source" (the editing-time source drawer) are a
 * different control and keep their wording.
 */
export const VIEW_MODE_LABELS: Readonly<Record<ViewMode, string>> = {
  rendered: 'Rendered',
  source: 'Raw',
  split: 'Split',
};

/** Spoken/long form used in menus, tooltips and the command palette. */
export function viewModeTitle(mode: ViewMode): string {
  return `${VIEW_MODE_LABELS[mode]} view`;
}
