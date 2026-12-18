const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');

const source = [
    '# Title', '', 'intro', '',
    '## A', '', 'a1', '', '### A1', '', 'a11 needle', '', '| x | y |', '|---|---|', '| 1 | 2 |', '', '#### A1a', '', 'deep', '',
    '## B', '', 'b1', '', '## C', '',
].join('\n');

test('headings up to H4 appear in the outline and fold their sections in the WYSIWYG view', { timeout: 60_000 }, async t => {
    const { evaluate, key, settle, select, reset, connection, sessionId } = await openEditor(t, source, { platform: 'MacIntel' });
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const heading = text => `Array.from(document.querySelectorAll('#editor > :is(h1,h2,h3,h4)')).find(node=>node.textContent.trim()===${JSON.stringify(text)})`;
    const paragraph = text => `Array.from(document.querySelectorAll('#editor > p')).find(node=>node.textContent===${JSON.stringify(text)})`;
    // Each top-level document block as "TAG:text", with [F] for a folded heading and (h) for a hidden block.
    const blocks = () => evaluate(`Array.from(document.getElementById('editor').children)
        .filter(node=>node.getAttribute('data-exclude-from-markdown')!=='true')
        .map(node=>node.tagName+(node.hasAttribute('data-mdw-heading-folded')?'[F]':'')+
            (node.classList.contains('mdw-heading-fold-hidden')?'(h)':'')+':'+node.textContent.trim().slice(0,6)).join(' ')`);
    const caretBlock = () => evaluate(`(()=>{const selection=getSelection();let node=selection.anchorNode;
        while(node&&node.parentNode!==document.getElementById('editor'))node=node.parentNode;
        return node?node.tagName+':'+node.textContent.trim().slice(0,6)+'@'+selection.anchorOffset:null;})()`);
    const click = async (x, y) => {
        for (const type of ['mousePressed', 'mouseReleased']) {
            await connection.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, sessionId);
        }
        await settle();
    };
    // The toggle sits in the editor's left padding, beside the heading's first line.
    const toggle = async text => {
        await evaluate(`${heading(text)}.scrollIntoView({block:'center'})`);
        await settle();
        const rect = await evaluate(`(()=>{const rect=${heading(text)}.getBoundingClientRect();return {left:rect.left,top:rect.top};})()`);
        await click(rect.left - 10, rect.top + 12);
    };
    const visible = 'H1:Title P:intro H2:A P:a1 H3:A1 P:a11 ne DIV:xy12 H4:A1a P:deep H2:B P:b1 H2:C';
    const foldedA = 'H1:Title P:intro H2[F]:A P(h):a1 H3(h):A1 P(h):a11 ne DIV(h):xy12 H4(h):A1a P(h):deep H2:B P:b1 H2:C';
    await pause(300);

    await t.test('H4 is listed in the outline and is larger than body text', async () => {
        assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.toc-item')).map(item=>item.className.replace(' active','')+':'+item.textContent)`), [
            'toc-item level-1:Title', 'toc-item level-2:A', 'toc-item level-3:A1', 'toc-item level-4:A1a',
            'toc-item level-2:B', 'toc-item level-2:C',
        ]);
        const sizes = await evaluate(`[${heading('A1')},${heading('A1a')},${paragraph('deep')}].map(node=>parseFloat(getComputedStyle(node).fontSize))`);
        assert.ok(sizes[0] > sizes[1] && sizes[1] > sizes[2], `expected H3 > H4 > body, got ${sizes}`);
        assert.equal(await evaluate(`getComputedStyle(${heading('A1a')}).fontWeight`), '600');
    });

    await t.test('the toggle folds and unfolds a section without moving the caret or changing the document', async () => {
        assert.equal(await blocks(), visible);
        await select(`[${heading('Title')}.firstChild,2]`);
        await toggle('A');
        assert.equal(await blocks(), foldedA);
        assert.equal(await caretBlock(), 'H1:Title@2');
        assert.equal(await evaluate(`getComputedStyle(${paragraph('a1')}).display`), 'none');
        assert.equal(await evaluate(`getComputedStyle(${heading('A')},'::after').content`), '"⋯"');
        assert.deepEqual(await evaluate(`window.bridgeState.foldedHeadings`), ['0:h2:A']);
        assert.equal(await evaluate(`hostMessages.some(message=>message.type==='update')`), false, 'Folding is not an edit');

        // A click beside a paragraph, or on the heading text, is not a toggle.
        const rect = await evaluate(`(()=>{const rect=${paragraph('intro')}.getBoundingClientRect();return {left:rect.left,top:rect.top};})()`);
        await click(rect.left - 10, rect.top + 8);
        assert.equal(await blocks(), foldedA);
        // The last heading has nothing under it, so it has no toggle.
        await toggle('C');
        assert.equal(await blocks(), foldedA);

        await toggle('A');
        assert.equal(await blocks(), visible);
        assert.deepEqual(await evaluate(`window.bridgeState.foldedHeadings`), []);
    });

    await t.test('folding a section that holds the caret moves the caret to the heading', async () => {
        await select(`[${paragraph('a1')}.firstChild,1]`);
        await toggle('A');
        assert.equal(await blocks(), foldedA);
        assert.equal(await caretBlock(), 'H2:A@1');
    });

    await t.test('arrow keys step over a folded section instead of opening it', async () => {
        await select(`[${paragraph('intro')}.firstChild,2]`);
        await key('ArrowDown', 'ArrowDown', 40);
        await settle();
        assert.equal(await caretBlock(), 'H2:A@1');
        await key('ArrowDown', 'ArrowDown', 40);
        await settle();
        assert.match(await caretBlock(), /^H2:B@/);
        await key('ArrowUp', 'ArrowUp', 38);
        await settle();
        assert.match(await caretBlock(), /^H2:A@/);
        await select(`[${heading('A')}.firstChild,1]`);
        await key('ArrowRight', 'ArrowRight', 39);
        await settle();
        assert.equal(await caretBlock(), 'H2:B@0');
        await key('ArrowLeft', 'ArrowLeft', 37);
        await settle();
        assert.equal(await caretBlock(), 'H2:A@1');
        // Ctrl+N / Ctrl+P on macOS arrive as host cursor commands.
        for (const [direction, expected] of [['down', /^H2:B@/], ['up', /^H2:A@/]]) {
            await evaluate(`window.postMessage({type:'cursorMove',direction:'${direction}'},'*')`);
            await pause(150);
            assert.match(await caretBlock(), expected);
        }
        assert.equal(await blocks(), foldedA);
    });

    await t.test('editing elsewhere and Undo/Redo keep the folds, and the saved HTML carries no fold state', async () => {
        await select(`[${paragraph('intro')}.firstChild,5]`);
        await connection.send('Input.insertText', { text: 'ZZ' }, sessionId);
        await pause(900);
        const updates = await evaluate(`hostMessages.filter(message=>message.type==='update').map(message=>message.content)`);
        assert.ok(updates.length > 0);
        for (const content of updates) {
            assert.doesNotMatch(content, /heading-fold/);
            assert.match(content, /a11 needle/, 'The folded section is still part of the document');
        }
        // Fold B after the edit: the snapshots Undo and Redo restore were taken with B open.
        await toggle('B');
        const foldedAB = foldedA.replace('H2:B P:b1', 'H2[F]:B P(h):b1');
        assert.equal(await blocks(), foldedAB.replace('P:intro', 'P:introZ'));
        await evaluate(`window.postMessage({type:'historyCommand',direction:'undo'},'*')`);
        await pause(300);
        assert.equal(await evaluate(`${paragraph('intro')}.textContent`), 'intro');
        assert.equal(await blocks(), foldedAB);
        await evaluate(`window.postMessage({type:'historyCommand',direction:'redo'},'*')`);
        await pause(300);
        assert.equal(await blocks(), foldedAB.replace('P:intro', 'P:introZ'));
        await evaluate(`window.postMessage({type:'historyCommand',direction:'undo'},'*')`);
        await pause(300);
        assert.equal(await blocks(), foldedAB);
        await toggle('B');
        assert.equal(await blocks(), foldedA);
    });

    await t.test('the outline and search open the folds that hide their target', async () => {
        await evaluate(`Array.from(document.querySelectorAll('.toc-item')).find(item=>item.textContent==='A1a').click()`);
        await pause(300);
        assert.equal(await blocks(), visible);
        assert.equal(await evaluate(`${heading('A1a')}.getBoundingClientRect().height>0`), true);

        await evaluate(`document.getElementById('editor').scrollTop=0`);
        await toggle('A');
        assert.equal(await blocks(), foldedA);
        await evaluate(`window.postMessage({type:'openSearch'},'*')`);
        await pause(200);
        await connection.send('Input.insertText', { text: 'needle' }, sessionId);
        await pause(500);
        assert.equal(await blocks(), visible);
        await key('Escape', 'Escape', 27);
        await pause(200);
    });

    await t.test('a nested fold is kept while its parent is folded, and the document reload keeps the folds', async () => {
        await evaluate(`document.getElementById('editor').scrollTop=0`);
        await toggle('A1a');
        await toggle('A');
        assert.equal(await blocks(), foldedA.replace('H4(h):A1a', 'H4[F](h):A1a'));
        await reset(source);
        await pause(300);
        assert.equal(await blocks(), foldedA.replace('H4(h):A1a', 'H4[F](h):A1a'));
        await toggle('A');
        assert.equal(await blocks(), visible.replace('H4:A1a P:deep', 'H4[F]:A1a P(h):deep'));
        await toggle('A1a');
        assert.equal(await blocks(), visible);
    });

    await t.test('deleting into a folded section opens it first', async () => {
        await evaluate(`document.getElementById('editor').scrollTop=0`);
        await toggle('A');
        assert.equal(await blocks(), foldedA);
        // Backspace at the start of the block after the fold would otherwise join text the user cannot see.
        await select(`[${heading('B')}.firstChild,0]`);
        await key('Backspace', 'Backspace', 8);
        await pause(300);
        assert.doesNotMatch(await blocks(), /\[F\]|\(h\)/);
        assert.equal(await evaluate(`getComputedStyle(${paragraph('a1')}).display`), 'block');

        await reset(source);
        await pause(300);
        await evaluate(`document.getElementById('editor').scrollTop=0`);
        await toggle('A');
        assert.equal(await blocks(), foldedA);
        await select(`[${heading('A')}.firstChild,1]`);
        await key('Delete', 'Delete', 46);
        await pause(300);
        assert.doesNotMatch(await blocks(), /\[F\]|\(h\)/);
        // Mid-heading deletion does not touch the fold.
        await reset(source);
        await pause(300);
        await evaluate(`document.getElementById('editor').scrollTop=0`);
        await toggle('B');
        await select(`[${heading('Title')}.firstChild,2]`);
        await key('Backspace', 'Backspace', 8);
        await pause(300);
        assert.match(await blocks(), /H2\[F\]:B P\(h\):b1 H2:C$/);
    });

    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('folds stored in the Webview state are applied when the editor is opened again', { timeout: 30_000 }, async t => {
    const { evaluate } = await openEditor(t, source, { state: { foldedHeadings: ['0:h2:A', '0:h2:Missing'] } });
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('#editor > [data-mdw-heading-folded]')).map(node=>node.textContent).join()`), 'A');
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('#editor > .mdw-heading-fold-hidden')).length`), 6);
    // The stored state is brought in line with the headings that exist.
    assert.deepEqual(await evaluate(`window.bridgeState.foldedHeadings`), ['0:h2:A']);
    assert.deepEqual(await evaluate('editorErrors'), []);
});
