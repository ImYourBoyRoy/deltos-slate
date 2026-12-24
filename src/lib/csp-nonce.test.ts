import { describe, expect, it } from 'vitest';
import { pageCspNonce } from './csp-nonce';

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
