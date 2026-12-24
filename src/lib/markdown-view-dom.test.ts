import { describe, expect, it } from 'vitest';
import { mappedRootBlockElements } from './markdown-view-dom';
import { enableDetailsSummaryEditing } from './markdown-view-block-editing';
import type { SourceMap } from './types';

describe('mapped rendered root blocks', () => {
  it('keeps a rich-renderer replacement attached to its source root ID', () => {
    const host = document.createElement('article');
    const diagram = document.createElement('div');
    diagram.dataset.mapId = 'flow';
    diagram.dataset.mapKind = 'diagram';
    host.append(diagram);

    expect(mappedRootBlockElements(host, new Set(['flow']))).toEqual([diagram]);
  });

  it('does not expose an untrusted diagram ID without a source root', () => {
    const host = document.createElement('article');
    const diagram = document.createElement('div');
    diagram.dataset.mapId = 'untrusted';
    diagram.dataset.mapKind = 'diagram';
    host.append(diagram);

    expect(mappedRootBlockElements(host)).toEqual([]);
  });
});

describe('visual details-summary editing during IME composition', () => {
  const source = '<details>\n<summary>Title</summary>\n\nBody\n</details>\n';
  const sourceMap: SourceMap = {
    version: 1,
    sourceHash: 'sha256:ime',
    spans: [{ mapId: 'd', kind: 'details', sourceByteStart: 0, sourceByteEnd: source.length - 1, attrs: {} }],
  };

  function mount() {
    const host = document.createElement('article');
    host.innerHTML = '<details data-map-id="d" data-map-kind="details"><summary>Title</summary>Body</details>';
    document.body.append(host);
    const summary = host.querySelector('summary')!;
    const draftEdits: string[] = [];
    enableDetailsSummaryEditing(
      host,
      source,
      sourceMap,
      () => true,
      (_id, selection, _expected, replacement) => { draftEdits.push(replacement); return selection; },
      () => undefined,
    );
    return { host, summary, draftEdits };
  }

  it('lets Escape and Enter reach the IME instead of reverting or committing the edit', () => {
    const { host, summary, draftEdits } = mount();
    summary.focus();
    summary.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    summary.textContent = 'Titleにほ';
    summary.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText' }));

    const escapeKey = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true });
    summary.dispatchEvent(escapeKey);
    const enter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
    summary.dispatchEvent(enter);

    // The browser, not the editor, owns these keys while a composition is open.
    expect(escapeKey.defaultPrevented).toBe(false);
    expect(enter.defaultPrevented).toBe(false);
    expect(summary.textContent).toBe('Titleにほ');
    expect(document.activeElement).toBe(summary);
    expect(draftEdits).toEqual([]);

    summary.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    expect(draftEdits).toEqual(['Titleにほ']);
    host.remove();
  });

  it('still cancels with Escape and confirms with Enter outside a composition', () => {
    const { host, summary } = mount();
    summary.focus();
    summary.textContent = 'Changed';
    summary.dispatchEvent(new InputEvent('input', { bubbles: true }));
    const escapeKey = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    summary.dispatchEvent(escapeKey);
    expect(escapeKey.defaultPrevented).toBe(true);
    expect(summary.textContent).toBe('Title');
    host.remove();
  });
});
