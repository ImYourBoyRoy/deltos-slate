import { describe, expect, it } from 'vitest';
import {
  applyTabRenderCompletion,
  applyTabSourceUpdate,
  applyTabRenderedSnapshot,
  openTabRevision,
  tabDirtyAfterSourceChange,
} from './document-tab-revision';
import type { SourceMap } from './types';

const map: SourceMap = {
  version: 1,
  sourceHash: 'sha256:rendered',
  spans: [{ mapId: 'p', kind: 'paragraph', sourceByteStart: 0, sourceByteEnd: 4, attrs: {} }],
};

const baseTab = {
  source: 'Body',
  savedSource: 'Body',
  renderedSource: 'Body',
  contentRevision: 2,
  renderedRevision: 2,
  sourceMap: map,
};

describe('document tab revision transitions', () => {
  it('initializes revision fields from an opened document', () => {
    expect(openTabRevision({ source: 'Body', sourceMap: map })).toEqual({
      renderedSource: 'Body',
      contentRevision: 0,
      renderedRevision: 0,
    });
  });

  it('invalidates the map when a source edit arrives', () => {
    const next = applyTabSourceUpdate(baseTab, 'Body typed');
    expect(next.contentRevision).toBe(3);
    expect(next.sourceMap.version).toBe(0);
    expect(next.renderedRevision).toBe(2);
    expect(tabDirtyAfterSourceChange(baseTab, 'Body typed')).toBe(true);
  });

  it('syncs rendered revision when an edit returns to the rendered source', () => {
    const next = applyTabSourceUpdate(
      { ...baseTab, contentRevision: 4, renderedRevision: 2, source: 'Body typed' },
      'Body',
      { preserveRenderedMap: true },
    );
    expect(next.renderedRevision).toBe(5);
  });

  it('completes a render', () => {
    const rendered = {
      html: '<p>Body typed</p>',
      headings: [],
      links: [],
      issues: [],
      sourceMap: { ...map, sourceHash: 'sha256:typed' },
    };
    const next = applyTabRenderCompletion(
      { ...baseTab, source: 'Body typed' },
      rendered,
      'Body typed',
    );
    expect(next.renderedRevision).toBe(2);
    expect(next.renderedSource).toBe('Body typed');
    expect(next.html).toBe('<p>Body typed</p>');
  });

  it('restores a cached snapshot during undo', () => {
    const snapshot = {
      source: 'Body',
      html: '<p>Body</p>',
      headings: [],
      links: [],
      issues: [],
      sourceMap: map,
    };
    const next = applyTabRenderedSnapshot(
      { ...baseTab, source: 'Body typed', contentRevision: 5 },
      snapshot,
    );
    expect(next.source).toBe('Body');
    expect(next.renderedSource).toBe('Body');
    expect(next.renderedRevision).toBe(5);
  });
});
