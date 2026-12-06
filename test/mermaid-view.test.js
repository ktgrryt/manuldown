const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');
const prism = require('prismjs');

function importModule(name) {
    return import(require('node:url').pathToFileURL(path.join(__dirname, '..', 'media/modules', name)).href);
}
const modules = Promise.all([
    importModule('CodeBlockManager.js'), importModule('DOMUtils.js'), importModule('StateManager.js'),
]);

async function fixture(t, html = '<pre><code class="language-mermaid">graph TD\nA--&gt;B</code></pre>', options = {}) {
    const window = domino.createWindow(`<div id="editor" contenteditable="true">${html}</div>`);
    const document = window.document;
    document.body.className = options.themeClass || '';
    const editor = document.getElementById('editor');
    let focused = null;
    Object.defineProperty(document, 'activeElement', { get: () => focused });
    Object.defineProperty(editor, 'focus', { value() { focused = this; } });
    const createElement = document.createElement.bind(document);
    document.createElement = name => {
        const element = createElement(name);
        Object.defineProperty(element, 'focus', { value() { focused = this; } });
        if (name === 'input') element.select = () => {};
        return element;
    };
    const nodeListPrototype = Object.getPrototypeOf(editor.querySelectorAll('pre'));
    const previousForEach = nodeListPrototype.forEach;
    nodeListPrototype.forEach = Array.prototype.forEach;
    let range = null;
    window.getSelection = () => ({
        get rangeCount() { return range ? 1 : 0; },
        getRangeAt: () => range,
        removeAllRanges: () => { range = null; },
        addRange: value => { range = value; },
    });
    const renders = [];
    const initializations = [];
    window.mermaid = {
        initialize(config) { initializations.push(config); },
        render(_id, code) {
            renders.push(code);
            return '<svg xmlns="http://www.w3.org/2000/svg"><text>Diagram</text></svg>';
        },
    };
    const globals = {
        window, document, Node: window.Node, navigator: { platform: 'MacIntel' },
        Prism: { languages: {} }, CustomEvent: window.CustomEvent,
    };
    const observers = [];
    if (options.observeThemes) {
        globals.MutationObserver = class {
            constructor(callback) { this.callback = callback; observers.push(this); }
            observe(target, config) { this.target = target; this.config = config; }
            disconnect() {}
        };
    }
    const originals = new Map();
    for (const [key, value] of Object.entries(globals)) {
        originals.set(key, Object.getOwnPropertyDescriptor(global, key));
        Object.defineProperty(global, key, { configurable: true, writable: true, value });
    }
    const [{ CodeBlockManager }, { DOMUtils }, { StateManager }] = await modules;
    const manager = new CodeBlockManager(editor);
    t.after(() => {
        manager.themeObserver?.disconnect();
        manager._closeMermaidExportMenu();
        manager._stopCopyButtonStateReconciler();
        editor.querySelectorAll('pre').forEach(pre => manager._clearMermaidPreview(pre));
        if (previousForEach === undefined) delete nodeListPrototype.forEach;
        else nodeListPrototype.forEach = previousForEach;
        for (const [key, descriptor] of originals) {
            if (descriptor) Object.defineProperty(global, key, descriptor);
            else delete global[key];
        }
    });
    const domUtils = new DOMUtils(editor);
    const history = new StateManager(editor, {}, {
        getComparableHtml: () => domUtils.getCleanedHTML({ historyComparable: true }),
    });
    const dispatch = (target, type, properties = {}) => {
        const event = document.createEvent('Event');
        event.initEvent(type, true, true);
        Object.assign(event, properties);
        target.dispatchEvent(event);
        return event;
    };
    const clickView = (pre, view) => {
        assert.notEqual(pre.getAttribute('data-mermaid-view'), view, 'activate the switch to change its current state');
        return dispatch(pre.querySelector('.code-block-preview-toggle'), 'click');
    };
    const pre = editor.querySelector('pre');
    manager.highlightCodeBlocks();
    return {
        editor, pre, manager, domUtils, history, clickView, renders, dispatch, document, initializations, observers,
        get focused() { return focused; },
        selectCode: () => { range = { startContainer: pre.querySelector('code').firstChild }; },
        get range() { return range; },
    };
}

test('opening Mermaid blocks defaults to diagrams and exposes the toggle beside Copy', async t => {
    const f = await fixture(t);
    assert.equal(f.pre.getAttribute('data-mermaid-view'), 'diagram');
    assert.ok(f.pre.querySelector('.mermaid-preview svg'));
    const actions = f.pre.querySelector('.code-block-actions');
    assert.ok(actions.firstElementChild.classList.contains('code-block-view-toggle'));
    const toggle = actions.querySelector('.code-block-preview-toggle');
    assert.equal(toggle.tagName, 'BUTTON');
    assert.equal(toggle.type, 'button');
    assert.equal(toggle.getAttribute('role'), 'switch');
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
    assert.equal(toggle.textContent, 'Preview');
    assert.equal(actions.querySelectorAll('[role="switch"]').length, 1);
    assert.ok(actions.querySelector('.code-block-copy-btn'));
    assert.equal(actions.querySelectorAll('.code-block-export-btn').length, 2);
});

test('Mermaid uses the current VSCode light, dark and high contrast themes on opening', async t => {
    for (const [themeClass, background] of [
        ['vscode-light', '#ffffff'],
        ['vscode-dark', '#1e1e1e'],
        ['vscode-high-contrast', '#1e1e1e'],
        ['vscode-high-contrast-light', '#ffffff'],
    ]) {
        await t.test(themeClass, async t => {
            const f = await fixture(t, undefined, { themeClass });
            assert.equal(f.initializations.length, 1);
            assert.equal(f.initializations[0].themeVariables.background, background);
            assert.ok(f.pre.querySelector('.mermaid-preview svg'));
        });
    }
});

test('Mermaid redraws for VSCode theme changes without changing source, view or undo history', async t => {
    const f = await fixture(t, undefined, { themeClass: 'vscode-light', observeThemes: true });
    const observer = f.observers.find(observer => observer.target === f.document.body);
    assert.deepEqual(observer.config, { attributes: true, attributeFilter: ['class'] });
    const source = f.pre.querySelector('code').textContent;
    const before = f.domUtils.getCleanedHTML({ historyComparable: true });
    const renders = f.renders.length;
    f.history.seedState();
    f.history.redoStack.push({ html: 'redo state' });

    f.document.body.className = 'vscode-dark';
    observer.callback();
    assert.equal(f.initializations.length, 2);
    assert.equal(f.initializations[1].themeVariables.background, '#1e1e1e');
    assert.equal(f.renders.length, renders + 1);
    assert.equal(f.pre.querySelector('code').textContent, source);
    assert.equal(f.pre.getAttribute('data-mermaid-view'), 'diagram');
    assert.equal(f.domUtils.getCleanedHTML({ historyComparable: true }), before);
    f.history.commitStateAfterChange();
    assert.equal(f.history.undoStack.length, 1);
    assert.equal(f.history.redoStack.length, 1);

    // The editor also changes body classes for layout and accessibility state.
    f.document.body.className = 'vscode-high-contrast editor-overflowing';
    observer.callback();
    assert.equal(f.initializations.length, 2);
    assert.equal(f.renders.length, renders + 1);

    f.document.body.className = 'vscode-high-contrast-light';
    observer.callback();
    assert.equal(f.initializations.length, 3);
    assert.equal(f.initializations[2].themeVariables.background, '#ffffff');
    assert.equal(f.renders.length, renders + 2);
});

test('the native Preview switch keeps Enter and Space activation away from editor shortcuts', async t => {
    const f = await fixture(t);
    const toggle = f.pre.querySelector('.code-block-preview-toggle');
    let editorKeydowns = 0;
    f.editor.addEventListener('keydown', () => editorKeydowns++);
    for (const key of ['Enter', ' ']) {
        const event = f.dispatch(toggle, 'keydown', { key });
        assert.equal(event.defaultPrevented, false, 'native button activation must remain enabled');
        assert.equal(editorKeydowns, 0, 'the editor must not process the activation key');
        // Domino does not synthesize the native button click after key events.
        f.dispatch(toggle, 'click');
    }
    assert.equal(f.pre.getAttribute('data-mermaid-view'), 'diagram');
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
});

test('Preview retains button focus through repeated on/off keyboard activation for math, Mermaid and HTML', async t => {
    for (const language of ['math', 'mermaid', 'html']) {
        await t.test(language, async t => {
            const f = await fixture(t, `<pre><code class="language-${language}">x + y</code></pre>`);
            const toggle = f.pre.querySelector('.code-block-preview-toggle');
            const original = f.domUtils.getCleanedHTML({ historyComparable: true });
            f.dispatch(f.pre.querySelector('.code-block-language'), 'keydown', { key: 'ArrowRight' });
            assert.equal(f.focused, toggle);
            let checked = toggle.getAttribute('aria-checked') === 'true';
            for (let activation = 0; activation < 4; activation++) {
                checked = !checked;
                assert.equal(f.dispatch(toggle, 'keydown', { key: 'Enter' }).defaultPrevented, false);
                // Domino needs the native activation click to be dispatched explicitly.
                f.dispatch(toggle, 'click');
                assert.equal(toggle.getAttribute('aria-checked'), String(checked));
                assert.equal(f.focused, toggle);
                assert.equal(f.range, null, 'toggling never transfers the caret into source');
                assert.equal(f.manager.transientMathSources.size, 0);
            }
            assert.equal(f.domUtils.getCleanedHTML({ historyComparable: true }), original);
        });
    }
});

test('toolbar arrows focus each whole action in order and return to the language label', async t => {
    for (const language of ['javascript', 'math', 'mermaid', 'html']) {
        await t.test(language, async t => {
            const f = await fixture(t, `<pre><code class="language-${language}">x + y</code></pre>`);
            const label = f.pre.querySelector('.code-block-language');
            const selectors = language === 'javascript' ? ['.code-block-copy-btn'] :
                ['.code-block-preview-toggle', '.code-block-copy-btn'];
            if (language === 'mermaid') selectors.push('.code-block-download-btn', '.code-block-expand-btn');
            const buttons = selectors.map(selector => f.pre.querySelector(selector));
            const before = f.domUtils.getCleanedHTML({ historyComparable: true });
            let editorKeydowns = 0;
            f.editor.addEventListener('keydown', () => editorKeydowns++);
            f.document.createRange = () => ({ selectNode(node) { this.selectedNode = node; } });
            label.classList.add('nav-selected');
            f.selectCode();

            const enter = f.dispatch(label, 'keydown', { key: 'ArrowRight' });
            assert.equal(enter.defaultPrevented, true);
            assert.equal(f.focused, buttons[0]);
            assert.equal(f.range, null, 'button focus clears the editable selection');
            assert.equal(label.classList.contains('nav-selected'), false);
            for (const button of buttons.slice(1)) {
                f.dispatch(f.focused, 'keydown', { key: 'ArrowRight' });
                assert.equal(f.focused, button);
            }
            f.dispatch(f.focused, 'keydown', { key: 'ArrowRight' });
            assert.equal(f.focused, buttons.at(-1), 'the right edge stays on the last action');
            assert.equal(f.pre.querySelector('.code-block-export-menu')?.hidden ?? true, true);
            for (const button of buttons.slice(0, -1).reverse()) {
                f.dispatch(f.focused, 'keydown', { key: 'ArrowLeft' });
                assert.equal(f.focused, button);
            }
            f.dispatch(f.focused, 'keydown', { key: 'ArrowLeft' });
            assert.equal(f.focused, f.editor);
            assert.equal(f.range.selectedNode, label);
            assert.equal(label.classList.contains('nav-selected'), true);
            assert.equal(editorKeydowns, 0);
            assert.equal(f.domUtils.getCleanedHTML({ historyComparable: true }), before);
        });
    }
});

test('focused toolbar actions preserve native activation and never send editing keys to the editor', async t => {
    const f = await fixture(t);
    const label = f.pre.querySelector('.code-block-language');
    const toggle = f.pre.querySelector('.code-block-preview-toggle');
    const copy = f.pre.querySelector('.code-block-copy-btn');
    const writes = [];
    f.manager._writeTextToClipboard = async text => writes.push(text);
    let editorKeydowns = 0;
    f.editor.addEventListener('keydown', () => editorKeydowns++);
    f.dispatch(label, 'keydown', { key: 'ArrowRight' });
    assert.equal(f.focused, toggle);
    assert.equal(f.dispatch(toggle, 'keydown', { key: 'Enter' }).defaultPrevented, false);
    // Domino does not synthesize the native button click after key events.
    f.dispatch(toggle, 'click');
    assert.equal(f.pre.getAttribute('data-mermaid-view'), 'code');
    assert.equal(f.focused, toggle);
    f.dispatch(toggle, 'keydown', { key: 'ArrowRight' });
    assert.equal(f.focused, copy);
    assert.equal(f.dispatch(copy, 'keydown', { key: 'Enter' }).defaultPrevented, false);
    f.dispatch(copy, 'click');
    await Promise.resolve();
    assert.deepEqual(writes, ['graph TD\nA-->B']);
    assert.equal(copy.getAttribute('data-copy-state'), 'success');
    for (const key of [' ', 'Tab', 'Backspace', 'Delete', 'x']) {
        assert.equal(f.dispatch(copy, 'keydown', { key }).defaultPrevented, false, key);
    }
    assert.equal(editorKeydowns, 0);
});

test('language text editing keeps native horizontal arrows inside its input', async t => {
    const f = await fixture(t);
    const label = f.pre.querySelector('.code-block-language');
    f.dispatch(label, 'click');
    const input = label.querySelector('input');
    for (const key of ['ArrowRight', 'ArrowLeft']) {
        assert.equal(f.dispatch(input, 'keydown', { key }).defaultPrevented, false);
        assert.equal(f.focused, input);
    }
    assert.equal(label.classList.contains('editing'), true);
});

test('returning to a cached diagram invalidates an older pending render', async t => {
    const f = await fixture(t);
    const code = f.pre.querySelector('code');
    const original = code.textContent;
    const originalSvg = f.pre.querySelector('.mermaid-preview').innerHTML;
    let finish;
    window.mermaid.render = () => new Promise(resolve => { finish = resolve; });
    f.clickView(f.pre, 'code');
    code.textContent = 'graph TD\nA-->C';
    f.clickView(f.pre, 'diagram');
    f.clickView(f.pre, 'code');
    code.textContent = original;
    f.clickView(f.pre, 'diagram');
    finish({ svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>stale C</text></svg>' });
    await Promise.resolve();
    assert.equal(f.pre.querySelector('.mermaid-preview').innerHTML, originalSvg);
    assert.equal(f.manager.mermaidCache.get(f.pre).code, original);
    assert.equal(f.manager.mermaidCache.get(f.pre).svg, originalSvg);
});

test('Download offers PNG and SVG, exports the chosen format and closes the menu', async t => {
    const f = await fixture(t);
    const toggle = f.pre.querySelector('.code-block-download-btn');
    const menu = f.pre.querySelector('.code-block-export-menu');
    const exports = [];
    f.manager._exportMermaidPng = (pre, filename) => exports.push({ pre, filename });
    f.manager._exportMermaidSvg = (pre, filename) => exports.push({ pre, filename });
    assert.equal(menu.hidden, true);
    f.dispatch(toggle, 'click');
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(menu.hidden, false);
    assert.equal(f.focused.getAttribute('data-format'), 'png');
    f.dispatch(menu.querySelector('[data-format="png"]'), 'click');
    assert.equal(exports[0].pre, f.pre);
    assert.equal(exports[0].filename, 'mermaid-diagram.png');
    assert.equal(menu.hidden, true);
    assert.equal(f.focused, toggle);
    f.dispatch(toggle, 'click');
    f.dispatch(menu.querySelector('[data-format="svg"]'), 'click');
    assert.equal(exports[1].filename, 'mermaid-diagram.svg');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
});

test('Download supports keyboard navigation, Escape, outside clicks and focus changes', async t => {
    const f = await fixture(t);
    const toggle = f.pre.querySelector('.code-block-download-btn');
    const menu = f.pre.querySelector('.code-block-export-menu');
    f.manager.focusCodeBlockAction(f.pre, toggle);
    assert.equal(f.dispatch(toggle, 'keydown', { key: 'Enter' }).defaultPrevented, false);
    // Domino does not synthesize the native button click after Enter.
    f.dispatch(toggle, 'click');
    assert.equal(f.focused.getAttribute('data-format'), 'png');
    f.dispatch(menu, 'keydown', { key: 'ArrowDown' });
    assert.equal(f.focused.getAttribute('data-format'), 'svg');
    f.dispatch(menu, 'keydown', { key: 'ArrowDown' });
    assert.equal(f.focused.getAttribute('data-format'), 'png');
    f.dispatch(menu, 'keydown', { key: 'End' });
    assert.equal(f.focused.getAttribute('data-format'), 'svg');
    f.dispatch(menu, 'keydown', { key: 'Home' });
    assert.equal(f.focused.getAttribute('data-format'), 'png');
    f.dispatch(menu, 'keydown', { key: 'Escape' });
    assert.equal(menu.hidden, true);
    assert.equal(f.focused, toggle);
    for (const key of ['Home', 'End']) {
        f.dispatch(toggle, 'keydown', { key });
        assert.equal(menu.hidden, true, `${key} must not open the download menu`);
    }
    assert.equal(f.dispatch(toggle, 'keydown', { key: 'Enter' }).defaultPrevented, false);
    f.dispatch(toggle, 'click');
    assert.equal(f.focused.getAttribute('data-format'), 'png');
    f.dispatch(f.focused, 'keydown', { key: 'ArrowUp' });
    assert.equal(f.focused.getAttribute('data-format'), 'svg');
    f.dispatch(f.editor, 'mousedown');
    assert.equal(menu.hidden, true);
    f.dispatch(toggle, 'click');
    f.dispatch(f.pre.querySelector('.code-block-expand-btn'), 'focusin');
    assert.equal(menu.hidden, true);
});

test('only one download menu opens at a time and rebuilding its toolbar dismisses it', async t => {
    const f = await fixture(t, '<pre><code class="language-mermaid">graph TD\nA--&gt;B</code></pre>' +
        '<pre><code class="language-mermaid">graph TD\nC--&gt;D</code></pre>');
    const second = f.editor.querySelectorAll('pre')[1];
    const firstMenu = f.pre.querySelector('.code-block-export-menu');
    const secondMenu = second.querySelector('.code-block-export-menu');
    f.dispatch(f.pre.querySelector('.code-block-download-btn'), 'click');
    f.dispatch(second.querySelector('.code-block-download-btn'), 'click');
    assert.equal(firstMenu.hidden, true);
    assert.equal(secondMenu.hidden, false);
    f.manager.addCodeBlockControls(second, 'mermaid');
    assert.equal(f.manager.mermaidExportMenu, null);
    assert.equal(second.querySelector('.code-block-export-menu').hidden, true);
});

test('the icon copy button copies source and restores its icon after feedback', async t => {
    const f = await fixture(t);
    const button = f.pre.querySelector('.code-block-copy-btn');
    const writes = [];
    f.manager._writeTextToClipboard = async text => writes.push(text);
    f.dispatch(button, 'click');
    await Promise.resolve();
    assert.deepEqual(writes, ['graph TD\nA-->B']);
    assert.equal(button.getAttribute('data-copy-state'), 'success');
    assert.equal(button.getAttribute('aria-label'), 'Copied!');
    assert.ok(button.querySelector('.md-icon--checkmark'));
    f.manager._resetCopyButtonState(button);
    assert.equal(button.getAttribute('aria-label'), 'Copy source');
    assert.ok(button.querySelector('.md-icon--copy'));
    assert.equal(button.textContent, '');
});

test('code, math and Mermaid use the same icon copy feedback and clipboard bridge', async t => {
    for (const language of ['javascript', 'math', 'mermaid']) {
        await t.test(language, async t => {
            const source = language === 'mermaid' ? 'graph TD\nA-->B\n' : 'x + y\n';
            const f = await fixture(t, `<pre><code class="language-${language}">${source.replace(/>/g, '&gt;')}</code></pre>`);
            const button = f.pre.querySelector('.code-block-copy-btn');
            assert.ok(button.classList.contains('code-block-icon-btn'));
            assert.equal(button.textContent, '');
            assert.ok(button.querySelector('.code-block-toolbar-icon'));
            assert.equal(button.getAttribute('aria-label'), 'Copy source');
            const messages = [];
            f.manager.vscode = { postMessage: message => messages.push(message) };

            f.dispatch(button, 'click');
            assert.equal(button.getAttribute('data-copy-state'), 'busy');
            assert.equal(button.getAttribute('aria-label'), 'Copying...');
            assert.equal(messages.length, 1);
            assert.equal(messages[0].type, 'writeClipboard');
            assert.equal(messages[0].text, source);
            f.manager._handleWindowMessage({ data: {
                type: 'clipboardWriteResult', requestId: messages[0].requestId, success: true,
            } });
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(button.getAttribute('data-copy-state'), 'success');
            assert.equal(button.getAttribute('aria-label'), 'Copied!');
            assert.ok(button.querySelector('.code-block-toolbar-icon'));
            assert.equal(button.textContent, '');

            button.setAttribute('data-copy-reset-at', String(Date.now() - 1));
            f.manager._reconcilePendingCopyButtons();
            assert.equal(button.getAttribute('data-copy-state'), 'idle');
            assert.equal(button.getAttribute('aria-label'), 'Copy source');
        });
    }
});

test('icon copy failures stay labeled and restore the idle icon', async t => {
    const f = await fixture(t, '<pre><code class="language-javascript">x</code></pre>');
    const button = f.pre.querySelector('.code-block-copy-btn');
    t.mock.method(console, 'error', () => {});
    f.manager._writeTextToClipboard = async () => { throw new Error('Clipboard denied'); };
    f.dispatch(button, 'click');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(button.getAttribute('data-copy-state'), 'error');
    assert.equal(button.getAttribute('aria-label'), 'Copy failed');
    assert.ok(button.querySelector('.code-block-toolbar-icon'));
    assert.equal(button.textContent, '');
    f.manager._resetCopyButtonState(button);
    assert.equal(button.getAttribute('data-copy-state'), 'idle');
    assert.equal(button.getAttribute('aria-label'), 'Copy source');
});

test('choosing Mermaid for an existing code block keeps the source visible', async t => {
    const f = await fixture(t, '<pre><code>graph TD\nA--&gt;B</code></pre>');
    f.manager.updateCodeBlockLanguage(f.pre, 'mermaid');
    assert.equal(f.pre.getAttribute('data-mermaid-view'), 'code');
    assert.equal(f.pre.querySelector('code').className, 'language-mermaid');
    assert.equal(f.pre.querySelector('.code-block-preview-toggle').getAttribute('aria-checked'), 'false');
    f.manager.highlightCodeBlocks();
    assert.equal(f.pre.getAttribute('data-mermaid-view'), 'code');
});

test('language changes remove stale Prism classes from PRE while preserving other block metadata', async t => {
    const f = await fixture(t, '<pre class="custom-block" data-example="keep"><code>a</code></pre>');
    global.Prism = prism;
    f.manager.updateCodeBlockLanguage(f.pre, 'javascript');
    assert.equal(f.pre.classList.contains('language-javascript'), true);

    f.manager.updateCodeBlockLanguage(f.pre, 'plaintext');
    assert.equal(f.pre.querySelector('.code-block-language').textContent, 'plaintext');
    assert.equal(f.pre.querySelector('code').className, '');
    assert.equal(Array.from(f.pre.classList).some(name => name.startsWith('language-')), false);
    assert.equal(f.pre.classList.contains('custom-block'), true);
    assert.equal(f.pre.getAttribute('data-example'), 'keep');

    f.manager.updateCodeBlockLanguage(f.pre, 'javascript');
    f.manager.updateCodeBlockLanguage(f.pre, 'mermaid');
    assert.equal(f.pre.querySelector('.code-block-language').textContent, 'mermaid');
    assert.equal(f.pre.querySelector('code').className, 'language-mermaid');
    assert.equal(Array.from(f.pre.classList).some(name => name.startsWith('language-')), false);
    assert.equal(f.pre.classList.contains('custom-block'), true);

    f.manager.updateCodeBlockLanguage(f.pre, 'javascript');
    f.manager.updateCodeBlockLanguage(f.pre, 'python');
    assert.equal(f.pre.classList.contains('language-javascript'), false);
    assert.equal(f.pre.classList.contains('language-python'), true);
    assert.equal(f.pre.querySelector('code').textContent, 'a');
});

test('the display toggle is independent for each block and renders the latest source', async t => {
    const f = await fixture(t,
        '<pre><code class="language-mermaid">graph TD\nA--&gt;B</code></pre>' +
        '<pre><code class="language-mermaid">graph TD\nC--&gt;D</code></pre>');
    f.clickView(f.pre, 'code');
    const second = f.editor.querySelectorAll('pre')[1];
    assert.equal(f.pre.getAttribute('data-mermaid-view'), 'code');
    assert.equal(second.getAttribute('data-mermaid-view'), 'diagram');
    f.pre.querySelector('code').textContent = 'graph TD\nA-->C';
    f.clickView(f.pre, 'diagram');
    assert.equal(f.pre.getAttribute('data-mermaid-view'), 'diagram');
    assert.equal(f.renders.at(-1), 'graph TD\nA-->C');
    assert.equal(f.pre.querySelector('.code-block-preview-toggle').getAttribute('aria-checked'), 'true');
});

test('switching to the diagram clears a caret in the hidden source', async t => {
    const f = await fixture(t);
    f.clickView(f.pre, 'code');
    f.selectCode();
    f.clickView(f.pre, 'diagram');
    assert.equal(f.range, null);
});

test('view changes preserve saved source and do not add Undo entries or clear Redo', async t => {
    const f = await fixture(t);
    const cleaned = f.domUtils.getCleanedHTML();
    assert.equal(cleaned, '<pre><code class="language-mermaid">graph TD\nA--&gt;B</code></pre>');
    f.history.seedState();
    f.history.redoStack.push({ html: 'redo state' });
    f.clickView(f.pre, 'code');
    f.history.commitStateAfterChange();
    assert.equal(f.domUtils.getCleanedHTML(), cleaned);
    assert.equal(f.history.undoStack.length, 1);
    assert.equal(f.history.redoStack.length, 1);
    // Raw history snapshots retain the display choice when their controls rebuild.
    f.editor.innerHTML = f.editor.innerHTML;
    f.manager.highlightCodeBlocks();
    const restored = f.editor.querySelector('pre');
    assert.equal(restored.getAttribute('data-mermaid-view'), 'code');
    assert.equal(restored.querySelector('.code-block-preview-toggle').getAttribute('aria-checked'), 'false');
});

test('switching away from Mermaid removes the toggle and cancels pending rendering', async t => {
    const f = await fixture(t);
    f.manager.highlightSingleCodeBlock(f.pre.querySelector('code'));
    f.manager.updateCodeBlockLanguage(f.pre, 'plaintext');
    assert.equal(f.pre.hasAttribute('data-mermaid-view'), false);
    assert.ok(!f.pre.querySelector('.code-block-view-toggle'));
    assert.ok(!f.pre.querySelector('.mermaid-preview'));
    assert.equal(f.manager.mermaidRenderHandles.has(f.pre), false);
    f.manager.updateCodeBlockLanguage(f.pre, 'mermaid');
    assert.equal(f.pre.getAttribute('data-mermaid-view'), 'code');
});

test('HTML blocks open as highlighted source without creating a preview document', async t => {
    const f = await fixture(t, '<pre><code class="language-html">&lt;h1&gt;Hello&lt;/h1&gt;</code></pre>');
    global.Prism = prism;
    f.manager.highlightCodeBlocks();
    assert.equal(f.pre.getAttribute('data-html-view'), 'code');
    assert.equal(f.pre.querySelector('.code-block-preview-toggle').getAttribute('aria-checked'), 'false');
    assert.equal(f.pre.querySelector('code').textContent, '<h1>Hello</h1>');
    assert.ok(f.pre.querySelector('code .token.tag'));
    assert.ok(!f.pre.querySelector('.html-preview'));
    assert.ok(!f.pre.querySelector('iframe'));
    assert.equal(f.manager._hasExpectedCodeBlockControls(f.pre, 'html'), true);
});

test('HTML preview is opt-in per block, isolated, and refreshed from the latest source', async t => {
    const f = await fixture(t, '<pre><code class="language-html">&lt;h1&gt;Hello&lt;/h1&gt;</code></pre>' +
        '<pre><code class="language-html">&lt;p&gt;Second&lt;/p&gt;</code></pre>');
    const code = f.pre.querySelector('code');
    const toggle = () => f.dispatch(f.pre.querySelector('.code-block-preview-toggle'), 'click');
    f.selectCode();
    toggle();
    assert.equal(f.range, null, 'no caret remains in hidden code');
    assert.equal(f.pre.getAttribute('data-html-view'), 'preview');
    assert.equal(f.pre.querySelector('.code-block-preview-toggle').getAttribute('aria-checked'), 'true');
    assert.equal(f.editor.querySelectorAll('pre')[1].getAttribute('data-html-view'), 'code');
    assert.equal(f.editor.querySelectorAll('.html-preview').length, 1);
    const frame = f.pre.querySelector('iframe');
    assert.equal(frame.getAttribute('sandbox'), '', 'no sandbox capabilities are granted');
    assert.equal(frame.getAttribute('referrerpolicy'), 'no-referrer');
    assert.equal(frame.title, 'HTML preview');
    const previewDocument = domino.createWindow(frame.getAttribute('srcdoc')).document;
    assert.equal(previewDocument.querySelector('h1').textContent, 'Hello');
    assert.match(previewDocument.querySelector('meta[http-equiv]').content, /script-src 'none'/);
    assert.ok(!f.pre.querySelector('h1'), 'rendered HTML never enters the editor DOM');

    toggle();
    assert.equal(f.pre.getAttribute('data-html-view'), 'code');
    assert.ok(!f.pre.querySelector('iframe'), 'turning preview off unloads it');
    code.textContent = '<style>h1 { color: red; }</style>\n<h1>Updated 日本語</h1>\n';
    f.manager.highlightSingleCodeBlock(code);
    assert.ok(!f.pre.querySelector('.html-preview'), 'editing does not enable preview');
    toggle();
    assert.ok(f.pre.querySelector('iframe').getAttribute('srcdoc').includes(code.textContent));
    assert.equal(code.textContent, '<style>h1 { color: red; }</style>\n<h1>Updated 日本語</h1>\n');
});

test('HTML view changes preserve Markdown source and Undo/Redo across control reconstruction', async t => {
    const f = await fixture(t, '<pre><code class="language-html">&lt;div&gt;Hello&lt;/div&gt;\n</code></pre>');
    const cleaned = f.domUtils.getCleanedHTML();
    f.history.seedState();
    f.history.redoStack.push({ html: 'redo state' });
    f.dispatch(f.pre.querySelector('.code-block-preview-toggle'), 'click');
    f.history.commitStateAfterChange();
    assert.equal(f.domUtils.getCleanedHTML(), cleaned);
    assert.equal(f.history.undoStack.length, 1);
    assert.equal(f.history.redoStack.length, 1);
    const frame = f.pre.querySelector('iframe');
    f.manager.addCodeBlockControls(f.pre, 'html');
    assert.ok(f.pre.querySelector('iframe') === frame, 'rebuilding controls keeps the loaded preview');
    assert.equal(f.pre.querySelector('.code-block-preview-toggle').getAttribute('aria-checked'), 'true');

    f.editor.innerHTML = f.editor.innerHTML;
    f.manager.highlightCodeBlocks();
    const restored = f.editor.querySelector('pre');
    assert.equal(restored.getAttribute('data-html-view'), 'preview');
    assert.equal(restored.querySelectorAll('.html-preview').length, 1);
    assert.equal(f.domUtils.getCleanedHTML(), cleaned);
    f.dispatch(restored.querySelector('.code-block-preview-toggle'), 'click');
    f.history.commitStateAfterChange();
    assert.equal(f.history.undoStack.length, 1);
    assert.equal(f.history.redoStack.length, 1);

    // Reopening Markdown carries only source, so HTML defaults back to code.
    f.editor.innerHTML = cleaned;
    f.manager.highlightCodeBlocks();
    assert.equal(f.editor.querySelector('pre').getAttribute('data-html-view'), 'code');
    assert.ok(!f.editor.querySelector('iframe'));
});

test('changing HTML to another language removes its preview and switching back starts with code', async t => {
    const f = await fixture(t, '<pre><code class="language-html">&lt;div&gt;Hello&lt;/div&gt;</code></pre>');
    global.Prism = prism;
    for (const language of ['plaintext', 'xml', 'mermaid', 'math']) {
        f.dispatch(f.pre.querySelector('.code-block-preview-toggle'), 'click');
        f.manager.updateCodeBlockLanguage(f.pre, language);
        assert.equal(f.pre.hasAttribute('data-html-view'), false, language);
        assert.ok(!f.pre.querySelector('.html-preview'), language);
        if (language === 'plaintext' || language === 'xml') {
            assert.ok(!f.pre.querySelector('.code-block-preview-toggle'), language);
        }
        f.manager.updateCodeBlockLanguage(f.pre, 'html');
        assert.equal(f.pre.getAttribute('data-html-view'), 'code', language);
        assert.equal(f.pre.querySelector('.code-block-preview-toggle').getAttribute('aria-checked'), 'false');
        assert.equal(f.pre.querySelector('code').textContent, '<div>Hello</div>');
    }
});

test('restoring a source selection reveals HTML without leaving it hidden behind the preview', async t => {
    const f = await fixture(t, '<pre><code class="language-html">&lt;p&gt;Hello&lt;/p&gt;</code></pre>');
    const code = f.pre.querySelector('code');
    f.dispatch(f.pre.querySelector('.code-block-preview-toggle'), 'click');
    f.manager.revealSelectionSource({ anchorNode: code.firstChild, focusNode: code.firstChild });
    assert.equal(f.pre.getAttribute('data-html-view'), 'code');
    assert.equal(f.pre.querySelector('.code-block-preview-toggle').getAttribute('aria-checked'), 'false');
    assert.ok(!f.pre.querySelector('iframe'));
});

test('Mac Ctrl navigation, host cursorMove, and Escape exit focused code/Mermaid toolbar buttons after Enter', async t => {
    const f = await fixture(t);
    const label = f.pre.querySelector('.code-block-language');
    const toggle = f.pre.querySelector('.code-block-preview-toggle');
    const copy = f.pre.querySelector('.code-block-copy-btn');
    const download = f.pre.querySelector('.code-block-download-btn');
    const expand = f.pre.querySelector('.code-block-expand-btn');
    const menu = f.pre.querySelector('.code-block-export-menu');
    f.document.createRange = () => ({
        selectNode(node) { this.selectedNode = node; },
        setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
        collapse() {},
    });
    const writes = [];
    f.manager._writeTextToClipboard = async text => writes.push(text);
    const recorded = [];
    f.manager.recordCtrlNavHandled = (direction, fromCommand) => recorded.push({ direction, fromCommand });

    // Move across Mermaid actions using Mac Ctrl+F / Ctrl+B and host cursorMove.
    f.dispatch(label, 'keydown', { key: 'f', ctrlKey: true });
    assert.equal(f.focused, toggle);
    assert.equal(f.manager.handleCursorMove('right'), 'handled');
    assert.equal(f.focused, copy);

    // Activate copy button with Enter + click; button stays focused and icon updates in place.
    const iconSpanBefore = copy.querySelector('.code-block-toolbar-icon');
    assert.equal(f.dispatch(copy, 'keydown', { key: 'Enter' }).defaultPrevented, false);
    f.dispatch(copy, 'click');
    await Promise.resolve();
    assert.deepEqual(writes, ['graph TD\nA-->B']);
    assert.equal(copy.querySelector('.code-block-toolbar-icon'), iconSpanBefore);
    assert.equal(f.focused, copy);

    // Ctrl+P / Ctrl+N select the language label and bubble to editor vertical navigation.
    const bubbled = [];
    f.editor.addEventListener('keydown', event => bubbled.push(event.key));
    const ctrlN = f.dispatch(copy, 'keydown', { key: 'n', ctrlKey: true });
    assert.equal(ctrlN.defaultPrevented, false);
    assert.equal(f.focused, f.editor);
    assert.equal(f.range.selectedNode, label);
    assert.equal(bubbled.at(-1), 'n');

    // Host cursorMove up/down also restores label selection and signals vertical navigation.
    f.manager.focusCodeBlockAction(f.pre, copy);
    assert.equal(f.manager.handleCursorMove('up'), 'vertical');
    assert.equal(f.focused, f.editor);
    assert.equal(f.range.selectedNode, label);

    // Open Download menu with Enter, navigate items with Ctrl+N, and exit horizontally with ArrowRight.
    f.manager.focusCodeBlockAction(f.pre, download);
    f.dispatch(download, 'click');
    assert.equal(menu.hidden, false);
    assert.equal(f.focused.getAttribute('data-format'), 'png');
    f.dispatch(f.focused, 'keydown', { key: 'n', ctrlKey: true });
    assert.equal(f.focused.getAttribute('data-format'), 'svg');
    f.dispatch(f.focused, 'keydown', { key: 'ArrowRight' });
    assert.equal(menu.hidden, true);
    assert.equal(f.focused, expand);

    // Escape exits toolbar back to the language label.
    const esc = f.dispatch(expand, 'keydown', { key: 'Escape' });
    assert.equal(esc.defaultPrevented, true);
    assert.equal(f.focused, f.editor);
    assert.equal(f.range.selectedNode, label);
    assert.ok(recorded.some(entry => entry.direction === 'right' && entry.fromCommand === false));
});

test('Front Matter toggle and copy button navigate cleanly without selecting the non-editable label, and toolbar rebuild preserves button focus', async t => {
    const f = await fixture(t, '<pre class="mdw-front-matter" data-mdw-front-matter="yaml"><code class="language-yaml">title: Test\ndate: 2026-12-06\n</code></pre>');
    const label = f.pre.querySelector('.code-block-language');
    const copy = f.pre.querySelector('.code-block-copy-btn');
    const toggle = f.pre.querySelector('.front-matter-toggle');
    assert.ok(toggle);
    assert.equal(f.pre.getAttribute('data-front-matter-collapsed'), 'true');
    assert.equal(f.pre.querySelector('.front-matter-preview').textContent, 'title, date');
    f.document.createRange = () => ({
        selectNode(node) { this.selectedNode = node; },
        setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
        collapse() {},
    });
    f.manager.setFrontMatterCollapsed(f.pre, false);
    f.manager.focusCodeBlockAction(f.pre, copy);

    // Rebuilding controls while copy button is focused preserves focus on the replacement copy button.
    f.manager.addCodeBlockControls(f.pre, 'yaml');
    const rebuiltCopy = f.pre.querySelector('.code-block-copy-btn');
    const rebuiltToggle = f.pre.querySelector('.front-matter-toggle');
    assert.notEqual(rebuiltCopy, copy);
    assert.equal(f.focused, rebuiltCopy);
    assert.equal(f.pre.getAttribute('data-front-matter-collapsed'), 'false');

    // ArrowUp stays on copy button; ArrowLeft moves from copy button to toggle button, and ArrowLeft again stays on toggle.
    f.dispatch(rebuiltCopy, 'keydown', { key: 'ArrowUp' });
    assert.equal(f.focused, rebuiltCopy);
    assert.equal(f.pre.querySelector('.code-block-language').classList.contains('nav-selected'), false);

    f.dispatch(rebuiltCopy, 'keydown', { key: 'ArrowLeft' });
    assert.equal(f.focused, rebuiltToggle);
    f.dispatch(rebuiltToggle, 'keydown', { key: 'ArrowLeft' });
    assert.equal(f.focused, rebuiltToggle);
    f.dispatch(rebuiltToggle, 'keydown', { key: 'ArrowRight' });
    assert.equal(f.focused, rebuiltCopy);

    // ArrowDown, ArrowRight (from copy), and Escape exit into YAML code without adding nav-selected to the Front Matter label.
    for (const key of ['ArrowDown', 'ArrowRight', 'Escape']) {
        f.manager.focusCodeBlockAction(f.pre, rebuiltCopy);
        f.dispatch(rebuiltCopy, 'keydown', { key });
        assert.equal(f.focused, f.editor);
        assert.equal(f.pre.querySelector('.code-block-language').classList.contains('nav-selected'), false);
        assert.equal(f.pre.querySelector('code').contains(f.range.startContainer), true);
    }
    assert.equal(label.getAttribute('data-front-matter-label'), 'true');
});

test('editing a code block language label handles host cursorMove for suggestion navigation and caret stepping', async t => {
    const f = await fixture(t, '<pre><code class="language-javascript">const x = 1;\n</code></pre>');
    const label = f.pre.querySelector('.code-block-language');
    const input = label.__startEditing();
    assert.ok(input);
    let caret = [0, 0];
    input.setSelectionRange = (start, end) => {
        caret = [start, end];
        input.selectionStart = start;
        input.selectionEnd = end;
    };
    input.setSelectionRange(0, 0);
    input.value = 'ja';
    f.dispatch(input, 'input');

    const items = Array.from(f.document.querySelectorAll('.language-suggestion-item'));
    assert.ok(items.length >= 2);
    assert.equal(items[0].classList.contains('selected'), true);
    assert.equal(f.manager.handleCursorMove('down'), 'handled');
    assert.equal(items[1].classList.contains('selected'), true);
    assert.equal(f.manager.handleCursorMove('up'), 'handled');
    assert.equal(items[0].classList.contains('selected'), true);

    assert.equal(f.manager.handleCursorMove('right'), 'handled');
    assert.deepEqual(caret, [1, 1]);
    assert.equal(f.manager.handleCursorMove('left'), 'handled');
    assert.deepEqual(caret, [0, 0]);
});

test('Mermaid initializes with suppressErrorRendering and cleans up body error artifacts on render failure', async t => {
    const f = await fixture(t);
    assert.equal(f.initializations.length, 1);
    assert.equal(f.initializations[0].suppressErrorRendering, true);

    const code = f.pre.querySelector('code');
    const appendLeakedArtifacts = (id) => {
        for (const leakedId of [id, `d${id}`, `i${id}`]) {
            const div = f.document.createElement('div');
            div.id = leakedId;
            div.textContent = 'Syntax error in text';
            f.document.body.appendChild(div);
        }
    };

    // Async rejection (Mermaid v10+ behavior)
    window.mermaid.render = async (id) => {
        appendLeakedArtifacts(id);
        throw new Error('Parse error on line 1');
    };
    code.textContent = 'invalid mermaid syntax';
    f.manager._renderMermaid(f.pre, code);
    await new Promise(resolve => setImmediate(resolve));

    const preview = f.pre.querySelector('.mermaid-preview');
    assert.equal(preview.classList.contains('mermaid-error'), true);
    assert.match(preview.textContent, /Mermaid render error: Parse error on line 1/);
    assert.deepEqual(Array.from(f.document.body.children), [f.editor]);

    // Synchronous throw
    window.mermaid.render = (id) => {
        appendLeakedArtifacts(id);
        throw new Error('Sync parse error');
    };
    code.textContent = 'another invalid diagram';
    f.manager._renderMermaid(f.pre, code);

    assert.equal(preview.classList.contains('mermaid-error'), true);
    assert.match(preview.textContent, /Mermaid render error: Sync parse error/);
    assert.deepEqual(Array.from(f.document.body.children), [f.editor]);
});
