// @ts-nocheck
const OPAQUE_BLOCK_SELECTOR = 'pre.mdw-opaque-source[contenteditable="false"]';
const OPAQUE_INLINE_SELECTOR = 'code.mdw-opaque-source[contenteditable="false"], a[contenteditable="false"][data-mdw-opaque-kind], a[contenteditable="false"][data-mdw-reference-label]';
const isEmptyText = value => /^[\s\u200b\u2060\ufeff]*$/.test(value || '');
const isZeroWidthText = value => /^[\u200b\u2060\ufeff]*$/.test(value || '');

/**
 * Keyboard, pointer, and deletion navigation around read-only preserved source
 * blocks (raw HTML, reference definitions, unsupported callouts/quotes) and
 * inline preserved source tokens (raw HTML tags, reference links).
 */
export class OpaqueSourceManager {
    constructor(editor, options = {}) {
        this.editor = editor;
        this.beforeChange = options.beforeChange || (() => {});
        this.onChange = options.onChange || (() => {});
        this.moveToBlockGap = options.moveToBlockGap || (() => false);
        this.placeBesideBlock = options.placeBesideBlock || null;
        this.keepSelected = options.keepSelected || (() => {});
        this.removeSelected = options.removeSelected || (() => false);
        this.getCaretRect = options.getCaretRect || (range => range.getBoundingClientRect?.());
        this.isMac = !!options.isMac;
        this.initialized = false;
        this.composing = false;
    }

    get document() { return this.editor.ownerDocument; }
    get window() { return this.document.defaultView; }

    getRange() {
        const selection = this.window?.getSelection?.();
        return selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
    }

    isEditable() {
        return this.editor.getAttribute('contenteditable') !== 'false';
    }

    getOpaqueBlock(node) {
        const element = node?.nodeType === 1 ? node : node?.parentElement;
        const block = element?.closest?.(OPAQUE_BLOCK_SELECTOR);
        return block && this.editor.contains(block) ? block : null;
    }

    getOpaqueInline(node) {
        const element = node?.nodeType === 1 ? node : node?.parentElement;
        const inline = element?.closest?.(OPAQUE_INLINE_SELECTOR);
        if (!inline || !this.editor.contains(inline) || inline.closest(OPAQUE_BLOCK_SELECTOR)) {
            return null;
        }
        return inline;
    }

    setup() {
        if (this.initialized) return;
        this.initialized = true;
        this.editor.addEventListener('compositionstart', () => { this.composing = true; });
        this.editor.addEventListener('compositionend', () => { this.composing = false; });
        this.editor.addEventListener('click', event => {
            if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) {
                return;
            }
            const selection = this.window?.getSelection?.();
            // Preserve non-collapsed drag selections inside read-only blocks so
            // users can still copy text snippets from raw HTML source.
            if (selection && !selection.isCollapsed) {
                this.syncSelection();
                return;
            }
            const block = this.getOpaqueBlock(event.target);
            if (block) {
                event.preventDefault();
                event.stopImmediatePropagation();
                this.selectBlock(block);
                return;
            }
            const inline = this.getOpaqueInline(event.target);
            if (inline) {
                event.preventDefault();
                event.stopImmediatePropagation();
                this.selectInline(inline);
            }
        }, true);
        this.document.addEventListener('selectionchange', () => {
            this.syncSelection();
        });
        this.editor.addEventListener('focusout', () => this.clearInlineSelection());
    }

    clearInlineSelection() {
        for (const inline of Array.from(this.editor.querySelectorAll('.md-opaque-selected'))) {
            inline.classList.remove('md-opaque-selected');
            if (inline.getAttribute('class') === '') inline.removeAttribute('class');
        }
    }

    syncSelection() {
        const range = this.getRange();
        const selectedBlock = this.getSelectedBlock(range);
        for (const block of Array.from(this.editor.querySelectorAll(OPAQUE_BLOCK_SELECTOR))) {
            const index = Array.from(block.parentNode.childNodes).indexOf(block);
            const covered = !range?.collapsed && typeof range?.isPointInRange === 'function' &&
                this.editor.contains(range.startContainer) && this.editor.contains(range.endContainer) &&
                range.isPointInRange(block.parentNode, index) && range.isPointInRange(block.parentNode, index + 1);
            const active = block === selectedBlock || !!covered;
            if (active && !block.classList.contains('md-block-whole-selected')) {
                block.classList.add('md-block-whole-selected');
            } else if (!active && block.classList.contains('md-block-whole-selected')) {
                block.classList.remove('md-block-whole-selected');
                if (block.getAttribute('class') === '') block.removeAttribute('class');
            }
        }
        const selectedInline = this.getSelectedInline(range);
        for (const inline of Array.from(this.editor.querySelectorAll(`${OPAQUE_INLINE_SELECTOR}, .md-opaque-selected`))) {
            const active = inline === selectedInline;
            if (active && !inline.classList.contains('md-opaque-selected')) {
                inline.classList.add('md-opaque-selected');
            } else if (!active && inline.classList.contains('md-opaque-selected')) {
                inline.classList.remove('md-opaque-selected');
                if (inline.getAttribute('class') === '') inline.removeAttribute('class');
            }
        }
    }

    getSelectedBlock(range = this.getRange()) {
        if (!range || range.collapsed || !this.editor.contains(range.startContainer) ||
            !this.editor.contains(range.endContainer)) return null;
        if (range.startContainer === range.endContainer && range.startContainer.nodeType === 1) {
            const nodes = Array.from(range.startContainer.childNodes).slice(range.startOffset, range.endOffset)
                .filter(node => node.nodeType !== 3 || !isEmptyText(node.textContent));
            if (nodes.length === 1 && nodes[0].nodeType === 1 && nodes[0].matches(OPAQUE_BLOCK_SELECTOR)) {
                return nodes[0];
            }
        }
        return null;
    }

    getSelectedInline(range = this.getRange()) {
        if (!range || range.collapsed || !this.editor.contains(range.startContainer) ||
            !this.editor.contains(range.endContainer)) return null;
        const startInline = this.getOpaqueInline(range.startContainer);
        if (startInline && startInline === this.getOpaqueInline(range.endContainer)) {
            return startInline;
        }
        if (range.startContainer === range.endContainer && range.startContainer.nodeType === 1) {
            const nodes = Array.from(range.startContainer.childNodes).slice(range.startOffset, range.endOffset)
                .filter(node => node.nodeType !== 3 || !isZeroWidthText(node.textContent));
            if (nodes.length === 1 && nodes[0].nodeType === 1 && nodes[0].matches(OPAQUE_INLINE_SELECTOR)) {
                return nodes[0];
            }
        }
        const start = { startContainer: range.startContainer, startOffset: range.startOffset, collapsed: true };
        const end = { startContainer: range.endContainer, startOffset: range.endOffset, collapsed: true };
        const inline = this.getAdjacentInline(start, 'forward');
        return inline && this.getAdjacentInline(end, 'backward') === inline ? inline : null;
    }

    selectBlock(block) {
        const selection = this.window?.getSelection?.();
        if (!selection || !block || !this.editor.contains(block)) return false;
        this.editor.focus?.({ preventScroll: true });
        const range = this.document.createRange();
        range.selectNode(block);
        selection.removeAllRanges();
        selection.addRange(range);
        this.keepSelected(block);
        this.syncSelection();
        return true;
    }

    selectInline(inline) {
        const selection = this.window?.getSelection?.();
        if (!selection || !inline || !this.editor.contains(inline)) return false;
        this.editor.focus?.({ preventScroll: true });
        const range = this.document.createRange();
        range.selectNode(inline);
        selection.removeAllRanges();
        selection.addRange(range);
        this.syncSelection();
        return true;
    }

    setCaretAtInlineEdge(range, inline, atStart) {
        const sibling = atStart ? inline.previousSibling : inline.nextSibling;
        if (sibling?.nodeType === 3 && sibling.textContent.length > 0) {
            range.setStart(sibling, atStart ? sibling.textContent.length : 0);
        } else if (atStart) {
            range.setStartBefore(inline);
        } else {
            range.setStartAfter(inline);
        }
        range.collapse(true);
    }

    placeCaretBesideInline(inline, atStart) {
        const selection = this.window?.getSelection?.();
        if (!selection || !inline || !this.editor.contains(inline)) return false;
        this.editor.focus?.({ preventScroll: true });
        const caret = this.document.createRange();
        this.setCaretAtInlineEdge(caret, inline, atStart);
        selection.removeAllRanges();
        selection.addRange(caret);
        this.syncSelection();
        return true;
    }

    getAdjacentInline(range, direction) {
        if (!range || !range.collapsed || !this.editor.contains(range.startContainer)) return null;
        const backward = direction === 'backward';
        const isBoundary = node => node === this.editor ||
            /^(?:P|DIV|LI|H[1-6]|TD|TH|BLOCKQUOTE|PRE|CODE)$/.test(node.tagName || '');
        const sibling = node => backward ? node.previousSibling : node.nextSibling;
        let container = range.startContainer;
        let candidate;
        if (container.nodeType === 3) {
            const remaining = backward ? container.textContent.slice(0, range.startOffset)
                : container.textContent.slice(range.startOffset);
            if (!isZeroWidthText(remaining)) return null;
            candidate = sibling(container);
        } else {
            candidate = container.childNodes[range.startOffset + (backward ? -1 : 0)];
        }
        while (container && this.editor.contains(container)) {
            if (!candidate) {
                if (isBoundary(container)) return null;
                candidate = sibling(container);
                container = container.parentNode;
                continue;
            }
            if (candidate.nodeType === 3) {
                if (!isZeroWidthText(candidate.textContent)) return null;
                candidate = sibling(candidate);
                continue;
            }
            if (candidate.nodeType !== 1) return null;
            if (candidate.matches(OPAQUE_INLINE_SELECTOR)) return candidate;
            if (isBoundary(candidate) || /^(?:BR|IMG|INPUT|HR)$/.test(candidate.tagName) ||
                candidate.getAttribute('contenteditable') === 'false') return null;
            if (candidate.firstChild) {
                container = candidate;
                candidate = backward ? candidate.lastChild : candidate.firstChild;
            } else {
                candidate = sibling(candidate);
            }
        }
        return null;
    }

    getAdjacentBlock(range, direction) {
        if (!range?.collapsed || !this.editor.contains(range.startContainer)) return null;
        const inside = this.getOpaqueBlock(range.startContainer);
        if (inside) return inside;
        const element = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
        // Let regular code blocks open their boundary gap rather than skipping
        // straight onto a neighboring read-only block.
        if (element?.closest('pre, td, th')) return null;
        const backward = direction === 'backward';
        let container = range.startContainer;
        let candidate;
        if (container.nodeType === 3) {
            const remainder = backward ? container.textContent.slice(0, range.startOffset)
                : container.textContent.slice(range.startOffset);
            if (remainder.replace(/[\u200b\u2060\ufeff]/g, '') !== '') return null;
            candidate = backward ? container.previousSibling : container.nextSibling;
        } else {
            candidate = container.childNodes[range.startOffset + (backward ? -1 : 0)];
        }
        while (container && this.editor.contains(container)) {
            if (!candidate) {
                if (container === this.editor || /^(?:TD|TH|PRE|CODE)$/.test(container.tagName || '')) return null;
                candidate = backward ? container.previousSibling : container.nextSibling;
                container = container.parentNode;
                continue;
            }
            if ((candidate.nodeType === 3 && isEmptyText(candidate.textContent)) ||
                (candidate.nodeType === 1 && (candidate.tagName === 'BR' ||
                    candidate.getAttribute('data-exclude-from-markdown') === 'true' ||
                    candidate.classList?.contains('md-table-insert-line')))) {
                candidate = backward ? candidate.previousSibling : candidate.nextSibling;
                continue;
            }
            return candidate.nodeType === 1 && candidate.matches(OPAQUE_BLOCK_SELECTOR) ? candidate : null;
        }
        return null;
    }

    getNavigationCaretRect(range) {
        const direct = range.getBoundingClientRect?.();
        if (direct?.height > 0) return direct;
        const probe = range.cloneRange();
        const measure = (node, atEnd) => {
            if (node.nodeType === 3) {
                const length = node.textContent.length;
                if (!length) return null;
                probe.setStart(node, atEnd ? length - 1 : 0);
                probe.setEnd(node, atEnd ? length : 1);
                const rect = probe.getBoundingClientRect?.();
                return rect?.height > 0 ? rect : null;
            }
            if (node.nodeType !== 1 || node.getAttribute('data-exclude-from-markdown') === 'true') return null;
            if (node.tagName === 'BR' || node.getAttribute('contenteditable') === 'false' || node.tagName === 'IMG') {
                const rect = node.getBoundingClientRect?.();
                return rect?.height > 0 ? rect : null;
            }
            const children = Array.from(node.childNodes);
            if (atEnd) children.reverse();
            for (const child of children) {
                const rect = measure(child, atEnd);
                if (rect) return rect;
            }
            return null;
        };
        const container = range.startContainer;
        if (container.nodeType === 3) return this.getCaretRect(range);
        for (let index = range.startOffset; index < container.childNodes.length; index++) {
            const rect = measure(container.childNodes[index], false);
            if (rect) return rect;
        }
        for (let index = range.startOffset - 1; index >= 0; index--) {
            const rect = measure(container.childNodes[index], true);
            if (rect) return rect;
        }
        return null;
    }

    getVerticalAdjacentBlock(range, direction, onInteriorLine = null) {
        if (!range?.collapsed || !this.editor.contains(range.startContainer)) return null;
        const element = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
        if (element?.closest('td, th, pre, [contenteditable="false"]')) return null;
        if (range.startContainer === this.editor) return this.getAdjacentBlock(range, direction);
        const backward = direction === 'backward';
        let block = element?.closest('p, h1, h2, h3, h4, h5, h6, li, div, blockquote');
        if (block === this.editor) block = range.startContainer;
        if (!block) return null;
        let boundary = block;
        let adjacent = null;
        while (boundary && boundary !== this.editor) {
            let sibling = backward ? boundary.previousSibling : boundary.nextSibling;
            while (sibling && ((sibling.nodeType === 3 && isEmptyText(sibling.textContent)) ||
                (sibling.nodeType === 1 && (sibling.getAttribute('data-exclude-from-markdown') === 'true' ||
                    sibling.classList?.contains('md-table-insert-line'))))) {
                sibling = backward ? sibling.previousSibling : sibling.nextSibling;
            }
            if (sibling) {
                if (sibling.nodeType === 1 && sibling.matches(OPAQUE_BLOCK_SELECTOR)) adjacent = sibling;
                break;
            }
            boundary = boundary.parentNode;
        }
        if (!adjacent) return null;

        const contents = range.cloneRange();
        contents.selectNodeContents(block);
        const rects = Array.from(contents.getClientRects?.() || []).filter(rect => rect.height > 0);
        const caretRect = this.getNavigationCaretRect(range);
        if (caretRect?.height && rects.length) {
            const top = caretRect.top;
            const bottom = caretRect.bottom ?? top + caretRect.height;
            const otherLine = rects.some(rect => backward
                ? (rect.bottom ?? rect.top + rect.height) < top - 1
                : rect.top > bottom + 1);
            if (otherLine) {
                onInteriorLine?.(block, adjacent);
                return null;
            }
            return adjacent;
        }
        // Without layout geometry (e.g. unit tests or offscreen blocks), only
        // stop for explicit internal line breaks.
        const breaks = block.nodeType === 1 && block.querySelector('br');
        if (breaks && !isEmptyText(block.textContent)) {
            return this.getAdjacentBlock(range, direction) === adjacent ? adjacent : null;
        }
        return adjacent;
    }

    moveWithinNeighboringBlock(block, opaqueBlock, direction) {
        const selection = this.window?.getSelection?.();
        if (typeof selection?.modify !== 'function') return false;
        selection.modify('move', direction, 'line');
        const after = this.getRange();
        if (after?.collapsed && (after.startContainer === block || block.contains(after.startContainer))) {
            return true;
        }
        return this.selectBlock(opaqueBlock);
    }

    /** Enters the block from the one beside it. */
    enter(block) {
        return !!block?.matches(OPAQUE_BLOCK_SELECTOR) && this.selectBlock(block);
    }

    exitBlock(block, direction) {
        const selection = this.window?.getSelection?.();
        if (!selection || !block || !this.editor.contains(block)) return false;
        const before = direction === 'up' || direction === 'backward';
        const gapDirection = before ? 'up' : 'down';
        if (this.moveToBlockGap(block, gapDirection, selection, true)) {
            this.syncSelection();
            return true;
        }
        if (this.placeBesideBlock && this.placeBesideBlock(block, direction, selection)) {
            this.syncSelection();
            return true;
        }
        this.editor.focus?.({ preventScroll: true });
        const range = this.document.createRange();
        let sibling = before ? block.previousSibling : block.nextSibling;
        while (sibling && ((sibling.nodeType === 3 && isEmptyText(sibling.textContent)) ||
            (sibling.nodeType === 1 && (sibling.getAttribute('data-exclude-from-markdown') === 'true' ||
                sibling.classList?.contains('md-table-insert-line'))))) {
            sibling = before ? sibling.previousSibling : sibling.nextSibling;
        }
        if (sibling && sibling.nodeType === 1 && sibling.getAttribute('contenteditable') !== 'false') {
            range.selectNodeContents(sibling);
            range.collapse(!before);
        } else if (sibling && sibling.nodeType === 3) {
            range.setStart(sibling, before ? sibling.textContent.length : 0);
            range.collapse(true);
        } else {
            if (before) range.setStartBefore(block);
            else range.setStartAfter(block);
            range.collapse(true);
        }
        selection.removeAllRanges();
        selection.addRange(range);
        this.syncSelection();
        return true;
    }

    moveAcross(selection, direction) {
        if (!selection?.rangeCount) return false;
        const range = selection.getRangeAt(0);
        if (!this.editor.contains(range.startContainer)) return false;

        const selectedBlock = this.getSelectedBlock(range);
        if (selectedBlock) return this.exitBlock(selectedBlock, direction);
        if (range.collapsed) {
            const insideBlock = this.getOpaqueBlock(range.startContainer);
            if (insideBlock) return this.exitBlock(insideBlock, direction);
        }

        const selectedInline = this.getSelectedInline(range);
        if (selectedInline) return this.placeCaretBesideInline(selectedInline, direction === 'backward');
        if (range.collapsed) {
            const insideInline = this.getOpaqueInline(range.startContainer);
            if (insideInline) return this.placeCaretBesideInline(insideInline, direction === 'backward');
        }

        const adjacentInline = this.getAdjacentInline(range, direction);
        if (adjacentInline) return this.selectInline(adjacentInline);

        const adjacentBlock = this.getAdjacentBlock(range, direction);
        if (adjacentBlock) return this.selectBlock(adjacentBlock);

        return false;
    }

    normalizeCaret() {
        const range = this.getRange();
        if (!range?.collapsed || !this.editor.contains(range.startContainer)) return false;
        const inline = this.getOpaqueInline(range.startContainer);
        if (inline) {
            return this.placeCaretBesideInline(inline, range.startOffset === 0);
        }
        const block = this.getOpaqueBlock(range.startContainer);
        if (block) {
            return this.selectBlock(block);
        }
        return false;
    }

    insertParagraphAfter(block) {
        if (!block || !this.editor.contains(block)) return false;
        let paragraph = block.nextElementSibling;
        while (paragraph && (paragraph.getAttribute('data-exclude-from-markdown') === 'true' ||
            paragraph.classList?.contains('md-table-insert-line'))) {
            paragraph = paragraph.nextElementSibling;
        }
        let changed = false;
        if (!paragraph || paragraph.tagName !== 'P' || paragraph.getAttribute('contenteditable') === 'false' ||
            paragraph.getAttribute('data-mdw-code-gap') === 'true') {
            this.beforeChange();
            if (paragraph?.getAttribute('data-mdw-code-gap') === 'true') {
                paragraph.removeAttribute('data-mdw-code-gap');
                paragraph.innerHTML = '<br>';
            } else {
                paragraph = this.document.createElement('p');
                paragraph.appendChild(this.document.createElement('br'));
                block.parentNode.insertBefore(paragraph, block.nextSibling);
            }
            changed = true;
        }
        const selection = this.window?.getSelection?.();
        if (selection) {
            this.editor.focus?.({ preventScroll: true });
            const range = this.document.createRange();
            range.setStart(paragraph, 0);
            range.collapse(true);
            selection.removeAllRanges();
            selection.addRange(range);
        }
        this.syncSelection();
        if (changed) this.onChange();
        return true;
    }

    removeBlock(block) {
        if (!block || !this.editor.contains(block)) return false;
        this.beforeChange();
        if (this.removeSelected(block, this.window?.getSelection?.())) {
            this.syncSelection();
            this.onChange();
            return true;
        }
        const container = block.parentElement || this.editor;
        const prev = block.previousElementSibling;
        const next = block.nextElementSibling;
        const range = this.document.createRange();
        range.setStartBefore(block);
        range.collapse(true);
        block.remove();
        const hasEditableSibling = node => node && node.nodeType === 1 &&
            node.getAttribute('data-exclude-from-markdown') !== 'true' &&
            !node.classList?.contains('md-table-insert-line') &&
            node.getAttribute('contenteditable') !== 'false';
        const remainingEditable = Array.from(container.children).some(hasEditableSibling);
        if (!remainingEditable && !Array.from(container.childNodes).some(n =>
            n.nodeType === 1 && n.getAttribute('data-exclude-from-markdown') !== 'true' &&
            !n.classList?.contains('md-table-insert-line'))) {
            const paragraph = this.document.createElement('p');
            paragraph.appendChild(this.document.createElement('br'));
            container.appendChild(paragraph);
            range.setStart(paragraph, 0);
            range.collapse(true);
        } else if (hasEditableSibling(prev)) {
            range.selectNodeContents(prev);
            range.collapse(false);
        } else if (hasEditableSibling(next)) {
            range.selectNodeContents(next);
            range.collapse(true);
        }
        const selection = this.window?.getSelection?.();
        if (selection) {
            selection.removeAllRanges();
            selection.addRange(range);
        }
        this.syncSelection();
        this.onChange();
        return true;
    }

    removeInline(inline) {
        if (!inline || !this.editor.contains(inline)) return false;
        const block = inline.parentElement;
        this.beforeChange();
        const caret = this.document.createRange();
        this.setCaretAtInlineEdge(caret, inline, true);
        inline.remove();
        if (block && block !== this.editor && this.editor.contains(block) &&
            block.textContent.replace(/[\u200b\u2060\ufeff]/g, '') === '' && !block.firstElementChild) {
            block.appendChild(this.document.createElement('br'));
            caret.setStart(block, 0);
            caret.collapse(true);
        }
        const selection = this.window?.getSelection?.();
        if (selection) {
            selection.removeAllRanges();
            selection.addRange(caret);
        }
        this.syncSelection();
        this.onChange();
        return true;
    }

    handleKeyDown(event) {
        if (event.defaultPrevented || event.isComposing || this.composing || event.keyCode === 229 ||
            event.metaKey || event.altKey || !this.isEditable()) return false;
        const key = String(event.key || '').toLowerCase();
        const control = event.ctrlKey && this.isMac;
        const selection = this.window?.getSelection?.();
        const range = this.getRange();
        const selectedBlock = this.getSelectedBlock(range);
        const insideBlock = !selectedBlock && range?.collapsed ? this.getOpaqueBlock(range.startContainer) : null;
        const activeBlock = selectedBlock || insideBlock;
        const selectedInline = !activeBlock ? this.getSelectedInline(range) : null;

        const horizontalDirection = !event.shiftKey && ((!event.ctrlKey && event.key === 'ArrowLeft') || (control && key === 'b'))
            ? 'backward' : !event.shiftKey && ((!event.ctrlKey && event.key === 'ArrowRight') || (control && key === 'f'))
                ? 'forward' : null;
        const verticalDirection = !event.shiftKey && ((!event.ctrlKey && event.key === 'ArrowUp') || (control && key === 'p'))
            ? 'up' : !event.shiftKey && ((!event.ctrlKey && event.key === 'ArrowDown') || (control && key === 'n'))
                ? 'down' : null;

        let handled = false;
        if (horizontalDirection) {
            handled = this.moveAcross(selection, horizontalDirection);
        } else if (verticalDirection) {
            if (activeBlock) {
                handled = this.exitBlock(activeBlock, verticalDirection);
            } else if (selectedInline) {
                this.placeCaretBesideInline(selectedInline, verticalDirection === 'up');
                return false;
            } else {
                const adjacentDirection = verticalDirection === 'up' ? 'backward' : 'forward';
                const adjacent = this.getVerticalAdjacentBlock(range, adjacentDirection, (block, opaqueBlock) => {
                    handled = this.moveWithinNeighboringBlock(block, opaqueBlock, adjacentDirection);
                });
                if (adjacent) handled = this.selectBlock(adjacent);
            }
        } else if (activeBlock && event.key === 'Enter' && !event.ctrlKey && !event.shiftKey) {
            handled = this.insertParagraphAfter(activeBlock);
        } else if (!event.ctrlKey || (control && key === 'h')) {
            const deletion = event.key === 'Backspace' || (control && key === 'h') ? 'backward'
                : event.key === 'Delete' ? 'forward' : null;
            if (deletion) {
                if (activeBlock) {
                    handled = this.removeBlock(activeBlock);
                } else if (selectedInline) {
                    handled = this.removeInline(selectedInline);
                } else {
                    const adjacentInline = this.getAdjacentInline(range, deletion);
                    if (adjacentInline) {
                        handled = this.removeInline(adjacentInline);
                    } else {
                        const adjacentBlock = this.getAdjacentBlock(range, deletion);
                        if (adjacentBlock) handled = this.selectBlock(adjacentBlock);
                    }
                }
            }
        }

        if (handled) {
            event.preventDefault();
            event.stopPropagation();
        }
        return handled;
    }

    handleBeforeInput(event) {
        if (event.defaultPrevented || event.isComposing || this.composing || !this.isEditable()) return false;
        const range = this.getRange();
        const selectedBlock = this.getSelectedBlock(range);
        const insideBlock = !selectedBlock && range?.collapsed ? this.getOpaqueBlock(range.startContainer) : null;
        const activeBlock = selectedBlock || insideBlock;
        const selectedInline = !activeBlock ? this.getSelectedInline(range) : null;

        if (event.inputType?.startsWith('delete')) {
            if (activeBlock) {
                event.preventDefault();
                event.stopPropagation();
                return this.removeBlock(activeBlock);
            }
            if (selectedInline) {
                event.preventDefault();
                event.stopPropagation();
                return this.removeInline(selectedInline);
            }
            const direction = /Backward$/.test(event.inputType)
                ? 'backward'
                : (/Forward$/.test(event.inputType) ? 'forward' : null);
            if (!direction) return false;
            const adjacentInline = this.getAdjacentInline(range, direction);
            if (adjacentInline) {
                event.preventDefault();
                event.stopPropagation();
                return this.removeInline(adjacentInline);
            }
            const adjacentBlock = this.getAdjacentBlock(range, direction);
            if (adjacentBlock) {
                event.preventDefault();
                event.stopPropagation();
                return this.selectBlock(adjacentBlock);
            }
        }
        return false;
    }
}
