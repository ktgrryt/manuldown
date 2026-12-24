// @ts-nocheck
/**
 * リンクポップオーバー・候補サジェスト・アンリンク制御モジュール
 */
import {
    getWorkspaceLinkSuggestionQuery,
    linkInputLooksLikeNativeAbsolutePath,
    linkInputRequiresWorkspaceResolution,
    normalizeWorkspaceLinkLabel,
    sanitizeInsertedLinkHref,
} from './WorkspaceLinkSecurity.js';
import { assignStableHeadingIds, getMarkdownHeadingLinkSuggestions } from './MarkdownHeadingSlug.js';
import { isUsableCaretRect } from './CaretScroll.js';
import { execEditorCommand } from './ExecCommandHelper.js';

export function createLinkPopoverController(deps) {
    const {
        compositionUpdateGate,
        discardPendingWorkspaceLinkInsertion,
        editor,
        focusEditorWithoutScroll,
        getActiveCompositionElement,
        getClosestAnchor,
        getEditorLoadFailed,
        getIsComposing,
        getIsUpdating,
        getLocalUpdateRevision,
        getNodeElement,
        hasExplicitScheme,
        insertSelectedWorkspaceLink,
        isEditorRange,
        isImeInteractionKeydown,
        isMac,
        measureCaretRangeRect,
        nextWorkspaceLinkSuggestionRequestSeq,
        notifyChange,
        placeCollapsedCaret,
        placeCollapsedCaretAfter,
        recordCtrlNavHandled,
        rememberWorkspaceLinkInsertion,
        revealCaretAfterKeyboardNavigation,
        sanitizeLinkHref,
        searchManager,
        selectionCanBecomeWorkspaceLink,
        settingsState,
        shouldSuppressKeydownNav,
        stateManager,
        vscode,
    } = deps;

    // リンクポップオーバー
    let linkPopover = null;
    let currentLink = null;
    let linkInputUndoStack = [];
    let linkInputRedoStack = [];
    let linkInputSavedValue = '';
    let linkInputBaselineValue = '';
    let linkInputDebounceTimer = null;
    let linkInputIsComposing = false;
    let linkHistorySelection = null;
    let linkCreationRange = null;
    let linkCreationRevision = null;
    let activeLinkPopoverRequestId = null;
    let activeLinkPopoverRequestKind = null;
    let activeLinkPopoverRequestInput = '';
    let linkSuggestionDebounceTimer = null;
    let activeLinkSuggestionRequestId = null;
    let activeLinkSuggestionQuery = '';
    let linkSuggestionSessionId = null;
    let linkSuggestions = [];
    let activeLinkSuggestionIndex = -1;
    let selectedLinkSuggestion = null;
    function createLinkPopover() {
        const popover = document.createElement('div');
        popover.className = 'link-popover';
        popover.innerHTML = `
            <div class="link-popover-controls">
                <input type="text" class="link-popover-input" role="combobox" aria-label="Link URL, heading, or workspace file path" aria-autocomplete="list" aria-controls="link-workspace-suggestions" aria-expanded="false" autocomplete="off" spellcheck="false" placeholder="URL, heading, or workspace file path">
                <button class="link-popover-btn danger" data-action="unlink">Unlink</button>
                <button class="link-popover-btn primary" data-action="apply">Apply</button>
                <button class="link-popover-btn primary" data-action="open" aria-describedby="link-open-message">Open</button>
            </div>
            <div id="link-open-message" class="link-popover-open-status" role="status" hidden></div>
            <div id="link-workspace-suggestions" class="link-popover-suggestions" role="listbox" aria-label="Headings and workspace files" hidden></div>
        `;
        const input = popover.querySelector('.link-popover-input');
        input.addEventListener('input', () => {
            input.removeAttribute('aria-invalid');
            input.removeAttribute('title');
            selectedLinkSuggestion = null;
            if (linkInputDebounceTimer === null) {
                // 入力開始時にスナップショットを保存
                linkInputUndoStack.push(linkInputSavedValue);
                linkInputRedoStack = [];
            }
            clearTimeout(linkInputDebounceTimer);
            linkInputDebounceTimer = setTimeout(() => {
                linkInputSavedValue = input.value;
                linkInputDebounceTimer = null;
            }, 500);
            scheduleWorkspaceLinkSuggestions(input.value);
            syncLinkPopoverOpenButtonState(input.value);
            // Mirror each safe draft into the editor model immediately. This
            // makes the backing TextDocument dirty even when the next action
            // is clicking the workbench tab close button outside the Webview.
            if (currentLink) {
                if (linkPopoverInputNeedsHostResolution(input.value)) {
                    // Search terms and workspace paths must never become href
                    // drafts before the host validates a selected candidate.
                    restoreLinkHrefToBaseline();
                } else {
                    syncLinkDraftToEditor();
                }
            }
        });
        input.addEventListener('compositionstart', () => {
            linkInputIsComposing = true;
            clearWorkspaceLinkSuggestions({ cancelHost: true });
        });
        input.addEventListener('compositionend', () => {
            linkInputIsComposing = false;
            setTimeout(() => scheduleWorkspaceLinkSuggestions(input.value), 0);
        });
        input.addEventListener('keydown', (event) => {
            if (isLinkInputImeInteraction(event, input)) return;
            if (!areLinkSuggestionsVisible()) return;
            const key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
            const isMacCtrlVertical = isMac && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
                (key === 'n' || key === 'p');
            if ((!event.ctrlKey && !event.metaKey && !event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) ||
                isMacCtrlVertical) {
                const direction = (event.key === 'ArrowDown' || (isMacCtrlVertical && key === 'n')) ? 'down' : 'up';
                event.preventDefault();
                event.stopPropagation();
                if (isMacCtrlVertical && shouldSuppressKeydownNav(direction)) return;
                moveActiveLinkSuggestion(direction === 'down' ? 1 : -1);
                if (isMacCtrlVertical) recordCtrlNavHandled(direction, false);
            } else if (event.key === 'Enter' && !event.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                chooseActiveLinkSuggestion();
            } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                clearWorkspaceLinkSuggestions({ cancelHost: true });
            }
        });
        const suggestionList = popover.querySelector('.link-popover-suggestions');
        suggestionList.addEventListener('mousedown', (event) => {
            if (event.target.closest('.link-popover-suggestion')) {
                event.preventDefault();
            }
        });
        suggestionList.addEventListener('click', (event) => {
            const option = event.target.closest('.link-popover-suggestion');
            if (!option) return;
            const index = Number(option.dataset.index);
            if (Number.isInteger(index)) {
                chooseLinkSuggestion(index);
            }
        });
        suggestionList.addEventListener('mousemove', (event) => {
            const option = event.target.closest('.link-popover-suggestion');
            if (!option) return;
            const index = Number(option.dataset.index);
            if (Number.isInteger(index) && index !== activeLinkSuggestionIndex) {
                setActiveLinkSuggestion(index);
            }
        });
        document.body.appendChild(popover);
        return popover;
    }

    function isStoredCurrentLinkHref(value) {
        const normalized = String(value || '').trim();
        return !!(
            currentLink &&
            normalized &&
            normalized === linkInputBaselineValue &&
            normalized === (currentLink.getAttribute('href') ?? currentLink.getAttribute('data-mdw-preserved-href') ?? '')
        );
    }

    function isLinkInputImeInteraction(event, input) {
        return !!(
            linkInputIsComposing ||
            isImeInteractionKeydown(event) ||
            (input && getActiveCompositionElement() === input)
        );
    }

    function linkPopoverInputNeedsHostResolution(value) {
        const normalized = String(value || '').trim();
        if (
            selectedLinkSuggestion &&
            normalized === selectedLinkSuggestion.path
        ) {
            return true;
        }
        if (normalized.startsWith('#')) {
            return false;
        }
        if (linkInputLooksLikeNativeAbsolutePath(value)) {
            return !isStoredCurrentLinkHref(value);
        }
        if (getWorkspaceLinkSuggestionQuery(value) !== null) {
            return !isStoredCurrentLinkHref(value);
        }
        if (linkInputRequiresWorkspaceResolution(value)) {
            return !isStoredCurrentLinkHref(value);
        }
        return false;
    }

    function linkPopoverInputAwaitsWorkspaceSuggestion(value) {
        const normalized = String(value || '').trim();
        if (
            selectedLinkSuggestion &&
            normalized === selectedLinkSuggestion.path
        ) {
            return false;
        }
        if (normalized.startsWith('#')) {
            return false;
        }
        return getWorkspaceLinkSuggestionQuery(value) !== null &&
            !isStoredCurrentLinkHref(value);
    }

    function areLinkSuggestionsVisible() {
        if (!linkPopover) return false;
        const list = linkPopover.querySelector('.link-popover-suggestions');
        return !!list && !list.hidden && linkSuggestions.length > 0;
    }

    function hideLinkSuggestionList() {
        if (!linkPopover) return;
        const input = linkPopover.querySelector('.link-popover-input');
        const list = linkPopover.querySelector('.link-popover-suggestions');
        if (list) {
            list.hidden = true;
            list.replaceChildren();
        }
        if (input) {
            input.setAttribute('aria-expanded', 'false');
            input.removeAttribute('aria-activedescendant');
        }
        linkSuggestions = [];
        activeLinkSuggestionIndex = -1;
        if (linkPopover.style.display !== 'none') {
            repositionLinkPopoverWithinViewport();
        }
    }

    function clearWorkspaceLinkSuggestions(options = {}) {
        const cancelHost = options.cancelHost !== false;
        const preserveSelected = options.preserveSelected === true;
        clearTimeout(linkSuggestionDebounceTimer);
        linkSuggestionDebounceTimer = null;
        const requestIds = new Set([
            activeLinkSuggestionRequestId,
            linkSuggestionSessionId,
        ].filter(Boolean));
        if (cancelHost) {
            for (const requestId of requestIds) {
                vscode.postMessage({
                    type: 'cancelWorkspaceLinkSuggestions',
                    requestId
                });
            }
        }
        activeLinkSuggestionRequestId = null;
        activeLinkSuggestionQuery = '';
        linkSuggestionSessionId = null;
        if (!preserveSelected) {
            selectedLinkSuggestion = null;
        }
        hideLinkSuggestionList();
    }

    function scheduleWorkspaceLinkSuggestions(value) {
        clearWorkspaceLinkSuggestions({ cancelHost: true });
        if (
            linkInputIsComposing ||
            getIsComposing() ||
            compositionUpdateGate.composing
        ) return false;
        renderLinkSuggestions(getCurrentDocumentHeadingSuggestions(value));
        const query = getWorkspaceLinkSuggestionQuery(value);
        if (query === null || query.startsWith('#')) return linkSuggestions.length > 0;
        linkSuggestionDebounceTimer = setTimeout(() => {
            linkSuggestionDebounceTimer = null;
            if (
                !linkPopover ||
                linkPopover.style.display === 'none' ||
                activeLinkPopoverRequestId !== null
            ) {
                return;
            }
            const input = linkPopover.querySelector('.link-popover-input');
            if (!input || input.value !== query) return;
            const requestId = `workspace-link-suggest-${Date.now()}-${nextWorkspaceLinkSuggestionRequestSeq()}`;
            activeLinkSuggestionRequestId = requestId;
            activeLinkSuggestionQuery = query;
            vscode.postMessage({
                type: 'requestWorkspaceLinkSuggestions',
                requestId,
                query
            });
        }, 150);
        return true;
    }

    function getCurrentDocumentHeadingSuggestions(query) {
        return getMarkdownHeadingLinkSuggestions(
            editor.querySelectorAll('h1, h2, h3, h4, h5, h6'),
            query,
            query && !query.startsWith('#') ? 10 : 20
        ).map((item) => ({ ...item, query }));
    }

    function setActiveLinkSuggestion(index) {
        if (!linkPopover || linkSuggestions.length === 0) return false;
        const normalizedIndex = (
            (index % linkSuggestions.length) + linkSuggestions.length
        ) % linkSuggestions.length;
        activeLinkSuggestionIndex = normalizedIndex;
        const input = linkPopover.querySelector('.link-popover-input');
        const options = linkPopover.querySelectorAll('.link-popover-suggestion');
        options.forEach((option, optionIndex) => {
            const active = optionIndex === normalizedIndex;
            option.classList.toggle('active', active);
            option.setAttribute('aria-selected', active ? 'true' : 'false');
            if (active) {
                input?.setAttribute('aria-activedescendant', option.id);
                option.scrollIntoView({ block: 'nearest' });
            }
        });
        return true;
    }

    function moveActiveLinkSuggestion(delta) {
        const startIndex = activeLinkSuggestionIndex >= 0
            ? activeLinkSuggestionIndex
            : (delta > 0 ? -1 : 0);
        return setActiveLinkSuggestion(startIndex + delta);
    }

    function chooseLinkSuggestion(index) {
        if (!linkPopover) return false;
        const suggestion = linkSuggestions[index];
        const input = linkPopover.querySelector('.link-popover-input');
        if (!suggestion || !input) return false;

        clearTimeout(linkInputDebounceTimer);
        linkInputDebounceTimer = null;
        linkInputUndoStack.push(input.value);
        linkInputRedoStack = [];
        input.value = suggestion.path;
        linkInputSavedValue = suggestion.path;
        selectedLinkSuggestion = suggestion;
        linkSuggestionSessionId = suggestion.searchRequestId;
        input.removeAttribute('aria-invalid');
        input.removeAttribute('title');
        hideLinkSuggestionList();
        syncLinkPopoverOpenButtonState(input.value);
        if (currentLink) {
            restoreLinkHrefToBaseline();
        }
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        return true;
    }

    function chooseActiveLinkSuggestion() {
        return chooseLinkSuggestion(activeLinkSuggestionIndex);
    }

    const receiveWorkspaceLinkSuggestions = (message) => {
        const requestId = typeof message.requestId === 'string' ? message.requestId : '';
        const query = typeof message.query === 'string' ? message.query : '';
        if (
            !requestId ||
            requestId !== activeLinkSuggestionRequestId ||
            query !== activeLinkSuggestionQuery ||
            !linkPopover ||
            linkPopover.style.display === 'none'
        ) {
            return false;
        }
        const input = linkPopover.querySelector('.link-popover-input');
        if (!input || input.value !== query) {
            return false;
        }

        activeLinkSuggestionRequestId = null;
        activeLinkSuggestionQuery = '';
        const rawItems = Array.isArray(message.items) ? message.items.slice(0, 20) : [];
        const fileItems = rawItems.flatMap((item) => {
            const candidateId = typeof item?.candidateId === 'string'
                ? item.candidateId
                : '';
            const path = sanitizeInsertedLinkHref(item?.path, 'workspace');
            if (!/^candidate-\d{1,2}$/.test(candidateId) || !path) {
                return [];
            }
            return [{
                kind: 'workspace',
                candidateId,
                label: normalizeWorkspaceLinkLabel(item?.label),
                path,
                query,
                searchRequestId: requestId,
            }];
        });
        linkSuggestionSessionId = fileItems.length ? requestId : null;
        if (fileItems.length === 0) {
            vscode.postMessage({
                type: 'cancelWorkspaceLinkSuggestions',
                requestId
            });
        }
        renderLinkSuggestions([
            ...getCurrentDocumentHeadingSuggestions(query),
            ...fileItems
        ].slice(0, 20));
        return true;
    };

    function renderLinkSuggestions(items) {
        if (!linkPopover) return;
        if (items.length === 0) {
            hideLinkSuggestionList();
            return;
        }
        linkSuggestions = items;
        const input = linkPopover.querySelector('.link-popover-input');
        const list = linkPopover.querySelector('.link-popover-suggestions');
        list.replaceChildren();
        items.forEach((item, index) => {
            const option = document.createElement('button');
            option.type = 'button';
            option.id = `link-suggestion-${index}`;
            option.className = 'link-popover-suggestion';
            option.dataset.index = String(index);
            option.setAttribute('role', 'option');
            option.setAttribute('aria-selected', 'false');
            const label = document.createElement('span');
            label.className = 'link-popover-suggestion-label';
            label.textContent = item.label;
            const pathText = document.createElement('span');
            pathText.className = 'link-popover-suggestion-path';
            pathText.textContent = item.kind === 'heading'
                ? `This document · #${item.headingId}`
                : item.path;
            option.append(label, pathText);
            list.appendChild(option);
        });
        list.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        setActiveLinkSuggestion(0);
        setTimeout(() => repositionLinkPopoverWithinViewport(), 0);
    }

    function getLinkPopoverAnchorRect() {
        if (currentLink && typeof currentLink.getBoundingClientRect === 'function') {
            const rect = currentLink.getBoundingClientRect();
            if (isUsableCaretRect(rect)) return rect;
        }
        if (linkCreationRange) {
            const rect = measureCaretRangeRect(linkCreationRange);
            // Empty text nodes can report a zero rectangle at the page
            // origin. Never let that hide the input behind the toolbar.
            if (rect && ['left', 'right', 'top', 'bottom'].every(
                (edge) => Number.isFinite(rect[edge])
            ) && (rect.top !== 0 || rect.bottom !== 0)) {
                return rect;
            }
        }

        const element = getNodeElement(linkCreationRange?.startContainer) || editor;
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        const left = rect.left + (parseFloat(style.paddingLeft) || 0);
        const top = rect.top + (parseFloat(style.paddingTop) || 0);
        return {
            left,
            right: left,
            top,
            bottom: top + (parseFloat(style.lineHeight) || 20)
        };
    }

    function repositionLinkPopoverWithinViewport() {
        if (!linkPopover || linkPopover.style.display === 'none') return;
        const margin = 8;
        const anchorRect = getLinkPopoverAnchorRect();
        const popoverRect = linkPopover.getBoundingClientRect();
        const editorRect = editor.getBoundingClientRect();
        const minTop = Math.max(margin, editorRect.top + margin);
        const maxTop = Math.max(minTop, window.innerHeight - popoverRect.height - margin);
        let top = anchorRect.bottom + 4;
        if (top > maxTop) {
            top = anchorRect.top - popoverRect.height - 4;
        }
        const maxLeft = Math.max(margin, window.innerWidth - popoverRect.width - margin);
        linkPopover.style.left = `${window.scrollX + Math.max(margin, Math.min(anchorRect.left, maxLeft))}px`;
        linkPopover.style.top = `${window.scrollY + Math.max(minTop, Math.min(top, maxTop))}px`;
    }

    function getLinkPopoverOpenMessage(url) {
        if (!url) return '';
        const safeUrl = sanitizeLinkHref(url);
        if (!safeUrl) return 'This link cannot be opened.';
        if (/^file:/i.test(safeUrl) && !settingsState.allowFileLinks) {
            return 'Opening file:// links is disabled. Enable ManulDown › Security: Allow File Links in User Settings to open them.';
        }
        return isOpenableLinkUrl(url) ? '' : 'This link cannot be opened.';
    }

    const refreshLinkOpenState = () => {
        if (linkPopover && linkPopover.style.display !== 'none') {
            syncLinkPopoverOpenButtonState(linkPopover.querySelector('.link-popover-input')?.value || '');
        }
    };

    function syncLinkPopoverOpenButtonState(urlValue) {
        if (!linkPopover) return;
        const input = linkPopover.querySelector('.link-popover-input');
        const openButton = linkPopover.querySelector('[data-action="open"]');
        const applyButton = linkPopover.querySelector('[data-action="apply"]');
        const unlinkButton = linkPopover.querySelector('[data-action="unlink"]');
        const normalized = String(urlValue || '').trim();
        const canOpen = isOpenableLinkUrl(normalized);
        const needsHostResolution = linkPopoverInputNeedsHostResolution(urlValue);
        const awaitsWorkspaceSuggestion =
            linkPopoverInputAwaitsWorkspaceSuggestion(urlValue);
        const isCreation = !!linkCreationRange && !currentLink;
        const isBusy = activeLinkPopoverRequestId !== null;
        const openMessage = !isCreation && !needsHostResolution && !awaitsWorkspaceSuggestion && !canOpen
            ? getLinkPopoverOpenMessage(normalized)
            : '';
        if (input) {
            input.disabled = isBusy;
        }
        if (openButton) {
            openButton.hidden = isCreation;
            openButton.textContent = needsHostResolution ? 'Apply' : 'Open';
            openButton.disabled = isBusy || awaitsWorkspaceSuggestion || (
                needsHostResolution
                    ? !normalized || String(urlValue || '').length > 4096
                    : !canOpen
            );
            openButton.setAttribute('aria-disabled', !openButton.disabled ? 'false' : 'true');
            openButton.title = openMessage;
        }
        if (applyButton) {
            applyButton.hidden = !isCreation;
            applyButton.disabled = isBusy || awaitsWorkspaceSuggestion ||
                !normalized || normalized.length > 4096;
            applyButton.setAttribute('aria-disabled', !applyButton.disabled ? 'false' : 'true');
        }
        if (unlinkButton) {
            unlinkButton.hidden = isCreation;
        }
        const status = linkPopover.querySelector('.link-popover-open-status');
        if (status) {
            status.hidden = !openMessage;
            status.textContent = openMessage;
        }
    }

    function showLinkPopover(link) {
        if (!linkPopover) {
            linkPopover = createLinkPopover();
        }
        cancelActiveLinkPopoverRequest();
        clearWorkspaceLinkSuggestions({ cancelHost: true });

        // Finish any preceding editor input before starting a separate link
        // transaction. A no-op commit is deduplicated by StateManager.
        stateManager.commitStateAfterChange();
        currentLink = link;
        linkCreationRange = null;
        linkCreationRevision = null;
        try {
            const selection = window.getSelection();
            const selectedRange = selection && selection.rangeCount === 1
                ? selection.getRangeAt(0)
                : null;
            const linkRange = selectedRange && link.contains(selectedRange.commonAncestorContainer)
                ? selectedRange
                : document.createRange();
            if (linkRange !== selectedRange) {
                linkRange.selectNodeContents(link);
                linkRange.collapse(true);
            }
            linkHistorySelection = stateManager.saveRange(linkRange);
        } catch (_error) {
            linkHistorySelection = null;
        }
        const input = linkPopover.querySelector('.link-popover-input');
        linkInputIsComposing = false;
        input.value = link.getAttribute('href') ?? link.getAttribute('data-mdw-preserved-href') ?? '';
        input.removeAttribute('aria-invalid');
        input.removeAttribute('title');
        linkInputUndoStack = [];
        linkInputRedoStack = [];
        linkInputSavedValue = input.value;
        linkInputBaselineValue = input.value;
        clearTimeout(linkInputDebounceTimer);
        linkInputDebounceTimer = null;
        syncLinkPopoverOpenButtonState(input.value);

        linkPopover.style.display = 'flex';
        repositionLinkPopoverWithinViewport();

        // 入力フィールドにフォーカス
        setTimeout(() => input.select(), 0);
    }

    function showNewLinkPopover(range) {
        if (!range || !selectionCanBecomeWorkspaceLink(range)) {
            return false;
        }
        if (!linkPopover) {
            linkPopover = createLinkPopover();
        }
        if (
            linkPopover.style.display !== 'none' &&
            linkCreationRange &&
            !currentLink &&
            document.activeElement === linkPopover.querySelector('.link-popover-input')
        ) {
            linkPopover.querySelector('.link-popover-input').select();
            return true;
        }

        cancelActiveLinkPopoverRequest();
        clearWorkspaceLinkSuggestions({ cancelHost: true });
        stateManager.commitStateAfterChange();
        currentLink = null;
        linkCreationRange = range.cloneRange();
        linkCreationRevision = getLocalUpdateRevision();
        linkHistorySelection = stateManager.saveRange(range);

        const input = linkPopover.querySelector('.link-popover-input');
        linkInputIsComposing = false;
        input.value = '';
        input.removeAttribute('aria-invalid');
        input.removeAttribute('title');
        linkInputUndoStack = [];
        linkInputRedoStack = [];
        linkInputSavedValue = '';
        linkInputBaselineValue = '';
        clearTimeout(linkInputDebounceTimer);
        linkInputDebounceTimer = null;
        syncLinkPopoverOpenButtonState('');

        linkPopover.style.display = 'flex';
        scheduleWorkspaceLinkSuggestions('');
        repositionLinkPopoverWithinViewport();
        setTimeout(() => input.focus(), 0);
        return true;
    }

    const openInlineLinkPopover = (range, existingLink = null) => {
        if (existingLink) {
            showLinkPopover(existingLink);
            return true;
        }
        return showNewLinkPopover(range);
    };

    function isOpenableLinkUrl(url) {
        const safeUrl = sanitizeLinkHref(url);
        if (!safeUrl) return false;
        if (/^file:/i.test(safeUrl)) {
            return settingsState.allowFileLinks;
        }
        return /^(?:https?:\/\/|mailto:)/i.test(safeUrl) || !hasExplicitScheme(safeUrl);
    }

    function getLinkPopoverTarget() {
        if (currentLink && currentLink.isConnected && editor.contains(currentLink)) {
            const range = document.createRange();
            range.selectNodeContents(currentLink);
            return { range, existingLink: currentLink };
        }
        if (
            linkCreationRange &&
            linkCreationRevision === getLocalUpdateRevision() &&
            isEditorRange(linkCreationRange) &&
            selectionCanBecomeWorkspaceLink(linkCreationRange)
        ) {
            return { range: linkCreationRange.cloneRange(), existingLink: null };
        }
        return null;
    }

    function markLinkPopoverInputInvalid(message) {
        if (!linkPopover) return;
        const input = linkPopover.querySelector('.link-popover-input');
        if (!input) return;
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('title', message);
        input.focus();
        input.select();
    }

    function cancelActiveLinkPopoverRequest() {
        const requestId = activeLinkPopoverRequestId;
        if (!requestId) return false;
        activeLinkPopoverRequestId = null;
        activeLinkPopoverRequestKind = null;
        activeLinkPopoverRequestInput = '';
        discardPendingWorkspaceLinkInsertion(requestId);
        vscode.postMessage({
            type: 'cancelWorkspaceLinkRequest',
            requestId
        });
        if (linkPopover) {
            syncLinkPopoverOpenButtonState(
                linkPopover.querySelector('.link-popover-input')?.value || ''
            );
        }
        return true;
    }

    function beginLinkPopoverRequest(type, inputValue = '', suggestion = null) {
        if (
            (type !== 'input' && type !== 'suggestion') ||
            !linkPopover ||
            linkPopover.style.display === 'none' ||
            activeLinkPopoverRequestId !== null
        ) {
            return false;
        }
        const target = getLinkPopoverTarget();
        if (!target) {
            markLinkPopoverInputInvalid('The original link selection is no longer available.');
            return false;
        }
        if (type === 'suggestion') {
            hideLinkSuggestionList();
            clearTimeout(linkSuggestionDebounceTimer);
            linkSuggestionDebounceTimer = null;
        } else {
            clearWorkspaceLinkSuggestions({ cancelHost: true });
        }
        const requestId = rememberWorkspaceLinkInsertion(
            target.range,
            target.existingLink,
            { preferMoveSelection: true }
        );
        activeLinkPopoverRequestId = requestId;
        activeLinkPopoverRequestKind = type;
        activeLinkPopoverRequestInput = String(inputValue || '');
        const input = linkPopover.querySelector('.link-popover-input');
        if (input) {
            input.removeAttribute('aria-invalid');
            input.removeAttribute('title');
        }
        syncLinkPopoverOpenButtonState(input?.value || '');

        if (type === 'suggestion' && suggestion?.kind === 'heading') {
            const heading = getMarkdownHeadingLinkSuggestions(
                editor.querySelectorAll('h1, h2, h3, h4, h5, h6'),
                '',
                Number.MAX_SAFE_INTEGER
            ).find((item) => item.headingId === suggestion.headingId && item.path === inputValue);
            if (!heading) {
                finishInlineLinkRequest(requestId, false);
                return false;
            }
            return insertSelectedWorkspaceLink({
                requestId,
                linkKind: 'workspace',
                href: heading.path,
                label: heading.linkLabel
            });
        } else if (type === 'input' && activeLinkPopoverRequestInput.startsWith('#')) {
            const safeAnchor = sanitizeLinkHref(activeLinkPopoverRequestInput);
            if (!safeAnchor || safeAnchor.length <= 1 || /\s/.test(safeAnchor)) {
                finishInlineLinkRequest(requestId, false);
                return false;
            }
            return insertSelectedWorkspaceLink({
                requestId,
                linkKind: 'workspace',
                href: safeAnchor,
                label: safeAnchor.slice(1)
            });
        } else if (type === 'input') {
            vscode.postMessage({
                type: 'requestLinkInputResolution',
                requestId,
                input: activeLinkPopoverRequestInput
            });
        } else {
            vscode.postMessage({
                type: 'resolveWorkspaceLinkSuggestion',
                requestId,
                searchRequestId: suggestion?.searchRequestId || '',
                candidateId: suggestion?.candidateId || ''
            });
        }
        return true;
    }

    function submitLinkPopoverInput() {
        if (!linkPopover) return false;
        const input = linkPopover.querySelector('.link-popover-input');
        if (!input) return false;
        const rawInput = String(input.value || '');
        if (
            !rawInput ||
            rawInput !== rawInput.trim() ||
            rawInput.length > 4096
        ) {
            markLinkPopoverInputInvalid(
                'Enter an HTTP, HTTPS, mailto URL, or an absolute path inside this workspace.'
            );
            return false;
        }
        if (linkPopoverInputAwaitsWorkspaceSuggestion(rawInput)) {
            // A bare search term is not a file identity. Wait until the user
            // chooses a host-provided candidate instead of treating timing
            // as permission to resolve the text directly.
            syncLinkPopoverOpenButtonState(rawInput);
            return false;
        }
        if (
            selectedLinkSuggestion &&
            rawInput === selectedLinkSuggestion.path
        ) {
            return beginLinkPopoverRequest(
                'suggestion',
                rawInput,
                selectedLinkSuggestion
            );
        }
        return beginLinkPopoverRequest('input', rawInput);
    }

    const shouldApplyInlineLinkResponse = (requestId) => {
        if (
            !requestId ||
            requestId !== activeLinkPopoverRequestId ||
            !linkPopover ||
            linkPopover.style.display === 'none'
        ) {
            return false;
        }
        const input = linkPopover.querySelector('.link-popover-input');
        return !!input && input.value === activeLinkPopoverRequestInput;
    };

    const finishInlineLinkRequest = (requestId, succeeded, resolvedHref = '') => {
        if (!requestId || requestId !== activeLinkPopoverRequestId) {
            return false;
        }
        const requestKind = activeLinkPopoverRequestKind;
        const submittedInput = activeLinkPopoverRequestInput;
        activeLinkPopoverRequestId = null;
        activeLinkPopoverRequestKind = null;
        activeLinkPopoverRequestInput = '';
        discardPendingWorkspaceLinkInsertion(requestId);

        if (!linkPopover || linkPopover.style.display === 'none') {
            return false;
        }
        const input = linkPopover.querySelector('.link-popover-input');
        if (!succeeded) {
            if (requestKind === 'suggestion') {
                // The host consumes a candidate before revalidating it. Do
                // not leave a now-unusable opaque ID available for retries.
                clearWorkspaceLinkSuggestions({ cancelHost: true });
            }
            syncLinkPopoverOpenButtonState(input?.value || '');
            if (
                (requestKind === 'input' || requestKind === 'suggestion') &&
                input &&
                input.value === submittedInput
            ) {
                markLinkPopoverInputInvalid(
                    'Use an HTTP, HTTPS, or mailto URL, or an existing file inside this workspace.'
                );
            }
            return false;
        }

        clearWorkspaceLinkSuggestions({ cancelHost: true });
        if (input) {
            input.value = resolvedHref;
            input.removeAttribute('aria-invalid');
            input.removeAttribute('title');
        }
        linkInputSavedValue = resolvedHref;
        linkInputBaselineValue = resolvedHref;
        syncLinkPopoverOpenButtonState(resolvedHref);

        if (currentLink) {
            setTimeout(() => input?.select(), 0);
            return true;
        }

        linkCreationRange = null;
        linkCreationRevision = null;
        linkHistorySelection = null;
        linkPopover.style.display = 'none';
        return true;
    };

    function restoreLinkHrefToBaseline() {
        if (!currentLink || !currentLink.isConnected || !editor.contains(currentLink)) {
            return false;
        }
        const currentUrl = currentLink.getAttribute('href') ?? currentLink.getAttribute('data-mdw-preserved-href') ?? '';
        if (currentUrl === linkInputBaselineValue) {
            return false;
        }
        if (sanitizeLinkHref(linkInputBaselineValue)) {
            currentLink.setAttribute('href', linkInputBaselineValue);
            currentLink.removeAttribute('data-mdw-preserved-href');
        } else if (linkInputBaselineValue) {
            currentLink.removeAttribute('href');
            currentLink.setAttribute('data-mdw-preserved-href', linkInputBaselineValue);
        } else {
            currentLink.removeAttribute('href');
            currentLink.removeAttribute('data-mdw-preserved-href');
        }
        notifyChange();
        return true;
    }

    function syncLinkDraftToEditor() {
        if (!linkPopover) return false;
        const input = linkPopover.querySelector('.link-popover-input');
        if (
            !input ||
            linkPopoverInputNeedsHostResolution(input.value) ||
            !isOpenableLinkUrl(input.value.trim())
        ) {
            // A blocked explicit scheme is often preceded by a sequence that
            // looked like a relative URL (for example "javascript"). Never
            // leave that partial prefix as the saved href.
            return restoreLinkHrefToBaseline();
        }
        return saveLinkUrlIfChanged({ revertInvalid: false });
    }

    function saveLinkUrlIfChanged(options = {}) {
        const notify = options.notify !== false;
        const revertInvalid = options.revertInvalid !== false;
        if (currentLink && currentLink.isConnected && editor.contains(currentLink) && linkPopover) {
            const input = linkPopover.querySelector('.link-popover-input');
            const newUrl = input.value.trim();
            const oldUrl = currentLink.getAttribute('href') ?? currentLink.getAttribute('data-mdw-preserved-href') ?? '';
            if (newUrl && newUrl !== oldUrl) {
                if (
                    linkPopoverInputNeedsHostResolution(input.value) ||
                    !isOpenableLinkUrl(newUrl)
                ) {
                    // Opening file:// links is opt-in because they can launch local files,
                    // applications, or network shares.
                    if (revertInvalid) {
                        input.value = oldUrl;
                        syncLinkPopoverOpenButtonState(input.value);
                    }
                    return false;
                }
                const sanitizedUrl = sanitizeLinkHref(newUrl);
                if (!sanitizedUrl) {
                    if (revertInvalid) {
                        input.value = oldUrl;
                        syncLinkPopoverOpenButtonState(input.value);
                    }
                    return false;
                }
                currentLink.setAttribute('href', sanitizedUrl);
                currentLink.removeAttribute('data-mdw-preserved-href');
                if (notify) {
                    notifyChange();
                }
                return true;
            }
        }
        return false;
    }

    function performLinkInputHistory(direction) {
        if (!linkPopover || linkPopover.style.display === 'none') return false;
        const input = linkPopover.querySelector('.link-popover-input');
        if (!input || document.activeElement !== input) return false;

        const sourceStack = direction === 'undo'
            ? linkInputUndoStack
            : direction === 'redo'
                ? linkInputRedoStack
                : null;
        if (!sourceStack) return false;
        if (sourceStack.length === 0) return true;

        if (linkInputDebounceTimer !== null) {
            clearTimeout(linkInputDebounceTimer);
            linkInputSavedValue = input.value;
            linkInputDebounceTimer = null;
        }

        if (direction === 'undo') {
            linkInputRedoStack.push(linkInputSavedValue);
            linkInputSavedValue = linkInputUndoStack.pop();
        } else {
            linkInputUndoStack.push(linkInputSavedValue);
            linkInputSavedValue = linkInputRedoStack.pop();
        }
        input.value = linkInputSavedValue;
        selectedLinkSuggestion = null;
        scheduleWorkspaceLinkSuggestions(input.value);
        syncLinkPopoverOpenButtonState(input.value);
        if (currentLink && linkPopoverInputNeedsHostResolution(input.value)) {
            restoreLinkHrefToBaseline();
        } else {
            syncLinkDraftToEditor();
        }
        return true;
    }

    const dismissLinkPopoverForHistoryRestore = () => hideLinkPopover(true);

    const fieldStartValues = new WeakMap();
    document.addEventListener?.('focusin', event => {
        if (/^(?:INPUT|TEXTAREA)$/.test(event.target?.tagName)) {
            fieldStartValues.set(event.target, event.target.value);
        }
    });

    const performAuxiliaryHistoryCommand = (direction) => {
        if (performLinkInputHistory(direction)) {
            return true;
        }

        const activeElement = document.activeElement;
        if (!activeElement) return false;
        if (searchManager.shouldPreferEditorHistory(activeElement)) {
            return false;
        }
        const languageLabel = activeElement.closest?.('.code-block-language');
        if (languageLabel?.__handleHistory) {
            return languageLabel.__handleHistory(direction);
        }
        const tagName = String(activeElement.tagName || '').toUpperCase();
        const inputType = tagName === 'INPUT'
            ? String(activeElement.getAttribute('type') || 'text').toLowerCase()
            : '';
        const nonTextInputTypes = new Set([
            'button', 'checkbox', 'color', 'file', 'hidden', 'image',
            'radio', 'range', 'reset', 'submit'
        ]);
        const isTextInput = tagName === 'INPUT' && !nonTextInputTypes.has(inputType);
        const isTextArea = tagName === 'TEXTAREA';
        const isStandaloneContentEditable =
            activeElement !== editor &&
            !editor.contains(activeElement) &&
            activeElement.isContentEditable === true;
        if (!isTextInput && !isTextArea && !isStandaloneContentEditable) return false;

        // The browser keeps one history for the whole page. When nothing is left
        // to undo in the field, it would change the document behind our history.
        const value = activeElement.value;
        if (direction === 'undo' && !isStandaloneContentEditable && value === fieldStartValues.get(activeElement)) {
            return false;
        }
        execEditorCommand(direction === 'redo' ? 'redo' : 'undo');
        return isStandaloneContentEditable || direction === 'undo' || activeElement.value !== value;
    };

    // Sync snapshots call this in commit-only mode. If it changes the DOM,
    // createSyncSnapshot advances the revision exactly once and serializes it
    // directly instead of scheduling a redundant trailing update.
    const commitPendingTransientEditorUi = () => saveLinkUrlIfChanged({
        notify: false,
        revertInvalid: false
    });

    function commitLinkHistoryState() {
        if (!currentLink || !currentLink.isConnected || !editor.contains(currentLink)) {
            return false;
        }
        const currentUrl = currentLink.getAttribute('href') ?? currentLink.getAttribute('data-mdw-preserved-href') ?? '';
        if (currentUrl === linkInputBaselineValue) {
            return false;
        }
        stateManager.commitStateAfterChange({
            changeSelection: linkHistorySelection
        });
        linkInputBaselineValue = currentUrl;
        return true;
    }

    function hideLinkPopover(skipSave = false) {
        // Hiding a focused input drops focus onto the page. Capture the
        // editor bookmark before clearing it, but respect an outside click.
        const shouldRestoreSelection = linkPopover &&
            linkPopover.style.display !== 'none' &&
            linkPopover.contains(document.activeElement);
        const savedSelection = shouldRestoreSelection ? linkHistorySelection : null;
        cancelActiveLinkPopoverRequest();
        clearWorkspaceLinkSuggestions({ cancelHost: true });
        linkInputIsComposing = false;
        if (currentLink) {
            if (!skipSave) {
                saveLinkUrlIfChanged();
            }
            commitLinkHistoryState();
        }
        if (linkPopover) {
            linkPopover.style.display = 'none';
        }
        currentLink = null;
        linkCreationRange = null;
        linkCreationRevision = null;
        linkHistorySelection = null;
        if (shouldRestoreSelection) {
            focusEditorWithoutScroll();
            stateManager.restoreSelection(savedSelection);
            revealCaretAfterKeyboardNavigation();
        }
    }

    function unlinkLink() {
        if (currentLink) {
            const parent = currentLink.parentNode;
            if (!parent) {
                hideLinkPopover(true);
                return;
            }
            const linkOffset = Array.from(parent.childNodes).indexOf(currentLink);
            const lastChild = currentLink.lastChild;
            const contents = document.createDocumentFragment();
            // Unwrap the link without flattening images or inline formatting.
            while (currentLink.firstChild) {
                contents.appendChild(currentLink.firstChild);
            }
            parent.replaceChild(contents, currentLink);

            // Keep keyboard shortcuts on the editor after clicking the popover button.
            focusEditorWithoutScroll();
            const selection = window.getSelection();
            if (selection) {
                if (lastChild && lastChild.nodeType === Node.TEXT_NODE) {
                    placeCollapsedCaret(selection, lastChild, lastChild.textContent.length);
                } else if (lastChild) {
                    placeCollapsedCaretAfter(selection, lastChild);
                } else {
                    placeCollapsedCaret(selection, parent, linkOffset);
                }
            }

            // Save immediately so unlink is always undoable/redoable.
            stateManager.commitStateAfterChange({ preferLiveSelection: true });
            notifyChange();
        }
        hideLinkPopover(true); // 保存をスキップ（リンク削除済み）
    }

    function revealLinkAnchor(url) {
        if (!url || !url.startsWith('#')) {
            return false;
        }

        let anchorId = url.slice(1);
        try {
            anchorId = decodeURIComponent(anchorId);
        } catch (_error) {
            // Keep the literal fragment if decoding fails.
        }
        assignStableHeadingIds(editor.querySelectorAll('h1, h2, h3, h4, h5, h6'));
        let target = null;
        if (anchorId) {
            const headings = Array.from(editor.querySelectorAll('h1, h2, h3, h4, h5, h6'));
            target = headings.find(heading => {
                if (heading.closest?.('[data-mdw-toc="true"], [data-mdw-opaque-source], [data-exclude-from-markdown="true"]')) {
                    return false;
                }
                const stableId = heading.getAttribute?.('data-mdw-heading-id') || '';
                const domId = heading.id || '';
                return stableId === anchorId || domId === anchorId || (stableId && `heading-${stableId}` === anchorId);
            }) || null;
            if (!target) {
                const candidate = document.getElementById(anchorId);
                if (candidate && candidate !== editor && editor.contains(candidate)) {
                    target = candidate;
                }
            }
        }
        if (target && editor.contains(target)) {
            if (
                editor.clientHeight > 0 &&
                typeof editor.getBoundingClientRect === 'function' &&
                typeof target.getBoundingClientRect === 'function'
            ) {
                const editorRect = editor.getBoundingClientRect();
                const targetRect = target.getBoundingClientRect();
                const maxScrollTop = Math.max(0, (editor.scrollHeight || 0) - editor.clientHeight);
                const rawTargetTop = (editor.scrollTop || 0) + (targetRect.top - editorRect.top);
                editor.scrollTop = Math.max(0, Math.min(maxScrollTop, rawTargetTop));
            } else {
                target.scrollIntoView({ block: 'start' });
            }
        }
        return true;
    }

    function navigateToLink(url) {
        if (!url || !isOpenableLinkUrl(url)) {
            return false;
        }
        if (!revealLinkAnchor(url)) {
            vscode.postMessage({ type: 'openLink', url });
        }
        return true;
    }

    function openLinkAtCursor() {
        if (getIsUpdating() || getEditorLoadFailed() || getIsComposing() || getActiveCompositionElement() ||
            compositionUpdateGate.composing || compositionUpdateGate.finalizing) {
            return false;
        }
        const activeElement = document.activeElement;
        if (!activeElement || !editor.contains(activeElement) ||
            activeElement.closest('input, textarea, select, button, [contenteditable="false"]')) {
            return false;
        }
        const selection = window.getSelection();
        if (!selection || selection.rangeCount !== 1) {
            return false;
        }
        const range = selection.getRangeAt(0);
        if (!range.collapsed) {
            return false;
        }
        const link = getClosestAnchor(range.startContainer);
        return !!link && navigateToLink(link.getAttribute('href'));
    }

    const requestOpenLinkAtCursor = openLinkAtCursor;

    function openLink() {
        const input = linkPopover?.querySelector('.link-popover-input');
        if (
            currentLink &&
            input &&
            linkPopoverInputNeedsHostResolution(input.value)
        ) {
            // The button is labelled Apply for a native path. Resolve and
            // reduce it to a safe workspace-relative href first; a second
            // click on Open can then open the validated result.
            submitLinkPopoverInput();
            return;
        }
        if (!input || !isOpenableLinkUrl(input.value.trim())) {
            syncLinkPopoverOpenButtonState(input?.value || '');
            return;
        }
        // 先にURLを保存してから開く
        saveLinkUrlIfChanged();
        if (currentLink) {
            const url = currentLink.getAttribute('href');
            if (!navigateToLink(url)) {
                syncLinkPopoverOpenButtonState(url || '');
                return;
            }
        }
        hideLinkPopover(true); // 既に保存済み
    }


    return {
        getLinkPopover: () => linkPopover,
        getCurrentLink: () => currentLink,
        getLinkCreationRange: () => linkCreationRange,
        getSelectedLinkSuggestion: () => selectedLinkSuggestion,
        setLinkInputIsComposing: (value) => { linkInputIsComposing = value; },
        setLinkInputSavedValue: (value) => { linkInputSavedValue = value; },
        isLinkInputImeInteraction,
        linkPopoverInputNeedsHostResolution,
        linkPopoverInputAwaitsWorkspaceSuggestion,
        areLinkSuggestionsVisible,
        clearWorkspaceLinkSuggestions,
        scheduleWorkspaceLinkSuggestions,
        moveActiveLinkSuggestion,
        repositionLinkPopoverWithinViewport,
        syncLinkPopoverOpenButtonState,
        showLinkPopover,
        submitLinkPopoverInput,
        restoreLinkHrefToBaseline,
        hideLinkPopover,
        unlinkLink,
        navigateToLink,
        openLinkAtCursor,
        openLink,
        receiveWorkspaceLinkSuggestions,
        refreshLinkOpenState,
        openInlineLinkPopover,
        shouldApplyInlineLinkResponse,
        finishInlineLinkRequest,
        commitPendingTransientEditorUi,
        requestOpenLinkAtCursor,
        dismissLinkPopoverForHistoryRestore,
        performAuxiliaryHistoryCommand,
    };
}
