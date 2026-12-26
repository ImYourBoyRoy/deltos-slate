// ./src/lib/acceptance-runner.ts
/**
 * Binds application shell state to the packaged acceptance probe suite.
 */
import {
  runAcceptanceSuite,
  type AcceptanceReport,
  type AcceptanceRunnerContext,
  type AcceptanceTabSnapshot,
} from './acceptance-bridge';
import type { Tab } from './acceptance-runner-types';

export type { Tab };

export interface AcceptanceRunnerDeps {
  getActiveTab(): Tab | undefined;
  waitForActiveTab(timeoutMs?: number): Promise<Tab>;
  enableEditing(): Promise<void>;
  setViewMode(mode: 'rendered' | 'source' | 'split'): Promise<void>;
  getStatusMessage(): string;
  undoSourceChange(): void;
  redoSourceChange(): void;
  saveActive(): Promise<void>;
  reloadTab(tabId: string): Promise<void>;
  readDiskSource(documentId: string): Promise<string>;
  openFind(query: string): Promise<void>;
  getFindSummary(): string | undefined;
  closeFind?: (() => Promise<void>) | undefined;
  typeOnPage(probe: string, text: string): Promise<void>;
  continueAfterEnter(probe: string, text: string): Promise<void>;
  simulateImeEdit(probe: string, composedText: string): Promise<boolean>;
  measureSplitTypingLatency(characters: number): Promise<number>;
  waitForRenderedDiagram?: ((language: 'mermaid' | 'graphviz', timeoutMs?: number) => Promise<boolean>) | undefined;
  selectRenderedHtmlBadge?: (() => Promise<boolean>) | undefined;
  selectSourceHtmlBadge?: (() => Promise<boolean>) | undefined;
  selectRenderedTextProbe?: (() => Promise<boolean>) | undefined;
  selectSourceTextProbe?: (() => Promise<boolean>) | undefined;
  selectRenderedCrossBlockTextProbe?: (() => Promise<boolean>) | undefined;
  getEditorSelection?: (() => { from: number; to: number }) | undefined;
  readSplitPaneScroll?: (() => { source: number; rendered: number }) | undefined;
  isRenderedBadgeHighlighted?: (() => boolean) | undefined;
  splitTypingLatencyBudgetMs?: number | undefined;
}

function snapshot(tab: Tab): AcceptanceTabSnapshot {
  return {
    id: tab.id,
    title: tab.title,
    source: tab.source,
    savedSource: tab.savedSource,
    dirty: tab.dirty,
    path: tab.meta.path,
  };
}

export async function runPackagedAcceptance(deps: AcceptanceRunnerDeps): Promise<AcceptanceReport> {
  const ctx: AcceptanceRunnerContext = {
    waitForActiveTab: async (timeoutMs = 30_000) => snapshot(await deps.waitForActiveTab(timeoutMs)),
    enableEditing: () => deps.enableEditing(),
    setViewMode: (mode) => deps.setViewMode(mode),
    getStatusMessage: () => deps.getStatusMessage(),
    getActiveTab: () => {
      const tab = deps.getActiveTab();
      return tab ? snapshot(tab) : undefined;
    },
    typeOnPage: (probe, text) => deps.typeOnPage(probe, text),
    continueAfterEnter: (probe, text) => deps.continueAfterEnter(probe, text),
    undo: async () => deps.undoSourceChange(),
    redo: async () => deps.redoSourceChange(),
    saveActive: () => deps.saveActive(),
    reloadActive: async () => {
      const tab = deps.getActiveTab();
      if (!tab) throw new Error('No active tab to reload');
      await deps.reloadTab(tab.id);
      await new Promise((resolve) => window.setTimeout(resolve, 400));
    },
    readDiskSource: async () => {
      const tab = deps.getActiveTab();
      if (!tab) throw new Error('No active tab for disk read');
      return deps.readDiskSource(tab.id);
    },
    openFind: (query) => deps.openFind(query),
    getFindSummary: () => deps.getFindSummary(),
    closeFind: deps.closeFind ? () => deps.closeFind!() : undefined,
    simulateIme: (probe, composedText) => deps.simulateImeEdit(probe, composedText),
    measureSplitTypingLatency: (characters = 12) => deps.measureSplitTypingLatency(characters),
    waitForRenderedDiagram: deps.waitForRenderedDiagram
      ? (language, timeoutMs = 30_000) => deps.waitForRenderedDiagram!(language, timeoutMs)
      : undefined,
    selectRenderedHtmlBadge: deps.selectRenderedHtmlBadge
      ? () => deps.selectRenderedHtmlBadge!()
      : undefined,
    selectSourceHtmlBadge: deps.selectSourceHtmlBadge
      ? () => deps.selectSourceHtmlBadge!()
      : undefined,
    selectRenderedTextProbe: deps.selectRenderedTextProbe
      ? () => deps.selectRenderedTextProbe!()
      : undefined,
    selectSourceTextProbe: deps.selectSourceTextProbe,
    selectRenderedCrossBlockTextProbe: deps.selectRenderedCrossBlockTextProbe
      ? () => deps.selectRenderedCrossBlockTextProbe!()
      : undefined,
    getEditorSelection: deps.getEditorSelection,
    readSplitPaneScroll: deps.readSplitPaneScroll,
    isRenderedBadgeHighlighted: deps.isRenderedBadgeHighlighted,
    splitTypingLatencyBudgetMs: deps.splitTypingLatencyBudgetMs,
  };

  return runAcceptanceSuite(ctx);
}
