const assert = require('node:assert/strict');
const test = require('node:test');
const domino = require('@mixmark-io/domino');

// Counts the HTML documents that a save parses. The modules keep the function
// they find when they are loaded.
let parsed = 0;
const { createWindow } = domino;
domino.createWindow = (...args) => {
    parsed++;
    return createWindow(...args);
};
const { render, save } = require('./helpers/markdown-conversion');

const file = blocks => Array.from({ length: blocks }, (_, index) =>
    `Text ${index} with **bold ${index}** and \`code ${index}\`.`).join('\n\n') + '\n';

function parsedBySecondEdit(blocks) {
    const source = file(blocks);
    const first = save(render(source).replace('Text 5 ', 'Text 5a '), source);
    assert.equal(first, source.replace('Text 5 ', 'Text 5a '));
    const html = render(first).replace('Text 5a ', 'Text 5ab ');
    parsed = 0;
    assert.equal(save(html, first), source.replace('Text 5 ', 'Text 5ab '));
    return parsed;
}

test('an edit does not read the unchanged blocks of the file again', () => {
    assert.equal(parsedBySecondEdit(200), parsedBySecondEdit(20));
});

test('blocks that were changed and changed back are still found', () => {
    const source = file(12);
    const edited = save(render(source).replace('Text 5 ', 'Other '), source);
    assert.equal(edited, source.replace('Text 5 ', 'Other '));
    assert.equal(save(render(edited).replace('Other ', 'Text 5 '), edited), source);
    const other = '# Head\n\n* one\n+ two\n';
    assert.equal(save(render(other).replace('one', 'one!'), other), other.replace('one', 'one!'));
    assert.equal(save(render(source).replace('Text 7 ', 'Last '), source), source.replace('Text 7 ', 'Last '));
});
