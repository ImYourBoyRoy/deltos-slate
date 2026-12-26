//! Test helper: the app's own Markdown renderer over standard input and output, so browser gates
//! draw pages with real HTML and source maps instead of an imitation. Never part of the app.
//!
//! In: one JSON array per line, `[source, profile]`. Out: one JSON object per line.
use std::io::{BufRead, Write, stdin, stdout};

fn main() -> std::io::Result<()> {
    let mut out = stdout().lock();
    for line in stdin().lock().lines() {
        let request: [String; 2] = serde_json::from_str(&line?).map_err(std::io::Error::other)?;
        writeln!(
            out,
            "{}",
            markdown_native_lib::render_for_tests(&request[0], &request[1])
        )?;
        out.flush()?;
    }
    Ok(())
}
