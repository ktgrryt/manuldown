import { MarkdownDocument } from './MarkdownDocument';
import { EditorTextSelection, mapTextOffset, projectEditorText } from './EditorSelection';
const { createWindow } = require('@mixmark-io/domino');

function projectedHtml(html: string): string {
    const root = createWindow(`<div id="selection-root">${html}</div>`).document.getElementById('selection-root');
    return projectEditorText(root).text;
}

/** Positions are computed against the current document; no selection markers are saved. */
export class MarkdownSelectionMap {
    private source: string;
    private original: string;
    private originalOffsets: number[] = [0];
    private rendered: string;
    private blocks: Array<{ start: number; end: number; text: string; renderedStart: number }>;
    private blocksByRendered: Array<{ start: number; end: number; text: string; renderedStart: number }>;

    constructor(document: MarkdownDocument, source: string) {
        const blocks = document.getSourceBlocks().filter(block => !block.inline);
        this.original = source;
        this.source = source.replace(/\r\n?/g, '\n');
        for (let index = 0; index < source.length; index++) {
            if (source[index] === '\r' && source[index + 1] === '\n') { index++; }
            this.originalOffsets.push(index + 1);
        }
        this.rendered = projectedHtml(document.toHtml());
        const isFootnoteBlock = (html: string): boolean => html.includes('data-mdw-footnote-definition');
        let cursor = 0;
        const mapped: Array<{ start: number; end: number; text: string; renderedStart: number } | undefined> =
            new Array(blocks.length);

        // Pass 1: Match normal in-flow blocks sequentially so mid-document
        // footnote definitions (rendered at the end) never advance `cursor`
        // past following paragraphs.
        for (let i = 0; i < blocks.length; i++) {
            const block = blocks[i];
            if (isFootnoteBlock(block.html)) {
                continue;
            }
            const fullText = projectedHtml(block.html);
            let text = fullText;
            const exactStart = text ? this.rendered.indexOf(text, cursor) : -1;
            if (exactStart < 0) { text = fullText.replace(/^\n+|\n+$/g, ''); }
            let renderedStart = text ? this.rendered.indexOf(text, cursor) : cursor;
            if (renderedStart < 0 && text) { renderedStart = this.rendered.indexOf(text); }
            if (renderedStart < 0) { renderedStart = cursor; }
            cursor = renderedStart + text.length;
            mapped[i] = { start: block.start, end: block.end, text, renderedStart };
        }

        // Pass 2: Locate relocated footnote definitions independently.
        const usedFootnoteOffsets = new Set<number>();
        for (let i = 0; i < blocks.length; i++) {
            if (mapped[i]) {
                continue;
            }
            const block = blocks[i];
            const fullText = projectedHtml(block.html);
            let text = fullText;
            let renderedStart = -1;
            if (text) {
                let searchFrom = 0;
                while (searchFrom <= this.rendered.length) {
                    const idx = this.rendered.indexOf(text, searchFrom);
                    if (idx < 0) { break; }
                    if (!usedFootnoteOffsets.has(idx)) { renderedStart = idx; break; }
                    searchFrom = idx + 1;
                }
            }
            if (renderedStart < 0) {
                text = fullText.replace(/^\n+|\n+$/g, '');
                if (text) {
                    let searchFrom = 0;
                    while (searchFrom <= this.rendered.length) {
                        const idx = this.rendered.indexOf(text, searchFrom);
                        if (idx < 0) { break; }
                        if (!usedFootnoteOffsets.has(idx)) { renderedStart = idx; break; }
                        searchFrom = idx + 1;
                    }
                    if (renderedStart < 0) { renderedStart = this.rendered.indexOf(text); }
                }
            }
            if (renderedStart < 0) {
                renderedStart = cursor;
            } else {
                usedFootnoteOffsets.add(renderedStart);
            }
            mapped[i] = { start: block.start, end: block.end, text, renderedStart };
        }

        this.blocks = mapped.filter((entry): entry is { start: number; end: number; text: string; renderedStart: number } => Boolean(entry));
        if (!this.blocks.length) {
            this.blocks.push({ start: 0, end: this.source.length, text: this.rendered, renderedStart: 0 });
        }
        this.blocksByRendered = [...this.blocks].sort((a, b) => a.renderedStart - b.renderedStart || a.start - b.start);
    }

    toSource(selection: EditorTextSelection): EditorTextSelection {
        const convert = (offset: number): number => {
            const block = this.blocksByRendered.find(value => offset >= value.renderedStart &&
                offset <= value.renderedStart + value.text.length) ||
                [...this.blocksByRendered].reverse().find(value => value.renderedStart <= offset) || this.blocksByRendered[0];
            if (!block) { return 0; }
            const normalized = block.start + mapTextOffset(block.text, this.source.slice(block.start, block.end), offset - block.renderedStart);
            return this.originalOffsets[normalized] ?? this.original.length;
        };
        return { anchor: convert(selection.anchor), active: convert(selection.active) };
    }

    toRendered(selection: EditorTextSelection): EditorTextSelection {
        const convert = (offset: number): number => {
            offset = this.original.slice(0, offset).replace(/\r\n?/g, '\n').length;
            const block = this.blocks.find(value => offset >= value.start && offset < value.end) ||
                this.blocks[this.blocks.length - 1];
            if (!block) { return 0; }
            return block.renderedStart + mapTextOffset(this.source.slice(block.start, block.end), block.text, offset - block.start);
        };
        return { anchor: convert(selection.anchor), active: convert(selection.active) };
    }
}
