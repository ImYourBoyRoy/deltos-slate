import { documentBacklinks } from './ipc';
import { invokeErrorMessage } from './invoke-error';
import type { SearchResult } from './types';

export const BACKLINKS_IDLE_STATUS = 'Open a workspace to find inbound Markdown links.';

export interface BacklinksRequest {
  workspaceId: string | undefined;
  documentId: string | undefined;
  /** The Backlinks inspector panel is the only consumer; skip work otherwise. */
  panelVisible: boolean;
  indexing: boolean;
  /** Bumped whenever the native index reports a change. */
  indexVersion: number;
  available: boolean;
}

export function backlinksSummary(count: number, indexing: boolean): string {
  if (indexing) return 'Showing the previous index while it refreshes.';
  if (count === 0) return 'No inbound Markdown links in this workspace.';
  return `${count} inbound link${count === 1 ? '' : 's'} in saved Markdown files.`;
}

/**
 * Inbound-link results for the active document. `load` is idempotent for an
 * unchanged document identity and discards results of superseded requests, so
 * the caller can invoke it freely from a reactive key without owning any
 * result state or generation counter.
 */
export class BacklinksController {
  items = $state.raw<SearchResult[]>([]);
  status = $state(BACKLINKS_IDLE_STATUS);
  #generation = 0;
  #key = '';
  readonly #fetch: (workspaceId: string, documentId: string) => Promise<SearchResult[]>;

  constructor(fetch: (workspaceId: string, documentId: string) => Promise<SearchResult[]> = documentBacklinks) {
    this.#fetch = fetch;
  }

  load(request: BacklinksRequest): void {
    const { workspaceId, documentId } = request;
    if (!documentId || !workspaceId || !request.panelVisible || !request.available) {
      this.#generation += 1;
      this.#key = '';
      this.items = [];
      this.status = BACKLINKS_IDLE_STATUS;
      return;
    }
    const key = `${workspaceId}\u0000${documentId}\u0000${request.indexVersion}\u0000${request.indexing}`;
    if (key === this.#key) return;
    this.#key = key;
    const generation = ++this.#generation;
    this.items = [];
    this.status = request.indexing ? 'Refreshing the workspace index…' : 'Finding inbound links…';
    this.#fetch(workspaceId, documentId).then((results) => {
      if (generation !== this.#generation) return;
      this.items = results;
      this.status = backlinksSummary(results.length, request.indexing);
    }).catch((error: unknown) => {
      if (generation !== this.#generation) return;
      this.status = `Could not read backlinks: ${invokeErrorMessage(error)}. Rescan the workspace to retry.`;
    });
  }

  /** Forget the last request so the next `load` re-queries (Rescan). */
  invalidate(): void {
    this.#key = '';
  }
}
