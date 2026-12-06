const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fileURLToPath, pathToFileURL } = require('node:url');
const domino = require('@mixmark-io/domino');

const dialogSource = fsSync.readFileSync(path.join(__dirname, '..', 'media/modules/ImageCleanupDialog.js'), 'utf8');
const dialogModulePromise = import(`data:text/javascript;base64,${Buffer.from(dialogSource).toString('base64')}`);

function uri(uriPath, scheme = 'file', authority = '', query = '', fragment = '') {
    const encodedPath = uriPath.split('/').map(encodeURIComponent).join('/');
    const value = `${scheme}://${authority}${encodedPath}${query ? `?${query}` : ''}${fragment ? `#${fragment}` : ''}`;
    return {
        scheme, authority, path: uriPath, query, fragment,
        fsPath: scheme === 'file' ? fileURLToPath(value) : uriPath,
        toString: () => value,
        with: changes => uri(
            changes.path ?? uriPath,
            changes.scheme ?? scheme,
            changes.authority ?? authority,
            changes.query ?? query,
            changes.fragment ?? fragment
        ),
    };
}

function fileUri(nativePath) {
    const url = pathToFileURL(nativePath);
    return uri(decodeURIComponent(url.pathname), 'file', url.host);
}

class ThemeIcon {
    constructor(id) {
        this.id = id;
    }
}

function missing(error) {
    if (error.code === 'ENOENT') {
        error.code = 'FileNotFound';
    }
    return error;
}

function createDocument(selected, text) {
    const doc = {
        uri: selected,
        languageId: 'markdown',
        version: 1,
        isDirty: true,
        isClosed: false,
        getText: () => text,
        setText: value => {
            text = value;
            doc.version++;
        },
    };
    return doc;
}

let state;

const vscodeMock = {
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    ProgressLocation: { Notification: 15 },
    ThemeIcon,
    Uri: {
        file: fileUri,
        parse: value => {
            const url = new URL(value);
            return uri(
                decodeURIComponent(url.pathname),
                url.protocol.slice(0, -1),
                url.host,
                url.search.slice(1),
                url.hash.slice(1)
            );
        },
        joinPath: (base, ...parts) => base.with({ path: path.posix.join(base.path, ...parts) }),
    },
    workspace: {
        get isTrusted() { return state.trusted; },
        get workspaceFolders() {
            return state.workspaceRoots.map(root => ({
                uri: fileUri(root),
                name: path.basename(root),
            }));
        },
        get textDocuments() { return [...state.documents.values()]; },
        getWorkspaceFolder: selected => {
            const root = state.workspaceRoots.find(
                candidate => selected.fsPath === candidate || selected.fsPath.startsWith(candidate + path.sep)
            );
            return root ? { uri: fileUri(root), name: path.basename(root) } : undefined;
        },
        getConfiguration: (section, scope) => ({
            get: (key, fallback) => {
                const scopedKey = scope ? `${scope.fsPath}::${section}.${key}` : null;
                if (scopedKey && scopedKey in state.settings) {
                    return state.settings[scopedKey];
                }
                return state.settings[`${section}.${key}`] ?? state.settings[key] ?? fallback;
            },
        }),
        findFiles: async (include, exclude, maxResults) => {
            if (state.findFilesError) {
                throw state.findFilesError;
            }
            assert.ok(typeof include === 'string' && include.startsWith('**/*.{') && include.endsWith('}'));
            const extensionPatterns = include.slice('**/*.{'.length, -1).split(',')
                .map(pattern => new RegExp(`\\.(?:${pattern})$`));
            const skipDirs = new Set(exclude && exclude.includes('node_modules') ? ['.git', '.hg', '.svn', 'node_modules'] : []);
            const files = [];
            const walk = async directory => {
                for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
                    const nativePath = path.join(directory, entry.name);
                    if (entry.isDirectory()) {
                        if (skipDirs.has(entry.name)) {
                            continue;
                        }
                        await walk(nativePath);
                    } else if (extensionPatterns.some(pattern => pattern.test(entry.name))) {
                        files.push(fileUri(nativePath));
                    }
                }
            };
            for (const root of state.workspaceRoots) {
                await walk(root);
            }
            return files.slice(0, maxResults ?? files.length);
        },
        fs: {
            stat: async selected => {
                try {
                    const entry = await fs.lstat(selected.fsPath);
                    let target = entry;
                    if (entry.isSymbolicLink()) {
                        try { target = await fs.stat(selected.fsPath); } catch {}
                    }
                    return {
                        size: target.size,
                        type: (target.isDirectory() ? 2 : (target.isFile() ? 1 : 0)) |
                            (entry.isSymbolicLink() ? 64 : 0),
                        ctime: target.ctimeMs,
                        mtime: target.mtimeMs,
                    };
                } catch (error) {
                    throw missing(error);
                }
            },
            readFile: async selected => {
                if (state.onReadFile) {
                    state.onReadFile(selected);
                }
                if (state.failedReads.has(selected.fsPath)) {
                    throw new Error('Permission denied');
                }
                try {
                    return await fs.readFile(selected.fsPath);
                } catch (error) {
                    throw missing(error);
                }
            },
            readDirectory: async selected => {
                try {
                    const entries = await fs.readdir(selected.fsPath, { withFileTypes: true });
                    return entries.map(entry => [
                        entry.name,
                        entry.isSymbolicLink() ? 64 : entry.isDirectory() ? 2 : 1,
                    ]);
                } catch (error) {
                    throw missing(error);
                }
            },
            createDirectory: async selected => {
                await fs.mkdir(selected.fsPath, { recursive: true });
            },
            writeFile: async (selected, content) => {
                await fs.writeFile(selected.fsPath, content);
            },
            delete: async (selected, options) => {
                state.deleteCalls.push({ uri: selected, options });
                if (state.failedDeletes.has(selected.fsPath)) {
                    throw new Error('Cannot move to trash');
                }
                const stat = await fs.lstat(selected.fsPath);
                if (stat.isDirectory()) {
                    assert.equal(options?.recursive, false, 'directory deletion must be non-recursive');
                    await fs.rmdir(selected.fsPath);
                } else {
                    await fs.unlink(selected.fsPath);
                }
            },
        },
    },
    window: {
        showInformationMessage: (message, ...rest) => {
            state.infoMessages.push(message);
            const hasOptions = rest[0] && typeof rest[0] === 'object';
            const options = hasOptions ? rest[0] : undefined;
            const actions = hasOptions ? rest.slice(1) : rest;
            state.infoCalls.push({ message, options, actions });
            if (state.onInfoMessage) {
                return Promise.resolve(state.onInfoMessage(message, options, actions));
            }
            return Promise.resolve(undefined);
        },
        showWarningMessage: (message, ...rest) => {
            state.warningMessages.push(message);
            const hasOptions = rest[0] && typeof rest[0] === 'object';
            const options = hasOptions ? rest[0] : undefined;
            const actions = hasOptions ? rest.slice(1) : rest;
            state.warningCalls.push({ message, options, actions });
            if (state.onWarningMessage) {
                return Promise.resolve(state.onWarningMessage(message, options, actions));
            }
            return Promise.resolve(undefined);
        },
        showErrorMessage: message => {
            state.errorMessages.push(message);
            return Promise.resolve(undefined);
        },
        withProgress: async (_options, task) => task({ report() {} }, state.token),
        createQuickPick: () => {
            const listeners = {
                selection: [],
                button: [],
                accept: [],
                hide: [],
            };
            const qp = {
                canSelectMany: false,
                ignoreFocusOut: false,
                matchOnDescription: false,
                title: '',
                placeholder: '',
                items: [],
                selectedItems: [],
                disposed: false,
                onDidChangeSelection: fn => { listeners.selection.push(fn); return { dispose() {} }; },
                onDidTriggerItemButton: fn => { listeners.button.push(fn); return { dispose() {} }; },
                onDidAccept: fn => { listeners.accept.push(fn); return { dispose() {} }; },
                onDidHide: fn => { listeners.hide.push(fn); return { dispose() {} }; },
                show: () => {
                    state.lastQuickPick = qp;
                    if (state.onQuickPickShow) {
                        state.onQuickPickShow(qp, listeners);
                    }
                },
                dispose: () => { qp.disposed = true; },
            };
            return qp;
        },
    },
    commands: {
        executeCommand: async (command, ...args) => {
            state.executedCommands.push({ command, args });
        },
    },
};

const originalLoad = Module._load;
Module._load = function (name, ...args) {
    return name === 'vscode' ? vscodeMock : originalLoad.call(this, name, ...args);
};
let findUnusedImages, deleteUnusedImages, restoreDeletedImages, runUnusedImageCleanup, formatByteSize, isSupportedImagePath;
try {
    ({
        findUnusedImages,
        deleteUnusedImages,
        restoreDeletedImages,
        runUnusedImageCleanup,
        formatByteSize,
        isSupportedImagePath,
    } = require('../out/editor/MarkdownImageCleanup'));
} finally {
    Module._load = originalLoad;
}

const uncancelled = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };

async function fixture(t, workspaceNames = ['workspace']) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-image-cleanup-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const workspaceRoots = [];
    for (const name of workspaceNames) {
        const ws = path.join(root, name);
        await fs.mkdir(ws, { recursive: true });
        workspaceRoots.push(ws);
    }
    state = {
        workspaceRoots,
        documents: new Map(),
        settings: {},
        trusted: true,
        token: uncancelled,
        failedReads: new Set(),
        failedDeletes: new Set(),
        deleteCalls: [],
        infoMessages: [],
        infoCalls: [],
        warningMessages: [],
        warningCalls: [],
        errorMessages: [],
        executedCommands: [],
        lastQuickPick: null,
        onQuickPickShow: null,
        onInfoMessage: null,
        onWarningMessage: null,
        onReadFile: null,
        findFilesError: null,
    };
    const uriAt = (relative, wsIndex = 0) => fileUri(path.join(workspaceRoots[wsIndex], relative));
    const write = async (relative, contents, wsIndex = 0) => {
        const target = uriAt(relative, wsIndex);
        await fs.mkdir(path.dirname(target.fsPath), { recursive: true });
        await fs.writeFile(target.fsPath, contents);
        return target;
    };
    const exists = async (relative, wsIndex = 0) => {
        try {
            await fs.lstat(uriAt(relative, wsIndex).fsPath);
            return true;
        } catch {
            return false;
        }
    };
    return { root, workspaceRoots, uriAt, write, exists };
}

test('helper utilities classify supported image extensions and format byte sizes', () => {
    assert.equal(isSupportedImagePath('diagram.png'), true);
    assert.equal(isSupportedImagePath('photo.JPEG'), true);
    assert.equal(isSupportedImagePath('icon.svg'), true);
    assert.equal(isSupportedImagePath('notes.md'), false);
    assert.equal(isSupportedImagePath('archive.zip'), false);

    assert.equal(formatByteSize(0), '0 B');
    assert.equal(formatByteSize(512), '512 B');
    assert.equal(formatByteSize(1536), '1.5 KB');
    assert.equal(formatByteSize(12 * 1024), '12 KB');
    assert.equal(formatByteSize(2.5 * 1024 * 1024), '2.5 MB');
});

test('document scope finds unused images and preserves images referenced via any syntax or another document', async t => {
    const f = await fixture(t);
    const doc = await f.write('docs/guide.md', [
        '![inline](images/guide/used-inline.png)',
        '![encoded](./images/guide/with%20space.jpg?v=1#top)',
        '<img src="images/guide/used-html.webp" width="200">',
        '[download link](images/guide/linked.svg)',
        '![ref][pic]',
        'Footnote[^1]',
        '',
        '[pic]: images/guide/used-ref.gif',
        '',
        '[^1]: ![note](images/guide/used-footnote.png)',
    ].join('\n'));
    await f.write('docs/other.md', '![shared](images/guide/shared-by-other.png)');

    // Dirty unsaved buffer references another image not yet saved on disk.
    const dirtyUri = await f.write('docs/draft.md', 'empty on disk');
    state.documents.set(dirtyUri.toString(), createDocument(dirtyUri, '![unsaved](images/guide/used-dirty.png)'));

    for (const name of [
        'used-inline.png',
        'with space.jpg',
        'used-html.webp',
        'linked.svg',
        'used-ref.gif',
        'used-footnote.png',
        'shared-by-other.png',
        'used-dirty.png',
        'unused-a.png',
        'nested/unused-b.jpg',
        'readme.txt',
    ]) {
        await f.write(`docs/images/guide/${name}`, Buffer.alloc(2048, 1));
    }

    const result = await findUnusedImages({ kind: 'document', uri: doc }, uncancelled);
    assert.equal(result.status, 'ok');
    assert.equal(result.scopeLabel, 'guide.md');
    assert.equal(result.singleDocument, true);
    assert.deepEqual(
        result.candidates.map(item => item.relativePath),
        ['docs/images/guide/nested/unused-b.jpg', 'docs/images/guide/unused-a.png']
    );
});

test('folder scope finds orphaned images in deleted document folders and skips .git and node_modules', async t => {
    const f = await fixture(t);
    await f.write('docs/active.md', '![ok](images/active/keep.png)');
    await f.write('docs/images/active/keep.png', 'png');
    await f.write('docs/images/deleted-doc/orphan.png', 'png');
    await f.write('docs/node_modules/pkg/logo.png', 'png');
    await f.write('docs/.git/hook.png', 'png');

    const result = await findUnusedImages({ kind: 'folder', uri: f.uriAt('docs') }, uncancelled);
    assert.equal(result.status, 'ok');
    assert.deepEqual(
        result.candidates.map(item => item.relativePath),
        ['docs/images/deleted-doc/orphan.png']
    );
});

test('selection scope combines .md files and folders without duplicate candidates', async t => {
    const f = await fixture(t);
    const doc = await f.write('docs/guide.md', '');
    await f.write('docs/images/guide/unused.png', 'png');
    await f.write('docs/images/orphan/old.png', 'png');

    const result = await findUnusedImages(
        { kind: 'selection', uris: [doc, f.uriAt('docs/images')] },
        uncancelled
    );
    assert.equal(result.status, 'ok');
    assert.deepEqual(
        result.candidates.map(item => item.relativePath),
        ['docs/images/guide/unused.png', 'docs/images/orphan/old.png']
    );
});

test('workspace scope scans configured image folders and leaves non-image-folder repo assets untouched', async t => {
    const f = await fixture(t);
    await f.write('README.md', '![hero](images/hero.png)');
    await f.write('images/hero.png', 'png');
    await f.write('images/old-banner.png', 'png');
    await f.write('docs/images/deleted-note/orphan.webp', 'webp');
    // Unrelated app asset outside configured "images" folders:
    await f.write('src/assets/app-icon.svg', '<svg></svg>');

    const result = await findUnusedImages({ kind: 'workspace' }, uncancelled);
    assert.equal(result.status, 'ok');
    assert.equal(result.scannedConfiguredFoldersOnly, true);
    assert.deepEqual(
        result.candidates.map(item => item.relativePath),
        ['docs/images/deleted-note/orphan.webp', 'images/old-banner.png']
    );
});

test('workspace scope respects custom manulDown.images.directory templates', async t => {
    const f = await fixture(t);
    state.settings['manulDown.images.directory'] = '${workspaceFolder}/media/${documentName}';
    await f.write('docs/guide.md', '![used](../media/guide/used.png)');
    await f.write('media/guide/used.png', 'png');
    await f.write('media/guide/unused.png', 'png');
    await f.write('images/unrelated.png', 'png');

    const result = await findUnusedImages({ kind: 'workspace' }, uncancelled);
    assert.equal(result.status, 'ok');
    assert.equal(result.scannedConfiguredFoldersOnly, true);
    assert.deepEqual(
        result.candidates.map(item => item.relativePath),
        ['media/guide/unused.png']
    );
});

test('safety checks abort on untrusted workspace, unreadable markdown, UTF-16 markdown, scan limits, or mid-scan edit', async t => {
    const f = await fixture(t);
    const doc = await f.write('docs/guide.md', '');
    await f.write('docs/images/guide/unused.png', 'png');

    // Untrusted workspace
    state.trusted = false;
    assert.equal((await findUnusedImages({ kind: 'document', uri: doc }, uncancelled)).status, 'untrusted');
    state.trusted = true;

    // Unreadable markdown file
    const badDoc = await f.write('docs/bad.md', 'content');
    state.failedReads.add(badDoc.fsPath);
    const unreadable = await findUnusedImages({ kind: 'document', uri: doc }, uncancelled);
    assert.equal(unreadable.status, 'incomplete');
    state.failedReads.clear();

    // UTF-16 / null-byte markdown file
    await f.write('docs/bad.md', Buffer.from([0xff, 0xfe, 0x21, 0x00]));
    const utf16 = await findUnusedImages({ kind: 'document', uri: doc }, uncancelled);
    assert.equal(utf16.status, 'incomplete');
    await fs.unlink(badDoc.fsPath);

    // Document limit exceeded
    await f.write('docs/second.md', 'hello');
    const overLimit = await findUnusedImages({ kind: 'document', uri: doc }, uncancelled, { maxMarkdownDocuments: 1 });
    assert.equal(overLimit.status, 'incomplete');

    // Open document modified while scanning
    const openDoc = createDocument(doc, '');
    state.documents.set(doc.toString(), openDoc);
    state.onReadFile = () => {
        openDoc.setText('![just-pasted](images/guide/unused.png)');
    };
    const mutated = await findUnusedImages({ kind: 'document', uri: doc }, uncancelled);
    assert.equal(mutated.status, 'incomplete');
});

test('symlinks are skipped during scanning and never deleted', async t => {
    const f = await fixture(t);
    const outsideFile = path.join(f.root, 'secret.png');
    await fs.writeFile(outsideFile, 'secret');
    const doc = await f.write('docs/guide.md', '');
    await f.write('docs/images/guide/real-unused.png', 'png');
    await fs.symlink(outsideFile, path.join(f.workspaceRoots[0], 'docs/images/guide/linked.png'));

    const result = await findUnusedImages({ kind: 'document', uri: doc }, uncancelled);
    assert.equal(result.status, 'ok');
    assert.deepEqual(
        result.candidates.map(item => item.relativePath),
        ['docs/images/guide/real-unused.png']
    );
});

test('deleteUnusedImages moves files to Trash and removes newly empty directories up to boundary', async t => {
    const f = await fixture(t);
    const doc = await f.write('docs/guide.md', '');
    await f.write('docs/images/guide/a.png', 'aaa');
    await f.write('docs/images/guide/sub/b.png', 'bbb');

    const scan = await findUnusedImages({ kind: 'document', uri: doc }, uncancelled);
    assert.equal(scan.status, 'ok');
    assert.equal(scan.candidates.length, 2);

    const deletion = await deleteUnusedImages(scan.candidates);
    assert.equal(deletion.deleted.length, 2);
    assert.equal(deletion.failed.length, 0);
    assert.equal(state.deleteCalls.length, 2);
    for (const call of state.deleteCalls) {
        assert.deepEqual(call.options, { recursive: false, useTrash: true });
    }
    // Empty sub/, guide/, and images/ are cleaned up, while docs/ (outside boundary) stays.
    assert.equal(await f.exists('docs/images/guide/sub'), false);
    assert.equal(await f.exists('docs/images/guide'), false);
    assert.equal(await f.exists('docs/images'), false);
    assert.equal(await f.exists('docs/guide.md'), true);
});

test('runUnusedImageCleanup uses a modal dialog without a text input by default and opens QuickPick only when Select Images is chosen', async t => {
    const f = await fixture(t);
    const doc = await f.write('docs/guide.md', '');
    await f.write('docs/images/guide/keep-me.png', Buffer.alloc(1024, 1));
    await f.write('docs/images/guide/delete-me.png', Buffer.alloc(2048, 2));

    // When beforeScan fails, abort with warning before scanning or deleting.
    await runUnusedImageCleanup({ kind: 'document', uri: doc }, { beforeScan: async () => false });
    assert.equal(state.warningMessages.length, 1);
    assert.equal(await f.exists('docs/images/guide/delete-me.png'), true);

    // Choose "Select Images…" in the modal confirmation, then uncheck keep-me.png in QuickPick.
    state.onWarningMessage = (message, options, actions) => {
        assert.match(message, /Move 2 unused images \(3 KB\) to the Trash\?/);
        assert.equal(options?.modal, true);
        assert.match(options?.detail || '', /delete-me\.png/);
        assert.deepEqual(actions, ['Move to Trash', 'Select Images…']);
        return 'Select Images…';
    };
    state.onQuickPickShow = (qp, listeners) => {
        assert.equal(qp.canSelectMany, true);
        assert.equal(qp.ignoreFocusOut, true);
        assert.equal(qp.items.length, 2);
        const deleteItem = qp.items.find(item => item.candidate.relativePath.endsWith('delete-me.png'));
        for (const fn of listeners.button) {
            fn({ item: deleteItem, button: deleteItem.buttons[0] });
        }
        qp.selectedItems = [deleteItem];
        for (const fn of listeners.selection) {
            fn(qp.selectedItems);
        }
        assert.match(qp.title, /1\/2 selected · 2 KB/);
        for (const fn of listeners.accept) {
            fn();
        }
    };

    await runUnusedImageCleanup({ kind: 'document', uri: doc }, { beforeScan: async () => true });
    assert.equal(state.executedCommands.length, 1);
    assert.equal(state.executedCommands[0].command, 'vscode.open');
    assert.deepEqual(state.executedCommands[0].args[1], { preview: true, preserveFocus: true });
    assert.equal(await f.exists('docs/images/guide/delete-me.png'), false);
    assert.equal(await f.exists('docs/images/guide/keep-me.png'), true);
    assert.equal(state.infoMessages.at(-1), 'Moved 1 unused image (2 KB) to the Trash.');

    // Direct 1-click "Move to Trash" on the remaining single image (no "Select Images…" button, no QuickPick).
    state.lastQuickPick = null;
    state.onWarningMessage = (message, options, actions) => {
        assert.match(message, /Move 1 unused image \(1 KB\) to the Trash\?/);
        assert.equal(options?.modal, true);
        assert.deepEqual(actions, ['Move to Trash']);
        return 'Move to Trash';
    };
    await runUnusedImageCleanup({ kind: 'document', uri: doc });
    assert.equal(state.lastQuickPick, null);
    assert.equal(await f.exists('docs/images/guide/keep-me.png'), false);
});

test('runUnusedImageCleanup delegates to custom confirmSelection for the in-editor popup', async t => {
    const f = await fixture(t);
    const doc = await f.write('docs/guide.md', '');
    await f.write('docs/images/guide/a.png', Buffer.alloc(1024, 1));
    await f.write('docs/images/guide/b.png', Buffer.alloc(1024, 2));

    let receivedScope = '';
    await runUnusedImageCleanup(
        { kind: 'document', uri: doc },
        {
            confirmSelection: async (candidates, scopeLabel) => {
                receivedScope = scopeLabel;
                assert.equal(candidates.length, 2);
                return [candidates[0]];
            },
        }
    );
    assert.equal(receivedScope, 'guide.md');
    assert.equal(state.warningCalls.length, 0);
    assert.equal(await f.exists('docs/images/guide/a.png'), false);
    assert.equal(await f.exists('docs/images/guide/b.png'), true);
});

test('ImageCleanupDialog renders thumbnails without a text input, toggles selection, previews, and confirms/cancels', async t => {
    const window = domino.createWindow('<div id="editor" tabindex="0"></div>');
    const document = window.document;
    const editor = document.getElementById('editor');
    let focused = null;
    Object.defineProperty(editor, 'focus', { value: () => { focused = editor; } });

    const originals = { window: global.window, document: global.document };
    global.window = window;
    global.document = document;
    t.after(() => {
        if (originals.window === undefined) delete global.window;
        else global.window = originals.window;
        if (originals.document === undefined) delete global.document;
        else global.document = originals.document;
    });

    const { ImageCleanupDialog } = await dialogModulePromise;
    const confirmed = [];
    const cancelled = [];
    const previewed = [];
    const dialog = new ImageCleanupDialog({
        editor,
        onConfirm: (requestId, selectedIds) => confirmed.push({ requestId, selectedIds }),
        onCancel: (requestId) => cancelled.push(requestId),
        onPreview: (requestId, imageId) => previewed.push({ requestId, imageId }),
    });

    const samplePng = 'data:image/png;base64,iVBORw0KGgo=';
    dialog.open({
        requestId: 'req-1',
        scopeLabel: 'test3.md',
        items: [
            { id: 'img-0', filename: 'a.png', location: 'images/test3', relativePath: 'images/test3/a.png', size: 1024, thumbnailUrl: samplePng },
            { id: 'img-1', filename: 'b.heic', location: 'images/test3', relativePath: 'images/test3/b.heic', size: 2048, thumbnailUrl: 'https://evil.example/x.png' },
        ],
    });

    assert.equal(dialog.isOpen, true);
    // Must not render any text input box.
    assert.equal(document.querySelectorAll('input[type="text"], input[type="search"]').length, 0);
    // Safe data URL renders an <img>, unsafe external URL falls back to extension badge.
    const imgs = document.querySelectorAll('.md-image-cleanup-thumb-img');
    assert.equal(imgs.length, 1);
    assert.equal(imgs[0].getAttribute('src'), samplePng);
    assert.equal(document.querySelector('.md-image-cleanup-thumb-badge').textContent, 'HEIC');

    // Preview button notifies host without closing dialog.
    const openButtons = document.querySelectorAll('.md-image-cleanup-open-btn');
    openButtons[0].click();
    assert.deepEqual(previewed, [{ requestId: 'req-1', imageId: 'img-0' }]);
    assert.equal(dialog.isOpen, true);

    // Uncheck second item, verify button label updates, then confirm.
    const checkboxes = document.querySelectorAll('.md-image-cleanup-checkbox');
    checkboxes[1].checked = false;
    const changeEvent = document.createEvent('Event');
    changeEvent.initEvent('change', true, true);
    checkboxes[1].dispatchEvent(changeEvent);

    const confirmBtn = document.querySelector('.md-image-cleanup-btn.danger');
    assert.equal(confirmBtn.textContent, 'Move 1 Image to Trash');
    confirmBtn.click();

    assert.equal(dialog.isOpen, false);
    assert.deepEqual(confirmed, [{ requestId: 'req-1', selectedIds: ['img-0'] }]);
    assert.equal(cancelled.length, 0);
    assert.equal(focused, editor);

    // Single-item popup omits checkboxes and Escape cancels cleanly.
    dialog.open({
        requestId: 'req-2',
        scopeLabel: 'test3.md',
        items: [
            { id: 'img-0', filename: 'only.png', location: 'images/test3', relativePath: 'images/test3/only.png', size: 512, thumbnailUrl: samplePng },
        ],
    });
    assert.equal(document.querySelectorAll('.md-image-cleanup-checkbox').length, 0);
    assert.ok(!document.querySelector('.md-image-cleanup-select-all'));
    const esc = document.createEvent('Event');
    esc.initEvent('keydown', true, true);
    esc.key = 'Escape';
    document.dispatchEvent(esc);
    assert.equal(dialog.isOpen, false);
    assert.deepEqual(cancelled, ['req-2']);
});

test('runUnusedImageCleanup offers Undo on completion notification and restores deleted files and folders', async t => {
    const f = await fixture(t);
    const doc = await f.write('docs/guide.md', '');
    const bytesA = Buffer.from([1, 2, 3, 4, 5]);
    const bytesB = Buffer.from([9, 8, 7, 6]);
    await f.write('docs/images/guide/a.png', bytesA);
    await f.write('docs/images/guide/sub/b.png', bytesB);

    let resolveNotification;
    let resolveRestored;
    const undoPromise = new Promise(resolve => { resolveNotification = resolve; });
    const restoredDone = new Promise(resolve => { resolveRestored = resolve; });
    state.onInfoMessage = (message, _options, actions) => {
        if (message.startsWith('Moved ')) {
            assert.deepEqual(actions, ['Undo']);
            return undoPromise;
        }
        if (message.startsWith('Restored ')) {
            resolveRestored(message);
        }
        return undefined;
    };

    await runUnusedImageCleanup(
        { kind: 'document', uri: doc },
        { confirmSelection: async candidates => [...candidates] }
    );

    assert.equal(await f.exists('docs/images/guide/a.png'), false);
    assert.equal(await f.exists('docs/images/guide/sub/b.png'), false);
    assert.equal(await f.exists('docs/images'), false);
    assert.equal(state.infoCalls.length, 1);
    assert.deepEqual(state.infoCalls[0].actions, ['Undo']);

    resolveNotification('Undo');
    const restoredMessage = await restoredDone;

    assert.equal(await f.exists('docs/images/guide/a.png'), true);
    assert.equal(await f.exists('docs/images/guide/sub/b.png'), true);
    assert.deepEqual(await fs.readFile(f.uriAt('docs/images/guide/a.png').fsPath), bytesA);
    assert.deepEqual(await fs.readFile(f.uriAt('docs/images/guide/sub/b.png').fsPath), bytesB);
    assert.equal(restoredMessage, 'Restored 2 images.');
});

test('Undo skips newly created files instead of overwriting them and omits Undo when size exceeds limit', async t => {
    const f = await fixture(t);
    const doc = await f.write('docs/guide.md', '');
    await f.write('docs/images/guide/a.png', 'old-a');
    await f.write('docs/images/guide/b.png', 'old-b');

    let resolveNotification;
    let resolveWarning;
    const warningDone = new Promise(resolve => { resolveWarning = resolve; });
    state.onInfoMessage = (message, _options, actions) => {
        if (message.startsWith('Moved ')) {
            assert.deepEqual(actions, ['Undo']);
            return new Promise(resolve => { resolveNotification = resolve; });
        }
        return undefined;
    };
    state.onWarningMessage = message => {
        if (message.startsWith('Restored ')) {
            resolveWarning(message);
        }
        return undefined;
    };

    await runUnusedImageCleanup(
        { kind: 'document', uri: doc },
        { confirmSelection: async candidates => [...candidates] }
    );

    // Recreate a.png with different content before pressing Undo.
    await f.write('docs/images/guide/a.png', 'new-a');
    resolveNotification('Undo');
    const warningMessage = await warningDone;

    assert.equal(await fs.readFile(f.uriAt('docs/images/guide/a.png').fsPath, 'utf8'), 'new-a');
    assert.equal(await fs.readFile(f.uriAt('docs/images/guide/b.png').fsPath, 'utf8'), 'old-b');
    assert.equal(warningMessage, 'Restored 1 of 2 images. Skipped 1 existing file.');

    // When deleted bytes exceed maxUndoBytes, no Undo button is offered.
    state.infoCalls.length = 0;
    state.onInfoMessage = null;
    await runUnusedImageCleanup(
        { kind: 'document', uri: doc },
        {
            confirmSelection: async candidates => [...candidates],
            deleteOptions: { maxUndoBytes: 4 },
        }
    );
    assert.equal(state.infoCalls.length, 1);
    assert.deepEqual(state.infoCalls[0].actions, []);
    assert.equal(await f.exists('docs/images/guide/a.png'), false);
    assert.equal(await f.exists('docs/images/guide/b.png'), false);
});

test('restoreDeletedImages rejects untrusted workspaces and symlinked parent paths', async t => {
    const f = await fixture(t);
    const doc = await f.write('docs/guide.md', '');
    await f.write('docs/images/guide/a.png', 'aaa');

    const scan = await findUnusedImages({ kind: 'document', uri: doc }, uncancelled);
    const deletion = await deleteUnusedImages(scan.candidates);
    assert.equal(deletion.canUndo, true);
    assert.equal(deletion.backups.length, 1);

    state.trusted = false;
    const untrustedRestore = await restoreDeletedImages(deletion.backups);
    assert.equal(untrustedRestore.restored.length, 0);
    assert.equal(untrustedRestore.failed.length, 1);
    assert.equal(await f.exists('docs/images/guide/a.png'), false);

    state.trusted = true;
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'manuldown-undo-escape-'));
    t.after(() => fs.rm(outsideDir, { recursive: true, force: true }));
    await fs.symlink(outsideDir, f.uriAt('docs/images').fsPath);

    const symlinkRestore = await restoreDeletedImages(deletion.backups);
    assert.equal(symlinkRestore.restored.length, 0);
    assert.equal(symlinkRestore.failed.length, 1);
    assert.deepEqual(await fs.readdir(outsideDir), []);
});
