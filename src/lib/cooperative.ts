// ./src/lib/cooperative.ts
// Cooperative (time-sliced) execution for long, document-sized loops.
//
// An algorithm is written once as a generator that `yield`s at safe points
// (between elements, never inside an invariant). Two drivers run it:
//   - `runSteps` drains it synchronously: identical result, no pacing, used by
//     small inputs, incremental edits and unit tests;
//   - `runStepsSliced` runs it in time slices with a real task boundary
//     between slices (see task-scheduler.ts), so a million-node pass never
//     becomes one multi-second task.
import { createSliceScheduler, Slice, type SliceScheduler } from './task-scheduler';

/** A resumable computation that yields at safe points and returns `T`. */
export type Steps<T> = Generator<void, T, void>;

/** Decides when a running slice must end and how to resume afterwards. */
export interface Pace {
  /** True once the current slice has used its time budget (or input is pending). */
  shouldYield(): boolean;
  /** Give the browser a task boundary; resolves when the next slice may run. */
  yieldToMain(): Promise<void>;
}

export function runSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/**
 * Drive `steps` in slices. Returns `undefined` (and abandons the generator)
 * when `isCurrent()` turns false after a yield, so a superseded revision stops
 * consuming the main thread.
 */
export async function runStepsSliced<T>(
  steps: Steps<T>,
  pace: Pace,
  isCurrent: () => boolean = () => true,
): Promise<T | undefined> {
  for (;;) {
    for (;;) {
      const next = steps.next();
      if (next.done) return next.value;
      if (pace.shouldYield()) break;
    }
    await pace.yieldToMain();
    if (!isCurrent()) {
      steps.return(undefined as never);
      return undefined;
    }
  }
}

/** A pace over a slice scheduler: each resumed slice gets a fresh time budget. */
export function createPace(scheduler: SliceScheduler = createSliceScheduler(), budgetMs = 7): Pace & { slice: Slice } {
  const slice = new Slice(scheduler, budgetMs);
  return {
    slice,
    shouldYield: () => slice.expired(),
    yieldToMain: async () => {
      await scheduler.yieldToMain();
      slice.restart();
    },
  };
}

const SORT_RUN = 2048;

/**
 * Stable merge sort that yields between runs and merge blocks. A single
 * `Array.prototype.sort` over hundreds of thousands of entries is one long
 * task; the sorted result is identical because both sorts are stable.
 */
export function* sortInSlices<T>(items: readonly T[], compare: (left: T, right: T) => number): Steps<T[]> {
  let source = items.slice();
  const length = source.length;
  if (length <= SORT_RUN) return source.sort(compare);
  for (let start = 0; start < length; start += SORT_RUN) {
    const run = source.slice(start, start + SORT_RUN).sort(compare);
    for (let index = 0; index < run.length; index += 1) source[start + index] = run[index] as T;
    yield;
  }
  let target = new Array<T>(length);
  for (let width = SORT_RUN; width < length; width *= 2) {
    for (let left = 0; left < length; left += 2 * width) {
      const middle = Math.min(left + width, length);
      const right = Math.min(left + 2 * width, length);
      let a = left;
      let b = middle;
      let out = left;
      while (a < middle && b < right) {
        // `<= 0` keeps equal elements in their original order (stability).
        if (compare(source[a] as T, source[b] as T) <= 0) target[out++] = source[a++] as T;
        else target[out++] = source[b++] as T;
        if ((out & 0x3fff) === 0) yield;
      }
      while (a < middle) target[out++] = source[a++] as T;
      while (b < right) target[out++] = source[b++] as T;
      yield;
    }
    [source, target] = [target, source];
  }
  return source;
}
