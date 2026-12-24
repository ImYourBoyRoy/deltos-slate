import { describe, expect, it } from 'vitest';
import { APP_WINDOW_TITLE, windowTitleFor } from './window-title';

describe('windowTitleFor', () => {
  it('names the document before the app', () => {
    expect(windowTitleFor('Project handbook')).toBe('Project handbook — Markdown Desktop');
  });

  it('marks unsaved edits with a leading bullet', () => {
    expect(windowTitleFor('Project handbook', true)).toBe('• Project handbook — Markdown Desktop');
  });

  it('falls back to the app name without a document', () => {
    expect(windowTitleFor(undefined)).toBe(APP_WINDOW_TITLE);
    expect(windowTitleFor('   ', true)).toBe(APP_WINDOW_TITLE);
  });

  it('collapses whitespace and bounds very long titles', () => {
    expect(windowTitleFor('A\n  B')).toBe('A B — Markdown Desktop');
    expect(windowTitleFor('x'.repeat(500)).length).toBeLessThan(150);
  });
});
