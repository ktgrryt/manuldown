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
const MAX_MERMAID_USE_DEPTH = 12;
const MAX_MERMAID_EXPANDED_NODES = 20000;
const MERMAID_ROOT_VAR_RULE_PATTERN = /(#[A-Za-z_][A-Za-z0-9_.:-]*)\s+:root\s*\{([^{}]*)\}/gi;
const SAFE_MERMAID_FONT_DECL_PATTERN = /^--mermaid-(?:alt-)?font-family\s*:\s*[^;{}<>\\]+$/i;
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
        if (
            lowerName === 'data-exclude-from-markdown' ||
            lowerName.startsWith('data-mdw-') ||
            lowerName.startsWith('data-export-')
        ) {
            return false;
        }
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
    return normalizeMermaidCssInput(cssText)
        .replace(/\\\n/g, '')
        .replace(/\\([0-9a-f]{1,6})[\t\n ]?|\\([^\n])/gi, (_match, hex, literal) => {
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

function rewriteSafeMermaidRootFontRules(cssText) {
    return cssText.replace(MERMAID_ROOT_VAR_RULE_PATTERN, (match, idSelector, body) => {
        const declarations = String(body || '')
            .split(';')
            .map(part => part.trim())
            .filter(Boolean);
        if (declarations.length === 0) {
            return '';
        }
        if (declarations.every(decl => SAFE_MERMAID_FONT_DECL_PATTERN.test(decl))) {
            return `${idSelector}{${declarations.join(';')};}`;
        }
        return match;
    });
}

function hasMermaidCssStructuralEscape(cssText) {
    const normalized = normalizeMermaidCssInput(cssText);
    const escapePattern = /\\([0-9a-f]{1,6})[\t\n ]?|\\([^\n])/gi;
    let match;
    while ((match = escapePattern.exec(normalized)) !== null) {
        let decoded = '';
        if (match[1]) {
            const codePoint = Number.parseInt(match[1], 16);
            if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff || codePoint < 0x20 || codePoint === 0x7f) {
                return true;
            }
            decoded = String.fromCodePoint(codePoint);
        } else {
            decoded = match[2] || '';
        }
        if (/['"\\{}();&<@/*]/.test(decoded)) {
            return true;
        }
    }
    return false;
}

function isSelectorScopedTo(selector, scopeSelector) {
    const trimmed = String(selector || '').trim();
    if (!trimmed || !trimmed.startsWith(scopeSelector)) {
        return false;
    }
    if (trimmed.length === scopeSelector.length) {
        return true;
    }
    const next = trimmed[scopeSelector.length];
    if (!/[\s>.:[#]/.test(next)) {
        return false;
    }
    // Walk past any compound selector attached directly to scopeSelector
    // (classes, IDs, attributes, pseudo-classes) until the first top-level combinator.
    // Disallow sibling combinators (~, +) that can escape outside the scoped diagram.
    let i = scopeSelector.length;
    let parenDepth = 0;
    let bracketDepth = 0;
    let quote = '';
    while (i < trimmed.length) {
        const ch = trimmed[i];
        if (quote) {
            if (ch === '\\' && i + 1 < trimmed.length) {
                i += 2;
                continue;
            }
            if (ch === quote) quote = '';
            i++;
            continue;
        }
        if (ch === '"' || ch === '\'') {
            quote = ch;
            i++;
            continue;
        }
        if (ch === '(') {
            parenDepth++;
            i++;
            continue;
        }
        if (ch === ')') {
            parenDepth = Math.max(0, parenDepth - 1);
            i++;
            continue;
        }
        if (ch === '[') {
            bracketDepth++;
            i++;
            continue;
        }
        if (ch === ']') {
            bracketDepth = Math.max(0, bracketDepth - 1);
            i++;
            continue;
        }
        if (parenDepth === 0 && bracketDepth === 0) {
            if (ch === '~' || ch === '+') {
                return false;
            }
            if (/\s/.test(ch) || ch === '>') {
                while (i < trimmed.length && /\s/.test(trimmed[i])) {
                    i++;
                }
                if (i < trimmed.length && (trimmed[i] === '~' || trimmed[i] === '+')) {
                    return false;
                }
                return true;
            }
        }
        i++;
    }
    return true;
}

function splitCssSelectors(selectorList) {
    const parts = [];
    let start = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    let quote = '';
    for (let i = 0; i < selectorList.length; i++) {
        const ch = selectorList[i];
        if (quote) {
            if (ch === '\\' && i + 1 < selectorList.length) {
                i++;
                continue;
            }
            if (ch === quote) quote = '';
            continue;
        }
        if (ch === '"' || ch === '\'') {
            quote = ch;
        } else if (ch === '(') {
            parenDepth++;
        } else if (ch === ')') {
            parenDepth = Math.max(0, parenDepth - 1);
        } else if (ch === '[') {
            bracketDepth++;
        } else if (ch === ']') {
            bracketDepth = Math.max(0, bracketDepth - 1);
        } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
            parts.push(selectorList.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(selectorList.slice(start));
    return parts;
}

function isMermaidCssScoped(cssText, scopeSelector, depth = 0) {
    if (depth > 8) {
        return false;
    }
    let i = 0;
    const len = cssText.length;
    while (i < len) {
        while (i < len && /[\s;]/.test(cssText[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }
        const headerStart = i;
        let quote = '';
        let parenDepth = 0;
        let bracketDepth = 0;
        while (i < len) {
            const ch = cssText[i];
            if (quote) {
                if (ch === '\\' && i + 1 < len) {
                    i += 2;
                    continue;
                }
                if (ch === quote) quote = '';
            } else if (ch === '"' || ch === '\'') {
                quote = ch;
            } else if (ch === '(') {
                parenDepth++;
            } else if (ch === ')') {
                parenDepth = Math.max(0, parenDepth - 1);
            } else if (ch === '[') {
                bracketDepth++;
            } else if (ch === ']') {
                bracketDepth = Math.max(0, bracketDepth - 1);
            } else if (parenDepth === 0 && bracketDepth === 0 && (ch === '{' || ch === ';' || ch === '}')) {
                break;
            }
            i++;
        }
        if (i >= len || cssText[i] !== '{') {
            return false;
        }
        const header = cssText.slice(headerStart, i).trim();
        const blockStart = i + 1;
        let braceDepth = 1;
        i = blockStart;
        quote = '';
        while (i < len && braceDepth > 0) {
            const ch = cssText[i];
            if (quote) {
                if (ch === '\\' && i + 1 < len) {
                    i += 2;
                    continue;
                }
                if (ch === quote) quote = '';
            } else if (ch === '"' || ch === '\'') {
                quote = ch;
            } else if (ch === '{') {
                braceDepth++;
            } else if (ch === '}') {
                braceDepth--;
            }
            i++;
        }
        if (braceDepth !== 0) {
            return false;
        }
        const blockBody = cssText.slice(blockStart, i - 1);
        if (header.startsWith('@')) {
            const atName = header.match(/^@([a-z-]+)/i)?.[1]?.toLowerCase() || '';
            if (atName === 'keyframes') {
                continue;
            }
            if (['media', 'supports', 'layer', 'container', 'starting-style'].includes(atName)) {
                if (!isMermaidCssScoped(blockBody, scopeSelector, depth + 1)) {
                    return false;
                }
                continue;
            }
            return false;
        }
        const selectors = splitCssSelectors(header);
        if (selectors.length === 0 || !selectors.every(sel => isSelectorScopedTo(sel, scopeSelector))) {
            return false;
        }
    }
    return true;
}

function validateMermaidUseGraph(root) {
    const idMap = new Map();
    const rootUseRefs = [];
    let totalStaticNodes = 0;
    let totalUseRefEdges = 0;
    let exceeded = false;

    const visit = (node, ancestorRecords) => {
        if (exceeded || !node || node.nodeType !== 1) {
            return;
        }
        totalStaticNodes++;
        if (totalStaticNodes > MAX_MERMAID_EXPANDED_NODES) {
            exceeded = true;
            return;
        }
        for (const rec of ancestorRecords) {
            rec.staticCount++;
        }
        const tag = String(node.tagName || '').toLowerCase();
        const id = node.getAttribute?.('id') || '';
        let currentRecord = null;
        if (id && !idMap.has(id)) {
            currentRecord = { staticCount: 1, useRefs: [] };
            idMap.set(id, currentRecord);
        }
        if (tag === 'use') {
            const targets = [];
            for (const attrName of ['href', 'xlink:href']) {
                const val = (node.getAttribute?.(attrName) || '').trim();
                if (val.startsWith('#') && val.length > 1) {
                    targets.push(val.slice(1));
                }
            }
            for (const target of targets) {
                if (++totalUseRefEdges > MAX_MERMAID_EXPANDED_NODES) {
                    exceeded = true;
                    return;
                }
                rootUseRefs.push(target);
                for (const rec of ancestorRecords) {
                    if (++totalUseRefEdges > MAX_MERMAID_EXPANDED_NODES) {
                        exceeded = true;
                        return;
                    }
                    rec.useRefs.push(target);
                }
                if (currentRecord) {
                    if (++totalUseRefEdges > MAX_MERMAID_EXPANDED_NODES) {
                        exceeded = true;
                        return;
                    }
                    currentRecord.useRefs.push(target);
                }
            }
        }
        const nextAncestors = currentRecord ? [...ancestorRecords, currentRecord] : ancestorRecords;
        for (const child of Array.from(node.children || [])) {
            visit(child, nextAncestors);
            if (exceeded) return;
        }
    };

    if (root.nodeType === 1) {
        visit(root, []);
    } else {
        for (const child of Array.from(root.children || [])) {
            visit(child, []);
            if (exceeded) break;
        }
    }
    if (exceeded) {
        return false;
    }
    if (rootUseRefs.length === 0) {
        return true;
    }

    const memo = new Map();
    const visiting = new Set();
    const measure = (id) => {
        if (visiting.has(id)) {
            return null;
        }
        const cached = memo.get(id);
        if (cached) {
            return cached;
        }
        const record = idMap.get(id);
        if (!record) {
            return { nodes: 0, depth: 0 };
        }
        visiting.add(id);
        let nodes = record.staticCount;
        if (nodes > MAX_MERMAID_EXPANDED_NODES) {
            visiting.delete(id);
            return null;
        }
        let maxChildDepth = 0;
        for (const target of record.useRefs) {
            const child = measure(target);
            if (!child) {
                visiting.delete(id);
                return null;
            }
            const nextDepth = child.depth + 1;
            if (nextDepth > MAX_MERMAID_USE_DEPTH) {
                visiting.delete(id);
                return null;
            }
            if (nextDepth > maxChildDepth) {
                maxChildDepth = nextDepth;
            }
            nodes += child.nodes;
            if (nodes > MAX_MERMAID_EXPANDED_NODES) {
                visiting.delete(id);
                return null;
            }
        }
        visiting.delete(id);
        const result = { nodes, depth: maxChildDepth };
        memo.set(id, result);
        return result;
    };

    let totalExpanded = totalStaticNodes;
    for (const target of rootUseRefs) {
        const result = measure(target);
        if (!result || result.depth + 1 > MAX_MERMAID_USE_DEPTH) {
            return false;
        }
        totalExpanded += result.nodes;
        if (totalExpanded > MAX_MERMAID_EXPANDED_NODES) {
            return false;
        }
    }
    return true;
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

export function sanitizeMermaidCssText(cssText, options = {}) {
    let sanitized = normalizeMermaidCssInput(cssText);
    const scopeSelector = typeof options?.scopeSelector === 'string' && /^#[A-Za-z_][A-Za-z0-9_.:-]*$/.test(options.scopeSelector)
        ? options.scopeSelector
        : '';
    for (let pass = 0; pass < 8; pass++) {
        const previous = sanitized;
        sanitized = sanitized.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
        sanitized = rewriteSafeMermaidRootFontRules(sanitized);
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
    const rawWithoutComments = sanitized.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
    const finalDecoded = decodeMermaidCssEscapes(rawWithoutComments);
    const selectorScanText = finalDecoded.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g, '""');
    const rawSelectorScanText = rawWithoutComments.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g, '""');
    if (
        finalDecoded.includes('<') ||
        sanitized.includes('<') ||
        hasMermaidCssStructuralEscape(rawWithoutComments) ||
        /@import\b|(?:(?:-webkit-)?image-set|image|cross-fade|src|expression)\s*\(|javascript\s*:|-moz-binding|behavior\s*:|(?:^|[;{\s])(?:position|z-index|inset(?:-(?:block|inline)(?:-(?:start|end))?)?)\s*:|:has\s*\(|:root\b/i.test(finalDecoded) ||
        /(?:^|[;{}])\s*[^{};]*&[^{};]*\{/.test(selectorScanText) ||
        /(?:^|[;{}])\s*[^{};]*&[^{};]*\{/.test(rawSelectorScanText) ||
        hasDisallowedMermaidCssUrl(finalDecoded) ||
        (scopeSelector && (!isMermaidCssScoped(rawWithoutComments, scopeSelector) || !isMermaidCssScoped(finalDecoded, scopeSelector)))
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
    const scopeSelector = typeof options.scopeSelector === 'string' ? options.scopeSelector : '';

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
            element.textContent = transformText(sanitizeMermaidCssText(element.textContent || '', { scopeSelector }));
        }
        if (disableFocus && (element.hasAttribute('tabindex') || tagName === 'a')) {
            element.setAttribute('tabindex', '-1');
        }
    }
    if (!validateMermaidUseGraph(root)) {
        for (const useEl of Array.from(root.querySelectorAll('use'))) {
            useEl.remove();
        }
    }
}
