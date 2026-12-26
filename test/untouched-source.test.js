const assert = require('node:assert/strict');
const test = require('node:test');
const { render, save } = require('./helpers/markdown-conversion');

/** Type in one place of the file. The rest of it must stay as it is. */
function assertOnlyEdits(source, from, to) {
    const html = render(source);
    assert.ok(html.includes(from), `${JSON.stringify(source)} displays ${from}`);
    assert.equal(save(html.replace(from, () => to), source), source.replace(from, () => to));
}

test('a callout with HTML is displayed and can be saved', () => {
    for (const html of [
        '<div>\ntext\n</div>',
        '<details>\n<summary>text</summary>\n\nbody\n\n</details>',
        '<!-- text\n\nbody -->',
    ]) {
        const source = `first\n\n::: note\n${html}\n:::\n\nlast\n`;
        const displayed = render(source);
        assert.ok(!displayed.includes('MDW_'), displayed);
        assert.ok(displayed.replace(/data-mdw-callout-source="[^"]*"/g, '').includes('text'), displayed);
        assertOnlyEdits(source, 'first', 'first!');
        assertOnlyEdits(source, 'last', 'last!');
    }
});

test('what looks like a footnote in code that is not closed can be saved', () => {
    assertOnlyEdits('text\n2. ```js title="a"\n   ```\n[^b]: Beta\n', 'text', 'texts');
});

test('a line that looks like a link definition does not split its paragraph', () => {
    for (const source of [
        'one\n[r]: https://example.com\ntwo\n',
        'one\n[^b]: two\n    three\nfour\n',
        '[r]: this is not a link\ntwo\n',
    ]) {
        assert.equal(render(source).match(/<p>/g).length, 1, source);
    }
    assert.match(render('[r]:\n# Heading\n\nlast\n'), /<h1[^>]*>Heading<\/h1>/);
    assertOnlyEdits('[r]:\n# Heading\n\nlast\n', 'Heading', 'Headings');
    assertOnlyEdits('**one\n[r]:\n<!-- note -->\n\nlast\n', 'one', 'ones');
});

test('definitions in lists, quotations, and callouts are not lost', () => {
    for (const source of [
        '- [r]: https://example.com/a\n[^a]: note\n',
        '* one\n::: note\ntwo\n:::\n[^a]: note\n',
        '- one\n  - two\nthree\n===\n[r]: https://example.com/note\n',
        '> [^a]: note\n[^b]: other\n    more\n',
        '+ > [!NOTE]\n  > [r]: https://example.com/note\n',
        '- > [!NOTE]\n  > [^b]: note\n  >     more\n',
    ]) {
        const displayed = render(source).replace(/data-mdw-callout-source="[^"]*"/g, '');
        assert.ok(displayed.includes('note</code>') || /note\n?<\/code>|note\n/.test(displayed), `${source}\n${displayed}`);
    }
    const source = '* one\n::: note\ntwo\n:::\n[^a]: note\n';
    assert.ok(save(render(source).replace('</li>\n</ul>', '</li><li>new</li></ul>'), source).includes('[^a]: note'));
});

test('the info of code below "$$" that is not closed is not lost', () => {
    const source = '$$\n1. ```js title="a"\n   code\n   ```\n';
    assert.ok(render(source).includes('data-mdw-code-info="js title=&quot;a&quot;"'));
    assertOnlyEdits(source, 'code\n', 'codes\n');
});

test('an edit in one word keeps how its block is written', () => {
    assertOnlyEdits('    code\n\nlast\n', 'code\n', 'codes\n');
    assertOnlyEdits('~~~\ncode\n~~~\n\nlast\n', 'code\n', 'codes\n');
    assertOnlyEdits('  one  \n\nlast\n', 'one', 'ones');
    assertOnlyEdits('one\ntwo\n===\n\nlast\n', 'two', 'twos');
    assertOnlyEdits('| a | b |\n| --- | --- |\n| c | d |\nend\n\nlast\n', 'end', 'ends');
});

test('typed symbols are written as before', () => {
    assert.equal(save(render('one two\n').replace('two', '*'), 'one two\n'), 'one \\*\n');
    assert.equal(save(render('one two\n').replace('two', '&lt;b&gt;'), 'one two\n'), 'one &lt;b>\n');
});

// Every pair of these, with and without a blank line between them.
const parts = [
    '@', '  @  ', '\\', '# @', '---', '@\n===', '> @', '- ', '    - @', '10. @\n  - @', '- a\n\n  @', '    @', '~~~',
    '- ```js\n  @\n  ```', '1. ```js @\n   @\n   ```', '$$', '$$\n@\n$$', '| @ | @ |\n| --- | --- |\n| @ | @ |',
    '<div>\n@\n</div>', '<!--', '**@', '[r]:', '[r]: https://example.com/@', '[^a]: @', '::: note\n<div>\n@\n</div>\n:::',
];

test('an edit never changes another part of the file', () => {
    const problems = [];
    for (const first of parts) {
        for (const second of parts) {
            for (const separator of ['\n', '\n\n']) {
                let words = 0;
                const body = `${first}${separator}${second}`.replace(/@/g, () => `word${++words}x`);
                const source = `start\n\n${body}\n\nfinish\n`;
                try {
                    // The last line can be part of code or a comment that is not closed.
                    const isText = ![first, second].some(part => part === '~~~' || part === '<!--');
                    const edit = text => text.replace('start', 'started').replace('finish', isText ? 'finished' : 'finish');
                    if (save(edit(render(source)), source) !== edit(source)) {
                        problems.push(JSON.stringify(body));
                    }
                } catch (error) {
                    problems.push(`${error.message}: ${JSON.stringify(body)}`);
                }
            }
        }
    }
    assert.deepEqual(problems, []);
});

test('the blank line below a quotation that ends with a definition stays', () => {
    for (const definition of ['[^1]: note', '[r]: https://example.com/', '<div>text</div>', '<!-- text -->']) {
        const quotation = `> one\n>\n> ${definition}\n`;
        // The quotation was changed and moved to the start, and the paragraph that is below it now was changed.
        const changed = render(quotation).replace('one', 'one!');
        const moved = save(`${changed}<p>first!</p><p>last</p>`, `first\n\n${quotation}\nlast\n`);
        assert.equal(moved.replace(/^> $/gm, '>'), `> one!\n>\n> ${definition}\n\nfirst!\n\nlast\n`);
        assert.match(render(moved), /<p>first!<\/p>/);
    }
});
