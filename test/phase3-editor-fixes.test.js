const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const domino = require('@mixmark-io/domino');

function importModule(relativePath) {
    return import(pathToFileURL(path.join(__dirname, '..', relativePath)).href);
}

function makeFakeRange() {
    const range = {
        startContainer: null,
        startOffset: 0,
        endContainer: null,
        endOffset: 0,
        commonAncestorContainer: null,
        collapsed: true,
        setStart(node, offset) {
            range.startContainer = node;
            range.startOffset = offset;
            range.commonAncestorContainer = node;
        },
        setEnd(node, offset) {
            range.endContainer = node;
            range.endOffset = offset;
        },
        selectNodeContents(node) {
            range.startContainer = node;
            range.startOffset = 0;
            range.endContainer = node;
            range.endOffset = node.childNodes.length;
            range.commonAncestorContainer = node;
            range.collapsed = false;
        },
        collapse(toStart) {
            if (toStart) {
                range.endContainer = range.startContainer;
                range.endOffset = range.startOffset;
            } else {
                range.startContainer = range.endContainer;
                range.startOffset = range.endOffset;
            }
            range.collapsed = true;
        },
    };
    return range;
}

test('ToolbarManager.formatBlock dispatches an input event when replacing an existing heading', async () => {
    const { ToolbarManager } = await importModule('media/modules/ToolbarManager.js');
    const win = domino.createWindow('<div id="editor" contenteditable="true"><h1>Title</h1></div>');
    const editor = win.document.getElementById('editor');
    const h1 = editor.querySelector('h1');
    win.document.createRange = makeFakeRange;

    const prevWindow = global.window;
    const prevDocument = global.document;
    const prevNode = global.Node;
    const prevEvent = global.Event;
    let activeRange = makeFakeRange();
    activeRange.setStart(h1.firstChild, 2);
    activeRange.collapse(true);
    const mockSelection = {
        get rangeCount() { return activeRange ? 1 : 0; },
        getRangeAt() { return activeRange; },
        removeAllRanges() { activeRange = null; },
        addRange(r) { activeRange = r; },
    };
    win.getSelection = () => mockSelection;
    global.window = win;
    global.document = win.document;
    global.Node = win.Node;
    global.Event = win.Event;

    let inputEvents = 0;
    editor.addEventListener('input', () => { inputEvents++; });

    try {
        const manager = new ToolbarManager(editor, {}, {}, {}, null, null, null, null);
        manager.formatBlock('h2');
        assert.equal(editor.querySelector('h2')?.textContent, 'Title');
        assert.equal(inputEvents, 1, 'replacing H1 with H2 must dispatch an input event');

        manager.formatBlock('p');
        assert.equal(editor.querySelector('p')?.textContent, 'Title');
        assert.equal(inputEvents, 2, 'replacing H2 with P must dispatch an input event');
    } finally {
        global.window = prevWindow;
        global.document = prevDocument;
        global.Node = prevNode;
        global.Event = prevEvent;
    }
});

test('TableOfContentsManager hides empty-only headings and preserves original background on rapid clicks', async () => {
    const { TableOfContentsManager } = await importModule('media/modules/TableOfContentsManager.js');
    const win = domino.createWindow(
        '<div id="editor"><h1>   </h1></div>' +
        '<div id="toc" class="hidden"><div id="toc-content"></div></div>'
    );
    const editor = win.document.getElementById('editor');
    const tocContainer = win.document.getElementById('toc');
    const tocContent = win.document.getElementById('toc-content');
    win.document.body.dataset = {};

    const prevWindow = global.window;
    const prevDocument = global.document;
    const prevRaf = global.requestAnimationFrame;
    const prevCancelRaf = global.cancelAnimationFrame;
    global.window = win;
    global.document = win.document;
    global.requestAnimationFrame = () => 1;
    global.cancelAnimationFrame = () => {};
    editor.getBoundingClientRect = () => ({ top: 0, height: 400 });

    try {
        const toc = new TableOfContentsManager(editor, tocContainer, tocContent, { scrollDuration: 0 });
        toc.update();
        assert.equal(tocContainer.classList.contains('hidden'), true);
        assert.equal(tocContainer.classList.contains('no-headings'), true);

        const h1 = editor.querySelector('h1');
        h1.textContent = 'Section';
        h1.getBoundingClientRect = () => ({ top: 50, height: 24 });
        h1.style.backgroundColor = 'rgb(10, 20, 30)';

        const timers = [];
        const prevSetTimeout = global.setTimeout;
        const prevClearTimeout = global.clearTimeout;
        global.setTimeout = (fn) => {
            const entry = { fn, cleared: false };
            timers.push(entry);
            return entry;
        };
        global.clearTimeout = (entry) => { if (entry) entry.cleared = true; };

        try {
            toc.scrollToHeading(h1);
            assert.equal(h1.style.backgroundColor, 'var(--vscode-editor-findMatchHighlightBackground)');
            toc.scrollToHeading(h1);
            assert.equal(timers[0].cleared, true);
            for (let i = 0; i < timers.length; i++) {
                if (!timers[i].cleared) timers[i].fn();
            }
            assert.equal(h1.style.backgroundColor, 'rgb(10, 20, 30)');
        } finally {
            global.setTimeout = prevSetTimeout;
            global.clearTimeout = prevClearTimeout;
        }
    } finally {
        global.window = prevWindow;
        global.document = prevDocument;
        global.requestAnimationFrame = prevRaf;
        global.cancelAnimationFrame = prevCancelRaf;
    }
});
