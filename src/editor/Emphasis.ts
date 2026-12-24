import { Lexer, Token } from 'marked';

type EmphasisDelimiter = '*' | '**' | '~~';

interface EmphasisWrap {
    delimiter: EmphasisDelimiter;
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

    wrap(content: string, delimiter: EmphasisDelimiter): string {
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
        const pieces: Piece[] = [];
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
            let outside = opening ? before : after;
            if (runChar !== '~') {
                // Marked reads through strikethrough delimiters next to emphasis.
                if (inside?.[0] === '~') {
                    return false;
                }
                while (!opening && pieces[end]?.wrap && pieces[end].value[0] === '~') {
                    end++;
                    outside = pieces[end]?.value;
                }
            }
            if (runChar === '_' && isOrdinaryOutside(outside, opening)) {
                return true;
            }
            return inside !== undefined && (whitespace.test(inside) ||
                (punctuation.test(inside) && isOrdinaryOutside(outside, opening)));
        };
        const remove = (piece: Piece): void => {
            const index = indexOfPiece(piece);
            if (index < 0) {
                return;
            }
            pieces.splice(index, 1);
            this.joinCodeSpans(pieces, index);
            invalidatePieceIndex();
        };
        const unwrap = (pair: Pair): void => {
            remove(pair.closing);
            remove(pair.opening);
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
                this.joinCodeSpans(pieces, i);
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

        // Strikethrough around emphasis cannot touch a letter, but strikethrough
        // inside emphasis can: write "~~a **b**~~c" as "~~a~~ **~~b~~**c".
        const moveStrikethroughInside = (pair: Pair, content: Piece[]): boolean => {
            const outer = (invalid(pair.closing, false) && closingPairByPiece.get(content[content.length - 1])) ||
                (invalid(pair.opening, true) && openingPairByPiece.get(content[0]));
            if (!outer || !outer.active || outer.opening.value === '~~') {
                return false;
            }
            let inner = outer;
            for (let next: Pair | undefined = outer; next?.active && next.opening.value !== '~~';) {
                inner = next;
                next = openingPairByPiece.get(pieces[pieces.indexOf(inner.opening) + 1]);
                if (next?.closing !== pieces[pieces.indexOf(inner.closing) - 1]) {
                    break;
                }
            }
            const wrap = pair.opening.wrap!;
            const innerPair: Pair = {
                opening: { value: '~~', wrap, opening: true }, closing: { value: '~~', wrap, opening: false }, active: true,
            };
            orderedPairs.push(innerPair);
            openingPairByPiece.set(innerPair.opening, innerPair);
            closingPairByPiece.set(innerPair.closing, innerPair);
            pieces.splice(pieces.indexOf(inner.opening) + 1, 0, innerPair.opening);
            pieces.splice(pieces.indexOf(inner.closing), 0, innerPair.closing);
            invalidatePieceIndex();

            const atStart = outer.opening === content[0];
            const atEnd = outer.closing === content[content.length - 1];
            if (atStart && atEnd) {
                unwrap(pair);
                return true;
            }
            const moved = atEnd ? pair.closing : pair.opening;
            pieces.splice(pieces.indexOf(moved), 1);
            pieces.splice(pieces.indexOf(atEnd ? outer.opening : outer.closing) + (atEnd ? 0 : 1), 0, moved);
            invalidatePieceIndex();
            return true;
        };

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
                if (pair.opening.value === '~~' && moveStrikethroughInside(pair, content)) {
                    changed = true;
                    continue;
                }
                const literal = this.literalEdges(content);
                let { prefix, suffix } = literal;
                if (prefix + suffix === 0) {
                    // Code and links end in punctuation that cannot be moved.
                    // Leave such an edge unformatted, and format the rest.
                    prefix = invalid(pair.opening, true) ? literal.first : 0;
                    suffix = invalid(pair.closing, false) ? literal.last : 0;
                }
                if (prefix + suffix >= content.length || prefix + suffix === 0) {
                    unwrap(pair);
                } else {
                    if (suffix > 0) {
                        remove(pair.closing);
                        pieces.splice(pieces.indexOf(content[content.length - suffix - 1]) + 1, 0, pair.closing);
                    }
                    if (prefix > 0) {
                        remove(pair.opening);
                        pieces.splice(pieces.indexOf(content[prefix]), 0, pair.opening);
                    }
                    invalidatePieceIndex();
                }
                changed = true;
            }
        } while (changed);
        this.dropUnreadablePairs(pieces, orderedPairs.filter(pair => pair.active));
        return pieces.map(piece => piece.value).join('');
    }

    /** Makes two code spans one where a delimiter no longer keeps them apart. */
    private joinCodeSpans(pieces: Piece[], index: number): void {
        let left = 0;
        while (pieces[index - 1 - left]?.value === '`') {
            left++;
        }
        let right = 0;
        while (pieces[index + right]?.value === '`') {
            right++;
        }
        if (left > 0 && left === right && pieces[index - 1 - left]?.value !== '\\') {
            pieces.splice(index - left, left + right);
        }
    }

    private withoutPieces(pieces: Piece[], omitted: Set<Piece>): Piece[] {
        const result: Piece[] = [];
        const seams: number[] = [];
        for (const piece of pieces) {
            if (!omitted.has(piece)) {
                result.push(piece);
            } else if (seams[seams.length - 1] !== result.length) {
                seams.push(result.length);
            }
        }
        for (const seam of seams.reverse()) {
            this.joinCodeSpans(result, seam);
        }
        return result;
    }

    /**
     * Some combinations of delimiters are valid one by one and still read
     * differently together. Formatting may get lost, but never show as text.
     */
    private dropUnreadablePairs(pieces: Piece[], pairs: Pair[]): void {
        const visible = (tokens: Token[]): string => tokens.map(token => token.type === 'image' ? `\0${token.text}`
            : 'tokens' in token && token.tokens ? visible(token.tokens) : 'text' in token ? token.text : token.raw).join('');
        const read = (paragraph: Piece[], omitted: Set<Piece>): string => visible(Lexer.lexInline(
            this.withoutPieces(paragraph, omitted).map(piece => piece.value).join('')));
        const piecesOf = (list: Pair[]): Set<Piece> => new Set(list.flatMap(pair => [pair.opening, pair.closing]));

        const dropped = new Set<Piece>();
        const pairByOpening = new Map(pairs.map(pair => [pair.opening, pair]));
        let start = 0;
        for (let index = 0; index <= pieces.length; index++) {
            if (index < pieces.length && !(pieces[index].value === '\n' && pieces[index - 1]?.value === '\n')) {
                continue;
            }
            const paragraph = pieces.slice(start, index);
            start = index;
            let kept = paragraph.flatMap(piece => pairByOpening.get(piece) ?? []);
            if (kept.length < 2) {
                continue;
            }
            const all = kept;
            const expected = read(paragraph, piecesOf(all));
            const isReadable = (list: Pair[]): boolean =>
                read(paragraph, piecesOf(all.filter(pair => !list.includes(pair)))) === expected;
            const position = new Map(paragraph.map((piece, offset) => [piece, offset]));
            const lengthOf = (pair: Pair): number => position.get(pair.closing)! - position.get(pair.opening)!;
            while (kept.length > 0 && !isReadable(kept)) {
                // Prefer to lose the formatting of the shortest text.
                const without = [...kept].sort((a, b) => lengthOf(a) - lengthOf(b))
                    .map(pair => kept.filter(other => other !== pair));
                kept = without.find(isReadable) ?? without[0];
            }
            for (const piece of piecesOf(all.filter(pair => !kept.includes(pair)))) {
                dropped.add(piece);
            }
        }
        if (dropped.size > 0) {
            const remaining = this.withoutPieces(pieces, dropped);
            pieces.length = 0;
            for (const piece of remaining) {
                pieces.push(piece);
            }
        }
    }

    /**
     * How many pieces of literal punctuation and white space are at each edge,
     * and how many pieces the first and last structural token (a link, code
     * span, nested emphasis, etc.) at an edge take.
     */
    private literalEdges(content: Piece[]): { prefix: number; suffix: number; first: number; last: number } {
        const source = content.map(piece => piece.value).join('');
        const literal = new Set<number>();
        const tokens = Lexer.lexInline(source);
        const countPieces = (length: number, fromEnd: boolean): number => {
            let count = 0;
            while (length > 0 && count < content.length) {
                length -= content[fromEnd ? content.length - 1 - count : count].value.length;
                count++;
            }
            return length === 0 ? count : 0;
        };
        const edgeToken = (fromEnd: boolean): number => {
            const token = tokens[fromEnd ? tokens.length - 1 : 0];
            return !token || token.type === 'text' || token.type === 'escape' ? 0 : countPieces(token.raw.length, fromEnd);
        };
        let offset = 0;
        for (const token of tokens) {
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
            // A character reference such as "&lt;" is one character, too.
            const reference = piece.value === '&' ? /^&(?:#?[A-Za-z0-9]+);/.exec(source.slice(offset, offset + 40)) : null;
            const count = reference ? reference[0].length : escaped ? 2 : 1;
            const length = content.slice(index, index + count).reduce((sum, part) => sum + part.value.length, 0);
            // Marked masks emphasis between even escaped backticks as a code
            // candidate. Such a boundary therefore uses the same conservative
            // fallback as a real code span instead of leaving visible stars.
            const movable = !piece.wrap && value !== '`' &&
                Array.from({ length }, (_, position) => offset + position).every(position => literal.has(position)) &&
                (punctuation.test(value) || whitespace.test(value));
            units.push({ start: index, end: index + count, movable });
            offset += length;
            index += count - 1;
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
            first: edgeToken(false),
            last: edgeToken(true),
        };
    }
}
