import { Lexer } from 'marked';

interface EmphasisWrap {
    delimiter: '*' | '**';
    openingMarker: string;
    closingMarker: string;
}

interface Piece {
    value: string;
    wrap?: EmphasisWrap;
    opening?: boolean;
}

interface Pair {
    opening: Piece;
    closing: Piece;
    active: boolean;
}

// Match Marked's delimiter-flanking rules (CommonMark 0.31 Unicode punctuation
// and symbols). Ordinary letters, numbers and combining marks stay unchanged.
const punctuation = /[\p{P}\p{S}]/u;
const whitespace = /\s/u;
const escapable = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;

/** Makes newly generated emphasis readable without rewriting document text. */
export class EmphasisBoundarySerializer {
    private readonly wraps: EmphasisWrap[] = [];

    constructor(private readonly namespace: string) { }

    wrap(content: string, delimiter: '*' | '**'): string {
        const prefix = `${this.namespace}EMPHASIS${this.wraps.length}`;
        const wrap = { delimiter, openingMarker: `${prefix}OPENEND`, closingMarker: `${prefix}CLOSEEND` };
        this.wraps.push(wrap);
        return `${wrap.openingMarker}${delimiter}${content}${delimiter}${wrap.closingMarker}`;
    }

    restore(markdown: string): string {
        if (this.wraps.length === 0) {
            return markdown;
        }
        const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Constant-size marker pattern avoids super-linear V8 RegExp slowdowns
        // when restoring thousands of emphasis wrappers.
        const pattern = new RegExp(`${escapeRegExp(this.namespace)}EMPHASIS(\\d+)(OPENEND|CLOSEEND)`, 'g');
        let pieces: Piece[] = [];
        const appendText = (text: string): void => {
            for (const value of text) {
                pieces.push({ value });
            }
        };
        const pending = new Map<EmphasisWrap, Piece[]>();
        const pairs = new Map<EmphasisWrap, Pair[]>();
        let offset = 0;
        for (const match of markdown.matchAll(pattern)) {
            const matchIndex = match.index!;
            if (matchIndex < offset) {
                continue;
            }
            const wrapIndex = Number(match[1]);
            const wrap = this.wraps[wrapIndex];
            if (!wrap) {
                continue;
            }
            const opening = match[2] === 'OPENEND';
            const matchEnd = matchIndex + match[0].length;
            if (opening) {
                appendText(markdown.slice(offset, matchIndex));
                if (markdown.startsWith(wrap.delimiter, matchEnd)) {
                    const piece: Piece = { value: wrap.delimiter, wrap, opening: true };
                    pieces.push(piece);
                    const starts = pending.get(wrap) ?? [];
                    starts.push(piece);
                    pending.set(wrap, starts);
                    offset = matchEnd + wrap.delimiter.length;
                } else {
                    offset = matchEnd;
                }
            } else {
                const preceding = markdown.slice(offset, matchIndex);
                if (preceding.endsWith(wrap.delimiter)) {
                    appendText(preceding.slice(0, preceding.length - wrap.delimiter.length));
                    const piece: Piece = { value: wrap.delimiter, wrap, opening: false };
                    pieces.push(piece);
                    const start = pending.get(wrap)?.pop();
                    if (start) {
                        const entries = pairs.get(wrap) ?? [];
                        entries.push({ opening: start, closing: piece, active: true });
                        pairs.set(wrap, entries);
                    }
                } else {
                    appendText(preceding);
                }
                offset = matchEnd;
            }
        }
        appendText(markdown.slice(offset));
        const orderedPairs = this.wraps.flatMap(wrap => pairs.get(wrap) ?? []);
        const paired = new Set(orderedPairs.flatMap(pair => [pair.opening, pair.closing]));
        for (const piece of pieces) {
            if (!paired.has(piece)) {
                delete piece.wrap;
            }
        }
        const isOrdinaryOutside = (value: string | undefined, opening: boolean): boolean => {
            if (value === undefined) {
                return false;
            }
            // Marked passes a single UTF-16 code unit (`src[index - 1]`) as the
            // character preceding an opening delimiter, which splits surrogate
            // pairs (such as astral-plane emoji) into an unpaired low surrogate
            // that fails `/[\p{P}\p{S}]/u` and acts like an ordinary character.
            if (opening && value.length > 1 && (value.codePointAt(0) ?? 0) > 0xffff) {
                return true;
            }
            return !whitespace.test(value) && !punctuation.test(value);
        };
        let pieceIndex: Map<Piece, number> | null = null;
        const indexOfPiece = (piece: Piece): number => {
            if (!pieceIndex) {
                pieceIndex = new Map<Piece, number>();
                for (let idx = 0; idx < pieces.length; idx++) {
                    if (pieces[idx].wrap) {
                        pieceIndex.set(pieces[idx], idx);
                    }
                }
            }
            return pieceIndex.get(piece) ?? -1;
        };
        const invalidatePieceIndex = (): void => {
            pieceIndex = null;
        };
        const invalid = (piece: Piece, opening: boolean): boolean => {
            let start = indexOfPiece(piece);
            if (start < 0) {
                return false;
            }
            const runChar = piece.value[0];
            let end = start + 1;
            // Adjacent nested/sibling generated delimiters of the same character form one delimiter run.
            while (pieces[start - 1]?.wrap && pieces[start - 1].value[0] === runChar) {
                start--;
            }
            while (pieces[end]?.wrap && pieces[end].value[0] === runChar) {
                end++;
            }
            const before = pieces[start - 1]?.value;
            const after = pieces[end]?.value;
            const inside = opening ? after : before;
            const outside = opening ? before : after;
            if (runChar === '_' && isOrdinaryOutside(outside, opening)) {
                return true;
            }
            return inside !== undefined && (whitespace.test(inside) ||
                (punctuation.test(inside) && isOrdinaryOutside(outside, opening)));
        };
        const unwrap = (pair: Pair): void => {
            const closingIdx = indexOfPiece(pair.closing);
            if (closingIdx >= 0) {
                pieces.splice(closingIdx, 1);
                invalidatePieceIndex();
            }
            const openingIdx = indexOfPiece(pair.opening);
            if (openingIdx >= 0) {
                pieces.splice(openingIdx, 1);
                invalidatePieceIndex();
            }
            pair.active = false;
        };

        // Adjacent sibling spans with the same delimiter (e.g. <em>a</em><em>b</em>
        // -> *a**b*, or <strong>a</strong><strong>b</strong> -> **a****b**) create
        // an interior delimiter run whose sum with the outer delimiter is a multiple
        // of 3 (1+2=3, 2+4=6), violating CommonMark's rule 9/10. Merge touching
        // same-delimiter spans so they reopen with identical formatting.
        const openingPairByPiece = new Map<Piece, Pair>();
        const closingPairByPiece = new Map<Piece, Pair>();
        for (const pair of orderedPairs) {
            openingPairByPiece.set(pair.opening, pair);
            closingPairByPiece.set(pair.closing, pair);
        }
        for (let i = 0; i < pieces.length - 1; i++) {
            const left = closingPairByPiece.get(pieces[i]);
            const right = openingPairByPiece.get(pieces[i + 1]);
            if (left && right && left.active && right.active && left.opening.value === right.opening.value) {
                pieces.splice(i, 2);
                invalidatePieceIndex();
                left.closing = right.closing;
                closingPairByPiece.set(left.closing, left);
                right.active = false;
                i = Math.max(-1, i - 2);
            }
        }

        // Prevent `***a* b *c***` and `***a**b**c***` ambiguity where an outer
        // strong/em shares both ends with distinct inner em/strong spans by
        // switching the em delimiter to `_` when flanking rules allow it.
        for (const pair of orderedPairs) {
            if (!pair.active) {
                continue;
            }
            const start = indexOfPiece(pair.opening);
            const end = indexOfPiece(pair.closing);
            if (start < 0 || end <= start + 2) {
                continue;
            }
            const firstInner = openingPairByPiece.get(pieces[start + 1]);
            const lastInner = closingPairByPiece.get(pieces[end - 1]);
            if (!firstInner || !lastInner || !firstInner.active || !lastInner.active || firstInner === lastInner) {
                continue;
            }
            if (pair.opening.value === '**' && firstInner.opening.value === '*' && lastInner.opening.value === '*') {
                const outerBefore = pieces[start - 1]?.value;
                const outerAfter = pieces[end + 1]?.value;
                const firstCloseIdx = indexOfPiece(firstInner.closing);
                const lastOpenIdx = indexOfPiece(lastInner.opening);
                const firstAfter = pieces[firstCloseIdx + 1]?.value;
                const lastBefore = pieces[lastOpenIdx - 1]?.value;
                const canUseUnderscore =
                    !isOrdinaryOutside(outerBefore, true) &&
                    !isOrdinaryOutside(outerAfter, false) &&
                    !isOrdinaryOutside(firstAfter, false) &&
                    !isOrdinaryOutside(lastBefore, true);
                if (canUseUnderscore) {
                    for (const inner of orderedPairs) {
                        if (!inner.active || inner.opening.value !== '*') {
                            continue;
                        }
                        const iStart = indexOfPiece(inner.opening);
                        const iEnd = indexOfPiece(inner.closing);
                        if (iStart > start && iEnd < end) {
                            const iBefore = pieces[iStart - 1]?.value;
                            const iAfter = pieces[iEnd + 1]?.value;
                            if (
                                (iStart === start + 1 || !isOrdinaryOutside(iBefore, true)) &&
                                (iEnd === end - 1 || !isOrdinaryOutside(iAfter, false))
                            ) {
                                inner.opening.value = '_';
                                inner.closing.value = '_';
                            }
                        }
                    }
                } else if (!isOrdinaryOutside(outerBefore, true) && !isOrdinaryOutside(outerAfter, false)) {
                    // Inner `*` spans touch word characters (e.g. `<strong><em>a</em>b<em>c</em></strong>`),
                    // so switch the outer strong wrapper to `__` instead (`__*a*b*c*__`).
                    pair.opening.value = '__';
                    pair.closing.value = '__';
                } else {
                    // Outer `**` touches a word character on one side (e.g. `x<strong><em>a</em> b <em>c</em></strong>`).
                    // Switching whichever boundary inner `*` can legally use `_` breaks the symmetric `***...***` ambiguity.
                    if (!isOrdinaryOutside(outerBefore, true) && !isOrdinaryOutside(firstAfter, false)) {
                        firstInner.opening.value = '_';
                        firstInner.closing.value = '_';
                    }
                    if (!isOrdinaryOutside(lastBefore, true) && !isOrdinaryOutside(outerAfter, false)) {
                        lastInner.opening.value = '_';
                        lastInner.closing.value = '_';
                    }
                }
            } else if (pair.opening.value === '*' && firstInner.opening.value === '**' && lastInner.opening.value === '**') {
                const outerBefore = pieces[start - 1]?.value;
                const outerAfter = pieces[end + 1]?.value;
                if (!isOrdinaryOutside(outerBefore, true) && !isOrdinaryOutside(outerAfter, false)) {
                    pair.opening.value = '_';
                    pair.closing.value = '_';
                }
            }
        }

        // Children are registered before their parents. Moving their literal
        // brackets out first often also makes a nested parent easy to repair.
        // A later sibling can change a shared star run, so recheck until stable.
        let changed: boolean;
        do {
            changed = false;
            for (const pair of orderedPairs) {
                if (!pair.active || (!invalid(pair.opening, true) && !invalid(pair.closing, false))) {
                    continue;
                }
                const start = indexOfPiece(pair.opening);
                const end = indexOfPiece(pair.closing);
                const content = pieces.slice(start + 1, end);
                const { prefix, suffix } = this.literalEdges(content);
                if (prefix + suffix >= content.length || prefix + suffix === 0) {
                    unwrap(pair);
                } else {
                    pieces = pieces.slice(0, start).concat(
                        content.slice(0, prefix), [pair.opening],
                        content.slice(prefix, content.length - suffix), [pair.closing],
                        content.slice(content.length - suffix), pieces.slice(end + 1));
                    invalidatePieceIndex();
                    // Links, code and other structural Markdown cannot have
                    // their punctuation moved safely. Keep them intact and
                    // omit only the wrapper that still cannot be represented.
                    if (invalid(pair.opening, true) || invalid(pair.closing, false)) {
                        unwrap(pair);
                    }
                }
                changed = true;
            }
        } while (changed);
        return pieces.map(piece => piece.value).join('');
    }

    private literalEdges(content: Piece[]): { prefix: number; suffix: number } {
        const source = content.map(piece => piece.value).join('');
        const literal = new Set<number>();
        let offset = 0;
        for (const token of Lexer.lexInline(source)) {
            if (token.type === 'text' || token.type === 'escape') {
                for (let index = 0; index < token.raw.length; index++) {
                    literal.add(offset + index);
                }
            }
            offset += token.raw.length;
        }
        // Keep escape pairs together, and never move generated delimiters or
        // a structural token (link, code span, nested emphasis, HTML, etc.).
        const units: { start: number; end: number; movable: boolean }[] = [];
        offset = 0;
        for (let index = 0; index < content.length; index++) {
            const piece = content[index];
            const next = content[index + 1];
            const escaped = !piece.wrap && piece.value === '\\' && next && !next.wrap && escapable.test(next.value);
            const value = escaped ? next.value : piece.value;
            const length = piece.value.length + (escaped ? next.value.length : 0);
            // Marked masks emphasis between even escaped backticks as a code
            // candidate. Such a boundary therefore uses the same conservative
            // fallback as a real code span instead of leaving visible stars.
            const movable = !piece.wrap && value !== '`' &&
                Array.from({ length }, (_, position) => offset + position).every(position => literal.has(position)) &&
                (punctuation.test(value) || whitespace.test(value));
            units.push({ start: index, end: index + (escaped ? 2 : 1), movable });
            offset += length;
            if (escaped) {
                index++;
            }
        }
        let first = 0;
        while (units[first]?.movable) {
            first++;
        }
        let last = units.length;
        while (last > first && units[last - 1].movable) {
            last--;
        }
        return {
            prefix: first > 0 ? units[first - 1].end : 0,
            suffix: last < units.length ? content.length - units[last].start : 0,
        };
    }
}
