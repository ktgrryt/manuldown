const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');

const TOC = '<!-- manuldown:toc -->\n<!-- /manuldown:toc -->';
const HTML = '<div>raw</div>';
const FRAME = `(() => {
    const control = document.activeElement, { outlineStyle, outlineWidth } = getComputedStyle(control);
    return [control.className.split(' ')[0], outlineStyle, outlineWidth];
})()`;

test('a control reached with a Ctrl key after a click has a frame', { timeout: 60000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { click, press } = editorActions(editor);
    for (const [block, keys, control] of [
        [TOC, ['Control+n'], 'mdw-toc-options-toggle'],
        ['> [!NOTE]\n> bb', ['Control+n', 'Control+f'], 'mdw-callout-format-toggle'],
        ['```html\n<b>x</b>\n```', ['Control+n', 'Control+f'], 'code-block-preview-toggle'],
        ['```html\n<b>x</b>\n```', ['Control+n', 'Control+f', 'Control+f'], 'code-block-copy-btn'],
    ]) {
        await editor.reset(`aa\n\n${block}\n\nzz\n`);
        await click("document.querySelector('#editor > p')");
        for (const key of keys) await press(key);
        assert.deepEqual(await editor.evaluate(FRAME), [control, 'solid', '1px'], control);
        await click("document.querySelector('#editor > p')");
        assert.equal(await editor.evaluate("document.documentElement.hasAttribute('data-keyboard-focus')"), false);
    }
});

test('a panel shows the control reached with a Ctrl key after a click', { timeout: 60000 }, async t => {
    const editor = await openEditor(t, 'aa\n', { platform: 'MacIntel' });
    const { click, press } = editorActions(editor);
    const items = Array.from({ length: 7 }, (_, index) => ({
        id: `b${index}`, fileName: `f${index}.md`, folderPath: '', relativePath: `f${index}.md`, count: 1,
        matches: [{ line: 1, snippet: '[Notes](./notes.md)' }],
    }));
    await editor.evaluate("window.postMessage({ type: 'openBacklinks' }, '*')");
    await editor.waitFor("hostMessages.some(m => m.type === 'backlinks' && m.action === 'load')");
    const requestId = await editor.evaluate("hostMessages.filter(m => m.type === 'backlinks' && m.action === 'load').at(-1).requestId");
    await editor.evaluate(`window.postMessage(${JSON.stringify({ type: 'backlinksState', requestId, status: 'ok', items, totalLinks: 7 })}, '*')`);
    await editor.waitFor("document.querySelectorAll('.backlinks-item').length === 7");
    await click("document.getElementById('backlinks-search')");
    await press('Control+n');
    assert.deepEqual(await editor.evaluate(FRAME), ['backlinks-open-btn', 'solid', '1px']);
});

test('the checkbox that has the caret has a frame', { timeout: 60000 }, async t => {
    const editor = await openEditor(t, '- [ ] aa\n- [x] bb\n', { platform: 'MacIntel' });
    const { place, press } = editorActions(editor);
    const outlines = "[...document.querySelectorAll('#editor input')].map(box => getComputedStyle(box).outlineStyle)";
    await place('aa', 0);
    assert.deepEqual(await editor.evaluate(outlines), ['none', 'none']);
    await press('ArrowLeft');
    assert.deepEqual(await editor.evaluate(outlines), ['solid', 'none']);
    await place('bb', 0);
    await press('ArrowLeft');
    assert.deepEqual(await editor.evaluate(outlines), ['none', 'solid']);
});

// Which block has the caret. Between two blocks the caret cannot be seen, except in the empty line that some of them get.
const BLOCK = `(() => {
    const editor = document.getElementById('editor');
    const blocks = [...editor.children].filter(block => !block.matches('[data-exclude-from-markdown="true"], [data-mdw-code-gap]'));
    const focused = document.activeElement, range = focused === editor && getSelection().getRangeAt(0);
    let node = range ? range.startContainer : focused;
    if (node === editor) {
        node = editor.childNodes[range.startOffset];
        if (range.collapsed && node.nodeName !== 'HR') return 'between blocks';
    }
    while (node.parentNode !== editor) node = node.parentNode;
    return node.hasAttribute?.('data-mdw-code-gap') ? 'empty line' : blocks.indexOf(node);
})()`;
const NEIGHBORS = ['bb', '| cc | dd |\n| --- | --- |\n| ee | ff |', '```\ngg\n```', '> [!NOTE]\n> hh', '---', '> ii',
    '- jj\n- kk', '- [ ] ll', '$$\nx\n$$', '`mm` nn'];

for (const [name, block] of [['a table of contents', TOC], ['an HTML block', HTML]]) {
    const other = block === TOC ? HTML : TOC;
    const blocks = ['aa', ...NEIGHBORS.flatMap(neighbor => [block, neighbor]), block, other, block, block, 'zz'];
    for (const [forward, backward] of [['ArrowDown', 'ArrowUp'], ['ArrowRight', 'ArrowLeft']]) {
        test(`${forward} and ${backward} stop at ${name} and at each kind of block beside it`, { timeout: 60000 }, async t => {
            const editor = await openEditor(t, `${blocks.join('\n\n')}\n`, { platform: 'MacIntel' });
            const { place, press } = editorActions(editor);
            const order = blocks.map((_, index) => index);
            for (const [key, start, expected] of [
                [forward, ['aa', 2], order], [backward, ['zz', 0], order.toReversed()],
            ]) {
                await place(...start);
                const visited = [expected[0]];
                for (let count = 0; count < 120 && visited.at(-1) !== expected.at(-1); count++) {
                    await press(key);
                    const current = await editor.evaluate(BLOCK);
                    if (current !== 'empty line' && current !== visited.at(-1)) visited.push(current);
                }
                assert.deepEqual(visited, expected, key);
            }
            assert.deepEqual(await editor.evaluate('editorErrors.splice(0)'), []);
        });
    }
}

test('a read-only block between two others stays selected, and deleting it keeps the caret there', { timeout: 60000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { click, press, type, undo, savedMarkdown } = editorActions(editor);
    const selected = `(() => {
        const { startContainer, startOffset, endOffset } = getSelection().getRangeAt(0);
        return startContainer.id === 'editor' && endOffset === startOffset + 1 && startContainer.childNodes[startOffset].className.split(' ')[0];
    })()`;
    const heights = `[...document.querySelectorAll('#editor > :not([data-mdw-code-gap])')].map(block => block.offsetTop).join()`;
    for (const blocks of [[HTML, HTML, HTML], [TOC, HTML, TOC], [HTML, TOC, HTML], [TOC, TOC, TOC], ['---', HTML, '---']]) {
        const label = JSON.stringify(blocks);
        const name = blocks[1] === TOC ? 'mdw-toc-block' : 'mdw-opaque-source';
        const source = ['aa', ...blocks, 'zz'].join('\n\n') + '\n';
        await editor.reset(source);
        await click("document.querySelector('#editor > p')");
        const before = await editor.evaluate(heights);
        await click(`document.querySelectorAll('#editor > *')[2]`);
        await press('Shift');
        assert.equal(await editor.evaluate(selected), name, label);
        assert.equal(await editor.evaluate(heights), before, `${label}: nothing moves`);
        await press('Backspace');
        assert.equal(await savedMarkdown(source), ['aa', blocks[0], blocks[2], 'zz'].join('\n\n') + '\n', label);
        await type('q');
        assert.equal(await savedMarkdown(source), ['aa', blocks[0], 'q', blocks[2], 'zz'].join('\n\n') + '\n', label);
        await undo();
        await undo();
        assert.equal(await savedMarkdown(source), source, `${label}: undone`);

        await click(`document.querySelectorAll('#editor > *')[2]`);
        await press('Enter');
        await type('q');
        assert.equal(await savedMarkdown(source), ['aa', blocks[0], blocks[1], 'q', blocks[2], 'zz'].join('\n\n') + '\n', `${label}: Enter`);
    }
});
