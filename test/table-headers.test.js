const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');
const { unzipSync, strFromU8 } = require('./helpers/zip');
const { loadPdfModules, uri } = require('./helpers/pdf-modules');

const tableManagerSource = fs.readFileSync(
    path.join(__dirname, '..', 'media', 'modules', 'TableManager.js'),
    'utf8'
);
const tableManagerModulePromise = import(
    `data:text/javascript;base64,${Buffer.from(tableManagerSource).toString('base64')}`
);
const domUtilsSource = fs.readFileSync(
    path.join(__dirname, '..', 'media', 'modules', 'DOMUtils.js'),
    'utf8'
);
const domUtilsModulePromise = import(
    `data:text/javascript;base64,${Buffer.from(domUtilsSource).toString('base64')}`
);

function createMockUri(uriPath, scheme = 'file', authority = '') {
    return {
        fsPath: scheme === 'file' ? uriPath : '',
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
        workspace: {
            getWorkspaceFolder: () => null,
            getConfiguration: () => ({
                get: (_key, defaultValue) => defaultValue,
            }),
        },
        window: {},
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
            TableHeaders: require('../out/editor/TableHeaders'),
        };
    } finally {
        Module._load = originalLoad;
    }
}

function createDocument(text) {
    return {
        uri: createMockUri('/workspace/doc.md'),
        getText: () => text,
    };
}

async function withTableManagerDom(html, callback, options = {}) {
    const { TableManager } = await tableManagerModulePromise;
    const { DOMUtils } = await domUtilsModulePromise;
    const window = domino.createWindow(`<!DOCTYPE html><body><div id="editor">${html}</div></body>`);
    const document = window.document;
    // Domino lacks HTMLElement.prototype.dataset; mirror real browser behavior in tests.
    if (!Object.getOwnPropertyDescriptor(window.Element.prototype, 'dataset')) {
        Object.defineProperty(window.Element.prototype, 'dataset', {
            get() {
                const el = this;
                return new Proxy({}, {
                    get: (_t, prop) => el.getAttribute(`data-${String(prop).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`),
                    set: (_t, prop, value) => {
                        el.setAttribute(`data-${String(prop).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(value));
                        return true;
                    },
                });
            },
            configurable: true,
        });
    }
    if (typeof window.Element.prototype.getBoundingClientRect !== 'function') {
        window.Element.prototype.getBoundingClientRect = function () {
            return { left: 40, top: 80, right: 240, bottom: 120, width: 200, height: 40 };
        };
    }
    if (!Object.getOwnPropertyDescriptor(window.Element.prototype, 'rowIndex')) {
        Object.defineProperty(window.Element.prototype, 'rowIndex', {
            get() {
                if (this.tagName !== 'TR') return undefined;
                const table = this.closest('table');
                return table ? Array.from(table.rows).indexOf(this) : -1;
            },
            configurable: true,
        });
    }
    if (!Object.getOwnPropertyDescriptor(window.Element.prototype, 'cellIndex')) {
        Object.defineProperty(window.Element.prototype, 'cellIndex', {
            get() {
                if (this.tagName !== 'TD' && this.tagName !== 'TH') return undefined;
                const row = this.parentElement;
                return row && row.cells ? Array.from(row.cells).indexOf(this) : -1;
            },
            configurable: true,
        });
    }
    if (typeof document.createRange !== 'function') {
        document.createRange = () => ({
            collapsed: true,
            startContainer: null,
            startOffset: 0,
            endContainer: null,
            endOffset: 0,
            setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
            setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; },
            collapse() { this.collapsed = true; },
        });
    }
    const editor = document.getElementById('editor');
    const original = {
        window: global.window,
        document: global.document,
        Node: global.Node,
        NodeFilter: global.NodeFilter,
        navigator: global.navigator,
    };
    Object.assign(global, {
        window,
        document,
        Node: window.Node,
        NodeFilter: window.NodeFilter,
    });
    Object.defineProperty(global, 'navigator', {
        value: { platform: 'MacIntel' },
        configurable: true,
    });
    window.getSelection = () => ({
        rangeCount: 0,
        removeAllRanges() {},
        addRange() {},
    });
    let savedStates = 0;
    let committedStates = 0;
    let notifyCount = 0;
    const stateManager = {
        saveState() { savedStates++; },
        commitStateAfterChange() { committedStates++; },
    };
    const domUtils = new DOMUtils(editor);
    const manager = new TableManager(editor, domUtils, stateManager, options);
    manager.notifyChange = () => { notifyCount++; };
    manager.wrapTables();

    try {
        await callback({
            window,
            document,
            editor,
            manager,
            domUtils,
            getStats: () => ({ savedStates, committedStates, notifyCount }),
        });
    } finally {
        global.window = original.window;
        global.document = original.document;
        global.Node = original.Node;
        global.NodeFilter = original.NodeFilter;
        Object.defineProperty(global, 'navigator', {
            value: original.navigator,
            configurable: true,
        });
    }
}

test('TableHeaders parses and formats metadata comments strictly', () => {
    const { TableHeaders } = loadExtensionModules();

    assert.deepEqual(
        TableHeaders.parseTableHeaderCommentLine('<!-- manuldown:table header-row="false" -->'),
        { headerRow: false, headerCol: false }
    );
    assert.deepEqual(
        TableHeaders.parseTableHeaderCommentLine('<!-- manuldown:table header-col="true" -->'),
        { headerRow: true, headerCol: true }
    );
    assert.deepEqual(
        TableHeaders.parseTableHeaderCommentLine("  <!-- manuldown:table header-col='true' header-row='false' -->  "),
        { headerRow: false, headerCol: true }
    );
    assert.equal(TableHeaders.parseTableHeaderCommentLine('<!-- manuldown:table -->'), null);
    assert.equal(TableHeaders.parseTableHeaderCommentLine('<!-- manuldown:table unknown="true" -->'), null);
    assert.equal(TableHeaders.parseTableHeaderCommentLine('<!-- manuldown:table header-row="maybe" -->'), null);
    assert.equal(TableHeaders.parseTableHeaderCommentLine('<!-- manuldown:table header-row="true" header-row="false" -->'), null);

    assert.equal(TableHeaders.formatTableHeaderComment({ headerRow: true, headerCol: false }), '');
    assert.equal(
        TableHeaders.formatTableHeaderComment({ headerRow: false, headerCol: false }),
        '<!-- manuldown:table header-row="false" -->'
    );
    assert.equal(
        TableHeaders.formatTableHeaderComment({ headerRow: true, headerCol: true }),
        '<!-- manuldown:table header-col="true" -->'
    );
    assert.equal(
        TableHeaders.formatTableHeaderComment({ headerRow: false, headerCol: true }),
        '<!-- manuldown:table header-row="false" header-col="true" -->'
    );
});

test('MarkdownDocument renders all four table header configurations and preserves alignment', () => {
    const { MarkdownDocument } = loadExtensionModules();

    const renderDom = (md) => {
        const html = new MarkdownDocument(createDocument(md)).toHtml();
        return domino.createWindow(`<div>${html}</div>`).document;
    };

    // 1. Default GFM table (headerRow: true, headerCol: false)
    {
        const doc = renderDom('| A | B |\n| :--- | ---: |\n| 1 | 2 |\n');
        const table = doc.querySelector('table');
        assert.equal(table.hasAttribute('data-mdw-header-row'), false);
        assert.equal(table.hasAttribute('data-mdw-header-col'), false);
        assert.equal(table.querySelectorAll('thead tr th').length, 2);
        assert.equal(table.querySelectorAll('tbody tr td').length, 2);
        assert.equal(table.querySelectorAll('tbody tr th').length, 0);
        assert.equal(table.rows[0].cells[1].getAttribute('align'), 'right');
    }

    // 2. Header row OFF, header col OFF
    {
        const doc = renderDom('<!-- manuldown:table header-row="false" -->\n| A | B |\n| :--- | ---: |\n| 1 | 2 |\n');
        const table = doc.querySelector('table');
        assert.equal(table.getAttribute('data-mdw-header-row'), 'false');
        assert.equal(table.hasAttribute('data-mdw-header-col'), false);
        assert.ok(!table.querySelector('thead'));
        assert.equal(table.querySelectorAll('th').length, 0);
        assert.equal(table.querySelectorAll('tbody tr').length, 2);
        assert.deepEqual(
            Array.from(table.rows, r => Array.from(r.cells, c => `${c.tagName}:${c.textContent}`)),
            [['TD:A', 'TD:B'], ['TD:1', 'TD:2']]
        );
        assert.equal(table.rows[0].cells[1].getAttribute('align'), 'right');
    }

    // 3. Header row ON, header col ON
    {
        const doc = renderDom('<!-- manuldown:table header-col="true" -->\n| A | B |\n| --- | --- |\n| 1 | 2 |\n');
        const table = doc.querySelector('table');
        assert.equal(table.hasAttribute('data-mdw-header-row'), false);
        assert.equal(table.getAttribute('data-mdw-header-col'), 'true');
        assert.equal(table.querySelectorAll('thead tr th').length, 2);
        assert.deepEqual(
            Array.from(table.rows, r => Array.from(r.cells, c => `${c.tagName}:${c.getAttribute('scope') || ''}:${c.textContent}`)),
            [['TH::A', 'TH::B'], ['TH:row:1', 'TD::2']]
        );
    }

    // 4. Header row OFF, header col ON
    {
        const doc = renderDom('<!-- manuldown:table header-row="false" header-col="true" -->\n| A | B |\n| --- | --- |\n| 1 | 2 |\n');
        const table = doc.querySelector('table');
        assert.equal(table.getAttribute('data-mdw-header-row'), 'false');
        assert.equal(table.getAttribute('data-mdw-header-col'), 'true');
        assert.ok(!table.querySelector('thead'));
        assert.deepEqual(
            Array.from(table.rows, r => Array.from(r.cells, c => `${c.tagName}:${c.getAttribute('scope') || ''}:${c.textContent}`)),
            [['TH:row:A', 'TD::B'], ['TH:row:1', 'TD::2']]
        );
    }

    // 5. Stray or malformed comments stay opaque raw HTML and do not corrupt surrounding content
    {
        const doc = renderDom('<!-- manuldown:table header-row="false" -->\n\nNot a table\n');
        assert.ok(!doc.querySelector('table'));
        assert.ok(doc.querySelector('[data-mdw-opaque-kind="raw-html-block"]'));
    }
});

test('Markdown roundtrip preserves untouched annotated tables and serializes toggled header states', () => {
    const { MarkdownDocument, MarkdownEditorProvider } = loadExtensionModules();
    const provider = new MarkdownEditorProvider({ subscriptions: [] });

    const original = [
        '<!-- manuldown:table header-row="false"  header-col="true" -->',
        '|  Key  | Value |',
        '| ----- | ----- |',
        '|  foo  | bar   |',
        '',
    ].join('\n');

    const doc = createDocument(original);
    const renderedHtml = new MarkdownDocument(doc).toHtml();

    // Unchanged annotated table preserves original source bytes verbatim.
    assert.equal(provider.htmlToMarkdown(renderedHtml, doc), original);

    // Toggling header-row back ON (leaving header-col ON) updates the comment cleanly.
    const toggledHtml = renderedHtml
        .replace(' data-mdw-header-row="false"', '')
        .replace('<tbody>\n<tr>\n<th scope="row">Key</th>\n<td>Value</td>\n</tr>\n',
            '<thead>\n<tr>\n<th>Key</th>\n<th>Value</th>\n</tr>\n</thead>\n<tbody>\n');
    const serialized = provider.htmlToMarkdown(toggledHtml, doc);
    assert.equal(
        serialized,
        '<!-- manuldown:table header-col="true" -->\n|  Key  | Value |\n| ----- | ----- |\n|  foo  | bar   |\n'
    );

    // Turning header-col OFF too returns to clean standard GFM with no comment.
    const defaultHtml = toggledHtml
        .replace(' data-mdw-header-col="true"', '')
        .replace('<th scope="row">foo</th>', '<td>foo</td>');
    assert.equal(
        provider.htmlToMarkdown(defaultHtml, doc),
        '|  Key  | Value |\n| ----- | ----- |\n|  foo  | bar   |\n'
    );

    // Blockquote-nested annotated table roundtrips cleanly.
    const quoted = [
        '> <!-- manuldown:table header-row="false" -->',
        '> | A | B |',
        '> | --- | --- |',
        '> | 1 | 2 |',
    ].join('\n');
    const quotedHtml = new MarkdownDocument(createDocument(quoted)).toHtml();
    assert.ok(quotedHtml.includes('data-mdw-header-row="false"'));
    assert.equal(provider.htmlToMarkdown(quotedHtml, createDocument(quoted)), quoted);
});

test('TableManager shows header toggles only for full top row or leftmost column selection and toggles header state', async () => {
    await withTableManagerDom(
        '<table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody><tr><td>A1</td><td>A2</td></tr><tr><td>B1</td><td>B2</td></tr></tbody></table>',
        ({ document, editor, manager, getStats }) => {
            const table = editor.querySelector('table');

            // Selecting row 0 via structure selection reveals the Header row switch (ON).
            manager._setStructureSelection('row', table, 0);
            const popover = document.querySelector('.md-table-header-popover');
            assert.ok(popover);
            assert.equal(popover.hidden, false);
            let toggle = popover.querySelector('button.md-table-header-toggle');
            assert.equal(toggle.getAttribute('data-header-axis'), 'row');
            assert.equal(toggle.getAttribute('aria-checked'), 'true');
            assert.equal(toggle.textContent, 'Header row');

            // Selecting row 1 hides the popover.
            manager._setStructureSelection('row', table, 1);
            assert.equal(popover.hidden, true);

            // Selecting col 0 via structure selection reveals the Header column switch (OFF).
            manager._setStructureSelection('col', table, 0);
            assert.equal(popover.hidden, false);
            toggle = popover.querySelector('button.md-table-header-toggle');
            assert.equal(toggle.getAttribute('data-header-axis'), 'col');
            assert.equal(toggle.getAttribute('aria-checked'), 'false');
            assert.equal(toggle.textContent, 'Header column');

            // Selecting col 1 hides the popover.
            manager._setStructureSelection('col', table, 1);
            assert.equal(popover.hidden, true);

            // Clicking Header row toggle turns headerRow OFF and converts row 0 to <td> in <tbody>.
            manager._setStructureSelection('row', table, 0);
            toggle = popover.querySelector('button.md-table-header-toggle');
            toggle.click();
            assert.equal(table.getAttribute('data-mdw-header-row'), 'false');
            assert.ok(!table.querySelector('thead'));
            assert.deepEqual(
                Array.from(table.rows[0].cells, c => c.tagName),
                ['TD', 'TD']
            );
            assert.equal(popover.hidden, false);
            assert.equal(popover.querySelector('button.md-table-header-toggle').getAttribute('aria-checked'), 'false');
            assert.equal(getStats().savedStates, 1);
            assert.equal(getStats().notifyCount, 1);

            // Clicking Header column toggle turns headerCol ON and marks col 0 as <th scope="row">.
            manager._setStructureSelection('col', table, 0);
            toggle = popover.querySelector('button.md-table-header-toggle');
            toggle.click();
            assert.equal(table.getAttribute('data-mdw-header-col'), 'true');
            assert.deepEqual(
                Array.from(table.rows, r => Array.from(r.cells, c => `${c.tagName}:${c.getAttribute('scope') || ''}`)),
                [['TH:row', 'TD:'], ['TH:row', 'TD:'], ['TH:row', 'TD:']]
            );
            assert.equal(popover.querySelector('button.md-table-header-toggle').getAttribute('aria-checked'), 'true');

            // Cell-range selection covering all of row 0 shows Header row toggle; partial hides it.
            manager.clearStructureSelection();
            assert.equal(popover.hidden, true);
            manager.selectCellRange(table.rows[0].cells[0], table.rows[0].cells[1]);
            assert.equal(popover.hidden, false);
            assert.equal(popover.querySelector('button.md-table-header-toggle').getAttribute('data-header-axis'), 'row');

            // Partial row 0 selection (single cell) hides it.
            manager.selectCellRange(table.rows[0].cells[0], table.rows[0].cells[0]);
            assert.equal(popover.hidden, true);

            // Full col 0 cell-range selection shows Header column toggle.
            manager.selectCellRange(table.rows[0].cells[0], table.rows[2].cells[0]);
            assert.equal(popover.hidden, false);
            assert.equal(popover.querySelector('button.md-table-header-toggle').getAttribute('data-header-axis'), 'col');
        }
    );
});

test('TableManager keeps row and column headers pinned to position 0 across reordering, insertion, and deletion', async () => {
    await withTableManagerDom(
        '<table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody><tr><td>A1</td><td>A2</td></tr><tr><td>B1</td><td>B2</td></tr></tbody></table>',
        ({ editor, manager }) => {
            const table = editor.querySelector('table');

            // Row reorder with headerRow ON: moving row 0 to row 1 promotes old row 1 into <thead><th>.
            manager._reorderRows(table, 0, 2);
            assert.equal(table.getAttribute('data-mdw-header-row'), null);
            assert.equal(table.querySelectorAll('thead tr').length, 1);
            assert.deepEqual(
                Array.from(table.rows, r => Array.from(r.cells, c => `${c.tagName}:${c.textContent}`)),
                [['TH:A1', 'TH:A2'], ['TD:H1', 'TD:H2'], ['TD:B1', 'TD:B2']]
            );

            // Turn headerCol ON and reorder col 0 to col 1: new col 0 becomes <th scope="row">, old col 0 becomes <td>.
            manager.setTableHeaderConfig(table, { headerRow: true, headerCol: true });
            manager._reorderColumns(table, 0, 2);
            assert.deepEqual(
                Array.from(table.rows, r => Array.from(r.cells, c => `${c.tagName}:${c.getAttribute('scope') || ''}:${c.textContent}`)),
                [
                    ['TH::A2', 'TH::A1'],
                    ['TH:row:H2', 'TD::H1'],
                    ['TH:row:B2', 'TD::B1'],
                ]
            );

            // Turn headerRow OFF while keeping headerCol ON, then swap row 0 and row 1:
            // stays headerless on row 0, and col 0 remains <th scope="row"> in every row.
            manager.setTableHeaderConfig(table, { headerRow: false, headerCol: true });
            manager._reorderRows(table, 0, 2);
            assert.ok(!table.querySelector('thead'));
            assert.deepEqual(
                Array.from(table.rows, r => Array.from(r.cells, c => `${c.tagName}:${c.getAttribute('scope') || ''}:${c.textContent}`)),
                [
                    ['TH:row:H2', 'TD::H1'],
                    ['TH:row:A2', 'TD::A1'],
                    ['TH:row:B2', 'TD::B1'],
                ]
            );

            // Inserting a column at index 0 pins headerCol to the new col 0.
            manager._insertColumn(table, 0, 0);
            assert.deepEqual(
                Array.from(table.rows[0].cells, c => `${c.tagName}:${c.getAttribute('scope') || ''}`),
                ['TH:row', 'TD:', 'TD:']
            );

            // Deleting col 0 promotes the next column to <th scope="row">.
            manager._deleteColumnAt(table, 0, 0);
            assert.deepEqual(
                Array.from(table.rows[0].cells, c => `${c.tagName}:${c.getAttribute('scope') || ''}`),
                ['TH:row', 'TD:']
            );
        }
    );
});

test('TableManager respects defaultHeaderRow setting when creating new tables', async () => {
    await withTableManagerDom(
        '<p><br></p>',
        ({ manager }) => {
            const defaultWrapper = manager._createTableWrapper(2, 2);
            const defaultTable = defaultWrapper.querySelector('table');
            assert.equal(defaultTable.hasAttribute('data-mdw-header-row'), false);
            assert.ok(defaultTable.querySelector('thead'));
            assert.equal(defaultTable.rows[0].cells[0].tagName, 'TH');
            assert.equal(defaultTable.rows[1].cells[0].tagName, 'TD');
        },
        { getDefaultHeaderConfig: () => ({ headerRow: true, headerCol: false }) }
    );

    await withTableManagerDom(
        '<p><br></p>',
        ({ manager }) => {
            const offWrapper = manager._createTableWrapper(2, 2);
            const offTable = offWrapper.querySelector('table');
            assert.equal(offTable.getAttribute('data-mdw-header-row'), 'false');
            assert.equal(offTable.hasAttribute('data-mdw-header-col'), false);
            assert.ok(!offTable.querySelector('thead'));
            assert.deepEqual(
                Array.from(offTable.rows, r => Array.from(r.cells, c => c.tagName)),
                [['TD', 'TD'], ['TD', 'TD']]
            );
        },
        { getDefaultHeaderConfig: () => ({ headerRow: false, headerCol: false }) }
    );
});

test('HTML, PDF, and Word exports reflect table header row and header column settings', async () => {
    let saved;
    const target = uri('/workspace/table-headers.docx');
    const sourceUri = uri('/workspace/table-headers.md');
    const extensionUri = uri(path.resolve(__dirname, '..'));
    for (const key of Object.keys(require.cache)) {
        if (key.includes(`${path.sep}out${path.sep}export${path.sep}`)) {
            delete require.cache[key];
        }
    }
    const { buildPdfContent, exportWord } = loadPdfModules({
        window: {
            showSaveDialog: async () => target,
            showInformationMessage: () => {},
            showWarningMessage: () => {},
        },
        workspace: {
            getConfiguration: () => ({ get: () => '/nonexistent/manuldown-test-browser' }),
            fs: {
                writeFile: async (temporary, bytes) => { saved = { temporary, parts: unzipSync(bytes) }; },
                rename: async () => {},
                delete: async () => {},
            },
        },
    });

    const source = [
        '<!-- manuldown:table header-row="false" -->',
        '| R1C1 | R1C2 |',
        '| --- | --- |',
        '| R2C1 | R2C2 |',
        '',
        '<!-- manuldown:table header-row="false" header-col="true" -->',
        '| LabelA | ValA |',
        '| --- | --- |',
        '| LabelB | ValB |',
    ].join('\n');

    // HTML / PDF content builder
    const pdfContent = await buildPdfContent(source, sourceUri, async () => null);
    assert.equal(pdfContent.blocks.filter(block => !block.nested).length, 2);
    assert.equal(pdfContent.blocks.filter(block => block.nested && block.kind === 'tr').length, 2);
    const pdfDoc = domino.createWindow(`<main>${pdfContent.html}</main>`).document;
    const tables = Array.from(pdfDoc.querySelectorAll('table'));
    assert.equal(tables.length, 2);
    assert.equal(tables[0].hasAttribute('data-mdw-header-row'), false);
    assert.ok(!tables[0].querySelector('thead'));
    assert.equal(tables[0].querySelectorAll('th').length, 0);
    assert.equal(tables[1].hasAttribute('data-mdw-header-col'), false);
    assert.ok(!tables[1].querySelector('thead'));
    assert.deepEqual(
        Array.from(tables[1].rows, r => Array.from(r.cells, c => `${c.tagName}:${c.getAttribute('scope') || ''}`)),
        [['TH:row', 'TD:'], ['TH:row', 'TD:']]
    );

    // Word export
    await exportWord(extensionUri, sourceUri, async () => ({ source }), async () => null);
    const docxXml = strFromU8(saved.parts['word/document.xml']);
    const docxTables = docxXml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) || [];
    assert.equal(docxTables.length, 2);
    // First table has header-row="false" and no header column: no header shading F0F3F6 and no tblHeader.
    assert.ok(!docxTables[0].includes('F0F3F6'), 'headerless table should not use header cell shading');
    assert.ok(!docxTables[0].includes('<w:tblHeader'), 'headerless table should not emit tblHeader');
    // Second table has header-col="true": column 1 cells carry header shading F0F3F6 and bold.
    assert.ok(docxTables[1].includes('F0F3F6'), 'header-column table should shade header cells');
    assert.ok(!docxTables[1].includes('<w:tblHeader'), 'header-row="false" table should not emit tblHeader');
});

test('clicking a column or row structure handle focuses the editor without scrolling to top', async () => {
    await withTableManagerDom(
        '<table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody><tr><td>A1</td><td>A2</td></tr></tbody></table>',
        async ({ editor, manager }) => {
            const table = editor.querySelector('table');
            const colHandle = table.querySelector('.md-table-col-handle');
            assert.ok(colHandle);

            editor.scrollTop = 640;
            editor.scrollLeft = 0;
            const focusCalls = [];
            Object.defineProperty(editor, 'focus', {
                value: (options) => {
                    focusCalls.push(options);
                    // Simulate browser jumping to top if preventScroll is missing or ignored.
                    editor.scrollTop = 0;
                },
                configurable: true,
            });

            const handled = manager.handleMouseDown({
                button: 0,
                target: colHandle,
                clientX: 60,
                clientY: 80,
                preventDefault() {},
            });
            assert.equal(handled, true);
            manager._handleStructureDragMouseUp({ clientX: 60, clientY: 80 });

            await new Promise((resolve) => setTimeout(resolve, 10));
            assert.equal(focusCalls.length, 1);
            assert.deepEqual(focusCalls[0], { preventScroll: true });
            assert.equal(editor.scrollTop, 640);
        }
    );
});
