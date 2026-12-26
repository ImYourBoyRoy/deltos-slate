import { tick } from 'svelte';
import {
  openingDocumentLoading,
  renderingDocumentLoading,
  type DocumentLoadingState,
} from './document-loading';

export const RENDERED_MOUNT_WAIT_TIMEOUT_MS = 30_000;

/**
 * Wait for two animation frames so a freshly shown loading surface is actually
 * composited before a large WebView commit occupies the main thread.
 */
export function nextPaint(): Promise<void> {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return Promise.resolve();
  // requestAnimationFrame callbacks run before the frame is painted. Wait for
  // the following callback so the loading surface has had one compositor frame.
  return new Promise((resolve) => window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => resolve());
  }));
}

export interface LoadingHost {
  /** The rendered pane will mount, so the card must wait for its map. */
  renderedViewVisible(): boolean;
  activeDocumentId(): string | undefined;
}

interface MountWaiter {
  generation: number;
  documentId: string;
  resolve: () => void;
  timeoutId: number;
}

/**
 * Owns the document loading card and its phases:
 * opening (native read) -> rendering (commit) -> first mounted preview frame.
 */
export class DocumentLoadingController {
  state = $state.raw<DocumentLoadingState | null>(null);
  #sequence = 0;
  #waiter: MountWaiter | undefined;
  /** The document whose rendered page last reported ready. */
  #mountedId: string | undefined;
  /** The document already on screen when this load began: opening it again mounts nothing. */
  #shownId: string | undefined;
  readonly #host: LoadingHost;

  constructor(host: LoadingHost) {
    this.#host = host;
  }

  begin(title: string): number {
    this.#resolveWaiter();
    const generation = ++this.#sequence;
    const activeId = this.#host.activeDocumentId();
    this.#shownId = activeId === this.#mountedId ? activeId : undefined;
    this.state = openingDocumentLoading(generation, title);
    return generation;
  }

  finish(generation: number): void {
    if (this.state?.generation !== generation) return;
    this.#resolveWaiter(generation);
    this.state = null;
  }

  isCurrent(generation: number): boolean {
    return this.state?.generation === generation;
  }

  /**
   * Give the opening surface one compositor turn before committing a large
   * HTML/source-map tree. Without this yield the native result can arrive but
   * the first expensive WebView DOM mount paints as a frozen old document.
   */
  async prepareCommit(
    generation: number,
    document: { id: string; title: string; meta: { bytes: number } },
  ): Promise<boolean> {
    if (this.state?.generation !== generation) return false;
    this.state = renderingDocumentLoading(generation, document.id, document.title, document.meta.bytes);
    await tick();
    await nextPaint();
    return this.state?.generation === generation;
  }

  /** Keep the phase card visible through the first mounted preview frame. */
  async finishCommit(generation: number): Promise<void> {
    if (this.state?.generation !== generation) return;
    const documentId = this.state.documentId;
    const renderedReady = documentId && documentId !== this.#shownId && this.#host.renderedViewVisible()
      ? this.#waitForMount(generation, documentId)
      : Promise.resolve();
    await tick();
    await nextPaint();
    await renderedReady;
    if (this.state?.generation !== generation) return;
    // The map-ready callback runs before paint. Give the replacement one
    // compositor turn after that callback so the loading surface never
    // disappears over a still-mounting document.
    await tick();
    await nextPaint();
    this.finish(generation);
  }

  /**
   * The rendered pane showed its first screenful while the rest of the document
   * is still mounting: dismiss the loading card so the reader can start reading
   * and scrolling. Mapped interactions follow once the map is ready.
   */
  renderedFirstReveal(): void {
    this.renderedMapReady();
  }

  /** The rendered pane reported its source map ready. */
  renderedMapReady(): void {
    this.#mountedId = this.#host.activeDocumentId();
    const waiter = this.#waiter;
    if (waiter
      && this.state?.generation === waiter.generation
      && this.#host.activeDocumentId() === waiter.documentId) {
      this.#resolveWaiter(waiter.generation);
    }
  }

  dispose(): void {
    this.#resolveWaiter();
  }

  #resolveWaiter(generation?: number): void {
    const waiter = this.#waiter;
    if (!waiter || (generation !== undefined && waiter.generation !== generation)) return;
    this.#waiter = undefined;
    window.clearTimeout(waiter.timeoutId);
    waiter.resolve();
  }

  #waitForMount(generation: number, documentId: string): Promise<void> {
    this.#resolveWaiter();
    return new Promise((resolve) => {
      const timeoutId = window.setTimeout(() => {
        this.#resolveWaiter(generation);
      }, RENDERED_MOUNT_WAIT_TIMEOUT_MS);
      this.#waiter = { generation, documentId, resolve, timeoutId };
    });
  }
}
