import type { ViewMode } from './types';

/**
 * The words the UI uses for the three view modes. The internal mode ids
 * ('rendered' | 'source' | 'split') never change; only these strings do.
 * "Raw" is the user-facing name of the plain-Markdown view.
 */
export const VIEW_MODE_LABELS: Readonly<Record<ViewMode, string>> = {
  rendered: 'Read',
  source: 'Raw',
  split: 'Split',
};

/**
 * The four ways to work on a document, as one choice. `read` and `write` are the page itself;
 * `source` and `split` are the Markdown behind it.
 */
export type DocumentView = 'read' | 'write' | 'source' | 'split';
export const DOCUMENT_VIEWS: readonly { id: DocumentView; label: string; hint: string }[] = [
  { id: 'read', label: 'Read', hint: 'Read the page' },
  { id: 'write', label: 'Write', hint: 'Write on the page' },
  { id: 'source', label: VIEW_MODE_LABELS.source, hint: 'Edit the plain Markdown' },
  { id: 'split', label: VIEW_MODE_LABELS.split, hint: 'Plain Markdown beside the page' },
];

/** Spoken/long form used in menus, tooltips and the command palette. */
export function viewModeTitle(mode: ViewMode): string {
  return `${VIEW_MODE_LABELS[mode]} view`;
}
