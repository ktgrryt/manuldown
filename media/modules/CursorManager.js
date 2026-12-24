// @ts-nocheck
import {
    moveCursorDown as moveCursorDownImpl,
    moveCursorUp as moveCursorUpImpl,
} from './CursorVerticalNavigation.js';
import {
    moveCursorBackward as moveCursorBackwardImpl,
    moveCursorForward as moveCursorForwardImpl,
} from './CursorHorizontalNavigation.js';
/**
 * カーソル管理モジュール
 * カーソルの移動（上下左右、行頭行末）を担当
 */

// Empty text nodes and a visible text offset 0 do not provide distinct, stable
// sides of an inline element in Chromium WebView. Outside edges can reuse an
// adjacent text endpoint (or a control-character fallback for code-only lines),
// while inside-left needs a real atomic child boundary. Horizontal navigation is
// always consumed here so neither representation becomes an extra native step.
const INLINE_CODE_LEFT_CARET_ANCHOR = '\uFEFF';
const INLINE_CODE_RIGHT_CARET_ANCHOR = '\u200B';
const INLINE_CODE_LEFT_CARET_MARKER_ATTRIBUTE = 'data-inline-code-left-caret-anchor';
const INLINE_CODE_WRAPPER_TAGS = new Set(['A', 'STRONG', 'B', 'EM', 'I', 'DEL', 'S', 'SPAN', 'U', 'MARK']);
const inlineCodeGraphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function shouldRouteHorizontalArrowAfterComposition(event, compositionActive = false) {
    return !!(
        event &&
        !compositionActive &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
    );
}

export class CursorManager {
    constructor(editor, domUtils, options = {}) {
        this.editor = editor;
        this.domUtils = domUtils;
        this.moveToCodeBlockGap = options.moveToCodeBlockGap || null;
        this.revealMathSource = options.revealMathSource || null;
        this.focusFrontMatterControl = options.focusFrontMatterControl || null;
        this.moveAcrossFootnoteReference = options.moveAcrossFootnoteReference || null;
        this.moveAcrossCalloutType = options.moveAcrossCalloutType || null;
        this._forwardImageStep = null;
        this._inlineCodeLeftBoundaryState = null;
        this._inlineMathVerticalCaret = null;
    }

    _placeCollapsedCaret(selection, node, offset) {
        const range = document.createRange();
        range.setStart(node, offset);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    _collapseTextSelectionForNavigation(selection, direction) {
        if (selection.isCollapsed) return false;
        const range = selection.getRangeAt(0);
        if (this._getSelectedImageNode(range)) return false;
        const caret = range.cloneRange();
        caret.collapse(direction === 'backward');
        selection.removeAllRanges();
        selection.addRange(caret);
        this.clearInlineCodeBoundaryState();
        const code = this.domUtils.getParentElement(caret.startContainer, 'CODE');
        if (code && !this.domUtils.getParentElement(code, 'PRE') &&
            this._getInlineCodeCursorInfo(caret, code)?.offset === 0) {
            this._placeCursorInsideInlineCodeStart(code, selection);
        }
        return true;
    }

    _isRangeAtCodeBlockEnd(codeBlock, range) {
        if (!codeBlock || !range) {
            return false;
        }
        try {
            const endRange = document.createRange();
            endRange.selectNodeContents(codeBlock);
            endRange.collapse(false);
            return range.compareBoundaryPoints(Range.START_TO_START, endRange) === 0 &&
                range.compareBoundaryPoints(Range.END_TO_END, endRange) === 0;
        } catch (e) {
            return false;
        }
    }

    _serializedEndsWithNewline(node) {
        if (!node) {
            return false;
        }
        if (node.nodeType === Node.TEXT_NODE) {
            return (node.textContent || '').endsWith('\n');
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }
        if (node.tagName === 'BR') {
            return true;
        }
        const children = node.childNodes;
        if (!children || children.length === 0) {
            return node.tagName === 'DIV' || node.tagName === 'P';
        }
        const lastChild = children[children.length - 1];
        const childEndsWithNewline = this._serializedEndsWithNewline(lastChild);
        if (node.tagName === 'DIV' || node.tagName === 'P') {
            return true;
        }
        return childEndsWithNewline;
    }

    _getInlineCodeCursorInfo(range, codeElement) {
        if (!range || !codeElement) {
            return null;
        }
        try {
            const tempRange = document.createRange();
            tempRange.selectNodeContents(codeElement);
            tempRange.setEnd(range.startContainer, range.startOffset);
            const rawOffset = tempRange.toString().length;
            let offset = rawOffset;
            let rawStart = 0;
            let text = '';
            for (const node of this.domUtils.getTextNodes(codeElement)) {
                const raw = node.textContent || '';
                const anchor = this.domUtils.getCaretAnchorOffset?.(node) ?? -1;
                if (anchor >= 0 && rawStart + anchor < rawOffset) offset--;
                text += anchor >= 0 ? raw.slice(0, anchor) + raw.slice(anchor + 1) : raw;
                rawStart += raw.length;
            }
            return { offset, total: text.length, text };
        } catch (e) {
            return null;
        }
    }

    _getFirstNonZwspOffset(text) {
        if (!text) {
            return null;
        }
        for (let i = 0; i < text.length; i++) {
            if (text[i] !== '\u200B' && text[i] !== '\u2060' && text[i] !== '\uFEFF') {
                return i;
            }
        }
        return null;
    }

    _getLastNonZwspOffset(text) {
        if (!text) {
            return null;
        }
        for (let i = text.length - 1; i >= 0; i--) {
            if (text[i] !== '\u200B' && text[i] !== '\u2060' && text[i] !== '\uFEFF') {
                return i;
            }
        }
        return null;
    }

    _isInlineBoundaryChar(char) {
        return char === '\u200B' || char === '\u2060' || char === '\uFEFF';
    }

    _getImageCaretAnchorNode(image) {
        if (!image || image.nodeType !== Node.ELEMENT_NODE || image.tagName !== 'IMG') {
            return null;
        }
        let anchor = image;
        let current = image.parentElement;
        while (current && current !== this.editor) {
            if (current.tagName === 'A' && current.childNodes && current.childNodes.length === 1) {
                anchor = current;
                current = current.parentElement;
                continue;
            }
            break;
        }
        return anchor;
    }

    _getImageRightEdgeTextAnchor(image, options = {}) {
        if (!image || image.nodeType !== Node.ELEMENT_NODE || image.tagName !== 'IMG') {
            return null;
        }
        if (!this.editor || !this.editor.contains(image)) {
            return null;
        }

        const { create = false } = options;
        const preferredAnchorText = '';
        const caretAnchor = this._getImageCaretAnchorNode(image) || image;
        if (!caretAnchor || !caretAnchor.parentNode) {
            return null;
        }

        const nextSibling = caretAnchor.nextSibling;
        if (nextSibling && nextSibling.nodeType === Node.TEXT_NODE) {
            const raw = nextSibling.textContent || '';
            const compact = raw.replace(/[\u00A0\s]/g, '');
            const hasPlaceholderSignal =
                /&ZeroWidthSpace;/i.test(raw) ||
                /[\u200B\u2060\uFEFF]/.test(raw);
            const normalized = compact
                .replace(/&ZeroWidthSpace;/gi, '')
                .replace(/[\u200B\u2060\uFEFF]/g, '');
            const boundaryOnly =
                normalized === '' ||
                (hasPlaceholderSignal && normalized.replace(/["']/g, '') === '');
            if (boundaryOnly) {
                // Keep authored spaces, including NBSP. Only the legacy caret
                // placeholder should be emptied: adding it back would create a
                // phantom text line below a display:block image.
                if (hasPlaceholderSignal && raw !== preferredAnchorText) {
                    nextSibling.textContent = preferredAnchorText;
                }
                return nextSibling;
            }
            return null;
        }

        if (!create) {
            return null;
        }

        const spacer = document.createTextNode(preferredAnchorText);
        caretAnchor.parentNode.insertBefore(spacer, nextSibling || null);
        return spacer;
    }

    _shouldCreateImageRightEdgeTextAnchor(image) {
        if (!image || image.nodeType !== Node.ELEMENT_NODE || image.tagName !== 'IMG') {
            return false;
        }
        return true;
    }

    _isIgnorableTextNode(node) {
        if (!node || node.nodeType !== Node.TEXT_NODE) {
            return false;
        }
        const parent = node.parentElement;
        if (!parent) {
            return true;
        }
        let current = parent;
        while (current) {
            if (this._isNavigationExcludedElement(current)) {
                return true;
            }
            if (current === this.editor) {
                break;
            }
            current = current.parentElement;
        }
        // Initial typing can create a text node directly under the editor.
        // Its content still counts when resolving navigation and document ends.
        const rawText = node.textContent || '';
        const hasPlaceholderSignal =
            /&ZeroWidthSpace;/i.test(rawText) ||
            /[\u200B\u2060\uFEFF]/.test(rawText);
        const text = rawText
            .replace(/&ZeroWidthSpace;/gi, '')
            .replace(/[\u200B\u2060\u00A0\uFEFF]/g, '');
        if (hasPlaceholderSignal && text.replace(/["'\s]/g, '') === '') {
            return true;
        }
        if (text.trim() !== '') {
            return false;
        }
        if (rawText.includes('\u00A0')) {
            const listItem = this.domUtils.getParentElement(node, 'LI');
            if (listItem) {
                if (listItem.getAttribute('data-preserve-empty') === 'true') {
                    return false;
                }
                const hasNestedList = listItem.querySelector('ul, ol') !== null;
                if (hasNestedList) {
                    return false;
                }
            }
            if (parent.tagName === 'P') {
                const hasListChild = parent.querySelector('ul, ol') !== null;
                if (hasListChild) {
                    return false;
                }
            }
        }
        const listItem = this.domUtils.getParentElement(node, 'LI');
        if (listItem) {
            const checkbox = listItem.querySelector(':scope > input[type="checkbox"]');
            if (checkbox) {
                let current = node.parentElement;
                let inSublist = false;
                while (current && current !== listItem) {
                    if (current.tagName === 'UL' || current.tagName === 'OL') {
                        inSublist = true;
                        break;
                    }
                    current = current.parentElement;
                }
                if (!inSublist) {
                    const position = checkbox.compareDocumentPosition(node);
                    if (position & Node.DOCUMENT_POSITION_FOLLOWING) {
                        return false;
                    }
                }
            }
        }
        return true;
    }

    _isInlineCodeBoundaryPlaceholder(node) {
        if (!node || node.nodeType !== Node.TEXT_NODE) {
            return false;
        }
        const rawText = node.textContent || '';
        // Accept both legacy ZWSP placeholders and empty-text anchors.
        if (rawText !== '' && rawText.replace(/[\u200B\u2060\uFEFF]/g, '') !== '') {
            return false;
        }

        const isInlineCodeElement = (candidate) => {
            return !!this._getLeadingInlineCodeElement(candidate) || !!this._getTrailingInlineCodeElement(candidate);
        };

        return isInlineCodeElement(node.previousSibling) || isInlineCodeElement(node.nextSibling);
    }

    _isNavigationExcludedElement(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }
        if (element.classList?.contains('md-table-insert-line')) {
            return true;
        }
        if (element.getAttribute?.('data-exclude-from-markdown') === 'true') {
            return true;
        }
        if (element.getAttribute?.('contenteditable') === 'false') {
            return true;
        }
        if (element.getAttribute?.('aria-hidden') === 'true') {
            return true;
        }
        return false;
    }

    _isInNavigationExcludedElement(node) {
        let current = node && node.nodeType === Node.ELEMENT_NODE
            ? node
            : node?.parentElement;
        while (current && current !== this.editor) {
            if (this._isNavigationExcludedElement(current)) {
                return true;
            }
            current = current.parentElement;
        }
        return false;
    }

    _isSameVisualLine(lastLine, rect) {
        if (!lastLine || !rect) {
            return false;
        }
        const lastTop = Number.isFinite(lastLine.top) ? lastLine.top : 0;
        const lastBottom = Number.isFinite(lastLine.bottom) ? lastLine.bottom : lastTop;
        const rectTop = Number.isFinite(rect.top) ? rect.top : 0;
        const rectBottom = Number.isFinite(rect.bottom) ? rect.bottom : rectTop;
        const lastHeight = Math.max(1, lastBottom - lastTop);
        const rectHeight = Math.max(1, rectBottom - rectTop);
        const minHeight = Math.min(lastHeight, rectHeight);
        const topDelta = Math.abs(lastTop - rectTop);
        const verticalOverlap = Math.min(lastBottom, rectBottom) - Math.max(lastTop, rectTop);

        const overlapThreshold = Math.max(2, minHeight * 0.35);
        if (verticalOverlap >= overlapThreshold) {
            return true;
        }
        const topDeltaThreshold = Math.max(3, minHeight * 0.55);
        return topDelta <= topDeltaThreshold;
    }

    _appendRectToVisualLines(lines, rect) {
        if (!lines || !rect) {
            return;
        }
        const lastLine = lines.length > 0 ? lines[lines.length - 1] : null;
        if (!lastLine || !this._isSameVisualLine(lastLine, rect)) {
            lines.push({
                top: rect.top,
                bottom: rect.bottom,
                left: rect.left,
                right: rect.right
            });
            return;
        }
        lastLine.top = Math.min(lastLine.top, rect.top);
        lastLine.bottom = Math.max(lastLine.bottom, rect.bottom);
        lastLine.left = Math.min(lastLine.left, rect.left);
        lastLine.right = Math.max(lastLine.right, rect.right);
    }

    _isIgnorableBoundaryNode(node) {
        if (!node) {
            return true;
        }
        if (node.nodeType === Node.TEXT_NODE) {
            return this._isIgnorableTextNode(node);
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return true;
        }
        if (node.tagName === 'BR') {
            return true;
        }
        return this._isNavigationExcludedElement(node);
    }

    _insertTextNodeIntoListItem(listItem, textNode) {
        if (!listItem || !textNode) {
            return;
        }
        const checkbox = listItem.querySelector(':scope > input[type="checkbox"]');
        const firstSublist = Array.from(listItem.children).find(
            child => child.tagName === 'UL' || child.tagName === 'OL'
        );

        if (checkbox) {
            const afterCheckbox = checkbox.nextSibling;
            if (afterCheckbox) {
                listItem.insertBefore(textNode, afterCheckbox);
                return;
            }
            if (firstSublist) {
                listItem.insertBefore(textNode, firstSublist);
                return;
            }
            listItem.appendChild(textNode);
            return;
        }

        if (firstSublist) {
            listItem.insertBefore(textNode, firstSublist);
            return;
        }
        if (listItem.firstChild) {
            listItem.insertBefore(textNode, listItem.firstChild);
        } else {
            listItem.appendChild(textNode);
        }
    }

    _placeCursorInEmptyListItem(listItem, selection, direction = 'down') {
        if (!listItem || !selection) {
            return false;
        }

        const range = document.createRange();
        const checkbox = listItem.querySelector(':scope > input[type="checkbox"]');

        if (checkbox && checkbox.parentElement === listItem) {
            let directTextNode = null;
            let current = checkbox.nextSibling;
            while (current) {
                if (current.nodeType === Node.TEXT_NODE) {
                    directTextNode = current;
                    break;
                }
                if (current.nodeType === Node.ELEMENT_NODE) {
                    if (current.tagName === 'UL' || current.tagName === 'OL') {
                        break;
                    }
                    const candidate = this._getFirstNavigableTextNode(current);
                    if (candidate) {
                        directTextNode = candidate;
                        break;
                    }
                }
                current = current.nextSibling;
            }

            if (directTextNode) {
                const text = directTextNode.textContent || '';
                if (direction === 'up') {
                    const lastNonZwsp = this._getLastNonZwspOffset(text);
                    const targetOffset = lastNonZwsp === null ? 0 : Math.min(text.length, lastNonZwsp + 1);
                    range.setStart(directTextNode, targetOffset);
                } else {
                    const firstNonZwsp = this._getFirstNonZwspOffset(text);
                    const targetOffset = firstNonZwsp === null ? 0 : firstNonZwsp;
                    range.setStart(directTextNode, targetOffset);
                }
            } else {
                const childIndex = Array.prototype.indexOf.call(listItem.childNodes, checkbox);
                const targetOffset = Math.max(0, Math.min(listItem.childNodes.length, childIndex + 1));
                range.setStart(listItem, targetOffset);
            }
        } else {
            let directTextNode = null;
            const childNodes = listItem.childNodes ? Array.from(listItem.childNodes) : [];
            const nestedListIndex = childNodes.findIndex(
                child => child.nodeType === Node.ELEMENT_NODE &&
                    (child.tagName === 'UL' || child.tagName === 'OL')
            );

            // 空のliでは element-level の offset 配置だと親li側へ見かけ上ジャンプすることがあるため、
            // 直接テキストノード（なければZWSPアンカー）へカーソルを置く。
            for (const child of childNodes) {
                if (child.nodeType === Node.ELEMENT_NODE &&
                    (child.tagName === 'UL' || child.tagName === 'OL')) {
                    break;
                }
                if (child.nodeType === Node.TEXT_NODE) {
                    directTextNode = child;
                    break;
                }
                if (child.nodeType === Node.ELEMENT_NODE) {
                    const candidate = this.domUtils.getFirstTextNode(child);
                    if (candidate) {
                        directTextNode = candidate;
                        break;
                    }
                }
            }

            if (!directTextNode) {
                const anchorNode = document.createTextNode('');
                const nestedListNode = nestedListIndex >= 0 ? childNodes[nestedListIndex] : null;
                if (nestedListNode) {
                    listItem.insertBefore(anchorNode, nestedListNode);
                } else if (listItem.firstChild) {
                    listItem.insertBefore(anchorNode, listItem.firstChild);
                } else {
                    listItem.appendChild(anchorNode);
                }
                directTextNode = anchorNode;
            } else if ((directTextNode.textContent || '') === '') {
                directTextNode.textContent = '';
            }

            if (directTextNode) {
                const text = directTextNode.textContent || '';
                if (direction === 'up') {
                    const lastNonZwsp = this._getLastNonZwspOffset(text);
                    const targetOffset = lastNonZwsp === null ? 0 : Math.min(text.length, lastNonZwsp + 1);
                    range.setStart(directTextNode, targetOffset);
                } else {
                    const firstNonZwsp = this._getFirstNonZwspOffset(text);
                    const targetOffset = firstNonZwsp === null ? 0 : firstNonZwsp;
                    range.setStart(directTextNode, targetOffset);
                }
            } else {
                // フォールバック（基本的には到達しない）
                const targetOffset = nestedListIndex >= 0 ? nestedListIndex : 0;
                range.setStart(listItem, targetOffset);
            }
        }

        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
    }

    /** Enter the editable body, including empty edge paragraphs, rather than its title. */
    _getCalloutBoundaryBlock(element, direction) {
        let target = element;
        // A quote or list can begin/end with a callout. Only unwrap that
        // structural edge when it actually leads into a callout; ordinary
        // quote/list navigation keeps its existing behavior.
        if (target?.nodeType === Node.ELEMENT_NODE && /^(BLOCKQUOTE|UL|OL|LI)$/.test(target.tagName)) {
            const nodes = Array.from(target.childNodes);
            if (direction === 'up') nodes.reverse();
            const edge = nodes.find(node => node.nodeType === Node.TEXT_NODE
                ? !this._isIgnorableTextNode(node)
                : node.nodeType === Node.ELEMENT_NODE && !this._isNavigationExcludedElement(node));
            const resolved = edge?.nodeType === Node.ELEMENT_NODE ? this._getCalloutBoundaryBlock(edge, direction) : edge;
            if (resolved && resolved !== edge) return resolved;
        }
        while (target?.nodeType === Node.ELEMENT_NODE &&
            (target.matches('[data-mdw-callout="true"]') ||
                (target.classList.contains('mdw-callout-content') && target.parentElement?.matches('[data-mdw-callout="true"]')))) {
            const content = target.classList.contains('mdw-callout-content') ? target
                : Array.from(target.children).find(child => child.classList.contains('mdw-callout-content'));
            if (!content) break;
            let child = direction === 'up' ? content.lastElementChild : content.firstElementChild;
            while (child && this._isNavigationExcludedElement(child)) {
                child = direction === 'up' ? child.previousElementSibling : child.nextElementSibling;
            }
            if (!child) return content;
            target = child;
        }
        return target !== element ? this._getCalloutBoundaryBlock(target, direction) : target;
    }

    _getNextNavigableElementSibling(element) {
        let next = element ? element.nextElementSibling : null;
        while (next && this._isNavigationExcludedElement(next)) {
            next = next.nextElementSibling;
        }
        return this._getCalloutBoundaryBlock(next, 'down');
    }

    _getPrevNavigableElementSibling(element) {
        let prev = element ? element.previousElementSibling : null;
        while (prev && this._isNavigationExcludedElement(prev)) {
            prev = prev.previousElementSibling;
        }
        return this._getCalloutBoundaryBlock(prev, 'up');
    }

    _getLastNavigableChildElement(element) {
        if (!element) {
            return null;
        }
        let child = element.lastElementChild;
        while (child && this._isNavigationExcludedElement(child)) {
            child = child.previousElementSibling;
        }
        return child;
    }

    _selectCodeBlockLanguageLabel(pre, selection) {
        if (!pre || pre.tagName !== 'PRE' || pre.hasAttribute('data-mdw-front-matter')) {
            return false;
        }
        const label = pre.querySelector('.code-block-language');
        const code = pre.querySelector('code');
        if (!label || !code) {
            return false;
        }
        if (label.classList.contains('editing')) {
            return false;
        }
        if (this.editor) {
            this.editor.querySelectorAll('.code-block-language.nav-selected').forEach(el => {
                if (el !== label) {
                    el.classList.remove('nav-selected');
                }
            });
        }
        label.classList.add('nav-selected');
        const range = document.createRange();
        if (this.editor && typeof this.editor.focus === 'function') {
            try {
                this.editor.focus({ preventScroll: true });
            } catch (_focusError) {
                this.editor.focus();
            }
        }
        range.selectNode(label);
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
    }

    _getFirstNavigableTextNode(element) {
        if (!element) {
            return null;
        }
        const walker = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode: (node) => {
                    return this._isIgnorableTextNode(node)
                        ? NodeFilter.FILTER_SKIP
                        : NodeFilter.FILTER_ACCEPT;
                }
            }
        );
        return walker.nextNode();
    }

    _getLeadingInlineCodeElement(block) {
        if (!block || block.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }
        if (block.tagName === 'CODE') {
            return this._isNavigationExcludedElement(block) || this.domUtils.getParentElement(block, 'PRE') ? null : block;
        }
        if (!this.domUtils.isBlockElement(block) && !INLINE_CODE_WRAPPER_TAGS.has(block.tagName)) return null;
        const children = Array.from(block.childNodes || []);
        for (const child of children) {
            if (!child) continue;
            if (child.nodeType === Node.TEXT_NODE) {
                const raw = child.textContent || '';
                if (raw.replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') === '') {
                    continue;
                }
                return null;
            }
            if (child.nodeType !== Node.ELEMENT_NODE) {
                continue;
            }
            if (this._isNavigationExcludedElement(child)) {
                continue;
            }
            if (child.tagName === 'BR') {
                continue;
            }
            if (child.tagName === 'CODE' && !this.domUtils.getParentElement(child, 'PRE')) {
                return child;
            }
            if (INLINE_CODE_WRAPPER_TAGS.has(child.tagName)) return this._getLeadingInlineCodeElement(child);
            return null;
        }
        return null;
    }

    _placeCursorBeforeLeadingInlineCode(block, selection) {
        if (!selection || !block) {
            return false;
        }
        const code = this._getLeadingInlineCodeElement(block);
        return this._placeCursorBeforeInlineCodeElement(code, selection);
    }

    _placeCursorBeforeInlineCodeElement(code, selection) {
        if (!selection || !code || code.nodeType !== Node.ELEMENT_NODE || code.tagName !== 'CODE') {
            return false;
        }
        if (this.domUtils.getParentElement(code, 'PRE')) {
            return false;
        }
        if (!code.parentElement) {
            return false;
        }
        const boundaryElement = this._getInlineCodeBoundaryElement(code);
        const parent = boundaryElement.parentElement;
        const prevSibling = boundaryElement.previousSibling;

        // When visible text is immediately before inline code, its end already
        // *is* the outside-left caret requested by the editing model. Adding a
        // separate FEFF node here creates two DOM positions at the same painted
        // location (text end -> FEFF end), so users have to press an arrow twice
        // before the caret visibly crosses the code padding.
        const redundantAnchor = (
            prevSibling &&
            prevSibling.nodeType === Node.TEXT_NODE &&
            (prevSibling.mdwCaretAnchor || prevSibling.textContent === '') &&
            this._isInlineCodeBoundaryPlaceholder(prevSibling)
        ) ? prevSibling : null;
        const visiblePreviousText = redundantAnchor
            ? redundantAnchor.previousSibling
            : prevSibling;
        if (visiblePreviousText && visiblePreviousText.nodeType === Node.TEXT_NODE) {
            const visibleText = visiblePreviousText.textContent || '';
            const lastVisibleOffset = this._getLastNonZwspOffset(visibleText);
            if (lastVisibleOffset !== null) {
                if (redundantAnchor && redundantAnchor.parentNode) {
                    redundantAnchor.remove();
                }
                this._placeCollapsedCaret(selection, visiblePreviousText, Math.min(lastVisibleOffset + 1, visibleText.length));
                this._setInlineCodeLeftBoundaryState(code, 'outside-left');
                return true;
            }
        }

        // A leading inline code has no visible text endpoint to reuse. Keep a
        // physical anchor only for that case so Chromium cannot merge the line's
        // outside-left and inside-left carets.
        let anchor = null;
        if (prevSibling &&
            prevSibling.nodeType === Node.TEXT_NODE &&
            (prevSibling.mdwCaretAnchor || prevSibling.textContent === '') &&
            this._isInlineCodeBoundaryPlaceholder(prevSibling)) {
            anchor = prevSibling;
            // Keep an explicit non-rendering anchor so WebView does not normalize
            // outside-left directly into inline-code start.
            if ((anchor.textContent || '') !== INLINE_CODE_LEFT_CARET_ANCHOR) {
                anchor.textContent = INLINE_CODE_LEFT_CARET_ANCHOR;
                anchor.mdwCaretAnchor = { character: INLINE_CODE_LEFT_CARET_ANCHOR, text: INLINE_CODE_LEFT_CARET_ANCHOR, offset: 0 };
            }
        } else {
            anchor = document.createTextNode(INLINE_CODE_LEFT_CARET_ANCHOR);
            anchor.mdwCaretAnchor = { character: INLINE_CODE_LEFT_CARET_ANCHOR, text: INLINE_CODE_LEFT_CARET_ANCHOR, offset: 0 };
            parent.insertBefore(anchor, boundaryElement);
        }
        this._placeCollapsedCaret(selection, anchor, (anchor.textContent || '').length);
        this._setInlineCodeLeftBoundaryState(code, 'outside-left');
        return true;
    }

    _getTrailingInlineCodeElement(block) {
        if (!block || block.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }
        if (block.tagName === 'CODE') {
            return this._isNavigationExcludedElement(block) || this.domUtils.getParentElement(block, 'PRE') ? null : block;
        }
        if (!this.domUtils.isBlockElement(block) && !INLINE_CODE_WRAPPER_TAGS.has(block.tagName)) return null;
        const children = Array.from(block.childNodes || []);
        for (let i = children.length - 1; i >= 0; i--) {
            const child = children[i];
            if (!child) continue;
            if (child.nodeType === Node.TEXT_NODE) {
                const raw = child.textContent || '';
                if (raw.replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') === '') {
                    continue;
                }
                return null;
            }
            if (child.nodeType !== Node.ELEMENT_NODE) {
                continue;
            }
            if (this._isNavigationExcludedElement(child)) {
                continue;
            }
            if (child.tagName === 'BR') {
                continue;
            }
            if (child.tagName === 'CODE' && !this.domUtils.getParentElement(child, 'PRE')) {
                return child;
            }
            if (INLINE_CODE_WRAPPER_TAGS.has(child.tagName)) return this._getTrailingInlineCodeElement(child);
            return null;
        }
        return null;
    }

    _placeCursorAfterTrailingInlineCode(block, selection) {
        if (!selection || !block) {
            return false;
        }
        const code = this._getTrailingInlineCodeElement(block);
        return this._placeCursorAfterInlineCodeElement(code, selection);
    }

    _getInlineCodeBoundaryElement(code) {
        let boundary = code;
        while (boundary?.parentElement && INLINE_CODE_WRAPPER_TAGS.has(boundary.parentElement.tagName)) {
            const parent = boundary.parentElement;
            if (!Array.from(parent.childNodes).every(node => node === boundary ||
                (node.nodeType === Node.TEXT_NODE && (node.mdwCaretAnchor || node.textContent === '') &&
                    (node.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '') === '') ||
                this._isNavigationExcludedElement(node))) break;
            boundary = parent;
        }
        return boundary;
    }

    _placeCursorAfterInlineCodeElement(code, selection) {
        if (!selection) return false;
        if (!code || !code.parentElement) {
            return false;
        }
        const boundaryElement = this._getInlineCodeBoundaryElement(code);
        const parent = boundaryElement.parentElement;
        const hasOnlyCaretPlaceholders = (text) => {
            return (text || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') === '';
        };

        let anchor = null;
        const nextSibling = boundaryElement.nextSibling;
        if (nextSibling &&
            nextSibling.nodeType === Node.TEXT_NODE &&
            (nextSibling.mdwCaretAnchor || nextSibling.textContent === '') &&
            hasOnlyCaretPlaceholders(nextSibling.textContent)) {
            anchor = nextSibling;
            if ((anchor.textContent || '') !== INLINE_CODE_RIGHT_CARET_ANCHOR) {
                anchor.textContent = INLINE_CODE_RIGHT_CARET_ANCHOR;
                anchor.mdwCaretAnchor = { character: INLINE_CODE_RIGHT_CARET_ANCHOR, text: INLINE_CODE_RIGHT_CARET_ANCHOR, offset: 0 };
            }
        } else {
            anchor = document.createTextNode(INLINE_CODE_RIGHT_CARET_ANCHOR);
            anchor.mdwCaretAnchor = { character: INLINE_CODE_RIGHT_CARET_ANCHOR, text: INLINE_CODE_RIGHT_CARET_ANCHOR, offset: 0 };
            if (nextSibling) {
                parent.insertBefore(anchor, nextSibling);
            } else {
                parent.appendChild(anchor);
            }
        }

        this._placeCollapsedCaret(selection, anchor, (anchor.textContent || '').length);
        this.clearInlineCodeBoundaryState();
        return true;
    }

    normalizeInlineCodeLineEnd(selection) {
        if (!selection?.rangeCount || !selection.isCollapsed) return;
        const range = selection.getRangeAt(0);
        const node = range.startContainer;
        const insideCode = this.domUtils.getParentElement(node, 'CODE');
        const previous = node.childNodes[range.startOffset - 1];
        const code = insideCode || (previous?.tagName === 'CODE' ? previous : null);
        if (!code || this._isNavigationExcludedElement(code) || this.domUtils.getParentElement(code, 'PRE')) return;

        if (insideCode) {
            const position = this._getInlineCodeCursorInfo(range, code);
            if (!position || position.offset < position.total) return;
        }

        // Even a DOM position immediately after <code> can type into it in Chromium.
        this._placeCursorAfterInlineCodeElement(code, selection);
    }

    _getNestedListContainer(listItem) {
        if (!listItem) {
            return null;
        }
        const directList = Array.from(listItem.children).find(
            child => child.tagName === 'UL' || child.tagName === 'OL'
        );
        if (directList) {
            return directList;
        }
        const descendantList = listItem.querySelector('ul, ol');
        if (descendantList) {
            return descendantList;
        }
        const next = listItem.nextElementSibling;
        if (next && (next.tagName === 'UL' || next.tagName === 'OL')) {
            return next;
        }
        return null;
    }

    _getListItemFromContainer(container, offset, direction) {
        if (!container) {
            return null;
        }
        const getDirectListItems = (list) => list
            ? Array.from(list.children || []).filter((child) => child.tagName === 'LI')
            : [];
        const resolveVisibleListItem = (listItem, preferredDirection = direction) => {
            if (!this._isIndentWrapperListItem(listItem)) {
                return listItem;
            }
            const nestedList = this._getNestedListContainer(listItem);
            const children = getDirectListItems(nestedList);
            const target = preferredDirection === 'up'
                ? children[children.length - 1]
                : children[0];
            return target ? resolveVisibleListItem(target, preferredDirection) : listItem;
        };
        const findListItemAroundIndex = (nodes, index, searchDirection) => {
            if (!nodes || nodes.length === 0) {
                return null;
            }
            if (searchDirection === 'down') {
                for (let i = index; i < nodes.length; i++) {
                    const node = nodes[i];
                    if (node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI') {
                        return resolveVisibleListItem(node, searchDirection);
                    }
                }
                for (let i = index - 1; i >= 0; i--) {
                    const node = nodes[i];
                    if (node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI') {
                        return resolveVisibleListItem(node, searchDirection);
                    }
                }
                return null;
            }
            for (let i = index; i >= 0; i--) {
                const node = nodes[i];
                if (node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI') {
                    return resolveVisibleListItem(node, searchDirection);
                }
            }
            for (let i = index + 1; i < nodes.length; i++) {
                const node = nodes[i];
                if (node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI') {
                    return resolveVisibleListItem(node, searchDirection);
                }
            }
            return null;
        };
        if (container.nodeType === Node.ELEMENT_NODE &&
            (container.tagName === 'UL' || container.tagName === 'OL')) {
            const children = Array.from(container.childNodes);
            const parentListItem = this.domUtils.getParentElement(container, 'LI');

            const listItemChildren = children.filter(
                child => child && child.nodeType === Node.ELEMENT_NODE && child.tagName === 'LI'
            );

            if (direction === 'up' && parentListItem && offset <= 0) {
                const firstChildListItem = listItemChildren.length > 0 ? listItemChildren[0] : null;
                if (this._isIndentWrapperListItem(parentListItem) && firstChildListItem) {
                    return firstChildListItem;
                }
                if (firstChildListItem) {
                    const selection = window.getSelection();
                    if (selection && selection.rangeCount > 0) {
                        const activeRange = selection.getRangeAt(0);
                        if (activeRange.collapsed &&
                            activeRange.startContainer === container &&
                            activeRange.startOffset === offset) {
                            const caretRect = this._getCaretRect(activeRange);
                            const firstChildRect = firstChildListItem.getBoundingClientRect
                                ? firstChildListItem.getBoundingClientRect()
                                : null;
                            if (caretRect && firstChildRect &&
                                Number.isFinite(caretRect.top) &&
                                Number.isFinite(firstChildRect.top) &&
                                caretRect.top >= firstChildRect.top - 2) {
                                return firstChildListItem;
                            }
                        }
                    }
                }
                return parentListItem;
            }

            if (direction === 'down' && parentListItem && offset >= children.length) {
                if (this._isIndentWrapperListItem(parentListItem) && listItemChildren.length > 0) {
                    return listItemChildren[listItemChildren.length - 1];
                }
                return parentListItem;
            }

            if (direction === 'down') {
                const start = Math.max(0, Math.min(offset, children.length));
                for (let i = start; i < children.length; i++) {
                    const child = children[i];
                    if (child && child.nodeType === Node.ELEMENT_NODE && child.tagName === 'LI') {
                        return child;
                    }
                }
                for (let i = start - 1; i >= 0; i--) {
                    const child = children[i];
                    if (child && child.nodeType === Node.ELEMENT_NODE && child.tagName === 'LI') {
                        return child;
                    }
                }
            } else {
                const start = Math.min(offset - 1, children.length - 1);
                for (let i = start; i >= 0; i--) {
                    const child = children[i];
                    if (child && child.nodeType === Node.ELEMENT_NODE && child.tagName === 'LI') {
                        return child;
                    }
                }
                for (let i = Math.max(0, start + 1); i < children.length; i++) {
                    const child = children[i];
                    if (child && child.nodeType === Node.ELEMENT_NODE && child.tagName === 'LI') {
                        return child;
                    }
                }
            }

            if (parentListItem) {
                return parentListItem;
            }
        }
        // キャレットが UL/OL 直下の空白テキストノードにある場合でも、
        // 近傍の LI を解決してリスト境界ナビゲーションを維持する。
        const parentList = container.parentElement;
        if (parentList && (parentList.tagName === 'UL' || parentList.tagName === 'OL')) {
            const siblings = Array.from(parentList.childNodes || []);
            const boundaryIndex = siblings.indexOf(container);
            if (boundaryIndex >= 0) {
                if (direction === 'down') {
                    const candidate = findListItemAroundIndex(siblings, boundaryIndex + 1, 'down');
                    if (candidate) {
                        return candidate;
                    }
                } else {
                    const candidate = findListItemAroundIndex(siblings, boundaryIndex - 1, 'up');
                    if (candidate) {
                        return candidate;
                    }
                }
            }
            const parentListItem = this.domUtils.getParentElement(parentList, 'LI');
            if (parentListItem) {
                return parentListItem;
            }
        }
        return resolveVisibleListItem(this.domUtils.getParentElement(container, 'LI'), direction);
    }

    _getAdjacentNavigableNodeInDocument(element, direction) {
        let current = element;
        while (current && current !== this.editor) {
            let next = direction === 'up' ? current.previousSibling : current.nextSibling;
            while (next) {
                if (next.nodeType === Node.TEXT_NODE) {
                    if (!this._isIgnorableTextNode(next)) return next;
                } else if (next.nodeType === Node.ELEMENT_NODE && !this._isNavigationExcludedElement(next)) {
                    return this._getCalloutBoundaryBlock(next, direction);
                }
                next = direction === 'up' ? next.previousSibling : next.nextSibling;
            }
            current = current.parentElement;
        }
        return null;
    }

    _getNextNavigableElementInDocument(element) {
        let current = element;
        while (current && current !== this.editor) {
            const next = this._getNextNavigableElementSibling(current);
            if (next) {
                return next;
            }
            current = current.parentElement;
        }
        return null;
    }

    _getPrevNavigableElementInDocument(element) {
        let current = element;
        while (current && current !== this.editor) {
            const prev = this._getPrevNavigableElementSibling(current);
            if (prev) {
                // Descend to the last block only. Inline children (<br>, <code>,
                // <img>) are part of their block's last line, not a target of their own.
                let candidate = prev;
                let child = this._getLastNavigableChildElement(candidate);
                while (child && this._isNavigationBlockElement(child)) {
                    candidate = child;
                    child = this._getLastNavigableChildElement(candidate);
                }
                return candidate;
            }
            current = current.parentElement;
        }
        return null;
    }

    _isNavigationBlockElement(element) {
        return this.domUtils.isBlockElement(element) ||
            ['UL', 'OL', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH'].includes(element.tagName);
    }

    /**
     * 引用ブロックの最後の子ブロックを返す
     * Range#getClientRects は子ブロックの箱も返すため、引用全体で表示行を取ると全行が1行にまとまる。
     * @param {Element} block
     * @returns {Element} 引用でなければ block のまま
     */
    _getLastBlockInQuote(block) {
        let current = block;
        while (current && (current.tagName === 'BLOCKQUOTE' || current.matches?.('[data-mdw-callout="true"]'))) {
            if (current.matches('[data-mdw-callout="true"]')) {
                current = this._getCalloutBoundaryBlock(current, 'up');
                if (current.matches('[data-mdw-callout="true"]')) break;
                continue;
            }
            const lastChild = this._getLastNavigableChildElement(current);
            if (!lastChild) {
                break;
            }
            current = lastChild;
        }
        return current;
    }

    _normalizeSelectionAtEditorEnd(range) {
        const selection = window.getSelection();
        if (!selection || !range) {
            return;
        }
        const container = range.startContainer;
        if (container && container.nodeType === Node.TEXT_NODE && !this._isIgnorableTextNode(container)) {
            const newRange = document.createRange();
            const maxOffset = (container.textContent || '').length;
            newRange.setStart(container, Math.min(range.startOffset, maxOffset));
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return;
        }
        const element = container && container.nodeType === Node.ELEMENT_NODE ? container : null;
        let targetText = null;
        if (element) {
            targetText = this._getLastNavigableTextNode(element);
        }
        if (!targetText) {
            targetText = this._getLastNavigableTextNode(this.editor);
        }
        if (targetText) {
            this._placeCollapsedCaret(selection, targetText, targetText.textContent.length);
        }
    }

    _normalizeSelectionForNavigation(selection, direction = null) {
        if (!selection || !selection.rangeCount) {
            return false;
        }
        const range = selection.getRangeAt(0);
        const container = range.startContainer;
        const element = container && container.nodeType === Node.ELEMENT_NODE ? container : container?.parentElement;
        const isInlineCodeBoundaryPlaceholder =
            container && container.nodeType === Node.TEXT_NODE && this._isInlineCodeBoundaryPlaceholder(container);
        let invalid = false;

        if (!this.editor.contains(container)) {
            invalid = true;
        } else if (container.nodeType === Node.TEXT_NODE &&
            this._isIgnorableTextNode(container) &&
            !isInlineCodeBoundaryPlaceholder) {
            // リストアイテム内のプレースホルダーテキスト（&nbsp;等）は
            // ナビゲーション上は有効な位置として扱う（エディタ末尾にジャンプさせない）
            const listItemForNormalize = this.domUtils.getParentElement(container, 'LI');
            const listContainerForNormalize =
                this.domUtils.getParentElement(container, 'UL') ||
                this.domUtils.getParentElement(container, 'OL');
            // Ctrl+K直後の空段落など、ブロック要素内のプレースホルダーは
            // 有効なキャレット位置として扱う（末尾への誤補正を防ぐ）。
            let blockForNormalize = container.parentElement;
            let hasExcludedAncestor = false;
            while (blockForNormalize && blockForNormalize !== this.editor && !this.domUtils.isBlockElement(blockForNormalize)) {
                if (this._isNavigationExcludedElement(blockForNormalize)) {
                    hasExcludedAncestor = true;
                    break;
                }
                blockForNormalize = blockForNormalize.parentElement;
            }
            const hasValidBlockContext =
                !hasExcludedAncestor &&
                !!blockForNormalize &&
                blockForNormalize !== this.editor &&
                !this._isNavigationExcludedElement(blockForNormalize);

            if (!listItemForNormalize && !listContainerForNormalize && !hasValidBlockContext) {
                invalid = true;
            }
        } else if (element) {
            let current = element;
            while (current && current !== this.editor) {
                if (this._isNavigationExcludedElement(current)) {
                    invalid = true;
                    break;
                }
                current = current.parentElement;
            }
        }

        if (invalid) {
            // Older history snapshots or a browser hit-test can leave a caret
            // in a generated callout title. Recover locally instead of getting
            // stuck vertically or jumping to the end of the document.
            const title = element?.closest('.mdw-callout-title[contenteditable="false"]');
            if (range.collapsed && title && this.editor.contains(title) &&
                title.parentElement?.matches('[data-mdw-callout="true"]')) {
                const block = this._getCalloutBoundaryBlock(title.parentElement, 'down');
                const text = this._getFirstNavigableTextNode(block);
                this._placeCollapsedCaret(selection, text || block, 0);
                return true;
            }
            // Vertical table navigation is owned by TableManager. If a browser probe
            // leaves the caret on an edge/handle, keep it there for that manager to
            // recover on the next event instead of converting it to the editor end.
            if (direction === 'up' || direction === 'down') {
                return true;
            }
            this._normalizeSelectionAtEditorEnd(range);
            return true;
        }
        return false;
    }

    _getNextSiblingForNavigation(node) {
        const isBlockBoundary = (element) => {
            if (!element || element.nodeType !== Node.ELEMENT_NODE) {
                return false;
            }
            if (this.domUtils.isBlockElement(element)) {
                return true;
            }
            return element.tagName === 'LI' ||
                element.tagName === 'TD' ||
                element.tagName === 'TH' ||
                element.tagName === 'TR' ||
                element.tagName === 'PRE';
        };
        const getValidSibling = (start) => {
            let sibling = start;
            while (sibling) {
                if (sibling.nodeType === Node.TEXT_NODE) {
                    if (!this._isIgnorableTextNode(sibling)) {
                        return sibling;
                    }
                } else if (sibling.nodeType === Node.ELEMENT_NODE) {
                    if (!this._isNavigationExcludedElement(sibling)) {
                        // 水平線も有効なナビゲーションターゲットとして返す
                        return this._getCalloutBoundaryBlock(sibling, 'down');
                    }
                }
                sibling = sibling.nextSibling;
            }
            return null;
        };

        let current = node;
        while (current && current !== this.editor) {
            const sibling = getValidSibling(current.nextSibling);
            if (sibling) {
                return sibling;
            }
            const parent = current.parentElement;
            if (!parent || parent === this.editor || isBlockBoundary(parent)) {
                break;
            }
            current = parent;
        }
        return null;
    }

    _getPrevSiblingForNavigation(node) {
        const isBlockBoundary = (element) => {
            if (!element || element.nodeType !== Node.ELEMENT_NODE) {
                return false;
            }
            if (this.domUtils.isBlockElement(element)) {
                return true;
            }
            return element.tagName === 'LI' ||
                element.tagName === 'TD' ||
                element.tagName === 'TH' ||
                element.tagName === 'TR' ||
                element.tagName === 'PRE';
        };
        const getValidSibling = (start) => {
            let sibling = start;
            while (sibling) {
                if (sibling.nodeType === Node.TEXT_NODE) {
                    if (!this._isIgnorableTextNode(sibling)) {
                        return sibling;
                    }
                } else if (sibling.nodeType === Node.ELEMENT_NODE) {
                    if (!this._isNavigationExcludedElement(sibling)) {
                        // 水平線も有効なナビゲーションターゲットとして返す
                        return this._getCalloutBoundaryBlock(sibling, 'up');
                    }
                }
                sibling = sibling.previousSibling;
            }
            return null;
        };

        let current = node;
        while (current && current !== this.editor) {
            const sibling = getValidSibling(current.previousSibling);
            if (sibling) {
                return sibling;
            }
            const parent = current.parentElement;
            if (!parent || parent === this.editor || isBlockBoundary(parent)) {
                break;
            }
            current = parent;
        }
        return null;
    }

    _getImageFromNavigationCandidate(node) {
        if (!node) {
            return null;
        }
        if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'IMG') {
            return node;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }
        if (this._isNavigationExcludedElement(node)) {
            return null;
        }

        const getMeaningfulChildren = (element) => {
            return Array.from(element.childNodes || []).filter((child) => {
                if (child.nodeType === Node.TEXT_NODE) {
                    return !this._isIgnorableTextNode(child);
                }
                if (child.nodeType === Node.ELEMENT_NODE) {
                    if (this._isNavigationExcludedElement(child)) return false;
                    if (child.tagName === 'BR') return false;
                    return true;
                }
                return false;
            });
        };

        let current = node;
        let depth = 0;
        while (current && current.nodeType === Node.ELEMENT_NODE && depth < 8) {
            if (current.tagName === 'IMG') {
                return current;
            }
            const meaningfulChildren = getMeaningfulChildren(current);
            if (meaningfulChildren.length !== 1) {
                return null;
            }
            const next = meaningfulChildren[0];
            if (next.nodeType !== Node.ELEMENT_NODE) {
                return null;
            }
            current = next;
            depth++;
        }

        return current && current.nodeType === Node.ELEMENT_NODE && current.tagName === 'IMG'
            ? current
            : null;
    }

    _getFirstMeaningfulNode(node) {
        if (!node) {
            return null;
        }
        if (node.nodeType === Node.TEXT_NODE) {
            return this._isIgnorableTextNode(node) ? null : node;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }
        if (this._isNavigationExcludedElement(node) || node.tagName === 'BR') {
            return null;
        }
        if (node.tagName === 'IMG') {
            return node;
        }
        for (const child of Array.from(node.childNodes || [])) {
            const candidate = this._getFirstMeaningfulNode(child);
            if (candidate) {
                return candidate;
            }
        }
        return null;
    }

    _getLastMeaningfulNode(node) {
        if (!node) {
            return null;
        }
        if (node.nodeType === Node.TEXT_NODE) {
            return this._isIgnorableTextNode(node) ? null : node;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }
        if (this._isNavigationExcludedElement(node) || node.tagName === 'BR') {
            return null;
        }
        if (node.tagName === 'IMG') {
            return node;
        }
        const children = Array.from(node.childNodes || []);
        for (let i = children.length - 1; i >= 0; i--) {
            const candidate = this._getLastMeaningfulNode(children[i]);
            if (candidate) {
                return candidate;
            }
        }
        return null;
    }

    _getLeadingImageInBlock(block) {
        if (!block || block.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }
        const first = this._getFirstMeaningfulNode(block);
        if (first && first.nodeType === Node.ELEMENT_NODE && first.tagName === 'IMG') {
            return first;
        }
        return null;
    }

    _getTrailingImageInBlock(block) {
        if (!block || block.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }
        const last = this._getLastMeaningfulNode(block);
        if (last && last.nodeType === Node.ELEMENT_NODE && last.tagName === 'IMG') {
            return last;
        }
        return null;
    }

    // A nested list has lines of its own; its first/last image is not the
    // first/last content of the parent item's line.
    _getListItemEdgeImage(listItem, edge) {
        if (!listItem || listItem.tagName !== 'LI') {
            return null;
        }
        const children = Array.from(listItem.childNodes || []);
        if (edge === 'end') children.reverse();
        for (const child of children) {
            if (child.nodeType === Node.ELEMENT_NODE && ['UL', 'OL'].includes(child.tagName)) {
                continue;
            }
            const node = edge === 'end'
                ? this._getLastMeaningfulNode(child)
                : this._getFirstMeaningfulNode(child);
            if (!node) continue;
            return node.nodeType === Node.ELEMENT_NODE && node.tagName === 'IMG' ? node : null;
        }
        return null;
    }

    _getImageAheadFromCollapsedRange(range) {
        if (!range || !range.collapsed) {
            return null;
        }
        const container = range.startContainer;
        const offset = range.startOffset;

        if (container.nodeType === Node.TEXT_NODE) {
            if (this._isIgnorableTextNode(container)) {
                const sibling = this._getNextSiblingForNavigation(container);
                return this._getImageFromNavigationCandidate(sibling);
            }
            const text = container.textContent || '';
            let probeOffset = Math.max(0, Math.min(offset, text.length));
            while (probeOffset < text.length && this._isInlineBoundaryChar(text[probeOffset])) {
                probeOffset++;
            }
            if (probeOffset < text.length) {
                return null;
            }
            const sibling = this._getNextSiblingForNavigation(container);
            return this._getImageFromNavigationCandidate(sibling);
        }

        if (container.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }

        let candidate = container.childNodes[offset] || null;
        while (candidate) {
            if (this._isIgnorableBoundaryNode(candidate)) {
                candidate = candidate.nextSibling;
                continue;
            }
            break;
        }

        return this._getImageFromNavigationCandidate(candidate);
    }

    _getImageBehindFromCollapsedRange(range) {
        if (!range || !range.collapsed) {
            return null;
        }
        const container = range.startContainer;
        const offset = range.startOffset;

        if (container.nodeType === Node.TEXT_NODE) {
            if (this._isIgnorableTextNode(container)) {
                const sibling = this._getPrevSiblingForNavigation(container);
                return this._getImageFromNavigationCandidate(sibling);
            }
            const text = container.textContent || '';
            let probeOffset = Math.max(0, Math.min(offset, text.length));
            while (probeOffset > 0 && this._isInlineBoundaryChar(text[probeOffset - 1])) {
                probeOffset--;
            }
            if (probeOffset > 0) {
                return null;
            }
            const sibling = this._getPrevSiblingForNavigation(container);
            return this._getImageFromNavigationCandidate(sibling);
        }

        if (container.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }

        let index = offset - 1;
        let candidate = index >= 0 ? container.childNodes[index] : null;
        while (candidate) {
            if (this._isIgnorableBoundaryNode(candidate)) {
                index--;
                candidate = index >= 0 ? container.childNodes[index] : null;
                continue;
            }
            break;
        }

        return this._getImageFromNavigationCandidate(candidate);
    }

    _getSelectedImageNode(range) {
        if (!range || range.collapsed) {
            return null;
        }
        const isSameElementContainerSelection =
            range.startContainer === range.endContainer &&
            range.startContainer.nodeType === Node.ELEMENT_NODE;

        if (isSameElementContainerSelection) {
            const container = range.startContainer;

            if (range.endOffset === range.startOffset + 1) {
                const selected = container.childNodes[range.startOffset];
                const selectedImage = this._getImageFromNavigationCandidate(selected);
                if (selectedImage) {
                    return selectedImage;
                }
            }

            // Some engines can report "whole wrapper selected" for image-only wrappers.
            const isWholeContainerSelection =
                container !== this.editor &&
                range.startOffset === 0 &&
                range.endOffset === (container.childNodes ? container.childNodes.length : 0);
            if (isWholeContainerSelection) {
                const wrappedImage = this._getImageFromNavigationCandidate(container);
                if (wrappedImage) {
                    return wrappedImage;
                }
            }
        }

        // Fallback: ranges that fully contain a single image wrapper (with only
        // placeholder text around it) should still behave as "image selected".
        const scopeRoot = range.commonAncestorContainer &&
            range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
            ? range.commonAncestorContainer
            : range.commonAncestorContainer?.parentElement;
        const scopedImages = Array.from((scopeRoot && scopeRoot.querySelectorAll)
            ? scopeRoot.querySelectorAll('img')
            : []);
        if (!scopedImages.length) {
            return null;
        }

        const coveredImages = [];
        for (const image of scopedImages) {
            if (!image || image.tagName !== 'IMG' || !this.editor.contains(image)) {
                continue;
            }
            const anchor = this._getImageCaretAnchorNode(image) || image;
            if (!anchor || !anchor.parentNode) {
                continue;
            }
            try {
                const nodeRange = document.createRange();
                nodeRange.selectNode(anchor);
                const containsStart = range.compareBoundaryPoints(Range.START_TO_START, nodeRange) <= 0;
                const containsEnd = range.compareBoundaryPoints(Range.END_TO_END, nodeRange) >= 0;
                if (containsStart && containsEnd) {
                    coveredImages.push(image);
                }
            } catch (e) {
                // ignore invalid range comparisons
            }
        }
        if (coveredImages.length !== 1) {
            return null;
        }

        let selectedText = '';
        try {
            selectedText = (range.toString() || '')
                .replace(/&ZeroWidthSpace;/gi, '')
                .replace(/[\u200B\u2060\uFEFF\u00A0]/g, '')
                .trim();
        } catch (e) {
            selectedText = '';
        }
        if (selectedText !== '') {
            return null;
        }

        return coveredImages[0];
    }

    _setForwardImageStep(image, container, offset) {
        if (!image || !container || typeof offset !== 'number') {
            this._forwardImageStep = null;
            return;
        }
        this._forwardImageStep = {
            image,
            container,
            offset
        };
    }

    _clearForwardImageStep() {
        this._forwardImageStep = null;
    }

    _setInlineCodeLeftBoundaryState(code, zone) {
        // Chromium can expose outside-left and inside-left as the same DOM Range.
        // Keep the logical side separately so one keypress always advances one step.
        const isValidZone = zone === 'outside-left' || zone === 'inside-left';
        if (!code || !isValidZone) {
            this._inlineCodeLeftBoundaryState = null;
            return;
        }
        this._inlineCodeLeftBoundaryState = { code, zone };
    }

    clearInlineCodeBoundaryState() {
        this._inlineCodeLeftBoundaryState = null;
    }

    hasActiveInlineCodeBoundaryState(selection = window.getSelection()) {
        const code = this._inlineCodeLeftBoundaryState?.code || null;
        if (!code || !code.isConnected || this.domUtils.getParentElement(code, 'PRE')) {
            this.clearInlineCodeBoundaryState();
            return false;
        }
        if (!this._isSelectionNearInlineCodeLeftBoundary(selection, code)) {
            this.clearInlineCodeBoundaryState();
            return false;
        }
        return true;
    }

    _getInlineCodeTextPosition(code, offset) {
        if (!code || code.nodeType !== Node.ELEMENT_NODE || code.tagName !== 'CODE') {
            return null;
        }
        // Native edits and paste can split one code span into several Text
        // nodes. Map a whole-code text offset back to its live DOM position.
        for (const node of this.domUtils.getTextNodes(code)) {
            const raw = node.textContent || '';
            const anchor = this.domUtils.getCaretAnchorOffset?.(node) ?? -1;
            const length = raw.length - (anchor >= 0 ? 1 : 0);
            if (length > 0 && offset <= length) {
                return { node, offset: offset + (anchor >= 0 && anchor <= offset ? 1 : 0) };
            }
            offset -= length;
        }
        return null;
    }

    _getInlineCodeAfterFirstCharPosition(code) {
        const range = document.createRange();
        range.selectNodeContents(code);
        range.collapse(true);
        const info = this._getInlineCodeCursorInfo(range, code);
        if (!info?.total) return null;
        return this._getInlineCodeTextPosition(code,
            this._getAdjacentInlineCodeTextOffset(info.text, 0, 'forward'));
    }

    _getAdjacentInlineCodeTextOffset(text, offset, direction) {
        for (const { index, segment } of inlineCodeGraphemeSegmenter.segment(text)) {
            const end = index + segment.length;
            if (direction === 'forward' && end > offset) return end;
            if (direction === 'backward' && end >= offset) return index;
        }
        return direction === 'forward' ? text.length : 0;
    }

    _placeCursorInsideInlineCodeStart(code, selection) {
        if (!selection || !code || code.nodeType !== Node.ELEMENT_NODE || code.tagName !== 'CODE') {
            return false;
        }
        if (this.domUtils.getParentElement(code, 'PRE')) {
            return false;
        }

        const visibleCodeText = code.textContent || '';
        const existingMarkers = Array.from(code.childNodes || []).filter(node => (
            node &&
            node.nodeType === Node.ELEMENT_NODE &&
            node.getAttribute?.(INLINE_CODE_LEFT_CARET_MARKER_ATTRIBUTE) === 'true'
        ));
        let marker = existingMarkers.shift() || null;
        existingMarkers.forEach(extraMarker => extraMarker.remove());
        if (!marker) {
            marker = document.createElement('span');
            marker.setAttribute(INLINE_CODE_LEFT_CARET_MARKER_ATTRIBUTE, 'true');
            marker.setAttribute('data-exclude-from-markdown', 'true');
            marker.setAttribute('contenteditable', 'false');
            marker.setAttribute('aria-hidden', 'true');
            marker.className = 'md-inline-code-left-caret-anchor';
        }

        const contentNodes = Array.from(code.childNodes || []).filter(node => node !== marker);
        const hasSingleTextNode = contentNodes.length === 1 &&
            contentNodes[0].nodeType === Node.TEXT_NODE;
        let firstTextNode = hasSingleTextNode ? contentNodes[0] : null;
        if (!firstTextNode) {
            contentNodes.forEach(node => node.remove());
            firstTextNode = document.createTextNode(visibleCodeText);
            code.appendChild(firstTextNode);
        }
        if (firstTextNode.textContent === '') {
            // An empty Text node cannot keep native input inside inline code.
            // Restore the editable anchor when returning after another block edit.
            firstTextNode.textContent = INLINE_CODE_RIGHT_CARET_ANCHOR;
            firstTextNode.mdwCaretAnchor = {
                character: INLINE_CODE_RIGHT_CARET_ANCHOR,
                text: INLINE_CODE_RIGHT_CARET_ANCHOR,
                offset: 0
            };
        }
        if (code.firstChild !== marker) {
            code.insertBefore(marker, code.firstChild || null);
        }

        const range = document.createRange();
        const anchorOffset = this.domUtils.getCaretAnchorOffset?.(firstTextNode) ?? -1;
        if (anchorOffset === 0 && firstTextNode.textContent.length === 1) {
            // Start empty-code input after its editable anchor. Starting before
            // it can make Chromium abandon the first IME composition when text
            // precedes the code, leaving the uncommitted text beside the commit.
            range.setStart(firstTextNode, 1);
        } else {
            // The atomic child boundary keeps the left edge of nonempty code
            // inside the code instead of lifting it to the element's outside.
            range.setStart(code, 1);
        }
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        const appliedRange = selection.rangeCount ? selection.getRangeAt(0) : range;
        const appliedCode = this.domUtils.getParentElement(appliedRange.startContainer, 'CODE');
        const appliedCursorInfo = (appliedRange.startContainer === code || appliedCode === code)
            ? this._getInlineCodeCursorInfo(appliedRange, code)
            : null;
        if (!appliedCursorInfo || appliedCursorInfo.offset !== 0) {
            this.clearInlineCodeBoundaryState();
            return false;
        }
        this._setInlineCodeLeftBoundaryState(code, 'inside-left');
        return true;
    }

    /** Resolve a root or placeholder boundary to a caret inside the same text line. */
    normalizeTextBlockCaret(selection = window.getSelection()) {
        if (!selection?.rangeCount || !selection.isCollapsed) return false;
        const range = selection.getRangeAt(0);
        const isTextBlock = (node) => node?.nodeType === Node.ELEMENT_NODE &&
            /^(?:P|DIV|H[1-6])$/.test(node.tagName) &&
            node.getAttribute('contenteditable') !== 'false' &&
            !(node.tagName === 'DIV' && node.querySelector('p, div, pre, blockquote, ul, ol, table, hr'));
        let target = range.startContainer;
        let offset = range.startOffset;
        if (target === this.editor) {
            const children = Array.from(this.editor.childNodes);
            const isEditorUi = (node) => node?.nodeType === Node.ELEMENT_NODE &&
                node.getAttribute('data-exclude-from-markdown') === 'true';
            let before = offset - 1;
            let after = offset;
            while (before >= 0 && isEditorUi(children[before])) before--;
            while (after < children.length && isEditorUi(children[after])) after++;

            const previous = children[before];
            target = previous || children[after];
            if (target?.nodeType === Node.TEXT_NODE) {
                offset = previous ? target.textContent.length : 0;
            } else if (isTextBlock(target) || (target?.matches?.('a, b, strong, em, i, s, del, code, span') &&
                !this._isNavigationExcludedElement(target))) {
                offset = previous ? target.childNodes.length : 0;
            } else {
                // Code blocks, tables and other atomic content have their own
                // gap caret handling. Keep an outside caret outside those blocks.
                return false;
            }
        } else if (!isTextBlock(target) || !this.editor.contains(target) ||
            offset !== target.childNodes.length || target.lastChild?.nodeName !== 'BR') {
            return false;
        }

        // The last BR is the browser's empty-line placeholder. Composing after
        // it also abandons the first character; composing before it keeps the
        // same empty line, including paragraphs containing several soft breaks.
        if (isTextBlock(target) && offset === target.childNodes.length &&
            target.lastChild?.nodeName === 'BR') {
            offset--;
        }

        this._placeCollapsedCaret(selection, target, offset);
        return true;
    }

    prepareInlineCodeComposition(selection = window.getSelection()) {
        if (!selection?.rangeCount || !selection.isCollapsed) return false;
        const range = selection.getRangeAt(0);
        if (!this.editor.contains(range.startContainer)) return false;
        const code = this.domUtils.getParentElement(range.startContainer, 'CODE');
        if (!code || code.closest('pre, [contenteditable="false"]')) return false;
        const prefix = document.createRange();
        prefix.selectNodeContents(code);
        prefix.setEnd(range.startContainer, range.startOffset);
        if (prefix.toString() !== '') return false;
        const text = this.domUtils.getFirstTextNode(code);
        if (!text) return false;

        // Chromium can commit the first composition prematurely at the atomic
        // left boundary when text precedes the code. A temporary text anchor
        // keeps composition inside the code; normal post-input cleanup removes
        // it. Add it only when composition starts so it cannot affect wrapping
        // or the separate inside/outside positions used by arrow navigation.
        if (this.domUtils.getCaretAnchorOffset(text) !== 0) {
            text.insertData(0, INLINE_CODE_RIGHT_CARET_ANCHOR);
            text.mdwCaretAnchor = {
                character: INLINE_CODE_RIGHT_CARET_ANCHOR,
                text: text.textContent,
                offset: 0
            };
        }
        this._placeCollapsedCaret(selection, text, 1);
        return true;
    }

    /**
     * Chromium tracks a composition by plain-text offset. When the text before
     * this block is a code block ending in a newline, "after that newline" and
     * "start of this block" are the same offset, so updating the composition
     * (k -> か) deletes across the boundary: the block is merged into the code
     * and the caret goes with it. Right after non-editable math, the first update
     * starts a second composition instead, and the first letter stays (k -> kか).
     * Text for a caret before an object that starts its line goes to the line above
     * or after the object, and a space that starts a line is deleted when text is
     * put before it.
     * A temporary anchor keeps the text apart from all of them.
     */
    prepareCompositionAnchor(selection = window.getSelection()) {
        if (!selection?.rangeCount || !selection.isCollapsed) return false;
        const range = selection.getRangeAt(0);
        if (!this.needsCompositionAnchor(range)) return false;
        const { startContainer: text, startOffset } = range;
        if (text.nodeType === Node.TEXT_NODE && startOffset > 0 && this._isCompositionStartAfterCodeBlock(text, startOffset)) {
            // They would be shown after the composed text.
            text.deleteData(0, startOffset);
        }
        this._insertCaretAnchor(selection, range);
        return true;
    }

    /**
     * The caret itself is also drawn there: at the end of the line above, or after
     * the object. Keep an anchor in front of the object while the caret is in it.
     */
    syncLineStartAnchor(selection = window.getSelection()) {
        const anchor = this._lineStartAnchor;
        if (anchor && selection?.isCollapsed && selection.anchorNode === anchor &&
            this.domUtils.getCaretAnchorOffset(anchor) >= 0) return;
        this.releaseLineStartAnchor(selection);
        if (!selection?.rangeCount || !selection.isCollapsed) return;
        const range = selection.getRangeAt(0);
        if (this.editor.contains(range.startContainer) && !this._isInNavigationExcludedElement(range.startContainer) &&
            this._getObjectAtLineStart(range.startContainer, range.startOffset)) {
            this._insertCaretAnchor(selection, range);
            this._lineStartAnchor = this._compositionAnchorText;
        }
    }

    /** Keys other than typing act on the document without the anchor. */
    releaseLineStartAnchor(selection = window.getSelection()) {
        const text = this._lineStartAnchor;
        this._lineStartAnchor = null;
        if (!text) return;
        if (this._compositionAnchorText === text) this._compositionAnchorText = null;
        if (!text.isConnected) return;
        const hasCaret = selection?.isCollapsed && selection.anchorNode === text;
        this.domUtils.deleteCaretAnchors(text);
        if (text.data !== '') return;
        const parent = text.parentNode;
        const index = Array.prototype.indexOf.call(parent.childNodes, text);
        text.remove();
        if (hasCaret) this._placeCollapsedCaret(selection, parent, index);
    }

    _insertCaretAnchor(selection, range) {
        const container = range.startContainer;
        let text = container;
        if (container.nodeType !== Node.TEXT_NODE) {
            text = document.createTextNode('');
            container.insertBefore(text, container.childNodes[range.startOffset] || null);
        }
        text.insertData(0, INLINE_CODE_RIGHT_CARET_ANCHOR);
        text.mdwCaretAnchor = {
            character: INLINE_CODE_RIGHT_CARET_ANCHOR,
            text: text.textContent,
            offset: 0
        };
        this._placeCollapsedCaret(selection, text, 1);
        this._compositionAnchorText = text;
    }

    needsCompositionAnchor(range) {
        const container = range.startContainer;
        return container !== this.editor && this.editor.contains(container) &&
            !this._isInNavigationExcludedElement(container) &&
            (this._isCompositionStartAfterCodeBlock(container, range.startOffset) ||
                this._isCompositionStartAfterMath(container, range.startOffset) ||
                this.needsLineStartAnchor(container, range.startOffset));
    }

    /** Whether the position is at the start of a line, before an object or a space. */
    needsLineStartAnchor(container, offset) {
        const { previous, next } = this._getLineStart(container, offset);
        return next?.nodeType === Node.TEXT_NODE ? /^ +[^ ]/.test(next.data) &&
            (previous || /^(?:P|LI|H[1-6]|TD|TH)$/.test(next.parentNode.nodeName))
            : !!this._getObjectAtLineStart(container, offset);
    }

    /** An object that directly follows the position and a checkbox or line break. */
    _getObjectAtLineStart(container, offset) {
        const { previous, next } = this._getLineStart(container, offset);
        return previous && next?.nodeType === Node.ELEMENT_NODE &&
            next.matches('[data-mdw-math], [contenteditable="false"]:not(img, [data-exclude-from-markdown])') ? next : null;
    }

    /** What is around a position with nothing before it on its line, or an empty object. */
    _getLineStart(container, offset) {
        const isText = container.nodeType === Node.TEXT_NODE;
        if (isText && offset > 0) return {};
        let previous = isText ? container.previousSibling : container.childNodes[offset - 1];
        let next = isText ? container : container.childNodes[offset];
        while (previous?.nodeType === Node.TEXT_NODE && previous.data === '') previous = previous.previousSibling;
        while (next?.nodeType === Node.TEXT_NODE && next.data === '') next = next.nextSibling;
        return previous && !/^(?:INPUT|BR)$/.test(previous.nodeName) ? {} : { previous, next };
    }

    /** Remove the temporary anchor once the browser no longer owns the text. */
    finishCompositionAnchor() {
        const text = this._compositionAnchorText;
        this._compositionAnchorText = null;
        if (!text?.isConnected) return false;
        const offset = this.domUtils.getCaretAnchorOffset(text);
        if (offset < 0) return false;

        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const caret = range?.collapsed && range.startContainer === text ? range.startOffset : -1;
        text.deleteData(offset, 1);
        delete text.mdwCaretAnchor;
        const parent = text.parentNode;
        const next = text.nextSibling;
        if (text.textContent === '') {
            // The composition was cancelled in an empty block.
            const index = Array.prototype.indexOf.call(parent.childNodes, text);
            if (next || text.previousSibling) {
                text.remove();
                if (caret >= 0) this._placeCollapsedCaret(selection, parent, index);
                return true;
            }
        } else if (next?.nodeName === 'BR' && next === parent.lastChild && !next.hasAttributes()) {
            // The placeholder of a formerly empty block would become a line break.
            next.remove();
        }
        if (caret >= 0) {
            this._placeCollapsedCaret(selection, text, Math.max(0, caret - (caret > offset ? 1 : 0)));
        }
        return true;
    }

    /**
     * An image has its own line in the editor, so the browser does not show the
     * spaces beside it, and drops them when the word next to them is edited.
     */
    rememberSpacesBesideImages(selection = window.getSelection()) {
        const edges = [];
        this._spacesBesideImages = { edges, isCaret: selection?.isCollapsed };
        if (!selection?.rangeCount) return;
        const { startContainer, endContainer } = selection.getRangeAt(0);
        const blocks = new Set([startContainer, endContainer].map((node) => {
            const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
            const block = element?.closest('p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote');
            return block && this.editor.contains(block) ? block : null;
        }));
        blocks.forEach((block) => block?.querySelectorAll('img').forEach((image) => {
            // The spaces beside a linked image are beside its link.
            let box = image;
            while (box.parentNode !== block && !box.previousSibling && !box.nextSibling) box = box.parentNode;
            for (const side of ['previousSibling', 'nextSibling']) {
                const text = box[side];
                if (text?.nodeType !== Node.TEXT_NODE) continue;
                const spaces = (side === 'nextSibling' ? /^ +/ : / +$/).exec(text.data)?.[0];
                const neighbor = spaces?.length === text.length ? text[side] : null;
                if (spaces && (spaces.length < text.length || (neighbor && neighbor.nodeName !== 'BR'))) {
                    edges.push({ box, side, spaces, neighbor, data: text.data });
                }
            }
        }));
    }

    restoreSpacesBesideImages({ inputType = '', data: input } = {}) {
        const { edges = [], isCaret } = this._spacesBesideImages || {};
        const count = (text) => text.replace(/[^ \u00a0]/g, '').length;
        for (const { box, side, spaces, neighbor, data } of edges) {
            const text = box.isConnected && this.editor.contains(box) ? box[side] : null;
            const isAfter = side === 'nextSibling';
            if (neighbor && text === neighbor) {
                // Only the spaces were between the image and, for example, bold text.
                box[isAfter ? 'after' : 'before'](document.createTextNode(spaces));
            }
            if (neighbor || text?.nodeType !== Node.TEXT_NODE || !text.data || text.data === data) continue;
            const run = (isAfter ? /^[ \u00a0]*/ : /[ \u00a0]*$/).exec(text.data)[0];
            if ((isAfter ? run[0] : run[run.length - 1]) === ' ') continue;

            // Next to other spaces the browser may instead make them visible.
            const isInput = isCaret && inputType.startsWith('insert') && typeof input === 'string';
            const isDeletion = isCaret && inputType.startsWith('deleteContent');
            const isSpaceDeleted = isDeletion && text.data.length - count(text.data) === data.length - count(data);
            const isKept = (isInput || isDeletion) &&
                count(text.data) >= count(data) + (isInput ? count(input) : 0) - (isSpaceDeleted ? 1 : 0);
            const start = isAfter ? 0 : text.length - run.length;
            if (!isKept && (!run || isInput || isDeletion)) {
                // A caret in the text moves along with it.
                text.insertData(isAfter ? 0 : text.length, spaces);
            } else if (isKept && run.length >= spaces.length) {
                const typed = '\u00a0'.repeat(run.length - spaces.length);
                const { anchorNode, anchorOffset } = window.getSelection();
                text.replaceData(start, run.length, isAfter ? spaces + typed : typed + spaces);
                if (anchorNode === text) this._placeCollapsedCaret(window.getSelection(), text, anchorOffset);
            }
        }
    }

    _isCompositionStartAfterMath(container, offset) {
        let previous;
        if (container.nodeType === Node.TEXT_NODE) {
            if (offset > 0) return false;
            previous = container.previousSibling;
        } else {
            previous = container.childNodes[offset - 1];
        }
        while (previous?.nodeType === Node.TEXT_NODE && previous.data === '') previous = previous.previousSibling;
        return previous?.nodeType === Node.ELEMENT_NODE && previous.matches('[data-mdw-math]');
    }

    _isCompositionStartAfterCodeBlock(container, offset) {
        let start = container;
        if (container.nodeType === Node.TEXT_NODE) {
            // Spaces at the start of a block are not shown.
            if (/[^ \t\n]/.test(container.data.slice(0, offset))) return false;
        } else if (container.childNodes.length > 0) {
            start = container.childNodes[offset];
            if (!start) {
                if (container.textContent !== '') return false;
                start = container.lastChild;
            }
        }
        const walker = document.createTreeWalker(this.editor, NodeFilter.SHOW_TEXT);
        walker.currentNode = start;
        let previous;
        while ((previous = walker.previousNode())) {
            const pre = previous.parentElement?.closest('pre');
            // An HTML block is read-only as a whole, and only its toolbar is not part of its text.
            const isInReadOnlyBlock = pre?.getAttribute('contenteditable') === 'false' &&
                !previous.parentElement.closest('.code-block-toolbar, [data-exclude-from-markdown]');
            if (pre && (isInReadOnlyBlock || !this._isInNavigationExcludedElement(previous))) {
                if (previous.data === '') continue;
                return /\n[ \t]*$/.test(previous.data) && !pre.contains(container);
            }
            if (previous.data.trim() !== '' && !this._isInNavigationExcludedElement(previous)) return false;
        }
        return false;
    }

    _isSelectionNearInlineCodeLeftBoundary(selection, code) {
        if (!selection || !selection.rangeCount || !selection.isCollapsed || !code) {
            return false;
        }
        const range = selection.getRangeAt(0);
        if (this._isRangeOutsideLeftOfInlineCode(range, code)) {
            return true;
        }
        const currentCode = this.domUtils.getParentElement(range.startContainer, 'CODE');
        if (currentCode !== code) {
            return false;
        }
        const cursorInfo = this._getInlineCodeCursorInfo(range, code);
        return !!cursorInfo && cursorInfo.offset === 0;
    }

    _moveCursorAfterFirstInlineCodeCharacter(code, selection) {
        const firstStepPos = this._getInlineCodeAfterFirstCharPosition(code);
        if (!firstStepPos) {
            this.clearInlineCodeBoundaryState();
            return false;
        }
        this._placeCollapsedCaret(selection, firstStepPos.node, firstStepPos.offset);
        this.clearInlineCodeBoundaryState();
        return true;
    }

    _isRangeOutsideLeftOfInlineCode(range, code) {
        if (!range || !range.collapsed || !code) {
            return false;
        }

        const container = range.startContainer;
        const offset = range.startOffset;
        const boundaryElement = this._getInlineCodeBoundaryElement(code);
        if (container === code && offset === 0) {
            return false;
        }

        if (container && container.nodeType === Node.TEXT_NODE) {
            if (this._isInlineCodeBoundaryPlaceholder(container) && container.nextSibling === boundaryElement) {
                return true;
            }
            const text = container.textContent || '';
            const nextSibling = container.nextSibling;
            const boundaryNext = (
                nextSibling &&
                nextSibling.nodeType === Node.TEXT_NODE &&
                this._isInlineCodeBoundaryPlaceholder(nextSibling) &&
                nextSibling.nextSibling === boundaryElement
            ) ? nextSibling : null;
            if (container.nextSibling === boundaryElement) {
                // If the caret is inside trailing boundary chars (ZWSP/WJ/FEFF) just before code,
                // treat it as outside-left so the logical boundary state can enter inside-left reliably.
                let trailingBoundaryStart = text.length;
                while (trailingBoundaryStart > 0 &&
                    this._isInlineBoundaryChar(text[trailingBoundaryStart - 1])) {
                    trailingBoundaryStart--;
                }
                if (offset >= trailingBoundaryStart) {
                    return true;
                }
            }
            if (boundaryNext) {
                let trailingBoundaryStart = text.length;
                while (trailingBoundaryStart > 0 &&
                    this._isInlineBoundaryChar(text[trailingBoundaryStart - 1])) {
                    trailingBoundaryStart--;
                }
                if (offset >= trailingBoundaryStart) {
                    return true;
                }
            }
            return false;
        }

        if (!container || container.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }

        const candidate = container.childNodes[offset] || null;
        if (candidate === boundaryElement) {
            return true;
        }
        if (candidate &&
            candidate.nodeType === Node.ELEMENT_NODE &&
            this._getLeadingInlineCodeElement(candidate) === code) {
            // A leading inline-code-only block can be exposed by WebView as the
            // boundary before the entire block (for example editor:0).
            return true;
        }
        if (candidate &&
            candidate.nodeType === Node.TEXT_NODE &&
            this._isInlineCodeBoundaryPlaceholder(candidate) &&
            candidate.nextSibling === boundaryElement) {
            return true;
        }
        return false;
    }

    _consumeInlineCodeLeftBoundaryForward(selection) {
        const state = this._inlineCodeLeftBoundaryState;
        const code = state?.code || null;
        if (!code || !code.isConnected || this.domUtils.getParentElement(code, 'PRE')) {
            this.clearInlineCodeBoundaryState();
            return false;
        }
        if (!this._isSelectionNearInlineCodeLeftBoundary(selection, code)) {
            this.clearInlineCodeBoundaryState();
            return false;
        }
        if (state.zone === 'outside-left') {
            return this._placeCursorInsideInlineCodeStart(code, selection);
        }
        if (state.zone === 'inside-left') {
            return this._moveCursorAfterFirstInlineCodeCharacter(code, selection);
        }
        this.clearInlineCodeBoundaryState();
        return false;
    }

    _consumeInlineCodeLeftBoundaryBackward(selection) {
        const state = this._inlineCodeLeftBoundaryState;
        const code = state?.code || null;
        if (!code || !code.isConnected || this.domUtils.getParentElement(code, 'PRE')) {
            this.clearInlineCodeBoundaryState();
            return false;
        }
        if (!this._isSelectionNearInlineCodeLeftBoundary(selection, code)) {
            this.clearInlineCodeBoundaryState();
            return false;
        }
        if (state.zone === 'inside-left') {
            return this._placeCursorBeforeInlineCodeElement(code, selection);
        }
        this.clearInlineCodeBoundaryState();
        return false;
    }

    _isSameForwardImageStep(image, container, offset) {
        if (!this._forwardImageStep) {
            return false;
        }
        return this._forwardImageStep.image === image &&
            this._forwardImageStep.container === container &&
            this._forwardImageStep.offset === offset;
    }

    _collapseRangeAfterNode(range, node) {
        if (!range || !node || !node.parentNode) {
            return false;
        }

        let targetNode = node;
        if (targetNode.nodeType === Node.ELEMENT_NODE && targetNode.tagName === 'IMG') {
            const shouldCreateTextAnchor = this._shouldCreateImageRightEdgeTextAnchor(targetNode);
            const rightEdgeAnchor = this._getImageRightEdgeTextAnchor(targetNode, { create: shouldCreateTextAnchor });
            if (rightEdgeAnchor && rightEdgeAnchor.nodeType === Node.TEXT_NODE) {
                range.setStart(rightEdgeAnchor, 0);
                range.collapse(true);
                return true;
            }
            const caretAnchor = this._getImageCaretAnchorNode(targetNode);
            if (caretAnchor && caretAnchor.parentNode) {
                targetNode = caretAnchor;
            }
        }

        const parent = targetNode.parentNode;
        const index = Array.prototype.indexOf.call(parent.childNodes, targetNode);
        if (index < 0) {
            return false;
        }
        range.setStart(parent, index + 1);
        range.collapse(true);
        return true;
    }

    _collapseRangeBeforeNode(range, node) {
        if (!range || !node || !node.parentNode) {
            return false;
        }
        let targetNode = node;
        if (targetNode.nodeType === Node.ELEMENT_NODE && targetNode.tagName === 'IMG') {
            const caretAnchor = this._getImageCaretAnchorNode(targetNode);
            if (caretAnchor && caretAnchor.parentNode) {
                targetNode = caretAnchor;
            }
        }

        const parent = targetNode.parentNode;
        const index = Array.prototype.indexOf.call(parent.childNodes, targetNode);
        if (index < 0) {
            return false;
        }
        range.setStart(parent, index);
        range.collapse(true);
        return true;
    }

    _isCollapsedRangeAtNodeBoundary(range, node, boundary = 'after') {
        if (!range || !range.collapsed || !node || !node.parentNode) {
            return false;
        }

        let targetNode = node;
        const imageNode = (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'IMG')
            ? node
            : null;
        if (imageNode) {
            const caretAnchor = this._getImageCaretAnchorNode(imageNode);
            if (caretAnchor && caretAnchor.parentNode) {
                targetNode = caretAnchor;
            }
        }

        const parent = targetNode.parentNode;
        const index = Array.prototype.indexOf.call(parent.childNodes, targetNode);
        if (index < 0) {
            return false;
        }
        const expectedOffset = boundary === 'before' ? index : index + 1;

        if (boundary === 'after' && imageNode) {
            const rightEdgeAnchor = this._getImageRightEdgeTextAnchor(imageNode, { create: false });
            if (rightEdgeAnchor &&
                range.startContainer === rightEdgeAnchor &&
                range.startOffset >= 0 &&
                range.startOffset <= (rightEdgeAnchor.textContent || '').length) {
                return true;
            }
            // The start of the text right after the image is the same boundary.
            // editor.js places the right-edge caret there when text follows the image.
            if (range.startContainer === targetNode.nextSibling &&
                range.startContainer.nodeType === Node.TEXT_NODE &&
                range.startOffset === 0) {
                return true;
            }
        }
        if (boundary === 'before' && imageNode) {
            const caretAnchor = this._getImageCaretAnchorNode(imageNode) || imageNode;
            const leftEdgeAnchor = caretAnchor ? caretAnchor.previousSibling : null;
            if (leftEdgeAnchor && leftEdgeAnchor.nodeType === Node.TEXT_NODE) {
                const raw = leftEdgeAnchor.textContent || '';
                const compact = raw.replace(/[\u00A0\s]/g, '');
                const hasPlaceholderSignal =
                    /&ZeroWidthSpace;/i.test(compact) ||
                    /[\u200B\u2060\uFEFF]/.test(compact);
                const normalized = compact
                    .replace(/&ZeroWidthSpace;/gi, '')
                    .replace(/[\u200B\u2060\uFEFF]/g, '');
                const boundaryOnly =
                    normalized === '' ||
                    (hasPlaceholderSignal && normalized.replace(/["']/g, '') === '');
                if (boundaryOnly &&
                    range.startContainer === leftEdgeAnchor &&
                    range.startOffset >= 0 &&
                    range.startOffset <= raw.length) {
                    return true;
                }
            }
        }

        if (range.startContainer !== parent) {
            return false;
        }
        if (range.startOffset === expectedOffset) {
            return true;
        }

        if (boundary === 'after' && range.startOffset > expectedOffset) {
            for (let i = expectedOffset; i < range.startOffset; i++) {
                const between = parent.childNodes[i];
                if (!this._isIgnorableBoundaryNode(between)) {
                    return false;
                }
            }
            return true;
        }

        if (boundary === 'before' && range.startOffset < expectedOffset) {
            for (let i = range.startOffset; i < expectedOffset; i++) {
                const between = parent.childNodes[i];
                if (!this._isIgnorableBoundaryNode(between)) {
                    return false;
                }
            }
            return true;
        }

        return false;
    }

    _normalizeCollapsedImageAnchor(selection, direction = 'forward') {
        if (!selection || !selection.rangeCount || !selection.isCollapsed) {
            return false;
        }

        const range = selection.getRangeAt(0);
        const container = range.startContainer;
        if (!container || container.nodeType !== Node.ELEMENT_NODE || container.tagName !== 'IMG') {
            return false;
        }

        const normalizedRange = document.createRange();
        const moved = direction === 'backward'
            ? this._collapseRangeBeforeNode(normalizedRange, container)
            : this._collapseRangeAfterNode(normalizedRange, container);
        if (!moved) {
            return false;
        }

        selection.removeAllRanges();
        selection.addRange(normalizedRange);
        return true;
    }

    _snapRangeToTextGraphemeBoundary(range, direction) {
        // All horizontal routes (including crossing formatting wrappers) must
        // land on a whole visible character, never inside a surrogate pair or
        // a sequence joined by combining marks/ZWJ.
        if (range?.collapsed && range.startContainer.nodeType === Node.TEXT_NODE) {
            const node = range.startContainer;
            const text = node.textContent || '';
            const offset = range.startOffset;
            if (offset > 0 && offset < text.length) {
                const segment = inlineCodeGraphemeSegmenter.segment(text).containing(offset);
                if (segment && segment.index < offset) {
                    range.setStart(node, direction === 'forward'
                        ? segment.index + segment.segment.length : segment.index);
                    range.collapse(true);
                }
            }
        }
    }

    _adjustIntoInlineCodeBoundary(range, direction) {
        this._snapRangeToTextGraphemeBoundary(range, direction);
        if (!range) {
            return false;
        }

        const container = range.startContainer;
        const offset = range.startOffset;
        const currentCode = this.domUtils.getParentElement(container, 'CODE');
        const currentPre = currentCode ? this.domUtils.getParentElement(currentCode, 'PRE') : null;
        if (currentCode && !currentPre) {
            return false;
        }
        if (container.nodeType === Node.TEXT_NODE) {
            return false;
        }
        let candidate = null;

        if (container.nodeType === Node.ELEMENT_NODE) {
            if (direction === 'forward') {
                candidate = container.childNodes[offset] || null;
            } else if (direction === 'backward') {
                candidate = offset > 0 ? container.childNodes[offset - 1] : null;
            }
        }

        while (candidate && candidate.nodeType === Node.TEXT_NODE &&
            (candidate.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '') === '') {
            candidate = direction === 'forward' ? candidate.nextSibling : candidate.previousSibling;
        }

        let codeElement = null;
        if (candidate) {
            if (candidate.nodeType === Node.ELEMENT_NODE && candidate.tagName === 'CODE') {
                codeElement = candidate;
            } else {
                codeElement = this._getTrailingInlineCodeElement(candidate) ||
                    this.domUtils.getParentElement(candidate, 'CODE');
            }
        }

        if (!codeElement) {
            return false;
        }

        const preBlock = this.domUtils.getParentElement(codeElement, 'PRE');
        if (preBlock) {
            return false;
        }

        // Forward movement should stop at outside-left first; the next keypress enters inside-left.
        if (direction === 'forward') {
            this._setInlineCodeLeftBoundaryState(codeElement, 'outside-left');
            return false;
        }

        const textNode = this.domUtils.getLastTextNode(codeElement);
        if (!textNode) {
            return false;
        }

        const text = textNode.textContent || '';
        const targetOffset = this._getLastNonZwspOffset(text);
        if (targetOffset === null) {
            return false;
        }

        const finalOffset = Math.min(targetOffset + 1, text.length);
        range.setStart(textNode, finalOffset);
        range.collapse(true);
        return true;
    }

    _isRangeAtInlineCodeStart(range, codeElement) {
        if (!range || !codeElement) {
            return false;
        }
        try {
            const startRange = document.createRange();
            startRange.selectNodeContents(codeElement);
            startRange.collapse(true);
            return range.compareBoundaryPoints(Range.START_TO_START, startRange) === 0;
        } catch (e) {
            return false;
        }
    }

    _isRangeAtInlineCodeEnd(range, codeElement) {
        if (!range || !codeElement) {
            return false;
        }
        try {
            const endRange = document.createRange();
            endRange.selectNodeContents(codeElement);
            endRange.collapse(false);
            return range.compareBoundaryPoints(Range.START_TO_START, endRange) === 0;
        } catch (e) {
            return false;
        }
    }

    _isRangeNearInlineCodeEnd(range, codeElement) {
        if (!range || !codeElement || !range.collapsed) {
            return false;
        }
        const container = range.startContainer;
        const offset = range.startOffset;
        if (container === codeElement) {
            return offset >= (codeElement.childNodes ? codeElement.childNodes.length : 0);
        }
        if (container && container.nodeType === Node.TEXT_NODE &&
            container === this.domUtils.getLastTextNode(codeElement)) {
            const text = container.textContent || '';
            return offset >= text.length;
        }
        return false;
    }

    _getTextNodeInParentAfter(parent, startIndex) {
        if (!parent) {
            return null;
        }
        const childNodes = Array.from(parent.childNodes);
        for (let i = Math.max(0, startIndex); i < childNodes.length; i++) {
            const child = childNodes[i];
            if (child.nodeType === Node.TEXT_NODE) {
                if (!this._isIgnorableTextNode(child)) {
                    return child;
                }
            }
            if (child.nodeType === Node.ELEMENT_NODE) {
                const textNode = this._getFirstNavigableTextNode(child);
                if (textNode) {
                    return textNode;
                }
            }
        }
        return null;
    }

    _getTextNodeInParentBefore(parent, startIndex) {
        if (!parent) {
            return null;
        }
        const childNodes = Array.from(parent.childNodes);
        for (let i = Math.min(startIndex - 1, childNodes.length - 1); i >= 0; i--) {
            const child = childNodes[i];
            if (child.nodeType === Node.TEXT_NODE) {
                if (!this._isIgnorableTextNode(child)) {
                    return child;
                }
            }
            if (child.nodeType === Node.ELEMENT_NODE) {
                const textNode = this._getLastNavigableTextNode(child);
                if (textNode) {
                    return textNode;
                }
            }
        }
        return null;
    }

    _getTextNodeAfterPosition(container, offset) {
        if (!container) {
            return null;
        }
        if (container.nodeType !== Node.ELEMENT_NODE) {
            let next = this.domUtils.getNextTextNode(container);
            while (next && this._isIgnorableTextNode(next)) {
                next = this.domUtils.getNextTextNode(next);
            }
            return next;
        }

        const childNodes = Array.from(container.childNodes);
        for (let i = Math.max(0, offset); i < childNodes.length; i++) {
            const child = childNodes[i];
            if (child.nodeType === Node.TEXT_NODE) {
                if (!this._isIgnorableTextNode(child)) {
                    return child;
                }
            }
            if (child.nodeType === Node.ELEMENT_NODE) {
                const textNode = this._getFirstNavigableTextNode(child);
                if (textNode) {
                    return textNode;
                }
            }
        }

        let current = container;
        while (current && current !== this.editor) {
            let sibling = current.nextSibling;
            while (sibling) {
                if (sibling.nodeType === Node.TEXT_NODE) {
                    if (!this._isIgnorableTextNode(sibling)) {
                        return sibling;
                    }
                }
                if (sibling.nodeType === Node.ELEMENT_NODE) {
                    const textNode = this._getFirstNavigableTextNode(sibling);
                    if (textNode) {
                        return textNode;
                    }
                }
                sibling = sibling.nextSibling;
            }
            current = current.parentElement;
        }

        return null;
    }

    _getTextNodeBeforePosition(container, offset) {
        if (!container) {
            return null;
        }
        if (container.nodeType !== Node.ELEMENT_NODE) {
            let prev = this.domUtils.getPreviousTextNode(container);
            while (prev && this._isIgnorableTextNode(prev)) {
                prev = this.domUtils.getPreviousTextNode(prev);
            }
            return prev;
        }
        const childNodes = Array.from(container.childNodes);
        for (let i = Math.min(offset - 1, childNodes.length - 1); i >= 0; i--) {
            const child = childNodes[i];
            if (child.nodeType === Node.TEXT_NODE) {
                if (!this._isIgnorableTextNode(child)) {
                    return child;
                }
            }
            if (child.nodeType === Node.ELEMENT_NODE) {
                const textNode = this._getLastNavigableTextNode(child);
                if (textNode) {
                    return textNode;
                }
            }
        }

        let current = container;
        while (current && current !== this.editor) {
            let sibling = current.previousSibling;
            while (sibling) {
                if (sibling.nodeType === Node.TEXT_NODE) {
                    if (!this._isIgnorableTextNode(sibling)) {
                        return sibling;
                    }
                }
                if (sibling.nodeType === Node.ELEMENT_NODE) {
                    const textNode = this._getLastNavigableTextNode(sibling);
                    if (textNode) {
                        return textNode;
                    }
                }
                sibling = sibling.previousSibling;
            }
            current = current.parentElement;
        }

        return null;
    }

    _getDirectTextNodes(listItem) {
        if (!listItem) {
            return [];
        }
        const nodes = [];
        const walker = document.createTreeWalker(
            listItem,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode: (node) => {
                    if (this._isIgnorableTextNode(node)) {
                        return NodeFilter.FILTER_SKIP;
                    }
                    let parent = node.parentElement;
                    while (parent && parent !== listItem) {
                        if (parent.tagName === 'UL' || parent.tagName === 'OL') {
                            return NodeFilter.FILTER_REJECT;
                        }
                        parent = parent.parentElement;
                    }
                    return NodeFilter.FILTER_ACCEPT;
                }
            }
        );
        let current = walker.nextNode();
        while (current) {
            nodes.push(current);
            current = walker.nextNode();
        }
        return nodes;
    }

    _getFirstDirectTextNode(listItem) {
        const nodes = this._getDirectTextNodes(listItem);
        return nodes.length ? nodes[0] : null;
    }

    _getLastDirectTextNode(listItem) {
        const nodes = this._getDirectTextNodes(listItem);
        return nodes.length ? nodes[nodes.length - 1] : null;
    }

    _isIndentWrapperListItem(listItem) {
        return !!(
            listItem &&
            listItem.tagName === 'LI' &&
            listItem.getAttribute &&
            listItem.getAttribute('data-mdw-indent-wrapper') === 'true'
        );
    }

    _getAdjacentListItem(listItem, direction) {
        if (!listItem) {
            return null;
        }
        const isList = (node) => node && (node.tagName === 'UL' || node.tagName === 'OL');
        const getFirstDirectLiInList = (list) => {
            if (!list) {
                return null;
            }
            for (const child of list.children) {
                if (child.tagName === 'LI') {
                    return child;
                }
            }
            return null;
        };
        const getLastDirectLiInList = (list) => {
            if (!list) {
                return null;
            }
            for (let i = list.children.length - 1; i >= 0; i--) {
                const child = list.children[i];
                if (child.tagName === 'LI') {
                    return child;
                }
            }
            return null;
        };
        const getFirstDescendantLi = (li) => {
            if (!li) {
                return null;
            }
            if (!this._isIndentWrapperListItem(li)) {
                return li;
            }
            const nestedList = this._getNestedListContainer(li);
            const firstChild = getFirstDirectLiInList(nestedList);
            return firstChild ? getFirstDescendantLi(firstChild) : null;
        };
        const getLastDescendantLi = (li) => {
            let current = li;
            while (current) {
                const nestedList = this._getNestedListContainer(current);
                const lastChild = getLastDirectLiInList(nestedList);
                if (!lastChild) {
                    break;
                }
                current = lastChild;
            }
            return this._isIndentWrapperListItem(current) ? null : current;
        };

        if (direction === 'prev') {
            let prev = listItem.previousElementSibling;
            while (prev) {
                if (prev.tagName === 'LI') {
                    const candidate = getLastDescendantLi(prev);
                    if (candidate) {
                        return candidate;
                    }
                }
                if (isList(prev)) {
                    const lastChild = getLastDirectLiInList(prev);
                    if (lastChild) {
                        const candidate = getLastDescendantLi(lastChild);
                        if (candidate) {
                            return candidate;
                        }
                    }
                }
                prev = prev.previousElementSibling;
            }
            const parentList = listItem.parentElement;
            const parentLi = parentList ? this.domUtils.getParentElement(parentList, 'LI') : null;
            if (parentLi) {
                if (this._isIndentWrapperListItem(parentLi)) {
                    return this._getAdjacentListItem(parentLi, 'prev');
                }
                return parentLi;
            }
        }

        if (direction === 'next') {
            if (!this._isIndentWrapperListItem(listItem)) {
                const nestedList = this._getNestedListContainer(listItem);
                const firstChild = getFirstDirectLiInList(nestedList);
                if (firstChild) {
                    const candidate = getFirstDescendantLi(firstChild);
                    if (candidate) {
                        return candidate;
                    }
                }
            }
            let next = listItem.nextElementSibling;
            while (next) {
                if (next.tagName === 'LI') {
                    const candidate = getFirstDescendantLi(next);
                    if (candidate) {
                        return candidate;
                    }
                }
                if (isList(next)) {
                    const firstInList = getFirstDirectLiInList(next);
                    if (firstInList) {
                        const candidate = getFirstDescendantLi(firstInList);
                        if (candidate) {
                            return candidate;
                        }
                    }
                }
                next = next.nextElementSibling;
            }
            let parentList = listItem.parentElement;
            let parentLi = parentList ? this.domUtils.getParentElement(parentList, 'LI') : null;
            while (parentLi) {
                let nextSibling = parentLi.nextElementSibling;
                while (nextSibling) {
                    if (nextSibling.tagName === 'LI') {
                        const candidate = getFirstDescendantLi(nextSibling);
                        if (candidate) {
                            return candidate;
                        }
                    }
                    if (isList(nextSibling)) {
                        const firstInList = getFirstDirectLiInList(nextSibling);
                        if (firstInList) {
                            const candidate = getFirstDescendantLi(firstInList);
                            if (candidate) {
                                return candidate;
                            }
                        }
                    }
                    nextSibling = nextSibling.nextElementSibling;
                }
                parentList = parentLi.parentElement;
                parentLi = parentList ? this.domUtils.getParentElement(parentList, 'LI') : null;
            }
        }

        return null;
    }

    _placeCursorInListItemAtX(listItem, currentX, direction, selection) {
        if (!listItem || !selection) {
            return false;
        }
        if (this._isIndentWrapperListItem(listItem)) {
            const nestedList = this._getNestedListContainer(listItem);
            const items = nestedList
                ? Array.from(nestedList.children || []).filter((child) => child.tagName === 'LI')
                : [];
            const target = direction === 'up' ? items[items.length - 1] : items[0];
            if (target && target !== listItem) {
                return this._placeCursorInListItemAtX(target, currentX, direction, selection);
            }
            const adjacentDirection = direction === 'up' ? 'prev' : 'next';
            const adjacent = this._getAdjacentListItem(listItem, adjacentDirection);
            return adjacent ? this._placeCursorInListItemAtX(adjacent, currentX, direction, selection) : false;
        }

        if (this._placeCursorAtEnteredImageLine(listItem, direction, selection)) {
            return true;
        }

        // A task can have an empty line above other content.
        const emptyLine = direction === 'down' && Array.from(listItem.children)
            .find(child => child.hasAttribute('data-mdw-checkbox-placeholder'));
        if (emptyLine?.nextElementSibling) {
            const text = emptyLine.previousSibling;
            if (text?.nodeType === Node.TEXT_NODE) this._placeCollapsedCaret(selection, text, text.length);
            else this._placeCollapsedCaret(selection, listItem, Array.prototype.indexOf.call(listItem.childNodes, emptyLine));
            return true;
        }

        const textNodes = this._getDirectTextNodes(listItem);
        if (textNodes.length === 0) {
            return this._placeCursorInEmptyListItem(listItem, selection, direction);
        }

        // 末尾の空白のみテキストノードを除外（ネストされたリストとの間の空白で
        // fullRectやlastNodeが不正確になるのを防ぐ）
        const contentTextNodes = textNodes.filter((node, i) => {
            if (i === 0) return true; // 最初のノードは常に保持
            const text = (node.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
            if (text !== '') return true;
            // 空白ノードの後に非空白ノードがあるか確認
            for (let j = i + 1; j < textNodes.length; j++) {
                const laterText = (textNodes[j].textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
                if (laterText !== '') return true;
            }
            return false;
        });
        const effectiveTextNodes = contentTextNodes.length > 0 ? contentTextNodes : textNodes;

        const firstNode = effectiveTextNodes[0];
        const lastNode = effectiveTextNodes[effectiveTextNodes.length - 1];
        const fullRange = document.createRange();
        fullRange.setStart(firstNode, 0);
        fullRange.setEnd(lastNode, lastNode.textContent.length);
        const fullRect = fullRange.getBoundingClientRect();

        // Crossing items always enters the nearest visual line. Probing the
        // middle of a wrapped item can skip its first line when moving down.
        const lines = this._getVisualLinesForRange(fullRange);
        if (lines.length > 1) {
            const line = direction === 'up' ? lines[lines.length - 1] : lines[0];
            const inset = Math.min(1, (line.right - line.left) / 2);
            const x = Math.max(line.left + inset, Math.min(currentX, line.right - inset));
            const caret = document.caretRangeFromPoint?.(x, (line.top + line.bottom) / 2);
            if (caret && effectiveTextNodes.includes(caret.startContainer) &&
                this._isSameVisualLine(line, this._getVisualCaretRectForRange(caret))) {
                this._placeCollapsedCaret(selection, caret.startContainer, caret.startOffset);
                return true;
            }
            const lineStart = this._findLineStartCaretInListItem(listItem, effectiveTextNodes, line);
            if (lineStart) {
                this._placeCollapsedCaret(selection, lineStart.node, lineStart.offset);
                return true;
            }
        }

        const hasHorizontalBounds = !!(fullRect && fullRect.width > 0);
        const isRightOfText = hasHorizontalBounds && currentX >= (fullRect.right - 1);
        const isLeftOfText = hasHorizontalBounds && currentX <= (fullRect.left + 1);

        const allowVisualProbeAtCurrentX = !isRightOfText && (!isLeftOfText || direction === 'up');
        if (fullRect && fullRect.height > 0 && document.caretRangeFromPoint && allowVisualProbeAtCurrentX) {
            let probeX = currentX;
            if (direction === 'up' && isLeftOfText && hasHorizontalBounds) {
                const minProbeX = fullRect.left + 0.5;
                const maxProbeX = fullRect.right - 0.5;
                if (Number.isFinite(minProbeX) && Number.isFinite(maxProbeX) && maxProbeX >= minProbeX) {
                    probeX = Math.max(minProbeX, Math.min(maxProbeX, currentX));
                } else if (Number.isFinite(fullRect.left)) {
                    probeX = fullRect.left + 0.5;
                }
            }
            const centerY = fullRect.top + (fullRect.height / 2);
            const primaryY = direction === 'up'
                ? Math.max(fullRect.top + 2, fullRect.bottom - 4)
                : centerY;
            const secondaryY = direction === 'up'
                ? centerY
                : Math.min(fullRect.bottom - 2, fullRect.top + 4);
            const probeYs = [primaryY, secondaryY];

            for (const y of probeYs) {
                if (!Number.isFinite(y)) continue;
                const caretRange = document.caretRangeFromPoint(probeX, y);
                if (!caretRange || !listItem.contains(caretRange.startContainer)) {
                    continue;
                }
                const container = caretRange.startContainer;
                if (container.nodeType === Node.TEXT_NODE && effectiveTextNodes.includes(container)) {
                    selection.removeAllRanges();
                    selection.addRange(caretRange);
                    return true;
                }
            }
        }

        const getCaretBoundaryX = (node, offset) => {
            if (!node || node.nodeType !== Node.TEXT_NODE) {
                return null;
            }
            const text = node.textContent || '';
            if (text.length === 0) {
                return null;
            }
            const safeOffset = Math.max(0, Math.min(offset, text.length));
            try {
                const boundaryRange = document.createRange();
                if (safeOffset <= 0) {
                    boundaryRange.setStart(node, 0);
                    boundaryRange.setEnd(node, 1);
                    const rect = boundaryRange.getBoundingClientRect();
                    return rect && Number.isFinite(rect.left) ? rect.left : null;
                }
                if (safeOffset >= text.length) {
                    boundaryRange.setStart(node, text.length - 1);
                    boundaryRange.setEnd(node, text.length);
                    const rect = boundaryRange.getBoundingClientRect();
                    return rect && Number.isFinite(rect.right) ? rect.right : null;
                }
                boundaryRange.setStart(node, safeOffset - 1);
                boundaryRange.setEnd(node, safeOffset);
                const rect = boundaryRange.getBoundingClientRect();
                return rect && Number.isFinite(rect.right) ? rect.right : null;
            } catch (e) {
                return null;
            }
        };

        const resolveOffsetByHorizontalX = () => {
            if (!hasHorizontalBounds || !Number.isFinite(currentX)) {
                return null;
            }
            if (currentX <= fullRect.left || currentX >= fullRect.right) {
                return null;
            }

            const nodeInfos = [];
            for (const node of effectiveTextNodes) {
                const text = node.textContent || '';
                if (text.length === 0) continue;
                try {
                    const nodeRange = document.createRange();
                    nodeRange.selectNodeContents(node);
                    const rect = nodeRange.getBoundingClientRect();
                    if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.right)) {
                        continue;
                    }
                    nodeInfos.push({ node, left: rect.left, right: rect.right });
                } catch (e) {
                    // ignore
                }
            }

            if (nodeInfos.length === 0) {
                return null;
            }

            let targetInfo = nodeInfos.find(info => currentX >= info.left - 1 && currentX <= info.right + 1) || null;
            if (!targetInfo) {
                targetInfo = nodeInfos[0];
                let minDistance = Infinity;
                for (const info of nodeInfos) {
                    const distance = currentX < info.left
                        ? (info.left - currentX)
                        : (currentX > info.right ? (currentX - info.right) : 0);
                    if (distance < minDistance) {
                        minDistance = distance;
                        targetInfo = info;
                    }
                }
            }

            const text = targetInfo.node.textContent || '';
            if (text.length === 0) {
                return { node: targetInfo.node, offset: 0 };
            }

            let bestOffset = 0;
            let bestDistance = Infinity;
            for (let offset = 0; offset <= text.length; offset++) {
                const x = getCaretBoundaryX(targetInfo.node, offset);
                if (!Number.isFinite(x)) continue;
                const distance = Math.abs(x - currentX);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    bestOffset = offset;
                }
            }

            return { node: targetInfo.node, offset: bestOffset };
        };

        let targetNode = firstNode;
        let targetOffset = 0;
        if (fullRect && fullRect.width > 0) {
            const resolvedByX = direction === 'down' ? resolveOffsetByHorizontalX() : null;
            if (resolvedByX) {
                targetNode = resolvedByX.node;
                targetOffset = resolvedByX.offset;
            } else if (currentX >= fullRect.right) {
                targetNode = lastNode;
                targetOffset = lastNode.textContent.length;
            } else if (currentX <= fullRect.left) {
                targetNode = firstNode;
                targetOffset = 0;
            } else if (direction === 'up') {
                targetNode = lastNode;
                targetOffset = lastNode.textContent.length;
            }
        } else if (direction === 'up') {
            targetNode = lastNode;
            targetOffset = lastNode.textContent.length;
        }

        this._placeCollapsedCaret(selection, targetNode, targetOffset);
        return true;
    }

    _placeCursorInFirstListItem(list, selection) {
        if (!list || !['UL', 'OL'].includes(list.tagName)) {
            return false;
        }
        const firstItem = this._getListItemFromContainer(list, 0, 'down');
        if (!firstItem || !list.contains(firstItem)) {
            return false;
        }
        return this._placeCursorInListItemAtX(firstItem, firstItem.getBoundingClientRect().left, 'down', selection);
    }

    /**
     * ブロックの最終表示行の行頭にカーソルを配置
     * 行頭から↑で上のブロックへ出るときの移動先。リストは最後の項目、表は最終行のセルに置く。
     * @param {Element} block - 移動先のブロック
     * @param {Selection} selection
     * @returns {boolean} 配置できた場合true
     */
    placeCursorAtLastVisualLineStart(block, selection) {
        if (!block || !selection) {
            return false;
        }
        if (block.matches?.('[data-mdw-footnote-definition]')) {
            // 脚注の番号はコントロールなので、本文の最後のブロックに置く
            block = block.querySelector('.mdw-footnote-content')?.lastElementChild || block;
        }
        block = this._getLastBlockInQuote(block);
        if (block.classList?.contains('md-table-wrapper')) {
            // 表の下の行頭から↑と同じく、最終行の先頭のセルへ
            return this._placeCursorInTableWrapperAtX(block, block.getBoundingClientRect().left, selection);
        }
        if (block.tagName === 'UL' || block.tagName === 'OL') {
            const listItems = block.querySelectorAll('li');
            const lastItem = listItems.length > 0 ? listItems[listItems.length - 1] : null;
            if (!lastItem) {
                return false;
            }
            // 項目テキストより左の X を渡すと、最終表示行の行頭に置かれる
            const itemLeft = lastItem.getBoundingClientRect().left;
            return this._placeCursorInListItemAtX(lastItem, itemLeft, 'up', selection);
        }
        // 末尾の画像は display: block で、画像自体が最終表示行になる
        const trailingImage = this._getTrailingImageInBlock(block);
        if (trailingImage) {
            const imageRange = document.createRange();
            if (this._collapseRangeBeforeNode(imageRange, trailingImage)) {
                selection.removeAllRanges();
                selection.addRange(imageRange);
                return true;
            }
        }

        const lines = this._getVisualLinesForBlock(block);
        if (lines.length === 0) {
            return false;
        }
        const lineStartCaret = this._findLineStartCaretInListItem(
            block,
            this.domUtils.getTextNodes(block),
            lines[lines.length - 1]
        );
        if (!lineStartCaret) {
            return false;
        }
        this._placeCollapsedCaret(selection, lineStartCaret.node, lineStartCaret.offset);
        return true;
    }

    _applyBackwardRange(selection, range) {
        this._adjustIntoInlineCodeBoundary(range, 'backward');
        selection.removeAllRanges();
        selection.addRange(range);
    }

    _placeCursorAtListItemLogicalEnd(listItem, selection) {
        if (!listItem || listItem.tagName !== 'LI') {
            return false;
        }
        if (this._placeCursorAfterTrailingInlineCode(listItem, selection)) {
            return true;
        }
        const trailingImage = this._getListItemEdgeImage(listItem, 'end');
        if (trailingImage) {
            const imageRange = document.createRange();
            if (this._collapseRangeAfterNode(imageRange, trailingImage)) {
                this._applyBackwardRange(selection, imageRange);
                return true;
            }
        }
        const textNode = this._getLastDirectTextNode(listItem) || this._getFirstDirectTextNode(listItem);
        if (textNode) {
            const newRange = document.createRange();
            newRange.setStart(textNode, textNode.textContent.length);
            newRange.collapse(true);
            this._applyBackwardRange(selection, newRange);
            return true;
        }
        this._placeCursorInEmptyListItem(listItem, selection, 'up');
        return true;
    }

    /**
     * ブロックの末尾にカーソルを配置
     * 行頭から←で上のブロックへ出るときの移動先。リストは最後の項目の末尾に置く。
     * @param {Element} block - 移動先のブロック
     * @param {Selection} selection
     * @returns {boolean} 配置できた場合true
     */
    placeCursorAtBlockEnd(block, selection) {
        block = this._getCalloutBoundaryBlock(block, 'up');
        if (!block || block.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }
        if (block.tagName === 'HR') {
            const hrRange = document.createRange();
            hrRange.selectNode(block);
            selection.removeAllRanges();
            selection.addRange(hrRange);
            return true;
        }
        if (block.tagName === 'PRE' && block.getAttribute('data-front-matter-collapsed') === 'true') {
            return this.focusFrontMatterControl?.(block) ?? false;
        }
        if (block.tagName === 'PRE' && block.getAttribute('data-math-view') === 'preview' &&
            this.revealMathSource?.(block)) {
            return this._placeCursorAtCodeBlockLastContentLineEnd(block, selection);
        }
        if (block.tagName === 'UL' || block.tagName === 'OL') {
            const listItems = block.querySelectorAll('li');
            const targetLi = listItems.length > 0 ? listItems[listItems.length - 1] : null;
            if (targetLi) {
                return this._placeCursorAtListItemLogicalEnd(targetLi, selection);
            }
        }
        if (this._placeCursorAfterTrailingInlineCode(block, selection)) {
            return true;
        }
        const trailingImage = this._getTrailingImageInBlock(block);
        if (trailingImage) {
            const imageRange = document.createRange();
            if (this._collapseRangeAfterNode(imageRange, trailingImage)) {
                this._applyBackwardRange(selection, imageRange);
                return true;
            }
        }
        const lastNode = this._getLastNavigableTextNode(block);
        const targetRange = document.createRange();
        if (lastNode) {
            targetRange.setStart(lastNode, lastNode.textContent.length);
        } else {
            if (block.tagName === 'P') {
                const hasText = (block.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim() !== '';
                const hasBr = !!block.querySelector('br');
                if (!hasText && !hasBr) {
                    block.appendChild(document.createElement('br'));
                }
            }
            targetRange.setStart(block, block.childNodes.length);
        }
        targetRange.collapse(true);
        this._applyBackwardRange(selection, targetRange);
        return true;
    }

    /**
     * 段落の中の画像をまたいで上下に1行移動する
     * 画像は display: block で独立した行になるが、テキストと同じ段落にあると、
     * ネイティブの行移動も表示行の判定も画像の行を数えず、画像や前後のテキスト行を飛ばす。
     * テキストの塊と画像をそれぞれ行として扱い、画像では左端（画像の直前）に止まる。
     * @param {Selection} selection
     * @param {'up'|'down'} direction
     * @returns {boolean} 移動した場合true
     */
    _moveVerticallyAcrossBlockImages(selection, direction) {
        if (!selection || !selection.rangeCount) {
            return false;
        }
        const range = selection.getRangeAt(0);
        // A caret inside the <img> itself is resolved to the image edges elsewhere.
        if (!range.collapsed || range.startContainer.tagName === 'IMG') {
            return false;
        }
        let block = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        while (block && block !== this.editor && !this.domUtils.isBlockElement(block)) {
            block = block.parentElement;
        }
        if (!block || block === this.editor || block.tagName === 'PRE') {
            return false;
        }

        const items = this._getImageLineItems(block);
        if (!items.some(item => item.image)) {
            return false;
        }
        const index = this._getImageLineItemIndex(block, items, range);
        const current = items[index];
        const neighbor = items[direction === 'up' ? index - 1 : index + 1];
        if (!current || current.boundary || !neighbor || neighbor.boundary) {
            return false;
        }

        if (!current.image) {
            // テキストの塊の中では、画像の側の端の行にいるときだけ移る
            const lines = this._getVisualLinesForNodes(current.nodes);
            const caretRect = this._getVisualCaretRectForRange(range);
            const edgeLine = direction === 'up' ? lines[0] : lines[lines.length - 1];
            if (!edgeLine || !caretRect || !this._isSameVisualLine(edgeLine, caretRect)) {
                return false;
            }
        }

        if (neighbor.image) {
            const imageRange = document.createRange();
            if (!this._collapseRangeBeforeNode(imageRange, neighbor.image)) {
                return false;
            }
            selection.removeAllRanges();
            selection.addRange(imageRange);
            return true;
        }

        // 画像からテキストへは、隣り合う行の行頭に置く
        const lines = this._getVisualLinesForNodes(neighbor.nodes);
        const line = direction === 'up' ? lines[lines.length - 1] : lines[0];
        const textNodes = neighbor.nodes.flatMap(node => (
            node.nodeType === Node.TEXT_NODE ? [node] : this.domUtils.getTextNodes(node)
        ));
        const caret = line ? this._findLineStartCaretInListItem(block, textNodes, line) : null;
        if (!caret) {
            return false;
        }
        this._placeCollapsedCaret(selection, caret.node, caret.offset);
        return true;
    }

    /**
     * ブロックの子を、上下移動で1行ずつ止まる単位に分ける
     * @returns {{image: Element|null, boundary: boolean, nodes: Node[], start: number, end: number}[]}
     *   image は画像の行、boundary は入れ子のリストなどのブロック、それ以外はテキストの塊。
     *   空白やキャレット用の空テキストだけの塊は行にならないため含めない。
     */
    _getImageLineItems(block) {
        const items = [];
        const children = Array.from(block.childNodes);
        let runStart = -1;
        const flushRun = (end) => {
            if (runStart < 0) {
                return;
            }
            const nodes = children.slice(runStart, end);
            const hasVisibleText = nodes.some(node =>
                (node.textContent || '').replace(/[\s​⁠﻿]/g, '') !== '');
            if (hasVisibleText) {
                items.push({ image: null, boundary: false, nodes, start: runStart, end: end - 1 });
            }
            runStart = -1;
        };
        children.forEach((child, i) => {
            const image = this._getBlockImageOfChild(child);
            const isBoundary = !image && child.nodeType === Node.ELEMENT_NODE &&
                this._isNavigationBlockElement(child);
            if (image || isBoundary) {
                flushRun(i);
                items.push({ image, boundary: isBoundary, nodes: [child], start: i, end: i });
                return;
            }
            if (runStart < 0) {
                runStart = i;
            }
        });
        flushRun(children.length);
        return items;
    }

    _getBlockImageOfChild(child) {
        if (!child || child.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }
        const image = child.tagName === 'IMG' ? child : child.querySelector?.('img');
        if (!image || this._getImageCaretAnchorNode(image) !== child) {
            return null;
        }
        return this._isBlockImage(image) ? image : null;
    }

    _isBlockImage(image) {
        const display = window.getComputedStyle(image).display;
        if (display === 'block') return true;
        // Inline-block keeps an image-only list's marker on the image line.
        // The image still owns that line for navigation.
        return display === 'inline-block' &&
            !!image.closest('li')?.classList.contains('image-only-list-item');
    }

    /**
     * 別の行からブロックに入るとき、入る側の端の行が画像ならその左端（画像の直前）に置く
     * 画像は display: block で独立した行になるため、↑では末尾の、↓では先頭の画像が最も近い行になる。
     * @param {Element} block
     * @param {'up'|'down'} direction
     * @param {Selection} selection
     * @returns {boolean} 配置できた場合true（カーソルが block の中にあるときは何もしない）
     */
    _placeCursorAtEnteredImageLine(block, direction, selection) {
        const originRange = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        if (!block) {
            return false;
        }
        if (originRange && block.contains(originRange.startContainer)) {
            const originItem = this.domUtils.getParentElement(originRange.startContainer, 'LI');
            if (block.tagName !== 'LI' || originItem === block) return false;
        }
        const image = block.tagName === 'LI'
            ? this._getListItemEdgeImage(block, direction === 'up' ? 'end' : 'start')
            : direction === 'up'
                ? this._getTrailingImageInBlock(block)
                : this._getLeadingImageInBlock(block);
        const imageRange = document.createRange();
        if (!image || !this._isBlockImage(image) || !this._collapseRangeBeforeNode(imageRange, image)) {
            return false;
        }
        selection.removeAllRanges();
        selection.addRange(imageRange);
        return true;
    }

    /**
     * 上から↓でブロックに入るとき、1行目が画像ならその左端に置く
     * リストは最初の項目、引用は最初の子ブロックを見る。
     * @param {Element} block
     * @param {Selection} selection
     * @returns {boolean} 配置できた場合true
     */
    placeCursorAtLeadingImageLine(block, selection) {
        let target = block;
        while (target && ['UL', 'OL', 'BLOCKQUOTE'].includes(target.tagName)) {
            let child = target.firstElementChild;
            while (child && this._isNavigationExcludedElement(child)) {
                child = child.nextElementSibling;
            }
            target = child;
        }
        return this._placeCursorAtEnteredImageLine(target, 'down', selection);
    }

    _getImageLineItemIndex(block, items, range) {
        const children = Array.from(block.childNodes);
        const indexOfChild = (childIndex) => items.findIndex(item =>
            item.start <= childIndex && childIndex <= item.end);
        let childIndex;
        if (range.startContainer === block) {
            // 画像の直前は左端、直後は右端で、どちらも画像の行
            const after = indexOfChild(range.startOffset);
            if (after >= 0 && items[after].image) {
                return after;
            }
            const before = indexOfChild(range.startOffset - 1);
            if (before >= 0 && items[before].image) {
                return before;
            }
            childIndex = Math.min(range.startOffset, children.length - 1);
        } else {
            childIndex = children.findIndex(child =>
                child === range.startContainer || child.contains(range.startContainer));
        }
        if (childIndex < 0) {
            return -1;
        }
        const found = indexOfChild(childIndex);
        if (found >= 0) {
            return found;
        }
        // 行にならない空白の中（画像の右端のアンカーなど）は、隣の画像の行として扱う
        const prevIndex = items.reduce((last, item, i) => (item.end < childIndex ? i : last), -1);
        if (prevIndex >= 0 && items[prevIndex].image) {
            return prevIndex;
        }
        const nextIndex = items.findIndex(item => item.start > childIndex);
        return nextIndex >= 0 && items[nextIndex].image ? nextIndex : -1;
    }

    _getVisualLinesForNodes(nodes) {
        if (!nodes || nodes.length === 0) {
            return [];
        }
        try {
            const probeRange = document.createRange();
            probeRange.setStartBefore(nodes[0]);
            probeRange.setEndAfter(nodes[nodes.length - 1]);
            return this._getVisualLinesForRange(probeRange);
        } catch (e) {
            return [];
        }
    }

    _getLastNavigableTextNode(root) {
        const scope = root || this.editor;
        if (!scope) {
            return null;
        }
        const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, null, false);
        let node = walker.nextNode();
        let last = null;
        while (node) {
            if (!this._isIgnorableTextNode(node)) {
                last = node;
            }
            node = walker.nextNode();
        }
        return last;
    }

    /** Enter a table from the row nearest to the caret: the last going up, the first going down. */
    _placeCursorInTableWrapperAtX(wrapper, currentX, selection, direction = 'up') {
        if (!wrapper || !selection ||
            wrapper.nodeType !== Node.ELEMENT_NODE ||
            !wrapper.classList?.contains('md-table-wrapper')) {
            return false;
        }

        const table = wrapper.querySelector('table');
        if (!table || !table.rows || table.rows.length === 0) {
            return false;
        }

        const row = table.rows[direction === 'down' ? 0 : table.rows.length - 1];
        const cells = row ? Array.from(row.cells || []) : [];
        if (cells.length === 0) {
            return false;
        }

        let targetCell = cells[cells.length - 1];
        if (Number.isFinite(currentX)) {
            let bestHorizontalDistance = Infinity;
            let bestCenterDistance = Infinity;
            for (const cell of cells) {
                const rect = cell.getBoundingClientRect ? cell.getBoundingClientRect() : null;
                if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.right)) {
                    continue;
                }
                const horizontalDistance = currentX < rect.left
                    ? rect.left - currentX
                    : (currentX > rect.right ? currentX - rect.right : 0);
                const centerDistance = Math.abs(currentX - ((rect.left + rect.right) / 2));
                if (horizontalDistance < bestHorizontalDistance ||
                    (horizontalDistance === bestHorizontalDistance && centerDistance < bestCenterDistance)) {
                    bestHorizontalDistance = horizontalDistance;
                    bestCenterDistance = centerDistance;
                    targetCell = cell;
                }
            }
        }

        const newRange = document.createRange();
        const fromLeft = direction === 'down' && Number.isFinite(currentX) &&
            currentX < targetCell.getBoundingClientRect().left;
        const firstTextNode = fromLeft ? this._getFirstNavigableTextNode(targetCell) : null;
        const lastTextNode = this._getLastNavigableTextNode(targetCell);
        if (firstTextNode) {
            newRange.setStart(firstTextNode, 0);
        } else if (lastTextNode) {
            newRange.setStart(lastTextNode, (lastTextNode.textContent || '').length);
        } else {
            // Empty table cells contain only a BR (and optional non-editable handles).
            // Position zero keeps the caret inside the cell instead of on a table edge.
            newRange.setStart(targetCell, 0);
        }
        newRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(newRange);
        return true;
    }

    _buildLogicalEditorEndRange() {
        const endRange = document.createRange();
        if (!this.editor) {
            return endRange;
        }

        const lastText = this._getLastNavigableTextNode(this.editor);
        if (lastText) {
            let anchor = lastText.parentElement;
            while (anchor && anchor !== this.editor && !this.domUtils.isBlockElement(anchor)) {
                anchor = anchor.parentElement;
            }
            if (!anchor || anchor === this.editor) {
                // Root text can be followed by an empty line or an atomic block.
                // Search from that text so these trailing stops still count.
                anchor = lastText;
            }

            let trailing = anchor && anchor !== this.editor
                ? this._getNextNavigableElementInDocument(anchor)
                : null;

            if (!trailing) {
                endRange.setStart(lastText, (lastText.textContent || '').length);
                endRange.collapse(true);
                return endRange;
            }

            // 空段落など、末尾の非テキストブロックも論理終端として扱う
            while (true) {
                const next = this._getNextNavigableElementInDocument(trailing);
                if (!next) break;
                trailing = next;
            }

            const trailingText = this._getLastNavigableTextNode(trailing);
            if (trailingText) {
                endRange.setStart(trailingText, (trailingText.textContent || '').length);
            } else if (trailing.tagName === 'HR') {
                endRange.setStartAfter(trailing);
            } else {
                endRange.setStart(trailing, trailing.childNodes.length);
            }
            endRange.collapse(true);
            return endRange;
        }

        let lastNode = this.editor.lastChild;
        while (lastNode) {
            if (lastNode.nodeType === Node.TEXT_NODE) {
                if (!this._isIgnorableTextNode(lastNode)) {
                    break;
                }
            } else if (lastNode.nodeType === Node.ELEMENT_NODE) {
                if (!this._isNavigationExcludedElement(lastNode)) {
                    break;
                }
            }
            lastNode = lastNode.previousSibling;
        }

        if (!lastNode) {
            endRange.setStart(this.editor, 0);
            endRange.collapse(true);
            return endRange;
        }

        if (lastNode.nodeType === Node.TEXT_NODE) {
            endRange.setStart(lastNode, (lastNode.textContent || '').length);
        } else {
            endRange.setStartAfter(lastNode);
        }
        endRange.collapse(true);
        return endRange;
    }

    isAtLogicalEditorEnd(selection = window.getSelection()) {
        if (!selection || !selection.rangeCount || !selection.isCollapsed) {
            return false;
        }
        const range = selection.getRangeAt(0);
        if (!this.editor || !this.editor.contains(range.startContainer)) {
            return false;
        }

        const current = document.createRange();
        current.setStart(range.startContainer, range.startOffset);
        current.collapse(true);
        const endRange = this._buildLogicalEditorEndRange();

        try {
            return current.compareBoundaryPoints(Range.START_TO_START, endRange) >= 0;
        } catch (e) {
            return false;
        }
    }

    _getInlineMathEdge(range) {
        if (!range?.collapsed) return null;
        const container = range.startContainer;
        const element = container?.nodeType === Node.ELEMENT_NODE ? container : container?.parentElement;
        if (!element || !this.editor.contains(element) || element.closest('pre, code')) return null;
        const formula = element.closest('span[data-mdw-math="inline"]');
        if (formula) return { formula, atStart: range.startOffset === 0 };
        const isFormula = node => node?.nodeType === Node.ELEMENT_NODE &&
            node.matches('span[data-mdw-math="inline"]');
        if (container.nodeType === Node.ELEMENT_NODE) {
            const next = container.childNodes[range.startOffset];
            if (isFormula(next)) return { formula: next, atStart: true };
            const previous = container.childNodes[range.startOffset - 1];
            if (isFormula(previous)) return { formula: previous, atStart: false };
        } else if (container.nodeType === Node.TEXT_NODE) {
            if (range.startOffset === 0 && isFormula(container.previousSibling)) {
                return { formula: container.previousSibling, atStart: false };
            }
            if (range.startOffset === container.textContent.length && isFormula(container.nextSibling)) {
                return { formula: container.nextSibling, atStart: true };
            }
        }
        return null;
    }

    _getCaretRect(range) {
        if (!range) {
            return null;
        }
        const container = range.startContainer;
        // Empty atomic spans have no native caret rect. Their parent paragraph's
        // bounds describe the whole block, not the position beside the formula.
        if (container?.nodeType === Node.ELEMENT_NODE || this._isInNavigationExcludedElement(container)) {
            const edge = this._getInlineMathEdge(range);
            const rect = edge?.formula.getBoundingClientRect();
            if (rect?.height > 0) {
                const x = edge.atStart ? rect.left : rect.right;
                return { left: x, right: x, top: rect.top, bottom: rect.bottom,
                    width: 0, height: rect.height, x, y: rect.top };
            }
        }
        if (container && container.nodeType === Node.TEXT_NODE) {
            const text = container.textContent || '';
            if (text.length > 0) {
                const offset = Math.max(0, Math.min(range.startOffset, text.length));
                if (offset > 0) {
                    const temp = document.createRange();
                    temp.setStart(container, offset - 1);
                    temp.setEnd(container, offset);
                    const rect = temp.getBoundingClientRect();
                    if (rect && (rect.width || rect.height)) {
                        // The caret is at the RIGHT edge of the preceding character
                        return {
                            left: rect.right, right: rect.right,
                            top: rect.top, bottom: rect.bottom,
                            width: 0, height: rect.height,
                            x: rect.right, y: rect.y
                        };
                    }
                }
                if (offset < text.length) {
                    const temp = document.createRange();
                    temp.setStart(container, offset);
                    temp.setEnd(container, offset + 1);
                    const rect = temp.getBoundingClientRect();
                    if (rect && (rect.width || rect.height)) {
                        // The caret is at the LEFT edge of the following character
                        return {
                            left: rect.left, right: rect.left,
                            top: rect.top, bottom: rect.bottom,
                            width: 0, height: rect.height,
                            x: rect.left, y: rect.y
                        };
                    }
                }
            }
        }
        const shouldSkipDirectRects = container === this.editor;
        const rects = !shouldSkipDirectRects && range.getClientRects ? range.getClientRects() : null;
        if (rects && rects.length > 0) {
            for (let i = 0; i < rects.length; i++) {
                const rect = rects[i];
                if (rect && (rect.width || rect.height)) {
                    return rect;
                }
            }
        }
        const element = container && container.nodeType === Node.TEXT_NODE
            ? container.parentElement
            : container;
        if (element === this.editor) {
            const childNodes = this.editor.childNodes ? Array.from(this.editor.childNodes) : [];
            const childCount = childNodes.length;
            const safeOffset = Math.max(0, Math.min(range.startOffset, childCount));
            const isSkippableBoundaryNode = (node) => {
                if (!node) {
                    return true;
                }
                if (node.nodeType === Node.TEXT_NODE) {
                    return this._isIgnorableTextNode(node);
                }
                if (node.nodeType === Node.ELEMENT_NODE) {
                    return this._isNavigationExcludedElement(node);
                }
                return true;
            };
            const getBoundaryRect = (node, atEnd) => {
                if (!node) {
                    return null;
                }
                try {
                    const temp = document.createRange();
                    if (node.nodeType === Node.TEXT_NODE) {
                        const text = node.textContent || '';
                        if (text.length > 0) {
                            if (atEnd) {
                                temp.setStart(node, text.length - 1);
                                temp.setEnd(node, text.length);
                            } else {
                                temp.setStart(node, 0);
                                temp.setEnd(node, 1);
                            }
                        } else {
                            temp.setStart(node, 0);
                            temp.collapse(true);
                        }
                    } else if (node.nodeType === Node.ELEMENT_NODE) {
                        temp.selectNodeContents(node);
                        temp.collapse(!atEnd);
                    } else {
                        return null;
                    }

                    const tempRects = temp.getClientRects ? temp.getClientRects() : null;
                    if (tempRects && tempRects.length > 0) {
                        return atEnd ? tempRects[tempRects.length - 1] : tempRects[0];
                    }
                } catch (e) {
                    // fall through to bounding rect
                }
                if (node.getBoundingClientRect) {
                    const rect = node.getBoundingClientRect();
                    if (rect && (rect.width || rect.height)) {
                        return rect;
                    }
                }
                return null;
            };
            const findBoundaryRect = (startIndex, step, atEnd) => {
                for (let i = startIndex; i >= 0 && i < childCount; i += step) {
                    const candidate = childNodes[i];
                    if (isSkippableBoundaryNode(candidate)) {
                        continue;
                    }
                    const rect = getBoundaryRect(candidate, atEnd);
                    if (rect && (rect.width || rect.height)) {
                        return rect;
                    }
                }
                return null;
            };

            return findBoundaryRect(safeOffset - 1, -1, true) ||
                findBoundaryRect(safeOffset, 1, false) ||
                null;
        }
        if (element && element.getBoundingClientRect) {
            return element.getBoundingClientRect();
        }
        return range.getBoundingClientRect ? range.getBoundingClientRect() : null;
    }

    getCodeBlockCursorOffset(codeBlock, range) {
        const startContainer = range.startContainer;
        const startOffset = range.startOffset;
        let offset = 0;
        let found = false;

        const serializeNode = (node) => {
            if (node.nodeType === Node.TEXT_NODE) {
                return node.textContent || '';
            }
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return '';
            }
            const tagName = node.tagName;
            if (tagName === 'BR') {
                return '\n';
            }
            let text = '';
            node.childNodes.forEach(child => {
                const isLineContainer = child.nodeType === Node.ELEMENT_NODE &&
                    (child.tagName === 'DIV' || child.tagName === 'P');
                if (isLineContainer && text !== '' && !text.endsWith('\n')) {
                    text += '\n';
                }
                text += serializeNode(child);
            });
            if ((tagName === 'DIV' || tagName === 'P') && !text.endsWith('\n')) {
                text += '\n';
            }
            return text;
        };

        const walk = (node) => {
            if (found) {
                return;
            }
            if (node === startContainer) {
                if (node.nodeType === Node.TEXT_NODE) {
                    offset += Math.min(startOffset, node.textContent.length);
                } else if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BR') {
                    offset += 1;
                } else if (node.nodeType === Node.ELEMENT_NODE) {
                    const children = Array.from(node.childNodes);
                    const limit = Math.min(startOffset, children.length);
                    let serializedChildren = '';
                    for (let i = 0; i < limit; i++) {
                        const child = children[i];
                        const isLineContainer = child.nodeType === Node.ELEMENT_NODE &&
                            (child.tagName === 'DIV' || child.tagName === 'P');
                        if (isLineContainer && serializedChildren !== '' && !serializedChildren.endsWith('\n')) {
                            serializedChildren += '\n';
                        }
                        serializedChildren += serializeNode(child);
                    }
                    offset += serializedChildren.length;
                }
                found = true;
                return;
            }

            if (node.nodeType === Node.TEXT_NODE) {
                offset += node.textContent.length;
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return;
            }
            if (node.tagName === 'BR') {
                offset += 1;
                return;
            }

            const children = Array.from(node.childNodes);
            let serializedChildren = '';
            for (const child of children) {
                const isLineContainer = child.nodeType === Node.ELEMENT_NODE &&
                    (child.tagName === 'DIV' || child.tagName === 'P');
                if (isLineContainer && serializedChildren !== '' && !serializedChildren.endsWith('\n')) {
                    offset += 1;
                    serializedChildren += '\n';
                }
                walk(child);
                if (found) {
                    return;
                }
                serializedChildren += serializeNode(child);
            }

            if (node.tagName === 'DIV' || node.tagName === 'P') {
                const children = node.childNodes;
                const hasTrailingNewline = children && children.length > 0 &&
                    this._serializedEndsWithNewline(children[children.length - 1]);
                if (!hasTrailingNewline) {
                    offset += 1;
                }
            }
        };

        walk(codeBlock);
        if (!found) {
            try {
                if (codeBlock.contains(startContainer) || startContainer === codeBlock) {
                    const tempRange = document.createRange();
                    tempRange.selectNodeContents(codeBlock);
                    tempRange.setEnd(startContainer, startOffset);
                    offset = tempRange.toString().length;
                    found = true;
                }
            } catch (e) {
                return null;
            }
        }

        if (!found) {
            return null;
        }

        if (range.collapsed) {
            const endRange = document.createRange();
            endRange.selectNodeContents(codeBlock);
            endRange.collapse(false);
            if (range.compareBoundaryPoints(Range.START_TO_START, endRange) === 0) {
                const fullLength = serializeNode(codeBlock).length;
                if (offset < fullLength) {
                    offset = fullLength;
                }
            }
        }

        return offset;
    }

    getCodeBlockText(codeBlock) {
        if (this.domUtils && typeof this.domUtils.getCodeBlockText === 'function') {
            return this.domUtils.getCodeBlockText(codeBlock);
        }

        const serializeNode = (node) => {
            if (node.nodeType === Node.TEXT_NODE) {
                return node.textContent || '';
            }
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return '';
            }
            const tagName = node.tagName;
            if (tagName === 'BR') {
                return '\n';
            }
            let text = '';
            node.childNodes.forEach(child => {
                const isLineContainer = child.nodeType === Node.ELEMENT_NODE &&
                    (child.tagName === 'DIV' || child.tagName === 'P');
                if (isLineContainer && text !== '' && !text.endsWith('\n')) {
                    text += '\n';
                }
                text += serializeNode(child);
            });
            if ((tagName === 'DIV' || tagName === 'P') && !text.endsWith('\n')) {
                text += '\n';
            }
            return text;
        };

        return serializeNode(codeBlock);
    }

    getCodeBlockLineInfo(text, cursorOffset) {
        const lines = text.split('\n');
        const lineStartOffsets = [];
        let offset = 0;
        let currentLineIndex = 0;
        let column = 0;
        let found = false;

        for (let i = 0; i < lines.length; i++) {
            lineStartOffsets.push(offset);
            const lineLength = lines[i].length;
            const lineEnd = offset + lineLength;
            if (!found && cursorOffset <= lineEnd) {
                currentLineIndex = i;
                column = cursorOffset - offset;
                found = true;
            }
            offset = lineEnd + 1;
        }

        if (!found && lines.length > 0) {
            currentLineIndex = lines.length - 1;
            column = lines[currentLineIndex].length;
        }
        return { lines, lineStartOffsets, currentLineIndex, column };
    }

    resetCodeVerticalNavigation() {
        this._codeVerticalGoal = null;
    }

    getCodeVerticalTargetOffset(codeBlock, text, cursorOffset, targetLineIndex) {
        const { lines, lineStartOffsets, column } = this.getCodeBlockLineInfo(text, cursorOffset);
        const previous = this._codeVerticalGoal;
        const preferredColumn = previous && previous.codeBlock === codeBlock &&
            previous.text === text && previous.expectedOffset === cursorOffset
            ? previous.column : column;
        const safeLineIndex = Math.max(0, Math.min(targetLineIndex, lines.length - 1));
        const targetLine = lines[safeLineIndex];
        let targetColumn = Math.min(preferredColumn, targetLine.length);
        // Keep the raw column goal for later lines, but never place a caret
        // inside an emoji or combining-character sequence on this line.
        for (const { index, segment } of inlineCodeGraphemeSegmenter.segment(targetLine)) {
            if (index >= targetColumn) break;
            if (index + segment.length > targetColumn) {
                targetColumn = index;
                break;
            }
        }
        const targetOffset = lineStartOffsets[safeLineIndex] + targetColumn;
        this._codeVerticalGoal = {
            codeBlock, text, column: preferredColumn, expectedOffset: targetOffset
        };
        return targetOffset;
    }

    setCodeBlockCursorOffset(codeBlock, selection, offset) {
        const pre = codeBlock?.parentElement;
        if (pre?.getAttribute('data-front-matter-collapsed') === 'true') {
            return this.focusFrontMatterControl?.(pre) ?? false;
        }
        if (pre?.getAttribute('data-mermaid-view') === 'diagram' ||
            pre?.getAttribute('data-html-view') === 'preview' ||
            (pre?.getAttribute('data-math-view') === 'preview' && !this.revealMathSource?.(pre))) {
            return this._selectCodeBlockLanguageLabel(pre, selection);
        }
        if (pre?.getAttribute('data-math-view') === 'code') {
            pre.querySelector('.code-block-language.nav-selected')?.classList.remove('nav-selected');
        }
        const safeOffset = Math.max(0, offset);
        let currentOffset = 0;
        let placed = false;

        const serializeNode = (node) => {
            if (node.nodeType === Node.TEXT_NODE) {
                return node.textContent || '';
            }
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return '';
            }
            if (node.tagName === 'BR') {
                return '\n';
            }
            let text = '';
            node.childNodes.forEach(child => {
                const isLineContainer = child.nodeType === Node.ELEMENT_NODE &&
                    (child.tagName === 'DIV' || child.tagName === 'P');
                if (isLineContainer && text !== '' && !text.endsWith('\n')) {
                    text += '\n';
                }
                text += serializeNode(child);
            });
            if ((node.tagName === 'DIV' || node.tagName === 'P') && !text.endsWith('\n')) {
                text += '\n';
            }
            return text;
        };

        const placeRange = (range) => {
            selection.removeAllRanges();
            selection.addRange(range);
            placed = true;
        };

        const walk = (node) => {
            if (placed) {
                return;
            }
            if (node.nodeType === Node.TEXT_NODE) {
                const text = node.textContent || '';
                if (currentOffset + text.length >= safeOffset) {
                    const offsetInNode = Math.max(0, safeOffset - currentOffset);
                    const newRange = document.createRange();
                    newRange.setStart(node, offsetInNode);
                    newRange.collapse(true);
                    placeRange(newRange);
                    return;
                }
                currentOffset += text.length;
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return;
            }
            if (node.tagName === 'BR') {
                if (currentOffset + 1 >= safeOffset) {
                    const newRange = document.createRange();
                    if (safeOffset <= currentOffset) {
                        newRange.setStartBefore(node);
                    } else {
                        newRange.setStartAfter(node);
                    }
                    newRange.collapse(true);
                    placeRange(newRange);
                    return;
                }
                currentOffset += 1;
                return;
            }

            const children = Array.from(node.childNodes);
            let serializedChildren = '';
            for (const child of children) {
                const isLineContainer = child.nodeType === Node.ELEMENT_NODE &&
                    (child.tagName === 'DIV' || child.tagName === 'P');
                if (isLineContainer && serializedChildren !== '' && !serializedChildren.endsWith('\n')) {
                    if (currentOffset + 1 >= safeOffset) {
                        const newRange = document.createRange();
                        newRange.setStartBefore(child);
                        newRange.collapse(true);
                        placeRange(newRange);
                        return;
                    }
                    currentOffset += 1;
                    serializedChildren += '\n';
                }
                walk(child);
                if (placed) {
                    return;
                }
                serializedChildren += serializeNode(child);
            }

            if (node.tagName === 'DIV' || node.tagName === 'P') {
                const children = node.childNodes;
                const hasTrailingNewline = children && children.length > 0 &&
                    this._serializedEndsWithNewline(children[children.length - 1]);
                if (!hasTrailingNewline) {
                    if (currentOffset + 1 >= safeOffset) {
                        const newRange = document.createRange();
                        newRange.setStart(node, node.childNodes.length);
                        newRange.collapse(true);
                        placeRange(newRange);
                        return;
                    }
                    currentOffset += 1;
                }
            }
        };

        walk(codeBlock);
        if (placed) {
            return true;
        }

        const lastTextNode = this.domUtils.getLastTextNode(codeBlock);
        if (lastTextNode) {
            this._placeCollapsedCaret(selection, lastTextNode, lastTextNode.textContent.length);
            return true;
        }

        if (codeBlock) {
            this._placeCollapsedCaret(selection, codeBlock, codeBlock.childNodes.length);
            return true;
        }

        return false;
    }

    _placeCursorAtCodeBlockLastContentLineEnd(preBlock, selection) {
        if (!preBlock || preBlock.tagName !== 'PRE' || !selection) {
            return false;
        }
        const codeBlock = preBlock.querySelector('code');
        if (!codeBlock) {
            return false;
        }

        const text = this.getCodeBlockText(codeBlock);
        const { lines, lineStartOffsets } = this.getCodeBlockLineInfo(text, text.length);
        const targetLineIndex = this._getCodeBlockLastNavigableLineIndex(lines, text);

        const lineText = lines[targetLineIndex] || '';
        const lineStart = lineStartOffsets[targetLineIndex] || 0;
        return this.setCodeBlockCursorOffset(codeBlock, selection, lineStart + lineText.length);
    }

    _isEffectivelyEmptyBlock(block) {
        if (!block || block.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }
        const text = (block.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
        if (text !== '') {
            return false;
        }
        return !Array.from(block.childNodes || []).some((node) => {
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return false;
            }
            if (node.tagName === 'BR') {
                return false;
            }
            if (this._isNavigationExcludedElement(node)) {
                return false;
            }
            return true;
        });
    }

    _placeCursorInEmptyParagraph(paragraph, selection) {
        if (!paragraph || paragraph.tagName !== 'P' || !selection || !this._isEffectivelyEmptyBlock(paragraph)) {
            return false;
        }

        paragraph.textContent = '\u200B';
        paragraph.firstChild.mdwCaretAnchor = { character: '\u200B', text: '\u200B', offset: 0 };
        const anchor = paragraph.firstChild;
        if (!anchor || anchor.nodeType !== Node.TEXT_NODE) {
            return false;
        }

        this._placeCollapsedCaret(selection, anchor, anchor.textContent.length);
        return true;
    }

    _isCodeNavigationWhitespace(value) {
        return (value || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') === '';
    }

    _getCodeBlockLastNavigableLineIndex(lines, text = '') {
        let lastIndex = Math.max(0, (lines || []).length - 1);
        if (typeof text === 'string' && text.endsWith('\n') && lastIndex > 0) {
            lastIndex -= 1;
        }
        return lastIndex;
    }

    _getFollowingEmptyParagraphAfterCodeBlock(preBlock) {
        const nextElement = this._getNextNavigableElementInDocument(preBlock);
        if (!nextElement || nextElement.nodeType !== Node.ELEMENT_NODE || nextElement.tagName !== 'P') {
            return null;
        }
        return this._isEffectivelyEmptyBlock(nextElement) ? nextElement : null;
    }

    _isCaretNearBlockBottom(range, block) {
        if (!range || !block || !block.getBoundingClientRect) {
            return false;
        }
        const rect = this._getCaretRect(range);
        if (!rect) {
            return false;
        }
        const currentY = rect.bottom || (rect.y + rect.height) || 0;
        const blockRect = block.getBoundingClientRect();
        return currentY + 20 >= blockRect.bottom || (blockRect.bottom - currentY) < 40;
    }

    _isCaretOnLastVisualLine(range, block) {
        if (!range || !block || !block.getBoundingClientRect) {
            return false;
        }
        const rect = this._getCaretRect(range);
        if (!rect) {
            return false;
        }
        const blockRect = block.getBoundingClientRect();
        const lineHeight = rect.height || 16;
        return blockRect.bottom - rect.bottom <= lineHeight;
    }

    _getTrailingCodeBlockTextFromRange(codeBlock, range) {
        try {
            const tailRange = document.createRange();
            tailRange.selectNodeContents(codeBlock);
            tailRange.setStart(range.endContainer, range.endOffset);
            return tailRange.toString();
        } catch (_error) {
            return null;
        }
    }

    _isCodeBlockDownExitPosition(codeBlock, preBlock, range) {
        if (!codeBlock || !preBlock || !range) {
            return false;
        }
        const inPre = preBlock.contains(range.startContainer) ||
            preBlock.contains(range.endContainer) ||
            range.startContainer === preBlock ||
            range.endContainer === preBlock;
        if (!inPre) {
            return false;
        }

        const inCode = codeBlock.contains(range.startContainer) ||
            codeBlock.contains(range.endContainer) ||
            range.startContainer === codeBlock ||
            range.endContainer === codeBlock;
        if (!inCode) {
            return true;
        }

        const text = this.getCodeBlockText(codeBlock);
        const cursorOffset = this.getCodeBlockCursorOffset(codeBlock, range);
        if (cursorOffset !== null) {
            const { lines, currentLineIndex } = this.getCodeBlockLineInfo(text, cursorOffset);
            return currentLineIndex >= this._getCodeBlockLastNavigableLineIndex(lines, text);
        }

        const trailingText = this._getTrailingCodeBlockTextFromRange(codeBlock, range);
        if (trailingText !== null &&
            this._isCodeNavigationWhitespace(trailingText) &&
            this._isCaretOnLastVisualLine(range, preBlock)) {
            return true;
        }

        if (this._isCaretOnLastVisualLine(range, preBlock)) {
            return true;
        }
        return cursorOffset === null && this._isCaretNearBlockBottom(range, preBlock);
    }

    // Helpers shared by moveCursorUp and moveCursorDown.
    _getBlockFromContainer(node, offset = null) {
        if (node === this.editor) {
            const children = Array.from(this.editor.childNodes || []);
            if (children.length === 0) {
                return null;
            }
            const safeOffset = Math.max(0, Math.min(
                Number.isInteger(offset) ? offset : 0,
                children.length - 1
            ));
            const directChild = children[safeOffset] || children[children.length - 1];
            if (directChild && directChild.nodeType === Node.ELEMENT_NODE && this.domUtils.isBlockElement(directChild)) {
                return directChild;
            }
            if (directChild && directChild.nodeType === Node.TEXT_NODE) {
                return directChild.parentElement && directChild.parentElement !== this.editor
                    ? directChild.parentElement
                    : null;
            }
        }
        let block = node && node.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
        while (block && block !== this.editor && !this.domUtils.isBlockElement(block)) {
            block = block.parentElement;
        }
        return block && block !== this.editor ? block : null;
    }

    _getEstimatedLineHeight(node, fallbackRect = null) {
        const block = this._getBlockFromContainer(node);
        let lineHeight = NaN;
        if (block && window.getComputedStyle) {
            const style = window.getComputedStyle(block);
            if (style) {
                lineHeight = Number.parseFloat(style.lineHeight);
                if (!Number.isFinite(lineHeight) || lineHeight <= 0) {
                    const fontSize = Number.parseFloat(style.fontSize);
                    if (Number.isFinite(fontSize) && fontSize > 0) {
                        lineHeight = fontSize * 1.6;
                    }
                }
            }
        }
        if ((!Number.isFinite(lineHeight) || lineHeight <= 0) && fallbackRect) {
            const rectHeight = Number.parseFloat(fallbackRect.height);
            if (Number.isFinite(rectHeight) && rectHeight > 0) {
                lineHeight = rectHeight;
            }
        }
        if (!Number.isFinite(lineHeight) || lineHeight <= 0) {
            lineHeight = 18;
        }
        return Math.max(14, Math.min(lineHeight, 72));
    }

    _getVisualCaretRectForRange(targetRange) {
        if (!targetRange) {
            return null;
        }
        const baseRect = this._getCaretRect(targetRange);
        if (!baseRect || !targetRange.collapsed) {
            return baseRect;
        }
        const containerNode = targetRange.startContainer;
        if (!containerNode || containerNode.nodeType !== Node.TEXT_NODE) {
            return baseRect;
        }
        const text = containerNode.textContent || '';
        const offset = Math.max(0, Math.min(targetRange.startOffset, text.length));
        if (offset <= 0 || offset >= text.length) {
            return baseRect;
        }
        try {
            const prevRange = document.createRange();
            prevRange.setStart(containerNode, offset - 1);
            prevRange.setEnd(containerNode, offset);
            const prevRect = prevRange.getBoundingClientRect();

            const nextRange = document.createRange();
            nextRange.setStart(containerNode, offset);
            nextRange.setEnd(containerNode, offset + 1);
            const nextRect = nextRange.getBoundingClientRect();

            if (!prevRect || !nextRect) {
                return baseRect;
            }

            const prevTop = prevRect.top || prevRect.y || 0;
            const nextTop = nextRect.top || nextRect.y || 0;
            if (nextTop > prevTop + 2) {
                // 折り返し行の先頭では、前文字（前行末）ではなく次文字の行を現在行として扱う。
                return {
                    left: nextRect.left,
                    right: nextRect.left,
                    top: nextRect.top,
                    bottom: nextRect.bottom,
                    width: 0,
                    height: nextRect.height,
                    x: nextRect.left,
                    y: nextRect.y
                };
            }
        } catch (e) {
            // ignore and use base rect
        }
        return baseRect;
    }

    _getVisualLinesForBlock(block) {
        if (!block || block === this.editor) {
            return [];
        }
        try {
            const probeRange = document.createRange();
            probeRange.selectNodeContents(block);
            return this._getVisualLinesForRange(probeRange);
        } catch (e) {
            return [];
        }
    }

    _getVisualLinesForRange(probeRange) {
        try {
            const rawRects = Array.from(probeRange.getClientRects ? probeRange.getClientRects() : []);
            const rects = rawRects
                .filter(rect => rect &&
                    Number.isFinite(rect.top) &&
                    Number.isFinite(rect.bottom) &&
                    Number.isFinite(rect.left) &&
                    Number.isFinite(rect.right) &&
                    (rect.width || rect.height))
                .sort((a, b) => {
                    if (Math.abs(a.top - b.top) <= 1.5) {
                        return a.left - b.left;
                    }
                    return a.top - b.top;
                });
            if (rects.length === 0) {
                return [];
            }

            const lines = [];
            for (const rect of rects) {
                this._appendRectToVisualLines(lines, rect);
            }
            return lines;
        } catch (e) {
            return [];
        }
    }

    _getVisualLinesForListItemText(listItem) {
        if (!listItem) {
            return [];
        }
        const textNodes = this._getDirectTextNodes(listItem);
        if (textNodes.length === 0) {
            return [];
        }
        const firstNode = textNodes[0];
        const lastNode = textNodes[textNodes.length - 1];
        try {
            const probeRange = document.createRange();
            probeRange.setStart(firstNode, 0);
            probeRange.setEnd(lastNode, (lastNode.textContent || '').length);
            const rawRects = Array.from(probeRange.getClientRects ? probeRange.getClientRects() : []);
            const rects = rawRects
                .filter(r => r &&
                    Number.isFinite(r.top) &&
                    Number.isFinite(r.bottom) &&
                    Number.isFinite(r.left) &&
                    Number.isFinite(r.right) &&
                    (r.width || r.height))
                .sort((a, b) => {
                    if (Math.abs(a.top - b.top) <= 1.5) {
                        return a.left - b.left;
                    }
                    return a.top - b.top;
                });
            if (rects.length === 0) {
                return [];
            }
            const lines = [];
            for (const rect of rects) {
                this._appendRectToVisualLines(lines, rect);
            }
            return lines;
        } catch (e) {
            return [];
        }
    }

    _isRangeInsideDirectListText(probeRange, listItem, textNodes) {
        if (!probeRange || !listItem || !textNodes || textNodes.length === 0) {
            return false;
        }
        const startContainer = probeRange.startContainer;
        if (!startContainer || !listItem.contains(startContainer)) {
            return false;
        }
        if (startContainer.nodeType === Node.TEXT_NODE && textNodes.includes(startContainer)) {
            return true;
        }
        let current = startContainer.nodeType === Node.ELEMENT_NODE
            ? startContainer
            : startContainer.parentElement;
        while (current && current !== listItem) {
            if (current.tagName === 'UL' || current.tagName === 'OL') {
                return false;
            }
            current = current.parentElement;
        }
        return current === listItem;
    }

    _findLineStartCaretInListItem(listItem, textNodes, line) {
        if (!listItem || !textNodes || textNodes.length === 0 || !line) {
            return null;
        }
        const pickCandidate = (skipWhitespace) => {
            let best = null;
            let guard = 0;
            for (const textNode of textNodes) {
                const text = textNode.textContent || '';
                if (text.length === 0) continue;
                for (let i = 0; i < text.length; i++) {
                    guard++;
                    if (guard > 12000) {
                        return best;
                    }
                    const ch = text[i];
                    if (ch === '\n' || ch === '\r' || ch === '\u200B' || ch === '\u2060' || ch === '\uFEFF') {
                        continue;
                    }
                    if (skipWhitespace && /\s/.test(ch)) {
                        continue;
                    }
                    let charRect = null;
                    try {
                        const charRange = document.createRange();
                        charRange.setStart(textNode, i);
                        charRange.setEnd(textNode, i + 1);
                        charRect = charRange.getBoundingClientRect();
                    } catch (e) {
                        continue;
                    }
                    if (!charRect || !(charRect.width || charRect.height)) {
                        continue;
                    }
                    const charTop = charRect.top || charRect.y || 0;
                    const charBottom = charRect.bottom || (charRect.y + charRect.height) || charTop;
                    const overlapsTargetLine = charBottom >= line.top - 2 && charTop <= line.bottom + 2;
                    if (!overlapsTargetLine) {
                        continue;
                    }
                    const charLeft = charRect.left || charRect.x || 0;
                    if (!best || charLeft < best.left - 0.5 ||
                        (Math.abs(charLeft - best.left) <= 0.5 && charTop < best.top)) {
                        best = {
                            node: textNode,
                            offset: i,
                            left: charLeft,
                            top: charTop
                        };
                    }
                }
            }
            return best;
        };
        return pickCandidate(true) || pickCandidate(false);
    }

    _isListItemSingleVisualLine(listItem) {
        if (!listItem) return false;
        const firstDirectText = this._getFirstDirectTextNode(listItem);
        const lastDirectText = this._getLastDirectTextNode(listItem);
        if (!firstDirectText || !lastDirectText) return true;
        try {
            const probeRange = document.createRange();
            const firstText = firstDirectText.textContent || '';
            const startOffset = this._getFirstNonZwspOffset(firstText);
            probeRange.setStart(firstDirectText, startOffset !== null ? startOffset : 0);
            probeRange.setEnd(lastDirectText, (lastDirectText.textContent || '').length);
            const rects = Array.from(probeRange.getClientRects ? probeRange.getClientRects() : []);
            if (rects.length <= 1) {
                return true;
            }
            const normalizedTops = [];
            for (const r of rects) {
                if (!r || !Number.isFinite(r.top)) continue;
                const isNewLine = normalizedTops.every(t => Math.abs(t - r.top) > 3);
                if (isNewLine) {
                    normalizedTops.push(r.top);
                    if (normalizedTops.length > 1) {
                        return false;
                    }
                }
            }
            return true;
        } catch (e) {
            return false;
        }
    }

    /**
     * The caret position on the line at a point. A footnote's number is a control
     * to the left of its text, so a caret at the start of a line would miss the note.
     */
    _caretRangeForLine(x, y) {
        const content = document.elementFromPoint(x, y)
            ?.closest?.('[data-mdw-footnote-definition]')?.querySelector('.mdw-footnote-content');
        const left = content ? content.getBoundingClientRect().left + 1 : x;
        return document.caretRangeFromPoint(Math.max(x, left), y);
    }

    _restoreOriginalCaret(selection, originContainer, originOffset) {
        if (!originContainer || !this.editor || !this.editor.contains(originContainer)) {
            return false;
        }
        try {
            const restoreRange = document.createRange();
            if (originContainer.nodeType === Node.TEXT_NODE) {
                const textLength = (originContainer.textContent || '').length;
                restoreRange.setStart(originContainer, Math.max(0, Math.min(originOffset, textLength)));
            } else if (originContainer.nodeType === Node.ELEMENT_NODE) {
                const childCount = originContainer.childNodes ? originContainer.childNodes.length : 0;
                restoreRange.setStart(originContainer, Math.max(0, Math.min(originOffset, childCount)));
            } else {
                return false;
            }
            restoreRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(restoreRange);
            return true;
        } catch (e) {
            return false;
        }
    }

    clearInlineMathVerticalState() {
        this._inlineMathVerticalCaret = null;
    }

    /** Keep a formula on the next visual line from being skipped by native probes. */
    _moveVerticallyAcrossInlineMath(selection, direction) {
        if (!selection?.rangeCount || !document.caretRangeFromPoint) return false;
        const range = selection.getRangeAt(0);
        if (!range.collapsed || !this.editor.contains(range.startContainer)) return false;
        const block = this._getBlockFromContainer(range.startContainer, range.startOffset);
        if (!block || block.closest('pre, td, th')) return false;
        const previous = this._inlineMathVerticalCaret;
        const keepingColumn = previous?.node === range.startContainer && previous.offset === range.startOffset;
        const originEdge = this._getInlineMathEdge(range);
        const getAdjacentBlock = () => direction === 'up'
            ? this._getPrevNavigableElementInDocument(block)
            : this._getNextNavigableElementInDocument(block);
        // Avoid extra layout reads for ordinary movement away from formulas.
        if (!keepingColumn && !originEdge && !block.querySelector('span[data-mdw-math="inline"]') &&
            !getAdjacentBlock()?.querySelector('span[data-mdw-math="inline"]')) return false;
        const rect = this._getVisualCaretRectForRange(range);
        if (!rect || !(rect.height > 0)) return false;
        const x = keepingColumn ? previous.x : rect.left;
        this.clearInlineMathVerticalState();
        const lines = this._getVisualLinesForBlock(block);
        if (!lines.length) return false;
        let index = 0;
        for (let i = 1; i < lines.length; i++) {
            if (Math.abs(lines[i].top - rect.top) < Math.abs(lines[index].top - rect.top)) index = i;
        }
        index += direction === 'up' ? -1 : 1;
        let targetBlock = block;
        let targetLine = lines[index];
        if (!targetLine) {
            targetBlock = getAdjacentBlock();
            if (targetBlock?.matches('ul, ol')) {
                const items = targetBlock.querySelectorAll('li');
                targetBlock = direction === 'up' ? items[items.length - 1] : items[0];
            }
            if (!targetBlock || targetBlock.closest('pre, td, th') || targetBlock.matches('hr, img, table')) return false;
            const targetLines = this._getVisualLinesForBlock(targetBlock);
            targetLine = direction === 'up' ? targetLines[targetLines.length - 1] : targetLines[0];
        }
        if (!targetLine) return false;
        const formulas = Array.from(targetBlock.querySelectorAll('span[data-mdw-math="inline"]'))
            .filter(formula => !formula.closest('pre, code') &&
                this._isSameVisualLine(targetLine, formula.getBoundingClientRect()));
        if (!formulas.length && !keepingColumn && !originEdge) return false;
        const targetY = (targetLine.top + targetLine.bottom) / 2;
        const probe = document.caretRangeFromPoint(x, targetY);
        const probeRect = probe && targetBlock.contains(probe.startContainer) &&
            !this._isInNavigationExcludedElement(probe.startContainer)
            ? this._getVisualCaretRectForRange(probe) : null;
        let caret;
        if (probeRect?.height > 0 && this._isSameVisualLine(targetLine, probeRect) &&
            !this._getInlineMathEdge(probe)) {
            // Ordinary text on a math line keeps the existing navigation path.
            if (!keepingColumn && !originEdge) return false;
            caret = probe;
        } else {
            let edge;
            let distance = Infinity;
            for (const formula of formulas) {
                const bounds = formula.getBoundingClientRect();
                if (!(bounds.width > 0 && bounds.height > 0)) continue;
                for (const atStart of [true, false]) {
                    const candidateDistance = Math.abs(x - (atStart ? bounds.left : bounds.right));
                    if (candidateDistance < distance) {
                        distance = candidateDistance;
                        edge = { formula, atStart };
                    }
                }
            }
            if (!edge) return false;
            caret = document.createRange();
            const sibling = edge.atStart ? edge.formula.previousSibling : edge.formula.nextSibling;
            if (sibling?.nodeType === Node.TEXT_NODE && sibling.textContent.length > 0) {
                caret.setStart(sibling, edge.atStart ? sibling.textContent.length : 0);
            } else if (edge.atStart) caret.setStartBefore(edge.formula);
            else caret.setStartAfter(edge.formula);
            caret.collapse(true);
        }
        selection.removeAllRanges();
        selection.addRange(caret);
        this._inlineMathVerticalCaret = { node: caret.startContainer, offset: caret.startOffset, x };
        return true;
    }

    /**
     * カーソルを上に1行移動
     * @param {Function} notifyCallback - 変更を通知するコールバック
     */
    moveCursorUp(onComplete) {
        return moveCursorUpImpl.call(this, onComplete);
    }

    /**
     * カーソルを下に1行移動
     * @param {Function} notifyCallback - 変更を通知するコールバック
     */
    moveCursorDown(onComplete) {
        return moveCursorDownImpl.call(this, onComplete);
    }

    /**
     * カーソルを右に1文字移動
     * @param {Function} notifyCallback - 変更を通知するコールバック
     * @returns {boolean} 移動が処理された場合はtrue、それ以外はfalse
     */
    moveCursorForward() {
        return moveCursorForwardImpl.call(this);
    }

    /**
     * カーソルを左に1文字移動
     * @param {Function} notifyCallback - 変更を通知するコールバック
     * @returns {boolean} 移動が処理された場合はtrue、それ以外はfalse
     */
    moveCursorBackward() {
        return moveCursorBackwardImpl.call(this);
    }

    /** Keep logical line movement outside the hidden TeX of inline formulas. */
    _moveToMathLineBoundary(selection, atStart) {
        const range = selection.getRangeAt(0);
        const caret = range.cloneRange();
        caret.collapse(atStart);
        const element = caret.startContainer.nodeType === Node.ELEMENT_NODE
            ? caret.startContainer : caret.startContainer.parentElement;
        const block = element?.closest('p, div, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, pre');
        if (!block || block === this.editor || !this.editor.contains(block) || block.tagName === 'PRE' ||
            !block.querySelector('span[data-mdw-math], .mdw-opaque-source, [data-mdw-opaque-kind], [data-mdw-reference-label]')) return false;

        const boundary = (node, before) => {
            const result = document.createRange();
            if (before) result.setStartBefore(node);
            else result.setStartAfter(node);
            result.collapse(true);
            return result;
        };
        let start = document.createRange();
        start.setStart(block, 0);
        start.collapse(true);
        let tokens = [];
        const lines = [];
        const visit = node => {
            if (node.nodeType === Node.TEXT_NODE) {
                if (this.domUtils.getTextWithoutCaretAnchors(node) !== '') tokens.push(node);
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;
            if (node.tagName === 'BR' || /^(UL|OL|TABLE|PRE|P|DIV|LI|IMG)$/.test(node.tagName)) {
                lines.push({ start, end: boundary(node, true), tokens });
                start = boundary(node, false);
                tokens = [];
            } else if (node.matches('span[data-mdw-math], code, [contenteditable="false"]')) {
                // A formula is one position; its source and shadow rendering
                // never participate in finding an editable line endpoint.
                tokens.push(node);
            } else {
                Array.from(node.childNodes).forEach(visit);
            }
        };
        Array.from(block.childNodes).forEach(visit);
        const end = document.createRange();
        end.setStart(block, block.childNodes.length);
        end.collapse(true);
        lines.push({ start, end, tokens });
        const line = lines.find(candidate =>
            caret.compareBoundaryPoints(Range.START_TO_START, candidate.start) >= 0 &&
            caret.compareBoundaryPoints(Range.START_TO_START, candidate.end) <= 0);
        if (!line) return false;

        const target = (atStart ? line.start : line.end).cloneRange();
        const token = atStart ? line.tokens[0] : line.tokens.at(-1);
        if (token?.nodeType === Node.TEXT_NODE) {
            const anchor = this.domUtils.getCaretAnchorOffset(token);
            const offset = atStart ? (anchor === 0 ? 1 : 0)
                : token.textContent.length - (anchor === token.textContent.length - 1 ? 1 : 0);
            target.setStart(token, offset);
        } else if (token) {
            if (atStart) target.setStartBefore(token);
            else target.setStartAfter(token);
        }
        target.collapse(true);
        selection.removeAllRanges();
        selection.addRange(target);
        return true;
    }

    _moveToCodeLineBoundary(selection, atStart) {
        const range = selection.getRangeAt(0);
        const code = this.domUtils.getParentElement(range.startContainer, 'CODE');
        if (!code || !this.domUtils.getParentElement(code, 'PRE')) return false;

        const offset = this.getCodeBlockCursorOffset(code, range);
        if (offset === null) return false;
        const text = this.getCodeBlockText(code);
        const { lines, lineStartOffsets, currentLineIndex } = this.getCodeBlockLineInfo(text, offset);
        const lineStart = lineStartOffsets[currentLineIndex];
        const target = atStart ? lineStart : lineStart + lines[currentLineIndex].length;
        return this.setCodeBlockCursorOffset(code, selection, target);
    }

    /**
     * カーソルを行頭に移動
     */
    moveCursorToLineStart() {
        this.resetCodeVerticalNavigation?.();
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;
        if (this._moveToMathLineBoundary(selection, true)) return;
        if (this._moveToCodeLineBoundary(selection, true)) return;

        const range = selection.getRangeAt(0);
        const node = range.startContainer;
        const getCurrentBlockForNode = (targetNode) => {
            let blockElement = targetNode && targetNode.nodeType === Node.ELEMENT_NODE
                ? targetNode
                : targetNode?.parentElement;
            while (blockElement && blockElement !== this.editor && !this.domUtils.isBlockElement(blockElement)) {
                blockElement = blockElement.parentElement;
            }
            return blockElement && blockElement !== this.editor ? blockElement : null;
        };
        const moveBeforeImageIfLeadingInBlock = (imageNode) => {
            if (!imageNode || imageNode.nodeType !== Node.ELEMENT_NODE || imageNode.tagName !== 'IMG') {
                return false;
            }

            const blockElement = getCurrentBlockForNode(imageNode);
            if (blockElement) {
                const leadingImage = this._getLeadingImageInBlock(blockElement);
                if (leadingImage !== imageNode) {
                    return false;
                }
            }

            const imageRange = document.createRange();
            if (!this._collapseRangeBeforeNode(imageRange, imageNode)) {
                return false;
            }
            selection.removeAllRanges();
            selection.addRange(imageRange);
            return true;
        };
        const normalizeInlineCodeLineStartToOutsideLeft = () => {
            if (!selection || !selection.rangeCount || !selection.isCollapsed) {
                return;
            }
            const currentRange = selection.getRangeAt(0);
            const currentContainer = currentRange.startContainer;
            const inlineCode = this.domUtils.getParentElement(currentContainer, 'CODE');
            const preOfInlineCode = inlineCode ? this.domUtils.getParentElement(inlineCode, 'PRE') : null;
            if (!inlineCode || preOfInlineCode) {
                return;
            }

            const cursorInfo = this._getInlineCodeCursorInfo(currentRange, inlineCode);
            const atInlineCodeStart = (cursorInfo && cursorInfo.offset <= 0) ||
                this._isRangeAtInlineCodeStart(currentRange, inlineCode);
            if (!atInlineCodeStart) {
                return;
            }

            this._placeCursorBeforeInlineCodeElement(inlineCode, selection);
        };

        // 行頭が画像のとき、画像右エッジからのCtrl+Aで文書先頭へ飛ばないようにする。
        const selectedImage = this._getSelectedImageNode(range);
        if (moveBeforeImageIfLeadingInBlock(selectedImage)) {
            return;
        }
        if (range.collapsed) {
            const imageBehind = this._getImageBehindFromCollapsedRange(range);
            if (moveBeforeImageIfLeadingInBlock(imageBehind)) {
                return;
            }
        }


        // デフォルトの動作：ネイティブのselection.modifyを使用
        // 論理的な行頭移動を行いつつ、インライン要素の整合性を維持する
        if (selection.modify) {
            // Ctrl+A は折り返しの見た目ではなく、論理的な行頭へ移動させる。
            selection.modify('move', 'backward', 'paragraphboundary');
            normalizeInlineCodeLineStartToOutsideLeft();
            return;
        }

        // フォールバック（selection.modifyが使用できない場合）
        // 現在のブロックの開始位置を見つける
        let blockElement = node.nodeType === 3 ? node.parentElement : node;
        while (blockElement && blockElement !== this.editor && !this.domUtils.isBlockElement(blockElement)) {
            blockElement = blockElement.parentElement;
        }

        // テキストがエディタに直接ある場合の処理
        if (blockElement === this.editor) {
            if (node.nodeType === 3 && node.parentElement === this.editor) {
                range.setStart(node, 0);
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
                normalizeInlineCodeLineStartToOutsideLeft();
                return;
            }
            const firstTextNode = this.domUtils.getFirstTextNode(this.editor);
            if (firstTextNode) {
                range.setStart(firstTextNode, 0);
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
                normalizeInlineCodeLineStartToOutsideLeft();
            }
        } else if (blockElement) {
            const targetBlock = this._getCalloutBoundaryBlock(blockElement, 'down');
            const firstTextNode = this.domUtils.getFirstTextNode(targetBlock);
            if (firstTextNode) {
                range.setStart(firstTextNode, 0);
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
                normalizeInlineCodeLineStartToOutsideLeft();
            } else if (targetBlock !== blockElement) {
                this._placeCollapsedCaret(selection, targetBlock, 0);
            }
        }
    }

    /**
     * カーソルを行末に移動
     */
    moveCursorToLineEnd({ exitInlineCode = true } = {}) {
        this.resetCodeVerticalNavigation?.();
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;

        this._moveToLogicalLineEnd(selection);
        if (exitInlineCode) this.normalizeInlineCodeLineEnd(selection);
    }

    _moveToLogicalLineEnd(selection) {
        if (this._moveToMathLineBoundary(selection, false)) return;
        if (this._moveToCodeLineBoundary(selection, false)) return;

        const range = selection.getRangeAt(0);
        const node = range.startContainer;

        const getCurrentBlockForNode = (targetNode) => {
            let blockElement = targetNode && targetNode.nodeType === Node.ELEMENT_NODE
                ? targetNode
                : targetNode?.parentElement;
            while (blockElement && blockElement !== this.editor && !this.domUtils.isBlockElement(blockElement)) {
                blockElement = blockElement.parentElement;
            }
            return blockElement && blockElement !== this.editor ? blockElement : null;
        };
        const moveAfterImageIfLeadingInBlock = (imageNode) => {
            if (!imageNode || imageNode.nodeType !== Node.ELEMENT_NODE || imageNode.tagName !== 'IMG') {
                return false;
            }

            const blockElement = getCurrentBlockForNode(imageNode);
            if (blockElement) {
                const leadingImage = this._getLeadingImageInBlock(blockElement);
                if (leadingImage !== imageNode) {
                    return false;
                }
            }

            const imageRange = document.createRange();
            if (!this._collapseRangeAfterNode(imageRange, imageNode)) {
                return false;
            }
            selection.removeAllRanges();
            selection.addRange(imageRange);
            return true;
        };

        // 行頭が画像のとき、画像左エッジでのCtrl+Eは同じ行の画像右エッジへ移動する。
        if (range.collapsed) {
            const imageAhead = this._getImageAheadFromCollapsedRange(range);
            if (imageAhead && this._isCollapsedRangeAtNodeBoundary(range, imageAhead, 'before')) {
                if (moveAfterImageIfLeadingInBlock(imageAhead)) {
                    return;
                }
            }
        }

        // デフォルトの動作：ネイティブのselection.modifyを使用
        if (selection.modify) {
            // Ctrl+E は折り返しの見た目ではなく、論理的な行末へ移動させる。
            selection.modify('move', 'forward', 'paragraphboundary');
            return;
        }

        // フォールバック（selection.modifyが使用できない場合）
        // 現在のブロックの終了位置を見つける
        let blockElement = node.nodeType === 3 ? node.parentElement : node;
        while (blockElement && blockElement !== this.editor && !this.domUtils.isBlockElement(blockElement)) {
            blockElement = blockElement.parentElement;
        }

        // テキストがエディタに直接ある場合の処理
        if (blockElement === this.editor) {
            if (node.nodeType === 3 && node.parentElement === this.editor) {
                range.setStart(node, node.textContent.length);
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
                return;
            }
            const lastTextNode = this.domUtils.getLastTextNode(this.editor);
            if (lastTextNode) {
                range.setStart(lastTextNode, lastTextNode.textContent.length);
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
            }
        } else if (blockElement) {
            const targetBlock = this._getCalloutBoundaryBlock(blockElement, 'up');
            if (targetBlock !== blockElement) {
                this.placeCursorAtBlockEnd(targetBlock, selection);
                return;
            }
            // リストアイテムの場合、ネストされたリストを除外して現在の行の末尾のみを取得
            let lastTextNode;
            if (blockElement.tagName === 'LI') {
                const textNodes = [];
                const walker = document.createTreeWalker(
                    blockElement,
                    NodeFilter.SHOW_TEXT,
                    {
                        acceptNode: function (node) {
                            // このテキストノードがネストされたリスト内にあるかチェック
                            let parent = node.parentElement;
                            while (parent && parent !== blockElement) {
                                if (parent.tagName === 'UL' || parent.tagName === 'OL') {
                                    return NodeFilter.FILTER_REJECT;
                                }
                                parent = parent.parentElement;
                            }
                            // 空のテキストノードも受け入れる（カーソル配置用）
                            return NodeFilter.FILTER_ACCEPT;
                        }
                    },
                    false
                );

                let textNode;
                while (textNode = walker.nextNode()) {
                    textNodes.push(textNode);
                }

                if (textNodes.length > 0) {
                    lastTextNode = textNodes[textNodes.length - 1];
                } else {
                    // テキストノードが見つからない場合、空のテキストノードを作成
                    lastTextNode = document.createTextNode('');
                    const firstChild = blockElement.firstChild;
                    if (firstChild && (firstChild.tagName === 'UL' || firstChild.tagName === 'OL')) {
                        blockElement.insertBefore(lastTextNode, firstChild);
                    } else {
                        blockElement.insertBefore(lastTextNode, firstChild);
                    }
                }
            } else {
                lastTextNode = this.domUtils.getLastTextNode(blockElement);
            }

            if (lastTextNode) {
                range.setStart(lastTextNode, lastTextNode.textContent.length);
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
            }
        }
    }
}

// Made with Bob
