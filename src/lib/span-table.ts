// ./src/lib/span-table.ts
// Query interface over a source map's spans.
//
// Native renders arrive as columnar typed arrays (see rendered-frame.ts). A
// MappedSpan object, its id string and its attribute object are only built when
// a consumer asks for that span (or for the whole `spans` array), then cached. Plain `MappedSpan[]` maps (tests,
// fixtures, `invalidSourceMap()`) get the same API through `ArraySpanTable`, so
// consumers have one code path.

import type { MappedSpan, SourceMap, SourceMapAttribute } from './types';

export interface SpanTable {
  readonly length: number;
  kindAt(index: number): string;
  startAt(index: number): number;
  endAt(index: number): number;
  idAt(index: number): string;
  /** The span at `index`; built on first request and cached. */
  spanAt(index: number): MappedSpan;
  /** Index of the span with this map id, or -1. The first such span wins. */
  indexOfId(mapId: string): number;
  /** Distinct span kinds present in the map. */
  kinds(): readonly string[];
  /** Span indices of one kind, in document order. */
  indicesOfKind(kind: string): readonly number[];
  /** Span indices whose byte range is exactly [start, end), in document order. */
  indicesAtRange(start: number, end: number): readonly number[];
}

const NO_INDICES: readonly number[] = [];

/**
 * Every span as a plain array. Only consumers that have not moved to the table
 * API reach this (`SourceMap.spans`); the first access builds the objects and
 * they stay shared with `spanAt`, so nothing is built twice.
 */
export function materializeSpans(table: SpanTable): MappedSpan[] {
  const spans = new Array<MappedSpan>(table.length);
  for (let index = 0; index < spans.length; index += 1) spans[index] = table.spanAt(index);
  return spans;
}

/** Spans whose kind satisfies `wanted`, in source-map order, touching no other span. */
export function spansOfKinds(sourceMap: Pick<SourceMap, 'spans'> & { table?: SpanTable | undefined }, wanted: (kind: string) => boolean): MappedSpan[] {
  const table = spanTableFor(sourceMap);
  const indices = table.kinds().filter(wanted).flatMap((kind) => table.indicesOfKind(kind));
  return indices.sort((left, right) => left - right).map((index) => table.spanAt(index));
}

/** Table over an ordinary span array, indexed lazily and cached per array. */
export class ArraySpanTable implements SpanTable {
  readonly #spans: readonly MappedSpan[];
  readonly #count: number;
  #byId: Map<string, number> | undefined;
  #byKind: Map<string, number[]> | undefined;
  #byRange: Map<string, number[]> | undefined;

  constructor(spans: readonly MappedSpan[]) {
    this.#spans = spans;
    this.#count = spans.length;
  }

  matches(spans: readonly MappedSpan[]): boolean {
    return this.#spans === spans && this.#count === spans.length;
  }

  get length(): number { return this.#count; }
  kindAt(index: number): string { return this.#spans[index]!.kind; }
  startAt(index: number): number { return this.#spans[index]!.sourceByteStart; }
  endAt(index: number): number { return this.#spans[index]!.sourceByteEnd; }
  idAt(index: number): string { return this.#spans[index]!.mapId; }
  spanAt(index: number): MappedSpan { return this.#spans[index]!; }

  indexOfId(mapId: string): number {
    if (!this.#byId) {
      const byId = new Map<string, number>();
      this.#spans.forEach((span, index) => { if (!byId.has(span.mapId)) byId.set(span.mapId, index); });
      this.#byId = byId;
    }
    return this.#byId.get(mapId) ?? -1;
  }

  #kindIndex(): Map<string, number[]> {
    if (!this.#byKind) {
      const byKind = new Map<string, number[]>();
      this.#spans.forEach((span, index) => {
        const list = byKind.get(span.kind);
        if (list) list.push(index);
        else byKind.set(span.kind, [index]);
      });
      this.#byKind = byKind;
    }
    return this.#byKind;
  }

  kinds(): readonly string[] { return [...this.#kindIndex().keys()]; }

  indicesOfKind(kind: string): readonly number[] {
    return this.#kindIndex().get(kind) ?? NO_INDICES;
  }

  indicesAtRange(start: number, end: number): readonly number[] {
    if (!this.#byRange) {
      const byRange = new Map<string, number[]>();
      this.#spans.forEach((span, index) => {
        const key = `${span.sourceByteStart}:${span.sourceByteEnd}`;
        const list = byRange.get(key);
        if (list) list.push(index);
        else byRange.set(key, [index]);
      });
      this.#byRange = byRange;
    }
    return this.#byRange.get(`${start}:${end}`) ?? NO_INDICES;
  }
}

const arrayTables = new WeakMap<object, ArraySpanTable>();

/** The span table for any source map: packed maps expose theirs, arrays get a cached one. */
export function spanTableFor(sourceMap: Pick<SourceMap, 'spans'> & { table?: SpanTable | undefined }): SpanTable {
  if (sourceMap.table) return sourceMap.table;
  const cached = arrayTables.get(sourceMap);
  if (cached?.matches(sourceMap.spans)) return cached;
  const table = new ArraySpanTable(sourceMap.spans);
  arrayTables.set(sourceMap, table);
  return table;
}

/** Raw columns decoded from a frame (see rendered-frame.ts). */
export interface PackedSpanColumns {
  kindNames: string[];
  kinds: Uint8Array;
  starts: Uint32Array;
  ends: Uint32Array;
  /** Number of leading spans whose starts are non-decreasing. */
  sortedPrefix: number;
  /** Sparse: span index -> occurrence > 0. */
  occurrences: Map<number, number>;
  /** Sparse: span index -> HTML sub span parent index and ordinal. */
  subs: Map<number, { parent: number; ordinal: number }>;
  /** Sparse: span index -> explicit map id. */
  explicitIds: Map<number, string>;
  /** Attribute keys, interned. */
  attrKeys: string[];
  /** Sparse attribute records, sorted by span index. */
  attrIndices: Uint32Array;
  attrOffsets: Uint32Array;
  /** Backing bytes of every attribute record. */
  attrBytes: Uint8Array;
}

const ID_PATTERN = /^map-([a-z_]+)-(\d+)-(\d+)-(\d+)$/;
const textDecoder = new TextDecoder('utf-8', { ignoreBOM: true });

export class PackedSpanTable implements SpanTable {
  readonly #columns: PackedSpanColumns;
  readonly #cache: (MappedSpan | undefined)[];
  #byKind: Map<string, number[]> | undefined;
  #explicitById: Map<string, number> | undefined;
  #subById: Map<string, number> | undefined;
  #sortedOrder: Uint32Array | undefined;

  constructor(columns: PackedSpanColumns) {
    this.#columns = columns;
    this.#cache = new Array<MappedSpan | undefined>(columns.kinds.length);
  }

  get length(): number { return this.#columns.kinds.length; }
  kindAt(index: number): string { return this.#columns.kindNames[this.#columns.kinds[index]!]!; }
  startAt(index: number): number { return this.#columns.starts[index]!; }
  endAt(index: number): number { return this.#columns.ends[index]!; }

  idAt(index: number): string {
    const columns = this.#columns;
    const explicit = columns.explicitIds.get(index);
    if (explicit !== undefined) return explicit;
    const sub = columns.subs.get(index);
    if (sub) {
      const flavor = this.kindAt(index) === 'html_image' ? 'image' : 'link';
      return `${this.idAt(sub.parent)}#html-${flavor}-${sub.ordinal}`;
    }
    return `map-${this.kindAt(index)}-${columns.starts[index]}-${columns.ends[index]}-${columns.occurrences.get(index) ?? 0}`;
  }

  spanAt(index: number): MappedSpan {
    const cached = this.#cache[index];
    if (cached) return cached;
    const columns = this.#columns;
    const attrs = this.#attrsAt(index);
    const sub = columns.subs.get(index);
    if (sub) {
      // The Rust map always lists the parent link ids first among the attributes.
      attrs.parentMapId = this.idAt(sub.parent);
    }
    const span: MappedSpan = {
      mapId: this.idAt(index),
      kind: this.kindAt(index),
      sourceByteStart: columns.starts[index]!,
      sourceByteEnd: columns.ends[index]!,
      attrs,
    };
    this.#cache[index] = span;
    return span;
  }

  #attrsAt(index: number): Record<string, SourceMapAttribute> {
    const columns = this.#columns;
    const attrs: Record<string, SourceMapAttribute> = {};
    let low = 0;
    let high = columns.attrIndices.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (columns.attrIndices[middle]! < index) low = middle + 1;
      else high = middle;
    }
    if (columns.attrIndices[low] !== index) return attrs;
    const bytes = columns.attrBytes;
    let cursor = columns.attrOffsets[low]!;
    const readVarint = (): number => {
      let value = 0;
      let scale = 1;
      for (;;) {
        const byte = bytes[cursor++]!;
        value += (byte & 0x7f) * scale;
        if ((byte & 0x80) === 0) return value;
        scale *= 128;
      }
    };
    const count = readVarint();
    for (let item = 0; item < count; item += 1) {
      const key = columns.attrKeys[readVarint()]!;
      const tag = bytes[cursor++]!;
      switch (tag) {
        case 0: attrs[key] = null as unknown as SourceMapAttribute; break;
        case 1: attrs[key] = false; break;
        case 2: attrs[key] = true; break;
        case 3: attrs[key] = readVarint(); break;
        case 5: { const zig = readVarint(); attrs[key] = zig % 2 === 0 ? zig / 2 : -(zig + 1) / 2; break; }
        case 6: {
          attrs[key] = new DataView(bytes.buffer, bytes.byteOffset + cursor, 8).getFloat64(0, true);
          cursor += 8;
          break;
        }
        case 4:
        case 7: {
          const length = readVarint();
          const text = textDecoder.decode(bytes.subarray(cursor, cursor + length));
          cursor += length;
          attrs[key] = tag === 4 ? text : (JSON.parse(text) as SourceMapAttribute);
          break;
        }
        default: throw new Error(`Unknown source map attribute tag ${tag}`);
      }
    }
    return attrs;
  }

  indexOfId(mapId: string): number {
    const columns = this.#columns;
    if (columns.explicitIds.size) {
      if (!this.#explicitById) {
        const byId = new Map<string, number>();
        for (const [index, id] of columns.explicitIds) if (!byId.has(id)) byId.set(id, index);
        this.#explicitById = byId;
      }
      const found = this.#explicitById.get(mapId);
      if (found !== undefined) return found;
    }
    if (mapId.includes('#')) {
      if (!this.#subById) {
        const byId = new Map<string, number>();
        for (const index of columns.subs.keys()) {
          const id = this.idAt(index);
          if (!byId.has(id)) byId.set(id, index);
        }
        this.#subById = byId;
      }
      return this.#subById.get(mapId) ?? -1;
    }
    const match = ID_PATTERN.exec(mapId);
    if (!match) return -1;
    const [, kind, start, end, occurrence] = match;
    const startOffset = Number(start);
    const endOffset = Number(end);
    const wantedOccurrence = Number(occurrence);
    for (const index of this.#candidatesAt(startOffset)) {
      if (columns.ends[index] === endOffset
        && this.kindAt(index) === kind
        && (columns.occurrences.get(index) ?? 0) === wantedOccurrence
        && !columns.explicitIds.has(index)
        && !columns.subs.has(index)) {
        return index;
      }
    }
    return -1;
  }

  /** Span indices whose start is exactly `start`, ascending by index. */
  #candidatesAt(start: number): readonly number[] {
    const columns = this.#columns;
    const out: number[] = [];
    const count = columns.starts.length;
    if (columns.sortedPrefix >= count - 2048) {
      const prefix = columns.sortedPrefix;
      let low = 0;
      let high = prefix;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (columns.starts[middle]! < start) low = middle + 1;
        else high = middle;
      }
      for (let index = low; index < prefix && columns.starts[index] === start; index += 1) out.push(index);
      for (let index = prefix; index < count; index += 1) if (columns.starts[index] === start) out.push(index);
      return out;
    }
    const order = this.#order();
    let low = 0;
    let high = order.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (columns.starts[order[middle]!]! < start) low = middle + 1;
      else high = middle;
    }
    for (let at = low; at < order.length && columns.starts[order[at]!] === start; at += 1) out.push(order[at]!);
    return out;
  }

  /** Indices sorted by (start, index); built only for maps that are not already in document order. */
  #order(): Uint32Array {
    if (!this.#sortedOrder) {
      const starts = this.#columns.starts;
      const order = Uint32Array.from({ length: starts.length }, (_unused, index) => index);
      order.sort((left, right) => starts[left]! - starts[right]! || left - right);
      this.#sortedOrder = order;
    }
    return this.#sortedOrder;
  }

  kinds(): readonly string[] { return this.#columns.kindNames; }

  indicesOfKind(kind: string): readonly number[] {
    if (!this.#byKind) {
      const names = this.#columns.kindNames;
      const lists = names.map(() => [] as number[]);
      const kinds = this.#columns.kinds;
      for (let index = 0; index < kinds.length; index += 1) lists[kinds[index]!]!.push(index);
      this.#byKind = new Map(names.map((name, position) => [name, lists[position]!]));
    }
    return this.#byKind.get(kind) ?? NO_INDICES;
  }

  indicesAtRange(start: number, end: number): readonly number[] {
    return this.#candidatesAt(start).filter((index) => this.#columns.ends[index] === end);
  }
}

/**
 * A SourceMap whose spans live in typed arrays. A class instance on purpose:
 * Svelte's `$state` only deep-proxies plain objects and arrays, so tab state
 * never wraps (or re-wraps) the columns and the materialised span objects.
 */
class PackedSourceMap implements SourceMap {
  readonly version: number;
  readonly sourceHash: string;
  readonly table: SpanTable;
  #spans: MappedSpan[] | undefined;

  constructor(version: number, sourceHash: string, table: SpanTable) {
    this.version = version;
    this.sourceHash = sourceHash;
    this.table = table;
  }

  get spans(): MappedSpan[] {
    this.#spans ??= materializeSpans(this.table);
    return this.#spans;
  }
}

export function packedSourceMap(version: number, sourceHash: string, columns: PackedSpanColumns): SourceMap & { table: SpanTable } {
  return new PackedSourceMap(version, sourceHash, new PackedSpanTable(columns));
}
