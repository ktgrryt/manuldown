const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const domino = require('@mixmark-io/domino');
const { toolbarItemDefaults } = require('../out/editor/ToolbarItems');

const modulePromise = import(
    pathToFileURL(path.join(__dirname, '..', 'media', 'modules', 'ToolbarManager.js')).href
);

async function fixture(t, initialWidth, { withFootnote = false, withToc = false, withExport = false, withCleanupImages = false, withTranscribe = false, withBacklinks = false, extraTools = false, toolbarItems } = {}) {
    const window = domino.createWindow(`
        <div class="toolbar">
            <button class="toolbar-btn" data-command="bold" title="Bold (Ctrl+B)">B</button>
            <button class="toolbar-btn" data-command="italic" title="Italic (Ctrl+I)">I</button>
            <div class="toolbar-separator"></div>
            <button class="toolbar-btn" data-command="h1" title="Heading 1">H1</button>
            ${extraTools ? ['h2', 'h3', 'h4', 'h5', 'h6'].map(command => `<button class="toolbar-btn" data-command="${command}" title="Heading ${command.slice(1)}">${command}</button>`).join('') + '<div class="toolbar-separator"></div><div class="toolbar-separator"></div>' : ''}
            <button class="toolbar-btn" data-command="image" title="Insert Image">Image</button>
            ${extraTools ? ['link', 'footnote', 'math', 'mathblock'].map(command => `<button class="toolbar-btn" data-command="${command}" title="${command}">${command}</button>`).join('') + '<div class="toolbar-separator"></div>' : ''}
            ${withTranscribe ? '<button class="toolbar-btn" data-command="transcribe" title="Transcription" aria-label="Transcription">Mic</button>' : ''}
            ${withBacklinks ? '<button class="toolbar-btn" data-command="backlinks" data-overflow-only title="Backlinks" aria-label="Backlinks" hidden>Backlinks</button>' : ''}
            ${withFootnote || withToc || extraTools ? `<button class="toolbar-btn" data-command="settings" title="Settings"${extraTools ? ' data-overflow-only' : ''}>Settings</button>` : ''}
            ${withExport ? '<button class="toolbar-btn" data-command="export" data-overflow-only title="Export" hidden>Export</button>' : ''}
            ${withCleanupImages ? '<button class="toolbar-btn" data-command="cleanupImages" data-overflow-only title="Clean Up Unused Images…" aria-label="Unused Images…" hidden>Unused Images…</button>' : ''}
            <button class="toolbar-btn toolbar-overflow-toggle" hidden>…</button>
            <div class="toolbar-overflow-menu" hidden></div>
        </div>
        <div id="editor" contenteditable="true"><p>text</p>${withFootnote ? '<div data-mdw-footnote-definition="a"><a data-mdw-footnote-backref="a" contenteditable="false">1 ↩</a><div class="mdw-footnote-content"><p>Note</p></div></div>' : ''}${withToc ? '<div data-mdw-toc="true" contenteditable="false" tabindex="0"></div>' : ''}</div>
    `);
    const document = window.document;
    const editor = document.getElementById('editor');
    const toolbar = document.querySelector('.toolbar');
    let width = initialWidth;
    let activeElement = editor;
    let range = null;
    Object.defineProperty(toolbar, 'clientWidth', { get: () => width });
    Object.defineProperty(document, 'activeElement', { get: () => activeElement });
    window.innerWidth = 400;
    window.innerHeight = 600;
    window.getSelection = () => ({
        rangeCount: range ? 1 : 0,
        getRangeAt: () => range,
        removeAllRanges: () => { range = null; },
        addRange: next => { range = next; },
    });
    Object.defineProperty(window, 'getComputedStyle', { value: element => ({
        paddingLeft: '12px', paddingRight: '12px', columnGap: '4px',
        marginLeft: element.classList.contains('toolbar-separator') ? '4px' : '0px',
        marginRight: element.classList.contains('toolbar-separator') ? '4px' : '0px',
    }) });
    for (const element of Array.from(document.querySelectorAll('.toolbar, .toolbar > *'))) {
        element.getBoundingClientRect = () => ({
            width: element.hidden ? 0 : element.classList.contains('toolbar-overflow-toggle') ? 30 :
                element.classList.contains('toolbar-overflow-menu') ? 220 :
                    element.classList.contains('toolbar-separator') ? 1 : 40,
            bottom: 40, right: 120,
        });
    }
    Object.defineProperty(editor, 'focus', { value: () => { activeElement = editor; } });
    const originals = {};
    const bindings = { window, document, Node: window.Node, NodeFilter: window.NodeFilter, ResizeObserver: undefined };
    for (const [key, value] of Object.entries(bindings)) {
        originals[key] = global[key];
        global[key] = value;
    }
    t.after(() => {
        for (const [key, value] of Object.entries(originals)) {
            if (value === undefined) delete global[key];
            else global[key] = value;
        }
    });
    const { ToolbarManager } = await modulePromise;
    const manager = new ToolbarManager(editor, { saveState() {} }, { toolbarItems });
    manager.setup();
    for (const button of [manager.overflowToggle, ...Array.from(manager.overflowMenu.querySelectorAll('button'))]) {
        Object.defineProperty(button, 'focus', { value: () => { activeElement = button; } });
        button.scrollIntoView = () => {};
    }
    if (manager.exportMenu) {
        manager.overflowMenu.getBoundingClientRect = () => ({
            width: 220, left: 8, right: 228, top: 44, bottom: 240,
        });
        manager.commandButtons.get('export').getBoundingClientRect = () => ({
            width: 48, height: 28, left: 100, right: 148, top: 8, bottom: 36,
        });
        Object.defineProperty(manager.commandButtons.get('export'), 'focus', {
            value: () => { activeElement = manager.commandButtons.get('export'); },
        });
        manager.overflowButtons.get('export').getBoundingClientRect = () => ({
            left: 12, right: 224, top: 48, bottom: 76,
        });
        manager.exportMenu.getBoundingClientRect = () => ({ width: 96, height: 94 });
    }
    const event = (type, target, key) => {
        const e = document.createEvent('Event');
        e.initEvent(type, true, true);
        if (key) e.key = key;
        target.dispatchEvent(e);
    };
    const select = offset => {
        const node = editor.querySelector('p').firstChild;
        range = {
            startContainer: node, endContainer: node, commonAncestorContainer: node,
            startOffset: offset, endOffset: offset, collapsed: true,
            cloneRange() { return { ...this }; },
        };
    };
    return {
        manager, toolbar, editor, event, select,
        focus: element => { activeElement = element; range = null; event('focusin', element); },
        resize: next => { width = next; manager.updateOverflowLayout(); },
        visible: () => manager.toolbarButtons.filter(b => !b.hidden).map(b => b.getAttribute('data-command')),
        overflow: () => Array.from(manager.overflowButtons).filter(([, b]) => !b.hidden).map(([command]) => command),
        get range() { return range; }, get focused() { return activeElement; },
    };
}

test('default preferences hide optional insertions and higher headings from the bar and overflow', async t => {
    const f = await fixture(t, 2000, { extraTools: true, withExport: true, toolbarItems: toolbarItemDefaults });
    assert.deepEqual(f.visible(), ['bold', 'italic', 'h1', 'h2', 'h3']);
    assert.deepEqual(f.overflow(), ['settings', 'export']);
    f.resize(80);
    assert.deepEqual(f.overflow(), ['bold', 'italic', 'h1', 'h2', 'h3', 'settings', 'export']);
    f.resize(2000);
    assert.deepEqual(f.visible(), ['bold', 'italic', 'h1', 'h2', 'h3']);
});

test('placement changes show only chosen headings and keep their narrow-width commands reachable', async t => {
    const allHidden = Object.fromEntries(Object.keys(toolbarItemDefaults).map(key => [key, 'hidden']));
    const f = await fixture(t, 2000, { extraTools: true, withExport: true, toolbarItems: toolbarItemDefaults });
    const original = f.editor.innerHTML;
    f.manager.setToolbarItems({ ...allHidden, h1: 'toolbar', h2: 'toolbar', h3: 'toolbar', h4: 'toolbar', export: 'menu', settings: 'menu' });
    assert.deepEqual(f.visible(), ['h1', 'h2', 'h3', 'h4']);
    assert.equal(f.toolbar.querySelectorAll('.toolbar-separator:not([hidden])').length, 0);
    f.resize(80);
    assert.deepEqual(f.overflow(), ['h1', 'h2', 'h3', 'h4', 'settings', 'export']);
    f.resize(2000);
    f.manager.setToolbarItems({ ...allHidden, link: 'toolbar', image: 'toolbar', footnote: 'toolbar', math: 'toolbar', mathblock: 'toolbar', export: 'menu', settings: 'menu' });
    assert.deepEqual(f.visible(), ['image', 'link', 'footnote', 'math', 'mathblock']);
    assert.deepEqual(f.overflow(), ['settings', 'export']);
    assert.equal(f.editor.innerHTML, original, 'Toolbar customization never changes the document');
});

test('hiding every item hides the toolbar completely and re-enabling any item restores it', async t => {
    const allHidden = Object.fromEntries(Object.keys(toolbarItemDefaults).map(key => [key, 'hidden']));
    const f = await fixture(t, 2000, { extraTools: true, withExport: true, withCleanupImages: true, toolbarItems: toolbarItemDefaults });
    assert.equal(f.toolbar.ownerDocument.body.getAttribute('data-toolbar-visible'), 'true');
    f.manager.openOverflowMenu(true);
    f.manager.setToolbarItems(allHidden);
    assert.equal(f.toolbar.ownerDocument.body.getAttribute('data-toolbar-visible'), 'false');
    assert.deepEqual(f.visible(), []);
    assert.deepEqual(f.overflow(), []);
    assert.equal(f.manager.overflowToggle.hidden, true);
    assert.equal(f.manager.overflowMenu.hidden, true);
    assert.equal(f.focused, f.editor);
    assert.equal(f.toolbar.querySelectorAll('.toolbar-separator:not([hidden])').length, 0);

    // Keeping only menu items leaves the toolbar visible with just the ellipsis and no empty separators.
    f.manager.setToolbarItems({ ...allHidden, export: 'menu', settings: 'menu' });
    assert.equal(f.toolbar.ownerDocument.body.getAttribute('data-toolbar-visible'), 'true');
    assert.deepEqual(f.visible(), []);
    assert.deepEqual(f.overflow(), ['settings', 'export']);
    assert.equal(f.manager.overflowToggle.hidden, false);
    assert.equal(f.toolbar.querySelectorAll('.toolbar-separator:not([hidden])').length, 0);
    assert.equal(f.manager.overflowMenu.querySelectorAll('.toolbar-overflow-separator:not([hidden])').length, 0);
});

test('items configured with menu placement stay in the ellipsis menu even on a wide toolbar', async t => {
    const allHidden = Object.fromEntries(Object.keys(toolbarItemDefaults).map(key => [key, 'hidden']));
    const f = await fixture(t, 2000, { extraTools: true, withExport: true, toolbarItems: toolbarItemDefaults });
    f.manager.setToolbarItems({ ...allHidden, bold: 'toolbar', italic: 'menu', h4: 'menu' });
    assert.deepEqual(f.visible(), ['bold']);
    assert.deepEqual(f.overflow(), ['italic', 'h4']);
    assert.equal(f.manager.overflowToggle.hidden, false);
});

test('Export, Clean Up Unused Images, and Settings can be placed on the toolbar bar or hidden', async t => {
    const allHidden = Object.fromEntries(Object.keys(toolbarItemDefaults).map(key => [key, 'hidden']));
    const f = await fixture(t, 2000, { extraTools: true, withExport: true, withCleanupImages: true, toolbarItems: toolbarItemDefaults });
    f.manager.setToolbarItems({ ...allHidden, export: 'toolbar', cleanupImages: 'toolbar', settings: 'toolbar' });
    assert.deepEqual(f.visible(), ['settings', 'export', 'cleanupImages']);
    assert.deepEqual(f.overflow(), []);
    assert.equal(f.manager.overflowToggle.hidden, true);

    let exported = 0;
    f.manager.onExportPdf = () => { exported++; };
    const exportBarBtn = f.manager.commandButtons.get('export');
    f.event('click', exportBarBtn);
    assert.equal(f.manager.overflowMenu.hidden, true, 'Toolbar Export opens its dropdown without opening the overflow menu');
    assert.equal(f.manager.exportMenu.hidden, false);
    assert.equal(exportBarBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(f.manager.exportMenu.parentNode, f.toolbar);
    f.event('keydown', f.manager.exportMenu, 'Escape');
    assert.equal(f.manager.exportMenu.hidden, true);
    assert.equal(f.focused, exportBarBtn);

    f.event('click', exportBarBtn);
    f.event('click', f.manager.exportMenu.querySelector('[data-command="exportPdf"]'));
    assert.equal(exported, 1);
    assert.equal(f.manager.exportMenu.hidden, true);

    // Narrowing moves Export back into the overflow menu and re-attaches the submenu there.
    f.resize(80);
    assert.ok(f.overflow().includes('export'));
    assert.equal(f.manager.overflowButtons.get('export').nextElementSibling, f.manager.exportMenu);
});

test('empty toolbar groups collapse to one separator on the bar and in the overflow', async t => {
    const allHidden = Object.fromEntries(Object.keys(toolbarItemDefaults).map(key => [key, false]));
    const f = await fixture(t, 2000, { extraTools: true });
    f.manager.setToolbarItems({ ...allHidden, bold: true, image: true });
    assert.equal(f.toolbar.querySelectorAll('.toolbar-separator:not([hidden])').length, 1);
    f.resize(80);
    const items = Array.from(f.manager.overflowMenu.children).filter(item => !item.hidden);
    const separator = item => item.classList.contains('toolbar-overflow-separator');
    assert.equal(separator(items[0]), false);
    assert.equal(separator(items.at(-1)), false);
    assert.equal(items.some((item, index) => separator(item) && separator(items[index + 1] || items[0])), false);
});

test('removing the focused overflow command returns keyboard focus to the menu toggle', async t => {
    const f = await fixture(t, 80, { extraTools: true, withExport: true });
    f.manager.openOverflowMenu(true);
    assert.equal(f.focused, f.manager.overflowButtons.get('bold'));
    f.manager.setToolbarItems({ bold: false });
    assert.equal(f.focused, f.manager.overflowToggle);
    assert.equal(f.manager.overflowMenu.hidden, true);
    assert.ok(!f.overflow().includes('bold'));
});

test('Export remains in the ellipsis even when every editing button fits', async t => {
    const f = await fixture(t, 2000, { withExport: true });
    assert.ok(!f.visible().includes('export'));
    assert.deepEqual(f.overflow(), ['export']);
    assert.equal(f.manager.overflowToggle.hidden, false);
    const trigger = f.manager.overflowButtons.get('export');
    f.event('click', f.manager.overflowToggle);
    f.event('click', trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(trigger.nextElementSibling, f.manager.exportMenu);
    assert.equal(f.manager.exportMenu.hidden, false);
    assert.deepEqual(Array.from(f.manager.exportMenu.children, item => item.textContent), ['PDF', 'HTML', 'DOCX', 'Markdown (ZIP)']);
});

test('footnote numbers keep editing tools disabled in the overflow menu while Settings remains available', async (t) => {
    const f = await fixture(t, 80, { withFootnote: true });
    const original = f.editor.innerHTML;
    const number = f.editor.querySelector('[data-mdw-footnote-backref]');
    f.focus(number);
    for (const command of ['bold', 'italic', 'h1', 'image']) {
        assert.equal(f.manager.commandButtons.get(command).disabled, true, command);
        assert.equal(f.manager.overflowButtons.get(command).disabled, true, command);
    }
    f.manager.openOverflowMenu(true);
    assert.equal(f.focused, f.manager.overflowButtons.get('settings'));
    f.manager.updateToolbarState();
    assert.equal(f.manager.overflowButtons.get('bold').disabled, true, 'Menu focus must not re-enable editing');
    let settingsOpened = 0;
    f.manager.onOpenSettings = () => { settingsOpened++; };
    const commands = [];
    const executeCommand = f.manager.executeCommand.bind(f.manager);
    f.manager.executeCommand = command => { commands.push(command); executeCommand(command); };
    f.event('click', f.manager.commandButtons.get('bold'));
    f.event('click', f.manager.overflowButtons.get('h1'));
    assert.deepEqual(commands, []);
    f.event('keydown', f.focused, 'Escape');
    f.manager.updateToolbarState();
    assert.equal(f.manager.commandButtons.get('bold').disabled, true, 'Focus on the menu toggle still has no editable caret');
    f.manager.openOverflowMenu(true);
    f.event('click', f.manager.overflowButtons.get('settings'));
    assert.deepEqual(commands, ['settings']);
    assert.equal(settingsOpened, 1);
    assert.equal(f.manager.overflowMenu.hidden, true);
    assert.equal(f.editor.innerHTML, original);
    f.select(1);
    f.manager.updateToolbarState();
    assert.equal(f.manager.commandButtons.get('bold').disabled, false);
    assert.equal(f.manager.overflowButtons.get('bold').disabled, false);
});

test('TOC object focus disables overflow editing through menu navigation and restores tools on editable text', async (t) => {
    const f = await fixture(t, 80, { withToc: true });
    const original = f.editor.innerHTML;
    f.focus(f.editor.querySelector('[data-mdw-toc]'));
    for (const command of ['bold', 'italic', 'h1', 'image']) {
        assert.equal(f.manager.commandButtons.get(command).disabled, true, command);
        assert.equal(f.manager.overflowButtons.get(command).disabled, true, command);
    }
    f.manager.openOverflowMenu(true);
    assert.equal(f.focused, f.manager.overflowButtons.get('settings'));
    f.manager.updateToolbarState();
    assert.equal(f.manager.overflowButtons.get('bold').disabled, true);
    f.event('keydown', f.focused, 'Escape');
    f.manager.updateToolbarState();
    assert.equal(f.manager.commandButtons.get('bold').disabled, true);
    let settingsOpened = 0;
    f.manager.onOpenSettings = () => { settingsOpened++; };
    f.manager.openOverflowMenu(true);
    f.event('click', f.manager.overflowButtons.get('settings'));
    assert.equal(settingsOpened, 1);
    assert.equal(f.editor.innerHTML, original);
    f.select(1);
    f.manager.updateToolbarState();
    assert.equal(f.manager.commandButtons.get('bold').disabled, false);
    assert.equal(f.manager.overflowButtons.get('bold').disabled, false);
});

test('a narrow toolbar moves its trailing commands into the menu and hides a trailing separator', async (t) => {
    const f = await fixture(t, 150);
    assert.deepEqual(f.visible(), ['bold', 'italic']);
    assert.deepEqual(f.overflow(), ['h1', 'image']);
    assert.equal(f.manager.overflowToggle.hidden, false);
    assert.equal(f.toolbar.querySelector('.toolbar-separator').hidden, true);
    assert.equal(f.manager.overflowButtons.get('image').textContent, 'Image');
});

test('widening the toolbar returns every command and closes the overflow menu', async (t) => {
    const f = await fixture(t, 150);
    f.manager.openOverflowMenu();
    f.resize(240);
    assert.deepEqual(f.visible(), ['bold', 'italic', 'h1', 'image']);
    assert.deepEqual(f.overflow(), []);
    assert.equal(f.manager.overflowToggle.hidden, true);
    assert.equal(f.manager.overflowMenu.hidden, true);
    assert.equal(f.manager.overflowToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(f.toolbar.querySelector('.toolbar-separator').hidden, false);
});

test('an extremely narrow toolbar keeps all commands reachable through the ellipsis', async (t) => {
    const f = await fixture(t, 80);
    assert.deepEqual(f.visible(), []);
    assert.deepEqual(f.overflow(), ['bold', 'italic', 'h1', 'image']);
    assert.equal(f.manager.overflowToggle.hidden, false);
    assert.equal(f.toolbar.querySelector('.toolbar-separator').hidden, true);
});

test('overflow items reflect the same active and disabled states as toolbar buttons', async (t) => {
    const f = await fixture(t, 80);
    f.manager.isSelectionInHeadingContext = () => true;
    f.manager.getActiveHeadingCommand = () => 'h1';
    f.manager.updateToolbarState();
    assert.equal(f.manager.overflowButtons.get('bold').disabled, true);
    const heading = f.manager.overflowButtons.get('h1');
    assert.equal(heading.disabled, false);
    assert.equal(heading.getAttribute('aria-checked'), 'true');
    assert.equal(heading.classList.contains('is-active'), true);
});

test('activating an overflow command restores the editor selection captured when opening the menu', async (t) => {
    const f = await fixture(t, 80);
    f.select(1);
    f.manager.openOverflowMenu();
    f.select(3);
    const calls = [];
    f.manager.executeCommand = command => calls.push([command, f.range.startOffset]);
    f.event('click', f.manager.overflowButtons.get('h1'));
    assert.deepEqual(calls, [['h1', 1]]);
    assert.equal(f.manager.overflowMenu.hidden, true);
});

test('a command keeps the focus in a field that it opened in the editor', async (t) => {
    const f = await fixture(t, 400);
    const editor = f.manager.editor;
    const field = editor.ownerDocument.createElement('input');
    editor.appendChild(field);
    for (const [opened, expected] of [[field, field], [f.manager.commandButtons.get('h1'), editor]]) {
        f.manager.executeCommand = () => f.focus(opened);
        f.event('click', f.manager.commandButtons.get('h1'));
        await new Promise(resolve => setTimeout(resolve, 5));
        assert.ok(f.focused === expected);
    }
});

test('keyboard navigation skips disabled items and Escape returns focus to the toggle', async (t) => {
    const f = await fixture(t, 80);
    f.manager.isSelectionInHeadingContext = () => true;
    f.manager.openOverflowMenu(true);
    assert.ok(f.focused === f.manager.overflowButtons.get('italic'), 'focus starts on the first enabled item');
    f.event('keydown', f.focused, 'ArrowDown');
    assert.ok(f.focused === f.manager.overflowButtons.get('h1'), 'ArrowDown advances focus');
    f.event('keydown', f.focused, 'End');
    assert.ok(f.focused === f.manager.overflowButtons.get('image'), 'End focuses the last item');
    f.event('keydown', f.focused, 'Escape');
    assert.equal(f.manager.overflowMenu.hidden, true);
    assert.ok(f.focused === f.manager.overflowToggle, 'Escape returns focus to the toggle');
});

test('clicking outside the menu closes it without restoring a stale selection', async (t) => {
    const f = await fixture(t, 80);
    f.select(1);
    f.manager.openOverflowMenu();
    f.select(3);
    f.event('mousedown', f.editor);
    assert.equal(f.manager.overflowMenu.hidden, true);
    assert.equal(f.range.startOffset, 3);
});

test('Escape closes a mouse-opened menu while focus is still in the editor', async (t) => {
    const f = await fixture(t, 80);
    f.select(1);
    f.manager.openOverflowMenu();
    f.event('keydown', f.editor, 'Escape');
    assert.equal(f.manager.overflowMenu.hidden, true);
    assert.ok(f.focused === f.manager.overflowToggle);
    assert.equal(f.range.startOffset, 1);
});


test('Export remains available from the overflow menu on a read-only selection', async t => {
    const f = await fixture(t, 1000, { withExport: true, withFootnote: true });
    f.focus(f.editor.querySelector('[data-mdw-footnote-backref]'));
    assert.ok(f.overflow().includes('export'));
    let exported = 0;
    f.manager.onExportPdf = () => { exported++; };
    f.event('click', f.manager.overflowToggle);
    f.event('click', f.manager.overflowButtons.get('export'));
    assert.equal(exported, 0);
    f.event('click', f.manager.exportMenu.querySelector('[data-command="exportPdf"]'));
    assert.equal(exported, 1);
    assert.equal(f.manager.overflowMenu.hidden, true);
});

test('Clean Up Unused Images stays in the ellipsis menu and invokes its callback without refocusing the editor', async t => {
    const f = await fixture(t, 2000, { withCleanupImages: true });
    assert.ok(!f.visible().includes('cleanupImages'));
    assert.deepEqual(f.overflow(), ['cleanupImages']);
    assert.equal(f.manager.overflowToggle.hidden, false);
    const cleanupMenuItem = f.manager.overflowButtons.get('cleanupImages');
    assert.equal(cleanupMenuItem.textContent, 'Unused Images…');
    assert.equal(cleanupMenuItem.title, 'Clean Up Unused Images…');
    let invoked = 0;
    f.manager.onCleanupImages = () => { invoked++; };
    f.event('click', f.manager.overflowToggle);
    f.event('click', cleanupMenuItem);
    assert.equal(invoked, 1);
    assert.equal(f.manager.overflowMenu.hidden, true);
});

test('Transcription microphone supports toolbar, menu, and hidden placement while respecting hidden-toolbar recording', async t => {
    const allHidden = Object.fromEntries(Object.keys(toolbarItemDefaults).map(key => [key, 'hidden']));
    const f = await fixture(t, 2000, { withTranscribe: true, toolbarItems: toolbarItemDefaults });
    const mic = f.manager.commandButtons.get('transcribe');
    assert.ok(f.visible().includes('transcribe'));

    f.manager.setToolbarItems({ ...allHidden, bold: 'toolbar', transcribe: 'menu' });
    assert.deepEqual(f.visible(), ['bold']);
    assert.deepEqual(f.overflow(), ['transcribe']);

    mic.setAttribute('data-recording-phase', 'recording');
    f.manager.updateOverflowLayout();
    assert.deepEqual(f.visible(), ['transcribe', 'bold']);
    assert.deepEqual(f.overflow(), []);
    mic.removeAttribute('data-recording-phase');
    f.manager.updateOverflowLayout();
    assert.deepEqual(f.visible(), ['bold']);
    assert.deepEqual(f.overflow(), ['transcribe']);

    f.manager.setToolbarItems({ ...allHidden, bold: 'toolbar', transcribe: 'hidden' });
    assert.deepEqual(f.visible(), ['bold']);
    assert.deepEqual(f.overflow(), []);

    // When every item is hidden, active recording keeps the entire toolbar hidden.
    f.manager.setToolbarItems(allHidden);
    mic.setAttribute('data-recording-phase', 'recording');
    f.manager.updateOverflowLayout();
    assert.equal(f.toolbar.ownerDocument.body.getAttribute('data-toolbar-visible'), 'false');
    assert.deepEqual(f.visible(), []);
    assert.deepEqual(f.overflow(), []);
});

test('Backlinks defaults to the ellipsis menu, supports toolbar and hidden placement, and invokes its callback', async t => {
    const f = await fixture(t, 2000, { withBacklinks: true, toolbarItems: toolbarItemDefaults });
    assert.ok(!f.visible().includes('backlinks'));
    assert.deepEqual(f.overflow(), ['backlinks']);
    assert.equal(f.manager.overflowToggle.hidden, false);

    let invoked = 0;
    f.manager.onBacklinks = () => { invoked++; };
    f.event('click', f.manager.overflowToggle);
    f.event('click', f.manager.overflowButtons.get('backlinks'));
    assert.equal(invoked, 1);
    assert.equal(f.manager.overflowMenu.hidden, true);

    f.manager.setToolbarItems({ ...toolbarItemDefaults, backlinks: 'toolbar' });
    assert.ok(f.visible().includes('backlinks'));
    assert.deepEqual(f.overflow(), []);

    let hasBacklinks = false;
    f.manager.canOpenBacklinks = () => hasBacklinks;
    f.manager.updateToolbarState();
    const toolbarButton = f.manager.commandButtons.get('backlinks');
    const overflowButton = f.manager.overflowButtons.get('backlinks');
    assert.equal(toolbarButton.disabled, true);
    assert.equal(toolbarButton.classList.contains('is-disabled'), true);
    assert.equal(toolbarButton.getAttribute('aria-disabled'), 'true');
    assert.equal(overflowButton.disabled, true);
    f.event('click', toolbarButton);
    assert.equal(invoked, 1, 'Disabled backlinks button does not invoke callback');

    hasBacklinks = true;
    f.manager.updateToolbarState();
    assert.equal(toolbarButton.disabled, false);
    assert.equal(toolbarButton.classList.contains('is-disabled'), false);
    assert.equal(toolbarButton.getAttribute('aria-disabled'), null);
    assert.equal(overflowButton.disabled, false);
    f.event('click', toolbarButton);
    assert.equal(invoked, 2);

    f.manager.setToolbarItems({ ...toolbarItemDefaults, backlinks: 'hidden' });
    assert.ok(!f.visible().includes('backlinks'));
    assert.deepEqual(f.overflow(), []);
});

test('overflow and export menus support Mac Ctrl+P/N/B/F and host cursorMove navigation', async t => {
    const f = await fixture(t, 2000, { withExport: true, withBacklinks: true, toolbarItems: toolbarItemDefaults });
    f.manager.isMacOption = true;
    const keydown = (target, key, extra = {}) => {
        const e = f.editor.ownerDocument.createEvent('Event');
        e.initEvent('keydown', true, true);
        Object.assign(e, { key, ...extra });
        target.dispatchEvent(e);
        return e;
    };

    f.focus(f.manager.overflowToggle);
    assert.equal(keydown(f.manager.overflowToggle, 'n', { ctrlKey: true }).defaultPrevented, true);
    assert.equal(f.manager.overflowMenu.hidden, false);
    const firstItem = f.focused;
    assert.equal(keydown(firstItem, 'n', { ctrlKey: true }).defaultPrevented, true);
    const secondItem = f.focused;
    assert.notEqual(secondItem, firstItem);
    assert.equal(f.manager.handleCursorMove('up'), true);
    assert.equal(f.focused, firstItem);

    // Move to Export item and open/close submenu via Ctrl+F / Ctrl+B and cursorMove.
    const exportItem = f.manager.overflowButtons.get('export');
    f.focus(exportItem);
    assert.equal(f.manager.handleCursorMove('right'), true);
    assert.equal(f.manager.exportMenu.hidden, false);
    const firstExport = f.focused;
    assert.equal(keydown(firstExport, 'n', { ctrlKey: true }).defaultPrevented, true);
    assert.notEqual(f.focused, firstExport);
    assert.equal(f.manager.handleCursorMove('up'), true);
    assert.equal(f.focused, firstExport);
    assert.equal(keydown(firstExport, 'b', { ctrlKey: true }).defaultPrevented, true);
    assert.equal(f.manager.exportMenu.hidden, true);
    assert.equal(f.focused, exportItem);
});

test('toolbar overflow and export menus support macOS Emacs Ctrl+P/N/B/F and host cursorMove', async t => {
    const f = await fixture(t, 2000, { withExport: true, withCleanupImages: true, withBacklinks: true, toolbarItems: toolbarItemDefaults });
    f.manager.isMacOption = true;
    const ctrlKeyEvent = (target, key) => {
        const e = f.manager.editor.ownerDocument.createEvent('Event');
        e.initEvent('keydown', true, true);
        e.key = key;
        e.ctrlKey = true;
        target.dispatchEvent(e);
        return e;
    };

    // Open overflow menu from toggle with Ctrl+N and navigate with Ctrl+N / Ctrl+P / cursorMove.
    f.focus(f.manager.overflowToggle);
    ctrlKeyEvent(f.manager.overflowToggle, 'n');
    assert.equal(f.manager.overflowMenu.hidden, false);
    const items = f.manager.getEnabledOverflowItems(f.manager.overflowMenu);
    assert.equal(f.focused, items[0]);
    ctrlKeyEvent(f.focused, 'n');
    assert.equal(f.focused, items[1]);
    assert.equal(f.manager.handleCursorMove('up'), true);
    assert.equal(f.focused, items[0]);

    // Open Export submenu with Ctrl+F and close it with Ctrl+B / cursorMove('left').
    const exportItem = f.manager.overflowButtons.get('export');
    f.focus(exportItem);
    ctrlKeyEvent(exportItem, 'f');
    assert.equal(f.manager.exportMenu.hidden, false);
    const exportItems = f.manager.getEnabledOverflowItems(f.manager.exportMenu);
    assert.equal(f.focused, exportItems[0]);
    ctrlKeyEvent(f.focused, 'n');
    assert.equal(f.focused, exportItems[1]);
    assert.equal(f.manager.handleCursorMove('up'), true);
    assert.equal(f.focused, exportItems[0]);
    ctrlKeyEvent(f.focused, 'b');
    assert.equal(f.manager.exportMenu.hidden, true);
    assert.equal(f.focused, exportItem);

    assert.equal(f.manager.handleCursorMove('right'), true);
    assert.equal(f.manager.exportMenu.hidden, false);
    assert.equal(f.manager.handleCursorMove('left'), true);
    assert.equal(f.manager.exportMenu.hidden, true);
});

test('icon-only Export and Settings buttons keep accessible menu labels and group separation', async t => {
    const window = domino.createWindow(`
        <div class="toolbar">
            <button class="toolbar-btn" data-command="bold" title="Bold">B</button>
            <button class="toolbar-btn toolbar-btn-icon" data-command="math" title="Insert Inline Math ($…$)" aria-label="Insert Inline Math" hidden><span class="md-icon md-icon--function-math"></span></button>
            <div class="toolbar-separator"></div>
            <button class="toolbar-btn" data-command="codeblock" title="Insert Code Block">Code</button>
            <button class="toolbar-btn" data-command="mathblock" title="Insert Math Block ($$…$$)" aria-label="Insert Math Block" hidden>Math</button>
            <button class="toolbar-btn" data-command="table" title="Insert Table">Table</button>
            <div class="toolbar-separator"></div>
            <button class="toolbar-btn toolbar-btn-icon" data-command="link" data-shortcut-key="K" title="Insert Link" aria-label="Insert Link" hidden><span class="md-icon md-icon--link"></span></button>
            <button class="toolbar-btn toolbar-btn-icon" data-command="image" title="Insert Image" aria-label="Insert Image" hidden><span class="md-icon md-icon--image"></span></button>
            <div class="toolbar-separator"></div>
            <button class="toolbar-btn" data-command="transcribe" title="Transcription" aria-label="Transcription"><span class="md-icon md-icon--microphone"></span></button>
            <button class="toolbar-btn" data-command="backlinks" data-overflow-only title="Backlinks" aria-label="Backlinks" hidden><span class="md-icon md-icon--text-link"></span></button>
            <div class="toolbar-separator" data-test-sep="after-panels"></div>
            <button class="toolbar-btn toolbar-btn-icon toolbar-btn-dropdown" data-command="export" data-overflow-only title="Export" aria-label="Export" hidden><span class="md-icon md-icon--export"></span><span class="md-icon md-icon--chevron--down toolbar-btn-caret"></span></button>
            <button class="toolbar-btn toolbar-btn-icon" data-command="cleanupImages" title="Clean Up Unused Images…" aria-label="Unused Images…" hidden><span class="md-icon md-icon--clean"></span></button>
            <div class="toolbar-separator" data-test-sep="before-settings"></div>
            <button class="toolbar-btn toolbar-btn-icon" data-command="settings" data-overflow-only title="Settings" aria-label="Settings" hidden><span class="md-icon md-icon--settings"></span></button>
            <button class="toolbar-btn toolbar-overflow-toggle" hidden><span class="md-icon md-icon--overflow-menu--horizontal"></span></button>
            <div class="toolbar-overflow-menu" hidden></div>
        </div>
        <div id="editor" contenteditable="true"><p>text</p></div>
    `);
    const document = window.document;
    const editor = document.getElementById('editor');
    const toolbar = document.querySelector('.toolbar');
    Object.defineProperty(toolbar, 'clientWidth', { get: () => 2000 });
    window.innerWidth = 800;
    window.innerHeight = 600;
    window.getSelection = () => ({ rangeCount: 0 });
    Object.defineProperty(window, 'getComputedStyle', { value: element => ({
        paddingLeft: '12px', paddingRight: '12px', columnGap: '4px',
        marginLeft: element.classList.contains('toolbar-separator') ? '4px' : '0px',
        marginRight: element.classList.contains('toolbar-separator') ? '4px' : '0px',
    }) });
    for (const element of Array.from(document.querySelectorAll('.toolbar, .toolbar > *'))) {
        element.getBoundingClientRect = () => ({
            width: element.hidden ? 0 : element.classList.contains('toolbar-separator') ? 1 : 30,
            bottom: 40, right: 120,
        });
    }
    const originals = {};
    for (const [key, value] of Object.entries({ window, document, Node: window.Node, NodeFilter: window.NodeFilter, ResizeObserver: undefined })) {
        originals[key] = global[key];
        global[key] = value;
    }
    t.after(() => {
        for (const [key, value] of Object.entries(originals)) {
            if (value === undefined) delete global[key];
            else global[key] = value;
        }
    });
    const { ToolbarManager } = await modulePromise;
    const manager = new ToolbarManager(editor, { saveState() {} }, { toolbarItems: toolbarItemDefaults });
    manager.setup();

    const afterPanelsSep = toolbar.querySelector('[data-test-sep="after-panels"]');
    const beforeSettingsSep = toolbar.querySelector('[data-test-sep="before-settings"]');

    // Defaults: no trailing separator after Transcription on the bar; overflow keeps clear labels and group separators.
    assert.equal(afterPanelsSep.hidden, true);
    assert.equal(beforeSettingsSep.hidden, true);
    assert.equal(manager.overflowButtons.get('export').textContent, 'Export');
    assert.equal(manager.overflowButtons.get('settings').textContent, 'Settings');
    assert.equal(manager.overflowButtons.get('cleanupImages').hidden, true);
    assert.equal(manager.overflowSeparators.get(afterPanelsSep).hidden, false);
    assert.equal(manager.overflowSeparators.get(beforeSettingsSep).hidden, false);

    // Placing Export and Settings on the bar shows separators between side panels, export, and settings.
    manager.setToolbarItems({ ...toolbarItemDefaults, math: 'menu', mathblock: 'menu', link: 'menu', image: 'menu', cleanupImages: 'menu', export: 'toolbar', settings: 'toolbar' });
    assert.equal(afterPanelsSep.hidden, false);
    assert.equal(beforeSettingsSep.hidden, false);
    assert.equal(manager.commandButtons.get('export').hidden, false);
    assert.equal(manager.commandButtons.get('settings').hidden, false);
    assert.equal(manager.overflowButtons.get('math').textContent, 'Inline Math');
    assert.equal(manager.overflowButtons.get('mathblock').textContent, 'Math Block');
    assert.equal(manager.overflowButtons.get('link').textContent, 'Link');
    assert.equal(manager.overflowButtons.get('image').textContent, 'Image');
    assert.equal(manager.overflowButtons.get('cleanupImages').textContent, 'Unused Images…');
});
