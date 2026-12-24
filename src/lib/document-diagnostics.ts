import { runSteps, runStepsSliced, type Pace, type Steps } from './cooperative';
import { spanTableFor } from './span-table';
import type { Issue, IssueFix, MarkdownProfile, SourceMap } from './types';

// Native filesystem codes plus the generic warning they refine.
const filesystemCodes = new Set([
  'path.absolute-local', 'path.root-relative-unresolved',
  'path.outside-workspace-root', 'path.outside-document-root',
  'image.missing-target', 'link.missing-target',
  'github.asset-recommended', 'github.asset-large', 'github.asset-too-large',
  'app.asset-import-limit',
]);

const localDiagnosticPrefix = 'markdown.';
const encoder = new TextEncoder();
const MAX_LOCAL_ISSUES = 100;

function slugForHeading(text: string): string {
  return text
    .replace(/<[^>]+>/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-') || 'section';
}

/**
 * UTF-16 offset -> UTF-8 byte offset for mostly ascending queries: encodes only
 * the text since the previous query instead of the whole prefix each time.
 */
class ByteOffsets {
  #index = 0;
  #bytes = 0;
  constructor(private readonly source: string) {}

  at(offset: number): number {
    if (offset < this.#index) {
      this.#index = 0;
      this.#bytes = 0;
    }
    // Never split a surrogate pair: back up to the pair's first unit.
    let end = Math.min(offset, this.source.length);
    const unit = this.source.charCodeAt(end - 1);
    if (end > this.#index && unit >= 0xd800 && unit <= 0xdbff) end -= 1;
    if (end > this.#index) {
      this.#bytes += encoder.encode(this.source.slice(this.#index, end)).byteLength;
      this.#index = end;
    }
    if (offset > this.#index) {
      return this.#bytes + encoder.encode(this.source.slice(this.#index, offset)).byteLength;
    }
    return this.#bytes;
  }
}

/** The smallest mapped span containing the byte range; no span objects are built. */
function mapIdForByteRange(sourceMap: SourceMap | undefined, start: number, end: number): string | undefined {
  if (!sourceMap || sourceMap.version !== 1) return undefined;
  const table = spanTableFor(sourceMap);
  let best = -1;
  let bestLength = Number.POSITIVE_INFINITY;
  for (let index = 0; index < table.length; index += 1) {
    if (table.startAt(index) > start) continue;
    if (table.endAt(index) < end) continue;
    const length = table.endAt(index) - table.startAt(index);
    if (length < bestLength) {
      best = index;
      bestLength = length;
    }
  }
  return best < 0 ? undefined : table.idAt(best);
}

interface IssueContext {
  source: string;
  sourceMap: SourceMap | undefined;
  bytes: ByteOffsets;
}

function issueFor(
  context: IssueContext,
  line: number,
  code: string,
  severity: 'error' | 'warning' | 'info',
  title: string,
  detail: string,
  from: number,
  to: number,
  fix?: IssueFix,
): Issue {
  const { source, sourceMap, bytes } = context;
  const start = bytes.at(from);
  const end = bytes.at(Math.max(from + 1, to));
  return {
    code: `${localDiagnosticPrefix}${code}.${line}`,
    severity,
    scope: 'general',
    title,
    detail: `Line ${line}: ${detail}`,
    mapId: mapIdForByteRange(sourceMap, start, end),
    sourceByteStart: start,
    sourceByteEnd: bytes.at(Math.max(from, to)),
    fix: fix && sourceMap?.sourceHash ? { ...fix, sourceHash: sourceMap.sourceHash } : fix,
  };
}

/** Lazily yields each source line; a document-sized line array is never built. */
function* sourceLines(source: string): Generator<{ text: string; from: number; to: number }> {
  let from = 0;
  for (const match of source.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    const full = match[0];
    if (!full && from >= source.length) break;
    const text = full.replace(/\r\n|\r|\n$/, '');
    yield { text, from, to: from + text.length };
    from += full.length;
    if (!full.length) break;
  }
}

/** Lines scanned between cooperative yield points. */
const LINES_PER_STEP = 128;

type IssueArgs = Parameters<typeof issueFor> extends [IssueContext, ...infer Rest] ? Rest : never;

/**
 * Fast, local Markdown diagnostics that never rewrite or normalize source, as a
 * cooperative computation (see cooperative.ts): the line scan yields every
 * LINES_PER_STEP lines and each reported issue (which costs a source-map
 * lookup) is built in its own step.
 */
export function* analyzeMarkdownSteps(source: string, _profile: MarkdownProfile, sourceMap?: SourceMap): Steps<Issue[]> {
  const pending: IssueArgs[] = [];
  const headings = new Set<string>();
  const references = new Set<string>();
  let openFence: { character: '`' | '~'; length: number; from: number } | undefined;
  const context: IssueContext = { source, sourceMap, bytes: new ByteOffsets(source) };
  // Diagnostics past the cap are never built: each one costs a source-map lookup.
  const add = (...args: IssueArgs) => {
    if (pending.length < MAX_LOCAL_ISSUES) pending.push(args);
  };

  let lineIndex = -1;
  for (const line of sourceLines(source)) {
    lineIndex += 1;
    if (lineIndex > 0 && lineIndex % LINES_PER_STEP === 0) yield;
    const lineNo = lineIndex + 1;
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.text);
    if (fence) {
      const [, fenceRun = '', fenceInfo = ''] = fence;
      const character = fenceRun[0] as '`' | '~';
      if (!openFence) {
        openFence = { character, length: fenceRun.length, from: line.from };
      } else if (character === openFence.character
        && fenceRun.length >= openFence.length
        && /^[ \t]*$/.test(fenceInfo)) {
        openFence = undefined;
      }
      continue;
    }
    if (openFence) continue;

    const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line.text);
    if (heading) {
      const slug = slugForHeading(heading[2] ?? '');
      if (headings.has(slug)) {
        add(lineNo, 'heading-duplicate', 'warning', 'Duplicate heading anchor', `“${slug}” is already used; links may resolve to the wrong section.`, line.from, line.to);
      }
      headings.add(slug);
    }

    const reference = /^ {0,3}\[([^\]\r\n]+)\]:/.exec(line.text);
    if (reference) {
      const referenceLabel = (reference[1] ?? '').trim();
      const label = referenceLabel.toLowerCase();
      if (references.has(label)) {
        add(lineNo, 'reference-duplicate', 'warning', 'Duplicate reference definition', `The reference label “${referenceLabel}” is defined more than once.`, line.from, line.to);
      }
      references.add(label);
    }

    if (/!\[\]\(\s*[^)]+\)/.test(line.text) || /<img\b[^>]*\balt\s*=\s*["']\s*["']/i.test(line.text)) {
      add(lineNo, 'image-empty-alt', 'warning', 'Image needs alternative text', 'Add a concise alt description, or use an empty alt only when the image is purely decorative.', line.from, line.to);
    }
    if (/\[[^\]\r\n]+\]\(\s*\)/.test(line.text)) {
      add(lineNo, 'link-empty-target', 'error', 'Link has no destination', 'Add a document-relative path, heading anchor, or approved URL before publishing.', line.from, line.to);
    }
    if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(line.text)) {
      add(lineNo, 'raw-event-handler', 'warning', 'Inline event handler is not portable', 'Move behavior out of Markdown; sanitized renderers commonly remove inline event handlers.', line.from, line.to);
    }
  }

  if (openFence) {
    const lineEnding = source.includes('\r\n') ? '\r\n' : source.includes('\r') ? '\r' : '\n';
    const closingFence = `${source.endsWith('\n') || source.endsWith('\r') ? '' : lineEnding}${openFence.character.repeat(openFence.length)}`;
    add(
      source.slice(0, openFence.from).split(/\r\n|\r|\n/).length,
      'fence-unclosed',
      'error',
      'Code fence is not closed',
      'Add a matching closing fence so the rest of the document is not treated as code.',
      openFence.from,
      Math.min(source.length, openFence.from + openFence.length),
      {
        label: 'Close fence',
        from: source.length,
        to: source.length,
        replacement: closingFence,
        expected: '',
      },
    );
  }
  const issues: Issue[] = [];
  for (const args of pending) {
    issues.push(issueFor(context, ...args));
    yield;
  }
  return issues;
}

export function analyzeMarkdown(source: string, profile: MarkdownProfile, sourceMap?: SourceMap): Issue[] {
  return runSteps(analyzeMarkdownSteps(source, profile, sourceMap));
}

/** Time-sliced analysis; `undefined` when `isCurrent()` turned false while yielding. */
export function analyzeMarkdownAsync(
  source: string,
  profile: MarkdownProfile,
  sourceMap: SourceMap | undefined,
  pace: Pace,
  isCurrent: () => boolean,
): Promise<Issue[] | undefined> {
  return runStepsSliced(analyzeMarkdownSteps(source, profile, sourceMap), pace, isCurrent);
}

/** Apply a diagnostic fix only while its expected source range is still current. */
export function applyIssueFix(source: string, issue: Issue, currentSourceHash?: string): { source: string; selection: { from: number; to: number } } | null {
  const fix = issue.fix;
  if (!fix || !Number.isInteger(fix.from) || !Number.isInteger(fix.to)
    || fix.from < 0 || fix.to < fix.from || fix.to > source.length
    || (fix.sourceHash !== undefined && fix.sourceHash !== currentSourceHash)
    || source.slice(fix.from, fix.to) !== fix.expected) return null;
  const nextSource = `${source.slice(0, fix.from)}${fix.replacement}${source.slice(fix.to)}`;
  const cursor = fix.from + fix.replacement.length;
  return { source: nextSource, selection: { from: cursor, to: cursor } };
}

export function mergeLocalIssues(current: readonly Issue[], refreshed: readonly Issue[]): Issue[] {
  return [...current.filter((issue) => !issue.code?.startsWith(localDiagnosticPrefix)), ...refreshed];
}

export function mergeFilesystemIssues(current: readonly Issue[], refreshed: readonly Issue[]): Issue[] {
  return [...current.filter((issue) => !filesystemCodes.has(issue.code ?? '')), ...refreshed];
}
