/**
 * Saves documents on their own: shortly after typing stops, and at the latest
 * a few seconds into continuous typing. What a save does (conflict checks,
 * atomic write) stays with the caller; this only decides when.
 */
export interface AutosaveHost {
  /** The document has changes and a place on disk, and nothing is waiting for the user's decision. */
  ready(id: string): boolean;
  /** Resolves true when the text reached the disk. */
  save(id: string): Promise<boolean>;
}

export const AUTOSAVE_PAUSE_MS = 1500;
export const AUTOSAVE_LONGEST_MS = 12_000;

export class Autosave {
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #since = new Map<string, number>();
  #held = new Set<string>();
  #host: AutosaveHost;

  constructor(host: AutosaveHost) { this.#host = host; }

  /** The document changed. */
  schedule(id: string): void {
    const now = Date.now();
    const since = this.#since.get(id) ?? now;
    this.#since.set(id, since);
    clearTimeout(this.#timers.get(id));
    const wait = Math.max(0, Math.min(AUTOSAVE_PAUSE_MS, since + AUTOSAVE_LONGEST_MS - now));
    this.#timers.set(id, setTimeout(() => void this.flush(id), wait));
  }

  /** Save now if there is something to save. */
  async flush(id: string): Promise<void> {
    this.forget(id);
    if (this.#held.has(id) || !this.#host.ready(id)) return;
    // A failed save is not repeated every few seconds: the user has been told, and saving
    // by hand (or a later successful save) starts it again.
    if (!await this.#host.save(id)) this.#held.add(id);
    else if (this.#host.ready(id)) this.schedule(id);
  }

  async flushAll(ids: readonly string[]): Promise<void> {
    await Promise.all(ids.map((id) => this.flush(id)));
  }

  isHeld(id: string): boolean { return this.#held.has(id); }
  resume(id: string): void { this.#held.delete(id); }

  /** Drop what is planned, not what was held. */
  forget(id: string): void {
    clearTimeout(this.#timers.get(id));
    this.#timers.delete(id);
    this.#since.delete(id);
  }

  dispose(): void {
    for (const id of [...this.#timers.keys()]) this.forget(id);
  }
}
