// @ts-nocheck
/**
 * 横方向（右・左）カーソル移動ロジック
 * CursorManager インスタンスを this として呼び出される
 */

const INLINE_CODE_RIGHT_CARET_ANCHOR = '\u200B';

export function moveCursorForward(notifyCallback) {
    this.resetCodeVerticalNavigation?.();
    const selection = window.getSelection();
    if (!selection) return false;
    if (this.moveAcrossCalloutType?.(selection, 'forward')) {
        this.clearInlineCodeBoundaryState();
        this._clearForwardImageStep();
        return true;
    }
    if (this.moveAcrossFootnoteReference?.(selection, 'forward')) {
        this.clearInlineCodeBoundaryState();
        this._clearForwardImageStep();
        return true;
    }
    if (!selection.rangeCount) return false;
    if (this._collapseTextSelectionForNavigation(selection, 'forward')) return true;
    let range = selection.getRangeAt(0);
    let node = range.startContainer;
    let offset = range.startOffset;
    if (this._consumeInlineCodeLeftBoundaryForward(selection)) {
        return true;
    }
    const applyRange = (targetRange) => {
        this._adjustIntoInlineCodeBoundary(targetRange, 'forward');
        selection.removeAllRanges();
        selection.addRange(targetRange);
    };
    const isEffectivelyEmptyBlock = (block) => {
        if (!block) return false;
        const text = (block.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
        if (text !== '') return false;
        const meaningfulChild = Array.from(block.childNodes).some(child => {
            if (child.nodeType === Node.ELEMENT_NODE) {
                if (child.tagName === 'BR') return false;
                if (this._isNavigationExcludedElement(child)) return false;
                return true;
            }
            if (child.nodeType === Node.TEXT_NODE) {
                return !this._isIgnorableTextNode(child);
            }
            return false;
        });
        return !meaningfulChild;
    };
    const getCurrentBlockForNode = (target) => {
        let block = target && target.nodeType === Node.ELEMENT_NODE ? target : target?.parentElement;
        while (block && block !== this.editor && !this.domUtils.isBlockElement(block)) {
            block = block.parentElement;
        }
        return block && block !== this.editor ? block : null;
    };
    const isTrailingEmptyBlock = (target) => {
        const block = getCurrentBlockForNode(target);
        if (!block) return false;
        if (!isEffectivelyEmptyBlock(block)) return false;
        return !this._getNextNavigableElementInDocument(block);
    };
    const moveToCodeBlockLabel = (target) => {
        if (!target || target.nodeType !== Node.ELEMENT_NODE || target.tagName !== 'PRE') {
            return false;
        }
        return this._selectCodeBlockLanguageLabel(target, selection);
    };
    const shouldTreatAsHorizontalEmptyBlock = (block) => {
        if (!block || !isEffectivelyEmptyBlock(block)) return false;
        if (block.tagName === 'LI' || block.tagName === 'TD' || block.tagName === 'TH' || block.tagName === 'PRE') {
            return false;
        }
        return true;
    };
    const moveToBlockStart = (block) => {
        block = this._getCalloutBoundaryBlock(block, 'down');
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
        if (this._placeCursorBeforeLeadingInlineCode(block, selection)) {
            return true;
        }
        if (moveToCodeBlockLabel(block)) {
            return true;
        }
        const leadingImage = this._getLeadingImageInBlock(block);
        if (leadingImage) {
            const imageRange = document.createRange();
            if (this._collapseRangeBeforeNode(imageRange, leadingImage)) {
                applyRange(imageRange);
                return true;
            }
        }
        const firstNode = this._getFirstNavigableTextNode(block);
        const targetRange = document.createRange();
        if (firstNode) {
            if (moveToInlineCodeOutsideLeftFromTextNode(firstNode)) {
                return true;
            }
            const text = firstNode.textContent || '';
            const firstOffset = this._getFirstNonZwspOffset(text);
            targetRange.setStart(firstNode, firstOffset !== null ? firstOffset : 0);
        } else {
            if (block.tagName === 'P') {
                const hasText = (block.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim() !== '';
                const hasBr = !!block.querySelector('br');
                if (!hasText && !hasBr) {
                    block.appendChild(document.createElement('br'));
                }
            }
            targetRange.setStart(block, 0);
        }
        targetRange.collapse(true);
        applyRange(targetRange);
        return true;
    };
    const moveToInlineCodeOutsideLeftFromTextNode = (targetTextNode) => {
        if (!targetTextNode || targetTextNode.nodeType !== Node.TEXT_NODE) {
            return false;
        }
        const inlineCode = this.domUtils.getParentElement(targetTextNode, 'CODE');
        if (!inlineCode || this.domUtils.getParentElement(inlineCode, 'PRE')) {
            return false;
        }
        return this._placeCursorBeforeInlineCodeElement(inlineCode, selection);
    };

    if (isTrailingEmptyBlock(node)) {
        return true;
    }

    if (this._normalizeSelectionForNavigation(selection)) return true;
    range = selection.getRangeAt(0);
    node = range.startContainer;
    offset = range.startOffset;
    const tryEnterInlineCodeFromOutsideLeft = () => {
        if (!selection || !selection.rangeCount || !selection.isCollapsed) {
            return false;
        }
        const currentRange = selection.getRangeAt(0);
        const currentContainer = currentRange.startContainer;
        const currentCode = this.domUtils.getParentElement(currentContainer, 'CODE');
        const currentPre = currentCode ? this.domUtils.getParentElement(currentCode, 'PRE') : null;
        if (currentCode && !currentPre) {
            return false;
        }

        let targetInlineCode = null;
        if (currentContainer && currentContainer.nodeType === Node.TEXT_NODE) {
            const nextSibling = currentContainer.nextSibling;
            if (nextSibling &&
                nextSibling.nodeType === Node.ELEMENT_NODE &&
                this._getLeadingInlineCodeElement(nextSibling)) {
                targetInlineCode = this._getLeadingInlineCodeElement(nextSibling);
            } else if (
                nextSibling &&
                nextSibling.nodeType === Node.TEXT_NODE &&
                this._isInlineCodeBoundaryPlaceholder(nextSibling)
            ) {
                const nextCode = nextSibling.nextSibling;
                if (nextCode &&
                    nextCode.nodeType === Node.ELEMENT_NODE &&
                    this._getLeadingInlineCodeElement(nextCode)) {
                    targetInlineCode = this._getLeadingInlineCodeElement(nextCode);
                }
            }
        } else if (currentContainer && currentContainer.nodeType === Node.ELEMENT_NODE) {
            const candidate = currentContainer.childNodes[currentRange.startOffset] || null;
            if (candidate &&
                candidate.nodeType === Node.ELEMENT_NODE &&
                candidate.tagName === 'CODE' &&
                !this.domUtils.getParentElement(candidate, 'PRE')) {
                targetInlineCode = candidate;
            } else if (candidate && candidate.nodeType === Node.ELEMENT_NODE) {
                targetInlineCode = this._getLeadingInlineCodeElement(candidate);
            } else if (candidate &&
                candidate.nodeType === Node.TEXT_NODE &&
                this._isInlineCodeBoundaryPlaceholder(candidate)) {
                const nextSibling = candidate.nextSibling;
                if (nextSibling &&
                    nextSibling.nodeType === Node.ELEMENT_NODE &&
                    nextSibling.tagName === 'CODE' &&
                    !this.domUtils.getParentElement(nextSibling, 'PRE')) {
                    targetInlineCode = nextSibling;
                }
            }
        }

        if (!targetInlineCode) {
            return false;
        }
        if (!this._isRangeOutsideLeftOfInlineCode(currentRange, targetInlineCode)) {
            return false;
        }

        this.clearInlineCodeBoundaryState();
        return this._placeCursorInsideInlineCodeStart(targetInlineCode, selection);
    };
    if (tryEnterInlineCodeFromOutsideLeft()) {
        return true;
    }
    // Some WebView engines occasionally normalize image selections to a
    // collapsed caret with startContainer=IMG. If we re-select the image
    // here, the caret can get stuck and never reach the right edge.
    // Normalize directly to "after image" first.
    if (range.collapsed &&
        node &&
        node.nodeType === Node.ELEMENT_NODE &&
        node.tagName === 'IMG') {
        const edgeRange = document.createRange();
        if (this._collapseRangeAfterNode(edgeRange, node)) {
            applyRange(edgeRange);
            return true;
        }
        const imageRange = document.createRange();
        imageRange.selectNode(node);
        selection.removeAllRanges();
        selection.addRange(imageRange);
        return true;
    }
    if (this._normalizeCollapsedImageAnchor(selection, 'forward')) {
        return true;
    }
    range = selection.getRangeAt(0);
    node = range.startContainer;
    offset = range.startOffset;

    // 画像右エッジ（画像直後）では、次の行（次ブロック）先頭へ進む。
    if (range.collapsed) {
        const imageBehind = this._getImageBehindFromCollapsedRange(range);
        if (imageBehind && !this._isCollapsedRangeAtNodeBoundary(range, imageBehind, 'after')) {
            const edgeRange = document.createRange();
            if (this._collapseRangeAfterNode(edgeRange, imageBehind)) {
                applyRange(edgeRange);
                return true;
            }
        }
        if (imageBehind && this._isCollapsedRangeAtNodeBoundary(range, imageBehind, 'after')) {
            const imageBlock = getCurrentBlockForNode(imageBehind);
            const trailingImage = imageBlock
                ? (imageBlock.tagName === 'LI'
                    ? this._getListItemEdgeImage(imageBlock, 'end')
                    : this._getTrailingImageInBlock(imageBlock))
                : (imageBehind.parentElement === this.editor ? imageBehind : null);
            if (trailingImage === imageBehind) {
                const boundaryNode = this._getImageCaretAnchorNode(imageBehind) || imageBehind;
                const nextElementAfterImage = this._getNextNavigableElementInDocument(boundaryNode);
                if (nextElementAfterImage) {
                    if (this._placeCursorInFirstListItem(nextElementAfterImage, selection)) {
                        return true;
                    }
                    if (moveToBlockStart(nextElementAfterImage)) {
                        return true;
                    }
                } else {
                    return true;
                }
            }
        }
    }

    // Element-boundary before inline code should land on outside-left first.
    if (node && node.nodeType === Node.ELEMENT_NODE) {
        const candidate = node.childNodes[offset] || null;
        const isInlineCodeCandidate = !!(candidate &&
            candidate.nodeType === Node.ELEMENT_NODE &&
            candidate.tagName === 'CODE' &&
            !this.domUtils.getParentElement(candidate, 'PRE'));
        if (isInlineCodeCandidate) {
            if (this._placeCursorBeforeInlineCodeElement(candidate, selection)) {
                return true;
            }
        }
    }

    const currentListItem = this._getListItemFromContainer(node, offset, 'down') ||
        this.domUtils.getParentElement(node, 'LI');
    const isInlineCodeOutsideRightPlaceholder = !!(
        node &&
        node.nodeType === Node.TEXT_NODE &&
        this._isInlineCodeBoundaryPlaceholder(node) &&
        node.previousSibling &&
        node.previousSibling.nodeType === Node.ELEMENT_NODE &&
        this._getTrailingInlineCodeElement(node.previousSibling)
    );
    const nextNavigableSiblingFromPlaceholder = isInlineCodeOutsideRightPlaceholder
        ? this._getNextSiblingForNavigation(node)
        : null;
    const hasNavigableInlineContinuationInListItem = !!(
        currentListItem &&
        nextNavigableSiblingFromPlaceholder &&
        currentListItem.contains(nextNavigableSiblingFromPlaceholder) &&
        !(
            nextNavigableSiblingFromPlaceholder.nodeType === Node.ELEMENT_NODE &&
            (nextNavigableSiblingFromPlaceholder.tagName === 'UL' ||
                nextNavigableSiblingFromPlaceholder.tagName === 'OL')
        )
    );
    if (currentListItem && range.collapsed) {
        const lastDirectText = this._getLastDirectTextNode(currentListItem);
        let isAtListEnd = false;

        // data-preserve-emptyなリストアイテムは常に末尾として扱い、
        // →キーで即座に次の要素に移動する（&nbsp;等を通過させない）
        if (currentListItem.getAttribute('data-preserve-empty') === 'true') {
            isAtListEnd = true;
        } else if (node.nodeType === Node.TEXT_NODE) {
            if (lastDirectText && node === lastDirectText) {
                const text = node.textContent || '';
                const lastNonZwsp = this._getLastNonZwspOffset(text);
                const logicalEndOffset = lastNonZwsp === null ? 0 : Math.min(text.length, lastNonZwsp + 1);
                isAtListEnd = offset >= logicalEndOffset;
            } else if (
                isInlineCodeOutsideRightPlaceholder &&
                currentListItem.contains(node) &&
                !hasNavigableInlineContinuationInListItem
            ) {
                // Treat the outside-right inline-code placeholder as list-end.
                isAtListEnd = true;
            }
        } else if (node === currentListItem) {
            isAtListEnd = offset >= currentListItem.childNodes.length;
        }

        if (isAtListEnd) {
            const nextListItem = this._getAdjacentListItem(currentListItem, 'next');
            if (nextListItem) {
                const leadingImage = this._getListItemEdgeImage(nextListItem, 'start');
                if (leadingImage) {
                    const imageRange = document.createRange();
                    if (this._collapseRangeBeforeNode(imageRange, leadingImage)) {
                        applyRange(imageRange);
                        return true;
                    }
                }
                let targetNode = this._getFirstDirectTextNode(nextListItem) ||
                    this._getLastDirectTextNode(nextListItem);
                if (!targetNode) {
                    const textNodeFallback = document.createTextNode('');
                    this._insertTextNodeIntoListItem(nextListItem, textNodeFallback);
                    targetNode = textNodeFallback;
                }

                const text = targetNode.textContent || '';
                const firstNonZwsp = this._getFirstNonZwspOffset(text);
                const targetOffset = firstNonZwsp !== null ? firstNonZwsp : 0;
                const newRange = document.createRange();
                newRange.setStart(targetNode, targetOffset);
                newRange.collapse(true);
                applyRange(newRange);
                return true;
            }

            // 最後のリスト項目末尾では、リスト外の次ブロック（空行含む）へ移動
            let outerList = currentListItem.parentElement;
            while (outerList && outerList.parentElement && outerList.parentElement.tagName === 'LI') {
                const parentLi = outerList.parentElement;
                const parentList = parentLi.parentElement;
                if (parentList && (parentList.tagName === 'UL' || parentList.tagName === 'OL')) {
                    outerList = parentList;
                } else {
                    break;
                }
            }
            const listBoundary = outerList || currentListItem;
            const nextElementAfterList = this._getNextNavigableElementInDocument(listBoundary);
            let targetAfterList = nextElementAfterList;
            if (isInlineCodeOutsideRightPlaceholder) {
                while (targetAfterList && shouldTreatAsHorizontalEmptyBlock(targetAfterList)) {
                    const nextAfterEmpty = this._getNextNavigableElementInDocument(targetAfterList);
                    if (!nextAfterEmpty) break;
                    targetAfterList = nextAfterEmpty;
                }
            }
            if (targetAfterList && moveToBlockStart(targetAfterList)) {
                return true;
            }
        }
    }

    const currentBlock = getCurrentBlockForNode(node);
    if (shouldTreatAsHorizontalEmptyBlock(currentBlock)) {
        const nextBlock = this._getNextNavigableElementSibling(currentBlock) ||
            this._getNextNavigableElementInDocument(currentBlock);
        if (!nextBlock) {
            return true;
        }
        if (moveToBlockStart(nextBlock)) {
            return true;
        }
    }

    const selectedImage = this._getSelectedImageNode(range);
    if (selectedImage) {
        this._clearForwardImageStep();
        const newRange = document.createRange();
        if (this._collapseRangeAfterNode(newRange, selectedImage)) {
            applyRange(newRange);
            return true;
        }
    }

    // 行内画像（テキスト直後のIMG）では、左エッジを1ステップ挟んでから画像全体選択に進める
    if (range.collapsed && node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent || '';
        if (offset >= text.length) {
            const sibling = this._getNextSiblingForNavigation(node);
            const boundaryImage = this._getImageFromNavigationCandidate(sibling);
            if (boundaryImage) {
                if (!this._isSameForwardImageStep(boundaryImage, node, offset)) {
                    this._setForwardImageStep(boundaryImage, node, offset);
                    const edgeRange = document.createRange();
                    if (this._collapseRangeBeforeNode(edgeRange, boundaryImage)) {
                        applyRange(edgeRange);
                    }
                    return true;
                }
                this._clearForwardImageStep();
            } else {
                this._clearForwardImageStep();
            }
        } else {
            this._clearForwardImageStep();
        }
    } else {
        this._clearForwardImageStep();
    }

    const imageAhead = this._getImageAheadFromCollapsedRange(range);
    if (imageAhead) {
        this._clearForwardImageStep();
        const newRange = document.createRange();
        newRange.selectNode(imageAhead);
        selection.removeAllRanges();
        selection.addRange(newRange);
        return true;
    }
    this._clearForwardImageStep();

    // インラインコード要素内かチェック
    const codeElement = this.domUtils.getParentElement(node, 'CODE');
    const preBlock = codeElement ? this.domUtils.getParentElement(codeElement, 'PRE') : null;
    if (codeElement && !preBlock) {
        const cursorInfo = this._getInlineCodeCursorInfo(range, codeElement);
        const atInlineCodeEnd = cursorInfo ? cursorInfo.offset >= cursorInfo.total :
            this._isRangeAtInlineCodeEnd(range, codeElement) || this._isRangeNearInlineCodeEnd(range, codeElement);
        if (atInlineCodeEnd) {
            return this._placeCursorAfterInlineCodeElement(codeElement, selection);
        }
        if (cursorInfo) {
            const target = this._getInlineCodeTextPosition(codeElement,
                this._getAdjacentInlineCodeTextOffset(cursorInfo.text, cursorInfo.offset, 'forward'));
            if (target) {
                this._placeCollapsedCaret(selection, target.node, target.offset);
                return true;
            }
        }
    }

    if (node.nodeType === 3) { // テキストノード
        let currentNode = node;
        let currentOffset = offset;
        let reachedEditorEnd = false;
        const textLength = currentNode.textContent.length;
        const codeParent = this.domUtils.getParentElement(currentNode, 'CODE');
        const codePre = codeParent ? this.domUtils.getParentElement(codeParent, 'PRE') : null;
        const inInlineCode = !!(codeParent && !codePre);
        const currentText = currentNode.textContent || '';
        const zwspOnly = currentText.replace(/[\u200B\u2060\uFEFF]/g, '') === '';

        // Outside-left boundary placeholder -> move inside-left in one step.
        if (!inInlineCode &&
            this._isInlineCodeBoundaryPlaceholder(currentNode)) {
            const immediateNext = currentNode.nextSibling;
            const nextIsInlineCode = !!(immediateNext &&
                immediateNext.nodeType === Node.ELEMENT_NODE &&
                immediateNext.tagName === 'CODE' &&
                !this.domUtils.getParentElement(immediateNext, 'PRE'));
            if (nextIsInlineCode) {
                // Keep the outside anchor connected. Removing the active
                // Selection container lets Chromium normalize inside-left
                // back to the element boundary.
                return this._placeCursorInsideInlineCodeStart(immediateNext, selection);
            }
        }

        if (!inInlineCode && zwspOnly) {
            const sibling = this._getNextSiblingForNavigation(currentNode);
            if (sibling) {
                // 水平線の場合は水平線全体を選択
                if (sibling.nodeType === Node.ELEMENT_NODE && sibling.tagName === 'HR') {
                    const newRange = document.createRange();
                    newRange.selectNode(sibling);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    return true;
                }
                if (sibling.nodeType === Node.TEXT_NODE) {
                    const text = sibling.textContent || '';
                    const firstOffset = this._getFirstNonZwspOffset(text);
                    if (firstOffset !== null) {
                        // Consume one visible character when crossing inline-style boundaries.
                        const targetOffset = Math.min(firstOffset + 1, text.length);
                        range.setStart(sibling, targetOffset);
                        range.collapse(true);
                        applyRange(range);
                        if (isInlineCodeOutsideRightPlaceholder && currentNode.parentNode) {
                            currentNode.remove();
                        }
                        return true;
                    }
                } else if (sibling.nodeType === Node.ELEMENT_NODE) {
                    if (this._placeCursorBeforeLeadingInlineCode(sibling, selection)) {
                        return true;
                    }
                    if (moveToCodeBlockLabel(sibling)) {
                        return true;
                    }
                    const textNode = this._getFirstNavigableTextNode(sibling);
                    if (textNode) {
                        if (moveToInlineCodeOutsideLeftFromTextNode(textNode)) {
                            return true;
                        }
                        const text = textNode.textContent || '';
                        const firstOffset = this._getFirstNonZwspOffset(text);
                        if (firstOffset !== null) {
                            range.setStart(textNode, Math.min(firstOffset + 1, text.length));
                            range.collapse(true);
                            applyRange(range);
                            return true;
                        }
                    }
                    if (this.domUtils.isBlockElement(sibling) && isEffectivelyEmptyBlock(sibling)) {
                        if (moveToBlockStart(sibling)) {
                            return true;
                        }
                    }
                    const fallback = this.domUtils.getNextTextNode(sibling);
                    if (fallback) {
                        if (moveToInlineCodeOutsideLeftFromTextNode(fallback)) {
                            return true;
                        }
                        const text = fallback.textContent || '';
                        const firstOffset = this._getFirstNonZwspOffset(text);
                        if (firstOffset !== null) {
                            range.setStart(fallback, Math.min(firstOffset + 1, text.length));
                            range.collapse(true);
                            applyRange(range);
                            return true;
                        }
                    }
                    try {
                        range.setStartAfter(sibling);
                        range.collapse(true);
                        applyRange(range);
                        return true;
                    } catch (e) {
                        // fall through to default handling
                    }
                }
            }
        }

        if (currentOffset >= textLength) {
            const sibling = this._getNextSiblingForNavigation(currentNode);
            if (sibling) {
                // 水平線の場合は水平線全体を選択
                if (sibling.nodeType === Node.ELEMENT_NODE && sibling.tagName === 'HR') {
                    const newRange = document.createRange();
                    newRange.selectNode(sibling);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    return true;
                }
                if (sibling.nodeType === Node.TEXT_NODE) {
                    const text = sibling.textContent || '';
                    const firstOffset = this._getFirstNonZwspOffset(text);
                    if (firstOffset !== null) {
                        // Consume one visible character when crossing inline-style boundaries.
                        const targetOffset = Math.min(firstOffset + 1, text.length);
                        range.setStart(sibling, targetOffset);
                        range.collapse(true);
                        applyRange(range);
                        return true;
                    }
                } else if (sibling.nodeType === Node.ELEMENT_NODE) {
                    const isInlineCodeSibling = sibling.tagName === 'CODE' &&
                        !this.domUtils.getParentElement(sibling, 'PRE');
                    if (isInlineCodeSibling) {
                        if (this._placeCursorBeforeInlineCodeElement(sibling, selection)) {
                            return true;
                        }
                    }
                    if (moveToCodeBlockLabel(sibling)) {
                        return true;
                    }
                    const textNode = this._getFirstNavigableTextNode(sibling);
                    if (textNode) {
                        if (moveToInlineCodeOutsideLeftFromTextNode(textNode)) {
                            return true;
                        }
                        const text = textNode.textContent || '';
                        const firstOffset = this._getFirstNonZwspOffset(text);
                        if (firstOffset !== null) {
                            range.setStart(textNode, Math.min(firstOffset + 1, text.length));
                            range.collapse(true);
                            applyRange(range);
                            return true;
                        }
                    }
                    if (this.domUtils.isBlockElement(sibling) && isEffectivelyEmptyBlock(sibling)) {
                        if (moveToBlockStart(sibling)) {
                            return true;
                        }
                    }
                    const fallback = this.domUtils.getNextTextNode(sibling);
                    if (fallback) {
                        if (moveToInlineCodeOutsideLeftFromTextNode(fallback)) {
                            return true;
                        }
                        const text = fallback.textContent || '';
                        const firstOffset = this._getFirstNonZwspOffset(text);
                        if (firstOffset !== null) {
                            range.setStart(fallback, Math.min(firstOffset + 1, text.length));
                            range.collapse(true);
                            applyRange(range);
                            return true;
                        }
                    }
                    try {
                        range.setStartAfter(sibling);
                        range.collapse(true);
                        applyRange(range);
                        return true;
                    } catch (e) {
                        // fall through to default handling
                    }
                }
            } else {
                // Try to move to the next block
                let currentBlock = currentNode.parentElement;
                while (currentBlock && currentBlock !== this.editor && !this.domUtils.isBlockElement(currentBlock) && currentBlock.tagName !== 'TR' && currentBlock.tagName !== 'LI') {
                    currentBlock = currentBlock.parentElement;
                }

                if (currentBlock && currentBlock !== this.editor) {
                    let nextBlock = this._getNextNavigableElementSibling(currentBlock);

                    // 水平線の場合は水平線全体を選択
                    if (nextBlock && nextBlock.tagName === 'HR') {
                        const newRange = document.createRange();
                        newRange.selectNode(nextBlock);
                        selection.removeAllRanges();
                        selection.addRange(newRange);
                        return true;
                    }

                    if (nextBlock) {
                        if (moveToBlockStart(nextBlock)) {
                            return true;
                        }
                    }
                }
                const anchorElement = currentBlock || currentNode.parentElement;
                if (!this._getNextNavigableElementInDocument(anchorElement)) {
                    reachedEditorEnd = true;
                }
            }
        }

        // 現在位置が実際の文字かチェック
        const isAtRealChar = currentOffset < currentNode.textContent.length &&
            !this._isInlineBoundaryChar(currentNode.textContent[currentOffset]);

        if (isAtRealChar) {
            // 実際の文字の位置なので、1つ前に進む
            currentOffset++;
        } else {
            // ゼロ幅スペースまたはノードの終端なので、次の実際の文字までスキップ
            currentOffset++;

            // ノードをまたいでゼロ幅スペースをすべてスキップ
            while (true) {
                // 現在のノード内のゼロ幅スペースをスキップ
                while (currentOffset < currentNode.textContent.length &&
                    this._isInlineBoundaryChar(currentNode.textContent[currentOffset])) {
                    currentOffset++;
                }

                // 実際の文字が見つかったら停止
                if (currentOffset < currentNode.textContent.length) {
                    break;
                }

                // 次のノードに移動
                let nextNode = this.domUtils.getNextTextNode(currentNode);
                while (nextNode && this._isInNavigationExcludedElement?.(nextNode)) {
                    nextNode = this.domUtils.getNextTextNode(nextNode);
                }
                if (!nextNode) {
                    // これ以上ノードがない場合、現在のノードの終端に留まる
                    break;
                }

                // Moving across nodes should still stop at outside-left before entering inline code.
                const nextInlineCode = this.domUtils.getParentElement(nextNode, 'CODE');
                const nextInlinePre = nextInlineCode ? this.domUtils.getParentElement(nextInlineCode, 'PRE') : null;
                const currentInlineCode = this.domUtils.getParentElement(currentNode, 'CODE');
                const currentInlinePre = currentInlineCode ? this.domUtils.getParentElement(currentInlineCode, 'PRE') : null;
                const movingIntoDifferentInlineCode = !!(
                    nextInlineCode &&
                    !nextInlinePre &&
                    (
                        !currentInlineCode ||
                        currentInlineCode !== nextInlineCode ||
                        !!currentInlinePre
                    )
                );
                if (movingIntoDifferentInlineCode) {
                    if (this._placeCursorBeforeInlineCodeElement(nextInlineCode, selection)) {
                        return true;
                    }
                }

                currentNode = nextNode;
                currentOffset = 0;
            }
        }
        const maxOffset = currentNode.textContent.length;
        if (currentOffset > maxOffset) {
            currentOffset = maxOffset;
        }

        // カーソル位置が変わらない場合は何もしない（選択範囲の再設定による副作用を防ぐ）
        if (currentNode === node && currentOffset === offset) {
            if (reachedEditorEnd) {
                if (isInlineCodeOutsideRightPlaceholder) {
                    return true;
                }
                if (isTrailingEmptyBlock(node)) {
                    return true;
                }
                const stableTextEnd =
                    node.nodeType === Node.TEXT_NODE &&
                    !this._isIgnorableTextNode(node) &&
                    offset >= (node.textContent || '').length;
                if (!stableTextEnd) {
                    this._normalizeSelectionAtEditorEnd(range);
                }
            }
            return reachedEditorEnd;
        }

        range.setStart(currentNode, currentOffset);
        range.collapse(true);
    } else if (node.nodeType === 1) { // 要素ノード
        // 次の要素に移動を試みる
        let moved = false;
        const childNodes = Array.from(node.childNodes || []);
        const nextSibling = childNodes[offset] || null;

        if (nextSibling) {
            if (nextSibling.nodeType === Node.TEXT_NODE) {
                if (moveToInlineCodeOutsideLeftFromTextNode(nextSibling)) {
                    return true;
                }
                const text = nextSibling.textContent || '';
                const firstOffset = this._getFirstNonZwspOffset(text);
                if (firstOffset !== null) {
                    range.setStart(nextSibling, Math.min(firstOffset + 1, text.length));
                    range.collapse(true);
                    moved = true;
                }
            } else if (nextSibling.nodeType === Node.ELEMENT_NODE) {
                if (moveToCodeBlockLabel(nextSibling)) {
                    moved = true;
                } else if (this._placeCursorBeforeLeadingInlineCode(nextSibling, selection)) {
                    moved = true;
                } else {
                    const textNode = this._getFirstNavigableTextNode(nextSibling);
                    if (textNode) {
                        if (moveToInlineCodeOutsideLeftFromTextNode(textNode)) {
                            return true;
                        }
                        const text = textNode.textContent || '';
                        const firstOffset = this._getFirstNonZwspOffset(text);
                        if (firstOffset !== null) {
                            range.setStart(textNode, Math.min(firstOffset + 1, text.length));
                            range.collapse(true);
                            moved = true;
                        }
                    }
                }
            }
        }

        if (!moved) {
            let nextNode = this._getTextNodeAfterPosition(node, offset);
            while (nextNode) {
                if (this._isInNavigationExcludedElement?.(nextNode)) {
                    nextNode = this.domUtils.getNextTextNode(nextNode);
                    continue;
                }
                const preParent = this.domUtils.getParentElement(nextNode, 'PRE');
                if (preParent && moveToCodeBlockLabel(preParent)) {
                    return true;
                }
                const inlineCode = this.domUtils.getParentElement(nextNode, 'CODE');
                if (inlineCode &&
                    !this.domUtils.getParentElement(inlineCode, 'PRE') &&
                    this._placeCursorBeforeInlineCodeElement(inlineCode, selection)) {
                    return true;
                }
                const text = nextNode.textContent || '';
                const firstOffset = this._getFirstNonZwspOffset(text);
                if (firstOffset !== null) {
                    const originBlock = getCurrentBlockForNode(node);
                    const targetBlock = getCurrentBlockForNode(nextNode);
                    const consumeInlineBoundaryChar = !!originBlock && originBlock === targetBlock;
                    const targetOffset = consumeInlineBoundaryChar
                        ? Math.min(firstOffset + 1, text.length)
                        : firstOffset;
                    range.setStart(nextNode, targetOffset);
                    range.collapse(true);
                    moved = true;
                    break;
                }
                nextNode = this.domUtils.getNextTextNode(nextNode);
            }
        }

        if (!moved) {
            let nextBlock = this._getNextNavigableElementSibling(node);
            if (nextBlock) {
                if (moveToBlockStart(nextBlock)) {
                    moved = true;
                }
            }
        }

        if (!moved && isTrailingEmptyBlock(node)) {
            return true;
        }
        if (!moved && !this._getNextNavigableElementInDocument(node)) {
            const atEditorBoundary =
                node === this.editor &&
                offset >= (this.editor?.childNodes?.length || 0);
            if (!atEditorBoundary) {
                this._normalizeSelectionAtEditorEnd(range);
            }
            return true;
        }
    }
    // This route edits the live Range directly instead of calling applyRange.
    this._snapRangeToTextGraphemeBoundary(range, 'forward');
    return true;
}

export function moveCursorBackward(notifyCallback) {
    this.resetCodeVerticalNavigation?.();
    const selection = window.getSelection();
    if (!selection) return false;
    if (this.moveAcrossCalloutType?.(selection, 'backward')) {
        this.clearInlineCodeBoundaryState();
        this._clearForwardImageStep();
        return true;
    }
    if (this.moveAcrossFootnoteReference?.(selection, 'backward')) {
        this.clearInlineCodeBoundaryState();
        this._clearForwardImageStep();
        return true;
    }
    if (!selection.rangeCount) return false;
    if (this._collapseTextSelectionForNavigation(selection, 'backward')) return true;
    if (this._consumeInlineCodeLeftBoundaryBackward(selection)) {
        return true;
    }
    this.clearInlineCodeBoundaryState();
    this._clearForwardImageStep();
    if (this._normalizeSelectionForNavigation(selection)) return true;
    let range = selection.getRangeAt(0);
    let node = range.startContainer;
    let offset = range.startOffset;
    if (this._normalizeCollapsedImageAnchor(selection, 'backward')) {
        return true;
    }
    range = selection.getRangeAt(0);
    node = range.startContainer;
    offset = range.startOffset;
    const applyRange = (targetRange) => this._applyBackwardRange(selection, targetRange);
    const isEffectivelyEmptyBlock = (block) => {
        if (!block) return false;
        const text = (block.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
        if (text !== '') return false;
        const meaningfulChild = Array.from(block.childNodes).some(child => {
            if (child.nodeType === Node.ELEMENT_NODE) {
                if (child.tagName === 'BR') return false;
                if (this._isNavigationExcludedElement(child)) return false;
                return true;
            }
            if (child.nodeType === Node.TEXT_NODE) {
                return !this._isIgnorableTextNode(child);
            }
            return false;
        });
        return !meaningfulChild;
    };
    const getCurrentBlockForNode = (target) => {
        let block = target && target.nodeType === Node.ELEMENT_NODE ? target : target?.parentElement;
        while (block && block !== this.editor && !this.domUtils.isBlockElement(block)) {
            block = block.parentElement;
        }
        return block && block !== this.editor ? block : null;
    };
    const shouldTreatAsHorizontalEmptyBlock = (block) => {
        if (!block || !isEffectivelyEmptyBlock(block)) return false;
        if (block.tagName === 'LI' || block.tagName === 'TD' || block.tagName === 'TH' || block.tagName === 'PRE') {
            return false;
        }
        return true;
    };
    const placeCursorAtListItemLogicalEnd = (listItem) =>
        this._placeCursorAtListItemLogicalEnd(listItem, selection);
    const moveToBlockEnd = (block) => this.placeCursorAtBlockEnd(block, selection);
    const setRangeToInlineCodeEnd = (targetRange, codeElement) => {
        if (!targetRange || !codeElement || codeElement.nodeType !== Node.ELEMENT_NODE) return false;
        codeElement = this._getTrailingInlineCodeElement(codeElement);
        if (!codeElement) return false;
        if (this.domUtils.getParentElement(codeElement, 'PRE')) {
            return false;
        }
        // The start and end of empty code are the same editing position.
        // Use the stable inside boundary even when no text node exists.
        if ((codeElement.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '') === '') {
            if (!this._placeCursorInsideInlineCodeStart(codeElement, selection)) {
                return false;
            }
            const insideRange = selection.getRangeAt(0);
            targetRange.setStart(insideRange.startContainer, insideRange.startOffset);
            targetRange.collapse(true);
            return true;
        }
        const textNode = this.domUtils.getLastTextNode(codeElement);
        if (!textNode) {
            return false;
        }
        const text = textNode.textContent || '';
        const lastOffset = this._getLastNonZwspOffset(text);
        if (lastOffset === null) {
            return false;
        }
        const targetOffset = Math.min(lastOffset + 1, text.length);
        targetRange.setStart(textNode, targetOffset);
        targetRange.collapse(true);
        return true;
    };
    const moveToInlineCodeOutsideRightFromTextStart = (textNode, inlineCodeElement) => {
        if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
            return false;
        }
        if (this._isInlineCodeBoundaryPlaceholder(textNode)) {
            return false;
        }
        if (!inlineCodeElement ||
            inlineCodeElement.nodeType !== Node.ELEMENT_NODE ||
            inlineCodeElement.tagName !== 'CODE') {
            return false;
        }
        if (this.domUtils.getParentElement(inlineCodeElement, 'PRE')) {
            return false;
        }
        const boundaryElement = this._getInlineCodeBoundaryElement(inlineCodeElement);
        const parent = boundaryElement.parentElement;
        if (!parent || textNode.parentNode !== parent) {
            return false;
        }

        let placeholder = textNode.previousSibling;
        if (!(placeholder &&
            placeholder.nodeType === Node.TEXT_NODE &&
            (placeholder.mdwCaretAnchor || placeholder.textContent === '') &&
            this._isInlineCodeBoundaryPlaceholder(placeholder) &&
            placeholder.previousSibling === boundaryElement)) {
            placeholder = document.createTextNode(INLINE_CODE_RIGHT_CARET_ANCHOR);
            placeholder.mdwCaretAnchor = { character: INLINE_CODE_RIGHT_CARET_ANCHOR, text: INLINE_CODE_RIGHT_CARET_ANCHOR, offset: 0 };
            parent.insertBefore(placeholder, textNode);
        } else if ((placeholder.textContent || '') !== INLINE_CODE_RIGHT_CARET_ANCHOR) {
            placeholder.textContent = INLINE_CODE_RIGHT_CARET_ANCHOR;
            placeholder.mdwCaretAnchor = { character: INLINE_CODE_RIGHT_CARET_ANCHOR, text: INLINE_CODE_RIGHT_CARET_ANCHOR, offset: 0 };
        }

        const targetRange = document.createRange();
        targetRange.setStart(placeholder, (placeholder.textContent || '').length);
        targetRange.collapse(true);
        applyRange(targetRange);
        return true;
    };
    const getPreviousInlineCodeSiblingForTextNode = (textNode) => {
        if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
            return null;
        }
        let prev = textNode.previousSibling;
        while (prev &&
            prev.nodeType === Node.TEXT_NODE &&
            this._isInlineCodeBoundaryPlaceholder(prev)) {
            prev = prev.previousSibling;
        }
        return this._getTrailingInlineCodeElement(prev);
    };
    const isTextOffsetAtLogicalStart = (textNode, targetOffset) => {
        if (!textNode || textNode.nodeType !== Node.TEXT_NODE) {
            return false;
        }
        const text = textNode.textContent || '';
        const firstVisibleOffset = this._getFirstNonZwspOffset(text);
        return firstVisibleOffset === null
            ? targetOffset <= 0
            : targetOffset <= firstVisibleOffset;
    };

    const selectedImage = this._getSelectedImageNode(range);
    if (selectedImage) {
        const newRange = document.createRange();
        // Keep backward navigation deterministic:
        // image selected -> image left edge (outside).
        // Avoid a transient collapsed range inside IMG that can look like
        // the left edge appears twice.
        if (this._collapseRangeBeforeNode(newRange, selectedImage)) {
            applyRange(newRange);
            return true;
        }
    }

    const imageBehind = this._getImageBehindFromCollapsedRange(range);
    if (imageBehind) {
        if (!this._isCollapsedRangeAtNodeBoundary(range, imageBehind, 'after')) {
            const edgeRange = document.createRange();
            if (this._collapseRangeAfterNode(edgeRange, imageBehind)) {
                applyRange(edgeRange);
                return true;
            }
        }
        const newRange = document.createRange();
        newRange.selectNode(imageBehind);
        selection.removeAllRanges();
        selection.addRange(newRange);
        return true;
    }

    range = selection.getRangeAt(0);
    node = range.startContainer;
    offset = range.startOffset;

    const currentBlock = getCurrentBlockForNode(node);
    if (shouldTreatAsHorizontalEmptyBlock(currentBlock)) {
        const prevBlock = this._getPrevNavigableElementSibling(currentBlock) ||
            this._getPrevNavigableElementInDocument(currentBlock);
        if (!prevBlock) {
            return true;
        }
        // リストの場合は最後のリストアイテムに移動する
        // （moveToBlockEndだとテキストのない空のLIがスキップされてしまうため）
        if (prevBlock.tagName === 'UL' || prevBlock.tagName === 'OL') {
            const listItems = prevBlock.querySelectorAll('li');
            const targetLi = listItems.length > 0 ? listItems[listItems.length - 1] : null;
            if (targetLi) {
                return placeCursorAtListItemLogicalEnd(targetLi);
            }
        }
        if (moveToBlockEnd(prevBlock)) {
            return true;
        }
    }

    // インラインコード要素内かチェック
    const codeElement = this.domUtils.getParentElement(node, 'CODE');
    const preBlock = codeElement ? this.domUtils.getParentElement(codeElement, 'PRE') : null;
    let startedAtInlineCodeStart = false;
    if (codeElement && !preBlock) {
        const cursorInfo = this._getInlineCodeCursorInfo(range, codeElement);
        startedAtInlineCodeStart = cursorInfo ? cursorInfo.offset <= 0 :
            this._isRangeAtInlineCodeStart(range, codeElement);
        if (startedAtInlineCodeStart) {
            if (this._placeCursorBeforeInlineCodeElement(codeElement, selection)) {
                return true;
            }
        }
        if (cursorInfo) {
            const targetOffset = this._getAdjacentInlineCodeTextOffset(cursorInfo.text, cursorInfo.offset, 'backward');
            if (targetOffset <= 0) {
                return this._placeCursorInsideInlineCodeStart(codeElement, selection);
            }
            const target = this._getInlineCodeTextPosition(codeElement, targetOffset);
            if (target) {
                this._placeCollapsedCaret(selection, target.node, target.offset);
                return true;
            }
        }
    }

    const currentListItem = this._getListItemFromContainer(node, offset, 'up') ||
        this.domUtils.getParentElement(node, 'LI');
    let isAtListStart = false;
    if (currentListItem) {
        const firstDirectText = this._getFirstDirectTextNode(currentListItem);
        // data-preserve-emptyなリストアイテムは常に先頭として扱い、
        // ←キーで即座に前の要素に移動する（&nbsp;等を通過させない）
        if (currentListItem.getAttribute('data-preserve-empty') === 'true') {
            isAtListStart = true;
        } else if (node.nodeType === Node.TEXT_NODE) {
            if (firstDirectText && node === firstDirectText) {
                const minOffset = this._getFirstNonZwspOffset(node.textContent || '');
                isAtListStart = minOffset === null ? offset <= 0 : offset <= minOffset;
            } else if (!firstDirectText) {
                isAtListStart = offset <= 0;
            }
        } else {
            if (offset <= 0) {
                isAtListStart = true;
            } else if (node === currentListItem) {
                // 空のリストアイテムではoffset 1（<br>の後）もリスト先頭として扱う
                const liText = (currentListItem.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
                if (liText === '') {
                    isAtListStart = true;
                }
            }
        }

        if (isAtListStart) {
            const prevListItem = this._getAdjacentListItem(currentListItem, 'prev');
            if (prevListItem) {
                // 空のネストリストアイテムから親LIへ移動する場合、
                // 親LIのテキスト末尾にカーソルを配置する
                // （element-level offsetだとブラウザが先頭に描画してしまうため、
                //  text-level offsetを使って↑キーと同じ位置にする）
                const parentList = currentListItem.parentElement;
                if (parentList && (parentList.tagName === 'UL' || parentList.tagName === 'OL')) {
                    const parentLi = this.domUtils.getParentElement(parentList, 'LI');
                    if (parentLi === prevListItem) {
                        const currentText = (currentListItem.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
                        if (currentText === '') {
                            if (this._getListItemEdgeImage(prevListItem, 'end')) {
                                return this._placeCursorAtListItemLogicalEnd(prevListItem, selection);
                            }
                            if (this._placeCursorAfterTrailingInlineCode(prevListItem, selection)) {
                                return true;
                            }
                            const lastTextNode = this._getLastDirectTextNode(prevListItem);
                            if (lastTextNode) {
                                const newRange = document.createRange();
                                newRange.setStart(lastTextNode, lastTextNode.textContent.length);
                                newRange.collapse(true);
                                applyRange(newRange);
                                return true;
                            }
                            // テキストノードがない場合はelement offsetにフォールバック
                            const parentChildren = Array.from(prevListItem.childNodes);
                            const nestedListIndex = parentChildren.indexOf(parentList);
                            if (nestedListIndex >= 0) {
                                const newRange = document.createRange();
                                newRange.setStart(prevListItem, nestedListIndex);
                                newRange.collapse(true);
                                applyRange(newRange);
                                return true;
                            }
                        }
                    }
                }
                return placeCursorAtListItemLogicalEnd(prevListItem);
            }

            const listContainer = currentListItem.parentElement;
            if (listContainer) {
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
                const prevElement = this._getPrevNavigableElementInDocument(outerList);
                if (prevElement) {
                    if (moveToBlockEnd(prevElement)) {
                        return true;
                    }
                }
            }
            return true;
        }
    }

    // カーソルが親LI内のネストリスト直前にある場合（例: "aa" と <ul> の間）
    // ネストリストの最初のアイテムが空なら、カーソルを移動しない
    if (currentListItem && !isAtListStart && node === currentListItem && node.nodeType === Node.ELEMENT_NODE) {
        const childAtOffset = node.childNodes[offset];
        if (childAtOffset && (childAtOffset.tagName === 'UL' || childAtOffset.tagName === 'OL')) {
            const firstLi = childAtOffset.querySelector(':scope > li:first-child');
            if (firstLi) {
                const liText = (firstLi.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
                if (liText === '') {
                    return true;
                }
            }
        }
    }

    if (node.nodeType === 3) { // テキストノード
        let currentNode = node;
        let currentOffset = offset;
        const codeParent = this.domUtils.getParentElement(currentNode, 'CODE');
        const codePre = codeParent ? this.domUtils.getParentElement(codeParent, 'PRE') : null;
        const inInlineCode = !!(codeParent && !codePre);
        const currentText = currentNode.textContent || '';
        const zwspOnly = currentText.replace(/[\u200B\u2060\uFEFF]/g, '') === '';
        const nextSibling = currentNode.nextSibling;
        const nextIsInlineCode = !!(nextSibling &&
            nextSibling.nodeType === Node.ELEMENT_NODE &&
            nextSibling.tagName === 'CODE' &&
            !this.domUtils.getParentElement(nextSibling, 'PRE'));
        const previousInlineCodeSibling = getPreviousInlineCodeSiblingForTextNode(currentNode);
        const atLogicalTextStart = isTextOffsetAtLogicalStart(currentNode, currentOffset);

        if (!inInlineCode &&
            previousInlineCodeSibling &&
            atLogicalTextStart &&
            moveToInlineCodeOutsideRightFromTextStart(currentNode, previousInlineCodeSibling)) {
            return true;
        }

        if (!inInlineCode && zwspOnly) {
            const sibling = this._getPrevSiblingForNavigation(currentNode);
            if (sibling) {
                // 水平線の場合は水平線全体を選択
                if (sibling.nodeType === Node.ELEMENT_NODE && sibling.tagName === 'HR') {
                    const newRange = document.createRange();
                    newRange.selectNode(sibling);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    return true;
                }
                if (sibling.nodeType === Node.TEXT_NODE) {
                    const text = sibling.textContent || '';
                    const lastOffset = this._getLastNonZwspOffset(text);
                    if (lastOffset !== null) {
                        // The outside-left edge is distinct from the previous
                        // text character. Move to that text's end first.
                        const targetOffset = nextIsInlineCode
                            ? Math.min(lastOffset + 1, text.length)
                            : lastOffset;
                        range.setStart(sibling, targetOffset);
                        range.collapse(true);
                        applyRange(range);
                        return true;
                    }
                } else if (sibling.nodeType === Node.ELEMENT_NODE) {
                    if (setRangeToInlineCodeEnd(range, sibling)) {
                        applyRange(range);
                        if (!nextIsInlineCode && currentNode.parentNode) {
                            currentNode.remove();
                        }
                        return true;
                    }
                    const textNode = this._getLastNavigableTextNode(sibling);
                    if (textNode) {
                        const text = textNode.textContent || '';
                        const lastOffset = this._getLastNonZwspOffset(text);
                        if (lastOffset !== null) {
                            const targetOffset = lastOffset;
                            range.setStart(textNode, targetOffset);
                            range.collapse(true);
                            applyRange(range);
                            return true;
                        }
                    }
                    const fallback = this.domUtils.getPreviousTextNode(sibling);
                    if (fallback) {
                        const text = fallback.textContent || '';
                        const lastOffset = this._getLastNonZwspOffset(text);
                        if (lastOffset !== null) {
                            const targetOffset = lastOffset;
                            range.setStart(fallback, targetOffset);
                            range.collapse(true);
                            applyRange(range);
                            return true;
                        }
                    }
                    try {
                        range.setStartBefore(sibling);
                        range.collapse(true);
                        applyRange(range);
                        return true;
                    } catch (e) {
                        // fall through to default handling
                    }
                }
            } else if (nextIsInlineCode) {
                // outside-left placeholder with no previous sibling:
                // avoid a no-op step by jumping to previous block end when possible.
                let currentBlock = currentNode.parentElement;
                while (currentBlock &&
                    currentBlock !== this.editor &&
                    !this.domUtils.isBlockElement(currentBlock) &&
                    currentBlock.tagName !== 'TR' &&
                    currentBlock.tagName !== 'LI') {
                    currentBlock = currentBlock.parentElement;
                }
                if (currentBlock && currentBlock !== this.editor) {
                    const prevBlock = this._getPrevNavigableElementSibling(currentBlock) ||
                        this._getPrevNavigableElementInDocument(currentBlock);
                    if (prevBlock && moveToBlockEnd(prevBlock)) {
                        return true;
                    }
                }
                // This is the logical start of an inline-code-only first line.
                // Keep the caret on outside-left instead of stepping through
                // the two offsets of the invisible anchor.
                return true;
            }
        }
        if (currentOffset <= 0) {
            const sibling = this._getPrevSiblingForNavigation(currentNode);
            if (sibling) {
                // 水平線の場合は水平線全体を選択
                if (sibling.nodeType === Node.ELEMENT_NODE && sibling.tagName === 'HR') {
                    const newRange = document.createRange();
                    newRange.selectNode(sibling);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    return true;
                }
                if (sibling.nodeType === Node.TEXT_NODE) {
                    const text = sibling.textContent || '';
                    const lastOffset = this._getLastNonZwspOffset(text);
                    if (lastOffset !== null) {
                        range.setStart(sibling, lastOffset);
                        range.collapse(true);
                        applyRange(range);
                        return true;
                    }
                } else if (sibling.nodeType === Node.ELEMENT_NODE) {
                    if (setRangeToInlineCodeEnd(range, sibling)) {
                        applyRange(range);
                        return true;
                    }
                    const textNode = this._getLastNavigableTextNode(sibling);
                    if (textNode) {
                        const text = textNode.textContent || '';
                        const lastOffset = this._getLastNonZwspOffset(text);
                        if (lastOffset !== null) {
                            range.setStart(textNode, lastOffset);
                            range.collapse(true);
                            applyRange(range);
                            return true;
                        }
                    }
                    const fallback = this.domUtils.getPreviousTextNode(sibling);
                    if (fallback) {
                        const text = fallback.textContent || '';
                        const lastOffset = this._getLastNonZwspOffset(text);
                        if (lastOffset !== null) {
                            range.setStart(fallback, lastOffset);
                            range.collapse(true);
                            applyRange(range);
                            return true;
                        }
                    }
                    try {
                        range.setStartBefore(sibling);
                        range.collapse(true);
                        applyRange(range);
                        return true;
                    } catch (e) {
                        // fall through to default handling
                    }
                }
            } else {
                // Try to move to the previous block
                let currentBlock = currentNode.parentElement;
                while (currentBlock && currentBlock !== this.editor && !this.domUtils.isBlockElement(currentBlock) && currentBlock.tagName !== 'TR' && currentBlock.tagName !== 'LI') {
                    currentBlock = currentBlock.parentElement;
                }

                if (currentBlock && currentBlock !== this.editor) {
                    let prevBlock = this._getPrevNavigableElementSibling(currentBlock);

                    // 水平線の場合は水平線全体を選択
                    if (prevBlock && prevBlock.tagName === 'HR') {
                        const newRange = document.createRange();
                        newRange.selectNode(prevBlock);
                        selection.removeAllRanges();
                        selection.addRange(newRange);
                        return true;
                    }

                    if (prevBlock) {
                        if (moveToBlockEnd(prevBlock)) {
                            return true;
                        }
                    }
                }
            }
        }

        // Move exactly one visible character backward. Any boundary chars
        // (ZWSP/WJ/FEFF) should be consumed in the same keypress.
        let previousVisibleIndex = currentOffset - 1;
        while (previousVisibleIndex >= 0 &&
            this._isInlineBoundaryChar(currentNode.textContent[previousVisibleIndex])) {
            previousVisibleIndex--;
        }

        if (previousVisibleIndex >= 0) {
            currentOffset = previousVisibleIndex;
        } else {
            while (true) {
                let prevNode = this.domUtils.getPreviousTextNode(currentNode);
                while (prevNode && this._isInNavigationExcludedElement(prevNode)) {
                    prevNode = this.domUtils.getPreviousTextNode(prevNode);
                }
                if (!prevNode) {
                    currentOffset = 0;
                    break;
                }

                const prevText = prevNode.textContent || '';
                let idx = prevText.length - 1;
                while (idx >= 0 && this._isInlineBoundaryChar(prevText[idx])) {
                    idx--;
                }
                if (idx >= 0) {
                    currentNode = prevNode;
                    currentOffset = idx + 1;
                    break;
                }

                currentNode = prevNode;
                currentOffset = 0;
            }
        }
        if (currentOffset < 0) {
            currentOffset = 0;
        }

        // テキスト先頭（論理位置）に着地した際は、必ず inline-code 外側右端を1ステップ挟む。
        if (currentNode &&
            currentNode.nodeType === Node.TEXT_NODE &&
            !this.domUtils.getParentElement(currentNode, 'CODE')) {
            const previousInlineCodeAtTarget = getPreviousInlineCodeSiblingForTextNode(currentNode);
            if (previousInlineCodeAtTarget &&
                isTextOffsetAtLogicalStart(currentNode, currentOffset) &&
                moveToInlineCodeOutsideRightFromTextStart(currentNode, previousInlineCodeAtTarget)) {
                return true;
            }
        }

        // WebView環境では inline-code 先頭（inside-left）が outside-left に
        // 正規化されてしまうことがあるため、先頭着地時は明示的に inside-left を確定する。
        if (!startedAtInlineCodeStart) {
            const targetInlineCode = this.domUtils.getParentElement(currentNode, 'CODE');
            const targetInlinePre = targetInlineCode ? this.domUtils.getParentElement(targetInlineCode, 'PRE') : null;
            if (targetInlineCode && !targetInlinePre) {
                const tentativeRange = document.createRange();
                tentativeRange.setStart(currentNode, currentOffset);
                tentativeRange.collapse(true);
                const targetCursorInfo = this._getInlineCodeCursorInfo(tentativeRange, targetInlineCode);
                if (targetCursorInfo && targetCursorInfo.offset <= 0) {
                    if (this._placeCursorInsideInlineCodeStart(targetInlineCode, selection)) {
                        return true;
                    }
                }
            }
        }

        // カーソル位置が変わらない場合（行の先頭など）は前のブロックへの移動を試みる
        if (currentNode === node && currentOffset === offset) {
            // 前のブロック要素を探す
            let blockParent = currentNode.parentElement;
            while (blockParent && blockParent !== this.editor &&
                !['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE'].includes(blockParent.tagName)) {
                blockParent = blockParent.parentElement;
            }

            if (blockParent && blockParent !== this.editor) {
                let prevBlock = this._getPrevNavigableElementSibling(blockParent);
                if (prevBlock) {
                    if (moveToBlockEnd(prevBlock)) {
                        return true;
                    }
                }
            }
            return false;
        }

        range.setStart(currentNode, currentOffset);
        range.collapse(true);
    } else if (node.nodeType === 1) { // 要素ノード
        // 前の要素に移動を試みる
        let moved = false;
        const childNodes = Array.from(node.childNodes || []);
        const prevSibling = offset > 0 ? childNodes[offset - 1] : null;

        if (prevSibling) {
            if (prevSibling.nodeType === Node.TEXT_NODE) {
                const text = prevSibling.textContent || '';
                const lastOffset = this._getLastNonZwspOffset(text);
                if (lastOffset !== null) {
                    const targetOffset = lastOffset;
                    range.setStart(prevSibling, targetOffset);
                    range.collapse(true);
                    moved = true;
                }
            } else if (prevSibling.nodeType === Node.ELEMENT_NODE) {
                if (setRangeToInlineCodeEnd(range, prevSibling)) {
                    moved = true;
                } else {
                    const textNode = this._getLastNavigableTextNode(prevSibling);
                    if (textNode) {
                        const text = textNode.textContent || '';
                        const lastOffset = this._getLastNonZwspOffset(text);
                        if (lastOffset !== null) {
                            range.setStart(textNode, lastOffset);
                            range.collapse(true);
                            moved = true;
                        }
                    }
                }
            }
        }

        // ブロック先頭（offset 0）で前の兄弟ノードがない場合、前のブロックへ直接移動
        // （空行を飛び越えてテキストノードを探すのを防ぐ）
        if (!moved && offset === 0) {
            let blockParent = node;
            if (!this.domUtils.isBlockElement(blockParent)) {
                while (blockParent && blockParent !== this.editor && !this.domUtils.isBlockElement(blockParent)) {
                    blockParent = blockParent.parentElement;
                }
            }
            if (blockParent && blockParent !== this.editor) {
                const prevBlock = this._getPrevNavigableElementSibling(blockParent);
                if (prevBlock) {
                    if (moveToBlockEnd(prevBlock)) {
                        return true;
                    }
                }
            }
        }

        if (!moved) {
            let prevNode = this._getTextNodeBeforePosition(node, offset);
            while (prevNode) {
                if (this._isInNavigationExcludedElement?.(prevNode)) {
                    prevNode = this.domUtils.getPreviousTextNode(prevNode);
                    continue;
                }
                const text = prevNode.textContent || '';
                const lastOffset = this._getLastNonZwspOffset(text);
                if (lastOffset !== null) {
                    const originBlock = getCurrentBlockForNode(node);
                    const targetBlock = getCurrentBlockForNode(prevNode);
                    const consumeInlineBoundaryChar = !!originBlock && originBlock === targetBlock;
                    const targetOffset = consumeInlineBoundaryChar
                        ? lastOffset
                        : Math.min(lastOffset + 1, text.length);
                    range.setStart(prevNode, targetOffset);
                    range.collapse(true);
                    moved = true;
                    break;
                }
                prevNode = this.domUtils.getPreviousTextNode(prevNode);
            }
        }

        if (!moved) {
            // 前のブロック要素を探す
            let prevBlock = this._getPrevNavigableElementSibling(node);
            if (prevBlock && moveToBlockEnd(prevBlock)) {
                return true;
            }
        }
    }

    applyRange(range);
    return true;
}
