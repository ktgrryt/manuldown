const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const domino = require('@mixmark-io/domino');

function importModule(relativePath) {
    return import(pathToFileURL(path.join(__dirname, '..', relativePath)).href);
}

test('DOMUtils.cleanupGhostStyles preserves Mermaid SVG inline styles and foreignObject label spans', async () => {
    const { DOMUtils } = await importModule('media/modules/DOMUtils.js');
    const win = domino.createWindow(
        '<div id="editor">' +
        '<p style="color: red"><span style="font-weight: bold">pasted</span></p>' +
        '<pre><code class="language-mermaid">graph TD; A-->B;</code>' +
        '<div class="mermaid-preview" contenteditable="false" data-exclude-from-markdown="true">' +
        '<svg style="max-width: 400px"><g style="fill: blue"><foreignObject><div style="display: table-cell"><span class="nodeLabel">A</span></div></foreignObject></g></svg>' +
        '</div></pre>' +
        '</div>'
    );
    const editor = win.document.getElementById('editor');
    const nodeListProto = Object.getPrototypeOf(editor.querySelectorAll('span'));
    const prevForEach = nodeListProto.forEach;
    nodeListProto.forEach = Array.prototype.forEach;
    try {
        new DOMUtils(editor).cleanupGhostStyles();
        assert.ok(!editor.querySelector('p').hasAttribute('style'));
        assert.ok(!editor.querySelector('p span'));
        const svg = editor.querySelector('.mermaid-preview svg');
        assert.equal(svg.getAttribute('style'), 'max-width: 400px');
        assert.equal(editor.querySelector('.mermaid-preview span.nodeLabel')?.textContent, 'A');
    } finally {
        if (prevForEach === undefined) delete nodeListProto.forEach;
        else nodeListProto.forEach = prevForEach;
    }
});

test('CodeBlockGapManager.isEmpty treats inline math, footnote refs, and opaque sources as non-empty', async () => {
    const { CodeBlockGapManager } = await importModule('media/modules/CodeBlockGapManager.js');
    const win = domino.createWindow(
        '<div id="editor">' +
        '<p id="math-gap" data-mdw-code-gap="true"><span class="mdw-math" data-mdw-math="inline" contenteditable="false"></span></p>' +
        '<p id="fn-gap" data-mdw-code-gap="true"><sup data-mdw-footnote-ref="1"></sup></p>' +
        '<p id="empty-gap" data-mdw-code-gap="true">\u200B</p>' +
        '</div>'
    );
    const editor = win.document.getElementById('editor');
    const gapManager = new CodeBlockGapManager(editor);
    assert.equal(gapManager.isEmpty(win.document.getElementById('math-gap')), false);
    assert.equal(gapManager.isEmpty(win.document.getElementById('fn-gap')), false);
    assert.equal(gapManager.isEmpty(win.document.getElementById('empty-gap')), true);
});

test('TableManager._ensureCellNotEmpty places <br> before structure handles and Delete on right edge does not delete table', async () => {
    const { TableManager } = await importModule('media/modules/TableManager.js');
    const win = domino.createWindow(
        '<div id="editor">' +
        '<div class="md-table-wrapper">' +
        '<span class="md-table-edge md-table-edge-left" data-table-edge="left">\u200B</span>' +
        '<table><tbody><tr><td><span class="md-table-structure-handle" data-exclude-from-markdown="true"></span></td></tr></tbody></table>' +
        '<span class="md-table-edge md-table-edge-right" data-table-edge="right">\u200B</span>' +
        '</div>' +
        '<div class="md-table-insert-line vertical" data-exclude-from-markdown="true" contenteditable="false"></div>' +
        '</div>'
    );
    const editor = win.document.getElementById('editor');
    const prevWindow = global.window;
    const prevDocument = global.document;
    const prevNode = global.Node;
    win.getSelection = () => ({ rangeCount: 0 });
    global.window = win;
    global.document = win.document;
    global.Node = win.Node;

    try {
        const tm = new TableManager(editor, { getFirstTextNode: () => null, getLastTextNode: () => null }, { saveState() {} }, () => {});
        const cell = editor.querySelector('td');
        tm._ensureCellNotEmpty(cell);
        assert.equal(cell.firstChild.tagName, 'BR', '<br> must be inserted before .md-table-structure-handle');
        assert.equal(cell.lastChild.classList.contains('md-table-structure-handle'), true);

        // Mock selection on right edge and press forward Delete: table must remain intact
        // and native contenteditable deletion inside the edge div must be prevented.
        const rightEdge = editor.querySelector('.md-table-edge-right');
        rightEdge.dataset = { tableEdge: 'right' };
        tm._getEdgeFromSelection = () => rightEdge;
        let anchored = false;
        tm._setCursorToEdge = () => { anchored = true; };
        let prevented = false;
        const handled = tm.handleBackspaceKeydown({
            key: 'Delete', metaKey: false, altKey: false, ctrlKey: false,
            preventDefault() { prevented = true; },
        });
        assert.equal(handled, true);
        assert.equal(prevented, true);
        assert.equal(anchored, true);
        assert.ok(editor.querySelector('table'), 'forward Delete on right edge must not delete the table');
    } finally {
        global.window = prevWindow;
        global.document = prevDocument;
        global.Node = prevNode;
    }
});
