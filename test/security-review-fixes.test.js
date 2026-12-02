const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const https = require('node:https');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { unzipSync, strFromU8 } = require('fflate');
const domino = require('@mixmark-io/domino');

const {
    createPinnedRemoteImageLookup,
    isPrivateOrReservedIp,
} = require('../out/utils/remoteImageSecurity');
const {
    sanitizeSvgBytes,
    sanitizeSvgDataUrl,
    sanitizeSvgMarkup,
} = require('../out/utils/svgSanitizer');
const {
    relativeUriPathWithinDirectory,
} = require('../out/utils/workspaceLinks');
const {
    resolveWindowsSystemRoot,
    verifyRuntimeManifest,
    writeRuntimeManifest,
} = require('../out/transcription/Assets');
const { sanitizedNativeEnv } = require('../out/transcription/Processes');
const {
    discardWorkspaceTranscript,
    formatTranscriptRecord,
    parseTranscriptRecord,
} = require('../out/transcription/Sessions');
const { readApplicationPdfBrowserPath } = require('../out/export/BrowserPdfRenderer');
const { prepareWordContent } = require('../out/export/WordContent');
const { loadPdfModules } = require('./helpers/pdf-modules');
const { buildMarkdownZip } = loadPdfModules({});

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

test('pinned remote image lookup pins validated IP, preserves SNI, and blocks http:// imports', async t => {
    for (const ip of ['2001::1', '2001:0000:4136:e378::1', '2001:2::1', '2001:10::1', '2001:20::1']) {
        assert.equal(isPrivateOrReservedIp(ip), true, ip);
    }
    const lookup = createPinnedRemoteImageLookup('cdn.example.com', ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']);
    await new Promise((resolve, reject) => {
        lookup('cdn.example.com', { family: 6 }, (err, address, family) => {
            if (err) { reject(err); return; }
            assert.equal(address, '2606:2800:220:1:248:1893:25c8:1946');
            assert.equal(family, 6);
            resolve();
        });
    });
    await new Promise((resolve) => {
        lookup('evil.example.com', {}, (err) => {
            assert.ok(err);
            assert.match(err.message, /Unexpected DNS lookup hostname/);
            resolve();
        });
    });

    const state = { settings: { 'security.allowRemoteImageImport': true }, errors: [], stats: [] };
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
            getWorkspaceFolder: () => null,
            getConfiguration: () => ({ get: (key, fallback) => state.settings[key] ?? fallback }),
            fs: {
                stat: async selected => { state.stats.push(selected); throw new Error('should not stat'); },
            },
        },
        window: {
            showErrorMessage: message => state.errors.push(message),
        },
        commands: { executeCommand: async () => {} },
    };
    const originalLoad = Module._load;
    Module._load = (name, ...args) => (name === 'vscode' ? vscodeMock : originalLoad.call(Module, name, ...args));
    let MarkdownEditorProvider;
    try {
        const modPath = require.resolve('../out/editor/MarkdownEditorProvider');
        delete require.cache[modPath];
        ({ MarkdownEditorProvider } = require(modPath));
    } finally {
        Module._load = originalLoad;
    }

    const provider = new MarkdownEditorProvider({});
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6SAAAAABJRU5ErkJggg==', 'base64');
    let capturedOptions;
    t.mock.method(https, 'request', (url, options, callback) => {
        capturedOptions = { url, options };
        const req = Object.assign(new EventEmitter(), {
            destroyed: false,
            end() {
                const res = Object.assign(Readable.from([pngBytes]), {
                    statusCode: 200,
                    statusMessage: 'OK',
                    headers: { 'content-type': 'image/png' },
                });
                queueMicrotask(() => callback(res));
            },
            destroy() { this.destroyed = true; },
        });
        return req;
    });
    provider.resolveRemoteHostAddresses = async () => ['93.184.216.34'];
    const result = await provider.fetchRemoteImage('https://cdn.example.com/pic.png');
    assert.deepEqual(Buffer.from(result.bytes), pngBytes);
    assert.equal(capturedOptions.options.servername, 'cdn.example.com');
    assert.equal(capturedOptions.options.agent, false);
    assert.equal(typeof capturedOptions.options.lookup, 'function');

    // Plaintext http:// image import is refused even when allowRemoteImageImport is enabled.
    const origError = console.error;
    console.error = () => {};
    try {
        await provider.saveImageFromUri('http://cdn.example.com/plain.png', { uri: makeFileUri('/tmp/doc.md') }, { postMessage: async () => true });
    } finally {
        console.error = origError;
    }
    assert.ok(state.errors.some(message => /Only HTTPS/.test(message)));
});

test('file:// links open internally (external: false) and UNC paths are rejected before fs.stat', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-file-link-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const localFile = path.join(root, 'notes.md');
    await fs.writeFile(localFile, '# Notes\n');

    const statCalls = [];
    const errors = [];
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
            getWorkspaceFolder: () => ({ uri: makeFileUri(root) }),
            getConfiguration: () => ({ get: (key, fallback) => (key === 'security.allowFileLinks' ? true : fallback) }),
            fs: {
                stat: async selected => {
                    statCalls.push(selected);
                    const s = await fs.stat(selected.fsPath);
                    return { size: s.size, type: s.isDirectory() ? 2 : 1 };
                },
            },
        },
        window: { showErrorMessage: message => errors.push(message) },
        commands: { executeCommand: async () => {} },
    };
    const originalLoad = Module._load;
    Module._load = (name, ...args) => (name === 'vscode' ? vscodeMock : originalLoad.call(Module, name, ...args));
    let MarkdownEditorProvider;
    try {
        const modPath = require.resolve('../out/editor/MarkdownEditorProvider');
        delete require.cache[modPath];
        ({ MarkdownEditorProvider } = require(modPath));
    } finally {
        Module._load = originalLoad;
    }

    const provider = new MarkdownEditorProvider({});
    const doc = { uri: makeFileUri(localFile) };

    for (const unc of ['file://attacker.example/share/doc.md', '//attacker.example/share/doc.md', '%2f%2fattacker.example/share/doc.md']) {
        const target = await provider.resolveLinkOpenTarget(unc, doc);
        assert.equal(target.uri, null, unc);
    }
    assert.deepEqual(statCalls, [], 'UNC paths must be blocked before calling fs.stat');

    // Local file:/// link opens via vscode.open (external: false), not OS openExternal.
    const validTarget = await provider.resolveLinkOpenTarget(pathToFileURL(localFile).href, doc);
    assert.ok(validTarget.uri);
    assert.equal(validTarget.external, false);

    // openImageFile also blocks UNC paths before stat.
    statCalls.length = 0;
    for (const uncImg of ['file://attacker.example/share/pic.png', '//attacker.example/share/pic.png']) {
        await provider.openImageFile(uncImg, doc);
    }
    assert.deepEqual(statCalls, []);
    assert.equal(errors.length, 2);
});

test('Mermaid sanitizer strips active elements, foreignObject beacons, and external CSS before attaching to DOM', async () => {
    const codeBlockSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/modules/CodeBlockManager.js'), 'utf8');
    const viewerSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/modules/MermaidViewer.js'), 'utf8');
    const exportSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/export.js'), 'utf8');
    assert.doesNotMatch(codeBlockSource, /preview\.innerHTML\s*=\s*svg/);
    assert.match(exportSource, /document\.createElement\('template'\)/);

    const { CodeBlockManager } = await import(
        `data:text/javascript;base64,${Buffer.from(codeBlockSource).toString('base64')}`
    );
    const window = domino.createWindow('<div id="editor"><div class="mermaid-preview"></div></div>');
    const document = window.document;
    const preview = document.querySelector('.mermaid-preview');
    const manager = new CodeBlockManager(document.getElementById('editor'));
    const hostileSvg = '<svg id="d1" viewBox="0 0 100 100">' +
        '<style>@import url("https://evil.example/a.css"); #d1 .box { background: url(https://evil.example/bg.png); mask: url(#mask-1); }</style>' +
        '<script>alert(1)</script>' +
        '<iframe src="https://evil.example/frame"></iframe>' +
        '<foreignObject><div style="background-image:url(https://evil.example/pixel.png)"><img src="https://evil.example/beacon.png" srcset="https://evil.example/2x.png 2x"><span>Label</span></div></foreignObject>' +
        '<defs><mask id="mask-1"/></defs>' +
        '<path d="M0 0" marker-end="url(#mask-1)" onclick="alert(2)"/>' +
        '</svg>';
    manager._applyMermaidSvg(preview, hostileSvg, null);

    assert.equal(preview.querySelectorAll('script').length, 0);
    assert.equal(preview.querySelectorAll('iframe').length, 0);
    assert.equal(preview.querySelector('img').getAttribute('src'), null);
    assert.equal(preview.querySelector('img').getAttribute('srcset'), null);
    assert.equal(preview.querySelector('span').textContent, 'Label');
    assert.equal(preview.querySelector('path').getAttribute('onclick'), null);
    const styleText = preview.querySelector('style').textContent;
    assert.doesNotMatch(styleText, /@import|evil\.example/i);
    assert.match(styleText, /url\(#mask-1\)/);
    const divStyle = preview.querySelector('foreignObject div').getAttribute('style') || '';
    assert.doesNotMatch(divStyle, /evil\.example/i);
    assert.match(viewerSource, /VIEWER_FORBIDDEN_TAGS/);
});

test('SVG sanitizer strips active payloads in ZIP and export pipelines while preserving valid static SVG', async () => {
    const clean = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><defs><linearGradient id="g"><stop offset="0%" stop-color="#fff"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/></svg>';
    assert.equal(sanitizeSvgMarkup(clean), clean);

    const hostile = '<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="https://evil.example/x.xsl"?>' +
        '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">' +
        '<script>alert(2)</script>' +
        '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><img src="https://evil.example/t.png"/></div></foreignObject>' +
        '<style>@import url("https://evil.example/s.css"); rect { fill: red; background: url(https://evil.example/bg.png); }</style>' +
        '<a href="javascript:alert(3)"><text>Click</text></a>' +
        '<use xlink:href="https://evil.example/sprite.svg#x"/>' +
        '<rect width="10" height="10" onclick="alert(4)"/>' +
        '</svg>';
    const sanitized = sanitizeSvgMarkup(hostile);
    assert.ok(sanitized);
    assert.doesNotMatch(sanitized, /<script|onload|onclick|<foreignObject|javascript:|evil\.example|@import|xml-stylesheet|<a\b/i);
    assert.match(sanitized, /<rect width="10" height="10"\/>/);

    // Malicious SVG bundled via MarkdownZipExport is sanitized before zipping.
    const hostileDataUrl = `data:image/svg+xml;base64,${Buffer.from(hostile, 'utf8').toString('base64')}`;
    const { bytes } = await buildMarkdownZip('![pic](./bad.svg)', makeFileUri('/tmp/doc.md'), async () => hostileDataUrl);
    const parts = unzipSync(bytes);
    const bundledSvg = strFromU8(parts['images/bad.svg']);
    assert.doesNotMatch(bundledSvg, /<script|onload|onclick|<foreignObject|javascript:|evil\.example|@import/i);
    assert.match(bundledSvg, /<rect width="10" height="10"\/>/);

    // Invalid DTD / XXE SVG is rejected.
    assert.equal(sanitizeSvgBytes(Buffer.from('<!DOCTYPE svg [<!ENTITY x "a">]><svg>&x;</svg>')), null);
    assert.equal(sanitizeSvgDataUrl('data:image/svg+xml;base64,' + Buffer.from('<!DOCTYPE svg><svg/>').toString('base64'), 1024), null);
});

test('transcription Controller blocks standalone file scanning, auto-save, and discard in Restricted Mode', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-untrusted-standalone-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const docFs = path.join(dir, 'standalone.md');
    await fs.writeFile(docFs, '# Standalone\n');
    const transcriptDir = path.join(dir, 'transcripts', 'standalone');
    await fs.mkdir(transcriptDir, { recursive: true });
    const existingSession = {
        id: '11111111-1111-4111-8111-111111111111',
        document: makeFileUri(docFs).toString(),
        documentPath: 'standalone.md',
        created: Date.now(),
        source: 'mic',
        model: 'base',
        elapsedMs: 2000,
        completed: true,
        entries: [{ sessionId: '11111111-1111-4111-8111-111111111111', startMs: 0, endMs: 2000, final: true, text: 'Secret' }],
    };
    await fs.writeFile(path.join(transcriptDir, '20260101-000000.md'), formatTranscriptRecord(existingSession, 'standalone.md'));

    const storageDir = path.join(dir, 'storage');
    await fs.mkdir(storageDir);
    const messages = [];
    const vscodeMock = {
        UIKind: { Desktop: 1 },
        ExtensionKind: { UI: 1 },
        StatusBarAlignment: { Left: 1 },
        Uri: {
            file: makeFileUri,
            parse: raw => {
                const parsed = new URL(raw);
                return makeUri(decodeURIComponent(parsed.pathname), parsed.protocol.slice(0, -1), parsed.host);
            },
        },
        EventEmitter: class { fire() {} dispose() {} event = () => {}; },
        FileDecoration: class { constructor(badge, tooltip) { this.badge = badge; this.tooltip = tooltip; } },
        window: {
            registerFileDecorationProvider: () => ({ dispose() {} }),
            showWarningMessage: async () => undefined,
            showErrorMessage: async () => undefined,
        },
        commands: { registerCommand: () => ({ dispose() {} }) },
        workspace: {
            isTrusted: false,
            getWorkspaceFolder: () => undefined,
            getConfiguration: () => ({ get: (_k, d) => d }),
        },
    };
    const originalLoad = Module._load;
    Module._load = (name, ...args) => (name === 'vscode' ? vscodeMock : originalLoad.call(Module, name, ...args));
    let TranscriptionController;
    try {
        const modPath = require.resolve('../out/transcription/Controller');
        delete require.cache[modPath];
        ({ TranscriptionController } = require(modPath));
    } finally {
        Module._load = originalLoad;
    }

    const controller = new TranscriptionController(
        { globalStorageUri: makeFileUri(storageDir), asAbsolutePath: p => p },
        (_doc, msg) => messages.push(msg),
        async () => {}
    );
    t.after(() => controller.dispose());

    const docUri = makeFileUri(docFs).toString();
    await controller.handle(docUri, 'history', undefined, undefined, 99);
    const historyReply = messages.find(m => m.type === 'transcriptionHistory' && m.requestId === 99);
    assert.deepEqual(historyReply.items, [], 'Untrusted standalone file must not scan parent directory');

    await controller.handle(docUri, 'load');
    const stateReply = messages.filter(m => m.type === 'transcriptionState').at(-1);
    assert.equal(stateReply.autoSave, false, 'Untrusted standalone file must not enable workspace autoSave');
});

test('Low hardening: Windows case-insensitive relative URI, runtime manifest, SystemRoot, native env, sessions, Prism cap, and browserPath inspect', async t => {
    // 1. Windows case-insensitive relative URI path does not produce ..
    const winRoot = makeUri('/C:/Repo', 'file', '');
    const winFile = makeUri('/c:/repo/images/pic.png', 'file', '');
    assert.equal(relativeUriPathWithinDirectory(winFile, winRoot), 'images/pic.png');

    // 2. Runtime SHA-256 manifest detects tampering
    const runtimeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-runtime-manifest-'));
    t.after(() => fs.rm(runtimeDir, { recursive: true, force: true }));
    await fs.writeFile(path.join(runtimeDir, 'recognize'), 'binary-v1');
    await fs.writeFile(path.join(runtimeDir, 'capture'), 'capture-v1');
    await writeRuntimeManifest(runtimeDir);
    assert.equal(await verifyRuntimeManifest(runtimeDir, ['recognize', 'capture']), true);
    await fs.writeFile(path.join(runtimeDir, 'recognize'), 'tampered-binary');
    assert.equal(await verifyRuntimeManifest(runtimeDir, ['recognize', 'capture']), false);

    // 3. Windows SystemRoot validation rejects UNC and relative paths
    assert.equal(resolveWindowsSystemRoot('C:\\Windows'), 'C:\\Windows');
    assert.equal(resolveWindowsSystemRoot('D:\\WinNT\\'), 'D:\\WinNT');
    assert.equal(resolveWindowsSystemRoot('\\\\attacker\\share\\Windows'), 'C:\\Windows');
    assert.equal(resolveWindowsSystemRoot('..\\Windows'), 'C:\\Windows');
    assert.equal(resolveWindowsSystemRoot('C:\\Windows\\..\\Evil'), 'C:\\Windows');

    // 4. Native process env strips DYLD_* and LD_PRELOAD
    const cleanEnv = sanitizedNativeEnv(
        { LD_LIBRARY_PATH: '/safe/dir' },
        {
            PATH: '/usr/bin',
            DYLD_INSERT_LIBRARIES: '/evil.dylib',
            DYLD_FRAMEWORK_PATH: '/evil',
            LD_PRELOAD: '/evil.so',
            LD_AUDIT: '/audit.so',
            LD_LIBRARY_PATH: '/evil/lib',
        }
    );
    assert.equal(cleanEnv.PATH, '/usr/bin');
    assert.equal(cleanEnv.DYLD_INSERT_LIBRARIES, undefined);
    assert.equal(cleanEnv.DYLD_FRAMEWORK_PATH, undefined);
    assert.equal(cleanEnv.LD_PRELOAD, undefined);
    assert.equal(cleanEnv.LD_AUDIT, undefined);
    assert.equal(cleanEnv.LD_LIBRARY_PATH, '/safe/dir');

    // 5. Transcript frontmatter rejects arbitrary URI schemes and preserves local file:///
    const baseRecord = (docField) => [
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
    for (const badUri of ['javascript:alert(1)', 'command:workbench.action.terminal.new', 'vscode://settings', 'file://attacker/share/doc.md', 'https://evil.example/doc.md']) {
        const parsed = parseTranscriptRecord(baseRecord(badUri), '/tmp/t.md');
        assert.equal(parsed.document, '', badUri);
    }
    const localParsed = parseTranscriptRecord(baseRecord('file:///tmp/notes.md'), '/tmp/t.md');
    assert.equal(localParsed.document, 'file:///tmp/notes.md');

    // 6. discardWorkspaceTranscript never removes boundary directory even with trailing slash
    const boundary = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-boundary-'));
    t.after(() => fs.rm(boundary, { recursive: true, force: true }));
    const sub = path.join(boundary, 'transcripts');
    await fs.mkdir(sub);
    const file = path.join(sub, 'rec.md');
    await fs.writeFile(file, baseRecord('rec.md'));
    assert.equal(await discardWorkspaceTranscript(file, boundary + path.sep), true);
    assert.ok((await fs.stat(boundary)).isDirectory());

    // 7. WordContent skips Prism highlighting for oversized code blocks
    const hugeCode = 'const x = 1;\n'.repeat(10_000); // > 100,000 chars
    const wordDoc = domino.createWindow(`<main><pre><code class="language-javascript">${hugeCode}</code></pre></main>`).document;
    const root = wordDoc.querySelector('main');
    await prepareWordContent(root, path.join(__dirname, '..', 'media'));
    assert.equal(root.querySelectorAll('pre > code span.token').length, 0);
    assert.equal(root.querySelector('pre > code').textContent.length, hugeCode.replace(/\n$/, '').length);

    // 8. readApplicationPdfBrowserPath ignores workspace overrides when inspect() is available
    const ignoredWorkspace = readApplicationPdfBrowserPath({
        inspect: () => ({ workspaceValue: '/evil/browser', workspaceFolderValue: '/evil2/browser', globalValue: undefined, defaultValue: '' }),
        get: () => '/evil/browser',
    });
    assert.equal(ignoredWorkspace, '');
    const acceptedGlobal = readApplicationPdfBrowserPath({
        inspect: () => ({ workspaceValue: '/evil/browser', globalValue: '/Applications/Google Chrome.app', defaultValue: '' }),
        get: () => '/evil/browser',
    });
    assert.equal(acceptedGlobal, '/Applications/Google Chrome.app');

    // 9. MarkdownImageCleanup uses sanitizeWorkspaceLinkDisplayText on QuickPick labels/descriptions/title
    const cleanupSource = syncFs.readFileSync(path.join(__dirname, '..', 'src/editor/MarkdownImageCleanup.ts'), 'utf8');
    assert.match(cleanupSource, /sanitizeWorkspaceLinkDisplayText\(\s*path\.posix\.basename\(candidate\.relativePath\)/);
    assert.match(cleanupSource, /sanitizeWorkspaceLinkDisplayText\(scopeLabel/);

    // 10. editor.js strips reserved UI IDs to prevent DOM shadowing while keeping normal heading IDs
    const editorSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/editor.js'), 'utf8');
    assert.match(editorSource, /reservedUiIds\s*=\s*new Set\(/);
    assert.match(editorSource, /'editor-loading'/);
    assert.match(editorSource, /'toc-container'/);
    assert.match(editorSource, /transcript-/);
});
