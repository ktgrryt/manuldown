const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');

const BACKSPACE = ['Backspace', 'Backspace', 8];

function caretTools(ed) {
    const place = (text, offset) => ed.select(`(() => {
        const walker = document.createTreeWalker(document.getElementById('editor'), NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
            const index = node.data.indexOf(${JSON.stringify(text)});
            if (index >= 0 && !node.parentElement.closest('.code-block-toolbar')) return [node, index + ${offset}];
        }
        throw new Error('Text not found: ' + ${JSON.stringify(text)});
    })()`);
    // The block's text with "|" at the caret.
    const caret = () => ed.evaluate(`(() => {
        const { anchorNode, anchorOffset } = getSelection();
        if (!anchorNode || !document.getElementById('editor').contains(anchorNode)) return null;
        const element = anchorNode.nodeType === Node.TEXT_NODE ? anchorNode.parentElement : anchorNode;
        const block = element.closest('p, li, td, th, h1, h2, code, #editor');
        const before = document.createRange();
        before.setStart(block, 0);
        before.setEnd(anchorNode, anchorOffset);
        const after = document.createRange();
        after.setStart(anchorNode, anchorOffset);
        after.setEnd(block, block.childNodes.length);
        return (block.tagName + ':' + before + '|' + after).replace(/\\u00a0/g, ' ');
    })()`);
    const type = async text => {
        for (const character of text) {
            await ed.connection.send('Input.dispatchKeyEvent', { type: 'keyDown', key: character, text: character }, ed.sessionId);
            await ed.connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: character }, ed.sessionId);
            await ed.settle();
        }
    };
    const composeStep = async text => {
        await ed.connection.send('Input.imeSetComposition',
            { text, selectionStart: text.length, selectionEnd: text.length }, ed.sessionId);
        await ed.settle();
    };
    const finishComposition = async text => {
        if (text) await ed.connection.send('Input.insertText', { text }, ed.sessionId);
        await ed.settle();
        await ed.evaluate('new Promise(resolve => setTimeout(resolve, 30))');
    };
    return { place, caret, type, composeStep, finishComposition };
}

test('a document changed elsewhere keeps the caret on the same text and screen position', { timeout: 60_000 }, async t => {
    const ed = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { place, caret } = caretTools(ed);
    let changeId = 0;
    const receive = async (type, source) => {
        const content = await ed.render(source);
        await ed.evaluate(`window.postMessage({ type: ${JSON.stringify(type)}, content: ${JSON.stringify(content)}, external: true, changeId: ${++changeId} }, '*')`);
        await ed.waitFor(`hostMessages.some(message => message.type === 'externalUpdateApplied' && message.changeId === ${changeId})`);
        await ed.settle();
    };
    const caretTop = () => ed.evaluate('Math.round(getSelection().getRangeAt(0).getClientRects()[0].top)');

    const cases = [
        ['- one\n- two\n- three\n', '- zero\n- one\n- two\n- three\n', 'three', 'LI:th|ree'],
        ['| a | b |\n| --- | --- |\n| c | d |\n| e | f |\n', '| a | b |\n| --- | --- |\n| x | y |\n| c | d |\n| e | f |\n', 'e', 'TD:e|'],
        ['```js\nconst a = 1;\nfoo(a);\n```\n', '```js\nconst z = 0;\nconst a = 1;\nfoo(a);\n```\n', 'foo', 'CODE:const z = 0;\nconst a = 1;\nfo|o(a);\n'],
        ['Hello world and **bold** tail\n', 'Hello **world** and **bold** tail\n', ' tail', 'P:Hello world and bold t|ail'],
        ['First.\n\nTarget here.\n', 'First.\n\nMy target: Target here.\n', 'Target', 'P:My target: Ta|rget here.'],
        ['First.\n\nTarget.\n\nLast.\n', '---\ntitle: New\n---\n\nTarget.\n\nInserted.\n\nLast.\n', 'Target', 'P:Ta|rget.'],
    ];
    for (const type of ['update', 'refresh']) {
        for (const [before, after, needle, expected] of cases) {
            await ed.reset(before);
            await place(needle, Math.min(2, needle.length));
            await receive(type, after);
            assert.equal(await caret(), expected, `${type}: ${JSON.stringify(after)}`);
        }

        const paragraphs = Array.from({ length: 40 }, (_, index) => `Paragraph ${index}.`);
        await ed.reset(paragraphs.join('\n\n') + '\n');
        await place('Paragraph 25.', 4);
        await ed.evaluate(`getSelection().anchorNode.parentElement.scrollIntoView({ block: 'center' })`);
        await ed.settle();
        const top = await caretTop();
        await receive(type, [...paragraphs.slice(0, 3), 'Inserted one.', 'Inserted two.', ...paragraphs.slice(3)].join('\n\n') + '\n');
        assert.equal(await caret(), 'P:Para|graph 25.');
        assert.ok(Math.abs(await caretTop() - top) <= 1, `${type}: the caret stays at the same height on screen`);
    }
    assert.deepEqual(await ed.evaluate('editorErrors'), []);
});

test('strikethrough keeps its formatting and the caret until all of its text is deleted', { timeout: 60_000 }, async t => {
    const ed = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { place, caret, type, composeStep, finishComposition } = caretTools(ed);
    const backspace = async () => { await ed.key(...BACKSPACE); await ed.settle(); };
    const start = async offset => { await ed.reset('aa ~~bcd~~ ee ff\n'); await place('bcd', offset); };
    const strike = () => ed.evaluate(`document.querySelector('#editor :is(del, s, strike)')?.textContent ?? null`);

    for (const [offset, expected, struck] of [[2, 'P:aa bXY|d ee ff', 'bXYd'], [3, 'P:aa bcXY| ee ff', 'bcXY']]) {
        await start(offset);
        await backspace();
        await type('XY');
        assert.equal(await caret(), expected);
        assert.equal(await strike(), struck);
    }

    await start(2);
    await backspace();
    await composeStep('k');
    await composeStep('か');
    await finishComposition('か');
    assert.equal(await caret(), 'P:aa bか|d ee ff');
    assert.equal(await strike(), 'bかd');

    await start(1);
    await ed.evaluate(`(() => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', 'PP');
        document.getElementById('editor').dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    })()`);
    await ed.settle();
    assert.equal(await caret(), 'P:aa bPP|cd ee ff');
    assert.equal(await strike(), 'bPPcd');

    // Once it is empty, the next text is plain.
    await start(3);
    for (let count = 0; count < 3; count++) await backspace();
    await type('XY');
    assert.equal(await caret(), 'P:aa XY| ee ff');
    assert.equal(await strike(), null);
    assert.deepEqual(await ed.evaluate('editorErrors'), []);
});

test('IME input after a strikethrough was emptied is plain, unless strikethrough is turned on again', { timeout: 60_000 }, async t => {
    const ed = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { place, caret, type, composeStep, finishComposition } = caretTools(ed);
    const backspace = async () => { await ed.key(...BACKSPACE); await ed.settle(); };
    const compose = async text => {
        await composeStep('k');
        await composeStep(text);
        await finishComposition(text);
    };
    const toggleStrike = async () => { await ed.key('x', 'KeyX', 88, 4 | 8); await ed.settle(); };
    const strike = () => ed.evaluate(`document.querySelector('#editor :is(del, s, strike)')?.textContent ?? null`);
    const empty = async (source, text) => {
        await ed.reset(source);
        await place(text, text.length);
        for (let count = 0; count < text.length; count++) await backspace();
    };

    for (const [source, text, expected] of [
        ['aa ~~bcd~~ ee ff\n', 'bcd', 'P:aa かき| ee ff'],
        ['aa **x ~~b~~** ee\n', 'b', 'P:aa x かき| ee'],
        ['~~b~~\n', 'b', 'P:かき|'],
        ['- ~~b~~\n', 'b', 'LI:かき|'],
    ]) {
        await empty(source, text);
        await compose('か');
        await compose('き');
        assert.equal(await caret(), expected, source);
        assert.equal(await strike(), null, source);
    }

    // A cancelled composition does not bring the style back.
    for (const enter of [compose, type]) {
        await empty('aa ~~bcd~~ ee ff\n', 'bcd');
        await composeStep('k');
        await composeStep('');
        await finishComposition('');
        await enter('Z');
        assert.equal(await caret(), 'P:aa Z| ee ff');
        assert.equal(await strike(), null);
    }

    // The deletion must not undo a strikethrough turned on afterwards.
    for (const enter of [compose, type]) {
        await empty('aa ~~bcd~~ ee ff\n\nother\n', 'bcd');
        await place('other', 5);
        await toggleStrike();
        await enter('Z');
        assert.equal(await caret(), 'P:otherZ|');
        assert.equal(await strike(), 'Z');
    }
    assert.deepEqual(await ed.evaluate('editorErrors'), []);
});

test('deleting the space after an image keeps the caret before the following text', { timeout: 60_000 }, async t => {
    const ed = await openEditor(t, 'before ![a](image.png) after\n', { platform: 'MacIntel' });
    const { place, caret, type } = caretTools(ed);
    await place(' after', 1);
    await ed.key(...BACKSPACE);
    await ed.settle();
    await type('XY');
    assert.equal(await caret(), 'P:before XY|after');
    assert.deepEqual(await ed.evaluate('editorErrors'), []);
});

test('IME input right after a code block stays in its own block', { timeout: 60_000 }, async t => {
    const ed = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { place, caret, composeStep, finishComposition } = caretTools(ed);
    const code = '```js\nconst a = 1;\n```\n\n';
    const codeText = () => ed.evaluate(`document.querySelector('#editor pre code').textContent`);
    for (const [source, expected] of [
        ['after\n', 'P:漢字で|after'], ['## after\n', 'H2:漢字で|after'], ['- after\n', 'LI:漢字で|after'],
        ['**after** x\n', 'P:漢字で|after x'], ['| after | b |\n| --- | --- |\n| c | d |\n', 'TH:漢字で|after'],
        ['```js\nafter();\n```\n', 'CODE:漢字で|after();\n'],
    ]) {
        await ed.reset(code + source);
        await place('after', 0);
        for (const step of ['k', 'か', 'かn', '漢字']) await composeStep(step);
        await finishComposition('漢字');
        for (const step of ['d', 'で']) await composeStep(step);
        await finishComposition('で');
        assert.equal(await caret(), expected);
        assert.equal(await codeText(), 'const a = 1;\n');
    }

    // An empty paragraph below the code: the placeholder and the temporary anchor both go away.
    const paragraph = () => ed.evaluate(`[...document.querySelectorAll('#editor > p')].pop().outerHTML`);
    for (const [commit, expected] of [['かな', '<p>かな</p>'], ['', '<p><br></p>']]) {
        await ed.reset(code + 'x\n');
        await place('x', 1);
        await ed.key(...BACKSPACE);
        await ed.settle();
        for (const step of ['k', 'か', ...(commit ? [] : [''])]) await composeStep(step);
        await finishComposition(commit);
        assert.equal(await paragraph(), expected);
        assert.equal(await codeText(), 'const a = 1;\n');
    }
    assert.deepEqual(await ed.evaluate('editorErrors'), []);
});

test('IME input right after inline math keeps only the composed text', { timeout: 60_000 }, async t => {
    const ed = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { type, composeStep, finishComposition } = caretTools(ed);
    const afterMath = index => ed.select(`(() => {
        const math = document.querySelectorAll('#editor [data-mdw-math]')[${index}];
        return [math.parentNode, [...math.parentNode.childNodes].indexOf(math) + 1];
    })()`);
    const compose = async (...steps) => {
        for (const text of steps) await composeStep(text);
        await finishComposition(steps.at(-1));
    };
    const saved = async source => ed.save(await ed.evaluate(`(() => {
        window.postMessage({ type: 'prepareSyncSnapshot', reason: 'willSave', requestId: 'math' }, '*');
        return new Promise(resolve => setTimeout(() => resolve(hostMessages.findLast(message => message.type === 'syncSnapshot').content), 50));
    })()`), source);

    for (const [source, expected] of [
        ['go $x$ text\n', 'go $x$感字Z text\n'], ['go $x$text\n', 'go $x$感字Ztext\n'], ['go $x$\n', 'go $x$感字Z\n'],
        ['$x$$y$\n', '$x$感字Z$y$\n'], ['- go $x$ text\n', '- go $x$感字Z text\n'],
        ['| $x$ | b |\n| --- | --- |\n| c | d |\n', '| $x$感字Z | b |\n| --- | --- |\n| c | d |\n'],
    ]) {
        await ed.reset(source);
        await afterMath(0);
        await compose('k', 'か', '感');
        await compose('j', 'じ', '字');
        await type('Z');
        assert.equal(await saved(source), expected);
    }

    // Math that was just typed, and a composition that is cancelled.
    await ed.reset('x\n');
    await ed.select("[document.querySelector('#editor p').firstChild, 1]");
    await type(' $y$');
    await compose('k', '');
    await compose('h', 'は');
    assert.equal(await saved('x\n'), 'x $y$は\n');
    assert.deepEqual(await ed.evaluate('editorErrors'), []);
});

test('ArrowDown from a line start enters the table below instead of skipping it', { timeout: 60_000 }, async t => {
    const ed = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { place, caret } = caretTools(ed);
    const down = async () => { await ed.key('ArrowDown', 'ArrowDown', 40); await ed.settle(); };
    for (const above of ['target\n', '## target\n']) {
        for (const offset of [0, 1]) {
            await ed.reset(above + '\n| aa | bb |\n| --- | --- |\n| cc | dd |\n\nafter\n');
            await place('target', offset);
            const visited = [];
            for (let step = 0; step < 3; step++) { await down(); visited.push(await caret()); }
            assert.deepEqual(visited, ['TH:|aa', 'TD:|cc', 'P:|after']);
        }
    }
    assert.deepEqual(await ed.evaluate('editorErrors'), []);
});
