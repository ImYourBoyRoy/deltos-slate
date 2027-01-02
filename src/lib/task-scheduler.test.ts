import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSliceScheduler, FAIR_YIELD_INTERVAL_MS, MAX_UNTIMED_CHECKS, Slice, yieldToMain, type SliceScheduler } from './task-scheduler';

function fakeScheduler(step = 1): SliceScheduler & { time: number; pending: boolean } {
  const scheduler = {
    time: 0,
    pending: false,
    now() {
      scheduler.time += step;
      return scheduler.time;
    },
    yieldToMain: async () => undefined,
    inputPending: () => scheduler.pending,
  };
  return scheduler;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('time slices', () => {
  it('expires after the time budget and restarts with a fresh one', () => {
    const scheduler = fakeScheduler(1);
    const slice = new Slice(scheduler, 5);
    let checks = 0;
    while (!slice.expired()) checks += 1;
    expect(checks).toBeLessThanOrEqual(5);
    slice.restart();
    expect(slice.expired()).toBe(false);
  });

  it('reads the clock only now and then while steps are cheap', () => {
    const scheduler = fakeScheduler(0.001);
    const read = vi.spyOn(scheduler, 'now');
    const slice = new Slice(scheduler, 7);
    for (let check = 0; check < 160; check += 1) expect(slice.expired()).toBe(false);
    expect(read.mock.calls.length).toBeLessThanOrEqual(1 + Math.ceil(160 / (MAX_UNTIMED_CHECKS + 1)));
  });

  it('expires early when the browser reports pending input', () => {
    const scheduler = fakeScheduler(0.01);
    const slice = new Slice(scheduler, 1_000);
    expect(slice.expired()).toBe(false);
    scheduler.pending = true;
    expect(slice.expired()).toBe(true);
  });
});

describe('yieldToMain', () => {
  it('queues behind waiting tasks via scheduler.postTask when a fair turn is due, and continues with scheduler.yield in between', async () => {
    let now = 1_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const yielded = vi.fn(async () => undefined);
    const postTask = vi.fn(async () => undefined);
    vi.stubGlobal('scheduler', { yield: yielded, postTask });
    await yieldToMain();
    expect(postTask).toHaveBeenCalledWith(expect.any(Function), { priority: 'user-visible' });
    expect(yielded).not.toHaveBeenCalled();
    now += FAIR_YIELD_INTERVAL_MS / 2;
    await yieldToMain();
    expect(yielded).toHaveBeenCalledOnce();
    now += FAIR_YIELD_INTERVAL_MS * 2;
    await yieldToMain();
    expect(postTask).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it('uses scheduler.yield when postTask is missing', async () => {
    const yielded = vi.fn(async () => undefined);
    vi.stubGlobal('scheduler', { yield: yielded });
    await yieldToMain();
    expect(yielded).toHaveBeenCalledOnce();
  });

  it('uses scheduler.postTask with user-visible priority when yield is missing', async () => {
    const postTask = vi.fn(async () => undefined);
    vi.stubGlobal('scheduler', { postTask });
    await yieldToMain();
    expect(postTask).toHaveBeenCalledWith(expect.any(Function), { priority: 'user-visible' });
  });

  it('falls back to a MessageChannel task and never waits for an animation frame', async () => {
    vi.stubGlobal('scheduler', undefined);
    const frame = vi.fn();
    vi.stubGlobal('requestAnimationFrame', frame);
    const order: string[] = [];
    const pending = yieldToMain().then(() => order.push('task'));
    order.push('sync');
    await pending;
    expect(order).toEqual(['sync', 'task']);
    expect(frame).not.toHaveBeenCalled();
  });

  it('keeps concurrent yields independent', async () => {
    vi.stubGlobal('scheduler', undefined);
    const results = await Promise.all([yieldToMain(), yieldToMain(), yieldToMain()]);
    expect(results).toHaveLength(3);
  });
});

describe('createSliceScheduler', () => {
  it('reads a monotonic clock and tolerates a missing isInputPending', () => {
    const scheduler = createSliceScheduler();
    const first = scheduler.now();
    expect(scheduler.now()).toBeGreaterThanOrEqual(first);
    expect(scheduler.inputPending()).toBe(false);
  });
});
