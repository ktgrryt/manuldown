const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');

const TABLE = '| a | b |\n| :-- | --: |\n| c | d |\n| e | f |\n\nafter\n';
const table = (header, ...rows) => `${header}\n\nafter\n`.replace('\n\nafter', `${rows.map(row => `\n${row}`).join('')}\n\nafter`);
const HEADER = '| a | b |\n| :-- | --: |';

async function openTable(t) {
    const editor = await openEditor(t, TABLE, { platform: 'MacIntel' });
    const actions = editorActions(editor);
    const message = async value => {
        await editor.evaluate(`window.postMessage(${JSON.stringify(value)}, '*')`);
        await editor.settle();
        await editor.settle();
    };
    return { ...editor, ...actions, message };
}

// Each case ends by typing "Q", so the expected file also shows where the caret is.
test('row and column commands change the file, its alignment, and the caret together', { timeout: 60_000 }, async t => {
    const { reset, place, type, message, savedMarkdown, evaluate } = await openTable(t);
    for (const [command, cell, expected] of [
        ['insertRowAbove', 'c', table(HEADER, '| Q |  |', '| c | d |', '| e | f |')],
        ['insertRowBelow', 'c', table(HEADER, '| c | d |', '| Q |  |', '| e | f |')],
        ['insertColumnLeft', 'c', table('|  | a | b |\n| --- | :-- | --: |', '| Q | c | d |', '|  | e | f |')],
        ['insertColumnRight', 'c', table('| a |  | b |\n| :-- | --- | --: |', '| c | Q | d |', '| e |  | f |')],
        ['deleteRow', 'c', table(HEADER, '| Qe | f |')],
        ['deleteColumn', 'c', table('| b |\n| --: |', '| Qd |', '| f |')],
        ['deleteRow', 'a', table('| Qc | d |\n| :-- | --: |', '| e | f |')],
    ]) {
        await reset(TABLE);
        await place(cell, command === 'deleteRow' || command === 'deleteColumn' ? 0 : 1);
        await message({ type: 'tableCommand', command });
        const label = `${command} at ${cell}`;
        await type('Q');
        assert.equal(await savedMarkdown(TABLE), expected, label);
        for (let count = 0; count < 2; count++) await message({ type: 'historyCommand', direction: 'undo' });
        assert.equal(await savedMarkdown(TABLE), TABLE, `${label}: undone`);
    }
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('Tab, Shift+Tab, and the arrow keys move between cells', { timeout: 60_000 }, async t => {
    const { reset, place, press, type, savedMarkdown, evaluate } = await openTable(t);
    for (const [key, cell, offset, expected] of [
        ['Tab', 'c', 1, table(HEADER, '| c | Qd |', '| e | f |')],
        ['Tab', 'd', 1, table(HEADER, '| c | d |', '| Qe | f |')],
        ['Shift+Tab', 'c', 0, table('| a | bQ |\n| :-- | --: |', '| c | d |', '| e | f |')],
        ['ArrowDown', 'c', 1, table(HEADER, '| c | d |', '| eQ | f |')],
        ['ArrowUp', 'c', 1, table('| aQ | b |\n| :-- | --: |', '| c | d |', '| e | f |')],
        ['ArrowRight', 'c', 1, table(HEADER, '| c | Qd |', '| e | f |')],
        ['ArrowLeft', 'd', 0, table(HEADER, '| cQ | d |', '| e | f |')],
    ]) {
        await reset(TABLE);
        await place(cell, offset);
        await press(key);
        await type('Q');
        assert.equal(await savedMarkdown(TABLE), expected, `${key} from ${cell}`);
    }
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('text, IME input, and line breaks in a cell are the same after reopening', { timeout: 60_000 }, async t => {
    const { reset, place, press, type, compose, savedMarkdown, evaluate } = await openTable(t);
    const lines = () => evaluate("[...document.querySelectorAll('#editor td')][0].innerText.trim().split('\\n')");
    for (const [name, edit, cell, expectedLines] of [
        ['a pipe', () => type('|Q'), 'c\\|Q', ['c|Q']],
        ['IME', () => compose('k', 'か', '感'), 'c感', ['c感']],
        ['Enter', async () => { await press('Enter'); await type('Q'); }, 'c<br>Q', ['c', 'Q']],
        ['Shift+Enter', async () => { await press('Shift+Enter'); await type('Q'); }, 'c<br>Q', ['c', 'Q']],
    ]) {
        await reset(TABLE);
        await place('c', 1);
        await edit();
        const markdown = await savedMarkdown(TABLE);
        assert.equal(markdown, table(HEADER, `| ${cell} | d |`, '| e | f |'), name);
        await reset(markdown);
        assert.deepEqual(await lines(), expectedLines, `${name}: reopened`);
    }
    // The reopened line break can be edited like a new one.
    await place('Q', 0);
    await press('Backspace');
    assert.equal(await savedMarkdown(), '| a | b |\n| :-- | --: |\n| cQ | d |\n| e | f |\n\nafter\n');
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('/table inserts a table and puts the caret in its first cell', { timeout: 60_000 }, async t => {
    const { reset, place, press, type, savedMarkdown, evaluate } = await openTable(t);
    await reset('para\n');
    await place('para', 4);
    await press('Enter');
    await type('/table');
    await press('Enter');
    await type('Q');
    assert.equal(await savedMarkdown('para\n'), 'para\n\n| Q |  |\n| --- | --- |\n|  |  |\n');
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('columns are aligned as the file says, also in rows and columns that are added', { timeout: 60_000 }, async t => {
    const { reset, place, message, evaluate } = await openTable(t);
    const alignments = () => evaluate(`Array.from(document.querySelectorAll('#editor table tr'), row =>
        Array.from(row.cells, cell => getComputedStyle(cell).textAlign).join(' '))`);
    await reset('| a | b | c | d |\n| --- | :-- | :-: | --: |\n| e | f | g | h |\n');
    const row = 'left left center right';
    assert.deepEqual(await alignments(), [row, row]);
    await place('e', 1);
    await message({ type: 'tableCommand', command: 'insertRowBelow' });
    assert.deepEqual(await alignments(), [row, row, row]);
    await place('g', 1);
    await message({ type: 'tableCommand', command: 'insertColumnRight' });
    const wider = 'left left center left right';
    assert.deepEqual(await alignments(), [wider, wider, wider]);
});

test('clicking a hover insert line focuses the editor so typing and undo work immediately', { timeout: 60_000 }, async t => {
    const { reset, type, message, savedMarkdown, evaluate, connection, sessionId, settle } = await openTable(t);
    const mouse = (type, { x, y }, buttons = 0) => connection.send('Input.dispatchMouseEvent', {
        type, x, y, buttons, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1,
    }, sessionId);
    const focusOutsideEditor = () => evaluate(`(() => {
        const button = document.querySelector('.toolbar-btn[data-command="bold"]');
        button.focus();
        return document.activeElement === button;
    })()`);

    // Add a column while focus is on a control outside #editor.
    await reset(TABLE);
    assert.equal(await focusOutsideEditor(), true);
    const colBoundary = await evaluate(`(() => {
        const cell = document.querySelector('#editor table thead th:first-child');
        const rect = cell.getBoundingClientRect();
        return { x: rect.right - 1, y: rect.top + rect.height / 2 };
    })()`);
    await mouse('mouseMoved', colBoundary);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.md-table-insert-line.vertical')).display"), 'block');
    await mouse('mousePressed', colBoundary, 1);
    await mouse('mouseReleased', colBoundary);
    await settle();
    assert.equal(await evaluate('document.activeElement?.id'), 'editor', 'column insert should focus the editor');
    await type('Q');
    assert.equal(
        await savedMarkdown(TABLE),
        table('| a | Q | b |\n| :-- | --- | --: |', '| c |  | d |', '| e |  | f |')
    );
    await message({ type: 'historyCommand', direction: 'undo' });
    await message({ type: 'historyCommand', direction: 'undo' });
    assert.equal(await savedMarkdown(TABLE), TABLE, 'hover-inserted column undone');

    // Add a row while focus is on a control outside #editor.
    await reset(TABLE);
    assert.equal(await focusOutsideEditor(), true);
    const rowBoundary = await evaluate(`(() => {
        const cell = document.querySelector('#editor table tbody tr:first-child td:first-child');
        const rect = cell.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.bottom - 1 };
    })()`);
    await mouse('mouseMoved', rowBoundary);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.md-table-insert-line.horizontal')).display"), 'block');
    await mouse('mousePressed', rowBoundary, 1);
    await mouse('mouseReleased', rowBoundary);
    await settle();
    assert.equal(await evaluate('document.activeElement?.id'), 'editor', 'row insert should focus the editor');
    await type('Q');
    assert.equal(
        await savedMarkdown(TABLE),
        table(HEADER, '| c | d |', '| Q |  |', '| e | f |')
    );
    await message({ type: 'historyCommand', direction: 'undo' });
    await message({ type: 'historyCommand', direction: 'undo' });
    assert.equal(await savedMarkdown(TABLE), TABLE, 'hover-inserted row undone');
    assert.deepEqual(await evaluate('editorErrors'), []);
});

