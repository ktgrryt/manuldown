const assert = require('node:assert/strict');
const test = require('node:test');
const { createWindow } = require('@mixmark-io/domino');
const { render, save } = require('./helpers/markdown-conversion');

const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const pre = code => `<pre><code class="language-js">${escape(code)}\n</code></pre>`;
const contentOf = html => createWindow(`<main>${html}</main>`).document.querySelector('main');
const codeIn = html => Array.from(contentOf(html).querySelectorAll('pre code'), code => code.textContent.replace(/\n$/, ''));

// Lines that look like Markdown outside of code.
const CODES = ['- a\n- b', '* b\n  * c', '- - c', '-   d', 'a _ b\n_ c _', 'x\n\n\ny', '&nbsp;', '- \n\n\n  x', '> q', '~~~\nx\n~~~',
    '| a |\n| --- |', '$$\nx\n$$', '# h\n---', '- [ ] t\n- ', '  x\n    y', '```\nx\n```', '* * *', 'a\n- ```\nb'];
const PLACES = {
    'a list item': html => `<ul><li>${html}</li></ul>`,
    'a list item after text': html => `<ul><li>text${html}</li></ul>`,
    'a nested item': html => `<ul><li>a<ul><li>${html}</li></ul></li></ul>`,
    'a third-level item': html => `<ol><li>a<ol><li>b<ul><li>text${html}</li></ul></li></ol></li></ol>`,
    'a task': html => `<ul><li><input type="checkbox"> text${html}</li></ul>`,
    'a quoted list': html => `<blockquote><ul><li>a<ul><li>${html}</li></ul></li></ul></blockquote>`,
    'a quotation in an item': html => `<ul><li><blockquote>${html}</blockquote></li></ul>`,
};
const EMPTY_LINE = '<p><br></p>';

for (const [name, place] of Object.entries(PLACES)) {
    test(`code in ${name} is saved as it is, also next to an empty line`, () => {
        for (const code of CODES) {
            for (const html of [place(pre(code)), place(pre(code)) + EMPTY_LINE + '<p>end</p>', place(pre(code) + EMPTY_LINE), place(pre(code) + '<p>end</p>')]) {
                for (const file of ['x\n', '- a\n    - b\n']) {
                    const markdown = save(html, file);
                    assert.deepEqual(codeIn(render(markdown)), [code], JSON.stringify(markdown));
                }
            }
        }
    });
}

test('an empty code block that starts a list item', () => {
    assert.equal(save('<ul><li><pre><code></code></pre></li></ul>', 'x\n'), '* ```\n  \n  ```\n');
});

test('code, quotations, tables, and paragraphs stay in items that are indented by an unusual number of spaces', () => {
    for (const markers of [['- ', '- '], ['1. ', '- '], ['- ', '1. '], ['-   ', '- '], ['- ', '- ', '- '], ['1. ', '1. ', '- ']]) {
        for (const extra of [0, 1, 2]) {
            for (const [body, selector] of [['```\n- code\n- code\n```', 'pre'], ['text\n\nmore', 'p + p'], ['text\n\n> quote', 'blockquote'],
                ['text\n\n| a |\n| --- |', 'table'], ['text\n```\n- code\n```', 'pre']]) {
                let indent = 0;
                const lines = markers.map((marker, level) => {
                    const start = ' '.repeat(indent + (level ? extra : 0));
                    indent = start.length + marker.length;
                    const text = level === markers.length - 1 ? body.replace(/\n(?!\n)/g, `\n${' '.repeat(indent)}`) : `level ${level}`;
                    return start + marker + text;
                });
                const source = `${lines.join('\n')}\n\nend\n`;
                const item = Array.from(contentOf(render(source)).querySelectorAll('li')).pop();
                assert.ok(item.querySelector(selector), source);
                assert.equal(save(render(source).replace('>end<', '>end!<'), source), source.replace('end', 'end!'));
                assert.equal(save(render(source).replace('level 0', 'level 0!'), source), source.replace('level 0', 'level 0!'));
            }
        }
    }
});
