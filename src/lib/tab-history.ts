/** Remove a closed tab from navigation history without changing ordering. */
export function removeTabFromHistory(history: readonly string[], tabId: string): string[] {
  return history.filter((candidate) => candidate !== tabId);
}

/** Preserve navigation history when a tab changes its native document ID. */
export function replaceTabInHistory(
  history: readonly string[],
  previousTabId: string,
  nextTabId: string,
): string[] {
  return history.map((candidate) => candidate === previousTabId ? nextTabId : candidate);
}

export const MAX_TAB_HISTORY = 100;

export interface TabHistory {
  back: readonly string[];
  forward: readonly string[];
}

export const EMPTY_TAB_HISTORY: TabHistory = { back: [], forward: [] };

/**
 * The single history policy: every user-initiated change of the active tab
 * (selecting a tab, opening or creating a document, following a link, a tree
 * item or a search hit) pushes the tab being left onto Back and clears Forward.
 * Re-activating the current tab is not a navigation.
 */
export function navigateHistory(
  history: TabHistory,
  currentId: string | undefined,
  nextId: string,
): TabHistory {
  if (!currentId || currentId === nextId) return history;
  return {
    back: [...history.back, currentId].slice(-MAX_TAB_HISTORY),
    forward: [],
  };
}

/** Step Back: returns the target tab, or undefined when there is nowhere to go. */
export function stepBack(
  history: TabHistory,
  currentId: string | undefined,
): { target: string; history: TabHistory } | undefined {
  const target = history.back.at(-1);
  if (!target) return undefined;
  return {
    target,
    history: {
      back: history.back.slice(0, -1),
      forward: currentId ? [...history.forward, currentId].slice(-MAX_TAB_HISTORY) : history.forward,
    },
  };
}

/** Step Forward: the mirror image of {@link stepBack}. */
export function stepForward(
  history: TabHistory,
  currentId: string | undefined,
): { target: string; history: TabHistory } | undefined {
  const target = history.forward.at(-1);
  if (!target) return undefined;
  return {
    target,
    history: {
      back: currentId ? [...history.back, currentId].slice(-MAX_TAB_HISTORY) : history.back,
      forward: history.forward.slice(0, -1),
    },
  };
}
