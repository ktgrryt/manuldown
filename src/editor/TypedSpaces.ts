const { createWindow } = require('@mixmark-io/domino');

const NO_BREAK_SPACE = '\u00a0';
const LINE_BREAK = '\n';
const OBJECT = '\ufffc';
const NOT_PROSE = 'PRE, BUTTON, [contenteditable="false"], [data-mdw-math], [data-mdw-opaque-source], ' +
    '[data-exclude-from-markdown], .code-block-toolbar';
const BLOCK = /^(P|DIV|LI|UL|OL|H[1-6]|TD|TH|TR|TABLE|THEAD|TBODY|BLOCKQUOTE|PRE|HR)$/;

type TextPart = { node: any; start: number; isCode: boolean };
type Block = { text: string; parts: TextPart[] };

function parse(html: string): any {
    const root = createWindow('<div id="mdw-spaces-root"></div>').document.getElementById('mdw-spaces-root');
    root.innerHTML = html;
    return root;
}

/** The text directly inside each block. Images and formulas count as one character. */
function readBlocks(root: any): Block[] {
    const blocks: Block[] = [];
    const visit = (parent: any, block: Block, isCode: boolean): void => {
        for (let node = parent.firstChild; node; node = node.nextSibling) {
            if (node.nodeType === 3) {
                block.parts.push({ node, start: block.text.length, isCode });
                block.text += node.nodeValue;
            } else if (node.nodeType !== 1 || node.nodeName === 'INPUT') {
                continue;
            } else if (node.nodeName === 'BR') {
                block.text += LINE_BREAK;
            } else if (node.nodeName === 'IMG' || node.matches(NOT_PROSE)) {
                block.text += BLOCK.test(node.nodeName) ? '' : OBJECT;
            } else if (BLOCK.test(node.nodeName)) {
                const child: Block = { text: '', parts: [] };
                blocks.push(child);
                visit(node, child, false);
            } else {
                visit(node, block, isCode || node.nodeName === 'CODE');
            }
        }
    };
    const outside: Block = { text: '', parts: [] };
    blocks.push(outside);
    visit(root, outside, false);
    return blocks;
}

/** Where `text` has a no-break space that the file already has at the same place. */
function findAuthoredSpaces(text: string, originals: string[]): Set<number> {
    const authored = new Set<number>();
    const isSame = (a: string, b: string): boolean =>
        a === b || (a === NO_BREAK_SPACE && b === ' ') || (a === ' ' && b === NO_BREAK_SPACE);
    for (const original of originals) {
        const shorter = Math.min(text.length, original.length);
        // An edit leaves the text on both sides of it as it was.
        for (let i = 0; i < shorter && isSame(text[i], original[i]); i++) {
            if (original[i] === NO_BREAK_SPACE) { authored.add(i); }
        }
        for (let i = 1; i <= shorter && isSame(text[text.length - i], original[original.length - i]); i++) {
            if (original[original.length - i] === NO_BREAK_SPACE) { authored.add(text.length - i); }
        }
    }
    return authored;
}

/**
 * While editing, the browser writes a no-break space (U+00A0) wherever HTML would not show
 * an ordinary space: at the edge of a line, and next to another space. Save those as the
 * ordinary spaces that were typed, and keep the ones the file already has.
 *
 * `markSpaces` returns text that stands for that many ordinary spaces, which HTML
 * processing would otherwise merge into one.
 */
export function restoreTypedSpaces(html: string, originalHtml: string, markSpaces: (count: number) => string): string {
    const root = parse(html);
    const originals = originalHtml
        ? readBlocks(parse(originalHtml)).map(block => block.text)
            // A no-break space on its own is the placeholder of an empty block.
            .filter(text => text.includes(NO_BREAK_SPACE) && text.trim() !== '')
        : [];
    const unchanged = new Set(originals);
    let changed = false;
    for (const { text, parts } of readBlocks(root)) {
        // A no-break space on its own is the placeholder of an empty block.
        if (!text.includes(NO_BREAK_SPACE) || text.trim() === '' || unchanged.has(text)) { continue; }
        const authored = findAuthoredSpaces(text, originals);
        for (const { node, start, isCode } of parts) {
            const value: string = node.nodeValue;
            const saved = value.replace(/[ \u00a0]+/g, (spaces, offset: number) => {
                const keeps = Array.from(spaces, (_space, index) => authored.has(start + offset + index));
                if (!Array.from(spaces).some((space, index) => space === NO_BREAK_SPACE && !keeps[index])) {
                    return spaces;
                }
                const before = text[start + offset - 1] ?? LINE_BREAK;
                const after = text[start + offset + spaces.length] ?? LINE_BREAK;
                if (!isCode && !keeps.includes(true)) {
                    if (after === LINE_BREAK) { return ''; }
                    // Markdown has no other way to keep an indent typed at the start of a line of text.
                    if (before === LINE_BREAK) { return spaces.length > 1 && after !== OBJECT ? spaces : ''; }
                }
                const isInsideText = offset > 0 && offset + spaces.length < value.length;
                // The ordinary space comes first: "1. " at the start of a line has to be escaped.
                return isInsideText && spaces.length > 1 && !keeps.includes(true)
                    ? ' ' + markSpaces(spaces.length - 1)
                    : Array.from(spaces, (space, index) => keeps[index] ? space : ' ').join('');
            });
            if (saved !== value) {
                node.nodeValue = saved;
                changed = true;
            }
        }
    }
    return changed ? root.innerHTML : html;
}
