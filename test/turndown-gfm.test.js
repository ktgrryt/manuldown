const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

function loadProvider() {
    const originalLoad = Module._load;
    const vscodeMock = {
        workspace: {
            getConfiguration: () => ({
                get: (_key, defaultValue) => defaultValue,
            }),
        },
        window: {},
    };
    Module._load = function (request, parent, isMain) {
        if (request === 'vscode') {
            return vscodeMock;
        }
        return originalLoad.call(this, request, parent, isMain);
    };
    try {
        const { MarkdownEditorProvider } = require('../out/editor/MarkdownEditorProvider');
        return new MarkdownEditorProvider({});
    } finally {
        Module._load = originalLoad;
    }
}

test('built-in GFM Turndown rules convert tables with thead/tbody/tfoot without blank-line splits', () => {
    const provider = loadProvider();
    const html = [
        '<table>',
        '<thead><tr><th align="left">Item</th><th align="right">Count</th></tr></thead>',
        '<tbody><tr><td>Apples</td><td>2</td></tr></tbody>',
        '<tfoot><tr><td>Total</td><td>2</td></tr></tfoot>',
        '</table>',
    ].join('');

    const markdown = provider.turndownService.turndown(html);
    assert.equal(markdown, [
        '| Item | Count |',
        '| :-- | --: |',
        '| Apples | 2 |',
        '| Total | 2 |',
    ].join('\n'));
});

test('built-in GFM Turndown rules convert strikethrough, task lists, and highlighted code blocks', () => {
    const provider = loadProvider();

    assert.equal(
        provider.turndownService.turndown('<p><del>a</del> <s>b</s> <strike>c</strike></p>'),
        '~~a~~ ~~b~~ ~~c~~'
    );

    const tasks = provider.turndownService.turndown(
        '<ul><li><input type="checkbox" checked>Done</li><li><input type="checkbox">Todo</li></ul>'
    );
    assert.equal(tasks, '* [x] Done\n* [ ] Todo');

    const highlighted = provider.turndownService.turndown(
        '<div class="highlight highlight-source-js"><pre>const x = 1;</pre></div>'
    );
    assert.equal(highlighted, '```js\nconst x = 1;\n```');

    const withBackticks = provider.turndownService.turndown(
        '<div class="highlight-text-md"><pre>```js\nhi\n```</pre></div>'
    );
    assert.equal(withBackticks, '````md\n```js\nhi\n```\n````');
});
