// @ts-nocheck

const NON_EMPTY_CONTENT_SELECTOR =
    'img,hr,table,pre,ul,ol,input,blockquote,[data-mdw-math],[data-mdw-footnote-ref],[data-mdw-opaque-source],[data-mdw-toc]';

function isEditorUiNode(node) {
    return !!(node && node.nodeType === 1 && (
        node.getAttribute('data-exclude-from-markdown') === 'true' ||
        node.getAttribute('aria-hidden') === 'true' ||
        node.classList?.contains('md-table-insert-line')
    ));
}

function isEmptyBlockElement(element) {
    if (!element || element.nodeType !== 1) return false;
    const text = (element.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '');
    return text === '' && !element.querySelector(NON_EMPTY_CONTENT_SELECTOR);
}

function isPlainDirectParagraph(editor, node) {
    if (!node || node.nodeType !== 1 || node.parentNode !== editor) return false;
    if (node.tagName === 'P') {
        return !node.hasAttribute('data-mdw-opaque-source') &&
            !node.hasAttribute('data-mdw-footnote-definition') &&
            !node.hasAttribute('data-mdw-toc') &&
            !node.hasAttribute('data-mdw-callout');
    }
    if (node.tagName === 'DIV') {
        return node.attributes.length === 0;
    }
    return false;
}

function isFrontMatterBlock(node) {
    if (!node || node.nodeType !== 1 || node.tagName !== 'PRE') return false;
    const format = node.getAttribute('data-mdw-front-matter');
    if (format === 'yaml' || format === 'toml') return true;
    return node.getAttribute('data-mdw-opaque-kind') === 'front-matter';
}

function isEmptyCodeGap(node) {
    return !!(node && node.nodeType === 1 &&
        node.getAttribute('data-mdw-code-gap') === 'true' &&
        isEmptyBlockElement(node));
}

function getDirectEditorChild(editor, node) {
    let current = node;
    while (current && current !== editor) {
        if (current.parentNode === editor) return current;
        current = current.parentNode;
    }
    return null;
}

function isWhitespaceOnlyTextNode(node) {
    return !!(node && node.nodeType === 3 &&
        (node.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') === '');
}

function isEditorEffectivelyEmpty(editor) {
    for (const child of Array.from(editor.childNodes || [])) {
        if (isEditorUiNode(child) || isWhitespaceOnlyTextNode(child)) continue;
        if (child.nodeType === 1 && child.tagName === 'BR') continue;
        if (isPlainDirectParagraph(editor, child) && isEmptyBlockElement(child)) continue;
        return false;
    }
    return true;
}

function firstContentChild(editor) {
    for (const child of Array.from(editor.childNodes || [])) {
        if (isEditorUiNode(child) || isWhitespaceOnlyTextNode(child)) continue;
        if (isEmptyCodeGap(child)) continue;
        return child;
    }
    return null;
}

export function findLeadingFrontMatterBlock(editor) {
    if (!editor) return null;
    const first = firstContentChild(editor);
    return isFrontMatterBlock(first) ? first : null;
}

/**
 * Parse a YAML (`---` ... `---`/`...`) or TOML (`+++` ... `+++`) front matter
 * block from the start of pasted plain text. Returns null if the text does not
 * start with a complete front matter block.
 */
export function parseLeadingFrontMatterText(rawText) {
    if (typeof rawText !== 'string' || rawText === '') return null;
    const normalized = rawText.replace(/\r\n?/g, '\n');
    const match =
        normalized.match(/^\uFEFF?(---)[ \t]*\n([\s\S]*?\n)?(---|\.\.\.)[ \t]*(?:\n|$)/) ||
        normalized.match(/^\uFEFF?(\+\+\+)[ \t]*\n([\s\S]*?\n)?(\+\+\+)[ \t]*(?:\n|$)/);
    if (!match) return null;
    const open = match[1];
    const close = match[3];
    return {
        format: open === '+++' ? 'toml' : 'yaml',
        close,
        body: match[2] ?? '',
        remaining: normalized.slice(match[0].length)
    };
}

/**
 * Return true when `node` sits on the very first top-level line of `editor`
 * with no preceding content, no enclosing quote/list/heading/table/callout/footnote,
 * and no existing leading front matter block.
 */
export function isAtDocumentStartLineForFrontMatter(editor, node) {
    if (!editor || !node || !editor.contains(node)) return false;
    if (findLeadingFrontMatterBlock(editor)) return false;

    const element = node.nodeType === 1 ? node : node.parentElement;
    if (!element || !editor.contains(element)) return false;
    if (element.closest('pre, code, td, th, li, blockquote, h1, h2, h3, h4, h5, h6, [data-mdw-callout], [data-mdw-footnote-definition], [data-mdw-toc], [contenteditable="false"]')) {
        return false;
    }

    const directChild = getDirectEditorChild(editor, node);
    if (!directChild) return false;
    if (directChild.nodeType === 1 && !isPlainDirectParagraph(editor, directChild)) {
        return false;
    }

    // Nothing meaningful may precede this first block in editor.
    for (let sibling = directChild.previousSibling; sibling; sibling = sibling.previousSibling) {
        if (isEditorUiNode(sibling) || isWhitespaceOnlyTextNode(sibling) || isEmptyCodeGap(sibling)) {
            continue;
        }
        return false;
    }

    // Nothing meaningful (including a preceding <br> line break) may precede
    // `node` inside the first block itself.
    let current = node;
    while (current && current !== directChild) {
        for (let prev = current.previousSibling; prev; prev = prev.previousSibling) {
            if (isEditorUiNode(prev) || isWhitespaceOnlyTextNode(prev)) continue;
            return false;
        }
        current = current.parentNode;
    }

    return true;
}

function compareDomPositions(root, containerA, offsetA, containerB, offsetB) {
    const pathOf = (node, offset) => {
        const chain = [];
        let cur = node;
        while (cur && cur !== root) {
            const parent = cur.parentNode;
            if (!parent) return null;
            chain.push(Array.prototype.indexOf.call(parent.childNodes, cur));
            cur = parent;
        }
        if (cur !== root) return null;
        chain.reverse();
        chain.push(offset);
        return chain;
    };
    const a = pathOf(containerA, offsetA);
    const b = pathOf(containerB, offsetB);
    if (!a || !b) return null;
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
        if (a[i] !== b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
}

export function isPositionBeforeLeadingFrontMatter(editor, frontMatter, container, offset) {
    if (!editor || !frontMatter || frontMatter.parentNode !== editor || !container) return false;
    const fmIndex = Array.prototype.indexOf.call(editor.childNodes, frontMatter);
    if (fmIndex < 0) return false;

    if (container === frontMatter) {
        const code = frontMatter.querySelector('code');
        const codeIndex = code ? Array.prototype.indexOf.call(frontMatter.childNodes, code) : -1;
        return codeIndex < 0 ? offset === 0 : offset <= codeIndex;
    }

    const cmp = compareDomPositions(editor, container, offset, editor, fmIndex);
    return cmp !== null && cmp <= 0;
}

export function isRangeBeforeLeadingFrontMatter(editor, frontMatter, range) {
    if (!editor || !frontMatter || !range) return false;
    if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return false;
    const startBefore = isPositionBeforeLeadingFrontMatter(editor, frontMatter, range.startContainer, range.startOffset);
    if (!startBefore) return false;
    if (range.collapsed) return true;
    return isPositionBeforeLeadingFrontMatter(editor, frontMatter, range.endContainer, range.endOffset);
}

function getNodeTextWithLineBreaks(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.textContent || '';
    if (node.nodeType !== 1 && node.nodeType !== 11) return '';
    if (node.nodeType === 1) {
        if (node.getAttribute?.('data-exclude-from-markdown') === 'true' ||
            node.getAttribute?.('aria-hidden') === 'true') {
            return '';
        }
        if (node.tagName === 'BR') return '\n';
    }
    let out = '';
    for (let child = node.firstChild; child; child = child.nextSibling) {
        out += getNodeTextWithLineBreaks(child);
    }
    return out;
}

function fragmentHasMeaningfulContent(fragment) {
    if (!fragment) return false;
    for (let child = fragment.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) {
            if ((child.textContent || '').replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') !== '') {
                return true;
            }
            continue;
        }
        if (child.nodeType !== 1) continue;
        if (child.getAttribute?.('data-exclude-from-markdown') === 'true' ||
            child.getAttribute?.('aria-hidden') === 'true' ||
            child.classList?.contains('md-table-insert-line') ||
            child.tagName === 'BR') {
            continue;
        }
        if (child.tagName === 'IMG' || child.tagName === 'HR' || child.tagName === 'TABLE' ||
            child.tagName === 'PRE' || child.tagName === 'INPUT' ||
            child.getAttribute?.('data-mdw-toc') === 'true' ||
            child.hasAttribute?.('data-mdw-math') ||
            child.hasAttribute?.('data-mdw-opaque-source')) {
            return true;
        }
        if (fragmentHasMeaningfulContent(child)) return true;
    }
    return false;
}

export function isEmptyFrontMatterBlock(pre) {
    if (!pre || pre.nodeType !== 1 || pre.tagName !== 'PRE' || !pre.hasAttribute('data-mdw-front-matter')) {
        return false;
    }
    const code = pre.querySelector('code');
    if (!code) return true;
    const text = getNodeTextWithLineBreaks(code).replace(/[\u200B\u2060\uFEFF]/g, '');
    return text.trim() === '';
}

function getTextAndOffsetInCode(code, targetContainer, targetOffset) {
    if (!code) return { text: '', offset: -1 };
    let text = '';
    let foundOffset = -1;

    const visit = (node) => {
        if (node.nodeType === 3) {
            const value = node.textContent || '';
            if (node === targetContainer && foundOffset < 0) {
                const clamped = Math.max(0, Math.min(targetOffset, value.length));
                foundOffset = text.length + clamped;
            }
            text += value;
            return;
        }
        if (node.nodeType !== 1) return;
        if (node !== code && (
            node.getAttribute?.('data-exclude-from-markdown') === 'true' ||
            node.getAttribute?.('aria-hidden') === 'true'
        )) {
            return;
        }
        if (node.tagName === 'BR') {
            if (node === targetContainer && foundOffset < 0) {
                foundOffset = text.length;
            }
            text += '\n';
            return;
        }
        const children = Array.from(node.childNodes || []);
        for (let i = 0; i < children.length; i++) {
            if (node === targetContainer && i === targetOffset && foundOffset < 0) {
                foundOffset = text.length;
            }
            visit(children[i]);
        }
        if (node === targetContainer && targetOffset >= children.length && foundOffset < 0) {
            foundOffset = text.length;
        }
    };

    visit(code);
    return { text, offset: foundOffset };
}

function hasMeaningfulContentAfterFrontMatter(editor, fmIndex, endContainer, endOffset) {
    const doc = editor.ownerDocument || document;
    try {
        const followingRange = doc.createRange();
        if (typeof followingRange.cloneContents === 'function') {
            followingRange.setStart(editor, fmIndex + 1);
            followingRange.setEnd(endContainer, endOffset);
            return fragmentHasMeaningfulContent(followingRange.cloneContents());
        }
    } catch (_e) {
        // Fall through to DOM-order walk.
    }

    // Fallback for minimal Range implementations (e.g. Domino unit tests).
    let found = false;
    const visit = (node) => {
        if (found) return false;
        if (node.nodeType === 3) {
            const cmpEnd = compareDomPositions(editor, node, 0, endContainer, endOffset);
            if (cmpEnd !== null && cmpEnd >= 0) return true;
            const raw = node === endContainer
                ? (node.textContent || '').slice(0, endOffset)
                : (node.textContent || '');
            if (raw.replace(/[\u200B\u2060\uFEFF\u00A0\s]/g, '') !== '') {
                found = true;
            }
            return node === endContainer;
        }
        if (node.nodeType !== 1) return false;
        if (node.getAttribute?.('data-exclude-from-markdown') === 'true' ||
            node.getAttribute?.('aria-hidden') === 'true' ||
            node.classList?.contains('md-table-insert-line') ||
            node.tagName === 'BR') {
            return false;
        }
        const cmpNodeStart = compareDomPositions(editor, node, 0, endContainer, endOffset);
        if (cmpNodeStart !== null && cmpNodeStart >= 0) return true;
        if (node.tagName === 'IMG' || node.tagName === 'HR' || node.tagName === 'TABLE' ||
            node.tagName === 'PRE' || node.tagName === 'INPUT' ||
            node.getAttribute?.('data-mdw-toc') === 'true' ||
            node.hasAttribute?.('data-mdw-math') ||
            node.hasAttribute?.('data-mdw-opaque-source')) {
            found = true;
            return true;
        }
        const children = Array.from(node.childNodes || []);
        const limit = node === endContainer ? Math.min(endOffset, children.length) : children.length;
        for (let i = 0; i < limit; i++) {
            if (visit(children[i])) return true;
        }
        return node === endContainer;
    };

    const topChildren = Array.from(editor.childNodes || []);
    for (let i = fmIndex + 1; i < topChildren.length; i++) {
        if (visit(topChildren[i])) break;
    }
    return found;
}

/**
 * Determine whether a non-collapsed deletion range covers the entire leading
 * front matter block (either by itself or together with following body content).
 */
export function getFrontMatterRangeDeletePlan(editor, range) {
    if (!editor || !range || range.collapsed) return null;
    if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return null;

    const frontMatter = findLeadingFrontMatterBlock(editor);
    if (!frontMatter || frontMatter.parentNode !== editor) return null;

    const fmIndex = Array.prototype.indexOf.call(editor.childNodes, frontMatter);
    if (fmIndex < 0) return null;

    const code = frontMatter.querySelector('code');

    let startsAtOrBeforeFrontMatter = isPositionBeforeLeadingFrontMatter(
        editor,
        frontMatter,
        range.startContainer,
        range.startOffset
    );
    if (!startsAtOrBeforeFrontMatter && code &&
        (range.startContainer === code || code.contains(range.startContainer))) {
        const { text, offset } = getTextAndOffsetInCode(code, range.startContainer, range.startOffset);
        if (offset >= 0) {
            const beforeText = text.slice(0, offset).replace(/[\u200B\u2060\uFEFF]/g, '');
            startsAtOrBeforeFrontMatter = beforeText === '';
        }
    }
    if (!startsAtOrBeforeFrontMatter) return null;

    const endVsAfterFm = compareDomPositions(editor, range.endContainer, range.endOffset, editor, fmIndex + 1);
    if (endVsAfterFm !== null && endVsAfterFm >= 0) {
        if (endVsAfterFm === 0) {
            return { frontMatter, mode: 'whole-block' };
        }
        if (!hasMeaningfulContentAfterFrontMatter(editor, fmIndex, range.endContainer, range.endOffset)) {
            return { frontMatter, mode: 'whole-block' };
        }
        return {
            frontMatter,
            mode: 'block-and-following',
            endContainer: range.endContainer,
            endOffset: range.endOffset
        };
    }

    // Range ends inside frontMatter itself.
    if (frontMatter.getAttribute('data-front-matter-collapsed') === 'true') {
        if (range.endContainer === frontMatter && range.endOffset >= frontMatter.childNodes.length) {
            return { frontMatter, mode: 'whole-block' };
        }
        return null;
    }

    if (!code) {
        return { frontMatter, mode: 'whole-block' };
    }

    if (range.endContainer === frontMatter) {
        const codeIndex = Array.prototype.indexOf.call(frontMatter.childNodes, code);
        return codeIndex >= 0 && range.endOffset > codeIndex
            ? { frontMatter, mode: 'whole-block' }
            : null;
    }

    if (range.endContainer !== code && !code.contains(range.endContainer)) {
        return null;
    }

    const { text, offset } = getTextAndOffsetInCode(code, range.endContainer, range.endOffset);
    if (offset < 0) return null;
    let afterText = text.slice(offset).replace(/[\u200B\u2060\uFEFF]/g, '');
    // Code blocks keep one trailing placeholder newline; ignore that single sentinel.
    if (afterText.endsWith('\n')) {
        afterText = afterText.slice(0, -1);
    }
    if (afterText === '') {
        return { frontMatter, mode: 'whole-block' };
    }

    return null;
}

export function placeCaretAtFrontMatterStart(editor, frontMatter, selection, options = {}) {
    if (!editor || !frontMatter || !selection) return false;
    if (frontMatter.hasAttribute('data-mdw-opaque-source')) {
        if (typeof options.selectOpaqueBlock === 'function') {
            return !!options.selectOpaqueBlock(frontMatter);
        }
        const doc = editor.ownerDocument || document;
        const range = doc.createRange();
        range.selectNode(frontMatter);
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
    }
    if (frontMatter.getAttribute('data-front-matter-collapsed') === 'true') {
        if (typeof options.focusCollapsedToggle === 'function') {
            return !!options.focusCollapsedToggle(frontMatter);
        }
        const toggle = frontMatter.querySelector('.front-matter-toggle');
        if (toggle && typeof toggle.focus === 'function') {
            toggle.focus({ preventScroll: true });
            selection.removeAllRanges();
            return true;
        }
    }
    const code = frontMatter.querySelector('code');
    if (!code) return false;
    const doc = editor.ownerDocument || document;
    const range = doc.createRange();
    const walkFirstText = (node) => {
        for (let child = node.firstChild; child; child = child.nextSibling) {
            if (child.nodeType === 3) return child;
            if (child.nodeType === 1) {
                const found = walkFirstText(child);
                if (found) return found;
            }
        }
        return null;
    };
    const firstText = walkFirstText(code);
    range.setStart(firstText || code, 0);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
}

/**
 * Keep the caret from sitting before a leading front matter block (for example
 * after clicking in top padding or pressing Cmd+Up / Ctrl+Home).
 */
export function normalizeCaretAboveFrontMatter(editor, selection, options = {}) {
    if (!editor || !selection || !selection.rangeCount) return false;
    const frontMatter = findLeadingFrontMatterBlock(editor);
    if (!frontMatter) return false;
    const range = selection.getRangeAt(0);
    if (!isRangeBeforeLeadingFrontMatter(editor, frontMatter, range)) return false;
    return placeCaretAtFrontMatterStart(editor, frontMatter, selection, options);
}

/**
 * Prevent typing, pasting, or inserting content strictly before a leading
 * front matter block, redirecting the caret into the front matter block.
 */
export function handleBeforeInputAboveFrontMatter(editor, event, selection, options = {}) {
    if (!editor || !event) return false;
    const frontMatter = findLeadingFrontMatterBlock(editor);
    if (!frontMatter) return false;
    const targetRanges = typeof event.getTargetRanges === 'function' ? event.getTargetRanges() : null;
    const range = (targetRanges && targetRanges.length > 0 ? targetRanges[0] : null) ||
        (selection && selection.rangeCount ? selection.getRangeAt(0) : null);
    if (!range) return false;
    const normalizedRange = {
        startContainer: range.startContainer,
        startOffset: range.startOffset,
        endContainer: range.endContainer,
        endOffset: range.endOffset,
        collapsed: range.startContainer === range.endContainer && range.startOffset === range.endOffset
    };
    if (!isRangeBeforeLeadingFrontMatter(editor, frontMatter, normalizedRange)) return false;
    event.preventDefault();
    event.stopPropagation();
    if (selection) {
        placeCaretAtFrontMatterStart(editor, frontMatter, selection, options);
    }
    return true;
}

export function extractFrontMatterPreviewKeys(source, format = 'yaml') {
    const text = String(source || '').replace(/\r\n?/g, '\n');
    const keys = [];
    const seen = new Set();
    const addKey = (raw) => {
        const cleaned = String(raw || '').trim();
        if (!cleaned || seen.has(cleaned)) return;
        seen.add(cleaned);
        keys.push(cleaned);
    };

    if (format === 'toml') {
        let inSection = false;
        for (const line of text.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const sectionMatch = trimmed.match(/^\[+\s*([^\[\]]+?)\s*\]+(?:\s*#.*)?$/);
            if (sectionMatch) {
                inSection = true;
                const firstSegment = sectionMatch[1].split('.')[0].trim().replace(/^["']|["']$/g, '');
                addKey(firstSegment);
                continue;
            }
            if (inSection || /^[ \t]/.test(line)) continue;
            const quotedMatch = line.match(/^(?:"((?:[^"\\]|\\.)+)"|'([^']+)')\s*=/);
            if (quotedMatch) {
                addKey(quotedMatch[1] ?? quotedMatch[2]);
                continue;
            }
            const bareMatch = line.match(/^([A-Za-z0-9_-]+)\s*=/);
            if (bareMatch) {
                addKey(bareMatch[1]);
            }
        }
        return keys;
    }

    for (const line of text.split('\n')) {
        if (!line || /^[ \t]/.test(line)) continue;
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#') || trimmed === '---' || trimmed === '...') continue;
        if (trimmed.startsWith('- ')) continue;
        const quotedMatch = line.match(/^(?:"((?:[^"\\]|\\.)+)"|'((?:[^']|'')+)')\s*:(?:\s|$)/);
        if (quotedMatch) {
            const raw = quotedMatch[1] !== undefined
                ? quotedMatch[1].replace(/\\(["\\])/g, '$1')
                : quotedMatch[2].replace(/''/g, "'");
            addKey(raw);
            continue;
        }
        const bareMatch = line.match(/^([^:#][^:]*?)\s*:(?:\s|$)/);
        if (bareMatch) {
            addKey(bareMatch[1]);
        }
    }
    return keys;
}

export function formatFrontMatterPreviewSummary(source, format = 'yaml', maxKeys = 6) {
    const keys = extractFrontMatterPreviewKeys(source, format);
    if (keys.length === 0) return '';
    if (keys.length <= maxKeys) return keys.join(', ');
    return `${keys.slice(0, maxKeys).join(', ')} +${keys.length - maxKeys}`;
}

/**
 * Compute the result of pressing Ctrl+K on an empty line inside front matter.
 * Deletes that empty line and moves the caret up one line (to the end of the
 * preceding line), or keeps offset 0 when deleting an empty first line.
 * Returns null when the caret is not on an empty line.
 */
export function computeFrontMatterCtrlKEmptyLineRemoval(rawText, cursorOffset) {
    const text = String(rawText || '').replace(/\r\n?/g, '\n');
    const hasTrailingNewline = text.endsWith('\n');
    const rawLines = text.split('\n');
    const editableLines = hasTrailingNewline && rawLines.length > 1
        ? rawLines.slice(0, -1)
        : rawLines;
    if (editableLines.length === 0) return null;

    const clampedOffset = Math.max(0, Math.min(Number(cursorOffset) || 0, text.length));
    let offset = 0;
    let lineIndex = editableLines.length - 1;
    for (let i = 0; i < editableLines.length; i++) {
        const lineEnd = offset + editableLines[i].length;
        if (clampedOffset <= lineEnd) {
            lineIndex = i;
            break;
        }
        offset = lineEnd + 1;
    }

    const currentLine = editableLines[lineIndex] || '';
    if (currentLine.replace(/[\u200B\u2060\uFEFF]/g, '') !== '') {
        return null;
    }

    if (editableLines.length === 1) {
        return {
            changed: false,
            text: '\n',
            caretOffset: 0
        };
    }

    const nextLines = editableLines.slice(0, lineIndex).concat(editableLines.slice(lineIndex + 1));
    const nextText = nextLines.join('\n') + '\n';
    let caretOffset = 0;
    if (lineIndex > 0) {
        const targetLineIndex = lineIndex - 1;
        let targetStart = 0;
        for (let i = 0; i < targetLineIndex; i++) {
            targetStart += nextLines[i].length + 1;
        }
        caretOffset = targetStart + nextLines[targetLineIndex].length;
    }
    return {
        changed: true,
        text: nextText,
        caretOffset
    };
}

/**
 * When Ctrl+K is pressed on an empty line inside front matter, remove that
 * empty line and move the caret up one line (to the end of the preceding line),
 * or to offset 0 when removing a leading empty line.
 * Returns null if the cursor is not on an empty line.
 */
export function computeFrontMatterCtrlKEmptyLineDeletion(rawText, cursorOffset) {
    const text = String(rawText || '');
    const hasTrailingNewline = text.endsWith('\n');
    const body = hasTrailingNewline ? text.slice(0, -1) : text;
    const contentLines = body.split('\n');
    const rawLines = text.split('\n');

    let lineIndex = 0;
    let offset = 0;
    let found = false;
    for (let i = 0; i < rawLines.length; i++) {
        const lineEnd = offset + rawLines[i].length;
        if (cursorOffset <= lineEnd) {
            lineIndex = i;
            found = true;
            break;
        }
        offset = lineEnd + 1;
    }
    if (!found) {
        lineIndex = rawLines.length - 1;
    }
    if (lineIndex >= contentLines.length) {
        lineIndex = contentLines.length - 1;
    }

    const currentLine = contentLines[lineIndex] ?? '';
    if (currentLine.replace(/[\u200B\u2060\uFEFF]/g, '') !== '') {
        return null;
    }

    if (contentLines.length <= 1) {
        return { changed: false, nextText: '\n', nextOffset: 0 };
    }

    const nextLines = contentLines.slice();
    nextLines.splice(lineIndex, 1);
    const nextText = `${nextLines.join('\n')}\n`;

    let nextOffset = 0;
    if (lineIndex > 0) {
        const targetLineIndex = lineIndex - 1;
        for (let i = 0; i < targetLineIndex; i++) {
            nextOffset += nextLines[i].length + 1;
        }
        nextOffset += nextLines[targetLineIndex].length;
    }

    return { changed: true, nextText, nextOffset };
}

export function createFrontMatterBlock(doc, format = 'yaml') {
    const normalizedFormat = format === 'toml' ? 'toml' : 'yaml';
    const pre = doc.createElement('pre');
    pre.className = 'mdw-front-matter';
    pre.setAttribute('data-mdw-front-matter', normalizedFormat);
    const code = doc.createElement('code');
    code.className = `language-${normalizedFormat}`;
    code.textContent = '\n';
    pre.appendChild(code);
    return pre;
}

/**
 * Insert a front matter block at the very top of the editor, or return the
 * existing leading front matter block so the caller can focus it instead of
 * creating a duplicate.
 */
export function insertFrontMatterAtTop(editor, options = {}) {
    if (!editor) return null;
    const doc = editor.ownerDocument || document;
    const format = options.format === 'toml' ? 'toml' : 'yaml';
    const originNode = options.originNode || null;
    const fromSlashText = options.fromSlashText === true;
    const beforeChange = typeof options.beforeChange === 'function' ? options.beforeChange : null;
    const decorateBlock = typeof options.decorateBlock === 'function' ? options.decorateBlock : null;

    const nodesToRemove = new Set();
    const editorEmpty = isEditorEffectivelyEmpty(editor);

    if (editorEmpty) {
        for (const child of Array.from(editor.childNodes || [])) {
            if (isEditorUiNode(child)) continue;
            nodesToRemove.add(child);
        }
    } else if (originNode && editor.contains(originNode)) {
        const directChild = getDirectEditorChild(editor, originNode);
        if (directChild) {
            if (isEmptyCodeGap(directChild)) {
                nodesToRemove.add(directChild);
            } else if (fromSlashText && isPlainDirectParagraph(editor, directChild) && isEmptyBlockElement(directChild)) {
                nodesToRemove.add(directChild);
            } else if (fromSlashText && isWhitespaceOnlyTextNode(directChild)) {
                nodesToRemove.add(directChild);
            }
        }
    }

    // Drop untouched temporary gaps above the first real block so the new
    // front matter sits cleanly at index 0.
    for (const child of Array.from(editor.childNodes || [])) {
        if (isEditorUiNode(child) || isWhitespaceOnlyTextNode(child)) continue;
        if (isEmptyCodeGap(child)) {
            nodesToRemove.add(child);
            continue;
        }
        break;
    }

    let leadingFrontMatter = null;
    for (const child of Array.from(editor.childNodes || [])) {
        if (nodesToRemove.has(child) || isEditorUiNode(child) || isWhitespaceOnlyTextNode(child)) continue;
        if (isEmptyCodeGap(child)) continue;
        if (isFrontMatterBlock(child)) {
            leadingFrontMatter = child;
        }
        break;
    }

    let mutated = false;
    const ensureBeforeChange = () => {
        if (!mutated) {
            mutated = true;
            beforeChange?.();
        }
    };

    if (nodesToRemove.size > 0) {
        ensureBeforeChange();
        nodesToRemove.forEach(node => node.remove());
    }

    if (leadingFrontMatter) {
        return {
            pre: leadingFrontMatter,
            created: false,
            mutated,
            isOpaque: leadingFrontMatter.hasAttribute('data-mdw-opaque-source')
        };
    }

    ensureBeforeChange();
    const pre = createFrontMatterBlock(doc, format);
    if (decorateBlock) {
        decorateBlock(pre, format);
    }

    const firstNonUi = Array.from(editor.childNodes || []).find(child => !isEditorUiNode(child)) || null;
    editor.insertBefore(pre, firstNonUi);

    return {
        pre,
        created: true,
        mutated: true,
        isOpaque: false
    };
}
