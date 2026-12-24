const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');
const { runEditingCases } = require('../helpers/editing-cases');

const TABLE = '| a | b |\n| --- | --- |\n| c | d |\n';
const open = async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    return { editor, ...editorActions(editor) };
};

test('a paragraph selected with three clicks is replaced without its neighbor', { timeout: 60_000 }, async t => {
    const { editor, click, type, press, paste, compose, undo, savedMarkdown } = await open(t);
    const edits = {
        typing: () => type('Q'), IME: () => compose('k', 'か', '感'), Enter: () => press('Enter'),
        paste: () => paste('P'), Backspace: () => press('Backspace'),
    };
    for (const [source, element, expected] of [
        ['one\n\ntwo\n', 'p', { typing: 'Q\n\ntwo\n', IME: '感\n\ntwo\n', paste: 'P\n\ntwo\n', Backspace: '\ntwo\n' }],
        ['## one\n\ntwo\n', 'h2', { typing: '## Q\n\ntwo\n', IME: '## 感\n\ntwo\n', paste: '## P\n\ntwo\n' }],
        ['- one\n- two\n', 'li', { typing: '- Q\n- two\n', IME: '- 感\n- two\n', paste: '- P\n- two\n' }],
        ['> one\n\ntwo\n', 'blockquote p', { typing: '> Q\n\ntwo\n', IME: '> 感\n\ntwo\n', paste: '> P\n\ntwo\n' }],
        [`one\n\n${TABLE}`, 'p', { typing: `Q\n\n${TABLE}`, IME: `感\n\n${TABLE}`, paste: `P\n\n${TABLE}` }],
        ['one $x$\n\ntwo\n', 'p', { typing: 'Q\n\ntwo\n', Enter: '\n\ntwo\n' }],
    ]) {
        for (const [name, markdown] of Object.entries(expected)) {
            await editor.reset(source);
            await click(`(() => {
                const text = document.createRange();
                text.selectNodeContents(document.querySelector('#editor ${element}').firstChild);
                return text;
            })()`, 3);
            await edits[name]();
            assert.equal(await savedMarkdown(source), markdown, `${JSON.stringify(source)}: ${name}`);
            await undo();
            assert.equal(await savedMarkdown(source), source, `${JSON.stringify(source)}: ${name}, then Undo`);
        }
    }
});

test('IME input at the edge of a table changes nothing and does not stop later edits', { timeout: 60_000 }, async t => {
    const { editor, place, press, type, compose, undo, savedMarkdown } = await open(t);
    const source = `one\n\n${TABLE}\ntwo\n`;
    await editor.reset(source);
    await place('d', 1);
    await press('ArrowRight');
    assert.equal(await editor.evaluate(`!!getSelection().anchorNode.parentElement.closest('[data-table-edge]')`), true);
    await compose('k', 'か', '感');
    assert.equal(await savedMarkdown(source), source);
    await place('two', 3);
    await editor.evaluate('hostMessages.length = 0');
    await type('!');
    await editor.waitFor(`hostMessages.some(message => message.type === 'update')`);
    assert.equal(await savedMarkdown(source), source.replace('two', 'two!'));
    await undo();
    assert.equal(await savedMarkdown(source), source);
});

test('Undo in a text field of the editor starts with the field, and then uses the history of the document', { timeout: 60_000 }, async t => {
    const { editor, place, type, undo, redo, savedMarkdown } = await open(t);
    const source = 'one\n\n```js\ncode\n```\n';
    for (const [name, openField] of [
        ['search-bar-input', "window.postMessage({ type: 'openSearch' }, '*')"],
        ['code-block-language-input', "document.querySelector('.code-block-language').click()"],
    ]) {
        await editor.reset(source);
        await place('one', 3);
        await type('!');
        await editor.evaluate(openField);
        await editor.waitFor(`document.activeElement.classList.contains('${name}')`);
        await type('ab');
        await undo();
        assert.equal(await savedMarkdown(source), source.replace('one', 'one!'), name);
        for (let count = 0; count < 4; count++) await undo();
        assert.equal(await savedMarkdown(source), source, name);
        // The browser's own history must not have changed the document.
        await editor.evaluate("document.getElementById('editor').focus()");
        await redo();
        assert.equal(await savedMarkdown(source), source.replace('one', 'one!'), name);
    }
});

test('typing after a code language, a callout type, a rule, or an HTML block was selected', { timeout: 60_000 }, async t => {
    const { editor, place, press, type, compose, undo, savedMarkdown } = await open(t);
    for (const [source, start, keys, input, expected] of [
        // Tab leaves the language for the code, and does not touch the item above.
        ['- one\n\n```js\ncode\n```\n', ['one', 3], ['ArrowDown', 'Tab'], () => type('k'), null],
        ['> [!NOTE]\n> one\n', ['one', 0], ['ArrowUp'], () => compose('k', 'か', '感'), null],
        ['one\n\n---\n\ntwo\n', ['one', 0], ['ArrowDown'], () => type('k'), 'one\n\nk\n\ntwo\n'],
        ['one\n\n---\n\ntwo\n', ['one', 0], ['ArrowDown'], () => compose('k', 'か', '感'), 'one\n\n感\n\ntwo\n'],
        ['one\n\n---\n\ntwo\n', ['one', 0], ['ArrowDown', 'Enter'], () => type('k'), 'one\n\n---\n\nktwo\n'],
        ['one\n\n<div>x</div>\n\ntwo\n', ['one', 0], ['ArrowDown'], () => type('k'), 'one\n\nk\n\ntwo\n'],
        ['one\n\n<div>x</div>\n\ntwo\n', ['one', 0], ['ArrowDown'], () => compose('k', 'か', '感'), 'one\n\n感\n\ntwo\n'],
    ]) {
        const label = `${JSON.stringify(source)} ${keys}`;
        await editor.reset(source);
        await place(...start);
        for (const key of keys) await press(key);
        await input();
        const markdown = await savedMarkdown(source);
        if (expected) assert.equal(markdown, expected, label);
        else for (const word of source.match(/one|code/g)) assert.ok(markdown.includes(word), `${label}: ${markdown}`);
        for (let count = 0; count < 4 && await savedMarkdown(source) !== source; count++) await undo();
        assert.equal(await savedMarkdown(source), source, `${label}, then Undo`);
    }
    assert.deepEqual(await editor.evaluate('editorErrors'), []);
});

test('an edit in one place changes nothing in the rest of the file', { timeout: 60_000 }, async t => {
    const { editor, place, type, undo, savedMarkdown } = await open(t);
    const source = [
        'Title\n=====\n', '* one\n* two\n   * three  \n     four\n', '1) one\n\n   more\n2) two\\\n   three\n',
        '- [ ] task\n\n- [X] done\n', '|a|b|\n|-|:-:|\n|c \\| d|`e`|\n', '> quote\nlazy\n> - item\n', '__bold__ _italic_ <kbd>K</kbd><kbd>L</kbd> &copy; a\\_b\n',
        '~~~js\ncode\n~~~\n', '***\n', '$$\nx\n$$\n', '![i]( p.png  "t" ) <https://a.b> https://c.d/e_f\n', 'note[^1]\n', '[^1]: text\n', 'end\n',
    ].join('\n');
    for (const [word, changed] of [['end', 'end^'], ['two', 'two^'], ['done', 'done^'], ['lazy', 'lazy^'], ['italic', 'italic^'], ['more', 'more^']]) {
        await editor.reset(source);
        await place(word, word.length);
        await type('^');
        assert.equal(await savedMarkdown(source), source.replace(word, changed), word);
        await undo();
        assert.equal(await savedMarkdown(source), source, `${word}, then Undo`);
    }
});

// The browser took the end of the HTML for the place of the input, and the file never got the text.
test('IME input directly below an HTML block stays in its own block', { timeout: 60_000 }, t => runEditingCases(t, [
    ['<details>\n<summary>S</summary>\n\na\n\n</details>\n\nend\n', ['end', 0], ['ime:日本', 'type:^'], '<details>\n<summary>S</summary>\n\na\n\n</details>\n\n日本^end\n'],
    ['<div>\nx\n</div>\n\n## end\n', ['end', 0], ['ime:日本'], '<div>\nx\n</div>\n\n## 日本end\n'],
    ['<div>\nx\n</div>\n\n- end\n', ['end', 0], ['ime:日本'], '<div>\nx\n</div>\n\n- 日本end\n'],
    ['<div>\nx\n</div>\n\n> end\n', ['end', 0], ['ime:日本'], '<div>\nx\n</div>\n\n> 日本end\n'],
    ['- a\n\n  <div>\n  x\n  </div>\n\n  end\n', ['end', 0], ['ime:日本'], '- a\n\n  <div>\n  x\n  </div>\n\n  日本end\n'],
    ['<!--\nx\n-->\n\n**end**\n', ['end', 0], ['ime:日本'], '<!--\nx\n-->\n\n**日本end**\n'],
]));

test('blocks pasted at a line break replace the break', { timeout: 60_000 }, t => runEditingCases(t, [
    ['one\\\ntwo\n', ['one', 3], ['paste:# T\n\nx', 'type:^'], 'one\n\n# T\n\nx^\n\ntwo\n'],
    ['one\\\ntwo\n', ['two', 0], ['paste:# T\n\nx', 'type:^'], 'one\n\n# T\n\nx^\n\ntwo\n'],
    ['- one\\\n  two\n', ['one', 3], ['paste:- a\n- b', 'type:^'], '- one\n\n  - a\n  - b^\n\n  two\n'],
    ['- [ ] one\\\n  two\n- [x] end\n', ['one', 3], ['paste:# T\n\n- a\n- b', 'Shift+Tab', 'type:^'], '- [ ] one\n\n  # T\n\n  - a\n\n- b^\n\n  two\n\n- [x] end\n'],
]));
