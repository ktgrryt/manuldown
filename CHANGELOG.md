# Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog and this project adheres to Semantic Versioning.

## [Unreleased]

## [2.7.3] - 2026-12-27

### Fixed
- Fix Undo (`Cmd+Z` / `Ctrl+Z`) and other editor shortcuts showing "Open a ManulDown editor to use document history." when a ManulDown tab is active, including right after adding a table column or row from the hover insert line.

## [2.7.2] - 2026-12-26

### Added
- Align a table column with the buttons that appear above it when it is selected.

### Changed
- `Tab` with a table column or the header row selected moves to the buttons above it. It went to a cell before.
- Update Mermaid from 11 to 13. Some diagrams look different: flowchart nodes are larger with right-angled branches, and mindmaps spread horizontally. Text on custom-colored nodes and in ER diagram rows is easier to read.
- Update KaTeX to 0.19.
- Show link definitions in quotations and in every list as read-only source, like definitions elsewhere. Some were hidden, and were removed from the file when an item was added to the list or the quotation was changed.

### Fixed
- Show the alignment of table columns (`:---:` and `---:`) in the editor. All columns were shown aligned to the left, although the file and the exports had the alignment.
- Fix files that could not be saved when an HTML comment or a tag such as "<pre>" was not closed and two or more blank lines followed.
- Fix HTML that is not closed being turned into a code block when it contained a code fence or a link definition and another part of the file was edited.
- Fix a code block at the start of a list item that is not closed in the file, as in "- ```sh". The next line that is not indented was shown as part of the code, and was written into it when another part of the file was edited.
- Fix list-like lines directly below an HTML tag that is not closed, or below a closing tag, as in "<div>" followed by "- item". The HTML was turned into a code block when another part of the file was edited.
- Fix the line below a list item that is only a heading, a rule, or HTML, as in "- # Title". When that line is not indented, it was shown as part of the item, and was indented when another part of the file was edited.
- Fix files that could not be saved when a code fence with more than a language, as in "```js title=...", was below "10. text" that directly follows a paragraph, or behind "- - [ ]".
- Show a footnote that is directly below a heading, a rule, a comment, code, or a formula as a footnote. It was shown as source, and a blank line was added above it when another part of the file was edited.
- Fix text, headings, and rules below a list that is indented by two or three spaces. When they were indented, too, they were treated as part of the list, and the list was rewritten with an extra empty item when another part of the file was edited.
- Fix the last item of an indented list being shown as text, as in "- b", in a file that does not end with a line break.
- Fix a list that could be indented differently on save when another file with the same list was edited before.
- Fix a link definition at the start of a list item, as in "- [name]: https://example.com". Links could not use it, and the definition and those links were turned into plain text when another part of the file was edited. It is shown as read-only source now, like definitions elsewhere.
- Keep the parts of a file that were not edited exactly as they are, whatever is above or below them. A part whose meaning depends on its neighbors, such as text below an indented list or below code that is not closed, was written again when another part was edited.
- Keep how a paragraph, heading, or code block is written when only text in it is changed. Indented code and "~~~" were changed to "```", for example, and a heading underlined with "===" to "#".
- Keep the blank line below a quotation or a list that ends with a definition of a link or a footnote. When the text on both sides of it was changed or the quotation was moved, it was removed, and other Markdown apps showed the text below as part of the quotation.
- Fix files that could not be saved, and content that was not shown, when a callout contained HTML.
- Fix paragraphs that were split in two below a line such as "[name]: text" that is not a link definition, or a line such as "[name]:" being repeated when the heading below it was edited.
- Fix definitions of links and footnotes in lists, quotations, and callouts in them that were not shown, and were removed from the file when the list was changed. The words behind the language of a code fence were lost in the same way below "$$" that is not closed.
- Write the file as it was when an edit is undone. After replacing or deleting a large part of a file, Undo brought the text back, but lists got blank lines, numbered lists were numbered again, and "~~~" became "```", for example.
- Write edits in long files to the file about twice as fast. In a file of several thousand lines, the first edit could hold up VS Code for seconds.

## [2.7.1] - 2026-12-25

### Changed
- Group live transcription into longer segments (up to about 30 seconds, splitting on pauses of 2.5 seconds or longer) while keeping the 4-second live update interval, and insert line breaks at natural sentence and pause boundaries for readability.

## [2.7.0] - 2026-12-25

### Security
- Update `es-toolkit` to address GHSA-mc5p-3gj7-h877 and rebuild the Mermaid bundle.

### Fixed
- Keep the caret on the same text, and at the same height on screen, when the file changes outside the editor (format on save, Git, another editor or tool). It used to move to a different line, list item, or table cell when content was added or removed above it, and to the start of the document after choosing "Reload External Changes".
- Fix Japanese and other IME input at the start of a block directly below a code block merging that block into the code and moving the caret there.
- Fix Japanese and other IME input at the start of a block directly below an HTML block. The text appeared inside the HTML block and was never saved, and the first letter stayed behind.
- Fix the first letter staying in the text ("kか") when Japanese or other IME input starts right after inline math.
- Keep strikethrough when typing after deleting part of its text, or when pasting plain text into it. The formatting used to be removed from the whole strikethrough, and typed text went in front of it. Deleting all of its text still ends the formatting.
- Fix Japanese and other IME input being struck through right after all text of a strikethrough was deleted, and strikethrough turned on elsewhere after such a deletion not applying to the typed text.
- Fix an empty task at the end of a list turning into the text "[ ]" when the file was opened again.
- Show `<br>` in a table cell or a heading, which is how a line break is saved there, as a line break after the file is opened again. It used to appear as read-only HTML source.
- Fix a stray backslash left at the end of a paragraph after splitting it at a line break written as `\`.
- Fix the caret jumping to the end of the paragraph after deleting the space that follows an image.
- Fix ArrowDown at the start of a line skipping the whole table below it.
- Show where the caret is in places that had no visible sign of it:
  - The "…" button of a table of contents or a callout, the buttons of a code block, and the items of menus and side panels had no frame when they were reached with Ctrl+N, Ctrl+P, Ctrl+F, or Ctrl+B after a mouse click.
  - The checkbox of a task has a frame while the caret is on it. Only its color changed, which many themes did not show. The selected item of the export and "More tools" menus is easier to see, too.
  - Below or above a table of contents, the caret could stay between two blocks, where it is not drawn.
- Fix the arrow keys around a table of contents or an HTML block. They skipped the block next to it or jumped to an earlier line, and could not get past a table of contents with a code block, a formula, or HTML below it. Rules, tables, lists, and callouts passed over the block beside them.
- Fix the caret jumping to the start of the document at the next key or mouse movement when an HTML block or a table of contents between two such blocks was selected. Typed text went to the start of the document.
- Save the spaces typed in the editor as ordinary spaces. Many edits, such as Enter next to a space or deleting a word, used to write an invisible no-break space (U+00A0) to the file, which broke searches and showed up in diffs. No-break spaces the file already has are kept, and so is an indent of two or more spaces typed at the start of a line, which Markdown cannot store as ordinary spaces.
- Make a task when `[ ] ` or `[x] ` is typed at the start of a list item, so typing `- [ ] task` works. It used to be saved as the text `\[ \]`.
- Fix ArrowDown and ArrowUp skipping footnotes that are written between other blocks, and stopping at a footnote's number instead of its text.
- Keep the spaces between an image and the text beside it when that text is edited.
- Fix the callout type and format menus closing right after they opened when a late resize or scroll event arrived.
- Stop deleting more than intended with Backspace and Delete (also with Option, Command, or Ctrl):
  - Backspace at the start of the text below a table deleted that whole paragraph, and Delete at the end of the line above a table deleted the table when the key was held.
  - Backspace, Delete, or Ctrl+K at the checkbox of a nested task also deleted the task it belongs to, and sometimes the whole document. The tasks below it are kept now, too.
  - Joining two lines deleted the formulas in the second line, and an image at its start. Delete before a footnote definition moved the note's text into the paragraph and deleted the note.
  - Deleting the only letter of a list item also deleted a rule, an empty table, or an empty quotation below it, or an image next to the letter.
  - Deleting a word or a selection next to an image, a formula, or a footnote took that object, or the next block, along.
- Keep raw HTML tags that stand next to each other, such as `<kbd>A</kbd><kbd>B</kbd>`, when another place of the file is edited. Every save after an edit used to drop some of them.
- Change only what was edited in the file. Editing one letter used to rewrite the whole block, and to add blank lines elsewhere in files with task lists, quotations, or tables.
- Fix edits no longer being saved, and Undo no longer working, after Japanese or other IME input at the edge of a table.
- Fix edits not being saved while a list item that starts with a code block is followed by an empty line, and code in lists being changed when the list was edited, for example `* * *` becoming two lines.
- Keep a rule (`---`), a table, or code in a list item that has no text of its own. They were not saved, or were saved in a form that other Markdown viewers show outside of the list.
- Keep line breaks in list items. One Backspace anywhere in a list used to remove them from all of its items.
- Fix an empty formula block (`$$`) followed by another one being saved with mixed-up delimiters.
- Fix Enter and Backspace in lists with blank lines between the items, in tables and inline code inside of lists, next to images and formulas, and in an emptied task, where Enter checked the box instead of ending the list.
- Fix Delete in an empty line above a task, which broke the task into the text "[ ]", or did nothing the first time in a list. In an empty list item it also took the item below apart when that had several paragraphs, a quotation, or code.
- Fix Delete at the end of a task, or in an empty one, that has nested items. It could save the joined text in front of the bullet of the next item (`text- item`), or delete the nested items. Fix Delete doing nothing above an empty item that has nested items, the caret going to the wrong place after an empty callout in a list was deleted, and Backspace in an empty line below an image in a list deleting the image or the list.
- Fix Backspace in the first line of a paragraph in a quotation, which moved the line above the whole quotation when a list, code, a heading, or a table was in front of it.
- Fix Delete in front of an image leaving a line break, Backspace behind an image only deleting the space between them, and Backspace doing nothing between an image and bold text. In front of a formula or footnote behind inline code, Delete moved it or deleted the next object.
- Fix typing, IME input, Enter, and paste over a selection that spans several blocks or ends next to an image or a formula. They could lose or repeat text, drop table rows, or remove the list or heading formatting.
- Fix a stray backslash saved when a heading, a list, or code is pasted next to a line break.
- Fix typing after a triple click joining the next paragraph to the replaced one.
- Fix the checkbox, list, quotation, heading, code, and formula buttons when several blocks are selected or the block has formulas, footnotes, or images. They could delete or reorder text.
- Fix ArrowUp and ArrowDown jumping back, staying in place, or skipping a line near images, tables, formulas, and nested lists.
- Fix the caret jumping in list items that have more content below a nested list. ArrowLeft at the start of a nested item went down to the paragraph below the list, ArrowRight skipped that paragraph, and deleting its last letter sent the caret to the first line of the item. Fix the arrow keys getting stuck at the language label of code in a list, and skipping the empty line of a task.
- Keep the order of the content of a list item with Tab, Shift+Tab, and Enter. Paragraphs, images, tables, and code below a nested list moved above it, or into another item. Enter in the text of an item now takes everything below the caret along to the new item, and the caret stays in the new item.
- Fix Backspace and Delete at an empty line of a task that has more content below it. They did nothing, or left the caret in front of the checkbox.
- Stop changing the file when the caret only moves. The arrow keys added an empty paragraph next to a quotation at the end of a list item, and next to a rule at the edge of a list item, a quotation, or a callout, instead of going on to the next line.
- Stop at rules and images in lists with ArrowDown and ArrowUp, as outside of lists.
- Fix the language field of a new code block sometimes closing right after it opened.
- Put the caret where the edit was after Undo and Redo, and fix Undo stopping right after a code block was inserted. Undo in the search, formula, and code language fields no longer changes the document behind the history.
- Show numbered lists that are indented by two or three spaces, and a table that starts a list item, as such. They used to appear as plain text. Content of a "10." item below a nested list is no longer shown as code. Paragraphs, quotations, and code now stay in a nested item that is indented by an unusual number of spaces, such as three. A footnote may directly follow the definition of a link.
- Keep typed text that looks like Markdown as text after the file is opened again, such as `#`, `1.`, `~~~`, or a heading that ends in ` #`, and keep typed URLs with `_`, `~`, or `$` working.
- Fix bold, italic, and strikethrough next to letters when the formatted text starts or ends with punctuation, code, or a link.

## [2.6.15] - 2026-12-22

### Security
- Harden Mermaid CSS sanitization against backslash quote/structural escape breakouts and sibling combinators (`~`, `+`) escaping the diagram scope.
- Reject NTFS Alternate Data Stream colons in `file:` URIs and asset directory templates, and fail closed on Windows NT Object Manager / device symlink targets (`\??\GLOBALROOT\...`, `\DosDevices\UNC\...`) and non-missing `lstat` errors.
- Disable Markdown image path resolution when falling back to plain text synthesized from HTML-only clipboard payloads, and ignore clipboard footnote/callout/math elements nested inside dropped HTML tags (`<svg>`, `<noscript>`, `<template>`, etc.).
- Harden `discardWorkspaceTranscript` with `O_NOFOLLOW`, `nlink <= 1`, and `dev`/`ino` validation, strip `?query`/`#hash` from `file:` document URIs in `parseTranscriptRecord`, re-verify workspace containment before previewing cleanup candidate images, and guard inactive/disposed panels on image notifications, callout service updates, and clipboard results.

### Fixed
- Fix multi-panel editor sync (including preserving queued edits across split-editor focus switches and closing only the originating column's tab), Webview message error handling, inactive-panel `imageInsertFailed` cleanup, and command `enablement` conditions for editor and recording actions.
- Fix Markdown roundtrip and parser edge cases, including nested emphasis (`**_a_ b _c_**`, `<strong><em>a</em>b<em>c</em></strong>`, `x<strong><em>a</em> b <em>c</em></strong>`), badge reference links (`[![...](...)][ref]`), blank lines after images, CRLF footnote definitions, HTML comments and non-delimited HTML blocks inside callouts, standalone fenced HTML opening tags, reserved-prefix TOC/export heading IDs (while keeping canonical Markdown TOC anchors), mid-document footnote selection mapping, short table delimiter lines in PDF export, XML-valid Mermaid `<br/>` SVG serialization, and `<ol start="0">` clipboard HTML.
- Fix link resolution and image path handling for filenames containing literal `%`, `#`, or `?`, consecutive footnotes, untrimmed reference labels, inline code brackets in alt text, non-ASCII URL fragments without double-encoding, consistent percent-encoded scheme/drive rejection, and unlinking partial image files on write failure.
- Fix table, list, code block, search/replace, footnote, keyboard navigation, and Enter/Backspace editing edge cases (including multiline pasted table cell `<br>` preservation, stale selection cleanup on external updates, Mermaid search reveal and `replaceAll` across multiple ranges, cascading nested footnote deletion on replacement input, excluding non-navigable elements in backward cursor movement, inserting rows above headers, and cell block detection).
- Fix transcription session path parsing for POSIX filenames containing colons while rejecting URI schemes, and roll back recording phase if resuming capture fails synchronously.

## [2.6.14] - 2026-12-21

### Security
- Harden editor HTML sanitization (`DROP_WITH_CONTENT_TAGS` and non-HTML `namespaceURI` stripping), require trusted internal copies to restore `data-mdw-front-matter`, and tighten live Markdown link/image conversion defaults.
- Tighten Quarto callout header attribute validation and bound `mathBlock.start` scanning to prevent quadratic slowdown on repeated paragraphs.
- Harden Mermaid and SVG CSS sanitization (preserving Mermaid 11 Stylis `--mermaid-font-family` rules while blocking arbitrary `:root`, unscoped selectors, line-continuation escapes, internal `data-*` attributes, and cyclic/explosive `<use>` graphs), namespace exported Mermaid diagram IDs, and cap editor Mermaid renders.
- Switch `sanitizedNativeEnv` to a strict allowlist, narrow Webview `localResourceRoots` to `media/`, guard `resolveImageSrc` against disposed/non-current panels, and add `script-src-attr 'none'` / `worker-src 'none'` CSP hardening to PDF export and preview pages.
- Harden transcription asset and session handling with `O_NOFOLLOW` file reads, null-prototype manifest maps, and Windows `SystemRoot` validation.

### Fixed
- Fix Mermaid 11 diagram styles being stripped by the `:root` CSS rule check.
- Fix headless PDF browser pool races, enforce isolated print contexts with prompt abort cancellation, guard Word equation/alignment null cases, and avoid repeated transcription runtime rebuilds within a session when OS keyring storage is unavailable.

## [2.6.13] - 2026-12-17

### Fixed
- Fix local transcription returning empty text on Windows and Linux. `whisper-cli` was started with the input `-` (stdin) and no output name, so it took `-` as the output name too, which means stdout and turns its per-segment printing off; it exited with code 0 and printed nothing. The recognizer now passes `-of NUL` (Windows) or `-of /dev/null` (Linux).
- Fix browser tests failing with `Cannot read properties of null (reading 'dataset')` on a slow machine. The tests polled `document.body.dataset.editorState` right after `Page.navigate`, when a document that is still loading has no `document.body` yet, and the first poll threw. The waits now check `document.body` first. The select-all browser test also failed with `Inspected target navigated or closed` when its reload was still in progress; it now asks again when the browser gives that answer.

## [2.6.12] - 2026-12-14

### Security
- Harden Markdown/HTML parsing, DOM sanitization, export allowlists, Mermaid Shadow DOM isolation, SVG sanitization, local/remote symlink and URL validation, application-scoped security settings, ZIP archive entry validation, and ReDoS protections across editor, export, and transcription pipelines.
- Guard Webview `message` listeners against embedded child iframes while preserving VS Code host messaging compatibility.

### Changed
- Refactor `MarkdownEditorProvider` and Webview editing/navigation controllers into focused modules.

### Fixed
- Fix transcription `requestId` forwarding and `vscodeApi` handling.

## [2.6.11] - 2026-12-07

### Added
- Add a `Heading breaks` layout option (`Off`, `Before H1`, `Before H1–H2`, `Before H1–H3`) in the PDF preview to automatically start chapters or sections on a new page.
- Support manual page breaks before individual list items and table body rows in the PDF preview, with source-anchored persistence and repeated table headers.

### Changed
- Improve automatic PDF pagination for short tables, lists, footnotes, inline TOCs, long code blocks (`widows`/`orphans`), nested list parent items, colon-terminated lead-in lines, extra blank lines after headings, and tall images or Mermaid diagrams following headings.
- Replace the injected `Footnotes` heading in PDF and HTML exports with a subtle top divider line.
- Reorder the PDF preview toolbar to `Layout ▾`, `Page breaks`, `Reset`, `|`, `Export…`, remove the permanent refresh button in favor of stale-document refresh and error-banner `Retry` actions.

### Fixed
- Fix PDF cancellation error handling, callout picker `Escape` handling, and browser test stability.

## [2.6.10] - 2026-12-07

### Changed
- Store PDF page breaks in a bounded LRU store and clean up legacy keys.

### Fixed
- Clear empty headings (`H1`–`H6`) into normal paragraphs on Backspace, including above blank lines or math blocks and when containing invisible characters or empty inline wrappers.
- Fix brief blue selection flash when clicking an image.

## [2.6.9] - 2026-12-07

### Added
- Add `/frontmatter` slash command and collapsible front matter blocks (`manulDown.frontMatter.collapsedByDefault`), with typing, paste, deletion, `Ctrl+K`, focus highlight, and search reveal support.
- Add `manulDown.toc.maxLevel` (default `3`, H1–H3) to configure the maximum heading level shown in the sidebar table of contents.
- Add an inline `/toc` options (`…`) menu with keyboard cursor navigation to configure each block's maximum heading level (`H1`–`H6`, default `3`, persisted via `<!-- manuldown:toc max-level="..." -->`).

### Fixed
- Fix opaque source Undo and CRLF preservation, non-ASCII link Undo, and multi-cell table cut.
- Fix Mermaid syntax error SVGs leaking into the document body.
- Embed callout SVG icons and strip editor ARIA attributes in HTML and PDF exports.

## [2.6.8] - 2026-12-06

### Added
- Add configurable table row and column headers.
- Add an Undo action to unused image cleanup notifications.
- Animate the toolbar microphone icon with live recording level.

### Changed
- Restyle callouts with a minimal tinted look and unify styles across editor, PDF, and Word exports.
- Improve blockquote visibility and contrast across themes, refine toolbar icons/placement, and hide unused image cleanup from the default toolbar menu.
- Replace `fflate` and `turndown-plugin-gfm` with built-in implementations.

### Fixed
- Fix select-all (`Cmd+A` / `Ctrl+A`) copy, cut, paste, Enter, IME composition, footnote, table, and front matter clipboard edge cases so headings, code blocks, tables, images, and other formatting are preserved.
- Fix Undo/Redo immediately after Search & Replace (`Replace` / `Replace All`) while focus stays in the replace input, and immediately refresh open search highlights and match counts on Undo/Redo.
- Preserve pre-conversion Markdown syntax as its own Undo step when inline or block Markdown auto-conversion runs (`**bold**`, `` `code` ``, `# heading`, etc.).
- Prevent scroll jump when focusing the editor from table handles.

### Security
- Update nested `minimatch` to address GHSA-3924-r96c-gp9w and harden GitHub Actions workflows with job isolation and SHA pinning.

## [2.6.7] - 2026-12-04

### Fixed
- Fix range deletion across a parent list item and its nested children (Backspace, Delete, Ctrl+H, Ctrl+D, Cut, typing over selection, and forward Delete at item end) so deleted nested items are not restored, emptied parents cleanly merge or wrap without leaving stray empty bullets or `<br>` breaks, and the caret lands inside a surviving item.
- Fix Markdown serialization and roundtrip for an empty task list parent with nested task items.

## [2.6.6] - 2026-12-04

### Fixed
- Move the caret to the end of the preceding blockquote when pressing Backspace or macOS Ctrl+H on an empty line immediately below it, and keep Enter on an empty line inside a callout within the callout instead of exiting to plain text.
- Fix duplicate selection border when clicking an image.
- Fix callout blank line spacing in PDF export and macOS Emacs keybindings across callouts, code blocks, the Mermaid viewer, toolbar overflow, and PDF preview thumbnails.

## [2.6.5] - 2026-12-04

### Fixed
- Bundle the PDF preview script and its modules into `media/vendor/pdf-preview.bundle.js` so PDF export preview no longer hangs on "Preparing PDF…" in packaged VSIX builds.

### Security
- Update `dompurify` to address GHSA-qm7q-q8h9-jg8q and rebuild the Mermaid bundle.

## [2.6.4] - 2026-12-04

### Security
- Keep Webview and HTML code-block preview CSP `img-src` restricted to `data:` (and local webview resources) even when `allowRemoteImages` is enabled, proxying allowed `https://` images through the host's DNS/private-IP/redirect validation and SVG sanitization.
- Verify the local transcription runtime manifest digest against `ExtensionContext.secrets` so simultaneous binary and manifest tampering in the runtime directory is detected.
- Sanitize environment variables when spawning the headless browser for PDF export.
- Bound `<use>` reference depth, cycles, and total expanded node count in the SVG sanitizer.
- Consolidate Mermaid DOM/CSS sanitization across the editor, modal viewer, and export pipeline into a shared allowlist-based sanitizer.

### Changed
- Reuse a pooled headless browser with idle timeout and cache embedded KaTeX WOFF2 fonts during PDF preview and export.
- Bundle and minify the Webview editor script and modules into `media/vendor/editor.bundle.js`, eliminating serial dynamic module imports.
- Consolidate DOM preprocessing passes and reuse nested converters during `htmlToMarkdown` conversion.
- Cache validated local and remote Webview image resolutions with size/TTL bounds, parallelize workspace `.md` scanning for backlinks and image maintenance, switch startup activation to `workspaceContains:**/*.md`, and lazily initialize `TurndownService`.

## [2.6.3] - 2026-12-04

### Fixed
- Normalize Windows drive-letter casing when computing relative paths for image saving, moving, cleanup, and workspace link suggestions.
- Prevent discarding local transcription drafts when workspace transcript deletion fails, avoid `Capture.stop()` hanging when `spawn` emits `error` without `close`, validate positive integer `ownerPid` values, prevent `int` overflow after long sleep in Windows audio capture, and check `fwrite`/`fflush` errors in the macOS recognizer.
- Guard malformed footnote IDs, missing footnote links, and orphan table cells during Word export.

## [2.6.2] - 2026-12-03

### Changed
- Use GPU (Metal) for local Whisper transcription on macOS with automatic CPU fallback, rebuilding older cached macOS runtimes.
- Show the first live transcription update after 2 seconds (including after resuming from pause), followed by updates every 4 seconds.

### Security
- Harden URI, CSS, DOM, SVG, export, and local transcription runtime/process security.

### Fixed
- Fix editor, export, and transcription edge-case bugs.

## [2.6.1] - 2026-12-03

### Added
- Keyboard shortcut (`Cmd+Alt+K` / `Ctrl+Alt+K`) and `/backlinks` slash command to focus and toggle the Backlinks side panel.
- `Ctrl+A` / `Ctrl+E` horizontal edge navigation across Backlinks and Transcription panel headers, footers, and popups.

### Changed
- Unify each Backlinks file entry and its reference snippets into a single focusable card, simplify Markdown/HTML links in backlink snippets to their display text, and fill the full second line before clamping.
- Move focus directly to the panel switcher title when pressing Up / `Ctrl+P` from the top item of Backlinks or Transcription.
- Shorten the unused-image cleanup menu label to **Unused Images** and exclude `docs/**` from VSIX packages.

### Security
- Update `minimatch` and `cross-spawn` dependencies to resolve audit vulnerabilities.

## [2.6.0] - 2026-12-03

### Added
- Backlinks side panel listing workspace Markdown files that link to the active document (defaulting to the **…** menu, using the Carbon `text-link` icon when placed on the toolbar, automatically disabled when no backlinks exist, and switchable in place with the Transcription panel from the side-panel header title).
- Modal reminder for long-running transcription recordings (`manulDown.transcription.reminderMinutes`).
- Whole-block selection for callouts, blockquotes, footnotes, horizontal rules, and images.

### Changed
- Replace `manulDown.toolbar.visible` with per-item `toolbar`, `menu`, and `hidden` placement under `manulDown.toolbar.items`.
- Copy single images as PNG without alt text or HTML wrappers.

### Security
- Harden remote image fetches, link handling, SVG sanitization, transcription, and exports.

### Fixed
- Preserve image render sizes across hidden or narrow editor layouts and remove async link preflight checks before enabling Open.

## [2.5.2] - 2026-11-28

### Added
- Export Markdown together with referenced images as a single `.zip` archive from **… → Export → Markdown (ZIP)** or `/export-zip`, placing bundled images under `images/` and rewriting links while preserving the rest of the Markdown source.

## [2.5.1] - 2026-11-28

### Security
- Block SSRF targets (private/loopback/metadata IPv4/IPv6 ranges, reserved hostnames, embedded credentials, private DNS results, and unsafe/downgraded redirects) and validate MIME/payload bytes during remote image import and export.
- Sanitize Mermaid SVGs in the editor preview, expanded viewer, and HTML/PDF exports (stripping external `href`/`xlink:href`, `on*`, and `target` attributes), and restrict HTML code block preview CSP away from `http:`.
- Declare `capabilities.untrustedWorkspaces` (`limited`), block workspace image saving and transcript deletion in Restricted Mode, restrict `manulDown.openByDefault` to application scope, and block reserved metadata folders (`.git`, `.hg`, `.svn`, `.vscode`) before and after `${documentName}` expansion.
- Require active editor panels for privileged webview messages (`copyMarkdown`, interactive `transcription` actions, exports, image saves, clipboard writes), reject percent-encoded URI schemes in link resolution, verify intermediate symlinks during fixed-directory transcript scanning, and stat custom slash templates before reading.

### Fixed
- Preserve signed remote image query parameters (`?token=...&w=...`), support `?query`/`#fragment` suffixes and literal `#` filenames on local images, and unify case-insensitive `https:`/`data:` handling.
- Clean up active transcription state on synchronous capture startup errors and recover cleanly when pausing fails, cap shared image copy sizes and CDP pipe buffers, cache Prism VM evaluation for Word exports, and avoid quadratic scanning on footnote definitions.

## [2.5.0] - 2026-11-27

### Added
- Local audio transcription for microphone and system audio with side-panel transcript UI, workspace transcript storage, configurable directories, recording badges, and keyboard workflows (`/record`).
- Unused image cleanup with an in-editor review popup and configurable image/transcript directories and date formats (`manulDown.dateFormat`).
- Editable YAML/TOML front matter blocks, smooth cursor navigation across opaque raw HTML, and keyboard navigation for code block / Mermaid / Front Matter toolbars.

### Changed
- Limit quotations to a single level and merge split blockquotes automatically.
- Improve PDF preview refresh synchronization, add a layout reset control, and simplify the toolbar UI.

### Fixed
- Prevent save-sync livelocks and false sync errors, harden image MIME/scheme/nonce security, isolate global editor associations, and scope keybindings away from inputs and terminals.
- Fix Markdown roundtrip fidelity and eliminate ReDoS risks across inline math, multi-line HTML comments, reference definitions, table cell line breaks/checkboxes, empty code blocks, adjacent emphasis, and underscores inside code/math.
- Preserve URLs verbatim when pasting indented or quoted fenced code blocks, multi-backtick code spans, HTML clipboard `<pre>`/`<code>` blocks, or into `<pre>`-level carets.
- Improve Undo/Redo, IME composition, search bar, image resize cancellation, Mermaid/table/footnote/list editing, HTML/PDF/Word export guards, and transcription process lifecycle and auto-save handling.

## [2.4.5] - 2026-11-21

### Changed
- Show export formats beside the toolbar menu and open the submenu on hover.

### Fixed
- On macOS, move the caret to the end of the current line when pressing Control+E inside inline code. Place the caret outside the code when it ends the line.

## [2.4.4] - 2026-11-19

### Added
- Insert and edit GitBook hints, MyST / Jupyter Book admonitions, and Quarto callouts in Markdown files. The GitHub / GitLab format also covers Microsoft Learn alerts.
- Export from the slash menu with `/export-pdf`, `/export-html`, and `/export-word`.

### Changed
- Start each VS Code window with the configured callout service. Choosing a service in a callout's **…** menu sets it for subsequent insertions across that window.
- Choose PDF, HTML, or DOCX from a single toolbar export menu. Word exports preserve editable equations and more of the document's formatting.

## [2.4.3] - 2026-11-18

### Added
- Export an editable Word document (`.docx`) from the toolbar's **…** menu.

### Fixed
- Keep the selected size of reference-style images when exporting to PDF, including when reopening the preview immediately after a resize.
- Restore keyboard caret navigation to the first line of a callout.

## [2.4.2] - 2026-11-18

### Fixed
- Preserve image sizes set in the editor when exporting to PDF or standalone HTML.

## [2.4.1] - 2026-11-18

### Fixed
- On macOS, make Control+K delete from the caret to the end of the current line on the first line of a new document, in paragraphs, and in table cells. Preserve following lines and retain code block indentation and blank lines.
- Preserve line breaks when restoring deleted text with Control+Y. Keep Control+K in search and code language fields, and during IME composition, from deleting editor text.

## [2.4.0] - 2026-11-18

### Added
- Export a standalone HTML file from the toolbar's **…** menu. The file embeds images, styles, syntax highlighting, math rendering, and Mermaid rendering for offline viewing.
- Use **Preview** on an HTML code block to view its HTML and CSS in a sandbox.

### Fixed
- Preserve the corresponding caret position and selection when switching between ManulDown and the Markdown source with the editor-title buttons or toggle shortcut. Reveal the restored caret and synchronize pending edits before opening the source editor.
- Improve caret placement when clicking callout headers or navigating around callouts, and support deleting empty callouts with Undo/Redo.

## [2.3.0] - 2026-11-17

### Changed
- Disallow nested callouts and limit quotations to two levels during editing, insertion, and paste. Preserve deeper content in existing documents as read-only Markdown source without recursively rendering it.
- Show the shared ManulDown startup spinner while preparing PDF previews, centered on first load and compact during regeneration. Keep loading feedback visible in narrow panels and stop it on completion or errors.
- Match PDF footer page numbers to the document font and increase their size from 9px to 11px.
- Center the PDF manual-break removal action using the shared preview button design. Hide insertion lines at existing page starts and track the current page at the viewport's top edge, including when several pages fit on screen.
- Keep PDF preview labels, tooltips, and notices in English regardless of VS Code's language. Share the actual toolbar/footer/zoom styles with Mermaid, including the compact percentage display and neutral action buttons.
- Use shared editor and Mermaid control styles in PDF previews. Keep document actions in a compact toolbar and page navigation/zoom in the footer, with contextual page break tools and a Done action. Support direct page entry and Mermaid-style zoom shortcuts.

### Added
- Navigate PDF previews with a left thumbnail sidebar, current-page highlighting, keyboard controls, and a show/hide toggle. Render nearby thumbnails after the first main page and bound the bitmap cache for long documents.
- Export PDF from the toolbar's **…** menu: preview pages, adjust page breaks and paper layout, and save the PDF shown in the preview. Adjustments stay separate from Markdown and its editing history. Local VS Code Desktop workspaces require Chrome or Edge; configure a custom executable with `manulDown.pdf.browserPath`.
- Edit page breaks directly on PDF pages using thin horizontal lines that highlight on hover or focus, with separate Remove controls in page gaps. Keep guides visible while updating, confirm changes with a quick Undo action, and clear manual breaks together. Preserve the viewed content while repaginating, support Undo/Redo, and restore document-specific breaks across restarts and source edits without changing Markdown.
- Insert live table-of-contents blocks with `/toc`. They update with heading changes, persist across saves, and can be selected and deleted as one object with Undo/Redo support. Navigate read-only items with arrows or Tab and press Enter to jump to a heading.

### Fixed
- Retry temporarily rejected editor updates without interrupting editing, recognize snapshots already applied during saving, and keep failed edits visible without repeated error notifications. Preserve concurrent external changes and stop retrying after the editor closes.
- Preserve literal task markers, blocked link destinations, empty links, remote-image alt text, and link-title backslashes when loading and editing Markdown. Keep escaped dollars and angle brackets literal, and retain existing punctuation and Windows-path spelling when it remains valid after an edit.
- Load PDF parser and renderer workers as complete Blob bundles in VS Code Webviews, avoiding failed worker imports and slow main-thread fallbacks. Prioritize the first visible PDF page and preserve display completion across resizing during initial loading.
- Keep inline-code arrow navigation on every character after pasting into the middle of code, including text and emoji split across DOM nodes.
- Preserve inline-code formatting when copying or cutting a single line, including selections inside the code and text around it.
- Keep cursor entry into a table of contents stable from wrapped text, formatted text, and blank lines.
- Open pasted images by double-clicking when Markdown filenames contain Japanese, spaces, or other URL-encoded characters.

### Security
- Restrict imported images to supported formats and validate their file headers before saving. Reject fabricated image MIME types that would otherwise create script or HTML files.
- Bound callout and quotation parsing before recursion so deeply nested Markdown cannot monopolize the extension host.

## [2.2.7] - 2026-11-15

### Changed
- Always follow the active VSCode color theme, including high contrast themes, instead of offering separate editor theme modes.

### Added
- Move used images from `images/<document name>/` with Markdown files moved or renamed through VSCode in trusted workspaces, updating relative paths and keeping image operations in the same Undo/Redo step. Shared images are copied, existing files are preserved with numbered names, and unused images stay in place. Disable with `manulDown.images.moveWithDocument`.
- Defer to VSCode's built-in link updater and notify when `markdown.updateLinksOnFileMove.enabled` is `always` or `prompt`; image moves run with the default `never` setting.

### Fixed
- Remove empty source image folders after moving Markdown images, including an empty `images/` parent, in the same Undo/Redo step; preserve remaining files and the original Markdown directory.
- Keep the caret at the deletion point when removing a selection that includes a list and adjacent paragraphs.
- Finish pending caret placement before Undo/Redo so delayed deletion callbacks cannot select removed content.

## [2.2.6] - 2026-11-14

### Changed
- Keep Preview switches in muted colors while retaining the filled on state and outlined off state.

## [2.2.4] - 2026-11-11

### Added
- Mermaid diagrams have a Code/Preview switch and copy, download, and expand icons. Download offers PNG or SVG. The expanded preview supports wheel zoom, drag and keyboard panning, fit-to-view, and actual-size controls.
- Copy selected content as Markdown from the editor's right-click menu or with `Cmd+Shift+C` on macOS / `Ctrl+Shift+C` on Windows/Linux while the editor body has focus.
- Keyboard navigation for footnote references and list numbers: focus a number with arrows or Tab and press Enter to jump between the body and its note.
- Delete a footnote and all its references with Backspace (or macOS Ctrl+H) on its focused list number, with Undo/Redo support.
- Open ManulDown settings from the toolbar's **…** menu or the `/settings` slash command.
- Math: write TeX as `$…$` and `$$…$$`, rendered with KaTeX. Type `$tex$` or `$$` + Enter, use `/math` or `/inline-math`, or the Math and Math Block toolbar items. Inline formulas are edited in a popover with a live result and TeX errors; math blocks are edited like code blocks with a TeX/Preview toggle, and ```` ```math ```` fences render the same way. KaTeX loads only for documents with a formula.
- Unified inline link popover from the toolbar, `/link`, `Cmd+K`, or `Ctrl+K`.
- Host-validated HTTP, HTTPS, email URL, and absolute or explicit relative workspace-path input in the same field.
- Inline workspace file suggestions while typing in the URL/path field, with keyboard navigation and relative-path completion.
- Turn an absolute in-workspace file path pasted over selected text into a relative link.

### Changed
- Bundle the extension and its dependencies instead of shipping `node_modules`, which shrinks the package.
- Load Prism as one script, and load Mermaid only when a document has a Mermaid code block.

### Fixed
- Preserve all cells when converting merged or uneven external tables, and keep newer edits queued behind delayed save/close requests.
- Treat pasted-image file creation as part of the original Undo/Redo step, including responses that arrive after Undo or another edit.
- Invalidate pending Mermaid renders when returning to a cached diagram, and decode percent-encoded binary image URLs as bytes.
- Keep temporary table-boundary input lines out of saved Markdown and Undo history until edited.
- Preserve authored spaces after images while keeping image caret anchors empty so navigation does not add phantom lines.
- Navigate complete Unicode characters and keep quoted text, formulas and intentional blank lines reachable.
- Retain the desired code column across short lines, navigate whitespace-only code lines, and keep vertical positions outside emoji sequences.
- Finish deferred caret placement before a new pointer action and prevent duplicate macOS Ctrl navigation across formulas.
- Save images embedded in pasted rich text or Markdown as image files with relative paths, avoiding long Base64 strings in Markdown while preserving image order and labels.
- Preserve external clipboard images and rich lists, recover native PNGs for local image references, and handle HTML-only or empty clipboard contents without deleting the selection.
- Keep meaningful Unicode characters, fenced-code boundaries and quoted multiline spreadsheet cells intact when pasting.
- Save empty and headerless external tables without conversion failures or read-only reloads, and encode whitespace in pasted link destinations.
- Keep Markdown editable after pasting Word text with numbered lines inside a paragraph, including after reopening the file.
- Resolve `~/` file links against the local home directory before checking workspace access, so blocked home paths show the appropriate explanation.
- Disable Open for blocked or unavailable file links and show the reason, including the user setting that permits local file links outside the workspace.
- Clicking above a code block at the start of a document opens a temporary input line, including for Mermaid previews.
- Clicking below a Mermaid preview opens a temporary input line, including when its language label is selected; untouched lines are not saved.
- Keep code-block language labels in the same font, size, and line height after language changes, and remove stale Prism language classes when switching to plaintext or Mermaid.
- Keep footnote cursor navigation to one step when VS Code and the Webview both receive a macOS Ctrl shortcut, and avoid scrolling numbers that are already visible.
- Move from a footnote text end to the next note number without looping through its delete control; keep the caret stable at the final note end.
- Disable toolbar editing commands while a footnote number is focused, including overflow menu items, and restore their availability when returning to editable text.
- Keep the selected link text intact when editor DOM normalization runs while a pasted path is being validated.
- Preserve unchanged Markdown blocks and inline syntax when another part of a document is edited, including underscore spelling, footnote definition order, and boundary blank lines.
- Keep literal punctuation and backslashes literal, escape image labels and titles correctly, and retain original zero-width characters in text and code.
- Preserve lazy blockquote continuations, loose and empty nested list structure, raw-source whitespace, math expressions, alert markers, table alignment, and code-fence info strings.

### Security
- Validate canonical local image paths before transferring bounded image data; restrict Webview resource roots to extension assets so workspace symlinks cannot bypass image checks.
- Keep workspace discovery inside the extension host with bounded file scans.
- Resolve inline file suggestions through short-lived host-held candidate IDs and revalidate the target before insertion.
- Serialize link resolution and stop remote path validation between component reads after cancellation.
- Reject dangerous URL schemes, credentials, control characters, and deceptive bidirectional text during link insertion.
- Preserve normal plain-text paste behavior when a pasted path is invalid, missing, remote, symbolic, or outside the workspace.
- Canonically validate local link and image targets to block workspace escapes through symbolic links.
- Revalidate links before opening, reject encoded custom schemes, and ignore requests from inactive editor panels.
- Reject symbolic links in each visible path component when validating remote workspace targets.
- Refuse remote images in the Webview CSP unless `manulDown.security.allowRemoteImages` is enabled, closing several paths that loaded blocked images anyway. Changing the setting applies to editors opened afterwards.
- Make the `manulDown.security.*` settings configurable only in user settings, so a workspace's `.vscode/settings.json` cannot enable them.
- Ignore non-boolean setting values and escape the settings embedded in the Webview page.

## [0.1.0] - 2026-02-11

### Added
- Initial Marketplace release of ManulDown.
- WYSIWYG custom editor for Markdown files (`*.md`).
- Core formatting support (headings, bold, italic, strikethrough, lists, code blocks).
- Table editing commands and keyboard shortcuts.
- Slash commands for table, quote, code block, and checklist insertion.
- Table of contents, find support, and two-way Markdown synchronization.
