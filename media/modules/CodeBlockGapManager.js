// @ts-nocheck
// Empty block boundary paragraphs are caret positions, not document edits.
export class CodeBlockGapManager {
    constructor(editor) {
        this.editor = editor;
    }

    isBoundaryBlock(node) {
        return node?.nodeType === Node.ELEMENT_NODE && (
            (node.tagName === 'PRE' && !!node.querySelector('code')) ||
            node.getAttribute('data-mdw-callout') === 'true' ||
            node.getAttribute('data-mdw-toc') === 'true'
        );
    }

    isFrontMatterBlock(node) {
        return !!(node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'PRE' && (
            node.hasAttribute('data-mdw-front-matter') ||
            node.getAttribute('data-mdw-opaque-kind') === 'front-matter'
        ));
    }

    isEmpty(paragraph) {
        return (paragraph.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '') === '' &&
            !paragraph.querySelector('img,hr,table,pre,ul,ol,input,blockquote,[data-mdw-math],[data-mdw-footnote-ref],[data-mdw-opaque-source]');
    }

    isEditorUi(node) {
        return node.nodeType === Node.ELEMENT_NODE && (
            node.getAttribute('data-exclude-from-markdown') === 'true' ||
            node.getAttribute('aria-hidden') === 'true' ||
            node.classList.contains('md-table-insert-line')
        );
    }

    adjacentNode(node, direction) {
        let sibling = direction === 'up' ? node.previousSibling : node.nextSibling;
        while (sibling) {
            if (sibling.nodeType === Node.TEXT_NODE) {
                if ((sibling.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') !== '') {
                    return sibling;
                }
            } else if (sibling.nodeType === Node.ELEMENT_NODE && !this.isEditorUi(sibling)) {
                return sibling;
            }
            sibling = direction === 'up' ? sibling.previousSibling : sibling.nextSibling;
        }
        return null;
    }

    isFootnoteBoundary(anchor, adjacent, direction) {
        // Top-level footnotes follow the body, so a last body block still
        // needs an input position before them. Do not split two note bodies.
        return direction === 'down' && anchor.parentElement === this.editor &&
            !anchor.hasAttribute('data-mdw-footnote-definition') &&
            adjacent?.nodeType === Node.ELEMENT_NODE &&
            adjacent.hasAttribute('data-mdw-footnote-definition');
    }

    moveUpFromFootnote(selection, isFirstLine) {
        if (!selection?.isCollapsed || !selection.rangeCount) return false;
        const range = selection.getRangeAt(0);
        const element = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer : range.startContainer.parentElement;
        const content = element?.closest('.mdw-footnote-content');
        const definition = content?.parentElement;
        if (!definition?.hasAttribute('data-mdw-footnote-definition') ||
            definition.parentElement !== this.editor ||
            element.closest('pre, table, [contenteditable="false"], [data-exclude-from-markdown="true"]')) return false;

        const previous = this.adjacentNode(definition, 'up');
        if (previous?.nodeType !== Node.ELEMENT_NODE ||
            previous.hasAttribute('data-mdw-footnote-definition')) return false;
        if (previous.getAttribute('data-mdw-code-gap') === 'true' && this.isEmpty(previous)) {
            return isFirstLine(range, content) && this.placeCaret(previous, selection);
        }

        const blocks = previous.querySelectorAll('pre, [data-mdw-callout="true"]');
        const last = blocks[blocks.length - 1];
        // A callout remains the boundary even when its body contains code.
        const block = this.isBoundaryBlock(previous) ? previous : last?.closest('[data-mdw-callout="true"]') || last;
        if (!this.isBoundaryBlock(block) || block.closest('[data-mdw-footnote-definition]')) return false;
        // A block nested in a quote/list must be the final body content.
        // Otherwise Up should visit the text that follows it.
        let anchor = block;
        while (anchor !== previous) {
            if (this.adjacentNode(anchor, 'down')) return false;
            anchor = anchor.parentElement;
        }
        return isFirstLine(range, content) && this.moveToGap(block, 'down', selection);
    }

    moveToGap(block, direction, selection, allowLabelSelection = false) {
        if (!this.isBoundaryBlock(block) || !this.editor.contains(block) ||
            !selection || (!selection.isCollapsed && !allowLabelSelection)) {
            return false;
        }
        // Front matter is only valid at the very start of the document.
        if (direction === 'up' && this.isFrontMatterBlock(block)) {
            return false;
        }
        if (!selection.isCollapsed) this.getGapAfter(block)?.remove();
        const adjacent = this.adjacentNode(block, direction);
        if (adjacent && adjacent.nodeType === Node.ELEMENT_NODE &&
            adjacent.getAttribute('data-mdw-code-gap') === 'true' && this.isEmpty(adjacent)) {
            return this.placeCaret(adjacent, selection);
        }

        let anchor = block;
        if (adjacent) {
            // Existing empty paragraphs are already valid input positions. Only
            // adjacent blocks, read-only content or footnotes need a new boundary paragraph.
            const isReadOnly = adjacent.nodeType === Node.ELEMENT_NODE &&
                adjacent.getAttribute('contenteditable') === 'false';
            if (!this.isBoundaryBlock(adjacent) && !isReadOnly && !this.isFootnoteBoundary(anchor, adjacent, direction)) return false;
        } else {
            // A nested container boundary is not a document boundary if content
            // follows/precedes that container anywhere on the way to the editor.
            while (anchor.parentElement && anchor.parentElement !== this.editor) {
                anchor = anchor.parentElement;
                const containerAdjacent = this.adjacentNode(anchor, direction);
                if (containerAdjacent && !this.isFootnoteBoundary(anchor, containerAdjacent, direction)) return false;
            }
            if (anchor.parentElement !== this.editor) return false;
        }

        const paragraph = this.createGap();
        anchor.parentElement.insertBefore(paragraph, direction === 'up' ? anchor : anchor.nextSibling);
        return this.placeCaret(paragraph, selection);
    }

    createGap() {
        const paragraph = document.createElement('p');
        paragraph.setAttribute('data-mdw-code-gap', 'true');
        paragraph.textContent = '\u200B';
        paragraph.firstChild.mdwCaretAnchor = { character: '\u200B', text: '\u200B', offset: 0 };
        return paragraph;
    }

    /**
     * Chromium drops the selection of a read-only block that has no text beside
     * it, and at the next input puts the caret at the start of the document. An
     * empty line, which the styles hide while the block is selected, prevents it.
     */
    keepSelected(block) {
        const isText = node => !!node && (node.nodeType === Node.TEXT_NODE ||
            (/^(?:P|H[1-6]|UL|OL|BLOCKQUOTE)$/.test(node.tagName) && node.getAttribute('contenteditable') !== 'false'));
        const previous = this.adjacentNode(block, 'up');
        // The empty line above is removed when the caret has left it.
        const isAfterText = isText(previous) && previous.getAttribute?.('data-mdw-code-gap') !== 'true';
        if (isAfterText || isText(this.adjacentNode(block, 'down'))) return;
        block.parentElement.insertBefore(this.createGap(), block.nextSibling);
    }

    getGapAfter(block) {
        const next = this.adjacentNode(block, 'down');
        return next?.nodeType === Node.ELEMENT_NODE && next.getAttribute('data-mdw-code-gap') === 'true' &&
            this.isEmpty(next) ? next : null;
    }

    /** Deletes a block that has no text beside it, and leaves the caret in the empty line that kept it selected. */
    removeSelected(block, selection) {
        const paragraph = this.getGapAfter(block);
        if (!paragraph || !selection) return false;
        block.remove();
        if (!this.adjacentNode(paragraph, 'up') && !this.adjacentNode(paragraph, 'down')) {
            paragraph.removeAttribute('data-mdw-code-gap');
            paragraph.innerHTML = '<br>';
        }
        return this.placeCaret(paragraph, selection);
    }

    placeCaret(paragraph, selection) {
        const range = document.createRange();
        const firstChild = paragraph.firstChild;
        if (firstChild && firstChild.nodeType === 3) {
            range.setStart(firstChild, Math.min(1, firstChild.textContent?.length ?? 0));
        } else {
            range.setStart(paragraph, 0);
        }
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        if (typeof this.editor.focus === 'function') this.editor.focus();
        return true;
    }

    commitAtSelection(selection, beforeCommit = null) {
        if (!selection || !selection.rangeCount) return;
        const range = selection.getRangeAt(0);
        this.editor.querySelectorAll('[data-mdw-code-gap="true"]').forEach(paragraph => {
            if (paragraph.contains(range.startContainer)) {
                if (beforeCommit) beforeCommit();
                paragraph.removeAttribute('data-mdw-code-gap');
            }
        });
    }

    reconcile(selection, composing = false) {
        if (composing) return;
        const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
        const selected = range && range.startContainer === range.endContainer &&
            range.endOffset === range.startOffset + 1 ? range.startContainer.childNodes[range.startOffset] : null;
        this.editor.querySelectorAll('[data-mdw-code-gap="true"]').forEach(paragraph => {
            if (!this.isEmpty(paragraph)) {
                paragraph.removeAttribute('data-mdw-code-gap');
                return;
            }
            const containsCaret = range && (
                paragraph.contains(range.startContainer) || paragraph.contains(range.endContainer)
            );
            const followsSelectedBlock = selected?.getAttribute?.('contenteditable') === 'false' &&
                this.adjacentNode(paragraph, 'up') === selected;
            if (!containsCaret && !followsSelectedBlock) paragraph.remove();
        });
    }
}
