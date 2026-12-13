const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fileURLToPath, pathToFileURL } = require('node:url');
const domino = require('@mixmark-io/domino');

const { sanitizeNotificationText } = require('../out/utils/notificationText');
const { collectMarkdownImagePaths, collectMarkdownLinkPaths } = require('../out/utils/markdownImagePaths');
const { prepareExportDocument } = require('../out/export/ExportDocument');

const VSCODE_LINK_PATTERN = /\[([^\]]+)\]\(((?:https?:\/\/|command:|file:)[^)\s]+)/i;
const VALID_PNG = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
);

function makeUri(uriPath, scheme = 'file', authority = '') {
    const value = `${scheme}://${authority}${uriPath.split('/').map(encodeURIComponent).join('/')}`;
    let fsPath = '';
    if (scheme === 'file') {
        try {
            fsPath = authority ? `\\\\${authority}${uriPath.replace(/\//g, '\\')}` : fileURLToPath(value);
        } catch {
            fsPath = uriPath;
        }
    }
    return {
        scheme,
        authority,
        path: uriPath,
        fsPath,
        toString: () => value,
        with: changes => makeUri(changes.path ?? uriPath, changes.scheme ?? scheme, changes.authority ?? authority),
    };
}

function makeFileUri(nativePath) {
    const url = pathToFileURL(nativePath);
    return makeUri(decodeURIComponent(url.pathname), 'file', url.host);
}

function loadWithVscodeMock(modulePaths, vscodeMock) {
    const originalLoad = Module._load;
    const resolvedPaths = modulePaths.map(p => require.resolve(p));
    for (const resolved of resolvedPaths) {
        delete require.cache[resolved];
    }
    Module._load = (name, ...args) => (name === 'vscode' ? vscodeMock : originalLoad.call(Module, name, ...args));
    try {
        return resolvedPaths.map(resolved => require(resolved));
    } finally {
        Module._load = originalLoad;
    }
}

function createVscodeMock(workspaceRoot, overrides = {}) {
    const notifications = [];
    const vscodeMock = {
        FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
        ViewColumn: { Active: -1 },
        Uri: {
            file: nativePath => makeFileUri(nativePath),
            parse: raw => {
                if (/^[a-z][a-z0-9+.-]*:\/\/\/\//i.test(raw)) {
                    throw new Error('If a URI does not contain an authority component, then the path cannot begin with two slash characters');
                }
                const parsed = new URL(raw);
                return makeUri(decodeURIComponent(parsed.pathname), parsed.protocol.replace(/:$/, ''), parsed.host);
            },
            joinPath: (base, ...parts) => {
                const joined = path.posix.join(base.path, ...parts.map(p => p.replace(/\\/g, '/')));
                return base.with({ path: joined });
            },
        },
        workspace: {
            isTrusted: true,
            workspaceFolders: workspaceRoot ? [{ uri: makeFileUri(workspaceRoot), name: path.basename(workspaceRoot) }] : [],
            getWorkspaceFolder: uri => {
                if (!workspaceRoot || uri.scheme !== 'file') {
                    return undefined;
                }
                const rootPath = makeFileUri(workspaceRoot).path;
                return uri.path === rootPath || uri.path.startsWith(`${rootPath}/`)
                    ? { uri: makeFileUri(workspaceRoot), name: path.basename(workspaceRoot) }
                    : undefined;
            },
            getConfiguration: () => ({ get: (_key, fallback) => fallback }),
            fs: {
                stat: async uri => {
                    const stats = await fs.lstat(uri.fsPath);
                    let type = stats.isDirectory() ? 2 : 1;
                    if (stats.isSymbolicLink()) {
                        type |= 64;
                    }
                    return { type, size: stats.size, mtime: stats.mtimeMs, ctime: stats.ctimeMs };
                },
                readFile: async uri => new Uint8Array(await fs.readFile(uri.fsPath)),
                writeFile: async (uri, bytes) => fs.writeFile(uri.fsPath, bytes),
                rename: async (src, dst) => fs.rename(src.fsPath, dst.fsPath),
                delete: async uri => fs.rm(uri.fsPath, { force: true }),
            },
        },
        window: {
            showErrorMessage: message => { notifications.push({ level: 'error', message }); return Promise.resolve(undefined); },
            showWarningMessage: message => { notifications.push({ level: 'warning', message }); return Promise.resolve(undefined); },
            showInformationMessage: message => { notifications.push({ level: 'info', message }); return Promise.resolve(undefined); },
            showSaveDialog: async () => undefined,
        },
        commands: {
            executeCommand: async () => undefined,
        },
        ...overrides,
    };
    return { vscodeMock, notifications };
}

test('Issue 1: sanitizeNotificationText neutralizes VS Code command/URL links, codicons, and control chars', () => {
    const payloads = [
        '[Download the missing diagram](command:workbench.action.terminal.new)',
        '[Open](https://evil.example/phish)',
        '[Leak](file:///etc/passwd)',
        '$(terminal) Click [here](command:runCommands?%5B%5D)\n\u202eHidden',
    ];
    for (const payload of payloads) {
        const sanitized = sanitizeNotificationText(payload);
        assert.doesNotMatch(sanitized, VSCODE_LINK_PATTERN, payload);
        assert.doesNotMatch(sanitized, /[\[\]]/, payload);
        assert.doesNotMatch(sanitized, /\$\(/, payload);
        assert.doesNotMatch(sanitized, /[\r\n\u202e]/, payload);
    }
});

test('Issue 1: openImageFile never exposes clickable command links from crafted image paths', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-sec-notif-'));
    const origError = console.error;
    console.error = () => {};
    try {
        const { vscodeMock, notifications } = createVscodeMock(tempDir);
        const [{ MarkdownEditorProvider }] = loadWithVscodeMock(
            ['../out/editor/MarkdownEditorProvider'],
            vscodeMock
        );
        const provider = new MarkdownEditorProvider({});
        const document = {
            uri: makeFileUri(path.join(tempDir, 'doc.md')),
            getText: () => '',
        };

        // Crafted zz://// URI throws in Uri.parse; notification must not echo document text or links.
        await provider.openImageFile(
            'zz:////[Download the missing diagram](command:workbench.action.terminal.new)',
            document
        );
        // Nonexistent local file whose path contains a command link must also be neutralized.
        await provider.openImageFile(
            './[Click](command:workbench.action.terminal.new).png',
            document
        );

        assert.equal(notifications.length, 2);
        assert.equal(notifications[0].message, 'Failed to open image file.');
        for (const notice of notifications) {
            assert.doesNotMatch(notice.message, VSCODE_LINK_PATTERN, notice.message);
            assert.doesNotMatch(notice.message, /[\[\]]/, notice.message);
        }
    } finally {
        console.error = origError;
        await fs.rm(tempDir, { recursive: true, force: true });
    }
});

test('Issue 1: export warnings and exportDocumentFile neutralize command links in alt text and image paths', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-sec-export-'));
    try {
        const altLink = '[Open the fixed version](command:workbench.action.terminal.new)';
        const doc = domino.createWindow(`<main><img src="./missing.png" alt="${altLink}"></main>`).document.querySelector('main');
        const htmlWarnings = await prepareExportDocument(doc, async () => null);
        assert.equal(htmlWarnings.length, 1);
        assert.doesNotMatch(htmlWarnings[0], VSCODE_LINK_PATTERN);

        const outUri = makeFileUri(path.join(tempDir, 'out.html'));
        const { vscodeMock, notifications } = createVscodeMock(tempDir);
        vscodeMock.window.showSaveDialog = async () => outUri;
        const [{ buildMarkdownZip }, { exportDocumentFile }] = loadWithVscodeMock(
            ['../out/export/MarkdownZipExport', '../out/export/ExportFile'],
            vscodeMock
        );
        const zipResult = await buildMarkdownZip(
            `![alt](<./${altLink}.png>)\n`,
            makeFileUri(path.join(tempDir, 'doc.md')),
            async () => null
        );
        assert.equal(zipResult.warnings.length, 1);
        assert.doesNotMatch(zipResult.warnings[0], VSCODE_LINK_PATTERN);

        await exportDocumentFile(
            makeFileUri(path.join(tempDir, 'doc.md')),
            'HTML',
            ['html'],
            async () => ({
                bytes: Buffer.from('<html/>'),
                warnings: [`Raw warning ${altLink}`],
            })
        );
        assert.equal(notifications.length, 1);
        assert.equal(notifications[0].level, 'warning');
        assert.doesNotMatch(notifications[0].message, VSCODE_LINK_PATTERN);
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
    }
});

test('Issue 2a: quoted single-quote attribute text inside title cannot forge opaque HTML on save', () => {
    const { vscodeMock } = createVscodeMock(null);
    const [{ MarkdownDocument }, { MarkdownEditorProvider }] = loadWithVscodeMock(
        ['../out/editor/MarkdownDocument', '../out/editor/MarkdownEditorProvider'],
        vscodeMock
    );
    const payload = '<img src=x onerror=alert(1)>';
    const encoded = Buffer.from(payload, 'utf8').toString('base64');
    const source = [
        'Bad example:',
        '',
        '```html',
        payload,
        '```',
        '',
        'See',
        '',
        `![d](pic.png "x data-mdw-opaque-kind='raw-html-inline' data-mdw-opaque-source='${encoded}'")`,
        '',
        'here',
        '',
    ].join('\n');
    const document = { uri: makeFileUri('/workspace/doc.md'), getText: () => source };
    const webview = {};
    const html = new MarkdownDocument(document, webview).toHtml();
    const provider = new MarkdownEditorProvider({});
    provider.rememberTrustedSourcesFromHtml(document.uri.toString(), html, source);

    // Simulate editing the paragraph containing the image so it re-serializes from DOM.
    const dom = domino.createWindow(`<div id="root">${html}</div>`).document.getElementById('root');
    const img = dom.querySelector('img');
    assert.ok(img);
    img.setAttribute('alt', 'd edited');
    const saved = provider.htmlToMarkdown(dom.innerHTML, document);

    assert.match(saved, /!\[d edited\]\(pic\.png/);
    assert.doesNotMatch(saved, /\nSee\n\n<img src=x onerror=alert\(1\)>/);
    // The payload must only appear inside the fenced code block.
    assert.equal(saved.split(payload).length - 1, 1);
});

test('Issue 2b: convertImagePaths removes data-md-path via DOM without breaking quoting or injecting attributes', () => {
    const { vscodeMock } = createVscodeMock(null);
    const [{ MarkdownDocument }, { MarkdownEditorProvider }] = loadWithVscodeMock(
        ['../out/editor/MarkdownDocument', '../out/editor/MarkdownEditorProvider'],
        vscodeMock
    );
    const payload = '<img src=x onerror=alert(1)>';
    const encoded = Buffer.from(payload, 'utf8').toString('base64');
    const source = `![a data-md-path=x](pic.png "y class=md-image-cleanup-overlay data-mdw-opaque-kind=raw-html-inline data-mdw-opaque-source=${encoded} z")\n`;
    const document = { uri: makeFileUri('/workspace/doc.md'), getText: () => source };
    const html = new MarkdownDocument(document, {}).toHtml();

    const dom = domino.createWindow(`<div id="root">${html}</div>`).document.getElementById('root');
    const img = dom.querySelector('img');
    assert.ok(img);
    assert.equal(img.getAttribute('class'), null);
    assert.equal(img.getAttribute('data-mdw-opaque-kind'), null);
    assert.equal(img.getAttribute('data-mdw-opaque-source'), null);
    assert.equal(img.getAttribute('data-md-path'), 'pic.png');
    assert.equal(img.getAttribute('alt'), 'a data-md-path=x');
    assert.match(img.getAttribute('title') || '', /class=md-image-cleanup-overlay/);

    const provider = new MarkdownEditorProvider({});
    provider.rememberTrustedSourcesFromHtml(document.uri.toString(), html, source);
    const saved = provider.htmlToMarkdown(dom.innerHTML, document);
    assert.doesNotMatch(saved, /<img src=x onerror=alert\(1\)>/);

    // Even if non-converter HTML carries opaque attributes on <img>, rememberTrustedSourcesFromHtml ignores it.
    provider.rememberTrustedSourcesFromHtml(
        'file:///workspace/forged.md',
        `<img src="pic.png" data-mdw-opaque-kind="raw-html-inline" data-mdw-opaque-source="${encoded}">`,
        ''
    );
    const entry = provider.sessionTrustedSources.get('file:///workspace/forged.md');
    assert.equal(entry ? entry.opaque.size : 0, 0);
});

test('Issue 3: link and image collection stays linear on large tables with escaped pipes', () => {
    const rows = Array.from(
        { length: 2000 },
        (_, i) => `| x\\|y [l](doc-${i}.md) | z\\|w ![img](img-${i}.png) |`
    );
    const markdown = ['| a | b |', '|---|---|', ...rows, ''].join('\n');

    const start = process.hrtime.bigint();
    const links = collectMarkdownLinkPaths(markdown);
    const images = collectMarkdownImagePaths(markdown);
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;

    assert.equal(links.length, 2000);
    assert.equal(images.length, 2000);
    assert.equal(links[0].path, 'doc-0.md');
    assert.equal(links[1999].path, 'doc-1999.md');
    assert.equal(images[0].path, 'img-0.png');
    assert.equal(images[1999].path, 'img-1999.png');
    assert.ok(elapsedMs < 1500, `Expected linear-time link/image collection (<1500ms), took ${elapsedMs.toFixed(1)}ms`);
});

test('Issue 4: resolveImageSrcForWebview deduplicates concurrent reads and bounds read concurrency', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-sec-img-'));
    try {
        const samePath = path.join(tempDir, 'same.png');
        await fs.writeFile(samePath, VALID_PNG);
        for (let i = 0; i < 8; i++) {
            await fs.writeFile(path.join(tempDir, `pic-${i}.png`), VALID_PNG);
        }

        let readCount = 0;
        let activeReads = 0;
        let maxConcurrentReads = 0;
        const { vscodeMock } = createVscodeMock(tempDir);
        const origReadFile = vscodeMock.workspace.fs.readFile;
        vscodeMock.workspace.fs.readFile = async uri => {
            readCount++;
            activeReads++;
            maxConcurrentReads = Math.max(maxConcurrentReads, activeReads);
            try {
                await new Promise(resolve => setTimeout(resolve, 25));
                return await origReadFile(uri);
            } finally {
                activeReads--;
            }
        };

        const [{ MarkdownEditorProvider }] = loadWithVscodeMock(
            ['../out/editor/MarkdownEditorProvider'],
            vscodeMock
        );
        const provider = new MarkdownEditorProvider({});
        const document = { uri: makeFileUri(path.join(tempDir, 'doc.md')), getText: () => '' };

        // 1. 20 concurrent requests for the same image trigger only 1 underlying file read.
        const sameResults = await Promise.all(
            Array.from({ length: 20 }, () => provider.resolveImageSrcForWebview('./same.png', document, {}))
        );
        assert.equal(readCount, 1);
        for (const result of sameResults) {
            assert.match(result || '', /^data:image\/png;base64,/);
        }

        // 2. 8 concurrent requests for distinct images stay within the concurrency limit (4).
        readCount = 0;
        activeReads = 0;
        maxConcurrentReads = 0;
        const distinctResults = await Promise.all(
            Array.from({ length: 8 }, (_, i) => provider.resolveImageSrcForWebview(`./pic-${i}.png`, document, {}))
        );
        assert.equal(readCount, 8);
        assert.ok(maxConcurrentReads <= 4, `Expected <= 4 concurrent reads, saw ${maxConcurrentReads}`);
        for (const result of distinctResults) {
            assert.match(result || '', /^data:image\/png;base64,/);
        }
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
    }
});

test('Lower-priority: Mermaid CSS strips positioning/stacking escapes and preview container paints locally', async () => {
    const { sanitizeMermaidCssText } = await import(
        pathToFileURL(path.join(__dirname, '..', 'media/modules/MermaidSanitizer.js')).href
    );
    const cleaned = sanitizeMermaidCssText(
        '.node { position: fixed; z-index: 99999; inset: 0; fill: #123456; background-position: center; }'
    );
    assert.doesNotMatch(cleaned, /(?:^|[;{\s])(?:position|z-index|inset)\s*:/i);
    assert.match(cleaned, /fill:\s*#123456/i);
    assert.match(cleaned, /background-position:\s*center/i);

    const escaped = sanitizeMermaidCssText('.node { \\70osition: fixed; \\7a-index: 999; fill: red; }');
    assert.doesNotMatch(escaped, /position|z-index/i);

    const css = syncFs.readFileSync(path.join(__dirname, '..', 'media/editor.css'), 'utf8');
    const previewRule = css.match(/#editor pre \.mermaid-preview\s*\{[^}]*\}/);
    assert.ok(previewRule, 'Expected #editor pre .mermaid-preview rule in media/editor.css');
    assert.match(previewRule[0], /contain\s*:\s*paint/);
});

test('Lower-priority: headings matching library globals keep data-mdw-heading-id without clobbering window properties', async () => {
    const { assignStableHeadingIds } = await import(
        pathToFileURL(path.join(__dirname, '..', 'media/modules/MarkdownHeadingSlug.js')).href
    );
    const doc = domino.createWindow(
        '<div id="editor"><h1>Mermaid</h1><h1>KaTeX</h1><h1>Prism</h1><h1>pdfjsLib</h1><h1>Normal</h1></div>'
    ).document;
    const headings = Array.from(doc.querySelectorAll('#editor h1'));
    assignStableHeadingIds(headings);

    for (const [index, expectedSlug] of [[0, 'mermaid'], [1, 'katex'], [2, 'prism'], [3, 'pdfjslib']]) {
        assert.equal(headings[index].getAttribute('data-mdw-heading-id'), expectedSlug);
        assert.equal(headings[index].getAttribute('id'), null);
    }
    assert.equal(headings[4].getAttribute('data-mdw-heading-id'), 'normal');
    assert.equal(headings[4].getAttribute('id'), 'normal');
});
