// What a user does in an open editor, as real browser input.
const KEYS = {
    Enter: { virtualKey: 13, text: '\r', command: 'insertNewline' },
    Tab: { virtualKey: 9 },
    Escape: { virtualKey: 27 },
    Backspace: { virtualKey: 8, command: 'deleteBackward' },
    Delete: { virtualKey: 46, command: 'deleteForward' },
    ArrowDown: { virtualKey: 40, command: 'moveDown' },
    ArrowUp: { virtualKey: 38, command: 'moveUp' },
    ArrowLeft: { virtualKey: 37, command: 'moveLeft' },
    ArrowRight: { virtualKey: 39, command: 'moveRight' },
};
const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

function editorActions({ evaluate, waitFor, settle, select, save, connection, sessionId }) {
    // "Enter", or with modifiers "Shift+Tab" and "Meta+k".
    const press = async shortcut => {
        const names = shortcut.split('+');
        const key = names.pop();
        const modifiers = names.reduce((sum, name) => sum | MODIFIERS[name], 0);
        const { virtualKey, text, command } = KEYS[key] || { virtualKey: key.toUpperCase().charCodeAt(0) };
        const event = { key, code: KEYS[key] ? key : `Key${key.toUpperCase()}`, modifiers, windowsVirtualKeyCode: virtualKey };
        await connection.send('Input.dispatchKeyEvent', {
            ...event, type: text ? 'keyDown' : 'rawKeyDown',
            ...(text ? { text } : {}), ...(command && !modifiers ? { commands: [command] } : {}),
        }, sessionId);
        await connection.send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' }, sessionId);
        await settle();
    };
    const type = async text => {
        for (const character of text) {
            await connection.send('Input.dispatchKeyEvent', { type: 'keyDown', key: character, text: character }, sessionId);
            await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', key: character }, sessionId);
            await settle();
        }
    };
    // Shows each step as IME text and commits the last one.
    const compose = async (...steps) => {
        for (const text of steps) {
            await connection.send('Input.imeSetComposition',
                { text, selectionStart: text.length, selectionEnd: text.length }, sessionId);
            await settle();
        }
        await connection.send('Input.insertText', { text: steps.at(-1) }, sessionId);
        await settle();
        await evaluate('new Promise(resolve => setTimeout(resolve, 30))');
    };
    const mouse = async (type, { x, y }, buttons = 0) => {
        await connection.send('Input.dispatchMouseEvent',
            { type, x, y, buttons, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }, sessionId);
    };
    const center = element => evaluate(`(() => {
        const { left, top, width, height } = (${element}).getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
    })()`);
    const click = async element => {
        const point = await center(element);
        await mouse('mouseMoved', point);
        await mouse('mousePressed', point, 1);
        await mouse('mouseReleased', point);
        await settle();
    };
    const drag = async (element, { x, y }) => {
        const from = await center(element);
        await mouse('mouseMoved', from);
        await mouse('mousePressed', from, 1);
        for (const part of [0.5, 1]) {
            await mouse('mouseMoved', { x: from.x + x * part, y: from.y + y * part }, 1);
            await settle();
        }
        await mouse('mouseReleased', { x: from.x + x, y: from.y + y });
        await settle();
    };
    // Puts the caret at an offset from the start of the first text that contains it.
    const place = (text, offset = 0) => select(`(() => {
        const walker = document.createTreeWalker(document.getElementById('editor'), NodeFilter.SHOW_TEXT);
        for (let node; (node = walker.nextNode());) {
            const index = node.data.indexOf(${JSON.stringify(text)});
            if (index >= 0 && !node.parentElement.closest('.code-block-toolbar')) return [node, index + ${offset}];
        }
        throw new Error('Text not found: ' + ${JSON.stringify(text)});
    })()`);
    let snapshots = 0;
    // The editor HTML the extension host receives when the file is saved now.
    const savedHtml = async () => {
        const requestId = `snapshot-${++snapshots}`;
        await evaluate(`window.postMessage(${JSON.stringify({ type: 'prepareSyncSnapshot', reason: 'willSave', requestId })}, '*')`);
        const find = `hostMessages.find(message => message.type === 'syncSnapshot' && message.requestId === '${requestId}')`;
        await waitFor(`!!${find}`);
        return evaluate(`${find}.content`);
    };
    const savedMarkdown = async (original = '') => save(await savedHtml(), original);
    return { press, type, compose, click, drag, place, savedHtml, savedMarkdown };
}

module.exports = { editorActions };
