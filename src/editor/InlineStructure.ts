import type { DominoElementLike, DominoNodeLike } from './MarkdownHtmlConverter';

const formatting = 'strong, b, em, i, del, s, strike';

function isBlock(node: DominoNodeLike | null | undefined): boolean {
    return !!node && node.nodeType === 1 &&
        /^(?:P|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|TABLE|DIV|HR)$/.test(node.nodeName);
}

/** The text node next to an inline node, inside or outside formatting. */
function adjacentText(root: DominoElementLike, node: DominoNodeLike, side: 'previousSibling' | 'nextSibling'): DominoNodeLike | null {
    while (!node[side] && node.parentNode && node.parentNode !== root && !isBlock(node.parentNode)) {
        node = node.parentNode;
    }
    let next = node[side];
    while (next?.nodeType === 1 && !/^(?:CODE|A|BR|IMG)$/.test(next.nodeName) && !isBlock(next)) {
        next = side === 'nextSibling' ? next.firstChild : next.lastChild;
    }
    return next?.nodeType === 3 ? next : null;
}

/**
 * Formatting inside an inline code, or around a link that touches a letter, is
 * lost in Markdown. Move it to the other side of the code or link.
 */
export function moveFormattingOfAtoms(root: DominoElementLike): void {
    // Inline code ends at the end of its line. The next line has its own code.
    for (const lineBreak of Array.from<DominoElementLike>(root.querySelectorAll('code > br'))) {
        const code = lineBreak.parentNode as DominoElementLike;
        if (code.parentNode?.nodeName === 'PRE') {
            continue;
        }
        const before = code.cloneNode(false);
        while (code.firstChild !== lineBreak) {
            before.appendChild(code.firstChild!);
        }
        if (before.textContent) {
            code.parentNode!.insertBefore(before, code);
        }
        code.parentNode!.insertBefore(lineBreak, code);
        if (!code.textContent && !code.firstElementChild) {
            code.remove();
        }
    }

    // Inline code holds plain text. Formatting for all of it goes around it.
    for (const code of Array.from<DominoElementLike>(root.querySelectorAll('code'))) {
        const inner = code.firstElementChild;
        if (inner && code.childNodes.length === 1 && code.parentNode?.nodeName !== 'PRE' &&
            /^(?:STRONG|B|EM|I|DEL|S|STRIKE)$/.test(inner.nodeName)) {
            code.parentNode!.insertBefore(inner, code);
            while (inner.firstChild) {
                code.appendChild(inner.firstChild);
            }
            inner.appendChild(code);
        }
    }

    // Emphasis that ends in a link cannot touch a letter: format the link's text.
    for (const element of Array.from<DominoElementLike>(root.querySelectorAll(formatting))) {
        let isEmptied = false;
        for (const [edge, side] of [['lastChild', 'nextSibling'], ['firstChild', 'previousSibling']] as const) {
            const link = element[edge] as DominoElementLike | null;
            const outside = link?.nodeName === 'A' ? adjacentText(root, element, side)?.textContent : '';
            if (!link || !outside || !(side === 'nextSibling' ? /^[\p{L}\p{N}]/u : /[\p{L}\p{N}]$/u).test(outside)) {
                continue;
            }
            const inner = element.cloneNode(false);
            while (link.firstChild) {
                inner.appendChild(link.firstChild);
            }
            link.appendChild(inner);
            element.parentNode!.insertBefore(link, side === 'nextSibling' ? element.nextSibling : element);
            isEmptied = !element.firstChild;
        }
        if (isEmptied) {
            element.remove();
        }
    }
}

/**
 * Markdown reads a URL in the text up to the next space, with any escape or
 * delimiter in it. Mark such URLs, and those that other syntax touches.
 */
function markBareUrls(root: DominoElementLike): void {
    const placeholder = 'MDW[A-Za-z0-9]{32}';
    const pattern = new RegExp('(?:(?<![a-z])(?:https?|ftp)://|(?<![^\\s*_~(])www\\.)' +
        `(?:[a-z0-9-]+\\.?)+(?:(?!${placeholder})[^\\s<])*`, 'gi');
    const visit = (parent: DominoElementLike): void => {
        for (const child of Array.from<DominoNodeLike>(parent.childNodes)) {
            if (child.nodeType === 1) {
                if (!/^(?:A|CODE|PRE)$/.test(child.nodeName) && !child.hasAttribute?.('data-mdw-math')) {
                    visit(child as DominoElementLike);
                }
                continue;
            }
            const text = child.nodeType === 3 ? child.textContent || '' : '';
            let end = 0;
            for (const match of text.matchAll(pattern)) {
                const after = text.slice(match.index! + match[0].length);
                const next = child.nextSibling;
                const isTouched = after === '' ? next?.nodeType === 1 && next.nodeName !== 'BR' && !isBlock(next)
                    : /^(?:<|MDW(?!SPACES))/.test(after);
                if (!isTouched && !/[\\`*_[\]$~]/.test(match[0])) {
                    continue;
                }
                const url = root.ownerDocument.createElement('span');
                url.setAttribute('data-mdw-bare-url', isTouched ? 'touched' : '');
                url.textContent = match[0];
                parent.insertBefore(root.ownerDocument.createTextNode(text.slice(end, match.index)), child);
                parent.insertBefore(url, child);
                end = match.index! + match[0].length;
            }
            if (end > 0) {
                child.textContent = text.slice(end);
            }
        }
    };
    visit(root);
}

/**
 * Text at the start of a line that Markdown would read as a heading, a list
 * item, or the delimiter row of a table. Turndown escapes only some of these.
 */
function escapeLineStarts(root: DominoElementLike): void {
    const isLineEdge = (node: DominoNodeLike | null): boolean => !node || node.nodeName === 'BR' || isBlock(node);
    const visit = (parent: DominoNodeLike): void => {
        for (const child of Array.from<DominoNodeLike>(parent.childNodes)) {
            if (child.nodeType === 1 && !/^(?:PRE|CODE|TABLE|H[1-6])$/.test(child.nodeName)) {
                visit(child);
            }
            const before = child.previousSibling;
            const isCheckbox = before?.nodeName === 'INPUT';
            if (child.nodeType !== 3 || !isBlock(parent) || !(isCheckbox || isLineEdge(before))) {
                continue;
            }
            const text = child.textContent || '';
            const line = isLineEdge(child.nextSibling) ? text.trimEnd() : `${text}\ufffc`;
            // Inside a paragraph, only a list that begins with 1 starts there.
            const marker = /^\s*(?:#{1,6}$|\+$|\d{1,9}(?:\.$|\)(?:\s|$)))/.exec(line);
            const isContinued = before?.nodeName === 'BR';
            const isTableRow = isContinued && /^\s*[|:][\s|:-]*-[\s|:-]*$/.test(line);
            if (!isTableRow && !(marker && !(isContinued && /^\s*\d/.test(line) && !/^\s*1[.)]/.test(line)))) {
                continue;
            }
            const at = text.search(isTableRow ? /[|:]/ : /[#+.)]/);
            const escaped = root.ownerDocument.createElement('span');
            escaped.setAttribute('data-mdw-escaped-character', '');
            escaped.textContent = text[at];
            const rest = root.ownerDocument.createTextNode(text.slice(at + 1));
            child.textContent = text.slice(0, at);
            child.parentNode!.insertBefore(escaped, child.nextSibling);
            child.parentNode!.insertBefore(rest, escaped.nextSibling);
        }
    };
    visit(root);
}

/**
 * Editing and pasting can produce inline structure that Markdown cannot
 * express. Rewrite it to structure that looks the same and can be saved.
 */
export function normalizeInlineStructure(root: DominoElementLike): void {
    const blocks = 'p, h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, pre, table, div, hr';
    const isBreak = (node: DominoNodeLike | null | undefined): node is DominoElementLike =>
        !!node && node.nodeType === 1 && node.nodeName === 'BR';
    const isBlankText = (node: DominoNodeLike | null | undefined): boolean =>
        !!node && node.nodeType === 3 && !/[^ \t\r\n]/.test(node.textContent || '');
    const significant = (node: DominoNodeLike | null | undefined, step: 'previousSibling' | 'nextSibling') => {
        while (isBlankText(node)) {
            node = node![step];
        }
        return node;
    };
    // Moves each run of inline nodes in the parent into a wrapper of its own.
    const wrapRuns = (parent: DominoElementLike, createWrapper: (first: DominoNodeLike) => DominoElementLike | null): void => {
        let wrapper: DominoElementLike | null = null;
        for (const child of Array.from<DominoNodeLike>(parent.childNodes)) {
            if (isBlock(child)) {
                wrapper = null;
            } else if (wrapper || !isBlankText(child)) {
                wrapper ??= createWrapper(child);
                if (wrapper) {
                    if (!wrapper.parentNode) {
                        parent.insertBefore(wrapper, child);
                    }
                    wrapper.appendChild(child);
                }
            }
        }
    };

    // The editor removes the space that Markdown needs after a checkbox.
    for (const checkbox of Array.from<DominoElementLike>(root.querySelectorAll('li > input, li > p > input'))) {
        const text = checkbox.nextSibling;
        if (text?.nodeType === 3) {
            text.textContent = (text.textContent || '').replace(/^ /, '');
        }
    }

    // "!" directly before a link would turn the link into an image.
    for (const link of Array.from<DominoElementLike>(root.querySelectorAll('a[href]'))) {
        const text = adjacentText(root, link, 'previousSibling');
        if (text?.nodeType === 3 && text.textContent?.endsWith('!')) {
            const escaped = root.ownerDocument.createElement('span');
            escaped.setAttribute('data-mdw-escaped-character', '');
            escaped.textContent = '!';
            text.textContent = text.textContent.slice(0, -1);
            text.parentNode!.insertBefore(escaped, text.nextSibling);
        }
    }

    moveFormattingOfAtoms(root);

    for (const element of Array.from<DominoElementLike>(root.querySelectorAll(`${formatting}, a`)).reverse()) {
        const inSame = /^(?:DEL|S|STRIKE)$/.test(element.nodeName) ? 'del, s, strike'
            : /^(?:STRONG|B)$/.test(element.nodeName) ? 'strong, b' : /^(?:EM|I)$/.test(element.nodeName) ? 'em, i' : '';
        const isBlank = !!inSame && !element.firstElementChild && isBlankText(element.firstChild) &&
            element.firstChild === element.lastChild;
        if (isBlank || (inSame && element.parentNode?.closest?.(inSame))) {
            while (element.firstChild) {
                element.parentNode!.insertBefore(element.firstChild, element);
            }
            element.remove();
            continue;
        }
        // Emphasis cannot span blocks: apply it inside each block instead.
        if (element.nodeName !== 'A' && element.querySelector(blocks)) {
            const apply = (parent: DominoElementLike): void => {
                wrapRuns(parent, () => element.cloneNode(false));
                for (const child of Array.from<DominoElementLike>(parent.children)) {
                    if (isBlock(child) && !/^(?:PRE|TABLE|HR)$/.test(child.nodeName)) {
                        apply(child);
                    }
                }
            };
            apply(element);
            while (element.firstChild) {
                element.parentNode!.insertBefore(element.firstChild, element);
            }
            element.remove();
            continue;
        }
        // An empty line ends the paragraph, and with it the formatting.
        for (const lineBreak of element.closest('td, th, h1, h2, h3, h4, h5, h6') ? []
            : Array.from<DominoNodeLike>(element.childNodes)) {
            if (!isBreak(lineBreak) || !isBreak(significant(lineBreak.nextSibling, 'nextSibling'))) {
                continue;
            }
            const before = element.cloneNode(false);
            while (element.firstChild !== lineBreak) {
                before.appendChild(element.firstChild!);
            }
            if (before.firstChild) {
                element.parentNode!.insertBefore(before, element);
            }
            element.parentNode!.insertBefore(lineBreak, element);
        }
        // Closing delimiters after a line break are read as plain text.
        while (isBreak(element.lastChild)) {
            element.parentNode!.insertBefore(element.lastChild, element.nextSibling);
        }
        while (isBreak(element.firstChild)) {
            element.parentNode!.insertBefore(element.firstChild, element);
        }
    }

    for (const item of Array.from<DominoElementLike>(root.querySelectorAll('li'))) {
        // Text after a nested list would continue the last nested item.
        wrapRuns(item, first => {
            const previous = significant(first.previousSibling, 'previousSibling');
            return previous && /^(?:UL|OL)$/.test(previous.nodeName) && !isBreak(first)
                ? item.ownerDocument.createElement('p') : null;
        });
    }

    // One break at the end of a block only gives an empty line its height. In a
    // paragraph of a list item, even the empty line would end the list.
    for (const element of Array.from<DominoElementLike>(root.querySelectorAll('p > br, li > br, div > br')).reverse()) {
        const previous = significant(element.previousSibling, 'previousSibling');
        const next = significant(element.nextSibling, 'nextSibling');
        const isFiller = previous && !isBlock(previous) && (!isBreak(previous) ||
            (element.parentNode!.nodeName === 'P' && !!element.parentNode!.closest('li')));
        if (isFiller && (!next || isBlock(next))) {
            element.remove();
        }
    }

    // A list item can begin with one empty line. More of them, or one in a
    // later paragraph, would end the item.
    for (const item of Array.from<DominoElementLike>(root.querySelectorAll('li, li > p'))) {
        let first = significant(item.firstChild, 'nextSibling');
        if (first?.nodeName === 'INPUT') {
            first = significant(first.nextSibling, 'nextSibling');
        }
        let isAllowed = item.nodeName === 'LI' || !significant(item.previousSibling, 'previousSibling');
        while (isBreak(first)) {
            const next: DominoNodeLike | null | undefined = significant(first.nextSibling, 'nextSibling');
            if (!next || isBlock(next)) {
                break;
            }
            if (!isAllowed) {
                first.remove();
            }
            isAllowed = false;
            first = next;
        }
    }

    markBareUrls(root);
    escapeLineStarts(root);
}
