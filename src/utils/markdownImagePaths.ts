import { marked, Token } from 'marked';
import { calloutRanges, parseCallout } from '../editor/Callouts';
import { createBoundedTokenizer } from '../editor/MarkdownNesting';

const { createWindow } = require('@mixmark-io/domino');

export interface ImagePathReference {
    start: number;
    end: number;
    path: string;
    /** HTML attribute values need entity escaping when replaced directly. */
    format?: 'html' | 'markdown';
    quote?: string;
}

interface NormalizedSourceText {
    text: string;
    indices: number[];
    sourceToNormalized: number[];
}

interface SourceText {
    text: string;
    offsets: number[];
    normalized?: NormalizedSourceText;
}

interface PathReference extends ImagePathReference {
    html?: boolean;
    quote?: string;
}

// Keep offsets into the original text, including CRLF, rather than rendering
// Markdown again and changing unrelated formatting during a file move.
function sourceText(markdown: string): SourceText {
    let text = '';
    const offsets: number[] = [];
    for (let index = 0; index < markdown.length; index++) {
        offsets.push(index);
        text += markdown[index] === '\r' ? '\n' : markdown[index];
        if (markdown[index] === '\r' && markdown[index + 1] === '\n') {
            index++;
        }
    }
    return { text, offsets };
}

function slice(source: SourceText, start: number, end = source.text.length): SourceText {
    return { text: source.text.slice(start, end), offsets: source.offsets.slice(start, end) };
}

function getNormalizedSourceText(source: SourceText): NormalizedSourceText {
    if (source.normalized) {
        return source.normalized;
    }
    const chunks: string[] = [];
    const indices: number[] = [];
    const sourceToNormalized = new Array<number>(source.text.length + 1);
    let normalizedLength = 0;
    for (let index = 0; index < source.text.length; index++) {
        sourceToNormalized[index] = normalizedLength;
        let mappedIndex = index;
        if (source.text[index] === '\\' && source.text[index + 1] === '|') {
            index++;
            sourceToNormalized[index] = normalizedLength;
            mappedIndex = index;
        }
        const character = source.text[mappedIndex];
        if (character === '\t') {
            chunks.push('    ');
            indices.push(mappedIndex, mappedIndex, mappedIndex, mappedIndex);
            normalizedLength += 4;
        } else {
            chunks.push(character);
            indices.push(mappedIndex);
            normalizedLength += 1;
        }
    }
    sourceToNormalized[source.text.length] = normalizedLength;
    source.normalized = { text: chunks.join(''), indices, sourceToNormalized };
    return source.normalized;
}

// Nested list and quote tokens omit their container prefixes. Match their lines
// independently so each character still refers to its position in the file.
function locate(text: string, source: SourceText, from = 0): { source: SourceText; start: number; end: number } | undefined {
    const exact = source.text.indexOf(text, from);
    if (exact !== -1) {
        return { source: slice(source, exact, exact + text.length), start: exact, end: exact + text.length };
    }
    const offsets: number[] = [];
    let cursor = from;
    let first = -1;
    for (const line of text.split(/(?<=\n)/)) {
        const content = line.replace(/\n$/, '');
        if (content === '') {
            // Marked inserts an extra line feed in some tight-list text tokens.
            const newline = source.text.indexOf('\n', cursor);
            offsets.push(source.offsets[newline >= 0 ? newline : Math.max(0, cursor - 1)]);
            continue;
        }
        let found = source.text.indexOf(content, cursor);
        let positions: number[] | undefined;
        if (found === -1) {
            // Marked expands indentation tabs and removes table pipe escapes.
            // Cache the normalized text and offset map once per source so repeated
            // misses (such as table cells containing `\|`) stay linear overall.
            const norm = getNormalizedSourceText(source);
            const tokenPositions: number[] = [];
            let normalized = '';
            for (let index = 0; index < content.length; index++) {
                const character = content[index];
                tokenPositions.push(normalized.length);
                normalized += character === '\t' ? '    ' : character;
            }
            const startNorm = norm.sourceToNormalized[cursor] ?? norm.text.length;
            const match = norm.text.indexOf(normalized, startNorm);
            if (match !== -1) {
                positions = tokenPositions.map(position => norm.indices[match + position]);
                found = positions[0];
            }
        }
        if (found === -1) {
            return undefined;
        }
        if (first === -1) {
            first = found;
        }
        for (let index = 0; index < content.length; index++) {
            offsets.push(source.offsets[positions ? positions[index] : found + index]);
        }
        cursor = positions ? positions[positions.length - 1] + 1 : found + content.length;
        if (line.endsWith('\n')) {
            const newline = source.text.indexOf('\n', cursor);
            if (newline === -1) {
                return undefined;
            }
            offsets.push(source.offsets[newline]);
            cursor = newline + 1;
        }
    }
    return { source: { text, offsets }, start: Math.max(0, first), end: cursor };
}

export function closingBracket(text: string, opening: number): number {
    let depth = 0;
    for (let index = opening; index < text.length; index++) {
        if (text[index] === '\\') {
            index++;
        } else if (text[index] === '`') {
            let runEnd = index;
            while (runEnd < text.length && text[runEnd] === '`') {
                runEnd++;
            }
            const ticks = runEnd - index;
            let search = runEnd;
            let matchedEnd = -1;
            while (search < text.length) {
                const next = text.indexOf('`', search);
                if (next === -1) {
                    break;
                }
                let closeEnd = next;
                while (closeEnd < text.length && text[closeEnd] === '`') {
                    closeEnd++;
                }
                if (closeEnd - next === ticks) {
                    matchedEnd = closeEnd;
                    break;
                }
                search = closeEnd;
            }
            index = (matchedEnd !== -1 ? matchedEnd : runEnd) - 1;
        } else if (text[index] === '[') {
            depth++;
        } else if (text[index] === ']' && --depth === 0) {
            return index;
        }
    }
    return -1;
}

function destination(text: string, offset: number): { start: number; end: number } | undefined {
    let start = offset;
    while (/\s/.test(text[start] || '') && start < text.length) {
        start++;
    }
    const angle = text[start] === '<';
    if (angle) {
        start++;
    }
    let depth = 0;
    for (let index = start; index < text.length; index++) {
        const character = text[index];
        if (character === '\\') {
            index++;
        } else if (angle ? character === '>' : /\s/.test(character) || (character === ')' && depth === 0)) {
            return { start, end: index };
        } else if (!angle && character === '(') {
            depth++;
        } else if (!angle && character === ')') {
            depth--;
        }
    }
    return start < text.length ? { start, end: text.length } : undefined;
}

const entityDecoder = createWindow('').document.createElement('textarea');
function decodeEntities(value: string): string {
    if (!value.includes('&')) {
        return value;
    }
    entityDecoder.innerHTML = value.replace(/</g, '&lt;');
    return entityDecoder.textContent;
}

function collectPaths(
    markdown: string,
    { includeImages, includeLinks }: { includeImages: boolean; includeLinks: boolean }
): PathReference[] {
    const input = sourceText(markdown);
    const tokenizer = createBoundedTokenizer();
    const lexer = new marked.Lexer({ tokenizer, gfm: true });
    const tokens = lexer.lex(input.text);
    const references: PathReference[] = [];
    const definitions: Array<{ label: string; href: string; source: SourceText; start: number; end: number }> = [];
    const usedDefinitions = new Set<string>();
    const seenFootnotes = new Set<number>();
    const rawHtmlRanges: Array<[number, number]> = [];
    const inRawHtml = (position: number): boolean =>
        rawHtmlRanges.some(([start, end]) => position >= start && position < end);
    const normalizeLabel = (label: string): string => label.trim().toLowerCase().replace(/\s+/g, ' ');

    const add = (source: SourceText, start: number, end: number, href: string, html = false, quote?: string): void => {
        if (start >= end || source.offsets[start] === undefined || source.offsets[end - 1] === undefined ||
            inRawHtml(source.offsets[start])) {
            return;
        }
        references.push({ start: source.offsets[start], end: source.offsets[end - 1] + 1,
            path: decodeEntities(href), ...(html ? { html, quote } : {}) });
    };

    const scanDefinitions = (source: SourceText): void => {
        const lines = /^(?: {0,3})\[/gm;
        for (let match; (match = lines.exec(source.text));) {
            if (inRawHtml(source.offsets[match.index])) {
                continue;
            }
            const definition = tokenizer.def(source.text.slice(match.index));
            if (!definition || definition.tag.startsWith('^') || tokens.links[definition.tag]?.href !== definition.href) {
                continue;
            }
            const closing = closingBracket(definition.raw, definition.raw.indexOf('['));
            const url = destination(definition.raw, closing + 2);
            if (url) {
                definitions.push({ label: definition.tag, href: definition.href, source,
                    start: match.index + url.start, end: match.index + url.end });
            }
        }
    };

    const scanHtml = (source: SourceText): void => {
        // Linear single-pass HTML tag & attribute scanner (avoids quadratic regex
        // backtracking on unclosed tags or long attribute-less tokens).
        const text = source.text;
        const len = text.length;
        let i = 0;
        while (i < len) {
            const lt = text.indexOf('<', i);
            if (lt === -1) {
                break;
            }
            if (text.startsWith('<!--', lt)) {
                const commentEnd = text.indexOf('-->', lt + 4);
                i = commentEnd === -1 ? len : commentEnd + 3;
                continue;
            }
            let cursor = lt + 1;
            const isClosing = cursor < len && text[cursor] === '/';
            if (isClosing) {
                cursor++;
            }
            if (cursor >= len || !/[a-zA-Z]/.test(text[cursor])) {
                i = lt + 1;
                continue;
            }
            const nameStart = cursor;
            cursor++;
            while (cursor < len && /[\w:-]/.test(text[cursor])) {
                cursor++;
            }
            const name = text.slice(nameStart, cursor).toLowerCase();
            if (cursor < len && !/[\s/>]/.test(text[cursor])) {
                i = lt + 1;
                continue;
            }
            const attrsStart = cursor;
            let quoteChar = '';
            let tagClose = -1;
            while (cursor < len) {
                const ch = text[cursor];
                if (quoteChar) {
                    if (ch === quoteChar) {
                        quoteChar = '';
                    }
                } else if (ch === '"' || ch === "'") {
                    quoteChar = ch;
                } else if (ch === '>') {
                    tagClose = cursor;
                    break;
                }
                cursor++;
            }
            if (tagClose === -1) {
                break;
            }
            const tagEnd = tagClose + 1;
            i = tagEnd;

            const position = source.offsets[lt];
            if (inRawHtml(position)) {
                continue;
            }
            if (!isClosing && /^(?:script|style|pre|code|textarea)$/.test(name)) {
                // Inline HTML is split into separate tokens. Protect the whole
                // original range, so its later HTML and Markdown-looking tokens
                // cannot supply image paths or reference definitions either.
                const closing = new RegExp(`<\\/${name}\\s*>`, 'gi');
                closing.lastIndex = source.offsets[tagClose] + 1;
                const end = closing.exec(markdown) ? closing.lastIndex : markdown.length;
                rawHtmlRanges.push([position, end]);
                continue;
            }
            if (isClosing) {
                continue;
            }
            const primaryAttribute = includeImages && name === 'img'
                ? 'src'
                : includeLinks && name === 'a'
                    ? 'href'
                    : '';
            const scanSrcset = includeImages && (name === 'img' || name === 'source');
            if (!primaryAttribute && !scanSrcset) {
                continue;
            }

            let a = attrsStart;
            while (a < tagClose) {
                while (a < tagClose && /[\s/]/.test(text[a])) {
                    a++;
                }
                if (a >= tagClose) {
                    break;
                }
                const attrNameStart = a;
                while (a < tagClose && !/[\s=<>/'"]/.test(text[a])) {
                    a++;
                }
                if (a === attrNameStart) {
                    a++;
                    continue;
                }
                const attrName = text.slice(attrNameStart, a).toLowerCase();
                while (a < tagClose && /\s/.test(text[a])) {
                    a++;
                }
                if (a >= tagClose || text[a] !== '=') {
                    continue;
                }
                a++; // skip '='
                while (a < tagClose && /\s/.test(text[a])) {
                    a++;
                }
                if (a >= tagClose) {
                    break;
                }
                let quote: '' | '"' | "'" = '';
                let valueStart = a;
                let valueEnd = a;
                if (text[a] === '"' || text[a] === "'") {
                    quote = text[a] as '"' | "'";
                    a++;
                    valueStart = a;
                    const closeQuote = text.indexOf(quote, a);
                    if (closeQuote === -1 || closeQuote > tagClose) {
                        break;
                    }
                    valueEnd = closeQuote;
                    a = closeQuote + 1;
                } else {
                    valueStart = a;
                    while (a < tagClose && !/[\s"'=<>`]/.test(text[a])) {
                        a++;
                    }
                    valueEnd = a;
                }
                if (attrName !== primaryAttribute && !(scanSrcset && attrName === 'srcset')) {
                    continue;
                }
                const value = text.slice(valueStart, valueEnd);
                if (attrName === 'srcset') {
                    // Parse HTML srcset candidates: optional whitespace, URL, optional descriptor, comma.
                    let pos = 0;
                    while (pos < value.length) {
                        while (pos < value.length && /[\s,]/.test(value[pos])) { pos++; }
                        if (pos >= value.length) { break; }
                        const urlStart = pos;
                        while (pos < value.length && !/\s/.test(value[pos])) {
                            if (value[pos] === ',' && (pos + 1 >= value.length || /\s/.test(value[pos + 1]))) {
                                break;
                            }
                            pos++;
                        }
                        let urlEnd = pos;
                        while (urlEnd > urlStart && value[urlEnd - 1] === ',') { urlEnd--; }
                        if (urlEnd > urlStart) {
                            add(
                                source,
                                valueStart + urlStart,
                                valueStart + urlEnd,
                                value.slice(urlStart, urlEnd),
                                true,
                                quote
                            );
                        }
                        while (pos < value.length && value[pos] !== ',') { pos++; }
                        if (pos < value.length && value[pos] === ',') { pos++; }
                    }
                    continue;
                }
                add(source, valueStart, valueEnd, value, true, quote);
            }
        }
    };

    const hasBlankLineBefore = (text: string, index: number): boolean => {
        if (index === 0) {
            return true;
        }
        if (text[index - 1] !== '\n') {
            return false;
        }
        let cursor = index - 2;
        while (cursor >= 0 && (text[cursor] === ' ' || text[cursor] === '\t')) {
            cursor--;
        }
        return cursor < 0 || text[cursor] === '\n';
    };

    const scanFootnotes = (source: SourceText, depth: number, protectedRanges: Array<[number, number]>): void => {
        if (depth >= 8) {
            return;
        }
        const prefix = /^ {0,3}\[\^[^\[\]\s\\]+\]:[ \t]*/gm;
        let lastFootnoteEnd = -1;
        for (let match; (match = prefix.exec(source.text));) {
            const position = source.offsets[match.index];
            if (seenFootnotes.has(position) || inRawHtml(position) ||
                (!hasBlankLineBefore(source.text, match.index) && match.index !== lastFootnoteEnd) ||
                protectedRanges.some(([start, end]) => position >= start && position < end)) {
                continue;
            }
            seenFootnotes.add(position);
            const contentStart = match.index + match[0].length;
            const firstEnd = source.text.indexOf('\n', contentStart);
            const parts = [slice(source, contentStart, firstEnd === -1 ? source.text.length : firstEnd + 1)];
            let cursor = firstEnd === -1 ? source.text.length : firstEnd + 1;
            while (cursor < source.text.length) {
                const newline = source.text.indexOf('\n', cursor);
                const end = newline === -1 ? source.text.length : newline + 1;
                const line = source.text.slice(cursor, end);
                if (/^ {0,3}(?:\[\^[^\[\]\s\\]+\]:|#{1,6}(?:[ \t]|$)|>|[*+-][ \t]|\d+[.)][ \t]|`{3,}|~{3,}|<)/.test(line)) {
                    break;
                }
                if (/^[ \t]*\n?$/.test(line)) {
                    let look = end;
                    while (look < source.text.length) {
                        const nextNl = source.text.indexOf('\n', look);
                        const nextEnd = nextNl === -1 ? source.text.length : nextNl + 1;
                        let onlySpaces = true;
                        const contentLimit = nextNl === -1 ? nextEnd : nextNl;
                        for (let k = look; k < contentLimit; k++) {
                            if (source.text[k] !== ' ' && source.text[k] !== '\t') {
                                onlySpaces = false;
                                break;
                            }
                        }
                        if (!onlySpaces) {
                            break;
                        }
                        look = nextEnd;
                    }
                    const nextNl = source.text.indexOf('\n', look);
                    const nextLine = source.text.slice(look, nextNl === -1 ? source.text.length : nextNl);
                    if (!/^(?: {4}|\t)/.test(nextLine)) {
                        break;
                    }
                    // Consume all contiguous blank lines in one step (avoids O(N^2) rescanning).
                    parts.push(slice(source, cursor, look));
                    cursor = look;
                    continue;
                }
                const indentation = /^(?: {4}|\t)/.exec(line)?.[0].length || 0;
                parts.push(slice(source, cursor + indentation, end));
                cursor = end;
            }
            const body: SourceText = { text: parts.map(part => part.text).join(''),
                offsets: parts.flatMap(part => part.offsets) };
            const noteLexer = new marked.Lexer({ gfm: true, tokenizer: createBoundedTokenizer() });
            // Notes can use reference definitions from the surrounding document.
            noteLexer.tokens.links = tokens.links;
            visit(noteLexer.lex(body.text), body, true, depth + 1);
            lastFootnoteEnd = cursor;
            prefix.lastIndex = cursor;
        }
    };

    const visit = (sequence: Token[], source: SourceText, block = false, noteDepth = 0,
        protectedRanges: Array<[number, number]> = []): void => {
        let cursor = 0;
        for (const token of sequence) {
            const match = locate(token.raw, source, cursor);
            if (!match) {
                continue;
            }
            if (block) {
                scanDefinitions(slice(source, cursor, match.start));
            }
            cursor = match.end;
            const raw = match.source;
            if (token.type === 'def') {
                if (block) {
                    scanDefinitions(raw);
                }
                continue;
            }
            if (token.type === 'code' || token.type === 'codespan') {
                protectedRanges.push([raw.offsets[0], raw.offsets[raw.offsets.length - 1] + 1]);
                continue;
            }
            if (token.type === 'html') {
                protectedRanges.push([raw.offsets[0], raw.offsets[raw.offsets.length - 1] + 1]);
                scanHtml(raw);
                continue;
            }
            if (!inRawHtml(raw.offsets[0]) &&
                ((includeImages && token.type === 'image') || (includeLinks && token.type === 'link'))) {
                const closing = closingBracket(token.raw, token.type === 'image' ? 1 : 0);
                if (closing === -1 && token.type === 'link' && token.raw.startsWith('<') && token.raw.endsWith('>')) {
                    add(raw, 1, token.raw.length - 1, token.href);
                } else if (closing !== -1 && token.raw[closing + 1] === '(') {
                    const url = destination(token.raw, closing + 2);
                    if (url) {
                        add(raw, url.start, url.end, token.href);
                    }
                } else if (closing !== -1) {
                    const second = token.raw[closing + 1] === '['
                        ? token.raw.slice(closing + 2, closingBracket(token.raw, closing + 1)) : '';
                    const label = second || token.raw.slice(token.type === 'image' ? 2 : 1, closing);
                    usedDefinitions.add(normalizeLabel(label));
                }
            }
            if (token.type === 'list') {
                visit(token.items, raw, false, noteDepth, protectedRanges);
            } else if (token.type === 'table') {
                // Scope each table row to its own line slice so a non-matching cell
                // cannot scan the rest of a large table.
                const rowSlices: SourceText[] = [];
                let lineStart = 0;
                while (lineStart <= raw.text.length) {
                    const newline = raw.text.indexOf('\n', lineStart);
                    const lineEnd = newline === -1 ? raw.text.length : newline;
                    rowSlices.push(slice(raw, lineStart, lineEnd));
                    if (newline === -1) {
                        break;
                    }
                    lineStart = newline + 1;
                }
                const visitTableRow = (cells: typeof token.header, rowSlice: SourceText | undefined, fallbackCursor: number): number => {
                    if (rowSlice) {
                        let rowCursor = 0;
                        let allMatched = true;
                        const matchedCells: Array<{ cell: (typeof cells)[number]; source: SourceText }> = [];
                        for (const cell of cells) {
                            const cellSource = locate(cell.text, rowSlice, rowCursor);
                            if (cellSource) {
                                matchedCells.push({ cell, source: cellSource.source });
                                rowCursor = cellSource.end;
                            } else {
                                allMatched = false;
                                break;
                            }
                        }
                        if (allMatched) {
                            for (const { cell, source: cellSource } of matchedCells) {
                                visit(cell.tokens, cellSource, false, noteDepth, protectedRanges);
                            }
                            return fallbackCursor;
                        }
                    }
                    let cellCursor = fallbackCursor;
                    for (const cell of cells) {
                        const cellSource = locate(cell.text, raw, cellCursor);
                        if (cellSource) {
                            visit(cell.tokens, cellSource.source, false, noteDepth, protectedRanges);
                            cellCursor = cellSource.end;
                        }
                    }
                    return cellCursor;
                };
                let cellCursor = visitTableRow(token.header, rowSlices[0], 0);
                for (let rowIndex = 0; rowIndex < token.rows.length; rowIndex++) {
                    // Row 0 is the header, row 1 is the delimiter row, rows start at index 2.
                    cellCursor = visitTableRow(token.rows[rowIndex], rowSlices[rowIndex + 2], cellCursor);
                }
            } else if ('tokens' in token && token.tokens) {
                const content = 'text' in token && typeof token.text === 'string'
                    ? locate(token.text, raw)?.source : raw;
                if (content) {
                    visit(token.tokens, content, token.type === 'blockquote' || token.type === 'list_item',
                        noteDepth, protectedRanges);
                }
            }
        }
        if (block) {
            scanDefinitions(slice(source, cursor));
            scanFootnotes(source, noteDepth, protectedRanges);
        }
    };
    visit(tokens, input, true);

    // Marked lexes MyST backtick callouts (```{note}) and indented continuation
    // paragraphs in MkDocs callouts (!!! note) as code blocks. Scan their
    // callout bodies with exact source offsets so referenced images are never
    // mistakenly deleted by cleanup or left behind on move.
    const scanCalloutBodies = (source: SourceText, depth: number): void => {
        if (depth >= 4) {
            return;
        }
        for (const range of calloutRanges(source.text)) {
            const callout = parseCallout(source.text.slice(range.start, range.end));
            if (!callout || (callout.format !== 'myst' && callout.format !== 'mkdocs')) {
                continue;
            }
            const rawSlice = source.text.slice(range.start, range.end);
            const rawLines = rawSlice.match(/[^\n]*\n|[^\n]+$/g) ?? [];
            if (rawLines.length < 2) {
                continue;
            }
            const firstLine = rawLines[0];
            if (!firstLine) {
                continue;
            }
            const endLineIndex = callout.format === 'myst' ? rawLines.length - 1 : rawLines.length;
            const mkdocsBodyIndent = callout.format === 'mkdocs'
                ? new RegExp('^(?:' + callout.indent + ' {4}|\\t)')
                : null;
            let bodyText = '';
            const bodyOffsets: number[] = [];
            let lineOffset = range.start + firstLine.length;
            for (let idx = 1; idx < endLineIndex; idx++) {
                const rawLine = rawLines[idx];
                if (!rawLine) { continue; }
                let strip = 0;
                if (mkdocsBodyIndent) {
                    const indentMatch = rawLine.match(mkdocsBodyIndent);
                    strip = indentMatch ? indentMatch[0].length : 0;
                }
                for (let ch = strip; ch < rawLine.length; ch++) {
                    bodyText += rawLine[ch];
                    bodyOffsets.push(source.offsets[lineOffset + ch]);
                }
                lineOffset += rawLine.length;
            }
            if (bodyText.trim() !== '') {
                const bodySource: SourceText = { text: bodyText, offsets: bodyOffsets };
                const bodyLexer = new marked.Lexer({ tokenizer: createBoundedTokenizer(), gfm: true });
                bodyLexer.tokens.links = tokens.links;
                visit(bodyLexer.lex(bodySource.text), bodySource, true, 0, []);
                scanCalloutBodies(bodySource, depth + 1);
            }
        }
    };
    scanCalloutBodies(input, 0);

    const seenDefinitions = new Set<string>();
    for (const definition of definitions.sort((a, b) => a.source.offsets[a.start] - b.source.offsets[b.start])) {
        if (usedDefinitions.has(definition.label) && !seenDefinitions.has(definition.label)) {
            add(definition.source, definition.start, definition.end, definition.href);
            seenDefinitions.add(definition.label);
        }
    }
    const distinct = new Map(references.map(reference => [reference.start, reference]));
    return [...distinct.values()].sort((a, b) => a.start - b.start);
}

export function collectMarkdownImagePaths(markdown: string): ImagePathReference[] {
    return collectPaths(markdown, { includeImages: true, includeLinks: false }).map(({ start, end, path, html, quote }) =>
        ({ start, end, path, ...(html ? { format: 'html' as const, quote } : {}) }));
}

/** File references include ordinary links so shared image files stay in place. */
export function collectMarkdownFilePaths(markdown: string): ImagePathReference[] {
    return collectPaths(markdown, { includeImages: true, includeLinks: true }).map(({ start, end, path, html, quote }) =>
        ({ start, end, path, ...(html ? { format: 'html' as const, quote } : {}) }));
}

/** Link references exclude image embeds so backlinks only list actual document links. */
export function collectMarkdownLinkPaths(markdown: string): ImagePathReference[] {
    return collectPaths(markdown, { includeImages: false, includeLinks: true }).map(({ start, end, path, html, quote }) =>
        ({ start, end, path, ...(html ? { format: 'html' as const, quote } : {}) }));
}

/** Replacements are URL-encoded paths, as produced by encodeMarkdownRelativePath. */
export function rewriteMarkdownImagePaths(markdown: string, replace: (path: string) => string | undefined): string {
    let result = markdown;
    for (const reference of collectPaths(markdown, { includeImages: true, includeLinks: false }).reverse()) {
        let replacement = replace(reference.path);
        if (replacement === undefined) {
            continue;
        }
        if (reference.html) {
            replacement = replacement.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
            if (!reference.quote) {
                replacement = replacement.replace(/[\s=<>`]/g, character => `&#${character.charCodeAt(0)};`);
            }
        }
        result = result.slice(0, reference.start) + replacement + result.slice(reference.end);
    }
    return result;
}
