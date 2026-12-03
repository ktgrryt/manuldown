[English](./README.md) / [日本語](./README.ja.md)

# ManulDown for VSCode

ManulDown is a VSCode extension for editing Markdown while viewing the rendered result. Changes are reflected in the Markdown file.

![ManulDown editor](./images/image.png)

## Features

- WYSIWYG editing for headings, formatting, lists, task lists, and tables
- Image paste and drag-and-drop, with images following document moves
- URL and workspace file links, footnotes, and an automatic table of contents
- Syntax-highlighted code blocks, TeX formulas, and Mermaid diagrams
- Local live transcription of microphone and system audio
- PDF preview, page break and layout adjustments, and export
- Automatic Markdown syntax conversion, search, and Undo/Redo
- VSCode theme support, including high contrast themes

## Usage

1. Open a Markdown file (`.md`).
2. Run **ManulDown: Open with ManulDown Editor** from the command palette.

You can also right-click a file in the Explorer and choose **Open With… → ManulDown**.

Switch between ManulDown and the Markdown source with the code/pencil buttons in the editor title or `Cmd+Option+M` / `Ctrl+Alt+M`. The caret position and selection are preserved.

### Basic Editing

Use the toolbar to format text and insert elements. Buttons that do not fit are available in the **…** menu.

Open **… → Settings** (or `/settings`) and search for `manulDown.toolbar.items` (**Toolbar: Items**) to choose whether each button — including Transcription (microphone), Export, Clean Up Unused Images, and Settings — appears on the toolbar (`toolbar`), in the **…** menu (`menu`), or is hidden (`hidden`). Changes apply immediately, and setting every item to `hidden` hides the toolbar completely. Hidden tools remain available through slash commands, shortcuts, or the Command Palette.

| Button | Action |
| --- | --- |
| **B** / **I** / **&lt;/&gt;** | Toggle bold, italic, or inline code |
| **H1–H6** | Change heading level (H1–H3 enabled by default) |
| **• / 1. / ☑** | Switch to an unordered, ordered, or task list |
| **Link** | Insert or edit a link |
| **Footnote** | Add a footnote |
| **Code** | Insert a code block |
| **Math** / **Math Block** | Insert an inline formula or math block |
| **Image** | Import and insert an image file |

Markdown patterns such as `# Heading`, `**bold**`, `*italic*`, `- item`, and `1. item` convert as you type. To create a code block, type a language fence such as `` ```javascript `` and press `Enter`.

### Local Live Transcription

In desktop VS Code, open the **Transcription** panel from the toolbar microphone, `Cmd+Alt+R` / `Ctrl+Alt+R`, or `/record`, and choose **Microphone**, **System audio**, or **Microphone + system audio**.

- **Offline model**: Downloads the runtime and **base** model on first use (SHA-256 verified), then transcribes offline. On macOS the GPU (Metal) does the work, which keeps the CPU nearly idle, and it falls back to the CPU on a Mac with no usable GPU; Windows and Linux use the CPU. Change models (`tiny`–`medium`) or manage the cache via `manulDown.transcription.model`.
- **Live transcript**: The first words appear after about 2 seconds, so you can tell it is listening; after that it updates roughly every 4 seconds. It labels **Mic** / **System** separately when recording both inputs. Pause, resume, or stop from the panel or Command Palette (one recording per window).
- **Copy & history**: Select utterances to copy, or view and discard past recordings from **Recording history**. Completed transcripts auto-save to `manulDown.transcription.directory` (default: `transcripts/${documentName}/YYYYMMDD-HHmmss.md`; toggle via `manulDown.transcription.autoSave`).

| Platform | Requirements |
| --- | --- |
| macOS 13.3+ (Apple Silicon / Intel) | Allow **Microphone** and (for system audio) **Screen & System Audio Recording** in Privacy & Security; Xcode Command Line Tools for initial helper build |
| Windows 10/11 (x64 / ARM64) | Allow desktop microphone access; Windows `tar`, .NET Framework 4.x compiler, and Microsoft Visual C++ runtime |
| Ubuntu-compatible Linux (x64 / ARM64) | whisper.cpp libraries, `/usr/bin/ffmpeg` with PulseAudio, PulseAudio/PipeWire-Pulse; `/usr/bin/pactl` with monitor sink for system audio |

Audio and transcripts stay local and are never sent over the network. Notify participants and obtain required permissions before recording.

### Links

Select text and use **Link**, `/link`, or `Cmd+K` / `Ctrl+K` to open the link field. Enter a URL (HTTP, HTTPS, or `mailto:`), an absolute workspace path, or a relative path starting with `./` or `../`, then press **Apply** or `Enter`. Type at least two characters to search for workspace files.

Workspace files are saved as relative links. Pasting an absolute file path over selected text also creates a link. Invalid and out-of-workspace paths remain plain text.

Open links with `Cmd+Click` / `Ctrl+Click`, or place the caret inside a link and press `Cmd+Enter` / `Ctrl+Enter`.

### Footnotes

Use **Footnote** or `/footnote` to add a note, then edit its text at the end of the document. ManulDown supports `[^label]` and `[^label]: note`, displaying notes in reference order.

- **Navigate**: Click a reference number to open its note, or ↩ to return to the text.
- **Delete**: Select a number in the note list and press `Backspace` to remove the note and all its references. Deleting the last reference in the body also deletes its note.

Copying or moving text preserves its corresponding notes.

### Images and Document Moves

Import images by pasting, dragging and dropping, or using **Image**. They are saved beside the Markdown file in `images/<document name without extension>/`.

To resize an image, select it with `Left` / `Right` from its edge, then use `Shift+Up` / `Shift+Down` to enlarge or shrink it.

When you move or rename a `.md` file inside VSCode, used images in that folder follow it and links are updated. Shared images are copied; unused images stay in place. Document and image moves can be undone together.

Automatic image moves require both locations to be in trusted workspace folders and `markdown.updateLinksOnFileMove.enabled` to be `never`. Set `manulDown.images.moveWithDocument` to `false` to disable them.

To clean up images no longer referenced by any Markdown file in the workspace, use **… → Unused Images…**, right-click a `.md` file or folder in the Explorer, or run **ManulDown: Clean Up Unused Images** / **Clean Up Unused Images in Workspace** from the Command Palette. Review the candidates in the confirmation dialog (with thumbnails in ManulDown) before moving them to the Trash; empty image folders are also removed. Requires a trusted workspace.

### Copying

- **Copy as Markdown**: Right-click a selection and choose **Copy as Markdown**, or use `Cmd+Shift+C` / `Ctrl+Shift+C`. Formatting, links, images, and footnotes are preserved.
- **Normal copy**: A single image copies as PNG; text with images or multiple images copies as HTML with embedded images. The destination must support HTML paste. Animations copy as still images.

If an image cannot be copied, ManulDown shows a warning and copies text and image references instead.

### Math

TeX formulas are rendered with [KaTeX](https://katex.org/supported.html).

- **Inline formulas**: Type `$E = mc^2$` without spaces just inside the `$` delimiters. Click a formula, or select it and press `Enter`, to edit. Press `Enter` to apply or `Esc` to cancel.
- **Math blocks**: Type `$$` on an empty line and press `Enter`, or use `/math` or **Math Block**. The **Preview** switch toggles between TeX editing and the rendered formula.

```` ```math ```` code blocks are also supported. Unchanged formulas keep their original syntax.

### Mermaid Diagrams

Create a code block with its language set to `mermaid`, then use **Preview** to switch between source and diagram. The copy icon copies the source; the download icon saves PNG or SVG.

The expand icon opens the diagram across the editor. Scroll to zoom, drag or use arrow keys to pan, choose **Fit** to see the whole diagram, and press `Esc` to close.

### Exporting HTML

Choose **… → Export → HTML** to save a standalone `.html` file. Styles, images, syntax highlighting, math fonts, and Mermaid rendering are embedded, so the file can be opened offline in a browser without installing Chrome or Edge for export. Formulas and diagrams render when opened with JavaScript enabled. The layout adapts to the browser width.

Remote images follow `manulDown.security.allowRemoteImages`; unavailable or blocked images show alternative text. As with PDF output, external web links and document anchors are preserved; workspace file links are omitted.

### Exporting Word documents

Choose **… → Export → DOCX** to save the current edits as a `.docx` file. Headings, tables, lists, footnotes, and supported equations are editable in Word. Fractions, matrices, and multiline equations retain their structure, with display equations centered on their own lines. Tables keep their column alignment, callouts keep their colors, and code retains its indentation and syntax highlighting.

Mermaid diagrams, formulas that need colors or ruled arrays, and images such as WebP use the same Chrome or Edge installation as PDF export. The resulting pictures are embedded in the document. If a diagram cannot be rendered, its source is kept and a notice appears after saving. Remote images follow the same setting as HTML and PDF export.

### Exporting PDF

Open **… → Export → PDF** in the toolbar to preview your document as pages.

- **Layout**: Adjust paper size, orientation, margins, text size, and page numbers.
- **Page breaks**: Turn on, then click a line between blocks to insert a break. Use **Remove page break** or **Clear all** to remove breaks, and **Done** to finish.
- **Export…**: Save the previewed PDF, including images, formulas, and Mermaid diagrams.

Page breaks are saved per document in the current VSCode environment without changing Markdown. After editing the document, use **Refresh preview** to update; breaks follow their content where possible.

PDF export requires a local workspace in VSCode Desktop and Google Chrome or Microsoft Edge. Browsers are detected automatically; if needed, set `manulDown.pdf.browserPath` to the browser executable (or an `.app` path on macOS).

### Exporting Markdown (ZIP)

Choose **… → Export → Markdown (ZIP)** to save the current edits together with their referenced images in a single `.zip` archive. Bundled images are placed under `images/` inside the archive, and image links in the exported `.md` file are rewritten to match while preserving the rest of the Markdown source.

Remote images follow `manulDown.security.allowRemoteImages`. Unavailable or blocked images keep their original links in the exported Markdown and are reported after saving.

### Preserving Markdown Source

Opening a file leaves its source unchanged. When editing, unchanged blocks, inline formatting, table spacing, and blank lines retain their original syntax.

Front matter, raw HTML, and reference definitions also keep their source. GitHub alert markers such as `[!NOTE]` are displayed as read-only source.

### Slash Commands

Type `/` at the start of a line or after whitespace to open the insert menu. Directly after text, use `Control+/` on macOS or `Alt+/` on Windows/Linux. Type to filter, select with arrows or `Tab`, press `Enter` to run, or `Esc` to cancel.

| Command | Action |
| --- | --- |
| `/link` | Insert a link |
| `/toc` | Insert a table of contents block that updates with headings |
| `/footnote` | Add and edit a footnote |
| `/table` | Insert a 2×2 table |
| `/quote` | Convert to or insert a blockquote |
| `/callout` | Insert a callout using the configured default service |
| `/code` | Insert a code block |
| `/math` | Insert a math block |
| `/inline-math` | Insert an inline formula |
| `/checkbox` | Create a task list |
| `/export-pdf` | Open the PDF export preview |
| `/export-html` | Save as an HTML file |
| `/export-word` | Save as a Word document (`.docx`) |
| `/export-zip` | Save as a `.zip` archive with Markdown and images |
| `/record` | Open the transcription panel and choose a recording input |
| `/backlinks` | Open the backlinks panel for the current document |
| `/settings` | Open ManulDown settings |

A `/toc` block updates with heading changes. Click an item to jump to its heading. Its contents are read-only; click the frame's padding and press `Backspace` / `Delete` to remove the whole block. To make an existing plain-list table of contents update automatically, replace it with a new `/toc` block.

The slash menu is unavailable inside code blocks, table cells, or during IME composition.

Add a file such as `~/.manuldown/meeting-minutes.md` to insert its contents with `/meeting-minutes`. Names are lowercased and spaces become `-`; duplicate command names are ignored.

### Keyboard Shortcuts

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Bold | `Cmd+B` | `Ctrl+B` |
| Italic | `Cmd+I` | `Ctrl+I` |
| Strikethrough | `Cmd+Shift+X` | `Alt+Shift+5` |
| Insert link | `Cmd+K` | `Ctrl+K` |
| Insert menu | `Control+/` | `Alt+/` |
| Open link | `Cmd+Enter` | `Ctrl+Enter` |
| Copy as Markdown | `Cmd+Shift+C` | `Ctrl+Shift+C` |
| Undo / Redo | `Cmd+Z` / `Cmd+Shift+Z` | `Ctrl+Z` / `Ctrl+Shift+Z` |
| Find | `Cmd+F` | `Ctrl+F` |
| Next / previous match | `Enter` / `Shift+Enter` | `Enter` / `Shift+Enter` |
| Toggle editor | `Cmd+Option+M` | `Ctrl+Alt+M` |
| Focus / toggle transcription panel | `Cmd+Option+R` | `Ctrl+Alt+R` |
| Focus / toggle backlinks panel | `Cmd+Option+K` | `Ctrl+Alt+K` |

#### Table Operations

Select a range of cells, a row, or a column to apply or remove toolbar formatting across the selection.

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Insert row / column | `Cmd+Ctrl+Shift+Up/Down/Left/Right` | `Ctrl+Shift+Alt+Up/Down/Left/Right` |
| Select column | `Ctrl+Shift+Option+Up/Down` | `Ctrl+Alt+Up/Down` |
| Select row | `Ctrl+Shift+Option+Left/Right` | `Ctrl+Alt+Left/Right` |
| Move selected column / row | `Shift+Left/Right` (column), `Shift+Up/Down` (row) | `Shift+Left/Right` (column), `Shift+Up/Down` (row) |

#### Emacs Keybindings (macOS Only)

| Action | Key |
| --- | --- |
| Move up / down | `Ctrl+P` / `Ctrl+N` |
| Move left / right | `Ctrl+B` / `Ctrl+F` |
| Move to line start / end | `Ctrl+A` / `Ctrl+E` |
| Delete line / list item | `Ctrl+K` |
| Yank last `Ctrl+K` text | `Ctrl+Y` |
| Delete backward one character | `Ctrl+H` |

### Settings

Use **… → Settings** in the toolbar or `/settings` to open ManulDown settings.

| Setting | Default | Description |
| --- | --- | --- |
| `manulDown.toolbar.items` | Per-button defaults | Choose `toolbar`, `menu` (**…**), or `hidden` for each button (including H1–H6, Transcription, Export, Clean Up Unused Images, and Settings); hiding all items hides the toolbar |
| `manulDown.toc.enabled` | `true` | Automatically show a table of contents when headings exist |
| `manulDown.callout.defaultService` | `github` | Initial format for `/callout`. New callouts use the last service chosen in a callout’s **…** menu until the VS Code window restarts or reloads. [Supported services](docs/callouts.md) |
| `manulDown.openByDefault` | `true` | Open Markdown with ManulDown by default |
| `manulDown.dateFormat` | `YYYYMMDD` | Date order for displays and filenames (`YYYYMMDD`, `DDMMYYYY`, `MMDDYYYY`) |
| `manulDown.list.dashStyle` | `false` | Use `-` for bullet markers |
| `manulDown.list.indentSize` | `2` | Indentation width when the document style cannot be detected (`2` or `4` spaces) |
| `manulDown.images.directory` | `images/${documentName}` | Image save folder (supports `${documentName}` and `${workspaceFolder}`) |
| `manulDown.images.moveWithDocument` | `true` | Move images with document moves and renames |
| `manulDown.transcription.model` | `base` | Local transcription model (`tiny`, `base`, `small`, `medium`) |
| `manulDown.transcription.autoSave` | `true` | Auto-save completed transcripts and use them for recording history |
| `manulDown.transcription.directory` | `transcripts/${documentName}` | Transcript auto-save folder (supports `${documentName}` and `${workspaceFolder}`) |
| `manulDown.transcription.reminderMinutes` | `120` | Minutes of recording before showing a modal reminder to prevent accidental recording (`0` disables; user settings only) |
| `manulDown.pdf.browserPath` | Empty | Chrome, Edge, or Chromium executable for PDF/Word rendering (auto-detected if empty; user settings only) |
| `manulDown.security.allowRemoteImages` | `false` | Display remote HTTP/HTTPS images |
| `manulDown.security.allowRemoteImageImport` | `false` | Download and import remote HTTP/HTTPS images |
| `manulDown.security.allowFileLinks` | `false` | Open `file://` and local links outside the workspace |
| `manulDown.security.showRecordingNotice` | `true` | Show participant-notice confirmation before recording |

The `manulDown.security.*` options can only be changed in user settings. Enabling them allows outbound requests, image downloads, or opening local files, applications, and network shares. Enable them only for Markdown you trust.

Creating a link does not access its URL. Opening local links outside the workspace requires `manulDown.security.allowFileLinks`.

## Development

Use Node.js 22.13 or later for development.

```sh
npm ci
npm run compile
npm test
npm run lint
```

Run `npm run test:pdf` with Chrome or Edge installed to verify actual PDF generation and the preview UI.

Use `npm run watch` to watch TypeScript changes. Extension code is in `src/`, editor UI in `media/`, and tests in `test/`. See [CHANGELOG.md](./CHANGELOG.md) for release history.

## License

[MIT](./LICENSE)

UI icons use IBM [Carbon Icons](https://github.com/carbon-design-system/carbon/tree/main/packages/icons) under Apache 2.0. See [third-party notices](./THIRD_PARTY_NOTICES.md).
