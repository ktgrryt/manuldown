const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');

const toolbarManagerSource = fs.readFileSync(
    path.join(__dirname, '..', 'media', 'modules', 'ToolbarManager.js'),
    'utf8'
);
const toolbarManagerModulePromise = import(
    `data:text/javascript;base64,${Buffer.from(toolbarManagerSource).toString('base64')}`
);

async function createToolbarManager() {
    const { ToolbarManager } = await toolbarManagerModulePromise;
    const savedStates = [];
    const manager = new ToolbarManager(
        { focus: () => {} },
        { saveState: () => savedStates.push(true) }
    );
    manager.isSelectionInTableCellContext = () => false;
    manager.isSelectionInListContext = () => false;
    manager.updateToolbarState = () => {};
    return { manager, savedStates };
}

test('PDF export opens without moving a read-only object selection or adding editor history', async () => {
    const { ToolbarManager } = await toolbarManagerModulePromise;
    let opened = 0;
    const manager = new ToolbarManager(
        { focus: () => assert.fail('PDF preview owns its focus') },
        { saveState: () => assert.fail('PDF export must not add an editing undo step') },
        { onExportPdf: () => { opened++; } }
    );
    manager.isSelectionOnReadOnlyObject = () => true;
    manager.executeCommand('exportPdf');
    assert.equal(opened, 1);
});

test('HTML export opens without moving a read-only object selection or adding editor history', async () => {
    const { ToolbarManager } = await toolbarManagerModulePromise;
    let opened = 0;
    const manager = new ToolbarManager(
        { focus: () => assert.fail('HTML export owns its focus') },
        { saveState: () => assert.fail('HTML export must not add an editing undo step') },
        { onExportHtml: () => { opened++; } }
    );
    manager.isSelectionOnReadOnlyObject = () => true;
    manager.executeCommand('exportHtml');
    assert.equal(opened, 1);
});

test('Markdown ZIP export opens without moving a read-only object selection or adding editor history', async () => {
    const { ToolbarManager } = await toolbarManagerModulePromise;
    let opened = 0;
    const manager = new ToolbarManager(
        { focus: () => assert.fail('Markdown ZIP export owns its focus') },
        { saveState: () => assert.fail('Markdown ZIP export must not add an editing undo step') },
        { onExportMarkdownZip: () => { opened++; } }
    );
    manager.isSelectionOnReadOnlyObject = () => true;
    manager.executeCommand('exportMarkdownZip');
    assert.equal(opened, 1);
});

for (const command of ['bold', 'italic', 'strikethrough', 'inlinecode']) {
    test(`${command} delegates the selected cell range before creating a native caret`, async () => {
        const { ToolbarManager } = await toolbarManagerModulePromise;
        const calls = [];
        const manager = new ToolbarManager(
            { focus: () => assert.fail('Cell formatting must not move the caret first') },
            { saveState: () => assert.fail('Cell formatting owns its single undo step') },
            { onFormatSelectedCells: selectedCommand => { calls.push(selectedCommand); return true; } }
        );
        manager.toggleInlineCode = () => assert.fail('Do not format an unrelated native range');
        manager.updateToolbarState = () => calls.push('update toolbar');
        manager.executeCommand(command);
        assert.deepEqual(calls, [command, 'update toolbar']);
    });
}

test('inline code uses the normal text command when there is no cell range', async () => {
    const { manager } = await createToolbarManager();
    const calls = [];
    manager.onFormatSelectedCells = command => { calls.push(['cells', command]); return false; };
    manager.toggleInlineCode = () => calls.push('native text');
    manager.executeCommand('inlinecode');
    assert.deepEqual(calls, [['cells', 'inlinecode'], 'native text']);
});

test('clicking the active heading level toggles it back to a paragraph', async () => {
    const { manager, savedStates } = await createToolbarManager();
    const formattedBlocks = [];
    manager.getActiveHeadingCommand = () => 'h1';
    manager.formatBlock = (tag) => formattedBlocks.push(tag);

    manager.executeCommand('h1');

    assert.deepEqual(formattedBlocks, ['p']);
    assert.equal(savedStates.length, 1);
});

test('clicking a different heading level still changes the heading level', async () => {
    const { manager } = await createToolbarManager();
    const formattedBlocks = [];
    manager.getActiveHeadingCommand = () => 'h1';
    manager.formatBlock = (tag) => formattedBlocks.push(tag);

    manager.executeCommand('h2');

    assert.deepEqual(formattedBlocks, ['h2']);
});

for (const command of ['h4', 'h5', 'h6']) {
    test(`${command} formats text, toggles the active heading, and respects list and table restrictions`, async () => {
        const { manager } = await createToolbarManager();
        const formatted = [];
        manager.getActiveHeadingCommand = () => null;
        manager.formatBlock = tag => formatted.push(tag);
        manager.executeCommand(command);
        manager.getActiveHeadingCommand = () => command;
        manager.executeCommand(command);
        manager.isSelectionInListContext = () => true;
        manager.executeCommand(command);
        manager.isSelectionInListContext = () => false;
        manager.isSelectionInTableCellContext = () => true;
        manager.executeCommand(command);
        assert.deepEqual(formatted, [command, 'p']);
        assert.ok(manager.headingLevelCommands.has(command));
    });
}

test('the footnote toolbar command dispatches insertion only in an allowed context', async () => {
    const { manager, savedStates } = await createToolbarManager();
    let inserted = 0;
    manager.onInsertFootnote = () => { inserted++; };
    manager.canInsertFootnote = () => true;
    manager.executeCommand('footnote');
    manager.canInsertFootnote = () => false;
    manager.executeCommand('footnote');
    assert.equal(inserted, 1);
    assert.equal(savedStates.length, 0);
});

test('the active heading button remains enabled and exposes its pressed state', async () => {
    const { manager } = await createToolbarManager();
    const classes = new Set();
    const attributes = new Map();
    const button = {
        disabled: false,
        classList: {
            toggle: (name, enabled) => {
                if (enabled) {
                    classes.add(name);
                } else {
                    classes.delete(name);
                }
            },
        },
        setAttribute: (name, value) => attributes.set(name, value),
        removeAttribute: (name) => attributes.delete(name),
    };
    manager.commandButtons.set('h1', button);
    manager.isSelectionInHeadingContext = () => true;
    manager.isSelectionInCodeBlockContext = () => false;
    manager.getActiveHeadingCommand = () => 'h1';

    manager.updateCommandAvailability();

    assert.equal(button.disabled, false);
    assert.equal(classes.has('is-current-heading'), true);
    assert.equal(classes.has('is-disabled'), false);
    assert.equal(attributes.get('aria-pressed'), 'true');
    assert.equal(attributes.has('aria-disabled'), false);
});

async function inlineCodeFixture(t, html) {
    const domWindow = domino.createWindow(`<div id="editor" contenteditable="true">${html}</div>`);
    const editor = domWindow.document.getElementById('editor');
    let activeElement = editor;
    Object.defineProperty(domWindow.document, 'activeElement', { get: () => activeElement });
    const { ToolbarManager } = await toolbarManagerModulePromise;
    const savedStates = [];
    const manager = new ToolbarManager(editor, { saveState: () => savedStates.push(true) });
    let range = null;
    domWindow.getSelection = () => ({
        rangeCount: range ? 1 : 0,
        getRangeAt: () => range,
    });
    const originals = {};
    for (const [key, value] of Object.entries({
        window: domWindow, document: domWindow.document,
        Node: domWindow.Node, NodeFilter: domWindow.NodeFilter,
    })) {
        originals[key] = global[key];
        global[key] = value;
    }
    t.after(() => {
        for (const key of Object.keys(originals)) {
            if (originals[key] === undefined) delete global[key];
            else global[key] = originals[key];
        }
    });
    const select = (node, startOffset, endOffset = startOffset) => {
        activeElement = editor;
        range = {
            startContainer: node, endContainer: node,
            startOffset, endOffset, collapsed: startOffset === endOffset,
            intersectsNode: (candidate) => candidate === node || candidate.contains(node),
        };
    };
    const focus = element => {
        activeElement = element;
        if (element !== editor) range = null;
        const event = domWindow.document.createEvent('Event');
        event.initEvent('focusin', true, false);
        element.dispatchEvent(event);
    };
    Object.defineProperty(editor, 'focus', { value: () => focus(editor), configurable: true });
    return { manager, editor, select, focus, savedStates };
}

const editingCommands = ['bold', 'italic', 'strikethrough', 'inlinecode', 'h1', 'h2', 'h3', 'ul', 'ol',
    'checkbox', 'quote', 'codeblock', 'table', 'image', 'link', 'footnote', 'math', 'mathblock'];

async function formattingSelectionFixture(t, html, active = false) {
    const f = await inlineCodeFixture(t, html);
    const editor = f.editor;
    const offsetAt = (node, offset) => {
        let total = node.nodeType === 3 ? offset : Array.from(node.childNodes).slice(0, offset)
            .reduce((sum, child) => sum + child.textContent.length, 0);
        while (node && node !== editor) {
            for (let previous = node.previousSibling; previous; previous = previous.previousSibling) {
                total += previous.textContent.length;
            }
            node = node.parentNode;
        }
        return total;
    };
    class TextRange {
        get commonAncestorContainer() { return editor; }
        get collapsed() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; }
        setStart(node, offset) { this.startContainer = node; this.startOffset = offset; }
        setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; }
        selectNodeContents(node) { this.setStart(node, 0); this.setEnd(node, node.childNodes.length); }
        cloneRange() { return Object.assign(new TextRange(), this); }
        toString() { return editor.textContent.slice(offsetAt(this.startContainer, this.startOffset), offsetAt(this.endContainer, this.endOffset)); }
        intersectsNode(node) {
            return offsetAt(node, node.nodeType === 3 ? node.length : node.childNodes.length) > offsetAt(this.startContainer, this.startOffset) &&
                offsetAt(node, 0) < offsetAt(this.endContainer, this.endOffset);
        }
    }
    let range = null;
    window.getSelection = () => ({
        get rangeCount() { return range ? 1 : 0; },
        getRangeAt: () => range,
        removeAllRanges: () => { range = null; },
        addRange: next => { range = next; }
    });
    f.manager.isNativeCommandActive = () => active;
    f.manager.updateToolbarState = () => {};
    const commands = [];
    editor.ownerDocument.execCommand = command => commands.push({ command, text: range.toString() });
    return {
        ...f, commands,
        select(startNode, start, endNode = startNode, end = startNode.length) {
            range = new TextRange();
            range.setStart(startNode, start);
            range.setEnd(endNode, end);
        }
    };
}

for (const command of ['bold', 'italic']) {
    test(`${command} keeps unsafe bracket edges outside the live formatted selection`, async t => {
        const f = await formattingSelectionFixture(t, '<p>これは「テスト」です</p>');
        const text = f.editor.querySelector('p').firstChild;
        f.select(text, 3, text, 8);
        f.manager.executeCommand(command);
        assert.deepEqual(f.commands, [{ command, text: 'テスト' }]);
        assert.equal(f.savedStates.length, 1);
    });
}

test('formatting skips an unsafe punctuation-only selection without creating history', async t => {
    const f = await formattingSelectionFixture(t, '<p>前「」後</p>');
    const text = f.editor.querySelector('p').firstChild;
    f.select(text, 1, text, 3);
    f.manager.executeCommand('bold');
    assert.deepEqual(f.commands, []);
    assert.equal(f.savedStates.length, 0);
});

test('valid standalone brackets and removing an existing format keep the original range', async t => {
    const f = await formattingSelectionFixture(t, '<p>previous</p><p>「テスト」</p><p>after</p>');
    const text = f.editor.querySelectorAll('p')[1].firstChild;
    f.select(text, 0);
    f.manager.executeCommand('bold');
    assert.deepEqual(f.commands, [{ command: 'bold', text: '「テスト」' }]);
    f.manager.isNativeCommandActive = () => true;
    f.editor.querySelectorAll('p')[1].innerHTML = '前「テスト」後';
    const full = f.editor.querySelectorAll('p')[1].firstChild;
    f.select(full, 1, full, 6);
    f.manager.executeCommand('bold');
    assert.equal(f.commands.at(-1).text, '「テスト」');
});

test('bracket trimming maps a selection across inline elements to the inner text', async t => {
    const f = await formattingSelectionFixture(t, '<p>これは<span>「</span><em>テスト</em><span>」</span>です</p>');
    const brackets = f.editor.querySelectorAll('span');
    f.select(brackets[0].firstChild, 0, brackets[1].firstChild, 1);
    f.manager.executeCommand('bold');
    assert.deepEqual(f.commands, [{ command: 'bold', text: 'テスト' }]);
    assert.equal(f.editor.querySelector('em').textContent, 'テスト');
});

test('cell-range toolbar states reflect all selected cells without a native text range', async t => {
    const f = await inlineCodeFixture(t, '<table><tr><td class="md-table-cell-selected">Cell</td></tr></table>');
    let states = { bold: true, italic: false, strikethrough: true, inlinecode: true };
    f.manager.getSelectedCellFormatState = command => states[command] ?? null;
    f.manager.isNativeCommandActive = () => true; // Must not override a mixed/off cell state.
    for (const command of ['bold', 'italic', 'strikethrough', 'inlinecode', 'h1']) {
        f.manager.commandButtons.set(command, f.editor.ownerDocument.createElement('button'));
    }

    f.manager.updateToolbarState();
    for (const [command, active] of Object.entries(states)) {
        const button = f.manager.commandButtons.get(command);
        assert.equal(button.disabled, false, command);
        assert.equal(button.getAttribute('aria-pressed'), String(active), command);
    }
    assert.equal(f.manager.commandButtons.get('h1').disabled, true, 'Block commands remain restricted in tables');

    states = { bold: false, italic: false, strikethrough: false, inlinecode: false };
    f.manager.updateToolbarState();
    for (const command of Object.keys(states)) {
        const button = f.manager.commandButtons.get(command);
        assert.equal(button.getAttribute('aria-pressed'), 'false', command);
        assert.equal(button.classList.contains('is-active'), false, command);
    }
    assert.equal(f.manager.canToggleInlineCode(), true);
});

test('footnote number focus disables editing commands and guards execution before editor focus', async (t) => {
    const f = await inlineCodeFixture(t, '<p>Body<sup data-mdw-footnote-ref="a" contenteditable="false"><a>1</a></sup> after</p>' +
        '<div data-mdw-footnote-definition="a"><a data-mdw-footnote-backref="a" contenteditable="false">1 ↩</a><div class="mdw-footnote-content"><p>Note</p></div></div>');
    const document = f.editor.ownerDocument;
    const toolbar = document.createElement('div');
    toolbar.className = 'toolbar';
    document.body.insertBefore(toolbar, f.editor);
    for (const command of [...editingCommands, 'settings']) {
        const button = document.createElement('button');
        button.className = 'toolbar-btn';
        button.setAttribute('data-command', command);
        toolbar.appendChild(button);
    }
    f.manager.setup();
    let settingsOpened = 0;
    f.manager.onOpenSettings = () => { settingsOpened++; };
    const original = f.editor.innerHTML;
    for (const number of [f.editor.querySelector('sup a'), f.editor.querySelector('[data-mdw-footnote-backref]')]) {
        f.focus(number);
        for (const command of editingCommands) {
            const button = f.manager.commandButtons.get(command);
            assert.equal(button.disabled, true, command);
            assert.equal(button.getAttribute('aria-disabled'), 'true', command);
            assert.equal(button.classList.contains('is-disabled'), true, command);
            f.manager.executeCommand(command);
            assert.equal(document.activeElement, number, 'A rejected command must keep the number focused');
        }
        assert.equal(f.manager.commandButtons.get('settings').disabled, false);
        f.manager.executeCommand('settings');
        assert.equal(document.activeElement, number);
        f.focus(f.manager.commandButtons.get('settings'));
        f.manager.updateToolbarState();
        assert.equal(f.manager.commandButtons.get('bold').disabled, true, 'Moving focus into the toolbar retains the note-number context');
    }
    assert.equal(settingsOpened, 2);
    assert.equal(f.savedStates.length, 0);
    assert.equal(f.editor.innerHTML, original);
    f.select(f.editor.querySelector('.mdw-footnote-content p').firstChild, 0);
    f.manager.updateToolbarState();
    for (const command of editingCommands) assert.equal(f.manager.commandButtons.get(command).disabled, false, command);
});

test('native ranges inside a footnote number disable tools while note text formatting stays available', async (t) => {
    const f = await inlineCodeFixture(t, '<div data-mdw-footnote-definition="a"><a data-mdw-footnote-backref="a" contenteditable="false">1 ↩</a><div class="mdw-footnote-content"><p>Note</p></div></div>');
    const button = f.editor.ownerDocument.createElement('button');
    f.manager.commandButtons.set('bold', button);
    f.select(f.editor.querySelector('[data-mdw-footnote-backref]').firstChild, 0);
    f.manager.updateCommandAvailability();
    assert.equal(button.disabled, true);
    f.select(f.editor.querySelector('.mdw-footnote-content p').firstChild, 0, 4);
    f.manager.updateCommandAvailability();
    assert.equal(button.disabled, false);
    assert.equal(f.manager.canToggleInlineCode(), true);
});

test('whole TOC selections reject every editing command before moving focus or creating history', async (t) => {
    const f = await inlineCodeFixture(t, '<p>Before</p><div data-mdw-toc="true" contenteditable="false"><ul><li><a href="#heading">Heading</a></li></ul></div><p>After</p>');
    const document = f.editor.ownerDocument;
    let focusCalls = 0;
    Object.defineProperty(f.editor, 'focus', { value: () => { focusCalls++; }, configurable: true });
    for (const command of [...editingCommands, 'settings']) {
        f.manager.commandButtons.set(command, document.createElement('button'));
    }
    let openedSettings = 0;
    f.manager.onOpenSettings = () => { openedSettings++; };
    const original = f.editor.innerHTML;
    f.select(f.editor, 1, 2);
    f.manager.updateToolbarState();
    for (const command of editingCommands) {
        assert.equal(f.manager.commandButtons.get(command).disabled, true, command);
        f.manager.executeCommand(command);
    }
    f.manager.executeCommand('settings');
    assert.equal(openedSettings, 1);
    assert.equal(f.manager.commandButtons.get('settings').disabled, false);
    assert.equal(focusCalls, 0);
    assert.equal(f.savedStates.length, 0);
    assert.equal(f.editor.innerHTML, original);
    f.select(f.editor.lastChild.firstChild, 0);
    f.manager.updateToolbarState();
    for (const command of editingCommands) assert.equal(f.manager.commandButtons.get(command).disabled, false, command);
});

test('ranges inside generated TOC text and focused empty TOCs keep formatting disabled', async (t) => {
    const f = await inlineCodeFixture(t, '<div data-mdw-toc="true" contenteditable="false"><ul><li><a href="#heading">Heading</a></li></ul></div><div data-mdw-toc="true" contenteditable="false"></div><p>Editable</p>');
    const button = f.editor.ownerDocument.createElement('button');
    f.manager.commandButtons.set('bold', button);
    f.select(f.editor.querySelector('a').firstChild, 0, 4);
    f.manager.updateToolbarState();
    assert.equal(button.disabled, true);
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    f.focus(f.editor.querySelectorAll('[data-mdw-toc]')[1]);
    f.manager.updateToolbarState();
    assert.equal(button.disabled, true);
    f.select(f.editor.querySelector('p').firstChild, 0, 4);
    f.manager.updateToolbarState();
    assert.equal(button.disabled, false);
});

test('inline code is active at a caret inside code but not outside it', async (t) => {
    const f = await inlineCodeFixture(t, '<p>before<code>value</code>after</p>');
    f.select(f.editor.querySelector('code').firstChild, 2);
    assert.equal(f.manager.isInlineCodeActive(), true);
    assert.equal(f.manager.canToggleInlineCode(), true);

    f.select(f.editor.querySelector('p').firstChild, 2);
    assert.equal(f.manager.isInlineCodeActive(), false);
});

test('selected code exposes its pressed state and remains available', async (t) => {
    const f = await inlineCodeFixture(t, '<p><code>value</code></p>');
    f.select(f.editor.querySelector('code').firstChild, 1, 4);
    const button = f.editor.ownerDocument.createElement('button');
    f.manager.commandButtons.set('inlinecode', button);
    f.manager.updateToolbarState();
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    assert.equal(button.classList.contains('is-active'), true);
    assert.equal(button.disabled, false);
});

test('inline code remains available inside headings, lists and table cells', async (t) => {
    const f = await inlineCodeFixture(t, '<h1>heading</h1><ul><li>item</li></ul><table><tbody><tr><td>cell</td></tr></tbody></table>');
    for (const selector of ['h1', 'li', 'td']) {
        f.select(f.editor.querySelector(selector).firstChild, 0, 2);
        assert.equal(f.manager.canToggleInlineCode(), true, selector);
    }
});

test('inline code is disabled in code blocks and ignores commands there', async (t) => {
    const f = await inlineCodeFixture(t, '<pre><code>value</code></pre>');
    f.select(f.editor.querySelector('code').firstChild, 2);
    assert.equal(f.manager.isInlineCodeActive(), false);
    assert.equal(f.manager.canToggleInlineCode(), false);
    assert.equal(f.manager.toggleInlineCode(), false);
    assert.equal(f.savedStates.length, 0);
    assert.equal(f.editor.innerHTML, '<pre><code>value</code></pre>');
});

test('inline code is unavailable without a selection or on editor UI', async (t) => {
    const f = await inlineCodeFixture(t, '<p><span contenteditable="false" data-exclude-from-markdown="true">handle</span>text</p>');
    assert.equal(f.manager.canToggleInlineCode(), false);
    f.select(f.editor.querySelector('span').firstChild, 1);
    assert.equal(f.manager.canToggleInlineCode(), false);
});

test('the image button delegates to the picker without creating an undo step', async (t) => {
    const f = await inlineCodeFixture(t, '<p>text</p>');
    f.select(f.editor.querySelector('p').firstChild, 2);
    let requests = 0;
    f.manager.onInsertImage = () => { requests++; };
    f.manager.executeCommand('image');
    assert.equal(requests, 1);
    assert.equal(f.savedStates.length, 0);
});

test('the image button is unavailable inside inline code and fenced code', async (t) => {
    const f = await inlineCodeFixture(t, '<p><code>inline</code></p><pre><code>fenced</code></pre>');
    const button = f.editor.ownerDocument.createElement('button');
    f.manager.commandButtons.set('image', button);
    let requests = 0;
    f.manager.onInsertImage = () => { requests++; };
    for (const code of Array.from(f.editor.querySelectorAll('code'))) {
        f.select(code.firstChild, 2);
        f.manager.updateCommandAvailability();
        assert.equal(button.disabled, true);
        f.manager.executeCommand('image');
    }
    assert.equal(requests, 0);
    assert.equal(f.savedStates.length, 0);
});

test('ordered and unordered list commands strip transient inline-code caret anchors and unwrap paragraph-nested lists', async (t) => {
    for (const [command, nativeCommand, tagName] of [
        ['ol', 'insertOrderedList', 'ol'],
        ['ul', 'insertUnorderedList', 'ul'],
    ]) {
        const f = await formattingSelectionFixture(
            t,
            '<p>\uFEFF<code><span data-inline-code-left-caret-anchor="true" ' +
            'data-exclude-from-markdown="true" contenteditable="false" ' +
            'class="md-inline-code-left-caret-anchor"></span>code1</code> text1</p>' +
            '<p><code>code2</code> text2</p>'
        );
        const firstParagraph = f.editor.querySelectorAll('p')[0];
        const secondParagraph = f.editor.querySelectorAll('p')[1];
        firstParagraph.firstChild.mdwCaretAnchor = {
            character: '\uFEFF',
            text: '\uFEFF',
            offset: 0
        };
        f.select(firstParagraph, 0, secondParagraph, secondParagraph.childNodes.length);

        let seenAnchorBeforeExec = null;
        let seenFeffBeforeExec = null;
        let inputEvents = 0;
        f.manager._dispatchEditorInputEvent = () => { inputEvents++; };
        f.editor.ownerDocument.execCommand = (execName) => {
            assert.equal(execName, nativeCommand);
            seenAnchorBeforeExec = !!f.editor.querySelector('[data-inline-code-left-caret-anchor="true"]');
            seenFeffBeforeExec = f.editor.textContent.includes('\uFEFF');
            // Simulate Chromium's live DOM nesting <ol>/<ul> directly inside <p>.
            const doc = f.editor.ownerDocument;
            f.editor.innerHTML = '';
            const wrapperP = doc.createElement('p');
            const list = doc.createElement(tagName);
            list.innerHTML = '<li><code>code1</code> text1</li><li><code>code2</code> text2</li>';
            wrapperP.appendChild(list);
            f.editor.appendChild(wrapperP);
        };

        f.manager.executeCommand(command);

        assert.equal(seenAnchorBeforeExec, false, `${command} must strip atomic left-caret anchors before execCommand`);
        assert.equal(seenFeffBeforeExec, false, `${command} must strip transient FEFF caret anchors before execCommand`);
        assert.equal(f.editor.innerHTML, `<${tagName}><li><code>code1</code> text1</li><li><code>code2</code> text2</li></${tagName}>`);
        assert.equal(inputEvents, 1, `${command} must notify after unwrapping paragraph-nested lists`);
    }
});

test('list commands preserve literal FEFF characters that are not transient caret anchors', async (t) => {
    const f = await formattingSelectionFixture(t, '<p>\uFEFF<code>code1</code></p><p>text2</p>');
    const paragraphs = f.editor.querySelectorAll('p');
    f.select(paragraphs[0], 0, paragraphs[1], 1);
    let textBeforeExec = '';
    f.editor.ownerDocument.execCommand = () => {
        textBeforeExec = f.editor.textContent;
    };

    f.manager.executeCommand('ol');

    assert.equal(textBeforeExec, '\uFEFFcode1text2');
});

test('Front Matter code caret and toolbar focus disable every editing command while keeping document commands enabled', async (t) => {
    const f = await inlineCodeFixture(
        t,
        '<pre class="mdw-front-matter" data-mdw-front-matter="yaml">' +
        '<div class="code-block-toolbar front-matter-toolbar" contenteditable="false" data-exclude-from-markdown="true">' +
        '<button type="button" class="front-matter-toggle"><span class="code-block-language" data-front-matter-label="true">Front Matter (YAML)</span></button>' +
        '<div class="code-block-actions"><button type="button" class="code-block-copy-btn">Copy</button></div>' +
        '</div><code class="language-yaml">title: Demo\n</code></pre><p>Body</p>'
    );
    const document = f.editor.ownerDocument;
    const toolbar = document.createElement('div');
    toolbar.className = 'toolbar';
    document.body.insertBefore(toolbar, f.editor);
    for (const command of [...editingCommands, 'settings']) {
        const button = document.createElement('button');
        button.className = 'toolbar-btn';
        button.setAttribute('data-command', command);
        toolbar.appendChild(button);
    }
    f.manager.setup();
    let settingsOpened = 0;
    let checkboxCalls = 0;
    let quoteCalls = 0;
    f.manager.onOpenSettings = () => { settingsOpened++; };
    f.manager.onInsertCheckbox = () => { checkboxCalls++; };
    f.manager.onInsertQuote = () => { quoteCalls++; };
    const original = f.editor.innerHTML;

    // 1. Caret inside Front Matter YAML code
    f.select(f.editor.querySelector('pre.mdw-front-matter code').firstChild, 3);
    f.manager.updateToolbarState();
    for (const command of editingCommands) {
        const button = f.manager.commandButtons.get(command);
        assert.equal(button.disabled, true, `inside YAML code: ${command}`);
        assert.equal(button.getAttribute('aria-disabled'), 'true', command);
        f.manager.executeCommand(command);
    }
    assert.equal(f.manager.commandButtons.get('settings').disabled, false);
    f.manager.executeCommand('settings');

    // 2. Focus on Front Matter toggle button and copy button
    for (const btn of [
        f.editor.querySelector('.front-matter-toggle'),
        f.editor.querySelector('.code-block-copy-btn'),
    ]) {
        f.focus(btn);
        for (const command of editingCommands) {
            assert.equal(f.manager.commandButtons.get(command).disabled, true, `focused ${btn.className}: ${command}`);
            f.manager.executeCommand(command);
            assert.equal(document.activeElement, btn);
        }
        assert.equal(f.manager.commandButtons.get('settings').disabled, false);
        f.manager.executeCommand('settings');
    }

    assert.equal(settingsOpened, 3);
    assert.equal(checkboxCalls, 0);
    assert.equal(quoteCalls, 0);
    assert.equal(f.savedStates.length, 0);
    assert.equal(f.editor.innerHTML, original);

    // 3. Moving caret to body paragraph re-enables editing commands
    f.select(f.editor.querySelector('p').firstChild, 0);
    f.manager.updateToolbarState();
    for (const command of editingCommands) {
        assert.equal(f.manager.commandButtons.get(command).disabled, false, `in body: ${command}`);
    }
});
