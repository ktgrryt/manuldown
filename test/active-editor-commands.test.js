const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

class MockTabInputCustom {
    constructor(uri, viewType) {
        this.uri = uri;
        this.viewType = viewType;
    }
}

class MockTabInputText {
    constructor(uri) {
        this.uri = uri;
    }
}

function createMockUri(fsPath) {
    return {
        scheme: 'file',
        fsPath,
        path: fsPath,
        toString() {
            return `file://${fsPath}`;
        },
    };
}

function createTextDocument(fsPath, text = '| a | b |\n| --- | --- |\n| c | d |\n') {
    return {
        uri: createMockUri(fsPath),
        fileName: fsPath,
        languageId: 'markdown',
        version: 1,
        isDirty: false,
        getText: () => text,
        positionAt: () => ({ line: 0, character: 0 }),
        offsetAt: () => 0,
        lineAt: () => ({ text: '' }),
    };
}

function createPanelHarness({ active = false, visible = true, viewColumn = 1 } = {}) {
    const postedMessages = [];
    let viewStateListener = null;
    let disposeListener = null;
    const panel = {
        active,
        visible,
        viewColumn,
        webview: {
            options: {},
            html: '',
            onDidReceiveMessage: () => ({ dispose() {} }),
            postMessage: async (message) => {
                postedMessages.push(message);
                return true;
            },
        },
        reveal(column) {
            if (column !== undefined) {
                panel.viewColumn = column;
            }
            panel.active = true;
            panel.visible = true;
        },
        onDidChangeViewState(listener) {
            viewStateListener = listener;
            return { dispose() {} };
        },
        onDidDispose(listener) {
            disposeListener = listener;
            return { dispose() {} };
        },
    };
    return {
        panel,
        postedMessages,
        setActive(next) {
            panel.active = next;
            if (viewStateListener) {
                viewStateListener({ webviewPanel: panel });
            }
        },
        dispose() {
            if (disposeListener) {
                disposeListener();
            }
        },
    };
}

function createVscodeHarness() {
    const registeredCommands = new Map();
    const infoMessages = [];
    let customEditorProvider = null;
    const activeTabGroup = { viewColumn: 1, activeTab: undefined };
    const tabGroups = {
        all: [activeTabGroup],
        activeTabGroup,
        onDidChangeTabs: () => ({ dispose() {} }),
    };

    const vscodeMock = {
        Disposable: {
            from: (...items) => ({
                dispose() {
                    for (const item of items) {
                        item?.dispose?.();
                    }
                },
            }),
        },
        TabInputCustom: MockTabInputCustom,
        TabInputText: MockTabInputText,
        ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
        Uri: {
            file: createMockUri,
            parse: (raw) => createMockUri(String(raw).replace(/^file:\/\//, '')),
            joinPath: (base, ...segments) => createMockUri([base.fsPath, ...segments].join('/')),
        },
        workspace: {
            textDocuments: [],
            workspaceFolders: [],
            isTrusted: true,
            getConfiguration: () => ({
                get: (_key, fallback) => fallback,
                inspect: () => undefined,
                update: async () => {},
            }),
            onDidChangeConfiguration: () => ({ dispose() {} }),
            onDidChangeTextDocument: () => ({ dispose() {} }),
            onWillSaveTextDocument: () => ({ dispose() {} }),
            onDidSaveTextDocument: () => ({ dispose() {} }),
            onDidOpenTextDocument: () => ({ dispose() {} }),
            onDidCloseTextDocument: () => ({ dispose() {} }),
            onWillRenameFiles: () => ({ dispose() {} }),
            onDidRenameFiles: () => ({ dispose() {} }),
            onDidDeleteFiles: () => ({ dispose() {} }),
            onDidCreateFiles: () => ({ dispose() {} }),
            onDidGrantWorkspaceTrust: () => ({ dispose() {} }),
            fs: { stat: async () => ({ type: 1 }) },
        },
        window: {
            visibleTextEditors: [],
            activeTextEditor: undefined,
            tabGroups,
            showInformationMessage: async (message) => {
                infoMessages.push(message);
                return undefined;
            },
            showWarningMessage: async () => undefined,
            showErrorMessage: async () => undefined,
            registerCustomEditorProvider: (_viewType, provider) => {
                customEditorProvider = provider;
                return { dispose() {} };
            },
            registerFileDecorationProvider: () => ({ dispose() {} }),
            onDidChangeActiveTextEditor: () => ({ dispose() {} }),
            onDidChangeVisibleTextEditors: () => ({ dispose() {} }),
        },
        commands: {
            registerCommand: (id, callback) => {
                registeredCommands.set(id, callback);
                return { dispose() {} };
            },
            executeCommand: async () => undefined,
        },
    };

    return {
        vscodeMock,
        registeredCommands,
        infoMessages,
        activeTabGroup,
        getProvider: () => customEditorProvider,
        setActiveTab(input, viewColumn = 1) {
            activeTabGroup.viewColumn = viewColumn;
            activeTabGroup.activeTab = input
                ? { input, group: { viewColumn } }
                : undefined;
        },
    };
}

function loadExtensionWithMock(vscodeMock) {
    const extensionPath = require.resolve('../out/extension');
    const providerPath = require.resolve('../out/editor/MarkdownEditorProvider');
    const originalLoad = Module._load;
    delete require.cache[extensionPath];
    delete require.cache[providerPath];
    Module._load = function patchedLoad(request, parent, isMain) {
        if (request === 'vscode') {
            return vscodeMock;
        }
        return originalLoad.call(this, request, parent, isMain);
    };
    try {
        return require(extensionPath);
    } finally {
        Module._load = originalLoad;
        delete require.cache[extensionPath];
        delete require.cache[providerPath];
    }
}

async function setupExtensionWithPanels(t) {
    const harness = createVscodeHarness();
    const ext = loadExtensionWithMock(harness.vscodeMock);
    const context = {
        subscriptions: [],
        extensionUri: createMockUri('/ext'),
        globalStorageUri: createMockUri('/storage'),
        globalState: {
            get: (_k, d) => d,
            update: async () => {},
        },
    };
    await ext.activate(context);
    t.after(async () => {
        await ext.deactivate();
    });

    const provider = harness.getProvider();
    assert.ok(provider, 'MarkdownEditorProvider should be registered');
    provider.getWebviewLocalResourceRoots = () => [];
    provider.getHtmlForWebview = () => '<html></html>';
    provider.keepEditorTabOpenOnExplorerClick = () => {};

    const openPanel = async (fsPath, options = {}) => {
        const doc = createTextDocument(fsPath);
        const view = createPanelHarness(options);
        provider.explicitlyRequested = true;
        await provider.resolveCustomTextEditor(doc, view.panel, {});
        return { doc, view };
    };

    return { ...harness, provider, openPanel };
}

test('manulDown.undo targets the active ManulDown tab even when webviewPanel.active is false', async (t) => {
    const { registeredCommands, infoMessages, setActiveTab, openPanel } = await setupExtensionWithPanels(t);
    const first = await openPanel('/workspace/first.md', { active: false, visible: true, viewColumn: 1 });
    const second = await openPanel('/workspace/second.md', { active: false, visible: true, viewColumn: 2 });

    setActiveTab(new MockTabInputCustom(second.doc.uri, 'manulDown.editor'), 2);

    const undoCommand = registeredCommands.get('manulDown.undo');
    assert.equal(typeof undoCommand, 'function');
    undoCommand();

    assert.deepEqual(infoMessages, []);
    assert.deepEqual(first.view.postedMessages, []);
    assert.deepEqual(second.view.postedMessages, [{ type: 'historyCommand', direction: 'undo' }]);
});

test('manulDown.undo selects the matching viewColumn when the same document is open in two groups', async (t) => {
    const { registeredCommands, infoMessages, setActiveTab, openPanel } = await setupExtensionWithPanels(t);
    const col1 = await openPanel('/workspace/shared.md', { active: false, visible: true, viewColumn: 1 });
    const col2 = await openPanel('/workspace/shared.md', { active: false, visible: true, viewColumn: 2 });

    setActiveTab(new MockTabInputCustom(col2.doc.uri, 'manulDown.editor'), 2);

    registeredCommands.get('manulDown.undo')();

    assert.deepEqual(infoMessages, []);
    assert.deepEqual(col1.view.postedMessages, []);
    assert.deepEqual(col2.view.postedMessages, [{ type: 'historyCommand', direction: 'undo' }]);
});

test('manulDown.undo does not target a background ManulDown editor when another editor tab is active', async (t) => {
    const { registeredCommands, infoMessages, setActiveTab, openPanel } = await setupExtensionWithPanels(t);
    const md = await openPanel('/workspace/doc.md', { active: false, visible: true, viewColumn: 1 });

    setActiveTab(new MockTabInputText(createMockUri('/workspace/other.ts')), 2);
    registeredCommands.get('manulDown.undo')();

    assert.deepEqual(md.view.postedMessages, []);
    assert.deepEqual(infoMessages, ['Open a ManulDown editor to use document history.']);

    infoMessages.length = 0;
    setActiveTab(new MockTabInputCustom(createMockUri('/workspace/doc.md'), 'other.customEditor'), 2);
    registeredCommands.get('manulDown.undo')();

    assert.deepEqual(md.view.postedMessages, []);
    assert.deepEqual(infoMessages, ['Open a ManulDown editor to use document history.']);
});
