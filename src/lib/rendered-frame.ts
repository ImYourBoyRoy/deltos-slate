// ./src/lib/rendered-frame.ts
// Decoder and test/fixture encoder for the native `MDRF` rendered-output frame.
// The byte layout is specified in src-tauri/src/render_frame.rs; golden files
// under src-tauri/test-fixtures/rendered-frame/ pin both codecs to each other.

import { packedSourceMap, type PackedSpanColumns } from './span-table';
import type { MappedSpan, OpenedDocument, RenderedBlock, RenderedSource, SourceMapAttribute } from './types';

export const FRAME_MAGIC = 'MDRF';
export const FRAME_VERSION = 1;
export const FRAME_KIND_OPENED = 1;
export const FRAME_KIND_RENDERED = 2;
const FIXED_HEADER = 28;
const FLAG_SOURCEPOS = 1;
const SOURCEPOS_ATTR = ' data-sourcepos="';
const SOURCEPOS_MARKER = 1;
const U32_MAX = 4294967295;

const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const encoder = new TextEncoder();

interface FrameHeaderBlock { mapId: string; htmlStart: number; htmlEnd: number }
interface FrameHeaderBase {
  headings: OpenedDocument['headings'];
  links: OpenedDocument['links'];
  issues: OpenedDocument['issues'];
  sourceMap: { version: number; sourceHash: string };
  blocks?: FrameHeaderBlock[];
}

function bytesOf(input: ArrayBuffer | ArrayBufferView | readonly number[]): Uint8Array {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  // Older webviews hand binary IPC back as a number array.
  return Uint8Array.from(input as readonly number[]);
}

class Reader {
  cursor = 0;
  constructor(readonly bytes: Uint8Array) {}

  varint(): number {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = this.bytes[this.cursor++];
      if (byte === undefined) throw new Error('Rendered frame is truncated');
      value += (byte & 0x7f) * scale;
      if ((byte & 0x80) === 0) return value;
      scale *= 128;
    }
  }

  text(): string {
    const length = this.varint();
    const value = decoder.decode(this.bytes.subarray(this.cursor, this.cursor + length));
    this.cursor += length;
    return value;
  }
}

function decodeMap(bytes: Uint8Array): PackedSpanColumns {
  const reader = new Reader(bytes);
  const kindNames: string[] = [];
  for (let remaining = reader.varint(); remaining > 0; remaining -= 1) kindNames.push(reader.text());
  const count = reader.varint();
  if (reader.cursor + count > bytes.length) throw new Error('Rendered frame map is truncated');
  const kinds = bytes.slice(reader.cursor, reader.cursor + count);
  reader.cursor += count;
  for (const kind of kinds) {
    if (kind >= kindNames.length) throw new Error('Rendered frame references an unknown span kind');
  }
  const starts = new Uint32Array(count);
  let start = 0;
  let sortedPrefix = count;
  for (let index = 0; index < count; index += 1) {
    const zigzag = reader.varint();
    const delta = zigzag % 2 === 0 ? zigzag / 2 : -(zigzag + 1) / 2;
    if (delta < 0 && sortedPrefix === count) sortedPrefix = index;
    start += delta;
    starts[index] = start;
  }
  const ends = new Uint32Array(count);
  for (let index = 0; index < count; index += 1) ends[index] = starts[index]! + reader.varint();

  const occurrences = new Map<number, number>();
  let index = 0;
  for (let remaining = reader.varint(); remaining > 0; remaining -= 1) {
    index += reader.varint();
    occurrences.set(index, reader.varint());
  }
  const subs = new Map<number, { parent: number; ordinal: number }>();
  index = 0;
  for (let remaining = reader.varint(); remaining > 0; remaining -= 1) {
    index += reader.varint();
    subs.set(index, { parent: reader.varint(), ordinal: reader.varint() });
  }
  const explicitIds = new Map<number, string>();
  index = 0;
  for (let remaining = reader.varint(); remaining > 0; remaining -= 1) {
    index += reader.varint();
    explicitIds.set(index, reader.text());
  }
  const attrKeys: string[] = [];
  for (let remaining = reader.varint(); remaining > 0; remaining -= 1) attrKeys.push(reader.text());
  const attrCount = reader.varint();
  const attrIndices = new Uint32Array(attrCount);
  const attrOffsets = new Uint32Array(attrCount);
  index = 0;
  for (let item = 0; item < attrCount; item += 1) {
    index += reader.varint();
    const length = reader.varint();
    attrIndices[item] = index;
    attrOffsets[item] = reader.cursor;
    reader.cursor += length;
  }
  if (reader.cursor > bytes.length) throw new Error('Rendered frame attributes are truncated');
  return { kindNames, kinds, starts, ends, sortedPrefix, occurrences, subs, explicitIds, attrKeys, attrIndices, attrOffsets, attrBytes: bytes };
}

interface Sections {
  kind: number;
  header: string;
  source: Uint8Array;
  /** HTML bytes exactly as Rust produced them (sourcepos attributes restored). */
  html: Uint8Array;
  map: Uint8Array;
}

/** Inverse of the encoder's sourcepos packing: put every attribute back at its marker. */
const SOURCEPOS_ATTR_BYTES = Uint8Array.from(SOURCEPOS_ATTR, (character) => character.charCodeAt(0));

function decimalLength(value: number): number {
  if (value < 10) return 1;
  if (value < 100) return 2;
  if (value < 1000) return 3;
  if (value < 10000) return 4;
  if (value < 100000) return 5;
  let length = 6;
  for (let rest = Math.floor(value / 1000000); rest > 0; rest = Math.floor(rest / 10)) length += 1;
  return length;
}

/** Write `value` as ASCII decimal at `at`; returns the next offset. */
function writeDecimal(out: Uint8Array, at: number, value: number): number {
  const length = decimalLength(value);
  let rest = value;
  for (let index = at + length - 1; index >= at; index -= 1) {
    out[index] = 48 + (rest % 10);
    rest = Math.floor(rest / 10);
  }
  return at + length;
}

function restoreSourcepos(stripped: Uint8Array, table: Uint8Array): Uint8Array {
  const reader = new Reader(table);
  const count = reader.varint();
  const values = new Uint32Array(count * 4);
  let line = 0;
  // attribute name + '="' is in SOURCEPOS_ATTR; per attribute add the numbers, ':' '-' ':' and the closing quote.
  let inserted = count * (SOURCEPOS_ATTR.length + 4);
  for (let index = 0; index < count; index += 1) {
    const zigzag = reader.varint();
    line += zigzag % 2 === 0 ? zigzag / 2 : -(zigzag + 1) / 2;
    const startColumn = reader.varint();
    const endLine = line + reader.varint();
    const endColumn = reader.varint();
    const base = index * 4;
    values[base] = line;
    values[base + 1] = startColumn;
    values[base + 2] = endLine;
    values[base + 3] = endColumn;
    inserted += decimalLength(line) + decimalLength(startColumn) + decimalLength(endLine) + decimalLength(endColumn);
  }
  if (reader.cursor !== table.length) throw new Error('Rendered frame sourcepos table is malformed');
  const out = new Uint8Array(stripped.length - count + inserted);
  let from = 0;
  let to = 0;
  for (let index = 0; index < count; index += 1) {
    const marker = stripped.indexOf(SOURCEPOS_MARKER, from);
    if (marker < 0) throw new Error('Rendered frame sourcepos markers are missing');
    out.set(stripped.subarray(from, marker), to);
    to += marker - from;
    from = marker + 1;
    out.set(SOURCEPOS_ATTR_BYTES, to);
    to += SOURCEPOS_ATTR_BYTES.length;
    const base = index * 4;
    to = writeDecimal(out, to, values[base]!);
    out[to++] = 58; // ':'
    to = writeDecimal(out, to, values[base + 1]!);
    out[to++] = 45; // '-'
    to = writeDecimal(out, to, values[base + 2]!);
    out[to++] = 58;
    to = writeDecimal(out, to, values[base + 3]!);
    out[to++] = 34; // '"'
  }
  if (stripped.indexOf(SOURCEPOS_MARKER, from) >= 0) throw new Error('Rendered frame has unexpected sourcepos markers');
  out.set(stripped.subarray(from), to);
  return out;
}

function readSections(input: ArrayBuffer | ArrayBufferView | readonly number[]): Sections {
  const bytes = bytesOf(input);
  if (bytes.length < FIXED_HEADER || decoder.decode(bytes.subarray(0, 4)) !== FRAME_MAGIC) {
    throw new Error('Not a rendered frame (bad magic)');
  }
  const version = bytes[4]!;
  if (version !== FRAME_VERSION) {
    throw new Error(`Unsupported rendered frame version ${version}; this build understands version ${FRAME_VERSION}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = view.getUint32(8, true);
  const sourceLength = view.getUint32(12, true);
  const htmlLength = view.getUint32(16, true);
  const mapLength = view.getUint32(20, true);
  const positionLength = view.getUint32(24, true);
  if (FIXED_HEADER + headerLength + sourceLength + htmlLength + mapLength + positionLength !== bytes.length) {
    throw new Error('Rendered frame length does not match its sections');
  }
  const flags = view.getUint16(6, true);
  let cursor = FIXED_HEADER;
  const take = (length: number) => { const part = bytes.subarray(cursor, cursor + length); cursor += length; return part; };
  const kind = bytes[5]!;
  const header = decoder.decode(take(headerLength));
  const source = take(sourceLength);
  const sentHtml = take(htmlLength);
  const map = take(mapLength);
  const positions = take(positionLength);
  const html = flags & FLAG_SOURCEPOS ? restoreSourcepos(sentHtml, positions) : sentHtml;
  return { kind, header, source, html, map };
}

function blocksFrom(header: FrameHeaderBase, htmlBytes: Uint8Array, html: string): RenderedBlock[] | undefined {
  if (!header.blocks?.length) return undefined;
  // Pure ASCII HTML: byte offsets are string offsets, so blocks are cheap slices.
  const ascii = html.length === htmlBytes.length;
  return header.blocks.map((block) => ({
    mapId: block.mapId,
    html: ascii ? html.slice(block.htmlStart, block.htmlEnd) : decoder.decode(htmlBytes.subarray(block.htmlStart, block.htmlEnd)),
  }));
}

export function decodeOpenedDocumentFrame(input: ArrayBuffer | ArrayBufferView | readonly number[]): OpenedDocument {
  const sections = readSections(input);
  if (sections.kind !== FRAME_KIND_OPENED) throw new Error('Rendered frame is not an opened document');
  const { blocks: _blocks, sourceMap, ...header } = JSON.parse(sections.header) as FrameHeaderBase & Record<string, unknown>;
  const html = decoder.decode(sections.html);
  const blocks = blocksFrom({ ...header, sourceMap, blocks: _blocks } as FrameHeaderBase, sections.html, html);
  return {
    ...(header as unknown as Omit<OpenedDocument, 'source' | 'html' | 'sourceMap' | 'blocks'>),
    source: decoder.decode(sections.source),
    html,
    sourceMap: packedSourceMap(sourceMap.version, sourceMap.sourceHash, decodeMap(sections.map)),
    ...(blocks ? { blocks } : {}),
  };
}

export function decodeRenderedSourceFrame(input: ArrayBuffer | ArrayBufferView | readonly number[]): RenderedSource {
  const sections = readSections(input);
  if (sections.kind !== FRAME_KIND_RENDERED) throw new Error('Rendered frame is not a rendered source');
  const { blocks: headerBlocks, sourceMap, ...header } = JSON.parse(sections.header) as FrameHeaderBase & Record<string, unknown>;
  const html = decoder.decode(sections.html);
  const blocks = blocksFrom({ ...header, sourceMap, blocks: headerBlocks } as FrameHeaderBase, sections.html, html);
  return {
    ...(header as unknown as Omit<RenderedSource, 'html' | 'sourceMap' | 'blocks'>),
    html,
    sourceMap: packedSourceMap(sourceMap.version, sourceMap.sourceHash, decodeMap(sections.map)),
    ...(blocks ? { blocks } : {}),
  };
}

/** True for values the native side sends as binary IPC. */
export function isFrameBuffer(value: unknown): value is ArrayBuffer | ArrayBufferView | number[] {
  return value instanceof ArrayBuffer || ArrayBuffer.isView(value) || (Array.isArray(value) && value.every((item) => typeof item === 'number'));
}

// ---------------------------------------------------------------------------
// Encoder (fixtures and tests). Mirrors src-tauri/src/render_frame.rs exactly.
// ---------------------------------------------------------------------------

/** Append without spreading: argument spreads overflow the stack for large columns. */
function append(target: number[], source: readonly number[]): void {
  for (let index = 0; index < source.length; index += 1) target.push(source[index]!);
}

class Writer {
  bytes: number[] = [];
  varint(value: number): void {
    let rest = value;
    while (rest >= 0x80) {
      this.bytes.push((rest % 0x80) | 0x80);
      rest = Math.floor(rest / 0x80);
    }
    this.bytes.push(rest);
  }
  zigzag(value: number): void {
    this.varint(value < 0 ? -value * 2 - 1 : value * 2);
  }
  text(value: string): void {
    const encoded = encoder.encode(value);
    this.varint(encoded.length);
    for (const byte of encoded) this.bytes.push(byte);
  }
}

class Interner {
  order: string[] = [];
  index = new Map<string, number>();
  intern(value: string): number {
    const found = this.index.get(value);
    if (found !== undefined) return found;
    this.order.push(value);
    this.index.set(value, this.order.length - 1);
    return this.order.length - 1;
  }
}

function writeAttrValue(writer: Writer, value: unknown): void {
  if (value === null || value === undefined) writer.bytes.push(0);
  else if (value === false) writer.bytes.push(1);
  else if (value === true) writer.bytes.push(2);
  else if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= 0) { writer.bytes.push(3); writer.varint(value); }
    else if (Number.isInteger(value)) { writer.bytes.push(5); writer.zigzag(value); }
    else {
      writer.bytes.push(6);
      const buffer = new Uint8Array(8);
      new DataView(buffer.buffer).setFloat64(0, value, true);
      writer.bytes.push(...buffer);
    }
  } else if (typeof value === 'string') { writer.bytes.push(4); writer.text(value); }
  else { writer.bytes.push(7); writer.text(JSON.stringify(value)); }
}

type SpanInput = Pick<MappedSpan, 'mapId' | 'kind' | 'sourceByteStart' | 'sourceByteEnd'> & { attrs?: Record<string, unknown> };

function encodeMap(spans: readonly SpanInput[]): Uint8Array {
  const kinds = new Interner();
  const keys = new Interner();
  const kindColumn: number[] = [];
  const starts = new Writer();
  const lengths = new Writer();
  const occurrences = new Writer();
  const subs = new Writer();
  const explicit = new Writer();
  const attrRecords = new Writer();
  const counts = { occurrences: 0, subs: 0, explicit: 0, attrs: 0 };
  let ids: Map<string, number> | undefined;
  let previousStart = 0;
  let lastOccurrence = 0;
  let lastSub = 0;
  let lastExplicit = 0;
  let lastAttr = 0;

  spans.forEach((span, index) => {
    const kind = kinds.intern(span.kind);
    if (kind > 255) throw new Error('more than 255 span kinds');
    kindColumn.push(kind);
    starts.zigzag(span.sourceByteStart - previousStart);
    previousStart = span.sourceByteStart;
    if (span.sourceByteEnd < span.sourceByteStart) throw new Error('span ends before it starts');
    lengths.varint(span.sourceByteEnd - span.sourceByteStart);

    const prefix = `map-${span.kind}-${span.sourceByteStart}-${span.sourceByteEnd}-`;
    const attrs: [string, unknown][] = Object.entries(span.attrs ?? {}).sort(([left], [right]) => compareUtf8(left, right));
    let shape: 'standard' | 'sub' | 'explicit' = 'explicit';
    let occurrence = 0;
    let parent = 0;
    let ordinal = 0;
    const rest = span.mapId.startsWith(prefix) ? span.mapId.slice(prefix.length) : undefined;
    if (rest !== undefined && /^\d+$/.test(rest) && String(Number(rest)) === rest) {
      shape = 'standard';
      occurrence = Number(rest);
    } else if (span.kind === 'html_link' || span.kind === 'html_image') {
      const marker = span.kind === 'html_link' ? '#html-link-' : '#html-image-';
      const at = span.mapId.lastIndexOf(marker);
      const tail = at >= 0 ? span.mapId.slice(at + marker.length) : '';
      if (at >= 0 && /^\d+$/.test(tail) && String(Number(tail)) === tail) {
        if (!ids) {
          ids = new Map();
          spans.forEach((candidate, position) => { if (!ids!.has(candidate.mapId)) ids!.set(candidate.mapId, position); });
        }
        const parentId = span.mapId.slice(0, at);
        const found = ids.get(parentId);
        if (found !== undefined && attrs.find(([key]) => key === 'parentMapId')?.[1] === parentId) {
          shape = 'sub';
          parent = found;
          ordinal = Number(tail);
        }
      }
    }
    if (shape === 'standard') {
      if (occurrence > 0) {
        occurrences.varint(index - lastOccurrence);
        occurrences.varint(occurrence);
        lastOccurrence = index;
        counts.occurrences += 1;
      }
    } else if (shape === 'sub') {
      subs.varint(index - lastSub);
      subs.varint(parent);
      subs.varint(ordinal);
      lastSub = index;
      counts.subs += 1;
    } else {
      explicit.varint(index - lastExplicit);
      explicit.text(span.mapId);
      lastExplicit = index;
      counts.explicit += 1;
    }

    const written = shape === 'sub' ? attrs.filter(([key]) => key !== 'parentMapId') : attrs;
    if (written.length) {
      const record = new Writer();
      record.varint(written.length);
      for (const [key, value] of written) {
        record.varint(keys.intern(key));
        writeAttrValue(record, value);
      }
      attrRecords.varint(index - lastAttr);
      attrRecords.varint(record.bytes.length);
      append(attrRecords.bytes, record.bytes);
      lastAttr = index;
      counts.attrs += 1;
    }
  });

  const out = new Writer();
  out.varint(kinds.order.length);
  kinds.order.forEach((kind) => out.text(kind));
  out.varint(spans.length);
  append(out.bytes, kindColumn);
  append(out.bytes, starts.bytes);
  append(out.bytes, lengths.bytes);
  out.varint(counts.occurrences);
  append(out.bytes, occurrences.bytes);
  out.varint(counts.subs);
  append(out.bytes, subs.bytes);
  out.varint(counts.explicit);
  append(out.bytes, explicit.bytes);
  out.varint(keys.order.length);
  keys.order.forEach((key) => out.text(key));
  out.varint(counts.attrs);
  append(out.bytes, attrRecords.bytes);
  return Uint8Array.from(out.bytes);
}

/** Rust's BTreeMap orders keys by UTF-8 bytes. */
function compareUtf8(left: string, right: string): number {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) if (a[index] !== b[index]) return a[index]! - b[index]!;
  return a.length - b.length;
}

/** Mirror of render_frame.rs `pack_sourcepos`: strip canonical sourcepos attributes into a table. */
function packSourcepos(html: string): { stripped: string; table: Uint8Array } | null {
  if (html.includes(String.fromCharCode(SOURCEPOS_MARKER)) || !html.includes(SOURCEPOS_ATTR)) return null;
  const canonical = /^(?:0|[1-9]\d*)$/;
  const pieces: string[] = [];
  const table = new Writer();
  let count = 0;
  let previousLine = 0;
  let cursor = 0;
  for (;;) {
    const found = html.indexOf(SOURCEPOS_ATTR, cursor);
    if (found < 0) break;
    const valueStart = found + SOURCEPOS_ATTR.length;
    const valueEnd = html.indexOf('"', valueStart);
    if (valueEnd < 0) break;
    const parts = /^([^:-]*):([^:-]*)-([^:-]*):([^:-]*)$/.exec(html.slice(valueStart, valueEnd));
    const numbers = parts?.slice(1, 5) ?? [];
    const valid = numbers.length === 4 && numbers.every((text) => canonical.test(text) && Number(text) <= U32_MAX);
    if (valid) {
      const [startLine, startColumn, endLine, endColumn] = numbers.map(Number) as [number, number, number, number];
      if (endLine < startLine) return null;
      pieces.push(html.slice(cursor, found), String.fromCharCode(SOURCEPOS_MARKER));
      table.zigzag(startLine - previousLine);
      previousLine = startLine;
      table.varint(startColumn);
      table.varint(endLine - startLine);
      table.varint(endColumn);
      count += 1;
    } else {
      pieces.push(html.slice(cursor, valueEnd + 1));
    }
    cursor = valueEnd + 1;
  }
  if (count === 0) return null;
  pieces.push(html.slice(cursor));
  const out = new Writer();
  out.varint(count);
  append(out.bytes, table.bytes);
  return { stripped: pieces.join(''), table: Uint8Array.from(out.bytes) };
}

function frame(kind: number, header: unknown, source: string, html: string, map: Uint8Array): Uint8Array {
  const headerBytes = encoder.encode(JSON.stringify(header));
  const sourceBytes = encoder.encode(source);
  const packed = packSourcepos(html);
  const htmlBytes = encoder.encode(packed ? packed.stripped : html);
  const positions = packed ? packed.table : new Uint8Array(0);
  const out = new Uint8Array(FIXED_HEADER + headerBytes.length + sourceBytes.length + htmlBytes.length + map.length + positions.length);
  out.set(encoder.encode(FRAME_MAGIC), 0);
  out[4] = FRAME_VERSION;
  out[5] = kind;
  const view = new DataView(out.buffer);
  view.setUint16(6, packed ? FLAG_SOURCEPOS : 0, true);
  view.setUint32(8, headerBytes.length, true);
  view.setUint32(12, sourceBytes.length, true);
  view.setUint32(16, htmlBytes.length, true);
  view.setUint32(20, map.length, true);
  view.setUint32(24, positions.length, true);
  let cursor = FIXED_HEADER;
  for (const part of [headerBytes, sourceBytes, htmlBytes, map, positions]) { out.set(part, cursor); cursor += part.length; }
  return out;
}

function blockRefs(html: string, blocks: readonly RenderedBlock[] | undefined): FrameHeaderBlock[] | undefined {
  if (!blocks?.length) return undefined;
  const htmlBytes = encoder.encode(html);
  let cursor = 0;
  return blocks.map((block) => {
    const bytes = encoder.encode(block.html);
    // Blocks are consecutive fragments of the HTML; find this one at or after the cursor.
    let at = -1;
    outer: for (let start = cursor; start + bytes.length <= htmlBytes.length; start += 1) {
      for (let offset = 0; offset < bytes.length; offset += 1) if (htmlBytes[start + offset] !== bytes[offset]) continue outer;
      at = start;
      break;
    }
    if (at < 0) throw new Error('A rendered block is not part of the HTML');
    cursor = at + bytes.length;
    return { mapId: block.mapId, htmlStart: at, htmlEnd: cursor };
  });
}

function mapSpans(sourceMap: { spans: readonly MappedSpan[] }): readonly SpanInput[] {
  return sourceMap.spans;
}

/** Encode an opened document the way the native side does (fixtures and tests). */
export function encodeOpenedDocumentFrame(document: OpenedDocument): Uint8Array {
  const { source, html, sourceMap, blocks, ...rest } = document;
  const refs = blockRefs(html, blocks);
  return frame(
    FRAME_KIND_OPENED,
    { ...rest, sourceMap: { version: sourceMap.version, sourceHash: sourceMap.sourceHash }, ...(refs ? { blocks: refs } : {}) },
    source,
    html,
    encodeMap(mapSpans(sourceMap)),
  );
}

export function encodeRenderedSourceFrame(rendered: RenderedSource): Uint8Array {
  const { html, sourceMap, blocks, ...rest } = rendered;
  const refs = blockRefs(html, blocks);
  return frame(
    FRAME_KIND_RENDERED,
    { ...rest, sourceMap: { version: sourceMap.version, sourceHash: sourceMap.sourceHash }, ...(refs ? { blocks: refs } : {}) },
    '',
    html,
    encodeMap(mapSpans(sourceMap)),
  );
}

export type { SourceMapAttribute };
