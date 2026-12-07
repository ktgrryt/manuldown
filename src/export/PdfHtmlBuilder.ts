import type * as vscode from 'vscode';
import { createHash } from 'crypto';
import { MarkdownDocument } from '../editor/MarkdownDocument';
import { createExportDocument, prepareExportDocument } from './ExportDocument';
import { ExportBlock, ExportContent } from './PdfExportSession';
const { createWindow } = require('@mixmark-io/domino');

// Match the shared parser's source fragments against its complete rendering.
// IDs, footnote numbers and generated TOC text depend on the whole document;
// those are deliberately excluded from the comparison.
function sourceSignature(node: any): string {
    if (node.nodeType === 3) { return JSON.stringify(node.nodeValue.replace(/\s+/g, ' ')); }
    if (node.nodeType !== 1) { return ''; }
    if (node.hasAttribute('data-mdw-caret-anchor') || node.hasAttribute('data-mdw-image-hardbreak-placeholder')) { return ''; }
    if (node.hasAttribute('data-mdw-toc')) {
        return `data-mdw-toc:${node.getAttribute('data-mdw-toc')}:${node.getAttribute('data-mdw-toc-max-level') || ''}`;
    }
    for (const key of ['data-mdw-footnote-definition', 'data-mdw-footnote-ref']) {
        if (node.hasAttribute(key)) { return `${key}:${node.getAttribute(key)}`; }
    }
    const attributes = ['src', 'href', 'alt', 'data-mdw-math', 'data-mdw-opaque-kind', 'data-mdw-front-matter', 'data-mdw-header-row', 'data-mdw-header-col'];
    return `${node.tagName}(${attributes.map(key => node.getAttribute(key) || '').join('|')})[${Array.from(node.childNodes, sourceSignature).join('')}]`;
}

function associateSource(root: any, markdown: MarkdownDocument, source: string): Map<any, ExportBlock['source']> {
    const crlf = [...source.matchAll(/\r\n/g)].map((match, index) => match.index! - index);
    const originalOffset = (offset: number): number => {
        let low = 0, high = crlf.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (crlf[middle] < offset) { low = middle + 1; } else { high = middle; }
        }
        return offset + low;
    };
    const candidates = new Map<string, Array<{ source: string; start: number; end: number; part: number }>>();
    for (const block of markdown.getSourceBlocks().filter(block => !block.inline)) {
        const fragment = createWindow(`<main>${block.html}</main>`).document.querySelector('main');
        Array.from<any>(fragment.children).forEach((node, part) => {
            const key = sourceSignature(node);
            if (!candidates.has(key)) { candidates.set(key, []); }
            candidates.get(key)!.push({ ...block, part });
        });
    }
    const associations = new Map<any, ExportBlock['source']>();
    for (const node of Array.from<any>(root.children)) {
        const match = candidates.get(sourceSignature(node))?.shift();
        if (!match) { continue; }
        const normalized = match.source.replace(/\r\n?/g, '\n').trim();
        associations.set(node, { start: originalOffset(match.start), end: originalOffset(match.end),
            fingerprint: createHash('sha256').update(`${match.part}\n${normalized}`).digest('hex').slice(0, 32),
            excerpt: normalized.length > 2048 ? normalized.slice(0, 1024) + normalized.slice(-1024) : normalized });
    }
    return associations;
}

export function escapePdfHtml(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

type SourceRange = { start: number; end: number };

function splitLinesWithOffsets(source: string, start: number, end: number): Array<{ text: string; start: number; end: number }> {
    const lines: Array<{ text: string; start: number; end: number }> = [];
    let cursor = start;
    while (cursor < end) {
        let lineEnd = cursor;
        while (lineEnd < end && source[lineEnd] !== '\n' && source[lineEnd] !== '\r') {
            lineEnd++;
        }
        lines.push({ text: source.slice(cursor, lineEnd), start: cursor, end: lineEnd });
        cursor = lineEnd;
        if (cursor < end && source[cursor] === '\r') { cursor++; }
        if (cursor < end && source[cursor] === '\n') { cursor++; }
    }
    return lines;
}

function isTableDelimiterLine(line: string): boolean {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes('-')) { return false; }
    const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
    const cells = inner.split('|');
    return cells.length >= 1 && cells.every(cell => /^\s*:?-{3,}:?\s*$/.test(cell));
}

function extractTableBodyRowRanges(source: string, start: number, end: number, hasThead: boolean): SourceRange[] {
    const lines = splitLinesWithOffsets(source, start, end).filter(line => {
        const trimmed = line.text.trim();
        return trimmed !== '' && !/^<!--[\s\S]*-->$/.test(trimmed);
    });
    if (lines.length < 2) { return []; }
    const delimiterIndex = lines.findIndex((line, index) => index > 0 && isTableDelimiterLine(line.text));
    if (delimiterIndex !== 1) { return []; }
    const bodyLines = hasThead ? lines.slice(2) : [lines[0], ...lines.slice(2)];
    return bodyLines.map(({ start: lineStart, end: lineEnd }) => ({ start: lineStart, end: lineEnd }));
}

function measureIndent(prefix: string): number {
    let width = 0;
    for (const ch of prefix) {
        width += ch === '\t' ? 4 - (width % 4) : 1;
    }
    return width;
}

function extractListItemRanges(source: string, start: number, end: number, ordered: boolean): SourceRange[] {
    const lines = splitLinesWithOffsets(source, start, end);
    const markerPattern = ordered
        ? /^([ \t]*)\d+[.)](?:[ \t]+|$)/
        : /^([ \t]*)[-*+](?:[ \t]+|$)/;
    let baseIndent = -1;
    let fenceChar = '';
    let fenceLength = 0;
    const starts: number[] = [];

    for (let i = 0; i < lines.length; i++) {
        const text = lines[i].text;
        const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(text);
        if (fenceChar) {
            if (fenceMatch && fenceMatch[1][0] === fenceChar && fenceMatch[1].length >= fenceLength &&
                /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(text)) {
                fenceChar = '';
                fenceLength = 0;
            }
            continue;
        }
        if (fenceMatch) {
            fenceChar = fenceMatch[1][0];
            fenceLength = fenceMatch[1].length;
            continue;
        }
        const match = markerPattern.exec(text);
        if (!match) { continue; }
        const indent = measureIndent(match[1]);
        if (baseIndent < 0) {
            baseIndent = indent;
            starts.push(i);
        } else if (indent <= baseIndent) {
            starts.push(i);
        }
    }

    if (starts.length < 2) { return []; }
    const ranges: SourceRange[] = [];
    for (let k = 0; k < starts.length; k++) {
        const firstLine = starts[k];
        let lastLine = (k + 1 < starts.length ? starts[k + 1] : lines.length) - 1;
        while (lastLine > firstLine && lines[lastLine].text.trim() === '') {
            lastLine--;
        }
        ranges.push({ start: lines[firstLine].start, end: lines[lastLine].end });
    }
    return ranges;
}

export async function buildPdfContent(
    source: string,
    uri: vscode.Uri,
    resolveImage: (source: string) => Promise<string | null>,
): Promise<ExportContent> {
    const { root, markdown } = createExportDocument(source, uri);
    const associations = associateSource(root, markdown, source);
    const kinds = new Map(Array.from<any>(root.children).map(node => [node,
        node.querySelector('img') && !node.textContent.trim() ? 'image' : node.tagName.toLowerCase()] as const));
    const warnings = await prepareExportDocument(root, resolveImage);
    const notes = Array.from<any>(root.querySelectorAll('[data-mdw-footnote-definition]'));
    if (notes.length) {
        const section = root.ownerDocument.createElement('section');
        section.className = 'export-footnotes';
        section.setAttribute('aria-label', 'Footnotes');
        for (const note of notes) { section.appendChild(note); }
        const sourceBlock = notes.map(note => associations.get(note)).find(Boolean);
        if (sourceBlock) {
            associations.set(section, sourceBlock);
        }
        root.appendChild(section);
    }
    for (const checkbox of Array.from<any>(root.querySelectorAll('input'))) {
        checkbox.setAttribute('disabled', '');
    }
    const blocks: ExportBlock[] = [];
    const occurrences = new Map<string, number>();
    for (const node of Array.from<any>(root.children)) {
        if (!node.textContent.trim() && !node.querySelector('img,input,hr,svg') && node.tagName !== 'HR') { continue; }
        const sourceBlock = associations.get(node);
        // An unknown/generated fragment remains printable but is not editable.
        // Never guess an editable source position from a visual ordinal.
        if (!sourceBlock) { continue; }
        const occurrence = occurrences.get(sourceBlock.fingerprint) || 0;
        occurrences.set(sourceBlock.fingerprint, occurrence + 1);
        const id = `block-${sourceBlock.fingerprint}-${occurrence}`;
        const wrapper = root.ownerDocument.createElement('div');
        wrapper.className = /^H[1-6]$/.test(node.tagName) ? 'export-block export-heading' : 'export-block';
        wrapper.setAttribute('data-export-block', id);
        node.replaceWith(wrapper);
        wrapper.appendChild(node);
        const image = node.querySelector('img');
        const text = String(node.textContent || image?.getAttribute('alt') || 'Image').replace(/\s+/g, ' ').trim();
        const label = node.classList?.contains('export-footnotes')
            ? 'Footnotes'
            : text.slice(0, 140) || node.tagName.toLowerCase();
        blocks.push({
            id, label,
            kind: kinds.get(node) || node.tagName.toLowerCase(),
            heading: /^H[1-6]$/.test(node.tagName),
            source: sourceBlock,
        });
        const registerSubBlocks = (elements: any[], ranges: SourceRange[], subKind: 'li' | 'tr') => {
            if (elements.length < 2 || elements.length !== ranges.length) { return; }
            for (let i = 1; i < elements.length; i++) {
                const subNode = elements[i];
                const range = ranges[i];
                const normalized = source.slice(range.start, range.end).replace(/\r\n?/g, '\n').trim();
                if (!normalized) { continue; }
                const fingerprint = createHash('sha256').update(`${subKind}\n${normalized}`).digest('hex').slice(0, 32);
                const subOccurrence = occurrences.get(fingerprint) || 0;
                occurrences.set(fingerprint, subOccurrence + 1);
                const subId = `block-${fingerprint}-${subOccurrence}`;
                subNode.setAttribute('data-export-block', subId);
                const subImage = subNode.querySelector('img');
                const subText = String(subNode.textContent || subImage?.getAttribute('alt') || subKind).replace(/\s+/g, ' ').trim();
                blocks.push({
                    id: subId,
                    label: subText.slice(0, 140) || subKind,
                    kind: subKind,
                    heading: false,
                    nested: true,
                    source: {
                        start: range.start,
                        end: range.end,
                        fingerprint,
                        excerpt: normalized.length > 2048 ? normalized.slice(0, 1024) + normalized.slice(-1024) : normalized,
                    },
                });
            }
        };
        if (node.tagName === 'UL' || node.tagName === 'OL') {
            const listItems = Array.from<any>(node.children).filter(child => child.tagName === 'LI');
            const itemRanges = extractListItemRanges(source, sourceBlock.start, sourceBlock.end, node.tagName === 'OL');
            registerSubBlocks(listItems, itemRanges, 'li');
        } else if (node.tagName === 'TABLE') {
            const tbody = Array.from<any>(node.children).find(child => child.tagName === 'TBODY');
            const hasThead = Array.from<any>(node.children).some(child => child.tagName === 'THEAD' && child.querySelector('tr'));
            const bodyRows = Array.from<any>((tbody || node).children).filter(child => child.tagName === 'TR');
            const rowRanges = extractTableBodyRowRanges(source, sourceBlock.start, sourceBlock.end, hasThead);
            registerSubBlocks(bodyRows, rowRanges, 'tr');
        }
    }
    // Attributes used for Markdown round-tripping are unnecessary in exported HTML/PDF.
    for (const node of Array.from<any>(root.querySelectorAll('*'))) {
        const isCalloutTitle = node.classList?.contains('mdw-callout-title');
        for (const attribute of Array.from<any>(node.attributes)) {
            if (/^on/i.test(attribute.name) || attribute.name === 'contenteditable' ||
                attribute.name === 'tabindex' ||
                (isCalloutTitle && /^(?:role|aria-haspopup|aria-expanded|aria-label)$/.test(attribute.name)) ||
                /^(?:data-mdw-opaque-source|data-mdw-footnote-source|data-mdw-callout-source|data-mdw-callout-header|data-mdw-callout-footer|data-mdw-header-row|data-mdw-header-col)$/.test(attribute.name)) {
                node.removeAttribute(attribute.name);
            }
        }
    }
    return { html: root.innerHTML, blocks, warnings };
}
