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

async function reloadEditor(ed) {
    await ed.evaluate(`window.__manulDownReloadMarker = true`);
    await ed.connection.send('Page.reload', {}, ed.sessionId);
    // While the old page is being replaced the browser answers an evaluation that was sent to it with "Inspected target navigated or closed"
    // (seen on a slow machine). Only that answer means "the page is changing, ask again"; any other error is still a failure.
    for (let attempt = 0; ; attempt++) {
        try {
            await ed.waitFor(`!window.__manulDownReloadMarker && document.body && document.body.dataset.editorState === 'ready'`);
            return;
        } catch (error) {
            if (attempt >= 20 || !/Inspected target navigated or closed/.test(String(error?.message))) throw error;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }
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

    await reloadEditor(ed);
    await ed.reset('');
    await clearEditorToEmptyParagraph(ed);
    await dispatchShortcut(ed, 'v', 'KeyV', 86, 'paste');
    await ed.waitFor(`document.querySelector('#editor h1')?.textContent === 'Heading 1'`);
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

    // 7. Footnote doc Cmd+A -> Copy -> Replace-all Paste retains footnote definition.
    await ed.reset('Hello[^1]\n\n[^1]: Note body\n');
    await focusNodeText(ed, '#editor p');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await dispatchShortcut(ed, 'c', 'KeyC', 67, 'copy');
    await dispatchShortcut(ed, 'v', 'KeyV', 86, 'paste');
    snapshot = await ed.evaluate(`(() => ({
        defCount: document.querySelectorAll('#editor [data-mdw-footnote-definition]').length,
        defText: document.querySelector('#editor [data-mdw-footnote-definition] .mdw-footnote-content')?.textContent?.trim(),
        missing: document.querySelectorAll('#editor .mdw-footnote-missing').length,
        errors: window.editorErrors,
    }))()`);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(snapshot.defCount, 1);
    assert.equal(snapshot.defText, 'Note body');
    assert.equal(snapshot.missing, 0);

    // 8. Cmd+A -> Cut -> Paste cleanly empties the editor (no leftover code block) and restores full formatting.
    await ed.reset(baseMd);
    await focusNodeText(ed, '#editor p');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await dispatchShortcut(ed, 'x', 'KeyX', 88, 'cut');
    const afterCut = await ed.evaluate(`document.getElementById('editor').innerHTML.replace(/<div class="md-table-insert-line[^>]*><\\/div>/g, '')`);
    assert.equal(afterCut, '');
    await dispatchShortcut(ed, 'v', 'KeyV', 86, 'paste');
    snapshot = await ed.evaluate(`(() => ({
        h1Text: document.querySelector('#editor h1')?.textContent,
        codeText: document.querySelector('#editor pre code')?.textContent?.trim(),
        errors: window.editorErrors,
    }))()`);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(snapshot.h1Text, 'Title');
    assert.equal(snapshot.codeText, 'const x = 1;');

    // 9. Image doc Cmd+A -> Cut -> Paste into another document preserves headings, images, and code blocks.
    await ed.reset(`# Cut Title\n\n![Shot](${tinyPng})\n\n\`\`\`js\nconst z = 3;\n\`\`\`\n`);
    await focusNodeText(ed, '#editor h1');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await dispatchShortcut(ed, 'x', 'KeyX', 88, 'cut');
    await new Promise(resolve => setTimeout(resolve, 200));
    await reloadEditor(ed);
    await ed.reset('');
    await clearEditorToEmptyParagraph(ed);
    await dispatchShortcut(ed, 'v', 'KeyV', 86, 'paste');
    await ed.waitFor(`document.querySelector('#editor h1')?.textContent === 'Cut Title'`);
    snapshot = await ed.evaluate(`(() => ({
        h1Text: document.querySelector('#editor h1')?.textContent,
        imgAlt: document.querySelector('#editor img')?.getAttribute('alt'),
        codeText: document.querySelector('#editor pre code')?.textContent?.trim(),
        errors: window.editorErrors,
    }))()`);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(snapshot.h1Text, 'Cut Title');
    assert.equal(snapshot.imgAlt, 'Shot');
    assert.equal(snapshot.codeText, 'const z = 3;');

    // 10. Single-line code block only: Cmd+A -> Copy -> Paste retains code block structure.
    await ed.reset('```js\nconst only = 1;\n```\n');
    await focusNodeText(ed, '#editor pre code');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await dispatchShortcut(ed, 'c', 'KeyC', 67, 'copy');
    await clearEditorToEmptyParagraph(ed);
    await dispatchShortcut(ed, 'v', 'KeyV', 86, 'paste');
    snapshot = await ed.evaluate(`(() => ({
        preCount: document.querySelectorAll('#editor pre').length,
        codeClass: document.querySelector('#editor pre code')?.className,
        codeText: document.querySelector('#editor pre code')?.textContent?.trim(),
        errors: window.editorErrors,
    }))()`);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(snapshot.preCount, 1);
    assert.equal(snapshot.codeClass, 'language-js');
    assert.equal(snapshot.codeText, 'const only = 1;');

    // 11. Table Cmd+A -> Copy -> Paste repeated twice does not nest extra wrapper divs.
    await ed.reset('| A | B |\n| --- | --- |\n| 1 | 2 |\n');
    await focusNodeText(ed, '#editor td');
    for (let i = 0; i < 2; i++) {
        await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
        await dispatchShortcut(ed, 'c', 'KeyC', 67, 'copy');
        await dispatchShortcut(ed, 'v', 'KeyV', 86, 'paste');
    }
    snapshot = await ed.evaluate(`(() => {
        const wrapper = document.querySelector('#editor .md-table-wrapper');
        return {
            parentId: wrapper?.parentElement?.id,
            tableCount: document.querySelectorAll('#editor table').length,
            errors: window.editorErrors,
        };
    })()`);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(snapshot.parentId, 'editor');
    assert.equal(snapshot.tableCount, 1);

    // 12. Front matter + heading + code block Cmd+A -> Copy -> Paste preserves front matter.
    await ed.reset('---\ntitle: Hello\n---\n\n# FM Heading\n\n```js\nconst fm = 1;\n```\n');
    await focusNodeText(ed, '#editor h1');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await dispatchShortcut(ed, 'c', 'KeyC', 67, 'copy');
    await clearEditorToEmptyParagraph(ed);
    await dispatchShortcut(ed, 'v', 'KeyV', 86, 'paste');
    snapshot = await ed.evaluate(`(() => ({
        frontMatter: document.querySelector('#editor pre')?.getAttribute('data-mdw-front-matter'),
        h1Text: document.querySelector('#editor h1')?.textContent,
        codeCount: document.querySelectorAll('#editor pre').length,
        errors: window.editorErrors,
    }))()`);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(snapshot.frontMatter, 'yaml');
    assert.equal(snapshot.h1Text, 'FM Heading');
    assert.equal(snapshot.codeCount, 2);

    // 13. Cmd+A -> Enter, IME composition, and plain-text paste all replace cleanly into a paragraph.
    await ed.reset(baseMd);
    await focusNodeText(ed, '#editor p');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await ed.key('Enter', 'Enter', 13);
    await ed.settle();
    const afterEnter = await ed.evaluate(`document.getElementById('editor').innerHTML.replace(/<div class="md-table-insert-line[^>]*><\\/div>/g, '')`);
    assert.equal(afterEnter, '<p><br></p>');

    await ed.reset(baseMd);
    await focusNodeText(ed, '#editor p');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await ed.connection.send('Input.imeSetComposition', { text: 'あ', selectionStart: 1, selectionEnd: 1 }, ed.sessionId);
    await ed.connection.send('Input.insertText', { text: 'あ' }, ed.sessionId);
    await ed.settle();
    const afterIme = await ed.evaluate(`document.getElementById('editor').innerHTML.replace(/<div class="md-table-insert-line[^>]*><\\/div>/g, '')`);
    assert.equal(afterIme, '<p>あ</p>');

    await ed.reset(baseMd);
    await focusNodeText(ed, '#editor p');
    await dispatchShortcut(ed, 'a', 'KeyA', 65, 'selectAll');
    await ed.evaluate(`(() => {
        const dt = new DataTransfer();
        dt.setData('text/plain', 'plain replacement');
        document.getElementById('editor').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`);
    await ed.settle();
    const afterPlainPaste = await ed.evaluate(`document.getElementById('editor').innerHTML.replace(/<div class="md-table-insert-line[^>]*><\\/div>/g, '')`);
    assert.equal(afterPlainPaste, '<p>plain replacement</p>');
});
