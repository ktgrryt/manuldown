const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const domino = require('@mixmark-io/domino');

const editorSource = fs.readFileSync(path.join(__dirname, '..', 'media', 'editor.js'), 'utf8');

function extractFunction(name) {
    const start = editorSource.indexOf(`    function ${name}(`);
    assert.notEqual(start, -1, `editor.js must define ${name}`);
    const end = editorSource.indexOf('\n    }\n', start);
    return editorSource.slice(start, end + '\n    }'.length);
}

// Domino does not implement Range. The anchor helpers only need caret boundaries.
class TestRange {
    setStart(node, offset) {
        this.startContainer = node;
        this.startOffset = offset;
    }

    setEnd(node, offset) {
        this.endContainer = node;
        this.endOffset = offset;
    }

    collapse() { this.setEnd(this.startContainer, this.startOffset); }

    get collapsed() {
        return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
    }

    get commonAncestorContainer() {
        let node = this.startContainer;
        while (node && node !== this.endContainer && !node.contains(this.endContainer)) node = node.parentNode;
        return node;
    }
}

function createFixture(html) {
    const window = domino.createWindow(`<div id="editor">${html}</div>`);
    const document = window.document;
    const editor = document.getElementById('editor');
    document.createRange = () => new TestRange();
    let range = null;
    const selection = {
        get rangeCount() { return range ? 1 : 0; },
        get isCollapsed() { return !range || range.collapsed; },
        getRangeAt: () => range,
        removeAllRanges() { range = null; },
        addRange(next) { range = next; },
    };
    window.getSelection = () => selection;
    const names = [
        'captureRangeDeleteListAnchor', 'restoreEmptyLineAtRangeDeleteAnchor',
        'getTopLevelLineContainer', 'placeCollapsedCaret',
    ];
    const helpers = new Function('window', 'document', 'Node', 'editor',
        `${names.map(extractFunction).join('\n')}\nreturn {
            capture: captureRangeDeleteListAnchor,
            restore: restoreEmptyLineAtRangeDeleteAnchor,
        };`
    )(window, document, window.Node, editor);
    return {
        editor,
        selection,
        ...helpers,
        select(start, startOffset, end = start, endOffset = startOffset) {
            range = new TestRange();
            range.setStart(start, startOffset);
            range.setEnd(end, endOffset);
            return range;
        },
    };
}

test('deleting a list and its following paragraph keeps the caret before surviving text', () => {
    const f = createFixture('<p>before</p><ul><li>remove</li></ul><p>also remove</p><p>survivor</p><p>last</p>');
    const list = f.editor.querySelector('ul');
    const item = list.firstElementChild;
    const removedParagraph = list.nextSibling;
    const survivor = removedParagraph.nextSibling;
    const last = f.editor.lastChild;
    f.select(item.firstChild, 0, removedParagraph.firstChild, removedParagraph.textContent.length);
    const anchor = f.capture([item]);

    // Native deletion and list pruning remove the anchor's immediate next sibling.
    list.remove();
    removedParagraph.remove();
    f.select(f.editor, 1);
    assert.equal(f.restore(anchor, [item]), true);

    const blank = survivor.previousSibling;
    assert.equal(blank.outerHTML, '<p><br></p>');
    assert.equal(f.editor.lastChild, last);
    assert.equal(f.selection.getRangeAt(0).startContainer, blank);
    assert.equal(f.selection.getRangeAt(0).startOffset, 0);
});

test('range deletion finds the first surviving sibling after several removed paragraphs', () => {
    const f = createFixture('<ul><li>remove</li></ul><p>first</p><p>second</p><p>survivor</p>');
    const list = f.editor.firstChild;
    const item = list.firstElementChild;
    const removedParagraphs = [list.nextSibling, list.nextSibling.nextSibling];
    const survivor = f.editor.lastChild;
    f.select(item.firstChild, 0, removedParagraphs[1].firstChild, removedParagraphs[1].textContent.length);
    const anchor = f.capture([item]);

    list.remove();
    removedParagraphs.forEach(node => node.remove());
    f.select(f.editor, 0);
    assert.equal(f.restore(anchor, [item]), true);

    assert.equal(f.editor.innerHTML, '<p><br></p><p>survivor</p>');
    assert.equal(f.selection.getRangeAt(0).startContainer, survivor.previousSibling);
});

test('deleting only a list retains a blank line in the original list position', () => {
    const f = createFixture('<p>before</p><ul><li>remove</li></ul><p>after</p>');
    const list = f.editor.querySelector('ul');
    const item = list.firstElementChild;
    f.select(item.firstChild, 0, item.firstChild, item.textContent.length);
    const anchor = f.capture([item]);

    list.remove();
    f.select(f.editor, 1);
    assert.equal(f.restore(anchor, [item]), true);

    assert.equal(f.editor.innerHTML, '<p>before</p><p><br></p><p>after</p>');
    assert.equal(f.selection.getRangeAt(0).startContainer, f.editor.childNodes[1]);
});

test('range deletion preserves a native caret in the surviving paragraph before the list', () => {
    const f = createFixture('<p>keep start</p><ul><li>remove</li></ul><p>end</p><p>last</p>');
    const before = f.editor.firstChild;
    const list = f.editor.querySelector('ul');
    const item = list.firstElementChild;
    const removedParagraph = list.nextSibling;
    f.select(before.firstChild, 4, removedParagraph.firstChild, 0);
    const anchor = f.capture([item]);

    // A cross-block deletion merges the remaining suffix into the start paragraph.
    before.firstChild.data = 'keepend';
    list.remove();
    removedParagraph.remove();
    f.select(before.firstChild, 4);
    assert.equal(f.restore(anchor, [item]), false);

    assert.equal(f.editor.innerHTML, '<p>keepend</p><p>last</p>');
    assert.equal(f.selection.getRangeAt(0).startContainer, before.firstChild);
    assert.equal(f.selection.getRangeAt(0).startOffset, 4);
});

test('range deletion preserves a native caret in the surviving paragraph after the list', () => {
    const f = createFixture('<ul><li>remove</li></ul><p>suffix</p><p>last</p>');
    const list = f.editor.firstChild;
    const item = list.firstElementChild;
    const paragraph = list.nextSibling;
    f.select(item.firstChild, 0, paragraph.firstChild, 3);
    const anchor = f.capture([item]);

    list.remove();
    paragraph.firstChild.data = 'fix';
    f.select(paragraph.firstChild, 0);
    assert.equal(f.restore(anchor, [item]), false);

    assert.equal(f.editor.innerHTML, '<p>fix</p><p>last</p>');
    assert.equal(f.selection.getRangeAt(0).startContainer, paragraph.firstChild);
    assert.equal(f.selection.getRangeAt(0).startOffset, 0);
});

test('range deletion without a native range restores before the first surviving following block', () => {
    const f = createFixture('<p>before</p><ul><li>remove</li></ul><p>first</p><p>second</p><p>survivor</p><p>last</p>');
    const list = f.editor.querySelector('ul');
    const item = list.firstElementChild;
    const removedParagraphs = [list.nextSibling, list.nextSibling.nextSibling];
    const survivor = removedParagraphs[1].nextSibling;
    f.select(item.firstChild, 0, removedParagraphs[1].firstChild, removedParagraphs[1].textContent.length);
    const anchor = f.capture([item]);

    list.remove();
    removedParagraphs.forEach(node => node.remove());
    f.selection.removeAllRanges();
    assert.equal(f.restore(anchor, [item]), true);

    assert.equal(f.editor.innerHTML, '<p>before</p><p><br></p><p>survivor</p><p>last</p>');
    assert.equal(f.selection.getRangeAt(0).startContainer, survivor.previousSibling);
});

test('range deletion retains the native empty paragraph without creating a duplicate blank line', () => {
    const f = createFixture('<p>before</p><ul><li>remove</li></ul><p>after</p>');
    const list = f.editor.querySelector('ul');
    const item = list.firstElementChild;
    f.select(item.firstChild, 0, item.firstChild, item.textContent.length);
    const anchor = f.capture([item]);

    const paragraph = f.editor.ownerDocument.createElement('p');
    paragraph.appendChild(f.editor.ownerDocument.createElement('br'));
    list.replaceWith(paragraph);
    f.select(paragraph, 0);
    assert.equal(f.restore(anchor, [item]), false);

    assert.equal(f.editor.innerHTML, '<p>before</p><p><br></p><p>after</p>');
    assert.equal(f.selection.getRangeAt(0).startContainer, paragraph);
    assert.equal(f.selection.getRangeAt(0).startOffset, 0);
});

test('range deletion through the actual document end restores a blank line at the end', () => {
    const f = createFixture('<p>before</p><ul><li>remove</li></ul><p>also remove</p>');
    const list = f.editor.querySelector('ul');
    const item = list.firstElementChild;
    const removedParagraph = list.nextSibling;
    f.select(item.firstChild, 0, removedParagraph.firstChild, removedParagraph.textContent.length);
    const anchor = f.capture([item]);

    list.remove();
    removedParagraph.remove();
    f.select(f.editor, 1);
    assert.equal(f.restore(anchor, [item]), true);

    assert.equal(f.editor.innerHTML, '<p>before</p><p><br></p>');
    assert.equal(f.selection.getRangeAt(0).startContainer, f.editor.lastChild);
    assert.equal(f.selection.getRangeAt(0).startOffset, 0);
});

test('a removed nested mixed list restores before the surviving quote after a removed heading', () => {
    const f = createFixture('<p>before</p><ol><li>parent<ul><li>child<ol><li>deep</li></ol></li></ul></li></ol>' +
        '<h2><strong>remove heading</strong></h2><blockquote><p><em>keep quote</em></p></blockquote><p>last</p>');
    const list = f.editor.querySelector('ol');
    const items = Array.from(list.querySelectorAll('li'));
    const heading = list.nextSibling;
    const quote = heading.nextSibling;
    const quoteHtml = quote.outerHTML;
    const anchor = f.capture(items.slice(1));

    list.remove();
    heading.remove();
    f.selection.removeAllRanges();
    assert.equal(f.restore(anchor, items.slice(1)), true);

    const blank = quote.previousSibling;
    assert.equal(f.editor.innerHTML, `<p>before</p><p><br></p>${quoteHtml}<p>last</p>`);
    assert.equal(f.selection.getRangeAt(0).startContainer, blank);
    assert.equal(f.selection.getRangeAt(0).startOffset, 0);
    assert.equal(quote.outerHTML, quoteHtml);
});

test('range deletion restores before a surviving atomic or structured block without changing it', async t => {
    const blocks = [
        ['image', '<p><a href="photo.png"><img src="photo.png" alt="Photo"></a></p>'],
        ['table', '<table><thead><tr><th>Header</th></tr></thead><tbody><tr><td>Cell</td></tr></tbody></table>'],
        ['math', '<pre><code class="language-math" data-mdw-math-delimiter="$$">x^2\n</code></pre>'],
    ];
    for (const [name, html] of blocks) {
        await t.test(name, () => {
            const f = createFixture(`<ul><li>remove</li></ul><p>also remove</p>${html}<p>last</p>`);
            const list = f.editor.firstChild;
            const item = list.firstElementChild;
            const paragraph = list.nextSibling;
            const survivor = paragraph.nextSibling;
            const survivorHtml = survivor.outerHTML;
            const anchor = f.capture([item]);

            list.remove();
            paragraph.remove();
            f.selection.removeAllRanges();
            assert.equal(f.restore(anchor, [item]), true);

            assert.equal(f.editor.innerHTML, `<p><br></p>${survivorHtml}<p>last</p>`);
            assert.equal(f.selection.getRangeAt(0).startContainer, survivor.previousSibling);
            assert.equal(survivor.outerHTML, survivorHtml);
        });
    }
});

test('range deletion preserves the native caret inside formatted heading text', () => {
    const f = createFixture('<ul><li>remove</li></ul><h2><strong>keep</strong> heading</h2><p>last</p>');
    const list = f.editor.firstChild;
    const item = list.firstElementChild;
    const heading = list.nextSibling;
    const text = heading.querySelector('strong').firstChild;
    const anchor = f.capture([item]);

    list.remove();
    const nativeRange = f.select(text, 2);
    const html = f.editor.innerHTML;
    assert.equal(f.restore(anchor, [item]), false);

    assert.equal(f.editor.innerHTML, html);
    assert.equal(f.selection.getRangeAt(0), nativeRange);
    assert.equal(nativeRange.startContainer, text);
    assert.equal(nativeRange.startOffset, 2);
});

test('range restoration preserves a newer noncollapsed selection across formatted paragraphs and a quote', () => {
    const f = createFixture('<ul><li>remove</li></ul><p><strong>first</strong> paragraph</p>' +
        '<h2>Heading</h2><blockquote><p>last <em>quote</em></p></blockquote>');
    const list = f.editor.firstChild;
    const item = list.firstElementChild;
    const start = f.editor.querySelector('strong').firstChild;
    const end = f.editor.querySelector('em').firstChild;
    const anchor = f.capture([item]);

    list.remove();
    const nativeRange = f.select(start, 2, end, 3);
    const html = f.editor.innerHTML;
    assert.equal(nativeRange.commonAncestorContainer, f.editor);
    assert.equal(f.restore(anchor, [item]), false);

    assert.equal(f.editor.innerHTML, html);
    assert.equal(f.selection.getRangeAt(0), nativeRange);
    assert.equal(nativeRange.startContainer, start);
    assert.equal(nativeRange.startOffset, 2);
    assert.equal(nativeRange.endContainer, end);
    assert.equal(nativeRange.endOffset, 3);
    assert.equal(nativeRange.collapsed, false);
});

test('range restoration does not add a blank line when one selected list item survives', () => {
    const f = createFixture('<p>before</p><ol><li>remove</li><li><strong>surviving suffix</strong></li></ol><p>after</p>');
    const list = f.editor.querySelector('ol');
    const items = Array.from(list.children);
    const anchor = f.capture(items);

    items[0].remove();
    const nativeRange = f.select(f.editor, 1);
    const html = f.editor.innerHTML;
    assert.equal(f.restore(anchor, items), false);

    assert.equal(f.editor.innerHTML, html);
    assert.equal(list.firstElementChild, items[1]);
    assert.equal(f.selection.getRangeAt(0), nativeRange);
});

function createNestedListDeleteFixture(html) {
    const window = domino.createWindow(`<div id="editor">${html}</div>`);
    const document = window.document;
    const editor = document.getElementById('editor');
    document.createRange = () => new TestRange();
    let range = null;
    const selection = {
        get rangeCount() { return range ? 1 : 0; },
        get isCollapsed() { return !range || range.collapsed; },
        getRangeAt: () => range,
        removeAllRanges() { range = null; },
        addRange(next) { range = next; },
    };
    window.getSelection = () => selection;
    const domUtils = {
        getParentElement(node, tagName) {
            let current = node && node.nodeType === window.Node.TEXT_NODE ? node.parentElement : node;
            while (current && current !== editor) {
                if (current.tagName === tagName) return current;
                current = current.parentElement;
            }
            return null;
        },
        getFirstTextNode(root) {
            const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT, null);
            return walker.nextNode();
        },
    };
    const names = [
        'getDirectTextContent', 'listItemHasDirectObject', 'hasDirectTextContent',
        'getNestedListContainerForListItem', 'hasNestedListChild', 'isNodeInsideListItemSublist',
        'getDirectTextNodesForListItem', 'getFirstDirectTextNode', 'getLastDirectTextNode',
        'getLastMeaningfulDirectTextNode', 'getCheckboxInListItemDirectContent', 'hasCheckbox',
        'hasCheckboxAtStart', 'getFirstDirectTextNodeAfterCheckbox',
        'isRangeInListItemDirectContent', 'getDirectNestedListsForListItem',
        'cloneNestedListSnapshots', 'captureListStructureForDelete', 'isBelowNestedList',
        'mergeNestedListsIntoListItem', 'convertEmptiedListItemToIndentWrapper',
        'pruneEmptyListItemsAfterRangeDelete', 'listHasDirectListItems',
        'cleanupEmptyListContainers', 'placeCollapsedCaret',
    ];
    const helpers = new Function('window', 'document', 'Node', 'NodeFilter', 'editor', 'domUtils',
        `const getSelectedListItemsFromRange = () => [];
        const createCollapsedRangeAtElementBoundary = () => null;
        const applySelectionRange = () => false;
        ${names.map(extractFunction).join('\n')}
        return {
            isRangeInListItemDirectContent,
            captureListStructureForDelete,
            pruneEmptyListItemsAfterRangeDelete,
        };`
    )(window, document, window.Node, window.NodeFilter, editor, domUtils);
    return {
        editor,
        selection,
        ...helpers,
        select(start, startOffset, end = start, endOffset = startOffset) {
            range = new TestRange();
            range.setStart(start, startOffset);
            range.setEnd(end, endOffset);
            return range;
        },
    };
}

test('isRangeInListItemDirectContent and captureListStructureForDelete reject cross-sublist selections', () => {
    const f = createNestedListDeleteFixture('<ul><li>aaa</li><li>bbb<ul><li>ccc</li><li>ddd</li></ul></li></ul>');
    const [aaa, bbb] = Array.from(f.editor.querySelector('ul').children);
    const [ccc] = Array.from(bbb.querySelector('ul').children);

    // Strictly inside bbb direct text -> true and snapshots nested list.
    const directRange = f.select(bbb.firstChild, 0, bbb.firstChild, 3);
    assert.equal(f.isRangeInListItemDirectContent(directRange, bbb), true);
    assert.equal(f.captureListStructureForDelete(directRange)?.length, 1);

    // Crossing from bbb into nested ccc -> false and must not snapshot ccc/ddd.
    const crossChildRange = f.select(bbb.firstChild, 0, ccc.firstChild, 3);
    assert.equal(f.isRangeInListItemDirectContent(crossChildRange, bbb), false);
    assert.equal(f.captureListStructureForDelete(crossChildRange), null);

    // Spanning the parent LI past its nested UL -> false.
    const spanParentRange = f.select(bbb, 0, bbb, bbb.childNodes.length);
    assert.equal(f.isRangeInListItemDirectContent(spanParentRange, bbb), false);
    assert.equal(f.captureListStructureForDelete(spanParentRange), null);

    // Crossing from sibling aaa into bbb -> false.
    const crossSiblingRange = f.select(aaa.firstChild, 1, bbb.firstChild, 2);
    assert.equal(f.isRangeInListItemDirectContent(crossSiblingRange, bbb), false);
    assert.equal(f.captureListStructureForDelete(crossSiblingRange), null);
});

test('pruneEmptyListItemsAfterRangeDelete merges emptied parent sublists, wraps top-level, and preserves unselected parents and images', () => {
    // 1. Emptied directly-selected parent merges surviving child into previous sibling and moves caret there.
    let f = createNestedListDeleteFixture('<ul><li>aaa</li><li><br><ul><li>ddd</li></ul></li></ul>');
    let [aaa, bbb] = Array.from(f.editor.querySelector('ul').children);
    f.select(bbb, 0);
    assert.equal(f.pruneEmptyListItemsAfterRangeDelete([bbb], [bbb]), true);
    assert.equal(f.editor.innerHTML, '<ul><li>aaa<ul><li>ddd</li></ul></li></ul>');
    assert.equal(f.selection.getRangeAt(0).startContainer, aaa.firstChild);
    assert.equal(f.selection.getRangeAt(0).startOffset, 3);

    // 2. Emptied top-level parent without previous sibling becomes an indent wrapper with caret at first child.
    f = createNestedListDeleteFixture('<ul><li><br><ul><li>ddd</li></ul></li></ul>');
    [bbb] = Array.from(f.editor.querySelector('ul').children);
    const ddd = bbb.querySelector('li');
    f.select(bbb, 0);
    assert.equal(f.pruneEmptyListItemsAfterRangeDelete([bbb], [bbb]), true);
    assert.equal(bbb.getAttribute('data-mdw-indent-wrapper'), 'true');
    assert.equal(bbb.classList.contains('nested-list-only'), true);
    assert.equal(f.selection.getRangeAt(0).startContainer, ddd.firstChild);
    assert.equal(f.selection.getRangeAt(0).startOffset, 0);

    // 3. Unselected empty parent with surviving child is NOT removed when only a child was selected.
    f = createNestedListDeleteFixture('<ul><li>aaa</li><li data-preserve-empty="true">&nbsp;<ul><li><br></li><li>eee</li></ul></li></ul>');
    const [, emptyParent] = Array.from(f.editor.querySelector('ul').children);
    const [removedChild] = Array.from(emptyParent.querySelector('ul').children);
    f.select(removedChild, 0);
    assert.equal(f.pruneEmptyListItemsAfterRangeDelete([emptyParent, removedChild], [removedChild]), true);
    assert.equal(emptyParent.isConnected, true);
    assert.equal(emptyParent.getAttribute('data-preserve-empty'), 'true');
    assert.equal(emptyParent.querySelectorAll('li').length, 1);

    // 4. List item with direct image is not pruned even when it has no direct text.
    f = createNestedListDeleteFixture('<ul><li>aaa</li><li><img src="x.png"></li></ul>');
    const [, imageItem] = Array.from(f.editor.querySelector('ul').children);
    assert.equal(f.pruneEmptyListItemsAfterRangeDelete([imageItem], [imageItem]), false);
    assert.equal(imageItem.isConnected, true);
});

test('empty task parent with nested task items serializes and roundtrips without corrupting the checkbox', () => {
    const Module = require('node:module');
    const { uri } = require('./helpers/pdf-modules');
    const original = Module._load;
    const vscode = {
        Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(base.path, ...parts)) },
        ExtensionMode: { Production: 1, Development: 2 },
        workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
    };
    Module._load = (name, ...args) => (name === 'vscode' ? vscode : original.call(this, name, ...args));
    try {
        const { MarkdownEditorProvider } = require('../out/editor/MarkdownEditorProvider');
        const { MarkdownDocument } = require('../out/editor/MarkdownDocument');
        const provider = new MarkdownEditorProvider({ extensionUri: uri(path.resolve(__dirname, '..')), extensionMode: 2 });
        const origMd = '- [ ] aaa\n- [ ] bbb\n  - [ ] ccc\n  - [ ] ddd\n';
        const cleanedHtml = '<ul><li data-mdw-source-indent="0" data-mdw-list-marker="-"><input type="checkbox">aaa</li>' +
            '<li data-mdw-source-indent="0" data-mdw-list-marker="-" data-preserve-empty="true"><input type="checkbox">' +
            '<ul><li data-mdw-source-indent="2" data-mdw-list-marker="-"><input type="checkbox">ddd</li></ul></li></ul>';
        const md = provider.htmlToMarkdown(cleanedHtml, { uri: uri('/workspace/notes.md'), getText: () => origMd });
        assert.equal(md, '- [ ] aaa\n- [ ] \n  - [ ] ddd\n');
        const reopened = new MarkdownDocument({ uri: uri('/workspace/notes.md'), getText: () => md }).toHtml();
        assert.equal((reopened.match(/type="checkbox"/g) || []).length, 3);

        const nbspHtml = cleanedHtml.replace('<input type="checkbox"><ul>', '<input type="checkbox">&nbsp;<ul>');
        const nbspMd = provider.htmlToMarkdown(nbspHtml, { uri: uri('/workspace/notes.md'), getText: () => origMd });
        assert.ok(!nbspMd.includes('- &nbsp;'), `must not emit non-task empty marker: ${nbspMd}`);
        const reopenedNbsp = new MarkdownDocument({ uri: uri('/workspace/notes.md'), getText: () => nbspMd }).toHtml();
        assert.equal((reopenedNbsp.match(/type="checkbox"/g) || []).length, 3);
    } finally {
        Module._load = original;
    }
});
