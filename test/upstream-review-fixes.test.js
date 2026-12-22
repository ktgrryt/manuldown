const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Module = require('node:module');
const domino = require('@mixmark-io/domino');

const originalLoad = Module._load;

function createVscodeStub(workspaceRoot = '/workspace') {
    const uriFromFile = (fsPath) => {
        const posixPath = fsPath.replace(/\\/g, '/');
        const fullPath = posixPath.startsWith('/') ? posixPath : `/${posixPath}`;
        const make = (parts) => {
            const p = parts.path ?? fullPath;
            const query = parts.query ?? '';
            const fragment = parts.fragment ?? '';
            const scheme = parts.scheme ?? 'file';
            const authority = parts.authority ?? '';
            return {
                scheme,
                authority,
                path: p,
                fsPath: p,
                query,
                fragment,
                with(change) {
                    return make({
                        scheme: change.scheme ?? scheme,
                        authority: change.authority ?? authority,
                        path: change.path ?? p,
                        query: change.query ?? query,
                        fragment: change.fragment ?? fragment,
                    });
                },
                toString() {
                    const q = query ? `?${query}` : '';
                    const f = fragment ? `#${encodeURIComponent(fragment)}` : '';
                    return `${scheme}://${authority}${encodeURI(p)}${q}${f}`;
                },
            };
        };
        return make({});
    };

    const joinPath = (base, ...segments) => {
        const joined = path.posix.join(base.path, ...segments);
        return base.with({ path: joined });
    };

    const workspaceFolderUri = uriFromFile(workspaceRoot);
    return {
        Uri: {
            file: uriFromFile,
            parse(raw) {
                if (raw.startsWith('file://')) {
                    const parsed = new URL(raw);
                    return uriFromFile(decodeURIComponent(parsed.pathname)).with({
                        authority: parsed.hostname || '',
                        fragment: parsed.hash ? decodeURIComponent(parsed.hash.slice(1)) : '',
                    });
                }
                const parsed = new URL(raw);
                return {
                    scheme: parsed.protocol.replace(/:$/, ''),
                    authority: parsed.hostname || '',
                    path: parsed.pathname,
                    fsPath: parsed.pathname,
                    query: parsed.search ? parsed.search.slice(1) : '',
                    fragment: parsed.hash ? decodeURIComponent(parsed.hash.slice(1)) : '',
                    with() { return this; },
                    toString() { return raw; },
                };
            },
            joinPath,
        },
        FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
        workspace: {
            isTrusted: true,
            workspaceFolders: [{ uri: workspaceFolderUri, name: 'ws', index: 0 }],
            getWorkspaceFolder(uri) {
                if (uri.path === workspaceFolderUri.path || uri.path.startsWith(workspaceFolderUri.path + '/')) {
                    return { uri: workspaceFolderUri, name: 'ws', index: 0 };
                }
                return undefined;
            },
            getConfiguration() {
                return { get: (_k, d) => d, inspect: () => undefined };
            },
            fs: {
                async stat(uri) {
                    const st = await fs.lstat(uri.fsPath);
                    let type = st.isDirectory() ? 2 : 1;
                    if (st.isSymbolicLink()) type |= 64;
                    return { type, size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs };
                },
            },
        },
        window: {
            showErrorMessage() {},
            showWarningMessage() {},
            showInformationMessage() {},
        },
    };
}

function loadWithVscode(modulePath, vscodeStub) {
    const resolved = require.resolve(modulePath);
    delete require.cache[resolved];
    Module._load = function (request, parent, isMain) {
        if (request === 'vscode') return vscodeStub;
        return originalLoad.call(this, request, parent, isMain);
    };
    try {
        return require(resolved);
    } finally {
        Module._load = originalLoad;
    }
}

test('MarkdownToc and ExportDocument handle reserved-prefix headings without hanging', async () => {
    const { renderMarkdownTocs, emptyMarkdownTocHtml } = require('../out/editor/MarkdownToc');
    const { prepareExportDocument } = require('../out/export/ExportDocument');

    const rendered = renderMarkdownTocs(
        `${emptyMarkdownTocHtml()}<h1>Editor</h1><h2>Editor</h2><h2>Link</h2><h2>Link</h2><h2>TOC</h2>`
    );
    const tocWin = domino.createWindow(`<main>${rendered}</main>`);
    const tocLinks = Array.from(tocWin.document.querySelectorAll('[data-mdw-toc="true"] a'), a => a.getAttribute('href'));
    assert.equal(tocLinks.length, 5);
    assert.equal(new Set(tocLinks).size, 5);
    assert.ok(tocLinks.every(href => href.startsWith('#heading-')));

    const win = domino.createWindow(
        '<main><h1>Editor</h1><h2>Editor</h2><h2>Link</h2><h2>Link</h2><h1>pdf-content</h1></main>'
    );
    const root = win.document.querySelector('main');
    await prepareExportDocument(root, async () => null);
    const ids = Array.from(root.querySelectorAll('h1, h2'), el => el.id);
    assert.equal(new Set(ids).size, 5);
    assert.equal(ids[4], 'pdf-content-1');
});

test('markdownImagePaths handles consecutive footnotes, untrimmed labels, and inline code brackets', () => {
    const { collectMarkdownImagePaths } = require('../out/utils/markdownImagePaths');
    const md = [
        '![alt `]` text](./img-code.png)',
        '',
        '![pic][ spaced ]',
        '',
        '[ spaced ]: ./img-spaced.png',
        '[^1]: First note ![f1](./f1.png)',
        '[^2]: Second note ![f2](./f2.png)',
    ].join('\n');
    const paths = collectMarkdownImagePaths(md).map(ref => ref.path);
    assert.ok(paths.includes('./img-code.png'));
    assert.ok(paths.includes('./img-spaced.png'));
    assert.ok(paths.includes('./f1.png'));
    assert.ok(paths.includes('./f2.png'));
});

test('MarkdownImageService getImageMimeTypeFromPath preserves # and ? for local file paths', () => {
    const vscodeStub = createVscodeStub();
    const { MarkdownImageService } = loadWithVscode('../out/editor/MarkdownImageService', vscodeStub);
    const service = Object.create(MarkdownImageService.prototype);

    assert.equal(service.getImageMimeTypeFromPath('/tmp/C#logo.jpg', true), 'image/jpeg');
    assert.equal(service.getImageMimeTypeFromPath('/tmp/what?.webp', true), 'image/webp');
    assert.equal(service.getImageMimeTypeFromPath('https://example.com/photo.jpg?size=large#top', false), 'image/jpeg');
});

test('Callouts ignores ::: inside HTML comments without letting standalone tags swallow closers', () => {
    const { parseCallout } = require('../out/editor/Callouts');
    const md = [
        ':::note info',
        'Before comment',
        '<!-- ::: -->',
        'After comment',
        ':::',
    ].join('\n');
    const callout = parseCallout(md);
    assert.ok(callout);
    assert.ok(callout.body.includes('After comment'));

    const withTag = [
        ':::note',
        '`code`',
        '<img src=x onerror=y>',
        ':::',
    ].join('\n');
    const tagCallout = parseCallout(withTag);
    assert.ok(tagCallout);
    assert.ok(tagCallout.body.includes('<img src=x onerror=y>'));
});

test('Footnotes strips CRLF carriage returns cleanly', () => {
    const { parseFootnoteDefinition } = require('../out/editor/Footnotes');
    const parsed = parseFootnoteDefinition('[^1]: Note text\r\n    second line\r\n');
    assert.ok(parsed);
    assert.equal(parsed.label, '1');
    assert.ok(!parsed.content.includes('\r'));
});

test('Markdown roundtrip preserves nested emphasis, badge reference links, and blanklines near images', () => {
    const vscodeStub = createVscodeStub();
    const { MarkdownDocument } = loadWithVscode('../out/editor/MarkdownDocument', vscodeStub);
    const { MarkdownHtmlConverter } = loadWithVscode('../out/editor/MarkdownHtmlConverter', vscodeStub);

    const makeDoc = (text) => ({
        uri: vscodeStub.Uri.file('/workspace/test.md'),
        getText: () => text,
        eol: 1,
    });

    const converter = new MarkdownHtmlConverter();

    // 1. Nested emphasis roundtrip: **_a_ b _c_**
    const emphMd = '**_a_ b _c_**';
    const emphDoc = makeDoc(emphMd);
    const emphHtml = new MarkdownDocument(emphDoc).toHtml();
    const emphOut = converter.htmlToMarkdown(emphHtml, emphDoc);
    assert.equal(emphOut.trim(), '**_a_ b _c_**');

    // 2. Reference link wrapping an image [![badge](a.png)][ref]
    const badgeMd = '[![badge](./a.png)][ref]\n\n[ref]: https://example.com';
    const badgeDoc = makeDoc(badgeMd);
    const badgeHtml = new MarkdownDocument(badgeDoc).toHtml();
    assert.ok(badgeHtml.includes('data-mdw-reference-label="ref"'));

    // 3. Blankline paragraph after image is not merged into a hard break
    const imgHtml = '<p><img src="./a.png" data-md-path="./a.png" alt="a"></p><p data-mdw-blankline="true"><br></p><p>Next</p>';
    const imgOut = converter.htmlToMarkdown(imgHtml, makeDoc('![a](./a.png)\n\nNext'));
    assert.ok(imgOut.includes('\n\nNext'));
});

test('LinkResolver rejects %FF%5C, allows literal %, strips ?query, and avoids double-encoding fragments', async (t) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mdw-link-resolver-'));
    t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
    const docFile = path.join(tmpDir, 'index.md');
    const pctFile = path.join(tmpDir, '100%_done.md');
    const targetFile = path.join(tmpDir, 'guide.md');
    await fs.writeFile(docFile, '# Index\n');
    await fs.writeFile(pctFile, '# Percent\n');
    await fs.writeFile(targetFile, '# Guide\n');

    const vscodeStub = createVscodeStub(tmpDir);
    const { resolveLinkOpenTarget } = loadWithVscode('../out/editor/LinkResolver', vscodeStub);
    const document = { uri: vscodeStub.Uri.file(docFile) };
    const deps = {
        vscodeApi: vscodeStub,
        getBooleanSetting: () => false,
        resolveImageSourceUri: (src, doc) => vscodeStub.Uri.joinPath(
            doc.uri.with({ path: path.posix.dirname(doc.uri.path) }),
            src
        ),
    };

    // Malformed percent encoding followed by encoded backslash must fail closed
    const bad = await resolveLinkOpenTarget('./foo%FF%5Cbar.md', document, deps);
    assert.equal(bad.uri, null);

    // Literal '%' in filename succeeds
    const pct = await resolveLinkOpenTarget('./100%_done.md', document, deps);
    assert.ok(pct.uri, 'literal % filename should resolve');
    assert.equal(pct.uri.fsPath, pctFile);

    // Query string stripped and non-ASCII fragment decoded once (no %25 double encoding)
    const queried = await resolveLinkOpenTarget('./guide.md?tab=1#%E6%A6%82%E8%A6%81', document, deps);
    assert.ok(queried.uri, 'query + non-ASCII fragment should resolve');
    assert.equal(queried.uri.fsPath, targetFile);
    assert.equal(queried.uri.fragment, '概要');
    assert.ok(!queried.uri.toString().includes('%25E6'));
});

test('parseTranscriptRecord preserves POSIX filenames containing colons while rejecting URI schemes', () => {
    const { parseTranscriptRecord } = require('../out/transcription/Sessions');
    const makeRecord = (docField) => [
        '---',
        'manuldown-transcript: 1',
        'id: "11111111-1111-4111-8111-111111111111"',
        `document: ${JSON.stringify(docField)}`,
        'created: "2026-01-01T00:00:00.000Z"',
        'source: "mic"',
        'model: "base"',
        'elapsedMs: 1000',
        '---',
        '',
        '[0:00] Mic: hello',
    ].join('\n');

    const colonFile = parseTranscriptRecord(makeRecord('q1:review.md'), '/tmp/t.md', {
        documentUriForRelative: rel => `file:///workspace/${rel}`,
    });
    assert.equal(colonFile.documentPath, 'q1:review.md');
    assert.equal(colonFile.document, 'file:///workspace/q1:review.md');

    for (const bad of ['javascript:alert(1)', 'command:foo', 'https://evil.example/a.md', 'untitled:Untitled-1']) {
        const parsed = parseTranscriptRecord(makeRecord(bad), '/tmp/t.md', {
            documentUriForRelative: rel => `file:///workspace/${rel}`,
        });
        assert.equal(parsed.document, '', bad);
        assert.equal(parsed.documentPath, undefined, bad);
    }
});

test('Recording.resume rolls back phase if capture open throws synchronously', () => {
    const { Recording } = require('../out/transcription/Recording');
    const session = {
        id: '11111111-1111-4111-8111-111111111111',
        document: 'file:///workspace/a.md',
        created: Date.now(),
        source: 'mic',
        model: 'base',
        elapsedMs: 0,
        completed: false,
        entries: [],
    };
    let changes = 0;
    const rec = new Recording(
        session,
        { decode: async () => '', dispose() {} },
        () => { throw new Error('spawn failed'); },
        async () => {},
        () => { changes++; }
    );
    rec.phase = 'paused';
    assert.throws(() => rec.resume(), /spawn failed/);
    assert.equal(rec.phase, 'paused');
    assert.ok(changes >= 2);
});

test('PdfHtmlBuilder recognizes short table delimiter lines for row sub-blocks', async () => {
    const vscodeStub = createVscodeStub();
    const { buildPdfContent } = loadWithVscode('../out/export/PdfHtmlBuilder', vscodeStub);
    const md = '| A | B |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n';
    const result = await buildPdfContent(md, vscodeStub.Uri.file('/workspace/doc.md'), async () => null);
    const rowBlocks = result.blocks.filter(b => b.kind === 'tr');
    assert.equal(rowBlocks.length, 1);
    assert.equal(rowBlocks[0].label, '3 4');
});

test('TableManager stops _getClosestBlock at TD/TH, returns right/bottom bounds, and inserts row above header', async () => {
    const { TableManager } = await import('../media/modules/TableManager.js');
    const win = domino.createWindow(
        '<div id="editor"><table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody><tr><td>D1</td><td>D2</td></tr></tbody></table></div>'
    );
    const prev = { window: global.window, document: global.document, Node: global.Node };
    Object.assign(global, { window: win, document: win.document, Node: win.Node });
    try {
        const editor = win.document.getElementById('editor');
        const table = editor.querySelector('table');
        const td = editor.querySelector('td');
        const manager = Object.create(TableManager.prototype);
        manager.editor = editor;
        manager.domUtils = { isBlockElement: el => el.tagName === 'TABLE' || el.tagName === 'P' };
        manager.getTableHeaderConfig = () => ({ headerRow: true, headerCol: false });
        manager._ensureCellNotEmpty = () => {};
        manager._ensureStructureHandles = () => {};
        manager._syncStructureSelectionUI = () => {};
        manager._setCursorToCellStart = () => {};

        assert.equal(manager._getClosestBlock(td.firstChild), td);

        const bounds = manager._getStructureBounds([
            { getBoundingClientRect: () => ({ left: 10, top: 20, right: 60, bottom: 40 }) },
            { getBoundingClientRect: () => ({ left: 60, top: 20, right: 120, bottom: 50 }) },
        ]);
        assert.deepEqual(bounds, { left: 10, top: 20, right: 120, bottom: 50, width: 110, height: 30 });

        manager._insertRow(table, 0, 0);
        assert.equal(table.rows.length, 3);
        const thead = table.querySelector('thead');
        const tbody = table.querySelector('tbody');
        assert.equal(thead.querySelectorAll('tr').length, 1);
        assert.equal(tbody.querySelectorAll('tr').length, 2);
        assert.equal(tbody.querySelectorAll('tr')[0].cells[0].textContent, 'H1');
    } finally {
        Object.assign(global, prev);
    }
});

test('MarkdownClipboard preserves <ol start="0"> numbering', async () => {
    const { createMarkdownClipboardHtml } = await import('../media/modules/MarkdownClipboard.js');
    const win = domino.createWindow('<div id="editor"><ol start="0"><li>zero</li><li>one</li></ol></div>');
    const prev = { window: global.window, document: global.document, Node: global.Node };
    Object.assign(global, { window: win, document: win.document, Node: win.Node });
    try {
        const editor = win.document.getElementById('editor');
        const nodeListProto = Object.getPrototypeOf(win.document.querySelectorAll('li'));
        if (!nodeListProto.forEach) nodeListProto.forEach = Array.prototype.forEach;
        const firstLi = editor.querySelector('li');
        win.document.createRange = () => {
            let startNode = null;
            let startOff = 0;
            let endOff = 0;
            return {
                setStart(n, o) { startNode = n; startOff = o; },
                setEnd(_n, o) { endOff = o; },
                cloneContents() {
                    const frag = win.document.createDocumentFragment();
                    frag.appendChild(win.document.createTextNode((startNode.nodeValue || '').slice(startOff, endOff)));
                    return frag;
                },
            };
        };
        const range = {
            collapsed: false,
            commonAncestorContainer: firstLi.firstChild,
            startContainer: firstLi.firstChild,
            startOffset: 0,
            endContainer: firstLi.firstChild,
            endOffset: 4,
        };
        const html = createMarkdownClipboardHtml(editor, range, { appendClipboardDefinitions() {} });
        assert.ok(html.includes('start="0"'), `expected start="0" in ${html}`);
    } finally {
        Object.assign(global, prev);
    }
});

test('MermaidSanitizer blocks CSS quote-escape breakout and sibling combinators', async () => {
    const { sanitizeMermaidCssText } = await import('../media/modules/MermaidSanitizer.js');
    assert.equal(
        sanitizeMermaidCssText('#mdw-d { content: "\\22"; } body { display: none; }', { scopeSelector: '#mdw-d' }),
        ''
    );
    assert.equal(
        sanitizeMermaidCssText('#mdw-d { content: "\\"}body{display:none;/*"; }', { scopeSelector: '#mdw-d' }),
        ''
    );
    assert.equal(
        sanitizeMermaidCssText('#mdw-d ~ body { display: none; }', { scopeSelector: '#mdw-d' }),
        ''
    );
    assert.equal(
        sanitizeMermaidCssText('#mdw-d + .sibling { display: none; }', { scopeSelector: '#mdw-d' }),
        ''
    );
    assert.ok(
        sanitizeMermaidCssText('#mdw-d > .node { fill: #fff; }', { scopeSelector: '#mdw-d' }).includes('fill: #fff')
    );
});

test('workspaceLinks and assetDirectory block NTFS ADS colons and Windows NT device targets', async () => {
    const { isUnsafeFileUri, isNativePathSymlinkToNetworkShare } = require('../out/utils/workspaceLinks');
    const { parseDirectoryTemplate } = require('../out/utils/assetDirectory');

    assert.equal(isUnsafeFileUri({ scheme: 'file', authority: '', path: '/C:/ws/secret.txt:fake.png', fsPath: 'C:\\ws\\secret.txt:fake.png' }), true);
    assert.equal(isUnsafeFileUri({ scheme: 'file', authority: '', path: '/ws/secret.txt:fake.png', fsPath: '/ws/secret.txt:fake.png' }), true);
    assert.equal(isUnsafeFileUri({ scheme: 'file', authority: '', path: '/C:/ws/ok.png', fsPath: 'C:\\ws\\ok.png' }), false);

    assert.throws(() => parseDirectoryTemplate('images:stream', 'images/${documentName}', 'doc'));
    assert.throws(() => parseDirectoryTemplate('sub/dir:ads', 'images/${documentName}', 'doc'));

    assert.equal(await isNativePathSymlinkToNetworkShare('\\??\\GLOBALROOT\\Device\\Mup\\evil\\share\\a.md'), true);
    assert.equal(await isNativePathSymlinkToNetworkShare('\\DosDevices\\UNC\\evil\\share\\a.md'), true);
});

test('FootnoteManager, CalloutManager, and MathManager ignore clipboard elements inside dropped tags', async () => {
    const { FootnoteManager } = await import('../media/modules/FootnoteManager.js');
    const { CalloutManager } = await import('../media/vendor/callout-manager.bundle.js');
    const { MathManager } = await import('../media/modules/MathManager.js');

    const win = domino.createWindow('<div id="editor"></div>');
    const editor = win.document.getElementById('editor');
    const fm = new FootnoteManager(editor, { saveState() {}, commitStateAfterChange() {} });
    const preparedFn = fm.prepareClipboardImport(
        '<svg><div data-mdw-footnote-definition="1"><div class="mdw-footnote-content">secret</div></div></svg>' +
        '<noscript><sup data-mdw-footnote-ref="1">1</sup></noscript>'
    );
    assert.equal(preparedFn.definitions.length, 0);
    assert.equal(preparedFn.references.length, 0);

    const cm = new CalloutManager(editor, { cursorManager: {} });
    const preparedCo = cm.prepareClipboardImport(
        '<svg><div data-mdw-callout="true"><div class="mdw-callout-title">Note</div><div class="mdw-callout-content">hidden</div></div></svg>',
        false
    );
    assert.equal(preparedCo.blocks.length, 0);

    const mm = new MathManager(editor, {});
    const preparedMath = mm.prepareClipboardImport('<template><span data-mdw-math="inline">x+1</span></template>');
    assert.equal(preparedMath.formulas.length, 0);
});

test('Sessions.discardWorkspaceTranscript refuses hard links and parseTranscriptRecord strips query/hash', async (t) => {
    const { discardWorkspaceTranscript, formatTranscriptRecord, parseTranscriptRecord } = require('../out/transcription/Sessions');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-tx-r2-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));

    const session = {
        id: '11111111-1111-4111-8111-111111111111',
        document: `file://${dir}/doc.md?foo=1#bar`,
        created: Date.now(),
        source: 'mic',
        model: 'base',
        elapsedMs: 1000,
        completed: true,
        entries: [{ sessionId: '11111111-1111-4111-8111-111111111111', startMs: 0, endMs: 1000, final: true, text: 'hello' }],
    };
    const content = formatTranscriptRecord(session);
    const parsed = parseTranscriptRecord(content, path.join(dir, 't.md'), { boundaryDir: dir });
    assert.ok(parsed);
    assert.equal(parsed.document, `file://${dir}/doc.md`);

    const sub = path.join(dir, 'transcripts');
    await fs.mkdir(sub);
    const fileA = path.join(sub, 'a.md');
    const fileB = path.join(sub, 'b.md');
    await fs.writeFile(fileA, content, 'utf8');
    await fs.link(fileA, fileB);
    const discarded = await discardWorkspaceTranscript(fileA, dir);
    assert.equal(discarded, false, 'hard-linked transcript must not be unlinked');
});

test('EmphasisBoundarySerializer and MarkdownDocument round-trip nested bold/italic and fenced HTML tags', () => {
    const vscodeStub = createVscodeStub();
    const { MarkdownDocument } = loadWithVscode('../out/editor/MarkdownDocument', vscodeStub);
    const { MarkdownHtmlConverter } = loadWithVscode('../out/editor/MarkdownHtmlConverter', vscodeStub);
    const converter = new MarkdownHtmlConverter();

    const emptyDoc = { uri: vscodeStub.Uri.file('/ws/doc.md'), eol: 1, getText: () => '' };
    for (const html of [
        '<p><strong><em>a</em>b<em>c</em></strong></p>',
        '<p>x<strong><em>a</em> b <em>c</em></strong></p>',
    ]) {
        const md = converter.htmlToMarkdown(html, emptyDoc);
        const doc = new MarkdownDocument({ uri: vscodeStub.Uri.file('/ws/doc.md'), eol: 1, getText: () => md });
        const roundtripped = doc.toHtml().replace(/\s+/g, ' ').trim();
        assert.equal(roundtripped, html, `expected roundtrip for ${html} via "${md}"`);
    }

    // Opening <div> inside a standalone fenced code block must not steal a later </div>.
    const fencedHtmlMd = '```html\n<div>\n```\n\nParagraph\n\n</div>\n';
    const doc = new MarkdownDocument({ uri: vscodeStub.Uri.file('/ws/doc.md'), eol: 1, getText: () => fencedHtmlMd });
    const rendered = doc.toHtml();
    assert.ok(rendered.includes('<p>Paragraph</p>'), `expected Paragraph outside raw HTML block: ${rendered}`);
});

test('MarkdownToc emits canonical Markdown heading slugs while protecting reserved DOM IDs', () => {
    const { protectMarkdownTocs, renderMarkdownTocs, emptyMarkdownTocHtml } = require('../out/editor/MarkdownToc');
    const html = `${emptyMarkdownTocHtml()}<h1>Editor</h1><h2>Link</h2>`;
    const rendered = renderMarkdownTocs(html);
    const win = domino.createWindow(`<main>${rendered}</main>`);
    assert.ok(win.document.querySelector('h1').id.startsWith('heading-'));

    const protectedRes = protectMarkdownTocs(html, 'NS');
    const restored = protectedRes.restore(protectedRes.markers[0]);
    assert.ok(restored.includes('- [Editor](#editor)'), `expected #editor in saved Markdown TOC: ${restored}`);
    assert.ok(restored.includes('  - [Link](#link)'), `expected #link in saved Markdown TOC: ${restored}`);
});

test('MarkdownSelectionMap handles mid-document footnote definitions without shifting later blocks', () => {
    const vscodeStub = createVscodeStub();
    const { MarkdownDocument } = loadWithVscode('../out/editor/MarkdownDocument', vscodeStub);
    const { MarkdownSelectionMap } = loadWithVscode('../out/editor/MarkdownSelection', vscodeStub);

    const md = 'Intro[^1]\n\n[^1]: Note body\n\nFollowing paragraph\n';
    const doc = new MarkdownDocument({ uri: vscodeStub.Uri.file('/ws/doc.md'), eol: 1, getText: () => md });
    const map = new MarkdownSelectionMap(doc, md);

    const targetStart = md.indexOf('Following');
    const renderedSel = map.toRendered({ anchor: targetStart, active: targetStart + 9 });
    const roundtripped = map.toSource(renderedSel);
    assert.equal(md.slice(roundtripped.anchor, roundtripped.active), 'Following');
});

test('DOMUtils.normalizeTableCellForMarkdown converts literal newlines in text nodes to <br>', async () => {
    const { DOMUtils } = await import('../media/modules/DOMUtils.js');
    const win = domino.createWindow('<table><tr><td>first\nsecond</td></tr></table>');
    const cell = win.document.querySelector('td');
    const utils = new DOMUtils(win.document.body);
    utils.normalizeTableCellForMarkdown(cell);
    assert.equal(cell.innerHTML, 'first<br>second');
});

test('FootnoteManager cascades removal of nested orphaned footnote definitions', async () => {
    const { FootnoteManager } = await import('../media/modules/FootnoteManager.js');
    const win = domino.createWindow(
        '<div id="editor">' +
        '<p>Body</p>' +
        '<div data-mdw-footnote-definition="1"><div class="mdw-footnote-content">Parent<sup data-mdw-footnote-ref="2"><a>2</a></sup></div></div>' +
        '<div data-mdw-footnote-definition="2"><div class="mdw-footnote-content">Nested</div></div>' +
        '</div>'
    );
    const editor = win.document.getElementById('editor');
    const fm = new FootnoteManager(editor, { saveState() {}, commitStateAfterChange() {} });
    fm.removeUnusedDefinitions(new Set(['1']));
    assert.equal(editor.querySelectorAll('[data-mdw-footnote-definition]').length, 0);
});

test('WebviewMessageRouter posts imageInsertFailed when inactive panel requests image save', async () => {
    const vscodeStub = createVscodeStub();
    const { routeWebviewMessage } = loadWithVscode('../out/editor/WebviewMessageRouter', vscodeStub);
    const posted = [];
    const ctx = {
        vscodeApi: vscodeStub,
        document: { uri: vscodeStub.Uri.file('/ws/doc.md') },
        documentKey: 'file:///ws/doc.md',
        webviewPanel: { webview: { postMessage: (msg) => { posted.push(msg); return Promise.resolve(true); } } },
        isEditorDisposed: () => false,
        isCurrentPanel: () => true,
        isActiveCurrentEditor: () => false,
        saveImageFromDataUrl: async () => { throw new Error('should not be called'); },
        pickImageForInsertion: async () => { throw new Error('should not be called'); },
        saveImageFromUri: async () => { throw new Error('should not be called'); },
    };
    await routeWebviewMessage({ type: 'saveImage', requestId: 'img-1', dataUrl: '', mimeType: 'image/png' }, ctx);
    await routeWebviewMessage({ type: 'requestImageFile', requestId: 'img-2' }, ctx);
    await routeWebviewMessage({ type: 'saveImageFromUri', requestId: 'img-3', uri: 'file:///a.png' }, ctx);
    assert.deepEqual(posted, [
        { type: 'imageInsertFailed', requestId: 'img-1' },
        { type: 'imageInsertFailed', requestId: 'img-2' },
        { type: 'imageInsertFailed', requestId: 'img-3' },
    ]);
});
