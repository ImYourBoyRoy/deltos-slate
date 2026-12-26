/**
 * Makes the system Back gesture/button close the topmost overlay (sheet,
 * dialog, drawer) before it navigates anywhere else. While an overlay is open
 * one throw-away history entry sits on top of the stack; Back pops it, which is
 * reported as `popstate` and closes the overlay. When the overlay is closed by
 * other means (scrim, close button) the unused entry is popped again.
 *
 * `sync(open)` is cheap and idempotent: call it whenever "is any overlay open"
 * may have changed.
 */
export interface BackGuardHost {
  history: Pick<History, 'pushState' | 'back'>;
  addEventListener(type: 'popstate', listener: () => void): void;
  removeEventListener(type: 'popstate', listener: () => void): void;
  setTimeout(handler: () => void, timeout: number): number;
  clearTimeout(handle: number): void;
}

export const BACK_GUARD_STATE = { markdownDesktopOverlay: true } as const;

export class BackGuard {
  #host: BackGuardHost;
  #closeTop: () => void;
  #isOpen: () => boolean;
  #open = false;
  #pushed = false;
  #ignorePop = false;
  #timer: number | undefined;
  #listening = false;

  constructor(host: BackGuardHost, closeTop: () => void, isOpen: () => boolean) {
    this.#host = host;
    this.#closeTop = closeTop;
    this.#isOpen = isOpen;
  }

  get entryPushed(): boolean {
    return this.#pushed;
  }

  sync(open: boolean): void {
    this.#open = open;
    this.#listen();
    if (open) {
      if (this.#timer !== undefined) {
        this.#host.clearTimeout(this.#timer);
        this.#timer = undefined;
      }
      // history.back() is asynchronous. An entry pushed while one is on its way
      // would be the one it removes, and the next close would leave the page:
      // wait for it to arrive (#onPop pushes then).
      if (!this.#pushed && !this.#ignorePop) {
        this.#host.history.pushState(BACK_GUARD_STATE, '');
        this.#pushed = true;
      }
      return;
    }
    if (!this.#pushed || this.#timer !== undefined) return;
    // Wait a turn: closing one overlay to open the next (menu row -> drawer)
    // must keep the same history entry instead of racing history.back().
    this.#timer = this.#host.setTimeout(() => {
      this.#timer = undefined;
      if (this.#open || !this.#pushed) return;
      this.#pushed = false;
      this.#ignorePop = true;
      this.#host.history.back();
    }, 0);
  }

  /** Back as Android reports it to a listener, without a trip through the history. */
  press(): void {
    if (this.#isOpen()) this.#closeTop();
  }

  dispose(): void {
    if (this.#timer !== undefined) this.#host.clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#listening) this.#host.removeEventListener('popstate', this.#onPop);
    this.#listening = false;
  }

  #listen(): void {
    if (this.#listening) return;
    this.#listening = true;
    this.#host.addEventListener('popstate', this.#onPop);
  }

  #onPop = (): void => {
    if (this.#ignorePop) {
      this.#ignorePop = false;
      if (this.#open) this.sync(true);
      return;
    }
    if (!this.#pushed) return;
    // The entry is gone: whatever is still open needs a new one.
    this.#pushed = false;
    this.#closeTop();
    // Layers that remain open (a sheet over a drawer) need a fresh entry for the next Back.
    this.#host.setTimeout(() => this.sync(this.#isOpen()), 0);
  };
}

export function windowBackGuardHost(target: Window = window): BackGuardHost {
  return {
    history: target.history,
    addEventListener: (type, listener) => target.addEventListener(type, listener),
    removeEventListener: (type, listener) => target.removeEventListener(type, listener),
    setTimeout: (handler, timeout) => target.setTimeout(handler, timeout),
    clearTimeout: (handle) => target.clearTimeout(handle),
  };
}
