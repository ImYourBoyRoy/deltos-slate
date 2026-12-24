//! Binary IPC frame for rendered output (`MDRF`, version 1).
//!
//! `open_*`, `read_document`, `restore_recovery`, `save_document_as` and
//! `render_source` used to return one JSON document that carried the source,
//! the HTML and every mapped span as objects. A 1 MiB Markdown file produced a
//! ~15 MB source-map JSON plus ~4 MB of JSON-escaped HTML, all of it
//! `JSON.parse`d in the WebView. The frame moves the same data as raw bytes
//! with a small JSON header for the small structured parts:
//!
//! ```text
//! offset  size  field
//!      0     4  magic "MDRF"
//!      4     1  version (1)
//!      5     1  payload kind: 1 = opened document, 2 = rendered source
//!      6     2  flags (u16 LE): bit 0 = HTML carries sourcepos markers
//!      8     4  headerLen  (u32 LE)
//!     12     4  sourceLen  (u32 LE, 0 for rendered source)
//!     16     4  htmlLen    (u32 LE, as sent: markers, not attributes)
//!     20     4  mapLen     (u32 LE)
//!     24     4  posLen     (u32 LE, 0 unless flag bit 0)
//!     28  ...  header JSON | source UTF-8 | html UTF-8 | map | sourcepos
//! ```
//!
//! Comrak stamps ` data-sourcepos="12:1-14:20"` on every block element, which
//! was half of the HTML bytes. With flag bit 0 each such attribute is replaced
//! by one `0x01` byte and its four numbers travel in the sourcepos section
//! (varint count, then per attribute: zigzag delta of the start line against
//! the previous attribute, start column, end line minus start line, end
//! column). The decoder puts the exact attribute text back, so the HTML the
//! webview sanitizes-and-trusts is byte for byte what Rust produced, and block
//! `htmlStart/htmlEnd` offsets refer to that restored HTML. The encoder skips
//! the packing when the HTML already contains a `0x01` byte or an attribute
//! is not canonical `a:b-c:d`.
//!
//! The map is columnar. Varints are unsigned LEB128, `zigzag` is the usual
//! signed mapping.
//!
//! ```text
//! varint kindCount, then kindCount x (varint len, utf8)    kind table
//! varint spanCount
//! spanCount x u8                                          kind index
//! spanCount x zigzag varint                               start delta vs previous start
//! spanCount x varint                                      end - start
//! varint n, n x (varint indexDelta, varint occurrence)    occurrence > 0
//! varint n, n x (varint indexDelta, varint parent, varint ordinal)
//!                                                         html sub spans
//! varint n, n x (varint indexDelta, varint len, utf8)     explicit ids
//! varint keyCount, then keyCount x (varint len, utf8)     attribute key table
//! varint n, n x (varint indexDelta, varint byteLen, bytes)   attributes
//! ```
//!
//! Map ids are not transmitted. A span's id is `map-{kind}-{start}-{end}-{occ}`
//! (`occ` from the occurrence table, 0 when absent) or, for HTML sub spans,
//! `{parentId}#html-link-{ordinal}` / `#html-image-{ordinal}`. An id that fits
//! neither shape travels explicitly, so ids stay byte-identical to the JSON
//! era, which keeps the snapshot cache, block cache and selection bridge
//! matching. `src/lib/rendered-frame.ts` mirrors this encoder and decoder; the
//! golden files under `src-tauri/test-fixtures/rendered-frame/` pin both.

use crate::model::{
    DocumentMeta, Heading, Issue, LinkInfo, OpenedDocument, RenderedBlock, RenderedSource,
    SourceMap,
};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;

pub const MAGIC: &[u8; 4] = b"MDRF";
pub const VERSION: u8 = 1;
pub const KIND_OPENED: u8 = 1;
pub const KIND_RENDERED: u8 = 2;
const FIXED_HEADER: usize = 28;
const FLAG_SOURCEPOS: u16 = 1;
const SOURCEPOS_ATTR: &str = " data-sourcepos=\"";
const SOURCEPOS_MARKER: u8 = 1;

#[derive(Debug, thiserror::Error)]
pub enum FrameError {
    #[error("rendered frame is too large to encode")]
    TooLarge,
    #[error("source map is not encodable: {0}")]
    Map(&'static str),
    #[error("header serialization failed: {0}")]
    Header(#[from] serde_json::Error),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MapHeader<'a> {
    version: u32,
    source_hash: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BlockRef<'a> {
    map_id: &'a str,
    html_start: usize,
    html_end: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenedHeader<'a> {
    id: &'a str,
    workspace_id: &'a Option<String>,
    title: &'a str,
    revision: &'a str,
    meta: &'a DocumentMeta,
    headings: &'a [Heading],
    links: &'a [LinkInfo],
    issues: &'a [Issue],
    source_map: MapHeader<'a>,
    #[serde(skip_serializing_if = "<[BlockRef]>::is_empty")]
    blocks: Vec<BlockRef<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RenderedHeader<'a> {
    headings: &'a [Heading],
    links: &'a [LinkInfo],
    issues: &'a [Issue],
    source_map: MapHeader<'a>,
    #[serde(skip_serializing_if = "str::is_empty")]
    render_strategy: &'a str,
    #[serde(skip_serializing_if = "<[BlockRef]>::is_empty")]
    blocks: Vec<BlockRef<'a>>,
}

fn block_refs(blocks: &[RenderedBlock]) -> Vec<BlockRef<'_>> {
    blocks
        .iter()
        .map(|block| BlockRef {
            map_id: &block.map_id,
            html_start: block.html_start,
            html_end: block.html_end,
        })
        .collect()
}

pub fn encode_opened(document: &OpenedDocument) -> Result<Vec<u8>, FrameError> {
    let header = serde_json::to_vec(&OpenedHeader {
        id: &document.id,
        workspace_id: &document.workspace_id,
        title: &document.title,
        revision: &document.revision,
        meta: &document.meta,
        headings: &document.headings,
        links: &document.links,
        issues: &document.issues,
        source_map: MapHeader {
            version: document.source_map.version,
            source_hash: &document.source_map.source_hash,
        },
        blocks: block_refs(&document.blocks),
    })?;
    assemble(
        KIND_OPENED,
        &header,
        document.source.as_bytes(),
        &document.html,
        &encode_map(&document.source_map)?,
    )
}

pub fn encode_rendered(rendered: &RenderedSource) -> Result<Vec<u8>, FrameError> {
    let header = serde_json::to_vec(&RenderedHeader {
        headings: &rendered.headings,
        links: &rendered.links,
        issues: &rendered.issues,
        source_map: MapHeader {
            version: rendered.source_map.version,
            source_hash: &rendered.source_map.source_hash,
        },
        render_strategy: &rendered.render_strategy,
        blocks: block_refs(&rendered.blocks),
    })?;
    assemble(
        KIND_RENDERED,
        &header,
        &[],
        &rendered.html,
        &encode_map(&rendered.source_map)?,
    )
}

/// Replace every canonical sourcepos attribute with a marker byte and return
/// the stripped HTML plus the packed numbers, or `None` when packing is unsafe
/// or pointless.
fn pack_sourcepos(html: &str) -> Option<(Vec<u8>, Vec<u8>)> {
    if html.as_bytes().contains(&SOURCEPOS_MARKER) || !html.contains(SOURCEPOS_ATTR) {
        return None;
    }
    let mut stripped = Vec::with_capacity(html.len() / 2 + html.len() / 4);
    let mut table = Vec::new();
    let mut count = 0_u64;
    let mut previous_line = 0_i64;
    let mut rest = html;
    while let Some(found) = rest.find(SOURCEPOS_ATTR) {
        let value_start = found + SOURCEPOS_ATTR.len();
        let Some(value_len) = rest[value_start..].find('"') else {
            break;
        };
        let value = &rest[value_start..value_start + value_len];
        let consumed = value_start + value_len + 1;
        match parse_sourcepos(value) {
            Some([start_line, start_column, end_line, end_column]) => {
                // A non-monotonic end line cannot be a delta; skip packing.
                if end_line < start_line {
                    return None;
                }
                stripped.extend_from_slice(&rest.as_bytes()[..found]);
                stripped.push(SOURCEPOS_MARKER);
                put_zigzag(&mut table, start_line as i64 - previous_line);
                previous_line = start_line as i64;
                put_varint(&mut table, u64::from(start_column));
                put_varint(&mut table, u64::from(end_line.saturating_sub(start_line)));
                put_varint(&mut table, u64::from(end_column));
                count += 1;
            }
            None => stripped.extend_from_slice(&rest.as_bytes()[..consumed]),
        }
        rest = &rest[consumed..];
    }
    stripped.extend_from_slice(rest.as_bytes());
    if count == 0 {
        return None;
    }
    let mut packed = Vec::with_capacity(table.len() + 4);
    put_varint(&mut packed, count);
    packed.extend_from_slice(&table);
    Some((stripped, packed))
}

/// `a:b-c:d` with canonical decimal numbers (no signs, no leading zeros).
fn parse_sourcepos(value: &str) -> Option<[u32; 4]> {
    let (start, end) = value.split_once('-')?;
    let (start_line, start_column) = start.split_once(':')?;
    let (end_line, end_column) = end.split_once(':')?;
    let mut out = [0_u32; 4];
    for (slot, text) in out
        .iter_mut()
        .zip([start_line, start_column, end_line, end_column])
    {
        let number: u32 = text.parse().ok()?;
        if number.to_string() != text {
            return None;
        }
        *slot = number;
    }
    Some(out)
}

fn assemble(
    kind: u8,
    header: &[u8],
    source: &[u8],
    html: &str,
    map: &[u8],
) -> Result<Vec<u8>, FrameError> {
    let packed = pack_sourcepos(html);
    let (html_bytes, positions, flags): (&[u8], &[u8], u16) = match &packed {
        Some((stripped, table)) => (stripped, table, FLAG_SOURCEPOS),
        None => (html.as_bytes(), &[], 0),
    };
    let length = |part: &[u8]| u32::try_from(part.len()).map_err(|_| FrameError::TooLarge);
    let mut out = Vec::with_capacity(
        FIXED_HEADER + header.len() + source.len() + html_bytes.len() + map.len() + positions.len(),
    );
    out.extend_from_slice(MAGIC);
    out.push(VERSION);
    out.push(kind);
    out.extend_from_slice(&flags.to_le_bytes());
    out.extend_from_slice(&length(header)?.to_le_bytes());
    out.extend_from_slice(&length(source)?.to_le_bytes());
    out.extend_from_slice(&length(html_bytes)?.to_le_bytes());
    out.extend_from_slice(&length(map)?.to_le_bytes());
    out.extend_from_slice(&length(positions)?.to_le_bytes());
    out.extend_from_slice(header);
    out.extend_from_slice(source);
    out.extend_from_slice(html_bytes);
    out.extend_from_slice(map);
    out.extend_from_slice(positions);
    Ok(out)
}

fn put_varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push((value as u8 & 0x7f) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

fn put_zigzag(out: &mut Vec<u8>, value: i64) {
    put_varint(out, ((value << 1) ^ (value >> 63)) as u64);
}

fn put_str(out: &mut Vec<u8>, value: &str) {
    put_varint(out, value.len() as u64);
    out.extend_from_slice(value.as_bytes());
}

/// Interning table that keeps first-seen order (the TS encoder does the same,
/// which is what makes the two byte streams identical).
#[derive(Default)]
struct Interner {
    order: Vec<String>,
    index: HashMap<String, usize>,
}

impl Interner {
    fn intern(&mut self, value: &str) -> usize {
        if let Some(found) = self.index.get(value) {
            return *found;
        }
        let next = self.order.len();
        self.order.push(value.to_owned());
        self.index.insert(value.to_owned(), next);
        next
    }
}

enum IdShape {
    Standard(u64),
    Sub { parent: usize, ordinal: u64 },
    Explicit,
}

/// Parse a map id back into the shape the decoder will rebuild it from.
fn classify_id<'a>(
    span: &crate::model::MappedSpan,
    ids: &mut Option<HashMap<&'a str, usize>>,
    spans: &'a [crate::model::MappedSpan],
) -> IdShape {
    if let Some(occurrence) = standard_occurrence(span) {
        return IdShape::Standard(occurrence);
    }
    let marker = match span.kind.as_str() {
        "html_link" => "#html-link-",
        "html_image" => "#html-image-",
        _ => return IdShape::Explicit,
    };
    if let Some((parent_id, rest)) = span.map_id.rsplit_once(marker)
        && let Ok(ordinal) = rest.parse::<u64>()
        && ordinal.to_string() == rest
    {
        let lookup = ids.get_or_insert_with(|| {
            let mut map = HashMap::new();
            for (index, candidate) in spans.iter().enumerate() {
                map.entry(candidate.map_id.as_str()).or_insert(index);
            }
            map
        });
        // The decoder rebuilds `parentMapId` from the parent index, so the
        // attribute must agree with the id for this shape to be lossless.
        let attr_agrees = span.attrs.get("parentMapId").and_then(Value::as_str) == Some(parent_id);
        if attr_agrees && let Some(parent) = lookup.get(parent_id) {
            return IdShape::Sub {
                parent: *parent,
                ordinal,
            };
        }
    }
    IdShape::Explicit
}

/// `map-{kind}-{start}-{end}-{occurrence}` with canonical decimal numbers that
/// agree with the span's own range, without allocating.
fn standard_occurrence(span: &crate::model::MappedSpan) -> Option<u64> {
    let rest = span.map_id.strip_prefix("map-")?;
    let rest = rest.strip_prefix(span.kind.as_str())?.strip_prefix('-')?;
    let (start, rest) = rest.split_once('-')?;
    let (end, occurrence) = rest.split_once('-')?;
    let canonical = |text: &str| -> Option<u64> {
        let value: u64 = text.parse().ok()?;
        (text.len() == decimal_len(value)).then_some(value)
    };
    (canonical(start)? == span.source_byte_start as u64
        && canonical(end)? == span.source_byte_end as u64)
        .then(|| canonical(occurrence))?
}

fn decimal_len(value: u64) -> usize {
    value
        .checked_ilog10()
        .map_or(1, |digits| digits as usize + 1)
}

fn put_attr_value(out: &mut Vec<u8>, value: &Value) {
    match value {
        Value::Null => out.push(0),
        Value::Bool(false) => out.push(1),
        Value::Bool(true) => out.push(2),
        Value::Number(number) => {
            if let Some(unsigned) = number.as_u64() {
                out.push(3);
                put_varint(out, unsigned);
            } else if let Some(signed) = number.as_i64() {
                out.push(5);
                put_zigzag(out, signed);
            } else {
                out.push(6);
                out.extend_from_slice(&number.as_f64().unwrap_or(0.0).to_le_bytes());
            }
        }
        Value::String(text) => {
            out.push(4);
            put_str(out, text);
        }
        other => {
            // Arrays and objects never occur today; keep them lossless.
            out.push(7);
            put_str(out, &other.to_string());
        }
    }
}

#[derive(Default)]
struct SparseCounts {
    occurrences: u64,
    subs: u64,
    explicit: u64,
    attrs: u64,
}

pub fn encode_map(map: &SourceMap) -> Result<Vec<u8>, FrameError> {
    let spans = &map.spans;
    let mut kinds = Interner::default();
    let mut keys = Interner::default();
    let mut kind_column = Vec::with_capacity(spans.len());
    let mut start_column = Vec::with_capacity(spans.len() * 2);
    let mut length_column = Vec::with_capacity(spans.len() * 2);
    let mut occurrences = Vec::new();
    let mut subs = Vec::new();
    let mut explicit = Vec::new();
    let mut attr_records = Vec::new();
    let mut ids: Option<HashMap<&str, usize>> = None;
    let mut counts = SparseCounts::default();
    let mut record = Vec::new();
    let mut previous_start = 0_i64;
    let (mut last_occurrence, mut last_sub, mut last_explicit, mut last_attr) =
        (0_usize, 0_usize, 0_usize, 0_usize);

    for (index, span) in spans.iter().enumerate() {
        let kind = kinds.intern(&span.kind);
        let kind = u8::try_from(kind).map_err(|_| FrameError::Map("more than 255 span kinds"))?;
        kind_column.push(kind);
        let start = i64::try_from(span.source_byte_start)
            .map_err(|_| FrameError::Map("span offset overflow"))?;
        put_zigzag(&mut start_column, start - previous_start);
        previous_start = start;
        let length = span
            .source_byte_end
            .checked_sub(span.source_byte_start)
            .ok_or(FrameError::Map("span ends before it starts"))?;
        put_varint(&mut length_column, length as u64);

        let shape = classify_id(span, &mut ids, spans);
        let is_sub = matches!(shape, IdShape::Sub { .. });
        match shape {
            IdShape::Standard(0) => {}
            IdShape::Standard(occurrence) => {
                put_varint(&mut occurrences, (index - last_occurrence) as u64);
                put_varint(&mut occurrences, occurrence);
                last_occurrence = index;
                counts.occurrences += 1;
            }
            IdShape::Sub { parent, ordinal } => {
                put_varint(&mut subs, (index - last_sub) as u64);
                put_varint(&mut subs, parent as u64);
                put_varint(&mut subs, ordinal);
                last_sub = index;
                counts.subs += 1;
            }
            IdShape::Explicit => {
                put_varint(&mut explicit, (index - last_explicit) as u64);
                put_str(&mut explicit, &span.map_id);
                last_explicit = index;
                counts.explicit += 1;
            }
        }

        let is_written = |key: &String| !(is_sub && key.as_str() == "parentMapId");
        let written = span.attrs.keys().filter(|key| is_written(key)).count();
        if written > 0 {
            record.clear();
            put_varint(&mut record, written as u64);
            for (key, value) in span.attrs.iter().filter(|(key, _)| is_written(key)) {
                put_varint(&mut record, keys.intern(key) as u64);
                put_attr_value(&mut record, value);
            }
            put_varint(&mut attr_records, (index - last_attr) as u64);
            put_varint(&mut attr_records, record.len() as u64);
            attr_records.extend_from_slice(&record);
            last_attr = index;
            counts.attrs += 1;
        }
    }

    let mut out = Vec::with_capacity(
        spans.len() * 4 + attr_records.len() + occurrences.len() + subs.len() + explicit.len(),
    );
    put_varint(&mut out, kinds.order.len() as u64);
    for kind in &kinds.order {
        put_str(&mut out, kind);
    }
    put_varint(&mut out, spans.len() as u64);
    out.extend_from_slice(&kind_column);
    out.extend_from_slice(&start_column);
    out.extend_from_slice(&length_column);
    write_sparse(&mut out, &occurrences, counts.occurrences);
    write_sparse(&mut out, &subs, counts.subs);
    write_sparse(&mut out, &explicit, counts.explicit);
    put_varint(&mut out, keys.order.len() as u64);
    for key in &keys.order {
        put_str(&mut out, key);
    }
    write_sparse(&mut out, &attr_records, counts.attrs);
    Ok(out)
}

fn write_sparse(out: &mut Vec<u8>, body: &[u8], count: u64) {
    put_varint(out, count);
    out.extend_from_slice(body);
}

/// Response for the Tauri command layer.
pub fn response_for_opened(
    document: &OpenedDocument,
) -> Result<tauri::ipc::Response, crate::store::CommandError> {
    encode_opened(document)
        .map(tauri::ipc::Response::new)
        .map_err(|error| crate::store::CommandError::Message(error.to_string()))
}

pub fn response_for_rendered(
    rendered: &RenderedSource,
) -> Result<tauri::ipc::Response, crate::store::CommandError> {
    encode_rendered(rendered)
        .map(tauri::ipc::Response::new)
        .map_err(|error| crate::store::CommandError::Message(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::markdown;
    use crate::model::{MappedSpan, RenderedBlock};
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    const FIXTURE: &str = include_str!("../test-fixtures/rendered-frame/fixture.md");

    struct Cursor<'a> {
        bytes: &'a [u8],
        at: usize,
    }

    impl Cursor<'_> {
        fn varint(&mut self) -> u64 {
            let mut value = 0_u64;
            let mut shift = 0;
            loop {
                let byte = self.bytes[self.at];
                self.at += 1;
                value |= u64::from(byte & 0x7f) << shift;
                if byte & 0x80 == 0 {
                    return value;
                }
                shift += 7;
            }
        }
        fn zigzag(&mut self) -> i64 {
            let raw = self.varint();
            ((raw >> 1) as i64) ^ -((raw & 1) as i64)
        }
        fn text(&mut self) -> String {
            let length = self.varint() as usize;
            let value = String::from_utf8(self.bytes[self.at..self.at + length].to_vec()).unwrap();
            self.at += length;
            value
        }
    }

    /// Independent reference decoder: the production decoder lives in
    /// TypeScript, so this keeps the Rust encoder honest in-process too.
    fn decode_map(bytes: &[u8]) -> Vec<MappedSpan> {
        let mut cursor = Cursor { bytes, at: 0 };
        let kinds: Vec<String> = (0..cursor.varint()).map(|_| cursor.text()).collect();
        let count = cursor.varint() as usize;
        let kind_column = bytes[cursor.at..cursor.at + count].to_vec();
        cursor.at += count;
        let mut starts = Vec::with_capacity(count);
        let mut previous = 0_i64;
        for _ in 0..count {
            previous += cursor.zigzag();
            starts.push(previous as usize);
        }
        let ends: Vec<usize> = starts
            .iter()
            .map(|start| start + cursor.varint() as usize)
            .collect();
        let mut occurrences = BTreeMap::new();
        let mut index = 0_usize;
        for _ in 0..cursor.varint() {
            index += cursor.varint() as usize;
            occurrences.insert(index, cursor.varint());
        }
        let mut subs = BTreeMap::new();
        index = 0;
        for _ in 0..cursor.varint() {
            index += cursor.varint() as usize;
            subs.insert(index, (cursor.varint() as usize, cursor.varint()));
        }
        let mut explicit = BTreeMap::new();
        index = 0;
        for _ in 0..cursor.varint() {
            index += cursor.varint() as usize;
            explicit.insert(index, cursor.text());
        }
        let keys: Vec<String> = (0..cursor.varint()).map(|_| cursor.text()).collect();
        let mut attrs: BTreeMap<usize, BTreeMap<String, Value>> = BTreeMap::new();
        index = 0;
        for _ in 0..cursor.varint() {
            index += cursor.varint() as usize;
            let length = cursor.varint() as usize;
            let end = cursor.at + length;
            let mut record = BTreeMap::new();
            for _ in 0..cursor.varint() {
                let key = keys[cursor.varint() as usize].clone();
                let tag = bytes[cursor.at];
                cursor.at += 1;
                let value = match tag {
                    0 => Value::Null,
                    1 => Value::Bool(false),
                    2 => Value::Bool(true),
                    3 => Value::from(cursor.varint()),
                    4 => Value::String(cursor.text()),
                    5 => Value::from(cursor.zigzag()),
                    6 => {
                        let raw: [u8; 8] = bytes[cursor.at..cursor.at + 8].try_into().unwrap();
                        cursor.at += 8;
                        Value::from(f64::from_le_bytes(raw))
                    }
                    7 => serde_json::from_str(&cursor.text()).unwrap(),
                    other => panic!("unknown attribute tag {other}"),
                };
                record.insert(key, value);
            }
            assert_eq!(cursor.at, end, "attribute record length");
            attrs.insert(index, record);
        }
        assert_eq!(cursor.at, bytes.len(), "map section fully consumed");
        let mut spans: Vec<MappedSpan> = Vec::with_capacity(count);
        for index in 0..count {
            let kind = kinds[kind_column[index] as usize].clone();
            let map_id = if let Some(id) = explicit.get(&index) {
                id.clone()
            } else if let Some((parent, ordinal)) = subs.get(&index) {
                let flavor = if kind == "html_image" {
                    "image"
                } else {
                    "link"
                };
                format!("{}#html-{flavor}-{ordinal}", spans[*parent].map_id)
            } else {
                format!(
                    "map-{kind}-{}-{}-{}",
                    starts[index],
                    ends[index],
                    occurrences.get(&index).copied().unwrap_or(0)
                )
            };
            let mut record = attrs.remove(&index).unwrap_or_default();
            if let Some((parent, _)) = subs.get(&index) {
                record.insert(
                    "parentMapId".to_owned(),
                    Value::String(spans[*parent].map_id.clone()),
                );
            }
            spans.push(MappedSpan {
                map_id,
                kind,
                source_byte_start: starts[index],
                source_byte_end: ends[index],
                attrs: record,
            });
        }
        spans
    }

    /// Header JSON, source, restored HTML, map and flags of a frame.
    fn sections(frame: &[u8]) -> (Vec<u8>, Vec<u8>, Vec<u8>, Vec<u8>, u16) {
        assert_eq!(&frame[0..4], MAGIC);
        assert_eq!(frame[4], VERSION);
        let length = |at: usize| u32::from_le_bytes(frame[at..at + 4].try_into().unwrap()) as usize;
        let (header, source, html, map, positions) =
            (length(8), length(12), length(16), length(20), length(24));
        assert_eq!(
            FIXED_HEADER + header + source + html + map + positions,
            frame.len()
        );
        let flags = u16::from_le_bytes(frame[6..8].try_into().unwrap());
        let mut at = FIXED_HEADER;
        let mut take = |size: usize| {
            let part = frame[at..at + size].to_vec();
            at += size;
            part
        };
        let (header, source, html, map, positions) = (
            take(header),
            take(source),
            take(html),
            take(map),
            take(positions),
        );
        let html = if flags & FLAG_SOURCEPOS == 0 {
            assert!(positions.is_empty());
            html
        } else {
            restore_sourcepos(&html, &positions)
        };
        (header, source, html, map, flags)
    }

    /// Reference inverse of `pack_sourcepos`.
    fn restore_sourcepos(stripped: &[u8], table: &[u8]) -> Vec<u8> {
        let mut cursor = Cursor {
            bytes: table,
            at: 0,
        };
        let count = cursor.varint();
        let mut line = 0_i64;
        let mut out = Vec::new();
        let mut rest = stripped;
        for _ in 0..count {
            let marker = rest
                .iter()
                .position(|byte| *byte == SOURCEPOS_MARKER)
                .unwrap();
            out.extend_from_slice(&rest[..marker]);
            rest = &rest[marker + 1..];
            line += cursor.zigzag();
            let start_column = cursor.varint();
            let end_line = line as u64 + cursor.varint();
            let end_column = cursor.varint();
            out.extend_from_slice(
                format!(" data-sourcepos=\"{line}:{start_column}-{end_line}:{end_column}\"")
                    .as_bytes(),
            );
        }
        assert_eq!(cursor.at, table.len());
        assert!(!rest.contains(&SOURCEPOS_MARKER));
        out.extend_from_slice(rest);
        out
    }

    fn rendered_fixture() -> crate::markdown::RenderedMarkdown {
        markdown::render_for_file_with_target(FIXTURE, "github", Some("fixture.md"), "githubReadme")
    }

    fn opened_fixture() -> OpenedDocument {
        let rendered = rendered_fixture();
        let split = rendered
            .html
            .match_indices('\n')
            .map(|(at, _)| at + 1)
            .take(3)
            .collect::<Vec<_>>();
        let blocks = rendered
            .source_map
            .spans
            .iter()
            .take(split.len())
            .zip(
                split
                    .iter()
                    .zip(split.iter().skip(1).chain(Some(&rendered.html.len()))),
            )
            .map(|(span, (start, end))| RenderedBlock {
                map_id: span.map_id.clone(),
                html_start: *start,
                html_end: *end,
            })
            .collect();
        OpenedDocument {
            id: "doc-golden".into(),
            workspace_id: None,
            title: "fixture".into(),
            source: FIXTURE.into(),
            html: rendered.html,
            revision: "rev-golden".into(),
            meta: DocumentMeta {
                path: "fixture.md".into(),
                file_name: "fixture.md".into(),
                bytes: FIXTURE.len() as u64,
                encoding: "UTF-8".into(),
                line_ending: "\n".into(),
                final_newline: true,
                modified_at: None,
                profile: "github".into(),
            },
            headings: rendered.headings,
            links: rendered.links,
            issues: rendered.issues,
            source_map: rendered.source_map,
            blocks,
        }
    }

    #[test]
    fn map_round_trips_every_span_of_a_rendered_document() {
        let rendered = rendered_fixture();
        let map = encode_map(&rendered.source_map).unwrap();
        assert_eq!(decode_map(&map), rendered.source_map.spans);
        // The fixture must keep exercising the id shapes real renders produce
        // (occurrence > 0 is covered by the hand-built test below).
        let spans = &rendered.source_map.spans;
        assert!(
            spans.iter().any(|span| span.map_id.contains("#html-link-")),
            "html link sub span"
        );
        assert!(
            spans
                .iter()
                .any(|span| span.map_id.contains("#html-image-")),
            "html image sub span"
        );
        assert!(spans.iter().any(|span| !span.attrs.is_empty()), "attrs");
    }

    #[test]
    fn hand_built_ids_and_attribute_types_survive_round_trip() {
        let mut attrs = BTreeMap::new();
        attrs.insert("a".to_owned(), Value::Null);
        attrs.insert("b".to_owned(), Value::Bool(true));
        attrs.insert("c".to_owned(), Value::Bool(false));
        attrs.insert("d".to_owned(), Value::from(7_u64));
        attrs.insert("e".to_owned(), Value::from(-9_i64));
        attrs.insert("f".to_owned(), Value::from(1.5_f64));
        attrs.insert("g".to_owned(), Value::String("日本語".into()));
        attrs.insert("h".to_owned(), serde_json::json!({"x": [1, 2]}));
        let span = |id: &str, kind: &str, start: usize, end: usize, attrs| MappedSpan {
            map_id: id.into(),
            kind: kind.into(),
            source_byte_start: start,
            source_byte_end: end,
            attrs,
        };
        let spans = vec![
            span("map-paragraph-10-20-0", "paragraph", 10, 20, attrs),
            span("custom-id", "paragraph", 5, 6, BTreeMap::new()),
            span(
                "map-paragraph-10-20-3",
                "paragraph",
                10,
                20,
                BTreeMap::new(),
            ),
            // Zero-padded occurrence is not the derived shape and must stay explicit.
            span("map-paragraph-1-2-01", "paragraph", 1, 2, BTreeMap::new()),
            span("map-html_link-0-0-0", "html_link", 0, 0, BTreeMap::new()),
        ];
        let map = SourceMap {
            version: 1,
            source_hash: "h".into(),
            spans,
        };
        let encoded = encode_map(&map).unwrap();
        assert_eq!(decode_map(&encoded), map.spans);
        let backwards = SourceMap {
            version: 1,
            source_hash: "h".into(),
            spans: vec![span("x", "k", 9, 3, BTreeMap::new())],
        };
        assert!(encode_map(&backwards).is_err());
    }

    #[test]
    fn frame_has_magic_version_and_consistent_sections() {
        let opened = opened_fixture();
        let frame = encode_opened(&opened).unwrap();
        let (header, source, html, map, flags) = sections(&frame);
        assert_eq!(flags, FLAG_SOURCEPOS, "fixture HTML carries sourcepos");
        assert_eq!(source, opened.source.as_bytes());
        assert_eq!(html, opened.html.as_bytes());
        assert_eq!(decode_map(&map), opened.source_map.spans);
        let header: Value = serde_json::from_slice(&header).unwrap();
        assert_eq!(header["id"], "doc-golden");
        assert!(header["workspaceId"].is_null());
        assert_eq!(header["sourceMap"]["version"], 1);
        assert!(header.get("source").is_none() && header.get("html").is_none());

        let rendered = RenderedSource {
            html: opened.html.clone(),
            headings: opened.headings.clone(),
            links: opened.links.clone(),
            issues: opened.issues.clone(),
            source_map: opened.source_map.clone(),
            render_strategy: String::new(),
            blocks: Vec::new(),
        };
        let frame = encode_rendered(&rendered).unwrap();
        let (header, source, ..) = sections(&frame);
        assert!(source.is_empty());
        let header: Value = serde_json::from_slice(&header).unwrap();
        assert!(header.get("renderStrategy").is_none() && header.get("blocks").is_none());
        assert_eq!(frame[5], KIND_RENDERED);
    }

    #[test]
    fn sourcepos_packing_is_lossless_and_skips_unsafe_input() {
        let html = "<p data-sourcepos=\"1:1-1:5\">a</p>\n<p data-sourcepos=\"3:1-9:80\">é</p>\n<p data-sourcepos=\"05:1-9:2\">x</p><p data-sourcepos=\"12:3-12:4\"></p>";
        let frame = assemble(KIND_RENDERED, b"{}", &[], html, &[0]).unwrap();
        let (_, _, restored, _, flags) = sections(&frame);
        assert_eq!(flags, FLAG_SOURCEPOS);
        assert_eq!(String::from_utf8(restored).unwrap(), html);
        // The non-canonical attribute stays in the stream verbatim.
        assert!(frame.windows(8).any(|window| window == b"05:1-9:2"));

        // A literal marker byte in the HTML makes packing ambiguous: skip it.
        let tricky = "<p data-sourcepos=\"1:1-1:5\">\u{1}</p>";
        let frame = assemble(KIND_RENDERED, b"{}", &[], tricky, &[0]).unwrap();
        let (_, _, restored, _, flags) = sections(&frame);
        assert_eq!(flags, 0);
        assert_eq!(String::from_utf8(restored).unwrap(), tricky);

        // Backwards ranges and HTML without attributes are sent as-is.
        for plain in [
            "<p data-sourcepos=\"5:1-2:1\">x</p>",
            "<p>no positions</p>",
            "",
        ] {
            let frame = assemble(KIND_RENDERED, b"{}", &[], plain, &[0]).unwrap();
            let (_, _, restored, _, flags) = sections(&frame);
            assert_eq!(flags, 0, "{plain}");
            assert_eq!(String::from_utf8(restored).unwrap(), plain);
        }
    }

    #[test]
    fn frame_stays_a_small_multiple_of_the_source() {
        // Wire budget: html + map + header must stay within a fixed multiple of
        // the source; the JSON era was ~20x for the map alone.
        let source = crate::markdown::tests::scale_document(512 * 1024, "\n");
        let rendered = markdown::render_for_file_with_target(
            &source,
            "github",
            Some("scale.md"),
            "githubReadme",
        );
        let source_bytes = source.len();
        let frame = encode_rendered(&RenderedSource {
            html: rendered.html,
            headings: rendered.headings,
            links: rendered.links,
            issues: rendered.issues,
            source_map: rendered.source_map,
            render_strategy: String::new(),
            blocks: Vec::new(),
        })
        .unwrap();
        assert!(
            frame.len() <= source_bytes * 7,
            "frame {} bytes for {} source bytes",
            frame.len(),
            source_bytes
        );
    }

    /// `FRAME_BENCH_DIR=<dir> cargo test --release frame_benchmark -- --ignored --nocapture`
    /// prints wire sizes and encode times for generated documents and writes
    /// each frame plus its JSON-era equivalent so the browser harness
    /// (`scripts/measure_render_frame.mjs`) can time decoding.
    #[test]
    #[ignore = "benchmark; run with --ignored --nocapture"]
    fn frame_benchmark() {
        let dir = std::env::var_os("FRAME_BENCH_DIR").map(PathBuf::from);
        // FRAME_BENCH_ONLY=doc-128k,doc-1m limits the run to the named documents.
        let only = std::env::var("FRAME_BENCH_ONLY").ok();
        for (name, bytes) in [
            ("readme-20k", 20 * 1024),
            ("doc-128k", 128 * 1024),
            ("doc-1m", 1024 * 1024),
            ("doc-5m", 5 * 1024 * 1024),
            ("doc-20m", 20 * 1024 * 1024),
        ] {
            if only
                .as_deref()
                .is_some_and(|names| !names.split(',').any(|candidate| candidate == name))
            {
                continue;
            }
            let source = crate::markdown::tests::scale_document(bytes, "\n");
            let started = std::time::Instant::now();
            let rendered =
                markdown::render_for_file_with_target(&source, "github", Some("bench.md"), "none");
            let render = started.elapsed();
            let mut opened = opened_fixture();
            opened.source = source;
            opened.html = rendered.html;
            opened.headings = rendered.headings;
            opened.links = rendered.links;
            opened.issues = rendered.issues;
            opened.source_map = rendered.source_map;
            opened.blocks = Vec::new();
            let started = std::time::Instant::now();
            let frame = encode_opened(&opened).unwrap();
            let mut encode = started.elapsed();
            for _ in 0..4 {
                let again = std::time::Instant::now();
                std::hint::black_box(encode_opened(&opened).unwrap());
                encode = encode.min(again.elapsed());
            }
            let started = std::time::Instant::now();
            let json = serde_json::to_vec(&opened).unwrap();
            let mut json_time = started.elapsed();
            for _ in 0..4 {
                let again = std::time::Instant::now();
                std::hint::black_box(serde_json::to_vec(&opened).unwrap());
                json_time = json_time.min(again.elapsed());
            }
            eprintln!(
                "FRAME {name}: source={} KiB spans={} render={render:?} frame={} KiB encode={encode:?} | json={} KiB serialize={json_time:?} | ratio={:.1}x",
                opened.source.len() / 1024,
                opened.source_map.spans.len(),
                frame.len() / 1024,
                json.len() / 1024,
                json.len() as f64 / frame.len() as f64,
            );
            if let Some(dir) = &dir {
                std::fs::create_dir_all(dir).unwrap();
                std::fs::write(dir.join(format!("{name}.bin")), &frame).unwrap();
                std::fs::write(dir.join(format!("{name}.json")), &json).unwrap();
            }
        }
    }

    /// `SPLIT_FRAME_IN=<file.md> SPLIT_FRAME_OUT=<dir> cargo test frame_from_markdown_file -- --ignored`
    /// renders a Markdown file with the real renderer and writes `<stem>.bin` (an MDRF frame) so the
    /// split-view browser gate (`scripts/split_browser.mjs`) can open genuine source maps.
    #[test]
    #[ignore = "writes a frame for the browser gates; run with --ignored"]
    fn frame_from_markdown_file() {
        let (Some(input), Some(dir)) = (
            std::env::var_os("SPLIT_FRAME_IN").map(PathBuf::from),
            std::env::var_os("SPLIT_FRAME_OUT").map(PathBuf::from),
        ) else {
            return;
        };
        let source = String::from_utf8(std::fs::read(&input).unwrap()).unwrap();
        let name = input.file_name().unwrap().to_string_lossy().to_string();
        let rendered =
            markdown::render_for_file_with_target(&source, "github", Some(&name), "none");
        let mut opened = opened_fixture();
        opened.source = source;
        opened.html = rendered.html;
        opened.headings = rendered.headings;
        opened.links = rendered.links;
        opened.issues = rendered.issues;
        opened.source_map = rendered.source_map;
        opened.blocks = Vec::new();
        std::fs::create_dir_all(&dir).unwrap();
        let stem = input.file_stem().unwrap().to_string_lossy().to_string();
        std::fs::write(
            dir.join(format!("{stem}.bin")),
            encode_opened(&opened).unwrap(),
        )
        .unwrap();
    }

    fn golden_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("test-fixtures/rendered-frame")
    }

    /// `UPDATE_GOLDEN=1 cargo test golden` rewrites the files; the TypeScript
    /// test (`src/lib/rendered-frame.test.ts`) must pass against the new bytes.
    fn check_golden(name: &str, bytes: &[u8]) {
        let path = golden_dir().join(name);
        if std::env::var_os("UPDATE_GOLDEN").is_some() {
            std::fs::write(&path, bytes).unwrap();
        }
        let expected = std::fs::read(&path).expect("golden file");
        assert!(
            expected == bytes,
            "{name} differs from the encoder output; rerun with UPDATE_GOLDEN=1 and review"
        );
    }

    #[test]
    fn golden_frames_match_the_checked_in_bytes_and_json() {
        let opened = opened_fixture();
        check_golden("opened.bin", &encode_opened(&opened).unwrap());
        // JSON twin for the TypeScript decoder: serde output with block HTML
        // text in place of byte ranges (what the decoder reconstructs).
        let mut json = serde_json::to_value(&opened).unwrap();
        json["blocks"] = Value::Array(
            opened
                .blocks
                .iter()
                .map(|block| {
                    serde_json::json!({
                        "mapId": block.map_id,
                        "html": &opened.html[block.html_start..block.html_end],
                    })
                })
                .collect(),
        );
        check_golden(
            "opened.json",
            (serde_json::to_string_pretty(&json).unwrap() + "\n").as_bytes(),
        );
        let rendered = RenderedSource {
            html: opened.html.clone(),
            headings: opened.headings.clone(),
            links: opened.links.clone(),
            issues: opened.issues.clone(),
            source_map: opened.source_map.clone(),
            render_strategy: "incremental".into(),
            blocks: opened.blocks.clone(),
        };
        check_golden("rendered.bin", &encode_rendered(&rendered).unwrap());
    }
}
