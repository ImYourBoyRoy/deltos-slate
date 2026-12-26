import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Autosave, AUTOSAVE_LONGEST_MS, AUTOSAVE_PAUSE_MS } from './autosave';

describe('autosave', () => {
  let ready = true;
  const save = vi.fn(async () => true);
  let autosave: Autosave;
  beforeEach(() => {
    vi.useFakeTimers();
    ready = true;
    save.mockReset().mockImplementation(async () => { ready = false; return true; });
    autosave = new Autosave({ ready: () => ready, save });
  });
  afterEach(() => { autosave.dispose(); vi.useRealTimers(); });

  it('waits for a pause in typing', async () => {
    autosave.schedule('a');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_PAUSE_MS - 100);
    autosave.schedule('a');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_PAUSE_MS - 100);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('does not wait forever while typing goes on', async () => {
    for (let passed = 0; passed < AUTOSAVE_LONGEST_MS + 1000; passed += 500) {
      autosave.schedule('a');
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('saves again when more was typed during a save', async () => {
    save.mockImplementationOnce(async () => true);
    autosave.schedule('a');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_PAUSE_MS * 2 + 10);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('stops after a failure until it is resumed', async () => {
    save.mockImplementation(async () => false);
    autosave.schedule('a');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_PAUSE_MS);
    autosave.schedule('a');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_PAUSE_MS);
    expect(save).toHaveBeenCalledTimes(1);
    expect(autosave.isHeld('a')).toBe(true);
    autosave.resume('a');
    await autosave.flush('a');
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('leaves documents alone that have nothing to save or nowhere to save to', async () => {
    ready = false;
    autosave.schedule('a');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_PAUSE_MS);
    await autosave.flushAll(['a', 'b']);
    expect(save).not.toHaveBeenCalled();
  });
});
