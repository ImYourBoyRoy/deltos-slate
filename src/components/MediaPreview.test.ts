import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layout } from '../lib/layout-policy.svelte';
import MediaPreview from './MediaPreview.svelte';

describe('MediaPreview', () => {
  it('focuses the close control in a native modal dialog and retries a failed image', async () => {
    const { container } = render(MediaPreview, {
      props: { media: { kind: 'image', src: 'data:image/png;base64,AA==', alt: 'Image' }, onClose: vi.fn() },
    });
    const close = screen.getByRole('button', { name: 'Close preview' });
    const reload = screen.getByRole('button', { name: 'Reload preview' });
    await waitFor(() => expect(document.activeElement).toBe(close));
    // Focus containment is the platform's modal <dialog> behaviour, not a
    // hand-written Tab trap.
    expect(screen.getByRole('dialog').tagName).toBe('DIALOG');
    expect(screen.getByRole('dialog').getAttribute('aria-labelledby')).toBe('media-preview-title');
    const image = container.querySelector('img')!;
    await fireEvent.error(image);
    expect(screen.getByText('Preview could not be loaded.')).toBeTruthy();
    await fireEvent.click(reload);
    expect(container.querySelector('img')).not.toBe(image);
    expect(screen.queryByText('Preview could not be loaded.')).toBeNull();
  });
  it('supports button and keyboard zoom controls', async () => {
    const onClose = vi.fn();
    const { container } = render(MediaPreview, {
      props: {
        media: { kind: 'image', src: 'data:image/png;base64,AA==', alt: 'A diagram', title: 'Diagram' },
        onClose,
      },
    });
    const dialog = screen.getByRole('button', { name: 'Close preview' }); // key events originate from a focused control inside the dialog

    expect(screen.getByText('100%')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByText('125%')).toBeTruthy();
    await fireEvent.keyDown(dialog, { key: '-' });
    expect(screen.getByText('100%')).toBeTruthy();
    await fireEvent.keyDown(dialog, { key: '0' });
    expect(container.querySelector('.media-preview-image')).toBeTruthy();
  });

  it('closes from Escape, the close button, or the backdrop', async () => {
    const onClose = vi.fn();
    const { container } = render(MediaPreview, {
      props: {
        media: { kind: 'diagram', svgMarkup: '<svg viewBox="0 0 10 10"><text x="1" y="5">Flow</text></svg>', alt: 'Flow diagram' },
        onClose,
      },
    });
    const dialog = screen.getByRole('button', { name: 'Close preview' }); // key events originate from a focused control inside the dialog

    await fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    await fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    const dialogElement = container.querySelector('dialog')!;
    await fireEvent.pointerDown(dialogElement, { clientX: -10, clientY: -10 });
    await fireEvent.click(dialogElement, { clientX: -10, clientY: -10 });
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Flow')).toBeTruthy();
  });

  it('shows a non-blocking loading state for video previews', async () => {
    const { container } = render(MediaPreview, {
      props: {
        media: { kind: 'video', src: 'data:video/mp4;base64,AA==', alt: 'Demo video' },
        onClose: vi.fn(),
      },
    });

    expect(screen.getByRole('status').textContent).toContain('Loading preview');
    await fireEvent(container.querySelector('video')!, new Event('loadedmetadata'));
    expect(screen.queryByText('Loading preview…')).toBeNull();
  });
});

describe('MediaPreview on phones', () => {
  afterEach(() => { layout.kind = 'regular'; });

  it('is a full-screen viewer with icon controls and the same accessible names', async () => {
    layout.kind = 'compact';
    const onClose = vi.fn();
    const { container } = render(MediaPreview, {
      props: { media: { kind: 'image', src: 'data:image/png;base64,AA==', alt: 'Art', title: 'Art' }, onClose },
    });

    expect(container.querySelector('.eyebrow, .media-preview-hint, .media-preview-reset')).toBeNull();
    expect(container.querySelector('.media-preview-header-phone .media-preview-close svg.icon')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Art' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByRole('button', { name: /Zoom 125%/ }).textContent?.trim()).toBe('125%');
    await fireEvent.click(screen.getByRole('button', { name: /Zoom 125%/ }));
    expect(screen.getByRole('button', { name: /Zoom 100%/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload preview' })).toBeTruthy();

    await fireEvent.keyDown(screen.getByRole('button', { name: 'Close preview' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    await fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
