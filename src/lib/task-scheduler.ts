// ./src/lib/task-scheduler.ts
// Main-thread time slicing for work that must not hold one long task.
//
// A slice runs until its time budget is spent (or the browser reports pending
// input), then yields with a real task boundary. Yielding never waits for
// `requestAnimationFrame`: a throttled or software-composited WebView can run at
// a few frames per second, and one chunk per frame turned a 128 KiB document
// into a minute-long mount. The browser still renders and handles input between
// tasks, so progress stays visible without being paced by the frame clock.

export interface SliceScheduler {
  /** Monotonic milliseconds. */
  now(): number;
  /** Resolve in a later task (a real yield, not a microtask). */
  yieldToMain(): Promise<void>;
  /** True when the user is waiting on the main thread (best effort). */
  inputPending(): boolean;
}

interface SchedulerApi {
  yield?: () => Promise<void>;
  postTask?: (callback: () => void, options?: { priority?: 'user-blocking' | 'user-visible' | 'background' }) => Promise<void>;
}

interface NavigatorScheduling {
  scheduling?: { isInputPending?: () => boolean };
}

/** Default slice budget: leaves room in a 16 ms frame for style, layout and paint. */
export const DEFAULT_SLICE_BUDGET_MS = 7;

/**
 * How long a chain of `scheduler.yield()` continuations may run before one
 * yield goes to the back of the queue so already-waiting timers, IPC replies and
 * network callbacks get their turn.
 */
export const FAIR_YIELD_INTERVAL_MS = 100;
let lastFairYield = Number.NEGATIVE_INFINITY;
let messageChannel: MessageChannel | undefined;
const waiting: (() => void)[] = [];

/** Macrotask via MessageChannel: no 4 ms nested-timer clamp, unlike setTimeout. */
function macrotask(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return new Promise((resolve) => setTimeout(resolve, 0));
  if (!messageChannel) {
    messageChannel = new MessageChannel();
    messageChannel.port1.onmessage = () => waiting.shift()?.();
  }
  const channel = messageChannel;
  return new Promise((resolve) => {
    waiting.push(resolve);
    channel.port2.postMessage(null);
  });
}

/**
 * Yield to the browser. Prefers `scheduler.postTask` at user-visible priority:
 * the continuation joins the back of the normal task queue, so timers, IPC
 * replies and network callbacks that are already waiting run first. A long
 * background mount must not starve them, which `scheduler.yield()` can do: its
 * continuation is queued ahead of same-priority tasks, so a loop that yields
 * again and again keeps resuming before them (use `yield()` only for short
 * loops that should finish promptly). Then `scheduler.yield()`, then a
 * MessageChannel task.
 */
export function yieldToMain(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: SchedulerApi }).scheduler;
  const now = performance.now();
  if (typeof scheduler?.yield === 'function' && now - lastFairYield < FAIR_YIELD_INTERVAL_MS) {
    return scheduler.yield();
  }
  lastFairYield = now;
  if (typeof scheduler?.postTask === 'function') return scheduler.postTask(() => undefined, { priority: 'user-visible' });
  if (typeof scheduler?.yield === 'function') return scheduler.yield();
  return macrotask();
}

export function createSliceScheduler(): SliceScheduler {
  const scheduling = typeof navigator === 'undefined' ? undefined : (navigator as NavigatorScheduling).scheduling;
  return {
    now: () => performance.now(),
    yieldToMain,
    inputPending: () => {
      try {
        return scheduling?.isInputPending?.() === true;
      } catch {
        return false;
      }
    },
  };
}

/** Most checks that may pass without reading the clock; bounds how far a slice can overrun. */
export const MAX_UNTIMED_CHECKS = 15;

/** One time slice: `expired()` turns true after `budgetMs` or when input is pending. */
export class Slice {
  #started: number;
  #checks = 0;
  #untimed = 0;
  constructor(readonly scheduler: SliceScheduler, readonly budgetMs: number) {
    this.#started = scheduler.now();
  }

  restart(): void {
    this.#started = this.scheduler.now();
    this.#checks = 0;
    this.#untimed = 0;
  }

  elapsed(): number {
    return this.scheduler.now() - this.#started;
  }

  expired(): boolean {
    if (this.scheduler.inputPending()) return true;
    this.#checks += 1;
    if (this.#untimed > 0) {
      this.#untimed -= 1;
      return false;
    }
    const elapsed = this.elapsed();
    if (elapsed >= this.budgetMs) return true;
    // Callers check after every element, and on some machines reading the clock
    // costs more than the element. Skip a share of the checks that the average
    // step so far says are safe; slow steps are still timed one by one.
    const safe = elapsed > 0 ? ((this.budgetMs - elapsed) * this.#checks) / elapsed / 8 : MAX_UNTIMED_CHECKS;
    this.#untimed = Math.min(MAX_UNTIMED_CHECKS, Math.floor(safe));
    return false;
  }
}
