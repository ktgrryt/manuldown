/** A line of a fenced code block. `offset` is where its text starts, after list markers and quote marks. */
export type FencedCodeLine = { kind: 'open' | 'body' | 'close'; offset: number; quoteDepth: number };

export function getVisualIndentWidth(value: string): number {
    let width = 0;
    for (const char of value) {
        width += char === '\t' ? 4 : 1;
    }
    return width;
}

export function stripBlockquotePrefix(line: string, limit = Number.POSITIVE_INFINITY): {
    content: string; offset: number; depth: number;
} {
    let offset = 0;
    let depth = 0;
    while (depth < limit) {
        const prefix = line.slice(offset).match(/^ {0,3}>[ \t]?/);
        if (!prefix) {
            break;
        }
        offset += prefix[0].length;
        depth++;
    }
    return { content: line.slice(offset), offset, depth };
}

function parseFenceOpeningLine(line: string): { marker: '`' | '~'; length: number } | null {
    const match = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!match) {
        return null;
    }

    const markerRun = match[1];
    const marker = markerRun[0] as '`' | '~';
    // Backticks in the info string make a backtick fence invalid. Such a
    // line may instead be a valid multi-backtick inline code span.
    if (marker === '`' && match[2].includes('`')) {
        return null;
    }
    return { marker, length: markerRun.length };
}

function isFenceClosingLine(line: string, marker: '`' | '~', minLength: number): boolean {
    const indentMatch = line.match(/^ {0,3}/);
    const indentLength = indentMatch ? indentMatch[0].length : 0;
    const content = line.slice(indentLength);

    let markerCount = 0;
    while (markerCount < content.length && content[markerCount] === marker) {
        markerCount++;
    }

    if (markerCount < minLength) {
        return false;
    }

    for (let i = markerCount; i < content.length; i++) {
        const char = content[i];
        if (char !== ' ' && char !== '\t') {
            return false;
        }
    }

    return true;
}

/** Locate fences without treating list/quote prefixes as code content. */
export function getFencedCodeLines(markdown: string): Array<FencedCodeLine | null> {
    type Container = { kind: 'quote' } | { kind: 'list'; width: number };
    let fence: { marker: '`' | '~'; length: number; containers: Container[]; quoteDepth: number } | null = null;
    let inDollarMath = false;
    let activeContainers: Container[] = [];
    const consumeContainers = (line: string, containers: Container[]) => {
        let offset = 0;
        const matched: Container[] = [];
        for (const container of containers) {
            if (container.kind === 'quote') {
                const quote = stripBlockquotePrefix(line.slice(offset), 1);
                if (!quote.depth) {
                    break;
                }
                offset += quote.offset;
            } else {
                const indent = line.slice(offset).match(/^[ \t]*/)?.[0] ?? '';
                let consumed = 0;
                let width = 0;
                while (width < container.width && consumed < indent.length) {
                    width += indent[consumed++] === '\t' ? 4 : 1;
                }
                if (width < container.width && line.slice(offset).trim() !== '') {
                    break;
                }
                offset += consumed;
            }
            matched.push(container);
        }
        return { offset, matched };
    };
    // Without an end before the next blank line, "$$" is text, and a fence can follow it.
    const closesDollarMath = (segments: string[], opening: number): boolean => {
        for (let index = opening + 1; index < segments.length; index++) {
            const content = segments[index].replace(/^(?:[ \t]*>)*/, '').trimEnd();
            if (content.trim() === '') {
                return false;
            }
            if (content.endsWith('$$')) {
                return true;
            }
        }
        return false;
    };
    return (markdown.match(/[^\n]*\n|[^\n]+$/g) ?? []).map((segment, index, segments) => {
        const line = segment.replace(/\r?\n$/, '');
        if (fence) {
            const { offset, matched } = consumeContainers(line, fence.containers);
            if (matched.length === fence.containers.length) {
                activeContainers = matched;
                const quoteDepth = fence.quoteDepth;
                if (isFenceClosingLine(line.slice(offset), fence.marker, fence.length)) {
                    fence = null;
                    return { kind: 'close', offset, quoteDepth };
                }
                return { kind: 'body', offset, quoteDepth };
            }
            fence = null;
        }
        // A child item may start more than three columns from the left
        // edge. Remove its enclosing item's continuation indentation
        // before looking for new quote/list prefixes and a fence.
        const continued = consumeContainers(line, activeContainers);
        let offset = continued.offset;
        const containers = continued.matched;
        while (offset < line.length) {
            const quote = stripBlockquotePrefix(line.slice(offset), 1);
            if (quote.depth) {
                containers.push({ kind: 'quote' });
                offset += quote.offset;
                continue;
            }
            const list = line.slice(offset).match(/^( {0,3}(?:[*+-]|\d{1,9}[.)]))([ \t]+)(?:\[[ xX]\][ \t]+)?/);
            if (!list) {
                break;
            }
            const indentedCode = getVisualIndentWidth(list[2]) >= 5;
            const prefix = indentedCode ? list[1] + list[2][0] : list[1] + list[2];
            containers.push({ kind: 'list', width: getVisualIndentWidth(prefix) });
            offset += indentedCode ? prefix.length : list[0].length;
        }
        activeContainers = containers;
        const contentLine = line.slice(offset);
        if (inDollarMath) {
            if (/^ {0,3}\$\$[ \t]*$/.test(contentLine) || contentLine.trim() === '') {
                inDollarMath = false;
            }
            return null;
        }
        if (/^ {0,3}\$\$[ \t]*$/.test(contentLine) && closesDollarMath(segments, index)) {
            inDollarMath = true;
            return null;
        }
        const opening = parseFenceOpeningLine(contentLine);
        if (!opening) {
            return null;
        }
        const quoteDepth = containers.filter(container => container.kind === 'quote').length;
        fence = { ...opening, containers, quoteDepth };
        return { kind: 'open', offset, quoteDepth };
    });
}
