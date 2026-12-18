const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');

const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const readModule = name => fs.readFileSync(path.join(__dirname, '..', 'media/modules', name), 'utf8');
const foldModule = import(moduleUrl(readModule('HeadingFoldManager.js')));
const domUtilsModule = import(moduleUrl(readModule('DOMUtils.js')));
const tocModule = import(moduleUrl(readModule('TableOfContentsManager.js')
    .replace("'./MarkdownHeadingSlug.js'", JSON.stringify(moduleUrl(readModule('MarkdownHeadingSlug.js'))))));

const DOCUMENT = '<h1>Title</h1><p>intro</p>' +
    '<h2>A</h2><p>a1</p><h3>A1</h3><p>a11</p><h4>A1a</h4><p>deep</p>' +
    '<h2>B</h2><p>b1</p><h2>C</h2>';

async function fixture(html = DOCUMENT, options = {}) {
    const { HeadingFoldManager } = await foldModule;
    const window = domino.createWindow(`<div id="editor">${html}</div>`);
    const editor = window.document.getElementById('editor');
    const changes = [];
    const manager = new HeadingFoldManager(editor, { onDidChange: keys => changes.push(keys), ...options });
    const heading = text => Array.from(editor.children).find(node => /^H[1-6]$/.test(node.tagName) && node.textContent === text);
    const hidden = () => Array.from(editor.children)
        .filter(node => node.classList.contains('mdw-heading-fold-hidden'))
        .map(node => node.textContent);
    const folded = () => Array.from(editor.querySelectorAll('[data-mdw-heading-folded]')).map(node => node.textContent);
    const caret = node => ({ rangeCount: 1, isCollapsed: true, getRangeAt: () => ({ startContainer: node }) });
    return { window, editor, manager, heading, hidden, folded, changes, caret };
}

test('a fold hides the heading\'s section up to the next heading of the same or a higher level', async () => {
    const { manager, heading, hidden, folded } = await fixture();

    assert.equal(manager.toggle(heading('A')), true);
    assert.deepEqual(folded(), ['A']);
    assert.deepEqual(hidden(), ['a1', 'A1', 'a11', 'A1a', 'deep']);

    assert.equal(manager.toggle(heading('A')), true);
    assert.deepEqual(folded(), []);
    assert.deepEqual(hidden(), []);

    // H4 is a fold origin too, and its section ends at the next H2.
    manager.toggle(heading('A1a'));
    assert.deepEqual(hidden(), ['deep']);
    manager.toggle(heading('A1a'));

    // An H1 folds everything below it, including the following H2 sections.
    manager.toggle(heading('Title'));
    assert.deepEqual(hidden(), ['intro', 'A', 'a1', 'A1', 'a11', 'A1a', 'deep', 'B', 'b1', 'C']);
});

test('a nested fold survives folding and unfolding its parent', async () => {
    const { manager, heading, hidden, folded } = await fixture();

    manager.toggle(heading('A1'));
    assert.deepEqual(hidden(), ['a11', 'A1a', 'deep']);
    manager.toggle(heading('A'));
    assert.deepEqual(folded(), ['A', 'A1']);
    assert.deepEqual(hidden(), ['a1', 'A1', 'a11', 'A1a', 'deep']);

    manager.toggle(heading('A'));
    assert.deepEqual(folded(), ['A1']);
    assert.deepEqual(hidden(), ['a11', 'A1a', 'deep']);
});

test('a heading with nothing under it cannot be folded, and a fold that becomes empty is released', async () => {
    const { manager, heading, folded, editor } = await fixture();

    assert.equal(manager.toggle(heading('C')), false);
    assert.deepEqual(folded(), []);

    manager.toggle(heading('B'));
    assert.deepEqual(folded(), ['B']);
    editor.removeChild(heading('B').nextElementSibling);
    manager.refresh();
    assert.deepEqual(folded(), []);
});

test('only top-level headings fold, and stray fold state below the top level is removed', async () => {
    const { manager, editor, hidden } = await fixture(
        '<h2>A</h2><blockquote><h3>Quoted</h3><p class="mdw-heading-fold-hidden">pasted</p></blockquote><p>a1</p>'
    );
    const quoted = editor.querySelector('blockquote h3');

    assert.equal(manager.isFoldableHeading(quoted), false);
    assert.equal(manager.toggle(quoted), false);
    quoted.setAttribute('data-mdw-heading-folded', 'true');

    manager.refresh();
    assert.equal(quoted.hasAttribute('data-mdw-heading-folded'), false);
    assert.equal(editor.querySelector('blockquote p').hasAttribute('class'), false);
    assert.deepEqual(hidden(), []);
});

test('editor UI elements at the top level are neither hidden nor counted as section content', async () => {
    const ui = '<div class="md-table-insert-line vertical" data-exclude-from-markdown="true"></div>';
    const { manager, editor, heading, hidden } = await fixture(`<h2>A</h2><p>a1</p><h2>B</h2>${ui}`);

    // Only the insert line follows B, so B has nothing to fold.
    assert.equal(manager.toggle(heading('B')), false);

    manager.toggle(heading('A'));
    assert.deepEqual(hidden(), ['a1']);
    editor.insertBefore(editor.lastElementChild, heading('B'));
    manager.refresh();
    assert.equal(editor.querySelector('.md-table-insert-line').classList.contains('mdw-heading-fold-hidden'), false);
});

test('reveal opens every fold that hides a block and leaves unrelated folds alone', async () => {
    const { manager, heading, hidden, folded, editor } = await fixture();
    manager.toggle(heading('A1a'));
    manager.toggle(heading('A1'));
    manager.toggle(heading('A'));
    manager.toggle(heading('B'));
    assert.deepEqual(folded(), ['A', 'A1', 'A1a', 'B']);

    const deep = Array.from(editor.children).find(node => node.textContent === 'deep');
    assert.equal(manager.isHidden(deep.firstChild), true);
    assert.equal(manager.reveal(deep.firstChild), true);
    assert.deepEqual(folded(), ['B']);
    assert.deepEqual(hidden(), ['b1']);

    // A visible block needs nothing opened.
    assert.equal(manager.reveal(deep), false);

    // Revealing a hidden heading opens its ancestors, not the heading's own fold.
    manager.toggle(heading('A1'));
    manager.toggle(heading('A'));
    manager.reveal(heading('A1'));
    assert.deepEqual(folded(), ['A1', 'B']);
});

test('capture and restore carry folds across a rebuilt document by level, text and occurrence', async () => {
    const html = '<h2>Notes</h2><p>one</p><h2>Notes</h2><p>two</p><h3>Notes</h3><p>three</p>';
    const first = await fixture(html);
    const headings = Array.from(first.editor.querySelectorAll('h2, h3'));
    first.manager.toggle(headings[1]);
    assert.deepEqual(first.hidden(), ['two', 'Notes', 'three']);
    const keys = first.manager.capture();
    assert.deepEqual(keys, ['1:h2:Notes']);

    const second = await fixture(html);
    second.editor.firstElementChild.setAttribute('data-mdw-heading-folded', 'true');
    second.manager.restore(keys);
    assert.deepEqual(second.manager.capture(), keys);
    assert.deepEqual(second.hidden(), ['two', 'Notes', 'three']);

    // Unknown or malformed keys fold nothing.
    second.manager.restore(['9:h2:Missing', 42, null]);
    assert.deepEqual(second.hidden(), []);
    second.manager.restore(undefined);
    assert.deepEqual(second.hidden(), []);
});

test('onDidChange reports the folded headings only when the set changes', async () => {
    const { manager, heading, changes } = await fixture();

    manager.refresh();
    assert.deepEqual(changes, []);
    manager.toggle(heading('A'));
    manager.refresh();
    assert.deepEqual(changes, [['0:h2:A']]);
    manager.toggle(heading('A'));
    assert.deepEqual(changes, [['0:h2:A'], []]);
});

test('a caret that lands in a folded section opens it unless an arrow key carried it there', async () => {
    let clock = 1000;
    const { manager, heading, hidden, editor, caret } = await fixture(DOCUMENT, { now: () => clock });
    const a1 = Array.from(editor.children).find(node => node.textContent === 'a1');
    const placed = [];
    manager.placeCaret = (_selection, block, atStart) => placed.push([block.textContent, atStart]);

    // Search, Undo or typing put the caret there: show it.
    manager.toggle(heading('A'));
    assert.equal(manager.normalizeCaret(caret(a1.firstChild)), true);
    assert.deepEqual(hidden(), []);

    // Arrow keys step over the fold: forward to the next heading, backward to the folded one.
    manager.toggle(heading('A'));
    manager.noteNavigation('down');
    assert.equal(manager.normalizeCaret(caret(a1.firstChild)), true);
    manager.noteNavigation('up');
    assert.equal(manager.normalizeCaret(caret(a1.firstChild)), true);
    assert.deepEqual(placed, [['B', true], ['A', false]]);
    assert.deepEqual(hidden(), ['a1', 'A1', 'a11', 'A1a', 'deep']);

    // A stale key press no longer counts as navigation.
    manager.noteNavigation('down');
    clock += 5000;
    manager.normalizeCaret(caret(a1.firstChild));
    assert.deepEqual(hidden(), []);

    // A visible caret and a range selection are left alone.
    manager.toggle(heading('A'));
    assert.equal(manager.normalizeCaret(caret(heading('A').firstChild)), false);
    assert.equal(manager.normalizeCaret({ rangeCount: 1, isCollapsed: false, getRangeAt: () => ({ startContainer: a1.firstChild }) }), false);
    assert.deepEqual(hidden(), ['a1', 'A1', 'a11', 'A1a', 'deep']);
});

test('the toggle is hit only in the gutter left of a visible top-level heading', async () => {
    const { manager, heading, editor, hidden } = await fixture();
    const target = heading('A');
    target.getBoundingClientRect = () => ({ left: 20, top: 100, right: 800, bottom: 130 });
    const event = (node, clientX, button = 0) => {
        const calls = [];
        return {
            target: node, clientX, button, calls,
            preventDefault: () => calls.push('preventDefault'),
            stopImmediatePropagation: () => calls.push('stop'),
        };
    };

    // Inside the heading box the click belongs to the text.
    const inside = event(target, 60);
    assert.equal(manager.handleMouseDown(inside), false);
    assert.deepEqual(inside.calls, []);

    // Other buttons and non-heading targets never toggle.
    assert.equal(manager.handleMouseDown(event(target, 8, 2)), false);
    const paragraph = Array.from(editor.children).find(node => node.textContent === 'a1');
    paragraph.getBoundingClientRect = () => ({ left: 20 });
    assert.equal(manager.handleMouseDown(event(paragraph, 8)), false);
    assert.deepEqual(hidden(), []);

    const gutter = event(target, 8);
    assert.equal(manager.handleMouseDown(gutter), true);
    assert.deepEqual(gutter.calls, ['preventDefault', 'stop']);
    assert.deepEqual(hidden(), ['a1', 'A1', 'a11', 'A1a', 'deep']);

    assert.equal(manager.handleMouseDown(event(target, 8)), true);
    assert.deepEqual(hidden(), []);

    // While the document is being replaced the toggle is inert.
    const blocked = await fixture(DOCUMENT, { isBlocked: () => true });
    const blockedHeading = blocked.heading('A');
    blockedHeading.getBoundingClientRect = () => ({ left: 20 });
    assert.equal(blocked.manager.handleMouseDown(event(blockedHeading, 8)), false);
});

test('fold state never reaches the saved HTML or the Undo comparison', async () => {
    const { DOMUtils } = await domUtilsModule;
    const { manager, heading, editor, window } = await fixture('<h2 class="x">A</h2><p>a1</p><p class="keep">a2</p><h2>B</h2>');
    manager.toggle(heading('A'));
    assert.match(editor.innerHTML, /data-mdw-heading-folded/);
    assert.match(editor.innerHTML, /mdw-heading-fold-hidden/);

    const previous = { Node: global.Node, document: global.document };
    global.Node = window.Node;
    global.document = window.document;
    // domino's tag-name collections have no forEach; browsers' NodeLists do.
    const nodeListPrototype = Object.getPrototypeOf(editor.querySelectorAll('p'));
    const previousForEach = nodeListPrototype.forEach;
    nodeListPrototype.forEach = Array.prototype.forEach;
    try {
        const domUtils = new DOMUtils(editor);
        const expected = '<h2 class="x">A</h2><p>a1</p><p class="keep">a2</p><h2>B</h2>';
        assert.equal(domUtils.getCleanedHTML(), expected);
        assert.equal(domUtils.getCleanedHTML({ historyComparable: true }), expected);
    } finally {
        global.Node = previous.Node;
        global.document = previous.document;
        if (previousForEach === undefined) delete nodeListPrototype.forEach;
        else nodeListPrototype.forEach = previousForEach;
    }
    // Cleaning works on a clone; the live view stays folded.
    assert.equal(manager.isFolded(heading('A')), true);
});

test('the sidebar skips hidden headings for the active item and opens a fold before scrolling to one', async () => {
    const { TableOfContentsManager } = await tocModule;
    const { manager, heading, editor, window, hidden } = await fixture();
    const document = window.document;
    const tocContainer = document.createElement('div');
    const tocContent = document.createElement('div');
    tocContainer.appendChild(tocContent);
    document.body.appendChild(tocContainer);
    document.body.dataset = {};
    const createElement = document.createElement.bind(document);
    document.createElement = tagName => {
        const element = createElement(tagName);
        if (!element.dataset) element.dataset = {};
        return element;
    };
    Object.defineProperties(editor, { clientWidth: { value: 600 }, clientHeight: { value: 400 }, scrollHeight: { value: 2000 } });
    editor.scrollTop = 0;
    editor.getBoundingClientRect = () => ({ top: 0, bottom: 400, height: 400 });
    Array.from(editor.querySelectorAll('h1, h2, h3, h4')).forEach((node, index) => {
        // A hidden heading has no box: the browser reports zeros for it.
        node.getBoundingClientRect = () => manager.isHidden(node)
            ? { top: 0, bottom: 0, height: 0 }
            : { top: index * 100 - editor.scrollTop, bottom: index * 100 - editor.scrollTop + 24, height: 24 };
    });
    tocContent.getBoundingClientRect = () => ({ top: 0, bottom: 300, height: 300 });
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, height: 0 });

    const globals = ['window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame'];
    const previous = Object.fromEntries(globals.map(name => [name, global[name]]));
    Object.assign(global, { window, document, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });
    try {
        const toc = new TableOfContentsManager(editor, tocContainer, tocContent, null, {
            scrollDuration: 0,
            isHeadingHidden: node => manager.isHidden(node),
            revealHeading: node => manager.reveal(node),
        });
        toc.update();
        const texts = () => toc.headings.map(node => node.textContent);
        assert.deepEqual(texts(), ['Title', 'A', 'A1', 'A1a', 'B', 'C']);

        manager.toggle(heading('A'));
        toc.refreshHeadingPositions();
        assert.deepEqual(toc.headingTops, [0, 100, null, null, 400, 500]);

        // Scrolled just past A: the hidden A1/A1a must not take over or end the scan early.
        editor.scrollTop = 150;
        toc.updateActiveFromScroll(true);
        assert.equal(texts()[toc.activeIndex], 'A');
        editor.scrollTop = 420;
        toc.updateActiveFromScroll(true);
        assert.equal(texts()[toc.activeIndex], 'B');

        // Choosing a hidden heading in the sidebar opens the fold, then scrolls to it.
        toc.scrollToHeading(heading('A1'));
        assert.deepEqual(hidden(), []);
        assert.equal(editor.scrollTop, 200);
    } finally {
        Object.assign(global, previous);
    }
});
