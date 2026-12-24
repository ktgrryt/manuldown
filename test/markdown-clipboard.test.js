const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');

const moduleSource = name => fs.readFileSync(path.join(__dirname, '..', 'media', 'modules', name), 'utf8');
const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const clipboardModule = import(moduleUrl(moduleSource('MarkdownClipboard.js')
    .replace("'./DOMUtils.js'", JSON.stringify(moduleUrl(moduleSource('DOMUtils.js'))))));
const footnoteModule = import(moduleUrl(moduleSource('FootnoteManager.js')));
const calloutModule = import(moduleUrl(moduleSource('../vendor/callout-manager.bundle.js')));
const historyModule = import(moduleUrl(moduleSource('StateManager.js')));
const domUtilsModule = import(moduleUrl(moduleSource('DOMUtils.js')));
const cursorModule = import(require('node:url').pathToFileURL(path.join(__dirname, '..', 'media', 'modules', 'CursorManager.js')).href);
const editorSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'editor.js'), 'utf8');
const pasteControllerSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'modules', 'PasteController.js'), 'utf8');

function extractEditorFunction(name) {
    const start = editorSource.indexOf(`    function ${name}(`);
    const end = editorSource.indexOf('\n    }\n', start);
    assert.ok(start >= 0 && end > start, `${name} exists`);
    return editorSource.slice(start, end + 6);
}

function shortcutFixture({ editor, document, window, copy }, isMac = true) {
    let activeElement = editor;
    let windowFocused = true;
    let selection = null;
    const messages = [];
    Object.defineProperty(document, 'activeElement', { get: () => activeElement });
    document.hasFocus = () => windowFocused;
    window.getSelection = () => selection;
    const caseStart = editorSource.indexOf("            case 'copyAsMarkdown':");
    const caseEnd = editorSource.indexOf("            case 'workspaceLinkSuggestions':", caseStart);
    const functions = ['isMarkdownCopyEditorFocused', 'syncMarkdownCopyFocus', 'handleMarkdownCopyShortcutKeydown']
        .map(extractEditorFunction).join('\n');
    const helpers = new Function('editor', 'document', 'window', 'vscode', 'createMarkdownClipboardHtml', `
        const isMac = ${isMac};
        let isComposing = false;
        const compositionUpdateGate = { composing: false, finalizing: false };
        const isUpdating = false;
        const editorLoadFailed = false;
        const footnoteManager = null;
        let markdownCopyEditorFocused = null;
        let markdownCopyContextHtml = '';
        let clipboardCopySequence = 0;
        ${functions}
        return {
            isMarkdownCopyEditorFocused, syncMarkdownCopyFocus, handleMarkdownCopyShortcutKeydown,
            receive(message) { switch(message.type) { ${editorSource.slice(caseStart, caseEnd)} } },
            setComposing(value) { isComposing = value; },
            getCopySequence() { return clipboardCopySequence; }
        };
    `)(editor, document, window, { postMessage: message => messages.push(message) }, (_editor, range) => copy(range));
    return {
        ...helpers, messages,
        focus(element, focused = true) { activeElement = element; windowFocused = focused; },
        select(range) { selection = range ? { rangeCount: 1, getRangeAt: () => range } : null; },
        key(properties) {
            let prevented = false;
            const handled = helpers.handleMarkdownCopyShortcutKeydown({
                ...properties, preventDefault() { prevented = true; },
                stopPropagation() { assert.fail('the key must reach the VS Code dispatcher'); }
            });
            return { handled, prevented };
        }
    };
}

// Domino has no DOM Range implementation. These fixtures use text selections or
// whole child-node selections; browser QA also exercises native spanning ranges.
class FixtureRange {
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset; }
    setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; }
    get collapsed() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; }
    get commonAncestorContainer() { return this.startContainer; }
    setStartBefore(node) { this.setStart(node.parentNode, Array.from(node.parentNode.childNodes).indexOf(node)); }
    setStartAfter(node) { this.setStart(node.parentNode, Array.from(node.parentNode.childNodes).indexOf(node) + 1); }
    setEndAfter(node) { this.setEnd(node.parentNode, Array.from(node.parentNode.childNodes).indexOf(node) + 1); }
    selectNodeContents(node) {
        this.setStart(node, 0);
        this.setEnd(node, node.nodeType === 3 ? node.length : node.childNodes.length);
    }
    cloneRange() { return Object.assign(new FixtureRange(), this); }
    collapse(toStart) {
        if (toStart) this.setEnd(this.startContainer, this.startOffset);
        else this.setStart(this.endContainer, this.endOffset);
    }
    deleteContents() {
        assert.equal(this.startContainer, this.endContainer);
        if (this.startContainer.nodeType === 3) {
            const text = this.startContainer;
            text.data = text.data.slice(0, this.startOffset) + text.data.slice(this.endOffset);
        } else {
            Array.from(this.startContainer.childNodes).slice(this.startOffset, this.endOffset)
                .forEach(node => node.remove());
        }
        this.collapse(true);
    }
    insertNode(node) {
        const container = this.startContainer;
        if (container.nodeType === 3) {
            const after = container.splitText(this.startOffset);
            after.parentNode.insertBefore(node, after);
        } else {
            container.insertBefore(node, container.childNodes[this.startOffset] || null);
        }
    }
    toString() { return this.cloneContents().textContent; }
    cloneContents() {
        assert.equal(this.startContainer, this.endContainer);
        const node = this.startContainer;
        const fragment = node.ownerDocument.createDocumentFragment();
        if (node.nodeType === 3) {
            fragment.appendChild(node.ownerDocument.createTextNode(node.textContent.slice(this.startOffset, this.endOffset)));
        } else {
            Array.from(node.childNodes).slice(this.startOffset, this.endOffset).forEach(child => fragment.appendChild(child.cloneNode(true)));
        }
        return fragment;
    }
}

function clipboardPasteFixture({ editor, document, window, range, copy, calloutManager, domUtils, cursorManager }, options = {}) {
    const slice = (startMarker, endMarker) => {
        for (const haystack of [editorSource, pasteControllerSource]) {
            const start = haystack.indexOf(startMarker);
            if (start >= 0) {
                const end = haystack.indexOf(endMarker, start);
                if (end > start) return haystack.slice(start, end);
            }
        }
        assert.fail(`slice markers not found: ${startMarker} .. ${endMarker}`);
    };
    let currentRange = range(editor);
    const selection = {
        rangeCount: 1,
        get isCollapsed() { return currentRange.collapsed; },
        getRangeAt: () => currentRange,
        toString: () => currentRange.toString(),
        removeAllRanges() {},
        addRange(nextRange) { currentRange = nextRange; },
    };
    window.getSelection = () => selection;
    document.execCommand = (...args) => options.execCommand?.(...args) ?? false;
    const imagePolicyCalls = [];
    const messages = [];
    const nativeImages = [];
    let flushDataImages = () => {};
    const env = {
        editor, document, window, Node: window.Node, NodeFilter: window.NodeFilter,
        cursorManager,
        createMarkdownClipboardHtml: (_editor, selection, _footnotes, options) => copy(selection, options),
        createImageClipboardSnapshot: options.createImageClipboardSnapshot || (() => null),
        writeImageClipboard: options.writeImageClipboard || (() => Promise.resolve({})),
        decodeImageSignatureFromFile: options.decodeImageSignatureFromFile || null,
        imagesMatchSignature: options.imagesMatchSignature || null,
        parseImageAltSizeSpec: options.parseImageAltSizeSpec || (value => ({ altText: String(value || '') })),
        navigator: options.navigator || { clipboard: {} },
        isUpdating: false,
        isComposing: false, compositionUpdateGate: { composing: false },
        currentLink: null,
        codeBlockGapManager: { reconcile() {} },
        normalizeListRenderingAfterStructureChange() {}, scheduleEditorOverflowStateUpdate() {},
        domUtils: {
            canInsertQuote: value => domUtils.canInsertQuote(value),
            normalizeBlockNesting: (root, node) => domUtils.normalizeBlockNesting(root, node),
            getParentElement(node, tag) {
                const element = node.nodeType === 3 ? node.parentElement : node;
                return element.closest(tag);
            },
            ensureInlineCodeSpaces() {}, cleanupGhostStyles() {},
            isBlockElement: element => /^(P|LI|BLOCKQUOTE|DIV)$/.test(element.tagName),
            getFirstTextNode: element => domUtils.getFirstTextNode(element),
            getLastTextNode: element => domUtils.getLastTextNode(element),
        },
        stateManager: options.stateManager || {
            saveState() {}, saveStateDebounced() {}, saveRange: value => value,
            beginChangeAtSelection() {}, commitStateAfterChange() {},
        },
        typingUndoGroup: { break() {} },
        hideImageResizeOverlay() {},
        getSelectedImageNodeFromRange: () => null,
        footnoteManager: {
            reconcileReferenceDeletion() {}, refresh() {},
            appendClipboardDefinitions() {},
            prepareClipboardImport: html => ({ html }),
            restoreClipboardImport: () => [],
        },
        mathManager: {
            prepareClipboardImport: html => ({ html }), restoreClipboardImport() {},
        },
        calloutManager,
        codeBlockManager: { addCodeBlockControls() {} },
        inlineTocManager: {
            refresh() {},
            createBlock(options = {}) {
                const block = document.createElement('div');
                block.setAttribute('data-mdw-toc', 'true');
                block.setAttribute('contenteditable', 'false');
                if (options?.maxLevel && /^[1-6]$/.test(String(options.maxLevel)) && String(options.maxLevel) !== '3') {
                    block.setAttribute('data-mdw-toc-max-level', String(options.maxLevel));
                }
                return block;
            },
        },
        tableManager: {
            handleEdgePaste: () => false, handlePaste: () => false, wrapTables() {},
            deleteTextAcrossCells: () => false,
            _insertNodeAsBlock(_range, fragment) {
                editor.innerHTML = '';
                editor.appendChild(fragment);
            },
        },
        getCheckboxInListItemDirectContent: item => Array.from(item.children)
            .find(node => node.tagName === 'INPUT' && node.type === 'checkbox'),
        classifyImageSourceForEditor: src => /^https?:|^data:/i.test(src)
            ? { kind: 'direct' } : { kind: 'resolve-local' },
        applyImageSourcePolicy(image, src) { image.src = src; imagePolicyCalls.push(src); },
        applyImageRenderSizeFromAlt() {},
        applyImageRenderSizes() {}, normalizeCheckboxListItems() {}, updateListItemClasses() {},
        normalizeListRenderingAfterStructureChange() {},
        captureRangeDeleteListContext: () => null,
        pruneEmptyListItemsAfterRangeDelete: () => false,
        restoreEmptyLineAtRangeDeleteAnchor: () => false,
        deleteSelectionAcrossBlocks: () => false, moveCaretPastCheckbox: () => {}, handleFrontMatterRangeDelete: () => false,
        moveCaretOutOfTableFrame() {},
        execEditorCommand: (command, value) => document.execCommand(command, false, value),
        notifyChange() { flushDataImages(); }, notifyChangeImmediate() { flushDataImages(); },
        finalizePendingPastedPathLinks() {}, removeEmptyLinePlaceholderAtRange() {},
        isImageOnlyBlockElement: () => false, setCaretToImageRightEdge: () => true,
        getPastedAbsolutePathCandidate: () => null,
        isRangeInTableCell: () => false,
        getFirstDirectTextNode: element => Array.from(element.childNodes).find(node => node.nodeType === 3),
        getFirstDirectTextNodeAfterCheckbox: element => Array.from(element.childNodes).find(node => node.nodeType === 3),
        ensureCheckboxLeadingSpace() {},
        placeCollapsedCaret(selection, node, offset) {
            const next = range(node, offset, offset);
            selection.addRange(next);
        },
        placeCollapsedCaretAfter() {}, setCaretAfterNode() {},
        replaceListBoundarySelectionWithInlineFragment: () => false,
        insertInlineFragmentAtCollapsedListBoundary: () => false,
        replaceListBoundarySelectionWithDirectLink: () => false,
        insertLinkAtCollapsedListBoundary: () => false,
        normalizeLineBreakMode: () => 'hard', createLineBreakNode: () => document.createElement('br'),
        cleanupEmptyStrikeAtSelection() {}, cleanupEmptyStrikes() {},
        saveImageFileToWorkspace(file, targetRange, alt) {
            nativeImages.push({ file, range: targetRange?.cloneRange(), alt });
        },
        isImportableImageUri: value => /^data:image\//i.test(value),
        applyTextInsertionWithPasteRules: null,
        ...Object.fromEntries([
            'tryInsertHorizontalRuleFromPastedText', 'tryInsertFencedCodeBlockFromPastedText',
            'tryInsertMarkdownTableFromPastedText',
            'tryInsertMarkdownHeadingsFromPastedText',
            'tryInsertAutoLinkedTextFromPastedText',
        ].map(name => [name, () => false])),
        vscode: { postMessage: message => messages.push(message) },
        linkPopoverController: { getCurrentLink: () => null },
    };
    const rootFunctions = [
        'hasExplicitScheme', 'sanitizeLinkHref', 'unwrapElement', 'sanitizeFragmentForEditor',
        'createSanitizedContainerFromHtml', 'isBlockElement',
        'selectionContainsImage', 'selectionContainsListStructure', 'fragmentToClipboardPlainText',
        'createClipboardPayloadFromRange', 'createClipboardPayloadFromSelection', 'insertPlainTextAtSelection',
        'createMarkdownImageSyntaxFromElement',
        'isEditorRange', 'prunePendingImageInsertionRanges', 'beginImageInsertionRequest',
        'getNodeElement', 'takePendingImageInsertion', 'discardPendingImageInsertion', 'markPastedDataImage',
        'importPastedDataImages', 'prepareEditorForNotify', 'rangesHaveSameBoundaries',
        'createCollapsedRangeAtElementBoundary', 'setCaretAfterNode', 'placeCollapsedCaretAfter',
        'deleteSelectedRange',
    ].map(extractEditorFunction).join('\n');
    const declarations = [
        'const pendingImageInsertionRanges = new Map(); const pendingPastedDataImages = new Set();',
        'let imageInsertionRequestSeq = 0; const PENDING_IMAGE_INSERTION_MAX_AGE_MS = 300000; const MAX_PENDING_IMAGE_INSERTIONS = 64;',
        'let localUpdateRevision = 0; let pendingCtrlKDeleteSync = false; let pendingRangeDeleteListContext = null; let pendingForwardMergeListItem = null;',
        slice('const INTERNAL_EDITOR_PLAIN_TEXT_CLIPBOARD_TYPE =', 'const SOFT_LINE_BREAK_ATTRIBUTE ='),
        slice('const SAFE_EDITOR_TAGS =', 'function isLikelyAbsoluteFsPath('),
        rootFunctions,
        slice('function normalizeClipboardPlainText(', 'function focusEditorWithoutScroll('),
        slice('const absoluteUrlPattern =', 'const isImageFile ='),
        slice('const getSelectionRangeForPaste =', 'const hasVisibleLinkText ='),
        slice('const hasVisibleLinkText =', 'const getSingleListItemSelectedAtListBoundary ='),
        slice('const clipboardVariationSelectorPattern =', 'const tryInsertMixedMarkdownFromPastedText ='),
        slice('const splitMarkdownTableRow =', 'const isRangeInTableCell ='),
        slice('const tryInsertMixedMarkdownFromPastedText =', 'const insertTextWithPasteBehavior ='),
        slice('const tryInsertMarkdownBlockquoteFromPastedText =', 'const tryInsertMarkdownHeadingsFromPastedText ='),
        slice('const insertPlainTextPreservingLineBreaks =', '// Footnote numbers and formulas'),
        slice('// Footnote numbers and formulas have no editable text position.', 'const tryInsertInternalHtmlFromClipboard ='),
        slice('const insertTextWithPasteBehavior =', '\n    return {'),
        slice('const tryInsertInternalHtmlFromClipboard =', 'const appendTextTokenWithLineBreaks ='),
        slice('const handleEditorCopy =', '// カットを補助:'),
        slice('// カットを補助:', '// キーボードイベント'),
        slice("editor.addEventListener('paste', (e) => {", '// Snapshot the selection before the native context menu'),
    ].join('\n');
    const imageMessages = slice("            case 'insertImage':", "            case 'requestSync':");
    const imageImports = new Function(...Object.keys(env), `
        let trustedClipboardPayload = null; let trustedClipboardImage = null; let clipboardCopySequence = 0;
        ${declarations}
        return {
            prepareEditorForNotify,
            incrementCopySequence() { clipboardCopySequence++; },
            receive(message) { switch (message.type) { ${imageMessages} } }
        };
        //# sourceURL=clipboard-paste-fixture.js
    `)(...Object.values(env));
    flushDataImages = imageImports.prepareEditorForNotify;
    const data = new Map();
    const clipboardData = {
        items: options.items || [], getData: type => data.get(type) || '', setData: (type, value) => data.set(type, value),
    };
    const dispatch = (type, target = editor) => {
        const event = document.createEvent('Event');
        event.initEvent(type, true, true);
        event.clipboardData = clipboardData;
        target.dispatchEvent(event);
        return event;
    };
    return {
        data, clipboardData, imagePolicyCalls, messages, nativeImages, receive: imageImports.receive,
        incrementCopySequence: imageImports.incrementCopySequence,
        copy(target = editor, start, end, eventTarget = editor) {
            currentRange = range(target, start, end);
            return dispatch('copy', eventTarget);
        },
        cut(target, start, end, eventTarget = editor) {
            currentRange = range(target, start, end);
            return dispatch('cut', eventTarget);
        },
        paste(target = editor, start = 0, end = start) { currentRange = range(target, start, end); return dispatch('paste'); },
        forgetCustomTypes() {
            data.delete('application/x-manuldown-editor-html');
            data.delete('application/x-manuldown-editor-plain-text');
        },
    };
}

async function withFixture(html, callback) {
    const { createMarkdownClipboardHtml } = await clipboardModule;
    const { FootnoteManager } = await footnoteModule;
    const { CalloutManager } = await calloutModule;
    const { DOMUtils } = await domUtilsModule;
    const { CursorManager } = await cursorModule;
    const window = domino.createWindow(`<div id="editor">${html}</div><p id="outside">outside</p>`);
    const document = window.document;
    window.btoa = btoa;
    window.TextEncoder = TextEncoder;
    const editor = document.getElementById('editor');
    editor.dataset = {};
    Object.getPrototypeOf(editor.querySelectorAll('a')).forEach = Array.prototype.forEach;
    document.createRange = () => new FixtureRange();
    window.getSelection = () => null;
    const previous = { Node: global.Node, NodeFilter: global.NodeFilter, document: global.document, window: global.window };
    Object.assign(global, { Node: window.Node, NodeFilter: window.NodeFilter, document, window });
    const footnoteManager = new FootnoteManager(editor, {});
    const calloutManager = new CalloutManager(editor);
    const domUtils = new DOMUtils(editor);
    const cursorManager = new CursorManager(editor, domUtils);
    const range = (node, start = 0, end = node.nodeType === 3 ? node.length : node.childNodes.length) => {
        const selection = new FixtureRange();
        selection.setStart(node, start);
        selection.setEnd(node, end);
        return selection;
    };
    try {
        await callback({ editor, document, window, range, calloutManager, domUtils, cursorManager,
            copy: (selection, options) => createMarkdownClipboardHtml(editor, selection, footnoteManager, options) });
    } finally {
        Object.assign(global, previous);
    }
}

for (const [start, end] of [[0, 9], [2, 6], [4, 4]]) {
    test(`pasting a URL into an existing link updates its destination for range ${start}:${end}`, async () => {
        await withFixture('<p>before <a href="https://old.example" title="Caption"><strong>link text</strong></a> after</p>', f => {
            const clipboard = clipboardPasteFixture(f);
            const link = f.editor.querySelector('a');
            const label = link.innerHTML;
            clipboard.data.set('text/plain', 'https://new.example/path?q=1#section');
            assert.equal(clipboard.paste(link.querySelector('strong').firstChild, start, end).defaultPrevented, true);
            assert.equal(f.editor.querySelectorAll('a').length, 1);
            assert.equal(link.getAttribute('href'), 'https://new.example/path?q=1#section');
            assert.equal(link.getAttribute('title'), 'Caption');
            assert.equal(link.innerHTML, label);
            assert.equal(f.editor.textContent, 'before link text after');
            const caret = f.window.getSelection().getRangeAt(0);
            assert.equal(caret.collapsed, true);
            assert.equal(caret.startContainer, link.parentNode);
            assert.equal(caret.startOffset, 2);
        });
    });
}

test('pasting a URL over a selected link element preserves its label and formatting', async () => {
    await withFixture('<p>before <a href="https://old.example"><em>label</em></a> after</p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/plain', 'https://new.example');
        clipboard.paste(f.editor.querySelector('p'), 1, 2);
        assert.equal(f.editor.innerHTML, '<p>before <a href="https://new.example"><em>label</em></a> after</p>');
    });
});

for (const html of [
    '<p><a href="https://old.example"><strong>label</strong></a></p>',
    '<ul><li><a href="https://old.example"><strong>label</strong></a></li></ul>',
    '<table><tbody><tr><td><a href="https://old.example"><strong>label</strong></a></td></tr></tbody></table>',
]) {
    test(`pasting an email address updates the existing link in ${html}`, async () => {
        await withFixture(html, f => {
            const clipboard = clipboardPasteFixture(f);
            clipboard.data.set('text/plain', 'person@example.com');
            clipboard.paste(f.editor.querySelector('strong').firstChild, 0, 5);
            assert.equal(f.editor.innerHTML, html.replace('https://old.example', 'mailto:person@example.com'));
        });
    });
}

for (const customTypes of [true, false]) {
    test(`a copied URL with ${customTypes ? 'custom clipboard types' : 'HTML markers'} updates an existing link before rich insertion`, async () => {
        await withFixture('<p><a href="https://old.example"><strong>keep label</strong></a></p>', f => {
            const clipboard = clipboardPasteFixture(f);
            const html = '<a href="https://new.example">https://new.example</a>';
            clipboard.data.set('text/plain', 'https://new.example');
            clipboard.data.set('text/html', `<!--manuldown-clipboard-start-->${html}<!--manuldown-clipboard-end-->`);
            if (customTypes) {
                clipboard.data.set('application/x-manuldown-editor-html', html);
                clipboard.data.set('application/x-manuldown-editor-plain-text', 'https://new.example');
            }
            clipboard.paste(f.editor.querySelector('strong').firstChild, 0, 10);
            assert.equal(f.editor.innerHTML, '<p><a href="https://new.example"><strong>keep label</strong></a></p>');
        });
    });
}

test('replacing a preserved destination with a pasted URL clears the old destination metadata', async () => {
    await withFixture('<p><a data-mdw-preserved-href="tel:123">phone</a></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/plain', 'https://new.example');
        clipboard.paste(f.editor.querySelector('a').firstChild, 0, 5);
        assert.equal(f.editor.innerHTML, '<p><a href="https://new.example">phone</a></p>');
    });
});

test('changing an existing link by paste is one immediately undoable and redoable edit', async () => {
    const { StateManager } = await historyModule;
    await withFixture('<p><a href="https://old.example"><strong>label</strong></a></p>', f => {
        f.editor.focus = () => {};
        const history = new StateManager(f.editor, {});
        const clipboard = clipboardPasteFixture(f, { stateManager: history });
        history.seedState();
        const original = f.editor.innerHTML;
        clipboard.data.set('text/plain', 'https://new.example');
        clipboard.paste(f.editor.querySelector('strong').firstChild, 0, 5);
        const updated = '<p><a href="https://new.example"><strong>label</strong></a></p>';
        assert.equal(f.editor.innerHTML, updated);
        assert.equal(history.undoStack.length, 2);
        history.performUndo(() => {});
        history.flushPendingHistoryRestore();
        assert.equal(f.editor.innerHTML, original);
        history.performRedo(() => {});
        history.flushPendingHistoryRestore();
        assert.equal(f.editor.innerHTML, updated);
    });
});

test('copying part of a formatted link preserves its formatting and URL without unselected text', async () => {
    await withFixture('<p>before <a href="./note.md"><strong>selected text</strong></a> after</p>', ({ editor, range, copy }) => {
        const original = editor.innerHTML;
        const html = copy(range(editor.querySelector('strong').firstChild, 0, 8));
        assert.equal(html, '<p><a href="./note.md"><strong>selected</strong></a></p>');
        assert.equal(editor.innerHTML, original);
    });
});

test('whole headings keep their level while a word inside a heading stays an inline selection', async () => {
    await withFixture('<h2>A heading</h2>', ({ editor, range, copy }) => {
        const text = editor.querySelector('h2').firstChild;
        assert.equal(copy(range(text)), '<h2>A heading</h2>');
        assert.equal(copy(range(text, 2, 9)), 'heading');
    });
});

test('copying a nested ordered item keeps its number without adding empty parent items', async () => {
    await withFixture('<ul><li>parent<ol start="3"><li>first</li><li>second</li></ol></li></ul>', ({ editor, range, copy }) => {
        const html = copy(range(editor.querySelectorAll('ol li')[1].firstChild));
        assert.equal(html, '<ol start="4"><li>second</li></ol>');
    });
});

test('task-list copies use the live checkbox state and preserve inline formatting', async () => {
    await withFixture('<ul><li><input type="checkbox"><strong>done</strong></li></ul>', ({ editor, range, copy }) => {
        // Domino reflects checked to the attribute; browsers keep a live state.
        Object.defineProperty(editor.querySelector('input'), 'checked', { value: true, writable: true });
        const html = copy(range(editor.querySelector('strong').firstChild));
        assert.match(html, /<input type="checkbox" checked="">/);
        assert.match(html, /<strong>done<\/strong>/);
        assert.equal(editor.querySelector('input').hasAttribute('checked'), false);
    });
});

test('copies exclude code toolbars, retain code source and keep math and tables', async () => {
    await withFixture('<pre><div class="code-block-toolbar">Copy</div><code class="language-js">a\n  b</code></pre><p><span data-mdw-math="inline">x^2</span></p><table><thead><tr><th>H</th></tr></thead><tbody><tr><td>V</td></tr></tbody></table>', ({ editor, range, copy }) => {
        const html = copy(range(editor));
        assert.doesNotMatch(html, /toolbar|Copy/);
        assert.match(html, /<code class="language-js">a\n  b<\/code>/);
        assert.match(html, /data-mdw-math="inline">x\^2/);
        assert.match(html, /<table>/);
        assert.equal(copy(range(editor.querySelector('td').firstChild)), 'V');
    });
});

test('footnote references include their definition without editor controls', async () => {
    await withFixture('<p>text<sup data-mdw-footnote-ref="a">1</sup></p><div data-mdw-footnote-definition="a"><button data-exclude-from-markdown="true">delete</button><div class="mdw-footnote-content"><p>note</p></div></div>', ({ editor, range, copy }) => {
        const html = copy(range(editor.querySelector('p')));
        assert.match(html, /data-mdw-footnote-ref="a"/);
        assert.match(html, /data-mdw-footnote-definition="a"/);
        assert.match(html, /<p>note<\/p>/);
        assert.doesNotMatch(html, /delete|<button/);
    });
});

test('copies remove only editor caret anchors and keep user zero-width characters', async () => {
    await withFixture('<p>\u200bA\u200bB\u2060C</p>', ({ editor, range, copy }) => {
        const text = editor.querySelector('p').firstChild;
        text.mdwCaretAnchor = { character: '\u200b', text: text.textContent, offset: 0 };
        assert.equal(copy(range(text)), '<p>A\u200bB\u2060C</p>');
        assert.equal(copy(range(text, 1, 4)), '<p>A\u200bB</p>');
    });
});

test('copying prose from a footnote body does not add its enclosing definition', async () => {
    await withFixture('<div data-mdw-footnote-definition="a"><div class="mdw-footnote-content"><p>note <strong>body</strong></p></div></div>', ({ editor, range, copy }) => {
        assert.equal(copy(range(editor.querySelector('strong').firstChild)), '<p><strong>body</strong></p>');
    });
});

test('empty and outside selections do not produce a clipboard payload', async () => {
    await withFixture('<p>text</p>', ({ editor, document, range, copy }) => {
        assert.equal(copy(null), '');
        assert.equal(copy(range(editor.firstChild.firstChild, 1, 1)), '');
        assert.equal(copy(range(document.getElementById('outside').firstChild)), '');
    });
});

test('the context command copies its snapshot even after the native menu clears the selection', () => {
    const start = editorSource.indexOf("            case 'copyAsMarkdown':");
    const end = editorSource.indexOf("            case 'workspaceLinkSuggestions':", start);
    assert.ok(start >= 0 && end > start);
    const messages = [];
    const receive = new Function('message', 'window', 'vscode', 'editor', 'footnoteManager', `
        const isUpdating = false;
        const editorLoadFailed = false;
        let markdownCopyContextHtml = '<p><strong>snapshot</strong></p>';
        let clipboardCopySequence = 0;
        switch (message.type) { ${editorSource.slice(start, end)} }
        return markdownCopyContextHtml;
    `);
    assert.equal(receive({ type: 'copyAsMarkdown', fromContextMenu: true }, { getSelection: () => null }, { postMessage: message => messages.push(message) }), '');
    assert.deepEqual(messages, [{ type: 'copyMarkdown', html: '<p><strong>snapshot</strong></p>' }]);
});

test('opening the native menu captures the selection and clears it for inputs or an empty selection', async () => {
    await withFixture('<p><strong>selected</strong><input></p>', async ({ editor, document, window, range }) => {
        const { createMarkdownClipboardHtml } = await clipboardModule;
        const { FootnoteManager } = await footnoteModule;
        const start = editorSource.indexOf('        // Snapshot the selection before the native context menu takes focus.');
        const end = editorSource.indexOf('        // 複数行選択のコピー時', start);
        assert.ok(start >= 0 && end > start);
        const snapshot = new Function('editor', 'window', 'document', 'footnoteManager', 'createMarkdownClipboardHtml', `
            const isUpdating = false;
            const editorLoadFailed = false;
            let markdownCopyContextHtml = '';
            ${editorSource.slice(start, end)}
            return () => markdownCopyContextHtml;
        `)(editor, window, document, new FootnoteManager(editor, {}), createMarkdownClipboardHtml);
        const text = editor.querySelector('strong').firstChild;
        window.getSelection = () => ({ rangeCount: 1, getRangeAt: () => range(text) });
        const openMenu = target => {
            const event = document.createEvent('Event');
            event.initEvent('contextmenu', true, true);
            target.dispatchEvent(event);
            return JSON.parse(editor.dataset.vscodeContext);
        };
        assert.equal(openMenu(editor.querySelector('strong')).manulDownHasMarkdownSelection, true);
        assert.match(snapshot(), /<strong>selected<\/strong>/);
        assert.equal(openMenu(editor.querySelector('input')).manulDownHasMarkdownSelection, false);
        assert.equal(snapshot(), '');
        window.getSelection = () => null;
        assert.equal(openMenu(editor).manulDownHasMarkdownSelection, false);
    });
});

test('the native context menu is scoped to selected ManulDown content', () => {
    const manifest = require('../package.json');
    const entry = manifest.contributes.menus['webview/context'].find(item => item.command === 'manulDown.copyAsMarkdown');
    assert.ok(entry);
    assert.match(entry.when, /webviewId == 'manulDown.editor'/);
    assert.match(entry.when, /webviewSection == 'editor'/);
    assert.match(entry.when, /manulDownHasMarkdownSelection/);
});

test('Markdown copy focus excludes search fields, controls, other panels and an unfocused window', async () => {
    await withFixture('<p>text</p><input><textarea></textarea><button>Copy</button><span contenteditable="false">formula</span>', f => {
        const shortcut = shortcutFixture(f);
        assert.equal(shortcut.isMarkdownCopyEditorFocused(), true);
        shortcut.syncMarkdownCopyFocus();
        shortcut.syncMarkdownCopyFocus();
        assert.deepEqual(shortcut.messages, [{ type: 'markdownCopyFocus', focused: true }]);
        for (const target of [...f.editor.querySelectorAll('input, textarea, button, span'), f.document.getElementById('outside')]) {
            shortcut.focus(target);
            assert.equal(shortcut.isMarkdownCopyEditorFocused(), false);
            assert.deepEqual(shortcut.key({ key: 'C', metaKey: true, shiftKey: true }), { handled: false, prevented: false });
        }
        shortcut.focus(f.editor, false);
        assert.equal(shortcut.isMarkdownCopyEditorFocused(), false);
        shortcut.syncMarkdownCopyFocus();
        assert.deepEqual(shortcut.messages.at(-1), { type: 'markdownCopyFocus', focused: false });
        shortcut.receive({ type: 'requestMarkdownCopyFocus' });
        assert.equal(shortcut.messages.length, 3, 'panel reactivation can force a fresh focus report');
    });
});

for (const isMac of [true, false]) {
    test(`${isMac ? 'Cmd' : 'Ctrl'}+Shift+C copies Markdown exactly once through the contributed command`, async () => {
        await withFixture('<p><strong>selected</strong></p>', f => {
            const shortcut = shortcutFixture(f, isMac);
            shortcut.select(f.range(f.editor.querySelector('strong').firstChild));
            const modifier = isMac ? { metaKey: true } : { ctrlKey: true };
            assert.deepEqual(shortcut.key({ key: 'C', shiftKey: true, ...modifier }), { handled: true, prevented: true });
            assert.deepEqual(shortcut.messages, [], 'DOM handling only suppresses native behavior');

            const binding = require('../package.json').contributes.keybindings.find(item => item.command === 'manulDown.copyAsMarkdown');
            assert.equal(binding.key, 'ctrl+shift+c');
            assert.equal(binding.mac, 'cmd+shift+c');
            assert.equal(binding.when, "activeCustomEditorId == 'manulDown.editor' && manulDown.editorTextFocus");
            const extensionSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'extension.ts'), 'utf8');
            const start = extensionSource.indexOf('    const copyAsMarkdownCommand =');
            const end = extensionSource.indexOf('    context.subscriptions.push(copyAsMarkdownCommand);', start);
            const source = require('typescript').transpileModule(extensionSource.slice(start, end), {}).outputText;
            let executeCommand;
            new Function('vscode', 'provider', source)({
                commands: { registerCommand(id, callback) { assert.equal(id, binding.command); executeCommand = callback; } }
            }, { postMessageToActiveEditor: message => shortcut.receive(message) });
            executeCommand(binding.args);
            assert.deepEqual(shortcut.messages, [{ type: 'copyMarkdown', html: '<p><strong>selected</strong></p>' }]);
            assert.equal(shortcut.getCopySequence(), 1, 'Markdown copy cancels an older pending image copy');

            for (const properties of [
                { key: 'c', ...modifier },
                { key: 'c', shiftKey: true, ...(isMac ? { ctrlKey: true } : { metaKey: true }) },
                { key: 'c', shiftKey: true, altKey: true, ...modifier },
                { key: 'c', shiftKey: true, metaKey: true, ctrlKey: true },
                { key: 'x', shiftKey: true, ...modifier }
            ]) assert.deepEqual(shortcut.key(properties), { handled: false, prevented: false });
        });
    });
}

test('shortcut commands do nothing without a selection, during composition or after focus leaves the body', async () => {
    await withFixture('<p>text</p><input>', f => {
        const shortcut = shortcutFixture(f);
        const command = { type: 'copyAsMarkdown', fromShortcut: true };
        assert.deepEqual(shortcut.key({ key: 'C', metaKey: true, shiftKey: true }), { handled: true, prevented: true });
        shortcut.receive(command);
        shortcut.select(f.range(f.editor.firstChild.firstChild, 1, 1));
        shortcut.receive(command);
        shortcut.select(f.range(f.editor.firstChild.firstChild));
        shortcut.focus(f.editor.querySelector('input'));
        shortcut.receive(command);
        shortcut.focus(f.editor, false);
        shortcut.receive(command);
        shortcut.focus(f.editor);
        shortcut.setComposing(true);
        shortcut.receive(command);
        assert.deepEqual(shortcut.messages, []);
    });
});

for (const markersOnly of [false, true]) {
    test(`copy and paste keeps rendered literal Markdown${markersOnly ? ' with only HTML clipboard markers' : ' with custom clipboard types'}`, async () => {
        const html = '<ul><li><strong>bold</strong> [x](u) `hello` ![literal](../secret.png) https://example.test ' +
            '<a href="real.md">real link</a> <code>real code</code></li></ul>';
        await withFixture(html, f => {
            const clipboard = clipboardPasteFixture(f);
            const expectedText = f.editor.textContent;
            assert.equal(clipboard.copy().defaultPrevented, true);
            assert.equal(clipboard.data.get('application/x-manuldown-editor-html'), html);
            if (markersOnly) clipboard.forgetCustomTypes();
            f.editor.innerHTML = '<p><br></p>';

            assert.equal(clipboard.paste().defaultPrevented, true);

            assert.equal(f.editor.textContent, expectedText);
            assert.equal(f.editor.querySelector('strong').textContent, 'bold');
            assert.equal(f.editor.querySelectorAll('a').length, 1);
            assert.equal(f.editor.querySelector('a').getAttribute('href'), 'real.md');
            assert.equal(f.editor.querySelectorAll('code').length, 1);
            assert.equal(f.editor.querySelector('code').textContent, 'real code');
            assert.ok(!f.editor.querySelector('img'));
            assert.deepEqual(clipboard.imagePolicyCalls, []);
            assert.deepEqual(clipboard.messages, []);
        });
    });
}

for (const markersOnly of [false, true]) {
    for (const selected of ['text', 'partial text', 'code contents', 'code element', 'mixed prose']) {
        test(`copy and paste retains inline code (${selected}, ${markersOnly ? 'HTML markers' : 'custom types'})`, async () => {
            await withFixture('<p>before <code>code value</code> after</p>', f => {
                const clipboard = clipboardPasteFixture(f);
                const code = f.editor.querySelector('code');
                const paragraph = code.parentElement;
                const target = selected === 'code contents' ? code
                    : /^(code element|mixed prose)$/.test(selected) ? paragraph : code.firstChild;
                const partial = selected === 'partial text';
                const expectedCode = partial ? 'value' : 'code value';
                const expectedHtml = selected === 'mixed prose'
                    ? 'before <code>code value</code> after' : `<code>${expectedCode}</code>`;
                const start = partial ? 5 : selected === 'code element' ? 1 : 0;
                const end = partial ? 10 : selected === 'code element' ? 2 : undefined;
                const original = f.editor.innerHTML;

                assert.equal(clipboard.copy(target, start, end).defaultPrevented, true);
                assert.equal(f.editor.innerHTML, original, 'copy must not change the source');
                assert.equal(clipboard.data.get('application/x-manuldown-editor-html'), expectedHtml);
                assert.equal(clipboard.data.get('text/plain'), selected === 'mixed prose'
                    ? 'before code value after' : expectedCode);
                if (markersOnly) clipboard.forgetCustomTypes();
                f.editor.innerHTML = '<p>left  right</p>';

                assert.equal(clipboard.paste(f.editor.firstChild.firstChild, 5).defaultPrevented, true);
                assert.equal(f.editor.innerHTML, `<p>left ${expectedHtml} right</p>`);
            });
        });
    }
}

test('cut and paste retains a partial inline code without copying unselected source metadata', async () => {
    await withFixture('<h2>before <code data-mdw-opaque-source="hidden" data-mdw-opaque-kind="raw-html-inline" data-mdw-code-leading="2020" data-mdw-code-trailing="2020">code value</code> after</h2>', f => {
        const clipboard = clipboardPasteFixture(f);
        const text = f.editor.querySelector('code').firstChild;
        assert.equal(clipboard.cut(text, 5, 10).defaultPrevented, true);
        assert.equal(f.editor.querySelector('code').textContent, 'code ');
        assert.equal(clipboard.data.get('application/x-manuldown-editor-html'), '<code>value</code>');
        assert.equal(clipboard.data.get('text/plain'), 'value');

        f.editor.innerHTML = '<p><br></p>';
        assert.equal(clipboard.paste(f.editor.firstChild, 0, 1).defaultPrevented, true);
        assert.equal(f.editor.innerHTML, '<p><code>value</code></p>');
    });
});

test('inline-code copies remove editor caret anchors while retaining user zero-width text and literal Markdown', async () => {
    await withFixture('<p>\u200b<code>\u200bA\u200bB\u2060 **literal** https://example.test `literal`</code>\u200b</p>', f => {
        const paragraph = f.editor.firstChild;
        for (const text of [paragraph.firstChild, paragraph.lastChild, paragraph.querySelector('code').firstChild]) {
            text.mdwCaretAnchor = { character: '\u200b', text: text.textContent, offset: 0 };
        }
        const clipboard = clipboardPasteFixture(f);
        const expected = 'A\u200bB\u2060 **literal** https://example.test `literal`';
        assert.equal(clipboard.copy(paragraph).defaultPrevented, true);
        assert.equal(clipboard.data.get('application/x-manuldown-editor-html'), `<code>${expected}</code>`);
        assert.equal(clipboard.data.get('text/plain'), expected);
        f.editor.innerHTML = '<p><br></p>';

        clipboard.paste(f.editor.firstChild, 0, 1);
        assert.equal(f.editor.innerHTML, `<p><code>${expected}</code></p>`);
    });
});

test('pasting a copied inline code inside another code inserts its literal text', async () => {
    await withFixture('<p><code>source</code></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        assert.equal(clipboard.copy(f.editor.querySelector('code').firstChild).defaultPrevented, true);
        f.editor.innerHTML = '<p><code>target </code></p>';
        const text = f.editor.querySelector('code').firstChild;

        assert.equal(clipboard.paste(text, text.length).defaultPrevented, true);
        assert.equal(f.editor.innerHTML, '<p><code>target source</code></p>');
    });
});

test('single-line code-block copies retain the native clipboard behavior', async () => {
    for (const selected of ['text', 'code contents', 'pre contents', 'pre element']) {
        await withFixture('<pre><code>code value</code></pre>', f => {
            const clipboard = clipboardPasteFixture(f);
            const code = f.editor.querySelector('code');
            const target = selected === 'text' ? code.firstChild : selected === 'code contents' ? code
                : selected === 'pre contents' ? code.parentElement : f.editor;
            assert.equal(clipboard.copy(target).defaultPrevented, false);
            assert.equal(clipboard.data.size, 0);
        });
    }
});

for (const nativeDelete of ['returns false', 'throws', 'returns true without deleting']) {
    test(`cut removes selected list text when native delete ${nativeDelete}`, async () => {
        await withFixture('<ul><li>before selected after</li><li>keep</li></ul>', f => {
            let deleteCalls = 0;
            const clipboard = clipboardPasteFixture(f, {
                execCommand(command) {
                    assert.equal(command, 'delete');
                    deleteCalls++;
                    if (nativeDelete === 'throws') throw new Error('nested command unavailable');
                    return nativeDelete === 'returns true without deleting';
                },
            });
            const text = f.editor.querySelector('li').firstChild;
            const event = clipboard.cut(text, 7, 15);
            assert.equal(event.defaultPrevented, true);
            assert.equal(deleteCalls, 1);
            assert.equal(clipboard.data.get('text/plain'), 'selected');
            assert.equal(f.editor.innerHTML, '<ul><li>before  after</li><li>keep</li></ul>');
            const caret = f.window.getSelection().getRangeAt(0);
            assert.equal(caret.collapsed, true);
            assert.equal(caret.startContainer, text);
            assert.equal(caret.startOffset, 7);
        });
    });
}

test('cut falls back for selected paragraphs and multiline code without deleting adjacent content', async () => {
    for (const code of [false, true]) {
        await withFixture(code
            ? '<pre><code>before\nselected\nlines\nafter</code></pre>'
            : '<p>before</p><p>selected</p><p>lines</p><p>after</p>', f => {
            const clipboard = clipboardPasteFixture(f);
            const target = code ? f.editor.querySelector('code').firstChild : f.editor;
            clipboard.cut(target, code ? 7 : 1, code ? 22 : 3);
            assert.equal(clipboard.data.get('text/plain'), 'selected\nlines');
            assert.equal(f.editor.innerHTML, code
                ? '<pre><code>before\nafter</code></pre>'
                : '<p>before</p><p>after</p>');
        });
    }
});

test('cut never repeats a native deletion even if the command reports failure', async () => {
    await withFixture('<ul><li>before selected after</li></ul>', f => {
        const text = f.editor.querySelector('li').firstChild;
        const clipboard = clipboardPasteFixture(f, {
            execCommand() {
                text.deleteData(7, 8);
                return false;
            },
        });
        clipboard.cut(text, 7, 15);
        assert.equal(f.editor.innerHTML, '<ul><li>before  after</li></ul>');
        assert.equal(clipboard.data.get('text/plain'), 'selected');
    });
});

test('cut keeps ordinary inline text on the native clipboard path', async () => {
    await withFixture('<p>before selected after</p>', f => {
        const clipboard = clipboardPasteFixture(f, { execCommand() { assert.fail('native cut owns deletion'); } });
        assert.equal(clipboard.cut(f.editor.firstChild.firstChild, 7, 15).defaultPrevented, false);
        assert.equal(clipboard.data.size, 0);
        assert.equal(f.editor.textContent, 'before selected after');
    });
});

test('cut ignores a collapsed caret next to an image and selections outside the editor', async () => {
    await withFixture('<p><img src="one.png" alt="picture"></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        const original = f.editor.innerHTML;
        assert.equal(clipboard.cut(f.editor.firstChild, 0, 0).defaultPrevented, false);
        const outside = f.document.getElementById('outside');
        outside.textContent = 'outside\nselected';
        assert.equal(clipboard.cut(outside.firstChild, 0, outside.textContent.length).defaultPrevented, false);
        assert.equal(clipboard.data.size, 0);
        assert.equal(f.editor.innerHTML, original);
    });
});

test('cut in a nested input leaves the editor selection and clipboard to the input', async () => {
    await withFixture('<ul><li>selected</li></ul><textarea>input text</textarea>', f => {
        const clipboard = clipboardPasteFixture(f);
        const original = f.editor.innerHTML;
        const text = f.editor.querySelector('li').firstChild;
        assert.equal(clipboard.cut(text, 0, text.length, f.editor.querySelector('textarea')).defaultPrevented, false);
        assert.equal(clipboard.data.size, 0);
        assert.equal(f.editor.innerHTML, original);
    });
});

test('image cut keeps the original image path and deletes only the selected image', async () => {
    await withFixture('<p>before<img src="resolved.png" data-md-path="images/one.png" alt="picture">after</p>', f => {
        const clipboard = clipboardPasteFixture(f, { execCommand() { assert.fail('image cut deletes the range directly'); } });
        assert.equal(clipboard.cut(f.editor.firstChild, 1, 2).defaultPrevented, true);
        assert.match(clipboard.data.get('text/html'), /data-md-path="images\/one.png"/);
        assert.equal(f.editor.innerHTML, '<p>beforeafter</p>');
    });
});

test('a fallback cut can be undone and redone as one edit', async () => {
    const { StateManager } = await historyModule;
    await withFixture('<ul><li>before selected after</li></ul>', f => {
        f.editor.focus = () => {};
        const original = f.editor.innerHTML;
        const history = new StateManager(f.editor, {});
        history.seedState();
        const clipboard = clipboardPasteFixture(f, { stateManager: history });
        clipboard.cut(f.editor.querySelector('li').firstChild, 7, 15);
        const afterCut = '<ul><li>before  after</li></ul>';
        assert.equal(f.editor.innerHTML, afterCut);
        history.performUndo(() => {});
        history.flushPendingHistoryRestore();
        assert.equal(f.editor.innerHTML, original);
        history.performRedo(() => {});
        history.flushPendingHistoryRestore();
        assert.equal(f.editor.innerHTML, afterCut);
    });
});

test('an altered internal clipboard payload still follows untrusted Markdown conversion', async () => {
    await withFixture('<ul><li><strong>bold</strong> [x](u) `hello`</li></ul>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.copy();
        // Exact local provenance requires matching both HTML and plain text.
        const changed = clipboard.data.get('text/plain') + ' changed';
        clipboard.data.set('text/plain', changed);
        clipboard.data.set('application/x-manuldown-editor-plain-text', changed);
        f.editor.innerHTML = '<p><br></p>';

        assert.equal(clipboard.paste().defaultPrevented, true);

        assert.equal(f.editor.querySelector('a').getAttribute('href'), 'u');
        assert.equal(f.editor.querySelector('code').textContent, 'hello');
        assert.equal(f.editor.querySelector('strong').textContent, 'bold');
    });
});

test('external Office rich text retains its Markdown conversion and URL linking', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/html', '<p class="MsoNormal"><strong>bold</strong> [x](u) `hello` https://example.test</p>');
        clipboard.data.set('text/plain', 'bold [x](u) `hello` https://example.test');

        assert.equal(clipboard.paste().defaultPrevented, true);

        assert.equal(f.editor.querySelector('strong').textContent, 'bold');
        assert.equal(f.editor.querySelector('code').textContent, 'hello');
        assert.deepEqual(Array.from(f.editor.querySelectorAll('a'), link => link.getAttribute('href')),
            ['u', 'https://example.test']);
    });
});

test('forged internal image HTML cannot gain provenance from the literal-preserving path', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('application/x-manuldown-editor-html', '<p><img src="file:///private/secret.png"></p>');
        clipboard.data.set('text/plain', 'image copy');

        assert.equal(clipboard.paste().defaultPrevented, true);

        assert.equal(f.editor.textContent, 'image copy');
        assert.ok(!f.editor.querySelector('img'));
        assert.deepEqual(clipboard.imagePolicyCalls, []);
        assert.deepEqual(clipboard.messages, []);
    });
});

test('external list HTML keeps its images and formatting ahead of plain-text list parsing', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        const first = 'data:image/png;base64,b25l';
        const second = 'data:image/png;base64,dHdv';
        clipboard.data.set('text/html', `<ul><li><strong>first</strong><img src="${first}"></li><li>second<img src="${second}"></li></ul>`);
        clipboard.data.set('text/plain', '- first\n- second');
        assert.equal(clipboard.paste().defaultPrevented, true);
        assert.equal(f.editor.querySelectorAll('li').length, 2);
        assert.equal(f.editor.querySelector('strong').textContent, 'first');
        assert.deepEqual(clipboard.messages.map(message => message.dataUrl), [first, second]);
        assert.equal(f.editor.querySelectorAll('img').length, 2, 'images remain intact until their files exist');
        for (const [index, message] of [...clipboard.messages].entries()) {
            clipboard.receive({ type: 'insertImage', requestId: message.requestId,
                markdownPath: `images/doc/picture-${index + 1}.png`, alt: message.altText });
        }
        assert.deepEqual(Array.from(f.editor.querySelectorAll('img'), image => image.getAttribute('data-md-path')),
            ['images/doc/picture-1.png', 'images/doc/picture-2.png']);
        assert.ok(!f.editor.innerHTML.includes('base64'));
    });
});

test('embedded rich-text images become relative file paths without changing their order or metadata', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/html', '<p>before<img src="data:image/png;base64,b25l" alt="first" title="Caption" width="240" height="120">between<img src="data:image/png;base64,dHdv" alt="second">after</p>');
        clipboard.data.set('text/plain', 'beforebetweenafter');
        clipboard.paste();
        const requests = [...clipboard.messages];
        assert.deepEqual(requests.map(message => [message.type, message.mimeType, message.altText]),
            [['saveImage', 'image/png', 'first'], ['saveImage', 'image/png', 'second']]);
        assert.equal(f.editor.textContent, 'beforebetweenafter');
        assert.equal(f.editor.querySelectorAll('img').length, 2);
        for (const message of requests.reverse()) {
            clipboard.receive({ type: 'insertImage', requestId: message.requestId,
                markdownPath: `images/doc/${message.altText}.png`, alt: message.altText });
        }
        const images = Array.from(f.editor.querySelectorAll('img'));
        assert.deepEqual(images.map(image => image.getAttribute('data-md-path')),
            ['images/doc/first.png', 'images/doc/second.png']);
        assert.deepEqual(['title', 'width', 'height'].map(name => images[0].getAttribute(name)),
            ['Caption', '240', '120']);
        assert.equal(f.editor.textContent, 'beforebetweenafter');
        assert.ok(!f.editor.innerHTML.includes('base64'));
    });
});

test('embedded images in pasted Markdown are also saved as files', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/plain', 'before ![picture](data:image/png;base64,cG5n) after');
        clipboard.paste();
        assert.equal(clipboard.messages.length, 1);
        assert.equal(clipboard.messages[0].type, 'saveImage');
        assert.equal(clipboard.messages[0].altText, 'picture');
        assert.equal(f.editor.querySelectorAll('img').length, 1);
        clipboard.receive({ type: 'insertImage', requestId: clipboard.messages[0].requestId,
            markdownPath: 'images/doc/doc.png', alt: 'picture' });
        assert.equal(f.editor.querySelector('img').getAttribute('data-md-path'), 'images/doc/doc.png');
        assert.equal(f.editor.textContent, 'before  after');
        assert.ok(!f.editor.innerHTML.includes('base64'));
    });
});

test('failed image file writes retain the original pasted image without retrying', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        const original = '<p>before<img src="data:image/png;base64,cG5n" alt="picture">after</p>';
        clipboard.data.set('text/html', original);
        clipboard.data.set('text/plain', 'beforeafter');
        clipboard.paste();
        clipboard.receive({ type: 'imageInsertFailed', requestId: clipboard.messages[0].requestId });
        const copy = f.editor.cloneNode(true);
        copy.querySelector('img').removeAttribute('data-mdw-image-import-id');
        assert.equal(copy.innerHTML, original);
        assert.equal(clipboard.messages.length, 1);
    });
});

for (const timing of ['before undo', 'after undo', 'after another edit']) {
    test(`embedded image normalization is part of the paste history: response ${timing}`, async () => {
        const [{ StateManager }, { DOMUtils }] = await Promise.all([historyModule, domUtilsModule]);
        await withFixture('<p><br></p>', f => {
            f.editor.focus = () => {};
            const domUtils = new DOMUtils(f.editor);
            const history = new StateManager(f.editor, {}, {
                getComparableHtml: () => domUtils.getCleanedHTML({ historyComparable: true }),
            });
            history.seedState();
            const clipboard = clipboardPasteFixture(f, { stateManager: history });
            clipboard.data.set('text/html', '<p>new text<img src="data:image/png;base64,cG5n" alt="picture"></p>');
            clipboard.data.set('text/plain', 'new text');
            clipboard.paste();
            assert.ok(!domUtils.getCleanedHTML().includes('data-mdw-image-import-id'));
            const request = clipboard.messages.find(message => message.type === 'saveImage');
            if (timing === 'after undo') {
                history.performUndo(() => {});
                history.flushPendingHistoryRestore();
            }
            if (timing === 'after another edit') {
                history.saveState();
                f.editor.querySelector('p').appendChild(f.document.createTextNode(' typed'));
                history.commitStateAfterChange();
            }
            clipboard.receive({ type: 'insertImage', requestId: request.requestId, markdownPath: 'images/doc/doc.png', src: 'data:image/png;base64,cG5n', alt: 'picture' });
            if (timing === 'after undo') {
                assert.ok(!f.editor.querySelector('img'), 'a late response must not resurrect an undone paste');
                history.performRedo(() => {});
                history.flushPendingHistoryRestore();
            }
            if (timing === 'after another edit') {
                history.performUndo(() => {});
                history.flushPendingHistoryRestore();
                assert.equal(f.editor.textContent, 'new text');
            }
            assert.equal(f.editor.querySelector('img').getAttribute('data-md-path'), 'images/doc/doc.png');
            history.performUndo(() => {});
            history.flushPendingHistoryRestore();
            assert.equal(f.editor.innerHTML, '<p><br></p>', 'one Undo removes the paste, with no intermediate Base64 state');
            history.performRedo(() => {});
            history.flushPendingHistoryRestore();
            assert.equal(f.editor.querySelector('img').getAttribute('data-md-path'), 'images/doc/doc.png');
            assert.ok(!f.editor.innerHTML.includes('data-mdw-image-import-id'));
            assert.equal(history.undoHistoryBytes, history.undoStack.reduce((sum, state) => sum + history.getStateByteSize(state), 0));
            assert.equal(history.redoHistoryBytes, history.redoStack.reduce((sum, state) => sum + history.getStateByteSize(state), 0));
        });
    });
}

test('multiple image responses in reverse order remain one paste Undo step', async () => {
    const [{ StateManager }, { DOMUtils }] = await Promise.all([historyModule, domUtilsModule]);
    await withFixture('<p><br></p>', f => {
        f.editor.focus = () => {};
        const domUtils = new DOMUtils(f.editor);
        const history = new StateManager(f.editor, {}, { getComparableHtml: () => domUtils.getCleanedHTML({ historyComparable: true }) });
        history.seedState();
        const clipboard = clipboardPasteFixture(f, { stateManager: history });
        clipboard.data.set('text/html', '<p>text<img src="data:image/png;base64,b25l" alt="one"><img src="data:image/png;base64,dHdv" alt="two"></p>');
        clipboard.data.set('text/plain', 'text');
        clipboard.paste();
        for (const request of [...clipboard.messages].reverse()) {
            clipboard.receive({ type: 'insertImage', requestId: request.requestId,
                markdownPath: `images/doc/${request.altText}.png`, alt: request.altText });
        }
        const snapshot = domUtils.getCleanedHTML({ canonicalImages: true });
        assert.ok(!snapshot.includes('base64') && !snapshot.includes('data-mdw-image-import-id'));
        history.performUndo(() => {});
        history.flushPendingHistoryRestore();
        assert.equal(f.editor.innerHTML, '<p><br></p>');
        history.performRedo(() => {});
        history.flushPendingHistoryRestore();
        assert.deepEqual(Array.from(f.editor.querySelectorAll('img'), image => image.getAttribute('data-md-path')),
            ['images/doc/one.png', 'images/doc/two.png']);
    });
});

test('copying a file-backed image with an embedded display source reuses its Markdown path', async () => {
    await withFixture('<p>before<img src="data:image/png;base64,cG5n" data-md-path="images/doc/existing.png" alt="picture">after</p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.copy();
        f.editor.innerHTML = '<p><br></p>';
        clipboard.paste();
        assert.equal(f.editor.querySelector('img').getAttribute('data-md-path'), 'images/doc/existing.png');
        assert.deepEqual(clipboard.messages, [], 'existing files must not be duplicated');
    });
});

test('a trusted local copy preserves a live TOC as one noneditable object', async () => {
    await withFixture('<div data-mdw-toc="true" contenteditable="false" data-mdw-toc-max-level="5"><ul><li><a href="#one">One</a></li></ul></div>', f => {
        const clipboard = clipboardPasteFixture(f);
        assert.equal(clipboard.copy().defaultPrevented, true);
        f.editor.innerHTML = '<p><br></p>';
        assert.equal(clipboard.paste().defaultPrevented, true);
        const block = f.editor.querySelector('[data-mdw-toc="true"]');
        assert.ok(block);
        assert.equal(block.getAttribute('contenteditable'), 'false');
        assert.equal(block.getAttribute('data-mdw-toc-max-level'), '5');
        assert.equal(f.editor.querySelectorAll('[data-mdw-toc]').length, 1);
    });
});

test('a trusted local copy preserves callout syntax metadata and editable rich content', async () => {
    await withFixture('', f => {
        const block = f.calloutManager.createBlock({ header: ':::note warn', footer: ':::',
            format: 'container', type: 'warn', variant: 'warning', title: 'Warning' });
        block.querySelector('.mdw-callout-content').innerHTML = '<p><strong>Body</strong></p><ul><li>Item</li></ul>';
        f.editor.appendChild(block);
        const clipboard = clipboardPasteFixture(f);
        assert.equal(clipboard.copy().defaultPrevented, true);
        f.editor.innerHTML = '<p><br></p>';
        assert.equal(clipboard.paste().defaultPrevented, true);
        const restored = f.editor.querySelector('[data-mdw-callout="true"]');
        assert.ok(restored);
        assert.equal(Buffer.from(restored.getAttribute('data-mdw-callout-header'), 'base64').toString(), ':::note warn');
        assert.equal(restored.getAttribute('data-mdw-callout-format'), 'container');
        assert.equal(restored.querySelector('.mdw-callout-title').getAttribute('contenteditable'), 'false');
        assert.equal(restored.querySelectorAll('.mdw-callout-title').length, 1);
        assert.equal(restored.querySelector('.mdw-callout-content strong').textContent, 'Body');
        assert.equal(restored.querySelector('li').textContent, 'Item');
        assert.equal(restored.querySelector('.mdw-callout-content').getAttribute('contenteditable'), null);
    });
});

for (const mixed of [false, true]) {
    test(`pasted GitHub IMPORTANT and CAUTION become separate editable callouts${mixed ? ' among ordinary paragraphs' : ''}`, async () => {
        await withFixture('<p><br></p>', f => {
            const source = '> [!IMPORTANT]\n> 重要な**情報**です。\n\n> [!CAUTION]\n> 注意事項です。';
            const clipboard = clipboardPasteFixture(f);
            clipboard.data.set('text/plain', mixed ? 'Before.\n\n' + source + '\n\nAfter.' : source);
            assert.equal(clipboard.paste().defaultPrevented, true);
            const blocks = f.editor.querySelectorAll('[data-mdw-callout="true"]');
            assert.equal(blocks.length, 2);
            assert.equal(blocks[0].getAttribute('data-mdw-callout-type'), 'IMPORTANT');
            assert.equal(blocks[0].getAttribute('data-mdw-callout-variant'), 'important');
            assert.equal(blocks[0].querySelector('strong').textContent, '情報');
            assert.equal(blocks[1].getAttribute('data-mdw-callout-type'), 'CAUTION');
            assert.equal(blocks[1].getAttribute('data-mdw-callout-variant'), 'caution');
            assert.equal(blocks[1].querySelector('.mdw-callout-content p').textContent, '注意事項です。');
            for (const block of blocks) {
                assert.equal(block.querySelector('.mdw-callout-title').getAttribute('contenteditable'), 'false');
                assert.notEqual(block.lastElementChild.getAttribute('contenteditable'), 'false');
            }
            if (mixed) {
                assert.equal(f.editor.firstElementChild.textContent, 'Before.');
                assert.equal(f.editor.lastElementChild.textContent, 'After.');
            } else {
                const caret = f.window.getSelection().getRangeAt(0);
                assert.ok(blocks[1].lastElementChild.contains(caret.startContainer));
                assert.equal(caret.collapsed, true);
            }
        });
    });
}

for (const source of [
    '[!IMPORTANT]\\\n重要な情報です。\n\n[!CAUTION]\\\n注意事項です。',
    '> [!UNKNOWN]\n> Body',
    '> [!IMPORTANT]\\\n> Body',
    '```markdown\n> [!IMPORTANT]\n> Body\n```',
    '    > [!IMPORTANT]\n    > Body',
    '> `[!IMPORTANT]`\n> Body',
    '> Before [!IMPORTANT]\n> Body',
]) {
    test(`pasting literal or unsupported alert-like text does not create callouts: ${source.split('\n')[0]}`, async () => {
        await withFixture('<p><br></p>', f => {
            const clipboard = clipboardPasteFixture(f);
            clipboard.data.set('text/plain', source);
            clipboard.paste();
            assert.equal(!!f.editor.querySelector('[data-mdw-callout]'), false);
            assert.match(f.editor.textContent, /IMPORTANT|UNKNOWN/);
            if (source.startsWith('```')) assert.match(f.editor.querySelector('pre code').textContent, /> \[!IMPORTANT\]/);
        });
    });
}

test('a pasted empty callout leaves the caret inside its editable paragraph', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/plain', '> [!IMPORTANT]');
        clipboard.paste();
        const body = f.editor.querySelector('.mdw-callout-content');
        assert.ok(body.querySelector('p br'));
        assert.ok(body.contains(f.window.getSelection().getRangeAt(0).startContainer));
    });
});

for (const spec of [
    { header: ':::note alert', footer: ':::', format: 'container', type: 'alert', variant: 'caution', title: 'alert' },
    { header: '> [!warning]- 日本語のタイトル', footer: '', format: 'quote', type: 'warning', variant: 'warning', title: '日本語のタイトル' },
    { header: ':::message alert', footer: ':::', format: 'container', type: 'alert', variant: 'caution', title: 'alert' },
    { header: '::::danger[Custom title]', footer: '::::', format: 'container', type: 'danger', variant: 'caution', title: 'Custom title' },
    { header: '{% hint style="danger" %}', footer: '{% endhint %}', format: 'gitbook', type: 'danger', variant: 'caution', title: 'danger' },
    { header: '```{tip} 提示', footer: '```', format: 'myst', type: 'tip', variant: 'tip', title: '提示' },
    { header: '::: {.callout-warning title="Attention"}', footer: ':::', format: 'quarto', type: 'warning', variant: 'warning', title: 'Attention' },
    { header: '???+ warning "Custom title"', footer: '', format: 'mkdocs', type: 'warning', variant: 'warning', title: 'Custom title' },
]) {
    test(`copying a callout into another document retains its syntax and literal rich text: ${spec.header}`, async () => {
        let data;
        await withFixture('', f => {
            const block = f.calloutManager.createBlock(spec);
            block.setAttribute('data-mdw-callout-source', Buffer.from('untrusted hidden source').toString('base64'));
            block.lastElementChild.innerHTML = '<p><strong>Body</strong> [literal](https://example.com) `literal` ![literal](../secret.png)</p>' +
                '<ul><li>Item</li></ul><pre><code>code</code></pre>';
            f.editor.appendChild(block);
            const clipboard = clipboardPasteFixture(f);
            assert.equal(clipboard.copy().defaultPrevented, true);
            data = new Map(clipboard.data);
        });
        await withFixture('<p><br></p>', f => {
            const clipboard = clipboardPasteFixture(f);
            data.forEach((value, key) => clipboard.data.set(key, value));
            assert.equal(clipboard.paste().defaultPrevented, true);
            const block = f.editor.querySelector('[data-mdw-callout="true"]');
            assert.ok(block);
            assert.equal(Buffer.from(block.getAttribute('data-mdw-callout-header'), 'base64').toString(), spec.header);
            assert.equal(Buffer.from(block.getAttribute('data-mdw-callout-footer'), 'base64').toString(), spec.footer);
            assert.equal(block.getAttribute('data-mdw-callout-type'), spec.type);
            assert.equal(block.getAttribute('data-mdw-callout-variant'), spec.variant);
            assert.equal(block.hasAttribute('data-mdw-callout-source'), false);
            assert.equal(block.querySelector('.mdw-callout-title').textContent, spec.title);
            const body = block.querySelector('.mdw-callout-content');
            assert.equal(body.querySelector('strong').textContent, 'Body');
            assert.match(body.querySelector('p').textContent, /\[literal\]\(https:\/\/example\.com\) `literal` !\[literal\]\(\.\.\/secret\.png\)/);
            assert.equal(!!body.querySelector('a,img'), false);
            assert.equal(body.querySelector('li').textContent, 'Item');
            assert.equal(body.querySelector('pre code').textContent, 'code');
            assert.equal(clipboard.imagePolicyCalls.length, 0);
        });
    });
}

for (const bodyHtml of ['<p><br></p>', '<p>Body</p><p><br></p>']) {
    for (const anotherDocument of [false, true]) {
        test(`pasting a callout ends in its empty editable paragraph (${anotherDocument ? 'another' : 'same'} document): ${bodyHtml}`, async () => {
            let data;
            const check = f => {
                const block = f.editor.querySelector('[data-mdw-callout="true"]');
                const paragraph = block.querySelector('.mdw-callout-content').lastElementChild;
                const range = f.window.getSelection().getRangeAt(0);
                assert.ok(range.startContainer === paragraph || paragraph.contains(range.startContainer));
                const element = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
                assert.equal(element.closest('[contenteditable="false"]'), null);
                assert.equal(range.collapsed, true);
            };
            await withFixture('', f => {
                const block = f.calloutManager.createBlock({ header: ':::note info', footer: ':::', format: 'container', type: 'info', variant: 'note', title: 'info' });
                block.lastElementChild.innerHTML = bodyHtml;
                f.editor.appendChild(block);
                const clipboard = clipboardPasteFixture(f);
                clipboard.copy();
                data = new Map(clipboard.data);
                if (!anotherDocument) { clipboard.paste(); check(f); }
            });
            if (anotherDocument) await withFixture('<p><br></p>', f => {
                const clipboard = clipboardPasteFixture(f);
                data.forEach((value, key) => clipboard.data.set(key, value));
                clipboard.paste(); check(f);
            });
        });
    }
}

test('copied callout metadata cannot restore hidden source or bypass HTML sanitization in another document', async () => {
    await withFixture('<p><br></p>', f => {
        const block = f.calloutManager.createBlock({ header: ':::note warn', footer: ':::', format: 'container', type: 'warn', variant: 'warning', title: 'warn' });
        block.setAttribute('data-mdw-callout-source', Buffer.from('<script>hidden()</script>').toString('base64'));
        block.lastElementChild.innerHTML = '<p onclick="bad()">Visible<script>bad()</script><a href="javascript:bad()"> link</a>' +
            '<code data-mdw-opaque-source="c2VjcmV0" data-mdw-opaque-kind="raw-html-inline"> literal</code></p>';
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/html', block.outerHTML);
        clipboard.data.set('application/x-manuldown-editor-html', block.outerHTML);
        clipboard.data.set('text/plain', 'warn\nVisible link literal');
        clipboard.paste();
        const restored = f.editor.querySelector('[data-mdw-callout="true"]');
        assert.ok(restored);
        assert.equal(restored.hasAttribute('data-mdw-callout-source'), false);
        assert.equal(!!restored.querySelector('script,[onclick],[data-mdw-opaque-source],a[href]'), false);
        assert.match(restored.textContent, /Visible link literal/);
        assert.doesNotMatch(restored.textContent, /hidden|bad\(\)|secret/);
    });
});

test('invalid callout declarations or extra visible content fall back to sanitized ordinary HTML', async () => {
    for (const change of [
        block => block.setAttribute('data-mdw-callout-header', Buffer.from(':::unknown').toString('base64')),
        block => block.setAttribute('data-mdw-callout-footer', Buffer.from('::: extra').toString('base64')),
        block => { block.firstElementChild.textContent = 'Different title'; },
        block => { const p = block.ownerDocument.createElement('p'); p.textContent = 'Extra'; block.appendChild(p); },
    ]) await withFixture('<p><br></p>', f => {
        const block = f.calloutManager.createBlock({ header: ':::note warn', footer: ':::', format: 'container', type: 'warn', variant: 'warning', title: 'warn' });
        block.lastElementChild.innerHTML = '<p>Body</p>';
        change(block);
        const text = block.textContent;
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/html', block.outerHTML);
        clipboard.data.set('application/x-manuldown-editor-html', block.outerHTML);
        clipboard.data.set('text/plain', text);
        clipboard.paste();
        assert.equal(!!f.editor.querySelector('[data-mdw-callout]'), false);
        assert.equal(f.editor.textContent, text);
    });
});

test('copying part of a callout body exports only its selected rich text', async () => {
    await withFixture('<div class="mdw-callout" data-mdw-callout="true"><div class="mdw-callout-title" contenteditable="false">Warning</div>' +
        '<div class="mdw-callout-content"><p><strong>Body text</strong></p></div></div>', f => {
        const copied = f.copy(f.range(f.editor.querySelector('strong').firstChild, 0, 4));
        assert.equal(copied, '<p><strong>Body</strong></p>');
        assert.doesNotMatch(copied, /Warning|callout|data-mdw/);
    });
});

test('untrusted clipboard HTML cannot create a live TOC or hide its text as readonly metadata', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/html', '<div data-mdw-toc="true" contenteditable="false"><ul><li><a href="#one">One</a></li></ul></div>');
        clipboard.data.set('text/plain', 'One');
        clipboard.paste();
        assert.ok(!f.editor.querySelector('[data-mdw-toc]'));
        assert.ok(!f.editor.querySelector('[contenteditable="false"]'));
        assert.equal(f.editor.textContent, 'One');
    });
});

test('an image removed before its file write finishes is not inserted again', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/html', '<p>before<img src="data:image/png;base64,cG5n">after</p>');
        clipboard.data.set('text/plain', 'beforeafter');
        clipboard.paste();
        f.editor.innerHTML = '<p>undone</p>';
        clipboard.receive({ type: 'insertImage', requestId: clipboard.messages[0].requestId,
            markdownPath: 'images/doc/doc.png', alt: 'image' });
        assert.equal(f.editor.innerHTML, '<p>undone</p>');
    });
});

test('moving or resizing a pasted image during its file write preserves the latest edits', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/html', '<p>before<img src="data:image/png;base64,cG5n" alt="picture">after</p>');
        clipboard.data.set('text/plain', 'beforeafter');
        clipboard.paste();
        const original = f.editor.querySelector('img');
        const destination = f.document.createElement('p');
        destination.appendChild(original);
        f.editor.firstChild.remove();
        f.editor.appendChild(destination);
        original.setAttribute('width', '320');
        original.setAttribute('alt', 'updated');
        clipboard.receive({ type: 'insertImage', requestId: clipboard.messages[0].requestId,
            markdownPath: 'images/doc/doc.png', alt: 'picture' });
        const saved = destination.querySelector('img');
        assert.equal(saved.getAttribute('data-md-path'), 'images/doc/doc.png');
        assert.equal(saved.getAttribute('width'), '320');
        assert.equal(saved.getAttribute('alt'), 'updated');
        assert.equal(f.editor.querySelectorAll('img').length, 1);
    });
});

test('large image pastes finish in bounded batches without leaving embedded images behind', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        const count = 70;
        clipboard.data.set('text/html', '<p>images' + Array.from({ length: count }, (_, i) =>
            `<img src="data:image/png;base64,cG5n" alt="${i}">`).join('') + '</p>');
        clipboard.data.set('text/plain', 'images');
        clipboard.paste();
        assert.equal(clipboard.messages.length, 64);
        // Completing one request frees a slot for the next queued image.
        for (let i = 0; i < count; i++) {
            const request = clipboard.messages[i];
            assert.ok(request, `image ${i} was queued`);
            clipboard.receive({ type: 'insertImage', requestId: request.requestId,
                markdownPath: `images/doc/${request.altText}.png`, alt: request.altText });
        }
        assert.equal(clipboard.messages.length, count);
        assert.deepEqual(Array.from(f.editor.querySelectorAll('img'), image => image.getAttribute('data-md-path')),
            Array.from({ length: count }, (_, i) => `images/doc/${i}.png`));
        assert.ok(!f.editor.innerHTML.includes('base64'));
    });
});

test('Office list formatting survives even when the HTML uses paragraph bullets', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/html', '<p class="MsoNormal"><strong>• first</strong></p><p>• second</p>');
        clipboard.data.set('text/plain', '• first\n• second');
        assert.equal(clipboard.paste().defaultPrevented, true);
        assert.equal(f.editor.querySelector('strong').textContent, '• first');
    });
});

for (const html of ['<strong>replacement</strong>', '<span>replacement</span>']) {
    test(`HTML-only paste replaces selected text with its content: ${html}`, async () => {
        await withFixture('<p>text PLACEHOLDER</p>', f => {
            const clipboard = clipboardPasteFixture(f);
            clipboard.data.set('text/html', html);
            const text = f.editor.querySelector('p').firstChild;
            assert.equal(clipboard.paste(text, 5, text.length).defaultPrevented, true);
            assert.equal(f.editor.textContent, 'text replacement');
            if (html.includes('strong')) assert.equal(f.editor.querySelector('strong').textContent, 'replacement');
        });
    });
}

test('HTML-only paste into code uses literal text without inserting formatting', async () => {
    await withFixture('<pre><code>text PLACEHOLDER</code></pre>', f => {
        const clipboard = clipboardPasteFixture(f);
        clipboard.data.set('text/html', '<strong>replacement</strong>');
        const text = f.editor.querySelector('code').firstChild;
        assert.equal(clipboard.paste(text, 5, text.length).defaultPrevented, true);
        assert.equal(f.editor.querySelector('code').textContent, 'text replacement');
        assert.equal(f.editor.querySelectorAll('strong').length, 0);
    });
});

for (const html of ['', '<span></span>', '<script>discarded()</script>']) {
    test(`empty or filtered clipboard HTML preserves the selection: ${JSON.stringify(html)}`, async () => {
        await withFixture('<p>text PLACEHOLDER</p>', f => {
            const clipboard = clipboardPasteFixture(f);
            clipboard.data.set('text/html', html);
            const text = f.editor.querySelector('p').firstChild;
            assert.equal(clipboard.paste(text, 5, text.length).defaultPrevented, true);
            assert.equal(f.editor.textContent, 'text PLACEHOLDER');
        });
    });
}

test('native clipboard PNGs replace local HTML image references in their original positions', async () => {
    await withFixture('<p><br></p>', f => {
        const files = [new File(['one'], 'one.png', { type: 'image/png' }),
            new File(['two'], 'two.png', { type: 'image/png' })];
        const clipboard = clipboardPasteFixture(f, {
            items: files.map(file => ({ type: file.type, getAsFile: () => file })),
        });
        clipboard.data.set('text/html', '<p class="MsoNormal">before<img src="file:///tmp/one.png" alt="first">between<img src="file:///tmp/two.png" alt="second">after</p>');
        clipboard.data.set('text/plain', 'beforebetweenafter');
        assert.equal(clipboard.paste().defaultPrevented, true);
        assert.deepEqual(clipboard.nativeImages.map(image => image.file), files);
        assert.deepEqual(clipboard.nativeImages.map(image => image.alt), ['first', 'second']);
        assert.deepEqual(clipboard.imagePolicyCalls, [], 'local image URLs must never be resolved');
        // Simulate imports completing in reverse order using the captured ranges.
        for (const pending of [...clipboard.nativeImages].reverse()) {
            assert.equal(pending.range.cloneContents().firstChild.nodeType, f.window.Node.COMMENT_NODE);
            const image = f.document.createElement('img');
            image.alt = pending.alt;
            image.src = `images/${pending.file.name}`;
            pending.range.deleteContents();
            pending.range.insertNode(image);
        }
        assert.equal(f.editor.innerHTML, '<p>before<img alt="first" src="images/one.png">between<img alt="second" src="images/two.png">after</p>');
    });
});

test('a native image is retained even when Office HTML has no text', async () => {
    await withFixture('<p><br></p>', f => {
        const file = new File(['png'], 'image.png', { type: 'image/png' });
        const clipboard = clipboardPasteFixture(f, { items: [{ type: file.type, getAsFile: () => file }] });
        clipboard.data.set('text/html', '<p class="MsoNormal"><img src="file:///tmp/image.png"></p>');
        assert.equal(clipboard.paste().defaultPrevented, true);
        assert.equal(clipboard.nativeImages.length, 1);
        assert.equal(clipboard.nativeImages[0].file, file);
        assert.ok(f.editor.contains(clipboard.nativeImages[0].range.startContainer));
    });
});

test('a composite native PNG is imported once when local HTML image counts differ', async () => {
    await withFixture('<p><br></p>', f => {
        const file = new File(['png'], 'composite.png', { type: 'image/png' });
        const clipboard = clipboardPasteFixture(f, { items: [{ type: file.type, getAsFile: () => file }] });
        clipboard.data.set('text/html', '<p class="MsoNormal">before<img src="file:///tmp/one.png">between<img src="file:///tmp/two.png">after</p>');
        clipboard.data.set('text/plain', 'beforebetweenafter');
        assert.equal(clipboard.paste().defaultPrevented, true);
        assert.equal(f.editor.textContent, 'beforebetweenafter');
        assert.equal(clipboard.nativeImages.length, 1);
        assert.equal(clipboard.nativeImages[0].file, file);
        assert.equal(clipboard.nativeImages[0].range.startContainer, f.editor.lastChild);
    });
});

test('image imports remember an explicit paste location instead of the current caret', async () => {
    await withFixture('<p>original</p><p>current caret</p>', f => {
        const original = f.range(f.editor.firstChild.firstChild, 2, 5);
        const current = f.range(f.editor.lastChild.firstChild, 3, 3);
        f.window.getSelection = () => ({ rangeCount: 1, getRangeAt: () => current });
        const pending = new Map();
        const begin = new Function('window', 'document', 'isEditorRange', 'pendingImageInsertionRanges', `
            let imageInsertionRequestSeq = 0;
            const prunePendingImageInsertionRanges = () => {};
            ${extractEditorFunction('beginImageInsertionRequest')}
            return beginImageInsertionRequest;
        `)(f.window, f.document, value => !!value && f.editor.contains(value.startContainer), pending);
        const id = begin(original);
        assert.notEqual(pending.get(id).range, original);
        assert.equal(pending.get(id).range.startContainer, original.startContainer);
        assert.equal(pending.get(id).range.startOffset, 2);
        assert.equal(pending.get(id).range.endOffset, 5);
        assert.equal(pending.get(begin()).range.startContainer, current.startContainer);
    });
});

test('native PNG file imports carry their target range and original image description', () => {
    const start = pasteControllerSource.indexOf('    const saveImageFileToWorkspace =');
    const end = pasteControllerSource.indexOf('    const getSelectionRangeForPaste =', start);
    const file = new File(['png'], 'image.png', { type: 'image/png' });
    const target = {};
    const messages = [];
    const save = new Function('FileReader', 'beginImageInsertionRequest', 'vscode', `
        const MAX_IMPORTED_IMAGE_BYTES = 20 * 1024 * 1024;
        const discardPendingImageInsertion = () => {};
        ${pasteControllerSource.slice(start, end)}
        return saveImageFileToWorkspace;
    `)(class {
        readAsDataURL(value) {
            assert.equal(value, file);
            this.onload({ target: { result: 'data:image/png;base64,cG5n' } });
        }
    }, range => {
        assert.equal(range, target);
        return 'image-insert-123-1';
    }, { postMessage: message => messages.push(message) });
    save(file, target, 'Original description');
    assert.deepEqual(messages, [{
        type: 'saveImage', requestId: 'image-insert-123-1',
        dataUrl: 'data:image/png;base64,cG5n', mimeType: 'image/png', altText: 'Original description',
    }]);
});

test('copying a single image inside a paragraph, list, or task list writes PNG only without alt text', async () => {
    const imageClipboardSource = fs.readFileSync(path.join(__dirname, '..', 'media/modules/ImageClipboard.js'), 'utf8');
    const {
        createImageClipboardSnapshot,
        imagesMatchSignature,
        writeImageClipboard
    } = await import(`data:text/javascript;base64,${Buffer.from(`${imageClipboardSource}\n//# sourceURL=ImageClipboard.js`).toString('base64')}`);
    const { parseImageAltSizeSpec } = require('../out/editor/ImageSize');
    const signature = {
        width: 10,
        height: 10,
        sampleWidth: 2,
        sampleHeight: 1,
        rgba: new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255])
    };
    const cases = [
        ['paragraph', '<p><img src="https://local-resource/one.png" data-md-path="images/one.png" alt="Screenshot|120x60" width="120" height="60"></p>', editor => [editor.firstChild, 0, 1]],
        ['bullet list', '<ul><li><img src="https://local-resource/one.png" data-md-path="images/one.png" alt="Screenshot|120x60" width="120" height="60"></li></ul>', editor => [editor.querySelector('li'), 0, 1]],
        ['task list', '<ul><li><input type="checkbox"><img src="https://local-resource/one.png" data-md-path="images/one.png" alt="Screenshot|120x60" width="120" height="60"></li></ul>', editor => [editor.querySelector('li'), 1, 2]],
    ];
    for (const [label, html, selectTarget] of cases) {
        await withFixture(html, async f => {
            const writes = [];
            f.window.ClipboardItem = class { constructor(items) { this.items = items; } };
            f.window.Blob = Blob;
            const clipboard = clipboardPasteFixture(f, {
                createImageClipboardSnapshot,
                parseImageAltSizeSpec,
                imagesMatchSignature,
                decodeImageSignatureFromFile: async file => file.name === 'copied.png'
                    ? signature
                    : { ...signature, width: 99 },
                writeImageClipboard: (snapshot, opts) => writeImageClipboard(snapshot, {
                    ...opts,
                    rasterizeImage: async (image, rasterizeOptions) => {
                        assert.equal(rasterizeOptions.includeDataUrl, false, label);
                        return { blob: new Blob([image.getAttribute('src')], { type: 'image/png' }), dataUrl: null, signature };
                    }
                }),
                navigator: {
                    clipboard: {
                        async write(items) {
                            const output = await Promise.all(items.map(async item => Object.fromEntries(
                                await Promise.all(Object.entries(item.items).map(async ([type, value]) => [type, await value]))
                            )));
                            writes.push(output);
                        }
                    }
                }
            });
            const [target, start, end] = selectTarget(f.editor);
            assert.equal(clipboard.copy(target, start, end).defaultPrevented, true, label);
            // Synchronous fallback must not expose alt text in text/plain.
            assert.equal(clipboard.data.get('text/plain'), undefined, label);
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(writes.length, 1, label);
            assert.deepEqual(Object.keys(writes[0][0]), ['image/png'], label);
            assert.equal(await writes[0][0]['image/png'].text(), 'https://local-resource/one.png', label);

            // Pasting the copied pure-PNG image back into the same editor reuses
            // the original local path and alt without duplicating the file.
            clipboard.data.clear();
            const copiedFile = new File(['png'], 'copied.png', { type: 'image/png' });
            clipboard.clipboardData.items = [{ type: 'image/png', getAsFile: () => copiedFile }];
            f.editor.innerHTML = '<p><br></p>';
            assert.equal(clipboard.paste(f.editor.firstChild, 0, 0).defaultPrevented, true, label);
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(clipboard.nativeImages.length, 0, `${label}: matching PNG should reuse local path`);
            const pastedImage = f.editor.querySelector('img');
            assert.ok(pastedImage, label);
            assert.equal(pastedImage.getAttribute('data-md-path'), 'images/one.png', label);
            assert.equal(pastedImage.getAttribute('alt'), 'Screenshot|120x60', label);

            // A different PNG (e.g., a new screenshot) must still be imported as a new file.
            const otherFile = new File(['other'], 'other.png', { type: 'image/png' });
            clipboard.clipboardData.items = [{ type: 'image/png', getAsFile: () => otherFile }];
            f.editor.innerHTML = '<p><br></p>';
            assert.equal(clipboard.paste(f.editor.firstChild, 0, 0).defaultPrevented, true, label);
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(clipboard.nativeImages.length, 1, `${label}: different PNG must import as a new file`);
            assert.equal(clipboard.nativeImages[0].file, otherFile, label);
        });
    }
});

test('TableManager copy skips when a capture-phase copy handler already handled the event', async () => {
    const tableSource = fs.readFileSync(path.join(__dirname, '..', 'media/modules/TableManager.js'), 'utf8');
    const { TableManager } = await import(`data:text/javascript;base64,${Buffer.from(`${tableSource}\n//# sourceURL=TableManager.js`).toString('base64')}`);
    const manager = Object.create(TableManager.prototype);
    manager.hasCellSelection = () => true;
    manager._getSelectedMatrix = () => [['cell']];
    let setCalled = false;
    manager._handleCopy({
        defaultPrevented: true,
        clipboardData: { setData() { setCalled = true; } },
        preventDefault() {}
    });
    assert.equal(setCalled, false);
});

test('portable raster data images in marked clipboard HTML preserve headings and code blocks in another document', async () => {
    await withFixture('<p><br></p>', f => {
        const clipboard = clipboardPasteFixture(f);
        const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        clipboard.data.set(
            'text/html',
            `<!--manuldown-clipboard-start--><h1>Title</h1><p><img src="${pngDataUrl}" alt="Shot"></p><pre><code class="language-js">const x = 1;</code></pre><!--manuldown-clipboard-end-->`
        );
        clipboard.data.set('text/plain', 'Title\nShot\nconst x = 1;');

        assert.equal(clipboard.paste().defaultPrevented, true);

        assert.equal(f.editor.querySelector('h1')?.textContent, 'Title');
        assert.equal(f.editor.querySelector('pre code')?.textContent, 'const x = 1;');
        const img = f.editor.querySelector('img');
        assert.ok(img);
        assert.equal(img.getAttribute('alt'), 'Shot');
        assert.equal(clipboard.messages.length, 1);
        assert.equal(clipboard.messages[0].type, 'saveImage');
        assert.equal(clipboard.messages[0].dataUrl, pngDataUrl);
    });
});

test('forged internal image HTML with SVG data URLs, remote URLs, or data-md-path is still rejected', async () => {
    const forgedPayloads = [
        '<p><img src="data:image/svg+xml;base64,PHN2Zy8+"></p>',
        '<p><img src="https://evil.example/pixel.png"></p>',
        '<p><img src="data:image/png;base64,AAAA" data-md-path="../secret.png"></p>',
    ];
    for (const payload of forgedPayloads) {
        await withFixture('<p><br></p>', f => {
            const clipboard = clipboardPasteFixture(f);
            clipboard.data.set('text/html', `<!--manuldown-clipboard-start--><h1>Title</h1>${payload}<!--manuldown-clipboard-end-->`);
            clipboard.data.set('text/plain', 'fallback plain text');

            assert.equal(clipboard.paste().defaultPrevented, true);

            assert.equal(f.editor.textContent, 'fallback plain text');
            assert.ok(!f.editor.querySelector('img'));
            assert.deepEqual(clipboard.imagePolicyCalls, []);
            assert.deepEqual(clipboard.messages, []);
        });
    }
});

test('copying a whole-editor selection whose event target is an excluded table edge keeps rich formatting', async () => {
    await withFixture('<div class="md-table-wrapper"><div class="md-table-edge md-table-edge-left" data-exclude-from-markdown="true">\u00a0</div><table><tbody><tr><td>A</td></tr></tbody></table></div><h1>Title</h1><pre><code>const a = 1;</code></pre>', f => {
        const clipboard = clipboardPasteFixture(f);
        const edge = f.editor.querySelector('.md-table-edge-left');

        assert.equal(clipboard.copy(f.editor, 0, f.editor.childNodes.length, edge).defaultPrevented, true);
        assert.match(clipboard.data.get('text/html'), /<!--manuldown-clipboard-start-->/);
        assert.match(clipboard.data.get('text/html'), /<h1>Title<\/h1>/);
        assert.match(clipboard.data.get('text/html'), /<pre><code>const a = 1;<\/code><\/pre>/);
    });
});

test('copying a single whole heading preserves heading formatting on paste', async () => {
    await withFixture('<h1>Standalone Heading</h1>', f => {
        const clipboard = clipboardPasteFixture(f);

        assert.equal(clipboard.copy(f.editor, 0, f.editor.childNodes.length).defaultPrevented, true);
        assert.match(clipboard.data.get('text/html'), /<h1>Standalone Heading<\/h1>/);

        f.editor.innerHTML = '<p><br></p>';
        assert.equal(clipboard.paste(f.editor.firstChild, 0, 1).defaultPrevented, true);
        assert.equal(f.editor.querySelector('h1')?.textContent, 'Standalone Heading');
    });
});

test('copying and pasting a table unwraps md-table-wrapper without nesting extra divs', async () => {
    await withFixture('<div class="md-table-wrapper"><table><tbody><tr><td>Cell</td></tr></tbody></table></div>', f => {
        const clipboard = clipboardPasteFixture(f);

        assert.equal(clipboard.copy(f.editor, 0, f.editor.childNodes.length).defaultPrevented, true);
        assert.doesNotMatch(clipboard.data.get('text/html'), /md-table-wrapper/);

        // Even legacy clipboard HTML with a bare wrapper div around a table is unwrapped on paste.
        clipboard.data.set('text/html', '<!--manuldown-clipboard-start--><div><table><tbody><tr><td>Cell</td></tr></tbody></table></div><!--manuldown-clipboard-end-->');
        clipboard.data.delete('application/x-manuldown-editor-html');
        f.editor.innerHTML = '<p><br></p>';
        assert.equal(clipboard.paste(f.editor.firstChild, 0, 1).defaultPrevented, true);
        assert.equal(f.editor.querySelectorAll('div').length, 0);
        assert.equal(f.editor.querySelector('table td')?.textContent, 'Cell');
    });
});

test('copying a single-line code block with toolbar preserves code block structure while inner text stays native', async () => {
    await withFixture('<pre><div class="code-block-toolbar" data-exclude-from-markdown="true">js</div><code class="language-js">const a = 1;</code></pre>', f => {
        const clipboard = clipboardPasteFixture(f);
        const codeText = f.editor.querySelector('code').firstChild;

        assert.equal(clipboard.copy(codeText, 0, codeText.length).defaultPrevented, false);
        assert.equal(clipboard.copy(f.editor, 0, f.editor.childNodes.length).defaultPrevented, true);
        assert.match(clipboard.data.get('text/html'), /<pre><code class="language-js">const a = 1;<\/code><\/pre>/);
    });
});

test('front matter metadata is restored only from trusted internal copies at document start and rejects unsupported formats', async () => {
    await withFixture('<pre class="mdw-front-matter" data-mdw-front-matter="yaml" data-mdw-front-matter-close="..."><code class="language-yaml">title: Hi</code></pre><h1>Title</h1>', f => {
        const clipboard = clipboardPasteFixture(f);
        assert.equal(clipboard.copy(f.editor, 0, f.editor.childNodes.length).defaultPrevented, true);

        f.editor.innerHTML = '<p><br></p>';
        assert.equal(clipboard.paste(f.editor, 0, 1).defaultPrevented, true);
        const pre = f.editor.querySelector('pre');
        assert.equal(pre?.getAttribute('data-mdw-front-matter'), 'yaml');
        assert.equal(pre?.getAttribute('data-mdw-front-matter-close'), '...');
        assert.ok(pre?.classList.contains('mdw-front-matter'));

        // External / untrusted clipboard HTML (even with forged markers) must not restore front matter.
        clipboard.forgetCustomTypes();
        clipboard.data.set(
            'text/html',
            '<!--manuldown-clipboard-start--><pre class="mdw-front-matter" data-mdw-front-matter="yaml" data-mdw-front-matter-close="..."><code class="language-yaml">title: External</code></pre><h1>Title</h1><!--manuldown-clipboard-end-->'
        );
        clipboard.data.set('text/plain', 'title: External\nTitle');
        f.editor.innerHTML = '<p><br></p>';
        assert.equal(clipboard.paste(f.editor, 0, 1).defaultPrevented, true);
        const untrustedPre = f.editor.querySelector('pre');
        assert.equal(untrustedPre?.hasAttribute('data-mdw-front-matter'), false);

        // Unsupported front-matter format must fall back to an ordinary code block even on a trusted copy.
        f.editor.innerHTML = '<pre class="mdw-front-matter" data-mdw-front-matter="html"><code class="language-html">x</code></pre><h1>Title</h1>';
        assert.equal(clipboard.copy(f.editor, 0, f.editor.childNodes.length).defaultPrevented, true);
        f.editor.innerHTML = '<p><br></p>';
        assert.equal(clipboard.paste(f.editor, 0, 1).defaultPrevented, true);
        const fallbackPre = f.editor.querySelector('pre');
        assert.equal(fallbackPre?.hasAttribute('data-mdw-front-matter'), false);
    });
});
