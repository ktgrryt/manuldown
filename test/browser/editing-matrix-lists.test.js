const test = require('node:test');
const { runEditingMatrix } = require('../helpers/editing-matrix');

test('edits at every kind of caret position keep the text, caret, and file intact: lists', { timeout: 240_000 }, t => runEditingMatrix(t, {
    bullets: '- one\n- two **b**\n  - nested\n  - nest2\n- three\n\nafter\n',
    numbers: '1. one\n2. two\n   1. in\n3. three\n',
    tasks: '- [ ] todo\n- [x] done **b**\n- [ ] \n',
}));
