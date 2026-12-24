// ./src/lib/rendered-frame.test.ts
/// <reference types="node" />
// Cross-language contract: the Rust encoder (src-tauri/src/render_frame.rs)
// wrote the golden files; this decoder and the TS encoder must agree with them.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decodeOpenedDocumentFrame,
  decodeRenderedSourceFrame,
  encodeOpenedDocumentFrame,
  encodeRenderedSourceFrame,
} from './rendered-frame';
import { mappedSpanForId } from './source-map';
import { ArraySpanTable, spanTableFor } from './span-table';
import type { MappedSpan, OpenedDocument, SourceMap } from './types';

const FRAME_HEADER_BYTES = 28;
const golden = (name: string) => readFileSync(join(process.cwd(), 'src-tauri/test-fixtures/rendered-frame', name));
const openedBytes = new Uint8Array(golden('opened.bin'));
const renderedBytes = new Uint8Array(golden('rendered.bin'));
const openedJson = JSON.parse(golden('opened.json').toString('utf8')) as OpenedDocument;

/** Header JSON compares semantically (key order is a serializer detail); the binary sections byte for byte. */
function expectSameFrame(actual: Uint8Array, expected: Uint8Array) {
  const headerLength = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
  const header = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + headerLength(bytes)))) as unknown;
  const tail = (bytes: Uint8Array) => Buffer.from(bytes.subarray(FRAME_HEADER_BYTES + headerLength(bytes)));
  expect(header(actual)).toEqual(header(expected));
  // Magic, version, kind and the source/html/map lengths are the same bytes.
  expect(Buffer.from(actual.subarray(0, 8))).toEqual(Buffer.from(expected.subarray(0, 8)));
  expect(Buffer.from(actual.subarray(12, FRAME_HEADER_BYTES))).toEqual(Buffer.from(expected.subarray(12, FRAME_HEADER_BYTES)));
  expect(tail(actual)).toEqual(tail(expected));
}

function materialize(map: SourceMap): MappedSpan[] {
  const table = spanTableFor(map);
  return Array.from({ length: table.length }, (_unused, index) => table.spanAt(index));
}

describe('rendered frame golden contract', () => {
  it('decodes the Rust-encoded opened document to the serde JSON', () => {
    const decoded = decodeOpenedDocumentFrame(openedBytes);
    const { sourceMap, ...rest } = decoded;
    const { sourceMap: expectedMap, ...expectedRest } = openedJson;
    expect(rest).toEqual(expectedRest);
    expect(sourceMap.version).toBe(expectedMap.version);
    expect(sourceMap.sourceHash).toBe(expectedMap.sourceHash);
    expect(materialize(sourceMap)).toEqual(expectedMap.spans);
    expect(sourceMap.spans.length).toBe(expectedMap.spans.length);
    expect(decoded.blocks?.length).toBeGreaterThan(0);
  });

  it('exposes the same spans through the lazy array view', () => {
    const decoded = decodeOpenedDocumentFrame(openedBytes);
    const expected = openedJson.sourceMap.spans;
    expect([...decoded.sourceMap.spans]).toEqual(expected);
    expect(decoded.sourceMap.spans.map((span) => span.mapId)).toEqual(expected.map((span) => span.mapId));
    expect(decoded.sourceMap.spans.filter((span) => span.kind === 'heading')).toEqual(expected.filter((span) => span.kind === 'heading'));
  });

  it('re-encodes the golden JSON to the Rust bytes (header compared as JSON)', () => {
    expectSameFrame(encodeOpenedDocumentFrame(openedJson), openedBytes);
  });

  it('round-trips the rendered-source frame and reproduces Rust bytes', () => {
    const decoded = decodeRenderedSourceFrame(renderedBytes);
    expect(decoded.renderStrategy).toBe('incremental');
    expect(decoded.html).toBe(openedJson.html);
    expect(materialize(decoded.sourceMap)).toEqual(openedJson.sourceMap.spans);
    expect(decoded.blocks).toEqual(openedJson.blocks);
    expectSameFrame(encodeRenderedSourceFrame(decoded), renderedBytes);
  });

  it('answers id, range and kind queries like an array-backed table', () => {
    const packed = decodeOpenedDocumentFrame(openedBytes).sourceMap;
    const plain = new ArraySpanTable(openedJson.sourceMap.spans);
    const table = spanTableFor(packed);
    expect(table.length).toBe(plain.length);
    for (let index = 0; index < plain.length; index += 1) {
      const id = plain.idAt(index);
      expect(table.idAt(index)).toBe(id);
      expect(table.indexOfId(id)).toBe(plain.indexOfId(id));
      expect(table.indicesAtRange(plain.startAt(index), plain.endAt(index))).toEqual(plain.indicesAtRange(plain.startAt(index), plain.endAt(index)));
      expect(mappedSpanForId(packed, id)).toEqual(plain.spanAt(index));
    }
    expect(table.indicesOfKind('link')).toEqual(plain.indicesOfKind('link'));
    expect(table.indicesOfKind('missing')).toEqual([]);
    expect(table.indexOfId('map-paragraph-9999-9999-0')).toBe(-1);
    expect(table.indexOfId('not a map id')).toBe(-1);
    expect(table.spanAt(3)).toBe(table.spanAt(3));
  });

  it('rejects unknown magic, versions and truncated frames with clear errors', () => {
    const wrongVersion = Uint8Array.from(openedBytes);
    wrongVersion[4] = 2;
    expect(() => decodeOpenedDocumentFrame(wrongVersion)).toThrow(/Unsupported rendered frame version 2/);
    const wrongMagic = Uint8Array.from(openedBytes);
    wrongMagic[0] = 0x58;
    expect(() => decodeOpenedDocumentFrame(wrongMagic)).toThrow(/bad magic/);
    expect(() => decodeOpenedDocumentFrame(openedBytes.subarray(0, openedBytes.length - 5))).toThrow(/does not match/);
    expect(() => decodeRenderedSourceFrame(openedBytes)).toThrow(/not a rendered source/);
    expect(() => decodeOpenedDocumentFrame(renderedBytes)).toThrow(/not an opened document/);
  });

  it('accepts the number-array form some webviews use for binary IPC', () => {
    const decoded = decodeOpenedDocumentFrame(Array.from(openedBytes));
    expect(decoded.id).toBe(openedJson.id);
  });
});

describe('source-map ids that are not derivable', () => {
  const span = (mapId: string, kind: string, start: number, end: number, attrs: Record<string, unknown> = {}): MappedSpan => ({
    mapId, kind, sourceByteStart: start, sourceByteEnd: end, attrs: attrs as MappedSpan['attrs'],
  });
  const document = (spans: MappedSpan[]): OpenedDocument => ({
    ...openedJson,
    sourceMap: { version: 1, sourceHash: 'h', spans },
  });

  it('round-trips explicit ids, repeated occurrences and out-of-order spans', () => {
    const spans = [
      span('map-paragraph-10-20-0', 'paragraph', 10, 20),
      span('custom', 'paragraph', 5, 6, { n: 1, neg: -4, f: 1.5, t: true, z: null, s: 'é' }),
      span('map-paragraph-10-20-2', 'paragraph', 10, 20),
      span('map-link-0-3-0', 'link', 0, 3, { href: 'a.md' }),
      span('map-html_link-0-0-0', 'html_link', 0, 0),
      span('map-html_block-40-80-0', 'html_block', 40, 80),
      span('map-html_block-40-80-0#html-link-0', 'html_link', 44, 60, { parentMapId: 'map-html_block-40-80-0', href: 'x' }),
    ];
    const decoded = decodeOpenedDocumentFrame(encodeOpenedDocumentFrame(document(spans)));
    expect(materialize(decoded.sourceMap)).toEqual(spans);
    const table = spanTableFor(decoded.sourceMap);
    for (const [index, entry] of spans.entries()) expect(table.indexOfId(entry.mapId)).toBe(index);
  });

  it('refuses to encode a span that ends before it starts', () => {
    expect(() => encodeOpenedDocumentFrame(document([span('x', 'k', 9, 3)]))).toThrow(/ends before/);
  });
});

describe('sourcepos packing', () => {
  const rendered = (html: string) => ({
    html,
    headings: [],
    links: [],
    issues: [],
    sourceMap: { version: 1, sourceHash: 'h', spans: [] },
  });
  const flagsOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset).getUint16(6, true);

  it('restores the exact HTML, including non-canonical attributes and multi-byte text', () => {
    const html = '<p data-sourcepos="1:1-1:5">a</p>\n<p data-sourcepos="3:1-9:80">é日本</p>\n<p data-sourcepos="05:1-9:2">x</p><p data-sourcepos="12:3-12:4"></p>';
    const bytes = encodeRenderedSourceFrame(rendered(html));
    expect(flagsOf(bytes)).toBe(1);
    expect(decodeRenderedSourceFrame(bytes).html).toBe(html);
  });

  it('round-trips numbers across every decimal width', () => {
    const numbers = [0, 9, 10, 99, 100, 999, 1000, 9999, 10000, 99999, 100000, 999999, 1000000, 12345678, 4294967294];
    const html = numbers.map((value, index) => `<p data-sourcepos="${value}:${index}-${value + 1}:${value}">x</p>`).join('');
    expect(decodeRenderedSourceFrame(encodeRenderedSourceFrame(rendered(html))).html).toBe(html);
  });

  it('skips packing when a marker byte is already present or the range runs backwards', () => {
    for (const html of ['<p data-sourcepos="1:1-1:5">\u0001</p>', '<p data-sourcepos="5:1-2:1">x</p>', '<p>none</p>']) {
      const bytes = encodeRenderedSourceFrame(rendered(html));
      expect(flagsOf(bytes)).toBe(0);
      expect(decodeRenderedSourceFrame(bytes).html).toBe(html);
    }
  });

  it('keeps block ranges in restored-HTML coordinates', () => {
    const first = '<p data-sourcepos="1:1-1:5">é</p>\n';
    const second = '<p data-sourcepos="3:1-3:9">b</p>\n';
    const bytes = encodeRenderedSourceFrame({
      ...rendered(first + second),
      blocks: [{ mapId: 'a', html: first }, { mapId: 'b', html: second }],
    });
    const decoded = decodeRenderedSourceFrame(bytes);
    expect(decoded.blocks).toEqual([{ mapId: 'a', html: first }, { mapId: 'b', html: second }]);
  });
});

describe('frame size and decode budgets', () => {
  it('keeps the map near a handful of bytes per span and decodes without per-span objects', () => {
    const count = 200_000;
    const spans: MappedSpan[] = [];
    for (let index = 0; index < count; index += 1) {
      const start = index * 12;
      spans.push({
        mapId: `map-${index % 3 === 0 ? 'paragraph' : 'text'}-${start}-${start + 10}-0`,
        kind: index % 3 === 0 ? 'paragraph' : 'text',
        sourceByteStart: start,
        sourceByteEnd: start + 10,
        attrs: {},
      });
    }
    const source = 'x'.repeat(count * 12);
    const bytes = encodeRenderedSourceFrame({
      html: '<p>x</p>',
      headings: [],
      links: [],
      issues: [],
      sourceMap: { version: 1, sourceHash: 'h', spans },
    });
    // JSON carried ~120 bytes per span; the columns need about 3.
    expect(bytes.length).toBeLessThan(count * 6);
    expect(bytes.length).toBeLessThan(source.length / 2);

    const started = performance.now();
    const decoded = decodeRenderedSourceFrame(bytes);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(2_000);
    const table = spanTableFor(decoded.sourceMap);
    expect(table.length).toBe(count);
    expect(table.idAt(99_999)).toBe(spans[99_999]!.mapId);
    expect(table.indexOfId(spans[123_456]!.mapId)).toBe(123_456);
    expect(table.spanAt(5)).toEqual(spans[5]);
  }, 30_000);
});
