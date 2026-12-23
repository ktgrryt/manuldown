// Runs the same edits at many caret positions of a document in a real browser and
// checks rules that hold for every edit, instead of one expected result per case:
//   - typed text appears at the caret, and the caret follows it
//   - no other text is lost, added, or moved
//   - saving and opening the file again gives the same text and formatting
//   - the file gets ordinary spaces, not the no-break spaces the browser uses
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createWindow } = require('@mixmark-io/domino');
const { openEditor } = require('./browser-editor');
const { editorActions } = require('./editor-actions');

// The page's CSP blocks imports, so the page evaluates the source instead.
const projectionSource = fs.readFileSync(require.resolve('../../out/editor/EditorSelection'), 'utf8');

// Spaces are compared separately by the round-trip tests. An edit may turn one into
// a no-break space, and U+200B only holds the caret. U+FFFC stands for a non-text
// element: a checkbox, an image, a rule, math, or a footnote number.
const visible = text => text.replace(/[\s\u00a0\u200b\u2060\ufeff]/g, '');
const withoutObjects = text => visible(text).replace(/\ufffc/g, '');

// These run inside the page.
const pageTools = {
    pathOf(node) {
        const editor = document.getElementById('editor');
        const path = [];
        for (; node !== editor; node = node.parentNode) path.unshift([...node.parentNode.childNodes].indexOf(node));
        return path;
    },
    // The start, middle, and end of every visible text, and every empty block.
    caretPoints() {
        const editor = document.getElementById('editor');
        const points = [];
        const isEditable = element => !element.closest('[contenteditable="false"], .code-block-toolbar, [data-exclude-from-markdown]');
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
        for (let node; (node = walker.nextNode());) {
            if (!node.data.trim() || !isEditable(node.parentElement)) continue;
            const { length } = node.data;
            for (const offset of new Set([0, length >> 1, length])) {
                if (/[\udc00-\udfff]/.test(node.data[offset] || '')) continue;
                const range = document.createRange();
                range.setStart(node, offset);
                const rect = range.getClientRects()[0];
                if (rect?.height > 4) points.push([editorMatrix.pathOf(node), offset]);
            }
        }
        for (const block of editor.querySelectorAll('p, li, td, th')) {
            if (!block.textContent.trim() && !block.querySelector('img') && isEditable(block)) {
                // Before the line break that only gives the empty block its height.
                const { childNodes, lastChild } = block;
                points.push([editorMatrix.pathOf(block), childNodes.length - (lastChild?.nodeName === 'BR' ? 1 : 0)]);
            }
        }
        return points;
    },
    // Blocks that hold text, by the row they are on: the cells of a table row are one line.
    textBlocks() {
        const blocks = [];
        for (const block of document.querySelectorAll('#editor :is(p, li, tr, pre code, h1, h2, h3, h4, h5, h6)')) {
            const isHidden = !block.getClientRects().length || block.getBoundingClientRect().height < 4;
            if (isHidden || block.querySelector('p, tr') || block.closest('[contenteditable="false"], .code-block-toolbar')) continue;
            blocks.push(block);
        }
        return blocks;
    },
    visibleLines() {
        return editorMatrix.textBlocks().map(block => {
            const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT,
                node => node.parentElement.closest('[contenteditable="false"]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
            const texts = [];
            while (walker.nextNode()) texts.push(walker.currentNode);
            const point = (node, offset) => [editorMatrix.pathOf(node), offset];
            return {
                text: block.textContent.trim().slice(0, 20),
                start: texts.length ? point(texts[0], 0) : point(block, 0),
                end: texts.length ? point(texts.at(-1), texts.at(-1).data.length) : point(block, block.childNodes.length),
            };
        });
    },
    // The index of the line that has the caret.
    caretLine() {
        if (!editorMatrix.caret()) return null;
        const { anchorNode } = getSelection();
        const element = anchorNode.nodeType === Node.TEXT_NODE ? anchorNode.parentElement : anchorNode;
        const index = editorMatrix.textBlocks().findLastIndex(block => block.contains(element));
        return index < 0 ? null : index;
    },
    place([path, offset]) {
        const editor = document.getElementById('editor');
        const node = path.reduce((parent, index) => parent.childNodes[index], editor);
        editor.focus();
        getSelection().collapse(node, offset);
    },
    // The document's text on both sides of the caret. null when no text has the caret:
    // an image, math, or a rule is selected, or a control or a table's edge has the focus.
    caret() {
        const editor = document.getElementById('editor');
        const { anchorNode, anchorOffset, isCollapsed } = getSelection();
        if (!anchorNode || !isCollapsed || !editor.contains(anchorNode)) return null;
        const element = anchorNode.nodeType === Node.TEXT_NODE ? anchorNode.parentElement : anchorNode;
        if (element.closest('[data-exclude-from-markdown], .code-block-toolbar')) return null;
        const projection = editorMatrix.projectEditorText(editor);
        const offset = projection.offsetAt(anchorNode, anchorOffset);
        return offset === null ? null : [projection.text.slice(0, offset), projection.text.slice(offset)];
    },
};

// Each visible character with the formatting and blocks around it.
function describeFormatting(html) {
    const { document } = createWindow(`<body>${html}</body>`);
    const names = { B: 'STRONG', I: 'EM', S: 'DEL', STRIKE: 'DEL' };
    const runs = [];
    const visit = (node, path) => {
        if (node.nodeType === 3) {
            const text = visible(node.nodeValue);
            if (!text) return;
            const last = runs[runs.length - 1];
            if (last?.path === path) last.text += text;
            else runs.push({ path, text });
            return;
        }
        if (node.nodeType !== 1 || node.matches('[data-exclude-from-markdown], .code-block-toolbar')) return;
        const name = names[node.tagName] || node.tagName;
        const next = /^(STRONG|EM|DEL|CODE|A|PRE|LI|UL|OL|BLOCKQUOTE|H[1-6]|T[HD])$/.test(name) ? `${path}>${name}` : path;
        for (const child of Array.from(node.childNodes)) visit(child, next);
    };
    visit(document.body, '');
    return runs.map(({ path, text }) => `${path.slice(1) || 'text'}: ${text}`);
}

async function openMatrix(t, browser) {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel', browser });
    const { evaluate } = editor;
    const page = (name, ...args) => evaluate(`editorMatrix.${name}(...${JSON.stringify(args)})`);
    await evaluate(`(() => {
        const exports = {};
        ${projectionSource}
        window.editorMatrix = { projectEditorText, ${Object.values(pageTools).map(String).join(', ')} };
    })()`);
    return { ...editor, ...editorActions(editor), page };
}

const PLANS = {
    async type({ type, expectText }, left, right) {
        await type('Q');
        await expectText('type Q', left + 'Q', right);
        await type('Z');
        await expectText('type Z', left + 'QZ', right);
    },
    async IME({ type, compose, expectText }, left, right) {
        await compose('k', 'か', '感');
        await expectText('compose 感', left + '感', right);
        await compose('j', 'じ', '字');
        await expectText('compose 字', left + '感字', right);
        await type('Z');
        await expectText('type Z', left + '感字Z', right);
    },
    async Enter({ press, type, expectText }, left, right) {
        await press('Enter');
        await expectText('Enter', left, right);
        await type('Q');
        await expectText('type Q', left + 'Q', right);
    },
    async Backspace({ press, type, expectText }, left, right) {
        await press('Backspace');
        const shorter = [...left].slice(0, -1).join('');
        const text = await expectText('Backspace', [left, shorter], right);
        await type('Q');
        await expectText('type Q', text[0] + 'Q', right);
    },
    async Delete({ press, type, expectText }, left, right) {
        await press('Delete');
        const shorter = [...right].slice(1).join('');
        const text = await expectText('Delete', left, [right, shorter]);
        await type('Q');
        await expectText('type Q', left + 'Q', text[1]);
    },
    ArrowRight: (tools, left, right) => pressArrow(tools, 'ArrowRight', left, right),
    ArrowLeft: (tools, left, right) => pressArrow(tools, 'ArrowLeft', left, right),
};

async function pressArrow({ page, press, expectText }, key, left, right) {
    const [first, second] = [[...left], [...right]];
    const moved = key === 'ArrowRight'
        ? [left + (second[0] || ''), second.slice(1).join('')]
        : [first.slice(0, -1).join(''), (first.at(-1) || '') + right];
    // The arrow keys stop at images, math, toolbars, and table edges on the way.
    for (let stop = 0; stop < 8; stop++) {
        await press(key);
        if (await page('caret')) break;
    }
    // Entering or leaving formatting, and stepping over a space, pass no visible character.
    await expectText(key, [left, moved[0]], [right, moved[1]]);
}

const PAGES = 4;

// Exceptions are edits that change more than the text next to the caret by design:
// { document, plan, before, after, reason }, with patterns for the text around the caret.
async function runEditingMatrix(t, documents, exceptions = []) {
    const first = await openMatrix(t);
    const editors = [first, ...await Promise.all(Array.from({ length: PAGES - 1 }, () => openMatrix(t, first.browser)))];
    const cases = [];
    for (const [name, source] of Object.entries(documents)) {
        await first.reset(source);
        const points = await first.page('caretPoints');
        assert.ok(points.length, `${name} has no caret positions`);
        for (const point of points) for (const plan of Object.keys(PLANS)) cases.push({ name, source, point, plan });
        for (const plan of ['ArrowDown', 'ArrowUp']) cases.push({ name, source, plan });
    }
    const total = cases.length;
    const failures = [];
    const unused = new Set(exceptions);
    await Promise.all(editors.map(async editor => {
        while (cases.length) {
            const { name, source, point, plan } = cases.shift();
            let label = `${name}, ${plan}`;
            let exception;
            try {
                await editor.reset(source);
                if (!point) {
                    await walk(editor, plan);
                    continue;
                }
                await editor.page('place', point);
                await editor.settle();
                const start = await editor.page('caret');
                assert.ok(start, `the caret cannot be placed at ${JSON.stringify(point)}`);
                label += ` at ${JSON.stringify(start[0].slice(-12) + '|' + start[1].slice(0, 12))}`;
                exception = exceptions.find(({ document, plan: excepted, before, after }) =>
                    document === name && excepted === plan && before.test(start[0]) && after.test(start[1]));
                await checkEdit(editor, source, plan, ...start.map(withoutObjects));
            } catch (error) {
                if (exception) unused.delete(exception);
                else failures.push(`${label}: ${error.message}`);
            }
        }
        assert.deepEqual(await editor.evaluate('editorErrors'), []);
    }));
    t.diagnostic(`${total} edits checked`);
    assert.equal(failures.length, 0, `${failures.length} of ${total} edits failed:\n${failures.sort().join('\n')}`);
    assert.deepEqual([...unused].map(({ reason }) => reason), [], 'these exceptions are no longer needed');
}

// ArrowDown from the start, or ArrowUp from the end, reaches every block in order.
async function walk({ page, press }, key) {
    const lines = await page('visibleLines');
    const down = key === 'ArrowDown';
    await page('place', down ? lines[0].start : lines.at(-1).end);
    const visited = new Set();
    let previous = null;
    let position = null;
    for (let presses = 0, still = 0; still < 3; presses++) {
        assert.ok(presses < 100, 'the caret never reaches the other end');
        const line = await page('caretLine');
        const nextPosition = JSON.stringify(await page('caret'));
        still = nextPosition === position ? still + 1 : 0;
        position = nextPosition;
        if (line !== null) {
            assert.ok(previous === null || (down ? line >= previous : line <= previous),
                `the caret went back from ${JSON.stringify(lines[previous]?.text)} to ${JSON.stringify(lines[line]?.text)}`);
            visited.add(line);
            previous = line;
        }
        await press(key);
    }
    const skipped = lines.filter((_line, index) => !visited.has(index)).map(({ text }) => text);
    assert.deepEqual(skipped, [], `the caret skipped ${JSON.stringify(skipped)}`);
}

async function checkEdit(editor, source, plan, left, right) {
    const expectText = async (step, before, after) => {
        const text = await editor.page('caret');
        assert.ok(text, `${step}: the caret was lost`);
        const [actualBefore, actualAfter] = text.map(withoutObjects);
        const befores = [before].flat();
        const afters = [after].flat();
        assert.ok(befores.includes(actualBefore) && afters.includes(actualAfter),
            `${step}: ${JSON.stringify(`${actualBefore}|${actualAfter}`)} instead of ${JSON.stringify(`${befores.at(-1)}|${afters.at(-1)}`)}`);
        return [actualBefore, actualAfter];
    };
    await PLANS[plan]({ ...editor, expectText }, left, right);
    const html = await editor.savedHtml();
    const markdown = editor.save(html, source);
    assert.doesNotMatch(markdown, /\u00a0/, `saves a no-break space: ${JSON.stringify(markdown)}`);
    const [reopened, saved] = [editor.render(markdown), html].map(describeFormatting);
    assert.deepEqual(reopened, saved,
        `opens differently after saving ${JSON.stringify(markdown)}: ${JSON.stringify(reopened)} instead of ${JSON.stringify(saved)}`);
}

module.exports = { runEditingMatrix };
