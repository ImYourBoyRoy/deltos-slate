//! Spreadsheets and separated values: every sheet becomes a heading and a table.

use super::model::{self, Loss, Losses, link_target};
use super::package::Package;
use super::{Converted, ExtraFile, Result, numfmt, text};
use calamine::{
    Data, DataRef, ExcelDateTime, Reader, SheetType, SheetVisible, Xls, XlsOptions, Xlsx,
};
use std::collections::BTreeMap;
use std::io::Cursor;

/// A Markdown table stays useful up to about this size.
pub const TABLE_ROWS: usize = 500;
pub const TABLE_COLUMNS: usize = 30;
/// Bounds for one file, whatever its cells claim.
const MAX_CELLS: usize = 3_000_000;
const MAX_TEXT: usize = 64 * 1024 * 1024;
const MAX_CSV: usize = 64 * 1024 * 1024;
const MAX_SHEETS: usize = 500;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct GridCell {
    pub text: String,
    pub numeric: bool,
    pub link: Option<String>,
}

/// The filled cells of one sheet.
pub struct Grid {
    name: String,
    cells: BTreeMap<(u32, u32), GridCell>,
    size: usize,
    full: bool,
}

impl Grid {
    pub fn new(name: &str) -> Self {
        Self {
            name: name.to_owned(),
            cells: BTreeMap::new(),
            size: 0,
            full: false,
        }
    }

    /// Returns false once the sheet holds as much as is accepted.
    pub fn put(&mut self, row: u32, column: u32, cell: GridCell) -> bool {
        if cell.text.trim().is_empty() {
            return true;
        }
        self.size += cell.text.len();
        if self.cells.len() >= MAX_CELLS || self.size > MAX_TEXT {
            self.full = true;
            return false;
        }
        self.cells.insert((row, column), cell);
        true
    }

    /// Close up the empty edges, and longer empty stretches to a single one.
    fn compact(&mut self) {
        let places = |used: Vec<u32>| {
            let mut places = BTreeMap::new();
            let mut last: Option<(u32, u32)> = None;
            for index in used {
                let place = match last {
                    None => 0,
                    Some((before, place)) if index == before + 1 => place + 1,
                    Some((_, place)) => place + 2,
                };
                places.insert(index, place);
                last = Some((index, place));
            }
            places
        };
        let mut rows: Vec<u32> = self.cells.keys().map(|(row, _)| *row).collect();
        rows.dedup();
        let mut columns: Vec<u32> = self.cells.keys().map(|(_, column)| *column).collect();
        columns.sort_unstable();
        columns.dedup();
        let (rows, columns) = (places(rows), places(columns));
        self.cells = std::mem::take(&mut self.cells)
            .into_iter()
            .map(|((row, column), cell)| ((rows[&row], columns[&column]), cell))
            .collect();
    }

    /// Lines above the table that only have one cell, such as its title.
    fn take_captions(&mut self) -> Vec<GridCell> {
        let mut captions = Vec::new();
        while captions.len() < 5 {
            self.compact();
            let width = self.cells.keys().map(|(_, column)| column + 1).max();
            let mut first = self.cells.range((0, 0)..(1, 0)).map(|(key, _)| *key);
            let (Some(key), None) = (first.next(), first.next()) else {
                break;
            };
            if width < Some(2) || self.cells.keys().next_back().is_none_or(|last| last.0 < 2) {
                break;
            }
            captions.extend(self.cells.remove(&key));
        }
        captions
    }
}

#[derive(Default)]
pub struct Workbook {
    pub sheets: Vec<Grid>,
    pub losses: Losses,
}

/// `text` safe inside a table cell or, with `in_table` off, on a line of its own.
fn inline(cell: &GridCell, in_table: bool) -> String {
    let mut out = String::new();
    let lines = cell.text.trim().lines().map(str::trim_end);
    for (index, line) in lines.enumerate() {
        if index > 0 {
            out.push_str(if in_table { "<br>" } else { " " });
        }
        model::escape(line, &mut out, in_table, cell.link.is_some());
    }
    if out.matches("\\$").count() == 1 {
        out = out.replace("\\$", "$");
    }
    match &cell.link {
        Some(link) if *link == cell.text.trim() => format!("<{link}>"),
        Some(link) => format!("[{out}]({link})"),
        None => out,
    }
}

/// One line of a CSV file. Text that a spreadsheet would run as a formula is
/// marked as text, because the file is likely to be opened in one.
fn csv_field(cell: &GridCell, out: &mut String) {
    let formula = !cell.numeric
        && cell.text.starts_with(['=', '+', '-', '@', '\t', '\r'])
        && cell.text.parse::<f64>().is_err();
    let text = if formula {
        format!("'{}", cell.text)
    } else {
        cell.text.clone()
    };
    if text.contains([',', '"', '\n', '\r', ';']) || text != text.trim() {
        out.push('"');
        out.push_str(&text.replace('"', "\"\""));
        out.push('"');
    } else {
        out.push_str(&text);
    }
}

/// `None` when the file would be too large.
fn csv(cells: &BTreeMap<(u32, u32), GridCell>) -> Option<Vec<u8>> {
    // The mark makes spreadsheet programs read it as Unicode.
    let mut out = String::from("\u{feff}");
    let mut at = (0, 0);
    for ((row, column), cell) in cells {
        while at.0 < *row {
            out.push_str("\r\n");
            at = (at.0 + 1, 0);
        }
        while at.1 < *column {
            out.push(',');
            at.1 += 1;
        }
        csv_field(cell, &mut out);
        if out.len() > MAX_CSV {
            return None;
        }
    }
    out.push_str("\r\n");
    Some(out.into_bytes())
}

/// Write the workbook. A single sheet gets no heading of its own: `one_title`
/// tells whether the sheet name says anything the title does not.
pub fn write(title: &str, workbook: Workbook) -> Converted {
    let Workbook {
        mut sheets,
        mut losses,
    } = workbook;
    let prefix = text::slug(title);
    let mut parts = Vec::new();
    let mut heading = String::new();
    model::escape(title, &mut heading, false, false);
    parts.push(format!("# {heading}"));
    let mut files: Vec<ExtraFile> = Vec::new();
    let mut large = Vec::new();
    if sheets.len() > MAX_SHEETS {
        sheets.truncate(MAX_SHEETS);
        losses
            .other
            .push(format!("Only the first {MAX_SHEETS} sheets are included."));
    }
    let many = sheets
        .iter()
        .filter(|sheet| !sheet.cells.is_empty())
        .count()
        > 1;
    for mut sheet in sheets {
        if sheet.cells.is_empty() {
            continue;
        }
        if many {
            let mut name = String::new();
            model::escape(sheet.name.trim(), &mut name, false, false);
            parts.push(format!("## {name}"));
        }
        sheet.compact();
        let rows = sheet
            .cells
            .keys()
            .next_back()
            .map_or(0, |last| last.0 as usize + 1);
        let columns = sheet
            .cells
            .keys()
            .map(|(_, column)| *column as usize + 1)
            .max()
            .unwrap_or(0);
        if sheet.full {
            losses.other.push(format!(
                "The sheet “{}” is too large. Its last part was left out.",
                sheet.name
            ));
        }
        let is_large = rows > TABLE_ROWS || columns > TABLE_COLUMNS;
        let mut whole = None;
        if is_large {
            if let Some(bytes) = csv(&sheet.cells) {
                let name = format!("{prefix}-{}.csv", files.len() + 1);
                whole = Some(name.clone());
                files.push(ExtraFile { name, bytes });
            }
            large.push(sheet.name.clone());
        }
        for caption in sheet.take_captions() {
            parts.push(inline(&caption, false));
        }
        let shown = |(row, column): &(u32, u32)| {
            (*row as usize) < TABLE_ROWS && (*column as usize) < TABLE_COLUMNS
        };
        let mut table: Vec<Vec<String>> = Vec::new();
        // Per column: numbers and other values below the heading.
        let mut kinds = vec![(0_usize, 0_usize); TABLE_COLUMNS];
        for (place, cell) in sheet.cells.iter().filter(|(place, _)| shown(place)) {
            let (row, column) = (place.0 as usize, place.1 as usize);
            while table.len() <= row {
                table.push(Vec::new());
            }
            while table[row].len() < column {
                table[row].push(String::new());
            }
            table[row].push(inline(cell, true));
            if row > 0 {
                if cell.numeric {
                    kinds[column].0 += 1;
                } else {
                    kinds[column].1 += 1;
                }
            }
        }
        let right: Vec<bool> = kinds
            .iter()
            .map(|(numbers, others)| *numbers > 0 && numbers > others)
            .collect();
        parts.push(model::table(&table, &right));
        if is_large {
            let size = format!(
                "This sheet has {rows} rows and {columns} columns. Only the first part is shown here."
            );
            parts.push(match whole {
                Some(name) => format!("*{size}* [Whole sheet as CSV](assets/{name})"),
                None => format!("*{size}*"),
            });
        }
    }
    if !large.is_empty() {
        let names = large
            .iter()
            .map(|name| format!("“{name}”"))
            .collect::<Vec<_>>()
            .join(", ");
        losses.other.push(if files.is_empty() {
            format!("Too large for one page, so only the first {TABLE_ROWS} rows and {TABLE_COLUMNS} columns are shown: {names}.")
        } else {
            format!("Too large for one page, so only the first {TABLE_ROWS} rows and {TABLE_COLUMNS} columns are shown: {names}. The whole sheet is saved with it as a CSV file.")
        });
    }
    if parts.len() == 1 {
        losses.other.push("The file has no filled cells.".into());
    }
    Converted {
        title: title.to_owned(),
        markdown: parts.join("\n\n") + "\n",
        images: Vec::new(),
        files,
        notes: losses.into_notes(),
    }
}

/// A date as the workbook shows it.
fn moment(value: &ExcelDateTime, code: Option<(&str, bool)>, from_1904: bool) -> String {
    let serial = value.as_f64();
    match code {
        Some((code, iso)) => numfmt::format(serial, code, iso, from_1904),
        None if value.is_duration() => numfmt::format(serial, "[h]:mm:ss", false, false),
        None => numfmt::format(serial, "yyyy-mm-dd", true, from_1904),
    }
}

fn plain_cell(text: impl Into<String>) -> GridCell {
    GridCell {
        text: text.into(),
        ..GridCell::default()
    }
}

fn number_cell(text: String) -> GridCell {
    GridCell {
        text,
        numeric: true,
        link: None,
    }
}

pub fn read_xlsx(bytes: &[u8]) -> Result<Workbook> {
    let package = Package::open(bytes)?;
    let mut workbook = Workbook::default();
    let names = package.names();
    if names
        .iter()
        .any(|name| name.starts_with("xl/media/") || name.starts_with("xl/charts/chart"))
    {
        workbook.losses.add(Loss::SheetPictures);
    }
    if names.iter().any(|name| name.starts_with("xl/comments")) {
        workbook.losses.add(Loss::Comments);
    }
    drop(package);
    let mut file: Xlsx<_> = Xlsx::new(Cursor::new(bytes)).map_err(|error| match error {
        calamine::XlsxError::Password => super::ConvertError::protected(),
        _ => super::ConvertError::damaged(),
    })?;
    let from_1904 = file.has_1904_epoch();
    for sheet in file.sheets_metadata().to_vec() {
        if sheet.typ != SheetType::WorkSheet {
            workbook.losses.add(Loss::SheetPictures);
            continue;
        }
        if sheet.visible != SheetVisible::Visible {
            workbook.losses.add(Loss::HiddenSheet);
            continue;
        }
        if file
            .merge_cells_by_sheet_name(&sheet.name)
            .is_ok_and(|merged| !merged.is_empty())
        {
            workbook.losses.add(Loss::MergedCells);
        }
        let links: BTreeMap<(u32, u32), String> = file
            .hyperlinks_by_sheet_name(&sheet.name)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|link| Some((link.range.start, link_target(&link.target?)?)))
            .collect();
        let mut grid = Grid::new(&sheet.name);
        if read_cells(&mut file, &sheet.name, from_1904, &links, &mut grid).is_none() {
            workbook.losses.add(Loss::Damaged);
        }
        workbook.sheets.push(grid);
    }
    Ok(workbook)
}

/// `None` when the sheet breaks off; what was read before stays.
fn read_cells(
    file: &mut Xlsx<Cursor<&[u8]>>,
    name: &str,
    from_1904: bool,
    links: &BTreeMap<(u32, u32), String>,
    grid: &mut Grid,
) -> Option<()> {
    let mut reader = file.worksheet_cells_reader(name).ok()?;
    // Format code of every cell style, and whether its order depends on the computer.
    let codes: Vec<(String, bool)> = reader
        .styles()
        .iter()
        .map(|style| match &style.number_format {
            Some(format) => (
                format.format_code.clone(),
                matches!(format.format_id, Some(14 | 22)),
            ),
            None => ("General".to_owned(), false),
        })
        .collect();
    while let Some((cell, style)) = reader.next_cell_with_style_id().ok()? {
        let code = codes
            .get(style)
            .map_or(("General", false), |(code, iso)| (code.as_str(), *iso));
        let show = |value: f64| numfmt::format(value, code.0, code.1, from_1904);
        let mut shown = match cell.get_value() {
            DataRef::Empty => continue,
            DataRef::Int(value) => number_cell(show(*value as f64)),
            DataRef::Float(value) => number_cell(show(*value)),
            DataRef::String(value) => plain_cell(value.as_str()),
            DataRef::SharedString(value) => plain_cell(*value),
            DataRef::Bool(value) => plain_cell(if *value { "TRUE" } else { "FALSE" }),
            DataRef::DateTime(value) => plain_cell(moment(value, Some(code), from_1904)),
            DataRef::DateTimeIso(value) | DataRef::DurationIso(value) => {
                plain_cell(value.replacen('T', " ", 1))
            }
            DataRef::Error(error) => plain_cell(error.to_string()),
        };
        let place = cell.get_position();
        shown.link = links.get(&place).cloned();
        if !grid.put(place.0, place.1, shown) {
            break;
        }
    }
    Some(())
}

pub fn read_xls(bytes: &[u8]) -> Result<Workbook> {
    let mut options = XlsOptions::default();
    options.max_cells = MAX_CELLS;
    let mut file =
        Xls::new_with_options(Cursor::new(bytes), options).map_err(|error| match error {
            calamine::XlsError::Password => super::ConvertError::protected(),
            calamine::XlsError::CellLimitExceeded { .. } => super::ConvertError::too_large(),
            _ => super::ConvertError::damaged(),
        })?;
    let from_1904 = file.has_1904_epoch();
    let mut workbook = Workbook::default();
    for sheet in file.sheets_metadata().to_vec() {
        if sheet.typ != SheetType::WorkSheet {
            continue;
        }
        if sheet.visible != SheetVisible::Visible {
            workbook.losses.add(Loss::HiddenSheet);
            continue;
        }
        if file
            .merge_cells_by_sheet_name(&sheet.name)
            .is_ok_and(|merged| !merged.is_empty())
        {
            workbook.losses.add(Loss::MergedCells);
        }
        let mut grid = Grid::new(&sheet.name);
        let Ok(range) = file.worksheet_range(&sheet.name) else {
            workbook.losses.add(Loss::Damaged);
            continue;
        };
        for (row, column, value) in range.used_cells() {
            let shown = match value {
                Data::Empty => continue,
                Data::Int(value) => number_cell(numfmt::general(*value as f64)),
                Data::Float(value) => number_cell(numfmt::general(*value)),
                Data::String(value) => plain_cell(value.as_str()),
                Data::Bool(value) => plain_cell(if *value { "TRUE" } else { "FALSE" }),
                Data::DateTime(value) => plain_cell(moment(value, None, from_1904)),
                Data::DateTimeIso(value) | Data::DurationIso(value) => plain_cell(value.as_str()),
                Data::Error(error) => plain_cell(error.to_string()),
            };
            if shown.numeric {
                workbook.losses.add(Loss::OldFormats);
            }
            if !grid.put(row as u32, column as u32, shown) {
                break;
            }
        }
        workbook.sheets.push(grid);
    }
    Ok(workbook)
}

/// The character between values: the one that splits the first lines into the
/// same number of parts most often.
fn delimiter(text: &str) -> char {
    let mut best = (',', 0);
    for candidate in [',', ';', '\t', '|'] {
        let mut counts = Vec::new();
        records(text, candidate, 20, |fields| {
            counts.push(fields.len());
            true
        });
        let width = counts.first().copied().unwrap_or(0);
        if width < 2 {
            continue;
        }
        let same = counts.iter().filter(|count| **count == width).count();
        let score = same * 1000 / counts.len() * 100 + width.min(99);
        if score > best.1 {
            best = (candidate, score);
        }
    }
    best.0
}

/// Split separated values into records, at most `limit`, until `each` says stop.
fn records(text: &str, delimiter: char, limit: usize, mut each: impl FnMut(Vec<String>) -> bool) {
    let mut fields = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut count = 0;
    let mut characters = text.chars().peekable();
    while let Some(character) = characters.next() {
        if quoted {
            if character != '"' {
                field.push(character);
            } else if characters.next_if_eq(&'"').is_some() {
                field.push('"');
            } else {
                quoted = false;
            }
        } else if character == '"' && field.trim().is_empty() {
            field.clear();
            quoted = true;
        } else if character == delimiter {
            fields.push(std::mem::take(&mut field));
        } else if character == '\n' || character == '\r' {
            if character == '\r' {
                characters.next_if_eq(&'\n');
            }
            fields.push(std::mem::take(&mut field));
            count += 1;
            if !each(std::mem::take(&mut fields)) || count >= limit {
                return;
            }
        } else {
            field.push(character);
        }
    }
    if !field.is_empty() || !fields.is_empty() {
        fields.push(field);
        each(fields);
    }
}

/// Whether text is an amount: digits with separators, a sign, percent or currency.
fn looks_numeric(text: &str) -> bool {
    let text = text.trim();
    let digits = text.chars().filter(char::is_ascii_digit).count();
    let core = text.trim_matches(|character: char| {
        matches!(
            character,
            '-' | '+' | '(' | ')' | '%' | ' ' | '\u{a0}' | '$' | '€' | '£' | '¥'
        )
    });
    digits > 0
        && !(core.len() > 1 && core.starts_with('0') && !core[1..].starts_with(['.', ',']))
        && core
            .chars()
            .all(|character| character.is_ascii_digit() || matches!(character, '.' | ',' | '\''))
}

pub fn read_separated(name: &str, bytes: &[u8]) -> Workbook {
    let decoded = text::decode(bytes);
    let mut text = decoded.as_str();
    let mut separator = None;
    if let Some(rest) = text.strip_prefix("sep=") {
        // Excel's own way to name the separator.
        separator = rest.chars().next();
        text = rest.split_once('\n').map_or("", |(_, rest)| rest);
    }
    let separator = separator.unwrap_or_else(|| {
        if text::extension(name) == "tsv" {
            '\t'
        } else {
            delimiter(text)
        }
    });
    let mut grid = Grid::new(name);
    let mut row = 0;
    records(text, separator, usize::MAX, |fields| {
        let mut room = true;
        for (column, field) in fields.into_iter().enumerate() {
            let numeric = looks_numeric(&field);
            room &= grid.put(
                row,
                column as u32,
                GridCell {
                    text: field,
                    numeric,
                    link: None,
                },
            );
        }
        row += 1;
        room
    });
    Workbook {
        sheets: vec![grid],
        losses: Losses::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn converted(name: &str, text: &[u8]) -> Converted {
        write("T", read_separated(name, text))
    }

    #[test]
    fn separators_quotes_and_numbers_are_recognised() {
        let table =
            "# T\n\n| Name | Price |\n| --- | ---: |\n| a, \"b\" | 1,50 |\n| c\\|d<br>e | -2 |\n";
        for text in [
            "Name;Price\r\n\"a, \"\"b\"\"\";1,50\r\n\"c|d\ne\";-2\r\n",
            "sep=;\nName;Price\n\"a, \"\"b\"\"\";1,50\n\"c|d\ne\";-2",
            "Name\tPrice\n\"a, \"\"b\"\"\"\t1,50\n\"c|d\ne\"\t-2\n",
        ] {
            assert_eq!(
                converted("x.csv", text.as_bytes()).markdown,
                table,
                "{text}"
            );
        }
        assert!(
            converted("x.csv", b"n\xe9,b\n1,2")
                .markdown
                .contains("| né | b |")
        );
        assert!(!looks_numeric("007") && looks_numeric("$1,234.50") && looks_numeric("0.5"));
        assert!(!looks_numeric("2026-03-05") && !looks_numeric("-"));
    }

    #[test]
    fn empty_edges_and_long_gaps_are_closed_and_titles_lifted_out() {
        let mut grid = Grid::new("S");
        for (row, column, text) in [
            (3, 2, "Report"),
            (5, 2, "a"),
            (5, 3, "b"),
            (6, 2, "c"),
            (900_000, 16_000, "far"),
        ] {
            grid.put(row, column, plain_cell(text));
        }
        let converted = write(
            "T",
            Workbook {
                sheets: vec![grid],
                losses: Losses::default(),
            },
        );
        assert_eq!(
            converted.markdown,
            "# T\n\nReport\n\n| a | b |  |  |\n| --- | --- | --- | --- |\n| c |  |  |  |\n|  |  |  |  |\n|  |  |  | far |\n"
        );
    }

    #[test]
    fn large_sheets_show_the_start_and_keep_the_rest_as_csv() {
        let mut text = String::from("id,note\n");
        for row in 1..=700 {
            text.push_str(&format!("{row},=1+{row}\n"));
        }
        let converted = converted("x.csv", text.as_bytes());
        assert!(converted.markdown.contains("| 499 | =1+499 |"));
        assert!(!converted.markdown.contains("| 500 |"));
        assert!(converted.markdown.contains("(assets/t-1.csv)"));
        assert_eq!(converted.files.len(), 1);
        let csv = String::from_utf8(converted.files[0].bytes.clone()).unwrap();
        assert!(csv.contains("700,'=1+700\r\n"), "formulas stay text");
        assert!(converted.notes[0].contains("CSV"));
    }
}
