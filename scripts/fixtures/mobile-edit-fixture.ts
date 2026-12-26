/**
 * Actual application UI with simulated IPC for the phone EDITING gate
 * (scripts/mobile_edit_browser.mjs). Never a native filesystem test.
 *   ?doc=edit      (default) one short document with emphasis, list, image and code
 *   ?media=image|diagram|video   skip the app and mount only MediaPreview
 */
import { mount } from 'svelte';
import '../../src/styles.css';
import { layout } from '../../src/lib/layout-policy.svelte';
import type { OpenedDocument, RenderedSource } from '../../src/lib/types';

const params = new URLSearchParams(location.search);
const docCount = 1;
const recentCount = 0;
const withWorkspace = false;

const callbacks = new Map<number, (value: unknown) => void>();
const events = new Map<string, number>();
let callbackId = 0;

const ART_SVG = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320"><rect width="640" height="320" fill="#3a4658"/><text x="40" y="170" font-size="48" fill="#fff">Preview art</text></svg>')}`;
const RICH = [
  '# Edit fixture',
  'A paragraph with a **bold** word, an italic one and a line long enough to wrap on a phone, so the caret has somewhere to go while editing.',
  '## Checklist',
  '- first list item\n- second list item',
  `![art](${ART_SVG})`,
  '```js\nconst answer = 42;\n```',
  'Closing paragraph so the document scrolls a little. '.repeat(10),
].join('\n\n');
const PLAIN = RICH;

const documents = new Map<string, { title: string; path: string; source: string }>();
for (let index = 1; index <= Math.max(docCount, 1); index += 1) {
  documents.set(`doc-${index}`, {
    title: index === 1 ? 'Edit fixture' : `Notes ${index}`,
    path: `/simulated/docs/${index === 1 ? 'edit' : `notes-${index}`}.md`,
    source: index === 1 && !params.has('plain') ? RICH : index === 1 ? PLAIN : `# Notes ${index}\n\nBody of notes ${index}.`,
  });
}
const workspaceFiles = ['README.md', 'docs/guide.md', 'docs/reference/api.md', 'journal/2026-01-01.md'];

const fixture = {
  /** The document as it was opened, and the last text the app saved. */
  source: PLAIN,
  saved: '',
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
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<![*\w])\*([^*]+)\*(?![*\w])/g, '<em>$1</em>');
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
      if (command === 'get_recent_previews') return [];
      if (command === 'list_versions') return [];
      if (command === 'resolve_asset') return { assetId: 'art', dataUri: ART_SVG, mime: 'image/svg+xml' };
      if (command === 'create_untitled_document') { const blank = await opened('doc-1', String(args.source ?? '')); return { ...blank, id: 'untitled:1', title: 'Untitled', meta: { ...blank.meta, path: '', fileName: 'Untitled.md' } }; }
      if (command === 'set_recent_documents') return args.paths;
      if (command === 'validate_recent_document_paths') return args.paths ?? recentPaths;
      if (command === 'get_app_setting') return null;
      if (command === 'set_app_setting') return;
      if (command === 'render_source') return render(args.source as string);
      if (command === 'lint_document_references') return [];
      if (command === 'save_recovery' || command === 'clear_recovery' || command === 'discard_recovery' || command === 'close_document' || command === 'set_update_shutdown_approval' || command === 'complete_shutdown') return;
      if (command === 'save_document') fixture.saved = String(args.source);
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
const mediaMode = params.get('media');
if (mediaMode) {
  const { default: MediaPreview } = await import('../../src/components/MediaPreview.svelte');
  const { unmount } = await import('svelte');
  const target = document.querySelector<HTMLElement>('#app')!;
  const media = mediaMode === 'diagram'
    ? { kind: 'diagram' as const, svgMarkup: '<svg viewBox="0 0 320 160" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="10" width="140" height="60" rx="8" fill="#3a4658"/><rect x="170" y="90" width="140" height="60" rx="8" fill="#3a4658"/><path d="M150 40h20v80" stroke="#d29a55" fill="none" stroke-width="3"/></svg>', alt: 'Flow diagram', title: 'Flow diagram' }
    : mediaMode === 'video'
      ? { kind: 'video' as const, src: 'data:video/webm;base64,', alt: 'Demo video', title: 'Demo video' }
      : { kind: 'image' as const, src: ART_SVG, alt: 'Preview art', title: 'Image · assets/preview-art.svg' };
  const state = window as unknown as { mediaClosed: boolean };
  state.mediaClosed = false;
  let instance: ReturnType<typeof mount> | undefined;
  const close = () => { state.mediaClosed = true; if (instance) void unmount(instance); instance = undefined; };
  instance = mount(MediaPreview, { target, props: { media, onClose: close } });
} else {
  const { default: App } = await import('../../src/App.svelte');
  mount(App, { target: document.querySelector<HTMLElement>('#app')! });
}
