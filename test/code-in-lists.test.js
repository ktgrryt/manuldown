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

test('an unclosed code block that starts an item ends at the first line that is not indented', () => {
    for (const [source, code, place] of [
        ['- ```sh\n  a\nafter\n', 'a', 'main > p'],
        ['- ```sh\nafter\n', '', 'main > p'],
        ['- ``` sh title="x"\n  a\nafter\n', 'a', 'main > p'],
        ['- ```sh\n  a\n after\n', 'a', 'main > p'],
        ['- ````\n  a\n  ```\nafter\n', 'a\n```', 'main > p'],
        ['- ~~~sh\n  a\nafter\n', 'a', 'main > p'],
        ['1. ```\n   a\nafter\n', 'a', 'main > p'],
        ['10) ~~~\n    a\nafter\n', 'a', 'main > p'],
        ['-\t```\n\ta\nafter\n', 'a', 'main > p'],
        ['- a\n- ```\n  b\nafter\n', 'b', 'main > p'],
        ['- x\n    - ```\n      a\nafter\n', 'a', 'main > p'],
        ['- x\n  - ```\n    a\nafter\n', 'a', 'main > p'],
        ['- x\n  - ```\n    a\n  after\n', 'a', 'main > ul > li'],
        ['1. x\n    - ```\n      a\n   after\n', 'a', 'main > ol > li'],
        ['  - ```\n    a\nafter\n', 'a', 'main > p'],
        ['   1. ~~~sh\n      a\nafter\n', 'a', 'main > p'],
        ['  -\t```\n\ta\nafter\n', 'a', 'main > p'],
        ['- x\n  - y\n    - ```\n      a\nafter\n', 'a', 'main > p'],
        ['>   - ```\n>     a\n> after\n', 'a', 'blockquote > p'],
        ['> - ```\n>   a\n> after\n', 'a', 'blockquote > p'],
        ['> - ```\n>   a\nafter\n', 'a', 'main > p'],
        ['- ```\r\n  a\r\nafter\r\n', 'a', 'main > p'],
    ]) {
        const eol = source.includes('\r') ? '\r\n' : '\n';
        const file = `${source}${eol}more${eol}`;
        const html = render(file);
        const content = contentOf(html);
        assert.deepEqual(codeIn(html), [code], JSON.stringify(file));
        const holder = Array.from(content.ownerDocument.querySelectorAll(place)).find(element =>
            Array.from(element.childNodes).some(node => node.nodeType === 3 && node.nodeValue.trim() === 'after'));
        assert.ok(holder, `${JSON.stringify(file)}: ${html}`);
        // VS Code turns the line endings of an edit into those of the file.
        const lines = file.replace(/\r/g, '');
        assert.equal(save(html, file), lines);
        assert.equal(save(html.replace('>more<', '>more!<'), file), lines.replace('more', 'more!'));
    }
});

test('a list marker and a fence in the middle of a paragraph stay as they are', () => {
    for (const file of ['text\n2) ~~~ sh\nafter\n\nmore\n', '- x\n  10) ~~~\nafter\n\nmore\n', 'text\n2) ``` sh\nafter\n\nmore\n']) {
        const html = render(file);
        assert.match(contentOf(html).textContent, /[)] (?:~~~|```)(?: sh)?\s*after/, file);
        assert.doesNotMatch(html, /MDW_/);
        assert.equal(save(html.replace('>more<', '>more!<'), file), file.replace('more', 'more!'));
    }
});

test('code that lines up with its fence by tabs stays in the item', () => {
    for (const list of ['-\t```\n\ta', '  -\t```\n\ta', '10)\t```\n\ta', '  10)\t```\n\t\ta', '-\tx\n\t-\t```\n\t\ta',
        '1.\tx\n\t1.\t```\n\t\ta', '- x\n  -\t```\n\ta', '- x\n \t-\t```\n\t\ta', '> -\t```\n>   a']) {
        for (const end of ['', `\n${/(?:> +|\t*)(?=a$)/.exec(list)[0]}\`\`\``]) {
            const file = `${list}${end}\n\nmore\n`;
            const html = render(file);
            assert.deepEqual(codeIn(html), ['a'], JSON.stringify(file));
            assert.equal(save(html.replace('>more<', '>more!<'), file), file.replace('more', 'more!'));
        }
    }
});
