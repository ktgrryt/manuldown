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
