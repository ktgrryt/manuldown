import { getNonce } from '../utils/getNonce';
import { marked } from 'marked';
import { moveFormattingOfAtoms } from './InlineStructure';
import type { SourceHistory } from './SourceHistory';

const { createWindow } = require('@mixmark-io/domino');

export type RenderedFragments = { context: string; html: Map<string, string> };

type BlockFingerprint = { children: string[]; content: string };

/**
 * What the blocks of a file display, by their HTML. An edit changes one block,
 * so the next save finds nearly all the others here and need not parse them.
 */
export class SourceFingerprints {
    private previous = new Map<string, BlockFingerprint>();
    private current = new Map<string, BlockFingerprint>();

    /** Forget the blocks that the last save did not have. */
    public startSave(): void {
        this.previous = this.current;
        this.current = new Map();
    }

    public of(html: string): BlockFingerprint {
        let result = this.current.get(html);
        if (!result) {
            result = this.previous.get(html) ?? this.read(html);
            this.current.set(html, result);
        }
        return result;
    }

    private read(html: string): BlockFingerprint {
        const block = root(html);
        return {
            children: Array.from<any>(block.children).map(fingerprint),
            content: Array.from<any>(block.childNodes).map(fingerprint).join(''),
        };
    }
}

export type MarkdownSourceBlock = { source: string; start: number; end: number; html: string; inline?: boolean; literal?: boolean };

const comparedAttributes = ['href', 'src', 'alt', 'title', 'start', 'type', 'checked',
    'data-mdw-reference-label', 'data-mdw-soft-break', 'data-mdw-break-prefix', 'data-mdw-image-hardbreak',
    'data-mdw-image-hardbreak-prefix', 'data-mdw-opaque-source', 'data-mdw-footnote-definition',
    'data-mdw-math-delimiter', 'data-mdw-front-matter', 'data-mdw-front-matter-close',
    'data-mdw-callout', 'data-mdw-callout-format',
    'data-mdw-callout-type', 'data-mdw-callout-header', 'data-mdw-callout-footer',
    'data-mdw-toc', 'data-mdw-toc-max-level',
    'data-mdw-header-row', 'data-mdw-header-col', 'data-mdw-indent-wrapper'];
const withoutAttributes = ';'.repeat(comparedAttributes.length - 1);

// Compare document content, excluding reconstructed Webview controls and styles.
// No source supplied by the Webview is trusted: all reused text comes from the
// current TextDocument and must render to the same content as the submitted DOM.
function fingerprint(node: any): string {
    if (!node) {
        return '';
    }
    if (node.nodeType === 3) {
        if (/^[\r\n\t ]*$/.test(node.nodeValue) &&
            /^(DIV|UL|OL|BLOCKQUOTE|TABLE|THEAD|TBODY|TR|PRE)$/.test(node.parentNode?.nodeName)) {
            return '';
        }
        if (node.parentNode?.nodeName === 'LI' && /^[^\S\uFEFF]*$/.test(node.nodeValue)) {
            const previous = node.previousSibling;
            const next = node.nextSibling;
            if (!(previous?.nodeType === 1 && next?.nodeType === 1)) {
                return '';
            }
            // Loading removes Marked's formatting line feeds between block
            // children of a loose item. Compare those snapshots equally, while
            // keeping real spaces between inline elements or a literal NBSP.
            const blockChild = /^(P|DIV|UL|OL|BLOCKQUOTE|PRE|TABLE|HR|H[1-6])$/;
            if (/^[\r\n\t ]*$/.test(node.nodeValue) &&
                blockChild.test(previous.nodeName) && blockChild.test(next.nodeName)) {
                return '';
            }
        }
        if (node.previousSibling?.nodeName === 'INPUT') {
            // The editor removes the space that separates a checkbox from its text.
            const text = node.nodeValue.replace(/^ +/, '');
            return text === '' ? '' : JSON.stringify(text);
        }
        return JSON.stringify(node.nodeValue);
    }
    if (node.nodeType !== 1) {
        return '';
    }
    const tag = node.nodeName;
    if (tag === 'BUTTON' && node.classList.contains('mdw-callout-format-toggle') &&
        node.parentElement?.getAttribute('data-mdw-callout') === 'true' &&
        node.getAttribute('data-exclude-from-markdown') === 'true' && node.getAttribute('contenteditable') === 'false' &&
        (node.textContent === '' || node.textContent === '…') && !node.children.length) {
        return '';
    }
    if (tag === 'BUTTON' && node.classList.contains('mdw-toc-options-toggle') &&
        node.parentElement?.getAttribute('data-mdw-toc') === 'true' &&
        node.getAttribute('data-exclude-from-markdown') === 'true' && node.getAttribute('contenteditable') === 'false' &&
        node.textContent === '' && !node.children.length) {
        return '';
    }
    if (node.hasAttribute('data-mdw-footnote-backref') && node.closest('[data-mdw-footnote-definition]')) {
        return '';
    }
    // A formula holds its TeX as text. It must not compare equal to that text.
    if (tag === 'SPAN' && node.hasAttribute('data-mdw-math')) {
        return `MATH(${node.getAttribute('data-mdw-math')})${JSON.stringify(node.textContent)}`;
    }
    if (tag === 'SPAN' || node.classList.contains('table-wrapper')) {
        return Array.from(node.childNodes, fingerprint).join('');
    }
    if (node.hasAttribute('data-mdw-footnote-ref')) {
        return `footnote:${node.getAttribute('data-mdw-footnote-ref')}`;
    }
    // Most elements have no attributes at all.
    const values = (node.attributes.length === 0 ? withoutAttributes : comparedAttributes.map(name => {
        let value = node.getAttribute(name);
        if (name === 'src') {
            value = node.getAttribute('data-md-path') || value;
        } else if (name === 'data-mdw-opaque-source' && value !== null &&
            /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
            const decoded = Buffer.from(value, 'base64').toString('utf8');
            if (Buffer.from(decoded, 'utf8').toString('base64') === value) {
                // Top-level CRLF rendering preserves raw CRLF in data-mdw-opaque-source,
                // while getSourceBlocks() normalizes line endings to LF.
                // The line breaks after a block belong to the layout around it.
                value = decoded.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
            }
        }
        return value === null ? '' : `${name}=${JSON.stringify(value)}`;
    }).join(';')) + (/^(TH|TD)$/.test(tag) ? `;align=${node.style.textAlign || node.getAttribute('align') || ''}` : '');
    if (tag === 'PRE' && node.hasAttribute('data-mdw-opaque-source')) {
        return `${tag}(${values})`;
    }
    if (tag === 'CODE') {
        const language = (node.getAttribute('class') || '').match(/(?:^|\s)language-(\S+)/)?.[1] || '';
        const decode = (name: string): string => {
            const value = node.getAttribute(name);
            return value && /^(?:[0-9a-f]{2})+$/i.test(value) ? Buffer.from(value, 'hex').toString('utf8') : '';
        };
        const text = decode('data-mdw-code-whitespace') || decode('data-mdw-whitespace-code') ||
            decode('data-mdw-code-leading') + node.textContent + decode('data-mdw-code-trailing');
        return `${tag}(${values};${language};${node.getAttribute('data-mdw-code-info') || ''})${JSON.stringify(text)}`;
    }
    return `${tag}(${values})[${Array.from(node.childNodes, fingerprint).join('')}]`;
}

function root(html: string): any {
    return createWindow(`<div id="mdw-source-root">${html}</div>`).document.getElementById('mdw-source-root');
}

/**
 * What a block displays can depend on the blocks around it: a link definition, a fence that
 * is not closed, or an item that opens a list at another level. Rendered on its own, such a
 * block does not match the document, so an edit elsewhere would write it again. Join it with
 * its neighbors until every block is exactly what the document displays for its source.
 */
function matchBlocksToDocument(all: MarkdownSourceBlock[], elements: any[], displayed: string[],
    fingerprints: SourceFingerprints): MarkdownSourceBlock[] {
    const blocks = all.filter(block => !block.inline);
    const rendered = blocks.map(block => fingerprints.of(block.html).children);
    const isAt = (block: number, position: number, end: number): boolean => position >= 0 &&
        position + rendered[block].length <= end &&
        rendered[block].every((value, offset) => value === displayed[position + offset]);
    const output: MarkdownSourceBlock[] = [];
    const add = (first: number, end: number, from: number, to: number): void => {
        if (first === end && from === to) {
            return;
        }
        if (end - first === 1 && to > from && isAt(first, from, to) && rendered[first].length === to - from) {
            output.push(blocks[first]);
            return;
        }
        const html = elements.slice(from, to).map(element => element.outerHTML).join('\n');
        const previous = output[output.length - 1];
        // Neither source without a display nor the reverse can be a block of its own.
        if (previous && (first === end || from === to)) {
            output[output.length - 1] = {
                ...previous,
                source: previous.source + blocks.slice(first, end).map(block => block.source).join(''),
                end: end > first ? blocks[end - 1].end : previous.end,
                html: html ? `${previous.html}\n${html}` : previous.html,
            };
        } else if (first < end) {
            output.push({
                source: blocks.slice(first, end).map(block => block.source).join(''),
                start: blocks[first].start, end: blocks[end - 1].end, html,
            });
        }
    };
    const match = (first: number, end: number, from: number, to: number): void => {
        while (first < end && rendered[first].length > 0 && isAt(first, from, to)) {
            add(first, first + 1, from, from + rendered[first].length);
            from += rendered[first++].length;
        }
        let lastEnd = end;
        let lastTo = to;
        while (lastEnd > first && rendered[lastEnd - 1].length > 0 &&
            lastTo - rendered[lastEnd - 1].length >= from && isAt(lastEnd - 1, lastTo - rendered[lastEnd - 1].length, lastTo)) {
            lastTo -= rendered[--lastEnd].length;
        }
        // Between the two, only what occurs once on both sides surely belongs together.
        const count = (values: string[]): Map<string, number> => {
            const counts = new Map<string, number>();
            values.forEach(value => counts.set(value, (counts.get(value) ?? 0) + 1));
            return counts;
        };
        const middle = displayed.slice(from, lastTo);
        const displayedCounts = count(middle);
        const renderedCounts = count(rendered.slice(first, lastEnd).flat());
        const places = new Map(middle.map((value, offset) => [value, from + offset]));
        for (let block = first; block < lastEnd; block++) {
            const start = rendered[block][0];
            if (displayedCounts.get(start) === 1 && renderedCounts.get(start) === 1 && isAt(block, places.get(start)!, lastTo) &&
                places.get(start)! >= from) {
                const position = places.get(start)!;
                add(first, block, from, position);
                add(block, block + 1, position, position + rendered[block].length);
                first = block + 1;
                from = position + rendered[block].length;
            }
        }
        add(first, lastEnd, from, lastTo);
        for (let block = lastEnd; block < end; block++) {
            add(block, block + 1, lastTo, lastTo + rendered[block].length);
            lastTo += rendered[block].length;
        }
    };
    match(0, blocks.length, 0, displayed.length);
    return [...output, ...all.filter(block => block.inline)];
}

/** Whether two sources differ in nothing but letters and digits at one place. */
export function differsInOneWord(first: string, second: string): boolean {
    let start = 0;
    while (start < first.length && first[start] === second[start]) {
        start++;
    }
    let end = 0;
    while (end < Math.min(first.length, second.length) - start &&
        first[first.length - 1 - end] === second[second.length - 1 - end]) {
        end++;
    }
    return /^[\p{L}\p{M}\p{N}]*$/u.test(first.slice(start, first.length - end) + second.slice(start, second.length - end));
}

/**
 * When an edit only changed text, the places in the source where the same change can be made.
 * `written` is the source that the converter wrote. None when it is such a change.
 */
export function textEditCandidates(source: string, originalHtml: string, editedHtml: string, written: string,
    escape: (text: string) => string): string[] {
    const readTexts = (html: string): string[] => {
        const texts: string[] = [];
        const visit = (node: any): void => {
            if (node.nodeType === 3) {
                if (node.nodeValue.trim() !== '') {
                    texts.push(node.nodeValue);
                }
            } else if (!node.hasAttribute?.('data-exclude-from-markdown')) {
                Array.from<any>(node.childNodes).forEach(visit);
            }
        };
        const content = root(html);
        content.normalize();
        visit(content);
        return texts;
    };
    const before = readTexts(originalHtml);
    const after = readTexts(editedHtml);
    const changed = before.findIndex((text, index) => text !== after[index]);
    if (before.length !== after.length || changed < 0 || before.some((text, index) => index > changed && text !== after[index])) {
        return [];
    }
    const [original, edited] = [before[changed], after[changed]];
    const shortest = Math.min(original.length, edited.length);
    let start = 0;
    while (start < shortest && original[start] === edited[start]) {
        start++;
    }
    let tail = 0;
    while (tail < shortest - start && original[original.length - 1 - tail] === edited[edited.length - 1 - tail]) {
        tail++;
    }
    const inserted = edited.slice(start, edited.length - tail);
    if (/[\n\u00a0]/.test(inserted) || / {2}/.test(edited.slice(Math.max(0, start - 1), edited.length - tail + 1))) {
        return [];
    }
    // Find the place by the words around it.
    const isWord = (character: string | undefined): boolean => character !== undefined && /[\p{L}\p{M}\p{N}]/u.test(character);
    const change = start;
    const changeEnd = original.length - tail;
    let end = changeEnd;
    const extend = (): void => {
        while (isWord(original[start - 1])) {
            start--;
        }
        while (isWord(original[end])) {
            end++;
        }
    };
    extend();
    if (!isWord(original[start])) {
        while (start > 0 && !isWord(original[start])) {
            start--;
        }
        extend();
    }
    const text = original.slice(start, end);
    if (text.trim() === '') {
        return [];
    }
    // Code has no escapes.
    const replacements = Array.from(new Set([escape(inserted), inserted]),
        value => original.slice(start, change) + value + original.slice(changeEnd, end));
    let same = 0;
    while (same < source.length && source[same] === written[same]) {
        same++;
    }
    let sameEnd = 0;
    while (sameEnd < Math.min(source.length, written.length) - same &&
        source[source.length - 1 - sameEnd] === written[written.length - 1 - sameEnd]) {
        sameEnd++;
    }
    const withoutEscapes = (value: string): string =>
        value.replace(/\\/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trimEnd();
    const candidates: string[] = [];
    for (let at = source.indexOf(text, Math.max(0, same - text.length)); at >= 0 && at <= source.length - sameEnd &&
        candidates.length < 6; at = source.indexOf(text, at + 1)) {
        if (isWord(text[0]) && isWord(source[at - 1])) {
            continue;
        }
        const after = at + text.length;
        if (same >= at && source.length - sameEnd <= after && withoutEscapes(replacements[1] ?? replacements[0]) === withoutEscapes(
            source.slice(at, same) + written.slice(same, written.length - sameEnd) + source.slice(source.length - sameEnd, after))) {
            // Nothing but the text was written, in the usual spelling.
            return [];
        }
        candidates.push(...replacements.map(value => source.slice(0, at) + value + source.slice(at + text.length)));
    }
    return candidates;
}

export function markdownContentMatches(firstHtml: string, secondHtml: string): boolean {
    return fingerprint(root(firstHtml)) === fingerprint(root(secondHtml));
}

/** Compare what is displayed: a run of spaces is one space, and none at the edge of a line. */
export function markdownDisplayMatches(firstHtml: string, secondHtml: string): boolean {
    return firstHtml === secondHtml || displayFingerprint(firstHtml) === displayFingerprint(secondHtml);
}

function displayFingerprint(html: string): string {
    const content = root(html);
    for (const span of Array.from<any>(content.querySelectorAll('span')).reverse()) {
        if (!span.hasAttribute('data-mdw-math')) {
            span.replaceWith(...Array.from<any>(span.childNodes));
        }
    }
    content.normalize();
    const block = /^(P|DIV|UL|OL|LI|BLOCKQUOTE|TABLE|THEAD|TBODY|TR|TD|TH|H[1-6]|PRE|HR|BR|SECTION)$/;
    const atEdge = (node: any, key: 'previousSibling' | 'nextSibling'): boolean => {
        for (let current = node; current && current !== content; current = current.parentNode) {
            if (current[key]) {
                return block.test(current[key].nodeName);
            }
            if (block.test(current.parentNode?.nodeName)) {
                return true;
            }
        }
        return true;
    };
    const visit = (node: any): void => {
        for (const child of Array.from<any>(node.childNodes)) {
            if (child.nodeType === 3) {
                if (/^(DIV|UL|OL|BLOCKQUOTE|TABLE|THEAD|TBODY|TR)$/.test(node.nodeName) && child.nodeValue.trim() === '') {
                    continue;
                }
                let text = child.nodeValue.replace(/[ \t\r\n]+/g, ' ');
                if (text.startsWith(' ') && atEdge(child, 'previousSibling')) {
                    text = text.slice(1);
                }
                if (text.endsWith(' ') && atEdge(child, 'nextSibling')) {
                    text = text.slice(0, -1);
                }
                if (text === '') {
                    child.remove();
                } else {
                    child.nodeValue = text;
                }
            } else if (child.nodeType === 1 && !/^(PRE|CODE)$/.test(child.nodeName)) {
                visit(child);
            }
        }
    };
    visit(content);
    return fingerprint(content);
}

function inlineNeighbor(node: any, backwards: boolean): string {
    const siblingKey = backwards ? 'previousSibling' : 'nextSibling';
    while (node) {
        const sibling = node[siblingKey];
        if (sibling) {
            if (sibling.nodeName === 'BR') {
                return '';
            }
            const text = sibling.textContent || '';
            if (text !== '') {
                const characters = Array.from<string>(text);
                return characters[backwards ? characters.length - 1 : 0];
            }
            node = sibling;
        } else {
            node = node.parentNode;
            if (!node || /^(P|DIV|LI|H[1-6]|TD|TH|BLOCKQUOTE)$/.test(node.nodeName)) {
                return '';
            }
        }
    }
    return '';
}

/**
 * Code next to code, and formatting that touches other formatting, share a run
 * of delimiters. The serializer has to write both to keep that run readable.
 */
function sharesDelimiters(node: any): boolean {
    const isFormatting = (other: any): boolean => /^(EM|I|STRONG|B|DEL|S|STRIKE)$/.test(other?.nodeName);
    for (const key of ['previousSibling', 'nextSibling'] as const) {
        let sibling = node[key];
        while (sibling && sibling.nodeType === 3 && (sibling.textContent || '') === '') {
            sibling = sibling[key];
        }
        if (node.nodeName === 'CODE' ? sibling?.nodeName === 'CODE'
            : isFormatting(node) && isFormatting(sibling || node.parentNode)) {
            return true;
        }
    }
    return false;
}

function canReuseInlineSource(node: any, block: MarkdownSourceBlock): boolean {
    if (/^(EM|I|STRONG|B)$/.test(node.nodeName) && node.parentElement?.closest('em, i, strong, b')) {
        return false;
    }
    if (sharesDelimiters(node)) {
        return false;
    }
    // Marked has already unescaped table pipes in inline token.raw. Let the
    // table serializer escape them, including content copied from prose.
    if (node.closest('td,th') && /[|\r\n]/.test(block.source)) {
        return false;
    }
    // Marked has removed the indentation or ">" of the lines inside these.
    if (node.closest('li,blockquote') && /[\r\n]/.test(block.source)) {
        return false;
    }
    // ATX headings cannot contain newlines; never substitute a multiline code span.
    if (node.closest('h1,h2,h3,h4,h5,h6') && /[\r\n]/.test(block.source)) {
        return false;
    }
    const before = inlineNeighbor(node, true);
    const after = inlineNeighbor(node, false);
    // Leave these nodes visible to the serializer's boundary protection. Their
    // old spelling can acquire new syntax when neighboring text is edited.
    if ((node.nodeName === 'A' && before === '!') ||
        // A URL without brackets continues up to the next space.
        (node.nodeName === 'A' && !/^[\[<]/.test(block.source) && /[^\s]/.test(after)) ||
        (/^(DEL|S|STRIKE)$/.test(node.nodeName) && (before === '~' || after === '~')) ||
        (node.hasAttribute('data-mdw-math') && /^[0-9]$/.test(after))) {
        return false;
    }
    if (!/^(EM|STRONG|DEL|S)$/.test(node.nodeName)) {
        return true;
    }
    // A delimiter valid in the old paragraph may cease to be emphasis after
    // neighboring text changes (e.g. "a _word_" -> "a_word_").
    const escape = (value: string): string => value.replace(/([\\`*_{}\[\]()#+.!|>~-])/g, '\\$1');
    const expected = root(block.html);
    if (before) {
        expected.insertBefore(expected.ownerDocument.createTextNode(before), expected.firstChild);
    }
    if (after) {
        expected.appendChild(expected.ownerDocument.createTextNode(after));
    }
    const rendered = root(marked.Parser.parseInline(marked.Lexer.lexInline(
        escape(before) + block.source + escape(after)
    )));
    return fingerprint(rendered) === fingerprint(expected);
}

/** A line of spaces also separates blocks. */
function endsWithBlankLine(text: string): boolean {
    if (!text.endsWith('\n')) {
        return false;
    }
    let position = text.length - 2;
    while (position >= 0 && (text[position] === ' ' || text[position] === '\t')) {
        position--;
    }
    return text[position] === '\n';
}

export function preserveMarkdownSource(html: string, source: string, originalHtml: string,
    blocks: (match: (all: MarkdownSourceBlock[]) => MarkdownSourceBlock[]) => MarkdownSourceBlock[],
    fingerprints = new SourceFingerprints(), history?: SourceHistory): { html: string; restore: (markdown: string) => string; earlier?: string } {
    const submitted = root(html);
    // Unchanged code and links are taken out below, with any formatting in them.
    moveFormattingOfAtoms(submitted);
    const baseline = root(originalHtml);
    const submittedNodes = new Map(Array.from<any>(submitted.childNodes).map(node => [node, fingerprint(node)]));
    const baselineNodes = new Map(Array.from<any>(baseline.childNodes).map(node => [node, fingerprint(node)]));
    const displayed = Array.from(submittedNodes.values()).join('');
    const baselineDisplay = Array.from(baselineNodes.values()).join('');
    history?.add(baselineDisplay, source);
    if (displayed === baselineDisplay) {
        return { html: '', restore: () => source };
    }
    const earlier = history?.find(displayed);
    if (earlier !== undefined) {
        return { html: '', restore: () => earlier, earlier };
    }
    const isBlankParagraphElement = (node: any): boolean => !!(
        node &&
        node.nodeName === 'P' &&
        (
            node.getAttribute('data-mdw-blankline') === 'true' ||
            (
                /^[\s\u00A0]*$/.test(node.textContent || '') &&
                !node.querySelector('img, input, hr, table, pre, code, span[data-mdw-math], sup[data-mdw-footnote-ref]')
            )
        )
    );
    const leadingBlankRetained = baseline.firstElementChild?.getAttribute('data-mdw-blankline') !== 'true' ||
        fingerprint(baseline.firstElementChild) === fingerprint(submitted.firstElementChild);
    const trailingBlankRetained = baseline.lastElementChild?.getAttribute('data-mdw-blankline') !== 'true' ||
        fingerprint(baseline.lastElementChild) === fingerprint(submitted.lastElementChild);
    // The footnote UI orders rows by reference number. Keep existing definition
    // slots in source order when another part of the document is edited.
    const definitions = Array.from<any>(submitted.querySelectorAll('[data-mdw-footnote-definition]'));
    const parents = new Set(definitions.map(node => node.parentNode));
    for (const parent of parents) {
        const siblings = definitions.filter(node => node.parentNode === parent);
        const offset = (node: any): number => {
            const encoded = node.getAttribute('data-mdw-footnote-source') || '';
            const raw = Buffer.from(encoded, 'base64').toString('utf8').replace(/\r\n?/g, '\n');
            const index = raw ? source.indexOf(raw) : -1;
            return index < 0 ? Infinity : index;
        };
        const ordered = siblings.slice().sort((a, b) => offset(a) - offset(b));
        const slots = siblings.map(node => {
            const slot = submitted.ownerDocument.createTextNode('');
            parent.replaceChild(slot, node);
            return slot;
        });
        slots.forEach((slot, index) => parent.replaceChild(ordered[index], slot));
    }
    const namespace = `MDWSOURCE${getNonce()}`;
    const entries: Array<MarkdownSourceBlock & { marker: string }> = [];
    const children = Array.from<any>(submitted.children);
    // Sorting the notes changed the elements around them.
    const signatures = children.map(node => definitions.length ? fingerprint(node) : submittedNodes.get(node)!);
    const positions = new Map<string, number[]>();
    signatures.forEach((value, index) => {
        const indices = positions.get(value) || [];
        indices.push(index);
        positions.set(value, indices);
    });
    const used = new Set<number>();
    fingerprints.startSave();
    const sourceBlocks = blocks(all => {
        const elements = Array.from<any>(baseline.children);
        return matchBlocksToDocument(all, elements, elements.map(element => baselineNodes.get(element)!), fingerprints);
    });
    for (const block of sourceBlocks.filter(block => !block.inline)) {
        const rendered = fingerprints.of(block.html).children;
        if (rendered.length === 0) {
            continue;
        }
        for (const i of positions.get(rendered[0]) || []) {
            if (i + rendered.length > children.length) {
                continue;
            }
            if (rendered.some((value, offset) => used.has(i + offset) || value !== signatures[i + offset])) {
                continue;
            }
            const marker = `${namespace}${entries.length}END`;
            const placeholder = submitted.ownerDocument.createElement('p');
            placeholder.textContent = marker;
            children[i].parentNode.replaceChild(placeholder, children[i]);
            for (let offset = 0; offset < rendered.length; offset++) {
                used.add(i + offset);
                if (offset > 0) {
                    children[i + offset].remove();
                }
            }
            entries.push({ ...block, marker });
            break;
        }
    }
    const hasInsertedLeadingBlank = children.length > 0 &&
        baseline.firstElementChild?.getAttribute('data-mdw-blankline') !== 'true' &&
        !used.has(0) &&
        isBlankParagraphElement(children[0]);
    const hasInsertedTrailingBlank = children.length > 0 &&
        baseline.lastElementChild?.getAttribute('data-mdw-blankline') !== 'true' &&
        !used.has(children.length - 1) &&
        isBlankParagraphElement(children[children.length - 1]);
    const inlineEntries: Array<{ source: string; marker: string }> = [];
    const inlineNodes = new Map<string, any[]>();
    for (const node of Array.from<any>(submitted.querySelectorAll('em,strong,code,a,img,del,s,sup,span[data-mdw-math]'))) {
        if (node.nodeName === 'CODE' && node.parentNode?.nodeName === 'PRE') {
            continue;
        }
        if (!node.closest('[data-mdw-footnote-definition], [data-mdw-callout]')) {
            const signature = fingerprint(node);
            const candidates = inlineNodes.get(signature) || [];
            candidates.push(node);
            inlineNodes.set(signature, candidates);
        }
    }
    for (const block of sourceBlocks.filter(block => block.inline && !block.literal)) {
        const candidate = inlineNodes.get(fingerprints.of(block.html).content)?.find(node =>
            submitted.contains(node) && canReuseInlineSource(node, block));
        if (candidate) {
            const marker = `${namespace}INLINE${inlineEntries.length}END`;
            candidate.replaceWith(submitted.ownerDocument.createTextNode(marker));
            inlineEntries.push({ source: block.source, marker });
        }
    }
    return {
        html: submitted.innerHTML,
        restore(markdown) {
            const pattern = new RegExp(`${namespace}(\\d+)END`, 'g');
            const output: string[] = [];
            // The output from its last visible character on. Reading the end of one
            // long string for each block would copy all of it each time.
            let end = '';
            const append = (text: string): void => {
                output.push(text);
                const visible = text.trimEnd();
                end = visible === '' ? end + text : text.slice(visible.length - 1);
            };
            const separate = (): void => {
                if (end !== '' && !endsWithBlankLine(end)) {
                    append(end.endsWith('\n') ? '\n' : '\n\n');
                }
            };
            let cursor = 0;
            let previous: MarkdownSourceBlock | undefined;
            const appendGenerated = (text: string, isTrailing = false): void => {
                if (/^\n*$/.test(text)) {
                    if (end === '' && hasInsertedLeadingBlank && text.length > 0) {
                        append(text);
                    } else if (isTrailing && hasInsertedTrailingBlank && text.length > 0) {
                        const existingTrailing = end.match(/\n*$/)![0].length;
                        const desiredTrailing = Math.max(2, text.length + 1);
                        if (desiredTrailing > existingTrailing) {
                            append('\n'.repeat(desiredTrailing - existingTrailing));
                        }
                    } else if (!isTrailing && end !== '' && text.length > 2) {
                        if (!end.endsWith('\n\n')) {
                            append(end.endsWith('\n') ? '\n' : '\n\n');
                        }
                        append('\n'.repeat(text.length - 2));
                        previous = undefined;
                    }
                    return;
                }
                const isFirst = end === '';
                separate();
                append(isFirst && hasInsertedLeadingBlank ? text : text.replace(/^\n+/, ''));
                previous = undefined;
            };
            for (const match of markdown.matchAll(pattern)) {
                appendGenerated(markdown.slice(cursor, match.index), false);
                const entry = entries[Number(match[1])];
                if (!/^\n+$/.test(end) && previous?.end !== entry.start) {
                    separate();
                }
                append(entry.source);
                previous = entry;
                cursor = match.index! + match[0].length;
            }
            appendGenerated(markdown.slice(cursor), true);
            let restored = entries.length ? output.join('') : markdown;
            for (const entry of inlineEntries) {
                restored = restored.split(entry.marker).join(entry.source);
            }
            if (restored.trim() !== '' && source !== '') {
                if (!hasInsertedLeadingBlank) {
                    const leading = leadingBlankRetained ? source.match(/^(?:[ \t]*\n)+/)?.[0] || '' : '';
                    restored = leading + restored.replace(/^(?:[ \t]*\n)+/, '');
                }
                if (!hasInsertedTrailingBlank) {
                    let trailing = '\n';
                    if (trailingBlankRetained) {
                        if (!source.endsWith('\n')) {
                            trailing = '';
                        } else {
                            let idx = source.length - 1;
                            let start = idx;
                            while (idx > 0) {
                                let j = idx - 1;
                                while (j >= 0 && (source[j] === ' ' || source[j] === '\t')) {
                                    j--;
                                }
                                if (j >= 0 && source[j] === '\n') {
                                    start = j;
                                    idx = j;
                                } else {
                                    break;
                                }
                            }
                            trailing = source.slice(start);
                        }
                    }
                    let trimmedEnd = restored.length;
                    while (trimmedEnd > 0 && restored[trimmedEnd - 1] === '\n') {
                        trimmedEnd--;
                    }
                    restored = restored.slice(0, trimmedEnd) + trailing;
                }
            }
            return restored;
        }
    };
}
