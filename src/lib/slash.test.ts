import { describe, expect, it } from 'vitest';
import { filterSlashCommands, insertSlashCommand, slashCommandAvailable, slashCommandNeedsDialog, sourceTextIsInsideFence } from './slash';
import { defined } from '../test-support';

describe('slash commands', () => {
  it('filters by label, description, and keywords', () => {
    expect(filterSlashCommands('table').map((command) => command.id)).toEqual(['table', 'table-of-contents']);
    expect(filterSlashCommands('todo').map((command) => command.id)).toEqual(['task-list']);
  });

  it('keeps profile-specific syntax out of the strict menu', () => {
    expect(filterSlashCommands('', 'commonmarkStrict').map((command) => command.id))
      .not.toEqual(expect.arrayContaining(['table', 'task-list', 'alert', 'details', 'math', 'footnote', 'mermaid', 'graphviz']));
    expect(slashCommandAvailable('table', 'github')).toBe(true);
    expect(slashCommandAvailable('math', 'github')).toBe(true);
    expect(slashCommandAvailable('footnote', 'github')).toBe(true);
    expect(slashCommandAvailable('math', 'extended')).toBe(true);
    expect(slashCommandAvailable('mermaid', 'commonmarkStrict')).toBe(false);
    expect(slashCommandAvailable('graphviz', 'github')).toBe(false);
    expect(slashCommandAvailable('graphviz', 'extended')).toBe(true);
    expect(slashCommandAvailable('bold', 'commonmarkStrict')).toBe(true);
    expect(slashCommandAvailable('strikethrough', 'commonmarkStrict')).toBe(false);
    expect(slashCommandAvailable('underline', 'extended')).toBe(true);
  });

  it('offers the complete supported rendered insertion surface in the extended profile', () => {
    const available = filterSlashCommands('', 'extended').map((command) => command.id);
    expect(available).toEqual(expect.arrayContaining([
      'heading-1', 'heading-6', 'bullet-list', 'numbered-list', 'task-list',
      'table', 'fence', 'image', 'link', 'rule', 'quote', 'alert', 'details',
      'mermaid', 'graphviz', 'math', 'footnote', 'table-of-contents',
      'bold', 'italic', 'strikethrough', 'inline-code', 'underline', 'subscript', 'superscript',
    ]));
  });

  it('inserts a table through a source-range replacement', () => {
    const result = insertSlashCommand('Before\n\nAfter', { from: 8, to: 8 }, 'table');
    expect(result?.source).toContain('| Column 1 | Column 2 |');
    expect(result?.source.startsWith('Before\n\n')).toBe(true);
    expect(result?.source.endsWith('\nAfter')).toBe(true);
  });

  it('provides safe defaults for simple blocks and dialogs for user data', () => {
    expect(insertSlashCommand('', { from: 0, to: 0 }, 'alert')?.source).toBe('> [!NOTE]\n> ');
    expect(insertSlashCommand('', { from: 0, to: 0 }, 'details')?.source).toContain('<summary>Details</summary>');
    expect(slashCommandNeedsDialog('link')).toBe(true);
    expect(slashCommandNeedsDialog('image')).toBe(true);
    expect(slashCommandNeedsDialog('table')).toBe(false);
  });

  it('uses the existing source-preserving format helpers for inline slash inserts', () => {
    expect(insertSlashCommand('', { from: 0, to: 0 }, 'bold')).toEqual({
      source: '**text**',
      selection: { from: 2, to: 6 },
    });
    expect(insertSlashCommand('', { from: 0, to: 0 }, 'inline-code')?.source).toBe('`text`');
    expect(insertSlashCommand('keep', { from: 0, to: 4 }, 'italic')?.source).toBe('*keep*');
  });

  it('does not offer slash commands from inside fenced source', () => {
    expect(sourceTextIsInsideFence('Before\n```ts\n/')).toBe(true);
    expect(sourceTextIsInsideFence('Before\n```ts\n```not-a-close\n/')).toBe(true);
    expect(sourceTextIsInsideFence('Before\n```ts\ncode\n```\n/')).toBe(false);
    expect(sourceTextIsInsideFence('Before\n~~~\ncode\n~~~\n/')).toBe(false);
  });

  it('does not treat a line of inline code starting with backticks as an opening fence', () => {
    // CommonMark forbids backticks in a backtick fence's info string.
    expect(sourceTextIsInsideFence('```inline``` text\n/')).toBe(false);
    expect(sourceTextIsInsideFence('~~~a`b\n/')).toBe(true);
    expect(sourceTextIsInsideFence('```ts x\n/')).toBe(true);
  });

  it('matches the line-splitting reference for every prefix without copying the prefix', () => {
    const reference = (prefix: string): boolean => {
      let fenceCharacter: string | undefined;
      let fenceLength = 0;
      for (const line of prefix.split(/\r\n|\r|\n/)) {
        const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (!marker) continue;
        const fence = defined(marker[1], 'fence marker');
        const info = defined(marker[2], 'fence info');
        const character = fence[0];
        if (!fenceCharacter) {
          fenceCharacter = character;
          fenceLength = fence.length;
        } else if (character === fenceCharacter && fence.length >= fenceLength && /^[ \t]*$/.test(info)) {
          fenceCharacter = undefined;
          fenceLength = 0;
        }
      }
      return Boolean(fenceCharacter);
    };
    const pieces = ['```ts', '```', '~~~', '````', '  ```', 'text', '/', '', '~~~ x', '```  '];
    const separators = ['\n', '\r\n', '\r'];
    let seed = 11;
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let round = 0; round < 80; round += 1) {
      let source = '';
      const count = Math.floor(next() * 9);
      for (let line = 0; line < count; line += 1) {
        source += defined(pieces[Math.floor(next() * pieces.length)], 'fence piece')
          + defined(separators[Math.floor(next() * separators.length)], 'line separator');
      }
      for (let end = 0; end <= source.length; end += 1) {
        expect(sourceTextIsInsideFence(source, end), JSON.stringify(source.slice(0, end))).toBe(reference(source.slice(0, end)));
      }
    }
  });
});
