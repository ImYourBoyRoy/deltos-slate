// ./scripts/lib/split-sample.mjs
/**
 * Synthetic Markdown used by the split-view gate (`scripts/split_browser.mjs`): every construct the
 * rendered and source panes have to agree on (headings, inline marks, nested and task lists, tables,
 * fenced code with long lines, blockquotes, images, links, footnotes, HTML comments, emoji), repeated
 * in numbered sections so both panes have to scroll. Rendered by the real Rust renderer through the
 * `frame_from_markdown_file` test, so the source map under test is the shipped one.
 */
export function splitSampleMarkdown({ sections = 30, crlf = false } = {}) {
  const lines = ['---', 'title: Split sample', 'tags: [split, mirror]', '---', '', '# Split sample', ''];
  for (let s = 1; s <= sections; s += 1) {
    lines.push(
      `## Section ${s}: parallel reading`,
      '',
      `Paragraph ${s}a has **bold ${s}**, _italic ${s}_, \`inline code ${s}\`, a [link ${s}](https://example.com/${s}) and an emoji 🎲 to keep UTF-16 and UTF-8 offsets honest. The quick brown fox jumps over the lazy dog, again and again, so that the line wraps in both panes.`,
      '',
      `Paragraph ${s}b is a second paragraph with a footnote reference[^${s}] and ~~strike ${s}~~ text.`,
      '',
      `- Item ${s}.1 with **mixed** marks`,
      `  - Nested ${s}.1.1`,
      `    - Deep ${s}.1.1.1`,
      `- [ ] Task ${s}.2 open`,
      `- [x] Task ${s}.3 done`,
      '',
      `1. Step ${s}.one`,
      `2. Step ${s}.two`,
      '',
      '| Name | Value | Notes |',
      '| --- | ---: | :---: |',
      `| alpha-${s} | ${s * 10} | first |`,
      `| beta-${s} | ${s * 20} | second |`,
      '',
      '```js',
      `const section${s} = { value: ${s}, label: "${'long code line '.repeat(8)}" };`,
      `console.log(section${s});`,
      '```',
      '',
      `> Quote ${s}: a block quote spanning one line.`,
      '',
      `<!-- comment ${s} -->`,
      '',
      `![Figure ${s}](figure-${s}.png)`,
      '',
      `[^${s}]: Footnote text ${s}.`,
      '',
    );
  }
  return lines.join(crlf ? '\r\n' : '\n');
}
