import type * as vscode from 'vscode';
import { MarkdownDocument } from '../editor/MarkdownDocument';
import { imageRenderMaxWidthPx, parseImageAltSizeSpec } from '../editor/ImageSize';
import { sanitizeSvgDataUrl } from '../utils/svgSanitizer';
import { sanitizeNotificationText } from '../utils/notificationText';
import { normalizeExternalLinkHref } from '../utils/workspaceLinks';

const { createWindow } = require('@mixmark-io/domino');

const maxExportImageHeightPx = 4096;
const maxSingleExportImageChars = 30 * 1024 * 1024;
const maxTotalExportImageChars = 200 * 1024 * 1024;
const maxTotalExportImages = 500;
const maxExportImageLookups = 1000;
const maxExportWarnings = 20;
const reservedExportHeadingIds = new Set<string>([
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
const reservedExportHeadingIdPrefix = /^(?:editor-|toc-|toolbar-|manuldown-|transcript-|backlinks-|side-panel-|link-|md-image-cleanup-|insert-command-)/i;

const exportDropWithContentTags = new Set<string>([
    'script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed',
    'applet', 'meta', 'base', 'link', 'title', 'head', 'textarea', 'xmp',
    'noembed', 'noframes', 'svg', 'math', 'form', 'button', 'select', 'option',
]);

const exportAllowedTags = new Set<string>([
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'p', 'div', 'span', 'br', 'hr',
    'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup', 'small',
    'mark', 'kbd', 'abbr', 'cite', 'q', 'time', 'wbr',
    'a', 'img', 'code', 'pre', 'blockquote',
    'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'input',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
    'section', 'details', 'summary', 'figure', 'figcaption',
]);

const exportGlobalAllowedAttrs = new Set<string>([
    'id', 'class', 'title', 'lang', 'dir', 'role',
    'data-mdw-math', 'data-mdw-math-delimiter',
    'data-mdw-callout', 'data-mdw-callout-variant', 'data-mdw-callout-format', 'data-mdw-callout-type',
    'data-mdw-footnote-ref', 'data-mdw-footnote-definition', 'data-mdw-footnote-backref',
    'data-mdw-opaque-kind', 'data-mdw-blankline', 'data-mdw-toc', 'data-mdw-toc-max-level',
    'data-mdw-front-matter', 'data-mdw-header-row', 'data-mdw-header-col', 'data-mdw-loose',
]);

function isAllowedExportAttribute(tagLower: string, attrLower: string): boolean {
    if (exportGlobalAllowedAttrs.has(attrLower)) {
        return true;
    }
    if (/^aria-[a-z0-9-]+$/.test(attrLower)) {
        return true;
    }
    if (tagLower === 'a' && attrLower === 'href') {
        return true;
    }
    if (tagLower === 'img' && (attrLower === 'src' || attrLower === 'alt' || attrLower === 'width' || attrLower === 'height' || attrLower === 'data-md-path')) {
        return true;
    }
    if (tagLower === 'input' && (attrLower === 'type' || attrLower === 'checked' || attrLower === 'disabled')) {
        return true;
    }
    if ((tagLower === 'td' || tagLower === 'th') && (attrLower === 'colspan' || attrLower === 'rowspan' || attrLower === 'align' || attrLower === 'scope' || attrLower === 'headers')) {
        return true;
    }
    if (tagLower === 'ol' && (attrLower === 'start' || attrLower === 'reversed' || attrLower === 'type')) {
        return true;
    }
    if (tagLower === 'details' && attrLower === 'open') {
        return true;
    }
    return false;
}

/**
 * Enforce an explicit element & attribute allowlist on the Domino export tree so
 * raw HTML, Domino-vs-Chromium <noscript>/<template> parser differentials (mXSS),
 * inline <style>/<meta> tags, or active attributes cannot survive into exported
 * HTML, PDF, or Word documents.
 */
function sanitizeExportDomTree(root: any): void {
    const sanitizeNode = (node: any): void => {
        if (!node) { return; }
        if (node.nodeType === 8) {
            node.remove();
            return;
        }
        if (node.nodeType !== 1) {
            return;
        }
        const tag = String(node.tagName || '').toLowerCase();
        if (exportDropWithContentTags.has(tag)) {
            node.remove();
            return;
        }
        if (!exportAllowedTags.has(tag)) {
            const parent = node.parentNode;
            if (parent) {
                for (const child of Array.from<any>(node.childNodes || [])) {
                    sanitizeNode(child);
                }
                while (node.firstChild) {
                    parent.insertBefore(node.firstChild, node);
                }
            }
            node.remove();
            return;
        }
        if (tag === 'input' && String(node.getAttribute('type') || '').toLowerCase() !== 'checkbox') {
            node.remove();
            return;
        }
        for (const attr of Array.from<any>(node.attributes || [])) {
            const lower = String(attr.name || '').toLowerCase();
            if (!isAllowedExportAttribute(tag, lower)) {
                node.removeAttribute(attr.name);
                continue;
            }
            if (lower === 'id') {
                const lowerId = String(attr.value || '').trim().toLowerCase();
                if (!lowerId || reservedExportHeadingIds.has(lowerId) || reservedExportHeadingIdPrefix.test(lowerId)) {
                    node.removeAttribute(attr.name);
                }
            }
        }
        for (const child of Array.from<any>(node.childNodes || [])) {
            sanitizeNode(child);
        }
    };
    for (const child of Array.from<any>(root.childNodes || [])) {
        sanitizeNode(child);
    }
}

export function createExportDocument(source: string, uri: vscode.Uri) {
    const document = { getText: () => source, uri } as vscode.TextDocument;
    const markdown = new MarkdownDocument(document);
    const root = createWindow(`<main>${markdown.toHtml()}</main>`).document.querySelector('main');
    return { root, markdown };
}

export async function prepareExportDocument(
    root: any,
    resolveImage: (source: string) => Promise<string | null>,
): Promise<string[]> {
    const warningSet = new Set<string>();
    let suppressedWarnings = 0;
    const addWarning = (message: string): void => {
        if (warningSet.has(message)) {
            return;
        }
        if (warningSet.size < maxExportWarnings) {
            warningSet.add(message);
        } else {
            suppressedWarnings++;
        }
    };
    // Do not clone live editor DOM: formulas live in shadow roots there, and
    // diagram/code toggles reflect editing state rather than output semantics.
    for (const node of Array.from<any>(root.querySelectorAll('[data-mdw-caret-anchor], [data-mdw-image-hardbreak-placeholder]'))) {
        node.remove();
    }
    sanitizeExportDomTree(root);
    const usedIds = new Set<string>(reservedExportHeadingIds);
    for (const [index, heading] of Array.from<any>(root.querySelectorAll('h1,h2,h3,h4,h5,h6')).entries()) {
        // Same slug rules as MarkdownToc and MarkdownHeadingSlug.js.
        const slug = String(heading.textContent || '').trim().toLowerCase()
            .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s+/g, '-') || `heading-${index}`;
        const base = (reservedExportHeadingIdPrefix.test(slug) || reservedExportHeadingIdPrefix.test(`${slug}-`))
            ? `heading-${slug}`
            : slug;
        let id = base;
        let suffix = 1;
        while (usedIds.has(id) || reservedExportHeadingIdPrefix.test(id)) { id = `${base}-${suffix++}`; }
        usedIds.add(id);
        heading.id = id;
    }
    for (const link of Array.from<any>(root.querySelectorAll('a[href]'))) {
        const href = link.getAttribute('href') || '';
        if (!href.startsWith('#')) {
            const normalized = normalizeExternalLinkHref(href);
            if (normalized) {
                if (normalized !== href && normalized !== `${href}/`) {
                    link.setAttribute('href', normalized);
                }
            } else {
                link.removeAttribute('href');
            }
        }
    }
    const resources = new Map<string, Promise<string | null>>();
    let totalEmbeddedChars = 0;
    let embeddedImageCount = 0;
    for (const image of Array.from<any>(root.querySelectorAll('img'))) {
        const { altText, width, height } = parseImageAltSizeSpec(image.getAttribute('alt') || '');
        image.setAttribute('alt', altText);
        // With a width, the editor derives height from the image's intrinsic aspect ratio.
        if (width) {
            image.setAttribute('width', String(Math.min(width, imageRenderMaxWidthPx)));
        } else if (height) {
            image.setAttribute('height', String(Math.min(height, maxExportImageHeightPx)));
        }
        const path = image.getAttribute('src') || '';
        if (embeddedImageCount >= maxTotalExportImages || (!resources.has(path) && resources.size >= maxExportImageLookups)) {
            const label = altText || path || 'Image';
            const placeholder = root.ownerDocument.createElement('span');
            placeholder.className = 'export-missing-image';
            placeholder.textContent = `[Image unavailable: ${label}]`;
            image.replaceWith(placeholder);
            addWarning('Some images were skipped because the export image limit was exceeded.');
            continue;
        }
        if (!resources.has(path)) { resources.set(path, resolveImage(path)); }
        let resolved: string | null = null;
        try { resolved = await resources.get(path)!; } catch { /* Report a bounded placeholder below. */ }
        if (resolved && /^data:image\/svg\+xml[;,]/i.test(resolved)) {
            resolved = sanitizeSvgDataUrl(resolved, 20 * 1024 * 1024);
        }
        if (
            resolved &&
            /^data:image\/[a-z0-9.+-]+[;,]/i.test(resolved) &&
            resolved.length <= maxSingleExportImageChars &&
            totalEmbeddedChars + resolved.length <= maxTotalExportImageChars
        ) {
            totalEmbeddedChars += resolved.length;
            embeddedImageCount++;
            image.setAttribute('src', resolved);
        } else {
            const label = altText || path || 'Image';
            const placeholder = root.ownerDocument.createElement('span');
            placeholder.className = 'export-missing-image';
            placeholder.textContent = `[Image unavailable: ${label}]`;
            image.replaceWith(placeholder);
            const exceededBudget = Boolean(
                resolved &&
                /^data:image\/[a-z0-9.+-]+[;,]/i.test(resolved) &&
                resolved.length <= maxSingleExportImageChars &&
                totalEmbeddedChars + resolved.length > maxTotalExportImageChars
            );
            addWarning(
                exceededBudget
                    ? `Image skipped because the total export image size limit was exceeded: ${sanitizeNotificationText(label, 160)}`
                    : `Image unavailable or blocked: ${sanitizeNotificationText(label, 160)}`
            );
        }
    }
    const warnings = [...warningSet];
    if (suppressedWarnings > 0) {
        warnings.push(`And ${suppressedWarnings} more image warnings.`);
    }
    return warnings;
}
