const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');

async function dispatchShortcut(ed, key, code, virtualKey, command) {
    const payload = { type: 'keyDown', key, code, windowsVirtualKeyCode: virtualKey, modifiers: 4 };
    if (command) payload.commands = [command];
    await ed.connection.send('Input.dispatchKeyEvent', payload, ed.sessionId);
    await ed.connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: virtualKey, modifiers: 4 }, ed.sessionId);
    await ed.settle();
}

async function focusNodeText(ed, selector) {
    await ed.evaluate(`(() => {
        const editor = document.getElementById('editor');
        const el = document.querySelector(${JSON.stringify(selector)}) || editor;
        editor.focus();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const text = walker.nextNode();
        const range = document.createRange();
        if (text) range.setStart(text, 0);
        else range.setStart(el, 0);
        range.collapse(true);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    })()`);
    await ed.settle();
}

async function clearEditorToEmptyParagraph(ed) {
    await ed.evaluate(`(() => {
        const editor = document.getElementById('editor');
        editor.innerHTML = '<p><br></p>';
        editor.focus();
        const range = document.createRange();
        range.setStart(editor.firstChild, 0);
        range.collapse(true);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    })()`);
    await ed.settle();
}

test('Cmd+A select-all copy and paste preserves headings, tables, code blocks, and images', async (t) => {
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const baseMd = '# Title\n\nParagraph\n\n```js\nconst x = 1;\n```\n';
    const ed = await openEditor(t, baseMd, { platform: 'MacIntel' });

    // 1. Replace-all paste leaves no duplicate empty heading or code block shells.
    await focusNodeText(ed, '#editor p');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await dispatchShortcut(ed, 'c', 'KeyC', 67, 'copy');
    await dispatchShortcut(ed, 'v', 'KeyV', 86, 'paste');
    let snapshot = await ed.evaluate(`(() => ({
        h1: document.querySelectorAll('#editor h1').length,
        h1Text: document.querySelector('#editor h1')?.textContent,
        p: document.querySelectorAll('#editor p').length,
        pre: document.querySelectorAll('#editor pre').length,
        codeText: document.querySelector('#editor pre code')?.textContent?.trim(),
        errors: window.editorErrors,
    }))()`);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(snapshot.h1, 1);
    assert.equal(snapshot.h1Text, 'Title');
    assert.equal(snapshot.p, 1);
    assert.equal(snapshot.pre, 1);
    assert.equal(snapshot.codeText, 'const x = 1;');

    // 2. Document starting with a table keeps table, heading, and code block formatting.
    await ed.reset('| A | B |\n| --- | --- |\n| 1 | 2 |\n\n# Title\n\n```js\nconst a = 1;\n```\n');
    await focusNodeText(ed, '#editor h1');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await dispatchShortcut(ed, 'c', 'KeyC', 67, 'copy');
    await clearEditorToEmptyParagraph(ed);
    await dispatchShortcut(ed, 'v', 'KeyV', 86, 'paste');
    snapshot = await ed.evaluate(`(() => ({
        table: document.querySelectorAll('#editor table').length,
        h1Text: document.querySelector('#editor h1')?.textContent,
        codeText: document.querySelector('#editor pre code')?.textContent?.trim(),
        errors: window.editorErrors,
    }))()`);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(snapshot.table, 1);
    assert.equal(snapshot.h1Text, 'Title');
    assert.equal(snapshot.codeText, 'const a = 1;');

    // 3. Document starting with a code block selects everything and pastes with formatting intact.
    await ed.reset('```js\nconst a = 1;\n```\n\n# Title\n');
    await focusNodeText(ed, '#editor h1');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await dispatchShortcut(ed, 'c', 'KeyC', 67, 'copy');
    await clearEditorToEmptyParagraph(ed);
    await dispatchShortcut(ed, 'v', 'KeyV', 86, 'paste');
    snapshot = await ed.evaluate(`(() => ({
        h1Text: document.querySelector('#editor h1')?.textContent,
        codeText: document.querySelector('#editor pre code')?.textContent?.trim(),
        errors: window.editorErrors,
    }))()`);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(snapshot.h1Text, 'Title');
    assert.equal(snapshot.codeText, 'const a = 1;');

    // 4. Document with an image pasted into a fresh editor (other document) keeps headings, code blocks, and images.
    await ed.reset(`# Heading 1\n\nBody\n\n![Shot](${tinyPng})\n\n## Heading 2\n\n\`\`\`js\nconst y = 2;\n\`\`\`\n`);
    await focusNodeText(ed, '#editor h1');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await dispatchShortcut(ed, 'c', 'KeyC', 67, 'copy');
    await new Promise(resolve => setTimeout(resolve, 200));

    await ed.connection.send('Page.reload', {}, ed.sessionId);
    await ed.waitFor(`document.body && document.body.dataset.editorState === 'ready'`);
    await ed.reset('');
    await clearEditorToEmptyParagraph(ed);
    await dispatchShortcut(ed, 'v', 'KeyV', 86, 'paste');
    await new Promise(resolve => setTimeout(resolve, 100));
    snapshot = await ed.evaluate(`(() => ({
        h1Text: document.querySelector('#editor h1')?.textContent,
        h2Text: document.querySelector('#editor h2')?.textContent,
        imgAlt: document.querySelector('#editor img')?.getAttribute('alt'),
        codeText: document.querySelector('#editor pre code')?.textContent?.trim(),
        errors: window.editorErrors,
    }))()`);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(snapshot.h1Text, 'Heading 1');
    assert.equal(snapshot.h2Text, 'Heading 2');
    assert.equal(snapshot.imgAlt, 'Shot');
    assert.equal(snapshot.codeText, 'const y = 2;');

    // 5. Typing after Cmd+A replaces the whole document with a clean paragraph rather than typing into a trailing code block.
    await ed.reset(baseMd);
    await focusNodeText(ed, '#editor p');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await ed.connection.send('Input.insertText', { text: 'hello' }, ed.sessionId);
    await ed.settle();
    snapshot = await ed.evaluate(`(() => ({
        preCount: document.querySelectorAll('#editor pre').length,
        pText: document.querySelector('#editor p')?.textContent,
        errors: window.editorErrors,
    }))()`);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(snapshot.preCount, 0);
    assert.equal(snapshot.pText, 'hello');

    // 6. Cmd+A inside the search input stays inside the search input.
    await ed.reset(baseMd);
    await focusNodeText(ed, '#editor p');
    await dispatchShortcut(ed, 'f', 'KeyF', 70);
    await ed.connection.send('Input.insertText', { text: 'Title' }, ed.sessionId);
    await ed.settle();
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    snapshot = await ed.evaluate(`(() => ({
        tag: document.activeElement?.tagName,
        start: document.activeElement?.selectionStart,
        end: document.activeElement?.selectionEnd,
        editorHasSelection: document.getElementById('editor').contains(getSelection()?.anchorNode),
    }))()`);
    assert.equal(snapshot.tag, 'INPUT');
    assert.equal(snapshot.start, 0);
    assert.equal(snapshot.end, 5);
    assert.equal(snapshot.editorHasSelection, false);
});
