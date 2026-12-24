// ./src/lib/status-message.ts
/**
 * Shared semantics for the shell's one status message (StatusLine): which
 * messages are news, and what tone they carry. The desktop toast uses it
 * today; the phone snackbar (layout-policy-status.ts) keeps its own copy of the
 * chatter list and can adopt `isStatusChatter` without a behaviour change.
 *
 * Messages that are idle ("Ready"), chatter (state echoes such as "Rendered from
 * the current source") or still busy (they end with an ellipsis and stay until
 * their operation reports back) are never toasts; the status bar shows those.
 */
import { STATUS_READY, statusIsSticky } from './status-line.svelte';

export type StatusTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastInfo {
  tone: StatusTone;
  text: string;
}

/** State echoes rather than news: they never earn a snackbar or a toast. */
export const STATUS_CHATTER = /^(Ready|Editing Markdown…|Rendered from the current source|Visual editing enabled|Reading view restored|Selected the block in the Markdown source editor|Selected containing Markdown block)$/;

const ERROR = /\b(could not|couldn[’']t|can[’']?t|cannot|unable|failed|failure|error|unavailable|no longer|not found|rejected|denied|invalid|missing|moved or deleted)\b/i;
const WARNING = /\b(unsaved|changed on disk|stale|protected|paused|wait|finish|refresh|cancelled|not supported|skipped|truncated|too large|unsafe)\b/i;
const SUCCESS = /^(saved|inserted|applied|copied|opened|restored|created|exported|installed|cleared|removed|moved|deleted|updated|reloaded|replaced|unlinked|kept|image saved|asset revealed|workspace index ready|rich clipboard|html imported)\b/i;

export function isStatusChatter(message: string): boolean {
  return STATUS_CHATTER.test(message.trim());
}

export function statusTone(message: string): StatusTone {
  if (ERROR.test(message)) return 'error';
  if (WARNING.test(message)) return 'warning';
  if (SUCCESS.test(message)) return 'success';
  return 'info';
}

/** The toast for a status message, or null when it belongs to the status bar only. */
export function toastFor(message: string): ToastInfo | null {
  const text = message.trim();
  if (!text || text === STATUS_READY || isStatusChatter(text) || statusIsSticky(text)) return null;
  return { tone: statusTone(text), text };
}
