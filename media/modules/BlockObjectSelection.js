// @ts-nocheck
const BLOCK_SELECTOR = [
    'pre',
    'span[data-mdw-math="display"]',
    '[data-mdw-toc="true"]',
    '[data-mdw-callout="true"]',
    'blockquote',
    '[data-mdw-footnote-definition]',
    'hr',
    'img',
    '.md-block-whole-selected',
].join(', ');

const ATOMIC_CONTENT_SELECTOR = [
    'img', 'input', 'textarea', 'select', 'button', 'hr',
    'svg', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed',
    '[data-mdw-math]',
    '[data-mdw-toc="true"]',
    'sup[data-mdw-footnote-ref]',
    'pre.mdw-opaque-source[contenteditable="false"]',
    'code.mdw-opaque-source[contenteditable="false"]',
    'a[contenteditable="false"][data-mdw-opaque-kind]',
    'a[contenteditable="false"][data-mdw-reference-label]',
    'pre[data-math-view="preview"]',
    'pre[data-mermaid-view="diagram"]',
    'pre[data-html-view="preview"]',
    'pre[data-front-matter-collapsed="true"]',
].join(', ');

const INNER_OBJECT_SELECTOR = [
    'pre',
    'table',
    'blockquote',
    '[data-mdw-callout="true"]',
    '[data-mdw-footnote-definition]',
    ATOMIC_CONTENT_SELECTOR,
].join(', ');

/** Derived selection outlines; never changes the native range or editing mode. */
export class BlockObjectSelection {
    constructor(editor) {
        this.editor = editor;
        this.observer = null;
    }

    setup() {
        const document = this.editor.ownerDocument;
        document.addEventListener('selectionchange', () => this.update());
        // Paste, history restoration and preview switches can replace content
        // without moving the selection. Ignore our own class-only mutations.
        const Observer = document.defaultView?.MutationObserver;
        if (Observer && !this.observer) {
            this.observer = new Observer(() => this.update());
            this.observer.observe(this.editor, {
                childList: true, characterData: true, subtree: true,
                attributes: true,
                attributeFilter: [
                    'data-mermaid-view',
                    'data-math-view',
                    'data-html-view',
                    'data-front-matter-collapsed',
                    'data-mdw-math',
                    'data-mdw-callout',
                    'data-mdw-toc',
                    'data-mdw-footnote-definition',
                ]
            });
        }
        this.update();
    }

    update() {
        const selection = this.editor.ownerDocument.defaultView?.getSelection?.();
        const ranges = [];
        for (let index = 0; index < (selection?.rangeCount || 0); index++) {
            const range = selection.getRangeAt(index);
            if (!range.collapsed && typeof range.isPointInRange === 'function' &&
                this.editor.contains(range.startContainer) && this.editor.contains(range.endContainer)) {
                ranges.push(range);
            }
        }
        const blocks = Array.from(this.editor.querySelectorAll(BLOCK_SELECTOR));
        for (const block of blocks) {
            const opaqueBlock = block.matches('pre.mdw-opaque-source[contenteditable="false"]');
            const excluded = !opaqueBlock && (
                !!block.closest('[data-mdw-opaque-source], [data-exclude-from-markdown="true"]') ||
                !!block.parentElement?.closest('[data-mdw-toc="true"]') ||
                (block.tagName !== 'PRE' && !!block.closest('pre'))
            );
            const code = block.tagName === 'PRE'
                ? Array.from(block.children).find(child => child.tagName === 'CODE') : null;
            const formula = block.matches('span[data-mdw-math="display"]');
            const toc = block.getAttribute('data-mdw-toc') === 'true';
            const callout = block.getAttribute('data-mdw-callout') === 'true';
            const footnote = block.hasAttribute('data-mdw-footnote-definition');
            const blockquote = block.tagName === 'BLOCKQUOTE';
            const atomicMedia = block.tagName === 'HR' || block.tagName === 'IMG';
            const container = callout
                ? Array.from(block.children).find(child => child.classList?.contains('mdw-callout-content')) || null
                : footnote
                    ? Array.from(block.children).find(child => child.classList?.contains('mdw-footnote-content')) || null
                    : blockquote ? block : null;
            const preview = block.getAttribute('data-mermaid-view') === 'diagram' ||
                block.getAttribute('data-math-view') === 'preview' ||
                block.getAttribute('data-html-view') === 'preview' ||
                block.getAttribute('data-front-matter-collapsed') === 'true';
            const eligible = opaqueBlock || (!excluded && !!(code || formula || toc || atomicMedia || container));
            let selected = false;
            if (eligible && ranges.length) {
                const boundaries = opaqueBlock || formula || preview || toc || atomicMedia
                    ? this._nodeBoundaries(block)
                    : code
                        ? this._codeBoundaries(code)
                        : this._containerBoundaries(container, block);
                selected = boundaries.length > 0 &&
                    ranges.some(range => boundaries.every(point => range.isPointInRange(point.node, point.offset)));
            }
            if (selected && !block.classList.contains('md-block-whole-selected')) {
                block.classList.add('md-block-whole-selected');
            } else if (!selected && block.classList.contains('md-block-whole-selected')) {
                block.classList.remove('md-block-whole-selected');
                if (block.getAttribute('class') === '') block.removeAttribute('class');
            }
        }
    }

    _nodeBoundaries(node) {
        if (!node?.parentNode) return [];
        const offset = Array.prototype.indexOf.call(node.parentNode.childNodes, node);
        return [{ node: node.parentNode, offset }, { node: node.parentNode, offset: offset + 1 }];
    }

    _containerBoundaries(container, block) {
        const first = this._findContainerBoundary(container, false, true);
        const last = this._findContainerBoundary(container, true, true);
        if (!first || !last) {
            return this._nodeBoundaries(block);
        }
        // If all meaningful content belongs to one nested object (e.g. a callout
        // containing only a code block, table, image, or inline formula),
        // selecting only that inner object must not outline the outer container.
        if (this._soleInnerObject(container, first, last)) {
            return this._nodeBoundaries(block);
        }
        return [first.point, last.point];
    }

    _soleInnerObject(container, first, last) {
        const ownerOf = target => {
            const element = target.nodeType === 1 ? target : target.parentElement;
            let candidate = element?.closest(INNER_OBJECT_SELECTOR) || null;
            let outermost = null;
            while (candidate && candidate !== container && container.contains(candidate)) {
                outermost = candidate;
                candidate = candidate.parentElement?.closest(INNER_OBJECT_SELECTOR) || null;
            }
            return outermost;
        };
        const firstOwner = ownerOf(first.target);
        return firstOwner && firstOwner === ownerOf(last.target) ? firstOwner : null;
    }

    _findContainerBoundary(node, atEnd, isRoot = false) {
        if (node.nodeType === 3) {
            const text = node.textContent || '';
            if (text.replace(/[\u200B\u2060\uFEFF]/g, '').trim() === '') return null;
            const start = /^[\u200B\u2060\uFEFF]*/.exec(text)[0].length;
            const end = text.length - /[\u200B\u2060\uFEFF]*$/.exec(text)[0].length;
            return { point: { node, offset: atEnd ? end : start }, target: node };
        }
        if (node.nodeType !== 1) return null;
        if (!isRoot && (
            node.getAttribute('data-exclude-from-markdown') === 'true' ||
            node.getAttribute('aria-hidden') === 'true' ||
            node.classList?.contains('mdw-callout-title') ||
            node.classList?.contains('md-table-structure-handle') ||
            node.classList?.contains('md-table-edge') ||
            node.tagName === 'BR'
        )) {
            return null;
        }
        if (!isRoot && node.matches(ATOMIC_CONTENT_SELECTOR)) {
            const boundaries = this._nodeBoundaries(node);
            return boundaries.length ? { point: boundaries[atEnd ? 1 : 0], target: node } : null;
        }
        if (!isRoot && node.tagName === 'PRE') {
            const code = Array.from(node.children).find(child => child.tagName === 'CODE');
            const boundaries = code ? this._codeBoundaries(code) : this._nodeBoundaries(node);
            return boundaries.length ? { point: boundaries[atEnd ? 1 : 0], target: node } : null;
        }
        if (!isRoot && node.tagName === 'TABLE') {
            const cells = Array.from(node.querySelectorAll('td, th')).filter(cell => cell.closest('table') === node);
            const ordered = atEnd ? cells.slice().reverse() : cells;
            for (const cell of ordered) {
                const boundary = this._findContainerBoundary(cell, atEnd, false);
                if (boundary) return { point: boundary.point, target: node };
            }
            const boundaries = this._nodeBoundaries(node);
            return boundaries.length ? { point: boundaries[atEnd ? 1 : 0], target: node } : null;
        }
        const children = Array.from(node.childNodes);
        if (atEnd) children.reverse();
        for (const child of children) {
            const boundary = this._findContainerBoundary(child, atEnd, false);
            if (boundary) return boundary;
        }
        if (!isRoot && (node.tagName === 'BLOCKQUOTE' || node.getAttribute('data-mdw-callout') === 'true')) {
            const boundaries = this._nodeBoundaries(node);
            return boundaries.length ? { point: boundaries[atEnd ? 1 : 0], target: node } : null;
        }
        return null;
    }

    _codeBoundaries(code) {
        // Syntax spans are presentation only. Preserve spaces/indentation and
        // blank lines, but ignore caret controls and one terminal newline, as
        // code-block navigation does for its final placeholder line.
        const parts = [];
        const endsWithNewline = () => {
            const last = parts.at(-1);
            return last && (last.newline || last.text[last.end.offset - 1] === '\n');
        };
        const visit = node => {
            if (node.nodeType === 3) {
                const text = node.textContent || '';
                const start = text.search(/[^\u200B\u2060\uFEFF]/);
                if (start < 0) return;
                const end = text.length - /[\u200B\u2060\uFEFF]*$/.exec(text)[0].length;
                parts.push({ start: { node, offset: start }, end: { node, offset: end }, text });
            } else if (node.nodeType === 1) {
                if (node.getAttribute('data-exclude-from-markdown') === 'true' || node.getAttribute('aria-hidden') === 'true') return;
                if (node.tagName === 'BR') {
                    const [start, end] = this._nodeBoundaries(node);
                    parts.push({ start, end, newline: true });
                } else {
                    const startIndex = parts.length;
                    Array.from(node.childNodes).forEach((child, index) => {
                        const line = child.nodeType === 1 && (child.tagName === 'DIV' || child.tagName === 'P');
                        if (line && parts.length > startIndex && !endsWithNewline()) {
                            parts.push({ start: parts.at(-1).end, end: { node, offset: index }, newline: true });
                        }
                        visit(child);
                    });
                    // Chromium uses DIV/P line containers as well as BRs.
                    // Their implicit line feeds must count toward full selection.
                    if ((node.tagName === 'DIV' || node.tagName === 'P') &&
                        (parts.length === startIndex || !endsWithNewline())) {
                        parts.push({ start: { node, offset: node.childNodes.length },
                            end: this._nodeBoundaries(node)[1], newline: true });
                    }
                }
            }
        };
        visit(code);
        const last = parts.at(-1);
        if (last) {
            if (last.newline) {
                parts.pop();
            } else if (last.text[last.end.offset - 1] === '\n') {
                last.end = { node: last.end.node, offset: last.end.offset - 1 };
                if (last.end.offset === last.start.offset) parts.pop();
            }
        }
        if (!parts.length) {
            return [{ node: code, offset: 0 }, { node: code, offset: code.childNodes.length }];
        }
        return [parts[0].start, parts.at(-1).end];
    }
}
