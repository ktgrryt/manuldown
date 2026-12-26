const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');

const TABLE = 'before\n\n| a | b |\n| --- | :-: |\n| c | d |\n| e | f |\n\nafter\n';
const COLUMN = index => `#editor table tr:first-child > :nth-child(${index}) > .md-table-col-handle`;
const ROW = index => `#editor table tbody tr:nth-child(${index}) .md-table-row-handle`;
const HEADER_ROW = '#editor table thead .md-table-row-handle';

async function openTable(t, source = TABLE) {
    const editor = await openEditor(t, source, { platform: 'Win32' });
    const actions = editorActions(editor);
    const mouse = (type, { x, y }, buttons = 0) => editor.connection.send('Input.dispatchMouseEvent', {
        type, x, y, buttons, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1,
    }, editor.sessionId);
    const pointAt = async (selector, parent = false) => editor.evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        const rect = (${parent} ? element.parentElement : element).getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    // As with a real pointer, the cell shows its handle first.
    const clickHandle = async selector => {
        await mouse('mouseMoved', await pointAt(selector, true));
        const point = await pointAt(selector);
        await mouse('mouseMoved', point);
        await mouse('mousePressed', point, 1);
        await mouse('mouseReleased', point);
        await editor.settle();
    };
    const clickButton = async label => {
        const point = await pointAt(`.md-table-structure-bar [aria-label="${label}"]`);
        await mouse('mouseMoved', point);
        await mouse('mousePressed', point, 1);
        await mouse('mouseReleased', point);
        await editor.settle();
    };
    // The visible controls, with "*" at the ones that are on.
    const controls = () => editor.evaluate(`[...document.querySelectorAll('.md-table-structure-bar button')]
        .filter(button => button.getClientRects().length)
        .map(button => (button.getAttribute('aria-label') || button.textContent) +
            ([button.getAttribute('aria-pressed'), button.getAttribute('aria-checked')].includes('true') ? '*' : ''))`);
    const focused = () => editor.evaluate(
        "document.activeElement.id || document.activeElement.getAttribute('aria-label') || document.activeElement.textContent");
    return { ...editor, ...actions, mouse, pointAt, clickHandle, clickButton, controls, focused };
}

test('a selected row or column shows the controls that apply to it', { timeout: 60_000 }, async t => {
    const { clickHandle, controls, press, pointAt, mouse, savedMarkdown, evaluate } = await openTable(t);
    assert.deepEqual(await controls(), []);
    for (const [handle, expected] of [
        [COLUMN(1), ['Align left', 'Align center', 'Align right', 'Header column']],
        // Without Escape in between: the handles stay in reach while a column is selected.
        [ROW(1), []],
        [COLUMN(2), ['Align left', 'Align center*', 'Align right']],
        [HEADER_ROW, ['Header row*']],
    ]) {
        await clickHandle(handle);
        assert.deepEqual(await controls(), expected, handle);
    }
    await press('Escape');
    assert.deepEqual(await controls(), []);

    // The bar is out of the way while a row or column is dragged.
    await mouse('mouseMoved', await pointAt(COLUMN(2), true));
    const point = await pointAt(COLUMN(2));
    await mouse('mouseMoved', point);
    await mouse('mousePressed', point, 1);
    assert.deepEqual(await controls(), []);
    await mouse('mouseReleased', point);
    assert.equal((await controls()).length, 3);
    assert.equal(await savedMarkdown(TABLE), TABLE);
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('the bar aligns a column and Backspace deletes rows and columns, with undo', { timeout: 60_000 }, async t => {
    const { reset, press, clickHandle, clickButton, controls, savedMarkdown, undo, evaluate } = await openTable(t);
    const divider = async () => (await savedMarkdown(TABLE)).split('\n')[3];
    await clickHandle(COLUMN(1));
    await clickButton('Align right');
    assert.match(await divider(), /^\| -+: \| :-+: \|$/);
    assert.ok((await controls()).includes('Align right*'), 'the bar stays open and shows the alignment');
    await clickButton('Align left');
    assert.match(await divider(), /^\| :-+ \| :-+: \|$/);
    await clickButton('Align left');
    assert.match(await divider(), /^\| -+ \| :-+: \|$/, 'the same button removes the alignment');
    for (let count = 0; count < 3; count++) await undo();
    assert.equal(await savedMarkdown(TABLE), TABLE);

    for (const [handle, key, expected] of [
        [ROW(1), 'Backspace', 'before\n\n| a | b |\n| --- | :-: |\n| e | f |\n\nafter\n'],
        [COLUMN(2), 'Backspace', 'before\n\n| a |\n| --- |\n| c |\n| e |\n\nafter\n'],
    ]) {
        await reset(TABLE);
        await clickHandle(handle);
        await press(key);
        assert.equal(await savedMarkdown(TABLE), expected);
        await undo();
        assert.equal(await savedMarkdown(TABLE), TABLE, `${handle}: undone`);
    }
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('the bar is above the handle, or below when there is no space above', { timeout: 60_000 }, async t => {
    const { clickHandle, evaluate } = await openTable(t);
    const place = handle => evaluate(`(() => {
        const bar = document.querySelector('.md-table-structure-bar').getBoundingClientRect();
        const handle = document.querySelector(${JSON.stringify(handle)}).getBoundingClientRect();
        const editor = document.getElementById('editor').getBoundingClientRect();
        return bar.top < editor.top || bar.bottom > innerHeight ? 'outside'
            : bar.bottom <= handle.top ? 'above' : bar.top < handle.bottom ? 'over'
            : bar.top - handle.bottom < 12 ? 'below' : 'far below';
    })()`);
    for (const handle of [COLUMN(1), COLUMN(2), HEADER_ROW]) {
        await clickHandle(handle);
        assert.equal(await place(handle), 'above', handle);
    }
    // Scroll the table to the top edge of the editor.
    await evaluate(`(() => {
        const editor = document.getElementById('editor');
        const filler = document.createElement('p');
        filler.style.height = '3000px';
        editor.appendChild(filler);
        editor.scrollTop += editor.querySelector('table').getBoundingClientRect().top - editor.getBoundingClientRect().top - 12;
    })()`);
    await clickHandle(COLUMN(2));
    assert.equal(await place(COLUMN(2)), 'below');
});

test('the bar works with the keyboard', { timeout: 60_000 }, async t => {
    const { reset, place, press, type, controls, focused, savedMarkdown, evaluate } = await openTable(t);
    await place('c', 1);
    await press('Control+Alt+ArrowDown');
    assert.equal((await controls()).length, 4);
    await press('Tab');
    assert.equal(await focused(), 'Align left');
    await press('ArrowRight');
    await press('ArrowRight');
    assert.equal(await focused(), 'Align right');
    await press('Enter');
    assert.match((await savedMarkdown(TABLE)).split('\n')[3], /^\| -+: \| :-+: \|$/);
    assert.equal(await focused(), 'Align right');
    for (let count = 0; count < 3; count++) await press('ArrowLeft');
    assert.equal(await focused(), 'Header column', 'the arrow keys go around');
    await press('Tab');
    assert.equal(await focused(), 'editor');
    assert.equal((await controls()).length, 4, 'the column stays selected');
    await press('Tab');
    await press('Escape');
    assert.equal(await focused(), 'editor');
    assert.deepEqual(await controls(), []);

    await reset(TABLE);
    await place('c', 1);
    await press('Control+Alt+ArrowRight');
    assert.deepEqual(await controls(), []);
    await press('Backspace');
    assert.equal(await savedMarkdown(TABLE), 'before\n\n| a | b |\n| --- | :-: |\n| e | f |\n\nafter\n');
    assert.equal(await focused(), 'editor');

    // Without a bar, Tab goes to a cell.
    await reset(TABLE);
    await place('c', 1);
    await press('Control+Alt+ArrowRight');
    await press('Tab');
    assert.equal(await focused(), 'editor');
    await type('Q');
    assert.match(await savedMarkdown(TABLE), /Q/);
    assert.deepEqual(await evaluate('editorErrors'), []);
});
