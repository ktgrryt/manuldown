const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');

const { fencedDescriptor } = require('../out/editor/CalloutFormats');
const { MarkdownDocument } = require('../out/editor/MarkdownDocument');
const { sanitizedNativeEnv } = require('../out/utils/sanitizedEnv');
const { sanitizeSvgCss } = require('../out/utils/svgSanitizer');
const {
    Assets,
    resolveWindowsSystemRoot,
    verifyRuntimeManifest,
    writeRuntimeManifest,
} = require('../out/transcription/Assets');
const { SessionStore, scanWorkspaceTranscripts } = require('../out/transcription/Sessions');
const { buildPdfPage, loadPrintPage } = require('../out/export/BrowserPdfRenderer');

function importMediaModule(relativePath) {
    const fullPath = path.join(__dirname, '..', relativePath);
    return fs.readFile(fullPath, 'utf8').then(source =>
        import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
    );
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

test('Mermaid CSS sanitizer preserves Stylis font-family :root rule while blocking arbitrary :root and unscoped rules', async () => {
    const { sanitizeMermaidCssText, sanitizeMermaidDomTree } = await importMediaModule('media/modules/MermaidSanitizer.js');

    // Mermaid 11 emits `#id :root{--mermaid-font-family:...}` via Stylis.
    const mermaidCss = '#mdw-diagram-0 :root{--mermaid-font-family:"trebuchet ms",verdana,arial,sans-serif;}#mdw-diagram-0 .node rect{fill:#ececff;stroke:#9370db;}';
    const sanitized = sanitizeMermaidCssText(mermaidCss, { scopeSelector: '#mdw-diagram-0' });
    assert.ok(sanitized.includes('#mdw-diagram-0{--mermaid-font-family:'), 'safe Mermaid font-family :root rule should be rewritten to diagram scope');
    assert.ok(sanitized.includes('#mdw-diagram-0 .node rect{fill:#ececff;stroke:#9370db;}'), 'diagram node styles must be preserved');

    // Arbitrary :root rules must still be rejected entirely.
    assert.equal(sanitizeMermaidCssText(':root { --bg: red; } #mdw-diagram-0 .node { fill: blue; }'), '');
    assert.equal(sanitizeMermaidCssText('#mdw-diagram-0 :root { --custom-var: red; }'), '');

    // CSS string line-continuation backslash escapes must not smuggle url() or @import.
    const lineContinuationUrl = sanitizeMermaidCssText('#mdw-diagram-0 .x { background: u\\\nrl(https://evil.example/a); }');
    assert.doesNotMatch(lineContinuationUrl, /https:\/\/evil\.example/i);
    assert.doesNotMatch(lineContinuationUrl, /url\s*\(/i);
    assert.equal(sanitizeMermaidCssText('@im\\\nport "https://evil.example/a.css";').trim(), '');
    const svgLineContinuationUrl = sanitizeSvgCss('.x { background: u\\\nrl(https://evil.example/a); }');
    assert.doesNotMatch(svgLineContinuationUrl, /https:\/\/evil\.example/i);
    assert.doesNotMatch(svgLineContinuationUrl, /url\s*\(/i);

    // scopeSelector rejects unscoped global selectors and @page, while allowing @keyframes and nested @media.
    assert.equal(
        sanitizeMermaidCssText('body { display: none; } #mdw-diagram-0 .node { fill: #fff; }', { scopeSelector: '#mdw-diagram-0' }),
        ''
    );
    assert.equal(
        sanitizeMermaidCssText('@page { margin: 0; } #mdw-diagram-0 .node { fill: #fff; }', { scopeSelector: '#mdw-diagram-0' }),
        ''
    );
    const scopedWithMediaAndKeyframes = sanitizeMermaidCssText(
        '@keyframes dash { to { stroke-dashoffset: 0; } } @media screen { #mdw-diagram-0 .edge { stroke: #333; } }',
        { scopeSelector: '#mdw-diagram-0' }
    );
    assert.ok(scopedWithMediaAndKeyframes.includes('@keyframes dash'));
    assert.ok(scopedWithMediaAndKeyframes.includes('#mdw-diagram-0 .edge'));

    // Internal data-* attributes and cyclic/explosive <use> graphs are stripped by sanitizeMermaidDomTree.
    const doc = domino.createWindow(
        '<svg id="mdw-diagram-0" xmlns="http://www.w3.org/2000/svg">' +
        '<g data-mdw-callout="true" data-export-foo="1" data-exclude-from-markdown="true" data-safe="ok">' +
        '<defs><g id="cycle-a"><use href="#cycle-b"/></g><g id="cycle-b"><use href="#cycle-a"/></g></defs>' +
        '<use href="#cycle-a"/>' +
        '</g></svg>'
    ).document;
    const svg = doc.querySelector('svg');
    const prevNode = global.Node;
    global.Node = doc.defaultView.Node;
    try {
        sanitizeMermaidDomTree(svg, { scopeSelector: '#mdw-diagram-0' });
    } finally {
        global.Node = prevNode;
    }
    const group = svg.querySelector('g');
    assert.equal(group.getAttribute('data-mdw-callout'), null);
    assert.equal(group.getAttribute('data-export-foo'), null);
    assert.equal(group.getAttribute('data-exclude-from-markdown'), null);
    assert.equal(group.getAttribute('data-safe'), 'ok');
    assert.equal(svg.querySelectorAll('use').length, 0, 'cyclic <use> references must be removed');
});

test('Quarto callout header parser enforces strict attribute allowlists and bounds', () => {
    const valid = fencedDescriptor('::: {#imp-demo .callout-important .extra-cls title="重要" collapse="true" icon="false" appearance="minimal"}');
    assert.ok(valid);
    assert.equal(valid.dialect, 'quarto');
    assert.equal(valid.variant(valid.current), 'important');
    assert.equal(valid.title, '重要');

    // Reject arbitrary values in collapse / icon / appearance.
    assert.equal(fencedDescriptor('::: {.callout-note collapse="BNSEC_PAYLOAD"}'), null);
    assert.equal(fencedDescriptor('::: {.callout-note icon="custom-payload"}'), null);
    assert.equal(fencedDescriptor('::: {.callout-note appearance="custom"}'), null);

    // Reject invalid #id / .class tokens, too many attributes, and overly long headers.
    assert.equal(fencedDescriptor('::: {#bad/id .callout-note}'), null);
    assert.equal(fencedDescriptor(`::: {.callout-note .${'a'.repeat(65)}}`), null);
    assert.equal(fencedDescriptor(`::: {.callout-note ${Array.from({ length: 16 }, (_, i) => `.c${i}`).join(' ')}}`), null);
    assert.equal(fencedDescriptor(`::: {.callout-note title="${'x'.repeat(513)}"}`), null);
    assert.equal(fencedDescriptor(`::: {.callout-note ${' '.repeat(1025)}}`), null);
});

test('MarkdownDocument mathBlock.start stays linear on repeated paragraphs and still parses valid $$ blocks', () => {
    const repeated = 'p\n$$a\n\n'.repeat(2000);
    const doc = {
        getText: () => repeated,
        uri: { fsPath: '/workspace/doc.md', path: '/workspace/doc.md', scheme: 'file', authority: '' },
    };
    const start = process.hrtime.bigint();
    const html = new MarkdownDocument(doc).toHtml();
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(html.length > 0);
    assert.ok(elapsedMs < 1000, `repeated math-like paragraphs took ${elapsedMs.toFixed(1)}ms`);

    // Valid math block preceded by a non-matching $$ line in the same paragraph still parses.
    const validAfterPrefix = {
        getText: () => 'intro\n$$\nx + y\n$$\n',
        uri: { fsPath: '/workspace/doc.md', path: '/workspace/doc.md', scheme: 'file', authority: '' },
    };
    const validHtml = new MarkdownDocument(validAfterPrefix).toHtml();
    assert.match(validHtml, /data-mdw-math-delimiter="\$\$"/);
    assert.match(validHtml, /x \+ y/);
});

test('sanitizedNativeEnv uses an allowlist that excludes secrets and runtime injection variables', () => {
    const env = sanitizedNativeEnv(undefined, {
        PATH: '/usr/bin:/bin',
        HOME: '/Users/tester',
        LANG: 'en_US.UTF-8',
        LC_ALL: 'en_US.UTF-8',
        TMPDIR: '/tmp',
        BOB_API_KEY: 'secret-api-key',
        AWS_SECRET_ACCESS_KEY: 'aws-secret',
        GITHUB_TOKEN: 'ghp_secret',
        NODE_PATH: '/tmp/evil-node',
        PYTHONHOME: '/tmp/evil-python',
        ZDOTDIR: '/tmp/evil-zsh',
        SHELLOPTS: 'xtrace',
        JAVA_TOOL_OPTIONS: '-javaagent:/tmp/evil.jar',
        GIO_EXTRA_MODULES: '/tmp/evil-gio',
        QT_PLUGIN_PATH: '/tmp/evil-qt',
        LD_PRELOAD: '/tmp/evil.so',
        DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
    });

    assert.equal(env.PATH, '/usr/bin:/bin');
    assert.equal(env.HOME, '/Users/tester');
    assert.equal(env.LANG, 'en_US.UTF-8');
    assert.equal(env.LC_ALL, 'en_US.UTF-8');
    assert.equal(env.TMPDIR, '/tmp');

    for (const forbidden of [
        'BOB_API_KEY',
        'AWS_SECRET_ACCESS_KEY',
        'GITHUB_TOKEN',
        'NODE_PATH',
        'PYTHONHOME',
        'ZDOTDIR',
        'SHELLOPTS',
        'JAVA_TOOL_OPTIONS',
        'GIO_EXTRA_MODULES',
        'QT_PLUGIN_PATH',
        'LD_PRELOAD',
        'DYLD_INSERT_LIBRARIES',
    ]) {
        assert.equal(Object.prototype.hasOwnProperty.call(env, forbidden), false, `${forbidden} must not be forwarded`);
    }
});

test('MarkdownConverter live link conversion rejects protocol-relative, BiDi/C1, tel:, and authority-less http: URLs', async () => {
    const { MarkdownConverter } = await importMediaModule('media/modules/MarkdownConverter.js');
    const { DOMUtils } = await importMediaModule('media/modules/DOMUtils.js');

    const badUrls = [
        '//evil.example/path',
        'tel:+1234567890',
        'http:evil.example',
        'javascript:alert(1)',
        '\u202ejavascript:alert(1)',
        '\u0085javascript:alert(1)',
    ];
    for (const url of badUrls) {
        const win = domino.createWindow(`<div id="editor"><p>[label](${url})</p></div>`, 'https://example.test/');
        const doc = win.document;
        const editor = doc.getElementById('editor');
        const textNode = editor.querySelector('p').firstChild;
        let activeRange = {
            startContainer: textNode,
            startOffset: textNode.textContent.length,
            endContainer: textNode,
            endOffset: textNode.textContent.length,
            collapsed: true,
            commonAncestorContainer: textNode,
        };
        const selection = {
            get rangeCount() { return activeRange ? 1 : 0; },
            getRangeAt: () => activeRange,
            removeAllRanges: () => { activeRange = null; },
            addRange: (r) => { activeRange = r; },
        };
        const prev = { window: global.window, document: global.document, Node: global.Node, NodeFilter: global.NodeFilter };
        Object.assign(global, { window: { getSelection: () => selection }, document: doc, Node: win.Node, NodeFilter: win.NodeFilter });
        try {
            const converter = new MarkdownConverter(editor, new DOMUtils(editor));
            const converted = converter.convertMarkdownSyntax(() => {}, { insertedText: ')' });
            assert.equal(converted, false, `must reject unsafe live link URL: ${JSON.stringify(url)}`);
            assert.ok(!editor.querySelector('a'), `must not insert anchor for ${JSON.stringify(url)}`);
        } finally {
            Object.assign(global, prev);
        }
    }
});

test('Assets resolveWindowsSystemRoot rejects bare drive root and manifest verification handles __proto__ safely', async (t) => {
    assert.equal(resolveWindowsSystemRoot('C:\\'), 'C:\\Windows');
    assert.equal(resolveWindowsSystemRoot('C:'), 'C:\\Windows');
    assert.equal(resolveWindowsSystemRoot('D:\\WinNT\\'), 'D:\\WinNT');

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-assets-proto-'));
    t.after(() => fs.rm(tempDir, { recursive: true, force: true }));
    await fs.writeFile(path.join(tempDir, 'helper.bin'), 'hello');
    await writeRuntimeManifest(tempDir);

    assert.equal(await verifyRuntimeManifest(tempDir, ['helper.bin']), true);

    const manifestPath = path.join(tempDir, 'manifest.sha256.json');
    const parsed = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    // Add an own "__proto__" property in JSON to confirm null-prototype maps do not ignore it.
    const poisonedJson = JSON.stringify({
        ...parsed,
        files: { ...parsed.files },
    }).replace('"files":{', '"files":{"__proto__":"0000000000000000000000000000000000000000000000000000000000000000",');
    await fs.writeFile(manifestPath, poisonedJson);
    const verified = await verifyRuntimeManifest(tempDir, ['helper.bin']);
    assert.equal(verified, false, 'unexpected __proto__ manifest entry must fail verification');
});

test('Assets uses in-memory session manifest digest fallback when SecretStorage throws', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-assets-keyring-'));
    t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

    const platform = process.platform;
    const key = `${platform}-${process.arch}`;
    const captureVersion = platform === 'darwin' ? 5 : platform === 'win32' ? 3 : 1;
    const runtimeId = `b5454-${captureVersion}-${key}`;
    const runtimeDir = path.join(tempDir, 'runtime', runtimeId);
    const executableRel = platform === 'darwin'
        ? 'recognize'
        : platform === 'win32'
            ? 'Release/whisper-cli.exe'
            : `whisper-bin-ubuntu-${process.arch}/whisper-cli`;
    const captureRel = platform === 'win32' ? 'capture.exe' : 'capture';

    await fs.mkdir(path.dirname(path.join(runtimeDir, executableRel)), { recursive: true });
    await fs.writeFile(path.join(runtimeDir, executableRel), 'exec');
    if (platform !== 'linux') {
        await fs.writeFile(path.join(runtimeDir, captureRel), 'cap');
    }
    await writeRuntimeManifest(runtimeDir);
    const rawManifest = await fs.readFile(path.join(runtimeDir, 'manifest.sha256.json'), 'utf8');
    const manifestHash = createHash('sha256').update(rawManifest).digest('hex');

    const failingStore = {
        async get() { throw new Error('keyring unavailable'); },
        async store() { throw new Error('keyring unavailable'); },
    };
    const assets = new Assets(tempDir, tempDir, failingStore);
    assets.sessionManifestHashes.set(`manulDown.transcription.runtimeManifest.${runtimeId}`, manifestHash);

    if (platform !== 'linux') {
        const runtime = await assets.runtime(new AbortController().signal, () => {});
        assert.equal(runtime.executable, path.join(runtimeDir, executableRel));
        assert.equal(runtime.capture, path.join(runtimeDir, captureRel));
    }
});

test('SessionStore and scanWorkspaceTranscripts ignore symlinks via O_NOFOLLOW', async (t) => {
    if (process.platform === 'win32') {
        t.skip('Creating symlinks requires elevated privileges on Windows');
        return;
    }
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-sessions-nofollow-'));
    t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

    const storageDir = path.join(tempDir, 'storage');
    const outsideDir = path.join(tempDir, 'outside');
    const workspaceDir = path.join(tempDir, 'workspace');
    const docKey = '/workspace/doc.md';
    const sessionId = '11111111-1111-4111-8111-111111111111';
    const store = new SessionStore(storageDir);
    const bucketDir = store.directory(docKey);
    await fs.mkdir(bucketDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.mkdir(workspaceDir, { recursive: true });

    const outsideJson = path.join(outsideDir, `${sessionId}.json`);
    await fs.writeFile(outsideJson, JSON.stringify({
        id: sessionId,
        document: docKey,
        created: Date.now(),
        source: 'mic',
        entries: [{ start: 0, end: 1000, text: 'secret', channel: 'mic' }],
    }));
    await fs.symlink(outsideJson, path.join(bucketDir, `${sessionId}.json`));

    const sessions = await store.history(docKey);
    assert.deepEqual(sessions, [], 'SessionStore must skip symlinked session JSON files');

    const outsideMd = path.join(outsideDir, 'secret.md');
    await fs.writeFile(outsideMd, '---\nmanuldown_transcript: 1\nid: x\ncreated: 2026-01-01T00:00:00Z\nsource: mic\n---\n\n[00:00] secret\n');
    await fs.symlink(outsideMd, path.join(workspaceDir, 'leak.md'));
    const scanned = await scanWorkspaceTranscripts(workspaceDir);
    assert.deepEqual(scanned, [], 'scanWorkspaceTranscripts must skip symlinked Markdown files');
});

test('PDF export and preview HTML enforce script-src-attr none and normalized layout paper', async () => {
    const mediaRoot = path.join(__dirname, '..', 'media');
    const pdfPage = await buildPdfPage(
        mediaRoot,
        '<p>Hello</p>',
        'Doc',
        { paper: 'NotARealPaper', orientation: 'portrait', margins: 'normal', scale: 1 }
    );
    assert.match(pdfPage, /script-src-attr 'none'/);
    assert.match(pdfPage, /worker-src 'none'/);
    assert.match(pdfPage, /@page\s*\{\s*size:\s*A4\s+portrait;/);

    const [{ getPdfPreviewHtml }] = loadWithVscodeMock(['../out/export/PdfPreviewHtml'], {
        Uri: { joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }) },
    });
    const previewHtml = getPdfPreviewHtml(
        {
            cspSource: 'vscode-webview://test',
            asWebviewUri: uri => ({ toString: () => `vscode-webview://test${uri.fsPath}` }),
        },
        { fsPath: path.join(__dirname, '..') }
    );
    assert.match(previewHtml, /script-src-attr 'none'/);
    assert.match(previewHtml, /worker-src blob:/);
});

test('loadPrintPage refuses default context when requireIsolatedContext is true and aborts promptly', async () => {
    const closedTargets = [];
    const disposedContexts = [];

    const noContextCdp = {
        async send(method) {
            if (method === 'Target.createBrowserContext') {
                throw new Error('unsupported');
            }
            return {};
        },
        on() { return () => {}; },
    };
    await assert.rejects(
        () => loadPrintPage(noContextCdp, '<html></html>', { requireIsolatedContext: true }),
        /unsupported/i
    );

    const controller = new AbortController();
    const hangingCdp = {
        async send(method, params) {
            if (method === 'Target.createBrowserContext') return { browserContextId: 'ctx-1' };
            if (method === 'Target.createTarget') return { targetId: 'tgt-1' };
            if (method === 'Target.attachToTarget') return { sessionId: 'sess-1' };
            if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame-1' } } };
            if (method === 'Runtime.evaluate') {
                // Simulate a page whose manulPdfReady never settles unless closed.
                return new Promise(() => {});
            }
            if (method === 'Target.closeTarget') {
                closedTargets.push(params.targetId);
                return {};
            }
            if (method === 'Target.disposeBrowserContext') {
                disposedContexts.push(params.browserContextId);
                return {};
            }
            return {};
        },
        on() { return () => {}; },
    };

    const pagePromise = loadPrintPage(hangingCdp, '<html></html>', {
        signal: controller.signal,
        requireIsolatedContext: true,
    });
    setTimeout(() => controller.abort(new Error('cancelled')), 20);
    await assert.rejects(() => pagePromise, /cancelled/);
    assert.deepEqual(closedTargets, ['tgt-1']);
    assert.deepEqual(disposedContexts, ['ctx-1']);
});

test('WebviewMessageRouter resolveImageSrc ignores messages from disposed or non-current panels', async () => {
    const [{ routeWebviewMessage }] = loadWithVscodeMock(['../out/editor/WebviewMessageRouter'], {
        workspace: { getWorkspaceFolder: () => null },
        window: {},
    });
    let resolvedCalls = 0;
    let postedMessages = 0;
    const baseCtx = {
        isEditorDisposed: () => false,
        isCurrentPanel: () => false,
        resolveImageSrcForWebview: async () => {
            resolvedCalls++;
            return 'data:image/png;base64,AA==';
        },
        postMessage: async () => {
            postedMessages++;
            return true;
        },
        getDocument: () => ({ uri: { scheme: 'file', fsPath: '/workspace/a.md', path: '/workspace/a.md', authority: '' } }),
    };

    await routeWebviewMessage({ type: 'resolveImageSrc', requestId: 'r1', src: './a.png' }, baseCtx);
    assert.equal(resolvedCalls, 0);
    assert.equal(postedMessages, 0);

    await routeWebviewMessage(
        { type: 'resolveImageSrc', requestId: 'r2', src: './a.png' },
        { ...baseCtx, isEditorDisposed: () => true, isCurrentPanel: () => true }
    );
    assert.equal(resolvedCalls, 0);
    assert.equal(postedMessages, 0);
});

test('editor.js drops unsafe HTML tags with content and foreign namespace elements', async () => {
    const source = await fs.readFile(path.join(__dirname, '..', 'media', 'editor.js'), 'utf8');
    for (const tag of ['noscript', 'template', 'svg', 'math', 'textarea', 'title', 'head', 'form', 'button', 'select', 'option', 'audio', 'video', 'canvas', 'xmp', 'noembed', 'noframes']) {
        assert.ok(source.includes(`'${tag}'`), `editor.js DROP_WITH_CONTENT_TAGS must include ${tag}`);
    }
    assert.match(source, /element\.namespaceURI\s*&&\s*element\.namespaceURI\s*!==\s*'http:\/\/www\.w3\.org\/1999\/xhtml'/);
});
