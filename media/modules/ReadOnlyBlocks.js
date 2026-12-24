// @ts-nocheck
/** Blocks without editable text, which the caret enters as a whole: a table of contents, and preserved source such as raw HTML. */
export const READ_ONLY_BLOCK_SELECTOR = '[data-mdw-toc="true"], pre.mdw-opaque-source[contenteditable="false"]';

const isUi = element => element.getAttribute('data-exclude-from-markdown') === 'true' ||
    element.getAttribute('aria-hidden') === 'true' || element.classList.contains('md-table-insert-line');

/** The read-only block directly before or after a node, or null when something else is there. */
export function getReadOnlyBlockBeside(node, isBefore) {
    let sibling = node;
    while ((sibling = isBefore ? sibling.previousSibling : sibling.nextSibling)) {
        if (sibling.nodeType === 1) {
            if (isUi(sibling)) continue;
            return sibling.matches(READ_ONLY_BLOCK_SELECTOR) ? sibling : null;
        }
        if (sibling.nodeType === 3 && /[^\s\u200B\u2060\uFEFF]/.test(sibling.data)) return null;
    }
    return null;
}
