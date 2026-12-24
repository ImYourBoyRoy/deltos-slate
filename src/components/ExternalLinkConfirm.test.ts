import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import ExternalLinkConfirm from './ExternalLinkConfirm.svelte';

describe('ExternalLinkConfirm', () => {
  it('names the address and the reason, defaults to Cancel, and opens only on request', async () => {
    const onCancel = vi.fn();
    const onOpen = vi.fn();
    render(ExternalLinkConfirm, { props: { url: 'http://example.com/mirror', onCancel, onOpen } });
    expect(screen.getByText('http://example.com/mirror')).toBeTruthy();
    expect(screen.getByText(/not encrypted/)).toBeTruthy();
    expect(document.activeElement === screen.getByRole('button', { name: 'Cancel', hidden: true }) || screen.getAllByRole('button', { name: 'Cancel', hidden: true }).some((button) => button.hasAttribute('data-autofocus'))).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Open link', hidden: true }));
    expect(onOpen).toHaveBeenCalledOnce();
  });
});
