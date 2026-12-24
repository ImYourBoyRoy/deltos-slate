import { describe, expect, it, vi } from 'vitest';
import { reader, type ReaderController } from './reader-state.svelte';

function controller(): ReaderController {
  return {
    collapseAll: vi.fn(), expandAll: vi.fn(), continueReading: vi.fn(), dismissContinue: vi.fn(),
    reveal: vi.fn(() => true), scrollToHeading: vi.fn(() => true),
  } as unknown as ReaderController;
}

describe('reader state', () => {
  it('summarises reading time first, then progress with the time left', () => {
    reader.reset();
    expect(reader.summary).toBe('');
    reader.readMinutes = 6;
    expect(reader.summary).toBe('6 min read');
    reader.progress = 0.5;
    expect(reader.summary).toBe('50% · 3 min left');
    reader.progress = 1;
    expect(reader.summary).not.toMatch(/left/);
    reader.reset();
  });

  it('offers folding only with an attached reader and foldable headings', () => {
    reader.reset();
    reader.foldableCount = 3;
    expect(reader.canFold).toBe(false);
    const detach = reader.attach(controller());
    expect(reader.canFold).toBe(true);
    detach();
    expect(reader.canFold).toBe(false);
  });

  it('delegates to the attached reader and resets when it detaches', () => {
    const attached = controller();
    const detach = reader.attach(attached);
    reader.progress = 0.4;
    reader.collapseAll();
    reader.expandAll();
    reader.continueReading();
    reader.dismissContinue();
    expect(reader.scrollToHeading('route')).toBe(true);
    expect(attached.collapseAll).toHaveBeenCalledOnce();
    expect(attached.expandAll).toHaveBeenCalledOnce();
    expect(attached.continueReading).toHaveBeenCalledOnce();
    expect(attached.dismissContinue).toHaveBeenCalledOnce();
    detach();
    expect(reader.progress).toBe(0);
    // With nothing attached these are quiet no-ops.
    reader.collapseAll();
    expect(reader.scrollToHeading('route')).toBe(false);
    expect(reader.reveal(document.body)).toBe(false);
  });
});
