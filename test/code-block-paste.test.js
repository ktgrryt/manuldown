const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');

const source = fs.readFileSync(path.join(__dirname, '..', 'media', 'editor.js'), 'utf8');
const pasteControllerSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'modules', 'PasteController.js'), 'utf8');
function slice(startMarker, endMarker) {
    for (const haystack of [source, pasteControllerSource]) {
        const start = haystack.indexOf(startMarker);
        if (start >= 0) {
            const end = haystack.indexOf(endMarker, start);
            if (end > start) return haystack.slice(start, end);
        }
    }
    assert.fail(`slice markers not found: ${startMarker} .. ${endMarker}`);
}

function pasteIntoSelection(html, pastedText) {
    const window = domino.createWindow(`<div id="editor">${html}</div>`);
    const document = window.document;
    const editor = document.getElementById('editor');
    const container = editor.querySelector('code, p');
    const text = container.firstChild;
    const selectedText = text.data.slice(5);
    const range = {
        startContainer: text, endContainer: text, commonAncestorContainer: text,
        startOffset: 5, endOffset: text.length, collapsed: false,
        deleteContents() { text.data = text.data.slice(0, 5); this.collapsed = true; },
        insertNode(node) { container.appendChild(node); },
    };
    const selection = { isCollapsed: false, rangeCount: 1, getRangeAt: () => range, toString: () => selectedText };
    const domUtils = {
        getParentElement(node, tag) {
            for (let current = node.nodeType === 3 ? node.parentElement : node; current && current !== editor; current = current.parentElement) {
                if (current.tagName === tag) return current;
            }
            return null;
        },
        ensureInlineCodeSpaces() {}, cleanupGhostStyles() {},
    };
    const env = {
        document, editor, window: { getSelection: () => selection }, domUtils,
        Node: window.Node, isUpdating: false,
        INTERNAL_EDITOR_HTML_CLIPBOARD_TYPE: 'application/x-manuldown-editor-html',
        INTERNAL_EDITOR_PLAIN_TEXT_CLIPBOARD_TYPE: 'application/x-manuldown-editor-plain-text',
        finalizePendingPastedPathLinks() {},
        deleteSelectionAcrossBlocks: () => false,
        moveCaretPastCheckbox: () => {},
        tableManager: { handleEdgePaste: () => false, handlePaste: () => false, wrapTables() {} },
        extractInternalHtmlFromMarkedClipboardHtml: () => '',
        getPastedAbsolutePathCandidate: () => null, pastedTextLooksLikeList: () => false,
        createOfficeClipboardHtml: () => '', replaceListBoundarySelectionWithDirectLink: () => false,
        extractHtmlClipboardFragment: value => value,
        placeCollapsedCaretAfter() {}, setCaretAfterNode() {},
        typingUndoGroup: { break() {} },
        stateManager: { saveState() {}, saveStateDebounced() {}, commitStateAfterChange() {} }, notifyChange() {},
        cleanupEmptyStrikeAtSelection() {}, cleanupEmptyStrikes() {},
        normalizeLineBreakMode: () => 'hard', createLineBreakNode: () => document.createElement('br'),
        normalizeCheckboxListItems() {}, applyImageRenderSizes() {},
        // Markdown conversion paths all decline a range inside PRE/CODE.
        ...Object.fromEntries([
            'tryInsertHorizontalRuleFromPastedText', 'tryInsertFencedCodeBlockFromPastedText',
            'tryInsertMarkdownTableFromPastedText', 'tryInsertMarkdownBlockquoteFromPastedText',
            'tryInsertMarkdownHeadingsFromPastedText', 'tryInsertMarkdownListFromPastedText',
            'tryInsertMixedMarkdownFromPastedText', 'tryInsertInlineMarkdownFromPastedText',
            'tryInsertAutoLinkedTextFromPastedText',
        ].map(name => [name, () => false])),
    };
    let handler;
    editor.addEventListener = (_type, callback) => { handler = callback; };
    const declarations = [
        slice('function normalizeClipboardPlainText(', 'function parsePastedFenceOpening('),
        slice('const absoluteUrlPattern =', 'const hasLinkLikeText ='),
        slice('const isRangeInsideCodeBlock =', 'const findMarkdownClosingBracket ='),
        slice('const hasVisibleLinkText =', 'const getSingleListItemSelectedAtListBoundary ='),
        slice('const insertPlainTextPreservingLineBreaks =', '// Footnote numbers and formulas'),
        slice('const insertTextWithPasteBehavior =', '\n    return {'),
        slice("editor.addEventListener('paste', (e) => {", '// Snapshot the selection before the native context menu'),
    ].join('\n');
    new Function(...Object.keys(env), declarations)(...Object.values(env));
    let prevented = false;
    handler({ clipboardData: { items: [], getData: type => type === 'text/plain' ? pastedText : '' },
        preventDefault() { prevented = true; } });
    return { container, prevented };
}

test('pasting URLs and email addresses replaces selected code with literal text', () => {
    for (const value of ['https://example.com', 'user@example.com', 'https://example.com\nnext line']) {
        const { container, prevented } = pasteIntoSelection('<pre><code>curl PLACEHOLDER</code></pre>', value);
        assert.equal(prevented, true);
        assert.ok(!container.querySelector('a'));
        const renderedText = container.innerHTML.replace(/<br>/g, '\n');
        assert.equal(renderedText, `curl ${value}`);
    }
});

test('pasting a URL over prose still keeps the selected text as its link label', () => {
    const { container } = pasteIntoSelection('<p>text LABEL</p>', 'https://example.com');
    assert.equal(container.querySelector('a').textContent, 'LABEL');
    assert.equal(container.querySelector('a').getAttribute('href'), 'https://example.com');
});

test('external plain text preserves emoji joiners, language joiners and user zero-width characters', () => {
    for (const value of ['👨‍👩‍👧‍👦', 'می\u200cروم', 'a\u200bb\u2060c\ufeffd', 'a\u00a0b']) {
        for (const html of ['<p>text PLACEHOLDER</p>', '<pre><code>text PLACEHOLDER</code></pre>']) {
            const { container, prevented } = pasteIntoSelection(html, value);
            assert.equal(prevented, true);
            assert.equal(container.textContent, 'text ' + value);
        }
    }
});

test('empty clipboard text leaves the current selection intact', () => {
    const { container, prevented } = pasteIntoSelection('<p>text PLACEHOLDER</p>', '');
    assert.equal(container.textContent, 'text PLACEHOLDER');
    assert.equal(prevented, true);
});

test('pasting a bare URL when caret sits directly on PRE inserts literal text into CODE without creating a link', () => {
    const window = domino.createWindow('<div id="editor"><pre><code>\n</code></pre></div>');
    const document = window.document;
    const editor = document.getElementById('editor');
    const pre = editor.querySelector('pre');
    const code = pre.querySelector('code');
    const range = {
        startContainer: pre, endContainer: pre, commonAncestorContainer: pre,
        startOffset: 0, endOffset: 0, collapsed: true,
        setStart(node, offset) { this.startContainer = node; this.endContainer = node; this.commonAncestorContainer = node; this.startOffset = offset; this.endOffset = offset; },
        collapse() { this.collapsed = true; },
        deleteContents() {},
        insertNode(node) { this.startContainer.insertBefore(node, this.startContainer.childNodes[this.startOffset] || null); },
    };
    const selection = { isCollapsed: true, rangeCount: 1, getRangeAt: () => range, toString: () => '' };
    const domUtils = {
        getParentElement(node, tag) {
            for (let current = node.nodeType === 3 ? node.parentElement : node; current && current !== editor; current = current.parentElement) {
                if (current.tagName === tag) return current;
            }
            return null;
        },
        ensureInlineCodeSpaces() {}, cleanupGhostStyles() {},
    };
    const env = {
        document, editor, window: { getSelection: () => selection }, domUtils,
        Node: window.Node, isUpdating: false,
        INTERNAL_EDITOR_HTML_CLIPBOARD_TYPE: 'application/x-manuldown-editor-html',
        INTERNAL_EDITOR_PLAIN_TEXT_CLIPBOARD_TYPE: 'application/x-manuldown-editor-plain-text',
        finalizePendingPastedPathLinks() {},
        deleteSelectionAcrossBlocks: () => false,
        moveCaretPastCheckbox: () => {},
        tableManager: { handleEdgePaste: () => false, handlePaste: () => false, wrapTables() {} },
        extractInternalHtmlFromMarkedClipboardHtml: () => '',
        getPastedAbsolutePathCandidate: () => null, pastedTextLooksLikeList: () => false,
        createOfficeClipboardHtml: () => '', replaceListBoundarySelectionWithDirectLink: () => false,
        extractHtmlClipboardFragment: value => value,
        placeCollapsedCaretAfter() {}, setCaretAfterNode() {},
        typingUndoGroup: { break() {} },
        stateManager: { saveState() {}, saveStateDebounced() {}, commitStateAfterChange() {} }, notifyChange() {},
        cleanupEmptyStrikeAtSelection() {}, cleanupEmptyStrikes() {},
        normalizeLineBreakMode: () => 'hard', createLineBreakNode: () => document.createElement('br'),
        normalizeCheckboxListItems() {}, applyImageRenderSizes() {},
        ...Object.fromEntries([
            'tryInsertHorizontalRuleFromPastedText', 'tryInsertFencedCodeBlockFromPastedText',
            'tryInsertMarkdownTableFromPastedText', 'tryInsertMarkdownBlockquoteFromPastedText',
            'tryInsertMarkdownHeadingsFromPastedText', 'tryInsertMarkdownListFromPastedText',
            'tryInsertMixedMarkdownFromPastedText', 'tryInsertInlineMarkdownFromPastedText',
            'tryInsertAutoLinkedTextFromPastedText',
        ].map(name => [name, () => false])),
    };
    let handler;
    editor.addEventListener = (_type, callback) => { handler = callback; };
    const declarations = [
        slice('function normalizeClipboardPlainText(', 'function parsePastedFenceOpening('),
        slice('const absoluteUrlPattern =', 'const hasLinkLikeText ='),
        slice('const isRangeInsideCodeBlock =', 'const findMarkdownClosingBracket ='),
        slice('const hasVisibleLinkText =', 'const getSingleListItemSelectedAtListBoundary ='),
        slice('const insertPlainTextPreservingLineBreaks =', '// Footnote numbers and formulas'),
        slice('const insertTextWithPasteBehavior =', '\n    return {'),
        slice("editor.addEventListener('paste', (e) => {", '// Snapshot the selection before the native context menu'),
    ].join('\n');
    new Function(...Object.keys(env), declarations)(...Object.values(env));
    let prevented = false;
    handler({
        clipboardData: { items: [], getData: type => type === 'text/plain' ? 'https://example.com/foo' : '' },
        preventDefault() { prevented = true; },
    });
    assert.equal(prevented, true);
    assert.ok(!pre.querySelector('a'), 'must never insert <a> inside <pre>');
    assert.match(code.textContent, /https:\/\/example\.com\/foo/);
});

test('auto-link splitting skips URLs inside backtick code spans and fenced code blocks', async () => {
    const { pathToFileURL } = require('node:url');
    const { TableManager } = await import(pathToFileURL(path.join(__dirname, '..', 'media/modules/TableManager.js')).href);
    const tm = Object.create(TableManager.prototype);
    const tokens = tm._splitTextByDetectedLinks('Run `https://code.example.com` and visit https://prose.example.com');
    const urls = tokens.filter(t => t.type === 'url').map(t => t.value);
    assert.deepEqual(urls, ['https://prose.example.com']);
});
