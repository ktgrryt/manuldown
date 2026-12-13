// @ts-nocheck
/**
 * キーボードナビゲーション・Emacsキーバインド・Ctrl+K削除ハンドラモジュール
 */
import { shouldRouteHorizontalArrowAfterComposition } from './CursorManager.js';

export function createKeyboardNavHandler(deps) {
    const {
        applySelectionRange,
        cleanupEmptyAnchorsInBlock,
        codeBlockManager,
        correctCheckboxCursorPosition,
        createArrowNavEventFromDirection,
        createBeforeImageCaretRange,
        createClipboardPayloadFromRange,
        createMarkdownImageSyntaxFromElement,
        cursorManager,
        deferCaretPlacement,
        deleteCheckboxListItem,
        deleteCodeBlock,
        deleteCtrlKTextLineSuffix,
        deleteEmptyFrontMatterLineForCtrlK,
        deleteEmptyLineForCtrlK,
        deleteImageAtCaretForCtrlK,
        domUtils,
        editor,
        ensureBlockHasCaretPlaceholder,
        enterCodeBlockFromAbove,
        exitBlockquoteAfter,
        exitCodeBlockDownByLogicalLine,
        exitCodeBlockDownIfAtEnd,
        exitEmptyCodeBlockDownFromPre,
        exitEmptyCodeBlockDownIfNeeded,
        finalizeCtrlKDeleteTurn,
        finishCtrlKDocumentChange,
        footnoteManager,
        getCaretRangeFromPoint,
        getCheckboxTextMinOffset,
        getClosestBlockElement,
        getCodeBlockCursorOffset,
        getCodeBlockLastNavigableLineIndex,
        getCodeBlockLineInfoFromRange,
        getCtrlKBlockEndBoundary,
        getCtrlKLineContainerFromRange,
        getCtrlKTargetImageAtLeftEdge,
        getCtrlKTargetListItem,
        getFirstDirectTextNodeAfterCheckbox,
        getImageAtCaretRightEdge,
        getLastDirectTextNode,
        getListItemFromRange,
        getNestedListContainerForListItem,
        getNextElementSibling,
        getPreferredFirstTextNodeForElement,
        getSelectedCodeBlockLanguageLabel,
        getSelectedImageNodeFromRange,
        handleBackspace,
        handleCodeBlockArrowDown,
        handleCodeBlockArrowLeft,
        handleCodeBlockArrowUp,
        handleEmptyLineAboveCodeBlockNav,
        handleTableEdgeUpFromBelow,
        hasCheckboxAtStart,
        hasCodeBlockLineBelow,
        hasDirectTextContent,
        hasVisualLineBelowInListItem,
        inlineTocManager,
        isAtBlockquoteEnd,
        isCaretNearBlockBottom,
        isCaretOnBlockEdgeLine,
        isCaretOnLastVisualLine,
        isCollapsedSelectionOnEmptyLineInTableCell,
        isCursorOnCheckbox,
        isEditorEffectivelyEmpty,
        isHRSelected,
        isMac,
        isRangeAtListItemStart,
        isRangeAtTopLevelBoundaryBeforeBlock,
        listManager,
        mathManager,
        maybeSelectCodeBlockLabelAbove,
        maybeSelectCodeBlockLabelBelow,
        moveCaretToCheckboxFromTextStart,
        moveCodeBlockDownToFollowingEmptyParagraph,
        moveCursorAboveCodeBlockFromLabel,
        moveCursorAboveCodeBlockFromLabelToLineEnd,
        moveCursorDownBelowTrailingImageBlock,
        moveCursorDownFromEmptyBlock,
        moveCursorDownFromInlineCodeOutsideLeftBoundary,
        moveCursorDownFromSelectedImage,
        moveCursorIntoCodeBlockFromBlockStartBelow,
        moveCursorIntoCodeBlockFromEmptyBlockBelow,
        moveCursorIntoCodeBlockFromLabel,
        moveCursorIntoCodeBlockFromTextBlockBelow,
        moveCursorIntoCodeBlockFromToolbarTarget,
        moveCursorOutOfInlineCodeRight,
        moveCursorUpFromFootnoteToCodeGap,
        moveCursorUpWithListFallback,
        moveDownFromEmptyCheckboxListItemOneStep,
        moveSelectionWithNativeNav,
        moveVerticallyAcrossBlockImages,
        navKillState,
        navigateFromHR,
        normalizeVerticalEntryAtInlineCode,
        notifyChange,
        notifyChangeImmediate,
        opaqueSourceManager,
        placeCaretAtEditorStart,
        placeCollapsedCaret,
        placeCursorAtListItemStart,
        prepareInlineCodeSelectionArrow,
        rangesShareSameCaretPosition,
        recordCtrlNavHandled,
        replaceCheckboxListItemWithEmptyLineInTableCell,
        replaceEmptyListItemWithParagraphAndPromotedNestedItems,
        selectImageNode,
        setCaretToImageRightEdge,
        settingsState,
        shouldExitBlockquoteDownByVisualPosition,
        shouldSuppressKeydownNav,
        shouldUseNativeArrowForTopLine,
        stateManager,
        syncImageCaretEdgeIndicatorsNow,
        tableManager,
    } = deps;

    function handleArrowKeydown(e) {
        if (!e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            const direction = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'backward', ArrowRight: 'forward' }[e.key];
            if (direction && cursorManager.moveAcrossCalloutType?.(window.getSelection(), direction)) {
                e.preventDefault();
                e.stopPropagation();
                return true;
            }
        }
        if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            prepareInlineCodeSelectionArrow(e);
        }
        if (e.key === 'ArrowUp' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
            moveCursorUpFromFootnoteToCodeGap()) {
            e.preventDefault();
            e.stopPropagation();
            return true;
        }
        if (e.key === 'ArrowLeft' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
            moveCaretToCheckboxFromTextStart(e)) {
            return true;
        }
        if (e.key === 'ArrowDown' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            if (isEditorEffectivelyEmpty()) {
                e.preventDefault();
                e.stopPropagation();
                placeCaretAtEditorStart();
                return true;
            }
        }

        // 水平線が選択されている場合の処理
        const selectedHR = isHRSelected();
        if (selectedHR && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
                e.preventDefault();
                navigateFromHR(selectedHR, e.key === 'ArrowUp' ? 'up' : 'left');
                return true;
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
                e.preventDefault();
                navigateFromHR(selectedHR, e.key === 'ArrowDown' ? 'down' : 'right');
                // チェックボックス行に移動した場合、カーソル位置を補正
                deferCaretPlacement(correctCheckboxCursorPosition);
                return true;
            }
        }

        const isPlainInlineBoundaryArrow =
            (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
            !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
            cursorManager &&
            typeof cursorManager.hasActiveInlineCodeBoundaryState === 'function' &&
            cursorManager.hasActiveInlineCodeBoundaryState();
        if (isPlainInlineBoundaryArrow) {
            const moved = e.key === 'ArrowRight'
                ? cursorManager.moveCursorForward(notifyChange)
                : cursorManager.moveCursorBackward(notifyChange);
            if (moved) {
                e.preventDefault();
                e.stopPropagation();
                syncImageCaretEdgeIndicatorsNow();
                return true;
            }
        }
        if (tableManager.handleArrowKeydown(e)) {
            return true;
        }
        if (shouldUseNativeArrowForTopLine(e)) {
            return false;
        }

        // 矢印キー
        if (e.key === 'ArrowUp' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            if (moveVerticallyAcrossBlockImages(e, 'up')) {
                return true;
            }
            // チェックボックス上で↑ → 上のリストアイテムのチェックボックスへ移動
            {
                const cbOnCursor = isCursorOnCheckbox();
                if (cbOnCursor) {
                    const li = cbOnCursor.parentElement;
                    if (li) {
                        const prevLi = cursorManager && typeof cursorManager._getAdjacentListItem === 'function'
                            ? cursorManager._getAdjacentListItem(li, 'prev')
                            : li.previousElementSibling;
                        if (prevLi && hasCheckboxAtStart(prevLi)) {
                            e.preventDefault();
                            const sel = window.getSelection();
                            placeCollapsedCaret(sel, prevLi, 0);
                            return true;
                        }
                    }
                }
            }
            const selectedLabel = getSelectedCodeBlockLanguageLabel();
            if (selectedLabel) {
                e.preventDefault();
                e.stopPropagation();
                moveCursorAboveCodeBlockFromLabel(selectedLabel);
                return true;
            } else {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (handleEmptyLineAboveCodeBlockNav(range, selection, 'up')) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                    if (tableManager.handleCtrlNavKeydown(e)) {
                        return true;
                    }
                    if (moveCursorIntoCodeBlockFromEmptyBlockBelow(range, selection)) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                    if (moveCursorIntoCodeBlockFromTextBlockBelow(range, selection)) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                    if (maybeSelectCodeBlockLabelAbove(range)) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                    const node = range.startContainer.nodeType === Node.ELEMENT_NODE
                        ? range.startContainer
                        : range.startContainer.parentElement;
                    const toolbarTarget = node && node.closest
                        ? node.closest('.code-block-toolbar, .code-block-language')
                        : null;
                    if (toolbarTarget) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (moveCursorIntoCodeBlockFromToolbarTarget(toolbarTarget, selection)) {
                            return true;
                        }
                    }
                    const result = handleCodeBlockArrowUp(selection);
                    if (result && result.handled) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                }
            }
            e.preventDefault();
            e.stopPropagation();
            moveCursorUpWithListFallback();
            return true;
        }
        if (e.key === 'ArrowDown' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            if (moveVerticallyAcrossBlockImages(e, 'down')) {
                return true;
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (moveCodeBlockDownToFollowingEmptyParagraph(range, selection)) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                    if (exitCodeBlockDownByLogicalLine(range, selection)) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                }
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (range.collapsed &&
                        range.startContainer &&
                        range.startContainer.nodeType === Node.ELEMENT_NODE &&
                        range.startContainer.tagName === 'IMG' &&
                        editor.contains(range.startContainer)) {
                        if (moveCursorDownFromSelectedImage(selection, range.startContainer)) {
                            e.preventDefault();
                            e.stopPropagation();
                            return true;
                        }
                    }
                    const selectedImage = getSelectedImageNodeFromRange(range) ||
                        ((cursorManager && typeof cursorManager._getSelectedImageNode === 'function')
                            ? cursorManager._getSelectedImageNode(range)
                            : null);
                    if (selectedImage) {
                        if (moveCursorDownFromSelectedImage(selection, selectedImage)) {
                            e.preventDefault();
                            e.stopPropagation();
                            return true;
                        }
                    }
                    if (moveCursorDownBelowTrailingImageBlock(range, selection)) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                }
            }
            // 空のチェックボックス行では、隣接する次行へ1ステップずつ移動する
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (moveDownFromEmptyCheckboxListItemOneStep(range, selection)) {
                        e.preventDefault();
                        e.stopPropagation();
                        deferCaretPlacement(correctCheckboxCursorPosition);
                        return true;
                    }
                }
            }
            // リスト末尾からの下移動で HR やコードブロックの言語ラベルを飛び越えるケースを防ぐ。
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    const currentListItem = getListItemFromRange(range, 'down');
                    if (currentListItem && isCaretOnBlockEdgeLine(range, currentListItem, 'bottom')) {
                        const hasNextListItem = cursorManager &&
                            typeof cursorManager._getAdjacentListItem === 'function'
                            ? !!cursorManager._getAdjacentListItem(currentListItem, 'next')
                            : !!currentListItem.nextElementSibling;
                        if (!hasNextListItem) {
                            let outerList = currentListItem.parentElement;
                            while (outerList && outerList.parentElement && outerList.parentElement.tagName === 'LI') {
                                const parentLi = outerList.parentElement;
                                const parentList = parentLi ? parentLi.parentElement : null;
                                if (parentList && (parentList.tagName === 'UL' || parentList.tagName === 'OL')) {
                                    outerList = parentList;
                                } else {
                                    break;
                                }
                            }
                            const listBoundary = outerList || currentListItem;
                            const nextAfterList = getNextElementSibling(listBoundary);
                            if (nextAfterList && nextAfterList.tagName === 'HR') {
                                e.preventDefault();
                                const hrRange = document.createRange();
                                hrRange.selectNode(nextAfterList);
                                selection.removeAllRanges();
                                selection.addRange(hrRange);
                                return true;
                            }
                            if (nextAfterList && nextAfterList.tagName === 'PRE' &&
                                enterCodeBlockFromAbove(nextAfterList, selection, 'down')) {
                                e.preventDefault();
                                return true;
                            }
                        }
                    }
                }
            }
            // チェックボックス上で↓ → 下のリストアイテムのチェックボックスへ移動
            {
                const cbOnCursor = isCursorOnCheckbox();
                if (cbOnCursor) {
                    const li = cbOnCursor.parentElement;
                    if (li) {
                        const nextLi = cursorManager && typeof cursorManager._getAdjacentListItem === 'function'
                            ? cursorManager._getAdjacentListItem(li, 'next')
                            : li.nextElementSibling;
                        if (nextLi && hasCheckboxAtStart(nextLi)) {
                            e.preventDefault();
                            const sel = window.getSelection();
                            placeCollapsedCaret(sel, nextLi, 0);
                            return true;
                        }
                    }
                }
            }
            // If the caret is in a top-level text node, move to the next block element first.
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (handleEmptyLineAboveCodeBlockNav(range, selection, 'down')) {
                        e.preventDefault();
                        return true;
                    }
                    if (moveCursorDownFromEmptyBlock(range, selection)) {
                        e.preventDefault();
                        syncImageCaretEdgeIndicatorsNow(selection);
                        return true;
                    }
                    if (range.collapsed) {
                        const container = range.startContainer;
                        if (container.nodeType === Node.TEXT_NODE && container.parentElement === editor) {
                            const nextElement = getNextElementSibling(container);
                            if (nextElement) {
                                e.preventDefault();
                                if (nextElement.tagName === 'HR') {
                                    const hrRange = document.createRange();
                                    hrRange.selectNode(nextElement);
                                    selection.removeAllRanges();
                                    selection.addRange(hrRange);
                                    return true;
                                }
                                if (nextElement.tagName === 'PRE' && nextElement.querySelector('code')) {
                                    if (enterCodeBlockFromAbove(nextElement, selection, 'down')) {
                                        return true;
                                    }
                                }
                                if (cursorManager &&
                                    typeof cursorManager._placeCursorBeforeLeadingInlineCode === 'function' &&
                                    cursorManager._placeCursorBeforeLeadingInlineCode(nextElement, selection)) {
                                    return true;
                                }
                                const newRange = document.createRange();
                                const firstNode = getPreferredFirstTextNodeForElement(nextElement);
                                if (firstNode) {
                                    newRange.setStart(firstNode, 0);
                                } else {
                                    newRange.setStart(nextElement, 0);
                                }
                                newRange.collapse(true);
                                selection.removeAllRanges();
                                selection.addRange(newRange);
                                return true;
                            }
                        }
                    }
                }
            }
            {
                const selectedLabel = getSelectedCodeBlockLanguageLabel();
                if (selectedLabel) {
                    e.preventDefault();
                    if (moveCursorIntoCodeBlockFromLabel(selectedLabel)) {
                        return true;
                    }
                }
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    const currentListItem = getListItemFromRange(range, 'down');
                    const hasVisualLineBelow = currentListItem
                        ? hasVisualLineBelowInListItem(range, currentListItem)
                        : false;
                    if (currentListItem &&
                        isRangeAtListItemStart(range, currentListItem) &&
                        !hasVisualLineBelow) {
                        let nextListItem = null;
                        if (cursorManager && typeof cursorManager._getAdjacentListItem === 'function') {
                            nextListItem = cursorManager._getAdjacentListItem(currentListItem, 'next');
                        } else {
                            nextListItem = currentListItem.nextElementSibling;
                        }
                        if (nextListItem) {
                            let moved = false;
                            if (cursorManager &&
                                typeof cursorManager._placeCursorInListItemAtX === 'function' &&
                                typeof cursorManager._getCaretRect === 'function') {
                                const currentRect = cursorManager._getCaretRect(range);
                                if (currentRect) {
                                    const currentX = currentRect.left || currentRect.x || 0;
                                    moved = cursorManager._placeCursorInListItemAtX(nextListItem, currentX, 'down', selection);
                                }
                            }
                            if (!moved) {
                                moved = placeCursorAtListItemStart(nextListItem);
                            }
                            if (moved) {
                                e.preventDefault();
                                e.stopPropagation();
                                return true;
                            }
                        }
                    }
                }
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const result = handleCodeBlockArrowDown(selection);
                    if (result && result.handled) {
                        e.preventDefault();
                        if (result.exited) {
                            deferCaretPlacement(correctCheckboxCursorPosition);
                        }
                        return true;
                    }
                }
            }
            // If we're inside a code block, use visual caret probing to decide exit.
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    let preBlock = domUtils.getParentElement(range.startContainer, 'PRE');
                    if (!preBlock) {
                        preBlock = domUtils.getParentElement(range.endContainer, 'PRE');
                    }
                    if (preBlock) {
                        const codeBlock = preBlock.querySelector('code');
                        if (codeBlock) {
                            let shouldExit = true;
                            const rect = cursorManager._getCaretRect(range);
                            if (rect) {
                                const probeX = rect.left + Math.min(10, Math.max(2, rect.width * 0.1));
                                const probeY = rect.bottom + Math.max(4, Math.min(20, rect.height || 16));
                                const nextRange = getCaretRangeFromPoint(probeX, probeY);
                                if (nextRange) {
                                    const node = nextRange.startContainer;
                                    if (node && (node === codeBlock || codeBlock.contains(node))) {
                                        shouldExit = false;
                                    }
                                }
                            }
                            if (shouldExit) {
                                e.preventDefault();
                                if (exitEmptyCodeBlockDownFromPre(preBlock, selection, true, true)) {
                                    deferCaretPlacement(correctCheckboxCursorPosition);
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
            // If selection sits on a PRE but not inside CODE, treat as end-of-code and exit.
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    let preBlock = domUtils.getParentElement(range.startContainer, 'PRE');
                    if (!preBlock) {
                        preBlock = domUtils.getParentElement(range.endContainer, 'PRE');
                    }
                    if (preBlock) {
                        const codeBlock = preBlock.querySelector('code');
                        if (codeBlock) {
                            const inCode = codeBlock.contains(range.startContainer) ||
                                codeBlock.contains(range.endContainer) ||
                                range.startContainer === codeBlock ||
                                range.endContainer === codeBlock;
                            if (!inCode) {
                                e.preventDefault();
                                if (exitEmptyCodeBlockDownFromPre(preBlock, selection, true, true)) {
                                    deferCaretPlacement(correctCheckboxCursorPosition);
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
            // If we're in a code block and there is no visual line below, exit immediately.
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    const codeBlock = domUtils.getParentElement(range.startContainer, 'CODE');
                    const preBlock = codeBlock ? domUtils.getParentElement(codeBlock, 'PRE') : null;
                    if (codeBlock && preBlock) {
                        const lineInfo = getCodeBlockLineInfoFromRange(range, codeBlock);
                        if (lineInfo && !lineInfo.hasLineBelow) {
                            e.preventDefault();
                            if (exitEmptyCodeBlockDownFromPre(preBlock, selection, true, true)) {
                                deferCaretPlacement(correctCheckboxCursorPosition);
                                return true;
                            }
                        }
                    }
                }
            }
            let codeBlockHasLineBelow = false;
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    const codeBlock = domUtils.getParentElement(range.startContainer, 'CODE');
                    const preBlock = codeBlock ? domUtils.getParentElement(codeBlock, 'PRE') : null;
                    if (codeBlock && preBlock) {
                        const hasBelow = hasCodeBlockLineBelow(range, codeBlock);
                        if (hasBelow === true) {
                            codeBlockHasLineBelow = true;
                        } else if (hasBelow === false) {
                            const lineInfo = getCodeBlockLineInfoFromRange(range, codeBlock);
                            if (lineInfo && lineInfo.hasLineBelow) {
                                codeBlockHasLineBelow = true;
                            } else {
                                e.preventDefault();
                                if (exitEmptyCodeBlockDownFromPre(preBlock, selection, true, true)) {
                                    deferCaretPlacement(correctCheckboxCursorPosition);
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
            // If we're inside a code block and already at the end, exit immediately.
            {
                if (!codeBlockHasLineBelow) {
                    const selection = window.getSelection();
                    if (selection && selection.rangeCount > 0) {
                        const range = selection.getRangeAt(0);
                        if (exitCodeBlockDownIfAtEnd(range)) {
                            e.preventDefault();
                            deferCaretPlacement(correctCheckboxCursorPosition);
                            return true;
                        }
                    }
                }
            }
            // If we're inside a code block and at its last navigable line, exit below.
            {
                if (!codeBlockHasLineBelow) {
                    const selection = window.getSelection();
                    if (selection && selection.rangeCount > 0) {
                        const range = selection.getRangeAt(0);
                        let preBlock = domUtils.getParentElement(range.startContainer, 'PRE');
                        if (!preBlock) {
                            preBlock = domUtils.getParentElement(range.endContainer, 'PRE');
                        }
                        if (preBlock) {
                            const codeBlock = preBlock.querySelector('code');
                            if (codeBlock) {
                                const text = cursorManager.getCodeBlockText(codeBlock);
                                const cursorOffset = getCodeBlockCursorOffset(codeBlock, range);
                                let shouldExit = false;
                                let trailingText = null;
                                try {
                                    const tailRange = document.createRange();
                                    tailRange.selectNodeContents(codeBlock);
                                    tailRange.setStart(range.endContainer, range.endOffset);
                                    trailingText = tailRange.toString();
                                } catch (e) {
                                    trailingText = null;
                                }
                                if (cursorOffset === null) {
                                    shouldExit = isCaretNearBlockBottom(range, preBlock);
                                } else {
                                    const { lines, currentLineIndex } = cursorManager.getCodeBlockLineInfo(text, cursorOffset);
                                    shouldExit = currentLineIndex >= getCodeBlockLastNavigableLineIndex(lines, text);
                                }
                                if (!shouldExit &&
                                    trailingText !== null &&
                                    trailingText.replace(/[\u200B\u2060\u00A0\s]/g, '') === '' &&
                                    isCaretOnLastVisualLine(range, preBlock)) {
                                    shouldExit = true;
                                }
                                if (!shouldExit && isCaretOnLastVisualLine(range, preBlock)) {
                                    shouldExit = true;
                                }
                                if (shouldExit) {
                                    e.preventDefault();
                                    if (exitEmptyCodeBlockDownFromPre(preBlock, selection, true, true)) {
                                        // チェックボックス行に入った場合、カーソル位置を補正
                                        deferCaretPlacement(correctCheckboxCursorPosition);
                                        return true;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            // Check if we should exit a blockquote
            if (isAtBlockquoteEnd() || shouldExitBlockquoteDownByVisualPosition()) {
                e.preventDefault();
                exitBlockquoteAfter({ preferTopLevelGap: true, direction: 'down' });
                notifyChange();
                return true;
            }
            if (exitEmptyCodeBlockDownIfNeeded()) {
                e.preventDefault();
                return true;
            }
            const selectedLabel = getSelectedCodeBlockLanguageLabel();
            if (selectedLabel) {
                if (moveCursorIntoCodeBlockFromLabel(selectedLabel)) {
                    e.preventDefault();
                    return true;
                }
            }
            const selection = window.getSelection();
            if (selection && selection.rangeCount > 0) {
                const range = selection.getRangeAt(0);
                if (maybeSelectCodeBlockLabelBelow(range)) {
                    e.preventDefault();
                    return true;
                }
            }
            const selectionBefore = window.getSelection();
            const snapshotBefore = selectionBefore && selectionBefore.rangeCount > 0 ? (() => {
                const r = selectionBefore.getRangeAt(0);
                return {
                    sc: r.startContainer,
                    so: r.startOffset,
                    ec: r.endContainer,
                    eo: r.endOffset
                };
            })() : null;
            const beforeRange = selectionBefore && selectionBefore.rangeCount > 0 ? selectionBefore.getRangeAt(0) : null;
            let beforePreBlock = null;
            let beforeCaretRect = null;
            if (beforeRange) {
                beforePreBlock = domUtils.getParentElement(beforeRange.startContainer, 'PRE') ||
                    domUtils.getParentElement(beforeRange.endContainer, 'PRE');
                if (beforePreBlock) {
                    beforeCaretRect = cursorManager._getCaretRect(beforeRange);
                }
            }
            e.preventDefault();
            cursorManager.moveCursorDown(notifyChange);
            normalizeVerticalEntryAtInlineCode(beforeRange);
            syncImageCaretEdgeIndicatorsNow();
            const selectionAfter = window.getSelection();
            const snapshotAfter = selectionAfter && selectionAfter.rangeCount > 0 ? (() => {
                const r = selectionAfter.getRangeAt(0);
                return {
                    sc: r.startContainer,
                    so: r.startOffset,
                    ec: r.endContainer,
                    eo: r.endOffset
                };
            })() : null;
            const selectionUnchanged = snapshotBefore && snapshotAfter &&
                snapshotBefore.sc === snapshotAfter.sc &&
                snapshotBefore.so === snapshotAfter.so &&
                snapshotBefore.ec === snapshotAfter.ec &&
                snapshotBefore.eo === snapshotAfter.eo;
            if (selectionUnchanged && selectionAfter && selectionAfter.rangeCount > 0) {
                const rangeAfter = selectionAfter.getRangeAt(0);
                if (moveCursorDownFromInlineCodeOutsideLeftBoundary(rangeAfter, selectionAfter)) {
                    normalizeVerticalEntryAtInlineCode(beforeRange);
                    syncImageCaretEdgeIndicatorsNow(selectionAfter);
                    deferCaretPlacement(correctCheckboxCursorPosition);
                    return true;
                }
                let preBlock = domUtils.getParentElement(rangeAfter.startContainer, 'PRE');
                if (!preBlock) {
                    preBlock = domUtils.getParentElement(rangeAfter.endContainer, 'PRE');
                }
                if (preBlock) {
                    const codeBlock = preBlock.querySelector('code');
                    if (codeBlock) {
                        const text = cursorManager.getCodeBlockText(codeBlock);
                        const cursorOffset = getCodeBlockCursorOffset(codeBlock, rangeAfter);
                        let shouldExit = false;
                        if (cursorOffset === null) {
                            shouldExit = true;
                        } else {
                            const { lines, currentLineIndex } = cursorManager.getCodeBlockLineInfo(text, cursorOffset);
                            shouldExit = currentLineIndex >= getCodeBlockLastNavigableLineIndex(lines, text);
                        }
                        if (!shouldExit && isCaretOnLastVisualLine(rangeAfter, preBlock)) {
                            shouldExit = true;
                        }
                        if (shouldExit) {
                            if (exitEmptyCodeBlockDownFromPre(preBlock, selectionAfter, true, true)) {
                                // チェックボックス行に入った場合、カーソル位置を補正
                                deferCaretPlacement(correctCheckboxCursorPosition);
                                syncImageCaretEdgeIndicatorsNow(selectionAfter);
                                return true;
                            }
                        }
                    }
                }
            }
            if (selectionAfter && selectionAfter.rangeCount > 0 && beforePreBlock) {
                const rangeAfter = selectionAfter.getRangeAt(0);
                const afterPreBlock = domUtils.getParentElement(rangeAfter.startContainer, 'PRE') ||
                    domUtils.getParentElement(rangeAfter.endContainer, 'PRE');
                if (afterPreBlock && afterPreBlock === beforePreBlock) {
                    const afterRect = cursorManager._getCaretRect(rangeAfter);
                    if (beforeCaretRect && afterRect) {
                        const movedDown = (afterRect.bottom || 0) > (beforeCaretRect.bottom || 0) + 2;
                        if (!movedDown) {
                            const codeBlock = afterPreBlock.querySelector('code');
                            if (codeBlock) {
                                if (exitEmptyCodeBlockDownFromPre(afterPreBlock, selectionAfter, true, true)) {
                                    deferCaretPlacement(correctCheckboxCursorPosition);
                                    syncImageCaretEdgeIndicatorsNow(selectionAfter);
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
            // チェックボックス行に入った場合、カーソル位置を補正
            deferCaretPlacement(correctCheckboxCursorPosition);
            syncImageCaretEdgeIndicatorsNow(selectionAfter);
            return true;
        }
        if (e.key === 'ArrowLeft' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            const selectedLabel = getSelectedCodeBlockLanguageLabel();
            if (selectedLabel) {
                e.preventDefault();
                e.stopPropagation();
                moveCursorAboveCodeBlockFromLabelToLineEnd(selectedLabel);
                return true;
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const result = handleCodeBlockArrowLeft(selection);
                    if (result && result.handled) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                }
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (moveCursorIntoCodeBlockFromBlockStartBelow(range, selection)) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                }
            }
            // チェックボックスli内での左矢印ナビゲーション
            // チェックボックス位置 → 前の要素
            {
                const sel = window.getSelection();
                if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
                    const r = sel.getRangeAt(0);
                    const c = r.startContainer;
                    const li = domUtils.getParentElement(c, 'LI');
                    if (li && hasCheckboxAtStart(li)) {
                        const isOnCheckbox = !!isCursorOnCheckbox();

                        // チェックボックス位置 → 前のリストアイテムの末尾へ移動
                        if (isOnCheckbox) {
                            const prevLi = li.previousElementSibling;
                            if (prevLi) {
                                // ネストされたリストがある場合、最深の最後のリストアイテムへ移動
                                let targetLi = prevLi;
                                while (targetLi) {
                                    const nestedList = targetLi.querySelector(':scope > ul, :scope > ol');
                                    if (nestedList) {
                                        let lastLi = null;
                                        for (let i = nestedList.children.length - 1; i >= 0; i--) {
                                            if (nestedList.children[i].tagName === 'LI') {
                                                lastLi = nestedList.children[i];
                                                break;
                                            }
                                        }
                                        if (lastLi) {
                                            targetLi = lastLi;
                                            continue;
                                        }
                                    }
                                    break;
                                }
                                const lastTN = getLastDirectTextNode(targetLi);
                                if (lastTN) {
                                    e.preventDefault();
                                    placeCollapsedCaret(sel, lastTN, lastTN.textContent.length);
                                    return true;
                                }
                            }
                            // 前のリストアイテムがない場合、親リストアイテムのテキスト末尾へ
                            const parentList = li.parentElement;
                            if (parentList && (parentList.tagName === 'UL' || parentList.tagName === 'OL')) {
                                const parentLi = domUtils.getParentElement(parentList, 'LI');
                                if (parentLi) {
                                    const lastTN = getLastDirectTextNode(parentLi);
                                    if (lastTN) {
                                        e.preventDefault();
                                        placeCollapsedCaret(sel, lastTN, lastTN.textContent.length);
                                        return true;
                                    }
                                }
                            }
                            // 親リストアイテムがない場合、リストの前の要素へ
                            const prevEl = parentList ? parentList.previousElementSibling : null;
                            if (prevEl) {
                                const lastTN = domUtils.getLastTextNode(prevEl);
                                if (lastTN) {
                                    e.preventDefault();
                                    placeCollapsedCaret(sel, lastTN, lastTN.textContent.length);
                                    return true;
                                }
                            }
                            // 移動先がない場合は通常の処理にフォールスルー
                        }
                    }
                }
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    const selectedImage = getSelectedImageNodeFromRange(range) ||
                        ((cursorManager && typeof cursorManager._getSelectedImageNode === 'function')
                            ? cursorManager._getSelectedImageNode(range)
                            : null);
                    if (selectedImage) {
                        const leftEdgeRange = createBeforeImageCaretRange(selectedImage);
                        if (leftEdgeRange) {
                            e.preventDefault();
                            selection.removeAllRanges();
                            selection.addRange(leftEdgeRange);
                            syncImageCaretEdgeIndicatorsNow(selection);
                            return true;
                        }
                    }
                    if (range.collapsed) {
                        const imageAtRightEdge = getImageAtCaretRightEdge(range);
                        if (imageAtRightEdge) {
                            e.preventDefault();
                            if (selectImageNode(imageAtRightEdge)) {
                                return true;
                            }
                            const fallbackRange = document.createRange();
                            fallbackRange.selectNode(imageAtRightEdge);
                            selection.removeAllRanges();
                            selection.addRange(fallbackRange);
                            return true;
                        }
                    }
                }
            }
            if (cursorManager.moveCursorBackward(notifyChange)) {
                e.preventDefault();
                syncImageCaretEdgeIndicatorsNow();
                return true;
            }
            return false;
        }
        if (e.key === 'ArrowRight' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            if (moveCursorOutOfInlineCodeRight()) {
                e.preventDefault();
                e.stopPropagation();
                return true;
            }
            // チェックボックス位置から右矢印 → テキスト先頭へ移動
            {
                const checkboxOnCursor = isCursorOnCheckbox();
                if (checkboxOnCursor) {
                    const li = checkboxOnCursor.parentElement;
                    if (li) {
                        const textNode = getFirstDirectTextNodeAfterCheckbox(li);
                        if (textNode) {
                            const minOffset = getCheckboxTextMinOffset(li);
                            e.preventDefault();
                            const sel = window.getSelection();
                            placeCollapsedCaret(sel, textNode, minOffset);
                            return true;
                        }
                    }
                }
            }
            const selectedLabel = getSelectedCodeBlockLanguageLabel();
            if (selectedLabel) {
                e.preventDefault();
                e.stopPropagation();
                if (!codeBlockManager.focusCodeBlockAction(selectedLabel.closest('pre'))) {
                    moveCursorIntoCodeBlockFromLabel(selectedLabel);
                }
                return true;
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (exitCodeBlockDownIfAtEnd(range)) {
                        e.preventDefault();
                        e.stopPropagation();
                        notifyChange();
                        deferCaretPlacement(correctCheckboxCursorPosition);
                        return true;
                    }
                }
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (range.collapsed &&
                        range.startContainer &&
                        range.startContainer.nodeType === Node.ELEMENT_NODE &&
                        range.startContainer.tagName === 'IMG' &&
                        editor.contains(range.startContainer)) {
                        if (setCaretToImageRightEdge(selection, range.startContainer)) {
                            e.preventDefault();
                            return true;
                        }
                    }
                    const selectedImage = getSelectedImageNodeFromRange(range) ||
                        ((cursorManager && typeof cursorManager._getSelectedImageNode === 'function')
                            ? cursorManager._getSelectedImageNode(range)
                            : null);
                    if (selectedImage) {
                        if (setCaretToImageRightEdge(selection, selectedImage)) {
                            e.preventDefault();
                            return true;
                        }
                    }
                    if (range.collapsed) {
                        const imageAtLeftEdge = getCtrlKTargetImageAtLeftEdge(range);
                        if (imageAtLeftEdge) {
                            e.preventDefault();
                            if (selectImageNode(imageAtLeftEdge)) {
                                return true;
                            }
                            const fallbackRange = document.createRange();
                            fallbackRange.selectNode(imageAtLeftEdge);
                            selection.removeAllRanges();
                            selection.addRange(fallbackRange);
                            return true;
                        }
                    }
                }
            }

            // Check if we should exit a blockquote
            if (isAtBlockquoteEnd()) {
                e.preventDefault();
                exitBlockquoteAfter();
                notifyChange();
                return true;
            }

            if (cursorManager.isAtLogicalEditorEnd && cursorManager.isAtLogicalEditorEnd()) {
                e.preventDefault();
                return true;
            }

            if (cursorManager.moveCursorForward(notifyChange)) {
                e.preventDefault();
                // チェックボックス行に入った場合、カーソル位置を補正
                correctCheckboxCursorPosition();
                syncImageCaretEdgeIndicatorsNow();
                return true;
            }
            // ブラウザのデフォルト動作後にチェックボックスのカーソル位置を補正
            deferCaretPlacement(() => {
                correctCheckboxCursorPosition();
                syncImageCaretEdgeIndicatorsNow();
            });
            return false;
        }
        return false;
    }

    function buildCtrlKKillRange(selection, range) {
        if (!selection || !range) return null;
        if (!range.collapsed) {
            return range.cloneRange();
        }

        const isAtBlockStart = (targetRange, block) => {
            if (!targetRange || !block || !targetRange.collapsed) {
                return false;
            }
            if (isRangeAtTopLevelBoundaryBeforeBlock(targetRange, block)) {
                return true;
            }
            try {
                const prefixRange = document.createRange();
                prefixRange.selectNodeContents(block);
                prefixRange.setEnd(targetRange.startContainer, targetRange.startOffset);
                const beforeText = prefixRange.toString().replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '');
                return beforeText.length === 0;
            } catch (e) {
                return false;
            }
        };

        const startRange = range.cloneRange();
        startRange.collapse(true);
        if (!applySelectionRange(selection, startRange)) {
            return null;
        }

        let endRange = startRange.cloneRange();

        if (typeof cursorManager.moveCursorToLineEnd === 'function') {
            cursorManager.moveCursorToLineEnd({ exitInlineCode: false });
            if (selection.rangeCount) {
                endRange = selection.getRangeAt(0).cloneRange();
                endRange.collapse(true);
            }
        }

        // Some WebView paths place Ctrl+E/Ctrl+K end at the next block start.
        // At line start we clamp to the current block end so the line stays as an empty line.
        const startBlock = getCtrlKLineContainerFromRange(startRange);
        const supportsClampBlock = !!(startBlock && startBlock !== editor);
        if (supportsClampBlock && isAtBlockStart(startRange, startBlock)) {
            const endInsideStartBlock =
                endRange.startContainer === startBlock ||
                startBlock.contains(endRange.startContainer);
            if (!endInsideStartBlock) {
                const clampedEndRange = document.createRange();
                const ctrlKEndBoundary = getCtrlKBlockEndBoundary(startRange, startBlock);
                clampedEndRange.setStart(ctrlKEndBoundary.container, ctrlKEndBoundary.offset);
                clampedEndRange.collapse(true);
                endRange = clampedEndRange;
            }
        }

        if (rangesShareSameCaretPosition(startRange, endRange) &&
            typeof selection.modify === 'function') {
            const restoreRange = selection.getRangeAt(0).cloneRange();
            try {
                selection.modify('move', 'forward', 'character');
                if (selection.rangeCount) {
                    const movedRange = selection.getRangeAt(0).cloneRange();
                    movedRange.collapse(true);
                    if (editor.contains(movedRange.startContainer)) {
                        endRange = movedRange;
                    } else {
                        applySelectionRange(selection, restoreRange);
                    }
                }
            } catch (e) {
                applySelectionRange(selection, restoreRange);
            }
        }

        // A collapsed kill command must stay in the same footnote, even when
        // the browser's character probe crosses the last editable line.
        const editingRoot = domUtils.getEditingRoot(startRange.startContainer);
        if (editingRoot !== editor && !editingRoot.contains(endRange.startContainer)) {
            endRange = document.createRange();
            endRange.selectNodeContents(editingRoot);
            endRange.collapse(false);
        }
        const startCode = domUtils.getParentElement(startRange.startContainer, 'CODE');
        const startFrontMatter = startCode ? domUtils.getParentElement(startCode, 'PRE') : null;
        if (startFrontMatter && startFrontMatter.hasAttribute('data-mdw-front-matter') &&
            !startCode.contains(endRange.startContainer) && endRange.startContainer !== startCode) {
            applySelectionRange(selection, startRange);
            return null;
        }
        applySelectionRange(selection, startRange);

        if (rangesShareSameCaretPosition(startRange, endRange)) {
            return null;
        }

        try {
            if (startRange.compareBoundaryPoints(Range.START_TO_START, endRange) > 0) {
                return null;
            }
            const killRange = document.createRange();
            killRange.setStart(startRange.startContainer, startRange.startOffset);
            killRange.setEnd(endRange.startContainer, endRange.startOffset);
            return killRange;
        } catch (e) {
            return null;
        }
    }

    function performCtrlKDeleteFromRange(selection, range) {
        if (!selection || !range || !editor.contains(range.commonAncestorContainer)) {
            return false;
        }

        const selectedLabel = getSelectedCodeBlockLanguageLabel();
        if (selectedLabel) {
            const pre = selectedLabel.closest ? selectedLabel.closest('pre') : null;
            if (pre && editor.contains(pre)) {
                stateManager.saveState();

                const code = pre.querySelector('code');
                if (code) {
                    const codeText = cursorManager.getCodeBlockText(code);
                    navKillState.emacsKillBuffer = codeText.replace(/[\u200B\u2060\uFEFF]/g, '');
                } else {
                    navKillState.emacsKillBuffer = '\n';
                }

                deleteCodeBlock(pre, selection);
                finishCtrlKDocumentChange();
                return true;
            }
        }

        if (range.collapsed) {
            const imageAtLeftEdge = getCtrlKTargetImageAtLeftEdge(range);
            if (imageAtLeftEdge) {
                stateManager.saveState();
                navKillState.emacsKillBuffer = createMarkdownImageSyntaxFromElement(imageAtLeftEdge);
                if (deleteImageAtCaretForCtrlK(imageAtLeftEdge, selection)) {
                    finishCtrlKDocumentChange();
                    return true;
                }
            }

            if (deleteEmptyLineForCtrlK(selection, range)) return true;

            if (deleteEmptyFrontMatterLineForCtrlK(selection, range)) return true;

            if (isCollapsedSelectionOnEmptyLineInTableCell(selection, range)) {
                stateManager.saveState();
                navKillState.emacsKillBuffer = '\n';
                // Match Ctrl+H behavior for empty visual lines in table cells.
                // Forward-delete can leave the caret on a zero-height visual line.
                handleBackspace();
                finalizeCtrlKDeleteTurn();
                return true;
            }

            const listItemAtCaretForCtrlK = getCtrlKTargetListItem(range);
            const hasNestedListInCtrlKTarget = !!getNestedListContainerForListItem(listItemAtCaretForCtrlK);
            const parentListForCtrlK = listItemAtCaretForCtrlK ? listItemAtCaretForCtrlK.parentElement : null;
            const grandParentItemForCtrlK = parentListForCtrlK ? parentListForCtrlK.parentElement : null;
            const isPlainEmptyListItemForCtrlK = !!(
                listItemAtCaretForCtrlK &&
                !hasDirectTextContent(listItemAtCaretForCtrlK) &&
                !hasNestedListInCtrlKTarget
            );
            const isEmptyNestedListItemForCtrlK = !!(
                listItemAtCaretForCtrlK &&
                !hasDirectTextContent(listItemAtCaretForCtrlK) &&
                hasNestedListInCtrlKTarget
            );

            if (isPlainEmptyListItemForCtrlK) {
                stateManager.saveState();
                if (grandParentItemForCtrlK && grandParentItemForCtrlK.tagName === 'LI') {
                    const textNode = range.startContainer.nodeType === Node.TEXT_NODE
                        ? range.startContainer
                        : (range.startContainer.firstChild || range.startContainer);
                    listManager.outdentListItem(listItemAtCaretForCtrlK, textNode, range.startOffset);
                    notifyChangeImmediate();
                    finalizeCtrlKDeleteTurn();
                    return true;
                }
                if (hasCheckboxAtStart(listItemAtCaretForCtrlK) &&
                    replaceCheckboxListItemWithEmptyLineInTableCell(listItemAtCaretForCtrlK, true)) {
                    finalizeCtrlKDeleteTurn();
                    return true;
                }
                deleteCheckboxListItem(listItemAtCaretForCtrlK, true);
                finalizeCtrlKDeleteTurn();
                return true;
            }
            if (isEmptyNestedListItemForCtrlK &&
                (!grandParentItemForCtrlK || grandParentItemForCtrlK.tagName !== 'LI')) {
                stateManager.saveState();
                if (replaceEmptyListItemWithParagraphAndPromotedNestedItems(listItemAtCaretForCtrlK, true)) {
                    finalizeCtrlKDeleteTurn();
                    return true;
                }
            }

            if (deleteCtrlKTextLineSuffix(selection, range)) return true;
        }

        const killRange = buildCtrlKKillRange(selection, range);
        if (!killRange) {
            if (isCollapsedSelectionOnEmptyLineInTableCell(selection, range)) {
                stateManager.saveState();
                // Match Ctrl+H behavior for empty visual lines in table cells.
                // Reuse the existing backspace flow instead of native delete to avoid table corruption.
                handleBackspace();
                finalizeCtrlKDeleteTurn();
                return true;
            }

            navKillState.pendingCtrlKDeleteSync = false;
            navKillState.suppressNextNativeCtrlKDelete = true;
            setTimeout(() => {
                navKillState.suppressNextNativeCtrlKDelete = false;
            }, 0);
            return true;
        }

        const payload = createClipboardPayloadFromRange(killRange);
        let killedText = killRange.toString();
        if (!killedText) {
            killedText = payload && typeof payload.text === 'string'
                ? payload.text
                : '';
        }

        stateManager.saveState();
        navKillState.emacsKillBuffer = killedText;

        // コードブロック内の場合、削除後に空になるかチェック
        const killCodeBlock = domUtils.getParentElement(killRange.startContainer, 'CODE');
        const killPreBlock = killCodeBlock ? domUtils.getParentElement(killCodeBlock, 'PRE') : null;
        const deleteStartContainer = killRange.startContainer;
        const deleteStartOffset = killRange.startOffset;
        const fallbackStartBlockBeforeDelete = getCtrlKLineContainerFromRange(killRange);

        killRange.deleteContents();
        const startBlockAfterFallbackDelete =
            getClosestBlockElement(killRange.startContainer) ||
            (fallbackStartBlockBeforeDelete && editor.contains(fallbackStartBlockBeforeDelete)
                ? fallbackStartBlockBeforeDelete
                : null);
        if (startBlockAfterFallbackDelete) {
            cleanupEmptyAnchorsInBlock(startBlockAfterFallbackDelete);
            ensureBlockHasCaretPlaceholder(startBlockAfterFallbackDelete);
        }

        // コードブロック内で削除後に空になった場合、改行を保持してカーソルを先頭に配置
        if (killPreBlock && killCodeBlock) {
            const remainingText = cursorManager.getCodeBlockText(killCodeBlock);
            const normalizedRemaining = remainingText.replace(/[\u200B\u2060\uFEFF]/g, '');
            if (normalizedRemaining === '' || normalizedRemaining === '\n') {
                killCodeBlock.textContent = '\n';
                cursorManager.setCodeBlockCursorOffset(killCodeBlock, selection, 0);
                if (killCodeBlock.className.match(/language-\w+/)) {
                    deferCaretPlacement(() => {
                        codeBlockManager.highlightSingleCodeBlock(killCodeBlock);
                    });
                }
                finishCtrlKDocumentChange();
                return true;
            }
        }

        const caretRange = document.createRange();
        const tryPlaceCaret = (container, offset) => {
            if (!container || !editor.contains(container)) return false;
            try {
                if (container.nodeType === Node.TEXT_NODE) {
                    const textLength = (container.textContent || '').length;
                    caretRange.setStart(container, Math.max(0, Math.min(offset, textLength)));
                } else if (container.nodeType === Node.ELEMENT_NODE) {
                    const childCount = container.childNodes ? container.childNodes.length : 0;
                    caretRange.setStart(container, Math.max(0, Math.min(offset, childCount)));
                } else {
                    return false;
                }
                caretRange.collapse(true);
                return applySelectionRange(selection, caretRange);
            } catch (e) {
                return false;
            }
        };

        let caretPlaced = tryPlaceCaret(killRange.startContainer, killRange.startOffset);
        if (!caretPlaced && deleteStartContainer !== killRange.startContainer) {
            caretPlaced = tryPlaceCaret(deleteStartContainer, deleteStartOffset);
        }
        if (!caretPlaced && startBlockAfterFallbackDelete) {
            const firstNode = getPreferredFirstTextNodeForElement(startBlockAfterFallbackDelete);
            if (firstNode) {
                caretPlaced = tryPlaceCaret(firstNode, 0);
            }
            if (!caretPlaced) {
                caretPlaced = tryPlaceCaret(startBlockAfterFallbackDelete, 0);
            }
        }
        if (!caretPlaced) {
            placeCaretAtEditorStart();
        }

        finishCtrlKDocumentChange();
        return true;
    }

    function handleEmacsNavKeydown(e) {
        if (!isMac) return false;
        const ctrlKey = e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
        const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
        const code = typeof e.code === 'string' ? e.code.toLowerCase() : '';
        const keyCode = typeof e.keyCode === 'number'
            ? e.keyCode
            : (typeof e.which === 'number' ? e.which : null);
        const isCtrlP = ctrlKey && (key === 'p' || code === 'keyp' || keyCode === 80);
        const isCtrlN = ctrlKey && (key === 'n' || code === 'keyn' || keyCode === 78);
        const isCtrlB = ctrlKey && (key === 'b' || code === 'keyb' || keyCode === 66);
        const isCtrlF = ctrlKey && (key === 'f' || code === 'keyf' || keyCode === 70);
        const fromCommand = !!e.__fromCommand;
        const direction = isCtrlP
            ? 'up'
            : isCtrlN
                ? 'down'
                : isCtrlB
                    ? 'left'
                    : isCtrlF
                        ? 'right'
                        : null;
        const navDirection = direction;

        if (!fromCommand && navDirection && shouldSuppressKeydownNav(navDirection)) {
            e.preventDefault();
            e.stopPropagation();
            return true;
        }

        if (navDirection && cursorManager.moveAcrossCalloutType?.(window.getSelection(),
            navDirection === 'left' ? 'backward' : navDirection === 'right' ? 'forward' : navDirection)) {
            e.preventDefault();
            e.stopPropagation();
            recordCtrlNavHandled(navDirection, fromCommand);
            return true;
        }

        if (navDirection && (inlineTocManager.handleKeyDown(e) ||
            (typeof opaqueSourceManager !== 'undefined' && opaqueSourceManager.handleKeyDown(e)) ||
            footnoteManager.handleKeydown(e, isMac) ||
            (typeof mathManager !== 'undefined' && mathManager.handleKeydown(e, isMac)))) {
            recordCtrlNavHandled(navDirection, fromCommand);
            return true;
        }

        if (fromCommand && navDirection && typeof tableManager !== 'undefined' && tableManager.handleKeydown?.(e)) {
            recordCtrlNavHandled(navDirection, fromCommand);
            return true;
        }

        // Ctrl+* navigation first shares the arrow path for deterministic caret stepping.
        // Ctrl+F has dedicated image-edge fallbacks below, so skip this generic path.
        if (ctrlKey && direction && direction !== 'right') {
            const arrowEvent = createArrowNavEventFromDirection(direction, e.repeat);
            if (arrowEvent && handleArrowKeydown(arrowEvent)) {
                e.preventDefault();
                e.stopPropagation();
                if (navDirection) {
                    recordCtrlNavHandled(navDirection, fromCommand);
                }
                return true;
            }
            if (arrowEvent && shouldUseNativeArrowForTopLine(arrowEvent) &&
                moveSelectionWithNativeNav(direction)) {
                e.preventDefault();
                e.stopPropagation();
                if (navDirection) {
                    recordCtrlNavHandled(navDirection, fromCommand);
                }
                return true;
            }
        }

        if (tableManager.handleCtrlNavKeydown(e)) {
            if (navDirection) {
                recordCtrlNavHandled(navDirection, fromCommand);
            }
            return true;
        }
        if (isCtrlP) {
            const selection = window.getSelection();
            if (selection && selection.rangeCount > 0) {
                const range = selection.getRangeAt(0);
                if (handleTableEdgeUpFromBelow(range, selection)) {
                    e.preventDefault();
                    e.stopPropagation();
                    recordCtrlNavHandled('up', fromCommand);
                    return true;
                }
            }
        }
        if (settingsState.useVsCodeCtrlP && isCtrlP && !fromCommand) {
            const selection = window.getSelection();
            if (!selection || !selection.rangeCount) {
                return false;
            }
            const range = selection.getRangeAt(0);
            const codeBlock = domUtils.getParentElement(range.startContainer, 'CODE') ||
                domUtils.getParentElement(range.endContainer, 'CODE');
            const selectedLabel = getSelectedCodeBlockLanguageLabel();
            const node = range.startContainer.nodeType === Node.ELEMENT_NODE
                ? range.startContainer
                : range.startContainer.parentElement;
            const toolbarTarget = node && node.closest
                ? node.closest('.code-block-toolbar, .code-block-language')
                : null;
            if (!codeBlock && !selectedLabel && !toolbarTarget) {
                if (handleEmptyLineAboveCodeBlockNav(range, selection, 'up')) {
                    e.preventDefault();
                    e.stopPropagation();
                    recordCtrlNavHandled('up', fromCommand);
                    return true;
                }
                if (moveCursorIntoCodeBlockFromEmptyBlockBelow(range, selection)) {
                    e.preventDefault();
                    e.stopPropagation();
                    recordCtrlNavHandled('up', fromCommand);
                    return true;
                }
                if (moveCursorIntoCodeBlockFromTextBlockBelow(range, selection)) {
                    e.preventDefault();
                    e.stopPropagation();
                    recordCtrlNavHandled('up', fromCommand);
                    return true;
                }
                return false;
            }
        }
        // Ctrl+P (上に移動) - macOS/Emacsスタイル
        if (isCtrlP) {
            if (moveVerticallyAcrossBlockImages(e, 'up')) {
                recordCtrlNavHandled('up', fromCommand);
                return true;
            }
            // チェックボックス上でCtrl+P → 上のリストアイテムのチェックボックスへ移動
            const cbOnCursorP = isCursorOnCheckbox();
            if (cbOnCursorP) {
                const li = cbOnCursorP.parentElement;
                if (li) {
                    const prevLi = cursorManager._getAdjacentListItem(li, 'prev');
                    if (prevLi && hasCheckboxAtStart(prevLi)) {
                        e.preventDefault();
                        e.stopPropagation();
                        const sel = window.getSelection();
                        placeCollapsedCaret(sel, prevLi, 0);
                        recordCtrlNavHandled('up', fromCommand);
                        return true;
                    }
                }
            }
            // 水平線が選択されている場合の処理
            const selectedHRUp = isHRSelected();
            if (selectedHRUp) {
                e.preventDefault();
                navigateFromHR(selectedHRUp, 'up');
                recordCtrlNavHandled('up', fromCommand);
                return true;
            }
            const selectedLabel = getSelectedCodeBlockLanguageLabel();
            if (selectedLabel) {
                e.preventDefault();
                e.stopPropagation();
                if (moveCursorAboveCodeBlockFromLabel(selectedLabel)) {
                    recordCtrlNavHandled('up', fromCommand);
                    return true;
                }
                recordCtrlNavHandled('up', fromCommand);
                return true;
            } else {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (handleEmptyLineAboveCodeBlockNav(range, selection, 'up')) {
                        e.preventDefault();
                        e.stopPropagation();
                        recordCtrlNavHandled('up', fromCommand);
                        return true;
                    }
                    if (moveCursorIntoCodeBlockFromEmptyBlockBelow(range, selection)) {
                        e.preventDefault();
                        e.stopPropagation();
                        recordCtrlNavHandled('up', fromCommand);
                        return true;
                    }
                    if (moveCursorIntoCodeBlockFromTextBlockBelow(range, selection)) {
                        e.preventDefault();
                        e.stopPropagation();
                        recordCtrlNavHandled('up', fromCommand);
                        return true;
                    }
                    if (maybeSelectCodeBlockLabelAbove(range)) {
                        e.preventDefault();
                        e.stopPropagation();
                        recordCtrlNavHandled('up', fromCommand);
                        return true;
                    }
                    const node = range.startContainer.nodeType === Node.ELEMENT_NODE
                        ? range.startContainer
                        : range.startContainer.parentElement;
                    const toolbarTarget = node && node.closest
                        ? node.closest('.code-block-toolbar, .code-block-language')
                        : null;
                    if (toolbarTarget) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (moveCursorIntoCodeBlockFromToolbarTarget(toolbarTarget, selection)) {
                            recordCtrlNavHandled('up', fromCommand);
                            return true;
                        }
                    }
                    const result = handleCodeBlockArrowUp(selection);
                    if (result && result.handled) {
                        e.preventDefault();
                        e.stopPropagation();
                        recordCtrlNavHandled('up', fromCommand);
                        return true;
                    }
                }
            }
            e.preventDefault();
            e.stopPropagation();
            moveCursorUpWithListFallback();
            recordCtrlNavHandled('up', fromCommand);
            return true;
        }

        // Ctrl+N (下に移動) - macOS/Emacsスタイル
        if (isCtrlN) {
            if (moveVerticallyAcrossBlockImages(e, 'down')) {
                recordCtrlNavHandled('down', fromCommand);
                return true;
            }
            const codeSelection = window.getSelection();
            const codeResult = handleCodeBlockArrowDown(codeSelection);
            if (codeResult && codeResult.handled) {
                e.preventDefault();
                recordCtrlNavHandled('down', fromCommand);
                return true;
            }
            // チェックボックス上でCtrl+N → 下のリストアイテムのチェックボックスへ移動
            const cbOnCursorN = isCursorOnCheckbox();
            if (cbOnCursorN) {
                const li = cbOnCursorN.parentElement;
                if (li) {
                    const nextLi = cursorManager._getAdjacentListItem(li, 'next');
                    if (nextLi && hasCheckboxAtStart(nextLi)) {
                        e.preventDefault();
                        e.stopPropagation();
                        const sel = window.getSelection();
                        placeCollapsedCaret(sel, nextLi, 0);
                        recordCtrlNavHandled('down', fromCommand);
                        return true;
                    }
                }
            }
            // 水平線が選択されている場合の処理
            const selectedHRDown = isHRSelected();
            if (selectedHRDown) {
                e.preventDefault();
                navigateFromHR(selectedHRDown, 'down');
                // チェックボックス行に移動した場合、カーソル位置を補正
                deferCaretPlacement(correctCheckboxCursorPosition);
                recordCtrlNavHandled('down', fromCommand);
                return true;
            }
            const selectedLabel = getSelectedCodeBlockLanguageLabel();
            if (selectedLabel) {
                e.preventDefault();
                if (moveCursorIntoCodeBlockFromLabel(selectedLabel)) {
                    recordCtrlNavHandled('down', fromCommand);
                    return true;
                }
            } else {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (handleEmptyLineAboveCodeBlockNav(range, selection, 'down')) {
                        e.preventDefault();
                        recordCtrlNavHandled('down', fromCommand);
                        return true;
                    }
                    const node = range.startContainer.nodeType === Node.ELEMENT_NODE
                        ? range.startContainer
                        : range.startContainer.parentElement;
                    const toolbarTarget = node && node.closest
                        ? node.closest('.code-block-toolbar, .code-block-language')
                        : null;
                    if (toolbarTarget) {
                        e.preventDefault();
                        if (moveCursorIntoCodeBlockFromToolbarTarget(toolbarTarget, selection)) {
                            recordCtrlNavHandled('down', fromCommand);
                            return true;
                        }
                    }
                }
            }
            // Check if we should exit a blockquote
            if (isAtBlockquoteEnd() || shouldExitBlockquoteDownByVisualPosition()) {
                e.preventDefault();
                exitBlockquoteAfter({ preferTopLevelGap: true, direction: 'down' });
                notifyChange();
                recordCtrlNavHandled('down', fromCommand);
                return true;
            }
            if (exitEmptyCodeBlockDownIfNeeded()) {
                e.preventDefault();
                recordCtrlNavHandled('down', fromCommand);
                return true;
            }
            const selection = window.getSelection();
            if (selection && selection.rangeCount > 0) {
                const range = selection.getRangeAt(0);
                if (maybeSelectCodeBlockLabelBelow(range)) {
                    e.preventDefault();
                    recordCtrlNavHandled('down', fromCommand);
                    return true;
                }
            }
            e.preventDefault();
            const beforeSelection = window.getSelection();
            const beforeRange = beforeSelection && beforeSelection.rangeCount > 0
                ? beforeSelection.getRangeAt(0).cloneRange()
                : null;
            const snapshotBefore = beforeRange ? {
                sc: beforeRange.startContainer,
                so: beforeRange.startOffset,
                ec: beforeRange.endContainer,
                eo: beforeRange.endOffset
            } : null;
            cursorManager.moveCursorDown(notifyChange);
            normalizeVerticalEntryAtInlineCode(beforeRange);
            syncImageCaretEdgeIndicatorsNow();
            const afterSelection = window.getSelection();
            const snapshotAfter = afterSelection && afterSelection.rangeCount > 0 ? (() => {
                const r = afterSelection.getRangeAt(0);
                return {
                    sc: r.startContainer,
                    so: r.startOffset,
                    ec: r.endContainer,
                    eo: r.endOffset
                };
            })() : null;
            const selectionUnchanged = snapshotBefore && snapshotAfter &&
                snapshotBefore.sc === snapshotAfter.sc &&
                snapshotBefore.so === snapshotAfter.so &&
                snapshotBefore.ec === snapshotAfter.ec &&
                snapshotBefore.eo === snapshotAfter.eo;
            if (selectionUnchanged && afterSelection && afterSelection.rangeCount > 0) {
                const rangeAfter = afterSelection.getRangeAt(0);
                if (moveCursorDownFromInlineCodeOutsideLeftBoundary(rangeAfter, afterSelection)) {
                    normalizeVerticalEntryAtInlineCode(beforeRange);
                    syncImageCaretEdgeIndicatorsNow(afterSelection);
                }
            }
            // チェックボックス行に入った場合、カーソル位置を補正
            deferCaretPlacement(correctCheckboxCursorPosition);
            syncImageCaretEdgeIndicatorsNow(afterSelection);
            recordCtrlNavHandled('down', fromCommand);
            return true;
        }

        // Ctrl+B (左に移動) - macOS/Emacsスタイル
        if (isCtrlB) {
            const selectedLabel = getSelectedCodeBlockLanguageLabel();
            if (selectedLabel) {
                e.preventDefault();
                e.stopPropagation();
                moveCursorAboveCodeBlockFromLabelToLineEnd(selectedLabel);
                return true;
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const result = handleCodeBlockArrowLeft(selection);
                    if (result && result.handled) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                }
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (moveCursorIntoCodeBlockFromBlockStartBelow(range, selection)) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                }
            }
            // チェックボックス上から前のリストアイテムへ移動
            {
                const sel = window.getSelection();
                if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
                    const r = sel.getRangeAt(0);
                    const c = r.startContainer;
                    const li = domUtils.getParentElement(c, 'LI');
                    if (li && hasCheckboxAtStart(li)) {
                        if (isCursorOnCheckbox()) {
                            // 前のリストアイテムの末尾へ移動
                            const prevLi = li.previousElementSibling;
                            if (prevLi) {
                                // ネストされたリストがある場合、最深の最後のリストアイテムへ移動
                                let targetLi = prevLi;
                                while (targetLi) {
                                    const nestedList = targetLi.querySelector(':scope > ul, :scope > ol');
                                    if (nestedList) {
                                        let lastLi = null;
                                        for (let i = nestedList.children.length - 1; i >= 0; i--) {
                                            if (nestedList.children[i].tagName === 'LI') {
                                                lastLi = nestedList.children[i];
                                                break;
                                            }
                                        }
                                        if (lastLi) {
                                            targetLi = lastLi;
                                            continue;
                                        }
                                    }
                                    break;
                                }
                                const lastTN = getLastDirectTextNode(targetLi);
                                if (lastTN) {
                                    e.preventDefault();
                                    placeCollapsedCaret(sel, lastTN, lastTN.textContent.length);
                                    return true;
                                }
                            }
                            // 前のリストアイテムがない場合、親リストアイテムのテキスト末尾へ
                            const parentList = li.parentElement;
                            if (parentList && (parentList.tagName === 'UL' || parentList.tagName === 'OL')) {
                                const parentLi = domUtils.getParentElement(parentList, 'LI');
                                if (parentLi) {
                                    const lastTN = getLastDirectTextNode(parentLi);
                                    if (lastTN) {
                                        e.preventDefault();
                                        placeCollapsedCaret(sel, lastTN, lastTN.textContent.length);
                                        return true;
                                    }
                                }
                            }
                            // 親リストアイテムもない場合、リストの前の要素へ
                            const prevEl = parentList ? parentList.previousElementSibling : null;
                            if (prevEl) {
                                const lastTN = domUtils.getLastTextNode(prevEl);
                                if (lastTN) {
                                    e.preventDefault();
                                    placeCollapsedCaret(sel, lastTN, lastTN.textContent.length);
                                    return true;
                                }
                            }
                            // 移動先がない場合は通常の処理にフォールスルー
                        }
                    }
                }
            }
            // Normal backward movement
            if (cursorManager.moveCursorBackward(notifyChange)) {
                e.preventDefault();
                syncImageCaretEdgeIndicatorsNow();
                return true;
            }
            return false;
        }

        // Ctrl+F (右に移動) - macOS/Emacsスタイル
        if (isCtrlF) {
            const selectedCodeBlockLabel = getSelectedCodeBlockLanguageLabel();
            // A selected label or HR is a navigation stop, not a text selection to collapse.
            const selectedHR = isHRSelected();
            {
                const selection = window.getSelection();
                if (
                    selection &&
                    selection.rangeCount > 0 &&
                    !selection.isCollapsed &&
                    !selectedCodeBlockLabel &&
                    !selectedHR
                ) {
                    let collapsed = false;
                    if (typeof selection.collapseToEnd === 'function') {
                        try {
                            selection.collapseToEnd();
                            collapsed = true;
                        } catch (_err) {
                            collapsed = false;
                        }
                    }
                    if (!collapsed) {
                        const range = selection.getRangeAt(0).cloneRange();
                        range.collapse(false);
                        collapsed = applySelectionRange(selection, range);
                    }
                    if (collapsed) {
                        e.preventDefault();
                        e.stopPropagation();
                        recordCtrlNavHandled('right', fromCommand);
                        return true;
                    }
                }
            }
            const arrowEvent = createArrowNavEventFromDirection('right', e.repeat);
            if (arrowEvent && handleArrowKeydown(arrowEvent)) {
                e.preventDefault();
                e.stopPropagation();
                recordCtrlNavHandled('right', fromCommand);
                return true;
            }
            recordCtrlNavHandled('right', fromCommand);
            // チェックボックス上でCtrl+F → 下のリストアイテムのチェックボックスへ移動
            const cbOnCursorF = isCursorOnCheckbox();
            if (cbOnCursorF) {
                const li = cbOnCursorF.parentElement;
                if (li) {
                    const nextLi = cursorManager._getAdjacentListItem(li, 'next');
                    if (nextLi && hasCheckboxAtStart(nextLi)) {
                        e.preventDefault();
                        e.stopPropagation();
                        const sel = window.getSelection();
                        placeCollapsedCaret(sel, nextLi, 0);
                        return true;
                    }
                }
            }
            if (moveCursorOutOfInlineCodeRight()) {
                e.preventDefault();
                e.stopPropagation();
                return true;
            }
            const selectedLabel = getSelectedCodeBlockLanguageLabel();
            if (selectedLabel) {
                e.preventDefault();
                e.stopPropagation();
                moveCursorIntoCodeBlockFromLabel(selectedLabel);
                return true;
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (handleEmptyLineAboveCodeBlockNav(range, selection, 'down')) {
                        e.preventDefault();
                        e.stopPropagation();
                        return true;
                    }
                }
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (exitCodeBlockDownIfAtEnd(range)) {
                        e.preventDefault();
                        e.stopPropagation();
                        notifyChange();
                        deferCaretPlacement(correctCheckboxCursorPosition);
                        return true;
                    }
                }
            }
            {
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    if (range.collapsed &&
                        range.startContainer &&
                        range.startContainer.nodeType === Node.ELEMENT_NODE &&
                        range.startContainer.tagName === 'IMG' &&
                        editor.contains(range.startContainer)) {
                        if (setCaretToImageRightEdge(selection, range.startContainer)) {
                            e.preventDefault();
                            return true;
                        }
                    }
                    const selectedImage = getSelectedImageNodeFromRange(range) ||
                        ((cursorManager && typeof cursorManager._getSelectedImageNode === 'function')
                            ? cursorManager._getSelectedImageNode(range)
                            : null);
                    if (selectedImage) {
                        if (setCaretToImageRightEdge(selection, selectedImage)) {
                            e.preventDefault();
                            return true;
                        }
                    }
                    if (range.collapsed) {
                        const imageAtLeftEdge = getCtrlKTargetImageAtLeftEdge(range);
                        if (imageAtLeftEdge) {
                            e.preventDefault();
                            if (selectImageNode(imageAtLeftEdge)) {
                                return true;
                            }
                            const fallbackRange = document.createRange();
                            fallbackRange.selectNode(imageAtLeftEdge);
                            selection.removeAllRanges();
                            selection.addRange(fallbackRange);
                            return true;
                        }
                    }
                }
            }

            // Check if we should exit a blockquote
            if (isAtBlockquoteEnd()) {
                e.preventDefault();
                exitBlockquoteAfter();
                notifyChange();
                return true;
            }

            if (cursorManager.isAtLogicalEditorEnd && cursorManager.isAtLogicalEditorEnd()) {
                e.preventDefault();
                return true;
            }

            e.preventDefault();
            cursorManager.moveCursorForward(notifyChange);
            syncImageCaretEdgeIndicatorsNow();
            // チェックボックス行に入った場合、カーソル位置を補正
            // setTimeout to ensure cursor is positioned after moveCursorForward completes
            deferCaretPlacement(correctCheckboxCursorPosition);
            return true;
        }

        return false;
    }

    return {
        handleArrowKeydown,
        buildCtrlKKillRange,
        performCtrlKDeleteFromRange,
        handleEmacsNavKeydown,
    };
}
