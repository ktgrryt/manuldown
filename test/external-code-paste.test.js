const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');
const { marked } = require('marked');

const source = fs.readFileSync(path.join(__dirname, '..', 'media/editor.js'), 'utf8');
const pasteControllerSource = fs.readFileSync(path.join(__dirname, '..', 'media/modules/PasteController.js'), 'utf8');
function slice(startMarker, endMarker) {
    for (const haystack of [source, pasteControllerSource]) {
        const start = haystack.indexOf(startMarker);
        if (start >= 0) {
            const end = haystack.indexOf(endMarker, start);
            if (end > start) return haystack.slice(start, end);
        }
    }
    assert.fail(`slice markers not found: ${startMarker} .. ${endMarker}`);
}

function fixture() {
    const window = domino.createWindow('<div id="editor"><p>target</p></div>');
    const document = window.document;
    const editor = document.getElementById('editor');
    const lastText = node => {
        if (node.nodeType === 3) return node;
        for (const child of Array.from(node.childNodes).reverse()) {
            const found = lastText(child);
            if (found) return found;
        }
        return null;
    };
    const env = {
        document, Node: window.Node,
        getSelectionRangeForPaste: () => ({ selection: {}, range: {} }),
        isRangeInsideCodeBlock: () => false, isRangeInTableCell: () => false,
        codeBlockManager: { addCodeBlockControls() {} },
        stateManager: { saveState() {} },
        tableManager: {
            _insertNodeAsBlock(_range, node) { editor.innerHTML = ''; editor.appendChild(node); },
            wrapTables() {},
        },
        normalizeCheckboxListItems() {}, updateListItemClasses() {},
        domUtils: { getLastTextNode: lastText, normalizeBlockNesting() {} },
        calloutManager: { createPastedQuoteCallouts: () => null },
        placeCollapsedCaret() {}, setCaretAfterNode() {}, notifyChange() {},
        findUrlLikeRanges: () => [],
        isPastedBlankLine: line => line.trim() === '',
        parsePastedListLine: () => null, splitMarkdownTableRow: () => null,
        isMarkdownTableSeparatorCell: () => false,
    };
    const code = [
        slice('    function parsePastedFenceOpening(', '    function isOfficeClipboardHtml('),
        slice('    const appendInlineMarkdownText =', '    const hasVisibleLinkText ='),
        slice('    const tryInsertFencedCodeBlockFromPastedText =', '    const splitMarkdownTableRow ='),
        slice('    const tryInsertMixedMarkdownFromPastedText =', '    const insertTextWithPasteBehavior ='),
    ].join('\n');
    const handlers = new Function(...Object.keys(env), `${code}\nreturn {
        single: tryInsertFencedCodeBlockFromPastedText,
        mixed: tryInsertMixedMarkdownFromPastedText,
    };`)(...Object.values(env));
    return { editor, ...handlers };
}

test('multiple pasted code blocks keep their separate code and intervening explanation', () => {
    const input = '```sh\necho one\n```\n\nEXPLANATION\n\n```sh\necho two\n```';
    const f = fixture();
    assert.equal(f.single(input), false);
    assert.equal(f.editor.textContent, 'target');
    assert.equal(f.mixed(input), true);
    assert.deepEqual(Array.from(f.editor.querySelectorAll('pre code'), node => node.textContent),
        ['echo one', 'echo two']);
    assert.equal(f.editor.querySelector('p').textContent, 'EXPLANATION');
});

for (const input of [
    'Intro\n\n```js\none\n```notclosing\ntwo\n```\n\nOutro',
    'Intro\n\n````js\none\n```\ntwo\n````\n\nOutro',
    'Intro\n\n~~~js\none\n```\ntwo\n~~~~\n\nOutro',
    'Intro\n\n```js\none\n``` trailing text\ntwo\n```\n\nOutro',
    'Intro\n\n~~~js\none\n',
]) {
    test(`pasted code retains every body line: ${JSON.stringify(input)}`, () => {
        const expected = marked.lexer(input).find(token => token.type === 'code').text;
        const f = fixture();
        assert.equal(f.mixed(input), true);
        assert.equal(f.editor.querySelector('pre code').textContent, expected);
        if (input.endsWith('Outro')) assert.equal(f.editor.lastChild.textContent, 'Outro');
    });
}

test('the single-block shortcut honors the opening fence length and marker', () => {
    for (const input of ['````js\none\n```\ntwo\n````', '~~~js\none\n```\ntwo\n~~~']) {
        const f = fixture();
        assert.equal(f.single(input), true);
        assert.equal(f.editor.querySelector('code').textContent, marked.lexer(input)[0].text);
    }
});

test('indented fenced code blocks and quoted fenced code blocks preserve URLs verbatim', () => {
    const indentedSingle = '    ```bash\n    curl https://example.com/foo_bar?a=1&b=2\n    ```';
    const f1 = fixture();
    assert.equal(f1.single(indentedSingle), true);
    assert.equal(f1.editor.querySelector('pre code').textContent, 'curl https://example.com/foo_bar?a=1&b=2');
    assert.ok(!f1.editor.querySelector('a'));

    const indentedMixed = 'Intro\n\n    ```bash\n    curl https://example.com/api\n    ```\n\nOutro';
    const f2 = fixture();
    assert.equal(f2.mixed(indentedMixed), true);
    assert.equal(f2.editor.querySelector('pre code').textContent, 'curl https://example.com/api');
    assert.ok(!f2.editor.querySelector('a'));

    const quotedFence = '> ```bash\n> curl https://example.com/api\n> ```';
    const f3 = fixture();
    assert.equal(f3.mixed(quotedFence), true);
    assert.equal(f3.editor.querySelector('blockquote pre code').textContent, 'curl https://example.com/api');
    assert.ok(!f3.editor.querySelector('a'));

    const multiBacktick = 'Run ``https://example.com/foo_bar``\nnext line';
    const f4 = fixture();
    assert.equal(f4.mixed(multiBacktick), true);
    assert.equal(f4.editor.querySelector('code').textContent, 'https://example.com/foo_bar');
    assert.ok(!f4.editor.querySelector('a'));
});
