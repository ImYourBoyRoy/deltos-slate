import { describe, expect, it } from 'vitest';
import { FindState } from './find-state.svelte';

describe('FindState', () => {
  function create(source: string | undefined = 'one two one TWO one') {
    const state = new FindState(() => source);
    return { state };
  }

  it('derives matches only while the bar is open', () => {
    const { state } = create();
    state.query = 'one';
    expect(state.matches).toEqual([]);
    state.open();
    expect(state.matches).toHaveLength(3);
    expect(state.activeMatch).toEqual(state.matches[0]);
    state.close();
    expect(state.matches).toEqual([]);
  });

  it('seeds the query from the selection only when empty and resets the index', () => {
    const { state } = create();
    state.index = 2;
    state.open('two');
    expect(state.query).toBe('two');
    expect(state.index).toBe(0);
    state.open('one');
    expect(state.query).toBe('two');
  });

  it('honours case sensitivity and wraps navigation in both directions', () => {
    const { state } = create();
    state.open('two');
    expect(state.matches).toHaveLength(2);
    state.setCaseSensitive(true);
    expect(state.matches).toHaveLength(1);
    state.setCaseSensitive(false);
    state.move(1);
    expect(state.activeIndex).toBe(1);
    state.move(1);
    expect(state.activeIndex).toBe(0);
    state.move(-1);
    expect(state.activeIndex).toBe(1);
  });

  it('clamps the active index when the match list shrinks', () => {
    const { state } = create();
    state.open('one');
    state.index = 2;
    expect(state.activeIndex).toBe(2);
    state.query = 'TWO';
    state.caseSensitive = true;
    expect(state.matches).toHaveLength(1);
    expect(state.activeIndex).toBe(0);
    state.query = 'absent';
    expect(state.activeMatch).toBeNull();
  });

  it('has no matches without a source', () => {
    const state = new FindState(() => undefined);
    state.open('one');
    expect(state.matches).toEqual([]);
  });

  it('ignores navigation with no matches', () => {
    const { state } = create('nothing');
    state.open('zzz');
    state.move(1);
    expect(state.index).toBe(0);
  });
});
