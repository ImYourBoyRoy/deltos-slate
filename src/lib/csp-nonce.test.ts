import { describe, expect, it } from 'vitest';
import { pageCspNonce, setStyledMarkup } from './csp-nonce';

describe('pageCspNonce', () => {
  it('returns the nonce of the first element that carries one', () => {
    const root = document.createElement('div');
    root.innerHTML = '<style></style><script></script>';
    expect(pageCspNonce(root)).toBe('');
    const style = root.querySelector('style') as HTMLStyleElement;
    style.nonce = 'abc123';
    expect(pageCspNonce(root)).toBe('abc123');
  });
});

describe('setStyledMarkup', () => {
  it('stamps the nonce on style elements and keeps inline styles', () => {
    const target = document.createElement('div');
    target.textContent = 'old';
    setStyledMarkup(target, '<svg><style>rect{fill:red}</style><rect style="stroke-width: 2px"></rect></svg>', 'abc123');
    expect(target.textContent).not.toContain('old');
    expect(target.querySelector('style')?.nonce || target.querySelector('style')?.getAttribute('nonce')).toBe('abc123');
    expect(target.querySelector<SVGElement>('rect')?.style.strokeWidth).toBe('2px');
  });
});
