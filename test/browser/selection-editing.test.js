const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');

// What each way to replace a selection leaves in the file. The caret then has
// to be after the inserted text, and one Undo has to bring everything back.
async function runCases(t, cases) {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { selectRange, press, type, compose, paste, undo, savedMarkdown } = editorActions(editor);
    const operations = {
        type: () => type('Q'),
        compose: () => compose('k', 'か', '感'),
        paste: () => paste('P'),
        Enter: () => press('Enter'),
        Backspace: () => press('Backspace'),
    };
    for (const [name, source, from, to, expected] of cases) {
        for (const [operation, markdown] of Object.entries(expected)) {
            const label = `${name}: ${operation}`;
            await editor.reset(source);
            await selectRange(from, to);
            await operations[operation]();
            assert.equal(await savedMarkdown(source), markdown, label);
            await undo();
            assert.equal(await savedMarkdown(source), source, `${label}, then Undo`);

            await editor.reset(source);
            await selectRange(from, to);
            await operations[operation]();
            await type('!');
            const typed = await savedMarkdown(source);
            const inserted = { type: 'Q', compose: '感', paste: 'P' }[operation] || '';
            assert.ok(typed.includes(`${inserted}!`), `${label}: the caret is after the text in ${JSON.stringify(typed)}`);
            assert.equal(editor.save(editor.render(typed), typed), typed, `${label}: reopened`);
        }
    }
    assert.deepEqual(await editor.evaluate('editorErrors'), []);
}

const TABLE = '| a | b |\n| --- | --- |\n| c | d |\n';

test('replacing a selection that reaches into a table keeps the new text', { timeout: 90_000 }, t => runCases(t, [
    ['from a paragraph', `top\n\n${TABLE}\nend\n`, ['top', 0], ['c', 0], {
        type: 'Q\n\n|  |  |\n| --- | --- |\n| c | d |\n\nend\n',
        compose: '感\n\n|  |  |\n| --- | --- |\n| c | d |\n\nend\n',
        paste: 'P\n\n|  |  |\n| --- | --- |\n| c | d |\n\nend\n',
    }],
    ['from a quotation', `> quote\n\n${TABLE}\nend\n`, ['quote', 0], ['a', 0], {
        type: `> Q\n\n${TABLE}\nend\n`, compose: `> 感\n\n${TABLE}\nend\n`, paste: `> P\n\n${TABLE}\nend\n`,
    }],
]));

test('a selection across table cells is emptied without removing cells', { timeout: 90_000 }, t => runCases(t, [
    ['cells', `${TABLE}\nend\n`, ['a', 1], ['d', 0], {
        type: '| aQ |  |\n| --- | --- |\n|  | d |\n\nend\n',
        compose: '| a感 |  |\n| --- | --- |\n|  | d |\n\nend\n',
        paste: '| aP |  |\n| --- | --- |\n|  | d |\n\nend\n',
        Backspace: '| a |  |\n| --- | --- |\n|  | d |\n\nend\n',
    }],
]));

test('replacing a selection across list items, headings, and code merges what is left', { timeout: 120_000 }, t => runCases(t, [
    ['list items', '- one\n- two\n- three\n\nend\n', ['one', 1], ['three', 2], {
        type: '- oQree\n\nend\n', compose: '- o感ree\n\nend\n', paste: '- oPree\n\nend\n',
        Enter: '- o\n- ree\n\nend\n', Backspace: '- oree\n\nend\n',
    }],
    ['nested list items', '- one\n- two **b**\n  - sub\n- three\n', ['one', 1], ['b', 0], {
        type: '- oQ**b**\n  - sub\n- three\n', compose: '- o感**b**\n  - sub\n- three\n', paste: '- oP**b**\n  - sub\n- three\n',
    }],
    ['whole list items', '- one\n- two\n- three\n  - sub\n\nend\n', ['two', 0], ['three', 5], {
        type: '- one\n- Q\n  - sub\n\nend\n', compose: '- one\n- 感\n  - sub\n\nend\n', paste: '- one\n- P\n  - sub\n\nend\n',
        Backspace: '- one\n  - sub\n\nend\n',
    }],
    ['a whole list', 'top\n\n- one\n- two\n\nend\n', ['one', 0], ['two', 3], {
        type: 'top\n\n- Q\n\nend\n', compose: 'top\n\n- 感\n\nend\n', paste: 'top\n\n- P\n\nend\n',
    }],
    ['paragraph and heading', 'one\n\n## Head\n\ntwo\n', ['one', 1], ['two', 1], {
        type: 'oQwo\n', compose: 'o感wo\n', paste: 'oPwo\n', Enter: 'o\n\nwo\n', Backspace: 'owo\n',
    }],
    ['paragraph and code', 'one\n\n```js\nlet a\nb\n```\n\nend\n', ['one', 1], ['let', 3], {
        type: 'oQ a\n\n```js\nb\n```\n\nend\n', paste: 'oP a\n\n```js\nb\n```\n\nend\n', Enter: 'o\n\na\n\n```js\nb\n```\n\nend\n',
    }],
]));

test('deleting a selection from the start of a block leaves the caret before the rest', { timeout: 60_000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { selectRange, press, type, savedMarkdown } = editorActions(editor);
    for (const [source, from, to, expected] of [
        ['aa **bold** end\n\nSecond line\n', ['aa', 0], ['Second', 3], 'Qond line\n'],
        ['one\n\n## Head\n\ntwo\n', ['Head', 0], ['two', 1], 'one\n\nQwo\n'],
    ]) {
        await editor.reset(source);
        await selectRange(from, to);
        await press('Backspace');
        await type('Q');
        assert.equal((await savedMarkdown(source)).replace('## Q', 'Q'), expected);
    }
});

test('Undo puts the caret back where the edit was made', { timeout: 60_000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { place, press, type, compose, paste, undo, redo, savedMarkdown } = editorActions(editor);
    const source = 'one two\n\n- item **bold** x\n\n| a | b |\n| --- | --- |\n| cell | d |\n';
    const edits = {
        type: () => type('ab c'), Enter: () => press('Enter'), compose: () => compose('k', '感'),
        paste: () => paste('P1\nP2'), Backspace: () => press('Backspace'), Delete: () => press('Delete'),
    };
    for (const [text, offset] of [['one two', 3], ['bold', 2], ['cell', 2]]) {
        for (const [name, edit] of Object.entries(edits)) {
            await editor.reset(source);
            await place(text, offset);
            await edit();
            const edited = await savedMarkdown(source);
            for (let count = 0; count < 4 && await savedMarkdown(source) !== source; count++) await undo();
            await type('^');
            assert.equal(await savedMarkdown(source), source.replace(text, `${text.slice(0, offset)}^${text.slice(offset)}`), `${name} in "${text}"`);

            await editor.reset(source);
            await place(text, offset);
            await edit();
            await undo();
            await redo();
            assert.equal(await savedMarkdown(source), edited, `${name} in "${text}": Redo`);
        }
    }
});
