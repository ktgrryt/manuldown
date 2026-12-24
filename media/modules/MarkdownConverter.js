// @ts-nocheck
/**
 * Markdown変換モジュール
 * Markdown構文をHTMLに変換する機能を提供
 */

export class MarkdownConverter {
    constructor(editor, domUtils, options = {}) {
        this.editor = editor;
        this.domUtils = domUtils;
        this.applyImageSourcePolicy = typeof options.applyImageSourcePolicy === 'function'
            ? options.applyImageSourcePolicy
            : null;
        this.sanitizeLinkHref = typeof options.sanitizeLinkHref === 'function'
            ? options.sanitizeLinkHref
            : null;
        this.beforeChange = typeof options.beforeChange === 'function'
            ? options.beforeChange
            : null;
        this.afterChange = typeof options.afterChange === 'function'
            ? options.afterChange
            : null;
    }

    notifyBeforeChange() {
        this.beforeChange?.();
    }

    notifyAfterChange(notifyCallback) {
        if (notifyCallback) notifyCallback();
        this.afterChange?.();
    }

    isIgnorableText(text) {
        return (text || '').replace(/[^\S\uFEFF]/g, '') === '';
    }

    trimBoundaryNodes(nodes, { trimLeadingBreak = false, trimTrailingBreak = false } = {}) {
        if (!Array.isArray(nodes) || nodes.length === 0) return;

        if (trimLeadingBreak) {
            while (nodes.length > 0) {
                const first = nodes[0];
                if (first.nodeType === Node.TEXT_NODE && this.isIgnorableText(first.textContent || '')) {
                    nodes.shift();
                    continue;
                }
                if (first.nodeType === Node.ELEMENT_NODE && first.tagName === 'BR') {
                    nodes.shift();
                    continue;
                }
                break;
            }
        }

        if (trimTrailingBreak) {
            while (nodes.length > 0) {
                const last = nodes[nodes.length - 1];
                if (last.nodeType === Node.TEXT_NODE && this.isIgnorableText(last.textContent || '')) {
                    nodes.pop();
                    continue;
                }
                if (last.nodeType === Node.ELEMENT_NODE && last.tagName === 'BR') {
                    nodes.pop();
                    continue;
                }
                break;
            }
        }
    }

    hasMeaningfulNodes(nodes) {
        if (!Array.isArray(nodes) || nodes.length === 0) return false;
        return nodes.some((node) => {
            if (!node) return false;
            if (node.nodeType === Node.TEXT_NODE) {
                return !this.isIgnorableText(node.textContent || '');
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return false;
            return node.tagName !== 'BR';
        });
    }

    isInsideCode(node) {
        let current = node && node.nodeType === Node.ELEMENT_NODE ? node : node && node.parentNode;
        while (current && current !== this.editor) {
            if (current.tagName === 'CODE' || current.tagName === 'PRE') {
                return true;
            }
            current = current.parentNode;
        }
        return false;
    }

    /**
     * Whether textNode starts a line of its block: only ignorable text, or a
     * <br> that ends the previous line, precedes it in a block-level parent.
     * Text inside inline formatting, or after other content, never does.
     */
    isAtLineStart(textNode) {
        const parent = textNode && textNode.parentNode;
        if (!parent) return false;
        if (parent !== this.editor && !/^(?:P|DIV|LI|H[1-6]|BLOCKQUOTE|TD|TH)$/.test(parent.tagName || '')) {
            return false;
        }
        for (let sibling = textNode.previousSibling; sibling; sibling = sibling.previousSibling) {
            if (sibling.nodeType === Node.TEXT_NODE) {
                if (!this.isIgnorableText(sibling.textContent || '')) return false;
                continue;
            }
            if (sibling.nodeType === Node.ELEMENT_NODE) {
                return sibling.tagName === 'BR';
            }
        }
        return true;
    }

    /** Like isAtLineStart, but also no <br> may precede textNode. */
    isAtBlockStart(textNode) {
        if (!this.isAtLineStart(textNode)) return false;
        for (let sibling = textNode.previousSibling; sibling; sibling = sibling.previousSibling) {
            if (sibling.nodeType === Node.ELEMENT_NODE) return false;
        }
        return true;
    }

    _isDocumentStartFrontMatterLine(node) {
        if (!this.editor || !node || !this.editor.contains(node)) return false;
        const element = node.nodeType === 1 ? node : node.parentElement;
        if (!element || !this.editor.contains(element)) return false;
        if (element.closest('pre, code, td, th, li, blockquote, h1, h2, h3, h4, h5, h6, [data-mdw-callout], [data-mdw-footnote-definition], [data-mdw-toc], [contenteditable="false"]')) {
            return false;
        }
        let directChild = node;
        while (directChild && directChild.parentNode !== this.editor) {
            directChild = directChild.parentNode;
        }
        if (!directChild) return false;
        const isIgnorable = (candidate) => {
            if (!candidate) return true;
            if (candidate.nodeType === 3) {
                return (candidate.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') === '';
            }
            if (candidate.nodeType === 1) {
                if (candidate.getAttribute('data-exclude-from-markdown') === 'true' ||
                    candidate.getAttribute('aria-hidden') === 'true' ||
                    candidate.classList?.contains('md-table-insert-line')) {
                    return true;
                }
                if (candidate.getAttribute('data-mdw-code-gap') === 'true' &&
                    (candidate.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') === '') {
                    return true;
                }
            }
            return false;
        };
        for (let sibling = directChild.previousSibling; sibling; sibling = sibling.previousSibling) {
            if (!isIgnorable(sibling)) return false;
        }
        let current = node;
        while (current && current !== directChild) {
            for (let prev = current.previousSibling; prev; prev = prev.previousSibling) {
                if (!isIgnorable(prev)) return false;
            }
            current = current.parentNode;
        }
        return true;
    }

    /**
     * Replace the line that textNode starts with blockElement without touching
     * the rest of its parent: other lines of a paragraph become paragraphs of
     * their own, and a parent is only replaced when textNode is all it holds.
     */
    replaceLineWithBlock(textNode, blockElement) {
        const parent = textNode.parentElement;
        if (!parent || parent === this.editor) {
            textNode.parentNode.replaceChild(blockElement, textNode);
            return;
        }
        if (this.splitParagraphAndInsertBlock(textNode, blockElement)) {
            return;
        }
        const otherNodes = Array.from(parent.childNodes).filter((node) => node !== textNode);
        if (/^(?:P|DIV|H[1-6])$/.test(parent.tagName) && !this.hasMeaningfulNodes(otherNodes)) {
            parent.replaceWith(blockElement);
            return;
        }
        textNode.parentNode.replaceChild(blockElement, textNode);
    }

    /** Move the nodes that follow textNode in its parent to the end of target. */
    moveContentAfter(textNode, target) {
        let node = textNode.nextSibling;
        while (node) {
            const next = node.nextSibling;
            target.appendChild(node);
            node = next;
        }
    }

    /** Collect the inline content after a marker without crossing a line. */
    getLineContentAfter(textNode) {
        const nodes = [];
        let node = textNode.nextSibling;
        while (node) {
            if (node.nodeType === Node.ELEMENT_NODE &&
                (node.tagName === 'BR' || this.domUtils.isBlockElement(node) ||
                    ['UL', 'OL', 'TABLE', 'HR'].includes(node.tagName))) {
                break;
            }
            nodes.push(node);
            node = node.nextSibling;
        }
        return nodes;
    }

    /** Keep inline content after a typed block marker in its new block. */
    moveLineContentAfter(textNode, target) {
        this.getLineContentAfter(textNode).forEach(node => target.appendChild(node));
    }

    /**
     * A marker typed at the start of an existing list item only removes the
     * marker (and adds a checkbox for "[ ]"): the item keeps its other inline
     * content and nested lists. Returns the text node that holds the item text.
     */
    stripItemStartMarker(textNode, itemText, isTaskItem = false, taskChecked = false) {
        const directParent = textNode.parentNode;
        const listItem = this.domUtils.getParentElement(textNode, 'LI') || directParent;
        const replacement = document.createTextNode(itemText);
        textNode.replaceWith(replacement);
        if (isTaskItem && listItem) {
            const hasCheckbox = Array.from(listItem.children).some(
                (child) => child.tagName === 'INPUT' && child.type === 'checkbox'
            );
            if (!hasCheckbox) {
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                if (taskChecked) {
                    checkbox.checked = true;
                    checkbox.setAttribute('checked', '');
                }
                this.domUtils.unwrapItemText(listItem);
                if (replacement.parentNode === listItem) {
                    listItem.insertBefore(checkbox, replacement);
                } else {
                    listItem.insertBefore(checkbox, listItem.firstChild);
                }
            }
        }
        return replacement;
    }

    splitParagraphAndInsertBlock(textNode, blockElement) {
        const parent = textNode && textNode.parentElement;
        if (!parent || parent.tagName !== 'P') return false;
        const parentContainer = parent.parentNode;
        if (!parentContainer) return false;

        const beforeNodes = [];
        const afterNodes = [];
        let passedTarget = false;
        Array.from(parent.childNodes).forEach((node) => {
            if (node === textNode) {
                passedTarget = true;
                return;
            }
            if (passedTarget) {
                afterNodes.push(node);
            } else {
                beforeNodes.push(node);
            }
        });

        if (beforeNodes.length === 0 && afterNodes.length === 0) {
            return false;
        }

        this.trimBoundaryNodes(beforeNodes, { trimTrailingBreak: true });
        this.trimBoundaryNodes(afterNodes, { trimLeadingBreak: true });

        const beforeHasMeaningful = this.hasMeaningfulNodes(beforeNodes);
        const afterHasMeaningful = this.hasMeaningfulNodes(afterNodes);

        const beforeParagraph = beforeHasMeaningful ? document.createElement('p') : null;
        const afterParagraph = afterHasMeaningful ? document.createElement('p') : null;

        if (beforeParagraph) {
            beforeNodes.forEach((node) => beforeParagraph.appendChild(node));
        }
        if (afterParagraph) {
            afterNodes.forEach((node) => afterParagraph.appendChild(node));
        }

        if (!passedTarget) {
            return false;
        }

        textNode.remove();
        parentContainer.insertBefore(blockElement, parent);
        if (beforeParagraph) {
            parentContainer.insertBefore(beforeParagraph, blockElement);
        }
        if (afterParagraph) {
            if (blockElement.nextSibling) {
                parentContainer.insertBefore(afterParagraph, blockElement.nextSibling);
            } else {
                parentContainer.appendChild(afterParagraph);
            }
        }
        parent.remove();
        return true;
    }

    /**
     * 隣接する同じタイプのリストをマージする
     * @param {HTMLElement} listElement - マージ対象のリスト要素(UL/OL)
     * @returns {HTMLElement} マージ後のリスト要素
     */
    mergeAdjacentLists(listElement) {
        if (!listElement) return listElement;
        const tagName = listElement.tagName;
        // An explicit start belongs to a separate ordered list unless it
        // continues the preceding sequence. Merging it would discard that number.
        const canMerge = (left, right) => tagName !== 'OL' || !right.hasAttribute('start') ||
            Number(right.getAttribute('start')) === Number(left.getAttribute('start') || 1) + left.children.length;

        // 前の兄弟とマージ
        const prev = listElement.previousElementSibling;
        if (prev && prev.tagName === tagName && canMerge(prev, listElement)) {
            while (listElement.firstChild) {
                prev.appendChild(listElement.firstChild);
            }
            listElement.remove();
            listElement = prev;
        }

        // 次の兄弟とマージ
        const next = listElement.nextElementSibling;
        if (next && next.tagName === tagName && canMerge(listElement, next)) {
            while (next.firstChild) {
                listElement.appendChild(next.firstChild);
            }
            next.remove();
        }

        return listElement;
    }

    /**
     * 指定位置のMarkdown記号がバックスラッシュでエスケープされているか判定
     * @param {string} text - 判定対象テキスト
     * @param {number} markerIndex - 記号の開始インデックス
     * @returns {boolean} エスケープされている場合true
     */
    isEscapedAt(text, markerIndex) {
        if (typeof text !== 'string' || markerIndex <= 0 || markerIndex > text.length) {
            return false;
        }

        let backslashCount = 0;
        for (let i = markerIndex - 1; i >= 0 && text[i] === '\\'; i--) {
            backslashCount++;
        }

        return backslashCount % 2 === 1;
    }

    /** Find the outer closing parenthesis, keeping URL/title parentheses literal. */
    findMarkdownLinkTargetEnd(text, targetStart) {
        let destinationStart = targetStart;
        while (text[destinationStart] === ' ' || text[destinationStart] === '\t') {
            destinationStart++;
        }
        let depth = 1;
        let angle = text[destinationStart] === '<';
        let quote = null;
        for (let index = destinationStart; index < text.length; index++) {
            const character = text[index];
            if (character === '\n') break;
            if (character === '\\') {
                index++;
                continue;
            }
            if (angle) {
                if (character === '>') angle = false;
            } else if (quote) {
                if (character === quote) quote = null;
            } else if ((character === '"' || character === "'") && /\s/.test(text[index - 1] || '')) {
                quote = character;
            } else if (character === '(') {
                depth++;
            } else if (character === ')' && --depth === 0) {
                return index;
            }
        }
        return -1;
    }

    /**
     * Keep unfinished code and link targets as text. Otherwise an inner shortcut
     * splits their text node before the enclosing construct can be recognized.
     * Scan in source order so a URL inside code, or backticks in a link title,
     * belong to the enclosing construct rather than starting another shortcut.
     */
    getInlineSyntaxAtCursor(text) {
        const linkOpening = /(!?)\[((?:\\[^\n]|[^\]\\\n])*)\]\(/y;
        for (let index = 0; index < text.length;) {
            if (text[index] === '\\') {
                index += 2;
                continue;
            }
            if (text[index] === '$' && text[index - 1] !== '$') {
                // TeX owns literal backticks. Once its closing dollar arrives,
                // leave the complete formula to the existing math shortcut.
                const math = text.slice(index).match(/^\$([^$\s](?:[^$]*[^$\s\\])?)\$/);
                if (math) {
                    index += math[0].length;
                    continue;
                }
            }
            if (text[index] === '`') {
                const start = index;
                while (text[index] === '`') index++;
                const contentStart = index;
                const delimiterLength = contentStart - start;
                let closingStart = text.indexOf('`', contentStart);
                while (closingStart !== -1) {
                    let closingEnd = closingStart;
                    while (text[closingEnd] === '`') closingEnd++;
                    if (closingEnd - closingStart === delimiterLength) {
                        index = closingEnd;
                        break;
                    }
                    closingStart = text.indexOf('`', closingEnd);
                }
                if (closingStart === -1) return { kind: 'code', incomplete: true, start };
                if (index === text.length) {
                    return { kind: 'code', start, contentStart, contentEnd: closingStart };
                }
                continue;
            }
            if (text[index] === '[' || text[index] === '!') {
                linkOpening.lastIndex = index;
                if (linkOpening.exec(text)) {
                    const end = this.findMarkdownLinkTargetEnd(text, linkOpening.lastIndex);
                    if (end === -1) return { kind: 'link', incomplete: true, start: index };
                    if (end === text.length - 1) return { kind: 'link', start: index };
                    index = end + 1;
                    continue;
                }
            }
            index++;
        }
        return null;
    }

    /** Match a link ending at the caret, after its outer parentheses close. */
    matchMarkdownLinkAtCursor(text, image = false) {
        if (!text.endsWith(')')) return null;
        const opening = /(!?)\[((?:\\[^\n]|[^\]\\\n])*)\]\(/g;
        let match;
        while ((match = opening.exec(text))) {
            if (!!match[1] !== image || this.isEscapedAt(text, match.index)) continue;
            const targetStart = opening.lastIndex;
            const end = this.findMarkdownLinkTargetEnd(text, targetStart);
            if (end === text.length - 1) {
                const result = [text.slice(match.index), match[2], text.slice(targetStart, end)];
                result.index = match.index;
                return result;
            }
        }
        return null;
    }

    /**
     * 入力直後の "\*" のような単一エスケープを表示上の記号へ反映する
     * (例: "\*" -> "*")
     * @param {Text} textNode
     * @param {number} cursorOffset
     * @param {Selection} selection
     * @param {Function} notifyCallback
     * @returns {boolean} 変換が行われた場合true
     */
    applySingleCharacterEscapeAtCursor(textNode, cursorOffset, selection, notifyCallback) {
        if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return false;
        if (typeof cursorOffset !== 'number' || cursorOffset <= 1) return false;

        // コード内ではMarkdownエスケープを自動反映しない
        const inCode = !!this.domUtils.getParentElement(textNode, 'CODE');
        if (inCode) return false;

        const rawText = textNode.textContent || '';
        if (cursorOffset > rawText.length) return false;

        const markerIndex = cursorOffset - 1;
        const marker = rawText[markerIndex];

        // Markdownでエスケープ対象になりやすい記号のみ対象にする
        if (!/[`*_{}\[\]()#+.!|>~-]/.test(marker)) {
            return false;
        }

        // 直前がバックスラッシュ1個のときだけ "\*" -> "*" を適用
        if (rawText[markerIndex - 1] !== '\\') return false;
        if (markerIndex - 2 >= 0 && rawText[markerIndex - 2] === '\\') return false;

        // Keep the escaped character separate from text subsequently typed at
        // its right. Otherwise the next space turns an escaped "\-" into a list.
        const fragment = document.createDocumentFragment();
        const before = rawText.slice(0, markerIndex - 1);
        if (before) fragment.appendChild(document.createTextNode(before));
        const literal = document.createElement('span');
        literal.setAttribute('data-mdw-escaped-character', 'true');
        literal.textContent = marker;
        fragment.appendChild(literal);
        const after = document.createTextNode(rawText.slice(cursorOffset));
        fragment.appendChild(after);
        this.notifyBeforeChange();
        textNode.replaceWith(fragment);

        const range = document.createRange();
        range.setStart(after, 0);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);

        this.notifyAfterChange(notifyCallback);
        return true;
    }

    /**
     * Markdown構文をHTMLに変換
     * @param {Function} notifyCallback - 変更を通知するコールバック
     * @returns {boolean} 変換が実行された場合true、それ以外はfalse
     */
    /**
     * @param {Function} notifyCallback
     * @param {Object} [options]
     * @param {string|null} [options.insertedText] - Text the triggering input
     *   (keystroke or IME commit) inserted before the caret, when known.
     */
    convertMarkdownSyntax(notifyCallback, options = {}) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return false;

        const range = selection.getRangeAt(0);
        const container = range.commonAncestorContainer;
        let textNode = container.nodeType === 3 ? container : null;
        let cursorOffset = null;
        const isMeaningfulTextNode = (node) => {
            if (!node || node.nodeType !== 3) return false;
            return !this.isIgnorableText(node.textContent || '');
        };
        const findDirectTextNode = (element) => {
            if (!element) return null;
            const walker = document.createTreeWalker(
                element,
                NodeFilter.SHOW_TEXT,
                {
                    acceptNode: (node) => {
                        if (!isMeaningfulTextNode(node)) {
                            return NodeFilter.FILTER_SKIP;
                        }
                        let parent = node.parentElement;
                        while (parent && parent !== element) {
                            if (parent.tagName === 'UL' || parent.tagName === 'OL') {
                                return NodeFilter.FILTER_REJECT;
                            }
                            parent = parent.parentElement;
                        }
                        return NodeFilter.FILTER_ACCEPT;
                    }
                }
            );
            return walker.nextNode();
        };

        if (textNode) {
            cursorOffset = range.startOffset;
        } else if (container.nodeType === 1) {
            const childNodes = container.childNodes;
            const before = range.startOffset > 0 ? childNodes[range.startOffset - 1] : null;
            const after = childNodes[range.startOffset] || null;

            if (before && before.nodeType === Node.TEXT_NODE && isMeaningfulTextNode(before)) {
                textNode = before;
                cursorOffset = before.textContent.length;
            } else if (after && after.nodeType === Node.TEXT_NODE && isMeaningfulTextNode(after)) {
                textNode = after;
                cursorOffset = 0;
            } else if (before && before.nodeType === Node.ELEMENT_NODE) {
                textNode = this.domUtils.getLastTextNode(before);
                if (textNode) {
                    cursorOffset = textNode.textContent.length;
                }
            } else if (after && after.nodeType === Node.ELEMENT_NODE) {
                textNode = this.domUtils.getFirstTextNode(after);
                if (textNode) {
                    cursorOffset = 0;
                }
            }
        }

        if ((!textNode || !isMeaningfulTextNode(textNode)) && container.nodeType === 1) {
            const fallbackNode = findDirectTextNode(container);
            if (fallbackNode) {
                textNode = fallbackNode;
                cursorOffset = fallbackNode === range.startContainer ? range.startOffset : fallbackNode.textContent.length;
            }
        }

        if (!textNode || textNode.nodeType !== 3 || cursorOffset === null) return false;

        // Code holds literal text; what is typed there is never formatting.
        if (this.isInsideCode(textNode) || textNode.parentElement?.closest('[data-mdw-escaped-character]')) return false;

        const rawText = textNode.textContent || '';
        const inlineSyntax = this.getInlineSyntaxAtCursor(rawText.slice(0, cursorOffset));
        // A first backtick can also be the first content after "# ", "- ",
        // "3. " or "> ". Let that existing block shortcut create its container
        // before keeping the following code content literal.
        const beginsBlockContent = inlineSyntax?.kind === 'code' && inlineSyntax.incomplete &&
            cursorOffset === inlineSyntax.start + 1 &&
            /^(?:\s*#{1,6}\s+|\s*[-*]\s+|\s*\d+\.\s+|\s*>\s+)$/.test(rawText.slice(0, inlineSyntax.start));
        if (inlineSyntax?.incomplete && !beginsBlockContent) return false;
        if (inlineSyntax?.kind === 'code' && !inlineSyntax.incomplete) {
            // A caret inside a longer delimiter run must not close a shorter one.
            if (rawText[cursorOffset] === '`') return false;
            let codeText = rawText.slice(inlineSyntax.contentStart, inlineSyntax.contentEnd)
                .replace(/\r\n?|\n/g, ' ')
                .replace(/ /g, ' ');
            if (codeText.startsWith(' ') && codeText.endsWith(' ') && /[^ ]/.test(codeText)) {
                codeText = codeText.slice(1, -1);
            }
            const fragment = document.createDocumentFragment();
            const beforeText = rawText.slice(0, inlineSyntax.start);
            if (beforeText) fragment.appendChild(document.createTextNode(beforeText));
            const code = document.createElement('code');
            code.textContent = codeText;
            fragment.appendChild(code);
            const spacer = document.createTextNode('');
            fragment.appendChild(spacer);
            const afterText = rawText.slice(cursorOffset);
            if (afterText) fragment.appendChild(document.createTextNode(afterText));
            this.notifyBeforeChange();
            textNode.replaceWith(fragment);
            const newRange = document.createRange();
            newRange.setStart(spacer, 0);
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            this.notifyAfterChange(notifyCallback);
            return true;
        }
        if (this.applySingleCharacterEscapeAtCursor(textNode, cursorOffset, selection, notifyCallback)) {
            return true;
        }
        // NBSP is user whitespace (also inserted by Chromium for consecutive
        // spaces). Match and slice the original text so both content and caret
        // offsets survive a shortcut. JavaScript's \s already recognizes NBSP.
        const isInTableCell = !!(
            this.domUtils.getParentElement(textNode, 'TD') ||
            this.domUtils.getParentElement(textNode, 'TH')
        );
        const isInListItem = !!this.domUtils.getParentElement(textNode, 'LI');
        const isInHeading = !!(
            this.domUtils.getParentElement(textNode, 'H1') ||
            this.domUtils.getParentElement(textNode, 'H2') ||
            this.domUtils.getParentElement(textNode, 'H3') ||
            this.domUtils.getParentElement(textNode, 'H4') ||
            this.domUtils.getParentElement(textNode, 'H5') ||
            this.domUtils.getParentElement(textNode, 'H6')
        );

        // Block shortcuts ("# ", "- ", "1. ", "> ", "---") apply only to a
        // marker at the start of a line that the user has just typed: removing
        // the inserted text must leave the marker alone before the caret. Text
        // such as an escaped "\# title", or " - " later in a line, stays text.
        const toMarkerText = (value) => String(value || '')
            .replace(/ /g, ' ');
        const textBeforeCaret = toMarkerText(rawText.slice(0, cursorOffset));
        const insertedText = typeof options.insertedText === 'string'
            ? toMarkerText(options.insertedText)
            : null;
        const blockMarkerTyped = (markerOnlyPattern, { requireBlockStart = false } = {}) => {
            const atStart = requireBlockStart
                ? this.isAtBlockStart(textNode)
                : this.isAtLineStart(textNode);
            if (!atStart) return false;
            if (insertedText === null) return true;
            if (!textBeforeCaret.endsWith(insertedText)) return false;
            return markerOnlyPattern.test(textBeforeCaret) ||
                markerOnlyPattern.test(textBeforeCaret.slice(0, textBeforeCaret.length - insertedText.length));
        };

        // 見出し構文をチェック（行頭）
        const headingMatch = rawText.match(/^\s*(#{1,6})\s+(.*)$/);
        if (!isInTableCell && !isInListItem && headingMatch &&
            (headingMatch[2] !== '' || this.hasMeaningfulNodes(this.getLineContentAfter(textNode))) &&
            blockMarkerTyped(/^\s*#{1,6}\s+$/)) {
            const level = headingMatch[1].length;
            const content = headingMatch[2];
            const headingTag = 'h' + level;

            const heading = document.createElement(headingTag);
            const textContent = document.createTextNode(content);
            heading.appendChild(textContent);
            this.notifyBeforeChange();
            this.moveLineContentAfter(textNode, heading);

            this.replaceLineWithBlock(textNode, heading);

            // カーソル位置を復元
            const newRange = document.createRange();
            if (textContent) {
                const markerLength = headingMatch[0].length - content.length;
                const newOffset = Math.min(content.length, cursorOffset - markerLength);
                newRange.setStart(textContent, Math.max(0, newOffset));
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);
            }

            this.notifyAfterChange(notifyCallback);
            return true;
        }

        // 太字構文をチェック **text**
        // As in CommonMark, the text inside the delimiters must not start or
        // end with whitespace ("5 * 3 *" stays text). Do not consume "***text**"
        // before the user finishes typing "***text***".
        const boldMatch = rawText.match(/(?<!\*)\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/);
        if (boldMatch && cursorOffset === rawText.length) {
            const boldStart = rawText.length - boldMatch[0].length;
            const boldClosingStart = rawText.length - 2;
            const boldIsEscaped =
                this.isEscapedAt(rawText, boldStart) ||
                this.isEscapedAt(rawText, boldClosingStart);
            if (boldIsEscaped) {
                // 明示的にエスケープされた "**" は装飾へ変換しない
            } else {
                const beforeText = rawText.slice(0, boldStart);
                const boldText = rawText.slice(boldStart + 2, boldClosingStart);

                const fragment = document.createDocumentFragment();

                if (beforeText) {
                    fragment.appendChild(document.createTextNode(beforeText));
                }

                const strong = document.createElement('strong');
                strong.textContent = boldText;
                fragment.appendChild(strong);

                // 後ろにスペースを追加
                const spacer = document.createTextNode(' ');
                fragment.appendChild(spacer);

                this.notifyBeforeChange();
                textNode.parentNode.replaceChild(fragment, textNode);

                // 太字テキストの後にカーソルを設定
                // (the fragment is empty once inserted, so keep the spacer node)
                const newRange = document.createRange();
                newRange.setStart(spacer, 1);
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);

                this.notifyAfterChange(notifyCallback);
                return true;
            }
        }

        // イタリック構文をチェック *text*
        const italicMatch = rawText.match(/(?<!\*)\*([^*\s](?:[^*]*[^*\s])?)\*(?!\*)$/);
        if (italicMatch && cursorOffset === rawText.length) {
            const italicStart = rawText.length - italicMatch[0].length;
            const italicClosingStart = rawText.length - 1;
            const italicIsEscaped =
                this.isEscapedAt(rawText, italicStart) ||
                this.isEscapedAt(rawText, italicClosingStart);
            if (italicIsEscaped) {
                // 明示的にエスケープされた "*" は装飾へ変換しない
            } else {
                const beforeText = rawText.slice(0, italicStart);
                const italicText = rawText.slice(italicStart + 1, italicClosingStart);

                const fragment = document.createDocumentFragment();

                if (beforeText) {
                    fragment.appendChild(document.createTextNode(beforeText));
                }

                const em = document.createElement('em');
                em.textContent = italicText;
                fragment.appendChild(em);

                // 後ろにスペースを追加
                const spacer = document.createTextNode(' ');
                fragment.appendChild(spacer);

                this.notifyBeforeChange();
                textNode.parentNode.replaceChild(fragment, textNode);

                // イタリックテキストの後にカーソルを設定
                // (the fragment is empty once inserted, so keep the spacer node)
                const newRange = document.createRange();
                newRange.setStart(spacer, 1);
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);

                this.notifyAfterChange(notifyCallback);
                return true;
            }
        }

        // 取り消し線構文をチェック ~~text~~（カーソル直前の範囲で判定）
        const beforeCursorText = rawText.slice(0, cursorOffset);
        const strikeMatch = beforeCursorText.match(/(?<!~)~~([^~\s](?:[^~]*[^~\s])?)~~(\s*)$/);
        if (strikeMatch) {
            const matchedText = strikeMatch[0];
            const trailingSpace = strikeMatch[2] || '';
            const strikeStart = beforeCursorText.length - matchedText.length;
            const strikeClosingStart = beforeCursorText.length - trailingSpace.length - 2;
            const strikeIsEscaped =
                this.isEscapedAt(beforeCursorText, strikeStart) ||
                this.isEscapedAt(beforeCursorText, strikeClosingStart);
            if (strikeIsEscaped) {
                // 明示的にエスケープされた "~~" は装飾へ変換しない
            } else {
                const strikeText = rawText.slice(strikeStart + 2, strikeClosingStart);
                const beforeText = rawText.slice(0, strikeStart);
                const afterText = rawText.slice(cursorOffset);

                const fragment = document.createDocumentFragment();

                if (beforeText) {
                    fragment.appendChild(document.createTextNode(beforeText));
                }

                const del = document.createElement('del');
                del.textContent = strikeText;
                fragment.appendChild(del);

                const spacerText = trailingSpace !== '' ? trailingSpace : ' ';
                const spacerNode = document.createTextNode(spacerText);
                fragment.appendChild(spacerNode);

                if (afterText) {
                    fragment.appendChild(document.createTextNode(afterText));
                }

                this.notifyBeforeChange();
                textNode.parentNode.replaceChild(fragment, textNode);

                // 取り消し線テキストの後にカーソルを設定
                const newRange = document.createRange();
                newRange.setStart(spacerNode, spacerNode.textContent.length);
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);

                this.notifyAfterChange(notifyCallback);
                return true;
            }
        }

        // インライン数式構文をチェック $tex$（閉じる "$" を入力した時）
        // As when the document is opened, the TeX must not start or end with
        // whitespace ("$5 and $" stays text), and "$$" never closes it.
        const mathMatch = insertedText === '$'
            ? beforeCursorText.match(/(^|[^$\\])\$((?:\\.|[^$\s\\])(?:\\.|[^$\\\r\n])*?)\$$/)
            : null;
        if (mathMatch && !/\s\$$/.test(mathMatch[0])) {
            const mathStart = beforeCursorText.length - mathMatch[0].length + mathMatch[1].length;
            const beforeText = rawText.slice(0, mathStart);
            const tex = rawText.slice(mathStart + 1, beforeCursorText.length - 1)
                .replace(/ /g, ' ');
            const afterText = rawText.slice(cursorOffset);

            const fragment = document.createDocumentFragment();
            if (beforeText) {
                fragment.appendChild(document.createTextNode(beforeText));
            }
            // MathManager renders the formula; the element itself holds the TeX.
            const formula = document.createElement('span');
            formula.className = 'mdw-math';
            formula.setAttribute('data-mdw-math', 'inline');
            formula.setAttribute('contenteditable', 'false');
            formula.textContent = tex;
            fragment.appendChild(formula);
            const spacer = document.createTextNode('');
            fragment.appendChild(spacer);
            if (afterText) {
                fragment.appendChild(document.createTextNode(afterText));
            }
            this.notifyBeforeChange();
            textNode.parentNode.replaceChild(fragment, textNode);

            const newRange = document.createRange();
            newRange.setStart(spacer, 0);
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);

            this.notifyAfterChange(notifyCallback);
            return true;
        }

        // 水平線構文をチェック --- (3つ以上のハイフンのみ)
        // 文書先頭1行目の "---" は Enter でフロントマター化できるよう待機する
        const hrMatch = rawText.match(/^-{3,}$/);
        const deferFrontMatterOpening =
            rawText === '---' && this._isDocumentStartFrontMatterLine(textNode);
        // An <hr> cannot live inside a list item or heading; there "---" stays text.
        if (!isInTableCell && !isInListItem && !isInHeading && !deferFrontMatterOpening && hrMatch && blockMarkerTyped(/^-{3,}$/)) {
            const hr = document.createElement('hr');

            this.notifyBeforeChange();
            this.replaceLineWithBlock(textNode, hr);

            // 水平線の後に新しい段落を作成してカーソルを移動
            const newParagraph = document.createElement('p');
            newParagraph.appendChild(document.createElement('br'));
            if (hr.nextSibling) {
                hr.parentNode.insertBefore(newParagraph, hr.nextSibling);
            } else {
                hr.parentNode.appendChild(newParagraph);
            }

            const newRange = document.createRange();
            newRange.setStart(newParagraph, 0);
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);

            this.notifyAfterChange(notifyCallback);
            return true;
        }

        // 順序なしリスト構文をチェック - item / - [ ] task
        const ulMatch = rawText.match(/^\s*[-*]\s+(.*)$/);
        if (
            !isInTableCell &&
            !isInHeading &&
            ulMatch &&
            blockMarkerTyped(/^\s*[-*]\s+(?:\[( |x|X)\]\s*)?$/, { requireBlockStart: isInListItem })
        ) {
            const rawContent = ulMatch[1] ?? '';
            const content = rawContent.trim() === '' ? '' : rawContent;
            const taskMatch = rawContent.match(/^\[( |x|X)\](.*)$/);
            const isTaskItem = !!(
                taskMatch &&
                (taskMatch[2] === '' || /^[ \u00A0]/.test(taskMatch[2] || ''))
            );
            const taskChecked = !!(isTaskItem && taskMatch[1].toLowerCase() === 'x');
            const taskText = isTaskItem
                ? (taskMatch[2] || '').replace(/^[ \u00A0]/, '')
                : '';
            const listText = isTaskItem ? taskText : content;

            const li = document.createElement('li');
            let textContentNode = null;
            if (isTaskItem) {
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                if (taskChecked) {
                    checkbox.checked = true;
                    checkbox.setAttribute('checked', '');
                }
                li.appendChild(checkbox);
                textContentNode = document.createTextNode(listText === '' ? '' : listText);
                li.appendChild(textContentNode);
            } else if (content) {
                li.textContent = content;
                textContentNode = li.firstChild;
            } else {
                textContentNode = document.createTextNode('');
                li.appendChild(textContentNode);
            }

            const parent = textNode.parentElement;
            const currentLi = this.domUtils.getParentElement(textNode, 'LI');
            const immediateParentList = currentLi ? currentLi.parentElement : null;
            let ul = immediateParentList && immediateParentList.tagName === 'UL' ? immediateParentList : null;

            this.notifyBeforeChange();
            if (!ul) {
                // OLの直下にいる場合、リストタイプを変換する（ネストしない）
                const existingOl = immediateParentList && immediateParentList.tagName === 'OL' ? immediateParentList : null;
                if (existingOl && currentLi) {
                    ul = document.createElement('ul');

                    const siblings = Array.from(existingOl.children);
                    const index = siblings.indexOf(currentLi);

                    existingOl.after(ul);

                    // 現在のLIの後ろにある兄弟要素を新しいOLに移動
                    const siblingsAfter = siblings.slice(index + 1);
                    if (siblingsAfter.length > 0) {
                        const newOl = document.createElement('ol');
                        siblingsAfter.forEach(s => newOl.appendChild(s));
                        ul.after(newOl);
                    }

                    this.moveContentAfter(textNode, li);
                    if (parent && parent !== currentLi && parent.parentElement === currentLi) {
                        let nextInLi = parent.nextSibling;
                        while (nextInLi) {
                            const nextSibling = nextInLi.nextSibling;
                            li.appendChild(nextInLi);
                            nextInLi = nextSibling;
                        }
                    }
                    currentLi.remove();
                    ul.appendChild(li);

                    if (existingOl.children.length === 0) {
                        existingOl.remove();
                    }
                } else {
                    ul = document.createElement('ul');
                    this.moveLineContentAfter(textNode, li);
                    this.replaceLineWithBlock(textNode, ul);
                    ul.appendChild(li);
                }
            } else {
                if (currentLi) {
                    textContentNode = this.stripItemStartMarker(textNode, listText, isTaskItem, taskChecked);
                } else {
                    textNode.parentNode.replaceChild(li, textNode);
                }
            }

            // 隣接する同タイプのリストをマージ
            this.mergeAdjacentLists(ul);

            // カーソル位置を復元
            const newRange = document.createRange();
            if (textContentNode) {
                const markerLength = ulMatch[0].length - listText.length;
                const newOffset = Math.min(listText.length, Math.max(0, cursorOffset - markerLength));
                newRange.setStart(textContentNode, isTaskItem && listText.length === 0 ? 0 : newOffset);
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);
            }

            this.notifyAfterChange(notifyCallback);
            return true;
        }

        // "- " has already become a list item when the "[ ] " of "- [ ] task" is typed.
        const taskMarkerMatch = insertedText !== null && isInListItem && !isInTableCell && !isInHeading
            ? rawText.match(/^\s*\[( |x|X)\]\s+(.*)$/)
            : null;
        if (taskMarkerMatch && blockMarkerTyped(/^\s*\[[ xX]\]\s+$/, { requireBlockStart: true })) {
            const [marker, state, taskText] = taskMarkerMatch;
            this.notifyBeforeChange();
            const itemText = this.stripItemStartMarker(textNode, taskText, true, state !== ' ');
            const newRange = document.createRange();
            newRange.setStart(itemText, Math.max(0, cursorOffset - (marker.length - taskText.length)));
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            this.notifyAfterChange(notifyCallback);
            return true;
        }

        // 順序付きリスト構文をチェック 1. item
        const olMatch = rawText.match(/^\s*(\d+)\.\s+(.*)$/);
        if (
            !isInTableCell &&
            !isInHeading &&
            olMatch &&
            blockMarkerTyped(/^\s*\d+\.\s+$/, { requireBlockStart: isInListItem })
        ) {
            const startNumber = Number(olMatch[1]);
            const rawContent = olMatch[2] ?? '';
            const content = rawContent.trim() === '' ? '' : rawContent;

            const li = document.createElement('li');
            let textContentNode = null;
            if (content) {
                li.textContent = content;
                textContentNode = li.firstChild;
            } else {
                textContentNode = document.createTextNode('');
                li.appendChild(textContentNode);
            }

            const parent = textNode.parentElement;
            const currentLi = this.domUtils.getParentElement(textNode, 'LI');
            const immediateParentList = currentLi ? currentLi.parentElement : null;
            let ol = immediateParentList && immediateParentList.tagName === 'OL' ? immediateParentList : null;
            const isNewList = !ol;

            this.notifyBeforeChange();
            if (!ol) {
                // ULの直下にいる場合、リストタイプを変換する（ネストしない）
                const existingUl = immediateParentList && immediateParentList.tagName === 'UL' ? immediateParentList : null;
                if (existingUl && currentLi) {
                    ol = document.createElement('ol');

                    const siblings = Array.from(existingUl.children);
                    const index = siblings.indexOf(currentLi);

                    existingUl.after(ol);

                    // 現在のLIの後ろにある兄弟要素を新しいULに移動
                    const siblingsAfter = siblings.slice(index + 1);
                    if (siblingsAfter.length > 0) {
                        const newUl = document.createElement('ul');
                        siblingsAfter.forEach(s => newUl.appendChild(s));
                        ol.after(newUl);
                    }

                    this.moveContentAfter(textNode, li);
                    if (parent && parent !== currentLi && parent.parentElement === currentLi) {
                        let nextInLi = parent.nextSibling;
                        while (nextInLi) {
                            const nextSibling = nextInLi.nextSibling;
                            li.appendChild(nextInLi);
                            nextInLi = nextSibling;
                        }
                    }
                    currentLi.remove();
                    ol.appendChild(li);

                    if (existingUl.children.length === 0) {
                        existingUl.remove();
                    }
                } else {
                    ol = document.createElement('ol');
                    this.moveLineContentAfter(textNode, li);
                    this.replaceLineWithBlock(textNode, ol);
                    ol.appendChild(li);
                }
            } else {
                if (currentLi) {
                    textContentNode = this.stripItemStartMarker(textNode, content);
                } else {
                    textNode.parentNode.replaceChild(li, textNode);
                }
            }

            if (isNewList && startNumber !== 1) {
                ol.setAttribute('start', String(startNumber));
            }

            // 隣接する同タイプのリストをマージ
            this.mergeAdjacentLists(ol);

            // カーソル位置を復元
            const newRange = document.createRange();
            if (textContentNode) {
                const markerLength = olMatch[0].length - content.length;
                const newOffset = Math.min(content.length, Math.max(0, cursorOffset - markerLength));
                newRange.setStart(textContentNode, newOffset);
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);
            }

            this.notifyAfterChange(notifyCallback);
            return true;
        }

        // 引用構文をチェック > text（テキストが必要）
        const blockquoteMatch = rawText.match(/^\s*>\s+(.*)$/);
        if (!isInTableCell && !isInListItem && this.domUtils.getQuoteDepth(textNode) < 1 && blockquoteMatch &&
            (blockquoteMatch[1] !== '' || this.hasMeaningfulNodes(this.getLineContentAfter(textNode))) &&
            blockMarkerTyped(/^\s*>\s+$/)) {
            const content = blockquoteMatch[1];

            const blockquote = document.createElement('blockquote');
            const p = document.createElement('p');
            const textContentNode = document.createTextNode(content);
            p.appendChild(textContentNode);
            this.notifyBeforeChange();
            this.moveLineContentAfter(textNode, p);
            blockquote.appendChild(p);

            this.replaceLineWithBlock(textNode, blockquote);
            this.domUtils.mergeAdjacentBlockquotes?.(blockquote, selection);

            // カーソル位置を復元
            const newRange = document.createRange();
            if (textContentNode) {
                const markerLength = blockquoteMatch[0].length - content.length;
                const newOffset = Math.min(content.length, Math.max(0, cursorOffset - markerLength));
                newRange.setStart(textContentNode, newOffset);
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);
            }

            this.notifyAfterChange(notifyCallback);
            return true;
        }

        // URL自動リンク化をチェック（URLの後にスペースで確定）
        const textBeforeCursor = rawText.slice(0, cursorOffset);

        // Markdown画像構文をチェック ![alt](src)
        const markdownImageMatch = this.matchMarkdownLinkAtCursor(textBeforeCursor, true);
        if (markdownImageMatch) {
            const matchIndex = markdownImageMatch.index ?? -1;
            const isEscapedImageSyntax = this.isEscapedAt(textBeforeCursor, matchIndex);
            if (!isEscapedImageSyntax) {
                const alt = (markdownImageMatch[1] || '')
                    .replace(/\\\]/g, ']')
                    .replace(/\\\[/g, '[');
                const rawTarget = (markdownImageMatch[2] || '').trim();
                const targetMatch = rawTarget.match(/^(<[^>]+>|[^\s]+)(?:\s+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'))?$/);
                const title = targetMatch?.[2] ?? targetMatch?.[3];
                let src = targetMatch ? targetMatch[1] : '';
                if (src && src.startsWith('<') && src.endsWith('>')) {
                    src = src.slice(1, -1);
                }
                src = (src || '')
                    .replace(/\\\)/g, ')')
                    .replace(/\\\(/g, '(')
                    .trim();

                if (src !== '') {
                    const beforeImage = rawText.slice(0, matchIndex);
                    const afterCursorText = rawText.slice(cursorOffset);

                    // コード内にいる場合はスキップ
                    const parentIsCode = textNode.parentNode && textNode.parentNode.tagName === 'CODE';
                    if (!parentIsCode) {
                        const fragment = document.createDocumentFragment();

                        if (beforeImage) {
                            fragment.appendChild(document.createTextNode(beforeImage));
                        }

                        const image = document.createElement('img');
                        image.setAttribute('alt', alt);
                        if (title !== undefined) {
                            image.setAttribute('title', title.replace(/\\([!-/:-@[-`{-~])/g, '$1'));
                        }
                        if (this.applyImageSourcePolicy) {
                            image.setAttribute('data-md-path', src);
                            this.applyImageSourcePolicy(image, src, { markdownPath: src });
                        } else {
                            // Fail closed when no image policy is injected: retain the
                            // Markdown path without setting a live src attribute.
                            image.setAttribute('data-md-path', src);
                        }
                        fragment.appendChild(image);

                        let trailingTextNode = null;
                        if (afterCursorText) {
                            trailingTextNode = document.createTextNode(afterCursorText);
                            fragment.appendChild(trailingTextNode);
                        }

                        this.notifyBeforeChange();
                        textNode.parentNode.replaceChild(fragment, textNode);

                        // カーソルを画像の直後（後続テキストがあればその先頭）へ設定
                        const newRange = document.createRange();
                        if (trailingTextNode) {
                            newRange.setStart(trailingTextNode, 0);
                        } else {
                            newRange.setStartAfter(image);
                        }
                        newRange.collapse(true);
                        selection.removeAllRanges();
                        selection.addRange(newRange);

                        this.notifyAfterChange(notifyCallback);
                        return true;
                    }
                }
            }
        }

        // Markdownリンク構文をチェック [text](url)
        const markdownLinkMatch = this.matchMarkdownLinkAtCursor(textBeforeCursor);
        if (markdownLinkMatch) {
            const matchIndex = markdownLinkMatch.index ?? -1;
            const isImageSyntax = matchIndex > 0 && textBeforeCursor[matchIndex - 1] === '!';
            const isEscapedLinkSyntax = this.isEscapedAt(textBeforeCursor, matchIndex);
            if (!isImageSyntax && !isEscapedLinkSyntax) {
                const label = (markdownLinkMatch[1] || '')
                    .replace(/\\\]/g, ']')
                    .replace(/\\\[/g, '[');
                const rawTarget = (markdownLinkMatch[2] || '').trim();
                const targetMatch = rawTarget.match(/^(<[^>]+>|[^\s]+)(?:\s+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'))?$/);
                const title = targetMatch?.[2] ?? targetMatch?.[3];
                let href = targetMatch ? targetMatch[1] : '';
                if (href && href.startsWith('<') && href.endsWith('>')) {
                    href = href.slice(1, -1);
                }
                href = (href || '')
                    .replace(/\\\)/g, ')')
                    .replace(/\\\(/g, '(')
                    .trim();

                if (label !== '' && href !== '') {
                    const beforeLink = rawText.slice(0, matchIndex);
                    const afterCursorText = rawText.slice(cursorOffset);

                    // 既にリンク内またはコード内にいる場合はスキップ
                    const parentLink = textNode.parentElement && textNode.parentElement.closest
                        ? textNode.parentElement.closest('a')
                        : null;
                    const parentIsCode = textNode.parentNode && textNode.parentNode.tagName === 'CODE';
                    if (!parentLink && !parentIsCode) {
                        const fragment = document.createDocumentFragment();

                        if (beforeLink) {
                            fragment.appendChild(document.createTextNode(beforeLink));
                        }

                        const fallbackSanitizeLinkHref = (rawHref) => {
                            const cleaned = String(rawHref || '')
                                .replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
                                .trim();
                            if (!cleaned || cleaned.startsWith('//')) return null;
                            if (cleaned.startsWith('#') || cleaned.startsWith('/') || cleaned.startsWith('./') || cleaned.startsWith('../')) {
                                return cleaned;
                            }
                            if (!/^[a-z][a-z0-9+.-]*:/i.test(cleaned)) {
                                return cleaned;
                            }
                            return /^(?:https?:\/\/|mailto:)/i.test(cleaned) ? cleaned : null;
                        };
                        const safeHref = this.sanitizeLinkHref
                            ? this.sanitizeLinkHref(href)
                            : fallbackSanitizeLinkHref(href);
                        if (!safeHref) {
                            return false;
                        }
                        const link = document.createElement('a');
                        link.setAttribute('href', safeHref);
                        if (title !== undefined) {
                            link.setAttribute('title', title.replace(/\\([!-/:-@[-`{-~])/g, '$1'));
                        }
                        link.textContent = label;
                        fragment.appendChild(link);

                        let trailingTextNode = null;
                        if (afterCursorText) {
                            trailingTextNode = document.createTextNode(afterCursorText);
                            fragment.appendChild(trailingTextNode);
                        }

                        this.notifyBeforeChange();
                        textNode.parentNode.replaceChild(fragment, textNode);

                        // カーソルをリンクの直後（後続テキストがあればその先頭）へ設定
                        const newRange = document.createRange();
                        if (trailingTextNode) {
                            newRange.setStart(trailingTextNode, 0);
                        } else {
                            newRange.setStartAfter(link);
                        }
                        newRange.collapse(true);
                        selection.removeAllRanges();
                        selection.addRange(newRange);

                        this.notifyAfterChange(notifyCallback);
                        return true;
                    }
                }
            }
        }

        const urlAutoLinkMatch = textBeforeCursor.match(/(https?:\/\/[^\s]+)\s$/);
        if (urlAutoLinkMatch) {
            const url = urlAutoLinkMatch[1];
            const matchIndex = urlAutoLinkMatch.index;
            const beforeUrl = rawText.slice(0, matchIndex);
            const afterCursorText = rawText.slice(cursorOffset);

            // 既にリンク内またはコード内にいる場合はスキップ
            const parentLink = textNode.parentElement && textNode.parentElement.closest
                ? textNode.parentElement.closest('a')
                : null;
            const parentIsCode = textNode.parentNode && textNode.parentNode.tagName === 'CODE';
            if (!parentLink && !parentIsCode) {
                const fragment = document.createDocumentFragment();

                if (beforeUrl) {
                    fragment.appendChild(document.createTextNode(beforeUrl));
                }

                const link = document.createElement('a');
                link.href = url;
                link.textContent = url;
                fragment.appendChild(link);

                // スペースを追加
                const spacerNode = document.createTextNode(rawText.slice(cursorOffset - 1, cursorOffset));
                fragment.appendChild(spacerNode);

                if (afterCursorText) {
                    fragment.appendChild(document.createTextNode(afterCursorText));
                }

                this.notifyBeforeChange();
                textNode.parentNode.replaceChild(fragment, textNode);

                // カーソルをスペースの後に設定
                const newRange = document.createRange();
                newRange.setStart(spacerNode, 1);
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);

                this.notifyAfterChange(notifyCallback);
                return true;
            }
        }

        // 変換が実行されなかった
        return false;
    }
}

// Made with Bob
