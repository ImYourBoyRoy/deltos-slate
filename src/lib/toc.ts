import type { EditResult, TextSelection } from './formatting';
import { createSlugger } from './github-slug';
import { markdownLineEnding } from './inserts';

export interface TocHeading {
  level: number;
  text: string;
  slug: string;
}

const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/;
const FENCE_START = /^ {0,3}(`{3,}|~{3,})/;
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const THEMATIC_BREAK = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;

/**
 * Read headings without treating heading-looking lines inside a fenced block
 * as document structure. Both ATX and setext headings are supported so the
 * generated TOC follows the Comrak heading map for ordinary Markdown.
 */
export function collectTocHeadings(source: string): TocHeading[] {
  const headings: Array<{ level: number; text: string }> = [];
  let fenceCharacter: '`' | '~' | undefined;
  let fenceLength = 0;
  const lines = source.split(/\r\n|\r|\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) break;
    const fence = FENCE_START.exec(line);
    if (fence && !fenceCharacter) {
      const marker = fence[1] ?? '';
      fenceCharacter = marker[0] as '`' | '~';
      fenceLength = marker.length;
      continue;
    }
    if (fenceCharacter && fence && fence[1]?.[0] === fenceCharacter && (fence[1]?.length ?? 0) >= fenceLength
      && new RegExp(`^ {0,3}${fenceCharacter}{${fenceLength},}[ \\t]*$`).test(line)) {
      fenceCharacter = undefined;
      fenceLength = 0;
      continue;
    }
    if (fenceCharacter) continue;

    const match = ATX_HEADING.exec(line);
    if (match) {
      const text = headingText(match[2] ?? '');
      if (text) headings.push({ level: (match[1] ?? '').length, text });
      continue;
    }

    const underline = SETEXT_UNDERLINE.exec(lines[index + 1] ?? '');
    if (!underline || !isSetextText(line)) continue;
    const text = headingText(line);
    if (text) {
      headings.push({ level: underline[1]?.[0] === '=' ? 1 : 2, text });
      index += 1;
    }
  }

  const slug = createSlugger();
  return headings.map((heading) => ({ ...heading, slug: slug(heading.text) }));
}

/** Build a GitHub-portable blockquote TOC using ordinary Markdown links. */
export function tableOfContentsMarkdown(source: string): string {
  const headings = collectTocHeadings(source);
  const lineEnding = markdownLineEnding(source);
  const lines = ['> **Table of Contents**', '>'];

  if (headings.length === 0) {
    lines.push('> _Add headings and they will appear here._');
  } else {
    const rootLevel = Math.min(...headings.map((heading) => heading.level));
    for (const heading of headings) {
      const indent = '  '.repeat(Math.max(0, heading.level - rootLevel));
      const label = heading.text.replaceAll('\\', '\\\\').replaceAll(']', '\\]');
      lines.push(`> ${indent}- [${label}](#${heading.slug})`);
    }
  }

  return lines.join(lineEnding);
}

/** Replace a slash token or caret with one bounded, source-preserving TOC. */
export function insertTableOfContents(source: string, selection: TextSelection): EditResult {
  const lineEnding = markdownLineEnding(source);
  const before = source.slice(0, selection.from);
  const after = source.slice(selection.to);
  const prefix = before && !/[\r\n]$/.test(before) ? `${lineEnding}${lineEnding}` : '';
  const suffix = after && !/^[\r\n]/.test(after) ? `${lineEnding}${lineEnding}` : '';
  const toc = tableOfContentsMarkdown(source);
  const replacement = `${prefix}${toc}${suffix}`;
  const next = `${before}${replacement}${after}`;
  const from = selection.from + prefix.length;
  return { source: next, selection: { from, to: from + toc.length } };
}

function headingText(value: string): string {
  return value
    .replace(/[ \t]+#+[ \t]*$/u, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/<[^>]+>/gu, '')
    .replace(/[*~`]/gu, '')
    // Emphasis underscores go; the one in `snake_case` is part of the anchor.
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

function isSetextText(line: string): boolean {
  const trimmed = line.trim();
  return Boolean(trimmed)
    && !ATX_HEADING.test(line)
    && !FENCE_START.test(line)
    && !THEMATIC_BREAK.test(line)
    && !/^(?:>|(?:[-+*]|\d+[.)])[ \t])/u.test(trimmed);
}
