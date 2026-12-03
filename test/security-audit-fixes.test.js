const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fileURLToPath, pathToFileURL } = require('node:url');
const domino = require('@mixmark-io/domino');

const { sanitizeSvgCss, sanitizeSvgMarkup } = require('../out/utils/svgSanitizer');
const {
    isUnsafeFileUri,
    isUriLexicallyWithinDirectory,
    isUriSecurelyWithinDirectory,
} = require('../out/utils/workspaceLinks');
const { parseDirectoryTemplate, sanitizeDocumentFolderName } = require('../out/utils/assetDirectory');
const { sanitizedNativeEnv } = require('../out/transcription/Processes');
const { parseTranscriptRecord, scanWorkspaceTranscripts } = require('../out/transcription/Sessions');
const { prepareExportDocument } = require('../out/export/ExportDocument');
const { loadPdfModules } = require('./helpers/pdf-modules');
const { buildPdfContent } = loadPdfModules({});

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

test('SVG and Mermaid CSS sanitizers block single-pass token reconstruction and CRLF hex escapes', async () => {
    const payloads = [
        'rect { fill: ujavascript:rl(https://evil.example/a.png); }',
        '@imjavascript:port "https://evil.example/a.css";',
        '@imp@import;ort "https://evil.example/b.css";',
        'rect { background-image: image-javascript:set("https://evil.example/c.png" 1x); }',
        'rect { fill: \\75\r\nrl(https://evil.example/d.png); }',
        '@\\69\r\nmport "https://evil.example/e.css";',
    ];
    for (const css of payloads) {
        const cleaned = sanitizeSvgCss(css);
        assert.doesNotMatch(cleaned, /@import|url\s*\(|image-set\s*\(|javascript\s*:/i, css);
    }

    const svgWithCrlfEntity = '<svg xmlns="http://www.w3.org/2000/svg">' +
        '<style>@\\69&#13;\nmport "https://evil.example/x.css"; ' +
        'rect { fill: ujavascript:rl(https://evil.example/y.png); mask: url(#safe-mask); }</style>' +
        '<rect fill="\\75&#13;\nrl(https://evil.example/z.png)" filter="url(#safe-filter)"/></svg>';
    const sanitizedSvg = sanitizeSvgMarkup(svgWithCrlfEntity);
    assert.ok(sanitizedSvg);
    assert.doesNotMatch(sanitizedSvg, /@import|url\s*\([^#]|javascript:/i);
    assert.match(sanitizedSvg, /url\(#safe-mask\)/);
    assert.match(sanitizedSvg, /filter="url\(#safe-filter\)"/);

    // CodeBlockManager & MermaidViewer & export.js also block the same CSS bypasses.
    const codeBlockSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/modules/CodeBlockManager.js'), 'utf8');
    const { CodeBlockManager } = await import(
        `data:text/javascript;base64,${Buffer.from(codeBlockSource).toString('base64')}`
    );
    const window = domino.createWindow('<div id="editor"><div class="mermaid-preview"></div></div>');
    const document = window.document;
    const preview = document.querySelector('.mermaid-preview');
    const manager = new CodeBlockManager(document.getElementById('editor'));
    manager._applyMermaidSvg(preview, svgWithCrlfEntity, null);
    assert.doesNotMatch(preview.querySelector('style').textContent, /@import|url\s*\([^#]|javascript:/i);
    assert.doesNotMatch(preview.querySelector('rect').getAttribute('fill') || '', /url\s*\(|evil\.example/i);

    // _prepareMermaidSvgForExport fails closed on parsererror and exceptions.
    const prevDOMParser = global.DOMParser;
    global.DOMParser = class {
        parseFromString() {
            return domino.createWindow('<parsererror>bad xml</parsererror>').document;
        }
    };
    try {
        assert.equal(manager._prepareMermaidSvgForExport('<svg><script>alert(1)</script></svg>'), null);
    } finally {
        global.DOMParser = prevDOMParser;
    }
});

test('workspaceLinks blocks backslash traversal, UNC file URIs, and unnormalized remote .. segments', async () => {
    const winRoot = makeUri('/c:/workspace', 'vscode-remote', 'ssh-remote+winhost');
    const traversal = makeUri('/c:/workspace/sub/..\\..\\..\\secret.png', 'vscode-remote', 'ssh-remote+winhost');
    assert.equal(isUriLexicallyWithinDirectory(traversal, winRoot), false);
    assert.equal(await isUriSecurelyWithinDirectory(traversal, winRoot, async () => ({ type: 1 })), false);

    const remoteRoot = makeUri('/workspace', 'vscode-remote', 'ssh-remote+linux');
    const unnormalized = makeUri('/workspace/symlink/../hosts', 'vscode-remote', 'ssh-remote+linux');
    assert.equal(await isUriSecurelyWithinDirectory(unnormalized, remoteRoot, async () => ({ type: 1 })), false);

    const fourSlashUnc = {
        scheme: 'file',
        authority: '',
        path: '//attacker.example/share/doc.md',
        fsPath: '\\\\attacker.example\\share\\doc.md',
    };
    assert.equal(isUnsafeFileUri(fourSlashUnc), true);
    assert.equal(isUnsafeFileUri({ scheme: 'file', authority: 'attacker', path: '/share/doc.md', fsPath: '' }), true);
    assert.equal(isUnsafeFileUri({ scheme: 'file', authority: '', path: '/c:/ws/..\\x.md', fsPath: '' }), true);
    assert.equal(isUnsafeFileUri(makeUri('/workspace/doc.md')), false);
});

test('Backlinks rejects four-slash UNC file URIs and skips realpath outside workspace or when untrusted', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-bl-sec-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const targetPath = path.join(dir, 'target.md');
    const sourcePath = path.join(dir, 'source.md');
    await fs.writeFile(targetPath, '# Target\n');
    await fs.writeFile(sourcePath, '[unc](file:////attacker.example/share/target.md)\n[out](../../../etc/passwd)\n[ok](./target.md)\n');

    const realpathCalls = [];
    const origRealpath = fs.realpath;
    fs.realpath = async p => {
        realpathCalls.push(String(p));
        return origRealpath(p);
    };
    t.after(() => { fs.realpath = origRealpath; });

    const rootUri = makeFileUri(dir);
    const targetUri = makeFileUri(targetPath);
    const sourceUri = makeFileUri(sourcePath);

    const vscodeStub = {
        FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
        RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } },
        Uri: {
            file: makeFileUri,
            parse: raw => {
                const u = new URL(raw);
                return {
                    scheme: u.protocol.slice(0, -1),
                    authority: u.host,
                    path: decodeURIComponent(u.pathname),
                    fsPath: u.pathname.startsWith('//') ? `\\\\${u.pathname.slice(2).replace(/\//g, '\\')}` : decodeURIComponent(u.pathname),
                    toString: () => raw,
                    with: changes => makeUri(changes.path ?? decodeURIComponent(u.pathname), changes.scheme ?? u.protocol.slice(0, -1), changes.authority ?? u.host),
                };
            },
            joinPath: (base, ...segs) => makeUri(path.posix.normalize(path.posix.join(base.path, ...segs)), base.scheme, base.authority),
        },
        workspace: {
            isTrusted: false,
            workspaceFolders: [{ uri: rootUri, name: 'ws' }],
            textDocuments: [],
            findFiles: async () => [sourceUri, targetUri],
            fs: {
                stat: async uri => {
                    const st = await syncFs.promises.lstat(uri.fsPath);
                    let type = st.isDirectory() ? 2 : 1;
                    if (st.isSymbolicLink()) type |= 64;
                    return { type, size: st.size };
                },
                readFile: async uri => fs.readFile(uri.fsPath),
            },
        },
    };

    const { resolveLinkTargetUris, scanWorkspaceBacklinks } = loadWithVscodeMock('../out/editor/Backlinks', vscodeStub);
    assert.deepEqual(resolveLinkTargetUris(sourceUri, 'file:////attacker.example/share/target.md', rootUri), []);
    assert.deepEqual(resolveLinkTargetUris(sourceUri, 'file:///%5C%5Cattacker.example%5Cshare%5Ctarget.md', rootUri), []);

    const result = await scanWorkspaceBacklinks(targetUri);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].count, 1);
    assert.equal(realpathCalls.some(p => p.includes('attacker.example') || p.includes('etc/passwd')), false);
});

test('assignStableHeadingIds prevents DOM clobbering of chrome IDs and excludes mermaid preview headings', async () => {
    const slugSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/modules/MarkdownHeadingSlug.js'), 'utf8');
    const { assignStableHeadingIds, getMarkdownHeadingLinkSuggestions } = await import(
        `data:text/javascript;base64,${Buffer.from(slugSource).toString('base64')}`
    );
    const window = domino.createWindow(
        '<div id="editor">' +
            '<h1>transcript-error</h1>' +
            '<h1>toc-content</h1>' +
            '<h1>editor</h1>' +
            '<h1>Safe Heading</h1>' +
            '<div class="mermaid-preview" data-exclude-from-markdown="true"><h1>Mermaid Internal</h1></div>' +
        '</div>' +
        '<div id="toc-container"><div id="toc-content"></div><div id="transcript-panel"><div id="transcript-error"></div></div></div>'
    );
    const document = window.document;
    const editor = document.getElementById('editor');
    const headings = editor.querySelectorAll('h1, h2, h3, h4, h5, h6');
    assignStableHeadingIds(headings);

    // Chrome elements remain unique and unclobbered.
    assert.equal(document.getElementById('transcript-error').parentElement.id, 'transcript-panel');
    assert.equal(document.getElementById('toc-content').parentElement.id, 'toc-container');
    assert.equal(document.getElementById('editor'), editor);

    // Colliding document headings keep data-mdw-heading-id without setting clobbering id attributes.
    const docH1s = Array.from(editor.children).filter(el => el.tagName === 'H1');
    assert.equal(docH1s[0].id, '');
    assert.equal(docH1s[0].getAttribute('data-mdw-heading-id'), 'transcript-error');
    assert.equal(docH1s[3].id, 'safe-heading');

    // Mermaid preview heading is ignored.
    const suggestions = getMarkdownHeadingLinkSuggestions(headings);
    assert.equal(suggestions.some(item => item.linkLabel === 'Mermaid Internal'), false);
    assert.equal(suggestions.some(item => item.path === '#transcript-error'), true);
});

test('classifyImageSourceForEditor blocks trailing-dot, internal, and special IPv6 hosts', () => {
    const editorSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/editor.js'), 'utf8');
    const start = editorSource.indexOf('function classifyImageSourceForEditor(');
    const end = editorSource.indexOf('\n    function ', start + 1);
    const fn = new Function(
        'settingsState', 'remoteImagesPermittedByCsp', 'isWebviewResourceUrl', 'isLikelyAbsoluteFsPath', 'hasExplicitScheme',
        `${editorSource.slice(start, end)}\nreturn classifyImageSourceForEditor;`
    )({ allowRemoteImages: true }, true, () => false, () => false, v => /^[a-z][a-z0-9+.-]*:/i.test(v));

    const blockedUrls = [
        'https://localhost./img.png',
        'https://sub.localhost./img.png',
        'https://printer.local./img.png',
        'https://metadata.google.internal/img.png',
        'https://router.home.arpa/img.png',
        'https://[::7f00:1]/img.png',
        'https://[64:ff9b::127.0.0.1]/img.png',
        'https://[2002:7f00:1::]/img.png',
        'https://[fec0::1]/img.png',
        'https://[ff02::1]/img.png',
        'https://[2001:db8::1]/img.png',
        'https://[2001::1]/img.png',
    ];
    for (const url of blockedUrls) {
        assert.equal(fn(url).kind, 'blocked-remote', url);
    }
    assert.equal(fn('https://example.com/img.png').kind, 'direct');
    assert.equal(fn('https://[2606:4700:4700::1111]/img.png').kind, 'direct');
});

test('detectedLinkPattern runs in linear time on adversarial input without ReDoS', () => {
    const editorSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/editor.js'), 'utf8');
    const match = editorSource.match(/const detectedLinkPattern = (\/.*\/[a-z]+);/);
    assert.ok(match);
    const pattern = new Function(`return ${match[1]};`)();

    for (const adversarial of [`${'a'.repeat(60_000)}!`, `a@${'.'.repeat(60_000)}!`, `a@${'a.'.repeat(30_000)}!`]) {
        const t0 = performance.now();
        pattern.lastIndex = 0;
        pattern.exec(adversarial);
        const elapsed = performance.now() - t0;
        assert.ok(elapsed < 200, `Expected <200ms, took ${elapsed.toFixed(1)}ms`);
    }

    pattern.lastIndex = 0;
    assert.deepEqual('Contact user.name+1@sub.example.co.jp or https://example.com'.match(pattern), [
        'user.name+1@sub.example.co.jp',
        'https://example.com',
    ]);
});

test('StateManager prevents inline data-URL token collision and prunes pool on resolvePastedImage', async () => {
    const stateSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/modules/StateManager.js'), 'utf8');
    const { StateManager } = await import(
        `data:text/javascript;base64,${Buffer.from(stateSource).toString('base64')}`
    );
    const window = domino.createWindow('<div id="editor"></div>');
    const prevDocument = global.document;
    global.document = window.document;
    try {
        const editor = window.document.getElementById('editor');
        const manager = new StateManager(editor, null);
        const bigDataUrl = `data:image/png;base64,${'A'.repeat(400)}`;
        const html = `<p>mdw-history-data-url://1</p><img src="${bigDataUrl}" data-mdw-image-import-id="req-1">`;
        const interned = manager.internInlineDataUrls(html);
        const expanded = manager.expandInlineDataUrls(interned);
        assert.match(expanded, /<p>mdw-history-data-url:\/\/1<\/p>/);
        assert.equal(manager.inlineDataUrlPool.size, 1);

        manager.undoStack.push({ html: interned, comparableHtml: null, selection: null, caretAnchors: null, byteSize: 100 });
        manager.resolvePastedImage('req-1', './images/a.png', './images/a.png');
        assert.equal(manager.inlineDataUrlPool.size, 0);
    } finally {
        global.document = prevDocument;
    }
});

test('Transcription Sessions parseUtterances is linear, rejects invalid created timestamps, and bounds non-recursive scans', async t => {
    const lines = [];
    for (let i = 0; i < 40_000; i++) {
        lines.push(`[0:00] ${i % 2 === 0 ? 'Mic' : 'System'}: line ${i}`);
    }
    const content = [
        '---',
        'manuldown-transcript: 1',
        'id: 11111111-2222-4333-8444-555555555555',
        'source: both',
        'model: base',
        'created: 1700000000000',
        'elapsedMs: 60000',
        '---',
        '',
        ...lines,
    ].join('\n');

    const t0 = performance.now();
    const record = parseTranscriptRecord(content, '/tmp/t.md');
    const elapsed = performance.now() - t0;
    assert.ok(record);
    assert.equal(record.entries.length, 40_000);
    assert.ok(elapsed < 1000, `Expected linear parsing <1000ms, took ${elapsed.toFixed(1)}ms`);

    const badCreated = content.replace('created: 1700000000000', 'created: 99999999999999999');
    assert.equal(parseTranscriptRecord(badCreated, '/tmp/t.md'), undefined);

    // Non-recursive scan with "." setting must not crawl deep nested subdirectories.
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-scan-depth-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const deepDir = path.join(root, 'a', 'b', 'c');
    await fs.mkdir(deepDir, { recursive: true });
    const smallTranscript = [
        '---',
        'manuldown-transcript: 1',
        'id: 11111111-2222-4333-8444-555555555556',
        'source: mic',
        'model: base',
        'created: 1700000000000',
        'elapsedMs: 1000',
        '---',
        '',
        '[0:00] Mic: hello',
    ].join('\n');
    await fs.writeFile(path.join(deepDir, '20261203-100000.md'), smallTranscript);
    const found = await scanWorkspaceTranscripts(root, { directorySetting: '.', recursive: false });
    assert.equal(found.length, 0);
});

test('sanitizedNativeEnv strips compiler, CLR profiler, and all LD/DYLD loader overrides', () => {
    const cleaned = sanitizedNativeEnv(undefined, {
        PATH: '/usr/bin',
        DEVELOPER_DIR: '/tmp/fake-xcode',
        TOOLCHAINS: 'evil',
        SDKROOT: '/tmp/sdk',
        COMPILER_PATH: '/tmp/bin',
        CPATH: '/tmp/inc',
        CPLUS_INCLUDE_PATH: '/tmp/inc',
        LIBRARY_PATH: '/tmp/lib',
        COR_ENABLE_PROFILING: '1',
        COR_PROFILER: '{deadbeef}',
        COR_PROFILER_PATH_64: 'C:\\evil.dll',
        COMPLUS_ZapDisable: '1',
        DOTNET_STARTUP_HOOKS: 'evil.dll',
        LD_PROFILE: 'libc.so',
        DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
    });
    assert.deepEqual(cleaned, { PATH: '/usr/bin' });
});

test('sanitizeDocumentFolderName strips trailing dots and parseDirectoryTemplate blocks them', () => {
    assert.equal(sanitizeDocumentFolderName('/ws/notes..md'), 'notes');
    assert.equal(sanitizeDocumentFolderName('/ws/....md'), 'document');
    assert.throws(() => parseDirectoryTemplate('images/${documentName}', 'images/${documentName}', 'notes.'), /spaces or dots/);
});

test('prepareExportDocument canonicalizes IDN homographs, reserves pdf-content, and buildPdfContent handles nested first footnote', async () => {
    const win = domino.createWindow('<main><h1>pdf-content</h1><a href="https://аpple.com/login">Login</a></main>');
    const main = win.document.querySelector('main');
    await prepareExportDocument(main, async () => null);
    assert.equal(main.querySelector('h1').id, 'pdf-content-1');
    assert.equal(main.querySelector('a').getAttribute('href'), 'https://xn--pple-43d.com/login');

    const md = 'Intro[^1] and[^2].\n\n> [^1]: Nested note\n\n[^2]: Top-level note\n';
    const content = await buildPdfContent(md, makeUri('/workspace/doc.md'), async () => null);
    assert.equal(content.blocks.some(block => block.label.startsWith('Footnotes')), true);
});

test('dismissing the default-editor modal leaves workbench.editorAssociations untouched', async () => {
    const updates = [];
    const globalStateStore = new Map();
    const vscodeStub = {
        ConfigurationTarget: { Global: 1 },
        Disposable: { from: (...items) => ({ dispose() { items.forEach(item => item?.dispose?.()); } }) },
        EventEmitter: class {
            constructor() { this.event = () => ({ dispose() {} }); }
            fire() {}
            dispose() {}
        },
        ThemeColor: class { constructor(id) { this.id = id; } },
        workspace: {
            textDocuments: [],
            workspaceFolders: [],
            getConfiguration: section => ({
                get: (key, fallback) => {
                    if (section === 'manulDown' && key === 'openByDefault') return true;
                    if (section === 'workbench' && key === 'editorAssociations') return {};
                    return fallback;
                },
                update: async (key, value, target) => {
                    updates.push({ section, key, value, target });
                },
            }),
            onDidChangeConfiguration: () => ({ dispose() {} }),
            onWillRenameFiles: () => ({ dispose() {} }),
            onDidRenameFiles: () => ({ dispose() {} }),
            onDidDeleteFiles: () => ({ dispose() {} }),
            onDidCreateFiles: () => ({ dispose() {} }),
            onDidSaveTextDocument: () => ({ dispose() {} }),
            onDidChangeTextDocument: () => ({ dispose() {} }),
            onDidOpenTextDocument: () => ({ dispose() {} }),
            onDidCloseTextDocument: () => ({ dispose() {} }),
            onDidGrantWorkspaceTrust: () => ({ dispose() {} }),
        },
        window: {
            visibleTextEditors: [],
            activeTextEditor: undefined,
            onDidChangeActiveTextEditor: () => ({ dispose() {} }),
            onDidChangeVisibleTextEditors: () => ({ dispose() {} }),
            showInformationMessage: async () => undefined, // User presses Escape / closes modal
            showErrorMessage: async () => undefined,
            registerCustomEditorProvider: () => ({ dispose() {} }),
            registerFileDecorationProvider: () => ({ dispose() {} }),
            tabGroups: { all: [], activeTabGroup: { activeTab: undefined }, onDidChangeTabs: () => ({ dispose() {} }) },
        },
        commands: {
            registerCommand: () => ({ dispose() {} }),
        },
    };
    const ext = loadWithVscodeMock('../out/extension', vscodeStub);
    const context = {
        subscriptions: [],
        extensionUri: makeUri('/ext'),
        globalStorageUri: makeUri('/storage'),
        globalState: {
            get: (k, d) => (globalStateStore.has(k) ? globalStateStore.get(k) : d),
            update: async (k, v) => { globalStateStore.set(k, v); },
        },
    };
    ext.activate(context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(updates.some(u => u.section === 'workbench' && u.key === 'editorAssociations'), false);
    assert.equal(globalStateStore.get('manulDown.defaultMarkdownAssociationPrompted'), undefined);
    await ext.deactivate();
});
