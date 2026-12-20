/**
 * Small platform helpers shared by the shell: external URLs, the clipboard and
 * motion preferences. Each returns an outcome instead of throwing so callers
 * can report one consistent status message.
 */
import { openUrl } from '@tauri-apps/plugin-opener';
import { isTauri } from './ipc';

/** Open a URL in the default browser (desktop) or a new tab (browser preview). */
export async function openExternalUrl(url: string): Promise<boolean> {
  try {
    if (isTauri) await openUrl(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  } catch {
    return false;
  }
}

export async function writeClipboardText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/** Smooth scrolling unless the user asked the OS for reduced motion. */
export function scrollIntoViewRespectingMotion(element: Element, block: ScrollLogicalPosition): void {
  element.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block });
}
