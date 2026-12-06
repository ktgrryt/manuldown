const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');

async function triggerHostHistory(ed, direction) {
    await ed.evaluate(`window.postMessage({ type: 'historyCommand', direction: ${JSON.stringify(direction)} }, '*')`);
    await ed.settle();
}

async function typeChar(ed, ch) {
    await ed.connection.send('Input.insertText', { text: ch }, ed.sessionId);
    await ed.settle();
}

async function openSearchAndSetFields(ed, findText, replaceText) {
    await ed.evaluate(`window.postMessage({ type: 'openSearch' }, '*')`);
    await ed.settle();
    await ed.evaluate(`(() => {
        const searchInput = document.querySelector('.search-bar-input');
        const replaceInput = document.querySelector('.search-bar-replace-input');
        searchInput.focus();
        searchInput.value = ${JSON.stringify(findText)};
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        replaceInput.focus();
        replaceInput.value = ${JSON.stringify(replaceText)};
        replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await ed.waitFor(`document.querySelector('.search-bar-match-count').textContent !== ''`);
    await ed.settle();
}

test('undo/redo across search replace and Markdown auto-conversion', async (t) => {
    const ed = await openEditor(t, 'alpha one alpha two alpha\n', { platform: 'MacIntel' });

    await t.test('search replace and replace-all undo/redo from replace input and refresh match counts immediately', async () => {
        await openSearchAndSetFields(ed, 'alpha', 'beta');
        assert.equal(await ed.evaluate(`document.querySelector('.search-bar-match-count').textContent`), '1/3');
        assert.equal(await ed.evaluate(`document.activeElement.classList.contains('search-bar-replace-input')`), true);

        // Press Enter in replaceInput to replace the first match while focus stays in replaceInput.
        await ed.key('Enter', 'Enter', 13, 0);
        await ed.settle();
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent`), 'beta one alpha two alpha');
        assert.equal(await ed.evaluate(`document.querySelector('.search-bar-match-count').textContent`), '1/2');
        assert.equal(await ed.evaluate(`document.activeElement.classList.contains('search-bar-replace-input')`), true);

        // Undo immediately while focus is still in replaceInput: must undo editor replacement
        // (not clear replaceInput) and immediately refresh match count back to 3.
        await triggerHostHistory(ed, 'undo');
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent`), 'alpha one alpha two alpha');
        assert.equal(await ed.evaluate(`document.querySelector('.search-bar-replace-input').value`), 'beta');
        assert.equal(await ed.evaluate(`document.querySelector('.search-bar-match-count').textContent`), '1/3');

        // Redo restores the replacement and immediately updates match count back to 2.
        await triggerHostHistory(ed, 'redo');
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent`), 'beta one alpha two alpha');
        assert.equal(await ed.evaluate(`document.querySelector('.search-bar-match-count').textContent`), '1/2');

        // Replace All -> Undo -> Redo updates editor and match count immediately.
        await ed.evaluate(`document.querySelectorAll('.search-bar-replace-actions button')[1].click()`);
        await ed.settle();
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent`), 'beta one beta two beta');
        assert.equal(await ed.evaluate(`document.querySelector('.search-bar-match-count').textContent`), 'No results');

        await triggerHostHistory(ed, 'undo');
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent`), 'beta one alpha two alpha');
        assert.equal(await ed.evaluate(`document.querySelector('.search-bar-match-count').textContent`), '1/2');

        await triggerHostHistory(ed, 'redo');
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent`), 'beta one beta two beta');
        assert.equal(await ed.evaluate(`document.querySelector('.search-bar-match-count').textContent`), 'No results');

        // Typing into replaceInput without replacing restores input-local undo behavior
        // instead of undoing the editor document.
        await ed.evaluate(`(() => {
            const replaceInput = document.querySelector('.search-bar-replace-input');
            replaceInput.focus();
            replaceInput.setSelectionRange(replaceInput.value.length, replaceInput.value.length);
        })()`);
        await typeChar(ed, 'X');
        assert.equal(await ed.evaluate(`document.querySelector('.search-bar-replace-input').value`), 'betaX');
        await triggerHostHistory(ed, 'undo');
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent`), 'beta one beta two beta');
        assert.equal(await ed.evaluate(`document.querySelector('.search-bar-replace-input').value`), 'beta');

        // Close search bar before next subtest.
        await ed.key('Escape', 'Escape', 27, 0);
        await ed.settle();
        assert.deepEqual(await ed.evaluate('window.editorErrors'), []);
    });

    await t.test('undo after Markdown auto-conversion reverts conversion first, then typed text', async () => {
        // 1. Inline bold: hello **bold** -> <strong>bold</strong>
        await ed.reset('hello\n');
        await ed.select(`[document.querySelector('#editor p').firstChild, 5]`);
        for (const ch of ' **bold**') {
            await typeChar(ed, ch);
        }
        assert.equal(await ed.evaluate(`!!document.querySelector('#editor strong')`), true);
        assert.equal(await ed.evaluate(`document.querySelector('#editor strong').textContent`), 'bold');

        // 1st Undo restores raw Markdown syntax instead of deleting typed text.
        await triggerHostHistory(ed, 'undo');
        assert.equal(await ed.evaluate(`!!document.querySelector('#editor strong')`), false);
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent`), 'hello **bold**');

        // 2nd Undo reverts the typed bold syntax back to before that word.
        await triggerHostHistory(ed, 'undo');
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent.trim()`), 'hello');

        // Redo x2 restores raw text, then converted bold element.
        await triggerHostHistory(ed, 'redo');
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent`), 'hello **bold**');
        await triggerHostHistory(ed, 'redo');
        assert.equal(await ed.evaluate(`document.querySelector('#editor strong')?.textContent`), 'bold');

        // 2. Inline code: run `ls` -> <code>ls</code>
        await ed.reset('run\n');
        await ed.select(`[document.querySelector('#editor p').firstChild, 3]`);
        for (const ch of ' `ls`') {
            await typeChar(ed, ch);
        }
        assert.equal(await ed.evaluate(`document.querySelector('#editor code')?.textContent`), 'ls');

        await triggerHostHistory(ed, 'undo');
        assert.equal(await ed.evaluate(`!!document.querySelector('#editor code')`), false);
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent`), 'run `ls`');

        await triggerHostHistory(ed, 'undo');
        assert.equal(await ed.evaluate(`document.querySelector('#editor p').textContent.trim()`), 'run');

        // 3. Heading shortcut: # T -> <h1>T</h1>
        await ed.reset('intro\n');
        await ed.select(`[document.querySelector('#editor p').firstChild, 5]`);
        await ed.connection.send('Input.dispatchKeyEvent', {
            type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r'
        }, ed.sessionId);
        await ed.connection.send('Input.dispatchKeyEvent', {
            type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13
        }, ed.sessionId);
        await ed.settle();
        for (const ch of '# T') {
            await typeChar(ed, ch);
        }
        assert.equal(await ed.evaluate(`document.querySelector('#editor h1')?.textContent`), 'T');

        await triggerHostHistory(ed, 'undo');
        assert.equal(await ed.evaluate(`!!document.querySelector('#editor h1')`), false);
        assert.equal(await ed.evaluate(`document.querySelectorAll('#editor p')[1]?.textContent`), '# T');

        await triggerHostHistory(ed, 'redo');
        assert.equal(await ed.evaluate(`document.querySelector('#editor h1')?.textContent`), 'T');
        assert.deepEqual(await ed.evaluate('window.editorErrors'), []);
    });

    await t.test('deleting opaque raw HTML and undoing after host sync restores the original Markdown without corruption', async () => {
        const Module = require('node:module');
        const path = require('node:path');
        const repo = path.resolve(__dirname, '../..');
        const originalLoad = Module._load;
        const vscodeMock = {
            Uri: {
                file: (p) => ({ fsPath: p, path: p, scheme: 'file', toString: () => `file://${p}` }),
                joinPath: (base, ...parts) => {
                    const p = path.posix.join(base.path, ...parts);
                    return { fsPath: p, path: p, scheme: 'file', toString: () => `file://${p}` };
                },
            },
            EndOfLine: { LF: 1, CRLF: 2 },
            ExtensionMode: { Production: 1, Development: 2 },
            workspace: {
                getWorkspaceFolder: () => null,
                getConfiguration: () => ({ get: (_key, fallback) => fallback }),
            },
        };
        Module._load = function (request, ...args) {
            return request === 'vscode' ? vscodeMock : originalLoad.call(this, request, ...args);
        };
        let MarkdownEditorProvider;
        let MarkdownDocument;
        try {
            ({ MarkdownEditorProvider } = require(path.join(repo, 'out/editor/MarkdownEditorProvider')));
            ({ MarkdownDocument } = require(path.join(repo, 'out/editor/MarkdownDocument')));
        } finally {
            Module._load = originalLoad;
        }

        const source = '<details>\n<summary>Info</summary>\n\nSecret\n\n</details>\n\nHello <kbd>Ctrl</kbd> and `$$`\n';
        const uri = vscodeMock.Uri.file('/workspace/opaque-undo.md');
        const provider = new MarkdownEditorProvider({});
        const initialHtml = new MarkdownDocument({ getText: () => source, eol: 1, uri }).toHtml();
        provider.rememberTrustedSourcesFromHtml(uri.toString(), initialHtml);

        await ed.reset(source);
        await ed.evaluate(`window.hostMessages.length = 0`);

        // Select all and delete, syncing the deletion to the backing TextDocument.
        await ed.evaluate(`(() => {
            const editor = document.getElementById('editor');
            editor.focus();
            const range = document.createRange();
            range.selectNodeContents(editor);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
        })()`);
        await ed.settle();
        await ed.key('Backspace', 'Backspace', 8, 0);
        await ed.waitFor(`window.hostMessages.some(m => m.type === 'update')`);
        const deletedHtml = await ed.evaluate(`window.hostMessages.filter(m => m.type === 'update').at(-1).content`);
        const afterDeleteMd = provider.htmlToMarkdown(deletedHtml, { getText: () => source, eol: 1, uri });
        assert.equal(afterDeleteMd.trim(), '');

        // Undo in the Webview and serialize against the post-delete TextDocument.
        await ed.evaluate(`window.hostMessages.length = 0`);
        await triggerHostHistory(ed, 'undo');
        await ed.waitFor(`window.hostMessages.some(m => m.type === 'update')`);
        const undoneHtml = await ed.evaluate(`window.hostMessages.filter(m => m.type === 'update').at(-1).content`);
        const afterUndoMd = provider.htmlToMarkdown(undoneHtml, { getText: () => afterDeleteMd, eol: 1, uri });
        assert.equal(afterUndoMd.trim(), source.trim());
        assert.deepEqual(await ed.evaluate('window.editorErrors'), []);
    });

    await t.test('table multi-cell cut clears selected cells, copies TSV for paste, and supports undo/redo', async () => {
        await ed.reset('| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n');
        const boxes = await ed.evaluate(`Array.from(document.querySelectorAll('#editor td'), td => {
            const r = td.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })`);
        // Drag-select td[0] and td[1] ("1" and "2").
        await ed.connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: boxes[0].x, y: boxes[0].y, button: 'left', clickCount: 1 }, ed.sessionId);
        await ed.connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: boxes[1].x, y: boxes[1].y, button: 'left', buttons: 1 }, ed.sessionId);
        await ed.connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: boxes[1].x, y: boxes[1].y, button: 'left', clickCount: 1 }, ed.sessionId);
        await ed.settle();
        assert.equal(await ed.evaluate(`document.querySelectorAll('#editor .md-table-cell-selected').length`), 2);

        // Cmd+X cuts both cells and puts TSV on the clipboard.
        await ed.connection.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88, modifiers: 4, commands: ['cut'] }, ed.sessionId);
        await ed.connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88, modifiers: 4 }, ed.sessionId);
        await ed.settle();
        assert.deepEqual(
            await ed.evaluate(`Array.from(document.querySelectorAll('#editor td'), td => td.textContent.trim())`),
            ['', '', '3', '4']
        );

        // Shift-click td[2] and Cmd+V pastes the cut 1x2 matrix into row 2.
        await ed.connection.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: boxes[2].x, y: boxes[2].y, button: 'left', clickCount: 1, modifiers: 8 }, ed.sessionId);
        await ed.connection.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: boxes[2].x, y: boxes[2].y, button: 'left', clickCount: 1, modifiers: 8 }, ed.sessionId);
        await ed.settle();
        await ed.connection.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 4, commands: ['paste'] }, ed.sessionId);
        await ed.connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 4 }, ed.sessionId);
        await ed.settle();
        assert.deepEqual(
            await ed.evaluate(`Array.from(document.querySelectorAll('#editor td'), td => td.textContent.trim())`),
            ['', '', '1', '2']
        );

        // Undo paste, then Undo cut -> restores original 2x2 table.
        await triggerHostHistory(ed, 'undo');
        assert.deepEqual(
            await ed.evaluate(`Array.from(document.querySelectorAll('#editor td'), td => td.textContent.trim())`),
            ['', '', '3', '4']
        );
        await triggerHostHistory(ed, 'undo');
        assert.deepEqual(
            await ed.evaluate(`Array.from(document.querySelectorAll('#editor td'), td => td.textContent.trim())`),
            ['1', '2', '3', '4']
        );
        assert.deepEqual(await ed.evaluate('window.editorErrors'), []);
    });
});
