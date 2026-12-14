// @ts-nocheck

const EXCLUDED_HEADING_CONTAINER_SELECTOR = '[data-mdw-toc="true"], [data-mdw-opaque-source], [data-exclude-from-markdown="true"]';
export const RESERVED_EDITOR_UI_IDS = new Set([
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
    // Prevent DOM named-property lookup on window from shadowing global libraries/APIs.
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
export const RESERVED_EDITOR_UI_ID_PREFIX = /^(?:editor-|toc-|toolbar-|manuldown-|transcript-|backlinks-|side-panel-|link-|md-image-cleanup-|insert-command-)/i;

export function isReservedEditorElementId(idValue) {
    const lower = String(idValue || '').trim().toLowerCase();
    return !lower || RESERVED_EDITOR_UI_IDS.has(lower) || RESERVED_EDITOR_UI_ID_PREFIX.test(lower);
}

function isDocumentHeading(heading) {
    if (!heading || !/^H[1-6]$/.test(heading.tagName || '')) return false;
    if (typeof heading.closest === 'function' && heading.closest(EXCLUDED_HEADING_CONTAINER_SELECTOR)) {
        return false;
    }
    return true;
}

function isHeadingIdReservedForChrome(heading, slug) {
    if (isReservedEditorElementId(slug)) {
        return true;
    }
    const ownerDoc = heading?.ownerDocument;
    if (ownerDoc && typeof ownerDoc.getElementById === 'function') {
        const existing = ownerDoc.getElementById(slug);
        if (existing && existing !== heading) {
            const editorRoot = typeof heading.closest === 'function' ? heading.closest('#editor') : null;
            if (!editorRoot || existing === editorRoot || !editorRoot.contains(existing)) {
                return true;
            }
        }
    }
    return false;
}

export function getDocumentHeadingId(heading) {
    if (!heading) return '';
    return heading.getAttribute?.('data-mdw-heading-id') || heading.id || '';
}

export function slugifyMarkdownHeading(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
        .replace(/\s+/g, '-');
}

export function assignStableHeadingIds(headings) {
    const items = Array.from(headings || []).filter(isDocumentHeading);
    const usedIds = new Set();

    items.forEach((heading, index) => {
        const baseSlug = slugifyMarkdownHeading(heading.textContent || '') || `heading-${index}`;
        let slug = baseSlug;
        let duplicateIndex = 1;
        while (usedIds.has(slug)) {
            slug = `${baseSlug}-${duplicateIndex++}`;
        }
        if (typeof heading.setAttribute === 'function') {
            heading.setAttribute('data-mdw-heading-id', slug);
        }
        if (isHeadingIdReservedForChrome(heading, slug)) {
            if (typeof heading.removeAttribute === 'function') {
                heading.removeAttribute('id');
            } else {
                heading.id = '';
            }
        } else {
            heading.id = slug;
        }
        usedIds.add(slug);
    });
}

export function getMarkdownHeadingLinkSuggestions(headings, value = '', limit = 20) {
    const query = String(value || '');
    if (
        query !== query.trim() || query.length > 256 ||
        /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u.test(query) ||
        /^(?:[a-z][a-z0-9+.-]*:|[\\/]|\.{1,2}[\\/])/i.test(query)
    ) {
        return [];
    }
    const items = Array.from(headings || []).filter(isDocumentHeading);
    // Use the same IDs as the table of contents and fragment-link navigation,
    // including the suffixes assigned to duplicate headings.
    assignStableHeadingIds(items);
    let searchText = query.replace(/^#{1,6}\s*/, '');
    if (query.startsWith('#')) {
        try {
            searchText = decodeURIComponent(searchText);
        } catch (_error) {
            return [];
        }
    }
    const search = searchText.normalize('NFKC').toLowerCase();
    return items.flatMap((heading, index) => {
        if (!/^H[1-6]$/.test(heading?.tagName || '')) return [];
        const headingId = getDocumentHeadingId(heading);
        const text = String(heading.textContent || '').replace(/\s+/g, ' ').trim();
        if (
            search &&
            !text.normalize('NFKC').toLowerCase().includes(search) &&
            !headingId.normalize('NFKC').toLowerCase().includes(search)
        ) return [];
        return [{
            kind: 'heading',
            headingId,
            path: `#${headingId}`,
            label: `${'#'.repeat(Number(heading.tagName.slice(1)))} ${text || `Heading ${index + 1}`}`,
            linkLabel: text || `Heading ${index + 1}`
        }];
    }).slice(0, limit);
}

export const DEFAULT_INLINE_TOC_MAX_LEVEL = 3;
export const MIN_INLINE_TOC_MAX_LEVEL = 1;
export const MAX_INLINE_TOC_MAX_LEVEL = 6;

export function normalizeInlineTocMaxLevel(value) {
    if (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= MIN_INLINE_TOC_MAX_LEVEL &&
        value <= MAX_INLINE_TOC_MAX_LEVEL
    ) {
        return value;
    }
    if (typeof value === 'string' && /^[1-6]$/.test(value.trim())) {
        return Number(value.trim());
    }
    return DEFAULT_INLINE_TOC_MAX_LEVEL;
}

export function createMarkdownTableOfContents(headings, ownerDocument, options = {}) {
    const items = Array.from(headings || []).filter(isDocumentHeading);
    assignStableHeadingIds(items);
    const maxLevel = normalizeInlineTocMaxLevel(options?.maxLevel);
    const list = ownerDocument.createElement('ul');
    const ancestors = [];
    for (const heading of items) {
        if (!/^H[1-6]$/.test(heading?.tagName || '')) continue;
        const level = Number(heading.tagName.slice(1));
        if (level > maxLevel) continue;
        const text = String(heading.textContent || '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const headingId = getDocumentHeadingId(heading);
        while (ancestors.length && ancestors[ancestors.length - 1].level >= level) {
            ancestors.pop();
        }
        let parentList = list;
        const parent = ancestors[ancestors.length - 1];
        if (parent) {
            if (!parent.list) {
                parent.list = ownerDocument.createElement('ul');
                parent.item.appendChild(parent.list);
            }
            parentList = parent.list;
        }
        const item = ownerDocument.createElement('li');
        const link = ownerDocument.createElement('a');
        link.setAttribute('href', `#${headingId}`);
        link.textContent = text;
        item.appendChild(link);
        parentList.appendChild(item);
        ancestors.push({ level, item, list: null });
    }
    return list.childNodes.length ? list : null;
}
