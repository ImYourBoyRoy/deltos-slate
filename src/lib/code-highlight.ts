/**
 * Syntax colours for rendered code fences.
 *
 * Colours are painted with the CSS Custom Highlight API, so the code element
 * keeps its single text node: source mapping, selection, find and in-place
 * editing see the same DOM with or without highlighting. Where the API is
 * missing the code simply stays plain.
 *
 * Loaded on demand; each grammar is its own chunk, fetched on first use.
 */
import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';

/** Longer blocks stay plain rather than stall the reader. */
const MAX_HIGHLIGHT_CHARS = 200_000;

/** Fence names GitHub knows that the grammar list spells differently. */
const ALIASES: Record<string, string> = {
  console: 'shell', 'shell-session': 'shell', 'sh-session': 'shell', zsh: 'shell', fish: 'shell',
  jsonc: 'json', json5: 'json', jsonl: 'json', geojson: 'json', topojson: 'json', webmanifest: 'json',
  golang: 'go', py: 'python', py3: 'python', rs: 'rust', rb: 'ruby', kt: 'kotlin', cs: 'csharp', pl: 'perl',
  hs: 'haskell', ex: 'elixir', erl: 'erlang', clj: 'clojure', jl: 'julia', objc: 'objective-c', mjs: 'js', cjs: 'js', patch: 'diff', gql: 'javascript', graphql: 'javascript',
  pwsh: 'powershell', ps1: 'powershell', make: 'cmake', hcl: 'ruby', terraform: 'ruby', tf: 'ruby',
  svg: 'xml', plist: 'xml', astro: 'html', svelte: 'html', docker: 'dockerfile',
  env: 'properties', dotenv: 'properties', tex: 'latex',
};

const NAMES = ['keyword', 'literal', 'string', 'escape', 'type', 'property', 'meta', 'heading', 'link', 'inserted', 'deleted'] as const;

const highlighter = tagHighlighter([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.tagName], class: 'keyword' },
  { tag: [tags.atom, tags.bool, tags.number, tags.literal, tags.null, tags.unit, tags.color], class: 'literal' },
  { tag: [tags.string, tags.character, tags.attributeValue], class: 'string' },
  { tag: [tags.regexp, tags.escape, tags.special(tags.string)], class: 'escape' },
  { tag: [tags.typeName, tags.namespace, tags.className, tags.self], class: 'type' },
  { tag: [tags.propertyName, tags.attributeName, tags.labelName, tags.macroName,
    tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.variableName)], class: 'property' },
  { tag: [tags.comment, tags.meta, tags.processingInstruction], class: 'meta' },
  { tag: tags.heading, class: 'heading' },
  { tag: [tags.link, tags.url], class: 'link' },
  { tag: tags.inserted, class: 'inserted' },
  { tag: tags.deleted, class: 'deleted' },
]);

type Painted = { name: string; range: AbstractRange }[];
const painted = new Map<HTMLElement, Painted>();

function supported(): boolean {
  return typeof Highlight !== 'undefined' && typeof StaticRange !== 'undefined' && typeof CSS !== 'undefined' && Boolean(CSS.highlights);
}

function clear(code: HTMLElement) {
  for (const { name, range } of painted.get(code) ?? []) CSS.highlights.get(`code-${name}`)?.delete(range);
  painted.delete(code);
}

/** Release blocks that a later render replaced. */
function sweep() {
  for (const code of painted.keys()) if (!code.isConnected) clear(code);
}

/** Find the grammar for a fence name, or null when it should stay plain. */
export function languageFor(name: string): LanguageDescription | null {
  const key = name.toLowerCase();
  return LanguageDescription.matchLanguageName(languages, ALIASES[key] ?? key, false);
}

/** Classified spans of `source`, in order. Exported for tests. */
export async function highlightSpans(name: string, source: string): Promise<{ from: number; to: number; name: string }[]> {
  const description = languageFor(name);
  if (!description || !source || source.length > MAX_HIGHLIGHT_CHARS) return [];
  const support = await description.load();
  const spans: { from: number; to: number; name: string }[] = [];
  highlightTree(support.language.parser.parse(source), highlighter, (from, to, classes) => {
    // A token can carry several classes; the last rule is the most specific.
    spans.push({ from, to, name: classes.split(' ').at(-1) ?? classes });
  });
  return spans;
}

export async function highlightCode(code: HTMLElement, name: string): Promise<void> {
  if (!supported()) return;
  const text = code.firstChild;
  if (!(text instanceof Text) || code.childNodes.length !== 1) return;
  const source = text.data;
  const spans = await highlightSpans(name, source);
  if (!code.isConnected || code.firstChild !== text || text.data !== source) return;
  sweep();
  clear(code);
  const ranges: Painted = [];
  for (const span of spans) {
    const range = new StaticRange({ startContainer: text, startOffset: span.from, endContainer: text, endOffset: span.to });
    ranges.push({ name: span.name, range });
  }
  for (const known of NAMES) {
    if (!CSS.highlights.has(`code-${known}`)) CSS.highlights.set(`code-${known}`, new Highlight());
  }
  for (const { name: group, range } of ranges) CSS.highlights.get(`code-${group}`)?.add(range);
  painted.set(code, ranges);
}
