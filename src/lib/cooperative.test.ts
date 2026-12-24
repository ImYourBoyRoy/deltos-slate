import { describe, expect, it } from 'vitest';
import { createPace, runSteps, runStepsSliced, sortInSlices, type Pace, type Steps } from './cooperative';
import type { SliceScheduler } from './task-scheduler';

function* countTo(limit: number, log: number[]): Steps<number> {
  let total = 0;
  for (let index = 1; index <= limit; index += 1) {
    total += index;
    log.push(index);
    yield;
  }
  return total;
}

function testPace(stepsPerSlice: number): Pace & { yields: number } {
  let used = 0;
  const pace = {
    yields: 0,
    shouldYield: () => ++used >= stepsPerSlice,
    yieldToMain: async () => {
      pace.yields += 1;
      used = 0;
    },
  };
  return pace;
}

describe('cooperative drivers', () => {
  it('runs the same generator synchronously or in slices with one result', async () => {
    const syncLog: number[] = [];
    const slicedLog: number[] = [];
    const pace = testPace(10);
    expect(runSteps(countTo(100, syncLog))).toBe(5050);
    expect(await runStepsSliced(countTo(100, slicedLog), pace)).toBe(5050);
    expect(slicedLog).toEqual(syncLog);
    expect(pace.yields).toBe(10);
  });

  it('abandons a superseded computation at the next slice boundary', async () => {
    const log: number[] = [];
    let current = true;
    const pace = testPace(5);
    const originalYield = pace.yieldToMain;
    pace.yieldToMain = async () => {
      await originalYield();
      if (log.length >= 10) current = false;
    };
    const result = await runStepsSliced(countTo(1_000, log), pace, () => current);
    expect(result).toBeUndefined();
    expect(log.length).toBeLessThan(20);
  });

  it('creates a pace whose slices are bounded by the time budget', async () => {
    let now = 0;
    let yields = 0;
    const scheduler: SliceScheduler = {
      now: () => (now += 1),
      yieldToMain: async () => { yields += 1; },
      inputPending: () => false,
    };
    const pace = createPace(scheduler, 4);
    const log: number[] = [];
    await runStepsSliced(countTo(60, log), pace);
    expect(log).toHaveLength(60);
    expect(yields).toBeGreaterThanOrEqual(10);
  });
});

describe('sortInSlices', () => {
  function sortedLikeNative<T>(items: T[], compare: (left: T, right: T) => number): T[] {
    return items.slice().sort(compare);
  }

  it('matches the stable native sort, including ties, for large inputs', () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const items = Array.from({ length: 20_000 }, (_, index) => ({ key: Math.floor(random() * 50), index }));
    const compare = (left: { key: number }, right: { key: number }) => left.key - right.key;
    expect(runSteps(sortInSlices(items, compare))).toEqual(sortedLikeNative(items, compare));
  });

  it('does not mutate its input and handles small and empty inputs', () => {
    const input = [3, 1, 2];
    expect(runSteps(sortInSlices(input, (a, b) => a - b))).toEqual([1, 2, 3]);
    expect(input).toEqual([3, 1, 2]);
    expect(runSteps(sortInSlices([], (a: number, b: number) => a - b))).toEqual([]);
  });

  it('yields many times for a large sort so no slice is one long task', () => {
    const items = Array.from({ length: 50_000 }, (_, index) => (index * 7919) % 10_007);
    const steps = sortInSlices(items, (a, b) => a - b);
    let yields = 0;
    for (;;) {
      const next = steps.next();
      if (next.done) break;
      yields += 1;
    }
    expect(yields).toBeGreaterThan(30);
  });
});
