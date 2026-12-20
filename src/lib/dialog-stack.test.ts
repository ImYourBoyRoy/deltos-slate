import { afterEach, describe, expect, it, vi } from 'vitest';
import { DialogStack, type DialogEntry } from './dialog-stack.svelte';

function entry(id: string, overrides: Partial<DialogEntry> = {}): DialogEntry {
  return { id, native: true, dismissible: () => true, close: vi.fn(), opener: null, ...overrides };
}

afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

describe('DialogStack', () => {
  it('only closes the top dialog', () => {
    const stack = new DialogStack();
    const settings = entry('settings');
    const confirm = entry('confirm');
    stack.push(settings);
    stack.push(confirm);

    expect(stack.top?.id).toBe('confirm');
    expect(stack.closeTop()).toBe(true);
    expect(confirm.close).toHaveBeenCalledOnce();
    expect(settings.close).not.toHaveBeenCalled();
  });

  it('consumes Escape for a non-dismissible dialog without closing it', () => {
    const stack = new DialogStack();
    const mandatory = entry('conflict', { dismissible: () => false });
    stack.push(mandatory);

    expect(stack.closeTop()).toBe(true);
    expect(mandatory.close).not.toHaveBeenCalled();
  });

  it('reports an empty stack so Escape can fall through to other layers', () => {
    expect(new DialogStack().closeTop()).toBe(false);
  });

  it('requestClose ignores dialogs that are not on top', () => {
    const stack = new DialogStack();
    const lower = entry('lower');
    const upper = entry('upper');
    stack.push(lower);
    stack.push(upper);

    stack.requestClose('lower');
    expect(lower.close).not.toHaveBeenCalled();
    stack.requestClose('upper');
    expect(upper.close).toHaveBeenCalledOnce();
  });

  it('release removes exactly its own entry and tracks native dialogs', () => {
    const stack = new DialogStack();
    const legacy = entry('palette', { native: false });
    const native = entry('settings');
    const releaseLegacy = stack.push(legacy);
    const releaseNative = stack.push(native);

    expect(stack.hasNative).toBe(true);
    expect(stack.depth).toBe(2);
    releaseNative();
    expect(stack.hasNative).toBe(false);
    expect(stack.top?.id).toBe('palette');
    releaseLegacy();
    expect(stack.depth).toBe(0);
  });

  it('hands the opener of a closing dialog to a dialog that replaces it in the same task', () => {
    vi.useFakeTimers();
    const stack = new DialogStack();
    const button = document.createElement('button');
    document.body.append(button);
    const first = entry('about', { opener: button });
    const release = stack.push(first);
    release();

    // Focus is on <body> (the closing dialog's content was removed), so the
    // successor inherits the original control.
    expect(stack.resolveOpener()).toBe(button);
    vi.runAllTimers();
    expect(stack.resolveOpener()).toBeNull();
  });

  it('prefers the focused element as the opener', () => {
    const stack = new DialogStack();
    const button = document.createElement('button');
    document.body.append(button);
    button.focus();
    expect(stack.resolveOpener()).toBe(button);
  });
});
