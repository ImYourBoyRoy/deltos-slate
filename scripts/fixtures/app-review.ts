/** Actual application UI with simulated IPC. Never a native filesystem test. */
import { mount } from 'svelte';
import '../../src/styles.css';
import { encodeOpenedDocumentFrame, encodeRenderedSourceFrame } from '../../src/lib/rendered-frame';
import type { OpenedDocument, RenderedSource } from '../../src/lib/types';

/** Native render commands answer with one binary frame; keep that path under review. */
const asArrayBuffer = (bytes: Uint8Array): ArrayBuffer => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

const callbacks = new Map<number, (value: unknown) => void>();
const events = new Map<string, number>();
let callbackId = 0;
const fixture = {
  source: window.fixtureSource ?? '# Review fixture\n\nEditable review paragraph.\n\nSecond paragraph for navigation.',
  saved: '', recovery: '', calls: [] as string[], fileCalls: [] as { command: string; args: Record<string, unknown> }[], exported: '', failRecovery: false,
  delaySave: 0, exited: false, failRender: false, windowTitle: '',
  emit(name: string, payload: unknown = null) {
    const handler = events.get(name);
    if (handler) callbacks.get(handler)?.({ event: name, id: handler, payload });
  },
};
fixture.saved = fixture.source;
/** `?workspace` opens a small simulated folder, for the file-management gate. */
const withWorkspace = new URLSearchParams(location.search).has('workspace');
/** `?home` starts with nothing open and four remembered documents. */
const onHome = new URLSearchParams(location.search).has('home');
const now = Math.floor(Date.now() / 1000);
const recent = onHome ? [
  { path: 'C:/Users/me/Documents/Trips/norway.slate', title: 'Norway in spring', excerpt: 'Two nights in Oslo, then the train over the mountains to Bergen. Book the window seats on the left side; the view is better that way.', modified: now - 1500, missing: false },
  { path: 'C:/Users/me/Documents/Work/Weekly notes.md', title: '', excerpt: 'Agreed to move the launch to the second week of March. Sam writes the summary.', modified: now - 90000, missing: false },
  { path: 'D:/Projects/garden/README.md', title: 'Garden plan', excerpt: 'Beds, dates and what to plant where.', modified: now - 900000, missing: false },
  { path: 'C:/Users/me/Desktop/old list.md', title: '', excerpt: '', modified: 0, missing: true },
] : [];
/** Kept like store_history.rs does, without the five-minute spacing. */
const versions: { savedAt: number; text: string }[] = new URLSearchParams(location.search).has('versions')
  ? [{ savedAt: Date.now() - 600_000, text: '# Review fixture\n\nAn **earlier** paragraph.' }, { savedAt: Date.now() - 86_400_000, text: '# Older still' }] : [];
const files = ['README.md', 'guide/setup.md', 'guide/deep/notes.md'];
/** `?workspace&many=3000` fills the folder, for the library gate. */
const many = Number(new URLSearchParams(location.search).get('many') ?? 0);
const themes = ['Projects', 'Projects/Garden', 'Projects/House move', 'Travel', 'Travel/2026', 'Recipes', 'Meetings', 'Notes'];
for (let index = 0; index < many; index += 1) files.push(`${themes[index % themes.length]}/Note ${String(index).padStart(4, '0')}.md`);
let groups: { id: string; name: string; files: string[] }[] = many ? [{ id: 'g1', name: 'This week', files: files.slice(3, 9) }] : [];
/** Same contract as store_library.rs. */
const listing = () => ({
  files: files.map((relativePath, index) => ({
    relativePath, size: 800 + (index * 137) % 9000, modified: now - index * 5400, title: index % 3 ? `Plan number ${index}` : '',
    excerpt: 'Agreed to order the timber on Monday and ask Sam about the fence before the weekend.', tags: index % 4 ? [] : ['idea', index % 8 ? 'home' : 'work'],
  })),
  folders: [...new Set(files.flatMap((path) => path.split('/').slice(0, -1).map((_part, depth, parts) => parts.slice(0, depth + 1).join('/'))))].sort(),
  groups, groupsError: '', truncated: false, indexing: false,
});
interface GroupChangeArgs { kind: string; id?: string; name?: string; files?: string[] }
const node = (relativePath: string, isDirectory: boolean): Record<string, unknown> => ({
  id: relativePath || 'root', name: relativePath.split('/').at(-1) || 'Notes', relativePath, isDirectory,
  children: isDirectory ? childrenOf(relativePath) : [],
});
function childrenOf(folder: string) {
  const prefix = folder ? `${folder}/` : '';
  const inside = files.filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length));
  const folders = [...new Set(inside.filter((path) => path.includes('/')).map((path) => path.split('/')[0]))];
  return [...folders.map((name) => node(`${prefix}${name}`, true)), ...inside.filter((path) => !path.includes('/')).map((name) => node(`${prefix}${name}`, false))];
}
const simulatedWorkspace = () => ({ id: 'w', name: 'Notes', displayPath: '/simulated/notes', root: node('', true), warnings: [], indexing: false, indexedFiles: files.length, scanDepth: 4 });
/** Same contract as store_files.rs, on the list above. */
function fileCommand(command: string, args: Record<string, unknown>) {
  fixture.fileCalls.push({ command, args });
  const path = args.relativePath as string;
  if (command === 'create_workspace_file') {
    const created = [args.folder, `${String(args.name)}.md`].filter(Boolean).join('/');
    if (files.includes(created)) throw { kind: 'Invalid', detail: `“${String(args.name)}.md” already exists in that folder.` };
    files.push(created);
    return { relativePath: created, updated: [], notUpdated: [] };
  }
  if (command === 'move_workspace_entry') {
    const parts = path.split('/');
    const name = args.newName ? `${String(args.newName)}${path.endsWith('.md') ? '.md' : ''}` : parts.at(-1);
    const target = [args.newFolder ?? parts.slice(0, -1).join('/'), name].filter(Boolean).join('/');
    files.forEach((file, index) => { if (file === path || file.startsWith(`${path}/`)) files[index] = target + file.slice(path.length); });
    return { relativePath: target, updated: ['README.md'], notUpdated: [] };
  }
  if (command === 'trash_workspace_entry') { for (let index = files.length - 1; index >= 0; index -= 1) if (files[index] === path || files[index]?.startsWith(`${path}/`)) files.splice(index, 1); return; }
  return undefined;
}
const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
/** Set by a gate that runs the app's real renderer (scripts/lib/render-bridge.mjs). */
declare global { interface Window { nativeRender?: (source: string, profile: string) => Promise<string>; fixtureSource?: string; fixtureName?: { title: string; path: string } } }
async function render(source: string, profile = 'github'): Promise<RenderedSource> {
  if (window.nativeRender) return JSON.parse(await window.nativeRender(source, profile)) as RenderedSource;
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const spans = [];
  const html = [];
  for (const match of source.matchAll(/[^\n]+/g)) {
    const text = match[0]; const from = match.index;
    const heading = text.startsWith('# '); const mapId = `fixture-${from}`;
    const line = source.slice(0, from).split('\n').length;
    spans.push({ mapId, kind: heading ? 'heading' : 'paragraph', sourceByteStart: new TextEncoder().encode(source.slice(0, from)).length, sourceByteEnd: new TextEncoder().encode(source.slice(0, from + text.length)).length, attrs: heading ? { level: 1 } : {} });
    html.push(`<${heading ? 'h1' : 'p'} data-sourcepos="${line}:1-${line}:${text.length}">${escapeHtml(heading ? text.slice(2) : text)}</${heading ? 'h1' : 'p'}>`);
  }
  return { html: html.join(''), headings: [{ level: 1, text: 'Review fixture', slug: 'review-fixture' }], links: [], issues: [], sourceMap: { version: 1, sourceHash: `sha256:${hash}`, spans } };
}
async function opened(source = fixture.source): Promise<OpenedDocument> {
  return { id: 'review-doc', title: window.fixtureName?.title ?? 'Review fixture', source, revision: 'baseline', meta: { path: window.fixtureName?.path ?? '/simulated/review.md', fileName: window.fixtureName?.path.split('/').at(-1) ?? 'review.md', bytes: source.length, encoding: 'utf-8', lineEnding: source.includes('\r\n') ? 'CRLF' : 'LF', finalNewline: false, profile: 'github' }, ...await render(source) };
}
Object.assign(window, {
  reviewFixture: fixture,
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined },
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback: (callback: (value: unknown) => void) => { callbacks.set(++callbackId, callback); return callbackId; },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      fixture.calls.push(command);
      if (command === 'plugin:event|listen') { events.set(args.event as string, args.handler as number); return args.handler; }
      if (command === 'plugin:event|unlisten') { events.delete(args.event as string); return; }
      if (command === 'plugin:window|set_title') { fixture.windowTitle = args.value as string; return; }
      if (command === 'plugin:store|load') return 1;
      if (command === 'plugin:store|get') return [null, false];
      if (command === 'plugin:store|set') return;
      if (command === 'plugin:app|version') return '1.1.2';
      if (command === 'startup_paths') return withWorkspace || onHome ? [] : [{ token: 'review-token', kind: 'document' }];
      if (command === 'open_document_grant' || command === 'read_document') return asArrayBuffer(encodeOpenedDocumentFrame(await opened(fixture.saved)));
      if (command === 'open_library') return null;
      if (command === 'get_recent_documents') return recent.map((item) => item.path);
      if (command === 'get_recent_previews') return recent;
      if (command === 'create_untitled_document') return asArrayBuffer(encodeOpenedDocumentFrame({ ...await opened((args.source as string | undefined) ?? ''), id: 'untitled:1', title: 'Untitled', meta: { ...(await opened('')).meta, path: '', fileName: 'Untitled.md' } }));
      if (command === 'list_versions') return versions.map(({ savedAt, text }) => ({ savedAt, bytes: text.length }));
      if (command === 'read_version') return versions.find((item) => item.savedAt === args.savedAt)?.text;
      if (command === 'keep_version') { versions.unshift({ savedAt: Date.now(), text: args.source as string }); return; }
      if (command === 'delete_versions') { versions.length = 0; return; }
      if (command === 'search_workspace') return files.slice(0, 2).map((path) => ({ documentId: path, path, relativePath: path, title: path, snippet: `where the [${String(args.query)}] stands`, line: 3 }));
      if (command === 'acceptance_context') return { enabled: false };
      if (command === 'list_recovery') {
        // ?recovery lists one snapshot, ?recovery=3 lists three.
        const wanted = new URLSearchParams(location.search).get('recovery');
        return Array.from({ length: wanted === null ? 0 : Number(wanted) || 1 }, (_unused, index) => ({ documentId: index ? `snapshot-doc-${index}` : 'snapshot-doc', originalPath: '/simulated/review.md', savedAt: 1, preview: 'Recovered paragraph', sourceChars: 19 }));
      }
      if (command === 'render_source') { if (fixture.failRender) throw 'Render worker unavailable'; if (args.documentId) fixture.source = args.source as string; return asArrayBuffer(encodeRenderedSourceFrame(await render(args.source as string, args.profile as string))); }
      if (command === 'lint_document_references') return [];
      if (command === 'validate_recent_document_paths') return recent.map((item) => item.path);
      if (command === 'save_recovery') { if (fixture.failRecovery) throw 'Simulated full disk'; fixture.recovery = args.source as string; return; }
      if (command === 'clear_recovery' || command === 'discard_recovery') { fixture.recovery = ''; return; }
      if (command === 'save_document') { await new Promise((resolve) => setTimeout(resolve, fixture.delaySave)); fixture.saved = args.source as string; const doc = await opened(fixture.saved); return { revision: 'saved', meta: doc.meta }; }
      if (command === 'complete_shutdown') { fixture.exited = true; return; }
      if (command === 'inspect_document') return { diskSource: fixture.saved, currentRevision: 'baseline', diskMeta: (await opened()).meta };
      if (command === 'pick_save_path') return null;
      if (command === 'close_document' || command === 'set_update_shutdown_approval') return;
      if (command === 'plugin:updater|check') return null;
      if (withWorkspace) {
        if (command === 'reopen_last_workspace' || command === 'refresh_workspace') return simulatedWorkspace();
        if (command === 'open_workspace_document') { const path = args.relativePath as string; const doc = await opened('# Review fixture\n\nFrom the workspace.'); return asArrayBuffer(encodeOpenedDocumentFrame({ ...doc, id: `w:${path}`, title: path, meta: { ...doc.meta, path: `/simulated/notes/${path}`, fileName: path.split('/').at(-1) ?? path } })); }
        if (command === 'list_library') return listing();
        if (command === 'match_library') return String(args.query) === 'timber' ? files.slice(0, 40) : [];
        if (command === 'change_groups') {
          fixture.fileCalls.push({ command, args });
          const change = args.change as GroupChangeArgs;
          if (change.kind === 'create') groups = [...groups, { id: `g${groups.length + 1}`, name: change.name ?? '', files: change.files ?? [] }];
          else if (change.kind === 'delete') groups = groups.filter((group) => group.id !== change.id);
          else groups = groups.map((group) => (group.id !== change.id ? group : {
            ...group, name: change.name ?? group.name,
            files: change.kind === 'add' ? [...new Set([...group.files, ...(change.files ?? [])])] : group.files.filter((path) => !change.files?.includes(path)),
          }));
          return groups;
        }
        if (command === 'move_workspace_entries' || command === 'trash_workspace_entries') {
          fixture.fileCalls.push({ command, args });
          const moved = (args.relativePaths as string[]).map((path) => [path, command.startsWith('move') ? [args.newFolder, path.split('/').at(-1)].filter(Boolean).join('/') : '']);
          for (const [from, to] of moved) { const at = files.indexOf(from ?? ''); if (at >= 0) files.splice(at, 1, ...(to ? [to] : [])); }
          return { moved, updated: [], notUpdated: [], failed: [] };
        }
        if (command === 'create_workspace_folder') return args.folder;
        if (/_workspace_(?:file|entry)$/.test(command)) return fileCommand(command, args);
        if (command === 'list_storage_locations') return [{ id: 'g', label: 'Google Drive' }, { id: 'o', label: 'OneDrive' }];
        if (command === 'pick_export_path') return { token: 'export-token', kind: 'export' };
        if (command === 'export_textpack') return { embedded: 2, skipped: ['missing.png (file not found)'] };
        if (command === 'write_text_export') { fixture.exported = args.contents as string; return; }
      }
      throw new Error(`Unimplemented simulated IPC: ${command}`);
    },
  },
});
const { layout } = await import('../../src/lib/layout-policy.svelte');
layout.start();
const { default: App } = await import('../../src/App.svelte');
mount(App, { target: document.querySelector<HTMLElement>('#app')! });
