const assert = require('node:assert/strict');
const test = require('node:test');
const { openEditor } = require('../helpers/browser-editor');
const { editorActions } = require('../helpers/editor-actions');

const LINKED = 'go [site](https://a.b) and word\n\nend\n';
const input = "document.querySelector('.link-popover-input')";

async function openLinks(t) {
    const editor = await openEditor(t, LINKED, { platform: 'MacIntel' });
    const actions = editorActions(editor);
    const isOpen = () => editor.evaluate("!!document.querySelector('.link-popover')?.getClientRects().length");
    const openPopover = async () => {
        await editor.reset(LINKED);
        await actions.click("document.querySelector('#editor a')");
        assert.equal(await isOpen(), true);
        await editor.evaluate(`${input}.select()`);
    };
    return { ...editor, ...actions, isOpen, openPopover };
}

test('the link popover edits, removes, and opens a link', { timeout: 60_000 }, async t => {
    const { evaluate, openPopover, isOpen, click, press, type, place, reset, savedMarkdown } = await openLinks(t);

    await openPopover();
    assert.equal(await evaluate(`${input}.value`), 'https://a.b');
    await type('https://c.d/e');
    await press('Enter');
    assert.equal(await isOpen(), false);
    assert.equal(await savedMarkdown(LINKED), 'go [site](https://c.d/e) and word\n\nend\n');

    await openPopover();
    await type('javascript:alert(1)');
    await press('Enter');
    assert.equal(await savedMarkdown(LINKED), LINKED, 'an unsafe address is not used');

    await openPopover();
    await click("document.querySelector('.link-popover [data-action=unlink]')");
    assert.equal(await isOpen(), false);
    assert.equal(await savedMarkdown(LINKED), 'go site and word\n\nend\n');

    await openPopover();
    await evaluate('hostMessages.length = 0');
    await click("document.querySelector('.link-popover [data-action=open]')");
    assert.deepEqual(await evaluate("hostMessages.filter(message => message.type === 'openLink')"), [{ type: 'openLink', url: 'https://a.b' }]);

    // Text typed beside a link does not join it.
    for (const [offset, expected] of [[0, 'go Q[site](https://a.b) and word'], [2, 'go [siQte](https://a.b) and word'], [4, 'go [site](https://a.b)Q and word']]) {
        await reset(LINKED);
        await place('site', offset);
        await type('Q');
        assert.equal(await savedMarkdown(LINKED), `${expected}\n\nend\n`);
    }
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('a link is added to the selected text once the extension accepts the address', { timeout: 60_000 }, async t => {
    const { evaluate, settle, waitFor, reset, press, type, isOpen, savedMarkdown } = await openLinks(t);
    const send = async message => {
        await evaluate(`window.postMessage(${JSON.stringify(message)}, '*')`);
        await settle();
    };
    const requestLink = async () => {
        await reset(LINKED);
        await evaluate(`(() => {
            const text = document.querySelector('#editor p').lastChild;
            const start = text.data.indexOf('word');
            document.getElementById('editor').focus();
            getSelection().setBaseAndExtent(text, start, text, start + 4);
            hostMessages.length = 0;
        })()`);
        await settle();
        await send({ type: 'openWorkspaceLinkPicker' });
        await waitFor(`document.activeElement === ${input}`);
        await type('https://n.w/page');
        await press('Enter');
        const request = await evaluate("hostMessages.find(message => message.type === 'requestLinkInputResolution')");
        assert.equal(request.input, 'https://n.w/page');
        assert.equal(await savedMarkdown(LINKED), LINKED, 'nothing changes before the answer');
        return request;
    };

    const { requestId } = await requestLink();
    await send({ type: 'workspaceLinkSelected', requestId, linkKind: 'external', href: 'https://n.w/page', label: 'https://n.w/page' });
    assert.equal(await isOpen(), false);
    assert.equal(await savedMarkdown(LINKED), 'go [site](https://a.b) and [word](https://n.w/page)\n\nend\n');

    const rejected = await requestLink();
    await send({ type: 'workspaceLinkCancelled', requestId: rejected.requestId });
    assert.equal(await savedMarkdown(LINKED), LINKED);
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('an image is resized with its handles and the keyboard, and Undo restores its size', { timeout: 60_000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { evaluate, settle, reset } = editor;
    const { click, drag, press, savedMarkdown } = editorActions(editor);
    const source = 'before\n\n![pic](images/pic.png)\n\nafter\n';
    const image = "document.querySelector('#editor img')";
    const width = () => evaluate(`Math.round(${image}.getBoundingClientRect().width)`);
    const open = async markdown => {
        await reset(markdown);
        await evaluate(`(() => {
            const canvas = Object.assign(document.createElement('canvas'), { width: 200, height: 100 });
            ${image}.src = canvas.toDataURL();
            return ${image}.decode();
        })()`);
        await settle();
    };

    await open(source);
    assert.equal(await width(), 202, 'the image and its border');
    await click(image);
    await drag("document.querySelector('.image-resize-handle.se')", { x: 60, y: 0 });
    assert.equal(await width(), 262);
    assert.equal(await savedMarkdown(source), 'before\n\n![pic|262x131](images/pic.png)\n\nafter\n');

    // Releasing the mouse beside the image deselected it.
    await click(image);
    await drag("document.querySelector('.image-resize-handle.nw')", { x: 100, y: 0 });
    assert.equal(await savedMarkdown(source), 'before\n\n![pic|162x81](images/pic.png)\n\nafter\n');
    await evaluate("window.postMessage({ type: 'historyCommand', direction: 'undo' }, '*')");
    await settle();
    assert.equal(await savedMarkdown(source), 'before\n\n![pic|262x131](images/pic.png)\n\nafter\n');

    await open('before\n\n![pic|160x80](images/pic.png)\n\nafter\n');
    assert.equal(await width(), 160, 'the size is used again when the file is opened');
    await click(image);
    await press('Shift+ArrowUp');
    const larger = await width();
    assert.ok(larger > 160, `Shift+ArrowUp enlarges the image: ${larger}`);
    await press('Shift+ArrowDown');
    assert.equal(await width(), 160);
    assert.deepEqual(await evaluate('editorErrors'), []);
});

test('typing right after an image keeps the space that follows it in the file', { timeout: 60_000 }, async t => {
    const editor = await openEditor(t, 'x\n', { platform: 'MacIntel' });
    const { reset, select, evaluate } = editor;
    const { type, compose, savedMarkdown } = editorActions(editor);
    const image = '![a](https://x.y/z.png)';
    const afterImage = "document.querySelector('#editor img').nextSibling";
    for (const [source, caret, expected] of [
        [`before ${image} after\n`, `[${afterImage}, 0]`, text => `before ${image} ${text}after\n`],
        [`before ${image} after\n`, `[${afterImage}, 1]`, text => `before ${image} ${text}after\n`],
        [`before ${image} after\n`, `[${afterImage}.parentNode, 2]`, text => `before ${image} ${text}after\n`],
        [`- ${image} after\n`, `[${afterImage}, 0]`, text => `- ${image} ${text}after\n`],
        [`before ${image}after\n`, `[${afterImage}, 0]`, text => `before ${image}${text}after\n`],
    ]) {
        await reset(source);
        await select(caret);
        await type('XY');
        assert.equal(await savedMarkdown(source), expected('XY'));
        await reset(source);
        await select(caret);
        await compose('k', 'か', '感');
        await compose('j', '字');
        await type('Z');
        assert.equal(await savedMarkdown(source), expected('感字Z'));
    }
    assert.deepEqual(await evaluate('editorErrors'), []);
});
