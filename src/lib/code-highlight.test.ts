import { describe, expect, it } from 'vitest';
import { highlightSpans, languageFor } from './code-highlight';

describe('rendered code highlighting', () => {
  it('classifies tokens without changing the text', async () => {
    const source = 'const answer = 42; // note';
    const spans = await highlightSpans('ts', source);
    const text = (name: string) => spans.filter((span) => span.name === name).map((span) => source.slice(span.from, span.to));
    expect(text('keyword')).toContain('const');
    expect(text('literal')).toContain('42');
    expect(text('meta')).toContain('// note');
  });

  it('marks added and removed lines of a diff', async () => {
    const names = (await highlightSpans('diff', '-old\n+new\n')).map((span) => span.name);
    expect(names).toEqual(['deleted', 'inserted']);
  });

  it('knows the fence names people type and leaves plain text plain', async () => {
    for (const name of ['rust', 'py', 'console', 'jsonc', 'PowerShell', 'dockerfile', 'yml', 'c++']) {
      expect(languageFor(name), name).not.toBeNull();
    }
    expect(languageFor('text')).toBeNull();
    expect(await highlightSpans('no-such-language', 'x')).toEqual([]);
  });
});
