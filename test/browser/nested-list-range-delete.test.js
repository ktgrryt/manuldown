const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { uri } = require('../helpers/pdf-modules');

const repository = path.resolve(__dirname, '../..');

function loadProvider() {
    const original = Module._load;
    const vscode = {
        Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(base.path, ...parts)) },
        ExtensionMode: { Production: 1, Development: 2 },
        workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
    };
    Module._load = (name, ...args) => (name === 'vscode' ? vscode : original.call(this, name, ...args));
    try {
        const { MarkdownEditorProvider } = require(repository + '/out/editor/MarkdownEditorProvider');
        const { MarkdownDocument } = require(repository + '/out/editor/MarkdownDocument');
        return {
            provider: new MarkdownEditorProvider({ extensionUri: uri(repository), extensionMode: 2 }),
            MarkdownDocument,
        };
    } finally {
        Module._load = original;
    }
}

async function selectTextRange(ed, startStr, startOffset, endStr, endOffset) {
    await ed.evaluate(`(() => {
        const editor = document.getElementById('editor');
        editor.focus();
        const find = (str) => {
            const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
                if (node.data.includes(str)) return node;
            }
            return null;
        };
        const startNode = find(${JSON.stringify(startStr)});
        const endNode = find(${JSON.stringify(endStr)});
        if (!startNode || !endNode) throw new Error('Text node not found');
        const range = document.createRange();
        range.setStart(startNode, ${startOffset === 'end' ? 'startNode.data.length' : startOffset});
        range.setEnd(endNode, ${endOffset === 'end' ? 'endNode.data.length' : endOffset});
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
    })()`);
    await ed.settle();
}

async function captureEditorState(ed, provider, origMd) {
    const prevCount = await ed.evaluate('window.hostMessages.filter(m => m.type === "update").length');
    await ed.settle();
    const state = await ed.evaluate(`(() => {
        const editor = document.getElementById('editor');
        const sel = getSelection();
        const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
        const updates = window.hostMessages.filter(m => m.type === 'update');
        const lastUpdate = updates.length ? updates[updates.length - 1] : null;
        return {
            html: editor.innerHTML.replace(/<div class="md-table-insert-line[^>]*><\\/div>/g, ''),
            cleaned: lastUpdate ? lastUpdate.content : null,
            updateCount: updates.length,
            sel: range ? {
                collapsed: range.collapsed,
                startText: range.startContainer.nodeType === 3 ? range.startContainer.data : null,
                startTag: range.startContainer.nodeType === 1 ? range.startContainer.tagName : null,
                startOffset: range.startOffset,
            } : null,
            errors: window.editorErrors,
        };
    })()`);
    assert.deepEqual(state.errors, [], 'no uncaught editor errors');
    assert.ok(state.updateCount >= prevCount && state.cleaned !== null, 'editor emitted an update');
    const doc = { uri: uri('/workspace/notes.md'), getText: () => origMd };
    return {
        ...state,
        markdown: provider.htmlToMarkdown(state.cleaned, doc),
    };
}

test('nested list range deletion removes selected parent and child items cleanly across input paths', async (t) => {
    const { provider, MarkdownDocument } = loadProvider();
    const baseMd = '- aaa\n- bbb\n  - ccc\n  - ddd\n';
    const ed = await openEditor(t, baseMd, { platform: 'MacIntel' });

    // 1. Reported bug: select bbb..ccc and press Backspace
    await ed.reset(baseMd);
    await selectTextRange(ed, 'bbb', 0, 'ccc', 'end');
    await ed.key('Backspace', 'Backspace', 8);
    await ed.settle();
    let state = await captureEditorState(ed, provider, baseMd);
    assert.equal(state.markdown, '- aaa\n  - ddd\n');
    assert.equal(state.sel.startText, 'aaa');
    assert.equal(state.sel.startOffset, 3);

    // Undo restores the original nested list
    await ed.evaluate(`window.postMessage({ type: 'historyCommand', direction: 'undo' }, '*')`);
    await ed.settle();
    await new Promise(r => setTimeout(r, 80));
    const afterUndoText = await ed.evaluate(`document.getElementById('editor').textContent`);
    assert.ok(afterUndoText.includes('bbb') && afterUndoText.includes('ccc') && afterUndoText.includes('ddd'));

    // 2. Delete key on bbb..ccc
    await ed.reset(baseMd);
    await selectTextRange(ed, 'bbb', 0, 'ccc', 'end');
    await ed.key('Delete', 'Delete', 46);
    await ed.settle();
    state = await captureEditorState(ed, provider, baseMd);
    assert.equal(state.markdown, '- aaa\n  - ddd\n');
    assert.equal(state.sel.startText, 'aaa');

    // 3. macOS Ctrl+H on bbb..ccc
    await ed.reset(baseMd);
    await selectTextRange(ed, 'bbb', 0, 'ccc', 'end');
    await ed.key('h', 'KeyH', 72, 2);
    await ed.settle();
    state = await captureEditorState(ed, provider, baseMd);
    assert.equal(state.markdown, '- aaa\n  - ddd\n');
    assert.equal(state.sel.startText, 'aaa');

    // 4. Cut on bbb..ccc
    await ed.reset(baseMd);
    await selectTextRange(ed, 'bbb', 0, 'ccc', 'end');
    await ed.evaluate(`(() => {
        const editor = document.getElementById('editor');
        editor.dispatchEvent(new ClipboardEvent('cut', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true }));
    })()`);
    await ed.settle();
    state = await captureEditorState(ed, provider, baseMd);
    assert.equal(state.markdown, '- aaa\n  - ddd\n');
    assert.equal(state.sel.startText, 'aaa');

    // 5. Select bbb..ddd (parent + all children) + Backspace
    await ed.reset(baseMd);
    await selectTextRange(ed, 'bbb', 0, 'ddd', 'end');
    await ed.key('Backspace', 'Backspace', 8);
    await ed.settle();
    state = await captureEditorState(ed, provider, baseMd);
    assert.equal(state.markdown, '- aaa\n');
    assert.equal(state.sel.startText, 'aaa');
    assert.equal(state.sel.startOffset, 3);

    // 6. Select aaa..ccc + Backspace -> indent wrapper with caret at start of ddd
    await ed.reset(baseMd);
    await selectTextRange(ed, 'aaa', 0, 'ccc', 'end');
    await ed.key('Backspace', 'Backspace', 8);
    await ed.settle();
    state = await captureEditorState(ed, provider, baseMd);
    assert.equal(state.markdown, '  - ddd\n');
    assert.equal(state.sel.startText, 'ddd');
    assert.equal(state.sel.startOffset, 0);

    // 7. Select bbb..c(1) (partial child) + Backspace -> keeps cc and caret at cc:0
    await ed.reset(baseMd);
    await selectTextRange(ed, 'bbb', 0, 'ccc', 1);
    await ed.key('Backspace', 'Backspace', 8);
    await ed.settle();
    state = await captureEditorState(ed, provider, baseMd);
    assert.equal(state.markdown, '- aaa\n  - cc\n  - ddd\n');
    assert.equal(state.sel.startText, 'cc');
    assert.equal(state.sel.startOffset, 0);

    // 8. Select a(1)..b(1) + Backspace -> merges into abb without phantom empty bullet
    await ed.reset(baseMd);
    await selectTextRange(ed, 'aaa', 1, 'bbb', 1);
    await ed.key('Backspace', 'Backspace', 8);
    await ed.settle();
    state = await captureEditorState(ed, provider, baseMd);
    assert.equal(state.markdown, '- abb\n  - ccc\n  - ddd\n');
    assert.equal(state.sel.startText, 'abb');
    assert.equal(state.sel.startOffset, 1);

    // 9. Top-only list (no aaa before bbb): select bbb..ccc + Backspace
    const topOnlyMd = '- bbb\n  - ccc\n  - ddd\n';
    await ed.reset(topOnlyMd);
    await selectTextRange(ed, 'bbb', 0, 'ccc', 'end');
    await ed.key('Backspace', 'Backspace', 8);
    await ed.settle();
    state = await captureEditorState(ed, provider, topOnlyMd);
    assert.equal(state.markdown, '  - ddd\n');
    assert.equal(state.sel.startText, 'ddd');
    assert.equal(state.sel.startOffset, 0);

    // 10. Three-level nested list: select bbb..eee + Backspace
    const deepMd = '- aaa\n- bbb\n  - ccc\n    - eee\n    - fff\n  - ddd\n';
    await ed.reset(deepMd);
    await selectTextRange(ed, 'bbb', 0, 'eee', 'end');
    await ed.key('Backspace', 'Backspace', 8);
    await ed.settle();
    state = await captureEditorState(ed, provider, deepMd);
    assert.equal(state.markdown, '- aaa\n    - fff\n  - ddd\n');
    assert.equal(state.sel.startText, 'aaa');

    // 11. Ordered nested list: select bbb..ccc + Backspace
    const orderedMd = '1. aaa\n2. bbb\n   1. ccc\n   2. ddd\n';
    await ed.reset(orderedMd);
    await selectTextRange(ed, 'bbb', 0, 'ccc', 'end');
    await ed.key('Backspace', 'Backspace', 8);
    await ed.settle();
    state = await captureEditorState(ed, provider, orderedMd);
    assert.equal(state.markdown, '1. aaa\n   1. ddd\n');

    // 12. Task list: select bbb..ccc (after checkbox) + Backspace preserves valid checkbox Markdown
    const taskMd = '- [ ] aaa\n- [ ] bbb\n  - [ ] ccc\n  - [ ] ddd\n';
    await ed.reset(taskMd);
    await selectTextRange(ed, 'bbb', 0, 'ccc', 'end');
    await ed.key('Backspace', 'Backspace', 8);
    await ed.settle();
    state = await captureEditorState(ed, provider, taskMd);
    assert.equal(state.markdown, '- [ ] aaa\n- [ ] \n  - [ ] ddd\n');
    const reopenedTaskHtml = new MarkdownDocument({ uri: uri('/workspace/notes.md'), getText: () => state.markdown }).toHtml();
    assert.equal((reopenedTaskHtml.match(/type="checkbox"/g) || []).length, 3);

    // 13. Typing over bbb..ccc removes stray <br> before nested list
    await ed.reset(baseMd);
    await selectTextRange(ed, 'bbb', 0, 'ccc', 'end');
    const updatesBeforeType = await ed.evaluate('window.hostMessages.filter(m => m.type === "update").length');
    await ed.connection.send('Input.insertText', { text: 'x' }, ed.sessionId);
    await ed.waitFor(`window.hostMessages.filter(m => m.type === 'update').length > ${updatesBeforeType}`);
    state = await captureEditorState(ed, provider, baseMd);
    assert.equal(state.markdown, '- aaa\n- x\n  - ddd\n');
    assert.ok(!state.html.includes('<br>'), `expected no stray <br>: ${state.html}`);

    // 14. Typing over deep bbb..eee leaves no stray <br> and no phantom bullet for ccc
    await ed.reset(deepMd);
    await selectTextRange(ed, 'bbb', 0, 'eee', 'end');
    const updatesBeforeDeepType = await ed.evaluate('window.hostMessages.filter(m => m.type === "update").length');
    await ed.connection.send('Input.insertText', { text: 'x' }, ed.sessionId);
    await ed.waitFor(`window.hostMessages.filter(m => m.type === 'update').length > ${updatesBeforeDeepType}`);
    state = await captureEditorState(ed, provider, deepMd);
    assert.equal(state.markdown, '- aaa\n- x\n    - fff\n  - ddd\n');
    assert.ok(!state.html.includes('<br>'), `expected no stray <br>: ${state.html}`);

    // 15. Collapsed forward Delete at end of aaa before nested parent bbb merges sublist cleanly
    await ed.reset(baseMd);
    await selectTextRange(ed, 'aaa', 'end', 'aaa', 'end');
    await ed.key('Delete', 'Delete', 46);
    await ed.settle();
    state = await captureEditorState(ed, provider, baseMd);
    assert.equal(state.markdown, '- aaabbb\n  - ccc\n  - ddd\n');
    assert.equal(state.sel.startText, 'aaabbb');
    assert.equal(state.sel.startOffset, 3);

    // 16. Deleting from empty preserved parent across child removes both; deleting only children keeps unselected empty parent
    const emptyParentMd = '- aaa\n- &nbsp;\n  - ccc\n  - ddd\n  - eee\n';
    await ed.reset(emptyParentMd);
    await selectTextRange(ed, 'ccc', 0, 'ddd', 'end');
    await ed.key('Backspace', 'Backspace', 8);
    await ed.settle();
    state = await captureEditorState(ed, provider, emptyParentMd);
    assert.equal(state.markdown, '- aaa\n- &nbsp;\n  - eee\n');

    await ed.reset(emptyParentMd);
    await selectTextRange(ed, '\u00A0', 0, 'ccc', 'end');
    await ed.key('Backspace', 'Backspace', 8);
    await ed.settle();
    state = await captureEditorState(ed, provider, emptyParentMd);
    assert.equal(state.markdown, '- aaa\n  - ddd\n  - eee\n');
});
