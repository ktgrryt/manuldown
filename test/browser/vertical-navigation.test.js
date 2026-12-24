const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');

const LONG = 'word word2 '.repeat(24).trim();
const DOCUMENTS = {
    'items with several paragraphs': '- aa\n\n  cc\n\n  ee\n\n- bb\n\n  dd\n\nend\n',
    'numbered items with several paragraphs': '1. aa\n\n   cc\n2. bb\n\nend\n',
    'tasks with several paragraphs': '- [ ] aa\n\n  cc\n\n- [x] bb\n\n  dd\n\nend\n',
    'text after a nested list': '- aa\n\n  cc\n\n  - nn\n\n    mm\n\n  after\n\n- bb\n\nend\n',
    'code in an item': '- aa\n\n  ```js\n  x1\n  x2\n  ```\n\n  after\n- bb\n\nend\n',
    'a quote in an item': '- aa\n\n  > q1\n  > q2\n\n  after\n- bb\n',
    'a table in an item': '- aa\n\n  | q | w |\n  | --- | --- |\n  | e | r |\n\n  after\n- bb\n',
    'a rule in an item': '- aa\n\n  ---\n\n  b1\n- bb\n',
    'line breaks': 'aa\\\nbb  \ncc\n\n- dd\\\n  ee\n- ff\\\n  gg\n\n> hh\\\n> ii\n\nend\n',
    'wrapped lines': `${LONG}\n\n- ${LONG}\n- [ ] ${LONG}\n\n> ${LONG}\n\nend\n`,
    'a list in a quote': '> aa\n>\n> - bb\n> - cc\n>\n> dd\n\nend\n',
    'empty items and tasks': 'aa\n\n- \n- bb\n- \n\n- [ ] \n- [ ] cc\n- [ ] \n\nend\n',
    'every kind of block': 'aa\n\n```js\nl1\nl2\n```\n\nbb\n\n> cc\n\n- dd\n  - ee\n    - ff\n- gg\n\n1. hh\n\n' +
        '| ii | jj |\n| --- | --- |\n| kk | ll |\n\nend\n',
    'formulas and code in text': 'aa $x$ bb\n\n$y$\n\ncc `dd` ee\n\n- $z$\n- `ii`\n\nend\n',
};

// The height of the caret, or of the object or language label that is selected.
const HEIGHT = `(() => {
    const editor = document.getElementById('editor');
    const middle = ({ top, bottom }) => Math.round((top + bottom) / 2 + editor.scrollTop);
    const range = getSelection().getRangeAt(0);
    if (!range.collapsed) return middle(range.getBoundingClientRect());
    const drawn = [...range.getClientRects()].pop();
    if (drawn) return middle(drawn);
    const { startContainer: node, startOffset: offset } = range;
    const near = document.createRange();
    if (node.nodeType === Node.TEXT_NODE) near.selectNodeContents(node);
    else near.selectNode(node.childNodes[offset] || node.childNodes[offset - 1] || node);
    const rect = [...near.getClientRects()].pop();
    return middle(rect?.height ? rect : (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement).getBoundingClientRect());
})()`;
const LINES = `(() => {
    const editor = document.getElementById('editor');
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    const lines = [];
    window.navigationTexts = [];
    for (let node; (node = walker.nextNode());) {
        if (!node.data.trim() || node.parentElement.closest('.code-block-toolbar, [contenteditable="false"], [data-exclude-from-markdown]')) continue;
        navigationTexts.push(node);
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const { top, bottom } of range.getClientRects()) {
            const y = Math.round((top + bottom) / 2 + editor.scrollTop);
            if (!lines.some(line => Math.abs(line.y - y) < 6)) lines.push({ y, text: node.data.trim().slice(0, 12) });
        }
    }
    return lines.sort((a, b) => a.y - b.y);
})()`;

test('ArrowDown and ArrowUp visit every line once and never turn back', { timeout: 120_000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { press, savedMarkdown } = editorActions(editor);
    for (const [name, source] of Object.entries(DOCUMENTS)) {
        for (const [key, direction] of [['ArrowDown', 1], ['ArrowUp', -1]]) {
            await editor.reset(source);
            const lines = await editor.evaluate(LINES);
            await editor.select(direction > 0 ? '[navigationTexts[0], 0]' : '[navigationTexts.at(-1), 1]');
            let height = await editor.evaluate(HEIGHT);
            const visited = [height];
            for (let count = 0; count < 60; count++) {
                await press(key);
                const next = await editor.evaluate(HEIGHT);
                if (Math.abs(next - height) <= 5) break;
                assert.ok((next - height) * direction > 0, `${name}: ${key} went from ${height} back to ${next}`);
                visited.push(height = next);
            }
            const missed = lines.filter(({ y }) => !visited.some(line => Math.abs(line - y) < 9));
            assert.deepEqual(missed, [], `${name}: ${key} missed lines`);
            assert.equal(await savedMarkdown(source), source, `${name}: only moving the caret changed the file`);
        }
    }
    assert.deepEqual(await editor.evaluate('editorErrors'), []);
});

test('ArrowUp and ArrowDown leave a selection from its start and end', { timeout: 60_000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { press, type, selectRange, savedMarkdown } = editorActions(editor);
    const source = 'abc\n\nabd\n\nabe\n';
    for (const [from, to, key, expected] of [
        [['abd', 1], ['abd', 2], 'ArrowUp', 'a^bc\n\nabd\n\nabe\n'],
        [['abd', 1], ['abd', 2], 'ArrowDown', 'abc\n\nabd\n\nab^e\n'],
        [['abc', 0], ['abd', 2], 'ArrowDown', 'abc\n\nabd\n\nab^e\n'],
        [['abc', 1], ['abc', 2], 'ArrowUp', '^abc\n\nabd\n\nabe\n'],
    ]) {
        await editor.reset(source);
        await selectRange(from, to);
        await press(key);
        await type('^');
        assert.equal(await savedMarkdown(source), expected, `${JSON.stringify([from, to])} ${key}`);
    }
});
