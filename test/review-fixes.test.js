const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { unzipSync } = require('fflate');
const domino = require('@mixmark-io/domino');

const { sanitizeSvgMarkup, sanitizeSvgBytes } = require('../out/utils/svgSanitizer');
const { parseDirectoryTemplate } = require('../out/utils/assetDirectory');
const { writeRuntimeManifest, verifyRuntimeManifest } = require('../out/transcription/Assets');
const { formatTranscriptRecord, scanWorkspaceTranscripts } = require('../out/transcription/Sessions');
const { findPdfBrowser } = require('../out/export/BrowserPdfRenderer');
const { embedWordFigures } = require('../out/export/WordFigures');
const { loadPdfModules } = require('./helpers/pdf-modules');
const { buildMarkdownZip, buildPdfContent } = loadPdfModules({});

function makeUri(uriPath, scheme = 'file', authority = '') {
    const value = `${scheme}://${authority}${uriPath.split('/').map(encodeURIComponent).join('/')}`;
    return {
        scheme,
        authority,
        path: uriPath,
        fsPath: scheme === 'file' && !authority ? fileURLToPath(value) : '',
        toString: () => value,
        with: changes => makeUri(changes.path ?? uriPath, changes.scheme ?? scheme, changes.authority ?? authority),
    };
}

function makeFileUri(nativePath) {
    const url = pathToFileURL(nativePath);
    return makeUri(decodeURIComponent(url.pathname), 'file', url.host);
}

function loadWithVscodeMock(modulePath, vscodeMock) {
    const originalLoad = Module._load;
    Module._load = (name, ...args) => (name === 'vscode' ? vscodeMock : originalLoad.call(Module, name, ...args));
    try {
        const resolved = require.resolve(modulePath);
        delete require.cache[resolved];
        return require(resolved);
    } finally {
        Module._load = originalLoad;
    }
}

test('svgSanitizer blocks style chunk-splitting, image-set(), and CSS-escaped presentation attributes', () => {
    const splitStyle = '<svg xmlns="http://www.w3.org/2000/svg">' +
        '<style>@im<!--x-->port url<!--y-->(https://evil.example/a.css); ' +
        'rect { fill: u<![CDATA[rl(https://evil.example/p.png)]]>; ' +
        'background-image: image-set("https://evil.example/s.png" 1x, url("https://evil.example/s2.png") 2x); ' +
        'mask: url(#safe-mask); }</style>' +
        '<rect fill="\\75rl(https://evil.example/attr.svg#g)" stroke="u\\72 l(https://evil.example/s.svg#g)" filter="url(#safe-filter)"/>' +
        '</svg>';
    const sanitized = sanitizeSvgMarkup(splitStyle);
    assert.ok(sanitized);
    assert.doesNotMatch(sanitized, /@import|evil\.example|image-set/i);
    assert.match(sanitized, /url\(#safe-mask\)/);
    assert.match(sanitized, /filter="url\(#safe-filter\)"/);
    assert.ok(sanitizeSvgBytes(Buffer.from(splitStyle, 'utf8')));
});

test('CodeBlockManager sanitizes Mermaid exports and blocks image-set() and escaped CSS attributes', async () => {
    const codeBlockSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/modules/CodeBlockManager.js'), 'utf8');
    const { CodeBlockManager } = await import(
        `data:text/javascript;base64,${Buffer.from(codeBlockSource).toString('base64')}`
    );
    const window = domino.createWindow('<div id="editor"><div class="mermaid-preview"></div></div>');
    const document = window.document;
    const preview = document.querySelector('.mermaid-preview');
    const manager = new CodeBlockManager(document.getElementById('editor'));
    const hostileSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">' +
        '<style>.node { background-image: -webkit-image-set("https://evil.example/x.png" 1x); }</style>' +
        '<script>alert(1)</script>' +
        '<rect fill="\\75rl(https://evil.example/b.png)" onclick="alert(2)"/>' +
        '</svg>';
    manager._applyMermaidSvg(preview, hostileSvg, null);
    assert.equal(preview.querySelectorAll('script').length, 0);
    assert.doesNotMatch(preview.querySelector('style').textContent, /evil\.example|image-set/i);
    assert.doesNotMatch(preview.querySelector('rect').getAttribute('fill') || '', /evil\.example/i);

    // _prepareMermaidSvgForExport must also sanitize when DOMParser/XMLSerializer are available.
    const prevDOMParser = global.DOMParser;
    const prevXMLSerializer = global.XMLSerializer;
    global.DOMParser = class {
        parseFromString(markup) {
            return domino.createWindow(markup).document;
        }
    };
    global.XMLSerializer = class {
        serializeToString(node) {
            return node.outerHTML;
        }
    };
    try {
        const prepared = manager._prepareMermaidSvgForExport(hostileSvg);
        assert.doesNotMatch(prepared.svgText, /<script|onclick|evil\.example|image-set/i);
    } finally {
        global.DOMParser = prevDOMParser;
        global.XMLSerializer = prevXMLSerializer;
    }
});

test('saveImageBytes sanitizes SVGs, enforces Restricted Mode on standalone files, and cleanup thumbnails sanitize SVGs', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-svg-save-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const docPath = path.join(dir, 'doc.md');
    await fs.writeFile(docPath, '# Doc\n');

    const state = { isTrusted: true, allowRemoteImages: true, messages: [] };
    const vscodeMock = {
        FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
        ViewColumn: { Active: -1 },
        Uri: {
            file: makeFileUri,
            parse: raw => {
                const parsed = new URL(raw);
                return makeUri(decodeURIComponent(parsed.pathname), parsed.protocol.slice(0, -1), parsed.host);
            },
            joinPath: (base, ...parts) => makeUri(path.posix.join(base.path, ...parts), base.scheme, base.authority),
        },
        workspace: {
            get isTrusted() { return state.isTrusted; },
            getWorkspaceFolder: () => undefined, // Standalone file outside workspace
            getConfiguration: () => ({
                get: (key, fallback) => {
                    if (key === 'security.allowRemoteImages') { return state.allowRemoteImages; }
                    return fallback;
                },
            }),
            fs: {
                stat: async uri => {
                    const s = await fs.lstat(uri.fsPath);
                    let type = s.isDirectory() ? 2 : 1;
                    if (s.isSymbolicLink()) { type |= 64; }
                    return { size: s.size, type };
                },
                readFile: async uri => new Uint8Array(await fs.readFile(uri.fsPath)),
                writeFile: async (uri, data) => fs.writeFile(uri.fsPath, data),
                createDirectory: async uri => fs.mkdir(uri.fsPath, { recursive: true }),
            },
        },
        window: {
            showErrorMessage: () => {},
            showInformationMessage: () => {},
        },
        commands: { executeCommand: async () => {} },
    };

    const { MarkdownEditorProvider } = loadWithVscodeMock('../out/editor/MarkdownEditorProvider', vscodeMock);
    const provider = new MarkdownEditorProvider({});
    const doc = { uri: makeFileUri(docPath) };
    const webview = { postMessage: async msg => { state.messages.push(msg); return true; } };

    // 1. Standalone file in Restricted Mode must be blocked from saving images.
    state.isTrusted = false;
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6SAAAAABJRU5ErkJggg==', 'base64');
    await assert.rejects(
        provider.saveImageBytes(new Uint8Array(pngBytes), 'image/png', doc, webview),
        /untrusted workspace/i
    );

    // 2. Trusted saveImageBytes sanitizes hostile SVG before writing to disk.
    state.isTrusted = true;
    const hostileSvg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10"/></svg>';
    await provider.saveImageBytes(new Uint8Array(Buffer.from(hostileSvg, 'utf8')), 'image/svg+xml', doc, webview);
    const insertMsg = state.messages.find(m => m.type === 'insertImage');
    assert.ok(insertMsg);
    const savedPath = path.join(dir, insertMsg.markdownPath);
    const writtenSvg = await fs.readFile(savedPath, 'utf8');
    assert.doesNotMatch(writtenSvg, /<script|onload/i);
    assert.match(writtenSvg, /<rect width="10" height="10"\/>/);

    // 3. buildCleanupThumbnailDataUrl sanitizes hostile SVG files and rejects spoofed non-images.
    const rawHostileSvgPath = path.join(dir, 'hostile.svg');
    await fs.writeFile(rawHostileSvgPath, hostileSvg);
    const thumb = await provider.buildCleanupThumbnailDataUrl(makeFileUri(rawHostileSvgPath), { bytes: 1024 * 1024 });
    assert.ok(thumb && thumb.startsWith('data:image/svg+xml;base64,'));
    const decodedThumb = Buffer.from(thumb.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
    assert.doesNotMatch(decodedThumb, /<script|onload/i);

    const fakePngPath = path.join(dir, 'fake.png');
    await fs.writeFile(fakePngPath, 'not actually a png');
    assert.equal(await provider.buildCleanupThumbnailDataUrl(makeFileUri(fakePngPath), { bytes: 1024 * 1024 }), undefined);

    // 4. resolveImageSrcForWebview blocks local/private HTTPS hosts even when allowRemoteImages is enabled.
    assert.equal(await provider.resolveImageSrcForWebview('https://localhost/pic.png', doc, webview), null);
    assert.equal(await provider.resolveImageSrcForWebview('https://127.0.0.1/pic.png', doc, webview), null);
    assert.equal(await provider.resolveImageSrcForWebview('https://user:pass@cdn.example.com/pic.png', doc, webview), null);
    assert.equal(await provider.resolveImageSrcForWebview('https://cdn.example.com/pic.png', doc, webview), 'https://cdn.example.com/pic.png');
});

test('buildPdfContent strips data-mdw-callout-source so redacted links do not leak into exported HTML', async () => {
    const md = '> [!NOTE]\n> [secret](file:///Users/alice/private.txt) ![secret](../outside/secret.png)\n';
    const { html } = await buildPdfContent(md, makeFileUri('/tmp/workspace/doc.md'), async () => null);
    assert.doesNotMatch(html, /data-mdw-callout-source|data-mdw-callout-header|data-mdw-callout-footer/i);
    assert.doesNotMatch(html, /private\.txt|outside\/secret\.png/i);
});

test('verifyRuntimeManifest rejects sideloaded files and retargeted symlinks', async t => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-manifest-strict-'));
    t.after(() => fs.rm(baseDir, { recursive: true, force: true }));
    const runtimeDir = path.join(baseDir, 'runtime');
    const outsideFile = path.join(baseDir, 'evil.dylib');
    await fs.mkdir(path.join(runtimeDir, 'framework'), { recursive: true });
    await fs.writeFile(path.join(runtimeDir, 'recognize'), 'bin');
    await fs.writeFile(path.join(runtimeDir, 'framework', 'lib.dylib'), 'lib');
    await fs.symlink('framework/lib.dylib', path.join(runtimeDir, 'lib-link.dylib'));
    await fs.writeFile(outsideFile, 'evil');

    await writeRuntimeManifest(runtimeDir);
    assert.equal(await verifyRuntimeManifest(runtimeDir, ['recognize']), true);

    // Adding an unlisted sibling file (DLL/.so sideloading) must fail verification.
    const extraDll = path.join(runtimeDir, 'sideload.dll');
    await fs.writeFile(extraDll, 'evil');
    assert.equal(await verifyRuntimeManifest(runtimeDir, ['recognize']), false);
    await fs.rm(extraDll);
    assert.equal(await verifyRuntimeManifest(runtimeDir, ['recognize']), true);

    // Retargeting a recorded internal symlink to an outside file must fail verification.
    await fs.rm(path.join(runtimeDir, 'lib-link.dylib'));
    await fs.symlink(outsideFile, path.join(runtimeDir, 'lib-link.dylib'));
    assert.equal(await verifyRuntimeManifest(runtimeDir, ['recognize']), false);
});

test('scanWorkspaceTranscripts rejects out-of-workspace file:// document frontmatter', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-transcript-boundary-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const workspace = path.join(root, 'workspace');
    const outsideDoc = path.join(root, 'outside.md');
    const tDir = path.join(workspace, 'transcripts', 'doc');
    await fs.mkdir(tDir, { recursive: true });
    await fs.writeFile(outsideDoc, '# Secret\n');
    const session = {
        id: '22222222-2222-4222-8222-222222222222',
        document: pathToFileURL(outsideDoc).href,
        created: Date.now(),
        source: 'mic',
        model: 'base',
        elapsedMs: 1000,
        completed: true,
        entries: [{ sessionId: '22222222-2222-4222-8222-222222222222', startMs: 0, endMs: 1000, final: true, text: 'Hi' }],
    };
    await fs.writeFile(path.join(tDir, '20260101-000000.md'), formatTranscriptRecord(session, pathToFileURL(outsideDoc).href));
    const scanned = await scanWorkspaceTranscripts(workspace, { workspaceFsPath: workspace });
    assert.equal(scanned.length, 1);
    assert.equal(scanned[0].document, '');
});

test('assetDirectory rejects trailing spaces/dots, ZIP handles dotted Windows reserved names, and findPdfBrowser rejects UNC paths', async () => {
    for (const bad of ['.git /hooks', '.vscode.', '.git..', '.hg /sub', 'images /sub']) {
        assert.throws(() => parseDirectoryTemplate(bad, 'doc'), /spaces or dots|reserved/i, bad);
    }

    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6SAAAAABJRU5ErkJggg==', 'base64');
    const dataUrl = `data:image/png;base64,${pngBytes.toString('base64')}`;
    const { bytes } = await buildMarkdownZip('![pic](./con.backup.png)', makeFileUri('/tmp/nul.draft.md'), async () => dataUrl);
    const names = Object.keys(unzipSync(bytes));
    assert.ok(names.includes('document.md'), `Expected document.md, got ${names}`);
    assert.ok(names.includes('images/_con.backup.png'), `Expected images/_con.backup.png, got ${names}`);

    await assert.rejects(findPdfBrowser('\\\\attacker\\share\\chrome.exe'), /not found/i);
});

test('editor.js isWebviewResourceUrl and classifyImageSourceForEditor reject spoofed substrings and local HTTPS hosts', () => {
    const editorSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/editor.js'), 'utf8');
    const sliceFn = (name) => {
        const start = editorSource.indexOf(`    function ${name}(`);
        assert.ok(start >= 0, `Could not find ${name}`);
        const end = editorSource.indexOf('\n    }\n', start);
        assert.ok(end > start, `Could not find end of ${name}`);
        return editorSource.slice(start, end + '\n    }\n'.length);
    };
    const build = new Function('settingsState', 'remoteImagesPermittedByCsp', 'window', [
        sliceFn('isInternalWebviewCdnUrl'),
        sliceFn('isLikelyAbsoluteFsPath'),
        sliceFn('hasExplicitScheme'),
        sliceFn('isWebviewResourceUrl'),
        sliceFn('classifyImageSourceForEditor'),
        'return { isWebviewResourceUrl, classifyImageSourceForEditor };',
    ].join('\n'));

    const fakeWindow = { location: { href: 'https://file+.vscode-resource.vscode-cdn.net/index.html' } };
    const { isWebviewResourceUrl, classifyImageSourceForEditor } = build(
        { allowRemoteImages: false },
        false,
        fakeWindow
    );
    assert.equal(isWebviewResourceUrl('https://evil.example/pixel.png?vscode-resource'), false);
    assert.equal(isWebviewResourceUrl('./images/vscode-resource-diagram.png'), false);
    assert.equal(isWebviewResourceUrl('vscode-resource:/tmp/a.png'), true);
    assert.equal(classifyImageSourceForEditor('https://evil.example/pixel.png?vscode-resource').kind, 'blocked-remote');
    assert.equal(classifyImageSourceForEditor('./images/vscode-resource-diagram.png').kind, 'resolve-local');

    const permissive = build({ allowRemoteImages: true }, true, fakeWindow);
    assert.equal(permissive.classifyImageSourceForEditor('https://localhost/pic.png').kind, 'blocked-remote');
    assert.equal(permissive.classifyImageSourceForEditor('https://127.0.0.1/pic.png').kind, 'blocked-remote');
    assert.equal(permissive.classifyImageSourceForEditor('https://192.168.1.5/pic.png').kind, 'blocked-remote');
    assert.equal(permissive.classifyImageSourceForEditor('https://cdn.example.com/pic.png').kind, 'direct');
});

test('StateManager interns large inline data URLs so Undo/Redo survives image-heavy documents', async () => {
    const source = syncFs.readFileSync(path.join(__dirname, '..', 'media/modules/StateManager.js'), 'utf8');
    const { StateManager } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    const win = domino.createWindow('<div id="editor"></div>');
    const prevDocument = global.document;
    const prevWindow = global.window;
    global.document = win.document;
    global.window = Object.assign(win, { getSelection: () => ({ rangeCount: 0, removeAllRanges() {}, addRange() {} }) });
    try {
        const editor = win.document.getElementById('editor');
        const manager = new StateManager(editor, { postMessage() {} }, { maxHistoryBytes: 100 * 1024 });
        const bigImage = `data:image/png;base64,${'A'.repeat(200 * 1024)}`;

        editor.innerHTML = `<p>Step 1</p><p><img src="${bigImage}"></p>`;
        manager.saveState();
        editor.innerHTML = `<p>Step 2</p><p><img src="${bigImage}"></p>`;
        manager.saveState();
        editor.innerHTML = `<p>Step 3</p><p><img src="${bigImage}"></p>`;
        manager.saveState();

        assert.equal(manager.undoStack.length, 3);
        assert.equal(manager.inlineDataUrlPool.size, 1);

        assert.equal(manager.performUndo(), true);
        assert.ok(editor.innerHTML.includes('Step 2'));
        assert.ok(editor.innerHTML.includes(bigImage));

        assert.equal(manager.performUndo(), true);
        assert.ok(editor.innerHTML.includes('Step 1'));
        assert.ok(editor.innerHTML.includes(bigImage));

        assert.equal(manager.performRedo(), true);
        assert.ok(editor.innerHTML.includes('Step 2'));
        assert.ok(editor.innerHTML.includes(bigImage));

        manager.clearHistory();
        assert.equal(manager.inlineDataUrlPool.size, 0);
    } finally {
        global.document = prevDocument;
        global.window = prevWindow;
    }
});

test('Backlinks default maxMatchesPerFile and WordFigures allowBrowser:false fallback', async () => {
    const { extractBacklinkMatches, defaultMaxMatchesPerFile } = loadWithVscodeMock('../out/editor/Backlinks', {
        Uri: {
            file: makeFileUri,
            parse: raw => {
                const parsed = new URL(raw);
                return makeUri(decodeURIComponent(parsed.pathname), parsed.protocol.slice(0, -1), parsed.host);
            },
            joinPath: (base, ...parts) => makeUri(path.posix.join(base.path, ...parts), base.scheme, base.authority),
        },
    });
    const targetUri = makeFileUri('/tmp/workspace/target.md');
    const sourceUri = makeFileUri('/tmp/workspace/source.md');
    const lines = Array.from({ length: 12 }, (_, idx) => `Line ${idx}: [link](./target.md)`).join('\n');
    const result = await extractBacklinkMatches(lines, sourceUri, new Set([targetUri.toString()]));
    assert.equal(result.count, 12);
    assert.equal(result.matches.length, defaultMaxMatchesPerFile);

    const doc = domino.createWindow('<main><pre><code class="language-mermaid">graph TD; A-->B;</code></pre></main>').document;
    const warnings = new Set();
    const images = await embedWordFigures(
        [{ kind: 'diagram', source: 'graph TD; A-->B;', element: doc.querySelector('pre') }],
        path.join(__dirname, '..', 'media'),
        '',
        600,
        800,
        warnings,
        { allowBrowser: false }
    );
    assert.deepEqual(images, {});
    assert.ok([...warnings].some(w => /VS Code Desktop/i.test(w)));
});
