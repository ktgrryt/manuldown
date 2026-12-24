// @ts-nocheck
/**
 * Backspaceキー編集ハンドラモジュール
 * ブロック境界・リスト・見出し・インラインコード・範囲削除時のBackspace処理を担当
 */
import { execEditorCommand } from './ExecCommandHelper.js';

export function createBackspaceHandler(deps) {
    const {
        applyImageRenderSizes,
        captureListStructureForDelete,
        captureRangeDeleteListContext,
        cleanupEmptyStrikeAtSelection,
        cleanupEmptyStrikes,
        clearEditorContentAndPlaceCaret,
        clearEditorIfOnlyEmptyBlockquoteShell,
        cloneNestedListSnapshots,
        codeBlockManager,
        convertEmptyNestedListItemToIndentWrapper,
        cursorManager,
        deferCaretPlacement,
        deleteCheckboxListItem,
        deleteCodeBlock,
        deleteImageAtCaretForCtrlK,
        deleteSelectedHR,
        domUtils,
        editor,
        ensureCheckboxLeadingSpace,
        getCheckboxInListItemDirectContent,
        getCheckboxTextMinOffset,
        getClosestBlockElement,
        getCodeBlockCursorOffset,
        getFirstDirectTextNode,
        getFirstDirectTextNodeAfterCheckbox,
        getImageAtCaretRightEdge,
        getLineInfoAtOffset,
        getNestedListContainerForListItem,
        getPreviousElementSibling,
        handleBackspaceAfterFrontMatter,
        handleBackspaceAfterMathBlock,
        handleBackspaceRemoveBlankLineBeforeNestedList,
        handleBlockquoteForwardDelete,
        handleEmptyFrontMatterForwardDelete,
        handleEmptyNestedListItemDelete,
        handleFrontMatterRangeDelete,
        handleIndependentListItemDirectDelete,
        isBelowNestedList,
        handleInlineCodeDelete,
        joinLineBlocks,
        joinTextIntoCodeBlock,
        hasCheckbox,
        hasCheckboxAtStart,
        hasDirectTextContent,
        hasNestedListChild,
        hideImageResizeOverlaySafely,
        isCursorOnCheckbox,
        isEditorEffectivelyEmpty,
        isEffectivelyEmptyBlock,
        isHRSelected,
        isMac,
        isRangeAtListItemStart,
        isAfterObject,
        isRangeCoveringEntireEditor,
        isRenderableEditorNode,
        listItemHasDirectObject,
        listManager,
        moveCaretToImageRightEdgeFromFollowingBlockStartForBackspace,
        normalizeListRenderingAfterStructureChange,
        notifyChange,
        notifyChangeImmediate,
        pendingDeletionState,
        placeCollapsedCaret,
        pruneEmptyListItemsAfterRangeDelete,
        replaceCheckboxListItemWithEmptyLineInTableCell,
        restoreEmptyLineAtRangeDeleteAnchor,
        restoreListStructureAfterDelete,
        shouldFlagStrikeCleanupForDelete,
        stateManager,
        tableManager,
        unwrapListItemContent,
        updateListItemClasses,
    } = deps;

    function handleBackspace() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return false;

        const range = selection.getRangeAt(0);
        if (handleBackspaceAfterMathBlock(selection, range)) return true;
        if (typeof handleBackspaceAfterFrontMatter === 'function' &&
            handleBackspaceAfterFrontMatter(selection, range)) return true;
        let container = range.commonAncestorContainer;
        let offset = range.startOffset;

        const isInlineCodeElement = (node) => {
            if (!node || node.nodeType !== Node.ELEMENT_NODE || node.tagName !== 'CODE') {
                return false;
            }
            return !domUtils.getParentElement(node, 'PRE');
        };
        const isInlineBoundaryOnlyTextNode = (node) => {
            if (!node || node.nodeType !== Node.TEXT_NODE) {
                return false;
            }
            return (node.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '') === '';
        };
        const getOutsideLeftInlineCode = (targetRange) => {
            if (!targetRange || !targetRange.collapsed) {
                return null;
            }
            const targetContainer = targetRange.startContainer;
            const targetOffset = targetRange.startOffset;
            if (!targetContainer) {
                return null;
            }
            if (targetContainer.nodeType === Node.TEXT_NODE) {
                const nextSibling = targetContainer.nextSibling;
                if (!isInlineCodeElement(nextSibling)) {
                    return null;
                }
                const text = targetContainer.textContent || '';
                let trailingBoundaryStart = text.length;
                while (trailingBoundaryStart > 0 &&
                    (
                        text[trailingBoundaryStart - 1] === '\u200B' ||
                        text[trailingBoundaryStart - 1] === '\u2060' ||
                        text[trailingBoundaryStart - 1] === '\uFEFF'
                    )) {
                    trailingBoundaryStart--;
                }
                return targetOffset >= trailingBoundaryStart ? nextSibling : null;
            }
            if (targetContainer.nodeType !== Node.ELEMENT_NODE) {
                return null;
            }
            const candidate = targetContainer.childNodes[targetOffset] || null;
            if (isInlineCodeElement(candidate)) {
                return candidate;
            }
            if (isInlineBoundaryOnlyTextNode(candidate) && isInlineCodeElement(candidate.nextSibling)) {
                return candidate.nextSibling;
            }
            return null;
        };
        const getCurrentBlock = (node) => {
            let block = node && node.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
            while (block && block !== editor && !domUtils.isBlockElement(block)) {
                block = block.parentElement;
            }
            return block && block !== editor ? block : null;
        };
        const isRangeAtBlockStart = (targetRange, block) => {
            if (!targetRange || !block) return false;
            try {
                const tempRange = document.createRange();
                tempRange.selectNodeContents(block);
                tempRange.setEnd(targetRange.startContainer, targetRange.startOffset);
                const beforeText = (tempRange.toString() || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
                return beforeText === '';
            } catch (e) {
                return false;
            }
        };

        // 空の見出しでBackspaceされた場合、直前が空行などであっても先に見出しを解除して通常段落に戻す
        if (range.collapsed) {
            let heading = range.startContainer.nodeType === Node.ELEMENT_NODE
                ? range.startContainer
                : range.startContainer.parentElement;
            while (heading && heading !== editor && !/^H[1-6]$/.test(heading.tagName)) {
                heading = heading.parentElement;
            }
            if (heading && heading !== editor && /^H[1-6]$/.test(heading.tagName) &&
                !heading.closest?.('[data-mdw-toc="true"], [data-mdw-opaque-source], [data-exclude-from-markdown="true"]') &&
                isEffectivelyEmptyBlock(heading)) {
                const p = document.createElement('p');
                p.innerHTML = '<br>';
                heading.replaceWith(p);

                placeCollapsedCaret(selection, p, 0);

                notifyChange();
                stateManager.saveStateDebounced?.();
                return true;
            }
        }

        // 見出し行頭で直前が空行なら、空行だけを削除して見出しを維持する。
        // 先頭インラインコードの通常削除より先に処理する。
        if (range.collapsed) {
            const currentBlock = getCurrentBlock(range.startContainer);
            if (currentBlock && /^H[1-6]$/.test(currentBlock.tagName) &&
                isRangeAtBlockStart(range, currentBlock)) {
                const prev = currentBlock.previousElementSibling;
                if (prev && (prev.tagName === 'P' || prev.tagName === 'DIV') && isEffectivelyEmptyBlock(prev)) {
                    prev.remove();
                    const firstNode = domUtils.getFirstTextNode(currentBlock);
                    placeCollapsedCaret(selection, firstNode || currentBlock, 0);
                    notifyChange();
                    return true;
                }
            }
        }

        // Backspace at outside-left of a leading inline code should delete line break first,
        // not consume inline-code boundary and jump inside-left.
        if (range.collapsed) {
            const outsideLeftInlineCode = getOutsideLeftInlineCode(range);
            const currentBlock = getCurrentBlock(range.startContainer);
            const isSupportedBlock = !!(currentBlock &&
                currentBlock.tagName !== 'LI' &&
                currentBlock.tagName !== 'PRE' &&
                currentBlock.tagName !== 'BLOCKQUOTE');
            if (outsideLeftInlineCode && isSupportedBlock && isRangeAtBlockStart(range, currentBlock)) {
                const prevBlock = getPreviousElementSibling(currentBlock);
                if (!prevBlock) {
                    return true;
                }
                placeCollapsedCaret(selection, currentBlock, 0);
                execEditorCommand('delete', null);
                notifyChange();
                return true;
            }
        }

        // ゼロ幅スペースをスキップして実際の文字を削除
        if (container.nodeType === 3 && offset > 0) {
            let currentNode = container;
            let currentOffset = offset;
            let deletedZWSP = false;

            while (currentOffset > 0 &&
                (
                    currentNode.textContent[currentOffset - 1] === '\u200B' ||
                    currentNode.textContent[currentOffset - 1] === '\u2060' ||
                    currentNode.textContent[currentOffset - 1] === '\uFEFF'
                )) {
                currentOffset--;
                deletedZWSP = true;
            }

            if (deletedZWSP && currentOffset > 0) {
                placeCollapsedCaret(selection, currentNode, currentOffset);

                execEditorCommand('delete', null);
                notifyChange();
                return true;
            }
        }

        // リストアイテムの先頭かチェック
        const listItem = domUtils.getParentElement(container, 'LI');

        if (listItem && range.collapsed) {
            const textNodes = domUtils.getTextNodes(listItem);

            // カーソルがリストアイテムの先頭にあるかチェック
            let isAtStart = isRangeAtListItemStart(range, listItem);

            if (textNodes.length > 0) {
                const firstTextNode = textNodes[0];

                // テキストノードの先頭にカーソルがある場合
                if (container === firstTextNode && offset === 0 && !isAfterObject(listItem, container)) {
                    isAtStart = true;
                }

                // チェックボックスが先頭にある場合、minOffset以下も先頭として扱う
                if (!isAtStart && hasCheckboxAtStart(listItem)) {
                    const firstTN = getFirstDirectTextNodeAfterCheckbox(listItem);
                    const minOffset = getCheckboxTextMinOffset(listItem);
                    if (container === firstTN && offset <= minOffset) {
                        isAtStart = true;
                    }
                }
            } else if (container.nodeType === Node.ELEMENT_NODE && offset === 0 && !isAfterObject(listItem, container)) {
                // テキストノードがなく、要素の先頭にカーソルがある場合
                isAtStart = true;
            }

            // チェックボックスが先頭にあり、テキストがなく、カーソルがチェックボックス直後にある場合
            if (!isAtStart && hasCheckboxAtStart(listItem) && container === listItem) {
                // offset 1 = チェックボックス(input要素)の直後
                if (offset === 1 || (offset === 0 && listItem.firstChild?.nodeName === 'INPUT')) {
                    isAtStart = true;
                }
            }
            // 直接テキストがない親LI（子リストのみ）の場合、
            // Safari/WebViewでは先頭判定が外れやすいので補正する。
            if (!isAtStart && container === listItem && !hasDirectTextContent(listItem)) {
                const childNodes = Array.from(listItem.childNodes || []);
                const nestedListIndex = childNodes.findIndex(
                    child => child && child.nodeType === Node.ELEMENT_NODE &&
                        (child.tagName === 'UL' || child.tagName === 'OL')
                );
                if (offset <= 0 || (nestedListIndex >= 0 && offset <= nestedListIndex)) {
                    isAtStart = true;
                }
            }

            if (isAtStart) {
                const firstTextNode = textNodes.length > 0 ? textNodes[0] : null;

                // リストアイテムの先頭
                const parentList = listItem.parentElement;
                const grandParentItem = parentList ? parentList.parentElement : null;

                const isEmpty = !hasDirectTextContent(listItem) && !listItemHasDirectObject(listItem);

                if (isEmpty && hasNestedListChild(listItem) && !isBelowNestedList(listItem, container)) {
                    if (convertEmptyNestedListItemToIndentWrapper(listItem, selection)) {
                        notifyChangeImmediate();
                        return true;
                    }
                }

                if (grandParentItem && grandParentItem.tagName === 'LI') {
                    // ネストされたリスト
                    listManager.outdentListItem(listItem, firstTextNode, offset);
                    notifyChange();
                    return true;
                } else {
                    // トップレベルでのみチェックボックスを解除
                    if (hasCheckbox(listItem)) {
                        const checkbox = getCheckboxInListItemDirectContent(listItem);
                        if (checkbox) {
                            checkbox.remove();
                        }

                        // チェックボックス専用の先頭プレースホルダーを除去
                        const firstDirectTextNode = getFirstDirectTextNode(listItem) || domUtils.getFirstTextNode(listItem);
                        if (firstDirectTextNode && firstDirectTextNode.nodeType === Node.TEXT_NODE) {
                            const text = firstDirectTextNode.textContent || '';
                            const normalized = text.replace(/^[ \u00A0\u200B\u2060]/, '');
                            if (normalized === '') {
                                firstDirectTextNode.remove();
                            } else if (normalized !== text) {
                                firstDirectTextNode.textContent = normalized;
                            }
                        }
                    }

                    // トップレベルのリスト - 段落に変換
                    const { content, firstBlock: p, lastBlock } = unwrapListItemContent(listItem);

                    if (listItem.previousElementSibling || listItem.nextElementSibling) {
                        // リストに他のアイテムがある場合、リストを分割して段落を挿入
                        // 後続のアイテムがある場合、新しいリストを作成
                        if (listItem.nextElementSibling) {
                            const newList = document.createElement(parentList.tagName);
                            let nextItem = listItem.nextElementSibling;
                            while (nextItem) {
                                const itemToMove = nextItem;
                                nextItem = nextItem.nextElementSibling;
                                newList.appendChild(itemToMove);
                            }
                            // 段落を現在のリストの直後に挿入
                            parentList.parentElement.insertBefore(content, parentList.nextSibling);
                            // 新しいリストを段落の直後に挿入
                            parentList.parentElement.insertBefore(newList, lastBlock.nextSibling);
                        } else {
                            // 後続のアイテムがない場合、段落をリストの直後に挿入
                            parentList.parentElement.insertBefore(content, parentList.nextSibling);
                        }

                        // 現在のアイテムを削除
                        listItem.remove();

                        // リストが空になった場合は削除
                        if (parentList.children.length === 0) {
                            parentList.remove();
                        }
                    } else {
                        // リストに1つしかアイテムがない場合、リスト全体を段落に置き換え
                        parentList.replaceWith(content);
                    }

                    // カーソル位置とフォーカスを復元
                    // DOMが更新されるまで待つためにrequestAnimationFrameを使用
                    deferCaretPlacement(() => {
                        // エディタにフォーカスを確保
                        editor.focus();

                        const newRange = document.createRange();
                        if (isEditorEffectivelyEmpty()) {
                            // Keep empty-state caret at editor origin so it aligns with placeholder text.
                            while (editor.firstChild) {
                                editor.removeChild(editor.firstChild);
                            }
                            newRange.setStart(editor, 0);
                        } else {
                            // The first text of a table is its edge.
                            const firstNode = domUtils.getFirstTextNode(p.querySelector('th, td') || p);
                            const firstImage = p.querySelector('img');
                            if (firstImage && (!firstNode ||
                                (firstImage.compareDocumentPosition(firstNode) & Node.DOCUMENT_POSITION_FOLLOWING))) {
                                newRange.setStart(p, 0);
                            } else if (firstNode) {
                                newRange.setStart(firstNode, 0);
                            } else {
                                newRange.setStart(p, 0);
                            }
                        }
                        newRange.collapse(true);
                        selection.removeAllRanges();
                        selection.addRange(newRange);
                    });
                }

                notifyChange();
                return true;
            }
        }

        // 引用ブロックの先頭かチェック
        const blockquote = domUtils.getParentElement(container, 'BLOCKQUOTE');
        if (blockquote && range.collapsed) {
            // blockquote直下の<p>要素のみ対象（引用内のリスト・テーブル・Callout内は各ハンドラに委譲）
            let currentP = domUtils.getParentElement(container, 'P');
            if (currentP && currentP.parentElement !== blockquote) {
                currentP = null;
            }

            // <p>要素の真の先頭（先行テキスト・<br>・画像等がない位置）にカーソルがあるかチェック
            let isAtParagraphStart = false;
            if (currentP) {
                try {
                    const beforeRange = document.createRange();
                    beforeRange.selectNodeContents(currentP);
                    beforeRange.setEnd(range.startContainer, range.startOffset);
                    const beforeText = (beforeRange.toString() || '').replace(/[\u200B\u2060\uFEFF]/g, '');
                    if (beforeText === '') {
                        const beforeFrag = beforeRange.cloneContents ? beforeRange.cloneContents() : null;
                        const hasBeforeAtoms = !!(beforeFrag && beforeFrag.querySelector &&
                            beforeFrag.querySelector('br, img, hr, table, pre, ul, ol, input, [data-mdw-math], [data-mdw-footnote-ref]'));
                        isAtParagraphStart = !hasBeforeAtoms;
                    }
                } catch (_e) {
                    const pTextNodes = domUtils.getTextNodes(currentP);
                    if (pTextNodes.length > 0) {
                        isAtParagraphStart = container === pTextNodes[0] && offset === 0;
                    } else if (container === currentP && offset === 0) {
                        isAtParagraphStart = true;
                    }
                }
            }

            const quoteChildren = Array.from(blockquote.children || []).filter(
                child => !domUtils._isExcludedQuoteChrome?.(child)
            );
            const currentChildIndex = currentP ? quoteChildren.indexOf(currentP) : -1;

            if (isAtParagraphStart && currentP && currentChildIndex !== -1) {
                // 直前に隣接する別のblockquoteがある場合は、先頭段落で上のblockquoteと結合
                if (currentChildIndex === 0 && domUtils.getAdjacentBlockquote?.(blockquote, false)) {
                    const firstNode = (domUtils.getEditableTextNodes
                        ? domUtils.getEditableTextNodes(currentP)[0]
                        : domUtils.getFirstTextNode(currentP)) || null;
                    domUtils.mergeAdjacentBlockquotes(blockquote, selection);
                    deferCaretPlacement(() => {
                        editor.focus();
                        const newRange = document.createRange();
                        if (firstNode && editor.contains(firstNode)) {
                            newRange.setStart(firstNode, 0);
                        } else {
                            newRange.setStart(currentP, 0);
                        }
                        newRange.collapse(true);
                        selection.removeAllRanges();
                        selection.addRange(newRange);
                        stateManager.saveStateDebounced?.();
                    });
                    notifyChange();
                    return true;
                }

                // 2番目以降の非空段落の先頭でのBackspaceは、引用を勝手に分割せず引用内で前段落と結合・空行詰めを行う
                if (currentChildIndex > 0 && !isEffectivelyEmptyBlock(currentP)) {
                    const prevInQuote = quoteChildren[currentChildIndex - 1];
                    if (prevInQuote && (prevInQuote.tagName === 'P' || prevInQuote.tagName === 'DIV') &&
                        isEffectivelyEmptyBlock(prevInQuote)) {
                        const firstNode = (domUtils.getEditableTextNodes
                            ? domUtils.getEditableTextNodes(currentP)[0]
                            : domUtils.getFirstTextNode(currentP)) || null;
                        prevInQuote.remove();
                        deferCaretPlacement(() => {
                            editor.focus();
                            const newRange = document.createRange();
                            if (firstNode && editor.contains(firstNode)) {
                                newRange.setStart(firstNode, 0);
                            } else {
                                newRange.setStart(currentP, 0);
                            }
                            newRange.collapse(true);
                            selection.removeAllRanges();
                            selection.addRange(newRange);
                            stateManager.saveStateDebounced?.();
                        });
                        notifyChange();
                        return true;
                    }

                    if (prevInQuote && prevInQuote.tagName === 'P') {
                        // 前の段落末尾のプレースホルダ<br>を除去して現在の段落を同じ引用内で連結する
                        const prevBrs = Array.from(prevInQuote.querySelectorAll('br'));
                        const trailingBr = prevBrs[prevBrs.length - 1];
                        if (trailingBr && !trailingBr.nextSibling &&
                            trailingBr.getAttribute('data-mdw-soft-break') !== 'true') {
                            trailingBr.remove();
                        }
                        const editableTexts = domUtils.getEditableTextNodes
                            ? domUtils.getEditableTextNodes(prevInQuote)
                            : domUtils.getTextNodes(prevInQuote);
                        const lastText = editableTexts[editableTexts.length - 1];
                        const isObjectAtEnd = Array.from(prevInQuote.querySelectorAll('img, [contenteditable="false"]'))
                            .some(object => !lastText || object.compareDocumentPosition(lastText) & Node.DOCUMENT_POSITION_PRECEDING);
                        const firstJoined = currentP.firstChild;
                        const joinTarget = lastText && !isObjectAtEnd
                            ? { node: lastText, offset: (lastText.textContent || '').length }
                            : firstJoined?.nodeType === Node.TEXT_NODE ? { node: firstJoined, offset: 0 }
                                : { node: prevInQuote, offset: prevInQuote.childNodes.length };
                        while (currentP.firstChild) {
                            prevInQuote.appendChild(currentP.firstChild);
                        }
                        currentP.remove();
                        deferCaretPlacement(() => {
                            editor.focus();
                            const newRange = document.createRange();
                            if (joinTarget && editor.contains(joinTarget.node)) {
                                newRange.setStart(joinTarget.node, joinTarget.offset);
                            } else {
                                newRange.setStart(prevInQuote, prevInQuote.childNodes.length);
                            }
                            newRange.collapse(true);
                            selection.removeAllRanges();
                            selection.addRange(newRange);
                            stateManager.saveStateDebounced?.();
                        });
                        notifyChange();
                        return true;
                    }
                }

                // 現在の行（<br>複数行段落の場合は先頭1行のみ）を引用から抜け出す
                const newP = document.createElement('p');
                const directBr = Array.from(currentP.childNodes).find(
                    child => child.nodeType === Node.ELEMENT_NODE && child.tagName === 'BR'
                );
                const hasFollowingLineInSameP = !!(directBr && (
                    directBr.nextSibling !== null && !(
                        directBr.nextSibling.nodeType === Node.TEXT_NODE &&
                        !directBr.nextSibling.nextSibling &&
                        (directBr.nextSibling.textContent || '') === ''
                    )
                ));

                if (hasFollowingLineInSameP) {
                    while (currentP.firstChild && currentP.firstChild !== directBr) {
                        newP.appendChild(currentP.firstChild);
                    }
                    directBr.remove();
                    if (!Array.from(newP.childNodes).some(node => isRenderableEditorNode(node))) {
                        newP.innerHTML = '';
                        newP.appendChild(document.createElement('br'));
                    }
                    if (!Array.from(currentP.childNodes).some(node => isRenderableEditorNode(node)) &&
                        !currentP.querySelector('br')) {
                        currentP.appendChild(document.createElement('br'));
                    }
                    if (currentChildIndex === 0) {
                        blockquote.parentElement.insertBefore(newP, blockquote);
                    } else {
                        const rest = document.createElement('blockquote');
                        rest.append(...quoteChildren.slice(currentChildIndex));
                        blockquote.after(newP, rest);
                    }
                } else {
                    while (currentP.firstChild) {
                        newP.appendChild(currentP.firstChild);
                    }
                    if (!Array.from(newP.childNodes).some(node => isRenderableEditorNode(node)) &&
                        !newP.querySelector('br')) {
                        newP.appendChild(document.createElement('br'));
                    }

                    if (currentChildIndex === 0) {
                        if (quoteChildren.length === 1) {
                            blockquote.replaceWith(newP);
                        } else {
                            blockquote.parentElement.insertBefore(newP, blockquote);
                            currentP.remove();
                        }
                    } else {
                        // blockquote直下の全後続要素（リスト・コードブロック・テーブル等も含む）を順序どおり移動
                        const afterChildren = quoteChildren.slice(currentChildIndex + 1);
                        currentP.remove();
                        blockquote.parentElement.insertBefore(newP, blockquote.nextSibling);
                        if (afterChildren.length > 0) {
                            const newBlockquote = document.createElement('blockquote');
                            afterChildren.forEach(child => {
                                newBlockquote.appendChild(child);
                            });
                            newP.parentElement.insertBefore(newBlockquote, newP.nextSibling);
                        }
                    }
                }

                // カーソル位置を復元
                deferCaretPlacement(() => {
                    editor.focus();
                    const newRange = document.createRange();
                    const firstNode = (domUtils.getEditableTextNodes
                        ? domUtils.getEditableTextNodes(newP)[0]
                        : domUtils.getFirstTextNode(newP)) || null;
                    if (firstNode) {
                        newRange.setStart(firstNode, 0);
                    } else {
                        newRange.setStart(newP, 0);
                    }
                    newRange.collapse(true);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    stateManager.saveStateDebounced?.();
                });

                notifyChange();
                return true;
            }
        }

        // テキスト行の行頭でBackspaceされた際、直前リストの末尾にある空LIのみを削除し、
        // 現在行の先頭にカーソルを保持する。
        const currentBlockForTrailingEmptyListDelete = getCurrentBlock(container);
        if (currentBlockForTrailingEmptyListDelete && range.collapsed) {
            const isSupportedCurrentBlock =
                currentBlockForTrailingEmptyListDelete.tagName !== 'LI' &&
                currentBlockForTrailingEmptyListDelete.tagName !== 'PRE';
            if (isSupportedCurrentBlock) {
                let isAtBlockStart = isRangeAtBlockStart(range, currentBlockForTrailingEmptyListDelete);
                if (!isAtBlockStart) {
                    const blockTextNodes = domUtils.getTextNodes(currentBlockForTrailingEmptyListDelete);
                    if (blockTextNodes.length > 0) {
                        isAtBlockStart = container === blockTextNodes[0] && offset === 0;
                    } else if (container === currentBlockForTrailingEmptyListDelete && offset === 0) {
                        isAtBlockStart = true;
                    }
                }

                if (isAtBlockStart) {
                    const prev = currentBlockForTrailingEmptyListDelete.previousElementSibling;
                    if (prev && (prev.tagName === 'UL' || prev.tagName === 'OL')) {
                        const listItems = Array.from(prev.children || []).filter(
                            child => child && child.tagName === 'LI'
                        );
                        const trailingListItem = listItems.length > 0
                            ? listItems[listItems.length - 1]
                            : null;
                        const isTrailingEmptyListItem = !!(
                            trailingListItem &&
                            !hasDirectTextContent(trailingListItem) &&
                            !listItemHasDirectObject(trailingListItem) &&
                            !getNestedListContainerForListItem(trailingListItem)
                        );

                        if (isTrailingEmptyListItem) {
                            const keepNodes = Array.from(trailingListItem.childNodes || []).filter(
                                child => child &&
                                    child.nodeType === Node.ELEMENT_NODE &&
                                    child.tagName === 'INPUT' &&
                                    child.type === 'checkbox'
                            );

                            while (trailingListItem.firstChild) {
                                trailingListItem.removeChild(trailingListItem.firstChild);
                            }
                            keepNodes.forEach(node => trailingListItem.appendChild(node));

                            while (currentBlockForTrailingEmptyListDelete.firstChild) {
                                trailingListItem.appendChild(currentBlockForTrailingEmptyListDelete.firstChild);
                            }
                            currentBlockForTrailingEmptyListDelete.remove();

                            if (hasCheckboxAtStart(trailingListItem)) {
                                ensureCheckboxLeadingSpace(trailingListItem);
                            }

                            const newRange = document.createRange();
                            const isCheckboxTarget = hasCheckboxAtStart(trailingListItem);
                            let firstNode = isCheckboxTarget
                                ? getFirstDirectTextNodeAfterCheckbox(trailingListItem)
                                : getFirstDirectTextNode(trailingListItem);
                            if (!firstNode) {
                                firstNode = domUtils.getFirstTextNode(trailingListItem);
                            }
                            if (!firstNode) {
                                const anchor = document.createTextNode('');
                                trailingListItem.appendChild(anchor);
                                firstNode = anchor;
                            }

                            if (firstNode.nodeType === Node.TEXT_NODE) {
                                const startOffset = isCheckboxTarget ? getCheckboxTextMinOffset(trailingListItem) : 0;
                                newRange.setStart(firstNode, startOffset);
                            } else {
                                newRange.setStart(firstNode, 0);
                            }
                            newRange.collapse(true);
                            selection.removeAllRanges();
                            selection.addRange(newRange);

                            updateListItemClasses();
                            notifyChange();
                            return true;
                        }
                    }
                }
            }
        }

        // テキスト行の行頭でBackspaceされた際、直前の空行(P/DIV)のみを削除し、
        // 現在行の先頭にカーソルを保持する。
        const currentBlockForEmptyLineDelete = getCurrentBlock(container);
        if (currentBlockForEmptyLineDelete && range.collapsed) {
            const isSupportedCurrentBlock =
                currentBlockForEmptyLineDelete.tagName !== 'LI' &&
                currentBlockForEmptyLineDelete.tagName !== 'PRE';
            if (isSupportedCurrentBlock) {
                let isAtBlockStart = isRangeAtBlockStart(range, currentBlockForEmptyLineDelete);
                if (!isAtBlockStart) {
                    const blockTextNodes = domUtils.getTextNodes(currentBlockForEmptyLineDelete);
                    if (blockTextNodes.length > 0) {
                        isAtBlockStart = container === blockTextNodes[0] && offset === 0;
                    } else if (container === currentBlockForEmptyLineDelete && offset === 0) {
                        isAtBlockStart = true;
                    }
                }

                if (isAtBlockStart) {
                    const prev = currentBlockForEmptyLineDelete.previousElementSibling;
                    const isEmptyLineBlock = prev &&
                        (prev.tagName === 'P' || prev.tagName === 'DIV') &&
                        isEffectivelyEmptyBlock(prev);
                    if (isEmptyLineBlock) {
                        prev.remove();

                        const newRange = document.createRange();
                        const firstNode = domUtils.getFirstTextNode(currentBlockForEmptyLineDelete);
                        if (firstNode) {
                            newRange.setStart(firstNode, 0);
                        } else {
                            newRange.setStart(currentBlockForEmptyLineDelete, 0);
                        }
                        newRange.collapse(true);
                        selection.removeAllRanges();
                        selection.addRange(newRange);

                        notifyChange();
                        return true;
                    }
                }
            }
        }

        const currentBlockForHrSelection = getCurrentBlock(container);
        if (currentBlockForHrSelection && range.collapsed) {
            const isRemovableEmptyLineBlock =
                currentBlockForHrSelection.parentElement === editor &&
                /^(P|DIV|H[1-6])$/.test(currentBlockForHrSelection.tagName) &&
                isEffectivelyEmptyBlock(currentBlockForHrSelection);
            if (isRemovableEmptyLineBlock) {
                const prev = currentBlockForHrSelection.previousElementSibling;
                if (prev && prev.tagName === 'HR') {
                    currentBlockForHrSelection.remove();

                    const hrRange = document.createRange();
                    hrRange.selectNode(prev);
                    selection.removeAllRanges();
                    selection.addRange(hrRange);

                    notifyChange();
                    return true;
                }
            }
        }

        let currentBlockForQuoteMerge = getCurrentBlock(container);
        if (range.collapsed) {
            const editingRoot = domUtils.getEditingRoot(container);
            if (!currentBlockForQuoteMerge && container === editingRoot) {
                const direct = editingRoot.childNodes[range.startOffset];
                if (direct?.nodeType === Node.ELEMENT_NODE && domUtils.isBlockElement(direct)) {
                    currentBlockForQuoteMerge = direct;
                }
            }
            const isRemovableEmptyLineBlock = !!(
                currentBlockForQuoteMerge &&
                (currentBlockForQuoteMerge.parentElement === editingRoot ||
                    currentBlockForQuoteMerge.parentElement?.tagName === 'LI') &&
                /^(P|DIV)$/.test(currentBlockForQuoteMerge.tagName) &&
                isEffectivelyEmptyBlock(currentBlockForQuoteMerge)
            );
            if (isRemovableEmptyLineBlock) {
                const prevQuote = domUtils.getAdjacentBlockquote?.(currentBlockForQuoteMerge, false);
                if (prevQuote) {
                    const nextEl = domUtils.getAdjacentElementSibling?.(currentBlockForQuoteMerge, true);
                    const nextQuote = nextEl?.tagName === 'BLOCKQUOTE' ? nextEl : null;
                    const target = domUtils.getBlockquoteEndCaretTarget?.(prevQuote);
                    currentBlockForQuoteMerge.remove();
                    if (nextQuote) {
                        domUtils.mergeAdjacentBlockquotes?.(prevQuote, selection);
                    }
                    if (target && editor.contains(target.node)) {
                        placeCollapsedCaret(selection, target.node, target.offset);
                    }
                    notifyChange();
                    stateManager.saveStateDebounced?.();
                    return true;
                }
            }
        }

        // コードブロック内かチェック（PRE境界にカーソルがあるケースも含む）
        let startCodeBlock = domUtils.getParentElement(range.startContainer, 'CODE');
        let endCodeBlock = domUtils.getParentElement(range.endContainer, 'CODE');
        let codeBlock = null;
        let preBlock = null;
        if (startCodeBlock && startCodeBlock === endCodeBlock) {
            codeBlock = startCodeBlock;
            preBlock = domUtils.getParentElement(codeBlock, 'PRE');
        } else {
            const startPre = domUtils.getParentElement(range.startContainer, 'PRE');
            const endPre = domUtils.getParentElement(range.endContainer, 'PRE');
            const resolvedPre = startPre && (!endPre || startPre === endPre) ? startPre : endPre;
            if (resolvedPre) {
                const codeCandidate = resolvedPre.querySelector('code');
                if (codeCandidate) {
                    codeBlock = codeCandidate;
                    preBlock = resolvedPre;
                } else if (resolvedPre.hasAttribute('data-mdw-front-matter') && range.collapsed) {
                    deleteCodeBlock(resolvedPre, selection);
                    notifyChange();
                    stateManager.saveStateDebounced();
                    return true;
                }
            }
        }

        if (preBlock && codeBlock && range.collapsed) {
            const codeText = cursorManager.getCodeBlockText(codeBlock);
            const normalizedCodeText = codeText.replace(/[\u200B\u2060\uFEFF]/g, '');
            const isEmptyCodeBlock = normalizedCodeText.trim() === '';

            // 空のコードブロックはBackspace/Ctrl+Hでブロックごと削除
            // This is a programmatic DOM removal, so Chromium emits no input
            // event to capture the post-delete state. Queue it explicitly so
            // an immediate Undo can restore the code block.
            if (isEmptyCodeBlock) {
                deleteCodeBlock(preBlock, selection);
                notifyChange();
                stateManager.saveStateDebounced();
                return true;
            }

            const cursorOffset = getCodeBlockCursorOffset(codeBlock, range);

            if (cursorOffset !== null) {
                const { safeOffset, lineStart, lineEnd } =
                    getLineInfoAtOffset(codeText, cursorOffset);
                const lineText = codeText.slice(lineStart, lineEnd);
                const deleteIndex = safeOffset - lineStart - 1;
                const canDeleteChar =
                    safeOffset === lineEnd &&
                    deleteIndex >= 0 &&
                    deleteIndex < lineText.length;

                if (canDeleteChar) {
                    const nextLineText = lineText.slice(0, deleteIndex) + lineText.slice(deleteIndex + 1);
                    const lineBecomesWhitespaceOnly =
                        nextLineText.replace(/[\u200B\u2060]/g, '').trim() === '';
                    if (lineBecomesWhitespaceOnly) {
                        let newText = codeText.slice(0, safeOffset - 1) + codeText.slice(safeOffset);
                        if (!newText.endsWith('\n')) {
                            newText += '\n';
                        }
                        newText = newText === '' ? '\n' : newText;
                        codeBlock.textContent = newText;

                        const targetOffset = Math.min(Math.max(safeOffset - 1, 0), newText.length);
                        cursorManager.setCodeBlockCursorOffset(codeBlock, selection, targetOffset);

                        if (codeBlock.className.match(/language-\w+/)) {
                            deferCaretPlacement(() => {
                                codeBlockManager.highlightSingleCodeBlock(codeBlock);
                            });
                        }

                        notifyChange();
                        return true;
                    }
                }
            }

            if (cursorOffset !== null && cursorOffset === 0) {
                if (preBlock.hasAttribute('data-mdw-front-matter')) {
                    // Non-empty front matter sits at document start; do not
                    // unwrap multiline YAML/TOML into a single collapsed paragraph.
                    return true;
                }
                // コードブロックの先頭 - 段落に変換
                const p = document.createElement('p');
                // Its lines stay lines.
                codeText.replace(/\n$/, '').split('\n').forEach((line, index) => {
                    if (index > 0) p.appendChild(document.createElement('br'));
                    if (line) p.appendChild(document.createTextNode(line));
                });
                preBlock.replaceWith(p);

                const newRange = document.createRange();
                const firstNode = domUtils.getFirstTextNode(p);
                if (firstNode) {
                    newRange.setStart(firstNode, 0);
                } else {
                    newRange.setStart(p, 0);
                }
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);

                notifyChange();
                return true;
            }
        }

        // Backspace実行前にカーソルがあるリストアイテムを記録
        let listItemBeforeDelete = listItem;

        // サブリスト付きのリストアイテムで、最後の1文字を削除するケースを記録
        // ブラウザが空のリストアイテムを消してしまう場合に備える
        let restoreInfo = null;
        if (listItem && range.collapsed) {
            const sublists = Array.from(listItem.children).filter(
                child => child.tagName === 'UL' || child.tagName === 'OL'
            );

            if (sublists.length > 0 && !isBelowNestedList(listItem, container)) {
                const directTextNodes = [];
                const walker = document.createTreeWalker(listItem, NodeFilter.SHOW_TEXT, null);
                let node;
                while (node = walker.nextNode()) {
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
                        directTextNodes.push(node);
                    }
                }

                if (directTextNodes.length > 0 && directTextNodes.includes(container)) {
                    let totalDirectLength = 0;
                    let cursorOffsetInDirect = null;

                    directTextNodes.forEach(textNode => {
                        if (cursorOffsetInDirect === null && textNode === container) {
                            cursorOffsetInDirect = totalDirectLength + offset;
                        }
                        totalDirectLength += textNode.textContent.length;
                    });

                    if (cursorOffsetInDirect !== null && cursorOffsetInDirect > 0) {
                        const directText = directTextNodes.map(node => node.textContent || '').join('');
                        const remainingText =
                            directText.slice(0, cursorOffsetInDirect - 1) + directText.slice(cursorOffsetInDirect);
                        const isLastVisibleCharDeleted =
                            remainingText.replace(/[\u200B\u2060]/g, '').trim() === '';

                        if (isLastVisibleCharDeleted) {
                            restoreInfo = {
                                listItem,
                                parentList: listItem.parentElement,
                                nextSibling: listItem.nextElementSibling,
                                sourceIndent: listItem.getAttribute('data-mdw-source-indent'),
                                sublists: cloneNestedListSnapshots(sublists)
                            };
                        }
                    }
                }
            }
        }

        if (tableManager.keepBlockAbove() ||
            joinTextIntoCodeBlock(selection, range, 'backward') ||
            joinLineBlocks(selection, range, 'backward')) return true;

        // 通常のBackspace
        const deletedText = range.collapsed && container.nodeType === Node.TEXT_NODE ? container : null;
        const deletedParent = deletedText?.parentNode;
        const deletedPrevious = deletedText?.previousSibling;
        const deletedTextLength = deletedText ? deletedText.textContent.length : 0;
        execEditorCommand('delete', null);

        // Deleting the space right after an image makes Chromium put the caret behind
        // the whole following text. Return it to where the character was removed.
        // Chromium may have replaced the Text node, so find it by its position.
        const deletedRange = deletedText && selection.rangeCount ? selection.getRangeAt(0) : null;
        if (deletedRange?.collapsed && deletedRange.startContainer === deletedParent) {
            const text = deletedParent.childNodes[deletedRange.startOffset - 1];
            if (text?.nodeType === Node.TEXT_NODE && text.previousSibling === deletedPrevious) {
                const removedLength = deletedTextLength - text.textContent.length;
                placeCollapsedCaret(selection, text, Math.max(0, offset - removedLength));
            }
        }

        // Backspace後に空のリストアイテムをクリーンアップ
        deferCaretPlacement(() => {
            const selection = window.getSelection();
            const currentRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
            let cursorContainer = currentRange ? currentRange.startContainer : null;

            let shouldRestoreCursorToEmptyItem = false;
            let emptyListItemForCursor = null;
            let cursorTextNode = null;

            if (restoreInfo && restoreListStructureAfterDelete([restoreInfo])) {
                listItemBeforeDelete = restoreInfo.listItem || listItemBeforeDelete;
                cursorContainer = listItemBeforeDelete;
            }

            // Only the items at the caret can have changed. Line breaks and empty
            // items elsewhere belong to the document.
            const changedListItems = new Set();
            [listItemBeforeDelete, cursorContainer].forEach((node) => {
                let item = node?.isConnected ? (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('li') : null;
                for (; item && editor.contains(item); item = item.parentElement?.closest('li')) {
                    changedListItems.add(item);
                }
            });

            const hasMeaningfulInlineSibling = (node) => {
                if (!node) return false;
                if (node.nodeType === Node.TEXT_NODE) {
                    const text = (node.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '');
                    return text.trim() !== '';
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
                if (raw.replace(/[\u200B\u2060\uFEFF]/g, '') === '') return false;
                return hasMeaningfulInlineSibling(textNode.previousSibling) &&
                    hasMeaningfulInlineSibling(textNode.nextSibling);
            };

            changedListItems.forEach(li => {
                const isCheckboxListItem = hasCheckboxAtStart(li);
                const isListLast = /^(?:UL|OL)$/.test(li.lastElementChild?.tagName);
                const hasContent = hasDirectTextContent(li) || listItemHasDirectObject(li) ||
                    (li.lastElementChild && !isListLast && isBelowNestedList(li, li.lastElementChild));
                // まず、空白のみのテキストノードとBRタグを削除
                const childNodesToRemove = [];
                for (let child of li.childNodes) {
                    if (child.nodeType === Node.TEXT_NODE && child.textContent.trim() === '') {
                        if (shouldPreserveWhitespaceSeparator(child)) {
                            continue;
                        }
                        childNodesToRemove.push(child);
                    } else if (!isCheckboxListItem && !hasContent && child.nodeType === Node.ELEMENT_NODE && child.tagName === 'BR') {
                        childNodesToRemove.push(child);
                    }
                }
                childNodesToRemove.forEach(node => node.remove());

                if (isCheckboxListItem) {
                    ensureCheckboxLeadingSpace(li);
                }

                // 直接のテキストコンテンツがあるかチェック（サブリストを除く）

                // 直接のテキストコンテンツがなく、サブリストのみの場合
                if (!hasContent) {
                    const sublists = Array.from(li.children).filter(
                        child => child.tagName === 'UL' || child.tagName === 'OL'
                    );

                    if (sublists.length > 0) {
                        const parentList = li.parentElement;
                        if (parentList && (parentList.tagName === 'UL' || parentList.tagName === 'OL')) {
                            // このリストアイテムがBackspace実行前のリストアイテムと同じ場合、
                            // またはカーソルがこのリストアイテム内にある場合
                            // カーソルをこの空のリストアイテムに保持する必要がある
                            const cursorInThisItem = cursorContainer && li.contains(cursorContainer);
                            let cursorInDirectContent = false;
                            if (cursorInThisItem) {
                                let current = cursorContainer.nodeType === 3 ? cursorContainer.parentElement : cursorContainer;
                                let inSublist = false;
                                while (current && current !== li) {
                                    if (current.tagName === 'UL' || current.tagName === 'OL') {
                                        inSublist = true;
                                        break;
                                    }
                                    current = current.parentElement;
                                }
                                cursorInDirectContent = !inSublist;
                            }
                            const isPreservedEmpty = li.getAttribute('data-preserve-empty') === 'true';
                            const isIndentWrapper = li.getAttribute('data-mdw-indent-wrapper') === 'true';
                            if (isIndentWrapper) {
                                li.removeAttribute('data-preserve-empty');
                                Array.from(li.childNodes || []).forEach(child => {
                                    if (child.nodeType === Node.ELEMENT_NODE &&
                                        (child.tagName === 'UL' || child.tagName === 'OL')) {
                                        return;
                                    }
                                    child.remove();
                                });
                                li.classList.add('nested-list-only');
                                return;
                            }
                            const shouldPreserveEmptyItem =
                                li === listItemBeforeDelete || cursorInThisItem || isPreservedEmpty;

                            if (shouldPreserveEmptyItem) {
                                if (!shouldRestoreCursorToEmptyItem && (cursorInDirectContent || li === listItemBeforeDelete)) {
                                    shouldRestoreCursorToEmptyItem = true;
                                    emptyListItemForCursor = li;
                                }

                                let emptyTextNode = null;
                                const existingNbspNode = Array.from(li.childNodes).find(
                                    child => child.nodeType === Node.TEXT_NODE &&
                                        (child.textContent || '').includes('\u00A0')
                                );
                                if (existingNbspNode) {
                                    emptyTextNode = existingNbspNode;
                                } else {
                                    emptyTextNode = document.createTextNode('\u00A0');
                                    li.insertBefore(emptyTextNode, sublists[0]);
                                }

                                if (emptyListItemForCursor === li) {
                                    cursorTextNode = emptyTextNode;
                                }

                                // VSCode側でこの空のリストアイテムを保持するためのマーカーを追加
                                li.setAttribute('data-preserve-empty', 'true');
                            } else {
                                // 他の空のリストアイテムは従来通りの処理
                                // サブリストの子要素を親リストに移動
                                sublists.forEach(sublist => {
                                    const items = Array.from(sublist.children);
                                    items.forEach(item => {
                                        parentList.insertBefore(item, li.nextSibling);
                                    });
                                    sublist.remove();
                                });
                                // 空になったリストアイテムを削除
                                li.remove();
                            }
                        }
                    }
                }
            });

            // カーソルを空のリストアイテムに戻す
            if (shouldRestoreCursorToEmptyItem && emptyListItemForCursor && cursorTextNode && selection) {
                try {
                    placeCollapsedCaret(selection, cursorTextNode, 0);
                } catch (e) {
                    console.error('Failed to restore cursor:', e);
                }
            }

            // Re-evaluate list markers and source-indent wrappers after DOM adjustments.
            normalizeListRenderingAfterStructureChange();
        });

        notifyChange();
        return true;
    }

    function handleBackspaceKeydown(e, context) {
        const { selection, range } = context;
        // Backspace (Ctrl+H) または Delete
        const key = e.key.toLowerCase();
        const isCtrlH = isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && key === 'h';
        const isCtrlD = isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && key === 'd';
        const isBackwardDelete = e.key === 'Backspace' || isCtrlH;
        const isForwardDelete = e.key === 'Delete';
        const labelTarget = range && range.startContainer
            ? (range.startContainer.nodeType === Node.ELEMENT_NODE
                ? range.startContainer
                : range.startContainer.parentElement)
            : null;
        const editingLabel = labelTarget && labelTarget.closest
            ? labelTarget.closest('.code-block-language.editing')
            : null;
        if (editingLabel) {
            if (isCtrlH) {
                e.preventDefault();
                e.stopPropagation();
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const selRange = selection.getRangeAt(0);
                    if (selRange.collapsed && selRange.startContainer.nodeType === Node.TEXT_NODE) {
                        const offset = selRange.startOffset;
                        if (offset > 0) {
                            selRange.setStart(selRange.startContainer, offset - 1);
                            selRange.setEnd(selRange.startContainer, offset);
                            selection.removeAllRanges();
                            selection.addRange(selRange);
                        }
                    }
                }
                execEditorCommand('delete', null);
                return true;
            }
            return false;
        }
        if ((isBackwardDelete || isForwardDelete || isCtrlD) && !e.metaKey && !e.altKey && (!e.ctrlKey || isCtrlH || isCtrlD)) {
            if (isCtrlD) {
                if (range && range.collapsed && handleBlockquoteForwardDelete(selection, range)) {
                    e.preventDefault();
                    e.stopPropagation();
                    return true;
                }
                return false;
            }
            if (tableManager.hasActiveTableSelection() && tableManager.handleBackspaceKeydown(e)) {
                return true;
            }
            if ((!e.ctrlKey || isCtrlH) && handleInlineCodeDelete(selection, range,
                isBackwardDelete ? 'backward' : 'forward')) {
                e.preventDefault();
                e.stopPropagation();
                return true;
            }
            if (tableManager.handleBackspaceKeydown(e)) {
                return true;
            }
            // 水平線が選択されている場合は削除
            const selectedHR = isHRSelected();
            if (selectedHR) {
                e.preventDefault();
                stateManager.saveState();
                deleteSelectedHR(selectedHR, e.key === 'Backspace' ? 'backward' : 'forward');
                notifyChange();
                return true;
            }

            // チェックボックス位置でのBackspace/Ctrl+H/Delete → リストアイテム全体を削除
            const checkboxForBS = isCursorOnCheckbox();
            if (checkboxForBS) {
                e.preventDefault();
                stateManager.saveState();
                const checkboxListItem = checkboxForBS.parentElement;
                if (isBackwardDelete && replaceCheckboxListItemWithEmptyLineInTableCell(checkboxListItem)) {
                    return true;
                }
                deleteCheckboxListItem(checkboxListItem);
                return true;
            }

            if (isMac && e.ctrlKey && e.key === 'h') {
                e.preventDefault();
            }

            const independentDeleteDirection = isBackwardDelete
                ? 'backward'
                : (isForwardDelete ? 'forward' : null);
            if (isBackwardDelete && handleBackspaceRemoveBlankLineBeforeNestedList(selection, range)) {
                e.preventDefault();
                e.stopPropagation();
                return true;
            }
            if (independentDeleteDirection &&
                handleEmptyNestedListItemDelete(selection, range)) {
                e.preventDefault();
                e.stopPropagation();
                return true;
            }
            if (independentDeleteDirection &&
                handleIndependentListItemDirectDelete(selection, range, independentDeleteDirection)) {
                e.preventDefault();
                e.stopPropagation();
                return true;
            }

            if (!range.collapsed) {
                if (isRangeCoveringEntireEditor(range)) {
                    stateManager.saveState();
                    e.preventDefault();
                    e.stopPropagation();
                    clearEditorContentAndPlaceCaret(selection);
                    pendingDeletionState.pendingDeleteListItem = null;
                    pendingDeletionState.pendingStrikeCleanup = false;
                    notifyChangeImmediate();
                    return true;
                }
                if (typeof handleFrontMatterRangeDelete === 'function' &&
                    handleFrontMatterRangeDelete(selection, range)) {
                    e.preventDefault();
                    e.stopPropagation();
                    return true;
                }
                if (shouldFlagStrikeCleanupForDelete(range)) {
                    pendingDeletionState.pendingStrikeCleanup = true;
                }
                const rangeDeleteListContext = captureRangeDeleteListContext(range);
                const selectedListItems = rangeDeleteListContext ? rangeDeleteListContext.selectedListItems : [];
                const directSelectedListItems = rangeDeleteListContext ? rangeDeleteListContext.directSelectedListItems : [];
                const rangeDeleteListAnchor = rangeDeleteListContext ? rangeDeleteListContext.rangeDeleteListAnchor : null;
                const listStructureRestore = captureListStructureForDelete(range);
                const startQuoteBeforeDelete = domUtils.getParentElement(range.startContainer, 'BLOCKQUOTE') ||
                    (() => {
                        const startBlock = getClosestBlockElement(range.startContainer);
                        return startBlock ? domUtils.getAdjacentBlockquote?.(startBlock, false) : null;
                    })();
                const endQuoteBeforeDelete = domUtils.getParentElement(range.endContainer, 'BLOCKQUOTE') ||
                    (() => {
                        const endBlock = getClosestBlockElement(range.endContainer);
                        return endBlock ? domUtils.getAdjacentBlockquote?.(endBlock, true) : null;
                    })();
                const shouldMergeQuotesAtDeleteSite = !!(
                    startQuoteBeforeDelete &&
                    endQuoteBeforeDelete &&
                    startQuoteBeforeDelete !== endQuoteBeforeDelete
                );
                // 選択範囲がある場合は状態を保存
                stateManager.saveState();
                e.preventDefault();
                e.stopPropagation();
                pendingDeletionState.pendingRangeDeleteListContext = null;
                pendingDeletionState.pendingForwardMergeListItem = null;
                const deleted = execEditorCommand('delete', null);
                pendingDeletionState.pendingRangeDeleteListContext = null;
                pendingDeletionState.pendingForwardMergeListItem = null;
                if (!deleted) {
                    try {
                        range.deleteContents();
                        range.collapse(true);
                        selection.removeAllRanges();
                        selection.addRange(range);
                    } catch (_e) {
                        // noop
                    }
                }
                deferCaretPlacement(() => {
                    try {
                        const didRestore = restoreListStructureAfterDelete(listStructureRestore);
                        const didPrune = pruneEmptyListItemsAfterRangeDelete(
                            selectedListItems,
                            directSelectedListItems
                        );
                        const restoredAnchorLine = restoreEmptyLineAtRangeDeleteAnchor(
                            rangeDeleteListAnchor,
                            selectedListItems
                        );
                        if (didRestore || didPrune || restoredAnchorLine) {
                            normalizeListRenderingAfterStructureChange();
                        }
                        if (shouldMergeQuotesAtDeleteSite) {
                            if (startQuoteBeforeDelete.isConnected) {
                                domUtils.mergeAdjacentBlockquotes?.(startQuoteBeforeDelete, selection);
                            } else if (endQuoteBeforeDelete.isConnected) {
                                domUtils.mergeAdjacentBlockquotes?.(endQuoteBeforeDelete, selection);
                            }
                        }
                        clearEditorIfOnlyEmptyBlockquoteShell(selection);
                    } catch (error) {
                        console.error('[delete] Post-delete normalization failed:', error);
                    } finally {
                        notifyChangeImmediate();
                    }
                });
                return true;
            }

            if (isBackwardDelete) {
                if (moveCaretToImageRightEdgeFromFollowingBlockStartForBackspace(range, selection)) {
                    e.preventDefault();
                    e.stopPropagation();
                    return true;
                }

                const imageAtRightEdge = getImageAtCaretRightEdge(range);
                if (imageAtRightEdge) {
                    e.preventDefault();
                    const activeSelection = selection || window.getSelection();
                    if (activeSelection) {
                        stateManager.saveState();
                        if (deleteImageAtCaretForCtrlK(imageAtRightEdge, activeSelection)) {
                            domUtils.ensureInlineCodeSpaces();
                            domUtils.cleanupGhostStyles();
                            tableManager.wrapTables();
                            applyImageRenderSizes();
                            hideImageResizeOverlaySafely();
                            notifyChangeImmediate();
                            return true;
                        }
                    }
                }
            }

            // Deleteキーの場合は引用境界の結合・空フロントマター削除のみ先に処理し、それ以外はデフォルト動作を許可
            if (isForwardDelete) {
                if (typeof handleEmptyFrontMatterForwardDelete === 'function' &&
                    handleEmptyFrontMatterForwardDelete(selection, range)) {
                    e.preventDefault();
                    e.stopPropagation();
                    return true;
                }
                if (handleBlockquoteForwardDelete(selection, range)) {
                    e.preventDefault();
                    e.stopPropagation();
                    return true;
                }
                return false;
            }

            e.preventDefault();
            // Backspace操作の前に状態を保存
            stateManager.saveState();
            if (shouldFlagStrikeCleanupForDelete(range)) {
                pendingDeletionState.pendingStrikeCleanup = true;
            }
            handleBackspace();
            const removedStrike = cleanupEmptyStrikeAtSelection() || cleanupEmptyStrikes();
            if (removedStrike) {
                notifyChange();
            }
            return true;
        }

        return false;
    }

    return {
        handleBackspace,
        handleBackspaceKeydown,
    };
}
