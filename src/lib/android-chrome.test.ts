import { describe, expect, it, vi } from 'vitest';
import { cssColorToHex, isAndroidWebview, shellBackground, startSystemChromeSync } from './android-chrome';

describe('cssColorToHex', () => {
  it('normalises the computed colour syntaxes', () => {
    expect(cssColorToHex('rgb(242, 239, 232)')).toBe('#f2efe8');
    expect(cssColorToHex('rgba(17, 18, 20, 1)')).toBe('#111214');
    expect(cssColorToHex('rgb(0 0 0 / 50%)')).toBe('#808080');
    expect(cssColorToHex('color(srgb 0.5 0.25 1)')).toBe('#8040ff');
    expect(cssColorToHex('rgba(0, 0, 0, 0)')).toBe('#ffffff');
  });
  it('rejects anything else', () => {
    expect(cssColorToHex('')).toBeUndefined();
    expect(cssColorToHex('red')).toBeUndefined();
    expect(cssColorToHex('rgb(a, b, c)')).toBeUndefined();
  });
});

describe('shellBackground', () => {
  it('climbs past transparent elements', () => {
    document.body.innerHTML = '<div class="app-shell"></div>';
    const colours = new Map<Element, string>([
      [document.querySelector('.app-shell')!, 'rgba(0, 0, 0, 0)'],
      [document.body, 'rgb(17, 18, 20)'],
    ]);
    const view = { getComputedStyle: (element: Element) => ({ backgroundColor: colours.get(element) ?? 'rgba(0, 0, 0, 0)' }) } as unknown as Window;
    expect(shellBackground(document, view)).toBe('#111214');
  });
});

describe('startSystemChromeSync', () => {
  it('reports once, then again only when the colour changes', async () => {
    document.body.innerHTML = '<div class="app-shell"></div>';
    const shell = document.querySelector('.app-shell') as HTMLElement;
    let colour = 'rgb(242, 239, 232)';
    const frames: Array<() => void> = [];
    const view = {
      document,
      MutationObserver,
      matchMedia: () => undefined,
      requestAnimationFrame: (callback: () => void) => frames.push(callback),
      cancelAnimationFrame: () => undefined,
      getComputedStyle: (element: Element) => ({ backgroundColor: element === shell ? colour : 'rgba(0, 0, 0, 0)' }),
    } as unknown as Window & typeof globalThis;
    const report = vi.fn().mockResolvedValue(undefined);
    const stop = startSystemChromeSync({ window: view, report });
    const flush = () => {
      while (frames.length) frames.shift()!();
    };
    flush();
    flush();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenLastCalledWith('#f2efe8');
    document.documentElement.dataset.theme = 'dark';
    colour = 'rgb(17, 18, 20)';
    await Promise.resolve();
    flush();
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenLastCalledWith('#111214');
    document.documentElement.dataset.theme = 'dark-again';
    await Promise.resolve();
    flush();
    expect(report).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe('isAndroidWebview', () => {
  it('detects the Android WebView user agent', () => {
    expect(isAndroidWebview({ userAgent: 'Mozilla/5.0 (Linux; Android 17; Pixel) AppleWebKit/537.36 Chrome/150' })).toBe(true);
    expect(isAndroidWebview({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/150' })).toBe(false);
  });
});
