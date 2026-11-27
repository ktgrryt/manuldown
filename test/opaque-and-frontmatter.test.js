const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');

function createUri(uriPath) {
    return {
        scheme: 'file', authority: '', path: uriPath, fsPath: uriPath,
        toString: () => `file://${uriPath}`,
        with: changes => createUri(changes.path ?? uriPath),
    };
}

function loadHostModules() {
    const originalLoad = Module._load;
    const vscodeMock = {
        Uri: {
            file: createUri,
            parse: value => {
                const parsed = new URL(value);
                return createUri(parsed.pathname);
            },
            joinPath: (base, ...segments) => createUri(path.posix.join(base.path, ...segments)),
        },
        workspace: {
            getWorkspaceFolder: () => null,
            getConfiguration: () => ({ get: (_key, fallback) => fallback }),
        },
        window: {},
    };
    Module._load = function (request, ...args) {
        return request === 'vscode' ? vscodeMock : originalLoad.call(this, request, ...args);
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

function importModule(relativePath) {
    const source = fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');
    return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

const { MarkdownDocument, MarkdownEditorProvider } = loadHostModules();
const domUtilsModulePromise = importModule('media/modules/DOMUtils.js');
const cursorManagerModulePromise = importModule('media/modules/CursorManager.js');
const codeBlockGapManagerModulePromise = importModule('media/modules/CodeBlockGapManager.js');
const opaqueSourceManagerModulePromise = importModule('media/modules/OpaqueSourceManager.js');
const blockObjectSelectionModulePromise = importModule('media/modules/BlockObjectSelection.js');
const codeBlockManagerModulePromise = importModule('media/modules/CodeBlockManager.js');

function createTextDocument(text) {
    return { getText: () => text, uri: createUri('/workspace/document.md') };
}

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

    setStartBefore(node) { this.setStart(node.parentNode, childIndex(node)); }
    setStartAfter(node) { this.setStart(node.parentNode, childIndex(node) + 1); }
    setEndBefore(node) { this.setEnd(node.parentNode, childIndex(node)); }
    setEndAfter(node) { this.setEnd(node.parentNode, childIndex(node) + 1); }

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

    isPointInRange(node, offset) {
        const pathOf = (target, off) => {
            const chain = [];
            let current = target;
            while (current.parentNode) {
                chain.push(childIndex(current));
                current = current.parentNode;
            }
            chain.reverse();
            chain.push(off);
            return chain;
        };
        const compare = (a, b) => {
            const len = Math.min(a.length, b.length);
            for (let i = 0; i < len; i++) {
                if (a[i] !== b[i]) return a[i] - b[i];
            }
            return a.length - b.length;
        };
        const point = pathOf(node, offset);
        return compare(point, pathOf(this.startContainer, this.startOffset)) >= 0 &&
            compare(point, pathOf(this.endContainer, this.endOffset)) <= 0;
    }

    compareBoundaryPoints(_how, other) {
        const pathOf = (target, off) => {
            const chain = [];
            let current = target;
            while (current.parentNode) {
                chain.push(childIndex(current));
                current = current.parentNode;
            }
            chain.reverse();
            chain.push(off);
            return chain;
        };
        const a = pathOf(this.startContainer, this.startOffset);
        const b = pathOf(other.startContainer, other.startOffset);
        const len = Math.min(a.length, b.length);
        for (let i = 0; i < len; i++) {
            if (a[i] !== b[i]) return Math.sign(a[i] - b[i]);
        }
        return Math.sign(a.length - b.length);
    }

    getBoundingClientRect() { return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }; }
    getClientRects() { return []; }
}
TestRange.START_TO_START = 0;
TestRange.END_TO_END = 2;

class TestSelection {
    constructor() { this._range = null; }
    get rangeCount() { return this._range ? 1 : 0; }
    get isCollapsed() { return !!this._range?.collapsed; }
    getRangeAt() { return this._range; }
    removeAllRanges() { this._range = null; }
    addRange(range) { this._range = range; }
}

async function createEditorFixture(editorHtml, options = {}) {
    const domWindow = domino.createWindow(`<div id="editor" contenteditable="true">${editorHtml}</div>`);
    const editor = domWindow.document.getElementById('editor');
    const selection = new TestSelection();
    domWindow.getSelection = () => selection;
    domWindow.document.createRange = () => new TestRange();
    editor.focus = () => {};
    domWindow.HTMLElement.prototype.getBoundingClientRect = () => (
        { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }
    );
    domWindow.HTMLElement.prototype.getClientRects = () => [];
    const nodeListPrototype = Object.getPrototypeOf(editor.querySelectorAll('p'));
    const previousForEach = nodeListPrototype.forEach;
    nodeListPrototype.forEach = Array.prototype.forEach;

    const previousGlobals = {
        document: global.document,
        window: global.window,
        Node: global.Node,
        NodeFilter: global.NodeFilter,
        Range: global.Range,
        navigator: global.navigator,
    };
    global.document = domWindow.document;
    global.window = domWindow;
    global.Node = domWindow.Node;
    global.NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
    global.Range = TestRange;

    const { DOMUtils } = await domUtilsModulePromise;
    const { CursorManager } = await cursorManagerModulePromise;
    const { CodeBlockGapManager } = await codeBlockGapManagerModulePromise;
    const { OpaqueSourceManager } = await opaqueSourceManagerModulePromise;
    const { BlockObjectSelection } = await blockObjectSelectionModulePromise;

    const domUtils = new DOMUtils(editor);
    const codeBlockGapManager = new CodeBlockGapManager(editor);
    let changeCount = 0;
    let beforeChangeCount = 0;
    const opaqueSourceManager = new OpaqueSourceManager(editor, {
        isMac: options.isMac ?? true,
        beforeChange: () => { beforeChangeCount++; },
        onChange: () => { changeCount++; },
        moveToBlockGap: (block, direction, sel, allowLabel) =>
            codeBlockGapManager.moveToGap(block, direction, sel, allowLabel),
    });
    const cursorManager = new CursorManager(editor, domUtils, {
        moveToCodeBlockGap: (pre, direction, sel) =>
            codeBlockGapManager.moveToGap(pre, direction, sel),
        moveAcrossFootnoteReference: (sel, direction) =>
            opaqueSourceManager.moveAcross(sel, direction),
    });
    const blockObjectSelection = new BlockObjectSelection(editor);
    opaqueSourceManager.setup();

    function keyEvent(props) {
        let prevented = false;
        let stopped = false;
        return {
            key: '',
            ctrlKey: false,
            metaKey: false,
            altKey: false,
            shiftKey: false,
            isComposing: false,
            keyCode: 0,
            get defaultPrevented() { return prevented; },
            get propagationStopped() { return stopped; },
            preventDefault() { prevented = true; },
            stopPropagation() { stopped = true; },
            ...props,
        };
    }

    return {
        editor,
        domUtils,
        cursorManager,
        codeBlockGapManager,
        opaqueSourceManager,
        blockObjectSelection,
        selection,
        get changeCount() { return changeCount; },
        get beforeChangeCount() { return beforeChangeCount; },
        placeCaret(node, offset) {
            const range = new TestRange();
            range.setStart(node, offset);
            range.collapse(true);
            selection.removeAllRanges();
            selection.addRange(range);
            return range;
        },
        press(props) {
            const event = keyEvent(props);
            const handled = opaqueSourceManager.handleKeyDown(event);
            // Real browser Ranges live-update offsets when a preceding sibling
            // gap is removed; track the selected target node across reconcile.
            const rangeBefore = selection.rangeCount ? selection.getRangeAt(0) : null;
            const selectedNode = rangeBefore && !rangeBefore.collapsed &&
                rangeBefore.startContainer === rangeBefore.endContainer &&
                rangeBefore.startContainer.nodeType === 1 &&
                rangeBefore.endOffset === rangeBefore.startOffset + 1
                ? rangeBefore.startContainer.childNodes[rangeBefore.startOffset]
                : null;
            codeBlockGapManager.reconcile(selection, false);
            if (selectedNode && selectedNode.parentNode) {
                rangeBefore.selectNode(selectedNode);
            }
            blockObjectSelection.update();
            return { handled, event };
        },
        restoreGlobals() {
            nodeListPrototype.forEach = previousForEach;
            for (const [key, value] of Object.entries(previousGlobals)) {
                if (value === undefined) delete global[key];
                else global[key] = value;
            }
        },
    };
}

// ---- Editable Markdown Front Matter Tests ---------------------------------

test('YAML and TOML front matter render as editable metadata blocks and round-trip after edits', () => {
    const provider = new MarkdownEditorProvider({});

    // YAML with --- closer
    const yamlSource = '---\ntitle: Old\ntags:\n  - note\n---\n\n# Heading\n';
    const yamlDoc = createTextDocument(yamlSource);
    const yamlHtml = new MarkdownDocument(yamlDoc).toHtml();
    assert.match(yamlHtml, /<pre class="mdw-front-matter" data-mdw-front-matter="yaml"><code class="language-yaml">/);
    assert.doesNotMatch(yamlHtml, /contenteditable="false"/);
    assert.equal(provider.htmlToMarkdown(yamlHtml, yamlDoc), yamlSource);

    const editedYamlHtml = yamlHtml.replace('title: Old', 'title: New\nauthor: Ryoto');
    const editedYaml = provider.htmlToMarkdown(editedYamlHtml, yamlDoc);
    assert.equal(editedYaml, '---\ntitle: New\nauthor: Ryoto\ntags:\n  - note\n---\n\n# Heading\n');
    assert.equal(
        provider.htmlToMarkdown(new MarkdownDocument(createTextDocument(editedYaml)).toHtml(), createTextDocument(editedYaml)),
        editedYaml
    );

    // YAML with ... closer
    const dotsSource = '---\ntitle: Dots\n...\n\nBody\n';
    const dotsDoc = createTextDocument(dotsSource);
    const dotsHtml = new MarkdownDocument(dotsDoc).toHtml();
    assert.match(dotsHtml, /data-mdw-front-matter="yaml" data-mdw-front-matter-close="\.\.\."/);
    assert.equal(provider.htmlToMarkdown(dotsHtml.replace('Dots', 'Updated'), dotsDoc), '---\ntitle: Updated\n...\n\nBody\n');

    // TOML with +++ closer
    const tomlSource = '+++\ntitle = "Old"\n+++\n\nBody\n';
    const tomlDoc = createTextDocument(tomlSource);
    const tomlHtml = new MarkdownDocument(tomlDoc).toHtml();
    assert.match(tomlHtml, /<pre class="mdw-front-matter" data-mdw-front-matter="toml"><code class="language-toml">/);
    assert.equal(provider.htmlToMarkdown(tomlHtml, tomlDoc), tomlSource);
    assert.equal(provider.htmlToMarkdown(tomlHtml.replace('Old', 'New'), tomlDoc), '+++\ntitle = "New"\n+++\n\nBody\n');
});

test('unedited front matter preserves BOM, CRLF, blank spaces, and missing trailing blank line when body changes', () => {
    const provider = new MarkdownEditorProvider({});
    const cases = [
        '\uFEFF---\ntitle: BOM\n---\n\nBody\n',
        '---\nx: |\n  a\n  \n  b\n---\n\nBody\n',
        '---\n# comment-like YAML value\n---\nBody\n',
        '+++\ntitle = "example"\n+++\n\nBody\n',
    ];
    for (const source of cases) {
        const doc = createTextDocument(source);
        const html = new MarkdownDocument(doc).toHtml();
        const editedBodyHtml = html.replace('>Body<', '>Changed<');
        const saved = provider.htmlToMarkdown(editedBodyHtml, doc);
        assert.ok(saved.startsWith(source.slice(0, source.lastIndexOf('Body'))), source);
        assert.match(saved, /Changed\n$/);
    }
});

test('empty front matter, clipboard copy, and safety fallbacks serialize cleanly', () => {
    const provider = new MarkdownEditorProvider({});

    // Empty front matter
    const emptyHtml = '<pre class="mdw-front-matter" data-mdw-front-matter="yaml"><code class="language-yaml"></code></pre><p>Body</p>';
    assert.equal(provider.htmlToMarkdown(emptyHtml, createTextDocument('')), '---\n---\n\nBody\n');

    // Copy as Markdown of front matter
    const copyHtml = '<pre class="mdw-front-matter" data-mdw-front-matter="yaml"><code class="language-yaml">title: Copied\n</code></pre>';
    assert.equal(provider.htmlToClipboardMarkdown(copyHtml, createTextDocument('')), '---\ntitle: Copied\n---');

    // Content inserted BEFORE front matter safely demotes it to a fenced yaml block
    const movedHtml = '<p>Inserted above</p><pre class="mdw-front-matter" data-mdw-front-matter="yaml"><code class="language-yaml">title: Demo\n</code></pre>';
    assert.equal(provider.htmlToMarkdown(movedHtml, createTextDocument('')), 'Inserted above\n\n```yaml\ntitle: Demo\n```\n');

    // A literal closing delimiter line inside YAML body safely falls back to fenced yaml
    const delimiterHtml = '<pre class="mdw-front-matter" data-mdw-front-matter="yaml"><code class="language-yaml">a: 1\n---\nb: 2\n</code></pre>';
    assert.equal(provider.htmlToMarkdown(delimiterHtml, createTextDocument('')), '```yaml\na: 1\n---\nb: 2\n```\n');
});

test('CodeBlockManager labels front matter without opening the language picker', async () => {
    const fixture = await createEditorFixture(
        '<pre class="mdw-front-matter" data-mdw-front-matter="yaml"><code class="language-yaml">title: Demo\n</code></pre>' +
        '<pre class="mdw-front-matter" data-mdw-front-matter="toml"><code class="language-toml">title = "Demo"\n</code></pre>'
    );
    try {
        const { CodeBlockManager } = await codeBlockManagerModulePromise;
        const manager = Object.assign(Object.create(CodeBlockManager.prototype), {
            editor: fixture.editor,
            SUPPORTED_LANGUAGES: ['yaml', 'toml', 'plaintext'],
            mermaidExportMenu: null,
            transientMathSources: new Set(),
            _isMermaidLanguage: () => false,
            _isMathLanguage: () => false,
            _isHtmlLanguage: () => false,
            _clearMermaidPreview: () => {},
            _clearMathPreview: () => {},
            _clearHtmlPreview: () => {},
            _setCopyButtonLabel: () => {},
            _resetCopyButtonState: () => {},
            _ensureCopyButtonStateReconciler: () => {},
            focusCodeBlockAction: () => false,
        });
        const [yamlPre, tomlPre] = Array.from(fixture.editor.querySelectorAll('pre'));
        manager.addCodeBlockControls(yamlPre, 'yaml');
        manager.addCodeBlockControls(tomlPre, 'toml');

        const yamlLabel = yamlPre.querySelector('.code-block-language');
        const tomlLabel = tomlPre.querySelector('.code-block-language');
        assert.equal(yamlLabel.textContent, 'Front Matter (YAML)');
        assert.equal(yamlLabel.getAttribute('data-front-matter-label'), 'true');
        assert.equal(yamlLabel.hasAttribute('tabindex'), false);
        assert.equal(yamlLabel.__startEditing, undefined);
        assert.equal(tomlLabel.textContent, 'Front Matter (TOML)');
        assert.equal(tomlLabel.getAttribute('data-front-matter-label'), 'true');
        assert.equal(tomlLabel.hasAttribute('tabindex'), false);
        assert.equal(tomlLabel.__startEditing, undefined);
    } finally {
        fixture.restoreGlobals();
    }
});

// ---- Opaque HTML Block Cursor Navigation Tests ----------------------------

const RAW_HTML = '<pre class="mdw-opaque-source" contenteditable="false" data-mdw-opaque-kind="raw-html-block" data-mdw-opaque-source="PGRpdj5IVE1MPC9kaXY+Cg=="><code class="language-markdown">&lt;div&gt;HTML&lt;/div&gt;\n</code></pre>';

test('leading raw HTML block allows moving above it into a temporary gap and back without mutating the document', async () => {
    const fixture = await createEditorFixture(`${RAW_HTML}<p>Body</p>`);
    try {
        const opaque = fixture.editor.querySelector('pre.mdw-opaque-source');
        const bodyText = fixture.editor.querySelector('p').firstChild;
        const original = fixture.domUtils.getCleanedHTML();

        // ArrowUp from Body -> selects the raw HTML block
        fixture.placeCaret(bodyText, 0);
        assert.equal(fixture.press({ key: 'ArrowUp' }).handled, true);
        assert.equal(fixture.opaqueSourceManager.getSelectedBlock(), opaque);
        assert.equal(opaque.classList.contains('md-block-whole-selected'), true);
        assert.equal(fixture.domUtils.getCleanedHTML(), original);

        // ArrowUp again -> opens temporary gap BEFORE raw HTML block
        assert.equal(fixture.press({ key: 'ArrowUp' }).handled, true);
        const gap = fixture.editor.querySelector('[data-mdw-code-gap="true"]');
        assert.ok(gap);
        assert.equal(gap.nextElementSibling, opaque);
        assert.ok(gap.contains(fixture.selection.getRangeAt(0).startContainer));
        assert.equal(fixture.domUtils.getCleanedHTML(), original, 'untouched gap does not dirty saved HTML');

        // ArrowDown from gap -> selects raw HTML block and reconciles untouched gap away
        assert.equal(fixture.press({ key: 'ArrowDown' }).handled, true);
        assert.equal(fixture.opaqueSourceManager.getSelectedBlock(), opaque);
        assert.ok(!fixture.editor.querySelector('[data-mdw-code-gap]'));

        // ArrowDown again -> moves into Body
        assert.equal(fixture.press({ key: 'ArrowDown' }).handled, true);
        assert.ok(fixture.editor.querySelector('p').contains(fixture.selection.getRangeAt(0).startContainer));
        assert.equal(fixture.domUtils.getCleanedHTML(), original);
    } finally {
        fixture.restoreGlobals();
    }
});

test('trailing raw HTML block allows moving below it into a temporary gap via ArrowDown, ArrowRight, Ctrl+N, and Ctrl+F', async () => {
    for (const keyProps of [{ key: 'ArrowDown' }, { key: 'ArrowRight' }, { key: 'n', ctrlKey: true }, { key: 'f', ctrlKey: true }]) {
        const fixture = await createEditorFixture(`<p>Before</p>${RAW_HTML}`);
        try {
            const opaque = fixture.editor.querySelector('pre.mdw-opaque-source');
            const beforeText = fixture.editor.querySelector('p').firstChild;
            const original = fixture.domUtils.getCleanedHTML();

            fixture.placeCaret(beforeText, beforeText.textContent.length);
            assert.equal(fixture.press(keyProps).handled, true, JSON.stringify(keyProps));
            assert.equal(fixture.opaqueSourceManager.getSelectedBlock(), opaque);

            assert.equal(fixture.press(keyProps).handled, true, JSON.stringify(keyProps));
            const gap = fixture.editor.querySelector('[data-mdw-code-gap="true"]');
            assert.ok(gap, JSON.stringify(keyProps));
            assert.equal(gap.previousElementSibling, opaque);
            assert.ok(gap.contains(fixture.selection.getRangeAt(0).startContainer));
            assert.equal(fixture.domUtils.getCleanedHTML(), original);

            // Typing inside the gap turns it into a real paragraph below the HTML block
            gap.firstChild.textContent += 'After HTML';
            fixture.codeBlockGapManager.reconcile(fixture.selection, false);
            assert.equal(gap.hasAttribute('data-mdw-code-gap'), false);
            assert.match(fixture.domUtils.getCleanedHTML(), /After HTML<\/p>$/);
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('adjacent raw HTML blocks open a temporary gap between them and after the last one', async () => {
    const fixture = await createEditorFixture(`${RAW_HTML}${RAW_HTML}`);
    try {
        const [first, second] = Array.from(fixture.editor.querySelectorAll('pre.mdw-opaque-source'));
        const original = fixture.domUtils.getCleanedHTML();

        // Start on first block -> ArrowUp opens gap above first
        fixture.opaqueSourceManager.selectBlock(first);
        assert.equal(fixture.press({ key: 'ArrowUp' }).handled, true);
        assert.equal(fixture.editor.firstElementChild.getAttribute('data-mdw-code-gap'), 'true');
        assert.equal(fixture.editor.firstElementChild.nextElementSibling, first);

        // ArrowDown -> selects first
        assert.equal(fixture.press({ key: 'ArrowDown' }).handled, true);
        assert.equal(fixture.opaqueSourceManager.getSelectedBlock(), first);

        // ArrowDown -> opens gap BETWEEN first and second
        assert.equal(fixture.press({ key: 'ArrowDown' }).handled, true);
        const middleGap = fixture.editor.querySelector('[data-mdw-code-gap="true"]');
        assert.ok(middleGap);
        assert.equal(middleGap.previousElementSibling, first);
        assert.equal(middleGap.nextElementSibling, second);

        // ArrowDown -> selects second
        assert.equal(fixture.press({ key: 'ArrowDown' }).handled, true);
        assert.equal(fixture.opaqueSourceManager.getSelectedBlock(), second);

        // ArrowDown -> opens gap AFTER second
        assert.equal(fixture.press({ key: 'ArrowDown' }).handled, true);
        const endGap = fixture.editor.querySelector('[data-mdw-code-gap="true"]');
        assert.ok(endGap);
        assert.equal(endGap.previousElementSibling, second);
        assert.equal(endGap.nextElementSibling, null);
        assert.equal(fixture.domUtils.getCleanedHTML(), original);
    } finally {
        fixture.restoreGlobals();
    }
});

test('Enter inserts a paragraph after a selected raw HTML block and Backspace deletes it cleanly', async () => {
    const fixture = await createEditorFixture(`${RAW_HTML}`);
    try {
        const opaque = fixture.editor.querySelector('pre.mdw-opaque-source');
        fixture.opaqueSourceManager.selectBlock(opaque);

        assert.equal(fixture.press({ key: 'Enter' }).handled, true);
        const inserted = opaque.nextElementSibling;
        assert.equal(inserted.tagName, 'P');
        assert.equal(fixture.changeCount, 1);
        assert.equal(fixture.beforeChangeCount, 1);

        // Backspace at start of following paragraph selects the raw HTML block first,
        // then second Backspace deletes it.
        fixture.placeCaret(inserted, 0);
        assert.equal(fixture.press({ key: 'Backspace' }).handled, true);
        assert.equal(fixture.opaqueSourceManager.getSelectedBlock(), opaque);
        assert.equal(fixture.editor.contains(opaque), true);

        assert.equal(fixture.press({ key: 'Backspace' }).handled, true);
        assert.equal(fixture.editor.contains(opaque), false);
        assert.equal(fixture.changeCount, 2);
    } finally {
        fixture.restoreGlobals();
    }
});

// ---- Inline Raw HTML & Reference Link Cursor Navigation Tests -------------

const RAW_INLINE = '<code class="mdw-opaque-source" contenteditable="false" data-mdw-opaque-kind="raw-html-inline" data-mdw-opaque-source="PHNwYW4+">&lt;span&gt;</code>';
const REF_LINK = '<a href="https://example.com" contenteditable="false" data-mdw-opaque-kind="reference-link" data-mdw-opaque-source="W0RvY3NdW2RvY3Nd">Docs</a>';

test('horizontal navigation stops on and crosses inline raw HTML and reference links on both edges', async () => {
    for (const tokenHtml of [RAW_INLINE, REF_LINK]) {
        // Middle of paragraph
        const middle = await createEditorFixture(`<p>ab${tokenHtml}cd</p>`);
        try {
            const p = middle.editor.querySelector('p');
            const token = p.firstElementChild;
            const before = token.previousSibling;
            const after = token.nextSibling;

            middle.placeCaret(before, 2);
            assert.equal(middle.press({ key: 'ArrowRight' }).handled, true);
            assert.equal(middle.opaqueSourceManager.getSelectedInline(), token);
            assert.equal(token.classList.contains('md-opaque-selected'), true);

            assert.equal(middle.press({ key: 'ArrowRight' }).handled, true);
            assert.equal(middle.selection.getRangeAt(0).startContainer, after);
            assert.equal(middle.selection.getRangeAt(0).startOffset, 0);
            assert.equal(token.classList.contains('md-opaque-selected'), false);

            assert.equal(middle.press({ key: 'ArrowLeft' }).handled, true);
            assert.equal(middle.opaqueSourceManager.getSelectedInline(), token);

            assert.equal(middle.press({ key: 'ArrowLeft' }).handled, true);
            assert.equal(middle.selection.getRangeAt(0).startContainer, before);
            assert.equal(middle.selection.getRangeAt(0).startOffset, 2);
        } finally {
            middle.restoreGlobals();
        }

        // At very start and very end of paragraph (no outer text node)
        const edges = await createEditorFixture(`<p>${tokenHtml}</p>`);
        try {
            const p = edges.editor.querySelector('p');
            const token = p.firstElementChild;

            edges.placeCaret(p, 0);
            assert.equal(edges.press({ key: 'ArrowRight' }).handled, true);
            assert.equal(edges.opaqueSourceManager.getSelectedInline(), token);

            assert.equal(edges.press({ key: 'ArrowRight' }).handled, true);
            assert.equal(edges.selection.getRangeAt(0).startContainer, p);
            assert.equal(edges.selection.getRangeAt(0).startOffset, 1);

            assert.equal(edges.press({ key: 'ArrowLeft' }).handled, true);
            assert.equal(edges.opaqueSourceManager.getSelectedInline(), token);

            assert.equal(edges.press({ key: 'ArrowLeft' }).handled, true);
            assert.equal(edges.selection.getRangeAt(0).startContainer, p);
            assert.equal(edges.selection.getRangeAt(0).startOffset, 0);

            // Home / End land outside the inline opaque element, never inside it
            edges.placeCaret(p, 0);
            edges.cursorManager.moveCursorToLineEnd();
            assert.equal(edges.selection.getRangeAt(0).startContainer, p);
            assert.equal(edges.selection.getRangeAt(0).startOffset, 1);

            edges.cursorManager.moveCursorToLineStart();
            assert.equal(edges.selection.getRangeAt(0).startContainer, p);
            assert.equal(edges.selection.getRangeAt(0).startOffset, 0);
        } finally {
            edges.restoreGlobals();
        }
    }
});

test('inline raw HTML survives DOMUtils inline-code cleanup and deletes cleanly with Backspace', async () => {
    const fixture = await createEditorFixture(`<p>Before ${RAW_INLINE}</p>`);
    try {
        const p = fixture.editor.querySelector('p');
        const token = p.querySelector('code.mdw-opaque-source');
        const originalText = token.textContent;

        fixture.domUtils.ensureInlineCodeSpaces();
        fixture.domUtils.normalizeInlineCodeAfterInput();
        assert.equal(p.contains(token), true);
        assert.equal(token.textContent, originalText);

        // Place caret immediately after inline raw HTML and press Backspace
        fixture.placeCaret(p, p.childNodes.length);
        assert.equal(fixture.press({ key: 'Backspace' }).handled, true);
        assert.equal(p.contains(token), false);
        assert.equal(fixture.changeCount, 1);
    } finally {
        fixture.restoreGlobals();
    }
});
