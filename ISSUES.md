# Open issues

Found on 2026-12-31 while building and testing Deltos Slate from outside this repository
(`main` at `a0368b7`, then `6ea4fd5`). Written so that someone can start from this file alone.
Remove an entry when it is fixed.

| # | Issue | Priority | State |
|---|---|---|---|
| 2 | Every edit rebuilds the whole rendered page | Medium | partly improved |
| 3 | The clock is read for every element while a page is mounted | Low | open |
| 4 | The app sometimes needs more than 16 s to show a document | Unknown | seen, not investigated |

## 2. Every edit rebuilds the whole rendered page

In split view, one typed letter renders the full document again and replaces every node of the page. The cost
grows with the length of the document.

**Already done in `6ea4fd5`:** `compensateChunkMargin` (`src/lib/large-document-mount.ts`) no longer forces layout of
off-screen chunks.

**Also done:** `attachSourceMapIdsSteps` no longer searches the page for inline kinds the document does not use.
Attaching 1,500 paragraphs in headless Edge (median of 15 runs, not the packaged app) went from about 32 to 10 ms for
plain text and 43 to 29 ms with bold and inline code, with the same map ids. `split-typing-latency` has not been
measured again.

`split-typing-latency`, from the packaged acceptance test:

| Machine | Before | After | Budget |
|---|---|---|---|
| GitHub "Windows x64" | 142.4 ms | 69.5 ms (pass) | 250 ms |
| Windows Server 2025 virtual machine, no GPU | 332 ms | 268 and 274 ms (fail) | 150 ms |

GitHub figures are one run each. The virtual machine reads its clock very slowly (about 22 us a read), so do not
tune the app for it alone.

**Where the time goes now**, per edit on that virtual machine. The spans overlap (`source-map.attach` is inside `dom-commit`):

| Span | 128 KiB, plain paragraphs | 84 KB, headings, lists, tables, code |
|---|---|---|
| Whole edit (median) | 202 ms | about 465 ms |
| Wait before rendering, sources over 48,000 characters | 32 ms | 32 ms |
| `render.invoke` | 39 ms | 59 ms |
| `rendered-pane.dom-commit` | 54 ms | 293 ms |
| `source-map.attach` | 29 ms | 146 ms |

The number of blocks and mapped elements matters more than the size of the file.

- **Idea, not tried:** replace only the blocks whose HTML changed. The renderer already returns `renderedBlocks`.
- **Hard parts:** source positions and map ids of all later blocks shift after an edit; selection mirroring, linked scrolling,
  collapsed headings and diagrams hold references to the old nodes; chunk edges depend on time slices, so they
  differ from one render to the next.
- **Smaller step:** make `source-map.attach` cheaper (`attachSourceMapIdsSteps` in `src/lib/source-map.ts`).
- **To measure:** set `window.__MARKDOWN_DESKTOP_PERF_ENABLED__ = true` in the page, edit, read
  `window.__MARKDOWN_DESKTOP_PERF__.snapshot()`.
- **Not measured:** macOS, Linux and Android; an ordinary Windows computer.

## 3. The clock is read for every element while a page is mounted

`Slice.expired()` (`src/lib/task-scheduler.ts`) calls `performance.now()` each time, and `runStepsSliced` calls it after
every step. In a CPU profile on the virtual machine above, `now` took about 40 ms per edit. On a computer with a normal clock this
is close to nothing, so it is only worth doing if slow-clock machines matter.

- **Idea, not tried:** read the clock every few steps. Risk: a slice with expensive steps runs past its 7 ms budget
  and typing feels less smooth.

## 4. The app sometimes needs more than 16 s to show a document

On the same virtual machine, right after a fresh install, the page did not contain the document text within about 16 s in two
runs in a row: once with the `6ea4fd5` build and once with the older one. The same document loaded in time in later runs.

- The cause is unknown. It may be the machine, or WebView2 preparing its first profile.
- **First step:** start the app ten times with a new profile on an ordinary Windows computer and note the time until the text shows.
