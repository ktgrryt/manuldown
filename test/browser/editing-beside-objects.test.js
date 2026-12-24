const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');

// Editing the word next to an object changes one place in the file and nothing
// else, so the expected file is the original with that one change.
const LINES = {
    formula: 'Aa $x$ Ab',
    image: 'Aa ![](p.png) Ab',
    'linked image': 'Aa [![](p.png)](u) Ab',
    footnote: 'Aa[^1] Ab',
    formatting: 'Aa **b** Ab',
    'line break': 'Aa  \n\tAb',
};
const BLOCKS = {
    paragraph: line => line.replace('\t', ''),
    heading: line => (line.includes('\n') ? null : `## ${line}`),
    'list item': line => `- ${line.replace('\t', '  ')}\n- end`,
    task: line => `- [ ] ${line.replace('\t', '  ')}\n- [x] end`,
    quotation: line => `> ${line.replace('\t', '> ')}`,
    callout: line => `> [!NOTE]\n> ${line.replace('\t', '> ')}`,
    'table cell': line => (line.includes('\n') ? null : `| a | b |\n| - | - |\n| ${line} | c |`),
};
// The word and offset of the caret, how many characters go before and after it, and the new text.
const EDITS = [
    ['Aa', 2, 0, 0, 'x'], ['Aa', 2, 0, 0, '感'], ['Aa', 2, 1, 0, ''], ['Aa', 1, 0, 1, ''],
    ['Ab', 0, 0, 0, 'x'], ['Ab', 0, 0, 0, '感'], ['Ab', 0, 0, 1, ''], ['Ab', 1, 1, 0, ''],
];

for (const [block, wrap] of Object.entries(BLOCKS)) {
    test(`editing a word next to an object changes only that word: ${block}`, { timeout: 120_000 }, async t => {
        const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
        const { place, press, type, compose, savedMarkdown, undo } = editorActions(editor);
        for (const [object, line] of Object.entries(LINES)) {
            const text = wrap(line);
            if (!text) continue;
            const source = `${text}\n${object === 'footnote' ? '\n[^1]: note\n' : ''}`;
            for (const [word, offset, before, after, input] of EDITS) {
                const label = `${object}: ${JSON.stringify([word, offset, before, after, input])}`;
                await editor.reset(source);
                await place(word, offset);
                if (before) await press('Backspace');
                if (after) await press('Delete');
                if (input === 'x') await type(input);
                else if (input) await compose('k', 'か', input);
                // Shows where the caret is now.
                await type('^');
                const index = source.indexOf(word) + offset;
                assert.equal(await savedMarkdown(source),
                    `${source.slice(0, index - before)}${input}^${source.slice(index + after)}`, label);
                for (let count = 0; count < 3 && await savedMarkdown(source) !== source; count++) await undo();
                assert.equal(await savedMarkdown(source), source, `${label}: undone`);
            }
        }
        assert.deepEqual(await editor.evaluate('editorErrors'), []);
    });
}
