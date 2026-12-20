import { asOpenTab, type Tab } from './app-shell';
import { invokeErrorMessage } from './invoke-error';
import { performanceCount, performanceSpan } from './performance';
import type { OpenedDocument } from './types';

export interface OpenerTabs {
  readonly activeId: string | undefined;
  get(id: string | undefined): Tab | undefined;
  append(tab: Tab): void;
  /** Make the tab visible and record exactly one history entry. */
  activate(id: string): void;
}

export interface OpenerLoading {
  begin(title: string): number;
  finish(generation: number): void;
  prepareCommit(generation: number, document: OpenedDocument): Promise<boolean>;
  finishCommit(generation: number): Promise<void>;
}

export interface OpenerHost {
  tabs: OpenerTabs;
  loading: OpenerLoading;
  /** Commit a focused visual block; false when an IME composition blocks it. */
  flushPendingVisualEdit(): boolean;
  setStatus(message: string): void;
  clearPaneSelection(): void;
  cacheSnapshot(tabId: string, source: string, rendered: OpenedDocument): void;
  /** Runs just before the tab is shown (first-document welcome/sidebar handling). */
  beforeCommit(document: OpenedDocument, info: { enterEditing: boolean }): void;
  /** Runs once the tab is active. `created` is false when an open tab was re-activated. */
  afterCommit(document: OpenedDocument, info: { created: boolean; enterEditing: boolean; track: boolean }): void;
}

export interface OpenRequest {
  /** Card title while the native side reads the document. */
  loadingTitle: string;
  /** Reuse a loading card the caller already started (Open Recent). */
  loadingGeneration?: number | undefined;
  load(): Promise<OpenedDocument>;
  /** `${errorPrefix}: ${reason}` is shown when the load fails. */
  errorPrefix: string;
  status?: { during?: string; after?: string };
  /** Return true when the result no longer applies (the workspace changed). */
  isStale?: () => boolean;
  /** Picker, startup and Open Recent turn editing on; tree, search and links keep it. */
  enterEditing?: boolean;
  /** Remember in Recent and refresh filesystem diagnostics (not for Untitled). */
  track?: boolean;
  /** Runs after the preview is mounted and the loading card is dismissed. */
  afterMounted?: (document: OpenedDocument) => void | Promise<void>;
}

export type OpenOutcome = 'opened' | 'superseded' | 'failed' | 'blocked';

/**
 * The one "open a document" pipeline. Picker, startup, Open Recent, workspace
 * tree, search hits, link navigation and New Document all go through it, so
 * they share the same loading card, stale-result guard, tab reuse and history
 * policy. The latest request wins: a newer open supersedes an older one even
 * while its native read is in flight.
 */
export class DocumentOpener {
  #generation = 0;
  readonly #host: OpenerHost;

  constructor(host: OpenerHost) {
    this.#host = host;
  }

  /** Invalidate any in-flight open (used when the shell is torn down). */
  cancelPending(): void {
    this.#generation += 1;
  }

  async open(request: OpenRequest): Promise<OpenOutcome> {
    const host = this.#host;
    if (!host.flushPendingVisualEdit()) return 'blocked';
    performanceCount('document-open.requested');
    const finishMeasure = performanceSpan('document-open.total');
    const operation = ++this.#generation;
    const loadingGeneration = request.loadingGeneration ?? host.loading.begin(request.loadingTitle);
    if (request.status?.during) host.setStatus(request.status.during);
    try {
      const document = await request.load();
      if (operation !== this.#generation || request.isStale?.()) return 'superseded';
      if (!await host.loading.prepareCommit(loadingGeneration, document)) return 'superseded';
      host.beforeCommit(document, { enterEditing: request.enterEditing === true });
      const existing = host.tabs.get(document.id);
      const visibleId = host.tabs.activeId;
      if (visibleId && visibleId !== document.id) host.clearPaneSelection();
      if (!existing) {
        host.cacheSnapshot(document.id, document.source, document);
        host.tabs.append(asOpenTab(document));
      }
      host.tabs.activate(document.id);
      host.afterCommit(document, {
        created: !existing,
        enterEditing: request.enterEditing === true,
        track: request.track !== false,
      });
      if (request.status?.after) host.setStatus(request.status.after);
      await host.loading.finishCommit(loadingGeneration);
      await request.afterMounted?.(document);
      return 'opened';
    } catch (error) {
      if (operation !== this.#generation) return 'superseded';
      host.setStatus(`${request.errorPrefix}: ${invokeErrorMessage(error)}`);
      return 'failed';
    } finally {
      host.loading.finish(loadingGeneration);
      finishMeasure();
    }
  }
}
