const assert = require('node:assert/strict');
const test = require('node:test');
const { render, save } = require('./helpers/markdown-conversion');

const files = [
    '10. edit\n\n    [y]: /b\n', '- a\n  - edit\n\n    [y]: /b "t"\n', '- a\n  - edit\n\n    [^1]: note\n', '1. a\n   1. b\n      - edit\n\n        [y]: </b>\n        [z]: /c\n',
    '> edit\n>\n> [y]: /b\n', '> [y]: /b\n>\n> edit\n', '> [y]: /b\n> edit\n', '- > edit\n  >\n  > [y]: /b\n  >   "t"\n', '> - edit\n>\n>   [y]: /b\n',
    '10. edit\n\n    [y]: /b\n    text\n', '10. edit\n\n    [y]: /b\n11. text\n', '1. edit\n\n   [y]: /b\n',
];

test('a definition in a list or a quotation is shown once, and the file stays as it is', () => {
    for (const block of [...files, '- - [y]: /b\n  - edit\n']) {
        const file = `${block}\nlast [y]\n`;
        const html = render(file);
        assert.equal(html.match(/<pre[^>]*data-mdw-opaque-kind="reference-definition"/g)?.length, 1, `${file}\n${html}`);
        assert.doesNotMatch(html, /MDW_/);
        if (block.includes('[y]')) {
            assert.match(html, /last <a href="\/b"/);
        }
        assert.equal(save(html, file), file);
        assert.equal(save(html.replace('>last', '>last!'), file), file.replace('last', 'last!'));
        assert.equal(save(html.replace(/\bedit\b/, 'edit!'), file), file.replace('edit', 'edit!'));
    }
});

test('a definition in a list or a quotation is not lost when the list or the quotation changes', () => {
    const changes = {
        bold: html => html.replace(/\bedit\b/, '<strong>edit</strong>'),
        'new item': html => html.replace(/<li[^>]*>(?=\s*(?:<p>)?edit)/, '<li>new</li>$&'),
        'new paragraph': html => html.replace(/<p>edit<\/p>/, '$&<p>new</p>'),
    };
    for (const block of files) {
        const file = `${block}\nlast [y]\n`;
        for (const [name, change] of Object.entries(changes)) {
            const saved = save(change(render(file)), file);
            for (const [definition] of block.matchAll(/\[(?:y|z|\^1)\]: \S+/g)) {
                assert.equal(saved.split(definition).length, 2, `${name}\n${file}\n${saved}`);
            }
            assert.match(render(saved), block.includes('[y]') ? /last <a href="\/b"/ : /last/, `${name}\n${file}\n${saved}`);
        }
    }
});
