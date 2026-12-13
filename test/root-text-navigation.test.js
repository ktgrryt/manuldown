const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');

function importModule(name) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'media/modules', name), 'utf8');
    return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}
const modules = Promise.all([importModule('DOMUtils.js'), importModule('CursorManager.js')]);
const editorSource = fs.readFileSync(path.join(__dirname, '..', 'media/editor.js'), 'utf8');
const keyboardNavHandlerSource = fs.readFileSync(path.join(__dirname, '..', 'media/modules/KeyboardNavHandler.js'), 'utf8');

function extractEditorFunction(name) {
    for (const src of [editorSource, keyboardNavHandlerSource]) {
        const start = src.indexOf(`    function ${name}(`);
        if (start >= 0) {
            const end = src.indexOf('\n    }', start);
            assert.ok(end > start, `${name} exists`);
            return src.slice(start, end + '\n    }'.length);
        }
    }
    assert.fail(`${name} exists`);
}

function childIndex(node) {
    return Array.from(node.parentNode.childNodes).indexOf(node);
}

// Preserve DOM boundary ordering, including a parent boundary before its text.
// Equality-only comparators would incorrectly report every earlier caret as end.
function comparePoints(aNode, aOffset, bNode, bOffset) {
    if (aNode === bNode) return Math.sign(aOffset - bOffset);
    if (aNode.contains(bNode)) {
        let child = bNode;
        while (child.parentNode !== aNode) child = child.parentNode;
        return aOffset <= childIndex(child) ? -1 : 1;
    }
    if (bNode.contains(aNode)) return -comparePoints(bNode, bOffset, aNode, aOffset);
    const ancestors = [];
    for (let node = aNode; node; node = node.parentNode) ancestors.push(node);
    let bChild = bNode;
    while (!ancestors.includes(bChild.parentNode)) bChild = bChild.parentNode;
    let aChild = aNode;
    while (aChild.parentNode !== bChild.parentNode) aChild = aChild.parentNode;
    return Math.sign(childIndex(aChild) - childIndex(bChild));
}

class TestRange {
    constructor() { this.collapsed = true; }
    setStart(node, offset) {
        this.startContainer = node;
        this.startOffset = offset;
        if (this.collapsed || !this.endContainer) this.setEnd(node, offset);
    }
    setEnd(node, offset) {
        this.endContainer = node;
        this.endOffset = offset;
        this.collapsed = this.startContainer === node && this.startOffset === offset;
    }
    collapse(toStart) {
        if (toStart) this.setEnd(this.startContainer, this.startOffset);
        else { this.startContainer = this.endContainer; this.startOffset = this.endOffset; }
        this.collapsed = true;
    }
    setStartBefore(node) { this.setStart(node.parentNode, childIndex(node)); }
    setStartAfter(node) { this.setStart(node.parentNode, childIndex(node) + 1); }
    selectNode(node) {
        this.setStartBefore(node);
        this.setEnd(node.parentNode, childIndex(node) + 1);
    }
    selectNodeContents(node) {
        this.setStart(node, 0);
        this.setEnd(node, node.nodeType === 3 ? node.data.length : node.childNodes.length);
    }
    cloneRange() { return Object.assign(new TestRange(), this); }
    compareBoundaryPoints(how, other) {
        assert.ok(how === TestRange.START_TO_START || how === TestRange.END_TO_END);
        return how === TestRange.START_TO_START
            ? comparePoints(this.startContainer, this.startOffset, other.startContainer, other.startOffset)
            : comparePoints(this.endContainer, this.endOffset, other.endContainer, other.endOffset);
    }
    get commonAncestorContainer() { return this.startContainer; }
}
TestRange.START_TO_START = 0;
TestRange.END_TO_END = 2;

async function fixture(t, textHtml = 'あああああ') {
    const [{ DOMUtils }, { CursorManager }] = await modules;
    const window = domino.createWindow(`<div id="editor">${textHtml}` +
        '<div class="md-table-insert-line vertical" data-exclude-from-markdown="true" contenteditable="false" aria-hidden="true" style="display:none"></div>' +
        '<div class="md-table-insert-line horizontal" data-exclude-from-markdown="true" contenteditable="false" aria-hidden="true" style="display:none"></div></div>');
    const document = window.document;
    const editor = document.getElementById('editor');
    const nodeListPrototype = Object.getPrototypeOf(editor.querySelectorAll('a'));
    const originalForEach = nodeListPrototype.forEach;
    nodeListPrototype.forEach = Array.prototype.forEach;
    let range = null;
    const selection = {
        get rangeCount() { return range ? 1 : 0; },
        get isCollapsed() { return !!range?.collapsed; },
        getRangeAt: () => range,
        removeAllRanges: () => { range = null; },
        addRange: next => { range = next; },
    };
    window.getSelection = () => selection;
    document.createRange = () => new TestRange();
    const globals = { window, document, Node: window.Node, Range: TestRange,
        NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 } };
    const originals = Object.fromEntries(Object.keys(globals).map(key => [key, global[key]]));
    Object.assign(global, globals);
    t.after(() => {
        if (originalForEach === undefined) delete nodeListPrototype.forEach;
        else nodeListPrototype.forEach = originalForEach;
        for (const [key, value] of Object.entries(originals)) {
            if (value === undefined) delete global[key];
            else global[key] = value;
        }
    });
    const cursorManager = new CursorManager(editor, new DOMUtils(editor));
    return {
        editor, selection, cursorManager,
        placeCaret(node, offset) {
            range = new TestRange();
            range.setStart(node, offset);
            range.collapse(true);
            return range;
        },
    };
}

function hostNavigation(f) {
    const dependencies = {
        editor: f.editor, cursorManager: f.cursorManager, isMac: true,
        settingsState: { useVsCodeCtrlP: false },
        tableManager: { handleCtrlNavKeydown: () => false },
        footnoteManager: { handleKeydown: () => false },
        inlineTocManager: { handleKeyDown: () => false },
        // Native ArrowRight owns plain first-line text. Host Ctrl+F continues
        // through the logical-end check and the custom forward movement path.
        handleArrowKeydown: () => false,
        recordCtrlNavHandled() {},
        getSelectedCodeBlockLanguageLabel: () => null,
        isHRSelected: () => false,
        isCursorOnCheckbox: () => false,
        moveCursorOutOfInlineCodeRight: () => false,
        handleEmptyLineAboveCodeBlockNav: () => false,
        exitCodeBlockDownIfAtEnd: () => false,
        getSelectedImageNodeFromRange: () => null,
        getCtrlKTargetImageAtLeftEdge: () => null,
        isAtBlockquoteEnd: () => false,
        notifyChange: () => assert.fail('Navigation must not edit the document'),
        syncImageCaretEdgeIndicatorsNow() {},
        correctCheckboxCursorPosition() {},
        deferCaretPlacement: callback => callback(),
    };
    return new Function(...Object.keys(dependencies),
        `${extractEditorFunction('createArrowNavEventFromDirection')}
        ${extractEditorFunction('handleEmacsNavKeydown')}
        return handleEmacsNavKeydown;`
    )(...Object.values(dependencies));
}

test('ordinary text arrows move over whole emoji and combining sequences in both directions', async t => {
    const text = 'a😀e\u0301👨‍👩‍👧‍👦🇯🇵👍🏽z';
    const f = await fixture(t, `<p>above</p><p>${text}</p>`);
    const node = f.editor.querySelectorAll('p')[1].firstChild;
    const original = f.cursorManager.domUtils.getCleanedHTML();
    const boundaries = [0, ...Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        .segment(text), ({ index, segment }) => index + segment.length)];
    f.placeCaret(node, 0);
    for (const offset of boundaries.slice(1)) {
        assert.equal(f.cursorManager.moveCursorForward(), true);
        assert.equal(f.selection.getRangeAt(0).startContainer, node);
        assert.equal(f.selection.getRangeAt(0).startOffset, offset);
    }
    for (const offset of boundaries.slice(0, -1).reverse()) {
        assert.equal(f.cursorManager.moveCursorBackward(), true);
        assert.equal(f.selection.getRangeAt(0).startContainer, node);
        assert.equal(f.selection.getRangeAt(0).startOffset, offset);
    }
    assert.equal(f.cursorManager.domUtils.getCleanedHTML(), original);
});

test('crossing formatting boundaries does not enter the middle of a visible character', async t => {
    const f = await fixture(t, '<p>above</p><p>a<strong>😀</strong><em>e\u0301</em>z</p>');
    const paragraph = f.editor.querySelectorAll('p')[1];
    const emoji = paragraph.querySelector('strong').firstChild;
    const accented = paragraph.querySelector('em').firstChild;
    f.placeCaret(paragraph.firstChild, 1);
    f.cursorManager.moveCursorForward();
    assert.equal(f.selection.getRangeAt(0).startContainer, emoji);
    assert.equal(f.selection.getRangeAt(0).startOffset, 2);
    f.cursorManager.moveCursorForward();
    assert.equal(f.selection.getRangeAt(0).startContainer, accented);
    assert.equal(f.selection.getRangeAt(0).startOffset, 2);
    f.placeCaret(paragraph.lastChild, 0);
    f.cursorManager.moveCursorBackward();
    assert.equal(f.selection.getRangeAt(0).startContainer, accented);
    assert.equal(f.selection.getRangeAt(0).startOffset, 0);
});

test('quote end detection compares the caret with remaining text and atomic content', async t => {
    const f = await fixture(t, '<p>above</p><blockquote><p><span data-mdw-math="inline" contenteditable="false">x</span><strong>tail</strong><img src="image.png"></p></blockquote><p>after</p>');
    const isAtEnd = new Function('domUtils', `${extractEditorFunction('isAtBlockquoteEnd')}\nreturn isAtBlockquoteEnd;`)(f.cursorManager.domUtils);
    const paragraph = f.editor.querySelector('blockquote p');
    for (const offset of [0, 1, 2]) {
        f.placeCaret(paragraph, offset);
        assert.equal(isAtEnd(), false, `child boundary ${offset} has content after it`);
    }
    f.placeCaret(paragraph.querySelector('strong').firstChild, 4);
    assert.equal(isAtEnd(), false, 'the trailing image still belongs to the quote');
    f.placeCaret(paragraph, 3);
    assert.equal(isAtEnd(), true);
});

test('quote end detection retains a stop before formatted text and ignores editor controls', async t => {
    const f = await fixture(t, '<blockquote><p><strong>abc</strong><em>def</em> \u200b</p><span data-exclude-from-markdown="true">toolbar</span></blockquote>');
    const isAtEnd = new Function('domUtils', `${extractEditorFunction('isAtBlockquoteEnd')}\nreturn isAtBlockquoteEnd;`)(f.cursorManager.domUtils);
    const paragraph = f.editor.querySelector('blockquote p');
    f.placeCaret(paragraph, 1);
    assert.equal(isAtEnd(), false);
    const last = paragraph.querySelector('em').firstChild;
    f.placeCaret(last, 2);
    assert.equal(isAtEnd(), false);
    f.placeCaret(last, 3);
    assert.equal(isAtEnd(), true);
});

test('quote navigation retains authored blank lines and can leave the final empty line', async t => {
    const f = await fixture(t, '<blockquote><p>abc<br><br></p><p><br></p></blockquote>');
    const isAtEnd = new Function('domUtils', `${extractEditorFunction('isAtBlockquoteEnd')}\nreturn isAtBlockquoteEnd;`)(f.cursorManager.domUtils);
    const first = f.editor.querySelector('blockquote p');
    f.placeCaret(first.firstChild, 3);
    assert.equal(isAtEnd(), false, 'the hard break and next blank paragraph remain');
    f.placeCaret(first, 2);
    assert.equal(isAtEnd(), false, 'the last empty paragraph has not been visited');
    f.placeCaret(first.nextSibling, 0);
    assert.equal(isAtEnd(), true, 'a placeholder BR must not trap the caret inside an empty line');
    first.nextSibling.remove();
    f.placeCaret(first.firstChild, 3);
    assert.equal(isAtEnd(), false, 'a repeated BR represents an authored empty line');
    f.placeCaret(first, 2);
    assert.equal(isAtEnd(), true);
});

test('IME at the editor boundary starts inside the same paragraph, past hidden UI', async (t) => {
    const f = await fixture(t, '<p>通常の本文です。</p>');
    const p = f.editor.firstChild;
    const html = f.editor.innerHTML;
    for (const rootOffset of [1, f.editor.childNodes.length]) {
        f.placeCaret(f.editor, rootOffset);
        assert.equal(f.cursorManager.normalizeTextBlockCaret(), true);
        const range = f.selection.getRangeAt(0);
        assert.equal(range.startContainer, p);
        assert.equal(range.startOffset, p.childNodes.length);
        assert.equal(range.collapsed, true);
        assert.equal(f.editor.innerHTML, html, 'preparing IME must not rewrite paragraph text');
    }
});

test('IME preparation preserves the start and inter-paragraph insertion positions', async (t) => {
    const f = await fixture(t, '<p>最初</p><p>次</p>');
    const first = f.editor.firstChild;
    f.placeCaret(f.editor, 0);
    assert.equal(f.cursorManager.normalizeTextBlockCaret(), true);
    assert.equal(f.selection.getRangeAt(0).startContainer, first);
    assert.equal(f.selection.getRangeAt(0).startOffset, 0);

    f.placeCaret(f.editor, 1);
    assert.equal(f.cursorManager.normalizeTextBlockCaret(), true);
    assert.equal(f.selection.getRangeAt(0).startContainer, first);
    assert.equal(f.selection.getRangeAt(0).startOffset, first.childNodes.length);
});

test('IME preparation resolves a root text boundary without adding wrapper nodes', async (t) => {
    const f = await fixture(t, '通常の本文です。');
    const text = f.editor.firstChild;
    const html = f.editor.innerHTML;
    f.placeCaret(f.editor, f.editor.childNodes.length);
    assert.equal(f.cursorManager.normalizeTextBlockCaret(), true);
    assert.equal(f.selection.getRangeAt(0).startContainer, text);
    assert.equal(f.selection.getRangeAt(0).startOffset, text.length);
    assert.equal(f.editor.innerHTML, html);
});

test('IME starts before the trailing empty-line BR and preserves soft breaks', async (t) => {
    const f = await fixture(t, '<p><br></p><p>本文<br><br></p>');
    const first = f.editor.firstChild;
    const second = first.nextSibling;
    const html = f.editor.innerHTML;
    for (const [container, offset, expectedBlock, expectedOffset] of [
        [f.editor, 1, first, 0],
        [first, 1, first, 0],
        [f.editor, f.editor.childNodes.length, second, 2],
        [second, 3, second, 2],
    ]) {
        f.placeCaret(container, offset);
        assert.equal(f.cursorManager.normalizeTextBlockCaret(), true);
        assert.equal(f.selection.getRangeAt(0).startContainer, expectedBlock);
        assert.equal(f.selection.getRangeAt(0).startOffset, expectedOffset);
        assert.equal(f.editor.innerHTML, html);
    }
});

test('IME preparation keeps an existing text caret and a text selection', async (t) => {
    const f = await fixture(t, '<p>通常の本文です。</p>');
    const text = f.editor.firstChild.firstChild;
    const caret = f.placeCaret(text, 2);
    assert.equal(f.cursorManager.normalizeTextBlockCaret(), false);
    assert.equal(f.selection.getRangeAt(0), caret);

    caret.setEnd(text, 4);
    assert.equal(f.cursorManager.normalizeTextBlockCaret(), false);
    assert.equal(f.selection.getRangeAt(0), caret);
    assert.equal(caret.endOffset, 4);
});

test('IME preparation leaves code, table and other structural gaps outside the blocks', async (t) => {
    const f = await fixture(t, '<pre><code>code</code></pre><table><tr><td>cell</td></tr></table><ul><li>item</li></ul>');
    for (const offset of [0, 1, 2, 3]) {
        const caret = f.placeCaret(f.editor, offset);
        assert.equal(f.cursorManager.normalizeTextBlockCaret(), false);
        assert.equal(f.selection.getRangeAt(0), caret);
    }
});

test('committed root text sets the logical document end after its last character', async t => {
    const f = await fixture(t);
    const text = f.editor.firstChild;
    const end = f.cursorManager._buildLogicalEditorEndRange();
    assert.ok(end.startContainer === text, 'logical end stays in the committed text');
    assert.equal(end.startOffset, 5);
    for (let offset = 0; offset <= 5; offset++) {
        f.placeCaret(text, offset);
        assert.equal(f.cursorManager.isAtLogicalEditorEnd(), offset === 5, `text offset ${offset}`);
    }
    f.placeCaret(f.editor, 0);
    assert.equal(f.cursorManager.isAtLogicalEditorEnd(), false, 'the boundary before root text is not the end');
});

test('an empty block after committed root text remains part of the logical document', async t => {
    const f = await fixture(t, 'あああああ<div><br></div>');
    const text = f.editor.firstChild;
    const emptyBlock = text.nextSibling;
    const end = f.cursorManager._buildLogicalEditorEndRange();
    assert.ok(end.startContainer === emptyBlock, 'logical end includes the empty block after root text');
    assert.equal(end.startOffset, emptyBlock.childNodes.length);
    f.placeCaret(text, 5);
    assert.equal(f.cursorManager.isAtLogicalEditorEnd(), false);
    f.placeCaret(emptyBlock, emptyBlock.childNodes.length);
    assert.equal(f.cursorManager.isAtLogicalEditorEnd(), true);
});

for (const html of ['あああああ', '<p>あああああ</p>']) {
    test(`host Control+F advances through committed text without editing: ${html}`, async t => {
        const f = await fixture(t, html);
        const text = f.editor.querySelector('p')?.firstChild || f.editor.firstChild;
        f.placeCaret(text, 0);
        const navigate = hostNavigation(f);
        const original = f.editor.innerHTML;
        for (let step = 1; step <= 6; step++) {
            const event = { key: 'f', code: 'KeyF', keyCode: 70, ctrlKey: true, __fromCommand: true,
                preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
            assert.equal(navigate(event), true);
            assert.equal(event.defaultPrevented, true);
            assert.ok(f.selection.getRangeAt(0).startContainer === text, 'Control+F stays in the committed text');
            assert.equal(f.selection.getRangeAt(0).startOffset, Math.min(step, 5));
            assert.equal(f.editor.innerHTML, original);
        }
    });
}

for (const whitespace of ['', '\n  ', '\u200B\u2060\uFEFF', '\u00A0']) {
    test(`root formatting whitespace remains ignorable: ${JSON.stringify(whitespace)}`, async t => {
        const f = await fixture(t, `${whitespace}<p>既存の段落</p>\n `);
        const paragraphText = f.editor.querySelector('p').firstChild;
        const rootWhitespace = Array.from(f.editor.childNodes).filter(node => node.nodeType === 3);
        for (const text of rootWhitespace) assert.equal(f.cursorManager._isIgnorableTextNode(text), true);
        assert.equal(f.cursorManager._isIgnorableTextNode(paragraphText), false);
        const end = f.cursorManager._buildLogicalEditorEndRange();
        assert.ok(end.startContainer === paragraphText, 'formatting whitespace does not replace the paragraph end');
        assert.equal(end.startOffset, paragraphText.data.length);
    });
}
