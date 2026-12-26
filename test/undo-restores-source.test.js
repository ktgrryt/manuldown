const assert = require('node:assert/strict');
const test = require('node:test');
const { render, save } = require('./helpers/markdown-conversion');

// Undo gives the display of an earlier version of the file. It is written the way it was then,
// and not in the converter's own style: the file it is compared with no longer has that text.
const SOURCES = {
    'a quotation with an empty line': 'intro\n\n> one\n>\n> two\n\noutro\n',
    'two lists': '- one\n- two\n\n- three\n- four\n',
    'two numbered lists': '1. one\n2. two\n\n1. three\n2. four\n',
    'a note in a quotation': '> one\n>\n> [^1]: note\n\nafter[^1]\n',
    'a link definition in a quotation': '> one [x][r]\n>\n> [r]: https://example.com/\n\nafter [b][r]\n',
    'other spellings': 'Title\n===\n\n* one\n* two\n\n~~~js\nx\n~~~\n\n__b__ and _i_\n\n| a | b |\n|---|:-:|\n| c | d |\n',
};

for (const [name, source] of Object.entries(SOURCES)) {
    test(`undoing an edit of the whole file writes it as it was: ${name}`, () => {
        const edited = save('<p>new</p>', source);
        assert.equal(edited, 'new\n');
        const typed = save('<p>newer</p>', edited);
        assert.equal(save(render(source), typed), source);
        // And Redo.
        assert.equal(save('<p>newer</p>', source), typed);
    });
}

test('what was changed outside the editor in the meantime is not undone', () => {
    const edited = save('<h1>Title</h1><p>new</p>', 'Title\n===\n\none\n');
    assert.equal(edited, 'Title\n===\n\nnew\n');
    // The heading is written in another way by something else, with the same display.
    assert.equal(save('<h1>Title</h1><p>one</p>', '# Title\n\nnew\n'), '# Title\n\none\n');
});

test('an earlier version of another display is not used', () => {
    const edited = save('<p>new</p>', '~~~js\nx\n~~~\n');
    assert.equal(save(render('~~~js\ny\n~~~\n'), edited), '```js\ny\n```\n');
});

test('only the last versions are kept', () => {
    const source = '~~~js\nx\n~~~\n';
    let file = save('<p>0</p>', source);
    for (let count = 1; count < 300; count++) file = save(`<p>${count}</p>`, file);
    assert.equal(save(render(source), file), '```js\nx\n```\n');
});
