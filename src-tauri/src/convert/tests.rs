//! Whole files through [`convert_document`]: ones that Office libraries wrote,
//! and hostile ones made here.

use super::*;
use std::io::Write;

macro_rules! fixture {
    ($name:literal) => {
        include_bytes!(concat!("../../test-fixtures/convert/", $name))
    };
}

pub fn zip_of(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, bytes) in entries {
        writer
            .start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(bytes).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest";
const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/// A Word file with this body, and these further relationships and parts.
fn docx(body: &str, relationships: &str, parts: &[(&str, &[u8])]) -> Vec<u8> {
    let root = format!(
        "<Relationships><Relationship Id='a' Type='{OFFICE}/officeDocument' Target='word/document.xml'/></Relationships>"
    );
    let own = format!("<Relationships>{relationships}</Relationships>");
    let document = format!("<w:document><w:body>{body}</w:body></w:document>");
    let mut entries: Vec<(&str, &[u8])> = vec![
        ("_rels/.rels", root.as_bytes()),
        ("word/document.xml", document.as_bytes()),
        ("word/_rels/document.xml.rels", own.as_bytes()),
    ];
    entries.extend(parts);
    zip_of(&entries)
}

fn picture(id: &str) -> String {
    format!("<w:p><w:r><w:drawing><a:blip r:embed='{id}'/></w:drawing></w:r></w:p>")
}

#[test]
fn word_keeps_its_structure() {
    let converted = convert_document("Plan.docx", fixture!("sample.docx")).unwrap();
    assert_eq!(converted.title, "Plan");
    for expected in [
        "# Project Plan\n\n## Goals & scope\n",
        "Plain, **bold**, *italic*, ~~struck~~, `let x = 1;` and H<sub>2</sub>O. Cost: \\$5 or \\$6, a_b \\*stars\\*.",
        "[the site](https://example.com/a?b=1&c=%282%29)",
        "\n\nBad script\n",
        "- First\n  - Nested\n- Second\n\n1. One\n2. Two\n\n- [x] Done thing\n- [ ] Open thing\n",
        "| A\\|B | two<br>lines | $1.50 |\n| Wide |  | 3 |",
        "![Red box](assets/plan-1.png)",
        "```\nfn main() {\n    run();\n}\n```",
        "> Wise words.",
        "With a note[^1] added\n\n[^1]: The note text.\n",
    ] {
        assert!(
            converted.markdown.contains(expected),
            "{expected}\n---\n{}",
            converted.markdown
        );
    }
    assert!(!converted.markdown.contains("removed"));
    assert!(!converted.markdown.contains("data:"));
    assert_eq!(converted.images.len(), 1, "one picture used twice");
    let notes = converted.notes.join("\n");
    assert!(notes.contains("Merged") && notes.contains("tracked") && notes.contains("headers"));
}

#[test]
fn spreadsheets_show_what_their_cells_show() {
    let converted = convert_document("Sales.xlsx", fixture!("sample.xlsx")).unwrap();
    for expected in [
        "# Sales\n\n## Sales 2026\n\nQuarterly sales\n\n| Date | Amount | Share | Paid | Note |\n| --- | ---: | ---: | --- | --- |",
        "| 5 Mar 2026 | $1,234.50 | 25.6% | TRUE | [a\\|b<br>c](https://example.com/x) |",
        "| 2026-03-06 13:30:00 | -$80.00 | 50.0% | FALSE |",
        "## Second\n\n| k | v |\n| --- | ---: |\n| x | 1 |\n",
    ] {
        assert!(
            converted.markdown.contains(expected),
            "{expected}\n---\n{}",
            converted.markdown
        );
    }
    assert!(!converted.markdown.contains("hidden value"));
    assert!(
        converted
            .notes
            .iter()
            .any(|note| note.contains("hidden sheet"))
    );

    let old = convert_document("a.xls", fixture!("sample.xls")).unwrap();
    assert!(old.markdown.contains("| Zoë | 2026-03-05 | 42.5 |"));
    let open = convert_document("a.ods", fixture!("sample.ods")).unwrap();
    assert!(
        open.markdown
            .contains("| Item | Cost |\n| --- | ---: |\n| Pens | 3,50 € |")
    );
}

#[test]
fn presentations_become_sections() {
    let converted = convert_document("Deck.pptx", fixture!("sample.pptx")).unwrap();
    assert_eq!(
        converted.markdown,
        "# Deck\n\n## Welcome\n\n- Point one\n  - Detail\n- [Linked](https://example.com/)\n\n> **Notes:** Say hello.\\\n> Smile.\n\n## Numbers\n\n| K | V |\n| --- | --- |\n| a | 1 |\n\n![Pink](assets/deck-1.png)\n\n## Slide 3\n\nFree text\n"
    );
    assert!(converted.notes[0].contains("hidden slide"));
    let open = convert_document("Deck.odp", fixture!("sample.odp")).unwrap();
    assert_eq!(
        open.markdown,
        "# Deck\n\n## Open slides\n\n- Bullet\n\n> **Notes:** Speak up\n"
    );
}

#[test]
fn open_document_text_keeps_its_structure() {
    let converted = convert_document("a.odt", fixture!("sample.odt")).unwrap();
    assert_eq!(
        converted.markdown,
        "# Open text\n\nSome **strong** words [link](https://example.com/)[^1]\n\n1. one\n   - inner\n2. two\n\n| H1 | H2 |\n| --- | --- |\n| x | y |\n\n![](assets/a-1.png)\n\n[^1]: Foot.\n"
    );
    assert_eq!(converted.images.len(), 1);
}

#[test]
fn a_file_is_what_it_contains_and_not_what_it_is_called() {
    assert_eq!(Kind::of_file("a.xls", b"PK\x03\x04"), Some(Kind::Excel));
    assert_eq!(Kind::of_file("a.xls", b"\n<html><table>"), Some(Kind::Html));
    assert_eq!(Kind::of_file("a.xls", b"a\tb\n"), Some(Kind::Separated));
    assert_eq!(Kind::of_file("a.txt", b"PK"), None);
    for name in ["a.docx", "a.xlsx", "a.pptx", "a.odt", "a.ods", "a.odp"] {
        for bytes in [&b"plain text"[..], b"PK\x03\x04", b"%PDF-1.7", b""] {
            assert!(convert_document(name, bytes).is_err(), "{name}");
        }
        let locked = convert_document(name, &[0xD0, 0xCF, 0x11, 0xE0, 0]).unwrap_err();
        assert!(locked.to_string().contains("password"), "{name}: {locked}");
        // A package of another kind.
        assert!(convert_document(name, &zip_of(&[("a.txt", b"x")])).is_err());
    }
    assert!(convert_document("a.xls", &[0xD0, 0xCF, 0x11, 0xE0, 0]).is_err());
}

#[test]
fn hostile_names_and_targets_reach_nothing() {
    let relationship = |id: &str, target: &str, mode: &str| {
        format!("<Relationship Id='{id}' Type='{OFFICE}/image' Target='{target}' {mode}/>")
    };
    let relationships = [
        relationship("1", "../../../secret.png", ""),
        relationship("2", "https://evil.example/x.png", "TargetMode='External'"),
        relationship("3", "media/fake.png", ""),
        relationship("4", "media/../media/real.png", ""),
    ]
    .concat();
    let body: String = ["1", "2", "3", "4"].into_iter().map(picture).collect();
    let file = docx(
        &body,
        &relationships,
        &[
            ("../../../secret.png", PNG),
            ("word/media/fake.png", b"<svg onload='x'/>"),
            ("word/media/real.png", PNG),
        ],
    );
    let converted = convert_document("../../up.docx", &file).unwrap();
    assert_eq!(converted.title, "up");
    assert_eq!(converted.images.len(), 1);
    assert_eq!(converted.images[0].name, "up-1.png");
    assert!(!converted.markdown.contains("evil"));
    assert!(converted.notes[0].starts_with("3 pictures"));
}

#[test]
fn hostile_markup_ends_in_an_error_or_as_text() {
    let laughs = "<!DOCTYPE x [<!ENTITY a 'ha'>]><w:document><w:body/></w:document>";
    let root = format!(
        "<Relationships><Relationship Id='a' Type='{OFFICE}/officeDocument' Target='d.xml'/></Relationships>"
    );
    let file = zip_of(&[
        ("_rels/.rels", root.as_bytes()),
        ("d.xml", laughs.as_bytes()),
    ]);
    assert!(convert_document("a.docx", &file).is_err());

    let deep = "<w:tbl><w:tr><w:tc>".repeat(500) + &"</w:tc></w:tr></w:tbl>".repeat(500);
    assert!(convert_document("a.docx", &docx(&deep, "", &[])).is_err());

    let nested = "<w:tbl><w:tr><w:tc>".repeat(60)
        + "<w:p><w:r><w:t>core</w:t></w:r></w:p>"
        + &"</w:tc></w:tr></w:tbl>".repeat(60);
    assert_eq!(
        convert_document("a.docx", &docx(&nested, "", &[]))
            .unwrap()
            .markdown,
        "core\n"
    );

    let script = "<w:p><w:r><w:t>&lt;script&gt;alert(1)&lt;/script&gt;</w:t></w:r></w:p>";
    assert_eq!(
        convert_document("a.docx", &docx(script, "", &[]))
            .unwrap()
            .markdown,
        "\\<script>alert(1)\\</script>\n"
    );
}

#[test]
fn a_zip_bomb_is_refused_before_it_is_read() {
    let huge = vec![b' '; 40 * 1024 * 1024];
    let file = docx("", "", &[("word/huge.xml", &huge)]);
    assert!(file.len() < 200_000);
    let error = convert_document("a.docx", &file).unwrap_err();
    assert!(error.to_string().contains("too large"), "{error}");
}

#[test]
fn repeated_cells_cannot_fill_the_memory() {
    let content = "<office:document-content><office:body><office:spreadsheet><table:table table:name='S'><table:table-row table:number-rows-repeated='1048576'><table:table-cell table:number-columns-repeated='16384'><text:p>x</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>";
    let file = zip_of(&[("content.xml", content.as_bytes())]);
    let converted = convert_document("a.ods", &file).unwrap();
    assert!(converted.markdown.len() < 200_000);
    assert!(!converted.notes.is_empty());
}

#[test]
fn damaged_files_never_panic() {
    for (name, bytes) in [
        ("a.docx", &fixture!("sample.docx")[..]),
        ("a.xlsx", &fixture!("sample.xlsx")[..]),
        ("a.xls", &fixture!("sample.xls")[..]),
        ("a.pptx", &fixture!("sample.pptx")[..]),
        ("a.ods", &fixture!("sample.ods")[..]),
    ] {
        for step in 1..12 {
            let _ = convert(name, &bytes[..bytes.len() * step / 12]);
            let mut changed = bytes.to_vec();
            let at = changed.len() * step / 12;
            changed[at] ^= 0x55;
            let _ = convert(name, &changed);
        }
    }
}
