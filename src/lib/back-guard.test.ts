import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACK_GUARD_STATE, BackGuard, type BackGuardHost } from './back-guard';

function fakeHost() {
  let listener: (() => void) | undefined;
  const timers: Array<() => void> = [];
  const host: BackGuardHost = {
    history: { pushState: vi.fn(), back: vi.fn() },
    addEventListener: (_type, next) => { listener = next; },
    removeEventListener: () => { listener = undefined; },
    setTimeout: (handler) => timers.push(handler),
    clearTimeout: (handle) => { timers[handle - 1] = () => undefined; },
  };
  return {
    host,
    pop: () => listener?.(),
    flush: () => { while (timers.length) timers.shift()?.(); },
  };
}

describe('BackGuard', () => {
  let open = false;
  const closeTop = vi.fn(() => { open = false; });
  beforeEach(() => { open = false; closeTop.mockClear(); });
  afterEach(() => vi.restoreAllMocks());

  it('pushes one history entry while an overlay is open and not again for every sync', () => {
    const { host } = fakeHost();
    const guard = new BackGuard(host, closeTop, () => open);
    open = true;
    guard.sync(true);
    guard.sync(true);
    expect(host.history.pushState).toHaveBeenCalledTimes(1);
    expect(host.history.pushState).toHaveBeenCalledWith(BACK_GUARD_STATE, '');
    expect(guard.entryPushed).toBe(true);
  });

  it('closes one layer when Android reports Back itself, and none when nothing is open', () => {
    const { host, flush } = fakeHost();
    const guard = new BackGuard(host, closeTop, () => open);
    guard.press();
    expect(closeTop).not.toHaveBeenCalled();
    open = true;
    guard.sync(true);
    guard.press();
    expect(closeTop).toHaveBeenCalledTimes(1);
    guard.sync(false);
    flush();
    expect(host.history.back).toHaveBeenCalledTimes(1);
  });

  it('closes the top overlay when Back pops the entry', () => {
    const { host, pop, flush } = fakeHost();
    const guard = new BackGuard(host, closeTop, () => open);
    open = true;
    guard.sync(true);
    pop();
    expect(closeTop).toHaveBeenCalledTimes(1);
    expect(guard.entryPushed).toBe(false);
    guard.sync(false);
    flush();
    expect(host.history.back).not.toHaveBeenCalled();
  });

  it('peels a sheet, then edit mode, then leaves Back to the system at the root', () => {
    const { host, pop, flush } = fakeHost();
    const state = { sheet: true, editing: true };
    const layerOpen = () => state.sheet || state.editing;
    const guard = new BackGuard(host, () => { if (state.sheet) state.sheet = false; else state.editing = false; }, layerOpen);
    guard.sync(true);
    pop();
    flush();
    expect(state).toEqual({ sheet: false, editing: true });
    expect(guard.entryPushed).toBe(true);
    pop();
    flush();
    expect(state).toEqual({ sheet: false, editing: false });
    expect(guard.entryPushed).toBe(false);
    expect(host.history.pushState).toHaveBeenCalledTimes(2);
    // Nothing is held at the root, so the next Back is the system's own.
    guard.sync(false);
    flush();
    expect(host.history.back).not.toHaveBeenCalled();
  });

  it('pushes a fresh entry when another layer is still open after Back', () => {
    const { host, pop, flush } = fakeHost();
    let layers = 2;
    const guard = new BackGuard(host, () => { layers -= 1; }, () => layers > 0);
    guard.sync(true);
    pop();
    flush();
    expect(layers).toBe(1);
    expect(host.history.pushState).toHaveBeenCalledTimes(2);
  });

  it('pops the unused entry when the overlay is closed another way, ignoring the resulting popstate', () => {
    const { host, pop, flush } = fakeHost();
    const guard = new BackGuard(host, closeTop, () => open);
    open = true;
    guard.sync(true);
    open = false;
    guard.sync(false);
    flush();
    expect(host.history.back).toHaveBeenCalledTimes(1);
    pop();
    expect(closeTop).not.toHaveBeenCalled();
  });

  it('never steps out of the page when an overlay opens while the last one is still going back', () => {
    const { host, pop, flush } = fakeHost();
    const guard = new BackGuard(host, closeTop, () => open);
    guard.sync(true);
    guard.sync(false);
    flush();
    expect(host.history.back).toHaveBeenCalledTimes(1);
    guard.sync(true);
    expect(host.history.pushState).toHaveBeenCalledTimes(1);
    pop();
    expect(host.history.pushState).toHaveBeenCalledTimes(2);
    expect(guard.entryPushed).toBe(true);
    expect(closeTop).not.toHaveBeenCalled();
  });

  it('keeps the entry when one overlay hands over to the next in the same turn', () => {
    const { host, flush } = fakeHost();
    const guard = new BackGuard(host, closeTop, () => open);
    guard.sync(true);
    guard.sync(false);
    guard.sync(true);
    flush();
    expect(host.history.back).not.toHaveBeenCalled();
    expect(host.history.pushState).toHaveBeenCalledTimes(1);
  });
});
