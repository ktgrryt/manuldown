export type UnorderedListMarker = '-' | '*' | '+';

export type MarkdownListLineInfo = {
    lineIndex: number;
    sequenceIndex: number;
    blockquotePrefix: string;
    indentWidth: number;
    textKey: string;
    isEmpty: boolean;
};

export function getVisualIndentWidth(value: string): number {
    let width = 0;
    for (const char of value) {
        width += char === '\t' ? 4 : 1;
    }
    return width;
}

export function stripLeadingBlockquotePrefix(line: string): string {
    return line.replace(/^\s*(?:>[ \t]?)+/, '');
}

export function getBlockquoteDepth(line: string): number {
    const prefixMatch = line.match(/^\s*(?:>[ \t]?)+/);
    if (!prefixMatch) {
        return 0;
    }
    const markers = prefixMatch[0].match(/>/g);
    return markers ? markers.length : 0;
}

export function getFencedCodeLineMask(lines: string[]): boolean[] {
    const fencedLines = new Array<boolean>(lines.length).fill(false);
    let activeFenceChar: '`' | '~' | null = null;
    let activeFenceLength = 0;

    for (let index = 0; index < lines.length; index++) {
        const rawLine = lines[index].endsWith('\r')
            ? lines[index].slice(0, -1)
            : lines[index];
        const line = stripLeadingBlockquotePrefix(rawLine);

        if (activeFenceChar !== null) {
            fencedLines[index] = true;
            const closingMatch = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
            if (!closingMatch) {
                continue;
            }

            const closingToken = closingMatch[1];
            if (
                closingToken[0] === activeFenceChar &&
                closingToken.length >= activeFenceLength
            ) {
                activeFenceChar = null;
                activeFenceLength = 0;
            }
            continue;
        }

        const openingMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
        if (!openingMatch) {
            continue;
        }

        const openingToken = openingMatch[1];
        const openingChar = openingToken[0] as '`' | '~';
        const infoString = openingMatch[2] || '';
        if (openingChar === '`' && infoString.includes('`')) {
            continue;
        }

        fencedLines[index] = true;
        activeFenceChar = openingChar;
        activeFenceLength = openingToken.length;
    }

    return fencedLines;
}

export function detectListIndentSize(
    markdown: string,
    fencedLineMask?: readonly boolean[]
): number | null {
    const lines = markdown.split(/\r?\n/);
    const fencedLines = fencedLineMask ?? getFencedCodeLineMask(lines);
    const indentDeltaCandidates: number[] = [];
    const positiveIndentSamples: number[] = [];
    const previousIndentByBlockquoteDepth = new Map<number, number>();

    for (let index = 0; index < lines.length; index++) {
        if (fencedLines[index]) {
            continue;
        }
        const line = lines[index];

        const lineWithoutBlockquotePrefix = stripLeadingBlockquotePrefix(line);
        const trimmed = lineWithoutBlockquotePrefix.trim();
        if (/^([*-])(?:\s*\1){2,}\s*$/.test(trimmed)) {
            continue;
        }

        const listMatch = lineWithoutBlockquotePrefix.match(/^([ \t]*)(?:[*+-]|\d+[.)])\s+/);
        if (!listMatch) {
            continue;
        }

        const indentWidth = getVisualIndentWidth(listMatch[1]);
        const blockquoteDepth = getBlockquoteDepth(line);
        const previousIndent = previousIndentByBlockquoteDepth.get(blockquoteDepth);
        if (typeof previousIndent === 'number' && indentWidth > previousIndent) {
            indentDeltaCandidates.push(indentWidth - previousIndent);
        }
        previousIndentByBlockquoteDepth.set(blockquoteDepth, indentWidth);

        if (indentWidth > 0) {
            positiveIndentSamples.push(indentWidth);
        }
    }

    const delta2Count = indentDeltaCandidates.filter((value) => value === 2).length;
    const delta4Count = indentDeltaCandidates.filter((value) => value === 4).length;
    if (delta2Count > 0 || delta4Count > 0) {
        return delta2Count > 0 ? 2 : 4;
    }

    const indent2Count = positiveIndentSamples.filter((value) => value === 2).length;
    const indent4Count = positiveIndentSamples.filter((value) => value === 4).length;
    if (indent2Count > 0 || indent4Count > 0) {
        return indent2Count > 0 ? 2 : 4;
    }

    if (positiveIndentSamples.length > 0) {
        const minimumIndent = Math.min(...positiveIndentSamples);
        if (minimumIndent >= 4) {
            return 4;
        }
    }

    return null;
}

export function detectUnorderedListMarker(markdown: string): UnorderedListMarker | null {
    const lines = markdown.split(/\r?\n/);
    const fencedLines = getFencedCodeLineMask(lines);

    for (let index = 0; index < lines.length; index++) {
        if (fencedLines[index]) {
            continue;
        }
        const line = lines[index];

        // Ignore thematic breaks like "***" or "- - -".
        const trimmed = line.trim();
        if (/^([*-])(?:\s*\1){2,}\s*$/.test(trimmed)) {
            continue;
        }

        const listMatch = line.match(/^\s*(?:>\s*)*([*+-])\s+/);
        if (!listMatch) {
            continue;
        }

        const marker = listMatch[1];
        if (marker === '*' || marker === '-' || marker === '+') {
            return marker;
        }
    }

    return null;
}

export function normalizeListLineTextKey(value: string): string {
    return String(value || '')
        .replace(/\u00A0/g, ' ')
        .replace(/&nbsp;|&#160;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function getMarkdownListLineInfos(markdown: string): MarkdownListLineInfo[] {
    const lines = markdown.split(/\r?\n/);
    const fencedLines = getFencedCodeLineMask(lines);
    const items: MarkdownListLineInfo[] = [];

    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        if (fencedLines[lineIndex]) {
            continue;
        }
        const line = lines[lineIndex];
        const lineWithoutBlockquotePrefix = stripLeadingBlockquotePrefix(line);

        const trimmed = lineWithoutBlockquotePrefix.trim();
        if (/^([*-])(?:\s*\1){2,}\s*$/.test(trimmed)) {
            continue;
        }

        const listMatch = line.match(/^((?:\s*>[ \t]?)*)([ \t]*)([*+-]|\d+[.)])([ \t]+)((?:\[[ xX]\][ \t]+)?)(.*)$/);
        if (!listMatch) {
            continue;
        }

        const [, blockquotePrefix, indent, _marker, _spacing, _taskPrefix, text] = listMatch;
        const textKey = normalizeListLineTextKey(text);
        items.push({
            lineIndex,
            sequenceIndex: items.length,
            blockquotePrefix,
            indentWidth: getVisualIndentWidth(indent),
            textKey,
            isEmpty: textKey === ''
        });
    }

    return items;
}

export function restorePreservedEmptyListChildIndents(markdown: string, previousMarkdown: string): string {
    if (!markdown || !previousMarkdown) {
        return markdown;
    }

    const previousItems = getMarkdownListLineInfos(previousMarkdown);
    const currentItems = getMarkdownListLineInfos(markdown);
    if (previousItems.length === 0 || currentItems.length === 0) {
        return markdown;
    }

    const previousItemsByText = new Map<string, MarkdownListLineInfo[]>();
    for (const item of previousItems) {
        if (item.isEmpty) {
            continue;
        }
        const matchingItems = previousItemsByText.get(item.textKey) || [];
        matchingItems.push(item);
        previousItemsByText.set(item.textKey, matchingItems);
    }

    const lines = markdown.split('\n');
    let changed = false;

    for (let i = 0; i < currentItems.length; i++) {
        const currentItem = currentItems[i];
        if (currentItem.isEmpty) {
            continue;
        }

        const previousMatches = previousItemsByText.get(currentItem.textKey);
        const previousItem = previousMatches ? previousMatches.shift() : undefined;
        if (!previousItem || previousItem.indentWidth <= currentItem.indentWidth) {
            continue;
        }

        const currentPreviousItem = currentItems[i - 1];
        const previousSourceItem = previousItems[previousItem.sequenceIndex - 1];
        if (
            !currentPreviousItem ||
            !currentPreviousItem.isEmpty ||
            !previousSourceItem ||
            currentPreviousItem.blockquotePrefix !== currentItem.blockquotePrefix ||
            previousSourceItem.blockquotePrefix !== previousItem.blockquotePrefix ||
            previousSourceItem.indentWidth !== currentPreviousItem.indentWidth ||
            currentPreviousItem.indentWidth >= previousItem.indentWidth
        ) {
            continue;
        }

        lines[currentItem.lineIndex] = lines[currentItem.lineIndex].replace(
            /^((?:\s*>[ \t]?)*)([ \t]*)([*+-]|\d+[.)])/,
            (_match, blockquotePrefix: string, _indent: string, marker: string) =>
                `${blockquotePrefix}${' '.repeat(previousItem.indentWidth)}${marker}`
        );
        changed = true;
    }

    return changed ? lines.join('\n') : markdown;
}
