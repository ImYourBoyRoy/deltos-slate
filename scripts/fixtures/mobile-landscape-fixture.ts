/**
 * Actual application UI with simulated IPC, mounted the way src/main.ts does
 * (layout.start() first) so `<html data-layout>` is published. Used by
 * scripts/mobile_landscape_browser.mjs. Never a native filesystem test.
 */
import { mount } from 'svelte';
import '../../src/styles.css';
import { layout } from '../../src/lib/layout-policy.svelte';
import type { OpenedDocument, RenderedSource } from '../../src/lib/types';
import { installSplitProbe } from './split-probe';

const callbacks = new Map<number, (value: unknown) => void>();
const events = new Map<string, number>();
let callbackId = 0;
const sections = Array.from({ length: 14 }, (_, index) => `## Section ${index + 1}\n\nParagraph ${index + 1} of the landscape fixture. It is long enough to wrap onto more than one line in a narrow reading column so that the rendered pane has to scroll. Markdown source stays authoritative while the rendered view stays inert.\n\nSecond paragraph ${index + 1} adds more height for scrolling checks.`);
/** `?docs=N` opens N documents: the first is the landscape fixture, the rest are short notes. */
const docCount = Math.max(1, Number(new URLSearchParams(location.search).get('docs') ?? '1'));
const noteSource = (index: number) => `# Notes ${index}\n\nBody of notes ${index}.`;
const fixture = {
  source: ['# Landscape fixture', '', 'Editable landscape paragraph.', '', '![Figure one](figure.svg)', '', ...sections.flatMap((section) => [section, ''])].join('\n').trimEnd(),
  saved: '', recovery: '', calls: [] as string[], failRecovery: false,
  delaySave: 0, exited: false, failRender: false,
  emit(name: string, payload: unknown = null) {
    const handler = events.get(name);
    if (handler) callbacks.get(handler)?.({ event: name, id: handler, payload });
  },
};
fixture.saved = fixture.source;
const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const encoder = new TextEncoder();
async function render(source: string): Promise<RenderedSource> {
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(source)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const spans = [];
  const html = [];
  const headings = [];
  for (const match of source.matchAll(/[^\n]+/g)) {
    const text = match[0]; const from = match.index;
    const heading = /^#{1,6} /.exec(text); const level = heading ? heading[0].length - 1 : 0;
    const image = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(text);
    const mapId = `fixture-${from}`;
    const line = source.slice(0, from).split('\n').length;
    spans.push({ mapId, kind: heading ? 'heading' : 'paragraph', sourceByteStart: encoder.encode(source.slice(0, from)).length, sourceByteEnd: encoder.encode(source.slice(0, from + text.length)).length, attrs: heading ? { level } : {} });
    const tag = heading ? `h${level}` : 'p';
    const body = heading ? escapeHtml(text.slice(level + 1)) : image ? `<img src="${escapeHtml(image[2] ?? '')}" alt="${escapeHtml(image[1] ?? '')}">` : escapeHtml(text);
    if (heading) headings.push({ level, text: text.slice(level + 1), slug: text.slice(level + 1).toLowerCase().replaceAll(' ', '-') });
    html.push(`<${tag} data-sourcepos="${line}:1-${line}:${text.length}">${body}</${tag}>`);
  }
  return { html: html.join(''), headings, links: [], issues: [], sourceMap: { version: 1, sourceHash: `sha256:${hash}`, spans } };
}
async function opened(source = fixture.source, token = 'review-token'): Promise<OpenedDocument> {
  const note = /^notes-(\d+)$/.exec(token);
  if (note) {
    const text = noteSource(Number(note[1]));
    return { id: token, title: `Notes ${note[1]}`, source: text, revision: 'baseline', meta: { path: `/simulated/notes-${note[1]}.md`, fileName: `notes-${note[1]}.md`, bytes: text.length, encoding: 'utf-8', lineEnding: 'LF', finalNewline: false, profile: 'github' }, ...await render(text) };
  }
  return { id: 'review-doc', title: 'Landscape fixture', source, revision: 'baseline', meta: { path: '/simulated/landscape.md', fileName: 'landscape.md', bytes: source.length, encoding: 'utf-8', lineEnding: 'LF', finalNewline: false, profile: 'github' }, ...await render(source) };
}
const appSettings = new Map<string, unknown>();
installSplitProbe(async () => ({ source: fixture.source, sourceMap: (await render(fixture.source)).sourceMap }), appSettings);
const figure = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="640" height="360" fill="#2d6cdf"/><circle cx="320" cy="180" r="110" fill="#f0c37d"/><text x="320" y="190" text-anchor="middle" font-size="36" fill="#111">Figure</text></svg>`;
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
      if (command === 'plugin:window|set_title') return;
      if (command === 'get_recent_documents') return new URLSearchParams(location.search).has('recents') ? ['/simulated/notes/Landscape fixture.md', '/simulated/notes/Project plan.md', '/simulated/notes/Reading list.md', '/simulated/work/Release checklist.md'] : [];
      if (command === 'get_recent_previews') return [{ path: '/simulated/notes/Project plan.md', title: 'Project plan', excerpt: 'Milestones, owners and dates for the spring release, with the open questions at the end.', modified: Math.floor(Date.now() / 1000) - 7200, missing: false }];
      if (command === 'list_versions') return [];
      if (command === 'get_app_setting') return appSettings.get(args.key as string) ?? null;
      if (command === 'set_app_setting') { appSettings.set(args.key as string, args.value); return; }
      if (command === 'plugin:store|load') return 1;
      if (command === 'plugin:store|get') return [null, false];
      if (command === 'plugin:store|set') return;
      if (command === 'plugin:app|version') return '1.1.2';
      if (command === 'startup_paths') return new URLSearchParams(location.search).has('welcome') ? [] : [{ token: 'review-token', kind: 'document' }, ...Array.from({ length: docCount - 1 }, (_unused, index) => ({ token: `notes-${index + 2}`, kind: 'document' }))];
      if (command === 'open_document_grant') return String(args.token).startsWith('notes-') ? opened('', String(args.token)) : opened(fixture.saved);
      if (command === 'read_document') return String(args.documentId).startsWith('notes-') ? opened('', String(args.documentId)) : opened(fixture.saved);
      if (command === 'acceptance_context') return { enabled: false };
      if (command === 'list_recovery') return [];
      if (command === 'render_source') { if (fixture.failRender) throw 'Render worker unavailable'; if (args.documentId) fixture.source = args.source as string; return render(args.source as string); }
      if (command === 'resolve_asset') return { assetId: 'figure', dataUri: `data:image/svg+xml;base64,${btoa(figure)}`, mime: 'image/svg+xml' };
      if (command === 'validate_recent_document_paths') return (args.paths as string[] | undefined) ?? [];
      if (command === 'lint_document_references') return [];
      if (command === 'save_recovery') { if (fixture.failRecovery) throw 'Simulated full disk'; fixture.recovery = args.source as string; return; }
      if (command === 'clear_recovery' || command === 'discard_recovery') { fixture.recovery = ''; return; }
      if (command === 'save_document') { await new Promise((resolve) => setTimeout(resolve, fixture.delaySave)); fixture.saved = args.source as string; const doc = await opened(fixture.saved); return { revision: 'saved', meta: doc.meta }; }
      if (command === 'complete_shutdown') { fixture.exited = true; return; }
      if (command === 'inspect_document') return { diskSource: fixture.saved, currentRevision: 'baseline', diskMeta: (await opened()).meta };
      if (command === 'pick_save_path') return null;
      if (command === 'close_document' || command === 'set_update_shutdown_approval') return;
      if (command === 'plugin:updater|check') return null;
      throw new Error(`Unimplemented simulated IPC: ${command}`);
    },
  },
});
layout.start();
const { default: App } = await import('../../src/App.svelte');
mount(App, { target: document.querySelector<HTMLElement>('#app')! });
