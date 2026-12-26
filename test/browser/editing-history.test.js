const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');
const { runEditingCases } = require('../helpers/editing-cases');

test('the caret after Undo and Redo', { timeout: 120_000 }, t => runEditingCases(t, [
    ['one\n\ntwo\n', ['one', 3], ['Enter', 'undo', 'type:^'], 'one^\n\ntwo\n'],
    ['- one\n- two\n', ['one', 3], ['Enter', 'undo', 'redo', 'type:^'], '- one\n- ^\n- two\n'],
    ['- one\n- two\n', ['two', 0], ['Tab', 'undo', 'redo', 'type:^'], '- one\n  - ^two\n'],
    ['- [ ] one  \n  two\n', ['one', 3], ['Enter', 'undo', 'redo', 'type:^'], '- [ ] one\n- [ ] ^  \n  two\n'],
    ['one **two** three\n', [['two', 0], ['two', 3]], ['Backspace', 'undo', 'type:^'], 'one **^** three\n'],
    ['one\n\ntwo\n', ['two', 0], ['Backspace', 'undo', 'type:^'], 'one\n\n^two\n'],
    ['```js\none\ntwo\n```\n', ['one', 3], ['Enter', 'type:x', 'undo', 'undo', 'redo', 'type:^'], '```js\none\n^\ntwo\n```\n'],
    ['one\n', ['one', 3], ['button:codeblock', 'undo', 'type:^'], 'one^\n'],
    ['one ![](p.png) two\n', ['one ', 4], ['Delete', 'undo', 'type:^'], 'one^ ![](p.png) two\n'],
    ['one ![](p.png) two\n', ['one ', 4], ['Delete', 'undo', 'redo', 'type:^'], 'one ^two\n'],
    ['one\n\ntwo\n\nthree\n', [['one', 1], ['three', 2]], ['paste:x', 'undo', 'redo', 'type:^'], 'ox^ree\n'],
]));

test('the file after every save, when a long edit is undone', { timeout: 60_000 }, async t => {
    const source = 'Title\n===\n\n* one\n* two\n\n1. three\n2. four\n\n1. five\n\n~~~js\nx\n~~~\n\n> six\n>\n> [^1]: note\n\nlast[^1]\n';
    const editor = await openEditor(t, source, { platform: 'MacIntel' });
    const { selectRange, type, press, undo, redo, savedHtml } = editorActions(editor);
    // The extension compares each version with the file that the last one was written to.
    let file = source;
    const saved = async () => (file = editor.saveAgain(await savedHtml(), file));
    for (const edit of [() => type('new'), () => press('Backspace')]) {
        await selectRange(['Title', 0], ['last', 4]);
        await edit();
        const edited = await saved();
        assert.ok(!edited.includes('three'), edited);
        for (let count = 0; count < 5 && await saved() !== source; count++) await undo();
        assert.equal(file, source);
        await redo();
        assert.notEqual(await saved(), source);
        for (let count = 0; count < 5 && await saved() !== source; count++) await undo();
        assert.equal(file, source);
    }
});
