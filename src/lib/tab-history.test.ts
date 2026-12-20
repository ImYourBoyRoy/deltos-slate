import { describe, expect, it } from 'vitest';
import {
  MAX_TAB_HISTORY,
  navigateHistory,
  removeTabFromHistory,
  replaceTabInHistory,
  stepBack,
  stepForward,
  type TabHistory,
} from './tab-history';

describe('removeTabFromHistory', () => {
  it('removes every stale occurrence while preserving the remaining order', () => {
    expect(removeTabFromHistory(['a', 'closed', 'b', 'closed', 'c'], 'closed'))
      .toEqual(['a', 'b', 'c']);
  });

  it('does not mutate the caller-owned history array', () => {
    const history = ['a', 'b'];
    expect(removeTabFromHistory(history, 'missing')).toEqual(history);
    expect(history).toEqual(['a', 'b']);
  });

  it('repoints navigation history when Save As changes the native tab ID', () => {
    expect(replaceTabInHistory(['a', 'old', 'b', 'old'], 'old', 'new'))
      .toEqual(['a', 'new', 'b', 'new']);
  });
});

describe('single navigation policy', () => {
  const empty: TabHistory = { back: [], forward: [] };

  it('pushes the tab being left and clears Forward for every kind of open', () => {
    const afterOpen = navigateHistory({ back: ['x'], forward: ['stale'] }, 'a', 'b');
    expect(afterOpen).toEqual({ back: ['x', 'a'], forward: [] });
  });

  it('does not record re-activating the current tab or the first document', () => {
    expect(navigateHistory(empty, 'a', 'a')).toBe(empty);
    expect(navigateHistory(empty, undefined, 'a')).toBe(empty);
  });

  it('keeps Back working after following a link into an already-open tab', () => {
    let history = navigateHistory(empty, 'a', 'b');
    history = navigateHistory(history, 'b', 'a');
    expect(history.back).toEqual(['a', 'b']);
    const back = stepBack(history, 'a');
    expect(back?.target).toBe('b');
    expect(back?.history).toEqual({ back: ['a'], forward: ['a'] });
  });

  it('steps back and forward symmetrically', () => {
    const start: TabHistory = { back: ['a'], forward: ['c'] };
    const back = stepBack(start, 'b')!;
    expect(back).toEqual({ target: 'a', history: { back: [], forward: ['c', 'b'] } });
    const forward = stepForward(back.history, 'a')!;
    expect(forward).toEqual({ target: 'b', history: { back: ['a'], forward: ['c'] } });
    expect(stepBack(empty, 'a')).toBeUndefined();
    expect(stepForward(empty, 'a')).toBeUndefined();
  });

  it('bounds the history', () => {
    let history: TabHistory = empty;
    for (let index = 0; index < MAX_TAB_HISTORY + 20; index += 1) {
      history = navigateHistory(history, 't' + index, 't' + (index + 1));
    }
    expect(history.back).toHaveLength(MAX_TAB_HISTORY);
    expect(history.back.at(-1)).toBe('t' + (MAX_TAB_HISTORY + 19));
  });
});
