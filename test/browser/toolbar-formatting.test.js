const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');
const { runEditingCases } = require('../helpers/editing-cases');

// Each step is a toolbar button and the file after it. As many Undos as steps
// have to bring the original file back.
async function runCases(t, cases) {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { selectRange, command, undo, savedMarkdown } = editorActions(editor);
    for (const [name, source, from, to, ...steps] of cases) {
        await editor.reset(source);
        await selectRange(from, to);
        for (const [button, expected] of steps) {
            await command(button);
            const markdown = await savedMarkdown(source);
            assert.equal(markdown, expected, `${name}: ${button}`);
            assert.equal(editor.save(editor.render(markdown), markdown), markdown, `${name}: ${button}, reopened`);
        }
        for (let count = 0; count < steps.length; count++) await undo();
        assert.equal(await savedMarkdown(source), source, `${name}: undone`);
    }
    assert.deepEqual(await editor.evaluate('editorErrors'), []);
}

const MIXED = 'one **b**\n\n## Head\n\ntwo\n';

test('headings and lists apply to every selected block and lose no text', { timeout: 90_000 }, t => runCases(t, [
    ['heading', MIXED, ['one', 1], ['two', 2], ['h2', '## one **b**\n\n## Head\n\n## two\n'], ['h2', 'one **b**\n\nHead\n\ntwo\n']],
    ['only the selected blocks', MIXED, ['one', 0], ['two', 0], ['h3', '### one **b**\n\n### Head\n\ntwo\n']],
    ['tasks', MIXED, ['one', 1], ['two', 2],
        ['checkbox', '* [ ] one **b**\n* [ ] Head\n* [ ] two\n'], ['checkbox', 'one **b**\n\nHead\n\ntwo\n']],
    ['one kind of list to another', MIXED, ['one', 1], ['two', 2],
        ['ol', '1. one **b**\n2. Head\n3. two\n'], ['ul', '* one **b**\n* Head\n* two\n'], ['ul', 'one **b**\n\nHead\n\ntwo\n']],
    ['tasks in a list', '- i1\n  - n1\n- i2\n\n1. o1\n\nend\n', ['i1', 1], ['o1', 1],
        ['checkbox', '- [ ] i1\n  - [ ] n1\n- [ ] i2\n- [ ] o1\n\nend\n']],
    ['tasks to bullets', '- [ ] t1\n- [x] t2\n\nend\n', ['t1', 0], ['t2', 2], ['ul', '- t1\n- t2\n\nend\n']],
    ['next to other lists', '- a\n\none\n\ntwo\n\n- b\n- c\n', ['one', 0], ['two', 3], ['ul', '- a\n- one\n- two\n- b\n- c\n']],
    ['an inline code that had the caret', '`q1` a\n\n`q2` b\n', ['q1', 0], ['b', 1], ['ol', '1. `q1` a\n2. `q2` b\n']],
    ['in a quotation', '> q1\n>\n> q2\n\nend\n', ['q1', 0], ['q2', 2], ['checkbox', '> * [ ] q1\n> * [ ] q2\n\nend\n']],
]));

test('a checkbox in a quotation or callout does not split the paragraph', { timeout: 60_000 }, t => runCases(t, [
    ['quotation', '> q1\n>\n> q2\n\nend\n', ['q1', 1], ['q1', 1], ['checkbox', '> * [ ] q1\n>\n> q2\n\nend\n']],
    ['callout', '> [!NOTE]\n> body\n\nend\n', ['body', 1], ['body', 1], ['checkbox', '> [!NOTE]\n> * [ ] body\n\nend\n']],
]));

test('commands that insert a block do not delete the selected text', { timeout: 60_000 }, t => runCases(t, [
    ['code block', 'one\n\ntwo\n', ['one', 1], ['two', 2], ['codeblock', 'o\n\n```\nne\ntw\n```\n\no\n']],
    ['math block', 'one\n\ntwo\n', ['one', 1], ['two', 2], ['mathblock', 'o\n\n$$\nne\ntw\n$$\n\no\n']],
    ['quotation that would end inside code', 'one\n\n```js\nlet a\n```\n', ['one', 1], ['let', 2], ['quote', 'one\n\n```js\nlet a\n```\n']],
]));

test('formatting read from a file can be removed again', { timeout: 60_000 }, t => runCases(t, [
    ['strikethrough', 'a ~~b~~ c\n', ['b', 0], ['b', 1], ['strikethrough', 'a b c\n'], ['strikethrough', 'a ~~b~~ c\n']],
    ['part of a strikethrough', '~~abc~~\n', ['abc', 1], ['abc', 2], ['strikethrough', '~~a~~b~~c~~\n']],
    ['strikethrough inside the selection', 'a ~~b~~ c\n', ['a ', 0], [' c', 2], ['strikethrough', '~~a b c~~\n'], ['strikethrough', 'a b c\n']],
    ['bold', 'a **b** c\n', ['b', 0], ['b', 1], ['bold', 'a b c\n'], ['bold', 'a **b** c\n']],
    ['code', 'a `b` c\n', ['b', 0], ['b', 1], ['bold', 'a **`b`** c\n'], ['bold', 'a `b` c\n']],
]));

test('formatting next to Japanese text is still formatting after reopening', { timeout: 60_000 }, t => runCases(t, [
    ['brackets', 'これは（旧）です\n', ['（旧）', 0], ['（旧）', 3], ['strikethrough', 'これは（~~旧~~）です\n']],
    ['a phrase that ends in code', '変数`foo`を使う\n', ['変数', 0], ['foo', 3], ['bold', '**変数**`foo`を使う\n']],
    ['a phrase that ends in a link', '詳細は[こちら](https://a.b)へ\n', ['詳細は', 2], ['へ', 0], ['bold', '詳細**は**[**こちら**](https://a.b)へ\n']],
    ['a phrase that ends in bold', '日本語 **太字**です\n', ['日本語', 0], ['太字', 2], ['strikethrough', '~~日本語~~ **~~太字~~**です\n']],
]));

test('Undo right after inserting a code block removes the block', { timeout: 60_000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { place, command, type, undo, redo, savedMarkdown } = editorActions(editor);
    const source = 'one\n\ntwo\n';
    await editor.reset(source);
    await place('one', 3);
    await command('codeblock');
    await editor.waitFor("document.activeElement.className === 'code-block-language-input'");
    await undo();
    assert.equal(await savedMarkdown(source), source);
    await redo();
    assert.equal(await savedMarkdown(source), 'one\n\n```\n\n```\n\ntwo\n');
    await undo();
    await type('Q');
    assert.equal(await savedMarkdown(source), 'oneQ\n\ntwo\n');
    assert.deepEqual(await editor.evaluate('editorErrors'), []);
});

test('buttons next to a formula, footnote, image, or empty line', { timeout: 60_000 }, t => runEditingCases(t, [
    ['aa $x$ bb\n\nend\n', ['bb', 0], ['button:h2', 'button:h2'], 'aa $x$ bb\n\nend\n'],
    ['aa $x$ bb\n\nend\n', ['bb', 0], ['button:ul'], '* aa $x$ bb\n\nend\n'],
    ['- aa $x$\n- bb\n', ['aa', 0], ['button:ol'], '1. aa $x$\n\n- bb\n'],
    ['- aa $x$\n- bb\n', ['aa', 0], ['button:ul'], 'aa $x$\n\n- bb\n'],
    ['aa[^1] bb\n\n[^1]: note\n', ['bb', 0], ['button:h2'], '## aa[^1] bb\n\n[^1]: note\n'],
    ['![i](x.png)\n\nend\n', ['end', 0], ['ArrowUp', 'button:quote'], '> ![i](x.png)\n\nend\n'],
    ['aa\n', ['aa', 2], ['button:checkbox', 'type:^'], '* [ ] aa^\n'],
    ['## aa\n', ['aa', 2], ['button:checkbox', 'type:^'], '* [ ] aa^\n'],
]));
