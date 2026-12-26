/**
 * Actual application UI with simulated IPC for the phone document-surface gate
 * (scripts/mobile_document_browser.mjs). Never a native filesystem test.
 * Query parameters pick the scenario:
 *   ?welcome=1    no startup document (home screen)
 *   ?recent=N     N recent documents (a mix of imported copies and folder files)
 *   ?plain=1      document 1 is a short two-paragraph text instead of the rich page
 *   ?issues=1     the rich document carries compatibility warnings
 *   ?httplink=1   the first link is plain http (the unencrypted-link confirmation)
 *   ?pinned=1,3   pin recent documents by 1-based index; ?stale=1 adds a pin whose file is gone
 */
import { mount } from 'svelte';
import '../../src/styles.css';
import { layout } from '../../src/lib/layout-policy.svelte';
import type { OpenedDocument, RenderedSource } from '../../src/lib/types';

const params = new URLSearchParams(location.search);
const docCount = params.has('welcome') ? 0 : 1;
const recentCount = Math.max(0, Number(params.get('recent') ?? '0'));
const withWorkspace = false;

const callbacks = new Map<number, (value: unknown) => void>();
const events = new Map<string, number>();
let callbackId = 0;

const WIDE_SVG = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="400"><rect width="1600" height="400" fill="#3a4658"/><text x="40" y="220" font-size="96" fill="#fff">1600px wide image</text></svg>')}`;
let RICH = [
  '# Field notes from the ridge',
  'A longer opening paragraph with a [link to the trail map](https://example.com/trails/ridge/overview), some `inline_code` and enough ordinary words to wrap over several lines, so line height and measure can be judged by eye.',
  '> A quote that is set apart by a quiet rule, not a tinted card, and that can run to a second line.',
  '## Packing list',
  '- first item with a bit more text so that it wraps onto a second line on narrow screens\n- second item\n- third item',
  '1. Boil water\n2. Add the oats\n3. Stir for five minutes',
  '- [x] Check the forecast\n- [ ] Print the map\n- [ ] Charge the headlamp',
  '### Route table',
  '| Segment | Distance | Elevation gain | Estimated time | Water | Notes |\n| --- | --- | --- | --- | --- | --- |\n| Trailhead to saddle | 4.2 km | 610 m | 2 h 10 min | stream | steady climb |\n| Saddle to summit | 2.1 km | 380 m | 1 h 30 min | none | exposed scramble |',
  '#### Snippet',
  '```js\nconst veryLongLine = "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";\nconsole.log(veryLongLine.length);\n```',
  `![panorama](${WIDE_SVG})`,
  '<div align="center">Trail notes, set as HTML</div>',
  '---',
  'Closing paragraph so the document scrolls a little. '.repeat(10),
].join('\n\n');
if (params.has('httplink')) RICH = RICH.replace('https://example.com/trails', 'http://example.com/trails');
const PLAIN = '# Short note\n\nOne editable paragraph.\n\nA second paragraph.';

const documents = new Map<string, { title: string; path: string; source: string }>();
for (let index = 1; index <= Math.max(docCount, 1); index += 1) {
  documents.set(`doc-${index}`, {
    title: index === 1 ? 'Field notes' : `Notes ${index}`,
    path: `/simulated/docs/${index === 1 ? (params.has('issues') ? 'README' : 'field-notes') : `notes-${index}`}.md`,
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
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}
function blockHtml(text: string, line: number): { html: string; kind: string; attrs: Record<string, number> } {
  const pos = `data-sourcepos="${line}:1-${line}:${text.length}"`;
  const heading = /^(#{1,6}) (.*)$/.exec(text);
  if (heading) {
    const level = heading[1]!.length;
    return { html: `<h${level} ${pos}>${inline(heading[2]!)}</h${level}>`, kind: 'heading', attrs: { level } };
  }
  if (text === '---') return { html: `<hr ${pos}>`, kind: 'thematic_break', attrs: {} };
  if (text.startsWith('>')) return { html: `<blockquote ${pos}><p>${inline(text.replace(/^>\s?/, ''))}</p></blockquote>`, kind: 'blockquote', attrs: {} };
  if (text.startsWith('```')) {
    const body = text.split('\n').slice(1, -1).join('\n');
    return { html: `<pre ${pos}><code class="language-js">${escapeHtml(body)}</code></pre>`, kind: 'code_block', attrs: {} };
  }
  if (text.startsWith('|')) {
    const rows = text.split('\n').filter((row) => !/^\|\s*-/.test(row)).map((row) => row.split('|').slice(1, -1).map((cell) => cell.trim()));
    const [head = [], ...body] = rows;
    const tr = (cells: string[], tag: string) => `<tr>${cells.map((cell) => `<${tag}>${inline(cell)}</${tag}>`).join('')}</tr>`;
    return { html: `<table ${pos}><thead>${tr(head, 'th')}</thead><tbody>${body.map((row) => tr(row, 'td')).join('')}</tbody></table>`, kind: 'table', attrs: {} };
  }
  if (/^- \[[ x]\] /.test(text)) {
    const items = text.split('\n').map((item, index) => `<li data-map-id="fixture-task-${line + index}" data-sourcepos="${line + index}:1-${line + index}:${item.length}"><input type="checkbox" disabled=""${item.startsWith('- [x]') ? ' checked=""' : ''}> ${inline(item.slice(6))}</li>`);
    return { html: `<ul ${pos}>${items.join('')}</ul>`, kind: 'list', attrs: {} };
  }
  if (text.startsWith('- ')) {
    return { html: `<ul ${pos}>${text.split('\n').map((item) => `<li>${inline(item.slice(2))}</li>`).join('')}</ul>`, kind: 'list', attrs: {} };
  }
  if (/^\d+\. /.test(text)) {
    return { html: `<ol ${pos}>${text.split('\n').map((item) => `<li>${inline(item.replace(/^\d+\. /, ''))}</li>`).join('')}</ol>`, kind: 'list', attrs: { ordered: 1 } };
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
    if (/^- \[[ x]\] /.test(text)) {
      let start = from;
      text.split('\n').forEach((item, index) => {
        const byte = encoder.encode(source.slice(0, start)).length;
        spans.push({ mapId: `fixture-task-${line + index}`, kind: 'task_item', sourceByteStart: byte, sourceByteEnd: byte + encoder.encode(item).length, attrs: { checked: item.startsWith('- [x]') } });
        start += item.length + 1;
      });
    }
    if (block.kind === 'heading') headings.push({ level: Number(block.attrs.level), text: text.replace(/^#+ /, ''), slug: text.replace(/^#+ /, '').toLowerCase().replace(/[^a-z0-9]+/g, '-') });
    for (const link of text.matchAll(/(?<!!)\[([^\]]+)\]\(([^)]+)\)/g)) links.push({ target: link[2] ?? '', label: link[1] ?? '', kind: 'external', status: 'ok' });
  }
  return { html: html.join(''), headings, links, issues: params.has('issues') ? [{ severity: 'warning', scope: 'compatibility', title: 'Relative image path', detail: 'GitHub may not resolve this path.' }, { severity: 'warning', scope: 'compatibility', title: 'Raw HTML block', detail: 'GitHub strips some attributes.' }] : [], sourceMap: { version: 1, sourceHash: `sha256:${hash}`, spans } };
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
const IMPORT_ID = '0123456789abcdef0123456789abcdef';
const recentPaths = Array.from({ length: recentCount }, (_unused, index) => (index % 2 === 0
  ? `/data/data/com.deltos.slate/files/imports/${IMPORT_ID.slice(0, 31)}${index}/Trip plan ${index + 1}.md`
  : `/storage/emulated/0/Documents/Journal/entry-${index + 1}.md`));

const GONE = '/simulated/docs/gone-pin.md';
let pins: string[] = [
  ...(params.get('pinned')?.split(',').map((index) => recentPaths[Number(index) - 1]).filter((path): path is string => Boolean(path)) ?? []),
  ...(params.has('stale') ? [GONE] : []),
];
const pinList = () => pins.map((path) => ({ path, exists: path !== GONE }));

// ?library=1: the phone's own documents, with real create/rename/move/delete.
const libraryFiles = params.has('library') ? ['Ideas.slate', 'trips/Lisbon.md'] : null;
const LIBRARY = '/simulated/My documents';
const libraryInfo = () => ({ id: 'ws', name: 'My documents', displayPath: LIBRARY, root: fileNode(libraryFiles!), indexedFiles: libraryFiles!.length, indexing: false, scanDepth: 12, truncated: false, warnings: [], library: true });
const libraryCalls: Array<{ command: string; args: Record<string, unknown> }> = [];
function libraryCommand(command: string, args: Record<string, unknown>): unknown {
  if (!libraryFiles) return undefined;
  const from = String(args.relativePath ?? '');
  const at = libraryFiles.indexOf(from);
  switch (command) {
    case 'open_library': case 'refresh_workspace': return libraryInfo();
    case 'list_library': return { files: libraryFiles.map((relativePath, index) => ({ relativePath, title: '', excerpt: 'My document.', tags: [], modified: Math.floor(Date.now() / 1000) - index * 60, size: 40 })), folders: [...new Set(libraryFiles.filter((path) => path.includes('/')).map((path) => path.split('/')[0]))], groups: [], groupsError: '', truncated: false, indexing: false };
    case 'match_library': return [];
    case 'create_workspace_file': libraryFiles.push([args.folder, args.name].filter(Boolean).join('/')); return { relativePath: libraryFiles.at(-1), updated: [], notUpdated: [] };
    case 'move_workspace_entry': {
      const name = from.split('/').pop()!;
      const next = args.newName ? from.replace(name, `${String(args.newName)}.${name.split('.').pop()}`) : [args.newFolder, name].filter(Boolean).join('/');
      libraryFiles[at] = next;
      return { relativePath: next, updated: [], notUpdated: [] };
    }
    case 'trash_workspace_entry':
      if (from.startsWith('Recently deleted/')) libraryFiles.splice(at, 1);
      else libraryFiles[at] = `Recently deleted/${from.split('/').pop()}`;
      return null;
    case 'library_target': libraryFiles.push(String(args.fileName)); return { token: 'library', relativePath: args.fileName };
    case 'begin_share': return { token: 'share', kind: 'export' };
    case 'export_textpack': return { embedded: 1, skipped: [] };
    case 'share_exported': case 'print_page': case 'write_text_export': return null;
    case 'open_workspace_document':
      documents.set(`ws:${from}`, { title: from.split('/').pop()!.replace(/\.[^.]+$/, ''), path: `${LIBRARY}/${from}`, source: `# ${from}\n\nMy document.` });
      return opened(`ws:${from}`);
    default: return undefined;
  }
}

Object.assign(window, {
  mobileFixture: fixture,
  libraryCalls,
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined },
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback: (callback: (value: unknown) => void) => { callbacks.set(++callbackId, callback); return callbackId; },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      fixture.calls.push(command);
      const mine = libraryCommand(command, args);
      if (mine !== undefined) { libraryCalls.push({ command, args }); return mine; }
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
      if (command === 'create_untitled_document') { const blank = await opened('doc-1', String(args.source ?? '')); return { ...blank, id: 'untitled:1', title: 'Untitled', meta: { ...blank.meta, path: '', fileName: 'Untitled.md' } }; }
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
      if (command === 'get_opened_times') return (args.keys as string[]).map((_key, index) => Math.floor(Date.now() / 1000) - (index + 1) * 86_400);
      if (command === 'get_pinned_documents') return pinList();
      if (command === 'set_document_pinned') {
        const path = String(args.path);
        if (args.pinned) { if (!pins.includes(path)) pins.unshift(path); } else pins = pins.filter((item) => item !== path);
        return pinList();
      }
      if (command === 'pin_workspace_document') return pinList();
      if (command === 'reopen_last_workspace') return null;
      if (command === 'get_recent_documents') return recentPaths;
      if (command === 'get_recent_previews') {
        // An untitled import, a titled folder file, and a third whose file is gone.
        return recentPaths.map((path, index) => ({ path, title: index === 1 ? 'A week by the sea' : '', excerpt: index === 2 ? '' : 'Two nights in the harbour town, then the coast path north. Book the early ferry; the afternoon one fills up.', modified: index === 2 ? 0 : Math.floor(Date.now() / 1000) - (index + 1) * 86_400, missing: index === 2 }));
      }
      if (command === 'issue_recent_document_grant') return { token: 'doc-1', kind: 'document' };
      if (command === 'resolve_asset') return { assetId: 'panorama', dataUri: WIDE_SVG, mime: 'image/svg+xml' };
      if (command === 'list_versions') return [];
      if (command === 'set_recent_documents') return args.paths;
      if (command === 'validate_recent_document_paths') return args.paths ?? recentPaths;
      if (command === 'pick_markdown_path') return null;
      if (command === 'get_app_setting') return null;
      if (command === 'set_app_setting') return;
      if (command === 'render_source') return render(args.source as string);
      if (command === 'lint_document_references') return [];
      if (command === 'save_recovery' || command === 'clear_recovery' || command === 'discard_recovery' || command === 'close_document' || command === 'set_update_shutdown_approval' || command === 'complete_shutdown') return;
      if (command === 'save_document') return { revision: 'saved', meta: (await opened(String(args.documentId ?? 'doc-1'), String(args.source))).meta };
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
