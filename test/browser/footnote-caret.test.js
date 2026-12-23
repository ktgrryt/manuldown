const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');

test('footnote caret correction preserves native lines, neighboring paragraphs and the viewport', { timeout: 30_000 }, async t => {
    const source = 'Body[^a] and second[^b] with another[^a].\n\n[^a]: aaa\n\n[^b]: test\n';
    const { evaluate, waitFor, key, settle, reset, select, requestedAssets, connection, sessionId } = await openEditor(t, source);
    const editorAsset = requestedAssets.find(asset => asset.pathname === '/media/vendor/editor.bundle.js');
    assert.ok(editorAsset?.search.includes('v='), 'Reopening the editor must load the cache-busted editor bundle');
    const shortSource = 'Body[^a] and second[^b].\n\n[^a]: First note.\n\n[^b]: Last note.\n';
    await t.test('empty breaks and native DIV lines remain valid editing positions', async () => {
        for (const body of ['<br>', '<div><br></div>', '<div>Before</div><div><br></div><div>After</div>']) {
            await reset(shortSource);
            await evaluate(`document.querySelector('[data-mdw-footnote-definition="a"] .mdw-footnote-content').innerHTML=${JSON.stringify(body)}`);
            await select(`(()=>{const content=document.querySelector('[data-mdw-footnote-definition="a"] .mdw-footnote-content');
                const target=content.children.length>1?content.children[1]:content.firstElementChild.tagName==='DIV'?content.firstElementChild:content;
                return [target,0];})()`);
            assert.notEqual(await evaluate(`getSelection().anchorNode.nodeName`), 'BR', 'A caret beside a break must not be moved into it');
            await connection.send('Input.insertText', {text:'X'}, sessionId);
            await settle();
            assert.equal(await evaluate(`document.querySelector('[data-mdw-footnote-definition="a"] .mdw-footnote-content').textContent`),
                body.includes('Before') ? 'BeforeXAfter' : 'X');
        }
        await reset(shortSource);
        await evaluate(`document.querySelector('[data-mdw-footnote-definition="a"] .mdw-footnote-content').innerHTML='<div id="native-spaces">    </div><p>After</p>'`);
        await select(`[document.getElementById('native-spaces').firstChild,2]`);
        assert.equal(await evaluate(`getSelection().anchorNode===document.getElementById('native-spaces').firstChild&&getSelection().anchorOffset===2`), true);
    });
    await t.test('inter-paragraph whitespace resolves locally instead of jumping to a note edge', async () => {
        await reset(shortSource);
        const body = '\n<p id="first-paragraph">First</p>\n\n<p id="second-paragraph">Second</p>\n';
        await evaluate(`document.querySelector('[data-mdw-footnote-definition="a"] .mdw-footnote-content').innerHTML=${JSON.stringify(body)}`);
        await select(`[document.getElementById('first-paragraph').nextSibling,1]`);
        assert.equal(await evaluate(`getSelection().anchorNode===document.getElementById('second-paragraph').firstChild&&getSelection().anchorOffset===0`), true);
        await select(`[document.querySelector('[data-mdw-footnote-definition="a"] .mdw-footnote-content').lastChild,0]`);
        assert.equal(await evaluate(`getSelection().anchorNode===document.getElementById('second-paragraph').firstChild&&getSelection().anchorOffset===6`), true);
    });
    await t.test('ordinary movement from a visible note number preserves the scroll position', async () => {
        const longSource = Array.from({length:40},(_,index)=>'Body paragraph '+index+' abcdefghij.').join('\n\n') +
            '[^a]\n\n[^a]: First note.\n\n[^b]: Last note.\n';
        for (const [label,name,virtualKey] of [['a','ArrowRight',39],['a','Escape',27],['b','ArrowDown',40]]) {
            await reset(longSource);
            await select(`[document.querySelector('[data-mdw-footnote-definition="${label}"] p').firstChild,0]`);
            await key('ArrowLeft','ArrowLeft',37);
            await waitFor(`document.activeElement.getAttribute('data-mdw-footnote-backref')==='${label}'`);
            await evaluate(`(()=>{const editor=document.getElementById('editor'),note=document.querySelector('[data-mdw-footnote-definition="${label}"]');
                editor.scrollTop+=note.getBoundingClientRect().top-350;})()`);
            await settle();
            const scrollTop = await evaluate(`document.getElementById('editor').scrollTop`);
            await key(name,name,virtualKey);
            await settle();
            assert.equal(await evaluate(`document.querySelector('[data-mdw-footnote-definition="${label}"] .mdw-footnote-content').contains(getSelection().anchorNode)`), true);
            const afterScroll = await evaluate(`document.getElementById('editor').scrollTop`);
            assert.ok(Math.abs(afterScroll-scrollTop)<=1, `${name} moved a visible note from scroll ${scrollTop} to ${afterScroll}`);
        }
    });
    assert.equal(await evaluate(`document.querySelectorAll('[data-mdw-footnote-delete]').length`),0);
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('ArrowDown and ArrowUp visit footnotes between other blocks', { timeout: 60_000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { press, place } = editorActions(editor);
    const line = () => editor.evaluate(`(() => {
        const { anchorNode } = getSelection();
        if (!anchorNode) return document.activeElement.className;
        const element = anchorNode.nodeType === Node.TEXT_NODE ? anchorNode.parentElement : anchorNode;
        return element.closest('p, li, td, th, pre')?.textContent.trim();
    })()`);
    const notes = '[^a]: first note\n\n[^b]: second\n\n    third\n\n';
    for (const [before, above, below] of [
        ['above[^a][^b]\n\n', 'above12', 'below\n'],
        ['- above[^a][^b]\n\n', 'above12', '- below\n'],
        ['> above[^a][^b]\n\n', 'above12', '> below\n'],
        ['above[^a][^b]\n\n', 'above12', '| below | b |\n| --- | --- |\n| c | d |\n'],
    ]) {
        await editor.reset(before + notes + below);
        await place('above');
        const down = [];
        for (let i = 0; i < 4; i++) { await press('ArrowDown'); down.push(await line()); }
        assert.deepEqual(down, ['first note', 'second', 'third', 'below'], before + below);

        await place('below');
        const up = [];
        for (let i = 0; i < 12 && up.at(-1) !== above; i++) {
            await press('ArrowUp');
            const current = await line();
            // A table stops at its edge first.
            if (current !== undefined && current !== 'below' && current !== up.at(-1)) up.push(current);
        }
        assert.deepEqual(up, ['third', 'second', 'first note', above], before + below);
    }
    // Code and a rule below the notes.
    for (const below of ['```text\nbelow\n```\n', '---\n\nbelow\n']) {
        await editor.reset('above[^a][^b]\n\n' + notes + below);
        await place('below');
        const visited = [];
        for (let i = 0; i < 12 && visited.at(-1) !== 'above12'; i++) {
            await press('ArrowUp');
            visited.push(await line());
        }
        assert.deepEqual(visited.slice(-4), ['third', 'second', 'first note', 'above12'], below);
    }
    assert.deepEqual(await editor.evaluate('editorErrors'), []);
});
