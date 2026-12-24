const assert = require('node:assert/strict');
const test = require('node:test');
const { render, save } = require('./helpers/markdown-conversion');

// Changes one word in the editor's HTML, and returns the saved file.
function edit(source, word) {
    const html = render(source);
    assert.equal(html.split(word).length, 2, `${word} is once in ${JSON.stringify(source)}`);
    return save(html.replace(word, `${word}!`), source);
}

const FILES = [
    ['tasks', '- [ ] one\n- [x] two\n  - [ ] three\n\ntext\n'],
    ['tasks with blank lines', '- [ ] one\n\n- [ ] two\n\ntext\n'],
    ['a quoted list with blank lines', '> - one\n>\n> - two\n>\n> three\n\ntext\n'],
    ['a quotation with a lazy line', '> one\ntwo\n\ntext\n'],
    ['tables', '| one | two |\n|--|:-:|\n| three | `four` |\n\nfive | six\n--- | ---\nseven | eight\n'],
    ['headings', 'one\n---\n\ntwo\n===\n\n# three #\n\ntext\n'],
    ['kinds of lists', '* one\n* two\n\n+ three\n\n1) four\n2) five\n'],
    ['indented lists', '  - one\n  - two\n\ntext\n\n   1. three\n   2. four\n'],
    ['a list from ten', '10. one\n    - two\n\n      ```\n      code\n      ```\n11. three\n'],
    ['HTML tags', '<kbd>one</kbd><kbd>two</kbd> three\n\nx <b>four</b><i>five</i> <sub>six</sub>\n\ntext\n'],
    ['blocks in items', '- one\n- ---\n- two\n\n  > three\n\n- | four | five |\n  | --- | --- |\n  | six | seven |\n'],
    ['an item without text', '- one\n- \n  - two\n- three\n'],
    ['an empty formula block', '$$\n\n$$\n\n$$\nx\n$$\n\ntext\n'],
    ['hard line breaks', '**one  \ntwo**\n\nthree\\\nfour\n\n- five  \n  six\n- seven\n'],
    ['escapes and entities', 'one a\\*b\\_c &amp; &copy;\n\n\\# two\n\n1986\\. three\n'],
    ['blank lines', 'one\n\n\n\ntwo\n\n\nthree\n\n'],
    ['references', 'one [x][r] three[^n]\n\n[r]: http://r\n[^n]: x\n'],
];

test('a file that is opened and saved stays as it is', () => {
    for (const [name, source] of FILES) assert.equal(save(render(source), source), source, name);
});

test('changing a word changes nothing else in the file', () => {
    const words = /\b(?:one|two|three|four|five|six|seven|eight|text)\b/g;
    for (const [name, source] of FILES) {
        for (const [word] of source.matchAll(words)) {
            if (render(source).split(word).length !== 2) continue;
            assert.equal(edit(source, word), source.replace(word, `${word}!`), `${name}: ${word}`);
        }
    }
});

test('changing a word changes nothing else in files put together at random', () => {
    const blocks = [
        '@ plain', '@ **bold** and *it*', '@ `code` $x$ ![](p.png)', '## @ head', '@ setext\n---', '- @\n- @', '* @\n* @',
        '- @\n    - @\n    - @', '1. @\n2. @', '10. @\n11. @', '- [ ] @\n- [x] @\n  - [ ] @', '- @\n\n- @', '- [ ] @\n\n- [ ] @',
        '> @\n> @', '> @\n>\n> - @\n> - @', '> @\n@ lazy', '> - @\n>\n> - @', '> [!NOTE]\n> @', '```js\n@\n\n  @\n```',
        '    @ indented', '| @ | @ |\n|---|:-:|\n| @ | `a` |', '@ | @\n--- | ---\n@ | @', '***', '<div>x</div>',
        '<kbd>@</kbd> and <kbd>x</kbd> @', '@  \n@ hard', '@\\\n@ hard', '[@](u "t") <https://a.b/c_d>', '$$\nx_1\n$$',
        '- @\n\n  ```\n  @\n  ```\n\n  @', '- | @ | @ |\n  |---|---|\n  | @ | @ |', '- @\n\n  > @\n\n- @', '1. @\n\n   @\n2. @',
        '- @\n+ @', '@ a\\*b\\_c &amp; &copy; x', '- @  \n  @ br', '- - @\n  - @', '# @ closed #', '<!-- y -->', '<br>\n\n@',
    ];
    let seed = 7;
    const random = count => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return Math.floor(seed / 0x80000000 * count);
    };
    for (let round = 0; round < 400; round++) {
        let count = 0;
        // Two numbered lists in a row are one list, with one run of numbers.
        const parts = Array.from({ length: 2 + random(4) }, () => blocks[random(blocks.length)])
            .filter((block, index, all) => !(/^\d/.test(block) && /^\d/.test(all[index - 1] || '')));
        const source = parts.join(random(8) ? '\n\n' : '\n\n\n')
            .replace(/@/g, () => `word${String.fromCharCode(97 + count++)}`) + (random(5) ? '\n' : '\n\n');
        if (count === 0) continue;
        const word = `word${String.fromCharCode(97 + random(count))}`;
        assert.equal(edit(source, word), source.replace(word, `${word}!`), `${JSON.stringify(source)}: ${word}`);
    }
});

test('two lists with a paragraph between them stay two lists', () => {
    const source = '- one\n- two\n- three\n';
    const html = render(source).replace(/<li[^>]*>two<\/li>/, '</ul><p>two</p><ul>');
    assert.equal(save(html, source), '- one\n\ntwo\n\n- three\n');
});

test('a list keeps its kind of blank lines when an item is added', () => {
    for (const [source, added] of [
        ['- [ ] one\n- [ ] two\n', '- [ ] one\n- [ ] new\n- [ ] two\n'],
        ['- [ ] one\n\n- [ ] two\n', '- [ ] one\n\n- [ ] new\n\n- [ ] two\n'],
        ['> - one\n>\n> - two\n', '> - one\n> \n> - new\n>\n> - two\n'],
    ]) {
        const html = render(source).replace(/(<li[^>]*>)((?:<p>)?(?:<input[^>]*> ?)?)one/, (item, tag, start) =>
            `${item}${start.startsWith('<p>') ? '</p>' : ''}</li>${tag}${start}new`);
        assert.equal(save(html, source), added);
    }
});

test('no spaces are left at the end of a line whose marker or text changed', () => {
    const filled = html => html.replace(/(.*<li[^>]*>(?:<input[^>]*> ?)?)[^<]*/s, '$1new');
    for (const [source, change, expected] of [
        ['- [ ] one\n- [ ] \n', filled, '- [ ] one\n- [ ] new\n'],
        ['- [ ] one  \n- [ ] \n\ntext\n', filled, '- [ ] one  \n- [ ] new\n\ntext\n'],
        ['- one\n- \n- three\n\n  four\n', html => html.replace(/<li[^>]*><p>&nbsp;<\/p>\s*<\/li>/, ''), '- one\n- three\n\n  four\n'],
        ['> one\n>\n> two\n', html => html.replace('<p>one</p>', '<ul><li>one</li></ul>'), '> * one\n>\n> two\n'],
    ]) {
        assert.notEqual(change(render(source)), render(source), source);
        assert.equal(save(change(render(source)), source), expected);
    }
});

test('an item without text can be removed from above the list nested in it', () => {
    const source = '- one\n- \n  - two\n- three\n';
    const html = '<ul><li>one</li><li data-mdw-indent-wrapper="true"><ul><li>two</li></ul></li><li>three</li></ul>';
    assert.equal(save(html, source), '- one\n  - two\n- three\n');
});

// The text a user typed, which looks like Markdown, has to stay text.
test('typed text that looks like the start of a block stays text', () => {
    for (const text of [
        '1. x', '1.\u00a0 x', '#\u00a0 x', '1) x', '#', '+', '-', '1.', '~~~', '---', '===', '&gt; a', '- a', '[ ] a', '```', '$$',
        '|---|', 'a<br>- b', 'a<br># b', 'a<br>1. b', 'a_b_c *d* `e` $f$ [g](h)', '&amp;copy; &lt;b&gt;',
    ]) {
        const markdown = save(`<p>${text}</p>`);
        const html = render(markdown);
        assert.match(html, /^<p>[\s\S]*<\/p>\s*$/, `${text}: ${markdown}`);
        assert.equal(html.match(/<(?!p>|\/p>|br)/), null, `${text}: ${markdown}`);
        assert.equal(save(html, markdown), markdown, text);
    }
    assert.equal(save('<h2>a #</h2>'), '## a \\#\n');
    assert.equal(save('<ul><li>[ ] a</li></ul>'), '* \\[ \\] a\n');
    assert.equal(save('<p>https://a.b/c_d~e$f*g</p>'), 'https://a.b/c_d~e$f*g\n');
    assert.equal(save('<p>a!<a href="u">b</a></p>'), 'a\\![b](u)\n');
});

test('new blocks in a list item without text are saved in that item', () => {
    for (const html of [
        '<ul><li><hr></li></ul>',
        '<ul><li>a</li><li><input type="checkbox"></li></ul>',
        '<ol><li><br><ol><li>a</li></ol></li></ol>',
        '<ul><li><br><pre><code>a\n</code></pre></li><li>b</li></ul>',
        '<ul><li><table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table></li></ul>',
    ]) {
        const markdown = save(html);
        const shape = value => value.replace(/ [\w-]+="[^"]*"| (?=\/?>)|&nbsp;|\s|<\/?tbody>/g, '').replace(/<br>(?=<(?:ol|pre))/g, '');
        assert.equal(shape(render(markdown)), shape(html), markdown);
        assert.equal(save(render(markdown), markdown), markdown);
    }
});

test('an edited formula, code, or line break is read back as the same thing', () => {
    const formula = '<span data-mdw-math="inline" contenteditable="false">x</span>';
    for (const [html, expected] of [
        [`<p><strong>${formula}</strong>1</p>`, '**$x$**&#49;\n'],
        ['<table><thead><tr><th>a|b</th></tr></thead><tbody><tr><td><code>c<br>d</code></td></tr></tbody></table>',
            '| a\\|b |\n| --- |\n| `c`<br>`d` |\n'],
        ['<p><strong>a<br>b</strong></p>', '**a  \nb**\n'],
    ]) {
        const markdown = save(html);
        assert.equal(markdown, expected);
        assert.equal(save(render(markdown), markdown), markdown);
    }
});

test('a footnote may follow the definition of a link directly', () => {
    const source = 'one[^n] [two][r]\n\n[r]: http://r\n[^n]: three\n';
    assert.doesNotMatch(render(source), /Missing footnote/);
    assert.equal(edit(source, 'three'), source.replace('three', 'three!'));
    // It cannot interrupt a paragraph.
    assert.match(render('one[^n]\ntwo\n[^n]: three\n'), /Missing footnote/);
});
