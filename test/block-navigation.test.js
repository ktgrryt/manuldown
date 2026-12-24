const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const domino = require('@mixmark-io/domino');

function importModule(relativePath) {
    return import(pathToFileURL(path.join(__dirname, '..', relativePath)).href);
}

const domUtilsModulePromise = importModule('media/modules/DOMUtils.js');
const cursorManagerModulePromise = importModule('media/modules/CursorManager.js');
const tableManagerModulePromise = importModule('media/modules/TableManager.js');
const codeBlockGapManagerModulePromise = importModule('media/modules/CodeBlockGapManager.js');
const footnoteManagerModulePromise = importModule('media/modules/FootnoteManager.js');
const codeBlockManagerModulePromise = importModule('media/modules/CodeBlockManager.js');
const editorSource = fs.readFileSync(
    path.join(__dirname, '..', 'media', 'editor.js'),
    'utf8'
);
const keyboardNavHandlerSource = fs.readFileSync(
    path.join(__dirname, '..', 'media', 'modules', 'KeyboardNavHandler.js'),
    'utf8'
);

function childIndex(node) {
    return Array.from(node.parentNode.childNodes).indexOf(node);
}

class TestRange {
    constructor() {
        this.startContainer = null;
        this.startOffset = 0;
        this.endContainer = null;
        this.endOffset = 0;
        this.collapsed = true;
    }

    get commonAncestorContainer() {
        return this.startContainer;
    }

    setStart(container, offset) {
        this.startContainer = container;
        this.startOffset = offset;
        if (this.collapsed || !this.endContainer) {
            this.endContainer = container;
            this.endOffset = offset;
        }
        this.collapsed = this.startContainer === this.endContainer &&
            this.startOffset === this.endOffset;
    }

    setEnd(container, offset) {
        this.endContainer = container;
        this.endOffset = offset;
        this.collapsed = this.startContainer === this.endContainer &&
            this.startOffset === this.endOffset;
    }

    setStartBefore(node) {
        this.setStart(node.parentNode, childIndex(node));
    }

    setStartAfter(node) {
        this.setStart(node.parentNode, childIndex(node) + 1);
    }

    setEndAfter(node) {
        this.setEnd(node.parentNode, childIndex(node) + 1);
    }

    collapse(toStart) {
        if (toStart) {
            this.endContainer = this.startContainer;
            this.endOffset = this.startOffset;
        } else {
            this.startContainer = this.endContainer;
            this.startOffset = this.endOffset;
        }
        this.collapsed = true;
    }

    selectNode(node) {
        this.setStartBefore(node);
        this.setEndAfter(node);
    }

    selectNodeContents(node) {
        this.startContainer = node;
        this.startOffset = 0;
        this.endContainer = node;
        this.endOffset = node.childNodes.length;
        this.collapsed = false;
    }

    cloneRange() {
        return Object.assign(new TestRange(), this);
    }

    // Only equality is read by the editor code under test.
    compareBoundaryPoints(_how, other) {
        return this.startContainer === other.startContainer && this.startOffset === other.startOffset ? 0 : 1;
    }

    getBoundingClientRect() {
        return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
    }

    getClientRects() {
        return [];
    }

    toString() {
        const textBefore = (node, offset) => {
            let length = node.nodeType === 3 ? offset : Array.from(node.childNodes)
                .slice(0, offset).reduce((sum, child) => sum + (child.textContent || '').length, 0);
            for (let current = node; current; current = current.parentNode) {
                for (let previous = current.previousSibling; previous; previous = previous.previousSibling) {
                    length += (previous.textContent || '').length;
                }
            }
            return length;
        };
        const root = this.startContainer.ownerDocument.documentElement;
        return root.textContent.slice(textBefore(this.startContainer, this.startOffset),
            textBefore(this.endContainer, this.endOffset));
    }
}

TestRange.START_TO_START = 0;
TestRange.END_TO_END = 2;

class TestSelection {
    constructor(range) {
        this._range = range;
    }

    get rangeCount() {
        return this._range ? 1 : 0;
    }

    get isCollapsed() {
        return !!this._range?.collapsed;
    }

    getRangeAt() {
        return this._range;
    }

    removeAllRanges() {
        this._range = null;
    }

    addRange(range) {
        this._range = range;
    }
}

// The editor lives next to other Webview chrome, as it does in the real page,
// so a caret that leaves the editor is observable.
async function createFixture(editorHtml) {
    const domWindow = domino.createWindow(
        `<div id="editor">${editorHtml}</div><div id="toc-resizer"><p>outside</p></div>`
    );
    const editor = domWindow.document.getElementById('editor');
    editor.scrollTo = ({ top }) => { editor.scrollTop = top; };
    domWindow.HTMLElement.prototype.getBoundingClientRect = () => (
        { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }
    );
    domWindow.HTMLElement.prototype.getClientRects = () => [];
    domWindow.document.createRange = () => new TestRange();
    domWindow.document.elementFromPoint = () => null;
    domWindow.document.caretRangeFromPoint = () => null;
    domWindow.getComputedStyle = () => ({ lineHeight: '20px', fontSize: '16px' });
    const selection = new TestSelection(null);
    domWindow.getSelection = () => selection;
    let activeElement = editor;
    Object.defineProperty(domWindow.document, 'activeElement', { get: () => activeElement });
    for (const element of [editor, ...editor.querySelectorAll('[data-mdw-footnote-backref], sup[data-mdw-footnote-ref] a')]) {
        Object.defineProperty(element, 'focus', {
            value: () => { activeElement = element; }, configurable: true
        });
    }

    // Domino intentionally exposes a minimal NodeList. The production webview
    // provides NodeList#forEach, which isImageOnlyBlockElement uses.
    const nodeListPrototype = Object.getPrototypeOf(editor.querySelectorAll('img'));
    const previousForEach = nodeListPrototype.forEach;
    nodeListPrototype.forEach = Array.prototype.forEach;

    const previousGlobals = {
        document: global.document,
        window: global.window,
        Node: global.Node,
        NodeFilter: global.NodeFilter,
        Range: global.Range,
    };
    global.document = domWindow.document;
    global.window = domWindow;
    global.Node = domWindow.Node;
    global.NodeFilter = {
        SHOW_ELEMENT: 1,
        SHOW_TEXT: 4,
        FILTER_ACCEPT: 1,
        FILTER_REJECT: 2,
        FILTER_SKIP: 3,
    };
    global.Range = TestRange;

    const { DOMUtils } = await domUtilsModulePromise;
    const { CursorManager } = await cursorManagerModulePromise;
    const domUtils = new DOMUtils(editor);
    const { CodeBlockManager } = await codeBlockManagerModulePromise;
    // Use the real view-switching API without starting rendering observers in
    // this navigation-only fixture.
    const codeBlockManager = Object.assign(Object.create(CodeBlockManager.prototype), {
        editor, transientMathSources: new Set(),
    });
    const cursorManager = new CursorManager(editor, domUtils, {
        revealMathSource: pre => codeBlockManager.revealMathSource(pre),
    });
    const { CodeBlockGapManager } = await codeBlockGapManagerModulePromise;
    const codeBlockGapManager = new CodeBlockGapManager(editor);
    const { FootnoteManager } = await footnoteManagerModulePromise;
    const footnoteManager = new FootnoteManager(editor, {});
    cursorManager.moveAcrossFootnoteReference = (selection, direction) =>
        footnoteManager.moveAcrossBackref(selection, direction) ||
        footnoteManager.moveAcrossReference(selection, direction);
    cursorManager.moveToCodeBlockGap = (pre, direction, selection) =>
        codeBlockGapManager.moveToGap(pre, direction, selection);

    return {
        editor,
        domUtils,
        cursorManager,
        codeBlockManager,
        codeBlockGapManager,
        footnoteManager,
        selection,
        placeCaret(container, offset) {
            activeElement = editor;
            const range = new TestRange();
            range.setStart(container, offset);
            range.collapse(true);
            selection.addRange(range);
            return range;
        },
        restoreGlobals() {
            nodeListPrototype.forEach = previousForEach;
            for (const [key, value] of Object.entries(previousGlobals)) {
                if (value === undefined) {
                    delete global[key];
                } else {
                    global[key] = value;
                }
            }
        },
    };
}

function extractEditorFunction(name) {
    for (const src of [editorSource, keyboardNavHandlerSource]) {
        const start = src.indexOf(`    function ${name}(`);
        if (start !== -1) {
            const end = src.indexOf('\n    }\n', start);
            return src.slice(start, end + '\n    }'.length);
        }
    }
    assert.fail(`${name} is defined in editor.js or KeyboardNavHandler.js`);
}

// Loads editor.js functions into one scope. `stubs` stands in for helpers the
// tested paths do not reach.
function loadEditorFunctions(fixture, names, stubs = {}) {
    const sources = names.map(extractEditorFunction);
    const values = {
        codeBlockManager: fixture.codeBlockManager,
        lastCaretIntentSource: 'pointer',
        navKillState: { pendingCtrlKDeleteSync: false, emacsKillBuffer: '', suppressNextNativeCtrlKDelete: false },
        ...stubs
    };
    const stubNames = Object.keys(values);
    const factory = new Function(
        'editor',
        'domUtils',
        'cursorManager',
        'notifyChange',
        'codeBlockGapManager',
        ...stubNames,
        `${sources.join('\n\n')}\nreturn { ${names.join(', ')} };`
    );
    return factory(
        fixture.editor,
        fixture.domUtils,
        fixture.cursorManager,
        () => {},
        fixture.codeBlockGapManager,
        ...stubNames.map(name => values[name])
    );
}

test('vertical entry from a list establishes an editable caret inside an empty code-only line', async () => {
    for (const codeContent of ['', '\u200B', '<span data-inline-code-left-caret-anchor="true" contenteditable="false"></span>']) {
        for (const trailingBreak of ['', '<br>']) {
            for (const landing of ['before-code', 'after-code', 'inside-code']) {
                const fixture = await createFixture(
                    `<p><code data-is-new="true">${codeContent}</code>${trailingBreak}</p><ul><li>item</li></ul>`
                );
                try {
                    const code = fixture.editor.querySelector('code');
                    if (code.firstChild?.nodeType === Node.TEXT_NODE) {
                        code.firstChild.mdwCaretAnchor = '\u200B';
                    }
                    const beforeRange = fixture.placeCaret(fixture.editor.querySelector('li').firstChild, 1).cloneRange();
                    if (landing === 'inside-code') {
                        fixture.placeCaret(code, code.childNodes.length);
                    } else {
                        fixture.placeCaret(code.parentElement, landing === 'before-code' ? 0 : 1);
                    }
                    const navigation = loadEditorFunctions(fixture, ['normalizeVerticalEntryAtInlineCode']);
                    assert.equal(navigation.normalizeVerticalEntryAtInlineCode(beforeRange), true);
                    const range = fixture.selection.getRangeAt(0);
                    assert.equal(range.startContainer, code.lastChild);
                    assert.equal(range.startOffset, 1);
                    assert.equal(code.lastChild.nodeType, Node.TEXT_NODE);
                    assert.equal(code.lastChild.textContent, '\u200B');
                    assert.equal(fixture.domUtils.getCaretAnchorOffset(code.lastChild), 0);
                    assert.doesNotMatch(fixture.domUtils.getCleanedHTML(), /\u200B/);
                } finally {
                    fixture.restoreGlobals();
                }
            }
        }
    }
});

test('vertical inline-code normalization preserves nonempty code boundaries and unrelated caret positions', async () => {
    for (const [html, landing, expected] of [
        ['<p><code>value</code></p><ul><li>item</li></ul>', 'inside-code', true],
        ['<p><code data-is-new="true"></code>after</p><ul><li>item</li></ul>', 'after-code', false],
        ['<p><code data-is-new="true"></code><img src="image.png"></p><ul><li>item</li></ul>', 'after-code', false],
        ['<p><code data-is-new="true"></code></p><ul><li>item</li></ul>', 'unchanged', false],
        ['<pre><code></code></pre><ul><li>item</li></ul>', 'inside-code', false],
    ]) {
        const fixture = await createFixture(html);
        try {
            const code = fixture.editor.querySelector('code');
            const beforeRange = fixture.placeCaret(fixture.editor.querySelector('li').firstChild, 1).cloneRange();
            if (landing === 'inside-code') {
                fixture.placeCaret(code, 0);
            } else {
                fixture.placeCaret(code.parentElement, 1);
            }
            const landedRange = fixture.selection.getRangeAt(0).cloneRange();
            const navigation = loadEditorFunctions(fixture, ['normalizeVerticalEntryAtInlineCode']);
            assert.equal(navigation.normalizeVerticalEntryAtInlineCode(
                landing === 'unchanged' ? landedRange : beforeRange
            ), expected, html);
            const range = fixture.selection.getRangeAt(0);
            if (expected) {
                assert.equal(range.startContainer, code.previousSibling);
                assert.equal(fixture.cursorManager._inlineCodeLeftBoundaryState?.zone, 'outside-left');
            } else {
                assert.equal(range.startContainer, landedRange.startContainer);
                assert.equal(range.startOffset, landedRange.startOffset);
            }
        } finally {
            fixture.restoreGlobals();
        }
    }
});

const CODE_BLOCK_NAVIGATION = [
    'enterCodeBlockFromAbove',
    'selectCodeBlockLanguageLabel',
    'setCodeBlockLanguageNavSelection',
    'moveCursorToCodeBlockLastContentLineEnd',
    'getCodeBlockLastNavigableLineIndex',
    'getPreviousElementSibling',
    'getNextElementSibling',
    'isNavigationExcludedElement',
    'placeCollapsedCaret',
    'placeCursorAtElementBoundary',
];

function loadLabelNavigation(fixture) {
    const navigation = loadEditorFunctions(fixture, [
        'moveCursorAboveCodeBlockFromLabel',
        'moveCursorAboveCodeBlockFromLabelToLineEnd',
        ...CODE_BLOCK_NAVIGATION,
    ]);
    const label = () => fixture.editor.querySelector('.code-block-language');
    return {
        up: () => navigation.moveCursorAboveCodeBlockFromLabel(label()),
        left: () => navigation.moveCursorAboveCodeBlockFromLabelToLineEnd(label()),
    };
}

// Only the prefix from a task checkbox to the caret is cloned by these tests.
class CheckboxPrefixRange extends TestRange {
    cloneContents() {
        const root = this.startContainer;
        const fragment = root.ownerDocument.createDocumentFragment();
        let reachedEnd = false;
        const cloneBeforeEnd = (node) => {
            if (node === this.endContainer) {
                reachedEnd = true;
                if (node.nodeType === 3) {
                    return node.ownerDocument.createTextNode(node.data.slice(0, this.endOffset));
                }
                const clone = node.cloneNode(false);
                Array.from(node.childNodes).slice(0, this.endOffset)
                    .forEach(child => clone.appendChild(child.cloneNode(true)));
                return clone;
            }
            if (!node.contains(this.endContainer)) return node.cloneNode(true);
            const clone = node.cloneNode(false);
            for (const child of Array.from(node.childNodes)) {
                clone.appendChild(cloneBeforeEnd(child));
                if (reachedEnd) break;
            }
            return clone;
        };
        const children = Array.from(root.childNodes);
        const end = this.endContainer === root ? this.endOffset : children.length;
        for (const child of children.slice(this.startOffset, end)) {
            fragment.appendChild(cloneBeforeEnd(child));
            if (reachedEnd) break;
        }
        return fragment;
    }
}

function loadCheckboxNavigation(fixture, nativeTopLine = true) {
    global.document.createRange = () => new CheckboxPrefixRange();
    for (const element of Array.from(fixture.editor.querySelectorAll('li'))) {
        const querySelector = element.querySelector;
        Object.defineProperty(element, 'querySelector', {
            value(selector) {
                if (!selector.startsWith(':scope > ')) return querySelector.call(this, selector);
                const selectors = selector.split(',').map(part => part.trim().replace(/^:scope > /, ''));
                return Array.from(this.children).find(child => selectors.some(part => child.matches(part))) || null;
            },
        });
    }
    const names = [
        'getCheckboxInListItemDirectContent', 'hasCheckbox', 'hasCheckboxAtStart',
        'getDirectTextContent', 'hasDirectTextContent', 'getEmptyTaskLine', 'isEmptyCheckboxListItem',
        'isIgnorableEditorTextValue', 'hasMeaningfulContentForSelectionBoundary',
        'isCursorOnCheckbox', 'syncCheckboxCaretIndicatorNow',
        'isCursorAtCheckboxTextStart', 'moveCaretToCheckboxFromTextStart',
        'normalizeUpwardEntryAtCheckbox', 'handleVerticalNavigation',
        'restoreTaskTextHorizontalPosition', 'getClosestBlockElement',
        'getFirstDirectTextNodeAfterCheckbox', 'getCheckboxTextMinOffset',
        'placeCollapsedCaret', 'moveCursorUpFromFootnoteToCodeGap', 'handleArrowKeydown', 'handleEmacsNavKeydown',
        'handleLineBoundaryKeydown', 'createArrowNavEventFromDirection', 'createCommandNavEvent', 'getLastDirectTextNode',
    ];
    const pointerCheck = editorSource.match(/const pointerRecent = ([\s\S]*?);/)[1];
    const keydownStart = editorSource.indexOf("        editor.addEventListener('keydown', (e) => {", editorSource.indexOf('        // キーボードイベント'));
    const keydownEnd = editorSource.indexOf('\n        // mousedown', keydownStart);
    const commandStart = editorSource.indexOf("            case 'cursorMove':");
    const commandEnd = editorSource.indexOf('\n        }\n    };', commandStart);
    assert.notEqual(keydownStart, -1);
    assert.notEqual(keydownEnd, -1);
    assert.notEqual(commandStart, -1);
    assert.notEqual(commandEnd, -1);
    return new Function('editor', 'domUtils', 'cursorManager', 'footnoteManager', 'codeBlockGapManager', 'nativeTopLine', `
        const isMac = true;
        const inlineTocManager = { handleKeyDown: () => false };
        const mathManager = { handleKeydown: () => false, normalizeCaret: () => false };
        const searchCloseSelection = null;
        let lastCaretIntentSource = 'pointer';
        const lastPointerCaretIntentTs = Date.now();
        const pointerAdjustWindowMs = 450;
        const recordedDirections = [];
        const tableManager = {
            handleKeydown: () => false,
            handleArrowKeydown: () => false,
            handleCtrlNavKeydown: () => true,
            handleLineBoundaryKeydown: () => false,
        };
        const isHRSelected = () => null;
        const shouldSuppressKeydownNav = () => false;
        const recordCtrlNavHandled = direction => recordedDirections.push(direction);
        const shouldUseNativeArrowForTopLine = () => nativeTopLine;
        const moveSelectionWithNativeNav = () => false;
        const getSelectedCodeBlockLanguageLabel = () => null;
        const handleCodeBlockArrowLeft = () => null;
        const moveCursorIntoCodeBlockFromBlockStartBelow = () => false;
        const CHECKBOX_PLACEHOLDER_BREAK_ATTRIBUTE = 'data-mdw-checkbox-placeholder';
        // It needs line positions; test/browser covers it.
        const verticalCaretGuard = { start: () => null, finish: () => false };
        ${names.map(extractEditorFunction).join('\n')}
        const listen = (handleKeydown) => {
            const isImeInteractionKeydown = e => e.isComposing || e.keyCode === 229;
            const isComposing = false;
            const compositionUpdateGate = { composing: false };
            const codeBlockGapManager = { reconcile() {} };
            const mathManager = { normalizeCaret: () => false };
            const revealCaretAfterKeyboardNavigation = () => {};
            ${editorSource.slice(keydownStart, keydownEnd)}
        };
        const command = (direction, handleEmacsNavKeydown) => {
            const message = { type: 'cursorMove', direction };
            const insertCommandMenu = { handleCursorMove: () => false };
            const sidePanelSwitcher = { handleCursorMove: () => false };
            const transcriptPanel = { handleCursorMove: () => false };
            const backlinksPanel = { handleCursorMove: () => false };
            const mermaidViewer = { handleCursorMove: () => false };
            const calloutManager = { handleCursorMove: () => false };
            const toolbarManager = { handleCursorMove: () => false };
            const handleLinkPopoverCursorMove = () => false;
            const handleTocResizerCursorMove = () => false;
            const codeBlockManager = { handleCursorMove: () => false };
            const shouldSuppressCommandNav = () => false;
            const moveSlashCommandSelection = () => false;
            const deferCaretPlacement = () => {};
            const correctCheckboxCursorPosition = () => {};
            switch (message.type) {
                ${editorSource.slice(commandStart, commandEnd)}
            }
        };
        return {
            arrow: handleArrowKeydown,
            backward: handleEmacsNavKeydown,
            lineStart: handleLineBoundaryKeydown,
            detect: isCursorAtCheckboxTextStart,
            up: navigate => handleVerticalNavigation(navigate, 'up'),
            down: navigate => handleVerticalNavigation(navigate, 'down'),
            listen,
            command,
            get pointerRecent() { return ${pointerCheck}; },
            recordedDirections,
        };
    `)(fixture.editor, fixture.domUtils, fixture.cursorManager, fixture.footnoteManager, fixture.codeBlockGapManager, nativeTopLine);
}

function loadFootnoteEditing(fixture) {
    const snapshots = [];
    const changes = [];
    const methods = loadEditorFunctions(fixture, [
        'getTopLevelBlockquoteForCtrlK', 'isCtrlKTargetBlockquoteEmpty', 'isEmptyCtrlKLineBlock',
        'replaceBlockquoteWithEmptyParagraph', 'getCtrlKTargetEmptyBlockquoteParagraph',
        'deleteEmptyBlockquoteParagraphForCtrlK', 'deleteEmptyLineForCtrlK',
        'getClosestBlockElement', 'getTopLevelLineContainer', 'getCtrlKLineContainer',
        'getCtrlKLineContainerFromRange', 'getNearestTopLevelElementFromIndex',
        'isRangeAtTopLevelBoundaryBeforeBlock', 'isEffectivelyEmptyBlock',
        'getNextElementSibling', 'getPreviousElementSibling', 'getNextNavigableSibling',
        'getPreviousTopLevelNavigableSibling', 'isNavigationExcludedElement',
        'getPreferredFirstTextNodeForElement', 'placeCollapsedCaret', 'applySelectionRange',
        'deleteCheckboxListItem', 'buildCtrlKKillRange', 'getCtrlKBlockEndBoundary',
    ], {
        isMac: true,
        tableManager: { isSelectionInTableContext: () => false, wrapTables() {} },
        stateManager: { saveState: () => snapshots.push(fixture.editor.innerHTML) },
        notifyChangeImmediate: () => changes.push(fixture.editor.innerHTML),
        finishCtrlKDocumentChange: () => changes.push(fixture.editor.innerHTML),
        emacsKillBuffer: '',
        finalizeCtrlKDeleteTurn() {},
        isEditorEffectivelyEmpty: () => false,
        rangesShareSameCaretPosition: (a, b) => a.startContainer === b.startContainer && a.startOffset === b.startOffset,
    });
    return { ...methods, snapshots, changes };
}

const editableNote = body => `<div data-mdw-footnote-definition="a"><a contenteditable="false" data-exclude-from-markdown="true">1 ↩</a><div class="mdw-footnote-content">${body}</div><a contenteditable="false" data-exclude-from-markdown="true">×</a></div>`;
const inlineNoteReference = key => `<sup contenteditable="false" data-mdw-footnote-ref="${key}"><a>1</a></sup>`;

test('horizontal note boundaries visit the next number and return to the previous text end', async () => {
    const definition = (key, text) => `<div data-mdw-footnote-definition="${key}"><a data-mdw-footnote-backref="${key}" contenteditable="false" data-exclude-from-markdown="true">1 ↩</a><div class="mdw-footnote-content"><p>${text}</p></div><a data-mdw-footnote-delete="${key}" contenteditable="false" data-exclude-from-markdown="true">×</a></div>`;
    const fixture = await createFixture('<p>Body</p>' + definition('a', 'First') + definition('b', 'Last') +
        '<div data-exclude-from-markdown="true" contenteditable="false">Hidden autocomplete</div>');
    try {
        const [first, last] = Array.from(fixture.editor.querySelectorAll('.mdw-footnote-content p')).map(p => p.firstChild);
        const number = fixture.editor.querySelector('[data-mdw-footnote-backref="b"]');
        const original = fixture.editor.innerHTML;
        const unexpectedEdit = () => assert.fail('horizontal navigation is not an edit');
        const assertCaret = (container, offset) => {
            const range = fixture.selection.getRangeAt(0);
            assert.equal(range.startContainer, container);
            assert.equal(range.startOffset, offset);
        };
        fixture.placeCaret(first, first.textContent.length);
        assert.equal(fixture.cursorManager.moveCursorForward(unexpectedEdit), true);
        assert.equal(fixture.footnoteManager.getFocusedBackref(), number);
        assert.equal(fixture.selection.rangeCount, 0);
        assert.equal(fixture.cursorManager.moveCursorBackward(unexpectedEdit), true);
        assertCaret(first, first.textContent.length);
        fixture.cursorManager.moveCursorForward(unexpectedEdit);
        assert.equal(fixture.footnoteManager.getFocusedBackref(), number);
        fixture.cursorManager.moveCursorForward(unexpectedEdit);
        assertCaret(last, 0);
        fixture.placeCaret(last, last.textContent.length);
        for (let i = 0; i < 4; i++) {
            assert.equal(fixture.cursorManager.moveCursorForward(unexpectedEdit), true);
            assertCaret(last, last.textContent.length);
        }
        assert.equal(fixture.editor.innerHTML, original);
    } finally {
        fixture.restoreGlobals();
    }
});

test('horizontal navigation crosses an inline footnote without skipping its neighboring text', async () => {
    const fixture = await createFixture(`<p>ab${inlineNoteReference('a')}cd</p>${editableNote('<p>Note</p>')}`);
    try {
        const reference = fixture.editor.querySelector('sup');
        const before = reference.previousSibling;
        const after = reference.nextSibling;
        const original = fixture.domUtils.getCleanedHTML();
        fixture.placeCaret(before, 0);
        for (const [node, offset] of [[before, 1], [before, 2], [reference], [after, 0], [after, 1], [after, 2]]) {
            assert.equal(fixture.cursorManager.moveCursorForward(() => assert.fail('navigation is not an edit')), true);
            if (node === reference) {
                assert.equal(fixture.footnoteManager.getFocusedReference(), reference);
                assert.equal(fixture.selection.rangeCount, 0);
                continue;
            }
            const range = fixture.selection.getRangeAt(0);
            assert.equal(range.startContainer, node);
            assert.equal(range.startOffset, offset);
        }
        for (const [node, offset] of [[after, 1], [after, 0], [reference], [before, 2], [before, 1], [before, 0]]) {
            assert.equal(fixture.cursorManager.moveCursorBackward(() => assert.fail('navigation is not an edit')), true);
            if (node === reference) {
                assert.equal(fixture.footnoteManager.getFocusedReference(), reference);
                assert.equal(fixture.selection.rangeCount, 0);
                continue;
            }
            const range = fixture.selection.getRangeAt(0);
            assert.equal(range.startContainer, node);
            assert.equal(range.startOffset, offset);
        }
        assert.equal(fixture.domUtils.getCleanedHTML(), original);
    } finally {
        fixture.restoreGlobals();
    }
});

test('horizontal navigation collapses a native selection of a footnote to the correct edge', async () => {
    const fixture = await createFixture(`<p>ab${inlineNoteReference('a')}cd</p>${editableNote('<p>Note</p>')}`);
    try {
        const reference = fixture.editor.querySelector('sup');
        const before = reference.previousSibling;
        const after = reference.nextSibling;
        for (const [direction, target, offset] of [['forward', after, 0], ['backward', before, 2]]) {
            const range = fixture.placeCaret(before, 2);
            range.setEnd(after, 0);
            const navigate = direction === 'forward' ? 'moveCursorForward' : 'moveCursorBackward';
            assert.equal(fixture.cursorManager[navigate](), true);
            const caret = fixture.selection.getRangeAt(0);
            assert.equal(caret.collapsed, true);
            assert.equal(caret.startContainer, target);
            assert.equal(caret.startOffset, offset);
        }
    } finally {
        fixture.restoreGlobals();
    }
});

test('horizontal reference navigation respects formatting and paragraph boundaries', async () => {
    for (const body of [
        `<p><strong>ab</strong>${inlineNoteReference('a')}<em>cd</em></p>`,
        `<p>ab<strong>${inlineNoteReference('a')}</strong>cd</p>`,
        `<p>${inlineNoteReference('a')}${inlineNoteReference('b')}</p>`,
    ]) {
        const fixture = await createFixture(body + editableNote('<p>Note</p>'));
        try {
            const references = Array.from(fixture.editor.querySelectorAll('sup'));
            const reference = references[0];
            const parent = reference.parentNode;
            const index = childIndex(reference);
            const original = fixture.domUtils.getCleanedHTML();
            fixture.placeCaret(parent, index);
            assert.equal(fixture.cursorManager.moveCursorForward(), true);
            assert.equal(fixture.footnoteManager.getFocusedReference(), reference);
            assert.equal(fixture.selection.rangeCount, 0);
            assert.equal(fixture.cursorManager.moveCursorBackward(), true);
            assert.equal(fixture.selection.getRangeAt(0).startContainer, parent);
            assert.equal(fixture.selection.getRangeAt(0).startOffset, index);
            assert.equal(fixture.domUtils.getCleanedHTML(), original);
        } finally {
            fixture.restoreGlobals();
        }
    }
    const fixture = await createFixture(`<p>ab</p><p>${inlineNoteReference('a')}cd</p>${editableNote('<p>Note</p>')}`);
    try {
        const before = fixture.editor.firstElementChild.firstChild;
        fixture.placeCaret(before, before.textContent.length);
        assert.equal(fixture.footnoteManager.moveAcrossReference(fixture.selection, 'forward'), false, 'a reference on another line is not adjacent');
    } finally {
        fixture.restoreGlobals();
    }
});

test('crossing a reference next to inline code retains the code entry and exit positions', async () => {
    for (const codeFirst of [false, true]) {
        const content = codeFirst ? `<code>x</code>${inlineNoteReference('a')}` : `${inlineNoteReference('a')}<code>x</code>`;
        const fixture = await createFixture(`<p>a${content}b</p>${editableNote('<p>Note</p>')}`);
        try {
            const code = fixture.editor.querySelector('code');
            const reference = fixture.editor.querySelector('sup');
            const before = fixture.editor.querySelector('p').firstChild;
            const after = fixture.editor.querySelector('p').lastChild;
            if (codeFirst) {
                fixture.placeCaret(code.firstChild, 1);
                fixture.cursorManager.moveCursorForward();
                fixture.cursorManager.moveCursorForward();
                assert.equal(fixture.footnoteManager.getFocusedReference(), reference);
                fixture.cursorManager.moveCursorForward();
                assert.equal(fixture.selection.getRangeAt(0).startContainer, after);
                assert.equal(fixture.selection.getRangeAt(0).startOffset, 0);
                fixture.cursorManager.moveCursorBackward();
                fixture.cursorManager.moveCursorBackward();
                fixture.cursorManager.moveCursorBackward();
                assert.equal(fixture.selection.getRangeAt(0).startContainer, code.firstChild);
                assert.equal(fixture.selection.getRangeAt(0).startOffset, 1);
            } else {
                fixture.placeCaret(before, 1);
                fixture.cursorManager.moveCursorForward();
                assert.equal(fixture.footnoteManager.getFocusedReference(), reference);
                fixture.cursorManager.moveCursorForward();
                const edge = fixture.selection.getRangeAt(0);
                assert.equal(edge.startContainer, reference.parentNode);
                assert.equal(edge.startOffset, childIndex(reference) + 1);
                fixture.cursorManager.moveCursorForward();
                assert.equal(code.contains(fixture.selection.getRangeAt(0).startContainer), true);
                fixture.cursorManager.moveCursorBackward();
                fixture.cursorManager.moveCursorBackward();
                fixture.cursorManager.moveCursorBackward();
                assert.equal(fixture.selection.getRangeAt(0).startContainer, before);
                assert.equal(fixture.selection.getRangeAt(0).startOffset, 1);
            }
            assert.equal(fixture.editor.querySelectorAll('sup').length, 1);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('Ctrl+K removes a first, middle or last empty footnote line and keeps its controls', async () => {
    for (const body of ['<p id="blank"><br></p><p>Next</p>', '<p>Previous</p><p id="blank"><br></p><p>Next</p>', '<p>Previous</p><p id="blank"><br></p>']) {
        const fixture = await createFixture(`<p>Body</p>${editableNote(body)}<div data-mdw-footnote-definition="b">Other note</div>`);
        try {
            const editing = loadFootnoteEditing(fixture);
            const content = fixture.editor.querySelector('.mdw-footnote-content');
            const blank = content.querySelector('#blank');
            const definition = content.parentElement;
            const range = fixture.placeCaret(blank, 0);
            assert.equal(editing.deleteEmptyLineForCtrlK(fixture.selection, range), true);
            assert.equal(content.contains(blank), false);
            assert.equal(fixture.editor.querySelector('[data-mdw-footnote-definition="a"]'), definition);
            assert.equal(definition.querySelectorAll('a').length, 2);
            assert.equal(fixture.editor.querySelector('[data-mdw-footnote-definition="b"]').textContent, 'Other note');
            assert.equal(content.contains(fixture.selection.getRangeAt(0).startContainer), true);
            assert.equal(editing.snapshots.length, 1);
            assert.equal(editing.changes.length, 1);
            // The saved state contains the blank line, so Undo can restore it.
            assert.match(editing.snapshots[0], /id="blank"/);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('Ctrl+K keeps a sole empty footnote editable and converts an empty quote inside it', async () => {
    for (const body of ['<p><br></p>', '<blockquote><p><br></p></blockquote>']) {
        const fixture = await createFixture(`<p>Body</p>${editableNote(body)}`);
        try {
            const editing = loadFootnoteEditing(fixture);
            const content = fixture.editor.querySelector('.mdw-footnote-content');
            const paragraph = content.querySelector('p');
            const range = fixture.placeCaret(paragraph, 0);
            assert.equal(editing.deleteEmptyLineForCtrlK(fixture.selection, range), true);
            assert.equal(content.innerHTML, '<p><br></p>');
            assert.equal(fixture.editor.children.length, 2, 'No paragraph is appended to the main body');
            assert.equal(fixture.selection.getRangeAt(0).startContainer, content.firstChild);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('removing an empty list item keeps the footnote editing body and neighboring list items', async () => {
    for (const list of ['<ul><li id="empty"></li></ul>', '<ul><li id="empty"></li><li>Remaining</li></ul>']) {
        const fixture = await createFixture(`<p>Body</p>${editableNote(list)}`);
        try {
            const editing = loadFootnoteEditing(fixture);
            const content = fixture.editor.querySelector('.mdw-footnote-content');
            const definition = content.parentElement;
            editing.deleteCheckboxListItem(content.querySelector('#empty'), true);
            assert.equal(content.parentElement, definition);
            assert.equal(definition.querySelectorAll('a').length, 2);
            assert.equal(content.firstChild.tagName, 'P');
            assert.equal(content.contains(fixture.selection.getRangeAt(0).startContainer), true);
            if (list.includes('Remaining')) assert.equal(content.querySelector('li').textContent, 'Remaining');
            else assert.equal(content.innerHTML, '<p><br></p>');
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('Ctrl+K line resolution and browser probes stay inside the active note', async () => {
    const fixture = await createFixture(`<p>Body</p>${editableNote('<p>Last</p>')}<div data-mdw-footnote-definition="b"><p>Neighbor</p></div>`);
    try {
        const editing = loadFootnoteEditing(fixture);
        const content = fixture.editor.querySelector('.mdw-footnote-content');
        const paragraph = content.firstChild;
        const text = paragraph.firstChild;
        const outside = fixture.editor.querySelector('[data-mdw-footnote-definition="b"] p').firstChild;
        const boundary = fixture.placeCaret(content, 0);
        assert.equal(editing.getCtrlKLineContainerFromRange(boundary), paragraph);
        assert.equal(editing.isRangeAtTopLevelBoundaryBeforeBlock(boundary, paragraph), true);
        const range = fixture.placeCaret(text, text.textContent.length);
        range.compareBoundaryPoints = function (_how, other) {
            if (this.startContainer === other.startContainer) return Math.sign(this.startOffset - other.startOffset);
            return other.startContainer.contains(this.startContainer) ? -1 : 1;
        };
        fixture.cursorManager.moveCursorToLineEnd = () => {};
        fixture.selection.modify = () => { fixture.placeCaret(outside, 1); };
        const killRange = editing.buildCtrlKKillRange(fixture.selection, range);
        assert.equal(killRange.endContainer, content);
        assert.equal(killRange.endOffset, content.childNodes.length);
        assert.equal(fixture.selection.getRangeAt(0).startContainer, text);
    } finally {
        fixture.restoreGlobals();
    }
});

function navigationKey(key, ctrlKey = false) {
    return {
        key, ctrlKey, metaKey: false, altKey: false, shiftKey: false,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
    };
}

test('Left, Ctrl+B and Ctrl+A enter the checkbox from every task text start', async () => {
    const cases = [
        ['plain text', 'Task', li => [li.lastChild, 0]],
        ['LI boundary', 'Task', li => [li, 1]],
        ['bold text', '<strong>Task</strong>', li => [li.querySelector('strong').firstChild, 0]],
        ['bold element boundary', '<strong>Task</strong>', li => [li.querySelector('strong'), 0]],
        ['nested inline boundary', '<strong><em>Task</em></strong>', li => [li.querySelector('em'), 0]],
        ['inline code', '<code>Task</code>', li => [li.querySelector('code').firstChild, 0]],
        ['loose task paragraph', '<p>Task</p>', li => [li.querySelector('p'), 0]],
        ['invisible prefix', '\u200B\uFEFF<strong>Task</strong>', li => [li.querySelector('strong').firstChild, 0]],
        ['boundary after an invisible prefix', '\u200B<strong>Task</strong>', li => [li, 2]],
        ['nested task', 'Task<ul><li>Child</li></ul>', li => [li.childNodes[1], 0]],
    ];
    for (const [label, content, boundary] of cases) {
        for (const [handler, key, ctrlKey] of [['arrow', 'ArrowLeft', false], ['backward', 'b', true], ['lineStart', 'a', true]]) {
            const fixture = await createFixture(`<ul><li><input type="checkbox">${content}</li></ul>`);
            try {
                const navigation = loadCheckboxNavigation(fixture);
                const li = fixture.editor.querySelector('li');
                fixture.placeCaret(...boundary(li));
                const html = fixture.editor.innerHTML;
                const event = navigationKey(key, ctrlKey);

                assert.equal(navigation[handler](event), true, `${label}: ${key}`);
                assert.equal(event.defaultPrevented, true);
                const range = fixture.selection.getRangeAt(0);
                assert.equal(range.startContainer === li, true, `${label}: ${key} selects checkbox`);
                assert.equal(range.startOffset, 0);
                assert.equal(navigation.pointerRecent, false, 'a recent mouse click cannot undo keyboard movement');
                assert.equal(fixture.editor.innerHTML, html, 'navigation does not edit the document');
                if (handler === 'backward') assert.deepEqual(navigation.recordedDirections, ['left']);
            } finally {
                fixture.restoreGlobals();
            }
        }
    }
});

test('checkbox start detection excludes later content, real line breaks, images and nested lists', async () => {
    const cases = [
        ['Task', li => [li.lastChild, 1]],
        ['<strong>Task</strong>later', li => [li.lastChild, 0]],
        ['<img src="image.png">Task', li => [li.lastChild, 0]],
        ['<br>Task', li => [li.lastChild, 0]],
        ['<ul><li>Child</li></ul>', li => [li.querySelector('ul'), 0]],
        ['<ul><li>Child</li></ul>', li => [li.querySelector('ul li').firstChild, 0]],
    ];
    for (const [content, boundary] of cases) {
        const fixture = await createFixture(`<ul><li><input type="checkbox">${content}</li></ul>`);
        try {
            const navigation = loadCheckboxNavigation(fixture);
            fixture.placeCaret(...boundary(fixture.editor.querySelector('li')));
            assert.equal(navigation.detect(), null, content);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('checkbox start detection preserves text selections and an existing checkbox cursor', async () => {
    const fixture = await createFixture('<ul><li><input type="checkbox">Task</li></ul>');
    try {
        const navigation = loadCheckboxNavigation(fixture);
        const li = fixture.editor.querySelector('li');
        const range = fixture.placeCaret(li.lastChild, 0);
        range.setEnd(li.lastChild, 2);
        assert.equal(navigation.detect(), null);
        fixture.placeCaret(li, 0);
        assert.equal(navigation.detect(), null);
    } finally {
        fixture.restoreGlobals();
    }
});

test('another Left from the checkbox moves to the previous task text end', async () => {
    const fixture = await createFixture('<ul><li>Previous</li><li><input type="checkbox">Task</li></ul>');
    try {
        const navigation = loadCheckboxNavigation(fixture, false);
        const li = fixture.editor.querySelectorAll('li')[1];
        fixture.placeCaret(li.lastChild, 0);
        assert.equal(navigation.arrow(navigationKey('ArrowLeft')), true);
        assert.equal(navigation.arrow(navigationKey('ArrowLeft')), true);
        const range = fixture.selection.getRangeAt(0);
        assert.equal(range.startContainer.data, 'Previous');
        assert.equal(range.startOffset, 'Previous'.length);
    } finally {
        fixture.restoreGlobals();
    }
});

test('upward entry from outside task text selects the checkbox across block navigation paths', async () => {
    const cases = [
        ['paragraph below', '<ul><li><input type="checkbox">Task</li></ul><p>Below</p>',
            editor => [editor.querySelector('p').firstChild, 0], li => [li.lastChild, 0]],
        ['list item below', '<ul><li><input type="checkbox">Task</li><li>Below</li></ul>',
            editor => [editor.querySelectorAll('li')[1].firstChild, 2], li => [li.lastChild, 2]],
        ['checkbox below', '<ul><li><input type="checkbox">Task</li><li><input type="checkbox">Below</li></ul>',
            editor => [editor.querySelectorAll('li')[1], 0], li => [li.lastChild, 4]],
        ['formatted task', '<ul><li><input type="checkbox"><strong><code>Task</code></strong></li></ul><p>Below</p>',
            editor => [editor.querySelector('p').firstChild, 0], li => [li.querySelector('code').firstChild, 0]],
        ['empty task', '<ul><li><input type="checkbox"><br data-exclude-from-markdown="true"></li></ul><p>Below</p>',
            editor => [editor.querySelector('p').firstChild, 0], li => [li, 1]],
        ['nested task', '<ul><li>Parent<ul><li><input type="checkbox">Task</li><li>Below</li></ul></li></ul>',
            editor => [editor.querySelectorAll('li')[2].firstChild, 0], li => [li.lastChild, 0]],
        ['parent task from child', '<ul><li><input type="checkbox">Task<ul><li>Below</li></ul></li></ul>',
            editor => [editor.querySelectorAll('li')[1].firstChild, 0], li => [li.childNodes[1], 0]],
    ];
    for (const [label, html, origin, target] of cases) {
        const fixture = await createFixture(html);
        try {
            const navigation = loadCheckboxNavigation(fixture);
            const task = fixture.editor.querySelector('input').parentElement;
            fixture.placeCaret(...origin(fixture.editor));
            const beforeHtml = fixture.editor.innerHTML;

            assert.equal(navigation.up(() => {
                fixture.placeCaret(...target(task));
                return true;
            }), true, label);

            const range = fixture.selection.getRangeAt(0);
            assert.equal(range.startContainer === task, true, label);
            assert.equal(range.startOffset, 0, label);
            assert.equal(navigation.pointerRecent, false, label);
            assert.equal(fixture.editor.innerHTML, beforeHtml, label);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('vertical movement from task text preserves the target text position', async () => {
    const contents = [
        ['ABCDEFGHIJ', li => [li.lastChild, 3]],
        ['<strong>ABCDEFGHIJ</strong>', li => [li.querySelector('strong').firstChild, 3]],
        ['<code>ABCDEFGHIJ</code>', li => [li.querySelector('code').firstChild, 3]],
        ['<p>ABCDEFGHIJ</p>', li => [li.querySelector('p'), 0]],
        ['ABCDEFGHIJ', li => [li, 1]],
    ];
    for (const [content, origin] of contents) {
        const fixture = await createFixture(`<ul><li><input type="checkbox">ABCDEFGHIJ</li><li><input type="checkbox">${content}</li><li><input type="checkbox">ABCDEFGHIJ</li></ul>`);
        try {
            const navigation = loadCheckboxNavigation(fixture);
            const items = fixture.editor.querySelectorAll('li');
            for (const [direction, target] of [['up', items[0]], ['down', items[2]]]) {
                fixture.placeCaret(...origin(items[1]));
                const html = fixture.editor.innerHTML;
                navigation[direction](() => fixture.placeCaret(target.lastChild, 3));

                const range = fixture.selection.getRangeAt(0);
                assert.equal(range.startContainer === target.lastChild, true, `${content}: ${direction}`);
                assert.equal(range.startOffset, 3);
                assert.equal(fixture.editor.innerHTML, html);
            }
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('vertical movement from task text corrects a checkbox landing using the original horizontal position', async () => {
    const fixture = await createFixture('<ul><li><input type="checkbox">ABCDEFGHIJ</li><li><input type="checkbox">ABCDEFGHIJ</li><li><input type="checkbox">ABCDEFGHIJ</li></ul>');
    try {
        const navigation = loadCheckboxNavigation(fixture);
        const items = fixture.editor.querySelectorAll('li');
        fixture.cursorManager._getCaretRect = () => ({ left: 84 });
        const placements = [];
        fixture.cursorManager._placeCursorInListItemAtX = (item, x, direction) => {
            placements.push({ x, direction });
            fixture.placeCaret(item.lastChild, 4);
            return true;
        };
        for (const [direction, target] of [['up', items[0]], ['down', items[2]]]) {
            fixture.placeCaret(items[1].lastChild, 4);
            navigation[direction](() => fixture.placeCaret(target, 0));
            const range = fixture.selection.getRangeAt(0);
            assert.equal(range.startContainer === target.lastChild, true);
            assert.equal(range.startOffset, 4);
        }
        assert.deepEqual(placements, [{ x: 84, direction: 'up' }, { x: 84, direction: 'down' }]);

        fixture.cursorManager._getCaretRect = () => null;
        fixture.placeCaret(items[1].lastChild, 4);
        navigation.down(() => fixture.placeCaret(items[2], 0));
        assert.equal(fixture.selection.getRangeAt(0).startContainer === items[2].lastChild, true);
        assert.equal(fixture.selection.getRangeAt(0).startOffset, 0);
    } finally {
        fixture.restoreGlobals();
    }
});

test('vertical movement from task text enters the text side of an empty task', async () => {
    const fixture = await createFixture('<ul><li><input type="checkbox"><br data-exclude-from-markdown="true"></li><li><input type="checkbox">Task</li></ul>');
    try {
        const navigation = loadCheckboxNavigation(fixture);
        const [empty, task] = Array.from(fixture.editor.querySelectorAll('li'));
        const html = fixture.editor.innerHTML;
        fixture.placeCaret(task.lastChild, 3);

        navigation.up(() => fixture.placeCaret(empty, 0));

        const range = fixture.selection.getRangeAt(0);
        assert.equal(range.startContainer.nodeType, Node.TEXT_NODE);
        assert.equal(range.startContainer.parentElement === empty, true);
        assert.equal(range.startOffset, 0);
        assert.equal(fixture.editor.innerHTML, html, 'the empty anchor does not change the document content');
    } finally {
        fixture.restoreGlobals();
    }
});

test('leaving task text for a paragraph keeps the original horizontal position on the target line', async () => {
    const fixture = await createFixture('<ul><li><input type="checkbox">ABCDEFGHIJ</li></ul><p>ABCDEFGHIJKLMNO</p>');
    try {
        const navigation = loadCheckboxNavigation(fixture);
        const taskText = fixture.editor.querySelector('li').lastChild;
        const paragraphText = fixture.editor.querySelector('p').firstChild;
        fixture.cursorManager._getCaretRect = range => ({
            left: range.startContainer === taskText || range.startOffset === 4 ? 84 : 20,
            top: range.startContainer === taskText ? 20 : 40,
            height: 16,
        });
        const probes = [];
        document.caretRangeFromPoint = (x, y) => {
            probes.push({ x, y });
            const range = document.createRange();
            range.setStart(paragraphText, 4);
            range.collapse(true);
            return range;
        };
        fixture.placeCaret(taskText, 3);

        navigation.down(() => fixture.placeCaret(paragraphText, 0));

        assert.equal(fixture.selection.getRangeAt(0).startContainer === paragraphText, true);
        assert.equal(fixture.selection.getRangeAt(0).startOffset, 4);
        assert.deepEqual(probes, [{ x: 84, y: 48 }]);
    } finally {
        fixture.restoreGlobals();
    }
});

test('upward entry from a selected block below a task selects its checkbox', async () => {
    for (const block of ['<hr>', '<pre><span class="code-block-language">plaintext</span><code>Code</code></pre>']) {
        const fixture = await createFixture(`<ul><li><input type="checkbox">Task</li></ul>${block}`);
        try {
            const navigation = loadCheckboxNavigation(fixture);
            const task = fixture.editor.querySelector('li');
            const range = document.createRange();
            range.selectNode(fixture.editor.querySelector('.code-block-language, hr'));
            fixture.selection.addRange(range);

            navigation.up(() => fixture.placeCaret(task.lastChild, 0));

            assert.equal(fixture.selection.getRangeAt(0).startContainer === task, true);
            assert.equal(fixture.selection.getRangeAt(0).startOffset, 0);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('upward task normalization preserves movement within a task, ordinary items and text selections', async () => {
    const fixture = await createFixture('<ul><li><input type="checkbox">First<br>Second</li><li>Ordinary</li></ul><p>Below</p>');
    try {
        const navigation = loadCheckboxNavigation(fixture);
        const [task, ordinary] = Array.from(fixture.editor.querySelectorAll('li'));
        fixture.placeCaret(task.lastChild, 0);
        const handled = navigation.up(() => {
            fixture.placeCaret(task.childNodes[1], 2);
            return false;
        });
        assert.equal(handled, false);
        assert.equal(fixture.selection.getRangeAt(0).startContainer === task.childNodes[1], true);
        assert.equal(fixture.selection.getRangeAt(0).startOffset, 2);

        fixture.placeCaret(fixture.editor.querySelector('p').firstChild, 0);
        navigation.up(() => fixture.placeCaret(ordinary.firstChild, 2));
        assert.equal(fixture.selection.getRangeAt(0).startContainer === ordinary.firstChild, true);
        assert.equal(fixture.selection.getRangeAt(0).startOffset, 2);

        fixture.placeCaret(ordinary.firstChild, 0);
        navigation.up(() => {
            const range = fixture.placeCaret(task.childNodes[1], 0);
            range.setEnd(task.childNodes[1], 3);
        });
        assert.equal(fixture.selection.isCollapsed, false);
        assert.equal(fixture.selection.getRangeAt(0).endOffset, 3);
    } finally {
        fixture.restoreGlobals();
    }
});

test('the editor keydown listener normalizes ArrowUp and Ctrl+P but preserves other key gestures', async () => {
    const cases = [
        [{ key: 'ArrowUp' }, true],
        [{ key: 'p', ctrlKey: true }, true],
        [{ key: 'P', ctrlKey: true }, true],
        [{ key: 'ArrowDown' }, false],
        [{ key: 'n', ctrlKey: true }, false],
        [{ key: 'ArrowUp', shiftKey: true }, false],
        [{ key: 'ArrowUp', metaKey: true }, false],
        [{ key: 'p', ctrlKey: true, altKey: true }, false],
        [{ key: 'ArrowUp', isComposing: true }, false],
    ];
    for (const [keys, selectsCheckbox] of cases) {
        const fixture = await createFixture('<ul><li><input type="checkbox">Task</li></ul><p>Below</p>');
        try {
            const navigation = loadCheckboxNavigation(fixture);
            const task = fixture.editor.querySelector('li');
            fixture.placeCaret(fixture.editor.querySelector('p').firstChild, 0);
            navigation.listen(e => {
                fixture.placeCaret(task.lastChild, 0);
                e.preventDefault();
            });
            const event = new window.Event('keydown', { bubbles: true, cancelable: true });
            Object.assign(event, keys);

            fixture.editor.dispatchEvent(event);

            assert.equal(fixture.selection.getRangeAt(0).startContainer === task, selectsCheckbox, JSON.stringify(keys));
            assert.equal(task.querySelector('input').classList.contains('cursor-on'), selectsCheckbox,
                'the checkbox indicator updates before a selectionchange event');
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('horizontal keyboard entry shows the checkbox cursor before selectionchange', async () => {
    for (const [handler, key, ctrlKey] of [['arrow', 'ArrowLeft', false], ['backward', 'b', true], ['lineStart', 'a', true]]) {
        const fixture = await createFixture('<ul><li><input type="checkbox">Task</li></ul>');
        try {
            const navigation = loadCheckboxNavigation(fixture);
            const task = fixture.editor.querySelector('li');
            fixture.placeCaret(task.lastChild, 0);
            navigation.listen(e => navigation[handler](e));
            const event = new window.Event('keydown', { bubbles: true, cancelable: true });
            Object.assign(event, { key, ctrlKey });

            fixture.editor.dispatchEvent(event);

            assert.equal(event.defaultPrevented, true, key);
            assert.equal(task.querySelector('input').classList.contains('cursor-on'), true, key);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('the keydown listener focuses note numbers when navigation lands inside their text', async () => {
    for (const key of ['ArrowDown', 'ArrowRight']) {
        const fixture = await createFixture('<p>Body</p><div data-mdw-footnote-definition="a"><a data-mdw-footnote-backref="a" contenteditable="false">1 ↩</a><div class="mdw-footnote-content"><p><br></p></div></div>');
        try {
            fixture.editor.scrollTo = ({ top }) => { fixture.editor.scrollTop = top; };
            const navigation = loadCheckboxNavigation(fixture);
            const controlText = fixture.editor.querySelector('a').firstChild;
            fixture.placeCaret(fixture.editor.firstChild.firstChild, 0);
            navigation.listen(e => {
                // Reproduce generic navigation choosing the first text in the
                // definition, which belongs to the noneditable number control.
                fixture.placeCaret(controlText, 0);
                e.preventDefault();
            });
            const event = new window.Event('keydown', { bubbles: true, cancelable: true });
            event.key = key;
            fixture.editor.dispatchEvent(event);
            assert.equal(fixture.editor.ownerDocument.activeElement, fixture.editor.querySelector('a'));
            assert.equal(fixture.selection.rangeCount, 0);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('host Ctrl+B and Ctrl+F navigation enters and leaves footnote number focus without editing', async () => {
    const fixture = await createFixture('<p>Body</p><div data-mdw-footnote-definition="a"><a data-mdw-footnote-backref="a" contenteditable="false">1 ↩</a><div class="mdw-footnote-content"><p>Note</p></div></div>');
    try {
        fixture.editor.scrollTo = ({ top }) => { fixture.editor.scrollTop = top; };
        const navigation = loadCheckboxNavigation(fixture);
        const original = fixture.editor.innerHTML;
        const text = fixture.editor.querySelector('.mdw-footnote-content p').firstChild;
        const backref = fixture.editor.querySelector('[data-mdw-footnote-backref]');
        fixture.placeCaret(text, 0);
        const event = key => ({ key, ctrlKey: true, __fromCommand: true, preventDefault() {}, stopPropagation() {} });
        assert.equal(navigation.backward(event('b')), true);
        assert.equal(fixture.editor.ownerDocument.activeElement, backref);
        assert.equal(fixture.selection.rangeCount, 0);
        assert.equal(navigation.backward(event('f')), true);
        assert.equal(fixture.editor.ownerDocument.activeElement, fixture.editor);
        assert.equal(fixture.selection.getRangeAt(0).startContainer, text);
        assert.equal(fixture.selection.getRangeAt(0).startOffset, 0);
        assert.deepEqual(navigation.recordedDirections, ['left', 'right']);
        assert.equal(fixture.editor.innerHTML, original);
    } finally {
        fixture.restoreGlobals();
    }
});

test('the full keydown handler deduplicates host-first and keydown-first footnote Ctrl navigation', async () => {
    for (const scenario of ['body-reference', 'note-number']) {
        for (const order of ['command-first', 'keydown-first']) {
            const fixture = await createFixture(`<p>Before${inlineNoteReference('a')}After</p>` +
                '<div data-mdw-footnote-definition="a"><a data-mdw-footnote-backref="a" contenteditable="false">1 ↩</a><div class="mdw-footnote-content"><p>Note a</p></div></div>' +
                '<div data-mdw-footnote-definition="b"><a data-mdw-footnote-backref="b" contenteditable="false">2 ↩</a><div class="mdw-footnote-content"><p>Note b</p></div></div>' +
                '<div data-mdw-footnote-definition="c"><a data-mdw-footnote-backref="c" contenteditable="false">3 ↩</a><div class="mdw-footnote-content"><p>Note c</p></div></div>');
            try {
                const names = ['handleKeydown', 'handleEmacsNavKeydown', 'recordCtrlNavHandled', 'shouldSuppressKeydownNav', 'shouldSuppressCommandNav'];
                const navigation = new Function('footnoteManager', 'cursorManager', `
                    const isMac = true, isComposing = false;
                    const handleWordDeleteAtLineEdge = () => false;
                    const inlineTocManager = { handleKeyDown: () => false };
                    const calloutManager = { handleKeydown: () => false };
                    const compositionUpdateGate = { composing: false };
                    const shouldRouteHorizontalArrowAfterComposition = () => false;
                    const isTextInputKeydown = () => false;
                    const isImeInteractionKeydown = () => false;
                    const handleTableStructureSelectKeydown = () => false;
                    const handleUndoRedoKeydown = () => false;
                    const ctrlNavSuppressWindowMs = 200;
                    let lastCtrlNavDirection = null, lastCtrlNavCommandTs = 0, lastCtrlNavKeydownTs = 0;
                    let lastCaretIntentSource = null;
                    ${names.map(extractEditorFunction).join('\n')}
                    return { handleKeydown, handleEmacsNavKeydown, shouldSuppressCommandNav };
                `)(fixture.footnoteManager, fixture.cursorManager);
                const isReference = scenario === 'body-reference';
                const direction = isReference ? 'right' : 'down';
                const key = isReference ? 'f' : 'n';
                const reference = fixture.editor.querySelector('sup');
                if (isReference) fixture.placeCaret(reference.previousSibling, 6);
                else fixture.editor.querySelector('[data-mdw-footnote-backref="a"]').focus();
                const event = () => ({ key, ctrlKey: true, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} });
                const command = () => {
                    if (!navigation.shouldSuppressCommandNav(direction)) {
                        assert.equal(navigation.handleEmacsNavKeydown({ ...event(), __fromCommand: true }), true);
                    }
                };
                const keydownEvent = event();
                if (order === 'command-first') {
                    command();
                    navigation.handleKeydown(keydownEvent);
                } else {
                    navigation.handleKeydown(keydownEvent);
                    command();
                }
                assert.equal(keydownEvent.defaultPrevented, true);
                assert.equal(isReference ? fixture.footnoteManager.getFocusedReference() : fixture.footnoteManager.getFocusedBackref(),
                    isReference ? reference : fixture.editor.querySelector('[data-mdw-footnote-backref="b"]'), `${scenario}, ${order}`);
                assert.equal(fixture.selection.rangeCount, 0);
            } finally {
                fixture.restoreGlobals();
            }
        }
    }
});

test('keyboard movement transfers or clears the checkbox cursor before selectionchange', async () => {
    const fixture = await createFixture('<ul><li><input type="checkbox" class="cursor-on">First</li><li><input type="checkbox">Second</li></ul><p>Below</p>');
    try {
        const navigation = loadCheckboxNavigation(fixture);
        const [first, second] = Array.from(fixture.editor.querySelectorAll('li'));
        const firstCheckbox = first.querySelector('input');
        const secondCheckbox = second.querySelector('input');
        fixture.placeCaret(first, 0);
        let target = [second, 0];
        navigation.listen(e => {
            fixture.placeCaret(...target);
            e.preventDefault();
        });
        const press = key => {
            const event = new window.Event('keydown', { bubbles: true, cancelable: true });
            event.key = key;
            fixture.editor.dispatchEvent(event);
        };

        press('ArrowDown');
        assert.equal(firstCheckbox.classList.contains('cursor-on'), false);
        assert.equal(secondCheckbox.classList.contains('cursor-on'), true);

        target = [second.lastChild, 0];
        press('ArrowRight');
        assert.equal(secondCheckbox.classList.contains('cursor-on'), false);

        fixture.placeCaret(second, 0);
        target = [first, 0];
        press('ArrowUp');
        assert.equal(firstCheckbox.classList.contains('cursor-on'), true);

        target = [fixture.editor.querySelector('p').firstChild, 0];
        press('ArrowDown');
        assert.equal(firstCheckbox.classList.contains('cursor-on'), false);
        assert.equal(fixture.editor.querySelectorAll('input.cursor-on').length, 0);
    } finally {
        fixture.restoreGlobals();
    }
});

test('host cursor commands update the checkbox indicator without waiting for selectionchange', async () => {
    const fixture = await createFixture('<p>Above</p><ul><li><input type="checkbox">Task</li></ul>');
    try {
        const navigation = loadCheckboxNavigation(fixture);
        const task = fixture.editor.querySelector('li');
        const checkbox = task.querySelector('input');
        fixture.placeCaret(fixture.editor.querySelector('p').firstChild, 0);

        navigation.command('down', () => fixture.placeCaret(task, 0));
        assert.equal(checkbox.classList.contains('cursor-on'), true);
        assert.equal(navigation.pointerRecent, false, 'the command overrides a recent pointer intent');

        navigation.command('right', () => fixture.placeCaret(task.lastChild, 0));
        assert.equal(checkbox.classList.contains('cursor-on'), false);
    } finally {
        fixture.restoreGlobals();
    }
});

// Describes the selected node as text: a failed assertion on a domino node
// takes very long to print.
function selectedNode(fixture) {
    const range = fixture.selection.getRangeAt(0);
    const node = range.collapsed ? null : range.startContainer.childNodes[range.startOffset];
    if (!node) return 'caret';
    return node.className ? `${node.tagName}.${node.className.split(' ')[0]}` : node.tagName;
}

// marked leaves newline text nodes between the tags of a list or a quote.
const CODE_BLOCK =
    '<pre><div class="code-block-toolbar"><span class="code-block-language">plaintext</span></div>' +
    '<code>mvn liberty:dev\n</code></pre>';

const MATH_PREVIEW = '<pre data-math-view="preview">' +
    '<div class="code-block-toolbar" data-exclude-from-markdown="true">' +
    '<span class="code-block-language">math</span>' +
    '<button type="button" class="code-block-preview-toggle" role="switch" aria-checked="true">Preview</button></div>' +
    '<code class="language-math">first line\nlast line\n</code>' +
    '<div class="math-preview" contenteditable="false" data-exclude-from-markdown="true">Formula</div></pre>';

test('Right from a range-selected code language focuses its first toolbar action', async () => {
    for (const language of ['javascript', 'math', 'mermaid']) {
        const hasPreview = language !== 'javascript';
        const fixture = await createFixture(`<pre><div class="code-block-toolbar" contenteditable="false">` +
            `<span class="code-block-language">${language}</span><div class="code-block-actions">` +
            (hasPreview ? '<button class="code-block-preview-toggle">Preview</button>' : '') +
            '<button class="code-block-copy-btn">Copy</button></div></div>' +
            `<code class="language-${language}">source</code></pre>`);
        try {
            let focused = null;
            const firstAction = fixture.editor.querySelector('.code-block-actions button');
            Object.defineProperty(firstAction, 'focus', { value() { focused = this; } });
            const navigation = loadEditorFunctions(fixture, [
                'handleArrowKeydown', 'getSelectedCodeBlockLanguageLabel',
                'selectCodeBlockLanguageLabel', 'setCodeBlockLanguageNavSelection',
            ], {
                isCursorOnCheckbox: () => null,
                isHRSelected: () => null,
                tableManager: { handleArrowKeydown: () => false },
                shouldUseNativeArrowForTopLine: () => false,
                moveCursorOutOfInlineCodeRight: () => false,
                moveCursorIntoCodeBlockFromLabel: () => assert.fail('Right should focus a toolbar button'),
            });
            assert.equal(navigation.selectCodeBlockLanguageLabel(fixture.editor.querySelector('pre')), true);
            let prevented = false;
            assert.equal(navigation.handleArrowKeydown({
                key: 'ArrowRight', preventDefault() { prevented = true; }, stopPropagation() {},
            }), true);
            assert.equal(prevented, true);
            assert.equal(focused, firstAction);
            assert.equal(fixture.selection.rangeCount, 0);
            assert.equal(!!fixture.editor.querySelector('.code-block-language.nav-selected'), false);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('Up and Down from code toolbar actions use the language label navigation paths', async () => {
    for (const [language, view] of [
        ['javascript', null], ['math', 'preview'], ['math', 'code'],
        ['mermaid', 'diagram'], ['mermaid', 'code'],
    ]) {
        const attribute = view ? ` data-${language}-view="${view}"` : '';
        const fixture = await createFixture('<p>before</p>' +
            `<pre${attribute}><code class="language-${language}">first\nlast\n</code></pre><p>after</p>`);
        try {
            const { editor, codeBlockManager: manager, selection } = fixture;
            const pre = editor.querySelector('pre');
            Object.assign(manager, {
                mermaidRenderHandles: new WeakMap(), mermaidRenderTokens: new WeakMap(),
                mermaidCache: new WeakMap(), mathRenderHandles: new WeakMap(), mermaidControlIdCounter: 0,
                _scheduleMathRender() {}, _scheduleMermaidRender() {},
            });
            manager.addCodeBlockControls(pre, language);
            const navigation = loadEditorFunctions(fixture, [
                'handleArrowKeydown', 'getSelectedCodeBlockLanguageLabel',
                'moveCursorAboveCodeBlockFromLabel', 'moveCursorIntoCodeBlockFromLabel',
                'getNextNavigableNodeAfter', 'getNextNavigableSibling', ...CODE_BLOCK_NAVIGATION,
            ], {
                isCursorOnCheckbox: () => null, isHRSelected: () => null,
                tableManager: { handleArrowKeydown: () => false },
                shouldUseNativeArrowForTopLine: () => false, isEditorEffectivelyEmpty: () => false,
                moveCursorUpFromFootnoteToCodeGap: () => false,
                moveVerticallyAcrossBlockImages: () => false,
                moveCodeBlockDownToFollowingEmptyParagraph: () => false,
                exitCodeBlockDownByLogicalLine: () => false,
                getSelectedImageNodeFromRange: () => null,
                moveCursorDownBelowTrailingImageBlock: () => false,
                moveDownFromEmptyCheckboxListItemOneStep: () => false,
                getListItemFromRange: () => null,
                handleEmptyLineAboveCodeBlockNav: () => false,
                moveCursorDownFromEmptyBlock: () => false,
            });
            editor.addEventListener('keydown', event => {
                assert.equal(navigation.handleArrowKeydown(event), true);
            });
            const before = fixture.domUtils.getCleanedHTML({ historyComparable: true });
            const buttons = Array.from(pre.querySelectorAll(
                '.code-block-preview-toggle, .code-block-copy-btn, .code-block-download-btn, .code-block-expand-btn'));
            for (const button of buttons) {
                for (const key of ['ArrowUp', 'ArrowDown']) {
                    if (view) pre.setAttribute(`data-${language}-view`, view);
                    manager.transientMathSources.clear();
                    manager.focusCodeBlockAction(pre, button);
                    assert.equal(selection.rangeCount, 0);
                    const event = new window.Event('keydown', { bubbles: true, cancelable: true });
                    Object.assign(event, { key });
                    button.dispatchEvent(event);
                    assert.equal(event.defaultPrevented, true, `${language}/${view}: ${key}`);
                    assert.equal(pre.querySelector('.code-block-export-menu')?.hidden ?? true, true,
                        'toolbar navigation must keep the download menu closed');
                    const range = selection.getRangeAt(0);
                    const destination = key === 'ArrowUp' ? editor.firstElementChild :
                        language === 'mermaid' && view === 'diagram' ? editor.lastElementChild : pre.querySelector('code');
                    assert.ok(destination.contains(range.startContainer), `${language}/${view}: ${key}`);
                    assert.equal(range.collapsed, true);
                    assert.equal(document.activeElement, editor);
                    assert.equal(fixture.domUtils.getCleanedHTML({ historyComparable: true }), before);
                }
            }
        } finally {
            fixture.restoreGlobals();
        }
    }
});

function assertVisibleMathCaret(fixture, expectedOffset) {
    const pre = fixture.editor.querySelector('pre');
    const code = pre.querySelector('code');
    const range = fixture.selection.getRangeAt(0);
    assert.equal(pre.getAttribute('data-math-view'), 'code');
    assert.equal(pre.querySelector('.code-block-preview-toggle').getAttribute('aria-checked'), 'false');
    assert.equal(range.collapsed, true);
    assert.ok(code.contains(range.startContainer));
    assert.equal(fixture.cursorManager.getCodeBlockCursorOffset(code, range), expectedOffset);
}

test('keyboard code-offset entry reveals a math preview and retains its requested source position', async () => {
    for (const offset of [0, 4, 20]) {
        const fixture = await createFixture('<p>before</p>' + MATH_PREVIEW + '<p>after</p>');
        try {
            const code = fixture.editor.querySelector('code');
            const original = fixture.domUtils.getCleanedHTML({ historyComparable: true });
            assert.equal(fixture.cursorManager.setCodeBlockCursorOffset(code, fixture.selection, offset), true);
            assertVisibleMathCaret(fixture, offset);
            assert.equal(code.textContent, 'first line\nlast line\n');
            assert.equal(fixture.domUtils.getCleanedHTML({ historyComparable: true }), original);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('keyboard entry stops on the math language label before opening source', async () => {
    for (const route of ['cursor manager', 'editor']) {
        const fixture = await createFixture('<p>before</p>' + MATH_PREVIEW + '<p>after</p>');
        try {
            const pre = fixture.editor.querySelector('pre');
            const label = pre.querySelector('.code-block-language');
            const original = fixture.domUtils.getCleanedHTML({ historyComparable: true });
            const navigation = loadEditorFunctions(fixture, [
                'moveCursorIntoCodeBlockFromLabel', 'normalizeCaretInHiddenSourceCodeBlock', ...CODE_BLOCK_NAVIGATION,
            ], { lastCaretIntentSource: 'keyboard' });
            fixture.placeCaret(fixture.editor.firstElementChild.firstChild, 6);
            if (route === 'cursor manager') {
                assert.equal(fixture.cursorManager._selectCodeBlockLanguageLabel(pre, fixture.selection), true);
            } else {
                assert.equal(navigation.selectCodeBlockLanguageLabel(pre), true);
            }
            assert.equal(selectedNode(fixture), 'SPAN.code-block-language', route);
            assert.equal(pre.getAttribute('data-math-view'), 'preview');
            assert.equal(fixture.codeBlockManager.transientMathSources.has(pre), false);
            assert.equal(navigation.normalizeCaretInHiddenSourceCodeBlock(), false,
                'queued selectionchange must not skip the selected language label');
            assert.equal(pre.getAttribute('data-math-view'), 'preview');

            assert.equal(navigation.moveCursorIntoCodeBlockFromLabel(label), true);
            assertVisibleMathCaret(fixture, 0);
            assert.equal(fixture.codeBlockManager.transientMathSources.has(pre), true);
            assert.equal(!!fixture.editor.querySelector('.code-block-language.nav-selected'), false);
            assert.equal(fixture.domUtils.getCleanedHTML({ historyComparable: true }), original);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('an explicitly previewed empty math block also stops on its label before entering source', async () => {
    for (const source of ['', '\n']) {
        const fixture = await createFixture(MATH_PREVIEW.replace('first line\nlast line\n', source));
        try {
            const pre = fixture.editor.querySelector('pre');
            const code = pre.querySelector('code');
            assert.equal(fixture.cursorManager._selectCodeBlockLanguageLabel(pre, fixture.selection), true);
            assert.equal(selectedNode(fixture), 'SPAN.code-block-language');
            assert.equal(pre.getAttribute('data-math-view'), 'preview');
            const navigation = loadEditorFunctions(fixture, ['moveCursorIntoCodeBlockFromLabel', ...CODE_BLOCK_NAVIGATION]);
            assert.equal(navigation.moveCursorIntoCodeBlockFromLabel(pre.querySelector('.code-block-language')), true);
            assertVisibleMathCaret(fixture, 0);
            assert.equal(code.textContent, source);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('directional math entry preserves the language stop above and source position below', async () => {
    for (const [method, fromBelow, expectedOffset] of [
        ['moveCursorDown', false, 0],
        ['moveCursorForward', false, 0],
        ['moveCursorBackward', true, 20],
    ]) {
        const fixture = await createFixture('<p>before</p>' + MATH_PREVIEW + '<p>after</p>');
        try {
            const paragraph = fromBelow ? fixture.editor.lastElementChild : fixture.editor.firstElementChild;
            fixture.placeCaret(paragraph.firstChild, fromBelow ? 0 : paragraph.textContent.length);
            const original = fixture.domUtils.getCleanedHTML({ historyComparable: true });
            fixture.cursorManager[method]();
            if (fromBelow) {
                assertVisibleMathCaret(fixture, expectedOffset);
            } else {
                assert.equal(selectedNode(fixture), 'SPAN.code-block-language', method);
                assert.equal(fixture.editor.querySelector('pre').getAttribute('data-math-view'), 'preview', method);
            }
            assert.equal(fixture.domUtils.getCleanedHTML({ historyComparable: true }), original, method);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('Down visits the math label then temporary source, and Up exits through the label', async () => {
    const fixture = await createFixture('<p>before</p>' + MATH_PREVIEW + '<p>after</p>');
    try {
        const pre = fixture.editor.querySelector('pre');
        const label = pre.querySelector('.code-block-language');
        const navigation = loadEditorFunctions(fixture, [
            'maybeSelectCodeBlockLabelBelow', 'isEffectivelyEmptyBlock',
            'moveCursorIntoCodeBlockFromLabel', 'handleCodeBlockArrowUp',
            'moveCursorAboveCodeBlockFromLabel', 'normalizeCaretInHiddenSourceCodeBlock',
            ...CODE_BLOCK_NAVIGATION,
        ], {
            lastCaretIntentSource: 'keyboard',
            isCaretOnBlockEdgeLine: () => true,
            getCodeBlockCursorOffset: (code, range) => fixture.cursorManager.getCodeBlockCursorOffset(code, range),
        });
        const before = fixture.editor.firstElementChild;
        const original = fixture.domUtils.getCleanedHTML({ historyComparable: true });
        fixture.placeCaret(before.firstChild, before.textContent.length);

        assert.equal(navigation.maybeSelectCodeBlockLabelBelow(fixture.selection.getRangeAt(0)), true);
        assert.equal(selectedNode(fixture), 'SPAN.code-block-language');
        assert.equal(pre.getAttribute('data-math-view'), 'preview');
        assert.equal(navigation.normalizeCaretInHiddenSourceCodeBlock(), false);

        assert.equal(navigation.moveCursorIntoCodeBlockFromLabel(label), true);
        assertVisibleMathCaret(fixture, 0);
        assert.equal(fixture.codeBlockManager.transientMathSources.has(pre), true);

        assert.deepEqual(navigation.handleCodeBlockArrowUp(fixture.selection), { handled: true, moved: true });
        assert.equal(selectedNode(fixture), 'SPAN.code-block-language');
        fixture.codeBlockManager.syncTransientMathViews();
        assert.equal(pre.getAttribute('data-math-view'), 'code', 'the language label is still inside the block');

        assert.equal(navigation.moveCursorAboveCodeBlockFromLabel(label), true);
        assert.ok(before.contains(fixture.selection.getRangeAt(0).startContainer));
        const range = fixture.selection.getRangeAt(0);
        // Rendering is covered by MathManager tests; this fixture has no renderer.
        fixture.codeBlockManager._scheduleMathRender = () => {};
        fixture.codeBlockManager.syncTransientMathViews();
        assert.equal(pre.getAttribute('data-math-view'), 'preview');
        assert.equal(fixture.selection.getRangeAt(0), range);
        assert.equal(fixture.codeBlockManager.transientMathSources.has(pre), false);
        assert.equal(fixture.domUtils.getCleanedHTML({ historyComparable: true }), original);
    } finally {
        fixture.restoreGlobals();
    }
});

test('upward and backward math entry from below reveal the source at the requested last-line position', async () => {
    for (const [name, expectedOffset] of [
        ['moveCursorIntoCodeBlockFromTextBlockBelow', 11],
        ['moveCursorIntoCodeBlockFromBlockStartBelow', 20],
    ]) {
        const fixture = await createFixture('<p>before</p>' + MATH_PREVIEW + '<p>after</p>');
        try {
            const range = fixture.placeCaret(fixture.editor.lastElementChild.firstChild, 0);
            const navigation = loadEditorFunctions(fixture, [name, 'isAtBlockStartForRange',
                'isEffectivelyEmptyBlock', ...CODE_BLOCK_NAVIGATION], { isCaretOnBlockEdgeLine: () => true });
            assert.equal(navigation[name](range, fixture.selection), true);
            assertVisibleMathCaret(fixture, expectedOffset);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('keyboard normalization reveals a native landing inside hidden math source without moving its offset', async () => {
    const fixture = await createFixture('<p>before</p>' + MATH_PREVIEW + '<p>after</p>');
    try {
        const code = fixture.editor.querySelector('code');
        fixture.placeCaret(code.firstChild, 4);
        const navigation = loadEditorFunctions(fixture, ['normalizeCaretInHiddenSourceCodeBlock', ...CODE_BLOCK_NAVIGATION],
            { lastCaretIntentSource: 'keyboard' });
        assert.equal(navigation.normalizeCaretInHiddenSourceCodeBlock(), true);
        assertVisibleMathCaret(fixture, 4);
    } finally {
        fixture.restoreGlobals();
    }
});

test('pointer landing and drag selections leave math in preview mode', async () => {
    for (const selectionKind of ['pointer caret', 'drag range']) {
        const fixture = await createFixture('<p>before</p>' + MATH_PREVIEW + '<p>after</p>');
        try {
            const pre = fixture.editor.querySelector('pre');
            const navigation = loadEditorFunctions(fixture, ['normalizeCaretInHiddenSourceCodeBlock', ...CODE_BLOCK_NAVIGATION]);
            if (selectionKind === 'pointer caret') fixture.placeCaret(pre, pre.childNodes.length);
            else {
                const range = new TestRange();
                range.selectNode(pre);
                fixture.selection.addRange(range);
            }
            const originalSource = pre.querySelector('code').textContent;
            navigation.normalizeCaretInHiddenSourceCodeBlock();
            assert.equal(pre.getAttribute('data-math-view'), 'preview');
            assert.equal(pre.querySelector('code').textContent, originalSource);
            if (selectionKind === 'pointer caret') assert.equal(selectedNode(fixture), 'SPAN.code-block-language');
            else assert.equal(selectedNode(fixture), 'PRE');
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('Up beside display math rejects native jumps to the document start, including scrolled jumps', async () => {
    for (const nativeScroll of [false, true]) {
        const fixture = await createFixture('<p>First line</p><p>Immediately above</p>' +
            '<p><span data-mdw-math="display" contenteditable="false">E=mc^2</span>&nbsp;</p>' +
            CODE_BLOCK.replace('<pre>', '<pre data-mermaid-view="diagram">'));
        try {
            const [first, previous, formulaLine] = Array.from(fixture.editor.querySelectorAll('p'));
            const { cursorManager, editor, selection } = fixture;
            editor.scrollTop = 1000;
            fixture.placeCaret(formulaLine.lastChild, 1);
            const beforeHtml = editor.innerHTML;
            cursorManager._getVisualCaretRectForRange = range => {
                const contentTop = first.contains(range.startContainer) ? 95 :
                    previous.contains(range.startContainer) ? 1030 : 1050;
                const top = contentTop - editor.scrollTop;
                return { left: 20, right: 20, top, bottom: top + 20, x: 20, y: top, width: 0, height: 20 };
            };
            let nativeCalls = 0;
            selection.modify = (alter, direction, granularity) => {
                nativeCalls++;
                assert.deepEqual([alter, direction, granularity], ['move', 'backward', 'line']);
                fixture.placeCaret(first.firstChild, 0);
                // The viewport delta now looks like just one line of movement.
                if (nativeScroll) editor.scrollTop = 65;
            };

            cursorManager.moveCursorUp();

            assert.equal(nativeCalls, 1);
            assert.ok(previous.contains(selection.getRangeAt(0).startContainer), 'Up visits the preceding block');
            assert.equal(editor.scrollTop, 1000, 'a rejected native probe restores the scroll position');
            assert.equal(editor.innerHTML, beforeHtml, 'navigation does not edit the document');
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('Up preserves a native one-line move when it scrolls the editor', async () => {
    const fixture = await createFixture('<p>First line</p><p>Previous line</p><p>Current line</p>');
    try {
        const [, previous, current] = Array.from(fixture.editor.querySelectorAll('p'));
        const { cursorManager, editor, selection } = fixture;
        editor.scrollTop = 1000;
        fixture.placeCaret(current.firstChild, 4);
        cursorManager._getVisualCaretRectForRange = range => {
            const contentTop = previous.contains(range.startContainer) ? 1030 : 1050;
            const top = contentTop - editor.scrollTop;
            return { left: 40, right: 40, top, bottom: top + 20, x: 40, y: top, width: 0, height: 20 };
        };
        selection.modify = () => {
            fixture.placeCaret(previous.firstChild, 4);
            editor.scrollTop = 980;
        };

        cursorManager.moveCursorUp();

        assert.ok(selection.getRangeAt(0).startContainer === previous.firstChild);
        assert.equal(selection.getRangeAt(0).startOffset, 4, 'native horizontal placement is preserved');
        assert.equal(editor.scrollTop, 980, 'a valid native scroll is preserved');
    } finally {
        fixture.restoreGlobals();
    }
});

test('Up beside display math does not mistake the current caret for the line above', async () => {
    for (const atLineStart of [true, false]) {
        const fixture = await createFixture('<p>Above the formula</p>' +
            '<p><span data-mdw-math="display" contenteditable="false">E=mc^2</span>&nbsp;</p>');
        try {
            const [previous, formulaLine] = Array.from(fixture.editor.querySelectorAll('p'));
            const { cursorManager, selection } = fixture;
            const range = fixture.placeCaret(formulaLine.lastChild, 0);
            const left = atLineStart ? 20 : 40;
            const caretRect = { left, right: left, top: 102, bottom: 122, x: left, y: 102, width: 0, height: 20 };
            cursorManager._getVisualLinesForBlock = () => [
                { left: 20, right: 200, top: 20, bottom: 100 },
                { left: 20, right: 40, top: 102, bottom: 122 },
            ];
            cursorManager._getVisualCaretRectForRange = () => caretRect;
            // The space is within the previous line's hit-test tolerance. Both
            // the character scan and point lookup can rediscover the same caret.
            document.caretRangeFromPoint = () => range.cloneRange();
            document.createRange = () => {
                const probe = new TestRange();
                const emptyRect = probe.getBoundingClientRect();
                probe.getBoundingClientRect = () => probe.startContainer === formulaLine.lastChild
                    ? { ...caretRect, width: 4, right: left + 4 } : emptyRect;
                return probe;
            };

            cursorManager.moveCursorUp();

            assert.ok(previous.contains(selection.getRangeAt(0).startContainer), 'Up continues above the formula');
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('keyboard entry into a Mermaid diagram selects its label instead of hidden source', async () => {
    const fixture = await createFixture(CODE_BLOCK.replace('<pre>', '<pre data-mermaid-view="diagram">'));
    try {
        const code = fixture.editor.querySelector('code');
        assert.equal(fixture.cursorManager.setCodeBlockCursorOffset(code, fixture.selection, 0), true);
        assert.equal(selectedNode(fixture), 'SPAN.code-block-language');
        assert.equal(fixture.editor.querySelector('pre').getAttribute('data-mermaid-view'), 'diagram');
    } finally {
        fixture.restoreGlobals();
    }
});

test('moving down from a Mermaid diagram label skips its hidden source', async () => {
    for (const suffix of ['<p>after</p>', '', '<hr>']) {
        const fixture = await createFixture(
            CODE_BLOCK.replace('<pre>', '<pre data-mermaid-view="diagram">') + suffix);
        try {
            const navigation = loadEditorFunctions(fixture, [
                'moveCursorIntoCodeBlockFromLabel', 'getNextNavigableNodeAfter', 'getNextNavigableSibling',
                ...CODE_BLOCK_NAVIGATION,
            ]);
            const label = fixture.editor.querySelector('.code-block-language');
            const range = new TestRange();
            range.selectNode(label);
            fixture.selection.addRange(range);
            assert.equal(navigation.moveCursorIntoCodeBlockFromLabel(label), true);
            if (suffix === '<hr>') {
                assert.equal(selectedNode(fixture), 'HR');
            } else {
                const caret = fixture.selection.getRangeAt(0).startContainer;
                assert.equal(caret.parentElement.tagName, 'P');
                assert.equal(caret.textContent, suffix ? 'after' : '\u200B');
            }
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('a caret left in a math preview or a Mermaid diagram selects the label', async () => {
    const preview = '<div class="math-preview" contenteditable="false" data-exclude-from-markdown="true"></div>';
    const names = ['normalizeCaretInHiddenSourceCodeBlock', ...CODE_BLOCK_NAVIGATION];
    for (const view of ['data-math-view="preview"', 'data-mermaid-view="diagram"', 'data-html-view="preview"']) {
        const fixture = await createFixture('<p>First line</p>' +
            CODE_BLOCK.replace('<pre>', `<pre ${view}>`).replace('</pre>', `${preview}</pre>`));
        try {
            const navigation = loadEditorFunctions(fixture, names);
            const pre = fixture.editor.querySelector('pre');
            // Native ArrowRight from the first line stops after the formula.
            fixture.placeCaret(pre, pre.childNodes.length);
            assert.equal(navigation.normalizeCaretInHiddenSourceCodeBlock(), true, view);
            assert.equal(selectedNode(fixture), 'SPAN.code-block-language');
            fixture.placeCaret(pre.querySelector('code').firstChild, 2);
            assert.equal(navigation.normalizeCaretInHiddenSourceCodeBlock(), true, view);
            assert.equal(selectedNode(fixture), 'SPAN.code-block-language');
            // The selected label itself is left alone.
            assert.equal(navigation.normalizeCaretInHiddenSourceCodeBlock(), false, view);
        } finally {
            fixture.restoreGlobals();
        }
    }
    const fixture = await createFixture('<p>First line</p>' + CODE_BLOCK.replace('<pre>', '<pre data-math-view="code">'));
    try {
        const navigation = loadEditorFunctions(fixture, names);
        fixture.placeCaret(fixture.editor.querySelector('code').firstChild, 2);
        assert.equal(navigation.normalizeCaretInHiddenSourceCodeBlock(), false, 'visible TeX is editable');
        fixture.placeCaret(fixture.editor.querySelector('p').firstChild, 3);
        assert.equal(navigation.normalizeCaretInHiddenSourceCodeBlock(), false);
    } finally {
        fixture.restoreGlobals();
    }
});

test('ArrowRight at the end of the first line enters a hidden-source block with custom navigation', async () => {
    // Native ArrowRight skips a Mermaid diagram and stops after a math preview.
    const textAfterCaret = {
        createRange: () => ({
            setStart(node, offset) { this.text = node.textContent.slice(offset); },
            setEnd() {},
            toString() { return this.text; },
        }),
    };
    for (const [view, expected] of [
        ['data-mermaid-view="diagram"', true],
        ['data-math-view="preview"', true],
        ['data-html-view="preview"', true],
        ['data-html-view="code"', false],
        ['data-math-view="code"', false],
        ['', false],
    ]) {
        const fixture = await createFixture('<p>First line</p>' + CODE_BLOCK.replace('<pre>', `<pre ${view}>`));
        try {
            const { isRangeAtEndBeforeHiddenSourceCodeBlock } = loadEditorFunctions(
                fixture, ['isRangeAtEndBeforeHiddenSourceCodeBlock'], { document: textAfterCaret });
            const paragraph = fixture.editor.querySelector('p');
            const atEnd = fixture.placeCaret(paragraph.firstChild, paragraph.textContent.length);
            assert.equal(isRangeAtEndBeforeHiddenSourceCodeBlock(atEnd, paragraph), expected, view || 'plain code');
            const midLine = fixture.placeCaret(paragraph.firstChild, 3);
            assert.equal(isRangeAtEndBeforeHiddenSourceCodeBlock(midLine, paragraph), false, view || 'plain code');
        } finally {
            fixture.restoreGlobals();
        }
    }
});

const LIST_ABOVE_CODE_BLOCK =
    '<h2>Deploying the Application to Liberty</h2>\n' +
    '<p>To deploy the application on Liberty you can do one of the following:</p>\n' +
    '<ul>\n<li>Install the Liberty tools IDE plugin</li>\n' +
    '<li>Add the Liberty tools plugin to the build configuration.</li>\n</ul>\n' +
    CODE_BLOCK;

test('ArrowUp from a code block language label enters the last item of the list above', async () => {
    const fixture = await createFixture(LIST_ABOVE_CODE_BLOCK);
    try {
        const { up } = loadLabelNavigation(fixture);

        assert.equal(up(), true);

        const range = fixture.selection.getRangeAt(0);
        assert.equal(range.collapsed, true);
        assert.equal(range.startContainer.data, 'Add the Liberty tools plugin to the build configuration.');
    } finally {
        fixture.restoreGlobals();
    }
});

test('ArrowUp from a code block language label enters the deepest last list item', async () => {
    const fixture = await createFixture(
        '<ul>\n<li>parent\n<ul>\n<li>child</li>\n</ul>\n</li>\n</ul>\n' + CODE_BLOCK
    );
    try {
        const { up } = loadLabelNavigation(fixture);

        assert.equal(up(), true);

        assert.equal(fixture.selection.getRangeAt(0).startContainer.data, 'child');
    } finally {
        fixture.restoreGlobals();
    }
});

test('ArrowLeft from a code block language label goes to the end of the list or quote above', async () => {
    const cases = [
        [LIST_ABOVE_CODE_BLOCK, 'Add the Liberty tools plugin to the build configuration.'],
        ['<blockquote>\n<p>quoted text</p>\n</blockquote>\n' + CODE_BLOCK, 'quoted text'],
    ];
    for (const [html, expectedText] of cases) {
        const fixture = await createFixture(html);
        try {
            const { left } = loadLabelNavigation(fixture);

            assert.equal(left(), true);

            const range = fixture.selection.getRangeAt(0);
            assert.equal(range.startContainer.data, expectedText);
            assert.equal(range.startOffset, expectedText.length);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('loading removes the line feeds marked writes between list, quote and table tags', async () => {
    const fixture = await createFixture('');
    try {
        const { normalizeLoadedEditorBoundaryWhitespace } =
            loadEditorFunctions(fixture, ['normalizeLoadedEditorBoundaryWhitespace']);
        const container = fixture.editor.ownerDocument.createElement('div');
        container.innerHTML =
            '<ul>\n<li>one</li>\n<li><p>loose</p>\n</li>\n</ul>\n' +
            '<ol>\n<li>parent\n<ul>\n<li>child</li>\n</ul>\n</li>\n</ol>\n' +
            '<blockquote>\n<p>quote</p>\n</blockquote>\n' +
            '<table>\n<thead>\n<tr>\n<th>a</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>b</td>\n</tr>\n</tbody>\n</table>\n' +
            '<ul>\n<li><code>a</code> <code>b</code></li>\n</ul>\n' +
            '<pre><code>x\n\ny\n</code></pre>\n';

        normalizeLoadedEditorBoundaryWhitespace(container);

        assert.equal(
            container.innerHTML,
            '<ul><li>one</li><li><p>loose</p></li></ul>' +
            // "parent\n" is item text, not a formatting node.
            '<ol><li>parent\n<ul><li>child</li></ul></li></ol>' +
            '<blockquote><p>quote</p></blockquote>' +
            '<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>' +
            '<ul><li><code>a</code> <code>b</code></li></ul>' +
            '<pre><code>x\n\ny\n</code></pre>'
        );
    } finally {
        fixture.restoreGlobals();
    }
});

test('the block before another one is the last block, not an inline element of it', async () => {
    const cases = [
        ['<p>first<br>second</p>', 'P'],
        ['<p>text <code>code</code></p>', 'P'],
        ['<blockquote><p>quoted</p></blockquote>', 'P'],
        ['<ul><li>parent<ul><li>child</li></ul></li></ul>', 'LI'],
        ['<ul><li><input type="checkbox"> task</li></ul>', 'LI'],
        [CODE_BLOCK, 'PRE'],
    ];
    for (const [html, expectedTag] of cases) {
        const fixture = await createFixture(`${html}<p>next</p>`);
        try {
            const next = fixture.editor.lastElementChild;

            const prev = fixture.cursorManager._getPrevNavigableElementInDocument(next);

            assert.equal(prev.tagName, expectedTag, html);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

function loadQuoteExit(fixture) {
    return loadEditorFunctions(fixture, [
        'exitBlockquoteAfter',
        'getContentBeside',
        'getPreferredFirstTextNodeForElement',
        'isEffectivelyEmptyBlock',
        ...CODE_BLOCK_NAVIGATION,
    ], {
        hasCheckboxAtStart: () => false,
        getFirstDirectTextNodeAfterCheckbox: () => null,
        getFirstDirectTextNode: () => null,
        getLastDirectTextNode: () => null,
    }).exitBlockquoteAfter;
}

test('leaving a quote selects a following HR instead of a caret inside it', async () => {
    const fixture = await createFixture('<blockquote><p>quoted</p></blockquote><hr><p>after</p>');
    try {
        const exitBlockquoteAfter = loadQuoteExit(fixture);
        const quoted = fixture.editor.querySelector('blockquote p').firstChild;
        fixture.placeCaret(quoted, quoted.data.length);

        exitBlockquoteAfter({ preferTopLevelGap: true, direction: 'down' });

        assert.equal(selectedNode(fixture), 'HR');
    } finally {
        fixture.restoreGlobals();
    }
});

test('leaving a quote enters a following code block as leaving a paragraph does', async () => {
    for (const direction of ['down', 'right']) {
        const fixture = await createFixture(`<blockquote><p>quoted</p></blockquote>${CODE_BLOCK}`);
        try {
            const exitBlockquoteAfter = loadQuoteExit(fixture);
            const quoted = fixture.editor.querySelector('blockquote p').firstChild;
            fixture.placeCaret(quoted, quoted.data.length);

            exitBlockquoteAfter({ preferTopLevelGap: true, direction });

            if (direction === 'down') {
                assert.equal(selectedNode(fixture), 'SPAN.code-block-language');
            } else {
                const range = fixture.selection.getRangeAt(0);
                assert.equal(range.startContainer.data, 'mvn liberty:dev\n');
                assert.equal(range.startOffset, 0);
            }
        } finally {
            fixture.restoreGlobals();
        }
    }
});

function loadHRNavigation(fixture) {
    const { navigateFromHR } = loadEditorFunctions(fixture, ['navigateFromHR', 'getContentBeside', ...CODE_BLOCK_NAVIGATION],
        { enterReadOnlyBlockBeside: () => false });
    return (direction) => navigateFromHR(fixture.editor.querySelector('hr'), direction);
}

test('ArrowUp from an HR enters the last item of the list above', async () => {
    const fixture = await createFixture('<ul><li>first</li><li>last</li></ul><hr><p>after</p>');
    try {
        const navigate = loadHRNavigation(fixture);

        assert.equal(navigate('up'), true);

        assert.equal(fixture.selection.getRangeAt(0).startContainer.data, 'last');
    } finally {
        fixture.restoreGlobals();
    }
});

test('ArrowDown from an HR selects the label of a following code block', async () => {
    const fixture = await createFixture(`<hr>${CODE_BLOCK}`);
    try {
        const navigate = loadHRNavigation(fixture);

        assert.equal(navigate('down'), true);

        assert.equal(selectedNode(fixture), 'SPAN.code-block-language');
    } finally {
        fixture.restoreGlobals();
    }
});

test('ArrowDown from the last HR skips editor-only chrome and opens a paragraph', async () => {
    const fixture = await createFixture(
        '<p>before</p><hr>' +
        '<div class="md-table-insert-line" data-exclude-from-markdown="true" contenteditable="false"></div>'
    );
    try {
        const navigate = loadHRNavigation(fixture);
        const hr = fixture.editor.querySelector('hr');

        assert.equal(navigate('down'), true);

        const paragraph = hr.nextSibling;
        assert.equal(paragraph.tagName, 'P');
        assert.equal(fixture.selection.getRangeAt(0).startContainer === paragraph, true);
    } finally {
        fixture.restoreGlobals();
    }
});

test('content cleanup keeps the code block toolbar intact', async () => {
    const fixture = await createFixture(
        '<pre><div class="code-block-toolbar"><div class="language-suggestions" style="display: none;"></div>' +
        '<span class="code-block-language">js</span></div><code>x</code></pre>' +
        '<p><span style="color: red">pasted</span></p>'
    );
    try {
        const label = fixture.editor.querySelector('.code-block-language');
        const suggestions = fixture.editor.querySelector('.language-suggestions');
        fixture.placeCaret(fixture.editor.querySelector('.code-block-toolbar'), 1);

        fixture.domUtils.cleanupGhostStyles();

        // A label selected for navigation must survive the cleanup that runs
        // before every change notification.
        assert.equal(fixture.editor.querySelector('.code-block-language') === label, true);
        assert.equal(suggestions.getAttribute('style'), 'display: none;');
        assert.equal(fixture.editor.querySelector('p').innerHTML, 'pasted');
    } finally {
        fixture.restoreGlobals();
    }
});

async function createTableExitManager(fixture, calls) {
    const { TableManager } = await tableManagerModulePromise;
    return new TableManager(fixture.editor, fixture.domUtils, null, {
        placeCaretAtBlockLastLineStart: (block) => {
            calls.push(['lastLineStart', block.tagName]);
            return true;
        },
        placeCaretAtCodeBlockLastLineEnd: (pre) => {
            calls.push(['codeLastLineEnd', pre.tagName]);
            return true;
        },
        selectCodeBlockLanguageLabel: (pre) => {
            calls.push(['selectLabel', pre.tagName]);
            return true;
        },
    });
}

const TABLE = '<div class="md-table-wrapper"><table><tbody><tr><td>cell</td></tr></tbody></table></div>';

const NAVIGATION_TABLE =
    '<div class="md-table-wrapper">' +
    '<div class="md-table-edge md-table-edge-left" data-table-edge="left">&nbsp;</div>' +
    '<table><thead><tr><th><br></th><th><br></th></tr></thead>' +
    '<tbody><tr><td><br></td><td><br></td></tr></tbody></table>' +
    '<div class="md-table-edge md-table-edge-right" data-table-edge="right">&nbsp;</div></div>';

async function createTableNavigationManager(fixture) {
    const { TableManager } = await tableManagerModulePromise;
    // Domino does not expose HTMLElement.dataset.
    fixture.editor.querySelectorAll('.md-table-edge').forEach(edge => {
        edge.dataset = { tableEdge: edge.getAttribute('data-table-edge') };
    });
    return new TableManager(fixture.editor, fixture.domUtils, null);
}

test('vertical keys pass through a table left edge without entering its cells', async () => {
    for (const useCtrl of [false, true]) {
        const fixture = await createFixture('<p><br></p>' + NAVIGATION_TABLE + '<p><br></p>');
        try {
            const manager = await createTableNavigationManager(fixture);
            manager._isMac = true;
            const { moveCursorDownFromEmptyBlock } = loadEditorFunctions(fixture, [
                'moveCursorDownFromEmptyBlock',
                'isEffectivelyEmptyBlock',
                'getNextElementSibling',
                'isNavigationExcludedElement',
                'getPreferredFirstTextNodeForElement',
            ], { getSingleImageFromImageOnlyBlock: () => null });
            const above = fixture.editor.firstElementChild;
            const below = fixture.editor.lastElementChild;
            const leftEdge = fixture.editor.querySelector('.md-table-edge-left');
            const originalHTML = fixture.editor.innerHTML;
            const press = (direction) => {
                let prevented = false;
                const event = {
                    key: useCtrl ? (direction === 'down' ? 'n' : 'p') : (direction === 'down' ? 'ArrowDown' : 'ArrowUp'),
                    ctrlKey: useCtrl,
                    preventDefault() { prevented = true; },
                };
                const handled = useCtrl ? manager.handleCtrlNavKeydown(event) : manager.handleArrowKeydown(event);
                assert.equal(handled, true);
                assert.equal(prevented, true);
            };

            fixture.placeCaret(above, 0);
            assert.equal(moveCursorDownFromEmptyBlock(fixture.selection.getRangeAt(0), fixture.selection), true);
            assert.equal(leftEdge.contains(fixture.selection.getRangeAt(0).startContainer), true);

            press('down');
            assert.equal(fixture.selection.getRangeAt(0).startContainer === below, true);
            assert.equal(fixture.selection.getRangeAt(0).startOffset, 0);

            press('up');
            assert.equal(leftEdge.contains(fixture.selection.getRangeAt(0).startContainer), true);
            press('up');
            assert.equal(fixture.selection.getRangeAt(0).startContainer === above, true);
            assert.equal(fixture.editor.innerHTML, originalHTML);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('ArrowUp and Ctrl+P from the right table edge return to the Project board heading', async () => {
    for (const useCtrl of [false, true]) {
        const fixture = await createFixture(
            '<h2>Project board</h2>' + NAVIGATION_TABLE +
            '<blockquote><p>Great documentation starts with a small note. ' +
            'Make it clear, then make it useful.</p></blockquote>'
        );
        try {
            fixture.editor.querySelector('table').innerHTML =
                '<thead><tr><th>Task</th><th>Owner</th><th>Status</th></tr></thead>' +
                '<tbody><tr><td>Explore ideas</td><td>Design</td><td>Done</td></tr>' +
                '<tr><td>Build the prototype</td><td>Engineering</td><td>In progress</td></tr>' +
                '<tr><td>Write the guide</td><td>Documentation</td><td>In review</td></tr>' +
                '<tr><td>Share the release</td><td>Team</td><td>Planned</td></tr></tbody>';
            const manager = await createTableNavigationManager(fixture);
            manager._isMac = true;
            const heading = fixture.editor.querySelector('h2');
            const rightEdge = fixture.editor.querySelector('.md-table-edge-right');
            const originalHTML = fixture.editor.innerHTML;
            fixture.placeCaret(rightEdge.firstChild, rightEdge.firstChild.length);
            let prevented = false;
            const event = {
                key: useCtrl ? 'p' : 'ArrowUp',
                ctrlKey: useCtrl,
                preventDefault() { prevented = true; },
            };

            const handled = useCtrl ? manager.handleCtrlNavKeydown(event) : manager.handleArrowKeydown(event);

            assert.equal(handled, true);
            assert.equal(prevented, true);
            assert.equal(fixture.selection.getRangeAt(0).startContainer, heading.firstChild);
            assert.equal(fixture.selection.getRangeAt(0).startOffset, 0);
            assert.equal(fixture.editor.innerHTML, originalHTML);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('ArrowUp from the right edge of a first table opens a temporary preceding line', async () => {
    const fixture = await createFixture(NAVIGATION_TABLE);
    try {
        const manager = await createTableNavigationManager(fixture);
        const wrapper = fixture.editor.firstElementChild;
        const originalHTML = wrapper.outerHTML;
        const originalCleanedHTML = fixture.domUtils.getCleanedHTML();
        const rightEdge = wrapper.querySelector('.md-table-edge-right');
        fixture.placeCaret(rightEdge.firstChild, rightEdge.firstChild.length);

        assert.equal(manager.handleArrowKeydown({ key: 'ArrowUp', preventDefault() {} }), true);

        const paragraph = wrapper.previousSibling;
        assert.equal(paragraph.tagName, 'P');
        assert.equal(paragraph.getAttribute('data-mdw-code-gap'), 'true');
        assert.ok(paragraph.contains(fixture.selection.getRangeAt(0).startContainer));
        assert.equal(fixture.domUtils.getCleanedHTML(), originalCleanedHTML);
        assert.equal(wrapper.outerHTML, originalHTML);
    } finally {
        fixture.restoreGlobals();
    }
});

test('ArrowDown from the left edge of a final table opens a temporary following line', async () => {
    const fixture = await createFixture(NAVIGATION_TABLE);
    try {
        const manager = await createTableNavigationManager(fixture);
        const wrapper = fixture.editor.firstElementChild;
        const originalCleanedHTML = fixture.domUtils.getCleanedHTML();
        fixture.placeCaret(wrapper.querySelector('.md-table-edge-left').firstChild, 0);

        assert.equal(manager.handleArrowKeydown({ key: 'ArrowDown', preventDefault() {} }), true);

        const paragraph = wrapper.nextSibling;
        assert.equal(paragraph.tagName, 'P');
        assert.equal(paragraph.getAttribute('data-mdw-code-gap'), 'true');
        assert.ok(paragraph.contains(fixture.selection.getRangeAt(0).startContainer));
        assert.equal(fixture.domUtils.getCleanedHTML(), originalCleanedHTML);
    } finally {
        fixture.restoreGlobals();
    }
});

test('ArrowRight and Tab still enter the first cell from a table left edge', async () => {
    const fixture = await createFixture(NAVIGATION_TABLE);
    try {
        const manager = await createTableNavigationManager(fixture);
        const leftEdge = fixture.editor.querySelector('.md-table-edge-left');
        const firstCell = fixture.editor.querySelector('th');
        for (const key of ['ArrowRight', 'Tab']) {
            fixture.placeCaret(leftEdge.firstChild, 0);
            const event = { key, preventDefault() {} };

            assert.equal(key === 'Tab' ? manager.handleTabKeydown(event) : manager.handleArrowKeydown(event), true);

            assert.equal(fixture.selection.getRangeAt(0).startContainer === firstCell, true);
            assert.equal(fixture.selection.getRangeAt(0).startOffset, 0);
        }
    } finally {
        fixture.restoreGlobals();
    }
});

test('leaving a table upward lands where leaving a paragraph does', async () => {
    for (const [above, expected] of [['<p>above</p>', 'lastLineStart'], [CODE_BLOCK, 'codeLastLineEnd']]) {
        const fixture = await createFixture(above + TABLE);
        try {
            const calls = [];
            const manager = await createTableExitManager(fixture, calls);

            manager._moveCursorBeforeWrapper(fixture.editor.querySelector('.md-table-wrapper'), true);

            assert.deepEqual(calls.map(call => call[0]), [expected]);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('leaving a table into a code block selects its label downward and enters the code otherwise', async () => {
    for (const direction of ['down', 'right']) {
        const fixture = await createFixture(TABLE + CODE_BLOCK);
        try {
            const calls = [];
            const manager = await createTableExitManager(fixture, calls);

            manager._moveCursorAfterWrapper(fixture.editor.querySelector('.md-table-wrapper'), direction);

            if (direction === 'down') {
                assert.deepEqual(calls, [['selectLabel', 'PRE']]);
            } else {
                assert.deepEqual(calls, []);
                assert.equal(fixture.selection.getRangeAt(0).startContainer.data, 'mvn liberty:dev\n');
            }
        } finally {
            fixture.restoreGlobals();
        }
    }
});

// Image-only list rows use inline-block to keep their marker on the image
// line. Domino ignores a plain assignment to window.getComputedStyle.
function useBlockImages(listImageDisplay = 'block') {
    Object.defineProperty(window, 'getComputedStyle', {
        configurable: true,
        value: (element) => ({
            display: element.tagName === 'IMG'
                ? (element.closest('li.image-only-list-item') ? listImageDisplay : 'block')
                : 'inline',
            lineHeight: '20px',
            fontSize: '16px',
        }),
    });
}

test('a paragraph with images is split into text and image lines', async () => {
    const fixture = await createFixture(
        '<p>before <img src="a.png"> <a href="https://example.com"><img src="b.png"></a>' +
        '<strong>after</strong> text</p>'
    );
    try {
        useBlockImages();
        const paragraph = fixture.editor.querySelector('p');

        const items = fixture.cursorManager._getImageLineItems(paragraph);

        // The space between the images is not a line of its own.
        assert.deepEqual(
            items.map(item => item.image ? `image:${item.nodes[0].tagName}` : `text:${item.nodes.length}`),
            ['text:1', 'image:IMG', 'image:A', 'text:2']
        );
    } finally {
        fixture.restoreGlobals();
    }
});

test('image-only list rows remain image lines with inline-block marker layout', async () => {
    for (const imageHtml of ['<img src="a.png">', '<a href="a.png"><img src="a.png"></a>']) {
        for (const direction of ['up', 'down']) {
            const fixture = await createFixture(`<p>outside</p><ul><li class="image-only-list-item">${imageHtml}</li></ul>`);
            try {
                useBlockImages('inline-block');
                const item = fixture.editor.querySelector('li');
                const original = item.innerHTML;
                fixture.placeCaret(fixture.editor.querySelector('p').firstChild, 0);

                assert.equal(fixture.cursorManager._placeCursorInListItemAtX(item, 0, direction, fixture.selection), true);

                const range = fixture.selection.getRangeAt(0);
                assert.equal(range.startContainer === item, true);
                assert.equal(range.startOffset, 0);
                assert.equal(item.innerHTML, original, 'entering an image row must not create an empty-text caret row');
                const lines = fixture.cursorManager._getImageLineItems(item);
                assert.equal(lines.length, 1);
                assert.equal(lines[0].image === item.querySelector('img'), true);
            } finally {
                fixture.restoreGlobals();
            }
        }
    }
});

test('inline images in ordinary text and in a child item do not inherit image-row navigation', async () => {
    const fixture = await createFixture('<p>text<img src="inline.png"></p>' +
        '<ul><li class="image-only-list-item"><img src="parent.png"><ul><li>child<img src="child.png"></li></ul></li></ul>');
    try {
        Object.defineProperty(window, 'getComputedStyle', {
            configurable: true,
            value: () => ({ display: 'inline-block', lineHeight: '20px', fontSize: '16px' }),
        });
        const images = fixture.editor.querySelectorAll('img');
        assert.equal(fixture.cursorManager._isBlockImage(images[0]), false);
        assert.equal(fixture.cursorManager._isBlockImage(images[1]), true);
        assert.equal(fixture.cursorManager._isBlockImage(images[2]), false);
    } finally {
        fixture.restoreGlobals();
    }
});

test('ArrowUp from a child list item enters the image line of its parent', async () => {
    for (const imageHtml of ['<img src="a.png">', '<p><img src="a.png"></p>', '<a href="a.png"><img src="a.png"></a>']) {
        for (const childContent of ['child', '<br>', '&nbsp;']) {
            const fixture = await createFixture(`<ul><li class="image-only-list-item">${imageHtml}<ul><li data-preserve-empty="true">${childContent}</li></ul></li></ul>`);
            try {
                useBlockImages('inline-block');
                const parent = fixture.editor.querySelector('li');
                const child = parent.querySelector('li');
                const image = parent.querySelector('img');
                const original = parent.innerHTML;
                fixture.placeCaret(child.firstChild.nodeType === 3 ? child.firstChild : child, 0);

                fixture.cursorManager.moveCursorUp(() => {});

                const range = fixture.selection.getRangeAt(0);
                const anchor = fixture.cursorManager._getImageCaretAnchorNode(image);
                assert.equal(range.startContainer === anchor.parentElement, true, `${imageHtml}: ${childContent}`);
                assert.equal(range.startOffset, childIndex(anchor));
                assert.equal(parent.innerHTML, original);
            } finally {
                fixture.restoreGlobals();
            }
        }
    }
});

test('ArrowUp and ArrowDown stop at each of two images in one paragraph', async () => {
    const fixture = await createFixture('<p><img src="a.png"> <img src="b.png"></p>');
    try {
        useBlockImages();
        const paragraph = fixture.editor.querySelector('p');
        fixture.placeCaret(paragraph, 0);

        assert.equal(fixture.cursorManager._moveVerticallyAcrossBlockImages(fixture.selection, 'down'), true);
        let range = fixture.selection.getRangeAt(0);
        assert.equal(range.startContainer === paragraph, true);
        assert.equal(range.startOffset, 2);

        assert.equal(fixture.cursorManager._moveVerticallyAcrossBlockImages(fixture.selection, 'up'), true);
        range = fixture.selection.getRangeAt(0);
        assert.equal(range.startOffset, 0);

        // Leaving the paragraph is left to the block navigation.
        assert.equal(fixture.cursorManager._moveVerticallyAcrossBlockImages(fixture.selection, 'up'), false);
    } finally {
        fixture.restoreGlobals();
    }
});

test('the start of text right after an image is the image right edge', async () => {
    // editor.js puts the right-edge caret there when text follows the image.
    // ArrowRight must then leave the edge instead of stepping to <p>@1 first.
    for (const html of ['<p><img src="a.png"> caption</p>', '<p><a href="https://example.com"><img src="a.png"></a> caption</p>']) {
        const fixture = await createFixture(html);
        try {
            const image = fixture.editor.querySelector('img');
            const caption = fixture.editor.querySelector('p').lastChild;
            const manager = fixture.cursorManager;

            fixture.placeCaret(caption, 0);
            assert.equal(manager._isCollapsedRangeAtNodeBoundary(fixture.selection.getRangeAt(0), image, 'after'), true, html);

            fixture.placeCaret(caption, 1);
            assert.equal(manager._isCollapsedRangeAtNodeBoundary(fixture.selection.getRangeAt(0), image, 'after'), false, html);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('entering a block from above stops at an image on its first line', async () => {
    const fixture = await createFixture('<hr><ul><li><img src="a.png"> caption</li></ul>');
    try {
        useBlockImages();
        const navigate = loadHRNavigation(fixture);
        const item = fixture.editor.querySelector('li');

        assert.equal(navigate('down'), true);

        const range = fixture.selection.getRangeAt(0);
        assert.equal(range.startContainer === item, true);
        assert.equal(range.startOffset, 0);
    } finally {
        fixture.restoreGlobals();
    }
});

function loadCodeBlockDownNavigation(fixture) {
    return loadEditorFunctions(fixture, [
        'exitEmptyCodeBlockDownFromPre',
        'getNextNavigableNodeAfter',
        'getNextNavigableSibling',
        'isNavigationExcludedElement',
        'isEffectivelyEmptyBlock',
        'placeCaretInEmptyParagraph',
        'placeCollapsedCaret',
        'getCodeBlockNavigationContext',
        'getFollowingEmptyParagraphAfterCodeBlock',
        'isCodeBlockDownExitPosition',
        'getCodeBlockLastNavigableLineIndex',
        'isCodeNavigationWhitespace',
        'moveCodeBlockDownToFollowingEmptyParagraph',
    ], {
        getSelectedCodeBlockLanguageLabel: () => null,
        getCodeBlockCursorOffset: (code, range) => fixture.cursorManager.getCodeBlockCursorOffset(code, range),
        getPreferredFirstTextNodeForElement: element => fixture.domUtils.getFirstTextNode(element),
        selectCodeBlockLanguageLabel: () => true,
    });
}

const SIMPLE_CODE = '<pre><code>one\ntwo\n</code></pre>';
const SIMPLE_CALLOUT = '<div data-mdw-callout="true"><div class="mdw-callout-title" contenteditable="false">NOTE</div>' +
    '<div class="mdw-callout-content"><p>Body</p></div></div>';
const READ_ONLY = '<pre class="mdw-opaque-source" contenteditable="false"><code>&lt;div&gt;HTML&lt;/div&gt;</code></pre>';

test('ArrowUp, Ctrl+P and the host Up command open the same body gap from the first footnote', async () => {
    for (const route of ['arrow', 'ctrl', 'command']) {
        for (const body of [SIMPLE_CODE, '<blockquote>' + SIMPLE_CODE + '</blockquote>', '<ul><li>' + SIMPLE_CODE + '</li></ul>',
            SIMPLE_CALLOUT, '<blockquote>' + SIMPLE_CALLOUT + '</blockquote>', '<ul><li>' + SIMPLE_CALLOUT + '</li></ul>',
            '<blockquote>' + SIMPLE_CALLOUT.replace('<p>Body</p>', SIMPLE_CODE + '<p>Body</p>') + '</blockquote>']) {
            const fixture = await createFixture(body + editableNote('<p>Note</p>'));
            try {
                const navigation = loadCheckboxNavigation(fixture);
                const block = fixture.editor.querySelector('pre, [data-mdw-callout]');
                const definition = fixture.editor.querySelector('[data-mdw-footnote-definition]');
                const noteText = definition.querySelector('p').firstChild;
                const original = fixture.domUtils.getCleanedHTML();
                const pressUp = () => {
                    fixture.placeCaret(noteText, 0);
                    if (route === 'command') {
                        navigation.command('up', navigation.backward);
                    } else {
                        const event = new window.Event('keydown', { bubbles: true, cancelable: true });
                        Object.assign(event, route === 'arrow' ? { key: 'ArrowUp' } : { key: 'p', ctrlKey: true });
                        fixture.editor.dispatchEvent(event);
                        assert.equal(event.defaultPrevented, true);
                    }
                };
                navigation.listen(event => navigation.arrow(event) || navigation.backward(event));
                pressUp();
                const gap = fixture.editor.querySelector('[data-mdw-code-gap]');
                assert.ok(gap, route);
                assert.equal(gap.parentElement, fixture.editor);
                assert.equal(gap.nextElementSibling, definition);
                assert.ok(gap.contains(fixture.selection.getRangeAt(0).startContainer));
                assert.equal(fixture.domUtils.getCleanedHTML(), original);

                pressUp();
                assert.equal(fixture.editor.querySelector('[data-mdw-code-gap]'), gap, 'Up reuses the empty body line');
                assert.equal(fixture.editor.querySelectorAll('[data-mdw-code-gap]').length, 1);
                fixture.placeCaret(block.querySelector('code, p').firstChild, 0);
                fixture.codeBlockGapManager.reconcile(fixture.selection);
                assert.equal(gap.parentNode, null, 'leaving without typing removes the gap');
                assert.equal(fixture.domUtils.getCleanedHTML(), original);

                pressUp();
                const paragraph = fixture.editor.querySelector('[data-mdw-code-gap]');
                paragraph.firstChild.textContent += 'New body text';
                fixture.codeBlockGapManager.reconcile(fixture.selection);
                assert.equal(paragraph.hasAttribute('data-mdw-code-gap'), false);
                assert.equal(paragraph.nextElementSibling, definition);
                assert.equal(noteText.textContent, 'Note');
            } finally {
                fixture.restoreGlobals();
            }
        }
    }
});

test('upward footnote exit applies only to its first visual line and preserves selections and modified arrows', async () => {
    const fixture = await createFixture(SIMPLE_CODE + editableNote('<p>First wrapped text</p><p>Later paragraph</p>'));
    try {
        const navigation = loadCheckboxNavigation(fixture);
        const [first, later] = Array.from(fixture.editor.querySelectorAll('.mdw-footnote-content p'));
        fixture.cursorManager._getVisualCaretRectForRange = range => {
            const top = range.startContainer === first.firstChild && range.startOffset < 6 ? 100 : 120;
            return { top, bottom: top + 20, height: 20 };
        };
        for (const [node, offset, keys, selected] of [
            [first.firstChild, 8, { key: 'ArrowUp' }, false],
            [later.firstChild, 0, { key: 'ArrowUp' }, false],
            [first.firstChild, 0, { key: 'ArrowUp', shiftKey: true }, false],
            [first.firstChild, 0, { key: 'ArrowUp', altKey: true }, false],
            [first.firstChild, 0, { key: 'ArrowUp', metaKey: true }, false],
            [first.firstChild, 0, { key: 'ArrowUp' }, true],
        ]) {
            const range = fixture.placeCaret(node, offset);
            if (selected) range.setEnd(node, offset + 3);
            assert.equal(navigation.arrow({ ...keys, preventDefault() {}, stopPropagation() {} }), false);
            assert.ok(!fixture.editor.querySelector('[data-mdw-code-gap]'));
            assert.equal(fixture.selection.getRangeAt(0), range);
        }
        fixture.placeCaret(first.firstChild, 3);
        assert.equal(navigation.arrow({ key: 'ArrowUp', preventDefault() {}, stopPropagation() {} }), true);
        assert.ok(fixture.editor.querySelector('[data-mdw-code-gap]'));
    } finally {
        fixture.restoreGlobals();
    }
});

test('upward footnote exit requires code at the end of the preceding body and never splits notes', async () => {
    for (const [html, selector] of [
        ['<p>Body</p>' + editableNote('<p>Note</p>'), '.mdw-footnote-content p'],
        [SIMPLE_CODE + '<p><br></p>' + editableNote('<p>Note</p>'), '.mdw-footnote-content p'],
        ['<blockquote>' + SIMPLE_CODE + '<p>Body after code</p></blockquote>' + editableNote('<p>Note</p>'), '.mdw-footnote-content p'],
        [SIMPLE_CODE + editableNote('<p>First</p>') + '<div data-mdw-footnote-definition="b"><div class="mdw-footnote-content"><p>Second</p></div></div>', '[data-mdw-footnote-definition="b"] p'],
        [SIMPLE_CODE + editableNote(editableNote('<p>Nested</p>')), '.mdw-footnote-content .mdw-footnote-content p'],
        [SIMPLE_CODE + editableNote(SIMPLE_CODE), '.mdw-footnote-content code'],
    ]) {
        const fixture = await createFixture(html);
        try {
            fixture.placeCaret(fixture.editor.querySelector(selector).firstChild, 0);
            assert.equal(fixture.codeBlockGapManager.moveUpFromFootnote(fixture.selection, () => true), false);
            assert.ok(!fixture.editor.querySelector('[data-mdw-code-gap]'));
        } finally {
            fixture.restoreGlobals();
        }
    }
});

// Check both entry points: editor.js's primary exit and CursorManager's fallback.
for (const route of ['editor', 'cursor']) {
    test(`${route}: document edges, footnotes, code/code, code/callout and read-only boundaries get temporary paragraphs`, async () => {
        const cases = [
            [SIMPLE_CODE, true],
            [SIMPLE_CODE + SIMPLE_CODE, true],
            [SIMPLE_CODE + SIMPLE_CALLOUT, true],
            [SIMPLE_CODE + READ_ONLY, true],
            [SIMPLE_CODE + READ_ONLY + '<p><br></p>', true],
            [SIMPLE_CODE + editableNote('<p>Note</p>'), true],
            ['<blockquote>' + SIMPLE_CODE + '</blockquote>' + editableNote('<p>Note</p>'), true],
            [SIMPLE_CODE + '<p>after</p>', false],
            [SIMPLE_CODE + '<h2>after</h2>', false],
            [SIMPLE_CODE + '<hr>', false],
            [SIMPLE_CODE + '<p><img src="image.png"></p>', false],
            [SIMPLE_CODE + '<div class="md-table-wrapper"><table><tr><td>after</td></tr></table></div>', false],
            [SIMPLE_CODE + '<p><br></p>' + SIMPLE_CODE, false],
            [SIMPLE_CODE + 'unwrapped text', false],
            ['<blockquote>' + SIMPLE_CODE + '</blockquote><p>after</p>', false],
            [editableNote(SIMPLE_CODE) + '<div data-mdw-footnote-definition="b"><p>Other note</p></div>', false],
            [editableNote(SIMPLE_CODE + editableNote('<p>Nested note</p>')), false],
        ];
        for (const [html, expectedGap] of cases) {
            const fixture = await createFixture(html);
            try {
                const pre = fixture.editor.querySelector('pre');
                const original = fixture.domUtils.getCleanedHTML();
                const paragraphCount = fixture.editor.querySelectorAll('p').length;
                fixture.placeCaret(pre.querySelector('code').firstChild, 5);
                if (route === 'editor') {
                    const nav = loadCodeBlockDownNavigation(fixture);
                    nav.moveCodeBlockDownToFollowingEmptyParagraph(fixture.selection.getRangeAt(0), fixture.selection) ||
                        nav.exitEmptyCodeBlockDownFromPre(pre, fixture.selection, true, true);
                } else {
                    fixture.cursorManager.moveCursorDown(() => assert.fail('caret navigation must not notify a document edit'));
                }
                const gap = fixture.editor.querySelector('[data-mdw-code-gap="true"]');
                assert.equal(!!gap, expectedGap, html);
                assert.equal(fixture.editor.querySelectorAll('p').length, paragraphCount + Number(expectedGap), html);
                if (gap) {
                    assert.ok(gap.contains(fixture.selection.getRangeAt(0).startContainer));
                    assert.equal(fixture.domUtils.getCleanedHTML(), original, 'saving while in a gap preserves the original content');
                    fixture.placeCaret(pre.querySelector('code').firstChild, 0);
                    fixture.codeBlockGapManager.reconcile(fixture.selection);
                    assert.ok(!fixture.editor.querySelector('[data-mdw-code-gap]'));
                    assert.equal(fixture.domUtils.getCleanedHTML(), original);
                }
            } finally {
                fixture.restoreGlobals();
            }
        }
    });

    test(`${route}: text entered below the last body code block stays before the footnotes`, async () => {
        for (const code of [SIMPLE_CODE, '<blockquote>' + SIMPLE_CODE + '</blockquote>']) {
            const fixture = await createFixture(code + editableNote('<p>Note</p>'));
            try {
                const pre = fixture.editor.querySelector('pre');
                const definition = fixture.editor.querySelector('[data-mdw-footnote-definition]');
                const original = fixture.domUtils.getCleanedHTML();
                const moveDown = () => {
                    fixture.placeCaret(pre.querySelector('code').firstChild, 5);
                    if (route === 'editor') {
                        const nav = loadCodeBlockDownNavigation(fixture);
                        nav.moveCodeBlockDownToFollowingEmptyParagraph(fixture.selection.getRangeAt(0), fixture.selection) ||
                            nav.exitEmptyCodeBlockDownFromPre(pre, fixture.selection, true, true);
                    } else {
                        fixture.cursorManager.moveCursorDown(() => assert.fail('opening the line is not a document edit'));
                    }
                };
                moveDown();
                const untouchedGap = fixture.editor.querySelector('[data-mdw-code-gap]');
                assert.ok(untouchedGap, 'Down opens a body paragraph before the footnotes');
                assert.equal(untouchedGap.parentElement, fixture.editor);
                assert.equal(untouchedGap.nextElementSibling, definition);
                assert.ok(untouchedGap.contains(fixture.selection.getRangeAt(0).startContainer));
                assert.equal(fixture.domUtils.getCleanedHTML(), original);
                fixture.placeCaret(pre.querySelector('code').firstChild, 0);
                fixture.codeBlockGapManager.reconcile(fixture.selection);
                assert.equal(untouchedGap.parentNode, null, 'leaving without typing removes the temporary line');

                moveDown();
                const paragraph = fixture.editor.querySelector('[data-mdw-code-gap]');
                paragraph.firstChild.textContent += 'New body text';
                fixture.codeBlockGapManager.reconcile(fixture.selection);
                fixture.footnoteManager.refresh();
                assert.equal(paragraph.hasAttribute('data-mdw-code-gap'), false);
                assert.equal(paragraph.parentElement, fixture.editor);
                assert.equal(paragraph.nextElementSibling, definition);
                assert.equal(definition.querySelector('.mdw-footnote-content').textContent, 'Note');
                const cleaned = fixture.domUtils.getCleanedHTML();
                assert.ok(cleaned.indexOf('New body text') < cleaned.indexOf('data-mdw-footnote-definition'));
            } finally {
                fixture.restoreGlobals();
            }
        }
    });
}

test('a gap before a code block exists only at the document start or next to code, callouts or read-only content', async () => {
    for (const [before, expectedGap] of [
        ['', true], [SIMPLE_CODE, true], [SIMPLE_CALLOUT, true], [READ_ONLY, true],
        ['<p>before</p>', false], ['<p><br></p>', false], ['<hr>', false],
        ['<blockquote><p>before</p></blockquote>', false],
    ]) {
        const fixture = await createFixture(before + CODE_BLOCK);
        try {
            const pre = fixture.editor.lastElementChild;
            const original = fixture.domUtils.getCleanedHTML();
            fixture.placeCaret(pre.querySelector('code').firstChild, 0);
            // Language-label navigation uses a non-collapsed label selection.
            const range = fixture.selection.getRangeAt(0);
            range.selectNode(pre.querySelector('.code-block-language'));
            assert.equal(loadLabelNavigation(fixture).up(), true);
            const gap = fixture.editor.querySelector('[data-mdw-code-gap="true"]');
            assert.equal(!!gap, expectedGap, before);
            if (gap) {
                assert.equal(gap.nextElementSibling, pre);
                assert.ok(gap.contains(fixture.selection.getRangeAt(0).startContainer));
                assert.equal(fixture.domUtils.getCleanedHTML(), original);
            }
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('UI after a code block is ignored, but read-only content is a real boundary', async () => {
    const fixture = await createFixture(SIMPLE_CODE + '<div data-exclude-from-markdown="true">UI</div>' + READ_ONLY + '<p>after</p>');
    try {
        const pre = fixture.editor.querySelector('pre');
        fixture.placeCaret(pre.querySelector('code').firstChild, 5);
        loadCodeBlockDownNavigation(fixture).exitEmptyCodeBlockDownFromPre(pre, fixture.selection, true, true);
        const gap = fixture.editor.querySelector('[data-mdw-code-gap]');
        assert.ok(gap);
        assert.equal(gap.previousElementSibling, pre);
        assert.equal(fixture.editor.querySelectorAll('p').length, 2);
    } finally {
        fixture.restoreGlobals();
    }
});

test('the same code/code gap is reused from either direction and existing empty paragraphs survive leaving', async () => {
    const fixture = await createFixture(SIMPLE_CODE + SIMPLE_CODE + '<p><br></p>');
    try {
        const [first, second] = Array.from(fixture.editor.querySelectorAll('pre'));
        const permanentEmpty = fixture.editor.lastElementChild;
        fixture.placeCaret(first.querySelector('code').firstChild, 5);
        assert.equal(fixture.codeBlockGapManager.moveToGap(first, 'down', fixture.selection), true);
        const gap = fixture.editor.querySelector('[data-mdw-code-gap]');
        fixture.placeCaret(second.querySelector('code').firstChild, 0);
        assert.equal(fixture.codeBlockGapManager.moveToGap(second, 'up', fixture.selection), true);
        assert.equal(fixture.editor.querySelectorAll('[data-mdw-code-gap]').length, 1);
        assert.ok(gap.contains(fixture.selection.getRangeAt(0).startContainer));
        fixture.placeCaret(permanentEmpty, 0);
        fixture.codeBlockGapManager.reconcile(fixture.selection);
        assert.equal(gap.parentNode, null);
        assert.equal(permanentEmpty.parentNode, fixture.editor);
    } finally {
        fixture.restoreGlobals();
    }
});

test('typed text, whitespace and rich content promote a gap to a permanent paragraph', async () => {
    for (const content of ['hello', ' ', '<img src="image.png">']) {
        const fixture = await createFixture(SIMPLE_CODE);
        try {
            const pre = fixture.editor.querySelector('pre');
            fixture.placeCaret(pre.querySelector('code').firstChild, 5);
            fixture.codeBlockGapManager.moveToGap(pre, 'down', fixture.selection);
            const gap = fixture.editor.querySelector('[data-mdw-code-gap]');
            gap.innerHTML = content;
            // Serialization must retain input even before input/IME callbacks run.
            assert.ok(fixture.domUtils.getCleanedHTML().includes(content));
            fixture.placeCaret(gap, 0);
            fixture.codeBlockGapManager.reconcile(fixture.selection);
            assert.equal(gap.hasAttribute('data-mdw-code-gap'), false);
            fixture.placeCaret(pre.querySelector('code').firstChild, 0);
            fixture.codeBlockGapManager.reconcile(fixture.selection);
            assert.ok(gap.parentNode);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('IME keeps the temporary caret DOM intact until composition finishes', async () => {
    const fixture = await createFixture(SIMPLE_CODE);
    try {
        const pre = fixture.editor.querySelector('pre');
        fixture.placeCaret(pre.querySelector('code').firstChild, 5);
        fixture.codeBlockGapManager.moveToGap(pre, 'down', fixture.selection);
        const gap = fixture.editor.querySelector('[data-mdw-code-gap]');
        fixture.codeBlockGapManager.reconcile(null, true);
        assert.ok(gap.parentNode);
        gap.firstChild.textContent += '日本語';
        fixture.codeBlockGapManager.reconcile(fixture.selection, true);
        assert.equal(gap.getAttribute('data-mdw-code-gap'), 'true');
        fixture.codeBlockGapManager.reconcile(fixture.selection);
        assert.equal(gap.hasAttribute('data-mdw-code-gap'), false);
        assert.ok(fixture.domUtils.getCleanedHTML().includes('日本語'));
    } finally {
        fixture.restoreGlobals();
    }
});

test('intentional Enter commits an empty gap while an untouched gap disappears on loss of selection', async () => {
    const fixture = await createFixture(SIMPLE_CODE);
    try {
        const pre = fixture.editor.querySelector('pre');
        fixture.placeCaret(pre.querySelector('code').firstChild, 5);
        fixture.codeBlockGapManager.moveToGap(pre, 'down', fixture.selection);
        const gap = fixture.editor.querySelector('[data-mdw-code-gap]');
        fixture.codeBlockGapManager.commitAtSelection(fixture.selection);
        fixture.placeCaret(pre.querySelector('code').firstChild, 0);
        fixture.codeBlockGapManager.reconcile(fixture.selection);
        assert.ok(gap.parentNode);
        assert.equal(gap.hasAttribute('data-mdw-code-gap'), false);
        gap.remove();
        fixture.codeBlockGapManager.moveToGap(pre, 'down', fixture.selection);
        fixture.codeBlockGapManager.reconcile(null);
        assert.ok(!fixture.editor.querySelector('p'));
    } finally {
        fixture.restoreGlobals();
    }
});

test('table navigation defers code-block vertical movement instead of creating a permanent table exit line', async () => {
    const fixture = await createFixture('<blockquote><div class="md-table-wrapper"><table><tbody><tr><td>' + SIMPLE_CODE + '</td></tr></tbody></table></div></blockquote><p>after</p>');
    try {
        const { TableManager } = await tableManagerModulePromise;
        const manager = new TableManager(fixture.editor, fixture.domUtils, null, {});
        const pre = fixture.editor.querySelector('pre');
        fixture.placeCaret(pre.querySelector('code').firstChild, 5);
        assert.equal(manager.handleArrowKeydown({ key: 'ArrowDown', preventDefault() {} }), false);
        loadCodeBlockDownNavigation(fixture).exitEmptyCodeBlockDownFromPre(pre, fixture.selection, true, true);
        assert.equal(fixture.editor.querySelectorAll('p').length, 1);
        assert.ok(!fixture.editor.querySelector('[data-mdw-code-gap]'));
    } finally {
        fixture.restoreGlobals();
    }
});

test('temporary gaps do not add Undo steps or clear Redo, while input is undoable and redoable', async () => {
    const fixture = await createFixture(SIMPLE_CODE);
    const { StateManager } = await importModule('media/modules/StateManager.js');
    const history = new StateManager(fixture.editor, {}, {
        getComparableHtml: () => fixture.domUtils.getCleanedHTML({ historyComparable: true }),
    });
    // This test checks the history snapshots; UI focus restoration is asynchronous
    // in production and tested separately in state-manager.test.js.
    history.finishHistoryRestore = () => {};
    try {
        let pre = fixture.editor.querySelector('pre');
        fixture.placeCaret(pre.querySelector('code').firstChild, 5);
        const original = fixture.domUtils.getCleanedHTML();
        history.saveState();
        fixture.codeBlockGapManager.moveToGap(pre, 'down', fixture.selection);
        history.saveState();
        assert.equal(history.undoStack.length, 1, 'opening the gap is not an edit');
        const gap = fixture.editor.querySelector('[data-mdw-code-gap]');
        gap.firstChild.textContent += 'written';
        fixture.codeBlockGapManager.reconcile(fixture.selection);
        history.commitStateAfterChange({ preferLiveSelection: true });
        assert.equal(history.undoStack.length, 2);
        assert.equal(history.performUndo(), true);
        assert.equal(fixture.domUtils.getCleanedHTML(), original);
        assert.equal(history.redoStack.length, 1);
        pre = fixture.editor.querySelector('pre');
        fixture.placeCaret(pre.querySelector('code').firstChild, 5);
        fixture.codeBlockGapManager.moveToGap(pre, 'down', fixture.selection);
        history.saveState();
        assert.equal(history.redoStack.length, 1, 'opening a gap after Undo preserves Redo');
        assert.equal(history.performRedo(), true);
        assert.ok(fixture.domUtils.getCleanedHTML().includes('written'));
        assert.ok(!fixture.editor.querySelector('[data-mdw-code-gap]'));
    } finally {
        history.clearHistory();
        fixture.restoreGlobals();
    }
});

test('ArrowDown from a whole selected image reaches the following line in one step', async () => {
    const imageForms = [
        '<img src="image.png">',
        '<a href="image.png"><img src="image.png"></a>',
        '<p><img src="image.png"></p>',
    ];
    for (const imageHtml of imageForms) {
        for (const childContent of [null, 'child', '<br>', '&nbsp;']) {
            const html = childContent === null
                ? `<div>${imageHtml}</div><p id="target">below</p>`
                : `<ul><li>${imageHtml}<ul><li id="target">${childContent}</li></ul></li></ul><p>outside</p>`;
            const fixture = await createFixture(html);
            try {
                const image = fixture.editor.querySelector('img');
                const target = fixture.editor.querySelector('#target');
                const range = document.createRange();
                const anchor = image.parentElement.tagName === 'A' ? image.parentElement : image;
                range.selectNode(anchor);
                fixture.selection.addRange(range);

                fixture.cursorManager.moveCursorDown(() => {});

                const after = fixture.selection.getRangeAt(0);
                assert.ok(target.contains(after.startContainer), `${imageHtml}: ${childContent}`);
                assert.equal(after.collapsed, true);
                assert.ok(fixture.editor.contains(image));
                assert.equal(fixture.editor.querySelectorAll('img').length, 1);
            } finally {
                fixture.restoreGlobals();
            }
        }
    }
});

test('ArrowUp from a whole selected image reaches the preceding row in one step', async () => {
    const imageForms = [
        ['img', '<img src="image.png">'],
        ['a', '<a href="image.png"><img src="image.png"></a>'],
        ['p', '<p><img src="image.png"></p>'],
    ];
    const layouts = [
        ['paragraph', image => `<p id="target">above</p><div>${image}</div>`],
        ['empty row', image => `<p>earlier</p><p id="target"><br></p><div>${image}</div>`],
        ['list sibling', image => `<ul><li id="target">above</li><li class="image-only-list-item">${image}</li></ul>`],
        ['deepest previous item', image => `<ul><li>parent<ul><li id="target">above</li></ul></li><li class="image-only-list-item">${image}</li></ul>`],
        ['parent item', image => `<ul><li><span id="target">above</span><ul><li class="image-only-list-item">${image}</li></ul></li></ul>`],
    ];
    for (const [selector, imageHtml] of imageForms) {
        for (const [name, layout] of layouts) {
            const fixture = await createFixture(layout(imageHtml));
            try {
                useBlockImages('inline-block');
                const image = fixture.editor.querySelector('img');
                const target = fixture.editor.querySelector('#target');
                const original = fixture.editor.innerHTML;
                const notifications = [];
                const range = document.createRange();
                range.selectNode(selector === 'img' ? image : image.closest(selector));
                fixture.selection.addRange(range);

                fixture.cursorManager.moveCursorUp(() => notifications.push('change'));

                const after = fixture.selection.getRangeAt(0);
                assert.ok(target.contains(after.startContainer), `${selector}: ${name}`);
                assert.equal(after.collapsed, true);
                assert.equal(fixture.editor.innerHTML, original);
                assert.deepEqual(notifications, [], 'moving to an existing row does not edit the document');
            } finally {
                fixture.restoreGlobals();
            }
        }
    }
});

test('ArrowUp from a selected image stops at the preceding image in the same paragraph', async () => {
    for (const imageHtml of ['<img id="selected" src="b.png">', '<a id="selected" href="b.png"><img src="b.png"></a>']) {
        const fixture = await createFixture(`<p><img id="target" src="a.png"> ${imageHtml}</p>`);
        try {
            useBlockImages();
            const paragraph = fixture.editor.querySelector('p');
            const target = fixture.editor.querySelector('#target');
            const original = fixture.editor.innerHTML;
            const notifications = [];
            const range = document.createRange();
            range.selectNode(fixture.editor.querySelector('#selected'));
            fixture.selection.addRange(range);

            fixture.cursorManager.moveCursorUp(() => notifications.push('change'));

            const after = fixture.selection.getRangeAt(0);
            assert.equal(after.startContainer, paragraph);
            assert.equal(after.startOffset, childIndex(target));
            assert.equal(after.collapsed, true);
            assert.equal(fixture.editor.innerHTML, original);
            assert.deepEqual(notifications, []);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('ArrowUp from a selected block image reaches the text line in its paragraph', async () => {
    const fixture = await createFixture('<p>above<img src="image.png"></p>');
    try {
        useBlockImages();
        const paragraph = fixture.editor.querySelector('p');
        const text = paragraph.firstChild;
        const original = fixture.editor.innerHTML;
        const notifications = [];
        // Supply character geometry for the text row; the selection and image
        // navigation use the real CursorManager methods.
        document.createRange = () => {
            const range = new TestRange();
            range.getBoundingClientRect = function () {
                const left = this.startContainer === text ? this.startOffset * 8 : 0;
                const width = this.startContainer === text
                    ? Math.max(0, this.endOffset - this.startOffset) * 8
                    : text.textContent.length * 8;
                return { left, right: left + width, top: 10, bottom: 30, width, height: 20, x: left, y: 10 };
            };
            range.getClientRects = () => [range.getBoundingClientRect()];
            return range;
        };
        const range = document.createRange();
        range.selectNode(paragraph.querySelector('img'));
        fixture.selection.addRange(range);

        fixture.cursorManager.moveCursorUp(() => notifications.push('change'));

        const after = fixture.selection.getRangeAt(0);
        assert.equal(after.startContainer, text);
        assert.equal(after.startOffset, 0);
        assert.equal(after.collapsed, true);
        assert.equal(fixture.editor.innerHTML, original);
        assert.deepEqual(notifications, []);
    } finally {
        fixture.restoreGlobals();
    }
});

function loadCodeVerticalNavigation(fixture) {
    return loadEditorFunctions(fixture, [
        'handleCodeBlockArrowUp', 'handleCodeBlockArrowDown',
        'exitEmptyCodeBlockDownFromPre', 'exitCodeBlockDownByLogicalLine',
        'getNextNavigableNodeAfter', 'getNextNavigableSibling',
        'isNavigationExcludedElement', 'isEffectivelyEmptyBlock',
        'placeCaretInEmptyParagraph', 'placeCollapsedCaret',
        'getCodeBlockNavigationContext', 'getFollowingEmptyParagraphAfterCodeBlock',
        'isCodeBlockDownExitPosition', 'getCodeBlockLastNavigableLineIndex',
        'isCodeNavigationWhitespace', 'moveCodeBlockDownToFollowingEmptyParagraph',
    ], {
        getSelectedCodeBlockLanguageLabel: () => null,
        getCodeBlockCursorOffset: (code, range) => fixture.cursorManager.getCodeBlockCursorOffset(code, range),
        getPreferredFirstTextNodeForElement: element => fixture.domUtils.getFirstTextNode(element),
        selectCodeBlockLanguageLabel: pre => fixture.cursorManager._selectCodeBlockLanguageLabel(pre, fixture.selection),
        deferCaretPlacement: () => assert.fail('moving within code must not schedule an exit'),
    });
}

function codeCaretPosition(fixture, code) {
    const range = fixture.selection.getRangeAt(0);
    assert.ok(code.contains(range.startContainer), 'the caret stays in the code');
    const { currentLineIndex, column } = fixture.cursorManager.getCodeBlockLineInfo(
        fixture.cursorManager.getCodeBlockText(code),
        fixture.cursorManager.getCodeBlockCursorOffset(code, range)
    );
    return [currentLineIndex, column];
}

test('logical code line boundaries use the current line at element and text offsets', async () => {
    const fixture = await createFixture('<pre><code>first<br><span>second\nthird</span>\n</code></pre>');
    try {
        const code = fixture.editor.querySelector('code');
        const span = code.querySelector('span');
        for (const [node, offset, line, length] of [
            [code, 0, 0, 5], [span, 0, 1, 6], [span.firstChild, 7, 2, 5],
        ]) {
            fixture.placeCaret(node, offset);
            fixture.cursorManager.moveCursorToLineStart();
            assert.deepEqual(codeCaretPosition(fixture, code), [line, 0]);
            fixture.placeCaret(node, offset);
            fixture.cursorManager.moveCursorToLineEnd();
            assert.deepEqual(codeCaretPosition(fixture, code), [line, length]);
        }
    } finally {
        fixture.restoreGlobals();
    }
});

test('vertical code navigation visits whitespace-only lines without changing the document', async () => {
    for (const text of ['\n\n\n', '  \n  \n  \n']) {
        for (const route of ['editor', 'cursor manager']) {
            for (const suffix of ['<p><br></p>', '']) {
                const fixture = await createFixture('<p>before</p><pre>' +
                    '<div class="code-block-toolbar"><span class="code-block-language">plaintext</span></div>' +
                    `<code>${text}</code></pre>${suffix}`);
                try {
                    const code = fixture.editor.querySelector('code');
                    const original = fixture.domUtils.getCleanedHTML();
                    const navigation = loadCodeVerticalNavigation(fixture);
                    fixture.placeCaret(code.firstChild, text.indexOf('\n') + 1);
                    if (route === 'editor') navigation.handleCodeBlockArrowUp(fixture.selection);
                    else fixture.cursorManager.moveCursorUp(() => assert.fail('navigation is not an edit'));
                    assert.deepEqual(codeCaretPosition(fixture, code), [0, 0], `${JSON.stringify(text)}: ${route}`);
                    for (const line of [1, 2]) {
                        const range = fixture.selection.getRangeAt(0);
                        assert.equal(navigation.moveCodeBlockDownToFollowingEmptyParagraph(range, fixture.selection), false);
                        assert.equal(navigation.exitCodeBlockDownByLogicalLine(range, fixture.selection), false);
                        if (route === 'editor') navigation.handleCodeBlockArrowDown(fixture.selection);
                        else fixture.cursorManager.moveCursorDown(() => assert.fail('navigation is not an edit'));
                        assert.deepEqual(codeCaretPosition(fixture, code), [line, 0], `${JSON.stringify(text)}: ${route}`);
                    }
                    assert.equal(fixture.domUtils.getCleanedHTML(), original);
                    assert.ok(!fixture.editor.querySelector('[data-mdw-code-gap]'));
                } finally {
                    fixture.restoreGlobals();
                }
            }
        }
    }
});

test('code navigation keeps the preferred column across short lines and direction reversals', async () => {
    for (const route of ['editor', 'cursor manager']) {
        const fixture = await createFixture('<p>before</p><pre><code>abcdefghij\nx\nabcdefghij\n</code></pre><p>after</p>');
        try {
            const code = fixture.editor.querySelector('code');
            const original = fixture.domUtils.getCleanedHTML();
            const navigation = loadCodeVerticalNavigation(fixture);
            fixture.placeCaret(code.firstChild, 10);
            for (const [direction, expected] of [
                ['down', [1, 1]], ['down', [2, 10]], ['up', [1, 1]], ['up', [0, 10]],
            ]) {
                if (route === 'editor') {
                    navigation[direction === 'up' ? 'handleCodeBlockArrowUp' : 'handleCodeBlockArrowDown'](fixture.selection);
                } else {
                    fixture.cursorManager[direction === 'up' ? 'moveCursorUp' : 'moveCursorDown'](
                        () => assert.fail('navigation is not an edit')
                    );
                }
                assert.deepEqual(codeCaretPosition(fixture, code), expected, `${route}: ${direction}`);
            }
            assert.equal(fixture.domUtils.getCleanedHTML(), original);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('code vertical goals reset after horizontal movement or a new caret position', async () => {
    for (const reset of ['horizontal round trip', 'explicit reset', 'different caret']) {
        const fixture = await createFixture('<p>before</p><pre><code>abcdefghij\nx\nabcdefghij\n</code></pre><p>after</p>');
        try {
            const code = fixture.editor.querySelector('code');
            fixture.placeCaret(code.firstChild, 10);
            fixture.cursorManager.moveCursorDown();
            assert.deepEqual(codeCaretPosition(fixture, code), [1, 1]);
            if (reset === 'horizontal round trip') {
                fixture.cursorManager.moveCursorBackward();
                fixture.cursorManager.moveCursorForward();
            } else if (reset === 'explicit reset') {
                fixture.cursorManager.resetCodeVerticalNavigation();
            } else {
                fixture.placeCaret(code.firstChild, 11);
            }
            fixture.cursorManager.moveCursorDown();
            assert.deepEqual(codeCaretPosition(fixture, code), [2, reset === 'different caret' ? 0 : 1], reset);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('leaving a code block ends its preferred-column navigation sequence', async () => {
    const fixture = await createFixture('<pre><code>abcdefghij\nx\n</code></pre><p><br></p>');
    try {
        const code = fixture.editor.querySelector('code');
        const navigation = loadCodeVerticalNavigation(fixture);
        fixture.placeCaret(code.firstChild, 10);
        navigation.handleCodeBlockArrowDown(fixture.selection);
        assert.deepEqual(codeCaretPosition(fixture, code), [1, 1]);
        assert.equal(navigation.moveCodeBlockDownToFollowingEmptyParagraph(
            fixture.selection.getRangeAt(0), fixture.selection
        ), true);
        assert.ok(fixture.editor.lastElementChild.contains(fixture.selection.getRangeAt(0).startContainer));
        // Vertical entry from the paragraph starts a new goal at this short line.
        fixture.cursorManager.setCodeBlockCursorOffset(code, fixture.selection, 12);
        navigation.handleCodeBlockArrowUp(fixture.selection);
        assert.deepEqual(codeCaretPosition(fixture, code), [0, 1]);
    } finally {
        fixture.restoreGlobals();
    }
});

test('code vertical targets stay on grapheme boundaries while retaining the preferred raw column', async () => {
    const cases = [
        ['ab\n😀z\n', 1, [['down', [1, 0]], ['up', [0, 1]]]],
        ['ab\ne\u0301z\n', 1, [['down', [1, 0]], ['up', [0, 1]]]],
        ['abcd\nx👩‍💻z\n', 3, [['down', [1, 1]], ['up', [0, 3]]]],
        ['abcdefghij\nx\n👨‍👩‍👧‍👦z\nabcdefghij\n', 10, [
            ['down', [1, 1]], ['down', [2, 0]], ['down', [3, 10]],
            ['up', [2, 0]], ['up', [1, 1]], ['up', [0, 10]],
        ]],
    ];
    for (const [text, initialColumn, steps] of cases) {
        for (const route of ['editor', 'cursor manager']) {
            const fixture = await createFixture('<p>before</p><pre><code></code></pre><p>after</p>');
            try {
                const code = fixture.editor.querySelector('code');
                code.textContent = text;
                const original = fixture.domUtils.getCleanedHTML();
                const navigation = loadCodeVerticalNavigation(fixture);
                fixture.placeCaret(code.firstChild, initialColumn);
                for (const [direction, expected] of steps) {
                    if (route === 'editor') {
                        navigation[direction === 'up' ? 'handleCodeBlockArrowUp' : 'handleCodeBlockArrowDown'](fixture.selection);
                    } else {
                        fixture.cursorManager[direction === 'up' ? 'moveCursorUp' : 'moveCursorDown']();
                    }
                    assert.deepEqual(codeCaretPosition(fixture, code), expected, `${route}: ${direction}: ${text}`);
                }
                assert.equal(fixture.domUtils.getCleanedHTML(), original);
            } finally {
                fixture.restoreGlobals();
            }
        }
    }
});
