const test = require('node:test');
const { runEditingMatrix } = require('../helpers/editing-matrix');

test('edits at every kind of caret position keep the text, caret, and file intact: code, quotes, callouts, and rules', { timeout: 240_000 }, t => runEditingMatrix(t, {
    code: 'before\n\n```js\nconst a = "x";\nfunction f() { return a; }\n\n// c\n```\n\nafter\n',
    quote: '> quote one\n>\n> quote two\n\nafter\n',
    callout: '> [!NOTE]\n> callout body\n> second line\n\nafter\n',
    rule: 'a\n\n---\n\nb\n',
}));
