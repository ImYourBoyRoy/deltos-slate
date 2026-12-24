import { render, waitFor } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import MarkdownEditor from './MarkdownEditor.svelte';

function editorText(container: HTMLElement) {
  return [...container.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\n');
}

describe('MarkdownEditor (runes)', () => {
  it('lazy-mounts CodeMirror with the initial source and keeps the prop defaults', async () => {
    const { container } = render(MarkdownEditor, { props: { source: '# Title\n\nBody', autofocus: false } });
    await waitFor(() => expect(container.querySelector('.cm-content')).toBeTruthy(), { timeout: 5000 });
    expect(editorText(container)).toBe('# Title\n\nBody');
  });

  it('applies an external source update without echoing it back as a change', async () => {
    const onChange = vi.fn();
    const { container, rerender } = render(MarkdownEditor, { props: { source: 'one', autofocus: false, onChange } });
    await waitFor(() => expect(container.querySelector('.cm-content')).toBeTruthy(), { timeout: 5000 });
    await rerender({ source: 'one two' });
    await waitFor(() => expect(editorText(container)).toBe('one two'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports a find highlight scroll-free render and external selection without throwing', async () => {
    const { container, rerender } = render(MarkdownEditor, { props: { source: 'alpha beta', autofocus: false } });
    await waitFor(() => expect(container.querySelector('.cm-content')).toBeTruthy(), { timeout: 5000 });
    await rerender({ findMatches: [{ from: 0, to: 5 }], activeFindMatch: { from: 0, to: 5 }, externalSourceSelection: { from: 6, to: 10 } });
    await waitFor(() => expect(container.querySelector('.cm-line')).toBeTruthy());
  });

  it('paints a mirror selection from the other pane without taking focus, then clears it', async () => {
    const { container, rerender } = render(MarkdownEditor, { props: { source: 'alpha beta gamma', autofocus: false } });
    await waitFor(() => expect(container.querySelector('.cm-content')).toBeTruthy(), { timeout: 5000 });
    await rerender({ mirrorSelection: { from: 6, to: 10 } });
    await waitFor(() => expect(container.querySelector('.cm-mirror-selection')).toBeTruthy());
    expect([...container.querySelectorAll('.cm-mirror-selection')].map((mark) => mark.textContent).join('')).toBe('beta');
    expect(container.querySelector('.cm-editor')?.classList.contains('cm-has-mirror')).toBe(true);
    expect(container.querySelector('.cm-editor')?.classList.contains('cm-focused')).toBe(false);
    expect(document.activeElement?.closest('.cm-editor')).toBeNull();
    await rerender({ mirrorSelection: null });
    await waitFor(() => expect(container.querySelector('.cm-mirror-selection')).toBeNull());
    expect(container.querySelector('.cm-editor')?.classList.contains('cm-has-mirror')).toBe(false);
  });
});
