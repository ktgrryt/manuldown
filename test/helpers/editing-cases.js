const assert = require('node:assert/strict');
const { openEditor } = require('./browser-editor');
const { editorActions } = require('./editor-actions');

/**
 * Runs one table of edits in a real editor. Each case is
 *
 *     [Markdown, caret or selection, steps, Markdown after the steps]
 *
 * A caret is `[text, offset]`, and a selection is two of them. A step is a key
 * ("Shift+Enter"), "type:…", "ime:…" (committed Japanese input), "paste:…",
 * "button:…" (toolbar), "undo", or "redo". Typing "^" last shows where the
 * caret is. Every result has to read back the same, and Undo has to lead back
 * to the original file.
 */
async function runEditingCases(t, cases) {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const actions = editorActions(editor);
    const { place, selectRange, press, undo, redo, savedMarkdown } = actions;
    const inputs = {
        type: actions.type, ime: text => actions.compose('k', 'か', text), paste: actions.paste, button: actions.command,
    };
    for (const [source, position, steps, expected] of cases) {
        const label = `${JSON.stringify(source)} ${JSON.stringify(position)} ${steps.join(', ')}`;
        await editor.reset(source);
        if (Array.isArray(position[0])) await selectRange(...position);
        else await place(...position);
        for (const step of steps) {
            const [, kind, text] = step.match(/^(type|ime|paste|button):([\s\S]*)$/) || [];
            if (kind) await inputs[kind](text);
            else if (step === 'undo') await undo();
            else if (step === 'redo') await redo();
            else await press(step);
        }
        const markdown = await savedMarkdown(source);
        assert.equal(markdown, expected, label);
        assert.equal(editor.save(editor.render(markdown), markdown), markdown, `${label}: reopened`);
        for (let count = 0; count < 12 && await savedMarkdown(source) !== source; count++) await undo();
        assert.equal(await savedMarkdown(source), source, `${label}: undone`);
        assert.deepEqual(await editor.evaluate('editorErrors.splice(0)'), [], label);
    }
}

module.exports = { runEditingCases };
