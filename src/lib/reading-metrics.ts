/**
 * Reading-time estimate from Markdown source.
 *
 * Words are counted for space-separated scripts and characters for Han, Kana
 * and Hangul (which have no word spaces), each at its own typical silent
 * reading rate. Code is read slower than prose; images take a moment each.
 * The result is an estimate for the UI only and never touches the source.
 */

import { runSteps, type Steps } from './cooperative';

export interface ReadingMetrics {
  /** Space-separated words in prose. */
  words: number;
  /** Han / Kana / Hangul characters in prose. */
  cjkCharacters: number;
  /** Words inside code blocks. */
  codeWords: number;
  images: number;
  /** Whole minutes, never below 1 for a non-empty document. */
  minutes: number;
}

const WORDS_PER_MINUTE = 230;
const CJK_PER_MINUTE = 420;
const CODE_WORDS_PER_MINUTE = 90;
const SECONDS_PER_IMAGE = 8;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu;
const FENCE = /(^|\n) {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\2[`~]*[ \t]*(?=\n|$)|$)/g;

function countMatches(text: string, pattern: RegExp): number {
  let count = 0;
  for (const _match of text.matchAll(pattern)) count += 1;
  return count;
}

/** Count words in a chunk, treating each CJK character as one unit instead of part of a word. */
function split(text: string): { words: number; cjk: number } {
  const cjk = countMatches(text, CJK);
  const withoutCjk = cjk ? text.replace(CJK, ' ') : text;
  return { words: countMatches(withoutCjk, WORD), cjk };
}

interface Counts {
  words: number;
  cjk: number;
  codeWords: number;
  images: number;
}

/** Counts for one run of Markdown whose code fences are all closed (or that ends the document). */
function countSegment(text: string): Counts {
  let codeWords = 0;
  text = text.replace(FENCE, (block) => {
    codeWords += split(block.replace(/^\n? {0,3}[`~]+[^\n]*\n?/, '')).words;
    return '\n';
  });
  const images = countMatches(text, /!\[[^\]]*\]\([^)]*\)|<img\b/gi);
  const prose = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>\n]+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ');
  const { words, cjk } = split(prose);
  return { words, cjk, codeWords, images };
}

function summarize({ words, cjk, codeWords, images }: Counts): ReadingMetrics {
  const minutes = words / WORDS_PER_MINUTE
    + cjk / CJK_PER_MINUTE
    + codeWords / CODE_WORDS_PER_MINUTE
    + (images * SECONDS_PER_IMAGE) / 60;
  const nonEmpty = words + cjk + codeWords + images > 0;
  return { words, cjkCharacters: cjk, codeWords, images, minutes: nonEmpty ? Math.max(1, Math.round(minutes)) : 0 };
}

/** Segment size the cooperative form works through between yields. */
const SEGMENT_CHARS = 16 * 1024;
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Cooperative form of `readingMetrics`: the source is cut into segments at line
 * boundaries outside code fences (so every fence stays whole), and each segment
 * is counted between yields. A one-megabyte document is a dozen short tasks
 * instead of one long one; the result matches the single pass up to links or
 * tags that span a segment boundary.
 */
export function* readingMetricsSteps(source: string): Steps<ReadingMetrics> {
  const text = source.replace(/^\uFEFF/, '').replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '');
  const total: Counts = { words: 0, cjk: 0, codeWords: 0, images: 0 };
  const add = (counts: Counts) => {
    total.words += counts.words;
    total.cjk += counts.cjk;
    total.codeWords += counts.codeWords;
    total.images += counts.images;
  };
  if (text.length <= SEGMENT_CHARS * 1.5) {
    add(countSegment(text));
    return summarize(total);
  }
  let start = 0;
  let cursor = 0;
  let fence: string | null = null;
  while (cursor < text.length) {
    let end = text.indexOf('\n', cursor);
    end = end < 0 ? text.length : end + 1;
    const line = text.slice(cursor, end);
    const marker = FENCE_LINE.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker.trim()) fence = null;
    }
    cursor = end;
    if (fence === null && cursor - start >= SEGMENT_CHARS) {
      add(countSegment(text.slice(start, cursor)));
      start = cursor;
      yield;
    }
  }
  if (start < text.length) add(countSegment(text.slice(start)));
  return summarize(total);
}

export function readingMetrics(source: string): ReadingMetrics {
  return runSteps(readingMetricsSteps(source));
}

/** "6 min read", "1 h 5 min read"; empty for an empty document. */
export function formatReadingTime(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  if (minutes < 60) return `${minutes} min read`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min read` : `${hours} h read`;
}

/** Minutes left from a 0..1 progress; empty at the very start or the end. */
export function formatMinutesLeft(totalMinutes: number, progress: number): string {
  if (totalMinutes <= 1 || !(progress > 0.02) || progress >= 0.98) return '';
  const left = Math.max(1, Math.round(totalMinutes * (1 - progress)));
  return `${left} min left`;
}

export function formatProgress(progress: number): string {
  return `${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%`;
}
