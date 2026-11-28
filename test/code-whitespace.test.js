const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { marked } = require('marked');

const vscodeMockState = {
    configuration: new Map(),
    errors: [],
    information: [],
    writes: [],
    reads: [],
    stats: new Map(),
    fileData: new Map(),
    documentChangeListeners: [],
    configurationChangeListeners: [],
    willSaveDocumentListeners: [],
    didSaveDocumentListeners: [],
    executedCommands: [],
    externalOpens: [],
    clipboardWrites: [],
    clipboardError: null,
    quickPickCalls: [],
    saveDialogCalls: [],
    inputBoxCalls: [],
    inputBoxResponses: [],
    findFilesCalls: [],
    findFilesResponses: [],
    statCalls: [],
    statHandler: null,
    workspaceFolder: null,
    workspaceEdits: [],
    applyEditHandler: null,
    activeTextEditor: null,
    executeCommandHandler: null,
};

function resetVscodeMockState() {
    vscodeMockState.configuration.clear();
    vscodeMockState.errors.length = 0;
    vscodeMockState.information.length = 0;
    vscodeMockState.writes.length = 0;
    vscodeMockState.reads.length = 0;
    vscodeMockState.stats.clear();
    vscodeMockState.fileData.clear();
    vscodeMockState.documentChangeListeners.length = 0;
    vscodeMockState.configurationChangeListeners.length = 0;
    vscodeMockState.willSaveDocumentListeners.length = 0;
    vscodeMockState.didSaveDocumentListeners.length = 0;
    vscodeMockState.executedCommands.length = 0;
    vscodeMockState.externalOpens.length = 0;
    vscodeMockState.clipboardWrites.length = 0;
    vscodeMockState.clipboardError = null;
    vscodeMockState.quickPickCalls.length = 0;
    vscodeMockState.saveDialogCalls.length = 0;
    vscodeMockState.inputBoxCalls.length = 0;
    vscodeMockState.inputBoxResponses.length = 0;
    vscodeMockState.findFilesCalls.length = 0;
    vscodeMockState.findFilesResponses.length = 0;
    vscodeMockState.statCalls.length = 0;
    vscodeMockState.statHandler = null;
    vscodeMockState.workspaceFolder = null;
    vscodeMockState.workspaceEdits.length = 0;
    vscodeMockState.applyEditHandler = null;
    vscodeMockState.activeTextEditor = null;
    vscodeMockState.executeCommandHandler = null;
}

function addMockListener(listeners, listener) {
    listeners.push(listener);
    return {
        dispose: () => {
            const index = listeners.indexOf(listener);
            if (index >= 0) {
                listeners.splice(index, 1);
            }
        },
    };
}

function createMockUri(uriPath, scheme = 'file', authority = '') {
    const fsPath = scheme === 'file' ? uriPath : '';
    return {
        fsPath,
        path: uriPath,
        scheme,
        authority,
        toString: () => scheme === 'file'
            ? `file://${uriPath}`
            : `${scheme}://${authority}${uriPath}`,
        with: (changes) => createMockUri(
            changes.path ?? uriPath,
            changes.scheme ?? scheme,
            changes.authority ?? authority
        ),
    };
}

function loadExtensionModules() {
    const originalLoad = Module._load;
    const vscodeMock = {
        Uri: {
            file: (fsPath) => createMockUri(fsPath),
            parse: (value) => {
                const parsed = new URL(value);
                return createMockUri(parsed.pathname, parsed.protocol.slice(0, -1), parsed.host);
            },
            joinPath: (base, ...segments) => createMockUri(
                path.posix.join(base.path, ...segments),
                base.scheme,
                base.authority
            ),
        },
        Range: class Range {
            constructor(startLine, startCharacter, endLine, endCharacter) {
                this.start = { line: startLine, character: startCharacter };
                this.end = { line: endLine, character: endCharacter };
            }
        },
        TextEdit: {
            replace: (range, newText) => ({ range, newText }),
        },
        Selection: class Selection {
            constructor(anchor, active) { this.anchor = anchor; this.active = active; }
        },
        TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
        WorkspaceEdit: class WorkspaceEdit {
            constructor() {
                this.edits = [];
            }

            replace(uri, range, newText) {
                this.edits.push({ uri, range, newText });
            }
        },
        EndOfLine: {
            LF: 1,
            CRLF: 2,
        },
        TextDocumentChangeReason: {
            Undo: 1,
            Redo: 2,
        },
        TextDocumentSaveReason: {
            Manual: 1,
            AfterDelay: 2,
            FocusOut: 3,
        },
        CancellationTokenSource: class CancellationTokenSource {
            constructor() {
                this.token = { isCancellationRequested: false };
            }

            cancel() {
                this.token.isCancellationRequested = true;
            }

            dispose() {}
        },
        FileType: {
            File: 1,
            Directory: 2,
            SymbolicLink: 64,
        },
        RelativePattern: class RelativePattern {
            constructor(base, pattern) {
                this.base = base;
                this.pattern = pattern;
            }
        },
        workspace: {
            applyEdit: async (edit) => {
                vscodeMockState.workspaceEdits.push(edit);
                return vscodeMockState.applyEditHandler
                    ? vscodeMockState.applyEditHandler(edit)
                    : false;
            },
            getWorkspaceFolder: () => vscodeMockState.workspaceFolder,
            findFiles: async (...args) => {
                vscodeMockState.findFilesCalls.push(args);
                const response = vscodeMockState.findFilesResponses.shift();
                return typeof response === 'function'
                    ? response(...args)
                    : (response || []);
            },
            getConfiguration: () => ({
                get: (key, defaultValue) => vscodeMockState.configuration.get(key) ?? defaultValue,
            }),
            onDidChangeTextDocument: (listener) => addMockListener(
                vscodeMockState.documentChangeListeners,
                listener
            ),
            onDidChangeConfiguration: (listener) => addMockListener(
                vscodeMockState.configurationChangeListeners,
                listener
            ),
            onWillSaveTextDocument: (listener) => addMockListener(
                vscodeMockState.willSaveDocumentListeners,
                listener
            ),
            onDidSaveTextDocument: (listener) => addMockListener(
                vscodeMockState.didSaveDocumentListeners,
                listener
            ),
            fs: {
                stat: async (uri) => {
                    vscodeMockState.statCalls.push(uri);
                    if (typeof vscodeMockState.statHandler === 'function') {
                        return vscodeMockState.statHandler(uri);
                    }
                    const stat = vscodeMockState.stats.get(uri.path);
                    if (!stat) {
                        throw Object.assign(new Error('File not found'), { code: 'FileNotFound' });
                    }
                    return stat;
                },
                readDirectory: async (uri) => [...vscodeMockState.stats]
                    .filter(([entryPath]) => path.posix.dirname(entryPath) === uri.path)
                    .map(([entryPath, stat]) => [path.posix.basename(entryPath), stat.type]),
                createDirectory: async (uri) => {
                    vscodeMockState.stats.set(uri.path, { size: 0, type: 2 });
                },
                writeFile: async (uri, bytes) => {
                    const copy = Uint8Array.from(bytes);
                    vscodeMockState.writes.push({ uri, bytes: copy });
                    vscodeMockState.stats.set(uri.path, { size: copy.byteLength, type: 1 });
                    vscodeMockState.fileData.set(uri.path, copy);
                },
                readFile: async (uri) => {
                    vscodeMockState.reads.push(uri);
                    const bytes = vscodeMockState.fileData.get(uri.path);
                    if (!bytes) {
                        throw new Error('File not found');
                    }
                    return bytes;
                },
            },
        },
        window: {
            get activeTextEditor() { return vscodeMockState.activeTextEditor; },
            showSaveDialog: async options => { vscodeMockState.saveDialogCalls.push(options); },
            showQuickPick: async (items, options, token) => {
                vscodeMockState.quickPickCalls.push({ items, options, token });
            },
            showInputBox: async (options, token) => {
                vscodeMockState.inputBoxCalls.push({ options, token });
                const response = vscodeMockState.inputBoxResponses.shift();
                return typeof response === 'function'
                    ? response(options, token)
                    : response;
            },
            showErrorMessage: async (message) => {
                vscodeMockState.errors.push(message);
            },
            showInformationMessage: async (message) => {
                vscodeMockState.information.push(message);
            },
        },
        commands: {
            executeCommand: async (...args) => {
                vscodeMockState.executedCommands.push(args);
                return vscodeMockState.executeCommandHandler?.(...args);
            },
        },
        env: {
            clipboard: {
                writeText: async text => {
                    if (vscodeMockState.clipboardError) throw vscodeMockState.clipboardError;
                    vscodeMockState.clipboardWrites.push(text);
                },
            },
            openExternal: async (uri) => {
                vscodeMockState.externalOpens.push(uri);
                return true;
            },
        },
    };

    Module._load = function (request, parent, isMain) {
        if (request === 'vscode') {
            return vscodeMock;
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        return {
            MarkdownDocument: require('../out/editor/MarkdownDocument').MarkdownDocument,
            MarkdownEditorProvider: require('../out/editor/MarkdownEditorProvider').MarkdownEditorProvider,
        };
    } finally {
        Module._load = originalLoad;
    }
}

const { MarkdownDocument, MarkdownEditorProvider } = loadExtensionModules();

function createTextDocument(text) {
    return {
        getText: () => text,
        uri: createMockUri('/workspace/document.md'),
    };
}

function fireDocumentChange(document, reason) {
    for (const listener of [...vscodeMockState.documentChangeListeners]) {
        listener({ document, reason });
    }
}

function fireDidSaveDocument(document) {
    for (const listener of [...vscodeMockState.didSaveDocumentListeners]) {
        listener(document);
    }
}

async function fireWillSaveDocument(document, reason = 1) {
    const pendingEdits = [];
    const event = {
        document,
        reason,
        waitUntil: (thenable) => {
            pendingEdits.push(Promise.resolve(thenable));
        },
    };
    for (const listener of [...vscodeMockState.willSaveDocumentListeners]) {
        listener(event);
    }
    const editGroups = await Promise.all(pendingEdits);
    return editGroups.flat();
}

function createMutableTextDocument(initialText) {
    let text = initialText;
    let version = 1;
    const eol = initialText.includes('\r\n') ? 2 : 1;
    const savedTexts = [];
    const document = {
        getText: () => text,
        get version() {
            return version;
        },
        get eol() {
            return eol;
        },
        get lineCount() {
            return text.split('\n').length;
        },
        lineAt: (index) => ({
            text: text.split('\n')[index] ?? '',
        }),
        setText: (nextText) => {
            text = nextText;
            version++;
        },
        save: async () => {
            const edits = await fireWillSaveDocument(document);
            for (const edit of edits) {
                document.setText(edit.newText);
                fireDocumentChange(document);
            }
            savedTexts.push(text);
            fireDocumentChange(document);
            fireDidSaveDocument(document);
            return true;
        },
        uri: createMockUri('/workspace/sync-test.md'),
        savedTexts,
    };
    return document;
}

function createWebviewPanelHarness() {
    const postedMessages = [];
    let messageListener = null;
    let disposeListener = null;
    let viewStateListener = null;
    const webview = {
        options: {},
        html: '',
        onDidReceiveMessage: (listener) => {
            messageListener = listener;
            return { dispose: () => {} };
        },
        postMessage: async (message) => {
            postedMessages.push(message);
            return true;
        },
    };
    const panel = {
        webview,
        active: true,
        visible: true,
        viewColumn: 1,
        onDidChangeViewState: (listener) => {
            viewStateListener = listener;
            return { dispose: () => {} };
        },
        onDidDispose: (listener) => {
            disposeListener = listener;
            return { dispose: () => {} };
        },
    };

    return {
        panel,
        postedMessages,
        sendMessage: async (message) => {
            assert.ok(messageListener, 'Webview message listener was not registered');
            await messageListener(message);
        },
        setActive: (active) => {
            panel.active = active;
            if (viewStateListener) {
                viewStateListener({ webviewPanel: panel });
            }
        },
        dispose: () => {
            if (disposeListener) {
                disposeListener();
            }
        },
    };
}

async function createEditorSyncHarness(initialText = 'before', documentUri = null) {
    resetVscodeMockState();
    const provider = new MarkdownEditorProvider({});
    const document = createMutableTextDocument(initialText);
    if (documentUri) document.uri = documentUri;
    const webview = createWebviewPanelHarness();

    provider.explicitlyRequested = true;
    provider.getWebviewLocalResourceRoots = () => [];
    provider.getHtmlForWebview = () => '<html></html>';
    provider.keepEditorTabOpenOnExplorerClick = () => {};
    provider.htmlToMarkdown = (html) => String(html);

    await provider.resolveCustomTextEditor(document, webview.panel, {});
    return { provider, document, webview };
}

test('callout service selections are shared across documents for one window session', async t => {
    const { provider, document, webview } = await createEditorSyncHarness();
    const other = createWebviewPanelHarness();
    const otherDocument = createMutableTextDocument('Other.');
    otherDocument.uri = createMockUri('/workspace/other.md');
    await provider.resolveCustomTextEditor(otherDocument, other.panel, {});
    const readyService = async view => {
        await view.sendMessage({ type: 'ready' });
        return view.postedMessages.findLast(message => message.type === 'init').settings.calloutDefaultService;
    };
    const latestService = view => view.postedMessages.findLast(message => message.type === 'settings').settings.calloutDefaultService;
    const setDefault = service => {
        vscodeMockState.configuration.set('callout.defaultService', service);
        for (const listener of vscodeMockState.configurationChangeListeners) {
            listener({ affectsConfiguration: key => key === 'manulDown' });
        }
    };
    setDefault('mkdocs');
    assert.equal(await readyService(webview), 'mkdocs');
    setDefault('myst');
    assert.equal(latestService(webview), 'myst');
    await webview.sendMessage({ type: 'calloutServiceSelected', service: 'quarto' });
    assert.equal(latestService(webview), 'quarto');
    assert.equal(latestService(other), 'quarto');
    assert.equal(await readyService(other), 'quarto');
    await other.sendMessage({ type: 'calloutServiceSelected', service: 'gitbook' });
    await webview.sendMessage({ type: 'calloutServiceSelected', service: 'invalid' });
    setDefault('qiita');
    assert.equal(latestService(webview), 'gitbook');
    webview.dispose();
    other.dispose();
    await other.sendMessage({ type: 'calloutServiceSelected', service: 'zenn' });
    const reopened = createWebviewPanelHarness();
    t.after(() => reopened.dispose());
    await provider.resolveCustomTextEditor(document, reopened.panel, {});
    assert.equal(await readyService(reopened), 'gitbook');
    assert.equal(new MarkdownEditorProvider({}).getWebviewSettings().calloutDefaultService, 'qiita');
});

test('editor export messages open the PDF preview or the save dialog for HTML, DOCX, and Markdown ZIP', async t => {
    const { provider, document, webview } = await createEditorSyncHarness();
    t.after(() => webview.dispose());
    const previews = [];
    provider.pdfPreviewProvider = { open: async source => { previews.push(source); } };
    await webview.sendMessage({ type: 'openPdfPreview' });
    assert.deepEqual(previews, [document]);
    assert.deepEqual(vscodeMockState.saveDialogCalls, []);
    await webview.sendMessage({ type: 'exportHtml' });
    await webview.sendMessage({ type: 'exportWord' });
    await webview.sendMessage({ type: 'exportMarkdownZip' });
    assert.deepEqual(vscodeMockState.quickPickCalls, []);
    assert.deepEqual(vscodeMockState.saveDialogCalls.map(dialog => dialog.defaultUri.path), [
        document.uri.path.replace(/\.md$/, '.html'),
        document.uri.path.replace(/\.md$/, '.docx'),
        document.uri.path.replace(/\.md$/, '.zip'),
    ]);
    assert.deepEqual(vscodeMockState.errors, []);
});

test('opening a new WYSIWYG editor restores source selection after its ready handshake', async () => {
    const source = '# Heading\n\nSecond **paragraph**.\n';
    const { provider, document, webview } = await createEditorSyncHarness(source);
    document.offsetAt = position => position;
    const active = source.indexOf('paragraph') + 4;
    try {
        await provider.openWysiwygEditor({ document, selection: { anchor: active, active } });
        assert.equal(webview.postedMessages.some(message => message.type === 'restoreEditorSelection'), false,
            'The selection must wait for initial content, rather than target an empty Webview');
        await webview.sendMessage({ type: 'ready' });
        const init = webview.postedMessages.find(message => message.type === 'init');
        const { MarkdownSelectionMap } = require('../out/editor/MarkdownSelection');
        assert.deepEqual(new MarkdownSelectionMap(new MarkdownDocument(document), source).toSource(init.selection), { anchor: active, active });
        assert.equal(document.getText(), source);
        assert.deepEqual(document.savedTexts, []);
    } finally { webview.dispose(); }
});

test('opening a retained WYSIWYG editor sends a new selection without reinitializing content', async () => {
    const source = 'First.\n\nSecond paragraph.\n';
    const { provider, document, webview } = await createEditorSyncHarness(source);
    document.offsetAt = position => position;
    try {
        await webview.sendMessage({ type: 'ready' });
        const active = source.indexOf('Second') + 3;
        await provider.openWysiwygEditor({ document, selection: { anchor: active + 2, active } });
        const restore = webview.postedMessages.find(message => message.type === 'restoreEditorSelection');
        assert.ok(restore);
        assert.ok(restore.selection.anchor > restore.selection.active, 'Selection direction is preserved');
        assert.equal(webview.postedMessages.filter(message => message.type === 'init').length, 1);
    } finally { webview.dispose(); }
});

test('switching to source waits for the latest edit before opening and revealing its caret', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('Old.\n\nDraft **word**.\n');
    const source = 'Old.\n\nDraft **latest**.\n';
    const { MarkdownSelectionMap } = require('../out/editor/MarkdownSelection');
    const active = source.indexOf('latest') + 3;
    const rendered = new MarkdownSelectionMap(new MarkdownDocument(createTextDocument(source)), source).toRendered({ anchor: active, active });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    provider.updateTextDocument = async (_document, markdown) => {
        await gate;
        document.setText(markdown);
        fireDocumentChange(document);
        return true;
    };
    document.positionAt = offset => ({ line: 0, character: offset });
    const reveals = [];
    const textEditor = { document, revealRange: (...args) => reveals.push(args) };
    vscodeMockState.executeCommandHandler = (command, _uri, viewType) => {
        if (command === 'vscode.openWith' && viewType === 'default') {
            assert.equal(document.getText(), source);
            vscodeMockState.activeTextEditor = textEditor;
        }
    };
    try {
        const switching = provider.openTextEditor(document.uri);
        await waitFor(() => webview.postedMessages.some(message => message.type === 'prepareSyncSnapshot'), 'No switch snapshot requested');
        const request = webview.postedMessages.find(message => message.type === 'prepareSyncSnapshot');
        assert.equal(request.reason, 'editorSwitch');
        await webview.sendMessage({ type: 'syncSnapshot', requestId: request.requestId, content: source, revision: 1, selection: rendered });
        assert.equal(vscodeMockState.executedCommands.some(args => args[0] === 'vscode.openWith'), false);
        release();
        await switching;
        assert.deepEqual(textEditor.selection.active, { line: 0, character: active });
        assert.equal(reveals.length, 1);
        assert.deepEqual(document.savedTexts, [], 'Switching updates the buffer without saving to disk');
    } finally { release(); webview.dispose(); }
});

test('failed synchronization keeps the WYSIWYG editor open when switching to source', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('Original.\n');
    provider.updateTextDocument = async () => false;
    try {
        const switching = provider.openTextEditor(document.uri);
        await waitFor(() => webview.postedMessages.some(message => message.type === 'prepareSyncSnapshot'), 'No switch snapshot requested');
        const request = webview.postedMessages.find(message => message.type === 'prepareSyncSnapshot');
        await webview.sendMessage({ type: 'syncSnapshot', requestId: request.requestId, content: 'New edit.\n', revision: 1, selection: { anchor: 4, active: 4 } });
        await switching;
        assert.equal(document.getText(), 'Original.\n');
        assert.equal(vscodeMockState.executedCommands.some(args => args[0] === 'vscode.openWith'), false);
        assert.match(vscodeMockState.errors.at(-1), /before switching editors/);
    } finally { webview.dispose(); }
});

test('switching refreshes the caret snapshot when newer input arrives during synchronization', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('Before.\n');
    const source = 'Longer latest **text**.\n';
    const { MarkdownSelectionMap } = require('../out/editor/MarkdownSelection');
    const active = source.indexOf('text') + 2;
    const selection = new MarkdownSelectionMap(new MarkdownDocument(createTextDocument(source)), source).toRendered({ anchor: active, active });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    provider.updateTextDocument = async (_document, markdown) => {
        await gate;
        document.setText(markdown);
        fireDocumentChange(document);
        return true;
    };
    document.positionAt = offset => ({ line: 0, character: offset });
    const textEditor = { document, revealRange() {} };
    vscodeMockState.activeTextEditor = textEditor;
    try {
        const switching = provider.openTextEditor(document.uri);
        await waitFor(() => webview.postedMessages.some(message => message.type === 'prepareSyncSnapshot'), 'No switch snapshot requested');
        const request = webview.postedMessages.find(message => message.type === 'prepareSyncSnapshot');
        await webview.sendMessage({ type: 'syncSnapshot', requestId: request.requestId, content: 'First edit.\n', revision: 1, selection: { anchor: 4, active: 4 } });
        await webview.sendMessage({ type: 'update', content: source, revision: 2 });
        release();
        await waitFor(() => webview.postedMessages.filter(message => message.type === 'prepareSyncSnapshot').length === 2, 'The stale caret was not requested again');
        const refresh = webview.postedMessages.filter(message => message.type === 'prepareSyncSnapshot').at(-1);
        await webview.sendMessage({ type: 'syncSnapshot', requestId: refresh.requestId, content: source, revision: 2, selection });
        await switching;
        assert.equal(document.getText(), source);
        assert.deepEqual(textEditor.selection.active, { line: 0, character: active });
    } finally { release(); webview.dispose(); }
});

test('an unchanged round trip retains the exact source caret inside a link URL', async () => {
    const source = 'Before [label](https://example.com/path) after.\n';
    const { provider, document, webview } = await createEditorSyncHarness(source);
    document.offsetAt = position => position;
    document.positionAt = offset => ({ line: 0, character: offset });
    const active = source.indexOf('example.com') + 4;
    const textEditor = { document, selection: { anchor: active, active }, revealRange() {} };
    try {
        await provider.openWysiwygEditor(textEditor);
        await webview.sendMessage({ type: 'ready' });
        const init = webview.postedMessages.find(message => message.type === 'init');
        vscodeMockState.activeTextEditor = textEditor;
        const switching = provider.openTextEditor(document.uri);
        await waitFor(() => webview.postedMessages.some(message => message.type === 'prepareSyncSnapshot'), 'No switch snapshot requested');
        const request = webview.postedMessages.find(message => message.type === 'prepareSyncSnapshot');
        await webview.sendMessage({ type: 'syncSnapshot', requestId: request.requestId, content: init.content, revision: 0, selection: init.selection });
        await switching;
        assert.deepEqual(textEditor.selection.active, { line: 0, character: active });
        assert.equal(document.getText(), source);
    } finally { webview.dispose(); }
});

test('copying Markdown through the host writes text without changing the document', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('Original document\n');
    delete provider.htmlToMarkdown;
    await webview.sendMessage({ type: 'copyMarkdown', html: '<p><strong>selected</strong> <a href="./note.md">link</a></p>' });
    assert.deepEqual(vscodeMockState.clipboardWrites, ['**selected** [link](./note.md)']);
    assert.equal(document.getText(), 'Original document\n');
    assert.deepEqual(document.savedTexts, []);
    assert.deepEqual(vscodeMockState.writes, []);
    for (const html of [null, 42, '']) await webview.sendMessage({ type: 'copyMarkdown', html });
    assert.equal(vscodeMockState.clipboardWrites.length, 1);
    webview.setActive(false);
    await webview.sendMessage({ type: 'copyMarkdown', html: '<p>background</p>' });
    assert.equal(vscodeMockState.clipboardWrites.length, 1, 'inactive panel cannot overwrite clipboard');
    webview.setActive(true);
    await webview.sendMessage({ type: 'copyMarkdown', html: '<p>' + 'a'.repeat(2 * 1024 * 1024) + '</p>' });
    assert.equal(vscodeMockState.clipboardWrites.length, 1, 'oversized HTML payload is ignored');
    webview.dispose();
});

test('Markdown copy keybindings follow body focus and are cleared when the panel deactivates or closes', async () => {
    const { webview } = await createEditorSyncHarness();
    const focusContext = () => vscodeMockState.executedCommands.filter(args => args[0] === 'setContext' && args[1] === 'manulDown.editorTextFocus').at(-1)?.[2];
    await webview.sendMessage({ type: 'markdownCopyFocus', focused: true });
    assert.equal(focusContext(), true);
    await webview.sendMessage({ type: 'markdownCopyFocus', focused: false });
    assert.equal(focusContext(), false);
    await webview.sendMessage({ type: 'markdownCopyFocus', focused: true });
    webview.setActive(false);
    assert.equal(focusContext(), false);
    await webview.sendMessage({ type: 'markdownCopyFocus', focused: true });
    assert.equal(focusContext(), false, 'inactive webviews cannot enable the shortcut');
    webview.setActive(true);
    assert.deepEqual(webview.postedMessages.at(-1), { type: 'requestMarkdownCopyFocus' });
    await webview.sendMessage({ type: 'markdownCopyFocus', focused: true });
    assert.equal(focusContext(), true);
    webview.dispose();
    assert.equal(focusContext(), false);
    await webview.sendMessage({ type: 'markdownCopyFocus', focused: true });
    assert.equal(focusContext(), false, 'late messages from a disposed panel are ignored');
});

test('focus messages from another ManulDown pane cannot clear the active pane focus', async () => {
    const { provider, webview } = await createEditorSyncHarness();
    const other = createWebviewPanelHarness();
    other.panel.active = false;
    const otherDocument = createMutableTextDocument('other');
    otherDocument.uri = createMockUri('/workspace/other.md');
    await provider.resolveCustomTextEditor(otherDocument, other.panel, {});
    await webview.sendMessage({ type: 'markdownCopyFocus', focused: true });
    await other.sendMessage({ type: 'markdownCopyFocus', focused: false });
    assert.deepEqual(vscodeMockState.executedCommands.at(-1), ['setContext', 'manulDown.editorTextFocus', true]);
    await other.sendMessage({ type: 'markdownCopyFocus', focused: true });
    assert.deepEqual(vscodeMockState.executedCommands.at(-1), ['setContext', 'manulDown.editorTextFocus', true]);
    other.dispose();
    webview.dispose();
});

test('Markdown clipboard failures report an error without modifying the document', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('Original document\n');
    delete provider.htmlToMarkdown;
    vscodeMockState.clipboardError = new Error('Clipboard unavailable');
    await webview.sendMessage({ type: 'copyMarkdown', html: '<p>selected</p>' });
    assert.deepEqual(vscodeMockState.errors, ['Could not copy the selection as Markdown.']);
    assert.deepEqual(vscodeMockState.clipboardWrites, []);
    assert.equal(document.getText(), 'Original document\n');
    assert.deepEqual(document.savedTexts, []);
    webview.dispose();
});

async function waitFor(condition, message) {
    for (let attempt = 0; attempt < 50; attempt++) {
        if (condition()) {
            return;
        }
        await new Promise((resolve) => setImmediate(resolve));
    }
    assert.fail(message);
}

async function waitForTimeout(condition, message, timeoutMs = 1000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (condition()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(message);
}

test('inline link input resolves URLs host-side without opening native UI', async () => {
    resetVscodeMockState();
    const provider = new MarkdownEditorProvider({});
    const result = await provider.workspaceLinkPicker.resolveLinkInput(
        createTextDocument(''),
        'HTTPS://Example.COM/docs'
    );

    assert.deepEqual(result, {
        kind: 'external',
        href: 'https://example.com/docs',
        label: 'https://example.com/docs',
    });
    assert.equal(vscodeMockState.findFilesCalls.length, 0);
    assert.equal(vscodeMockState.quickPickCalls.length, 0);
    assert.equal(vscodeMockState.inputBoxCalls.length, 0);
});

test('inline link input rejects dangerous URLs without opening file search', async () => {
    resetVscodeMockState();
    const provider = new MarkdownEditorProvider({});
    const result = await provider.workspaceLinkPicker.resolveLinkInput(
        createTextDocument(''),
        'file:///tmp/secret'
    );

    assert.equal(result, null);
    assert.equal(vscodeMockState.findFilesCalls.length, 0);
    assert.equal(vscodeMockState.quickPickCalls.length, 0);
    assert.equal(vscodeMockState.inputBoxCalls.length, 0);
});

test('inline file suggestions rank literal workspace matches and exclude unsafe targets', async (t) => {
    if (process.platform === 'win32') {
        t.skip('The lightweight URI mock does not emulate Windows vscode.Uri.file paths.');
        return;
    }
    resetVscodeMockState();
    const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'manuldown-suggestions-'));
    const workspaceRoot = path.join(temporaryRoot, 'workspace');
    const docsRoot = path.join(workspaceRoot, 'docs');
    const outsideRoot = path.join(temporaryRoot, 'outside');
    const documentPath = path.join(docsRoot, 'current.md');
    const candidatePaths = [
        path.join(docsRoot, 'my-test3.md'),
        path.join(workspaceRoot, 'test3', 'notes.md'),
        path.join(docsRoot, 'test3-guide.md'),
        path.join(docsRoot, 'test3.md'),
    ];
    const directoryCandidate = path.join(docsRoot, 'test3-directory');
    const unsafeCandidate = path.join(docsRoot, 'test3-secret.md');
    fs.mkdirSync(docsRoot, { recursive: true });
    fs.mkdirSync(path.dirname(candidatePaths[1]), { recursive: true });
    fs.mkdirSync(outsideRoot, { recursive: true });
    fs.writeFileSync(documentPath, '# current\n');
    for (const candidatePath of candidatePaths) {
        fs.writeFileSync(candidatePath, '# candidate\n');
        vscodeMockState.stats.set(candidatePath, { size: 12, type: 1 });
    }
    fs.mkdirSync(directoryCandidate);
    vscodeMockState.stats.set(directoryCandidate, { size: 0, type: 2 });
    const outsideFile = path.join(outsideRoot, 'secret.md');
    fs.writeFileSync(outsideFile, '# secret\n');
    fs.symlinkSync(outsideFile, unsafeCandidate);
    t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));

    vscodeMockState.workspaceFolder = {
        uri: createMockUri(workspaceRoot),
        name: 'workspace',
        index: 0,
    };
    vscodeMockState.findFilesResponses.push([
        ...candidatePaths.map((candidatePath) => createMockUri(candidatePath)),
        createMockUri(directoryCandidate),
        createMockUri(unsafeCandidate),
    ]);
    const provider = new MarkdownEditorProvider({});
    const token = { isCancellationRequested: false };
    const suggestions = await provider.workspaceLinkPicker.searchWorkspaceFiles(
        { uri: createMockUri(documentPath) },
        'TeSt3',
        token
    );

    assert.deepEqual(
        suggestions.map((item) => item.label),
        ['test3.md', 'test3-guide.md', 'my-test3.md', 'notes.md']
    );
    assert.deepEqual(
        suggestions.map((item) => item.path),
        ['./test3.md', './test3-guide.md', './my-test3.md', '../test3/notes.md']
    );
    assert.equal(JSON.stringify(suggestions).includes(temporaryRoot), true);
    assert.equal(
        JSON.stringify(suggestions.map(({ label, path: suggestionPath }) => ({
            label,
            path: suggestionPath,
        }))).includes(temporaryRoot),
        false
    );
    assert.equal(vscodeMockState.findFilesCalls[0][0].pattern, '**/*');
    assert.equal(vscodeMockState.findFilesCalls[0][2], 2000);
    assert.equal(vscodeMockState.findFilesCalls[0][3], token);

    assert.deepEqual(
        await provider.workspaceLinkPicker.resolveWorkspaceFileSuggestion(
            { uri: createMockUri(documentPath) },
            createMockUri(candidatePaths[3]),
            token
        ),
        {
            kind: 'workspace',
            href: './test3.md',
            label: 'test3',
        }
    );
    fs.unlinkSync(candidatePaths[3]);
    fs.symlinkSync(outsideFile, candidatePaths[3]);
    assert.equal(
        await provider.workspaceLinkPicker.resolveWorkspaceFileSuggestion(
            { uri: createMockUri(documentPath) },
            createMockUri(candidatePaths[3]),
            token
        ),
        null
    );

    assert.deepEqual(
        await provider.workspaceLinkPicker.searchWorkspaceFiles(
            { uri: createMockUri(documentPath) },
            'x'.repeat(257),
            token
        ),
        []
    );
    assert.equal(vscodeMockState.findFilesCalls.length, 1);
});

test('remote inline file suggestions share a bounded cancellation-aware stat budget', async () => {
    resetVscodeMockState();
    const workspaceRoot = '/workspace';
    const authority = 'remote-host';
    const createRemoteUri = (uriPath) =>
        createMockUri(uriPath, 'vscode-remote', authority);
    vscodeMockState.workspaceFolder = {
        uri: createRemoteUri(workspaceRoot),
        name: 'workspace',
        index: 0,
    };
    vscodeMockState.stats.set(workspaceRoot, { size: 0, type: 2 });

    const candidates = Array.from({ length: 80 }, (_, candidateIndex) => {
        const segments = [
            `candidate-${candidateIndex}`,
            ...Array.from({ length: 18 }, (_, segmentIndex) => `depth-${segmentIndex}`),
        ];
        let componentPath = workspaceRoot;
        for (const segment of segments) {
            componentPath = path.posix.join(componentPath, segment);
            vscodeMockState.stats.set(componentPath, { size: 0, type: 2 });
        }
        const candidatePath = path.posix.join(
            componentPath,
            `test3-${candidateIndex}.md`
        );
        vscodeMockState.stats.set(candidatePath, { size: 0, type: 64 });
        return createRemoteUri(candidatePath);
    });
    vscodeMockState.findFilesResponses.push(candidates);

    const provider = new MarkdownEditorProvider({});
    const suggestions = await provider.workspaceLinkPicker.searchWorkspaceFiles(
        { uri: createRemoteUri('/workspace/docs/current.md') },
        'test3',
        { isCancellationRequested: false }
    );

    assert.deepEqual(suggestions, []);
    assert.ok(vscodeMockState.statCalls.length <= 1024);
    assert.equal(vscodeMockState.findFilesCalls.length, 1);
});

test('remote relative link validation stops between path components after cancellation', async () => {
    resetVscodeMockState();
    const authority = 'remote-host';
    const createRemoteUri = (uriPath) =>
        createMockUri(uriPath, 'vscode-remote', authority);
    vscodeMockState.workspaceFolder = {
        uri: createRemoteUri('/workspace'),
        name: 'workspace',
        index: 0,
    };
    for (const [uriPath, type] of [
        ['/workspace', 2],
        ['/workspace/depth-1', 2],
        ['/workspace/depth-1/depth-2', 2],
        ['/workspace/depth-1/depth-2/target.md', 1],
    ]) {
        vscodeMockState.stats.set(uriPath, { size: type === 1 ? 8 : 0, type });
    }
    const token = { isCancellationRequested: false };
    vscodeMockState.statHandler = (uri) => {
        const stat = vscodeMockState.stats.get(uri.path);
        if (!stat) throw new Error('File not found');
        if (vscodeMockState.statCalls.length === 2) {
            token.isCancellationRequested = true;
        }
        return stat;
    };

    const provider = new MarkdownEditorProvider({});
    assert.equal(
        await provider.workspaceLinkPicker.resolveWorkspaceRelativePath(
            { uri: createRemoteUri('/workspace/docs/current.md') },
            '../depth-1/depth-2/target.md',
            token
        ),
        null
    );
    assert.equal(vscodeMockState.statCalls.length, 2);
});

test('pasted absolute path resolution returns only an encoded in-workspace relative href', async (t) => {
    if (process.platform === 'win32') {
        t.skip('The lightweight URI mock does not emulate Windows vscode.Uri.file paths.');
        return;
    }
    resetVscodeMockState();
    const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'manuldown-path-paste-'));
    const workspaceRoot = path.join(temporaryRoot, 'workspace');
    const docsRoot = path.join(workspaceRoot, 'docs');
    const outsideRoot = path.join(temporaryRoot, 'outside');
    const documentPath = path.join(docsRoot, 'current.md');
    const targetPath = path.join(docsRoot, 'read me#1.md');
    const outsidePath = path.join(outsideRoot, 'secret.md');
    fs.mkdirSync(docsRoot, { recursive: true });
    fs.mkdirSync(outsideRoot, { recursive: true });
    fs.writeFileSync(documentPath, '# current\n');
    fs.writeFileSync(targetPath, '# target\n');
    fs.writeFileSync(outsidePath, '# secret\n');
    t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));

    vscodeMockState.workspaceFolder = {
        uri: createMockUri(workspaceRoot),
        name: 'workspace',
        index: 0,
    };
    vscodeMockState.stats.set(targetPath, { size: 9, type: 1 });
    const provider = new MarkdownEditorProvider({});
    const result = await provider.workspaceLinkPicker.resolvePastedAbsolutePath(
        { uri: createMockUri(documentPath) },
        targetPath
    );

    assert.deepEqual(result, {
        kind: 'workspace',
        href: './read%20me%231.md',
        label: 'read me#1.md',
    });
    assert.equal(JSON.stringify(result).includes(temporaryRoot), false);
    assert.equal(vscodeMockState.statCalls.length, 2);

    vscodeMockState.statCalls.length = 0;
    assert.deepEqual(
        await provider.workspaceLinkPicker.resolveLinkInput(
            { uri: createMockUri(documentPath) },
            targetPath
        ),
        result
    );
    assert.equal(vscodeMockState.statCalls.length, 2);

    vscodeMockState.statCalls.length = 0;
    assert.deepEqual(
        await provider.workspaceLinkPicker.resolveLinkInput(
            { uri: createMockUri(documentPath) },
            './read%20me%231.md'
        ),
        {
            kind: 'workspace',
            href: './read%20me%231.md',
            label: 'read me#1',
        }
    );
    assert.equal(vscodeMockState.statCalls.length, 2);

    vscodeMockState.statCalls.length = 0;
    assert.equal(
        await provider.workspaceLinkPicker.resolveLinkInput(
            { uri: createMockUri(documentPath) },
            '../../outside/secret.md'
        ),
        null
    );
    assert.equal(vscodeMockState.statCalls.length, 0);
    assert.equal(
        await provider.workspaceLinkPicker.resolveLinkInput(
            { uri: createMockUri(documentPath) },
            './read%0Ame.md'
        ),
        null
    );

    vscodeMockState.statCalls.length = 0;
    assert.equal(
        await provider.workspaceLinkPicker.resolvePastedAbsolutePath(
            { uri: createMockUri(documentPath) },
            outsidePath
        ),
        null
    );
    assert.equal(
        vscodeMockState.statCalls.length,
        0,
        'Outside paths must be rejected before any workspace.fs.stat call'
    );

    vscodeMockState.stats.set(docsRoot, { size: 0, type: 2 });
    assert.equal(
        await provider.workspaceLinkPicker.resolvePastedAbsolutePath(
            { uri: createMockUri(documentPath) },
            docsRoot
        ),
        null
    );

    const escapingLinkPath = path.join(docsRoot, 'escape.md');
    fs.symlinkSync(outsidePath, escapingLinkPath);
    vscodeMockState.statCalls.length = 0;
    assert.equal(
        await provider.workspaceLinkPicker.resolvePastedAbsolutePath(
            { uri: createMockUri(documentPath) },
            escapingLinkPath
        ),
        null
    );
    assert.equal(vscodeMockState.statCalls.length, 0);
    assert.equal(
        await provider.workspaceLinkPicker.resolveLinkInput(
            { uri: createMockUri(documentPath) },
            './escape.md'
        ),
        null
    );

    const inWorkspaceLinkPath = path.join(docsRoot, 'linked.md');
    fs.symlinkSync(targetPath, inWorkspaceLinkPath);
    vscodeMockState.stats.set(inWorkspaceLinkPath, { size: 9, type: 65 });
    assert.equal(
        await provider.workspaceLinkPicker.resolvePastedAbsolutePath(
            { uri: createMockUri(documentPath) },
            inWorkspaceLinkPath
        ),
        null
    );

    vscodeMockState.statCalls.length = 0;
    assert.equal(
        await provider.workspaceLinkPicker.resolvePastedAbsolutePath(
            { uri: createMockUri('/workspace/current.md', 'vscode-remote', 'host') },
            targetPath
        ),
        null
    );
    assert.equal(vscodeMockState.statCalls.length, 0);
});

test('pasted path protocol ignores attacker-provided roots and hrefs', async () => {
    const { provider, document, webview } = await createEditorSyncHarness();
    const resolverCalls = [];
    provider.workspaceLinkPicker.resolvePastedAbsolutePath = async (resolvedDocument, pathText) => {
        resolverCalls.push({ resolvedDocument, pathText });
        return {
            kind: 'workspace',
            href: './safe%20target.md',
            label: 'safe target.md',
        };
    };

    try {
        await webview.sendMessage({
            type: 'requestPastedPathLink',
            requestId: 'pasted-path-link-1-1',
            pathText: '/workspace/safe target.md',
            root: '/',
            documentUri: 'file:///tmp/attacker.md',
            allowOutside: true,
            href: 'javascript:alert(1)',
        });
        assert.equal(resolverCalls.length, 1);
        assert.equal(resolverCalls[0].resolvedDocument, document);
        assert.equal(resolverCalls[0].pathText, '/workspace/safe target.md');
        assert.deepEqual(webview.postedMessages.at(-1), {
            type: 'pastedPathLinkResolved',
            requestId: 'pasted-path-link-1-1',
            linkKind: 'workspace',
            href: './safe%20target.md',
        });

        await webview.sendMessage({
            type: 'requestPastedPathLink',
            requestId: 'invalid',
            pathText: '/workspace/secret.md',
        });
        assert.equal(resolverCalls.length, 1);
        assert.deepEqual(webview.postedMessages.at(-1), {
            type: 'pastedPathLinkRejected',
            requestId: 'invalid',
        });

        provider.workspaceLinkPicker.resolvePastedAbsolutePath = async () => null;
        await webview.sendMessage({
            type: 'requestPastedPathLink',
            requestId: 'pasted-path-link-1-2',
            pathText: '/outside/not-allowed.md',
        });
        assert.deepEqual(webview.postedMessages.at(-1), {
            type: 'pastedPathLinkRejected',
            requestId: 'pasted-path-link-1-2',
        });
    } finally {
        webview.dispose();
    }
});

test('obsolete native workspace-picker messages are ignored', async () => {
    const { webview } = await createEditorSyncHarness();
    try {
        const postedMessageCount = webview.postedMessages.length;
        await webview.sendMessage({
            type: 'requestWorkspaceLink',
            requestId: 'workspace-link-1-1',
            uri: 'file:///tmp/secret',
            root: '/tmp',
            glob: '**/*',
            url: 'javascript:alert(1)',
            href: 'command:workbench.action.openSettings',
            label: '<img src=x onerror=alert(1)>',
        });
        assert.equal(webview.postedMessages.length, postedMessageCount);
    } finally {
        webview.dispose();
    }
});

test('workspace suggestion protocol coalesces searches and resolves only host-held candidates', async () => {
    const { provider, document, webview } = await createEditorSyncHarness();
    const hostCandidateUri = createMockUri('/workspace/test3.md');
    const searchCalls = [];
    let finishFirstSearch;
    let finishSecondSearch;
    let concurrentSearches = 0;
    let maxConcurrentSearches = 0;
    provider.workspaceLinkPicker.searchWorkspaceFiles = async (
        resolvedDocument,
        query,
        token
    ) => {
        concurrentSearches++;
        maxConcurrentSearches = Math.max(maxConcurrentSearches, concurrentSearches);
        searchCalls.push({ resolvedDocument, query, token });
        return new Promise((resolve) => {
            const finish = (items) => {
                concurrentSearches--;
                resolve(items);
            };
            if (searchCalls.length === 1) {
                finishFirstSearch = finish;
            } else {
                finishSecondSearch = finish;
            }
        });
    };

    try {
        await webview.sendMessage({
            type: 'requestWorkspaceLinkSuggestions',
            requestId: 'workspace-link-suggest-1-1',
            query: 'test',
            root: '/',
            glob: '**/secret*',
            href: 'javascript:alert(1)',
        });
        await waitFor(() => searchCalls.length === 1, 'The first suggestion search did not start');
        await webview.sendMessage({
            type: 'requestWorkspaceLinkSuggestions',
            requestId: 'workspace-link-suggest-1-2',
            query: 'test3',
            documentUri: 'file:///tmp/attacker.md',
        });
        assert.equal(searchCalls.length, 1);
        assert.equal(searchCalls[0].token.isCancellationRequested, true);

        finishFirstSearch([{
            uri: createMockUri('/workspace/stale.md'),
            path: './stale.md',
            label: 'stale.md',
        }]);
        await waitFor(() => searchCalls.length === 2, 'The latest suggestion search did not start');
        assert.equal(maxConcurrentSearches, 1);
        assert.equal(searchCalls[1].resolvedDocument, document);
        assert.equal(searchCalls[1].query, 'test3');

        finishSecondSearch([{
            uri: hostCandidateUri,
            path: './test3.md',
            label: 'test3.md',
        }]);
        await waitFor(
            () => webview.postedMessages.some((message) =>
                message.type === 'workspaceLinkSuggestions' &&
                message.requestId === 'workspace-link-suggest-1-2'
            ),
            'The latest suggestion response was not posted'
        );
        assert.equal(
            webview.postedMessages.some((message) =>
                message.type === 'workspaceLinkSuggestions' &&
                message.requestId === 'workspace-link-suggest-1-1'
            ),
            false
        );
        assert.deepEqual(webview.postedMessages.at(-1), {
            type: 'workspaceLinkSuggestions',
            requestId: 'workspace-link-suggest-1-2',
            query: 'test3',
            items: [{
                candidateId: 'candidate-1',
                label: 'test3.md',
                path: './test3.md',
            }],
        });
        assert.equal(JSON.stringify(webview.postedMessages.at(-1)).includes('/workspace/'), false);

        const resolutionCalls = [];
        provider.workspaceLinkPicker.resolveWorkspaceFileSuggestion = async (
            resolvedDocument,
            candidateUri,
            token
        ) => {
            resolutionCalls.push({ resolvedDocument, candidateUri, token });
            return {
                kind: 'workspace',
                href: './test3.md',
                label: 'test3',
            };
        };
        await webview.sendMessage({
            type: 'resolveWorkspaceLinkSuggestion',
            requestId: 'workspace-link-9-1',
            searchRequestId: 'workspace-link-suggest-1-2',
            candidateId: 'candidate-1',
            uri: 'file:///tmp/attacker.md',
            path: '../../secret.md',
            href: 'javascript:alert(1)',
        });
        assert.equal(resolutionCalls.length, 1);
        assert.equal(resolutionCalls[0].resolvedDocument, document);
        assert.equal(resolutionCalls[0].candidateUri, hostCandidateUri);
        assert.deepEqual(webview.postedMessages.at(-1), {
            type: 'workspaceLinkSelected',
            requestId: 'workspace-link-9-1',
            linkKind: 'workspace',
            href: './test3.md',
            label: 'test3',
        });

        await webview.sendMessage({
            type: 'resolveWorkspaceLinkSuggestion',
            requestId: 'workspace-link-9-2',
            searchRequestId: 'workspace-link-suggest-1-2',
            candidateId: 'candidate-1',
        });
        assert.equal(resolutionCalls.length, 1);
        assert.deepEqual(webview.postedMessages.at(-1), {
            type: 'workspaceLinkCancelled',
            requestId: 'workspace-link-9-2',
        });
    } finally {
        webview.dispose();
    }
});

test('inline link input protocol trusts only the current document and host resolver', async () => {
    const { provider, document, webview } = await createEditorSyncHarness();
    const resolverCalls = [];
    provider.workspaceLinkPicker.resolveLinkInput = async (resolvedDocument, input) => {
        resolverCalls.push({ resolvedDocument, input });
        return {
            kind: 'external',
            href: 'https://example.com/docs',
            label: 'https://example.com/docs',
        };
    };

    try {
        await webview.sendMessage({
            type: 'requestLinkInputResolution',
            requestId: 'workspace-link-2-1',
            input: 'HTTPS://Example.COM/docs',
            root: '/',
            documentUri: 'file:///tmp/attacker.md',
            allowOutside: true,
            href: 'javascript:alert(1)',
            linkKind: 'external',
        });
        assert.deepEqual(resolverCalls, [{
            resolvedDocument: document,
            input: 'HTTPS://Example.COM/docs',
        }]);
        assert.deepEqual(webview.postedMessages.at(-1), {
            type: 'workspaceLinkSelected',
            requestId: 'workspace-link-2-1',
            linkKind: 'external',
            href: 'https://example.com/docs',
            label: 'https://example.com/docs',
        });

        provider.workspaceLinkPicker.resolveLinkInput = async () => null;
        await webview.sendMessage({
            type: 'requestLinkInputResolution',
            requestId: 'workspace-link-2-2',
            input: 'javascript:alert(1)',
        });
        assert.deepEqual(webview.postedMessages.at(-1), {
            type: 'workspaceLinkCancelled',
            requestId: 'workspace-link-2-2',
        });

        await webview.sendMessage({
            type: 'requestLinkInputResolution',
            requestId: 'workspace-link-2-3',
            input: 'a'.repeat(4097),
        });
        assert.deepEqual(webview.postedMessages.at(-1), {
            type: 'workspaceLinkCancelled',
            requestId: 'workspace-link-2-3',
        });
    } finally {
        webview.dispose();
    }
});

test('cancelled inline link resolution propagates cancellation and keeps one host operation', async () => {
    const { provider, webview } = await createEditorSyncHarness();
    const resolverCalls = [];
    let finishFirstResolution;
    provider.workspaceLinkPicker.resolveLinkInput = async (
        resolvedDocument,
        input,
        token
    ) => {
        resolverCalls.push({ resolvedDocument, input, token });
        return new Promise((resolve) => {
            finishFirstResolution = resolve;
        });
    };

    try {
        const firstRequest = webview.sendMessage({
            type: 'requestLinkInputResolution',
            requestId: 'workspace-link-4-1',
            input: '../target.md',
        });
        await waitFor(() => resolverCalls.length === 1, 'The first link resolver did not start');

        await webview.sendMessage({
            type: 'cancelWorkspaceLinkRequest',
            requestId: 'workspace-link-4-1',
        });
        assert.equal(resolverCalls[0].token.isCancellationRequested, true);

        await webview.sendMessage({
            type: 'requestLinkInputResolution',
            requestId: 'workspace-link-4-2',
            input: '../other.md',
        });
        assert.equal(resolverCalls.length, 1);
        assert.deepEqual(webview.postedMessages.at(-1), {
            type: 'workspaceLinkCancelled',
            requestId: 'workspace-link-4-2',
        });

        finishFirstResolution(null);
        await firstRequest;

        provider.workspaceLinkPicker.resolveLinkInput = async () => ({
            kind: 'external',
            href: 'https://example.com/after-cancel',
            label: 'https://example.com/after-cancel',
        });
        await webview.sendMessage({
            type: 'requestLinkInputResolution',
            requestId: 'workspace-link-4-3',
            input: 'https://example.com/after-cancel',
        });
        assert.deepEqual(webview.postedMessages.at(-1), {
            type: 'workspaceLinkSelected',
            requestId: 'workspace-link-4-3',
            linkKind: 'external',
            href: 'https://example.com/after-cancel',
            label: 'https://example.com/after-cancel',
        });
    } finally {
        webview.dispose();
    }
});

test('opening document links validates external URLs and blocks decoded custom schemes', async () => {
    const { webview } = await createEditorSyncHarness();
    try {
        await webview.sendMessage({
            type: 'openLink',
            url: 'HTTPS://Example.COM/docs',
        });
        assert.equal(vscodeMockState.externalOpens.length, 1);
        assert.equal(vscodeMockState.externalOpens[0].scheme, 'https');
        assert.equal(vscodeMockState.externalOpens[0].authority, 'example.com');
        assert.equal(vscodeMockState.externalOpens[0].path, '/docs');

        for (const unsafeUrl of [
            'https://trusted.example@evil.example/',
            'mailto:person@example.com?body=%0d%0abcc:other@example.com',
            'command%3Aworkbench.action.openSettings',
            'file%3A%2F%2F%2Ftmp%2Fsecret',
            ' https://example.com/',
        ]) {
            await webview.sendMessage({ type: 'openLink', url: unsafeUrl });
        }
        assert.equal(vscodeMockState.externalOpens.length, 1);
        assert.equal(vscodeMockState.executedCommands.length, 0);

        webview.setActive(false);
        await webview.sendMessage({
            type: 'openLink',
            url: 'https://example.com/inactive',
        });
        assert.equal(vscodeMockState.externalOpens.length, 1);
    } finally {
        webview.dispose();
    }
});

test('link preflight disables outside paths and missing files using the same policy as Open', async t => {
    const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'manuldown-link-open-'));
    t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
    const workspaceRoot = path.join(temporaryRoot, 'workspace');
    const outsideRoot = path.join(temporaryRoot, 'outside');
    fs.mkdirSync(workspaceRoot);
    fs.mkdirSync(outsideRoot);
    const insidePath = path.join(workspaceRoot, 'notes 日本語.md');
    const outsidePath = path.join(outsideRoot, 'notes.md');
    fs.writeFileSync(insidePath, 'inside');
    fs.writeFileSync(outsidePath, 'outside');
    const literalTildePath = path.join(workspaceRoot, '~', 'notes.md');
    fs.mkdirSync(path.dirname(literalTildePath));
    fs.writeFileSync(literalTildePath, 'literal tilde');
    const { provider, webview } = await createEditorSyncHarness('before', createMockUri(path.join(workspaceRoot, 'document.md')));
    t.after(() => webview.dispose());
    vscodeMockState.workspaceFolder = { uri: createMockUri(workspaceRoot) };
    vscodeMockState.stats.set(insidePath, { size: 6, type: 1 });
    vscodeMockState.stats.set(outsidePath, { size: 7, type: 1 });
    vscodeMockState.stats.set(literalTildePath, { size: 13, type: 1 });
    let allowFileLinks = false;
    const getSetting = provider.getBooleanSetting.bind(provider);
    provider.getBooleanSetting = (key, fallback) => key === 'security.allowFileLinks' ? allowFileLinks : getSetting(key, fallback);
    const cases = [
        { url: './notes%20%E6%97%A5%E6%9C%AC%E8%AA%9E.md#section', allowed: true },
        { url: '../outside/notes.md', allowed: false, reason: /outside the current workspace/ },
        { url: outsidePath, allowed: false, reason: /Allow File Links/ },
        { url: '~/code', allowed: false, reason: /Allow File Links/ },
        { url: '%7E/code', allowed: false, reason: /Allow File Links/ },
        { url: '~', allowed: false, reason: /Allow File Links/ },
        { url: '~/../notes.md', allowed: false, reason: /Allow File Links/ },
        { url: './~/notes.md', allowed: true },
        { url: '~another/notes.md', allowed: false, reason: /does not exist/ },
        { url: 'file:///outside/notes.md', allowed: false, reason: /file:\/\/ links is disabled/ },
        { url: './missing.md', allowed: false, reason: /does not exist/ },
        { url: 'command%3Aworkbench.action.openSettings', allowed: false, reason: /unsupported/ },
    ];
    if (process.platform !== 'win32') {
        const symlinkPath = path.join(workspaceRoot, 'escape.md');
        fs.symlinkSync(outsidePath, symlinkPath);
        vscodeMockState.stats.set(symlinkPath, { size: 7, type: 65 });
        cases.push({ url: './escape.md', allowed: false, reason: /outside the current workspace/ });
    }
    let sequence = 0;
    for (const { url, allowed, reason } of cases) {
        const errorsBefore = vscodeMockState.errors.length;
        const commandsBefore = vscodeMockState.executedCommands.length;
        await webview.sendMessage({ type: 'checkLinkOpen', url, requestId: `link-open-123-${++sequence}` });
        const response = webview.postedMessages.at(-1);
        assert.equal(response.type, 'linkOpenState');
        assert.equal(response.url, url);
        assert.equal(response.allowed, allowed, url);
        if (reason) assert.match(response.message, reason);
        assert.equal(vscodeMockState.errors.length, errorsBefore, 'preflight feedback stays in the popover');
        assert.equal(vscodeMockState.executedCommands.length, commandsBefore, 'preflight must never open files');

        await webview.sendMessage({ type: 'openLink', url });
        assert.equal(vscodeMockState.executedCommands.length, commandsBefore + Number(allowed));
        assert.equal(vscodeMockState.errors.length, errorsBefore + Number(!allowed), 'blocked shortcuts must not fail silently');
    }

    allowFileLinks = true;
    await webview.sendMessage({ type: 'checkLinkOpen', url: '../outside/notes.md', requestId: 'link-open-123-99' });
    assert.equal(webview.postedMessages.at(-1).allowed, true);
    await webview.sendMessage({ type: 'openLink', url: '../outside/notes.md' });
    assert.equal(vscodeMockState.executedCommands.at(-1)[1].path, outsidePath);
    await webview.sendMessage({ type: 'checkLinkOpen', url: `file://${outsidePath}`, requestId: 'link-open-123-100' });
    assert.equal(webview.postedMessages.at(-1).allowed, true);
    await webview.sendMessage({ type: 'openLink', url: `file://${outsidePath}` });
    assert.equal(vscodeMockState.externalOpens.at(-1).path, outsidePath);
    const homeTargetPath = path.join(os.homedir(), 'notes.md');
    vscodeMockState.stats.set(homeTargetPath, { size: 5, type: 1 });
    await webview.sendMessage({ type: 'checkLinkOpen', url: '~/notes.md', requestId: 'link-open-123-102' });
    assert.equal(webview.postedMessages.at(-1).allowed, true);
    await webview.sendMessage({ type: 'openLink', url: '~/notes.md' });
    assert.equal(vscodeMockState.executedCommands.at(-1)[1].path, homeTargetPath);

    // The file can disappear after validation; Open must recheck it.
    vscodeMockState.stats.delete(outsidePath);
    const commandsBefore = vscodeMockState.executedCommands.length;
    await webview.sendMessage({ type: 'openLink', url: '../outside/notes.md' });
    assert.equal(vscodeMockState.executedCommands.length, commandsBefore);
    assert.match(vscodeMockState.errors.at(-1), /does not exist/);
    await webview.sendMessage({ type: 'checkLinkOpen', url: `file://${outsidePath}`, requestId: 'link-open-123-101' });
    assert.equal(webview.postedMessages.at(-1).allowed, false);
    assert.match(webview.postedMessages.at(-1).message, /does not exist/);
});

test('home-relative paths in remote documents do not resolve against the local home directory', async () => {
    const { document, webview } = await createEditorSyncHarness();
    try {
        document.uri = createMockUri('/workspace/document.md', 'vscode-remote', 'remote');
        await webview.sendMessage({ type: 'checkLinkOpen', url: '~/code', requestId: 'link-open-123-1' });
        const response = webview.postedMessages.at(-1);
        assert.equal(response.allowed, false);
        assert.match(response.message, /path in the remote workspace/);
        assert.equal(vscodeMockState.statCalls.length, 0);
    } finally {
        webview.dispose();
    }
});

test('link checks reject invalid request IDs and do not finish opening after the panel becomes inactive', async () => {
    const { provider, webview } = await createEditorSyncHarness();
    try {
        let complete;
        let checks = 0;
        provider.resolveLinkOpenTarget = () => {
            checks++;
            return new Promise(resolve => { complete = resolve; });
        };
        await webview.sendMessage({ type: 'checkLinkOpen', url: './notes.md', requestId: 'invalid' });
        assert.equal(checks, 0);
        const opening = webview.sendMessage({ type: 'openLink', url: './notes.md' });
        await waitFor(() => checks === 1, 'link validation did not start');
        webview.setActive(false);
        complete({ uri: createMockUri('/workspace/notes.md'), external: false });
        await opening;
        assert.equal(vscodeMockState.executedCommands.filter(command => command[0] === 'vscode.open').length, 0);
        await webview.sendMessage({ type: 'checkLinkOpen', url: './notes.md', requestId: 'link-open-123-1' });
        assert.equal(checks, 1, 'inactive panels cannot request path checks');
    } finally {
        webview.dispose();
    }
});

test('a ManulDown edit is not reported back as an external document change', async () => {
    const { provider, document, webview } = await createEditorSyncHarness();
    provider.updateTextDocument = async (_document, markdown) => {
        document.setText(markdown);
        return true;
    };

    try {
        await webview.sendMessage({ type: 'update', content: 'after', revision: 1 });
        await waitFor(
            () => webview.postedMessages.some((message) => message.type === 'updateApplied'),
            'The Webview update was not applied'
        );

        // VS Code may deliver this event after applyEdit has already resolved.
        fireDocumentChange(document);
        assert.equal(document.getText(), 'after');
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.external === true),
            []
        );
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.type === 'updateApplied'),
            [{ type: 'updateApplied', revision: 1 }]
        );
    } finally {
        webview.dispose();
    }
});

test('a ManulDown edit in a CRLF document is not reported as external', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('before\r\nline\r\n');
    provider.updateTextDocument = async (_document, markdown) => {
        // VS Code normalizes inserted line breaks to the TextDocument EOL.
        document.setText(markdown.replace(/\r?\n/g, '\r\n'));
        fireDocumentChange(document);
        return true;
    };

    try {
        await webview.sendMessage({
            type: 'update',
            content: 'after\nline\n',
            revision: 2,
        });
        await waitFor(
            () => webview.postedMessages.some((message) => message.type === 'updateApplied'),
            'The CRLF Webview update was not applied'
        );

        assert.equal(document.getText(), 'after\r\nline\r\n');
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.external === true),
            []
        );
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.type === 'updateApplied'),
            [{ type: 'updateApplied', revision: 2 }]
        );
    } finally {
        webview.dispose();
    }
});

test('a temporarily rejected editor update is retried before saving without an error', async () => {
    const { document, webview } = await createEditorSyncHarness();
    vscodeMockState.applyEditHandler = (edit) => {
        if (vscodeMockState.workspaceEdits.length === 1) return false;
        document.setText(edit.edits[0].newText);
        fireDocumentChange(document);
        return true;
    };

    try {
        await webview.sendMessage({ type: 'saveDocument', content: 'latest edit', revision: 1 });
        assert.equal(vscodeMockState.workspaceEdits.length, 2);
        assert.equal(document.getText(), 'latest edit');
        assert.deepEqual(document.savedTexts, ['latest edit']);
        assert.deepEqual(vscodeMockState.errors, []);
        assert.deepEqual(webview.postedMessages.filter(message => message.external === true), []);
        assert.ok(webview.postedMessages.some(message => message.type === 'updateApplied' && message.revision === 1));
    } finally {
        webview.dispose();
    }
});

test('a rejected editor update already written by a concurrent save is acknowledged', async () => {
    const { document, webview } = await createEditorSyncHarness();
    vscodeMockState.applyEditHandler = (edit) => {
        document.setText(edit.edits[0].newText);
        fireDocumentChange(document);
        return false;
    };

    try {
        await webview.sendMessage({ type: 'saveDocument', content: 'saved edit', revision: 1 });
        assert.equal(vscodeMockState.workspaceEdits.length, 1);
        assert.deepEqual(document.savedTexts, ['saved edit']);
        assert.deepEqual(vscodeMockState.errors, []);
        assert.ok(webview.postedMessages.some(message => message.type === 'updateApplied' && message.revision === 1));
    } finally {
        webview.dispose();
    }
});

test('a newer queued edit replaces a rejected update before retrying', async () => {
    const { document, webview } = await createEditorSyncHarness();
    vscodeMockState.applyEditHandler = async (edit) => {
        if (vscodeMockState.workspaceEdits.length === 1) {
            await webview.sendMessage({ type: 'update', content: 'newer edit', revision: 2 });
            return false;
        }
        document.setText(edit.edits[0].newText);
        fireDocumentChange(document);
        return true;
    };

    try {
        await webview.sendMessage({ type: 'saveDocument', content: 'older edit', revision: 1 });
        assert.deepEqual(vscodeMockState.workspaceEdits.map(edit => edit.edits[0].newText), ['older edit', 'newer edit']);
        assert.deepEqual(document.savedTexts, ['newer edit']);
        assert.deepEqual(vscodeMockState.errors, []);
        assert.equal(webview.postedMessages.some(message => message.type === 'retryPendingUpdate'), false);
    } finally {
        webview.dispose();
    }
});

test('a matching save snapshot arriving during retry backoff completes without another replacement', async () => {
    const { document, webview } = await createEditorSyncHarness();
    vscodeMockState.applyEditHandler = (edit) => {
        setTimeout(() => {
            document.setText(edit.edits[0].newText);
            fireDocumentChange(document);
        }, 10);
        return false;
    };

    try {
        await webview.sendMessage({ type: 'saveDocument', content: 'saved during retry', revision: 1 });
        assert.equal(vscodeMockState.workspaceEdits.length, 1);
        assert.deepEqual(document.savedTexts, ['saved during retry']);
        assert.deepEqual(vscodeMockState.errors, []);
        assert.equal(webview.postedMessages.some(message => message.external === true), false);
    } finally {
        webview.dispose();
    }
});

test('retry backoff does not strand a queued edit after the editor is disposed', async () => {
    const { document, webview } = await createEditorSyncHarness();
    vscodeMockState.applyEditHandler = () => {
        setTimeout(async () => {
            await webview.sendMessage({ type: 'update', content: 'newer edit', revision: 2 });
            webview.dispose();
        }, 10);
        return false;
    };

    try {
        await webview.sendMessage({ type: 'saveDocument', content: 'older edit', revision: 1 });
        assert.equal(vscodeMockState.workspaceEdits.length, 1);
        assert.deepEqual(document.savedTexts, []);
        assert.deepEqual(vscodeMockState.errors, []);
        assert.equal(webview.postedMessages.some(message => message.type === 'retryPendingUpdate'), false);
    } finally {
        webview.dispose();
    }
});

for (const changeEventDelayed of [false, true]) {
    test(`a rejected update preserves an external edit with a ${changeEventDelayed ? 'delayed' : 'synchronous'} change event`, async () => {
        const { document, webview } = await createEditorSyncHarness();
        vscodeMockState.applyEditHandler = () => {
            document.setText('external edit');
            if (!changeEventDelayed) fireDocumentChange(document);
            return false;
        };

        try {
            await webview.sendMessage({ type: 'saveDocument', content: 'local edit', revision: 1 });
            assert.equal(vscodeMockState.workspaceEdits.length, 1);
            assert.equal(document.getText(), 'external edit');
            assert.deepEqual(document.savedTexts, []);
            assert.deepEqual(vscodeMockState.errors, []);
            assert.equal(webview.postedMessages.filter(message => message.external === true).length, 1);
            assert.equal(webview.postedMessages.some(message => message.type === 'updateApplied'), false);
            fireDocumentChange(document);
            assert.equal(webview.postedMessages.filter(message => message.external === true).length, 1);
        } finally {
            webview.dispose();
        }
    });
}

test('persistent editor update rejection is bounded, reported once, and recovers on a later edit', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { document, webview } = await createEditorSyncHarness();
    vscodeMockState.applyEditHandler = () => false;

    try {
        for (const revision of [1, 2]) {
            await webview.sendMessage({ type: 'saveDocument', content: 'rejected edit', revision });
        }
        assert.equal(vscodeMockState.workspaceEdits.length, 6);
        assert.equal(vscodeMockState.errors.length, 1);
        assert.match(vscodeMockState.errors[0], /could not apply the latest edit/);
        assert.equal(document.getText(), 'before');
        assert.deepEqual(document.savedTexts, []);
        assert.deepEqual(webview.postedMessages.filter(message => message.type === 'updateFailed'), [
            { type: 'updateFailed', revision: 1, reason: 'apply' },
            { type: 'updateFailed', revision: 2, reason: 'apply' },
        ]);
        assert.equal(webview.postedMessages.some(message => message.type === 'retryPendingUpdate'), true);

        vscodeMockState.applyEditHandler = (edit) => {
            document.setText(edit.edits[0].newText);
            fireDocumentChange(document);
            return true;
        };
        await webview.sendMessage({ type: 'saveDocument', content: 'recovered edit', revision: 3 });
        assert.deepEqual(document.savedTexts, ['recovered edit']);
        assert.ok(webview.postedMessages.some(message => message.type === 'updateApplied' && message.revision === 3));

        vscodeMockState.applyEditHandler = () => false;
        await webview.sendMessage({ type: 'saveDocument', content: 'rejected again', revision: 4 });
        assert.equal(vscodeMockState.errors.length, 2, 'success resets the failure notification');
    } finally {
        webview.dispose();
    }
});

test('a thrown editor update is retried and reported as an apply failure', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { document, webview } = await createEditorSyncHarness();
    vscodeMockState.applyEditHandler = () => { throw new Error('Workspace edit unavailable'); };

    try {
        await webview.sendMessage({ type: 'saveDocument', content: 'latest edit', revision: 1 });
        assert.equal(vscodeMockState.workspaceEdits.length, 3);
        assert.equal(document.getText(), 'before');
        assert.deepEqual(document.savedTexts, []);
        assert.equal(vscodeMockState.errors.length, 1);
        assert.match(vscodeMockState.errors[0], /could not apply the latest edit/);
        assert.deepEqual(webview.postedMessages.filter(message => message.type === 'updateFailed'), [
            { type: 'updateFailed', revision: 1, reason: 'apply' },
        ]);
    } finally {
        webview.dispose();
    }
});

for (const closedDocument of [false, true]) {
    test(`a rejected update stops when the ${closedDocument ? 'document closes' : 'editor is disposed'}`, async () => {
        const { document, webview } = await createEditorSyncHarness();
        vscodeMockState.applyEditHandler = () => {
            if (closedDocument) document.isClosed = true;
            else webview.dispose();
            return false;
        };

        try {
            await webview.sendMessage({ type: 'saveDocument', content: 'latest edit', revision: 1 });
            assert.equal(vscodeMockState.workspaceEdits.length, 1);
            assert.deepEqual(vscodeMockState.errors, []);
            assert.deepEqual(document.savedTexts, []);
            assert.equal(webview.postedMessages.some(message => message.type === 'retryPendingUpdate'), false);
        } finally {
            webview.dispose();
        }
    });
}

test('a restored Webview snapshot follows an in-flight edit through the normal update queue', async () => {
    const codeBlockMarkdown = '```\n\n```\n';
    const { provider, document, webview } = await createEditorSyncHarness(codeBlockMarkdown);
    let updateCount = 0;
    let markDeletionStarted;
    let releaseDeletion;
    const deletionStarted = new Promise((resolve) => {
        markDeletionStarted = resolve;
    });
    const deletionMayFinish = new Promise((resolve) => {
        releaseDeletion = resolve;
    });
    provider.updateTextDocument = async (_document, markdown) => {
        updateCount++;
        document.setText(markdown);
        fireDocumentChange(document);
        if (updateCount === 1) {
            markDeletionStarted();
            await deletionMayFinish;
        }
        return true;
    };

    try {
        await webview.sendMessage({
            type: 'update',
            content: '\n',
            revision: 1,
        });
        await deletionStarted;

        await webview.sendMessage({
            type: 'update',
            content: codeBlockMarkdown,
            revision: 2,
        });

        releaseDeletion();
        await waitFor(
            () => webview.postedMessages.some(
                (message) => message.type === 'updateApplied' && message.revision === 2
            ),
            'The in-flight deletion was not superseded by the restored code block'
        );
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.external === true),
            []
        );
    } finally {
        webview.dispose();
    }
});

test('legacy Webview history markers cannot hide a native TextDocument undo', async () => {
    const { document, webview } = await createEditorSyncHarness('before');

    try {
        await webview.sendMessage({ type: 'undoRedo', direction: 'undo' });
        document.setText('native undo');
        fireDocumentChange(document, 1);

        assert.equal(
            webview.postedMessages.filter((message) => message.external === true).length,
            1
        );
        assert.equal(
            webview.postedMessages.some((message) => message.type === 'requestSync'),
            false
        );
    } finally {
        webview.dispose();
    }
});

test('an update arriving during flush cleanup is not stranded', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('before');
    provider.updateTextDocument = async (_document, markdown) => {
        document.setText(markdown);
        fireDocumentChange(document);
        return true;
    };
    const originalPostMessage = webview.panel.webview.postMessage;
    webview.panel.webview.postMessage = (message) => {
        const delivered = originalPostMessage(message);
        if (message.type === 'updateApplied' && message.revision === 1) {
            queueMicrotask(() => {
                void webview.sendMessage({
                    type: 'update',
                    content: 'second update',
                    revision: 2,
                });
            });
        }
        return delivered;
    };

    try {
        await webview.sendMessage({
            type: 'update',
            content: 'first update',
            revision: 1,
        });
        await waitFor(
            () => webview.postedMessages.some(
                (message) => message.type === 'updateApplied' && message.revision === 2
            ),
            'The update queued during flush cleanup was not applied'
        );

        assert.equal(document.getText(), 'second update');
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.external === true),
            []
        );
    } finally {
        webview.dispose();
    }
});

test('a racing external edit produces only one unresolved external update', async () => {
    const { provider, document, webview } = await createEditorSyncHarness();
    provider.updateTextDocument = async () => {
        document.setText('external');
        fireDocumentChange(document);
        return true;
    };

    try {
        await webview.sendMessage({ type: 'update', content: 'ManulDown edit', revision: 2 });
        await waitFor(
            () => webview.postedMessages.some((message) => message.external === true),
            'The external edit was not reported'
        );

        const externalUpdates = webview.postedMessages.filter(
            (message) => message.external === true
        );
        assert.equal(externalUpdates.length, 1);
        assert.equal(externalUpdates[0].type, 'update');
        assert.equal(externalUpdates[0].changeId, 1);
        assert.equal(
            webview.postedMessages.some((message) => message.type === 'updateApplied'),
            false
        );
    } finally {
        webview.dispose();
    }
});

test('saving from the Webview waits until its latest edit reaches the document', async () => {
    const { provider, document, webview } = await createEditorSyncHarness();
    let releaseUpdate;
    let markUpdateStarted;
    const updateStarted = new Promise((resolve) => {
        markUpdateStarted = resolve;
    });
    const updateMayFinish = new Promise((resolve) => {
        releaseUpdate = resolve;
    });
    provider.updateTextDocument = async (_document, markdown) => {
        markUpdateStarted();
        await updateMayFinish;
        document.setText(markdown);
        fireDocumentChange(document);
        return true;
    };

    try {
        const saveRequest = webview.sendMessage({
            type: 'saveDocument',
            content: 'latest edit',
            revision: 3,
        });
        await updateStarted;
        assert.deepEqual(document.savedTexts, []);

        releaseUpdate();
        await saveRequest;

        assert.equal(document.getText(), 'latest edit');
        assert.deepEqual(document.savedTexts, ['latest edit']);
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.type === 'updateApplied'),
            [{ type: 'updateApplied', revision: 3 }]
        );
        assert.equal(
            webview.postedMessages.some((message) => message.type === 'prepareSyncSnapshot'),
            false,
            'A Webview-initiated save must not perform a redundant snapshot handshake'
        );
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.external === true),
            []
        );
    } finally {
        webview.dispose();
    }
});

test('closing from the Webview waits for the latest snapshot to reach the document', async () => {
    const { provider, document, webview } = await createEditorSyncHarness();
    let closedDocumentUri = null;
    provider.closeResidualCustomTabs = async (uri) => {
        closedDocumentUri = uri;
    };
    let releaseUpdate;
    const updateMayFinish = new Promise((resolve) => {
        releaseUpdate = resolve;
    });
    provider.updateTextDocument = async (_document, markdown) => {
        await updateMayFinish;
        document.setText(markdown);
        fireDocumentChange(document);
        return true;
    };

    try {
        const closeRequest = webview.sendMessage({
            type: 'closeEditorTab',
            content: 'latest before close',
            revision: 4,
            requestId: 'close-test',
        });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(closedDocumentUri, null);

        releaseUpdate();
        await closeRequest;

        assert.equal(document.getText(), 'latest before close');
        assert.equal(closedDocumentUri, document.uri);
    } finally {
        webview.dispose();
    }
});

test('a stale close request cannot close a replacement editor panel', async () => {
    const { provider, document, webview } = await createEditorSyncHarness();
    let closeCalled = false;
    provider.closeResidualCustomTabs = async () => {
        closeCalled = true;
    };
    let releaseUpdate;
    const updateMayFinish = new Promise((resolve) => {
        releaseUpdate = resolve;
    });
    provider.updateTextDocument = async (_document, markdown) => {
        await updateMayFinish;
        document.setText(markdown);
        fireDocumentChange(document);
        return true;
    };

    const closeRequest = webview.sendMessage({
        type: 'closeEditorTab',
        content: 'latest before replacement',
        revision: 5,
    });
    await new Promise((resolve) => setImmediate(resolve));
    webview.dispose();
    releaseUpdate();
    await closeRequest;

    assert.equal(closeCalled, false);
});

test('an edit that cannot be converted leaves the document unchanged and tells the Webview', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { provider, document, webview } = await createEditorSyncHarness();
    provider.updateTextDocument = async (_document, markdown) => {
        document.setText(markdown);
        return true;
    };
    provider.htmlToMarkdown = (html) => {
        if (html === 'unconvertible') {
            throw new Error('Internal placeholder was not restored: test');
        }
        return String(html);
    };
    const failures = () => webview.postedMessages.filter((message) => message.type === 'updateFailed');

    try {
        await webview.sendMessage({ type: 'update', content: 'unconvertible', revision: 1 });
        await waitFor(() => failures().length === 1, 'The Webview was not told about the failure');
        assert.equal(document.getText(), 'before');
        assert.deepEqual(failures(), [{ type: 'updateFailed', revision: 1 }]);
        assert.equal(vscodeMockState.errors.length, 1);

        // Further failing edits keep the Webview warning current without
        // stacking notifications, and are not retried automatically.
        await webview.sendMessage({ type: 'update', content: 'unconvertible', revision: 2 });
        await waitFor(() => failures().length === 2, 'The second failure was not reported');
        assert.equal(vscodeMockState.errors.length, 1);
        assert.equal(
            webview.postedMessages.some((message) => message.type === 'retryPendingUpdate'),
            false
        );

        await webview.sendMessage({ type: 'update', content: 'after', revision: 3 });
        await waitFor(
            () => webview.postedMessages.some(
                (message) => message.type === 'updateApplied' && message.revision === 3
            ),
            'A convertible edit was not applied after a failure'
        );
        assert.equal(document.getText(), 'after');
    } finally {
        webview.dispose();
    }
});

test('will-save that cannot convert the snapshot keeps the file and tells the Webview', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { provider, document, webview } = await createEditorSyncHarness('old text');
    provider.htmlToMarkdown = () => {
        throw new Error('Internal placeholder was not restored: test');
    };

    try {
        await webview.sendMessage({ type: 'ready' });
        const willSave = fireWillSaveDocument(document);
        await waitFor(
            () => webview.postedMessages.some((message) => message.type === 'prepareSyncSnapshot'),
            'The Webview snapshot was not requested before save'
        );
        const request = webview.postedMessages.find(
            (message) => message.type === 'prepareSyncSnapshot'
        );
        await webview.sendMessage({
            type: 'syncSnapshot',
            requestId: request.requestId,
            content: 'unconvertible',
            revision: 4,
        });

        assert.deepEqual(await willSave, []);
        assert.equal(document.getText(), 'old text');
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.type === 'updateFailed'),
            [{ type: 'updateFailed', revision: 4 }]
        );
        assert.equal(vscodeMockState.errors.length, 1);
    } finally {
        webview.dispose();
    }
});

async function answerWillSaveSnapshot(webview, content, revision, reason) {
    await waitForTimeout(
        () => webview.postedMessages.some((message) =>
            message.type === 'prepareSyncSnapshot' && (!reason || message.reason === reason)
        ),
        'The Webview snapshot was not requested before save'
    );
    const request = webview.postedMessages.filter((message) =>
        message.type === 'prepareSyncSnapshot' && (!reason || message.reason === reason)
    ).pop();
    await webview.sendMessage({
        type: 'syncSnapshot',
        requestId: request.requestId,
        content,
        revision,
    });
}

test('saving without ManulDown edits keeps the document text as it is', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('original *text*');
    let conversions = 0;
    provider.htmlToMarkdown = () => {
        conversions++;
        return 'rewritten';
    };

    try {
        await webview.sendMessage({ type: 'ready' });
        // Revision 0: the Webview has only loaded the document.
        const willSave = fireWillSaveDocument(document);
        await answerWillSaveSnapshot(webview, '<p>original <em>text</em></p>', 0);
        assert.deepEqual(await willSave, []);

        // The Webview's own Cmd+S with no edit saves without converting.
        await webview.sendMessage({ type: 'saveDocument', content: '<p>original</p>', revision: 0 });
        await waitFor(() => document.savedTexts.length === 1, 'The document was not saved');

        assert.equal(conversions, 0);
        assert.deepEqual(document.savedTexts, ['original *text*']);
    } finally {
        webview.dispose();
    }
});

test('saving after an applied edit does not convert the same revision again', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('before');
    provider.updateTextDocument = async (_document, markdown) => {
        document.setText(markdown);
        return true;
    };
    let conversions = 0;
    provider.htmlToMarkdown = (html) => {
        conversions++;
        return String(html);
    };

    try {
        await webview.sendMessage({ type: 'ready' });
        await webview.sendMessage({ type: 'update', content: 'after', revision: 1 });
        await waitFor(
            () => webview.postedMessages.some(
                (message) => message.type === 'updateApplied' && message.revision === 1
            ),
            'The Webview update was not applied'
        );
        fireDocumentChange(document);
        assert.equal(conversions, 1);

        const willSave = fireWillSaveDocument(document);
        await answerWillSaveSnapshot(webview, 'after, as normalized by the DOM', 1);
        assert.deepEqual(await willSave, []);
        assert.equal(conversions, 1);
        assert.equal(document.getText(), 'after');

        // A stale update must not revert the applied revision either.
        await webview.sendMessage({ type: 'update', content: 'older', revision: 1 });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(document.getText(), 'after');
        assert.equal(conversions, 1);
    } finally {
        webview.dispose();
    }
});

test('a save made after the Webview loaded an external change keeps that text', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('before');
    let conversions = 0;
    provider.htmlToMarkdown = () => {
        conversions++;
        return 'rewritten by ManulDown';
    };

    try {
        await webview.sendMessage({ type: 'ready' });
        // For example, typing in a text editor while this panel is open.
        document.setText('typed in a text editor');
        fireDocumentChange(document);
        await waitFor(
            () => webview.postedMessages.some((message) => message.external === true),
            'The external change was not sent to the Webview'
        );
        const externalUpdate = webview.postedMessages.find((message) => message.external === true);
        await webview.sendMessage({
            type: 'externalUpdateApplied',
            changeId: externalUpdate.changeId,
            revision: 3,
        });

        const willSave = fireWillSaveDocument(document);
        await answerWillSaveSnapshot(webview, '<p>typed in a text editor</p>', 3);
        assert.deepEqual(await willSave, []);
        assert.equal(conversions, 0);
        assert.equal(document.getText(), 'typed in a text editor');
    } finally {
        webview.dispose();
    }
});

test('a save that misses its deadline and fails follow-up retry is reported every time and resent soon', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const { provider, document, webview } = await createEditorSyncHarness('old text');
    provider.saveSyncRetrySnapshotTimeoutMs = 50;
    provider.saveSyncRetryFallbackDelayMs = 20;

    try {
        await webview.sendMessage({ type: 'ready' });
        // The Webview never answers either the will-save request or the follow-up retry.
        assert.deepEqual(await fireWillSaveDocument(document), []);
        await waitForTimeout(
            () => vscodeMockState.errors.length === 1,
            'First unresponsive save retry did not report an error'
        );
        assert.deepEqual(await fireWillSaveDocument(document), []);
        await waitForTimeout(
            () => vscodeMockState.errors.length === 2,
            'Second unresponsive save retry did not report an error'
        );

        const retries = webview.postedMessages.filter((message) => message.type === 'retryPendingUpdate');
        assert.equal(retries.length, 2);
        assert.ok(retries.every((message) => message.delayMs === 300));
        assert.equal(document.getText(), 'old text');
    } finally {
        webview.dispose();
    }
});

test('will-save requests and applies the latest Webview snapshot', async () => {
    const { document, webview } = await createEditorSyncHarness('old text');

    try {
        await webview.sendMessage({ type: 'ready' });
        const willSave = fireWillSaveDocument(document);
        await waitFor(
            () => webview.postedMessages.some((message) => message.type === 'prepareSyncSnapshot'),
            'The Webview snapshot was not requested before save'
        );
        const request = webview.postedMessages.find(
            (message) => message.type === 'prepareSyncSnapshot'
        );
        await webview.sendMessage({
            type: 'syncSnapshot',
            requestId: request.requestId,
            content: 'latest menu save',
            revision: 5,
        });

        const edits = await willSave;
        assert.equal(edits.length, 1);
        assert.equal(edits[0].newText, 'latest menu save');

        document.setText(edits[0].newText);
        fireDocumentChange(document);
        assert.deepEqual(
            webview.postedMessages.filter(
                (message) => message.type === 'updateApplied' && message.revision === 5
            ),
            [{ type: 'updateApplied', revision: 5 }]
        );
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.external === true),
            []
        );
    } finally {
        webview.dispose();
    }
});

test('will-save keeps CRLF snapshots inside the expected edit transaction', async () => {
    const { document, webview } = await createEditorSyncHarness('old\r\ntext\r\n');

    try {
        await webview.sendMessage({ type: 'ready' });
        const willSave = fireWillSaveDocument(document);
        await waitFor(
            () => webview.postedMessages.some((message) => message.type === 'prepareSyncSnapshot'),
            'The CRLF Webview snapshot was not requested before save'
        );
        const request = webview.postedMessages.find(
            (message) => message.type === 'prepareSyncSnapshot'
        );
        await webview.sendMessage({
            type: 'syncSnapshot',
            requestId: request.requestId,
            content: 'latest\nCRLF\nsnapshot\n',
            revision: 7,
        });

        const edits = await willSave;
        assert.equal(edits.length, 1);
        assert.equal(edits[0].newText, 'latest\r\nCRLF\r\nsnapshot\r\n');

        document.setText(edits[0].newText);
        fireDocumentChange(document);
        assert.deepEqual(
            webview.postedMessages.filter(
                (message) => message.type === 'updateApplied' && message.revision === 7
            ),
            [{ type: 'updateApplied', revision: 7 }]
        );
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.external === true),
            []
        );
    } finally {
        webview.dispose();
    }
});

test('did-save acknowledges an expected edit before its delayed change event', async () => {
    const { document, webview } = await createEditorSyncHarness('old text');

    try {
        await webview.sendMessage({ type: 'ready' });
        const willSave = fireWillSaveDocument(document);
        await waitFor(
            () => webview.postedMessages.some((message) => message.type === 'prepareSyncSnapshot'),
            'The Webview snapshot was not requested before save'
        );
        const request = webview.postedMessages.find(
            (message) => message.type === 'prepareSyncSnapshot'
        );
        await webview.sendMessage({
            type: 'syncSnapshot',
            requestId: request.requestId,
            content: 'saved snapshot',
            revision: 8,
        });

        const edits = await willSave;
        assert.equal(edits.length, 1);
        document.setText(edits[0].newText);

        // A delayed onDidChangeTextDocument must not turn a completed save
        // transaction into an apparent external edit.
        fireDidSaveDocument(document);
        fireDocumentChange(document);

        assert.deepEqual(
            webview.postedMessages.filter(
                (message) => message.type === 'updateApplied' && message.revision === 8
            ),
            [{ type: 'updateApplied', revision: 8 }]
        );
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.external === true),
            []
        );
        assert.deepEqual(vscodeMockState.errors, []);
    } finally {
        webview.dispose();
    }
});

test('will-save snapshot waiting stays below the VS Code listener budget', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const { provider, document, webview } = await createEditorSyncHarness('old text');
    provider.saveSyncRetrySnapshotTimeoutMs = 50;
    provider.saveSyncRetryFallbackDelayMs = 20;

    try {
        await webview.sendMessage({ type: 'ready' });
        const startedAt = Date.now();
        const edits = await fireWillSaveDocument(document);
        const elapsedMs = Date.now() - startedAt;

        assert.deepEqual(edits, []);
        assert.ok(elapsedMs < 1400, `will-save synchronization took ${elapsedMs}ms`);
        await waitForTimeout(
            () => vscodeMockState.errors.some((message) => message.includes('could not synchronize')),
            'A failed save synchronization must be visible to the user when follow-up retry also fails'
        );
        assert.ok(
            webview.postedMessages.some((message) => message.type === 'retryPendingUpdate'),
            'The normal update path must be retried after a snapshot timeout'
        );
    } finally {
        webview.dispose();
    }
});

test('an ignored will-save edit cannot acknowledge a later external change by text alone', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('old text');
    provider.saveSyncRetrySnapshotTimeoutMs = 50;
    provider.saveSyncRetryFallbackDelayMs = 20;

    try {
        await webview.sendMessage({ type: 'ready' });
        const willSave = fireWillSaveDocument(document);
        await waitFor(
            () => webview.postedMessages.some((message) => message.type === 'prepareSyncSnapshot'),
            'The Webview snapshot was not requested before save'
        );
        const request = webview.postedMessages.find(
            (message) => message.type === 'prepareSyncSnapshot'
        );
        await webview.sendMessage({
            type: 'syncSnapshot',
            requestId: request.requestId,
            content: 'same text later supplied externally',
            revision: 6,
        });
        const edits = await willSave;
        assert.equal(edits.length, 1);

        // Simulate VS Code ignoring the pre-save edit because another writer won
        // the version race, then saving the unchanged document.
        fireDidSaveDocument(document);
        await waitForTimeout(
            () => vscodeMockState.errors.some((message) => message.includes('pre-save edit was not applied')),
            'An ignored pre-save edit must not result in a silent stale save when retry cannot respond'
        );
        document.setText('same text later supplied externally');
        fireDocumentChange(document);

        assert.equal(
            webview.postedMessages.some(
                (message) => message.type === 'updateApplied' && message.revision === 6
            ),
            false
        );
        assert.equal(
            webview.postedMessages.filter((message) => message.external === true).length,
            1
        );
    } finally {
        webview.dispose();
    }
});

test('an uninitialized panel skips will-save synchronization without reporting an error', async () => {
    const { document, webview } = await createEditorSyncHarness('old text');

    try {
        const edits = await fireWillSaveDocument(document);
        assert.deepEqual(edits, []);
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.type === 'prepareSyncSnapshot'),
            []
        );
        assert.deepEqual(vscodeMockState.errors, []);
    } finally {
        webview.dispose();
    }
});

test('a will-save deadline miss that succeeds on follow-up sync and save reports no error', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const { provider, document, webview } = await createEditorSyncHarness('old text');
    provider.updateTextDocument = async (_document, markdown) => {
        document.setText(markdown);
        fireDocumentChange(document);
        return true;
    };

    try {
        await webview.sendMessage({ type: 'ready' });
        // Do not answer the initial willSave snapshot so it misses the short budget.
        assert.deepEqual(await fireWillSaveDocument(document), []);
        document.savedTexts.push(document.getText());
        fireDidSaveDocument(document);

        // Answer the automatic post-save catch-up request.
        await answerWillSaveSnapshot(webview, 'latest recovered edit', 4, 'saveRetry');
        await waitForTimeout(
            () => document.savedTexts.includes('latest recovered edit'),
            'Follow-up catch-up did not persist the latest edit to disk'
        );

        assert.equal(document.getText(), 'latest recovered edit');
        assert.deepEqual(vscodeMockState.errors, []);
        assert.ok(
            webview.postedMessages.some((message) => message.type === 'updateApplied' && message.revision === 4)
        );
    } finally {
        webview.dispose();
    }
});

test('a will-save deadline miss with no unsaved edits finishes silently without an extra save', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const { document, webview } = await createEditorSyncHarness('old text');

    try {
        await webview.sendMessage({ type: 'ready' });
        assert.deepEqual(await fireWillSaveDocument(document), []);
        document.savedTexts.push(document.getText());
        fireDidSaveDocument(document);

        await answerWillSaveSnapshot(webview, 'old text', 0, 'saveRetry');
        await new Promise((resolve) => setTimeout(resolve, 40));

        assert.deepEqual(document.savedTexts, ['old text']);
        assert.deepEqual(vscodeMockState.errors, []);
    } finally {
        webview.dispose();
    }
});

test('a save-induced applyEdit rejection yields to will-save without reporting an error', async () => {
    const { document, webview } = await createEditorSyncHarness('old text');
    let releaseApplyEdit;
    let markApplyEditStarted;
    const applyEditStarted = new Promise((resolve) => {
        markApplyEditStarted = resolve;
    });
    const applyEditMayFinish = new Promise((resolve) => {
        releaseApplyEdit = resolve;
    });
    vscodeMockState.applyEditHandler = async () => {
        markApplyEditStarted();
        await applyEditMayFinish;
        return false;
    };

    try {
        await webview.sendMessage({ type: 'ready' });
        await webview.sendMessage({ type: 'update', content: 'latest edit', revision: 2 });
        await applyEditStarted;

        const willSave = fireWillSaveDocument(document);
        await answerWillSaveSnapshot(webview, 'latest edit', 2, 'willSave');
        releaseApplyEdit();

        const edits = await willSave;
        assert.equal(edits.length, 1);
        assert.equal(edits[0].newText, 'latest edit');
        document.setText(edits[0].newText);
        fireDocumentChange(document);
        fireDidSaveDocument(document);

        assert.deepEqual(vscodeMockState.errors, []);
        assert.equal(
            webview.postedMessages.some((message) => message.type === 'updateFailed'),
            false
        );
        assert.ok(
            webview.postedMessages.some((message) => message.type === 'updateApplied' && message.revision === 2)
        );
    } finally {
        webview.dispose();
    }
});

test('a pre-save edit trimmed by whitespace or newline save settings is acknowledged without error', async () => {
    const { document, webview } = await createEditorSyncHarness('old text\n');

    try {
        await webview.sendMessage({ type: 'ready' });
        const willSave = fireWillSaveDocument(document);
        await answerWillSaveSnapshot(webview, 'new line   \n\n', 3, 'willSave');

        const edits = await willSave;
        assert.equal(edits.length, 1);
        // Simulate VS Code applying the pre-save edit together with trimTrailingWhitespace / trimFinalNewlines.
        document.setText('new line\n');
        fireDidSaveDocument(document);
        fireDocumentChange(document);

        assert.deepEqual(vscodeMockState.errors, []);
        assert.deepEqual(
            webview.postedMessages.filter((message) => message.external === true),
            []
        );
        assert.ok(
            webview.postedMessages.some((message) => message.type === 'updateApplied' && message.revision === 3)
        );
    } finally {
        webview.dispose();
    }
});

test('an ignored pre-save edit that recovers on follow-up sync and save reports no error', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('old text');
    provider.updateTextDocument = async (_document, markdown) => {
        document.setText(markdown);
        fireDocumentChange(document);
        return true;
    };

    try {
        await webview.sendMessage({ type: 'ready' });
        const willSave = fireWillSaveDocument(document);
        await answerWillSaveSnapshot(webview, 'latest edit', 5, 'willSave');
        assert.equal((await willSave).length, 1);

        // Simulate VS Code ignoring the pre-save edit and saving old text.
        document.savedTexts.push(document.getText());
        fireDidSaveDocument(document);

        await answerWillSaveSnapshot(webview, 'latest edit', 5, 'saveRetry');
        await waitForTimeout(
            () => document.savedTexts.includes('latest edit'),
            'Follow-up save did not recover from an ignored pre-save edit'
        );

        assert.equal(document.getText(), 'latest edit');
        assert.deepEqual(vscodeMockState.errors, []);
    } finally {
        webview.dispose();
    }
});

test('an external change before ready does not leave a stale conflict after init', async () => {
    const { provider, document, webview } = await createEditorSyncHarness('initial');
    provider.updateTextDocument = async (_document, markdown) => {
        document.setText(markdown);
        fireDocumentChange(document);
        return true;
    };

    try {
        document.setText('changed before webview ready');
        fireDocumentChange(document);

        await webview.sendMessage({ type: 'ready' });
        await webview.sendMessage({ type: 'saveDocument', content: 'edited after ready', revision: 1 });

        assert.equal(document.getText(), 'edited after ready');
        assert.deepEqual(document.savedTexts, ['edited after ready']);
        assert.deepEqual(vscodeMockState.errors, []);
    } finally {
        webview.dispose();
    }
});

test('clipboard HTML cannot opt into trusted editor metadata', () => {
    const editorSource = fs.readFileSync(
        path.join(__dirname, '..', 'media', 'editor.js'),
        'utf8'
    );

    assert.match(
        editorSource,
        /const allowInternalMetadata = options\.allowInternalMetadata === true;/
    );
    assert.match(
        editorSource,
        /!allowInternalMetadata \|\|\s*!\/\^data-\(\?:md-path\|mdw-/
    );
    assert.equal(
        (editorSource.match(/allowInternalMetadata:\s*true/g) || []).length,
        1,
        'Only extension-host document loading may enable internal metadata'
    );
    assert.match(
        editorSource,
        /createSyncSnapshot\(\{ preservePendingUpdate: true \}\)/
    );
    assert.match(
        editorSource,
        /commitPendingTransientEditorUi = \(\) => saveLinkUrlIfChanged\(\{[\s\S]*?revertInvalid: false/
    );
    assert.match(
        editorSource,
        /const src = image\.getAttribute\('data-md-path'\) \|\| image\.getAttribute\('src'\)/,
        'Copied images must expose their Markdown path without trusting pasted HTML metadata'
    );
    assert.match(
        editorSource,
        /candidate\.html !== html \|\|[\s\S]*?candidate\.plainText !== normalizeClipboardPlainText/,
        'Image metadata restoration must require an exact recently copied payload'
    );
    assert.match(
        editorSource,
        /restoreInternalClipboardImagePaths = \([\s\S]*?trustedImages,[\s\S]*?requireTrustedPaths/,
        'Sanitized internal image HTML must use the authenticated image manifest'
    );
    assert.match(
        editorSource,
        /convertInlineMarkdownTextNodesInContainer\(container\);[\s\S]*?if \(!restoreInternalClipboardImagePaths\(\s*container,\s*trustedImages,\s*requireTrustedImagePaths\s*\)\)/,
        'Images created from Markdown text must be authenticated after conversion too'
    );
    assert.match(
        editorSource,
        /createImageElementFromMarkdown = \([\s\S]*?options\.applySourcePolicy !== false[\s\S]*?allowImages: false,[\s\S]*?containsDeferredMarkdownImage[\s\S]*?return false;/,
        'Rich HTML Markdown images must fall back before source-policy side effects'
    );
    assert.match(
        editorSource,
        /requireTrustedImagePaths &&\s*!Array\.isArray\(trustedImages\) &&\s*\/<img\\b\/i\.test\(rawHtml\)[\s\S]*?return false;/,
        'Unauthenticated internal image HTML must be rejected before sanitization'
    );
    assert.match(
        editorSource,
        /extractSingleImageFromClipboardHtml = \([\s\S]*?requireTrustedImagePaths &&\s*!Array\.isArray\(trustedImages\) &&\s*\/<img\\b\/i\.test\(rawHtml\)[\s\S]*?return null;[\s\S]*?createSanitizedContainerFromHtml/,
        'Single-image extraction must reject unauthenticated internal HTML before sanitization'
    );
});

test('empty code block deletion records its post-delete Undo state', () => {
    const editorSource = fs.readFileSync(
        path.join(__dirname, '..', 'media', 'editor.js'),
        'utf8'
    );

    assert.match(
        editorSource,
        /if \(isEmptyCodeBlock\) \{\s*deleteCodeBlock\(preBlock, selection\);\s*notifyChange\(\);\s*stateManager\.saveStateDebounced\(\);/
    );
});

test('async image insertion stays bound to its request-scoped editor range', () => {
    const editorSource = fs.readFileSync(
        path.join(__dirname, '..', 'media', 'editor.js'),
        'utf8'
    );

    assert.match(
        editorSource,
        /function beginImageInsertionRequest\([^)]*\)[\s\S]*?pendingImageInsertionRanges\.set\(requestId,[\s\S]*?range/
    );
    assert.match(
        editorSource,
        /case 'insertImage':[\s\S]*?takePendingImageInsertion\(requestId\)[\s\S]*?if \(requestId && !pendingInsertion\)[\s\S]*?break;/,
        'A delayed image response must not use the current caret when its saved range is unavailable'
    );
    assert.match(
        editorSource,
        /const shouldMoveSelection = !pendingInsertion \|\| rangesHaveSameBoundaries\(/,
        'A delayed response must not steal the caret after the user moves it'
    );
    assert.match(
        editorSource,
        /const insertionHistorySelection = stateManager\.saveRange\(range\);\s*stateManager\.beginChangeAtSelection\(insertionHistorySelection\);/,
        'Async image history must retain the request-scoped insertion location'
    );
    assert.match(
        editorSource,
        /stateManager\.commitStateAfterChange\(\{\s*changeSelection: insertedImageSelection\s*\}\);/,
        'The inserted image snapshot must use its own location instead of the current caret'
    );
    assert.ok(
        (editorSource.match(/requestId: beginImageInsertionRequest\(\)/g) || []).length >= 2,
        'URI paste and drop imports must capture their insertion ranges'
    );
    assert.match(
        editorSource,
        /type: 'saveImage',[\s\S]*?requestId,/,
        'FileReader-based image paste must preserve the range captured before reading'
    );
});

test('Markdown to HTML preserves leading whitespace in fenced and inline code', () => {
    const source = [
        '```text',
        '  indented',
        'next',
        '```',
        '',
        '` foo`',
    ].join('\n');
    const html = new MarkdownDocument(createTextDocument(source)).toHtml();

    assert.match(html, /<code class="language-text">  indented\nnext\n<\/code>/);
    assert.match(html, /<code> foo<\/code>/);
});

test('soft and hard line break syntax survives a Markdown HTML round trip', () => {
    const source = [
        'soft',
        'one-space ',
        'two-spaces  ',
        'backslash\\',
        'end',
        '',
    ].join('\n');
    const textDocument = createTextDocument(source);
    const html = new MarkdownDocument(textDocument).toHtml();
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, textDocument);

    assert.match(html, /<br data-mdw-soft-break="true" data-mdw-break-prefix="">/);
    assert.match(html, /<br data-mdw-soft-break="true" data-mdw-break-prefix="20">/);
    assert.match(html, /<br data-mdw-break-prefix="2020">/);
    assert.match(html, /<br data-mdw-break-prefix="5c">/);
    assert.equal(markdown, source);
});

test('line break syntax after an image survives a Markdown HTML round trip', () => {
    for (const source of [
        '![diagram](images/diagram.png)\ncaption\n',
        '![diagram](images/diagram.png)  \ncaption\n',
        '![diagram](images/diagram.png)\\\ncaption\n',
    ]) {
        const textDocument = createTextDocument(source);
        const html = new MarkdownDocument(textDocument).toHtml();
        const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, textDocument);
        assert.equal(markdown, source);
    }
});

test('Setext headings are recognized and retain their heading style', () => {
    const source = 'Primary\n===\n\nSecondary\n----\n';
    const textDocument = createTextDocument(source);
    const html = new MarkdownDocument(textDocument).toHtml();
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, textDocument);

    assert.match(html, /<h1 data-mdw-heading-style="setext" data-mdw-heading-marker-length="3">Primary<\/h1>/);
    assert.match(html, /<h2 data-mdw-heading-style="setext" data-mdw-heading-marker-length="4">Secondary<\/h2>/);
    assert.equal(markdown, source);
});

test('HTML to Markdown preserves leading and whitespace-only code content', () => {
    const provider = new MarkdownEditorProvider({});
    const textDocument = createTextDocument('');

    const indented = provider.htmlToMarkdown(
        '<pre><code class="language-text">  indented\nnext\n</code></pre>',
        textDocument
    );
    const whitespaceOnly = provider.htmlToMarkdown(
        '<pre><code>  \n</code></pre>',
        textDocument
    );
    const inline = provider.htmlToMarkdown('<p><code> foo</code></p>', textDocument);

    assert.match(indented, /```text\n  indented\nnext\n```/);
    assert.match(whitespaceOnly, /```\n  \n```/);
    assert.match(inline, /` foo`/);
});

test('fenced code uses a longer fence when content contains backticks', () => {
    const provider = new MarkdownEditorProvider({});
    const markdown = provider.htmlToMarkdown(
        '<pre><code>```\n</code></pre>',
        createTextDocument('')
    );

    assert.match(markdown, /````\n```\n````/);
});

test('post-processing preserves blank lines inside a longer fenced code block', () => {
    const provider = new MarkdownEditorProvider({});
    const markdown = provider.htmlToMarkdown(
        '<pre><code>```\n*   first\n\n* second\n[ ] literal task\nEMPTYLISTITEM\nMDWIMAGEHARDBREAKENDMARKER\n</code></pre>',
        createTextDocument('')
    );

    assert.match(
        markdown,
        /````\n```\n\* {3}first\n\n\* second\n\[ \] literal task\nEMPTYLISTITEM\nMDWIMAGEHARDBREAKENDMARKER\n````/
    );
});

test('legacy placeholder-like document text is never consumed by conversion', () => {
    const provider = new MarkdownEditorProvider({});
    const markdown = provider.htmlToMarkdown(
        [
            '<p>EMPTYLINE</p>',
            '<p>EMPTYLISTITEM</p>',
            '<p>MDWIMAGEHARDBREAKENDMARKER</p>',
            '<pre><code>EMPTYCODE_js_EMPTYCODE\n</code></pre>',
        ].join(''),
        createTextDocument('')
    );

    assert.match(markdown, /^EMPTYLINE$/m);
    assert.match(markdown, /^EMPTYLISTITEM$/m);
    assert.match(markdown, /^MDWIMAGEHARDBREAKENDMARKER$/m);
    assert.match(markdown, /```\nEMPTYCODE_js_EMPTYCODE\n```/);
});

test('conversion-specific placeholders preserve actual empty structures without leaking', () => {
    const provider = new MarkdownEditorProvider({});
    const markdown = provider.htmlToMarkdown(
        '<p>before</p><p><br></p><p>after</p>' +
        '<ul><li>&nbsp;<ul><li>child</li></ul></li></ul>' +
        '<pre><code></code></pre>',
        createTextDocument('')
    );

    assert.match(markdown, /before\n\n\nafter/);
    assert.match(markdown, /[*+-] &nbsp;\n\s+[*+-] child/);
    assert.match(markdown, /```\n\n```/);
    assert.doesNotMatch(markdown, /MDW(?:CONVERSION|FENCEDCODE|PROTECTEDFENCE)[A-Za-z0-9]{32}/);
});

test('literal legacy blockquote marker text remains visible', () => {
    const source = [
        '> before',
        '>',
        '> MDW-BLOCKQUOTE-EMPTYLINE-MARKER',
        '>',
        '> after',
        '',
    ].join('\n');
    const html = new MarkdownDocument(createTextDocument(source)).toHtml();

    assert.match(html, /<p>MDW-BLOCKQUOTE-EMPTYLINE-MARKER<\/p>/);
});

test('HTML to Markdown conversion errors are propagated without a lossy fallback', () => {
    const provider = new MarkdownEditorProvider({});
    const originalTurndown = provider.turndownService.turndown;
    const originalConsoleError = console.error;
    provider.turndownService.turndown = () => {
        throw new Error('synthetic conversion failure');
    };
    console.error = () => {};

    try {
        assert.throws(
            () => provider.htmlToMarkdown('<h1>Keep me</h1>', createTextDocument('# Keep me\n')),
            /synthetic conversion failure/
        );
    } finally {
        provider.turndownService.turndown = originalTurndown;
        console.error = originalConsoleError;
    }
});

test('Markdown rendering errors are propagated instead of returning editable error content', () => {
    const originalParser = marked.parser;
    const originalConsoleError = console.error;
    marked.parser = () => {
        throw new Error('synthetic render failure');
    };
    console.error = () => {};

    try {
        assert.throws(
            () => new MarkdownDocument(createTextDocument('# Keep me\n')).toHtml(),
            /synthetic render failure/
        );
    } finally {
        marked.parser = originalParser;
        console.error = originalConsoleError;
    }
});

test('document HTML cannot spoof internal code-whitespace metadata', () => {
    const provider = new MarkdownEditorProvider({});
    const markdown = provider.htmlToMarkdown(
        '<p><code data-mdw-code-leading="2020">value</code></p>',
        createTextDocument('')
    );

    assert.match(markdown, /`value`/);
    assert.doesNotMatch(markdown, /` {2}value`/);
});

test('front matter, comments, raw HTML, and reference links survive the first edit', () => {
    const source = [
        '---',
        'title: Demo',
        '---',
        '',
        '# Hello',
        '',
        '<!-- keep this comment -->',
        '',
        '<details open class="extra" data-user-value="yes">',
        '<summary>More</summary>',
        '',
        'Raw **Markdown-looking** content',
        '</details>',
        '',
        '[OpenAI][openai] and [Docs][docs]',
        '',
        '[openai]: https://openai.com "OpenAI"',
        '[docs]: https://example.com/docs',
        '',
    ].join('\n');
    const document = createTextDocument(source);
    const html = new MarkdownDocument(document).toHtml();
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, document);

    assert.match(html, /data-mdw-front-matter="yaml"/);
    assert.doesNotMatch(html, /data-mdw-front-matter="yaml"[^>]*contenteditable="false"/);
    assert.match(html, /data-mdw-opaque-kind="raw-html-block"/);
    assert.match(html, /data-mdw-opaque-kind="reference-link"/);
    assert.match(html, /data-mdw-opaque-kind="reference-definition"/);
    assert.match(html, /class="mdw-opaque-source" contenteditable="false"/);
    assert.match(html, /contenteditable="false" data-mdw-opaque-kind="reference-link"/);
    assert.doesNotMatch(html, /<details\b/);
    assert.equal(markdown, source);
});

test('opaque and front matter block boundaries round-trip without requiring separating blank lines', () => {
    const sources = [
        '---\n---\n\n# Heading\n',
        '---\n# comment-like YAML value\n---\ntext\n',
        '<div>\nraw\n</div>\ntext\n',
        '<!-- keep -->\ntext\n',
        '[label][id]\n\n[id]: /target\ntext\n',
    ];

    for (const source of sources) {
        const document = createTextDocument(source);
        const html = new MarkdownDocument(document).toHtml();
        const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, document);

        assert.doesNotMatch(html, /MDW_OPAQUE/);
        assert.match(html, /data-mdw-(?:opaque-source|front-matter)=/);
        assert.equal(markdown, source);
    }
});

test('raw HTML with private-looking attributes stays opaque and round-trips', () => {
    const source = [
        '<div data-exclude-from-markdown="true">',
        'do not delete',
        '',
        'still part of the raw block',
        '</div>',
        '',
        'before <span data-mdw-heading-marker-length="999999999">raw</span> after',
        '',
    ].join('\n');
    const document = createTextDocument(source);
    const html = new MarkdownDocument(document).toHtml();
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, document);

    assert.doesNotMatch(html, /<div\b[^>]*data-exclude-from-markdown/);
    assert.doesNotMatch(html, /<span\b[^>]*data-mdw-heading-marker-length/);
    assert.equal(markdown, source);
});

test('nested raw HTML containers stay in one opaque block and round-trip exactly', () => {
    const source = [
        '<div>',
        '<div>',
        'inner',
        '</div>',
        '',
        'after',
        '</div>',
        '',
    ].join('\n');
    const document = createTextDocument(source);
    const html = new MarkdownDocument(document).toHtml();
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, document);

    assert.equal((html.match(/data-mdw-opaque-kind="raw-html-block"/g) || []).length, 1);
    assert.equal(markdown, source);
});

test('opaque source markers are restored only when their source exists in the document', () => {
    const provider = new MarkdownEditorProvider({});
    const forgedSource = '<!-- forged source -->\n';
    const encodedSource = Buffer.from(forgedSource, 'utf8').toString('base64');
    const markdown = provider.htmlToMarkdown(
        `<pre data-mdw-opaque-kind="raw-html-block" data-mdw-opaque-source="${encodedSource}"><code>${forgedSource}</code></pre>`,
        createTextDocument('# Actual document\n')
    );

    assert.notEqual(markdown, forgedSource);
    assert.doesNotMatch(markdown, /forged source/);
});

test('untrusted exclusion metadata does not delete document content during conversion', () => {
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(
        '<div data-exclude-from-markdown="true">Keep me</div>',
        createTextDocument('')
    );

    assert.match(markdown, /Keep me/);
});

test('oversized internal numeric metadata is bounded', () => {
    const provider = new MarkdownEditorProvider({});
    const markdown = provider.htmlToMarkdown(
        '<h1 data-mdw-heading-style="setext" data-mdw-heading-marker-length="1000000000">Title</h1>' +
        '<ul><li data-mdw-source-indent="1000000000">Item<ul><li>Child</li></ul></li></ul>',
        createTextDocument('')
    );
    const underline = markdown.split('\n').find((line) => /^=+$/.test(line));

    assert.equal(underline.length, 1024);
    assert.ok(markdown.length < 10_000);
});

test('local images retain their original Markdown path in Webview HTML', () => {
    const webview = {
        asWebviewUri: (uri) => `webview-resource:${uri.fsPath}`,
    };
    const html = new MarkdownDocument(
        createTextDocument('![diagram](images/diagram.png)'),
        webview
    ).toHtml();

    assert.doesNotMatch(html, /\bsrc=/);
    assert.match(html, /data-md-path="images\/diagram\.png"/);
});

for (const terminalType of ['saveDocument', 'closeEditorTab']) {
    test(`a queued ${terminalType} preserves newer edits awaiting application`, async () => {
        const { provider, document, webview } = await createEditorSyncHarness();
        const gate = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
        const saveStarted = gate(), saveMayFinish = gate(), updateStarted = gate(), updateMayFinish = gate();
        const originalSave = document.save;
        let saves = 0;
        document.save = async () => {
            if (++saves === 1) { saveStarted.resolve(); await saveMayFinish.promise; }
            return originalSave();
        };
        let closedText = null;
        provider.closeResidualCustomTabs = async () => { closedText = document.getText(); };
        provider.updateTextDocument = async (_document, markdown) => {
            if (markdown === 'third') { updateStarted.resolve(); await updateMayFinish.promise; }
            document.setText(markdown);
            fireDocumentChange(document);
            return true;
        };
        try {
            const first = webview.sendMessage({ type: 'saveDocument', revision: 1, content: 'first' });
            await saveStarted.promise;
            const second = webview.sendMessage({ type: terminalType, revision: 2, content: 'second' });
            await webview.sendMessage({ type: 'update', revision: 3, content: 'third' });
            await updateStarted.promise;
            await webview.sendMessage({ type: 'update', revision: 4, content: 'fourth' });
            saveMayFinish.resolve();
            await first;
            await new Promise(resolve => setImmediate(resolve));
            updateMayFinish.resolve();
            await second;
            assert.equal(document.getText(), 'fourth');
            if (terminalType === 'saveDocument') assert.equal(document.savedTexts.at(-1), 'fourth');
            else assert.equal(closedText, 'fourth');
            assert.ok(webview.postedMessages.some(message => message.type === 'updateApplied' && message.revision === 4));
        } finally { saveMayFinish.resolve(); updateMayFinish.resolve(); webview.dispose(); }
    });
}

test('raw Markdown HTML cannot spoof the internal image path marker', () => {
    const webview = {
        asWebviewUri: (uri) => `webview-resource:${uri.fsPath}`,
    };
    const source = '<img src="https://example.com/image.png" data-md-path="/private/secret.png">';
    const document = createTextDocument(source);
    const html = new MarkdownDocument(
        document,
        webview
    ).toHtml();
    const markdown = new MarkdownEditorProvider({}).htmlToMarkdown(html, document);

    assert.doesNotMatch(html, /<img\b/);
    assert.match(html, /data-mdw-opaque-kind="raw-html-block"/);
    assert.equal(markdown, source);
});

test('oversized data URL images are rejected before any file is created', async () => {
    const provider = new MarkdownEditorProvider({});
    const originalLimit = MarkdownEditorProvider.maxImportedImageBytes;
    const originalConsoleError = console.error;
    const webviewMessages = [];
    const webview = {
        postMessage: async (message) => webviewMessages.push(message),
        asWebviewUri: (uri) => ({ toString: () => `webview-resource:${uri.path}` }),
    };
    resetVscodeMockState();
    MarkdownEditorProvider.maxImportedImageBytes = 4;
    console.error = () => {};

    try {
        const saved = await provider.saveImageFromDataUrl(
            `data:image/png;base64,${Buffer.alloc(5).toString('base64')}`,
            'image/png',
            createTextDocument(''),
            webview
        );

        assert.equal(saved, false);
        assert.equal(vscodeMockState.writes.length, 0);
        assert.equal(webviewMessages.length, 0);
        assert.match(vscodeMockState.errors.at(-1), /Image is too large/);
    } finally {
        MarkdownEditorProvider.maxImportedImageBytes = originalLimit;
        console.error = originalConsoleError;
    }
});

test('a valid data URL image is saved and inserted on a remote filesystem', async () => {
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6SAAAAABJRU5ErkJggg==', 'base64');
    const provider = new MarkdownEditorProvider({});
    const webviewMessages = [];
    const webview = {
        postMessage: async (message) => {
            webviewMessages.push(message);
            return true;
        },
        asWebviewUri: (uri) => ({ toString: () => `webview-resource:${uri.path}` }),
    };
    resetVscodeMockState();
    vscodeMockState.stats.set('/workspace', { size: 0, type: 2 });
    const document = createTextDocument('');
    document.uri = createMockUri('/workspace/document.md', 'vscode-remote', 'test');

    const saved = await provider.saveImageFromDataUrl(
        `data:image/png;base64,${image.toString('base64')}`,
        'image/png',
        document,
        webview,
        { altText: 'diagram', requestId: 'image-request-1' }
    );

    assert.equal(saved, true);
    assert.equal(vscodeMockState.errors.length, 0);
    assert.equal(vscodeMockState.writes.length, 1);
    assert.deepEqual(Buffer.from(vscodeMockState.writes[0].bytes), image);
    assert.equal(webviewMessages[0].type, 'insertImage');
    assert.equal(webviewMessages[0].requestId, 'image-request-1');
    assert.match(webviewMessages[0].markdown, /^!\[diagram\]\(images\/document\/document\.png\)$/);
    assert.equal(webviewMessages[1].type, 'requestSync');
});

test('concurrent image saves reserve distinct filenames on a remote filesystem', async () => {
    const provider = new MarkdownEditorProvider({});
    const webviewMessages = [];
    const webview = {
        postMessage: async (message) => {
            webviewMessages.push(message);
            return true;
        },
        asWebviewUri: (uri) => ({ toString: () => `webview-resource:${uri.path}` }),
    };
    resetVscodeMockState();
    vscodeMockState.stats.set('/workspace', { size: 0, type: 2 });
    const document = createTextDocument('');
    document.uri = createMockUri('/workspace/document.md', 'vscode-remote', 'test');

    const firstData = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6SAAAAABJRU5ErkJggg==', 'base64');
    const secondData = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    const [firstSaved, secondSaved] = await Promise.all([
        provider.saveImageFromDataUrl(
            `data:image/png;base64,${firstData.toString('base64')}`,
            'image/png',
            document,
            webview,
            { requestId: 'concurrent-image-1' }
        ),
        provider.saveImageFromDataUrl(
            `data:image/png;base64,${secondData.toString('base64')}`,
            'image/png',
            document,
            webview,
            { requestId: 'concurrent-image-2' }
        ),
    ]);

    assert.equal(firstSaved, true);
    assert.equal(secondSaved, true);
    assert.equal(vscodeMockState.writes.length, 2);
    const savedPaths = vscodeMockState.writes.map(({ uri }) => uri.path).sort();
    assert.deepEqual(savedPaths, [
        '/workspace/images/document/document-2.png',
        '/workspace/images/document/document.png',
    ]);
    assert.equal(new Set(savedPaths).size, 2);

    const insertMessages = webviewMessages.filter((message) => message.type === 'insertImage');
    assert.equal(insertMessages.length, 2);
    assert.deepEqual(
        new Set(insertMessages.map((message) => message.requestId)),
        new Set(['concurrent-image-1', 'concurrent-image-2'])
    );
    assert.equal(new Set(insertMessages.map((message) => message.markdown)).size, 2);
});

test('local image URL imports are rejected before their contents are read', async () => {
    const provider = new MarkdownEditorProvider({});
    const originalLimit = MarkdownEditorProvider.maxImportedImageBytes;
    const originalConsoleError = console.error;
    const sourcePath = '/outside/large.png';
    resetVscodeMockState();
    vscodeMockState.stats.set(sourcePath, { size: 5, type: 1 });
    MarkdownEditorProvider.maxImportedImageBytes = 4;
    console.error = () => {};

    try {
        await provider.saveImageFromUri(
            sourcePath,
            createTextDocument(''),
            { postMessage: async () => {}, asWebviewUri: (uri) => uri },
            { source: 'drop' }
        );

        assert.equal(vscodeMockState.reads.length, 0);
        assert.equal(vscodeMockState.writes.length, 0);
        assert.match(vscodeMockState.errors.at(-1), /Local image URLs cannot be imported/);
    } finally {
        MarkdownEditorProvider.maxImportedImageBytes = originalLimit;
        console.error = originalConsoleError;
    }
});

test('remote image downloads enforce declared, streamed, and time limits', async () => {
    const provider = new MarkdownEditorProvider({});
    provider.resolveRemoteHostAddresses = async () => ['93.184.216.34'];
    const originalFetch = globalThis.fetch;
    const originalLimit = MarkdownEditorProvider.maxImportedImageBytes;
    const originalTimeout = MarkdownEditorProvider.remoteImageTimeoutMs;
    const sourceUri = { toString: () => 'https://example.com/image.png' };
    const createHeaders = (values) => ({
        get: (name) => values[String(name).toLowerCase()] ?? null,
    });
    MarkdownEditorProvider.maxImportedImageBytes = 4;

    try {
        let arrayBufferCalled = false;
        globalThis.fetch = async () => ({
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: createHeaders({
                'content-type': 'image/png',
                'content-length': '5',
            }),
            arrayBuffer: async () => {
                arrayBufferCalled = true;
                return new ArrayBuffer(0);
            },
        });
        await assert.rejects(provider.fetchRemoteImage(sourceUri), /Image is too large/);
        assert.equal(arrayBufferCalled, false);

        let readIndex = 0;
        let readerCancelled = false;
        globalThis.fetch = async () => ({
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: createHeaders({ 'content-type': 'image/png' }),
            body: {
                getReader: () => ({
                    read: async () => {
                        const chunks = [new Uint8Array(3), new Uint8Array(2)];
                        return readIndex < chunks.length
                            ? { done: false, value: chunks[readIndex++] }
                            : { done: true };
                    },
                    cancel: async () => {
                        readerCancelled = true;
                    },
                }),
            },
            arrayBuffer: async () => new ArrayBuffer(0),
        });
        await assert.rejects(provider.fetchRemoteImage(sourceUri), /Image is too large/);
        assert.equal(readerCancelled, true);

        readIndex = 0;
        globalThis.fetch = async () => ({
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: createHeaders({ 'content-type': 'image/png' }),
            body: {
                getReader: () => ({
                    read: async () => {
                        const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4])];
                        return readIndex < chunks.length
                            ? { done: false, value: chunks[readIndex++] }
                            : { done: true };
                    },
                    cancel: async () => {},
                }),
            },
        });
        const downloaded = await provider.fetchRemoteImage(sourceUri);
        assert.deepEqual(Array.from(downloaded.bytes), [1, 2, 3, 4]);
        assert.equal(downloaded.mimeType, 'image/png');

        MarkdownEditorProvider.remoteImageTimeoutMs = 10;
        globalThis.fetch = (_url, options) => new Promise((_resolve, reject) => {
            options.signal.addEventListener('abort', () => {
                const error = new Error('aborted');
                error.name = 'AbortError';
                reject(error);
            }, { once: true });
        });
        await assert.rejects(provider.fetchRemoteImage(sourceUri), /timed out/);
    } finally {
        globalThis.fetch = originalFetch;
        MarkdownEditorProvider.maxImportedImageBytes = originalLimit;
        MarkdownEditorProvider.remoteImageTimeoutMs = originalTimeout;
    }
});
