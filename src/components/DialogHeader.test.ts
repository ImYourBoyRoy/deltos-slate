import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import DialogHeader from './DialogHeader.svelte';

describe('DialogHeader', () => {
  it('names the dialog with one heading and no eyebrow or text glyph', () => {
    const { container } = render(DialogHeader, { props: { id: 't', title: 'Close notes?' } });
    expect(screen.getByRole('heading', { level: 2, name: 'Close notes?' }).id).toBe('t');
    expect(container.querySelector('.eyebrow, button')).toBeNull();
  });

  it('offers an icon close button only when it can close', async () => {
    const onClose = vi.fn();
    const { container } = render(DialogHeader, { props: { id: 't', title: 'About', icon: 'info', closeLabel: 'Close About', onClose } });
    const close = screen.getByRole('button', { name: 'Close About' });
    expect(close.querySelector('svg.icon')).toBeTruthy();
    expect(close.textContent?.trim()).toBe('');
    expect(container.querySelector('.dlg-icon svg.icon')).toBeTruthy();
    await fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
