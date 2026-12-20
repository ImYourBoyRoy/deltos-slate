import { getContext, setContext } from 'svelte';
import type { Tab } from './app-shell';
import {
  EMPTY_TAB_HISTORY,
  navigateHistory,
  removeTabFromHistory,
  replaceTabInHistory,
  stepBack,
  stepForward,
  type TabHistory,
} from './tab-history';

/**
 * Open-tab collection, the active tab and navigation history.
 *
 * Tabs are replaced immutably (`replace`, `update`, `append`, `remove` always
 * create a new array and new tab objects), so the collection is `$state.raw`:
 * the large per-tab payload (source, html, sourceMap, blocks) is never wrapped
 * in a deep reactive proxy. Never mutate a Tab in place.
 */
export class DocumentStore {
  tabs = $state.raw<Tab[]>([]);
  activeId = $state<string | undefined>();
  history = $state.raw<TabHistory>(EMPTY_TAB_HISTORY);

  active: Tab | undefined = $derived(this.tabs.find((tab) => tab.id === this.activeId));
  dirtyTabs: Tab[] = $derived(this.tabs.filter((tab) => tab.dirty));

  get canGoBack(): boolean {
    return this.history.back.length > 0;
  }

  get canGoForward(): boolean {
    return this.history.forward.length > 0;
  }

  get(id: string | undefined): Tab | undefined {
    return id === undefined ? undefined : this.tabs.find((tab) => tab.id === id);
  }

  has(id: string): boolean {
    return this.tabs.some((tab) => tab.id === id);
  }

  /** Replace the whole collection (render pipeline and snapshot restore use this). */
  setAll(next: Tab[]): void {
    this.tabs = next;
  }

  append(tab: Tab): void {
    this.tabs = [...this.tabs, tab];
  }

  /** Apply `change` to one tab, producing a new array and a new tab object. */
  update(id: string, change: (tab: Tab) => Tab): void {
    this.tabs = this.tabs.map((tab) => tab.id === id ? change(tab) : tab);
  }

  /** Replace one tab with another (Save As may change the native document id). */
  replace(id: string, next: Tab): void {
    this.tabs = this.tabs.map((tab) => tab.id === id ? next : tab);
  }

  /**
   * Remove a tab and pick the neighbour to its left as the next active tab
   * when the closed tab was active. Returns the new active id.
   */
  remove(id: string): string | undefined {
    const index = this.tabs.findIndex((tab) => tab.id === id);
    this.tabs = this.tabs.filter((tab) => tab.id !== id);
    this.history = {
      back: removeTabFromHistory(this.history.back, id),
      forward: removeTabFromHistory(this.history.forward, id),
    };
    if (this.activeId === id) this.activeId = this.tabs[Math.max(0, index - 1)]?.id;
    return this.activeId;
  }

  /** Make `id` the visible tab and record the navigation (one policy for every flow). */
  activate(id: string): void {
    this.history = navigateHistory(this.history, this.activeId, id);
    this.activeId = id;
  }

  goBack(): string | undefined {
    const step = stepBack(this.history, this.activeId);
    if (!step) return undefined;
    this.history = step.history;
    this.activeId = step.target;
    return step.target;
  }

  goForward(): string | undefined {
    const step = stepForward(this.history, this.activeId);
    if (!step) return undefined;
    this.history = step.history;
    this.activeId = step.target;
    return step.target;
  }

  /** Keep history pointing at a tab whose native id changed. */
  renameInHistory(previousId: string, nextId: string): void {
    this.history = {
      back: replaceTabInHistory(this.history.back, previousId, nextId),
      forward: replaceTabInHistory(this.history.forward, previousId, nextId),
    };
  }
}

const DOCUMENT_STORE = Symbol('markdown-desktop.document-store');

export function provideDocumentStore(store: DocumentStore = new DocumentStore()): DocumentStore {
  setContext(DOCUMENT_STORE, store);
  return store;
}

export function useDocumentStore(): DocumentStore {
  const store = getContext<DocumentStore | undefined>(DOCUMENT_STORE);
  if (!store) throw new Error('DocumentStore context is not provided');
  return store;
}
