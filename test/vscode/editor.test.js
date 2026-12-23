// Runs in the installed VS Code (npm run test:vscode); a window opens for a few seconds.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { openInVsCode } = require('../helpers/vscode-app');

const text = "document.getElementById('editor').innerText";

test('typing, IME input, saving, and undo work in VS Code', { timeout: 120_000 }, async t => {
    const { place, type, compose, press, primary, saveFile, evaluate, waitFor } = await openInVsCode(t, 'one two\n\naa~~b~~cc\n\nm $x$\n');
    await place('one', 3);
    await type('Q');
    await compose('k', 'か', '感');
    await type('Z');
    assert.equal(await saveFile('oneQ感Z two\n\naa~~b~~cc\n\nm $x$\n'), 'oneQ感Z two\n\naa~~b~~cc\n\nm $x$\n');

    // IME text after an emptied strikethrough is plain.
    await place('b', 1);
    await press('Backspace');
    await compose('k', 'か');
    assert.equal(await saveFile('oneQ感Z two\n\naaかcc\n\nm $x$\n'), 'oneQ感Z two\n\naaかcc\n\nm $x$\n');

    // So is IME text right after math.
    await place('m ', 2);
    for (let count = 0; count < 2; count++) await press('ArrowRight');
    await compose('k', 'か');
    assert.equal(await saveFile('oneQ感Z two\n\naaかcc\n\nm $x$か\n'), 'oneQ感Z two\n\naaかcc\n\nm $x$か\n');

    for (let count = 0; count < 20 && !(await evaluate(text)).startsWith('one two'); count++) await press(`${primary}+z`);
    await waitFor(`${text}.startsWith('one two')`);
    assert.equal(await saveFile('one two\n\naa~~b~~cc\n\nm $x$\n'), 'one two\n\naa~~b~~cc\n\nm $x$\n');
});

test('a change made outside VS Code appears and keeps the caret on its text', { timeout: 120_000 }, async t => {
    const { file, place, type, saveFile, waitFor } = await openInVsCode(t, 'first\n\nsecond\n');
    await place('second', 3);
    fs.writeFileSync(file, 'new line\n\nfirst\n\nsecond\n');
    await waitFor(`${text}.includes('new line')`);
    await type('Q');
    const expected = 'new line\n\nfirst\n\nsecQond\n';
    assert.equal(await saveFile(expected), expected);
});

test('empty tasks and line breaks in table cells are the same after closing and reopening the file', { timeout: 120_000 }, async t => {
    const { place, press, type, saveFile, reopen, evaluate } = await openInVsCode(t, '| a | b |\n| --- | --- |\n| c | d |\n\n- [ ] task\n');
    await place('task', 4);
    await press('Enter');
    await place('c', 1);
    await press('Enter');
    await type('Q');
    const expected = '| a | b |\n| --- | --- |\n| c<br>Q | d |\n\n- [ ] task\n- [ ]\n';
    assert.equal(await saveFile(expected), expected);
    await reopen();
    assert.equal(await evaluate("document.querySelectorAll('#editor li input[type=checkbox]').length"), 2);
    assert.deepEqual(await evaluate("document.querySelector('#editor td').innerText.trim().split('\\n')"), ['c', 'Q']);
});
