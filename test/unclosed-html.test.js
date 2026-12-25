const assert = require('node:assert/strict');
const test = require('node:test');
const { render, save } = require('./helpers/markdown-conversion');

function assertStaysAsItIs(file) {
    const html = render(file);
    assert.doesNotMatch(html, /MDW_/, file);
    for (const [, source] of html.matchAll(/data-mdw-opaque-source="([^"]*)"/g)) {
        assert.doesNotMatch(Buffer.from(source, 'base64').toString(), /MDW_/, file);
    }
    assert.equal(save(html, file), file);
    assert.ok(html.includes('>first<'), html);
    assert.equal(save(html.replace('>first<', '>first!<'), file), file.replace('first', 'first!'));
}

// These end with the document, or with the list item or quotation around them.
const untilEnd = ['<!-- todo', '<pre>', '<script>', '<style>', '<textarea>', '<?php', '<![CDATA['];
const contents = [
    'a\n\n\n\nb', '\n\n\nb', 'a\n\n[x]: /a\n\nb', '[x]: /a\nb', '[x]: /a', '[^1]: a\n\nb', '```js title="a"\n\tb\n```', '```\n\ta\n\n\n\tb',
    '- a\n\n\n- b', '<div>\na\n</div>\nb', '> [!NOTE]\n> a\n\nb', '   \n\ta\n \nb', '<placeholder>\nb', '$$\na\n\n\nb\n$$',
];

test('HTML that is not closed can be saved, and stays as it is', () => {
    for (const start of untilEnd) {
        for (const content of contents) {
            assertStaysAsItIs(`first\n\n${start}\n${content}\n`);
            assertStaysAsItIs(`first\n\n${start}\n${content}\n\n\n\n`);
            assertStaysAsItIs(`first\n\n${start}\n${content}`);
        }
    }
    assertStaysAsItIs('first\n<!-- todo\n\n\n\nb\n');
});

test('HTML that ends at a blank line stays as it is, and does not change what follows', () => {
    for (const start of ['<div>', '</div>', '<br>', '<p>a', '<details>\n<summary>S</summary>']) {
        for (const content of ['```js title="a"\n\tb', '```\na\n```', '[x]: /b', '[x]: /b\nb', '- a\n- b', '<placeholder>', '$$\na', '[^1]: a']) {
            const file = `first\n\n${start}\n${content}\n\n- item\n\n\n\nsee [x]\n\n[x]: /a\n`;
            assertStaysAsItIs(file);
            const html = render(file);
            assert.match(html, /<li[^>]*>item<\/li>/, file);
            assert.match(html, /see <a href="\/a"/, file);
            assert.equal(save(html.replace('>item<', '>item!<'), file), file.replace('item', 'item!'));
        }
    }
});

test('HTML that is not closed in a list item or a quotation stays as it is', () => {
    for (const start of ['<!-- todo', '<pre>', '<div>']) {
        for (const content of [...(start === '<div>' ? [] : ['a\n\n\n\nb']), '[x]: /a\nb', '[x]: /a', ' [x]: /a', '```js title="a"\n\tb', 'a']) {
            for (const [first, rest] of [['- a\n\n  ', '  '], ['> ', '> '], ['> a\n>\n> ', '> '], ['1. a\n   - b\n\n     ', '     ']]) {
                const block = first + `${start}\n${content}`.split('\n').map((line, index) => (index ? rest + line : line).trimEnd()).join('\n');
                assertStaysAsItIs(`first\n\n${block}\n\nlast\n`);
            }
        }
    }
});

test('HTML that is not closed stays as it is in a file with CRLF', () => {
    for (const start of ['<!-- todo', '<div>', 'text\n<div>']) {
        // The converter returns LF for every file.
        const file = `first\n\nsecond\n\n${start}\n\`\`\`js title="a"\n\tb\n\n\n\nc\n`;
        const windowsFile = file.replace(/\n/g, '\r\n');
        assert.equal(save(render(windowsFile), windowsFile), file);
        assert.equal(save(render(windowsFile).replace('>first<', '>first!<'), windowsFile), file.replace('first', 'first!'));
    }
});
