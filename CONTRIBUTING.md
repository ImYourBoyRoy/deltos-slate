# Contributing to Markdown Desktop

Thanks for helping. This page only routes you to the right place; the
authoritative commands live in one spot each so they do not drift.

## Set up

Requirements, install, and the focused check commands are in the
[Development section of the README](./README.md#development). In short: Node 26
or newer (`.node-version`), pnpm 12.3.4 or newer, stable Rust, and the Tauri
platform prerequisites. Install with `pnpm install --frozen-lockfile`.

## Before you open a pull request

- Run the focused checks from the README that match the area you changed, and
  `pnpm verify:dependencies` for broad changes. The maintainers' full required
  gate list is the "Required workflows" section of `AGENTS.md` (a local
  maintainer file that is not tracked in Git); CI runs the headless subset on
  every pull request and the release workflow adds the packaged and signing
  checks.
- If you add or rename a file under `src/`, `src-tauri/src/`, or `scripts/`, add
  a curated summary in `scripts/architecture_inventory.mjs` and run
  `pnpm architecture:refresh`; `pnpm architecture:check` fails when the file
  list or a summary drifts.
- Do not hand-edit generated paths (`dist/`, `Apps/`, `src-tauri/gen/`,
  `src-tauri/target/`) or the icon derivatives in `src-tauri/icons/`.
- Keep Markdown source authoritative: edits must never reserialize a whole
  document. Filesystem, path, network-asset, and encoding handling stay in Rust.
- Do not add prerelease or canary dependencies, and do not pin an exact
  package manager version.

## Formatting

`.editorconfig` sets UTF-8, LF, and two-space indentation (four for Rust, which
`cargo fmt` enforces).

## Security

Report vulnerabilities privately as described in [SECURITY.md](./SECURITY.md).
