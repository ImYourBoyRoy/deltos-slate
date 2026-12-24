import { describe, expect, it } from 'vitest';
import { createPace } from './cooperative';
import { analyzeMarkdown, analyzeMarkdownAsync, applyIssueFix, mergeFilesystemIssues, mergeLocalIssues } from './document-diagnostics';
import type { Issue } from './types';

const issue = (code: string): Issue => ({ code, severity: 'warning', title: code, detail: '' });
describe('filesystem diagnostics', () => {
  it('replaces stale filesystem results while preserving parser issues', () => {
    const parser = issue('profile.unsupported');
    expect(mergeFilesystemIssues([
      parser, issue('link.missing-target'), issue('path.absolute-local'),
    ], [issue('image.missing-target')])).toEqual([parser, issue('image.missing-target')]);
  });
  it('does not accumulate duplicate issues on repeated refresh', () => {
    const refreshed = [issue('github.asset-recommended')];
    expect(mergeFilesystemIssues(refreshed, refreshed)).toEqual(refreshed);
  });
});

describe('local Markdown diagnostics', () => {
  it('finds structural and accessibility problems without rewriting source', () => {
    const source = '# One\n\n# One\n\n![](image.png)\n\n[broken]()';
    const issues = analyzeMarkdown(source, 'github');
    expect(issues.map((item) => item.code)).toEqual([
      'markdown.heading-duplicate.3',
      'markdown.image-empty-alt.5',
      'markdown.link-empty-target.7',
    ]);
    expect(source).toContain('![](image.png)');
  });

  it('ignores Markdown-looking text inside fences and reports an unclosed fence', () => {
    const source = '```md\n# One\n\n![](/image.png)';
    const issues = analyzeMarkdown(source, 'github');
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('markdown.fence-unclosed.1');
  });

  it('replaces only prior local diagnostics when a new revision is analyzed', () => {
    const current = [issue('markdown.heading-duplicate.2'), issue('native.issue')];
    const refreshed = [issue('markdown.fence-unclosed.1')];
    expect(mergeLocalIssues(current, refreshed).map((item) => item.code)).toEqual([
      'native.issue', 'markdown.fence-unclosed.1',
    ]);
  });

  it('offers a revision-safe fix for an unclosed fence', () => {
    const source = '```ts\nconst value = 1;';
    const sourceMap = { version: 1, sourceHash: 'current', spans: [] };
    const issue = analyzeMarkdown(source, 'github', sourceMap)[0];
    expect(issue?.fix?.label).toBe('Close fence');
    const result = issue ? applyIssueFix(source, issue, 'current') : null;
    expect(result?.source).toBe('```ts\nconst value = 1;\n```');
    expect(result?.selection.from).toBe(result?.source.length);
    expect(issue && applyIssueFix(source, issue, 'stale')).toBeNull();
  });
});

describe('diagnostics on large documents', () => {
  it('caps the issue count without building the skipped issues', () => {
    // 5,000 duplicate headings: only the first 100 duplicates may cost a source-map lookup.
    const source = Array.from({ length: 5_000 }, () => '# Same\n\n').join('');
    const issues = analyzeMarkdown(source, 'github');
    expect(issues).toHaveLength(100);
    expect(issues[0]?.code).toBe('markdown.heading-duplicate.3');
    expect(issues[99]?.code).toBe('markdown.heading-duplicate.201');
  });

  it('keeps UTF-8 byte offsets and enclosing map ids exact for multibyte text', () => {
    const source = '# Ünïcode 🎉\n\n# Ünïcode 🎉\n';
    const encoder = new TextEncoder();
    const secondHeadingStart = encoder.encode('# Ünïcode 🎉\n\n').byteLength;
    const secondHeadingEnd = secondHeadingStart + encoder.encode('# Ünïcode 🎉').byteLength;
    const sourceMap = {
      version: 1,
      sourceHash: 'sha256:x',
      spans: [
        { mapId: 'doc', kind: 'document', sourceByteStart: 0, sourceByteEnd: encoder.encode(source).byteLength, attrs: {} },
        { mapId: 'h2', kind: 'heading', sourceByteStart: secondHeadingStart, sourceByteEnd: secondHeadingEnd, attrs: {} },
      ],
    };
    const [issue] = analyzeMarkdown(source, 'github', sourceMap);
    expect(issue?.sourceByteStart).toBe(secondHeadingStart);
    expect(issue?.sourceByteEnd).toBe(secondHeadingEnd);
    expect(issue?.mapId).toBe('h2');
  });
});

describe('time-sliced diagnostics', () => {
  const source = `${Array.from({ length: 4_000 }, (_, index) => `# Same\n\n![](a${index}.png)\n\n`).join('')}\`\`\`js\nopen\n`;

  it('returns exactly the synchronous issues and really yields on a large document', async () => {
    let tick = 0;
    let yields = 0;
    const pace = createPace({ now: () => { tick += 1; return tick; }, yieldToMain: async () => { yields += 1; }, inputPending: () => false }, 5);
    const expected = analyzeMarkdown(source, 'github');
    const sliced = await analyzeMarkdownAsync(source, 'github', undefined, pace, () => true);
    expect(sliced).toEqual(expected);
    expect(expected).toHaveLength(100);
    expect(yields).toBeGreaterThan(10);
  });

  it('stops scanning when the revision is superseded', async () => {
    let calls = 0;
    const pace = createPace({ now: () => { calls += 1; return 1_000 * calls; }, yieldToMain: async () => undefined, inputPending: () => false }, 5);
    expect(await analyzeMarkdownAsync(source, 'github', undefined, pace, () => false)).toBeUndefined();
  });
});
