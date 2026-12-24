// ./src/components/DropOverlay.test.ts
import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import { dropPromptFor, IDLE_DRAG } from '../lib/drop-state';
import DropOverlay from './DropOverlay.svelte';

describe('DropOverlay', () => {
  it('announces what a drop will open, without naming any file', () => {
    const prompt = dropPromptFor({ ...IDLE_DRAG, active: true, documents: 2 });
    if (!prompt) throw new Error('expected a prompt');
    render(DropOverlay, { prompt });
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Drop to open');
    expect(status.textContent).toContain('2 Markdown files');
    expect(screen.getByTestId('drop-overlay').classList.contains('accept')).toBe(true);
  });

  it('says plainly when nothing in the drag can be opened', () => {
    const prompt = dropPromptFor({ ...IDLE_DRAG, active: true, unsupported: 1 });
    if (!prompt) throw new Error('expected a prompt');
    render(DropOverlay, { prompt });
    expect(screen.getByRole('status').textContent).toContain('This can’t be opened');
    expect(screen.getByTestId('drop-overlay').classList.contains('reject')).toBe(true);
  });
});
