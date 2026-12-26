export const MARKDOWN_EXTENSIONS = ['md', 'markdown', 'mdown', 'mkdown'] as const;

export function isMarkdownPath(path: string): boolean {
  const fileName = path.split(/[\\/]/).at(-1)?.split(/[?#]/, 1)[0] ?? '';
  const extension = fileName.toLowerCase().split('.').at(-1);
  return extension !== undefined && MARKDOWN_EXTENSIONS.includes(extension as (typeof MARKDOWN_EXTENSIONS)[number]);
}

export function joinDocumentPath(root: string, relative: string): string {
  const separator = root.includes('\\') ? '\\' : '/';
  const cleanRoot = root.replace(/[\\/]+$/, '');
  const cleanRelative = relative.replace(/^[\\/]+/, '').replace(/[\\/]+/g, separator);
  return cleanRoot ? `${cleanRoot}${separator}${cleanRelative}` : cleanRelative;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] ?? character);
}

const OPEN_WITH_FAILED_FALLBACK = 'The shared document could not be opened';

/** Status-line text for the native `open-with-failed` event (payload is a message string). */
export function openWithFailureMessage(payload: unknown): string {
  const text = typeof payload === 'string' ? payload.replace(/\s+/g, ' ').trim() : '';
  if (!text) return OPEN_WITH_FAILED_FALLBACK;
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

/** True for in-memory documents that have not been saved to a user path yet. */
/** A file name from a document's title: "Q3: plan / budget" gives "Q3 plan budget". */
export function untitledFileName(title: string): string {
  return title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 80).replace(/[. ]+$/u, '') || 'Untitled';
}

/** What a document calls itself: its first heading, or else its first words. */
export function nameFromText(source: string): string {
  const lines = source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, '').slice(0, 4000).split(/\r?\n/u);
  const heading = lines.find((line) => /^ {0,3}#{1,6}\s+\S/u.test(line));
  const first = heading ?? lines.find((line) => /[\p{L}\p{N}]/u.test(line)) ?? '';
  const plain = first
    .replace(/^ {0,3}(#{1,6}|>|[-*+]( \[[ xX]\])?|\d+[.)])\s+/u, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/[*_`~#]+/gu, '')
    .trim();
  if (!/[\p{L}\p{N}]/u.test(plain)) return '';
  const short = plain.length > 60 ? plain.slice(0, 60).replace(/\s+\S*$/u, '') : plain;
  return untitledFileName(short);
}

/** "Name", or "Name 2", "Name 3" when a document of that name is already there. */
export function freeName(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((entry) => entry.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let number = 2; ; number += 1) {
    if (!used.has(`${name} ${number}`.toLowerCase())) return `${name} ${number}`;
  }
}

export function isUntitledDocumentId(documentId: string): boolean {
  return documentId.startsWith('untitled:');
}

/** What happened to the original document (phones work on a private copy) after a save. */
export type OriginalOutcome = 'saved' | 'changed' | 'unavailable';

export function originalSaveMessage(outcome: OriginalOutcome, fileName = 'the original'): string {
  switch (outcome) {
    case 'saved': return `Saved to ${fileName}`;
    case 'changed': return `Saved on this device only. ${fileName} was changed somewhere else, so it was not replaced. Use Export a copy to keep both.`;
    case 'unavailable': return `Saved on this device only. ${fileName} could not be updated. Save again when it is available, or use Export a copy.`;
  }
}

/** The end of the line that holds `offset`. */
export function lineEndAt(source: string, offset: number): number {
  const end = source.slice(Math.max(0, offset)).search(/\r?\n/u);
  return end < 0 ? source.length : Math.max(0, offset) + end;
}
