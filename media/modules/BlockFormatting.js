// @ts-nocheck
/**
 * Headings and lists for a selection across blocks.
 *
 * The browser's own commands join, reorder, or delete text for some of these
 * selections. Here every selected block is converted where it stands.
 */

const LINE_BLOCKS = 'p, div, h1, h2, h3, h4, h5, h6, li';
const BLOCKS = `${LINE_BLOCKS}, ul, ol, pre, table, blockquote, hr`;
const NOT_FORMATTED = 'pre, table, .mdw-callout-title, [data-exclude-from-markdown="true"]';
const OBJECTS = '[data-mdw-math], [data-mdw-footnote-ref], [data-mdw-opaque-source]';
const CHECKBOX = ':scope > input[type="checkbox"], :scope > p:first-child > input[type="checkbox"]';

const isList = node => node?.nodeType === 1 && (node.tagName === 'UL' || node.tagName === 'OL');
const elementOf = node => node?.nodeType === 1 ? node : node?.parentElement;

export class BlockFormatting {
    constructor(editor, { createCheckbox, outdentListItem, unwrapItemText } = {}) {
        this.editor = editor;
        this.createCheckbox = createCheckbox;
        this.outdentListItem = outdentListItem;
        this.unwrapItemText = unwrapItemText;
    }

    /**
     * The selection's range if the browser's commands cannot format its blocks:
     * they also split or delete formulas, notes, and inline HTML.
     */
    getRange() {
        const across = this.getRangeAcrossBlocks();
        if (across) return across;
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const block = range && this.editor.contains(range.startContainer) ? this._getBlock(range) : null;
        return block && this._hasObject(block) ? range : null;
    }

    /**
     * The selection's range if it is in a list item, but not in the item's
     * first line of text. The browser would add an empty item to the list.
     */
    getRangeInItemBody() {
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (!range || !this.editor.contains(range.startContainer)) return null;
        const block = elementOf(range.startContainer).closest(LINE_BLOCKS);
        const item = block?.tagName === 'LI' ? null : block?.closest('li');
        if (!item || block.closest(NOT_FORMATTED)) return null;
        const first = Array.from(item.childNodes).find(node => node.nodeType === 1 || /\S/.test(node.textContent));
        return first === block ? null : range;
    }

    /** The selection's range if it starts and ends in different blocks. */
    getRangeAcrossBlocks() {
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (!range || range.collapsed ||
            !this.editor.contains(range.startContainer) || !this.editor.contains(range.endContainer)) return null;
        const start = elementOf(range.startContainer).closest(LINE_BLOCKS);
        return start && start === elementOf(range.endContainer).closest(LINE_BLOCKS) ? null : range;
    }

    /** Paragraphs, headings, and list items that have selected content. */
    getSelectedBlocks(range) {
        const line = elementOf(range.startContainer).closest(LINE_BLOCKS);
        if (line && line === elementOf(range.endContainer).closest(LINE_BLOCKS)) {
            const block = this._getBlock(range);
            return block && !block.closest(NOT_FORMATTED) ? [block] : [];
        }
        return Array.from(this.editor.querySelectorAll(LINE_BLOCKS)).filter(block => {
            if (!range.intersectsNode(block) || block.closest(NOT_FORMATTED) ||
                block.closest('[contenteditable]')?.getAttribute('contenteditable') === 'false') return false;
            if (block.tagName !== 'LI' && block.parentElement.closest('li')) return false;
            if (block.tagName === 'DIV' && (block.attributes.length || block.querySelector(BLOCKS))) return false;

            // The selection may only touch the edge of its first or last block.
            const selected = document.createRange();
            selected.selectNodeContents(block);
            const nestedList = Array.from(block.children).find(isList);
            if (nestedList) selected.setEndBefore(nestedList);
            if (selected.compareBoundaryPoints(Range.START_TO_START, range) < 0) {
                selected.setStart(range.startContainer, range.startOffset);
            }
            if (selected.compareBoundaryPoints(Range.END_TO_END, range) > 0) {
                selected.setEnd(range.endContainer, range.endOffset);
            }
            if (selected.collapsed) return false;
            const content = selected.cloneContents();
            return /[^\s\u200B\u2060\uFEFF]/.test(content.textContent) ||
                !!content.querySelector('img, [data-mdw-math], [data-mdw-footnote-ref]');
        });
    }

    /** The heading level that all selected blocks have, such as "h2". */
    getHeading(range) {
        const tags = new Set(this.getSelectedBlocks(range).map(block => block.tagName));
        const [tag] = tags;
        return tags.size === 1 && /^H[1-6]$/.test(tag) ? tag.toLowerCase() : null;
    }

    setTag(range, tag) {
        this._keepSelection(() => {
            for (const block of this.getSelectedBlocks(range)) {
                if (block.tagName !== 'LI' && block.tagName !== tag.toUpperCase()) {
                    this._replace(block, document.createElement(tag));
                }
            }
        });
    }

    /**
     * Makes every selected block an item of the kind "ul", "ol", or "checkbox".
     * If all of them already are, makes them paragraphs again.
     * Returns false if the browser's command has to do it.
     */
    toggleList(range, kind) {
        const blocks = this.getSelectedBlocks(range);
        const kindOf = block => block.tagName !== 'LI' ? null
            : block.querySelector(CHECKBOX) ? 'checkbox' : block.parentElement.tagName.toLowerCase();
        if (!blocks.length) return true;
        if (!blocks.every(block => kindOf(block) === kind)) {
            this._keepSelection(() => blocks.forEach(block => this._makeListItem(block, kind)));
            return true;
        }
        const isUnderOtherItem = block => {
            const parent = block.parentElement.closest('li');
            return !!parent && !blocks.includes(parent);
        };
        if (blocks.some(isUnderOtherItem)) {
            if (!blocks.some(block => this._hasObject(block)) && !this.getRangeInItemBody()) return false;
            this._keepSelection(() => blocks.forEach(block => this.outdentListItem(block)));
            return true;
        }
        this._keepSelection(() => blocks.forEach(block => this._makeParagraphs(block)));
        return true;
    }

    /**
     * The browser's strikethrough command creates STRIKE elements and cannot
     * remove a DEL element, which is what Markdown is rendered to.
     */
    prepareStrikethrough() {
        const selection = window.getSelection();
        if (!selection?.rangeCount) return;
        const range = selection.getRangeAt(0);
        const deletions = Array.from(this.editor.querySelectorAll('del')).filter(del =>
            range.intersectsNode(del) && !del.closest('[contenteditable="false"]'));
        if (!deletions.length) return;
        this._keepSelection(() => deletions.forEach(del => this._replace(del, document.createElement('strike'))));
    }

    /** The paragraph, heading, or list item where the range starts. */
    _getBlock(range) {
        const block = elementOf(range.startContainer).closest(LINE_BLOCKS);
        // A quote inside an item has lines of its own.
        const container = block?.closest('li, blockquote, .mdw-callout');
        return container?.tagName === 'LI' ? container : block;
    }

    _hasObject(block) {
        // The browser puts a list or heading beside an image that has no text.
        if (block.querySelector('img') && !/\S/.test(block.textContent.replace(/[\u200B\u2060\uFEFF]/g, '')) &&
            !block.querySelector('br, ul, ol')) return true;
        // Its nested items count too: the browser rebuilds them.
        return Array.from(block.querySelectorAll(OBJECTS)).some(object => !object.closest('pre, table'));
    }

    _makeListItem(block, kind) {
        const tag = kind === 'ol' ? 'OL' : 'UL';
        let item = block;
        if (block.tagName !== 'LI') {
            const list = document.createElement(tag);
            block.before(list);
            item = this._replace(block, document.createElement('li'));
            list.appendChild(item);
        } else if (block.parentElement.tagName !== tag) {
            const list = document.createElement(tag);
            this._splitListAfter(block);
            block.parentElement.after(list);
            this._moveItem(block, list);
        }

        const checkbox = item.querySelector(CHECKBOX);
        if (kind !== 'checkbox') {
            this._removeCheckbox(checkbox);
        } else if (!checkbox) {
            this.unwrapItemText(item);
            item.prepend(this.createCheckbox(), document.createTextNode(' '));
        }

        const list = item.parentElement;
        this._joinLists(list, list.nextSibling);
        this._joinLists(list.previousSibling, list);
    }

    _joinLists(first, second) {
        if (!isList(first) || !isList(second) || first.tagName !== second.tagName) return;
        first.append(...second.childNodes);
        second.remove();
    }

    _makeParagraphs(item) {
        const list = item.parentElement;
        this._splitListAfter(item);
        this._removeCheckbox(item.querySelector(CHECKBOX));
        let paragraph = null;
        let last = list;
        for (const node of Array.from(item.childNodes)) {
            if (node.nodeType === 1 && node.matches(BLOCKS)) {
                paragraph = null;
                last.after(node);
                last = node;
            } else if (paragraph || node.nodeType === 1 || /\S/.test(node.textContent)) {
                if (!paragraph) {
                    paragraph = document.createElement('p');
                    last.after(paragraph);
                    last = paragraph;
                }
                paragraph.appendChild(node);
            }
        }
        item.remove();
        if (!list.querySelector('li')) list.remove();
    }

    _splitListAfter(item) {
        if (!item.nextElementSibling) return;
        const rest = document.createElement(item.parentElement.tagName);
        while (item.nextSibling) rest.appendChild(item.nextSibling);
        item.parentElement.after(rest);
    }

    _moveItem(item, list) {
        const previous = item.parentElement;
        list.appendChild(item);
        if (!previous.querySelector('li')) previous.remove();
    }

    _removeCheckbox(checkbox) {
        if (!checkbox) return;
        const text = checkbox.nextSibling;
        checkbox.remove();
        if (text?.nodeType !== 3 || !/^[ \u00A0]/.test(text.data)) return;
        text.deleteData(0, 1);
        for (const end of this.ends || []) {
            if (end.node === text && end.offset > 0) end.offset--;
        }
    }

    _replace(block, replacement) {
        replacement.append(...block.childNodes);
        block.replaceWith(replacement);
        for (const end of this.ends || []) {
            if (end.node === block) end.node = replacement;
        }
        return replacement;
    }

    /** Moving nodes drops the selection inside them. */
    _keepSelection(change) {
        const selection = window.getSelection();
        this.ends = [
            { node: selection.anchorNode, offset: selection.anchorOffset },
            { node: selection.focusNode, offset: selection.focusOffset },
        ];
        try {
            change();
            const [anchor, focus] = this.ends;
            if (this.editor.contains(anchor.node) && this.editor.contains(focus.node)) {
                const clamp = ({ node, offset }) =>
                    [node, Math.min(offset, node.nodeType === 3 ? node.length : node.childNodes.length)];
                selection.setBaseAndExtent(...clamp(anchor), ...clamp(focus));
            }
        } finally {
            this.ends = null;
        }
    }
}
