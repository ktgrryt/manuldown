// @ts-nocheck
/**
 * 状態管理モジュール
 * Undo/Redo履歴の管理と選択範囲の保存/復元を担当
 */

const INLINE_DATA_URL_MIN_LENGTH = 256;
const INLINE_DATA_URL_PATTERN = /data:image\/[a-z0-9.+-]+(?:;[^"'\s<>),;]*)*,[A-Za-z0-9+/=%_-]{256,}/gi;

function createInlineDataUrlTokenNonce() {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(8);
        globalThis.crypto.getRandomValues(bytes);
        return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

const isText = node => node?.nodeType === 3;
const textLength = node => String(node.data ?? node.textContent ?? '').length;

/**
 * A snapshot is read back from HTML, which joins adjacent text nodes and drops
 * empty ones. Positions count the children the way they are in the snapshot.
 */
function* snapshotChildren(parent) {
    let index = -1;
    let previousIsText = false;
    for (const [liveIndex, node] of Array.from(parent.childNodes || []).entries()) {
        const isEmpty = isText(node) && textLength(node) === 0;
        if (!isEmpty) {
            if (!(isText(node) && previousIsText)) index++;
            previousIsText = isText(node);
        }
        yield { node, liveIndex, index, isEmpty };
    }
}

function snapshotIndex(node) {
    for (const child of snapshotChildren(node.parentNode)) {
        if (child.node === node) return child.index;
    }
    return -1;
}

function textLengthBefore(node) {
    let length = 0;
    for (let previous = node.previousSibling; isText(previous); previous = previous.previousSibling) {
        length += textLength(previous);
    }
    return length;
}

function snapshotPath(editor, node) {
    const path = [];
    for (let current = node; current !== editor; current = current.parentNode) {
        if (!current?.parentNode) return null;
        const index = snapshotIndex(current);
        if (index < 0) return null;
        path.unshift(index);
    }
    return path;
}

function snapshotPosition(editor, container, offset) {
    if (!isText(container)) {
        let before = null;
        for (const child of snapshotChildren(container)) {
            if (child.liveIndex >= offset) break;
            if (!child.isEmpty) before = child;
        }
        const next = Array.from(container.childNodes || []).slice(offset).find(node => !isText(node) || textLength(node) > 0);
        if (!isText(before?.node) || !isText(next)) {
            return { path: snapshotPath(editor, container), offset: container.childNodes ? (before ? before.index + 1 : 0) : offset };
        }
        container = before.node;
        offset = textLength(before.node);
    } else if (textLength(container) === 0 && container.parentNode) {
        return snapshotPosition(editor, container.parentNode, Array.from(container.parentNode.childNodes).indexOf(container));
    }
    return { path: snapshotPath(editor, container), offset: offset + textLengthBefore(container) };
}

export class StateManager {
    constructor(editor, vscodeApi, options = {}) {
        this.editor = editor;
        this.vscodeApi = vscodeApi;
        this.undoStack = [];
        this.redoStack = [];
        const tokenNonce = createInlineDataUrlTokenNonce();
        this.inlineDataUrlTokenPrefix = `mdw-history-data-url-${tokenNonce}://`;
        this.inlineDataUrlTokenPattern = new RegExp(`mdw-history-data-url-${tokenNonce}:\\/\\/(\\d+)`, 'g');
        this.inlineDataUrlPool = new Map();
        this.inlineDataUrlToToken = new Map();
        this.nextInlineDataUrlId = 1;
        this.maxHistorySize = Number.isSafeInteger(options.maxHistorySize) && options.maxHistorySize > 0
            ? options.maxHistorySize
            : 100;
        this.maxHistoryBytes = Number.isSafeInteger(options.maxHistoryBytes) && options.maxHistoryBytes > 0
            ? options.maxHistoryBytes
            : 32 * 1024 * 1024;
        this.getComparableHtml = typeof options.getComparableHtml === 'function'
            ? options.getComparableHtml
            : null;
        this.undoHistoryBytes = 0;
        this.redoHistoryBytes = 0;
        this.isRestoringState = false;
        this.saveStateTimeout = null;
        this.historyRestoreTimeout = null;
        this.pendingHistoryRestore = null;
        this.pendingSaveSelection = null;
        this.pendingChangeSelection = null;
        this.changedSelection = null;
        this.changedSelectionTimeout = null;
        this.checkpointHold = null;
    }

    /**
     * An edit that first deletes the selection and then inserts something is
     * one step. Ignore checkpoints until the inserted part has been made.
     */
    holdCheckpoints() {
        this.releaseCheckpoints();
        this.checkpointHold = setTimeout(() => this.releaseCheckpoints(), 200);
    }

    releaseCheckpoints() {
        clearTimeout(this.checkpointHold);
        this.checkpointHold = null;
    }

    internInlineDataUrls(html) {
        const text = String(html || '');
        if (text.length < INLINE_DATA_URL_MIN_LENGTH || !text.includes('data:image/')) {
            return text;
        }
        return text.replace(INLINE_DATA_URL_PATTERN, (match) => {
            let token = this.inlineDataUrlToToken.get(match);
            if (!token) {
                token = `${this.inlineDataUrlTokenPrefix}${this.nextInlineDataUrlId++}`;
                this.inlineDataUrlToToken.set(match, token);
                this.inlineDataUrlPool.set(token, match);
            }
            return token;
        });
    }

    expandInlineDataUrls(html) {
        const text = String(html || '');
        if (!text.includes(this.inlineDataUrlTokenPrefix)) {
            return text;
        }
        this.inlineDataUrlTokenPattern.lastIndex = 0;
        return text.replace(this.inlineDataUrlTokenPattern, (match) => this.inlineDataUrlPool.get(match) ?? match);
    }

    pruneInlineDataUrlPool() {
        if (this.inlineDataUrlPool.size === 0) return;
        const referenced = new Set();
        const scan = (html) => {
            if (!html || !html.includes(this.inlineDataUrlTokenPrefix)) return;
            this.inlineDataUrlTokenPattern.lastIndex = 0;
            let match;
            while ((match = this.inlineDataUrlTokenPattern.exec(html)) !== null) {
                referenced.add(match[0]);
            }
        };
        for (const state of this.undoStack) {
            scan(state.html);
            scan(state.comparableHtml);
        }
        for (const state of this.redoStack) {
            scan(state.html);
            scan(state.comparableHtml);
        }
        for (const [token, dataUrl] of this.inlineDataUrlPool.entries()) {
            if (!referenced.has(token)) {
                this.inlineDataUrlPool.delete(token);
                if (this.inlineDataUrlToToken.get(dataUrl) === token) {
                    this.inlineDataUrlToToken.delete(dataUrl);
                }
            }
        }
    }

    estimateSelectionBytes(selection) {
        if (!selection) return 0;
        try {
            return JSON.stringify(selection).length * 2;
        } catch {
            return 0;
        }
    }

    captureCaretAnchors() {
        const anchors = [];
        const visit = node => {
            const anchor = node.mdwCaretAnchor;
            if (anchor && node.nodeType === 3 && node.textContent[anchor.offset] === anchor.character) {
                const { path, offset } = snapshotPosition(this.editor, node, anchor.offset);
                anchors.push({ path, character: anchor.character, offset });
            }
            Array.from(node.childNodes || []).forEach(visit);
        };
        visit(this.editor);
        return anchors.length ? anchors : null;
    }

    restoreCaretAnchors(anchors) {
        // These paths came from our in-memory snapshot, not document/clipboard
        // attributes. Restoring innerHTML alone loses private Text properties.
        for (const anchor of anchors || []) {
            let node = this.editor;
            for (const index of anchor.path) node = node?.childNodes?.[index];
            if (node?.nodeType === 3 && node.textContent[anchor.offset] === anchor.character) {
                node.mdwCaretAnchor = { character: anchor.character, offset: anchor.offset, text: node.textContent };
            }
        }
    }

    getCurrentComparableHtml() {
        if (this.getComparableHtml) {
            try {
                const comparableHtml = this.getComparableHtml();
                if (typeof comparableHtml === 'string') {
                    return this.internInlineDataUrls(comparableHtml);
                }
            } catch (_error) {
                // Fall back to the restorable DOM snapshot below.
            }
        }
        return this.internInlineDataUrls(this.editor.innerHTML);
    }

    getStateComparableHtml(state) {
        if (!state) return '';
        return typeof state.comparableHtml === 'string'
            ? state.comparableHtml
            : String(state.html || '');
    }

    rebaseCurrentHistoryStateComparable() {
        const state = this.undoStack[this.undoStack.length - 1];
        if (!state) return false;

        const comparableHtml = this.getCurrentComparableHtml();
        if (this.getStateComparableHtml(state) === comparableHtml) {
            return false;
        }

        // History restoration deliberately installs the raw DOM snapshot first,
        // then rebuilds presentation-only UI (Prism spans, table wrappers, etc.).
        // Treat that normalized live DOM as another representation of this same
        // state. Otherwise the next Undo/Redo mistakes it for a user edit and
        // pushUndoState() clears the Redo stack.
        const previousByteSize = this.getStateByteSize(state);
        state.comparableHtml = comparableHtml === state.html ? null : comparableHtml;
        state.byteSize = (String(state.html || '').length * 2) +
            (typeof state.comparableHtml === 'string' ? state.comparableHtml.length * 2 : 0) +
            this.estimateSelectionBytes(state.selection) + this.estimateSelectionBytes(state.selectionBefore) +
            this.estimateSelectionBytes(state.caretAnchors);
        this.undoHistoryBytes += state.byteSize - previousByteSize;
        this.trimHistory();
        return true;
    }

    /**
     * `selection` belongs to this state. `selectionBefore` is where the change
     * that led to it began, in the DOM of the state before: Undo returns there.
     */
    createState(selection = this.saveSelection(), selectionBefore = null) {
        // getCleanedHTML can synchronize live checkbox attributes, so read the
        // restorable DOM only after producing the UI-independent comparison HTML.
        const comparableHtml = this.getCurrentComparableHtml();
        const html = this.internInlineDataUrls(this.editor.innerHTML);
        const caretAnchors = this.captureCaretAnchors();
        const storedComparableHtml = comparableHtml === html ? null : comparableHtml;
        return {
            html,
            comparableHtml: storedComparableHtml,
            selection,
            selectionBefore,
            caretAnchors,
            byteSize: (html.length * 2) +
                (storedComparableHtml ? storedComparableHtml.length * 2 : 0) +
                this.estimateSelectionBytes(selection) + this.estimateSelectionBytes(selectionBefore) +
                this.estimateSelectionBytes(caretAnchors)
        };
    }

    getStateByteSize(state) {
        if (!state) return 0;
        if (Number.isSafeInteger(state.byteSize) && state.byteSize >= 0) {
            return state.byteSize;
        }
        return (String(state.html || '').length * 2) +
            (typeof state.comparableHtml === 'string' ? state.comparableHtml.length * 2 : 0) +
            this.estimateSelectionBytes(state.selection) + this.estimateSelectionBytes(state.selectionBefore) +
            this.estimateSelectionBytes(state.caretAnchors);
    }

    resolvePastedImage(requestId, markdownPath, src) {
        if (!requestId || !markdownPath) return;
        const rewrite = (html, comparable) => {
            if (!html.includes(requestId)) return html;
            const template = document.createElement('template');
            template.innerHTML = html;
            let changed = false;
            template.content.querySelectorAll('img[data-mdw-image-import-id]').forEach(image => {
                if (image.getAttribute('data-mdw-image-import-id') !== requestId) return;
                image.setAttribute('src', comparable ? markdownPath : this.internInlineDataUrls(src));
                image.setAttribute('data-md-path', markdownPath);
                image.removeAttribute('data-mdw-image-import-id');
                changed = true;
            });
            return changed ? this.internInlineDataUrls(template.innerHTML) : html;
        };
        // File creation is an asynchronous normalization of the paste, not a
        // second user edit. Update snapshots on both sides of Undo/Redo so a
        // late response also works after the pasted image has been undone.
        for (const [stack, byteCounter] of [[this.undoStack, 'undoHistoryBytes'], [this.redoStack, 'redoHistoryBytes']]) {
            for (const state of stack) {
                const previousBytes = this.getStateByteSize(state);
                const originalHtml = state.html;
                const comparable = rewrite(state.comparableHtml ?? originalHtml, !!this.getComparableHtml);
                state.html = rewrite(originalHtml, false);
                state.comparableHtml = comparable === state.html ? null : comparable;
                state.byteSize = state.html.length * 2 +
                    (typeof state.comparableHtml === 'string' ? state.comparableHtml.length * 2 : 0) +
                    this.estimateSelectionBytes(state.selection) + this.estimateSelectionBytes(state.selectionBefore) +
                    this.estimateSelectionBytes(state.caretAnchors);
                this[byteCounter] += state.byteSize - previousBytes;
            }
        }
        this.trimHistory();
        this.pruneInlineDataUrlPool();
    }

    resolveImageSrc(requestId, resolvedSrc) {
        if (!requestId) return;
        const rewrite = (html) => {
            if (!html || !html.includes(requestId)) return html;
            const template = document.createElement('template');
            template.innerHTML = html;
            let changed = false;
            Array.from(template.content.querySelectorAll('img[data-image-resolve-id]')).forEach(image => {
                if (image.getAttribute('data-image-resolve-id') !== requestId) return;
                image.removeAttribute('data-image-resolve-id');
                if (resolvedSrc) {
                    image.setAttribute('src', this.internInlineDataUrls(resolvedSrc));
                }
                changed = true;
            });
            return changed ? this.internInlineDataUrls(template.innerHTML) : html;
        };
        // Asynchronous local-image resolution is view reconstruction, not a new
        // edit. Update saved snapshots so Undo/Redo never restores an unresolved
        // placeholder without a src attribute.
        for (const [stack, byteCounter] of [[this.undoStack, 'undoHistoryBytes'], [this.redoStack, 'redoHistoryBytes']]) {
            for (const state of stack) {
                const rewrittenHtml = rewrite(state.html);
                if (rewrittenHtml === state.html) continue;
                const previousBytes = this.getStateByteSize(state);
                const previousComparable = this.getComparableHtml
                    ? (state.comparableHtml ?? state.html)
                    : null;
                state.html = rewrittenHtml;
                if (this.getComparableHtml) {
                    state.comparableHtml = previousComparable === state.html ? null : previousComparable;
                }
                state.byteSize = state.html.length * 2 +
                    (typeof state.comparableHtml === 'string' ? state.comparableHtml.length * 2 : 0) +
                    this.estimateSelectionBytes(state.selection) + this.estimateSelectionBytes(state.selectionBefore) +
                    this.estimateSelectionBytes(state.caretAnchors);
                this[byteCounter] += state.byteSize - previousBytes;
            }
        }
        this.trimHistory();
        this.pruneInlineDataUrlPool();
    }

    clearRedoHistory({ prune = true } = {}) {
        const hadRedo = this.redoStack.length > 0;
        this.redoStack = [];
        this.redoHistoryBytes = 0;
        if (prune && hadRedo) {
            this.pruneInlineDataUrlPool();
        }
    }

    trimHistory() {
        let trimmed = false;
        while (
            (
                this.undoStack.length + this.redoStack.length > this.maxHistorySize ||
                this.undoHistoryBytes + this.redoHistoryBytes > this.maxHistoryBytes
            )
        ) {
            if (this.undoStack.length > 1) {
                const removedState = this.undoStack.shift();
                this.undoHistoryBytes -= this.getStateByteSize(removedState);
                trimmed = true;
                continue;
            }
            if (this.redoStack.length > 0) {
                const removedState = this.redoStack.shift();
                this.redoHistoryBytes -= this.getStateByteSize(removedState);
                trimmed = true;
                continue;
            }
            break;
        }
        this.undoHistoryBytes = Math.max(0, this.undoHistoryBytes);
        this.redoHistoryBytes = Math.max(0, this.redoHistoryBytes);
        if (trimmed) {
            this.pruneInlineDataUrlPool();
        }
    }

    pushUndoState(state, { clearRedo = true, deduplicate = true } = {}) {
        const latestState = this.undoStack[this.undoStack.length - 1];
        if (
            deduplicate &&
            latestState &&
            this.getStateComparableHtml(latestState) === this.getStateComparableHtml(state)
        ) {
            // selection is the anchor of the change that created this snapshot.
            // Moving the caret without changing HTML must not rewrite that anchor.
            return false;
        }

        let clearedRedo = false;
        if (clearRedo) {
            clearedRedo = this.redoStack.length > 0;
            this.clearRedoHistory({ prune: false });
        }
        this.undoStack.push(state);
        this.undoHistoryBytes += this.getStateByteSize(state);
        this.trimHistory();
        if (clearedRedo) {
            this.pruneInlineDataUrlPool();
        }
        return true;
    }

    /**
     * 現在の選択範囲を保存
     * @returns {Object|null} 選択範囲の情報、または選択がない場合null
     */
    saveSelection() {
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return null;

        return this.saveRange(selection.getRangeAt(0));
    }

    /**
     * 現在のSelectionを動かさず、指定Rangeを履歴用bookmarkへ変換する。
     * @param {Range|null} range
     * @returns {Object|null}
     */
    saveRange(range) {
        if (!range) return null;

        const isNodeInEditor = (node) => !!(
            node &&
            (
                node === this.editor ||
                (typeof this.editor.contains === 'function' && this.editor.contains(node))
            )
        );
        if (!isNodeInEditor(range.startContainer) || !isNodeInEditor(range.endContainer)) {
            return null;
        }
        
        const start = snapshotPosition(this.editor, range.startContainer, range.startOffset);
        const end = range.collapsed ? start : snapshotPosition(this.editor, range.endContainer, range.endOffset);
        if (!start.path || !end.path) return null;

        return {
            startPath: start.path,
            startOffset: start.offset,
            endPath: end.path,
            endOffset: end.offset,
            collapsed: range.collapsed
        };
    }

    isInCalloutFrame(savedSelection) {
        const node = savedSelection?.startPath?.reduce((parent, index) => parent?.childNodes?.[index], this.editor);
        return !!node?.classList?.contains('mdw-callout');
    }

    /**
     * 保存された選択範囲を復元
     * @param {Object|null} savedSelection - 保存された選択範囲の情報
     * @returns {boolean} 復元できた場合true
     */
    restoreSelection(savedSelection) {
        if (!savedSelection) return false;

        const selection = window.getSelection();
        if (!selection) return false;

        /**
         * パスからRangeの境界を取得。Undo/Redoでノードが消えた場合は、
         * 最も深くまで一致した祖先の最寄りオフセットを使う。
         */
        const getBoundaryByPath = (path, savedOffset) => {
            if (!Array.isArray(path)) return null;

            const isCharacterDataNode = (node) => !!(
                node &&
                (node.nodeType === 3 || node.nodeType === 4 || node.nodeType === 8)
            );
            const getMaxOffset = (node) => isCharacterDataNode(node)
                ? String(node.data ?? node.textContent ?? '').length
                : (node && node.childNodes ? node.childNodes.length : 0);
            const normalizedOffset = Number.isSafeInteger(savedOffset) && savedOffset >= 0
                ? savedOffset
                : 0;
            const childAt = (parent, index) => {
                for (const child of snapshotChildren(parent)) {
                    if (child.index === index && !child.isEmpty) return child.node;
                }
                return null;
            };
            let node = this.editor;

            for (const index of path) {
                if (!Number.isSafeInteger(index) || index < 0) {
                    return null;
                }
                // Syntax highlighting can flatten a saved SPAN > text path into one
                // text node. Keep the character offset instead of falling to its start.
                if (isCharacterDataNode(node)) {
                    return {
                        node,
                        offset: Math.min(normalizedOffset, getMaxOffset(node))
                    };
                }
                if (!node.childNodes) return null;
                const child = childAt(node, index);
                if (!child) {
                    return { node, offset: Math.min(index, node.childNodes.length) };
                }
                node = child;
            }

            if (!isCharacterDataNode(node)) {
                const next = childAt(node, normalizedOffset);
                return {
                    node,
                    offset: next ? Array.prototype.indexOf.call(node.childNodes, next) : getMaxOffset(node)
                };
            }
            let offset = normalizedOffset;
            while (isText(node) && offset > textLength(node) && isText(node.nextSibling)) {
                offset -= textLength(node);
                node = node.nextSibling;
            }
            return { node, offset: Math.min(offset, getMaxOffset(node)) };
        };

        try {
            const startBoundary = getBoundaryByPath(
                savedSelection.startPath,
                savedSelection.startOffset
            );
            const endBoundary = getBoundaryByPath(
                savedSelection.endPath,
                savedSelection.endOffset
            );

            if (!startBoundary || !endBoundary) return false;

            const range = document.createRange();
            range.setStart(startBoundary.node, startBoundary.offset);
            if (savedSelection.collapsed) {
                range.collapse(true);
            } else {
                range.setEnd(endBoundary.node, endBoundary.offset);
            }

            selection.removeAllRanges();
            selection.addRange(range);
            return true;
        } catch (error) {
            console.error('Error restoring selection:', error);
            return false;
        }
    }

    restoreHistorySelection(primarySelection, fallbackSelection) {
        if (primarySelection && this.restoreSelection(primarySelection)) {
            return true;
        }
        if (fallbackSelection && fallbackSelection !== primarySelection) {
            return this.restoreSelection(fallbackSelection);
        }
        return false;
    }

    focusEditorWithoutScrolling() {
        try {
            this.editor.focus({ preventScroll: true });
        } catch (e) {
            this.editor.focus();
        }
    }

    finishHistoryRestore(
        primarySelection,
        fallbackSelection,
        notifyCallback,
        afterSelectionRestoreCallback,
        preservedScrollTop = null
    ) {
        const restoreFocusAndSelection = () => {
            this.focusEditorWithoutScrolling();
            this.restoreHistorySelection(primarySelection, fallbackSelection);
            if (Number.isFinite(preservedScrollTop)) {
                // Replacing innerHTML and restoring a selection can make Chromium
                // drift upward inside the editor's large bottom padding. Keep the
                // previous viewport until the caret reveal performs the one needed
                // adjustment toward the actual change.
                this.editor.scrollTop = preservedScrollTop;
            }
        };

        try {
            if (notifyCallback) {
                notifyCallback();
            }
        } finally {
            this.rebaseCurrentHistoryStateComparable();
            // The normalization callback can rebuild nodes (notably syntax-highlighted
            // code), so apply the change anchor again after all synchronous DOM work.
            try {
                restoreFocusAndSelection();
            } finally {
                if (this.historyRestoreTimeout) {
                    clearTimeout(this.historyRestoreTimeout);
                }
                const pendingRestore = () => {
                    restoreFocusAndSelection();
                    if (afterSelectionRestoreCallback) {
                        // Reveal only after the final focus/selection pass. Calling it
                        // for both passes lets two layout phases fight over scrollTop.
                        afterSelectionRestoreCallback(preservedScrollTop);
                    }
                };
                this.pendingHistoryRestore = pendingRestore;
                this.historyRestoreTimeout = setTimeout(() => {
                    if (this.pendingHistoryRestore === pendingRestore) {
                        this.flushPendingHistoryRestore();
                    }
                }, 0);
            }
        }
    }

    /** Finish the last history caret restore before a new native edit starts. */
    flushPendingHistoryRestore() {
        const pendingRestore = this.pendingHistoryRestore;
        if (!pendingRestore) return false;
        this.pendingHistoryRestore = null;
        if (this.historyRestoreTimeout) {
            clearTimeout(this.historyRestoreTimeout);
            this.historyRestoreTimeout = null;
        }
        // Changing selection after compositionstart commits the first IME
        // character, so editor input entry points run this final pass first.
        pendingRestore();
        return true;
    }

    mapHistorySelectionToCurrentDom(primarySelection, fallbackSelection) {
        const restored = this.restoreHistorySelection(primarySelection, fallbackSelection);
        if (!restored) return null;

        // History bookmarks belong to the DOM snapshot that was edited. Once the
        // target HTML is installed, capture the successfully mapped position again
        // so later normalization/highlighting never reuses a source-DOM node path.
        return this.saveSelection();
    }

    takePendingSaveSelection() {
        if (this.saveStateTimeout) {
            clearTimeout(this.saveStateTimeout);
            this.saveStateTimeout = null;
        }
        const selection = this.getChangedSelection() || this.pendingSaveSelection;
        this.pendingSaveSelection = null;
        this.clearChangedSelection();
        return selection;
    }

    /**
     * Call this after an edit made by the editor itself. Redo returns to where
     * that edit left the caret, wherever it is by the time the edit is recorded.
     */
    trackCaretAfterChange() {
        if (this.isRestoringState) return;
        this.clearChangedSelection();
        // Some edits place the caret in the next frame.
        this.changedSelectionTimeout = setTimeout(() => {
            this.changedSelectionTimeout = null;
            this.changedSelection = this.saveSelection();
        }, 50);
    }

    getChangedSelection() {
        return this.changedSelectionTimeout === null ? this.changedSelection : this.saveSelection();
    }

    clearChangedSelection() {
        clearTimeout(this.changedSelectionTimeout);
        this.changedSelectionTimeout = null;
        this.changedSelection = null;
    }

    captureCurrentStateForHistory() {
        if (this.historyRestoreTimeout) {
            clearTimeout(this.historyRestoreTimeout);
            this.historyRestoreTimeout = null;
        }
        this.pendingHistoryRestore = null;
        const pendingSelection = this.takePendingSaveSelection();
        const liveSelection = this.saveSelection();
        const latestState = this.undoStack[this.undoStack.length - 1];

        const currentComparableHtml = this.getCurrentComparableHtml();
        if (
            !latestState ||
            this.getStateComparableHtml(latestState) !== currentComparableHtml
        ) {
            const changeSelection = pendingSelection || this.pendingChangeSelection || liveSelection;
            this.pushUndoState(this.createState(changeSelection, this.pendingChangeSelection));
        }

        this.pendingChangeSelection = null;
        return liveSelection;
    }

    /**
     * 現在のエディタ状態をUndoスタックに保存
     */
    saveState() {
        this.beginChangeAtSelection(null);
    }

    /**
     * 指定位置で始まるプログラム編集の変更前状態を保存する。
     * @param {Object|null} changeSelection
     */
    beginChangeAtSelection(changeSelection) {
        if (this.isRestoringState || this.checkpointHold !== null) {
            return;
        }

        const liveSelection = this.saveSelection();
        const pendingSelection = this.takePendingSaveSelection();
        this.pushUndoState(this.createState(
            pendingSelection || this.pendingChangeSelection || liveSelection,
            this.pendingChangeSelection
        ));
        // saveState() is the pre-change API used by toolbar, table and keyboard
        // operations. First it commits any preceding programmatic change above;
        // then it keeps this operation's location until its new HTML is captured.
        this.pendingChangeSelection = changeSelection || liveSelection;
    }

    /**
     * 変更後のDOMを即座に履歴へ確定する。
     * @param {Object} options
     * @param {boolean} options.preferLiveSelection - 変更前保存を伴わない操作ではtrue
     * @param {Object|null} options.changeSelection - 非同期編集などの明示的な変更位置
     */
    commitStateAfterChange({ preferLiveSelection = false, changeSelection = null } = {}) {
        if (this.isRestoringState) return;

        this.releaseCheckpoints();
        const liveSelection = this.saveSelection();
        const pendingSelection = this.takePendingSaveSelection();
        const resolvedChangeSelection = changeSelection || (
            preferLiveSelection
                ? liveSelection
                : (pendingSelection || this.pendingChangeSelection || liveSelection)
        );
        this.pushUndoState(this.createState(resolvedChangeSelection, changeSelection || this.pendingChangeSelection));
        this.pendingChangeSelection = null;
    }

    /**
     * 読み込み直後の基準状態を保存する。次の変更用アンカーは作らない。
     */
    seedState() {
        if (this.isRestoringState) return;

        this.takePendingSaveSelection();
        this.pendingChangeSelection = null;
        this.pushUndoState(this.createState(this.saveSelection()));
    }

    /**
     * デバウンス付きで状態を保存（テキスト入力用）
     */
    /**
     * Push now the state that a pending saveStateDebounced() would push later.
     * Call it when IME composition starts: from then on the DOM holds
     * uncommitted text, which the timer would otherwise record as an undo step.
     * @returns {boolean} Whether a state was pushed.
     */
    flushDebouncedState() {
        if (!this.saveStateTimeout || this.isRestoringState) return false;
        const pendingSelection = this.takePendingSaveSelection();
        const pushed = this.pushUndoState(this.createState(pendingSelection, this.pendingChangeSelection));
        if (pushed) {
            this.pendingChangeSelection = null;
        }
        return pushed;
    }

    saveStateDebounced() {
        if (this.isRestoringState) return;

        this.releaseCheckpoints();
        // Capture the caret at input time. Waiting 500ms must not let a later click
        // replace the edit anchor with an unrelated location.
        this.pendingSaveSelection = this.saveSelection();
        this.clearChangedSelection();
        if (this.saveStateTimeout) {
            clearTimeout(this.saveStateTimeout);
        }
        
        this.saveStateTimeout = setTimeout(() => {
            const pendingSelection = this.takePendingSaveSelection();
            const pushed = this.pushUndoState(this.createState(pendingSelection, this.pendingChangeSelection));
            if (pushed) {
                this.pendingChangeSelection = null;
            }
        }, 500); // 最後の入力から0.5秒後に状態を保存
    }

    /**
     * Undo操作を実行
     * @param {Function} notifyCallback - 変更を通知するコールバック
     * @param {Function} afterSelectionRestoreCallback - 変更箇所を表示するコールバック
     */
    performUndo(notifyCallback, afterSelectionRestoreCallback) {
        const liveSelection = this.captureCurrentStateForHistory();
        const preservedScrollTop = Number.isFinite(this.editor.scrollTop)
            ? this.editor.scrollTop
            : null;
        
        // undoStackが空、または1つしかない場合は何もしない
        if (this.undoStack.length <= 1) {
            return false;
        }

        this.isRestoringState = true;
        try {
            // 現在の状態（undoStackの最後）をRedoスタックに移動
            const currentState = this.undoStack.pop();
            this.undoHistoryBytes -= this.getStateByteSize(currentState);
            this.redoStack.push(currentState);
            this.redoHistoryBytes += this.getStateByteSize(currentState);
            
            // Undoスタックから前の状態を復元
            const state = this.undoStack[this.undoStack.length - 1];
            const fallbackSelection = state.selection || liveSelection;
            this.editor.innerHTML = this.expandInlineDataUrls(state.html);
            // With a callout's title selected, the caret is outside its text.
            const changeSelection = this.isInCalloutFrame(currentState.selectionBefore)
                ? currentState.selection
                : currentState.selectionBefore || currentState.selection;
            this.restoreCaretAnchors(state.caretAnchors);
            // Some normalization steps inspect the active caret, so restore once before
            // the callback. Save that mapped target-DOM position for all later restores.
            const mappedSelection = this.mapHistorySelectionToCurrentDom(
                changeSelection,
                fallbackSelection
            );

            this.finishHistoryRestore(
                mappedSelection || changeSelection,
                fallbackSelection,
                notifyCallback,
                afterSelectionRestoreCallback,
                preservedScrollTop
            );
        } finally {
            this.isRestoringState = false;
        }
        return true;
    }

    /**
     * Redo操作を実行
     * @param {Function} notifyCallback - 変更を通知するコールバック
     * @param {Function} afterSelectionRestoreCallback - 変更箇所を表示するコールバック
     */
    performRedo(notifyCallback, afterSelectionRestoreCallback) {
        // A new unsaved DOM state invalidates Redo even when it came from a
        // programmatic edit that did not schedule the normal debounce.
        const liveSelection = this.captureCurrentStateForHistory();
        const preservedScrollTop = Number.isFinite(this.editor.scrollTop)
            ? this.editor.scrollTop
            : null;
        
        if (this.redoStack.length === 0) return false;

        this.isRestoringState = true;
        try {
            // Redoスタックから状態を復元
            const previousState = this.undoStack[this.undoStack.length - 1];
            const state = this.redoStack.pop();
            this.redoHistoryBytes -= this.getStateByteSize(state);
            this.undoStack.push(state);
            this.undoHistoryBytes += this.getStateByteSize(state);
            const changeSelection = state.selection;
            const fallbackSelection = (previousState && previousState.selection) || liveSelection;
            this.editor.innerHTML = this.expandInlineDataUrls(state.html);
            this.restoreCaretAnchors(state.caretAnchors);
            const mappedSelection = this.mapHistorySelectionToCurrentDom(
                changeSelection,
                fallbackSelection
            );

            this.finishHistoryRestore(
                mappedSelection || changeSelection,
                fallbackSelection,
                notifyCallback,
                afterSelectionRestoreCallback,
                preservedScrollTop
            );
        } finally {
            this.isRestoringState = false;
        }
        return true;
    }

    /**
     * 外部更新（VS Code側Undo/Redoや保存時フォーマッタ等）に履歴を同期する。
     * 既存スタック内のスナップショットと一致すれば現在位置を移動し、
     * 一致しなければ履歴を破棄せず新しいステップとして追加する。
     */
    syncExternalUpdate() {
        if (this.historyRestoreTimeout) {
            clearTimeout(this.historyRestoreTimeout);
            this.historyRestoreTimeout = null;
        }
        this.pendingHistoryRestore = null;
        this.takePendingSaveSelection();
        this.pendingChangeSelection = null;

        const nextState = this.createState(this.saveSelection());
        const nextComparable = this.getStateComparableHtml(nextState);

        if (this.undoStack.length === 0) {
            this.pushUndoState(nextState, { clearRedo: true, deduplicate: false });
            return 'seeded';
        }

        const replaceTopUndoState = () => {
            const top = this.undoStack[this.undoStack.length - 1];
            const previousBytes = this.getStateByteSize(top);
            top.html = nextState.html;
            top.comparableHtml = nextState.comparableHtml;
            top.caretAnchors = nextState.caretAnchors;
            top.byteSize = this.getStateByteSize(nextState);
            this.undoHistoryBytes += top.byteSize - previousBytes;
            this.trimHistory();
        };

        const latestState = this.undoStack[this.undoStack.length - 1];
        if (this.getStateComparableHtml(latestState) === nextComparable) {
            replaceTopUndoState();
            return 'unchanged';
        }

        for (let i = this.undoStack.length - 2; i >= 0; i--) {
            if (this.getStateComparableHtml(this.undoStack[i]) === nextComparable) {
                while (this.undoStack.length - 1 > i) {
                    const popped = this.undoStack.pop();
                    const bytes = this.getStateByteSize(popped);
                    this.undoHistoryBytes -= bytes;
                    this.redoStack.push(popped);
                    this.redoHistoryBytes += bytes;
                }
                replaceTopUndoState();
                return 'undo';
            }
        }

        for (let i = this.redoStack.length - 1; i >= 0; i--) {
            if (this.getStateComparableHtml(this.redoStack[i]) === nextComparable) {
                while (this.redoStack.length > i) {
                    const popped = this.redoStack.pop();
                    const bytes = this.getStateByteSize(popped);
                    this.redoHistoryBytes -= bytes;
                    this.undoStack.push(popped);
                    this.undoHistoryBytes += bytes;
                }
                replaceTopUndoState();
                return 'redo';
            }
        }

        this.pushUndoState(nextState, { clearRedo: true, deduplicate: false });
        return 'pushed';
    }

    /**
     * 履歴をクリア
     */
    clearHistory() {
        if (this.saveStateTimeout) {
            clearTimeout(this.saveStateTimeout);
            this.saveStateTimeout = null;
        }
        if (this.historyRestoreTimeout) {
            clearTimeout(this.historyRestoreTimeout);
            this.historyRestoreTimeout = null;
        }
        this.pendingHistoryRestore = null;
        this.pendingSaveSelection = null;
        this.pendingChangeSelection = null;
        this.clearChangedSelection();
        this.undoStack = [];
        this.redoStack = [];
        this.undoHistoryBytes = 0;
        this.redoHistoryBytes = 0;
        this.inlineDataUrlPool.clear();
        this.inlineDataUrlToToken.clear();
    }
}

// Made with Bob
