// @ts-nocheck
/**
 * DOM操作ユーティリティモジュール
 * DOM要素の検索、操作、テキストノード処理などの共通機能を提供
 */

export class DOMUtils {
    constructor(editor) {
        this.editor = editor;
        this.pendingCaretAnchorInputs = new Map();
    }

    getQuoteDepth(node) {
        let depth = 0;
        for (let element = node?.nodeType === 1 ? node : node?.parentElement;
            element && element !== this.editor; element = element.parentElement) {
            if (element.tagName === 'BLOCKQUOTE') depth++;
        }
        return depth;
    }

    canInsertQuote(range) {
        if (!range || this.getQuoteDepth(range.startContainer) >= 1 ||
            this.getQuoteDepth(range.endContainer) >= 1) return false;
        if (!range.collapsed) {
            for (const quote of Array.from(this.editor.querySelectorAll('blockquote'))) {
                if (this.getQuoteDepth(quote) >= 1 && range.intersectsNode(quote)) return false;
            }
        }
        return true;
    }

    /** Allow consolidating a multi-block selection into one quote unless inside a single quote. */
    canConsolidateSelectionInQuote(range) {
        if (!range || range.collapsed) return false;
        const startRoot = this.getEditingRoot(range.startContainer);
        const endRoot = this.getEditingRoot(range.endContainer);
        if (!startRoot || startRoot !== endRoot || this.getQuoteDepth(startRoot) >= 1) return false;
        const elementOf = node => node?.nodeType === 1 ? node : node?.parentElement;
        const startEl = elementOf(range.startContainer);
        const endEl = elementOf(range.endContainer);
        if (!startEl || !endEl) return false;
        if (startEl.closest('li, td, th, pre, [contenteditable="false"]') ||
            endEl.closest('li, td, th, pre, [contenteditable="false"]')) return false;
        const startQuote = startEl.closest('blockquote');
        const endQuote = endEl.closest('blockquote');
        if (startQuote && startQuote === endQuote) return false;
        return true;
    }

    _isExcludedQuoteChrome(node) {
        return node?.nodeType === 1 && (
            node.getAttribute?.('data-exclude-from-markdown') === 'true' ||
            node.getAttribute?.('aria-hidden') === 'true' ||
            node.classList?.contains('md-table-insert-line')
        );
    }

    getAdjacentElementSibling(node, forward = true) {
        let cursor = forward ? node?.nextSibling : node?.previousSibling;
        while (cursor) {
            if (cursor.nodeType === 3) {
                if ((cursor.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '').trim() !== '') {
                    return null;
                }
                cursor = forward ? cursor.nextSibling : cursor.previousSibling;
                continue;
            }
            if (this._isExcludedQuoteChrome(cursor)) {
                cursor = forward ? cursor.nextSibling : cursor.previousSibling;
                continue;
            }
            return cursor.nodeType === 1 ? cursor : null;
        }
        return null;
    }

    getAdjacentBlockquote(node, forward = true) {
        const sibling = this.getAdjacentElementSibling(node, forward);
        return sibling?.tagName === 'BLOCKQUOTE' ? sibling : null;
    }

    _removeIgnorableSiblingsBetween(left, right) {
        let cursor = left?.nextSibling;
        while (cursor && cursor !== right) {
            const next = cursor.nextSibling;
            if (cursor.nodeType === 3 &&
                (cursor.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '').trim() === '') {
                cursor.remove();
            }
            cursor = next;
        }
    }

    /** Merge immediately adjacent BLOCKQUOTE siblings while preserving any active selection. */
    mergeAdjacentBlockquotes(blockquote, selection = null) {
        if (!blockquote || blockquote.tagName !== 'BLOCKQUOTE' || !blockquote.parentNode) {
            return blockquote;
        }
        const doc = blockquote.ownerDocument;
        const win = doc?.defaultView;
        const activeSelection = selection || (typeof win?.getSelection === 'function' ? win.getSelection() : null);
        const savedRange = activeSelection && activeSelection.rangeCount > 0 && typeof activeSelection.getRangeAt === 'function'
            ? (() => {
                const r = activeSelection.getRangeAt(0);
                return {
                    startContainer: r.startContainer,
                    startOffset: r.startOffset,
                    endContainer: r.endContainer,
                    endOffset: r.endOffset,
                };
            })()
            : null;

        let merged = false;
        let prev;
        while ((prev = this.getAdjacentBlockquote(blockquote, false))) {
            const mappedStart = savedRange?.startContainer === blockquote
                ? { container: prev, offset: prev.childNodes.length + savedRange.startOffset }
                : null;
            const mappedEnd = savedRange?.endContainer === blockquote
                ? { container: prev, offset: prev.childNodes.length + savedRange.endOffset }
                : null;
            this._removeIgnorableSiblingsBetween(prev, blockquote);
            while (blockquote.firstChild) prev.appendChild(blockquote.firstChild);
            blockquote.remove();
            blockquote = prev;
            if (mappedStart) {
                savedRange.startContainer = mappedStart.container;
                savedRange.startOffset = mappedStart.offset;
            }
            if (mappedEnd) {
                savedRange.endContainer = mappedEnd.container;
                savedRange.endOffset = mappedEnd.offset;
            }
            merged = true;
        }

        let next;
        while ((next = this.getAdjacentBlockquote(blockquote, true))) {
            const mappedStart = savedRange?.startContainer === next
                ? { container: blockquote, offset: blockquote.childNodes.length + savedRange.startOffset }
                : null;
            const mappedEnd = savedRange?.endContainer === next
                ? { container: blockquote, offset: blockquote.childNodes.length + savedRange.endOffset }
                : null;
            this._removeIgnorableSiblingsBetween(blockquote, next);
            while (next.firstChild) blockquote.appendChild(next.firstChild);
            next.remove();
            if (mappedStart) {
                savedRange.startContainer = mappedStart.container;
                savedRange.startOffset = mappedStart.offset;
            }
            if (mappedEnd) {
                savedRange.endContainer = mappedEnd.container;
                savedRange.endOffset = mappedEnd.offset;
            }
            merged = true;
        }

        if (merged && savedRange && activeSelection &&
            typeof doc?.createRange === 'function' &&
            typeof activeSelection.removeAllRanges === 'function' &&
            typeof activeSelection.addRange === 'function' &&
            savedRange.startContainer && savedRange.endContainer &&
            this.editor.contains(savedRange.startContainer) &&
            this.editor.contains(savedRange.endContainer)) {
            try {
                const restored = doc.createRange();
                restored.setStart(savedRange.startContainer, savedRange.startOffset);
                restored.setEnd(savedRange.endContainer, savedRange.endOffset);
                activeSelection.removeAllRanges();
                activeSelection.addRange(restored);
            } catch (_e) {
                // Caller may manage selection directly in synthetic test harnesses.
            }
        }

        return blockquote;
    }

    mergeAdjacentBlockquotesIn(root = this.editor, selection = null) {
        if (!root?.querySelectorAll) return;
        for (const quote of Array.from(root.querySelectorAll('blockquote'))) {
            if (quote.parentNode) {
                this.mergeAdjacentBlockquotes(quote, selection);
            }
        }
    }

    _isEditableQuoteTextNode(node) {
        if (!node || node.nodeType !== 3) return false;
        const parent = node.parentElement;
        if (!parent) return false;
        if (parent.closest('[contenteditable="false"], [data-exclude-from-markdown="true"], [aria-hidden="true"], .code-block-toolbar, [data-mdw-math]')) {
            return false;
        }
        // Skip pure HTML formatting newlines directly between block children.
        if ((parent.tagName === 'BLOCKQUOTE' || parent.tagName === 'UL' || parent.tagName === 'OL') &&
            (node.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '').trim() === '') {
            return false;
        }
        return true;
    }

    getEditableTextNodes(root) {
        if (!root) return [];
        return this.getTextNodes(root).filter(node => this._isEditableQuoteTextNode(node));
    }

    _isEmptyQuoteParagraph(block) {
        if (!block || !/^(P|DIV)$/.test(block.tagName)) return false;
        const text = (block.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
        if (text !== '') return false;
        return !block.querySelector('img, hr, table, ul, ol, input, pre, blockquote, [data-mdw-math], [data-mdw-footnote-ref]');
    }

    getBlockquoteStartCaretTarget(blockquote) {
        if (!blockquote) return null;
        const firstBlock = Array.from(blockquote.children || []).find(child => !this._isExcludedQuoteChrome(child));
        if (!firstBlock) return { node: blockquote, offset: 0 };
        if (this._isEmptyQuoteParagraph(firstBlock)) {
            return { node: firstBlock, offset: 0 };
        }
        if (firstBlock.tagName === 'PRE') {
            const code = firstBlock.querySelector('code');
            const codeText = code ? this.getFirstTextNode(code) : null;
            return codeText ? { node: codeText, offset: 0 } : { node: code || firstBlock, offset: 0 };
        }
        const firstText = this.getEditableTextNodes(firstBlock)[0] || null;
        return firstText ? { node: firstText, offset: 0 } : { node: firstBlock, offset: 0 };
    }

    getBlockquoteEndCaretTarget(blockquote) {
        if (!blockquote) return null;
        const blocks = Array.from(blockquote.children || []).filter(child => !this._isExcludedQuoteChrome(child));
        const lastBlock = blocks[blocks.length - 1];
        if (!lastBlock) return { node: blockquote, offset: 0 };
        if (this._isEmptyQuoteParagraph(lastBlock)) {
            return { node: lastBlock, offset: 0 };
        }
        if (lastBlock.getAttribute?.('data-mdw-callout') === 'true') {
            const content = Array.from(lastBlock.children || []).find(child => child.classList?.contains('mdw-callout-content'));
            if (content) return this.getBlockquoteEndCaretTarget(content);
        }
        if (lastBlock.tagName === 'PRE') {
            const code = lastBlock.querySelector('code');
            const codeText = code ? this.getLastTextNode(code) : null;
            if (codeText) {
                const text = codeText.textContent || '';
                const offset = text.endsWith('\n') ? text.length - 1 : text.length;
                return { node: codeText, offset };
            }
            return { node: code || lastBlock, offset: 0 };
        }
        const editableTexts = this.getEditableTextNodes(lastBlock);
        const lastText = editableTexts.length > 0 ? editableTexts[editableTexts.length - 1] : null;
        if (lastText) {
            return { node: lastText, offset: (lastText.textContent || '').length };
        }
        return { node: lastBlock, offset: lastBlock.childNodes.length };
    }

    isRangeAtBlockquoteEnd(range, blockquote) {
        if (!range || !range.collapsed || !blockquote) return false;
        const elementOf = node => node?.nodeType === 1 ? node : node?.parentElement;
        const startEl = elementOf(range.startContainer);
        if (!startEl || !blockquote.contains(startEl)) return false;
        if (startEl.closest('pre, table, ul, ol, [contenteditable="false"]')) return false;
        const blocks = Array.from(blockquote.children || []).filter(child => !this._isExcludedQuoteChrome(child));
        const lastBlock = blocks[blocks.length - 1];
        if (!lastBlock) return range.startContainer === blockquote;
        if (!/^(P|DIV)$/.test(lastBlock.tagName)) return false;
        if (range.startContainer === blockquote) {
            const lastIndex = Array.prototype.indexOf.call(blockquote.childNodes, lastBlock);
            return range.startOffset > lastIndex || (this._isEmptyQuoteParagraph(lastBlock) && range.startOffset === lastIndex);
        }
        if (!lastBlock.contains(range.startContainer)) return false;
        if (this._isEmptyQuoteParagraph(lastBlock)) return true;
        const doc = blockquote.ownerDocument;
        if (typeof doc?.createRange !== 'function') return false;
        try {
            const after = doc.createRange();
            after.selectNodeContents(lastBlock);
            after.setStart(range.startContainer, range.startOffset);
            if ((after.toString() || '').replace(/[\u200B\u2060\uFEFF]/g, '') !== '') {
                return false;
            }
            const frag = after.cloneContents();
            if (frag.querySelector?.('img, hr, table, pre, ul, ol, input, [data-mdw-math], [data-mdw-footnote-ref]')) {
                return false;
            }
            const brs = frag.querySelectorAll ? Array.from(frag.querySelectorAll('br')) : [];
            if (brs.length === 0) return true;
            if (brs.length > 1) return false;
            // A single BR after the caret is only ignorable when it is the lone browser
            // placeholder at the very end of the paragraph, never an explicit soft break.
            const liveBrs = Array.from(lastBlock.querySelectorAll('br'));
            const trailingBr = liveBrs[liveBrs.length - 1];
            return !!trailingBr &&
                !trailingBr.nextSibling &&
                trailingBr.getAttribute('data-mdw-soft-break') !== 'true';
        } catch (_e) {
            return false;
        }
    }

    /** Flatten pasted structure that cannot be inserted at this position. */
    normalizeBlockNesting(root, contextNode = null) {
        const quotes = this.getQuoteDepth(contextNode);
        const context = contextNode?.nodeType === 1 ? contextNode : contextNode?.parentElement;
        const callouts = context?.closest?.('[data-mdw-callout="true"]') ? 1 : 0;
        const stack = Array.from(root.children || []).reverse().map(node => ({ node, quotes, callouts }));
        while (stack.length) {
            const item = stack.pop();
            let { node, quotes, callouts } = item;
            if (node.tagName === 'BLOCKQUOTE') {
                if (quotes >= 1) {
                    const children = Array.from(node.children);
                    while (node.firstChild) node.parentNode.insertBefore(node.firstChild, node);
                    node.remove();
                    children.reverse().forEach(child => stack.push({ node: child, quotes, callouts }));
                    continue;
                }
                quotes++;
            }
            if (node.matches('[data-mdw-callout="true"]')) {
                if (callouts) {
                    const replacement = node.ownerDocument.createElement('div');
                    const title = Array.from(node.children).find(child => child.classList.contains('mdw-callout-title'));
                    const body = Array.from(node.children).find(child => child.classList.contains('mdw-callout-content'));
                    if (title) {
                        const label = node.ownerDocument.createElement('p');
                        label.textContent = title.textContent;
                        replacement.appendChild(label);
                    }
                    if (body) while (body.firstChild) replacement.appendChild(body.firstChild);
                    else replacement.textContent = node.textContent;
                    node.replaceWith(replacement);
                    node = replacement;
                } else callouts++;
            }
            Array.from(node.children).reverse().forEach(child => stack.push({ node: child, quotes, callouts }));
        }
    }

    /** The editable document containing a node, excluding generated controls. */
    getEditingRoot(node) {
        const element = node?.nodeType === 3 ? node.parentElement : node;
        const content = element?.closest?.('.mdw-footnote-content, .mdw-callout-content');
        return content && this.editor.contains(content) &&
            (content.parentElement?.matches('[data-mdw-callout="true"]') || content.closest('[data-mdw-footnote-definition]'))
            ? content : this.editor;
    }

    /**
     * 指定されたタグ名の親要素を取得
     * @param {Node} node - 開始ノード
     * @param {string} tagName - 検索するタグ名
     * @returns {Element|null} 見つかった親要素、またはnull
     */
    getParentElement(node, tagName) {
        let current = node.nodeType === 3 ? node.parentElement : node;
        while (current && current !== this.editor) {
            if (current.tagName === tagName) {
                return current;
            }
            // Editing a callout's body must not target a quote/list outside it.
            if (current.classList?.contains('mdw-callout-content')) break;
            current = current.parentElement;
        }
        return null;
    }

    /**
     * In a list with empty lines between its items, the text of an item is in a
     * paragraph. A task has its text right after the checkbox instead.
     */
    unwrapItemText(listItem) {
        const paragraph = listItem.firstElementChild;
        if (paragraph?.tagName !== 'P') return;
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        const { startContainer, startOffset, endContainer, endOffset } = range || {};
        listItem.setAttribute('data-mdw-loose', 'true');
        const start = Array.prototype.indexOf.call(listItem.childNodes, paragraph);
        paragraph.replaceWith(...paragraph.childNodes);
        if (!range || (!listItem.contains(startContainer) && startContainer !== paragraph)) return;
        // Moving the nodes drops the selection inside them.
        selection.setBaseAndExtent(
            ...(startContainer === paragraph ? [listItem, start + startOffset] : [startContainer, startOffset]),
            ...(endContainer === paragraph ? [listItem, start + endOffset] : [endContainer, endOffset]));
    }

    /**
     * 要素がブロック要素かどうかを判定
     * @param {Element} element - チェックする要素
     * @returns {boolean} ブロック要素の場合true
     */
    isBlockElement(element) {
        const blockTags = ['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE'];
        return blockTags.includes(element.tagName);
    }

    /**
     * 要素内のすべてのテキストノードを取得
     * @param {Element} element - 検索対象の要素
     * @returns {Text[]} テキストノードの配列
     */
    getTextNodes(element) {
        const textNodes = [];
        const walker = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT,
            null,
            false
        );

        let node;
        while (node = walker.nextNode()) {
            textNodes.push(node);
        }

        return textNodes;
    }

    /**
     * 要素内の最初のテキストノードを取得
     * @param {Element} element - 検索対象の要素
     * @returns {Text|null} 最初のテキストノード、またはnull
     */
    getFirstTextNode(element) {
        const textNodes = this.getTextNodes(element);
        return textNodes.length > 0 ? textNodes[0] : null;
    }

    /**
     * 要素内の最後のテキストノードを取得
     * @param {Element} element - 検索対象の要素
     * @returns {Text|null} 最後のテキストノード、またはnull
     */
    getLastTextNode(element) {
        const textNodes = this.getTextNodes(element);
        return textNodes.length > 0 ? textNodes[textNodes.length - 1] : null;
    }

    /**
     * 次のテキストノードを取得
     * @param {Node} node - 開始ノード
     * @returns {Text|null} 次のテキストノード、またはnull
     */
    getNextTextNode(node) {
        const walker = document.createTreeWalker(
            this.editor,
            NodeFilter.SHOW_TEXT,
            null,
            false
        );

        walker.currentNode = node;
        return walker.nextNode();
    }

    /**
     * 前のテキストノードを取得
     * @param {Node} node - 開始ノード
     * @returns {Text|null} 前のテキストノード、またはnull
     */
    getPreviousTextNode(node) {
        const walker = document.createTreeWalker(
            this.editor,
            NodeFilter.SHOW_TEXT,
            null,
            false
        );

        walker.currentNode = node;
        return walker.previousNode();
    }

    /**
     * contenteditable がコード内に生成する BR/DIV/P を改行として直列化する。
     * textContent だけではこれらの視覚的な改行が失われる。
     * @param {Node} codeBlock
     * @returns {string}
     */
    getCodeBlockText(codeBlock) {
        const serializeNode = (node) => {
            if (!node) return '';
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
            Array.from(node.childNodes || []).forEach((child) => {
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

        return serializeNode(codeBlock);
    }

    /**
     * Keep inline formatting while converting contenteditable-only table cell
     * line containers into literal "<br>" text for Markdown serialization.
     * @param {HTMLElement} cell
     */
    normalizeTableCellForMarkdown(cell) {
        if (!cell) return;

        const ownerDocument = cell.ownerDocument || document;
        const hasText = this.getTextWithoutCaretAnchors(cell).replace(/[^\S\uFEFF]/g, '') !== '';
        const hasAtomicContent = !!cell.querySelector('img, input[type="checkbox"]');
        const collectCellTextNodes = (root) => {
            const list = [];
            const walk = (node) => {
                Array.from(node?.childNodes || []).forEach((child) => {
                    if (child.nodeType === 3) {
                        list.push(child);
                    } else if (child.nodeType === 1) {
                        walk(child);
                    }
                });
            };
            walk(root);
            return list;
        };
        const hasEmbeddedNewline = collectCellTextNodes(cell).some((node) =>
            !node.parentElement?.closest('code, pre') && /[\r\n]/.test(node.textContent || '')
        );
        const hasProblematicStructure =
            !!cell.querySelector('br') ||
            hasEmbeddedNewline ||
            Array.from(cell.children || []).some((child) =>
                child.tagName === 'DIV' || child.tagName === 'P'
            ) ||
            !!cell.querySelector('ul, ol');

        if (!hasText && !hasAtomicContent) {
            const emptyArtifacts = cell.querySelectorAll('br, div, p');
            emptyArtifacts.forEach(node => node.remove());
            return;
        }
        if (!hasProblematicStructure) return;

        const boundaryTypes = new WeakMap();
        const boundaryNodes = [];
        const createBoundary = (type) => {
            const boundary = ownerDocument.createElement('span');
            boundaryTypes.set(boundary, type);
            boundaryNodes.push(boundary);
            return boundary;
        };
        const getElementDepth = (element) => {
            let depth = 0;
            let current = element?.parentElement;
            while (current && current !== cell) {
                depth++;
                current = current.parentElement;
            }
            return depth;
        };
        const unwrapWithBoundaries = (element) => {
            const parent = element?.parentNode;
            if (!parent) return;

            parent.insertBefore(createBoundary('structural'), element);
            while (element.firstChild) {
                parent.insertBefore(element.firstChild, element);
            }
            parent.insertBefore(createBoundary('structural'), element);
            element.remove();
        };
        const collectTokens = (root) => {
            const tokens = [];
            const visit = (node) => {
                Array.from(node?.childNodes || []).forEach((child) => {
                    if (child.nodeType === 3) { // TEXT_NODE
                        tokens.push({
                            kind: 'text',
                            node: child,
                            preserveWhitespace: !!child.parentElement?.closest('code, pre'),
                        });
                    } else if (child.nodeType === 1) { // ELEMENT_NODE
                        const boundaryType = boundaryTypes.get(child);
                        if (boundaryType) {
                            tokens.push({ kind: 'boundary', node: child, boundaryType });
                        } else if (child.tagName === 'IMG') {
                            tokens.push({ kind: 'content', node: child });
                        } else {
                            visit(child);
                        }
                    }
                });
            };
            visit(root);
            return tokens;
        };
        const hasMeaningfulText = (token) => {
            const value = token.node.textContent || '';
            return token.preserveWhitespace ? value !== '' : /[^ \t\f\v]/.test(value);
        };

        // Preserve task state as ordinary Markdown text before removing list
        // containers. The surrounding inline nodes remain untouched.
        const checkboxes = Array.from(cell.querySelectorAll('input[type="checkbox"]'));
        checkboxes.forEach((checkbox) => {
            checkbox.replaceWith(ownerDocument.createTextNode(checkbox.checked ? '[x] ' : '[ ] '));
        });

        // BR is an explicit visual line break and must not be confused with the
        // structural boundaries introduced while unwrapping DIV/P/LI elements.
        Array.from(cell.querySelectorAll('br')).forEach((br) => {
            br.replaceWith(createBoundary('explicit'));
        });

        // Literal newlines in table cell text nodes (e.g. from pasted multiline
        // TSV cells) are also explicit line breaks and must serialize as <br>.
        collectCellTextNodes(cell).forEach((textNode) => {
            if (textNode.parentElement?.closest('code, pre')) return;
            const raw = textNode.textContent || '';
            if (!/[\r\n]/.test(raw)) return;
            const parts = raw.replace(/\r\n?/g, '\n').split('\n');
            const fragment = ownerDocument.createDocumentFragment();
            parts.forEach((part, idx) => {
                if (part) {
                    fragment.appendChild(ownerDocument.createTextNode(part));
                }
                if (idx < parts.length - 1) {
                    fragment.appendChild(createBoundary('explicit'));
                }
            });
            textNode.replaceWith(fragment);
        });

        const listItems = Array.from(cell.querySelectorAll('li'));
        listItems.forEach((item) => {
            item.insertBefore(ownerDocument.createTextNode('- '), item.firstChild);
        });

        // Process deepest containers first so nested inline formatting and list
        // content survive when their block wrappers are removed.
        const lineContainers = [
            ...Array.from(cell.querySelectorAll('li')),
            ...Array.from(cell.querySelectorAll('div, p')),
        ].sort((left, right) => getElementDepth(right) - getElementDepth(left));
        lineContainers.forEach(unwrapWithBoundaries);

        const listContainers = Array.from(cell.querySelectorAll('ul, ol'))
            .sort((left, right) => getElementDepth(right) - getElementDepth(left));
        listContainers.forEach((list) => {
            const parent = list.parentNode;
            if (!parent) return;
            while (list.firstChild) {
                parent.insertBefore(list.firstChild, list);
            }
            list.remove();
        });

        let tokens = collectTokens(cell);
        tokens.forEach((token) => {
            if (token.kind !== 'text') return;
            const withoutEditorMarkers = this.getTextWithoutCaretAnchors(token.node);
            token.node.textContent = token.preserveWhitespace
                ? withoutEditorMarkers
                : withoutEditorMarkers
                    .replace(/\u00A0/g, ' ')
                    .replace(/[ \t\f\v]+/g, ' ');
        });

        // Structural boundaries can land in separate text nodes around inline
        // elements. Normalize them as one logical stream without flattening the
        // elements that carry formatting.
        let hasMeaningfulContent = false;
        let lastBoundary = null;
        tokens.forEach((token) => {
            if (token.kind === 'text') {
                if (hasMeaningfulText(token)) {
                    hasMeaningfulContent = true;
                    lastBoundary = null;
                }
                return;
            }
            if (token.kind === 'content') {
                hasMeaningfulContent = true;
                lastBoundary = null;
                return;
            }

            if (token.boundaryType === 'structural') {
                if (!hasMeaningfulContent || lastBoundary) {
                    token.node.remove();
                    return;
                }
                lastBoundary = token;
                return;
            }

            if (lastBoundary?.boundaryType === 'structural') {
                lastBoundary.node.remove();
            }
            lastBoundary = token;
        });

        // Block wrappers add a trailing structural boundary. Browser placeholder
        // BRs at the end are trailing boundaries too; neither should be saved as
        // an extra cell line.
        tokens = collectTokens(cell);
        for (let index = tokens.length - 1; index >= 0; index--) {
            const token = tokens[index];
            if (token.kind === 'boundary') {
                token.node.remove();
                continue;
            }
            if (token.kind === 'content') break;

            if (token.preserveWhitespace) {
                if (hasMeaningfulText(token)) break;
                continue;
            }
            token.node.textContent = (token.node.textContent || '').replace(/[ \t\f\v]+$/, '');
            if (hasMeaningfulText(token)) break;
        }

        // Trim horizontal whitespace next to a saved visual boundary while
        // leaving the inline element tree intact.
        tokens = collectTokens(cell);
        let previousTextToken = null;
        let trimNextText = false;
        tokens.forEach((token) => {
            if (token.kind === 'boundary') {
                if (previousTextToken && !previousTextToken.preserveWhitespace) {
                    previousTextToken.node.textContent =
                        (previousTextToken.node.textContent || '')
                        .replace(/[ \t\f\v]+$/, '');
                }
                trimNextText = true;
                return;
            }
            if (token.kind === 'content') {
                trimNextText = false;
                return;
            }

            if (trimNextText) {
                if (!token.preserveWhitespace) {
                    token.node.textContent = (token.node.textContent || '')
                        .replace(/^[ \t\f\v]+/, '');
                }
                if (hasMeaningfulText(token)) {
                    trimNextText = false;
                }
            }
            previousTextToken = token;
        });

        // The previous implementation trimmed each visual line. Retain that
        // behavior at the start of the cell without merging inline nodes.
        tokens = collectTokens(cell);
        for (const token of tokens) {
            if (token.kind !== 'text') break;
            if (!token.preserveWhitespace) {
                token.node.textContent = (token.node.textContent || '')
                    .replace(/^[ \t\f\v]+/, '');
            }
            if (hasMeaningfulText(token)) break;
        }

        boundaryNodes.forEach((boundary) => {
            if (boundary.parentNode) {
                boundary.replaceWith(ownerDocument.createElement('br'));
            }
        });
    }

    /** Only live editor-created Text nodes carry caret provenance. */
    getCaretAnchorOffset(node) {
        let anchor = node?.mdwCaretAnchor;
        if (!anchor) return -1;
        if (typeof anchor === 'string') {
            anchor = node.mdwCaretAnchor = { character: anchor, text: anchor, offset: 0 };
        }
        const text = node.textContent || '';
        if (text !== anchor.text) {
            // Follow an insertion/deletion before the control. If an edit
            // replaces the control itself, the replacement is user text.
            let prefix = 0;
            while (prefix < text.length && prefix < anchor.text.length && text[prefix] === anchor.text[prefix]) prefix++;
            let suffix = 0;
            while (suffix < text.length - prefix && suffix < anchor.text.length - prefix &&
                text[text.length - suffix - 1] === anchor.text[anchor.text.length - suffix - 1]) suffix++;
            if (anchor.offset >= anchor.text.length - suffix) {
                anchor.offset += text.length - anchor.text.length;
            } else if (anchor.offset >= prefix) {
                delete node.mdwCaretAnchor;
                return -1;
            }
        }
        anchor.text = text;
        if (text[anchor.offset] !== anchor.character) {
            delete node.mdwCaretAnchor;
            return -1;
        }
        return anchor.offset;
    }

    recordCaretAnchorInput(range, inputType, insertedText) {
        this.pendingCaretAnchorInputs.clear();
        if (!range || !/^(insert|delete)/.test(inputType || '')) return;
        const visit = node => {
            if (node.nodeType !== 3) {
                Array.from(node.childNodes || []).forEach(visit);
                return;
            }
            const offset = this.getCaretAnchorOffset(node);
            if (offset < 0) return;
            const selected = !range.collapsed && (range.isPointInRange
                ? range.isPointInRange(node, offset) && range.isPointInRange(node, offset + 1)
                : node === range.startContainer && node === range.endContainer &&
                    range.startOffset <= offset && range.endOffset > offset);
            if (selected) {
                this.pendingCaretAnchorInputs.set(node, { anchor: node.mdwCaretAnchor, replaced: true });
            } else if (node === range.startContainer && node === range.endContainer && typeof insertedText === 'string') {
                const text = node.textContent;
                const start = range.startOffset;
                const end = range.endOffset;
                this.pendingCaretAnchorInputs.set(node, {
                    anchor: node.mdwCaretAnchor,
                    text: text.slice(0, start) + insertedText + text.slice(end),
                    offset: offset >= end ? offset + insertedText.length - (end - start) : offset
                });
            }
        };
        visit(range.commonAncestorContainer || range.startContainer);
    }

    commitCaretAnchorInput() {
        // beforeinput can save an Undo checkpoint. Keep the original control
        // recognizable there, and apply its replacement only after native input.
        this.pendingCaretAnchorInputs.forEach((input, node) => {
            if (node.mdwCaretAnchor !== input.anchor) return;
            if (input.replaced) {
                delete node.mdwCaretAnchor;
            } else if (node.textContent === input.text) {
                input.anchor.offset = input.offset;
                input.anchor.text = input.text;
            }
        });
        this.pendingCaretAnchorInputs.clear();
    }

    getTextWithoutCaretAnchors(node) {
        if (node.nodeType === 3) {
            const text = node.textContent || '';
            const offset = this.getCaretAnchorOffset(node);
            return offset < 0 ? text : text.slice(0, offset) + text.slice(offset + 1);
        }
        return Array.from(node.childNodes || [], child => this.getTextWithoutCaretAnchors(child)).join('');
    }

    /** Remove the anchors themselves, and keep every other node and the caret. */
    deleteCaretAnchors(node) {
        if (node.nodeType === 3) {
            const offset = this.getCaretAnchorOffset(node);
            if (offset >= 0) node.deleteData(offset, 1);
            delete node.mdwCaretAnchor;
        } else {
            Array.from(node.childNodes || []).forEach(child => this.deleteCaretAnchors(child));
        }
    }

    /** Remove editor UI while preserving document text in the outgoing HTML. */
    getCleanedHTML(options = {}) {
        const historyComparable = options.historyComparable === true;
        // チェックボックスのcheckedプロパティをHTML属性に同期
        // (プロパティの変更はinnerHTMLに反映されないため)
        const checkboxes = this.editor.querySelectorAll('input[type="checkbox"]');
        checkboxes.forEach(cb => {
            if (cb.checked) {
                cb.setAttribute('checked', '');
            } else {
                cb.removeAttribute('checked');
            }
        });

        // エディタの内容を不活性ドキュメントへクローン（img[src] 書換時の不要フェッチ／CSP違反を防止）
        const ownerDoc = this.editor.ownerDocument;
        const inertDoc = ownerDoc?.implementation?.createHTMLDocument
            ? ownerDoc.implementation.createHTMLDocument('')
            : null;
        const clone = inertDoc && typeof inertDoc.importNode === 'function'
            ? inertDoc.importNode(this.editor, true)
            : this.editor.cloneNode(true);

        // Provenance is private to the live Text node, so clipboard/source HTML
        // cannot label user characters as controls. Strip only the one character
        // created for that caret position before the cloned tree is normalized.
        const removeCaretAnchors = (original, copied) => {
            if (original.nodeType === 3) {
                copied.nodeValue = this.getTextWithoutCaretAnchors(original);
                return;
            }
            Array.from(original.childNodes || []).forEach((child, index) =>
                removeCaretAnchors(child, copied.childNodes[index]));
        };
        removeCaretAnchors(this.editor, clone);
        if (options.canonicalImages === true) {
            clone.querySelectorAll('img[data-md-path]').forEach(image => {
                const path = image.getAttribute('data-md-path');
                if (path) image.setAttribute('src', path);
            });
        }
        if (!historyComparable) {
            clone.querySelectorAll('img[data-mdw-image-import-id]').forEach(image =>
                image.removeAttribute('data-mdw-image-import-id'));
        }

        // Code-block gaps are temporary caret positions. Saving or comparing
        // history must not turn an untouched gap into a Markdown blank line.
        clone.querySelectorAll('[data-mdw-code-gap="true"]').forEach(paragraph => {
            const hasText = paragraph.textContent !== '';
            const hasContent = !!paragraph.querySelector('img,hr,table,pre,ul,ol,input,blockquote,[data-mdw-math],[data-mdw-footnote-ref],[data-mdw-opaque-source]');
            if (!hasText && !hasContent) {
                paragraph.remove();
            } else {
                paragraph.removeAttribute('data-mdw-code-gap');
            }
        });

        // コードブロックツールバーを削除
        const toolbars = clone.querySelectorAll('.code-block-toolbar');
        toolbars.forEach(toolbar => {
            toolbar.remove();
        });

        // data-exclude-from-markdown属性を持つ要素を削除
        const excludedElements = clone.querySelectorAll('[data-exclude-from-markdown="true"]');
        excludedElements.forEach(element => {
            element.remove();
        });

        // Chromium may represent Enter/Shift+Enter in contenteditable code blocks
        // as BR/DIV/P elements. Convert those visual boundaries to real line feeds
        // on the clone before sending HTML to the extension host.
        const codeBlocks = clone.querySelectorAll('pre code');
        codeBlocks.forEach(codeBlock => {
            codeBlock.textContent = this.getCodeBlockText(codeBlock);
        });
        // Code-block display choices are presentation state, including for history
        // comparisons. Keep the source in the saved document in either view.
        clone.querySelectorAll('pre[data-mermaid-view]').forEach(pre => {
            pre.removeAttribute('data-mermaid-view');
        });
        clone.querySelectorAll('pre[data-math-view]').forEach(pre => {
            pre.removeAttribute('data-math-view');
        });
        clone.querySelectorAll('pre[data-html-view]').forEach(pre => {
            pre.removeAttribute('data-html-view');
        });
        clone.querySelectorAll('pre[data-front-matter-collapsed]').forEach(pre => {
            pre.removeAttribute('data-front-matter-collapsed');
        });

        // Selection/caret indicators are view state, not document state. Leaving
        // them in the history fingerprint makes a cursor move look like an edit,
        // which can add a no-op Undo step and clear Redo.
        const removeTransientClass = (selector, className) => {
            clone.querySelectorAll(selector).forEach(element => element.classList.remove(className));
        };
        removeTransientClass('.md-table-cell-selected', 'md-table-cell-selected');
        removeTransientClass('.md-table-structure-selected-cell', 'md-table-structure-selected-cell');
        removeTransientClass('hr.selected', 'selected');
        removeTransientClass('input[type="checkbox"].cursor-on', 'cursor-on');
        removeTransientClass('img.image-caret-left-edge', 'image-caret-left-edge');
        removeTransientClass('img.image-caret-right-edge', 'image-caret-right-edge');
        removeTransientClass('img.md-image-resize-active', 'md-image-resize-active');
        removeTransientClass('li.image-only-list-item', 'image-only-list-item');
        removeTransientClass('table.md-table', 'md-table');
        removeTransientClass('table.md-table-whole-selected', 'md-table-whole-selected');
        removeTransientClass('.md-block-whole-selected', 'md-block-whole-selected');
        removeTransientClass('.md-opaque-selected', 'md-opaque-selected');
        removeTransientClass('.mdw-callout-title.nav-selected', 'nav-selected');
        clone.querySelectorAll('.mdw-callout-title').forEach(title => title.setAttribute('aria-expanded', 'false'));
        // Taking such a class off, here or in the editor, leaves an empty attribute.
        clone.querySelectorAll('[class=""]').forEach(element => element.removeAttribute('class'));

        if (historyComparable) {
            // A TOC's presence is editable; its generated links are derived from
            // headings and must not create an Undo step or invalidate Redo.
            clone.querySelectorAll('[data-mdw-toc="true"]').forEach(block => {
                block.innerHTML = '';
            });
            // Footnote numbers and navigation targets are derived view state.
            clone.querySelectorAll('sup[data-mdw-footnote-ref]').forEach(reference => {
                reference.textContent = '';
                reference.removeAttribute('id');
                reference.classList.remove('mdw-footnote-missing');
            });
            clone.querySelectorAll('img').forEach(image => {
                if (image.closest('[data-mdw-opaque-source]')) return;

                // Local-image resolution and responsive render dimensions are
                // reconstructed asynchronously. Canonicalize them to the Markdown
                // path/alt metadata so image load timing cannot create history.
                const markdownPath = image.getAttribute('data-md-path');
                if (markdownPath) {
                    image.setAttribute('src', markdownPath);
                }
                image.removeAttribute('data-image-resolve-id');
                image.removeAttribute('data-remote-image-blocked');
                image.removeAttribute('width');
                image.removeAttribute('height');
                image.style.removeProperty('width');
                image.style.removeProperty('height');
                image.style.removeProperty('aspect-ratio');
                if (image.getAttribute('style') === '') {
                    image.removeAttribute('style');
                }
            });
        }

        // Normalize table cells so browser-inserted BR/DIV/P don't break Markdown table rows.
        // Preserve visual line breaks as literal "<br>" text inside the Markdown table cell.
        const tableCells = clone.querySelectorAll('td, th');
        tableCells.forEach(cell => {
            this.normalizeTableCellForMarkdown(cell);
        });

        // テーブルラッパーを解除
        const tableWrappers = clone.querySelectorAll('.md-table-wrapper');
        tableWrappers.forEach(wrapper => {
            const table = wrapper.querySelector('table');
            if (table) {
                wrapper.replaceWith(table);
            }
        });

        // nested-list-onlyクラスを削除（表示用のクラスなのでMarkdownには含めない）
        const nestedListOnlyItems = clone.querySelectorAll('.nested-list-only');
        nestedListOnlyItems.forEach(item => {
            item.classList.remove('nested-list-only');
        });

        // 空のリストアイテムのクリーンアップ
        // 注意：ユーザーが意図的に作成した空のリストアイテム（サブリストを含む）は保持する
        // このクリーンアップは、ブラウザが自動生成した不要な空のリストアイテムのみを対象とする
        const listItems = clone.querySelectorAll('li');
        listItems.forEach(li => {
            const hasMeaningfulInlineSibling = (node) => {
                if (!node) return false;
                if (node.nodeType === Node.TEXT_NODE) {
                    return (node.textContent || '').replace(/[^\S\uFEFF]/g, '') !== '';
                }
                if (node.nodeType !== Node.ELEMENT_NODE) return false;
                const tag = node.tagName;
                if (tag === 'UL' || tag === 'OL' || tag === 'BR') {
                    return false;
                }
                return true;
            };

            const shouldPreserveWhitespaceSeparator = (textNode) => {
                if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return false;
                const raw = textNode.textContent || '';
                if (raw === '') return false;
                if (/[\r\n\t\f\v]/.test(raw)) return false;
                // Splitting text around the caret can leave empty text nodes behind.
                const skipEmpty = (node, side) => {
                    while (node?.nodeType === Node.TEXT_NODE && node.textContent === '') node = node[side];
                    return node;
                };
                return hasMeaningfulInlineSibling(skipEmpty(textNode.previousSibling, 'previousSibling')) &&
                    hasMeaningfulInlineSibling(skipEmpty(textNode.nextSibling, 'nextSibling'));
            };

            // まず、空白のみのテキストノードとBRタグを削除
            const childNodesToRemove = [];
            for (let child of li.childNodes) {
                if (child.nodeType === Node.TEXT_NODE && child.textContent.replace(/[^\S\uFEFF]/g, '') === '') {
                    // Keep separator spaces between inline siblings (e.g. `code` + " " + `code`).
                    if (shouldPreserveWhitespaceSeparator(child)) {
                        continue;
                    }
                    childNodesToRemove.push(child);
                } else if (child.nodeType === Node.ELEMENT_NODE && child.tagName === 'BR' &&
                    li.childNodes.length === 1 && !child.hasAttribute('data-mdw-break-prefix')) {
                    childNodesToRemove.push(child);
                }
            }
            childNodesToRemove.forEach(node => node.remove());

            // 直接の子ノードをチェック（サブリストを除く）
            let hasDirectTextContent = false;
            let hasSublist = false;

            for (let child of li.childNodes) {
                if (child.nodeType === Node.TEXT_NODE) {
                    if (child.textContent.trim() !== '') {
                        hasDirectTextContent = true;
                        break;
                    }
                } else if (child.nodeType === Node.ELEMENT_NODE) {
                    const tagName = child.tagName;
                    if (tagName === 'UL' || tagName === 'OL') {
                        hasSublist = true;
                    } else {
                        hasDirectTextContent = true;
                        break;
                    }
                }
            }

            // 空のリストアイテムにサブリストがある場合は保持する
            // これはユーザーが意図的に作成したものである可能性が高い
            // 例: "- \n  - nested" のような構造
            //
            // クリーンアップは行わない - サブリストのみを含む空のリストアイテムも有効な構造
        });

        return clone.innerHTML;
    }

    /**
     * 空のリストアイテムをクリーンアップ
     */
    cleanupEmptyListItems() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;

        const range = selection.getRangeAt(0);
        const currentContainer = range.commonAncestorContainer;
        const currentListItem = this.getParentElement(currentContainer, 'LI');

        const allListItems = this.editor.querySelectorAll('li');
        for (let li of allListItems) {
            // カーソルが現在位置しているリストアイテムはスキップ
            if (li === currentListItem || li.contains(currentContainer)) continue;
            if (li.getAttribute('data-preserve-empty') === 'true') continue;
            // Non-text content and child lists are not empty browser artifacts.
            // In particular, typing in the next item must not delete an image.
            if (li.querySelector('img, input, hr, table, pre, ul, ol, [data-mdw-math], [data-mdw-opaque-source]')) continue;

            // リストアイテムが空かチェック（空白、<br>、または<span><br></span>のみ）
            const textContent = li.textContent.trim();
            if (textContent === '') {
                // 内容のある兄弟要素があるかチェック
                const nextSibling = li.nextElementSibling;
                const prevSibling = li.previousElementSibling;

                const hasContentSibling =
                    (nextSibling && nextSibling.tagName === 'LI' && nextSibling.textContent.trim() !== '') ||
                    (prevSibling && prevSibling.tagName === 'LI' && prevSibling.textContent.trim() !== '');

                if (hasContentSibling) {
                    // 空のリストアイテムを削除（ブラウザが自動生成したもの）
                    li.remove();
                }
            }
        }
    }

    /** Clear consumed insertion flags and code shells left by native edits. */
    normalizeInlineCodeAfterInput() {
        const selection = window.getSelection();
        this.editor.querySelectorAll('code:not(pre code):not(.mdw-opaque-source):not([contenteditable="false"])').forEach(code => {
            if (this.getTextWithoutCaretAnchors(code) !== '') {
                code.removeAttribute('data-is-new');
                return;
            }
            if (code.getAttribute('data-is-new') === 'true') return;
            const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
            const caretWasInside = range?.collapsed && code.contains(range.startContainer);
            const emptyText = document.createTextNode('');
            code.replaceWith(emptyText);
            if (caretWasInside) {
                const caret = document.createRange();
                caret.setStart(emptyText, 0);
                caret.collapse(true);
                selection.removeAllRanges();
                selection.addRange(caret);
            }
        });
    }

    /** インラインコード要素のゼロ幅スペースを整理 */
    ensureInlineCodeSpaces() {
        const inlineCodes = this.editor.querySelectorAll('code:not(pre code):not(.mdw-opaque-source):not([contenteditable="false"])');
        const selection = window.getSelection();
        let activeCode = null;
        let activeOffset = null;

        if (selection && selection.rangeCount > 0 && selection.isCollapsed) {
            const range = selection.getRangeAt(0);
            const codeElement = this.getParentElement(range.commonAncestorContainer, 'CODE');
            const preBlock = codeElement ? this.getParentElement(codeElement, 'PRE') : null;
            if (codeElement && !preBlock) {
                activeCode = codeElement;
                try {
                    const tempRange = document.createRange();
                    tempRange.selectNodeContents(codeElement);
                    tempRange.setEnd(range.startContainer, range.startOffset);
                    const prefix = tempRange.toString();
                    const anchorOffset = this.getCaretAnchorOffset(range.startContainer);
                    activeOffset = prefix.length - (anchorOffset >= 0 && anchorOffset < range.startOffset ? 1 : 0);
                } catch (e) {
                    activeCode = null;
                    activeOffset = null;
                }
            }
        }

        inlineCodes.forEach(code => {
            const parent = code.parentElement;
            if (!parent) return;

            const prevSibling = code.previousSibling;
            if (prevSibling && prevSibling.nodeType === Node.TEXT_NODE &&
                this.getCaretAnchorOffset(prevSibling) >= 0 && this.getTextWithoutCaretAnchors(prevSibling) === '') {
                prevSibling.remove();
            }

            const nextSibling = code.nextSibling;
            if (nextSibling && nextSibling.nodeType === Node.TEXT_NODE &&
                this.getCaretAnchorOffset(nextSibling) >= 0 && this.getTextWithoutCaretAnchors(nextSibling) === '') {
                nextSibling.remove();
            }

            const rawText = code.textContent || '';
            const normalized = this.getTextWithoutCaretAnchors(code);

            if (normalized === '') {
                // 内容が空の場合
                if (code.getAttribute('data-is-new') === 'true') {
                    // 新規作成されたばかりの場合は保持する（カーソル配置用）
                    if (rawText !== '\u200B' || code.childNodes.length !== 1) {
                        code.textContent = '\u200B';
                    }
                    code.firstChild.mdwCaretAnchor = { character: '\u200B', text: '\u200B', offset: 0 };
                } else {
                    // 空で新規作成でない場合は削除
                    // テキストノードとして空文字を挿入してカーソル位置を保持できるようにする
                    const caretWasInside = !!(
                        selection &&
                        selection.rangeCount > 0 &&
                        code.contains(selection.getRangeAt(0).startContainer)
                    );
                    const emptyText = document.createTextNode('');
                    code.replaceWith(emptyText);

                    if (caretWasInside && selection) {
                        const newRange = document.createRange();
                        newRange.setStart(emptyText, 0);
                        newRange.collapse(true);
                        selection.removeAllRanges();
                        selection.addRange(newRange);
                    }
                }
            } else {
                // 内容がある場合、新規フラグを削除
                if (code.hasAttribute('data-is-new')) {
                    code.removeAttribute('data-is-new');
                }

                // 非空のインラインコードは先頭ZWSPを持たせない。
                // 先頭ZWSPがあると折り返し位置になり、1行目が空白になることがある。
                const desired = normalized;
                if (rawText !== desired) {
                    if (code.firstElementChild) {
                        // Keep the line breaks of code in a table cell.
                        this.deleteCaretAnchors(code);
                    } else {
                        code.textContent = desired;
                    }
                }
            }
        });

        if (
            activeCode &&
            activeOffset !== null &&
            selection &&
            !activeCode.firstElementChild &&
            activeCode.isConnected &&
            this.editor.contains(activeCode)
        ) {
            const textNode = activeCode.firstChild;
            if (textNode && textNode.nodeType === Node.TEXT_NODE && textNode.isConnected) {
                const rawText = textNode.textContent || '';
                const normalizedLength = this.getTextWithoutCaretAnchors(activeCode).length;
                let targetOffset = normalizedLength === 0 ? rawText.length : Math.min(activeOffset, normalizedLength);
                const newRange = document.createRange();
                newRange.setStart(textNode, targetOffset);
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);
            }
        }
    }

    /**
     * ゴーストスタイル（削除されたインラインコードのスタイルが残ったもの）をクリーンアップ
     */
    cleanupGhostStyles() {
        let cleaned = false;
        const isSyntaxHighlightToken = (element) => {
            return (
                element &&
                element.tagName === 'SPAN' &&
                element.classList &&
                element.classList.contains('token') &&
                !!element.closest('pre code')
            );
        };
        const isTableStructureHandle = (element) => {
            const parent = element?.parentElement;
            return !!(
                element?.tagName === 'SPAN' &&
                element.classList?.contains('md-table-structure-handle') &&
                element.getAttribute('data-exclude-from-markdown') === 'true' &&
                element.getAttribute('contenteditable') === 'false' &&
                parent &&
                (parent.tagName === 'TD' || parent.tagName === 'TH')
            );
        };
        const isInlineCodeCaretAnchor = (element) => !!(
            element?.tagName === 'SPAN' &&
            element.classList?.contains('md-inline-code-left-caret-anchor') &&
            element.getAttribute('data-inline-code-left-caret-anchor') === 'true' &&
            element.getAttribute('data-exclude-from-markdown') === 'true' &&
            element.getAttribute('contenteditable') === 'false' &&
            element.parentElement?.tagName === 'CODE' &&
            !this.getParentElement(element.parentElement, 'PRE')
        );

        // The code block toolbar is editor UI. Unwrapping its language label
        // drops a selection on the label and makes CodeBlockManager rebuild it.
        const isCodeBlockToolbarPart = (element) => !!element.closest('.code-block-toolbar');
        const isTableOverlay = (element) => !!(
            element.tagName === 'DIV' &&
            element.getAttribute('data-exclude-from-markdown') === 'true' &&
            element.getAttribute('contenteditable') === 'false' &&
            (
                (element.classList.contains('md-table-insert-line') && element.parentElement === this.editor) ||
                (element.classList.contains('md-table-structure-outline') &&
                    element.parentElement?.classList.contains('md-table-wrapper'))
            )
        );

        const isExcludedEditorUi = (element) =>
            Boolean(element && typeof element.closest === 'function' && element.closest('[data-exclude-from-markdown="true"]'));

        // Pasting from rich text editors can leave visual styles in the live
        // contenteditable DOM even when the saved Markdown cannot represent them.
        // Table overlays and Mermaid previews use inline styles to keep visual
        // rendering intact across change notifications.
        this.editor.querySelectorAll('[style]').forEach(element => {
            if (element.tagName === 'IMG' || isCodeBlockToolbarPart(element) || isTableOverlay(element) || isExcludedEditorUi(element)) {
                return;
            }
            element.removeAttribute('style');
            cleaned = true;
        });

        // Moving a node out of its element drops a selection inside it. Chromium
        // leaves the caret in such a SPAN after deleting across blocks.
        const selection = typeof window !== 'undefined' ? window.getSelection?.() : null;
        const ends = selection?.rangeCount
            ? [[selection.anchorNode, selection.anchorOffset], [selection.focusNode, selection.focusOffset]]
            : [];
        let movedSelection = false;

        this.editor.querySelectorAll('font, span').forEach(element => {
            if (isSyntaxHighlightToken(element) ||
                isTableStructureHandle(element) ||
                isInlineCodeCaretAnchor(element) ||
                isExcludedEditorUi(element) ||
                element.getAttribute('data-mdw-source-zero-width') === 'true' ||
                element.hasAttribute('data-mdw-escaped-character') ||
                (element.tagName === 'SPAN' && element.hasAttribute('data-mdw-math')) ||
                isCodeBlockToolbarPart(element)) {
                return;
            }

            const parent = element.parentNode;
            if (!parent) return;

            const index = Array.prototype.indexOf.call(parent.childNodes, element);
            for (const end of ends) {
                if (end[0] === element) {
                    end[0] = parent;
                    end[1] += index;
                    movedSelection = true;
                } else if (end[0] === parent && end[1] > index) {
                    end[1] += element.childNodes.length - 1;
                } else if (end[0] && element.contains(end[0])) {
                    movedSelection = true;
                }
            }
            while (element.firstChild) {
                parent.insertBefore(element.firstChild, element);
            }
            element.remove();
            cleaned = true;
        });
        if (movedSelection) {
            selection.setBaseAndExtent(...ends[0], ...ends[1]);
        }

        // 連続するテキストノードを結合（正規化）
        if (cleaned) {
            this.editor.normalize();
        }

        return cleaned;
    }
}

// Made with Bob
