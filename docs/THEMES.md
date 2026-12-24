# Themes and reading preferences

Updated: 2026-12-20

Markdown Desktop is mostly a reader, so the look of the page matters more than
the chrome around it. Themes and reading preferences are applied to
`<html>` and read by every layout (desktop and phone) through CSS custom
properties; nothing is fetched from the network.

## Theme catalogue

| Id | Label | Group | Notes |
| --- | --- | --- | --- |
| `system` | System | Automatic | Follows the operating system: Paper by day, Ink at night. |
| `paper` | Paper | Light | Warm off-white with soft ink. The default light theme. |
| `sepia` | Sepia | Light | Cream pages and brown ink for long reading sessions. |
| `mist` | Mist | Light | Cool, quiet grey-blue light theme. |
| `ink` | Ink | Dark | Warm charcoal. The default dark theme and the fallback for an unknown id. |
| `slate` | Slate | Dark | Cool blue-grey dark theme. |
| `black` | Black | Dark | True black for OLED screens. |
| `contrast-light` | High contrast light | High contrast | Black on white, strong borders, AAA text contrast. |
| `contrast-dark` | High contrast dark | High contrast | White on black, strong borders, AAA text contrast. |

Ids written by earlier versions migrate on read: `light` becomes `paper` and
`dark` becomes `ink`. Any other unknown id falls back to `system`. When the
operating system uses forced colors (Windows contrast themes) the browser
substitutes its own palette; focus, link and selection tokens map to system
colors and the layout keeps non-colour cues.

## Where things live

| Concern | File |
| --- | --- |
| Colour values, one block per theme | `src/styles/themes.css` |
| Non-colour tokens, aliases, tints, reading defaults | `src/styles/tokens.css` |
| Bundled reading typefaces | `src/styles/fonts.css`, `static/fonts/` |
| Ids, labels, groups, legacy ids, applying a theme | `src/lib/themes.ts` |
| Reading vocabulary and CSS-variable mapping | `src/lib/reading-options.ts` |
| Reading store (persist, mirror, apply) | `src/lib/reading-prefs.svelte.ts` |
| Pre-paint theme and reading variables | `static/theme-boot.js` |
| Native validation and storage (keys `theme`, `readingPrefs`) | `src-tauri/src/settings.rs` |
| Settings UI | `ThemePicker`, `ReadingSettings`, `SegmentedControl`, `SettingsModal` |

The native settings store is authoritative. A small `localStorage` mirror
(`markdown-native-theme`, `markdown-native-reader`, `markdown-native-reader-vars`)
only lets the next launch paint the right theme and text size before native
settings load.

## Token vocabulary

Every theme block defines all of these (checked by `pnpm themes:check`):

- Surfaces: `--app-bg --sidebar --panel --panel-2 --raised --sunken --hover --code-bg`
- Text: `--text --heading --muted --subtle`
- Lines: `--border` (hairline) and `--border-strong` (3:1 or better, for controls and state)
- Accent: `--accent --accent-strong --accent-contrast --focus`
- Link: `--link`
- Status: `--positive --warning --danger` and `--positive-surface --warning-surface --danger-surface`
- Inverse chips and tooltips: `--action-bg --action-text --action-border --action-hover`
- Content: `--code-text --quote-rule --table-line --table-head-line --selection-bg --selection-text`
- Mirror selection: `--mirror-selection-bg --mirror-selection-text`: how Split view paints the *other* pane's copy of a selection (a different hue from `--selection-*` so the two are never confused; the highlight is also underlined, so colour is not the only cue). Text on it is held to the same contrast as `--selection-*`.
- Source-editor syntax: `--editor-link --editor-url --editor-heading --editor-keyword --editor-literal --editor-string --editor-escape --editor-type --editor-property --editor-meta`

Derived in `tokens.css`: `--accent-wash`, `--hover-soft`, `--scrollbar-thumb`,
`--status-bar-color` (what the Android system bars and
`<meta name="theme-color">` should paint), and the compatibility names
`--faint --success --on-accent --line --gold`.

Mermaid reads `--panel`, `--panel-2`, `--hover`, `--text`, `--muted` and
`--accent` with `getComputedStyle`, so those must stay plain colours. Graphviz
output is recoloured by CSS (only its default black and white, never author
colours).

## Reading preferences

| Preference | Values | CSS variable |
| --- | --- | --- |
| Typeface | System sans, Literata, System serif, Atkinson Hyperlegible | `--reader-font` |
| Text size | 85, 92, 100, 110, 120, 135, 150 percent | `--reader-size` (rem, follows the OS scale) |
| Line spacing | Compact 1.5, Standard 1.7, Relaxed 1.9 | `--reader-leading` |
| Paragraph spacing | Tight, Standard, Loose | `--reader-para-gap` |
| Column width | Narrow 33em, Comfortable 40em, Wide 52em, Full width | `--reader-measure` (unitless em of the reading size) |
| Justify | off by default | `--reader-align`, `--reader-hyphens` |

The column width is `calc(var(--reader-measure) * var(--reader-size) + 2 * gutter)`,
so it scales with the text and aligns wherever it is evaluated. Headings and code
use `em` so the hierarchy survives every text size.

### Bundled fonts

Latin subset, woff2, served from the app's own origin (CSP `font-src 'self'`)
and fetched only when a preference selects them.

| Font | Files | Size | Licence |
| --- | --- | --- | --- |
| Literata (variable weight, roman and italic) | `static/fonts/literata-latin-wght-*.woff2` | 106 KB | SIL OFL 1.1 (`OFL-Literata.txt`) |
| Atkinson Hyperlegible (regular, italic, bold) | `static/fonts/atkinson-hyperlegible-latin-*.woff2` | 53 KB | SIL OFL 1.1 (`OFL-Atkinson-Hyperlegible.txt`) |

Sources: the `@fontsource-variable/literata` and `@fontsource/atkinson-hyperlegible`
5.3.1 npm packages (unmodified Latin subsets).

## Quality gates

- `pnpm themes:check` (`scripts/check-theme-parity.mjs`): every id and label agrees
  across `themes.css`, `themes.ts`, `static/theme-boot.js`, `settings.rs` and this
  document; every theme defines the full token set; `system` matches Paper; the
  font files referenced by `fonts.css` exist and ship with their licences.
- `pnpm themes:contrast` (`scripts/check-theme-contrast.mjs`): WCAG 2.2 AA pairs
  for every theme (text on every surface, accent, link, status, syntax on code
  surfaces, selection, focus ring and strong borders at 3:1). The high-contrast
  themes are held to 7:1 for text.
