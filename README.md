[English](./README.md) / [日本語](./README.ja.md)

# ManulDown for VSCode

ManulDown is a VSCode extension for editing Markdown while viewing the rendered result. Changes are written back to the file while preserving your original Markdown syntax wherever possible.

![ManulDown editor](./images/image.png)

## Features

- **WYSIWYG editing**: Headings, formatting, lists, task lists, tables, callouts, live Markdown syntax conversion, search, and Undo/Redo
- **Image management**: Paste and drag-and-drop import, automatic image moves with document renames/moves, and unused image cleanup
- **Links & structure**: URL and workspace file links, backlinks, footnotes, and an auto-updating table of contents
- **Technical writing**: Syntax-highlighted code blocks, TeX math (KaTeX), and Mermaid diagrams
- **Local live transcription**: Offline real-time transcription of microphone and system audio
- **Export**: PDF (with page preview and page-break editing), Word (`.docx`), standalone HTML, and Markdown (ZIP)
- **VSCode integration**: Theme support (including high contrast) and quick switching with the Markdown source editor

## Usage

Opening a Markdown file (`.md`) opens it in ManulDown by default. You can also open a file manually by:

- Running **ManulDown: Open with ManulDown Editor** from the Command Palette
- Right-clicking a file in the Explorer and choosing **Open With… → ManulDown**

Switch between ManulDown and the Markdown source with the button in the editor title or `Cmd+Option+M` / `Ctrl+Alt+M` (caret position and selection are preserved).

## Feature Guide

### Editing & Preserving Markdown Source

- Edit via the toolbar or by typing Markdown syntax such as `# Heading`, `**bold**`, `*italic*`, `- item`, `1. item`, or `` ```javascript ``.
- Customize which buttons appear on the toolbar, in the **…** menu, or stay hidden via `manulDown.toolbar.items`.
- Fold a section from its heading: hover a heading and click the chevron in the left margin. The fold hides everything down to the next heading of the same or a higher level. It is a view state only and is never written to the Markdown file.
- The sidebar table of contents lists headings up to H4 by default (`manulDown.toc.maxLevel`).
- Unchanged blocks, front matter, raw HTML, and reference definitions keep their original Markdown syntax.
- Callouts support GitHub, Qiita, Zenn, Obsidian, and other dialects ([supported services](docs/callouts.md)).

### Images, Links, Footnotes & Backlinks

- **Images**: Paste or drag and drop images into the editor; moving or renaming a `.md` file in VSCode moves its referenced images along with it. Select an image with `Left` / `Right` from its edge and press `Shift+Up` / `Shift+Down` to resize it. Clean up unreferenced images via the Command Palette or Explorer right-click (or enable it in `manulDown.toolbar.items`).
- **Links**: Use `Cmd+K` / `Ctrl+K` or `/link` to insert URL or workspace file links. Open links with `Cmd+Click` / `Ctrl+Click` or `Cmd+Enter` / `Ctrl+Enter`.
- **Backlinks**: Open the backlinks panel with `Cmd+Option+K` / `Ctrl+Alt+K` or `/backlinks` to see files referencing the current document.
- **Footnotes**: Insert with `/footnote` and click reference numbers to jump between the body and notes.
- **Copy**: Normal copy includes images as HTML/PNG for rich paste targets. Use `Cmd+Shift+C` / `Ctrl+Shift+C` (or right-click → **Copy as Markdown**) to copy Markdown source.

### Math & Mermaid Diagrams

- **TeX math**: Render inline formulas (`$E = mc^2$`) and math blocks (`$$` + `Enter` or `/math`) with [KaTeX](https://katex.org/supported.html).
- **Mermaid diagrams**: Create a `mermaid` code block to preview the diagram, copy its source, export PNG/SVG, or expand it across the editor with zoom and pan.

### Local Live Transcription

Open the **Transcription** panel from the toolbar microphone, `Cmd+Option+R` / `Ctrl+Alt+R`, or `/record`, and choose **Microphone**, **System audio**, or **Microphone + system audio**.

After the initial model download, transcription runs completely offline and never sends audio or text over the network. Notify participants and obtain required permissions before recording.

For platform requirements, OS permissions, and model details, see [Local Live Transcription](docs/transcription.md).

### Export

Export from **… → Export** in the toolbar or using `/export-*` slash commands.

| Format | Overview |
| --- | --- |
| **PDF** | Preview pages and adjust paper size, margins, and page breaks before saving (requires Chrome or Edge) |
| **Word (`.docx`)** | Exports editable headings, tables, lists, footnotes, and equations (uses Chrome or Edge for diagrams and complex visuals) |
| **HTML** | Single self-contained file with styles, images, math, and Mermaid rendering for offline viewing |
| **Markdown (ZIP)** | Bundles the Markdown file and its referenced images into a `.zip` archive |

## Slash Commands

Type `/` at the start of a line or after whitespace (or `Control+/` on macOS / `Alt+/` on Windows/Linux directly after text) to open the insert menu. Type to filter, press `Enter` to run, or `Esc` to cancel.

| Command | Action |
| --- | --- |
| `/link` | Insert a link |
| `/toc` | Insert an auto-updating table of contents block |
| `/footnote` | Add and edit a footnote |
| `/table` | Insert a 2×2 table |
| `/quote` | Convert to or insert a blockquote |
| `/callout` | Insert a callout using the configured default service |
| `/code` | Insert a code block |
| `/math` | Insert a math block |
| `/inline-math` | Insert an inline formula |
| `/checkbox` | Create a task list |
| `/frontmatter` | Insert YAML front matter at the top of the document |
| `/export-pdf` | Open the PDF export preview |
| `/export-html` | Save as an HTML file |
| `/export-word` | Save as a Word document (`.docx`) |
| `/export-zip` | Save as a `.zip` archive with Markdown and images |
| `/record` | Open the transcription panel and choose a recording input |
| `/backlinks` | Open the backlinks panel for the current document |
| `/settings` | Open ManulDown settings |

**Custom templates**: Place a Markdown file such as `~/.manuldown/meeting-minutes.md` to insert its contents with `/meeting-minutes` (names are lowercased and spaces become `-`).

## Keyboard Shortcuts

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Bold | `Cmd+B` | `Ctrl+B` |
| Italic | `Cmd+I` | `Ctrl+I` |
| Strikethrough | `Cmd+Shift+X` | `Alt+Shift+5` |
| Insert link | `Cmd+K` | `Ctrl+K` |
| Insert menu | `Control+/` | `Alt+/` |
| Open link | `Cmd+Enter` | `Ctrl+Enter` |
| Copy as Markdown | `Cmd+Shift+C` | `Ctrl+Shift+C` |
| Resize image (when selected) | `Shift+Up` / `Shift+Down` | `Shift+Up` / `Shift+Down` |
| Undo / Redo | `Cmd+Z` / `Cmd+Shift+Z` | `Ctrl+Z` / `Ctrl+Shift+Z` (`Ctrl+Y`) |
| Find (next / previous match) | `Cmd+F` (`Enter` / `Shift+Enter`) | `Ctrl+F` (`Enter` / `Shift+Enter`) |
| Toggle source editor | `Cmd+Option+M` | `Ctrl+Alt+M` |
| Focus / toggle transcription panel | `Cmd+Option+R` | `Ctrl+Alt+R` |
| Focus / toggle backlinks panel | `Cmd+Option+K` | `Ctrl+Alt+K` |

### Table Operations

Select a range of cells, a row, or a column to apply toolbar formatting across the selection.

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Insert row / column | `Cmd+Ctrl+Shift+Up/Down/Left/Right` | `Ctrl+Shift+Alt+Up/Down/Left/Right` |
| Select column | `Ctrl+Shift+Option+Up/Down` | `Ctrl+Alt+Up/Down` |
| Select row | `Ctrl+Shift+Option+Left/Right` | `Ctrl+Alt+Left/Right` |
| Move selected column / row | `Shift+Left/Right` (column), `Shift+Up/Down` (row) | `Shift+Left/Right` (column), `Shift+Up/Down` (row) |

### Emacs Keybindings (macOS Only)

| Action | Key |
| --- | --- |
| Move up / down | `Ctrl+P` / `Ctrl+N` |
| Move left / right | `Ctrl+B` / `Ctrl+F` |
| Move to line start / end | `Ctrl+A` / `Ctrl+E` |
| Delete line / list item | `Ctrl+K` |
| Yank last `Ctrl+K` text | `Ctrl+Y` |
| Delete backward one character | `Ctrl+H` |

## Settings

Open ManulDown settings via **… → Settings** in the toolbar or `/settings`. See VSCode Settings for all options and defaults.

- **Display & editing**: Default editor (`manulDown.openByDefault`), toolbar layout (`manulDown.toolbar.items`), automatic table of contents (`manulDown.toc.*`), front matter folding (`manulDown.frontMatter.collapsedByDefault`), default callout dialect (`manulDown.callout.defaultService`), and list style (`manulDown.list.*`)
- **Files & export**: Image folder and document-move tracking (`manulDown.images.*`), transcription model and auto-save (`manulDown.transcription.*`), and Chrome/Edge executable path for PDF/Word rendering (`manulDown.pdf.browserPath`)
- **Security (user settings only)**: Remote image display/import (`manulDown.security.allowRemoteImages` / `allowRemoteImageImport`) and out-of-workspace file links (`manulDown.security.allowFileLinks`) are disabled by default. Enable them only for Markdown you trust.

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
