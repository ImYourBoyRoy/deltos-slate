/**
 * Actual application UI with simulated IPC for the phone-layout gates. Never a
 * native filesystem test. Query parameters pick the scenario:
 *   ?welcome=1     no startup document (home screen)
 *   ?recent=N      N recent documents in the store
 *   ?docs=N        N startup documents (tabs); document 1 is the "rich" one
 *   ?workspace=1   also open a workspace with a small file tree
 *   ?plain=1       document 1 is the short review text instead of rich content
 */
import { mount } from 'svelte';
import '../../src/styles.css';
import { layout } from '../../src/lib/layout-policy.svelte';
import type { OpenedDocument, RenderedSource } from '../../src/lib/types';

const params = new URLSearchParams(location.search);
const docCount = params.has('welcome') ? 0 : Math.max(1, Number(params.get('docs') ?? '1'));
const recentCount = Math.max(0, Number(params.get('recent') ?? '0'));
const withWorkspace = params.has('workspace');

const callbacks = new Map<number, (value: unknown) => void>();
const events = new Map<string, number>();
let callbackId = 0;

const WIDE_SVG = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="400"><rect width="1600" height="400" fill="#3a4658"/><text x="40" y="220" font-size="96" fill="#fff">1600px wide image</text></svg>')}`;
const RICH = [
  '# A fairly long document title that should wrap or ellipsize gracefully on a phone',
  'Intro paragraph with a [very long link](https://example.com/a/very/long/url/that/never/breaks/and/keeps/going/and/going/and/going/forever/and/ever) and `inline_code_that_is_quite_long_and_should_wrap_or_scroll_not_widen_the_page` plus normal words so the paragraph is comfortable to read on a narrow screen.',
  '## Wide table',
  '| Column A | Column B | Column C | Column D | Column E | Column F | Column G |\n| --- | --- | --- | --- | --- | --- | --- |\n| alpha alpha alpha | bravo bravo bravo | charlie charlie charlie | delta delta delta | echo echo echo | foxtrot foxtrot | golf golf golf |',
  '## Code',
  '```js\nconst veryLongLine = "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";\n```',
  `![wide](${WIDE_SVG})`,
  '- first list item\n- second list item',
  'Closing paragraph so the document scrolls a little. '.repeat(8),
].join('\n\n');
const PLAIN = '# Review fixture\n\nEditable review paragraph.\n\nSecond paragraph for navigation.';

const documents = new Map<string, { title: string; path: string; source: string }>();
for (let index = 1; index <= Math.max(docCount, 1); index += 1) {
  documents.set(`doc-${index}`, {
    title: index === 1 ? 'Review fixture with a long title' : `Notes ${index}`,
    path: `/simulated/docs/${index === 1 ? 'review' : `notes-${index}`}.md`,
    source: index === 1 && !params.has('plain') ? RICH : index === 1 ? PLAIN : `# Notes ${index}\n\nBody of notes ${index}.`,
  });
}
const workspaceFiles = ['README.md', 'docs/guide.md', 'docs/reference/api.md', 'journal/2026-01-01.md'];

const fixture = {
  calls: [] as string[],
  unknown: [] as string[],
  emit(name: string, payload: unknown = null) {
    const handler = events.get(name);
    if (handler) callbacks.get(handler)?.({ event: name, id: handler, payload });
  },
};

const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function inline(text: string): string {
  return escapeHtml(text)
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt: string, src: string) => `<img alt="${alt}" src="${src}">`)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}
function blockHtml(text: string, line: number): { html: string; kind: string; attrs: Record<string, number> } {
  const pos = `data-sourcepos="${line}:1-${line}:${text.length}"`;
  if (text.startsWith('# ')) return { html: `<h1 ${pos}>${inline(text.slice(2))}</h1>`, kind: 'heading', attrs: { level: 1 } };
  if (text.startsWith('## ')) return { html: `<h2 ${pos}>${inline(text.slice(3))}</h2>`, kind: 'heading', attrs: { level: 2 } };
  if (text.startsWith('```')) {
    const body = text.split('\n').slice(1, -1).join('\n');
    return { html: `<pre ${pos}><code>${escapeHtml(body)}</code></pre>`, kind: 'codeBlock', attrs: {} };
  }
  if (text.startsWith('|')) {
    const rows = text.split('\n').filter((row) => !/^\|\s*-/.test(row)).map((row) => row.split('|').slice(1, -1).map((cell) => cell.trim()));
    const [head = [], ...body] = rows;
    const tr = (cells: string[], tag: string) => `<tr>${cells.map((cell) => `<${tag}>${inline(cell)}</${tag}>`).join('')}</tr>`;
    return { html: `<table ${pos}><thead>${tr(head, 'th')}</thead><tbody>${body.map((row) => tr(row, 'td')).join('')}</tbody></table>`, kind: 'table', attrs: {} };
  }
  if (text.startsWith('- ')) {
    return { html: `<ul ${pos}>${text.split('\n').map((item) => `<li>${inline(item.slice(2))}</li>`).join('')}</ul>`, kind: 'list', attrs: {} };
  }
  return { html: `<p ${pos}>${inline(text)}</p>`, kind: 'paragraph', attrs: {} };
}
async function render(source: string): Promise<RenderedSource> {
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const encoder = new TextEncoder();
  const spans = [];
  const html = [];
  const headings: { level: number; text: string; slug: string }[] = [];
  const links: { target: string; label: string; kind: string; status: string }[] = [];
  for (const match of source.matchAll(/[^\n](?:[\s\S]*?)(?=\n\n|$)/g)) {
    const text = match[0];
    const from = match.index;
    const line = source.slice(0, from).split('\n').length;
    const block = blockHtml(text, line);
    const mapId = `fixture-${from}`;
    html.push(block.html.replace(/^<(\w+) /, `<$1 data-map-id="${mapId}" `));
    spans.push({ mapId, kind: block.kind, sourceByteStart: encoder.encode(source.slice(0, from)).length, sourceByteEnd: encoder.encode(source.slice(0, from + text.length)).length, attrs: block.attrs });
    if (block.kind === 'heading') headings.push({ level: Number(block.attrs.level), text: text.replace(/^#+ /, ''), slug: text.replace(/^#+ /, '').toLowerCase().replace(/[^a-z0-9]+/g, '-') });
    for (const link of text.matchAll(/(?<!!)\[([^\]]+)\]\(([^)]+)\)/g)) links.push({ target: link[2] ?? '', label: link[1] ?? '', kind: 'external', status: 'ok' });
  }
  return { html: html.join(''), headings, links, issues: [], sourceMap: { version: 1, sourceHash: `sha256:${hash}`, spans } };
}
async function opened(id: string, source?: string): Promise<OpenedDocument> {
  const doc = documents.get(id) ?? documents.get('doc-1')!;
  const text = source ?? doc.source;
  return { id, title: doc.title, source: text, revision: 'baseline', meta: { path: doc.path, fileName: doc.path.split('/').pop() ?? 'doc.md', bytes: text.length, encoding: 'utf-8', lineEnding: 'LF', finalNewline: false, profile: 'github' }, ...await render(text) };
}
function fileNode(paths: string[]) {
  type Node = { id: string; name: string; relativePath: string; isDirectory: boolean; children: Node[] };
  const root: Node = { id: 'ws-root', name: 'notes', relativePath: '', isDirectory: true, children: [] };
  for (const path of paths) {
    let cursor = root;
    const parts = path.split('/');
    parts.forEach((part, index) => {
      const relativePath = parts.slice(0, index + 1).join('/');
      let child = cursor.children.find((node) => node.name === part);
      if (!child) { child = { id: `ws-${relativePath}`, name: part, relativePath, isDirectory: index < parts.length - 1, children: [] }; cursor.children.push(child); }
      cursor = child;
    });
  }
  return root;
}
const recentPaths = Array.from({ length: recentCount }, (_unused, index) => `/simulated/recent/folder-${index + 1}/recent-note-${index + 1}.md`);

Object.assign(window, {
  mobileFixture: fixture,
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined },
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback: (callback: (value: unknown) => void) => { callbacks.set(++callbackId, callback); return callbackId; },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      fixture.calls.push(command);
      if (command === 'plugin:event|listen') { events.set(args.event as string, args.handler as number); return args.handler; }
      if (command === 'plugin:event|unlisten') { events.delete(args.event as string); return; }
      if (command === 'plugin:window|set_title') return;
      if (command === 'plugin:app|version') return '1.1.2';
      if (command === 'startup_paths') {
        const grants: { token: string; kind: string }[] = [];
        if (withWorkspace) grants.push({ token: 'ws-token', kind: 'workspace' });
        for (let index = 1; index <= docCount; index += 1) grants.push({ token: `doc-${index}`, kind: 'document' });
        return grants;
      }
      if (command === 'open_document_grant') return opened(String(args.token));
      if (command === 'read_document') return opened(String(args.documentId));
      if (command === 'open_workspace_document') {
        const rel = String(args.relativePath);
        documents.set(`ws:${rel}`, { title: rel.split('/').pop()!.replace(/\.md$/, ''), path: `/simulated/notes/${rel}`, source: `# ${rel}\n\nWorkspace document.` });
        return opened(`ws:${rel}`);
      }
      if (command === 'open_workspace_grant' || command === 'refresh_workspace') {
        return { id: 'ws', name: 'notes', displayPath: '/simulated/notes', root: fileNode(workspaceFiles), indexedFiles: workspaceFiles.length, indexing: false, scanDepth: 3, truncated: false, warnings: [] };
      }
      if (command === 'search_workspace') return workspaceFiles.map((file, index) => ({ documentId: `ws:${file}`, path: `/simulated/notes/${file}`, relativePath: file, title: file.split('/').pop(), snippet: `Match for ${String(args.query)} in ${file}`, line: index + 1 }));
      if (command === 'document_backlinks') return [];
      if (command === 'acceptance_context') return { enabled: false };
      if (command === 'list_recovery') return [];
      if (command === 'get_recent_documents') return recentPaths;
      if (command === 'get_recent_previews') return recentPaths.map((path, index) => ({ path, title: `Recent note ${index + 1}`, excerpt: 'The first words of the note, long enough to need more than one line on a narrow phone screen.', modified: Math.floor(Date.now() / 1000) - (index + 1) * 86_400, missing: false }));
      if (command === 'list_versions') return [];
      if (command === 'set_recent_documents') return args.paths;
      if (command === 'validate_recent_document_paths') return args.paths ?? recentPaths;
      if (command === 'get_app_setting') return null;
      if (command === 'set_app_setting') return;
      if (command === 'render_source') return render(args.source as string);
      if (command === 'lint_document_references') return [];
      if (command === 'save_recovery' || command === 'clear_recovery' || command === 'discard_recovery' || command === 'close_document' || command === 'set_update_shutdown_approval' || command === 'complete_shutdown') return;
      if (command === 'save_document') return { revision: 'saved', meta: (await opened('doc-1', String(args.source))).meta };
      if (command === 'inspect_document') return { diskSource: documents.get('doc-1')!.source, currentRevision: 'baseline', diskMeta: (await opened('doc-1')).meta };
      if (command === 'plugin:updater|check') return null;
      if (command.startsWith('plugin:store|')) return command === 'plugin:store|get' ? [null, false] : command === 'plugin:store|load' ? 1 : undefined;
      fixture.unknown.push(command);
      return null;
    },
  },
});
// Same boot order as src/main.ts: publish <html data-layout> before mounting.
layout.start();
const { default: App } = await import('../../src/App.svelte');
mount(App, { target: document.querySelector<HTMLElement>('#app')! });
