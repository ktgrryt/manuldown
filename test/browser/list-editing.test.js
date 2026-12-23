const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');

// Each case ends by typing "Q", so the expected file also shows where the caret is.
async function runCases(t, cases) {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { place, press, type, savedMarkdown } = editorActions(editor);
    for (const [name, source, [text, offset], steps, expected] of cases) {
        await editor.reset(source);
        await place(text, offset);
        for (const step of steps) await (step.startsWith('type ') ? type(step.slice(5)) : press(step));
        await type('Q');
        const markdown = await savedMarkdown(source);
        assert.equal(markdown, expected, name);
        assert.equal(editor.save(editor.render(markdown), markdown), markdown, `${name}: reopened`);
    }
    assert.deepEqual(await editor.evaluate('editorErrors'), []);
}

test('Tab and Shift+Tab change the depth of a list item and keep the caret', { timeout: 60_000 }, t => runCases(t, [
    ['nest', '- one\n- two\n- three\n', ['two', 1], ['Tab'], '- one\n  - tQwo\n- three\n'],
    ['nest after a nested item', '- one\n  - two\n- three\n', ['three', 1], ['Tab'], '- one\n  - two\n  - tQhree\n'],
    ['nest twice', '- one\n  - two\n- three\n', ['three', 1], ['Tab', 'Tab'], '- one\n  - two\n    - tQhree\n'],
    ['there and back', '- one\n- two\n- three\n', ['two', 1], ['Tab', 'Shift+Tab'], '- one\n- tQwo\n- three\n'],
    ['unnest keeps later siblings', '- one\n  - two\n  - three\n- four\n', ['two', 1], ['Shift+Tab'], '- one\n- tQwo\n  - three\n- four\n'],
    ['unnest at the top level does nothing', '- one\n- two\n', ['two', 1], ['Shift+Tab'], '- one\n- tQwo\n'],
    ['numbers restart when nested', '1. one\n2. two\n3. three\n', ['two', 1], ['Tab'], '1. one\n   1. tQwo\n2. three\n'],
    ['numbers continue when unnested', '1. one\n   1. two\n2. three\n', ['two', 1], ['Shift+Tab'], '1. one\n2. tQwo\n3. three\n'],
    ['a task keeps its state', '- [ ] one\n- [x] two\n', ['two', 1], ['Tab'], '- [ ] one\n  - [x] tQwo\n'],
    ['in a quotation', '> - one\n> - two\n', ['two', 1], ['Tab'], '> - one\n>   - tQwo\n'],
]));

test('Enter and Backspace leave a list one level at a time', { timeout: 60_000 }, t => runCases(t, [
    ['Enter on an empty item', '- one\n- two\n', ['two', 3], ['Enter', 'Enter'], '- one\n- two\n\nQ\n'],
    ['Enter on an empty nested item', '- one\n  - two\n', ['two', 3], ['Enter', 'Enter'], '- one\n  - two\n- Q\n'],
    ['Backspace at the start of an item', '- one\n- two\n- three\n', ['two', 0], ['Backspace'], '- one\n\nQtwo\n\n- three\n'],
    ['Backspace at the start of a nested item', '- one\n  - two\n', ['two', 0], ['Backspace'], '- one\n- Qtwo\n'],
]));

test('/checkbox makes a task in a paragraph and in a list', { timeout: 60_000 }, t => runCases(t, [
    ['paragraph', 'para\n\nnext\n\n- list\n', ['para', 4], ['Enter', 'type /checkbox', 'Enter'], 'para\n\n- [ ] Q\n\nnext\n\n- list\n'],
    ['list item', '- one\n- two\n', ['one', 3], ['Enter', 'type /checkbox', 'Enter'], '- one\n- [ ] Q\n- two\n'],
    ['nested list item', '- one\n  - two\n', ['two', 3], ['Enter', 'type /checkbox', 'Enter'], '- one\n  - two\n  - [ ] Q\n'],
    ['Enter continues the tasks', '- one\n', ['one', 3], ['Enter', 'type /checkbox', 'Enter', 'type a', 'Enter'], '- one\n- [ ] a\n- [ ] Q\n'],
]));

test('typing "[ ] " or "[x] " at the start of a list item makes a task', { timeout: 60_000 }, t => runCases(t, [
    ['new list', 'para\n\nnext\n\n- list\n', ['para', 4], ['Enter', 'type - [ ] '], 'para\n\n- [ ] Q\n\nnext\n\n- list\n'],
    ['done', '- one\n', ['one', 3], ['Enter', 'type [x] '], '- one\n- [x] Q\n'],
    ['before existing text', '- one\n- two **b**\n', ['two', 0], ['type [ ] '], '- one\n- [ ] Qtwo **b**\n'],
    ['numbered', '1. one\n2. two\n', ['two', 0], ['type [ ] '], '1. one\n2. [ ] Qtwo\n'],
    ['nested', '- one\n  - two\n', ['two', 0], ['type [ ] '], '- one\n  - [ ] Qtwo\n'],
    ['later in the item it stays text', '- one\n', ['one', 3], ['type  [ ] '], '- one \\[ \\] Q\n'],
    ['outside a list it stays text', 'one\n', ['one', 0], ['type [ ] '], '\\[ \\] Qone\n'],
]));

test('clicking a checkbox changes only its state, and an empty task is still a task after reopening', { timeout: 60_000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { place, press, click, savedMarkdown } = editorActions(editor);
    await editor.reset('- [ ] one\n- [x] two\n');
    await click("document.querySelectorAll('#editor input')[0]");
    assert.equal(await savedMarkdown(), '* [x] one\n* [x] two\n'.replaceAll('*', '-'));
    await click("document.querySelectorAll('#editor input')[1]");
    assert.equal(await savedMarkdown(), '- [x] one\n- [ ] two\n');

    await editor.reset('- [ ] one\n');
    await place('one', 3);
    await press('Enter');
    const markdown = await savedMarkdown('- [ ] one\n');
    assert.equal(markdown, '- [ ] one\n- [ ]\n');
    await editor.reset(markdown);
    assert.equal(await editor.evaluate("document.querySelectorAll('#editor li input[type=checkbox]').length"), 2);
    assert.equal(await editor.evaluate("document.querySelector('#editor ul').textContent.includes('[')"), false);
    assert.deepEqual(await editor.evaluate('editorErrors'), []);
});
