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
// What macOS makes of a shortcut. The browser does not know these by itself,
// except for those with Alt, which it only knows on a Mac.
const SHORTCUTS = {
    'Alt+Backspace': 'deleteWordBackward', 'Alt+Delete': 'deleteWordForward',
    'Meta+Backspace': 'deleteToBeginningOfLine', 'Meta+Delete': 'deleteToEndOfLine',
    'Meta+ArrowLeft': 'moveToBeginningOfLine', 'Meta+ArrowRight': 'moveToEndOfLine',
    'Meta+Shift+ArrowLeft': 'moveToBeginningOfLineAndModifySelection',
    'Meta+Shift+ArrowRight': 'moveToEndOfLineAndModifySelection',
    'Shift+Backspace': 'deleteBackward', 'Shift+Delete': 'deleteForward',
    'Control+h': 'deleteBackward', 'Control+d': 'deleteForward', 'Control+t': 'transpose',
};

function editorActions({ evaluate, waitFor, settle, select, save, connection, sessionId }) {
    // "Enter", or with modifiers "Shift+Tab" and "Meta+k".
    const press = async shortcut => {
        const names = shortcut.split('+');
        const key = names.pop();
        const modifiers = names.reduce((sum, name) => sum | MODIFIERS[name], 0);
        const { virtualKey, text, command: plainCommand } = KEYS[key] || { virtualKey: key.toUpperCase().charCodeAt(0) };
        const command = modifiers ? SHORTCUTS[shortcut] : plainCommand;
        const event = { key, code: KEYS[key] ? key : `Key${key.toUpperCase()}`, modifiers, windowsVirtualKeyCode: virtualKey };
        await connection.send('Input.dispatchKeyEvent', {
            ...event, type: text ? 'keyDown' : 'rawKeyDown',
            ...(text ? { text } : {}), ...(command ? { commands: [command] } : {}),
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
    const mouse = async (type, { x, y }, buttons = 0, clickCount = 1) => {
        await connection.send('Input.dispatchMouseEvent',
            { type, x, y, buttons, button: type === 'mouseMoved' ? 'none' : 'left', clickCount }, sessionId);
    };
    const center = element => evaluate(`(() => {
        const { left, top, width, height } = (${element}).getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
    })()`);
    // Three clicks select the whole paragraph.
    const click = async (element, clicks = 1) => {
        const point = await center(element);
        await mouse('mouseMoved', point);
        for (let count = 1; count <= clicks; count++) {
            await mouse('mousePressed', point, 1, count);
            await mouse('mouseReleased', point, 0, count);
        }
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
    const find = `(text, offset) => {
        const walker = document.createTreeWalker(document.getElementById('editor'), NodeFilter.SHOW_TEXT);
        for (let node; (node = walker.nextNode());) {
            const index = node.data.indexOf(text);
            if (index >= 0 && !node.parentElement.closest('.code-block-toolbar')) return [node, index + offset];
        }
        throw new Error('Text not found: ' + text);
    }`;
    // Puts the caret at an offset from the start of the first text that contains it.
    const place = (text, offset = 0) => select(`(${find})(${JSON.stringify(text)}, ${offset})`);
    // Selects from one such position to another.
    const selectRange = async ([start, startOffset], [end, endOffset]) => {
        await evaluate(`(() => {
            const find = ${find};
            document.getElementById('editor').focus();
            getSelection().setBaseAndExtent(...find(${JSON.stringify(start)}, ${startOffset}), ...find(${JSON.stringify(end)}, ${endOffset}));
        })()`);
        await settle();
    };
    // Lets the editor finish what it does in timers after an edit.
    const finish = async () => {
        await settle();
        await evaluate('new Promise(resolve => setTimeout(resolve, 40))');
    };
    const paste = async (text, html = '') => {
        await evaluate(`(() => {
            const data = new DataTransfer();
            data.setData('text/plain', ${JSON.stringify(text)});
            if (${JSON.stringify(html)}) data.setData('text/html', ${JSON.stringify(html)});
            const node = getSelection().anchorNode;
            (node.nodeType === 1 ? node : node.parentElement).dispatchEvent(
                new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        })()`);
        await finish();
    };
    const history = async direction => {
        await evaluate(`window.postMessage({ type: 'historyCommand', direction: '${direction}' }, '*')`);
        await finish();
    };
    // Presses a toolbar button, such as "bold".
    const command = async name => {
        await evaluate(`(() => {
            const button = document.querySelector('.toolbar [data-command="${name}"]');
            button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            button.click();
        })()`);
        await finish();
    };
    let snapshots = 0;
    // The editor HTML the extension host receives when the file is saved now.
    const savedHtml = async () => {
        const requestId = `snapshot-${++snapshots}`;
        await evaluate(`window.postMessage(${JSON.stringify({ type: 'prepareSyncSnapshot', reason: 'willSave', requestId })}, '*')`);
        const snapshot = `hostMessages.find(message => message.type === 'syncSnapshot' && message.requestId === '${requestId}')`;
        await waitFor(`!!${snapshot}`);
        return evaluate(`${snapshot}.content`);
    };
    const savedMarkdown = async (original = '') => save(await savedHtml(), original);
    return {
        press, type, compose, click, drag, place, selectRange, paste, command,
        undo: () => history('undo'), redo: () => history('redo'), savedHtml, savedMarkdown,
    };
}

module.exports = { editorActions };
