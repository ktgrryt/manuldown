const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fileURLToPath, pathToFileURL } = require('node:url');
const domino = require('@mixmark-io/domino');

const {
    checkNativePathNoSymlinksWithinDirectory,
    isNativePathSymlinkToNetworkShare,
    isUriSecurelyWithinDirectory,
} = require('../out/utils/workspaceLinks');
const { parseDirectoryTemplate, sanitizeDocumentFolderName } = require('../out/utils/assetDirectory');
const { isPrivateOrReservedIp } = require('../out/utils/remoteImageSecurity');
const { imageMatchesMimeType } = require('../out/utils/importedImages');
const { parseMarkdownTocBlock } = require('../out/editor/MarkdownToc');
const { parseTableHeaderCommentLine } = require('../out/editor/TableHeaders');
const { fencedDescriptor } = require('../out/editor/CalloutFormats');
const { parseCallout } = require('../out/editor/Callouts');
const { prepareExportDocument } = require('../out/export/ExportDocument');
const { createZipArchive } = require('../out/export/ZipArchive');
const { sanitizedNativeEnv } = require('../out/utils/sanitizedEnv');
const { Assets } = require('../out/transcription/Assets');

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

test('isUriSecurelyWithinDirectory rejects workspace symlinks via lstat before calling fs.realpath', async (t) => {
    if (process.platform === 'win32') {
        t.skip('Creating symlinks requires elevated privileges on Windows');
        return;
    }
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-symlink-order-'));
    t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

    const workspaceDir = path.join(tempDir, 'workspace');
    const outsideDir = path.join(tempDir, 'outside');
    await fs.mkdir(workspaceDir);
    await fs.mkdir(outsideDir);
    const outsideFile = path.join(outsideDir, 'secret.md');
    await fs.writeFile(outsideFile, '# secret\n');
    const symlinkFile = path.join(workspaceDir, 'link.md');
    await fs.symlink(outsideFile, symlinkFile);

    assert.equal(await checkNativePathNoSymlinksWithinDirectory(symlinkFile, workspaceDir), 'symlink');

    const realpathCalls = [];
    t.mock.method(fs, 'realpath', async (...args) => {
        realpathCalls.push(args[0]);
        return args[0];
    });

    const allowed = await isUriSecurelyWithinDirectory(
        makeFileUri(symlinkFile),
        makeFileUri(workspaceDir)
    );
    assert.equal(allowed, false);
    assert.deepEqual(realpathCalls, [], 'fs.realpath must not be called for a symlinked path');
});

test('ReDoS-hardened TOC, table header, callout, and backlink snippet parsers stay fast on pathological input', () => {
    const spaces = ' '.repeat(8000);
    const start = process.hrtime.bigint();

    assert.equal(parseMarkdownTocBlock(`<!-- manuldown:toc ${spaces}x\n`), undefined);
    assert.equal(parseTableHeaderCommentLine(`<!-- manuldown:table ${spaces}x`), null);
    assert.equal(fencedDescriptor(`{% hint ${spaces}x`), null);

    const manyCallouts = `${':::note\n'.repeat(200)}\`code\`\n:::\n`;
    parseCallout(manyCallouts);

    const [{ formatBacklinkSnippet }] = loadWithVscodeMock(['../out/editor/Backlinks'], {});
    const longBrackets = `${'['.repeat(10000)} ${'<a '.repeat(5000)}[ok](target.md)`;
    const snippet = formatBacklinkSnippet(longBrackets);
    assert.ok(snippet.length <= 300);

    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(elapsedMs < 500, `Expected linear-time parsing (<500ms), took ${elapsedMs.toFixed(1)}ms`);
});

test('resolveRemoteExportImage caps concurrent remote image fetches', async () => {
    const vscodeMock = {
        FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
        Uri: { file: makeFileUri },
        workspace: {
            getConfiguration: () => ({ get: (key, fallback) => (key === 'security.allowRemoteImages' ? true : fallback) }),
            getWorkspaceFolder: () => undefined,
        },
        window: { showErrorMessage: () => Promise.resolve(undefined) },
    };
    const [{ MarkdownImageService }] = loadWithVscodeMock(
        ['../out/editor/MarkdownImageService'],
        vscodeMock
    );

    let active = 0;
    let maxActive = 0;
    const service = new MarkdownImageService({
        vscodeApi: vscodeMock,
        getBooleanSetting: (key, fallback) => (key === 'security.allowRemoteImages' ? true : fallback),
        getStringSetting: (_key, fallback) => fallback,
        fetchRemoteImage: async () => {
            active++;
            maxActive = Math.max(maxActive, active);
            try {
                await new Promise(resolve => setTimeout(resolve, 25));
                return { bytes: new Uint8Array(VALID_PNG), mimeType: 'image/png' };
            } finally {
                active--;
            }
        },
    });

    const urls = Array.from({ length: 10 }, (_, i) => `https://cdn.example.com/pic-${i}.png`);
    const results = await Promise.all(urls.map(url => service.resolveRemoteExportImage(url)));
    assert.equal(results.filter(r => r && r.startsWith('data:image/png;base64,')).length, 10);
    assert.ok(maxActive <= 4, `Expected <= 4 concurrent remote fetches, saw ${maxActive}`);
});

test('prepareExportDocument blocks reserved global heading IDs, clamps image height, and caps total embedded image budget', async () => {
    const doc = domino.createWindow(
        '<main><h1>mermaid</h1><h1>katex</h1><h1>Prism</h1><img src="tall.png" alt="tall|x9999999"></main>'
    ).document.querySelector('main');
    const dataUrl = `data:image/png;base64,${VALID_PNG.toString('base64')}`;
    await prepareExportDocument(doc, async () => dataUrl);

    const headingIds = Array.from(doc.querySelectorAll('h1')).map(h => h.id);
    assert.ok(!headingIds.includes('mermaid'));
    assert.ok(!headingIds.includes('katex'));
    assert.ok(!headingIds.includes('prism'));

    const img = doc.querySelector('img');
    assert.ok(img);
    assert.equal(Number(img.getAttribute('height')), 4096);

    // Total embedded image count cap (500) skips excess images safely.
    const manyImgsHtml = '<main>' + Array.from({ length: 505 }, (_, i) => `<img src="p${i}.png" alt="p${i}">`).join('') + '</main>';
    const manyDoc = domino.createWindow(manyImgsHtml).document.querySelector('main');
    const warnings = await prepareExportDocument(manyDoc, async () => dataUrl);
    assert.equal(manyDoc.querySelectorAll('img').length, 500);
    assert.ok(warnings.some(w => /export image limit/i.test(w)));
});

test('table alignment serialization ignores Object.prototype keys', () => {
    const vscodeMock = {
        Uri: { file: makeFileUri },
        workspace: { getWorkspaceFolder: () => undefined, getConfiguration: () => ({ get: (_k, f) => f }) },
    };
    const [{ MarkdownEditorProvider }] = loadWithVscodeMock(
        ['../out/editor/MarkdownEditorProvider'],
        vscodeMock
    );
    const provider = new MarkdownEditorProvider({});
    const document = { uri: makeFileUri('/workspace/doc.md'), getText: () => '' };
    const html = '<table><thead><tr><th align="toString">A</th><th align="constructor">B</th><th align="center">C</th></tr></thead><tbody><tr><td>1</td><td>2</td><td>3</td></tr></tbody></table>';
    const md = provider.htmlToMarkdown(html, document);
    assert.doesNotMatch(md, /native code|function/i);
    assert.match(md, /\|\s*---\s*\|\s*---\s*\|\s*:-:\s*\|/);
});

test('createZipArchive rejects traversal, absolute paths, drive letters, backslashes, NUL bytes, and duplicates', async () => {
    const unsafeNames = [
        '../escape.txt',
        'images/../../escape.txt',
        '/etc/passwd',
        'images\\pic.png',
        'C:evil.txt',
        'a\u0000b.txt',
        'images/./pic.png',
        'CON',
        'images/NUL.png',
    ];
    for (const name of unsafeNames) {
        await assert.rejects(
            createZipArchive([{ name, data: new Uint8Array(1) }]),
            /Unsafe ZIP entry name/,
            name
        );
    }
    await assert.rejects(
        createZipArchive([
            { name: 'Images/a.png', data: new Uint8Array(1) },
            { name: 'images/a.png', data: new Uint8Array(1) },
        ]),
        /Duplicate ZIP entry name/
    );
});

test('sanitizedNativeEnv strips Windows .NET AppDomain, OpenSSL, and bash function variables', () => {
    const cleaned = sanitizedNativeEnv(undefined, {
        PATH: '/usr/bin',
        APPDOMAIN_MANAGER_ASM: 'evil',
        APPDOMAIN_MANAGER_TYPE: 'Evil.Manager',
        DEVPATH: 'C:\\evil',
        CORECLR_ENABLE_PROFILING: '1',
        OPENSSL_CONF: '/tmp/evil.cnf',
        OPENSSL_MODULES: '/tmp/mods',
        OPENSSL_ENGINES: '/tmp/eng',
        'BASH_FUNC_foo%%': '() { evil; }',
    });
    assert.equal(cleaned.PATH, '/usr/bin');
    for (const key of [
        'APPDOMAIN_MANAGER_ASM',
        'APPDOMAIN_MANAGER_TYPE',
        'DEVPATH',
        'CORECLR_ENABLE_PROFILING',
        'OPENSSL_CONF',
        'OPENSSL_MODULES',
        'OPENSSL_ENGINES',
        'BASH_FUNC_foo%%',
    ]) {
        assert.equal(cleaned[key], undefined, `${key} should be stripped`);
    }
});

test('Assets.model rejects symlinked cached model files before streaming', async (t) => {
    if (process.platform === 'win32') {
        t.skip('Creating symlinks requires elevated privileges on Windows');
        return;
    }
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-model-symlink-'));
    t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

    const assets = new Assets(tempDir, tempDir);
    const modelPath = assets.modelPath('tiny');
    await fs.mkdir(path.dirname(modelPath), { recursive: true });
    const targetFile = path.join(tempDir, 'decoy.bin');
    await fs.writeFile(targetFile, 'decoy');
    await fs.symlink(targetFile, modelPath);

    await assert.rejects(
        assets.model('tiny', new AbortController().signal, () => {}),
        /Invalid tiny model/
    );
});

test('Webview reserved IDs, Mermaid sanitizer foreignObject/CSS/ID hardening, and CodeBlockManager Prism guards', async () => {
    const { isReservedEditorElementId } = await import(
        pathToFileURL(path.join(__dirname, '..', 'media/modules/MarkdownHeadingSlug.js')).href
    );
    for (const id of [
        'katex', 'mermaid', 'prism', 'pdfjslib', 'manuldownmermaidsanitizer',
        'manulpdfconfig', 'manulpdfready', 'link-workspace-suggestions',
        'insert-command-list', 'backlinks-panel', 'md-image-cleanup-title',
    ]) {
        assert.equal(isReservedEditorElementId(id), true, id);
    }
    assert.equal(isReservedEditorElementId('user-section-heading'), false);

    const { sanitizeMermaidCssText, sanitizeMermaidDomTree } = await import(
        pathToFileURL(path.join(__dirname, '..', 'media/modules/MermaidSanitizer.js')).href
    );
    assert.equal(sanitizeMermaidCssText('body { color: red; } </style><img src=x>'), '');
    assert.equal(sanitizeMermaidCssText('body { content: "\\3c/style>"; }'), '');

    const doc = domino.createWindow(
        '<div id="wrap"><svg id="mermaid"><foreignObject><style>body{display:none}</style><span id="katex">ok</span></foreignObject></svg></div>'
    ).document;
    const wrap = doc.getElementById('wrap');
    sanitizeMermaidDomTree(wrap);
    assert.equal(wrap.querySelectorAll('style').length, 0);
    assert.equal(wrap.querySelector('svg').getAttribute('id'), null);
    assert.equal(wrap.querySelector('span').getAttribute('id'), null);

    // CodeBlockManager Prism guards reject prototype keys and oversized blocks cleanly.
    const { CodeBlockManager } = await import(
        pathToFileURL(path.join(__dirname, '..', 'media/modules/CodeBlockManager.js')).href
    );
    const editorWin = domino.createWindow('<div id="editor"><pre><code class="language-constructor">x</code></pre></div>');
    editorWin.getSelection = () => ({ rangeCount: 0 });
    const editorDoc = editorWin.document;
    const manager = new CodeBlockManager(editorDoc.getElementById('editor'));
    assert.equal(manager._canSafelyHighlightWithPrism('a'.repeat(100_001)), false);
    assert.equal(manager._canSafelyHighlightWithPrism('a'.repeat(4097)), false);
    assert.equal(manager._canSafelyHighlightWithPrism('const x = 1;\n'), true);

    const prevPrism = global.Prism;
    const prevWindow = global.window;
    global.window = editorWin;
    global.Prism = {
        languages: { javascript: { keyword: /\bconst\b/ } },
        tokenize: () => { throw new Error('should not tokenize prototype key'); },
        Token: { stringify: () => '' },
        util: { encode: x => x },
    };
    try {
        manager.highlightSingleCodeBlock(editorDoc.querySelector('code'));
    } finally {
        global.Prism = prevPrism;
        if (prevWindow === undefined) {
            delete global.window;
        } else {
            global.window = prevWindow;
        }
    }

    // Transcription persist() warning sanitizes error text.
    const controllerSource = syncFs.readFileSync(
        path.join(__dirname, '..', 'src/transcription/Controller.ts'),
        'utf8'
    );
    assert.match(
        controllerSource,
        /sanitizeNotificationText\(error instanceof Error \? error\.message : String\(error\)\)/
    );
});

test('Marked inRawBlock bypass and convertImagePaths DOM/SVG sanitization are hardened', () => {
    const vscodeMock = {
        Uri: { file: makeFileUri },
        workspace: { getWorkspaceFolder: () => undefined, getConfiguration: () => ({ get: (_k, f) => f }) },
    };
    const [{ MarkdownDocument }] = loadWithVscodeMock(['../out/editor/MarkdownDocument'], vscodeMock);
    const mdDoc = new MarkdownDocument(
        { uri: makeFileUri('/workspace/doc.md'), getText: () => '' },
        { asWebviewUri: uri => uri }
    );

    // inRawBlock bypass via <kbd> or <title> must NOT emit raw <style> or <br> elements.
    const inRawPayload = '<kbd><style/x>body{display:none}</style><br/data-mdw-break-prefix=41></kbd>';
    const html = mdDoc.toHtml(inRawPayload);
    const dom = domino.createWindow(`<main>${html}</main>`).document.querySelector('main');
    assert.equal(dom.querySelectorAll('style').length, 0);
    assert.equal(dom.querySelectorAll('br').length, 0);

    // Inline data:image/svg+xml containing <script> is stripped/sanitized by convertImagePaths.
    const evilSvg = 'data:image/svg+xml,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect fill="red"/></svg>'
    );
    const svgHtml = mdDoc.toHtml(`![x](${evilSvg})`);
    assert.doesNotMatch(svgHtml, /<script/i);
    if (svgHtml.includes('data:image/svg+xml;base64,')) {
        const b64 = svgHtml.match(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/)[1];
        const decoded = Buffer.from(b64, 'base64').toString('utf8');
        assert.doesNotMatch(decoded, /<script/i);
    }

    // convertImagePaths parses <img> via Domino (not regex), stripping attacker data-md-path even with '>' in alt.
    const converted = mdDoc.convertImagePaths('<p><img/data-md-path="secret.png"/alt="a>b" src="pic.png"></p>');
    const imgEl = domino.createWindow(converted).document.querySelector('img');
    assert.ok(imgEl);
    assert.equal(imgEl.getAttribute('data-md-path'), 'pic.png');
    assert.equal(imgEl.getAttribute('alt'), 'a>b');
});

test('prepareExportDocument strips noscript/template mXSS, style, meta, and unknown elements', async () => {
    const hostile = [
        '<main>',
        '<p>Safe text</p>',
        '<noscript><img src="x" alt="</noscript><script>alert(1)</script>"></noscript>',
        '<template><img src="x" onerror="alert(1)"></template>',
        '<style>body { display: none; }</style>',
        '<meta http-equiv="refresh" content="0;url=https://evil.example">',
        '<iframe src="https://evil.example"></iframe>',
        '<custom-tag onclick="alert(1)">kept text</custom-tag>',
        '</main>',
    ].join('');
    const root = domino.createWindow(hostile).document.querySelector('main');
    await prepareExportDocument(root, async () => null);
    assert.equal(root.querySelectorAll('noscript, template, style, meta, iframe, script, custom-tag').length, 0);
    assert.match(root.textContent, /Safe text/);
    assert.match(root.textContent, /kept text/);
    assert.doesNotMatch(root.innerHTML, /onerror|onclick|http-equiv|evil\.example/i);
});

test('MarkdownHtmlConverter blocks attribute breakout, forged hex prefixes, newline injection, and backtick fence info', () => {
    const vscodeMock = {
        Uri: { file: makeFileUri },
        workspace: { getWorkspaceFolder: () => undefined, getConfiguration: () => ({ get: (_k, f) => f }) },
    };
    const [{ MarkdownEditorProvider }] = loadWithVscodeMock(
        ['../out/editor/MarkdownEditorProvider'],
        vscodeMock
    );
    const provider = new MarkdownEditorProvider({});
    const document = { uri: makeFileUri('/workspace/doc.md'), getText: () => '' };

    // Attribute breakout attempt with embedded <code> / <br data-mdw-break-prefix> inside title
    const attrBreakoutHtml = '<p><a href="https://example.com" title="<code> </code><br data-mdw-break-prefix=\'414243\'>">link</a></p>';
    const attrMd = provider.htmlToMarkdown(attrBreakoutHtml, document);
    assert.doesNotMatch(attrMd, /ABC/);
    assert.match(attrMd, /^\[link\]\(https:\/\/example\.com /);

    // Arbitrary hex bytes in data-mdw-break-prefix must not inject Markdown syntax
    const forgedBreakHtml = '<p>a<br data-mdw-break-prefix="0a2320494e4a454354">b</p>';
    const breakMd = provider.htmlToMarkdown(forgedBreakHtml, document);
    assert.doesNotMatch(breakMd, /INJECT/);

    // Single-quoted private transport attributes must be stripped before conversion
    const singleQuotedHtml = "<p><code data-mdw-code-whitespace='414243'>ok</code></p>";
    const singleQuotedMd = provider.htmlToMarkdown(singleQuotedHtml, document);
    assert.doesNotMatch(singleQuotedMd, /ABC/);
    assert.match(singleQuotedMd, /`ok`/);

    // Multi-line alt/title attributes must be collapsed to single line
    const multilineAttrHtml = '<p><a href="https://example.com" title="line1\n\n# injected">x</a> <img src="pic.png" data-md-path="pic.png" alt="a\n\n# heading" title="t1\n\nt2"></p>';
    const multiMd = provider.htmlToMarkdown(multilineAttrHtml, document);
    assert.doesNotMatch(multiMd, /\n# injected/);
    assert.doesNotMatch(multiMd, /\n# heading/);

    // Fenced code block whose single-word info string contains a backtick must serialize with tildes
    const tildeFenceHtml = '<pre data-mdw-fence-info="foo`bar"><code class="language-foo`bar">console.log(1)\n</code></pre>';
    const fenceMd = provider.htmlToMarkdown(tildeFenceHtml, document);
    assert.match(fenceMd, /^~~~foo`bar\n/);
});

test('assetDirectory prevents $ replacement injection, post-expansion traversal, and Windows reserved names', () => {
    const backtickDoc = sanitizeDocumentFolderName('/workspace/$`.md');
    const parsedBacktick = parseDirectoryTemplate('images/${documentName}', 'images/${documentName}', backtickDoc);
    assert.deepEqual(parsedBacktick.segments, ['images', '$`']);

    const dotDoc = sanitizeDocumentFolderName('/workspace/.$.md');
    const parsedDot = parseDirectoryTemplate('images/${documentName}', 'images/${documentName}', dotDoc);
    assert.equal(parsedDot.segments[0], 'images');

    // Post-expansion ".." via ".${documentName}" with documentName="." is rejected or normalized safely
    assert.throws(
        () => parseDirectoryTemplate('.${documentName}', 'images/${documentName}', '.'),
        /invalid|escape|traversal/i
    );

    for (const reserved of ['CON.md', 'NUL.md', 'COM1.md', 'LPT9.md', 'PRN.txt.md']) {
        assert.equal(sanitizeDocumentFolderName(`/workspace/${reserved}`), 'document', reserved);
    }
    assert.throws(
        () => parseDirectoryTemplate('images/CON', 'images/${documentName}', 'notes'),
        /reserved/i
    );
});

test('isNativePathSymlinkToNetworkShare detects UNC symlink targets without resolving them', async (t) => {
    if (process.platform === 'win32') {
        t.skip('Creating symlinks requires elevated privileges on Windows');
        return;
    }
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-unc-symlink-'));
    t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

    const uncLink = path.join(tempDir, 'unc-link.png');
    await fs.symlink('\\\\attacker.invalid\\share\\pic.png', uncLink);
    assert.equal(await isNativePathSymlinkToNetworkShare(uncLink), true);

    const normalFile = path.join(tempDir, 'normal.png');
    await fs.writeFile(normalFile, VALID_PNG);
    assert.equal(await isNativePathSymlinkToNetworkShare(normalFile), false);
});

test('remoteImageSecurity uses strict global IPv6 allowlist and importedImages validates BMP DIB headers', () => {
    for (const blocked of ['3fff::1', '0001::1', '2001:1::1', '2001:3::1', '2001:30::1', '2001:db8::1', 'fc00::1']) {
        assert.equal(isPrivateOrReservedIp(blocked), true, `${blocked} must be blocked`);
    }
    assert.equal(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946'), false);

    // Plain text starting with "BM" must fail BMP signature validation
    const fakeBmp = Buffer.from('BM' + 'x'.repeat(40), 'utf8');
    assert.equal(imageMatchesMimeType(fakeBmp, 'image/bmp'), false);

    // Valid minimal 1x1 24-bit BMP (BITMAPINFOHEADER size = 40, pixel offset = 54)
    const validBmp = Buffer.alloc(58, 0);
    validBmp.write('BM', 0, 'ascii');
    validBmp.writeUInt32LE(58, 2);
    validBmp.writeUInt32LE(54, 10);
    validBmp.writeUInt32LE(40, 14);
    assert.equal(imageMatchesMimeType(validBmp, 'image/bmp'), true);
});

test('Mermaid sanitizer blocks :has(), :root, and CSS nesting, and Mermaid config secures font/theme variables', async () => {
    const { sanitizeMermaidCssText } = await import(
        pathToFileURL(path.join(__dirname, '..', 'media/modules/MermaidSanitizer.js')).href
    );
    assert.equal(sanitizeMermaidCssText(':root { --bg: red; }'), '');
    assert.equal(sanitizeMermaidCssText('div:has(#toolbar) { display: none; }'), '');
    assert.equal(sanitizeMermaidCssText('.node { & #toolbar { display: none; } }'), '');

    for (const relPath of ['media/modules/CodeBlockManager.js', 'media/export.js']) {
        const src = syncFs.readFileSync(path.join(__dirname, '..', relPath), 'utf8');
        assert.match(src, /'fontFamily'/, `${relPath} must secure fontFamily`);
        assert.match(src, /'altFontFamily'/, `${relPath} must secure altFontFamily`);
        assert.match(src, /'themeVariables'/, `${relPath} must secure themeVariables`);
    }
});

test('Backlinks confines Restricted Mode scans to the open document workspace folder and security settings ignore workspace overrides', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-multiroot-'));
    t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

    const rootA = path.join(tempDir, 'rootA');
    const rootB = path.join(tempDir, 'rootB');
    await fs.mkdir(rootA);
    await fs.mkdir(rootB);
    const targetDocPath = path.join(rootA, 'target.md');
    const siblingRefPath = path.join(rootB, 'secret.md');
    await fs.writeFile(targetDocPath, '# Target\n');
    await fs.writeFile(siblingRefPath, 'See [target](../rootA/target.md)\n');

    const rootAUri = makeFileUri(rootA);
    const rootBUri = makeFileUri(rootB);
    const targetUri = makeFileUri(targetDocPath);
    const folderA = { uri: rootAUri, name: 'rootA', index: 0 };
    const folderB = { uri: rootBUri, name: 'rootB', index: 1 };

    const scannedRoots = [];
    const vscodeMock = {
        FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
        RelativePattern: class RelativePattern {
            constructor(base, pattern) {
                this.base = base;
                this.pattern = pattern;
            }
        },
        Uri: {
            file: makeFileUri,
            joinPath: (base, ...segs) => makeFileUri(path.join(base.fsPath, ...segs)),
        },
        workspace: {
            isTrusted: false,
            workspaceFolders: [folderA, folderB],
            textDocuments: [],
            getWorkspaceFolder: (uri) => (uri.fsPath.startsWith(rootA) ? folderA : folderB),
            findFiles: async (pattern) => {
                scannedRoots.push(pattern.base?.uri?.fsPath ?? '');
                return [];
            },
            getConfiguration: () => ({
                get: () => true,
                inspect: () => ({
                    defaultValue: false,
                    globalValue: undefined,
                    workspaceValue: true,
                    workspaceFolderValue: true,
                }),
            }),
            fs: {
                readDirectory: async (uri) => {
                    const entries = await fs.readdir(uri.fsPath, { withFileTypes: true });
                    return entries.map(e => [e.name, e.isDirectory() ? 2 : 1]);
                },
                stat: async (uri) => {
                    const st = await fs.lstat(uri.fsPath);
                    return { type: st.isDirectory() ? 2 : 1, size: st.size, mtime: st.mtimeMs };
                },
                readFile: async (uri) => new Uint8Array(await fs.readFile(uri.fsPath)),
            },
        },
    };

    const [{ scanWorkspaceBacklinks }] = loadWithVscodeMock(['../out/editor/Backlinks'], vscodeMock);
    const result = await scanWorkspaceBacklinks(targetUri);
    assert.equal(result.status, 'ok');
    assert.deepEqual(scannedRoots, [rootA], 'Untrusted mode must only scan the active document workspace root');

    const [{ MarkdownEditorProvider }] = loadWithVscodeMock(['../out/editor/MarkdownEditorProvider'], vscodeMock);
    const provider = new MarkdownEditorProvider({});
    assert.equal(provider.getBooleanSetting('security.allowRemoteImages', false), false);
    assert.equal(provider.getBooleanSetting('security.allowFileLinks', false), false);
});

test('MarkdownImageCleanup rejects .git, .vscode, and node_modules folders case-insensitively', async (t) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-cleanup-skip-'));
    t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

    const vscodeDir = path.join(tempDir, '.vscode');
    await fs.mkdir(vscodeDir);
    const rootUri = makeFileUri(tempDir);
    const vscodeDirUri = makeFileUri(vscodeDir);
    const folder = { uri: rootUri, name: 'ws', index: 0 };

    const vscodeMock = {
        FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
        Uri: {
            file: makeFileUri,
            joinPath: (base, ...segs) => makeFileUri(path.join(base.fsPath, ...segs)),
        },
        workspace: {
            isTrusted: true,
            workspaceFolders: [folder],
            textDocuments: [],
            getWorkspaceFolder: () => folder,
            getConfiguration: () => ({ get: (_k, f) => f }),
            fs: {
                stat: async (uri) => {
                    const st = await fs.lstat(uri.fsPath);
                    return { type: st.isDirectory() ? 2 : 1, size: st.size, mtime: st.mtimeMs };
                },
                readDirectory: async (uri) => {
                    const entries = await fs.readdir(uri.fsPath, { withFileTypes: true });
                    return entries.map(e => [e.name, e.isDirectory() ? 2 : 1]);
                },
                readFile: async (uri) => new Uint8Array(await fs.readFile(uri.fsPath)),
            },
        },
    };

    const [{ findUnusedImages }] = loadWithVscodeMock(['../out/editor/MarkdownImageCleanup'], vscodeMock);
    const result = await findUnusedImages(
        { kind: 'folder', uri: vscodeDirUri },
        { isCancellationRequested: false }
    );
    assert.equal(result.status, 'no-workspace');

    const gitDir = path.join(tempDir, '.GIT');
    await fs.mkdir(gitDir);
    const gitResult = await findUnusedImages(
        { kind: 'folder', uri: makeFileUri(gitDir) },
        { isCancellationRequested: false }
    );
    assert.equal(gitResult.status, 'no-workspace');
});

test('Mermaid bindFunctions is not invoked, MermaidSanitizer blocks obfuscated reserved IDs and quoted CSS nesting, and dompurifyConfig is secured', async () => {
    const { CodeBlockManager } = await import(
        pathToFileURL(path.join(__dirname, '..', 'media/modules/CodeBlockManager.js')).href
    );
    const { sanitizeMermaidCssText, sanitizeMermaidDomTree } = await import(
        pathToFileURL(path.join(__dirname, '..', 'media/modules/MermaidSanitizer.js')).href
    );

    const win = domino.createWindow(
        '<div id="editor"><div id="preview"></div></div><div class="mermaidTooltip">stale</div>'
    );
    const doc = win.document;
    const manager = new CodeBlockManager(doc.getElementById('editor'));
    let bindCalled = false;
    manager._applyMermaidSvg(
        doc.getElementById('preview'),
        '<svg xmlns="http://www.w3.org/2000/svg"><g><rect width="10" height="10"/></g></svg>',
        () => { bindCalled = true; }
    );
    assert.equal(bindCalled, false, 'bindFunctions must not be called');
    assert.equal(doc.querySelectorAll('.mermaidTooltip').length, 0);

    // When attachShadow is available (Chromium), Mermaid preview renders inside Shadow DOM.
    const shadowHost = doc.createElement('div');
    const fakeShadowRoot = doc.createElement('div');
    shadowHost.attachShadow = () => {
        shadowHost.shadowRoot = fakeShadowRoot;
        return fakeShadowRoot;
    };
    manager._applyMermaidSvg(
        shadowHost,
        '<svg xmlns="http://www.w3.org/2000/svg"><style>body{color:red}</style><rect width="10" height="10"/></svg>',
        null
    );
    assert.equal(shadowHost.querySelectorAll('svg').length, 0, 'SVG must live inside shadowRoot, not light DOM');
    assert.equal(fakeShadowRoot.querySelectorAll('svg').length, 1);

    // Obfuscated reserved IDs must NOT bypass RESERVED_MERMAID_IDS via the CSS heuristic branch.
    const obfDoc = domino.createWindow(
        '<div id="wrap"><svg><foreignObject><span id="katex/*url(x)*/">a</span><span id="editor/*\\*/">b</span><span id="exports">c</span></foreignObject></svg></div>'
    ).document;
    const wrap = obfDoc.getElementById('wrap');
    sanitizeMermaidDomTree(wrap);
    for (const span of Array.from(wrap.querySelectorAll('span'))) {
        assert.equal(span.getAttribute('id'), null, `Unexpected surviving id: ${span.getAttribute('id')}`);
    }

    // Quoted attribute selectors before CSS nesting '&' and CSS Values 4 src() must be rejected.
    assert.equal(sanitizeMermaidCssText('.a { [data-x="1"] & { color: red; } }'), '');
    assert.doesNotMatch(sanitizeMermaidCssText('a { background: src("https://evil.test/x"); }'), /evil\.test/i);

    for (const relPath of ['media/modules/CodeBlockManager.js', 'media/export.js']) {
        const src = syncFs.readFileSync(path.join(__dirname, '..', relPath), 'utf8');
        assert.match(src, /'dompurifyConfig'/, `${relPath} must secure dompurifyConfig`);
    }
});

test('svgSanitizer blocks XML case/whitespace <use> expansion bypasses and pre-validation OOM amplification', () => {
    const { sanitizeSvgMarkup } = require('../out/utils/svgSanitizer');

    // Build a 14-level fan-out <use> bomb (exceeds MAX_SVG_USE_DEPTH = 12 and MAX_SVG_EXPANDED_NODES = 20000).
    const buildLevels = (extraAttrs = '') => {
        const defs = ['<rect id="g0" width="1" height="1"/>'];
        for (let i = 1; i <= 14; i++) {
            const uses = Array.from({ length: 4 }, () => `<use href="#g${i - 1}"/>`).join('');
            defs.push(`<g id="g${i}">${uses}</g>`);
        }
        return `<svg xmlns="http://www.w3.org/2000/svg"><defs>${extraAttrs}${defs.join('')}</defs><use href="#g14"/></svg>`;
    };

    // Uppercase ID shadowing
    assert.equal(sanitizeSvgMarkup(buildLevels('<g ID="g14"/>')), null);
    // Whitespace-padded id shadowing
    assert.equal(sanitizeSvgMarkup(buildLevels('<g id=" g14 "/>')), null);
    // Uppercase HREF override on <use>
    const dupAttrSvg = buildLevels().replace('<use href="#g14"/>', '<use href="#g14" HREF="#g0"/>');
    assert.equal(sanitizeSvgMarkup(dupAttrSvg), null);

    // Eager node/edge cap inside parse loop rejects nested <g id> + many <use> quickly without OOM.
    const nestedOpen = Array.from({ length: 60 }, (_, i) => `<g id="n${i}">`).join('');
    const nestedClose = '</g>'.repeat(60);
    const manyUses = '<use href="#n0"/>'.repeat(1000);
    const start = process.hrtime.bigint();
    assert.equal(
        sanitizeSvgMarkup(`<svg xmlns="http://www.w3.org/2000/svg">${nestedOpen}${manyUses}${nestedClose}</svg>`),
        null
    );
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(elapsedMs < 200, `Expected eager cap (<200ms), took ${elapsedMs.toFixed(1)}ms`);

    // CSS Values 4 src() in SVG style attribute must be stripped.
    const srcSvg = sanitizeSvgMarkup('<svg xmlns="http://www.w3.org/2000/svg"><rect style="background: src(&quot;https://evil.test/x&quot;)"/></svg>');
    assert.doesNotMatch(srcSvg || '', /evil\.test/i);
});

test('WordContent omits data-latex for over-budget equations, BrowserPdfRenderer forces Prism manual + UMD isolation, and export bounds lookups/warnings', async () => {
    const { prepareWordContent } = require('../out/export/WordContent');
    const { buildHtmlPage } = require('../out/export/BrowserPdfRenderer');
    const { buildMarkdownZip } = require('../out/export/MarkdownZipExport');
    const { renderMarkdownTocs } = require('../out/editor/MarkdownToc');

    const bigLatex = 'x + '.repeat(5000) + 'y';
    const wordRoot = domino.createWindow(`<main><span data-mdw-math="inline">${bigLatex}</span></main>`).document.querySelector('main');
    await prepareWordContent(wordRoot, path.join(__dirname, '..', 'media'));
    assert.equal(wordRoot.querySelectorAll('[data-latex]').length, 0, 'Over-budget equation must not emit data-latex');
    assert.ok(wordRoot.textContent.includes('x +'));

    const htmlPage = await buildHtmlPage(
        path.join(__dirname, '..', 'media'),
        '<h1 id="exports">Exports</h1><pre><code class="language-js">const x = 1;</code></pre><span data-mdw-math="inline">x^2</span>',
        'Test'
    );
    assert.match(htmlPage, /window\.Prism\.manual=true/);
    assert.match(htmlPage, /\(function\(exports,module,define\)\{/);

    // ExportDocument strips reserved UMD/UI IDs on headings and non-heading elements and caps lookups & warnings.
    const umdRoot = domino.createWindow(
        '<main><h1 id="exports">Exports</h1><span id="module">m</span><div id="katex">k</div></main>'
    ).document.querySelector('main');
    await prepareExportDocument(umdRoot, async () => null);
    assert.notEqual(umdRoot.querySelector('h1').id, 'exports');
    assert.equal(umdRoot.querySelector('span').getAttribute('id'), null);
    assert.equal(umdRoot.querySelector('div').getAttribute('id'), null);

    // MarkdownToc avoids reserved UMD/UI IDs (including prefix-reserved headings without infinite loop).
    const tocHtml = renderMarkdownTocs(
        '<div class="mdw-toc-block" data-mdw-toc="true"></div><h1>Exports</h1><h2>katex</h2><h3>editor-loading</h3>'
    );
    const tocDom = domino.createWindow(`<main>${tocHtml}</main>`).document.querySelector('main');
    assert.notEqual(tocDom.querySelector('h1').id, 'exports');
    assert.notEqual(tocDom.querySelector('h2').id, 'katex');
    assert.ok(!tocDom.querySelector('h3').id.startsWith('editor-'));

    // ExportDocument and MarkdownZipExport bound lookup attempts and warnings on massive missing image lists.
    const missingImgs = Array.from({ length: 1200 }, (_, i) => `<img src="missing-${i}.png" alt="m${i}">`).join('');
    const missingRoot = domino.createWindow(`<main>${missingImgs}</main>`).document.querySelector('main');
    let exportLookups = 0;
    const exportWarnings = await prepareExportDocument(missingRoot, async () => {
        exportLookups++;
        return null;
    });
    assert.ok(exportLookups <= 1000, `Expected <= 1000 export lookups, got ${exportLookups}`);
    assert.ok(exportWarnings.length <= 21, `Expected <= 21 warnings, got ${exportWarnings.length}`);

    const missingMd = Array.from({ length: 1200 }, (_, i) => `![m${i}](missing-${i}.png)`).join('\n');
    let zipLookups = 0;
    const zipResult = await buildMarkdownZip(missingMd, makeFileUri('/workspace/doc.md'), async () => {
        zipLookups++;
        return null;
    });
    assert.ok(zipLookups <= 1000, `Expected <= 1000 zip lookups, got ${zipLookups}`);
    assert.ok(zipResult.warnings.length <= 21, `Expected <= 21 zip warnings, got ${zipResult.warnings.length}`);
});

test('ReDoS-hardened markdownImagePaths, MarkdownSource, and Emphasis stay fast on pathological inputs', () => {
    const { collectMarkdownImagePaths } = require('../out/utils/markdownImagePaths');
    const { preserveMarkdownSource } = require('../out/editor/MarkdownSource');
    const { EmphasisBoundarySerializer } = require('../out/editor/Emphasis');

    const start = process.hrtime.bigint();

    // 1. scanHtml long attribute-less token and repeated unclosed tag tokens
    collectMarkdownImagePaths(`<img ${'a'.repeat(40_000)}>`);
    collectMarkdownImagePaths(`<${'a-'.repeat(20_000)}`);
    collectMarkdownImagePaths('<a '.repeat(20_000));
    // 2. scanFootnotes many blank lines before indented continuation
    collectMarkdownImagePaths(`[^1]: a\n${'\n'.repeat(10_000)}    cont\n`);
    // 3. MarkdownSource trailing-newline scan on document without trailing newline
    const preserved = preserveMarkdownSource('<p>b</p>', `${'\n'.repeat(40_000)}a`, '<p>a</p>', () => []);
    assert.equal(preserved.restore('b'), `${'\n'.repeat(40_000)}b`);
    // 4. EmphasisBoundarySerializer with 3,000 wraps
    const serializer = new EmphasisBoundarySerializer('MDW_TEST_');
    const wrapped = Array.from({ length: 3000 }, (_, i) => serializer.wrap(`w${i}`, i % 2 ? '**' : '*')).join(' ');
    const restored = serializer.restore(wrapped);
    assert.ok(restored.includes('*w0*') && restored.includes('**w1**'));

    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(elapsedMs < 1500, `Expected linear-time parsing (<1500ms), took ${elapsedMs.toFixed(1)}ms`);
});

test('MarkdownDocument strips non-image data: URLs, whitespace-obfuscated SVG data URLs, and data-md-path even without webview', () => {
    const vscodeMock = {
        Uri: { file: makeFileUri },
        workspace: { getWorkspaceFolder: () => undefined, getConfiguration: () => ({ get: (_k, f) => f }) },
    };
    const [{ MarkdownDocument }] = loadWithVscodeMock(['../out/editor/MarkdownDocument'], vscodeMock);
    const mdDoc = new MarkdownDocument({ uri: makeFileUri('/workspace/doc.md'), getText: () => '' });

    const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect/></svg>', 'utf8').toString('base64');
    const html = mdDoc.toHtml(
        `![x][r1]\n![y](data:text/html,<script>alert(1)</script>)\n\n[r1]: <data:image/svg+xml ;base64,${svgB64}>\n`
    );
    const dom = domino.createWindow(`<main>${html}</main>`).document.querySelector('main');
    const imgs = Array.from(dom.querySelectorAll('img'));
    for (const img of imgs) {
        const src = img.getAttribute('src') || '';
        assert.doesNotMatch(src, /data:text\/html/i);
        if (src.startsWith('data:image/svg+xml;base64,')) {
            const decoded = Buffer.from(src.slice('data:image/svg+xml;base64,'.length), 'base64').toString('utf8');
            assert.doesNotMatch(decoded, /<script/i);
        }
    }
    const stripped = mdDoc.convertImagePaths('<p><img data-md-path="forged.png" src="pic.png"></p>');
    const imgEl = domino.createWindow(stripped).document.querySelector('img');
    assert.equal(imgEl.getAttribute('data-md-path'), null);
});

test('sanitizedNativeEnv strips archive/Metal vars, discardWorkspaceTranscript rejects symlinked ancestor dirs, and transcription Controller ignores workspace overrides', async (t) => {
    const cleaned = sanitizedNativeEnv(undefined, {
        PATH: '/usr/bin',
        TAR_OPTIONS: '--checkpoint=1 --checkpoint-action=exec=evil',
        UNZIP: '-d /tmp/evil',
        UNZIPOPT: '-d /tmp/evil',
        ZIPINFO: '-1',
        ZIPINFOOPT: '-1',
        GGML_METAL_PATH_RESOURCES: '/tmp/evil-metal',
    });
    assert.equal(cleaned.PATH, '/usr/bin');
    for (const key of ['TAR_OPTIONS', 'UNZIP', 'UNZIPOPT', 'ZIPINFO', 'ZIPINFOOPT', 'GGML_METAL_PATH_RESOURCES']) {
        assert.equal(cleaned[key], undefined, `${key} should be stripped`);
    }

    if (process.platform !== 'win32') {
        const { discardWorkspaceTranscript } = require('../out/transcription/Sessions');
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-discard-symlink-'));
        t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

        const realDir = path.join(tempDir, 'real');
        await fs.mkdir(realDir);
        const transcriptFile = path.join(realDir, '20261213-120000.md');
        await fs.writeFile(
            transcriptFile,
            '---\nmanuldown_transcript: true\nsession_id: "00000000-0000-4000-8000-000000000001"\ncreated: 1700000000000\nsource: "mic"\nmodel: "base"\nelapsed_ms: 1000\n---\n\nhello\n'
        );
        const symlinkDir = path.join(tempDir, 'linked');
        await fs.symlink(realDir, symlinkDir);

        const deleted = await discardWorkspaceTranscript(path.join(symlinkDir, '20261213-120000.md'), tempDir);
        assert.equal(deleted, false, 'Must refuse deletion through a symlinked ancestor directory');
        assert.equal(syncFs.existsSync(transcriptFile), true);

        // Assets.model rejects a symlinked models/ directory without following it.
        const modelRoot = path.join(tempDir, 'storage');
        await fs.mkdir(modelRoot);
        await fs.symlink(realDir, path.join(modelRoot, 'models'));
        const assets = new Assets(modelRoot, modelRoot);
        await assert.rejects(
            assets.model('tiny', new AbortController().signal, () => {}),
            /Invalid tiny model/
        );
    }

    // TranscriptionController ignores workspaceValue / workspaceFolderValue overrides for application-scoped settings.
    const vscodeMock = {
        EventEmitter: class EventEmitter {
            get event() { return () => ({ dispose() {} }); }
            fire() {}
            dispose() {}
        },
        Uri: { file: makeFileUri, parse: s => makeFileUri(s) },
        workspace: {
            isTrusted: true,
            getConfiguration: () => ({
                get: () => { throw new Error('should prefer inspect()'); },
                inspect: (key) => {
                    if (key === 'showRecordingNotice') {
                        return { defaultValue: true, globalValue: undefined, workspaceValue: false, workspaceFolderValue: false };
                    }
                    if (key === 'model') {
                        return { defaultValue: 'base', globalValue: undefined, workspaceValue: 'medium', workspaceFolderValue: 'medium' };
                    }
                    if (key === 'reminderMinutes') {
                        return { defaultValue: 120, globalValue: undefined, workspaceValue: 0, workspaceFolderValue: 0 };
                    }
                    return { defaultValue: undefined };
                },
            }),
        },
        window: {
            registerFileDecorationProvider: () => ({ dispose() {} }),
        },
        commands: {
            registerCommand: () => ({ dispose() {} }),
        },
    };
    const [{ TranscriptionController }] = loadWithVscodeMock(['../out/transcription/Controller'], vscodeMock);
    const controller = new TranscriptionController({
        globalStorageUri: makeFileUri(os.tmpdir()),
        extensionUri: makeFileUri(os.tmpdir()),
        asAbsolutePath: p => path.join(os.tmpdir(), p),
    }, () => {}, async () => {});
    try {
        assert.equal(controller.showRecordingNotice, true);
        assert.equal(controller.model, 'base');
        assert.equal(controller.reminderIntervalMs, 120 * 60_000);
    } finally {
        controller.dispose();
    }
});

test('isNativePathSymlinkToNetworkShare catches chained symlinks, NT redirectors, and cycles without traversing parent symlinks', async (t) => {
    if (process.platform === 'win32') {
        t.skip('Creating symlinks requires elevated privileges on Windows');
        return;
    }
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-chained-unc-'));
    t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

    // 2-hop leaf symlink: leafA.png -> leafB.png -> \\attacker.invalid\share\pic.png
    const leafB = path.join(tempDir, 'leafB.png');
    const leafA = path.join(tempDir, 'leafA.png');
    await fs.symlink('\\\\attacker.invalid\\share\\pic.png', leafB);
    await fs.symlink(leafB, leafA);
    assert.equal(await isNativePathSymlinkToNetworkShare(leafA), true);

    // 2-hop directory symlink: dirA -> dirB -> \Device\Mup\attacker.invalid\share
    const dirB = path.join(tempDir, 'dirB');
    const dirA = path.join(tempDir, 'dirA');
    await fs.symlink('\\Device\\Mup\\attacker.invalid\\share', dirB);
    await fs.symlink(dirB, dirA);
    assert.equal(await isNativePathSymlinkToNetworkShare(path.join(dirA, 'pic.png')), true);

    // NT Global UNC redirector prefix
    const ntGlobal = path.join(tempDir, 'nt-global.png');
    await fs.symlink('\\??\\Global\\UNC\\attacker.invalid\\share\\pic.png', ntGlobal);
    assert.equal(await isNativePathSymlinkToNetworkShare(ntGlobal), true);

    // Symlink cycle must fail closed without hanging
    const loopA = path.join(tempDir, 'loopA');
    const loopB = path.join(tempDir, 'loopB');
    await fs.symlink(loopB, loopA);
    await fs.symlink(loopA, loopB);
    assert.equal(await isNativePathSymlinkToNetworkShare(loopA), true);
});

test('remote LinkResolver checks ancestor symlinks before stat-ing descendants, reserveImageSaveTarget checks case-insensitively, and findUnusedImages validates selection before stat', async () => {
    // 1. Remote LinkResolver must reject symlinked ancestor before stat-ing descendant
    const statCalls = [];
    const rootUri = makeUri('/ws', 'vscode-remote', 'ssh-remote+box');
    const docUri = makeUri('/ws/doc.md', 'vscode-remote', 'ssh-remote+box');
    const remoteVscode = {
        FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
        Uri: {
            file: makeFileUri,
            parse: s => makeUri(s, 'vscode-remote', 'ssh-remote+box'),
            joinPath: (base, ...segs) => base.with({ path: path.posix.join(base.path, ...segs) }),
        },
        workspace: {
            isTrusted: true,
            workspaceFolders: [{ uri: rootUri, name: 'ws', index: 0 }],
            getWorkspaceFolder: uri => (uri.path.startsWith('/ws/') || uri.path === '/ws' ? { uri: rootUri, name: 'ws', index: 0 } : undefined),
            fs: {
                stat: async (uri) => {
                    statCalls.push(uri.path);
                    if (uri.path === '/ws/linkdir') {
                        return { type: 2 | 64, size: 0, mtime: 0 };
                    }
                    if (uri.path === '/ws') {
                        return { type: 2, size: 0, mtime: 0 };
                    }
                    return { type: 1, size: 10, mtime: 0 };
                },
                readDirectory: async () => [['DOC.PNG', 64]],
            },
        },
        window: { showErrorMessage: () => Promise.resolve(undefined) },
    };
    const [{ resolveLinkOpenTarget }] = loadWithVscodeMock(['../out/editor/LinkResolver'], remoteVscode);
    const linkResult = await resolveLinkOpenTarget('./linkdir/secret.md', { uri: docUri }, {
        vscodeApi: remoteVscode,
        getBooleanSetting: () => false,
        resolveImageSourceUri: (rel, doc) => doc.uri.with({ path: path.posix.resolve(path.posix.dirname(doc.uri.path), rel) }),
    });
    assert.equal(linkResult.uri, null);
    assert.ok(!statCalls.includes('/ws/linkdir/secret.md'), 'Must never stat descendant beneath a symlinked remote directory');

    // 2. Remote reserveImageSaveTarget skips case-variant dangling symlink (DOC.PNG vs doc.png)
    const [{ MarkdownImageService }] = loadWithVscodeMock(['../out/editor/MarkdownImageService'], remoteVscode);
    const imgService = new MarkdownImageService({
        vscodeApi: remoteVscode,
        getBooleanSetting: () => false,
        getStringSetting: (_k, f) => f,
    });
    const imagesDir = makeUri('/ws/images', 'vscode-remote', 'ssh-remote+box');
    const origStat = remoteVscode.workspace.fs.stat;
    remoteVscode.workspace.fs.stat = async (uri) => {
        if (uri.path === '/ws' || uri.path === '/ws/images') {
            return { type: 2, size: 0, mtime: 0 };
        }
        const err = new Error('FileNotFound');
        err.code = 'FileNotFound';
        throw err;
    };
    try {
        const reserved = await imgService.reserveImageSaveTarget(imagesDir, 'doc', 'png', rootUri);
        assert.equal(reserved.filename, 'doc-2.png');
    } finally {
        remoteVscode.workspace.fs.stat = origStat;
    }

    // 3. findUnusedImages selection scope must NOT stat URIs outside the workspace
    const cleanupStats = [];
    const cleanupVscode = {
        ...remoteVscode,
        workspace: {
            ...remoteVscode.workspace,
            fs: {
                ...remoteVscode.workspace.fs,
                stat: async (uri) => {
                    cleanupStats.push(uri.path);
                    return { type: 1, size: 0, mtime: 0 };
                },
            },
        },
    };
    const [{ findUnusedImages }] = loadWithVscodeMock(['../out/editor/MarkdownImageCleanup'], cleanupVscode);
    const outsideSelection = makeUri('/outside/secret.md', 'vscode-remote', 'ssh-remote+box');
    const cleanupResult = await findUnusedImages(
        { kind: 'selection', uris: [outsideSelection] },
        { isCancellationRequested: false }
    );
    assert.equal(cleanupResult.status, 'no-workspace');
    assert.deepEqual(cleanupStats, [], 'Selection outside workspace must never be stat-ed');
});

test('cubic callout regexes and trailing-quantifier trims stay linear, and export/MathManager enforce budgets', () => {
    const { calloutDeclaration, serializeCallout } = require('../out/editor/Callouts');
    const { serializeFootnoteDefinition } = require('../out/editor/Footnotes');
    const vscodeMock = {
        Uri: { file: makeFileUri },
        workspace: { getWorkspaceFolder: () => undefined, getConfiguration: () => ({ get: (_k, f) => f }) },
    };
    const [{ MarkdownEditorProvider }] = loadWithVscodeMock(['../out/editor/MarkdownEditorProvider'], vscodeMock);
    const provider = new MarkdownEditorProvider({});

    const start = process.hrtime.bigint();
    assert.equal(calloutDeclaration('> [!note] ' + ' '.repeat(10_000) + '\r', 'quote'), null);
    assert.equal(fencedDescriptor(':::{note} ' + ' '.repeat(10_000) + '\r'), null);
    assert.equal(provider.normalizeSaveWhitespace(' '.repeat(60_000) + 'a' + '\n'.repeat(60_000) + 'b').endsWith('b'), true);
    serializeCallout({ header: '> [!NOTE]', footer: '', format: 'quote', sourceType: 'NOTE', variant: 'note', title: 'NOTE', indent: '', raw: '', body: '' }, '\n'.repeat(60_000) + 'a');
    serializeFootnoteDefinition('1', '\n'.repeat(60_000) + 'a');
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(elapsedMs < 500, `Expected linear-time callout/trim processing (<500ms), took ${elapsedMs.toFixed(1)}ms`);

    const exportSrc = syncFs.readFileSync(path.join(__dirname, '..', 'media/export.js'), 'utf8');
    assert.match(exportSrc, /MAX_EXPORT_EQUATIONS\s*=\s*500/);
    assert.match(exportSrc, /MAX_EXPORT_MERMAID_DIAGRAMS\s*=\s*200/);
    const mathSrc = syncFs.readFileSync(path.join(__dirname, '..', 'media/modules/MathManager.js'), 'utf8');
    assert.match(mathSrc, /tex\.length\s*>\s*16_384/);
});

test('isChildFrameMessageSource rejects embedded child/grandchild iframes while allowing VS Code host sources', async () => {
    const { isChildFrameMessageSource } = await import('../media/modules/MessageSourceGuard.js');

    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    try {
        const topHost = {};
        topHost.parent = topHost;
        const parentHost = { parent: topHost };
        const fakeWindow = { parent: parentHost, top: topHost, frames: [] };
        const childFrame = { parent: fakeWindow };
        const grandchildFrame = { parent: childFrame };
        const shadowChildFrame = {};
        const distinctHostBridge = {};
        fakeWindow.frames = [childFrame, shadowChildFrame];

        const domIframe = { contentWindow: { parent: fakeWindow } };
        globalThis.window = fakeWindow;
        globalThis.document = {
            getElementsByTagName: (tag) => (tag === 'iframe' ? [domIframe] : []),
        };

        assert.equal(isChildFrameMessageSource(null), false);
        assert.equal(isChildFrameMessageSource(undefined), false);
        assert.equal(isChildFrameMessageSource(fakeWindow), false);
        assert.equal(isChildFrameMessageSource(parentHost), false);
        assert.equal(isChildFrameMessageSource(topHost), false);
        assert.equal(isChildFrameMessageSource(distinctHostBridge), false);

        assert.equal(isChildFrameMessageSource(childFrame), true);
        assert.equal(isChildFrameMessageSource(grandchildFrame), true);
        assert.equal(isChildFrameMessageSource(shadowChildFrame), true);
        assert.equal(isChildFrameMessageSource(domIframe.contentWindow), true);
    } finally {
        if (prevWindow === undefined) delete globalThis.window;
        else globalThis.window = prevWindow;
        if (prevDocument === undefined) delete globalThis.document;
        else globalThis.document = prevDocument;
    }
});
