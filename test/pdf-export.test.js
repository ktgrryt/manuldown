const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createWindow } = require('@mixmark-io/domino');
const { loadPdfModules, uri } = require('./helpers/pdf-modules');
const {
    PdfExportSession,
    buildPdfContent,
    normalizePdfLayout,
    buildPdfPage,
    createBreakAnchors,
    restoreBreakAnchors,
    PDF_BREAK_STORE_KEY,
    MAX_PDF_BREAK_DOCUMENTS,
    pdfBreakDocumentId,
    pdfBreakStorageKey,
    hasLegacyBreakKeys,
    readStoredBreakAnchors,
    saveStoredBreakAnchors,
    migrateLegacyBreakStorage,
} = loadPdfModules();

const sourceUri = uri('/workspace/notes.md');
const prepare = source => buildPdfContent(source, sourceUri, async () => null);

test('PDF adjustments reject unknown and first-block breaks and keep an independent history', () => {
    const content = { html: '<h1>Title</h1><p>Body</p>', blocks: [
        { id: 'block-0', label: 'Title', kind: 'h1', heading: true },
        { id: 'block-1', label: 'Body', kind: 'p', heading: false },
    ], warnings: [] };
    const session = new PdfExportSession(content);
    assert.equal(session.setBreak('block-0', true), false);
    assert.equal(session.setBreak('arbitrary-selector', true), false);
    assert.equal(session.setBreak('block-1', true), true);
    assert.equal(session.setBreak('block-1', true), false);
    session.setLayout({ paper: 'Letter', landscape: true });
    assert.equal(session.history('undo'), true);
    assert.equal(session.layout.paper, 'A4');
    assert.deepEqual([...session.breaks], ['block-1']);
    session.history('undo');
    assert.equal(session.breaks.size, 0);
    session.history('redo');
    assert.deepEqual([...session.breaks], ['block-1']);
    session.resetBreaks();
    assert.equal(session.canRedo, false);
    assert.equal(content.html, '<h1>Title</h1><p>Body</p>');
    assert.equal(session.hasAdjustments, false);
    assert.equal(session.resetAll(), false);

    session.setLayout({ paper: 'Letter', landscape: true, margin: 'wide', fontSize: 'large', pageNumbers: false, headingBreaks: 'h2' });
    session.setBreak('block-1', true);
    assert.equal(session.hasCustomLayout, true);
    assert.equal(session.hasAdjustments, true);
    assert.equal(session.resetAll(), true);
    assert.deepEqual(session.layout, {
        paper: 'A4', landscape: false, margin: 'standard', fontSize: 'standard', pageNumbers: true, headingBreaks: 'none',
    });
    assert.equal(session.breaks.size, 0);
    assert.equal(session.hasAdjustments, false);
    assert.equal(session.history('undo'), true);
    assert.equal(session.layout.paper, 'Letter');
    assert.equal(session.layout.landscape, true);
    assert.equal(session.layout.headingBreaks, 'h2');
    assert.deepEqual([...session.breaks], ['block-1']);
});

test('PDF sessions discard stale rendering and invalidate export on edits or adjustments', () => {
    const session = new PdfExportSession({ html: '', blocks: [], warnings: [] });
    assert.equal(session.acceptPdf(0, Buffer.from('first'), []), true);
    assert.equal(session.canExport, true);
    session.setLayout({ landscape: true });
    assert.equal(session.canExport, false);
    assert.equal(session.acceptPdf(0, Buffer.from('late'), []), false);
    assert.equal(session.acceptPdf(1, Buffer.from('latest'), []), true);
    session.markStale();
    assert.equal(session.canExport, false);
    assert.equal(session.acceptPdf(session.revision, Buffer.from('old source'), []), false);
});

test('PDF layout accepts only supported values', () => {
    assert.deepEqual(normalizePdfLayout({ paper: '</style>', landscape: 'yes', margin: -100, fontSize: 300, headingBreaks: 'h4' }), {
        paper: 'A4', landscape: false, margin: 'standard', fontSize: 'standard', pageNumbers: true, headingBreaks: 'none',
    });
    assert.equal(normalizePdfLayout({ headingBreaks: 'h1' }).headingBreaks, 'h1');
    assert.equal(normalizePdfLayout({ headingBreaks: 'h2' }).headingBreaks, 'h2');
    assert.equal(normalizePdfLayout({ headingBreaks: 'h3' }).headingBreaks, 'h3');
});

test('PDF content preserves source semantics and exposes only output-local block IDs', async () => {
    const source = '# 日本語\n\nText $E=mc^2$.\n\n# 日本語\n\n```mermaid\nflowchart LR\nA --> B\n```\n\n$$x^2$$\n';
    const content = await prepare(source);
    const root = createWindow(content.html).document;
    assert.deepEqual(Array.from(root.querySelectorAll('h1'), node => node.id), ['日本語', '日本語-1']);
    assert.equal(root.querySelector('[data-mdw-math]').textContent, 'E=mc^2');
    assert.equal(root.querySelector('code.language-mermaid').textContent, 'flowchart LR\nA --> B\n');
    assert.ok(root.querySelector('code.language-math'));
    assert.ok(!root.querySelector('[contenteditable]'));
    assert.equal(content.blocks[0].heading, true);
    assert.equal(content.blocks[1].label, 'Text E=mc^2.');
    assert.equal(source.includes('data-export'), false);
});

test('PDF content keeps raw HTML inert and removes executable or local link targets', async () => {
    const content = await prepare('<script>alert(1)</script>\n\n[bad](javascript:alert%281%29) [local](../private.txt) [good](https://example.com)\n');
    const root = createWindow(content.html).document;
    assert.ok(!root.querySelector('script'));
    assert.ok(!root.querySelector('a[href^="javascript:"]'));
    assert.ok(!root.querySelector('a[href^="../"]'));
    assert.equal(root.querySelector('a[href^="https:"]').textContent, 'good');
    assert.ok(root.body.textContent.includes('<script>'));
});

test('PDF content resolves repeated images once and makes missing images visible', async () => {
    const calls = [];
    const data = 'data:image/png;base64,aGVsbG8=';
    const content = await buildPdfContent('![図](./図.png)\n\n![again](./図.png)\n\n![missing](./missing.png)\n', sourceUri, async source => {
        calls.push(source);
        return source.includes('missing') ? null : data;
    });
    const root = createWindow(content.html).document;
    assert.equal(calls.length, 2);
    assert.equal(root.querySelectorAll('img').length, 2);
    assert.equal(root.querySelector('img').getAttribute('src'), data);
    assert.match(root.querySelector('.export-missing-image').textContent, /missing/);
    assert.equal(content.warnings.length, 1);
});

test('exported images use the editor size suffix and keep only the description in alt text', async () => {
    const source = [
        '![a|b|160x90](image.png)', '![width|120](image.png)', '![width|80x](image.png)',
        '![height|x60][picture]', '![oversized|1200](image.png)', '![plain](image.png)',
        '![literal|12px](image.png)', '![zero|0x0](image.png)', '![missing|40x20](missing.png)',
        '[picture]: image.png',
    ].join('\n\n');
    const content = await buildPdfContent(source, sourceUri,
        async source => source === 'image.png' ? 'data:image/png;base64,aGVsbG8=' : null);
    const root = createWindow(content.html).document;
    assert.deepEqual(Array.from(root.querySelectorAll('img'), image =>
        ['alt', 'width', 'height'].map(name => image.getAttribute(name))), [
        ['a|b', '160', null], ['width', '120', null], ['width', '80', null],
        ['height', null, '60'], ['oversized', '820', null], ['plain', null, null],
        ['literal|12px', null, null], ['zero|0x0', null, null],
    ]);
    assert.equal(root.querySelector('.export-missing-image').textContent, '[Image unavailable: missing]');
});

test('PDF footnotes become endnotes with matching internal links and no injected heading', async () => {
    const content = await prepare('Body[^note].\n\n[^note]: A footnote with **formatting**.\n\n## Later\n\nText.\n');
    const root = createWindow(content.html).document;
    const section = root.querySelector('.export-footnotes');
    assert.ok(section);
    assert.equal(section.getAttribute('aria-label'), 'Footnotes');
    assert.ok(!section.querySelector('h2'));
    const note = root.querySelector('.export-footnotes [data-mdw-footnote-definition]');
    assert.equal(note.id, 'mdw-fn-note');
    assert.equal(root.querySelector('[data-mdw-footnote-ref] a').getAttribute('href'), '#mdw-fn-note');
    assert.ok(note.querySelector('strong'));
    assert.ok(!root.querySelector('main'));
    assert.ok(root.body.lastElementChild.querySelector('.export-footnotes'));
    assert.equal(content.blocks.at(-1).label, 'Footnotes');
});

test('PDF page is self-contained and applies paper settings only to output', async () => {
    const content = await prepare('# Title\n\n$$x$$\n');
    const html = await buildPdfPage(path.join(__dirname, '..', 'media'), content.html, '</title><script>bad()</script>',
        normalizePdfLayout({ landscape: true }), ['block-1']);
    assert.match(html, /size: A4 landscape/);
    assert.match(html, /data:font\/woff2;base64,/);
    assert.doesNotMatch(html, /url\(fonts\//);
    assert.doesNotMatch(html, /<title><\/title><script>/);
    assert.match(html, /connect-src 'none'/);
    assert.match(html, /"breaks":\["block-1"\]/);
});

test('every exported block maps to a parser source range, including math, tables, lists, TOC and endnotes', async () => {
    const source = '[TOC]\n\n# Title\n\nParagraph[^n] with $x$.\n\n![image](image.png)  \nAfter the image.\n\n' +
        '| A | B |\n|---|---|\n| 1 | 2 |\n\n- one\n- two\n\n```js\nconst x = 1;\n```\n\n' +
        '$$\nx^2\n$$\n\n> [!NOTE]\n> Note text.\n\n[^n]: Footnote text.\n';
    const content = await prepare(source);
    const root = createWindow(`<main>${content.html}</main>`).document.querySelector('main');
    assert.ok(content.blocks.length >= 10);
    assert.equal(content.blocks.filter(block => !block.nested).length,
        Array.from(root.children).filter(node => node.textContent.trim() || node.querySelector('img')).length);
    assert.equal(content.blocks.length, root.querySelectorAll('[data-export-block]').length);
    assert.ok(content.blocks.some(block => block.nested && block.kind === 'li' && block.label === 'two'));
    for (const block of content.blocks) {
        assert.ok(block.source, block.label);
        const raw = source.slice(block.source.start, block.source.end).trim();
        assert.equal(block.source.excerpt, raw);
        assert.ok(root.querySelector(`[data-export-block="${block.id}"]`), block.label);
    }
});

test('nested list item and table row breaks map to exact source ranges and restore across edits', async () => {
    const source = [
        '# Guide',
        '',
        '1. First step',
        '   ```sh',
        '   2. not a list item inside code',
        '   ```',
        '2. Second step',
        '   - Nested detail',
        '3. Third step',
        '',
        '| Key | Value |',
        '| --- | --- |',
        '| Alpha | 1 |',
        '| Beta | 2 |',
        '| Gamma | 3 |',
    ].join('\n');
    const content = await prepare(source);
    const listSubBlocks = content.blocks.filter(block => block.nested && block.kind === 'li');
    const rowSubBlocks = content.blocks.filter(block => block.nested && block.kind === 'tr');
    assert.equal(listSubBlocks.length, 2);
    assert.equal(rowSubBlocks.length, 2);
    assert.equal(listSubBlocks[0].source.excerpt, '2. Second step\n   - Nested detail');
    assert.equal(listSubBlocks[1].source.excerpt, '3. Third step');
    assert.equal(rowSubBlocks[0].source.excerpt, '| Beta | 2 |');
    assert.equal(rowSubBlocks[1].source.excerpt, '| Gamma | 3 |');

    const stored = { version: 1, anchors: createBreakAnchors(content.blocks, new Set([listSubBlocks[0].id, rowSubBlocks[1].id])) };
    const inserted = await prepare('Intro.\n\n' + source.replace('| Alpha | 1 |', '| Zero | 0 |\n| Alpha | 1 |'));
    assert.deepEqual(restoreBreakAnchors(inserted.blocks, stored), { breaks: [listSubBlocks[0].id, rowSubBlocks[1].id], dropped: 0 });

    const deleted = await prepare(source.replace('| Gamma | 3 |\n', '').replace('| Gamma | 3 |', ''));
    assert.deepEqual(restoreBreakAnchors(deleted.blocks, stored), { breaks: [listSubBlocks[0].id], dropped: 1 });
});

test('saved PDF breaks follow unchanged, moved and edited source blocks without falling onto deleted blocks', async () => {
    const source = '# Title\n\nBefore the target.\n\nTarget paragraph with some content.\n\nAfter the target.\n\n## End\n';
    const content = await prepare(source);
    const target = content.blocks[2];
    const stored = { version: 1, anchors: createBreakAnchors(content.blocks, new Set([target.id])) };
    assert.deepEqual(restoreBreakAnchors((await prepare('Inserted.\n\n' + source)).blocks, stored), { breaks: [target.id], dropped: 0 });
    const moved = await prepare(source.replace('Target paragraph with some content.\n\n', '') + '\nTarget paragraph with some content.\n');
    assert.deepEqual(restoreBreakAnchors(moved.blocks, stored), { breaks: [target.id], dropped: 0 });
    const edited = await prepare(source.replace('Target paragraph with some content.', 'Completely rewritten target paragraph.'));
    assert.deepEqual(restoreBreakAnchors(edited.blocks, stored), { breaks: [edited.blocks[2].id], dropped: 0 });
    const deleted = await prepare(source.replace('Target paragraph with some content.\n\n', ''));
    assert.deepEqual(restoreBreakAnchors(deleted.blocks, stored), { breaks: [], dropped: 1 });
    const crlf = await prepare(source.replace(/\n/g, '\r\n'));
    assert.deepEqual(restoreBreakAnchors(crlf.blocks, stored), { breaks: [target.id], dropped: 0 });
});

test('duplicate block anchors use surrounding source rather than changing ordinal IDs', async () => {
    const content = await prepare('# A\n\nRepeated.\n\n# B\n\nRepeated.\n\nEnd.\n');
    const stored = { version: 1, anchors: createBreakAnchors(content.blocks, new Set([content.blocks[3].id])) };
    const changed = await prepare('Repeated.\n\n' + '# A\n\nRepeated.\n\n# B\n\nRepeated.\n\nEnd.\n');
    assert.deepEqual(restoreBreakAnchors(changed.blocks, stored), { breaks: [changed.blocks[4].id], dropped: 0 });
    assert.deepEqual(restoreBreakAnchors(changed.blocks, { version: 999, anchors: stored.anchors }), { breaks: [], dropped: 0 });
});

test('PDF break store evicts least recently used documents beyond the limit and deletes empty entries', async () => {
    const content = await prepare('# Title\n\nParagraph.\n\n## Section\n\nBody.\n');
    const anchors = createBreakAnchors(content.blocks, new Set([content.blocks[2].id]));
    const backing = new Map();
    const state = {
        keys: () => [...backing.keys()],
        get: key => backing.get(key),
        update: async (key, value) => {
            if (value === undefined) { backing.delete(key); }
            else { backing.set(key, value); }
        },
    };

    assert.equal(MAX_PDF_BREAK_DOCUMENTS, 100);
    await saveStoredBreakAnchors(state, 'file:///doc-1.md', anchors, { maxDocuments: 3, now: 1 });
    await saveStoredBreakAnchors(state, 'file:///doc-2.md', anchors, { maxDocuments: 3, now: 2 });
    await saveStoredBreakAnchors(state, 'file:///doc-3.md', anchors, { maxDocuments: 3, now: 3 });
    // Refresh doc-1 so doc-2 becomes the least recently used.
    await saveStoredBreakAnchors(state, 'file:///doc-1.md', anchors, { maxDocuments: 3, now: 4 });
    await saveStoredBreakAnchors(state, 'file:///doc-4.md', anchors, { maxDocuments: 3, now: 5 });

    const store = backing.get(PDF_BREAK_STORE_KEY);
    assert.equal(store.version, 2);
    assert.deepEqual(store.entries.map(item => item.id), [
        pdfBreakDocumentId('file:///doc-4.md'),
        pdfBreakDocumentId('file:///doc-1.md'),
        pdfBreakDocumentId('file:///doc-3.md'),
    ]);
    assert.equal(readStoredBreakAnchors(state, 'file:///doc-2.md'), undefined);
    assert.equal(readStoredBreakAnchors(state, 'file:///doc-1.md').anchors.length, 1);

    // Clearing breaks removes only that document, and clearing the last removes the store key.
    await saveStoredBreakAnchors(state, 'file:///doc-1.md', [], { maxDocuments: 3, now: 6 });
    assert.equal(readStoredBreakAnchors(state, 'file:///doc-1.md'), undefined);
    assert.equal(backing.get(PDF_BREAK_STORE_KEY).entries.length, 2);

    await saveStoredBreakAnchors(state, 'file:///doc-4.md', [], { maxDocuments: 3, now: 7 });
    await saveStoredBreakAnchors(state, 'file:///doc-3.md', [], { maxDocuments: 3, now: 8 });
    assert.equal(backing.has(PDF_BREAK_STORE_KEY), false);
});

test('legacy break storage migration enforces the cap, drops empty entries, and keeps legacy keys on write failure', async () => {
    const content = await prepare('# Title\n\nParagraph.\n\n## Section\n\nBody.\n');
    const anchors = createBreakAnchors(content.blocks, new Set([content.blocks[2].id]));
    const backing = new Map();
    let failWrites = false;
    const state = {
        keys: () => [...backing.keys()],
        get: key => backing.get(key),
        update: async (key, value) => {
            if (failWrites) { throw new Error('Disk full'); }
            if (value === undefined) { backing.delete(key); }
            else { backing.set(key, value); }
        },
    };

    const uris = ['file:///a.md', 'file:///b.md', 'file:///c.md', 'file:///d.md'];
    for (const target of uris) {
        backing.set(pdfBreakStorageKey(target), { version: 1, anchors });
    }
    backing.set(pdfBreakStorageKey('file:///empty.md'), { version: 1, anchors: [] });
    backing.set('manulDown.pdf.layout', { paper: 'A4' });

    assert.equal(hasLegacyBreakKeys(state), true);
    failWrites = true;
    await assert.rejects(migrateLegacyBreakStorage(state, 'file:///d.md', { maxDocuments: 2, now: 10 }), /Disk full/);
    // Legacy keys must remain intact if writing the new store fails.
    assert.equal(backing.has(pdfBreakStorageKey('file:///d.md')), true);
    assert.equal(backing.has(PDF_BREAK_STORE_KEY), false);

    failWrites = false;
    await migrateLegacyBreakStorage(state, 'file:///d.md', { maxDocuments: 2, now: 10 });
    assert.equal(hasLegacyBreakKeys(state), false);
    assert.deepEqual(backing.get('manulDown.pdf.layout'), { paper: 'A4' });
    const store = backing.get(PDF_BREAK_STORE_KEY);
    assert.equal(store.version, 2);
    assert.equal(store.entries.length, 2);
    assert.equal(store.entries[0].id, pdfBreakDocumentId('file:///d.md'));
    for (const target of [...uris, 'file:///empty.md']) {
        assert.equal(backing.has(pdfBreakStorageKey(target)), false);
    }
});

const preparationModule = import(`data:text/javascript;base64,${Buffer.from(fs.readFileSync(
    path.join(__dirname, '../media/modules/ExportPreparation.js'), 'utf8')).toString('base64')}`);

test('PDF capture waits for IME finalization and pending image imports', async () => {
    const { prepareExportSnapshot } = await preparationModule;
    let composing = true;
    let pendingImages = true;
    let snapshots = 0;
    const timer = setTimeout(() => { composing = false; }, 10);
    try {
        const snapshot = await prepareExportSnapshot({
            isComposing: () => composing, hasPendingImages: () => pendingImages,
            createSnapshot: () => { snapshots++; if (snapshots > 1) pendingImages = false; return { content: 'latest', revision: 9 }; },
        });
        assert.equal(snapshot.content, 'latest');
        assert.ok(snapshots >= 2);
    } finally { clearTimeout(timer); }
});

test('PDF capture fails instead of exporting an unfinished composition', async () => {
    const { prepareExportSnapshot } = await preparationModule;
    await assert.rejects(prepareExportSnapshot({
        isComposing: () => true, hasPendingImages: () => false,
        createSnapshot: () => assert.fail('Do not serialize composing text'), timeoutMs: 1,
    }), /Finish the current edit/);
});

test('PDF export preserves exact blank lines after callouts and TOC without extra blank-line margins', async () => {
    const twoBlankContent = await prepare('> [!NOTE]\n> Callout body.\n\n\nFollowing.\n');
    const twoBlankRoot = createWindow(`<main>${twoBlankContent.html}</main>`).document.querySelector('main');
    assert.equal(twoBlankRoot.querySelectorAll('p[data-mdw-blankline="true"]').length, 1);

    const spacedBlankContent = await prepare(
        ':::message\nCallout body.\n:::\n \nFollowing.\n\n<!-- manuldown:toc -->\n- [A](#a)\n<!-- /manuldown:toc -->\n \nAfter TOC.\n'
    );
    const spacedBlankRoot = createWindow(`<main>${spacedBlankContent.html}</main>`).document.querySelector('main');
    assert.equal(spacedBlankRoot.querySelectorAll('p[data-mdw-blankline="true"]').length, 0);

    const page = await buildPdfPage(path.join(__dirname, '..', 'media'), twoBlankContent.html, 'Callout spacing',
        normalizePdfLayout({}), []);
    assert.match(page, /p\[data-mdw-blankline\]\s*\{\s*margin:\s*0;\s*\}/);
    assert.match(page, /p,\s*li,\s*pre\s*\{\s*widows:\s*3;\s*orphans:\s*3;\s*\}/);
    assert.match(page, /\.export-keep-after\s*\{\s*break-after:\s*avoid-page;\s*\}/);
});

test('PDF export keeps the spacing of tasks separated by blank lines and draws a table that starts a list item', async () => {
    const render = async source => createWindow(`<main>${(await prepare(source)).html}</main>`).document;
    const loose = await render('- [ ] one\n\n- [x] two\n\n  more\n\n1. | a | b |\n   | --- | --- |\n   | c | d |\n');
    assert.deepEqual(Array.from(loose.querySelectorAll('ul > li'), item => item.hasAttribute('data-mdw-loose')), [true, true]);
    assert.equal(loose.querySelectorAll('ol > li table td').length, 2);
    const tight = await render('- [ ] one\n- [x] two\n');
    assert.equal(tight.querySelectorAll('li').length, 2);
    assert.equal(tight.querySelectorAll('[data-mdw-loose]').length, 0);

    const styles = fs.readFileSync(path.join(__dirname, '..', 'media', 'export.css'), 'utf8');
    assert.match(styles, /li\[data-mdw-loose\]\s*\{\s*margin-bottom:/);
});

test('PDF export embeds variant callout icons and strips editor-only callout title ARIA attributes', async () => {
    const source = [
        '> [!NOTE]',
        '> Note body.',
        '',
        '> [!TIP] Custom tip title',
        '> Tip body.',
        '',
        '> [!IMPORTANT]',
        '> Important body.',
        '',
        '> [!WARNING]',
        '> Warning body.',
        '',
        '> [!CAUTION]',
        '> Caution body.',
    ].join('\n');
    const content = await prepare(source);
    const page = await buildPdfPage(path.join(__dirname, '..', 'media'), content.html, 'Callouts',
        normalizePdfLayout({}), []);
    const document = createWindow(page).document;
    const callouts = Array.from(document.querySelectorAll('.mdw-callout'));
    assert.equal(callouts.length, 5);
    const viewBoxes = callouts.map(node => {
        const title = Array.from(node.children).find(child => child.classList?.contains('mdw-callout-title'));
        assert.ok(title);
        assert.equal(title.getAttribute('role'), null);
        assert.equal(title.getAttribute('aria-haspopup'), null);
        assert.equal(title.getAttribute('aria-expanded'), null);
        assert.equal(title.getAttribute('aria-label'), null);
        const svg = Array.from(title.children).find(child => child.classList?.contains('mdw-callout-icon'));
        assert.ok(svg, `Missing icon for ${node.getAttribute('data-mdw-callout-variant')}`);
        assert.equal(svg.getAttribute('aria-hidden'), 'true');
        assert.equal(svg.getAttribute('fill'), 'currentColor');
        assert.ok(svg.querySelectorAll('path').length >= 1);
        return [node.getAttribute('data-mdw-callout-variant'), svg.getAttribute('viewBox')];
    });
    assert.deepEqual(viewBoxes, [
        ['note', '0 0 16 16'],
        ['tip', '0 0 32 32'],
        ['important', '0 0 16 16'],
        ['warning', '0 0 16 16'],
        ['caution', '0 0 32 32'],
    ]);
    // Distinct SVG artwork per variant.
    const markups = new Set(callouts.map(node => node.querySelector('svg.mdw-callout-icon').innerHTML));
    assert.equal(markups.size, 5);
    assert.match(page, /\.mdw-callout-icon\s*\{/);

    // Literal code mentioning mdw-callout-title must not trigger icon injection.
    const plain = await prepare('```html\n<div class="mdw-callout-title">literal</div>\n```\n');
    const plainPage = await buildPdfPage(path.join(__dirname, '..', 'media'), plain.html, 'Plain',
        normalizePdfLayout({}), []);
    assert.doesNotMatch(plainPage, /\.mdw-callout-icon\s*\{/);
    assert.doesNotMatch(plainPage, /<svg[^>]*mdw-callout-icon/);
});

const thumbnailsModule = import(`data:text/javascript;base64,${Buffer.from(fs.readFileSync(
    path.join(__dirname, '../media/modules/PdfThumbnails.js'), 'utf8')).toString('base64')}`);

test('PDF thumbnails navigate pages with macOS Emacs Ctrl+N / Ctrl+P as well as arrows', async () => {
    const { PdfThumbnails } = await thumbnailsModule;
    const win = createWindow('<div id="thumbs"></div>');
    const container = win.document.getElementById('thumbs');
    const navigated = [];
    const focused = [];
    const thumbs = new PdfThumbnails(container, { navigate: page => navigated.push(page), pageCanvas: () => null });
    thumbs.buttons = [1, 2, 3].map(page => {
        const button = win.document.createElement('button');
        button.className = 'pdf-thumbnail';
        button.dataset = { page: String(page) };
        Object.defineProperty(button, 'focus', { value: () => focused.push(page) });
        container.appendChild(button);
        return button;
    });

    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform: 'MacIntel' } });
    try {
        const send = (button, props) => {
            const event = win.document.createEvent('Event');
            event.initEvent('keydown', true, true);
            Object.assign(event, props);
            button.dispatchEvent(event);
            return event;
        };
        const ctrlN = send(thumbs.buttons[0], { key: 'n', ctrlKey: true });
        assert.equal(ctrlN.defaultPrevented, true);
        assert.deepEqual(navigated, [2]);
        assert.deepEqual(focused, [2]);

        const ctrlP = send(thumbs.buttons[1], { key: 'p', ctrlKey: true });
        assert.equal(ctrlP.defaultPrevented, true);
        assert.deepEqual(navigated, [2, 1]);
        assert.deepEqual(focused, [2, 1]);
    } finally {
        if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
        else delete globalThis.navigator;
    }
});
