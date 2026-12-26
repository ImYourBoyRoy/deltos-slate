import {
  keyboardInsetFor,
  layoutKindFor,
  sidebarsAreDrawersFor,
  splitAllowedFor,
  type LayoutKind,
} from './layout-policy';
import { revealCaret } from './caret-reveal';
import { watchStatusMessages } from './layout-policy-status';

/**
 * Reactive layout kind. `start()` publishes it as `<html data-layout>` before
 * the app mounts, so the first paint already uses the right shell and the CSS
 * (src/styles/mobile*.css) can key off the attribute. Viewport, orientation
 * and pointer changes re-evaluate it; nothing else owns this decision.
 */
export class LayoutState {
  kind = $state<LayoutKind>('regular');
  width = $state(0);
  height = $state(0);
  /** Soft-keyboard height in CSS px on phone layouts (0 when hidden); see keyboardInsetFor. */
  keyboardInset = $state(0);

  readonly compact = $derived(this.kind === 'compact');
  readonly splitAllowed = $derived(splitAllowedFor(this.kind));
  readonly sidebarsAreDrawers = $derived(sidebarsAreDrawersFor(this.kind));

  #stop: (() => void) | undefined;

  /** Idempotent. Returns a disposer (used by tests). */
  start(target: Window = window): () => void {
    this.#stop?.();
    const pointer = target.matchMedia?.('(pointer: coarse)');
    const refresh = () => {
      // On a mobile viewport the desktop `min-width: 860px` floor on html/body
      // inflates innerWidth to 860, which would keep a phone in `regular` and
      // so keep that floor forever. clientWidth is the real viewport width.
      const root = target.document.documentElement;
      this.width = Math.min(target.innerWidth, root.clientWidth || target.innerWidth);
      this.height = target.innerHeight;
      this.kind = layoutKindFor({
        width: this.width,
        height: this.height,
        coarsePointer: pointer?.matches === true,
      });
      target.document.documentElement.dataset.layout = this.kind;
      refreshKeyboard();
    };
    const visual = target.visualViewport;
    // Phones only: on desktop the visual viewport changes with pinch zoom, never with a keyboard.
    const refreshKeyboard = () => {
      const root = target.document.documentElement;
      const inset = this.kind !== 'regular' && visual
        ? keyboardInsetFor({ layoutHeight: target.innerHeight, visualHeight: visual.height, scale: visual.scale })
        : 0;
      const changed = inset !== this.keyboardInset;
      this.keyboardInset = inset;
      if (inset > 0) {
        root.style.setProperty('--keyboard-inset', `${inset}px`);
        root.dataset.keyboard = 'open';
        // The browser may have panned the whole app up to show the caret before the
        // shell got shorter, which hides the app bar. scrollIntoView is what moves
        // the visual viewport back; window.scrollTo does not.
        if (visual && visual.offsetTop > 0) target.document.querySelector('.app-shell')?.scrollIntoView({ block: 'start', behavior: 'instant' });
        if (changed) target.requestAnimationFrame(() => revealCaret(target.document));
      } else {
        root.style.removeProperty('--keyboard-inset');
        delete root.dataset.keyboard;
      }
    };
    refresh();
    target.addEventListener('resize', refresh);
    target.addEventListener('orientationchange', refresh);
    pointer?.addEventListener?.('change', refresh);
    const stopStatus = watchStatusMessages(target.document);
    visual?.addEventListener('resize', refreshKeyboard);
    visual?.addEventListener('scroll', refreshKeyboard);
    this.#stop = () => {
      target.removeEventListener('resize', refresh);
      target.removeEventListener('orientationchange', refresh);
      pointer?.removeEventListener?.('change', refresh);
      visual?.removeEventListener('resize', refreshKeyboard);
      visual?.removeEventListener('scroll', refreshKeyboard);
      stopStatus();
      this.#stop = undefined;
    };
    return this.#stop;
  }
}

export const layout = new LayoutState();
