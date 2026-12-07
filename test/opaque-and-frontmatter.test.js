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
    return import(require('node:url').pathToFileURL(path.join(__dirname, '..', relativePath)).href);
}

const { MarkdownDocument, MarkdownEditorProvider } = loadHostModules();
const domUtilsModulePromise = importModule('media/modules/DOMUtils.js');
const cursorManagerModulePromise = importModule('media/modules/CursorManager.js');
const codeBlockGapManagerModulePromise = importModule('media/modules/CodeBlockGapManager.js');
const opaqueSourceManagerModulePromise = importModule('media/modules/OpaqueSourceManager.js');
const blockObjectSelectionModulePromise = importModule('media/modules/BlockObjectSelection.js');
const codeBlockManagerModulePromise = importModule('media/modules/CodeBlockManager.js');
const frontMatterHelperModulePromise = importModule('media/modules/FrontMatterHelper.js');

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

test('/frontmatter inserts a YAML front matter block at the very top and avoids stray blank lines', async () => {
    const { insertFrontMatterAtTop } = await frontMatterHelperModulePromise;
    const provider = new MarkdownEditorProvider({});

    // Empty document
    const emptyFixture = await createEditorFixture('<p><br></p>');
    try {
        let savedStates = 0;
        let decorated = null;
        const origin = emptyFixture.editor.querySelector('p');
        const result = insertFrontMatterAtTop(emptyFixture.editor, {
            originNode: origin,
            fromSlashText: true,
            beforeChange: () => { savedStates++; },
            decorateBlock: (pre, format) => { decorated = { pre, format }; },
        });
        assert.equal(result.created, true);
        assert.equal(result.isOpaque, false);
        assert.equal(savedStates, 1);
        assert.equal(decorated.pre, result.pre);
        assert.equal(decorated.format, 'yaml');
        assert.equal(emptyFixture.editor.firstElementChild, result.pre);
        assert.equal(emptyFixture.editor.children.length, 1);
        assert.equal(result.pre.getAttribute('data-mdw-front-matter'), 'yaml');
        assert.equal(result.pre.querySelector('code').className, 'language-yaml');
        assert.equal(
            provider.htmlToMarkdown(emptyFixture.domUtils.getCleanedHTML(), createTextDocument('')),
            '---\n---\n'
        );

        result.pre.querySelector('code').textContent = 'title: New Doc\n';
        assert.equal(
            provider.htmlToMarkdown(emptyFixture.domUtils.getCleanedHTML(), createTextDocument('')),
            '---\ntitle: New Doc\n---\n'
        );
    } finally {
        emptyFixture.restoreGlobals();
    }

    // Typed /frontmatter on a blank line at the bottom of an existing document
    const bottomFixture = await createEditorFixture('<h1>Heading</h1><p>Body</p><p></p>');
    try {
        const emptyP = bottomFixture.editor.lastElementChild;
        const result = insertFrontMatterAtTop(bottomFixture.editor, {
            originNode: emptyP,
            fromSlashText: true,
        });
        assert.equal(result.created, true);
        assert.equal(bottomFixture.editor.firstElementChild, result.pre);
        assert.equal(bottomFixture.editor.contains(emptyP), false);
        assert.equal(
            provider.htmlToMarkdown(bottomFixture.domUtils.getCleanedHTML(), createTextDocument('# Heading\n\nBody\n')),
            '---\n---\n\n# Heading\n\nBody\n'
        );
    } finally {
        bottomFixture.restoreGlobals();
    }

    // Typed /frontmatter inline after text on a paragraph -> keeps the paragraph intact
    const inlineFixture = await createEditorFixture('<h1>Heading</h1><p>Keep me </p>');
    try {
        const textNode = inlineFixture.editor.querySelector('p').firstChild;
        const result = insertFrontMatterAtTop(inlineFixture.editor, {
            originNode: textNode,
            fromSlashText: true,
        });
        assert.equal(result.created, true);
        assert.equal(inlineFixture.editor.firstElementChild, result.pre);
        assert.equal(inlineFixture.editor.querySelector('p').textContent, 'Keep me ');
    } finally {
        inlineFixture.restoreGlobals();
    }

    // Triggered via InsertCommandMenu (fromSlashText: false) on an intentional blank line -> preserves blank line
    const menuFixture = await createEditorFixture('<h1>Heading</h1><p><br></p><p>Body</p>');
    try {
        const blankP = menuFixture.editor.children[1];
        const result = insertFrontMatterAtTop(menuFixture.editor, {
            originNode: blankP,
            fromSlashText: false,
        });
        assert.equal(result.created, true);
        assert.equal(menuFixture.editor.firstElementChild, result.pre);
        assert.equal(menuFixture.editor.contains(blankP), true);
    } finally {
        menuFixture.restoreGlobals();
    }
});

test('/frontmatter focuses an existing leading front matter block without creating a duplicate', async () => {
    const { insertFrontMatterAtTop } = await frontMatterHelperModulePromise;

    // Existing TOML front matter at top, invoked from body paragraph
    const existingFixture = await createEditorFixture(
        '<pre class="mdw-front-matter" data-mdw-front-matter="toml"><code class="language-toml">title = "Keep"\n</code></pre><p>Body</p><p></p>'
    );
    try {
        const existingPre = existingFixture.editor.querySelector('pre.mdw-front-matter');
        const emptyP = existingFixture.editor.lastElementChild;
        let savedStates = 0;
        const result = insertFrontMatterAtTop(existingFixture.editor, {
            originNode: emptyP,
            fromSlashText: true,
            beforeChange: () => { savedStates++; },
        });
        assert.equal(result.created, false);
        assert.equal(result.mutated, true);
        assert.equal(result.isOpaque, false);
        assert.equal(result.pre, existingPre);
        assert.equal(savedStates, 1);
        assert.equal(existingFixture.editor.querySelectorAll('pre.mdw-front-matter').length, 1);
        assert.equal(existingFixture.editor.contains(emptyP), false);
    } finally {
        existingFixture.restoreGlobals();
    }

    // Typed /frontmatter in an empty paragraph above existing YAML front matter
    const aboveFixture = await createEditorFixture(
        '<p></p><pre class="mdw-front-matter" data-mdw-front-matter="yaml"><code class="language-yaml">title: Top\n</code></pre><p>Body</p>'
    );
    try {
        const emptyTop = aboveFixture.editor.firstElementChild;
        const existingPre = aboveFixture.editor.querySelector('pre.mdw-front-matter');
        const result = insertFrontMatterAtTop(aboveFixture.editor, {
            originNode: emptyTop,
            fromSlashText: true,
        });
        assert.equal(result.created, false);
        assert.equal(result.pre, existingPre);
        assert.equal(aboveFixture.editor.firstElementChild, existingPre);
        assert.equal(aboveFixture.editor.querySelectorAll('pre.mdw-front-matter').length, 1);
    } finally {
        aboveFixture.restoreGlobals();
    }

    // Existing opaque front matter fallback -> reports isOpaque and avoids duplicating
    const opaqueFixture = await createEditorFixture(
        '<pre class="mdw-opaque-source" contenteditable="false" data-mdw-opaque-kind="front-matter" data-mdw-opaque-source="LS0tCg=="><code class="language-markdown">---</code></pre><p>Body</p>'
    );
    try {
        const existingOpaque = opaqueFixture.editor.firstElementChild;
        const result = insertFrontMatterAtTop(opaqueFixture.editor, {
            originNode: opaqueFixture.editor.querySelector('p'),
            fromSlashText: false,
        });
        assert.equal(result.created, false);
        assert.equal(result.mutated, false);
        assert.equal(result.isOpaque, true);
        assert.equal(result.pre, existingOpaque);
        assert.equal(opaqueFixture.editor.querySelectorAll('pre').length, 1);
    } finally {
        opaqueFixture.restoreGlobals();
    }
});

test('/frontmatter is registered as a built-in slash command in both host and webview', () => {
    const editorSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'editor.js'), 'utf8');
    assert.match(editorSource, /id:\s*'frontmatter'/);
    const providerSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'editor', 'MarkdownEditorProvider.ts'), 'utf8');
    assert.match(providerSource, /builtInSlashCommandIds\s*=\s*new Set\(\[[^\]]*'frontmatter'/);
});

test('no gap, caret, or text input is allowed above leading front matter', async () => {
    const {
        normalizeCaretAboveFrontMatter,
        handleBeforeInputAboveFrontMatter,
    } = await frontMatterHelperModulePromise;

    const fixture = await createEditorFixture(
        '<pre class="mdw-front-matter" data-mdw-front-matter="yaml"><div class="code-block-toolbar" contenteditable="false" data-exclude-from-markdown="true"><span class="code-block-language" data-front-matter-label="true">Front Matter (YAML)</span><div class="code-block-actions"><button type="button" class="code-block-copy-btn">Copy</button></div></div><code class="language-yaml">title: Demo\n</code></pre><p>Body</p>'
    );
    try {
        const pre = fixture.editor.querySelector('pre.mdw-front-matter');
        const code = pre.querySelector('code');
        const body = fixture.editor.querySelector('p');

        // CodeBlockGapManager refuses to open a gap above front matter
        fixture.placeCaret(code.firstChild, 0);
        assert.equal(fixture.codeBlockGapManager.moveToGap(pre, 'up', fixture.selection, true), false);
        assert.equal(fixture.editor.querySelectorAll('[data-mdw-code-gap]').length, 0);

        // Moving down below front matter still works normally when front matter is the only block
        body.remove();
        assert.equal(fixture.codeBlockGapManager.moveToGap(pre, 'down', fixture.selection, true), true);
        assert.equal(fixture.editor.querySelector('[data-mdw-code-gap="true"]').previousElementSibling, pre);
        fixture.editor.querySelector('[data-mdw-code-gap="true"]').remove();
        fixture.editor.appendChild(body);

        // Caret at (editor, 0) or (pre, 0) snaps into front matter code
        fixture.placeCaret(fixture.editor, 0);
        assert.equal(normalizeCaretAboveFrontMatter(fixture.editor, fixture.selection), true);
        assert.equal(code.contains(fixture.selection.getRangeAt(0).startContainer), true);
        assert.equal(fixture.selection.getRangeAt(0).startOffset, 0);

        fixture.placeCaret(pre, 0);
        assert.equal(normalizeCaretAboveFrontMatter(fixture.editor, fixture.selection), true);
        assert.equal(code.contains(fixture.selection.getRangeAt(0).startContainer), true);

        // Select-all spanning across front matter and body is NOT blocked
        const allRange = document.createRange();
        allRange.selectNodeContents(fixture.editor);
        fixture.selection.removeAllRanges();
        fixture.selection.addRange(allRange);
        assert.equal(normalizeCaretAboveFrontMatter(fixture.editor, fixture.selection), false);

        // beforeinput strictly before front matter is prevented and redirects caret into code
        fixture.placeCaret(fixture.editor, 0);
        let prevented = false;
        let stopped = false;
        const beforeInputEvent = {
            inputType: 'insertText',
            data: 'X',
            preventDefault() { prevented = true; },
            stopPropagation() { stopped = true; },
        };
        assert.equal(handleBeforeInputAboveFrontMatter(fixture.editor, beforeInputEvent, fixture.selection), true);
        assert.equal(prevented, true);
        assert.equal(stopped, true);
        assert.equal(code.contains(fixture.selection.getRangeAt(0).startContainer), true);

        // Normal beforeinput inside front matter code is NOT blocked
        prevented = false;
        stopped = false;
        assert.equal(handleBeforeInputAboveFrontMatter(fixture.editor, beforeInputEvent, fixture.selection), false);
        assert.equal(prevented, false);
    } finally {
        fixture.restoreGlobals();
    }
});

test('CodeBlockManager collapses Front Matter by default with key preview, respects default setting, and navigates cleanly', async () => {
    const {
        extractFrontMatterPreviewKeys,
        formatFrontMatterPreviewSummary,
    } = await frontMatterHelperModulePromise;

    // Key extraction for YAML and TOML
    assert.deepEqual(
        extractFrontMatterPreviewKeys('title: Hello\ndate: 2026-12-06\ntags:\n  - a\n  - b\npublished: true\n# comment\nnested:\n  child: ignored\n', 'yaml'),
        ['title', 'date', 'tags', 'published', 'nested']
    );
    assert.equal(
        formatFrontMatterPreviewSummary('title: A\ndate: B\ntags: C\npublished: true\n', 'yaml'),
        'title, date, tags, published'
    );
    assert.equal(
        formatFrontMatterPreviewSummary('a: 1\nb: 2\nc: 3\nd: 4\ne: 5\nf: 6\ng: 7\nh: 8\n', 'yaml'),
        'a, b, c, d, e, f +2'
    );
    assert.deepEqual(
        extractFrontMatterPreviewKeys('title = "Hello"\ndate = 2026-12-06\n[extra]\nsub = 1\n', 'toml'),
        ['title', 'date', 'extra']
    );

    const fixture = await createEditorFixture(
        '<pre class="mdw-front-matter" data-mdw-front-matter="yaml"><code class="language-yaml">title: Demo\ndate: 2026-12-06\ntags:\n  - note\npublished: true\n</code></pre><p>Body</p>'
    );
    try {
        const { CodeBlockManager } = await codeBlockManagerModulePromise;
        let placedInCode = 0;
        let movedBelow = 0;
        let lastFocused = null;
        const manager = Object.assign(Object.create(CodeBlockManager.prototype), {
            editor: fixture.editor,
            cursorManager: fixture.cursorManager,
            SUPPORTED_LANGUAGES: ['yaml', 'toml', 'plaintext'],
            mermaidExportMenu: null,
            transientMathSources: new Set(),
            getFrontMatterCollapsedByDefault: () => true,
            moveBelowCollapsedFrontMatter: () => { movedBelow++; return true; },
            _isMermaidLanguage: () => false,
            _isMathLanguage: () => false,
            _isHtmlLanguage: () => false,
            _clearMermaidPreview: () => {},
            _clearMathPreview: () => {},
            _clearHtmlPreview: () => {},
            _resetCopyButtonState: () => {},
            _ensureCopyButtonStateReconciler: () => {},
            focusCodeBlockAction(_pre, btn) {
                lastFocused = btn;
                return true;
            },
            _placeCaretAtCodeStart(pre) {
                placedInCode++;
                return CodeBlockManager.prototype._placeCaretAtCodeStart.call(this, pre);
            },
        });
        const pre = fixture.editor.querySelector('pre.mdw-front-matter');
        const code = pre.querySelector('code');
        manager.addCodeBlockControls(pre, 'yaml');
        const toolbar = pre.querySelector('.code-block-toolbar');
        const toggleBtn = toolbar.querySelector('.front-matter-toggle');
        const copyBtn = toolbar.querySelector('.code-block-copy-btn');
        const preview = toolbar.querySelector('.front-matter-preview');
        assert.ok(toggleBtn);
        assert.ok(copyBtn);
        assert.equal(pre.getAttribute('data-front-matter-collapsed'), 'true');
        assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
        assert.equal(preview.textContent, 'title, date, tags, published');
        assert.doesNotMatch(fixture.domUtils.getCleanedHTML(), /data-front-matter-collapsed/);

        // Collapsed: Right steps toggle -> copy -> below; Down moves below; Up/Left stay inside toolbar
        assert.equal(manager._navigateToolbarAction(pre, toolbar, toggleBtn, 'up'), 'handled');
        assert.equal(manager._navigateToolbarAction(pre, toolbar, toggleBtn, 'left'), 'handled');
        assert.equal(movedBelow, 0);
        assert.equal(manager._navigateToolbarAction(pre, toolbar, toggleBtn, 'right'), 'handled');
        assert.equal(lastFocused, copyBtn);
        assert.equal(manager._navigateToolbarAction(pre, toolbar, copyBtn, 'left'), 'handled');
        assert.equal(lastFocused, toggleBtn);
        assert.equal(manager._navigateToolbarAction(pre, toolbar, toggleBtn, 'down'), 'handled');
        assert.equal(movedBelow, 1);
        assert.equal(manager._navigateToolbarAction(pre, toolbar, copyBtn, 'right'), 'handled');
        assert.equal(movedBelow, 2);

        // Applying setting frontMatterCollapsedByDefault = false expands the block
        manager.applyFrontMatterCollapsedDefault(false);
        assert.equal(pre.getAttribute('data-front-matter-collapsed'), 'false');
        assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');

        // Expanded: Down and Right (from Copy) move caret into Front Matter code
        assert.equal(manager._navigateToolbarAction(pre, toolbar, copyBtn, 'up'), 'handled');
        assert.equal(placedInCode, 0);
        assert.equal(!!pre.querySelector('.code-block-language.nav-selected'), false);

        assert.equal(manager._navigateToolbarAction(pre, toolbar, copyBtn, 'down'), 'handled');
        assert.equal(placedInCode, 1);
        assert.equal(code.contains(fixture.selection.getRangeAt(0).startContainer), true);

        assert.equal(manager._navigateToolbarAction(pre, toolbar, copyBtn, 'right'), 'handled');
        assert.equal(placedInCode, 2);
        assert.equal(code.contains(fixture.selection.getRangeAt(0).startContainer), true);

        // Stray duplicate toolbars inside front matter are reconciled down to a single front-matter toolbar
        const strayToolbar = document.createElement('div');
        strayToolbar.className = 'code-block-toolbar';
        pre.appendChild(strayToolbar);
        assert.equal(manager._hasExpectedCodeBlockControls(pre, 'yaml'), false);
        manager.addCodeBlockControls(pre, 'yaml');
        assert.equal(pre.querySelectorAll('.code-block-toolbar').length, 1);
        assert.equal(manager._hasExpectedCodeBlockControls(pre, 'yaml'), true);
    } finally {
        fixture.restoreGlobals();
    }
});

test('Ctrl+K on an empty line inside front matter removes the empty line and moves the caret up one line', async () => {
    const { computeFrontMatterCtrlKEmptyLineDeletion } = await frontMatterHelperModulePromise;

    // Empty trailing line -> removed, caret moves to end of previous line
    assert.deepEqual(
        computeFrontMatterCtrlKEmptyLineDeletion('title: A\n\n', 9),
        { changed: true, nextText: 'title: A\n', nextOffset: 8 }
    );

    // Empty middle line -> removed, caret moves up to end of previous line
    assert.deepEqual(
        computeFrontMatterCtrlKEmptyLineDeletion('title: A\n\ndate: B\n', 9),
        { changed: true, nextText: 'title: A\ndate: B\n', nextOffset: 8 }
    );

    // Two consecutive empty lines -> deletes bottom empty line and steps up to the remaining empty line
    assert.deepEqual(
        computeFrontMatterCtrlKEmptyLineDeletion('title: A\n\n\n', 10),
        { changed: true, nextText: 'title: A\n\n', nextOffset: 9 }
    );

    // Leading empty line -> removed, caret stays at start of line 0
    assert.deepEqual(
        computeFrontMatterCtrlKEmptyLineDeletion('\ntitle: A\n', 0),
        { changed: true, nextText: 'title: A\n', nextOffset: 0 }
    );

    // Sole empty line -> no-op (keeps front matter editable without leaking into body)
    assert.deepEqual(
        computeFrontMatterCtrlKEmptyLineDeletion('\n', 0),
        { changed: false, nextText: '\n', nextOffset: 0 }
    );

    // Non-empty line -> returns null so normal kill-to-line-end runs
    assert.equal(computeFrontMatterCtrlKEmptyLineDeletion('title: A\n', 5), null);
    assert.equal(computeFrontMatterCtrlKEmptyLineDeletion('title: A\n', 8), null);
});

test('parseLeadingFrontMatterText parses YAML and TOML front matter at the start of pasted text', async () => {
    const { parseLeadingFrontMatterText } = await frontMatterHelperModulePromise;

    assert.deepEqual(
        parseLeadingFrontMatterText('---\ntitle: Hello\ntags:\n  - a\n---\n\n# Heading\n'),
        {
            format: 'yaml',
            close: '---',
            body: 'title: Hello\ntags:\n  - a\n',
            remaining: '\n# Heading\n',
        }
    );

    assert.deepEqual(
        parseLeadingFrontMatterText('\uFEFF---\r\ntitle: Dots\r\n...\r\nBody'),
        {
            format: 'yaml',
            close: '...',
            body: 'title: Dots\n',
            remaining: 'Body',
        }
    );

    assert.deepEqual(
        parseLeadingFrontMatterText('+++\ntitle = "Toml"\n+++\n'),
        {
            format: 'toml',
            close: '+++',
            body: 'title = "Toml"\n',
            remaining: '',
        }
    );

    assert.deepEqual(
        parseLeadingFrontMatterText('---\n---'),
        {
            format: 'yaml',
            close: '---',
            body: '',
            remaining: '',
        }
    );

    // Non-front-matter inputs
    assert.equal(parseLeadingFrontMatterText(''), null);
    assert.equal(parseLeadingFrontMatterText('---'), null);
    assert.equal(parseLeadingFrontMatterText('---\ntitle: Unclosed'), null);
    assert.equal(parseLeadingFrontMatterText('Intro\n---\ntitle: Late\n---'), null);
    assert.equal(parseLeadingFrontMatterText('----\ntitle: Four\n----'), null);
});

test('isAtDocumentStartLineForFrontMatter matches only the very first plain top-level line without existing front matter', async () => {
    const { isAtDocumentStartLineForFrontMatter } = await frontMatterHelperModulePromise;

    const firstLine = await createEditorFixture('<p>---</p><p>Later</p>');
    try {
        assert.equal(
            isAtDocumentStartLineForFrontMatter(firstLine.editor, firstLine.editor.querySelector('p').firstChild),
            true
        );
        assert.equal(
            isAtDocumentStartLineForFrontMatter(firstLine.editor, firstLine.editor.querySelectorAll('p')[1].firstChild),
            false
        );
    } finally {
        firstLine.restoreGlobals();
    }

    const afterBr = await createEditorFixture('<p>foo<br>---</p>');
    try {
        assert.equal(
            isAtDocumentStartLineForFrontMatter(afterBr.editor, afterBr.editor.querySelector('p').lastChild),
            false
        );
    } finally {
        afterBr.restoreGlobals();
    }

    for (const html of [
        '<h1>---</h1>',
        '<ul><li>---</li></ul>',
        '<blockquote><p>---</p></blockquote>',
        '<table><tbody><tr><td>---</td></tr></tbody></table>',
        '<pre><code>---</code></pre>',
        '<pre class="mdw-front-matter" data-mdw-front-matter="yaml"><code class="language-yaml">title: A\n</code></pre><p>---</p>',
    ]) {
        const fixture = await createEditorFixture(html);
        try {
            const target = fixture.editor.querySelector('p:last-of-type, h1, li, td, code');
            assert.equal(
                isAtDocumentStartLineForFrontMatter(fixture.editor, target.firstChild || target),
                false,
                html
            );
        } finally {
            fixture.restoreGlobals();
        }
    }
});

test('getFrontMatterRangeDeletePlan and isEmptyFrontMatterBlock classify whole, cross-block, partial, and empty front matter selections', async () => {
    const { getFrontMatterRangeDeletePlan, isEmptyFrontMatterBlock } = await frontMatterHelperModulePromise;

    const fixture = await createEditorFixture(
        '<pre class="mdw-front-matter" data-mdw-front-matter="yaml"><div class="code-block-toolbar front-matter-toolbar" contenteditable="false" data-exclude-from-markdown="true"></div><code class="language-yaml">title: Hello\ndate: 2026\n</code></pre><p>Body text</p>'
    );
    try {
        const { editor } = fixture;
        const doc = editor.ownerDocument;
        const fm = editor.querySelector('pre.mdw-front-matter');
        const code = fm.querySelector('code');
        const codeText = code.firstChild;
        const bodyText = editor.querySelector('p').firstChild;

        assert.equal(isEmptyFrontMatterBlock(fm), false);

        // Selecting all text inside code up to the trailing sentinel newline -> whole-block
        const fullCode = doc.createRange();
        fullCode.setStart(codeText, 0);
        fullCode.setEnd(codeText, 'title: Hello\ndate: 2026'.length);
        assert.deepEqual(getFrontMatterRangeDeletePlan(editor, fullCode), {
            frontMatter: fm,
            mode: 'whole-block',
        });

        // Partial selection inside code -> null
        const partialStart = doc.createRange();
        partialStart.setStart(codeText, 7);
        partialStart.setEnd(codeText, 'title: Hello\ndate: 2026'.length);
        assert.equal(getFrontMatterRangeDeletePlan(editor, partialStart), null);

        const partialEnd = doc.createRange();
        partialEnd.setStart(codeText, 0);
        partialEnd.setEnd(codeText, 'title: Hello'.length);
        assert.equal(getFrontMatterRangeDeletePlan(editor, partialEnd), null);

        // Selecting from front matter start to offset 0 of following body -> whole-block
        const toBodyStart = doc.createRange();
        toBodyStart.setStart(codeText, 0);
        toBodyStart.setEnd(bodyText, 0);
        assert.deepEqual(getFrontMatterRangeDeletePlan(editor, toBodyStart), {
            frontMatter: fm,
            mode: 'whole-block',
        });

        // Selecting from front matter start partway into following body -> block-and-following
        const intoBody = doc.createRange();
        intoBody.setStart(codeText, 0);
        intoBody.setEnd(bodyText, 5);
        assert.deepEqual(getFrontMatterRangeDeletePlan(editor, intoBody), {
            frontMatter: fm,
            mode: 'block-and-following',
            endContainer: bodyText,
            endOffset: 5,
        });

        // Collapsed front matter selected via editor boundaries -> whole-block
        fm.setAttribute('data-front-matter-collapsed', 'true');
        const collapsedWhole = doc.createRange();
        collapsedWhole.setStart(editor, 0);
        collapsedWhole.setEnd(editor, 1);
        assert.deepEqual(getFrontMatterRangeDeletePlan(editor, collapsedWhole), {
            frontMatter: fm,
            mode: 'whole-block',
        });

        // Empty front matter checks
        code.textContent = '\n';
        assert.equal(isEmptyFrontMatterBlock(fm), true);
        code.remove();
        assert.equal(isEmptyFrontMatterBlock(fm), true);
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
