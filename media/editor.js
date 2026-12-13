// @ts-nocheck
import { CodeBlockGapManager } from './modules/CodeBlockGapManager.js';
import { StateManager } from './modules/StateManager.js';
import { ListManager } from './modules/ListManager.js';
import { MarkdownConverter } from './modules/MarkdownConverter.js';
import { MermaidViewer } from './modules/MermaidViewer.js';
import { TranscriptPanel } from './modules/TranscriptPanel.js';
import { BacklinksPanel } from './modules/BacklinksPanel.js';
import { SidePanelSwitcher } from './modules/SidePanelSwitcher.js';
import { resolveDateFormat } from './modules/DateFormat.js';
import { ToolbarManager } from './modules/ToolbarManager.js';
import { ImageCleanupDialog } from './modules/ImageCleanupDialog.js';
import { SearchManager } from './modules/SearchManager.js';
import { createMarkdownClipboardHtml } from './modules/MarkdownClipboard.js';
import { imageRenderMaxWidthPx, parseImageAltSizeSpec } from './vendor/image-size.bundle.js';
import { InsertCommandMenu, isInsertMenuShortcut } from './modules/InsertCommandMenu.js';
import { CompositionUpdateGate } from './modules/CompositionUpdateGate.js';
import { prepareExportSnapshot } from './modules/ExportPreparation.js';
import { TypingUndoGroup } from './modules/TypingUndoGroup.js';
import {
    fitTocBodyMinWidth,
    fitTocPanelWidth,
    getTocBodyMinWidth,
    releaseTocBodyMinWidth,
    toggleTocPanelCollapsed
} from './modules/TocPanelLayout.js';
import {
    getWorkspaceLinkSuggestionQuery,
    getPastedAbsolutePathCandidate,
    linkInputLooksLikeNativeAbsolutePath,
    linkInputRequiresWorkspaceResolution,
    normalizeWorkspaceLinkLabel,
    sanitizeInsertedLinkHref
} from './modules/WorkspaceLinkSecurity.js';
import {
    createPastedPathFallback,
    isPastedPathFallbackIntact,
    releasePastedPathFallback,
    replacePastedPathFallback
} from './modules/PastedPathLinkDOM.js';
import {
    calculateCaretAnchorScrollTop,
    calculateCaretRevealScrollTop,
    collapseRectToCaretEdge,
    isUsableCaretRect
} from './modules/CaretScroll.js';

import {
    CursorManager,
    shouldRouteHorizontalArrowAfterComposition
} from './modules/CursorManager.js';
import {
    assignStableHeadingIds,
    getMarkdownHeadingLinkSuggestions
} from './modules/MarkdownHeadingSlug.js';
import { InlineTocManager } from './modules/InlineTocManager.js';
import {
    computeFrontMatterCtrlKEmptyLineDeletion,
    createFrontMatterBlock,
    findLeadingFrontMatterBlock,
    getFrontMatterRangeDeletePlan,
    handleBeforeInputAboveFrontMatter,
    insertFrontMatterAtTop,
    isAtDocumentStartLineForFrontMatter,
    isEmptyFrontMatterBlock,
    isRangeBeforeLeadingFrontMatter,
    normalizeCaretAboveFrontMatter,
    parseLeadingFrontMatterText,
    placeCaretAtFrontMatterStart
} from './modules/FrontMatterHelper.js';
import { OpaqueSourceManager } from './modules/OpaqueSourceManager.js';
import { FootnoteManager } from './modules/FootnoteManager.js';
import { CalloutManager, resolveCalloutService } from './vendor/callout-manager.bundle.js';
import { MathManager } from './modules/MathManager.js';
import { DragSelectionScroll } from './modules/DragSelectionScroll.js';
import { TableOfContentsManager, normalizeTocMaxLevel } from './modules/TableOfContentsManager.js';
import { DOMUtils } from './modules/DOMUtils.js';
import { TableManager } from './modules/TableManager.js';
import { CodeBlockManager } from './modules/CodeBlockManager.js';
import { BlockObjectSelection } from './modules/BlockObjectSelection.js';
import {
    createImageClipboardSnapshot,
    decodeImageSignatureFromFile,
    imagesMatchSignature,
    writeImageClipboard
} from './modules/ImageClipboard.js';
import { captureEditorSelection, restoreEditorSelection } from './vendor/editor-selection.bundle.js';
import { execEditorCommand } from './modules/ExecCommandHelper.js';
import { createPasteController } from './modules/PasteController.js';
import { createEnterKeyHandler } from './modules/EnterKeyHandler.js';
import { createBackspaceHandler } from './modules/BackspaceHandler.js';
import { createKeyboardNavHandler } from './modules/KeyboardNavHandler.js';

(function () {
    // @ts-ignore
    const vscode = acquireVsCodeApi();
    const editor = document.getElementById('editor');
    let isUpdating = false;
    let isComposing = false;
    let activeCompositionElement = null;
    let lastCompositionEndTs = 0;
    let notifyTimeout = null;
    let localUpdateRevision = 0;
    let acknowledgedUpdateRevision = 0;
    let lastEditorSelection = null;
    let pendingInitialSelection = null;
    // Latest revision the host could not synchronize. Until that revision or a
    // newer one is acknowledged, the edit exists only in this Webview.
    let failedUpdateRevision = 0;
    let failedUpdateReason = 'conversion';
    let pendingDeleteListItem = null;
    let pendingStrikeCleanup = false;
    let pendingEmptyListItemInsert = null;
    let pendingListStructureRestore = null;
    let pendingRangeDeleteListContext = null;
    let pendingRangeReplaceListContext = null;
    let pendingForwardMergeListItem = null;
    let pendingCtrlKDeleteSync = false;
    let pendingListMouseAdjustment = null;
    let pendingInlineCodeSideClick = null;
    let pendingMouseDriftCorrection = null;
    let manualPointerSelection = null;
    let dragSelectionScroll = null;
    let lastPointerCaretIntentTs = 0;
    let lastCaretIntentSource = null;
    let lastCtrlNavKeydownTs = 0;
    let lastCtrlNavCommandTs = 0;
    let lastCtrlNavDirection = null;
    let scrollbarDragState = null;
    let tocResizeState = null;
    let emacsKillBuffer = '';
    let suppressNextNativeCtrlKDelete = false;
    let suppressImageRemovalSync = false;
    let imageRemovalSyncScheduled = false;
    let editorLoadFailed = false;
    let syncRequestSequence = 0;
    let commitPendingTransientEditorUi = () => false;
    let requestWorkspaceLink = () => false;
    let openInlineLinkPopover = () => false;
    let requestOpenLinkAtCursor = () => false;
    let finishInlineLinkRequest = () => {};
    let shouldApplyInlineLinkResponse = () => true;
    let receiveWorkspaceLinkSuggestions = () => false;
    let refreshLinkOpenState = () => {};
    let trustedClipboardPayload = null;
    let trustedClipboardImage = null;
    let clipboardCopySequence = 0;
    let markdownCopyContextHtml = '';
    let markdownCopyEditorFocused = null;
    let handleHostMessage = () => {};
    const compositionUpdateGate = new CompositionUpdateGate();
    const pendingHistoryCommandsAfterComposition = [];

    const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    const TOC_PANEL_DEFAULT_WIDTH = 150;
    const TRANSCRIPT_PANEL_DEFAULT_WIDTH = 300;
    const TRANSCRIPT_PANEL_MIN_OPEN_WIDTH = 220;
    const TOC_PANEL_MIN_WIDTH = 0;
    const TOC_PANEL_MAX_WIDTH = 480;
    const TOC_SCROLL_DURATION_MS = 120;
    const IME_ENTER_CONFIRM_GRACE_MS = 80;
    const TAB_SWITCH_SHORTCUT_DEBOUNCE_MS = 120;
    const TAB_CLOSE_SHORTCUT_DEBOUNCE_MS = 120;
    const INTERNAL_EDITOR_PLAIN_TEXT_CLIPBOARD_TYPE = 'application/x-manuldown-editor-plain-text';
    const INTERNAL_EDITOR_HTML_CLIPBOARD_TYPE = 'application/x-manuldown-editor-html';
    const INTERNAL_EDITOR_HTML_MARKER_START = '<!--manuldown-clipboard-start-->';
    const INTERNAL_EDITOR_HTML_MARKER_END = '<!--manuldown-clipboard-end-->';
    const TRUSTED_CLIPBOARD_PAYLOAD_MAX_AGE_MS = 5 * 60 * 1000;
    const SOFT_LINE_BREAK_ATTRIBUTE = 'data-mdw-soft-break';
    const INLINE_CODE_RIGHT_CARET_ANCHOR = '\u200B';

    function normalizeTocPanelWidth(value, defaultWidth = TOC_PANEL_DEFAULT_WIDTH) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            return defaultWidth;
        }
        return Math.max(TOC_PANEL_MIN_WIDTH, Math.min(TOC_PANEL_MAX_WIDTH, Math.round(value)));
    }

    const initialSettings = window.__manulDownSettings || {};
    const settingsState = {
        toolbarItems: initialSettings.toolbarItems,
        tocEnabled: initialSettings.tocEnabled !== false,
        tocMaxLevel: normalizeTocMaxLevel(initialSettings.tocMaxLevel),
        useVsCodeCtrlP: initialSettings.useVsCodeCtrlP !== false,
        listDashStyle: initialSettings.listDashStyle === true,
        tableDefaultHeaderRow: initialSettings.tableDefaultHeaderRow !== false,
        frontMatterCollapsedByDefault: initialSettings.frontMatterCollapsedByDefault !== false,
        calloutDefaultService: resolveCalloutService(initialSettings.calloutDefaultService),
        allowRemoteImages: initialSettings.allowRemoteImages === true,
        allowRemoteImageImport: initialSettings.allowRemoteImageImport === true,
        allowFileLinks: initialSettings.allowFileLinks === true,
        dateFormat: resolveDateFormat(initialSettings.dateFormat)
    };
    let imageResolveRequestSeq = 0;
    let imageInsertionRequestSeq = 0;
    const pendingImageInsertionRanges = new Map();
    const pendingPastedDataImages = new Set();
    const PENDING_IMAGE_INSERTION_MAX_AGE_MS = 5 * 60 * 1000;
    const MAX_PENDING_IMAGE_INSERTIONS = 64;
    let workspaceLinkRequestSeq = 0;
    let workspaceLinkSuggestionRequestSeq = 0;
    const pendingWorkspaceLinkInsertions = new Map();
    const PENDING_WORKSPACE_LINK_MAX_AGE_MS = 5 * 60 * 1000;
    const MAX_PENDING_WORKSPACE_LINKS = 8;
    let pastedPathLinkRequestSeq = 0;
    const pendingPastedPathLinks = new Map();
    const PASTED_PATH_LINK_TIMEOUT_MS = 2000;
    let imageResizeOverlay = null;
    let activeResizeImage = null;
    let imageResizeState = null;
    let overflowStateRaf = null;
    let lastEditorTabSwitchTs = 0;
    let lastEditorTabSwitchDirection = null;
    let lastEditorCloseShortcutTs = 0;
    const BLOCKED_REMOTE_IMAGE_PLACEHOLDER_DATA_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="48" viewBox="0 0 240 48"><rect width="240" height="48" rx="6" fill="#f3f4f6"/><rect x="0.5" y="0.5" width="239" height="47" rx="5.5" fill="none" stroke="#cbd5e1"/><text x="120" y="29" text-anchor="middle" font-family="Arial, sans-serif" font-size="13" fill="#475569">Remote image blocked</text></svg>'
    )}`;
    const MAX_IMPORTED_IMAGE_BYTES = 20 * 1024 * 1024;

    const NETWORK_BLOCKED_ERROR_MESSAGE = 'External network requests are blocked in ManulDown webview.';

    function isEditorRange(range) {
        return !!(
            range &&
            range.commonAncestorContainer &&
            editor.contains(range.commonAncestorContainer)
        );
    }

    function prunePendingImageInsertionRanges(reserveSlot = true) {
        const oldestAllowed = Date.now() - PENDING_IMAGE_INSERTION_MAX_AGE_MS;
        for (const [requestId, pending] of pendingImageInsertionRanges) {
            if (!pending || pending.createdAt < oldestAllowed ||
                (!pending.imageElement && !isEditorRange(pending.range))) {
                pendingImageInsertionRanges.delete(requestId);
            }
        }
        while (reserveSlot && pendingImageInsertionRanges.size >= MAX_PENDING_IMAGE_INSERTIONS) {
            const oldestRequestId = pendingImageInsertionRanges.keys().next().value;
            if (!oldestRequestId) break;
            const pending = pendingImageInsertionRanges.get(oldestRequestId);
            if (pending?.imageElement && editor.contains(pending.imageElement)) {
                pendingPastedDataImages.add(pending.imageElement);
            }
            pendingImageInsertionRanges.delete(oldestRequestId);
        }
    }

    function beginImageInsertionRequest(targetRange = null) {
        prunePendingImageInsertionRanges();

        const selection = window.getSelection();
        let range = targetRange && isEditorRange(targetRange) ? targetRange.cloneRange() : null;
        if (!range && selection && selection.rangeCount > 0) {
            const selectedRange = selection.getRangeAt(0);
            if (isEditorRange(selectedRange)) {
                range = selectedRange.cloneRange();
            }
        }
        if (!range) {
            range = document.createRange();
            range.selectNodeContents(editor);
            range.collapse(false);
        }

        const requestId = `image-insert-${Date.now()}-${++imageInsertionRequestSeq}`;
        pendingImageInsertionRanges.set(requestId, {
            range,
            createdAt: Date.now()
        });
        return requestId;
    }

    function discardPendingImageInsertion(requestId) {
        if (typeof requestId !== 'string' || requestId === '') return;
        pendingImageInsertionRanges.delete(requestId);
    }

    function takePendingImageInsertion(requestId) {
        if (typeof requestId !== 'string' || requestId === '') return null;
        const pending = pendingImageInsertionRanges.get(requestId) || null;
        pendingImageInsertionRanges.delete(requestId);
        if (
            !pending ||
            Date.now() - pending.createdAt > PENDING_IMAGE_INSERTION_MAX_AGE_MS ||
            (!pending.imageElement && !isEditorRange(pending.range))
        ) {
            return null;
        }
        if (pending.imageElement && editor.contains(pending.imageElement)) {
            pending.range.setStartBefore(pending.imageElement);
            pending.range.setEndAfter(pending.imageElement);
        }
        return pending;
    }

    function markPastedDataImage(image) {
        const source = image.getAttribute('data-md-path') || image.getAttribute('src') || '';
        if (/^data:image\//i.test(source)) {
            pendingPastedDataImages.add(image);
        }
    }

    function importPastedDataImages() {
        prunePendingImageInsertionRanges(false);
        for (const image of pendingPastedDataImages) {
            pendingPastedDataImages.delete(image);
            if (!editor.contains(image)) continue;
            const dataUrl = image.getAttribute('data-md-path') || image.getAttribute('src') || '';
            if (!/^data:image\//i.test(dataUrl)) continue;
            if (pendingImageInsertionRanges.size >= MAX_PENDING_IMAGE_INSERTIONS) {
                pendingPastedDataImages.add(image);
                break;
            }

            // Keep the original image visible and serializable until its file
            // exists. A failed write or a closed editor must not lose its bytes.
            const range = document.createRange();
            range.setStartBefore(image);
            range.setEndAfter(image);
            const requestId = beginImageInsertionRequest(range);
            const pending = pendingImageInsertionRanges.get(requestId);
            pending.imageElement = image;
            image.setAttribute('data-mdw-image-import-id', requestId);
            vscode.postMessage({
                type: 'saveImage', requestId, dataUrl,
                mimeType: dataUrl.match(/^data:([^;,]+)/i)?.[1] || '',
                altText: image.getAttribute('alt') || 'image'
            });
        }
    }

    function prunePendingWorkspaceLinkInsertions() {
        const oldestAllowed = Date.now() - PENDING_WORKSPACE_LINK_MAX_AGE_MS;
        for (const [requestId, pending] of pendingWorkspaceLinkInsertions) {
            if (
                !pending ||
                pending.createdAt < oldestAllowed ||
                !isEditorRange(pending.range)
            ) {
                pendingWorkspaceLinkInsertions.delete(requestId);
            }
        }
        while (pendingWorkspaceLinkInsertions.size >= MAX_PENDING_WORKSPACE_LINKS) {
            const oldestRequestId = pendingWorkspaceLinkInsertions.keys().next().value;
            if (!oldestRequestId) break;
            pendingWorkspaceLinkInsertions.delete(oldestRequestId);
        }
    }

    function rememberWorkspaceLinkInsertion(range, existingLink = null, options = {}) {
        prunePendingWorkspaceLinkInsertions();
        const requestId = `workspace-link-${Date.now()}-${++workspaceLinkRequestSeq}`;
        pendingWorkspaceLinkInsertions.set(requestId, {
            range: range.cloneRange(),
            existingLink,
            preferMoveSelection: options.preferMoveSelection === true,
            revision: localUpdateRevision,
            createdAt: Date.now()
        });
        return requestId;
    }

    function discardPendingWorkspaceLinkInsertion(requestId) {
        if (typeof requestId !== 'string' || requestId === '') return;
        pendingWorkspaceLinkInsertions.delete(requestId);
    }

    function takePendingWorkspaceLinkInsertion(requestId) {
        if (typeof requestId !== 'string' || requestId === '') return null;
        const pending = pendingWorkspaceLinkInsertions.get(requestId) || null;
        pendingWorkspaceLinkInsertions.delete(requestId);
        if (
            !pending ||
            Date.now() - pending.createdAt > PENDING_WORKSPACE_LINK_MAX_AGE_MS ||
            pending.revision !== localUpdateRevision ||
            !isEditorRange(pending.range)
        ) {
            return null;
        }
        if (
            pending.existingLink &&
            (
                !pending.existingLink.isConnected ||
                !editor.contains(pending.existingLink)
            )
        ) {
            return null;
        }
        return pending;
    }

    function commitPastedPathFallback(pending) {
        if (!pending) return;
        const selection = window.getSelection();
        const shouldMoveSelection = selectionIsImmediatelyAfterNode(
            selection,
            pending.endBoundary
        );
        const fallbackNode = releasePastedPathFallback(pending);
        if (shouldMoveSelection && selection && fallbackNode) {
            setCaretAfterNode(selection, fallbackNode);
        }
        stateManager.commitStateAfterChange({
            changeSelection: pending.historySelection
        });
    }

    function finalizePendingPastedPathLink(requestId) {
        if (typeof requestId !== 'string' || requestId === '') return false;
        const pending = pendingPastedPathLinks.get(requestId) || null;
        if (!pending) return false;
        pendingPastedPathLinks.delete(requestId);
        clearTimeout(pending.timeout);
        commitPastedPathFallback(pending);
        return true;
    }

    function finalizePendingPastedPathLinks() {
        for (const requestId of Array.from(pendingPastedPathLinks.keys())) {
            finalizePendingPastedPathLink(requestId);
        }
    }

    function takePendingPastedPathLink(requestId) {
        if (typeof requestId !== 'string' || requestId === '') return null;
        const pending = pendingPastedPathLinks.get(requestId) || null;
        if (!pending) return null;
        pendingPastedPathLinks.delete(requestId);
        clearTimeout(pending.timeout);
        if (
            pending.revision !== localUpdateRevision ||
            !isPastedPathFallbackIntact(pending, editor)
        ) {
            commitPastedPathFallback(pending);
            return null;
        }
        return pending;
    }

    function selectionIsImmediatelyAfterNode(selection, node) {
        if (!selection || selection.rangeCount !== 1 || !selection.isCollapsed || !node) {
            return false;
        }
        const range = selection.getRangeAt(0);
        const parent = node.parentNode;
        if (!parent || range.startContainer !== parent) {
            return false;
        }
        return range.startOffset === Array.from(parent.childNodes).indexOf(node) + 1;
    }

    function beginPastedPathLinkRequest(range, selection, pathText) {
        const selectedText = selection ? String(selection.toString() || '') : '';
        const isListBoundarySelection = !!(
            range &&
            range.startContainer === range.endContainer &&
            range.startContainer &&
            range.startContainer.nodeType === Node.ELEMENT_NODE &&
            (range.startContainer.tagName === 'UL' || range.startContainer.tagName === 'OL')
        );
        if (
            !range ||
            range.collapsed ||
            !selection ||
            selectedText.replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') === '' ||
            !selectionCanBecomeWorkspaceLink(range) ||
            isListBoundarySelection
        ) {
            return false;
        }

        finalizePendingPastedPathLinks();
        const historySelection = stateManager.saveRange(range);
        const startAnchor = getClosestAnchor(range.startContainer);
        const endAnchor = getClosestAnchor(range.endContainer);
        const existingLink = startAnchor && startAnchor === endAnchor ? startAnchor : null;
        let originalContents;
        let fallback;
        try {
            stateManager.beginChangeAtSelection(historySelection);
            originalContents = range.extractContents();
            fallback = createPastedPathFallback(document, pathText);
            range.insertNode(fallback.fragment);
            setCaretAfterNode(selection, fallback.endBoundary);
        } catch (_error) {
            return false;
        }

        const requestId = `pasted-path-link-${Date.now()}-${++pastedPathLinkRequestSeq}`;
        const pending = {
            requestId,
            pathText,
            startBoundary: fallback.startBoundary,
            fallbackNode: fallback.fallbackNode,
            endBoundary: fallback.endBoundary,
            originalContents,
            existingLink,
            historySelection,
            revision: null,
            createdAt: Date.now(),
            timeout: null
        };
        pending.timeout = setTimeout(() => {
            finalizePendingPastedPathLink(requestId);
        }, PASTED_PATH_LINK_TIMEOUT_MS);
        pendingPastedPathLinks.set(requestId, pending);

        // The literal path is the normal paste fallback and must reach the text
        // document immediately. Keep this request pending across that one update.
        notifyChange({ preservePendingPastedPathLinks: true });
        pending.revision = localUpdateRevision;
        vscode.postMessage({
            type: 'requestPastedPathLink',
            requestId,
            pathText
        });
        return true;
    }

    function resolvePastedPathLink(message) {
        const requestId = typeof message.requestId === 'string' ? message.requestId : '';
        const pending = takePendingPastedPathLink(requestId);
        if (!pending) return false;

        const href = sanitizeInsertedLinkHref(message.href, message.linkKind);
        if (!href || message.linkKind !== 'workspace') {
            commitPastedPathFallback(pending);
            return false;
        }

        const selection = window.getSelection();
        const shouldMoveSelection = selectionIsImmediatelyAfterNode(
            selection,
            pending.endBoundary
        );
        let link;
        if (
            pending.existingLink &&
            pending.existingLink.isConnected &&
            editor.contains(pending.existingLink) &&
            pending.existingLink.contains(pending.startBoundary) &&
            pending.existingLink.contains(pending.endBoundary)
        ) {
            link = pending.existingLink;
            if (!replacePastedPathFallback(pending, pending.originalContents)) {
                commitPastedPathFallback(pending);
                return false;
            }
            link.setAttribute('href', href);
        } else {
            link = document.createElement('a');
            link.setAttribute('href', href);
            link.appendChild(pending.originalContents);
            if (!replacePastedPathFallback(pending, link)) {
                commitPastedPathFallback(pending);
                return false;
            }
        }

        if (shouldMoveSelection && selection) {
            setCaretAfterNode(selection, link);
        }
        stateManager.commitStateAfterChange({
            changeSelection: pending.historySelection
        });
        notifyChangeImmediate();
        return true;
    }

    function rangesHaveSameBoundaries(first, second) {
        return !!(
            first &&
            second &&
            first.startContainer === second.startContainer &&
            first.startOffset === second.startOffset &&
            first.endContainer === second.endContainer &&
            first.endOffset === second.endOffset
        );
    }

    function tryOverrideGlobalProperty(target, propertyName, replacementValue) {
        if (!target || !propertyName) {
            return false;
        }
        try {
            Object.defineProperty(target, propertyName, {
                configurable: true,
                writable: true,
                value: replacementValue
            });
            return true;
        } catch (_error) {
            try {
                target[propertyName] = replacementValue;
                return true;
            } catch (_assignError) {
                return false;
            }
        }
    }

    function getTargetUrlText(input) {
        if (!input) return '';
        if (typeof input === 'string') return input;
        if (input instanceof URL) return input.toString();
        if (typeof input.url === 'string') return input.url;
        return '';
    }

    function isInternalWebviewCdnUrl(parsedUrl) {
        if (!parsedUrl) return false;
        const protocol = String(parsedUrl.protocol || '').toLowerCase();
        const host = String(parsedUrl.host || '').toLowerCase();
        return protocol === 'https:' && host.endsWith('.vscode-cdn.net');
    }

    function isExternalNetworkTarget(urlLike) {
        const raw = String(urlLike || '').trim();
        if (!raw) return false;

        let parsed;
        try {
            parsed = new URL(raw, window.location.href);
        } catch (_error) {
            return false;
        }

        const protocol = String(parsed.protocol || '').toLowerCase();
        if (
            protocol === 'data:' ||
            protocol === 'blob:' ||
            protocol === 'file:' ||
            protocol === 'about:' ||
            protocol === 'vscode-resource:' ||
            protocol === 'vscode-webview-resource:'
        ) {
            return false;
        }

        if (isInternalWebviewCdnUrl(parsed)) {
            return false;
        }

        return (
            protocol === 'http:' ||
            protocol === 'https:' ||
            protocol === 'ws:' ||
            protocol === 'wss:' ||
            protocol === 'ftp:' ||
            protocol === 'ftps:'
        );
    }

    function reportBlockedExternalRequest(apiName, urlLike) {
        const target = String(urlLike || '').trim() || '(unknown)';
        console.warn(`[security] Blocked external request via ${apiName}: ${target}`);
    }

    function installExternalCommunicationGuards() {
        if (typeof window.fetch === 'function') {
            const originalFetch = window.fetch.bind(window);
            const guardedFetch = (input, init) => {
                const target = getTargetUrlText(input);
                if (isExternalNetworkTarget(target)) {
                    reportBlockedExternalRequest('fetch', target);
                    return Promise.reject(new Error(NETWORK_BLOCKED_ERROR_MESSAGE));
                }
                return originalFetch(input, init);
            };
            tryOverrideGlobalProperty(window, 'fetch', guardedFetch);
        }

        if (
            typeof window.XMLHttpRequest === 'function' &&
            window.XMLHttpRequest.prototype &&
            typeof window.XMLHttpRequest.prototype.open === 'function'
        ) {
            const originalXhrOpen = window.XMLHttpRequest.prototype.open;
            window.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
                if (isExternalNetworkTarget(url)) {
                    reportBlockedExternalRequest('XMLHttpRequest', url);
                    throw new Error(NETWORK_BLOCKED_ERROR_MESSAGE);
                }
                return originalXhrOpen.call(this, method, url, ...rest);
            };
        }

        if (typeof window.WebSocket === 'function') {
            const OriginalWebSocket = window.WebSocket;
            class GuardedWebSocket extends OriginalWebSocket {
                constructor(url, protocols) {
                    const target = getTargetUrlText(url);
                    if (isExternalNetworkTarget(target)) {
                        reportBlockedExternalRequest('WebSocket', target);
                        throw new Error(NETWORK_BLOCKED_ERROR_MESSAGE);
                    }
                    super(url, protocols);
                }
            }
            tryOverrideGlobalProperty(window, 'WebSocket', GuardedWebSocket);
        }

        if (typeof window.EventSource === 'function') {
            const OriginalEventSource = window.EventSource;
            class GuardedEventSource extends OriginalEventSource {
                constructor(url, eventSourceInitDict) {
                    const target = getTargetUrlText(url);
                    if (isExternalNetworkTarget(target)) {
                        reportBlockedExternalRequest('EventSource', target);
                        throw new Error(NETWORK_BLOCKED_ERROR_MESSAGE);
                    }
                    super(url, eventSourceInitDict);
                }
            }
            tryOverrideGlobalProperty(window, 'EventSource', GuardedEventSource);
        }

        if (typeof navigator.sendBeacon === 'function') {
            const originalSendBeacon = navigator.sendBeacon.bind(navigator);
            const guardedSendBeacon = (url, data) => {
                if (isExternalNetworkTarget(url)) {
                    reportBlockedExternalRequest('sendBeacon', url);
                    return false;
                }
                return originalSendBeacon(url, data);
            };
            tryOverrideGlobalProperty(navigator, 'sendBeacon', guardedSendBeacon);
        }

        if (typeof window.open === 'function') {
            const originalWindowOpen = window.open.bind(window);
            const guardedWindowOpen = (url, target, features) => {
                if (isExternalNetworkTarget(url)) {
                    reportBlockedExternalRequest('window.open', url);
                    return null;
                }
                return originalWindowOpen(url, target, features);
            };
            tryOverrideGlobalProperty(window, 'open', guardedWindowOpen);
        }
    }

    installExternalCommunicationGuards();

    const SAFE_EDITOR_TAGS = new Set([
        'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'code', 'col', 'colgroup',
        'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'input', 'ins', 'kbd',
        'li', 'mark', 'ol', 'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'small',
        'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot',
        'th', 'thead', 'tr', 'u', 'ul', 'var', 'wbr'
    ]);
    const DROP_WITH_CONTENT_TAGS = new Set([
        'applet', 'base', 'embed', 'frame', 'frameset', 'iframe', 'link', 'meta',
        'object', 'script', 'style'
    ]);

    function isLikelyAbsoluteFsPath(value) {
        const raw = String(value || '').trim();
        return /^(?:\/|[A-Za-z]:[\\/])/.test(raw);
    }

    function hasExplicitScheme(value) {
        return /^[a-z][a-z0-9+.-]*:/i.test(String(value || '').replace(/[\u0000-\u001F\u007F]/g, '').trim());
    }

    function isWebviewResourceUrl(urlLike) {
        const raw = String(urlLike || '').trim();
        if (!raw) return false;
        if (/^(?:vscode-resource|vscode-webview-resource):/i.test(raw)) {
            return true;
        }
        if (!hasExplicitScheme(raw)) {
            return false;
        }
        try {
            const parsed = new URL(raw);
            const protocol = parsed.protocol.toLowerCase();
            if (protocol === 'vscode-resource:' || protocol === 'vscode-webview-resource:') {
                return true;
            }
            return isInternalWebviewCdnUrl(parsed);
        } catch (_error) {
            return false;
        }
    }

    function sanitizeLinkHref(rawHref) {
        const href = String(rawHref || '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
        if (!href) return null;
        if (href.startsWith('#') || href.startsWith('/') || href.startsWith('./') || href.startsWith('../')) {
            return href;
        }
        if (!hasExplicitScheme(href)) {
            return href;
        }
        if (/^(?:https?:|mailto:|file:)/i.test(href)) {
            return href;
        }
        return null;
    }

    function classifyImageSourceForEditor(rawSrc) {
        const src = String(rawSrc || '').trim();
        if (!src) {
            return { kind: 'empty', original: '' };
        }
        if (/^data:image\//i.test(src)) {
            return { kind: 'direct', src, original: src };
        }
        if (isWebviewResourceUrl(src)) {
            return { kind: 'direct', src, original: src };
        }
        if (/^https?:\/\//i.test(src)) {
            if (/^https:\/\//i.test(src) && settingsState.allowRemoteImages) {
                try {
                    const parsed = new URL(src);
                    const host = parsed.hostname
                        .replace(/^\[|\]$/g, '')
                        .replace(/%.*$/, '')
                        .toLowerCase()
                        .replace(/\.+$/, '');
                    const isPrivateIpv4 = (
                        /^0\./.test(host) ||
                        /^127\./.test(host) ||
                        /^10\./.test(host) ||
                        /^169\.254\./.test(host) ||
                        /^192\.0\.0\./.test(host) ||
                        /^192\.0\.2\./.test(host) ||
                        /^192\.88\.99\./.test(host) ||
                        /^192\.168\./.test(host) ||
                        /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) ||
                        /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
                        /^198\.(?:1[89]|51\.100)\./.test(host) ||
                        /^203\.0\.113\./.test(host) ||
                        /^(?:22[4-9]|2[34]\d|25[0-5])\./.test(host)
                    );
                    const isPrivateIpv6 = host.includes(':') && (
                        !/^[23][0-9a-f]{3}:/i.test(host) ||
                        /^2001:(?::|0:|2:(?:0:|:)|[12][0-9a-f]:|db8:)/i.test(host) ||
                        /^2002:/i.test(host)
                    );
                    const isLocalOrPrivateHost = (
                        !host ||
                        parsed.username ||
                        parsed.password ||
                        host === 'localhost' ||
                        host.endsWith('.localhost') ||
                        host.endsWith('.local') ||
                        host.endsWith('.internal') ||
                        host.endsWith('.home.arpa') ||
                        isPrivateIpv4 ||
                        isPrivateIpv6
                    );
                    if (!isLocalOrPrivateHost) {
                        return { kind: 'resolve-remote', original: src };
                    }
                } catch (_error) {
                    // Fall through to blocked-remote for malformed URLs.
                }
            }
            return { kind: 'blocked-remote', original: src };
        }
        if (/^file:\/\//i.test(src) || isLikelyAbsoluteFsPath(src) || !hasExplicitScheme(src)) {
            return { kind: 'resolve-local', original: src };
        }
        return { kind: 'blocked', original: src };
    }

    function requestImageSrcResolution(image, src) {
        if (!image || image.tagName !== 'IMG') return;
        if (!src || typeof src !== 'string') return;
        const trimmed = src.trim();
        if (!trimmed) return;

        if (
            /^data:/i.test(trimmed) ||
            /^http:\/\//i.test(trimmed) ||
            isWebviewResourceUrl(trimmed)
        ) {
            return;
        }

        const requestId = `img-resolve-${Date.now()}-${++imageResolveRequestSeq}`;
        image.setAttribute('data-image-resolve-id', requestId);
        vscode.postMessage({
            type: 'resolveImageSrc',
            requestId,
            src: trimmed
        });
    }

    function applyImageSourcePolicy(image, rawSrc, options = {}) {
        if (!image || image.tagName !== 'IMG') return;

        const markdownPath = typeof options.markdownPath === 'string' && options.markdownPath.trim() !== ''
            ? options.markdownPath.trim()
            : (image.getAttribute('data-md-path') || '').trim();
        const source = String(rawSrc || markdownPath || '').trim();
        const classification = classifyImageSourceForEditor(source);
        const setMarkdownPath = (value) => {
            if (value && value.trim() !== '') {
                image.setAttribute('data-md-path', value.trim());
            } else {
                image.removeAttribute('data-md-path');
            }
        };

        image.removeAttribute('srcset');
        image.removeAttribute('data-image-resolve-id');
        image.removeAttribute('data-remote-image-blocked');

        if (classification.kind === 'direct') {
            image.src = classification.src;
            setMarkdownPath(markdownPath);
            return;
        }

        if (classification.kind === 'resolve-local' || classification.kind === 'resolve-remote') {
            setMarkdownPath(markdownPath || classification.original);
            image.removeAttribute('src');
            requestImageSrcResolution(image, classification.original);
            return;
        }

        if (classification.kind === 'blocked-remote') {
            setMarkdownPath(markdownPath || classification.original);
            image.src = BLOCKED_REMOTE_IMAGE_PLACEHOLDER_DATA_URL;
            image.setAttribute('data-remote-image-blocked', 'true');
            return;
        }

        setMarkdownPath(markdownPath);
        image.removeAttribute('src');
    }

    function unwrapElement(element) {
        if (!element || !element.parentNode) return;
        const parent = element.parentNode;
        while (element.firstChild) {
            parent.insertBefore(element.firstChild, element);
        }
        element.remove();
    }

    function sanitizeFragmentForEditor(root, options = {}) {
        const allowLocalImageResolution = options.allowLocalImageResolution !== false;
        const allowInternalMetadata = options.allowInternalMetadata === true;
        const sanitizeNode = (node) => {
            if (!node) return;
            if (node.nodeType === Node.COMMENT_NODE) {
                node.remove();
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return;
            }

            const element = node;
            const tag = String(element.tagName || '').toLowerCase();
            if (DROP_WITH_CONTENT_TAGS.has(tag)) {
                element.remove();
                return;
            }
            if (!SAFE_EDITOR_TAGS.has(tag)) {
                const children = Array.from(element.childNodes || []);
                unwrapElement(element);
                children.forEach((child) => sanitizeNode(child));
                return;
            }
            if (tag === 'input') {
                const inputType = (element.getAttribute('type') || '').toLowerCase();
                if (inputType !== 'checkbox') {
                    element.remove();
                    return;
                }
            }

            Array.from(element.attributes || []).forEach((attr) => {
                const attrName = String(attr.name || '').toLowerCase();
                if (!attrName) return;

                if (
                    attrName.startsWith('on') ||
                    attrName === 'style' ||
                    attrName === 'srcdoc' ||
                    attrName === 'srcset' ||
                    attrName === 'ping' ||
                    attrName === 'formaction' ||
                    attrName === 'action' ||
                    attrName === 'integrity' ||
                    attrName === 'nonce' ||
                    attrName === 'crossorigin' ||
                    attrName === 'referrerpolicy' ||
                    attrName === 'target' ||
                    attrName === 'download'
                ) {
                    element.removeAttribute(attr.name);
                    return;
                }

                if (attrName === 'href') {
                    if (tag !== 'a') {
                        element.removeAttribute(attr.name);
                        return;
                    }
                    const safeHref = sanitizeLinkHref(attr.value);
                    if (safeHref) {
                        element.setAttribute(attr.name, safeHref);
                    } else {
                        // Loaded Markdown can contain links that must not be
                        // navigable here. Keep their destination as inert data
                        // so saving unrelated edits cannot delete the link.
                        if (allowInternalMetadata) {
                            element.setAttribute('data-mdw-preserved-href', attr.value);
                        }
                        element.removeAttribute(attr.name);
                    }
                    return;
                }

                if (attrName === 'src') {
                    if (tag !== 'img') {
                        element.removeAttribute(attr.name);
                    }
                    return;
                }

                if (attrName.startsWith('data-')) {
                    if (
                        !allowInternalMetadata ||
                        !/^data-(?:md-path|mdw-[a-z0-9-]+|exclude-from-markdown)$/i.test(attrName)
                    ) {
                        element.removeAttribute(attr.name);
                    }
                    return;
                }

                if (attrName === 'class') {
                    if (!allowInternalMetadata) {
                        // Clipboard HTML is untrusted even when it carries our
                        // public marker or custom MIME name. Keep only language
                        // hints; editor UI classes can otherwise hide or delete
                        // pasted content during serialization.
                        const safeClasses = String(attr.value || '')
                            .split(/\s+/)
                            .filter((className) => /^language-[a-z0-9_-]+$/i.test(className));
                        if (safeClasses.length > 0) {
                            element.setAttribute('class', safeClasses.join(' '));
                        } else {
                            element.removeAttribute(attr.name);
                        }
                    }
                    return;
                }

                if (
                    allowInternalMetadata &&
                    attrName === 'contenteditable' &&
                    String(attr.value).toLowerCase() === 'false'
                ) {
                    return;
                }

                if (attrName === 'title' || attrName === 'lang' || attrName === 'dir') {
                    return;
                }

                if (attrName === 'id') {
                    const idValue = String(attr.value || '').trim();
                    const lowerId = idValue.toLowerCase();
                    const reservedUiIds = new Set([
                        'editor',
                        'editor-loading',
                        'editor-sync-warning',
                        'editor-scrollbar-indicator',
                        'editor-scrollbar-thumb',
                        'toc-resizer',
                        'toc-container',
                        'toc-content',
                        'toc-empty',
                        'toolbar-overflow-menu',
                        'manuldown-editor-styles',
                    ]);
                    const reservedPrefix = /^(?:editor-|toc-|toolbar-|manuldown-|transcript-)/i;
                    const existingOutsideEditor = idValue && typeof document !== 'undefined' &&
                        typeof document.getElementById === 'function'
                        ? document.getElementById(idValue)
                        : null;
                    const collidesWithChrome = Boolean(
                        existingOutsideEditor &&
                        (!editor || !editor.contains(existingOutsideEditor))
                    );
                    if (!idValue || reservedUiIds.has(lowerId) || reservedPrefix.test(idValue) || collidesWithChrome) {
                        element.removeAttribute(attr.name);
                    }
                    return;
                }

                if (tag === 'img' && (attrName === 'alt' || attrName === 'width' || attrName === 'height')) {
                    return;
                }
                if (tag === 'input' && (attrName === 'type' || attrName === 'checked' || attrName === 'disabled')) {
                    return;
                }
                if (tag === 'ol' && attrName === 'start') {
                    return;
                }
                if (tag === 'details' && attrName === 'open') {
                    return;
                }
                if ((tag === 'td' || tag === 'th') && (attrName === 'colspan' || attrName === 'rowspan' || attrName === 'align')) {
                    return;
                }
                if (tag === 'th' && attrName === 'scope') {
                    const scopeValue = String(attr.value || '').trim().toLowerCase();
                    if (scopeValue === 'row' || scopeValue === 'col' || scopeValue === 'rowgroup' || scopeValue === 'colgroup') {
                        element.setAttribute('scope', scopeValue);
                        return;
                    }
                    element.removeAttribute(attr.name);
                    return;
                }
                if ((tag === 'col' || tag === 'colgroup') && (attrName === 'span' || attrName === 'width')) {
                    return;
                }

                element.removeAttribute(attr.name);
            });

            Array.from(element.childNodes || []).forEach((child) => sanitizeNode(child));

            if (tag === 'a') {
                const insideCode = Boolean(element.parentElement?.closest?.('pre, code'));
                if (insideCode || (!element.hasAttribute('href') &&
                    !(allowInternalMetadata && element.hasAttribute('data-mdw-preserved-href')))) {
                    unwrapElement(element);
                    return;
                }
            }

            if (tag === 'img') {
                const originalSrc = element.getAttribute('src') || element.getAttribute('data-md-path') || '';
                const classification = classifyImageSourceForEditor(originalSrc);
                if (classification.kind === 'resolve-local' && !allowLocalImageResolution) {
                    const replacement = options.onRemovedLocalImage?.(element);
                    if (replacement) element.replaceWith(replacement);
                    else element.remove();
                    return;
                }
                applyImageSourcePolicy(
                    element,
                    originalSrc,
                    {
                        markdownPath: element.getAttribute('data-md-path') || ''
                    }
                );
            }
        };

        Array.from(root.childNodes || []).forEach((child) => sanitizeNode(child));
    }

    function createSanitizedContainerFromHtml(rawHtml, options = {}) {
        const template = document.createElement('template');
        template.innerHTML = typeof rawHtml === 'string' ? rawHtml : '';
        sanitizeFragmentForEditor(template.content, options);
        const container = document.createElement('div');
        container.appendChild(template.content);
        return container;
    }

    function normalizeLoadedEditorBoundaryWhitespace(container) {
        if (!container) return;

        // marked formats its output with line feeds between top-level blocks. If
        // those formatting nodes reach contenteditable, Chromium can place the
        // caret in them even though they have no visible representation.
        const isFormattingWhitespace = (node) =>
            node.nodeType === Node.TEXT_NODE &&
            /^[\t\r\n ]*$/.test(node.textContent || '');
        Array.from(container.childNodes || []).forEach((node) => {
            if (isFormattingWhitespace(node)) {
                node.remove();
            }
        });

        // The same line feeds sit between the children of lists, quotes and
        // tables, and around the block children of a loose list item. Inside a
        // list item, whitespace next to inline content is real text.
        const blockTags = new Set([
            'P', 'DIV', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR',
            'H1', 'H2', 'H3', 'H4', 'H5', 'H6'
        ]);
        const isBlockOrEdge = (node) => !node ||
            (node.nodeType === Node.ELEMENT_NODE && blockTags.has(node.tagName));
        container.querySelectorAll('ul, ol, li, blockquote, table, thead, tbody, tfoot, tr').forEach((element) => {
            if (element.closest('pre')) return;
            Array.from(element.childNodes).forEach((node) => {
                if (!isFormattingWhitespace(node)) return;
                if (element.tagName === 'LI') {
                    const prev = node.previousSibling;
                    const next = node.nextSibling;
                    if (!isBlockOrEdge(prev) || !isBlockOrEdge(next) || (!prev && !next)) return;
                }
                node.remove();
            });
        });

        // A Markdown file may end in two spaces (the hard-break marker without a
        // following line). marked keeps those spaces as an invisible text suffix.
        // Remove only the terminal ASCII whitespace on load; whitespace inside
        // code is document content and must remain untouched.
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
        let lastTextNode = null;
        let textNode;
        while (textNode = walker.nextNode()) {
            lastTextNode = textNode;
        }

        if (lastTextNode && !lastTextNode.parentElement?.closest('pre, code')) {
            const raw = lastTextNode.textContent || '';
            const normalized = raw.replace(/[\t ]+$/, '');
            if (normalized !== raw) {
                lastTextNode.textContent = normalized;
            }
        }
    }

    function stripEditorControlCharacters(root = editor, options = {}) {
        if (!root) return false;
        const selection = options.preserveSelection === false ? null : window.getSelection();
        const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        const startInfo = range ? { node: range.startContainer, offset: range.startOffset } : null;
        const endInfo = range ? { node: range.endContainer, offset: range.endOffset } : null;

        const adjustedOffset = (text, offset, anchorOffset) => {
            const safeOffset = Math.max(0, Math.min(offset, text.length));
            return Math.max(0, safeOffset - (anchorOffset < safeOffset ? 1 : 0));
        };

        let changed = false;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const textNodes = [];
        let node;
        while (node = walker.nextNode()) {
            textNodes.push(node);
        }

        textNodes.forEach((textNode) => {
            const raw = textNode.textContent || '';
            const anchorOffset = domUtils.getCaretAnchorOffset(textNode);
            if (anchorOffset < 0) {
                delete textNode.mdwCaretAnchor;
                return;
            }
            const newInlineCode = textNode.parentElement?.closest('code[data-is-new="true"]');
            if (newInlineCode && !newInlineCode.closest('pre') &&
                domUtils.getTextWithoutCaretAnchors(newInlineCode) === '') {
                // Keep empty toolbar insertions editable while editing other blocks,
                // so returning from a list still has a real text position to type in.
                // Chromium moves typing outside a code span with no text anchor.
                return;
            }
            if (startInfo && startInfo.node === textNode) {
                startInfo.offset = adjustedOffset(raw, startInfo.offset, anchorOffset);
            }
            if (endInfo && endInfo.node === textNode) {
                endInfo.offset = adjustedOffset(raw, endInfo.offset, anchorOffset);
            }
            textNode.textContent = raw.slice(0, anchorOffset) + raw.slice(anchorOffset + 1);
            delete textNode.mdwCaretAnchor;
            changed = true;
        });

        if (changed && selection && range && startInfo?.node?.isConnected && endInfo?.node?.isConnected) {
            try {
                const nextRange = document.createRange();
                const startLength = startInfo.node.nodeType === Node.TEXT_NODE
                    ? (startInfo.node.textContent || '').length
                    : (startInfo.node.childNodes ? startInfo.node.childNodes.length : 0);
                const endLength = endInfo.node.nodeType === Node.TEXT_NODE
                    ? (endInfo.node.textContent || '').length
                    : (endInfo.node.childNodes ? endInfo.node.childNodes.length : 0);
                nextRange.setStart(startInfo.node, Math.min(startInfo.offset, startLength));
                nextRange.setEnd(endInfo.node, Math.min(endInfo.offset, endLength));
                selection.removeAllRanges();
                selection.addRange(nextRange);
            } catch (_error) {
                // If the browser normalized the selection meanwhile, keep its native selection.
            }
        }

        return changed;
    }

    function stripListPlaceholderCharactersFromTextNode(textNode) {
        if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return false;
        if (textNode.parentElement?.closest('[data-mdw-source-zero-width="true"]')) return false;

        const raw = textNode.textContent || '';
        const cleaned = raw.replace(/\u00A0/g, '');
        if (cleaned === raw) return false;

        // Reassigning textContent resets Chromium's caret to the beginning of the
        // text node. Empty list items contain an NBSP placeholder, so the first
        // IME result used to become "\u00A0動物" and cleaning that placeholder
        // moved the caret in front of the converted text. Preserve offsets while
        // removing the placeholder after composition has finished.
        const selection = window.getSelection();
        const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        const selectionIsInTextNode = !!(
            range &&
            range.startContainer === textNode &&
            range.endContainer === textNode
        );
        const adjustOffset = (offset) =>
            raw.slice(0, Math.max(0, Math.min(offset, raw.length)))
                .replace(/\u00A0/g, '')
                .length;
        const startOffset = selectionIsInTextNode ? adjustOffset(range.startOffset) : 0;
        const endOffset = selectionIsInTextNode ? adjustOffset(range.endOffset) : 0;

        textNode.textContent = cleaned;

        if (selectionIsInTextNode && textNode.isConnected) {
            try {
                const nextRange = document.createRange();
                nextRange.setStart(textNode, Math.min(startOffset, cleaned.length));
                nextRange.setEnd(textNode, Math.min(endOffset, cleaned.length));
                selection.removeAllRanges();
                selection.addRange(nextRange);
            } catch (_error) {
                // Keep the cleaned text if the browser changed the selection meanwhile.
            }
        }

        return true;
    }

    function replaceEditorContentFromHtml(rawHtml) {
        if (!editor) return;
        stopManualPointerSelection();
        if (cursorManager && typeof cursorManager.clearInlineCodeBoundaryState === 'function') {
            cursorManager.clearInlineCodeBoundaryState();
        }
        // This HTML was generated by the extension host for the current
        // document, so its source-preservation and editor metadata is trusted.
        // Every clipboard path keeps the default (false) policy above.
        const sanitizedContainer = createSanitizedContainerFromHtml(rawHtml, {
            allowInternalMetadata: true
        });
        normalizeLoadedEditorBoundaryWhitespace(sanitizedContainer);
        while (editor.firstChild) {
            editor.removeChild(editor.firstChild);
        }
        while (sanitizedContainer.firstChild) {
            editor.appendChild(sanitizedContainer.firstChild);
        }
        stripEditorControlCharacters(editor, { preserveSelection: false });
        assignStableHeadingIds(editor.querySelectorAll('h1, h2, h3, h4, h5, h6'));
        footnoteManager.cancelPendingDelete();
        footnoteManager.refresh();
        inlineTocManager.refresh();
        calloutManager.refresh();
        // The formula being edited, if any, was replaced with the document.
        mathManager.dismissEditor();
    }

    function setEditorLoadFailureState(failed) {
        editorLoadFailed = failed === true;
        editor.contentEditable = editorLoadFailed ? 'false' : 'true';
        if (editorLoadFailed) {
            editor.setAttribute('aria-readonly', 'true');
        } else {
            editor.removeAttribute('aria-readonly');
        }

        document.querySelectorAll('.toolbar button').forEach((button) => {
            if (editorLoadFailed) {
                if (!button.disabled) {
                    button.dataset.disabledForLoadError = 'true';
                    button.disabled = true;
                }
            } else if (button.dataset.disabledForLoadError === 'true') {
                delete button.dataset.disabledForLoadError;
                button.disabled = false;
            }
        });
    }

    function reapplyImageSecurityPolicy(root = editor) {
        if (!root || !root.querySelectorAll) return;
        root.querySelectorAll('img').forEach((image) => {
            const preferredSource = image.getAttribute('data-md-path') || image.getAttribute('src') || image.currentSrc || '';
            applyImageSourcePolicy(image, preferredSource, {
                markdownPath: image.getAttribute('data-md-path') || ''
            });
        });
    }

    function isImportableImageUri(rawSrc) {
        const src = String(rawSrc || '').trim();
        if (!src) return false;
        if (/^data:image\//i.test(src)) return true;
        if (isWebviewResourceUrl(src)) return false;
        if (settingsState.allowRemoteImageImport && /^https:\/\//i.test(src)) return true;
        return false;
    }

    function hideImageResizeOverlaySafely() {
        try {
            hideImageResizeOverlay();
        } catch (_e) {
            // noop
        }
    }

    const IMAGE_RESIZE_ACTIVE_CLASS = 'md-image-resize-active';

    function clearImageResizeActiveClass(image = null) {
        if (image?.classList?.contains(IMAGE_RESIZE_ACTIVE_CLASS)) {
            image.classList.remove(IMAGE_RESIZE_ACTIVE_CLASS);
            if (image.getAttribute('class') === '') {
                image.removeAttribute('class');
            }
        }
        editor?.querySelectorAll?.(`img.${IMAGE_RESIZE_ACTIVE_CLASS}`).forEach((candidate) => {
            candidate.classList.remove(IMAGE_RESIZE_ACTIVE_CLASS);
            if (candidate.getAttribute('class') === '') {
                candidate.removeAttribute('class');
            }
        });
    }

    function hideImageResizeOverlay() {
        if (imageResizeState && typeof imageResizeState.cancel === 'function') {
            imageResizeState.cancel();
        }
        if (imageResizeOverlay) {
            imageResizeOverlay.style.display = 'none';
        }
        clearImageResizeActiveClass(activeResizeImage);
        activeResizeImage = null;
        imageResizeState = null;
        document.body.classList.remove('image-resizing');
    }

    function isIgnorableEditorTextValue(value) {
        return (value || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim() === '';
    }

    function isRenderableEditorNode(node) {
        if (!node) return false;
        if (node.nodeType === Node.TEXT_NODE) {
            return !isIgnorableEditorTextValue(node.textContent || '');
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }
        const element = node;
        if (element.getAttribute?.('data-exclude-from-markdown') === 'true') {
            return false;
        }
        if (element.classList?.contains('md-table-insert-line')) {
            return false;
        }
        if (element.getAttribute?.('aria-hidden') === 'true') {
            return false;
        }
        if (element.tagName === 'BR') {
            return false;
        }
        if (
            element.tagName === 'HR' ||
            element.tagName === 'IMG' ||
            element.tagName === 'TABLE' ||
            element.tagName === 'UL' ||
            element.tagName === 'OL' ||
            element.tagName === 'BLOCKQUOTE' ||
            element.tagName === 'PRE' ||
            element.tagName === 'INPUT' ||
            element.getAttribute('data-mdw-toc') === 'true'
        ) {
            return true;
        }
        return Array.from(element.childNodes || []).some((child) => isRenderableEditorNode(child));
    }

    function isEditorEffectivelyEmpty() {
        if (!editor) return true;
        return !Array.from(editor.childNodes || []).some((node) => isRenderableEditorNode(node));
    }

    function clearEditorContentAndPlaceCaret(selectionOverride = null) {
        if (!editor) return false;
        while (editor.firstChild) {
            editor.removeChild(editor.firstChild);
        }
        const selection = selectionOverride || window.getSelection();
        if (!selection) return true;
        placeCollapsedCaret(selection, editor, 0);
        return true;
    }

    function hasMeaningfulContentForSelectionBoundary(node, options = null) {
        if (!node) return false;
        if (node.nodeType === Node.TEXT_NODE) {
            return !isIgnorableEditorTextValue(node.textContent || '');
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }

        const element = node;
        if (element.getAttribute?.('data-exclude-from-markdown') === 'true') {
            return false;
        }
        if (element.classList?.contains('md-table-insert-line')) {
            return false;
        }
        if (options?.ignoreCalloutTitle && element.classList?.contains('mdw-callout-title')) {
            return false;
        }
        if (element.getAttribute?.('aria-hidden') === 'true') {
            return false;
        }
        if (element.tagName === 'BR') {
            return false;
        }
        if (
            element.tagName === 'IMG' ||
            element.tagName === 'HR' ||
            element.tagName === 'TABLE' ||
            element.tagName === 'PRE' ||
            element.tagName === 'INPUT' ||
            element.getAttribute('data-mdw-toc') === 'true' ||
            element.hasAttribute?.('data-mdw-math')
        ) {
            return true;
        }
        return Array.from(element.childNodes || []).some((child) =>
            hasMeaningfulContentForSelectionBoundary(child, options)
        );
    }

    function rangeContainsRenderableContent(range, options = null) {
        if (!range) return false;
        try {
            const fragment = range.cloneContents();
            return Array.from(fragment.childNodes || []).some((node) =>
                hasMeaningfulContentForSelectionBoundary(node, options)
            );
        } catch (_e) {
            const text = (range.toString() || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
            return text !== '';
        }
    }

    function isRangeCoveringEntireEditor(range) {
        if (!range || range.collapsed || !editor) return false;
        try {
            if (range.commonAncestorContainer !== editor && !editor.contains(range.commonAncestorContainer)) {
                return false;
            }
            const commonElement = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
                ? range.commonAncestorContainer
                : range.commonAncestorContainer.parentElement;
            const insideSingleCalloutContent = !!commonElement?.closest?.('.mdw-callout-content');
            const boundaryOptions = insideSingleCalloutContent ? null : { ignoreCalloutTitle: true };

            const beforeRange = document.createRange();
            beforeRange.setStart(editor, 0);
            beforeRange.setEnd(range.startContainer, range.startOffset);
            if (rangeContainsRenderableContent(beforeRange, boundaryOptions)) {
                return false;
            }

            const afterRange = document.createRange();
            afterRange.setStart(range.endContainer, range.endOffset);
            afterRange.setEnd(editor, editor.childNodes.length);
            if (rangeContainsRenderableContent(afterRange, boundaryOptions)) {
                return false;
            }

            return true;
        } catch (_e) {
            return false;
        }
    }

    function isEmptyBlockquoteShell(blockquote) {
        if (!blockquote || blockquote.tagName !== 'BLOCKQUOTE') return false;
        const normalizedText = (blockquote.textContent || '').replace(/[\u200B\u2060\u00A0\uFEFF]/g, '').trim();
        if (normalizedText !== '') return false;
        const hasStructuralContent = !!blockquote.querySelector('img, hr, table, pre, ul, ol, input');
        if (hasStructuralContent) return false;
        return true;
    }

    function clearEditorIfOnlyEmptyBlockquoteShell(selectionOverride = null) {
        if (!editor) return false;
        const topLevelNonWhitespaceNodes = Array.from(editor.childNodes || []).filter((node) => {
            if (!node) return false;
            if (node.nodeType === Node.TEXT_NODE) {
                return !isIgnorableEditorTextValue(node.textContent || '');
            }
            return node.nodeType === Node.ELEMENT_NODE;
        });
        if (topLevelNonWhitespaceNodes.length !== 1) return false;
        const onlyNode = topLevelNonWhitespaceNodes[0];
        if (onlyNode.nodeType !== Node.ELEMENT_NODE || onlyNode.tagName !== 'BLOCKQUOTE') {
            return false;
        }
        if (!isEmptyBlockquoteShell(onlyNode)) {
            return false;
        }
        return clearEditorContentAndPlaceCaret(selectionOverride);
    }

    function getEditorScrollbarMetrics() {
        if (!editor) return null;
        const clientHeight = editor.clientHeight;
        const scrollHeight = editor.scrollHeight;
        if (clientHeight <= 0 || scrollHeight <= clientHeight + 1) {
            return null;
        }
        const thumbHeight = Math.max(24, Math.round((clientHeight / scrollHeight) * clientHeight));
        const maxThumbTop = Math.max(0, clientHeight - thumbHeight);
        const maxScrollTop = Math.max(1, scrollHeight - clientHeight);
        return { thumbHeight, maxThumbTop, maxScrollTop };
    }

    function applyScrollFromThumbPosition(rawThumbTop, metrics) {
        if (!editor || !metrics) return;
        const thumbTop = Math.max(0, Math.min(metrics.maxThumbTop, rawThumbTop));
        const scrollRatio = metrics.maxThumbTop > 0 ? thumbTop / metrics.maxThumbTop : 0;
        editor.scrollTop = Math.round(scrollRatio * metrics.maxScrollTop);
        scheduleEditorOverflowStateUpdate();
    }

    function updateEditorPlaceholderState() {
        if (!editor) return;
        // The IME owns its text nodes and selection until compositionend.
        // Updating only the class keeps the placeholder out of that text.
        editor.classList.toggle('is-empty', !isComposing && isEditorEffectivelyEmpty());
    }

    function updateEditorOverflowState() {
        if (!editor) return;
        updateEditorPlaceholderState();

        const metrics = getEditorScrollbarMetrics();
        const hasOverflow = !!metrics;
        editor.classList.toggle('has-overflow', hasOverflow);

        if (!editorScrollbarIndicator || !editorScrollbarThumb) return;

        const needsIndicator = hasOverflow;
        editorScrollbarIndicator.classList.toggle('visible', needsIndicator);
        if (!needsIndicator || !metrics) return;

        const scrollRatio = Math.max(0, Math.min(1, editor.scrollTop / metrics.maxScrollTop));
        const thumbTop = Math.round(scrollRatio * metrics.maxThumbTop);
        editorScrollbarThumb.style.height = `${metrics.thumbHeight}px`;
        editorScrollbarThumb.style.transform = `translateY(${thumbTop}px)`;
    }

    function scheduleEditorOverflowStateUpdate() {
        if (overflowStateRaf !== null) return;
        overflowStateRaf = requestAnimationFrame(() => {
            overflowStateRaf = null;
            updateEditorOverflowState();
        });
    }


    const syncBodySettings = () => {
        document.body.dataset.tocEnabled = settingsState.tocEnabled ? 'true' : 'false';
        document.body.dataset.listDashStyle = settingsState.listDashStyle ? 'true' : 'false';
        document.body.dataset.platform = isMac ? 'mac' : 'other';
    };
    syncBodySettings();
    document.body.dataset.tocVisible = 'false';

    // A body limit set by dragging only fits this editor's width, and a
    // collapsed panel is a choice for this editor, so both live in the
    // Webview state (kept while the tab is hidden), not in the shared
    // settings.
    const storedPanelState = vscode.getState() || {};
    const readBodyMinWidth = width => Number.isFinite(width) && width >= 0 ? Math.round(width) : null;
    const outlineLayout = {
        preferredWidth: normalizeTocPanelWidth(initialSettings.tocPanelWidth),
        bodyMinWidth: readBodyMinWidth(storedPanelState.tocBodyMinWidth),
        collapsed: storedPanelState.tocCollapsed === true
    };
    const transcriptLayout = {
        preferredWidth: normalizeTocPanelWidth(storedPanelState.transcriptPanelWidth, TRANSCRIPT_PANEL_DEFAULT_WIDTH),
        bodyMinWidth: readBodyMinWidth(storedPanelState.transcriptBodyMinWidth),
        collapsed: storedPanelState.transcriptCollapsed === true
    };
    let panelLayout = outlineLayout;

    const savePanelLayout = (widthChanged = false) => {
        const state = vscode.getState() || {};
        if (panelLayout === transcriptLayout) {
            vscode.setState({ ...state, transcriptPanelWidth: panelLayout.preferredWidth,
                transcriptBodyMinWidth: panelLayout.bodyMinWidth, transcriptCollapsed: panelLayout.collapsed });
        } else {
            vscode.setState({ ...state, tocBodyMinWidth: panelLayout.bodyMinWidth, tocCollapsed: panelLayout.collapsed });
            if (widthChanged) vscode.postMessage({ type: 'tocPanelWidthChanged', width: panelLayout.preferredWidth });
        }
    };

    // The editor spans the Webview: the width editor.css reads as 100vw.
    // Reading it from the window never forces a layout.
    const getTocLayoutContainerWidth = () => window.innerWidth;

    // editor.css narrows the preferred width to what the editor width allows
    // (see TocPanelLayout.js), so the panel follows the editor edge in the
    // same layout as the body.
    // A collapsed panel keeps its chosen width to come back to.
    const getTocPreferredWidth = () => (panelLayout.collapsed ? 0 : panelLayout.preferredWidth);

    const applyTocPanelWidth = () => {
        document.body.style.setProperty('--toc-preferred-width', `${getTocPreferredWidth()}px`);
        document.body.style.setProperty('--toc-body-min-width', `${getTocBodyMinWidth(panelLayout.bodyMinWidth)}px`);
    };
    applyTocPanelWidth();

    const getRenderedTocPanelWidth = () =>
        fitTocPanelWidth(getTocLayoutContainerWidth(), getTocPreferredWidth(), panelLayout.bodyMinWidth);

    // Applies a width chosen by dragging or with the keyboard, which also
    // opens a collapsed panel. When that leaves the body narrower than
    // TOC_BODY_MIN_WIDTH, a lower body limit keeps the panel at the chosen
    // width.
    const setTocPanelWidthFromUser = (width) => {
        const nextWidth = normalizeTocPanelWidth(width);
        if (panelLayout.collapsed && nextWidth === 0) {
            return false;
        }
        const nextBodyMinWidth = fitTocBodyMinWidth(getTocLayoutContainerWidth(), nextWidth);
        if (
            !panelLayout.collapsed &&
            nextWidth === panelLayout.preferredWidth &&
            nextBodyMinWidth === panelLayout.bodyMinWidth
        ) {
            return false;
        }
        panelLayout.collapsed = false;
        panelLayout.preferredWidth = nextWidth;
        panelLayout.bodyMinWidth = nextBodyMinWidth;
        applyTocPanelWidth();
        scheduleEditorOverflowStateUpdate();
        return true;
    };

    // Only the editor width releases the body limit: a settings echo of an
    // older width must not drop the limit of a newer one. Releasing it never
    // changes the layout.
    const releaseTocBodyMinWidthIfWide = () => {
        const nextBodyMinWidth = releaseTocBodyMinWidth(
            getTocLayoutContainerWidth(),
            panelLayout.preferredWidth,
            panelLayout.bodyMinWidth
        );
        if (nextBodyMinWidth === panelLayout.bodyMinWidth) return;
        panelLayout.bodyMinWidth = nextBodyMinWidth;
        applyTocPanelWidth();
        savePanelLayout();
    };
    releaseTocBodyMinWidthIfWide();

    // While the editor is resized, positions derived from the panel width
    // skip the transitions that animate reveals and settings changes. The
    // resize event comes before the frame's layout, so none of them starts.
    let tocResizeSettleTimeout = null;
    window.addEventListener('resize', () => {
        document.body.classList.add('toc-fitting');
        clearTimeout(tocResizeSettleTimeout);
        tocResizeSettleTimeout = setTimeout(() => {
            tocResizeSettleTimeout = null;
            document.body.classList.remove('toc-fitting');
        }, 200);
        releaseTocBodyMinWidthIfWide();
    });

    // Double-clicking the panel edge collapses the panel or brings it back
    // (see toggleTocPanelCollapsed). It switches at once, without the
    // transitions on positions derived from the panel width.
    const toggleTocPanel = () => {
        const previousWidth = panelLayout.preferredWidth;
        const next = toggleTocPanelCollapsed({
            ...panelLayout,
            containerWidth: getTocLayoutContainerWidth()
        }, panelLayout === transcriptLayout ? TRANSCRIPT_PANEL_DEFAULT_WIDTH : TOC_PANEL_DEFAULT_WIDTH);
        Object.assign(panelLayout, next);

        document.body.classList.add('toc-fitting');
        applyTocPanelWidth();
        void document.body.offsetWidth;
        if (tocResizeSettleTimeout === null) {
            document.body.classList.remove('toc-fitting');
        }
        scheduleEditorOverflowStateUpdate();
        savePanelLayout(panelLayout.preferredWidth !== previousWidth);
    };

    const isTocVisible = () => document.body.dataset.tocVisible === 'true';

    const syncToolbarBulletLabel = () => {
        const ulBtn = document.querySelector('.toolbar-btn[data-command="ul"]');
        if (ulBtn) {
            const label = settingsState.listDashStyle ? 'Dash List' : 'Bullet List';
            ulBtn.textContent = settingsState.listDashStyle ? '–' : '•';
            ulBtn.title = label;
            ulBtn.setAttribute('aria-label', label);
        }
    };

    // 目次要素
    const tocContainer = document.getElementById('toc-container');
    const tocContent = document.getElementById('toc-content');
    const tocEmpty = document.getElementById('toc-empty');
    const tocResizer = document.getElementById('toc-resizer');
    const editorScrollbarIndicator = document.getElementById('editor-scrollbar-indicator');
    const editorScrollbarThumb = document.getElementById('editor-scrollbar-thumb');

    // モジュールのインスタンスを作成
    const domUtils = new DOMUtils(editor);
    const stateManager = new StateManager(editor, vscode, {
        // History must ignore syntax spans, table wrappers, selection classes and
        // other reconstructed UI. Treat only Markdown-relevant HTML as an edit.
        getComparableHtml: () => domUtils.getCleanedHTML({ historyComparable: true }),
        // Typing is grouped into word-sized steps (TypingUndoGroup), so allow
        // more of them; the byte cap still bounds memory on large documents.
        maxHistorySize: 500
    });
    const typingUndoGroup = new TypingUndoGroup();
    const codeBlockGapManager = new CodeBlockGapManager(editor);
    const cursorManager = new CursorManager(editor, domUtils, {
        moveToCodeBlockGap: (pre, direction, selection) =>
            codeBlockGapManager.moveToGap(pre, direction, selection),
        revealMathSource: (pre) => codeBlockManager.revealMathSource(pre),
        focusFrontMatterControl: (pre) => focusFrontMatterToggle(pre),
        moveAcrossFootnoteReference: (selection, direction) =>
            inlineTocManager.moveAcross(selection, direction) ||
            opaqueSourceManager.moveAcross(selection, direction) ||
            footnoteManager.moveAcrossBackref(selection, direction) ||
            footnoteManager.moveAcrossReference(selection, direction) ||
            mathManager.moveAcrossFormula(selection, direction)
    });
    const listManager = new ListManager(editor, domUtils, { deferCaretPlacement });
    const markdownConverter = new MarkdownConverter(editor, domUtils, {
        applyImageSourcePolicy,
        beforeChange: () => { typingUndoGroup.break(); stateManager.saveState(); },
        afterChange: () => { stateManager.commitStateAfterChange(); }
    });
    const codeBlockManager = new CodeBlockManager(editor, cursorManager, vscode, {
        shouldSuppressKeydownNav: (direction) => shouldSuppressKeydownNav(direction),
        recordCtrlNavHandled: (direction, fromCommand) => recordCtrlNavHandled(direction, fromCommand),
        beforeChange: () => { typingUndoGroup.break(); stateManager.saveState(); },
        getFrontMatterCollapsedByDefault: () => settingsState.frontMatterCollapsedByDefault !== false,
        moveBelowCollapsedFrontMatter: (pre) => moveCursorBelowCollapsedFrontMatter(pre),
        deleteFrontMatterBlock: (pre) => {
            if (!pre || !editor.contains(pre) || !pre.hasAttribute('data-mdw-front-matter')) return false;
            const selection = window.getSelection();
            if (!selection) return false;
            typingUndoGroup.break();
            stateManager.saveState();
            focusEditorWithoutScroll();
            deleteCodeBlock(pre, selection);
            stateManager.commitStateAfterChange();
            notifyChangeImmediate();
            return true;
        }
    });
    const mermaidViewer = new MermaidViewer(editor, {
        isMac,
        shouldSuppressKeydownNav: (direction) => shouldSuppressKeydownNav(direction),
        recordCtrlNavHandled: (direction, fromCommand) => recordCtrlNavHandled(direction, fromCommand),
    });
    const tocManager = new TableOfContentsManager(editor, tocContainer, tocContent, tocEmpty, {
        enabled: settingsState.tocEnabled,
        maxLevel: settingsState.tocMaxLevel,
        scrollDuration: TOC_SCROLL_DURATION_MS
    });
    function placeCaretAtEditorStart(selectionOverride = null) {
        if (!editor) return false;
        const selection = selectionOverride || window.getSelection();
        if (!selection) return false;
        const firstBlock = Array.from(editor.children).find(child =>
            !child.classList?.contains('md-table-insert-line') &&
            child.getAttribute?.('data-exclude-from-markdown') !== 'true' &&
            child.getAttribute?.('contenteditable') !== 'false'
        );
        if (firstBlock && firstBlock.tagName === 'PRE' &&
            firstBlock.getAttribute('data-front-matter-collapsed') === 'true') {
            return focusFrontMatterToggle(firstBlock);
        }
        const target = firstBlock
            ? (getPreferredFirstTextNodeForElement(firstBlock) || firstBlock)
            : editor;
        placeCollapsedCaret(selection, target, 0);
        return true;
    }

    function restoreFocusToEditor() {
        const selection = window.getSelection();
        const savedSelection = lastEditorSelection;
        const hadSelectionInEditor = Boolean(
            selection && selection.rangeCount > 0 &&
            selection.anchorNode && selection.focusNode &&
            editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)
        );
        const existingRange = hadSelectionInEditor ? selection.getRangeAt(0).cloneRange() : null;
        focusEditorWithoutScroll();
        if (selection) {
            if (existingRange && editor.contains(existingRange.startContainer) && editor.contains(existingRange.endContainer)) {
                selection.removeAllRanges();
                selection.addRange(existingRange);
            } else if (savedSelection &&
                editor.contains(savedSelection.anchorNode) &&
                editor.contains(savedSelection.focusNode)) {
                try {
                    selection.setBaseAndExtent(
                        savedSelection.anchorNode,
                        savedSelection.anchorOffset,
                        savedSelection.focusNode,
                        savedSelection.focusOffset
                    );
                } catch {
                    placeCaretAtEditorStart(selection);
                }
            } else {
                placeCaretAtEditorStart(selection);
            }
        }
        syncCheckboxCaretIndicatorNow();
        syncMarkdownCopyFocus();
    }

    let activeSidePanel = null;
    const syncSidePanelChrome = (nextView) => {
        activeSidePanel = nextView;
        const toolVisible = Boolean(nextView);
        document.body.dataset.transcriptVisible = String(nextView === 'transcription');
        document.body.dataset.backlinksVisible = String(nextView === 'backlinks');
        tocContent.hidden = toolVisible;
        panelLayout = toolVisible ? transcriptLayout : outlineLayout;
        applyTocPanelWidth();
        releaseTocBodyMinWidthIfWide();
        tocManager.setToolPanelVisible(toolVisible);
        scheduleEditorOverflowStateUpdate();
        vscode.setState({
            ...vscode.getState(),
            transcriptView: nextView === 'transcription',
            sidePanelView: nextView,
        });
    };
    const ensureToolPanelOpenLayout = () => {
        const { collapsed, preferredWidth, bodyMinWidth } = transcriptLayout;
        transcriptLayout.collapsed = false;
        transcriptLayout.preferredWidth = preferredWidth || TRANSCRIPT_PANEL_DEFAULT_WIDTH;
        // An explicit open gives the side panel controls room even in a narrow group.
        const containerWidth = getTocLayoutContainerWidth();
        const openWidth = Math.min(transcriptLayout.preferredWidth, TRANSCRIPT_PANEL_MIN_OPEN_WIDTH,
            Math.round(containerWidth * 0.6));
        if (fitTocPanelWidth(containerWidth, transcriptLayout.preferredWidth, bodyMinWidth) < openWidth) {
            transcriptLayout.bodyMinWidth = fitTocBodyMinWidth(containerWidth, openWidth);
        }
        return collapsed || preferredWidth !== transcriptLayout.preferredWidth || bodyMinWidth !== transcriptLayout.bodyMinWidth;
    };
    const sidePanelSwitcher = new SidePanelSwitcher({
        getActiveView: () => activeSidePanel,
        onSelect: (view, { focus } = {}) => {
            if (view === 'backlinks') {
                revealBacklinks({ load: true, focus });
            } else if (view === 'transcription') {
                revealTranscription({ load: transcriptPanel.phase === 'idle', focus });
            }
        },
    });
    const transcriptPanel = new TranscriptPanel(vscode, visible => {
        sidePanelSwitcher.close();
        if (visible) {
            if (activeSidePanel === 'backlinks') backlinksPanel.show(false, { notify: false });
            syncSidePanelChrome('transcription');
        } else if (activeSidePanel === 'transcription') {
            syncSidePanelChrome(null);
        }
    }, revealTranscription, restoreFocusToEditor, {
        dateFormat: settingsState.dateFormat,
        isSwitcherOpen: () => sidePanelSwitcher.isOpen(),
        closeSwitcher: () => sidePanelSwitcher.close(),
        onPhaseChange: phase => sidePanelSwitcher.setRecordingPhase(phase),
    });
    const backlinksPanel = new BacklinksPanel(vscode, visible => {
        sidePanelSwitcher.close();
        if (visible) {
            if (activeSidePanel === 'transcription') transcriptPanel.show(false, false, { notify: false });
            syncSidePanelChrome('backlinks');
        } else if (activeSidePanel === 'backlinks') {
            syncSidePanelChrome(null);
        }
    }, revealBacklinks, restoreFocusToEditor, {
        isSwitcherOpen: () => sidePanelSwitcher.isOpen(),
        closeSwitcher: () => sidePanelSwitcher.close(),
        onAvailabilityChange: () => toolbarManager.updateToolbarState(),
    });
    function revealTranscription({ load = true, focus = true } = {}) {
        sidePanelSwitcher.close();
        const layoutChanged = ensureToolPanelOpenLayout();
        if (activeSidePanel === 'backlinks') backlinksPanel.show(false, { notify: false });
        transcriptPanel.show(true, load, { notify: false });
        syncSidePanelChrome('transcription');
        if (layoutChanged) savePanelLayout();
        if (focus) transcriptPanel.focusPanel();
    }
    function revealBacklinks({ load = true, focus = true } = {}) {
        sidePanelSwitcher.close();
        const layoutChanged = ensureToolPanelOpenLayout();
        if (activeSidePanel === 'transcription') transcriptPanel.show(false, false, { notify: false });
        backlinksPanel.show(true, { load, notify: false });
        syncSidePanelChrome('backlinks');
        if (layoutChanged) savePanelLayout();
        if (focus) backlinksPanel.focusPanel();
    }
    const inlineTocManager = new InlineTocManager(editor, {
        isMac,
        isComposing: () => isComposing || compositionUpdateGate.composing,
        shouldSuppressKeydownNav: (direction) => shouldSuppressKeydownNav(direction),
        recordCtrlNavHandled: (direction, fromCommand) => recordCtrlNavHandled(direction, fromCommand),
        getCaretRect: range => cursorManager._getCaretRect(range),
        beforeChange: () => { typingUndoGroup.break(); stateManager.saveState(); },
        onChange: () => { notifyChange(); stateManager.commitStateAfterChange(); },
        onNavigate: (href) => {
            const heading = Array.from(editor.querySelectorAll('h1, h2, h3, h4, h5, h6'))
                .find(node => `#${node.id}` === href);
            if (heading) {
                focusEditorWithoutScroll();
                const selection = window.getSelection();
                if (selection) placeCollapsedCaret(selection, heading, 0);
                tocManager.scrollToHeading(heading);
            }
        }
    });
    const opaqueSourceManager = new OpaqueSourceManager(editor, {
        isMac,
        getCaretRect: range => cursorManager._getCaretRect(range),
        beforeChange: () => { typingUndoGroup.break(); stateManager.saveState(); },
        onChange: () => { notifyChange(); stateManager.commitStateAfterChange(); },
        moveToBlockGap: (block, direction, selection, allowLabelSelection) =>
            codeBlockGapManager.moveToGap(block, direction, selection, allowLabelSelection),
        placeBesideBlock: (block, direction, selection) => {
            const before = direction === 'up' || direction === 'backward';
            let sibling = before ? getPreviousElementSibling(block) : getNextElementSibling(block);
            if (!sibling) return false;
            if (sibling.matches('[data-mdw-callout="true"]') || sibling.querySelector('[data-mdw-callout="true"]')) {
                sibling = cursorManager._getCalloutBoundaryBlock(sibling, before ? 'up' : 'down');
            }
            if (sibling.tagName === 'HR') {
                const range = document.createRange();
                range.selectNode(sibling);
                selection.removeAllRanges();
                selection.addRange(range);
                return true;
            }
            focusEditorWithoutScroll();
            if (before) {
                if (sibling.tagName === 'PRE' && moveCursorToCodeBlockLastContentLineEnd(sibling, selection)) {
                    return true;
                }
                const placed = direction === 'up'
                    ? cursorManager.placeCursorAtLastVisualLineStart(sibling, selection)
                    : !sibling.classList.contains('md-table-wrapper') &&
                        cursorManager.placeCursorAtBlockEnd(sibling, selection);
                if (placed) return true;
                return placeCursorAtElementBoundary(sibling, direction === 'up' ? 'start' : 'end');
            }
            if (sibling.tagName === 'PRE' && enterCodeBlockFromAbove(sibling, selection, direction)) {
                return true;
            }
            if (sibling.tagName === 'P' && placeCaretInEmptyParagraph(sibling, selection)) {
                return true;
            }
            if (cursorManager.placeCursorAtLeadingImageLine(sibling, selection)) {
                return true;
            }
            if (cursorManager._placeCursorBeforeLeadingInlineCode(sibling, selection)) {
                return true;
            }
            return placeCursorAtElementBoundary(sibling, 'start');
        }
    });
    const tableManager = new TableManager(editor, domUtils, stateManager, {
        placeCaretBeforeInlineCode: (code, selection) =>
            cursorManager._placeCursorBeforeInlineCodeElement(code, selection),
        placeCaretAtBlockLastLineStart: (block, selection) =>
            cursorManager.placeCursorAtLastVisualLineStart(block, selection),
        placeCaretAtCodeBlockLastLineEnd: (pre, selection) =>
            moveCursorToCodeBlockLastContentLineEnd(pre, selection),
        selectCodeBlockLanguageLabel: (pre) => selectCodeBlockLanguageLabel(pre),
        placeCaretAtLeadingImageLine: (block, selection) =>
            cursorManager.placeCursorAtLeadingImageLine(block, selection),
        moveVerticallyFromTable: (wrapper, selection, direction) =>
            calloutManager.moveVerticallyFromTable(wrapper, selection, direction),
        extendSelectionOutsideTable: extendTableSelectionToText,
        getDefaultHeaderConfig: () => ({
            headerRow: settingsState.tableDefaultHeaderRow !== false,
            headerCol: false
        })
    });
    const searchManager = new SearchManager(editor, {
        onDidClose: preserveViewportAfterSearchClose,
        onRevealMatch: (range) => {
            const container = range?.startContainer;
            const element = container && container.nodeType === Node.ELEMENT_NODE
                ? container
                : container?.parentElement;
            const collapsedFrontMatter = element?.closest?.('pre[data-mdw-front-matter][data-front-matter-collapsed="true"]');
            if (collapsedFrontMatter) {
                codeBlockManager.setFrontMatterCollapsed(collapsedFrontMatter, false);
            }
        },
        onWillReplace: (range) => {
            typingUndoGroup.break();
            stateManager.beginChangeAtSelection(stateManager.saveRange(range));
        },
        onDidReplace: (range) => {
            const container = range?.startContainer;
            const element = container && container.nodeType === Node.ELEMENT_NODE
                ? container
                : container?.parentElement;
            const frontMatter = element?.closest?.('pre[data-mdw-front-matter]');
            if (frontMatter) {
                codeBlockManager._updateFrontMatterPreview(frontMatter);
            }
            stateManager.commitStateAfterChange({
                changeSelection: stateManager.saveRange(range)
            });
            notifyChangeImmediate();
        }
    });
    const footnoteManager = new FootnoteManager(editor, stateManager, { onChange: () => notifyChange() });
    const calloutManager = new CalloutManager(editor, {
        cursorManager,
        isMac,
        shouldSuppressKeydownNav: (direction) => shouldSuppressKeydownNav(direction),
        recordCtrlNavHandled: (direction, fromCommand) => recordCtrlNavHandled(direction, fromCommand),
        moveToBlockGap: (block, direction, selection, allowLabelSelection) =>
            codeBlockGapManager.moveToGap(block, direction, selection, allowLabelSelection),
        deleteBlock: (block, selection) => deleteCodeBlock(block, selection),
        isComposing: () => isUpdating || isComposing || compositionUpdateGate.composing ||
            (lastCompositionEndTs > 0 && Date.now() - lastCompositionEndTs <= IME_ENTER_CONFIRM_GRACE_MS),
        beforeChange: () => { typingUndoGroup.break(); stateManager.saveState(); },
        onChange: (options) => { notifyChange(); stateManager.commitStateAfterChange(options); },
        onServiceSelected: service => {
            settingsState.calloutDefaultService = service;
            vscode.postMessage({ type: 'calloutServiceSelected', service });
        },
        onNavigate: () => revealCaretAfterKeyboardNavigation()
    });
    cursorManager.moveAcrossCalloutType = (selection, direction) =>
        calloutManager.handleTypeNavigation(selection, direction);
    const mathManager = new MathManager(editor, stateManager, {
        onChange: () => notifyChange(),
        scriptSrc: document.body?.dataset?.katexScriptSrc || '',
        styleHref: document.body?.dataset?.katexStyleHref || '',
        moveVertically: (selection, direction) =>
            cursorManager._moveVerticallyAcrossInlineMath(selection, direction)
    });
    codeBlockManager.setMathRenderer(mathManager);
    const blockObjectSelection = new BlockObjectSelection(editor);
    const imageCleanupDialog = new ImageCleanupDialog({
        editor,
        onConfirm: (requestId, selectedIds) => {
            vscode.postMessage({
                type: 'cleanupUnusedImagesResponse',
                requestId,
                action: 'confirm',
                selectedIds,
            });
        },
        onCancel: (requestId) => {
            vscode.postMessage({
                type: 'cleanupUnusedImagesResponse',
                requestId,
                action: 'cancel',
                selectedIds: [],
            });
        },
        onPreview: (requestId, imageId) => {
            vscode.postMessage({
                type: 'cleanupUnusedImagesPreview',
                requestId,
                imageId,
            });
        },
    });
    const toolbarManager = new ToolbarManager(editor, stateManager, {
        isMac,
        shouldSuppressKeydownNav: (direction) => shouldSuppressKeydownNav(direction),
        recordCtrlNavHandled: (direction, fromCommand) => recordCtrlNavHandled(direction, fromCommand),
        toolbarItems: settingsState.toolbarItems,
        onFormatSelectedCells: (command) => tableManager.formatSelectedCells(command),
        getSelectedCellFormatState: (command) => tableManager.getSelectedCellFormatState(command),
        onInsertTable: () => tableManager.openTableDialog(),
        onInsertQuote: () => insertToolbarQuote(),
        onInsertCodeBlock: () => insertToolbarCodeBlock(),
        onInsertCheckbox: () => insertSlashCheckbox(),
        onInsertLink: () => requestWorkspaceLink(),
        onInsertImage: () => requestImageFile(),
        onInsertFootnote: () => footnoteManager.insert(),
        canInsertFootnote: () => footnoteManager.canInsert(),
        onInsertMath: () => mathManager.insert(),
        canInsertMath: () => mathManager.canInsert(),
        onInsertMathBlock: () => insertMathBlock(),
        onTranscribe: event => transcriptPanel.onToolbarClick(event),
        onBacklinks: event => backlinksPanel.onToolbarClick(event),
        canOpenBacklinks: () => backlinksPanel.hasBacklinks(),
        onOpenSettings: () => openManulDownSettings(),
        onCleanupImages: () => vscode.postMessage({ type: 'cleanupUnusedImages' }),
        onExportHtml: () => vscode.postMessage({ type: 'exportHtml' }),
        onExportPdf: () => vscode.postMessage({ type: 'openPdfPreview' }),
        onExportWord: () => vscode.postMessage({ type: 'exportWord' }),
        onExportMarkdownZip: () => vscode.postMessage({ type: 'exportMarkdownZip' })
    });

    function openManulDownSettings() {
        vscode.postMessage({ type: 'openSettings' });
    }

    function requestImageFile() {
        const requestId = beginImageInsertionRequest();
        vscode.postMessage({ type: 'requestImageFile', requestId });
    }

    function getNodeElement(node) {
        if (!node) return null;
        return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    }

    function getClosestAnchor(node) {
        const element = getNodeElement(node);
        if (!element || !element.closest) return null;
        const anchor = element.closest('a');
        return anchor && editor.contains(anchor) ? anchor : null;
    }

    function getClosestLinkInsertionBlock(node) {
        let current = getNodeElement(node);
        while (current && current !== editor) {
            if (current.tagName === 'TD' || current.tagName === 'TH') {
                return current;
            }
            if (domUtils.isBlockElement(current)) {
                return current;
            }
            current = current.parentElement;
        }
        return current === editor ? editor : null;
    }

    function isForbiddenWorkspaceLinkNode(node) {
        const element = getNodeElement(node);
        if (!element || !editor.contains(element)) return true;
        return !!element.closest(
            'pre, code, [contenteditable="false"], .mdw-opaque-source, ' +
            '.code-block-toolbar, .md-table-edge, .md-table-insert-line'
        );
    }

    function selectionCanBecomeWorkspaceLink(range) {
        if (!range || !isEditorRange(range)) return false;
        if (
            isForbiddenWorkspaceLinkNode(range.startContainer) ||
            isForbiddenWorkspaceLinkNode(range.endContainer)
        ) {
            return false;
        }
        if (editor.querySelector('.md-table-cell-selected, .md-table-structure-selected-cell')) {
            return false;
        }

        const startAnchor = getClosestAnchor(range.startContainer);
        const endAnchor = getClosestAnchor(range.endContainer);
        if (startAnchor || endAnchor) {
            return !!startAnchor && startAnchor === endAnchor;
        }

        const startBlock = getClosestLinkInsertionBlock(range.startContainer);
        const endBlock = getClosestLinkInsertionBlock(range.endContainer);
        if (!startBlock || startBlock !== endBlock) {
            return false;
        }

        if (!range.collapsed) {
            const fragment = range.cloneContents();
            if (fragment.querySelector && fragment.querySelector('a, pre, code, [contenteditable="false"]')) {
                return false;
            }
        }
        return true;
    }

    requestWorkspaceLink = () => {
        finalizePendingPastedPathLinks();
        if (isUpdating || editorLoadFailed || isComposing || compositionUpdateGate.composing) {
            return false;
        }
        const selection = window.getSelection();
        if (!selection || selection.rangeCount !== 1) {
            return false;
        }
        const range = selection.getRangeAt(0);
        if (!selectionCanBecomeWorkspaceLink(range)) {
            return false;
        }

        const startAnchor = getClosestAnchor(range.startContainer);
        const endAnchor = getClosestAnchor(range.endContainer);
        const existingLink = startAnchor && startAnchor === endAnchor ? startAnchor : null;
        return openInlineLinkPopover(range.cloneRange(), existingLink);
    };

    function insertSelectedWorkspaceLink(message) {
        const requestId = typeof message.requestId === 'string' ? message.requestId : '';
        if (!shouldApplyInlineLinkResponse(requestId)) {
            discardPendingWorkspaceLinkInsertion(requestId);
            finishInlineLinkRequest(requestId, false);
            return false;
        }
        const pending = takePendingWorkspaceLinkInsertion(requestId);
        if (!pending) {
            finishInlineLinkRequest(requestId, false);
            return false;
        }

        const href = sanitizeInsertedLinkHref(message.href, message.linkKind);
        if (!href) {
            finishInlineLinkRequest(requestId, false);
            return false;
        }
        const label = normalizeWorkspaceLinkLabel(message.label);
        const range = pending.range;
        const selection = window.getSelection();
        let currentSelectionRange = null;
        if (selection && selection.rangeCount === 1) {
            const candidateRange = selection.getRangeAt(0);
            if (isEditorRange(candidateRange)) {
                currentSelectionRange = candidateRange;
            }
        }
        const shouldMoveSelection = pending.preferMoveSelection === true ||
            rangesHaveSameBoundaries(currentSelectionRange, range);
        const insertionHistorySelection = stateManager.saveRange(range);
        stateManager.beginChangeAtSelection(insertionHistorySelection);

        if (pending.existingLink) {
            pending.existingLink.setAttribute('href', href);
            if (shouldMoveSelection && selection) {
                focusEditorWithoutScroll();
                selection.removeAllRanges();
                selection.addRange(range);
            }
            stateManager.commitStateAfterChange({
                changeSelection: insertionHistorySelection
            });
            finishInlineLinkRequest(requestId, true, href);
            // Update the popover draft before snapshotting. Otherwise a
            // host-resolved result on an existing link can be overwritten by the
            // old input value through commitPendingTransientEditorUi.
            notifyChangeImmediate();
            return true;
        }

        const link = document.createElement('a');
        link.setAttribute('href', href);
        if (range.collapsed) {
            link.textContent = label;
        } else {
            link.appendChild(range.extractContents());
        }

        let insertedNode = link;
        if (range.collapsed && range.startContainer === editor) {
            const paragraph = document.createElement('p');
            paragraph.appendChild(link);
            range.insertNode(paragraph);
            insertedNode = paragraph;
        } else {
            range.insertNode(link);
        }

        if (shouldMoveSelection && selection) {
            focusEditorWithoutScroll();
            placeCollapsedCaretAfter(selection, insertedNode);
        }

        stateManager.commitStateAfterChange({
            changeSelection: insertionHistorySelection
        });
        finishInlineLinkRequest(requestId, true, href);
        notifyChangeImmediate();
        return true;
    }

    function applySettings(nextSettings) {
        if (!nextSettings) return;
        const shouldRefreshLinkPolicy = typeof nextSettings.allowFileLinks === 'boolean' &&
            nextSettings.allowFileLinks !== settingsState.allowFileLinks;
        const shouldRefreshImagePolicy =
            typeof nextSettings.allowRemoteImages === 'boolean' &&
            nextSettings.allowRemoteImages !== settingsState.allowRemoteImages;
        if (nextSettings.toolbarItems && typeof nextSettings.toolbarItems === 'object' &&
            !Array.isArray(nextSettings.toolbarItems)) {
            settingsState.toolbarItems = nextSettings.toolbarItems;
        }
        if (typeof nextSettings.tocEnabled === 'boolean') {
            settingsState.tocEnabled = nextSettings.tocEnabled;
        }
        if (Object.prototype.hasOwnProperty.call(nextSettings, 'tocMaxLevel')) {
            settingsState.tocMaxLevel = normalizeTocMaxLevel(nextSettings.tocMaxLevel);
        }
        if (typeof nextSettings.tocPanelWidth === 'number') {
            outlineLayout.preferredWidth = normalizeTocPanelWidth(nextSettings.tocPanelWidth);
        }
        if (typeof nextSettings.useVsCodeCtrlP === 'boolean') {
            settingsState.useVsCodeCtrlP = nextSettings.useVsCodeCtrlP;
        }
        if (typeof nextSettings.listDashStyle === 'boolean') {
            settingsState.listDashStyle = nextSettings.listDashStyle;
        }
        const shouldSyncFrontMatterCollapsed =
            typeof nextSettings.frontMatterCollapsedByDefault === 'boolean' &&
            nextSettings.frontMatterCollapsedByDefault !== settingsState.frontMatterCollapsedByDefault;
        if (typeof nextSettings.tableDefaultHeaderRow === 'boolean') {
            settingsState.tableDefaultHeaderRow = nextSettings.tableDefaultHeaderRow;
        }
        if (typeof nextSettings.frontMatterCollapsedByDefault === 'boolean') {
            settingsState.frontMatterCollapsedByDefault = nextSettings.frontMatterCollapsedByDefault;
        }
        if (Object.prototype.hasOwnProperty.call(nextSettings, 'calloutDefaultService')) {
            settingsState.calloutDefaultService = resolveCalloutService(nextSettings.calloutDefaultService);
        }
        if (typeof nextSettings.allowRemoteImages === 'boolean') {
            settingsState.allowRemoteImages = nextSettings.allowRemoteImages;
        }
        if (typeof nextSettings.allowRemoteImageImport === 'boolean') {
            settingsState.allowRemoteImageImport = nextSettings.allowRemoteImageImport;
        }
        if (typeof nextSettings.allowFileLinks === 'boolean') {
            settingsState.allowFileLinks = nextSettings.allowFileLinks;
        }
        if (Object.prototype.hasOwnProperty.call(nextSettings, 'dateFormat')) {
            settingsState.dateFormat = resolveDateFormat(nextSettings.dateFormat);
        }
        syncBodySettings();
        applyTocPanelWidth();
        syncToolbarBulletLabel();
        toolbarManager.setToolbarItems(settingsState.toolbarItems);
        tocManager.setEnabled(settingsState.tocEnabled);
        tocManager.setMaxLevel(settingsState.tocMaxLevel);
        if (shouldSyncFrontMatterCollapsed) {
            codeBlockManager.applyFrontMatterCollapsedDefault(settingsState.frontMatterCollapsedByDefault);
        }
        transcriptPanel.setDateFormat(settingsState.dateFormat);
        if (shouldRefreshImagePolicy) {
            reapplyImageSecurityPolicy();
            applyImageRenderSizes();
        }
        if (shouldRefreshLinkPolicy) refreshLinkOpenState();
        scheduleEditorOverflowStateUpdate();
    }

    function getDirectTextContent(listItem) {
        let directTextContent = '';
        for (let child of listItem.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) {
                directTextContent += child.textContent;
            } else if (child.nodeType === Node.ELEMENT_NODE &&
                child.tagName !== 'UL' && child.tagName !== 'OL') {
                directTextContent += child.textContent;
            }
        }
        return directTextContent;
    }

    // Re-highlight a code block once typing pauses rather than after every
    // keystroke: each pass rebuilds the whole block, which is slow for long
    // blocks. The DOM belongs to the IME during a composition, so wait for it.
    const pendingCodeBlockHighlights = new Map();
    function scheduleCodeBlockHighlight(codeBlock) {
        const pending = pendingCodeBlockHighlights.get(codeBlock);
        if (pending) {
            clearTimeout(pending);
        }
        pendingCodeBlockHighlights.set(codeBlock, setTimeout(() => {
            pendingCodeBlockHighlights.delete(codeBlock);
            if (!codeBlock.isConnected) {
                return;
            }
            if (isComposing) {
                scheduleCodeBlockHighlight(codeBlock);
                return;
            }
            codeBlockManager.highlightSingleCodeBlock(codeBlock);
        }, 150));
    }

    // An image has no text, but an item holding one is not empty.
    function listItemHasDirectImage(listItem) {
        return Array.from(listItem.querySelectorAll('img')).some(
            (image) => image.closest('li') === listItem
        );
    }

    function hasDirectTextContent(listItem) {
        return getDirectTextContent(listItem).replace(/[\u00A0\u200B\u2060\uFEFF]/g, '').trim() !== '';
    }

    function getNestedListContainerForListItem(listItem) {
        if (!listItem || listItem.tagName !== 'LI') return null;
        const directNestedList = Array.from(listItem.children || []).find(
            child => child.tagName === 'UL' || child.tagName === 'OL'
        );
        if (directNestedList) return directNestedList;
        const nextSibling = listItem.nextElementSibling;
        if (nextSibling && (nextSibling.tagName === 'UL' || nextSibling.tagName === 'OL')) {
            return nextSibling;
        }
        return null;
    }

    function hasNestedListChild(listItem) {
        return !!getNestedListContainerForListItem(listItem);
    }

    function isNodeInsideListItemSublist(listItem, node) {
        let current = node && node.nodeType === Node.ELEMENT_NODE
            ? node
            : (node ? node.parentElement : null);
        while (current && current !== listItem) {
            if (current.tagName === 'UL' || current.tagName === 'OL') {
                return true;
            }
            current = current.parentElement;
        }
        return false;
    }

    function getDirectTextNodesForListItem(listItem) {
        if (!listItem || listItem.tagName !== 'LI') return [];
        const nodes = [];
        const walker = document.createTreeWalker(listItem, NodeFilter.SHOW_TEXT, {
            acceptNode: (node) => isNodeInsideListItemSublist(listItem, node)
                ? NodeFilter.FILTER_REJECT
                : NodeFilter.FILTER_ACCEPT
        });
        let node;
        while (node = walker.nextNode()) {
            nodes.push(node);
        }
        return nodes;
    }

    function getDirectTextPositionInListItem(listItem, container, offset) {
        const textNodes = getDirectTextNodesForListItem(listItem);
        let position = 0;
        for (const textNode of textNodes) {
            const textLength = (textNode.textContent || '').length;
            if (container === textNode) {
                return position + Math.max(0, Math.min(offset, textLength));
            }
            position += textLength;
        }

        if (container === listItem && typeof offset === 'number') {
            let childPosition = 0;
            for (let i = 0; i < Math.min(offset, listItem.childNodes.length); i++) {
                const child = listItem.childNodes[i];
                if (child.nodeType === Node.ELEMENT_NODE &&
                    (child.tagName === 'UL' || child.tagName === 'OL')) {
                    continue;
                }
                childPosition += child.textContent ? child.textContent.length : 0;
            }
            return childPosition;
        }

        if (container && listItem.contains(container) && !isNodeInsideListItemSublist(listItem, container)) {
            return 0;
        }

        return null;
    }

    function getDirectTextRangeOffsetsInListItem(listItem, range) {
        if (!range || !listItem || !listItem.contains(range.startContainer) || !listItem.contains(range.endContainer)) {
            return null;
        }
        if (isNodeInsideListItemSublist(listItem, range.startContainer) ||
            isNodeInsideListItemSublist(listItem, range.endContainer)) {
            return null;
        }

        const start = getDirectTextPositionInListItem(listItem, range.startContainer, range.startOffset);
        const end = getDirectTextPositionInListItem(listItem, range.endContainer, range.endOffset);
        if (start === null || end === null) {
            return null;
        }
        return {
            start: Math.min(start, end),
            end: Math.max(start, end)
        };
    }

    function deleteDirectTextInListItemByOffsets(listItem, startOffset, endOffset) {
        const textNodes = getDirectTextNodesForListItem(listItem);
        let position = 0;
        textNodes.forEach((textNode) => {
            const text = textNode.textContent || '';
            const nodeStart = position;
            const nodeEnd = position + text.length;
            position = nodeEnd;

            if (endOffset <= nodeStart || startOffset >= nodeEnd) {
                return;
            }

            const deleteStart = Math.max(0, startOffset - nodeStart);
            const deleteEnd = Math.min(text.length, endOffset - nodeStart);
            textNode.textContent = text.slice(0, deleteStart) + text.slice(deleteEnd);
        });
    }

    function makeListItemDirectContentEmpty(listItem, selection) {
        let nestedList = Array.from(listItem.children || []).find(
            child => child.tagName === 'UL' || child.tagName === 'OL'
        );
        if (!nestedList &&
            listItem.nextElementSibling &&
            (listItem.nextElementSibling.tagName === 'UL' || listItem.nextElementSibling.tagName === 'OL')) {
            nestedList = listItem.nextElementSibling;
            listItem.appendChild(nestedList);
        }

        Array.from(listItem.childNodes || []).forEach((child) => {
            if (child.nodeType === Node.ELEMENT_NODE &&
                (child.tagName === 'UL' || child.tagName === 'OL')) {
                return;
            }
            child.remove();
        });

        const nbspNode = document.createTextNode('\u00A0');
        listItem.insertBefore(nbspNode, nestedList || null);
        listItem.setAttribute('data-preserve-empty', 'true');

        if (selection) {
            placeCollapsedCaret(selection, nbspNode, 0);
        }

        normalizeListRenderingAfterStructureChange(listItem);
        return true;
    }

    function handleIndependentListItemDirectDelete(selection, range, direction) {
        if (!selection || !range) return false;

        const listItem = domUtils.getParentElement(range.startContainer, 'LI') ||
            getListItemFromRange(range, 'down') ||
            getListItemFromRange(range, 'up');
        if (!listItem ||
            hasCheckboxAtStart(listItem) ||
            !isRangeInListItemDirectContent(range, listItem)) {
            return false;
        }

        const textNodes = getDirectTextNodesForListItem(listItem);
        const directText = textNodes.map(node => node.textContent || '').join('');
        if (directText.replace(/[\u00A0\u200B\u2060\uFEFF]/g, '').trim() === '') {
            return false;
        }

        let deleteStart = 0;
        let deleteEnd = 0;
        if (range.collapsed) {
            const caretOffset = getDirectTextPositionInListItem(listItem, range.startContainer, range.startOffset);
            if (caretOffset === null) return false;

            if (direction === 'backward') {
                if (caretOffset <= 0) return false;
                deleteStart = caretOffset - 1;
                deleteEnd = caretOffset;
            } else if (direction === 'forward') {
                if (caretOffset >= directText.length) return false;
                deleteStart = caretOffset;
                deleteEnd = caretOffset + 1;
            } else {
                return false;
            }
        } else {
            const offsets = getDirectTextRangeOffsetsInListItem(listItem, range);
            if (!offsets || offsets.start === offsets.end) return false;
            deleteStart = offsets.start;
            deleteEnd = offsets.end;
        }

        const remainingText = directText.slice(0, deleteStart) + directText.slice(deleteEnd);
        if (remainingText.replace(/[\u00A0\u200B\u2060\uFEFF]/g, '').trim() !== '') {
            return false;
        }

        stateManager.saveState();
        deleteDirectTextInListItemByOffsets(listItem, deleteStart, deleteEnd);
        makeListItemDirectContentEmpty(listItem, selection);
        notifyChangeImmediate();
        return true;
    }

    function convertEmptyNestedListItemToIndentWrapper(listItem, selection) {
        if (!listItem ||
            listItem.tagName !== 'LI' ||
            hasDirectTextContent(listItem) ||
            listItemHasDirectImage(listItem) ||
            hasCheckboxAtStart(listItem)) {
            return false;
        }

        let nestedList = Array.from(listItem.children || []).find(
            child => child.tagName === 'UL' || child.tagName === 'OL'
        );
        if (!nestedList &&
            listItem.nextElementSibling &&
            (listItem.nextElementSibling.tagName === 'UL' || listItem.nextElementSibling.tagName === 'OL')) {
            nestedList = listItem.nextElementSibling;
            listItem.appendChild(nestedList);
        }
        if (!nestedList) return false;

        Array.from(listItem.childNodes || []).forEach((child) => {
            if (child.nodeType === Node.ELEMENT_NODE &&
                (child.tagName === 'UL' || child.tagName === 'OL')) {
                return;
            }
            child.remove();
        });

        listItem.removeAttribute('data-preserve-empty');
        listItem.setAttribute('data-mdw-indent-wrapper', 'true');
        listItem.classList.add('nested-list-only');
        normalizeListRenderingAfterStructureChange(listItem);

        const firstChildItem = Array.from(nestedList.children || []).find(
            child => child.tagName === 'LI'
        );
        if (selection && firstChildItem) {
            const targetNode =
                getFirstDirectTextNode(firstChildItem) ||
                domUtils.getFirstTextNode(firstChildItem) ||
                firstChildItem;
            try {
                placeCollapsedCaret(selection, targetNode, targetNode.nodeType === Node.TEXT_NODE ? 0 : 0);
            } catch (e) {
                // Keep the structural edit even if caret placement fails.
            }
        }

        return true;
    }

    function placeSelectionAtEmptyParagraphStart(paragraph, selection) {
        if (!paragraph || !selection) return false;
        try {
            placeCollapsedCaret(selection, paragraph, 0);
            return true;
        } catch (e) {
            return false;
        }
    }

    function convertTopLevelEmptyNestedListItemToParagraphGap(listItem, selection) {
        if (!listItem || listItem.tagName !== 'LI') return false;

        const parentList = listItem.parentElement;
        const parentContainer = parentList ? parentList.parentElement : null;
        if (!parentList || !parentContainer || parentList.parentElement?.tagName === 'LI') {
            return false;
        }

        const paragraph = document.createElement('p');
        paragraph.appendChild(document.createElement('br'));

        if (!convertEmptyNestedListItemToIndentWrapper(listItem, null)) {
            return false;
        }

        const followingList = document.createElement(parentList.tagName);
        let itemToMove = listItem;
        while (itemToMove) {
            const nextItem = itemToMove.nextElementSibling;
            followingList.appendChild(itemToMove);
            itemToMove = nextItem;
        }

        if (parentList.children.length > 0) {
            parentContainer.insertBefore(paragraph, parentList.nextSibling);
            parentContainer.insertBefore(followingList, paragraph.nextSibling);
        } else {
            parentContainer.insertBefore(paragraph, parentList);
            parentContainer.insertBefore(followingList, parentList);
            parentList.remove();
        }

        placeSelectionAtEmptyParagraphStart(paragraph, selection);
        deferCaretPlacement(() => {
            placeSelectionAtEmptyParagraphStart(paragraph, window.getSelection());
            focusEditorAndRevealCaret();
            updateListItemClasses();
        });

        return true;
    }

    function handleEmptyNestedListItemDelete(selection, range) {
        if (!selection || !range) return false;
        const listItem = domUtils.getParentElement(range.startContainer, 'LI') ||
            getListItemFromRange(range, 'down') ||
            getListItemFromRange(range, 'up');
        if (!listItem ||
            hasDirectTextContent(listItem) ||
            listItemHasDirectImage(listItem) ||
            !getNestedListContainerForListItem(listItem) ||
            !isRangeInListItemDirectContent(range, listItem)) {
            return false;
        }

        stateManager.saveState();
        if (!convertEmptyNestedListItemToIndentWrapper(listItem, selection)) {
            return false;
        }
        notifyChangeImmediate();
        return true;
    }

    function handleBackspaceRemoveBlankLineBeforeNestedList(selection, range) {
        if (!selection || !range || !range.collapsed) return false;

        const isListElement = (node) => !!(
            node &&
            node.nodeType === Node.ELEMENT_NODE &&
            (node.tagName === 'UL' || node.tagName === 'OL')
        );
        const getDirectListChildren = (list) => Array.from(list?.children || [])
            .filter(child => child && child.tagName === 'LI');
        const getLastVisibleListItemInItem = (listItem) => {
            if (!listItem || listItem.tagName !== 'LI') return null;
            const nestedLists = Array.from(listItem.children || [])
                .filter(isListElement);
            for (let i = nestedLists.length - 1; i >= 0; i--) {
                const candidate = getLastVisibleListItemInList(nestedLists[i]);
                if (candidate) return candidate;
            }
            return listItem.getAttribute?.('data-mdw-indent-wrapper') === 'true' ? null : listItem;
        };
        const getLastVisibleListItemInList = (list) => {
            const items = getDirectListChildren(list);
            for (let i = items.length - 1; i >= 0; i--) {
                const candidate = getLastVisibleListItemInItem(items[i]);
                if (candidate) return candidate;
            }
            return null;
        };
        const placeCaretAtListItemDirectEnd = (listItem) => {
            const targetNode =
                getLastMeaningfulDirectTextNode(listItem) ||
                getLastDirectTextNode(listItem) ||
                getFirstDirectTextNode(listItem);
            const nextRange = document.createRange();
            if (targetNode && targetNode.nodeType === Node.TEXT_NODE) {
                nextRange.setStart(targetNode, (targetNode.textContent || '').length);
            } else {
                const firstSublist = Array.from(listItem.childNodes || []).findIndex(isListElement);
                nextRange.setStart(
                    listItem,
                    firstSublist >= 0 ? firstSublist : (listItem.childNodes ? listItem.childNodes.length : 0)
                );
            }
            nextRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(nextRange);
        };
        const makeListItemIndentWrapper = (listItem, adjacentList = null) => {
            if (!listItem || listItem.tagName !== 'LI') return false;
            if (adjacentList && isListElement(adjacentList)) {
                listItem.appendChild(adjacentList);
            }
            const hasNestedList = Array.from(listItem.children || []).some(isListElement);
            if (!hasNestedList) return false;

            Array.from(listItem.childNodes || []).forEach((child) => {
                if (isListElement(child)) return;
                child.remove();
            });
            listItem.removeAttribute('data-preserve-empty');
            listItem.setAttribute('data-mdw-indent-wrapper', 'true');
            listItem.classList.add('nested-list-only');
            return true;
        };

        const currentListItem = domUtils.getParentElement(range.startContainer, 'LI') ||
            getListItemFromRange(range, 'down') ||
            getListItemFromRange(range, 'up');
        if (
            currentListItem &&
            !hasCheckboxAtStart(currentListItem) &&
            !hasDirectTextContent(currentListItem) &&
            !listItemHasDirectImage(currentListItem) &&
            isRangeInListItemDirectContent(range, currentListItem)
        ) {
            const previousItem = currentListItem.previousElementSibling &&
                currentListItem.previousElementSibling.tagName === 'LI'
                ? getLastVisibleListItemInItem(currentListItem.previousElementSibling)
                : null;
            const nestedLists = Array.from(currentListItem.children || []).filter(isListElement);
            const adjacentNestedList = currentListItem.nextElementSibling &&
                isListElement(currentListItem.nextElementSibling)
                ? currentListItem.nextElementSibling
                : null;
            const hasFollowingList = nestedLists.length > 0 || !!adjacentNestedList;

            if (previousItem && hasFollowingList) {
                stateManager.saveState();
                if (!makeListItemIndentWrapper(currentListItem, adjacentNestedList)) {
                    return false;
                }
                placeCaretAtListItemDirectEnd(previousItem);
                normalizeListRenderingAfterStructureChange();
                notifyChangeImmediate();
                return true;
            }
        }

        const currentBlock = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        let emptyBlock = currentBlock;
        while (emptyBlock && emptyBlock !== editor && !domUtils.isBlockElement(emptyBlock)) {
            emptyBlock = emptyBlock.parentElement;
        }
        if (
            !emptyBlock ||
            emptyBlock === editor ||
            !/^(P|DIV)$/.test(emptyBlock.tagName) ||
            !isEffectivelyEmptyBlock(emptyBlock)
        ) {
            return false;
        }

        const followingList = getNextElementSibling(emptyBlock);
        if (!isListElement(followingList)) {
            const previousElement = getPreviousElementSibling(emptyBlock);
            if (isListElement(previousElement)) {
                const previousItem = getLastVisibleListItemInList(previousElement);
                if (previousItem) {
                    stateManager.saveState();
                    emptyBlock.remove();
                    placeCaretAtListItemDirectEnd(previousItem);
                    normalizeListRenderingAfterStructureChange();
                    notifyChangeImmediate();
                    return true;
                }
            }
            return false;
        }

        let previousItem = null;
        const parentItem = domUtils.getParentElement(emptyBlock, 'LI');
        if (parentItem) {
            previousItem = parentItem;
        }
        if (!previousItem) {
            const previousElement = getPreviousElementSibling(emptyBlock);
            if (isListElement(previousElement)) {
                previousItem = getLastVisibleListItemInList(previousElement);
            } else if (previousElement && previousElement.tagName === 'LI') {
                previousItem = getLastVisibleListItemInItem(previousElement);
            }
        }
        if (!previousItem) {
            return false;
        }

        stateManager.saveState();
        emptyBlock.remove();
        placeCaretAtListItemDirectEnd(previousItem);
        normalizeListRenderingAfterStructureChange();
        notifyChangeImmediate();
        return true;
    }

    function isRangeInListItemDirectContent(range, listItem) {
        if (!range || !listItem) return false;
        const isListElement = (node) => !!(
            node &&
            node.nodeType === Node.ELEMENT_NODE &&
            (node.tagName === 'UL' || node.tagName === 'OL')
        );
        const isBoundaryInDirectContent = (container, offset, isEnd) => {
            if (!container) return false;
            if (container === listItem) {
                if (!range.collapsed) {
                    const firstNestedListIndex = Array.from(listItem.childNodes || []).findIndex(isListElement);
                    if (firstNestedListIndex !== -1 && offset > firstNestedListIndex) {
                        return false;
                    }
                }
                return true;
            }
            let current = container.nodeType === Node.TEXT_NODE
                ? container.parentElement
                : container;
            while (current && current !== listItem) {
                if (isListElement(current)) {
                    if (current.parentElement === listItem && container === current) {
                        const maxOffset = current.childNodes ? current.childNodes.length : 0;
                        if (range.collapsed) {
                            if (offset <= 0 || offset >= maxOffset) {
                                return true;
                            }
                        } else if (isEnd && offset <= 0) {
                            return true;
                        }
                    }
                    return false;
                }
                current = current.parentElement;
            }
            return current === listItem;
        };
        if (!isBoundaryInDirectContent(range.startContainer, range.startOffset, false)) {
            return false;
        }
        if (range.collapsed) {
            return true;
        }
        return isBoundaryInDirectContent(range.endContainer, range.endOffset, true);
    }

    function getEmptyListItemAtRange(range) {
        if (!range || !range.collapsed) return null;
        const startListItem = domUtils.getParentElement(range.startContainer, 'LI');
        const endListItem = domUtils.getParentElement(range.endContainer, 'LI');
        let listItem = startListItem || endListItem;
        if (listItem && !isRangeInListItemDirectContent(range, listItem)) {
            listItem = null;
        }
        if (!listItem) {
            listItem = getListItemFromRange(range, 'down');
        }
        if (!listItem) return null;
        if (hasCheckboxAtStart(listItem)) return null;
        if (listItemHasDirectImage(listItem)) return null;
        if (!isRangeInListItemDirectContent(range, listItem)) return null;
        const directText = getDirectTextContent(listItem).replace(/[\u00A0\u200B\u2060]/g, '').trim();
        if (directText !== '') return null;
        return listItem;
    }

    function normalizeCaretIfStuckAtListItemStart(listItem) {
        if (!listItem || !listItem.isConnected) return false;
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
        const range = selection.getRangeAt(0);
        if (!isRangeInListItemDirectContent(range, listItem)) return false;

        const firstTextNode = getFirstDirectTextNode(listItem);
        if (!firstTextNode) return false;
        const text = firstTextNode.textContent || '';
        let firstNonPlaceholder = null;
        for (let i = 0; i < text.length; i++) {
            if (!/[\u00A0\u200B\u2060]/.test(text[i])) {
                firstNonPlaceholder = i;
                break;
            }
        }
        if (firstNonPlaceholder === null) return false;

        const targetOffset = Math.min(text.length, firstNonPlaceholder + 1);
        let shouldFix = false;
        if (range.startContainer === firstTextNode && range.startOffset <= firstNonPlaceholder) {
            shouldFix = true;
        } else if (range.startContainer === listItem) {
            shouldFix = true;
        }
        if (!shouldFix) return false;

        placeCollapsedCaret(selection, firstTextNode, targetOffset);
        return true;
    }

    function getCheckboxInListItemDirectContent(listItem) {
        if (!listItem) return null;

        const isWhitespaceText = (node) =>
            node && node.nodeType === Node.TEXT_NODE &&
            (node.textContent || '').replace(/[\u00A0\u200B\u2060]/g, '').trim() === '';

        const findFirstMeaningfulDescendant = (element) => {
            if (!element || element.nodeType !== Node.ELEMENT_NODE) return null;
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_ALL, null);
            let node = walker.currentNode;
            while (node) {
                if (node !== element) {
                    if (node.nodeType === Node.TEXT_NODE) {
                        const cleaned = (node.textContent || '').replace(/[\u00A0\u200B\u2060]/g, '');
                        if (cleaned.trim() !== '') return node;
                    } else if (node.nodeType === Node.ELEMENT_NODE) {
                        if (node.tagName === 'BR') {
                            // skip
                        } else {
                            return node;
                        }
                    }
                }
                node = walker.nextNode();
            }
            return null;
        };

        for (const child of Array.from(listItem.childNodes || [])) {
            if (isWhitespaceText(child)) {
                continue;
            }
            if (child.nodeType !== Node.ELEMENT_NODE) {
                return null;
            }
            if (child.tagName === 'UL' || child.tagName === 'OL') {
                return null;
            }
            if (child.tagName === 'INPUT' && child.type === 'checkbox') {
                return child;
            }
            const firstMeaningful = findFirstMeaningfulDescendant(child);
            if (firstMeaningful &&
                firstMeaningful.nodeType === Node.ELEMENT_NODE &&
                firstMeaningful.tagName === 'INPUT' &&
                firstMeaningful.type === 'checkbox') {
                return firstMeaningful;
            }
            return null;
        }
        return null;
    }

    function hasCheckbox(listItem) {
        return getCheckboxInListItemDirectContent(listItem) !== null;
    }

    // チェックボックスがリストアイテムの先頭にあるかどうかをチェック
    function hasCheckboxAtStart(listItem) {
        return hasCheckbox(listItem);
    }

    function isEmptyCheckboxListItem(listItem) {
        return !!(listItem && hasCheckboxAtStart(listItem) && !hasDirectTextContent(listItem));
    }

    function getImageRenderMaxWidth() {
        if (!editor || !(editor.clientWidth > 0)) {
            return imageRenderMaxWidthPx;
        }
        const cs = window.getComputedStyle(editor);
        const paddingLeft = parseFloat(cs.paddingLeft) || 0;
        const paddingRight = parseFloat(cs.paddingRight) || 0;
        const contentWidth = editor.clientWidth - paddingLeft - paddingRight;
        if (!(contentWidth > 0)) {
            return imageRenderMaxWidthPx;
        }
        return Math.max(40, Math.min(imageRenderMaxWidthPx, contentWidth));
    }

    function applyImageRenderSizeFromAlt(image) {
        if (!image || image.tagName !== 'IMG') return false;

        const beforeWidthStyle = image.style.width;
        const beforeHeightStyle = image.style.height;
        const beforeWidthAttr = image.getAttribute('width');
        const beforeHeightAttr = image.getAttribute('height');

        const parsed = parseImageAltSizeSpec(image.getAttribute('alt') || '');
        if (parsed.width || parsed.height) {
            // Cap only against the document max width; CSS max-width handles
            // narrower containers and recovers cleanly after hidden or narrow layouts.
            const targetWidth = parsed.width && Math.min(parsed.width, imageRenderMaxWidthPx);
            const targetHeight = parsed.height;

            if (targetWidth) {
                image.style.width = `${targetWidth}px`;
                image.setAttribute('width', String(targetWidth));
            } else {
                image.style.removeProperty('width');
                image.removeAttribute('width');
            }

            if (targetWidth) {
                // 幅指定時は高さをautoにしてレスポンシブ縮小時の縦横比崩れを防ぐ
                image.style.removeProperty('height');
                image.removeAttribute('height');
            } else if (targetHeight) {
                image.style.height = `${targetHeight}px`;
                image.setAttribute('height', String(targetHeight));
            } else {
                image.style.removeProperty('height');
                image.removeAttribute('height');
            }
            // 明示的にaspect-ratioを設定し、max-width制約時も縦横比を維持する
            const nw = image.naturalWidth;
            const nh = image.naturalHeight;
            if (nw > 0 && nh > 0) {
                image.style.aspectRatio = `${nw} / ${nh}`;
            } else {
                image.style.removeProperty('aspect-ratio');
            }
        } else {
            image.style.removeProperty('width');
            image.style.removeProperty('height');
            image.style.removeProperty('aspect-ratio');
            image.removeAttribute('width');
            image.removeAttribute('height');
        }

        const afterWidthStyle = image.style.width;
        const afterHeightStyle = image.style.height;
        const afterWidthAttr = image.getAttribute('width');
        const afterHeightAttr = image.getAttribute('height');

        return beforeWidthStyle !== afterWidthStyle ||
            beforeHeightStyle !== afterHeightStyle ||
            beforeWidthAttr !== afterWidthAttr ||
            beforeHeightAttr !== afterHeightAttr;
    }

    function applyImageRenderSizes(root = editor) {
        if (!root) return;
        if (root.nodeType === Node.ELEMENT_NODE && root.tagName === 'IMG') {
            applyImageRenderSizeFromAlt(root);
            return;
        }
        if (!root.querySelectorAll) return;
        root.querySelectorAll('img').forEach((img) => applyImageRenderSizeFromAlt(img));
    }

    function buildImageAltWithSizeSpec(rawAlt, width, height) {
        const { altText: baseAlt } = parseImageAltSizeSpec(rawAlt || '');
        const safeWidth = Math.max(1, Math.round(width || 1));
        const safeHeight = Math.max(1, Math.round(height || 1));
        return `${baseAlt}|${safeWidth}x${safeHeight}`;
    }

    function setImageRenderSize(image, width, height) {
        if (!image || image.tagName !== 'IMG') return;
        const maxWidth = getImageRenderMaxWidth();
        const safeWidth = Math.max(1, Math.min(Math.round(width || 1), maxWidth));
        image.style.width = `${safeWidth}px`;
        image.setAttribute('width', String(safeWidth));
        image.style.removeProperty('height');
        image.removeAttribute('height');
        // 明示的にaspect-ratioを設定し、max-width制約時も縦横比を維持する
        const nw = image.naturalWidth;
        const nh = image.naturalHeight;
        if (nw > 0 && nh > 0) {
            image.style.aspectRatio = `${nw} / ${nh}`;
        }
    }

    function syncImageAltSizeFromRenderedSize(image) {
        if (!image || image.tagName !== 'IMG') return false;
        const rect = image.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return false;
        const previousAlt = image.getAttribute('alt') || '';
        const nextAlt = buildImageAltWithSizeSpec(previousAlt, rect.width, rect.height);
        if (nextAlt === previousAlt) return false;
        image.setAttribute('alt', nextAlt);
        return true;
    }

    function createMarkdownImageSyntaxFromElement(image) {
        if (!image || image.tagName !== 'IMG') return '';
        const alt = (image.getAttribute('alt') || '')
            .replace(/\\/g, '\\\\')
            .replace(/\[/g, '\\[')
            .replace(/]/g, '\\]');
        const src = image.getAttribute('data-md-path') || image.getAttribute('src') || image.currentSrc || '';
        const target = /[\s()]/.test(src)
            ? `<${src.replace(/>/g, '%3E')}>`
            : src.replace(/\)/g, '\\)');
        return `![${alt}](${target})`;
    }

    function selectionContainsImage(selection) {
        if (!selection || !selection.rangeCount) return false;
        for (let i = 0; i < selection.rangeCount; i++) {
            const range = selection.getRangeAt(i);
            const fragment = range.cloneContents();
            if (fragment.querySelector && fragment.querySelector('img')) {
                return true;
            }
            const container = range.startContainer;
            if (container && container.nodeType === Node.ELEMENT_NODE) {
                const nodeAtOffset = container.childNodes[range.startOffset];
                if (nodeAtOffset && nodeAtOffset.nodeType === Node.ELEMENT_NODE && nodeAtOffset.tagName === 'IMG') {
                    return true;
                }
            }
        }
        return false;
    }

    function selectionContainsListStructure(selection) {
        if (!selection || !selection.rangeCount) return false;
        for (let i = 0; i < selection.rangeCount; i++) {
            const range = selection.getRangeAt(i);
            const startListItem = domUtils.getParentElement(range.startContainer, 'LI');
            const endListItem = domUtils.getParentElement(range.endContainer, 'LI');
            if (startListItem || endListItem) {
                return true;
            }
            const fragment = range.cloneContents();
            if (fragment.querySelector && fragment.querySelector('li, ul, ol')) {
                return true;
            }
        }
        return false;
    }

    function fragmentToClipboardPlainText(fragment) {
        if (!fragment) return '';
        const blockTags = new Set([
            'P', 'DIV', 'LI', 'UL', 'OL', 'BLOCKQUOTE',
            'PRE', 'TABLE', 'TR', 'TD', 'TH',
            'H1', 'H2', 'H3', 'H4', 'H5', 'H6'
        ]);
        const isBlockElement = (node) => {
            return !!(node && node.nodeType === Node.ELEMENT_NODE && blockTags.has(node.tagName));
        };
        let output = '';
        const ensureTrailingLineBreaks = (count = 1) => {
            const parsed = Number.isFinite(count) ? Math.trunc(count) : 0;
            const needed = Math.max(0, parsed);
            if (needed <= 0) return;
            const trailingLineBreaks = (output.match(/\n*$/) || [''])[0].length;
            if (trailingLineBreaks < needed) {
                output += '\n'.repeat(needed - trailingLineBreaks);
            }
        };
        const inlineNodeToText = (node) => {
            if (!node) return '';
            if (node.nodeType === Node.TEXT_NODE) {
                return node.textContent || '';
            }
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return '';
            }
            const element = node;
            if (element.getAttribute && element.getAttribute('data-exclude-from-markdown') === 'true') {
                return '';
            }
            if (element.tagName === 'IMG') {
                return createMarkdownImageSyntaxFromElement(element);
            }
            if (element.matches?.('span[data-mdw-math]')) {
                return mathManager.toMarkdown(element);
            }
            if (element.tagName === 'BR') {
                return '\n';
            }
            if (element.tagName === 'UL' || element.tagName === 'OL') {
                return '';
            }
            if (element.tagName === 'INPUT' && element.type === 'checkbox') {
                return '';
            }
            let text = '';
            for (const child of Array.from(element.childNodes || [])) {
                text += inlineNodeToText(child);
            }
            return text;
        };
        const normalizeListText = (text) => {
            return normalizeClipboardPlainText(text)
                .replace(/\n+/g, ' ')
                .replace(/[ \t]+/g, ' ')
                .trim();
        };
        const getOrderedListItemNumber = (listElement, listItem) => {
            const start = Math.max(1, parseInt(listElement?.getAttribute?.('start') || '1', 10) || 1);
            if (!listElement || !listItem || listElement.tagName !== 'OL') {
                return start;
            }
            let offset = 0;
            for (const child of Array.from(listElement.children || [])) {
                if (!child || child.tagName !== 'LI') continue;
                if (child === listItem) {
                    return start + offset;
                }
                offset++;
            }
            return start;
        };
        const serializeListItem = (listItem, listType, level, number) => {
            if (!listItem || listItem.tagName !== 'LI') return;
            const indent = '  '.repeat(Math.max(0, level));
            const marker = listType === 'ol' ? `${Math.max(1, number || 1)}. ` : '- ';
            const checkbox = getCheckboxInListItemDirectContent(listItem);
            const isTaskItem = !!checkbox;
            const isChecked = isTaskItem && !!(checkbox.checked || checkbox.hasAttribute('checked'));

            let directTextRaw = '';
            for (const child of Array.from(listItem.childNodes || [])) {
                if (child.nodeType === Node.ELEMENT_NODE &&
                    (child.tagName === 'UL' || child.tagName === 'OL')) {
                    continue;
                }
                if (child.nodeType === Node.ELEMENT_NODE &&
                    child.tagName === 'INPUT' &&
                    child.type === 'checkbox') {
                    continue;
                }
                directTextRaw += inlineNodeToText(child);
            }

            const directText = normalizeListText(directTextRaw);
            let line = `${indent}${marker}`;
            if (isTaskItem) {
                line += isChecked ? '[x]' : '[ ]';
                if (directText !== '') {
                    line += ` ${directText}`;
                }
            } else if (directText !== '') {
                line += directText;
            }
            output += line;
            ensureTrailingLineBreaks(1);

            const nestedLists = Array.from(listItem.children || []).filter(
                (child) => child && (child.tagName === 'UL' || child.tagName === 'OL')
            );
            nestedLists.forEach((nestedList) => serializeList(nestedList, level + 1));
        };
        const serializeList = (listElement, level = 0) => {
            if (!listElement || (listElement.tagName !== 'UL' && listElement.tagName !== 'OL')) {
                return;
            }
            const listType = listElement.tagName === 'OL' ? 'ol' : 'ul';
            let orderedNumber = Math.max(1, parseInt(listElement.getAttribute('start') || '1', 10) || 1);
            const items = Array.from(listElement.children || []).filter(
                (child) => child && child.tagName === 'LI'
            );
            items.forEach((item) => {
                serializeListItem(item, listType, level, orderedNumber);
                if (listType === 'ol') {
                    orderedNumber++;
                }
            });
        };

        const walk = (node) => {
            if (!node) return;
            if (node.nodeType === Node.TEXT_NODE) {
                const text = node.textContent || '';
                if (/^[\t\r\n ]+$/.test(text)) {
                    const previousIsBlock = isBlockElement(node.previousSibling);
                    const nextIsBlock = isBlockElement(node.nextSibling);
                    if (previousIsBlock || nextIsBlock) {
                        // Ignore formatting-only newline nodes between block elements,
                        // but preserve intentional visual gaps encoded as 2+ line breaks.
                        if (/(?:\r?\n[\t ]*){2,}/.test(text)) {
                            output += '\n\n';
                        }
                        return;
                    }
                }
                output += text;
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;

            const el = node;
            if (el.getAttribute && el.getAttribute('data-exclude-from-markdown') === 'true') {
                return;
            }
            if (el.tagName === 'IMG') {
                output += createMarkdownImageSyntaxFromElement(el);
                return;
            }
            if (el.matches?.('span[data-mdw-math]')) {
                output += mathManager.toMarkdown(el);
                return;
            }
            if (el.tagName === 'BR') {
                output += '\n';
                return;
            }
            if (el.tagName === 'UL' || el.tagName === 'OL') {
                serializeList(el, 0);
                return;
            }
            if (el.tagName === 'LI') {
                const parent = el.parentElement;
                const parentIsOrderedList = !!(parent && parent.tagName === 'OL');
                const listType = parentIsOrderedList ? 'ol' : 'ul';
                const number = parentIsOrderedList ? getOrderedListItemNumber(parent, el) : 1;
                serializeListItem(el, listType, 0, number);
                return;
            }

            const isBlock = blockTags.has(el.tagName);
            if (isBlock && output !== '' && !output.endsWith('\n')) {
                output += '\n';
            }
            for (const child of Array.from(el.childNodes || [])) {
                walk(child);
            }
            if (isBlock && !output.endsWith('\n')) {
                output += '\n';
            }
        };

        for (const child of Array.from(fragment.childNodes || [])) {
            walk(child);
        }

        return output.replace(/\n{3,}/g, '\n\n').trimEnd();
    }

    function createClipboardPayloadFromRange(range) {
        if (!range) return null;
        const fragment = range.cloneContents();
        const wrapper = document.createElement('div');
        wrapper.appendChild(fragment);
        const hasCodeBlockToolbar = !!wrapper.querySelector('pre .code-block-toolbar');
        wrapper.querySelectorAll('[data-exclude-from-markdown="true"]').forEach((node) => node.remove());
        wrapper.querySelectorAll('.md-table-wrapper').forEach((tableWrapper) => {
            const table = tableWrapper.querySelector('table');
            if (table) {
                tableWrapper.replaceWith(table);
            }
        });
        const enclosingCode = domUtils.getParentElement(range.commonAncestorContainer, 'CODE');
        const hasInlineCode = !domUtils.getParentElement(range.commonAncestorContainer, 'PRE') &&
            (!!enclosingCode || Array.from(wrapper.querySelectorAll('code')).some(code => !code.closest('pre')));
        if (hasInlineCode) {
            // cloneContents omits CODE when the selection is wholly inside it.
            // Restore inline ancestors and remove caret anchors without adding
            // paragraph/list wrappers to text copied from within a block.
            wrapper.innerHTML = createMarkdownClipboardHtml(editor, range, footnoteManager, {
                includeBlockAncestors: false,
                includeFootnoteDefinitions: false
            });
        }
        const text = fragmentToClipboardPlainText(wrapper);
        footnoteManager.appendClipboardDefinitions(wrapper);
        return {
            html: wrapper.innerHTML,
            text,
            hasInlineCode,
            hasCodeBlockToolbar
        };
    }

    function createClipboardPayloadFromSelection(selection) {
        if (!selection || !selection.rangeCount) return null;
        return createClipboardPayloadFromRange(selection.getRangeAt(0));
    }

    function normalizeClipboardPlainText(text) {
        return String(text || '')
            .replace(/\r\n?/g, '\n');
    }

    function normalizeExternalClipboardPlainText(text) {
        return normalizeClipboardPlainText(text)
            .replace(/[\u000B\u000C\u2028\u2029]/g, '\n');
    }

    function parsePastedFenceOpening(line, options = {}) {
        const pattern = options.allowAnyIndent
            ? /^([ \t]*)(`{3,}|~{3,})(.*)$/
            : /^( {0,3})(`{3,}|~{3,})(.*)$/;
        const match = String(line || '').match(pattern);
        if (!match || (match[2][0] === '`' && match[3].includes('`'))) return null;
        return {
            indent: match[1] || '',
            marker: match[2][0],
            length: match[2].length,
            language: match[3].trim()
        };
    }

    function isPastedFenceClosing(line, fence) {
        const indentPrefix = fence.indent ? `[ \\t]{0,${fence.indent.length + 3}}` : ' {0,3}';
        return new RegExp(`^${indentPrefix}${fence.marker}{${fence.length},}[ \\t]*$`).test(line);
    }

    function stripPastedFenceIndent(line, indent) {
        if (!indent || !line) return line;
        if (line.startsWith(indent)) {
            return line.slice(indent.length);
        }
        const leadingMatch = line.match(/^[ \t]*/);
        const leading = leadingMatch ? leadingMatch[0] : '';
        return line.slice(Math.min(leading.length, indent.length));
    }

    function isOfficeClipboardHtml(rawHtml) {
        if (typeof rawHtml !== 'string' || rawHtml.trim() === '') return false;
        return /(?:class\s*=\s*["']?Mso|mso-|urn:schemas-microsoft-com:office|xmlns:(?:o|w|v)\s*=|<!--\s*\[if\s+(?:gte\s+)?mso|\bMicrosoft Word\b)/i.test(rawHtml);
    }

    function extractHtmlClipboardFragment(rawHtml) {
        if (typeof rawHtml !== 'string' || rawHtml === '') return '';
        const startMatch = rawHtml.match(/<!--\s*StartFragment\s*-->/i);
        if (startMatch && typeof startMatch.index === 'number') {
            const contentStart = startMatch.index + startMatch[0].length;
            const rest = rawHtml.slice(contentStart);
            const endMatch = rest.match(/<!--\s*EndFragment\s*-->/i);
            if (endMatch && typeof endMatch.index === 'number') {
                return rest.slice(0, endMatch.index);
            }
            return rest;
        }

        const bodyMatch = rawHtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
        if (bodyMatch) {
            return bodyMatch[1];
        }

        return rawHtml;
    }

    function cleanupExternalClipboardContainer(container) {
        if (!container || !container.querySelectorAll) return;

        container.querySelectorAll('*').forEach((element) => {
            Array.from(element.attributes || []).forEach((attr) => {
                const attrName = String(attr.name || '').toLowerCase();
                if (attrName === 'class' || attrName === 'id' || attrName === 'lang') {
                    element.removeAttribute(attr.name);
                }
            });
        });

        let changed = true;
        while (changed) {
            changed = false;
            Array.from(container.querySelectorAll('span')).forEach((span) => {
                if (!span.parentNode || span.attributes.length > 0) return;
                unwrapElement(span);
                changed = true;
            });
        }

        Array.from(container.querySelectorAll('p, div')).forEach((block) => {
            if ((block.textContent || '').replace(/[\u00A0\s]/g, '') !== '') return;
            if (block.querySelector('img, table, ul, ol, hr, pre, blockquote')) return;
            block.innerHTML = '<br>';
        });
    }

    function createOfficeClipboardHtml(rawHtml) {
        if (!isOfficeClipboardHtml(rawHtml)) return '';
        const fragmentHtml = extractHtmlClipboardFragment(rawHtml);
        if (!fragmentHtml.trim()) return '';

        const container = createSanitizedContainerFromHtml(fragmentHtml, {
            allowLocalImageResolution: false
        });
        container.querySelectorAll('[data-exclude-from-markdown="true"]').forEach((node) => node.remove());
        cleanupExternalClipboardContainer(container);

        const meaningfulText = (container.textContent || '')
            .replace(/[\u00A0\u200B\u200C\u200D\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, '')
            .trim();
        if (meaningfulText === '' && !container.querySelector('img, table, ul, ol, hr, pre, blockquote')) {
            return '';
        }

        return container.innerHTML;
    }

    function extractInternalHtmlFromMarkedClipboardHtml(rawHtml) {
        if (typeof rawHtml !== 'string' || rawHtml === '') return '';
        const startIndex = rawHtml.indexOf(INTERNAL_EDITOR_HTML_MARKER_START);
        if (startIndex === -1) return '';
        const contentStart = startIndex + INTERNAL_EDITOR_HTML_MARKER_START.length;
        const endIndex = rawHtml.indexOf(INTERNAL_EDITOR_HTML_MARKER_END, contentStart);
        if (endIndex === -1) return '';
        return rawHtml.slice(contentStart, endIndex);
    }

    function writeClipboardPayload(clipboardData, payload, fallbackText = '', plainTextOverride = null) {
        if (!clipboardData || !payload) return '';

        if (payload.html) {
            const markedHtml = `${INTERNAL_EDITOR_HTML_MARKER_START}${payload.html}${INTERNAL_EDITOR_HTML_MARKER_END}`;
            clipboardData.setData('text/html', markedHtml);
            try {
                clipboardData.setData(INTERNAL_EDITOR_HTML_CLIPBOARD_TYPE, payload.html);
            } catch (_error) {
                // Some clipboard implementations reject custom MIME types.
            }
        }

        const plainText = normalizeClipboardPlainText(
            typeof plainTextOverride === 'string'
                ? plainTextOverride
                : (payload.text || fallbackText || '')
        );
        if (plainText) {
            clipboardData.setData('text/plain', plainText);
            try {
                clipboardData.setData(INTERNAL_EDITOR_PLAIN_TEXT_CLIPBOARD_TYPE, plainText);
            } catch (_error) {
                // Some clipboard implementations reject custom MIME types.
            }
        }

        trustedClipboardImage = null;
        if (payload.html) {
            const template = document.createElement('template');
            template.innerHTML = payload.html;
            const images = Array.from(template.content.querySelectorAll('img')).map((image) => ({
                alt: image.getAttribute('alt') || '',
                markdownPath: image.getAttribute('data-md-path') || image.getAttribute('src') || ''
            }));
            trustedClipboardPayload = {
                html: payload.html,
                plainText,
                images,
                createdAt: Date.now()
            };
        } else {
            trustedClipboardPayload = null;
        }

        return plainText;
    }

    function getTrustedClipboardPayload(html, plainText) {
        const candidate = trustedClipboardPayload;
        // Chromium's native paste may add html/head/body wrappers inside our
        // markers, even though Clipboard.write() received a fragment. Compare
        // an inert, parsed fragment to the already serialized local snapshot so
        // these wrappers do not discard image provenance. All actual content
        // and attributes must still match exactly.
        const template = document.createElement('template');
        template.innerHTML = html;
        html = template.innerHTML;
        if (
            !candidate ||
            Date.now() - candidate.createdAt > TRUSTED_CLIPBOARD_PAYLOAD_MAX_AGE_MS ||
            candidate.html !== html ||
            candidate.plainText !== normalizeClipboardPlainText(plainText || '')
        ) {
            return null;
        }
        return candidate;
    }

    function getActiveTrustedClipboardImage() {
        const candidate = trustedClipboardImage;
        if (
            !candidate ||
            !candidate.signature ||
            candidate.sequence !== clipboardCopySequence ||
            Date.now() - candidate.createdAt > TRUSTED_CLIPBOARD_PAYLOAD_MAX_AGE_MS
        ) {
            return null;
        }
        return candidate;
    }

    function focusEditorWithoutScroll() {
        if (document.activeElement === editor) return;
        try {
            editor.focus({ preventScroll: true });
        } catch (focusError) {
            editor.focus();
        }
    }

    function selectImageNode(image) {
        if (!image || image.tagName !== 'IMG' || !editor.contains(image)) return false;
        const selection = window.getSelection();
        if (!selection) return false;
        const range = document.createRange();
        range.selectNode(image);
        selection.removeAllRanges();
        selection.addRange(range);
        updateImageCaretEdgeIndicators(selection);
        blockObjectSelection?.update?.();
        return true;
    }

    const IMAGE_CARET_LEFT_EDGE_CLASS = 'image-caret-left-edge';
    const IMAGE_CARET_RIGHT_EDGE_CLASS = 'image-caret-right-edge';
    const IMAGE_CARET_EDGE_ACTIVE_CLASS = 'image-caret-edge-active';

    function setImageCaretEdgeActive(isActive) {
        editor.classList.toggle(IMAGE_CARET_EDGE_ACTIVE_CLASS, !!isActive);
    }

    function clearImageCaretEdgeIndicators(options = {}) {
        const keepCaretActive = options && options.keepCaretActive === true;
        editor.querySelectorAll(`img.${IMAGE_CARET_LEFT_EDGE_CLASS}, img.${IMAGE_CARET_RIGHT_EDGE_CLASS}`).forEach((img) => {
            img.classList.remove(IMAGE_CARET_LEFT_EDGE_CLASS, IMAGE_CARET_RIGHT_EDGE_CLASS);
        });
        if (!keepCaretActive) {
            setImageCaretEdgeActive(false);
        }
    }

    function applyImageCaretEdgeIndicator(image, edge) {
        if (!image || image.tagName !== 'IMG' || !editor.contains(image)) {
            return false;
        }
        clearImageCaretEdgeIndicators({ keepCaretActive: true });
        if (edge === 'left') {
            image.classList.add(IMAGE_CARET_LEFT_EDGE_CLASS);
            setImageCaretEdgeActive(true);
            return true;
        }
        if (edge === 'right') {
            image.classList.add(IMAGE_CARET_RIGHT_EDGE_CLASS);
            setImageCaretEdgeActive(true);
            return true;
        }
        setImageCaretEdgeActive(false);
        return false;
    }

    function updateImageCaretEdgeIndicators(selectionOverride = null) {
        const previousLeftEdgeImage = editor.querySelector(`img.${IMAGE_CARET_LEFT_EDGE_CLASS}`);
        const previousRightEdgeImage = editor.querySelector(`img.${IMAGE_CARET_RIGHT_EDGE_CLASS}`);
        // Keep caret hidden while edge detection is in progress to avoid visual flicker.
        clearImageCaretEdgeIndicators({ keepCaretActive: true });

        const selection = selectionOverride || window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) {
            setImageCaretEdgeActive(false);
            return;
        }
        const range = selection.getRangeAt(0);
        if (!range || !editor.contains(range.startContainer)) {
            setImageCaretEdgeActive(false);
            return;
        }

        const directImage =
            range.startContainer &&
                range.startContainer.nodeType === Node.ELEMENT_NODE &&
                range.startContainer.tagName === 'IMG' &&
                editor.contains(range.startContainer)
                ? range.startContainer
                : null;
        if (directImage) {
            if (previousRightEdgeImage === directImage) {
                applyImageCaretEdgeIndicator(directImage, 'right');
                return;
            }
            if (previousLeftEdgeImage === directImage) {
                applyImageCaretEdgeIndicator(directImage, 'left');
                return;
            }
        }

        const imageAtLeftEdge = getCtrlKTargetImageAtLeftEdge(range);
        if (imageAtLeftEdge) {
            applyImageCaretEdgeIndicator(imageAtLeftEdge, 'left');
            return;
        }

        const imageAtRightEdge = getBackspaceTargetImageAtRightEdge(range);
        if (imageAtRightEdge) {
            applyImageCaretEdgeIndicator(imageAtRightEdge, 'right');
            return;
        }

        const imageBehind = (cursorManager && typeof cursorManager._getImageBehindFromCollapsedRange === 'function')
            ? cursorManager._getImageBehindFromCollapsedRange(range)
            : null;
        const imageAhead = (cursorManager && typeof cursorManager._getImageAheadFromCollapsedRange === 'function')
            ? cursorManager._getImageAheadFromCollapsedRange(range)
            : null;
        if (imageBehind && !imageAhead) {
            applyImageCaretEdgeIndicator(imageBehind, 'right');
            return;
        }
        if (imageAhead && !imageBehind) {
            applyImageCaretEdgeIndicator(imageAhead, 'left');
            return;
        }
        setImageCaretEdgeActive(false);
    }

    function syncImageCaretEdgeIndicatorsNow(selectionOverride = null) {
        const selection = selectionOverride || window.getSelection();
        updateImageCaretEdgeIndicators(selection);
        requestAnimationFrame(() => {
            updateImageCaretEdgeIndicators(selectionOverride || window.getSelection());
        });
    }

    function clearImageSelectionForLayoutResize() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;

        const range = selection.getRangeAt(0);
        const selectedImage = getSelectedImageNodeFromRange(range);
        if (!selectedImage) return;

        const caretRange = createAfterImageCaretRange(selectedImage, { ensureTextAnchor: true });
        selection.removeAllRanges();
        if (caretRange) {
            selection.addRange(caretRange);
        }
    }

    let caretScrollRaf = null;
    let caretScrollForcePending = false;
    let caretScrollRestoreTopPending = null;
    let searchCloseSelection = null;
    let historyCaretViewportOffsetPending = null;
    const caretScrollMargin = 8;

    function getNativeCaretRect(range) {
        if (!range) return null;

        const rects = range.getClientRects ? range.getClientRects() : null;
        if (rects && rects.length) {
            for (let index = 0; index < rects.length; index++) {
                if (isUsableCaretRect(rects[index])) {
                    return rects[index];
                }
            }
        }

        const boundingRect = range.getBoundingClientRect
            ? range.getBoundingClientRect()
            : null;
        return isUsableCaretRect(boundingRect) ? boundingRect : null;
    }

    function rectsHaveMatchingEdges(first, second) {
        if (!first || !second) return false;
        const tolerance = 0.5;
        return ['top', 'bottom', 'left', 'right'].every((edge) => (
            Number.isFinite(first[edge]) &&
            Number.isFinite(second[edge]) &&
            Math.abs(first[edge] - second[edge]) <= tolerance
        ));
    }

    function normalizeCollapsedCaretRect(range, measuredRect, allowEditorBoundaryFallback = false) {
        if (!range || !range.collapsed || !measuredRect) return measuredRect;

        const container = range.startContainer;
        const containerIsText = container && container.nodeType === Node.TEXT_NODE;
        const element = containerIsText ? container.parentElement : container;
        const isEditorBoundary = container === editor;
        let isWholeElementRect = false;
        if (element && typeof element.getBoundingClientRect === 'function') {
            isWholeElementRect = rectsHaveMatchingEdges(
                measuredRect,
                element.getBoundingClientRect()
            );
        }

        // At the editor boundary CursorManager returns the nearest block edge.
        // For other element containers, collapse only when it returned the entire
        // element bounds instead of an actual one-line caret rectangle.
        if (!isWholeElementRect && !(allowEditorBoundaryFallback && isEditorBoundary)) {
            return measuredRect;
        }

        const maxOffset = containerIsText
            ? String(container.textContent || '').length
            : (container && container.childNodes ? container.childNodes.length : 0);
        // CursorManager's editor-boundary fallback intentionally uses the end of
        // the preceding block whenever one exists. Other element fallbacks use
        // the element edge corresponding to their own child offset.
        const atEnd = isEditorBoundary
            ? range.startOffset > 0
            : (maxOffset > 0 && range.startOffset >= maxOffset);
        return collapseRectToCaretEdge(measuredRect, atEnd) || measuredRect;
    }

    function measureCaretRangeRect(range) {
        if (!range) return null;
        const nativeCaretRect = getNativeCaretRect(range);
        const rectFromManager = !nativeCaretRect && cursorManager && cursorManager._getCaretRect
            ? cursorManager._getCaretRect(range)
            : null;
        return normalizeCollapsedCaretRect(
            range,
            nativeCaretRect || rectFromManager,
            !nativeCaretRect
        );
    }

    function captureHistoryCaretViewportOffset() {
        if (Number.isFinite(historyCaretViewportOffsetPending)) return false;

        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
        const range = selection.getRangeAt(0);
        if (!editor.contains(range.startContainer)) return false;
        // Empty element and atomic selections have ambiguous visual affinity. The
        // preserved scrollTop remains their safer fallback.
        if (!range.startContainer || range.startContainer.nodeType !== Node.TEXT_NODE) {
            return false;
        }

        const caretRect = measureCaretRangeRect(range);
        if (!caretRect) return false;
        const editorRect = editor.getBoundingClientRect();
        const viewportBottom = editorRect.top + editor.clientHeight;
        if (caretRect.bottom < editorRect.top || caretRect.top > viewportBottom) {
            return false;
        }

        const viewportOffset = caretRect.top - editorRect.top;
        if (!Number.isFinite(viewportOffset)) return false;
        historyCaretViewportOffsetPending = viewportOffset;
        return true;
    }

    function ensureCodeBlockCaretVisible(range, caretRect) {
        if (!range || !range.collapsed || !caretRect) return;

        const codeBlock = domUtils.getParentElement(range.startContainer, 'CODE');
        const preBlock = codeBlock ? domUtils.getParentElement(codeBlock, 'PRE') : null;
        if (!codeBlock || !preBlock) return;
        if (codeBlock.clientWidth <= 0 || codeBlock.scrollWidth <= codeBlock.clientWidth + 1) return;

        const codeRect = codeBlock.getBoundingClientRect();
        if (!codeRect || codeRect.width <= 0) return;

        const caretLeft = Number.isFinite(caretRect.left) ? caretRect.left : caretRect.x;
        const caretRightRaw = Number.isFinite(caretRect.right)
            ? caretRect.right
            : (Number.isFinite(caretRect.x) ? caretRect.x + (caretRect.width || 0) : null);
        if (!Number.isFinite(caretLeft) || !Number.isFinite(caretRightRaw)) return;

        const caretRight = Math.max(caretLeft, caretRightRaw);
        const visibleLeft = codeRect.left + caretScrollMargin;
        const visibleRight = codeRect.right - caretScrollMargin;
        const maxScrollLeft = Math.max(0, codeBlock.scrollWidth - codeBlock.clientWidth);
        let nextScrollLeft = codeBlock.scrollLeft;

        if (caretLeft < visibleLeft) {
            nextScrollLeft -= visibleLeft - caretLeft;
        } else if (caretRight > visibleRight) {
            nextScrollLeft += caretRight - visibleRight;
        }

        const clampedScrollLeft = Math.max(0, Math.min(maxScrollLeft, Math.ceil(nextScrollLeft)));
        if (Math.abs(clampedScrollLeft - codeBlock.scrollLeft) >= 1) {
            codeBlock.scrollLeft = clampedScrollLeft;
        }
    }

    function preserveViewportAfterSearchClose() {
        const selection = window.getSelection();
        const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
        // Store fixed endpoints: a live Range would follow later typing and
        // accidentally suppress scrolling for the user's next edit as well.
        searchCloseSelection = range ? {
            startContainer: range.startContainer, startOffset: range.startOffset,
            endContainer: range.endContainer, endOffset: range.endOffset
        } : null;
        caretScrollForcePending = false;
        caretScrollRestoreTopPending = null;
        historyCaretViewportOffsetPending = null;
    }

    function ensureCaretVisible(force = false) {
        if (isUpdating) return;
        // Native selections can briefly collapse beside readonly display math.
        // A held-button selection owns the viewport until that gesture ends.
        if (!force && dragSelectionScroll?.isSelectingWithPointer) return;
        // Mouse click placement should not trigger additional auto-scroll corrections.
        // Browsers already scroll naturally for pointer caret placement.
        // Once a navigation key is pressed, however, its selection changes must reveal
        // the caret even when they occur immediately after that click.
        if (!force && lastCaretIntentSource === 'pointer' &&
            Date.now() - lastPointerCaretIntentTs < 250) return;
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;
        const range = selection.getRangeAt(0);
        if (!editor.contains(range.startContainer)) return;

        // Search close can emit selectionchange after an earlier animation
        // frame has already run. Keep that restored caret from pulling the
        // viewport back until the selection moves or navigation reveals it.
        if (!force && searchCloseSelection &&
            range.startContainer === searchCloseSelection.startContainer &&
            range.startOffset === searchCloseSelection.startOffset &&
            range.endContainer === searchCloseSelection.endContainer &&
            range.endOffset === searchCloseSelection.endOffset) {
            return;
        }
        searchCloseSelection = null;

        // Vertical navigation can select an atomic editor element instead of creating
        // a collapsed caret. Treat recognized keyboard-only node selections as caret
        // targets so they are revealed before navigation continues.
        // Table navigation can leave a collapsed range whose container is the HR
        // itself (HR, offset 0). It is still an atomic navigation target and has no
        // usable caret rectangle of its own, so reveal the element rectangle.
        const selectedHR = force ? isHRSelected() : null;
        const selectedCodeLabel = force && !selection.isCollapsed
            ? getSelectedCodeBlockLanguageLabel()
            : null;
        const selectedImage = force && !selection.isCollapsed
            ? getSelectedImageNodeFromRange(range)
            : null;
        const selectedAtomicElement = selectedHR || selectedCodeLabel || selectedImage;
        if (!selection.isCollapsed && !selectedAtomicElement && !force) return;

        // History restores can carry a normal text selection (for example a formatting
        // change). Reveal its focus/end edge without changing the actual selection.
        const caretRange = force && !selection.isCollapsed && !selectedAtomicElement
            ? (() => {
                const collapsedRange = range.cloneRange();
                collapsedRange.setStart(selection.focusNode, selection.focusOffset);
                collapsedRange.collapse(true);
                return collapsedRange;
            })()
            : range;

        // A native collapsed Range is the browser's actual painted caret position.
        // CursorManager's character/element heuristics are useful only as fallback:
        // at wrapped lines or empty nested items they can describe another line, or
        // even the full height of a list/code block.
        const caretRect = selectedAtomicElement
            ? selectedAtomicElement.getBoundingClientRect()
            : measureCaretRangeRect(caretRange);
        if (!caretRect) return;

        if (caretRange.collapsed && !selectedAtomicElement) {
            ensureCodeBlockCaretVisible(caretRange, caretRect);
        }

        const isEditorEndBoundary = caretRange.collapsed && caretRange.startContainer === editor &&
            caretRange.startOffset >= (editor.childNodes ? editor.childNodes.length : 0);
        const editorViewportRect = editor.getBoundingClientRect();
        if (isEditorEndBoundary && caretRect.bottom < editorViewportRect.top) {
            return;
        }

        const nextScrollTop = calculateCaretRevealScrollTop({
            scrollTop: editor.scrollTop,
            scrollHeight: editor.scrollHeight,
            clientHeight: editor.clientHeight,
            viewportTop: editorViewportRect.top,
            viewportBottom: editorViewportRect.top + editor.clientHeight,
            targetTop: caretRect.top,
            targetBottom: caretRect.bottom,
            margin: caretScrollMargin
        });
        if (Math.abs(nextScrollTop - editor.scrollTop) >= 1) {
            editor.scrollTop = nextScrollTop;
        }
    }

    function scheduleEnsureCaretVisible(force = false, preservedScrollTop = null) {
        if (force) {
            caretScrollForcePending = true;
        }
        if (
            Number.isFinite(preservedScrollTop) &&
            !Number.isFinite(caretScrollRestoreTopPending)
        ) {
            caretScrollRestoreTopPending = preservedScrollTop;
        }
        if (caretScrollRaf) return;
        caretScrollRaf = requestAnimationFrame(() => {
            caretScrollRaf = null;
            const shouldForce = caretScrollForcePending && lastCaretIntentSource === 'keyboard';
            caretScrollForcePending = false;
            const restoreScrollTop = caretScrollRestoreTopPending;
            caretScrollRestoreTopPending = null;
            const desiredCaretViewportOffset = historyCaretViewportOffsetPending;
            historyCaretViewportOffsetPending = null;

            let alignedToHistoryCaret = false;
            if (shouldForce && Number.isFinite(desiredCaretViewportOffset)) {
                const selection = window.getSelection();
                const range = selection && selection.rangeCount && selection.isCollapsed
                    ? selection.getRangeAt(0)
                    : null;
                const caretRect = range && editor.contains(range.startContainer)
                    ? measureCaretRangeRect(range)
                    : null;
                if (caretRect) {
                    const editorRect = editor.getBoundingClientRect();
                    const nextScrollTop = calculateCaretAnchorScrollTop({
                        scrollTop: editor.scrollTop,
                        scrollHeight: editor.scrollHeight,
                        clientHeight: editor.clientHeight,
                        currentCaretViewportOffset: caretRect.top - editorRect.top,
                        desiredCaretViewportOffset
                    });
                    if (Math.abs(nextScrollTop - editor.scrollTop) >= 1) {
                        editor.scrollTop = nextScrollTop;
                    }
                    alignedToHistoryCaret = true;
                }
            }
            if (shouldForce && !alignedToHistoryCaret && Number.isFinite(restoreScrollTop)) {
                editor.scrollTop = restoreScrollTop;
            }
            ensureCaretVisible(shouldForce);
        });
    }

    function revealCaretAfterKeyboardNavigation() {
        // The synchronous pass handles ordinary key presses. The forced RAF pass
        // handles WebView selection/layout updates that settle after keydown returns.
        historyCaretViewportOffsetPending = null;
        caretScrollRestoreTopPending = null;
        lastCaretIntentSource = 'keyboard';
        ensureCaretVisible(true);
        scheduleEnsureCaretVisible(true);
    }

    function revealCaretAfterHistoryRestore(preservedScrollTop) {
        // Run after StateManager's final selection pass. The pre-command viewport
        // anchor keeps a same-line Undo visually stationary even if Chromium tried
        // to scroll the restored selection during the intervening layout.
        lastCaretIntentSource = 'keyboard';
        scheduleEnsureCaretVisible(true, preservedScrollTop);
    }

    function focusEditorAndRevealCaret() {
        try {
            editor.focus({ preventScroll: true });
        } catch (e) {
            editor.focus();
        }
        ensureCaretVisible();
        requestAnimationFrame(() => {
            ensureCaretVisible();
        });
    }

    function createCheckboxElement() {
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        return checkbox;
    }

    // チェックボックスli内の最初のテキストノードを取得（チェックボックスとサブリストを除く）
    function getFirstDirectTextNodeAfterCheckbox(li) {
        if (!li) return null;
        const checkbox = li.querySelector(':scope > input[type="checkbox"]');
        let passedCheckbox = !checkbox;
        for (let child of li.childNodes) {
            if (child === checkbox) {
                passedCheckbox = true;
                continue;
            }
            if (!passedCheckbox) {
                continue;
            }
            if (child.nodeType === Node.ELEMENT_NODE && child.tagName === 'INPUT') continue;
            if (child.nodeType === Node.TEXT_NODE) return child;
            if (child.nodeType === Node.ELEMENT_NODE &&
                child.tagName !== 'UL' && child.tagName !== 'OL') {
                const tn = domUtils.getFirstTextNode(child);
                if (tn) return tn;
            }
        }
        return null;
    }

    // チェックボックスli内テキストの最小カーソル位置を取得
    function getCheckboxTextMinOffset(li) {
        const textNode = getFirstDirectTextNodeAfterCheckbox(li);
        if (!textNode) return 0;
        const text = textNode.textContent || '';
        const visibleText = text.replace(/[\u200B\u2060\uFEFF\u00A0]/g, '');
        if (visibleText === '') {
            return 0;
        }
        let offset = 0;
        while (offset < text.length && (text[offset] === '\u200B' || text[offset] === '\u2060')) {
            offset++;
        }
        return offset;
    }

    const CHECKBOX_PLACEHOLDER_BREAK_ATTRIBUTE = 'data-mdw-checkbox-placeholder';

    function ensureCheckboxLeadingSpace(li) {
        if (!li) return;
        const checkbox = li.querySelector(':scope > input[type="checkbox"]');
        if (!checkbox) return;
        ensureCheckboxTextAnchor(li, checkbox);
        syncCheckboxPlaceholderBreak(li, checkbox);
    }

    // A task item with nothing on its line has no line box, so Chrome draws the
    // caret at the absolutely positioned checkbox, i.e. on its left. A BR gives
    // the item a line, as in <p><br></p>, and the caret then sits where text goes.
    // The BR is left out of the Markdown and removed once the item has content.
    // Keep that line before nested lists too, which are inline blocks so they
    // don't inherit a completed parent's text decoration.
    function syncCheckboxPlaceholderBreak(li, checkbox) {
        const placeholders = [];
        let isEmpty = true;
        for (const child of li.childNodes) {
            if (child === checkbox) continue;
            if (child.nodeType === Node.TEXT_NODE) {
                // Collapsible whitespace renders nothing.
                if (/[^\t\n\r ]/.test(child.textContent || '')) isEmpty = false;
            } else if (child.nodeType === Node.ELEMENT_NODE) {
                if (child.tagName === 'UL' || child.tagName === 'OL') continue;
                if (child.tagName === 'BR' && child.hasAttribute(CHECKBOX_PLACEHOLDER_BREAK_ATTRIBUTE)) {
                    placeholders.push(child);
                } else {
                    isEmpty = false;
                }
            }
        }

        const kept = isEmpty ? placeholders.shift() : null;
        placeholders.forEach(br => br.remove());
        if (!isEmpty || kept) return;

        const br = document.createElement('br');
        br.setAttribute(CHECKBOX_PLACEHOLDER_BREAK_ATTRIBUTE, 'true');
        br.setAttribute('data-exclude-from-markdown', 'true');
        const firstSublist = Array.from(li.children).find(child => child.tagName === 'UL' || child.tagName === 'OL');
        li.insertBefore(br, firstSublist || null);
    }

    // A placeholder outside a task item (the checkbox was removed, or the line
    // was moved into another block) goes away, unless it is all its block holds:
    // then it stays as a plain BR so the empty block keeps its line.
    function releaseStrayCheckboxPlaceholderBreaks() {
        editor.querySelectorAll(`br[${CHECKBOX_PLACEHOLDER_BREAK_ATTRIBUTE}]`).forEach(br => {
            const parent = br.parentElement;
            if (!parent) return;
            if (parent.tagName === 'LI' && hasCheckboxAtStart(parent)) return;
            const hasOtherContent = Array.from(parent.childNodes).some(node =>
                node !== br &&
                (node.nodeType === Node.ELEMENT_NODE ||
                    (node.nodeType === Node.TEXT_NODE && /[^\t\n\r ]/.test(node.textContent || '')))
            );
            if (hasOtherContent) {
                br.remove();
            } else {
                br.removeAttribute(CHECKBOX_PLACEHOLDER_BREAK_ATTRIBUTE);
                br.removeAttribute('data-exclude-from-markdown');
            }
        });
    }

    function ensureCheckboxTextAnchor(li, checkbox) {
        const isPlaceholderOnlyListNode = (node) => {
            if (!node) return true;
            if (node.nodeType === Node.TEXT_NODE) {
                return (node.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '').trim() === '';
            }
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return true;
            }
            if (node.tagName === 'BR') {
                return true;
            }
            if (node.tagName === 'UL' || node.tagName === 'OL' || node.tagName === 'INPUT' || node.tagName === 'IMG') {
                return false;
            }
            const children = Array.from(node.childNodes || []);
            if (!children.length) {
                return (node.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '').trim() === '';
            }
            return children.every((child) => isPlaceholderOnlyListNode(child));
        };

        let firstContentNode = null;
        let firstSublist = null;
        for (const child of li.childNodes) {
            if (child === checkbox) continue;
            if (child.nodeType === Node.ELEMENT_NODE && child.tagName === 'INPUT') continue;
            if (child.nodeType === Node.ELEMENT_NODE &&
                (child.tagName === 'UL' || child.tagName === 'OL')) {
                if (!firstSublist) {
                    firstSublist = child;
                }
                continue;
            }
            firstContentNode = child;
            break;
        }

        if (firstContentNode && firstContentNode.nodeType === Node.TEXT_NODE) {
            const text = firstContentNode.textContent || '';
            if (/^[ \u00A0]/.test(text)) {
                // Markdown parser keeps a separator space after checkbox marker.
                // Keep DOM text clean so caret-at-start behaves like plain text.
                firstContentNode.textContent = text.slice(1) || '';
            } else if (text === '') {
                // Keep an invisible anchor so caret starts on the text side of checkbox.
                firstContentNode.textContent = '';
            }
            return;
        }

        if (
            firstContentNode &&
            firstContentNode.nodeType === Node.ELEMENT_NODE &&
            firstContentNode.tagName !== 'UL' &&
            firstContentNode.tagName !== 'OL' &&
            isPlaceholderOnlyListNode(firstContentNode)
        ) {
            firstContentNode.remove();
            firstContentNode = null;
        }

        // Empty checkbox list items can carry a BR from an empty paragraph.
        // Replace it with a ZWSP text anchor so caret stays on the text side.
        if (firstContentNode &&
            firstContentNode.nodeType === Node.ELEMENT_NODE &&
            firstContentNode.tagName === 'BR') {
            const anchorNode = document.createTextNode('');
            firstContentNode.replaceWith(anchorNode);
            return;
        }

        if (!getFirstDirectTextNodeAfterCheckbox(li)) {
            const anchorNode = document.createTextNode('');
            if (firstContentNode) {
                li.insertBefore(anchorNode, firstContentNode);
            } else if (firstSublist) {
                li.insertBefore(anchorNode, firstSublist);
            } else {
                const nextNode = checkbox.nextSibling;
                if (nextNode) {
                    li.insertBefore(anchorNode, nextNode);
                } else {
                    li.appendChild(anchorNode);
                }
            }
        }
    }

    function normalizeCheckboxListItems(root = editor) {
        if (!root || !root.querySelectorAll) return;
        root.querySelectorAll('li').forEach(li => {
            // The Markdown parser and explicit typing/paste commands create
            // task inputs. Rendered text cannot tell an escaped marker or a
            // literal code sample apart from task syntax.
            if (hasCheckboxAtStart(li)) {
                ensureCheckboxLeadingSpace(li);
            }
        });
    }

    function isBlockElement(node) {
        if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
        const tag = node.tagName;
        if (tag === 'P' || tag === 'DIV' || tag === 'UL' || tag === 'OL' || tag === 'PRE' || tag === 'TABLE' ||
            tag === 'BLOCKQUOTE' || tag === 'HR') {
            return true;
        }
        return /^H[1-6]$/.test(tag);
    }

    function getDirectNodesFromEditor(range, root = editor) {
        if (!range || !root) return [];
        const isBoundary = node => isBlockElement(node) ||
            node.matches?.('[data-exclude-from-markdown="true"], [aria-hidden="true"], [data-mdw-math="display"]');
        let startNode = null;

        if (range.startContainer === root) {
            startNode = root.childNodes[range.startOffset] || null;
        } else if (range.startContainer.nodeType === Node.TEXT_NODE &&
            range.startContainer.parentElement === root) {
            startNode = range.startContainer;
        } else if (range.startContainer.nodeType === Node.ELEMENT_NODE &&
            range.startContainer.parentElement === root) {
            startNode = range.startContainer;
        } else {
            let current = range.startContainer.nodeType === Node.ELEMENT_NODE
                ? range.startContainer
                : range.startContainer.parentElement;
            while (current && current !== root) {
                if (current.parentElement === root) {
                    startNode = current;
                    break;
                }
                if (isBoundary(current)) return [];
                current = current.parentElement;
            }
        }

        if (!startNode) return [];
        if (isBoundary(startNode)) return [];

        let startIndex = Array.prototype.indexOf.call(root.childNodes, startNode);
        if (startIndex < 0) return [];
        while (startIndex > 0) {
            const prev = root.childNodes[startIndex - 1];
            if (isBoundary(prev)) break;
            startIndex -= 1;
        }

        const nodes = [];
        for (let i = startIndex; i < root.childNodes.length; i++) {
            const node = root.childNodes[i];
            if (isBoundary(node)) break;
            nodes.push(node);
        }
        return nodes;
    }

    function getLastDirectTextNode(listItem) {
        const walker = document.createTreeWalker(listItem, NodeFilter.SHOW_TEXT, null);
        let lastDirectTextNode = null;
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
                lastDirectTextNode = node;
            }
        }
        return lastDirectTextNode;
    }

    function getLastMeaningfulDirectTextNode(listItem) {
        const walker = document.createTreeWalker(listItem, NodeFilter.SHOW_TEXT, null);
        let lastMeaningfulTextNode = null;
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
            if (inSublist) continue;

            const cleaned = (node.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '');
            if (cleaned.trim() === '') continue;
            lastMeaningfulTextNode = node;
        }
        return lastMeaningfulTextNode;
    }

    function getDirectTextNodes(listItem) {
        if (!listItem) return [];
        const nodes = [];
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
                nodes.push(node);
            }
        }
        return nodes;
    }

    function getCollapsedDirectTextOffsetInListItem(listItem, range) {
        if (!listItem || !range || !range.collapsed) return null;
        if (!listItem.contains(range.startContainer) && range.startContainer !== listItem) return null;

        const directTextNodes = getDirectTextNodes(listItem);
        if (directTextNodes.length === 0) {
            return 0;
        }

        let accumulated = 0;
        for (const node of directTextNodes) {
            const length = (node.textContent || '').length;
            if (range.startContainer === node) {
                return accumulated + Math.max(0, Math.min(range.startOffset, length));
            }
            accumulated += length;
        }

        if (range.startContainer === listItem) {
            return range.startOffset <= 1 ? 0 : accumulated;
        }

        try {
            const firstNode = directTextNodes[0];
            const probeRange = document.createRange();
            probeRange.setStart(firstNode, 0);
            probeRange.setEnd(range.startContainer, range.startOffset);
            return Math.max(0, probeRange.toString().length);
        } catch (_error) {
            return null;
        }
    }

    function setCaretAtCollapsedDirectTextOffsetInListItem(listItem, absoluteOffset) {
        if (!listItem) return false;
        const selection = window.getSelection();
        if (!selection) return false;

        const safeOffset = Math.max(0, Number.isFinite(absoluteOffset) ? absoluteOffset : 0);
        let directTextNodes = getDirectTextNodes(listItem);

        if (directTextNodes.length === 0) {
            const anchorNode = document.createTextNode('');
            const firstSublist = Array.from(listItem.children || []).find(
                child => child.tagName === 'UL' || child.tagName === 'OL'
            );
            if (firstSublist) {
                listItem.insertBefore(anchorNode, firstSublist);
            } else {
                listItem.appendChild(anchorNode);
            }
            directTextNodes = [anchorNode];
        }

        let remaining = safeOffset;
        let targetNode = directTextNodes[directTextNodes.length - 1];
        let targetOffset = (targetNode.textContent || '').length;

        for (const node of directTextNodes) {
            const length = (node.textContent || '').length;
            if (remaining <= length) {
                targetNode = node;
                targetOffset = remaining;
                break;
            }
            remaining -= length;
        }

        const firstCheckboxTextNode = hasCheckboxAtStart(listItem)
            ? getFirstDirectTextNodeAfterCheckbox(listItem)
            : null;
        if (firstCheckboxTextNode && targetNode === firstCheckboxTextNode) {
            const minOffset = getCheckboxTextMinOffset(listItem);
            targetOffset = Math.max(minOffset, targetOffset);
        }

        placeCollapsedCaret(selection, targetNode, Math.max(0, Math.min(targetOffset, (targetNode.textContent || '').length)));
        return true;
    }

    function setCaretAtCollapsedTextOffsetInElement(element, absoluteOffset) {
        if (!element) return false;
        const selection = window.getSelection();
        if (!selection) return false;

        const safeOffset = Math.max(0, Number.isFinite(absoluteOffset) ? absoluteOffset : 0);
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, null);
        let node;
        let remaining = safeOffset;
        let lastNode = null;

        while (node = walker.nextNode()) {
            lastNode = node;
            const length = (node.textContent || '').length;
            if (remaining <= length) {
                placeCollapsedCaret(selection, node, remaining);
                return true;
            }
            remaining -= length;
        }

        const range = document.createRange();
        if (lastNode) {
            range.setStart(lastNode, (lastNode.textContent || '').length);
        } else {
            range.setStart(element, 0);
        }
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
    }

    function getFirstDirectTextNode(listItem) {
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
                return node;
            }
        }
        return null;
    }

    function getPreferredFirstTextNodeForElement(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) return null;
        if (element.matches('[data-mdw-callout="true"]') || element.querySelector('[data-mdw-callout="true"]')) {
            const bodyBlock = cursorManager._getCalloutBoundaryBlock(element, 'down');
            if (bodyBlock !== element) {
                const content = bodyBlock.tagName === 'PRE' ? bodyBlock.querySelector('code') || bodyBlock : bodyBlock;
                return getPreferredFirstTextNodeForElement(content) || content;
            }
        }
        if (element.tagName === 'BLOCKQUOTE') {
            const firstParagraph = element.querySelector(':scope > p');
            if (firstParagraph) {
                const firstParagraphText = (firstParagraph.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '').trim();
                const firstParagraphHasBr = !!firstParagraph.querySelector('br');
                if (firstParagraphText === '' || firstParagraphHasBr) {
                    // Keep caret on the first (possibly empty) quote line instead of
                    // skipping to the next non-empty text node.
                    return firstParagraph;
                }
            }
        }
        if (element.tagName === 'UL' || element.tagName === 'OL') {
            const firstLi = element.querySelector('li');
            if (!firstLi) return null;
            if (hasCheckboxAtStart(firstLi)) {
                return getFirstDirectTextNodeAfterCheckbox(firstLi) ||
                    getFirstDirectTextNode(firstLi) ||
                    getLastDirectTextNode(firstLi);
            }
            return getFirstDirectTextNode(firstLi) || getLastDirectTextNode(firstLi);
        }
        return domUtils.getFirstTextNode(element);
    }

    function getListItemFromRange(range, direction = 'down') {
        if (!range) return null;
        const resolveVisibleListItem = (listItem, preferredDirection = direction) => {
            if (!listItem ||
                listItem.tagName !== 'LI' ||
                listItem.getAttribute?.('data-mdw-indent-wrapper') !== 'true') {
                return listItem;
            }
            const nestedList = getNestedListContainerForListItem(listItem);
            const children = nestedList
                ? Array.from(nestedList.children || []).filter(child => child.tagName === 'LI')
                : [];
            const target = preferredDirection === 'up'
                ? children[children.length - 1]
                : children[0];
            return target ? resolveVisibleListItem(target, preferredDirection) : listItem;
        };

        const resolveFromListContainerBoundary = (container, offset) => {
            if (!container) return null;
            let listContainer = null;
            if (container.nodeType === Node.ELEMENT_NODE &&
                (container.tagName === 'UL' || container.tagName === 'OL')) {
                listContainer = container;
            } else if (container.parentElement &&
                (container.parentElement.tagName === 'UL' || container.parentElement.tagName === 'OL')) {
                listContainer = container.parentElement;
            }
            if (!listContainer) return null;

            const nodes = Array.from(listContainer.childNodes || []);
            const pickFromIndex = (startIndex) => {
                if (nodes.length === 0) return null;
                const clamped = Math.max(0, Math.min(startIndex, nodes.length - 1));
                if (direction === 'up') {
                    for (let i = clamped; i >= 0; i--) {
                        const node = nodes[i];
                        if (node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI') {
                            return resolveVisibleListItem(node, direction);
                        }
                    }
                    for (let i = clamped + 1; i < nodes.length; i++) {
                        const node = nodes[i];
                        if (node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI') {
                            return resolveVisibleListItem(node, direction);
                        }
                    }
                    return null;
                }
                for (let i = clamped; i < nodes.length; i++) {
                    const node = nodes[i];
                    if (node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI') {
                        return resolveVisibleListItem(node, direction);
                    }
                }
                for (let i = clamped - 1; i >= 0; i--) {
                    const node = nodes[i];
                    if (node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI') {
                        return resolveVisibleListItem(node, direction);
                    }
                }
                return null;
            };

            if (container === listContainer) {
                const parentListItem = domUtils.getParentElement(listContainer, 'LI');
                if (direction === 'up' && parentListItem && offset <= 0) {
                    const firstChildListItem = nodes.find(
                        node => node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI'
                    ) || null;
                    if (parentListItem.getAttribute?.('data-mdw-indent-wrapper') === 'true' && firstChildListItem) {
                        return firstChildListItem;
                    }
                    if (firstChildListItem && cursorManager && typeof cursorManager._getCaretRect === 'function') {
                        const caretRect = cursorManager._getCaretRect(range);
                        const firstChildRect = firstChildListItem.getBoundingClientRect
                            ? firstChildListItem.getBoundingClientRect()
                            : null;
                        if (caretRect && firstChildRect &&
                            Number.isFinite(caretRect.top) &&
                            Number.isFinite(firstChildRect.top) &&
                            caretRect.top >= firstChildRect.top - 2) {
                            return firstChildListItem;
                        }
                    }
                    return parentListItem;
                }
                if (direction === 'down' && parentListItem && offset >= nodes.length) {
                    if (parentListItem.getAttribute?.('data-mdw-indent-wrapper') === 'true') {
                        for (let i = nodes.length - 1; i >= 0; i--) {
                            const node = nodes[i];
                            if (node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI') {
                                return node;
                            }
                        }
                    }
                    return parentListItem;
                }
                const baseIndex = direction === 'up' ? offset - 1 : offset;
                return pickFromIndex(baseIndex);
            }

	            const boundaryIndex = nodes.indexOf(container);
	            if (boundaryIndex === -1) {
	                return null;
	            }
	            const baseIndex = direction === 'up' ? boundaryIndex - 1 : boundaryIndex + 1;
	            return pickFromIndex(baseIndex);
	        };

	        const resolveFromContainer = (container, offset) => {
	            const fromBoundary = resolveFromListContainerBoundary(container, offset);
	            if (fromBoundary) return fromBoundary;
	            return resolveVisibleListItem(domUtils.getParentElement(container, 'LI'), direction);
	        };

        let listItem = resolveFromContainer(range.startContainer, range.startOffset);
        if (listItem) return listItem;
        listItem = resolveFromContainer(range.endContainer, range.endOffset);
        if (listItem) return listItem;
        if (cursorManager && typeof cursorManager._getListItemFromContainer === 'function') {
            listItem = cursorManager._getListItemFromContainer(range.startContainer, range.startOffset, direction);
            if (listItem) return listItem;
            listItem = cursorManager._getListItemFromContainer(range.endContainer, range.endOffset, direction);
        }
        if (listItem) return listItem;

        const resolveFromEditorBoundary = (container, offset) => {
            if (container !== editor || !editor.childNodes || editor.childNodes.length === 0) return null;
            const children = Array.from(editor.childNodes);
            const primaryIndex = direction === 'up'
                ? Math.max(0, Math.min(offset - 1, children.length - 1))
                : Math.max(0, Math.min(offset, children.length - 1));
            const fallbackIndex = direction === 'up'
                ? Math.max(0, Math.min(offset, children.length - 1))
                : Math.max(0, Math.min(offset - 1, children.length - 1));
            for (const idx of [primaryIndex, fallbackIndex]) {
                const node = children[idx];
                if (!node || node.nodeType !== Node.ELEMENT_NODE) continue;
                if (node.tagName === 'LI') return node;
                const items = node.querySelectorAll ? node.querySelectorAll('li') : [];
                if (items.length > 0) {
                    return direction === 'up' ? items[items.length - 1] : items[0];
                }
            }
            return null;
        };

        listItem = resolveFromEditorBoundary(range.startContainer, range.startOffset);
        if (listItem) return listItem;
        listItem = resolveFromEditorBoundary(range.endContainer, range.endOffset);
        return listItem || null;
    }

    function getSelectedListItemsFromRange(range) {
        if (!range || range.collapsed) return [];
        if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) {
            return [];
        }

        const allListItems = Array.from(editor.querySelectorAll('li'));
        if (allListItems.length === 0) return [];

        const intersectedItems = allListItems.filter((item) => rangeIntersectsNodeSafely(range, item));
        if (intersectedItems.length > 0) {
            return intersectedItems;
        }

        const resolveBoundaryListItem = (container, offset, direction) => {
            const direct = domUtils.getParentElement(container, 'LI');
            if (direct) return direct;
            if (cursorManager && typeof cursorManager._getListItemFromContainer === 'function') {
                const resolved = cursorManager._getListItemFromContainer(container, offset, direction);
                if (resolved) return resolved;
            }
            return null;
        };

        const startListItem = resolveBoundaryListItem(range.startContainer, range.startOffset, 'down');
        const endListItem = resolveBoundaryListItem(range.endContainer, range.endOffset, 'up');

        if (startListItem && endListItem) {
            const startIndex = allListItems.indexOf(startListItem);
            const endIndex = allListItems.indexOf(endListItem);
            if (startIndex !== -1 && endIndex !== -1) {
                const from = Math.min(startIndex, endIndex);
                const to = Math.max(startIndex, endIndex);
                return allListItems.slice(from, to + 1);
            }
        }

        return [];
    }

    function rangeIntersectsListItemDirectContent(range, listItem) {
        if (!range || !listItem || listItem.tagName !== 'LI') return false;

        let hasDirectContent = false;
        for (const child of Array.from(listItem.childNodes || [])) {
            if (child.nodeType === Node.ELEMENT_NODE &&
                (child.tagName === 'UL' || child.tagName === 'OL')) {
                continue;
            }
            hasDirectContent = true;
            if (rangeIntersectsNodeSafely(range, child)) {
                return true;
            }
        }

        // Items without direct content (nested list only) still need a fallback.
        return !hasDirectContent && rangeIntersectsNodeSafely(range, listItem);
    }

    // Whether anything a reader sees lies between the start of the list item
    // and the boundary point. Checkboxes, whitespace and placeholders do not count.
    function hasListLineContentBefore(listItem, container, offset) {
        try {
            const probe = document.createRange();
            probe.setStart(listItem, 0);
            probe.setEnd(container, offset);
            const fragment = probe.cloneContents();
            if ((fragment.textContent || '').replace(/[\s\u00A0\u200B\u2060\uFEFF]/g, '') !== '') {
                return true;
            }
            return !!fragment.querySelector('img, video, audio, iframe, svg, canvas, hr, table');
        } catch (_e) {
            return true;
        }
    }

    // The list item whose line holds a boundary point, and whether the point
    // is at the start of that line. An item's line runs from its start to its
    // first nested list. A point between items starts the next item's line, and
    // a point after a nested list ends the last line in it. The answer depends
    // on content, not on how the browser wrote the point: (text, 0) and (li, 0)
    // at the start of a line are the same.
    function getListLineAtBoundary(container, offset) {
        if (!container || !editor.contains(container)) return null;

        const isListElement = (node) => !!(node && node.nodeType === Node.ELEMENT_NODE &&
            (node.tagName === 'UL' || node.tagName === 'OL'));
        const getLastLineIn = (element) => {
            const items = element.querySelectorAll('li');
            if (items.length > 0) return items[items.length - 1];
            return element.tagName === 'LI' ? element : null;
        };

        let list = null;
        let index = 0;
        if (isListElement(container)) {
            list = container;
            index = offset;
        } else if (container.nodeName !== 'LI' && isListElement(container.parentNode)) {
            // A node directly in a list (such as whitespace) sits between items.
            list = container.parentNode;
            index = Array.prototype.indexOf.call(list.childNodes, container) + (offset > 0 ? 1 : 0);
        }
        if (list) {
            const nextItem = Array.from(list.childNodes).slice(index).find((child) =>
                child.nodeType === Node.ELEMENT_NODE && child.tagName === 'LI'
            );
            if (nextItem) return { item: nextItem, atLineStart: true };
            const lastItem = getLastLineIn(list);
            return lastItem ? { item: lastItem, atLineStart: false } : null;
        }

        const listItem = domUtils.getParentElement(container, 'LI');
        if (!listItem || !editor.contains(listItem)) return null;

        if (container === listItem) {
            const firstNestedListIndex = Array.from(listItem.childNodes).findIndex(isListElement);
            if (firstNestedListIndex !== -1 && offset > firstNestedListIndex) {
                return { item: getLastLineIn(listItem), atLineStart: false };
            }
        }
        return {
            item: listItem,
            atLineStart: !hasListLineContentBefore(listItem, container, offset)
        };
    }

    // An item with nested lists and nothing else, such as the wrapper that
    // indenting a first item creates, has no line of its own on screen.
    function isLineLessListItem(listItem) {
        let hasNestedList = false;
        for (const child of Array.from(listItem.childNodes)) {
            if (child.nodeType === Node.ELEMENT_NODE &&
                (child.tagName === 'UL' || child.tagName === 'OL')) {
                hasNestedList = true;
            } else if (child.nodeType === Node.ELEMENT_NODE ||
                (child.nodeType === Node.TEXT_NODE &&
                    /[^ \t\n\r\u200B\u2060\uFEFF]/.test(child.textContent || ''))) {
                return false;
            }
        }
        return hasNestedList;
    }

    function getTabOperationTargetListItems(range, fallbackListItem) {
        const selectedListItems = getSelectedListItemsFromRange(range);
        if (selectedListItems.length === 0) {
            return fallbackListItem ? [fallbackListItem] : [];
        }

        // Move the lines from the start line to the end line, as a text editor
        // does: a selection that ends at the start of a line leaves that line
        // out. Items with no line of their own never move. Their children are
        // moved one by one, and moving a wrapper without its first child left
        // an empty item behind.
        // Selected children are targets too. Tab moves each item on its own
        // (ListManager leaves an item's children at their depth), so a selected
        // parent and child must both move: parents first for indent and, as
        // the caller reverses the order, children first for outdent. That
        // keeps the child under its parent.
        const allListItems = Array.from(editor.querySelectorAll('li'));
        const startLine = getListLineAtBoundary(range.startContainer, range.startOffset);
        const endLine = getListLineAtBoundary(range.endContainer, range.endOffset);
        const from = allListItems.indexOf(startLine ? startLine.item : selectedListItems[0]);
        let to = allListItems.indexOf(endLine ? endLine.item : selectedListItems[selectedListItems.length - 1]);
        if (endLine && endLine.atLineStart && to > from) {
            to -= 1;
        }
        const lineItems = from === -1 || to === -1 || from > to
            ? selectedListItems
            : allListItems.slice(from, to + 1);
        const targets = lineItems.filter((item) => !isLineLessListItem(item));
        if (targets.length > 0) {
            return targets;
        }
        return fallbackListItem ? [fallbackListItem] : [];
    }

    function restoreRangeSelectionAroundListItems(listItems) {
        if (!Array.isArray(listItems) || listItems.length === 0) return false;

        const connectedItems = listItems.filter((item) =>
            item &&
            item.isConnected &&
            item.tagName === 'LI' &&
            editor.contains(item) &&
            item.parentNode
        );
        if (connectedItems.length === 0) return false;

        const sortedItems = connectedItems.slice().sort((a, b) => {
            if (a === b) return 0;
            const pos = a.compareDocumentPosition(b);
            if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
            if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
            return 0;
        });

        const first = sortedItems[0];
        const last = sortedItems[sortedItems.length - 1];
        if (!first || !last || !first.parentNode || !last.parentNode) return false;

        try {
            const newRange = document.createRange();
            newRange.setStartBefore(first);
            newRange.setEndAfter(last);
            return applySelectionRange(window.getSelection(), newRange);
        } catch (_e) {
            return false;
        }
    }

    function mergeNestedListsIntoListItem(targetListItem, sourceListItem) {
        if (!targetListItem || !sourceListItem || targetListItem === sourceListItem) {
            return false;
        }
        const sublists = getDirectNestedListsForListItem(sourceListItem);
        if (sublists.length === 0) {
            return false;
        }
        sublists.forEach((sublist) => {
            const targetLastChild = targetListItem.lastElementChild;
            if (targetLastChild && targetLastChild.tagName === sublist.tagName) {
                while (sublist.firstChild) {
                    targetLastChild.appendChild(sublist.firstChild);
                }
                sublist.remove();
            } else {
                targetListItem.appendChild(sublist);
            }
        });
        return true;
    }

    function convertEmptiedListItemToIndentWrapper(listItem) {
        if (!listItem || listItem.tagName !== 'LI' || !hasNestedListChild(listItem)) {
            return false;
        }
        Array.from(listItem.childNodes || []).forEach((child) => {
            if (child.nodeType === Node.ELEMENT_NODE &&
                (child.tagName === 'UL' || child.tagName === 'OL')) {
                return;
            }
            child.remove();
        });
        listItem.removeAttribute('data-preserve-empty');
        listItem.setAttribute('data-mdw-indent-wrapper', 'true');
        listItem.classList.add('nested-list-only');
        return true;
    }

    function getDirectTrailingBreakBeforeNestedList(listItem) {
        if (!listItem || listItem.tagName !== 'LI') return null;
        const children = Array.from(listItem.childNodes || []);
        const firstNestedIndex = children.findIndex((child) =>
            child.nodeType === Node.ELEMENT_NODE && (child.tagName === 'UL' || child.tagName === 'OL')
        );
        if (firstNestedIndex <= 0) return null;

        let lastMeaningfulIndex = -1;
        for (let i = firstNestedIndex - 1; i >= 0; i--) {
            const child = children[i];
            if (child.nodeType === Node.TEXT_NODE &&
                (child.textContent || '').replace(/[\u00A0\u200B\u2060\uFEFF]/g, '').trim() === '') {
                continue;
            }
            lastMeaningfulIndex = i;
            break;
        }
        if (lastMeaningfulIndex === -1) return null;
        const candidate = children[lastMeaningfulIndex];
        if (candidate.nodeType !== Node.ELEMENT_NODE ||
            candidate.tagName !== 'BR' ||
            candidate.getAttribute?.('data-mdw-checkbox-placeholder') === 'true') {
            return null;
        }
        for (let i = lastMeaningfulIndex - 1; i >= 0; i--) {
            const prev = children[i];
            if (prev.nodeType === Node.TEXT_NODE &&
                (prev.textContent || '').replace(/[\u00A0\u200B\u2060\uFEFF]/g, '').trim() === '') {
                continue;
            }
            if (prev.nodeType === Node.ELEMENT_NODE && prev.tagName === 'BR') {
                return null;
            }
            break;
        }
        return candidate;
    }

    function captureRangeDeleteListContext(range) {
        if (!range || range.collapsed) return null;
        const selectedListItems = getSelectedListItemsFromRange(range);
        if (selectedListItems.length === 0) return null;
        const directSelectedListItems = selectedListItems.filter((item) =>
            rangeIntersectsListItemDirectContent(range, item)
        );
        return {
            selectedListItems,
            directSelectedListItems,
            rangeDeleteListAnchor: captureRangeDeleteListAnchor(selectedListItems)
        };
    }

    function cleanupStrayBreaksAfterRangeListReplace(context) {
        if (!context || !Array.isArray(context.selectedListItems)) return false;
        const skipItems = context.itemsWithTrailingBreak;
        let changed = false;
        context.selectedListItems.forEach((li) => {
            if (!li || !li.isConnected || li.tagName !== 'LI') return;
            if (skipItems && skipItems.has(li)) return;
            if (!hasDirectTextContent(li) && !listItemHasDirectImage(li)) return;
            const strayBr = getDirectTrailingBreakBeforeNestedList(li);
            if (strayBr) {
                strayBr.remove();
                changed = true;
            }
        });
        return changed;
    }

    function cleanupEmptiedForwardMergeListItem(listItem) {
        if (!listItem || !listItem.isConnected || listItem.tagName !== 'LI') return false;
        if (listItem.getAttribute('data-mdw-indent-wrapper') === 'true') return false;
        if (hasCheckboxAtStart(listItem) || listItemHasDirectImage(listItem) || hasDirectTextContent(listItem)) {
            return false;
        }
        if (!hasNestedListChild(listItem)) return false;

        const prevLi = listItem.previousElementSibling;
        if (!prevLi || prevLi.tagName !== 'LI') return false;

        const selection = window.getSelection();
        const initialRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        const saved = initialRange ? {
            startContainer: initialRange.startContainer,
            startOffset: initialRange.startOffset,
            endContainer: initialRange.endContainer,
            endOffset: initialRange.endOffset,
            collapsed: initialRange.collapsed
        } : null;

        mergeNestedListsIntoListItem(prevLi, listItem);
        listItem.remove();

        if (selection && saved && saved.startContainer.isConnected && editor.contains(saved.startContainer)) {
            try {
                const restored = document.createRange();
                restored.setStart(saved.startContainer, saved.startOffset);
                if (saved.collapsed) {
                    restored.collapse(true);
                } else if (saved.endContainer.isConnected && editor.contains(saved.endContainer)) {
                    restored.setEnd(saved.endContainer, saved.endOffset);
                } else {
                    restored.collapse(true);
                }
                selection.removeAllRanges();
                selection.addRange(restored);
            } catch (_e) {
                // Keep browser caret if restoration fails.
            }
        }
        return true;
    }

    function pruneEmptyListItemsAfterRangeDelete(listItems, directSelectedListItems = null) {
        if (!Array.isArray(listItems) || listItems.length === 0) {
            return false;
        }

        const candidates = new Set();
        listItems.forEach((item) => {
            let current = item;
            while (current && current !== editor) {
                if (current.nodeType === Node.ELEMENT_NODE && current.tagName === 'LI') {
                    candidates.add(current);
                }
                current = current.parentElement;
            }
        });
        if (candidates.size === 0) {
            return false;
        }

        const directSelectedSet = new Set(
            Array.isArray(directSelectedListItems) ? directSelectedListItems : listItems
        );

        const isListElement = (node) => !!(
            node &&
            node.nodeType === Node.ELEMENT_NODE &&
            (node.tagName === 'UL' || node.tagName === 'OL')
        );
        const getListItemDepth = (li) => {
            let depth = 0;
            let current = li ? li.parentElement : null;
            while (current && current !== editor) {
                if (current.tagName === 'LI') depth++;
                current = current.parentElement;
            }
            return depth;
        };
        const getLastVisibleListItemWithin = (li) => {
            if (!li || li.tagName !== 'LI') return null;
            const nestedLists = Array.from(li.children || []).filter(isListElement);
            for (let i = nestedLists.length - 1; i >= 0; i--) {
                const items = Array.from(nestedLists[i].children || []).filter(c => c.tagName === 'LI');
                for (let j = items.length - 1; j >= 0; j--) {
                    const candidate = getLastVisibleListItemWithin(items[j]);
                    if (candidate) return candidate;
                }
            }
            return li.getAttribute?.('data-mdw-indent-wrapper') === 'true' ? null : li;
        };
        const getFirstVisibleListItemWithin = (li) => {
            if (!li || li.tagName !== 'LI') return null;
            if (li.getAttribute?.('data-mdw-indent-wrapper') !== 'true') {
                return li;
            }
            const nestedLists = Array.from(li.children || []).filter(isListElement);
            for (const nestedList of nestedLists) {
                const items = Array.from(nestedList.children || []).filter(c => c.tagName === 'LI');
                for (const item of items) {
                    const candidate = getFirstVisibleListItemWithin(item);
                    if (candidate) return candidate;
                }
            }
            return null;
        };
        const isNodeInDirectContentOfLi = (node, li) => {
            if (!node || !li || !li.contains(node)) return false;
            let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
            while (current && current !== li) {
                if (isListElement(current)) return false;
                current = current.parentElement;
            }
            return current === li;
        };
        const isNodeInDirectContentOfAnyIndentWrapper = (node) => {
            if (!node || !editor.contains(node)) return false;
            let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
            while (current && current !== editor) {
                if (isListElement(current)) return false;
                if (current.tagName === 'LI') {
                    return current.getAttribute?.('data-mdw-indent-wrapper') === 'true';
                }
                current = current.parentElement;
            }
            return false;
        };

        const selection = window.getSelection();
        const initialRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        const savedSelection = initialRange ? {
            startContainer: initialRange.startContainer,
            startOffset: initialRange.startOffset,
            endContainer: initialRange.endContainer,
            endOffset: initialRange.endOffset,
            collapsed: initialRange.collapsed
        } : null;

        let caretFallback = null;
        const recordCaretFallbackForItem = (listItem, mode) => {
            const ownsCaret = (savedSelection && isNodeInDirectContentOfLi(savedSelection.startContainer, listItem)) ||
                (caretFallback && caretFallback.listItem === listItem);
            if (!ownsCaret) return;

            const prevLi = listItem.previousElementSibling && listItem.previousElementSibling.tagName === 'LI'
                ? listItem.previousElementSibling
                : null;
            if (prevLi) {
                const prevVisible = getLastVisibleListItemWithin(prevLi);
                if (prevVisible) {
                    caretFallback = { listItem: prevVisible, edge: 'end', resolveFirstVisible: false };
                    return;
                }
            }
            if (mode === 'wrap') {
                caretFallback = { listItem, edge: 'start', resolveFirstVisible: true };
                return;
            }
            const nextLi = listItem.nextElementSibling && listItem.nextElementSibling.tagName === 'LI'
                ? listItem.nextElementSibling
                : null;
            if (nextLi) {
                caretFallback = { listItem: nextLi, edge: 'start', resolveFirstVisible: true };
                return;
            }
            const parentList = listItem.parentElement;
            const ancestorLi = parentList ? domUtils.getParentElement(parentList, 'LI') : null;
            if (ancestorLi) {
                caretFallback = { listItem: ancestorLi, edge: 'end', resolveFirstVisible: false };
                return;
            }
            caretFallback = null;
        };

        let changed = false;
        let didRemove = false;
        do {
            changed = false;
            for (const listItem of Array.from(candidates)) {
                if (!listItem || !listItem.isConnected || listItem.tagName !== 'LI') {
                    continue;
                }
                if (hasCheckboxAtStart(listItem)) continue;
                if (listItemHasDirectImage(listItem)) continue;
                if (hasNestedListChild(listItem)) continue;
                if (hasDirectTextContent(listItem)) continue;

                recordCaretFallbackForItem(listItem, 'remove');

                const parentList = listItem.parentElement;
                const ancestorListItem = parentList ? domUtils.getParentElement(parentList, 'LI') : null;
                listItem.remove();
                didRemove = true;
                changed = true;

                if (ancestorListItem) {
                    candidates.add(ancestorListItem);
                }
                if (parentList && !listHasDirectListItems(parentList)) {
                    const parentOfList = parentList.parentElement;
                    parentList.remove();
                    if (parentOfList && parentOfList.tagName === 'LI') {
                        candidates.add(parentOfList);
                    }
                }
            }
        } while (changed);

        // Collapse directly-selected list items that were emptied by the range deletion
        // but still hold surviving unselected nested lists (deepest items first).
        const emptyNestedTargets = Array.from(directSelectedSet)
            .filter((li) => li && li.isConnected && li.tagName === 'LI')
            .sort((a, b) => getListItemDepth(b) - getListItemDepth(a));

        for (const listItem of emptyNestedTargets) {
            if (!listItem.isConnected) continue;
            if (listItem.getAttribute('data-mdw-indent-wrapper') === 'true') continue;
            if (hasCheckboxAtStart(listItem)) continue;
            if (listItemHasDirectImage(listItem)) continue;
            if (hasDirectTextContent(listItem)) continue;
            if (!hasNestedListChild(listItem)) continue;

            const prevLi = listItem.previousElementSibling && listItem.previousElementSibling.tagName === 'LI'
                ? listItem.previousElementSibling
                : null;
            if (prevLi) {
                recordCaretFallbackForItem(listItem, 'merge');
                mergeNestedListsIntoListItem(prevLi, listItem);
                listItem.remove();
                didRemove = true;
            } else {
                recordCaretFallbackForItem(listItem, 'wrap');
                if (convertEmptiedListItemToIndentWrapper(listItem)) {
                    didRemove = true;
                }
            }
        }

        if (didRemove) {
            cleanupEmptyListContainers(true);
        }

        if (didRemove && selection) {
            const savedStart = savedSelection ? savedSelection.startContainer : null;
            const savedStillValid = !!(
                savedSelection &&
                savedStart &&
                savedStart.isConnected &&
                editor.contains(savedStart) &&
                !isListElement(savedStart) &&
                savedStart !== editor &&
                !isNodeInDirectContentOfAnyIndentWrapper(savedStart)
            );
            if (savedStillValid) {
                const curRange = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
                const needsRestore = !curRange ||
                    curRange.startContainer !== savedSelection.startContainer ||
                    curRange.startOffset !== savedSelection.startOffset;
                if (needsRestore) {
                    try {
                        const restored = document.createRange();
                        restored.setStart(savedSelection.startContainer, savedSelection.startOffset);
                        if (savedSelection.collapsed) {
                            restored.collapse(true);
                        } else if (savedSelection.endContainer && savedSelection.endContainer.isConnected &&
                            editor.contains(savedSelection.endContainer)) {
                            restored.setEnd(savedSelection.endContainer, savedSelection.endOffset);
                        } else {
                            restored.collapse(true);
                        }
                        selection.removeAllRanges();
                        selection.addRange(restored);
                    } catch (_e) {
                        // Ignore range restoration failures.
                    }
                }
            } else if (caretFallback && caretFallback.listItem && caretFallback.listItem.isConnected &&
                editor.contains(caretFallback.listItem)) {
                let targetItem = caretFallback.listItem;
                if (caretFallback.resolveFirstVisible || targetItem.getAttribute?.('data-mdw-indent-wrapper') === 'true') {
                    targetItem = caretFallback.edge === 'end'
                        ? getLastVisibleListItemWithin(targetItem)
                        : getFirstVisibleListItemWithin(targetItem);
                }
                if (targetItem && targetItem.isConnected && editor.contains(targetItem)) {
                    try {
                        if (caretFallback.edge === 'end') {
                            const lastText = getLastMeaningfulDirectTextNode(targetItem) ||
                                getLastDirectTextNode(targetItem) ||
                                getFirstDirectTextNode(targetItem);
                            if (lastText && lastText.nodeType === Node.TEXT_NODE) {
                                placeCollapsedCaret(selection, lastText, (lastText.textContent || '').length);
                            } else {
                                const firstSublistIndex = Array.from(targetItem.childNodes || []).findIndex(isListElement);
                                placeCollapsedCaret(
                                    selection,
                                    targetItem,
                                    firstSublistIndex >= 0 ? firstSublistIndex : targetItem.childNodes.length
                                );
                            }
                        } else {
                            const checkbox = getCheckboxInListItemDirectContent(targetItem);
                            if (checkbox) {
                                const textAfter = getFirstDirectTextNodeAfterCheckbox(targetItem);
                                if (textAfter) {
                                    placeCollapsedCaret(selection, textAfter, 0);
                                } else {
                                    const idx = Array.prototype.indexOf.call(targetItem.childNodes, checkbox);
                                    placeCollapsedCaret(selection, targetItem, idx + 1);
                                }
                            } else {
                                const firstText = getFirstDirectTextNode(targetItem) || domUtils.getFirstTextNode(targetItem);
                                if (firstText && firstText.nodeType === Node.TEXT_NODE &&
                                    isNodeInDirectContentOfLi(firstText, targetItem)) {
                                    placeCollapsedCaret(selection, firstText, 0);
                                } else {
                                    placeCollapsedCaret(selection, targetItem, 0);
                                }
                            }
                        }
                    } catch (_e) {
                        // Ignore caret placement failures.
                    }
                }
            }
        }

        return didRemove;
    }

    function captureRangeDeleteListAnchor(listItems) {
        if (!Array.isArray(listItems) || listItems.length === 0) {
            return null;
        }
        const firstListItem = listItems[0];
        if (!firstListItem || !firstListItem.isConnected) {
            return null;
        }

        const topLevelBlock = getTopLevelLineContainer(firstListItem);
        if (!topLevelBlock || !topLevelBlock.parentElement || topLevelBlock.parentElement !== editor) {
            return null;
        }

        // The selection can also remove the next block. Keep the remaining
        // siblings in order so a lost immediate neighbor never means document end.
        const followingSiblings = [];
        for (let sibling = topLevelBlock.nextSibling; sibling; sibling = sibling.nextSibling) {
            followingSiblings.push(sibling);
        }
        return {
            parent: topLevelBlock.parentElement,
            followingSiblings
        };
    }

    function restoreEmptyLineAtRangeDeleteAnchor(anchor, selectedListItems) {
        if (!anchor || !anchor.parent || !anchor.parent.isConnected) {
            return false;
        }
        if (!Array.isArray(selectedListItems) || selectedListItems.length === 0) {
            return false;
        }

        const removedAllSelectedListItems = selectedListItems.every(
            (item) => !item || !item.isConnected || !editor.contains(item)
        );
        if (!removedAllSelectedListItems) {
            return false;
        }

        const selection = window.getSelection();
        if (!selection) {
            return false;
        }

        const range = selection.rangeCount ? selection.getRangeAt(0) : null;
        if (range && editor.contains(range.commonAncestorContainer) &&
            (!range.collapsed || range.startContainer !== editor)) {
            // Native deletion may already have left a paragraph (including an
            // empty one), or merged the surviving text at the deletion point.
            // Keep that caret instead of adding a line and moving it elsewhere.
            return false;
        }

        const insertBeforeNode = range?.collapsed && range.startContainer === anchor.parent
            ? anchor.parent.childNodes[range.startOffset] || null
            : anchor.followingSiblings.find(node => node.parentNode === anchor.parent) || null;
        const p = document.createElement('p');
        p.appendChild(document.createElement('br'));
        anchor.parent.insertBefore(p, insertBeforeNode);

        placeCollapsedCaret(selection, p, 0);
        return true;
    }

    function getCtrlKTargetListItem(range) {
        if (!range || !range.collapsed) return null;

        const getAdjacentListBoundaryItem = (node, edge = 'first') => {
            if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
            if (node.tagName !== 'UL' && node.tagName !== 'OL') return null;
            const items = Array.from(node.children || []).filter(
                (child) => child && child.nodeType === Node.ELEMENT_NODE && child.tagName === 'LI'
            );
            if (items.length === 0) return null;
            return edge === 'last' ? items[items.length - 1] : items[0];
        };

        const resolveFromListContainerBoundary = (container, offset) => {
            if (!container || container.nodeType !== Node.ELEMENT_NODE) return null;
            if (container.tagName !== 'UL' && container.tagName !== 'OL') return null;
            const nodes = Array.from(container.childNodes || []);
            const safeOffset = Math.max(0, Math.min(offset, nodes.length));
            const prev = safeOffset > 0 ? nodes[safeOffset - 1] : null;
            const current = safeOffset < nodes.length ? nodes[safeOffset] : null;
            const prevNestedLast = getAdjacentListBoundaryItem(prev, 'last');
            const currentNestedFirst = getAdjacentListBoundaryItem(current, 'first');

            const caretRect = cursorManager && typeof cursorManager._getCaretRect === 'function'
                ? cursorManager._getCaretRect(range)
                : null;
            const caretTop = caretRect && Number.isFinite(caretRect.top) ? caretRect.top : null;
            const getTop = (element) => {
                if (!element || typeof element.getBoundingClientRect !== 'function') return null;
                const rect = element.getBoundingClientRect();
                return rect && Number.isFinite(rect.top) ? rect.top : null;
            };

            if (currentNestedFirst) {
                if (caretTop !== null) {
                    const nestedTop = getTop(currentNestedFirst);
                    if (nestedTop !== null && caretTop >= nestedTop - 2) {
                        return currentNestedFirst;
                    }
                }
                if (prev && prev.nodeType === Node.ELEMENT_NODE && prev.tagName === 'LI') {
                    return prev;
                }
                return currentNestedFirst;
            }

            // caret in list container should resolve to the nearest concrete LI first
            if (current && current.nodeType === Node.ELEMENT_NODE && current.tagName === 'LI') {
                if (prevNestedLast && caretTop !== null) {
                    const currentTop = getTop(current);
                    if (currentTop !== null && caretTop < currentTop - 2) {
                        return prevNestedLast;
                    }
                }
                return current;
            }
            if (prev && prev.nodeType === Node.ELEMENT_NODE && prev.tagName === 'LI') {
                // empty parent LI + nested UL sibling boundary should resolve to the parent LI
                if (!current ||
                    (current.nodeType === Node.ELEMENT_NODE &&
                        (current.tagName === 'UL' || current.tagName === 'OL'))) {
                    return prev;
                }
            }
            if (prevNestedLast) {
                if (!current) return prevNestedLast;
                if (caretTop !== null && current.nodeType === Node.ELEMENT_NODE && current.tagName === 'LI') {
                    const currentTop = getTop(current);
                    if (currentTop !== null && caretTop < currentTop - 2) {
                        return prevNestedLast;
                    }
                }
            }
            return null;
        };

        const resolveFromListItemChildBoundary = (container, offset) => {
            if (!container || container.nodeType !== Node.ELEMENT_NODE || container.tagName !== 'LI') {
                return null;
            }
            const nodes = Array.from(container.childNodes || []);
            const safeOffset = Math.max(0, Math.min(offset, nodes.length));
            const prev = safeOffset > 0 ? nodes[safeOffset - 1] : null;
            const current = safeOffset < nodes.length ? nodes[safeOffset] : null;
            const currentNestedFirst = getAdjacentListBoundaryItem(current, 'first');
            const prevNestedLast = getAdjacentListBoundaryItem(prev, 'last');
            if (!currentNestedFirst && !prevNestedLast) {
                return null;
            }

            const caretRect = cursorManager && typeof cursorManager._getCaretRect === 'function'
                ? cursorManager._getCaretRect(range)
                : null;
            const caretTop = caretRect && Number.isFinite(caretRect.top) ? caretRect.top : null;
            const getTop = (element) => {
                if (!element || typeof element.getBoundingClientRect !== 'function') return null;
                const rect = element.getBoundingClientRect();
                return rect && Number.isFinite(rect.top) ? rect.top : null;
            };

            if (currentNestedFirst) {
                if (caretTop === null) return null;
                const nestedTop = getTop(currentNestedFirst);
                if (nestedTop !== null && caretTop >= nestedTop - 2) {
                    return currentNestedFirst;
                }
            }

            if (prevNestedLast) {
                if (caretTop === null) return prevNestedLast;
                const nestedTop = getTop(prevNestedLast);
                if (nestedTop !== null && caretTop >= nestedTop - 2) {
                    return prevNestedLast;
                }
            }

            return null;
        };

        const boundaryCandidate =
            resolveFromListContainerBoundary(range.startContainer, range.startOffset) ||
            resolveFromListContainerBoundary(range.endContainer, range.endOffset) ||
            resolveFromListItemChildBoundary(range.startContainer, range.startOffset) ||
            resolveFromListItemChildBoundary(range.endContainer, range.endOffset);
        if (boundaryCandidate) {
            return boundaryCandidate;
        }

        const directListItem =
            domUtils.getParentElement(range.startContainer, 'LI') ||
            domUtils.getParentElement(range.endContainer, 'LI');
        if (directListItem && isRangeInListItemDirectContent(range, directListItem)) {
            return directListItem;
        }

        return getListItemFromRange(range, 'up') ||
            getListItemFromRange(range, 'down') ||
            directListItem;
    }

    function isRangeAtListItemStart(range, listItem) {
        if (!range || !listItem || !range.collapsed) return false;

        if (hasCheckboxAtStart(listItem)) {
            const firstText = getFirstDirectTextNodeAfterCheckbox(listItem);
            const minOffset = getCheckboxTextMinOffset(listItem);
            if (firstText && range.startContainer === firstText && range.startOffset <= minOffset) {
                return true;
            }
        } else {
            const firstText = getFirstDirectTextNode(listItem);
            if (firstText && range.startContainer === firstText) {
                const match = (firstText.textContent || '').match(/^(\s*)/);
                const minOffset = match ? match[1].length : 0;
                if (range.startOffset <= minOffset) {
                    return true;
                }
            }
        }

        if (range.startContainer === listItem && range.startOffset <= 1) {
            return true;
        }

        const listContainer = listItem.parentElement;
        if (listContainer && (listContainer.tagName === 'UL' || listContainer.tagName === 'OL')) {
            if (range.startContainer === listContainer) {
                const nodes = Array.from(listContainer.childNodes || []);
                let index = Math.max(0, Math.min(range.startOffset, nodes.length));
                while (index < nodes.length) {
                    const node = nodes[index];
                    if (!node) break;
                    if (node.nodeType === Node.TEXT_NODE) {
                        const cleaned = (node.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '').trim();
                        if (cleaned === '') {
                            index++;
                            continue;
                        }
                        break;
                    }
                    if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'LI') {
                        return node === listItem;
                    }
                    break;
                }
            }

            if (range.startContainer.nodeType === Node.TEXT_NODE &&
                range.startContainer.parentElement === listContainer &&
                !listItem.contains(range.startContainer)) {
                const beforeText = (range.startContainer.textContent || '').slice(0, range.startOffset)
                    .replace(/[\u200B\u2060\u00A0]/g, '').trim();
                if (beforeText === '') {
                    let next = range.startContainer;
                    while (next) {
                        next = next.nextSibling;
                        if (!next) break;
                        if (next.nodeType === Node.TEXT_NODE) {
                            const cleaned = (next.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '').trim();
                            if (cleaned === '') continue;
                            break;
                        }
                        if (next.nodeType === Node.ELEMENT_NODE && next.tagName === 'LI') {
                            return next === listItem;
                        }
                        break;
                    }
                }
            }
        }

        try {
            const beforeRange = document.createRange();
            beforeRange.selectNodeContents(listItem);
            beforeRange.setEnd(range.startContainer, range.startOffset);
            const beforeText = (beforeRange.toString() || '').replace(/[\u200B\u2060\u00A0]/g, '');
            return beforeText.trim() === '';
        } catch (e) {
            return false;
        }
    }

    function hasVisualLineBelowInListItem(range, listItem) {
        if (!range || !listItem || !range.collapsed) return false;

        const firstDirectText = hasCheckboxAtStart(listItem)
            ? (getFirstDirectTextNodeAfterCheckbox(listItem) || getFirstDirectTextNode(listItem))
            : getFirstDirectTextNode(listItem);
        const lastDirectText = getLastDirectTextNode(listItem);
        if (!firstDirectText || !lastDirectText) return false;

        let lines = [];
        try {
            const probeRange = document.createRange();
            probeRange.setStart(firstDirectText, 0);
            probeRange.setEnd(lastDirectText, (lastDirectText.textContent || '').length);
            const rects = Array.from(probeRange.getClientRects ? probeRange.getClientRects() : [])
                .filter(rect => rect &&
                    Number.isFinite(rect.top) &&
                    Number.isFinite(rect.bottom) &&
                    Number.isFinite(rect.left) &&
                    Number.isFinite(rect.right) &&
                    (rect.width || rect.height))
                .sort((a, b) => {
                    if (Math.abs(a.top - b.top) <= 1.5) {
                        return a.left - b.left;
                    }
                    return a.top - b.top;
                });
            if (rects.length < 2) return false;

            for (const rect of rects) {
                const lastLine = lines.length > 0 ? lines[lines.length - 1] : null;
                if (!lastLine || Math.abs(lastLine.top - rect.top) > 3) {
                    lines.push({
                        top: rect.top,
                        bottom: rect.bottom
                    });
                    continue;
                }
                lastLine.top = Math.min(lastLine.top, rect.top);
                lastLine.bottom = Math.max(lastLine.bottom, rect.bottom);
            }
        } catch (e) {
            return false;
        }

        if (lines.length < 2) return false;

        const currentRect = cursorManager && typeof cursorManager._getCaretRect === 'function'
            ? cursorManager._getCaretRect(range)
            : range.getBoundingClientRect();
        if (!currentRect) return true;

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

        return currentIndex < lines.length - 1;
    }

    function placeCursorAtListItemStart(listItem) {
        if (!listItem) return false;
        const selection = window.getSelection();
        if (!selection) return false;

        let targetNode = null;
        let targetOffset = 0;

        if (hasCheckboxAtStart(listItem)) {
            targetNode = getFirstDirectTextNodeAfterCheckbox(listItem);
            targetOffset = getCheckboxTextMinOffset(listItem);
        } else {
            targetNode = getFirstDirectTextNode(listItem) || getLastDirectTextNode(listItem);
            targetOffset = 0;
        }

        if (!targetNode) return false;

        placeCollapsedCaret(selection, targetNode, Math.max(0, targetOffset));
        return true;
    }

    // 空のチェックボックス行から下移動する際は、必ず隣接する1行だけへ移動する
    function moveDownFromEmptyCheckboxListItemOneStep(range, selection) {
        if (!range || !selection || !range.collapsed) return false;

        const currentListItem = getListItemFromRange(range, 'down') ||
            domUtils.getParentElement(range.startContainer, 'LI');
        if (!currentListItem || !hasCheckboxAtStart(currentListItem)) {
            return false;
        }

        const directText = getDirectTextContent(currentListItem)
            .replace(/[\u00A0\u200B\u2060\uFEFF]/g, '')
            .trim();
        if (directText !== '') {
            return false;
        }

        const nextListItem = cursorManager && typeof cursorManager._getAdjacentListItem === 'function'
            ? cursorManager._getAdjacentListItem(currentListItem, 'next')
            : currentListItem.nextElementSibling;
        if (!nextListItem) {
            return false;
        }

        const newRange = document.createRange();
        if (hasCheckboxAtStart(nextListItem)) {
            const targetTextNode = getFirstDirectTextNodeAfterCheckbox(nextListItem);
            if (targetTextNode) {
                newRange.setStart(targetTextNode, getCheckboxTextMinOffset(nextListItem));
            } else {
                newRange.setStart(nextListItem, 0);
            }
        } else {
            const targetTextNode = getFirstDirectTextNode(nextListItem) || getLastDirectTextNode(nextListItem);
            if (targetTextNode) {
                newRange.setStart(targetTextNode, 0);
            } else {
                newRange.setStart(nextListItem, 0);
            }
        }

        newRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(newRange);
        return true;
    }

    // Slash command
    let slashMenu = null;
    const slashMenuState = {
        visible: false,
        items: [],
        activeIndex: 0,
        query: '',
        match: null
    };
    let customSlashCommands = [];
    let isCustomSlashCommandRequestInFlight = false;
    let lastCustomSlashCommandRequestTs = 0;
    const CUSTOM_SLASH_COMMAND_REQUEST_INTERVAL_MS = 2500;
    let slashMenuKeyboardNavigationActive = false;
    let slashMenuPointerHoverActive = false;
    let applyTextInsertionWithPasteRules = null;
    let pendingSlashCheckboxCaretListItem = null;
    const insertCommandMenu = new InsertCommandMenu(editor, {
        isMac,
        canOpen: canOpenInsertCommandMenu,
        getCommands: (query, range) => getFilteredSlashCommands(query, range),
        position: positionSlashMenu,
        onExecute: (command) => {
            hideSlashCommandMenu();
            command.action();
            requestAnimationFrame(() => stateManager.commitStateAfterChange());
        }
    });

    function canOpenInsertCommandMenu(range) {
        if (isUpdating || editorLoadFailed || isComposing || compositionUpdateGate.composing ||
            compositionUpdateGate.finalizing || !range) return false;
        return [range.startContainer, range.endContainer].every(node => {
            if (!editor.contains(node)) return false;
            const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
            return !!element && !element.closest('pre, code, td, th, [contenteditable="false"]');
        });
    }

    function openInsertCommandMenu() {
        hideImageResizeOverlay();
        if (!insertCommandMenu.open()) return false;
        hideSlashCommandMenu();
        requestCustomSlashCommands(false);
        return true;
    }

    function insertSlashTable() {
        if (isSelectionInListItem()) return;

        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;

        const range = selection.getRangeAt(0);
        stateManager.saveState();

        const wrapper = tableManager._createTableWrapper(2, 2);
        tableManager._insertNodeAsBlock(range, wrapper);
        tableManager.wrapTables();

        deferCaretPlacement(() => {
            const firstCell = wrapper.querySelector('td, th');
            if (firstCell) {
                tableManager._setCursorToCellStart(firstCell);
            }
            editor.focus();
            notifyChange();
        });
    }

    function insertSlashToc() {
        if (isSelectionInListItem()) return false;
        const selection = window.getSelection();
        if (!selection || selection.rangeCount !== 1) return false;
        const range = selection.getRangeAt(0);
        if (!isEditorRange(range)) return false;
        stateManager.saveState();
        const toc = inlineTocManager.createBlock();
        tableManager._insertNodeAsBlock(range, toc);
        // Block insertion can split or remove the paragraph/heading containing
        // /toc. Build the links from the resulting document so every ID matches.
        inlineTocManager.refresh();
        let after = toc.nextSibling;
        if (!after || after.nodeType !== Node.ELEMENT_NODE || after.tagName !== 'P') {
            after = document.createElement('p');
            after.appendChild(document.createElement('br'));
            toc.parentNode.insertBefore(after, toc.nextSibling);
        }
        placeCollapsedCaret(selection, after, 0);
        editor.focus();
        notifyChange();
        return true;
    }

    function insertSlashCallout() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount !== 1 || isSelectionInListItem()) return false;
        const range = selection.getRangeAt(0);
        if (!canOpenInsertCommandMenu(range)) return false;
        if (calloutManager.getTypeBlock(range.startContainer) || calloutManager.getTypeBlock(range.endContainer)) return false;
        const block = calloutManager.createEmptyBlock(settingsState.calloutDefaultService);
        calloutManager.beforeChange();
        tableManager._insertNodeAsBlock(range, block);
        calloutManager.refresh();
        calloutManager.moveToBody(block, selection);
        notifyChange();
        // Redo resumes in the new body rather than the preceding paragraph.
        stateManager.commitStateAfterChange({ preferLiveSelection: true });
        revealCaretAfterKeyboardNavigation();
        return true;
    }

    function insertEmptyQuote() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;

        const range = selection.getRangeAt(0);
        if (!domUtils.canInsertQuote(range)) return;
        stateManager.saveState();

        const blockquote = document.createElement('blockquote');
        const p = document.createElement('p');
        p.appendChild(document.createElement('br'));
        blockquote.appendChild(p);

        tableManager._insertNodeAsBlock(range, blockquote);
        domUtils.mergeAdjacentBlockquotes?.(blockquote, selection);

        deferCaretPlacement(() => {
            const sel = window.getSelection();
            if (!sel) return;
            placeCollapsedCaret(sel, p, 0);
            editor.focus();
            notifyChange();
        });
    }

    function tryWrapQuoteAtCaret() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;

        const range = selection.getRangeAt(0);
        if (!domUtils.canInsertQuote(range)) return false;
        if (!editor.contains(range.startContainer)) return false;
        const cursorInfo = getActiveTextNodeAtCursor(range);
        let block = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        while (block && block !== editor && !domUtils.isBlockElement(block)) {
            block = block.parentElement;
        }

        if (block && block !== editor && block.tagName !== 'BLOCKQUOTE' && block.tagName !== 'LI') {
            stateManager.saveState();
            // スラッシュコマンドテキスト削除後にブロックが空の場合、<br>で高さを確保
            if ((block.textContent || '').trim() === '' && !block.querySelector('br')) {
                block.innerHTML = '';
                block.appendChild(document.createElement('br'));
            }
            let blockquote = document.createElement('blockquote');
            block.parentNode.insertBefore(blockquote, block);
            blockquote.appendChild(block);
            blockquote = domUtils.mergeAdjacentBlockquotes ? domUtils.mergeAdjacentBlockquotes(blockquote, selection) : blockquote;

            deferCaretPlacement(() => {
                const sel = window.getSelection();
                if (!sel) return;
                const newRange = document.createRange();
                if (cursorInfo && cursorInfo.textNode && blockquote.contains(cursorInfo.textNode)) {
                    const offset = Math.min(cursorInfo.offset, cursorInfo.textNode.textContent.length);
                    newRange.setStart(cursorInfo.textNode, offset);
                } else {
                    const target = domUtils.getFirstTextNode(blockquote);
                    if (target) {
                        newRange.setStart(target, 0);
                    } else {
                        newRange.setStart(blockquote, 0);
                    }
                }
                newRange.collapse(true);
                sel.removeAllRanges();
                sel.addRange(newRange);
                editor.focus();
                notifyChange();
            });
            return true;
        }

        if (!block || block === editor) {
            const nodesToMove = getDirectNodesFromEditor(range);
            if (nodesToMove.length > 0) {
                stateManager.saveState();
                let blockquote = document.createElement('blockquote');
                const paragraph = document.createElement('p');
                const insertBeforeNode = nodesToMove[0];
                editor.insertBefore(blockquote, insertBeforeNode);
                nodesToMove.forEach(node => paragraph.appendChild(node));
                if ((paragraph.textContent || '').trim() === '') {
                    paragraph.appendChild(document.createElement('br'));
                }
                blockquote.appendChild(paragraph);
                blockquote = domUtils.mergeAdjacentBlockquotes ? domUtils.mergeAdjacentBlockquotes(blockquote, selection) : blockquote;

                deferCaretPlacement(() => {
                    const sel = window.getSelection();
                    if (!sel) return;
                    const newRange = document.createRange();
                    if (cursorInfo && cursorInfo.textNode && blockquote.contains(cursorInfo.textNode)) {
                        const offset = Math.min(cursorInfo.offset, cursorInfo.textNode.textContent.length);
                        newRange.setStart(cursorInfo.textNode, offset);
                    } else {
                        newRange.setStart(paragraph, 0);
                    }
                    newRange.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(newRange);
                    editor.focus();
                    notifyChange();
                });
                return true;
            }
        }

        return false;
    }

    function isQuoteContainerBlockNode(node) {
        if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
        if (domUtils.isBlockElement(node)) return true;
        return node.tagName === 'UL' || node.tagName === 'OL' || node.tagName === 'TABLE' || node.tagName === 'HR';
    }

    function appendFragmentToBlockquote(blockquote, fragment) {
        if (!blockquote || !fragment) return;

        const nodes = Array.from(fragment.childNodes || []);
        let paragraph = null;

        const ensureParagraph = () => {
            if (!paragraph) {
                paragraph = document.createElement('p');
            }
            return paragraph;
        };

        const flushParagraph = () => {
            if (!paragraph) return;
            const hasRenderable = Array.from(paragraph.childNodes || []).some((node) => isRenderableEditorNode(node));
            if (!hasRenderable) {
                paragraph.appendChild(document.createElement('br'));
            }
            blockquote.appendChild(paragraph);
            paragraph = null;
        };

        for (const node of nodes) {
            if (!node) continue;
            if (node.nodeType === Node.TEXT_NODE &&
                isIgnorableEditorTextValue(node.textContent || '') &&
                !paragraph) {
                continue;
            }

            if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BLOCKQUOTE') {
                flushParagraph();
                appendFragmentToBlockquote(blockquote, node);
                continue;
            }

            if (isQuoteContainerBlockNode(node)) {
                flushParagraph();
                blockquote.appendChild(node);
                continue;
            }

            ensureParagraph().appendChild(node);
        }

        flushParagraph();

        const hasContent = Array.from(blockquote.childNodes || []).some((node) => isRenderableEditorNode(node));
        if (!hasContent) {
            const p = document.createElement('p');
            p.appendChild(document.createElement('br'));
            blockquote.appendChild(p);
        }
    }

    function rangeIntersectsNodeSafely(range, node) {
        if (!range || !node || typeof range.intersectsNode !== 'function') return false;
        try {
            return range.intersectsNode(node);
        } catch (_e) {
            return false;
        }
    }

    function createLineExpandedQuoteRange(range) {
        if (!range) return null;

        const isTouchingOnlyStartOfBlock = (targetRange, block) => {
            if (!targetRange || !block || !block.contains(targetRange.endContainer)) return false;
            if (block.contains(targetRange.startContainer)) return false;
            try {
                const probe = document.createRange();
                probe.selectNodeContents(block);
                probe.setEnd(targetRange.endContainer, targetRange.endOffset);
                if ((probe.toString() || '').replace(/[\u200B\u2060\uFEFF]/g, '') !== '') return false;
                const frag = probe.cloneContents();
                return !frag.querySelector?.('br, img, hr, table, pre, ul, ol, input, [data-mdw-math], [data-mdw-footnote-ref]');
            } catch (_e) {
                return false;
            }
        };

        const expandedRange = range.cloneRange();

        const startProbe = range.cloneRange();
        startProbe.collapse(true);
        const rawStartLine = getCtrlKLineContainerFromRange(startProbe);
        const startLine = (rawStartLine && domUtils.getParentElement(rawStartLine, 'BLOCKQUOTE')) || rawStartLine;
        if (startLine && startLine.parentNode && editor.contains(startLine)) {
            expandedRange.setStartBefore(startLine);
        }

        const endProbe = range.cloneRange();
        endProbe.collapse(false);
        const rawEndLine = getCtrlKLineContainerFromRange(endProbe);
        const endLine = (rawEndLine && domUtils.getParentElement(rawEndLine, 'BLOCKQUOTE')) || rawEndLine;
        if (endLine &&
            endLine.parentNode &&
            editor.contains(endLine) &&
            rangeIntersectsNodeSafely(range, endLine)) {
            if (isTouchingOnlyStartOfBlock(range, endLine)) {
                expandedRange.setEndBefore(endLine);
            } else {
                expandedRange.setEndAfter(endLine);
            }
        }

        return expandedRange;
    }

    function tryWrapQuoteFromSelection() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || selection.isCollapsed) return false;

        const range = selection.getRangeAt(0);
        const canConsolidate = domUtils.canConsolidateSelectionInQuote
            ? domUtils.canConsolidateSelectionInQuote(range)
            : domUtils.canInsertQuote(range);
        if (!canConsolidate) return false;
        if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) {
            return false;
        }

        stateManager.saveState();

        const editingRoot = domUtils.getEditingRoot(range.startContainer);
        const quoteRange = createLineExpandedQuoteRange(range) || range.cloneRange();
        const fragment = quoteRange.extractContents();
        let blockquote = document.createElement('blockquote');
        appendFragmentToBlockquote(blockquote, fragment);
        if (quoteRange.startContainer === editingRoot) {
            quoteRange.deleteContents();
            quoteRange.insertNode(blockquote);
        } else {
            tableManager._insertNodeAsBlock(quoteRange, blockquote);
        }
        domUtils.normalizeBlockNesting?.(blockquote, blockquote.parentNode);
        const lastInsertedTarget = domUtils.getBlockquoteEndCaretTarget
            ? domUtils.getBlockquoteEndCaretTarget(blockquote)
            : null;
        blockquote = domUtils.mergeAdjacentBlockquotes ? domUtils.mergeAdjacentBlockquotes(blockquote, selection) : blockquote;

        deferCaretPlacement(() => {
            const sel = window.getSelection();
            if (!sel) return;
            const newRange = document.createRange();
            if (lastInsertedTarget && blockquote.contains(lastInsertedTarget.node)) {
                newRange.setStart(lastInsertedTarget.node, lastInsertedTarget.offset);
            } else {
                const lastTextNode = domUtils.getLastTextNode(blockquote);
                if (lastTextNode) {
                    newRange.setStart(lastTextNode, (lastTextNode.textContent || '').length);
                } else {
                    newRange.setStart(blockquote, blockquote.childNodes.length);
                }
            }
            newRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(newRange);
            editor.focus();
            notifyChange();
            stateManager.saveStateDebounced?.();
        });

        return true;
    }

    function isSelectionInFrontMatter() {
        const active = document.activeElement;
        if (active && editor.contains(active) &&
            active.closest?.('pre[data-mdw-front-matter], pre[data-mdw-opaque-kind="front-matter"]')) {
            return true;
        }
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return false;
        const range = selection.getRangeAt(0);
        for (const node of [range.startContainer, range.endContainer]) {
            const el = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
            if (el?.closest?.('pre[data-mdw-front-matter], pre[data-mdw-opaque-kind="front-matter"]')) {
                return true;
            }
        }
        return false;
    }

    function insertSlashQuote() {
        if (isSelectionInListItem() || isSelectionInFrontMatter()) return;
        if (tryWrapQuoteAtCaret()) return;
        insertEmptyQuote();
    }

    function insertToolbarQuote() {
        if (isSelectionInListItem() || isSelectionInFrontMatter()) return;
        if (tryWrapQuoteFromSelection()) return;
        if (tryWrapQuoteAtCaret()) return;
        insertEmptyQuote();
    }

    function isSelectionInListItem(insertionRange = null) {
        const selection = window.getSelection();
        if (!insertionRange && (!selection || !selection.rangeCount)) return false;

        for (let i = 0; i < (insertionRange ? 1 : selection.rangeCount); i++) {
            const range = insertionRange || selection.getRangeAt(i);
            const nodes = [range.startContainer, range.endContainer];
            for (const node of nodes) {
                const element = node && node.nodeType === Node.ELEMENT_NODE
                    ? node
                    : node && node.parentElement;
                const listItem = element ? element.closest('li') : null;
                if (listItem && editor.contains(listItem)) {
                    return true;
                }
            }
        }

        return false;
    }

    function insertToolbarCodeBlock() {
        insertSlashCodeBlock();
    }

    /** A code block for TeX, saved with "$$" delimiters, opened for editing. */
    function createMathBlock() {
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.className = 'language-math';
        code.setAttribute('data-mdw-math-delimiter', '$$');
        code.textContent = '\n';
        pre.appendChild(code);
        pre.setAttribute('data-math-view', 'code');
        codeBlockManager.addCodeBlockControls(pre, 'math');
        return pre;
    }

    function placeCaretAtCodeBlockStart(code, selection) {
        const newRange = document.createRange();
        const textNode = code.firstChild;
        if (textNode && textNode.nodeType === Node.TEXT_NODE) {
            newRange.setStart(textNode, 0);
        } else {
            newRange.setStart(code, 0);
        }
        newRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(newRange);
    }

    function insertSlashFrontMatter(options = {}) {
        const selection = window.getSelection();
        const originNode = options.originNode ||
            (selection && selection.rangeCount ? selection.getRangeAt(0).startContainer : null);
        const fromSlashText = options.fromSlashText === true;

        let stateSaved = false;
        const saveOnce = () => {
            if (stateSaved) return;
            stateSaved = true;
            stateManager.saveState();
        };

        const result = insertFrontMatterAtTop(editor, {
            format: 'yaml',
            originNode,
            fromSlashText,
            beforeChange: saveOnce,
            decorateBlock: (pre, format) => {
                pre.setAttribute('data-front-matter-collapsed', 'false');
                codeBlockManager.addCodeBlockControls(pre, format);
            }
        });
        if (!result || !result.pre) return;
        if (!result.isOpaque) {
            codeBlockManager.setFrontMatterCollapsed(result.pre, false);
        }

        deferCaretPlacement(() => {
            const sel = window.getSelection();
            if (result.isOpaque) {
                opaqueSourceManager.selectBlock(result.pre);
            } else if (sel) {
                const code = result.pre.querySelector('code');
                if (code) {
                    placeCaretAtCodeBlockStart(code, sel);
                }
            }
            codeBlockGapManager.reconcile(window.getSelection(), false);
            editor.focus();
            editor.scrollTop = 0;
            ensureCaretVisible(true);
            if (result.created || result.mutated || fromSlashText) {
                notifyChange();
            }
        });
    }

    function insertMathBlock() {
        if (isSelectionInListItem()) return;

        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;

        const range = selection.getRangeAt(0);
        stateManager.saveState();

        const pre = createMathBlock();
        tableManager._insertNodeAsBlock(range, pre);

        deferCaretPlacement(() => {
            const sel = window.getSelection();
            if (!sel) return;
            placeCaretAtCodeBlockStart(pre.querySelector('code'), sel);
            editor.focus();
            notifyChange();
        });
    }

    function insertSlashCodeBlock() {
        if (isSelectionInListItem()) return;

        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return;

        const range = selection.getRangeAt(0);
        stateManager.saveState();

        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = '\n';
        pre.appendChild(code);
        codeBlockManager.addCodeBlockControls(pre, '');

        tableManager._insertNodeAsBlock(range, pre);

        deferCaretPlacement(() => {
            const label = pre.querySelector('.code-block-language');
            if (label && startEditingCodeBlockLanguageLabel(label)) {
                notifyChange();
                return;
            }
            if (label && selectCodeBlockLanguageLabel(pre)) {
                editor.focus();
                notifyChange();
                return;
            }

            const sel = window.getSelection();
            if (!sel) return;
            const newRange = document.createRange();
            const textNode = code.firstChild;
            if (textNode && textNode.nodeType === Node.TEXT_NODE) {
                newRange.setStart(textNode, 0);
            } else {
                newRange.setStart(code, 0);
            }
            newRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(newRange);
            editor.focus();
            notifyChange();
        });
    }

    function insertSlashCheckbox() {
        const selection = window.getSelection();
        if (!selection) return;

        const isRangeInsideEditor = (targetRange) =>
            !!(
                targetRange &&
                editor.contains(targetRange.startContainer) &&
                editor.contains(targetRange.endContainer)
            );
        const isRangeInTableCell = (targetRange) =>
            !!(
                targetRange &&
                (
                    domUtils.getParentElement(targetRange.startContainer, 'TD') ||
                    domUtils.getParentElement(targetRange.startContainer, 'TH') ||
                    domUtils.getParentElement(targetRange.endContainer, 'TD') ||
                    domUtils.getParentElement(targetRange.endContainer, 'TH')
                )
            );

        const getActiveSelectedTableCell = () => {
            const cell = editor.querySelector('.md-table-cell-selected, .md-table-structure-selected-cell');
            if (!cell) return null;
            return (cell.tagName === 'TD' || cell.tagName === 'TH') ? cell : null;
        };

        const selectedCell = getActiveSelectedTableCell();
        if (selectedCell) {
            return;
        }

        let range = selection.rangeCount ? selection.getRangeAt(0) : null;
        if (isRangeInTableCell(range)) {
            return;
        }
        if (!isRangeInsideEditor(range)) return;
        if (domUtils.getParentElement(range.startContainer, 'PRE') ||
            domUtils.getParentElement(range.endContainer, 'PRE')) {
            return;
        }

        const consumeBreakAtInsertionPoint = (targetRange) => {
            if (!targetRange || !targetRange.collapsed) return;
            if (targetRange.startContainer.nodeType !== Node.ELEMENT_NODE) return;
            const containerEl = targetRange.startContainer;
            const nextNode = containerEl.childNodes[targetRange.startOffset];
            if (nextNode && nextNode.nodeType === Node.ELEMENT_NODE && nextNode.tagName === 'BR') {
                nextNode.remove();
            }
        };

        const container = range.commonAncestorContainer;
        const getCellFromNode = (node) => {
            if (!node) return null;
            const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
            if (!element) return null;
            return element.closest('td, th');
        };
        const tableCellBoundary = getCellFromNode(container);
        const traversalBoundary = tableCellBoundary || editor;
        const isStructureHandleNode = (node) =>
            !!(node &&
                node.nodeType === Node.ELEMENT_NODE &&
                node.classList &&
                node.classList.contains('md-table-structure-handle'));
        const isPlaceholderOnlyNode = (node) => {
            if (!node) return true;
            if (node.nodeType === Node.TEXT_NODE) {
                return (node.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '').trim() === '';
            }
            if (node.nodeType !== Node.ELEMENT_NODE) {
                return true;
            }
            if (
                isStructureHandleNode(node) ||
                node.classList?.contains('md-table-insert-line') ||
                node.getAttribute?.('data-exclude-from-markdown') === 'true'
            ) {
                return true;
            }
            if (node.tagName === 'BR') {
                return true;
            }
            if (node.tagName === 'UL' || node.tagName === 'OL' || node.tagName === 'TABLE' || node.tagName === 'INPUT') {
                return false;
            }
            const children = Array.from(node.childNodes || []);
            if (!children.length) {
                return (node.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '').trim() === '';
            }
            return children.every((child) => isPlaceholderOnlyNode(child));
        };
        const isPlaceholderOnlyTableCell = (cell) => {
            if (!cell) return false;
            return Array.from(cell.childNodes || []).every((child) => isPlaceholderOnlyNode(child));
        };
        const cleanupPlaceholderArtifactsInCell = (cell) => {
            if (!cell) return;
            Array.from(cell.childNodes || []).forEach((node) => {
                if (isStructureHandleNode(node)) return;
                if (
                    node.nodeType === Node.ELEMENT_NODE &&
                    (node.tagName === 'UL' || node.tagName === 'OL' || node.tagName === 'TABLE')
                ) {
                    return;
                }
                if (isPlaceholderOnlyNode(node)) {
                    node.remove();
                }
            });
        };
        const hadOnlyPlaceholderBreaks = isPlaceholderOnlyTableCell(tableCellBoundary);
        if (tableCellBoundary) {
            consumeBreakAtInsertionPoint(range);
        }
        let currentBlock = container.nodeType === 3 ? container.parentElement : container;

        while (currentBlock && currentBlock !== traversalBoundary) {
            if (currentBlock.tagName === 'LI') {
                stateManager.saveState();
                const preservedDirectOffset = getCollapsedDirectTextOffsetInListItem(currentBlock, range);

                let checkbox = currentBlock.querySelector(':scope > input[type="checkbox"]');
                if (checkbox) {
                    const parentList = currentBlock.parentElement;
                    const grandParentItem = parentList ? parentList.parentElement : null;

                    if (grandParentItem && grandParentItem.tagName === 'LI') {
                        const textNode = range.startContainer.nodeType === Node.TEXT_NODE
                            ? range.startContainer
                            : (getFirstDirectTextNodeAfterCheckbox(currentBlock) || getFirstDirectTextNode(currentBlock));
                        const offset = range.startOffset;
                        listManager.outdentListItem(currentBlock, textNode, offset);
                        deferCaretPlacement(() => {
                            updateListItemClasses();
                            correctCheckboxCursorPosition();
                        });
                    } else {
                        checkbox.remove();
                        let normalizationDelta = 0;
                        const firstDirectTextNode = getFirstDirectTextNode(currentBlock) || domUtils.getFirstTextNode(currentBlock);
                        if (firstDirectTextNode && firstDirectTextNode.nodeType === Node.TEXT_NODE) {
                            const text = firstDirectTextNode.textContent || '';
                            const normalized = text.replace(/^[ \u00A0\u200B\u2060]/, '');
                            if (normalized === '') {
                                firstDirectTextNode.remove();
                                if (text.length > 0) {
                                    normalizationDelta = -1;
                                }
                            } else if (normalized !== text) {
                                firstDirectTextNode.textContent = normalized;
                                normalizationDelta = -(text.length - normalized.length);
                            }
                        }
                        const restoredParagraphOffset = typeof preservedDirectOffset === 'number'
                            ? Math.max(0, preservedDirectOffset + normalizationDelta)
                            : null;
                        const p = document.createElement('p');
                        p.innerHTML = currentBlock.innerHTML;
                        if (p.innerHTML.trim() === '' || p.textContent.trim() === '') {
                            p.innerHTML = '<br>';
                        }

                        if (currentBlock.previousElementSibling || currentBlock.nextElementSibling) {
                            if (currentBlock.nextElementSibling) {
                                const newList = document.createElement(parentList.tagName);
                                let nextItem = currentBlock.nextElementSibling;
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
                            currentBlock.remove();
                            if (parentList.children.length === 0) {
                                parentList.remove();
                            }
                        } else {
                            parentList.replaceWith(p);
                        }

                        deferCaretPlacement(() => {
                            const sel = window.getSelection();
                            if (!sel) return;
                            if (typeof restoredParagraphOffset === 'number') {
                                setCaretAtCollapsedTextOffsetInElement(p, restoredParagraphOffset);
                            } else {
                                const newRange = document.createRange();
                                const firstNode = domUtils.getFirstTextNode(p);
                                if (firstNode) {
                                    newRange.setStart(firstNode, 0);
                                } else {
                                    newRange.setStart(p, 0);
                                }
                                newRange.collapse(true);
                                sel.removeAllRanges();
                                sel.addRange(newRange);
                            }
                            editor.focus();
                            updateListItemClasses();
                        });
                    }
                    pendingSlashCheckboxCaretListItem = null;
                    notifyChange();
                } else {
                    checkbox = createCheckboxElement();
                    const parentList = currentBlock.parentElement;
                    const parentOfList = parentList ? parentList.parentElement : null;
                    const shouldSplitOrderedList =
                        !!(parentList && parentList.tagName === 'OL' && parentOfList);
                    const firstDirectTextBefore = getFirstDirectTextNode(currentBlock);
                    const willTrimLeadingSeparator =
                        !!(firstDirectTextBefore && /^[ \u00A0]/.test(firstDirectTextBefore.textContent || ''));
                    const restoredDirectOffset = (() => {
                        if (typeof preservedDirectOffset !== 'number') return null;
                        if (!willTrimLeadingSeparator || preservedDirectOffset <= 0) return preservedDirectOffset;
                        return Math.max(0, preservedDirectOffset - 1);
                    })();

                    if (shouldSplitOrderedList) {
                        const trailingItems = [];
                        let nextItem = currentBlock.nextElementSibling;
                        while (nextItem) {
                            const itemToMove = nextItem;
                            nextItem = nextItem.nextElementSibling;
                            trailingItems.push(itemToMove);
                        }

                        const checkboxList = document.createElement('ul');
                        checkboxList.appendChild(currentBlock);
                        currentBlock.insertBefore(checkbox, currentBlock.firstChild);
                        ensureCheckboxLeadingSpace(currentBlock);

                        let trailingList = null;
                        if (trailingItems.length > 0) {
                            trailingList = document.createElement('ol');
                            trailingItems.forEach((item) => trailingList.appendChild(item));
                            trailingList.removeAttribute('start');
                            Array.from(trailingList.children || []).forEach((item) => item.removeAttribute('value'));
                        }

                        if (parentList.children.length === 0) {
                            parentList.replaceWith(checkboxList);
                        } else {
                            parentOfList.insertBefore(checkboxList, parentList.nextSibling);
                        }

                        if (trailingList && trailingList.children.length > 0) {
                            parentOfList.insertBefore(trailingList, checkboxList.nextSibling);
                        }
                    } else {
                        currentBlock.insertBefore(checkbox, currentBlock.firstChild);
                        ensureCheckboxLeadingSpace(currentBlock);
                    }

                    deferCaretPlacement(() => {
                        const sel = window.getSelection();
                        if (!sel) return;
                        if (
                            typeof restoredDirectOffset === 'number' &&
                            setCaretAtCollapsedDirectTextOffsetInListItem(currentBlock, restoredDirectOffset)
                        ) {
                            editor.focus();
                            updateListItemClasses();
                            notifyChange();
                            pendingSlashCheckboxCaretListItem = currentBlock;
                            deferCaretPlacement(() => {
                                correctCheckboxCursorPosition();
                            });
                            return;
                        }

                        const newRange = document.createRange();
                        let targetNode = getFirstDirectTextNodeAfterCheckbox(currentBlock);
                        if (!targetNode) {
                            ensureCheckboxLeadingSpace(currentBlock);
                            targetNode = getFirstDirectTextNodeAfterCheckbox(currentBlock);
                        }
                        if (targetNode) {
                            const minOffset = getCheckboxTextMinOffset(currentBlock);
                            newRange.setStart(targetNode, minOffset);
                        } else {
                            const fallbackAnchor = document.createTextNode('');
                            const firstSublist = Array.from(currentBlock.children || []).find(
                                child => child.tagName === 'UL' || child.tagName === 'OL'
                            );
                            if (firstSublist) {
                                currentBlock.insertBefore(fallbackAnchor, firstSublist);
                            } else {
                                currentBlock.appendChild(fallbackAnchor);
                            }
                            newRange.setStart(fallbackAnchor, 0);
                        }
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                        editor.focus();
                        updateListItemClasses();
                        notifyChange();
                        pendingSlashCheckboxCaretListItem = currentBlock;
                        deferCaretPlacement(() => {
                            correctCheckboxCursorPosition();
                        });
                    });
                }
                if (hadOnlyPlaceholderBreaks) {
                    cleanupPlaceholderArtifactsInCell(tableCellBoundary);
                }
                return;
            }
            currentBlock = currentBlock.parentElement;
        }

        stateManager.saveState();

        const ul = document.createElement('ul');
        const li = document.createElement('li');
        const checkbox = createCheckboxElement();
        li.appendChild(checkbox);
        ul.appendChild(li);

        let topBlock = container.nodeType === 3 ? container.parentElement : container;
        while (
            topBlock &&
            topBlock !== traversalBoundary &&
            topBlock.parentElement !== traversalBoundary
        ) {
            topBlock = topBlock.parentElement;
        }

        if (topBlock && topBlock !== traversalBoundary && isBlockElement(topBlock)) {
            const hasDirectBlockChildren = Array.from(topBlock.childNodes || []).some(
                (node) => node.nodeType === Node.ELEMENT_NODE && isBlockElement(node)
            );
            if (hasDirectBlockChildren) {
                const nodesToMove = getDirectNodesFromEditor(range, topBlock);
                if (nodesToMove.length > 0) {
                    topBlock.insertBefore(ul, nodesToMove[0]);
                    nodesToMove.forEach(node => li.appendChild(node));
                    ensureCheckboxLeadingSpace(li);
                } else {
                    range.deleteContents();
                    range.insertNode(ul);
                    ensureCheckboxLeadingSpace(li);
                }
            } else {
                const nodesToMove = Array.from(topBlock.childNodes);
                nodesToMove.forEach(node => li.appendChild(node));
                ensureCheckboxLeadingSpace(li);
                topBlock.replaceWith(ul);
            }
        } else {
            if (traversalBoundary !== editor) {
                range.deleteContents();
                range.insertNode(ul);
                ensureCheckboxLeadingSpace(li);
            } else {
                const nodesToMove = getDirectNodesFromEditor(range);
                if (nodesToMove.length > 0) {
                    editor.insertBefore(ul, nodesToMove[0]);
                    nodesToMove.forEach(node => li.appendChild(node));
                    ensureCheckboxLeadingSpace(li);
                } else {
                    range.deleteContents();
                    range.insertNode(ul);
                    ensureCheckboxLeadingSpace(li);
                }
            }
        }

        if (tableCellBoundary && ul.parentElement === tableCellBoundary) {
            const nextAfterList = ul.nextSibling;
            if (nextAfterList && nextAfterList.nodeType === Node.ELEMENT_NODE && nextAfterList.tagName === 'BR') {
                nextAfterList.remove();
            }
        }

        deferCaretPlacement(() => {
            const sel = window.getSelection();
            if (!sel) return;
            const newRange = document.createRange();
            let targetNode = getFirstDirectTextNodeAfterCheckbox(li);
            if (!targetNode) {
                ensureCheckboxLeadingSpace(li);
                targetNode = getFirstDirectTextNodeAfterCheckbox(li);
            }
            if (targetNode) {
                const minOffset = getCheckboxTextMinOffset(li);
                newRange.setStart(targetNode, minOffset);
            } else {
                const fallbackAnchor = document.createTextNode('');
                const firstSublist = Array.from(li.children || []).find(
                    child => child.tagName === 'UL' || child.tagName === 'OL'
                );
                if (firstSublist) {
                    li.insertBefore(fallbackAnchor, firstSublist);
                } else {
                    li.appendChild(fallbackAnchor);
                }
                newRange.setStart(fallbackAnchor, 0);
            }
            newRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(newRange);
            editor.focus();
            updateListItemClasses();
            notifyChange();
            pendingSlashCheckboxCaretListItem = li;
            deferCaretPlacement(() => {
                correctCheckboxCursorPosition();
            });
        });
        if (hadOnlyPlaceholderBreaks) {
            cleanupPlaceholderArtifactsInCell(tableCellBoundary);
        }
    }

    function insertCustomSlashTemplate(templateContent) {
        const normalizedContent = String(templateContent || '').replace(/\r\n?/g, '\n');
        if (normalizedContent === '') return;
        const insertionOptions = { lineBreakMode: 'soft' };

        if (typeof applyTextInsertionWithPasteRules === 'function') {
            const handled = applyTextInsertionWithPasteRules(normalizedContent, insertionOptions);
            if (handled) {
                editor.focus();
                return;
            }
        }

        stateManager.saveState();
        const inserted = insertPlainTextWithLineBreaksAtSelection(normalizedContent, insertionOptions);
        if (!inserted) return;

        editor.focus();
        notifyChange();
    }

    const builtInSlashCommands = [
        {
            id: 'link',
            source: 'builtin',
            description: 'Insert a link',
            action: () => {
                // Persist removal of the slash command before opening the
                // asynchronous picker. Cancellation then leaves both sides in sync.
                notifyChange();
                requestWorkspaceLink();
            }
        },
        { id: 'toc', source: 'builtin', description: 'Insert a table of contents', action: insertSlashToc },
        { id: 'footnote', source: 'builtin', description: 'Insert a footnote', action: () => footnoteManager.insert() },
        { id: 'table', source: 'builtin', description: 'Insert a 2x2 table', action: insertSlashTable },
        { id: 'quote', source: 'builtin', description: 'Insert a quote block', action: insertSlashQuote },
        { id: 'callout', source: 'builtin', description: 'Insert a callout', action: insertSlashCallout },
        { id: 'code', source: 'builtin', description: 'Insert a code block', action: insertSlashCodeBlock },
        { id: 'math', source: 'builtin', description: 'Insert a math block ($$…$$)', action: insertMathBlock },
        { id: 'inline-math', source: 'builtin', description: 'Insert an inline formula ($…$)', action: () => mathManager.insert() },
        { id: 'checkbox', source: 'builtin', description: 'Create a checklist item', action: insertSlashCheckbox },
        {
            id: 'frontmatter',
            source: 'builtin',
            description: 'Insert YAML front matter at the top',
            action: (context) => insertSlashFrontMatter({
                fromSlashText: context?.fromSlashText === true,
                originNode: context?.match?.textNode || null
            })
        },
        ...[
            ['export-pdf', 'exportPdf', 'Open the PDF export preview'],
            ['export-html', 'exportHtml', 'Export as HTML'],
            ['export-word', 'exportWord', 'Export as Word'],
            ['export-zip', 'exportMarkdownZip', 'Export as Markdown with images (ZIP)']
        ].map(([id, command, description]) => ({
            id, source: 'builtin', description, syncAfterRemoval: true,
            action: () => toolbarManager.executeCommand(command)
        })),
        {
            id: 'record',
            source: 'builtin',
            description: 'Start a local recording',
            syncAfterRemoval: true,
            action: () => transcriptPanel.startRecording()
        },
        {
            id: 'backlinks',
            source: 'builtin',
            description: 'Show backlinks for this document',
            syncAfterRemoval: true,
            action: () => revealBacklinks({ load: true, focus: true })
        },
        {
            id: 'settings',
            source: 'builtin',
            description: 'Open ManulDown settings',
            action: () => {
                notifyChangeImmediate();
                openManulDownSettings();
            }
        }
    ];
    const builtInSlashCommandIdSet = new Set(builtInSlashCommands.map((cmd) => cmd.id.toLowerCase()));
    const listRestrictedSlashCommandIds = new Set(['table', 'quote', 'callout', 'code', 'math', 'toc']);

    function getAllSlashCommands() {
        return builtInSlashCommands.concat(customSlashCommands);
    }

    function normalizeSlashCommandId(rawId) {
        return String(rawId || '')
            .trim()
            .replace(/^\/+/, '')
            .replace(/\s+/g, '-')
            .replace(/[\/\\]/g, '-')
            .toLowerCase();
    }

    function requestCustomSlashCommands(force = false) {
        const now = Date.now();
        const elapsedSinceLastRequest = now - lastCustomSlashCommandRequestTs;
        if (
            !force &&
            isCustomSlashCommandRequestInFlight &&
            elapsedSinceLastRequest < CUSTOM_SLASH_COMMAND_REQUEST_INTERVAL_MS
        ) {
            return;
        }
        if (!force && elapsedSinceLastRequest < CUSTOM_SLASH_COMMAND_REQUEST_INTERVAL_MS) {
            return;
        }

        isCustomSlashCommandRequestInFlight = true;
        lastCustomSlashCommandRequestTs = now;
        vscode.postMessage({ type: 'requestCustomSlashCommands' });
    }

    function setCustomSlashCommands(commands) {
        const nextCommands = [];
        const usedIds = new Set();
        const sourceCommands = Array.isArray(commands) ? commands : [];

        sourceCommands.forEach((entry) => {
            if (!entry || typeof entry.id !== 'string') return;
            if (typeof entry.content !== 'string') return;

            const id = normalizeSlashCommandId(entry.id);
            const lowerId = id.toLowerCase();
            if (!id) return;
            if (builtInSlashCommandIdSet.has(lowerId)) return;
            if (usedIds.has(lowerId)) return;

            usedIds.add(lowerId);
            nextCommands.push({
                id,
                source: 'custom',
                description: typeof entry.description === 'string' && entry.description.trim() !== ''
                    ? entry.description
                    : 'Custom template',
                action: () => insertCustomSlashTemplate(entry.content)
            });
        });

        customSlashCommands = nextCommands;
    }

    function createSlashMenu() {
        const menu = document.createElement('div');
        menu.className = 'slash-command-menu';
        menu.setAttribute('data-exclude-from-markdown', 'true');
        menu.classList.toggle('keyboard-nav-active', slashMenuKeyboardNavigationActive);
        menu.classList.toggle('pointer-hover-active', slashMenuPointerHoverActive);
        document.body.appendChild(menu);
        return menu;
    }

    function setSlashMenuKeyboardNavigationActive(active) {
        slashMenuKeyboardNavigationActive = !!active;
        if (slashMenu) {
            slashMenu.classList.toggle('keyboard-nav-active', slashMenuKeyboardNavigationActive);
        }
    }

    function setSlashMenuPointerHoverActive(active) {
        slashMenuPointerHoverActive = !!active;
        if (slashMenu) {
            slashMenu.classList.toggle('pointer-hover-active', slashMenuPointerHoverActive);
        }
    }

    function getActiveTextNodeAtCursor(range) {
        if (!range) return null;
        const container = range.startContainer;
        if (container.nodeType === Node.TEXT_NODE) {
            return { textNode: container, offset: range.startOffset };
        }

        if (container.nodeType !== Node.ELEMENT_NODE) return null;

        const childNodes = container.childNodes;
        const before = range.startOffset > 0 ? childNodes[range.startOffset - 1] : null;
        const after = childNodes[range.startOffset] || null;

        if (before && before.nodeType === Node.TEXT_NODE) {
            return { textNode: before, offset: before.textContent.length };
        }

        if (after && after.nodeType === Node.TEXT_NODE) {
            return { textNode: after, offset: 0 };
        }

        if (before && before.nodeType === Node.ELEMENT_NODE) {
            const textNode = domUtils.getLastTextNode(before);
            if (textNode) {
                return { textNode, offset: textNode.textContent.length };
            }
        }

        if (after && after.nodeType === Node.ELEMENT_NODE) {
            const textNode = domUtils.getFirstTextNode(after);
            if (textNode) {
                return { textNode, offset: 0 };
            }
        }

        return null;
    }

    function getSlashCommandMatch() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) return null;

        const range = selection.getRangeAt(0);
        if (!editor.contains(range.startContainer)) return null;

        const inCode = domUtils.getParentElement(range.startContainer, 'CODE');
        if (inCode) return null;

        const inTableCell = domUtils.getParentElement(range.startContainer, 'TD') || domUtils.getParentElement(range.startContainer, 'TH');
        if (inTableCell) return null;

        const info = getActiveTextNodeAtCursor(range);
        if (!info) return null;

        const { textNode, offset } = info;
        const textBefore = (textNode.textContent || '').slice(0, offset);
        const match = textBefore.match(/(?:^|[\s\u00A0])\/([^\s]*)$/);
        if (!match) return null;

        const slashOffset = match[0].lastIndexOf('/');
        const slashIndex = (match.index || 0) + slashOffset;
        const query = match[1] || '';
        return { textNode, offset, slashIndex, query, range };
    }

    function getFilteredSlashCommands(query, insertionRange = null) {
        const q = (query || '').toLowerCase();
        const selection = window.getSelection();
        const targetRange = insertionRange || (selection?.rangeCount ? selection.getRangeAt(0) : null);
        const allSlashCommands = getAllSlashCommands().filter((cmd) => {
            if (targetRange && cmd.source === 'builtin') {
                if (cmd.id === 'quote' && !domUtils.canInsertQuote(targetRange)) return false;
                if (cmd.id === 'callout' && (calloutManager.getTypeBlock(targetRange.startContainer) ||
                    calloutManager.getTypeBlock(targetRange.endContainer))) return false;
            }
            if (insertionRange && cmd.source === 'builtin') {
                if (cmd.id === 'footnote' && !footnoteManager.canInsert(insertionRange)) return false;
                if (cmd.id === 'inline-math' && !mathManager.canInsert(insertionRange)) return false;
            }
            if (!isSelectionInListItem(insertionRange)) return true;
            return !(cmd.source === 'builtin' && listRestrictedSlashCommandIds.has(cmd.id));
        });
        if (!q) return allSlashCommands;
        return allSlashCommands.filter(cmd => cmd.id.toLowerCase().startsWith(q));
    }

    function updateSlashMenuSelection(shouldScrollActiveItem = true) {
        if (!slashMenu) return;
        const items = slashMenu.querySelectorAll('.slash-command-item');
        items.forEach((item, index) => {
            item.classList.toggle('selected', index === slashMenuState.activeIndex);
            if (shouldScrollActiveItem && index === slashMenuState.activeIndex) {
                item.scrollIntoView({ block: 'nearest' });
            }
        });
    }

    function moveSlashCommandSelection(delta) {
        if (!slashMenuState.visible || slashMenuState.items.length === 0) {
            return false;
        }

        setSlashMenuKeyboardNavigationActive(true);
        const total = slashMenuState.items.length;
        slashMenuState.activeIndex = (slashMenuState.activeIndex + delta + total) % total;
        updateSlashMenuSelection();
        return true;
    }

    function positionSlashMenu(range, menu = slashMenu) {
        if (!menu || !range) return;

        const rects = range.getClientRects();
        let caretRect = rects.length > 0 ? rects[0] : range.getBoundingClientRect();
        if (!caretRect) return;

        // Empty blocks can report a zero rectangle at the page origin.
        if (caretRect.top === 0 && caretRect.bottom === 0) {
            const element = getNodeElement(range.startContainer) || editor;
            const rect = element.getBoundingClientRect();
            const style = window.getComputedStyle(element);
            const top = rect.top + (parseFloat(style.paddingTop) || 0);
            caretRect = {
                left: rect.left + (parseFloat(style.paddingLeft) || 0),
                top,
                bottom: top + (parseFloat(style.lineHeight) || 20)
            };
        }

        // Keep both menus inside the editor, below the toolbar, even when
        // scrolling or a short viewport leaves too little room above the caret.
        const margin = 8;
        const editorRect = editor.getBoundingClientRect();
        const minTop = Math.max(margin, editorRect.top + margin);
        const maxBottom = Math.min(window.innerHeight, editorRect.bottom) - margin;
        menu.style.setProperty('--slash-menu-available-height', `${Math.max(0, maxBottom - minTop)}px`);
        const menuRect = menu.getBoundingClientRect();
        const maxTop = Math.max(minTop, maxBottom - menuRect.height);
        let top = caretRect.bottom + 4;
        if (top > maxTop) {
            top = caretRect.top - menuRect.height - 4;
        }
        const maxLeft = Math.max(margin, window.innerWidth - menuRect.width - margin);
        menu.style.top = `${window.scrollY + Math.max(minTop, Math.min(top, maxTop))}px`;
        menu.style.left = `${window.scrollX + Math.max(margin, Math.min(caretRect.left, maxLeft))}px`;
    }

    function repositionSlashCommandMenu() {
        if (!slashMenuState.visible) return;
        const match = getSlashCommandMatch();
        if (!match) {
            hideSlashCommandMenu();
            return;
        }
        slashMenuState.match = match;
        positionSlashMenu(match.range);
    }

    function renderSlashMenu(items) {
        if (!slashMenu) {
            slashMenu = createSlashMenu();
        }

        slashMenu.innerHTML = '';
        items.forEach((cmd, index) => {
            const item = document.createElement('div');
            item.className = 'slash-command-item';
            if (cmd.source === 'custom') {
                item.classList.add('custom-command');
            }
            if (index === slashMenuState.activeIndex) {
                item.classList.add('selected');
            }

            const name = document.createElement('span');
            name.className = 'slash-command-name';
            name.textContent = `/${cmd.id}`;

            item.appendChild(name);

            item.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                executeSlashCommand(cmd);
            });

            item.addEventListener('mousemove', () => {
                setSlashMenuPointerHoverActive(true);
                setSlashMenuKeyboardNavigationActive(false);
                if (slashMenuState.activeIndex === index) {
                    return;
                }
                slashMenuState.activeIndex = index;
                updateSlashMenuSelection(false);
            });

            slashMenu.appendChild(item);
        });
    }

    function showSlashCommandMenu(match, items) {
        if (match.query !== slashMenuState.query) {
            slashMenuState.activeIndex = 0;
        }

        slashMenuState.query = match.query;
        slashMenuState.items = items;
        slashMenuState.match = match;
        slashMenuState.visible = true;
        setSlashMenuPointerHoverActive(false);

        renderSlashMenu(items);
        slashMenu.style.display = 'block';
        positionSlashMenu(match.range);
    }

    function hideSlashCommandMenu() {
        if (slashMenu) {
            slashMenu.style.display = 'none';
        }
        setSlashMenuKeyboardNavigationActive(false);
        setSlashMenuPointerHoverActive(false);
        slashMenuState.visible = false;
        slashMenuState.items = [];
        slashMenuState.query = '';
        slashMenuState.match = null;
    }

    function updateSlashCommandMenu() {
        if (insertCommandMenu.visible) {
            insertCommandMenu.refresh();
            return;
        }
        if (isUpdating || isComposing) {
            hideSlashCommandMenu();
            return;
        }

        const match = getSlashCommandMatch();
        if (!match) {
            hideSlashCommandMenu();
            return;
        }

        requestCustomSlashCommands(false);
        const items = getFilteredSlashCommands(match.query);
        if (items.length === 0) {
            hideSlashCommandMenu();
            return;
        }

        showSlashCommandMenu(match, items);
    }

    function removeSlashCommandText(match) {
        if (!match || !match.textNode) return;

        const range = document.createRange();
        range.setStart(match.textNode, match.slashIndex);
        range.setEnd(match.textNode, match.offset);
        range.deleteContents();

        const selection = window.getSelection();
        if (selection) {
            placeCollapsedCaret(selection, match.textNode, match.slashIndex);
        }
    }

    function ensureSlashCommandSelectionInEditor(preferredNode, preferredOffset) {
        const selection = window.getSelection();
        if (!selection) return false;

        if (selection.rangeCount > 0) {
            const currentRange = selection.getRangeAt(0);
            if (editor.contains(currentRange.startContainer)) {
                return true;
            }
        }

        const range = document.createRange();
        if (preferredNode && editor.contains(preferredNode)) {
            if (preferredNode.nodeType === Node.TEXT_NODE) {
                const maxOffset = (preferredNode.textContent || '').length;
                const safeOffset = Math.max(0, Math.min(preferredOffset || 0, maxOffset));
                range.setStart(preferredNode, safeOffset);
            } else if (preferredNode.nodeType === Node.ELEMENT_NODE) {
                const childCount = preferredNode.childNodes.length;
                const safeOffset = Math.max(0, Math.min(preferredOffset || 0, childCount));
                range.setStart(preferredNode, safeOffset);
            } else {
                range.selectNodeContents(editor);
                range.collapse(false);
                selection.removeAllRanges();
                selection.addRange(range);
                return true;
            }
            range.collapse(true);
            selection.removeAllRanges();
            selection.addRange(range);
            return true;
        }

        const lastTextNode = domUtils.getLastTextNode(editor);
        if (lastTextNode) {
            range.setStart(lastTextNode, lastTextNode.textContent.length);
        } else {
            range.selectNodeContents(editor);
            range.collapse(false);
            selection.removeAllRanges();
            selection.addRange(range);
            return true;
        }
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
    }

    function executeSlashCommand(cmd) {
        const match = slashMenuState.match || getSlashCommandMatch();
        if (!match) return;
        if (
            isSelectionInListItem() &&
            cmd &&
            cmd.source === 'builtin' &&
            listRestrictedSlashCommandIds.has(cmd.id)
        ) {
            hideSlashCommandMenu();
            return;
        }

        hideSlashCommandMenu();
        removeSlashCommandText(match);
        ensureSlashCommandSelectionInEditor(match.textNode, match.slashIndex);
        if (cmd.syncAfterRemoval) notifyChangeImmediate();
        cmd.action({ fromSlashText: true, match });
        // Capture the post-command snapshot so slash execution can be redone.
        requestAnimationFrame(() => {
            stateManager.commitStateAfterChange();
        });
    }

    function handleSlashCommandKeydown(e) {
        if (!slashMenuState.visible || slashMenuState.items.length === 0) {
            return false;
        }

        if (e.key === 'Escape') {
            e.preventDefault();
            hideSlashCommandMenu();
            return true;
        }

        if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            const delta = e.shiftKey ? -1 : 1;
            moveSlashCommandSelection(delta);
            return true;
        }

        if (e.key === 'Enter') {
            e.preventDefault();
            const cmd = slashMenuState.items[slashMenuState.activeIndex];
            if (cmd) {
                executeSlashCommand(cmd);
            }
            return true;
        }

        const key = e.key.toLowerCase();
        const isCtrlN = isMac && e.ctrlKey && !e.metaKey && !e.altKey && key === 'n';
        const isCtrlP = isMac && e.ctrlKey && !e.metaKey && !e.altKey && key === 'p';
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || isCtrlN || isCtrlP) {
            const syncDirection = isCtrlN ? 'down' : (isCtrlP ? 'up' : null);
            if (syncDirection && shouldSuppressKeydownNav(syncDirection)) {
                e.preventDefault();
                e.stopPropagation();
                return true;
            }
            e.preventDefault();
            const delta = (e.key === 'ArrowDown' || isCtrlN) ? 1 : -1;
            moveSlashCommandSelection(delta);
            if (syncDirection) {
                recordCtrlNavHandled(syncDirection, false);
            }
            return true;
        }

        return false;
    }

    // チェックボックス行に入った場合のカーソル位置補正
    // チェックボックスが先頭にある場合のみ適用
    function correctCheckboxCursorPosition() {
        if (isComposing || compositionUpdateGate.composing) return;
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
        const range = sel.getRangeAt(0);
        const container = range.startContainer;
        const offset = range.startOffset;
        const placeCheckboxCaretAtTextStart = (li) => {
            if (!li || !hasCheckboxAtStart(li)) return false;
            let textNode = getFirstDirectTextNodeAfterCheckbox(li);
            if (!textNode) {
                ensureCheckboxLeadingSpace(li);
                textNode = getFirstDirectTextNodeAfterCheckbox(li);
            }
            if (!textNode) return false;

            const minOffset = getCheckboxTextMinOffset(li);
            const maxOffset = (textNode.textContent || '').length;
            const safeOffset = Math.max(0, Math.min(minOffset, maxOffset));
            placeCollapsedCaret(sel, textNode, safeOffset);
            return true;
        };

        if (pendingSlashCheckboxCaretListItem) {
            const pendingLi = pendingSlashCheckboxCaretListItem;
            pendingSlashCheckboxCaretListItem = null;
            if (pendingLi && pendingLi.isConnected && hasCheckboxAtStart(pendingLi)) {
                placeCheckboxCaretAtTextStart(pendingLi);
                return;
            }
        }

        // カーソルがINPUT要素（チェックボックス）自体にある場合
        // → li, offset=0（チェックボックス位置）に移動
        if (container.nodeType === Node.ELEMENT_NODE && container.tagName === 'INPUT') {
            const li = container.parentElement;
            if (li && li.tagName === 'LI' && hasCheckboxAtStart(li)) {
                placeCollapsedCaret(sel, li, 0);
                return;
            }
        }

        // カーソルが要素レベル（テキストノード以外）でli内にある場合
        if (container.nodeType === Node.ELEMENT_NODE && container.tagName === 'LI' && hasCheckboxAtStart(container)) {
            // offset === 0 はチェックボックス位置 → 補正しない
            if (offset === 0) return;
            // offset === 1 はチェックボックス直後 → テキスト先頭へ補正
            if (offset === 1) {
                if (isEmptyCheckboxListItem(container)) {
                    return;
                }
                const textNode = getFirstDirectTextNodeAfterCheckbox(container);
                if (textNode) {
                    const minOffset = getCheckboxTextMinOffset(container);
                    placeCollapsedCaret(sel, textNode, minOffset);
                    return;
                }
            }
        }

        // カーソルがテキストノード内でもチェックボックスli内の先頭空白位置にある場合
        if (container.nodeType === Node.TEXT_NODE) {
            const li = domUtils.getParentElement(container, 'LI');
            if (li && hasCheckboxAtStart(li)) {
                const firstTN = getFirstDirectTextNodeAfterCheckbox(li);
                if (container === firstTN) {
                    const minOffset = getCheckboxTextMinOffset(li);
                    if (offset < minOffset) {
                        placeCollapsedCaret(sel, firstTN, minOffset);
                        return;
                    }
                }
            }
        }
    }

    // Update list item classes based on content
    function updateListItemClasses() {
        cleanupEmptyListContainers(true);
        releaseStrayCheckboxPlaceholderBreaks();

        const listItems = editor.querySelectorAll('li');
        const selection = window.getSelection();
        let activeListItem = null;
        if (selection && selection.rangeCount > 0) {
            const range = selection.getRangeAt(0);
            activeListItem = domUtils.getParentElement(range.commonAncestorContainer, 'LI');
        }

        listItems.forEach(li => {
            if (hasCheckboxAtStart(li)) {
                ensureCheckboxLeadingSpace(li);
            }

            // Images belong to the item even when it has no text. They must not
            // get an empty-line placeholder when a child is indented below them.
            const directText = getDirectTextContent(li);
            const directTextWithoutPlaceholders = directText.replace(/[\u00A0\u200B\u2060]/g, '');
            const hasImage = listItemHasDirectImage(li);
            const hasItemContent = directTextWithoutPlaceholders.trim() !== '' || hasImage;
            li.classList.toggle('image-only-list-item', hasImage && directTextWithoutPlaceholders.trim() === '');
            const hasNestedList = hasNestedListChild(li);
            let isPreservedEmpty = li.getAttribute('data-preserve-empty') === 'true';
            const isActiveItem = activeListItem && li === activeListItem;
            let isIndentWrapper = li.getAttribute('data-mdw-indent-wrapper') === 'true';

            const removeDirectPlaceholderText = () => {
                Array.from(li.childNodes || []).forEach(child => {
                    if (child.nodeType !== Node.TEXT_NODE) return;
                    const withoutPlaceholders = (child.textContent || '').replace(/[\u00A0\u200B\u2060\uFEFF]/g, '');
                    if (withoutPlaceholders.trim() === '') {
                        child.remove();
                    }
                });
            };

            if (isIndentWrapper && hasNestedList && !hasItemContent) {
                li.removeAttribute('data-preserve-empty');
                removeDirectPlaceholderText();
                isPreservedEmpty = false;
            }

            if (!isIndentWrapper && !isPreservedEmpty && !hasNestedList && !hasItemContent) {
                li.setAttribute('data-preserve-empty', 'true');
                isPreservedEmpty = true;
            }

            if (!isIndentWrapper && !isPreservedEmpty && isActiveItem && hasNestedList && !hasItemContent) {
                li.setAttribute('data-preserve-empty', 'true');
                isPreservedEmpty = true;
            }

            if (!isIndentWrapper && !isPreservedEmpty && hasNestedList && !hasItemContent && directText.includes('\u00A0')) {
                li.setAttribute('data-preserve-empty', 'true');
                isPreservedEmpty = true;
            }

            if (isPreservedEmpty && hasItemContent) {
                li.removeAttribute('data-preserve-empty');
                const textNodes = domUtils.getTextNodes(li);
                textNodes.forEach(textNode => {
                    let current = textNode.parentElement;
                    let inSublist = false;
                    while (current && current !== li) {
                        if (current.tagName === 'UL' || current.tagName === 'OL') {
                            inSublist = true;
                            break;
                        }
                        current = current.parentElement;
                    }
                    if (inSublist) return;

                    if (textNode.textContent.includes('\u00A0')) {
                        const cleaned = textNode.textContent.replace(/[\u00A0\u200B\u2060]/g, '');
                        if (cleaned === '') {
                            textNode.remove();
                        } else {
                            stripListPlaceholderCharactersFromTextNode(textNode);
                        }
                    }
                });
            }

            if (isPreservedEmpty && !hasItemContent && hasNestedList) {
                let removedLeadingBreak = false;
                if (!hasCheckboxAtStart(li)) {
                    Array.from(li.childNodes || []).forEach(child => {
                        if (child.nodeType === Node.ELEMENT_NODE &&
                            child.tagName === 'BR' &&
                            child.getAttribute?.('data-mdw-checkbox-placeholder') !== 'true') {
                            child.remove();
                            removedLeadingBreak = true;
                        }
                    });
                }
                let nbspNode = Array.from(li.childNodes).find(
                    child => child.nodeType === Node.TEXT_NODE && child.textContent.includes('\u00A0')
                );
                if (!nbspNode) {
                    nbspNode = document.createTextNode('\u00A0');
                    const firstSublist = Array.from(li.children).find(
                        child => child.tagName === 'UL' || child.tagName === 'OL'
                    );
                    li.insertBefore(nbspNode, firstSublist || li.firstChild);
                }
                if (removedLeadingBreak && isActiveItem && selection && selection.rangeCount > 0) {
                    const curRange = selection.getRangeAt(0);
                    if (curRange.collapsed && curRange.startContainer === li && curRange.startOffset === 0) {
                        try {
                            const nextRange = document.createRange();
                            nextRange.setStart(nbspNode, 0);
                            nextRange.collapse(true);
                            selection.removeAllRanges();
                            selection.addRange(nextRange);
                        } catch (_e) {
                            // Keep current selection if caret adjustment fails.
                        }
                    }
                }
            }

            if (!isIndentWrapper && !isPreservedEmpty && hasNestedList && !hasItemContent) {
                li.setAttribute('data-preserve-empty', 'true');
                isPreservedEmpty = true;
                let removedLeadingBreak = false;
                if (!hasCheckboxAtStart(li)) {
                    Array.from(li.childNodes || []).forEach(child => {
                        if (child.nodeType === Node.ELEMENT_NODE &&
                            child.tagName === 'BR' &&
                            child.getAttribute?.('data-mdw-checkbox-placeholder') !== 'true') {
                            child.remove();
                            removedLeadingBreak = true;
                        }
                    });
                }
                let nbspNode = Array.from(li.childNodes).find(
                    child => child.nodeType === Node.TEXT_NODE && child.textContent.includes('\u00A0')
                );
                if (!nbspNode) {
                    nbspNode = document.createTextNode('\u00A0');
                    const firstSublist = Array.from(li.children).find(
                        child => child.tagName === 'UL' || child.tagName === 'OL'
                    );
                    li.insertBefore(nbspNode, firstSublist || li.firstChild);
                }
                if (removedLeadingBreak && isActiveItem && selection && selection.rangeCount > 0) {
                    const curRange = selection.getRangeAt(0);
                    if (curRange.collapsed && curRange.startContainer === li && curRange.startOffset === 0) {
                        try {
                            const nextRange = document.createRange();
                            nextRange.setStart(nbspNode, 0);
                            nextRange.collapse(true);
                            selection.removeAllRanges();
                            selection.addRange(nextRange);
                        } catch (_e) {
                            // Keep current selection if caret adjustment fails.
                        }
                    }
                }
            } else if (isIndentWrapper && (hasItemContent || !hasNestedList)) {
                li.removeAttribute('data-mdw-indent-wrapper');
                isIndentWrapper = false;
            }

            // Add or remove class based on content
            // Hide only wrappers without their own text or images.
            // Even if the cursor is in this list item
            if (isIndentWrapper || (hasNestedList && !hasItemContent && !isPreservedEmpty)) {
                li.classList.add('nested-list-only');
            } else {
                li.classList.remove('nested-list-only');
            }
        });
    }

    function normalizeListRenderingAfterStructureChange() {
        updateListItemClasses();
        return false;
    }

    function preserveEmptyListItemAfterDelete(listItem) {
        if (!listItem || !listItem.isConnected) return false;

        const directText = getDirectTextContent(listItem);
        const directTextWithoutPlaceholders = directText.replace(/[\u00A0\u200B\u2060]/g, '');
        const hasTextContent = directTextWithoutPlaceholders.trim() !== '';
        const hasNestedList = hasNestedListChild(listItem);

        if (hasTextContent || !hasNestedList) return false;

        listItem.setAttribute('data-preserve-empty', 'true');

        const childNodes = Array.from(listItem.childNodes);
        childNodes.forEach(child => {
            if (child.nodeType === Node.ELEMENT_NODE && child.tagName === 'BR') {
                child.remove();
                return;
            }
            if (child.nodeType === Node.TEXT_NODE) {
                const text = child.textContent || '';
                const withoutPlaceholders = text.replace(/[\u00A0\u200B\u2060]/g, '');
                if (withoutPlaceholders.trim() === '' && !text.includes('\u00A0')) {
                    child.remove();
                }
            }
        });

        let nbspNode = null;
        for (let child of listItem.childNodes) {
            if (child.nodeType === Node.TEXT_NODE && (child.textContent || '').includes('\u00A0')) {
                nbspNode = child;
                break;
            }
        }

        if (!nbspNode) {
            const textNode = document.createTextNode('\u00A0');
            const firstSublist = Array.from(listItem.children).find(
                child => child.tagName === 'UL' || child.tagName === 'OL'
            );
            listItem.insertBefore(textNode, firstSublist || listItem.firstChild);
            nbspNode = textNode;
        }

        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0 && nbspNode) {
            const range = selection.getRangeAt(0);
            const cursorContainer = range.startContainer;
            let shouldMoveCursor = true;

            if (cursorContainer && listItem.contains(cursorContainer)) {
                let current = cursorContainer.nodeType === 3 ? cursorContainer.parentElement : cursorContainer;
                let inSublist = false;
                while (current && current !== listItem) {
                    if (current.tagName === 'UL' || current.tagName === 'OL') {
                        inSublist = true;
                        break;
                    }
                    current = current.parentElement;
                }
                if (!inSublist) {
                    shouldMoveCursor = false;
                }
            }

            if (shouldMoveCursor) {
                try {
                    placeCollapsedCaret(selection, nbspNode, 0);
                } catch (e) {
                    console.error('Failed to restore cursor after delete:', e);
                }
            }
        }

        return true;
    }

    function getDirectNestedListsForListItem(listItem) {
        if (!listItem || listItem.tagName !== 'LI') return [];
        return Array.from(listItem.children || []).filter(
            child => child.tagName === 'UL' || child.tagName === 'OL'
        );
    }

    function cloneNestedListSnapshots(sublists) {
        return sublists
            .filter(sublist => Array.from(sublist.children || []).some(child => child.tagName === 'LI'))
            .map(sublist => ({
                tagName: sublist.tagName,
                clone: sublist.cloneNode(true)
            }));
    }

    function captureListStructureForDelete(range) {
        if (!range) return null;

        const candidates = new Set();
        const addCandidateFromNode = (node) => {
            const listItem = node ? domUtils.getParentElement(node, 'LI') : null;
            if (listItem) {
                candidates.add(listItem);
            }
        };

        addCandidateFromNode(range.startContainer);
        addCandidateFromNode(range.endContainer);

        if (!range.collapsed) {
            getSelectedListItemsFromRange(range).forEach(item => candidates.add(item));
        }

        const snapshots = [];
        candidates.forEach(listItem => {
            if (!listItem || !listItem.isConnected || hasCheckboxAtStart(listItem)) return;
            if (!hasNestedListChild(listItem)) return;

            // Only snapshot a parent item's sublists when the deletion stays strictly
            // inside that item's own direct content. If the selection crosses into
            // its nested lists or across multiple items, restoring a pre-delete
            // snapshot would resurrect deleted descendants or recreate deleted items.
            if (!isRangeInListItemDirectContent(range, listItem)) return;

            const sublists = cloneNestedListSnapshots(getDirectNestedListsForListItem(listItem));
            if (sublists.length === 0) return;

            snapshots.push({
                listItem,
                parentList: listItem.parentElement,
                nextSibling: listItem.nextElementSibling,
                sourceIndent: listItem.getAttribute('data-mdw-source-indent'),
                sublists
            });
        });

        return snapshots.length > 0 ? snapshots : null;
    }

    function restoreListStructureAfterDelete(snapshots) {
        if (!Array.isArray(snapshots) || snapshots.length === 0) return false;

        let changed = false;
        snapshots.forEach(snapshot => {
            let listItem = snapshot.listItem;
            if (!listItem || !listItem.isConnected) {
                const parentList = snapshot.parentList;
                if (!parentList || !parentList.isConnected) return;

                listItem = document.createElement('li');
                if (snapshot.nextSibling && snapshot.nextSibling.parentElement === parentList) {
                    parentList.insertBefore(listItem, snapshot.nextSibling);
                } else {
                    parentList.appendChild(listItem);
                }
                snapshot.listItem = listItem;
                changed = true;
            }

            if (
                typeof snapshot.sourceIndent === 'string' &&
                /^\d+$/.test(snapshot.sourceIndent) &&
                listItem.getAttribute('data-mdw-source-indent') !== snapshot.sourceIndent
            ) {
                listItem.setAttribute('data-mdw-source-indent', snapshot.sourceIndent);
                changed = true;
            }

            const directTextAfterDelete = getDirectTextContent(listItem)
                .replace(/[\u00A0\u200B\u2060\uFEFF]/g, '')
                .trim();
            if (directTextAfterDelete !== '') return;

            getDirectNestedListsForListItem(listItem).forEach(sublist => {
                sublist.remove();
                changed = true;
            });

            snapshot.sublists.forEach(info => {
                const clonedSublist = info.clone && info.clone.cloneNode
                    ? info.clone.cloneNode(true)
                    : document.createElement(info.tagName || 'UL');
                listItem.appendChild(clonedSublist);
                changed = true;
            });

            if (listItem.getAttribute('data-preserve-empty') !== 'true') {
                listItem.setAttribute('data-preserve-empty', 'true');
                changed = true;
            }
        });

        return changed;
    }

    function clearNotifyTimeout() {
        if (notifyTimeout) {
            clearTimeout(notifyTimeout);
            notifyTimeout = null;
        }
    }

    function createSyncSnapshot(options = {}) {
        if (!isComposing && !compositionUpdateGate.composing) inlineTocManager.refresh();
        codeBlockGapManager.reconcile(window.getSelection(), isComposing || compositionUpdateGate.composing);
        importPastedDataImages();
        const preservePendingUpdate = options.preservePendingUpdate === true;
        if (!preservePendingUpdate) {
            clearNotifyTimeout();
        }

        // Some controls (currently the link URL popover) keep a draft outside
        // the contenteditable tree. Commit that draft before serializing so a
        // save, close, auto-save handshake, or Webview teardown cannot miss it.
        if (commitPendingTransientEditorUi()) {
            prepareEditorForNotify();
            if (preservePendingUpdate && !notifyTimeout) {
                scheduleUpdate(500);
            }
        }

        return {
            content: domUtils.getCleanedHTML({ canonicalImages: true }),
            revision: localUpdateRevision,
            ...(options.includeSelection ? { selection: captureEditorSelection(editor, node => domUtils.getCaretAnchorOffset(node), lastEditorSelection) } : {})
        };
    }

    function restoreSwitchedEditorSelection(selection) {
        if (!selection || !restoreEditorSelection(editor, selection, node => domUtils.getCaretAnchorOffset(node))) return;
        codeBlockManager.revealSelectionSource(window.getSelection());
        lastCaretIntentSource = 'keyboard';
        scheduleEnsureCaretVisible(true);
    }

    function syncUpdateFailureWarning() {
        const warning = document.getElementById('editor-sync-warning');
        if (!warning) return;
        const unsaved = failedUpdateRevision > acknowledgedUpdateRevision;
        if (unsaved) {
            const text = failedUpdateReason === 'apply'
                ? 'Your latest edit could not be applied to the Markdown document and is not in the file yet. ' +
                    'Keep this editor open and try saving again.'
                : 'Your latest edit could not be converted to Markdown and is not in the file yet. ' +
                    'Undo or change the last edit before closing this editor, or the edit will be lost.';
            if (warning.textContent !== text) warning.textContent = text;
        }
        warning.hidden = !unsaved;
    }

    function postUpdate(snapshot = createSyncSnapshot()) {
        vscode.postMessage({
            type: 'update',
            content: snapshot.content,
            revision: snapshot.revision
        });
    }

    function scheduleUpdate(delayMs) {
        clearNotifyTimeout();
        if (delayMs <= 0) {
            postUpdate();
            return;
        }
        notifyTimeout = setTimeout(() => {
            postUpdate();
            notifyTimeout = null;
        }, delayMs);
    }

    function flushPendingUpdate() {
        const hadScheduledUpdate = !!notifyTimeout;
        const snapshot = createSyncSnapshot();
        if (!hadScheduledUpdate && snapshot.revision <= acknowledgedUpdateRevision) {
            return false;
        }

        postUpdate(snapshot);
        return true;
    }

    function createSyncRequestId(action) {
        syncRequestSequence++;
        return `${action}-${Date.now()}-${syncRequestSequence}`;
    }

    function requestDocumentSave() {
        const snapshot = createSyncSnapshot();
        vscode.postMessage({
            type: 'saveDocument',
            requestId: createSyncRequestId('save'),
            content: snapshot.content,
            revision: snapshot.revision
        });
    }

    function requestEditorClose() {
        const snapshot = createSyncSnapshot();
        vscode.postMessage({
            type: 'closeEditorTab',
            requestId: createSyncRequestId('close'),
            content: snapshot.content,
            revision: snapshot.revision
        });
    }

    // VS Code may otherwise save the backing TextDocument before a debounced
    // Webview update arrives. Route the shortcut through the extension host so
    // the latest HTML is converted and applied before document.save().
    window.addEventListener('keydown', (event) => {
        const key = String(event.key || '').toLowerCase();
        const primaryModifier = isMac ? event.metaKey : event.ctrlKey;
        if (
            key !== 's' ||
            !primaryModifier ||
            event.altKey ||
            event.shiftKey ||
            isUpdating ||
            editorLoadFailed
        ) {
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        requestDocumentSave();
    }, true);

    // A delayed update must reach the extension host before Chromium tears down
    // the Webview. This also flushes when a retained Webview is merely hidden,
    // keeping the backing TextDocument current while another tab is active.
    window.addEventListener('pagehide', flushPendingUpdate);
    window.addEventListener('beforeunload', flushPendingUpdate);
    window.addEventListener('blur', flushPendingUpdate);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushPendingUpdate();
        }
    });

    // 変更を通知
    function prepareEditorForNotify(options = {}) {
        footnoteManager.reconcileReferenceDeletion();
        footnoteManager.refresh();
        if (!isComposing && !compositionUpdateGate.composing) inlineTocManager.refresh();
        codeBlockGapManager.reconcile(window.getSelection(), isComposing || compositionUpdateGate.composing);
        importPastedDataImages();
        if (options.preservePendingPastedPathLinks !== true) {
            finalizePendingPastedPathLinks();
        }
        localUpdateRevision++;
        pendingCtrlKDeleteSync = false;

        // ゴーストスタイル（削除されたインラインコードのスタイルが残ったもの）をクリーンアップ
        domUtils.cleanupGhostStyles();

        // Update list item classes before notifying
        normalizeListRenderingAfterStructureChange();

        scheduleEditorOverflowStateUpdate();
    }

    function notifyChange(options = {}) {
        const wasFullySynchronized = localUpdateRevision <= acknowledgedUpdateRevision;
        prepareEditorForNotify(options);

        // The leading update marks the backing TextDocument dirty immediately.
        // Further edits in the same burst stay coalesced until the host catches up.
        scheduleUpdate(wasFullySynchronized ? 0 : 500);
    }

    function notifyChangeImmediate(options = {}) {
        prepareEditorForNotify(options);
        scheduleUpdate(0);
    }

    function temporarilySuppressImageRemovalSync() {
        suppressImageRemovalSync = true;
        setTimeout(() => {
            suppressImageRemovalSync = false;
        }, 0);
    }

    function scheduleImmediateSyncForImageRemoval() {
        if (imageRemovalSyncScheduled) {
            return;
        }
        imageRemovalSyncScheduled = true;
        requestAnimationFrame(() => {
            imageRemovalSyncScheduled = false;
            if (isUpdating || suppressImageRemovalSync) {
                return;
            }
            notifyChangeImmediate();
        });
    }

    function nodeContainsImage(node) {
        if (!node) return false;
        if (node.nodeType === Node.ELEMENT_NODE) {
            if (node.tagName === 'IMG') {
                return true;
            }
            if (typeof node.querySelector === 'function' && node.querySelector('img')) {
                return true;
            }
            return false;
        }
        if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE && typeof node.querySelector === 'function') {
            return !!node.querySelector('img');
        }
        return false;
    }

    function setupImageRemovalSyncObserver() {
        const observer = new MutationObserver((mutations) => {
            if (isUpdating || suppressImageRemovalSync) {
                return;
            }
            for (const mutation of mutations) {
                if (!mutation || mutation.type !== 'childList') {
                    continue;
                }
                for (const removedNode of mutation.removedNodes || []) {
                    // A node that is back in the document was moved, not
                    // deleted (e.g. wrapTables() moving a table into its
                    // wrapper after the document loads). Moving it is not an edit.
                    if (removedNode.isConnected) {
                        continue;
                    }
                    if (nodeContainsImage(removedNode)) {
                        scheduleImmediateSyncForImageRemoval();
                        return;
                    }
                }
            }
        });

        observer.observe(editor, {
            childList: true,
            subtree: true
        });
    }

    // Undo/Redo用の遅延通知（VSCodeの更新処理が完了するまで待つ）
    function notifyChangeDelayed() {
        localUpdateRevision++;
        scheduleEditorOverflowStateUpdate();
        // VSCodeの更新処理が完了するまで待つ（100ms - 短縮）
        scheduleUpdate(100);
    }

    function scheduleMarkdownConversion(convertFn) {
        if (typeof queueMicrotask === 'function') {
            queueMicrotask(convertFn);
        } else {
            setTimeout(convertFn, 0);
        }
    }

    // Some structural edits place the caret on the next frame. Input that
    // arrives before that frame must not start in the old position: an IME
    // composition started there is committed when the deferred placement moves
    // the caret, so typing "moji" gave "mおじ". The next key, input or
    // composition runs the placement first instead.
    const pendingCaretPlacements = new Set();
    let flushingCaretPlacements = false;

    function deferCaretPlacement(place) {
        const pending = { place, frame: 0 };
        pending.frame = requestAnimationFrame(() => {
            // A flushed callback may already have been dequeued by the browser.
            if (!pendingCaretPlacements.delete(pending)) return;
            place();
        });
        pendingCaretPlacements.add(pending);
    }

    function flushPendingCaretPlacement() {
        if (flushingCaretPlacements) return false;
        flushingCaretPlacements = true;
        let flushed = false;
        try {
            flushed = stateManager.flushPendingHistoryRestore();
            // Each edit can enqueue structural cleanup as well as a caret move.
            // Complete all of them in order before the browser owns an IME range.
            while (pendingCaretPlacements.size > 0) {
                const pending = pendingCaretPlacements.values().next().value;
                pendingCaretPlacements.delete(pending);
                cancelAnimationFrame(pending.frame);
                pending.place();
                flushed = true;
            }
        } finally {
            flushingCaretPlacements = false;
        }
        return flushed;
    }

    function handlePointerCaretIntent() {
        cursorManager?.resetCodeVerticalNavigation?.();
        if (isComposing || compositionUpdateGate.composing) return;
        // Complete the previous edit before the pointer's default selection or
        // focus change. A later animation frame must not override the new click,
        // including clicks on an input outside the contenteditable body.
        flushPendingCaretPlacement();
    }

    function getCodeBlockCursorOffset(codeBlock, range) {
        const offset = cursorManager.getCodeBlockCursorOffset(codeBlock, range);
        if (offset !== null) {
            return offset;
        }

        try {
            const startContainer = range.startContainer;
            if (!codeBlock.contains(startContainer) && startContainer !== codeBlock) {
                // The browser can place a collapsed caret on PRE boundaries (e.g. before/after
                // the CODE node in empty blocks). Map that caret to the nearest CODE edge so
                // backspace never deletes toolbar DOM nodes.
                if (range.collapsed) {
                    const parentPre = domUtils.getParentElement(startContainer, 'PRE');
                    const codePre = domUtils.getParentElement(codeBlock, 'PRE');
                    if (parentPre && codePre && parentPre === codePre) {
                        const codeRange = document.createRange();
                        codeRange.selectNodeContents(codeBlock);
                        const relativePos = codeRange.comparePoint(startContainer, range.startOffset);
                        if (relativePos < 0) {
                            return 0;
                        }
                        if (relativePos > 0) {
                            return cursorManager.getCodeBlockText(codeBlock).length;
                        }
                    }
                }
                return null;
            }
            const tempRange = document.createRange();
            tempRange.selectNodeContents(codeBlock);
            tempRange.setEnd(startContainer, range.startOffset);
            return tempRange.toString().length;
        } catch (e) {
            return null;
        }
    }

    function getLineInfoAtOffset(text, cursorOffset) {
        const safeOffset = Math.max(0, Math.min(cursorOffset, text.length));
        const lineStart = text.lastIndexOf('\n', Math.max(0, safeOffset - 1)) + 1;
        let lineEnd = text.indexOf('\n', safeOffset);
        if (lineEnd === -1) {
            lineEnd = text.length;
        }
        const lineLength = lineEnd - lineStart;
        const remainder = text.slice(lineEnd);
        return { safeOffset, lineStart, lineEnd, lineLength, remainder };
    }

    function isRangeAtCodeBlockEnd(codeBlock, range) {
        if (!codeBlock || !range) {
            return false;
        }
        try {
            const endRange = document.createRange();
            endRange.selectNodeContents(codeBlock);
            endRange.collapse(false);
            return range.compareBoundaryPoints(Range.START_TO_START, endRange) === 0 &&
                range.compareBoundaryPoints(Range.END_TO_END, endRange) === 0;
        } catch (e) {
            return false;
        }
    }

    function getNextElementSibling(node) {
        let next = node.nextSibling;
        while (next && next.nodeType === 3 && next.textContent.trim() === '') {
            next = next.nextSibling;
        }
        while (next && next.nodeType === 1 && isNavigationExcludedElement(next)) {
            next = next.nextSibling;
            while (next && next.nodeType === 3 && next.textContent.trim() === '') {
                next = next.nextSibling;
            }
        }
        return next && next.nodeType === 1 ? next : null;
    }

    function getNextNavigableSibling(node) {
        let next = node ? node.nextSibling : null;
        while (next) {
            if (next.nodeType === Node.TEXT_NODE) {
                const text = (next.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '');
                if (text.trim() !== '') {
                    return next;
                }
                next = next.nextSibling;
                continue;
            }
            if (next.nodeType !== Node.ELEMENT_NODE) {
                next = next.nextSibling;
                continue;
            }
            if (isNavigationExcludedElement(next)) {
                next = next.nextSibling;
                continue;
            }
            return next;
        }
        return null;
    }

    function getNextNavigableNodeAfter(node) {
        let current = node;
        while (current && current !== editor) {
            const next = getNextNavigableSibling(current);
            if (next) {
                return next;
            }
            current = current.parentNode;
        }
        return null;
    }

    function getPreviousElementSibling(node) {
        let prev = node.previousSibling;
        while (prev && prev.nodeType === 3 && prev.textContent.trim() === '') {
            prev = prev.previousSibling;
        }
        while (prev && prev.nodeType === 1 && isNavigationExcludedElement(prev)) {
            prev = prev.previousSibling;
            while (prev && prev.nodeType === 3 && prev.textContent.trim() === '') {
                prev = prev.previousSibling;
            }
        }
        return prev && prev.nodeType === 1 ? prev : null;
    }

    function isNavigationExcludedElement(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }
        if (element.classList?.contains('md-table-insert-line')) {
            return true;
        }
        if (element.getAttribute?.('data-exclude-from-markdown') === 'true') {
            return true;
        }
        if (element.getAttribute?.('contenteditable') === 'false') {
            return true;
        }
        if (element.getAttribute?.('aria-hidden') === 'true') {
            return true;
        }
        return false;
    }

    function getOutermostStrikeElement(node) {
        let current = node && node.nodeType === 3 ? node.parentElement : node;
        let found = null;
        while (current && current !== editor) {
            if (current.tagName === 'DEL' || current.tagName === 'S' || current.tagName === 'STRIKE') {
                found = current;
            }
            current = current.parentElement;
        }
        return found;
    }

    function isAtStrikeEnd(range, strikeElement) {
        if (!strikeElement || !range.collapsed) return false;
        if (!strikeElement.contains(range.startContainer)) return false;
        try {
            const tailRange = document.createRange();
            tailRange.setStart(range.startContainer, range.startOffset);
            tailRange.setEnd(strikeElement, strikeElement.childNodes.length);
            const remaining = tailRange.toString().replace(/[\u200B\u2060\s]/g, '');
            return remaining === '';
        } catch (e) {
            return false;
        }
    }

    function isEmptyInlineStrike(strikeElement) {
        if (!strikeElement) return false;
        const text = (strikeElement.textContent || '').replace(/[\u200B\u2060\s\u00A0]/g, '');
        if (text !== '') return false;
        // Allow <br> only; any other element means it's not empty
        for (const child of strikeElement.childNodes) {
            if (child.nodeType === Node.ELEMENT_NODE && child.tagName !== 'BR') {
                return false;
            }
        }
        return true;
    }

    function cleanupEmptyStrikeAtSelection() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
        const range = selection.getRangeAt(0);
        const container = range.commonAncestorContainer;
        const strikeElement = getOutermostStrikeElement(container);
        if (!strikeElement || !isEmptyInlineStrike(strikeElement)) return false;

        const parent = strikeElement.parentNode;
        if (!parent) return false;
        const hasBr = !!strikeElement.querySelector('br');
        const replacement = hasBr ? document.createElement('br') : document.createTextNode('');
        parent.replaceChild(replacement, strikeElement);

        const newRange = document.createRange();
        if (replacement.nodeType === Node.TEXT_NODE) {
            newRange.setStart(replacement, Math.min(1, replacement.textContent.length));
        } else {
            newRange.setStartAfter(replacement);
        }
        newRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(newRange);
        return true;
    }

    function cleanupEmptyStrikes() {
        const selection = window.getSelection();
        let activeRange = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
        let removed = false;

        const strikes = Array.from(editor.querySelectorAll('del, s, strike'));
        strikes.forEach(strikeElement => {
            if (!isEmptyInlineStrike(strikeElement)) return;
            const parent = strikeElement.parentNode;
            if (!parent) return;

            const hasBr = !!strikeElement.querySelector('br');
            const replacement = hasBr ? document.createElement('br') : document.createTextNode('');
            const shouldRestore = activeRange && strikeElement.contains(activeRange.startContainer);

            parent.replaceChild(replacement, strikeElement);
            removed = true;

            if (shouldRestore && selection) {
                const newRange = document.createRange();
                if (replacement.nodeType === Node.TEXT_NODE) {
                    newRange.setStart(replacement, Math.min(1, replacement.textContent.length));
                } else {
                    newRange.setStartAfter(replacement);
                }
                newRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(newRange);
                activeRange = newRange;
            }
        });

        return removed;
    }

    function getStrikeSiblingAtCaret(range) {
        if (!range) return null;
        const container = range.commonAncestorContainer;
        if (container && container.nodeType === Node.ELEMENT_NODE) {
            const offset = range.startOffset;
            if (offset > 0 && offset <= container.childNodes.length) {
                const prevNode = container.childNodes[offset - 1];
                if (prevNode && prevNode.tagName && ['DEL', 'S', 'STRIKE'].includes(prevNode.tagName)) {
                    return prevNode;
                }
            }
        }
        return null;
    }

    function unwrapStrikeAtSelection() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return false;
        const range = selection.getRangeAt(0);
        const container = range.commonAncestorContainer;
        let strikeElement = getOutermostStrikeElement(container);
        if (!strikeElement) {
            strikeElement = getStrikeSiblingAtCaret(range);
        }
        if (!strikeElement) return false;

        const parent = strikeElement.parentNode;
        if (!parent) return false;

        const fragment = document.createDocumentFragment();
        while (strikeElement.firstChild) {
            fragment.appendChild(strikeElement.firstChild);
        }
        parent.replaceChild(fragment, strikeElement);

        // Move caret to the end of the unwrapped content
        const newRange = document.createRange();
        const lastNode = parent.childNodes[parent.childNodes.length - 1];
        if (lastNode && lastNode.nodeType === Node.TEXT_NODE) {
            newRange.setStart(lastNode, lastNode.textContent.length);
        } else if (lastNode) {
            newRange.setStartAfter(lastNode);
        } else {
            newRange.setStart(parent, parent.childNodes.length);
        }
        newRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(newRange);
        return true;
    }

    function insertPlainTextAtSelection(text) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return false;
        const range = selection.getRangeAt(0);

        cleanupEmptyStrikeAtSelection();
        cleanupEmptyStrikes();
        unwrapStrikeAtSelection();

        // Replace a trailing browser placeholder, keeping authored line breaks.
        if (range.startContainer && range.startContainer.nodeType === Node.ELEMENT_NODE) {
            const container = range.startContainer;
            const offset = range.startOffset;
            const child = container.childNodes[offset];
            if (child?.nodeName === 'BR' && child === container.lastChild && !child.hasAttributes() &&
                /^(P|DIV|H[1-6]|LI|TD|TH|BLOCKQUOTE)$/.test(container.nodeName)) {
                child.remove();
            }
        }

        if (!range.collapsed) {
            range.deleteContents();
        }

        const textNode = document.createTextNode(text);
        range.insertNode(textNode);

        placeCollapsedCaret(selection, textNode, textNode.textContent.length);
        return true;
    }

    function normalizeLineBreakMode(value) {
        return value === 'soft' ? 'soft' : 'hard';
    }

    function createLineBreakNode(lineBreakMode) {
        const br = document.createElement('br');
        if (normalizeLineBreakMode(lineBreakMode) === 'soft') {
            br.setAttribute(SOFT_LINE_BREAK_ATTRIBUTE, 'true');
        }
        return br;
    }

    function insertPlainTextWithLineBreaksAtSelection(text, options = {}) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return false;
        const range = selection.getRangeAt(0);
        const lineBreakMode = normalizeLineBreakMode(options.lineBreakMode);

        cleanupEmptyStrikeAtSelection();
        cleanupEmptyStrikes();
        unwrapStrikeAtSelection();

        if (!range.collapsed) {
            range.deleteContents();
        }

        const normalized = String(text || '').replace(/\r\n?/g, '\n');
        const lines = normalized.split('\n');
        const fragment = document.createDocumentFragment();

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.length > 0) {
                fragment.appendChild(document.createTextNode(line));
            }
            if (i < lines.length - 1) {
                fragment.appendChild(createLineBreakNode(lineBreakMode));
            }
        }

        const caretMarker = document.createTextNode('');
        fragment.appendChild(caretMarker);
        range.insertNode(fragment);

        placeCollapsedCaretAfter(selection, caretMarker);
        caretMarker.remove();
        return true;
    }

    function shouldFlagStrikeCleanupForDelete(range) {
        if (!range) return false;
        const container = range.commonAncestorContainer;
        if (getOutermostStrikeElement(container)) return true;
        if (getStrikeSiblingAtCaret(range)) return true;
        if (range.intersectsNode) {
            const strikes = editor.querySelectorAll('del, s, strike');
            for (const strike of strikes) {
                try {
                    if (range.intersectsNode(strike)) {
                        return true;
                    }
                } catch (e) {
                    // ignore
                }
            }
        }
        return false;
    }

    function clearStrikeThroughState() {
        try {
            if (document.queryCommandState && document.queryCommandState('strikeThrough')) {
                execEditorCommand('strikeThrough', null);
            }
        } catch (e) {
            // ignore
        }
    }

    // 引用ブロックの末尾にカーソルがあるかチェック
    function isAtBlockquoteEnd() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return false;

        const range = selection.getRangeAt(0);
        if (!range.collapsed) return false;

        const container = range.commonAncestorContainer;
        const blockquote = domUtils.getParentElement(container, 'BLOCKQUOTE');
        if (!blockquote) return false;

        const isEditorChrome = node => {
            const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
            return !!element?.closest('[data-exclude-from-markdown="true"], [aria-hidden="true"], .code-block-toolbar');
        };
        const lastText = domUtils.getTextNodes(blockquote).filter(node =>
            !isEditorChrome(node) && /[^\u200B\u2060\uFEFF\s]/u.test(node.textContent || '')
        ).pop();
        const atoms = Array.from(blockquote.querySelectorAll(
            'img, hr, table, pre, input, [data-mdw-math], [data-mdw-footnote-ref]'
        )).filter(node => !isEditorChrome(node));

        // Element offsets count children, not characters. Compare actual DOM
        // boundaries so a caret after a formula or formatting wrapper cannot
        // skip the rest of the quote. Atomic content counts even without text.
        try {
            const end = document.createRange();
            if (lastText) {
                const offset = (lastText.textContent || '').replace(/[\u200B\u2060\uFEFF\s]+$/u, '').length;
                end.setStart(lastText, offset);
                end.collapse(true);
                if (range.compareBoundaryPoints(Range.START_TO_START, end) < 0) return false;
            }
            const lastAtom = atoms.pop();
            if (lastAtom) {
                end.setStartAfter(lastAtom);
                end.collapse(true);
                if (range.compareBoundaryPoints(Range.START_TO_START, end) < 0) return false;
            }
            // Keep intentional empty quote lines reachable. A lone trailing BR
            // is a browser placeholder; a BR before another BR starts a real
            // empty line, as does an empty paragraph after the current one.
            for (const line of blockquote.querySelectorAll('p, br')) {
                if (isEditorChrome(line)) continue;
                if (line.tagName === 'BR') {
                    if (line.nextElementSibling?.tagName !== 'BR') continue;
                    end.setStartAfter(line);
                } else {
                    if (/[^\u200B\u2060\uFEFF\s]/u.test(line.textContent || '') ||
                        line.querySelector('img, hr, table, pre, input, code, [data-mdw-math], [data-mdw-footnote-ref]')) continue;
                    end.setStart(line, 0);
                }
                end.collapse(true);
                if (range.compareBoundaryPoints(Range.START_TO_START, end) < 0) return false;
            }
            return true;
        } catch (_error) {
            return false;
        }
    }

    function shouldExitBlockquoteDownByVisualPosition() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return false;

        const range = selection.getRangeAt(0);
        if (!range.collapsed) return false;

        const container = range.commonAncestorContainer;
        const blockquote = domUtils.getParentElement(container, 'BLOCKQUOTE');
        if (!blockquote) return false;

        if (!isCaretOnBlockEdgeLine(range, blockquote, 'bottom')) {
            return false;
        }

        const rect = cursorManager._getVisualCaretRectForRange?.(range) ||
            cursorManager._getCaretRect?.(range) ||
            (() => {
                const rects = range.getClientRects ? range.getClientRects() : null;
                return rects && rects.length > 0 ? rects[0] : range.getBoundingClientRect();
            })();
        if (!rect || (!rect.height && !rect.top && !rect.bottom)) return true;

        const probeX = rect.left + Math.min(10, Math.max(2, (rect.width || 0) * 0.1));
        const probeY = rect.bottom + Math.max(4, Math.min(20, rect.height || 16));
        const nextRange = getCaretRangeFromPoint(probeX, probeY);
        if (nextRange) {
            const node = nextRange.startContainer;
            if (node && (node === blockquote || blockquote.contains(node))) {
                const nextRect = cursorManager._getVisualCaretRectForRange?.(nextRange) ||
                    cursorManager._getCaretRect?.(nextRange) ||
                    nextRange.getBoundingClientRect?.();
                // Chromium clamps points below the last block back onto the last line.
                // Stay in the quote only when the hit is genuinely on a lower visual line.
                if (nextRect && (nextRect.top || 0) > rect.bottom - 2) {
                    return false;
                }
            }
        }

        return true;
    }

    // 引用ブロックから抜ける（下に移動）
    function exitBlockquoteAfter(options = {}) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return false;

        const range = selection.getRangeAt(0);
        const container = range.commonAncestorContainer;
        const blockquote = domUtils.getParentElement(container, 'BLOCKQUOTE');
        if (!blockquote) return false;

        const preferTopLevelGap = options && options.preferTopLevelGap === true;
        if (preferTopLevelGap) {
            let sibling = blockquote.nextSibling;
            let firstGapTextNode = null;
            let firstNavigableElement = null;
            while (sibling) {
                if (sibling.nodeType === Node.TEXT_NODE) {
                    const raw = sibling.textContent || '';
                    const cleaned = raw.replace(/[\u200B\u2060\uFEFF\u00A0]/g, '');
                    if (cleaned.trim() === '') {
                        // Treat whitespace text nodes as an intentional visual gap only when
                        // they contain two or more line breaks. A single '\n' commonly comes
                        // from HTML formatting between block elements and should not create
                        // an extra empty paragraph during cursor navigation.
                        if (!firstGapTextNode && /(?:\r?\n\s*){2,}/.test(raw)) {
                            firstGapTextNode = sibling;
                        }
                        sibling = sibling.nextSibling;
                        continue;
                    }
                    break;
                }
                if (sibling.nodeType === Node.ELEMENT_NODE && isNavigationExcludedElement(sibling)) {
                    sibling = sibling.nextSibling;
                    continue;
                }
                if (sibling.nodeType === Node.ELEMENT_NODE) {
                    firstNavigableElement = sibling;
                }
                break;
            }

            if (firstGapTextNode && !(firstNavigableElement && isEffectivelyEmptyBlock(firstNavigableElement))) {
                const parent = blockquote.parentElement;
                if (parent) {
                    const gapParagraph = document.createElement('p');
                    gapParagraph.appendChild(document.createElement('br'));

                    if (firstNavigableElement && firstNavigableElement.parentElement === parent) {
                        parent.insertBefore(gapParagraph, firstNavigableElement);
                    } else if (blockquote.nextSibling) {
                        parent.insertBefore(gapParagraph, blockquote.nextSibling);
                    } else {
                        parent.appendChild(gapParagraph);
                    }

                    if (firstGapTextNode.parentNode === parent) {
                        firstGapTextNode.remove();
                    }

                    placeCollapsedCaret(selection, gapParagraph, 0);
                    return true;
                }
            }
        }

        // 引用ブロックの次の要素を確認
        let nextElement = getNextElementSibling(blockquote);

        // 次の要素がない場合は新しい段落を作成
        if (!nextElement) {
            const p = document.createElement('p');
            const br = document.createElement('br');
            p.appendChild(br);
            blockquote.parentElement.insertBefore(p, blockquote.nextSibling);
            nextElement = p;
        }

        if (nextElement.tagName === 'HR') {
            const hrRange = document.createRange();
            hrRange.selectNode(nextElement);
            selection.removeAllRanges();
            selection.addRange(hrRange);
            return true;
        }
        if (nextElement.tagName === 'PRE' &&
            enterCodeBlockFromAbove(nextElement, selection, options.direction === 'down' ? 'down' : 'right')) {
            return true;
        }
        if (cursorManager.placeCursorAtLeadingImageLine(nextElement, selection)) {
            return true;
        }

        // カーソルを次の要素の先頭に移動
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

    // Empty callouts share code-block removal and its caret fallback.
    function deleteCodeBlock(block, selection) {
        const parent = block.parentElement;
        if (!parent) return;

        const nextElement = getNextElementSibling(block);
        const prevElement = getPreviousElementSibling(block);
        const targetElement = nextElement || prevElement;
        const useNext = !!nextElement;

        block.remove();

        let focusTarget = targetElement;
        if (!focusTarget) {
            const newP = document.createElement('p');
            newP.appendChild(document.createElement('br'));
            parent.appendChild(newP);
            focusTarget = newP;
        }
        if (focusTarget.matches('[data-mdw-callout="true"]') || focusTarget.querySelector('[data-mdw-callout="true"]')) {
            focusTarget = cursorManager._getCalloutBoundaryBlock(focusTarget, useNext ? 'down' : 'up');
        }
        if (focusTarget.tagName === 'PRE') focusTarget = focusTarget.querySelector('code') || focusTarget;

        const newRange = document.createRange();
        if (useNext) {
            const firstNode = domUtils.getFirstTextNode(focusTarget);
            if (firstNode) {
                newRange.setStart(firstNode, 0);
            } else {
                newRange.setStart(focusTarget, 0);
            }
        } else {
            const lastNode = domUtils.getLastTextNode(focusTarget);
            if (lastNode) {
                newRange.setStart(lastNode, lastNode.textContent.length);
            } else {
                newRange.setStart(focusTarget, focusTarget.childNodes.length);
            }
        }
        newRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(newRange);
    }

    // Native block merging can move the following line into the math preview,
    // whose contents are excluded from Markdown. Keep that boundary explicit.
    function handleBackspaceAfterMathBlock(selection, range) {
        if (!selection || !range || !range.collapsed || !editor.contains(range.startContainer)) return false;
        const block = getClosestBlockElement(range.startContainer);
        if (!block || !/^(P|DIV|H[1-6])$/.test(block.tagName)) return false;
        if (/^H[1-6]$/.test(block.tagName) && isEffectivelyEmptyBlock(block)) return false;
        const pre = block.previousElementSibling;
        const code = pre?.tagName === 'PRE' ? pre.querySelector('code.language-math') : null;
        if (!code || !isAtBlockStartForRange(range, block)) return false;

        const tex = cursorManager.getCodeBlockText(code).replace(/[\u200B\u2060\uFEFF]/g, '');
        if (tex.trim() === '') {
            stateManager.saveState();
            pre.remove();
            // Removing the preceding sibling leaves the caret and all inline
            // formatting in the current line intact. No native input follows.
            notifyChange();
            stateManager.saveStateDebounced();
        } else {
            codeBlockManager._editMathSource(pre);
        }
        return true;
    }

    // Native block merging at the start of the line below front matter would
    // pull body text into YAML/TOML (or into hidden collapsed code).
    function handleBackspaceAfterFrontMatter(selection, range) {
        if (!selection || !range || !range.collapsed || !editor.contains(range.startContainer)) return false;
        const block = getClosestBlockElement(range.startContainer);
        if (!block || block.parentElement !== editor || !/^(P|DIV|H[1-6])$/.test(block.tagName)) return false;
        if (/^H[1-6]$/.test(block.tagName) && isEffectivelyEmptyBlock(block)) return false;
        const prev = block.previousElementSibling;
        const isFrontMatterPrev = !!(
            prev &&
            prev.tagName === 'PRE' &&
            (prev.hasAttribute('data-mdw-front-matter') || prev.getAttribute('data-mdw-opaque-kind') === 'front-matter')
        );
        if (!isFrontMatterPrev || !isAtBlockStartForRange(range, block)) return false;

        if (prev.hasAttribute('data-mdw-opaque-source')) {
            opaqueSourceManager.selectBlock(prev);
            return true;
        }
        if (typeof isEmptyFrontMatterBlock === 'function' && isEmptyFrontMatterBlock(prev)) {
            stateManager.saveState();
            prev.remove();
            notifyChange();
            stateManager.saveStateDebounced();
            return true;
        }
        if (prev.getAttribute('data-front-matter-collapsed') === 'true') {
            focusFrontMatterToggle(prev);
            return true;
        }
        const code = prev.querySelector('code');
        if (code) {
            const text = cursorManager.getCodeBlockText(code);
            const endOffset = text.endsWith('\n') ? text.length - 1 : text.length;
            if (!cursorManager.setCodeBlockCursorOffset(code, selection, Math.max(0, endOffset))) {
                placeCaretAtCodeBlockStart(code, selection);
            }
            return true;
        }
        focusFrontMatterToggle(prev);
        return true;
    }

    // Remove the list marker while keeping existing blocks and image nodes.
    // Inline content becomes a paragraph; paragraphs and child lists keep their
    // order without being nested inside another paragraph.
    function unwrapListItemContent(listItem) {
        const content = document.createDocumentFragment();
        let paragraph = null;
        for (const child of Array.from(listItem.childNodes)) {
            const isBlock = child.nodeType === Node.ELEMENT_NODE &&
                (domUtils.isBlockElement(child) || ['UL', 'OL', 'TABLE', 'HR'].includes(child.tagName));
            if (isBlock) {
                content.appendChild(child);
                paragraph = null;
            } else {
                if (!paragraph) {
                    paragraph = document.createElement('p');
                    content.appendChild(paragraph);
                }
                paragraph.appendChild(child);
            }
        }
        if (content.childNodes.length > 1) {
            Array.from(content.childNodes).forEach(block => {
                if (block.tagName === 'P' && Array.from(block.childNodes).every(child =>
                    child.nodeType === Node.TEXT_NODE && isIgnorableEditorTextValue(child.textContent))) {
                    block.remove();
                }
            });
        }
        if (!content.firstChild) {
            content.appendChild(document.createElement('p'));
        }
        if (content.childNodes.length === 1 && content.firstChild.tagName === 'P' &&
            isEffectivelyEmptyBlock(content.firstChild)) {
            content.firstChild.innerHTML = '<br>';
        }
        return { content, firstBlock: content.firstChild, lastBlock: content.lastChild };
    }

    // Backspace処理

    let performAuxiliaryHistoryCommand = () => false;
    let dismissLinkPopoverForHistoryRestore = () => {};

    function resetCompositionState() {
        isComposing = false;
        activeCompositionElement = null;
        lastCompositionEndTs = 0;
        compositionUpdateGate.reset();
        pendingHistoryCommandsAfterComposition.length = 0;
    }

    function clearStaleActiveCompositionElement() {
        if (!activeCompositionElement) return;
        const active = document.activeElement;
        const detached = activeCompositionElement.isConnected === false;
        const focusMovedAway = !!(
            active &&
            active !== document.body &&
            active !== activeCompositionElement &&
            !activeCompositionElement.contains?.(active)
        );
        if (detached || focusMovedAway) {
            activeCompositionElement = null;
        }
    }

    function getHistoryDirectionFromKeyboardEvent(e) {
        if (!e || e.altKey) return null;
        const key = String(e.key || '').toLowerCase();
        if ((e.metaKey || e.ctrlKey) && key === 'z') {
            return e.shiftKey ? 'redo' : 'undo';
        }
        if (!isMac && e.ctrlKey && !e.metaKey && !e.shiftKey && key === 'y') {
            return 'redo';
        }
        return null;
    }

    function isHistoryCommandBlockedByComposition() {
        clearStaleActiveCompositionElement();
        return !!(
            isComposing ||
            activeCompositionElement ||
            compositionUpdateGate.composing ||
            compositionUpdateGate.finalizing
        );
    }

    function restoreUnresolvedImagesAfterHistoryRestore(root = editor) {
        if (!root || !root.querySelectorAll) return;
        root.querySelectorAll('img').forEach((image) => {
            if (image.closest('[data-mdw-opaque-source]')) return;
            const markdownPath = (image.getAttribute('data-md-path') || '').trim();
            if (!markdownPath) return;
            const currentSrc = (image.getAttribute('src') || '').trim();
            const hasPendingResolveId = image.hasAttribute('data-image-resolve-id');
            if (
                !currentSrc ||
                hasPendingResolveId ||
                classifyImageSourceForEditor(currentSrc).kind === 'resolve-local'
            ) {
                applyImageSourcePolicy(image, markdownPath, { markdownPath });
            }
        });
    }

    let pendingHistoryFrontMatterCollapsed = null;

    function syncUiAfterHistoryRestore() {
        mathManager.dismissEditor();
        dismissLinkPopoverForHistoryRestore();
        hideImageResizeOverlay();
        hideSlashCommandMenu();
        insertCommandMenu.close();
        footnoteManager.cancelPendingDelete();
        footnoteManager.refresh();
        inlineTocManager.refresh();
        calloutManager.refresh();
        tocManager.cancelScrollAnimation();
        // A snapshot can carry a table cell selection, and the selected cells
        // it refers to are gone. Without this the next Backspace or paste
        // would act on cells the user no longer sees as selected.
        tableManager.clearCellSelection();
        tableManager.clearStructureSelection();
        normalizeCheckboxListItems();
        domUtils.ensureInlineCodeSpaces();
        domUtils.cleanupGhostStyles();
        tableManager.ensureInsertLines();
        tableManager.wrapTables();
        restoreUnresolvedImagesAfterHistoryRestore();
        applyImageRenderSizes();
        updateListItemClasses();
        tocManager.update();
        codeBlockManager.highlightCodeBlocks();
        if (pendingHistoryFrontMatterCollapsed !== null) {
            const restoredFrontMatter = editor.querySelector('pre[data-mdw-front-matter]');
            if (restoredFrontMatter) {
                codeBlockManager.setFrontMatterCollapsed(restoredFrontMatter, pendingHistoryFrontMatterCollapsed);
            }
            pendingHistoryFrontMatterCollapsed = null;
        }
        codeBlockManager.revealSelectionSource(window.getSelection());
        searchManager.refreshHighlights();
        scheduleEditorOverflowStateUpdate();
        notifyChangeDelayed();
    }

    function performEditorHistoryCommand(direction) {
        if (performAuxiliaryHistoryCommand(direction)) {
            return true;
        }
        // Structural deletion can queue a caret move until the next frame.
        // Finish it before history replaces those nodes and saves a new anchor.
        flushPendingCaretPlacement();
        stopManualPointerSelection();
        typingUndoGroup.break();
        const hadPendingViewportAnchor = Number.isFinite(historyCaretViewportOffsetPending);
        if (!hadPendingViewportAnchor) {
            captureHistoryCaretViewportOffset();
        }
        let performed = false;
        const currentFrontMatter = editor.querySelector('pre[data-mdw-front-matter]');
        pendingHistoryFrontMatterCollapsed = currentFrontMatter
            ? currentFrontMatter.getAttribute('data-front-matter-collapsed') === 'true'
            : null;
        if (direction === 'undo') {
            performed = stateManager.performUndo(
                syncUiAfterHistoryRestore,
                revealCaretAfterHistoryRestore
            );
        } else if (direction === 'redo') {
            performed = stateManager.performRedo(
                syncUiAfterHistoryRestore,
                revealCaretAfterHistoryRestore
            );
        }
        pendingHistoryFrontMatterCollapsed = null;
        if (!performed && !hadPendingViewportAnchor) {
            historyCaretViewportOffsetPending = null;
        }
        return performed;
    }

    function handleUndoRedoKeydown(e) {
        const direction = getHistoryDirectionFromKeyboardEvent(e);
        if (!direction) return false;

        e.preventDefault();
        // The contributed VS Code command is the only executor. Keeping the DOM
        // handler prevention-only avoids both Chromium's native contenteditable
        // history and a second ManulDown history step for the same key press.
        return true;
    }

    function handleWorkspaceLinkShortcutKeydown(e) {
        if (e.isComposing || isComposing || e.altKey || e.shiftKey) {
            return false;
        }
        const primaryModifier = isMac
            ? e.metaKey && !e.ctrlKey
            : e.ctrlKey && !e.metaKey;
        if (!primaryModifier || String(e.key || '').toLowerCase() !== 'k') {
            return false;
        }
        // The contributed VS Code command opens the native picker. Suppress only
        // Chromium's contenteditable behavior here so the command runs once.
        e.preventDefault();
        return true;
    }

    function handleInsertMenuShortcutKeydown(e) {
        if (isImeInteractionKeydown(e) || compositionUpdateGate.composing ||
            compositionUpdateGate.finalizing || !isInsertMenuShortcut(e, isMac)) return false;
        // Run in document capture so native input is suppressed even when focus
        // is in the menu's search field or a child stops bubbling. Keep forwarding
        // to VS Code, which executes the contributed command exactly once.
        e.preventDefault();
        return true;
    }

    function handleOpenLinkShortcutKeydown(e) {
        if (isImeInteractionKeydown(e) || compositionUpdateGate.composing ||
            compositionUpdateGate.finalizing || e.altKey || e.shiftKey) {
            return false;
        }
        const primaryModifier = isMac
            ? e.metaKey && !e.ctrlKey
            : e.ctrlKey && !e.metaKey;
        if (!primaryModifier || e.key !== 'Enter') {
            return false;
        }
        // VS Code executes the command once; suppress native Enter handling.
        e.preventDefault();
        return true;
    }

    function isMarkdownCopyEditorFocused() {
        const activeElement = document.activeElement;
        return document.hasFocus() && !!activeElement && editor.contains(activeElement) &&
            !activeElement.closest('input, textarea, select, button, [contenteditable="false"], [data-exclude-from-markdown="true"]');
    }

    function syncMarkdownCopyFocus(focused = isMarkdownCopyEditorFocused(), force = false) {
        if (!force && markdownCopyEditorFocused === focused) return;
        markdownCopyEditorFocused = focused;
        vscode.postMessage({ type: 'markdownCopyFocus', focused });
    }

    function selectAllEditorContent() {
        if (!editor) return false;
        const selection = window.getSelection();
        if (!selection) return false;
        tableManager.clearCellSelection?.();
        tableManager.clearStructureSelection?.();
        hideImageResizeOverlaySafely();
        focusEditorWithoutScroll();
        const childNodes = Array.from(editor.childNodes || []);
        let firstIndex = -1;
        let lastIndex = -1;
        for (let i = 0; i < childNodes.length; i++) {
            const node = childNodes[i];
            if (node.nodeType === Node.ELEMENT_NODE && node.classList?.contains('md-table-insert-line')) {
                continue;
            }
            if (firstIndex === -1) firstIndex = i;
            lastIndex = i;
        }
        if (firstIndex === -1) return false;
        const range = document.createRange();
        range.setStart(editor, firstIndex);
        range.setEnd(editor, lastIndex + 1);
        selection.removeAllRanges();
        selection.addRange(range);
        tableManager.updateWholeTableSelection?.();
        blockObjectSelection?.update?.();
        return true;
    }

    function handleSelectAllShortcutKeydown(e) {
        if (isUpdating || editorLoadFailed || !e || e.defaultPrevented) return false;
        if (isImeInteractionKeydown(e) || e.isComposing || isComposing || compositionUpdateGate.composing) {
            return false;
        }
        const primaryModifier = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
        if (!primaryModifier || e.altKey || e.shiftKey || String(e.key || '').toLowerCase() !== 'a') {
            return false;
        }
        const targetElement = e.target && e.target.nodeType === Node.ELEMENT_NODE
            ? e.target
            : e.target?.parentElement;
        if (targetElement?.closest?.('input:not([type="checkbox"]), textarea, select, [role="dialog"], dialog, #toc-container, .search-bar, .link-popover')) {
            return false;
        }
        const activeElement = document.activeElement;
        if (activeElement && activeElement !== document.body) {
            if (!editor.contains(activeElement)) return false;
            if (activeElement.closest?.('input:not([type="checkbox"]), textarea, select, button')) {
                if (!activeElement.closest?.('.code-block-toolbar button')) {
                    return false;
                }
            }
        } else if (
            (targetElement && targetElement !== document.body && targetElement !== document.documentElement && !editor.contains(targetElement)) ||
            document.querySelector('[role="dialog"]:not([hidden]), dialog[open]')
        ) {
            return false;
        }
        if (!selectAllEditorContent()) return false;
        e.preventDefault();
        e.stopPropagation();
        return true;
    }

    function handleMarkdownCopyShortcutKeydown(e) {
        const primaryModifier = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
        if (!primaryModifier || !e.shiftKey || e.altKey || String(e.key || '').toLowerCase() !== 'c' ||
            !isMarkdownCopyEditorFocused()) return false;
        // VS Code executes the contributed command once. Keep forwarding the
        // event to its dispatcher, including when no text is selected.
        e.preventDefault();
        return true;
    }

    function handleFormatShortcutKeydown(e) {
        if (e.isComposing || isComposing) {
            return false;
        }

        if (e.metaKey && !e.ctrlKey && !e.altKey && e.shiftKey && e.key.toLowerCase() === 'x') {
            e.preventDefault();
            e.stopPropagation();
            toolbarManager.executeCommand('strikethrough');
            return true;
        }

        if (!isMac && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey &&
            (e.code === 'Digit5' || e.key === '5' || e.key === '%')) {
            e.preventDefault();
            e.stopPropagation();
            toolbarManager.executeCommand('strikethrough');
            return true;
        }

        if ((isMac ? e.metaKey && !e.ctrlKey : (e.metaKey || e.ctrlKey)) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
            e.preventDefault();
            e.stopPropagation();
            toolbarManager.executeCommand('bold');
            return true;
        }

        if ((isMac ? e.metaKey && !e.ctrlKey : (e.metaKey || e.ctrlKey)) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'i') {
            e.preventDefault();
            e.stopPropagation();
            toolbarManager.executeCommand('italic');
            return true;
        }

        return false;
    }





    function handleTabKeydown(e, context) {
        const { listItem, container, range } = context;
        // Tab/Shift+Tab でリストのインデント/アウトデント
        // Ignore Tab key during IME composition (e.g., Japanese input conversion)
        if (e.key !== 'Tab' || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) {
            return false;
        }

        if (tableManager.handleTabKeydown(e)) {
            return true;
        }

        const targetListItems = getTabOperationTargetListItems(range, listItem);

        if (targetListItems.length > 0) {
            e.preventDefault();
            e.stopPropagation();

            // Save state before indent/outdent operation
            stateManager.saveState();

            const shouldPreserveRangeSelection = !!(range && !range.collapsed);
            const selectionRestoreTargets = shouldPreserveRangeSelection
                ? targetListItems.slice()
                : null;
            const textNode = container.nodeType === 3 ? container : container.firstChild;
            const offset = range.startOffset;
            const operationTargets = e.shiftKey
                ? targetListItems.slice().reverse()
                : targetListItems;
            operationTargets.forEach((targetListItem) => {
                if (!targetListItem || !targetListItem.isConnected) return;
                if (e.shiftKey) {
                    listManager.outdentListItem(targetListItem, textNode, offset);
                } else {
                    listManager.indentListItem(targetListItem, textNode, offset);
                }
            });

            // Ensure editor maintains focus after Tab operation.
            // When a range was selected, restore the list-block selection.
            if (selectionRestoreTargets && selectionRestoreTargets.length > 0) {
                deferCaretPlacement(() => {
                    editor.focus();
                    restoreRangeSelectionAroundListItems(selectionRestoreTargets);
                });
            } else {
                deferCaretPlacement(() => {
                    editor.focus();
                });
            }

            notifyChange();
            return true;
        }

        // Not in a list, but still prevent default Tab behavior
        // and ensure editor keeps focus
        e.preventDefault();
        editor.focus();
        return false;
    }

    // 水平線を削除して前後の要素にカーソルを移動
    function deleteSelectedHR(hr, direction) {
        const selection = window.getSelection();
        const newRange = document.createRange();
        let targetElement = direction === 'backward' ? hr.previousElementSibling : hr.nextElementSibling;
        let rangePlaced = false;

        const placeCaretInElement = (element, atEnd) => {
            if (!element) return false;
            if (element.matches('[data-mdw-callout="true"]') || element.querySelector('[data-mdw-callout="true"]')) {
                element = cursorManager._getCalloutBoundaryBlock(element, atEnd ? 'up' : 'down');
                if (element.tagName === 'PRE') element = element.querySelector('code') || element;
            }
            const textNode = atEnd ? domUtils.getLastTextNode(element) : domUtils.getFirstTextNode(element);
            if (textNode) {
                const offset = atEnd ? textNode.textContent.length : 0;
                newRange.setStart(textNode, offset);
                newRange.collapse(true);
                return true;
            }
            const offset = atEnd ? element.childNodes.length : 0;
            newRange.setStart(element, offset);
            newRange.collapse(true);
            return true;
        };

        // 連続するHRはスキップして、実際にカーソルを置ける要素を探す
        while (targetElement && targetElement.tagName === 'HR') {
            targetElement = direction === 'backward' ? targetElement.previousElementSibling : targetElement.nextElementSibling;
        }

        // 削除する前に移動先を確保
        if (targetElement) {
            rangePlaced = placeCaretInElement(targetElement, direction === 'backward');
        }

        if (!rangePlaced) {
            // 前後に要素がない場合、新しい段落を作成
            const newParagraph = document.createElement('p');
            const br = document.createElement('br');
            newParagraph.appendChild(br);
            if (direction === 'backward') {
                hr.before(newParagraph);
            } else {
                hr.after(newParagraph);
            }
            newRange.setStart(newParagraph, 0);
            newRange.collapse(true);
        }

        // HRを削除
        hr.remove();

        // カーソルを設定
        selection.removeAllRanges();
        selection.addRange(newRange);
    }

    function handleInlineCodeDelete(selection, range, direction) {
        if (!selection || !range?.collapsed) return false;
        const container = range.startContainer;
        const offset = range.startOffset;
        const insideCode = domUtils.getParentElement(container, 'CODE');
        let code = insideCode;
        let outsideAnchor = null;
        const isCaretText = node => node?.nodeType === Node.TEXT_NODE &&
            domUtils.getTextWithoutCaretAnchors(node) === '';
        const resolveSibling = node => {
            if (!node || node.nodeType !== Node.ELEMENT_NODE || domUtils.isBlockElement(node)) return null;
            return direction === 'backward' ? cursorManager._getTrailingInlineCodeElement(node)
                : cursorManager._getLeadingInlineCodeElement(node);
        };
        if (!code && container.nodeType === Node.TEXT_NODE) {
            const text = container.textContent || '';
            const anchorOffset = domUtils.getCaretAnchorOffset(container);
            const prefix = text.slice(0, offset);
            const suffix = text.slice(offset);
            const atBoundary = direction === 'backward'
                ? prefix.length === 0 || (anchorOffset === 0 && prefix === text[0])
                : suffix.length === 0 || (anchorOffset === offset && suffix === text[offset]);
            if (!atBoundary) return false;
            let sibling = direction === 'backward' ? container.previousSibling : container.nextSibling;
            while (isCaretText(sibling)) {
                sibling = direction === 'backward' ? sibling.previousSibling : sibling.nextSibling;
            }
            code = resolveSibling(sibling);
            if (direction === 'backward' && (isCaretText(container) || anchorOffset >= 0)) outsideAnchor = container;
        } else if (!code && container.nodeType === Node.ELEMENT_NODE) {
            let candidate = container.childNodes[direction === 'backward' ? offset - 1 : offset];
            while (isCaretText(candidate)) {
                if (direction === 'backward') outsideAnchor = candidate;
                candidate = direction === 'backward' ? candidate.previousSibling : candidate.nextSibling;
            }
            code = resolveSibling(candidate);
        }
        if (!code || domUtils.getParentElement(code, 'PRE')) return false;

        const markers = Array.from(code.childNodes).filter(node =>
            node.nodeType === Node.ELEMENT_NODE &&
            node.getAttribute('data-inline-code-left-caret-anchor') === 'true');
        const textNodes = domUtils.getTextNodes(code);
        const atInsideStart = insideCode && (container === code
            ? offset <= (markers.length ? 1 : 0)
            : container === textNodes[0] && offset === 0);
        const isEmpty = domUtils.getTextWithoutCaretAnchors(code) === '';
        if (!isEmpty && !(direction === 'backward' && (outsideAnchor || (markers.length && atInsideStart))) &&
            !(direction === 'forward' && !insideCode && markers.length)) return false;

        stateManager.saveState();
        cursorManager.clearInlineCodeBoundaryState();
        if (isEmpty) {
            const caretText = document.createTextNode('');
            code.replaceWith(caretText);
            placeCollapsedCaret(selection, caretText, 0);
        } else {
            markers.forEach(marker => marker.remove());
            if (direction === 'backward') {
                const target = outsideAnchor ? textNodes[textNodes.length - 1] : textNodes[0];
                if (outsideAnchor) {
                    if (isCaretText(outsideAnchor)) outsideAnchor.remove();
                    else {
                        outsideAnchor.deleteData(domUtils.getCaretAnchorOffset(outsideAnchor), 1);
                        delete outsideAnchor.mdwCaretAnchor;
                    }
                }
                placeCollapsedCaret(selection, target, outsideAnchor ? target.textContent.length : 0);
            }
            document.execCommand(direction === 'backward' ? 'delete' : 'forwardDelete', false, null);
        }
        notifyChangeImmediate();
        return true;
    }

    function handleFrontMatterRangeDelete(selection, range, options = {}) {
        if (!selection || !range || range.collapsed || typeof getFrontMatterRangeDeletePlan !== 'function') {
            return false;
        }
        const plan = getFrontMatterRangeDeletePlan(editor, range);
        if (!plan) return false;

        if (options.saveState !== false) {
            typingUndoGroup.break();
            stateManager.saveState();
        }
        pendingDeleteListItem = null;
        pendingStrikeCleanup = false;

        if (plan.mode === 'whole-block') {
            deleteCodeBlock(plan.frontMatter, selection);
            stateManager.commitStateAfterChange();
            notifyChangeImmediate();
            return true;
        }

        const { frontMatter, endContainer, endOffset } = plan;
        frontMatter.remove();

        if (!endContainer || !editor.contains(endContainer)) {
            clearEditorContentAndPlaceCaret(selection);
            stateManager.commitStateAfterChange();
            notifyChangeImmediate();
            return true;
        }

        const followingRange = document.createRange();
        const firstChild = Array.from(editor.childNodes || []).find((node) => {
            if (!node) return false;
            if (node.nodeType === Node.TEXT_NODE) {
                return !isIgnorableEditorTextValue(node.textContent || '');
            }
            return node.nodeType === Node.ELEMENT_NODE && !node.classList?.contains('md-table-insert-line');
        }) || null;

        if (
            firstChild &&
            firstChild.nodeType === Node.ELEMENT_NODE &&
            /^(P|DIV|H[1-6])$/.test(firstChild.tagName) &&
            firstChild.contains(endContainer)
        ) {
            const firstText = domUtils.getFirstTextNode(firstChild);
            followingRange.setStart(firstText || firstChild, 0);
        } else {
            followingRange.setStart(editor, 0);
        }
        followingRange.setEnd(endContainer, endOffset);

        if (isRangeCoveringEntireEditor(followingRange)) {
            clearEditorContentAndPlaceCaret(selection);
            stateManager.commitStateAfterChange();
            notifyChangeImmediate();
            return true;
        }

        selection.removeAllRanges();
        selection.addRange(followingRange);
        const deleted = document.execCommand('delete', false, null);
        if (!deleted) {
            try {
                followingRange.deleteContents();
                followingRange.collapse(true);
                selection.removeAllRanges();
                selection.addRange(followingRange);
            } catch (_e) {
                // noop
            }
        }
        if (editor.childNodes.length === 0) {
            clearEditorContentAndPlaceCaret(selection);
        }
        stateManager.commitStateAfterChange();
        notifyChangeImmediate();
        return true;
    }

    function handleEmptyFrontMatterForwardDelete(selection, range) {
        if (!selection || !range || !range.collapsed || typeof isEmptyFrontMatterBlock !== 'function') {
            return false;
        }
        const pre = domUtils.getParentElement(range.startContainer, 'PRE');
        if (!pre || !isEmptyFrontMatterBlock(pre)) {
            return false;
        }
        typingUndoGroup.break();
        stateManager.saveState();
        deleteCodeBlock(pre, selection);
        stateManager.commitStateAfterChange();
        notifyChangeImmediate();
        return true;
    }


    function handleBlockquoteForwardDelete(selection, range) {
        if (!selection || !range || !range.collapsed) return false;
        const container = range.startContainer;
        const blockquote = domUtils.getParentElement(container, 'BLOCKQUOTE');
        if (blockquote) {
            const currentP = domUtils.getParentElement(container, 'P');
            if (currentP && currentP.parentElement === blockquote && isEffectivelyEmptyBlock(currentP)) {
                const nextInQuote = currentP.nextElementSibling;
                if (nextInQuote && nextInQuote.parentElement === blockquote &&
                    !domUtils._isExcludedQuoteChrome?.(nextInQuote)) {
                    stateManager.saveState();
                    currentP.remove();
                    const firstText = (domUtils.getEditableTextNodes
                        ? domUtils.getEditableTextNodes(nextInQuote)[0]
                        : domUtils.getFirstTextNode(nextInQuote)) || null;
                    placeCollapsedCaret(selection, firstText || nextInQuote, 0);
                    notifyChange();
                    stateManager.saveStateDebounced?.();
                    return true;
                }
            }
            if (domUtils.isRangeAtBlockquoteEnd?.(range, blockquote)) {
                const nextQuote = domUtils.getAdjacentBlockquote?.(blockquote, true);
                if (nextQuote) {
                    stateManager.saveState();
                    domUtils.mergeAdjacentBlockquotes(blockquote, selection);
                    notifyChange();
                    stateManager.saveStateDebounced?.();
                    return true;
                }
                const editingRoot = domUtils.getEditingRoot(blockquote);
                const nextSibling = domUtils.getAdjacentElementSibling?.(blockquote, true);
                if (nextSibling && nextSibling.parentElement === editingRoot &&
                    /^(P|DIV)$/.test(nextSibling.tagName) && isEffectivelyEmptyBlock(nextSibling)) {
                    stateManager.saveState();
                    nextSibling.remove();
                    domUtils.mergeAdjacentBlockquotes?.(blockquote, selection);
                    notifyChange();
                    stateManager.saveStateDebounced?.();
                    return true;
                }
            }
            return false;
        }

        let currentBlock = container?.nodeType === Node.ELEMENT_NODE ? container : container?.parentElement;
        while (currentBlock && currentBlock !== editor && !domUtils.isBlockElement(currentBlock)) {
            currentBlock = currentBlock.parentElement;
        }
        const editingRoot = domUtils.getEditingRoot(container);
        if (currentBlock === editingRoot && container === editingRoot) {
            const direct = editingRoot.childNodes[range.startOffset];
            if (direct?.nodeType === Node.ELEMENT_NODE && domUtils.isBlockElement(direct)) {
                currentBlock = direct;
            }
        }
        if (currentBlock && currentBlock.parentElement === editingRoot &&
            /^(P|DIV)$/.test(currentBlock.tagName) && isEffectivelyEmptyBlock(currentBlock)) {
            const nextQuote = domUtils.getAdjacentBlockquote?.(currentBlock, true);
            if (nextQuote) {
                stateManager.saveState();
                const target = domUtils.getBlockquoteStartCaretTarget?.(nextQuote);
                currentBlock.remove();
                domUtils.mergeAdjacentBlockquotes?.(nextQuote, selection);
                if (target && editor.contains(target.node)) {
                    placeCollapsedCaret(selection, target.node, target.offset);
                }
                notifyChange();
                stateManager.saveStateDebounced?.();
                return true;
            }
        }
        return false;
    }

    function isEffectivelyEmptyBlock(block) {
        if (!block) return false;
        const text = (block.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
        if (text !== '') return false;
        const hasMeaningfulElement = Array.from(block.childNodes).some(node => {
            if (node.nodeType !== Node.ELEMENT_NODE) return false;
            const el = node;
            if (el.tagName === 'BR') return false;
            if (el.getAttribute && el.getAttribute('data-exclude-from-markdown') === 'true') return false;
            if (el.tagName === 'IMG' ||
                el.tagName === 'HR' ||
                el.tagName === 'TABLE' ||
                el.tagName === 'UL' ||
                el.tagName === 'OL' ||
                el.tagName === 'INPUT' ||
                el.tagName === 'PRE' ||
                el.tagName === 'BLOCKQUOTE') {
                return true;
            }
            const elementText = (el.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '').trim();
            if (elementText !== '') return true;
            if (typeof el.querySelector === 'function') {
                return !!el.querySelector('img,hr,table,ul,ol,input,pre,blockquote');
            }
            return false;
        });
        return !hasMeaningfulElement;
    }

    function placeCaretInEmptyParagraph(paragraph, selection) {
        if (!paragraph || paragraph.tagName !== 'P' || !selection || !isEffectivelyEmptyBlock(paragraph)) {
            return false;
        }

        paragraph.textContent = '\u200B';
        paragraph.firstChild.mdwCaretAnchor = { character: '\u200B', text: '\u200B', offset: 0 };
        const anchor = paragraph.firstChild;
        if (!anchor || anchor.nodeType !== Node.TEXT_NODE) {
            return false;
        }

        placeCollapsedCaret(selection, anchor, anchor.textContent.length);
        return true;
    }

    function handleEmptyLineAboveCodeBlockNav(range, selection, direction) {
        if (!range || !selection || !range.collapsed) return false;
        if (domUtils.getParentElement(range.startContainer, 'PRE')) return false;
        let block = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        while (block && block !== editor && !domUtils.isBlockElement(block)) {
            block = block.parentElement;
        }
        if (block === editor) {
            const children = Array.from(editor.childNodes || []);
            const direct = children[range.startOffset] || null;
            if (direct && direct.nodeType === Node.ELEMENT_NODE && domUtils.isBlockElement(direct)) {
                block = direct;
            } else if (range.startOffset > 0) {
                const prev = children[range.startOffset - 1];
                if (prev && prev.nodeType === Node.ELEMENT_NODE && domUtils.isBlockElement(prev)) {
                    block = prev;
                }
            }
        }
        if (!block || block === editor) return false;
        if (!isEffectivelyEmptyBlock(block)) return false;
        const nextElement = getNextElementSibling(block);
        if (!nextElement || nextElement.tagName !== 'PRE' || !nextElement.querySelector('code')) {
            return false;
        }
        if (direction === 'down') {
            return enterCodeBlockFromAbove(nextElement, selection, 'down');
        }
        const prevElement = getPreviousElementSibling(block);
        if (!prevElement) return false;
        if (prevElement.tagName === 'PRE' && moveCursorToCodeBlockLastContentLineEnd(prevElement, selection)) {
            return true;
        }
        const newRange = document.createRange();
        const lastNode = domUtils.getLastTextNode(prevElement);
        if (lastNode) {
            newRange.setStart(lastNode, lastNode.textContent.length);
        } else {
            newRange.setStart(prevElement, prevElement.childNodes.length);
        }
        newRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(newRange);
        return true;
    }

    function moveCursorToCodeBlockLastContentLineEnd(pre, selection) {
        if (!pre || pre.tagName !== 'PRE' || !selection) return false;
        const code = pre.querySelector('code');
        if (!code) return false;

        const text = cursorManager.getCodeBlockText(code);
        const { lines, lineStartOffsets } = cursorManager.getCodeBlockLineInfo(text, text.length);
        const targetLineIndex = getCodeBlockLastNavigableLineIndex(lines, text);

        const lineText = lines[targetLineIndex] || '';
        const lineStart = lineStartOffsets[targetLineIndex] || 0;
        if (cursorManager.setCodeBlockCursorOffset(code, selection, lineStart + lineText.length)) {
            setCodeBlockLanguageNavSelection(null);
            return true;
        }
        return false;
    }

    function getNextCodeBlockAfterOnlyEmptyBlocks(node) {
        let current = node;
        while (current) {
            const nextNode = getNextNavigableNodeAfter(current);
            if (!nextNode || nextNode.nodeType !== Node.ELEMENT_NODE) {
                return null;
            }
            if (nextNode.tagName === 'PRE' && nextNode.querySelector('code')) {
                return nextNode;
            }
            if (/^(P|DIV)$/.test(nextNode.tagName) && isEffectivelyEmptyBlock(nextNode)) {
                current = nextNode;
                continue;
            }
            return null;
        }
        return null;
    }

    function isAtBlockStartForRange(range, block) {
        if (!range || !block) return false;
        try {
            const tempRange = document.createRange();
            tempRange.selectNodeContents(block);
            tempRange.setEnd(range.startContainer, range.startOffset);
            const beforeText = tempRange.toString().replace(/[\u200B\u2060]/g, '');
            return beforeText.length === 0;
        } catch (e) {
            return false;
        }
    }

    function handleTableEdgeUpFromBelow(range, selection) {
        if (!range || !selection || !range.collapsed) return false;
        if (tableManager.isSelectionInTableContext()) return false;
        let block = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        while (block && block !== editor && !domUtils.isBlockElement(block)) {
            block = block.parentElement;
        }
        if (block === editor) {
            const children = Array.from(editor.childNodes || []);
            let index = Math.max(0, Math.min(range.startOffset, children.length)) - 1;
            for (let i = index; i >= 0; i--) {
                const node = children[i];
                if (!node) continue;
                if (node.nodeType === Node.TEXT_NODE) {
                    if (node.textContent.trim() === '') {
                        continue;
                    }
                    break;
                }
                if (node.nodeType === Node.ELEMENT_NODE) {
                    if (node.classList?.contains('md-table-insert-line') ||
                        node.getAttribute?.('data-exclude-from-markdown') === 'true') {
                        continue;
                    }
                    let wrapper = null;
                    if (node.classList?.contains('md-table-wrapper')) {
                        wrapper = node;
                    } else if (node.tagName === 'TABLE') {
                        wrapper = node.closest('.md-table-wrapper');
                    }
                    if (wrapper) {
                        const leftEdge = wrapper.querySelector('.md-table-edge-left');
                        if (!leftEdge) return false;
                        tableManager._setCursorToEdge(leftEdge, false);
                        if (typeof tableManager._lastEdgeNavTs === 'number') {
                            tableManager._lastEdgeNavTs = Date.now();
                        }
                        return true;
                    }
                    break;
                }
            }
            return false;
        }
        if (!block) return false;
        const prevWrapper = tableManager._getPrevTableWrapper
            ? tableManager._getPrevTableWrapper(block)
            : null;
        if (!prevWrapper) return false;
        const leftEdge = prevWrapper.querySelector('.md-table-edge-left');
        if (!leftEdge) return false;
        tableManager._setCursorToEdge(leftEdge, false);
        if (typeof tableManager._lastEdgeNavTs === 'number') {
            tableManager._lastEdgeNavTs = Date.now();
        }
        return true;
    }

    function getTopLevelBlockquoteForCtrlK(range) {
        if (!range || !editor) return null;

        let blockquote = domUtils.getParentElement(range.startContainer, 'BLOCKQUOTE');
        if (!blockquote && range.startContainer === editor) {
            const children = Array.from(editor.childNodes || []);
            const safeOffset = Math.max(0, Math.min(range.startOffset, children.length));
            const direct = children[safeOffset] || children[safeOffset - 1] || null;
            if (direct && direct.nodeType === Node.ELEMENT_NODE && direct.tagName === 'BLOCKQUOTE') {
                blockquote = direct;
            }
        }

        if (!blockquote || blockquote.parentElement !== domUtils.getEditingRoot(range.startContainer)) {
            return null;
        }

        return blockquote;
    }

    function isCtrlKTargetBlockquoteEmpty(blockquote) {
        if (!blockquote) return false;

        const normalizedText = (blockquote.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '');
        if (normalizedText !== '' || blockquote.querySelectorAll('p').length > 1 || blockquote.querySelectorAll('br').length > 1) {
            return false;
        }

        // Treat structural content as non-empty even when textContent is blank.
        const hasStructuralContent = !!blockquote.querySelector('img, hr, table, pre, ul, ol, input');
        return !hasStructuralContent;
    }

    function isEmptyCtrlKLineBlock(block) {
        return block && /^(P|DIV|H[1-6])$/.test(block.tagName) &&
            !(block.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '') &&
            block.querySelectorAll('br').length <= 1 && isEffectivelyEmptyBlock(block);
    }

    function replaceBlockquoteWithEmptyParagraph(blockquote, selection) {
        if (!blockquote || !blockquote.parentElement) return false;

        const p = document.createElement('p');
        p.appendChild(document.createElement('br'));
        blockquote.replaceWith(p);

        const activeSelection = selection || window.getSelection();
        if (activeSelection) {
            placeCollapsedCaret(activeSelection, p, 0);
        }

        return true;
    }

    function getCtrlKTargetEmptyBlockquoteParagraph(range) {
        if (!range || !range.collapsed) return null;

        const blockquote = getTopLevelBlockquoteForCtrlK(range);
        if (!blockquote) return null;

        let paragraph = domUtils.getParentElement(range.startContainer, 'P');
        if (!paragraph && range.startContainer === blockquote) {
            const children = Array.from(blockquote.childNodes || []);
            const safeOffset = Math.max(0, Math.min(range.startOffset, children.length));
            const direct = children[safeOffset] || children[safeOffset - 1] || null;
            if (direct && direct.nodeType === Node.ELEMENT_NODE && direct.tagName === 'P') {
                paragraph = direct;
            }
        }

        if (!paragraph || paragraph.parentElement !== blockquote) return null;
        if (!isEmptyCtrlKLineBlock(paragraph)) return null;

        const nextElement = getNextElementSibling(paragraph);
        const prevElement = getPreviousElementSibling(paragraph);
        const nextInBlockquote = nextElement && nextElement.parentElement === blockquote ? nextElement : null;
        const prevInBlockquote = prevElement && prevElement.parentElement === blockquote ? prevElement : null;
        if (!nextInBlockquote && !prevInBlockquote) return null;

        return {
            blockquote,
            paragraph,
            nextElement: nextInBlockquote,
            prevElement: prevInBlockquote
        };
    }

    function deleteEmptyBlockquoteParagraphForCtrlK(context, selection) {
        if (!context || !context.paragraph || !context.blockquote) return false;
        const { blockquote, paragraph } = context;
        if (!paragraph.parentElement || paragraph.parentElement !== blockquote) return false;

        const nextElement = context.nextElement && context.nextElement.parentElement === blockquote
            ? context.nextElement
            : null;
        const prevElement = context.prevElement && context.prevElement.parentElement === blockquote
            ? context.prevElement
            : null;

        paragraph.remove();

        const activeSelection = selection || window.getSelection();
        if (!activeSelection) return true;

        const newRange = document.createRange();
        if (nextElement) {
            const firstNode = getPreferredFirstTextNodeForElement(nextElement);
            if (firstNode) {
                newRange.setStart(firstNode, 0);
            } else {
                newRange.setStart(nextElement, 0);
            }
        } else if (prevElement) {
            const lastNode = domUtils.getLastTextNode(prevElement);
            if (lastNode) {
                newRange.setStart(lastNode, lastNode.textContent.length);
            } else {
                newRange.setStart(prevElement, prevElement.childNodes.length);
            }
        } else {
            newRange.setStart(blockquote, 0);
        }

        newRange.collapse(true);
        applySelectionRange(activeSelection, newRange);
        return true;
    }

    function deleteEmptyLineForCtrlK(selection, range) {
        const root = domUtils.getEditingRoot(range.startContainer);
        const quote = getTopLevelBlockquoteForCtrlK(range);
        const emptyQuote = isCtrlKTargetBlockquoteEmpty(quote);
        const quoteLine = quote && !emptyQuote && getCtrlKTargetEmptyBlockquoteParagraph(range);
        const block = getCtrlKLineContainerFromRange(range);
        if (!emptyQuote && !quoteLine && (!block || block.parentElement !== root ||
            isNavigationExcludedElement(block) || !isEmptyCtrlKLineBlock(block) ||
            (range.startContainer !== root && !block.contains(range.startContainer)))) return false;

        stateManager.saveState();
        emacsKillBuffer = '\n';
        if (emptyQuote) {
            replaceBlockquoteWithEmptyParagraph(quote, selection);
        } else if (quoteLine) {
            deleteEmptyBlockquoteParagraphForCtrlK(quoteLine, selection);
        } else {
            const previous = getPreviousTopLevelNavigableSibling(block);
            const next = getNextNavigableSibling(block);
            // Keep the caret at the next item's editable start across list normalization.
            const mergingLists = next && (next.tagName === 'UL' || next.tagName === 'OL') &&
                previous?.tagName === next.tagName;
            const nextItem = mergingLists && Array.from(next.children).find(child => child.tagName === 'LI');
            const mergingQuotes = next?.tagName === 'BLOCKQUOTE' && previous?.tagName === 'BLOCKQUOTE';
            const nextQuoteTarget = mergingQuotes
                ? (getPreferredFirstTextNodeForElement(next) || next.firstElementChild || next)
                : null;
            block.remove();
            if (mergingQuotes) {
                domUtils.mergeAdjacentBlockquotes?.(previous, selection);
            }

            if (next?.tagName === 'TABLE') tableManager.wrapTables();
            const wrapper = next?.closest?.('.md-table-wrapper');
            const edge = wrapper?.querySelector('.md-table-edge-left');
            if (next?.tagName === 'HR') {
                const hrRange = document.createRange();
                hrRange.selectNode(next);
                applySelectionRange(selection, hrRange);
            } else if (edge) {
                tableManager._setCursorToEdge(edge, false);
            } else if (nextQuoteTarget && editor.contains(nextQuoteTarget)) {
                placeCollapsedCaret(selection, nextQuoteTarget, 0);
            } else if (next) {
                placeCollapsedCaret(selection, wrapper || getPreferredFirstTextNodeForElement(next) || next, 0);
            } else if (previous) {
                const last = previous.nodeType === Node.TEXT_NODE ? previous : domUtils.getLastTextNode(previous) || previous;
                placeCollapsedCaret(selection, last, last.nodeType === Node.TEXT_NODE ? last.length : last.childNodes.length);
            } else {
                const p = document.createElement('p');
                p.appendChild(document.createElement('br'));
                root.appendChild(p);
                placeCollapsedCaret(selection, p, 0);
            }
            finishCtrlKDocumentChange();
            if (nextItem && editor.contains(nextItem)) placeCursorAtListItemStart(nextItem);
            return true;
        }
        finishCtrlKDocumentChange();
        return true;
    }

    // 水平線が選択されているかチェック
    function isHRSelected() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) return null;
        const range = selection.getRangeAt(0);

        const getContainingHR = (node) => {
            if (!node) return null;
            const element = node.nodeType === Node.ELEMENT_NODE
                ? node
                : node.parentElement;
            if (!element) return null;
            const hr = element.tagName === 'HR'
                ? element
                : (element.closest ? element.closest('hr') : null);
            return hr && editor.contains(hr) ? hr : null;
        };

        // Moving out of a table can produce { container: HR, offset: 0 } rather
        // than a node selection. Empty atomic elements have no text caret, but the
        // range still represents the HR navigation position.
        if (range.collapsed) {
            const containingHR = getContainingHR(range.startContainer);
            if (containingHR) {
                return containingHR;
            }
        }

        // rangeが水平線ノードだけを選択しているか確認。Chromiumは
        // HR直前の折りたたみ境界で表すこともあるため、その形も維持する。
        if (range.startContainer === range.endContainer &&
            range.startContainer.nodeType === Node.ELEMENT_NODE) {
            const container = range.startContainer;
            const startNode = container.childNodes[range.startOffset];
            const selectsOnlyStartNode = range.collapsed ||
                range.endOffset === range.startOffset + 1;
            if (selectsOnlyStartNode && startNode && startNode.tagName === 'HR' &&
                editor.contains(startNode)) {
                return startNode;
            }
        }
        // 折りたたみ選択でHR直後にキャレットがある場合もHR扱いにする
        if (range.collapsed && range.startContainer.nodeType === Node.ELEMENT_NODE) {
            const container = range.startContainer;
            const prevNode = range.startOffset > 0
                ? container.childNodes[range.startOffset - 1]
                : null;
            if (prevNode && prevNode.nodeType === Node.ELEMENT_NODE && prevNode.tagName === 'HR' &&
                editor.contains(prevNode)) {
                return prevNode;
            }
        }
        // A browser-created non-collapsed range may keep both endpoints inside the
        // same atomic element instead of representing it through the parent node.
        const startHR = getContainingHR(range.startContainer);
        const endHR = getContainingHR(range.endContainer);
        if (startHR && startHR === endHR) {
            return startHR;
        }

        // Some Chromium selection normalizations use one endpoint inside the empty
        // HR and the other at the immediately adjacent parent boundary. Accept only
        // that exact atomic span; a user selection extending into other content must
        // remain an ordinary text selection.
        if (startHR && range.startContainer === startHR && range.startOffset === 0 &&
            range.endContainer === startHR.parentNode) {
            const hrIndex = Array.prototype.indexOf.call(startHR.parentNode.childNodes, startHR);
            if (hrIndex >= 0 && range.endOffset === hrIndex + 1) {
                return startHR;
            }
        }
        if (endHR && range.endContainer === endHR && range.endOffset === 0 &&
            range.startContainer === endHR.parentNode) {
            const hrIndex = Array.prototype.indexOf.call(endHR.parentNode.childNodes, endHR);
            if (hrIndex >= 0 && range.startOffset === hrIndex) {
                return endHR;
            }
        }
        return null;
    }

    // チェックボックス上にカーソルがあるかを判定
    // カーソル位置が { container: li, offset: 0 }（または空アイテム時の offset: 1）で
    // li先頭にチェックボックスがある場合にその要素を返す。それ以外はnull。
    function isCursorOnCheckbox() {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
        const range = sel.getRangeAt(0);
        const container = range.startContainer;
        const offset = range.startOffset;
        if (container.nodeType === Node.ELEMENT_NODE && container.tagName === 'LI' && hasCheckboxAtStart(container)) {
            if (offset === 0) {
                return container.querySelector(':scope > input[type="checkbox"]');
            }
            // Empty checkbox items can normalize to offset=1 in WebView/Safari.
            if (offset === 1 && isEmptyCheckboxListItem(container)) {
                return container.querySelector(':scope > input[type="checkbox"]');
            }
        }
        return null;
    }

    function syncCheckboxCaretIndicatorNow() {
        const checkbox = isCursorOnCheckbox();
        const activeCheckbox = checkbox && editor.contains(checkbox) ? checkbox : null;
        editor.querySelectorAll('input[type="checkbox"].cursor-on').forEach(cb => {
            if (cb !== activeCheckbox) cb.classList.remove('cursor-on');
        });
        if (activeCheckbox) activeCheckbox.classList.add('cursor-on');
    }

    // チェックボックス付きリストアイテムのテキスト先頭にカーソルがあるかを判定
    // テキスト先頭にある場合はそのLI要素を返す。それ以外はnull。
    function isCursorAtCheckboxTextStart() {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
        const range = sel.getRangeAt(0);
        const container = range.startContainer;
        const offset = range.startOffset;

        let li = container.nodeType === Node.TEXT_NODE ? container.parentElement : container;
        while (li && li.tagName !== 'LI') {
            li = li.parentElement;
        }
        if (!li || !editor.contains(li) || !hasCheckboxAtStart(li) || isCursorOnCheckbox()) return null;
        if (container.nodeType === Node.ELEMENT_NODE &&
            (container.tagName === 'INPUT' || container.tagName === 'UL' || container.tagName === 'OL')) {
            return null;
        }

        const checkbox = li.querySelector(':scope > input[type="checkbox"]');
        if (!checkbox) return null;
        try {
            // The same visible start can be a text offset, an inline element's
            // boundary, or an LI boundary after invisible caret anchors.
            const prefix = document.createRange();
            prefix.setStartAfter(checkbox);
            prefix.setEnd(container, offset);
            const fragment = prefix.cloneContents();
            if (fragment.querySelector('br:not([data-exclude-from-markdown="true"])')) return null;
            if (!Array.from(fragment.childNodes).some(hasMeaningfulContentForSelectionBoundary)) return li;
        } catch (_error) {
            return null;
        }

        return null;
    }

    function moveCaretToCheckboxFromTextStart(e) {
        const li = isCursorAtCheckboxTextStart();
        if (!li) return false;
        lastCaretIntentSource = 'keyboard';
        if (cursorManager && typeof cursorManager.clearInlineCodeBoundaryState === 'function') {
            cursorManager.clearInlineCodeBoundaryState();
        }
        placeCollapsedCaret(window.getSelection(), li, 0);
        e.preventDefault();
        e.stopPropagation();
        return true;
    }

    // チェックボックス付きリストアイテムを丸ごと削除し、カーソルを隣接アイテムへ移動
    // チェックボックス付きリストアイテムの中身を消して空の行にする
    // チェックボックス付きリストアイテムを削除し、空のパラグラフに置き換える
    function deleteCheckboxListItem(li, immediate = false) {
        if (!li) return;
        const sel = window.getSelection();
        if (!sel) return;

        const parentList = li.parentElement;
        const p = document.createElement('p');
        p.appendChild(document.createElement('br'));

        // 本文または注釈本文の直下のブロック祖先を探す
        const editingRoot = domUtils.getEditingRoot(li);
        let topLevelAncestor = parentList;
        while (topLevelAncestor.parentElement && topLevelAncestor.parentElement !== editingRoot) {
            topLevelAncestor = topLevelAncestor.parentElement;
        }
        const isNested = (topLevelAncestor !== parentList);

        if (isNested) {
            // ネストされたチェックボックスの場合: liを削除してトップレベルにpを挿入
            li.remove();
            // 空になった親要素を上方向にクリーンアップ
            let current = parentList;
            while (current && current !== topLevelAncestor) {
                const parent = current.parentElement;
                if (current.children.length === 0) {
                    current.remove();
                }
                current = parent;
            }
            // トップレベル要素にliが残っていなければ置換、そうでなければ後ろにpを挿入
            if (topLevelAncestor.querySelectorAll('li').length === 0) {
                topLevelAncestor.replaceWith(p);
            } else {
                editingRoot.insertBefore(p, topLevelAncestor.nextSibling);
            }
        } else if (li.previousElementSibling || li.nextElementSibling) {
            // 他のアイテムがある場合: liの位置にpを挿入してliを削除
            parentList.parentElement.insertBefore(p, parentList);
            // liより前のアイテムがあればそれをpの前の新リストに分割
            const prevSiblings = [];
            let prev = li.previousElementSibling;
            while (prev) {
                prevSiblings.unshift(prev);
                prev = prev.previousElementSibling;
            }
            if (prevSiblings.length > 0) {
                const beforeList = document.createElement(parentList.tagName);
                prevSiblings.forEach(s => beforeList.appendChild(s));
                p.parentElement.insertBefore(beforeList, p);
            }
            li.remove();
            // 残りのアイテムがなければリストを削除
            if (parentList.children.length === 0) {
                parentList.remove();
            }
        } else {
            // 唯一のアイテムの場合: リスト全体をpに置換
            parentList.replaceWith(p);
        }

        const nr = document.createRange();
        if (isEditorEffectivelyEmpty()) {
            // Keep empty-state caret anchored to editor origin so it lines up with placeholder text.
            while (editor.firstChild) {
                editor.removeChild(editor.firstChild);
            }
            nr.setStart(editor, 0);
        } else {
            nr.setStart(p, 0);
        }
        nr.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nr);
        if (immediate) {
            notifyChangeImmediate();
            return;
        }
        notifyChange();
    }

    function replaceCheckboxListItemWithEmptyLineInTableCell(li, immediate = false) {
        if (!li || li.tagName !== 'LI') return false;
        const tableCell =
            domUtils.getParentElement(li, 'TD') ||
            domUtils.getParentElement(li, 'TH');
        if (!tableCell) return false;

        const parentList = li.parentElement;
        if (!parentList || (parentList.tagName !== 'UL' && parentList.tagName !== 'OL')) {
            return false;
        }
        const host = parentList.parentElement;
        if (!host) return false;

        const listItems = Array.from(parentList.children || []).filter(
            child => child && child.tagName === 'LI'
        );
        const targetIndex = listItems.indexOf(li);
        if (targetIndex < 0) return false;

        const beforeItems = listItems.slice(0, targetIndex);
        const afterItems = listItems.slice(targetIndex + 1);

        const prevSibling = parentList.previousSibling;
        const nextSibling = parentList.nextSibling;
        const hadPrevBr = !!(
            prevSibling &&
            prevSibling.nodeType === Node.ELEMENT_NODE &&
            prevSibling.tagName === 'BR'
        );
        const hadNextBr = !!(
            nextSibling &&
            nextSibling.nodeType === Node.ELEMENT_NODE &&
            nextSibling.tagName === 'BR'
        );

        const insertionAnchor = nextSibling;
        const createListFromItems = (items) => {
            if (!items.length) return null;
            const list = document.createElement(parentList.tagName);
            items.forEach(item => list.appendChild(item));
            return list;
        };

        const beforeList = createListFromItems(beforeItems);
        const afterList = createListFromItems(afterItems);

        parentList.remove();

        if (beforeList) {
            host.insertBefore(beforeList, insertionAnchor);
        }

        const shouldInsertPlaceholderBreak = !!(
            beforeList ||
            afterList ||
            !(hadPrevBr && hadNextBr)
        );
        let placeholderBr = null;
        if (shouldInsertPlaceholderBreak) {
            placeholderBr = document.createElement('br');
            host.insertBefore(placeholderBr, insertionAnchor);
        }

        if (afterList) {
            host.insertBefore(afterList, insertionAnchor);
        }

        const selection = window.getSelection();
        if (selection) {
            const newRange = document.createRange();
            let positioned = false;

            if (placeholderBr && placeholderBr.parentNode) {
                const parent = placeholderBr.parentNode;
                const offset = Array.prototype.indexOf.call(parent.childNodes, placeholderBr);
                if (offset >= 0) {
                    newRange.setStart(parent, offset);
                    positioned = true;
                }
            }

            if (!positioned && hadNextBr && nextSibling && nextSibling.parentNode) {
                const parent = nextSibling.parentNode;
                const offset = Array.prototype.indexOf.call(parent.childNodes, nextSibling);
                if (offset >= 0) {
                    newRange.setStart(parent, offset);
                    positioned = true;
                }
            }

            if (!positioned && hadPrevBr && prevSibling && prevSibling.parentNode) {
                const parent = prevSibling.parentNode;
                const offset = Array.prototype.indexOf.call(parent.childNodes, prevSibling);
                if (offset >= 0) {
                    newRange.setStart(parent, offset + 1);
                    positioned = true;
                }
            }

            if (!positioned) {
                const parent = host;
                const anchorOffset = insertionAnchor && insertionAnchor.parentNode === parent
                    ? Array.prototype.indexOf.call(parent.childNodes, insertionAnchor)
                    : parent.childNodes.length;
                newRange.setStart(parent, Math.max(0, anchorOffset));
            }

            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
        }

        if (immediate) {
            notifyChangeImmediate();
        } else {
            notifyChange();
        }
        return true;
    }

    function replaceEmptyListItemWithParagraphAndPromotedNestedItems(listItem, immediate = false) {
        if (!listItem || listItem.tagName !== 'LI') return false;
        const parentList = listItem.parentElement;
        if (!parentList || (parentList.tagName !== 'UL' && parentList.tagName !== 'OL') || !parentList.parentElement) {
            return false;
        }
        if (hasDirectTextContent(listItem)) return false;

        const nestedList = getNestedListContainerForListItem(listItem);
        if (!nestedList) return false;
        const nestedListIsAdjacentSibling =
            nestedList.parentElement === parentList && nestedList === listItem.nextElementSibling;

        const selection = window.getSelection();
        if (!selection) return false;

        const p = document.createElement('p');
        p.appendChild(document.createElement('br'));

        const promotedItems = Array.from(nestedList.children || []).filter(
            child => child && child.tagName === 'LI'
        );
        const nextSiblings = [];
        let next = nestedListIsAdjacentSibling ? nestedList.nextElementSibling : listItem.nextElementSibling;
        while (next) {
            nextSiblings.push(next);
            next = next.nextElementSibling;
        }
        const followingItems = [...promotedItems, ...nextSiblings];
        const hasPrevSibling = !!listItem.previousElementSibling;

        if (nestedListIsAdjacentSibling && nestedList.parentElement === parentList) {
            nestedList.remove();
        }

        const createFollowingListIfNeeded = () => {
            if (followingItems.length === 0) return null;
            const followingList = document.createElement(parentList.tagName);
            followingItems.forEach(item => followingList.appendChild(item));
            return followingList;
        };

        if (hasPrevSibling) {
            parentList.parentElement.insertBefore(p, parentList.nextSibling);
            const followingList = createFollowingListIfNeeded();
            if (followingList) {
                p.parentElement.insertBefore(followingList, p.nextSibling);
            }
            listItem.remove();
            if (parentList.children.length === 0) {
                parentList.remove();
            }
        } else {
            const followingList = createFollowingListIfNeeded();
            parentList.replaceWith(p);
            if (followingList) {
                p.parentElement.insertBefore(followingList, p.nextSibling);
            }
        }

        placeCollapsedCaret(selection, p, 0);

        if (immediate) {
            notifyChangeImmediate();
        } else {
            notifyChange();
        }
        return true;
    }

    function getSelectedCodeBlockLanguageLabel() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) return null;
        const range = selection.getRangeAt(0);
        let element = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        if (!element) return null;

        if (range.startContainer.nodeType === Node.ELEMENT_NODE &&
            range.startContainer === range.endContainer) {
            const child = range.startContainer.childNodes[range.startOffset];
            if (child && child.nodeType === Node.ELEMENT_NODE) {
                const label = child.classList.contains('code-block-language')
                    ? child
                    : (child.closest ? child.closest('.code-block-language') : null);
                if (label && !label.classList.contains('editing')) {
                    return label;
                }
            }
        }

        const label = element.closest ? element.closest('.code-block-language') : null;
        if (!label || label.classList.contains('editing')) return null;
        return label;
    }

    function setCodeBlockLanguageNavSelection(label) {
        editor.querySelectorAll('.code-block-language.nav-selected').forEach(el => {
            if (el !== label) {
                el.classList.remove('nav-selected');
            }
        });
        if (label) {
            label.classList.add('nav-selected');
        }
    }

    function startEditingCodeBlockLanguageLabel(label) {
        if (!label || label.classList.contains('editing')) return false;
        if (label.getAttribute?.('data-front-matter-label') === 'true' ||
            label.closest?.('pre')?.hasAttribute('data-mdw-front-matter')) {
            return false;
        }
        setCodeBlockLanguageNavSelection(null);
        if (typeof label.__startEditing === 'function') {
            label.__startEditing();
            return true;
        }
        if (typeof label.click === 'function') {
            label.click();
            return true;
        }
        return false;
    }

    function replaceEditingCodeBlockLanguageLabelText(label, text) {
        if (!label || !label.classList.contains('editing')) return false;
        if (typeof label.__setEditingText === 'function') {
            return label.__setEditingText(text);
        }
        label.textContent = text;

        const selection = window.getSelection();
        if (selection) {
            const range = document.createRange();
            const textNode = label.firstChild;
            if (textNode && textNode.nodeType === Node.TEXT_NODE) {
                range.setStart(textNode, (textNode.textContent || '').length);
            } else {
                range.setStart(label, label.childNodes.length);
            }
            range.collapse(true);
            selection.removeAllRanges();
            selection.addRange(range);
        }

        label.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
    }

    function selectCodeBlockLanguageLabel(pre) {
        if (!pre || pre.tagName !== 'PRE' || pre.hasAttribute('data-mdw-front-matter')) return false;
        const label = pre.querySelector('.code-block-language');
        const code = pre.querySelector('code');
        if (!label || !code || label.classList.contains('editing')) return false;
        const selection = window.getSelection();
        if (!selection) return false;
        const range = document.createRange();
        if (typeof editor.focus === 'function') {
            try {
                editor.focus({ preventScroll: true });
            } catch (_focusError) {
                editor.focus();
            }
        }
        range.selectNode(label);
        selection.removeAllRanges();
        selection.addRange(range);
        setCodeBlockLanguageNavSelection(label);
        return true;
    }

    // Native movement or a click can still leave a caret in hidden source.
    // Keyboard entry reveals TeX; pointer interactions retain the preview.
    function normalizeCaretInHiddenSourceCodeBlock() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
        if (!editor.contains(document.activeElement)) return false;
        const node = selection.getRangeAt(0).startContainer;
        const element = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
        const pre = element && element.closest('pre');
        if (!pre || !editor.contains(pre) || element.closest('.code-block-toolbar')) return false;
        if (pre.getAttribute('data-front-matter-collapsed') === 'true') {
            return focusFrontMatterToggle(pre);
        }
        if (pre.getAttribute('data-math-view') !== 'preview' && pre.getAttribute('data-mermaid-view') !== 'diagram' &&
            pre.getAttribute('data-html-view') !== 'preview') {
            return false;
        }
        if (pre.getAttribute('data-math-view') === 'preview' && lastCaretIntentSource === 'keyboard' &&
            codeBlockManager.revealMathSource(pre)) {
            const code = pre.querySelector('code');
            if (!code.contains(node)) {
                const text = cursorManager.getCodeBlockText(code);
                const afterSource = node === pre && selection.getRangeAt(0).startOffset >
                    Array.prototype.indexOf.call(pre.childNodes, code);
                cursorManager.setCodeBlockCursorOffset(code, selection,
                    afterSource ? text.length - (text.endsWith('\n') ? 1 : 0) : 0);
            }
            setCodeBlockLanguageNavSelection(null);
            return true;
        }
        return selectCodeBlockLanguageLabel(pre);
    }

    function moveCursorIntoCodeBlockFromLabel(label) {
        if (!label) return false;
        const pre = label.closest('pre');
        const code = pre ? pre.querySelector('code') : null;
        if (!pre || !code) return false;
        const selection = window.getSelection();
        if (!selection) return false;
        if (pre.getAttribute('data-math-view') === 'preview') {
            cursorManager.revealMathSource?.(pre);
        }
        if (pre.getAttribute('data-mermaid-view') === 'diagram' || pre.getAttribute('data-math-view') === 'preview' ||
            pre.getAttribute('data-html-view') === 'preview') {
            if (codeBlockGapManager.moveToGap(pre, 'down', selection, true)) {
                setCodeBlockLanguageNavSelection(null);
                return true;
            }
            const next = getNextNavigableNodeAfter(pre);
            if (!next) return false;
            if (next.nodeType === Node.ELEMENT_NODE && next.tagName === 'PRE') {
                return selectCodeBlockLanguageLabel(next);
            }
            if (next.nodeType === Node.ELEMENT_NODE && next.tagName === 'HR') {
                const range = document.createRange();
                range.selectNode(next);
                selection.removeAllRanges();
                selection.addRange(range);
            } else if (!placeCursorAtElementBoundary(next, 'start')) {
                return false;
            }
            setCodeBlockLanguageNavSelection(null);
            return true;
        }
        if (cursorManager.setCodeBlockCursorOffset(code, selection, 0)) {
            setCodeBlockLanguageNavSelection(null);
            editor.focus();
            return true;
        }
        const firstNode = domUtils.getFirstTextNode(code);
        const range = document.createRange();
        if (firstNode) {
            range.setStart(firstNode, 0);
        } else {
            range.setStart(code, 0);
        }
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        setCodeBlockLanguageNavSelection(null);
        editor.focus();
        return true;
    }

    function moveCursorAboveCodeBlockFromLabel(label) {
        if (!label) return false;
        const pre = label.closest('pre');
        if (!pre) return false;
        if (pre.hasAttribute('data-mdw-front-matter')) {
            return focusFrontMatterAction(pre);
        }
        const selection = window.getSelection();
        if (!selection) return false;
        if (codeBlockGapManager.moveToGap(pre, 'up', selection, true)) {
            setCodeBlockLanguageNavSelection(null);
            return true;
        }

        let prevElement = getPreviousElementSibling(pre);
        if (prevElement && (prevElement.matches('[data-mdw-callout="true"]') || prevElement.querySelector('[data-mdw-callout="true"]'))) {
            prevElement = cursorManager._getCalloutBoundaryBlock(prevElement, 'up');
        }
        if (prevElement && prevElement.tagName === 'HR') {
            const newRange = document.createRange();
            newRange.selectNode(prevElement);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return true;
        }

        if (prevElement) {
            if (prevElement.tagName === 'PRE' && moveCursorToCodeBlockLastContentLineEnd(prevElement, selection)) {
                editor.focus();
                return true;
            }

            // 段落の行頭から↑と同じく、最終表示行の行頭へ
            if (cursorManager.placeCursorAtLastVisualLineStart(prevElement, selection)) {
                editor.focus();
                return true;
            }

            const newRange = document.createRange();
            const firstNode = domUtils.getFirstTextNode(prevElement);
            if (firstNode) {
                newRange.setStart(firstNode, 0);
            } else {
                newRange.setStart(prevElement, 0);
            }
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            editor.focus();
            return true;
        }

        if (pre.hasAttribute('data-mdw-front-matter')) {
            return moveCursorIntoCodeBlockFromLabel(label);
        }

        return false;
    }

    function moveCursorAboveCodeBlockFromLabelToLineEnd(label) {
        if (!label) return false;
        const pre = label.closest('pre');
        if (!pre) return false;
        if (pre.hasAttribute('data-mdw-front-matter')) {
            return focusFrontMatterAction(pre);
        }
        const selection = window.getSelection();
        if (!selection) return false;
        if (codeBlockGapManager.moveToGap(pre, 'up', selection, true)) {
            setCodeBlockLanguageNavSelection(null);
            return true;
        }

        let prevElement = getPreviousElementSibling(pre);
        if (prevElement && (prevElement.matches('[data-mdw-callout="true"]') || prevElement.querySelector('[data-mdw-callout="true"]'))) {
            prevElement = cursorManager._getCalloutBoundaryBlock(prevElement, 'up');
        }
        if (prevElement && prevElement.tagName === 'HR') {
            const newRange = document.createRange();
            newRange.selectNode(prevElement);
            selection.removeAllRanges();
            selection.addRange(newRange);
            setCodeBlockLanguageNavSelection(null);
            return true;
        }

        if (prevElement) {
            if (prevElement.tagName === 'PRE' && moveCursorToCodeBlockLastContentLineEnd(prevElement, selection)) {
                return true;
            }

            // 段落の行頭から←と同じく、ブロックの末尾へ。表は下の処理で右端に置く。
            if (!prevElement.classList.contains('md-table-wrapper') &&
                cursorManager.placeCursorAtBlockEnd(prevElement, selection)) {
                setCodeBlockLanguageNavSelection(null);
                editor.focus();
                return true;
            }

            const newRange = document.createRange();
            const lastNode = domUtils.getLastTextNode(prevElement);
            if (lastNode) {
                newRange.setStart(lastNode, lastNode.textContent.length);
            } else {
                if (prevElement.tagName === 'P') {
                    const hasText = (prevElement.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '').trim() !== '';
                    const hasBr = !!prevElement.querySelector('br');
                    if (!hasText && !hasBr) {
                        prevElement.appendChild(document.createElement('br'));
                    }
                }
                newRange.setStart(prevElement, prevElement.childNodes.length);
            }
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            setCodeBlockLanguageNavSelection(null);
            editor.focus();
            return true;
        }

        return false;
    }

    function moveCursorIntoCodeBlockFromToolbarTarget(target, selection) {
        if (!target) return false;
        const pre = target.closest ? target.closest('pre') : null;
        const code = pre ? pre.querySelector('code') : null;
        if (!pre || !code) return false;
        const sel = selection || window.getSelection();
        if (!sel) return false;
        if (cursorManager.setCodeBlockCursorOffset(code, sel, 0)) {
            return true;
        }
        const firstNode = domUtils.getFirstTextNode(code);
        const range = document.createRange();
        if (firstNode) {
            range.setStart(firstNode, 0);
        } else {
            range.setStart(code, 0);
        }
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
    }

    function isCaretNearBlockBottom(range, block) {
        if (!range || !block || !block.getBoundingClientRect) return false;
        const rects = range.getClientRects ? range.getClientRects() : null;
        const rect = rects && rects.length > 0 ? rects[0] : range.getBoundingClientRect();
        if (!rect) return false;
        const currentY = rect.bottom || (rect.y + rect.height) || 0;
        const blockRect = block.getBoundingClientRect();
        return currentY + 20 >= blockRect.bottom || (blockRect.bottom - currentY) < 40;
    }

    function isCaretNearBlockTop(range, block) {
        if (!range || !block || !block.getBoundingClientRect) return false;
        const rects = range.getClientRects ? range.getClientRects() : null;
        const rect = rects && rects.length > 0 ? rects[0] : range.getBoundingClientRect();
        if (!rect) return false;
        const currentY = rect.top || rect.y || 0;
        const blockRect = block.getBoundingClientRect();
        const lineHeight = rect.height || 16;
        return currentY <= blockRect.top + lineHeight || (currentY - blockRect.top) < 40;
    }

    // 先頭／末尾の表示行にいるかを行で判定する。isCaretNearBlockTop/Bottom の「端から 40px 以内」は
    // 1行の高さ（約 22px）では2行目まで含むため、隣のブロックへ出るときに行を飛ばす。
    function isCaretOnBlockEdgeLine(range, block, edge) {
        const lines = cursorManager._getVisualLinesForBlock(block);
        const caretRect = cursorManager._getVisualCaretRectForRange(range);
        if (lines.length === 0 || !caretRect) {
            return edge === 'top' ? isCaretNearBlockTop(range, block) : isCaretNearBlockBottom(range, block);
        }
        return cursorManager._isSameVisualLine(edge === 'top' ? lines[0] : lines[lines.length - 1], caretRect);
    }

    function isCaretOnLastVisualLine(range, block) {
        if (!range || !block || !block.getBoundingClientRect) return false;
        const rects = range.getClientRects ? range.getClientRects() : null;
        const rect = rects && rects.length > 0 ? rects[0] : range.getBoundingClientRect();
        if (!rect) return false;
        const blockRect = block.getBoundingClientRect();
        const lineHeight = rect.height || 16;
        const delta = blockRect.bottom - rect.bottom;
        return delta <= lineHeight;
    }

    function getCodeBlockLineInfoFromRange(range, codeBlock) {
        if (!range || !codeBlock) return null;
        try {
            const textForOffset = cursorManager.getCodeBlockText(codeBlock);
            const offset = getCodeBlockCursorOffset(codeBlock, range);
            if (offset !== null) {
                const { lines, currentLineIndex } = cursorManager.getCodeBlockLineInfo(textForOffset, offset);
                const lastLineIndex = getCodeBlockLastNavigableLineIndex(lines, textForOffset);
                const totalLines = lastLineIndex + 1;
                const clampedIndex = Math.min(currentLineIndex, lastLineIndex);
                return { currentLineIndex: clampedIndex, totalLines, hasLineBelow: clampedIndex < totalLines - 1 };
            }
            const isInCode = (node) => node === codeBlock || (node && codeBlock.contains(node));
            let effectiveRange = range;
            if (!isInCode(range.startContainer) && !isInCode(range.endContainer)) {
                const endRange = document.createRange();
                endRange.selectNodeContents(codeBlock);
                endRange.collapse(false);
                effectiveRange = endRange;
            }
            const fullText = (codeBlock.innerText !== undefined ? codeBlock.innerText : codeBlock.textContent) || '';
            const lines = fullText.split('\n');
            const lastLineIndex = getCodeBlockLastNavigableLineIndex(lines, fullText);
            const totalLines = lastLineIndex + 1;
            const beforeRange = document.createRange();
            beforeRange.selectNodeContents(codeBlock);
            beforeRange.setEnd(effectiveRange.startContainer, effectiveRange.startOffset);
            const beforeText = beforeRange.toString();
            let currentLineIndex = beforeText.split('\n').length - 1;
            if (totalLines <= 0) {
                return { currentLineIndex: 0, totalLines: 0, hasLineBelow: false };
            }
            if (currentLineIndex > lastLineIndex) {
                currentLineIndex = lastLineIndex;
            }
            return { currentLineIndex, totalLines, hasLineBelow: currentLineIndex < totalLines - 1 };
        } catch (e) {
            return null;
        }
    }

    function getCaretRangeFromPoint(x, y) {
        if (document.caretRangeFromPoint) {
            return document.caretRangeFromPoint(x, y);
        }
        if (document.caretPositionFromPoint) {
            const pos = document.caretPositionFromPoint(x, y);
            if (pos) {
                const r = document.createRange();
                r.setStart(pos.offsetNode, pos.offset);
                r.collapse(true);
                return r;
            }
        }
        return null;
    }

    function isEditorLevelWhitespaceTextNode(node) {
        if (!node || node.nodeType !== Node.TEXT_NODE || node.parentElement !== editor) {
            return false;
        }
        const text = (node.textContent || '').replace(/[\u200B\u2060\u00A0\uFEFF]/g, '');
        return text.trim() === '';
    }

    function isEditorRootTextRange(range) {
        const node = range && range.startContainer;
        return !!(node && node.nodeType === Node.TEXT_NODE &&
            node.parentElement === editor && !isEditorLevelWhitespaceTextNode(node));
    }

    function createCollapsedRangeAtElementBoundary(element, boundary = 'start') {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }
        if (element.getAttribute?.('contenteditable') === 'false' && element.parentNode) {
            const range = document.createRange();
            if (boundary === 'end') {
                range.setStartAfter(element);
            } else {
                range.setStartBefore(element);
            }
            range.collapse(true);
            return range;
        }
        if (element.matches('[data-mdw-callout="true"]') || element.querySelector('[data-mdw-callout="true"]')) {
            element = cursorManager._getCalloutBoundaryBlock(element, boundary === 'end' ? 'up' : 'down');
        }
        const range = document.createRange();
        // Code-block controls precede the editable code in the DOM. A gap
        // click must land in the code rather than its language label.
        if (element.tagName === 'PRE' && element.querySelector('code')) {
            element = element.querySelector('code');
        } else if (element.classList.contains('md-table-wrapper')) {
            // The wrapper's edge anchors reject text input. Gap clicks farther
            // from the table should use an editable cell boundary instead.
            const cells = Array.from(element.querySelectorAll('td, th'));
            if (cells.length) {
                element = boundary === 'end' ? cells[cells.length - 1] : cells[0];
            }
        }
        if (boundary === 'end') {
            const lastTextNode = domUtils.getLastTextNode(element);
            if (lastTextNode) {
                range.setStart(lastTextNode, (lastTextNode.textContent || '').length);
            } else {
                range.selectNodeContents(element);
                range.collapse(false);
                return range;
            }
        } else {
            // リスト先頭境界は、LI/checkbox内のテキスト先頭に正規化する
            if (element.tagName === 'UL' || element.tagName === 'OL') {
                const firstLi = Array.from(element.children).find(
                    child => child && child.tagName === 'LI'
                );
                if (firstLi) {
                    if (hasCheckboxAtStart(firstLi)) {
                        let textNode = getFirstDirectTextNodeAfterCheckbox(firstLi);
                        if (!textNode) {
                            const checkbox = firstLi.querySelector(':scope > input[type="checkbox"]');
                            if (checkbox) {
                                const anchorNode = document.createTextNode('');
                                const firstSublist = Array.from(firstLi.children).find(
                                    child => child.tagName === 'UL' || child.tagName === 'OL'
                                );
                                if (firstSublist) {
                                    firstLi.insertBefore(anchorNode, firstSublist);
                                } else {
                                    const nextNode = checkbox.nextSibling;
                                    if (nextNode) {
                                        firstLi.insertBefore(anchorNode, nextNode);
                                    } else {
                                        firstLi.appendChild(anchorNode);
                                    }
                                }
                                textNode = anchorNode;
                            }
                        }
                        if (textNode) {
                            range.setStart(textNode, getCheckboxTextMinOffset(firstLi));
                            range.collapse(true);
                            return range;
                        }
                    } else {
                        const firstTextNodeInLi = getFirstDirectTextNode(firstLi) || getLastDirectTextNode(firstLi);
                        if (firstTextNodeInLi) {
                            const text = firstTextNodeInLi.textContent || '';
                            let startOffset = 0;
                            while (startOffset < text.length && /[\u200B\u2060\uFEFF]/.test(text[startOffset])) {
                                startOffset++;
                            }
                            range.setStart(firstTextNodeInLi, startOffset);
                            range.collapse(true);
                            return range;
                        }
                    }
                }
            }

            const firstTextNode = domUtils.getFirstTextNode(element);
            if (firstTextNode) {
                const text = firstTextNode.textContent || '';
                let startOffset = 0;
                while (startOffset < text.length && /[\u200B\u2060\uFEFF]/.test(text[startOffset])) {
                    startOffset++;
                }
                range.setStart(firstTextNode, startOffset);
            } else {
                range.selectNodeContents(element);
                range.collapse(true);
                return range;
            }
        }
        range.collapse(true);
        return range;
    }

    function getNearestBlockBoundaryRangeByY(y) {
        const blocks = Array.from(editor.children || []).filter((child) => {
            if (!child || child.nodeType !== Node.ELEMENT_NODE) return false;
            if (child.getAttribute && child.getAttribute('data-exclude-from-markdown') === 'true') return false;
            return true;
        });
        if (blocks.length === 0) {
            return null;
        }

        let previousBlock = null;
        let nextBlock = null;

        for (const block of blocks) {
            const rect = block.getBoundingClientRect();
            if (y < rect.top) {
                nextBlock = block;
                break;
            }
            previousBlock = block;
            if (y <= rect.bottom) {
                const centerY = rect.top + rect.height / 2;
                const boundary = y <= centerY ? 'start' : 'end';
                return createCollapsedRangeAtElementBoundary(block, boundary);
            }
        }

        if (!previousBlock) {
            return createCollapsedRangeAtElementBoundary(blocks[0], 'start');
        }
        if (!nextBlock) {
            return createCollapsedRangeAtElementBoundary(previousBlock, 'end');
        }

        const previousRect = previousBlock.getBoundingClientRect();
        const nextRect = nextBlock.getBoundingClientRect();
        const distToPrev = Math.abs(y - previousRect.bottom);
        const distToNext = Math.abs(nextRect.top - y);
        return distToPrev <= distToNext
            ? createCollapsedRangeAtElementBoundary(previousBlock, 'end')
            : createCollapsedRangeAtElementBoundary(nextBlock, 'start');
    }

    function getCodeBlockForAboveGapClick(y) {
        if (!Number.isFinite(y)) return null;
        const pre = Array.from(editor.children || []).find(child =>
            child.tagName === 'PRE' && child.querySelector('code') && !codeBlockGapManager.isEditorUi(child));
        if (!pre || y >= pre.getBoundingClientRect().top) return null;

        // Only the document's leading code block needs an input line above it.
        // An untouched gap from a previous click can be reused at that boundary.
        const previous = codeBlockGapManager.adjacentNode(pre, 'up');
        if (!previous) return pre;
        if (previous.nodeType === Node.ELEMENT_NODE &&
            previous.getAttribute('data-mdw-code-gap') === 'true' &&
            codeBlockGapManager.isEmpty(previous) &&
            !codeBlockGapManager.adjacentNode(previous, 'up')) {
            return pre;
        }
        return null;
    }

    function getCodeBlockForBelowGapClick(y) {
        if (!Number.isFinite(y)) {
            return null;
        }

        const blocks = Array.from(editor.children || []).filter((child) => {
            if (!child || child.nodeType !== Node.ELEMENT_NODE) return false;
            if (child.getAttribute && child.getAttribute('data-exclude-from-markdown') === 'true') return false;
            return true;
        });
        if (blocks.length === 0) {
            return null;
        }

        let previousBlock = null;
        for (const block of blocks) {
            const rect = block.getBoundingClientRect();
            if (y < rect.top) {
                break;
            }
            previousBlock = block;
            if (y <= rect.bottom) {
                if (block.tagName !== 'PRE' || !block.querySelector('code')) {
                    return null;
                }
                const bottomTolerancePx = Math.max(2, Math.min(14, (rect.height || 0) * 0.18));
                return y >= rect.bottom - bottomTolerancePx ? block : null;
            }
        }

        if (previousBlock && previousBlock.tagName === 'PRE' && previousBlock.querySelector('code')) {
            return previousBlock;
        }

        return null;
    }

    function hasMeaningfulTextContent(value) {
        if (typeof value !== 'string') return false;
        const raw = String(value);
        const hasPlaceholderSignal =
            /&ZeroWidthSpace;/i.test(raw) ||
            /[\u200B\u2060\uFEFF]/.test(raw);
        const normalized = raw
            .replace(/&ZeroWidthSpace;/gi, '')
            .replace(/[\u200B\u2060\u00A0\uFEFF]/g, '')
            .trim();
        if (hasPlaceholderSignal && normalized.replace(/["']/g, '').trim() === '') {
            return false;
        }
        return normalized !== '';
    }

    function listHasDirectListItems(listElement) {
        if (!listElement || (listElement.tagName !== 'UL' && listElement.tagName !== 'OL')) {
            return false;
        }
        return Array.from(listElement.children || []).some(
            (child) => child && child.tagName === 'LI'
        );
    }

    function cleanupEmptyListContainers(preserveSelection = true) {
        const emptyLists = Array.from(editor.querySelectorAll('ul, ol')).filter(
            (list) => !listHasDirectListItems(list)
        );
        if (emptyLists.length === 0) {
            return false;
        }

        const selection = preserveSelection ? window.getSelection() : null;
        const currentRange = (selection && selection.rangeCount > 0)
            ? selection.getRangeAt(0).cloneRange()
            : null;

        let focusEmptyList = null;
        if (currentRange) {
            const focusElement = currentRange.startContainer.nodeType === Node.ELEMENT_NODE
                ? currentRange.startContainer
                : currentRange.startContainer.parentElement;
            const closestList = focusElement && focusElement.closest
                ? focusElement.closest('ul, ol')
                : null;
            if (closestList && emptyLists.includes(closestList)) {
                focusEmptyList = closestList;
            }
        }

        let fallbackRange = null;
        if (focusEmptyList) {
            const nextElement = focusEmptyList.nextElementSibling;
            const prevElement = focusEmptyList.previousElementSibling;
            if (nextElement && editor.contains(nextElement)) {
                fallbackRange = createCollapsedRangeAtElementBoundary(nextElement, 'start');
            } else if (prevElement && editor.contains(prevElement)) {
                fallbackRange = createCollapsedRangeAtElementBoundary(prevElement, 'end');
            } else {
                const parent = focusEmptyList.parentElement;
                if (parent && parent !== editor && editor.contains(parent)) {
                    fallbackRange = createCollapsedRangeAtElementBoundary(parent, 'end');
                }
            }
        }

        emptyLists.forEach((list) => list.remove());

        if (!preserveSelection || !selection) {
            return true;
        }

        const hasValidSelection = selection.rangeCount > 0 &&
            editor.contains(selection.getRangeAt(0).commonAncestorContainer);
        if (hasValidSelection) {
            return true;
        }

        if (fallbackRange) {
            applySelectionRange(selection, fallbackRange);
            return true;
        }

        if (editor.childNodes.length === 0) {
            const p = document.createElement('p');
            p.appendChild(document.createElement('br'));
            editor.appendChild(p);
            const range = document.createRange();
            range.setStart(p, 0);
            range.collapse(true);
            applySelectionRange(selection, range);
            return true;
        }

        const firstElement = Array.from(editor.childNodes || []).find(
            (node) => node && node.nodeType === Node.ELEMENT_NODE
        );
        if (firstElement) {
            const range = createCollapsedRangeAtElementBoundary(firstElement, 'start');
            if (range) {
                applySelectionRange(selection, range);
                return true;
            }
        }

        const range = document.createRange();
        range.setStart(editor, 0);
        range.collapse(true);
        applySelectionRange(selection, range);
        return true;
    }

    function getClosestBlockElement(node) {
        let current = node && node.nodeType === Node.ELEMENT_NODE
            ? node
            : (node ? node.parentElement : null);
        while (current && current !== editor) {
            if (domUtils.isBlockElement(current)) {
                return current;
            }
            current = current.parentElement;
        }
        return null;
    }

    function getTopLevelLineContainer(node) {
        let current = node && node.nodeType === Node.ELEMENT_NODE
            ? node
            : (node ? node.parentElement : null);
        while (current && current !== editor && current.parentElement && current.parentElement !== editor) {
            current = current.parentElement;
        }
        if (!current || current === editor) return null;
        return current.parentElement === editor ? current : null;
    }

    function getCtrlKLineContainer(node) {
        const editingRoot = domUtils.getEditingRoot(node);
        const closestBlock = getClosestBlockElement(node);
        const tableCell =
            domUtils.getParentElement(node, 'TD') ||
            domUtils.getParentElement(node, 'TH');

        // Inside table cells, never escalate the kill scope to the table wrapper.
        // Prefer the closest block inside the cell; otherwise treat the cell itself as the boundary.
        if (tableCell) {
            if (closestBlock && tableCell.contains(closestBlock)) {
                return closestBlock;
            }
            return tableCell;
        }

        if (closestBlock && closestBlock !== editingRoot) return closestBlock;
        return editingRoot !== editor ? editingRoot.firstElementChild : getTopLevelLineContainer(node);
    }

    function getNearestTopLevelElementFromIndex(nodes, startIndex, step, includeText = false) {
        if (!nodes || !Number.isFinite(startIndex) || !step) return null;
        for (let i = startIndex; i >= 0 && i < nodes.length; i += step) {
            const node = nodes[i];
            if (!node) continue;
            if (node.nodeType === Node.ELEMENT_NODE) {
                if (node.matches('[data-exclude-from-markdown="true"], [aria-hidden="true"]')) continue;
                return node;
            }
            if (node.nodeType === Node.TEXT_NODE) {
                const normalized = (node.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '');
                if (normalized !== '') {
                    return includeText ? node : null;
                }
                continue;
            }
        }
        return null;
    }

    function getCtrlKLineContainerFromRange(range) {
        if (!range) return null;
        const container = range.startContainer;
        const editingRoot = domUtils.getEditingRoot(container);
        const nodes = editingRoot ? editingRoot.childNodes : null;
        if (!nodes) return null;

        if (container === editingRoot && container.nodeType === Node.ELEMENT_NODE) {
            return getNearestTopLevelElementFromIndex(nodes, range.startOffset, 1, true) ||
                getNearestTopLevelElementFromIndex(nodes, range.startOffset - 1, -1, true);
        }

        if (container && container.nodeType === Node.TEXT_NODE && container.parentElement === editingRoot) {
            const text = container.textContent || '';
            if (/[^\u200B\u2060\uFEFF\s]/u.test(text)) return container;
            const textIndex = Array.prototype.indexOf.call(nodes, container);
            if (textIndex !== -1) {
                const preferForward = range.startOffset >= text.length;
                if (preferForward) {
                    return getNearestTopLevelElementFromIndex(nodes, textIndex + 1, 1) ||
                        getNearestTopLevelElementFromIndex(nodes, textIndex - 1, -1);
                }
                return getNearestTopLevelElementFromIndex(nodes, textIndex - 1, -1) ||
                    getNearestTopLevelElementFromIndex(nodes, textIndex + 1, 1);
            }
        }

        return getCtrlKLineContainer(container);
    }

    function isRangeAtTopLevelBoundaryBeforeBlock(range, block) {
        if (!range || !block || !range.collapsed || !editor || block.parentElement !== domUtils.getEditingRoot(block)) {
            return false;
        }
        const editingRoot = domUtils.getEditingRoot(block);
        const nodes = editingRoot.childNodes || [];
        const blockIndex = Array.prototype.indexOf.call(nodes, block);
        if (blockIndex === -1) return false;

        if (range.startContainer === editingRoot) {
            return range.startOffset === blockIndex;
        }

        if (range.startContainer && range.startContainer.nodeType === Node.TEXT_NODE && range.startContainer.parentElement === editingRoot) {
            const textNode = range.startContainer;
            const text = textNode.textContent || '';
            const textIndex = Array.prototype.indexOf.call(nodes, textNode);
            if (textIndex === -1) return false;
            const normalized = text.replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '');
            if (normalized !== '') return false;

            const nextElement = getNearestTopLevelElementFromIndex(nodes, textIndex + 1, 1);
            return nextElement === block && range.startOffset >= text.length;
        }

        return false;
    }

    function getNearestTextRectForBlockClickByY(blockElement, y, x = null) {
        if (!blockElement || blockElement.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }

        const walker = document.createTreeWalker(
            blockElement,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode(node) {
                    if (!node || node.nodeType !== Node.TEXT_NODE) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    if (!hasMeaningfulTextContent(node.textContent || '')) {
                        return NodeFilter.FILTER_REJECT;
                    }

                    let parent = node.parentElement;
                    while (parent && parent !== blockElement) {
                        if (blockElement.tagName === 'LI' && (parent.tagName === 'UL' || parent.tagName === 'OL')) {
                            return NodeFilter.FILTER_REJECT;
                        }
                        if (parent.getAttribute) {
                            if (parent.getAttribute('data-exclude-from-markdown') === 'true' ||
                                parent.getAttribute('contenteditable') === 'false' ||
                                parent.getAttribute('aria-hidden') === 'true') {
                                return NodeFilter.FILTER_REJECT;
                            }
                        }
                        parent = parent.parentElement;
                    }
                    return NodeFilter.FILTER_ACCEPT;
                }
            },
            false
        );

        const hasX = Number.isFinite(x);
        let bestMatch = null;
        let bestMetrics = null;
        let textNode;
        while (textNode = walker.nextNode()) {
            const textRange = document.createRange();
            textRange.selectNodeContents(textNode);
            const rects = textRange.getClientRects ? Array.from(textRange.getClientRects()) : [];
            if (rects.length === 0 && textRange.getBoundingClientRect) {
                const fallbackRect = textRange.getBoundingClientRect();
                if (fallbackRect) {
                    rects.push(fallbackRect);
                }
            }

            for (const rect of rects) {
                if (!rect || rect.width <= 0 || rect.height <= 0 || !Number.isFinite(rect.right)) {
                    continue;
                }
                const verticalOutsideDistance = y < rect.top
                    ? rect.top - y
                    : (y > rect.bottom ? y - rect.bottom : 0);
                const centerDistance = Math.abs((rect.top + rect.bottom) / 2 - y);
                const horizontalOutsideDistance = hasX
                    ? (x < rect.left ? rect.left - x : (x > rect.right ? x - rect.right : 0))
                    : 0;
                const horizontalCenterDistance = hasX
                    ? Math.abs((rect.left + rect.right) / 2 - x)
                    : 0;
                const metrics = {
                    verticalOutsideDistance,
                    centerDistance,
                    horizontalOutsideDistance,
                    horizontalCenterDistance
                };

                let isBetter = !bestMatch;
                if (!isBetter && bestMetrics) {
                    isBetter = metrics.verticalOutsideDistance < bestMetrics.verticalOutsideDistance;
                }
                if (!isBetter && bestMetrics &&
                    metrics.verticalOutsideDistance === bestMetrics.verticalOutsideDistance) {
                    isBetter = metrics.centerDistance < bestMetrics.centerDistance;
                }
                if (!isBetter && hasX && bestMetrics &&
                    metrics.verticalOutsideDistance === bestMetrics.verticalOutsideDistance &&
                    metrics.centerDistance === bestMetrics.centerDistance) {
                    isBetter = metrics.horizontalOutsideDistance < bestMetrics.horizontalOutsideDistance;
                }
                if (!isBetter && hasX && bestMetrics &&
                    metrics.verticalOutsideDistance === bestMetrics.verticalOutsideDistance &&
                    metrics.centerDistance === bestMetrics.centerDistance &&
                    metrics.horizontalOutsideDistance === bestMetrics.horizontalOutsideDistance) {
                    isBetter = metrics.horizontalCenterDistance < bestMetrics.horizontalCenterDistance;
                }
                if (!isBetter && bestMatch && bestMetrics &&
                    metrics.verticalOutsideDistance === bestMetrics.verticalOutsideDistance &&
                    metrics.centerDistance === bestMetrics.centerDistance &&
                    (!hasX || (
                        metrics.horizontalOutsideDistance === bestMetrics.horizontalOutsideDistance &&
                        metrics.horizontalCenterDistance === bestMetrics.horizontalCenterDistance
                    )) &&
                    rect.right > bestMatch.rect.right) {
                    isBetter = true;
                }

                if (isBetter) {
                    bestMatch = {
                        textNode,
                        rect
                    };
                    bestMetrics = metrics;
                }
            }
        }

        return bestMatch;
    }

    function isCollapsedRangeInsideBlock(range, blockElement) {
        if (!range || !range.collapsed || !blockElement) {
            return false;
        }
        const container = range.startContainer;
        return !!container && (container === blockElement || blockElement.contains(container));
    }

    function getCaretRectFromRange(range) {
        if (!range) return null;
        const rectFromManager = cursorManager && typeof cursorManager._getCaretRect === 'function'
            ? cursorManager._getCaretRect(range)
            : null;
        if (rectFromManager &&
            Number.isFinite(rectFromManager.top) &&
            Number.isFinite(rectFromManager.bottom)) {
            return rectFromManager;
        }
        const rects = range.getClientRects ? range.getClientRects() : null;
        if (rects && rects.length > 0) {
            return rects[0];
        }
        return range.getBoundingClientRect ? range.getBoundingClientRect() : null;
    }

    function isRangeVerticallyAlignedWithRect(range, rect) {
        if (!range || !rect) return false;
        if (!Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) return false;
        const caretRect = getCaretRectFromRange(range);
        if (!caretRect ||
            !Number.isFinite(caretRect.top) ||
            !Number.isFinite(caretRect.bottom)) {
            return true;
        }
        const caretCenterY = (caretRect.top + caretRect.bottom) / 2;
        const rectCenterY = (rect.top + rect.bottom) / 2;
        const tolerance = Math.max(6, (rect.height || 0) * 0.75);
        return Math.abs(caretCenterY - rectCenterY) <= tolerance;
    }

    function createRightSideLineEndRangeFromTextMatch(blockElement, textMatch) {
        if (!blockElement || !textMatch || !textMatch.rect) {
            return null;
        }
        const rect = textMatch.rect;
        if (!Number.isFinite(rect.left) ||
            !Number.isFinite(rect.right) ||
            !Number.isFinite(rect.top) ||
            !Number.isFinite(rect.bottom)) {
            return null;
        }

        const minProbeX = rect.left + 0.5;
        const outsideProbePx = Math.max(2, Math.min(8, (rect.width || 0) * 0.2));
        const probeY = rect.top + Math.max(1, Math.min((rect.height || 0) * 0.5, Math.max(1, (rect.height || 0) - 1)));
        const rawProbeXs = [
            rect.right + outsideProbePx,
            rect.right + 2,
            rect.right + 1,
            rect.right - 1,
            rect.right - 2,
            rect.right - 4,
            rect.left + (rect.width || 0) * 0.95,
            rect.left + (rect.width || 0) * 0.85
        ];
        const probeXs = Array.from(new Set(rawProbeXs
            .filter((value) => Number.isFinite(value))
            .map((value) => Math.max(minProbeX, value))));

        let bestRange = null;

        for (const probeX of probeXs) {
            const candidateRange = getCaretRangeFromPoint(probeX, probeY);
            if (!isCollapsedRangeInsideBlock(candidateRange, blockElement)) {
                continue;
            }
            if (!isRangeVerticallyAlignedWithRect(candidateRange, rect)) {
                continue;
            }
            if (!bestRange) {
                bestRange = candidateRange.cloneRange();
                continue;
            }
            try {
                if (candidateRange.compareBoundaryPoints(Range.START_TO_START, bestRange) > 0) {
                    bestRange = candidateRange.cloneRange();
                }
            } catch (_error) {
                // Keep the current best range when boundary comparison is unavailable.
            }
        }

        if (bestRange) {
            return bestRange;
        }

        if (textMatch.textNode && textMatch.textNode.nodeType === Node.TEXT_NODE) {
            const fallbackRange = document.createRange();
            fallbackRange.setStart(textMatch.textNode, (textMatch.textNode.textContent || '').length);
            fallbackRange.collapse(true);
            return fallbackRange;
        }
        return null;
    }

    function isSupportedBlockForLooseSideClick(blockElement) {
        if (!blockElement || blockElement === editor || blockElement.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }
        if (domUtils.getParentElement(blockElement, 'TD') || domUtils.getParentElement(blockElement, 'TH')) {
            return false;
        }
        const tag = blockElement.tagName;
        return tag === 'P' || tag === 'LI' || tag === 'DIV' || tag === 'BLOCKQUOTE' || /^H[1-6]$/.test(tag);
    }

    function getVerticalDistanceScoreForBlock(blockElement, y) {
        if (!blockElement || !Number.isFinite(y) || !blockElement.getBoundingClientRect) {
            return Number.POSITIVE_INFINITY;
        }
        const rect = blockElement.getBoundingClientRect();
        if (!rect || (!rect.width && !rect.height)) {
            return Number.POSITIVE_INFINITY;
        }
        const verticalOutsideDistance = y < rect.top
            ? rect.top - y
            : (y > rect.bottom ? y - rect.bottom : 0);
        const centerDistance = Math.abs((rect.top + rect.bottom) / 2 - y);
        return verticalOutsideDistance * 1000 + centerDistance;
    }

    function pickCloserSupportedBlockByY(currentBlock, candidateBlock, y) {
        if (!isSupportedBlockForLooseSideClick(candidateBlock)) {
            return currentBlock;
        }
        if (!isSupportedBlockForLooseSideClick(currentBlock)) {
            return candidateBlock;
        }
        const currentScore = getVerticalDistanceScoreForBlock(currentBlock, y);
        const candidateScore = getVerticalDistanceScoreForBlock(candidateBlock, y);
        return candidateScore < currentScore ? candidateBlock : currentBlock;
    }

    function getNearestSupportedBlockForLooseSideByY(y) {
        if (!Number.isFinite(y)) {
            return null;
        }
        let bestBlock = null;
        for (const child of Array.from(editor.children || [])) {
            if (!isSupportedBlockForLooseSideClick(child)) {
                continue;
            }
            bestBlock = pickCloserSupportedBlockByY(bestBlock, child, y);
        }
        return bestBlock;
    }

    function resolveBlockForLooseSideTextClick(y, clickedElement, pointRange) {
        if (!clickedElement) {
            return null;
        }

        const isEditorGapClick = clickedElement === editor;
        if (isEditorGapClick && isEditorRootTextRange(pointRange)) {
            return null;
        }
        if (!isEditorGapClick &&
            (domUtils.getParentElement(clickedElement, 'TD') || domUtils.getParentElement(clickedElement, 'TH'))) {
            return null;
        }

        let blockElement = isEditorGapClick ? null : getClosestBlockElement(clickedElement);
        if ((!blockElement || blockElement === editor) && pointRange && pointRange.startContainer) {
            const pointContainer = pointRange.startContainer;
            if (pointContainer === editor && editor && editor.childNodes) {
                const nodes = editor.childNodes;
                const offset = Math.max(0, Math.min(pointRange.startOffset, nodes.length));
                const nextBlock = getNearestTopLevelElementFromIndex(nodes, offset, 1);
                const prevBlock = getNearestTopLevelElementFromIndex(nodes, offset - 1, -1);
                blockElement = pickCloserSupportedBlockByY(nextBlock, prevBlock, y);
            } else {
                blockElement = getClosestBlockElement(pointContainer);
            }
        }
        if ((!blockElement || blockElement === editor) && isEditorGapClick) {
            blockElement = getNearestSupportedBlockForLooseSideByY(y);
        }
        if (!isSupportedBlockForLooseSideClick(blockElement)) {
            return null;
        }

        const pointContainer = pointRange && pointRange.startContainer ? pointRange.startContainer : null;
        if (!isEditorGapClick &&
            pointContainer &&
            pointContainer !== editor &&
            pointContainer !== blockElement &&
            !blockElement.contains(pointContainer)) {
            return null;
        }

        return blockElement;
    }

    function createLeftSideLineStartRangeFromTextMatch(blockElement, textMatch) {
        if (!blockElement || !textMatch || !textMatch.rect) {
            return null;
        }
        const rect = textMatch.rect;
        if (!Number.isFinite(rect.left) ||
            !Number.isFinite(rect.right) ||
            !Number.isFinite(rect.top) ||
            !Number.isFinite(rect.bottom)) {
            return null;
        }

        const minProbeX = rect.left + 0.5;
        const maxProbeX = rect.right - 0.5;
        const probeY = rect.top + Math.max(1, Math.min((rect.height || 0) * 0.5, Math.max(1, (rect.height || 0) - 1)));
        const rawProbeXs = [
            rect.left + 1,
            rect.left + 2,
            rect.left + 4,
            rect.left + (rect.width || 0) * 0.05,
            rect.left + (rect.width || 0) * 0.15
        ];
        const probeXs = Array.from(new Set(rawProbeXs
            .filter((value) => Number.isFinite(value))
            .map((value) => Math.max(minProbeX, Math.min(maxProbeX, value)))));

        for (const probeX of probeXs) {
            const candidateRange = getCaretRangeFromPoint(probeX, probeY);
            if (!isCollapsedRangeInsideBlock(candidateRange, blockElement)) {
                continue;
            }
            if (!isRangeVerticallyAlignedWithRect(candidateRange, rect)) {
                continue;
            }
            return candidateRange;
        }

        if (textMatch.textNode && textMatch.textNode.nodeType === Node.TEXT_NODE) {
            const fallbackRange = document.createRange();
            fallbackRange.setStart(textMatch.textNode, 0);
            fallbackRange.collapse(true);
            return fallbackRange;
        }
        return null;
    }

    function getLooseLeftSideTextClickRange(x, y, clickedElement, pointRange) {
        const blockElement = resolveBlockForLooseSideTextClick(y, clickedElement, pointRange);
        if (!blockElement) {
            return null;
        }
        if (blockElement.querySelector && blockElement.querySelector('code:not(pre code)')) {
            return null;
        }

        const nearestTextMatch = getNearestTextRectForBlockClickByY(blockElement, y, x);
        if (!nearestTextMatch || !nearestTextMatch.rect) {
            return null;
        }
        const nearestTextRect = nearestTextMatch.rect;

        const rectWidth = Math.max(0, nearestTextRect.width || 0);
        // Treat only near/outside-left clicks as loose-side clicks; keep normal text clicks native.
        const leftSideTolerancePx = 1.5;
        if (x > nearestTextRect.left + leftSideTolerancePx) {
            return null;
        }

        const rightSideGuardPx = Math.max(1, Math.min(6, rectWidth * 0.3));
        if (x >= nearestTextRect.right - rightSideGuardPx) {
            return null;
        }

        const lineStartRange = createLeftSideLineStartRangeFromTextMatch(blockElement, nearestTextMatch);
        if (lineStartRange) {
            return lineStartRange;
        }
        return createCollapsedRangeAtElementBoundary(blockElement, 'start');
    }

    function getLooseRightSideTextClickRange(x, y, clickedElement, pointRange) {
        const blockElement = resolveBlockForLooseSideTextClick(y, clickedElement, pointRange);
        if (!blockElement) {
            return null;
        }
        if (blockElement.querySelector && blockElement.querySelector('code:not(pre code)')) {
            return null;
        }
        const tag = blockElement.tagName;

        const nearestTextMatch = getNearestTextRectForBlockClickByY(blockElement, y, x);
        if (!nearestTextMatch || !nearestTextMatch.rect) {
            return null;
        }
        const nearestTextRect = nearestTextMatch.rect;

        const rectWidth = Math.max(0, nearestTextRect.width || 0);
        // Treat only near/outside-right clicks as loose-side clicks; keep normal text clicks native.
        const rightSideTolerancePx = 1.5;
        if (x < nearestTextRect.right - rightSideTolerancePx) {
            return null;
        }

        const rightHalfThreshold = nearestTextRect.left + rectWidth * 0.6;
        if (x < rightHalfThreshold) {
            return null;
        }

        const leftSideGuardPx = Math.max(1, Math.min(6, rectWidth * 0.3));
        if (x <= nearestTextRect.left + leftSideGuardPx) {
            return null;
        }

        if (tag === 'LI') {
            const lastDirectTextNode = getLastMeaningfulDirectTextNode(blockElement) || getLastDirectTextNode(blockElement);
            if (lastDirectTextNode) {
                const range = document.createRange();
                range.setStart(lastDirectTextNode, (lastDirectTextNode.textContent || '').length);
                range.collapse(true);
                return range;
            }
        }

        const lineEndRange = createRightSideLineEndRangeFromTextMatch(blockElement, nearestTextMatch);
        if (lineEndRange) {
            return lineEndRange;
        }

        return createCollapsedRangeAtElementBoundary(blockElement, 'end');
    }

    function isInlineCodeNode(node) {
        if (!node || node.nodeType !== Node.ELEMENT_NODE || node.tagName !== 'CODE') {
            return false;
        }
        if (node.classList?.contains('mdw-opaque-source') || node.getAttribute?.('contenteditable') === 'false') {
            return false;
        }
        return !domUtils.getParentElement(node, 'PRE');
    }

    // The inline-code edge a collapsed range sits on: inside the code at its
    // first/last character, or just outside it (the adjacent end of a text
    // node, a caret anchor, or an element boundary next to the code).
    function getInlineCodeEdgeAtRange(range) {
        const container = range.startContainer;
        const offset = range.startOffset;
        const isBoundaryOnly = (text) => text.replace(/[\u200B\u2060\uFEFF]/g, '') === '';
        const isBoundaryText = (node) => !!node && node.nodeType === Node.TEXT_NODE &&
            isBoundaryOnly(node.textContent || '');

        const code = domUtils.getParentElement(container, 'CODE');
        if (isInlineCodeNode(code)) {
            try {
                const before = document.createRange();
                before.selectNodeContents(code);
                before.setEnd(container, offset);
                const after = document.createRange();
                after.selectNodeContents(code);
                after.setStart(container, offset);
                const atStart = isBoundaryOnly(before.toString());
                const atEnd = isBoundaryOnly(after.toString());
                if (atStart && atEnd && domUtils.getTextWithoutCaretAnchors(code) === '') {
                    return { code, side: 'empty' };
                }
                if (atStart && !atEnd) return { code, side: 'start' };
                if (atEnd && !atStart) return { code, side: 'end' };
            } catch (_error) {
                return null;
            }
            return null;
        }

        let prev = null;
        let next = null;
        if (container.nodeType === Node.TEXT_NODE) {
            const text = container.textContent || '';
            if (isBoundaryOnly(text.slice(0, offset))) prev = container.previousSibling;
            if (isBoundaryOnly(text.slice(offset))) next = container.nextSibling;
        } else if (container.nodeType === Node.ELEMENT_NODE) {
            prev = container.childNodes[offset - 1] || null;
            next = container.childNodes[offset] || null;
            if (isBoundaryText(prev)) prev = prev.previousSibling;
            if (isBoundaryText(next)) next = next.nextSibling;
        }
        if (isInlineCodeNode(next)) return { code: next, side: 'start' };
        if (isInlineCodeNode(prev)) return { code: prev, side: 'end' };
        return null;
    }

    // Resolve clicks on the code box and its surrounding whitespace, even
    // when the browser reports the same native caret for both positions.
    function placeCaretAtInlineCodeAfterClick(x, y) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) {
            return false;
        }
        const currentRange = selection.getRangeAt(0);
        if (!editor.contains(currentRange.startContainer)) {
            return false;
        }

        const pointRange = getCaretRangeFromPoint(x, y);
        const clickedCode = document.elementFromPoint(x, y)?.closest('code');
        const edge = isInlineCodeNode(clickedCode) && domUtils.getTextWithoutCaretAnchors(clickedCode) === ''
            ? { code: clickedCode, side: 'empty' }
            : (pointRange && pointRange.collapsed ? getInlineCodeEdgeAtRange(pointRange) : null);
        if (!edge || !editor.contains(edge.code)) {
            return false;
        }
        const { code, side } = edge;
        if (code.closest('[contenteditable="false"]')) {
            return false;
        }
        // Leave placements that other click handling moved to another block.
        const lineBlock = code.closest('td, th') || getClosestBlockElement(code);
        if (!lineBlock || !lineBlock.contains(currentRange.startContainer)) {
            return false;
        }

        // Empty code has no text rectangle, and Chromium may resolve clicks
        // on its atomic left marker to an outside caret. Use the visible box
        // to distinguish its interior from the surrounding line's whitespace.
        if (domUtils.getTextWithoutCaretAnchors(code) === '') {
            const rect = code.getBoundingClientRect();
            if (!rect || y < rect.top || y > rect.bottom) return false;
            if (x < rect.left) {
                return cursorManager._placeCursorBeforeInlineCodeElement(code, selection);
            }
            if (x > rect.right) {
                return cursorManager._placeCursorAfterInlineCodeElement(code, selection);
            }
            return cursorManager._placeCursorInsideInlineCodeStart(code, selection);
        }

        // Code padding belongs to the editable box. Chromium may resolve a
        // click there (or at the first character) to the adjacent plain text.
        // Explicitly enter the code so returning to it allows editing again.
        if (clickedCode === code) {
            if (side === 'start') {
                return cursorManager._placeCursorInsideInlineCodeStart(code, selection);
            }
            if (side === 'end') {
                const textNode = domUtils.getLastTextNode(code);
                if (!textNode) return false;
                const range = document.createRange();
                range.setStart(textNode, textNode.textContent.length);
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
                return true;
            }
        }

        const contentsRange = document.createRange();
        contentsRange.selectNodeContents(code);
        const textRects = Array.from(contentsRange.getClientRects()).filter(rect => rect.width > 0);
        if (!textRects.length) {
            return false;
        }

        if (side === 'start' && x < textRects[0].left) {
            return cursorManager._placeCursorBeforeInlineCodeElement(code, selection);
        }
        if (side === 'end' && x > textRects[textRects.length - 1].right) {
            contentsRange.collapse(false);
            selection.removeAllRanges();
            selection.addRange(contentsRange);
            return moveCursorOutOfInlineCodeRight();
        }
        return false;
    }

    function isImageOnlyBlockElement(blockElement) {
        if (!blockElement || blockElement.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }
        const clone = blockElement.cloneNode(true);
        clone.querySelectorAll('img').forEach((img) => img.remove());
        return !hasMeaningfulTextContent(clone.textContent || '');
    }

    function getImageCaretAnchorNode(image) {
        if (!image || image.tagName !== 'IMG') return null;
        let anchor = image;
        let current = image.parentElement;
        while (current && current !== editor) {
            if (current.tagName === 'A' && current.childNodes && current.childNodes.length === 1) {
                anchor = current;
                current = current.parentElement;
                continue;
            }
            break;
        }
        return anchor;
    }

    function getImageRightCaretTextAnchor(image, options = {}) {
        if (!image || !editor.contains(image)) {
            return null;
        }
        const { create = false } = options;
        const preferredAnchorText = '';
        const caretAnchor = getImageCaretAnchorNode(image) || image;
        if (!caretAnchor || !caretAnchor.parentNode) {
            return null;
        }

        const nextSibling = caretAnchor.nextSibling;
        if (nextSibling && nextSibling.nodeType === Node.TEXT_NODE) {
            const raw = nextSibling.textContent || '';
            const compact = raw.replace(/[\u00A0\s]/g, '');
            const hasPlaceholderSignal =
                /&ZeroWidthSpace;/i.test(raw) ||
                /[\u200B\u2060\uFEFF]/.test(raw);
            const normalized = compact
                .replace(/&ZeroWidthSpace;/gi, '')
                .replace(/[\u200B\u2060\uFEFF]/g, '');
            const boundaryOnly =
                normalized === '' ||
                (hasPlaceholderSignal && normalized.replace(/["']/g, '') === '');
            if (boundaryOnly && hasPlaceholderSignal) {
                if (raw !== preferredAnchorText) {
                    nextSibling.textContent = preferredAnchorText;
                }
            }
            return nextSibling;
        }

        if (!create) {
            return null;
        }

        const spacer = document.createTextNode(preferredAnchorText);
        caretAnchor.parentNode.insertBefore(spacer, nextSibling || null);
        return spacer;
    }

    function shouldCreateImageRightTextAnchor(image) {
        if (!image || image.tagName !== 'IMG' || !editor.contains(image)) {
            return false;
        }
        return true;
    }

    function createAfterImageCaretRange(image, options = {}) {
        if (!image || !editor.contains(image)) {
            return null;
        }
        const { ensureTextAnchor = false } = options;
        const caretAnchor = getImageCaretAnchorNode(image) || image;
        if (!caretAnchor || !caretAnchor.parentNode) {
            return null;
        }

        const allowTextAnchorCreation = ensureTextAnchor && shouldCreateImageRightTextAnchor(image);
        const textAnchor = getImageRightCaretTextAnchor(image, { create: allowTextAnchorCreation });
        const range = document.createRange();
        if (textAnchor && textAnchor.nodeType === Node.TEXT_NODE) {
            range.setStart(textAnchor, 0);
        } else {
            range.setStartAfter(caretAnchor);
        }
        range.collapse(true);
        return range;
    }

    function setCaretAfterNode(selection, node) {
        if (!selection || !node || !node.parentNode) return;
        placeCollapsedCaretAfter(selection, node);
    }

    function setCaretToImageRightEdge(selection, image) {
        if (!selection || !image || image.tagName !== 'IMG' || !editor.contains(image)) {
            return false;
        }
        const range = createAfterImageCaretRange(image, { ensureTextAnchor: true });
        if (!range) {
            return false;
        }
        selection.removeAllRanges();
        selection.addRange(range);
        applyImageCaretEdgeIndicator(image, 'right');
        syncImageCaretEdgeIndicatorsNow(selection);
        return true;
    }

    function createBeforeImageCaretRange(image) {
        if (!image || !editor.contains(image)) {
            return null;
        }
        const caretAnchor = getImageCaretAnchorNode(image) || image;
        if (!caretAnchor || !caretAnchor.parentNode) {
            return null;
        }
        const range = document.createRange();
        range.setStartBefore(caretAnchor);
        range.collapse(true);
        return range;
    }

    function getSingleImageFromImageOnlyBlock(blockElement) {
        if (!blockElement || blockElement === editor || !isImageOnlyBlockElement(blockElement)) {
            return null;
        }
        const images = Array.from(blockElement.querySelectorAll('img')).filter((img) => editor.contains(img));
        if (images.length !== 1) {
            return null;
        }
        return images[0];
    }

    function isFiniteRectLike(rect) {
        return !!(
            rect &&
            Number.isFinite(rect.left) &&
            Number.isFinite(rect.right) &&
            Number.isFinite(rect.top) &&
            Number.isFinite(rect.bottom)
        );
    }

    function isRenderableRectLike(rect) {
        if (!isFiniteRectLike(rect)) {
            return false;
        }
        const width = Number.isFinite(rect.width) ? rect.width : (rect.right - rect.left);
        const height = Number.isFinite(rect.height) ? rect.height : (rect.bottom - rect.top);
        return width > 0 && height > 0;
    }

    function getImageCandidateRowRect(image, blockElement) {
        if (!image) {
            return null;
        }

        const imageRect = image.getBoundingClientRect ? image.getBoundingClientRect() : null;
        if (isRenderableRectLike(imageRect)) {
            return imageRect;
        }

        const caretAnchor = getImageCaretAnchorNode(image);
        if (caretAnchor && caretAnchor !== image && caretAnchor.getBoundingClientRect) {
            const anchorRect = caretAnchor.getBoundingClientRect();
            if (isRenderableRectLike(anchorRect)) {
                return anchorRect;
            }
        }

        const blockRect = blockElement && blockElement.getBoundingClientRect
            ? blockElement.getBoundingClientRect()
            : null;
        if (isRenderableRectLike(blockRect)) {
            return blockRect;
        }

        return null;
    }

    function getImageUnderRowFromEditor(y) {
        if (!Number.isFinite(y)) {
            return null;
        }

        let bestImage = null;
        let bestDistance = Number.POSITIVE_INFINITY;
        let bestCenterDistance = Number.POSITIVE_INFINITY;
        const verticalTolerancePx = 10;

        for (const child of Array.from(editor.children || [])) {
            if (!child || child.nodeType !== Node.ELEMENT_NODE) {
                continue;
            }

            let image = null;
            if (child.tagName === 'IMG') {
                image = child;
            } else {
                image = getSingleImageFromImageOnlyBlock(child);
            }
            if (!image || !editor.contains(image)) {
                continue;
            }

            const rowRect = getImageCandidateRowRect(image, child);
            if (!rowRect) {
                continue;
            }

            if (y < rowRect.top - verticalTolerancePx || y > rowRect.bottom + verticalTolerancePx) {
                continue;
            }

            const distance = y < rowRect.top
                ? rowRect.top - y
                : (y > rowRect.bottom ? y - rowRect.bottom : 0);
            const centerDistance = Math.abs(y - ((rowRect.top + rowRect.bottom) * 0.5));
            if (distance < bestDistance || (distance === bestDistance && centerDistance < bestCenterDistance)) {
                bestDistance = distance;
                bestCenterDistance = centerDistance;
                bestImage = image;
            }
        }

        return bestImage;
    }

    function resolveDirectImageFromClickContext(clickedElement) {
        if (!clickedElement) {
            return null;
        }

        const clickedImage = clickedElement.tagName === 'IMG'
            ? clickedElement
            : (clickedElement.closest ? clickedElement.closest('img') : null);
        if (clickedImage && editor.contains(clickedImage)) {
            return clickedImage;
        }

        const blockElement = getClosestBlockElement(clickedElement);
        const imageInCurrentBlock = getSingleImageFromImageOnlyBlock(blockElement);
        if (imageInCurrentBlock) {
            return imageInCurrentBlock;
        }
        return null;
    }

    function resolveImageFromClickContext(clickedElement, y = null) {
        const directImage = resolveDirectImageFromClickContext(clickedElement);
        if (directImage) {
            return directImage;
        }

        // elementFromPoint can occasionally resolve to a nearby/non-image element
        // right after insertion. Fall back to row-based image detection.
        if (Number.isFinite(y)) {
            const rowImage = getImageUnderRowFromEditor(y);
            if (rowImage) {
                return rowImage;
            }
        }

        if (clickedElement === editor) {
            return getImageUnderRowFromEditor(y);
        }

        return null;
    }

    function getImageCaretRangeFromHorizontalClick(x, y, clickedElement) {
        if (!Number.isFinite(x) || !Number.isFinite(y) || !clickedElement) {
            return null;
        }
        const directImage = resolveDirectImageFromClickContext(clickedElement);
        const image = directImage || resolveImageFromClickContext(clickedElement, y);
        if (!image) {
            return null;
        }

        const rect = image.getBoundingClientRect ? image.getBoundingClientRect() : null;
        const hasRenderableRect = isRenderableRectLike(rect);

        if (!directImage) {
            const blockElement = getClosestBlockElement(image);
            const verticalRect = hasRenderableRect
                ? rect
                : getImageCandidateRowRect(image, blockElement);
            if (verticalRect) {
                const verticalTolerancePx = 10;
                if (y < verticalRect.top - verticalTolerancePx || y > verticalRect.bottom + verticalTolerancePx) {
                    return null;
                }
            }
        }

        let centerX = hasRenderableRect
            ? (rect.left + rect.right) * 0.5
            : NaN;
        if (!Number.isFinite(centerX)) {
            const blockElement = getClosestBlockElement(image);
            const rowRect = getImageCandidateRowRect(image, blockElement);
            if (rowRect && Number.isFinite(rowRect.left) && Number.isFinite(rowRect.right)) {
                centerX = (rowRect.left + rowRect.right) * 0.5;
            }
        }
        if (!Number.isFinite(centerX)) {
            const caretAnchor = getImageCaretAnchorNode(image) || image;
            const anchorRect = caretAnchor && caretAnchor.getBoundingClientRect
                ? caretAnchor.getBoundingClientRect()
                : null;
            if (anchorRect && Number.isFinite(anchorRect.left) && Number.isFinite(anchorRect.right)) {
                centerX = (anchorRect.left + anchorRect.right) * 0.5;
            }
        }
        if (!Number.isFinite(centerX)) {
            // Prefer right-edge behavior when geometry is temporarily unstable.
            centerX = x - 1;
        }

        if (hasRenderableRect) {
            const rectWidth = Math.max(0, rect.right - rect.left);
            const edgeSnapPx = Math.max(1, Math.min(8, rectWidth * 0.2));
            if (x <= rect.left + edgeSnapPx) {
                return createBeforeImageCaretRange(image);
            }
            if (x >= rect.right - edgeSnapPx) {
                return createAfterImageCaretRange(image, { ensureTextAnchor: true });
            }
        }

        if (x <= centerX) {
            return createBeforeImageCaretRange(image);
        }
        // For pointer placement, prefer a concrete text anchor after image.
        // This avoids WebView engines collapsing setStartAfter(img) to a nearby
        // non-right-edge position just after insertion.
        return createAfterImageCaretRange(image, { ensureTextAnchor: true });
    }

    function getStableGapClickRange(x, y, clickedElement, pointRange) {
        if (!clickedElement) {
            return null;
        }
        if (clickedElement.tagName === 'HR') {
            return null;
        }

        // リストの補正は専用ロジックで扱う
        if (domUtils.getParentElement(clickedElement, 'LI')) {
            return null;
        }

        const editorGapClick = clickedElement === editor;
        const clickedIsBlockElement =
            clickedElement.nodeType === Node.ELEMENT_NODE &&
            domUtils.isBlockElement(clickedElement);
        const pointRangeContainer = pointRange ? pointRange.startContainer : null;
        const pointRangeIsInsideClickedBlock = !!(
            pointRangeContainer &&
            clickedIsBlockElement &&
            (clickedElement === pointRangeContainer || clickedElement.contains(pointRangeContainer))
        );
        const unstablePoint =
            !pointRange ||
            pointRangeContainer === editor ||
            isEditorLevelWhitespaceTextNode(pointRangeContainer) ||
            (clickedIsBlockElement && !pointRangeIsInsideClickedBlock);

        // Typing into a new document can create text directly under #editor.
        // Its clicks target #editor too, but the native text offset is valid.
        // Snapping to an element boundary would skip this first line entirely.
        if (editorGapClick && isEditorRootTextRange(pointRange)) {
            return null;
        }

        if (!unstablePoint && !editorGapClick) {
            return null;
        }
        if (!editorGapClick && !clickedIsBlockElement) {
            return null;
        }

        return getNearestBlockBoundaryRangeByY(y);
    }

    function createDirectionalSelectionRange(anchorRange, focusRange) {
        if (!anchorRange || !focusRange) {
            return null;
        }

        const anchorNode = anchorRange.startContainer;
        const focusNode = focusRange.startContainer;
        if (!anchorNode || !focusNode) {
            return null;
        }
        if (!editor.contains(anchorNode) || !editor.contains(focusNode)) {
            return null;
        }

        try {
            const anchorPoint = document.createRange();
            anchorPoint.setStart(anchorNode, anchorRange.startOffset);
            anchorPoint.collapse(true);

            const focusPoint = document.createRange();
            focusPoint.setStart(focusNode, focusRange.startOffset);
            focusPoint.collapse(true);

            const anchorBeforeOrEqual =
                anchorPoint.compareBoundaryPoints(Range.START_TO_START, focusPoint) <= 0;

            const orderedRange = document.createRange();
            if (anchorBeforeOrEqual) {
                orderedRange.setStart(anchorNode, anchorRange.startOffset);
                orderedRange.setEnd(focusNode, focusRange.startOffset);
            } else {
                orderedRange.setStart(focusNode, focusRange.startOffset);
                orderedRange.setEnd(anchorNode, anchorRange.startOffset);
            }
            return orderedRange;
        } catch (_error) {
            return null;
        }
    }

    function getManualDragFocusRangeFromPoint(x, y) {
        // Mousemove can report points over the toolbar or outside the editor.
        // Use the same visible edge as the scroll animation; otherwise those
        // moves select the document boundary between animation frames.
        const viewport = dragSelectionScroll?.getViewport();
        if (viewport) {
            x = Math.max(viewport.left + 2, Math.min(viewport.right - 2, x));
            y = Math.max(viewport.top + 2, Math.min(viewport.bottom - 2, y));
        }
        const pointRange = getCaretRangeFromPoint(x, y);
        const mathRange = mathManager.getDragSelectionRangeFromPoint(x, y, pointRange);
        if (mathRange) return mathRange;
        if (pointRange && editor.contains(pointRange.startContainer)) {
            return pointRange;
        }

        const hoveredElement = document.elementFromPoint(x, y);
        if (hoveredElement && editor.contains(hoveredElement)) {
            const looseLeftRange = getLooseLeftSideTextClickRange(x, y, hoveredElement, pointRange);
            if (looseLeftRange) {
                return looseLeftRange;
            }

            const looseRightRange = getLooseRightSideTextClickRange(x, y, hoveredElement, pointRange);
            if (looseRightRange) {
                return looseRightRange;
            }

            const imageRange = getImageCaretRangeFromHorizontalClick(x, y, hoveredElement);
            if (imageRange) {
                return imageRange;
            }

            const stableRange = getStableGapClickRange(x, y, hoveredElement, pointRange);
            if (stableRange) {
                return stableRange;
            }
        }

        const nearestRange = getNearestBlockBoundaryRangeByY(y);
        return mathManager.getDragSelectionRangeFromPoint(x, y, nearestRange) || nearestRange;
    }

    function stopManualPointerSelection() {
        manualPointerSelection = null;
        pendingListMouseAdjustment = null;
        pendingInlineCodeSideClick = null;
        pendingMouseDriftCorrection = null;
        dragSelectionScroll?.stop();
        tableManager.cancelCellDrag?.();
    }

    function extendTableSelectionToText(event, { anchorCell, direction, wholeCell, startX, startY }) {
        if (isUpdating || isComposing || !editor.contains(anchorCell)) return false;
        const selection = window.getSelection();
        if (!selection) return false;
        const focusRange = getManualDragFocusRangeFromPoint(event.clientX, event.clientY);
        if (!isEditorRange(focusRange) || anchorCell.closest('table')?.contains(focusRange.startContainer)) return false;
        const focusElement = focusRange.startContainer.nodeType === Node.ELEMENT_NODE
            ? focusRange.startContainer : focusRange.startContainer.parentElement;
        if (focusElement?.closest('input, textarea, select, button, [data-exclude-from-markdown="true"]')) return false;

        const anchorRange = document.createRange();
        if (!wholeCell && selection.rangeCount && anchorCell.contains(selection.anchorNode)) {
            // An ordinary text drag keeps the exact position originally clicked.
            anchorRange.setStart(selection.anchorNode, selection.anchorOffset);
            anchorRange.collapse(true);
        } else {
            // A highlighted cell is selected as a whole in either direction.
            anchorRange.selectNodeContents(anchorCell);
            anchorRange.collapse(direction === 'down');
        }
        const range = createDirectionalSelectionRange(anchorRange, focusRange);
        if (!range) return false;

        tableManager.clearCellSelection();
        tableManager.clearStructureSelection();
        const dragStart = {
            button: 0, shiftKey: false, target: anchorCell,
            clientX: Number.isFinite(startX) ? startX : event.clientX,
            clientY: Number.isFinite(startY) ? startY : event.clientY
        };
        beginManualPointerSelection(dragStart, anchorRange);
        manualPointerSelection.moved = true;
        if (typeof selection.setBaseAndExtent === 'function') {
            selection.setBaseAndExtent(anchorRange.startContainer, anchorRange.startOffset,
                focusRange.startContainer, focusRange.startOffset);
        } else {
            selection.removeAllRanges();
            selection.addRange(range);
        }
        // Cell-selection mode stops the scroll helper. Rearm it for this same
        // held-button drag so selection can continue beyond the viewport too.
        dragSelectionScroll?.start(dragStart);
        dragSelectionScroll?.move({ clientX: event.clientX, clientY: event.clientY, buttons: 1 });
        return true;
    }

    function beginManualPointerSelection(e, anchorRange) {
        if (!anchorRange || e.button !== 0 || e.shiftKey) {
            manualPointerSelection = null;
            return;
        }

        manualPointerSelection = {
            anchorRange: anchorRange.cloneRange(),
            anchorNode: anchorRange.startContainer,
            startX: e.clientX,
            startY: e.clientY,
            moved: false
        };
    }

    function updateManualPointerSelection(clientX, clientY) {
        if (!manualPointerSelection) {
            return;
        }
        // A live Range can silently move to #editor when its text is replaced.
        // Keep the original node separately so the old drag cannot select the
        // replacement document from its beginning.
        if (!editor.contains(manualPointerSelection.anchorNode) ||
            manualPointerSelection.anchorRange.startContainer !== manualPointerSelection.anchorNode) {
            stopManualPointerSelection();
            return;
        }

        if (!manualPointerSelection.moved) {
            const moved =
                Math.abs(clientX - manualPointerSelection.startX) > 3 ||
                Math.abs(clientY - manualPointerSelection.startY) > 3;
            if (!moved) {
                return;
            }
            manualPointerSelection.moved = true;
        }

        const focusRange = getManualDragFocusRangeFromPoint(clientX, clientY);
        if (!focusRange) {
            return;
        }

        const selection = window.getSelection();
        if (!selection) return;
        if (typeof selection.setBaseAndExtent === 'function') {
            const anchorRange = manualPointerSelection.anchorRange;
            selection.setBaseAndExtent(anchorRange.startContainer, anchorRange.startOffset,
                focusRange.startContainer, focusRange.startOffset);
            return;
        }
        const selectionRange = createDirectionalSelectionRange(
            manualPointerSelection.anchorRange,
            focusRange
        );
        if (!selectionRange) {
            return;
        }

        selection.removeAllRanges();
        selection.addRange(selectionRange);
    }

    function hasCodeBlockLineBelow(range, codeBlock) {
        if (!range || !codeBlock) return null;
        const rect = cursorManager._getCaretRect(range);
        if (!rect) return null;
        const computed = window.getComputedStyle(codeBlock);
        const lh = parseFloat(computed.lineHeight || '') || rect.height || 16;
        const targetX = rect.left + Math.min(Math.max(2, rect.width * 0.1), 10);
        const targetY = rect.bottom + Math.max(4, Math.min(20, lh));
        const nextRange = getCaretRangeFromPoint(targetX, targetY);
        if (!nextRange) return null;
        const node = nextRange.startContainer;
        if (!node || (!codeBlock.contains(node) && node !== codeBlock)) {
            return false;
        }
        const nextRect = nextRange.getBoundingClientRect ? nextRange.getBoundingClientRect() : null;
        if (!nextRect) {
            return null;
        }
        return nextRect.bottom > rect.bottom + 2;
    }

    function maybeSelectCodeBlockLabelBelow(range) {
        if (!range) return false;
        if (domUtils.getParentElement(range.startContainer, 'PRE')) return false;
        let currentBlock = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        while (currentBlock && currentBlock !== editor && !domUtils.isBlockElement(currentBlock)) {
            currentBlock = currentBlock.parentElement;
        }
        if (!currentBlock || currentBlock === editor) return false;
        const isEmptyBlock = isEffectivelyEmptyBlock(currentBlock);
        if (!isEmptyBlock && !isCaretOnBlockEdgeLine(range, currentBlock, 'bottom')) return false;
        const nextElement = getNextElementSibling(currentBlock);
        if (nextElement && nextElement.tagName === 'PRE' && nextElement.querySelector('code')) {
            return enterCodeBlockFromAbove(nextElement, window.getSelection(), 'down');
        }
        return false;
    }

    function maybeSelectCodeBlockLabelAbove(range) {
        if (!range) return false;
        if (domUtils.getParentElement(range.startContainer, 'PRE')) return false;
        let currentBlock = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        while (currentBlock && currentBlock !== editor && !domUtils.isBlockElement(currentBlock)) {
            currentBlock = currentBlock.parentElement;
        }
        if (!currentBlock || currentBlock === editor) return false;
        const isEmptyBlock = isEffectivelyEmptyBlock(currentBlock);
        if (!isEmptyBlock && !isCaretOnBlockEdgeLine(range, currentBlock, 'top')) return false;
        const prevElement = getPreviousElementSibling(currentBlock);
        if (prevElement && prevElement.tagName === 'PRE' && prevElement.querySelector('code')) {
            return selectCodeBlockLanguageLabel(prevElement);
        }
        return false;
    }

    function moveCursorIntoCodeBlockFromEmptyBlockBelow(range, selection) {
        if (!range || !selection) return false;
        if (domUtils.getParentElement(range.startContainer, 'PRE')) return false;
        let currentBlock = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        while (currentBlock && currentBlock !== editor && !domUtils.isBlockElement(currentBlock)) {
            currentBlock = currentBlock.parentElement;
        }
        if (!currentBlock || currentBlock === editor) return false;
        if (!isEffectivelyEmptyBlock(currentBlock)) return false;
        const prevElement = getPreviousElementSibling(currentBlock);
        if (!prevElement || prevElement.tagName !== 'PRE') return false;
        if (prevElement.getAttribute('data-front-matter-collapsed') === 'true') {
            return focusFrontMatterToggle(prevElement) || focusFrontMatterAction(prevElement);
        }
        const codeBlock = prevElement.querySelector('code');
        if (!codeBlock) return false;

        const text = cursorManager.getCodeBlockText(codeBlock);
        const { lines, lineStartOffsets } = cursorManager.getCodeBlockLineInfo(text, text.length);
        const targetLineIndex = getCodeBlockLastNavigableLineIndex(lines, text);
        const lineText = lines[targetLineIndex] || '';
        const lineStart = lineStartOffsets[targetLineIndex] || 0;
        const targetOffset = lineStart + lineText.length;
        if (cursorManager.setCodeBlockCursorOffset(codeBlock, selection, targetOffset)) {
            setCodeBlockLanguageNavSelection(null);
            return true;
        }
        return false;
    }

    function moveCursorIntoCodeBlockFromTextBlockBelow(range, selection) {
        if (!range || !selection || !range.collapsed) return false;
        if (domUtils.getParentElement(range.startContainer, 'PRE')) return false;

        let currentBlock = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        while (currentBlock && currentBlock !== editor && !domUtils.isBlockElement(currentBlock)) {
            currentBlock = currentBlock.parentElement;
        }
        if (!currentBlock || currentBlock === editor) return false;
        if (isEffectivelyEmptyBlock(currentBlock)) return false;
        if (!isAtBlockStartForRange(range, currentBlock) && !isCaretOnBlockEdgeLine(range, currentBlock, 'top')) {
            return false;
        }

        const prevElement = getPreviousElementSibling(currentBlock);
        if (!prevElement || prevElement.tagName !== 'PRE') return false;
        const codeBlock = prevElement.querySelector('code');
        if (!codeBlock) return false;

        let targetColumn = null;
        try {
            const beforeRange = document.createRange();
            beforeRange.selectNodeContents(currentBlock);
            beforeRange.setEnd(range.startContainer, range.startOffset);
            const beforeText = (beforeRange.toString() || '').replace(/[\u200B\u2060]/g, '');
            const lastNewline = beforeText.lastIndexOf('\n');
            targetColumn = Math.max(0, beforeText.length - (lastNewline + 1));
        } catch (e) {
            targetColumn = null;
        }

        const text = cursorManager.getCodeBlockText(codeBlock);
        const { lines, lineStartOffsets } = cursorManager.getCodeBlockLineInfo(text, text.length);
        const targetLineIndex = getCodeBlockLastNavigableLineIndex(lines, text);
        const lineText = lines[targetLineIndex] || '';
        const lineStart = lineStartOffsets[targetLineIndex] || 0;
        const column = Number.isInteger(targetColumn)
            ? Math.min(Math.max(targetColumn, 0), lineText.length)
            : lineText.length;
        const targetOffset = lineStart + column;
        if (cursorManager.setCodeBlockCursorOffset(codeBlock, selection, targetOffset)) {
            setCodeBlockLanguageNavSelection(null);
            return true;
        }
        return false;
    }

    function moveCursorIntoCodeBlockFromBlockStartBelow(range, selection) {
        if (!range || !selection || !range.collapsed) return false;
        if (domUtils.getParentElement(range.startContainer, 'PRE')) return false;

        let currentBlock = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        while (currentBlock && currentBlock !== editor && !domUtils.isBlockElement(currentBlock)) {
            currentBlock = currentBlock.parentElement;
        }
        if (!currentBlock || currentBlock === editor) return false;
        if (!isAtBlockStartForRange(range, currentBlock)) return false;

        const prevElement = getPreviousElementSibling(currentBlock);
        if (!prevElement || prevElement.tagName !== 'PRE') return false;
        if (prevElement.getAttribute('data-front-matter-collapsed') === 'true') {
            return focusFrontMatterAction(prevElement) || focusFrontMatterToggle(prevElement);
        }
        const codeBlock = prevElement.querySelector('code');
        if (!codeBlock) return false;

        const text = cursorManager.getCodeBlockText(codeBlock);
        const { lines, lineStartOffsets } = cursorManager.getCodeBlockLineInfo(text, text.length);
        const targetLineIndex = getCodeBlockLastNavigableLineIndex(lines, text);
        const lineText = lines[targetLineIndex] || '';
        const lineStart = lineStartOffsets[targetLineIndex] || 0;
        const targetOffset = lineStart + lineText.length;
        if (cursorManager.setCodeBlockCursorOffset(codeBlock, selection, targetOffset)) {
            setCodeBlockLanguageNavSelection(null);
            return true;
        }
        return false;
    }

    function moveCursorDownFromEmptyBlock(range, selection) {
        if (!range || !selection || !range.collapsed) return false;
        if (domUtils.getParentElement(range.startContainer, 'PRE')) return false;

        let currentBlock = range.startContainer.nodeType === Node.ELEMENT_NODE
            ? range.startContainer
            : range.startContainer.parentElement;
        while (currentBlock && currentBlock !== editor && !domUtils.isBlockElement(currentBlock)) {
            currentBlock = currentBlock.parentElement;
        }

        if (currentBlock === editor) {
            const children = Array.from(editor.childNodes || []);
            if (children.length === 0) return false;
            const safeOffset = Math.max(0, Math.min(range.startOffset, children.length));
            const prev = safeOffset > 0 ? children[safeOffset - 1] : null;
            const next = safeOffset < children.length ? children[safeOffset] : null;
            const isBlockElementNode = (node) =>
                !!(node && node.nodeType === Node.ELEMENT_NODE && domUtils.isBlockElement(node));

            if (isBlockElementNode(prev)) {
                currentBlock = prev;
            } else if (isBlockElementNode(next)) {
                currentBlock = next;
            } else {
                return false;
            }
        }

        if (!currentBlock || currentBlock === editor) return false;
        if (!isEffectivelyEmptyBlock(currentBlock)) return false;

        const nextElement = getNextElementSibling(currentBlock);
        if (!nextElement) return false;
        if (nextElement.tagName === 'HR') {
            const newRange = document.createRange();
            newRange.selectNode(nextElement);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return true;
        }
        if (nextElement.tagName === 'PRE' && nextElement.querySelector('code')) {
            return enterCodeBlockFromAbove(nextElement, selection, 'down');
        }
        if (cursorManager &&
            typeof cursorManager._placeCursorBeforeLeadingInlineCode === 'function' &&
            cursorManager._placeCursorBeforeLeadingInlineCode(nextElement, selection)) {
            return true;
        }

        const nextImage = nextElement.tagName === 'IMG'
            ? nextElement
            : getSingleImageFromImageOnlyBlock(nextElement);
        if (nextImage && editor.contains(nextImage)) {
            const imageLeftRange = createBeforeImageCaretRange(nextImage);
            if (imageLeftRange) {
                selection.removeAllRanges();
                selection.addRange(imageLeftRange);
                syncImageCaretEdgeIndicatorsNow(selection);
                return true;
            }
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

    function exitEmptyCodeBlockDownFromPre(preBlock, selection, allowNonEmpty = false, force = false) {
        if (!preBlock || !selection) return false;
        const codeBlock = preBlock.querySelector('code');
        if (!codeBlock) return false;

        const text = cursorManager.getCodeBlockText(codeBlock);
        if (!force && selection.rangeCount) {
            const cursorOffset = getCodeBlockCursorOffset(codeBlock, selection.getRangeAt(0));
            if (cursorOffset !== null) {
                const { lines, currentLineIndex } = cursorManager.getCodeBlockLineInfo(text, cursorOffset);
                if (currentLineIndex < getCodeBlockLastNavigableLineIndex(lines, text)) return false;
            }
        }
        const normalized = text.replace(/[\u200B\u2060\u00A0\s]/g, '');
        if (normalized !== '') {
            if (!allowNonEmpty && !force) return false;
            if (!force) {
                if (!selection.rangeCount) return false;
                const range = selection.getRangeAt(0);
                const cursorOffset = getCodeBlockCursorOffset(codeBlock, range);
                if (cursorOffset === null) return false;
                const trailing = text.slice(cursorOffset);
                const normalizedTrailing = trailing.replace(/[\u200B\u2060\u00A0\s]/g, '');
                if (normalizedTrailing !== '') return false;
            }
        }

        cursorManager.resetCodeVerticalNavigation();
        if (codeBlockGapManager.moveToGap(preBlock, 'down', selection)) return true;

        const nextNode = getNextNavigableNodeAfter(preBlock);
        if (nextNode && nextNode.nodeType === Node.ELEMENT_NODE && nextNode.tagName === 'HR') {
            const newRange = document.createRange();
            newRange.selectNode(nextNode);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return true;
        }
        if (nextNode && nextNode.nodeType === Node.ELEMENT_NODE &&
            nextNode.tagName === 'PRE' && nextNode.querySelector('code')) {
            return enterCodeBlockFromAbove(nextNode, selection, 'down');
        }
        if (nextNode && nextNode.nodeType === Node.TEXT_NODE) {
            const text = nextNode.textContent || '';
            let startOffset = 0;
            while (startOffset < text.length && /[\u200B\u2060\u00A0\s]/.test(text[startOffset])) {
                startOffset++;
            }
            placeCollapsedCaret(selection, nextNode, Math.min(startOffset, text.length));
            editor.focus();
            return true;
        }
        if (nextNode) {
            const nextElement = nextNode;
            if (nextElement.nodeType === Node.ELEMENT_NODE &&
                nextElement.tagName === 'P' &&
                placeCaretInEmptyParagraph(nextElement, selection)) {
                editor.focus();
                return true;
            }
            if (cursorManager.placeCursorAtLeadingImageLine(nextElement, selection)) {
                editor.focus();
                return true;
            }
            const newRange = document.createRange();
            const firstNode = getPreferredFirstTextNodeForElement(nextElement);
            if (firstNode) {
                newRange.setStart(firstNode, 0);
            } else if (nextElement.tagName === 'P') {
                const hasText = (nextElement.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '').trim() !== '';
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
            editor.focus();
            return true;
        }

        // Consume the navigation even when a nested boundary has no destination.
        // Only CodeBlockGapManager may create a code-block boundary paragraph.
        return true;
    }

    function getCodeBlockNavigationContext(range) {
        if (!range) return null;
        let codeBlock = domUtils.getParentElement(range.startContainer, 'CODE') ||
            domUtils.getParentElement(range.endContainer, 'CODE');
        let preBlock = codeBlock ? domUtils.getParentElement(codeBlock, 'PRE') : null;

        if (!preBlock) {
            preBlock = domUtils.getParentElement(range.startContainer, 'PRE') ||
                domUtils.getParentElement(range.endContainer, 'PRE');
            codeBlock = preBlock ? preBlock.querySelector('code') : null;
        }

        if (!preBlock || !codeBlock) return null;
        const inPre = preBlock.contains(range.startContainer) ||
            preBlock.contains(range.endContainer) ||
            range.startContainer === preBlock ||
            range.endContainer === preBlock;
        if (!inPre) return null;
        return { preBlock, codeBlock };
    }

    function isCodeNavigationWhitespace(value) {
        return (value || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') === '';
    }

    function getCodeBlockLastNavigableLineIndex(lines, text = '') {
        let lastIndex = Math.max(0, (lines || []).length - 1);
        if (typeof text === 'string' && text.endsWith('\n') && lastIndex > 0) {
            lastIndex -= 1;
        }
        return lastIndex;
    }

    function getFollowingEmptyParagraphAfterCodeBlock(preBlock) {
        const nextNode = getNextNavigableNodeAfter(preBlock);
        if (!nextNode || nextNode.nodeType !== Node.ELEMENT_NODE || nextNode.tagName !== 'P') {
            return null;
        }
        return isEffectivelyEmptyBlock(nextNode) ? nextNode : null;
    }

    function getTrailingCodeBlockTextFromRange(codeBlock, range) {
        try {
            const tailRange = document.createRange();
            tailRange.selectNodeContents(codeBlock);
            tailRange.setStart(range.endContainer, range.endOffset);
            return tailRange.toString();
        } catch (_error) {
            return null;
        }
    }

    function isCodeBlockDownExitPosition(range, preBlock, codeBlock) {
        if (!range || !preBlock || !codeBlock) return false;
        const inPre = preBlock.contains(range.startContainer) ||
            preBlock.contains(range.endContainer) ||
            range.startContainer === preBlock ||
            range.endContainer === preBlock;
        if (!inPre) return false;

        const inCode = codeBlock.contains(range.startContainer) ||
            codeBlock.contains(range.endContainer) ||
            range.startContainer === codeBlock ||
            range.endContainer === codeBlock;
        if (!inCode) return true;

        const text = cursorManager.getCodeBlockText(codeBlock);
        const cursorOffset = getCodeBlockCursorOffset(codeBlock, range);
        if (cursorOffset !== null) {
            const { lines, currentLineIndex } = cursorManager.getCodeBlockLineInfo(text, cursorOffset);
            return currentLineIndex >= getCodeBlockLastNavigableLineIndex(lines, text);
        }

        const trailingText = getTrailingCodeBlockTextFromRange(codeBlock, range);
        if (trailingText !== null &&
            isCodeNavigationWhitespace(trailingText) &&
            isCaretOnLastVisualLine(range, preBlock)) {
            return true;
        }

        if (isCaretOnLastVisualLine(range, preBlock)) {
            return true;
        }
        return cursorOffset === null && isCaretNearBlockBottom(range, preBlock);
    }

    function moveCodeBlockDownToFollowingEmptyParagraph(range, selection) {
        if (!range || !selection || !selection.isCollapsed || getSelectedCodeBlockLanguageLabel()) {
            return false;
        }
        const context = getCodeBlockNavigationContext(range);
        if (!context) return false;

        const { preBlock, codeBlock } = context;
        if (isCodeBlockDownExitPosition(range, preBlock, codeBlock) &&
            codeBlockGapManager.moveToGap(preBlock, 'down', selection)) {
            cursorManager.resetCodeVerticalNavigation();
            return true;
        }
        const targetParagraph = getFollowingEmptyParagraphAfterCodeBlock(preBlock);
        if (!targetParagraph || !isCodeBlockDownExitPosition(range, preBlock, codeBlock)) {
            return false;
        }
        if (!placeCaretInEmptyParagraph(targetParagraph, selection)) {
            return false;
        }
        cursorManager.resetCodeVerticalNavigation();
        editor.focus();
        return true;
    }

    function exitCodeBlockDownByLogicalLine(range, selection) {
        if (!range || !selection || !selection.isCollapsed || getSelectedCodeBlockLanguageLabel()) return false;
        const context = getCodeBlockNavigationContext(range);
        if (!context) return false;
        const { preBlock, codeBlock } = context;

        const text = cursorManager.getCodeBlockText(codeBlock);
        const cursorOffset = getCodeBlockCursorOffset(codeBlock, range);
        const { lines, currentLineIndex } = cursorManager.getCodeBlockLineInfo(
            text,
            cursorOffset !== null ? cursorOffset : text.length
        );

        if (currentLineIndex >= getCodeBlockLastNavigableLineIndex(lines, text)) {
            return exitEmptyCodeBlockDownFromPre(preBlock, selection, true, true);
        }
        return false;
    }

    function exitEmptyCodeBlockDownIfNeeded() {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) return false;
        const range = selection.getRangeAt(0);

        let preBlock = domUtils.getParentElement(range.startContainer, 'PRE');
        if (!preBlock) {
            preBlock = domUtils.getParentElement(range.endContainer, 'PRE');
        }
        if (!preBlock) {
            const container = range.startContainer;
            if (container === editor && container.childNodes.length) {
                const idx = Math.min(range.startOffset, container.childNodes.length - 1);
                const candidate = container.childNodes[idx] || container.childNodes[idx - 1];
                if (candidate && candidate.nodeType === Node.ELEMENT_NODE) {
                    if (candidate.tagName === 'PRE') {
                        preBlock = candidate;
                    } else if (candidate.closest) {
                        preBlock = candidate.closest('pre');
                    }
                }
            }
        }
        if (!preBlock) return false;

        if (exitEmptyCodeBlockDownFromPre(preBlock, selection, false)) {
            return true;
        }
        const codeBlock = preBlock.querySelector('code');
        if (codeBlock) {
            const text = cursorManager.getCodeBlockText(codeBlock);
            const cursorOffset = getCodeBlockCursorOffset(codeBlock, range);
            let trailingText = null;
            try {
                const tailRange = document.createRange();
                tailRange.selectNodeContents(codeBlock);
                tailRange.setStart(range.endContainer, range.endOffset);
                trailingText = tailRange.toString();
            } catch (e) {
                trailingText = null;
            }
            if (cursorOffset !== null) {
                const { lines, currentLineIndex } = cursorManager.getCodeBlockLineInfo(text, cursorOffset);
                if (currentLineIndex >= getCodeBlockLastNavigableLineIndex(lines, text) ||
                    (trailingText !== null &&
                        trailingText.replace(/[\u200B\u2060\u00A0\s]/g, '') === '' &&
                        isCaretOnLastVisualLine(range, preBlock)) ||
                    isCaretOnLastVisualLine(range, preBlock)) {
                    return exitEmptyCodeBlockDownFromPre(preBlock, selection, true, true);
                }
            }
        }
        const nextElement = getNextElementSibling(preBlock);
        if (!nextElement && isCaretNearBlockBottom(range, preBlock)) {
            return exitEmptyCodeBlockDownFromPre(preBlock, selection, true, true);
        }
        return false;
    }

    function exitCodeBlockDownIfAtEnd(range) {
        if (!range) return false;
        let preBlock = domUtils.getParentElement(range.startContainer, 'PRE');
        if (!preBlock) {
            preBlock = domUtils.getParentElement(range.endContainer, 'PRE');
        }
        if (!preBlock) return false;
        const codeBlock = preBlock.querySelector('code');
        if (!codeBlock) return false;
        const isRangeInCode = (node) => {
            if (!node) return false;
            return node === codeBlock || codeBlock.contains(node);
        };
        if (!isRangeInCode(range.startContainer) && !isRangeInCode(range.endContainer)) {
            // If selection is within PRE but not CODE, treat as end-of-code.
            return exitEmptyCodeBlockDownFromPre(preBlock, window.getSelection(), true, true);
        }

        let trailingText = null;
        try {
            const tailRange = document.createRange();
            tailRange.selectNodeContents(codeBlock);
            let startNode = range.endContainer;
            let startOffset = range.endOffset;
            if (!isRangeInCode(startNode)) {
                startNode = range.startContainer;
                startOffset = range.startOffset;
            }
            if (!isRangeInCode(startNode)) {
                return exitEmptyCodeBlockDownFromPre(preBlock, window.getSelection(), true, true);
            }
            tailRange.setStart(startNode, startOffset);
            trailingText = tailRange.toString();
        } catch (e) {
            trailingText = null;
        }

        const text = cursorManager.getCodeBlockText(codeBlock);
        const cursorOffset = getCodeBlockCursorOffset(codeBlock, range);
        if (cursorOffset !== null) {
            const { lines, currentLineIndex } = cursorManager.getCodeBlockLineInfo(text, cursorOffset);
            if (currentLineIndex < getCodeBlockLastNavigableLineIndex(lines, text)) {
                return false;
            }
        }

        if (trailingText !== null) {
            if (trailingText.replace(/[\u200B\u2060\u00A0\s]/g, '') !== '') {
                return false;
            }
        } else if (!isCaretOnLastVisualLine(range, preBlock) && !isCaretNearBlockBottom(range, preBlock)) {
            return false;
        }

        const selection = window.getSelection();
        if (!selection) return false;
        return exitEmptyCodeBlockDownFromPre(preBlock, selection, true, true);
    }

    function handleCodeBlockArrowDown(selection) {
        if (!selection || selection.rangeCount === 0) return null;
        const range = selection.getRangeAt(0);
        const selectedLabel = getSelectedCodeBlockLanguageLabel();
        if (selectedLabel) {
            return null;
        }

        const scheduleEnsureExitFromPre = (pre) => {
            if (!pre) return;
            deferCaretPlacement(() => {
                const sel = window.getSelection();
                if (!sel || !sel.rangeCount) return;
                const r = sel.getRangeAt(0);
                const stillInPre = pre.contains(r.startContainer) || pre.contains(r.endContainer);
                if (stillInPre) {
                    exitEmptyCodeBlockDownFromPre(pre, sel, true, true);
                }
            });
        };

        let preBlock = domUtils.getParentElement(range.startContainer, 'PRE');
        if (!preBlock) {
            preBlock = domUtils.getParentElement(range.endContainer, 'PRE');
        }
        if (!preBlock) return null;

        const codeBlock = preBlock.querySelector('code');
        if (!codeBlock) return null;

        const inPre = preBlock.contains(range.startContainer) ||
            preBlock.contains(range.endContainer) ||
            range.startContainer === preBlock ||
            range.endContainer === preBlock;
        if (!inPre) return null;

        const inCode = codeBlock.contains(range.startContainer) ||
            codeBlock.contains(range.endContainer) ||
            range.startContainer === codeBlock ||
            range.endContainer === codeBlock;
        if (!inCode) {
            const label = preBlock.querySelector('.code-block-language');
            if (label && moveCursorIntoCodeBlockFromLabel(label)) {
                return { handled: true, exited: false };
            }
            if (cursorManager.setCodeBlockCursorOffset(codeBlock, selection, 0)) {
                return { handled: true, exited: false };
            }
            const firstNode = domUtils.getFirstTextNode(codeBlock);
            const newRange = document.createRange();
            if (firstNode) {
                newRange.setStart(firstNode, 0);
            } else {
                newRange.setStart(codeBlock, 0);
            }
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            return { handled: true, exited: false };
        }

        const text = cursorManager.getCodeBlockText(codeBlock);
        const cursorOffset = getCodeBlockCursorOffset(codeBlock, range);
        if (cursorOffset !== null) {
            const { lines, currentLineIndex } =
                cursorManager.getCodeBlockLineInfo(text, cursorOffset);
            const lastLineIndex = getCodeBlockLastNavigableLineIndex(lines, text);

            if (currentLineIndex >= lastLineIndex) {
                const exited = exitEmptyCodeBlockDownFromPre(preBlock, selection, true, true);
                if (exited) scheduleEnsureExitFromPre(preBlock);
                return exited ? { handled: true, exited: true } : null;
            }

            const targetLineIndex = Math.min(currentLineIndex + 1, lastLineIndex);
            const targetOffset = cursorManager.getCodeVerticalTargetOffset(
                codeBlock, text, cursorOffset, targetLineIndex
            );
            if (cursorManager.setCodeBlockCursorOffset(codeBlock, selection, targetOffset)) {
                return { handled: true, exited: false };
            }
        }

        // Fallback: move down via cursor manager, then exit if still stuck in code block.
        const beforeRange = selection.getRangeAt(0);
        const beforeRect = cursorManager._getCaretRect(beforeRange);
        cursorManager.moveCursorDown();
        normalizeVerticalEntryAtInlineCode(beforeRange);
        const afterSelection = window.getSelection();
        if (afterSelection && afterSelection.rangeCount > 0) {
            const afterRange = afterSelection.getRangeAt(0);
            const afterCode = domUtils.getParentElement(afterRange.startContainer, 'CODE') ||
                domUtils.getParentElement(afterRange.endContainer, 'CODE');
            const afterPre = afterCode ? domUtils.getParentElement(afterCode, 'PRE') : null;
            if (afterPre && afterPre === preBlock) {
                const afterRect = cursorManager._getCaretRect(afterRange);
                const movedDown = beforeRect && afterRect
                    ? (afterRect.bottom || 0) > (beforeRect.bottom || 0) + 2
                    : false;
                if (!movedDown) {
                    const exited = exitEmptyCodeBlockDownFromPre(preBlock, selection, true, true);
                    if (exited) scheduleEnsureExitFromPre(preBlock);
                    return exited ? { handled: true, exited: true } : null;
                }
                return { handled: true, exited: false };
            }
            return { handled: true, exited: true };
        }

        return null;
    }

    function focusFrontMatterToggle(pre) {
        if (!pre || !pre.hasAttribute('data-mdw-front-matter')) return false;
        if (!codeBlockManager.focusFrontMatterToggle(pre)) return false;
        if (typeof findLeadingFrontMatterBlock === 'function' && findLeadingFrontMatterBlock(editor) === pre) {
            editor.scrollTop = 0;
        }
        return true;
    }

    function focusFrontMatterAction(pre) {
        if (!pre || !pre.hasAttribute('data-mdw-front-matter')) return false;
        if (!codeBlockManager.focusCodeBlockAction(pre)) return false;
        if (typeof findLeadingFrontMatterBlock === 'function' && findLeadingFrontMatterBlock(editor) === pre) {
            editor.scrollTop = 0;
        }
        return true;
    }

    function moveCursorBelowCollapsedFrontMatter(pre) {
        if (!pre || !editor.contains(pre)) return false;
        const selection = window.getSelection();
        if (!selection) return false;
        if (codeBlockGapManager.moveToGap(pre, 'down', selection, true)) {
            setCodeBlockLanguageNavSelection(null);
            editor.focus();
            return true;
        }
        const next = getNextNavigableNodeAfter(pre);
        if (!next) return false;
        if (next.nodeType === Node.ELEMENT_NODE && next.tagName === 'PRE') {
            if (next.hasAttribute('data-mdw-front-matter')) {
                return focusFrontMatterToggle(next);
            }
            return selectCodeBlockLanguageLabel(next);
        }
        if (next.nodeType === Node.ELEMENT_NODE && next.tagName === 'HR') {
            const range = document.createRange();
            range.selectNode(next);
            selection.removeAllRanges();
            selection.addRange(range);
            setCodeBlockLanguageNavSelection(null);
            editor.focus();
            return true;
        }
        if (placeCursorAtElementBoundary(next, 'start')) {
            setCodeBlockLanguageNavSelection(null);
            editor.focus();
            return true;
        }
        return false;
    }

    function handleCodeBlockArrowUp(selection) {
        if (!selection || selection.rangeCount === 0) return null;
        const range = selection.getRangeAt(0);
        let preBlock = domUtils.getParentElement(range.startContainer, 'PRE');
        if (!preBlock) {
            preBlock = domUtils.getParentElement(range.endContainer, 'PRE');
        }
        if (!preBlock) return null;
        const codeBlock = preBlock.querySelector('code');
        if (!codeBlock) return null;

        const inCode = codeBlock.contains(range.startContainer) ||
            codeBlock.contains(range.endContainer) ||
            range.startContainer === codeBlock ||
            range.endContainer === codeBlock;
        if (!inCode) return null;

        const text = cursorManager.getCodeBlockText(codeBlock);
        const cursorOffset = getCodeBlockCursorOffset(codeBlock, range);
        if (cursorOffset === null) {
            cursorManager.resetCodeVerticalNavigation();
            if (cursorManager.setCodeBlockCursorOffset(codeBlock, selection, 0)) {
                return { handled: true, moved: false };
            }
            return { handled: true, moved: false };
        }

        const { currentLineIndex } =
            cursorManager.getCodeBlockLineInfo(text, cursorOffset);
        if (currentLineIndex <= 0) {
            cursorManager.resetCodeVerticalNavigation();
            if (preBlock.hasAttribute('data-mdw-front-matter')) {
                if (focusFrontMatterToggle(preBlock) || focusFrontMatterAction(preBlock)) {
                    return { handled: true, moved: true };
                }
                cursorManager.setCodeBlockCursorOffset(codeBlock, selection, 0);
                return { handled: true, moved: false };
            }
            if (selectCodeBlockLanguageLabel(preBlock)) {
                return { handled: true, moved: true };
            }
            cursorManager.setCodeBlockCursorOffset(codeBlock, selection, 0);
            return { handled: true, moved: false };
        }

        const targetLineIndex = Math.max(0, currentLineIndex - 1);
        const targetOffset = cursorManager.getCodeVerticalTargetOffset(
            codeBlock, text, cursorOffset, targetLineIndex
        );
        if (cursorManager.setCodeBlockCursorOffset(codeBlock, selection, targetOffset)) {
            return { handled: true, moved: true };
        }
        return { handled: true, moved: false };
    }

    function handleCodeBlockArrowLeft(selection) {
        if (!selection || selection.rangeCount === 0) return null;
        const range = selection.getRangeAt(0);
        if (!range.collapsed) return null;

        let preBlock = domUtils.getParentElement(range.startContainer, 'PRE');
        if (!preBlock) {
            preBlock = domUtils.getParentElement(range.endContainer, 'PRE');
        }
        if (!preBlock) return null;
        const codeBlock = preBlock.querySelector('code');
        if (!codeBlock) return null;

        const inCode = codeBlock.contains(range.startContainer) ||
            codeBlock.contains(range.endContainer) ||
            range.startContainer === codeBlock ||
            range.endContainer === codeBlock;
        if (!inCode) return null;

        const text = cursorManager.getCodeBlockText(codeBlock);
        const normalizedText = text.replace(/[\u200B\u2060\u00A0\s]/g, '');
        if (normalizedText === '') {
            if (preBlock.hasAttribute('data-mdw-front-matter')) {
                if (focusFrontMatterAction(preBlock) || focusFrontMatterToggle(preBlock)) {
                    return { handled: true, moved: true };
                }
                return { handled: true, moved: false };
            }
            if (selectCodeBlockLanguageLabel(preBlock)) {
                return { handled: true, moved: true };
            }
            return { handled: true, moved: false };
        }

        const cursorOffset = getCodeBlockCursorOffset(codeBlock, range);
        if (cursorOffset === null) return null;

        const { lines, lineStartOffsets, currentLineIndex, column } =
            cursorManager.getCodeBlockLineInfo(text, cursorOffset);
        if (currentLineIndex > 0) return null;

        const lineIndex = Math.max(0, Math.min(currentLineIndex, lines.length - 1));
        const lineText = lines[lineIndex] || '';
        const safeColumn = Math.max(0, Math.min(column, lineText.length));
        const lineStartOffset = lineStartOffsets[lineIndex] || 0;
        const beforeCursor = lineText.slice(0, safeColumn);
        const atLineStart = cursorOffset <= lineStartOffset ||
            beforeCursor.replace(/[\u200B\u2060\u00A0]/g, '') === '';
        if (!atLineStart) return null;

        if (preBlock.hasAttribute('data-mdw-front-matter')) {
            if (focusFrontMatterAction(preBlock) || focusFrontMatterToggle(preBlock)) {
                return { handled: true, moved: true };
            }
            return { handled: true, moved: false };
        }
        if (selectCodeBlockLanguageLabel(preBlock)) {
            return { handled: true, moved: true };
        }
        return { handled: true, moved: false };
    }

    function placeCursorAtElementBoundary(element, boundary) {
        const selection = window.getSelection();
        if (!selection || !element) return false;
        if (element.nodeType === Node.ELEMENT_NODE &&
            (element.matches('[data-mdw-callout="true"]') || element.querySelector('[data-mdw-callout="true"]'))) {
            element = cursorManager._getCalloutBoundaryBlock(element, boundary === 'start' ? 'down' : 'up');
            if (element.tagName === 'PRE') element = element.querySelector('code') || element;
        }

        const newRange = document.createRange();
        if (boundary === 'start') {
            const firstTextNode = domUtils.getFirstTextNode(element);
            if (firstTextNode) {
                newRange.setStart(firstTextNode, 0);
            } else {
                newRange.setStart(element, 0);
            }
        } else {
            const lastTextNode = domUtils.getLastTextNode(element);
            if (lastTextNode) {
                newRange.setStart(lastTextNode, lastTextNode.textContent.length);
            } else {
                newRange.setStart(element, element.childNodes.length);
            }
        }
        newRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(newRange);
        return true;
    }

    // 上のブロックからコードブロックへ入るときの移動先。段落から移動するときと同じく、
    // ↓は言語ラベルを選択し、→はコードの先頭に置く。
    function enterCodeBlockFromAbove(pre, selection, direction) {
        if (direction === 'down' && selectCodeBlockLanguageLabel(pre)) {
            return true;
        }
        const code = pre.querySelector('code');
        return !!code && cursorManager.setCodeBlockCursorOffset(code, selection, 0);
    }

    // 水平線から指定方向にカーソルを移動
    function navigateFromHR(hr, direction) {
        const selection = window.getSelection();
        if (!selection) return false;
        const newRange = document.createRange();

        if (direction === 'up' || direction === 'left') {
            // 水平線の前の要素へ移動
            let prevElement = getPreviousElementSibling(hr);
            if (prevElement) {
                // 前の要素がHRの場合はそのHRを選択
                if (prevElement.tagName === 'HR') {
                    newRange.selectNode(prevElement);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    return true;
                }
                // 段落の行頭から↑/←と同じ位置へ。←で表に入るときは下の処理で右端に置く。
                if (prevElement.tagName === 'PRE' && moveCursorToCodeBlockLastContentLineEnd(prevElement, selection)) {
                    return true;
                }
                const placed = direction === 'up'
                    ? cursorManager.placeCursorAtLastVisualLineStart(prevElement, selection)
                    : !prevElement.classList.contains('md-table-wrapper') &&
                        cursorManager.placeCursorAtBlockEnd(prevElement, selection);
                if (placed) return true;
                const boundary = direction === 'up' ? 'start' : 'end';
                return placeCursorAtElementBoundary(prevElement, boundary);
            }
            // 前に要素がない場合、新しい段落を作成
            const newParagraph = document.createElement('p');
            newParagraph.appendChild(document.createElement('br'));
            hr.before(newParagraph);
            return placeCursorAtElementBoundary(newParagraph, 'start');
        } else if (direction === 'down' || direction === 'right') {
            // 水平線の後の要素へ移動
            let nextElement = getNextElementSibling(hr);
            if (nextElement) {
                // 次の要素がHRの場合はそのHRを選択
                if (nextElement.tagName === 'HR') {
                    newRange.selectNode(nextElement);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    return true;
                }
                if (nextElement.tagName === 'PRE' && enterCodeBlockFromAbove(nextElement, selection, direction)) {
                    return true;
                }
                if (cursorManager.placeCursorAtLeadingImageLine(nextElement, selection)) {
                    return true;
                }
                return placeCursorAtElementBoundary(nextElement, 'start');
            }
            // 後ろに要素がない場合、新しい段落を作成
            const newParagraph = document.createElement('p');
            const br = document.createElement('br');
            newParagraph.appendChild(br);
            hr.after(newParagraph);
            return placeCursorAtElementBoundary(newParagraph, 'start');
        }
        return false;
    }

    function getTopLevelBlock(node) {
        if (!node || node === editor) return null;
        let current = node;
        while (current.parentElement && current.parentElement !== editor) {
            current = current.parentElement;
        }
        return current.parentElement === editor ? current : null;
    }

    function getPreviousTopLevelNavigableSibling(node) {
        if (!node || !node.parentNode) return null;
        let prev = node.previousSibling;
        while (prev) {
            if (prev.nodeType === Node.TEXT_NODE) {
                const text = (prev.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0]/g, '');
                if (text.trim() !== '') {
                    return prev;
                }
                prev = prev.previousSibling;
                continue;
            }
            if (prev.nodeType === Node.ELEMENT_NODE) {
                if (isNavigationExcludedElement(prev)) {
                    prev = prev.previousSibling;
                    continue;
                }
                return prev;
            }
            prev = prev.previousSibling;
        }
        return null;
    }

    function isRangeOnFirstLogicalLineInTopLevelNode(range, topLevelNode) {
        if (!range || !topLevelNode) return false;
        try {
            const beforeRange = document.createRange();
            beforeRange.selectNodeContents(topLevelNode);
            beforeRange.setEnd(range.startContainer, range.startOffset);
            const beforeText = (beforeRange.toString() || '').replace(/[\u200B\u2060\uFEFF]/g, '');
            return !beforeText.includes('\n');
        } catch (e) {
            return false;
        }
    }

    function isAtEscapedMarkdownLineHead(range, topLevelNode) {
        if (!range || !range.collapsed || !topLevelNode) {
            return false;
        }
        try {
            const beforeRange = document.createRange();
            beforeRange.selectNodeContents(topLevelNode);
            beforeRange.setEnd(range.startContainer, range.startOffset);
            const beforeText = (beforeRange.toString() || '').replace(/[\u200B\u2060\uFEFF]/g, '');
            if (beforeText !== '') {
                return false;
            }

            const headText = (topLevelNode.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '');
            return /^\\[`*_{}\[\]()#+.!|>~-]/.test(headText);
        } catch (e) {
            return false;
        }
    }

    function isCaretAdjacentToInlineCode(range, key = null) {
        if (!range || !range.collapsed) {
            return false;
        }
        const container = range.startContainer;
        if (!container) {
            return false;
        }

        const isBoundaryOnlyTextNode = (node) =>
            !!node &&
            node.nodeType === Node.TEXT_NODE &&
            (node.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '') === '';
        const resolveInlineCodeCandidate = (node, direction) => {
            let current = node;
            while (current && isBoundaryOnlyTextNode(current)) {
                current = direction === 'next' ? current.nextSibling : current.previousSibling;
            }
            if (isInlineCodeNode(current)) {
                return current;
            }
            if (current &&
                current.nodeType === Node.ELEMENT_NODE &&
                cursorManager) {
                if (direction === 'next' &&
                    typeof cursorManager._getLeadingInlineCodeElement === 'function') {
                    return cursorManager._getLeadingInlineCodeElement(current);
                }
                if (direction === 'prev' &&
                    typeof cursorManager._getTrailingInlineCodeElement === 'function') {
                    return cursorManager._getTrailingInlineCodeElement(current);
                }
            }
            return null;
        };

        if (container.nodeType === Node.TEXT_NODE) {
            const text = container.textContent || '';
            const safeOffset = Math.max(0, Math.min(range.startOffset, text.length));
            const prefix = text.slice(0, safeOffset).replace(/[\u200B\u2060\uFEFF]/g, '');
            const suffix = text.slice(safeOffset).replace(/[\u200B\u2060\uFEFF]/g, '');
            // Route the step that lands on a code boundary as well. On the first
            // line, native arrows can skip the outside edge and enter empty code.
            const nextStepReachesCode = suffix.length <= (key === 'ArrowRight' ? 1 : 0);
            const previousStepReachesCode = prefix.length <= (key === 'ArrowLeft' ? 1 : 0);
            if (nextStepReachesCode && resolveInlineCodeCandidate(container.nextSibling, 'next')) {
                return true;
            }
            if (previousStepReachesCode && resolveInlineCodeCandidate(container.previousSibling, 'prev')) {
                return true;
            }
            return false;
        }

        if (container.nodeType !== Node.ELEMENT_NODE) {
            return false;
        }

        const childNodes = container.childNodes || [];
        const safeOffset = Math.max(0, Math.min(range.startOffset, childNodes.length));
        const nextNode = childNodes[safeOffset] || null;
        if (resolveInlineCodeCandidate(nextNode, 'next')) {
            return true;
        }
        const prevNode = safeOffset > 0 ? childNodes[safeOffset - 1] : null;
        if (resolveInlineCodeCandidate(prevNode, 'prev')) {
            return true;
        }
        return false;
    }

    // Native ArrowRight from the end of a block can skip rendered previews
    // or stop after them, as their source is hidden. Custom navigation
    // selects their label, as it does from every other line.
    function isRangeAtEndBeforeHiddenSourceCodeBlock(range, block) {
        let next = block.nextSibling;
        while (next && next.nodeType === Node.TEXT_NODE && /^\s*$/.test(next.textContent || '')) {
            next = next.nextSibling;
        }
        if (!next || next.nodeType !== Node.ELEMENT_NODE || next.tagName !== 'PRE' ||
            (next.getAttribute('data-mermaid-view') !== 'diagram' &&
                next.getAttribute('data-math-view') !== 'preview' &&
                next.getAttribute('data-html-view') !== 'preview')) {
            return false;
        }
        const rest = document.createRange();
        rest.setStart(range.startContainer, range.startOffset);
        rest.setEnd(block, block.childNodes.length);
        return rest.toString().replace(/[​⁠﻿]/g, '') === '';
    }

    function shouldUseNativeArrowForTopLine(e) {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') {
            return false;
        }

        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) {
            return false;
        }

        const range = selection.getRangeAt(0);
        if (!editor.contains(range.startContainer)) {
            return false;
        }
        if (isCursorOnCheckbox() || isHRSelected()) {
            return false;
        }
        if (domUtils.getParentElement(range.startContainer, 'TABLE')) {
            return false;
        }
        // リスト内の上下左右は独自ナビゲーションで安定化しているため、
        // ネイティブ矢印移動へフォールバックしない。
        if ((range.startContainer.nodeType === Node.ELEMENT_NODE &&
                (range.startContainer.tagName === 'LI' ||
                    range.startContainer.tagName === 'UL' ||
                    range.startContainer.tagName === 'OL')) ||
            domUtils.getParentElement(range.startContainer, 'LI') ||
            domUtils.getParentElement(range.startContainer, 'UL') ||
            domUtils.getParentElement(range.startContainer, 'OL')) {
            return false;
        }

        const currentCode = domUtils.getParentElement(range.startContainer, 'CODE');
        if (currentCode) {
            return false;
        }
        if (domUtils.getParentElement(range.startContainer, 'PRE')) {
            return false;
        }
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
            cursorManager &&
            typeof cursorManager.hasActiveInlineCodeBoundaryState === 'function' &&
            cursorManager.hasActiveInlineCodeBoundaryState()) {
            return false;
        }
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
            isCaretAdjacentToInlineCode(range, e.key)) {
            return false;
        }
        // 画像境界（左/右エッジ）では独自ナビゲーションを優先する。
        // ネイティブ矢印にフォールバックすると、WebView実装依存で
        // 移動できないことがあるため。
        if (cursorManager) {
            const imageAhead = typeof cursorManager._getImageAheadFromCollapsedRange === 'function'
                ? cursorManager._getImageAheadFromCollapsedRange(range)
                : null;
            const imageBehind = typeof cursorManager._getImageBehindFromCollapsedRange === 'function'
                ? cursorManager._getImageBehindFromCollapsedRange(range)
                : null;
            if (imageAhead || imageBehind) {
                return false;
            }
        }

        const anchorNode = (() => {
            if (range.startContainer !== editor) {
                return range.startContainer;
            }
            const children = Array.from(editor.childNodes || []);
            const safeOffset = Math.max(0, Math.min(range.startOffset, children.length));
            if (safeOffset > 0) {
                return children[safeOffset - 1];
            }
            if (safeOffset < children.length) {
                return children[safeOffset];
            }
            return null;
        })();

        const topLevelBlock = getTopLevelBlock(anchorNode || range.startContainer);
        if (!topLevelBlock) {
            return false;
        }

        if (e.key === 'ArrowRight' && isAtEscapedMarkdownLineHead(range, topLevelBlock)) {
            // WebView native ArrowRight can get stuck at escaped markers (e.g. "\*foo").
            // Force custom cursor navigation for this boundary case.
            return false;
        }

        if (topLevelBlock.nodeType === Node.ELEMENT_NODE &&
            (topLevelBlock.tagName === 'LI' || topLevelBlock.tagName === 'TD' ||
                topLevelBlock.tagName === 'TH' || topLevelBlock.tagName === 'PRE')) {
            return false;
        }
        if (topLevelBlock.nodeType === Node.ELEMENT_NODE &&
            !isCaretNearBlockTop(range, topLevelBlock)) {
            return false;
        }
        if (getPreviousTopLevelNavigableSibling(topLevelBlock)) {
            return false;
        }
        if (e.key === 'ArrowRight' && isRangeAtEndBeforeHiddenSourceCodeBlock(range, topLevelBlock)) {
            return false;
        }
        return isRangeOnFirstLogicalLineInTopLevelNode(range, topLevelBlock);
    }

    // 段落内の画像は独立した行なので、リスト項目などの専用の上下移動より先に、
    // テキストの行と画像の行を1行ずつたどる。
    function moveVerticallyAcrossBlockImages(e, direction) {
        if (!cursorManager._moveVerticallyAcrossBlockImages(window.getSelection(), direction)) {
            return false;
        }
        e.preventDefault();
        e.stopPropagation();
        syncImageCaretEdgeIndicatorsNow();
        return true;
    }

    function moveCursorUpFromFootnoteToCodeGap() {
        return codeBlockGapManager.moveUpFromFootnote(window.getSelection(), (range, content) => {
            const firstRange = document.createRange();
            footnoteManager.setCaretAtContentEdge(firstRange, content, true);
            const firstRect = cursorManager._getVisualCaretRectForRange(firstRange);
            const caretRect = cursorManager._getVisualCaretRectForRange(range);
            if (firstRect?.height > 0 && caretRect?.height > 0) {
                return cursorManager._isSameVisualLine(firstRect, caretRect);
            }
            return range.startContainer === firstRange.startContainer && range.startOffset === firstRange.startOffset;
        });
    }

    function prepareInlineCodeSelectionArrow(e) {
        if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey ||
            (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
        const selection = window.getSelection();
        if (!selection?.rangeCount) return;
        const range = selection.getRangeAt(0);
        const focus = selection.focusNode || range.startContainer;
        let code = domUtils.getParentElement(focus, 'CODE');
        if (!code && focus.nodeType === Node.TEXT_NODE && domUtils.getCaretAnchorOffset(focus) >= 0) {
            code = cursorManager._getTrailingInlineCodeElement(focus.previousSibling) ||
                cursorManager._getLeadingInlineCodeElement(focus.nextSibling);
        }
        if (!code || domUtils.getParentElement(code, 'PRE') || domUtils.getTextWithoutCaretAnchors(code) === '') return;
        const boundary = cursorManager._getInlineCodeBoundaryElement(code);
        const textNodes = domUtils.getTextNodes(code);
        const focusOffset = selection.focusOffset ?? range.startOffset;
        const focusAnchorOffset = domUtils.getCaretAnchorOffset(focus);
        const prefix = focus.nodeType === Node.TEXT_NODE ? focus.textContent.slice(0, focusOffset) : null;
        const suffix = focus.nodeType === Node.TEXT_NODE ? focus.textContent.slice(focusOffset) : null;
        const atLeftAnchor = focus === boundary.previousSibling &&
            (suffix === '' || (focusAnchorOffset === focusOffset && suffix.length === 1));
        const atRightAnchor = focus === boundary.nextSibling &&
            (prefix === '' || (focusAnchorOffset === 0 && prefix.length === 1));
        if (selection.isCollapsed) {
            if (atLeftAnchor && e.key === 'ArrowRight') {
                cursorManager._placeCursorInsideInlineCodeStart(code, selection);
            } else if (atRightAnchor && e.key === 'ArrowLeft') {
                const text = textNodes[textNodes.length - 1];
                placeCollapsedCaret(selection, text, text.textContent.length);
            }
        }
        for (const anchor of [boundary.previousSibling, boundary.nextSibling]) {
            const offset = domUtils.getCaretAnchorOffset(anchor);
            if (offset >= 0) {
                anchor.deleteData(offset, 1);
                delete anchor.mdwCaretAnchor;
            }
        }
        cursorManager.clearInlineCodeBoundaryState();
    }


    function moveCursorUpWithListFallback() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) {
            cursorManager.moveCursorUp(notifyChange);
            syncImageCaretEdgeIndicatorsNow();
            return;
        }

        const beforeRange = selection.getRangeAt(0).cloneRange();
        const beforeContainer = beforeRange.startContainer;
        const beforeOffset = beforeRange.startOffset;
        const currentListItem = getListItemFromRange(beforeRange, 'up');
        const beforeRect = cursorManager && typeof cursorManager._getCaretRect === 'function'
            ? cursorManager._getCaretRect(beforeRange)
            : null;
        const beforeX = beforeRect ? (beforeRect.left || beforeRect.x || 0) : 0;
        const beforeTop = beforeRect ? (beforeRect.top || beforeRect.y || 0) : null;

        cursorManager.moveCursorUp(notifyChange);
        normalizeVerticalEntryAtInlineCode(beforeRange);

        const afterSelection = window.getSelection();
        if (!afterSelection || !afterSelection.rangeCount) {
            syncImageCaretEdgeIndicatorsNow();
            return;
        }

        const afterRange = afterSelection.getRangeAt(0);
        const moved =
            afterRange.startContainer !== beforeContainer ||
            afterRange.startOffset !== beforeOffset;
        const afterRect = cursorManager && typeof cursorManager._getCaretRect === 'function'
            ? cursorManager._getCaretRect(afterRange)
            : null;
        const afterTop = afterRect ? (afterRect.top || afterRect.y || 0) : null;
        const movedDownByMistake = Number.isFinite(beforeTop) &&
            Number.isFinite(afterTop) &&
            afterTop > beforeTop + 2;

        if (!currentListItem) {
            syncImageCaretEdgeIndicatorsNow(afterSelection);
            return;
        }

        if (!cursorManager ||
            typeof cursorManager._getAdjacentListItem !== 'function' ||
            typeof cursorManager._placeCursorInListItemAtX !== 'function') {
            syncImageCaretEdgeIndicatorsNow(afterSelection);
            return;
        }

        const prevListItem = cursorManager._getAdjacentListItem(currentListItem, 'prev');
        if (!prevListItem || prevListItem === currentListItem) {
            syncImageCaretEdgeIndicatorsNow(afterSelection);
            return;
        }

        if (!moved || movedDownByMistake) {
            cursorManager._placeCursorInListItemAtX(prevListItem, beforeX, 'up', afterSelection);
            syncImageCaretEdgeIndicatorsNow(afterSelection);
            return;
        }
        syncImageCaretEdgeIndicatorsNow(afterSelection);
    }

    function normalizeUpwardEntryAtCheckbox(beforeRange) {
        const selection = window.getSelection();
        if (!beforeRange || !selection || !selection.rangeCount || !selection.isCollapsed) return false;

        const afterRange = selection.getRangeAt(0);
        const listItem = domUtils.getParentElement(afterRange.startContainer, 'LI');
        const previousListItem = domUtils.getParentElement(beforeRange.startContainer, 'LI');
        if (!listItem || !editor.contains(listItem) || listItem === previousListItem) return false;
        if (!listItem.querySelector(':scope > input[type="checkbox"]')) return false;

        lastCaretIntentSource = 'keyboard';
        if (cursorManager && typeof cursorManager.clearInlineCodeBoundaryState === 'function') {
            cursorManager.clearInlineCodeBoundaryState();
        }
        placeCollapsedCaret(selection, listItem, 0);
        return true;
    }

    function restoreTaskTextHorizontalPosition(beforeRect) {
        const selection = window.getSelection();
        if (!beforeRect || !Number.isFinite(beforeRect.left) || !selection ||
            !selection.rangeCount || !selection.isCollapsed || !document.caretRangeFromPoint) return false;

        const range = selection.getRangeAt(0);
        if (range.startContainer.nodeType !== Node.TEXT_NODE || !range.startContainer.textContent) return false;
        const afterRect = cursorManager._getCaretRect(range);
        if (!afterRect || !(afterRect.height > 0) || Math.abs(afterRect.left - beforeRect.left) <= 1) return false;

        const target = document.caretRangeFromPoint(beforeRect.left, afterRect.top + afterRect.height / 2);
        if (!target || target.startContainer.nodeType !== Node.TEXT_NODE || !editor.contains(target.startContainer)) return false;
        const block = getClosestBlockElement(range.startContainer);
        if (!block || block.tagName === 'PRE' || getClosestBlockElement(target.startContainer) !== block) return false;
        const targetRect = cursorManager._getCaretRect(target);
        if (!targetRect || Math.abs(targetRect.top - afterRect.top) > 2 ||
            Math.abs(targetRect.left - beforeRect.left) >= Math.abs(afterRect.left - beforeRect.left)) return false;

        selection.removeAllRanges();
        selection.addRange(target);
        return true;
    }

    function handleVerticalNavigation(navigate, direction) {
        const selection = window.getSelection();
        const beforeRange = selection && selection.rangeCount
            ? selection.getRangeAt(0).cloneRange()
            : null;
        const beforeListItem = beforeRange
            ? domUtils.getParentElement(beforeRange.startContainer, 'LI')
            : null;
        const fromTaskText = beforeRange && beforeRange.collapsed &&
            beforeListItem && hasCheckboxAtStart(beforeListItem) && !isCursorOnCheckbox() &&
            !(beforeRange.startContainer.nodeType === Node.ELEMENT_NODE &&
                ['INPUT', 'UL', 'OL', 'IMG'].includes(beforeRange.startContainer.tagName));
        const beforeRect = fromTaskText && cursorManager && typeof cursorManager._getCaretRect === 'function'
            ? cursorManager._getCaretRect(beforeRange)
            : null;
        const handled = navigate();
        if (fromTaskText) {
            // Text-to-text movement keeps the horizontal position, even when a
            // browser or empty-item fallback lands at the checkbox boundary.
            const checkbox = isCursorOnCheckbox();
            if (checkbox && editor.contains(checkbox)) {
                const listItem = checkbox.parentElement;
                if (beforeRect && Number.isFinite(beforeRect.left) &&
                    typeof cursorManager._placeCursorInListItemAtX === 'function') {
                    cursorManager._placeCursorInListItemAtX(listItem, beforeRect.left, direction, selection);
                }
                if (isCursorOnCheckbox()) {
                    let textNode = getFirstDirectTextNodeAfterCheckbox(listItem);
                    if (!textNode) {
                        textNode = document.createTextNode('');
                        listItem.insertBefore(textNode, checkbox.nextSibling);
                    }
                    placeCollapsedCaret(selection, textNode, getCheckboxTextMinOffset(listItem));
                }
            }
            restoreTaskTextHorizontalPosition(beforeRect);
        } else if (direction === 'up') {
            normalizeUpwardEntryAtCheckbox(beforeRange);
        }
        return handled;
    }

    function normalizeVerticalEntryAtInlineCode(beforeRange = null) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) {
            return false;
        }

        const afterRange = selection.getRangeAt(0);
        if (beforeRange?.collapsed && beforeRange.startContainer === afterRange.startContainer &&
            beforeRange.startOffset === afterRange.startOffset) {
            return false;
        }
        let codeElement = domUtils.getParentElement(afterRange.startContainer, 'CODE');
        if (!codeElement) {
            // Chromium can report a code-only empty line as its paragraph boundary,
            // including the boundary between the code and a trailing BR.
            const block = afterRange.startContainer.nodeType === Node.ELEMENT_NODE
                ? afterRange.startContainer
                : afterRange.startContainer.parentElement;
            const leadingCode = block && block !== editor && domUtils.isBlockElement(block)
                ? cursorManager._getLeadingInlineCodeElement(block)
                : null;
            const isCodeOnlyLine = leadingCode && Array.from(block.childNodes).every(node =>
                node === cursorManager._getInlineCodeBoundaryElement(leadingCode) ||
                (node.nodeType === Node.TEXT_NODE && domUtils.getTextWithoutCaretAnchors(node) === '') ||
                (node.nodeType === Node.ELEMENT_NODE && (node.tagName === 'BR' ||
                    node.getAttribute('data-exclude-from-markdown') === 'true'))
            );
            if (isCodeOnlyLine && domUtils.getTextWithoutCaretAnchors(leadingCode) === '') {
                codeElement = leadingCode;
            }
        }
        const preBlock = codeElement ? domUtils.getParentElement(codeElement, 'PRE') : null;
        if (!codeElement || preBlock) {
            return false;
        }

        if (beforeRange && beforeRange.collapsed) {
            const beforeCode = domUtils.getParentElement(beforeRange.startContainer, 'CODE');
            const beforePre = beforeCode ? domUtils.getParentElement(beforeCode, 'PRE') : null;
            if (beforeCode === codeElement && !beforePre) {
                return false;
            }
        }

        // Empty code has one editing position. Confirm it inside the code instead
        // of applying the outside-left rule used for nonempty leading code.
        if (domUtils.getTextWithoutCaretAnchors(codeElement) === '') {
            return cursorManager._placeCursorInsideInlineCodeStart(codeElement, selection);
        }

        let atInlineCodeStart = false;
        try {
            const tempRange = document.createRange();
            tempRange.selectNodeContents(codeElement);
            tempRange.setEnd(afterRange.startContainer, afterRange.startOffset);
            const logicalOffset = (tempRange.toString() || '').replace(/[\u200B\u2060\uFEFF]/g, '').length;
            atInlineCodeStart = logicalOffset <= 0;
        } catch (e) {
            try {
                const startRange = document.createRange();
                startRange.selectNodeContents(codeElement);
                startRange.collapse(true);
                atInlineCodeStart = afterRange.compareBoundaryPoints(Range.START_TO_START, startRange) === 0;
            } catch (_err) {
                atInlineCodeStart = false;
            }
        }
        if (!atInlineCodeStart) {
            return false;
        }

        let block = codeElement.parentElement;
        while (block && block !== editor && !domUtils.isBlockElement(block)) {
            block = block.parentElement;
        }
        if (!block || block === editor) {
            return false;
        }

        const leadingInlineCode = typeof cursorManager._getLeadingInlineCodeElement === 'function'
            ? cursorManager._getLeadingInlineCodeElement(block)
            : null;
        if (leadingInlineCode !== codeElement) {
            return false;
        }

        if (typeof cursorManager._placeCursorBeforeInlineCodeElement !== 'function') {
            return false;
        }
        return !!cursorManager._placeCursorBeforeInlineCodeElement(codeElement, selection);
    }

    function getInlineCodeAtOutsideLeftBoundary(range) {
        if (!range || !range.collapsed) {
            return null;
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
            const raw = node.textContent || '';
            return raw === '' || raw.replace(/[\u200B\u2060\uFEFF]/g, '') === '';
        };

        const container = range.startContainer;
        const offset = range.startOffset;

        if (container.nodeType === Node.TEXT_NODE) {
            if (!isBoundaryOnlyTextNode(container)) {
                return null;
            }
            const nextSibling = container.nextSibling;
            return isInlineCodeElement(nextSibling) ? nextSibling : null;
        }

        if (container.nodeType !== Node.ELEMENT_NODE) {
            return null;
        }

        const candidate = container.childNodes[offset] || null;
        if (isInlineCodeElement(candidate)) {
            return candidate;
        }
        if (isBoundaryOnlyTextNode(candidate) && isInlineCodeElement(candidate.nextSibling)) {
            return candidate.nextSibling;
        }
        return null;
    }

    function moveCursorDownFromInlineCodeOutsideLeftBoundary(range, selection) {
        if (!selection || !range || !range.collapsed) {
            return false;
        }

        const inlineCode = getInlineCodeAtOutsideLeftBoundary(range);
        if (!inlineCode) {
            return false;
        }

        const currentListItem = getListItemFromRange(range, 'down') || domUtils.getParentElement(inlineCode, 'LI');
        if (currentListItem) {
            const nextListItem = cursorManager && typeof cursorManager._getAdjacentListItem === 'function'
                ? cursorManager._getAdjacentListItem(currentListItem, 'next')
                : currentListItem.nextElementSibling;
            if (nextListItem) {
                let moved = false;
                if (cursorManager &&
                    typeof cursorManager._placeCursorInListItemAtX === 'function' &&
                    typeof cursorManager._getCaretRect === 'function') {
                    const caretRect = cursorManager._getCaretRect(range);
                    if (caretRect) {
                        const currentX = caretRect.left || caretRect.x || 0;
                        moved = cursorManager._placeCursorInListItemAtX(nextListItem, currentX, 'down', selection);
                    }
                }
                if (!moved) {
                    moved = placeCursorAtListItemStart(nextListItem);
                }
                if (moved) {
                    return true;
                }
            }
        }

        let block = inlineCode.parentElement;
        while (block && block !== editor && !domUtils.isBlockElement(block)) {
            block = block.parentElement;
        }
        if (!block || block === editor) {
            return false;
        }

        let structureAnchor = block;
        if (block.tagName === 'LI') {
            let outerList = block.parentElement;
            while (outerList && outerList.parentElement && outerList.parentElement.tagName === 'LI') {
                const parentListItem = outerList.parentElement;
                const parentList = parentListItem ? parentListItem.parentElement : null;
                if (parentList && (parentList.tagName === 'UL' || parentList.tagName === 'OL')) {
                    outerList = parentList;
                } else {
                    break;
                }
            }
            if (outerList && (outerList.tagName === 'UL' || outerList.tagName === 'OL')) {
                structureAnchor = outerList;
            }
        }

        const nextElement = getNextElementSibling(structureAnchor);
        if (!nextElement) {
            return false;
        }

        if (nextElement.tagName === 'HR') {
            const hrRange = document.createRange();
            hrRange.selectNode(nextElement);
            selection.removeAllRanges();
            selection.addRange(hrRange);
            return true;
        }

        if (nextElement.tagName === 'PRE' && nextElement.querySelector('code')) {
            return enterCodeBlockFromAbove(nextElement, selection, 'down');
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

    const ctrlNavSuppressWindowMs = 200;

    function recordCtrlNavHandled(direction, fromCommand) {
        if (!direction) return;
        lastCtrlNavDirection = direction;
        if (fromCommand) {
            lastCtrlNavCommandTs = Date.now();
        } else {
            lastCtrlNavKeydownTs = Date.now();
        }
    }

    function shouldSuppressKeydownNav(direction) {
        if (!direction) return false;
        if (lastCtrlNavDirection !== direction) return false;
        return Date.now() - lastCtrlNavCommandTs < ctrlNavSuppressWindowMs;
    }

    function shouldSuppressCommandNav(direction) {
        if (!direction) return false;
        if (lastCtrlNavDirection !== direction) return false;
        return Date.now() - lastCtrlNavKeydownTs < ctrlNavSuppressWindowMs;
    }

    function createArrowNavEventFromDirection(direction, repeat = false) {
        const keyMap = {
            up: 'ArrowUp',
            down: 'ArrowDown',
            left: 'ArrowLeft',
            right: 'ArrowRight',
        };
        const arrowKey = keyMap[direction];
        if (!arrowKey) return null;

        return {
            key: arrowKey,
            ctrlKey: false,
            metaKey: false,
            altKey: false,
            shiftKey: false,
            repeat: !!repeat,
            isComposing: false,
            preventDefault: () => { },
            stopPropagation: () => { }
        };
    }

    function moveSelectionWithNativeNav(direction) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) {
            return false;
        }
        if (typeof selection.modify !== 'function') {
            return false;
        }

        const navMap = {
            up: { alter: 'backward', granularity: 'line' },
            down: { alter: 'forward', granularity: 'line' },
            left: { alter: 'backward', granularity: 'character' },
            right: { alter: 'forward', granularity: 'character' },
        };
        const nav = navMap[direction];
        if (!nav) {
            return false;
        }

        const restoreRange = selection.getRangeAt(0).cloneRange();
        try {
            selection.modify('move', nav.alter, nav.granularity);
        } catch (e) {
            return false;
        }

        if (!selection.rangeCount) {
            selection.addRange(restoreRange);
            return false;
        }
        const afterRange = selection.getRangeAt(0);
        if (!editor.contains(afterRange.startContainer)) {
            selection.removeAllRanges();
            selection.addRange(restoreRange);
            return false;
        }
        return true;
    }

    function rangesShareSameCaretPosition(rangeA, rangeB) {
        if (!rangeA || !rangeB) return false;
        if (!rangeA.collapsed || !rangeB.collapsed) return false;
        try {
            return rangeA.compareBoundaryPoints(Range.START_TO_START, rangeB) === 0 &&
                rangeA.compareBoundaryPoints(Range.END_TO_END, rangeB) === 0;
        } catch (e) {
            return false;
        }
    }

    function placeCollapsedCaret(selection, node, offset) {
        const range = document.createRange();
        range.setStart(node, offset);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    function placeCollapsedCaretAfter(selection, node) {
        const range = document.createRange();
        range.setStartAfter(node);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }

    function applySelectionRange(selection, range) {
        if (!selection || !range) return false;
        try {
            selection.removeAllRanges();
            selection.addRange(range);
            return true;
        } catch (e) {
            return false;
        }
    }

    function isRangeAtBlockTextStart(range, block) {
        if (!range || !block || !range.collapsed) {
            return false;
        }
        if (isRangeAtTopLevelBoundaryBeforeBlock(range, block)) {
            return true;
        }
        try {
            const prefixRange = document.createRange();
            prefixRange.selectNodeContents(block);
            prefixRange.setEnd(range.startContainer, range.startOffset);
            const beforeText = prefixRange.toString().replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '');
            return beforeText.length === 0;
        } catch (e) {
            return false;
        }
    }

    function ensureBlockHasCaretPlaceholder(block) {
        if (!block || block.nodeType !== Node.ELEMENT_NODE) return;
        const hasMeaningfulChild = Array.from(block.childNodes || []).some((child) => {
            if (!child) return false;
            if (child.nodeType === Node.TEXT_NODE) {
                return (child.textContent || '').replace(/[\u200B\u2060\uFEFF]/g, '') !== '';
            }
            if (child.nodeType !== Node.ELEMENT_NODE) return false;
            if (child.tagName === 'BR') return true;
            if (child.tagName === 'UL' || child.tagName === 'OL') return true;
            if (child.getAttribute && child.getAttribute('data-exclude-from-markdown') === 'true') return false;
            return true;
        });
        if (!hasMeaningfulChild) {
            block.appendChild(document.createElement('br'));
        }
    }

    function isEmptyAnchorElement(anchor) {
        if (!anchor || anchor.tagName !== 'A') return false;
        if (anchor.querySelector && anchor.querySelector('img')) return false;

        const text = (anchor.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '');
        if (text !== '') return false;

        const hasMeaningfulChild = Array.from(anchor.childNodes || []).some((child) => {
            if (!child) return false;
            if (child.nodeType === Node.TEXT_NODE) {
                return (child.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') !== '';
            }
            if (child.nodeType !== Node.ELEMENT_NODE) return false;
            return child.tagName !== 'BR';
        });

        return !hasMeaningfulChild;
    }

    function cleanupEmptyAnchorsInBlock(block) {
        if (!block || block.nodeType !== Node.ELEMENT_NODE || typeof block.querySelectorAll !== 'function') {
            return;
        }
        const anchors = Array.from(block.querySelectorAll('a'));
        anchors.forEach((anchor) => {
            if (isEmptyAnchorElement(anchor)) {
                anchor.remove();
            }
        });
    }

    function finalizeCtrlKDeleteTurn() {
        pendingDeleteListItem = null;
        pendingCtrlKDeleteSync = false;
        suppressNextNativeCtrlKDelete = true;
        setTimeout(() => {
            suppressNextNativeCtrlKDelete = false;
        }, 0);
    }

    function finishCtrlKDocumentChange() {
        domUtils.ensureInlineCodeSpaces();
        domUtils.cleanupGhostStyles();
        tableManager.wrapTables();
        applyImageRenderSizes();
        hideImageResizeOverlaySafely();
        finalizeCtrlKDeleteTurn();
        notifyChangeImmediate();
    }

    function getCtrlKBlockEndBoundary(targetRange, block) {
        if (!block || block.nodeType !== Node.ELEMENT_NODE) {
            return {
                container: block,
                offset: block?.textContent?.length || 0
            };
        }

        if (block.tagName !== 'LI' || !isRangeInListItemDirectContent(targetRange, block)) {
            return {
                container: block,
                offset: block.childNodes ? block.childNodes.length : 0
            };
        }

        const childNodes = Array.from(block.childNodes || []);
        const nestedListIndex = childNodes.findIndex(
            (child) => child &&
                child.nodeType === Node.ELEMENT_NODE &&
                (child.tagName === 'UL' || child.tagName === 'OL')
        );

        return {
            container: block,
            offset: nestedListIndex >= 0 ? nestedListIndex : childNodes.length
        };
    }

    function getCtrlKLineSuffix(caret, block, inlineNodes) {
        const contents = document.createRange();
        if (inlineNodes.length) {
            // Chromium can type the first paragraph directly into the editor.
            // Its inline siblings belong to the same line, up to the next block.
            contents.setStartBefore(inlineNodes[0]);
            contents.setEndAfter(inlineNodes[inlineNodes.length - 1]);
        } else {
            contents.selectNodeContents(block);
            const end = getCtrlKBlockEndBoundary(caret, block);
            contents.setEnd(end.container, end.offset);
        }
        const suffix = contents.cloneRange();
        const position = contents.comparePoint(caret.startContainer, caret.startOffset);
        if (position === 0) suffix.setStart(caret.startContainer, caret.startOffset);
        if (position > 0) suffix.collapse(false);

        const boundaries = 'br, p, div, h1, h2, h3, h4, h5, h6, ul, ol, pre, table, hr, blockquote, .md-table-structure-handle';
        const candidates = inlineNodes.length
            ? inlineNodes.flatMap(node => node.nodeName === 'BR' ? [node] : Array.from(node.querySelectorAll?.(boundaries) || []))
            : block.querySelectorAll?.(boundaries) || [];
        const inlineRun = inlineNodes.length ? contents : null;
        let previousBoundary = null;
        for (const boundary of candidates) {
            if (!contents.intersectsNode(boundary) || boundary.contains(suffix.startContainer) ||
                boundary.parentElement.closest('[contenteditable="false"]')) continue;
            if (!suffix.intersectsNode(boundary)) {
                previousBoundary = boundary;
                continue;
            }
            suffix.setEndBefore(boundary);
            if (boundary.tagName === 'BR' && !suffix.toString()) {
                // On an empty line a second kill consumes the newline.
                // A lone trailing BR keeps the last line editable.
                const line = contents.cloneRange();
                if (previousBoundary) line.setStartAfter(previousBoundary);
                line.setEndBefore(boundary);
                const after = contents.cloneRange();
                after.setStartAfter(boundary);
                const atoms = 'img, input, [contenteditable="false"]:not([data-exclude-from-markdown="true"])';
                const hasLineAfter = after.toString() || after.cloneContents().querySelector('br, ' + atoms);
                if (hasLineAfter && !line.toString() && !line.cloneContents().querySelector(atoms)) {
                    suffix.setEndAfter(boundary);
                    return { suffix, inlineRun, text: '\n' };
                }
            }
            break;
        }
        return { suffix, inlineRun, text: suffix.toString() };
    }

    function isCollapsedRangeAtImageLeftEdge(targetRange, image) {
        if (!targetRange || !targetRange.collapsed || !image || image.tagName !== 'IMG') {
            return false;
        }
        const caretAnchor = getImageCaretAnchorNode(image) || image;
        if (!caretAnchor || !caretAnchor.parentNode) {
            return false;
        }
        const boundaryRange = document.createRange();
        try {
            boundaryRange.setStartBefore(caretAnchor);
            boundaryRange.collapse(true);
        } catch (e) {
            return false;
        }
        const caretRange = targetRange.cloneRange();
        caretRange.collapse(true);
        return rangesShareSameCaretPosition(caretRange, boundaryRange);
    }

    function isCollapsedRangeAtImageRightEdge(targetRange, image) {
        if (!targetRange || !targetRange.collapsed || !image || image.tagName !== 'IMG') {
            return false;
        }
        const caretAnchor = getImageCaretAnchorNode(image) || image;
        if (!caretAnchor || !caretAnchor.parentNode) {
            return false;
        }
        const caretRange = targetRange.cloneRange();
        caretRange.collapse(true);
        const boundaryRange = createAfterImageCaretRange(image, { ensureTextAnchor: false });
        if (boundaryRange && rangesShareSameCaretPosition(caretRange, boundaryRange)) {
            return true;
        }

        const nextSibling = caretAnchor.nextSibling;
        if (!nextSibling || nextSibling.nodeType !== Node.TEXT_NODE) {
            return false;
        }
        const text = nextSibling.textContent || '';
        const boundaryOnlyText = text === '' || text.replace(/[\u200B\u2060\uFEFF]/g, '') === '';
        if (!boundaryOnlyText) {
            return false;
        }
        return caretRange.startContainer === nextSibling &&
            caretRange.startOffset >= 0 &&
            caretRange.startOffset <= text.length;
    }

    function getBackspaceTargetImageAtRightEdge(range) {
        if (!range || !range.collapsed) return null;

        const directImage =
            range.startContainer &&
                range.startContainer.nodeType === Node.ELEMENT_NODE &&
                range.startContainer.tagName === 'IMG'
                ? range.startContainer
                : null;

        const imageBehind = (cursorManager && typeof cursorManager._getImageBehindFromCollapsedRange === 'function')
            ? cursorManager._getImageBehindFromCollapsedRange(range)
            : null;

        const candidate = directImage || imageBehind;
        if (!candidate || candidate.nodeType !== Node.ELEMENT_NODE || candidate.tagName !== 'IMG') {
            return null;
        }
        if (!editor.contains(candidate)) {
            return null;
        }

        return isCollapsedRangeAtImageRightEdge(range, candidate) ? candidate : null;
    }

    function moveCaretToImageRightEdgeFromFollowingBlockStartForBackspace(targetRange = null, selectionOverride = null) {
        const selection = selectionOverride || window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) {
            return false;
        }

        const range = targetRange && targetRange.collapsed ? targetRange : selection.getRangeAt(0);
        if (!range || !range.collapsed || !editor.contains(range.startContainer)) {
            return false;
        }

        const currentBlock = getClosestBlockElement(range.startContainer);
        if (!currentBlock || currentBlock === editor) {
            return false;
        }
        if (currentBlock.tagName !== 'P' && currentBlock.tagName !== 'DIV') {
            return false;
        }
        if (isImageOnlyBlockElement(currentBlock) || isEffectivelyEmptyBlock(currentBlock)) {
            return false;
        }
        if (!isRangeAtBlockTextStart(range, currentBlock)) {
            return false;
        }

        const prevBlock = currentBlock.previousElementSibling;
        if (!prevBlock) {
            return false;
        }

        const targetImage = prevBlock.tagName === 'IMG'
            ? prevBlock
            : getSingleImageFromImageOnlyBlock(prevBlock);
        if (!targetImage || targetImage.tagName !== 'IMG' || !editor.contains(targetImage)) {
            return false;
        }

        const edgeRange = createAfterImageCaretRange(targetImage, { ensureTextAnchor: true });
        if (!edgeRange) {
            return false;
        }

        return applySelectionRange(selection, edgeRange);
    }

    // The image whose right edge the caret is at. A pasted image leaves the
    // caret right after its block, between top-level blocks, where the browser
    // would otherwise treat input as the start of the next line.
    function getImageAtCaretRightEdge(range) {
        const image = getBackspaceTargetImageAtRightEdge(range);
        if (image || !range || !range.collapsed || range.startContainer !== editor) {
            return image;
        }
        const imageBehind = cursorManager._getImageBehindFromCollapsedRange(range);
        const imageBlock = imageBehind ? getClosestBlockElement(imageBehind) : null;
        return imageBlock && isImageOnlyBlockElement(imageBlock) ? imageBehind : null;
    }

    // Text typed at an image's right edge goes on a line of its own right
    // below the image: nothing sits beside a block-level image, and the line
    // after it may hold unrelated text. An empty line there is reused unless
    // `newLine` asks for a fresh one, as Enter does.
    function moveCaretToParagraphAfterImageRightEdgeForTextInput(options = {}) {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) {
            return false;
        }

        const range = selection.getRangeAt(0);
        const imageAtRightEdge = getImageAtCaretRightEdge(range);
        if (!imageAtRightEdge) {
            return false;
        }

        const imageBlock = getClosestBlockElement(imageAtRightEdge);
        if (!imageBlock || imageBlock === editor || !imageBlock.parentNode) {
            return false;
        }
        const isListItem = imageBlock.tagName === 'LI';
        const isImageOnlyLine = isListItem
            ? !hasDirectTextContent(imageBlock)
            : isImageOnlyBlockElement(imageBlock);
        if (!isImageOnlyLine) {
            return false;
        }

        // A tight Markdown list can hold the IMG directly in LI. Its next
        // text line belongs inside that item, before any nested list.
        let imageLine = imageAtRightEdge;
        while (isListItem && imageLine.parentNode !== imageBlock) {
            imageLine = imageLine.parentNode;
        }
        const insertionParent = isListItem ? imageBlock : imageBlock.parentNode;
        const afterImageLine = isListItem ? imageLine : imageBlock;
        let targetParagraph = afterImageLine.nextElementSibling;
        const canReuseExistingEmptyParagraph =
            options.newLine !== true &&
            targetParagraph &&
            targetParagraph.tagName === 'P' &&
            isEffectivelyEmptyBlock(targetParagraph);

        if (!canReuseExistingEmptyParagraph) {
            targetParagraph = document.createElement('p');
            targetParagraph.appendChild(document.createElement('br'));
            insertionParent.insertBefore(targetParagraph, afterImageLine.nextSibling || null);
        }

        const targetRange = createCollapsedRangeAtElementBoundary(targetParagraph, 'start');
        if (!targetRange) {
            return false;
        }
        return applySelectionRange(selection, targetRange);
    }

    // An empty line keeps a <br> (or ZWSP) placeholder. Left beside a
    // block-level image inserted there, it shows as a blank line inside the
    // image's paragraph, which ArrowDown skips, and it saves as a trailing hard
    // break.
    function removeEmptyLinePlaceholderAtRange(range) {
        const block = getClosestBlockElement(range.startContainer);
        if (!block || block.tagName === 'PRE' || !isEffectivelyEmptyBlock(block)) {
            return;
        }
        Array.from(block.childNodes).forEach((child) => {
            if (child.nodeType === Node.TEXT_NODE || child.nodeName === 'BR') {
                child.remove();
            }
        });
        range.setStart(block, 0);
        range.collapse(true);
    }

    function isNodeBeforeCollapsedRange(node, range) {
        const container = range.startContainer;
        if (container.nodeType === Node.TEXT_NODE) {
            return !!(container.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING);
        }
        const nodeAfterCaret = container.childNodes[range.startOffset] || null;
        if (!nodeAfterCaret) {
            return container.contains(node) ||
                !!(container.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING);
        }
        if (nodeAfterCaret.contains(node)) {
            return false;
        }
        return !!(nodeAfterCaret.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING);
    }

    // Moves everything after a line break of a paragraph into a new paragraph
    // right after it, dropping the break. Inline elements the break sits in
    // (bold, links, ...) continue in the new paragraph.
    function splitParagraphAtLineBreak(paragraph, lineBreak) {
        const tail = document.createElement(paragraph.tagName);
        let node = lineBreak;
        let continuedInline = null;
        while (node !== paragraph) {
            const parent = node.parentNode;
            const target = parent === paragraph ? tail : parent.cloneNode(false);
            if (continuedInline && continuedInline.childNodes.length > 0) {
                target.appendChild(continuedInline);
            }
            while (node.nextSibling) {
                target.appendChild(node.nextSibling);
            }
            continuedInline = target;
            node = parent;
        }
        lineBreak.remove();
        paragraph.parentNode.insertBefore(tail, paragraph.nextSibling);
    }

    // A pasted image is block-level, so one pasted into text gets a line of
    // its own beside the caret's line: below it, or above it when the caret
    // starts that line. Lines a paragraph continues with only a line break
    // are split apart there, and a list item keeps the image inside it, below
    // its own text, rather than as a sibling of the item.
    function insertImageBlockBesideTextLine(imageBlock, block, range) {
        if (block.tagName === 'LI') {
            const isItemBlockChild = (node) => node.nodeType === Node.ELEMENT_NODE &&
                (domUtils.isBlockElement(node) || ['UL', 'OL', 'TABLE'].includes(node.tagName));
            let lineEnd = range.startContainer === block
                ? block.childNodes[Math.max(0, range.startOffset - 1)] || null
                : range.startContainer;
            while (lineEnd && lineEnd.parentNode !== block) {
                lineEnd = lineEnd.parentNode;
            }
            while (lineEnd && lineEnd.nextSibling && !isItemBlockChild(lineEnd.nextSibling)) {
                lineEnd = lineEnd.nextSibling;
            }
            block.insertBefore(imageBlock, lineEnd ? lineEnd.nextSibling : block.firstChild);
            return;
        }
        if (block.tagName !== 'P' && !/^H[1-6]$/.test(block.tagName)) {
            block.parentNode.insertBefore(imageBlock, block.nextSibling);
            return;
        }

        const lineBreaks = block.tagName === 'P' ? Array.from(block.querySelectorAll('br')) : [];
        const lineStart = lineBreaks.filter((br) => isNodeBeforeCollapsedRange(br, range)).pop() || null;
        const lineEnd = lineBreaks.find((br) => !isNodeBeforeCollapsedRange(br, range)) || null;
        const lineTextBeforeCaret = domUtils.getTextNodes(block)
            .filter((text) => !lineStart ||
                !!(lineStart.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING))
            .map((text) => {
                if (text === range.startContainer) {
                    return (text.textContent || '').slice(0, range.startOffset);
                }
                return isNodeBeforeCollapsedRange(text, range) ? (text.textContent || '') : '';
            })
            .join('');
        const atLineStart = !hasMeaningfulTextContent(lineTextBeforeCaret);
        const splitAt = atLineStart ? lineStart : lineEnd;
        if (splitAt) {
            splitParagraphAtLineBreak(block, splitAt);
            block.parentNode.insertBefore(imageBlock, block.nextSibling);
            return;
        }
        block.parentNode.insertBefore(imageBlock, atLineStart ? block : block.nextSibling);
    }

    // An image-only block at the end of the document has no line below it, so
    // ArrowDown from either edge of the image opens one, as leaving a trailing
    // code block or list does.
    // A trailing image after text is the block's own last line (images are
    // display: block). Its left and right edges are on that line.
    function isCaretOnTrailingImageLine(range, block) {
        const image = cursorManager._getTrailingImageInBlock(block);
        return !!image && (
            cursorManager._isCollapsedRangeAtNodeBoundary(range, image, 'before') ||
            cursorManager._isCollapsedRangeAtNodeBoundary(range, image, 'after')
        );
    }

    function moveCursorDownFromSelectedImage(selection, image) {
        const imageRange = createAfterImageCaretRange(image, { ensureTextAnchor: true });
        if (!applySelectionRange(selection, imageRange)) {
            return false;
        }
        // The image edge is only an internal starting point. Finish the same
        // downward step, including opening a line below a trailing image.
        if (!moveCursorDownBelowTrailingImageBlock(imageRange, selection)) {
            cursorManager.moveCursorDown(notifyChange);
        }
        syncImageCaretEdgeIndicatorsNow(selection);
        return true;
    }

    function moveCursorDownBelowTrailingImageBlock(range, selection) {
        if (!range || !range.collapsed || !selection) {
            return false;
        }
        let imageBlock = null;
        if (range.startContainer === editor) {
            // Right after a paste the caret sits between top-level blocks,
            // just after the image block, rather than inside it.
            const imageBehind = cursorManager._getImageBehindFromCollapsedRange(range);
            imageBlock = imageBehind ? getClosestBlockElement(imageBehind) : null;
        } else {
            imageBlock = getClosestBlockElement(range.startContainer);
        }
        if (!imageBlock ||
            !imageBlock.querySelector('img') ||
            !(range.startContainer === editor
                ? isImageOnlyBlockElement(imageBlock)
                : isCaretOnTrailingImageLine(range, imageBlock)) ||
            imageBlock.closest('td, th, pre')) {
            return false;
        }
        // A list item may contain an image followed by empty child items or
        // a hard break. Those are still lines to visit before leaving the list.
        const trailingImage = cursorManager._getTrailingImageInBlock(imageBlock);
        if (!trailingImage || getNextNavigableNodeAfter(trailingImage)) {
            return false;
        }

        // An image at the end of a list item or quote opens the line after
        // that list or quote, as leaving them with ArrowDown does.
        let topLevelBlock = imageBlock;
        while (topLevelBlock.parentNode && topLevelBlock.parentNode !== editor) {
            topLevelBlock = topLevelBlock.parentNode;
        }
        const paragraph = document.createElement('p');
        editor.insertBefore(paragraph, topLevelBlock.nextSibling);
        if (!placeCaretInEmptyParagraph(paragraph, selection)) {
            paragraph.remove();
            return false;
        }
        syncImageCaretEdgeIndicatorsNow(selection);
        notifyChange();
        return true;
    }

    function getCtrlKTargetImageAtLeftEdge(range) {
        if (!range || !range.collapsed) return null;

        const directImage =
            range.startContainer &&
                range.startContainer.nodeType === Node.ELEMENT_NODE &&
                range.startContainer.tagName === 'IMG'
                ? range.startContainer
                : null;

        const imageAhead = (cursorManager && typeof cursorManager._getImageAheadFromCollapsedRange === 'function')
            ? cursorManager._getImageAheadFromCollapsedRange(range)
            : null;

        const candidate = directImage || imageAhead;
        if (!candidate || candidate.nodeType !== Node.ELEMENT_NODE || candidate.tagName !== 'IMG') {
            return null;
        }
        if (!editor.contains(candidate)) {
            return null;
        }

        if (range.startContainer === candidate && range.startOffset === 0) {
            return candidate;
        }

        return isCollapsedRangeAtImageLeftEdge(range, candidate) ? candidate : null;
    }

    function getSelectedImageNodeFromRange(range) {
        if (!range || range.collapsed) {
            return null;
        }
        const isSameElementContainerSelection =
            range.startContainer === range.endContainer &&
            range.startContainer.nodeType === Node.ELEMENT_NODE;

        if (isSameElementContainerSelection) {
            const container = range.startContainer;
            const isDirectSingleNodeSelection = range.endOffset === range.startOffset + 1;
            if (isDirectSingleNodeSelection) {
                const selected = container.childNodes[range.startOffset];
                if (selected && selected.nodeType === Node.ELEMENT_NODE) {
                    if (selected.tagName === 'IMG' && editor.contains(selected)) {
                        return selected;
                    }
                    if (selected.tagName === 'A' && selected.childNodes && selected.childNodes.length === 1) {
                        const child = selected.firstChild;
                        if (child && child.nodeType === Node.ELEMENT_NODE && child.tagName === 'IMG' && editor.contains(child)) {
                            return child;
                        }
                    }
                }
            }

            const isWholeContainerSelection = container !== editor &&
                range.startOffset === 0 &&
                range.endOffset === (container.childNodes ? container.childNodes.length : 0);
            if (isWholeContainerSelection) {
                if (container.tagName === 'A' && container.childNodes && container.childNodes.length === 1) {
                    const child = container.firstChild;
                    if (child && child.nodeType === Node.ELEMENT_NODE && child.tagName === 'IMG' && editor.contains(child)) {
                        return child;
                    }
                }

                const images = Array.from(container.querySelectorAll ? container.querySelectorAll('img') : []).filter(
                    (img) => img && editor.contains(img)
                );
                if (images.length === 1) {
                    const clone = container.cloneNode(true);
                    if (clone.querySelectorAll) {
                        clone.querySelectorAll('img').forEach((img) => img.remove());
                    }
                    if (!hasMeaningfulTextContent(clone.textContent || '')) {
                        return images[0];
                    }
                }
            }
        }

        const scopeRoot = range.commonAncestorContainer &&
            range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
            ? range.commonAncestorContainer
            : range.commonAncestorContainer?.parentElement;
        const scopedImages = Array.from((scopeRoot && scopeRoot.querySelectorAll)
            ? scopeRoot.querySelectorAll('img')
            : []).filter((img) => img && editor.contains(img));
        if (!scopedImages.length) {
            return null;
        }

        const coveredImages = [];
        for (const image of scopedImages) {
            const anchor = getImageCaretAnchorNode(image) || image;
            if (!anchor || !anchor.parentNode) {
                continue;
            }
            try {
                const nodeRange = document.createRange();
                nodeRange.selectNode(anchor);
                const containsStart = range.compareBoundaryPoints(Range.START_TO_START, nodeRange) <= 0;
                const containsEnd = range.compareBoundaryPoints(Range.END_TO_END, nodeRange) >= 0;
                if (containsStart && containsEnd) {
                    coveredImages.push(image);
                }
            } catch (e) {
                // ignore invalid range comparisons
            }
        }
        if (coveredImages.length !== 1) {
            return null;
        }

        const selectedText = (range.toString() || '')
            .replace(/&ZeroWidthSpace;/gi, '')
            .replace(/[\u200B\u2060\uFEFF\u00A0]/g, '')
            .trim();
        if (selectedText !== '') {
            return null;
        }

        return coveredImages[0];
    }

    function deleteImageAtCaretForCtrlK(image, selection) {
        if (!image || image.tagName !== 'IMG' || !image.isConnected || !editor.contains(image)) {
            return false;
        }

        let target = image;
        const parentLink = image.parentElement;
        if (parentLink && parentLink.tagName === 'A' && parentLink.childNodes.length === 1) {
            target = parentLink;
        }

        const parentNode = target.parentNode;
        if (!parentNode) {
            return false;
        }

        const nextSibling = target.nextSibling;
        const prevSibling = target.previousSibling;
        target.remove();

        hideImageResizeOverlaySafely();
        focusEditorWithoutScroll();
        placeCaretAfterImageRemoval(parentNode, nextSibling, prevSibling);
        scheduleEditorOverflowStateUpdate();
        return true;
    }

    function placeCaretAfterImageRemoval(parentNode, nextSibling, prevSibling) {
        const selection = window.getSelection();
        if (!selection || !parentNode) return;

        const range = document.createRange();
        if (nextSibling && nextSibling.parentNode === parentNode) {
            if (nextSibling.nodeType === Node.TEXT_NODE) {
                range.setStart(nextSibling, 0);
            } else if (nextSibling.nodeType === Node.ELEMENT_NODE &&
                (nextSibling.matches('[data-mdw-callout="true"]') || nextSibling.querySelector('[data-mdw-callout="true"]'))) {
                let target = cursorManager._getCalloutBoundaryBlock(nextSibling, 'down');
                if (target.tagName === 'PRE') target = target.querySelector('code') || target;
                const firstText = cursorManager._getFirstNavigableTextNode(target);
                range.setStart(firstText || target, 0);
            } else {
                const firstText = domUtils.getFirstTextNode(nextSibling);
                if (firstText) {
                    range.setStart(firstText, 0);
                } else {
                    const offset = Array.prototype.indexOf.call(parentNode.childNodes, nextSibling);
                    range.setStart(parentNode, Math.max(0, offset));
                }
            }
        } else if (prevSibling && prevSibling.parentNode === parentNode) {
            if (prevSibling.nodeType === Node.TEXT_NODE) {
                range.setStart(prevSibling, (prevSibling.textContent || '').length);
            } else if (prevSibling.nodeType === Node.ELEMENT_NODE &&
                (prevSibling.matches('[data-mdw-callout="true"]') || prevSibling.querySelector('[data-mdw-callout="true"]'))) {
                let target = cursorManager._getCalloutBoundaryBlock(prevSibling, 'up');
                if (target.tagName === 'PRE') target = target.querySelector('code') || target;
                const lastText = cursorManager._getLastNavigableTextNode(target);
                range.setStart(lastText || target, lastText ? lastText.textContent.length : target.childNodes.length);
            } else {
                const lastText = domUtils.getLastTextNode(prevSibling);
                if (lastText) {
                    range.setStart(lastText, (lastText.textContent || '').length);
                } else {
                    const prevOffset = Array.prototype.indexOf.call(parentNode.childNodes, prevSibling);
                    range.setStart(parentNode, Math.max(0, prevOffset + 1));
                }
            }
        } else if (parentNode === editor) {
            const paragraph = document.createElement('p');
            paragraph.appendChild(document.createElement('br'));
            editor.appendChild(paragraph);
            range.setStart(paragraph, 0);
        } else if (parentNode.nodeType === Node.ELEMENT_NODE) {
            const parentElement = parentNode;
            if (isEffectivelyEmptyBlock(parentElement) && parentElement.tagName === 'P') {
                if (!parentElement.querySelector('br')) {
                    parentElement.appendChild(document.createElement('br'));
                }
                range.setStart(parentElement, 0);
            } else {
                range.selectNodeContents(parentElement);
                range.collapse(false);
            }
        } else {
            return;
        }

        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    }


    function isCollapsedSelectionOnEmptyLineInTableCell(selection, range) {
        if (!selection || !range || !range.collapsed) return false;

        const cell =
            domUtils.getParentElement(range.startContainer, 'TD') ||
            domUtils.getParentElement(range.startContainer, 'TH');
        if (!cell) return false;

        if (typeof cursorManager.moveCursorToLineStart !== 'function' ||
            typeof cursorManager.moveCursorToLineEnd !== 'function') {
            return false;
        }

        const originalRange = range.cloneRange();

        try {
            applySelectionRange(selection, originalRange.cloneRange());
            cursorManager.moveCursorToLineStart();
            if (!selection.rangeCount) {
                applySelectionRange(selection, originalRange);
                return false;
            }
            const lineStartRange = selection.getRangeAt(0).cloneRange();
            lineStartRange.collapse(true);

            applySelectionRange(selection, originalRange.cloneRange());
            cursorManager.moveCursorToLineEnd({ exitInlineCode: false });
            if (!selection.rangeCount) {
                applySelectionRange(selection, originalRange);
                return false;
            }
            const lineEndRange = selection.getRangeAt(0).cloneRange();
            lineEndRange.collapse(true);

            applySelectionRange(selection, originalRange);

            if (!cell.contains(lineStartRange.startContainer) ||
                !cell.contains(lineEndRange.startContainer)) {
                return false;
            }

            if (rangesShareSameCaretPosition(lineStartRange, lineEndRange)) {
                return true;
            }

            const lineTextRange = document.createRange();
            lineTextRange.setStart(lineStartRange.startContainer, lineStartRange.startOffset);
            lineTextRange.setEnd(lineEndRange.startContainer, lineEndRange.startOffset);
            const lineText = (lineTextRange.toString() || '').replace(/[\u200B\u2060\uFEFF]/g, '');
            return lineText.length === 0;
        } catch (e) {
            applySelectionRange(selection, originalRange);
            return false;
        }
    }

    function deleteCtrlKTextLineSuffix(selection, caret) {
        const element = caret.startContainer.nodeType === Node.ELEMENT_NODE
            ? caret.startContainer : caret.startContainer.parentElement;
        if (element.closest('pre')) return false;

        const root = domUtils.getEditingRoot(element);
        const inlineNodes = getDirectNodesFromEditor(caret, root);
        let block = inlineNodes.length ? root : getCtrlKLineContainerFromRange(caret);
        if (!block || block.tagName === 'PRE' || (block === root && !inlineNodes.length)) return false;

        const { suffix, inlineRun, text } = getCtrlKLineSuffix(caret, block, inlineNodes);
        if (!text.replace(/[\u200B\u2060\uFEFF]/g, '')) {
            finalizeCtrlKDeleteTurn();
            return true;
        }

        stateManager.saveState();
        emacsKillBuffer = text;
        let target = suffix.startContainer;
        let offset = suffix.startOffset;
        if (inlineRun && target === root) offset -= inlineRun.startOffset;
        suffix.deleteContents();
        if (inlineRun) {
            // Keep an editable paragraph when the entire first line is killed.
            // The live range still brackets just the remaining inline siblings.
            block = document.createElement('p');
            inlineRun.surroundContents(block);
            if (target === root) target = block;
        }
        cleanupEmptyAnchorsInBlock(block);
        ensureBlockHasCaretPlaceholder(block);

        const nestedList = block.tagName === 'LI' && Array.from(block.children).find(
            child => child.tagName === 'UL' || child.tagName === 'OL'
        );
        if (nestedList && !hasDirectTextContent(block)) {
            target = block;
            offset = Array.prototype.indexOf.call(block.childNodes, nestedList);
        } else if (!block.contains(target)) {
            target = getPreferredFirstTextNodeForElement(block) || block;
            offset = 0;
        }
        const limit = target.nodeType === Node.TEXT_NODE ? target.length : target.childNodes.length;
        placeCollapsedCaret(selection, target, Math.max(0, Math.min(offset, limit)));
        finishCtrlKDocumentChange();
        return true;
    }

    function deleteEmptyFrontMatterLineForCtrlK(selection, range) {
        if (!selection || !range || !range.collapsed ||
            typeof computeFrontMatterCtrlKEmptyLineDeletion !== 'function') {
            return false;
        }
        const codeBlock = domUtils.getParentElement(range.startContainer, 'CODE');
        const preBlock = codeBlock ? domUtils.getParentElement(codeBlock, 'PRE') : null;
        if (!preBlock || !codeBlock || !preBlock.hasAttribute('data-mdw-front-matter')) {
            return false;
        }

        const rawText = cursorManager.getCodeBlockText(codeBlock);
        const cursorOffset = getCodeBlockCursorOffset(codeBlock, range);
        if (cursorOffset === null) return false;

        const plan = computeFrontMatterCtrlKEmptyLineDeletion(rawText, cursorOffset);
        if (!plan) return false;

        if (!plan.changed) {
            cursorManager.setCodeBlockCursorOffset(codeBlock, selection, plan.nextOffset);
            pendingCtrlKDeleteSync = false;
            suppressNextNativeCtrlKDelete = true;
            setTimeout(() => {
                suppressNextNativeCtrlKDelete = false;
            }, 0);
            return true;
        }

        stateManager.saveState();
        emacsKillBuffer = '\n';
        codeBlock.textContent = plan.nextText;
        cursorManager.setCodeBlockCursorOffset(codeBlock, selection, plan.nextOffset);
        if (codeBlock.className.match(/language-\w+/)) {
            codeBlockManager.highlightSingleCodeBlock(codeBlock);
            cursorManager.setCodeBlockCursorOffset(codeBlock, selection, plan.nextOffset);
        }
        finishCtrlKDocumentChange();
        return true;
    }


    function handleEmacsKillYankKeydown(e) {
        if (!isMac) return false;
        if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;

        const key = e.key.toLowerCase();

        if (key === 'k') {
            suppressNextNativeCtrlKDelete = false;
            const selection = window.getSelection();
            if (!selection || !selection.rangeCount) return false;
            cleanupEmptyListContainers(true);
            if (!selection.rangeCount) return false;

            const range = selection.getRangeAt(0);
            if (!editor.contains(range.commonAncestorContainer)) return false;

            // Always intercept native Ctrl+K behavior inside the editor.
            // If our custom range build fails, we keep the current line instead of letting
            // the browser remove the whole line/newline.
            e.preventDefault();
            e.stopPropagation();
            return performCtrlKDeleteFromRange(selection, range);
        }

        if (key === 'y') {
            if (!emacsKillBuffer) return false;

            const selection = window.getSelection();
            if (!selection || !selection.rangeCount) return false;
            const range = selection.getRangeAt(0);
            if (!editor.contains(range.commonAncestorContainer)) return false;

            e.preventDefault();
            e.stopPropagation();

            stateManager.saveState();
            const inserted = emacsKillBuffer.includes('\n') && !domUtils.getParentElement(range.startContainer, 'PRE')
                ? insertPlainTextWithLineBreaksAtSelection(emacsKillBuffer)
                : insertPlainTextAtSelection(emacsKillBuffer);
            if (!inserted) return true;

            domUtils.ensureInlineCodeSpaces();
            domUtils.cleanupGhostStyles();
            tableManager.wrapTables();
            applyImageRenderSizes();
            notifyChange();
            return true;
        }

        return false;
    }


    function moveCursorOutOfInlineCodeRight() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) {
            return false;
        }

        const range = selection.getRangeAt(0);
        const codeElement = domUtils.getParentElement(range.startContainer, 'CODE');
        const preBlock = codeElement ? domUtils.getParentElement(codeElement, 'PRE') : null;
        if (!codeElement || preBlock) {
            return false;
        }

        const cursorInfo = cursorManager._getInlineCodeCursorInfo(range, codeElement);
        if (!cursorInfo || cursorInfo.offset < cursorInfo.total) {
            return false;
        }

        return cursorManager._placeCursorAfterInlineCodeElement(codeElement, selection);
    }

    function createCommandNavEvent(direction) {
        const keyMap = {
            up: 'p',
            down: 'n',
            left: 'b',
            right: 'f'
        };
        const key = keyMap[direction] || 'n';
        return {
            key,
            code: `Key${key.toUpperCase()}`,
            keyCode: key.toUpperCase().charCodeAt(0),
            which: key.toUpperCase().charCodeAt(0),
            ctrlKey: true,
            metaKey: false,
            altKey: false,
            shiftKey: false,
            repeat: false,
            __fromCommand: true,
            preventDefault: () => {},
            stopPropagation: () => {}
        };
    }

    function handleLineBoundaryKeydown(e) {
        const isMacCtrl = isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
        const key = isMacCtrl && typeof e.key === 'string' ? e.key.toLowerCase() : '';
        const isCtrlA = key === 'a';
        const isCtrlE = key === 'e';
        if (isCtrlA && moveCaretToCheckboxFromTextStart(e)) {
            return true;
        }
        if (tableManager.handleLineBoundaryKeydown(e)) {
            if (isCtrlE) cursorManager.normalizeInlineCodeLineEnd(window.getSelection());
            return true;
        }

        // Ctrl+A (行頭) - macOS Emacsキーバインド
        if (isCtrlA) {
            e.preventDefault();
            // チェックボックス上にカーソルがある場合はそのまま
            if (isCursorOnCheckbox()) {
                return true;
            }
            cursorManager.moveCursorToLineStart();
            return true;
        }

        // Ctrl+E (行末) - macOS Emacsキーバインド
        if (isCtrlE) {
            e.preventDefault();
            // チェックボックス上にカーソルがある場合はそのテキストの末尾に移動
            const cbForEnd = isCursorOnCheckbox();
            if (cbForEnd) {
                const li = cbForEnd.parentElement;
                if (li) {
                    const lastTN = getLastDirectTextNode(li);
                    if (lastTN) {
                        const sel = window.getSelection();
                        placeCollapsedCaret(sel, lastTN, lastTN.textContent.length);
                        return true;
                    }
                }
            }
            cursorManager.moveCursorToLineEnd();
            return true;
        }

        return false;
    }

    function handleTableStructureSelectKeydown(e) {
        const isMacStyle = !e.metaKey && e.ctrlKey && e.altKey && e.shiftKey;
        const isWinLinuxStyle = !e.metaKey && e.ctrlKey && e.altKey && !e.shiftKey;
        if (!isMacStyle && !isWinLinuxStyle) return false;

        let command = null;
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            command = 'selectColumn';
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            command = 'selectRow';
        }
        if (!command) return false;
        if (!tableManager.isSelectionInTableContext()) return false;

        const handled = tableManager.executeTableCommand(command);
        if (!handled) return false;

        e.preventDefault();
        e.stopPropagation();
        return true;
    }

    function restoreSelectionFromCheckboxTarget(target) {
        if (!target || !target.closest) return null;
        const checkbox = target.closest('input[type="checkbox"]');
        if (!checkbox || !editor.contains(checkbox)) return null;
        const listItem = domUtils.getParentElement(checkbox, 'LI');
        if (!listItem) return null;

        const selection = window.getSelection();
        if (!selection) return null;
        placeCollapsedCaret(selection, listItem, 0);
        return selection;
    }

    function getKeyboardEventKeyCode(e) {
        if (!e) return 0;
        if (typeof e.keyCode === 'number') return e.keyCode;
        if (typeof e.which === 'number') return e.which;
        return 0;
    }

    function isImeInteractionKeydown(e) {
        const keyCode = getKeyboardEventKeyCode(e);
        return !!(e && (e.isComposing || isComposing || keyCode === 229));
    }

    // A key that types a character, or starts IME input, rather than a
    // shortcut or a navigation key.
    function isTextInputKeydown(e) {
        if (!e || e.metaKey || e.ctrlKey || e.altKey) {
            return false;
        }
        const key = typeof e.key === 'string' ? e.key : '';
        if (key.length === 1) {
            return true;
        }
        return getKeyboardEventKeyCode(e) === 229 && (key === 'Process' || key === 'Unidentified' || key === '');
    }

    function handleKeydown(e) {
        const isPlainHorizontalArrow =
            (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
            !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
        const isActiveComposition = !!(
            e.isComposing ||
            isComposing ||
            compositionUpdateGate.composing
        );
        const shouldRoutePostCompositionArrow = shouldRouteHorizontalArrowAfterComposition(
            e,
            isActiveComposition
        );
        // Text typed at an image's right edge goes below the image. IME input
        // has to move there before its composition starts: moving the caret
        // under an active composition leaves the uncommitted text behind.
        if (!isActiveComposition && isTextInputKeydown(e)) {
            moveCaretToParagraphAfterImageRightEdgeForTextInput();
        }
        if ((isImeInteractionKeydown(e) || isActiveComposition) && !shouldRoutePostCompositionArrow) {
            hideSlashCommandMenu();
            return;
        }

        // Some WebView/IME combinations report keyCode 229 for a normal arrow
        // immediately after composition. Once composition itself has ended, the
        // inline boundary state must still receive that arrow instead of falling
        // back to native movement over invisible caret anchors.
        const isMacHorizontalCtrlNav = isMac &&
            e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
            ((e.key || '').toLowerCase() === 'b' || (e.key || '').toLowerCase() === 'f');
        if (!isPlainHorizontalArrow && !isMacHorizontalCtrlNav &&
            cursorManager && typeof cursorManager.clearInlineCodeBoundaryState === 'function') {
            cursorManager.clearInlineCodeBoundaryState();
        }

        const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
        const isPlainVerticalArrow =
            (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
            !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
        const isMacVerticalCtrlNav = isMac &&
            e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
            (key === 'p' || key === 'n');
        if (isPlainVerticalArrow || isPlainHorizontalArrow || isMacVerticalCtrlNav || isMacHorizontalCtrlNav) {
            lastCaretIntentSource = 'keyboard';
        }

        if (handleTableStructureSelectKeydown(e)) {
            return;
        }

        if (handleUndoRedoKeydown(e)) {
            return;
        }

        const ctrlNavDirection = isMacHorizontalCtrlNav
            ? key === 'b' ? 'left' : 'right'
            : isMacVerticalCtrlNav ? key === 'p' ? 'up' : 'down' : null;
        // VS Code may deliver its cursor command before the DOM keydown.
        // Check here before footnote focus can consume a second navigation step.
        if (ctrlNavDirection && shouldSuppressKeydownNav(ctrlNavDirection)) {
            e.preventDefault();
            e.stopPropagation();
            return;
        }

        if (calloutManager.handleKeydown(e, isMac)) {
            if (ctrlNavDirection) {
                recordCtrlNavHandled(ctrlNavDirection, false);
            }
            return;
        }

        if (inlineTocManager.handleKeyDown(e) ||
            (typeof opaqueSourceManager !== 'undefined' && opaqueSourceManager.handleKeyDown(e)) ||
            footnoteManager.handleKeydown(e, isMac)) {
            if (ctrlNavDirection) {
                recordCtrlNavHandled(ctrlNavDirection, false);
            }
            return;
        }

        if (mathManager.handleKeydown(e, isMac)) {
            if (ctrlNavDirection) {
                recordCtrlNavHandled(ctrlNavDirection, false);
            }
            return;
        }

        if (handleWorkspaceLinkShortcutKeydown(e)) {
            return;
        }

        if (handleInsertMenuShortcutKeydown(e)) {
            return;
        }

        if (handleOpenLinkShortcutKeydown(e)) {
            return;
        }

        if (handleFormatShortcutKeydown(e)) {
            return;
        }

        if (searchManager.handleKeydown(e)) {
            return;
        }

        if (handleSlashCommandKeydown(e)) {
            return;
        }

        const isCtrlFNavigation = isMac &&
            e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !e.shiftKey &&
            (
                (typeof e.key === 'string' && e.key.toLowerCase() === 'f') ||
                (typeof e.code === 'string' && e.code.toLowerCase() === 'keyf') ||
                e.keyCode === 70 ||
                e.which === 70
            );
        if (isCtrlFNavigation && handleEmacsNavKeydown(e)) {
            return;
        }

        const ctrlKChord = isMac &&
            e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !e.shiftKey &&
            (e.key || '').toLowerCase() === 'k';
        if (ctrlKChord) {
            cursorManager.normalizeTextBlockCaret();
            pendingCtrlKDeleteSync = true;
            // Native Ctrl+K deletion can bypass custom handlers in some WebView paths.
            // If no notification occurs in this turn, force a sync once.
            deferCaretPlacement(() => {
                if (!pendingCtrlKDeleteSync || isUpdating) return;
                const currentSelection = window.getSelection();
                if (!currentSelection || !currentSelection.rangeCount) {
                    pendingCtrlKDeleteSync = false;
                    return;
                }
                const activeRange = currentSelection.getRangeAt(0);
                if (!editor.contains(activeRange.commonAncestorContainer)) {
                    pendingCtrlKDeleteSync = false;
                    return;
                }
                pendingCtrlKDeleteSync = false;
                notifyChangeImmediate();
            });
        } else if (!e.isComposing) {
            pendingCtrlKDeleteSync = false;
        }

        let selection = window.getSelection();
        if (
            (!selection || !selection.rangeCount) &&
            e.key === 'Tab' &&
            !e.isComposing &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey
        ) {
            const restoredSelection = restoreSelectionFromCheckboxTarget(e.target);
            if (restoredSelection && restoredSelection.rangeCount) {
                selection = restoredSelection;
            }
        }
        const isArrowDownOrCtrlN = e.key === 'ArrowDown' ||
            (isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n');
        if (!selection || !selection.rangeCount) {
            if (isArrowDownOrCtrlN && isEditorEffectivelyEmpty()) {
                if (placeCaretAtEditorStart()) {
                    e.preventDefault();
                    return;
                }
            }
            if (isArrowDownOrCtrlN) {
                const target = e.target;
                const preBlock = target && target.closest ? target.closest('pre') : domUtils.getParentElement(target, 'PRE');
                if (exitEmptyCodeBlockDownFromPre(preBlock, window.getSelection())) {
                    e.preventDefault();
                    return;
                }
            }
            return;
        }

        let range = selection.getRangeAt(0);
        if (tableManager.handleEdgeTextInputKeydown(e)) {
            return;
        }
        const selectedLabel = getSelectedCodeBlockLanguageLabel();
        if (selectedLabel) {
            const isFrontMatterLabel = selectedLabel.getAttribute?.('data-front-matter-label') === 'true' ||
                selectedLabel.closest?.('pre')?.hasAttribute('data-mdw-front-matter');
            const key = e.key.toLowerCase();
            const isCtrlK = isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && key === 'k';
            const isBackspace = e.key === 'Backspace' || e.key === 'Delete' ||
                (isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && key === 'h');
            if (isCtrlK) {
                e.preventDefault();
                e.stopPropagation();
                if (performCtrlKDeleteFromRange(selection, range)) {
                    return;
                }
                return;
            }
            if (isFrontMatterLabel) {
                if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    moveCursorIntoCodeBlockFromLabel(selectedLabel);
                    return;
                }
                if (isBackspace) {
                    e.preventDefault();
                    e.stopPropagation();
                    const pre = selectedLabel.closest('pre');
                    if (pre) {
                        typingUndoGroup.break();
                        stateManager.saveState();
                        deleteCodeBlock(pre, selection);
                        stateManager.commitStateAfterChange();
                        notifyChangeImmediate();
                    }
                    return;
                }
                const isPrintable = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;
                if (isPrintable && !e.isComposing) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
            }
            if (isBackspace) {
                e.preventDefault();
                e.stopPropagation();
                if (startEditingCodeBlockLanguageLabel(selectedLabel)) {
                    deferCaretPlacement(() => {
                        if (!selectedLabel.classList.contains('editing')) return;
                        selectedLabel.textContent = '';
                        const sel = window.getSelection();
                        if (sel) {
                            const r = document.createRange();
                            r.selectNodeContents(selectedLabel);
                            r.collapse(true);
                            sel.removeAllRanges();
                            sel.addRange(r);
                        }
                        selectedLabel.dispatchEvent(new Event('input', { bubbles: true }));
                    });
                }
                return;
            }
            const isPrintable = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;
            if (isPrintable && !e.isComposing) {
                e.preventDefault();
                e.stopPropagation();
                if (startEditingCodeBlockLanguageLabel(selectedLabel)) {
                    replaceEditingCodeBlockLanguageLabelText(selectedLabel, e.key);
                }
                return;
            }
        }
        if (e.key === 'ArrowDown' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            if (selectedLabel) {
                e.preventDefault();
                if (moveCursorIntoCodeBlockFromLabel(selectedLabel)) {
                    return;
                }
            } else {
                const node = range.startContainer.nodeType === Node.ELEMENT_NODE
                    ? range.startContainer
                    : range.startContainer.parentElement;
                const toolbarTarget = node && node.closest
                    ? node.closest('.code-block-toolbar, .code-block-language')
                    : null;
                if (toolbarTarget) {
                    e.preventDefault();
                    if (moveCursorIntoCodeBlockFromToolbarTarget(toolbarTarget, selection)) {
                        return;
                    }
                }
            }
        }

        const container = range.commonAncestorContainer;
        const listItem = (() => {
            const isListBoundary = container &&
                container.nodeType === Node.ELEMENT_NODE &&
                (container.tagName === 'UL' || container.tagName === 'OL');
            if (isListBoundary) {
                return getListItemFromRange(range, 'down') ||
                    getListItemFromRange(range, 'up') ||
                    domUtils.getParentElement(container, 'LI');
            }
            return domUtils.getParentElement(container, 'LI') ||
                getListItemFromRange(range, 'down') ||
                getListItemFromRange(range, 'up');
        })();
        const context = { selection, range, container, listItem };

        if (tableManager.handleKeydown(e)) {
            return;
        }

        if (tableManager.handleEnterKeydown(e, isComposing)) {
            return;
        }

        if (tableManager.handleDeleteTableKeydown(e)) {
            finalizeCtrlKDeleteTurn();
            e.stopPropagation();
            return;
        }

        const ctrlKListItemCandidate = getCtrlKTargetListItem(range) || listItem;
        if (isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k' && range.collapsed && ctrlKListItemCandidate) {
            const ctrlKListItem = ctrlKListItemCandidate;
            // チェックボックス上でCtrl+K → リストアイテム全体を削除
            const checkboxForCtrlK = isCursorOnCheckbox();
            if (checkboxForCtrlK) {
                e.preventDefault();
                stateManager.saveState();
                const checkboxListItem = checkboxForCtrlK.parentElement;
                if (isEmptyCheckboxListItem(checkboxListItem) &&
                    replaceCheckboxListItemWithEmptyLineInTableCell(checkboxListItem, true)) {
                    finalizeCtrlKDeleteTurn();
                    return;
                }
                deleteCheckboxListItem(checkboxListItem, true);
                finalizeCtrlKDeleteTurn();
                return;
            }
            // 空のリストアイテムでCtrl+K → リストアイテムを削除
            if (!hasDirectTextContent(ctrlKListItem)) {
                e.preventDefault();
                stateManager.saveState();
                const parentList = ctrlKListItem.parentElement;
                const nestedList = getNestedListContainerForListItem(ctrlKListItem);
                const grandParentItem = parentList ? parentList.parentElement : null;

                // 空のネスト項目（子リストなし）は削除せずアウトデントする
                if (!nestedList && grandParentItem && grandParentItem.tagName === 'LI') {
                    const textNode = container.nodeType === Node.TEXT_NODE
                        ? container
                        : (container.firstChild || container);
                    const offset = range.startOffset;
                    listManager.outdentListItem(ctrlKListItem, textNode, offset);
                    notifyChangeImmediate();
                    finalizeCtrlKDeleteTurn();
                    return;
                }

                // 空の箇条書き（子リストなし）は、箇条書きを外して空行にする
                if (!nestedList) {
                    deleteCheckboxListItem(ctrlKListItem, true);
                    finalizeCtrlKDeleteTurn();
                    return;
                }
                if (convertEmptyNestedListItemToIndentWrapper(ctrlKListItem, selection)) {
                    notifyChangeImmediate();
                    finalizeCtrlKDeleteTurn();
                    return;
                }
                // 空の親LI + 子リストあり（トップレベル）は、
                // 親LIを空行に置換しつつ子リストを1段持ち上げる。
                if (!grandParentItem || grandParentItem.tagName !== 'LI') {
                    if (replaceEmptyListItemWithParagraphAndPromotedNestedItems(ctrlKListItem, true)) {
                        finalizeCtrlKDeleteTurn();
                        return;
                    }
                }

                // 次の兄弟リストアイテムがある場合 → 空アイテムを削除して次のアイテムにカーソル移動
                const nextSibling = ctrlKListItem.nextElementSibling;
                if (nextSibling && nextSibling.tagName === 'LI') {
                    // ネストされた子リストがあれば次の兄弟の前に昇格
                    let firstPromotedItem = null;
                    if (nestedList && nestedList.children.length > 0) {
                        firstPromotedItem = nestedList.children[0];
                        while (nestedList.children.length > 0) {
                            parentList.insertBefore(nestedList.children[0], ctrlKListItem);
                        }
                        if (nestedList.parentElement === parentList && nestedList !== ctrlKListItem) {
                            nestedList.remove();
                        }
                    }
                    ctrlKListItem.remove();
                    // ネストされた子があった場合は昇格した最初のアイテムに、なければ次の兄弟にカーソル
                    const cursorTarget = firstPromotedItem || nextSibling;
                    const newRange = document.createRange();
                    let targetNode = null;
                    for (const child of cursorTarget.childNodes) {
                        if (child.nodeType === Node.TEXT_NODE) {
                            targetNode = child;
                            break;
                        }
                    }
                    if (!targetNode) {
                        targetNode = cursorTarget;
                    }
                    newRange.setStart(targetNode, 0);
                    newRange.collapse(true);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    notifyChangeImmediate();
                    finalizeCtrlKDeleteTurn();
                    return;
                }

                // ネストされた子リストがある場合（次の兄弟なし）→ 子アイテムを親レベルに昇格
                if (nestedList && nestedList.children.length > 0) {
                    const firstPromotedItem = nestedList.children[0];
                    while (nestedList.children.length > 0) {
                        parentList.insertBefore(nestedList.children[0], ctrlKListItem);
                    }
                    if (nestedList.parentElement === parentList && nestedList !== ctrlKListItem) {
                        nestedList.remove();
                    }
                    ctrlKListItem.remove();
                    const newRange = document.createRange();
                    let targetNode = null;
                    for (const child of firstPromotedItem.childNodes) {
                        if (child.nodeType === Node.TEXT_NODE) {
                            targetNode = child;
                            break;
                        }
                    }
                    if (!targetNode) {
                        targetNode = firstPromotedItem;
                    }
                    newRange.setStart(targetNode, 0);
                    newRange.collapse(true);
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    notifyChangeImmediate();
                    finalizeCtrlKDeleteTurn();
                    return;
                }

                if (grandParentItem && grandParentItem.tagName === 'LI') {
                    // ネストされたリスト → アウトデント
                    const textNode = container.nodeType === 3 ? container : container.firstChild;
                    const offset = range.startOffset;
                    listManager.outdentListItem(ctrlKListItem, textNode, offset);
                } else {
                    // トップレベルリスト → パラグラフに変換
                    const p = document.createElement('p');
                    const br = document.createElement('br');
                    p.appendChild(br);
                    if (ctrlKListItem.previousElementSibling || ctrlKListItem.nextElementSibling) {
                        parentList.parentElement.insertBefore(p, parentList.nextSibling);
                        ctrlKListItem.remove();
                        if (parentList.children.length === 0) {
                            parentList.remove();
                        }
                    } else {
                        parentList.replaceWith(p);
                    }
                    placeCollapsedCaret(selection, p, 0);
                }
                notifyChangeImmediate();
                finalizeCtrlKDeleteTurn();
                return;
            }
            pendingDeleteListItem = ctrlKListItem;
        }

        if (handleEmacsKillYankKeydown(e)) {
            return;
        }

        if (handleCodeBlockFenceEnterKeydown(e, context)) {
            return;
        }

        if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && !isComposing) {
            if (!range.collapsed && isRangeCoveringEntireEditor(range)) {
                e.preventDefault();
                e.stopPropagation();
                stateManager.saveState();
                clearEditorContentAndPlaceCaret(selection);
                const paragraph = document.createElement('p');
                paragraph.appendChild(document.createElement('br'));
                editor.appendChild(paragraph);
                placeCollapsedCaret(selection, paragraph, 0);
                pendingDeleteListItem = null;
                pendingListStructureRestore = null;
                pendingStrikeCleanup = false;
                pendingCtrlKDeleteSync = false;
                notifyChangeImmediate();
                return;
            }
            const checkboxForEnter = isCursorOnCheckbox();
            if (checkboxForEnter) {
                e.preventDefault();
                stateManager.saveState();
                checkboxForEnter.checked = !checkboxForEnter.checked;
                // checked属性をプロパティと同期（innerHTMLに反映させるため）
                if (checkboxForEnter.checked) {
                    checkboxForEnter.setAttribute('checked', '');
                } else {
                    checkboxForEnter.removeAttribute('checked');
                }
                notifyChange();
                return;
            }
        }

        if (handleCodeBlockEnterKeydown(e, context)) {
            return;
        }

        if (handleListItemEnterKeydown(e, context)) {
            return;
        }

        if (handlePlainEnterKeydown(e, context)) {
            return;
        }

        if (handleTabKeydown(e, context)) {
            return;
        }

        if (handleBackspaceKeydown(e, context)) {
            return;
        }

        if (handleArrowKeydown(e)) {
            return;
        }

        if (handleEmacsNavKeydown(e)) {
            return;
        }

        handleLineBoundaryKeydown(e);
    }

    let handleLinkPopoverCursorMove = () => false;
    let handleTocResizerCursorMove = () => false;

    // エディタのセットアップ
    const pendingDeletionState = {
        get pendingDeleteListItem() { return pendingDeleteListItem; },
        set pendingDeleteListItem(value) { pendingDeleteListItem = value; },
        get pendingStrikeCleanup() { return pendingStrikeCleanup; },
        set pendingStrikeCleanup(value) { pendingStrikeCleanup = value; },
        get pendingRangeDeleteListContext() { return pendingRangeDeleteListContext; },
        set pendingRangeDeleteListContext(value) { pendingRangeDeleteListContext = value; },
        get pendingForwardMergeListItem() { return pendingForwardMergeListItem; },
        set pendingForwardMergeListItem(value) { pendingForwardMergeListItem = value; },
    };

    const {
        handleCodeBlockFenceEnterKeydown,
        handleCodeBlockEnterKeydown,
        handleListItemEnterKeydown,
        handlePlainEnterKeydown,
    } = createEnterKeyHandler({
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
        getIsComposing: () => isComposing,
        getKeyboardEventKeyCode,
        getLastCompositionEndTs: () => lastCompositionEndTs,
        getListItemFromRange,
        getOutermostStrikeElement,
        hasCheckbox,
        hasNestedListChild,
        isAtStrikeEnd,
        isEffectivelyEmptyBlock,
        isRangeAtCodeBlockEnd,
        isRangeAtListItemStart,
        listItemHasDirectImage,
        listManager,
        moveCaretToParagraphAfterImageRightEdgeForTextInput,
        notifyChange,
        notifyChangeImmediate,
        placeCollapsedCaret,
        placeCollapsedCaretAfter,
        stateManager,
        updateListItemClasses,
    });

    const {
        handleBackspace,
        handleBackspaceKeydown,
    } = createBackspaceHandler({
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
        handleInlineCodeDelete,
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
        isRangeCoveringEntireEditor,
        isRenderableEditorNode,
        listItemHasDirectImage,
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
    });

    const navKillState = {
        get pendingCtrlKDeleteSync() { return pendingCtrlKDeleteSync; },
        set pendingCtrlKDeleteSync(value) { pendingCtrlKDeleteSync = value; },
        get emacsKillBuffer() { return emacsKillBuffer; },
        set emacsKillBuffer(value) { emacsKillBuffer = value; },
        get suppressNextNativeCtrlKDelete() { return suppressNextNativeCtrlKDelete; },
        set suppressNextNativeCtrlKDelete(value) { suppressNextNativeCtrlKDelete = value; },
    };

    const {
        handleArrowKeydown,
        buildCtrlKKillRange,
        performCtrlKDeleteFromRange,
        handleEmacsNavKeydown,
    } = createKeyboardNavHandler({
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
    });

    function setupEditor() {
        setupImageRemovalSyncObserver();

        document.addEventListener('focusin', () => syncMarkdownCopyFocus(), true);
        document.addEventListener('focusout', () => syncMarkdownCopyFocus(false), true);
        window.addEventListener('focus', () => syncMarkdownCopyFocus());
        window.addEventListener('blur', () => syncMarkdownCopyFocus(false));
        syncMarkdownCopyFocus();
        document.addEventListener('keydown', handleSelectAllShortcutKeydown, true);
        document.addEventListener('keydown', handleMarkdownCopyShortcutKeydown, true);
        document.addEventListener('keydown', handleInsertMenuShortcutKeydown, true);

        // VS Code owns the Cmd/Ctrl+Z keybinding while ManulDown owns the actual
        // history. Suppress Chromium's parallel undo path without stopping the
        // key event from reaching the workbench command dispatcher.
        document.addEventListener('keydown', (e) => {
            if (!getHistoryDirectionFromKeyboardEvent(e)) return;
            clearStaleActiveCompositionElement();
            if (
                e.isComposing ||
                isComposing ||
                activeCompositionElement ||
                compositionUpdateGate.composing
            ) {
                return;
            }
            e.preventDefault();
        }, true);

        // The editor already tracks its own IME transaction. Track focused inputs
        // as well so a host history message never replaces a browser-owned
        // composition range in the search, link, or code-language fields.
        document.addEventListener('compositionstart', (e) => {
            activeCompositionElement = e.target || document.activeElement;
        }, true);
        document.addEventListener('compositionend', () => {
            activeCompositionElement = null;
        }, true);

        // フォーカス監視
        let lastFocusTime = Date.now();
        let focusCheckInterval = null;
        const canRecoverEditorFocus = () => {
            if (document.visibilityState && document.visibilityState !== 'visible') {
                return false;
            }
            if (!editor.isConnected) {
                return false;
            }
            // Hidden webviews should not steal focus during editor/tab switching.
            if (editor.getClientRects().length === 0) {
                return false;
            }
            return true;
        };

        editor.addEventListener('focus', () => {
            lastFocusTime = Date.now();
            if (focusCheckInterval) {
                clearInterval(focusCheckInterval);
            }
            focusCheckInterval = setInterval(() => {
                // Focus is only recovered shortly after the editor gained it, and
                // lastFocusTime changes only on the next focus, which restarts
                // this interval. Stop polling once the window has passed.
                if (Date.now() - lastFocusTime >= 2000) {
                    clearInterval(focusCheckInterval);
                    focusCheckInterval = null;
                    return;
                }
                if (!editor.contains(document.activeElement) &&
                    !isUpdating &&
                    canRecoverEditorFocus()) {
                    const activeElement = document.activeElement;
                    if (!activeElement || activeElement === document.body) {
                        try {
                            editor.focus({ preventScroll: true });
                        } catch (error) {
                            editor.focus();
                        }
                    }
                }
            }, 100);
        });

        editor.addEventListener('blur', () => {
            if (focusCheckInterval) {
                clearInterval(focusCheckInterval);
                focusCheckInterval = null;
            }
            hideSlashCommandMenu();
        });

        const handleMacEditorTabSwitchShortcut = (e) => {
            if (!isMac || !e || e.defaultPrevented) {
                return;
            }
            if (e.isComposing || isComposing) {
                return;
            }
            if (!e.metaKey || !e.altKey || e.ctrlKey || e.shiftKey) {
                return;
            }
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') {
                return;
            }

            const direction = e.key === 'ArrowRight' ? 'next' : 'previous';
            const now = Date.now();
            const isDuplicate =
                e.repeat ||
                (lastEditorTabSwitchDirection === direction &&
                    now - lastEditorTabSwitchTs < TAB_SWITCH_SHORTCUT_DEBOUNCE_MS);

            e.preventDefault();
            e.stopPropagation();

            if (isDuplicate) {
                return;
            }

            lastEditorTabSwitchTs = now;
            lastEditorTabSwitchDirection = direction;
            vscode.postMessage({
                type: 'switchEditorTab',
                direction
            });
        };
        document.addEventListener('keydown', handleMacEditorTabSwitchShortcut, true);

        const handleEditorCloseShortcut = (e) => {
            if (!e || e.defaultPrevented) {
                return;
            }

            const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
            const isCloseShortcut = isMac
                ? e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && key === 'w'
                : e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && key === 'w';

            if (!isCloseShortcut) {
                return;
            }

            const now = Date.now();
            const isDuplicate =
                e.repeat ||
                now - lastEditorCloseShortcutTs < TAB_CLOSE_SHORTCUT_DEBOUNCE_MS;

            e.preventDefault();
            e.stopPropagation();

            // Do not let the workbench close the Webview while Chromium still
            // owns an IME composition range. The user can close after committing
            // or cancelling the composition.
            if (e.isComposing || isComposing) {
                return;
            }

            if (isDuplicate) {
                return;
            }

            lastEditorCloseShortcutTs = now;
            requestEditorClose();
        };
        document.addEventListener('keydown', handleEditorCloseShortcut, true);

        // Some mice send BrowserBack/BrowserForward side-button clicks (button 3/4).
        // Prevent webview-native history navigation so assigned tab-switch shortcuts
        // are not applied twice.
        const suppressHistoryMouseButtons = (e) => {
            if (e.button === 3 || e.button === 4) {
                e.preventDefault();
            }
        };
        document.addEventListener('mousedown', suppressHistoryMouseButtons, true);
        document.addEventListener('mouseup', suppressHistoryMouseButtons, true);
        document.addEventListener('auxclick', suppressHistoryMouseButtons, true);

        if (editorScrollbarIndicator && editorScrollbarThumb) {
            const stopScrollbarDrag = () => {
                if (!scrollbarDragState) return;
                scrollbarDragState = null;
                document.body.classList.remove('scrollbar-dragging');
            };

            const scrollFromClientY = (clientY) => {
                if (!scrollbarDragState) return;
                const metrics = getEditorScrollbarMetrics();
                if (!metrics) {
                    stopScrollbarDrag();
                    return;
                }
                const editorRect = editor.getBoundingClientRect();
                const rawThumbTop = clientY - editorRect.top - scrollbarDragState.pointerOffset;
                applyScrollFromThumbPosition(rawThumbTop, metrics);
            };

            editorScrollbarIndicator.addEventListener('mousedown', (e) => {
                if (e.button !== 0) return;
                if (!editorScrollbarIndicator.classList.contains('visible')) return;
                const metrics = getEditorScrollbarMetrics();
                if (!metrics) return;

                const clickedThumb = e.target === editorScrollbarThumb;
                const thumbRect = editorScrollbarThumb.getBoundingClientRect();
                const pointerOffset = clickedThumb
                    ? (e.clientY - thumbRect.top)
                    : (metrics.thumbHeight / 2);

                scrollbarDragState = { pointerOffset };
                document.body.classList.add('scrollbar-dragging');

                if (!clickedThumb) {
                    scrollFromClientY(e.clientY);
                }

                e.preventDefault();
                e.stopPropagation();
            });

            document.addEventListener('mousemove', (e) => {
                if (!scrollbarDragState) return;
                scrollFromClientY(e.clientY);
                e.preventDefault();
            });

            document.addEventListener('mouseup', stopScrollbarDrag);
            window.addEventListener('blur', stopScrollbarDrag);
        }

        if (tocResizer) {
            // The panel edge follows the pointer only after it moved this far,
            // so the clicks of a double-click never resize the panel.
            const TOC_RESIZE_DRAG_THRESHOLD_PX = 3;

            const stopTocResize = (commit = true) => {
                if (!tocResizeState) return;
                const shouldCommit = commit && tocResizeState.changed;
                tocResizeState = null;
                document.body.classList.remove('toc-resizing');
                if (shouldCommit) savePanelLayout(true);
            };

            tocResizer.addEventListener('mousedown', (e) => {
                if (e.button !== 0) return;
                if (!isTocVisible()) return;

                hideImageResizeOverlay();
                clearImageSelectionForLayoutResize();
                tocResizeState = {
                    changed: false,
                    dragging: false,
                    startX: e.clientX,
                    startWidth: getRenderedTocPanelWidth()
                };
                document.body.classList.add('toc-resizing');

                e.preventDefault();
                e.stopPropagation();
            });

            document.addEventListener('mousemove', (e) => {
                if (!tocResizeState) return;
                if ((e.buttons & 1) !== 1) {
                    stopTocResize(true);
                    return;
                }
                const deltaX = tocResizeState.startX - e.clientX;
                if (!tocResizeState.dragging && Math.abs(deltaX) < TOC_RESIZE_DRAG_THRESHOLD_PX) {
                    e.preventDefault();
                    return;
                }
                tocResizeState.dragging = true;
                if (setTocPanelWidthFromUser(tocResizeState.startWidth + deltaX)) {
                    tocResizeState.changed = true;
                }
                e.preventDefault();
            });

            tocResizer.addEventListener('dblclick', (e) => {
                if (e.button !== 0) return;
                if (!isTocVisible()) return;
                hideImageResizeOverlay();
                clearImageSelectionForLayoutResize();
                toggleTocPanel();
                e.preventDefault();
                e.stopPropagation();
            });

            document.addEventListener('mouseup', () => stopTocResize(true));
            window.addEventListener('mouseout', (e) => {
                if (!tocResizeState) return;
                if (e.relatedTarget === null) {
                    stopTocResize(true);
                }
            });
            window.addEventListener('blur', () => stopTocResize(true));

            const stepTocResizer = (direction, step = 12) => {
                if (!isTocVisible()) return false;
                const delta = direction === 'left' ? step : direction === 'right' ? -step : 0;
                if (!delta) return false;
                hideImageResizeOverlay();
                clearImageSelectionForLayoutResize();
                // Step from the rendered width, which a narrow editor shrinks.
                if (setTocPanelWidthFromUser(getRenderedTocPanelWidth() + delta)) {
                    savePanelLayout(true);
                }
                return true;
            };

            handleTocResizerCursorMove = (direction) => {
                if (document.activeElement !== tocResizer) return false;
                if (direction === 'left' || direction === 'right') {
                    stepTocResizer(direction, 12);
                    return true;
                }
                return false;
            };

            tocResizer.addEventListener('keydown', (e) => {
                if (!isTocVisible()) return;
                const step = e.shiftKey ? 24 : 12;
                const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
                const isMacCtrlHorizontal = isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
                    (key === 'b' || key === 'f');
                let direction = null;

                if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'ArrowLeft') {
                    direction = 'left';
                } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'ArrowRight') {
                    direction = 'right';
                } else if (isMacCtrlHorizontal) {
                    direction = key === 'b' ? 'left' : 'right';
                } else {
                    return;
                }

                e.preventDefault();
                e.stopPropagation();
                if (isMacCtrlHorizontal && shouldSuppressKeydownNav(direction)) return;
                stepTocResizer(direction, step);
                if (isMacCtrlHorizontal) recordCtrlNavHandled(direction, false);
            });
        }

        // Ensure table cell range deletion works even if editor doesn't have focus
        document.addEventListener('keydown', (e) => {
            if (editor.contains(e.target)) return;
            // Keys typed into the find/replace fields, the link popover and other
            // text inputs belong to that field, never to a table selection.
            const target = e.target;
            if (
                target &&
                target.nodeType === Node.ELEMENT_NODE &&
                (target.closest('input, textarea, select') || target.isContentEditable)
            ) {
                return;
            }
            if (!tableManager.hasActiveTableSelection()) return;
            if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) {
                tableManager.handleKeydown(e);
                return;
            }
            tableManager.handleBackspaceKeydown(e);
        }, true);

        // IME composition
        editor.addEventListener('compositionstart', (e) => {
            if (cursorManager && typeof cursorManager.clearInlineCodeBoundaryState === 'function') {
                cursorManager.clearInlineCodeBoundaryState();
            }
            compositionUpdateGate.begin();
            isComposing = true;
            updateEditorPlaceholderState();
            lastCompositionEndTs = 0;
            tableManager.handleEdgeCompositionStart();
            hideSlashCommandMenu();
        });

        editor.addEventListener('compositionend', (e) => {
            isComposing = false;
            updateEditorPlaceholderState();
            lastCompositionEndTs = Date.now();
            const tableEdgeCompositionBlocked = tableManager.handleEdgeCompositionEnd();
            const finalizationToken = compositionUpdateGate.end({
                localChange: !tableEdgeCompositionBlocked
            });
            const finalizeComposition = () => {
                const finalize = () => {
                    if (!compositionUpdateGate.isCurrentFinalization(finalizationToken)) {
                        return;
                    }
                    if (isUpdating) {
                        setTimeout(finalize, 0);
                        return;
                    }
                    if (compositionUpdateGate.shouldCommitLocalChange(finalizationToken)) {
                        if (pendingRangeReplaceListContext) {
                            const replaceCtx = pendingRangeReplaceListContext;
                            pendingRangeReplaceListContext = null;
                            const cleanedBreak = cleanupStrayBreaksAfterRangeListReplace(replaceCtx);
                            const didPrune = pruneEmptyListItemsAfterRangeDelete(
                                replaceCtx.selectedListItems,
                                replaceCtx.directSelectedListItems
                            );
                            if (cleanedBreak || didPrune) {
                                normalizeListRenderingAfterStructureChange();
                            }
                        }
                        stripEditorControlCharacters(editor);
                        domUtils.normalizeInlineCodeAfterInput();
                        stateManager.saveStateDebounced();
                        const converted = calloutManager.handleInput({ inputType: 'insertText', data: e.data }) || markdownConverter.convertMarkdownSyntax(notifyChange, {
                            insertedText: e.data
                        });
                        if (!converted) {
                            notifyChange();
                        }
                        const ownerDoc = editor?.ownerDocument || (typeof document !== 'undefined' ? document : null);
                        const activeEl = ownerDoc?.activeElement;
                        if (!activeEl || activeEl === ownerDoc?.body || editor.contains?.(activeEl)) {
                            editor.focus({ preventScroll: true });
                        }
                    }

                    // Advance the local revision before replaying the external
                    // update. The normal update handler will now surface a real
                    // conflict instead of replacing the browser-owned IME range.
                    const pendingExternalMessage = compositionUpdateGate.finish(finalizationToken);
                    if (pendingExternalMessage) {
                        handleHostMessage(pendingExternalMessage);
                    }
                    if (
                        !compositionUpdateGate.composing &&
                        !compositionUpdateGate.finalizing &&
                        pendingHistoryCommandsAfterComposition.length > 0
                    ) {
                        const pendingDirections = pendingHistoryCommandsAfterComposition.splice(0);
                        pendingDirections.forEach((direction) => {
                            performEditorHistoryCommand(direction);
                        });
                    }
                };
                setTimeout(finalize, 0);
            };
            if (tableEdgeCompositionBlocked) {
                // Table-edge composition is blocked and creates no local edit,
                // but a deferred external update still needs to be released.
                finalizeComposition();
                return;
            }
            finalizeComposition();
        });

        // A key must act where the previous edit put the caret. For IME input
        // this keydown precedes compositionstart, so moving the caret here
        // cannot commit the composition.
        editor.addEventListener('keydown', (e) => {
            if (!e.isComposing && !isComposing) {
                flushPendingCaretPlacement();
            }
        }, true);
        document.addEventListener('pointerdown', handlePointerCaretIntent, true);
        document.addEventListener('mousedown', handlePointerCaretIntent, true);

        // Caret moves, shortcuts, clicks and IME input end the current typing
        // run, so the next keystroke starts its own undo step.
        editor.addEventListener('keydown', (e) => {
            const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
            const isCtrlNavKey = isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
                ['p', 'n', 'b', 'f'].includes(key);
            if (!isCtrlNavKey && !['Control', 'Shift', 'Alt', 'Meta'].includes(e.key || '')) {
                lastCtrlNavDirection = null;
            }
            if (
                e.metaKey ||
                e.ctrlKey ||
                e.altKey ||
                /^(?:Arrow|Page|Home$|End$|Tab$|Enter$|Escape$)/.test(e.key || '')
            ) {
                typingUndoGroup.break();
            }
        }, true);
        editor.addEventListener('mousedown', () => typingUndoGroup.break(), true);
        editor.addEventListener('focusout', () => {
            setTimeout(() => {
                if (!editor.contains(document.activeElement)) {
                    codeBlockGapManager.reconcile(null, isComposing || compositionUpdateGate.composing);
                }
            }, 0);
        });
        editor.addEventListener('compositionstart', () => {
            // Compositions without a keydown (e.g. dictation) still have to
            // start where the previous edit put the caret.
            flushPendingCaretPlacement();
            if (typeof normalizeCaretAboveFrontMatter === 'function') {
                normalizeCaretAboveFrontMatter(editor, window.getSelection(), {
                    selectOpaqueBlock: (el) => opaqueSourceManager.selectBlock(el)
                });
            }
            calloutManager.normalizeCaret();
            cursorManager.normalizeTextBlockCaret();
            typingUndoGroup.break();
            // Record the committed text before the composition changes the DOM,
            // so undo never lands on half-typed (uncommitted) IME text or drops
            // a preceding programmatic edit (paste, cut, block insert).
            if (!stateManager.flushDebouncedState()) {
                stateManager.saveState();
            }
            const compSelection = window.getSelection();
            const compRange = compSelection && compSelection.rangeCount ? compSelection.getRangeAt(0) : null;
            if (compRange && !compRange.collapsed && isRangeCoveringEntireEditor(compRange)) {
                clearEditorContentAndPlaceCaret(compSelection);
                const paragraph = document.createElement('p');
                paragraph.appendChild(document.createElement('br'));
                editor.appendChild(paragraph);
                placeCollapsedCaret(compSelection, paragraph, 0);
            }
            cursorManager.prepareInlineCodeComposition();
        }, true);

        editor.addEventListener('beforeinput', (e) => {
            if (!isComposing && !e.isComposing) {
                flushPendingCaretPlacement();
            }
            if (
                (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') &&
                !e.target?.closest?.('input, textarea, select')
            ) {
                e.preventDefault();
                e.stopPropagation();
                if (!isHistoryCommandBlockedByComposition()) {
                    performEditorHistoryCommand(e.inputType === 'historyRedo' ? 'redo' : 'undo');
                }
                return;
            }
            if (cursorManager && typeof cursorManager.clearInlineCodeBoundaryState === 'function') {
                cursorManager.clearInlineCodeBoundaryState();
            }
            finalizePendingPastedPathLinks();
            if (suppressNextNativeCtrlKDelete && typeof e.inputType === 'string' && e.inputType.startsWith('delete')) {
                // WebView can fire an extra native delete after custom Ctrl+K handling.
                // Swallow that follow-up delete so the current line itself is preserved.
                e.preventDefault();
                e.stopPropagation();
                suppressNextNativeCtrlKDelete = false;
                pendingCtrlKDeleteSync = false;
                return;
            }

            if (pendingCtrlKDeleteSync && typeof e.inputType === 'string' && e.inputType.startsWith('delete')) {
                const selection = window.getSelection();
                const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
                e.preventDefault();
                e.stopPropagation();
                if (selection && range && performCtrlKDeleteFromRange(selection, range)) {
                    return;
                }
                pendingCtrlKDeleteSync = false;
                return;
            }

            if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') {
                const selection = window.getSelection();
                const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
                if (handleInlineCodeDelete(selection, range,
                    e.inputType === 'deleteContentBackward' ? 'backward' : 'forward')) {
                    e.preventDefault();
                    return;
                }
            }

            if (tableManager.handleEdgeBeforeInput(e)) {
                return;
            }

            const anchorSelection = window.getSelection();
            domUtils.recordCaretAnchorInput(anchorSelection?.rangeCount ? anchorSelection.getRangeAt(0) : null,
                e.inputType, e.data);

            // The composition range belongs to the browser until compositionend.
            // Even harmless-looking cleanup can commit it or relocate its caret.
            if (isComposing || e.isComposing || e.inputType === 'insertCompositionText') {
                pendingEmptyListItemInsert = null;
                return;
            }

            if (typeof handleBeforeInputAboveFrontMatter === 'function' &&
                handleBeforeInputAboveFrontMatter(editor, e, window.getSelection(), {
                    selectOpaqueBlock: (el) => opaqueSourceManager.selectBlock(el)
                })) {
                return;
            }

            if (calloutManager.handleBeforeInput(e) || inlineTocManager.handleBeforeInput(e) ||
                opaqueSourceManager.handleBeforeInput(e) || footnoteManager.handleBeforeInput(e)) {
                return;
            }

            if (e.cancelable && e.inputType === 'deleteContentBackward') {
                const selection = window.getSelection();
                const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
                if (handleBackspaceAfterMathBlock(selection, range) ||
                    (typeof handleBackspaceAfterFrontMatter === 'function' &&
                        handleBackspaceAfterFrontMatter(selection, range))) {
                    e.preventDefault();
                    return;
                }
                if (range && range.collapsed) {
                    let heading = range.startContainer.nodeType === Node.ELEMENT_NODE
                        ? range.startContainer
                        : range.startContainer.parentElement;
                    while (heading && heading !== editor && !/^H[1-6]$/.test(heading.tagName)) {
                        heading = heading.parentElement;
                    }
                    if (heading && heading !== editor && /^H[1-6]$/.test(heading.tagName) &&
                        !heading.closest?.('[data-mdw-toc="true"], [data-mdw-opaque-source], [data-exclude-from-markdown="true"]') &&
                        isEffectivelyEmptyBlock(heading)) {
                        e.preventDefault();
                        stateManager.saveState();
                        const p = document.createElement('p');
                        p.innerHTML = '<br>';
                        heading.replaceWith(p);
                        placeCollapsedCaret(selection, p, 0);
                        notifyChange();
                        stateManager.saveStateDebounced?.();
                        return;
                    }
                }
            }

            if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
                codeBlockGapManager.commitAtSelection(window.getSelection(), () => stateManager.saveState());
            }

            // Checkpoint the pre-edit DOM when a native edit starts a new undo
            // step. A run of typed characters (up to a word boundary) or of
            // deletions is one step; see TypingUndoGroup. The input handler
            // still debounces the post-edit snapshot. Checkpointing where the
            // kind of edit changes keeps a fast `12345` followed by five
            // Backspaces as two steps, so it is never deduplicated away and
            // Undo does not jump to much older edits.
            const nativeInputType = typeof e.inputType === 'string' ? e.inputType : '';
            if (!e.defaultPrevented && /^(?:insert|delete)/.test(nativeInputType)) {
                const undoSelection = window.getSelection();
                const selectionIsCaret = !!(
                    undoSelection &&
                    undoSelection.rangeCount &&
                    undoSelection.getRangeAt(0).collapsed
                );
                if (typingUndoGroup.shouldCheckpoint({
                    inputType: nativeInputType,
                    data: e.data,
                    collapsed: selectionIsCaret
                })) {
                    stateManager.saveState();
                }
            }

            if (e.inputType === 'insertParagraph') {
                const selection = window.getSelection();
                const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
                if (range && !range.collapsed && isRangeCoveringEntireEditor(range)) {
                    e.preventDefault();
                    e.stopPropagation();
                    stateManager.saveState();
                    clearEditorContentAndPlaceCaret(selection);
                    const p = document.createElement('p');
                    p.appendChild(document.createElement('br'));
                    editor.appendChild(p);
                    placeCollapsedCaret(selection, p, 0);
                    pendingDeleteListItem = null;
                    pendingListStructureRestore = null;
                    pendingStrikeCleanup = false;
                    pendingCtrlKDeleteSync = false;
                    notifyChangeImmediate();
                    return;
                }
            }

            if (e.inputType === 'insertText' && typeof e.data === 'string' && e.data !== '') {
                const selection = window.getSelection();
                const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
                if (range && !range.collapsed && isRangeCoveringEntireEditor(range)) {
                    e.preventDefault();
                    e.stopPropagation();
                    stateManager.saveState();
                    clearEditorContentAndPlaceCaret(selection);
                    const p = document.createElement('p');
                    const textNode = document.createTextNode(e.data);
                    p.appendChild(textNode);
                    editor.appendChild(p);
                    placeCollapsedCaret(selection, textNode, textNode.textContent.length);
                    pendingDeleteListItem = null;
                    pendingListStructureRestore = null;
                    pendingStrikeCleanup = false;
                    pendingCtrlKDeleteSync = false;
                    notifyChange();
                    return;
                }
            }

            if (typeof e.inputType === 'string' && e.inputType.startsWith('delete')) {
                const selection = window.getSelection();
                const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
                if (range && !range.collapsed && isRangeCoveringEntireEditor(range)) {
                    e.preventDefault();
                    e.stopPropagation();
                    stateManager.saveState();
                    clearEditorContentAndPlaceCaret(selection);
                    pendingDeleteListItem = null;
                    pendingListStructureRestore = null;
                    pendingStrikeCleanup = false;
                    pendingCtrlKDeleteSync = false;
                    notifyChangeImmediate();
                    return;
                }
                if (range && !range.collapsed &&
                    typeof handleFrontMatterRangeDelete === 'function' &&
                    handleFrontMatterRangeDelete(selection, range)) {
                    e.preventDefault();
                    e.stopPropagation();
                    pendingListStructureRestore = null;
                    return;
                }
                const independentDeleteDirection = /Backward/i.test(e.inputType)
                    ? 'backward'
                    : (/Forward/i.test(e.inputType) ? 'forward' : 'selection');
                if (independentDeleteDirection === 'backward' &&
                    handleBackspaceRemoveBlankLineBeforeNestedList(selection, range)) {
                    e.preventDefault();
                    e.stopPropagation();
                    pendingDeleteListItem = null;
                    pendingListStructureRestore = null;
                    return;
                }
                if (handleEmptyNestedListItemDelete(selection, range)) {
                    e.preventDefault();
                    e.stopPropagation();
                    pendingDeleteListItem = null;
                    pendingListStructureRestore = null;
                    return;
                }
                if (handleIndependentListItemDirectDelete(selection, range, independentDeleteDirection)) {
                    e.preventDefault();
                    e.stopPropagation();
                    pendingDeleteListItem = null;
                    pendingListStructureRestore = null;
                    return;
                }
                pendingListStructureRestore = captureListStructureForDelete(range);
                pendingRangeReplaceListContext = null;
                if (range && !range.collapsed) {
                    pendingRangeDeleteListContext = captureRangeDeleteListContext(range);
                    pendingForwardMergeListItem = null;
                } else {
                    pendingRangeDeleteListContext = null;
                    if (range && range.collapsed && /Forward/i.test(e.inputType)) {
                        const startLi = domUtils.getParentElement(range.startContainer, 'LI');
                        const nextLi = startLi && startLi.nextElementSibling && startLi.nextElementSibling.tagName === 'LI'
                            ? startLi.nextElementSibling
                            : null;
                        pendingForwardMergeListItem = nextLi && hasNestedListChild(nextLi) ? nextLi : null;
                    } else {
                        pendingForwardMergeListItem = null;
                    }
                }
                if (shouldFlagStrikeCleanupForDelete(range)) {
                    pendingStrikeCleanup = true;
                }
            }

            const isInsertTextInput =
                e.inputType === 'insertText' ||
                e.inputType === 'insertCompositionText';
            if (isInsertTextInput || e.inputType === 'insertFromPaste' || e.inputType === 'insertReplacementText') {
                const replaceSelection = window.getSelection();
                const replaceRange = replaceSelection && replaceSelection.rangeCount ? replaceSelection.getRangeAt(0) : null;
                if (replaceRange && !replaceRange.collapsed) {
                    const ctx = captureRangeDeleteListContext(replaceRange);
                    if (ctx && ctx.selectedListItems.length > 1) {
                        const itemsWithTrailingBreak = new Set();
                        ctx.selectedListItems.forEach((li) => {
                            if (getDirectTrailingBreakBeforeNestedList(li)) {
                                itemsWithTrailingBreak.add(li);
                            }
                        });
                        pendingRangeReplaceListContext = { ...ctx, itemsWithTrailingBreak };
                    } else {
                        pendingRangeReplaceListContext = null;
                    }
                } else if (e.inputType !== 'insertCompositionText') {
                    pendingRangeReplaceListContext = null;
                }
            }
            if (isInsertTextInput) {
                moveCaretToParagraphAfterImageRightEdgeForTextInput();

                if (e.inputType === 'insertText' && !isComposing && !e.isComposing && typeof e.data === 'string' && e.data.length > 0) {
                    const selection = window.getSelection();
                    const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
                    const emptyListItem = getEmptyListItemAtRange(range);
                    pendingEmptyListItemInsert = emptyListItem;
                    if (emptyListItem) {
                        e.preventDefault();
                        stateManager.saveState();
                        const inserted = insertPlainTextAtSelection(e.data);
                        if (inserted) {
                            emptyListItem.removeAttribute('data-preserve-empty');
                            // 文字入力後に残ったプレースホルダー文字を除去
                            Array.from(emptyListItem.childNodes).forEach(child => {
                                if (child.nodeType !== Node.TEXT_NODE) return;
                                const text = child.textContent || '';
                                const cleaned = text.replace(/[\u00A0\u200B\u2060]/g, '');
                                if (cleaned.trim() === '') {
                                    child.remove();
                                } else if (cleaned !== text) {
                                    child.textContent = cleaned;
                                }
                            });
                            updateListItemClasses();
                            scheduleMarkdownConversion(() => {
                                const converted = markdownConverter.convertMarkdownSyntax(notifyChange, {
                                    insertedText: e.data
                                });
                                if (!converted) {
                                    notifyChange();
                                }
                            });
                        }
                        pendingEmptyListItemInsert = null;
                        return;
                    }
                } else if (e.inputType !== 'insertCompositionText') {
                    pendingEmptyListItemInsert = null;
                }

                if (pendingStrikeCleanup && e.inputType === 'insertText') {
                    e.preventDefault();
                    stateManager.saveState();
                    const inserted = insertPlainTextAtSelection(e.data || '');
                    pendingStrikeCleanup = false;
                    if (inserted) {
                        updateListItemClasses();

                        const selection = window.getSelection();
                        let isInCodeBlock = false;
                        if (selection && selection.rangeCount > 0) {
                            const range = selection.getRangeAt(0);
                            const container = range.commonAncestorContainer;
                            const codeBlock = domUtils.getParentElement(container, 'CODE');
                            const preBlock = codeBlock ? domUtils.getParentElement(codeBlock, 'PRE') : null;
                            isInCodeBlock = !!(preBlock && codeBlock);
                        }

                        if (!isInCodeBlock) {
                            scheduleMarkdownConversion(() => {
                                const converted = markdownConverter.convertMarkdownSyntax(notifyChange, {
                                    insertedText: e.data || ''
                                });
                                if (!converted) {
                                    notifyChange();
                                }
                            });
                        } else {
                            notifyChange();
                        }
                    }
                    return;
                }

                const removedStrike = cleanupEmptyStrikeAtSelection() || cleanupEmptyStrikes();
                if (removedStrike) {
                    pendingStrikeCleanup = true;
                }
                cleanupEmptyStrikes();
            }
        });

        editor.addEventListener('input', (e) => {
            if (!isUpdating) {
                cursorManager?.resetCodeVerticalNavigation?.();
                updateEditorPlaceholderState();
                domUtils.commitCaretAnchorInput();
                if (tableManager._compositionBlockedEdge) {
                    tableManager._compositionBlockedEdge.textContent = '\u00A0';
                    return;
                }

                // Never normalize list DOM, remove placeholders, or notify the host
                // while the browser owns an IME composition range. In particular,
                // assigning textContent on the first text node of an empty LI commits
                // the first roman character and moves the caret in front of it.
                if (isComposing || e.isComposing || e.inputType === 'insertCompositionText') {
                    pendingEmptyListItemInsert = null;
                    hideSlashCommandMenu();
                    return;
                }

                calloutManager.handleInput(e);

                codeBlockGapManager.reconcile(window.getSelection());
                stripEditorControlCharacters(editor);
                const isDeleteInput = typeof e.inputType === 'string' && e.inputType.startsWith('delete');
                domUtils.normalizeInlineCodeAfterInput();
                stateManager.saveStateDebounced();
                const shouldImmediateDeleteNotify = isDeleteInput;
                if (!isDeleteInput && pendingCtrlKDeleteSync) {
                    pendingCtrlKDeleteSync = false;
                }

                const isInsertTextInput =
                    e.inputType === 'insertText' ||
                    e.inputType === 'insertCompositionText' ||
                    e.inputType === 'insertFromPaste';
                let caretFixListItem = null;
                if (isInsertTextInput && !isComposing && !e.isComposing) {
                    const selection = window.getSelection();
                    if (selection && selection.rangeCount > 0) {
                        const range = selection.getRangeAt(0);
                        const activeListItem = domUtils.getParentElement(range.commonAncestorContainer, 'LI');
                        if (activeListItem &&
                            activeListItem.getAttribute('data-preserve-empty') === 'true' &&
                            hasNestedListChild(activeListItem)) {
                            caretFixListItem = activeListItem;
                        }
                    }
                }

                if (isInsertTextInput && pendingEmptyListItemInsert) {
                    normalizeCaretIfStuckAtListItemStart(pendingEmptyListItemInsert);
                    pendingEmptyListItemInsert = null;
                }
                if (isInsertTextInput && !isComposing && !e.isComposing) {
                    const selection = window.getSelection();
                    if (selection && selection.rangeCount > 0) {
                        const range = selection.getRangeAt(0);
                        const activeListItem = domUtils.getParentElement(range.startContainer, 'LI') ||
                            getListItemFromRange(range, 'down');
                        if (activeListItem) {
                            normalizeCaretIfStuckAtListItemStart(activeListItem);
                        }
                    }
                }

                if (isDeleteInput) {
                    if (pendingListStructureRestore) {
                        restoreListStructureAfterDelete(pendingListStructureRestore);
                        pendingListStructureRestore = null;
                    }
                    if (pendingRangeDeleteListContext) {
                        const ctx = pendingRangeDeleteListContext;
                        pendingRangeDeleteListContext = null;
                        pruneEmptyListItemsAfterRangeDelete(ctx.selectedListItems, ctx.directSelectedListItems);
                        restoreEmptyLineAtRangeDeleteAnchor(ctx.rangeDeleteListAnchor, ctx.selectedListItems);
                    }
                    if (pendingForwardMergeListItem) {
                        const forwardMergeLi = pendingForwardMergeListItem;
                        pendingForwardMergeListItem = null;
                        cleanupEmptiedForwardMergeListItem(forwardMergeLi);
                    }
                    if (pendingDeleteListItem) {
                        preserveEmptyListItemAfterDelete(pendingDeleteListItem);
                    }
                    pendingDeleteListItem = null;
                    const removedStrike = cleanupEmptyStrikeAtSelection() || cleanupEmptyStrikes();
                    if (removedStrike) {
                        pendingStrikeCleanup = true;
                    }
                } else {
                    pendingDeleteListItem = null;
                    pendingListStructureRestore = null;
                    pendingRangeDeleteListContext = null;
                    pendingForwardMergeListItem = null;
                    if (pendingRangeReplaceListContext) {
                        const replaceCtx = pendingRangeReplaceListContext;
                        pendingRangeReplaceListContext = null;
                        cleanupStrayBreaksAfterRangeListReplace(replaceCtx);
                        pruneEmptyListItemsAfterRangeDelete(
                            replaceCtx.selectedListItems,
                            replaceCtx.directSelectedListItems
                        );
                    }
                }

                // Update list item classes and keep source-indent wrappers in sync after delete.
                if (isDeleteInput) {
                    normalizeListRenderingAfterStructureChange();
                } else {
                    updateListItemClasses();
                }

                if (e.inputType === 'insertText' || e.inputType === 'insertLineBreak' || e.inputType === 'insertFromPaste') {
                    const selection = window.getSelection();
                    let isInCodeBlock = false;

                    if (selection && selection.rangeCount > 0) {
                        const range = selection.getRangeAt(0);
                        const container = range.commonAncestorContainer;
                        const codeBlock = domUtils.getParentElement(container, 'CODE');
                        const preBlock = codeBlock ? domUtils.getParentElement(codeBlock, 'PRE') : null;
                        isInCodeBlock = !!(preBlock && codeBlock);
                    }

                    if (!isInCodeBlock) {
                        if (pendingStrikeCleanup) {
                            pendingStrikeCleanup = false;
                            unwrapStrikeAtSelection();
                        }
                        // 変換を早めに実行（入力後のラグを減らす）
                        scheduleMarkdownConversion(() => {
                            const converted = markdownConverter.convertMarkdownSyntax(notifyChange, {
                                insertedText: e.inputType === 'insertText' ? e.data : null
                            });
                            if (converted) {
                                // 変換が行われた場合はnotifyChangeがコールバックで呼ばれる
                            } else {
                                // 変換が行われなかった場合でも、内容が変更されているので通知
                                notifyChange();
                            }
                        });
                    } else {
                        notifyChange();
                    }

                    setTimeout(() => domUtils.cleanupEmptyListItems(), 0);
                } else {
                    if (shouldImmediateDeleteNotify) {
                        pendingCtrlKDeleteSync = false;
                        notifyChangeImmediate();
                    } else {
                        notifyChange();
                    }
                }

                if (caretFixListItem && caretFixListItem.isConnected) {
                    const directText = getDirectTextContent(caretFixListItem);
                    const directTextWithoutPlaceholders = directText.replace(/[\u00A0\u200B\u2060]/g, '');
                    if (directTextWithoutPlaceholders.trim() !== '') {
                        const lastDirectTextNode =
                            getLastMeaningfulDirectTextNode(caretFixListItem) ||
                            getLastDirectTextNode(caretFixListItem);
                        if (lastDirectTextNode) {
                            try {
                                const selection = window.getSelection();
                                if (selection) {
                                    const range = document.createRange();
                                    const text = lastDirectTextNode.textContent || '';
                                    let offset = text.length;
                                    while (offset > 0 && /[\u200B\u2060\u00A0]/.test(text[offset - 1])) {
                                        offset--;
                                    }
                                    range.setStart(lastDirectTextNode, offset);
                                    range.collapse(true);
                                    selection.removeAllRanges();
                                    selection.addRange(range);
                                }
                            } catch (e) {
                                console.error('Failed to normalize caret position:', e);
                            }
                        }
                    }
                }

                // コードブロック内の編集をチェック
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                    const range = selection.getRangeAt(0);
                    const container = range.commonAncestorContainer;
                    const codeBlock = domUtils.getParentElement(container, 'CODE');
                    const preBlock = codeBlock ? domUtils.getParentElement(codeBlock, 'PRE') : null;

                    if (preBlock && codeBlock) {
                        const codeText = codeBlock.textContent;

                        if (codeText.trim() === '') {
                            if (codeText === '') {
                                codeBlock.textContent = '\n';

                                const newRange = document.createRange();
                                const textNode = codeBlock.firstChild;
                                if (textNode) {
                                    newRange.setStart(textNode, 0);
                                    newRange.collapse(true);
                                    selection.removeAllRanges();
                                    selection.addRange(newRange);
                                }
                            }
                        } else if (codeBlock.className.match(/language-\w+/)) {
                            scheduleCodeBlockHighlight(codeBlock);
                        }
                    }
                }

                updateSlashCommandMenu();
                syncImageResizeOverlayPosition();
            }
        });

        editor.addEventListener('manuldown-code-block-language-change', () => {
            if (!isUpdating) {
                stateManager.commitStateAfterChange();
                notifyChangeImmediate();
            }
        });

        editor.addEventListener('scroll', () => {
            // Typing at the document end can scroll the caret into view after
            // input has opened the menu. Keep that menu anchored to the caret.
            repositionSlashCommandMenu();
            syncImageResizeOverlayPosition();
            scheduleEditorOverflowStateUpdate();
        });

        const {
            resolveDirectLinkTarget,
            shouldInterceptExternalDrop,
            extractImageFileFromDataTransfer,
            extractImageUriFromDataTransfer,
            moveCaretToClientPoint,
            ensureSelectionAtEditorEnd,
            saveImageFileToWorkspace,
            isRangeInsideCodeBlock,
            isRangeInsideInlineCode,
            hasOnlyPortableClipboardDataImages,
            getLinkTextForPasteSelection,
            createDirectPasteLink,
            getExistingLinkForPaste,
            insertLinkAtCollapsedListBoundary,
            replaceListBoundarySelectionWithDirectLink,
            tryInsertInternalHtmlFromClipboard,
            extractSingleImageFromClipboardHtml,
            pastedTextLooksLikeList,
            internalHtmlIsListlessPlainText,
            insertTextWithPasteBehavior,
        } = createPasteController({
            MAX_IMPORTED_IMAGE_BYTES,
            applyImageRenderSizeFromAlt,
            applyImageRenderSizes,
            applyImageSourcePolicy,
            beginImageInsertionRequest,
            calloutManager,
            cleanupEmptyStrikeAtSelection,
            cleanupEmptyStrikes,
            codeBlockManager,
            createCheckboxElement,
            createCollapsedRangeAtElementBoundary,
            createLineBreakNode,
            createSanitizedContainerFromHtml,
            cursorManager,
            discardPendingImageInsertion,
            domUtils,
            editor,
            ensureCheckboxLeadingSpace,
            footnoteManager,
            getCaretRangeFromPoint,
            getCheckboxInListItemDirectContent,
            getDirectTextContent,
            getFirstDirectTextNode,
            getFirstDirectTextNodeAfterCheckbox,
            hasDirectTextContent,
            inlineTocManager,
            isBlockElement,
            isImportableImageUri,
            isPastedFenceClosing,
            isRangeCoveringEntireEditor,
            markPastedDataImage,
            mathManager,
            normalizeCheckboxListItems,
            normalizeLineBreakMode,
            notifyChange,
            parsePastedFenceOpening,
            placeCaretAtCodeBlockStart,
            placeCollapsedCaret,
            placeCollapsedCaretAfter,
            rangeContainsRenderableContent,
            sanitizeLinkHref,
            setCaretAfterNode,
            stateManager,
            stripPastedFenceIndent,
            tableManager,
            unwrapStrikeAtSelection,
            updateListItemClasses,
            vscode,
        });

        applyTextInsertionWithPasteRules = (rawText, options = {}) => {
            return insertTextWithPasteBehavior(rawText, { allowPlainTextFallback: true, ...options });
        };

        // 画像のペースト・リンクのペースト
        editor.addEventListener('paste', (e) => {
            if (!isUpdating) {
                if (!e.clipboardData) return;
                finalizePendingPastedPathLinks();
                if (tableManager.handleEdgePaste(e)) {
                    return;
                }
                if (tableManager.handlePaste(e)) {
                    return;
                }
                const clipboardData = e.clipboardData;
                const items = clipboardData.items;
                let hasImageFile = false;

                // 選択範囲があり、URL/メールアドレスがペーストされた場合はリンクを作成
                const selection = window.getSelection();
                const pastedHtml = clipboardData.getData('text/html');
                const markedInternalHtml = extractInternalHtmlFromMarkedClipboardHtml(pastedHtml);
                const internalPastedHtml = clipboardData.getData(INTERNAL_EDITOR_HTML_CLIPBOARD_TYPE) || markedInternalHtml;
                const pastedHtmlContainsImage = typeof pastedHtml === 'string' && /<img\b/i.test(pastedHtml);
                const internalPastedText = clipboardData.getData(INTERNAL_EDITOR_PLAIN_TEXT_CLIPBOARD_TYPE);
                const rawExternalPastedText = clipboardData.getData('text/plain');
                const externalPastedText = rawExternalPastedText
                    ? normalizeExternalClipboardPlainText(rawExternalPastedText)
                    : (pastedHtml && !internalPastedHtml
                        ? fragmentToClipboardPlainText(createSanitizedContainerFromHtml(
                            extractHtmlClipboardFragment(pastedHtml), { allowLocalImageResolution: false }
                        ))
                        : '');
                const pastedText = internalPastedText || externalPastedText;

                // Inline code holds literal text: paste only the plain text there,
                // without Markdown, links, formatting or line breaks.
                const pasteRange = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
                const leadingFrontMatter = typeof findLeadingFrontMatterBlock === 'function'
                    ? findLeadingFrontMatterBlock(editor)
                    : null;
                if (leadingFrontMatter && isRangeBeforeLeadingFrontMatter(editor, leadingFrontMatter, pasteRange)) {
                    e.preventDefault();
                    placeCaretAtFrontMatterStart(editor, leadingFrontMatter, selection, {
                        selectOpaqueBlock: (el) => opaqueSourceManager.selectBlock(el)
                    });
                    return;
                }
                if (isRangeInsideInlineCode(pasteRange)) {
                    e.preventDefault();
                    const inlineCodeText = (pastedText || '').replace(/\r\n?|\n/g, ' ');
                    if (inlineCodeText) {
                        stateManager.saveState();
                        insertPlainTextAtSelection(inlineCodeText);
                        notifyChange();
                    }
                    return;
                }

                const trustedInternalPayload = internalPastedHtml
                    ? getTrustedClipboardPayload(internalPastedHtml, pastedText)
                    : null;
                const trustedInternalImages = trustedInternalPayload?.images || null;
                const directLinkTarget = resolveDirectLinkTarget(pastedText);
                const pastedAbsolutePath = getPastedAbsolutePathCandidate(rawExternalPastedText);
                const hasListLikeText = !!(pastedText && pastedTextLooksLikeList(pastedText));
                const nativeImageFiles = !internalPastedHtml && pastedHtmlContainsImage &&
                    !isRangeInsideCodeBlock(pasteRange)
                    ? Array.from(items || []).filter(item => /^image\//i.test(item.type))
                        .map(item => item.getAsFile()).filter(Boolean)
                    : [];
                const officePastedHtml = internalPastedHtml || nativeImageFiles.length
                    ? '' : createOfficeClipboardHtml(pastedHtml);
                // Leave native-image references intact until the single import
                // pass can replace them with request-scoped image placeholders.
                const richPastedHtml = internalPastedHtml ||
                    (nativeImageFiles.length ? extractHtmlClipboardFragment(pastedHtml) : officePastedHtml) ||
                    ((pastedHtmlContainsImage || !rawExternalPastedText) ? extractHtmlClipboardFragment(pastedHtml) : '');
                const hasUntrustedInternalImages = !!(
                    internalPastedHtml &&
                    !Array.isArray(trustedInternalImages) &&
                    /<img\b/i.test(internalPastedHtml) &&
                    !hasOnlyPortableClipboardDataImages(internalPastedHtml)
                );
                const richHtmlHasStructure = nativeImageFiles.length > 0 || (
                    hasListLikeText &&
                    !!richPastedHtml &&
                    !hasUntrustedInternalImages &&
                    !internalHtmlIsListlessPlainText(richPastedHtml)
                );

                // Update the anchor itself instead of nesting a new link inside
                // it. Do this before rich insertion, which may carry the URL as
                // copied HTML as well as plain text.
                const existingPasteLink = directLinkTarget && !pastedHtmlContainsImage &&
                    !isRangeInsideCodeBlock(pasteRange) ? getExistingLinkForPaste(pasteRange) : null;
                if (existingPasteLink) {
                    e.preventDefault();
                    if (currentLink === existingPasteLink) {
                        hideLinkPopover();
                    }
                    const historySelection = stateManager.saveRange(pasteRange);
                    stateManager.beginChangeAtSelection(historySelection);
                    existingPasteLink.setAttribute('href', directLinkTarget.href);
                    existingPasteLink.removeAttribute('data-mdw-preserved-href');
                    placeCollapsedCaretAfter(selection, existingPasteLink);
                    stateManager.commitStateAfterChange({ changeSelection: historySelection });
                    notifyChange();
                    return;
                }

                if (
                    hasListLikeText &&
                    !richHtmlHasStructure &&
                    selection &&
                    insertTextWithPasteBehavior(pastedText, { allowPlainTextFallback: false })
                ) {
                    e.preventDefault();
                    return;
                }

                if (
                    selection &&
                    richPastedHtml &&
                    !trustedInternalPayload &&
                    !(
                        hasListLikeText &&
                        !richHtmlHasStructure
                    )
                ) {
                    const copiedImage = extractSingleImageFromClipboardHtml(
                        richPastedHtml,
                        trustedInternalImages,
                        !!internalPastedHtml
                    );
                    if (copiedImage) {
                        e.preventDefault();
                        vscode.postMessage({
                            type: 'saveImageFromUri',
                            requestId: beginImageInsertionRequest(),
                            uri: copiedImage.src,
                            altText: copiedImage.altText,
                            source: trustedInternalPayload ? 'internal' : 'paste'
                        });
                        return;
                    }
                }

                if (
                    selection &&
                    richPastedHtml &&
                    !(
                        hasListLikeText &&
                        !richHtmlHasStructure
                    ) &&
                    tryInsertInternalHtmlFromClipboard(
                        richPastedHtml,
                        trustedInternalImages,
                        !!internalPastedHtml,
                        !!trustedInternalPayload,
                        nativeImageFiles
                    )
                ) {
                    e.preventDefault();
                    return;
                }

                if (
                    e.isTrusted === true &&
                    selection &&
                    !selection.isCollapsed &&
                    pastedAbsolutePath &&
                    !isRangeInsideCodeBlock(pasteRange) &&
                    beginPastedPathLinkRequest(
                        selection.getRangeAt(0),
                        selection,
                        pastedAbsolutePath
                    )
                ) {
                    e.preventDefault();
                    return;
                }

                if (selection && !selection.isCollapsed && directLinkTarget && !isRangeInsideCodeBlock(pasteRange)) {
                    e.preventDefault();

                    const range = selection.getRangeAt(0);
                    typingUndoGroup.break();
                    stateManager.saveState();
                    if (replaceListBoundarySelectionWithDirectLink(range, selection, directLinkTarget)) {
                        stateManager.commitStateAfterChange();
                        notifyChange();
                        return;
                    }

                    const selectedText = getLinkTextForPasteSelection(selection, directLinkTarget.text);

                    // リンク要素を作成
                    const link = createDirectPasteLink(directLinkTarget, selectedText);
                    if (!link) return;

                    // 選択範囲をリンクで置換
                    range.deleteContents();
                    range.insertNode(link);

                    // カーソルをリンクの後ろに移動
                    placeCollapsedCaretAfter(selection, link);

                    stateManager.commitStateAfterChange();
                    notifyChange();
                    return;
                }

                // URL/メールアドレスがペーストされた場合（選択なし）、自動的にリンクを作成
                if (selection && selection.rangeCount > 0 && selection.isCollapsed && directLinkTarget) {
                    const range = selection.getRangeAt(0);
                    const container = range.commonAncestorContainer;
                    const codeElement = domUtils.getParentElement(container, 'CODE');
                    if (!codeElement && !isRangeInsideCodeBlock(range)) {
                        e.preventDefault();

                        const link = createDirectPasteLink(directLinkTarget, directLinkTarget.text);
                        if (!link) return;

                        typingUndoGroup.break();
                        stateManager.saveState();
                        if (!insertLinkAtCollapsedListBoundary(range, selection, link)) {
                            range.deleteContents();
                            range.insertNode(link);
                        }

                        // カーソルをリンクの後ろに移動
                        setCaretAfterNode(selection, link);

                        stateManager.commitStateAfterChange();
                        notifyChange();
                        return;
                    }
                }

                if (
                    selection &&
                    pastedText &&
                    insertTextWithPasteBehavior(pastedText, { allowPlainTextFallback: false })
                ) {
                    e.preventDefault();
                    return;
                }

                for (let i = 0; i < items.length; i++) {
                    if (items[i].type.indexOf('image') !== -1) {
                        hasImageFile = true;
                        e.preventDefault();

                        const file = items[i].getAsFile();
                        const activeTrustedImage = !pastedHtml && !rawExternalPastedText
                            ? getActiveTrustedClipboardImage()
                            : null;
                        if (
                            activeTrustedImage &&
                            file &&
                            typeof decodeImageSignatureFromFile === 'function' &&
                            typeof imagesMatchSignature === 'function'
                        ) {
                            const pasteTargetRange = selection && selection.rangeCount
                                ? selection.getRangeAt(0).cloneRange()
                                : null;
                            const revisionAtPaste = localUpdateRevision;
                            void (async () => {
                                try {
                                    const pastedSignature = await decodeImageSignatureFromFile(file, window);
                                    if (
                                        !isUpdating &&
                                        pastedSignature &&
                                        localUpdateRevision === revisionAtPaste &&
                                        getActiveTrustedClipboardImage() === activeTrustedImage &&
                                        imagesMatchSignature(pastedSignature, activeTrustedImage.signature)
                                    ) {
                                        const liveSelection = window.getSelection();
                                        if (liveSelection && pasteTargetRange && isEditorRange(pasteTargetRange)) {
                                            liveSelection.removeAllRanges();
                                            liveSelection.addRange(pasteTargetRange);
                                        }
                                        if (tryInsertInternalHtmlFromClipboard(
                                            activeTrustedImage.html,
                                            activeTrustedImage.images,
                                            true,
                                            true
                                        )) {
                                            return;
                                        }
                                    }
                                } catch (_error) {
                                    // Fall back to importing the pasted image file normally.
                                }
                                saveImageFileToWorkspace(file, pasteTargetRange);
                            })();
                        } else {
                            saveImageFileToWorkspace(file);
                        }
                        break;
                    }
                }

                if (!hasImageFile) {
                    if (!pastedText) {
                        // Empty or entirely filtered HTML must not delete a
                        // selection through an empty-text/native paste fallback.
                        e.preventDefault();
                        return;
                    }
                    if (
                        typeof pastedText === 'string' &&
                        insertTextWithPasteBehavior(pastedText, { allowPlainTextFallback: true })
                    ) {
                        e.preventDefault();
                        return;
                    }
                    deferCaretPlacement(() => {
                        normalizeCheckboxListItems();
                        domUtils.ensureInlineCodeSpaces();
                        domUtils.cleanupGhostStyles();
                        tableManager.wrapTables();
                        applyImageRenderSizes();
                        notifyChange();
                    });
                }
            }
        });

        // Snapshot the selection before the native context menu takes focus.
        editor.addEventListener('contextmenu', (e) => {
            markdownCopyContextHtml = '';
            const image = e.target && e.target.closest ? e.target.closest('img') : null;
            if (!isUpdating && !editorLoadFailed && !e.target.closest('input, textarea, select, button, [data-exclude-from-markdown="true"]')) {
                const selection = window.getSelection();
                if (image && editor.contains(image) && selection) {
                    const range = document.createRange();
                    range.selectNode(image);
                    selection.removeAllRanges();
                    selection.addRange(range);
                    hideLinkPopover(true);
                    showImageResizeOverlay(image);
                }
                if (selection?.rangeCount) {
                    markdownCopyContextHtml = createMarkdownClipboardHtml(editor, selection.getRangeAt(0), footnoteManager);
                }
            }
            editor.dataset.vscodeContext = JSON.stringify({
                webviewSection: 'editor',
                manulDownHasMarkdownSelection: !!markdownCopyContextHtml
            });
        });

        // 複数行選択のコピー時は改行を正規化したtext/plainを優先して設定
        // A later copy/cut (including one in an input) cancels pending image
        // conversion, so it cannot overwrite the user's newer clipboard.
        document.addEventListener('copy', () => { clipboardCopySequence++; }, true);
        document.addEventListener('cut', () => { clipboardCopySequence++; }, true);
        const handleEditorCopy = (e) => {
            if (isUpdating || e.defaultPrevented) return;
            const targetElement = e.target && e.target.nodeType === Node.ELEMENT_NODE
                ? e.target
                : e.target?.parentElement;
            if (targetElement?.closest?.('input:not([type="checkbox"]), textarea, select')) {
                return;
            }
            const activeEl = document.activeElement;
            if (activeEl && !editor.contains(activeEl) && activeEl.matches?.('input, textarea, select')) {
                return;
            }
            const selection = window.getSelection();
            if (!selection || !selection.rangeCount || selection.isCollapsed || !e.clipboardData) return;
            const anchorRange = selection.getRangeAt(0);
            if (!editor.contains(anchorRange.commonAncestorContainer)) return;
            if (isRangeInsideExcludedClipboardContainer(anchorRange)) {
                return;
            }

            const payload = createClipboardPayloadFromSelection(selection);
            if (!payload) return;

            const fallbackText = normalizeClipboardPlainText(selection.toString());
            let plainText = normalizeClipboardPlainText(payload.text || '') || fallbackText;
            const hasImages = selectionContainsImage(selection);
            if (!hasImages && !clipboardPayloadHasStructure(selection, payload, plainText)) return;

            let imageSnapshot = null;
            if (hasImages) {
                const imageSnapshotOptions = {
                    document,
                    imageAltText: image => parseImageAltSizeSpec(image.getAttribute('alt') || '').altText,
                    serializePlainText: container => normalizeClipboardPlainText(fragmentToClipboardPlainText(container))
                };
                // Keep a single selected image (including inside a task list or
                // list item) as a standalone image copy rather than wrapping it
                // in enclosing block/list/checkbox ancestors.
                const directSnapshot = createImageClipboardSnapshot(payload.html, imageSnapshotOptions);
                const clipboardHtmlOptions = directSnapshot?.singleImage
                    ? { includeBlockAncestors: false, includeFootnoteDefinitions: false }
                    : undefined;
                payload.html = createMarkdownClipboardHtml(editor, anchorRange, footnoteManager, clipboardHtmlOptions) || payload.html;
                imageSnapshot = createImageClipboardSnapshot(payload.html, imageSnapshotOptions);
                if (imageSnapshot) plainText = imageSnapshot.singleImage ? '' : imageSnapshot.text;
            }

            e.preventDefault();
            // Leave a synchronous HTML/text fallback if PNG conversion or the
            // Webview clipboard permission fails. For a single image, omit
            // text/plain so paste targets never prefer alt text over the image.
            // Cut keeps its existing path.
            const effectiveFallbackText = imageSnapshot?.singleImage ? '' : fallbackText;
            writeClipboardPayload(e.clipboardData, payload, effectiveFallbackText, plainText);
            if (imageSnapshot) {
                startAsyncImageClipboardWrite(imageSnapshot, plainText);
            }
        };
        const startAsyncImageClipboardWrite = (imageSnapshot, plainText) => {
            if (!imageSnapshot) return;
            if (typeof document.hasFocus === 'function' && !document.hasFocus()) {
                try {
                    window.focus?.();
                } catch (_focusError) {
                    // Ignore focus failures in restricted webview contexts.
                }
                if (typeof focusEditorWithoutScroll === 'function') {
                    focusEditorWithoutScroll();
                }
            }
            const sequence = clipboardCopySequence;
            const isCurrent = () => sequence === clipboardCopySequence;
            void writeImageClipboard(imageSnapshot, {
                clipboard: navigator.clipboard,
                ClipboardItem: window.ClipboardItem,
                Blob: window.Blob,
                markHtml: html => `${INTERNAL_EDITOR_HTML_MARKER_START}${html}${INTERNAL_EDITOR_HTML_MARKER_END}`,
                isCurrent
            }).then(result => {
                if (!isCurrent()) return;
                if (imageSnapshot.singleImage) {
                    trustedClipboardPayload = null;
                    trustedClipboardImage = result.signature
                        ? {
                            html: result.html,
                            images: imageSnapshot.originalImages,
                            signature: result.signature,
                            createdAt: Date.now(),
                            sequence
                        }
                        : null;
                } else {
                    trustedClipboardImage = null;
                    trustedClipboardPayload = {
                        html: result.html,
                        plainText,
                        images: imageSnapshot.originalImages,
                        createdAt: Date.now()
                    };
                }
            }).catch(error => {
                if (!isCurrent()) return;
                console.error('[clipboard] Failed to copy image data:', error);
                vscode.postMessage({ type: 'imageCopyFailed' });
            });
        };
        const isRangeInsideExcludedClipboardContainer = (range) => {
            if (!range || !range.commonAncestorContainer) return false;
            const commonElement = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
                ? range.commonAncestorContainer
                : range.commonAncestorContainer.parentElement;
            return !!commonElement?.closest?.('input, textarea, select, button, [data-exclude-from-markdown="true"]');
        };
        // Inline code, lists and multiple lines/blocks need the editor's own
        // clipboard format so pasting keeps their structure and formatting.
        const clipboardPayloadHasStructure = (selection, payload, plainText) => (
            selectionContainsListStructure(selection) ||
            payload.hasInlineCode ||
            payload.hasCodeBlockToolbar ||
            /data-mdw-(?:callout|footnote-(?:ref|definition)|math|toc)=/.test(payload.html || '') ||
            plainText.includes('\n') ||
            (
                typeof payload.html === 'string' &&
                (
                    /<\/(?:p|div|blockquote|pre|h[1-6]|li|ul|ol|table)>\s*</i.test(payload.html) ||
                    /<(?:h[1-6]|blockquote|table)\b/i.test(payload.html)
                )
            )
        );
        editor.addEventListener('copy', handleEditorCopy);
        document.addEventListener('copy', handleEditorCopy, true);

        // カットを補助: 画像や、リスト・複数行・ブロックを含む選択はエディタ形式で
        // クリップボードへ書く（右クリックカット・範囲選択カット対応）
        editor.addEventListener('cut', (e) => {
            if (isUpdating || e.defaultPrevented) return;
            const cutTargetElement = e.target && e.target.nodeType === Node.ELEMENT_NODE
                ? e.target
                : e.target?.parentElement;
            if (cutTargetElement?.closest?.('input:not([type="checkbox"]), textarea, select')) return;
            const selection = window.getSelection();
            if (!selection || !selection.rangeCount || !e.clipboardData) return;
            const selectedRange = selection.getRangeAt(0);
            if (selectedRange.collapsed || !isEditorRange(selectedRange)) return;
            if (isRangeInsideExcludedClipboardContainer(selectedRange)) return;
            const cuttingEntireEditor = typeof isRangeCoveringEntireEditor === 'function' &&
                isRangeCoveringEntireEditor(selectedRange);
            if (!selectionContainsImage(selection)) {
                const structuredPayload = createClipboardPayloadFromSelection(selection);
                if (!structuredPayload) return;
                const structuredFallbackText = normalizeClipboardPlainText(selection.toString());
                const structuredPlainText = normalizeClipboardPlainText(structuredPayload.text || '') ||
                    structuredFallbackText;
                if (!clipboardPayloadHasStructure(selection, structuredPayload, structuredPlainText)) return;

                e.preventDefault();
                writeClipboardPayload(e.clipboardData, structuredPayload, structuredFallbackText, structuredPlainText);
                stateManager.saveState();
                typingUndoGroup.break();
                if (cuttingEntireEditor) {
                    clearEditorContentAndPlaceCaret(selection);
                    hideImageResizeOverlay();
                    notifyChangeImmediate();
                    return;
                }
                if (typeof handleFrontMatterRangeDelete === 'function' &&
                    handleFrontMatterRangeDelete(selection, selectedRange, { saveState: false })) {
                    hideImageResizeOverlay();
                    return;
                }
                // Delete the way a native cut would, so list items and blocks
                // around the selection merge as they do for Backspace.
                const cutRangeDeleteListContext = captureRangeDeleteListContext(selectedRange);
                const fallbackRange = selectedRange.cloneRange();
                const beforeDeleteHtml = editor.innerHTML;
                pendingRangeDeleteListContext = null;
                pendingForwardMergeListItem = null;
                try {
                    document.execCommand('delete', false, null);
                } catch (_error) {
                    // A Webview cut can already be inside an editing command.
                }
                pendingRangeDeleteListContext = null;
                pendingForwardMergeListItem = null;
                // Native delete can fail (or report success without changing
                // the DOM) during cut. The default cut is already cancelled,
                // so remove the saved range ourselves only if nothing changed.
                if (editor.innerHTML === beforeDeleteHtml &&
                    !fallbackRange.collapsed && isEditorRange(fallbackRange)) {
                    fallbackRange.deleteContents();
                    fallbackRange.collapse(true);
                    selection.removeAllRanges();
                    selection.addRange(fallbackRange);
                    stateManager.saveStateDebounced();
                }
                let didPruneCutList = false;
                if (cutRangeDeleteListContext) {
                    const didPrune = pruneEmptyListItemsAfterRangeDelete(
                        cutRangeDeleteListContext.selectedListItems,
                        cutRangeDeleteListContext.directSelectedListItems
                    );
                    const restoredAnchorLine = restoreEmptyLineAtRangeDeleteAnchor(
                        cutRangeDeleteListContext.rangeDeleteListAnchor,
                        cutRangeDeleteListContext.selectedListItems
                    );
                    if (didPrune || restoredAnchorLine) {
                        didPruneCutList = true;
                        normalizeListRenderingAfterStructureChange();
                    }
                }
                if (didPruneCutList) {
                    notifyChangeImmediate();
                } else {
                    notifyChange();
                }
                return;
            }

            const payload = createClipboardPayloadFromSelection(selection);
            if (!payload || !e.clipboardData) return;
            const selectedImageOnly = !!getSelectedImageNodeFromRange(selectedRange);
            const fallbackText = selectedImageOnly ? '' : selection.toString();
            let plainText = payload.text || selection.toString();
            const imageSnapshotOptions = {
                document,
                imageAltText: image => parseImageAltSizeSpec(image.getAttribute('alt') || '').altText,
                serializePlainText: container => normalizeClipboardPlainText(fragmentToClipboardPlainText(container))
            };
            const directSnapshot = createImageClipboardSnapshot(payload.html, imageSnapshotOptions);
            let imageSnapshot = null;
            if (directSnapshot) {
                const clipboardHtmlOptions = directSnapshot.singleImage
                    ? { includeBlockAncestors: false, includeFootnoteDefinitions: false }
                    : undefined;
                payload.html = createMarkdownClipboardHtml(editor, selectedRange, footnoteManager, clipboardHtmlOptions) || payload.html;
                imageSnapshot = createImageClipboardSnapshot(payload.html, imageSnapshotOptions);
                if (imageSnapshot) plainText = imageSnapshot.singleImage ? '' : imageSnapshot.text;
            }

            e.preventDefault();
            const effectiveFallbackText = imageSnapshot?.singleImage ? '' : fallbackText;
            writeClipboardPayload(e.clipboardData, payload, effectiveFallbackText, plainText);
            if (imageSnapshot) {
                startAsyncImageClipboardWrite(imageSnapshot, plainText);
            }

            const range = selectedRange;
            stateManager.saveState();
            typingUndoGroup.break();
            if (cuttingEntireEditor) {
                clearEditorContentAndPlaceCaret(selection);
            } else if (typeof handleFrontMatterRangeDelete === 'function' &&
                handleFrontMatterRangeDelete(selection, range, { saveState: false })) {
                hideImageResizeOverlay();
                return;
            } else {
                range.deleteContents();
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
            }

            hideImageResizeOverlay();
            notifyChangeImmediate();
        });

        // キーボードイベント
        editor.addEventListener('keydown', (e) => {
            // A native delete following a new key belongs to this keystroke.
            suppressNextNativeCtrlKDelete = false;
            const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
            if (isMac && e.ctrlKey && (key === 'k' || key === 'y') &&
                (isUpdating || editorLoadFailed ||
                    e.target.closest?.('input:not([type="checkbox"]), textarea, select, button'))) return;
            const shouldRevealAfterSearchClose = !!searchCloseSelection && !isImeInteractionKeydown(e) && (
                ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key) ||
                (isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
                    ['a', 'b', 'e', 'f'].includes(key))
            );
            const shouldRevealAfterVerticalNavigation =
                !isImeInteractionKeydown(e) && (
                    ((e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
                        !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) ||
                    (isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
                        (key === 'p' || key === 'n'))
                );

            if (!shouldRevealAfterVerticalNavigation && !['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) {
                cursorManager.clearInlineMathVerticalState?.();
            }

            if (shouldRevealAfterVerticalNavigation) {
                const direction = e.key === 'ArrowUp' || key === 'p' ? 'up' : 'down';
                handleVerticalNavigation(() => handleKeydown(e), direction);
            } else {
                handleKeydown(e);
            }
            if (!isImeInteractionKeydown(e)) {
                footnoteManager.normalizeCaret();
                mathManager.normalizeCaret();
                if (typeof opaqueSourceManager !== 'undefined') {
                    opaqueSourceManager.normalizeCaret();
                }
            }
            codeBlockGapManager.reconcile(window.getSelection(), isComposing || compositionUpdateGate.composing);
            // selectionchange is queued by the browser; update before it can
            // paint a normal text caret at the checkbox boundary.
            syncCheckboxCaretIndicatorNow();

            // Run after every vertical-key branch, including early returns for HR,
            // list items, empty blocks, checkboxes, and code-block controls.
            if (shouldRevealAfterVerticalNavigation || shouldRevealAfterSearchClose) {
                revealCaretAfterKeyboardNavigation();
            }
        });

        // Reset the preferred column before math's mousedown handler can stop propagation.
        editor.addEventListener('pointerdown', () => cursorManager.clearInlineMathVerticalState?.(), true);

        // mousedownイベント - 箇条書きでのカーソル位置を修正（clickより先に実行）
        editor.addEventListener('mousedown', (e) => {
            if (isUpdating) return;
            cursorManager.clearInlineMathVerticalState?.();
            if (cursorManager && typeof cursorManager.clearInlineCodeBoundaryState === 'function') {
                cursorManager.clearInlineCodeBoundaryState();
            }
            pendingListMouseAdjustment = null;
            pendingInlineCodeSideClick = null;
            pendingMouseDriftCorrection = null;
            manualPointerSelection = null;

            // 左クリックのみ処理
            if (e.button !== 0) return;
            lastPointerCaretIntentTs = Date.now();
            lastCaretIntentSource = 'pointer';
            caretScrollForcePending = false;
            const pointerTarget = e.target;
            // Recorded before table handling so cell clicks are corrected too.
            if (!e.shiftKey && e.detail <= 1) {
                pendingInlineCodeSideClick = { startX: e.clientX, startY: e.clientY, moved: false };
            }

            if (tableManager.handleMouseDown(e)) {
                return;
            }

            // クリック位置を取得
            const x = e.clientX;
            const y = e.clientY;

            // クリック位置の要素を取得
            const elementAtPoint = document.elementFromPoint(x, y);
            const eventTargetElement = pointerTarget && pointerTarget.nodeType === Node.ELEMENT_NODE
                ? pointerTarget
                : (pointerTarget && pointerTarget.parentElement ? pointerTarget.parentElement : null);
            const clickedElement = (
                (!elementAtPoint || !editor.contains(elementAtPoint) || elementAtPoint === editor) &&
                eventTargetElement &&
                editor.contains(eventTargetElement)
            )
                ? eventTargetElement
                : elementAtPoint;
            if (!clickedElement || !editor.contains(clickedElement)) return;

            if (!e.shiftKey && pointerTarget === editor && typeof findLeadingFrontMatterBlock === 'function') {
                const leadingFrontMatter = findLeadingFrontMatterBlock(editor);
                if (leadingFrontMatter) {
                    const fmRect = leadingFrontMatter.getBoundingClientRect();
                    if (fmRect && fmRect.height > 0 && y < fmRect.top) {
                        e.preventDefault();
                        if (document.activeElement !== editor) {
                            try {
                                editor.focus({ preventScroll: true });
                            } catch (_focusError) {
                                editor.focus();
                            }
                        }
                        placeCaretAtFrontMatterStart(editor, leadingFrontMatter, window.getSelection(), {
                            selectOpaqueBlock: (el) => opaqueSourceManager.selectBlock(el)
                        });
                        return;
                    }
                }
            }

            if (!e.shiftKey) {
                const imageHorizontalRange = getImageCaretRangeFromHorizontalClick(x, y, clickedElement);
                if (imageHorizontalRange) {
                    e.preventDefault();
                    if (document.activeElement !== editor) {
                        try {
                            editor.focus({ preventScroll: true });
                        } catch (focusError) {
                            editor.focus();
                        }
                    }
                    const selection = window.getSelection();
                    if (!selection) return;
                    selection.removeAllRanges();
                    selection.addRange(imageHorizontalRange);
                    syncImageCaretEdgeIndicatorsNow(selection);
                    return;
                }
            }

            const pointRange = getCaretRangeFromPoint(x, y);
            const isEditorGapClick = clickedElement === editor;

            // Open boundary input lines above the leading code block or below
            // a code/preview block, even when its language label is selected.
            // Handle bottom PRE padding before snapping whitespace clicks to text.
            if (!e.shiftKey && !isEditorRootTextRange(pointRange) &&
                (isEditorGapClick || clickedElement.tagName === 'PRE')) {
                const codeBlockAboveClick = isEditorGapClick ? getCodeBlockForAboveGapClick(y) : null;
                const codeBlock = codeBlockAboveClick || getCodeBlockForBelowGapClick(y);
                const direction = codeBlockAboveClick ? 'up' : 'down';
                if (codeBlock && (isEditorGapClick || clickedElement === codeBlock)) {
                    const selection = window.getSelection();
                    if (!selection) return;
                    focusEditorWithoutScroll();
                    if (codeBlockGapManager.moveToGap(codeBlock, direction, selection, true) ||
                        (direction === 'down' && exitEmptyCodeBlockDownFromPre(codeBlock, selection, true, true))) {
                        e.preventDefault();
                        if (selection.rangeCount > 0) {
                            beginManualPointerSelection(e, selection.getRangeAt(0));
                        }
                        syncImageCaretEdgeIndicatorsNow(selection);
                        return;
                    }
                }
            }

            if (!e.shiftKey && isEditorGapClick) {
                const looseLeftSideRange = getLooseLeftSideTextClickRange(x, y, clickedElement, pointRange);
                if (looseLeftSideRange) {
                    e.preventDefault();
                    focusEditorWithoutScroll();
                    const selection = window.getSelection();
                    if (!selection) return;
                    selection.removeAllRanges();
                    selection.addRange(looseLeftSideRange);
                    beginManualPointerSelection(e, looseLeftSideRange);
                    return;
                }

                const looseRightSideRange = getLooseRightSideTextClickRange(x, y, clickedElement, pointRange);
                if (looseRightSideRange) {
                    e.preventDefault();
                    focusEditorWithoutScroll();
                    const selection = window.getSelection();
                    if (!selection) return;
                    selection.removeAllRanges();
                    selection.addRange(looseRightSideRange);
                    beginManualPointerSelection(e, looseRightSideRange);
                    return;
                }
            }

            const stabilizedGapRange = isEditorGapClick
                ? getStableGapClickRange(x, y, clickedElement, pointRange)
                : null;
            if (stabilizedGapRange) {
                e.preventDefault();
                focusEditorWithoutScroll();
                const selection = window.getSelection();
                if (!selection) return;
                selection.removeAllRanges();
                selection.addRange(stabilizedGapRange);
                beginManualPointerSelection(e, stabilizedGapRange);
                return;
            }

            if (clickedElement === editor) {
                pendingMouseDriftCorrection = {
                    startX: x,
                    startY: y,
                    moved: false,
                    clickedElement
                };
            }

            // 水平線がクリックされた場合、水平線全体を選択
            if (clickedElement.tagName === 'HR') {
                e.preventDefault();
                focusEditorWithoutScroll();
                const hr = clickedElement;
                const selection = window.getSelection();
                const newRange = document.createRange();
                newRange.selectNode(hr);
                selection.removeAllRanges();
                selection.addRange(newRange);
                return;
            }

            // リストアイテム内かチェック
            const listItem = domUtils.getParentElement(clickedElement, 'LI');
            if (!listItem) return;

            // チェックボックス左側（マーカー領域）クリックは、
            // clickedElementがLI以外でもテキスト先頭にカーソルを配置する
            const checkboxAtStart = listItem.querySelector(':scope > input[type="checkbox"]');
            const clickedCheckbox = clickedElement && clickedElement.closest
                ? clickedElement.closest('input[type="checkbox"]')
                : null;
            if (!e.shiftKey &&
                checkboxAtStart &&
                checkboxAtStart.parentElement === listItem &&
                !(clickedCheckbox && clickedCheckbox === checkboxAtStart)) {
                const firstTextAfterCheckbox = getFirstDirectTextNodeAfterCheckbox(listItem);
                let markerThreshold = null;
                if (firstTextAfterCheckbox) {
                    const firstTextRange = document.createRange();
                    firstTextRange.selectNodeContents(firstTextAfterCheckbox);
                    const firstTextRect = firstTextRange.getBoundingClientRect();
                    if (firstTextRect && Number.isFinite(firstTextRect.left)) {
                        markerThreshold = firstTextRect.left - 2;
                    }
                }
                if (!Number.isFinite(markerThreshold)) {
                    const checkboxRect = checkboxAtStart.getBoundingClientRect
                        ? checkboxAtStart.getBoundingClientRect()
                        : null;
                    markerThreshold = checkboxRect && Number.isFinite(checkboxRect.right)
                        ? checkboxRect.right + 4
                        : null;
                }

                if (Number.isFinite(markerThreshold) && x < markerThreshold) {
                    let targetTextNode = firstTextAfterCheckbox;
                    if (!targetTextNode) {
                        const anchorNode = document.createTextNode('');
                        const firstSublist = Array.from(listItem.children).find(
                            child => child.tagName === 'UL' || child.tagName === 'OL'
                        );
                        if (firstSublist) {
                            listItem.insertBefore(anchorNode, firstSublist);
                        } else {
                            const nextNode = checkboxAtStart.nextSibling;
                            if (nextNode) {
                                listItem.insertBefore(anchorNode, nextNode);
                            } else {
                                listItem.appendChild(anchorNode);
                            }
                        }
                        targetTextNode = anchorNode;
                    }

                    const selection = window.getSelection();
                    if (!selection) return;
                    const newRange = document.createRange();
                    newRange.setStart(targetTextNode, getCheckboxTextMinOffset(listItem));
                    newRange.collapse(true);
                    e.preventDefault();
                    focusEditorWithoutScroll();
                    selection.removeAllRanges();
                    selection.addRange(newRange);
                    beginManualPointerSelection(e, newRange);
                    return;
                }
            }

            // テキスト要素自体をクリックした場合はブラウザ標準の配置を優先
            if (clickedElement !== listItem) return;

            // caretRangeFromPoint 互換APIでカーソル位置を取得
            const range = pointRange || getCaretRangeFromPoint(x, y);
            if (!range) return;

            const container = range.startContainer;

            // リストアイテムのテキスト部分（ネストされたリストを除く）のテキストノードを取得
            const textNodes = [];
            const walker = document.createTreeWalker(
                listItem,
                NodeFilter.SHOW_TEXT,
                {
                    acceptNode: function (node) {
                        // このテキストノードがネストされたリスト内にあるかチェック
                        let parent = node.parentElement;
                        while (parent && parent !== listItem) {
                            if (parent.tagName === 'UL' || parent.tagName === 'OL') {
                                return NodeFilter.FILTER_REJECT;
                            }
                            parent = parent.parentElement;
                        }
                        return node.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
                    }
                },
                false
            );

            let textNode;
            while (textNode = walker.nextNode()) {
                textNodes.push(textNode);
            }

            if (textNodes.length === 0) return;

            let newRange = null;
            let shouldApplyImmediately = false;

            // 行間クリック等で先頭へ強制ジャンプしないよう、左側マーカー/右側余白のみ補正する
            if (container.nodeType !== Node.TEXT_NODE || !textNodes.includes(container)) {
                const firstTextNode = textNodes[0];
                const firstTextRange = document.createRange();
                firstTextRange.selectNodeContents(firstTextNode);
                const firstTextRect = firstTextRange.getBoundingClientRect();
                const markerThreshold = firstTextRect.left - 2;

                if (x < markerThreshold) {
                    newRange = document.createRange();
                    newRange.setStart(firstTextNode, 0);
                    newRange.collapse(true);
                } else {
                    const nearestTextMatch = getNearestTextRectForBlockClickByY(listItem, y, x);
                    const nearestTextRect = nearestTextMatch && nearestTextMatch.rect ? nearestTextMatch.rect : null;
                    const rightSideTolerancePx = 1.5;
                    if (
                        nearestTextRect &&
                        Number.isFinite(nearestTextRect.right) &&
                        x >= nearestTextRect.right - rightSideTolerancePx
                    ) {
                        const rightSideRange = createRightSideLineEndRangeFromTextMatch(listItem, nearestTextMatch);
                        if (rightSideRange) {
                            newRange = rightSideRange;
                        } else {
                            const lastTextNode = textNodes[textNodes.length - 1];
                            newRange = document.createRange();
                            newRange.setStart(lastTextNode, lastTextNode.textContent.length);
                            newRange.collapse(true);
                        }
                        shouldApplyImmediately = !e.shiftKey;
                    }
                }
            } else {
                // テキストノード内をクリックした場合、クリック位置がテキストの範囲内かチェック
                const textRange = document.createRange();
                textRange.selectNodeContents(container);
                const textRect = textRange.getBoundingClientRect();

                // クリック位置がテキストの右側（範囲外）の場合、テキストの末尾に移動
                if (x > textRect.right) {
                    // 最後のテキストノードの末尾にカーソルを設定
                    const lastTextNode = textNodes[textNodes.length - 1];
                    newRange = document.createRange();
                    newRange.setStart(lastTextNode, lastTextNode.textContent.length);
                    newRange.collapse(true);
                    // mouseupまで待つと一瞬左端に出るため、右側余白クリックは即時適用する
                    shouldApplyImmediately = !e.shiftKey;
                }
            }

            // 右側余白クリックは即時適用し、左端→右端の一瞬のジャンプを防ぐ
            if (newRange) {
                if (shouldApplyImmediately) {
                    e.preventDefault();
                    focusEditorWithoutScroll();
                    const selection = window.getSelection();
                    if (!selection) return;
                    selection.removeAllRanges();
                    selection.addRange(newRange.cloneRange());
                    beginManualPointerSelection(e, newRange);
                    return;
                }

                // クリック候補を保持し、ドラッグしていない mouseup 時にのみ適用
                pendingListMouseAdjustment = {
                    listItem,
                    startX: x,
                    startY: y,
                    moved: false,
                    range: newRange.cloneRange()
                };
            }
        });

        document.addEventListener('mousemove', (e) => {
            if (pendingListMouseAdjustment) {
                if (Math.abs(e.clientX - pendingListMouseAdjustment.startX) > 3 ||
                    Math.abs(e.clientY - pendingListMouseAdjustment.startY) > 3) {
                    pendingListMouseAdjustment.moved = true;
                }
            }
            if (pendingInlineCodeSideClick) {
                if (Math.abs(e.clientX - pendingInlineCodeSideClick.startX) > 3 ||
                    Math.abs(e.clientY - pendingInlineCodeSideClick.startY) > 3) {
                    pendingInlineCodeSideClick.moved = true;
                }
            }
            if (pendingMouseDriftCorrection) {
                if (Math.abs(e.clientX - pendingMouseDriftCorrection.startX) > 3 ||
                    Math.abs(e.clientY - pendingMouseDriftCorrection.startY) > 3) {
                    pendingMouseDriftCorrection.moved = true;
                }
            }
            if (manualPointerSelection) {
                if ((e.buttons & 1) !== 1) {
                    manualPointerSelection = null;
                } else {
                    // A drag promoted from a table began with a native
                    // mousedown. Keep its default mousemove from replacing
                    // the manual cross-table selection after this handler.
                    e.preventDefault();
                    updateManualPointerSelection(e.clientX, e.clientY);
                }
            }
        });

        document.addEventListener('mouseup', (e) => {
            if (e.button === 0) {
                manualPointerSelection = null;
            }
            const pendingList = pendingListMouseAdjustment;
            pendingListMouseAdjustment = null;
            if (pendingList) {
                if (e.button === 0 && !pendingList.moved &&
                    pendingList.listItem && pendingList.listItem.isConnected && pendingList.range) {
                    const selection = window.getSelection();
                    if (selection && (!selection.rangeCount || selection.isCollapsed)) {
                        let canApply = true;
                        if (selection.rangeCount) {
                            const currentRange = selection.getRangeAt(0);
                            const currentListItem = domUtils.getParentElement(currentRange.startContainer, 'LI');
                            canApply = currentListItem === pendingList.listItem;
                        }
                        if (canApply) {
                            selection.removeAllRanges();
                            selection.addRange(pendingList.range.cloneRange());
                        }
                    }
                }
            }

            const pendingInlineCodeSide = pendingInlineCodeSideClick;
            pendingInlineCodeSideClick = null;
            if (pendingInlineCodeSide && e.button === 0 && !pendingInlineCodeSide.moved) {
                placeCaretAtInlineCodeAfterClick(pendingInlineCodeSide.startX, pendingInlineCodeSide.startY);
            }

            const pendingDrift = pendingMouseDriftCorrection;
            pendingMouseDriftCorrection = null;
            if (!pendingDrift) return;
            if (e.button !== 0 || pendingDrift.moved) return;
            if (pendingDrift.clickedElement !== editor) return;

            const selection = window.getSelection();
            if (!selection || !selection.rangeCount || !selection.isCollapsed) return;
            const currentRange = selection.getRangeAt(0);
            if (!editor.contains(currentRange.startContainer)) return;

            const currentRect = (cursorManager && typeof cursorManager._getCaretRect === 'function')
                ? cursorManager._getCaretRect(currentRange)
                : (currentRange.getClientRects && currentRange.getClientRects().length ? currentRange.getClientRects()[0] : null);
            const currentCenterY = currentRect ? (currentRect.top + currentRect.bottom) / 2 : null;
            if (currentCenterY === null) return;
            const driftTooLarge = Math.abs(currentCenterY - pendingDrift.startY) > 120;
            if (!driftTooLarge) return;

            const pointRange = getCaretRangeFromPoint(pendingDrift.startX, pendingDrift.startY);
            const stableRange =
                getStableGapClickRange(pendingDrift.startX, pendingDrift.startY, pendingDrift.clickedElement, pointRange) ||
                getNearestBlockBoundaryRangeByY(pendingDrift.startY);
            if (!stableRange) return;

            selection.removeAllRanges();
            selection.addRange(stableRange);
        });

        const suppressWorkbenchFileDrop = (e) => {
            if (isUpdating) return;
            if (!shouldInterceptExternalDrop(e.dataTransfer)) return;

            e.preventDefault();
            e.stopPropagation();
        };

        // WebView外側にドロップとして解釈されるとVSCodeが別タブで開くため抑止
        document.addEventListener('dragenter', suppressWorkbenchFileDrop);
        document.addEventListener('dragover', suppressWorkbenchFileDrop);
        document.addEventListener('drop', suppressWorkbenchFileDrop);

        editor.addEventListener('dragover', (e) => {
            if (isUpdating) return;
            if (!shouldInterceptExternalDrop(e.dataTransfer)) return;

            e.preventDefault();
            if (e.dataTransfer) {
                e.dataTransfer.dropEffect = 'copy';
            }
        });

        // ドラッグ&ドロップ画像の貼り付け
        editor.addEventListener('drop', (e) => {
            if (isUpdating) return;

            const imageFile = extractImageFileFromDataTransfer(e.dataTransfer);
            const imageUri = imageFile ? null : extractImageUriFromDataTransfer(e.dataTransfer);
            e.preventDefault();
            e.stopPropagation();
            if (!imageFile && (!imageUri || !isImportableImageUri(imageUri))) return;

            editor.focus();

            const leadingFrontMatter = typeof findLeadingFrontMatterBlock === 'function'
                ? findLeadingFrontMatterBlock(editor)
                : null;
            if (leadingFrontMatter) {
                const fmRect = leadingFrontMatter.getBoundingClientRect();
                if (fmRect && fmRect.height > 0 && e.clientY < fmRect.top) {
                    return;
                }
            }

            const moved = moveCaretToClientPoint(e.clientX, e.clientY);
            if (!moved) {
                ensureSelectionAtEditorEnd();
            }
            if (leadingFrontMatter) {
                const dropSel = window.getSelection();
                const dropRange = dropSel && dropSel.rangeCount ? dropSel.getRangeAt(0) : null;
                if (isRangeBeforeLeadingFrontMatter(editor, leadingFrontMatter, dropRange)) {
                    placeCaretAtFrontMatterStart(editor, leadingFrontMatter, dropSel, {
                        selectOpaqueBlock: (el) => opaqueSourceManager.selectBlock(el)
                    });
                    return;
                }
            }

            if (imageFile) {
                saveImageFileToWorkspace(imageFile);
                return;
            }

            vscode.postMessage({
                type: 'saveImageFromUri',
                requestId: beginImageInsertionRequest(),
                uri: imageUri,
                source: 'drop'
            });
        });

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
                (input && activeCompositionElement === input)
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
                isComposing ||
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
                const requestId = `workspace-link-suggest-${Date.now()}-${++workspaceLinkSuggestionRequestSeq}`;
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

        receiveWorkspaceLinkSuggestions = (message) => {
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

        refreshLinkOpenState = () => {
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
            linkCreationRevision = localUpdateRevision;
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

        openInlineLinkPopover = (range, existingLink = null) => {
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
                linkCreationRevision === localUpdateRevision &&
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

        shouldApplyInlineLinkResponse = (requestId) => {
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

        finishInlineLinkRequest = (requestId, succeeded, resolvedHref = '') => {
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

        dismissLinkPopoverForHistoryRestore = () => hideLinkPopover(true);

        performAuxiliaryHistoryCommand = (direction) => {
            if (performLinkInputHistory(direction)) {
                return true;
            }

            const activeElement = document.activeElement;
            if (!activeElement) return false;
            if (searchManager.shouldPreferEditorHistory(activeElement)) {
                return false;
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

            execEditorCommand(direction === 'redo' ? 'redo' : 'undo');
            return true;
        };

        // Sync snapshots call this in commit-only mode. If it changes the DOM,
        // createSyncSnapshot advances the revision exactly once and serializes it
        // directly instead of scheduling a redundant trailing update.
        commitPendingTransientEditorUi = () => saveLinkUrlIfChanged({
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
                target = headings.find(heading =>
                    !heading.closest?.('[data-mdw-toc="true"], [data-mdw-opaque-source], [data-exclude-from-markdown="true"]') &&
                    (heading.getAttribute?.('data-mdw-heading-id') || heading.id) === anchorId
                ) || null;
                if (!target) {
                    const candidate = document.getElementById(anchorId);
                    if (candidate && candidate !== editor && editor.contains(candidate)) {
                        target = candidate;
                    }
                }
            }
            if (target && editor.contains(target)) {
                target.scrollIntoView({ block: 'start' });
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
            if (isUpdating || editorLoadFailed || isComposing || activeCompositionElement ||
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

        requestOpenLinkAtCursor = openLinkAtCursor;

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

        function syncImageResizeOverlayPosition() {
            if (!imageResizeOverlay) return;
            if (!activeResizeImage || !activeResizeImage.isConnected || !editor.contains(activeResizeImage)) {
                imageResizeOverlay.style.display = 'none';
                clearImageResizeActiveClass(activeResizeImage);
                activeResizeImage = null;
                return;
            }
            const rect = activeResizeImage.getBoundingClientRect();
            imageResizeOverlay.style.display = 'block';
            imageResizeOverlay.style.top = `${rect.top + window.scrollY}px`;
            imageResizeOverlay.style.left = `${rect.left + window.scrollX}px`;
            imageResizeOverlay.style.width = `${rect.width}px`;
            imageResizeOverlay.style.height = `${rect.height}px`;
        }

        function deleteActiveResizeImage() {
            const image = activeResizeImage;
            if (!image || !image.isConnected || !editor.contains(image)) {
                hideImageResizeOverlay();
                return false;
            }

            let target = image;
            const parentLink = image.parentElement;
            if (parentLink && parentLink.tagName === 'A' && parentLink.childNodes.length === 1) {
                target = parentLink;
            }

            const parentNode = target.parentNode;
            if (!parentNode) {
                hideImageResizeOverlay();
                return false;
            }

            const nextSibling = target.nextSibling;
            const prevSibling = target.previousSibling;

            target.remove();
            hideImageResizeOverlay();
            editor.focus();
            placeCaretAfterImageRemoval(parentNode, nextSibling, prevSibling);
            scheduleEditorOverflowStateUpdate();
            return true;
        }

        function ensureImageResizeOverlay() {
            if (imageResizeOverlay) return imageResizeOverlay;

            const overlay = document.createElement('div');
            overlay.className = 'image-resize-overlay';
            overlay.setAttribute('data-exclude-from-markdown', 'true');
            ['nw', 'ne', 'sw', 'se'].forEach((corner) => {
                const handle = document.createElement('div');
                handle.className = `image-resize-handle ${corner}`;
                handle.setAttribute('data-corner', corner);
                overlay.appendChild(handle);
            });

            overlay.addEventListener('mousedown', (e) => {
                const handle = e.target && e.target.closest ? e.target.closest('.image-resize-handle') : null;
                if (!handle || !activeResizeImage) return;
                e.preventDefault();
                e.stopPropagation();

                const rect = activeResizeImage.getBoundingClientRect();
                const startWidth = rect.width;
                const startHeight = rect.height;
                const naturalWidth = activeResizeImage.naturalWidth || startWidth;
                const naturalHeight = activeResizeImage.naturalHeight || startHeight;
                const aspectRatio = (naturalWidth > 0 && naturalHeight > 0)
                    ? naturalWidth / naturalHeight
                    : (startWidth > 0 && startHeight > 0 ? startWidth / startHeight : 1);
                const corner = handle.getAttribute('data-corner') || 'se';

                imageResizeState = {
                    corner,
                    startX: e.clientX,
                    startY: e.clientY,
                    startWidth,
                    aspectRatio,
                    changed: false
                };
                document.body.classList.add('image-resizing');

                const onMouseMove = (moveEvent) => {
                    if (!imageResizeState || !activeResizeImage) return;
                    moveEvent.preventDefault();

                    const dx = moveEvent.clientX - imageResizeState.startX;
                    const dy = moveEvent.clientY - imageResizeState.startY;
                    const signX = imageResizeState.corner.includes('w') ? -1 : 1;
                    const signY = imageResizeState.corner.includes('n') ? -1 : 1;
                    const deltaX = dx * signX;
                    const deltaY = dy * signY;

                    const widthFromX = imageResizeState.startWidth + deltaX;
                    const widthFromY = imageResizeState.startWidth + (deltaY * imageResizeState.aspectRatio);
                    let targetWidth = Math.abs(deltaX) >= Math.abs(deltaY * imageResizeState.aspectRatio)
                        ? widthFromX
                        : widthFromY;

                    const minWidth = 40;
                    const maxWidth = Math.max(minWidth, getImageRenderMaxWidth());
                    targetWidth = Math.max(minWidth, Math.min(targetWidth, maxWidth));
                    const targetHeight = targetWidth / imageResizeState.aspectRatio;

                    if (!imageResizeState.changed) {
                        typingUndoGroup.break();
                        stateManager.saveState();
                    }
                    setImageRenderSize(activeResizeImage, targetWidth, targetHeight);
                    imageResizeState.changed = true;
                    syncImageResizeOverlayPosition();
                };

                const onMouseUp = (endEvent) => {
                    document.removeEventListener('mousemove', onMouseMove);
                    document.removeEventListener('mouseup', onMouseUp);
                    document.documentElement.removeEventListener('mouseleave', onMouseUp);
                    window.removeEventListener('blur', onMouseUp);
                    document.body.classList.remove('image-resizing');

                    const cancelled = endEvent === 'cancel';
                    const resized = !cancelled && !!(imageResizeState && imageResizeState.changed && activeResizeImage);
                    const wasChanged = !!(imageResizeState && imageResizeState.changed);
                    const targetImage = activeResizeImage;
                    imageResizeState = null;

                    if (cancelled && wasChanged && targetImage) {
                        applyImageRenderSizeFromAlt(targetImage);
                        stateManager.pendingChangeSelection = null;
                    } else if (resized && targetImage) {
                        if (syncImageAltSizeFromRenderedSize(targetImage)) {
                            stateManager.commitStateAfterChange();
                            notifyChange();
                        }
                    }
                    syncImageResizeOverlayPosition();
                };
                imageResizeState.cancel = () => onMouseUp('cancel');

                document.addEventListener('mousemove', onMouseMove);
                document.addEventListener('mouseup', onMouseUp);
                document.documentElement.addEventListener('mouseleave', onMouseUp);
                window.addEventListener('blur', onMouseUp);
            });

            document.body.appendChild(overlay);
            imageResizeOverlay = overlay;
            return overlay;
        }

        function showImageResizeOverlay(image, options = {}) {
            if (!image || image.tagName !== 'IMG' || !editor.contains(image)) return;
            const { preserveSelection = false } = options;
            ensureImageResizeOverlay();
            if (activeResizeImage !== image) {
                clearImageResizeActiveClass(activeResizeImage);
            }
            activeResizeImage = image;
            image.classList.add(IMAGE_RESIZE_ACTIVE_CLASS);
            focusEditorWithoutScroll();
            if (!preserveSelection) {
                selectImageNode(image);
            }
            syncImageResizeOverlayPosition();
        }

        function shouldKeepImageResizeOverlayForSelection(image) {
            if (!image || image.tagName !== 'IMG' || !image.isConnected || !editor.contains(image)) {
                return false;
            }
            const selection = window.getSelection();
            if (!selection || !selection.rangeCount) {
                return false;
            }
            const range = selection.getRangeAt(0);
            if (!editor.contains(range.commonAncestorContainer)) {
                return false;
            }

            if (!range.collapsed) {
                const selectedImage = getSelectedImageNodeFromRange(range) ||
                    ((cursorManager && typeof cursorManager._getSelectedImageNode === 'function')
                        ? cursorManager._getSelectedImageNode(range)
                        : null);
                return selectedImage === image;
            }
            return false;
        }

        window.addEventListener('resize', () => {
            syncImageResizeOverlayPosition();
            repositionLinkPopoverWithinViewport();
            repositionSlashCommandMenu();
            scheduleEditorOverflowStateUpdate();
        });
        editor.addEventListener('scroll', repositionLinkPopoverWithinViewport);

        const IMAGE_KEYBOARD_RESIZE_STEP_PX = 16;
        const IMAGE_KEYBOARD_RESIZE_MIN_WIDTH_PX = 40;

        function getSelectedImageForKeyboardResize() {
            const selection = window.getSelection();
            if (!selection || !selection.rangeCount) {
                return null;
            }

            const range = selection.getRangeAt(0);
            if (
                range.collapsed &&
                range.startContainer &&
                range.startContainer.nodeType === Node.ELEMENT_NODE &&
                range.startContainer.tagName === 'IMG' &&
                editor.contains(range.startContainer)
            ) {
                return range.startContainer;
            }

            const selectedImage = getSelectedImageNodeFromRange(range) ||
                ((cursorManager && typeof cursorManager._getSelectedImageNode === 'function')
                    ? cursorManager._getSelectedImageNode(range)
                    : null);
            if (!selectedImage || selectedImage.tagName !== 'IMG' || !editor.contains(selectedImage)) {
                return null;
            }
            return selectedImage;
        }

        function resizeImageByKeyboardStep(image, direction, beforeApply = null) {
            if (!image || image.tagName !== 'IMG' || !editor.contains(image)) {
                return false;
            }
            if (!Number.isFinite(direction) || direction === 0) {
                return false;
            }

            const rect = image.getBoundingClientRect ? image.getBoundingClientRect() : null;
            let currentWidth = rect && Number.isFinite(rect.width) ? rect.width : 0;
            if (!(currentWidth > 0)) {
                const widthAttr = Number.parseFloat(image.getAttribute('width') || '');
                if (Number.isFinite(widthAttr) && widthAttr > 0) {
                    currentWidth = widthAttr;
                }
            }
            if (!(currentWidth > 0) && image.naturalWidth > 0) {
                currentWidth = Math.min(image.naturalWidth, getImageRenderMaxWidth());
            }
            if (!(currentWidth > 0)) {
                return false;
            }

            let aspectRatio = 0;
            if (image.naturalWidth > 0 && image.naturalHeight > 0) {
                aspectRatio = image.naturalWidth / image.naturalHeight;
            }
            if (!(aspectRatio > 0) && rect && Number.isFinite(rect.height) && rect.height > 0) {
                aspectRatio = currentWidth / rect.height;
            }
            if (!(aspectRatio > 0)) {
                aspectRatio = 1;
            }

            const minWidth = IMAGE_KEYBOARD_RESIZE_MIN_WIDTH_PX;
            const maxWidth = Math.max(minWidth, getImageRenderMaxWidth());
            const rawWidth = currentWidth + (IMAGE_KEYBOARD_RESIZE_STEP_PX * direction);
            const targetWidth = Math.max(minWidth, Math.min(rawWidth, maxWidth));
            const roundedTargetWidth = Math.round(targetWidth);
            const roundedCurrentWidth = Math.round(currentWidth);
            if (roundedTargetWidth === roundedCurrentWidth) {
                return false;
            }

            if (typeof beforeApply === 'function') {
                beforeApply();
            }

            const targetHeight = roundedTargetWidth / aspectRatio;
            setImageRenderSize(image, roundedTargetWidth, targetHeight);
            syncImageResizeOverlayPosition();
            if (syncImageAltSizeFromRenderedSize(image)) {
                return true;
            }

            const previousAlt = image.getAttribute('alt') || '';
            const fallbackAlt = buildImageAltWithSizeSpec(previousAlt, roundedTargetWidth, targetHeight);
            if (fallbackAlt === previousAlt) {
                return false;
            }
            image.setAttribute('alt', fallbackAlt);
            return true;
        }

        document.addEventListener('keydown', (e) => {
            if (e.isComposing || isComposing || compositionUpdateGate.composing) return;
            const keyTarget = e.target && e.target.nodeType === Node.ELEMENT_NODE
                ? e.target
                : e.target?.parentElement;
            if (keyTarget?.closest?.('input, textarea, select, [data-exclude-from-markdown="true"]')) {
                return;
            }
            const activeEl = document.activeElement;
            if (activeEl && !editor.contains(activeEl) && activeEl.matches?.('input, textarea, select')) {
                return;
            }
            const isResizeDown =
                e.key === 'ArrowDown' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
            const isResizeUp =
                e.key === 'ArrowUp' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
            if (isResizeDown || isResizeUp) {
                const selectedImage = getSelectedImageForKeyboardResize();
                if (selectedImage) {
                    e.preventDefault();
                    e.stopPropagation();
                    showImageResizeOverlay(selectedImage, { preserveSelection: true });
                    const resized = resizeImageByKeyboardStep(selectedImage, isResizeUp ? 1 : -1, () => {
                        stateManager.saveState();
                    });
                    if (resized) {
                        notifyChange();
                    }
                    return;
                }
            }

            if (!activeResizeImage) return;

            const key = (e.key || '').toLowerCase();
            const isCopyShortcut = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === 'c';
            if (isCopyShortcut) {
                const selection = window.getSelection();
                const hasImageSelection = selectionContainsImage(selection);
                const hasNonCollapsedSelection = !!(selection && selection.rangeCount && !selection.isCollapsed);
                if (!hasImageSelection && !hasNonCollapsedSelection) {
                    focusEditorWithoutScroll();
                    selectImageNode(activeResizeImage);
                }
                return;
            }
            const isCtrlH = isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && key === 'h';
            const isBackspace = e.key === 'Backspace' && !e.metaKey && !e.altKey;
            if (!isBackspace && !isCtrlH) return;

            e.preventDefault();
            e.stopPropagation();
            stateManager.saveState();
            if (deleteActiveResizeImage()) {
                notifyChangeImmediate();
            }
        }, true);

        // リンクのmousedownイベント（デフォルト動作を防ぐ）
        editor.addEventListener('mousedown', (e) => {
            const link = e.target.closest('a');
            if (link && editor.contains(link)) {
                if (link.closest('[data-exclude-from-markdown="true"], .mermaid-preview')) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                // Command+クリック（Mac）またはCtrl+クリック（Windows/Linux）でリンクを開く
                if (e.metaKey || e.ctrlKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    navigateToLink(link.getAttribute('href'));
                }
            }
        }, true);

        // Shift-click selects the whole cell without activating its contents.
        editor.addEventListener('click', (e) => {
            if (isUpdating || !e.shiftKey || !tableManager.hasCellSelection()) return;
            const target = e.target.nodeType === Node.ELEMENT_NODE ? e.target : e.target.parentElement;
            const cell = target && target.closest ? target.closest('td, th') : null;
            if (!cell || !cell.classList.contains('md-table-cell-selected')) return;

            e.preventDefault();
            e.stopImmediatePropagation();
            hideImageResizeOverlay();
            hideLinkPopover();
        }, true);

        // コードブロック言語ラベルのクリックで編集開始
        editor.addEventListener('click', (e) => {
            const label = e.target && e.target.closest ? e.target.closest('.code-block-language') : null;
            if (label && editor.contains(label) && !label.classList.contains('editing')) {
                if (label.getAttribute?.('data-front-matter-label') === 'true' ||
                    label.closest?.('pre')?.hasAttribute('data-mdw-front-matter')) {
                    if (label.closest?.('.front-matter-toggle')) {
                        return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                if (typeof label.__startEditing === 'function') {
                    label.__startEditing();
                } else if (typeof label.click === 'function') {
                    label.click();
                }
            }
        }, true);

        // チェックボックスクリックイベント
        editor.addEventListener('click', (e) => {
            if (isUpdating) return;

            const checkbox = e.target;
            if (checkbox.tagName === 'INPUT' && checkbox.type === 'checkbox') {
                // Toggle checked state is handled by the browser automatically.
                // Save the pre-toggle DOM first so any pending typing before the
                // click stays a separate undo step from toggling the checkbox.
                const nextChecked = checkbox.checked;
                checkbox.checked = !nextChecked;
                typingUndoGroup.break();
                stateManager.saveState();
                checkbox.checked = nextChecked;
                // Reflect the property before taking the post-change HTML snapshot.
                if (checkbox.checked) {
                    checkbox.setAttribute('checked', '');
                } else {
                    checkbox.removeAttribute('checked');
                }
                restoreSelectionFromCheckboxTarget(checkbox);
                stateManager.commitStateAfterChange({ preferLiveSelection: true });
                notifyChange();
            }
        });

        // リンククリックイベント
        editor.addEventListener('click', (e) => {
            if (isUpdating) return;

            const link = e.target.closest('a');
            if (link && editor.contains(link)) {
                e.preventDefault();
                e.stopPropagation();

                if (link.closest('[data-exclude-from-markdown="true"], .mermaid-preview')) {
                    return;
                }

                // Command+クリック時は既にmousedownで処理済み
                if (e.metaKey || e.ctrlKey) {
                    return;
                }

                hideImageResizeOverlay();
                showLinkPopover(link);
                return;
            }

            // ポップオーバー外をクリックしたら閉じる
            if (linkPopover && !linkPopover.contains(e.target)) {
                hideLinkPopover();
            }
        });

        // 画像クリックイベント（ドラッグリサイズ用ハンドル表示）
        editor.addEventListener('click', (e) => {
            if (isUpdating) return;

            const parentLink = e.target && e.target.closest ? e.target.closest('a') : null;
            if (parentLink && editor.contains(parentLink)) {
                return;
            }

            const image = e.target && e.target.closest ? e.target.closest('img') : null;
            if (image && editor.contains(image)) {
                e.preventDefault();
                e.stopPropagation();
                hideLinkPopover();

                showImageResizeOverlay(image);
                return;
            }
        });

        // 画像ダブルクリックで画像ファイルを別タブで開く
        editor.addEventListener('dblclick', (e) => {
            if (isUpdating) return;
            const image = e.target && e.target.closest ? e.target.closest('img') : null;
            if (!image || !editor.contains(image)) return;

            const src = image.getAttribute('data-md-path') ||
                image.getAttribute('src') ||
                image.currentSrc;
            if (!src) return;

            e.preventDefault();
            e.stopPropagation();
            hideLinkPopover(true);
            hideImageResizeOverlay();
            vscode.postMessage({
                type: 'openImage',
                src
            });
        });

        // ポップオーバー内のボタンクリック
        document.addEventListener('click', (e) => {
            if (linkPopover) {
                const linkBtn = e.target.closest('.link-popover-btn');
                if (linkBtn && linkPopover.contains(linkBtn)) {
                    if (linkBtn.disabled) {
                        return;
                    }
                    const action = linkBtn.dataset.action;
                    if (action === 'unlink') {
                        unlinkLink();
                    } else if (action === 'apply') {
                        submitLinkPopoverInput();
                    } else if (action === 'open') {
                        openLink();
                    }
                }
            }

            if (imageResizeOverlay && activeResizeImage) {
                const target = e.target;
                const clickedImage = target && target.closest ? target.closest('img') : null;
                const clickedActiveImage = clickedImage && clickedImage === activeResizeImage;
                const clickedOverlay = imageResizeOverlay.contains(target);
                if (!clickedActiveImage && !clickedOverlay) {
                    hideImageResizeOverlay();
                }
            }
        });

        document.addEventListener('visibilitychange', () => {
            if (!linkPopover || linkPopover.style.display === 'none') return;
            const input = linkPopover.querySelector('.link-popover-input');
            if (!input) return;
            if (document.visibilityState !== 'visible') {
                const selectedSuggestion = selectedLinkSuggestion;
                clearWorkspaceLinkSuggestions({ cancelHost: true });
                linkInputIsComposing = false;
                if (
                    selectedSuggestion &&
                    typeof selectedSuggestion.query === 'string' &&
                    input.value === selectedSuggestion.path
                ) {
                    // Refresh selected headings and host-held file candidates
                    // after a tab switch, including an initially empty query.
                    input.value = selectedSuggestion.query;
                    linkInputSavedValue = input.value;
                    input.removeAttribute('aria-invalid');
                    input.removeAttribute('title');
                    syncLinkPopoverOpenButtonState(input.value);
                    if (currentLink) {
                        restoreLinkHrefToBaseline();
                    }
                }
                return;
            }
            scheduleWorkspaceLinkSuggestions(input.value);
        });

        // ポップオーバー内でEnter/Escapeキーで閉じる
        document.addEventListener('keydown', (e) => {
            if (activeResizeImage && e.key === 'Escape') {
                e.preventDefault();
                if (imageResizeState && typeof imageResizeState.cancel === 'function') {
                    imageResizeState.cancel();
                }
                hideImageResizeOverlay();
                return;
            }
            if (linkPopover && linkPopover.style.display !== 'none') {
                const input = linkPopover.querySelector('.link-popover-input');
                if (
                    document.activeElement === input &&
                    isLinkInputImeInteraction(e, input)
                ) {
                    return;
                }
                if (
                    e.key === 'Enter' &&
                    document.activeElement === input
                ) {
                    e.preventDefault();
                    if (linkPopoverInputAwaitsWorkspaceSuggestion(input.value)) {
                        return;
                    }
                    if (linkCreationRange || linkPopoverInputNeedsHostResolution(input.value)) {
                        submitLinkPopoverInput();
                    } else {
                        hideLinkPopover(); // Existing safe URL edits auto-save.
                    }
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    hideLinkPopover();
                } else if (isMac && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
                    // Ctrl+F: カーソルを1文字前に進める（macOS Emacsスタイル）
                    if (input && document.activeElement === input) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (shouldSuppressKeydownNav('right')) return;
                        recordCtrlNavHandled('right', false);
                        const pos = input.selectionStart;
                        if (pos < input.value.length) {
                            input.setSelectionRange(pos + 1, pos + 1);
                        }
                    }
                }
            }
        });

        handleLinkPopoverCursorMove = (direction) => {
            if (!linkPopover || linkPopover.style.display === 'none') return false;
            const input = linkPopover.querySelector('.link-popover-input');
            if (!input || document.activeElement !== input) return false;
            if ((direction === 'up' || direction === 'down') && areLinkSuggestionsVisible()) {
                moveActiveLinkSuggestion(direction === 'down' ? 1 : -1);
                return true;
            }
            if (direction === 'right') {
                const end = input.selectionEnd ?? input.value.length;
                const next = Math.min(input.value.length, (input.selectionStart !== end ? end : end + 1));
                input.setSelectionRange(next, next);
                return true;
            }
            if (direction === 'left') {
                const start = input.selectionStart ?? 0;
                const next = Math.max(0, (start !== input.selectionEnd ? start : start - 1));
                input.setSelectionRange(next, next);
                return true;
            }
            return true;
        };

        // 水平線の選択状態を視覚的に反映 & チェックボックス付近のカーソル補正
        let isCorrectingCheckboxCursor = false;
        document.addEventListener('selectionchange', () => {
            if (!isUpdating && !isComposing && !compositionUpdateGate.composing &&
                !dragSelectionScroll?.isSelectingWithPointer) {
                if (typeof normalizeCaretAboveFrontMatter === 'function') {
                    normalizeCaretAboveFrontMatter(editor, window.getSelection(), {
                        selectOpaqueBlock: (el) => opaqueSourceManager.selectBlock(el)
                    });
                }
                calloutManager.normalizeCaret();
                footnoteManager.normalizeCaret();
                mathManager.normalizeCaret();
                opaqueSourceManager.normalizeCaret();
                normalizeCaretInHiddenSourceCodeBlock();
            }
            if (!isUpdating) {
                codeBlockGapManager.reconcile(window.getSelection(), isComposing || compositionUpdateGate.composing);
            }
            if (activeResizeImage && !imageResizeState && !shouldKeepImageResizeOverlayForSelection(activeResizeImage)) {
                hideImageResizeOverlay();
            }

            // すべてのHRから選択状態を解除
            editor.querySelectorAll('hr.selected').forEach(hr => hr.classList.remove('selected'));

            // 現在選択されているHRがあれば選択状態にする
            const selectedHR = isHRSelected();
            if (selectedHR) {
                selectedHR.classList.add('selected');
            }

            // コードブロック言語ラベルの選択状態を反映
            setCodeBlockLanguageNavSelection(getSelectedCodeBlockLanguageLabel());
            if (!isUpdating && !isComposing && !compositionUpdateGate.composing) calloutManager.refresh();

            // チェックボックスのフォーカス表示管理
            syncCheckboxCaretIndicatorNow();

            const sel = window.getSelection();
            updateImageCaretEdgeIndicators(sel);

            // チェックボックス付近のカーソル補正
            // チェックボックスが先頭にある場合のみ適用
            if (isUpdating || isComposing || compositionUpdateGate.composing || isCorrectingCheckboxCursor ||
                dragSelectionScroll?.isSelectingWithPointer) return;
            if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
            const range = sel.getRangeAt(0);
            const container = range.startContainer;
            const offset = range.startOffset;
            const pointerAdjustWindowMs = 450;
            const pointerRecent = lastCaretIntentSource === 'pointer' &&
                Date.now() - lastPointerCaretIntentTs < pointerAdjustWindowMs;

            const placeCheckboxCaretAtTextStart = (li) => {
                if (!li || !hasCheckboxAtStart(li)) return false;
                let textNode = getFirstDirectTextNodeAfterCheckbox(li);
                if (!textNode) {
                    const checkbox = li.querySelector(':scope > input[type="checkbox"]');
                    if (!checkbox) return false;
                    const anchorNode = document.createTextNode('');
                    const firstSublist = Array.from(li.children).find(
                        child => child.tagName === 'UL' || child.tagName === 'OL'
                    );
                    if (firstSublist) {
                        li.insertBefore(anchorNode, firstSublist);
                    } else {
                        const nextNode = checkbox.nextSibling;
                        if (nextNode) {
                            li.insertBefore(anchorNode, nextNode);
                        } else {
                            li.appendChild(anchorNode);
                        }
                    }
                    textNode = anchorNode;
                }

                const minOffset = getCheckboxTextMinOffset(li);
                isCorrectingCheckboxCursor = true;
                placeCollapsedCaret(sel, textNode, minOffset);
                setTimeout(() => { isCorrectingCheckboxCursor = false; }, 0);
                return true;
            };

            // カーソルがINPUT要素（チェックボックス）自体にある場合
            // → li, offset=0（チェックボックス位置）に移動
            if (container.nodeType === Node.ELEMENT_NODE && container.tagName === 'INPUT') {
                const li = container.parentElement;
                if (li && li.tagName === 'LI' && hasCheckboxAtStart(li)) {
                    if (pointerRecent && !isEmptyCheckboxListItem(li) && placeCheckboxCaretAtTextStart(li)) {
                        return;
                    }
                    isCorrectingCheckboxCursor = true;
                    placeCollapsedCaret(sel, li, 0);
                    setTimeout(() => { isCorrectingCheckboxCursor = false; }, 0);
                    return;
                }
            }

            // カーソルが要素レベル（テキストノード以外）でli内にある場合
            if (container.nodeType === Node.ELEMENT_NODE && container.tagName === 'LI' && hasCheckboxAtStart(container)) {
                // offset === 0 はチェックボックス位置 → 補正しない
                if (offset === 0) {
                    if (pointerRecent && !isEmptyCheckboxListItem(container) && placeCheckboxCaretAtTextStart(container)) {
                        return;
                    }
                    tableManager.updateEdgeActive();
                    return;
                }
                // offset === 1 はチェックボックス直後 → テキスト先頭へ補正
                if (offset === 1) {
                    if (isEmptyCheckboxListItem(container)) {
                        tableManager.updateEdgeActive();
                        return;
                    }
                    const textNode = getFirstDirectTextNodeAfterCheckbox(container);
                    if (textNode) {
                        const minOffset = getCheckboxTextMinOffset(container);
                        isCorrectingCheckboxCursor = true;
                        placeCollapsedCaret(sel, textNode, minOffset);
                        setTimeout(() => { isCorrectingCheckboxCursor = false; }, 0);
                        return;
                    }
                }
            }

            // カーソルがテキストノード内でもチェックボックスli内の先頭空白位置にある場合
            if (container.nodeType === Node.TEXT_NODE) {
                const li = domUtils.getParentElement(container, 'LI');
                if (li && hasCheckboxAtStart(li)) {
                    const firstTN = getFirstDirectTextNodeAfterCheckbox(li);
                    if (container === firstTN) {
                        const minOffset = getCheckboxTextMinOffset(li);
                        if (offset < minOffset) {
                            isCorrectingCheckboxCursor = true;
                            placeCollapsedCaret(sel, firstTN, minOffset);
                            setTimeout(() => { isCorrectingCheckboxCursor = false; }, 0);
                            return;
                        }
                    }
                }
            }

            tableManager.updateEdgeActive();
        });

        document.addEventListener('selectionchange', () => {
            if (isUpdating) {
                hideSlashCommandMenu();
                return;
            }
            updateSlashCommandMenu();
            scheduleEnsureCaretVisible();
        });

        dragSelectionScroll = new DragSelectionScroll(editor, {
            resolveFocusRange: getManualDragFocusRangeFromPoint,
            getAnchorRange: () => manualPointerSelection?.anchorRange,
            isEnabled: () => !isUpdating && !isComposing && !compositionUpdateGate.composing &&
                !compositionUpdateGate.finalizing &&
                !imageResizeState && !scrollbarDragState && !tocResizeState &&
                !tableManager.structureDrag && !tableManager.hasActiveTableSelection()
        });

        scheduleEditorOverflowStateUpdate();
    }

    let initialEditorRevealScheduled = false;

    function revealEditorAfterInitialLoad() {
        if (initialEditorRevealScheduled) return;
        initialEditorRevealScheduled = true;

        requestAnimationFrame(() => {
            const editorStylesheet = document.getElementById('manuldown-editor-styles');
            const loadingIndicator = document.getElementById('editor-loading');
            if (!editorStylesheet || !editorStylesheet.sheet) {
                document.body.dataset.editorState = 'style-error';
                document.querySelectorAll('[data-editor-content]').forEach((element) => {
                    element.setAttribute('aria-busy', 'false');
                });
                if (loadingIndicator) {
                    const errorMessage = 'ManulDown could not load the editor styles. Reopen the editor to try again.';
                    loadingIndicator.setAttribute('role', 'alert');
                    loadingIndicator.setAttribute('aria-live', 'assertive');
                    const loadingLabel = loadingIndicator.querySelector('.editor-loading-label');
                    if (loadingLabel) {
                        loadingLabel.textContent = errorMessage;
                    }
                }
                return;
            }

            if (loadingIndicator) {
                loadingIndicator.setAttribute('aria-hidden', 'true');
            }
            document.body.dataset.editorState = 'ready';
            document.querySelectorAll('[data-editor-content]').forEach((element) => {
                element.removeAttribute('inert');
                element.removeAttribute('aria-hidden');
                element.setAttribute('aria-busy', 'false');
            });
            restoreSwitchedEditorSelection(pendingInitialSelection);
            pendingInitialSelection = null;
        });
    }

    // 初期化
    function init() {
        footnoteManager.setup();
        mathManager.setup();
        inlineTocManager.setup();
        opaqueSourceManager.setup();
        blockObjectSelection.setup();
        toolbarManager.setup();
        tableManager.setup({ notifyChange });
        setupEditor();
        tableManager.wrapTables();
        tocManager.setup();
        const savedViewState = vscode.getState();
        if (savedViewState?.sidePanelView === 'backlinks') {
            backlinksPanel.show(true);
        } else if (savedViewState?.sidePanelView === 'transcription' || savedViewState?.transcriptView) {
            transcriptPanel.show(true);
        }

        document.addEventListener('selectionchange', () => {
            const selection = window.getSelection();
            if (selection?.anchorNode && selection.focusNode &&
                editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) {
                lastEditorSelection = {
                    anchorNode: selection.anchorNode, anchorOffset: selection.anchorOffset,
                    focusNode: selection.focusNode, focusOffset: selection.focusOffset
                };
            }
        });

        vscode.postMessage({ type: 'ready' });
    }

    // VSCodeからのメッセージ処理
    handleHostMessage = (message) => {
        if (!message || typeof message !== 'object') {
            return;
        }

        if (compositionUpdateGate.defer(message)) {
            return;
        }

        if (
            editorLoadFailed &&
            !['init', 'update', 'refresh', 'loadError', 'settings', 'customSlashCommands'].includes(message.type)
        ) {
            if (message.type === 'prepareSyncSnapshot' && typeof message.requestId === 'string') {
                vscode.postMessage({ type: 'syncSnapshotFailed', requestId: message.requestId });
            }
            return;
        }

        switch (message.type) {
            case 'openTranscription':
                transcriptPanel.togglePanel();
                break;
            case 'openBacklinks':
                backlinksPanel.togglePanel();
                break;
            case 'backlinksState':
                backlinksPanel.render(message);
                break;
            case 'transcriptionCommand':
                transcriptPanel.runCommand(message.command);
                break;
            case 'showRecording':
                revealTranscription();
                break;
            case 'transcriptionHistory':
                transcriptPanel.menu.history(message);
                break;
            case 'transcriptionState':
                if (transcriptPanel.render(message)) toolbarManager.updateOverflowLayout();
                break;
            case 'transcriptionTime':
                transcriptPanel.tick(message.elapsedMs);
                break;
            case 'transcriptionLevel':
                transcriptPanel.setLevel(message.level);
                break;
            case 'clipboardWriteResult':
                transcriptPanel.clipboardResult(message);
                break;
            case 'openImageCleanupDialog':
                imageCleanupDialog.open({
                    requestId: message.requestId,
                    scopeLabel: message.scopeLabel,
                    items: message.items,
                });
                break;
            case 'init':
                applySettings(message.settings);
                pendingInitialSelection = message.selection || null;
                setEditorLoadFailureState(false);
                resetCompositionState();
                temporarilySuppressImageRemovalSync();
                isUpdating = true;
                replaceEditorContentFromHtml(message.content);
                normalizeCheckboxListItems();
                applyImageRenderSizes();
                // Establish the baseline before the user can type. Delaying the
                // first snapshot until normalization made early Undo a no-op.
                stateManager.clearHistory();
                stateManager.seedState();
                isUpdating = false;
                scheduleEditorOverflowStateUpdate();
                setTimeout(() => {
                    try {
                        domUtils.ensureInlineCodeSpaces();
                        domUtils.cleanupGhostStyles();
                        tableManager.ensureInsertLines();
                        tableManager.wrapTables();
                        applyImageRenderSizes();
                        updateListItemClasses();
                        tocManager.update();
                        codeBlockManager.highlightCodeBlocks();
                        scheduleEditorOverflowStateUpdate();
                    } catch (error) {
                        console.error('Error while finishing editor initialization:', error);
                    } finally {
                        revealEditorAfterInitialLoad();
                    }
                }, 100);
                break;
            case 'restoreEditorSelection':
                restoreSwitchedEditorSelection(message.selection);
                break;
            case 'loadError':
                clearNotifyTimeout();
                stopManualPointerSelection();
                resetCompositionState();
                temporarilySuppressImageRemovalSync();
                isUpdating = true;
                try {
                    editor.textContent = 'ManulDown could not render this document. The original Markdown was left unchanged.';
                    setEditorLoadFailureState(true);
                    stateManager.clearHistory();
                } finally {
                    isUpdating = false;
                }
                scheduleEditorOverflowStateUpdate();
                revealEditorAfterInitialLoad();
                break;
            case 'updateApplied':
                if (Number.isFinite(message.revision)) {
                    acknowledgedUpdateRevision = Math.max(
                        acknowledgedUpdateRevision,
                        Math.floor(message.revision)
                    );
                }
                syncUpdateFailureWarning();
                break;
            case 'updateFailed':
                if (Number.isFinite(message.revision) && message.revision >= failedUpdateRevision) {
                    failedUpdateRevision = Math.floor(message.revision);
                    failedUpdateReason = message.reason === 'apply' ? 'apply' : 'conversion';
                }
                syncUpdateFailureWarning();
                break;
            case 'update':
                if (
                    message.external === true &&
                    localUpdateRevision > acknowledgedUpdateRevision
                ) {
                    clearNotifyTimeout();
                    vscode.postMessage({
                        type: 'externalEditConflict',
                        changeId: message.changeId
                    });
                    break;
                }

                setEditorLoadFailureState(false);
                resetCompositionState();
                stateManager.captureCurrentStateForHistory();
                temporarilySuppressImageRemovalSync();
                isUpdating = true;
                const scrollTop = editor.scrollTop;
                const savedSelection = stateManager.saveSelection();
                const prevFrontMatter = editor.querySelector('pre[data-mdw-front-matter]');
                const prevFrontMatterCollapsed = prevFrontMatter
                    ? prevFrontMatter.getAttribute('data-front-matter-collapsed') === 'true'
                    : null;
                try {
                    replaceEditorContentFromHtml(message.content);
                    editor.scrollTop = scrollTop;
                    stateManager.restoreSelection(savedSelection);
                } finally {
                    isUpdating = false;
                }
                normalizeCheckboxListItems();
                domUtils.ensureInlineCodeSpaces();
                domUtils.cleanupGhostStyles();
                tableManager.ensureInsertLines();
                tableManager.wrapTables();
                applyImageRenderSizes();
                updateListItemClasses();
                tocManager.update();
                codeBlockManager.highlightCodeBlocks();
                if (prevFrontMatterCollapsed !== null) {
                    const updatedFrontMatter = editor.querySelector('pre[data-mdw-front-matter]');
                    if (updatedFrontMatter) {
                        codeBlockManager.setFrontMatterCollapsed(updatedFrontMatter, prevFrontMatterCollapsed);
                    }
                }
                // Normalization and syntax highlighting can rebuild the node that held
                // the caret. Reapply the pre-update position after that DOM work so a
                // VS Code-side Undo/Redo cannot leave the selection at document start.
                stateManager.restoreSelection(savedSelection);
                codeBlockManager.revealSelectionSource(window.getSelection());
                editor.scrollTop = scrollTop;
                stateManager.syncExternalUpdate();
                scheduleEditorOverflowStateUpdate();
                if (message.external === true) {
                    vscode.postMessage({
                        type: 'externalUpdateApplied',
                        changeId: message.changeId,
                        revision: localUpdateRevision
                    });
                }
                break;
            case 'refresh':
                clearNotifyTimeout();
                setEditorLoadFailureState(false);
                resetCompositionState();
                temporarilySuppressImageRemovalSync();
                isUpdating = true;
                const scrollTopRefresh = editor.scrollTop;
                try {
                    replaceEditorContentFromHtml(message.content);
                    editor.scrollTop = scrollTopRefresh;
                } finally {
                    isUpdating = false;
                }
                normalizeCheckboxListItems();
                domUtils.ensureInlineCodeSpaces();
                domUtils.cleanupGhostStyles();
                tableManager.ensureInsertLines();
                tableManager.wrapTables();
                applyImageRenderSizes();
                updateListItemClasses();
                tocManager.update();
                codeBlockManager.highlightCodeBlocks();
                stateManager.clearHistory();
                stateManager.seedState();
                acknowledgedUpdateRevision = localUpdateRevision;
                syncUpdateFailureWarning();
                scheduleEditorOverflowStateUpdate();
                if (message.external === true) {
                    vscode.postMessage({
                        type: 'externalUpdateApplied',
                        changeId: message.changeId,
                        revision: localUpdateRevision
                    });
                }
                break;
            case 'settings':
                applySettings(message.settings);
                break;
            case 'customSlashCommands':
                isCustomSlashCommandRequestInFlight = false;
                setCustomSlashCommands(message.commands);
                insertCommandMenu.refresh();
                if (slashMenuState.visible) {
                    updateSlashCommandMenu();
                }
                break;
            case 'openWorkspaceLinkPicker':
                requestWorkspaceLink();
                break;
            case 'openInsertMenu':
                openInsertCommandMenu();
                break;
            case 'openLinkAtCursor':
                requestOpenLinkAtCursor();
                break;
            case 'copyAsMarkdown':
                {
                    if (isUpdating || editorLoadFailed) break;
                    if (message.fromShortcut && (!isMarkdownCopyEditorFocused() || isComposing ||
                        compositionUpdateGate.composing || compositionUpdateGate.finalizing)) break;
                    const selection = window.getSelection();
                    const html = message.fromContextMenu
                        ? markdownCopyContextHtml
                        : (selection?.rangeCount
                            ? createMarkdownClipboardHtml(editor, selection.getRangeAt(0), footnoteManager)
                            : '');
                    markdownCopyContextHtml = '';
                    if (html) {
                        clipboardCopySequence++;
                        vscode.postMessage({ type: 'copyMarkdown', html });
                    }
                }
                break;
            case 'requestMarkdownCopyFocus':
                syncMarkdownCopyFocus(isMarkdownCopyEditorFocused(), true);
                break;
            case 'workspaceLinkSuggestions':
                receiveWorkspaceLinkSuggestions(message);
                break;
            case 'workspaceLinkSelected':
                insertSelectedWorkspaceLink(message);
                break;
            case 'workspaceLinkCancelled':
                {
                    const requestId = typeof message.requestId === 'string'
                        ? message.requestId
                        : '';
                    if (!finishInlineLinkRequest(requestId, false)) {
                        discardPendingWorkspaceLinkInsertion(requestId);
                    }
                }
                break;
            case 'pastedPathLinkResolved':
                resolvePastedPathLink(message);
                break;
            case 'pastedPathLinkRejected':
                finalizePendingPastedPathLink(
                    typeof message.requestId === 'string' ? message.requestId : ''
                );
                break;
            case 'openSearch':
                hideImageResizeOverlay();
                searchManager.open();
                break;
            case 'historyCommand':
                if (message.direction !== 'undo' && message.direction !== 'redo') {
                    break;
                }
                if (isHistoryCommandBlockedByComposition()) {
                    if (
                        compositionUpdateGate.finalizing &&
                        !compositionUpdateGate.composing &&
                        !isComposing &&
                        !activeCompositionElement
                    ) {
                        if (pendingHistoryCommandsAfterComposition.length >= 20) {
                            pendingHistoryCommandsAfterComposition.shift();
                        }
                        pendingHistoryCommandsAfterComposition.push(message.direction);
                    }
                    break;
                }
                if (!insertCommandMenu.performHistory(message.direction)) {
                    performEditorHistoryCommand(message.direction);
                }
                break;
            case 'resolvedImageSrc':
                {
                    const requestId = message && message.requestId ? String(message.requestId) : '';
                    if (!requestId) break;
                    const resolvedSrc = message && typeof message.resolvedSrc === 'string'
                        ? message.resolvedSrc
                        : '';
                    stateManager.resolveImageSrc?.(requestId, resolvedSrc);
                    const targetImage = Array.from(editor.querySelectorAll('img[data-image-resolve-id]')).find((img) =>
                        img.getAttribute('data-image-resolve-id') === requestId
                    );
                    if (!targetImage) break;
                    targetImage.removeAttribute('data-image-resolve-id');
                    if (!resolvedSrc) {
                        const originalPath = (targetImage.getAttribute('data-md-path') || '').trim();
                        if (/^https:\/\//i.test(originalPath)) {
                            targetImage.src = BLOCKED_REMOTE_IMAGE_PLACEHOLDER_DATA_URL;
                            targetImage.setAttribute('data-remote-image-blocked', 'true');
                        }
                        break;
                    }
                    targetImage.removeAttribute('data-remote-image-blocked');
                    targetImage.src = resolvedSrc;
                    applyImageRenderSizeFromAlt(targetImage);
                }
                break;
            case 'insertImage':
                {
                    const requestId = typeof message.requestId === 'string'
                        ? message.requestId
                        : '';
                    const pendingInsertion = requestId
                        ? takePendingImageInsertion(requestId)
                        : null;
                    // A request-scoped insertion must never fall through to the
                    // user's current caret if its original live Range was lost.
                    if (requestId && !pendingInsertion) {
                        importPastedDataImages();
                        break;
                    }

                    const selection = window.getSelection();
                    let currentSelectionRange = null;
                    if (selection && selection.rangeCount > 0) {
                        const candidateRange = selection.getRangeAt(0);
                        if (isEditorRange(candidateRange)) {
                            currentSelectionRange = candidateRange;
                        }
                    }

                    let range = pendingInsertion
                        ? pendingInsertion.range
                        : currentSelectionRange;
                    const shouldMoveSelection = !pendingInsertion || rangesHaveSameBoundaries(
                        currentSelectionRange,
                        pendingInsertion.range
                    );
                    const insertionSelection = shouldMoveSelection ? selection : null;

                    if (!range) {
                        const fallbackRange = document.createRange();
                        fallbackRange.selectNodeContents(editor);
                        fallbackRange.collapse(false);
                        range = fallbackRange;
                        if (insertionSelection) {
                            selection.removeAllRanges();
                            selection.addRange(fallbackRange);
                        }
                    }

                    if (!range) {
                        break;
                    }

                    const markdown = typeof message.markdown === 'string' ? message.markdown : '';
                    const markdownMatch = markdown.match(/^!\[[^\]]*]\((?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\)$/);
                    const markdownPath = typeof message.markdownPath === 'string' && message.markdownPath !== ''
                        ? message.markdownPath
                        : (markdownMatch ? (markdownMatch[1] || markdownMatch[2] || '').trim() : '');

                    const img = document.createElement('img');
                    const imageSrc = (typeof message.src === 'string' && message.src.trim() !== '') ? message.src : markdownPath;
                    img.alt = typeof message.alt === 'string' && message.alt !== ''
                        ? message.alt
                        : 'image';
                    if (markdownPath) {
                        img.setAttribute('data-md-path', markdownPath);
                    }
                    if (imageSrc) {
                        applyImageSourcePolicy(img, imageSrc, { markdownPath });
                    }
                    if (pendingInsertion?.imageElement) {
                        const original = pendingInsertion.imageElement;
                        img.alt = original.getAttribute('alt') || 'image';
                        for (const name of ['title', 'width', 'height']) {
                            if (original.hasAttribute(name)) {
                                img.setAttribute(name, original.getAttribute(name));
                            }
                        }
                    }
                    applyImageRenderSizeFromAlt(img);

                    if (pendingInsertion?.imageElement) {
                        stateManager.resolvePastedImage?.(requestId, markdownPath, imageSrc);
                        const original = pendingInsertion.imageElement;
                        if (editor.contains(original)) {
                            // Keep the same DOM node and attribute ordering as
                            // the rewritten snapshots. Normalization must not
                            // look like a new edit to the history comparator.
                            original.setAttribute('src', imageSrc);
                            original.setAttribute('data-md-path', markdownPath);
                            original.removeAttribute('data-mdw-image-import-id');
                            applyImageSourcePolicy(original, imageSrc, { markdownPath });
                            applyImageRenderSizeFromAlt(original);
                            notifyChangeImmediate();
                        } else {
                            importPastedDataImages();
                        }
                        break;
                    }

                    // The picker response can arrive after the user moved elsewhere.
                    // Serialize the request-scoped Range without stealing the live
                    // Selection, then flush any intervening edit before inserting.
                    const insertionHistorySelection = stateManager.saveRange(range);
                    stateManager.beginChangeAtSelection(insertionHistorySelection);
                    const commitInsertedImageState = (useInsertedImageLocation = false) => {
                        let insertedImageSelection = insertionHistorySelection;
                        if (useInsertedImageLocation && img.parentNode) {
                            try {
                                const imageRange = document.createRange();
                                imageRange.setStartBefore(img);
                                imageRange.collapse(true);
                                insertedImageSelection =
                                    stateManager.saveRange(imageRange) || insertionHistorySelection;
                            } catch (_error) {
                                // The original insertion Range remains a valid fallback.
                            }
                        }
                        stateManager.commitStateAfterChange({
                            changeSelection: insertedImageSelection
                        });
                    };

                    const isCollapsedTextCaret = (() => {
                        if (!range.collapsed) return false;
                        const container = range.startContainer;
                        if (container.nodeType === Node.TEXT_NODE) {
                            return true;
                        }
                        if (container.nodeType !== Node.ELEMENT_NODE) {
                            return false;
                        }
                        if (container === editor) {
                            return false;
                        }
                        const block = domUtils.isBlockElement(container)
                            ? container
                            : (() => {
                                let current = container.parentElement;
                                while (current && current !== editor && !domUtils.isBlockElement(current)) {
                                    current = current.parentElement;
                                }
                                return current;
                            })();
                        if (!block || block === editor) {
                            return false;
                        }
                        const meaningfulText = (block.textContent || '').replace(/[\u200B\u2060\u00A0]/g, '').trim();
                        return meaningfulText.length > 0;
                    })();

                    if (isCollapsedTextCaret) {
                        let block = range.startContainer.nodeType === Node.ELEMENT_NODE
                            ? range.startContainer
                            : range.startContainer.parentElement;
                        while (block && block !== editor && !domUtils.isBlockElement(block)) {
                            block = block.parentElement;
                        }

                        if (block && block !== editor && block.parentNode) {
                            const imageParagraph = document.createElement('p');
                            imageParagraph.appendChild(img);
                            insertImageBlockBesideTextLine(imageParagraph, block, range);

                            getImageRightCaretTextAnchor(img, { create: true });
                            if (insertionSelection) {
                                // Inside a list item or quote, a caret between the
                                // blocks of that container is lost by ArrowDown, so
                                // it stays at the image's right edge instead.
                                if (imageParagraph.parentNode === editor ||
                                    !setCaretToImageRightEdge(insertionSelection, img)) {
                                    setCaretAfterNode(insertionSelection, imageParagraph);
                                }
                            }

                            commitInsertedImageState(true);
                            notifyChangeImmediate();
                            break;
                        }
                    }

                    range.deleteContents();
                    removeEmptyLinePlaceholderAtRange(range);
                    range.insertNode(img);

                    let insertedImageBlock = null;
                    if (img.parentNode === editor) {
                        const imageParagraph = document.createElement('p');
                        editor.insertBefore(imageParagraph, img);
                        imageParagraph.appendChild(img);
                        insertedImageBlock = imageParagraph;
                    } else if (img.parentElement && domUtils.isBlockElement(img.parentElement)) {
                        insertedImageBlock = img.parentElement;
                    }

                    if (insertionSelection) {
                        const shouldPlaceCaretAfterBlock =
                            insertedImageBlock &&
                            insertedImageBlock !== editor &&
                            isImageOnlyBlockElement(insertedImageBlock);
                        if (shouldPlaceCaretAfterBlock) {
                            setCaretAfterNode(insertionSelection, insertedImageBlock);
                        } else if (!setCaretToImageRightEdge(insertionSelection, img)) {
                            setCaretAfterNode(insertionSelection, img);
                        }
                    }

                    commitInsertedImageState();
                    notifyChangeImmediate();
                }
                break;
            case 'imageInsertFailed':
                discardPendingImageInsertion(message.requestId);
                importPastedDataImages();
                break;
            case 'requestSync':
                notifyChangeImmediate();
                break;
            case 'prepareSyncSnapshot':
                {
                    if (message.reason === 'documentExport' || message.reason === 'pdfExport' || message.reason === 'editorSwitch') {
                        if (editorLoadFailed) {
                            vscode.postMessage({ type: 'syncSnapshotFailed', requestId: message.requestId });
                            break;
                        }
                        void prepareExportSnapshot({
                            isComposing: () => isComposing || compositionUpdateGate.composing || compositionUpdateGate.finalizing,
                            hasPendingImages: () => pendingImageInsertionRanges.size > 0 || pendingPastedDataImages.size > 0,
                            createSnapshot: () => {
                                if (message.reason === 'editorSwitch') flushPendingCaretPlacement();
                                return createSyncSnapshot({ preservePendingUpdate: true, includeSelection: message.reason === 'editorSwitch' });
                            }
                        }).then(snapshot => vscode.postMessage({
                            type: 'syncSnapshot', requestId: message.requestId,
                            content: snapshot.content, revision: snapshot.revision,
                            selection: snapshot.selection
                        }), () => vscode.postMessage({ type: 'syncSnapshotFailed', requestId: message.requestId }));
                        break;
                    }
                    // A will-save handshake must not cancel the normal update
                    // retry path in case the host cannot use this snapshot.
                    try {
                        const snapshot = createSyncSnapshot({ preservePendingUpdate: true });
                        vscode.postMessage({
                            type: 'syncSnapshot',
                            requestId: typeof message.requestId === 'string' ? message.requestId : '',
                            reason: typeof message.reason === 'string' ? message.reason : '',
                            content: snapshot.content,
                            revision: snapshot.revision
                        });
                    } catch (error) {
                        console.error('Failed to prepare sync snapshot:', error);
                        if (typeof message.requestId === 'string') {
                            vscode.postMessage({ type: 'syncSnapshotFailed', requestId: message.requestId });
                        }
                    }
                }
                break;
            case 'retryPendingUpdate':
                // An update that is already scheduled goes out sooner; pushing it
                // back would leave the document stale (and clean) for longer.
                if (localUpdateRevision > acknowledgedUpdateRevision && !notifyTimeout) {
                    scheduleUpdate(
                        Number.isFinite(message.delayMs) ? Math.max(0, message.delayMs) : 5000
                    );
                }
                break;
            case 'tableCommand':
                tableManager.executeTableCommand(message.command);
                break;
            case 'cursorMove':
                if (insertCommandMenu.handleCursorMove(message.direction)) break;
                if (sidePanelSwitcher.handleCursorMove(message.direction)) break;
                if (transcriptPanel.handleCursorMove(message.direction)) break;
                if (backlinksPanel.handleCursorMove(message.direction)) break;
                if (shouldSuppressCommandNav(message.direction)) {
                    break;
                }
                if (
                    mermaidViewer.handleCursorMove(message.direction) ||
                    calloutManager.handleCursorMove(message.direction) ||
                    inlineTocManager.handleCursorMove?.(message.direction) ||
                    toolbarManager.handleCursorMove(message.direction) ||
                    handleLinkPopoverCursorMove(message.direction) ||
                    handleTocResizerCursorMove(message.direction)
                ) {
                    recordCtrlNavHandled(message.direction, true);
                    break;
                }
                if (
                    document.activeElement &&
                    !editor.contains(document.activeElement) &&
                    document.activeElement.matches?.('input, textarea, select')
                ) {
                    break;
                }
                lastCaretIntentSource = 'keyboard';
                if (codeBlockManager.handleCursorMove?.(message.direction) === 'handled') {
                    recordCtrlNavHandled(message.direction, true);
                    break;
                }
                if (message.direction === 'up') {
                    if (moveSlashCommandSelection(-1)) {
                        recordCtrlNavHandled('up', true);
                        break;
                    }
                    handleVerticalNavigation(() => handleEmacsNavKeydown(createCommandNavEvent('up')), 'up');
                    deferCaretPlacement(correctCheckboxCursorPosition);
                }
                if (message.direction === 'right') {
                    handleEmacsNavKeydown(createCommandNavEvent('right'));
                }
                if (message.direction === 'down') {
                    if (moveSlashCommandSelection(1)) {
                        recordCtrlNavHandled('down', true);
                        break;
                    }
                    handleVerticalNavigation(() => handleEmacsNavKeydown(createCommandNavEvent('down')), 'down');
                    deferCaretPlacement(correctCheckboxCursorPosition);
                }
                if (message.direction === 'left') {
                    handleEmacsNavKeydown(createCommandNavEvent('left'));
                }
                if (searchCloseSelection) {
                    revealCaretAfterKeyboardNavigation();
                }
                syncCheckboxCaretIndicatorNow();
                break;
        }
    };

    window.addEventListener('message', event => {
        handleHostMessage(event.data);
    });

    // DOM準備完了時に初期化
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();

// Made with Bob
