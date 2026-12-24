import type { MarkdownSourceBlock } from './MarkdownSource';

type Token = { text: string; start: number; end: number };
type Region = { first: number; last: number; start: number; end: number };

export type SourceLayoutOptions = {
    /** The current file, with LF line endings. */
    source: string;
    /** What the converter wrote for the edited document. */
    generated: string;
    /** Every top-level block of the file, in order and without gaps. */
    blocks: MarkdownSourceBlock[];
    /** Writes unedited blocks the way the converter would. */
    convert: (html: string, reusable: (text: string) => boolean) => string;
    /** What was written for a part last time, by the text that was saved for it. */
    converted: Map<string, string>;
    /** Whether two spellings of the same part display the same content. */
    matches: (first: string, second: string) => boolean;
};

const maxRegionLength = 200_000;
const maxDifferences = 800;
const maxCandidates = 50;
const maxConverted = 20;

/**
 * An edited block is written again as a whole, in the converter's own layout.
 * That would also change what nobody touched: the padding of a table, the blank
 * line that is missing between a heading and its list, double spaces, and so on.
 *
 * Comparing the converter's output for the block before and after the edit shows
 * what the edit itself changed. Apply only that to the original text, and use
 * the result only where it displays the same as the converter's output.
 *
 * The converter's output is not always right: it can restructure an unusual
 * list, for example. A result that differs from it is returned separately as
 * `unconfirmed`, to be compared with the edited document itself.
 */
export function keepSourceLayout(options: SourceLayoutOptions): { merged: string; unconfirmed?: string } {
    const { source, generated, blocks } = options;
    if (source === generated || source.trim() === '' || generated.trim() === '') {
        return { merged: generated };
    }
    let merged = '';
    let unconfirmed = '';
    let hasUnconfirmed = false;
    let cursor = 0;
    // A live table of contents is made from the headings of the whole file.
    const contents = Array.from(generated.matchAll(/<!--[\t ]*manuldown:toc\b[\s\S]*?<!-- \/manuldown:toc -->/gi),
        match => ({ start: match.index!, end: match.index! + match[0].length }));
    for (const region of changedRegions(source, generated, blocks)) {
        const between = generated.slice(cursor, region.start);
        const result: { merged: string; unconfirmed?: string } = contents.some(({ start, end }) => start < region.end && end > region.start)
            ? { merged: generated.slice(region.start, region.end) } : mergeRegion(options, region);
        merged += between + result.merged;
        unconfirmed += between + (result.unconfirmed ?? result.merged);
        hasUnconfirmed ||= result.unconfirmed !== undefined;
        cursor = region.end;
    }
    const rest = generated.slice(cursor);
    return { merged: merged + rest, unconfirmed: hasUnconfirmed ? unconfirmed + rest : undefined };
}

/** Pair the blocks that were written again with the text that replaced them. */
function changedRegions(source: string, generated: string, blocks: MarkdownSourceBlock[]): Region[] {
    const shortest = Math.min(source.length, generated.length);
    let prefix = 0;
    while (prefix < shortest && source[prefix] === generated[prefix]) {
        prefix++;
    }
    let suffix = 0;
    while (suffix < shortest - prefix &&
        source[source.length - 1 - suffix] === generated[generated.length - 1 - suffix]) {
        suffix++;
    }
    const atLineStart = (position: number): boolean => position === 0 || position === generated.length ||
        generated[position - 1] === '\n';
    let first = 0;
    while (first < blocks.length && blocks[first].end <= prefix && atLineStart(blocks[first].end)) {
        first++;
    }
    let last = blocks.length - 1;
    const shift = generated.length - source.length;
    while (last >= first && blocks[last].start >= source.length - suffix && atLineStart(blocks[last].start + shift)) {
        last--;
    }
    const start = first > 0 ? blocks[first - 1].end : 0;
    const end = last + 1 < blocks.length ? blocks[last + 1].start + shift : generated.length;
    return first > last || start > end ? [] : splitRegion(generated, blocks, { first, last, start, end });
}

/**
 * Several places can change between two saves. The blocks between them keep
 * their exact text, so those that occur once on both sides divide the region.
 */
function splitRegion(generated: string, blocks: MarkdownSourceBlock[], region: Region): Region[] {
    if (region.first === region.last) {
        return [region];
    }
    const core = (index: number): string => blocks[index].source.replace(/\n+$/, '');
    const lines = new Map<string, number[]>();
    for (let at = region.start; at < region.end;) {
        const next = generated.indexOf('\n', at);
        const lineEnd = next < 0 || next > region.end ? region.end : next;
        const line = generated.slice(at, lineEnd);
        const positions = lines.get(line);
        if (positions) {
            positions.push(at);
        } else {
            lines.set(line, [at]);
        }
        at = lineEnd + 1;
    }
    const occurrences = new Map<string, number>();
    for (let index = region.first; index <= region.last; index++) {
        occurrences.set(core(index), (occurrences.get(core(index)) || 0) + 1);
    }
    const regions: Region[] = [];
    let { first, start } = region;
    for (let index = region.first; index <= region.last; index++) {
        const text = core(index);
        const candidates = lines.get(text.split('\n', 1)[0]);
        if (text.trim() === '' || occurrences.get(text) !== 1 || !candidates || candidates.length > maxCandidates) {
            continue;
        }
        const found = candidates.filter(at => at + text.length <= region.end && generated.startsWith(text, at) &&
            (at + text.length === generated.length || generated[at + text.length] === '\n'));
        if (found.length !== 1 || found[0] < start) {
            continue;
        }
        if (first < index) {
            regions.push({ first, last: index - 1, start, end: found[0] });
        }
        start = found[0] + text.length;
        for (let rest = blocks[index].source.length - text.length; rest > 0 && start < region.end && generated[start] === '\n'; rest--) {
            start++;
        }
        first = index + 1;
    }
    if (first === region.first) {
        return [region];
    }
    if (first <= region.last) {
        regions.push({ first, last: region.last, start, end: region.end });
    }
    // A block repeated in the file can occur just once in a smaller part.
    return regions.flatMap(part => splitRegion(generated, blocks, part));
}

function mergeRegion(options: SourceLayoutOptions, region: Region): { merged: string; unconfirmed?: string } {
    const { source, generated, blocks, converted, convert, matches } = options;
    const written = generated.slice(region.start, region.end);
    const original = source.slice(blocks[region.first].start, blocks[region.last].end);
    if (written === original || written.trim() === '' || original.trim() === '' ||
        written.length > maxRegionLength || original.length > maxRegionLength) {
        return { merged: written };
    }
    const before = region.first > 0 ? blocks[region.first - 1].source : '';
    const after = region.last + 1 < blocks.length ? blocks[region.last + 1].source : '';
    const [originalLead, originalCore, originalTrail] = splitBlankLines(original);
    const [writtenLead, writtenCore, writtenTrail] = splitBlankLines(written);
    const linesBefore = lineBreaksAtEnd(before);
    const lead = before === '' ? writtenLead
        : keepSeparator(linesBefore, originalLead, writtenLead);
    const trail = after === '' ? writtenTrail
        : keepSeparator(0, originalTrail, writtenTrail);
    const isSame = (candidate: string): boolean => candidate === written ||
        matches(before + candidate + after, before + written + after);
    const remember = (text: string): void => {
        converted.delete(text);
        converted.set(text, writtenCore);
        if (converted.size > maxConverted) {
            converted.delete(converted.keys().next().value!);
        }
    };
    // Typing in a long table or list edits the same block save after save.
    const last = converted.get(originalCore);
    if (last !== undefined) {
        const core = mergeText(originalCore, last, writtenCore);
        if (core !== null && isSame(lead + core + trail)) {
            remember(core);
            return { merged: lead + core + trail };
        }
    }
    const base = splitBlankLines(convert(
        blocks.slice(region.first, region.last + 1).map(block => block.html).join('\n'),
        text => original.includes(text) && written.includes(text)))[1];
    const core = mergeText(originalCore, base, writtenCore);
    if (core !== null && isSame(lead + core + trail)) {
        remember(core);
        return { merged: lead + core + trail };
    }
    const spaced = lead + writtenCore + trail;
    return { merged: isSame(spaced) ? spaced : written, unconfirmed: core === null ? undefined : lead + core + trail };
}

function splitBlankLines(text: string): [string, string, string] {
    const lead = text.match(/^(?:[ \t]*\n)*/)![0];
    const rest = text.slice(lead.length);
    const core = rest.trimEnd() === '' ? '' : rest.slice(0, contentEnd(rest));
    return [lead, core, rest.slice(core.length)];
}

/** Trailing spaces stay with their line, since two of them are a line break. */
function contentEnd(text: string): number {
    const end = text.trimEnd().length;
    const lineEnd = text.indexOf('\n', end);
    return lineEnd < 0 ? text.length : lineEnd;
}

function lineBreaksAtEnd(text: string): number {
    return text.slice(text.trimEnd().length).split('\n').length - 1;
}

/**
 * The converter puts one blank line around every block it writes. Keep the
 * original separator, unless blank lines were really added or removed.
 */
function keepSeparator(existing: number, original: string, written: string): string {
    const breaks = (text: string): number => existing + text.split('\n').length - 1;
    return breaks(written) === breaks(original) || (breaks(written) === 2 && breaks(original) === 1)
        ? original : written;
}

function words(text: string): Token[] {
    return Array.from(text.matchAll(/[\p{L}\p{M}\p{N}]+/gu), match =>
        ({ text: match[0], start: match.index!, end: match.index! + match[0].length }));
}

/** Apply the change from `base` to `edited` to `original`, word by word. */
function mergeText(original: string, base: string, edited: string): string | null {
    if (base === edited) {
        return original;
    }
    if (base === original) {
        return edited;
    }
    const originalWords = words(original);
    const baseWords = words(base);
    const editedWords = words(edited);
    const inOriginal = matchTokens(baseWords, originalWords);
    const inEdited = matchTokens(baseWords, editedWords);
    if (!inOriginal || !inEdited) {
        return null;
    }
    let output = '';
    let originalAt = 0;
    let baseAt = 0;
    let editedAt = 0;
    for (let index = 0; index < baseWords.length; index++) {
        if (inOriginal[index] < 0 || inEdited[index] < 0) {
            continue;
        }
        const originalWord = originalWords[inOriginal[index]];
        const editedWord = editedWords[inEdited[index]];
        const editedGap = edited.slice(editedAt, editedWord.start);
        const originalGap = original.slice(originalAt, originalWord.start);
        const gap = leftList(base, baseAt, edited, editedAt) ? keepBlankQuoteLines(originalGap, editedGap)
            : mergeGap(originalGap, base.slice(baseAt, baseWords[index].start), editedGap);
        output += gap + baseWords[index].text;
        originalAt = originalWord.end;
        baseAt = baseWords[index].end;
        editedAt = editedWord.end;
    }
    // Every text ends at the end of a line.
    const [originalEnd, baseEnd, editedEnd] = [original.slice(originalAt), base.slice(baseAt), edited.slice(editedAt)].map(end => `${end}\n`);
    return output + mergeGap(originalEnd, baseEnd, editedEnd).slice(0, -1);
}

/**
 * Whether the line that ends here is no longer the text of the same kind of list.
 * What follows it then needs the blank line that an item of that list did not.
 */
function leftList(base: string, baseAt: number, edited: string, editedAt: number): boolean {
    const startOfLine = (text: string, at: number): string =>
        text.slice(text.lastIndexOf('\n', at - 1) + 1).match(/^[\s>]*(?:[-*+]|\d+[.)])?(?=\s|$)|^\s*/)![0];
    const before = startOfLine(base, baseAt);
    const after = startOfLine(edited, editedAt);
    const kind = (start: string): string => start.replace(/[\s>]/g, '').replace(/\d+/, '1');
    return kind(before) !== kind(after) || (kind(after) === '' && after.length < before.length);
}

/** The converter writes a space after the ">" of a blank line. */
function keepBlankQuoteLines(original: string, edited: string): string {
    return /\n[ \t>]*>\n/.test(original) ? edited.replace(/(?<=\n[ \t>]*>)[ \t]+(?=\n)/g, '') : edited;
}

function mergeGap(original: string, base: string, edited: string): string {
    if (edited === base || original === edited) {
        return original;
    }
    const shortest = Math.min(base.length, edited.length);
    let start = 0;
    while (start < shortest && sameMark(base[start], edited[start])) {
        start++;
    }
    let tail = 0;
    while (tail < shortest - start && sameMark(base[base.length - 1 - tail], edited[edited.length - 1 - tail])) {
        tail++;
    }
    // "a | b" -> "a x | b" is an added " x", not an added "x ". Only the former
    // stays next to the "a" when more spaces follow it in the original.
    const longer = base.length > edited.length ? base : edited;
    while (start > 0 && (start + tail === shortest) && longer[start - 1] === longer[longer.length - tail - 1]) {
        start--;
        tail++;
    }
    const from = mapPosition(original, base, start);
    const to = start + tail === base.length ? from : mapPosition(original, base, base.length - tail, true);
    if (from === null || to === null || from > to) {
        return edited;
    }
    const inserted = edited.slice(start, edited.length - tail);
    let rest = original.slice(to);
    if (edited[edited.length - tail] === '\n' && (inserted !== '' || from < to)) {
        // The space after the marker of an empty item is not wanted at the end of its text.
        rest = rest.replace(/^[ \t]+(?=\n)/, '');
    }
    return original.slice(0, from) + inserted + rest;
}

/**
 * Find the same place in two spellings that differ in their spacing.
 * `isBeforeKept`: the spacing after it was not changed, rather than before it.
 */
function mapPosition(originalText: string, baseText: string, position: number, isBeforeKept = false): number | null {
    // The converter writes ">" on blank and continued lines of a quote that can
    // lack it in the file, or lack the line. Count it as spacing there.
    const hideQuoteMarks = (text: string): string => text.replace(/(?<=\n)[ \t]*>[ \t>]*/g, prefix => prefix.replace(/>/g, '\u2003'));
    const original = hideQuoteMarks(originalText);
    const base = hideQuoteMarks(baseText);
    const fromStart = positionAfter(original, base, position);
    if (fromStart !== null && !isBeforeKept) {
        return fromStart;
    }
    const reverse = (text: string): string => Array.from({ length: text.length }, (_, i) => text[text.length - 1 - i]).join('');
    const fromEnd = positionAfter(reverse(original), reverse(base), base.length - position);
    return fromEnd === null ? fromStart : original.length - fromEnd;
}

/** Either character marks emphasis, and unedited emphasis keeps the one in the file. */
function sameMark(first: string, second: string): boolean {
    return first === second || (/[_*]/.test(first) && /[_*]/.test(second));
}

/** Characters the converter may replace with each other: "_x_" and "*x*", list markers, item numbers. */
function similar(character: string | undefined): string | undefined {
    return character === undefined ? undefined : /[_*+-]/.test(character) ? '*' : /[0-9]/.test(character) ? '0' : character;
}

function positionAfter(original: string, base: string, position: number): number | null {
    let at = 0;
    let runStart = 0;
    for (let index = 0; index < position; index++) {
        if (/\s/.test(base[index])) {
            continue;
        }
        while (at < original.length && (/\s/.test(original[at]) || (original[at] === '\\' && base[index] !== '\\'))) {
            at++;
        }
        if (base[index] === '\\' && original[at] !== '\\') {
            runStart = index + 1;
            continue;
        }
        if (similar(original[at]) !== similar(base[index])) {
            return null;
        }
        at++;
        runStart = index + 1;
    }
    const spacing = original.slice(at).match(/^\s*/)![0];
    const passed = base.slice(runStart, position);
    if (passed !== '' && /^(?!\s)/.test(base.slice(position))) {
        return at + spacing.length;
    }
    // The same column of the same line, if the spacing has that many lines.
    const lines = spacing.split('\n');
    const line = passed.split('\n').length - 1;
    if (line > 0 && line < lines.length) {
        const column = passed.length - passed.lastIndexOf('\n') - 1;
        return at + lines.slice(0, line).join('\n').length + 1 + Math.min(column, lines[line].length);
    }
    return at + Math.min(passed.length, spacing.length);
}

/** For each token of `first`, its partner in `second`, or -1 (Myers' diff). */
function matchTokens(first: Token[], second: Token[]): Int32Array | null {
    const result = new Int32Array(first.length).fill(-1);
    let start = 0;
    while (start < first.length && start < second.length && first[start].text === second[start].text) {
        result[start] = start;
        start++;
    }
    let firstEnd = first.length;
    let secondEnd = second.length;
    while (firstEnd > start && secondEnd > start && first[firstEnd - 1].text === second[secondEnd - 1].text) {
        result[--firstEnd] = --secondEnd;
    }
    const n = firstEnd - start;
    const m = secondEnd - start;
    if (n === 0 || m === 0) {
        return result;
    }
    const limit = Math.min(n + m, maxDifferences);
    const offset = limit + 1;
    const reach = new Int32Array(2 * limit + 3);
    const history: Int32Array[] = [];
    for (let edits = 0; edits <= limit; edits++) {
        history.push(reach.slice(offset - edits - 1, offset + edits + 2));
        for (let k = -edits; k <= edits; k += 2) {
            let x = k === -edits || (k !== edits && reach[offset + k - 1] < reach[offset + k + 1])
                ? reach[offset + k + 1] : reach[offset + k - 1] + 1;
            while (x < n && x - k < m && first[start + x].text === second[start + x - k].text) {
                x++;
            }
            reach[offset + k] = x;
            if (x < n || x - k < m) {
                continue;
            }
            let atX = n;
            let atY = m;
            for (let step = edits; step >= 0; step--) {
                const row = history[step];
                const value = (diagonal: number): number => row[diagonal + step + 1];
                const diagonal = atX - atY;
                const down = diagonal === -step || (diagonal !== step && value(diagonal - 1) < value(diagonal + 1));
                const previousK = down ? diagonal + 1 : diagonal - 1;
                const previousX = step === 0 ? 0 : value(previousK);
                const runStart = step === 0 ? 0 : down ? previousX : previousX + 1;
                while (atX > runStart) {
                    atX--;
                    atY--;
                    result[start + atX] = start + atY;
                }
                atX = previousX;
                atY = previousX - previousK;
            }
            return result;
        }
    }
    return null;
}
