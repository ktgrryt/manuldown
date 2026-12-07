const assert = require('node:assert/strict');
const test = require('node:test');
const { loadPdfModules, uri } = require('./helpers/pdf-modules');

let changeListener;
let capturedVersion = 1;
const initialSource = '# Title\n\nFirst paragraph.\n\n## Second section\n\nBody.\n';
let source = initialSource;
const document = { uri: uri('/workspace/document.md'), getText: () => source, get version() { return capturedVersion; } };
const writes = [];
const renames = [];
let savedTarget = uri('/workspace/export.pdf');
const panels = [];
const fakeVscode = {
    env: { remoteName: undefined, uiKind: 1, language: 'ja', openExternal: async () => true },
    UIKind: { Desktop: 1 }, ViewColumn: { Active: 1 },
    workspace: {
        getConfiguration: () => ({ get: (_key, fallback) => fallback }),
        onDidChangeTextDocument: callback => { changeListener = callback; return { dispose() {} }; },
        onDidChangeConfiguration: () => ({ dispose() {} }),
        fs: {
            writeFile: async (target, bytes) => writes.push([target, bytes]),
            rename: async (...args) => renames.push(args), delete: async () => {},
        },
    },
    window: {
        createWebviewPanel() {
            const listeners = [];
            const panel = {
                messages: [], reveal() {},
                webview: { cspSource: 'https://test.invalid', asWebviewUri: target => target,
                    onDidReceiveMessage() {}, postMessage: async message => { panel.messages.push(message); return true; } },
                onDidDispose: listener => listeners.push(listener),
                dispose: () => listeners.forEach(listener => listener()),
            };
            panels.push(panel); return panel;
        },
        showSaveDialog: async () => savedTarget,
        showInformationMessage: async () => undefined,
    },
    commands: { executeCommand: async () => {} },
};
const {
    PdfPreviewProvider,
    renderer,
    pdfBreakStorageKey,
    pdfBreakDocumentId,
    PDF_BREAK_STORE_KEY,
    readStoredBreakAnchors,
} = loadPdfModules(fakeVscode);
const originalRenderer = renderer.renderPdf;
const calls = [];
const preferences = new Map();
const context = { extensionUri: uri('/extension'), globalState: {
    keys: () => [...preferences.keys()],
    get: key => preferences.get(key),
    update: async (key, value) => {
        if (value === undefined) { preferences.delete(key); }
        else { preferences.set(key, value); }
    },
} };

test.beforeEach(() => {
    capturedVersion = 1;
    source = initialSource;
    preferences.clear();
    writes.length = 0; renames.length = 0; panels.length = 0; calls.length = 0;
    savedTarget = uri('/workspace/export.pdf');
    renderer.renderPdf = async options => {
        calls.push(options);
        return { bytes: Buffer.from(`%PDF-${calls.length}`), warnings: [] };
    };
});
test.after(() => { renderer.renderPdf = originalRenderer; });

async function fixture(t, capture = async () => ({ source, version: capturedVersion }), resolveImage = async () => null) {
    const provider = new PdfPreviewProvider(context);
    t.after(() => provider.dispose());
    await provider.open(document, capture, resolveImage);
    const entry = provider.previews.get(document.uri.toString());
    await provider.handleMessage(entry, { type: 'ready' });
    const message = (type, extra = {}) => provider.handleMessage(entry, {
        type, sessionId: entry.sessionId, revision: entry.session.revision, ...extra,
    });
    return { provider, entry, message };
}

test('PDF preview saves the displayed PDF bytes without regenerating at export time', async t => {
    const { entry, message } = await fixture(t);
    await message('export');
    assert.equal(writes.length, 0, 'No export until the viewer confirms its display');
    await message('displayed');
    const bytes = entry.session.pdf.bytes;
    await message('export');
    assert.equal(calls.length, 1);
    assert.equal(writes.length, 1);
    assert.equal(writes[0][1], bytes);
    assert.equal(renames[0][1].path, '/workspace/export.pdf');
    assert.deepEqual(renames[0][2], { overwrite: true });
});

test('exporting again captures a pending image resize before reusing the preview', async t => {
    const imagePath = encodeURI('images/手順書/設定画面.png');
    source = `![設定画面](${imagePath})\n`;
    const resolveImage = async source => {
        assert.equal(source, imagePath);
        return 'data:image/png;base64,aGVsbG8=';
    };
    const { provider, entry, message } = await fixture(t, undefined, resolveImage);
    await message('displayed');
    const previous = entry.session.pdf.bytes;
    const captureResize = async () => {
        source = `![設定画面|96x48](${imagePath})\n`;
        capturedVersion++;
        changeListener({ document });
        return { source, version: capturedVersion };
    };
    await provider.open(document, captureResize, resolveImage);
    assert.match(calls.at(-1).html, /<img\b[^>]* width="96"/);
    await message('export');
    assert.equal(writes.length, 0);
    await message('displayed');
    await message('export');
    assert.notDeepEqual(writes[0][1], previous);
    assert.equal(writes[0][1], entry.session.pdf.bytes);

    const session = entry.session;
    await provider.open(document, async () => ({ source, version: capturedVersion }), resolveImage);
    assert.equal(entry.session, session);
    assert.equal(calls.length, 2, 'Reopening the same snapshot retains its preview and adjustment history');
});

test('PDF preview uses English controls even when VS Code is Japanese', async t => {
    const { entry } = await fixture(t);
    const html = entry.panel.webview.html;
    assert.match(html, /<html lang="en">/);
    assert.match(html, /PDF preview/);
    assert.match(html, /Page breaks/);
    assert.match(html, /Reset layout and page breaks/);
    assert.match(html, /Zoom level/);
    assert.doesNotMatch(html, /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u);
});

test('page breaks regenerate only the PDF and require a fresh display acknowledgement', async t => {
    const { entry, message } = await fixture(t);
    await message('displayed');
    const original = document.getText();
    const id = entry.session.content.blocks[2].id;
    await message('break', { id, enabled: true });
    assert.deepEqual(calls.at(-1).breaks, [id]);
    assert.equal(document.getText(), original);
    await message('export');
    assert.equal(writes.length, 0);
    await message('displayed');
    await message('export');
    assert.equal(writes.length, 1);
    await message('undo');
    assert.equal(entry.session.breaks.size, 0);
});

test('the export notification does not block further preview adjustments', async t => {
    const original = fakeVscode.window.showInformationMessage;
    fakeVscode.window.showInformationMessage = () => new Promise(() => {});
    t.after(() => { fakeVscode.window.showInformationMessage = original; });
    const { entry, message } = await fixture(t);
    await message('displayed');
    await message('export');
    assert.equal(writes.length, 1);
    assert.equal(entry.saving, false);
    const id = entry.session.content.blocks[2].id;
    await message('break', { id, enabled: true });
    assert.deepEqual(calls.at(-1).breaks, [id]);
});

test('document changes invalidate the preview and refresh preserves source-associated breaks', async t => {
    const { entry, message } = await fixture(t);
    await message('layout', { layout: { paper: 'Letter', landscape: true } });
    await message('displayed');
    const id = entry.session.content.blocks[2].id;
    await message('break', { id, enabled: true });
    source = '# Inserted title\n\nNew paragraph.\n\n' + source;
    capturedVersion++;
    changeListener({ document });
    assert.equal(entry.session.stale, true);
    await message('displayed');
    await message('export');
    assert.equal(writes.length, 0);
    await message('reload');
    assert.equal(entry.session.stale, false);
    assert.deepEqual([...entry.session.breaks], [id]);
    assert.equal(entry.session.layout.paper, 'Letter');
    assert.equal(entry.session.layout.landscape, true);
});

test('page breaks survive preview disposal and a new provider, including persisted undo and redo', async t => {
    const first = await fixture(t);
    await first.message('displayed');
    const id = first.entry.session.content.blocks[2].id;
    await first.message('break', { id, enabled: true });
    const stored = readStoredBreakAnchors(context.globalState, document.uri.toString());
    assert.equal(preferences.get(PDF_BREAK_STORE_KEY).version, 2);
    assert.equal(stored.anchors.length, 1);
    assert.equal('rect' in stored.anchors[0], false);
    first.provider.dispose();
    source = 'New introduction.\n\n' + source;
    capturedVersion++;
    const second = await fixture(t);
    assert.deepEqual([...second.entry.session.breaks], [id]);
    await second.message('displayed');
    await second.message('break', { id, enabled: false });
    assert.equal(readStoredBreakAnchors(context.globalState, document.uri.toString()), undefined);
    assert.equal(preferences.has(PDF_BREAK_STORE_KEY), false);
    await second.message('undo');
    assert.deepEqual([...second.entry.session.breaks], [id]);
    assert.equal(readStoredBreakAnchors(context.globalState, document.uri.toString()).anchors.length, 1);
    await second.message('redo');
    assert.equal(readStoredBreakAnchors(context.globalState, document.uri.toString()), undefined);
    assert.equal(preferences.has(PDF_BREAK_STORE_KEY), false);
    assert.equal(source.includes('pagebreak'), false);
});

test('deleted source breaks are removed with a notice and stale-canvas clicks are ignored', async t => {
    const { entry, message } = await fixture(t);
    const id = entry.session.content.blocks[2].id;
    await message('break', { id, enabled: true });
    assert.equal(entry.session.breaks.size, 0, 'No clicks before the current PDF has been displayed');
    await message('displayed');
    await message('break', { id, enabled: true });
    await message('break', { id, enabled: false, revision: 0 });
    assert.deepEqual([...entry.session.breaks], [id]);
    source = source.replace('## Second section\n\n', '');
    capturedVersion++;
    changeListener({ document });
    await message('reload');
    assert.equal(entry.session.breaks.size, 0);
    assert.match(entry.session.content.warnings.join(' '), /1 page break.*removed/);
    assert.equal(readStoredBreakAnchors(context.globalState, document.uri.toString()), undefined);
    assert.equal(preferences.has(PDF_BREAK_STORE_KEY), false);
});

test('persistence errors are visible without losing this preview or preventing export', async t => {
    const update = context.globalState.update;
    context.globalState.update = async () => { throw new Error('Disk full'); };
    t.after(() => { context.globalState.update = update; });
    const { entry, message } = await fixture(t);
    await message('displayed');
    await message('break', { id: entry.session.content.blocks[2].id, enabled: true });
    assert.equal(entry.session.breaks.size, 1);
    assert.match(entry.panel.messages.filter(message => message.type === 'state').at(-1).warnings.join(' '), /could not be saved/);
    await message('displayed');
    await message('export');
    assert.equal(writes.length, 1);
});

test('failed refresh cannot export the old document and cancelling save writes nothing', async t => {
    let fail = false;
    const { entry, message } = await fixture(t, async () => {
        if (fail) throw new Error('Finish the current edit');
        return { source, version: capturedVersion };
    });
    await message('displayed');
    savedTarget = undefined;
    await message('export');
    assert.equal(writes.length, 0);
    fail = true;
    await message('reload');
    assert.equal(entry.session.stale, true);
    assert.match(entry.error, /Finish the current edit/);
    savedTarget = uri('/workspace/export.pdf');
    await message('export');
    assert.equal(writes.length, 0);
});

test('late generation results cannot replace the latest layout', async t => {
    const { provider, entry, message } = await fixture(t);
    const pending = [];
    renderer.renderPdf = options => new Promise(resolve => pending.push({ options, resolve }));
    const earlier = message('layout', { layout: { landscape: true } });
    await new Promise(resolve => setImmediate(resolve));
    const latest = message('layout', { layout: { paper: 'Letter', landscape: true } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pending[0].options.signal.aborted, true);
    pending[1].resolve({ bytes: Buffer.from('%PDF-latest'), warnings: [] });
    await latest;
    pending[0].resolve({ bytes: Buffer.from('%PDF-late'), warnings: [] });
    await earlier;
    assert.equal(entry.session.pdf.bytes.toString(), '%PDF-latest');
    assert.equal(entry.busy, false);
    provider.dispose();
    assert.equal(pending[1].options.signal.aborted, true);
});

test('PDF preview undo/redo restores layout preference and accepts history shortcuts outside break-editing mode', async t => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { entry, message } = await fixture(t);
    await message('displayed');
    await message('layout', { layout: { paper: 'Letter', landscape: true } });
    assert.equal(preferences.get('manulDown.pdf.layout').paper, 'Letter');
    assert.equal(preferences.get('manulDown.pdf.layout').landscape, true);

    await message('undo');
    assert.equal(entry.session.layout.paper, 'A4');
    assert.equal(entry.session.layout.landscape, false);
    assert.equal(preferences.get('manulDown.pdf.layout').paper, 'A4');
    assert.equal(preferences.get('manulDown.pdf.layout').landscape, false);

    await message('redo');
    assert.equal(entry.session.layout.paper, 'Letter');
    assert.equal(preferences.get('manulDown.pdf.layout').paper, 'Letter');

    const previewScript = fs.readFileSync(path.join(__dirname, '..', 'media', 'pdf-preview.js'), 'utf8');
    assert.doesNotMatch(previewScript, /if \(!editingBreaks \|\| !\(event\.metaKey \|\| event\.ctrlKey\)/);
});

test('resetAll clears persisted page breaks and restores default layout with undo support', async t => {
    const { entry, message } = await fixture(t);
    await message('displayed');
    const id = entry.session.content.blocks[2].id;
    await message('layout', { layout: { paper: 'Letter', landscape: true, margin: 'narrow', fontSize: 'large', pageNumbers: false, headingBreaks: 'h2' } });
    await message('displayed');
    await message('break', { id, enabled: true });
    assert.equal(entry.session.hasAdjustments, true);
    assert.equal(readStoredBreakAnchors(context.globalState, document.uri.toString()).anchors.length, 1);

    await message('resetAll');
    assert.deepEqual(entry.session.layout, {
        paper: 'A4', landscape: false, margin: 'standard', fontSize: 'standard', pageNumbers: true, headingBreaks: 'none',
    });
    assert.equal(entry.session.breaks.size, 0);
    assert.equal(entry.session.hasAdjustments, false);
    assert.deepEqual(preferences.get('manulDown.pdf.layout'), entry.session.layout);
    assert.equal(readStoredBreakAnchors(context.globalState, document.uri.toString()), undefined);
    assert.equal(preferences.has(PDF_BREAK_STORE_KEY), false);
    assert.deepEqual(calls.at(-1).breaks, []);
    assert.equal(calls.at(-1).layout.paper, 'A4');

    const latestState = entry.panel.messages.filter(item => item.type === 'state').at(-1);
    assert.equal(latestState.hasAdjustments, false);
    assert.equal(latestState.canUndo, true);

    await message('undo');
    assert.equal(entry.session.layout.paper, 'Letter');
    assert.equal(entry.session.layout.landscape, true);
    assert.deepEqual([...entry.session.breaks], [id]);
    assert.equal(readStoredBreakAnchors(context.globalState, document.uri.toString()).anchors.length, 1);
});

test('reopened document updates preview binding and refreshes even when document version resets', async t => {
    const { provider, entry, message } = await fixture(t);
    await message('displayed');
    const reopenedSource = '# Title\n\nFirst paragraph without extra breaks.\n\n## Second section\n\nBody.\n';
    const reopenedDoc = { uri: document.uri, getText: () => reopenedSource, version: 1 };
    const captureReopened = async () => ({ source: reopenedSource, version: reopenedDoc.version, document: reopenedDoc });

    provider.bindDocument(reopenedDoc, captureReopened, async () => null);
    assert.equal(entry.document, reopenedDoc);
    assert.equal(entry.session.stale, true);

    await message('reload');
    assert.equal(entry.session.stale, false);
    assert.equal(entry.source, reopenedSource);
    assert.match(calls.at(-1).html, /First paragraph without extra breaks/);
    await message('displayed');
    await message('export');
    assert.equal(writes.length, 1);

    // A later change event on a fresh TextDocument instance with the same version
    // number but different text still marks the preview stale and updates entry.document.
    const editedSource = reopenedSource.replace('Body.', 'Updated body.');
    const editedDoc = { uri: document.uri, getText: () => editedSource, version: 1 };
    changeListener({ document: editedDoc });
    assert.equal(entry.document, editedDoc);
    assert.equal(entry.session.stale, true);
});

test('opening a preview migrates legacy break keys into the unified LRU store and cleans them up', async t => {
    const first = await fixture(t);
    await first.message('displayed');
    const id = first.entry.session.content.blocks[2].id;
    await first.message('break', { id, enabled: true });
    const savedAnchors = readStoredBreakAnchors(context.globalState, document.uri.toString()).anchors;
    first.provider.dispose();

    const otherUri = uri('/workspace/other.md').toString();
    const emptyUri = uri('/workspace/empty.md').toString();
    preferences.clear();
    preferences.set(pdfBreakStorageKey(document.uri.toString()), { version: 1, anchors: savedAnchors });
    preferences.set(pdfBreakStorageKey(otherUri), { version: 1, anchors: savedAnchors });
    preferences.set(pdfBreakStorageKey(emptyUri), { version: 1, anchors: [] });

    const second = await fixture(t);
    assert.deepEqual([...second.entry.session.breaks], [id]);
    assert.equal(preferences.has(pdfBreakStorageKey(document.uri.toString())), false);
    assert.equal(preferences.has(pdfBreakStorageKey(otherUri)), false);
    assert.equal(preferences.has(pdfBreakStorageKey(emptyUri)), false);

    const store = preferences.get(PDF_BREAK_STORE_KEY);
    assert.equal(store.version, 2);
    assert.deepEqual(store.entries.map(item => item.id), [
        pdfBreakDocumentId(document.uri.toString()),
        pdfBreakDocumentId(otherUri),
    ]);
});

test('restoring a document moves it to the front of the LRU break store', async t => {
    const first = await fixture(t);
    await first.message('displayed');
    const id = first.entry.session.content.blocks[2].id;
    await first.message('break', { id, enabled: true });
    const savedAnchors = readStoredBreakAnchors(context.globalState, document.uri.toString()).anchors;
    first.provider.dispose();

    const newerUri = uri('/workspace/newer.md').toString();
    preferences.set(PDF_BREAK_STORE_KEY, {
        version: 2,
        entries: [
            { id: pdfBreakDocumentId(newerUri), anchors: savedAnchors, updatedAt: 200 },
            { id: pdfBreakDocumentId(document.uri.toString()), anchors: savedAnchors, updatedAt: 100 },
        ],
    });

    const reopened = await fixture(t);
    assert.deepEqual([...reopened.entry.session.breaks], [id]);
    const store = preferences.get(PDF_BREAK_STORE_KEY);
    assert.deepEqual(store.entries.map(item => item.id), [
        pdfBreakDocumentId(document.uri.toString()),
        pdfBreakDocumentId(newerUri),
    ]);
});
