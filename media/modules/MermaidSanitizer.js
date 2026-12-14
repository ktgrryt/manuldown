// @ts-nocheck
/**
 * Shared allowlist-based sanitizer for Mermaid-rendered SVG / foreignObject DOM trees.
 * Used by CodeBlockManager, MermaidViewer, and export.js (via mermaid-sanitizer.bundle.js).
 */

const MERMAID_ALLOWED_TAGS = new Set([
    // SVG structure and shapes
    'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'metadata', 'switch', 'view',
    'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon',
    'text', 'tspan', 'textpath',
    'lineargradient', 'radialgradient', 'stop', 'pattern', 'clippath', 'mask', 'marker',
    'filter', 'feblend', 'fecolormatrix', 'fecomponenttransfer', 'fecomposite',
    'feconvolvematrix', 'fediffuselighting', 'fedisplacementmap', 'fedistantlight',
    'fedropshadow', 'feflood', 'fefunca', 'fefuncb', 'fefuncg', 'fefuncr',
    'fegaussianblur', 'feimage', 'femerge', 'femergenode', 'femorphology',
    'feoffset', 'fepointlight', 'fespecularlighting', 'fespotlight', 'fetile',
    'feturbulence', 'style', 'a', 'foreignobject',
    // Static HTML tags used by Mermaid inside <foreignObject> labels
    'div', 'span', 'p', 'br', 'b', 'i', 'em', 'strong', 'u', 's', 'del', 'ins',
    'sub', 'sup', 'small', 'code', 'pre', 'blockquote',
    'ul', 'ol', 'li', 'dl', 'dt', 'dd',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
    'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'mark', 'kbd', 'abbr', 'cite', 'q', 'time', 'wbr',
]);

const MERMAID_ALLOWED_ATTRS = new Set([
    'id', 'class', 'style', 'role', 'lang', 'dir', 'title', 'tabindex',
    'xmlns', 'xmlns:xlink', 'xmlns:xhtml', 'xml:space', 'xml:lang', 'version', 'baseprofile',
    'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
    'width', 'height', 'viewbox', 'preserveaspectratio', 'overflow',
    'd', 'points', 'pathlength', 'transform', 'transform-origin',
    'dx', 'dy', 'rotate', 'textlength', 'lengthadjust', 'startoffset', 'method', 'spacing',
    'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
    'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset',
    'opacity', 'color', 'display', 'visibility', 'paint-order', 'shape-rendering',
    'text-rendering', 'image-rendering', 'color-interpolation', 'color-interpolation-filters',
    'vector-effect', 'mix-blend-mode', 'isolation', 'pointer-events',
    'font-family', 'font-size', 'font-style', 'font-variant', 'font-weight',
    'font-stretch', 'letter-spacing', 'word-spacing', 'text-anchor', 'text-decoration',
    'dominant-baseline', 'alignment-baseline', 'baseline-shift', 'direction', 'unicode-bidi', 'writing-mode',
    'offset', 'stop-color', 'stop-opacity', 'gradientunits', 'gradienttransform', 'spreadmethod',
    'fx', 'fy', 'fr', 'patternunits', 'patterncontentunits', 'patterntransform',
    'clip-path', 'clip-rule', 'clippathunits', 'mask', 'maskunits', 'maskcontentunits',
    'marker', 'marker-start', 'marker-mid', 'marker-end', 'markerwidth', 'markerheight', 'markerunits',
    'refx', 'refy', 'orient',
    'filter', 'filterunits', 'primitiveunits', 'in', 'in2', 'result', 'mode', 'type', 'values',
    'operator', 'k1', 'k2', 'k3', 'k4', 'order', 'kernelmatrix', 'divisor', 'bias', 'targetx', 'targety',
    'edgemode', 'preservealpha', 'surfacescale', 'diffuseconstant', 'specularconstant', 'specularexponent',
    'scale', 'xchannelselector', 'ychannelselector', 'azimuth', 'elevation', 'stddeviation',
    'flood-color', 'flood-opacity', 'lighting-color', 'tablevalues', 'slope', 'intercept', 'amplitude', 'exponent',
    'radius', 'basefrequency', 'numoctaves', 'seed', 'stitchtiles', 'limitingconeangle',
    'pointsatx', 'pointsaty', 'pointsatz', 'z',
    'href', 'xlink:href', 'focusable',
    // Static HTML label attributes
    'colspan', 'rowspan', 'align', 'valign', 'scope', 'headers', 'start', 'reversed',
]);

const MERMAID_CSS_PRESENTATION_ATTRS = new Set([
    'fill', 'stroke', 'filter', 'clip-path', 'mask',
    'marker', 'marker-start', 'marker-mid', 'marker-end',
    'color', 'stop-color', 'flood-color', 'lighting-color',
    'background-image',
]);

const SAFE_FRAGMENT_REF = /^#[A-Za-z0-9_.:-]+$/;
const RESERVED_MERMAID_IDS = new Set([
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
const SAFE_MERMAID_ID = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;
const RESERVED_MERMAID_ID_PREFIX = /^(?:editor-|toc-|toolbar-|manuldown-|transcript-|backlinks-|side-panel-|link-|md-image-cleanup-|insert-command-)/i;

function isReservedMermaidId(idValue) {
    const lower = String(idValue || '').trim().toLowerCase();
    return Boolean(lower) && (RESERVED_MERMAID_IDS.has(lower) || RESERVED_MERMAID_ID_PREFIX.test(lower));
}

function isInsideForeignObject(element) {
    let current = element?.parentElement || element?.parentNode || null;
    while (current) {
        if (String(current.tagName || '').toLowerCase() === 'foreignobject') {
            return true;
        }
        current = current.parentElement || current.parentNode || null;
    }
    return false;
}

function isAllowedMermaidAttribute(lowerName) {
    if (MERMAID_ALLOWED_ATTRS.has(lowerName)) {
        return true;
    }
    if (/^aria-[a-z0-9-]+$/.test(lowerName)) {
        return true;
    }
    if (/^data-[a-z0-9_-]+$/.test(lowerName)) {
        return true;
    }
    return false;
}

function replaceMermaidCssFunctionCalls(cssText, pattern, replacement) {
    let result = '';
    let lastIndex = 0;
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(cssText)) !== null) {
        result += cssText.slice(lastIndex, match.index);
        let depth = 1;
        let i = pattern.lastIndex;
        const argStart = i;
        let quote = '';
        while (i < cssText.length && depth > 0) {
            const ch = cssText[i];
            if (quote) {
                if (ch === '\\' && i + 1 < cssText.length) {
                    i += 2;
                    continue;
                }
                if (ch === quote) quote = '';
            } else if (ch === '"' || ch === '\'') {
                quote = ch;
            } else if (ch === '(') {
                depth++;
            } else if (ch === ')') {
                depth--;
            }
            i++;
        }
        const innerArg = depth === 0 ? cssText.slice(argStart, i - 1) : cssText.slice(argStart, i);
        result += typeof replacement === 'function' ? replacement(innerArg) : replacement;
        lastIndex = i;
        pattern.lastIndex = i;
    }
    return lastIndex === 0 ? cssText : result + cssText.slice(lastIndex);
}

function normalizeMermaidCssInput(cssText) {
    return String(cssText || '').replace(/\r\n?|\f/g, '\n');
}

function decodeMermaidCssEscapes(cssText) {
    return normalizeMermaidCssInput(cssText).replace(/\\([0-9a-f]{1,6})[\t\n ]?|\\([^\n])/gi, (_match, hex, literal) => {
        if (hex) {
            const codePoint = Number.parseInt(hex, 16);
            if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
                return String.fromCodePoint(codePoint);
            }
            return '';
        }
        return literal || '';
    });
}

function hasDisallowedMermaidCssUrl(cssText) {
    const urlPattern = /url\s*\(/gi;
    let match;
    while ((match = urlPattern.exec(cssText)) !== null) {
        let depth = 1;
        let i = urlPattern.lastIndex;
        const argStart = i;
        let quote = '';
        while (i < cssText.length && depth > 0) {
            const ch = cssText[i];
            if (quote) {
                if (ch === '\\' && i + 1 < cssText.length) {
                    i += 2;
                    continue;
                }
                if (ch === quote) quote = '';
            } else if (ch === '"' || ch === '\'') {
                quote = ch;
            } else if (ch === '(') {
                depth++;
            } else if (ch === ')') {
                depth--;
            }
            i++;
        }
        if (depth !== 0) return true;
        const cleaned = cssText.slice(argStart, i - 1).trim().replace(/^['"]|['"]$/g, '').trim();
        if (!SAFE_FRAGMENT_REF.test(cleaned)) return true;
        urlPattern.lastIndex = i;
    }
    return false;
}

export function sanitizeMermaidCssText(cssText) {
    let sanitized = normalizeMermaidCssInput(cssText);
    for (let pass = 0; pass < 8; pass++) {
        const previous = sanitized;
        sanitized = sanitized.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
        if (sanitized.includes('\\')) {
            const decoded = decodeMermaidCssEscapes(sanitized);
            if (/@import\b|url\s*\(|(?:(?:-webkit-)?image-set|image|cross-fade|src|expression)\s*\(|javascript\s*:|-moz-binding|behavior\s*:|(?:^|[;{\s])(?:position|z-index|inset(?:-(?:block|inline)(?:-(?:start|end))?)?)\s*:/i.test(decoded)) {
                sanitized = decoded;
            }
        }
        sanitized = sanitized.replace(/@import\b[\s\S]*?(?:;|$)/gi, ' ');
        sanitized = replaceMermaidCssFunctionCalls(sanitized, /url\s*\(/gi, rawArg => {
            const cleaned = String(rawArg || '').trim().replace(/^['"]|['"]$/g, '').trim();
            if (SAFE_FRAGMENT_REF.test(cleaned)) {
                return `url(${cleaned})`;
            }
            return 'none';
        });
        sanitized = replaceMermaidCssFunctionCalls(sanitized, /(?:(?:-webkit-)?image-set|image|cross-fade|src|expression)\s*\(/gi, 'none');
        sanitized = sanitized
            .replace(/(?:-moz-binding|behavior)\s*:[^;{}]+/gi, ' ')
            .replace(/(^|[;{\s])(?:position|z-index|inset(?:-(?:block|inline)(?:-(?:start|end))?)?)\s*:[^;{}]*(?:;|$)?/gi, '$1')
            .replace(/javascript\s*:/gi, ' ');
        if (sanitized === previous) {
            break;
        }
    }
    const finalDecoded = decodeMermaidCssEscapes(sanitized.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ''));
    const selectorScanText = finalDecoded.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g, '""');
    if (
        finalDecoded.includes('<') ||
        sanitized.includes('<') ||
        /@import\b|(?:(?:-webkit-)?image-set|image|cross-fade|src|expression)\s*\(|javascript\s*:|-moz-binding|behavior\s*:|(?:^|[;{\s])(?:position|z-index|inset(?:-(?:block|inline)(?:-(?:start|end))?)?)\s*:|:has\s*\(|:root\b/i.test(finalDecoded) ||
        /(?:^|[;{}])\s*[^{};]*&[^{};]*\{/.test(selectorScanText) ||
        hasDisallowedMermaidCssUrl(finalDecoded)
    ) {
        return '';
    }
    return sanitized;
}

export function sanitizeMermaidDomTree(root, options = {}) {
    if (!root || typeof root.querySelectorAll !== 'function') {
        return;
    }
    const includeRoot = options.includeRoot === true;
    const idMap = options.idMap instanceof Map ? options.idMap : null;
    const transformText = typeof options.transformText === 'function' ? options.transformText : (text => text);
    const disableFocus = options.disableFocus === true;

    const elements = includeRoot
        ? [root, ...Array.from(root.querySelectorAll('*'))]
        : Array.from(root.querySelectorAll('*'));

    for (const element of elements) {
        const tagName = String(element.tagName || '').toLowerCase();
        if (
            (!(includeRoot && element === root) && !MERMAID_ALLOWED_TAGS.has(tagName)) ||
            (tagName === 'style' && isInsideForeignObject(element))
        ) {
            element.remove();
            continue;
        }
        for (const attr of Array.from(element.attributes || [])) {
            const lower = String(attr.name || '').toLowerCase();
            if (!isAllowedMermaidAttribute(lower)) {
                element.removeAttribute(attr.name);
                continue;
            }
            const rawValue = String(attr.value || '');
            if (lower === 'href' || lower === 'xlink:href') {
                const trimmed = rawValue.trim();
                if (!SAFE_FRAGMENT_REF.test(trimmed)) {
                    element.removeAttribute(attr.name);
                } else {
                    const nextVal = transformText(trimmed);
                    if (nextVal !== attr.value) {
                        element.setAttribute(attr.name, nextVal);
                    }
                }
            } else if (lower === 'style') {
                const cleanedStyle = transformText(sanitizeMermaidCssText(rawValue));
                if (cleanedStyle.trim()) {
                    element.setAttribute(attr.name, cleanedStyle);
                } else {
                    element.removeAttribute(attr.name);
                }
            } else if (lower === 'id') {
                const trimmedId = rawValue.trim();
                if (idMap) {
                    const mapped = idMap.get(rawValue);
                    if (mapped && SAFE_MERMAID_ID.test(mapped) && !isReservedMermaidId(mapped)) {
                        element.id = mapped;
                    } else if (!SAFE_MERMAID_ID.test(trimmedId) || isReservedMermaidId(trimmedId)) {
                        element.removeAttribute(attr.name);
                    } else if (trimmedId !== rawValue) {
                        element.setAttribute(attr.name, trimmedId);
                    }
                } else if (!SAFE_MERMAID_ID.test(trimmedId) || isReservedMermaidId(trimmedId)) {
                    element.removeAttribute(attr.name);
                } else if (trimmedId !== rawValue) {
                    element.setAttribute(attr.name, trimmedId);
                }
            } else if (
                MERMAID_CSS_PRESENTATION_ATTRS.has(lower) ||
                rawValue.includes('\\') ||
                /url\s*\(|(?:(?:-webkit-)?image-set|image|cross-fade|src)\s*\(|javascript\s*:|expression\s*\(/i.test(rawValue)
            ) {
                const cleanedVal = transformText(sanitizeMermaidCssText(rawValue));
                element.setAttribute(attr.name, cleanedVal);
            } else if (idMap && (lower === 'aria-labelledby' || lower === 'aria-describedby')) {
                element.setAttribute(
                    attr.name,
                    rawValue.split(/\s+/).map(id => idMap.get(id) || id).join(' ')
                );
            } else if (idMap && rawValue.includes('#')) {
                element.setAttribute(attr.name, transformText(rawValue));
            }
        }
        if (tagName === 'style') {
            element.textContent = transformText(sanitizeMermaidCssText(element.textContent || ''));
        }
        if (disableFocus && (element.hasAttribute('tabindex') || tagName === 'a')) {
            element.setAttribute('tabindex', '-1');
        }
    }
}
