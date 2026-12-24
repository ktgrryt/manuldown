// @ts-nocheck
import { READ_ONLY_BLOCK_SELECTOR } from './ReadOnlyBlocks.js';

/**
 * Checks each move of the caret to the line above or below, or by a character.
 *
 * Those moves are made by many special cases. Together they can still leave the
 * caret where it is, send it the other way, or pass over a line of text. Then it
 * is put on the next line of text instead.
 */

const NOT_TEXT = '.code-block-toolbar, [data-exclude-from-markdown="true"], .mdw-callout-title';

const LINE_BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre';
const OBJECTS = `img, hr, ${READ_ONLY_BLOCK_SELECTOR}`;

const centerOf = rect => (rect.top + rect.bottom) / 2;

class CaretGuard {
    constructor(editor, cursorManager, enterReadOnlyBlock) {
        this.editor = editor;
        this.cursorManager = cursorManager;
        this.enterReadOnlyBlock = enterReadOnlyBlock;
    }

    _isReadOnlyBlock(node) {
        return node.nodeType === Node.ELEMENT_NODE && node.matches(READ_ONLY_BLOCK_SELECTOR);
    }

    _elementOf(node) {
        return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    }

    _isText(node) {
        return node.nodeType === Node.TEXT_NODE && this.editor.contains(node) &&
            node.parentElement.isContentEditable && !node.parentElement.closest(NOT_TEXT);
    }

    /** The code block whose language label or buttons have the selection. */
    _getCodeBlockOfToolbar(selection) {
        const node = selection?.anchorNode;
        return node && this.editor.contains(node) ? this._elementOf(node).closest('.code-block-toolbar')?.closest('pre') : null;
    }

    _select(selection, element) {
        const range = document.createRange();
        range.selectNode(element);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    _createWalker() {
        return document.createTreeWalker(this.editor, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, node =>
            node.nodeType === Node.TEXT_NODE || node.nodeName === 'BR' || node.matches(OBJECTS) ? NodeFilter.FILTER_ACCEPT
                : node.getAttribute('contenteditable') === 'false' && !node.querySelector('[contenteditable="true"]') ||
                    node.matches(NOT_TEXT) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP);
    }
}

export class VerticalCaretGuard extends CaretGuard {

    /** Call before the move. Like a caret, selected text is left at the end that faces the move. */
    start(direction) {
        const selection = window.getSelection();
        if (!selection?.rangeCount) return null;
        const pre = this._getCodeBlockOfToolbar(selection);
        if (pre) {
            const label = pre.querySelector('.code-block-toolbar').getBoundingClientRect();
            return direction === 'up' && label.height ? { direction, node: pre, offset: 0, rect: label } : null;
        }
        if (!selection.isCollapsed) {
            const range = selection.getRangeAt(0);
            if (!this._isText(range.startContainer) || !this._isText(range.endContainer)) return null;
            if (direction === 'up') selection.collapseToStart();
            else selection.collapseToEnd();
        }
        const { startContainer: node, startOffset: offset } = selection.getRangeAt(0);
        // Between two blocks the caret has no line of its own.
        const rect = node !== this.editor && this.editor.contains(node) ? this._getCaretRect(node, offset) : null;
        return rect && !this._elementOf(node).closest(NOT_TEXT) ? { direction, node, offset, rect } : null;
    }

    /** Call after the move. Returns whether the caret had to be put elsewhere. */
    finish(before) {
        const selection = window.getSelection();
        if (!before || !selection?.rangeCount ||
            !before.node.isConnected || !this.editor.contains(document.activeElement)) return false;
        const pre = this._getCodeBlockOfToolbar(selection);
        if (!selection.isCollapsed && !pre) return false;
        const { startContainer: node, startOffset: offset } = selection.getRangeAt(0);
        const line = this._findNextLine(before);
        if (pre) {
            // The caret stops at the label of a code block, but not of one behind the next line.
            // The source of a formula or a diagram has no line while it is displayed.
            const isBehindLine = !!line && !pre.contains(line.node) && !!(pre.compareDocumentPosition(line.node) &
                (before.direction === 'up' ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING));
            if (!line || (pre !== before.node && !isBehindLine)) return false;
            return this._place(selection, line, before);
        }
        if (!this.editor.contains(node)) return false;
        const isBesideTable = !!this._elementOf(node).closest('[data-table-edge]');
        if (!isBesideTable && this._elementOf(node).closest(NOT_TEXT)) return false;

        const rect = this._getCaretRect(node, offset);
        if (!rect) return false;
        const sign = before.direction === 'up' ? -1 : 1;
        const distance = sign * (centerOf(rect) - centerOf(before.rect));
        const cell = this._elementOf(node).closest('td, th');
        const isStuck = (node === before.node && offset === before.offset) ||
            (!!cell && cell.contains(before.node) && Math.abs(distance) < (before.rect.bottom - before.rect.top) / 2);
        const isWrongWay = distance < -Math.min(before.rect.bottom - before.rect.top, 12) / 2;
        if (!line) {
            // The first or last line: the caret stays there.
            if (!isWrongWay || isBesideTable || !this._isText(before.node)) return false;
            selection.collapse(before.node, before.offset);
            return true;
        }
        const isPastLine = sign * (centerOf(rect) - centerOf(line.rect)) > (line.rect.bottom - line.rect.top) / 2 + 2 &&
            !this._isInSameRow(node, line.node);
        if (!isStuck && !isWrongWay && !isPastLine && !isBesideTable) return false;
        return this._place(selection, line, before);
    }

    _place(selection, line, { direction, rect: { left: x } }) {
        if (line.node.nodeName === 'HR') {
            this._select(selection, line.node);
            return true;
        }
        if (this._isReadOnlyBlock(line.node)) return this.enterReadOnlyBlock(line.node, direction);
        const target = this._findPosition(line, x);
        if (target) selection.collapse(target.node, target.offset);
        return !!target;
    }

    _isInSameRow(first, second) {
        const row = this._elementOf(first).closest('tr');
        return !!row && row === this._elementOf(second).closest('tr');
    }

    _getCaretRect(node, offset) {
        // An empty text has no position, but the line break after it does.
        const child = node.nodeType === Node.ELEMENT_NODE ? node.childNodes[offset]
            : /^[\u200B\u2060\uFEFF]*$/.test(node.data) ? node.nextSibling : null;
        if (child?.nodeName === 'INPUT' || child?.nodeName === 'BR') {
            const rect = child.getBoundingClientRect();
            if (rect.height) return rect;
        }
        const range = document.createRange();
        range.setStart(node, offset);
        range.collapse(true);
        const rect = this.cursorManager._getVisualCaretRectForRange(range) || this.cursorManager._getCaretRect(range);
        return rect && rect.bottom > rect.top ? rect : null;
    }

    /** The lines of a text, or of a rule, an image, or a line break that has a line for itself. */
    _getLines(node) {
        if (node.nodeName === 'HR' || this._isReadOnlyBlock(node)) return [node.getBoundingClientRect()];
        if (node.nodeName === 'IMG') {
            const block = node.closest(LINE_BLOCKS);
            const isAlone = !!block && !block.closest('table') && !/[^\s\u200B\u2060\uFEFF]/.test(block.textContent);
            return isAlone ? [node.getBoundingClientRect()] : [];
        }
        if (node.nodeName === 'BR') {
            let previous = node.previousSibling;
            while (previous?.nodeType === Node.TEXT_NODE && !/[^\s\u200B\u2060\uFEFF]/.test(previous.data)) previous = previous.previousSibling;
            return !previous || /^(?:BR|INPUT)$/.test(previous.nodeName) ? [node.getBoundingClientRect()] : [];
        }
        if (!/[^\n\t ]/.test(node.data) || !this._isText(node)) return [];
        const range = document.createRange();
        range.selectNodeContents(node);
        return Array.from(range.getClientRects());
    }

    /** The closest line of text above or below, in the order of the document. */
    _findNextLine({ direction, node, offset, rect }) {
        const isUp = direction === 'up';
        const isBeyond = line => line.bottom > line.top &&
            (isUp ? centerOf(line) < rect.top + 2 : centerOf(line) > rect.bottom - 2);
        const cell = this._elementOf(node).closest('td, th');
        const block = this._elementOf(node).closest(LINE_BLOCKS);
        const walker = this._createWalker();
        let start = node.childNodes[offset];
        if (!start) {
            for (start = node; start.lastChild;) start = start.lastChild;
        }
        walker.currentNode = start;
        for (let current = walker.currentNode; current; current = isUp ? walker.previousNode() : walker.nextNode()) {
            if (cell && !cell.contains(current) && this._isInSameRow(cell, current)) continue;
            // The caret is beside this image.
            if (current.nodeName === 'IMG' && current.closest(LINE_BLOCKS) === block) continue;
            const lines = this._getLines(current).filter(isBeyond);
            if (!lines.length) continue;
            lines.sort((a, b) => isUp ? centerOf(b) - centerOf(a) : centerOf(a) - centerOf(b));
            return { node: current, rect: lines[0] };
        }
        return null;
    }

    /** The place on the line that is closest to x. */
    _findPosition({ node, rect }, x) {
        const isOnLine = other => other.bottom > other.top && Math.abs(centerOf(other) - centerOf(rect)) <
            Math.max(other.bottom - other.top, rect.bottom - rect.top) / 2;
        const row = this._elementOf(node).closest('tr');
        const cell = row && Array.from(row.cells).find(other => {
            const { left, right } = other.getBoundingClientRect();
            return x >= left && x < right;
        });
        if (cell && !cell.contains(node)) {
            const walker = this._createWalker();
            walker.currentNode = cell;
            const next = walker.nextNode();
            if (!next || !cell.contains(next)) return { node: cell, offset: 0 };
            const lines = this._getLines(next);
            if (!lines.length) return { node: cell, offset: 0 };
            return this._findPosition({ node: next, rect: lines[0] }, x);
        }
        if (node.nodeType !== Node.TEXT_NODE) {
            return { node: node.parentNode, offset: Array.prototype.indexOf.call(node.parentNode.childNodes, node) };
        }
        const block = node.parentElement.closest('p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote') || node.parentElement;
        const walker = this._createWalker();
        const texts = [node];
        for (const step of ['previousNode', 'nextNode']) {
            walker.currentNode = node;
            for (let other; (other = walker[step]()) && block.contains(other);) {
                if (other.nodeType === Node.TEXT_NODE && this._getLines(other).some(isOnLine)) texts.push(other);
                else if (other.nodeName === 'BR') break;
            }
        }
        let best = null;
        const consider = (text, offset, distance) => {
            if (!best || distance < best.distance) best = { node: text, offset, distance };
        };
        const range = document.createRange();
        for (const text of texts) {
            for (let offset = 0; offset < text.length; offset++) {
                range.setStart(text, offset);
                range.setEnd(text, offset + 1);
                const character = range.getBoundingClientRect();
                if (!isOnLine(character)) continue;
                consider(text, offset, Math.abs(character.left - x));
                consider(text, offset + 1, Math.abs(character.right - x));
            }
        }
        return best;
    }
}

export class HorizontalCaretGuard extends CaretGuard {
    /** Call before the move. */
    start(direction) {
        const selection = window.getSelection();
        const pre = this._getCodeBlockOfToolbar(selection);
        if (pre && direction === 'left') return { direction, node: pre, offset: 0, block: pre };
        if (!selection?.rangeCount || !selection.isCollapsed) return null;
        const { startContainer: node, startOffset: offset } = selection.getRangeAt(0);
        if (node === this.editor || !this.editor.contains(node) ||
            this._elementOf(node).closest(`${NOT_TEXT}, table, [data-table-edge]`)) return null;
        return { direction, node, offset, block: this._elementOf(node).closest(LINE_BLOCKS) };
    }

    /** Call after the move. Returns whether the caret had to be put elsewhere. */
    finish(before) {
        const selection = window.getSelection();
        if (!before?.block || !selection?.rangeCount || !before.node.isConnected ||
            before.offset > (before.node.length ?? before.node.childNodes.length)) return false;
        const isForward = before.direction === 'right';
        const pre = this._getCodeBlockOfToolbar(selection);
        const range = selection.getRangeAt(0);
        const node = isForward ? range.startContainer : range.endContainer;
        const offset = isForward ? range.startOffset : range.endOffset;
        if (node === this.editor || !this.editor.contains(node) ||
            (!pre && this._elementOf(node).closest(`${NOT_TEXT}, table, [data-table-edge]`))) return false;
        const isStuck = selection.isCollapsed && node === before.node && offset === before.offset;
        // Inside a line, the caret can leave a link or a format without a move.
        if (isStuck && /[^\s\u200B\u2060\uFEFF]/.test(node.data ?? '')) return false;

        const start = document.createRange();
        start.setStart(before.node, before.offset);
        const isWrongWay = start.comparePoint(node, offset) === (isForward ? -1 : 1);
        const next = this._findNextLine(before);
        if (!next && isWrongWay && node.nodeType === Node.TEXT_NODE && this._getLineBlock(node) !== before.block) {
            // The start or end of the document: the caret stays there.
            selection.collapse(before.node, before.offset);
            return true;
        }
        if (!next || this._elementOf(next).closest('table')) return false;
        if (pre && isForward ? !pre.contains(before.node) && pre.contains(next)
            : isStuck || isWrongWay || this._isBetween(next, before, { node, offset }, isForward)) {
            this._place(selection, next, isForward);
            return true;
        }
        return false;
    }

    /** Whether the line has been passed over. */
    _isBetween(line, before, after, isForward) {
        const range = document.createRange();
        range.selectNode(line);
        return range.comparePoint(after.node, after.offset) === (isForward ? 1 : -1);
    }

    _getLineBlock(node) {
        return this._elementOf(node).closest(LINE_BLOCKS);
    }

    /** Whether no nested list or other block is between the two. An item can have several lines. */
    _isSameLine(line, { node, offset }) {
        const range = document.createRange();
        range.setStart(node, offset);
        if (range.comparePoint(line, 0) < 0) range.setStart(line, 0);
        else range.setEnd(line, 0);
        return !range.cloneContents().querySelector(`ul, ol, hr, table, ${LINE_BLOCKS}`);
    }

    /** A space that cannot collapse stands for an empty line. */
    _isEmptyLine(text) {
        const block = this._getLineBlock(text);
        return /\u00A0/.test(text.data) && !!block && text.parentNode === block && !text.previousElementSibling &&
            (!text.nextElementSibling || /^(?:UL|OL)$/.test(text.nextElementSibling.tagName));
    }

    /** The first text, object, or empty line in the next block, if the caret is at the edge of its own. */
    _findNextLine({ direction, node, offset, block }) {
        const step = direction === 'right' ? 'nextNode' : 'previousNode';
        const walker = this._createWalker();
        const range = document.createRange();
        const isBeyond = (current) => {
            range.selectNode(current);
            return range.comparePoint(node, offset) === (direction === 'right' ? -1 : 1);
        };
        const child = node.childNodes[direction === 'right' ? offset : offset - 1];
        let start = child || node;
        if (!child && node.nodeType === Node.ELEMENT_NODE && direction === 'right') while (start.lastChild) start = start.lastChild;
        walker.currentNode = start;
        const rest = node.nodeType === Node.TEXT_NODE
            ? (direction === 'right' ? node.data.slice(offset) : node.data.slice(0, offset)) : '';
        if (/[^\s\u200B\u2060\uFEFF]/.test(rest)) return null;
        for (let current = child && isBeyond(walker.currentNode) && walker.filter(child) === NodeFilter.FILTER_ACCEPT
            ? child : walker[step](); current; current = walker[step]()) {
            if (!isBeyond(current)) continue;
            const isEmptyText = current.nodeType === Node.TEXT_NODE &&
                ((!/[^\s\u200B\u2060\uFEFF]/.test(current.data) && !this._isEmptyLine(current)) || !current.parentElement.isContentEditable);
            if (isEmptyText) continue;
            const isOwnLine = current.nodeName !== 'HR' && this._getLineBlock(current) === block && this._isSameLine(current, { node, offset });
            if (isOwnLine) {
                if (current.nodeName === 'BR') continue;
                return null;
            }
            if (current.nodeName === 'BR') {
                const previous = current.previousSibling;
                const isEmptyLine = !previous || previous.nodeName === 'INPUT' || previous.nodeName === 'BR';
                if (!isEmptyLine) continue;
            }
            return current;
        }
        return null;
    }

    _place(selection, line, isForward) {
        if (line.nodeName === 'HR') {
            this._select(selection, line);
        } else if (this._isReadOnlyBlock(line)) {
            this.enterReadOnlyBlock(line, isForward ? 'right' : 'left');
        } else if (line.nodeType === Node.TEXT_NODE) {
            const text = line.data;
            const isInCode = !!line.parentElement.closest('pre');
            const end = isInCode ? text.replace(/\n$/, '').length : text.trimEnd().length;
            if (!text.trim() && !isInCode) selection.collapse(line, 0);
            else selection.collapse(line, isForward ? (isInCode ? 0 : text.length - text.trimStart().length) : end);
        } else {
            const index = Array.prototype.indexOf.call(line.parentNode.childNodes, line);
            selection.collapse(line.parentNode, index + (line.nodeName === 'IMG' && !isForward ? 1 : 0));
        }
    }
}
