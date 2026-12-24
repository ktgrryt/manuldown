const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createWindow } = require('@mixmark-io/domino');

const source = fs.readFileSync(path.join(__dirname, '../media/modules/DOMUtils.js'), 'utf8');
const modulePromise = import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const editorSource = fs.readFileSync(path.join(__dirname, '../media/editor.js'), 'utf8');
const backspaceHandlerSource = fs.readFileSync(path.join(__dirname, '../media/modules/BackspaceHandler.js'), 'utf8');

async function fixture(html) {
    const { DOMUtils } = await modulePromise;
    const window = createWindow(`<div id="editor">${html}</div>`);
    const editor = window.document.getElementById('editor');
    return { window, editor, domUtils: new DOMUtils(editor) };
}

test('quote commands allow one level and reject nesting or wrapping a selection containing a quote', async () => {
    const f = await fixture('<p>Outside</p><blockquote><p>First</p></blockquote>');
    const [outside, first] = Array.from(f.editor.querySelectorAll('p'));
    for (const [node, allowed] of [[outside, true], [first, false]]) {
        assert.equal(f.domUtils.canInsertQuote({ collapsed: true, startContainer: node, endContainer: node }), allowed);
    }
    assert.equal(f.domUtils.canInsertQuote({
        collapsed: false, startContainer: f.editor, endContainer: f.editor,
        intersectsNode: () => true,
    }), false);
});

test('pasted excess quotes are flattened without discarding their text or formatting', async () => {
    const f = await fixture('<blockquote><p>Target</p></blockquote>');
    const incoming = f.window.document.createElement('div');
    incoming.innerHTML = '<blockquote><p>One</p><blockquote><p><strong>Two</strong></p><blockquote><p>Three</p></blockquote></blockquote></blockquote>';
    f.domUtils.normalizeBlockNesting(incoming);
    assert.ok(!incoming.querySelector('blockquote blockquote'));
    assert.equal(incoming.querySelectorAll('blockquote').length, 1);
    assert.equal(incoming.textContent, 'OneTwoThree');
    assert.equal(incoming.querySelector('strong').textContent, 'Two');
    f.domUtils.normalizeBlockNesting(incoming, f.editor.querySelector('p'));
    assert.equal(incoming.querySelectorAll('blockquote').length, 0);
    assert.equal(incoming.textContent, 'OneTwoThree');
});

test('pasting a callout into another callout retains visible content as ordinary rich text', async () => {
    const f = await fixture('<div data-mdw-callout="true"><div class="mdw-callout-content"><p>Target</p></div></div>');
    const incoming = f.window.document.createElement('div');
    incoming.innerHTML = '<div data-mdw-callout="true"><div class="mdw-callout-title">Tip</div><div class="mdw-callout-content"><p><strong>Body</strong></p></div></div>';
    f.domUtils.normalizeBlockNesting(incoming, f.editor.querySelector('p'));
    assert.equal(incoming.querySelectorAll('[data-mdw-callout]').length, 0);
    assert.equal(incoming.textContent, 'TipBody');
    assert.equal(incoming.querySelector('strong').textContent, 'Body');
});

test('toolbar and slash quote handlers do not mutate the document at the maximum depth', async () => {
    const f = await fixture('<blockquote><p>First</p></blockquote>');
    const node = f.editor.querySelector('p').firstChild;
    const range = { collapsed: true, startContainer: node, endContainer: node };
    for (const name of ['insertEmptyQuote', 'tryWrapQuoteAtCaret', 'tryWrapQuoteFromSelection']) {
        const start = editorSource.indexOf(`    function ${name}(`);
        const end = editorSource.indexOf('\n    }\n', start);
        const run = new Function('window', 'editor', 'domUtils', 'stateManager', `
            ${editorSource.slice(start, end + 6)}
            return ${name}();
        `);
        const original = f.editor.innerHTML;
        run({ getSelection: () => ({ rangeCount: 1, isCollapsed: name !== 'tryWrapQuoteFromSelection', getRangeAt: () => range }) },
            f.editor, f.domUtils, { saveState: () => assert.fail('a rejected command must not change history') });
        assert.equal(f.editor.innerHTML, original);
    }
});

function extractEditorFunction(name) {
    for (const src of [editorSource, backspaceHandlerSource]) {
        const start = src.indexOf(`    function ${name}(`);
        if (start === -1) continue;
        let depth = 0;
        let index = src.indexOf('{', start);
        for (; index < src.length; index++) {
            if (src[index] === '{') depth++;
            else if (src[index] === '}') {
                depth--;
                if (depth === 0) return src.slice(start, index + 1);
            }
        }
    }
    throw new Error(`unclosed or missing ${name}`);
}

class TestRange {
    constructor(doc) {
        this.doc = doc;
        this.startContainer = null;
        this.startOffset = 0;
        this.endContainer = null;
        this.endOffset = 0;
    }
    get collapsed() {
        return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
    }
    get commonAncestorContainer() {
        let node = this.startContainer;
        while (node && node !== this.endContainer && !node.contains?.(this.endContainer)) node = node.parentNode;
        return node;
    }
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; }
    setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; }
    collapse(toStart = false) {
        if (toStart) { this.endContainer = this.startContainer; this.endOffset = this.startOffset; }
        else { this.startContainer = this.endContainer; this.startOffset = this.endOffset; }
    }
    selectNodeContents(node) {
        this.startContainer = node;
        this.startOffset = 0;
        this.endContainer = node;
        this.endOffset = node.nodeType === 3 ? node.data.length : node.childNodes.length;
    }
    setStartBefore(node) {
        this.startContainer = node.parentNode;
        this.startOffset = Array.prototype.indexOf.call(node.parentNode.childNodes, node);
    }
    setEndAfter(node) {
        this.endContainer = node.parentNode;
        this.endOffset = Array.prototype.indexOf.call(node.parentNode.childNodes, node) + 1;
    }
    cloneRange() {
        const copy = new TestRange(this.doc);
        copy.setStart(this.startContainer, this.startOffset);
        copy.setEnd(this.endContainer, this.endOffset);
        return copy;
    }
    _compare(nodeA, offsetA, nodeB, offsetB) {
        if (nodeA === nodeB) return Math.sign(offsetA - offsetB);
        if (nodeB.compareDocumentPosition(nodeA) & 4) return -this._compare(nodeB, offsetB, nodeA, offsetA);
        if (nodeA.contains?.(nodeB)) {
            let child = nodeB;
            while (child.parentNode !== nodeA) child = child.parentNode;
            return Array.prototype.indexOf.call(nodeA.childNodes, child) < offsetA ? 1 : -1;
        }
        return -1;
    }
    intersectsNode(node) {
        if (!node?.parentNode) return false;
        const idx = Array.prototype.indexOf.call(node.parentNode.childNodes, node);
        return this._compare(this.startContainer, this.startOffset, node.parentNode, idx + 1) < 0 &&
            this._compare(node.parentNode, idx, this.endContainer, this.endOffset) < 0;
    }
    cloneContents() {
        const frag = this.doc.createDocumentFragment();
        if (this.collapsed) return frag;
        if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
            frag.appendChild(this.doc.createTextNode(this.startContainer.data.slice(this.startOffset, this.endOffset)));
            return frag;
        }
        if (this.startContainer === this.endContainer) {
            for (let i = this.startOffset; i < this.endOffset; i++) {
                frag.appendChild(this.startContainer.childNodes[i].cloneNode(true));
            }
            return frag;
        }
        const root = this.commonAncestorContainer;
        const walker = (node) => {
            if (node.nodeType === 3) {
                if (!this.intersectsNode(node) && node !== this.startContainer && node !== this.endContainer) return null;
                const s = node === this.startContainer ? this.startOffset : 0;
                const e = node === this.endContainer ? this.endOffset : node.data.length;
                return this.doc.createTextNode(node.data.slice(s, e));
            }
            if (!this.intersectsNode(node) && node !== root) return null;
            const clone = node === root ? this.doc.createDocumentFragment() : node.cloneNode(false);
            for (const child of Array.from(node.childNodes)) {
                const idx = Array.prototype.indexOf.call(node.childNodes, child);
                if (node === this.startContainer && idx < this.startOffset) continue;
                if (node === this.endContainer && idx >= this.endOffset) continue;
                const c = walker(child);
                if (c) clone.appendChild(c);
            }
            return clone;
        };
        return walker(root);
    }
    deleteContents() {
        if (this.collapsed) return;
        if (this.startContainer === this.endContainer && this.startContainer.nodeType === 1) {
            const nodes = Array.from(this.startContainer.childNodes).slice(this.startOffset, this.endOffset);
            nodes.forEach(n => n.remove());
            this.endOffset = this.startOffset;
        }
    }
    extractContents() {
        const frag = this.doc.createDocumentFragment();
        if (this.collapsed) return frag;
        if (this.startContainer === this.endContainer && this.startContainer.nodeType === 1) {
            const nodes = Array.from(this.startContainer.childNodes).slice(this.startOffset, this.endOffset);
            nodes.forEach(n => frag.appendChild(n));
            this.endOffset = this.startOffset;
            return frag;
        }
        return this.cloneContents();
    }
    insertNode(node) {
        if (this.startContainer.nodeType === 1) {
            const ref = this.startContainer.childNodes[this.startOffset] || null;
            this.startContainer.insertBefore(node, ref);
        }
    }
    toString() {
        return this.cloneContents().textContent || '';
    }
}

async function quoteEditingFixture(t, html) {
    const f = await fixture(html);
    const { window, editor, domUtils } = f;
    const { document } = window;
    document.createRange = () => new TestRange(document);
    const previousGlobals = {
        window: global.window,
        document: global.document,
        Node: global.Node,
        NodeFilter: global.NodeFilter,
    };
    Object.assign(global, {
        window,
        document,
        Node: window.Node,
        NodeFilter: window.NodeFilter,
    });
    t.after(() => Object.assign(global, previousGlobals));
    let activeRange = null;
    const selection = {
        get rangeCount() { return activeRange ? 1 : 0; },
        get isCollapsed() { return activeRange ? activeRange.collapsed : true; },
        getRangeAt() { return activeRange; },
        removeAllRanges() { activeRange = null; },
        addRange(r) { activeRange = r; },
    };
    window.getSelection = () => selection;
    const deferred = [];
    const deferCaretPlacement = fn => deferred.push(fn);
    const flush = () => { while (deferred.length) deferred.shift()(); };
    let changes = 0;
    let saves = 0;
    const names = [
        'placeCollapsedCaret', 'applySelectionRange', 'isIgnorableEditorTextValue',
        'isRenderableEditorNode', 'isEffectivelyEmptyBlock', 'isQuoteContainerBlockNode',
        'appendFragmentToBlockquote', 'rangeIntersectsNodeSafely', 'createLineExpandedQuoteRange',
        'tryWrapQuoteAtCaret', 'tryWrapQuoteFromSelection', 'insertEmptyQuote',
        'handleBackspaceAfterMathBlock', 'getClosestBlockElement', 'isAtBlockStartForRange',
        'hasDirectTextContent', 'getDirectTextContent', 'isRangeAtListItemStart', 'isAfterObject',
        'hasCheckboxAtStart', 'hasCheckbox', 'getCheckboxInListItemDirectContent',
        'listItemHasDirectObject', 'hasNestedListChild', 'getFirstDirectTextNode',
        'unwrapListItemContent', 'isEditorEffectivelyEmpty',
        'getFirstDirectTextNodeAfterCheckbox', 'getCheckboxTextMinOffset',
        'getNestedListContainerForListItem', 'convertEmptyNestedListItemToIndentWrapper',
        'handleBackspace', 'handleBlockquoteForwardDelete',
        'isNavigationExcludedElement', 'getNextElementSibling', 'getPreviousElementSibling',
        'getNearestTopLevelElementFromIndex', 'getCtrlKLineContainer', 'getCtrlKLineContainerFromRange',
        'getPreviousTopLevelNavigableSibling', 'getNextNavigableSibling',
        'getPreferredFirstTextNodeForElement', 'getTopLevelBlockquoteForCtrlK',
        'isCtrlKTargetBlockquoteEmpty', 'isEmptyCtrlKLineBlock',
        'replaceBlockquoteWithEmptyParagraph', 'getCtrlKTargetEmptyBlockquoteParagraph',
        'deleteEmptyBlockquoteParagraphForCtrlK', 'deleteEmptyLineForCtrlK',
    ];
    const tableManager = {
        _insertNodeAsBlock(targetRange, node) {
            targetRange.deleteContents();
            targetRange.insertNode(node);
        },
        wrapTables() {},
    };
    const handlers = new Function(
        'window', 'document', 'Node', 'NodeFilter', 'editor', 'domUtils',
        'stateManager', 'tableManager', 'cursorManager', 'codeBlockManager', 'listManager',
        'deferCaretPlacement', 'notifyChange', 'notifyChangeImmediate', 'finishCtrlKDocumentChange',
        `let emacsKillBuffer = '';\nconst pendingDeletionState = { pendingDeleteListItem: null, pendingStrikeCleanup: false, pendingRangeDeleteListContext: null, pendingForwardMergeListItem: null };\nconst execEditorCommand = (command, value = null) => document.execCommand(command, false, value);\nconst getActiveTextNodeAtCursor = (r) => r.startContainer.nodeType === 3 ? { textNode: r.startContainer, offset: r.startOffset } : null;\nconst getDirectNodesFromEditor = () => [];\n${names.map(extractEditorFunction).join('\n')}\nreturn { handleBackspace, handleBlockquoteForwardDelete, deleteEmptyLineForCtrlK, tryWrapQuoteAtCaret, tryWrapQuoteFromSelection, insertEmptyQuote };`
    )(
        window, document, window.Node, window.NodeFilter, editor, domUtils,
        { saveState: () => { saves++; }, saveStateDebounced: () => {} },
        tableManager,
        { getCodeBlockText: c => c.textContent },
        { _editMathSource() {} },
        { outdentListItem() {} },
        deferCaretPlacement,
        () => { changes++; },
        () => { changes++; },
        () => { changes++; }
    );
    return {
        ...f, document, selection, handlers, flush,
        get changes() { return changes; },
        get saves() { return saves; },
        setCollapsed(node, offset) {
            const r = document.createRange();
            r.setStart(node, offset);
            r.collapse(true);
            selection.removeAllRanges();
            selection.addRange(r);
            return r;
        },
        setRange(startNode, startOffset, endNode, endOffset) {
            const r = document.createRange();
            r.setStart(startNode, startOffset);
            r.setEnd(endNode, endOffset);
            selection.removeAllRanges();
            selection.addRange(r);
            return r;
        },
    };
}

test('Backspace at the start of an adjacent second quote merges it into the first and then removes a blank quote line', async (t) => {
    const f = await quoteEditingFixture(t, '<blockquote><p>ajfioeji</p><p><br></p></blockquote>\n<blockquote><p>a</p></blockquote>');
    const secondText = f.editor.querySelectorAll('blockquote')[1].querySelector('p').firstChild;
    f.setCollapsed(secondText, 0);

    assert.equal(f.handlers.handleBackspace(), true);
    f.flush();
    assert.equal(f.editor.querySelectorAll('blockquote').length, 1);
    assert.equal(f.editor.innerHTML, '<blockquote><p>ajfioeji</p><p><br></p><p>a</p></blockquote>');
    assert.equal(f.selection.getRangeAt(0).startContainer, secondText);
    assert.equal(f.selection.getRangeAt(0).startOffset, 0);

    // Pressing Backspace again removes the empty line inside the merged quote rather than re-splitting it.
    assert.equal(f.handlers.handleBackspace(), true);
    f.flush();
    assert.equal(f.editor.querySelectorAll('blockquote').length, 1);
    assert.equal(f.editor.innerHTML, '<blockquote><p>ajfioeji</p><p>a</p></blockquote>');
    assert.equal(f.selection.getRangeAt(0).startContainer, secondText);
    assert.equal(f.selection.getRangeAt(0).startOffset, 0);

    // Pressing Backspace a third time joins the paragraph onto the previous paragraph inside the quote.
    assert.equal(f.handlers.handleBackspace(), true);
    f.flush();
    assert.equal(f.editor.querySelectorAll('blockquote').length, 1);
    assert.equal(f.editor.textContent, 'ajfioejia');
});

test('Backspace at the start of a quote preserves sibling lists/code blocks and only unquotes the first soft-break line', async (t) => {
    const withList = await quoteEditingFixture(t, '<blockquote><p>intro</p><ul><li>item1</li><li>item2</li></ul></blockquote>');
    withList.setCollapsed(withList.editor.querySelector('blockquote p').firstChild, 0);
    assert.equal(withList.handlers.handleBackspace(), true);
    withList.flush();
    assert.equal(withList.editor.innerHTML, '<p>intro</p><blockquote><ul><li>item1</li><li>item2</li></ul></blockquote>');

    const multiline = await quoteEditingFixture(t, '<blockquote><p>line1<br data-mdw-soft-break="true">line2<br data-mdw-soft-break="true">line3</p></blockquote>');
    multiline.setCollapsed(multiline.editor.querySelector('blockquote p').firstChild, 0);
    assert.equal(multiline.handlers.handleBackspace(), true);
    multiline.flush();
    assert.equal(multiline.editor.innerHTML, '<p>line1</p><blockquote><p>line2<br data-mdw-soft-break="true">line3</p></blockquote>');
});

test('Backspace, Delete, and Ctrl+K on an empty paragraph between two quotes merge them into one', async (t) => {
    for (const mode of ['backspace', 'delete', 'ctrlK']) {
        const f = await quoteEditingFixture(t, '<blockquote><p>First</p></blockquote><p><br></p><blockquote><p>Second</p></blockquote>');
        const emptyP = f.editor.children[1];
        const range = f.setCollapsed(emptyP, 0);
        if (mode === 'backspace') {
            assert.equal(f.handlers.handleBackspace(), true);
            f.flush();
            assert.equal(f.selection.getRangeAt(0).startContainer.textContent, 'First');
            assert.equal(f.selection.getRangeAt(0).startOffset, 5);
        } else if (mode === 'delete') {
            assert.equal(f.handlers.handleBlockquoteForwardDelete(f.selection, range), true);
            assert.equal(f.selection.getRangeAt(0).startContainer.textContent, 'Second');
            assert.equal(f.selection.getRangeAt(0).startOffset, 0);
        } else {
            assert.equal(f.handlers.deleteEmptyLineForCtrlK(f.selection, range), true);
            assert.equal(f.selection.getRangeAt(0).startContainer.textContent, 'Second');
            assert.equal(f.selection.getRangeAt(0).startOffset, 0);
        }
        assert.equal(f.editor.querySelectorAll('blockquote').length, 1);
        assert.equal(f.editor.innerHTML, '<blockquote><p>First</p><p>Second</p></blockquote>');
    }
});

test('Delete at the end of a quote merges an adjacent quote or removes an intervening blank paragraph to merge', async (t) => {
    const adjacent = await quoteEditingFixture(t, '<blockquote><p>ajfioeji</p><p><br></p></blockquote><blockquote><p>a</p></blockquote>');
    const trailingEmpty = adjacent.editor.querySelectorAll('blockquote p')[1];
    const r1 = adjacent.setCollapsed(trailingEmpty, 0);
    assert.equal(adjacent.handlers.handleBlockquoteForwardDelete(adjacent.selection, r1), true);
    assert.equal(adjacent.editor.innerHTML, '<blockquote><p>ajfioeji</p><p><br></p><p>a</p></blockquote>');

    const separated = await quoteEditingFixture(t, '<blockquote><p>First</p></blockquote><p><br></p><blockquote><p>Second</p></blockquote>');
    const firstText = separated.editor.querySelector('blockquote p').firstChild;
    const r2 = separated.setCollapsed(firstText, 5);
    assert.equal(separated.handlers.handleBlockquoteForwardDelete(separated.selection, r2), true);
    assert.equal(separated.editor.innerHTML, '<blockquote><p>First</p><p>Second</p></blockquote>');
    assert.equal(separated.selection.getRangeAt(0).startContainer, firstText);
    assert.equal(separated.selection.getRangeAt(0).startOffset, 5);
});

test('wrapping a paragraph between quotes or selecting across multiple quotes consolidates into a single quote', async (t) => {
    const middle = await quoteEditingFixture(t, '<blockquote><p>First</p></blockquote><p>Middle</p><blockquote><p>Last</p></blockquote>');
    middle.setCollapsed(middle.editor.children[1].firstChild, 2);
    assert.equal(middle.handlers.tryWrapQuoteAtCaret(), true);
    middle.flush();
    assert.equal(middle.editor.innerHTML, '<blockquote><p>First</p><p>Middle</p><p>Last</p></blockquote>');

    const spanning = await quoteEditingFixture(t, '<blockquote><p>First</p><p><br></p></blockquote><p>Middle</p><blockquote><p>Last</p></blockquote>');
    const startText = spanning.editor.querySelectorAll('p')[0].firstChild;
    const endText = spanning.editor.querySelectorAll('p')[3].firstChild;
    spanning.setRange(startText, 2, endText, 2);
    assert.equal(spanning.handlers.tryWrapQuoteFromSelection(), true);
    spanning.flush();
    assert.ok(!spanning.editor.querySelector('blockquote blockquote'));
    assert.equal(spanning.editor.innerHTML, '<blockquote><p>First</p><p><br></p><p>Middle</p><p>Last</p></blockquote>');
});

test('Backspace on an empty line immediately below a quote removes that line and moves the caret to the quote end', async (t) => {
    for (const [label, html, expectedHtml] of [
        ['sole trailing blank line', '<blockquote><p>ajoifajeiofjao</p></blockquote><p><br></p>', '<blockquote><p>ajoifajeiofjao</p></blockquote>'],
        ['blank line before text', '<blockquote><p>ajoifajeiofjao</p></blockquote><p><br></p><p>after</p>', '<blockquote><p>ajoifajeiofjao</p></blockquote><p>after</p>'],
        ['first of multiple blank lines', '<blockquote><p>ajoifajeiofjao</p></blockquote><p><br></p><p><br></p><p>after</p>', '<blockquote><p>ajoifajeiofjao</p></blockquote><p><br></p><p>after</p>'],
        ['blank line with caret anchor', '<blockquote><p>ajoifajeiofjao</p></blockquote><p>\u200B</p>', '<blockquote><p>ajoifajeiofjao</p></blockquote>'],
    ]) {
        const f = await quoteEditingFixture(t, html);
        const emptyP = f.editor.children[1];
        if (emptyP.firstChild?.nodeType === 3) {
            f.setCollapsed(emptyP.firstChild, 1);
        } else {
            f.setCollapsed(emptyP, 0);
        }
        assert.equal(f.handlers.handleBackspace(), true, label);
        f.flush();
        assert.equal(f.editor.innerHTML, expectedHtml, label);
        const range = f.selection.getRangeAt(0);
        assert.equal(range.startContainer.textContent, 'ajoifajeiofjao', label);
        assert.equal(range.startOffset, 'ajoifajeiofjao'.length, label);
    }

    // Quote ending with a code block (trailing sentinel newline) or empty nested callout lands cleanly inside editable content.
    const withCode = await quoteEditingFixture(t, '<blockquote><pre><code>abc\n</code></pre></blockquote><p><br></p>');
    withCode.setCollapsed(withCode.editor.children[1], 0);
    assert.equal(withCode.handlers.handleBackspace(), true);
    assert.equal(withCode.editor.innerHTML, '<blockquote><pre><code>abc\n</code></pre></blockquote>');
    assert.equal(withCode.selection.getRangeAt(0).startContainer.textContent, 'abc\n');
    assert.equal(withCode.selection.getRangeAt(0).startOffset, 3);

    const withCallout = await quoteEditingFixture(t, '<blockquote><div class="mdw-callout" data-mdw-callout="true"><div class="mdw-callout-title" contenteditable="false">NOTE</div><div class="mdw-callout-content"><p><br></p></div></div></blockquote><p><br></p>');
    withCallout.setCollapsed(withCallout.editor.children[1], 0);
    assert.equal(withCallout.handlers.handleBackspace(), true);
    assert.equal(withCallout.selection.getRangeAt(0).startContainer, withCallout.editor.querySelector('.mdw-callout-content p'));
    assert.equal(withCallout.selection.getRangeAt(0).startOffset, 0);
});
