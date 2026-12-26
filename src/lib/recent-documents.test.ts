import { describe, expect, it } from 'vitest';
import {
  MAX_RECENT_DOCUMENTS,
  isPrivateImportPath,
  normalizeRecentDocumentPaths,
  recentDocumentDirectory,
  recentDocumentName,
  recentDocumentSummary,
  relocateRecentDocuments,
  removeRecentDocumentPath,
  rememberRecentDocument,
} from './recent-documents';
import { defined } from '../test-support';

describe('recent Markdown documents', () => {
  it('keeps only valid, unique paths in most-recent-first order', () => {
    expect(normalizeRecentDocumentPaths([
      ' C:\\Docs\\README.md ',
      'c:/docs/readme.md',
      42,
      '',
      'D:/notes/one.md',
    ])).toEqual(['C:\\Docs\\README.md', 'D:/notes/one.md']);
  });

  it('moves an opened path to the front and caps the history', () => {
    const paths = Array.from({ length: MAX_RECENT_DOCUMENTS }, (_, index) => `C:/docs/${index}.md`);
    expect(rememberRecentDocument(paths, defined(paths[3], 'fourth path'))).toEqual([
      defined(paths[3], 'fourth path'), ...paths.filter((_, index) => index !== 3),
    ]);
    expect(rememberRecentDocument(paths, 'C:/docs/new.md')).toHaveLength(MAX_RECENT_DOCUMENTS);
  });

  it('derives a readable name and directory for both Windows and POSIX paths', () => {
    expect(recentDocumentName('C:\\Docs\\README.md')).toBe('README.md');
    expect(recentDocumentDirectory('C:\\Docs\\README.md')).toBe('C:/Docs');
    expect(recentDocumentName('/home/roy/README.md')).toBe('README.md');
    expect(recentDocumentDirectory('/home/roy/README.md')).toBe('/home/roy');
  });

  it('removes one history entry without changing neighboring entries', () => {
    const paths = ['C:/Docs/README.md', 'C:/Docs/Plan.md', '/home/roy/notes.md'];
    expect(removeRecentDocumentPath(paths, 'c:\\docs\\readme.md')).toEqual([
      'C:/Docs/Plan.md',
      '/home/roy/notes.md',
    ]);
    expect(removeRecentDocumentPath(paths, '/missing.md')).toEqual(paths);
  });

  it('recognises private mobile import copies on every platform separator', () => {
    const id = '0123456789abcdef0123456789abcdef';
    expect(isPrivateImportPath(`/data/data/com.deltos.slate/imports/${id}/Notes.md`)).toBe(true);
    expect(isPrivateImportPath(`C:\\Users\\me\\AppData\\Local\\app\\imports\\${id}\\Notes.md`)).toBe(true);
    expect(isPrivateImportPath(`imports/${id}/Notes.md`)).toBe(true);
    expect(isPrivateImportPath(`/data/data/app/imports/${id}`)).toBe(false);
    expect(isPrivateImportPath(`/data/data/app/imports/${id}/sub/Notes.md`)).toBe(false);
    expect(isPrivateImportPath(`/data/data/app/imports/${id.toUpperCase()}/Notes.md`)).toBe(false);
    expect(isPrivateImportPath('/data/data/app/imports/abc/Notes.md')).toBe(false);
    expect(isPrivateImportPath(`/home/me/myimports/${id}/Notes.md`)).toBe(false);
    expect(isPrivateImportPath('C:/Docs/README.md')).toBe(false);
  });

  it('summarises recents without exposing a raw path', () => {
    const id = 'fedcba9876543210fedcba9876543210';
    expect(recentDocumentSummary(`/data/data/com.deltos.slate/imports/${id}/Trip plan.md`))
      .toEqual({ name: 'Trip plan', detail: 'Opened file' });
    expect(recentDocumentSummary(`/data/data/app/imports/${id}/Imported document.md`))
      .toEqual({ name: 'Imported document', detail: 'Opened file' });
    expect(recentDocumentSummary('C:\\Docs\\Project\\README.md', 0))
      .toEqual({ name: 'README', detail: 'Project' });
    expect(recentDocumentSummary('/home/roy/notes.final.md'))
      .toEqual({ name: 'notes.final', detail: 'roy' });
    expect(recentDocumentSummary('/notes.md')).toEqual({ name: 'notes', detail: '' });
    expect(recentDocumentSummary('C:/notes.md')).toEqual({ name: 'notes', detail: 'C:' });
    expect(recentDocumentSummary('README')).toEqual({ name: 'README', detail: '' });
    expect(recentDocumentSummary('.md')).toEqual({ name: '.md', detail: '' });
    // Literal percent signs in real file names are not URL-decoded.
    expect(recentDocumentSummary('/home/me/a%20b.md').name).toBe('a%20b');
  });
});

describe('relocateRecentDocuments', () => {
  const recent = ['/docs/a.slate', '/docs/plans/b.md', '/docs/plans-old/c.md'];
  it('follows a renamed file and everything in a moved folder', () => {
    expect(relocateRecentDocuments(recent, '/docs/a.slate', '/docs/z.slate')).toEqual(['/docs/z.slate', '/docs/plans/b.md', '/docs/plans-old/c.md']);
    expect(relocateRecentDocuments(recent, '/docs/plans', '/docs/new')).toEqual(['/docs/a.slate', '/docs/new/b.md', '/docs/plans-old/c.md']);
  });
  it('drops what was deleted', () => {
    expect(relocateRecentDocuments(recent, '/docs/plans', null)).toEqual(['/docs/a.slate', '/docs/plans-old/c.md']);
  });
});
