# Deltos Slate guide

How to use the app. For what it is and how to install it, see the
[README](./README.md). For what changed, see the [changelog](./CHANGELOG.md).

- [Documents and file types](#documents-and-file-types)
- [Read, Write, Raw and Split](#read-write-raw-and-split)
- [Writing](#writing)
- [The library](#the-library)
- [Open Word, Excel and Google documents](#open-word-excel-and-google-documents)
- [Take a document along](#take-a-document-along)
- [Backup and sync](#backup-and-sync)
- [On a phone](#on-a-phone)
- [Look and reading](#look-and-reading)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Where your data is](#where-your-data-is)

## Documents and file types

| Type | What it is |
| --- | --- |
| `.slate` | One file with the text and its images. Inside it is a standard [TextBundle](https://textbundle.org) archive, so renaming it to `.textpack` opens it in other apps. |
| `.md`, `.markdown`, `.mdown`, `.mkdown` | Plain Markdown, for Git, GitHub and other editors. Images stay in files next to it. |
| `.textpack` | The same as `.slate`, under its standard name. |

New documents are Slate documents unless you choose Markdown under
**Settings > Save new documents as**. They take their name from their title.

Documents save themselves shortly after you stop typing. **Earlier versions** in
the document menu keeps a copy every few minutes for 30 days on this device. If
another app changes the file while you are writing, you choose which version to
go on with, and the other is kept there.

## Read, Write, Raw and Split

![Split view: the finished page on the left and its Markdown on the right](./docs/media/split-light.webp)

- **Read** shows the finished page.
- **Write** is the same page, but you can type on it.
- **Raw** shows the exact Markdown.
- **Split** shows the page and its Markdown side by side. Select text on one side
  and it is marked on the other. **Link scrolling** at the bottom keeps both at
  the same place.

## Writing

![Writing a travel plan, with tick boxes, a table, a tip and a diagram on one page](./docs/media/writing-dark.webp)

- **Enter** goes on: a new paragraph, the next list item, the next table row.
  From an empty row or item it ends the table or list.
- Type `/` on an empty line for headings, lists, tables, code, pictures, videos,
  callouts, collapsible sections, diagrams, formulas and a table of contents.
- Type `:` for emoji. Words you used before are finished for you.
- Paste or drop pictures. They are copied next to the document, or into it for a
  Slate document.
- **New from Template** has READMEs, meeting notes, decision records, project
  briefs and more.

What works: everything GitHub shows, including tables, task lists, footnotes,
callouts, math, Mermaid diagrams, GeoJSON, TopoJSON and STL drawings, front
matter and emoji shortcodes. Under **Settings > Check against** you can choose
strict CommonMark, or Extended with Graphviz. The **Issues** panel tells you what
another program may not show.

## The library

![The library: folders, groups and tags on the left, documents on the right](./docs/media/library-dark.webp)

**Library** (`Ctrl+Shift+L`) lists every document in the open folder, also when
there are thousands.

- **Folders** are the real ones on your disk.
- **Groups** collect documents from any folder without moving them.
- **Tags** come from `#words` in the text and `tags:` in the front matter.
- Search looks at names and at the text. Sort by date, name or size.
- Select several with Ctrl or Shift, or by pressing and holding on a phone, and
  move, group or delete them together. Links in other documents follow a move.
- Deleted documents go to the system trash. On a phone they wait in **Recently
  deleted**.

**Quick Note** (`Ctrl+Shift+M`) opens an empty page at once, kept in **Notes** and
named after its first line.

## Open Word, Excel and Google documents

Open or drop a Word, Excel, PowerPoint, OpenDocument, CSV or HTML file to see it
as a clean page. Save it as Slate or Markdown with its pictures, or just read it.
A note says what could not be carried over. The original is not changed. The old
`.doc` and `.ppt` formats are not supported.

For Google Docs, Sheets and Slides:

- On a computer, open the file in your Google Drive folder.
- On Android, pick it from Drive.
- Or use **Open a Google link**.

This works without signing in, for files shared with "Anyone with the link".

## Take a document along

**Export for Offline Use** (`Ctrl+Shift+E`) makes one file with images, diagrams
and math inside:

- **Slate or TextPack**, to go on editing it elsewhere.
- **A web page**, for anyone with a browser.

Online images can be downloaded into it. Anything left out is listed.

## Backup and sync

<img src="./docs/media/backup-light.webp" alt="Backup and sync in Settings: a home NAS that is backed up and a server that is kept in sync" width="480" />

Keep a copy of your documents on storage you own. Nothing goes through us. Open
**Settings > Backup and sync > Set up a backup**.

| Storage | Computer | Android |
| --- | :---: | :---: |
| A disk, network drive or synced cloud folder | Yes | No |
| A shared folder of a NAS or Windows computer (Samba, SMB) | Yes | Yes |
| Nextcloud and other WebDAV storage | Yes | Yes |
| SFTP | Yes | Yes |
| FTPS and FTP | Yes | Yes |
| Google Drive, signed in with your own account | Not yet | Not yet |

- **Back up** copies your documents there and never deletes any. Replaced versions
  are kept for 30 days.
- **Keep in sync** goes both ways, so all your devices have the same documents. If
  one changed in two places you keep both. Many deletions at once need your OK.
- **Restore** brings everything back into a new folder.

**A NAS at home.** Enter its name or address, such as `nas.local` or
`192.168.1.20`, then pick the shared folder. With
[Tailscale](https://tailscale.com) on both devices, use the Tailscale name or
address instead and it works away from home too. The app asks before it uses a
connection that is not encrypted.

**When it runs.** On a computer, a few minutes after changes while the app is open.
On Android also while the app is closed: about a minute after you leave it, then
roughly every hour when Android allows it. If a backup needs you or has not worked
for a week, the app says so when it starts.

**Google Drive** sign-in is built in but only offered in builds registered with
Google, which the current downloads are not. Until then, use the Google Drive
folder on your computer. Builders: see [docs/GOOGLE-DRIVE.md](./docs/GOOGLE-DRIVE.md).

**iCloud.** On a Mac or Windows computer, choose your iCloud Drive folder.

## On a phone

<img src="./docs/media/phone.webp" alt="Deltos Slate on a phone: the home screen, a document and the library" width="720" />

There is no Android download yet. The app is being prepared for the stores and can
be [built from source](./README.md#development).

- **My documents** keeps documents in folders on the phone.
- **New document** is one tap. The page opens with the keyboard ready.
- **Save** also updates files you opened from another app or a cloud app.
- **Share** sends a document as Slate, a web page or text. **Print** also makes PDFs.
- Held sideways, the controls move to the side. **Screen rotation** in the menu or
  Settings locks it upright or sideways.

## Look and reading

<img src="./docs/media/light-theme.webp" alt="Home screen in the light theme" width="49%" /> <img src="./docs/media/dark-theme.webp" alt="Home screen in the dark theme" width="49%" />

Nine themes: System, Paper, Sepia, Mist, Ink, Slate, Black, and high contrast light
and dark. Under **Settings > Reading** you choose the typeface, text size, line
height, line length and paragraph spacing. **F11** gives the document the whole
screen. More about [themes](./docs/THEMES.md).

## Keyboard shortcuts

On a Mac, use Command instead of Ctrl.

| Shortcut | What it does |
| --- | --- |
| `Ctrl+K` | Search documents, their text and commands |
| `Ctrl+N` | New document |
| `Ctrl+Shift+N` | New from a template |
| `Ctrl+Shift+M` | Quick note |
| `Ctrl+Shift+L` | Library |
| `Ctrl+O` | Open a file |
| `Ctrl+S`, `Ctrl+Shift+S` | Save, Save as |
| `Ctrl+Shift+E` | Export for offline use |
| `Ctrl+E` | Write or Read |
| `Ctrl+Alt+S` | Split view on or off |
| `Ctrl+F` | Find in the document |
| `Ctrl+Z`, `Ctrl+Shift+Z` | Undo, Redo |
| `Alt+Left`, `Alt+Right` | Back, Forward |
| `F11` | Full screen |

While reading, single keys work too: Space for the next page, `J` and `K` to
scroll, `[` and `]` for headings, `/` to find, `O` for the outline and `?` for the
full list.

## Where your data is

Documents stay where you save them. Quick notes without an open folder go to
**Deltos Slate** in your Documents folder. Settings, recovery copies and earlier
versions are in the app's own data folder. Server passwords are kept in the
system's password store (Windows Credential Manager, the macOS Keychain, the Linux
secret service or the Android Keystore), never in a settings file.

The app goes online only for things you ask for: pictures and videos a document
links to, your own backup storage, Google links you open, and update checks. See
[SECURITY.md](./SECURITY.md).
