const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fileURLToPath, pathToFileURL } = require('node:url');

function uri(uriPath, scheme = 'file', authority = '') {
    const value = `${scheme}://${authority}${uriPath.split('/').map(encodeURIComponent).join('/')}`;
    return {
        scheme, authority, path: uriPath,
        fsPath: scheme === 'file' ? fileURLToPath(value) : '',
        toString: () => value,
        with: changes => uri(changes.path ?? uriPath, changes.scheme ?? scheme, changes.authority ?? authority),
    };
}
function fileUri(nativePath) {
    const url = pathToFileURL(nativePath);
    return uri(decodeURIComponent(url.pathname), 'file', url.host);
}

let state;
const vscodeMock = {
    FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
    ViewColumn: { Active: -1 },
    Uri: {
        file: fileUri,
        parse: value => {
            const url = new URL(value);
            return uri(decodeURIComponent(url.pathname), url.protocol.slice(0, -1), url.host);
        },
        joinPath: (base, ...parts) => uri(path.posix.join(base.path, ...parts), base.scheme, base.authority),
    },
    workspace: {
        getWorkspaceFolder: () => state.workspace ? ({ uri: fileUri(state.workspace) }) : null,
        getConfiguration: () => ({ get: (key, fallback) => state.settings[key] ?? fallback }),
        fs: {
            stat: async selected => {
                state.stats.push(selected.fsPath);
                const stat = await fs.stat(selected.fsPath);
                const entry = await fs.lstat(selected.fsPath);
                return { size: stat.size, type: (stat.isDirectory() ? 2 : 1) | (entry.isSymbolicLink() ? 64 : 0) };
            },
            readFile: async selected => {
                state.reads.push(selected.fsPath);
                return fs.readFile(selected.fsPath);
            },
        },
    },
    window: {
        showOpenDialog: async () => state.selection,
        showErrorMessage: message => state.errors.push(message),
    },
    commands: {
        executeCommand: async (...args) => state.commands.push(args),
    },
};
const originalLoad = Module._load;
Module._load = function (name, ...args) {
    return name === 'vscode' ? vscodeMock : originalLoad.call(this, name, ...args);
};
let MarkdownEditorProvider, MarkdownDocument;
try {
    ({ MarkdownEditorProvider } = require('../out/editor/MarkdownEditorProvider'));
    ({ MarkdownDocument } = require('../out/editor/MarkdownDocument'));
} finally {
    Module._load = originalLoad;
}

const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6SAAAAABJRU5ErkJggg==', 'base64');
const dataUrl = `data:image/png;base64,${imageBytes.toString('base64')}`;

async function fixture(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-image-security-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const workspace = path.join(root, 'workspace');
    const outside = path.join(root, 'outside');
    await fs.mkdir(workspace);
    await fs.mkdir(outside);
    state = { settings: {}, stats: [], reads: [], errors: [], commands: [], selection: undefined, workspace };
    const messages = [];
    const provider = new MarkdownEditorProvider({ extensionUri: fileUri(path.join(root, 'extension')) });
    const document = { uri: fileUri(path.join(workspace, 'doc.md')) };
    const webview = {
        postMessage: async message => { messages.push(message); return true; },
        asWebviewUri: selected => ({ toString: () => `webview-resource:${selected.path}` }),
    };
    return { root, workspace, outside, provider, document, webview, messages, state,
        imageDirectory: path.join(workspace, 'images', 'doc') };
}

test('local URI strings cannot grant file access, even with forged source metadata', async t => {
    const f = await fixture(t);
    const secret = path.join(f.outside, 'secret');
    await fs.writeFile(secret, 'DUMMY_SECRET');
    f.state.settings['security.allowRemoteImageImport'] = true;
    f.state.settings['security.allowFileLinks'] = true;
    const originalConsoleError = console.error;
    console.error = () => {};
    try {
        for (const source of ['drop', 'paste', 'internal', 'unknown']) {
            for (const value of [pathToFileURL(secret).href, secret, '../outside/secret', './local.png']) {
                await f.provider.saveImageFromUri(value, f.document, f.webview,
                    { source, requestId: 'image-insert-123-1' });
            }
        }
    } finally {
        console.error = originalConsoleError;
    }
    assert.deepEqual(f.state.stats, []);
    assert.deepEqual(f.state.reads, []);
    assert.equal(f.state.errors.length, 16);
    assert.ok(f.state.errors.every(message => /Local image URLs cannot be imported/.test(message)));
    assert.ok(f.messages.every(message => message.type === 'imageInsertFailed'));
    assert.deepEqual(await fs.readdir(f.workspace), []);
});

test('the Webview refuses local URLs supplied through every drag string format', () => {
    const source = syncFs.readFileSync(path.join(__dirname, '..', 'media/editor.js'), 'utf8');
    const pasteSource = syncFs.readFileSync(path.join(__dirname, '..', 'media/modules/PasteController.js'), 'utf8');
    const start = pasteSource.indexOf('    const isImagePathLike = (value) => {');
    const end = pasteSource.indexOf('    const moveCaretToClientPoint =', start);
    const extract = new Function(`${pasteSource.slice(start, end)};return extractImageUriFromDataTransfer;`)();
    const policyStart = source.indexOf('    function isImportableImageUri(');
    const policyEnd = source.indexOf('\n    }\n', policyStart) + '\n    }'.length;
    const permits = new Function('settingsState', 'isWebviewResourceUrl',
        `${source.slice(policyStart, policyEnd)};return isImportableImageUri;`
    )({ allowRemoteImageImport: true }, raw => raw.includes('vscode-resource'));
    const local = 'file:///private/secret.png';
    for (const [type, payload] of [
        ['text/uri-list', local], ['public.file-url', local], ['public.url', local],
        ['DownloadURL', `image/png:photo.png:${local}`], ['text/x-moz-url', `${local}\nphoto`],
        ['text/plain', local], ['text/html', `<img src="${local}">`],
    ]) {
        const value = extract({ getData: requested => requested === type ? payload : '' });
        assert.equal(value, local, type);
        assert.equal(permits(value, 'drop'), false, type);
    }
    assert.equal(permits('/private/secret.png', 'drop'), false);
    assert.equal(permits('https://file+.vscode-resource.vscode-cdn.net/secret.png'), false);
    assert.equal(permits(dataUrl), true);
    assert.equal(permits('https://example.com/image.png'), true);
});

test('data URL images still save and insert normally on the local filesystem', async t => {
    const f = await fixture(t);
    assert.equal(await f.provider.saveImageFromDataUrl(dataUrl, 'image/png', f.document, f.webview,
        { requestId: 'image-insert-123-1' }), true);
    assert.deepEqual(await fs.readFile(path.join(f.imageDirectory, 'doc.png')), imageBytes);
    assert.equal(f.messages[0].type, 'insertImage');
    assert.equal(f.messages[0].markdown, '![image](images/doc/doc.png)');
    assert.equal(f.messages[0].requestId, 'image-insert-123-1');
    assert.equal(f.messages[1].type, 'requestSync');
    assert.equal(f.provider.pendingImageSavePaths.size, 0);
});

test('forged image MIME types and non-image payloads create no files', async t => {
    const f = await fixture(t);
    const log = console.error;
    console.error = () => {};
    const script = Buffer.from('Security review marker. Not image data.');
    try {
        for (const mime of ['image/cmd', 'image/ps1', 'image/html', 'image/exe', 'image/unknown', 'image/constructor']) {
            assert.equal(await f.provider.saveImageFromDataUrl(
                `data:${mime};base64,${script.toString('base64')}`, mime, f.document, f.webview), false, mime);
        }
        for (const mime of ['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml']) {
            assert.equal(await f.provider.saveImageFromDataUrl(
                `data:${mime};base64,${script.toString('base64')}`, mime, f.document, f.webview), false, mime);
        }
        assert.equal(await f.provider.saveImageFromDataUrl(
            `data:image/gif;base64,${imageBytes.toString('base64')}`, 'image/gif', f.document, f.webview), false);
        assert.deepEqual(await fs.readdir(f.workspace), []);
        assert.equal(f.provider.pendingImageSavePaths.size, 0);
    } finally { console.error = log; }
});

test('remote imports use the same format validation as clipboard images', async t => {
    const f = await fixture(t);
    f.state.settings['security.allowRemoteImageImport'] = true;
    f.provider.fetchRemoteImage = async () => ({ bytes: Buffer.from('not an image'), mimeType: 'image/ps1' });
    const log = console.error;
    console.error = () => {};
    try {
        await f.provider.saveImageFromUri('https://example.com/photo.png', f.document, f.webview);
        assert.deepEqual(await fs.readdir(f.workspace), []);
        assert.ok(f.state.errors.some(message => /not supported/.test(message)));
    } finally { console.error = log; }
});

test('percent-encoded image bytes and textual SVG data URLs decode without UTF-8 corruption', async t => {
    for (const [url, mime, expected] of [
        ['data:image/png,' + Array.from(imageBytes, byte => '%' + byte.toString(16).padStart(2, '0')).join(''), 'image/png', imageBytes],
        ['data:image/svg+xml,%3Csvg%3E日本語+%2B%3C%2Fsvg%3E', 'image/svg+xml', Buffer.from('<svg>日本語++</svg>')],
    ]) {
        const f = await fixture(t);
        assert.equal(await f.provider.saveImageFromDataUrl(url, mime, f.document, f.webview), true);
        const files = await fs.readdir(f.imageDirectory);
        assert.equal(files.length, 1);
        assert.deepEqual(await fs.readFile(path.join(f.imageDirectory, files[0])), expected);
    }
});

test('invalid or oversized percent-encoded images create no files', async t => {
    const f = await fixture(t);
    const originalLimit = MarkdownEditorProvider.maxImportedImageBytes;
    const log = console.error;
    console.error = () => {};
    MarkdownEditorProvider.maxImportedImageBytes = 4;
    try {
        for (const content of ['%8', '%GG', '%89%50%4e%47%00', '日本語']) {
            assert.equal(await f.provider.saveImageFromDataUrl('data:image/png,' + content, 'image/png', f.document, f.webview), false);
        }
        assert.deepEqual(await fs.readdir(f.workspace), []);
    } finally { MarkdownEditorProvider.maxImportedImageBytes = originalLimit; console.error = log; }
});

test('image display verifies real paths and does not grant workspace resource roots', async t => {
    const f = await fixture(t);
    const inside = path.join(f.workspace, 'valid.png');
    const outside = path.join(f.outside, 'private.png');
    await fs.writeFile(inside, imageBytes);
    await fs.writeFile(outside, imageBytes);
    await fs.symlink(outside, path.join(f.workspace, 'leak.png'));
    await fs.symlink(f.outside, path.join(f.workspace, 'outside-link'));
    const document = { ...f.document, getText: () => '![pic](./leak.png)\n' };
    const html = new MarkdownDocument(document, { asWebviewUri() { assert.fail('initial rendering must not grant a local URI'); } }).toHtml();
    const image = require('@mixmark-io/domino').createWindow(html).document.querySelector('img');
    assert.equal(image.getAttribute('src'), null);
    assert.equal(image.getAttribute('data-md-path'), './leak.png');
    assert.equal(f.provider.htmlToMarkdown(html, { ...document, getText: () => '' }), '![pic](./leak.png)\n', 'saving an unresolved or blocked image must retain its Markdown path');
    for (const source of ['./leak.png', './outside-link/private.png', '../outside/private.png']) {
        assert.equal(await f.provider.resolveImageSrcForWebview(source, document, f.webview), null, source);
    }
    assert.deepEqual(f.state.reads, [], 'blocked images must not be read');
    const src = await f.provider.resolveImageSrcForWebview('./valid.png', document, f.webview);
    assert.equal(src, dataUrl);
    const roots = f.provider.getWebviewLocalResourceRoots();
    assert.deepEqual(roots.map(root => root.fsPath), [path.join(f.root, 'extension', 'media')]);
    assert.ok(!roots.some(root => root.fsPath === f.workspace));
    const preserved = f.provider.htmlToMarkdown(`<p><img src="${src}" data-md-path="./valid.png" alt="pic"></p>`, { ...document, getText: () => '' });
    assert.equal(preserved, '![pic](./valid.png)\n');
    f.state.workspace = null;
    assert.equal(await f.provider.resolveImageSrcForWebview('./valid.png', document, f.webview), dataUrl, 'standalone documents retain safe adjacent images');
});

test('remote image display rejects symbolic links and preserves valid remote images', async t => {
    const f = await fixture(t);
    const oldFolder = vscodeMock.workspace.getWorkspaceFolder;
    const oldFs = vscodeMock.workspace.fs;
    const remoteRoot = uri('/workspace', 'vscode-remote', 'server');
    vscodeMock.workspace.getWorkspaceFolder = () => ({ uri: remoteRoot });
    vscodeMock.workspace.fs = {
        ...oldFs,
        stat: async target => ({ size: imageBytes.length, type: target.path === '/workspace' ? 2 : target.path.includes('/link') ? 65 : 1 }),
        readFile: async target => { assert.equal(target.path, '/workspace/valid.png'); return imageBytes; },
    };
    try {
        const doc = { uri: uri('/workspace/doc.md', 'vscode-remote', 'server') };
        assert.equal(await f.provider.resolveImageSrcForWebview('./valid.png', doc, f.webview), dataUrl);
        assert.equal(await f.provider.resolveImageSrcForWebview('./link.png', doc, f.webview), null);
        assert.equal(await f.provider.resolveImageSrcForWebview('./link/private.png', doc, f.webview), null);
    } finally { vscodeMock.workspace.getWorkspaceFolder = oldFolder; vscodeMock.workspace.fs = oldFs; }
});

test('inserted images keep portable paths for document names with Markdown delimiters', async t => {
    const domino = require('@mixmark-io/domino');
    const editorSource = syncFs.readFileSync(path.join(__dirname, '..', 'media', 'editor.js'), 'utf8');
    const start = editorSource.indexOf("const markdown = typeof message.markdown === 'string'");
    const end = editorSource.indexOf('applyImageRenderSizeFromAlt(img);', start);
    const createImage = new Function('message', 'document', 'applyImageSourcePolicy', 'pendingInsertion = null',
        `${editorSource.slice(start, end)}\nreturn img;`);

    for (const name of ['my notes', 'a(b)', 'a#b%20', '日本語']) {
        const f = await fixture(t);
        const document = { uri: fileUri(path.join(f.workspace, `${name}.md`)), getText: () => '' };
        await f.provider.saveImageBytes(imageBytes, 'image/png', document, f.webview, { altText: 'a]b' });
        const message = f.messages[0];
        const expected = `images/${name}/${name}.png`.split('/').map(segment =>
            encodeURIComponent(segment).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
        ).join('/');
        assert.equal(message.markdownPath, expected);
        assert.deepEqual(await fs.readFile(path.join(f.workspace, 'images', name, `${name}.png`)), imageBytes);
        const window = domino.createWindow('<p></p>');
        const img = createImage(message, window.document, (image, src) => image.setAttribute('src', src));
        window.document.querySelector('p').appendChild(img);
        assert.equal(img.getAttribute('data-md-path'), expected);
        assert.equal(f.provider.htmlToMarkdown(window.document.body.innerHTML, document), message.markdown + '\n');
    }
});

test('double-clicking pasted images resolves encoded Markdown paths exactly once, including after reload', async t => {
    for (const name of ['日本語', 'my notes', 'a(b)', 'a#b%20', '日本語%2F画像', '100%完成']) {
        const f = await fixture(t);
        const document = { uri: fileUri(path.join(f.workspace, `${name}.md`)), getText: () => '' };
        assert.equal(await f.provider.saveImageFromDataUrl(dataUrl, 'image/png', document, f.webview), true);
        const message = f.messages.find(message => message.type === 'insertImage');

        await f.provider.openImageFile(message.markdownPath, document);
        assert.deepEqual(f.state.errors, [], name);
        assert.equal(f.state.commands.length, 1, name);
        assert.equal(f.state.commands[0][0], 'vscode.open');
        assert.equal(f.state.commands[0][1].fsPath, path.join(f.workspace, 'images', name, `${name}.png`));
        assert.deepEqual(f.state.commands[0][2], { viewColumn: -1, preview: true });

        const reloaded = { ...document, getText: () => message.markdown + '\n' };
        const html = new MarkdownDocument(reloaded, f.webview).toHtml();
        const image = require('@mixmark-io/domino').createWindow(html).document.querySelector('img');
        await f.provider.openImageFile(image.getAttribute('data-md-path'), reloaded);
        assert.deepEqual(f.state.errors, [], name);
        assert.equal(f.state.commands.length, 2, name);
        assert.equal(f.state.commands[1][1].fsPath, f.state.commands[0][1].fsPath, name);
    }
});

test('opening encoded file image URIs decodes them only once', async t => {
    const f = await fixture(t);
    const image = path.join(f.workspace, '日本語#%20.png');
    await fs.writeFile(image, imageBytes);
    await f.provider.openImageFile(pathToFileURL(image).href, f.document);
    assert.deepEqual(f.state.errors, []);
    assert.equal(f.state.commands.length, 1);
    assert.equal(f.state.commands[0][1].fsPath, image);
});

test('decoding image paths still blocks traversal and symlinks outside the workspace', async t => {
    const f = await fixture(t);
    const secret = path.join(f.outside, '日本語.png');
    await fs.writeFile(secret, imageBytes);
    await fs.symlink(f.outside, path.join(f.workspace, '画像'));
    const encodedName = encodeURIComponent('日本語.png');
    for (const source of [
        `../outside/${encodedName}`,
        `.%2e/outside/${encodedName}`,
        `${encodeURIComponent('画像')}/${encodedName}`,
        pathToFileURL(secret).href,
    ]) {
        await f.provider.openImageFile(source, f.document);
    }
    assert.deepEqual(f.state.commands, []);
    assert.equal(f.state.errors.length, 4);
    assert.ok(f.state.errors.every(message => /Opening images outside the current workspace folder is blocked/.test(message)));
});

test('the image picker can still import an explicitly selected outside file', async t => {
    const f = await fixture(t);
    const selected = path.join(f.outside, 'selected.png');
    await fs.writeFile(selected, imageBytes);
    f.state.selection = [fileUri(selected)];
    await f.provider.pickImageForInsertion(f.document, f.webview, 'image-insert-123-1');
    assert.deepEqual(f.state.reads, [selected]);
    assert.deepEqual(await fs.readFile(path.join(f.imageDirectory, 'doc.png')), imageBytes);
    assert.equal(f.messages[0].markdown, '![selected](images/doc/doc.png)');
    assert.deepEqual(f.state.errors, []);
});

test('remote image import still requires the user setting and accepts HTTPS when enabled', async t => {
    const f = await fixture(t);
    let downloads = 0;
    f.provider.fetchRemoteImage = async () => { downloads++; return { bytes: imageBytes, mimeType: 'image/png' }; };
    const originalConsoleError = console.error;
    console.error = () => {};
    try {
        await f.provider.saveImageFromUri('https://example.com/photo.png', f.document, f.webview);
        assert.equal(downloads, 0);
        f.state.settings['security.allowRemoteImageImport'] = true;
        await f.provider.saveImageFromUri('https://example.com/photo.png', f.document, f.webview,
            { requestId: 'image-insert-123-1' });
    } finally {
        console.error = originalConsoleError;
    }
    assert.equal(downloads, 1);
    assert.deepEqual(await fs.readFile(path.join(f.imageDirectory, 'doc.png')), imageBytes);
    assert.equal(f.messages[0].type, 'insertImage');
});

for (const nested of [false, true]) {
    test(`image saving rejects an outside directory symlink at ${nested ? 'images/doc' : 'images'}`, async t => {
        if (process.platform === 'win32') return t.skip('Directory symlinks require additional Windows privileges');
        const f = await fixture(t);
        const link = nested ? f.imageDirectory : path.join(f.workspace, 'images');
        if (nested) await fs.mkdir(path.join(f.workspace, 'images'));
        await fs.symlink(f.outside, link);
        await assert.rejects(f.provider.saveImageBytes(imageBytes, 'image/png', f.document, f.webview), /symbolic link/);
        assert.deepEqual(await fs.readdir(f.outside), []);
        assert.deepEqual(f.messages, []);
        assert.equal(f.provider.pendingImageSavePaths.size, 0);
    });
}

test('dangling directory symlinks are rejected without creating their targets', async t => {
    if (process.platform === 'win32') return t.skip('Directory symlinks require additional Windows privileges');
    const f = await fixture(t);
    const missing = path.join(f.outside, 'missing');
    await fs.symlink(missing, path.join(f.workspace, 'images'));
    await assert.rejects(f.provider.saveImageBytes(imageBytes, 'image/png', f.document, f.webview), /symbolic link/);
    assert.deepEqual(await fs.readdir(f.outside), []);
});

test('directory symlinks inside the document and ordinary files cannot act as save directories', async t => {
    const f = await fixture(t);
    const images = path.join(f.workspace, 'images');
    await fs.writeFile(images, 'EXISTING');
    await assert.rejects(f.provider.saveImageBytes(imageBytes, 'image/png', f.document, f.webview), /must be a directory/);
    assert.equal(await fs.readFile(images, 'utf8'), 'EXISTING');
    if (process.platform === 'win32') return;
    await fs.unlink(images);
    const actual = path.join(f.workspace, 'actual-images');
    await fs.mkdir(actual);
    await fs.symlink(actual, images);
    await assert.rejects(f.provider.saveImageBytes(imageBytes, 'image/png', f.document, f.webview), /symbolic link/);
    assert.deepEqual(await fs.readdir(actual), []);
});

test('a save directory replaced by a symlink before filename reservation is rejected', async t => {
    if (process.platform === 'win32') return t.skip('Directory symlinks require additional Windows privileges');
    const f = await fixture(t);
    const reserve = f.provider.reserveImageSaveTarget.bind(f.provider);
    f.provider.reserveImageSaveTarget = async (...args) => {
        const images = path.join(f.workspace, 'images');
        await fs.rename(images, path.join(f.workspace, 'original-images'));
        await fs.symlink(f.outside, images);
        return reserve(...args);
    };
    await assert.rejects(f.provider.saveImageBytes(imageBytes, 'image/png', f.document, f.webview), /symbolic link/);
    assert.deepEqual(await fs.readdir(f.outside), []);
    assert.deepEqual(f.messages, []);
});

test('remote filesystem directory validation rejects symbolic-link components', async t => {
    const f = await fixture(t);
    const originalStat = vscodeMock.workspace.fs.stat;
    const root = uri('/workspace', 'vscode-remote', 'test');
    vscodeMock.workspace.fs.stat = async selected => ({ size: 0,
        type: selected.path === '/workspace/images' ? 2 | 64 : 2 });
    try {
        await assert.rejects(f.provider.assertImageSaveDirectory(
            uri('/workspace/images/doc', 'vscode-remote', 'test'), root), /symbolic link/);
    } finally {
        vscodeMock.workspace.fs.stat = originalStat;
    }
});

test('existing image files and dangling file symlinks are never overwritten or followed', async t => {
    if (process.platform === 'win32') return t.skip('File symlinks require additional Windows privileges');
    const f = await fixture(t);
    await fs.mkdir(f.imageDirectory, { recursive: true });
    const existing = path.join(f.imageDirectory, 'doc.png');
    const secret = path.join(f.outside, 'secret');
    const missing = path.join(f.outside, 'missing');
    await fs.writeFile(existing, 'EXISTING');
    await fs.writeFile(secret, 'DUMMY_SECRET');
    await fs.symlink(secret, path.join(f.imageDirectory, 'doc-2.png'));
    await fs.symlink(missing, path.join(f.imageDirectory, 'doc-3.png'));
    await f.provider.saveImageBytes(imageBytes, 'image/png', f.document, f.webview);
    assert.equal(await fs.readFile(existing, 'utf8'), 'EXISTING');
    assert.equal(await fs.readFile(secret, 'utf8'), 'DUMMY_SECRET');
    await assert.rejects(fs.stat(missing), { code: 'ENOENT' });
    assert.deepEqual(await fs.readFile(path.join(f.imageDirectory, 'doc-4.png')), imageBytes);
    assert.equal(f.messages[0].markdown, '![image](images/doc/doc-4.png)');
});

test('independent editor providers create distinct files during simultaneous image imports', async t => {
    const f = await fixture(t);
    const other = new MarkdownEditorProvider({});
    const otherImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    await Promise.all([
        f.provider.saveImageBytes(imageBytes, 'image/png', f.document, f.webview),
        other.saveImageBytes(otherImage, 'image/png', f.document, f.webview),
    ]);
    assert.deepEqual((await fs.readdir(f.imageDirectory)).sort(), ['doc-2.png', 'doc.png']);
    const contents = await Promise.all(['doc.png', 'doc-2.png'].map(name => fs.readFile(path.join(f.imageDirectory, name))));
    assert.ok(contents.some(bytes => bytes.equals(imageBytes)));
    assert.ok(contents.some(bytes => bytes.equals(otherImage)));
    assert.equal(new Set(f.messages.filter(message => message.type === 'insertImage').map(message => message.markdown)).size, 2);
    assert.equal(f.provider.pendingImageSavePaths.size, 0);
    assert.equal(other.pendingImageSavePaths.size, 0);
});

test('KaTeX ignores inherited trust settings and its shipped bundle uses the installed version', () => {
    const katex = require('katex');
    const html = katex.renderToString('\\href{javascript:alert(1)}{x}', Object.create({ trust: true }));
    assert.doesNotMatch(html, /href="javascript:/);
    const { version } = require('katex/package.json');
    const shipped = syncFs.readFileSync(path.join(__dirname, '..', 'media/vendor/katex/katex.min.js'), 'utf8');
    assert.ok(shipped.startsWith(`/*! KaTeX ${version} |`));
    assert.equal(require.resolve('katex', { paths: [require.resolve('mermaid/package.json')] }), require.resolve('katex'));
});

test('resolveImageSrcForWebview blocks non-image workspace files, encoded schemes, and preserves SVG data URLs', async t => {
    const f = await fixture(t);
    await fs.writeFile(path.join(f.workspace, '.env'), 'API_SECRET=top-secret\n');
    await fs.writeFile(path.join(f.workspace, 'spoofed.png'), 'not actually a png');
    await fs.writeFile(path.join(f.workspace, 'valid.png'), imageBytes);

    assert.equal(await f.provider.resolveImageSrcForWebview('.env', f.document, f.webview), null);
    assert.equal(await f.provider.resolveImageSrcForWebview('spoofed.png', f.document, f.webview), null);
    assert.equal(await f.provider.resolveImageSrcForWebview('%68ttps://example.com/pixel.png', f.document, f.webview), null);
    assert.equal(await f.provider.resolveImageSrcForWebview('%64ata:text/html,<script>alert(1)</script>', f.document, f.webview), null);
    assert.equal(await f.provider.resolveImageSrcForWebview('data:text/html,<script>alert(1)</script>', f.document, f.webview), null);
    assert.equal(await f.provider.resolveImageSrcForWebview('https://example.com/pixel.png', f.document, f.webview), null);

    f.state.settings['security.allowRemoteImages'] = true;
    f.provider.fetchRemoteImage = async () => ({ bytes: imageBytes, mimeType: 'image/png' });
    assert.equal(
        await f.provider.resolveImageSrcForWebview('https://example.com/pixel.png', f.document, f.webview),
        dataUrl
    );
    assert.equal(await f.provider.resolveImageSrcForWebview('%68ttps://example.com/pixel.png', f.document, f.webview), null);

    const svgMarkup = '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#ff0000"/></svg>';
    const svgDataUrl = `data:image/svg+xml,${encodeURIComponent(svgMarkup)}`;
    const expectedSvgDataUrl = `data:image/svg+xml;base64,${Buffer.from(svgMarkup, 'utf8').toString('base64')}`;
    assert.equal(await f.provider.resolveImageSrcForWebview(svgDataUrl, f.document, f.webview), expectedSvgDataUrl);
    assert.equal(await f.provider.resolveImageSrcForWebview('./valid.png', f.document, f.webview), dataUrl);

    // HTTP remote images stay blocked (matching CSP https: only), and SVG DTD/ENTITY data URLs are rejected.
    assert.equal(await f.provider.resolveImageSrcForWebview('http://example.com/pixel.png', f.document, f.webview), null);
    assert.equal(
        await f.provider.resolveImageSrcForWebview(
            'data:image/svg+xml,%3C!DOCTYPE%20svg%20%5B%3C!ENTITY%20x%20SYSTEM%20%22file%3A%2F%2F%2Fetc%2Fpasswd%22%3E%5D%3E%3Csvg%3E%26x%3B%3C%2Fsvg%3E',
            f.document,
            f.webview
        ),
        null
    );

    // Local image paths with query strings or hash fragments resolve cleanly, while %23 remains a literal '#'.
    assert.equal(await f.provider.resolveImageSrcForWebview('./valid.png?v=1#gh-dark-mode-only', f.document, f.webview), dataUrl);
    await f.provider.openImageFile('./valid.png?v=1#gh-dark-mode-only', f.document);
    assert.deepEqual(f.state.errors, []);
    assert.equal(f.state.commands.at(-1)[1].fsPath, path.join(f.workspace, 'valid.png'));

    const hashNamed = path.join(f.workspace, 'pic#1.png');
    await fs.writeFile(hashNamed, imageBytes);
    assert.equal(await f.provider.resolveImageSrcForWebview('./pic%231.png#frag', f.document, f.webview), dataUrl);
    await f.provider.openImageFile('./pic%231.png#frag', f.document);
    assert.equal(f.state.commands.at(-1)[1].fsPath, hashNamed);
});

test('remoteImageSecurity and fetchRemoteImage block SSRF targets, private DNS, unsafe redirects, and preserve query params', async t => {
    const {
        isPrivateOrReservedIp,
        isBlockedRemoteHostname,
        validateRemoteImageUrl,
        assertSafeRemoteImageHost,
        createPinnedRemoteImageLookup,
    } = require('../out/utils/remoteImageSecurity');

    for (const ip of [
        '127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254',
        '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fc00::1', 'fe80::1',
        '::ffff:127.0.0.1', '::ffff:169.254.169.254', '64:ff9b::10.0.0.1', '2002:7f00:0001::1',
        '2001::1', '2001:2::1', '2001:10::1', '2001:20::1',
    ]) {
        assert.equal(isPrivateOrReservedIp(ip), true, ip);
    }
    for (const ip of ['93.184.216.34', '1.1.1.1', '8.8.8.8', '2606:2800:220:1:248:1893:25c8:1946']) {
        assert.equal(isPrivateOrReservedIp(ip), false, ip);
    }
    for (const host of ['localhost', 'sub.localhost', 'printer.local', 'metadata.google.internal', '127.0.0.1', '[::1]']) {
        assert.equal(isBlockedRemoteHostname(host), true, host);
    }

    assert.throws(() => validateRemoteImageUrl('https://user:pass@example.com/a.png'), /credentials/);
    assert.throws(() => validateRemoteImageUrl('http://example.com/a.png', { httpsOnly: true }), /Only HTTPS/);
    assert.throws(() => validateRemoteImageUrl('https://169.254.169.254/latest/meta-data/'), /local or private/);
    await assert.rejects(
        assertSafeRemoteImageHost(new URL('https://rebind.example/a.png'), async () => ['93.184.216.34', '10.0.0.5']),
        /local or private/
    );
    const verified = await assertSafeRemoteImageHost(new URL('https://example.com/a.png'), async () => ['93.184.216.34']);
    assert.deepEqual(verified, ['93.184.216.34']);
    const lookup = createPinnedRemoteImageLookup('example.com', verified);
    await new Promise((resolve, reject) => {
        lookup('example.com', { all: true }, (err, addresses) => {
            if (err) { reject(err); return; }
            assert.deepEqual(addresses, [{ address: '93.184.216.34', family: 4 }]);
            resolve();
        });
    });

    const f = await fixture(t);
    const createHeaders = (values) => ({
        get: (name) => values[String(name).toLowerCase()] ?? null,
    });
    const streamBody = (buf) => ({
        async *[Symbol.asyncIterator]() {
            yield new Uint8Array(buf);
        },
    });
    let requestCalls = 0;
    f.provider.sendRemoteImageRequest = async () => { requestCalls++; throw new Error('should not fetch'); };
    f.provider.resolveRemoteHostAddresses = async (host) =>
        host === 'internal.example' ? ['127.0.0.1'] : ['93.184.216.34'];

    await assert.rejects(f.provider.fetchRemoteImage('https://127.0.0.1/a.png'), /local or private/);
    await assert.rejects(f.provider.fetchRemoteImage('https://internal.example/a.png'), /local or private/);
    await assert.rejects(f.provider.fetchRemoteImage('http://example.com/plain.png'), /Only HTTPS/);
    assert.equal(requestCalls, 0);

    // Redirect to a private host is rejected and response body is cancelled.
    let cancelled = false;
    f.provider.sendRemoteImageRequest = async (url, addresses) => {
        assert.deepEqual(addresses, ['93.184.216.34']);
        return {
            ok: false,
            status: 302,
            statusText: 'Found',
            headers: createHeaders({ location: 'https://169.254.169.254/latest/meta-data/' }),
            body: streamBody(Buffer.alloc(0)),
            cancel: async () => { cancelled = true; },
        };
    };
    await assert.rejects(f.provider.fetchRemoteImage('https://example.com/start.png'), /local or private/);
    assert.equal(cancelled, true);

    // Redirect downgrade from https to http is rejected.
    f.provider.sendRemoteImageRequest = async () => ({
        ok: false,
        status: 301,
        statusText: 'Moved Permanently',
        headers: createHeaders({ location: 'http://example.com/downgraded.png' }),
        body: streamBody(Buffer.alloc(0)),
        cancel: async () => {},
    });
    await assert.rejects(f.provider.fetchRemoteImage('https://example.com/start.png'), /Only HTTPS/);

    // Too many redirects are rejected.
    let hops = 0;
    f.provider.sendRemoteImageRequest = async () => {
        hops++;
        return {
            ok: false,
            status: 302,
            statusText: 'Found',
            headers: createHeaders({ location: `https://example.com/hop-${hops}.png` }),
            body: streamBody(Buffer.alloc(0)),
            cancel: async () => {},
        };
    };
    await assert.rejects(f.provider.fetchRemoteImage('https://example.com/start.png'), /too many redirects/i);
    assert.equal(hops, 6);

    // Error responses release their streams cleanly.
    for (const scenario of [
        { ok: false, status: 404, statusText: 'Not Found', headers: {} },
        { ok: true, status: 200, statusText: 'OK', headers: { 'content-type': 'text/html' } },
        { ok: true, status: 200, statusText: 'OK', headers: { 'content-type': 'image/png', 'content-length': String(100 * 1024 * 1024) } },
    ]) {
        let released = false;
        f.provider.sendRemoteImageRequest = async () => ({
            ...scenario,
            headers: createHeaders(scenario.headers),
            body: streamBody(Buffer.from('ignored')),
            cancel: async () => { released = true; },
        });
        await assert.rejects(f.provider.fetchRemoteImage('https://example.com/error.png'));
        assert.equal(released, true);
    }

    // Signed URL query parameters remain intact without percent-encoding '=' or '&'.
    const requestedUrls = [];
    const pinnedSets = [];
    f.provider.sendRemoteImageRequest = async (url, addresses) => {
        requestedUrls.push(url.href);
        pinnedSets.push(addresses);
        return {
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: createHeaders({ 'content-type': 'image/png' }),
            body: streamBody(imageBytes),
            cancel: async () => {},
        };
    };
    const signedUrl = 'https://example.com/photo.png?token=abc&w=100';
    const fetched = await f.provider.fetchRemoteImage(signedUrl);
    assert.equal(requestedUrls[0], signedUrl);
    assert.deepEqual(pinnedSets[0], ['93.184.216.34']);
    assert.deepEqual(Buffer.from(fetched.bytes), imageBytes);

    // resolveRemoteExportImage preserves signed query params and rejects spoofed remote content.
    f.state.settings['security.allowRemoteImages'] = true;
    const exported = await f.provider.resolveRemoteExportImage(signedUrl);
    assert.equal(exported, dataUrl);
    assert.equal(requestedUrls[1], signedUrl);

    f.provider.sendRemoteImageRequest = async () => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: createHeaders({ 'content-type': 'image/png' }),
        body: streamBody(Buffer.from('<html>not a png</html>')),
        cancel: async () => {},
    });
    assert.equal(await f.provider.resolveRemoteExportImage('https://example.com/spoof.png'), null);
});

test('MarkdownDocument recognizes case-insensitive HTTPS and DATA image URLs', async t => {
    const f = await fixture(t);
    const document = {
        ...f.document,
        getText: () => `![upper](HTTPS://example.com/a.png)\n\n![data](DATA:image/png;base64,${imageBytes.toString('base64')})\n`,
    };
    const html = new MarkdownDocument(document, f.webview).toHtml();
    const imgs = Array.from(require('@mixmark-io/domino').createWindow(html).document.querySelectorAll('img'));
    assert.equal(imgs[0].getAttribute('data-md-path'), null);
    assert.equal(imgs[0].getAttribute('src'), 'HTTPS://example.com/a.png');
    assert.equal(imgs[1].getAttribute('data-md-path'), null);
    assert.equal(imgs[1].getAttribute('src'), `DATA:image/png;base64,${imageBytes.toString('base64')}`);
});

test('saveImageBytes is blocked inside untrusted workspaces and loadCustomSlashCommandsFromDisk stats before reading', async t => {
    const f = await fixture(t);
    const prevTrusted = vscodeMock.workspace.isTrusted;
    const prevReadDir = vscodeMock.workspace.fs.readDirectory;
    try {
        vscodeMock.workspace.isTrusted = false;
        await assert.rejects(
            f.provider.saveImageBytes(imageBytes, 'image/png', f.document, f.webview),
            /untrusted workspace/
        );
        assert.deepEqual(await fs.readdir(f.workspace), []);

        vscodeMock.workspace.isTrusted = true;
        const slashDir = path.join(f.root, 'slash-commands');
        await fs.mkdir(slashDir);
        const oversized = path.join(slashDir, 'huge.md');
        const small = path.join(slashDir, 'ok.md');
        await fs.writeFile(oversized, Buffer.alloc(129 * 1024, 0x61));
        await fs.writeFile(small, '---\nlabel: OK\n---\nHello');
        vscodeMock.workspace.fs.readDirectory = async dirUri => {
            const entries = await fs.readdir(dirUri.fsPath, { withFileTypes: true });
            return entries.map(e => [e.name, e.isSymbolicLink() ? 65 : e.isDirectory() ? 2 : 1]);
        };
        f.provider.getCustomSlashTemplateRootUri = () => fileUri(slashDir);
        f.state.reads.length = 0;
        const commands = await f.provider.loadCustomSlashCommandsFromDisk();
        assert.equal(commands.length, 1);
        assert.equal(commands[0].id, 'ok');
        assert.equal(f.state.reads.includes(oversized), false);
        assert.equal(f.state.reads.includes(small), true);

        // resolveLinkOpenTarget rejects percent-encoded URI schemes after decoding.
        for (const encoded of [
            '%66ile:///etc/passwd',
            `%66ile://${f.document.uri.path}`,
            '%63ommand:workbench.action.terminal.new',
            '%68ttps://example.com/',
        ]) {
            const target = await f.provider.resolveLinkOpenTarget(encoded, f.document);
            assert.equal(target.uri, null, encoded);
        }
    } finally {
        vscodeMock.workspace.isTrusted = prevTrusted;
        vscodeMock.workspace.fs.readDirectory = prevReadDir;
    }
});
