// @ts-nocheck
/**
 * 縦方向（上・下）カーソル移動ロジック
 * CursorManager インスタンスを this として呼び出される
 */

export function moveCursorUp(notifyCallback) {
    const selection = window.getSelection();
    if (!selection) return;
    if (this.moveAcrossCalloutType?.(selection, 'up')) {
        this.clearInlineCodeBoundaryState();
        this._clearForwardImageStep();
        return;
    }
    if (!selection.rangeCount) return;
    const verticalCode = this.domUtils.getParentElement(selection.getRangeAt(0).startContainer, 'CODE');
    if (!verticalCode || !this.domUtils.getParentElement(verticalCode, 'PRE')) {
        this.resetCodeVerticalNavigation();
    }
    this._clearForwardImageStep();
    if (this._moveVerticallyAcrossInlineMath(selection, 'up')) return;
    if (this._normalizeSelectionForNavigation(selection, 'up')) return;
    if (this._moveVerticallyAcrossBlockImages(selection, 'up')) return;
    const range = selection.getRangeAt(0);
    const container = range.startContainer;
    const originTableCell =
        this.domUtils.getParentElement(container, 'TD') ||
        this.domUtils.getParentElement(container, 'TH');
    if (originTableCell && selection.isCollapsed) {
        return;
    }
    const originContainer = range.startContainer;
    const originOffset = range.startOffset;
    const findLineStartCaretInBlock = (block, line) => {
        if (!block || !line) {
            return null;
        }

        const pickCandidate = (skipWhitespace) => {
            const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null, false);
            let textNode;
            let best = null;
            let guard = 0;
            while (textNode = walker.nextNode()) {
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
    };

    let currentListItem = this._getListItemFromContainer(container, range.startOffset, 'up') ||
        this.domUtils.getParentElement(container, 'LI');

    // コードブロック内かチェック
    const codeBlock = this.domUtils.getParentElement(container, 'CODE');
    const preBlock = codeBlock ? this.domUtils.getParentElement(codeBlock, 'PRE') : null;

    if (preBlock && codeBlock) {
        const text = this.getCodeBlockText(codeBlock);
        const cursorOffset = this.getCodeBlockCursorOffset(codeBlock, range);
        if (cursorOffset !== null) {
            const { currentLineIndex } =
                this.getCodeBlockLineInfo(text, cursorOffset);

            if (currentLineIndex === 0) {
                this.resetCodeVerticalNavigation();
                if (this.moveToCodeBlockGap?.(preBlock, 'up', selection)) return;
                const prevElement = this._getAdjacentNavigableNodeInDocument(preBlock, 'up');
                if (prevElement && prevElement.nodeType === Node.TEXT_NODE) {
                    this._placeCollapsedCaret(selection, prevElement, prevElement.textContent.length);
                    return;
                }

                // 前の要素がある場合、そこにカーソルを移動
                if (prevElement && prevElement.nodeType === 1) {
                    if (prevElement.tagName === 'PRE' &&
                        this._placeCursorAtCodeBlockLastContentLineEnd(prevElement, selection)) {
                        return;
                    }
                    const newRange = document.createRange();
                    const lastNode = this._getLastNavigableTextNode(prevElement);
                    if (lastNode) {
                        newRange.setStart(lastNode, lastNode.textContent.length);
                    } else {
                        newRange.setStart(prevElement, prevElement.childNodes.length);
                    }
                    newRange.collapse(true);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                }

                return;
            }

            const targetLineIndex = currentLineIndex - 1;
            const targetOffset = this.getCodeVerticalTargetOffset(
                codeBlock, text, cursorOffset, targetLineIndex
            );
            if (this.setCodeBlockCursorOffset(codeBlock, selection, targetOffset)) {
                return;
            }
        }
    }

    const tryMoveWithinCurrentBlockByVisualLine = () => {
        if (!range || !range.collapsed || !document.caretRangeFromPoint) {
            return false;
        }
        if (currentListItem || preBlock) {
            return false;
        }

        const currentBlock = this._getBlockFromContainer(range.startContainer, range.startOffset);
        if (!currentBlock || currentBlock === this.editor) {
            return false;
        }
        if (currentBlock.tagName === 'LI' ||
            currentBlock.tagName === 'PRE' ||
            currentBlock.tagName === 'TD' ||
            currentBlock.tagName === 'TH') {
            return false;
        }

        const lines = this._getVisualLinesForBlock(currentBlock);
        if (lines.length < 2) {
            return false;
        }

        const currentRect = this._getVisualCaretRectForRange(range);
        if (!currentRect) {
            return false;
        }
        const currentTop = currentRect.top || currentRect.y || 0;
        let currentIndex = 0;
        let minDistance = Infinity;
        for (let i = 0; i < lines.length; i++) {
            const distance = Math.abs(lines[i].top - currentTop);
            if (distance < minDistance) {
                minDistance = distance;
                currentIndex = i;
            }
        }
        if (currentIndex <= 0) {
            return false;
        }

        const currentLine = lines[currentIndex];
        const targetLine = lines[currentIndex - 1];
        if (!targetLine) {
            return false;
        }

        const currentX = currentRect.left || currentRect.x || 0;
        const atCurrentLineStart = !!currentLine && currentX <= (currentLine.left + 2);
        if (atCurrentLineStart) {
            const lineStartCaret = findLineStartCaretInBlock(currentBlock, targetLine);
            // A tall formula can put the current space within the previous
            // line's tolerance. Rediscovering this caret is not an upward step.
            if (lineStartCaret && (lineStartCaret.node !== range.startContainer ||
                lineStartCaret.offset !== range.startOffset)) {
                this._placeCollapsedCaret(selection, lineStartCaret.node, lineStartCaret.offset);
                return true;
            }
        }

        const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
        const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));
        const xCandidates = atCurrentLineStart
            ? [
                targetLine.left + 0.5,
                targetLine.left + 1.5,
                currentX,
                currentX + 1
            ]
            : [
                currentX + 1,
                currentX,
                targetLine.left + 1,
                Math.min(targetLine.right - 1, Math.max(targetLine.left + 1, currentX + 8))
            ];
        const tried = new Set();
        let selectedRange = null;
        let selectedScore = Infinity;

        const trySelectRange = (probeRange) => {
            if (!probeRange || !this.editor.contains(probeRange.startContainer)) {
                return false;
            }
            if (!currentBlock.contains(probeRange.startContainer)) {
                return false;
            }
            if (probeRange.startContainer === range.startContainer &&
                probeRange.startOffset === range.startOffset) {
                return false;
            }
            const probeRect = this._getVisualCaretRectForRange(probeRange);
            if (!probeRect) {
                return false;
            }
            const probeTop = probeRect.top || probeRect.y || 0;
            if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) {
                return false;
            }
            const probeLeft = probeRect.left || probeRect.x || 0;
            const score = atCurrentLineStart ? probeLeft : Math.abs(probeLeft - currentX);
            if (!selectedRange || score < selectedScore) {
                selectedRange = probeRange;
                selectedScore = score;
            }
            return true;
        };

        for (const x of xCandidates) {
            if (!Number.isFinite(x)) continue;
            const key = Math.round(x * 10) / 10;
            if (tried.has(key)) continue;
            tried.add(key);
            const probeRange = document.caretRangeFromPoint(x, targetY);
            trySelectRange(probeRange);
        }

        if (atCurrentLineStart) {
            for (let dx = 0; dx <= 16; dx += 1) {
                const probeRange = document.caretRangeFromPoint(targetLine.left + dx, targetY);
                trySelectRange(probeRange);
            }
        }

        if (selectedRange) {
            selection.removeAllRanges();
            selection.addRange(selectedRange);
            return true;
        }
        return false;
    };
    if (tryMoveWithinCurrentBlockByVisualLine()) {
        return;
    }

    // A whole-image selection represents the image's line. Collapse it
    // internally, then finish the same upward step on the preceding line.
    const selectedImageForUp = this._getSelectedImageNode(range);
    if (selectedImageForUp) {
        const imageLeftRange = document.createRange();
        if (this._collapseRangeBeforeNode(imageLeftRange, selectedImageForUp)) {
            selection.removeAllRanges();
            selection.addRange(imageLeftRange);
            this.moveCursorUp(notifyCallback);
            return;
        }
    }

    // 画像右エッジ（画像直後）で↑ → 画像の1行上へ移動
    if (range.collapsed) {
        const imageBehind = this._getImageBehindFromCollapsedRange(range);
        if (imageBehind && this._isCollapsedRangeAtNodeBoundary(range, imageBehind, 'after')) {
            const imageLeftRange = document.createRange();
            if (this._collapseRangeBeforeNode(imageLeftRange, imageBehind)) {
                selection.removeAllRanges();
                selection.addRange(imageLeftRange);
                // 右エッジ→左エッジの中間遷移で止めず、そのまま上方向移動を完了させる。
                this.moveCursorUp(notifyCallback);
                return;
            }
            const imageRange = document.createRange();
            imageRange.selectNode(imageBehind);
            selection.removeAllRanges();
            selection.addRange(imageRange);
            return;
        }
    }

    // 画像左エッジ（画像直前）からの↑は、画像選択に入らず前ブロック末尾へ移動する。
    // 上行 <-> 画像左エッジ の往復を安定化する。
    if (range.collapsed) {
        const imageAhead = this._getImageAheadFromCollapsedRange(range);
        if (imageAhead) {
            let imageBlock = imageAhead.nodeType === Node.ELEMENT_NODE ? imageAhead : imageAhead.parentElement;
            while (imageBlock && imageBlock !== this.editor && !this.domUtils.isBlockElement(imageBlock)) {
                imageBlock = imageBlock.parentElement;
            }
            const boundaryNode = (imageBlock && imageBlock !== this.editor) ? imageBlock : imageAhead;
            const leadingImage = (imageBlock && imageBlock !== this.editor)
                ? this._getLeadingImageInBlock(imageBlock)
                : (imageAhead.parentElement === this.editor ? imageAhead : null);
            const isAtImageLeftEdge =
                leadingImage === imageAhead &&
                (
                    this._isCollapsedRangeAtNodeBoundary(range, imageAhead, 'before') ||
                    (boundaryNode !== imageAhead &&
                        this._isCollapsedRangeAtNodeBoundary(range, boundaryNode, 'before'))
                );

            if (isAtImageLeftEdge) {
                const prevElement = this._getPrevNavigableElementInDocument(boundaryNode);
                if (prevElement) {
                    if (prevElement.tagName === 'PRE' && this._selectCodeBlockLanguageLabel(prevElement, selection)) {
                        return;
                    }
                    if (prevElement.tagName === 'HR') {
                        const hrRange = document.createRange();
                        hrRange.selectNode(prevElement);
                        selection.removeAllRanges();
                        selection.addRange(hrRange);
                        return;
                    }

                    const boundaryRect = boundaryNode.getBoundingClientRect
                        ? boundaryNode.getBoundingClientRect()
                        : null;
                    const rangeRect = this._getVisualCaretRectForRange(range);
                    const baseX = boundaryRect && Number.isFinite(boundaryRect.left)
                        ? boundaryRect.left + 1
                        : ((rangeRect ? (rangeRect.left || rangeRect.x || 0) : 0) + 1);

                    // If the previous target is a list (or inside a list), use list-specific
                    // vertical placement first so image-left-edge -> up lands on the last
                    // visual line of the list item instead of its first line.
                    const prevListItem = (() => {
                        if (!prevElement || prevElement.nodeType !== Node.ELEMENT_NODE) {
                            return null;
                        }
                        if (prevElement.tagName === 'LI') {
                            return prevElement;
                        }
                        if (prevElement.tagName === 'UL' || prevElement.tagName === 'OL') {
                            const listItems = prevElement.querySelectorAll('li');
                            return listItems.length > 0 ? listItems[listItems.length - 1] : null;
                        }
                        return this.domUtils.getParentElement(prevElement, 'LI');
                    })();
                    if (prevListItem && this._placeCursorInListItemAtX(prevListItem, baseX, 'up', selection)) {
                        return;
                    }

                    // A trailing image is display: block, so it is the block's last line.
                    const prevTrailingImage = this._getTrailingImageInBlock(prevElement);
                    if (prevTrailingImage) {
                        const imageRange = document.createRange();
                        if (this._collapseRangeBeforeNode(imageRange, prevTrailingImage)) {
                            selection.removeAllRanges();
                            selection.addRange(imageRange);
                            return;
                        }
                    }

                    const prevLines = this._getVisualLinesForBlock(prevElement);
                    if (prevLines.length > 0 && document.caretRangeFromPoint) {
                        const targetLine = prevLines[prevLines.length - 1];
                        const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
                        const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));
                        const xCandidates = [
                            Math.max(targetLine.left + 0.5, Math.min(targetLine.right - 0.5, baseX)),
                            targetLine.left + 0.5,
                            baseX
                        ];

                        let selectedRange = null;
                        let selectedScore = Infinity;
                        for (const x of xCandidates) {
                            if (!Number.isFinite(x)) {
                                continue;
                            }
                            const probeRange = document.caretRangeFromPoint(x, targetY);
                            if (!probeRange || !prevElement.contains(probeRange.startContainer)) {
                                continue;
                            }
                            const probeRect = this._getVisualCaretRectForRange(probeRange);
                            if (!probeRect) {
                                continue;
                            }
                            const probeTop = probeRect.top || probeRect.y || 0;
                            if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) {
                                continue;
                            }
                            const probeLeft = probeRect.left || probeRect.x || 0;
                            const score = Math.abs(probeLeft - baseX);
                            if (!selectedRange || score < selectedScore) {
                                selectedRange = probeRange;
                                selectedScore = score;
                            }
                        }

                        if (selectedRange) {
                            selection.removeAllRanges();
                            selection.addRange(selectedRange);
                            return;
                        }

                        const lineStartCaret = findLineStartCaretInBlock(prevElement, targetLine);
                        if (lineStartCaret) {
                            this._placeCollapsedCaret(selection, lineStartCaret.node, lineStartCaret.offset);
                            return;
                        }
                    }

                    const newRange = document.createRange();
                    const lastNode = this._getLastNavigableTextNode(prevElement);
                    if (lastNode) {
                        newRange.setStart(lastNode, lastNode.textContent.length);
                    } else {
                        newRange.setStart(prevElement, prevElement.childNodes.length);
                    }
                    newRange.collapse(true);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                }
                return;
            }
        }
    }

    {
        const isEffectivelyEmptyBlock = (block) => {
            if (!block) return false;
            const text = (block.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
            if (text !== '') return false;
            const meaningfulChild = Array.from(block.childNodes).some(node => {
                if (node.nodeType === Node.ELEMENT_NODE) {
                    if (node.tagName === 'BR') return false;
                    if (this._isNavigationExcludedElement(node)) return false;
                    return true;
                }
                if (node.nodeType === Node.TEXT_NODE) {
                    return !this._isIgnorableTextNode(node);
                }
                return false;
            });
            return !meaningfulChild;
        };

        let currentBlock = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
        if (currentBlock === this.editor) {
            const children = Array.from(this.editor.childNodes || []);
            const direct = children[range.startOffset] || null;
            if (direct && direct.nodeType === Node.ELEMENT_NODE &&
                this.domUtils.isBlockElement(direct) &&
                isEffectivelyEmptyBlock(direct)) {
                currentBlock = direct;
            } else {
                let index = range.startOffset;
                if (index > 0) {
                    index = index - 1;
                }
                if (children.length === 0) {
                    index = -1;
                } else if (index >= children.length) {
                    index = children.length - 1;
                }
                let candidate = null;
                for (let i = index; i >= 0; i--) {
                    const node = children[i];
                    if (!node) continue;
                    if (node.nodeType === Node.TEXT_NODE) {
                        if (!this._isIgnorableTextNode(node)) {
                            candidate = node;
                            break;
                        }
                        continue;
                    }
                    if (node.nodeType === Node.ELEMENT_NODE) {
                        if (!this._isNavigationExcludedElement(node)) {
                            candidate = node;
                            break;
                        }
                    }
                }
                if (!candidate && index >= 0 && index < children.length) {
                    candidate = children[index];
                }
                if (candidate && candidate.nodeType === Node.TEXT_NODE) {
                    candidate = candidate.parentElement;
                }
                if (candidate && candidate.nodeType === Node.ELEMENT_NODE) {
                    currentBlock = candidate;
                }
            }
        }
        while (currentBlock && currentBlock !== this.editor &&
            !this.domUtils.isBlockElement(currentBlock) &&
            currentBlock.tagName !== 'TD' && currentBlock.tagName !== 'TH') {
            currentBlock = currentBlock.parentElement;
        }
        if (currentBlock && currentBlock !== this.editor && currentBlock.tagName !== 'LI' && isEffectivelyEmptyBlock(currentBlock)) {
            // LIの場合はリスト固有のナビゲーション（_getAdjacentListItem）に任せる
            let prevElement = this._getPrevNavigableElementSibling(currentBlock);
            if (!prevElement) {
                prevElement = this._getPrevNavigableElementInDocument(currentBlock);
            }
            prevElement = this._getLastBlockInQuote(prevElement);
            if (prevElement) {
                const currentRectForEmptyUp = this._getVisualCaretRectForRange(range);
                const baseXForEmptyUp = currentRectForEmptyUp
                    ? (currentRectForEmptyUp.left || currentRectForEmptyUp.x || 0)
                    : 0;

                if (prevElement.tagName === 'UL' || prevElement.tagName === 'OL') {
                    const listItems = prevElement.querySelectorAll('li');
                    const targetLi = listItems.length > 0 ? listItems[listItems.length - 1] : null;
                    if (targetLi) {
                        if (this._placeCursorInListItemAtX(targetLi, baseXForEmptyUp, 'up', selection)) {
                            return;
                        }
                        let targetNode = this._getFirstDirectTextNode(targetLi) || this._getLastDirectTextNode(targetLi);
                        if (!targetNode) {
                            this._placeCursorInEmptyListItem(targetLi, selection, 'up');
                            return;
                        }
                        this._placeCollapsedCaret(selection, targetNode, 0);
                        return;
                    }
                }
                if (prevElement.tagName === 'PRE' && this._selectCodeBlockLanguageLabel(prevElement, selection)) {
                    return;
                }
                if (prevElement.tagName === 'HR') {
                    const newRange = document.createRange();
                    newRange.selectNode(prevElement);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    return;
                }
                // Empty line directly below an image should move to the image left edge.
                // Keep vertical navigation symmetric:
                // above-line -> image left edge -> below-line
                // below-line -> image left edge -> above-line
                // A trailing image is display: block, so it is the block's last line.
                const imageTarget = this._getImageFromNavigationCandidate(prevElement) ||
                    this._getTrailingImageInBlock(prevElement);
                if (imageTarget) {
                    const imageRange = document.createRange();
                    if (this._collapseRangeBeforeNode(imageRange, imageTarget)) {
                        selection.removeAllRanges();
                        selection.addRange(imageRange);
                        return;
                    }
                }
                if (prevElement.tagName === 'LI' &&
                    this._placeCursorInListItemAtX(prevElement, baseXForEmptyUp, 'up', selection)) {
                    return;
                }

                // 空行から上移動する場合は、前ブロックの先頭ではなく最終表示行へ移動する。
                const prevLines = this._getVisualLinesForBlock(prevElement);
                if (prevLines.length > 0 && document.caretRangeFromPoint) {
                    const targetLine = prevLines[prevLines.length - 1];
                    const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
                    const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));
                    const atTargetLineStart = baseXForEmptyUp <= (targetLine.left + 2);
                    const xCandidates = atTargetLineStart
                        ? [
                            targetLine.left + 0.5,
                            targetLine.left + 1.5,
                            baseXForEmptyUp,
                            baseXForEmptyUp + 1
                        ]
                        : [
                            Math.max(targetLine.left + 0.5, Math.min(targetLine.right - 0.5, baseXForEmptyUp)),
                            baseXForEmptyUp,
                            targetLine.left + 0.5
                        ];

                    let selectedRange = null;
                    let selectedScore = Infinity;
                    const tried = new Set();
                    for (const x of xCandidates) {
                        if (!Number.isFinite(x)) {
                            continue;
                        }
                        const key = Math.round(x * 10) / 10;
                        if (tried.has(key)) {
                            continue;
                        }
                        tried.add(key);
                        const probeRange = document.caretRangeFromPoint(x, targetY);
                        if (!probeRange || !prevElement.contains(probeRange.startContainer)) {
                            continue;
                        }
                        const probeRect = this._getVisualCaretRectForRange(probeRange);
                        if (!probeRect) {
                            continue;
                        }
                        const probeTop = probeRect.top || probeRect.y || 0;
                        if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) {
                            continue;
                        }
                        const probeLeft = probeRect.left || probeRect.x || 0;
                        const score = atTargetLineStart ? probeLeft : Math.abs(probeLeft - baseXForEmptyUp);
                        if (!selectedRange || score < selectedScore) {
                            selectedRange = probeRange;
                            selectedScore = score;
                        }
                    }

                    if (atTargetLineStart) {
                        const lineStartCaret = findLineStartCaretInBlock(prevElement, targetLine);
                        if (lineStartCaret) {
                            this._placeCollapsedCaret(selection, lineStartCaret.node, lineStartCaret.offset);
                            return;
                        }
                    }

                    if (selectedRange) {
                        selection.removeAllRanges();
                        selection.addRange(selectedRange);
                        return;
                    }
                }

                const newRange = document.createRange();
                const lastNode = this._getLastNavigableTextNode(prevElement);
                if (lastNode) {
                    newRange.setStart(lastNode, 0);
                } else {
                    newRange.setStart(prevElement, 0);
                }
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);
                return;
            }
        }
    }

    // デフォルトの動作：カーソルを上に移動
    let rect = this._getVisualCaretRectForRange(range);
    if (!rect) {
        return;
    }

    const estimatedLineHeight = this._getEstimatedLineHeight(range.startContainer, rect);
    const currentX = rect.left || rect.x || 0;
    const currentY = rect.top || rect.y || 0;
    const lineStep = estimatedLineHeight;
    const isCursorRightOfListItemText = (listItem, x) => {
        if (!listItem) {
            return false;
        }
        const firstNode = this._getFirstDirectTextNode(listItem);
        const lastNode = this._getLastDirectTextNode(listItem);
        if (!firstNode || !lastNode) {
            return true;
        }
        try {
            const textRange = document.createRange();
            textRange.setStart(firstNode, 0);
            textRange.setEnd(lastNode, (lastNode.textContent || '').length);
            const textRect = textRange.getBoundingClientRect();
            if (textRect && textRect.width > 0) {
                return x > textRect.right + 1;
            }
        } catch (e) {
            return false;
        }
        return false;
    };

    // 空のリストアイテムでは _getCaretRect が要素全体の bounding rect を返すため、
    // elementFromPoint や caretRangeFromPoint による視覚ナビゲーションが不安定になる。
    // 構造ベースのナビゲーションを直接使用する。
    if (currentListItem && range.collapsed) {
        const directTextForEmpty = this._getFirstDirectTextNode(currentListItem);
        const hasRealText = directTextForEmpty &&
            (directTextForEmpty.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim() !== '';
        if (!hasRealText) {
            const prevListItem = this._getAdjacentListItem(currentListItem, 'prev');
            if (prevListItem) {
                this._placeCursorInListItemAtX(prevListItem, currentX, 'up', selection);
                return;
            }
        }
    }

    // DOMレンジが親LI境界に寄るケースがあるため、見た目位置からLIを再解決する。
    if (document.elementFromPoint) {
        const probeX = currentX + 1;
        const probeY = currentY + Math.max(1, Math.min(8, (rect.height || 16) * 0.5));
        const visualNode = document.elementFromPoint(probeX, probeY);
        if (visualNode && this.editor.contains(visualNode)) {
            const visualListItem =
                (visualNode.nodeType === Node.ELEMENT_NODE && visualNode.tagName === 'LI')
                    ? visualNode
                    : this.domUtils.getParentElement(visualNode, 'LI');
            if (visualListItem) {
                currentListItem = visualListItem;
            }
        }
    }

    const tryMoveWithinCurrentListItemByVisualLine = () => {
        if (!range || !range.collapsed || !currentListItem || !document.caretRangeFromPoint) {
            return false;
        }
        const textNodes = this._getDirectTextNodes(currentListItem);
        if (textNodes.length === 0) {
            return false;
        }
        const lines = this._getVisualLinesForListItemText(currentListItem);
        if (lines.length < 2) {
            return false;
        }
        const currentRect = this._getVisualCaretRectForRange(range);
        if (!currentRect) {
            return false;
        }
        const currentTop = currentRect.top || currentRect.y || 0;
        let currentIndex = 0;
        let minDistance = Infinity;
        for (let i = 0; i < lines.length; i++) {
            const distance = Math.abs(lines[i].top - currentTop);
            if (distance < minDistance) {
                minDistance = distance;
                currentIndex = i;
            }
        }
        if (currentIndex <= 0) {
            return false;
        }

        const currentLine = lines[currentIndex];
        const targetLine = lines[currentIndex - 1];
        if (!targetLine) {
            return false;
        }
        const atCurrentLineStart = (currentRect.left || currentRect.x || 0) <= (currentLine.left + 2);
        if (atCurrentLineStart) {
            const lineStartCaret = this._findLineStartCaretInListItem(currentListItem, textNodes, targetLine);
            if (lineStartCaret) {
                this._placeCollapsedCaret(selection, lineStartCaret.node, lineStartCaret.offset);
                return true;
            }
        }

        const currentCaretX = currentRect.left || currentRect.x || 0;
        const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
        const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));
        const xCandidates = atCurrentLineStart
            ? [
                targetLine.left + 0.5,
                targetLine.left + 1.5,
                currentCaretX,
                currentCaretX + 1
            ]
            : [
                currentCaretX + 1,
                currentCaretX,
                targetLine.left + 1,
                Math.min(targetLine.right - 1, Math.max(targetLine.left + 1, currentCaretX + 8))
            ];
        const tried = new Set();
        let selectedRange = null;
        let selectedScore = Infinity;

        const trySelectRange = (probeRange) => {
            if (!probeRange || !this.editor.contains(probeRange.startContainer)) {
                return false;
            }
            if (!this._isRangeInsideDirectListText(probeRange, currentListItem, textNodes)) {
                return false;
            }
            const probeRect = this._getVisualCaretRectForRange(probeRange);
            if (!probeRect) {
                return false;
            }
            const probeTop = probeRect.top || probeRect.y || 0;
            if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) {
                return false;
            }
            const probeLeft = probeRect.left || probeRect.x || 0;
            const score = atCurrentLineStart ? probeLeft : Math.abs(probeLeft - currentCaretX);
            if (!selectedRange || score < selectedScore) {
                selectedRange = probeRange;
                selectedScore = score;
            }
            return true;
        };

        for (const x of xCandidates) {
            if (!Number.isFinite(x)) continue;
            const key = Math.round(x * 10) / 10;
            if (tried.has(key)) continue;
            tried.add(key);
            const probeRange = document.caretRangeFromPoint(x, targetY);
            trySelectRange(probeRange);
        }
        if (atCurrentLineStart) {
            for (let dx = 0; dx <= 16; dx += 1) {
                const probeRange = document.caretRangeFromPoint(targetLine.left + dx, targetY);
                trySelectRange(probeRange);
            }
        }

        if (selectedRange) {
            selection.removeAllRanges();
            selection.addRange(selectedRange);
            return true;
        }
        return false;
    };
    if (tryMoveWithinCurrentListItemByVisualLine()) {
        return;
    }

    if (currentListItem && range.collapsed && this._isListItemSingleVisualLine(currentListItem)) {
        const prevListItem = this._getAdjacentListItem(currentListItem, 'prev');
        if (prevListItem && this._placeCursorInListItemAtX(prevListItem, currentX, 'up', selection)) {
            return;
        }
    }

    let moved = false;

    const tryMoveAt = (targetY) => {
        const elementAbove = document.elementFromPoint(currentX, targetY);
        // 水平線の場合は水平線全体を選択
        if (elementAbove && this.editor.contains(elementAbove) && elementAbove.tagName === 'HR') {
            const newRange = document.createRange();
            newRange.selectNode(elementAbove);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return true;
        }
        // 表の左右の端は表の高さいっぱいに広がるため、行頭から↑で当たる。
        // 表の下から入るときは端ではなく最終行のセルに置く。
        const edgeAbove = elementAbove && elementAbove.closest
            ? elementAbove.closest('.md-table-edge')
            : null;
        const edgeWrapper = edgeAbove ? edgeAbove.closest('.md-table-wrapper') : null;
        if (edgeWrapper && this.editor.contains(edgeWrapper) && !edgeWrapper.contains(container) &&
            this._placeCursorInTableWrapperAtX(edgeWrapper, currentX, selection)) {
            return true;
        }
        if (elementAbove && this.editor.contains(elementAbove)) {
            const caretRange = document.caretRangeFromPoint(currentX, targetY);
            if (caretRange && !this._isInNavigationExcludedElement(caretRange.startContainer)) {
                const newRect = caretRange.getBoundingClientRect();
                // 5px以上上に移動したか確認
                if (newRect.top < currentY - 5) {
                    try {
                        // リストアイテムの場合、カーソル位置を調整
                        const targetContainer = caretRange.startContainer;
                        let targetListItem = this.domUtils.getParentElement(targetContainer, 'LI');
                        if (!targetListItem) {
                            targetListItem = this._getListItemFromContainer(
                                targetContainer,
                                caretRange.startOffset,
                                'up'
                            );
                        }

                        if (targetListItem) {
                            if (this._isIndentWrapperListItem(targetListItem)) {
                                const resolvedListItem =
                                    this._getAdjacentListItem(targetListItem, 'prev') ||
                                    this._getAdjacentListItem(targetListItem, 'next');
                                if (resolvedListItem &&
                                    this._placeCursorInListItemAtX(resolvedListItem, currentX, 'up', selection)) {
                                    return true;
                                }
                                return false;
                            }
                            if (this._placeCursorAtEnteredImageLine(targetListItem, 'up', selection)) {
                                return true;
                            }

                            // リストアイテムのテキスト部分（ネストされたリストを除く）のテキストノードを取得
                            const textNodes = [];
                            const walker = document.createTreeWalker(
                                targetListItem,
                                NodeFilter.SHOW_TEXT,
                                {
                                    acceptNode: function (node) {
                                        // このテキストノードがネストされたリスト内にあるかチェック
                                        let parent = node.parentElement;
                                        while (parent && parent !== targetListItem) {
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
                                const firstTextNode = textNodes[0];
                                const lastTextNode = textNodes[textNodes.length - 1];
                                const placeAtListBoundaryByX = () => {
                                    let placeAtEnd = false;
                                    try {
                                        const listTextRange = document.createRange();
                                        listTextRange.setStart(firstTextNode, 0);
                                        listTextRange.setEnd(lastTextNode, (lastTextNode.textContent || '').length);
                                        const listTextRect = listTextRange.getBoundingClientRect();
                                        if (listTextRect && listTextRect.width > 0) {
                                            placeAtEnd = currentX >= listTextRect.right - 1;
                                        }
                                    } catch (e) {
                                        placeAtEnd = false;
                                    }
                                    if (placeAtEnd) {
                                        caretRange.setStart(lastTextNode, (lastTextNode.textContent || '').length);
                                    } else {
                                        caretRange.setStart(firstTextNode, 0);
                                    }
                                    caretRange.collapse(true);
                                };

                                if (targetContainer.nodeType !== 3) {
                                    placeAtListBoundaryByX();
                                } else {
                                    const isInListItemText = textNodes.some(node => node === targetContainer);
                                    if (!isInListItemText) {
                                        placeAtListBoundaryByX();
                                    } else {
                                        const textRange = document.createRange();
                                        textRange.selectNodeContents(targetContainer);
                                        const textRect = textRange.getBoundingClientRect();
                                        if (currentX > textRect.right) {
                                            caretRange.setStart(lastTextNode, (lastTextNode.textContent || '').length);
                                            caretRange.collapse(true);
                                        }
                                    }
                                }
                            } else {
                                const newTextNode = document.createTextNode('');
                                this._insertTextNodeIntoListItem(targetListItem, newTextNode);
                                caretRange.setStart(newTextNode, 0);
                                caretRange.collapse(true);
                            }
                        } else {
                            // 非リストブロック要素（見出し、段落等）の場合
                            // プローブYがマージン/パディング領域にある可能性があるため、
                            // テキスト行の中心Yで再プローブして正確なX位置を取得する
                            const lineCenterY = newRect.height > 0
                                ? newRect.top + newRect.height / 2
                                : newRect.top;
                            if (lineCenterY > 0 && Math.abs(lineCenterY - targetY) > 2) {
                                const adjustedRange = document.caretRangeFromPoint(currentX, lineCenterY);
                                if (adjustedRange && this.editor.contains(adjustedRange.startContainer) &&
                                    !this._isInNavigationExcludedElement(adjustedRange.startContainer)) {
                                    caretRange.setStart(adjustedRange.startContainer, adjustedRange.startOffset);
                                    caretRange.collapse(true);
                                }
                            }
                        }

                        selection.removeAllRanges();
                        selection.addRange(caretRange);
                        return true;
                    } catch (e) {
                        return false;
                    }
                }
            }
        }
        return false;
    };

    // 視覚的な移動を試みる
    for (let step = 1; step <= 6; step++) {
        const targetY = currentY - lineStep * step;
        if (targetY < 0) {
            break;
        }
        if (tryMoveAt(targetY)) {
            moved = true;
            break;
        }
    }

    // 先頭ブロックの先頭行ではこれ以上移動しない（ブラウザ実装依存のジャンプ防止）
    if (!moved) {
        let currentBlock = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
        while (currentBlock && currentBlock !== this.editor &&
            !this.domUtils.isBlockElement(currentBlock) &&
            currentBlock.tagName !== 'TD' && currentBlock.tagName !== 'TH') {
            currentBlock = currentBlock.parentElement;
        }
        if (currentBlock && currentBlock !== this.editor) {
            const prevElement = this._getPrevNavigableElementInDocument(currentBlock);
            if (!prevElement) {
                const blockRect = currentBlock.getBoundingClientRect ? currentBlock.getBoundingClientRect() : null;
                const topThreshold = Math.max(4, (lineStep * 0.6));
                if (blockRect && currentY <= (blockRect.top + topThreshold)) {
                    return;
                }
            }
        }
    }

    if (!moved && !currentListItem && selection.modify) {
        const beforeScrollTop = this.editor.scrollTop;
        const beforeEditorTop = this.editor.getBoundingClientRect().top;
        const beforeContentTop = currentY - beforeEditorTop + beforeScrollTop;
        try {
            selection.modify('move', 'backward', 'line');
        } catch (e) {
            // ignore
        }
        const afterSelection = window.getSelection();
        if (afterSelection && afterSelection.rangeCount > 0) {
            const afterRange = afterSelection.getRangeAt(0);
            const movedByModify = (afterRange.startContainer !== originContainer ||
                afterRange.startOffset !== originOffset ||
                afterRange.endContainer !== originContainer ||
                afterRange.endOffset !== originOffset);
            if (movedByModify && this.editor.contains(afterRange.startContainer)) {
                const afterRect = this._getVisualCaretRectForRange(afterRange);
                const afterContentTop = afterRect
                    ? (afterRect.top || afterRect.y || 0) - this.editor.getBoundingClientRect().top + this.editor.scrollTop
                    : null;
                const distance = Number.isFinite(afterContentTop) ? beforeContentTop - afterContentTop : NaN;
                // Chromium can jump to the document start when moving up
                // beside display math. Validate one line in content coordinates:
                // a native scroll can disguise a long jump in viewport coordinates.
                const movedUpOneLine = distance > 2 && distance <= lineStep * 1.65;
                const movedIntoExcludedElement =
                    this._isInNavigationExcludedElement(afterRange.startContainer);
                if (afterRange.collapsed && movedUpOneLine && !movedIntoExcludedElement) {
                    return;
                }
            }
        }
        this._restoreOriginalCaret(selection, originContainer, originOffset);
        if (Math.abs(this.editor.scrollTop - beforeScrollTop) >= 1) {
            this.editor.scrollTop = beforeScrollTop;
        }
    }

    if (!moved && currentListItem) {
        const prevListItem = this._getAdjacentListItem(currentListItem, 'prev');
        if (prevListItem) {
            if (this._placeCursorInListItemAtX(prevListItem, currentX, 'up', selection)) {
                return;
            }
        }
    }

    // 視覚的な移動が失敗した場合、構造的な移動を試みる
    let fallbackBlock = null;
    if (!moved) {
        // 現在のブロック要素を特定
        let currentBlock = container;
        while (currentBlock && currentBlock !== this.editor && !this.domUtils.isBlockElement(currentBlock)) {
            currentBlock = currentBlock.parentElement;
        }
        fallbackBlock = currentBlock;

        // ブロックの先頭付近にいるかチェック
        let isAtTop = false;

        if (currentBlock && currentBlock !== this.editor && currentBlock.tagName !== 'TD' && currentBlock.tagName !== 'TH') {
            const blockRect = currentBlock.getBoundingClientRect();
            // CaretがBlock Top付近にあるか
            if (currentY - 20 <= blockRect.top || (currentY - blockRect.top) < 40) {
                isAtTop = true;
            }
        } else {
            isAtTop = true;
        }

        if (isAtTop && currentBlock) {
            let prevElement = this._getPrevNavigableElementSibling(currentBlock);
            // 水平線の場合は水平線全体を選択
            if (prevElement && prevElement.tagName === 'HR') {
                const newRange = document.createRange();
                newRange.selectNode(prevElement);
                selection.removeAllRanges();
                selection.addRange(newRange);
                return;
            }
            if (prevElement) {
                // X位置を維持してカーソルを配置する
                let placed = this._placeCursorInTableWrapperAtX(prevElement, currentX, selection);
                const lastNode = placed ? null : this._getLastNavigableTextNode(prevElement);
                if (!placed && lastNode) {
                    const text = lastNode.textContent || '';
                    if (text.length > 0) {
                        // 最後の文字のrectからテキスト行のY中心を算出
                        const lastCharRange = document.createRange();
                        lastCharRange.setStart(lastNode, text.length - 1);
                        lastCharRange.setEnd(lastNode, text.length);
                        const lastCharRect = lastCharRange.getBoundingClientRect();
                        if (lastCharRect && lastCharRect.height > 0) {
                            const lineCenterY = lastCharRect.top + lastCharRect.height / 2;
                            const caretRange = document.caretRangeFromPoint(currentX, lineCenterY);
                            if (caretRange && prevElement.contains(caretRange.startContainer)) {
                                this._placeCollapsedCaret(selection, caretRange.startContainer, caretRange.startOffset);
                                placed = true;
                            }
                        }
                    }
                }
                if (!placed) {
                    // フォールバック: テキスト末尾に配置
                    const newRange = document.createRange();
                    if (lastNode) {
                        newRange.setStart(lastNode, lastNode.textContent.length);
                    } else {
                        newRange.setStart(prevElement, prevElement.childNodes.length);
                    }
                    newRange.collapse(true);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                }
                moved = true;
            }
        }
    }

    if (moved) {
        const currentSelection = window.getSelection();
        if (!currentSelection || !currentSelection.rangeCount) {
            moved = false;
        } else {
            const currentRange = currentSelection.getRangeAt(0);
            if (currentRange.startContainer === originContainer &&
                currentRange.startOffset === originOffset &&
                currentRange.endContainer === originContainer &&
                currentRange.endOffset === originOffset) {
                moved = false;
            }
        }
    }

    if (!moved) {
        const anchor = fallbackBlock || (container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement);
        const prevElement = anchor ? this._getPrevNavigableElementInDocument(anchor) : null;
        if (prevElement) {
            // X位置を維持してカーソルを配置する
            let placed = false;
            const lastNode = this._getLastNavigableTextNode(prevElement);
            if (lastNode) {
                const text = lastNode.textContent || '';
                if (text.length > 0) {
                    const lastCharRange = document.createRange();
                    lastCharRange.setStart(lastNode, text.length - 1);
                    lastCharRange.setEnd(lastNode, text.length);
                    const lastCharRect = lastCharRange.getBoundingClientRect();
                    if (lastCharRect && lastCharRect.height > 0) {
                        const lineCenterY = lastCharRect.top + lastCharRect.height / 2;
                        const caretRange = document.caretRangeFromPoint(currentX, lineCenterY);
                        if (caretRange && prevElement.contains(caretRange.startContainer)) {
                            this._placeCollapsedCaret(selection, caretRange.startContainer, caretRange.startOffset);
                            placed = true;
                        }
                    }
                }
            }
            if (!placed) {
                const newRange = document.createRange();
                if (lastNode) {
                    newRange.setStart(lastNode, lastNode.textContent.length);
                } else {
                    newRange.setStart(prevElement, prevElement.childNodes.length);
                }
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);
            }
            return;
        }

        const currentListItem = this._getListItemFromContainer(container, range.startOffset, 'up') ||
            this.domUtils.getParentElement(container, 'LI');
        if (currentListItem && currentListItem.parentElement) {
            const parentListItem = this.domUtils.getParentElement(currentListItem.parentElement, 'LI');
            if (parentListItem) {
                let directTextNode = null;
                for (let child of parentListItem.childNodes) {
                    if (child.nodeType === Node.TEXT_NODE) {
                        directTextNode = child;
                        break;
                    }
                    if (child.nodeType === Node.ELEMENT_NODE &&
                        child.tagName !== 'UL' && child.tagName !== 'OL') {
                        const candidate = this._getFirstNavigableTextNode(child);
                        if (candidate) {
                            directTextNode = candidate;
                            break;
                        }
                    }
                }

                if (!directTextNode) {
                    this._placeCursorInEmptyListItem(parentListItem, selection, 'up');
                    return;
                }

                const placeAtEnd = isCursorRightOfListItemText(parentListItem, currentX);
                const targetTextNode = placeAtEnd
                    ? (this._getLastDirectTextNode(parentListItem) || directTextNode)
                    : directTextNode;
                const targetOffset = placeAtEnd
                    ? (targetTextNode.textContent || '').length
                    : 0;
                this._placeCollapsedCaret(selection, targetTextNode, targetOffset);
                return;
            }
        }

        const listContainer = this.domUtils.getParentElement(container, 'UL') ||
            this.domUtils.getParentElement(container, 'OL');
        if (listContainer && listContainer.parentElement) {
            let outerList = listContainer;
            while (outerList.parentElement && outerList.parentElement.tagName === 'LI') {
                const parentLi = outerList.parentElement;
                const parentList = parentLi.parentElement;
                if (parentList && (parentList.tagName === 'UL' || parentList.tagName === 'OL')) {
                    outerList = parentList;
                } else {
                    break;
                }
            }

            const newP = document.createElement('p');
            newP.setAttribute('data-mdw-code-gap', 'true');
            newP.appendChild(document.createElement('br'));
            outerList.parentElement.insertBefore(newP, outerList);

            this._placeCollapsedCaret(selection, newP, 0);
            return;
        }
    }
}

export function moveCursorDown(notifyCallback) {
    const selection = window.getSelection();
    if (!selection) return;
    if (this.moveAcrossCalloutType?.(selection, 'down')) {
        this.clearInlineCodeBoundaryState();
        this._clearForwardImageStep();
        return;
    }
    if (!selection.rangeCount) return;
    const verticalCode = this.domUtils.getParentElement(selection.getRangeAt(0).startContainer, 'CODE');
    if (!verticalCode || !this.domUtils.getParentElement(verticalCode, 'PRE')) {
        this.resetCodeVerticalNavigation();
    }
    this._clearForwardImageStep();
    if (this._moveVerticallyAcrossInlineMath(selection, 'down')) return;
    if (this._moveVerticallyAcrossBlockImages(selection, 'down')) return;
    let range = selection.getRangeAt(0);
    let container = range.startContainer;
    let originContainer = range.startContainer;
    let originOffset = range.startOffset;
    const isEffectivelyEmptyBlock = (block) => {
        if (!block) return false;
        const text = (block.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
        if (text !== '') return false;
        const meaningfulChild = Array.from(block.childNodes).some(node => {
            if (node.nodeType === Node.ELEMENT_NODE) {
                if (node.tagName === 'BR') return false;
                if (this._isNavigationExcludedElement(node)) return false;
                return true;
            }
            if (node.nodeType === Node.TEXT_NODE) {
                return !this._isIgnorableTextNode(node);
            }
            return false;
        });
        return !meaningfulChild;
    };
    const getTopLevelBlockForNavigation = (node, offset = null) => {
        if (!this.editor) {
            return null;
        }
        let current = null;
        if (node === this.editor) {
            const children = Array.from(this.editor.childNodes || []);
            if (children.length === 0) {
                return null;
            }
            const safeOffset = Math.max(0, Math.min(
                Number.isInteger(offset) ? offset : 0,
                children.length
            ));
            current = safeOffset > 0
                ? children[safeOffset - 1]
                : children[0];
        } else {
            current = node && node.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
        }

        if (current && current.nodeType === Node.TEXT_NODE) {
            current = current.parentElement;
        }
        while (current && current !== this.editor && current.parentElement !== this.editor) {
            current = current.parentElement;
        }
        if (!current || current === this.editor || current.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }
        if (this._isNavigationExcludedElement(current)) {
            return null;
        }
        return current;
    };
    const normalizeCollapsedBoundaryToTextNode = () => {
        if (!range || !range.collapsed) {
            return false;
        }
        const boundaryContainer = range.startContainer;
        if (!boundaryContainer || boundaryContainer.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }
        if (boundaryContainer === this.editor) {
            return false;
        }

        const boundaryTag = boundaryContainer.tagName;
        if (boundaryTag === 'LI' ||
            boundaryTag === 'UL' ||
            boundaryTag === 'OL' ||
            boundaryTag === 'TABLE' ||
            boundaryTag === 'TR' ||
            boundaryTag === 'TD' ||
            boundaryTag === 'TH' ||
            boundaryTag === 'PRE' ||
            boundaryTag === 'CODE') {
            return false;
        }

        const maxOffset = boundaryContainer.childNodes
            ? boundaryContainer.childNodes.length
            : 0;
        const safeOffset = Math.max(0, Math.min(range.startOffset, maxOffset));
        // Right before an image is the left edge of the image's own line,
        // not the end of the text before it.
        if (this._getBlockImageOfChild(boundaryContainer.childNodes[safeOffset])) {
            return false;
        }

        let targetTextNode = this._getTextNodeInParentAfter(boundaryContainer, safeOffset);
        let targetOffset = 0;
        if (targetTextNode) {
            const text = targetTextNode.textContent || '';
            const firstOffset = this._getFirstNonZwspOffset(text);
            targetOffset = firstOffset !== null ? firstOffset : 0;
        } else {
            targetTextNode = this._getTextNodeInParentBefore(boundaryContainer, safeOffset);
            if (!targetTextNode) {
                return false;
            }
            const text = targetTextNode.textContent || '';
            const lastOffset = this._getLastNonZwspOffset(text);
            targetOffset = lastOffset !== null ? Math.min(text.length, lastOffset + 1) : 0;
        }

        this._placeCollapsedCaret(selection, targetTextNode, targetOffset);
        return true;
    };
    const resolveTrailingEmptyBlock = () => {
        let block = this._getBlockFromContainer(range.startContainer);
        if (!block && range.startContainer === this.editor) {
            const children = Array.from(this.editor.childNodes || []);
            let index = Math.min(range.startOffset, children.length) - 1;
            for (let i = index; i >= 0; i--) {
                const node = children[i];
                if (!node) continue;
                if (node.nodeType === Node.TEXT_NODE) {
                    if (node.textContent.trim() === '') continue;
                    block = node.parentElement;
                    break;
                }
                if (node.nodeType === Node.ELEMENT_NODE) {
                    if (this._isNavigationExcludedElement(node)) continue;
                    if (this.domUtils.isBlockElement(node)) {
                        block = node;
                        break;
                    }
                }
            }
        }
        if (!block) return null;
        if (!isEffectivelyEmptyBlock(block)) return null;
        if (this._getNextNavigableElementInDocument(block)) return null;
        return block;
    };
    if (resolveTrailingEmptyBlock()) {
        return;
    }

    if (this._normalizeSelectionForNavigation(selection, 'down')) return;
    normalizeCollapsedBoundaryToTextNode();
    if (this._normalizeCollapsedImageAnchor(selection, 'forward')) {
        return;
    }
    range = selection.getRangeAt(0);
    container = range.startContainer;
    originContainer = range.startContainer;
    originOffset = range.startOffset;
    const originTableCell =
        this.domUtils.getParentElement(container, 'TD') ||
        this.domUtils.getParentElement(container, 'TH');
    if (originTableCell && selection.isCollapsed) {
        // TableManager performs row/cell navigation without viewport hit-testing.
        // CursorManager's generic offscreen fallback would otherwise skip the rest
        // of the table and move to the wrapper's following block.
        return;
    }
    const originCodeBlock = this.domUtils.getParentElement(container, 'CODE');
    const originPreBlock = originCodeBlock ? this.domUtils.getParentElement(originCodeBlock, 'PRE') : null;
    const originTopLevelBlock = getTopLevelBlockForNavigation(container, range.startOffset);
    let originListItem = this._getListItemFromContainer(container, range.startOffset, 'down') ||
        this.domUtils.getParentElement(container, 'LI');
    if (!originListItem && range.collapsed && document.elementFromPoint) {
        const caretRect = this._getCaretRect(range);
        if (caretRect) {
            const probeX = (caretRect.left || caretRect.x || 0) + 1;
            const probeY = (caretRect.top || caretRect.y || 0) +
                Math.max(1, Math.min(8, (caretRect.height || 16) * 0.5));
            const visualNode = document.elementFromPoint(probeX, probeY);
            if (visualNode && this.editor.contains(visualNode)) {
                originListItem = (visualNode.nodeType === Node.ELEMENT_NODE && visualNode.tagName === 'LI')
                    ? visualNode
                    : this.domUtils.getParentElement(visualNode, 'LI');
            }
        }
    }
    let originIsEmptyWithNested = false;
    let originNestedList = null;
    if (originListItem) {
        originNestedList = this._getNestedListContainer(originListItem);
        if (originNestedList) {
            let directText = '';
            for (let child of originListItem.childNodes) {
                if (child.nodeType === Node.TEXT_NODE) {
                    directText += child.textContent || '';
                } else if (child.nodeType === Node.ELEMENT_NODE &&
                    child.tagName !== 'UL' && child.tagName !== 'OL') {
                    directText += child.textContent || '';
                }
            }
            const cleaned = directText.replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
            if (cleaned === '') {
                originIsEmptyWithNested = true;
            }
        }
    }

    if (!originListItem) {
        let block = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
        while (block && block !== this.editor && !this.domUtils.isBlockElement(block)) {
            block = block.parentElement;
        }
        // editor直下カーソル時に全体先頭のリストへ誤ジャンプしないようにする
        if (block && block !== this.editor) {
            const listInside = block.querySelector('ul, ol');
            if (listInside) {
                const firstLi = listInside.querySelector('li');
                if (firstLi) {
                    const textNode = this._getFirstDirectTextNode(firstLi) || this._getLastDirectTextNode(firstLi);
                    if (textNode) {
                        this._placeCollapsedCaret(selection, textNode, 0);
                        return;
                    }
                    this._placeCursorInEmptyListItem(firstLi, selection, 'down');
                    return;
                }
            }
        }
    }

    const currentBlock = (() => {
        let block = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
        while (block && block !== this.editor && !this.domUtils.isBlockElement(block)) {
            block = block.parentElement;
        }
        return block && block !== this.editor ? block : null;
    })();

    if (currentBlock && currentBlock.tagName !== 'LI' && isEffectivelyEmptyBlock(currentBlock)) {
        // LIの場合はリスト固有のナビゲーションに任せる
        if (!this._getNextNavigableElementInDocument(currentBlock)) {
            return;
        }
        let nextElement = this._getNextNavigableElementSibling(currentBlock);
        if (nextElement && nextElement.nodeType === Node.ELEMENT_NODE) {
            if (nextElement.tagName === 'PRE' && this._selectCodeBlockLanguageLabel(nextElement, selection)) {
                return;
            }
            if (nextElement.tagName === 'HR') {
                const newRange = document.createRange();
                newRange.selectNode(nextElement);
                selection.removeAllRanges();
                selection.addRange(newRange);
                return;
            }
            const newRange = document.createRange();
            const firstNode = this._getFirstNavigableTextNode(nextElement);
            if (firstNode) {
                newRange.setStart(firstNode, 0);
            } else {
                newRange.setStart(nextElement, 0);
            }
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return;
        }
    }

    if (container === this.editor) {
        const children = Array.from(this.editor.childNodes);
        const startIndex = Math.max(0, Math.min(range.startOffset, children.length));
        for (let i = startIndex; i < children.length; i++) {
            const child = this._getCalloutBoundaryBlock(children[i], 'down');
            if (!child) continue;
            if (child.nodeType === Node.TEXT_NODE) {
                if (!this._isIgnorableTextNode(child)) {
                    this._placeCollapsedCaret(selection, child, 0);
                    return;
                }
                continue;
            }
            if (child.nodeType === Node.ELEMENT_NODE) {
                if (this._isNavigationExcludedElement(child) || child.tagName === 'BR') {
                    continue;
                }
                if (child.tagName === 'HR') {
                    const newRange = document.createRange();
                    newRange.selectNode(child);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    return;
                }
                if (child.tagName === 'PRE' && this._selectCodeBlockLanguageLabel(child, selection)) {
                    return;
                }
                const firstNode = this._getFirstNavigableTextNode(child);
                const newRange = document.createRange();
                if (firstNode) {
                    newRange.setStart(firstNode, 0);
                } else {
                    newRange.setStart(child, 0);
                }
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);
                return;
            }
        }
    }

    // コードブロック内かチェック
    let codeBlock = this.domUtils.getParentElement(container, 'CODE');
    let preBlock = codeBlock ? this.domUtils.getParentElement(codeBlock, 'PRE') : null;
    if (!preBlock) {
        const preCandidate = this.domUtils.getParentElement(container, 'PRE');
        if (preCandidate) {
            const codeCandidate = preCandidate.querySelector('code');
            if (codeCandidate) {
                codeBlock = codeCandidate;
                preBlock = preCandidate;
            }
        }
    }

    const exitCodeBlockDown = () => {
        if (!preBlock) return false;
        this.resetCodeVerticalNavigation();
        if (this.moveToCodeBlockGap?.(preBlock, 'down', selection)) return true;
        const nextElement = this._getAdjacentNavigableNodeInDocument(preBlock, 'down');
        if (nextElement && nextElement.nodeType === Node.TEXT_NODE) {
            this._placeCollapsedCaret(selection, nextElement, 0);
            return true;
        }

        // 水平線の場合は水平線全体を選択
        if (nextElement && nextElement.nodeType === 1 && nextElement.tagName === 'HR') {
            const newRange = document.createRange();
            newRange.selectNode(nextElement);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return true;
        }

        // 次の要素がある場合、そこにカーソルを移動
        if (nextElement && nextElement.nodeType === 1) {
            if (nextElement.tagName === 'PRE' && this._selectCodeBlockLanguageLabel(nextElement, selection)) {
                return true;
            }
            if (nextElement.tagName === 'P' && this._placeCursorInEmptyParagraph(nextElement, selection)) {
                return true;
            }
            const newRange = document.createRange();
            const firstNode = this._getFirstNavigableTextNode(nextElement);
            if (firstNode) {
                newRange.setStart(firstNode, 0);
            } else if (nextElement.tagName === 'P') {
                const hasText = (nextElement.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim() !== '';
                const hasBr = !!nextElement.querySelector('br');
                if (!hasText && !hasBr) {
                    nextElement.appendChild(document.createElement('br'));
                }
                // 既存の空行へ移動するだけのケースでは不要な文字を挿入しない
                newRange.setStart(nextElement, 0);
            } else {
                newRange.setStart(nextElement, 0);
            }
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return true;
        }

        // No new permanent paragraph is created by cursor navigation.
        return true;
    };

    if (preBlock && codeBlock) {
        if (this._isCodeBlockDownExitPosition(codeBlock, preBlock, range) &&
            this.moveToCodeBlockGap?.(preBlock, 'down', selection)) {
            this.resetCodeVerticalNavigation();
            return;
        }
        const followingEmptyParagraph = this._getFollowingEmptyParagraphAfterCodeBlock(preBlock);
        if (followingEmptyParagraph &&
            this._isCodeBlockDownExitPosition(codeBlock, preBlock, range) &&
            this._placeCursorInEmptyParagraph(followingEmptyParagraph, selection)) {
            this.resetCodeVerticalNavigation();
            return;
        }

        const nextElementAfterCode = this._getNextNavigableElementInDocument(preBlock);
        if (!nextElementAfterCode && this.getCodeBlockCursorOffset(codeBlock, range) === null) {
            const caretRect = this._getCaretRect(range);
            const preRect = preBlock.getBoundingClientRect ? preBlock.getBoundingClientRect() : null;
            if (caretRect && preRect) {
                if (caretRect.bottom + 6 >= preRect.bottom || (preRect.bottom - caretRect.bottom) < 12) {
                    exitCodeBlockDown();
                    return;
                }
            }
        }

        if (this._isRangeAtCodeBlockEnd(codeBlock, range)) {
            exitCodeBlockDown();
            return;
        }

        const text = this.getCodeBlockText(codeBlock);
        const cursorOffset = this.getCodeBlockCursorOffset(codeBlock, range);
        if (cursorOffset === null) {
            if (preBlock.contains(range.startContainer) || preBlock === range.startContainer) {
                exitCodeBlockDown();
                return;
            }
        }
        if (cursorOffset !== null) {
            const { lines, currentLineIndex } =
                this.getCodeBlockLineInfo(text, cursorOffset);
            const lastLineIndex = this._getCodeBlockLastNavigableLineIndex(lines, text);
            if (currentLineIndex >= lastLineIndex) {
                exitCodeBlockDown();
                return;
            }

            const targetLineIndex = Math.min(currentLineIndex + 1, lastLineIndex);
            const targetOffset = this.getCodeVerticalTargetOffset(
                codeBlock, text, cursorOffset, targetLineIndex
            );
            if (this.setCodeBlockCursorOffset(codeBlock, selection, targetOffset)) {
                return;
            }
            exitCodeBlockDown();
            return;
        }
    }

    const moveToBlockStart = (block) => {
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
        const leadingImage = this._getLeadingImageInBlock(block);
        if (leadingImage) {
            const imageRange = document.createRange();
            if (this._collapseRangeBeforeNode(imageRange, leadingImage)) {
                selection.removeAllRanges();
                selection.addRange(imageRange);
                return true;
            }
        }
        const newRange = document.createRange();
        const firstNode = this._getFirstNavigableTextNode(block);
        if (firstNode) {
            newRange.setStart(firstNode, 0);
        } else {
            if (block.tagName === 'P') {
                const hasText = (block.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim() !== '';
                const hasBr = !!block.querySelector('br');
                if (!hasText && !hasBr) {
                    block.appendChild(document.createElement('br'));
                }
            }
            newRange.setStart(block, 0);
        }
        newRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(newRange);
        return true;
    };
    const moveToNextLineWithinImageBlock = (imageNode, blockNode) => {
        if (!imageNode || !blockNode || blockNode === this.editor) {
            return false;
        }

        let sibling = imageNode.nextSibling;
        while (sibling) {
            if (sibling.nodeType === Node.TEXT_NODE) {
                const text = sibling.textContent || '';
                const cleaned = text.replace(/[\u200B\u2060\uFEFF\u00A0]/g, '');
                if (cleaned.trim() === '') {
                    sibling = sibling.nextSibling;
                    continue;
                }
                return false;
            }
            if (sibling.nodeType === Node.ELEMENT_NODE) {
                if (this._isNavigationExcludedElement(sibling)) {
                    sibling = sibling.nextSibling;
                    continue;
                }
                if (sibling.tagName === 'BR') {
                    const lineRange = document.createRange();
                    if (this._collapseRangeAfterNode(lineRange, sibling)) {
                        selection.removeAllRanges();
                        selection.addRange(lineRange);
                        return true;
                    }
                    this._placeCollapsedCaret(selection, blockNode, blockNode.childNodes.length);
                    return true;
                }
                return false;
            }
            sibling = sibling.nextSibling;
        }
        return false;
    };

    // A whole-image selection represents the image's line. Collapse it
    // internally, then finish the same downward step on the following line.
    const selectedImageForDown = this._getSelectedImageNode(range);
    if (selectedImageForDown) {
        const imageRightRange = document.createRange();
        if (this._collapseRangeAfterNode(imageRightRange, selectedImageForDown)) {
            selection.removeAllRanges();
            selection.addRange(imageRightRange);
            this.moveCursorDown(notifyCallback);
            return;
        }
    }

    // 画像右エッジ（画像直後）からの↓は、次ブロック先頭へ移動する。
    // 空行が続くケースで視覚プローブが不安定になってもカーソルを見失わないようにする。
    if (range.collapsed) {
        const imageBehind = this._getImageBehindFromCollapsedRange(range);
        if (imageBehind && this._isCollapsedRangeAtNodeBoundary(range, imageBehind, 'after')) {
            const imageBlock = this._getBlockFromContainer(imageBehind);
            const trailingImage = imageBlock
                ? (imageBlock.tagName === 'LI'
                    ? this._getListItemEdgeImage(imageBlock, 'end')
                    : this._getTrailingImageInBlock(imageBlock))
                : (imageBehind.parentElement === this.editor ? imageBehind : null);
            if (trailingImage === imageBehind) {
                // Handle Markdown hard-break form like "<img><br>" first.
                // Without this, ArrowDown at image right edge can get stuck
                // when no next block exists.
                if (moveToNextLineWithinImageBlock(imageBehind, imageBlock)) {
                    return;
                }
                const boundaryNode = this._getImageCaretAnchorNode(imageBehind) || imageBehind;
                const nextAfterImage = this._getNextNavigableElementInDocument(boundaryNode);
                if (this._placeCursorInFirstListItem(nextAfterImage, selection)) {
                    return;
                }
                if (nextAfterImage && moveToBlockStart(nextAfterImage)) {
                    return;
                }
                if (!nextAfterImage) {
                    return;
                }
            }
        }
    }

    // 画像左エッジ（画像直前）からの↓は、画像の1行下へ移動する。
    // 画像のみの行では次ブロック先頭、同一ブロック内に明示改行(<br>)があればその次行へ。
    if (range.collapsed) {
        const imageAhead = this._getImageAheadFromCollapsedRange(range);
        if (imageAhead) {
            const imageBlock = this._getBlockFromContainer(imageAhead);
            const leadingImage = imageBlock
                ? this._getLeadingImageInBlock(imageBlock)
                : (imageAhead.parentElement === this.editor ? imageAhead : null);
            const trailingImage = imageBlock
                ? (imageBlock.tagName === 'LI'
                    ? this._getListItemEdgeImage(imageBlock, 'end')
                    : this._getTrailingImageInBlock(imageBlock))
                : (imageAhead.parentElement === this.editor ? imageAhead : null);
            const isAtImageLeftEdge = this._isCollapsedRangeAtNodeBoundary(range, imageAhead, 'before');

            // A trailing image is its own last line even after text in the
            // same block, because images are display: block.
            if (isAtImageLeftEdge && trailingImage === imageAhead) {
                if (moveToNextLineWithinImageBlock(imageAhead, imageBlock)) {
                    return;
                }
                const boundaryNode = this._getImageCaretAnchorNode(imageAhead) || imageAhead;
                const nextAfterImage = this._getNextNavigableElementInDocument(boundaryNode);
                if (this._placeCursorInFirstListItem(nextAfterImage, selection)) {
                    return;
                }
                if (nextAfterImage && moveToBlockStart(nextAfterImage)) {
                    return;
                }
                if (!nextAfterImage) {
                    return;
                }
            }
            if (isAtImageLeftEdge && leadingImage === imageAhead) {
                const imageRightRange = document.createRange();
                if (this._collapseRangeAfterNode(imageRightRange, imageAhead)) {
                    selection.removeAllRanges();
                    selection.addRange(imageRightRange);
                    return;
                }
                return;
            }
        }
    }

    const moveDownFromListBoundary = (listItem, currentX) => {
        if (!listItem) {
            return false;
        }

        const nextListItem = this._getAdjacentListItem(listItem, 'next');
        if (nextListItem) {
            if (this._placeCursorInListItemAtX(nextListItem, currentX, 'down', selection)) {
                return true;
            }
            const fallbackNode = this._getFirstDirectTextNode(nextListItem) || this._getLastDirectTextNode(nextListItem);
            if (fallbackNode) {
                this._placeCollapsedCaret(selection, fallbackNode, 0);
                return true;
            }
            return false;
        }

        let outerList = listItem.parentElement;
        while (outerList && outerList.parentElement && outerList.parentElement.tagName === 'LI') {
            const parentLi = outerList.parentElement;
            const parentList = parentLi.parentElement;
            if (parentList && (parentList.tagName === 'UL' || parentList.tagName === 'OL')) {
                outerList = parentList;
            } else {
                break;
            }
        }

        const listBoundary = outerList || listItem;
        const nextElementAfterList = this._getNextNavigableElementInDocument(listBoundary);
        if (nextElementAfterList) {
            return moveToBlockStart(nextElementAfterList);
        }

        if (listBoundary && listBoundary.parentElement) {
            const newP = document.createElement('p');
            newP.setAttribute('data-mdw-code-gap', 'true');
            newP.appendChild(document.createElement('br'));
            if (listBoundary.nextSibling) {
                listBoundary.parentElement.insertBefore(newP, listBoundary.nextSibling);
            } else {
                listBoundary.parentElement.appendChild(newP);
            }
            this._placeCollapsedCaret(selection, newP, 0);
            return true;
        }

        return false;
    };

    // 空のリストアイテムでは視覚ナビゲーションが不安定なため、構造ベースで移動する
    if (originListItem && range.collapsed) {
        const directTextForEmpty = this._getFirstDirectTextNode(originListItem);
        const hasRealText = directTextForEmpty &&
            (directTextForEmpty.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim() !== '';
        if (!hasRealText) {
            const emptyRect = this._getCaretRect(range);
            const emptyX = emptyRect ? (emptyRect.left || emptyRect.x || 0) : 0;
            const nextListItem = this._getAdjacentListItem(originListItem, 'next');
            if (nextListItem) {
                this._placeCursorInListItemAtX(nextListItem, emptyX, 'down', selection);
                return;
            }
            if (moveDownFromListBoundary(originListItem, emptyX)) {
                return;
            }
        }
    }

    const getNearestVisualLineIndex = (lines, caretRect) => {
        if (!lines || lines.length === 0 || !caretRect) {
            return 0;
        }
        const caretTop = caretRect.top || caretRect.y || 0;
        let nearestIndex = 0;
        let minDistance = Infinity;
        for (let i = 0; i < lines.length; i++) {
            const distance = Math.abs(lines[i].top - caretTop);
            if (distance < minDistance) {
                minDistance = distance;
                nearestIndex = i;
            }
        }
        return nearestIndex;
    };
    const isCollapsedRangeAtListTextStart = (targetRange, listItem) => {
        if (!targetRange || !targetRange.collapsed || !listItem) {
            return false;
        }
        const startContainer = targetRange.startContainer;
        const startOffset = targetRange.startOffset;
        const firstDirectText = this._getFirstDirectTextNode(listItem);

        let isAtStart = false;
        if (startContainer.nodeType === Node.TEXT_NODE) {
            if (firstDirectText && startContainer === firstDirectText) {
                const minOffset = this._getFirstNonZwspOffset(firstDirectText.textContent || '');
                isAtStart = minOffset === null ? startOffset <= 0 : startOffset <= minOffset;
            } else if (!firstDirectText) {
                isAtStart = startOffset <= 0;
            }
        } else if (startContainer === listItem) {
            isAtStart = startOffset <= 1;
        }

        if (isAtStart) {
            return true;
        }

        try {
            const beforeRange = document.createRange();
            beforeRange.selectNodeContents(listItem);
            beforeRange.setEnd(startContainer, startOffset);
            const beforeText = (beforeRange.toString() || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '');
            return beforeText.trim() === '';
        } catch (e) {
            return false;
        }
    };
    const tryMoveDownFromListItemTextStartByVisualLine = () => {
        if (!range || !range.collapsed || !document.caretRangeFromPoint) {
            return false;
        }
        const activeListItem = originListItem ||
            this._getListItemFromContainer(range.startContainer, range.startOffset, 'down') ||
            this.domUtils.getParentElement(range.startContainer, 'LI');
        if (!activeListItem) {
            return false;
        }
        if (!isCollapsedRangeAtListTextStart(range, activeListItem)) {
            return false;
        }

        const textNodes = this._getDirectTextNodes(activeListItem);
        if (textNodes.length === 0) {
            return false;
        }
        const lines = this._getVisualLinesForListItemText(activeListItem);
        if (lines.length < 2) {
            return false;
        }
        const currentRect = this._getVisualCaretRectForRange(range);
        const currentIndex = currentRect ? getNearestVisualLineIndex(lines, currentRect) : 0;
        if (currentIndex >= lines.length - 1) {
            return false;
        }
        const targetLine = lines[currentIndex + 1];
        if (!targetLine) {
            return false;
        }
        if (currentRect) {
            const currentTop = currentRect.top || currentRect.y || 0;
            if (targetLine.top <= currentTop + 1) {
                return false;
            }
        }

        const lineStartCaret = this._findLineStartCaretInListItem(activeListItem, textNodes, targetLine);
        if (lineStartCaret &&
            !(lineStartCaret.node === range.startContainer &&
                lineStartCaret.offset === range.startOffset)) {
            this._placeCollapsedCaret(selection, lineStartCaret.node, lineStartCaret.offset);
            return true;
        }

        const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
        const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));
        let selectedRange = null;
        let selectedLeft = Infinity;
        for (let dx = 0; dx <= 24; dx += 1) {
            const probeRange = document.caretRangeFromPoint(targetLine.left + dx, targetY);
            if (!probeRange || !this.editor.contains(probeRange.startContainer)) {
                continue;
            }
            if (probeRange.startContainer.nodeType !== Node.TEXT_NODE ||
                !textNodes.includes(probeRange.startContainer)) {
                continue;
            }
            if (!this._isRangeInsideDirectListText(probeRange, activeListItem, textNodes)) {
                continue;
            }
            const probeRect = this._getVisualCaretRectForRange(probeRange);
            if (!probeRect) {
                continue;
            }
            const probeTop = probeRect.top || probeRect.y || 0;
            if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) {
                continue;
            }
            const probeLeft = probeRect.left || probeRect.x || 0;
            if (!selectedRange || probeLeft < selectedLeft) {
                selectedRange = probeRange;
                selectedLeft = probeLeft;
            }
        }

        if (selectedRange) {
            selection.removeAllRanges();
            selection.addRange(selectedRange);
            return true;
        }
        return false;
    };
    const tryMoveWithinCurrentListItemByVisualLine = () => {
        if (!range || !range.collapsed || !document.caretRangeFromPoint) {
            return false;
        }
        let activeListItem = originListItem ||
            this._getListItemFromContainer(range.startContainer, range.startOffset, 'down') ||
            this.domUtils.getParentElement(range.startContainer, 'LI');
        if (!activeListItem) {
            const caretRect = this._getVisualCaretRectForRange(range);
            if (caretRect && document.elementFromPoint) {
                const visualNode = document.elementFromPoint(
                    (caretRect.left || caretRect.x || 0) + 1,
                    (caretRect.top || caretRect.y || 0) + Math.max(1, Math.min(8, (caretRect.height || 16) * 0.5))
                );
                if (visualNode && this.editor.contains(visualNode)) {
                    activeListItem = (visualNode.nodeType === Node.ELEMENT_NODE && visualNode.tagName === 'LI')
                        ? visualNode
                        : this.domUtils.getParentElement(visualNode, 'LI');
                }
            }
        }
        if (!activeListItem) {
            return false;
        }
        const textNodes = this._getDirectTextNodes(activeListItem);
        if (textNodes.length === 0) {
            return false;
        }
        const lines = this._getVisualLinesForListItemText(activeListItem);
        if (lines.length < 2) {
            return false;
        }
        const currentRect = this._getVisualCaretRectForRange(range);
        if (!currentRect) {
            return false;
        }
        const currentIndex = getNearestVisualLineIndex(lines, currentRect);
        if (currentIndex >= lines.length - 1) {
            return false;
        }

        const currentLine = lines[currentIndex];
        const targetLine = lines[currentIndex + 1];
        if (!targetLine) {
            return false;
        }
        if (targetLine.top <= currentLine.top + 1) {
            return false;
        }
        const atCurrentLineStart = (currentRect.left || currentRect.x || 0) <= (currentLine.left + 2);
        if (atCurrentLineStart) {
            const lineStartCaret = this._findLineStartCaretInListItem(activeListItem, textNodes, targetLine);
            if (lineStartCaret &&
                !(lineStartCaret.node === range.startContainer &&
                    lineStartCaret.offset === range.startOffset)) {
                this._placeCollapsedCaret(selection, lineStartCaret.node, lineStartCaret.offset);
                return true;
            }
        }

        const currentCaretX = currentRect.left || currentRect.x || 0;
        const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
        const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));
        const xCandidates = atCurrentLineStart
            ? [
                targetLine.left + 0.5,
                targetLine.left + 1.5,
                currentCaretX,
                currentCaretX + 1
            ]
            : [
                currentCaretX + 1,
                currentCaretX,
                targetLine.left + 1,
                Math.min(targetLine.right - 1, Math.max(targetLine.left + 1, currentCaretX + 8))
            ];
        const tried = new Set();
        let selectedRange = null;
        let selectedScore = Infinity;

        const trySelectRange = (probeRange) => {
            if (!probeRange || !this.editor.contains(probeRange.startContainer)) {
                return false;
            }
            if (atCurrentLineStart &&
                (probeRange.startContainer.nodeType !== Node.TEXT_NODE ||
                    !textNodes.includes(probeRange.startContainer))) {
                return false;
            }
            if (!this._isRangeInsideDirectListText(probeRange, activeListItem, textNodes)) {
                return false;
            }
            const probeRect = this._getVisualCaretRectForRange(probeRange);
            if (!probeRect) {
                return false;
            }
            const probeTop = probeRect.top || probeRect.y || 0;
            if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) {
                return false;
            }
            const probeLeft = probeRect.left || probeRect.x || 0;
            const score = atCurrentLineStart ? probeLeft : Math.abs(probeLeft - currentCaretX);
            if (!selectedRange || score < selectedScore) {
                selectedRange = probeRange;
                selectedScore = score;
            }
            return true;
        };

        for (const x of xCandidates) {
            if (!Number.isFinite(x)) continue;
            const key = Math.round(x * 10) / 10;
            if (tried.has(key)) continue;
            tried.add(key);
            const probeRange = document.caretRangeFromPoint(x, targetY);
            trySelectRange(probeRange);
        }
        if (atCurrentLineStart) {
            for (let dx = 0; dx <= 16; dx += 1) {
                const probeRange = document.caretRangeFromPoint(targetLine.left + dx, targetY);
                trySelectRange(probeRange);
            }
        }

        if (selectedRange) {
            selection.removeAllRanges();
            selection.addRange(selectedRange);
            return true;
        }
        return false;
    };
    if (tryMoveDownFromListItemTextStartByVisualLine()) {
        return;
    }
    if (tryMoveWithinCurrentListItemByVisualLine()) {
        return;
    }
    const originListHasVisualLineBelow = (() => {
        if (!originListItem || !range || !range.collapsed) {
            return false;
        }
        const lines = this._getVisualLinesForListItemText(originListItem);
        if (lines.length < 2) {
            return false;
        }
        const currentRect = this._getVisualCaretRectForRange(range);
        if (!currentRect) {
            return true;
        }
        const currentIndex = getNearestVisualLineIndex(lines, currentRect);
        return currentIndex < lines.length - 1;
    })();
    const tryNativeMoveDownWithinCurrentListItemByVisualLine = () => {
        if (!originListItem || !originListHasVisualLineBelow || !selection.modify || !range.collapsed) {
            return false;
        }

        const beforeRange = range.cloneRange();
        const beforeContainer = beforeRange.startContainer;
        const beforeOffset = beforeRange.startOffset;
        const beforeRect = this._getVisualCaretRectForRange(beforeRange);
        const beforeTop = beforeRect ? (beforeRect.top || beforeRect.y || 0) : null;

        try {
            selection.modify('move', 'forward', 'line');
        } catch (e) {
            return false;
        }

        const afterSelection = window.getSelection();
        if (!afterSelection || !afterSelection.rangeCount) {
            this._restoreOriginalCaret(selection, originContainer, originOffset);
            return false;
        }

        const afterRange = afterSelection.getRangeAt(0);
        const movedByNative = afterRange.startContainer !== beforeContainer ||
            afterRange.startOffset !== beforeOffset;
        if (!movedByNative || !this.editor.contains(afterRange.startContainer)) {
            this._restoreOriginalCaret(selection, originContainer, originOffset);
            return false;
        }

        const afterListItem = this._getListItemFromContainer(afterRange.startContainer, afterRange.startOffset, 'down') ||
            this.domUtils.getParentElement(afterRange.startContainer, 'LI');
        if (afterListItem !== originListItem) {
            this._restoreOriginalCaret(selection, originContainer, originOffset);
            return false;
        }

        const afterRect = this._getVisualCaretRectForRange(afterRange);
        const afterTop = afterRect ? (afterRect.top || afterRect.y || 0) : null;
        const movedDown = Number.isFinite(beforeTop) &&
            Number.isFinite(afterTop) &&
            afterTop > beforeTop + 2;
        if (!movedDown) {
            this._restoreOriginalCaret(selection, originContainer, originOffset);
            return false;
        }

        if (beforeRect && afterRect) {
            const beforeLineHeight = this._getEstimatedLineHeight(beforeRange.startContainer, beforeRect);
            const deltaY = (afterTop || 0) - (beforeTop || 0);
            if (deltaY > beforeLineHeight * 1.65) {
                this._restoreOriginalCaret(selection, originContainer, originOffset);
                return false;
            }
        }

        return true;
    };
    if (tryNativeMoveDownWithinCurrentListItemByVisualLine()) {
        return;
    }

    if (originListItem && range.collapsed) {
        const caretRectInList = this._getCaretRect(range);
        const listRect = originListItem.getBoundingClientRect ? originListItem.getBoundingClientRect() : null;
        // ネストされた子リストがある場合、子リストの上端を実効的な下端として使う
        let effectiveBottom = listRect ? listRect.bottom : null;
        const nestedListForBounds = Array.from(originListItem.children).find(
            child => child.tagName === 'UL' || child.tagName === 'OL'
        );
        if (nestedListForBounds && listRect) {
            const nestedRect = nestedListForBounds.getBoundingClientRect();
            if (nestedRect && nestedRect.top < listRect.bottom) {
                effectiveBottom = nestedRect.top;
            }
        }
        const isNearListBottom = !!(caretRectInList && effectiveBottom !== null) &&
            (caretRectInList.bottom + 4 >= effectiveBottom ||
                (effectiveBottom - caretRectInList.bottom) <= Math.max(4, (caretRectInList.height || 16) * 0.6));
        if (isNearListBottom) {
            const xInList = caretRectInList.left || caretRectInList.x || 0;
            if (moveDownFromListBoundary(originListItem, xInList)) {
                return;
            }
        }
    }

    // 1行の末尾リスト項目では、視覚プローブより先に構造ベースで下要素へ移動する。
    // これにより HR を飛び越えて次段落へ着地するケースを防ぐ。
    const boundaryListItemForDown = originListItem ||
        this._getListItemFromContainer(range.startContainer, range.startOffset, 'down') ||
        this.domUtils.getParentElement(range.startContainer, 'LI');
    if (boundaryListItemForDown && range.collapsed && this._isListItemSingleVisualLine(boundaryListItemForDown)) {
        const nextListItem = this._getAdjacentListItem(boundaryListItemForDown, 'next');
        if (!nextListItem) {
            const caretRectInList = this._getCaretRect(range);
            const xInList = caretRectInList ? (caretRectInList.left || caretRectInList.x || 0) : 0;
            if (moveDownFromListBoundary(boundaryListItemForDown, xInList)) {
                return;
            }
        }
    }

    const hasVisualLineBelowInBlock = (block, referenceRange = range) => {
        if (!block || block === this.editor || !referenceRange) {
            return false;
        }
        const currentRect = this._getVisualCaretRectForRange(referenceRange);
        if (!currentRect) {
            return false;
        }
        const currentTop = currentRect.top || currentRect.y || 0;
        const lines = this._getVisualLinesForBlock(block);
        if (lines.length === 0) {
            return false;
        }
        let currentIndex = 0;
        let minDistance = Infinity;
        for (let i = 0; i < lines.length; i++) {
            const distance = Math.abs(lines[i].top - currentTop);
            if (distance < minDistance) {
                minDistance = distance;
                currentIndex = i;
            }
        }
        return currentIndex < lines.length - 1;
    };
    const tryMoveWithinCurrentBlockByVisualLine = () => {
        if (!range || !range.collapsed || !document.caretRangeFromPoint) {
            return false;
        }
        if (originListItem || originPreBlock) {
            return false;
        }

        const currentBlock = this._getBlockFromContainer(range.startContainer, range.startOffset);
        if (!currentBlock || currentBlock === this.editor) {
            return false;
        }
        if (currentBlock.tagName === 'LI' ||
            currentBlock.tagName === 'PRE' ||
            currentBlock.tagName === 'TD' ||
            currentBlock.tagName === 'TH') {
            return false;
        }
        const lines = this._getVisualLinesForBlock(currentBlock);
        if (lines.length < 2) {
            return false;
        }

        const currentRect = this._getVisualCaretRectForRange(range);
        if (!currentRect) {
            return false;
        }
        const currentTop = currentRect.top || currentRect.y || 0;
        let currentIndex = 0;
        let minDistance = Infinity;
        for (let i = 0; i < lines.length; i++) {
            const distance = Math.abs(lines[i].top - currentTop);
            if (distance < minDistance) {
                minDistance = distance;
                currentIndex = i;
            }
        }
        if (currentIndex >= lines.length - 1) {
            return false;
        }
        const currentLine = lines[currentIndex];
        const targetLine = lines[currentIndex + 1];
        if (!targetLine) {
            return false;
        }
        if (targetLine.top <= currentLine.top + 1) {
            return false;
        }

        const currentX = currentRect.left || currentRect.x || 0;
        const atCurrentLineStart = !!currentLine && currentX <= (currentLine.left + 2);
        const targetHeight = Math.max(1, targetLine.bottom - targetLine.top);
        const targetY = targetLine.top + Math.max(1, Math.min(targetHeight * 0.5, targetHeight - 1));
        const findLineStartCaretInBlock = (block, line) => {
            if (!block || !line) {
                return null;
            }

            const pickCandidate = (skipWhitespace) => {
                const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null, false);
                let textNode;
                let best = null;
                let guard = 0;
                while (textNode = walker.nextNode()) {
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
        };
        if (atCurrentLineStart) {
            const lineStartCaret = findLineStartCaretInBlock(currentBlock, targetLine);
            if (lineStartCaret &&
                !(lineStartCaret.node === range.startContainer &&
                    lineStartCaret.offset === range.startOffset)) {
                this._placeCollapsedCaret(selection, lineStartCaret.node, lineStartCaret.offset);
                return true;
            }
        }
        const xCandidates = atCurrentLineStart
            ? [
                targetLine.left + 0.5,
                targetLine.left + 1.5,
                currentX,
                currentX + 1
            ]
            : [
                currentX + 1,
                currentX,
                targetLine.left + 1,
                Math.min(targetLine.right - 1, Math.max(targetLine.left + 1, currentX + 8))
            ];
        const tried = new Set();
        let selectedRange = null;
        let selectedScore = Infinity;

        const trySelectRange = (probeRange) => {
            if (!probeRange || !this.editor.contains(probeRange.startContainer)) {
                return false;
            }
            if (!currentBlock.contains(probeRange.startContainer)) {
                return false;
            }
            const probeRect = this._getVisualCaretRectForRange(probeRange);
            if (!probeRect) {
                return false;
            }
            const probeTop = probeRect.top || probeRect.y || 0;
            if (probeTop < targetLine.top - 3 || probeTop > targetLine.bottom + 3) {
                return false;
            }
            const probeLeft = probeRect.left || probeRect.x || 0;
            const score = atCurrentLineStart ? probeLeft : Math.abs(probeLeft - currentX);
            if (!selectedRange || score < selectedScore) {
                selectedRange = probeRange;
                selectedScore = score;
            }
            return true;
        };

        for (const x of xCandidates) {
            if (!Number.isFinite(x)) continue;
            const key = Math.round(x * 10) / 10;
            if (tried.has(key)) continue;
            tried.add(key);
            const probeRange = document.caretRangeFromPoint(x, targetY);
            trySelectRange(probeRange);
        }

        // 行頭移動時は、ターゲット行の左端に最も近いキャレット位置を探索して採用する。
        if (atCurrentLineStart) {
            for (let dx = 0; dx <= 16; dx += 1) {
                const probeRange = document.caretRangeFromPoint(targetLine.left + dx, targetY);
                trySelectRange(probeRange);
            }
        }

        if (selectedRange) {
            selection.removeAllRanges();
            selection.addRange(selectedRange);
            return true;
        }
        return false;
    };
    if (tryMoveWithinCurrentBlockByVisualLine()) {
        return;
    }

    const normalizeTopLevelIgnorableCaretDown = () => {
        const activeSelection = window.getSelection();
        if (!activeSelection || !activeSelection.rangeCount) {
            return false;
        }
        const activeRange = activeSelection.getRangeAt(0);
        if (!activeRange.collapsed) {
            return false;
        }
        const startContainer = activeRange.startContainer;
        if (!startContainer || startContainer.nodeType !== Node.TEXT_NODE) {
            return false;
        }
        if (startContainer.parentElement !== this.editor) {
            return false;
        }
        if (!this._isIgnorableTextNode(startContainer)) {
            return false;
        }

        const findAdjacentNavigableElement = (node, direction) => {
            let sibling = direction === 'next' ? node.nextSibling : node.previousSibling;
            while (sibling) {
                if (sibling.nodeType === Node.TEXT_NODE) {
                    if (!this._isIgnorableTextNode(sibling)) {
                        return null;
                    }
                    sibling = direction === 'next' ? sibling.nextSibling : sibling.previousSibling;
                    continue;
                }
                if (sibling.nodeType !== Node.ELEMENT_NODE) {
                    sibling = direction === 'next' ? sibling.nextSibling : sibling.previousSibling;
                    continue;
                }
                if (this._isNavigationExcludedElement(sibling) || sibling.tagName === 'BR') {
                    sibling = direction === 'next' ? sibling.nextSibling : sibling.previousSibling;
                    continue;
                }
                return sibling;
            }
            return null;
        };

        const nextElement = findAdjacentNavigableElement(startContainer, 'next');
        if (nextElement && moveToBlockStart(nextElement)) {
            return true;
        }

        return false;
    };

    // 直下が空行ブロックの場合は、次のテキスト行へ飛ばさず空行に入る
    // LI 末尾などで親要素をまたぐケースもあるため、同一親の sibling ではなく
    // 文書順で次のナビゲーション要素を解決する。
    const originBlock = this._getBlockFromContainer(container, range.startOffset);
    if (originBlock) {
        const nextBlock = this._getNextNavigableElementInDocument(originBlock);
        const caretRect = this._getVisualCaretRectForRange(range);
        const blockRect = originBlock.getBoundingClientRect ? originBlock.getBoundingClientRect() : null;
        const lineHeightForBottom = caretRect ? this._getEstimatedLineHeight(range.startContainer, caretRect) : 18;
        const effectiveCaretBottom = !caretRect
            ? null
            : (() => {
                const rectTop = caretRect.top || caretRect.y || 0;
                const rectBottom = caretRect.bottom || (caretRect.y + caretRect.height) || 0;
                const rectHeight = caretRect.height || 0;
                if (rectHeight > lineHeightForBottom * 1.8) {
                    return rectTop + lineHeightForBottom;
                }
                return rectBottom;
            })();
        const hasLineBelowInOriginBlock = hasVisualLineBelowInBlock(originBlock, range);
        const nearBottom = !caretRect || !blockRect || !Number.isFinite(effectiveCaretBottom)
            ? true
            : (effectiveCaretBottom + 4 >= blockRect.bottom ||
                (blockRect.bottom - effectiveCaretBottom) <= Math.max(4, lineHeightForBottom * 0.6));
        const nextLeadingImage = nextBlock ? this._getLeadingImageInBlock(nextBlock) : null;
        if (nextLeadingImage && nearBottom && !hasLineBelowInOriginBlock) {
            const imageRange = document.createRange();
            if (this._collapseRangeBeforeNode(imageRange, nextLeadingImage)) {
                selection.removeAllRanges();
                selection.addRange(imageRange);
                return;
            }
        }
        if (nextBlock && isEffectivelyEmptyBlock(nextBlock)) {
            if (!hasLineBelowInOriginBlock && moveToBlockStart(nextBlock)) {
                return;
            }
        }
    }

    // リスト項目先頭からの下移動は、次のリスト項目へ確定移動する
    const activeListItemForStartNav = originListItem ||
        this._getListItemFromContainer(range.startContainer, range.startOffset, 'down') ||
        this.domUtils.getParentElement(range.startContainer, 'LI');
    const startNavLines = activeListItemForStartNav
        ? this._getVisualLinesForListItemText(activeListItemForStartNav)
        : [];
    if (activeListItemForStartNav &&
        range.collapsed &&
        startNavLines.length <= 1 &&
        isCollapsedRangeAtListTextStart(range, activeListItemForStartNav)) {
        const caretRectAtStart = this._getCaretRect(range);
        const xAtStart = caretRectAtStart ? (caretRectAtStart.left || caretRectAtStart.x || 0) : 0;
        const nextListItem = this._getAdjacentListItem(activeListItemForStartNav, 'next');
        if (nextListItem) {
            if (this._placeCursorInListItemAtX(nextListItem, xAtStart, 'down', selection)) {
                return;
            }
            const fallbackNode = this._getFirstDirectTextNode(nextListItem) || this._getLastDirectTextNode(nextListItem);
            if (fallbackNode) {
                this._placeCollapsedCaret(selection, fallbackNode, 0);
                return;
            }
        } else if (moveDownFromListBoundary(activeListItemForStartNav, xAtStart)) {
            return;
        }
    }

    const tryNativeMoveDownOneVisualLine = () => {
        if (!selection.modify || !range.collapsed) {
            return false;
        }
        if (originListItem || originPreBlock) {
            return false;
        }

        const beforeRange = range.cloneRange();
        const beforeContainer = beforeRange.startContainer;
        const beforeOffset = beforeRange.startOffset;
        const beforeRect = this._getVisualCaretRectForRange(beforeRange);
        const beforeTop = beforeRect ? (beforeRect.top || beforeRect.y || 0) : null;
        const beforeScrollTop = this.editor.scrollTop;
        const beforeEditorRect = this.editor.getBoundingClientRect
            ? this.editor.getBoundingClientRect()
            : null;
        const beforeContentTop = Number.isFinite(beforeTop) && beforeEditorRect
            ? beforeTop - beforeEditorRect.top + beforeScrollTop
            : null;
        const rejectNativeMove = () => {
            this._restoreOriginalCaret(selection, originContainer, originOffset);
            // Selection.modify() can reveal its probe target synchronously. A rejected
            // probe must not leave that browser-generated scroll behind.
            if (Math.abs(this.editor.scrollTop - beforeScrollTop) >= 1) {
                this.editor.scrollTop = beforeScrollTop;
            }
            return false;
        };

        try {
            selection.modify('move', 'forward', 'line');
        } catch (e) {
            return false;
        }

        const afterSelection = window.getSelection();
        if (!afterSelection || !afterSelection.rangeCount) {
            return rejectNativeMove();
        }

        const afterRange = afterSelection.getRangeAt(0);
        const movedByNative = afterRange.startContainer !== beforeContainer ||
            afterRange.startOffset !== beforeOffset ||
            afterRange.endContainer !== beforeContainer ||
            afterRange.endOffset !== beforeOffset;
        if (!movedByNative || !this.editor.contains(afterRange.startContainer)) {
            return rejectNativeMove();
        }

        const afterRect = this._getVisualCaretRectForRange(afterRange);
        const afterTop = afterRect ? (afterRect.top || afterRect.y || 0) : null;
        const afterEditorRect = this.editor.getBoundingClientRect
            ? this.editor.getBoundingClientRect()
            : null;
        const afterContentTop = Number.isFinite(afterTop) && afterEditorRect
            ? afterTop - afterEditorRect.top + this.editor.scrollTop
            : null;
        const movedDown = Number.isFinite(beforeContentTop) &&
            Number.isFinite(afterContentTop) &&
            afterContentTop > beforeContentTop + 2;
        if (!movedDown) {
            return rejectNativeMove();
        }

        // Compare editor-content coordinates. Viewport coordinates can look only one
        // line apart after the browser scrolls a far-away probe target into view.
        if (beforeRect && afterRect) {
            const beforeLineHeight = this._getEstimatedLineHeight(beforeRange.startContainer, beforeRect);
            const deltaY = afterContentTop - beforeContentTop;
            if (deltaY > beforeLineHeight * 1.65) {
                return rejectNativeMove();
            }
        }

        const movedIntoExcludedElement =
            this._isInNavigationExcludedElement(afterRange.startContainer);
        if (movedIntoExcludedElement) {
            return rejectNativeMove();
        }

        // A one-line move may cross into the immediately following top-level block,
        // but it must never skip intervening blocks and land near the document end.
        const afterTopLevelBlock = getTopLevelBlockForNavigation(
            afterRange.startContainer,
            afterRange.startOffset
        );
        if (originTopLevelBlock && afterTopLevelBlock &&
            originTopLevelBlock !== afterTopLevelBlock) {
            const immediateNextBlock = this._getNextNavigableElementInDocument(originTopLevelBlock);
            if (immediateNextBlock !== afterTopLevelBlock) {
                return rejectNativeMove();
            }
        }

        const landedOnTopLevelIgnorableText =
            afterRange.collapsed &&
            afterRange.startContainer &&
            afterRange.startContainer.nodeType === Node.TEXT_NODE &&
            afterRange.startContainer.parentElement === this.editor &&
            this._isIgnorableTextNode(afterRange.startContainer);
        if (landedOnTopLevelIgnorableText) {
            if (normalizeTopLevelIgnorableCaretDown()) {
                return true;
            }
            return rejectNativeMove();
        }

        return true;
    };
    if (tryNativeMoveDownOneVisualLine()) {
        return;
    }

    range = selection.getRangeAt(0);
    container = range.startContainer;

    // デフォルトの動作：カーソルを下に移動
    let rect = this._getVisualCaretRectForRange(range);
    if (!rect) {
        return;
    }

    const estimatedLineHeight = this._getEstimatedLineHeight(range.startContainer, rect);
    const currentX = rect.left || rect.x || 0;
    const rectTop = rect.top || rect.y || 0;
    const rectBottom = rect.bottom || (rect.y + rect.height) || 0;
    const rangeStartsAtElementBoundary = range.startContainer && range.startContainer.nodeType === Node.ELEMENT_NODE;
    const rectLooksLikeBlockBounds = Number.isFinite(rect.height) && rect.height > estimatedLineHeight * 1.8;
    const currentY = (rangeStartsAtElementBoundary || rectLooksLikeBlockBounds)
        ? (rectTop + estimatedLineHeight)
        : rectBottom;
    const lineStep = estimatedLineHeight;

    let moved = false;

    const tryMoveAt = (targetY) => {
        const elementBelow = document.elementFromPoint(currentX, targetY);
        if (elementBelow && this.editor.contains(elementBelow) && elementBelow.tagName === 'HR') {
            const newRange = document.createRange();
            newRange.selectNode(elementBelow);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return true;
        }
        if (!elementBelow || !this.editor.contains(elementBelow)) {
            return false;
        }
        // 表の左右の端は表の高さいっぱいに広がるため、行頭から↓でも当たる
        // （端は pointer-events: none なので、ラッパー自体に当たることもある）。
        // 端を飛ばして表の下まで進まず、先頭行のセルに置く。
        const tableBelow = elementBelow.closest?.('td, th')
            ? null
            : elementBelow.closest?.('.md-table-wrapper');
        if (tableBelow && !tableBelow.contains(container) &&
            this._placeCursorInTableWrapperAtX(tableBelow, currentX, selection, 'down')) {
            return true;
        }

        const caretRange = document.caretRangeFromPoint(currentX, targetY);
        if (!caretRange || this._isInNavigationExcludedElement(caretRange.startContainer)) {
            return false;
        }
        if (!originPreBlock) {
            const targetCode = this.domUtils.getParentElement(caretRange.startContainer, 'CODE');
            const targetPre = targetCode ? this.domUtils.getParentElement(targetCode, 'PRE') : null;
            if (targetPre && this._selectCodeBlockLanguageLabel(targetPre, selection)) {
                return true;
            }
        }
        const newRect = caretRange.getBoundingClientRect();
        const newY = newRect.bottom || (newRect.y + newRect.height);
        if (newY <= currentY + 4) {
            return false;
        }

        try {
            const targetContainer = caretRange.startContainer;
            const targetTopLevelBlock = getTopLevelBlockForNavigation(
                targetContainer,
                caretRange.startOffset
            );
            if (originTopLevelBlock &&
                targetTopLevelBlock &&
                originTopLevelBlock !== targetTopLevelBlock) {
                let between = this._getNextNavigableElementInDocument(originTopLevelBlock);
                let guard = 0;
                while (between && guard < 2000) {
                    guard++;
                    if (between.tagName === 'HR') {
                        const hrRange = document.createRange();
                        hrRange.selectNode(between);
                        selection.removeAllRanges();
                        selection.addRange(hrRange);
                        return true;
                    }
                    const leadingImage = this._getLeadingImageInBlock(between);
                    if (leadingImage) {
                        const imageRange = document.createRange();
                        if (this._collapseRangeBeforeNode(imageRange, leadingImage)) {
                            selection.removeAllRanges();
                            selection.addRange(imageRange);
                            return true;
                        }
                    }
                    if (between === targetTopLevelBlock) {
                        break;
                    }
                    between = this._getNextNavigableElementInDocument(between);
                }
            }
            let targetListItem = this.domUtils.getParentElement(targetContainer, 'LI');
            if (!targetListItem) {
                targetListItem = this._getListItemFromContainer(
                    targetContainer,
                    caretRange.startOffset,
                    'down'
                );
            }
            if (targetListItem) {
                if (this._isIndentWrapperListItem(targetListItem)) {
                    const resolvedListItem =
                        this._getAdjacentListItem(targetListItem, 'next') ||
                        this._getAdjacentListItem(targetListItem, 'prev');
                    return !!(
                        resolvedListItem &&
                        this._placeCursorInListItemAtX(resolvedListItem, currentX, 'down', selection)
                    );
                }

                if (originListHasVisualLineBelow &&
                    originListItem &&
                    targetListItem !== originListItem) {
                    return false;
                }
                // リスト内の移動は専用ロジックに委譲し、X位置を維持する
                // （先頭固定にすると階層跨ぎで見た目位置が崩れる）
                if (!(originIsEmptyWithNested && originNestedList && originNestedList.contains(targetListItem))) {
                    if (this._placeCursorInListItemAtX(targetListItem, currentX, 'down', selection)) {
                        return true;
                    }
                }

                const textNodes = [];
                const walker = document.createTreeWalker(
                    targetListItem,
                    NodeFilter.SHOW_TEXT,
                    {
                        acceptNode: function (node) {
                            let parent = node.parentElement;
                            while (parent && parent !== targetListItem) {
                                if (parent.tagName === 'UL' || parent.tagName === 'OL') {
                                    return NodeFilter.FILTER_REJECT;
                                }
                                parent = parent.parentElement;
                            }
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
                    if (originIsEmptyWithNested && originNestedList && originNestedList.contains(targetListItem)) {
                        caretRange.setStart(textNodes[0], 0);
                        caretRange.collapse(true);
                    } else if (targetContainer.nodeType !== 3) {
                        caretRange.setStart(textNodes[0], 0);
                        caretRange.collapse(true);
                    } else {
                        const isInListItemText = textNodes.some(node => node === targetContainer);
                        if (!isInListItemText) {
                            caretRange.setStart(textNodes[0], 0);
                            caretRange.collapse(true);
                        } else {
                            const textRange = document.createRange();
                            textRange.selectNodeContents(targetContainer);
                            const textRect = textRange.getBoundingClientRect();
                            if (currentX < textRect.left) {
                                caretRange.setStart(textNodes[0], 0);
                                caretRange.collapse(true);
                            } else if (currentX > textRect.right) {
                                const lastTextNode = textNodes[textNodes.length - 1];
                                caretRange.setStart(lastTextNode, lastTextNode.textContent.length);
                                caretRange.collapse(true);
                            }
                        }
                    }
                } else {
                    const newTextNode = document.createTextNode('');
                    this._insertTextNodeIntoListItem(targetListItem, newTextNode);
                    caretRange.setStart(newTextNode, 0);
                    caretRange.collapse(true);
                }
            } else {
                // 非リストブロック要素（見出し、段落等）の場合
                // テキスト行の中心Yで再プローブして正確なX位置を取得する
                const lineCenterY = newRect.height > 0
                    ? newRect.top + newRect.height / 2
                    : newRect.top;
                if (lineCenterY > 0 && Math.abs(lineCenterY - targetY) > 2) {
                    const adjustedRange = document.caretRangeFromPoint(currentX, lineCenterY);
                    if (adjustedRange && this.editor.contains(adjustedRange.startContainer) &&
                        !this._isInNavigationExcludedElement(adjustedRange.startContainer)) {
                        caretRange.setStart(adjustedRange.startContainer, adjustedRange.startOffset);
                        caretRange.collapse(true);
                    }
                }
            }

            selection.removeAllRanges();
            selection.addRange(caretRange);
            return true;
        } catch (e) {
            return false;
        }
    };

    // 視覚的な移動を試みる（近い行から段階的に探索）
    for (let step = 1; step <= 6; step++) {
        const targetY = currentY + lineStep * step;
        if (tryMoveAt(targetY)) {
            moved = true;
            break;
        }
    }

    if (moved) {
        const currentSelection = window.getSelection();
        if (!currentSelection || !currentSelection.rangeCount) {
            moved = false;
        } else {
            const afterRange = currentSelection.getRangeAt(0);
            const afterRect = this._getCaretRect(afterRange);
            const afterBottom = afterRect ? (afterRect.bottom || (afterRect.y + afterRect.height) || 0) : null;
            if (afterBottom === null || afterBottom <= currentY + 2) {
                moved = false;
            } else {
                const landedOnTopLevelIgnorableText =
                    afterRange.collapsed &&
                    afterRange.startContainer &&
                    afterRange.startContainer.nodeType === Node.TEXT_NODE &&
                    afterRange.startContainer.parentElement === this.editor &&
                    this._isIgnorableTextNode(afterRange.startContainer);
                if (landedOnTopLevelIgnorableText && !normalizeTopLevelIgnorableCaretDown()) {
                    moved = false;
                }
            }
        }
    }

    if (!moved) {
        let listItemForDown = originListItem;
        if (!listItemForDown) {
            const currentSelection = window.getSelection();
            if (currentSelection && currentSelection.rangeCount > 0) {
                const currentRange = currentSelection.getRangeAt(0);
                listItemForDown = this._getListItemFromContainer(currentRange.startContainer, currentRange.startOffset, 'down') ||
                    this.domUtils.getParentElement(currentRange.startContainer, 'LI');
            }
        }
        if (!listItemForDown) {
            listItemForDown = this._getListItemFromContainer(container, range.startOffset, 'down') ||
                this.domUtils.getParentElement(container, 'LI');
        }
        if (originListHasVisualLineBelow) {
            listItemForDown = null;
        }
        const nextListItem = listItemForDown ? this._getAdjacentListItem(listItemForDown, 'next') : null;
        if (nextListItem) {
            if (this._placeCursorInListItemAtX(nextListItem, currentX, 'down', selection)) {
                return;
            }
        }
    }

    // A caret between top-level blocks trails the block before it. The
    // editor itself must never be the anchor: its siblings are outside
    // the document.
    const getBlockBeforeTopLevelCaret = () => (range.startOffset > 0
        ? getTopLevelBlockForNavigation(this.editor, range.startOffset)
        : null);

    // 視覚的な移動が失敗した場合、構造的な移動を試みる
    if (!moved) {
        // 現在のブロック要素を特定
        let currentBlock = container;
        while (currentBlock && currentBlock !== this.editor && !this.domUtils.isBlockElement(currentBlock)) {
            currentBlock = currentBlock.parentElement;
        }
        if (currentBlock === this.editor) {
            currentBlock = getBlockBeforeTopLevelCaret();
        }

        // ブロックの下端付近にいるかチェック
        // 視覚移動失敗時は基本的にブロックの端にいるとみなしてよいが、念のためチェック
        // ただし、視覚移動が失敗した時点で「構造的な次の要素に行くしかない」状況であることが多い
        let isAtBottom = false;

        if (currentBlock && currentBlock !== this.editor && currentBlock.tagName !== 'TD' && currentBlock.tagName !== 'TH') {
            // 厳密なBottomチェックは不要かもしれないが、一応行う
            const blockRect = currentBlock.getBoundingClientRect();
            // CaretがBlock Bottom付近にあるか
            if (currentY + 20 >= blockRect.bottom || (blockRect.bottom - currentY) < 40) {
                isAtBottom = true;
            }
        } else {
            // ブロック特定失敗時等は安全策としてFallback試行
            isAtBottom = true;
        }

        if (isAtBottom && currentBlock) {
            let nextElement = this._getNextNavigableElementSibling(currentBlock);
            // 水平線の場合は水平線全体を選択
            if (nextElement && nextElement.tagName === 'HR') {
                const newRange = document.createRange();
                newRange.selectNode(nextElement);
                selection.removeAllRanges();
                selection.addRange(newRange);
                return;
            }
            if (nextElement) {
                if (nextElement.tagName === 'PRE' && this._selectCodeBlockLanguageLabel(nextElement, selection)) {
                    return;
                }
                // X位置を維持してカーソルを配置する
                let placed = false;
                const firstNode = this._getFirstNavigableTextNode(nextElement);
                if (firstNode) {
                    const text = firstNode.textContent || '';
                    if (text.length > 0) {
                        const firstCharRange = document.createRange();
                        firstCharRange.setStart(firstNode, 0);
                        firstCharRange.setEnd(firstNode, Math.min(1, text.length));
                        const firstCharRect = firstCharRange.getBoundingClientRect();
                        if (firstCharRect && firstCharRect.height > 0) {
                            const lineCenterY = firstCharRect.top + firstCharRect.height / 2;
                            const caretRange = document.caretRangeFromPoint(currentX, lineCenterY);
                            if (caretRange && nextElement.contains(caretRange.startContainer)) {
                                this._placeCollapsedCaret(selection, caretRange.startContainer, caretRange.startOffset);
                                placed = true;
                            }
                        }
                    }
                }
                if (!placed) {
                    const newRange = document.createRange();
                    if (firstNode) {
                        newRange.setStart(firstNode, 0);
                    } else {
                        newRange.setStart(nextElement, 0);
                    }
                    newRange.collapse(true);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                }
                moved = true;
            }
        }
    }

    if (moved) {
        const currentSelection = window.getSelection();
        if (!currentSelection || !currentSelection.rangeCount) {
            moved = false;
        } else {
            const currentRange = currentSelection.getRangeAt(0);
            if (currentRange.startContainer === originContainer &&
                currentRange.startOffset === originOffset &&
                currentRange.endContainer === originContainer &&
                currentRange.endOffset === originOffset) {
                moved = false;
            }
        }
    }

    if (!moved) {
        const anchor = container === this.editor
            ? getBlockBeforeTopLevelCaret()
            : this._getBlockFromContainer(container) ||
                (container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement);
        const nextElement = anchor ? this._getNextNavigableElementInDocument(anchor) : null;
        if (nextElement) {
            if (nextElement.tagName === 'PRE' && this._selectCodeBlockLanguageLabel(nextElement, selection)) {
                return;
            }
            // X位置を維持してカーソルを配置する
            let placed = false;
            const firstNode = this._getFirstNavigableTextNode(nextElement);
            if (firstNode) {
                const text = firstNode.textContent || '';
                if (text.length > 0) {
                    const firstCharRange = document.createRange();
                    firstCharRange.setStart(firstNode, 0);
                    firstCharRange.setEnd(firstNode, Math.min(1, text.length));
                    const firstCharRect = firstCharRange.getBoundingClientRect();
                    if (firstCharRect && firstCharRect.height > 0) {
                        const lineCenterY = firstCharRect.top + firstCharRect.height / 2;
                        const caretRange = document.caretRangeFromPoint(currentX, lineCenterY);
                        if (caretRange && nextElement.contains(caretRange.startContainer)) {
                            this._placeCollapsedCaret(selection, caretRange.startContainer, caretRange.startOffset);
                            placed = true;
                        }
                    }
                }
            }
            if (!placed) {
                const newRange = document.createRange();
                if (firstNode) {
                    newRange.setStart(firstNode, 0);
                } else {
                    newRange.setStart(nextElement, 0);
                }
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);
            }
            return;
        }

        const listContainer = this.domUtils.getParentElement(container, 'UL') ||
            this.domUtils.getParentElement(container, 'OL');
        if (listContainer && listContainer.parentElement) {
            let outerList = listContainer;
            while (outerList.parentElement && outerList.parentElement.tagName === 'LI') {
                const parentLi = outerList.parentElement;
                const parentList = parentLi.parentElement;
                if (parentList && (parentList.tagName === 'UL' || parentList.tagName === 'OL')) {
                    outerList = parentList;
                } else {
                    break;
                }
            }

            const newP = document.createElement('p');
            newP.setAttribute('data-mdw-code-gap', 'true');
            newP.appendChild(document.createElement('br'));
            if (outerList.nextSibling) {
                outerList.parentElement.insertBefore(newP, outerList.nextSibling);
            } else {
                outerList.parentElement.appendChild(newP);
            }

            this._placeCollapsedCaret(selection, newP, 0);
            return;
        }
    }
}
