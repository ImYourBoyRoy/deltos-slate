import { describe, expect, it } from 'vitest';
import { dropPromptFor, IDLE_DRAG, parseDragState } from './drop-state';

const drag = (over: Partial<typeof IDLE_DRAG>) => ({ ...IDLE_DRAG, active: true, ...over });

describe('dropPromptFor', () => {
  it('stays quiet when no drag is active', () => {
    expect(dropPromptFor(IDLE_DRAG)).toBeNull();
    expect(dropPromptFor({ ...IDLE_DRAG, documents: 2 })).toBeNull();
  });

  it('invites a drop for Markdown files and says how many', () => {
    expect(dropPromptFor(drag({ documents: 1 }))).toMatchObject({ title: 'Drop to open', detail: '1 Markdown file', tone: 'accept' });
    expect(dropPromptFor(drag({ documents: 3 }))?.detail).toBe('3 Markdown files');
  });

  it('describes a folder as a workspace', () => {
    expect(dropPromptFor(drag({ folders: 1 }))).toMatchObject({ icon: 'folder', detail: 'Folder opens as a workspace' });
    expect(dropPromptFor(drag({ folders: 1, documents: 2 }))?.detail).toBe('Folder opens as a workspace · 2 Markdown files');
  });

  it('leaves image-only drags to the editor and rejects unsupported files', () => {
    expect(dropPromptFor(drag({ images: 2 }))).toBeNull();
    expect(dropPromptFor(drag({ unsupported: 1 }))).toMatchObject({ tone: 'reject' });
    expect(dropPromptFor(drag({ images: 1, unsupported: 1 }))).toBeNull();
  });
});

describe('parseDragState', () => {
  it('reads a native payload and ignores junk', () => {
    expect(parseDragState({ active: true, documents: 2, folders: 0, images: 1, unsupported: 0 })).toEqual({ active: true, documents: 2, folders: 0, images: 1, unsupported: 0 });
    expect(parseDragState({ active: true, documents: -3, folders: 'x' })).toEqual({ active: true, documents: 0, folders: 0, images: 0, unsupported: 0 });
    expect(parseDragState(null)).toEqual(IDLE_DRAG);
    expect(parseDragState('enter')).toEqual(IDLE_DRAG);
  });
});
