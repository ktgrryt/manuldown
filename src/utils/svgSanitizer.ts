import { TextDecoder } from 'util';
import { decodeImageDataUrl } from './importedImages';

const ALLOWED_SVG_TAGS = new Set([
    'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'metadata', 'switch', 'view',
    'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon',
    'text', 'tspan', 'textpath',
    'lineargradient', 'radialgradient', 'stop', 'pattern', 'clippath', 'mask', 'marker',
    'filter', 'feblend', 'fecolormatrix', 'fecomponenttransfer', 'fecomposite',
    'feconvolvematrix', 'fediffuselighting', 'fedisplacementmap', 'fedistantlight',
    'fedropshadow', 'feflood', 'fefunca', 'fefuncb', 'fefuncg', 'fefuncr',
    'fegaussianblur', 'feimage', 'femerge', 'femergenode', 'femorphology',
    'feoffset', 'fepointlight', 'fespecularlighting', 'fespotlight', 'fetile',
    'feturbulence', 'style', 'image',
]);

const FORBIDDEN_ATTR_NAMES = new Set([
    'src', 'srcset', 'action', 'formaction', 'target', 'ping', 'poster',
    'background', 'dynsrc', 'lowsrc', 'data', 'codebase', 'archive', 'cite',
]);

const ALLOWED_SVG_ATTRS = new Set([
    'id', 'class', 'style', 'role', 'lang', 'tabindex',
    'xmlns', 'xmlns:xlink', 'xml:space', 'xml:lang', 'version', 'baseprofile',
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
    'marker-start', 'marker-mid', 'marker-end', 'markerwidth', 'markerheight', 'markerunits',
    'refx', 'refy', 'orient',
    'filter', 'filterunits', 'primitiveunits', 'in', 'in2', 'result', 'mode', 'type', 'values',
    'operator', 'k1', 'k2', 'k3', 'k4', 'order', 'kernelmatrix', 'divisor', 'bias', 'targetx', 'targety',
    'edgemode', 'preservealpha', 'surfacescale', 'diffuseconstant', 'specularconstant', 'specularexponent',
    'scale', 'xchannelselector', 'ychannelselector', 'azimuth', 'elevation', 'stddeviation',
    'flood-color', 'flood-opacity', 'tablevalues', 'slope', 'intercept', 'amplitude', 'exponent',
    'radius', 'basefrequency', 'numoctaves', 'seed', 'stitchtiles', 'limitingconeangle',
    'pointsatx', 'pointsaty', 'pointsatz', 'z',
    'href', 'xlink:href', 'focusable',
]);

const SAFE_XML_NAME = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;
const SAFE_FRAGMENT_REF = /^#[A-Za-z0-9_.:-]+$/;
const SAFE_RASTER_DATA_URL = /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i;
const MAX_SVG_DEPTH = 128;
const MAX_SVG_USE_DEPTH = 12;
const MAX_SVG_EXPANDED_NODES = 20000;

interface SvgUseNodeRecord {
    staticCount: number;
    useRefs: string[];
}

function validateSvgUseGraph(
    totalStaticNodes: number,
    rootUseRefs: readonly string[],
    idMap: ReadonlyMap<string, SvgUseNodeRecord>
): boolean {
    if (totalStaticNodes > MAX_SVG_EXPANDED_NODES) {
        return false;
    }
    if (rootUseRefs.length === 0) {
        return true;
    }

    const memo = new Map<string, { nodes: number; depth: number }>();
    const visiting = new Set<string>();

    const measure = (id: string): { nodes: number; depth: number } | null => {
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
        if (nodes > MAX_SVG_EXPANDED_NODES) {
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
            if (nextDepth > MAX_SVG_USE_DEPTH) {
                visiting.delete(id);
                return null;
            }
            if (nextDepth > maxChildDepth) {
                maxChildDepth = nextDepth;
            }
            nodes += child.nodes;
            if (nodes > MAX_SVG_EXPANDED_NODES) {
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
        if (!result) {
            return false;
        }
        if (result.depth + 1 > MAX_SVG_USE_DEPTH) {
            return false;
        }
        totalExpanded += result.nodes;
        if (totalExpanded > MAX_SVG_EXPANDED_NODES) {
            return false;
        }
    }
    return true;
}

function decodeXmlEntities(value: string): string {
    return value.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z]+));/gi, (match, hex, dec, named) => {
        if (hex) {
            const cp = Number.parseInt(hex, 16);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        }
        if (dec) {
            const cp = Number.parseInt(dec, 10);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        }
        switch (String(named).toLowerCase()) {
            case 'amp': return '&';
            case 'lt': return '<';
            case 'gt': return '>';
            case 'quot': return '"';
            case 'apos': return '\'';
            default: return match;
        }
    });
}

function escapeXmlAttr(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function escapeXmlText(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function normalizeCssInput(cssText: string): string {
    return String(cssText || '').replace(/\r\n?|\f/g, '\n');
}

function decodeCssEscapes(cssText: string): string {
    return normalizeCssInput(cssText)
        .replace(/\\\n/g, '')
        .replace(/\\([0-9a-f]{1,6})[\t\n ]?|\\([^\n])/gi, (_m, hex, lit) => {
            if (hex) {
                const cp = Number.parseInt(hex, 16);
                return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
            }
            return lit || '';
        });
}

function replaceCssFunctionCalls(
    cssText: string,
    pattern: RegExp,
    replacement: string | ((innerArg: string) => string)
): string {
    let result = '';
    let lastIndex = 0;
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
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
                if (ch === quote) {
                    quote = '';
                }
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

const CSS_PRESENTATION_ATTRS = new Set([
    'fill', 'stroke', 'filter', 'clip-path', 'mask',
    'marker', 'marker-start', 'marker-mid', 'marker-end',
    'color', 'stop-color', 'flood-color', 'lighting-color',
    'background', 'background-image',
]);

const FORBIDDEN_CSS_TOKEN_PATTERN = /@import\b|url\s*\(|(?:(?:-webkit-)?image-set|image|cross-fade|src|expression)\s*\(|javascript\s*:|-moz-binding|behavior\s*:/i;
const FORBIDDEN_CSS_FINAL_PATTERN = /@import\b|(?:(?:-webkit-)?image-set|image|cross-fade|src|expression)\s*\(|javascript\s*:|-moz-binding|behavior\s*:/i;

function hasDisallowedCssUrl(cssText: string): boolean {
    const pattern = /url\s*\(/gi;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(cssText)) !== null) {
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
                if (ch === quote) {
                    quote = '';
                }
            } else if (ch === '"' || ch === '\'') {
                quote = ch;
            } else if (ch === '(') {
                depth++;
            } else if (ch === ')') {
                depth--;
            }
            i++;
        }
        if (depth !== 0) {
            return true;
        }
        const cleaned = cssText.slice(argStart, i - 1).trim().replace(/^['"]|['"]$/g, '').trim();
        if (!SAFE_FRAGMENT_REF.test(cleaned)) {
            return true;
        }
        pattern.lastIndex = i;
    }
    return false;
}

export function sanitizeSvgCss(cssText: string): string {
    let sanitized = normalizeCssInput(cssText);
    for (let pass = 0; pass < 8; pass++) {
        const previous = sanitized;
        sanitized = sanitized.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
        if (sanitized.includes('\\')) {
            const decoded = decodeCssEscapes(sanitized);
            if (FORBIDDEN_CSS_TOKEN_PATTERN.test(decoded)) {
                sanitized = decoded;
            }
        }
        sanitized = sanitized.replace(/@import\b[\s\S]*?(?:;|$)/gi, ' ');
        sanitized = replaceCssFunctionCalls(sanitized, /url\s*\(/gi, rawArg => {
            const cleaned = String(rawArg || '').trim().replace(/^['"]|['"]$/g, '').trim();
            return SAFE_FRAGMENT_REF.test(cleaned) ? `url(${cleaned})` : 'none';
        });
        sanitized = replaceCssFunctionCalls(sanitized, /(?:(?:-webkit-)?image-set|image|cross-fade|src|expression)\s*\(/gi, 'none');
        sanitized = sanitized
            .replace(/(?:-moz-binding|behavior)\s*:[^;{}]+/gi, ' ')
            .replace(/javascript\s*:/gi, ' ');
        if (sanitized === previous) {
            break;
        }
    }
    const finalDecoded = decodeCssEscapes(sanitized.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ''));
    if (FORBIDDEN_CSS_FINAL_PATTERN.test(finalDecoded) || hasDisallowedCssUrl(finalDecoded)) {
        return '';
    }
    return sanitized;
}

function sanitizeAttributeValue(tagLower: string, attrLower: string, rawValue: string): string | null {
    const decoded = decodeXmlEntities(rawValue);
    if (attrLower === 'href' || attrLower === 'xlink:href') {
        const trimmed = decoded.trim();
        if (SAFE_FRAGMENT_REF.test(trimmed)) {
            return trimmed;
        }
        if ((tagLower === 'image' || tagLower === 'feimage') && SAFE_RASTER_DATA_URL.test(trimmed)) {
            return trimmed;
        }
        return null;
    }
    if (attrLower === 'style') {
        const cleaned = sanitizeSvgCss(decoded).trim();
        return cleaned ? cleaned : null;
    }
    if (attrLower === 'xmlns') {
        return decoded.trim() === 'http://www.w3.org/2000/svg' ? 'http://www.w3.org/2000/svg' : null;
    }
    if (attrLower === 'xmlns:xlink') {
        return decoded.trim() === 'http://www.w3.org/1999/xlink' ? 'http://www.w3.org/1999/xlink' : null;
    }
    // Presentation attributes like fill/stroke/clip-path/mask/filter/marker-* are parsed as CSS values.
    // Always decode/sanitize CSS escapes and functional notations such as url()/image-set().
    if (
        CSS_PRESENTATION_ATTRS.has(attrLower) ||
        decoded.includes('\\') ||
        /url\s*\(|(?:(?:-webkit-)?image-set|image)\s*\(|javascript\s*:|expression\s*\(/i.test(decoded)
    ) {
        return sanitizeSvgCss(decoded);
    }
    return decoded;
}

function isAllowedAttribute(attrLower: string): boolean {
    if (attrLower.startsWith('on') || FORBIDDEN_ATTR_NAMES.has(attrLower)) {
        return false;
    }
    if (ALLOWED_SVG_ATTRS.has(attrLower)) {
        return true;
    }
    if (attrLower.startsWith('aria-')) {
        return true;
    }
    return false;
}

interface ParsedAttributesResult {
    attrs: Array<{ name: string; value: string }>;
    selfClosing: boolean;
    endIndex: number;
}

function parseStartTagAttributes(source: string, startIndex: number): ParsedAttributesResult | null {
    const len = source.length;
    let i = startIndex;
    const attrs: Array<{ name: string; value: string }> = [];

    while (i < len) {
        while (i < len && /[\s]/.test(source[i])) {
            i++;
        }
        if (i >= len) {
            return null;
        }
        if (source[i] === '>') {
            return { attrs, selfClosing: false, endIndex: i + 1 };
        }
        if (source[i] === '/' && source[i + 1] === '>') {
            return { attrs, selfClosing: true, endIndex: i + 2 };
        }
        const nameStart = i;
        while (i < len && !/[\s=/>]/.test(source[i])) {
            i++;
        }
        const name = source.slice(nameStart, i);
        if (!name || !SAFE_XML_NAME.test(name)) {
            return null;
        }
        while (i < len && /[\s]/.test(source[i])) {
            i++;
        }
        let value = '';
        if (source[i] === '=') {
            i++;
            while (i < len && /[\s]/.test(source[i])) {
                i++;
            }
            if (i >= len) {
                return null;
            }
            const quote = source[i];
            if (quote === '"' || quote === '\'') {
                i++;
                const valStart = i;
                const closeQuote = source.indexOf(quote, i);
                if (closeQuote === -1) {
                    return null;
                }
                value = source.slice(valStart, closeQuote);
                i = closeQuote + 1;
            } else {
                const valStart = i;
                while (i < len && !/[\s/>]/.test(source[i])) {
                    i++;
                }
                value = source.slice(valStart, i);
            }
        }
        attrs.push({ name, value });
    }
    return null;
}

/**
 * Sanitize an SVG document using a strict element & attribute whitelist.
 * Strips scripts, event handlers, foreignObject, animations, external URLs,
 * unsafe CSS, and XML processing instructions while preserving static vector markup.
 */
export function sanitizeSvgMarkup(rawSource: string): string | null {
    if (typeof rawSource !== 'string' || !rawSource) {
        return null;
    }
    if (/<!DOCTYPE|<!ENTITY|<!ELEMENT|<!ATTLIST|<!NOTATION|\u0000/i.test(rawSource)) {
        return null;
    }

    let source = rawSource.replace(/^\uFEFF/, '').trim();
    if (source.startsWith('<?xml')) {
        const declEnd = source.indexOf('?>');
        if (declEnd === -1) {
            return null;
        }
        source = source.slice(declEnd + 2).trim();
    }

    const len = source.length;
    let i = 0;
    const output: string[] = [];
    const openStack: Array<{ name: string; lower: string; allowed: boolean; idRecord?: SvgUseNodeRecord }> = [];
    const idMap = new Map<string, SvgUseNodeRecord>();
    const rootUseRefs: string[] = [];
    let totalStaticNodes = 0;
    let totalUseRefEdges = 0;
    let styleBuffer: string[] | null = null;
    let skippedDepth = 0;
    let sawRootSvg = false;
    let rootClosed = false;

    const isInsideStyle = (): boolean =>
        skippedDepth === 0 && openStack.length > 0 && openStack[openStack.length - 1].lower === 'style';

    while (i < len) {
        const lt = source.indexOf('<', i);
        if (lt === -1) {
            const trailing = source.slice(i);
            if (!sawRootSvg || (rootClosed && trailing.trim() !== '')) {
                return null;
            }
            if (skippedDepth === 0 && !rootClosed) {
                if (isInsideStyle() && styleBuffer) {
                    styleBuffer.push(decodeXmlEntities(trailing));
                } else {
                    output.push(trailing);
                }
            }
            break;
        }

        if (lt > i) {
            const textChunk = source.slice(i, lt);
            if (!sawRootSvg) {
                if (textChunk.trim() !== '') {
                    return null;
                }
            } else if (rootClosed) {
                if (textChunk.trim() !== '') {
                    return null;
                }
            } else if (skippedDepth === 0) {
                if (isInsideStyle() && styleBuffer) {
                    styleBuffer.push(decodeXmlEntities(textChunk));
                } else {
                    output.push(textChunk);
                }
            }
        }

        i = lt;

        // Comment: <!-- ... -->
        if (source.startsWith('<!--', i)) {
            const end = source.indexOf('-->', i + 4);
            if (end === -1) {
                return null;
            }
            i = end + 3;
            continue;
        }

        // CDATA: <![CDATA[ ... ]]>
        if (source.startsWith('<![CDATA[', i)) {
            const end = source.indexOf(']]>', i + 9);
            if (end === -1) {
                return null;
            }
            const cdata = source.slice(i + 9, end);
            if (sawRootSvg && !rootClosed && skippedDepth === 0) {
                if (isInsideStyle() && styleBuffer) {
                    styleBuffer.push(cdata);
                } else {
                    output.push(escapeXmlText(cdata));
                }
            }
            i = end + 3;
            continue;
        }

        // Processing instruction: <? ... ?> (strip all non-declaration PIs such as xml-stylesheet)
        if (source.startsWith('<?', i)) {
            const end = source.indexOf('?>', i + 2);
            if (end === -1) {
                return null;
            }
            i = end + 2;
            continue;
        }

        // Reject any remaining declarations (<!...)
        if (source.startsWith('<!', i)) {
            return null;
        }

        // Closing tag: </name>
        if (source.startsWith('</', i)) {
            const closeEnd = source.indexOf('>', i + 2);
            if (closeEnd === -1) {
                return null;
            }
            const closeName = source.slice(i + 2, closeEnd).trim();
            const closeLower = closeName.toLowerCase();
            if (!closeName || !SAFE_XML_NAME.test(closeName) || openStack.length === 0) {
                return null;
            }
            const top = openStack.pop()!;
            if (top.lower !== closeLower) {
                return null;
            }
            if (skippedDepth > 0) {
                skippedDepth--;
            } else if (top.allowed) {
                if (top.lower === 'style' && styleBuffer) {
                    output.push(escapeXmlText(sanitizeSvgCss(styleBuffer.join(''))));
                    styleBuffer = null;
                }
                output.push(`</${top.name}>`);
                if (openStack.length === 0) {
                    rootClosed = true;
                }
            }
            i = closeEnd + 1;
            continue;
        }

        // Opening tag: <name ...>
        if (rootClosed) {
            return null;
        }
        let nameEnd = i + 1;
        while (nameEnd < len && !/[\s/>]/.test(source[nameEnd])) {
            nameEnd++;
        }
        const tagName = source.slice(i + 1, nameEnd);
        if (!tagName || !SAFE_XML_NAME.test(tagName)) {
            return null;
        }
        const tagLower = tagName.toLowerCase();
        const parsed = parseStartTagAttributes(source, nameEnd);
        if (!parsed) {
            return null;
        }
        i = parsed.endIndex;

        if (!sawRootSvg) {
            if (tagLower !== 'svg') {
                return null;
            }
            sawRootSvg = true;
        }

        if (openStack.length >= MAX_SVG_DEPTH) {
            return null;
        }

        const allowed = skippedDepth === 0 && ALLOWED_SVG_TAGS.has(tagLower) && !isInsideStyle();
        if (allowed) {
            const serializedAttrs: string[] = [];
            const seenAttrLower = new Set<string>();
            let elementId: string | null = null;
            const useTargets: string[] = [];
            for (const attr of parsed.attrs) {
                const attrLower = attr.name.toLowerCase();
                if (seenAttrLower.has(attrLower)) {
                    return null;
                }
                seenAttrLower.add(attrLower);
                if (!isAllowedAttribute(attrLower)) {
                    continue;
                }
                // Reject non-canonical casing on security-relevant XML attributes
                // so XML case-sensitivity cannot mask id/href tracking.
                if (
                    (attrLower === 'id' && attr.name !== 'id') ||
                    (attrLower === 'href' && attr.name !== 'href') ||
                    (attrLower === 'xlink:href' && attr.name !== 'xlink:href')
                ) {
                    continue;
                }
                const sanitizedValue = sanitizeAttributeValue(tagLower, attrLower, attr.value);
                if (sanitizedValue === null) {
                    continue;
                }
                if (attr.name === 'id' && elementId === null && sanitizedValue.length > 0) {
                    elementId = sanitizedValue;
                } else if (tagLower === 'use' && (attr.name === 'href' || attr.name === 'xlink:href') && sanitizedValue.startsWith('#')) {
                    useTargets.push(sanitizedValue.slice(1));
                }
                serializedAttrs.push(` ${attr.name}="${escapeXmlAttr(sanitizedValue)}"`);
            }
            totalStaticNodes++;
            if (totalStaticNodes > MAX_SVG_EXPANDED_NODES) {
                return null;
            }
            for (const frame of openStack) {
                if (frame.idRecord) {
                    frame.idRecord.staticCount++;
                }
            }
            let currentIdRecord: SvgUseNodeRecord | undefined;
            if (elementId && !idMap.has(elementId)) {
                currentIdRecord = { staticCount: 1, useRefs: [] };
                idMap.set(elementId, currentIdRecord);
            }
            for (const resolvedUseTarget of useTargets) {
                if (++totalUseRefEdges > MAX_SVG_EXPANDED_NODES) {
                    return null;
                }
                rootUseRefs.push(resolvedUseTarget);
                for (const frame of openStack) {
                    if (frame.idRecord) {
                        if (++totalUseRefEdges > MAX_SVG_EXPANDED_NODES) {
                            return null;
                        }
                        frame.idRecord.useRefs.push(resolvedUseTarget);
                    }
                }
                if (currentIdRecord) {
                    if (++totalUseRefEdges > MAX_SVG_EXPANDED_NODES) {
                        return null;
                    }
                    currentIdRecord.useRefs.push(resolvedUseTarget);
                }
            }
            output.push(`<${tagName}${serializedAttrs.join('')}${parsed.selfClosing ? '/>' : '>'}`);
            if (parsed.selfClosing) {
                if (openStack.length === 0) {
                    rootClosed = true;
                }
            } else {
                openStack.push({ name: tagName, lower: tagLower, allowed: true, idRecord: currentIdRecord });
                if (tagLower === 'style') {
                    styleBuffer = [];
                }
            }
        } else if (!parsed.selfClosing) {
            openStack.push({ name: tagName, lower: tagLower, allowed: false });
            skippedDepth++;
        }
    }

    if (!sawRootSvg || !rootClosed || openStack.length !== 0) {
        return null;
    }

    if (!validateSvgUseGraph(totalStaticNodes, rootUseRefs, idMap)) {
        return null;
    }

    return output.join('');
}

export function sanitizeSvgBytes(bytes: Uint8Array): Uint8Array | null {
    let source: string;
    try {
        source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
    const sanitized = sanitizeSvgMarkup(source);
    if (!sanitized) {
        return null;
    }
    return new Uint8Array(Buffer.from(sanitized, 'utf8'));
}

export function sanitizeSvgDataUrl(dataUrl: string, maxBytes: number): string | null {
    const decoded = decodeImageDataUrl(dataUrl, 'image/svg+xml', maxBytes);
    if ('error' in decoded || decoded.mimeType !== 'image/svg+xml') {
        return null;
    }
    const sanitizedBytes = sanitizeSvgBytes(decoded.bytes);
    if (!sanitizedBytes) {
        return null;
    }
    return `data:image/svg+xml;base64,${Buffer.from(sanitizedBytes).toString('base64')}`;
}
