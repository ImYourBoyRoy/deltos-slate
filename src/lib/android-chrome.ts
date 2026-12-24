/**
 * Keeps the Android system chrome in step with the active theme.
 *
 * The page draws behind the status and navigation bars (edge-to-edge), so the
 * colour that matters is whatever the shell paints there. This module samples
 * that computed colour, normalises it to `#RRGGBB` and tells Rust
 * (`set_system_chrome`), which sets the window/webview background and the
 * icon contrast, persists it for the next cold start and releases the native
 * splash. It follows any theme mechanism (a `data-theme` attribute, classes,
 * `prefers-color-scheme`, `<meta name="theme-color">`) because it watches the
 * result, not the cause. Other platforms never start it.
 */
import { invoke } from '@tauri-apps/api/core';

/** Normalise a computed CSS colour (`rgb()`, `rgba()`, `color(srgb …)`) to `#RRGGBB`, flattening alpha over `over`. */
export function cssColorToHex(value: string, over: readonly [number, number, number] = [255, 255, 255]): string | undefined {
  const text = value.trim().toLowerCase();
  let channels: number[] | undefined;
  let alpha = 1;
  const legacy = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(text);
  if (legacy) {
    channels = [Number(legacy[1]), Number(legacy[2]), Number(legacy[3])];
    if (legacy[4] !== undefined) alpha = legacy[4].endsWith('%') ? Number.parseFloat(legacy[4]) / 100 : Number(legacy[4]);
  } else {
    const modern = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/.exec(text);
    if (modern) {
      channels = [Number(modern[1]) * 255, Number(modern[2]) * 255, Number(modern[3]) * 255];
      if (modern[4] !== undefined) alpha = modern[4].endsWith('%') ? Number.parseFloat(modern[4]) / 100 : Number(modern[4]);
    }
  }
  if (!channels || channels.some((channel) => !Number.isFinite(channel)) || !Number.isFinite(alpha)) return undefined;
  const clamp = (channel: number) => Math.min(255, Math.max(0, channel));
  const a = Math.min(1, Math.max(0, alpha));
  const hex = channels
    .map((channel, index) => Math.round(clamp(channel) * a + (over[index] ?? 255) * (1 - a)))
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('');
  return `#${hex}`;
}

/** The colour the shell paints under the system bars: the shell, else the body, else the root element. */
export function shellBackground(doc: Document, view: Pick<Window, 'getComputedStyle'>): string | undefined {
  const candidates = [doc.querySelector('.app-shell'), doc.body, doc.documentElement];
  for (const element of candidates) {
    if (!element) continue;
    const background = view.getComputedStyle(element).backgroundColor;
    const hex = cssColorToHex(background);
    // Fully transparent means "look at what is behind": keep climbing.
    if (hex && !/^rgba\([^)]*,\s*0\)$/.test(background.replace(/\s+/g, ' ').trim())) return hex;
  }
  return undefined;
}

export interface ChromeSyncHost {
  window: Window & typeof globalThis;
  report: (background: string) => Promise<unknown>;
}

/** Start following the theme. Returns a disposer. Reports only when the colour changes. */
export function startSystemChromeSync(host: ChromeSyncHost = { window, report: reportSystemChrome }): () => void {
  const { window: view } = host;
  const doc = view.document;
  let last: string | undefined;
  let frame = 0;
  const run = () => {
    frame = 0;
    const next = shellBackground(doc, view);
    if (!next || next === last) return;
    last = next;
    host.report(next).catch(() => {
      // Retry on the next change; a failed bar update must never surface in the UI.
      last = undefined;
    });
  };
  const schedule = () => {
    if (frame === 0) frame = view.requestAnimationFrame(run);
  };
  const observer = new view.MutationObserver(schedule);
  observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style', 'data-contrast', 'data-layout'] });
  observer.observe(doc.head, { attributes: true, childList: true, subtree: true, attributeFilter: ['content', 'media'] });
  const scheme = view.matchMedia?.('(prefers-color-scheme: dark)');
  scheme?.addEventListener?.('change', schedule);
  // The first report waits for a painted frame, so it also means "the UI is up" to the splash.
  view.requestAnimationFrame(() => view.requestAnimationFrame(run));
  return () => {
    observer.disconnect();
    scheme?.removeEventListener?.('change', schedule);
    if (frame !== 0) view.cancelAnimationFrame(frame);
  };
}

export function reportSystemChrome(background: string): Promise<void> {
  return invoke<void>('set_system_chrome', { background });
}

/** True inside the Android webview (the only platform with system bars to theme). */
export function isAndroidWebview(nav: Pick<Navigator, 'userAgent'> = navigator): boolean {
  return /Android/i.test(nav.userAgent);
}

/**
 * Hide (true) or show (false) the system status and navigation bars. Used only by the phone
 * full-screen reader: bars hidden, a swipe from the edge shows them transiently. Rust accepts
 * and ignores the call off Android, so callers only need the `isAndroidWebview()` guard.
 */
export function setImmersive(enabled: boolean): Promise<void> {
  return invoke<void>('set_immersive', { enabled });
}
