const test = require('node:test');
const { runEditingMatrix } = require('../helpers/editing-matrix');

test('edits at every kind of caret position keep the text, caret, and file intact: tables, math, footnotes, and images', { timeout: 240_000 }, t => runEditingMatrix(t, {
    table: 'before\n\n| a | b |\n| --- | --- |\n| c **d** | e |\n\nafter\n',
    math: 'inline $x^2$ text\n\n$$\ny = 1\n$$\n\nafter\n',
    footnote: 'Text[^1] more\n\nend\n\n[^1]: note body\n',
    image: 'before ![a](https://x.y/z.png) after\n\nend\n',
}, [
    { document: 'table', plan: 'Backspace', before: /e\n$/, after: /^after/, reason: 'Backspace below a table selects the table edge' },
    { document: 'math', plan: 'Delete', before: /text$/, after: /^\ny = 1/, reason: 'Delete before a math block removes the whole block' },
    { document: 'math', plan: 'ArrowRight', before: /text$/, after: /^\ny = 1/, reason: 'ArrowRight moves through the buttons of a math block' },
    { document: 'footnote', plan: 'Backspace', before: /Text\ufffc$/, after: /^ more/, reason: 'Deleting the last reference deletes its footnote' },
    { document: 'footnote', plan: 'Delete', before: /Text$/, after: /^\ufffc more/, reason: 'Deleting the last reference deletes its footnote' },
]));
