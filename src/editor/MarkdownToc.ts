import { marked } from 'marked';

const { createWindow } = require('@mixmark-io/domino');

export const DEFAULT_INLINE_TOC_MAX_LEVEL = 3;
export const MIN_INLINE_TOC_MAX_LEVEL = 1;
export const MAX_INLINE_TOC_MAX_LEVEL = 6;
export const markdownTocStart = '<!-- manuldown:toc -->';
export const markdownTocEnd = '<!-- /manuldown:toc -->';

const MARKDOWN_TOC_OPENING_LINE_PATTERN = /^ {0,3}<!--[\t ]*manuldown:toc(?:[\t ]+([^\r\n]*))?-->[ \t]*\r?$/i;

export function normalizeInlineTocMaxLevel(value: unknown): number {
    if (typeof value === 'number' && Number.isInteger(value) &&
        value >= MIN_INLINE_TOC_MAX_LEVEL && value <= MAX_INLINE_TOC_MAX_LEVEL) {
        return value;
    }
    if (typeof value === 'string' && /^[1-6]$/.test(value.trim())) {
        return Number(value.trim());
    }
    return DEFAULT_INLINE_TOC_MAX_LEVEL;
}

export function formatMarkdownTocStart(maxLevel: number = DEFAULT_INLINE_TOC_MAX_LEVEL): string {
    const normalized = normalizeInlineTocMaxLevel(maxLevel);
    return normalized === DEFAULT_INLINE_TOC_MAX_LEVEL
        ? markdownTocStart
        : `<!-- manuldown:toc max-level="${normalized}" -->`;
}

function parseTocOpeningMaxLevel(rawAttrs: string | undefined): number | null {
    const trimmed = (rawAttrs ?? '').trim();
    if (!trimmed) {
        return DEFAULT_INLINE_TOC_MAX_LEVEL;
    }
    if (trimmed.includes('-->')) {
        return null;
    }
    const attrMatch = /^max-level\s*=\s*(?:"([1-6])"|'([1-6])')$/i.exec(trimmed);
    if (!attrMatch) {
        return null;
    }
    return Number(attrMatch[1] || attrMatch[2]);
}

/** A generated list has one Markdown link item per line and no literal code. */
export function parseMarkdownTocBlock(source: string): { raw: string; maxLevel: number } | undefined {
    const firstNewline = source.indexOf('\n');
    if (firstNewline < 0) {
        return undefined;
    }
    const firstLine = source.slice(0, firstNewline);
    if (!firstLine.includes('-->')) {
        return undefined;
    }
    const opening = MARKDOWN_TOC_OPENING_LINE_PATTERN.exec(firstLine);
    if (!opening) {
        return undefined;
    }
    const maxLevel = parseTocOpeningMaxLevel(opening[1]);
    if (maxLevel === null) {
        return undefined;
    }
    const closing = /^ {0,3}<!-- \/manuldown:toc -->[ \t]*(?:\n|$)/gm;
    closing.lastIndex = firstNewline + 1;
    const end = closing.exec(source);
    if (!end) {
        return undefined;
    }
    const lines = source.slice(firstNewline + 1, end.index)
        .replace(/MDW_(?:BLOCKQUOTE_EMPTY_LINE|BLANK_LINE)_[A-Za-z0-9]{32}/g, '')
        .replace(/MDW_LIST_INDENT_[A-Za-z0-9]{32}\d+M[0-9a-f]{2}END /g, '')
        .split('\n');
    if (lines.some(line => line.trim() !== '' && !/^[ \t]*[-+*][ \t]+\[/.test(line))) {
        return undefined;
    }
    return { raw: source.slice(0, closing.lastIndex), maxLevel };
}

/** A generated list has one Markdown link item per line and no literal code. */
export function matchMarkdownTocBlock(source: string): string | undefined {
    return parseMarkdownTocBlock(source)?.raw;
}

/** Recognize only actual top-level comment blocks, never code or raw HTML text. */
export function markdownTocRanges(source: string): Array<{ start: number; end: number }> {
    const ranges: Array<{ start: number; end: number }> = [];
    if (!/<!--\s*manuldown:toc\b/i.test(source)) {
        return ranges;
    }
    // Marked normalizes CRLF before tokenizing. Retain original source offsets
    // so replacing a token never cuts the following CRLF document text.
    let normalized = '';
    const offsets: number[] = [];
    for (let index = 0; index < source.length; index++) {
        offsets.push(index);
        normalized += source[index] === '\r' ? '\n' : source[index];
        if (source[index] === '\r' && source[index + 1] === '\n') {
            index++;
        }
    }
    offsets.push(source.length);
    let cursor = 0;
    for (const token of marked.lexer(normalized)) {
        const start = normalized.indexOf(token.raw, cursor);
        if (start < 0) {
            break;
        }
        cursor = start + token.raw.length;
        if (token.type !== 'markdownToc' || offsets[start] < (ranges[ranges.length - 1]?.end ?? 0)) {
            continue;
        }
        ranges.push({ start: offsets[start], end: offsets[cursor] });
    }
    return ranges;
}

export function emptyMarkdownTocHtml(maxLevel: number = DEFAULT_INLINE_TOC_MAX_LEVEL): string {
    const normalized = normalizeInlineTocMaxLevel(maxLevel);
    const maxLevelAttr = normalized === DEFAULT_INLINE_TOC_MAX_LEVEL
        ? ''
        : ` data-mdw-toc-max-level="${normalized}"`;
    return `<div class="mdw-toc-block" data-mdw-toc="true" contenteditable="false" tabindex="0" role="group" aria-label="Table of contents"${maxLevelAttr}></div>\n`;
}

const RESERVED_TOC_HEADING_IDS = new Set([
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
    'side-panel-switcher-menu',
    'insert-command-list',
    'link-open-message',
    'link-workspace-suggestions',
    'md-image-cleanup-title',
    'md-image-cleanup-prompt',
    'pdf-content',
    'mermaid',
    'katex',
    'prism',
    'pdfjslib',
    'manuldownmermaidsanitizer',
    'manulpdfconfig',
    'manulpdfready',
    'acquirevscodeapi',
    'vscode',
    'exports',
    'module',
    'define',
    'global',
    'require',
    'process',
]);

const RESERVED_TOC_HEADING_ID_PREFIX = /^(?:editor-|toc-|toolbar-|manuldown-|transcript-|backlinks-|side-panel-|link-|md-image-cleanup-|insert-command-)/i;

function isReservedTocHeadingId(id: string): boolean {
    const lower = id.trim().toLowerCase();
    return !lower || RESERVED_TOC_HEADING_IDS.has(lower) || RESERVED_TOC_HEADING_ID_PREFIX.test(lower);
}

function headings(root: any): Array<{ level: number; text: string; id: string; slug: string }> {
    const usedDomIds = new Set<string>();
    const usedSlugs = new Set<string>();
    return Array.from<any>(root.querySelectorAll('h1,h2,h3,h4,h5,h6'))
        .filter(node => !node.closest('[data-mdw-toc]'))
        .map((node, index) => {
            // Keep this slug algorithm aligned with MarkdownHeadingSlug.js.
            const raw = String(node.textContent || '');
            const baseSlug = raw.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
                .replace(/\s+/g, '-') || `heading-${index}`;
            let slug = baseSlug;
            let slugDuplicate = 1;
            while (usedSlugs.has(slug)) {
                slug = `${baseSlug}-${slugDuplicate++}`;
            }
            usedSlugs.add(slug);

            // Protect DOM/exported HTML chrome and UMD globals from reserved id clobbering.
            const domBase = (RESERVED_TOC_HEADING_ID_PREFIX.test(baseSlug) || RESERVED_TOC_HEADING_ID_PREFIX.test(`${baseSlug}-`))
                ? `heading-${baseSlug}`
                : baseSlug;
            let domId = domBase;
            let domDuplicate = 1;
            while (usedDomIds.has(domId) || isReservedTocHeadingId(domId)) {
                domId = `${domBase}-${domDuplicate++}`;
            }
            usedDomIds.add(domId);
            node.id = domId;
            return { level: Number(node.tagName.slice(1)), text: raw.replace(/\s+/g, ' ').trim(), id: domId, slug };
        }).filter(heading => heading.text !== '');
}

function generatedList(items: ReturnType<typeof headings>, document: any): any {
    const list = document.createElement('ul');
    const ancestors: Array<{ level: number; item: any; list?: any }> = [];
    for (const heading of items) {
        while (ancestors.length && ancestors[ancestors.length - 1].level >= heading.level) {
            ancestors.pop();
        }
        const parent = ancestors[ancestors.length - 1];
        let target = list;
        if (parent) {
            if (!parent.list) {
                parent.list = document.createElement('ul');
                parent.item.appendChild(parent.list);
            }
            target = parent.list;
        }
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.setAttribute('href', `#${heading.id}`);
        link.textContent = heading.text;
        item.appendChild(link);
        target.appendChild(item);
        ancestors.push({ level: heading.level, item });
    }
    return list;
}

export function renderMarkdownTocs(html: string): string {
    if (!html.includes('data-mdw-toc=')) {
        return html;
    }
    const root = createWindow(`<div id="mdw-toc-root">${html}</div>`).document.getElementById('mdw-toc-root');
    const items = headings(root);
    for (const block of Array.from<any>(root.querySelectorAll('div[data-mdw-toc="true"]'))) {
        const maxLevel = normalizeInlineTocMaxLevel(block.getAttribute('data-mdw-toc-max-level'));
        const filtered = items.filter(item => item.level <= maxLevel);
        block.innerHTML = '';
        if (filtered.length) {
            block.appendChild(generatedList(filtered, root.ownerDocument));
        } else {
            const empty = root.ownerDocument.createElement('p');
            empty.className = 'mdw-toc-empty';
            empty.textContent = 'No headings yet';
            block.appendChild(empty);
        }
    }
    return root.innerHTML;
}

function generateTocMarkdown(items: ReturnType<typeof headings>, maxLevel: number): string {
    const normalized = normalizeInlineTocMaxLevel(maxLevel);
    const filtered = items.filter(heading => heading.level <= normalized);
    const levels: number[] = [];
    const lines = filtered.map(heading => {
        while (levels.length && levels[levels.length - 1] >= heading.level) {
            levels.pop();
        }
        const text = heading.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/([\\`*_{}\[\]()#+.!|>~-])/g, '\\$1');
        const line = `${'  '.repeat(levels.length)}- [${text}](#${heading.slug})`;
        levels.push(heading.level);
        return line;
    });
    return [formatMarkdownTocStart(normalized), ...lines, ...(lines.length ? [''] : []), markdownTocEnd].join('\n');
}

/** Protect generated Markdown before source reuse can resurrect an obsolete list. */
export function protectMarkdownTocs(html: string, namespace: string): {
    html: string; markers: string[]; restore: (value: string) => string;
} {
    if (!html.includes('data-mdw-toc=')) {
        return { html, markers: [], restore: value => value };
    }
    const root = createWindow(`<div id="mdw-toc-root">${html}</div>`).document.getElementById('mdw-toc-root');
    const items = headings(root);
    const entries: Array<{ marker: string; markdown: string }> = [];
    for (const block of Array.from<any>(root.querySelectorAll('div[data-mdw-toc="true"]'))) {
        const marker = `${namespace}TOC${entries.length}END`;
        const maxLevel = normalizeInlineTocMaxLevel(block.getAttribute('data-mdw-toc-max-level'));
        entries.push({ marker, markdown: generateTocMarkdown(items, maxLevel) });
        const replacement = root.ownerDocument.createElement('p');
        replacement.textContent = marker;
        block.replaceWith(replacement);
    }
    return {
        html: root.innerHTML,
        markers: entries.map(entry => entry.marker),
        restore: value => {
            for (const { marker, markdown } of entries) {
                const offset = value.indexOf(marker);
                if (offset < 0) {
                    continue;
                }
                const prefix = value.slice(value.lastIndexOf('\n', offset) + 1, offset);
                // Turndown puts a nested block placeholder after its container
                // prefix. Extend that prefix to every generated line, keeping
                // the first line's list/footnote marker only on the first line.
                const continuation = prefix
                    .replace(/\[\^[^\]\r\n]+\]:[ \t]*/g, '    ')
                    .replace(/(^|[> \t])([*+-]|\d+[.)])([ \t]+)/g,
                        (_match, before: string, bullet: string, spaces: string) =>
                            before + ' '.repeat(bullet.length + spaces.length));
                value = value.slice(0, offset) + markdown.replace(/\n/g, '\n' + continuation) +
                    value.slice(offset + marker.length);
            }
            return value;
        }
    };
}
