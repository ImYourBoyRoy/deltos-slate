export const STATUS_READY = 'Ready';
export const STATUS_RESET_MS = 6500;

/** Busy messages end with an ellipsis and stay until their operation reports back. */
export function statusIsSticky(message: string): boolean {
  return message === STATUS_READY || message.endsWith('…');
}

/** Long messages stay longer than `baseMs`, at a comfortable reading speed. */
export function messageDuration(message: string, baseMs: number): number {
  return Math.max(baseMs, message.length * 80);
}

/**
 * Status-bar message with automatic fall-back to "Ready". Assigning a message
 * starts its own timer, so no component effect is needed to settle feedback.
 */
export class StatusLine {
  #message = $state(STATUS_READY);
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #resetMs: number;

  constructor(resetMs: number = STATUS_RESET_MS) {
    this.#resetMs = resetMs;
  }

  get message(): string {
    return this.#message;
  }

  set message(next: string) {
    this.#message = next;
    this.#clear();
    if (statusIsSticky(next)) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#message === next) this.#message = STATUS_READY;
    }, messageDuration(next, this.#resetMs));
  }

  get ready(): boolean {
    return this.#message === STATUS_READY;
  }

  dispose(): void {
    this.#clear();
  }

  #clear(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
