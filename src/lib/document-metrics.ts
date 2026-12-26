export interface DocumentMetrics {
  lines: number;
  characters: number;
  /** Runs of letters and digits; Markdown marks on their own are not words. */
  words: number;
}

/**
 * Measure the source once for the status bar. Characters are Unicode code
 * points rather than UTF-16 code units, and CRLF is counted as one line break.
 * Uses indexed code-unit reads: no iterator or per-character string allocation.
 */
export function documentMetrics(source: string): DocumentMetrics {
  let lines = 1;
  let characters = 0;
  let words = 0;
  let inWord = false;
  const length = source.length;

  for (let index = 0; index < length; index += 1) {
    const code = source.charCodeAt(index);
    characters += 1;
    // Letters, digits and everything outside ASCII start a word; only white space ends one.
    if (code <= 32 || code === 0xa0) inWord = false;
    else if (!inWord && (code > 127 || (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122))) { inWord = true; words += 1; }
    if (code === 13) {
      lines += 1;
      if (index + 1 < length && source.charCodeAt(index + 1) === 10) {
        // CRLF is one line break but two characters.
        index += 1;
        characters += 1;
      }
    } else if (code === 10) {
      lines += 1;
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < length) {
      const next = source.charCodeAt(index + 1);
      // A surrogate pair is one code point.
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
    }
  }

  return { lines, characters, words };
}

/** Below this size a full measurement is cheaper than scheduling one. */
export const IMMEDIATE_METRICS_MAX_CHARS = 20_000;
export const DEFERRED_METRICS_DELAY_MS = 150;
