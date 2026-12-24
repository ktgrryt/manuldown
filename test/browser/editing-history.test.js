const test = require('node:test');
const { runEditingCases } = require('../helpers/editing-cases');

test('the caret after Undo and Redo', { timeout: 120_000 }, t => runEditingCases(t, [
    ['one\n\ntwo\n', ['one', 3], ['Enter', 'undo', 'type:^'], 'one^\n\ntwo\n'],
    ['- one\n- two\n', ['one', 3], ['Enter', 'undo', 'redo', 'type:^'], '- one\n- ^\n- two\n'],
    ['- one\n- two\n', ['two', 0], ['Tab', 'undo', 'redo', 'type:^'], '- one\n  - ^two\n'],
    ['- [ ] one  \n  two\n', ['one', 3], ['Enter', 'undo', 'redo', 'type:^'], '- [ ] one\n- [ ] ^  \n  two\n'],
    ['one **two** three\n', [['two', 0], ['two', 3]], ['Backspace', 'undo', 'type:^'], 'one **^** three\n'],
    ['one\n\ntwo\n', ['two', 0], ['Backspace', 'undo', 'type:^'], 'one\n\n^two\n'],
    ['```js\none\ntwo\n```\n', ['one', 3], ['Enter', 'type:x', 'undo', 'undo', 'redo', 'type:^'], '```js\none\n^\ntwo\n```\n'],
    ['one\n', ['one', 3], ['button:codeblock', 'undo', 'type:^'], 'one^\n'],
    ['one ![](p.png) two\n', ['one ', 4], ['Delete', 'undo', 'type:^'], 'one^ ![](p.png) two\n'],
    ['one ![](p.png) two\n', ['one ', 4], ['Delete', 'undo', 'redo', 'type:^'], 'one ^two\n'],
    ['one\n\ntwo\n\nthree\n', [['one', 1], ['three', 2]], ['paste:x', 'undo', 'redo', 'type:^'], 'ox^ree\n'],
]));
