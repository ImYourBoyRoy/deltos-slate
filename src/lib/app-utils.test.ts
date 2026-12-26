import { describe, expect, it } from 'vitest';
import { escapeHtml, isMarkdownPath, isUntitledDocumentId, joinDocumentPath, openWithFailureMessage, freeName, nameFromText, untitledFileName } from './app-utils';

describe('open-with failure message', () => {
  it('shows the native message on one bounded line', () => {
    expect(openWithFailureMessage('Could not import\nnotes.md: file is too large')).toBe('Could not import notes.md: file is too large');
    expect(openWithFailureMessage('x'.repeat(500))).toHaveLength(200);
  });

  it('falls back to a generic message for empty or non-string payloads', () => {
    for (const payload of ['', '   ', null, undefined, 42, { message: 'no' }]) {
      expect(openWithFailureMessage(payload)).toBe('The shared document could not be opened');
    }
  });
});

describe('application path and export helpers', () => {
  it('recognizes every registered Markdown file association case-insensitively', () => {
    expect(isMarkdownPath('notes/README.MD')).toBe(true);
    expect(isMarkdownPath('notes/plan.mdown')).toBe(true);
    expect(isMarkdownPath('notes/plan.mkdown')).toBe(true);
    expect(isMarkdownPath('notes/plan.txt')).toBe(false);
  });

  it('joins document links with the source path separator', () => {
    expect(joinDocumentPath('C:\\docs\\', 'guide/intro.md')).toBe('C:\\docs\\guide\\intro.md');
    expect(joinDocumentPath('/docs/', 'guide\\intro.md')).toBe('/docs/guide/intro.md');
  });

  it('escapes exported HTML titles', () => {
    expect(escapeHtml('A <note> & "draft"')).toBe('A &lt;note&gt; &amp; &quot;draft&quot;');
  });

  it('recognizes untitled in-memory document ids', () => {
    expect(isUntitledDocumentId('untitled:4b2f8f2e-1c2d-4f5a-9b8a-123456789abc')).toBe(true);
    expect(isUntitledDocumentId('stable-id-from-path')).toBe(false);
  });

  it('suggests a file name from the title of a new document', () => {
    expect(untitledFileName('Q3: plan / budget')).toBe('Q3 plan budget');
    expect(untitledFileName('Notes...')).toBe('Notes');
    expect(untitledFileName(' ?? ')).toBe('Untitled');
  });
});

it('names a document after its heading or first words', () => {
  expect(nameFromText('---\ntitle: x\n---\nIntro\n\n## Q3: *plan* / budget\n')).toBe('Q3 plan budget');
  expect(nameFromText('\n- [ ] Call [Sam](tel:1) today\n')).toBe('Call Sam today');
  expect(nameFromText('\n---\n')).toBe('');
  expect(nameFromText(`${'word '.repeat(30)}`).length).toBeLessThanOrEqual(60);
  expect(freeName('Trip', ['trip', 'Trip 2'])).toBe('Trip 3');
});
