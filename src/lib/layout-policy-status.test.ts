import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchStatusMessages } from './layout-policy-status';

function mountBar(text: string): { bar: HTMLElement; message: HTMLElement } {
  document.body.innerHTML = `<footer><div class="status-bar"><span class="status-message">${text}</span></div></footer>`;
  const bar = document.querySelector<HTMLElement>('.status-bar')!;
  return { bar, message: bar.querySelector<HTMLElement>('.status-message')! };
}
const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('watchStatusMessages', () => {
  it('marks a new message fresh and clears it after the timeout', async () => {
    const { bar, message } = mountBar('Ready');
    const stop = watchStatusMessages(document, 5000);
    expect(bar.hasAttribute('data-fresh')).toBe(false);
    vi.useFakeTimers();
    message.textContent = 'Saved';
    await flush();
    expect(bar.hasAttribute('data-fresh')).toBe(true);
    vi.advanceTimersByTime(5001);
    expect(bar.hasAttribute('data-fresh')).toBe(false);
    stop();
  });

  it('restarts the timer for each new message and drops the mark for an empty one', async () => {
    const { bar, message } = mountBar('Ready');
    const stop = watchStatusMessages(document, 1000);
    vi.useFakeTimers();
    message.textContent = 'One';
    await flush();
    vi.advanceTimersByTime(800);
    message.textContent = 'Two';
    await flush();
    vi.advanceTimersByTime(800);
    expect(bar.hasAttribute('data-fresh')).toBe(true);
    message.textContent = '';
    await flush();
    expect(bar.hasAttribute('data-fresh')).toBe(false);
    stop();
  });

  it('does not treat state echoes as news', async () => {
    const { bar, message } = mountBar('Ready');
    const stop = watchStatusMessages(document, 1000);
    message.textContent = '';
    await flush();
    message.textContent = 'Ready';
    await flush();
    expect(bar.hasAttribute('data-fresh')).toBe(false);
    message.textContent = 'Could not save: disk full';
    await flush();
    expect(bar.hasAttribute('data-fresh')).toBe(true);
    stop();
  });

  it('waits for the element to be rendered', async () => {
    document.body.innerHTML = '';
    const stop = watchStatusMessages(document, 1000);
    document.body.innerHTML = '<div class="status-bar"><span class="status-message">Ready</span></div>';
    await flush();
    const bar = document.querySelector<HTMLElement>('.status-bar')!;
    document.querySelector('.status-message')!.textContent = 'Opened';
    await flush();
    expect(bar.hasAttribute('data-fresh')).toBe(true);
    stop();
  });
});
