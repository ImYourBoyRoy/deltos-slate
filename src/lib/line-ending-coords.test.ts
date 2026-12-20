// ./src/lib/line-ending-coords.test.ts
import { describe, expect, it } from 'vitest';
import {
  editorOffsetToSourceOffset,
  editorSelectionToSourceSelection,
  sourceOffsetToEditorOffset,
  sourceSelectionToEditorSelection,
} from './line-ending-coords';

describe('line ending coordinate mapping', () => {
  it('collapses CRLF pairs when mapping source offsets into the editor', () => {
    const source = '## Features\r\n\r\n- **Rendered**';
    const featuresAt = source.indexOf('## Features');
    const listAt = source.indexOf('- **Rendered**');
    expect(sourceOffsetToEditorOffset(source, featuresAt, 'CRLF')).toBe(featuresAt);
    // Two CRLF pairs between heading and list remove two CR code units.
    expect(sourceOffsetToEditorOffset(source, listAt, 'CRLF')).toBe(listAt - 2);
    expect(editorOffsetToSourceOffset(source, listAt - 2, 'CRLF')).toBe(listAt);
  });

  it('round-trips selections used for rendered→source sync on CRLF files', () => {
    const source = 'α\r\n## Features\r\n\r\n- item\r\n';
    const from = source.indexOf('## Features');
    const to = from + '## Features'.length;
    const editor = sourceSelectionToEditorSelection(source, { from, to }, 'CRLF');
    expect(editor).toEqual({ from: from - 1, to: to - 1 });
    expect(editorSelectionToSourceSelection(source, editor, 'CRLF')).toEqual({ from, to });
  });

  it('leaves LF and CR documents unchanged for offsets', () => {
    const lf = 'a\nb\nc';
    const cr = 'a\rb\rc';
    expect(sourceOffsetToEditorOffset(lf, 3, 'LF')).toBe(3);
    expect(editorOffsetToSourceOffset(lf, 3, 'LF')).toBe(3);
    expect(sourceOffsetToEditorOffset(cr, 3, 'CR')).toBe(3);
    expect(editorOffsetToSourceOffset(cr, 3, 'CR')).toBe(3);
  });

  it('maps README-like UTF-8 + CRLF drift so Features is not shifted into the list', () => {
    // Multi-byte text before the heading creates byte≠UTF-16 drift; CRLF then
    // creates source≠editor drift. Both must stay independent.
    const source = `${'café — '.repeat(8)}## Features\r\n\r\n- **Rendered, Source, and Split** views\r\n`;
    const featuresAt = source.indexOf('## Features');
    const listAt = source.indexOf('- **Rendered');
    const editorFeatures = sourceOffsetToEditorOffset(source, featuresAt, 'CRLF');
    const editorList = sourceOffsetToEditorOffset(source, listAt, 'CRLF');
    const crsBeforeFeatures = (source.slice(0, featuresAt).match(/\r\n/g) ?? []).length;
    expect(editorFeatures).toBe(featuresAt - crsBeforeFeatures);
    expect(editorList).toBeGreaterThan(editorFeatures);
    // Selecting the heading in source space must not land on the list in editor space.
    const editorHeading = sourceSelectionToEditorSelection(
      source,
      { from: featuresAt, to: featuresAt + '## Features'.length },
      'CRLF',
    );
    expect(editorHeading.to).toBeLessThanOrEqual(editorList);
    expect(source.slice(
      editorOffsetToSourceOffset(source, editorHeading.from, 'CRLF'),
      editorOffsetToSourceOffset(source, editorHeading.to, 'CRLF'),
    )).toBe('## Features');
  });
});

/** The original O(n) walks, kept as the oracle for the indexed implementation. */
function referenceSourceToEditor(source: string, sourceOffset: number): number {
  const target = Math.min(source.length, Math.max(0, Math.floor(sourceOffset)));
  let editorOffset = 0;
  for (let index = 0; index < target; index += 1) {
    if (source[index] === '\r' && source[index + 1] === '\n') {
      if (index + 1 === target) return editorOffset;
      continue;
    }
    editorOffset += 1;
  }
  return editorOffset;
}

function referenceEditorToSource(source: string, editorOffset: number): number {
  const target = Math.max(0, editorOffset);
  let editor = 0;
  let index = 0;
  while (index < source.length && editor < target) {
    if (source[index] === '\r' && source[index + 1] === '\n') {
      editor += 1;
      index += 2;
      continue;
    }
    editor += 1;
    index += 1;
  }
  return index;
}

describe('indexed CRLF coordinate mapping', () => {
  it('matches the linear reference for every offset of mixed-separator sources', () => {
    const alphabet = ['a', 'b', '\r\n', '\r', '\n', 'é', '\r\n'];
    let seed = 7;
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let round = 0; round < 60; round += 1) {
      let source = '';
      const length = Math.floor(next() * 30);
      for (let part = 0; part < length; part += 1) source += alphabet[Math.floor(next() * alphabet.length)];
      for (let offset = -1; offset <= source.length + 2; offset += 1) {
        expect(sourceOffsetToEditorOffset(source, offset, 'CRLF')).toBe(referenceSourceToEditor(source, offset));
        expect(editorOffsetToSourceOffset(source, offset, 'CRLF')).toBe(referenceEditorToSource(source, offset));
      }
    }
  });

  it('serves a large find-highlight batch from one index', () => {
    const source = 'line\r\n'.repeat(20_000);
    const started = performance.now();
    for (let match = 0; match < 5_000; match += 1) {
      const from = match * 12;
      sourceSelectionToEditorSelection(source, { from, to: from + 4 }, 'CRLF');
    }
    // Linear scans here would cost ~5000 x 2 x 120k character steps.
    expect(performance.now() - started).toBeLessThan(500);
  });
});
