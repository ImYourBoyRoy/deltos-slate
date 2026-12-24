/**
 * Native window title: "Document title — Markdown Desktop", with a leading bullet while the
 * document has unsaved edits. The OS title feeds the taskbar, Alt+Tab, and screen-reader window
 * announcements, so it names the document the user is in rather than only the app.
 */
export const APP_WINDOW_TITLE = 'Markdown Desktop';

/** Longest document title put in the window title; taskbars truncate long ones anyway. */
const MAX_TITLE_CHARS = 120;

export function windowTitleFor(documentTitle: string | undefined, dirty = false): string {
  const name = documentTitle?.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS);
  if (!name) return APP_WINDOW_TITLE;
  return `${dirty ? '• ' : ''}${name} — ${APP_WINDOW_TITLE}`;
}
