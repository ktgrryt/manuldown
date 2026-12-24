// @ts-nocheck
/**
 * Enterキー編集ハンドラモジュール
 * コードブロック・リスト・通常段落のEnterキー改行・分割処理を担当
 */
import { execEditorCommand } from './ExecCommandHelper.js';
import { createFrontMatterBlock, isAtDocumentStartLineForFrontMatter } from './FrontMatterHelper.js';

export function createEnterKeyHandler(deps) {
    const {
        IME_ENTER_CONFIRM_GRACE_MS,
        clearStrikeThroughState,
        codeBlockManager,
        convertTopLevelEmptyNestedListItemToParagraphGap,
        createCheckboxElement,
        createMathBlock,
        cursorManager,
        deferCaretPlacement,
        domUtils,
        editor,
        focusEditorAndRevealCaret,
        getCheckboxInListItemDirectContent,
        getCheckboxTextMinOffset,
        getCodeBlockCursorOffset,
        getDirectTextContent,
        getFirstDirectTextNode,
        getFirstDirectTextNodeAfterCheckbox,
        getImageAtCaretRightEdge,
        getIsComposing,
        getKeyboardEventKeyCode,
        getLastCompositionEndTs,
        getListItemFromRange,
        getOutermostStrikeElement,
        hasCheckbox,
        hasNestedListChild,
        insertParagraphAtCaret,
        isAtStrikeEnd,
        isEffectivelyEmptyBlock,
        isRangeAtCodeBlockEnd,
        isRangeAtListItemStart,
        listItemHasDirectObject,
        listManager,
        moveCaretToParagraphAfterImageRightEdgeForTextInput,
        notifyChange,
        notifyChangeImmediate,
        placeCollapsedCaret,
        placeCollapsedCaretAfter,
        stateManager,
        updateListItemClasses,
    } = deps;

    const isListNode = (node) => node.nodeName === 'UL' || node.nodeName === 'OL';
    const isBlockNode = (node) => isListNode(node) || node.nodeName === 'TABLE' || node.nodeName === 'HR' ||
        domUtils.isBlockElement(node);

    /** Whether an image, code, or the like is between the caret and the next list or the end of the item. */
    function hasObjectAfterCaret(range, listItem) {
        const rest = document.createRange();
        rest.setStart(range.startContainer, range.startOffset);
        rest.setEnd(listItem, listItem.childNodes.length);
        const nodes = Array.from(rest.cloneContents().childNodes);
        const listIndex = nodes.findIndex(isListNode);
        const objects = 'img, hr, table, pre, blockquote, .mdw-callout';
        // The first node is a part of the block that has the caret.
        return nodes.slice(0, listIndex < 0 ? nodes.length : listIndex).some((node, index) =>
            node.nodeType === Node.ELEMENT_NODE && (node.querySelector(objects) ||
                ((index > 0 || range.startContainer === listItem) && node.matches(objects))));
    }

    /**
     * The new item starts with what was left of the block that had the caret. If
     * that is nothing, the block goes, and an item that would start with a list,
     * a table, or the like gets a line of its own. Returns where the caret goes
     * if that is not at the first text.
     */
    function startNewItemWithLine(listItem, hasPartOfBlock) {
        const isEmpty = (node) => node.textContent.replace(/[\u200B\u2060\uFEFF]/g, '').trim() === '' &&
            !(node.nodeType === Node.ELEMENT_NODE && (node.matches('img, hr, input, br') || node.querySelector('img, hr, input, table')));
        const checkbox = listItem.firstChild?.nodeName === 'INPUT' ? listItem.firstChild : null;
        const getFirst = () => checkbox ? checkbox.nextSibling : listItem.firstChild;
        let first = getFirst();
        if (!first?.nextSibling) return null;
        if (hasPartOfBlock) {
            if (!isEmpty(first) || isListNode(first)) return null;
            // The caret stays in the empty text of a line that goes on.
            if (first.nodeType === Node.TEXT_NODE && !isBlockNode(first.nextSibling)) return null;
            first.remove();
            for (first = getFirst(); first?.nodeType === Node.TEXT_NODE && isEmpty(first); first = getFirst()) first.remove();
        }
        if (checkbox && first?.nodeName === 'P') {
            // The text of a task is beside its checkbox.
            listItem.setAttribute('data-mdw-loose', 'true');
            first.replaceWith(...first.childNodes);
            first = getFirst();
        }
        if (first && isBlockNode(first) && first.nodeName !== 'P') {
            const line = checkbox ? document.createTextNode('\u00A0') : document.createElement('p');
            if (!checkbox) line.append(document.createElement('br'));
            // The placeholder text of an empty item goes when there is other text in it.
            if (getDirectTextContent(listItem).trim() === '') listItem.setAttribute('data-preserve-empty', 'true');
            listItem.insertBefore(line, first);
            return { node: line, offset: 0 };
        }
        while (first?.nodeType === Node.ELEMENT_NODE && !first.matches('img, br, [contenteditable="false"]') && first.firstChild) first = first.firstChild;
        return !first || first.nodeType === Node.TEXT_NODE ? null
            : { node: first.parentNode, offset: Array.prototype.indexOf.call(first.parentNode.childNodes, first) };
    }

    function handleCodeBlockFenceEnterKeydown(e, context) {
        const { selection, range, container } = context;
        if (e.key !== 'Enter' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || getIsComposing()) {
            return false;
        }

        if (!range.collapsed) {
            return false;
        }

        const inCodeBlock = domUtils.getParentElement(container, 'CODE');
        if (inCodeBlock) {
            return false;
        }

        if (
            domUtils.getParentElement(container, 'TD') ||
            domUtils.getParentElement(container, 'TH') ||
            domUtils.getParentElement(container, 'LI')
        ) {
            return false;
        }

        const textNode = container.nodeType === 3 ? container : container.firstChild;
        if (!textNode || textNode.nodeType !== 3) {
            return false;
        }

        const textParent = textNode.parentElement;
        if (textParent && !textParent.contains(range.startContainer)) {
            return false;
        }
        if (
            textParent &&
            textParent !== editor &&
            textParent.tagName !== 'P' &&
            textParent.tagName !== 'DIV'
        ) {
            return false;
        }

        const rawText = textNode.textContent || '';
        const normalizedText = rawText.replace(/[\u200B\u2060]/g, '');
        const fenceMatch = normalizedText.match(/^\s*```\s*([A-Za-z0-9_-]+)?\s*$/);
        const isMathFence = !fenceMatch && /^\s*\$\$\s*$/.test(normalizedText);
        const frontMatterMatch = !fenceMatch && !isMathFence &&
            typeof isAtDocumentStartLineForFrontMatter === 'function' &&
            isAtDocumentStartLineForFrontMatter(editor, textNode)
            ? normalizedText.match(/^(---|\+\+\+)[ \t]*$/)
            : null;
        if (!fenceMatch && !isMathFence && !frontMatterMatch) {
            return false;
        }

        if (!frontMatterMatch && textParent && textParent !== editor) {
            const hasOtherContent = Array.from(textParent.childNodes || []).some((child) => {
                if (child === textNode) return false;
                if (child.nodeType === Node.ELEMENT_NODE && child.tagName === 'BR') return false;
                if (child.nodeType === Node.TEXT_NODE) {
                    return (child.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') !== '';
                }
                return true;
            });
            if (hasOtherContent) {
                return false;
            }
        }

        let cursorOffset = null;
        if (range.startContainer === textNode) {
            cursorOffset = range.startOffset;
        } else {
            const tempRange = document.createRange();
            tempRange.setStart(textNode, 0);
            try {
                tempRange.setEnd(range.startContainer, range.startOffset);
                cursorOffset = tempRange.toString().length;
            } catch (e) {
                return false;
            }
        }

        if (cursorOffset === null) {
            return false;
        }

        const normalizedOffset = rawText.slice(0, cursorOffset).replace(/[\u200B\u2060]/g, '').length;
        if (normalizedOffset !== normalizedText.length) {
            return false;
        }

        e.preventDefault();

        stateManager.saveState();

        let pre;
        if (frontMatterMatch) {
            const format = frontMatterMatch[1] === '+++' ? 'toml' : 'yaml';
            pre = createFrontMatterBlock(document, format);
            pre.setAttribute('data-front-matter-collapsed', 'false');
            codeBlockManager.addCodeBlockControls(pre, format);
        } else if (isMathFence) {
            pre = createMathBlock();
        } else {
            const language = (fenceMatch[1] || '').toLowerCase();
            pre = document.createElement('pre');
            const fencedCode = document.createElement('code');
            if (language) {
                fencedCode.className = `language-${language}`;
            }
            fencedCode.textContent = '\n';
            pre.appendChild(fencedCode);
            codeBlockManager.addCodeBlockControls(pre, language);
            if (codeBlockManager._isMathLanguage(language)) {
                // A "```math" fence starts with its source open, like "$$".
                codeBlockManager._setMathView(pre, 'code');
            }
        }
        const code = pre.querySelector('code');

        const parent = textNode.parentElement;
        if (parent && parent !== editor) {
            if (frontMatterMatch) {
                const afterNode = textNode.nextSibling;
                const hasTrailingContent = Array.from(parent.childNodes || []).some((child) => {
                    if (child === textNode) return false;
                    if (child === afterNode && child.nodeType === Node.ELEMENT_NODE && child.tagName === 'BR') {
                        return false;
                    }
                    if (child.nodeType === Node.TEXT_NODE) {
                        return (child.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') !== '';
                    }
                    return true;
                });
                if (hasTrailingContent) {
                    if (afterNode && afterNode.nodeType === Node.ELEMENT_NODE && afterNode.tagName === 'BR') {
                        afterNode.remove();
                    }
                    textNode.remove();
                    parent.parentNode.insertBefore(pre, parent);
                } else {
                    parent.replaceWith(pre);
                }
            } else {
                parent.replaceWith(pre);
            }
        } else {
            textNode.parentNode.replaceChild(pre, textNode);
        }

        deferCaretPlacement(() => {
            editor.focus();
            const newRange = document.createRange();
            const codeTextNode = code.firstChild;
            if (codeTextNode && codeTextNode.nodeType === 3) {
                newRange.setStart(codeTextNode, 0);
            } else {
                newRange.setStart(code, 0);
            }
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            notifyChange();
        });

        return true;
    }

    function handleCodeBlockEnterKeydown(e, context) {
        const { selection, range } = context;
        if (e.key !== 'Enter' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || getIsComposing()) {
            return false;
        }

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
                }
            }
        }
        if (!codeBlock || !preBlock) {
            return false;
        }

        const codeText = cursorManager.getCodeBlockText(codeBlock);
        const endRange = range.cloneRange();
        endRange.setStart(range.endContainer, range.endOffset);
        endRange.collapse(true);
        let startOffset = getCodeBlockCursorOffset(codeBlock, range);
        let endOffset = getCodeBlockCursorOffset(codeBlock, endRange);
        if (range.collapsed && isRangeAtCodeBlockEnd(codeBlock, range)) {
            startOffset = codeText.length;
            endOffset = codeText.length;
        } else if (startOffset === null || endOffset === null) {
            if (preBlock && (preBlock.contains(range.startContainer) || preBlock.contains(range.endContainer))) {
                startOffset = codeText.length;
                endOffset = codeText.length;
            } else {
                return false;
            }
        }

        e.preventDefault();
        stateManager.saveState();

        const visibleEndOffset = codeText.endsWith('\n')
            ? Math.max(0, codeText.length - 1)
            : codeText.length;
        let insertOffset = Math.min(startOffset, endOffset);
        let deleteEndOffset = Math.max(startOffset, endOffset);
        if (range.collapsed && insertOffset >= visibleEndOffset) {
            insertOffset = visibleEndOffset;
            deleteEndOffset = visibleEndOffset;
        }
        let newText = codeText.slice(0, insertOffset) + '\n' + codeText.slice(deleteEndOffset);
        if (newText === '') {
            newText = '\n';
        }
        const targetOffset = Math.min(insertOffset + 1, newText.length);
        if (targetOffset >= newText.length) {
            newText += '\n';
        }
        codeBlock.textContent = newText;

        cursorManager.setCodeBlockCursorOffset(codeBlock, selection, targetOffset);

        if (codeBlock.className.match(/language-\w+/)) {
            deferCaretPlacement(() => {
                codeBlockManager.highlightSingleCodeBlock(codeBlock);
                cursorManager.setCodeBlockCursorOffset(codeBlock, selection, targetOffset);
            });
        }

        notifyChangeImmediate();
        return true;
    }

    function handleListItemEnterKeydown(e, context) {
        const { selection, range, container, listItem } = context;
        // Enter in a table inside a list item belongs to the cell.
        if (domUtils.getParentElement(container, 'TD') || domUtils.getParentElement(container, 'TH')) {
            return false;
        }
        const getListDepth = (node) => {
            let depth = 0;
            let current = node;
            while (current && current !== editor) {
                depth++;
                current = current.parentElement;
            }
            return depth;
        };
        const pickDeepestListItem = (items) => {
            const filtered = items.filter(item => !!item);
            if (filtered.length === 0) return null;
            let best = filtered[0];
            for (const candidate of filtered.slice(1)) {
                if (!candidate || candidate === best) continue;
                if (best.contains(candidate)) {
                    best = candidate;
                    continue;
                }
                if (candidate.contains(best)) {
                    continue;
                }
                if (getListDepth(candidate) > getListDepth(best)) {
                    best = candidate;
                }
            }
            return best;
        };
        const startContainerListItem = domUtils.getParentElement(range.startContainer, 'LI');
        const endContainerListItem = domUtils.getParentElement(range.endContainer, 'LI');
        const rangeListItemUp = getListItemFromRange(range, 'up');
        const rangeListItemDown = getListItemFromRange(range, 'down');
        let activeListItem = pickDeepestListItem([
            startContainerListItem,
            endContainerListItem,
            rangeListItemDown,
            rangeListItemUp,
            listItem
        ]);
        if (e.key !== 'Enter' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || getIsComposing() || !activeListItem) {
            return false;
        }

        e.preventDefault();

        // Save state before any Enter operation
        stateManager.saveState();

        let activeContainer = container;
        if (!range.collapsed) {
            range.deleteContents();
            range.collapse(true);
            selection.removeAllRanges();
            selection.addRange(range);
            activeContainer = range.startContainer;
            const postDeleteListItem = domUtils.getParentElement(activeContainer, 'LI');
            if (!postDeleteListItem) {
                notifyChange();
                return true;
            }
            activeListItem = postDeleteListItem;
        }

        // Check if the list item is empty (ignore caret placeholders)
        const directTextForEnter = getDirectTextContent(activeListItem).replace(/[\u00A0\u200B\u2060]/g, '').trim();
        const isEmpty = directTextForEnter === '' && !listItemHasDirectObject(activeListItem);
        const isCheckboxItem = hasCheckbox(activeListItem);

        if (isEmpty && !isCheckboxItem) {
            // Check if this is a nested list
            const parentList = activeListItem.parentElement;
            const grandParentItem = parentList ? parentList.parentElement : null;

            if (grandParentItem && grandParentItem.tagName === 'LI') {
                // Nested list - outdent
                const textNode = activeContainer.nodeType === 3 ? activeContainer : activeContainer.firstChild;
                const offset = range.startOffset;
                listManager.outdentListItem(activeListItem, textNode, offset);
            } else {
                if (hasNestedListChild(activeListItem)) {
                    convertTopLevelEmptyNestedListItemToParagraphGap(activeListItem, selection);
                    notifyChange();
                    return true;
                }
                // Top-level list - convert to paragraph
                const p = document.createElement('p');
                const br = document.createElement('br');
                p.appendChild(br);

                if (activeListItem.previousElementSibling || activeListItem.nextElementSibling) {
                    if (activeListItem.nextElementSibling) {
                        // Split current list at the empty item so the paragraph stays between items.
                        const newList = document.createElement(parentList.tagName);
                        let nextItem = activeListItem.nextElementSibling;
                        while (nextItem) {
                            const itemToMove = nextItem;
                            nextItem = nextItem.nextElementSibling;
                            newList.appendChild(itemToMove);
                        }
                        parentList.parentElement.insertBefore(p, parentList.nextSibling);
                        parentList.parentElement.insertBefore(newList, p.nextSibling);
                    } else {
                        parentList.parentElement.insertBefore(p, parentList.nextSibling);
                    }
                    activeListItem.remove();

                    if (parentList.children.length === 0) {
                        parentList.remove();
                    }
                } else {
                    parentList.replaceWith(p);
                }

                // Set cursor in the new paragraph
                placeCollapsedCaret(selection, p, 0);
            }
        } else if (isEmpty && isCheckboxItem) {
            // 空のチェックボックスアイテムでEnter → アウトデントまたはパラグラフに変換
            const parentList = activeListItem.parentElement;
            const grandParentItem = parentList ? parentList.parentElement : null;
            const convertToParagraphFromTopLevelEmptyCheckbox = () => {
                const p = document.createElement('p');
                const br = document.createElement('br');
                p.appendChild(br);

                if (activeListItem.previousElementSibling || activeListItem.nextElementSibling) {
                    if (activeListItem.nextElementSibling) {
                        const newList = document.createElement(parentList.tagName);
                        let nextItem = activeListItem.nextElementSibling;
                        while (nextItem) {
                            const itemToMove = nextItem;
                            nextItem = nextItem.nextElementSibling;
                            newList.appendChild(itemToMove);
                        }
                        parentList.parentElement.insertBefore(p, parentList.nextSibling);
                        parentList.parentElement.insertBefore(newList, p.nextSibling);
                    } else {
                        parentList.parentElement.insertBefore(p, parentList.nextSibling);
                    }
                    activeListItem.remove();

                    if (parentList.children.length === 0) {
                        parentList.remove();
                    }
                } else {
                    parentList.replaceWith(p);
                }

                // カーソルを新しいパラグラフに設定
                placeCollapsedCaret(selection, p, 0);
                editor.focus();
                updateListItemClasses();
            };

            if (grandParentItem && grandParentItem.tagName === 'LI') {
                // ネストされたリスト → アウトデント
                const textNode = activeContainer.nodeType === 3 ? activeContainer : activeContainer.firstChild;
                const offset = range.startOffset;
                listManager.outdentListItem(activeListItem, textNode, offset);
            } else {
                // トップレベルの空チェックボックスで子リストがある場合は、
                // 空の親項目のみ削除して子項目を1段持ち上げる
                const nestedSublist = Array.from(activeListItem.children).find(
                    child => child.tagName === 'UL' || child.tagName === 'OL'
                );
                const liftedItems = nestedSublist
                    ? Array.from(nestedSublist.children).filter(child => child.tagName === 'LI')
                    : [];

                if (liftedItems.length > 0) {
                    const insertBeforeNode = activeListItem.nextSibling;
                    liftedItems.forEach(item => {
                        parentList.insertBefore(item, insertBeforeNode);
                    });
                    activeListItem.remove();

                    deferCaretPlacement(() => {
                        editor.focus();
                        const targetItem = liftedItems[0];
                        const targetIsCheckbox = hasCheckbox(targetItem);
                        let targetTextNode = targetIsCheckbox
                            ? getFirstDirectTextNodeAfterCheckbox(targetItem)
                            : domUtils.getFirstTextNode(targetItem);

                        if (!targetTextNode) {
                            const anchorNode = document.createTextNode('');
                            const firstSublist = Array.from(targetItem.children).find(
                                child => child.tagName === 'UL' || child.tagName === 'OL'
                            );
                            if (firstSublist) {
                                targetItem.insertBefore(anchorNode, firstSublist);
                            } else {
                                targetItem.appendChild(anchorNode);
                            }
                            targetTextNode = anchorNode;
                        }

                        const newRange = document.createRange();
                        const startOffset = targetIsCheckbox ? getCheckboxTextMinOffset(targetItem) : 0;
                        newRange.setStart(targetTextNode, startOffset);
                        newRange.collapse(true);
                        selection.removeAllRanges();
                        selection.addRange(newRange);
                        updateListItemClasses();
                    });
                } else {
                    // 子リストがない場合は従来どおり段落化
                    convertToParagraphFromTopLevelEmptyCheckbox();
                }
            }
        } else {
            // Non-empty list item - create a new list item
            const parentList = activeListItem.parentElement;
            const newListItem = document.createElement('li');

            // Check if cursor is at the end of the list item's direct text content
            // (excluding any nested sublists)
            let isAtEndOfDirectText = false;
            let lastDirectTextNode = null;

            // Find the last text node that is not inside a sublist
            for (let child of activeListItem.childNodes) {
                if (child.nodeType === Node.TEXT_NODE) {
                    lastDirectTextNode = child;
                } else if (child.nodeType === Node.ELEMENT_NODE &&
                    child.tagName !== 'UL' && child.tagName !== 'OL' &&
                    child.tagName !== 'INPUT') {
                    // Check for text nodes inside non-list/non-input elements
                    const textNodes = domUtils.getTextNodes(child);
                    if (textNodes.length > 0) {
                        lastDirectTextNode = textNodes[textNodes.length - 1];
                    }
                }
            }

            if (lastDirectTextNode) {
                if (activeContainer === lastDirectTextNode && range.startOffset === lastDirectTextNode.textContent.length) {
                    isAtEndOfDirectText = true;
                }

                if (!isAtEndOfDirectText && range.collapsed) {
                    if (activeContainer === activeListItem && range.startOffset >= activeListItem.childNodes.length) {
                        isAtEndOfDirectText = true;
                    } else if (parentList && activeContainer === parentList) {
                        const siblings = Array.from(parentList.childNodes || []);
                        const activeIndex = siblings.indexOf(activeListItem);
                        if (activeIndex !== -1 && range.startOffset >= activeIndex + 1) {
                            isAtEndOfDirectText = true;
                        }
                    }
                }
            } else {
                // No direct text content, treat as at end
                isAtEndOfDirectText = true;
            }

            // Lists below the caret go to the new item with everything after them. An
            // image or another object below the caret goes there like text would.
            const afterCaret = Array.from(activeListItem.childNodes).slice(activeContainer === activeListItem
                ? range.startOffset
                : Array.from(activeListItem.childNodes).findIndex(child => child.contains(activeContainer)) + 1);
            const sublistIndex = afterCaret.findIndex(isListNode);
            const isListLast = sublistIndex < 0 || afterCaret.slice(sublistIndex)
                .every(child => isListNode(child) || (child.nodeType === Node.TEXT_NODE && child.textContent.trim() === ''));
            if (isAtEndOfDirectText && (!isListLast || hasObjectAfterCaret(range, activeListItem))) {
                isAtEndOfDirectText = false;
            }

            if (isAtEndOfDirectText) {
                if (sublistIndex >= 0) {
                    const nextListItem = document.createElement('li');
                    if (isCheckboxItem) {
                        nextListItem.appendChild(createCheckboxElement());
                    }
                    nextListItem.setAttribute('data-preserve-empty', 'true');
                    const emptyTextNode = document.createTextNode('\u00A0');
                    nextListItem.appendChild(emptyTextNode);

                    nextListItem.append(...afterCaret.slice(sublistIndex));

                    if (activeListItem.nextSibling) {
                        parentList.insertBefore(nextListItem, activeListItem.nextSibling);
                    } else {
                        parentList.appendChild(nextListItem);
                    }

                    deferCaretPlacement(() => {
                        const newRange = document.createRange();
                        const startOffset = isCheckboxItem ? getCheckboxTextMinOffset(nextListItem) : 0;
                        newRange.setStart(emptyTextNode, Math.min(startOffset, emptyTextNode.textContent.length));
                        newRange.collapse(true);
                        selection.removeAllRanges();
                        selection.addRange(newRange);
                        focusEditorAndRevealCaret();
                        updateListItemClasses();
                    });
                } else {
                    // No sublist - create a single new list item
                    if (isCheckboxItem) {
                        newListItem.appendChild(createCheckboxElement());
                        newListItem.setAttribute('data-preserve-empty', 'true');
                    }
                    // Keep an empty list item measurable so caret reveal works at the viewport bottom.
                    const textNode = document.createTextNode('\u00A0');
                    newListItem.appendChild(textNode);

                    // Insert the new list item after the current item in the parent list
                    if (activeListItem.nextSibling) {
                        parentList.insertBefore(newListItem, activeListItem.nextSibling);
                    } else {
                        parentList.appendChild(newListItem);
                    }

                    // Set cursor in new list item
                    deferCaretPlacement(() => {
                        const newRange = document.createRange();
                        const startOffset = isCheckboxItem ? getCheckboxTextMinOffset(newListItem) : 0;
                        newRange.setStart(textNode, startOffset);
                        newRange.collapse(true);
                        selection.removeAllRanges();
                        selection.addRange(newRange);
                        focusEditorAndRevealCaret();

                        // Update list item classes after cursor is set
                        updateListItemClasses();
                    });
                }
            } else if (isCheckboxItem && isRangeAtListItemStart(range, activeListItem)) {
                const grandParentItem = parentList ? parentList.parentElement : null;
                if (grandParentItem && grandParentItem.tagName === 'LI') {
                    // ネストされたチェックボックス行の先頭でEnter → アウトデント
                    const textNode = activeContainer.nodeType === Node.TEXT_NODE
                        ? activeContainer
                        : getFirstDirectTextNodeAfterCheckbox(activeListItem);
                    const offset = range.startOffset;
                    listManager.outdentListItem(activeListItem, textNode, offset);
                } else {
                    // トップレベルのチェックボックス行の先頭でEnter →
                    // チェックボックスを解除して通常の段落に変換
                    const checkbox = getCheckboxInListItemDirectContent(activeListItem);
                    if (checkbox) {
                        checkbox.remove();
                    }

                    // ネストされた子リストと、最初の行より後のブロックを順序どおり退避して保持する
                    const itemContent = Array.from(activeListItem.childNodes)
                        .filter(child => child.nodeType !== Node.TEXT_NODE || child.textContent.trim() !== '' || child.nextSibling);
                    const firstBlockIndex = itemContent.findIndex(isBlockNode);
                    const nestedSublists = firstBlockIndex < 0 ? []
                        : itemContent.slice(itemContent[firstBlockIndex].tagName === 'P' && firstBlockIndex === 0 ? 1 : firstBlockIndex);
                    nestedSublists.forEach(sublist => sublist.remove());

                    // チェックボックス専用の先頭プレースホルダーを除去
                    const firstDirectTextNode = getFirstDirectTextNode(activeListItem) || domUtils.getFirstTextNode(activeListItem);
                    if (firstDirectTextNode && firstDirectTextNode.nodeType === Node.TEXT_NODE) {
                        const text = firstDirectTextNode.textContent || '';
                        const normalized = text.replace(/^[ \u00A0\u200B\u2060]/, '');
                        if (normalized === '') {
                            firstDirectTextNode.remove();
                        } else if (normalized !== text) {
                            firstDirectTextNode.textContent = normalized;
                        }
                    }

                    const p = document.createElement('p');
                    const directChildren = Array.from(activeListItem.childNodes || []);
                    if (directChildren.length === 1 && directChildren[0].nodeType === Node.ELEMENT_NODE && directChildren[0].tagName === 'P') {
                        while (directChildren[0].firstChild) {
                            p.appendChild(directChildren[0].firstChild);
                        }
                    } else {
                        while (activeListItem.firstChild) {
                            p.appendChild(activeListItem.firstChild);
                        }
                    }
                    if (!p.querySelector('img, svg, hr') && (p.innerHTML.trim() === '' || p.textContent.trim() === '')) {
                        p.innerHTML = '<br>';
                    }

                    if (activeListItem.previousElementSibling || activeListItem.nextElementSibling) {
                        let insertAfter = p;
                        if (activeListItem.nextElementSibling) {
                            const newList = document.createElement(parentList.tagName);
                            let nextItem = activeListItem.nextElementSibling;
                            while (nextItem) {
                                const itemToMove = nextItem;
                                nextItem = nextItem.nextElementSibling;
                                newList.appendChild(itemToMove);
                            }
                            parentList.parentElement.insertBefore(p, parentList.nextSibling);
                            nestedSublists.forEach(sublist => {
                                parentList.parentElement.insertBefore(sublist, insertAfter.nextSibling);
                                insertAfter = sublist;
                            });
                            parentList.parentElement.insertBefore(newList, insertAfter.nextSibling);
                        } else {
                            parentList.parentElement.insertBefore(p, parentList.nextSibling);
                            nestedSublists.forEach(sublist => {
                                parentList.parentElement.insertBefore(sublist, insertAfter.nextSibling);
                                insertAfter = sublist;
                            });
                        }
                        activeListItem.remove();
                        if (parentList.children.length === 0) {
                            parentList.remove();
                        }
                    } else {
                        const containerParent = parentList.parentElement;
                        parentList.replaceWith(p);
                        if (containerParent) {
                            let insertAfter = p;
                            nestedSublists.forEach(sublist => {
                                containerParent.insertBefore(sublist, insertAfter.nextSibling);
                                insertAfter = sublist;
                            });
                        }
                    }

                    // カーソルは変換後の段落の先頭に配置
                    deferCaretPlacement(() => {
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
                        editor.focus();
                        updateListItemClasses();
                    });
                }
            } else {
                // Cursor in middle - split the list item
                // Move content after cursor to new list item
                const splitRange = document.createRange();
                splitRange.setStart(range.startContainer, range.startOffset);
                splitRange.setEnd(activeListItem, activeListItem.childNodes.length);
                const afterContent = splitRange.extractContents();

                // For checkbox items, add a checkbox to the new item
                // and remove the checkbox from the extracted content (if it was somehow included)
                if (isCheckboxItem) {
                    newListItem.appendChild(createCheckboxElement());
                    // Remove only a top-level extracted checkbox.
                    // Deep descendants belong to nested checkbox list items and must be preserved.
                    const extractedTopLevelCheckbox = Array.from(afterContent.childNodes || []).find(node =>
                        node &&
                        node.nodeType === Node.ELEMENT_NODE &&
                        node.tagName === 'INPUT' &&
                        node.type === 'checkbox'
                    );
                    if (extractedTopLevelCheckbox) {
                        extractedTopLevelCheckbox.remove();
                    }
                }
                newListItem.appendChild(afterContent);
                const caret = startNewItemWithLine(newListItem, activeContainer !== activeListItem);

                // If new list item is empty (besides checkbox), add a text node
                const newItemTextContent = Array.from(newListItem.childNodes)
                    .filter(n => n.nodeType === Node.TEXT_NODE || (n.nodeType === Node.ELEMENT_NODE && n.tagName !== 'INPUT'))
                    .map(n => n.textContent)
                    .join('');
                if (newItemTextContent.trim() === '' && !listItemHasDirectObject(newListItem) && !hasNestedListChild(newListItem)) {
                    // Remove any non-checkbox, non-text elements
                    Array.from(newListItem.childNodes).forEach(n => {
                        if (n.nodeType === Node.TEXT_NODE || (n.nodeType === Node.ELEMENT_NODE && n.tagName !== 'INPUT')) {
                            n.remove();
                        }
                    });
                    const textNode = document.createTextNode('');
                    newListItem.appendChild(textNode);
                    if (isCheckboxItem) {
                        newListItem.setAttribute('data-preserve-empty', 'true');
                    }
                }

                // Insert after current list item
                if (activeListItem.nextSibling) {
                    parentList.insertBefore(newListItem, activeListItem.nextSibling);
                } else {
                    parentList.appendChild(newListItem);
                }

                // Set cursor at start of new list item (after checkbox if present)
                const newFirstTextNode = caret?.node || (isCheckboxItem
                    ? getFirstDirectTextNodeAfterCheckbox(newListItem)
                    : domUtils.getFirstTextNode(newListItem));
                if (newFirstTextNode) {
                    // Spaces at the start of a line are not displayed.
                    if (!caret && !isCheckboxItem && /\S/.test(newFirstTextNode.data)) {
                        newFirstTextNode.data = newFirstTextNode.data.replace(/^[ \t\n]+/, '');
                    }
                    const newRange = document.createRange();
                    const cursorOffset = caret ? caret.offset : isCheckboxItem ? getCheckboxTextMinOffset(newListItem) : 0;
                    newRange.setStart(newFirstTextNode, cursorOffset);
                    newRange.collapse(true);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                }
            }
        }

        notifyChange();
        return true;
    }

    function handlePlainEnterKeydown(e, context) {
        const { selection, range, container, listItem } = context;
        if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !listItem) {
            const keyCode = getKeyboardEventKeyCode(e);
            const isCompositionConfirmEnter = (
                e.isComposing ||
                getIsComposing() ||
                keyCode === 229 ||
                (getLastCompositionEndTs() > 0 && (Date.now() - getLastCompositionEndTs()) <= IME_ENTER_CONFIRM_GRACE_MS)
            );
            if (isCompositionConfirmEnter) {
                // IME確定時のEnterは改行/段落分割に使わない。
                // 直後の疑似Enterだけ抑止し、編集中の確定キーはネイティブに任せる。
                if (!e.isComposing && !getIsComposing() && keyCode !== 229) {
                    e.preventDefault();
                    e.stopPropagation();
                }
                return true;
            }

            // Enter at an image's right edge opens a new line right below the
            // image, where typing there would also go.
            // Beside other text, the image is part of a paragraph to split.
            if (range && range.collapsed && getImageAtCaretRightEdge(range)) {
                stateManager.saveState();
                if (moveCaretToParagraphAfterImageRightEdgeForTextInput({ newLine: true })) {
                    e.preventDefault();
                    notifyChange();
                    return true;
                }
            }

            // 見出し行頭でEnterされた場合は、空の見出しを作らず空段落を見出しの前に挿入
            if (range && range.collapsed) {
                let heading = container.nodeType === Node.ELEMENT_NODE
                    ? container
                    : container.parentElement;
                while (heading && heading !== editor && !/^H[1-6]$/.test(heading.tagName)) {
                    heading = heading.parentElement;
                }

                if (heading && heading !== editor && !isEffectivelyEmptyBlock(heading)) {
                    let isAtHeadingStart = false;
                    try {
                        const beforeRange = document.createRange();
                        beforeRange.selectNodeContents(heading);
                        beforeRange.setEnd(range.startContainer, range.startOffset);
                        const beforeText = (beforeRange.toString() || '')
                            .replace(/[\u200B\u2060\uFEFF\u00A0]/g, '')
                            .trim();
                        isAtHeadingStart = beforeText === '';
                    } catch (err) {
                        isAtHeadingStart = false;
                    }

                    if (isAtHeadingStart && heading.parentElement) {
                        e.preventDefault();
                        stateManager.saveState();

                        const p = document.createElement('p');
                        p.innerHTML = '<br>';
                        heading.parentElement.insertBefore(p, heading);

                        const newRange = document.createRange();
                        const firstHeadingTextNode = domUtils.getFirstTextNode(heading);
                        if (firstHeadingTextNode) {
                            newRange.setStart(firstHeadingTextNode, 0);
                        } else {
                            newRange.setStart(heading, 0);
                        }
                        newRange.collapse(true);
                        selection.removeAllRanges();
                        selection.addRange(newRange);

                        notifyChange();
                        return true;
                    }
                }
            }

            const isInlineCodeElement = (node) => {
                if (!node || node.nodeType !== Node.ELEMENT_NODE || node.tagName !== 'CODE') {
                    return false;
                }
                return !domUtils.getParentElement(node, 'PRE');
            };
            const isBoundaryOnlyTextNode = (node) => {
                if (!node || node.nodeType !== Node.TEXT_NODE) {
                    return false;
                }
                return (node.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '') === '';
            };
            const getInlineCodeAtOutsideLeftBoundary = (targetRange) => {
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
                if (isBoundaryOnlyTextNode(candidate) && isInlineCodeElement(candidate.nextSibling)) {
                    return candidate.nextSibling;
                }
                return null;
            };
            const inlineCodeAtOutsideLeft = getInlineCodeAtOutsideLeftBoundary(range);
            if (inlineCodeAtOutsideLeft) {
                e.preventDefault();
                stateManager.saveState();
                insertParagraphAtCaret();

                const afterSelection = window.getSelection();
                if (afterSelection && afterSelection.rangeCount > 0) {
                    const afterRange = afterSelection.getRangeAt(0);
                    const insideCode = domUtils.getParentElement(afterRange.startContainer, 'CODE');
                    const insidePre = insideCode ? domUtils.getParentElement(insideCode, 'PRE') : null;
                    if (insideCode && !insidePre) {
                        cursorManager._placeCursorBeforeInlineCodeElement(insideCode, afterSelection);
                    } else {
                        const outsideLeftCode = getInlineCodeAtOutsideLeftBoundary(afterRange);
                        if (outsideLeftCode) {
                            cursorManager._placeCursorBeforeInlineCodeElement(outsideLeftCode, afterSelection);
                        }
                    }
                }
                notifyChange();
                return true;
            }

            const strikeElement = getOutermostStrikeElement(container);
            if (strikeElement && isAtStrikeEnd(range, strikeElement)) {
                e.preventDefault();
                stateManager.saveState();

                placeCollapsedCaretAfter(selection, strikeElement);

                insertParagraphAtCaret();
                clearStrikeThroughState();
                notifyChange();
                return true;
            }

            // Save state before Enter operation
            stateManager.saveState();
        }
        return false;
    }

    return {
        handleCodeBlockFenceEnterKeydown,
        handleCodeBlockEnterKeydown,
        handleListItemEnterKeydown,
        handlePlainEnterKeydown,
    };
}
