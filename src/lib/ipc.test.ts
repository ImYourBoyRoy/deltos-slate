import { beforeEach, describe, expect, it, vi } from 'vitest';

const core = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => core);
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

import { defined } from '../test-support';
import { lintDocumentReferences, openDocumentGrant, readDocument, readImportGrant, renderSource, saveClipboardImage } from './ipc';
import { encodeOpenedDocumentFrame, encodeRenderedSourceFrame } from './rendered-frame';
import type { MappedSpan, OpenedDocument, RenderedSource } from './types';

describe('binary IPC wrappers', () => {
  beforeEach(() => core.invoke.mockReset());

  it('sends clipboard images as a raw body with percent-encoded headers', async () => {
    core.invoke.mockResolvedValueOnce({ relativePath: 'a.png', cleanupToken: 't' });
    await saveClipboardImage('id:abc', [1, 2, 3], 'png', 'my docs/ünï');

    const [command, body, options] = defined(core.invoke.mock.calls[0], 'invoke call');
    expect(command).toBe('save_clipboard_image');
    expect(body).toBeInstanceOf(Uint8Array);
    expect([...(body as Uint8Array)]).toEqual([1, 2, 3]);
    expect(options.headers).toEqual({
      documentId: 'id%3Aabc',
      extension: 'png',
      assetFolder: encodeURIComponent('my docs/ünï'),
    });
    expect(Object.values(options.headers as Record<string, string>).every((value) => /^[\x20-\x7e]*$/.test(value))).toBe(true);
  });

  it('passes a Uint8Array body through without copying it into a JSON array', async () => {
    core.invoke.mockResolvedValueOnce({});
    const bytes = new Uint8Array([9, 8]);
    await saveClipboardImage('doc', bytes, 'png', 'assets');
    expect(defined(core.invoke.mock.calls[0], 'invoke call')[1]).toBe(bytes);
  });

  it('returns import bytes from a binary response as a Uint8Array', async () => {
    core.invoke.mockResolvedValueOnce(new Uint8Array([104, 105]).buffer);
    const bytes = await readImportGrant('token');
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(bytes)).toBe('hi');
  });
});

describe('rendered-output frames', () => {
  beforeEach(() => core.invoke.mockReset());
  const spans: MappedSpan[] = [
    { mapId: 'map-paragraph-0-5-0', kind: 'paragraph', sourceByteStart: 0, sourceByteEnd: 5, attrs: {} },
    { mapId: 'map-link-1-4-0', kind: 'link', sourceByteStart: 1, sourceByteEnd: 4, attrs: { target: 'a.md' } },
    { mapId: 'map-image-6-9-0', kind: 'image', sourceByteStart: 6, sourceByteEnd: 9, attrs: { src: 'p.png' } },
  ];
  const rendered: RenderedSource = {
    html: '<p data-sourcepos="1:1-1:5">hello</p>',
    headings: [],
    links: [],
    issues: [],
    sourceMap: { version: 1, sourceHash: 'h', spans },
  };
  const opened: OpenedDocument = {
    ...rendered,
    id: 'doc',
    title: 'T',
    source: 'hello',
    revision: 'r',
    meta: { path: 'a.md', fileName: 'a.md', bytes: 5, encoding: 'UTF-8', lineEnding: 'LF', finalNewline: false, profile: 'github' },
  };
  const asBuffer = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

  it('decodes binary open and render responses into the usual document shapes', async () => {
    core.invoke.mockResolvedValueOnce(asBuffer(encodeOpenedDocumentFrame(opened)));
    const document = await openDocumentGrant('token');
    expect(document.source).toBe('hello');
    expect(document.html).toBe(rendered.html);
    expect(document.sourceMap.spans).toEqual(spans);

    core.invoke.mockResolvedValueOnce(asBuffer(encodeRenderedSourceFrame(rendered)));
    const next = await renderSource('hello');
    expect(next.sourceMap.spans).toEqual(spans);
    expect('source' in next).toBe(false);
  });

  it('still accepts JSON-shaped results from simulated IPC', async () => {
    core.invoke.mockResolvedValueOnce(opened);
    expect(await readDocument('doc')).toBe(opened);
  });

  it('rejects a frame from a newer native build with a clear error', async () => {
    const bytes = encodeOpenedDocumentFrame(opened);
    bytes[4] = 9;
    core.invoke.mockResolvedValueOnce(asBuffer(bytes));
    await expect(openDocumentGrant('token')).rejects.toThrow(/Unsupported rendered frame version 9/);
  });

  it('sends only link and image spans for the reference lint', async () => {
    core.invoke.mockResolvedValueOnce([]);
    await lintDocumentReferences('doc', opened.sourceMap, 'github', 'githubReadme');
    const [, payload] = defined(core.invoke.mock.calls[0], 'invoke call');
    const sent = (payload as { sourceMap: { spans: MappedSpan[] } }).sourceMap;
    expect(sent.spans.map((span) => span.kind)).toEqual(['link', 'image']);
    expect(JSON.parse(JSON.stringify(sent)).spans).toHaveLength(2);
  });
});
