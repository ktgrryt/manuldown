const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');
const { runEditingCases } = require('../helpers/editing-cases');

// Every line is one capital and one small letter.
const DOCUMENTS = [
    '- Wa\n  - Wb\n\n  Wc\n- Wd\n',
    '- Wa\n  - Wb\n    - Wc\n\n    Wd\n\n  We\n- Wf\n',
    '1. Wa\n   - Wb\n\n     Wc\n\n   > Wd\n2. We\n',
    '- Wa\n  1. Wb\n\n     Wc\n  2. Wd\n\n     > We\n\n  Wf\n- Wg\n',
    '- Wa\n  - [ ] Wb\n\n    ```\n    Wc\n    ```\n- Wd\n',
    '- [ ] Wa\n  - Wb\n\n    ```\n    Wc\n    ```\n\n  Wd\n',
    '- Wa\n\n  Wb\n\n  ```\n  Wc\n  ```\n  - Wd\n- We\n',
    '- [ ] Wa\n- [ ] \n\n  ```\n  Wb\n  ```\n\nWc\n',
    '- [ ] Wa\n- [ ] \n\n  Wb\n- Wc\n',
    '- Wa\n  - \n\n    > Wb\n  - Wc\n',
    '1. Wa\n   - \n\n     ```\n     Wb\n     ```\n   - Wc\n\n     Wd\n2. We\n',
    '1. \n   - Wa\n\n     Wb\n\n     > Wc\n\n   > Wd\n2. We\n',
];

// How many letters are above the caret, and the lines at its height; nothing at a language label.
const CARET = `(() => {
    const editor = document.getElementById('editor');
    const { anchorNode: node, anchorOffset: offset } = getSelection();
    const element = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    if (!element || element === editor || !editor.contains(element) || element.closest('.code-block-toolbar')) return null;
    const before = document.createRange();
    before.setStart(editor, 0);
    before.setEnd(node, offset);
    const content = before.cloneContents();
    content.querySelectorAll('.code-block-toolbar').forEach(toolbar => toolbar.remove());
    const caret = document.createRange();
    caret.setStart(node, offset);
    let rect = caret.getClientRects()[0];
    if (!rect) {
        caret.selectNode(node.childNodes[offset] || node.childNodes[offset - 1] || node);
        rect = caret.getBoundingClientRect();
    }
    const y = rect.top + Math.min(rect.height, 20) / 2;
    const lines = [];
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let text; (text = walker.nextNode());) {
        for (const { index, 0: line } of text.data.matchAll(/W[a-z]/g)) {
            const range = document.createRange();
            range.setStart(text, index);
            range.setEnd(text, index + 2);
            const { top, bottom } = range.getBoundingClientRect();
            if (top <= y && y <= bottom) lines.push(line);
        }
    }
    return { letters: content.textContent.replace(/[^A-Za-z]/g, '').length, lines, isInCode: !!element.closest('pre') };
})()`;

test('the arrow keys reach every line of a list in order', { timeout: 180_000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { place, press, savedMarkdown } = editorActions(editor);
    for (const source of DOCUMENTS) {
        const lines = source.match(/W[a-z]/g);
        for (const [key, start, direction] of [
            ['ArrowRight', [lines[0], 0], 1], ['ArrowDown', [lines[0], 0], 1],
            ['ArrowLeft', [lines.at(-1), 2], -1], ['ArrowUp', [lines.at(-1), 2], -1],
        ]) {
            const label = `${JSON.stringify(source)} ${key}`;
            await editor.reset(source);
            await place(...start);
            let last = await editor.evaluate(CARET);
            const visited = new Set(last.lines);
            for (let count = 0; count < 60 && visited.size < lines.length; count++) {
                await press(key);
                const caret = await editor.evaluate(CARET);
                if (!caret) continue;
                const distance = (caret.letters - last.letters) * direction;
                assert.ok(distance >= 0, `${label} went back from ${last.lines} to ${caret.lines}`);
                if (/Left|Right/.test(key) && !caret.isInCode && !last.isInCode) {
                    assert.ok(distance <= 1, `${label} skipped text between ${last.lines} and ${caret.lines}`);
                }
                caret.lines.forEach(line => visited.add(line));
                last = caret;
            }
            assert.deepEqual([...visited].sort(), lines, `${label} missed a line`);
            assert.equal(await savedMarkdown(source), source, `${label} changed the file`);
        }
    }
    assert.deepEqual(await editor.evaluate('editorErrors'), []);
});

test('the empty line of a task above other content', { timeout: 120_000 }, t => runEditingCases(t, [
    ['- [ ] Wa\n- [ ] \n\n  Wb\n', ['Wa', 2], ['ArrowDown', 'type:^'], '- [ ] Wa\n- [ ] ^\n\n  Wb\n'],
    ['- [ ] Wa\n- [ ] \n\n  ```\n  Wb\n  ```\n', ['Wa', 2], ['ArrowDown', 'type:^'], '- [ ] Wa\n- [ ] ^\n\n  ```\n  Wb\n  ```\n'],
    ['- [ ] Wa\n- [ ] \n\n  Wb\n', ['Wb', 2], ['ArrowUp', 'type:^'], '- [ ] Wa\n- [ ] ^\n\n  Wb\n'],
    ['- [ ] Wa\n- [ ] \n\n  Wb\n', ['Wb', 2], ['ArrowUp', 'ArrowUp', 'type:^'], '- [ ] ^Wa\n- [ ] \n\n  Wb\n'],
    ['- [ ] Wa\n- [ ] \n\n  Wb\n', ['Wb', 0], ['ArrowLeft', 'type:^'], '- [ ] Wa\n- [ ] ^\n\n  Wb\n'],
    ['- [ ] \n\n  Wb\n', ['Wb', 0], ['Backspace', 'type:^'], '- [ ] ^Wb\n'],
    ['- [ ] Wa\n\n  Wb\n', ['Wa', 2], ['Backspace', 'Backspace', 'Delete', 'type:^'], '- [ ] ^Wb\n'],
    ['- [ ] Wa\n\n  Wb\n', ['Wa', 2], ['Backspace', 'Backspace', 'type:^'], '- [ ] ^\n\n  Wb\n'],
    ['- [ ] Wa\n\n  Wb\n', ['Wa', 2], ['Enter', 'type:^'], '- [ ] Wa\n\n- [ ] ^Wb\n'],
]));

// An empty paragraph was added to the item instead.
test('the caret leaves a quotation at the end of an item without changing the file', { timeout: 120_000 }, t =>
    runEditingCases(t, ['ArrowDown', 'ArrowRight'].flatMap(key => [
        ['1. Wa\n\n   > Wb\n2. Wc\n', ['Wb', 2], [key], '1. Wa\n\n   > Wb\n2. Wc\n'],
        ['1. Wa\n\n   > Wb\n2. Wc\n', ['Wb', 2], [key, 'type:^'], '1. Wa\n\n   > Wb\n2. ^Wc\n'],
        ['- Wa\n\n  > Wb\n- [ ] Wc\n', ['Wb', 2], [key, 'type:^'], '- Wa\n\n  > Wb\n- [ ] ^Wc\n'],
        ['- Wa\n  - Wb\n\n    > Wc\n\nWd\n', ['Wc', 2], [key, 'type:^'], '- Wa\n  - Wb\n\n    > Wc\n\n^Wd\n'],
        ['- Wa\n\n  > Wb\n', ['Wb', 2], [key, 'type:^'], '- Wa\n\n  > Wb\n\n  ^\n'],
    ])));

// ArrowDown passed over them in lists, and a rule at the edge of its block got an empty paragraph beside it.
test('the arrow keys stop at rules, images, and formulas without changing the file', { timeout: 120_000 }, t => runEditingCases(t, [
    ['- La\n\n  ---\n- Lb\n', ['La', 2], ['ArrowDown', 'type:^'], '- La\n\n  ^\n- Lb\n'],
    ['- La\n\n  ---\n- Lb\n', ['La', 2], ['ArrowDown', 'ArrowDown', 'type:^'], '- La\n\n  ---\n- ^Lb\n'],
    ['- La\n  ***\n- Lb\n', ['La', 2], ['ArrowDown', 'ArrowDown', 'type:^'], '- La\n  ***\n- ^Lb\n'],
    ['- La\n\n  ![](p.png)\n- Lb\n', ['La', 2], ['ArrowDown', 'type:^'], '- La\n\n  ^![](p.png)\n- Lb\n'],
    ['> Qa\n>\n> ---\n\nZz\n', ['Qa', 2], ['ArrowDown', 'ArrowDown', 'type:^'], '> Qa\n>\n> ---\n\n^Zz\n'],
    ['- La\n\n  ---\n- Lb\n', ['La', 2], ['ArrowRight', 'type:^'], '- La\n\n  ^\n- Lb\n'],
    ['- La\n\n  ---\n- Lb\n', ['La', 2], ['ArrowRight', 'ArrowRight', 'type:^'], '- La\n\n  ---\n- ^Lb\n'],
    ['- La\n  ***\n- Lb\n', ['La', 2], ['ArrowRight', 'ArrowRight', 'type:^'], '- La\n  ***\n- ^Lb\n'],
    ['- La\n\n  ![](p.png)\n- Lb\n', ['La', 2], ['ArrowRight', 'type:^'], '- La\n\n  ^![](p.png)\n- Lb\n'],
    ['> Qa\n>\n> ---\n\nZz\n', ['Qa', 2], ['ArrowRight', 'ArrowRight', 'type:^'], '> Qa\n>\n> ---\n\n^Zz\n'],
    ['- La\n\n  ---\n- Lb\n', ['Lb', 0], ['ArrowUp', 'type:^'], '- La\n\n  ^\n- Lb\n'],
    ['- La\n\n  ---\n- Lb\n', ['Lb', 0], ['ArrowUp', 'ArrowUp', 'type:^'], '- ^La\n\n  ---\n- Lb\n'],
    ['- La\n\n  ![](p.png)\n- Lb\n', ['Lb', 0], ['ArrowUp', 'type:^'], '- La\n\n  ^![](p.png)\n- Lb\n'],
    ['Aa\n\n> ---\n> Qa\n', ['Qa', 0], ['ArrowUp', 'ArrowUp', 'type:^'], '^Aa\n\n> ---\n> Qa\n'],
    ['- La\n- ***\n- Lb\n', ['Lb', 0], ['ArrowUp', 'ArrowUp', 'type:^'], '- ^La\n- ***\n- Lb\n'],
    ['- La\n\n  ---\n- Lb\n', ['Lb', 0], ['ArrowLeft', 'type:^'], '- La\n\n  ^\n- Lb\n'],
    ['- La\n\n  ---\n- Lb\n', ['Lb', 0], ['ArrowLeft', 'ArrowLeft', 'type:^'], '- La^\n\n  ---\n- Lb\n'],
    ['- La\n\n  ![](p.png)\n- Lb\n', ['Lb', 0], ['ArrowLeft', 'type:^'], '- La\n\n  ![](p.png)\n\n  ^\n- Lb\n'],
    ['Aa\n\n> ---\n> Qa\n', ['Qa', 0], ['ArrowLeft', 'ArrowLeft', 'type:^'], 'Aa^\n\n> ---\n> Qa\n'],
    ['- La\n- ***\n- Lb\n', ['Lb', 0], ['ArrowLeft', 'ArrowLeft', 'type:^'], '- La^\n- ***\n- Lb\n'],
    ['Aa\n\n$$\ny = 1\n$$\n\nBa\n', ['Aa', 2], ['ArrowDown', 'ArrowDown', 'type:^'], 'Aa\n\n$$\n^y = 1\n$$\n\nBa\n'],
    ['Aa\n\n$$\ny = 1\n$$\n\nBa\n', ['Aa', 2], ['ArrowRight', 'type:^'], 'Aa\n\n$$\n^y = 1\n$$\n\nBa\n'],
    ['Aa\n\n$$\ny = 1\n$$\n\nBa\n', ['Aa', 2], ['ArrowDown', 'ArrowDown', 'ArrowDown', 'type:^'], 'Aa\n\n$$\ny = 1\n$$\n\n^Ba\n'],
    ['Aa\n\n```mermaid\ngraph TD\nA-->B\n```\n\nBa\n', ['Aa', 2], ['ArrowDown', 'ArrowDown', 'type:^'], 'Aa\n\n```mermaid\ngraph TD\nA-->B\n```\n\n^Ba\n'],
    ['Aa\n\n![](p.png)\n\nBa\n', ['Ba', 0], ['ArrowUp', 'type:^'], 'Aa\n\n^![](p.png)\n\nBa\n'],
    ['Aa\n\n![](p.png)\n\nBa\n', ['Ba', 0], ['ArrowUp', 'ArrowUp', 'type:^'], '^Aa\n\n![](p.png)\n\nBa\n'],
]));
