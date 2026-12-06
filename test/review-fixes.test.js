const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { unzipSync } = require('./helpers/zip');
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
    const { CodeBlockManager } = await import(
        require('node:url').pathToFileURL(path.join(__dirname, '..', 'media/modules/CodeBlockManager.js')).href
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

    // 4. resolveImageSrcForWebview blocks local/private HTTPS hosts even when allowRemoteImages is enabled,
    // and proxies allowed remote HTTPS images through fetchRemoteImage as data: URLs.
    assert.equal(await provider.resolveImageSrcForWebview('https://localhost/pic.png', doc, webview), null);
    assert.equal(await provider.resolveImageSrcForWebview('https://127.0.0.1/pic.png', doc, webview), null);
    assert.equal(await provider.resolveImageSrcForWebview('https://user:pass@cdn.example.com/pic.png', doc, webview), null);
    provider.fetchRemoteImage = async () => ({ bytes: pngBytes, mimeType: 'image/png' });
    assert.equal(
        await provider.resolveImageSrcForWebview('https://cdn.example.com/pic.png', doc, webview),
        `data:image/png;base64,${pngBytes.toString('base64')}`
    );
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
    assert.equal(permissive.classifyImageSourceForEditor('https://cdn.example.com/pic.png').kind, 'resolve-remote');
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

test('relativeUriPath and resolveAssetDirectoryUri handle Windows drive-letter casing differences', () => {
    const { relativeUriPath } = require('../out/utils/workspaceLinks');
    const { resolveAssetDirectoryUri } = require('../out/utils/assetDirectory');

    const docDirLower = { scheme: 'file', authority: '', path: '/c:/repo/docs', fsPath: '', with: () => docDirLower };
    const imageUpper = { scheme: 'file', authority: '', path: '/C:/repo/images/pic.png', fsPath: '', with: () => imageUpper };
    assert.equal(relativeUriPath(docDirLower, imageUpper), '../images/pic.png');

    const rootLower = { scheme: 'file', authority: '', path: '/c:', fsPath: '', with: () => rootLower };
    const rootImageUpper = { scheme: 'file', authority: '', path: '/C:/images/pic.png', fsPath: '', with: () => rootImageUpper };
    assert.equal(relativeUriPath(rootLower, rootImageUpper), 'images/pic.png');

    const makeWinUri = uriPath => ({
        scheme: 'file',
        authority: '',
        path: uriPath,
        fsPath: '',
        toString: () => `file://${uriPath}`,
        with: changes => makeWinUri(changes.path ?? uriPath),
    });
    const resolved = resolveAssetDirectoryUri(
        makeWinUri('/c:/repo/docs/guide.md'),
        '../images/${documentName}',
        'images/${documentName}',
        makeWinUri('/C:/repo')
    );
    assert.equal(resolved.directory.path, '/c:/repo/images/guide');
    assert.equal(resolved.cleanupBoundary?.path, '/c:/repo/images');

    const fallbackResolved = resolveAssetDirectoryUri(
        makeWinUri('/c:/repo/docs/guide.md'),
        '../${documentName}',
        'images/${documentName}',
        makeWinUri('/C:/repo')
    );
    assert.equal(fallbackResolved.directory.path, '/c:/repo/guide');
    assert.equal(fallbackResolved.cleanupBoundary?.path, '/c:/repo/guide');
});

test('SessionStore ignores invalid ownerPid values without calling process.kill', async t => {
    const { randomUUID } = require('node:crypto');
    const { SessionStore } = require('../out/transcription/Sessions');
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-ownerpid-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const store = new SessionStore(root);
    const doc = 'file:///doc.md';
    for (const ownerPid of [-1, 0, 1.5, 'bad']) {
        const session = {
            id: randomUUID(),
            document: doc,
            created: Date.now(),
            source: 'mic',
            model: 'tiny',
            ownerPid,
            completed: true,
            elapsedMs: 1000,
            entries: [],
        };
        await store.write(session);
    }

    const originalKill = process.kill;
    const killCalls = [];
    process.kill = (pid, sig) => {
        killCalls.push([pid, sig]);
        return originalKill.call(process, pid, sig);
    };
    try {
        const loaded = await store.history(doc);
        assert.equal(loaded.length, 4);
        assert.deepEqual(killCalls, []);
    } finally {
        process.kill = originalKill;
    }
});

test('Capture.stop resolves without hanging when spawn emits error without close', async () => {
    const { EventEmitter } = require('node:events');
    const fakeChild = new EventEmitter();
    fakeChild.stdout = new EventEmitter();
    fakeChild.stderr = new EventEmitter();
    fakeChild.stdin = Object.assign(new EventEmitter(), { end() {} });
    fakeChild.kill = () => true;

    const originalLoad = Module._load;
    const childProcess = require('node:child_process');
    Module._load = (name, ...args) => (
        name === 'child_process'
            ? { ...childProcess, spawn: () => fakeChild }
            : originalLoad.call(Module, name, ...args)
    );
    let Capture;
    try {
        const resolved = require.resolve('../out/transcription/Processes');
        delete require.cache[resolved];
        ({ Capture } = require(resolved));
    } finally {
        Module._load = originalLoad;
    }

    const failures = [];
    const capture = new Capture({ file: '/missing-bin', args: [] }, () => {}, message => failures.push(message));
    fakeChild.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
    await Promise.race([
        capture.stop(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Capture.stop() hung')), 500)),
    ]);
    assert.deepEqual(failures, ['spawn ENOENT']);
});

test('Controller warns and does not discard draft when discardWorkspaceTranscript returns false', async t => {
    const { randomUUID } = require('node:crypto');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-discard-false-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));

    const storageDir = path.join(dir, 'storage');
    const docPath = path.join(dir, 'meeting.md');
    const transcriptDir = path.join(dir, 'transcripts', 'meeting');
    await fs.mkdir(transcriptDir, { recursive: true });
    await fs.writeFile(docPath, '# Meeting\n');

    const sessionId = randomUUID();
    const transcriptFile = path.join(transcriptDir, '20260101_000000.md');
    const session = {
        id: sessionId,
        document: makeFileUri(docPath).toString(),
        documentPath: 'meeting.md',
        workspace: makeFileUri(dir).toString(),
        created: Date.now(),
        source: 'mic',
        model: 'tiny',
        completed: true,
        elapsedMs: 5000,
        entries: [{ sessionId, startMs: 0, endMs: 5000, final: true, source: 'mic', text: 'Hello' }],
    };
    await fs.writeFile(transcriptFile, formatTranscriptRecord(session, 'meeting.md'));

    const warnings = [];
    const sent = [];
    const vscodeMock = {
        EventEmitter: class {
            constructor() { this.event = () => ({ dispose() {} }); }
            fire() {}
            dispose() {}
        },
        Uri: {
            file: makeFileUri,
            parse: raw => {
                const parsed = new URL(raw);
                return makeUri(decodeURIComponent(parsed.pathname), parsed.protocol.slice(0, -1), parsed.host);
            },
            joinPath: (base, ...parts) => makeUri(path.posix.join(base.path, ...parts), base.scheme, base.authority),
        },
        workspace: {
            isTrusted: true,
            getWorkspaceFolder: () => ({ uri: makeFileUri(dir), name: 'ws' }),
            getConfiguration: () => ({ get: (_k, def) => def }),
        },
        commands: {
            registerCommand: () => ({ dispose() {} }),
        },
        window: {
            registerFileDecorationProvider: () => ({ dispose() {} }),
            showWarningMessage: message => { warnings.push(message); return Promise.resolve(undefined); },
            showErrorMessage: () => Promise.resolve(undefined),
        },
    };

    const originalLoad = Module._load;
    const realSessions = require('../out/transcription/Sessions');
    Module._load = (name, ...args) => {
        if (name === 'vscode') { return vscodeMock; }
        if (name === './Sessions') {
            return { ...realSessions, discardWorkspaceTranscript: async () => false };
        }
        return originalLoad.call(Module, name, ...args);
    };
    let TranscriptionController;
    try {
        const resolved = require.resolve('../out/transcription/Controller');
        delete require.cache[resolved];
        ({ TranscriptionController } = require(resolved));
    } finally {
        Module._load = originalLoad;
    }

    const context = {
        globalStorageUri: makeFileUri(storageDir),
        extensionUri: makeFileUri(path.join(__dirname, '..')),
        asAbsolutePath: rel => path.join(__dirname, '..', rel),
        globalState: { get: (_k, def) => def, update: async () => {} },
    };
    const controller = new TranscriptionController(
        context,
        (_doc, message) => sent.push(message),
        async () => {}
    );
    const docUri = makeFileUri(docPath).toString();
    await controller.handle(docUri, 'open', sessionId);
    await controller.handle(docUri, 'discard', sessionId, undefined, 'req-1');

    assert.ok(warnings.some(message => /Could not delete the transcript file/i.test(message)));
    assert.ok(sent.some(message => message.type === 'transcriptionHistory' && message.requestId === 'req-1'));
    assert.ok(await fs.stat(transcriptFile));
    controller.dispose();
});

test('WordContent and WordExport guard malformed footnote IDs, missing footnote links, and orphan table cells', async () => {
    const { prepareWordContent } = require('../out/export/WordContent');
    const doc = domino.createWindow(
        '<main>' +
        '<span data-mdw-footnote-ref="dup" id="%E0%A4%A">first</span>' +
        '<span data-mdw-footnote-ref="dup" id="second">second without link</span>' +
        '<div data-mdw-footnote-definition id="%E0%A4%A">body</div>' +
        '</main>'
    ).document;
    const root = doc.querySelector('main');
    await prepareWordContent(root, path.join(__dirname, '..', 'media'));
    assert.equal(root.querySelector('[data-mdw-footnote-definition]').id, '%E0%A4%A');
    assert.equal(root.querySelector('[data-mdw-footnote-ref]').id, '%E0%A4%A');

    // Verify WordExport guards closest('tr')?.cells?.length when a td/th has no ancestor tr.
    const wordExportSource = await fs.readFile(path.join(__dirname, '..', 'src/export/WordExport.ts'), 'utf8');
    assert.match(wordExportSource, /image\.closest\('tr'\)\?\.cells\?\.length/);
});

test('Capture.cs checks pending frames before int cast and recognize.cpp checks fwrite/fflush errors', async () => {
    const captureCs = await fs.readFile(path.join(__dirname, '..', 'native/transcription/Capture.cs'), 'utf8');
    assert.match(captureCs, /double\s+pending\s*=\s*clock\.Elapsed\.TotalSeconds\s*\*\s*16000\s*-\s*written\s*-\s*1600;/);
    assert.match(captureCs, /if\s*\(pending\s*>\s*32000\)\s*throw\s+new\s+IOException/);

    const recognizeCpp = await fs.readFile(path.join(__dirname, '..', 'native/transcription/recognize.cpp'), 'utf8');
    assert.match(recognizeCpp, /fwrite\(&length,\s*sizeof\(length\),\s*1,\s*stdout\)\s*!=\s*1/);
    assert.match(recognizeCpp, /fwrite\(text\.data\(\),\s*1,\s*length,\s*stdout\)\s*!=\s*length/);
    assert.match(recognizeCpp, /fflush\(stdout\)\s*!=\s*0/);
});

test('svgSanitizer rejects cyclic, deeply nested, and exponential <use> expansion bombs while allowing normal <use>', () => {
    const safeUse = '<svg xmlns="http://www.w3.org/2000/svg"><defs><g id="icon"><rect width="10" height="10"/></g></defs><use href="#icon" x="0"/><use xlink:href="#icon" x="20"/></svg>';
    const sanitizedSafe = sanitizeSvgMarkup(safeUse);
    assert.ok(sanitizedSafe);
    assert.match(sanitizedSafe, /<use href="#icon"/);

    // Direct cycle: a -> b -> a
    const cyclic = '<svg xmlns="http://www.w3.org/2000/svg"><defs><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></defs><use href="#a"/></svg>';
    assert.equal(sanitizeSvgMarkup(cyclic), null);

    // Exponential billion-laughs style <use> expansion: 10^6 nodes
    let bombDefs = '<g id="g0"><rect width="1" height="1"/></g>';
    for (let level = 1; level <= 6; level++) {
        bombDefs += `<g id="g${level}">${`<use href="#g${level - 1}"/>`.repeat(10)}</g>`;
    }
    const bomb = `<svg xmlns="http://www.w3.org/2000/svg"><defs>${bombDefs}</defs><use href="#g6"/></svg>`;
    assert.equal(sanitizeSvgMarkup(bomb), null);
});

test('verifyRuntimeManifest detects simultaneous binary and manifest tampering via external digest', async t => {
    const crypto = require('node:crypto');
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-manifest-digest-'));
    t.after(() => fs.rm(baseDir, { recursive: true, force: true }));
    const runtimeDir = path.join(baseDir, 'runtime');
    await fs.mkdir(runtimeDir, { recursive: true });
    await fs.writeFile(path.join(runtimeDir, 'recognize'), 'legit-binary');
    await writeRuntimeManifest(runtimeDir);
    const originalManifestRaw = await fs.readFile(path.join(runtimeDir, 'manifest.sha256.json'), 'utf8');
    const expectedDigest = crypto.createHash('sha256').update(originalManifestRaw).digest('hex');

    assert.equal(await verifyRuntimeManifest(runtimeDir, ['recognize'], undefined, expectedDigest), true);

    // Attacker overwrites both the binary and manifest.sha256.json in the same folder.
    await fs.writeFile(path.join(runtimeDir, 'recognize'), 'tampered-binary');
    await writeRuntimeManifest(runtimeDir);
    assert.equal(await verifyRuntimeManifest(runtimeDir, ['recognize'], undefined, expectedDigest), false);
});

test('sanitizedNativeEnv strips browser/runtime injection variables and BrowserPdfRenderer uses it', async () => {
    const { sanitizedNativeEnv } = require('../out/utils/sanitizedEnv');
    const cleaned = sanitizedNativeEnv(undefined, {
        PATH: '/usr/bin',
        HOME: '/home/user',
        LD_PRELOAD: '/tmp/evil.so',
        DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
        NODE_OPTIONS: '--require /tmp/evil.js',
        SSLKEYLOGFILE: '/tmp/keys.log',
        CHROME_LOG_FILE: '/tmp/chrome.log',
        ELECTRON_RUN_AS_NODE: '1',
    });
    assert.equal(cleaned.PATH, '/usr/bin');
    assert.equal(cleaned.HOME, '/home/user');
    assert.equal(cleaned.LD_PRELOAD, undefined);
    assert.equal(cleaned.DYLD_INSERT_LIBRARIES, undefined);
    assert.equal(cleaned.NODE_OPTIONS, undefined);
    assert.equal(cleaned.SSLKEYLOGFILE, undefined);
    assert.equal(cleaned.CHROME_LOG_FILE, undefined);
    assert.equal(cleaned.ELECTRON_RUN_AS_NODE, undefined);

    const rendererSource = await fs.readFile(path.join(__dirname, '..', 'src/export/BrowserPdfRenderer.ts'), 'utf8');
    assert.match(rendererSource, /env:\s*sanitizedNativeEnv\(\)/);
});

test('MermaidSanitizer allowlist strips unknown tags/attributes while keeping SVG and foreignObject HTML labels', async () => {
    const { sanitizeMermaidDomTree } = await import(
        require('node:url').pathToFileURL(path.join(__dirname, '..', 'media/modules/MermaidSanitizer.js')).href
    );
    const doc = domino.createWindow(
        '<div id="root"><svg viewBox="0 0 100 100">' +
        '<math><mi>x</mi></math><dialog open>hi</dialog><template><script>1</script></template>' +
        '<foreignObject><div class="nodeLabel" autofocus popover="auto" is="x-evil"><span>Keep me</span><img src="https://evil.example/x.png"/></div></foreignObject>' +
        '<a href="#safe_1" target="_blank"><rect width="10" height="10" onclick="alert(1)"/></a>' +
        '<a href="#bad space"><text>Bad href</text></a>' +
        '</svg></div>'
    ).document;
    const root = doc.getElementById('root');
    sanitizeMermaidDomTree(root);

    assert.equal(root.querySelectorAll('math').length, 0);
    assert.equal(root.querySelectorAll('dialog').length, 0);
    assert.equal(root.querySelectorAll('template').length, 0);
    assert.equal(root.querySelectorAll('img').length, 0);
    const labelDiv = root.querySelector('foreignObject div');
    assert.ok(labelDiv);
    assert.equal(labelDiv.getAttribute('autofocus'), null);
    assert.equal(labelDiv.getAttribute('popover'), null);
    assert.equal(labelDiv.getAttribute('is'), null);
    assert.equal(root.querySelector('span').textContent, 'Keep me');
    const anchors = root.querySelectorAll('a');
    assert.equal(anchors[0].getAttribute('href'), '#safe_1');
    assert.equal(anchors[0].getAttribute('target'), null);
    assert.equal(anchors[1].getAttribute('href'), null);
    assert.equal(root.querySelector('rect').getAttribute('onclick'), null);
});

test('runWithConcurrency bounds parallelism and stops early when shouldStop turns true', async () => {
    const { runWithConcurrency } = require('../out/utils/concurrency');
    let active = 0;
    let peak = 0;
    const visited = [];
    await runWithConcurrency(
        [1, 2, 3, 4, 5, 6, 7, 8],
        3,
        async item => {
            active++;
            peak = Math.max(peak, active);
            await new Promise(resolve => setTimeout(resolve, 5));
            visited.push(item);
            active--;
        }
    );
    assert.ok(peak <= 3 && peak >= 2, `expected bounded concurrency 2..3, got ${peak}`);
    assert.equal(visited.length, 8);

    const stoppedVisited = [];
    await runWithConcurrency(
        [1, 2, 3, 4, 5, 6],
        1,
        async item => { stoppedVisited.push(item); },
        () => stoppedVisited.length >= 2
    );
    assert.deepEqual(stoppedVisited, [1, 2]);
});

test('webview bundles and workspace-scoped activation events are configured', async () => {
    assert.equal(syncFs.existsSync(path.join(__dirname, '..', 'media/vendor/editor.bundle.js')), true);
    assert.equal(syncFs.existsSync(path.join(__dirname, '..', 'media/vendor/mermaid-sanitizer.bundle.js')), true);
    const pkg = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'package.json'), 'utf8'));
    assert.ok(!pkg.activationEvents.includes('onStartupFinished'));
    assert.ok(pkg.activationEvents.includes('workspaceContains:**/*.md'));
});
