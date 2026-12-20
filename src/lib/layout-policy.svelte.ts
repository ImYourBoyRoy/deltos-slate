import {
  layoutKindFor,
  sidebarsAreDrawersFor,
  splitAllowedFor,
  type LayoutKind,
} from './layout-policy';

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
    };
    refresh();
    target.addEventListener('resize', refresh);
    target.addEventListener('orientationchange', refresh);
    pointer?.addEventListener?.('change', refresh);
    this.#stop = () => {
      target.removeEventListener('resize', refresh);
      target.removeEventListener('orientationchange', refresh);
      pointer?.removeEventListener?.('change', refresh);
      this.#stop = undefined;
    };
    return this.#stop;
  }
}

export const layout = new LayoutState();
