import * as vscode from 'vscode';
import * as path from 'path';
import { Lexer, Token } from 'marked';
import TurndownService from 'turndown';
import { getNonce } from '../utils/getNonce';
import { MarkdownDocument } from './MarkdownDocument';
import {
    MAX_EDITABLE_FOOTNOTE_DEPTH,
    decodeFootnoteLabel,
    deduplicateFootnotes,
    parseFootnoteDefinition,
    serializeFootnoteDefinition,
} from './Footnotes';
import { MarkdownSourceBlock, RenderedFragments, SourceFingerprints, differsInOneWord, markdownContentMatches, markdownDisplayMatches, preserveMarkdownSource, textEditCandidates } from './MarkdownSource';
import { EmphasisBoundarySerializer } from './Emphasis';
import { protectMarkdownTocs } from './MarkdownToc';
import { normalizeInlineStructure } from './InlineStructure';
import { keepSourceLayout } from './SourceLayout';
import { SourceHistory } from './SourceHistory';
import { restoreTypedSpaces } from './TypedSpaces';
import { isCalloutFormatChange, isCalloutTypeChange, parseCallout, serializeCallout } from './Callouts';
import { formatTableHeaderComment, readTableHeaderConfigFromNode } from './TableHeaders';
import { getFencedCodeLines, getVisualIndentWidth } from './FencedCode';
import {
    detectListIndentSize,
    detectUnorderedListMarker,
    restorePreservedEmptyListChildIndents,
    UnorderedListMarker,
} from './MarkdownListIndent';

const { createWindow } = require('@mixmark-io/domino') as { createWindow: (html: string) => DominoWindowLike };

type DominoNodeListLike<T> = ArrayLike<T> & Iterable<T>;

export interface DominoNodeLike {
    nodeType: number;
    nodeName: string;
    tagName?: string;
    nodeValue: string | null;
    textContent: string | null;
    parentNode: DominoElementLike | null;
    parentElement?: DominoElementLike | null;
    previousSibling: DominoNodeLike | null;
    nextSibling: DominoNodeLike | null;
    firstChild: DominoNodeLike | null;
    lastChild: DominoNodeLike | null;
    childNodes: DominoNodeListLike<DominoNodeLike>;
    ownerDocument: DominoDocumentLike;
    hasAttribute?(name: string): boolean;
    remove(): void;
}

export interface DominoElementLike extends DominoNodeLike {
    tagName: string;
    innerHTML: string;
    outerHTML: string;
    className: string;
    id: string;
    type?: string;
    checked?: boolean;
    colSpan: number;
    rowSpan: number;
    isBlock?: boolean;
    isCode?: boolean;
    isBlank?: boolean;
    mdwHeadingNumberDotMarker?: string;
    firstElementChild?: DominoElementLike | null;
    lastElementChild?: DominoElementLike | null;
    previousElementSibling?: DominoElementLike | null;
    nextElementSibling?: DominoElementLike | null;
    children: DominoNodeListLike<DominoElementLike>;
    rows?: DominoNodeListLike<DominoElementLike>;
    cells?: DominoNodeListLike<DominoElementLike>;
    attributes?: ArrayLike<{ name: string; value: string }>;
    style?: { textAlign?: string };
    classList: {
        contains(token: string): boolean;
        add(...tokens: string[]): void;
        remove(...tokens: string[]): void;
    };
    contains(node: DominoNodeLike | null): boolean;
    getAttribute(name: string): string | null;
    setAttribute(name: string, value: string): void;
    removeAttribute(name: string): void;
    hasAttribute(name: string): boolean;
    closest(selector: string): DominoElementLike | null;
    querySelector(selector: string): DominoElementLike | null;
    querySelectorAll(selector: string): DominoNodeListLike<DominoElementLike> & { forEach(cb: (el: DominoElementLike) => void): void };
    insertBefore(newNode: DominoNodeLike, referenceNode: DominoNodeLike | null): DominoNodeLike;
    replaceChild(newChild: DominoNodeLike, oldChild: DominoNodeLike): DominoNodeLike;
    removeChild(child: DominoNodeLike): DominoNodeLike;
    appendChild(child: DominoNodeLike): DominoNodeLike;
    replaceWith(...nodes: Array<DominoNodeLike | string>): void;
    cloneNode(deep?: boolean): DominoElementLike;
}

type TurndownOptionsWithIndent = TurndownService.Options & { indent?: string };
type TurndownServiceInternal = TurndownService & { options: TurndownOptionsWithIndent };

interface DominoDocumentLike {
    body: DominoElementLike;
    createElement(tagName: string): DominoElementLike;
    createDocumentFragment(): DominoElementLike;
    createTextNode(data: string): DominoNodeLike;
    getElementById(id: string): DominoElementLike | null;
    querySelectorAll(selector: string): DominoNodeListLike<DominoElementLike> & { forEach(cb: (el: DominoElementLike) => void): void };
}

interface DominoWindowLike {
    document: DominoDocumentLike;
}

export type TrustedDocumentSources = {
    opaque: Set<string>;
    footnotes: Set<string>;
    callouts: Set<string>;
    linkTargets: Set<string>;
};

export type MarkdownConversionContext = {
    depth: number;
    calloutDepth?: number;
    trustedBodySource?: string;
    preserveSource?: boolean;
    /** Inline Markdown to reuse when the blocks themselves are written again. */
    inlineSources?: MarkdownSourceBlock[];
    trustedPlaceholders?: readonly string[];
    sessionTrustedSources?: TrustedDocumentSources;
};

/**
 * Whether a backslash cannot make this line break, because the paragraph ends
 * after it. Two other breaks in a row are saved as a blank line, which ends it.
 */
function isBreakBeforeParagraphEnd(node: DominoNodeLike): boolean {
    const inlineParent = /^(?:A|B|DEL|EM|I|S|SPAN|STRIKE|STRONG)$/;
    for (let current: DominoNodeLike | null = node; current; current = current.parentNode) {
        for (let next = current.nextSibling; next; next = next.nextSibling) {
            if (next.nodeName === 'BR' && (next as DominoElementLike).getAttribute('data-mdw-break-prefix') !== '5c') {
                return true;
            }
            if (/^(?:UL|OL|P|DIV|PRE|BLOCKQUOTE|TABLE|H[1-6])$/.test(next.nodeName)) {
                return true;
            }
            const isObject = next.nodeType === 1 && next.nodeName !== 'BR' &&
                (/^(?:IMG|INPUT)$/.test(next.nodeName) || !!(next as DominoElementLike).querySelector('img, input'));
            if (isObject || /[^\s\u200B\u2060\uFEFF]/.test(next.textContent || '')) {
                return false;
            }
        }
        if (!current.parentNode || !inlineParent.test(current.parentNode.nodeName)) {
            return true;
        }
    }
    return true;
}

function imageReferenceLabel(node: DominoElementLike): string | undefined {
    const label = node.getAttribute('data-mdw-reference-label')?.replace(/\s+/g, ' ');
    // Only serialize a single Markdown label, including escaped brackets.
    return label && /^(?:\\.|[^\\\[\]])+$/.test(label) ? label : undefined;
}

export class MarkdownHtmlConverter {
    private static readonly maxInternalHeadingMarkerLength = 1024;
    private static readonly maxInternalListIndent = 1024;
    private static readonly maxSessionTrustedSourcesPerKind = 2000;
    private _turndownService?: TurndownService;
    public get turndownService(): TurndownService {
        if (!this._turndownService) {
            this.initializeTurndownService();
        }
        return this._turndownService!;
    }
    private currentListIndent = '  ';
    public readonly sessionTrustedSources = new Map<string, TrustedDocumentSources>();
    /** By the address of the file. */
    public readonly sourceHistories = new Map<string, SourceHistory>();
    private nestedConverter?: MarkdownHtmlConverter;
    private currentEmptyListItemMarker: string | null = null;
    private currentMathBlockFenceInfo: string | null = null;
    private currentFrontMatterFenceInfo: string | null = null;
    // Text of the document being converted by htmlToMarkdown (see escapeHtmlLikeText).
    private currentConversionDocumentText: string | null = null;
    private currentEmphasisSerializer: EmphasisBoundarySerializer | null = null;
    private sourceCache: {
        text: string; html: string; blocks?: MarkdownSourceBlock[];
        literalSpellings?: Array<{ escaped: string; original: string }>;
    } | undefined;

    private readonly convertedRegions = new Map<string, string>();
    /** The file that they were written for. */
    private convertedRegionsText = '';
    private readonly renderedFragments: RenderedFragments = { context: '', html: new Map() };
    private readonly sourceFingerprints = new SourceFingerprints();

    private initializeTurndownService(): void {
        // Initialize Turndown service with proper settings for nested lists
        this._turndownService = new TurndownService({
            headingStyle: 'atx',
            hr: '---',
            bulletListMarker: this.getDefaultUnorderedListMarker(),
            codeBlockStyle: 'fenced',
            emDelimiter: '*',
            strongDelimiter: '**',
            // Default nested-list indentation (updated per document on save).
            blankReplacement: (content: string, node: DominoElementLike, options: TurndownOptionsWithIndent) => {
                // An empty label is valid Markdown and can already exist in a
                // document. Unlinking is an explicit editing command.
                if (node.nodeName === 'A' && node.hasAttribute('href')) {
                    return this.serializeMarkdownLink('', node);
                }
                // An empty list item is still an item. Keep its marker so the
                // list neither loses the item nor, when ordered, splits in two.
                if (node.nodeName === 'LI') {
                    const parent = node.parentNode;
                    const prefix = this.getListItemPrefix(node, options?.bulletListMarker || '-');
                    // As in the listItem rule, a nested empty item keeps "&nbsp;".
                    const isNested = !!(parent && parent.parentNode && parent.parentNode.nodeName === 'LI');
                    return prefix + (isNested ? '&nbsp;' : '') + (node.nextSibling ? '\n' : '');
                }
                if (/^(?:UL|OL)$/.test(node.nodeName) && content.trim()) {
                    return `\n\n${content}\n\n`;
                }
                return node.isBlock ? '\n\n' : '';
            }
        });
        const highlightCodeBlockPattern = /highlight-(?:text|source)-([a-z0-9]+)/;
        this.turndownService.addRule('highlightedCodeBlock', {
            filter: (node: DominoElementLike) => {
                const firstChild = node.firstChild;
                return !!(
                    node.nodeName === 'DIV' &&
                    typeof node.className === 'string' &&
                    highlightCodeBlockPattern.test(node.className) &&
                    firstChild &&
                    firstChild.nodeName === 'PRE'
                );
            },
            replacement: (_content: string, node: DominoElementLike, options: TurndownOptionsWithIndent) => {
                const className = typeof node.className === 'string' ? node.className : '';
                const language = (className.match(highlightCodeBlockPattern) || [null, ''])[1];
                const code = String(node.firstChild?.textContent || '');
                const fenceChar = String(options?.fence || '```').charAt(0) || '`';
                const fencePattern = fenceChar === '~' ? /~+/g : /`+/g;
                let longestRun = 0;
                for (const match of code.matchAll(fencePattern)) {
                    if (match[0].length > longestRun) {
                        longestRun = match[0].length;
                    }
                }
                const fence = fenceChar.repeat(Math.max(3, longestRun + 1));
                return `\n\n${fence}${language}\n${code}\n${fence}\n\n`;
            }
        });
        // Marked puts a loose task item's checkbox in its first paragraph.
        this.turndownService.addRule('taskListCheckbox', {
            filter: (node: DominoElementLike) => node.nodeName === 'INPUT' && node.type === 'checkbox' && (
                node.parentNode?.nodeName === 'LI' ||
                (node.parentNode?.nodeName === 'P' && node.parentNode.parentNode?.nodeName === 'LI' &&
                    node.parentNode.parentNode.firstElementChild === node.parentNode)
            ),
            replacement: (_content: string, node: DominoElementLike) => (node.checked ? '[x]' : '[ ]') + ' '
        });

        this.turndownService.addRule('tableCellCheckbox', {
            filter: (node: DominoElementLike) => node.nodeName === 'INPUT' && node.type === 'checkbox' &&
                typeof node.closest === 'function' && !!node.closest('td, th'),
            replacement: (_content: string, node: DominoElementLike) => (node.checked ? '[x]' : '[ ]')
        });

        // Handle strikethrough tags produced by execCommand and markdown conversions
        this.turndownService.addRule('legacyStrikethrough', {
            filter: ['del', 's', 'strike'],
            replacement: function (content: string) {
                return content.trim()
                    ? provider.currentEmphasisSerializer?.wrap(content, '~~') ?? `~~${content}~~`
                    : content;
            }
        });

        // Escape literal text, including actual backslashes. Intraword
        // underscores cannot delimit emphasis and need no extra backslash.
        // A placeholder stands for other syntax, so it is not part of a word.
        const originalEscape = this.turndownService.escape;
        this.turndownService.escape = function (text: string) {
            const escaped = originalEscape.call(this, text);
            return provider.escapeHtmlLikeText(escaped
                .replace(/\$/g, '\\$')
                // Turndown has already escaped the first of three at the start.
                .replace(/^\\(?=~~~)/, '')
                .replace(/~/g, '\\~')
                .replace(/(?<=[\p{L}\p{N}])(?<!MDW[A-Za-z0-9]{32,}END)\\_(?=[\p{L}\p{N}])(?!MDW[A-Za-z0-9]{32})/gu, '_')
                .replace(/(?<=\s)\\_(?=\s)/gu, '_'));
        };

        // Override nested-list indentation width (updated dynamically on save).
        (this.turndownService as TurndownServiceInternal).options.indent = this.currentListIndent;

        this.turndownService.addRule('lineBreak', {
            filter: 'br',
            replacement: function (_content: string, node: DominoElementLike) {
                if (node && typeof node.closest === 'function' && node.closest('td, th')) {
                    return '<br>';
                }
                if (node && typeof node.closest === 'function' && node.closest('h1, h2, h3, h4, h5, h6')) {
                    return '  \n';
                }
                const hasEncodedPrefix = !!(
                    node &&
                    typeof node.hasAttribute === 'function' &&
                    node.hasAttribute('data-mdw-break-prefix')
                );
                if (hasEncodedPrefix) {
                    const encodedPrefix = node.getAttribute('data-mdw-break-prefix');
                    if (typeof encodedPrefix === 'string' && /^(?:[0-9a-f]{2})*$/i.test(encodedPrefix)) {
                        const decodedPrefix = Buffer.from(encodedPrefix, 'hex').toString('utf8');
                        if (decodedPrefix === '\\' && isBreakBeforeParagraphEnd(node)) {
                            // There the backslash would be literal text.
                            return '  \n';
                        }
                        if (/^(?:\\| {2,}|)$/.test(decodedPrefix)) {
                            return `${decodedPrefix}\n`;
                        }
                    }
                }
                const isSoftBreak = !!(
                    node &&
                    typeof node.getAttribute === 'function' &&
                    node.getAttribute('data-mdw-soft-break') === 'true'
                );
                return isSoftBreak ? '\n' : '  \n';
            }
        });

        // "- ---" is a rule itself, and "---" below an empty first line can
        // read as the underline of a heading.
        this.turndownService.addRule('ruleStartingListItem', {
            filter: (node: DominoElementLike) => {
                if (node.nodeName !== 'HR' || node.parentNode?.nodeName !== 'LI') { return false; }
                for (let before = node.previousSibling; before; before = before.previousSibling) {
                    if ((before.textContent || '').trim() !== '' || before.nodeName === 'IMG' || before.nodeName === 'INPUT' ||
                        (before.nodeType === 1 && (before as DominoElementLike).querySelector('img, input, hr, table'))) { return false; }
                }
                return true;
            },
            replacement: () => '\n\n___\n\n'
        });

        this.turndownService.addRule('atxHeading', {
            filter: (node: DominoElementLike) => {
                if (!/^H[1-6]$/.test(node.nodeName)) {
                    return false;
                }
                // Turndown escapes each text node as though it could start a
                // list. An ATX heading's # prefix already prevents that. Protect
                // only these periods before escaping; code and URLs stay intact.
                const marker = this.createPlaceholderNamespace(node.outerHTML, 'HEADING_NUMBER_DOT');
                const protectNumberDots = (parent: DominoNodeLike): void => {
                    for (const child of parent.childNodes) {
                        if (child.nodeType === 3 && child.nodeValue !== null) {
                            child.nodeValue = child.nodeValue.replace(/^(\d+)\. /, `$1${marker} `);
                        } else if (child.nodeType === 1 && child.nodeName !== 'CODE') {
                            protectNumberDots(child);
                        }
                    }
                };
                protectNumberDots(node);
                node.mdwHeadingNumberDotMarker = marker;
                return true;
            },
            replacement: (content: string, node: DominoElementLike) => {
                const prefix = '#'.repeat(Number(node.nodeName.slice(1)));
                const headingMarker = node.mdwHeadingNumberDotMarker;
                const headingContent = (headingMarker ? content.split(headingMarker).join('.') : content)
                    .replace(/[ \t]*\r?\n[ \t]*/g, '<br>')
                    // "#" after a space at the end would close the heading.
                    .replace(/(^|[ \t])(#+[ \t]*)$/, '$1\\$2');
                return `\n\n${prefix} ${headingContent}\n\n`;
            }
        });

        this.turndownService.addRule('setextHeading', {
            filter: function (node: DominoElementLike) {
                return !!(
                    node &&
                    (node.nodeName === 'H1' || node.nodeName === 'H2') &&
                    typeof node.getAttribute === 'function' &&
                    node.getAttribute('data-mdw-heading-style') === 'setext'
                );
            },
            replacement: function (content: string, node: DominoElementLike) {
                const level = node.nodeName === 'H1' ? 1 : 2;
                const marker = level === 1 ? '=' : '-';
                const requestedLength = Number(node.getAttribute('data-mdw-heading-marker-length'));
                const markerLength = Number.isSafeInteger(requestedLength) && requestedLength > 0
                    ? Math.min(
                        requestedLength,
                        MarkdownHtmlConverter.maxInternalHeadingMarkerLength
                    )
                    : 3;
                const normalizedContent = content.trim();
                if (!normalizedContent) {
                    return `\n\n${'#'.repeat(level)} \n\n`;
                }
                if (normalizedContent.includes('\n')) {
                    const singleLineContent = normalizedContent.replace(/[ \t]*\r?\n[ \t]*/g, '<br>');
                    return `\n\n${'#'.repeat(level)} ${singleLineContent}\n\n`;
                }
                return `\n\n${normalizedContent}\n${marker.repeat(markerLength)}\n\n`;
            }
        });

        const provider = this;
        for (const [name, tags, delimiter] of [
            ['strong', ['strong', 'b'], '**'],
            ['emphasis', ['em', 'i'], '*'],
        ] as const) {
            this.turndownService.addRule(name, {
                filter: [...tags],
                replacement: (content: string) => {
                    if (!content.trim()) {
                        return '';
                    }
                    return provider.currentEmphasisSerializer?.wrap(content, delimiter) ??
                        delimiter + content + delimiter;
                }
            });
        }
        this.turndownService.addRule('escapedCharacter', {
            filter: (node: DominoElementLike) => node.nodeName === 'SPAN' &&
                node.hasAttribute('data-mdw-escaped-character') && /^[`*_{}\[\]()#+.!|>~:-]$/.test(node.textContent || ''),
            replacement: (_content: string, node: DominoElementLike) => '\\' + node.textContent
        });
        this.turndownService.addRule('bareUrl', {
            filter: (node: DominoElementLike) => node.nodeName === 'SPAN' && node.hasAttribute('data-mdw-bare-url') &&
                /^[^\s<>]+$/.test(node.textContent || ''),
            replacement: (_content: string, node: DominoElementLike) => {
                const url = node.textContent || '';
                const escaped = this.turndownService.escape(url);
                if (node.getAttribute('data-mdw-bare-url') === 'touched') {
                    return /^www\./i.test(url) ? `[${escaped}](http://${url.replace(/([\\()])/g, '\\$1')})` : `<${url}>`;
                }
                const visible = (tokens: Token[]): string => tokens.map(token =>
                    'tokens' in token && token.tokens ? visible(token.tokens) : 'text' in token ? token.text : token.raw).join('');
                const literal = this.escapeHtmlLikeText(url);
                return literal === url && visible(Lexer.lexInline(url)) === url ? url : escaped;
            }
        });
        // A formula's text is TeX, not prose: write it without Markdown escapes.
        this.turndownService.addRule('math', {
            filter: (node: DominoElementLike) => node.nodeName === 'SPAN' && node.hasAttribute('data-mdw-math'),
            replacement: (_content: string, node: DominoElementLike) =>
                provider.serializeInlineMath(node.textContent || '', node.getAttribute('data-mdw-math') === 'display')
        });
        this.turndownService.addRule('image', {
            filter: 'img',
            replacement: (_content: string, node: DominoElementLike) => {
                const src = String(node.getAttribute('src') || '');
                const alt = String(node.getAttribute('alt') || '')
                    .replace(/[\r\n]+/g, ' ')
                    .replace(/([\\[\]])/g, '\\$1');
                const reference = imageReferenceLabel(node);
                if (reference) { return `![${alt}][${reference}]`; }
                const title = String(node.getAttribute('title') || '')
                    .replace(/[\r\n]+/g, ' ')
                    .replace(/([\\"])/g, '\\$1');
                const destination = src.replace(/[\s<>]/g, character => encodeURIComponent(character))
                    .replace(/([\\()])/g, '\\$1');
                return src ? `![${alt}](${destination}${title ? ` "${title}"` : ''})` : '';
            }
        });
        this.turndownService.addRule('inlineLink', {
            filter: (node: DominoElementLike) => node.nodeName === 'A' && node.hasAttribute('href'),
            replacement: (content: string, node: DominoElementLike) => this.serializeMarkdownLink(content, node)
        });
        // External tables often have TDs in their first row, or no rows at
        // all, so convert every table rather than keeping headerless tables
        // as raw HTML (which reopens as read-only source).
        this.turndownService.addRule('tableSection', {
            filter: ['thead', 'tbody', 'tfoot'],
            replacement: (content: string) => content
        });
        this.turndownService.addRule('table', {
            filter: 'table',
            replacement: (content: string, node: DominoElementLike) => {
                const trimmed = content.trim();
                if (!trimmed) {
                    return '';
                }
                const headerComment = formatTableHeaderComment(readTableHeaderConfigFromNode(node));
                return `\n\n${headerComment ? `${headerComment}\n` : ''}${trimmed}\n\n`;
            }
        });
        this.turndownService.addRule('tableRow', {
            filter: 'tr',
            replacement: (content: string, node: DominoElementLike) => {
                const cells = Array.from<DominoElementLike>(node.cells || []);
                if (cells.length === 0) {
                    return '';
                }
                const table = node.closest('table');
                const firstRow = table?.rows?.[0] === node;
                const alignment: Record<string, string> = Object.assign(Object.create(null), {
                    left: ':--',
                    center: ':-:',
                    right: '--:',
                });
                const border = firstRow
                    ? '\n| ' + cells.map(cell => {
                        const align = cell.getAttribute('align') || '';
                        return (Object.prototype.hasOwnProperty.call(alignment, align) ? alignment[align] : null) || '---';
                    }).join(' | ') + ' |'
                    : '';
                return '\n' + content.trim() + border;
            }
        });
        this.turndownService.addRule('tableCell', {
            filter: ['th', 'td'],
            replacement: function (content: string, node: DominoElementLike) {
                const textAlign = node.style?.textAlign;
                if (textAlign && ['left', 'center', 'right'].includes(textAlign)) {
                    node.setAttribute('align', textAlign);
                }
                const index = Array.prototype.indexOf.call(node.parentNode?.cells || [], node);
                const prefix = index === 0 ? '| ' : ' ';
                const cellContent = provider.serializeTableCellForMarkdown(node, content);
                return prefix + cellContent + ' |';
            }
        });

        // Add custom rule for list items to keep nested-list indentation stable.
        this.turndownService.addRule('listItem', {
            filter: 'li',
            replacement: function (content: string, node: DominoElementLike, options: TurndownOptionsWithIndent) {
                // Get direct text content (excluding nested lists)
                let directText = '';
                // An image or checkbox has no text, but an item holding one is not empty.
                let hasDirectImage = false;
                let hasDirectCheckbox = false;
                for (let child of node.childNodes) {
                    if (child.nodeType === 3) { // TEXT_NODE
                        directText += child.textContent;
                    } else if (child.nodeType === 1) { // ELEMENT_NODE
                        const elementChild = child as DominoElementLike;
                        const tagName = elementChild.tagName;
                        if (tagName !== 'UL' && tagName !== 'OL') {
                            directText += elementChild.textContent;
                            if (tagName === 'IMG' || elementChild.querySelector('img')) {
                                hasDirectImage = true;
                            }
                            if ((tagName === 'INPUT' && elementChild.type === 'checkbox') ||
                                (tagName === 'P' && elementChild === node.firstElementChild &&
                                    elementChild.firstElementChild?.tagName === 'INPUT' &&
                                    elementChild.firstElementChild.type === 'checkbox')) {
                                hasDirectCheckbox = true;
                            }
                        }
                    }
                }

                // Check if this is an empty list item with nested lists.
                // Turndown's DOM returns undefined, not null, when nothing matches.
                const hasNestedList = !!node.querySelector('ul, ol');
                // Check for &nbsp; which indicates a preserved empty list item
                const hasNbsp = directText.includes('\u00A0');
                const isEmptyWithNestedList = hasNestedList && !hasDirectImage && !hasDirectCheckbox && directText.trim() === '';
                const isPreservedEmptyWithNestedList = hasNestedList && !hasDirectImage && !hasDirectCheckbox && hasNbsp && directText.replace(/\u00A0/g, '').trim() === '';
                const isIndependentIndentWrapper = !!(
                    node &&
                    typeof node.getAttribute === 'function' &&
                    node.getAttribute('data-mdw-indent-wrapper') === 'true' &&
                    hasNestedList &&
                    !hasDirectImage &&
                    !hasDirectCheckbox &&
                    directText.replace(/\u00A0/g, '').trim() === ''
                );
                const getSourceIndent = (element: DominoElementLike | null): number | null => {
                    if (!element || typeof element.getAttribute !== 'function') {
                        return null;
                    }
                    const rawValue = element.getAttribute('data-mdw-source-indent');
                    if (rawValue === null || rawValue === undefined || rawValue === '') {
                        return null;
                    }
                    const parsed = Number(rawValue);
                    return Number.isSafeInteger(parsed) &&
                        parsed >= 0 &&
                        parsed <= MarkdownHtmlConverter.maxInternalListIndent
                        ? parsed
                        : null;
                };
                const findSourceIndentInListItem = (element: DominoElementLike | null): number | null => {
                    const ownIndent = getSourceIndent(element);
                    if (ownIndent !== null) {
                        return ownIndent;
                    }
                    const children = Array.prototype.slice.call(element?.children || []);
                    for (const child of children) {
                        const tagName = child.tagName || child.nodeName;
                        if (tagName !== 'UL' && tagName !== 'OL') {
                            continue;
                        }
                        const listItems = Array.prototype.slice.call(child.children || []);
                        for (const listItem of listItems) {
                            if ((listItem.tagName || listItem.nodeName) !== 'LI') {
                                continue;
                            }
                            const nestedIndent = findSourceIndentInListItem(listItem);
                            if (nestedIndent !== null) {
                                return nestedIndent;
                            }
                        }
                    }
                    return null;
                };
                const getFirstLineIndentWidth = (value: string): number => {
                    const lines = String(value || '').split('\n');
                    for (const line of lines) {
                        if (line.trim() === '') {
                            continue;
                        }
                        const indentMatch = line.match(/^([ \t]*)/);
                        return getVisualIndentWidth(indentMatch ? indentMatch[1] : '');
                    }
                    return 0;
                };
                const inferSourceIndentFromAncestors = (element: DominoElementLike | null): number | null => {
                    if (!element) {
                        return null;
                    }

                    const indentUnit = Math.max(1, getVisualIndentWidth(provider.currentListIndent));
                    let listLevelsFromSourceAncestor = 0;
                    let currentList = element.parentNode;

                    while (currentList) {
                        const listTagName = currentList.tagName || currentList.nodeName;
                        if (listTagName !== 'UL' && listTagName !== 'OL') {
                            currentList = currentList.parentNode;
                            continue;
                        }

                        const parentItem = currentList.parentNode;
                        if (!parentItem || (parentItem.tagName || parentItem.nodeName) !== 'LI') {
                            return listLevelsFromSourceAncestor * indentUnit;
                        }

                        listLevelsFromSourceAncestor++;
                        const parentSourceIndent = getSourceIndent(parentItem);
                        if (parentSourceIndent !== null) {
                            return parentSourceIndent + (listLevelsFromSourceAncestor * indentUnit);
                        }

                        currentList = parentItem.parentNode;
                    }

                    return null;
                };
                const getNestedContentIndent = (nestedContent: string): string => {
                    // "1. " needs a wider indent for its nested list than "- ".
                    const ownIndent = ' '.repeat(Math.max(getVisualIndentWidth(provider.currentListIndent),
                        provider.getListItemPrefix(node, options.bulletListMarker || '*').length));
                    const parentSourceIndent = getSourceIndent(node) ?? inferSourceIndentFromAncestors(node);
                    if (parentSourceIndent === null) {
                        return ownIndent;
                    }

                    const nestedLists = Array.prototype.slice.call(node.children || []).filter((child: DominoElementLike) => {
                        const tagName = child.tagName || child.nodeName;
                        return tagName === 'UL' || tagName === 'OL';
                    });
                    for (const nestedList of nestedLists) {
                        const listItems = Array.prototype.slice.call(nestedList.children || []);
                        for (const listItem of listItems) {
                            if ((listItem.tagName || listItem.nodeName) !== 'LI') {
                                continue;
                            }
                            const childSourceIndent = findSourceIndentInListItem(listItem);
                            if (childSourceIndent !== null && childSourceIndent > parentSourceIndent) {
                                const targetRelativeIndent = childSourceIndent - parentSourceIndent;
                                const existingRelativeIndent = getFirstLineIndentWidth(nestedContent);
                                return ' '.repeat(Math.max(0, targetRelativeIndent - existingRelativeIndent));
                            }
                        }
                    }
                    return ownIndent;
                };

                // Check if this list item contains a checkbox (task list item)
                const hasCheckbox = !!node.querySelector('input[type="checkbox"]');

                // Check if this is a completely empty list item (no nested lists, just &nbsp; or empty)
                // Checkbox items are not considered "completely empty" even if they have no text
                const hasBlockWithoutText = Array.prototype.some.call(node.children, (child: DominoElementLike) =>
                    child.tagName === 'HR' || child.tagName === 'TABLE');
                const isCompletelyEmpty = !hasCheckbox && !hasNestedList && !hasDirectImage && !hasBlockWithoutText && (directText.trim() === '' || directText.trim() === '\u00A0');
                const isNestedListItem = node.parentNode && node.parentNode.parentNode && node.parentNode.parentNode.nodeName === 'LI';

                const replaceTrailingNewlines = (value: string): string => {
                    let end = value.length;
                    while (end > 0 && value.charCodeAt(end - 1) === 10) {
                        end--;
                    }
                    return end === value.length ? value : value.slice(0, end) + '\n';
                };
                if (isIndependentIndentWrapper) {
                    content = replaceTrailingNewlines(content.replace(/^\n+/, ''))
                        .replace(/^(?=.)/gm, provider.currentListIndent);

                    return content + (node.nextSibling && !content.endsWith('\n') ? '\n' : '');
                } else if (isPreservedEmptyWithNestedList || isEmptyWithNestedList) {
                    // Preserved empty list item with nested list: <li>&nbsp;<ul><li>c</li></ul></li>
                    // This is intentionally created by the user (e.g., after backspace)
                    // Use a special marker that will be replaced with &nbsp; later
                    content = replaceTrailingNewlines(content.replace(/^\n+/, '')); // replace trailing newlines with just a single one

                    const contentLines = content.split('\n');
                    while (
                        contentLines.length > 0 &&
                        contentLines[0].replace(/&nbsp;/gi, '').replace(/\u00A0/g, '').trim() === ''
                    ) {
                        contentLines.shift();
                    }
                    content = contentLines.join('\n');
                    content = content.replace(/^(?=.)/gm, getNestedContentIndent(content)); // indent nested content

                    const prefix = provider.getListItemPrefix(node, options.bulletListMarker || '*');

                    // Return marker with special placeholder, then the nested content
                    if (!provider.currentEmptyListItemMarker) {
                        throw new Error('Empty list item marker is not initialized');
                    }
                    return prefix + provider.currentEmptyListItemMarker + '\n' + content + (node.nextSibling && !/\n$/.test(content) ? '\n' : '');
                } else if (isCompletelyEmpty) {
                    // Completely empty list item - use &nbsp; for nested items to avoid heading parse
                    content = isNestedListItem ? '&nbsp;' : '';
                }

                const prefix = provider.getListItemPrefix(node, options.bulletListMarker || '*');
                const parent = node.parentNode;

                if (!isCompletelyEmpty) {
                    // Normal list item processing
                    // Continuation lines (nested lists, further paragraphs) must reach
                    // the item's content column, which is wider than the indent unit
                    // for ordered markers such as "1. " or "10. ".
                    const firstContent = Array.from<DominoNodeLike>(node.childNodes).find(child =>
                        child.nodeType === 3 ? (child.textContent || '').trim() !== '' :
                            child.nodeType === 1 && child.nodeName !== 'INPUT');
                    // A fence on the marker line has no extra indentation of
                    // its own. Indent its body by exactly the marker's width,
                    // otherwise the extra columns become literal code spaces.
                    const continuationIndent = firstContent?.nodeName === 'PRE'
                        ? ' '.repeat(prefix.length)
                        : getVisualIndentWidth(provider.currentListIndent) >= prefix.length
                        ? provider.currentListIndent
                        : ' '.repeat(prefix.length);
                    content = replaceTrailingNewlines(content.replace(/^\n+/, ''))
                        // Indent only non-empty lines. An indentation-only line after
                        // a paragraph would be read back as an extra blank line.
                        .replace(/\n(?=[^\n])/g, `\n${continuationIndent}`)
                        // Spaces of a break on the marker line would count as indentation.
                        .replace(/^ +(?=\n)/, '');
                }

                const loose = Array.prototype.some.call(parent?.children || [], (item: DominoElementLike) =>
                    item.getAttribute('data-mdw-loose') === 'true' || Array.prototype.some.call(item.children, (child: DominoElementLike) => child.nodeName === 'P'));
                return prefix + content + (node.nextSibling ? (loose ? '\n\n' : /\n$/.test(content) ? '' : '\n') : '');
            }
        });

        // Add custom rule for inline code
        this.turndownService.addRule('inlineCode', {
            filter: function (node: DominoElementLike) {
                return (
                    node.nodeName === 'CODE' &&
                    (!node.parentNode || node.parentNode.nodeName !== 'PRE')
                );
            },
            replacement: function (_content: string, node: DominoElementLike) {
                const encodedWhitespace = node?.getAttribute?.('data-mdw-code-whitespace');
                const encodedLeading = node?.getAttribute?.('data-mdw-code-leading');
                const encodedTrailing = node?.getAttribute?.('data-mdw-code-trailing');
                const decodeHex = (value: string | null | undefined): string =>
                    value && /^[0-9a-f]+$/i.test(value)
                        ? Buffer.from(value, 'hex').toString('utf8')
                        : '';
                const rawContent = encodedWhitespace
                    ? decodeHex(encodedWhitespace)
                    : `${decodeHex(encodedLeading)}${String(node?.textContent || '')}${decodeHex(encodedTrailing)}`;
                const longestBacktickRun = Math.max(
                    0,
                    ...Array.from(rawContent.matchAll(/`+/g), (match) => match[0].length)
                );
                const fence = '`'.repeat(Math.max(1, longestBacktickRun + 1));
                const needsPadding = rawContent.startsWith('`') ||
                    rawContent.endsWith('`') ||
                    (
                        rawContent.trim() !== '' &&
                        rawContent.startsWith(' ') &&
                        rawContent.endsWith(' ')
                    );
                const padding = needsPadding ? ' ' : '';
                return `${fence}${padding}${rawContent}${padding}${fence}`;
            }
        });

        // Override the default fenced code block rule to preserve empty code blocks
        this.turndownService.addRule('fencedCodeBlock', {
            filter: function (node: DominoElementLike, options: TurndownOptionsWithIndent) {
                return (
                    options.codeBlockStyle === 'fenced' &&
                    node.nodeName === 'PRE' &&
                    typeof node.querySelector === 'function' &&
                    !!node.querySelector('code')
                );
            },
            replacement: function (content: string, node: DominoElementLike, options: TurndownOptionsWithIndent) {
                const codeNode = node.querySelector('code');
                if (!codeNode) {
                    return '';
                }
                const className = codeNode.getAttribute('class') || '';
                const matches = className.match(/(?:^|\s)language-([^\s]+)/);
                const language = matches ? matches[1] : '';

                // contenteditable may encode visual newlines as BR/DIV/P. Reading
                // textContent directly would concatenate those lines.
                const serializeCodeNode = (currentNode: DominoNodeLike): string => {
                    if (!currentNode) {
                        return '';
                    }
                    if (currentNode.nodeType === 3) {
                        return currentNode.textContent || '';
                    }
                    if (currentNode.nodeType !== 1) {
                        return '';
                    }
                    const tagName = String(currentNode.tagName || currentNode.nodeName || '').toUpperCase();
                    if (tagName === 'BR') {
                        return '\n';
                    }

                    let text = '';
                    const children = Array.prototype.slice.call(currentNode.childNodes || []);
                    for (const child of children) {
                        const childTagName = child && child.nodeType === 1
                            ? String(child.tagName || child.nodeName || '').toUpperCase()
                            : '';
                        const isLineContainer = childTagName === 'DIV' || childTagName === 'P';
                        if (isLineContainer && text !== '' && !text.endsWith('\n')) {
                            text += '\n';
                        }
                        text += serializeCodeNode(child);
                    }
                    if ((tagName === 'DIV' || tagName === 'P') && !text.endsWith('\n')) {
                        text += '\n';
                    }
                    return text;
                };
                const encodedWhitespace = codeNode.getAttribute('data-mdw-whitespace-code');
                const code = encodedWhitespace && /^[0-9a-f]+$/i.test(encodedWhitespace)
                    ? Buffer.from(encodedWhitespace, 'hex').toString('utf8')
                    : serializeCodeNode(codeNode);

                // Preserve the code as-is, but ensure proper formatting
                let codeContent = code;
                if (code === '') {
                    // Empty code block - add a newline to preserve it
                    codeContent = '\n';
                } else {
                    // Ensure code ends with a newline if it doesn't already
                    // This ensures the closing ``` appears on its own line
                    if (!codeContent.endsWith('\n')) {
                        codeContent += '\n';
                    }
                }

                const longestBacktickRun = Math.max(
                    0,
                    ...Array.from(codeContent.matchAll(/`+/g), (match) => match[0].length)
                );
                const storedInfo = String(codeNode.getAttribute('data-mdw-code-info') || '');
                const longestTildeRun = Math.max(0, ...Array.from(codeContent.matchAll(/~+/g), match => match[0].length));
                const fence = (storedInfo.includes('`') || language.includes('`'))
                    ? '~'.repeat(Math.max(3, longestTildeRun + 1))
                    : '`'.repeat(Math.max(3, longestBacktickRun + 1));
                const frontMatterInfo = provider.currentFrontMatterFenceInfo;
                const frontMatterFormat = typeof node.getAttribute === 'function'
                    ? node.getAttribute('data-mdw-front-matter')
                    : null;
                if (
                    frontMatterInfo &&
                    (frontMatterFormat === 'yaml' || frontMatterFormat === 'toml') &&
                    provider.canWriteFrontMatterBlock(frontMatterFormat, code)
                ) {
                    const closeStyle = node.getAttribute('data-mdw-front-matter-close') === '...' ? 'DOTS' : 'DASH';
                    const variant = frontMatterFormat === 'toml' ? 'TOML_PLUS' : `YAML_${closeStyle}`;
                    const body = code === '' || code === '\n' ? '' : codeContent;
                    return '\n\n' + fence + frontMatterInfo + '_' + variant + '\n' + body + fence + '\n\n';
                }
                const mathBlockInfo = provider.currentMathBlockFenceInfo;
                if (
                    mathBlockInfo &&
                    language === 'math' &&
                    codeNode.getAttribute('data-mdw-math-delimiter') === '$$' &&
                    provider.canWriteDollarMathBlock(code)
                ) {
                    // Write a fence for now, so the line-based cleanup after
                    // Turndown leaves the TeX alone. restoreDollarMathBlocks
                    // turns it back into "$$" delimiters.
                    const body = code.trim() === '' ? '' : codeContent;
                    return '\n\n' + fence + mathBlockInfo + '\n' + body + fence + '\n\n';
                }
                // Keep the rest of the fence's info string (e.g. title="a.js")
                // while the language is unchanged. A backtick fence's info
                // string cannot hold backticks or line breaks.
                const codeInfo = String(codeNode.getAttribute('data-mdw-code-info') || '')
                    .replace(/[\r\n]/g, '')
                    .trim();
                const infoString = language && codeInfo.split(/\s+/)[0] === language
                    ? codeInfo
                    : language;
                // Format: \n\n```language\ncodeContent```\n\n
                // The codeContent already ends with \n, so closing fence will be on its own line
                const result = '\n\n' + fence + infoString + '\n' + codeContent + fence + '\n\n';

                return result;
            }
        });
    }

    /**
     * "$tex$" (or "$$tex$$") that MarkdownDocument parses back to the same
     * formula: on one line, without surrounding spaces, and with every
     * unescaped "$" inside escaped so it cannot close the formula early.
     */
    private serializeInlineMath(tex: string, display: boolean): string {
        let body = '';
        const text = tex.replace(/\s*\n\s*/g, ' ').trim();
        for (let index = 0; index < text.length; index++) {
            const character = text[index];
            if (character === '\\' && index + 1 < text.length) {
                body += character + text[++index];
            } else {
                body += character === '$' ? '\\$' : character;
            }
        }
        if (body === '') {
            return '';
        }
        // A lone trailing backslash would escape the closing "$" on reload and
        // swallow the rest of the line into the formula. For display math, a
        // trailing "$" (including "\$") would form "$$$" and close early.
        if (
            (!display && /(?:^|[^\\])(?:\\\\)*\\$/.test(body)) ||
            (display && body.endsWith('$'))
        ) {
            body += ' {}';
        }
        return display ? `$$${body}$$` : `$${body}$`;
    }

    /** Whether "$$" delimiters can hold this TeX without changing its parse. */
    private canWriteDollarMathBlock(code: string): boolean {
        const tex = code.replace(/\n$/, '');
        // Like a paragraph, a "$$" block ends at a blank line.
        return tex.trim() === '' || (!tex.includes('$$') && !/^[ \t]*$/m.test(tex));
    }

    private restoreDollarMathBlocks(markdown: string, info: string): string {
        const pattern = new RegExp(
            `^(.*?)(\`{3,}|~{3,})${this.escapeRegExp(info)}\\n(?:([\\s\\S]*?)\\n)??([ \\t>]*)\\2[ \\t]*$`,
            'gm'
        );
        return markdown.replace(pattern, (_match, openingPrefix: string, _fence: string, body: string | undefined, closingPrefix: string) =>
            `${openingPrefix}$$\n${body === undefined ? '' : `${body}\n`}${closingPrefix}$$`)
            // A fence that no longer has its closing line stays a "```math" fence.
            .split(info).join('math');
    }

    /** Whether front matter delimiters can hold this body without closing early. */
    private canWriteFrontMatterBlock(format: 'yaml' | 'toml', code: string): boolean {
        const body = code.replace(/\n$/, '');
        if (format === 'toml') {
            return !/^\+\+\+[ \t]*$/m.test(body);
        }
        return !/^(?:---|\.\.\.)[ \t]*$/m.test(body);
    }

    private restoreFrontMatterBlocks(markdown: string, info: string): string {
        const escapedInfo = this.escapeRegExp(info);
        const leadingPattern = new RegExp(
            `^(\`{3,}|~{3,})${escapedInfo}_(YAML_DASH|YAML_DOTS|TOML_PLUS)\\n(?:([\\s\\S]*?)\\n)?\\1[ \\t]*(?=\\n|$)`
        );
        const replaced = markdown.replace(
            leadingPattern,
            (_match, _fence: string, variant: string, body: string | undefined) => {
                const open = variant === 'TOML_PLUS' ? '+++' : '---';
                const close = variant === 'TOML_PLUS' ? '+++' : variant === 'YAML_DOTS' ? '...' : '---';
                return `${open}\n${body === undefined ? '' : `${body}\n`}${close}`;
            }
        );
        // Front matter is only valid at the start of a Markdown document.
        // If content was inserted above it, keep it safely as a YAML/TOML fence.
        return replaced
            .split(`${info}_YAML_DASH`).join('yaml')
            .split(`${info}_YAML_DOTS`).join('yaml')
            .split(`${info}_TOML_PLUS`).join('toml');
    }

    private sanitizeTableCellText(value: string): string {
        return (value || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;')
            .replace(/\|/g, '&#124;');
    }

    private serializeTableCellForMarkdown(node: DominoElementLike, convertedContent: string): string {
        const rawText = String(node?.textContent || '').replace(/\r\n?/g, '\n');
        const splitByBreakTokens = rawText
            .split(/<br\b[^>]*>/gi)
            .flatMap((part) => part.split('\n'));
        const lines = splitByBreakTokens
            .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim());

        // Keep leading empty lines to preserve intentional first-line breaks in table cells.
        while (lines.length > 0 && lines[lines.length - 1] === '') {
            lines.pop();
        }

        if (lines.length === 0) {
            // A cell holding only an image (or an image link) or checkbox has no
            // text, but its Markdown must still be written.
            const hasNonTextContent = typeof node?.querySelector === 'function' &&
                !!node.querySelector('img, input[type="checkbox"]');
            if (!hasNonTextContent) {
                return '';
            }
        }

        const normalizedContent = String(convertedContent || '')
            .replace(/\r\n?/g, '\n')
            .replace(/\n+/g, '<br>')
            .trim();
        if (normalizedContent !== '') {
            // Escape only unescaped pipes so previously escaped "\|" is not
            // turned into "\\|" (which splits the table cell on reload).
            return normalizedContent.replace(/(?<!\\)((?:\\\\)*)\|/g, '$1\\|');
        }
        return lines.map((line) => this.sanitizeTableCellText(line)).join('<br>');
    }

    private readonly listItems = new WeakMap<object, { style: string | undefined; positions: Map<unknown, number> }>();

    private getListItemPrefix(node: DominoElementLike, defaultBullet: string): string {
        const parent = node.parentNode;
        const ordered = parent?.nodeName === 'OL';
        let list = parent && this.listItems.get(parent);
        if (!list) {
            const validStyle = ordered ? /^[.)]$/ : /^[*+-]$/;
            const items = Array.from<DominoElementLike>(parent?.children || []);
            // Changing a marker can merge otherwise separate adjacent lists. New
            // items inherit their list's existing style; new lists use the default.
            list = {
                style: items.map(item => item.getAttribute('data-mdw-list-marker') || '')
                    .find(value => validStyle.test(value)),
                positions: new Map(items.map((item, index) => [item, index])),
            };
            if (parent) {
                this.listItems.set(parent, list);
            }
        }
        if (ordered) {
            const start = parent.getAttribute('start');
            const index = list.positions.get(node) ?? -1;
            return `${start ? Number(start) + index : index + 1}${list.style || '.'} `;
        }
        return `${list.style || defaultBullet} `;
    }

    private getDefaultUnorderedListMarker(): UnorderedListMarker {
        const useDashStyle = vscode.workspace
            .getConfiguration('manulDown')
            .get<boolean>('list.dashStyle', false);
        return useDashStyle ? '-' : '*';
    }

    private getDefaultListIndentSize(): number {
        const configuredIndentSize = vscode.workspace
            .getConfiguration('manulDown')
            .get<number>('list.indentSize', 2);
        return configuredIndentSize === 4 ? 4 : 2;
    }

    private protectFencedMarkdown(markdown: string): {
        markdown: string;
        contentOf: (token: string | undefined) => string | undefined;
        restore: (value: string) => string;
    } {
        const lines = markdown.split('\n');
        const fencedLines = getFencedCodeLines(markdown);
        const protectedBlocks: Array<{ token: string; content: string }> = [];
        const output: string[] = [];
        const tokenPrefix = this.createPlaceholderNamespace(markdown, 'PROTECTED_FENCE');

        for (let index = 0; index < lines.length;) {
            const opening = fencedLines[index];
            if (!opening) {
                output.push(lines[index]);
                index++;
                continue;
            }

            // Code can start on the line of its list marker ("- ```"). The marker
            // stays visible as list structure; quote marks are part of the block.
            const prefix = lines[index].slice(0, opening.offset);
            const visiblePrefix = /[^\s>]/.test(prefix) ? prefix : '';
            const blockLines = [lines[index].slice(visiblePrefix.length)];
            index++;
            while (index < lines.length && fencedLines[index] && fencedLines[index]!.kind !== 'open') {
                blockLines.push(lines[index]);
                index++;
            }
            const token = `${tokenPrefix}${protectedBlocks.length}_END`;
            protectedBlocks.push({ token, content: blockLines.join('\n') });
            output.push(visiblePrefix + token);
        }

        return {
            markdown: output.join('\n'),
            contentOf: token => protectedBlocks.find(block => block.token === token)?.content,
            restore: (value: string): string => {
                let restored = value;
                for (const block of protectedBlocks) {
                    restored = restored.split(block.token).join(block.content);
                }
                return restored;
            },
        };
    }

    private getPreferredUnorderedListMarker(documentText: string): UnorderedListMarker {
        const detected = detectUnorderedListMarker(documentText);
        return detected ?? this.getDefaultUnorderedListMarker();
    }

    private getPreferredListIndent(documentText: string): string {
        const detected = detectListIndentSize(documentText);
        const indentSize = detected ?? this.getDefaultListIndentSize();
        return ' '.repeat(indentSize);
    }

    private escapeRegExp(value: string): string {
        return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    private createPlaceholderNamespace(content: string, purpose: string): string {
        const normalizedPurpose = purpose.replace(/[^A-Za-z0-9]/g, '');
        for (let attempt = 0; attempt < 100; attempt++) {
            const namespace = `MDW${normalizedPurpose}${getNonce()}`;
            if (!content.includes(namespace)) {
                return namespace;
            }
        }
        throw new Error(`Could not create a unique ${purpose} placeholder namespace`);
    }

    /**
     * Text shown literally in the editor must stay literal in the saved
     * Markdown. "&copy;" as text (written "&amp;copy;" in the file) would
     * otherwise render as ©, and "<T>" (written "&lt;T&gt;") would become an
     * HTML tag that other renderers hide. Actual raw HTML is source-backed and
     * does not pass through literal text escaping.
     */
    private escapeHtmlLikeText(text: string): string {
        const documentText = this.currentConversionDocumentText ?? '';
        return text
            .replace(/&(?=(?:[A-Za-z][A-Za-z0-9]{1,31}|#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6});)/g, '&amp;')
            .replace(/<(?=[A-Za-z/!?])[^<>\n]*>?/g, (match) => {
                const inner = match.slice(1, match.endsWith('>') ? -1 : undefined);
                // Keep the document's own "&lt;...&gt;" spelling when it has one.
                return match.endsWith('>') && documentText.includes(`&lt;${inner}&gt;`)
                    ? `&lt;${inner}&gt;`
                    : `&lt;${match.slice(1)}`;
            });
    }

    private serializeMarkdownLink(content: string, node: DominoElementLike): string {
        const reference = imageReferenceLabel(node);
        if (reference) { return `[${content}][${reference}]`; }
        const href = String(node.getAttribute('href') || '')
            .replace(/[\s<>]/g, character => encodeURIComponent(character))
            .replace(/([\\()])/g, '\\$1');
        const title = String(node.getAttribute('title') || '')
            .replace(/[\r\n]+/g, ' ')
            .replace(/([\\"])/g, '\\$1');
        return `[${content}](${href}${title ? ` "${title}"` : ''})`;
    }

    /**
     * When only text was changed, but more than that was written, make the change in the
     * file itself, if that displays the edited document.
     */
    private applyTextEdit(written: string, original: { text: string; html: string }, document: vscode.TextDocument, editedHtml: string): string | null {
        const { text: source, html: originalHtml } = original;
        if (written === source || differsInOneWord(source, written)) {
            return null;
        }
        const candidates = textEditCandidates(source, originalHtml, editedHtml, written,
            text => this.escapeHtmlLikeText(this.turndownService.escape(text)));
        for (const text of candidates) {
            const html = new MarkdownDocument({ getText: () => text, uri: document.uri } as vscode.TextDocument).toHtml();
            if (markdownDisplayMatches(html, editedHtml)) {
                this.sourceCache = { text, html };
                return text;
            }
        }
        return null;
    }

    /** Leave the layout of an edited block as it is in the file. */
    private keepSourceLayout(markdown: string, document: vscode.TextDocument, original: MarkdownDocument,
        editedHtml: string, sessionTrustedSources?: TrustedDocumentSources): string {
        const cache = this.sourceCache;
        if (!cache?.blocks || cache.text === markdown) {
            return markdown;
        }
        const render = (text: string): string => new MarkdownDocument({
            getText: () => text, uri: document.uri,
        } as vscode.TextDocument).toHtml();
        // Each part was compared on its own. The whole file decides, and its
        // HTML is what the next save compares the edited document with.
        const accept = (text: string, expected: () => string): boolean => {
            const html = render(text);
            if (!markdownDisplayMatches(html, expected())) {
                return false;
            }
            this.sourceCache = { text, html };
            return true;
        };
        const inline = cache.blocks.filter(block => block.inline);
        try {
            const { merged, unconfirmed } = keepSourceLayout({
                source: cache.text,
                generated: markdown,
                blocks: cache.blocks.filter(block => !block.inline),
                converted: this.convertedRegions,
                convert: (html, reusable) => this.getNestedConverter().htmlToMarkdown(
                    // Callouts and notes with their source would be copied from it.
                    html.replace(/ data-mdw-(?:callout|footnote)-source="[^"]*"/g, ''), document, {
                    depth: 0, preserveSource: false, sessionTrustedSources,
                    inlineSources: inline.filter(block => reusable(block.source)),
                }),
                matches: (first, second) => markdownDisplayMatches(
                    original.renderFragment(first), original.renderFragment(second)),
            });
            if (unconfirmed !== undefined && accept(unconfirmed, () => editedHtml)) {
                return unconfirmed;
            }
            // The converter can write a list with another indent unit, which opens at
            // other levels. The edited document shows the right ones.
            return merged === markdown || accept(merged, () => render(markdown)) || accept(merged, () => editedHtml)
                ? merged : markdown;
        } catch {
            // The converter's own layout is always a valid result.
            return markdown;
        }
    }

    private preserveLiteralSourceSpelling(markdown: string, document: vscode.TextDocument,
        restore: (value: string) => string, restored: string): string {
        const cache = this.sourceCache;
        if (!markdown.includes('\\') || !cache?.blocks) {
            return restored;
        }
        if (!cache.literalSpellings) {
            const spellings = new Map<string, string>();
            for (const block of cache.blocks.filter(block => block.literal)) {
                // Keep punctuation and Windows-path spelling even when an edit
                // changes another word in the same original text node. Index
                // distinct runs rather than every paragraph's full prose.
                for (const match of block.source.matchAll(/\\[\p{L}\p{N}]|[*_`\[\]~$#]+/gu)) {
                    const original = match[0];
                    spellings.set(original.replace(/([\\`*_\[\]~$#])/g, '\\$1'), original);
                }
            }
            cache.literalSpellings = Array.from(spellings, ([escaped, original]) => ({ escaped, original }))
                .sort((a, b) => b.escaped.length - a.escaped.length);
        }
        let candidate = markdown;
        for (const { escaped, original } of cache.literalSpellings) {
            candidate = candidate.split(escaped).join(original);
        }
        if (cache.literalSpellings.some(({ original }) => /^\\[\p{L}\p{N}]/u.test(original))) {
            candidate = candidate.replace(/\\\\(?=[\p{L}\p{N}])/gu, '\\');
        }
        if (candidate === markdown) {
            return restored;
        }
        const proposed = restore(candidate);
        const render = (source: string): string => new MarkdownDocument({
            getText: () => source, uri: document.uri,
        } as vscode.TextDocument).toHtml();
        // Source-backed blocks and inline objects are still placeholders in
        // `markdown`, so this cannot rewrite their original spelling. Validate
        // the fully restored result: changed neighbors may now require escapes
        // to keep brackets, stars or backslashes from becoming new syntax.
        try {
            return markdownContentMatches(render(restored), render(proposed)) ? proposed : restored;
        } catch {
            // An optional spelling optimization must never prevent saving the
            // conservative, escaped serialization that already succeeded.
            return restored;
        }
    }

    private getNestedConverter(): MarkdownHtmlConverter {
        return this.nestedConverter ??= new MarkdownHtmlConverter();
    }

    private restorePreservedLinkTargetsInRoot(root: DominoElementLike): boolean {
        let changed = false;
        for (const link of Array.from<DominoElementLike>(root.querySelectorAll('a[data-mdw-preserved-href]'))) {
            if (!link.hasAttribute('href')) {
                const preservedHref = link.getAttribute('data-mdw-preserved-href');
                if (preservedHref !== null) {
                    link.setAttribute('href', preservedHref);
                }
            }
            link.removeAttribute('data-mdw-preserved-href');
            changed = true;
        }
        return changed;
    }

    /** Keep adjacent literal text from joining generated inline Markdown. */
    private protectInlineSyntaxBoundaries(html: string): { html: string; restore: (markdown: string) => string } {
        if (!/<(?:a|del|s|strike)\b|data-mdw-math=/i.test(html)) {
            return { html, restore: markdown => markdown };
        }
        const document = createWindow(`<div id="inline-boundary-root">${html}</div>`).document;
        const root = document.getElementById('inline-boundary-root')!;
        const namespace = this.createPlaceholderNamespace(html + (this.currentConversionDocumentText ?? ''), 'INLINE_BOUNDARY');
        const replacements: string[] = [];
        const transparent = (node: DominoNodeLike | null): boolean => node?.nodeName === 'SPAN' &&
            !node.hasAttribute?.('data-mdw-math') && !node.hasAttribute?.('data-mdw-opaque-source') &&
            !node.hasAttribute?.('data-mdw-escaped-character');
        // Formatting delimiters, atomic nodes and line breaks interrupt syntax
        // adjacency. Only plain text and transparent spans can touch a token.
        const neighbor = (node: DominoNodeLike, backwards: boolean): DominoNodeLike | null => {
            let current: DominoNodeLike | null = node;
            while (current && current !== root) {
                let sibling: DominoNodeLike | null = backwards ? current.previousSibling : current.nextSibling;
                if (sibling) {
                    while (sibling && transparent(sibling) && sibling.firstChild) {
                        sibling = backwards ? sibling.lastChild : sibling.firstChild;
                    }
                    if (!sibling) {
                        return null;
                    }
                    if (sibling.nodeType === 3 && sibling.nodeValue !== '') {
                        return sibling;
                    }
                    if (sibling.nodeType !== 3 && !transparent(sibling)) {
                        return null;
                    }
                    current = sibling;
                } else if (transparent(current.parentNode)) {
                    current = current.parentNode;
                } else {
                    return null;
                }
            }
            return null;
        };
        const protect = (node: DominoNodeLike | null, pattern: RegExp, replacement: (text: string) => string): void => {
            if (!node || node.nodeValue === null) {
                return;
            }
            node.nodeValue = node.nodeValue.replace(pattern, (text: string) => {
                const marker = `${namespace}${replacements.length}END`;
                replacements.push(replacement(text));
                return marker;
            });
        };
        for (const node of Array.from<DominoElementLike>(root.querySelectorAll('a,del,s,strike,span[data-mdw-math]'))) {
            if (node.closest('pre,code')) {
                continue;
            }
            if (node.nodeName === 'A') {
                protect(neighbor(node, true), /!$/, () => '\\!');
            } else if (node.hasAttribute('data-mdw-math')) {
                // The closing "$" cannot precede an ASCII digit. An entity
                // keeps the digit outside the formula without adding a space.
                if (node.getAttribute('data-mdw-math') !== 'display') {
                    // Formatting that ends between them may not be written.
                    let edge: DominoNodeLike = node;
                    while (!edge.nextSibling && /^(?:STRONG|B|EM|I|DEL|S|STRIKE)$/.test(edge.parentNode?.nodeName || '')) {
                        edge = edge.parentNode!;
                    }
                    protect(neighbor(edge, false), /^[0-9]/, digit => `&#${digit.charCodeAt(0)};`);
                }
            } else {
                protect(neighbor(node, true), /~+$/, text => text.replace(/~/g, '\\~'));
                protect(neighbor(node, false), /^~+/, text => text.replace(/~/g, '\\~'));
            }
        }
        return {
            html: replacements.length ? root.innerHTML : html,
            restore: markdown => markdown.replace(new RegExp(`${this.escapeRegExp(namespace)}(\\d+)END`, 'g'),
                (_match, index: string) => replacements[Number(index)])
        };
    }

    /**
     * Marked percent-encodes non-ASCII link targets, which would rewrite
     * [wiki](https://ja.wikipedia.org/wiki/日本) as .../%E6%97%A5%E6%9C%AC.
     * Give a link back its decoded target when the document spells it that way.
     */
    private restoreDocumentSpelledLinkTargets(
        html: string,
        documentText: string,
        sessionTrustedSources?: TrustedDocumentSources
    ): string {
        return html.replace(
            /(<a\b[^>]*?\shref=")([^"]*)(")/gi,
            (match: string, before: string, href: string, after: string) => {
                if (!/%[0-9A-Fa-f]{2}/.test(href)) {
                    return match;
                }
                let decoded: string;
                try {
                    decoded = decodeURI(href.replace(/&amp;/g, '&'));
                } catch {
                    return match;
                }
                if (
                    !/[^\x00-\x7F]/.test(decoded) ||
                    /["<>\s]/.test(decoded) ||
                    (!documentText.includes(decoded) && !sessionTrustedSources?.linkTargets.has(decoded))
                ) {
                    return match;
                }
                return `${before}${decoded.replace(/&/g, '&amp;')}${after}`;
            }
        );
    }

    private assertNoLeakedPlaceholderMarkers(markdown: string, documentText: string): void {
        // Internal markers are "MDW" + purpose + a 32-character nonce. Turndown
        // may have escaped their underscores. One that is not already part of
        // the document means a conversion step failed to restore content, so
        // writing this Markdown would corrupt the file. Requiring the nonce (32
        // letters or digits in a row) keeps identifiers such as
        // "MDW_SOME_SETTING_NAME" from being mistaken for a marker.
        const normalizedDocumentText = documentText.replace(/\\/g, '');
        const leakedMarker = (markdown.match(/(?<![A-Za-z0-9+/])MDW(?:\\?_)?[A-Z](?:[A-Za-z0-9-]|\\?_){31,}/g) ?? [])
            .map((candidate) => candidate.replace(/\\/g, ''))
            .find((candidate) =>
                /[A-Za-z0-9]{32}/.test(candidate) &&
                !normalizedDocumentText.includes(candidate)
            );
        if (leakedMarker) {
            throw new Error(`Internal placeholder was not restored: ${leakedMarker.slice(0, 48)}`);
        }
    }

    private decodeBase64Source(encoded: string | null): string | null {
        if (
            !encoded ||
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)
        ) {
            return null;
        }
        const decoded = Buffer.from(encoded, 'base64').toString('utf8');
        if (decoded === '' || Buffer.from(decoded, 'utf8').toString('base64') !== encoded) {
            return null;
        }
        return decoded;
    }

    private static readonly opaqueBlockKinds = new Set([
        'callout-source',
        'footnote-definition',
        'front-matter',
        'quote-source',
        'raw-html-block',
        'reference-definition',
    ]);

    private isAllowedOpaqueElement(node: DominoElementLike, kind: string | null, requireConverterMarkup = false): boolean {
        if (!node || !kind) {
            return false;
        }
        const tagName = String(node.tagName || '').toUpperCase();
        if (tagName === 'PRE') {
            if (!MarkdownHtmlConverter.opaqueBlockKinds.has(kind)) {
                return false;
            }
            return !requireConverterMarkup || node.classList?.contains('mdw-opaque-source');
        }
        if (tagName === 'CODE') {
            if (kind !== 'raw-html-inline') {
                return false;
            }
            return !requireConverterMarkup || node.classList?.contains('mdw-opaque-source');
        }
        if (tagName === 'A') {
            return kind === 'reference-link';
        }
        if (tagName === 'IMG') {
            return !requireConverterMarkup && kind === 'reference-image';
        }
        return false;
    }

    public rememberTrustedSourcesFromHtml(documentKey: string, html: string, documentText = ''): void {
        const hasOpaqueLike = html.includes('data-mdw-opaque-source') ||
            html.includes('data-mdw-footnote-source') ||
            html.includes('data-mdw-callout-source');
        const hasPercentHref = documentText !== '' && /<a\b[^>]*?\shref="[^"]*%[0-9A-Fa-f]{2}/i.test(html);
        if (!documentKey || (!hasOpaqueLike && !hasPercentHref)) {
            return;
        }
        let entry = this.sessionTrustedSources.get(documentKey);
        if (!entry) {
            entry = {
                opaque: new Set<string>(),
                footnotes: new Set<string>(),
                callouts: new Set<string>(),
                linkTargets: new Set<string>(),
            };
            this.sessionTrustedSources.set(documentKey, entry);
        }
        const addBounded = (set: Set<string>, value: string): void => {
            if (set.has(value)) {
                set.delete(value);
                set.add(value);
                return;
            }
            while (set.size >= MarkdownHtmlConverter.maxSessionTrustedSourcesPerKind) {
                const oldest = set.values().next().value;
                if (oldest === undefined) {
                    break;
                }
                set.delete(oldest);
            }
            set.add(value);
        };
        if (hasOpaqueLike) {
            const root = createWindow(`<div id="mdw-trusted-root">${html}</div>`).document.getElementById('mdw-trusted-root')!;
            for (const node of Array.from<DominoElementLike>(root.querySelectorAll('[data-mdw-opaque-source]'))) {
                const kind = node.getAttribute('data-mdw-opaque-kind');
                if (!this.isAllowedOpaqueElement(node, kind, true)) {
                    continue;
                }
                const decoded = this.decodeBase64Source(node.getAttribute('data-mdw-opaque-source'));
                if (kind && decoded !== null) {
                    addBounded(entry.opaque, `${kind}:${decoded.replace(/\r\n?/g, '\n')}`);
                }
            }
            for (const node of Array.from<DominoElementLike>(root.querySelectorAll('[data-mdw-footnote-source]'))) {
                const decoded = this.decodeBase64Source(node.getAttribute('data-mdw-footnote-source'));
                if (decoded !== null) {
                    addBounded(entry.footnotes, decoded.replace(/\r\n?/g, '\n'));
                }
            }
            for (const node of Array.from<DominoElementLike>(root.querySelectorAll('[data-mdw-callout-source]'))) {
                const decoded = this.decodeBase64Source(node.getAttribute('data-mdw-callout-source'));
                if (decoded !== null) {
                    addBounded(entry.callouts, decoded.replace(/\r\n?/g, '\n'));
                }
            }
        }
        if (hasPercentHref) {
            const hrefPattern = /<a\b[^>]*?\shref="([^"]*)"/gi;
            for (const match of html.matchAll(hrefPattern)) {
                const href = match[1];
                if (!/%[0-9A-Fa-f]{2}/.test(href)) {
                    continue;
                }
                try {
                    const decoded = decodeURI(href.replace(/&amp;/g, '&'));
                    if (/[^\x00-\x7F]/.test(decoded) && !/["<>\s]/.test(decoded) && documentText.includes(decoded)) {
                        addBounded(entry.linkTargets, decoded);
                    }
                } catch {
                    // Ignore malformed percent-escapes
                }
            }
        }
    }

    private getSourceHistory(document: vscode.TextDocument): SourceHistory | undefined {
        const documentKey = document?.uri?.toString?.();
        if (!documentKey) {
            return undefined;
        }
        let history = this.sourceHistories.get(documentKey);
        if (!history) {
            history = new SourceHistory();
            this.sourceHistories.set(documentKey, history);
        }
        return history;
    }

    private getSessionTrustedSources(
        document: vscode.TextDocument,
        context: MarkdownConversionContext
    ): TrustedDocumentSources | undefined {
        if (context.sessionTrustedSources) {
            return context.sessionTrustedSources;
        }
        const documentKey = document?.uri?.toString?.();
        return documentKey ? this.sessionTrustedSources.get(documentKey) : undefined;
    }

    private protectOpaqueMarkdownSources(
        html: string,
        documentText: string,
        trustedBodySource?: string,
        sessionTrustedSources?: TrustedDocumentSources
    ): { html: string; restore: (markdown: string) => string } {
        if (!/data-mdw-opaque-(?:kind|source)/i.test(html)) {
            return { html, restore: (markdown: string): string => markdown };
        }
        const lfDocumentText = documentText.replace(/\r\n?/g, '\n');
        const normalizedDocumentText = lfDocumentText.replace(/^[ \t]+(?=$)/gm, '');
        const lfTrustedBodySource = trustedBodySource?.replace(/\r\n?/g, '\n');
        const placeholderNamespace = this.createPlaceholderNamespace(
            `${html}\n${documentText}`,
            'OPAQUE_SOURCE'
        );
        const preservedSources: Array<{ marker: string; source: string; block: boolean; endsContainer: boolean }> = [];
        let renderedOpaqueSources: Set<string> | undefined;

        const isRenderedOpaqueSource = (kind: string, lfDecoded: string): boolean => {
            if (!renderedOpaqueSources) {
                // Dequoting a blockquote or dedenting a list changes continuation
                // line prefixes. Authorize against our own rendering of the current
                // document, never arbitrary pasted metadata.
                const original = new MarkdownDocument({ getText: () => documentText } as vscode.TextDocument).toHtml();
                const root = createWindow(original).document;
                renderedOpaqueSources = new Set<string>();
                for (const node of Array.from<DominoElementLike>(root.querySelectorAll('[data-mdw-opaque-source]'))) {
                    const nodeKind = node.getAttribute('data-mdw-opaque-kind');
                    if (!this.isAllowedOpaqueElement(node, nodeKind, true)) {
                        continue;
                    }
                    const nodeDecoded = this.decodeBase64Source(node.getAttribute('data-mdw-opaque-source'));
                    if (nodeKind && nodeDecoded !== null) {
                        renderedOpaqueSources.add(`${nodeKind}:${nodeDecoded.replace(/\r\n?/g, '\n')}`);
                    }
                }
            }
            return renderedOpaqueSources.has(`${kind}:${lfDecoded}`);
        };
        const decodeTrustedSource = (node: DominoElementLike): string | null => {
            const kind = node.getAttribute('data-mdw-opaque-kind');
            const encoded = node.getAttribute('data-mdw-opaque-source');
            if (!this.isAllowedOpaqueElement(node, kind, false)) {
                return null;
            }
            const decoded = this.decodeBase64Source(encoded);
            if (decoded === null) {
                return null;
            }
            const lfDecoded = decoded.replace(/\r\n?/g, '\n');
            if (
                !kind ||
                (!lfDocumentText.includes(lfDecoded) &&
                !normalizedDocumentText.includes(lfDecoded) &&
                !lfTrustedBodySource?.includes(lfDecoded) &&
                !sessionTrustedSources?.opaque.has(`${kind}:${lfDecoded}`) &&
                !isRenderedOpaqueSource(kind, lfDecoded))
            ) {
                return null;
            }
            return lfDecoded;
        };

        const dom = createWindow('<div id="mdw-opaque-root"></div>').document;
        const root = dom.getElementById('mdw-opaque-root')!;
        root.innerHTML = html;

        const stripPrivateAttributes = (node: DominoElementLike): void => {
            node.removeAttribute('data-mdw-opaque-kind');
            node.removeAttribute('data-mdw-opaque-source');
        };
        const preserveNode = (node: DominoElementLike, block: boolean): void => {
            if (!root.contains(node)) {
                return;
            }
            const source = decodeTrustedSource(node);
            if (source === null) {
                stripPrivateAttributes(node);
                return;
            }
            const marker = `${placeholderNamespace}${block ? 'BLOCK' : 'INLINE'}${preservedSources.length}END`;
            preservedSources.push({
                marker, source, block,
                endsContainer: !node.nextElementSibling && /^(?:BLOCKQUOTE|LI)$/.test(node.parentElement?.nodeName ?? ''),
            });
            if (block) {
                const replacement = dom.createElement('p');
                replacement.textContent = marker;
                node.replaceWith(replacement);
            } else {
                node.replaceWith(dom.createTextNode(marker));
            }
        };

        const opaqueCandidates = Array.from<DominoElementLike>(
            root.querySelectorAll('[data-mdw-opaque-kind], [data-mdw-opaque-source]')
        );
        if (opaqueCandidates.length === 0) {
            // The string only appeared in text nodes or other attributes' values
            // (for example, inside title="... data-mdw-opaque-source='...'").
            return { html, restore: (markdown: string): string => markdown };
        }

        for (const node of opaqueCandidates) {
            if (String(node.tagName || '').toUpperCase() === 'PRE') {
                preserveNode(node, true);
            }
        }
        // Protect inner <code> opaque sources (e.g. raw inline HTML inside a link)
        // before processing enclosing <a> elements.
        for (const node of opaqueCandidates) {
            if (String(node.tagName || '').toUpperCase() === 'CODE') {
                preserveNode(node, false);
            }
        }
        for (const node of opaqueCandidates) {
            if (String(node.tagName || '').toUpperCase() === 'A') {
                preserveNode(node, false);
            }
        }
        for (const node of opaqueCandidates) {
            if (String(node.tagName || '').toUpperCase() === 'IMG') {
                preserveNode(node, false);
            }
        }

        // Unknown elements cannot opt in to source restoration simply by using
        // a private-looking attribute.
        for (const node of opaqueCandidates) {
            if (root.contains(node)) {
                stripPrivateAttributes(node);
            }
        }
        // A rejected node is ordinary inline code from here on.
        this.mergeAdjacentInlineSpansInRoot(root);

        const protectedHtml = root.innerHTML;

        return {
            html: protectedHtml,
            restore: (markdown: string): string => {
                let restored = markdown;
                for (const preserved of preservedSources) {
                    // Turndown surrounds every block placeholder with up to two
                    // structural line endings. When the protected source already
                    // owns its trailing newline(s), consume those generated
                    // separators; otherwise keep them so the next block is not
                    // glued onto the restored line (e.g. a quote-source block).
                    // At the end of a quotation or an item, they separate that from
                    // the block below it, which would continue the last line.
                    const trailingPattern = !preserved.block || !preserved.source.endsWith('\n') ? ''
                        : preserved.endsContainer && !preserved.source.endsWith('\n\n') ? '(?:\\r?\\n)?'
                            : '(?:\\r?\\n){0,2}';
                    if (preserved.block) {
                        restored = restored.replace(
                            new RegExp(`(^|\\n)([^\\n]*)${this.escapeRegExp(preserved.marker)}${trailingPattern}`, 'g'),
                            (_match, boundary: string, prefix: string) => {
                                const continuation = prefix.replace(/(?:[*+-]|\d+[.)])([ \t]+)/g, value => ' '.repeat(value.length));
                                const lines = preserved.source.split('\n');
                                return boundary + lines.map((line, index) => index === lines.length - 1 && line === '' ? ''
                                    : (index === 0 ? prefix : continuation) + line).join('\n');
                            }
                        );
                    } else {
                        restored = restored.split(preserved.marker).join(preserved.source);
                    }
                }
                return restored;
            }
        };
    }

    /** Serialize each callout independently, retaining its own delimiter dialect. */
    private protectEditableCallouts(html: string, document: vscode.TextDocument, context: MarkdownConversionContext): {
        html: string; restore: (markdown: string) => string;
    } {
        if (!/data-mdw-callout=/i.test(html)) {
            return { html, restore: markdown => markdown };
        }
        if ((context.calloutDepth ?? 0) >= 1) {
            throw new Error('Nested callouts are not supported');
        }
        const root = createWindow(`<div id="callouts-root">${html}</div>`).document.getElementById('callouts-root')!;
        const namespace = this.createPlaceholderNamespace(html + document.getText(), 'CALLOUT');
        const entries: Array<{ marker: string; source: string }> = [];
        const decode = (value: string | null): string | null => {
            if (value === null || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
                return null;
            }
            const decoded = Buffer.from(value, 'base64').toString('utf8');
            return Buffer.from(decoded, 'utf8').toString('base64') === value ? decoded : null;
        };
        const documentText = document.getText().replace(/\r\n?/g, '\n');
        const converter = this.getNestedConverter();
        let originalRenderer: MarkdownDocument | undefined;
        for (const node of Array.from<DominoElementLike>(root.querySelectorAll('div[data-mdw-callout="true"]'))) {
            // The recursive body conversion handles nested callouts with the
            // enclosing body's trusted source, including dequoted Markdown.
            if (!root.contains(node) || node.parentElement?.closest('[data-mdw-callout="true"], [data-mdw-footnote-definition]')) {
                continue;
            }
            const body = Array.from<DominoElementLike>(node.children).find(child => child.classList.contains('mdw-callout-content'));
            const header = decode(node.getAttribute('data-mdw-callout-header'));
            const footer = decode(node.getAttribute('data-mdw-callout-footer'));
            const format = node.getAttribute('data-mdw-callout-format');
            if (!body || header === null || footer === null || /[\r\n]/.test(header + footer)) {
                continue;
            }
            const sample = format === 'quote' ? `${header}\n> body\n`
                : format === 'mkdocs' ? `${header}\n${header.match(/^ */)![0]}    body\n`
                : `${header}\nbody\n${footer}\n`;
            const parsed = parseCallout(sample);
            if (!parsed || parsed.header !== header || parsed.footer !== footer || parsed.format !== format) {
                continue;
            }
            const rawSource = decode(node.getAttribute('data-mdw-callout-source'))?.replace(/\r\n?/g, '\n');
            const lfTrustedBody = context.trustedBodySource?.replace(/\r\n?/g, '\n');
            const original = rawSource && (
                documentText.includes(rawSource) ||
                lfTrustedBody?.includes(rawSource) ||
                context.sessionTrustedSources?.callouts.has(rawSource)
            ) ? parseCallout(rawSource) : null;
            const declarationOnly = original && original.footer === footer && original.format === format &&
                (original.header === header || isCalloutTypeChange(original, parsed));
            const trustedOriginal = original && (declarationOnly || isCalloutFormatChange(original, parsed))
                ? original : null;
            const bodyContext: MarkdownConversionContext = {
                ...context,
                calloutDepth: (context.calloutDepth ?? 0) + 1,
                preserveSource: false,
                trustedBodySource: trustedOriginal?.body,
            };
            const markdown = converter.htmlToMarkdown(body.innerHTML, document, bodyContext);
            let source = serializeCallout(parsed, markdown);
            if (trustedOriginal) {
                originalRenderer ??= new MarkdownDocument(document);
                const originalHtml = originalRenderer.renderCalloutContent(trustedOriginal.body);
                if (markdown === converter.htmlToMarkdown(originalHtml, document, bodyContext)) {
                    const bodyStart = trustedOriginal.raw.indexOf('\n');
                    source = declarationOnly
                        ? trustedOriginal.header === header ? trustedOriginal.raw
                            : header + (bodyStart < 0 ? '' : trustedOriginal.raw.slice(bodyStart))
                        : serializeCallout(parsed, trustedOriginal.body);
                }
            }
            let next = node.nextSibling;
            while (next?.nodeType === 3 && (next.textContent || '').trim() === '') {
                next = next.nextSibling;
            }
            if (next && !source.endsWith('\n\n')) {
                let end = source.length;
                while (end > 0 && source.charCodeAt(end - 1) === 10) {
                    end--;
                }
                source = source.slice(0, end) + '\n\n';
            }
            const marker = `${namespace}${entries.length}END`;
            entries.push({ marker, source });
            const placeholder = root.ownerDocument.createElement('p');
            placeholder.textContent = marker;
            node.replaceWith(placeholder);
        }
        return {
            html: root.innerHTML,
            restore: markdown => {
                for (const { marker, source } of entries) {
                    // Turndown indents only the placeholder. Apply the enclosing
                    // quote/list prefix to every restored line as well.
                    const pattern = new RegExp(`(^|\\n)([^\\n]*)${marker}(?:\\r?\\n){0,2}`, 'g');
                    markdown = markdown.replace(pattern, (_match, boundary: string, prefix: string) => {
                        const continuation = prefix.replace(/(?:[*+-]|\d+[.)])([ \t]+)/g, markerText => ' '.repeat(markerText.length));
                        const lines = source.split('\n');
                        return boundary + lines.map((line, index) => index === lines.length - 1 && line === '' ? ''
                            : (index === 0 ? prefix : continuation) + line).join('\n');
                    });
                }
                return markdown;
            }
        };
    }

    private protectEditableFootnotes(html: string, document: vscode.TextDocument, depth: number, trustedBodySource?: string,
        trustedPlaceholders: readonly string[] = [], sessionTrustedSources?: TrustedDocumentSources, calloutDepth?: number): {
        html: string;
        restore: (markdown: string) => string;
    } {
        if (!/data-mdw-footnote-(?:ref|definition)=/i.test(html)) {
            return { html, restore: markdown => markdown };
        }
        const domDocument = createWindow(`<div id="footnotes-root">${html}</div>`).document;
        const root = domDocument.getElementById('footnotes-root')!;
        const namespace = this.createPlaceholderNamespace(html, 'FOOTNOTE');
        const sources: Array<{ marker: string; source: string; block: boolean }> = [];
        const preserve = (node: DominoElementLike, source: string, block: boolean): void => {
            const marker = `${namespace}${sources.length}END`;
            sources.push({ marker, source, block });
            const replacement = block ? domDocument.createElement('p') : domDocument.createTextNode(marker);
            if (block) {
                replacement.textContent = marker;
            }
            node.parentNode?.replaceChild(replacement, node);
        };
        const documentText = document.getText();
        let converter: MarkdownHtmlConverter | undefined;
        let originalRenderer: MarkdownDocument | undefined;
        const definitions = depth < MAX_EDITABLE_FOOTNOTE_DEPTH
            ? Array.from<DominoElementLike>(root.querySelectorAll('div[data-mdw-footnote-definition]')) : [];
        for (const node of definitions) {
            if (!root.contains(node)) {
                continue;
            }
            const label = decodeFootnoteLabel(node.getAttribute('data-mdw-footnote-definition'));
            const content = Array.from<DominoElementLike>(node.children).find(child => child.classList.contains('mdw-footnote-content'));
            if (!label || !content) {
                continue;
            }
            converter ??= this.getNestedConverter();
            const encoded = node.getAttribute('data-mdw-footnote-source');
            const decoded = this.decodeBase64Source(encoded);
            const lfDecoded = decoded?.replace(/\r\n?/g, '\n') ?? null;
            const lfDocumentText = documentText.replace(/\r\n?/g, '\n');
            const lfTrustedBodySource = trustedBodySource?.replace(/\r\n?/g, '\n');
            const original = lfDecoded && (
                lfDocumentText.includes(lfDecoded) ||
                lfTrustedBodySource?.includes(lfDecoded) ||
                sessionTrustedSources?.footnotes.has(lfDecoded)
            ) ? lfDecoded : null;
            const definition = original ? parseFootnoteDefinition(original) : null;
            const conversionContext: MarkdownConversionContext = {
                depth: depth + 1,
                calloutDepth,
                trustedBodySource: definition?.label === label ? definition.content : undefined,
                trustedPlaceholders,
                sessionTrustedSources,
            };
            const markdown = converter.htmlToMarkdown(content.innerHTML, document, conversionContext);
            let source = serializeFootnoteDefinition(label, markdown);
            let nextNode = node.nextSibling;
            while (nextNode && nextNode.nodeType === 3 && (nextNode.textContent || '').trim() === '') {
                nextNode = nextNode.nextSibling;
            }
            if (nextNode) {
                // A following paragraph must not become a lazy continuation of
                // the definition after its placeholder separators are consumed.
                source += '\n';
            }
            if (original && definition?.label === label) {
                if (definition?.label === label) {
                    let origIdx = original.length;
                    let newlineCount = 0;
                    while (origIdx > 0 && original.charCodeAt(origIdx - 1) === 10) {
                        origIdx--;
                        newlineCount++;
                        if (origIdx > 0 && original.charCodeAt(origIdx - 1) === 13) {
                            origIdx--;
                        }
                    }
                    const trailing = newlineCount >= 2 ? original.slice(origIdx) : undefined;
                    if (trailing) {
                        let end = source.length;
                        while (end > 0 && source.charCodeAt(end - 1) === 10) {
                            end--;
                        }
                        source = source.slice(0, end) + trailing;
                    }
                }
                if (definition?.label === label) {
                    originalRenderer ??= new MarkdownDocument(document);
                    const originalHtml = originalRenderer.renderFootnoteContent(definition.content, depth);
                    // Compare through the normal serializer, which ignores syntax
                    // highlighting, caret anchors and other reconstructed editor UI.
                    if (markdown === converter.htmlToMarkdown(originalHtml, document, conversionContext)) {
                        source = original;
                    }
                }
            }
            if (nextNode) {
                // A reordered note may have originally ended at EOF. Separate
                // following definitions, and keep body text outside the note.
                if (!source.endsWith('\n')) {
                    source += '\n';
                }
                if (!nextNode.hasAttribute?.('data-mdw-footnote-definition') && !/(?:\r?\n){2}$/.test(source)) {
                    source += '\n';
                }
            }
            preserve(node, source, true);
        }
        for (const node of Array.from<DominoElementLike>(root.querySelectorAll('sup[data-mdw-footnote-ref]'))) {
            const label = decodeFootnoteLabel(node.getAttribute('data-mdw-footnote-ref'));
            if (label) {
                preserve(node, `[^${label}]`, false);
            }
        }
        return {
            html: root.innerHTML,
            restore: markdown => {
                for (const entry of sources) {
                    const trailing = entry.block ? '(?:\\r?\\n){0,2}' : '';
                    markdown = markdown.replace(new RegExp(`${this.escapeRegExp(entry.marker)}${trailing}`, 'g'), () => entry.source);
                }
                return markdown;
            }
        };
    }

    public htmlToClipboardMarkdown(html: string, document: vscode.TextDocument): string {
        const root = createWindow('<div id="clipboard"></div>').document.getElementById('clipboard')!;
        root.innerHTML = html;
        // Reference links/images must work outside this document without their
        // original reference definitions. Serialize them as inline links instead.
        root.querySelectorAll('[data-mdw-opaque-kind="reference-link"], [data-mdw-opaque-kind="reference-image"]').forEach((node: DominoElementLike) => {
            node.removeAttribute('data-mdw-opaque-kind');
            node.removeAttribute('data-mdw-opaque-source');
        });
        root.querySelectorAll('[data-mdw-reference-label]').forEach((node: DominoElementLike) => node.removeAttribute('data-mdw-reference-label'));
        root.querySelectorAll('[data-mdw-footnote-source]').forEach((node: DominoElementLike) => node.removeAttribute('data-mdw-footnote-source'));
        // A clipboard fragment may contain just the TOC, without its headings.
        // Export the visible links as ordinary Markdown rather than regenerating
        // an empty object from an incomplete document.
        root.querySelectorAll('div[data-mdw-toc="true"]').forEach((node: DominoElementLike) => {
            const list = Array.from<DominoElementLike>(node.children).find(child => child.tagName === 'UL');
            if (list) {
                node.replaceWith(list);
            } else {
                node.remove();
            }
        });
        return this.htmlToMarkdown(root.innerHTML, document, { depth: 0, preserveSource: false }).replace(/\r?\n$/, '');
    }

    public htmlToMarkdown(html: string, document: vscode.TextDocument, footnoteContext: MarkdownConversionContext = { depth: 0 }): string {
        html = deduplicateFootnotes(html);
        const needsNestingCheck = /<blockquote\b|data-mdw-callout=/i.test(html);
        const needsTableNormalization = /<table\b/i.test(html);
        const needsLinkTargetRestore = html.includes('data-mdw-preserved-href');
        const needsImagePathConvert = /<img\b/i.test(html);
        const needsInlineMerge = /<\/(?:del|s|strike|code)><(?:del|s|strike|code)\b/i.test(html);
        if (needsNestingCheck || needsTableNormalization || needsLinkTargetRestore || needsImagePathConvert || needsInlineMerge) {
            const root = createWindow(`<div id="mdw-preprocess-root">${html}</div>`).document.getElementById('mdw-preprocess-root')!;
            if (needsNestingCheck && root.querySelector('blockquote blockquote, [data-mdw-callout="true"] [data-mdw-callout="true"]')) {
                throw new Error('Callouts cannot nest, and quotations support at most one level');
            }
            let changed = false;
            if (needsInlineMerge && this.mergeAdjacentInlineSpansInRoot(root)) {
                changed = true;
            }
            if (needsTableNormalization && this.normalizeTableGridInRoot(root)) {
                changed = true;
            }
            if (needsLinkTargetRestore && this.restorePreservedLinkTargetsInRoot(root)) {
                changed = true;
            }
            if (needsImagePathConvert && this.convertWebviewUrisToRelativePathsInRoot(root, document)) {
                changed = true;
            }
            if (changed) {
                html = root.innerHTML;
            }
        }
        // Use Turndown for reliable HTML to Markdown conversion
        const placeholderNamespace = this.createPlaceholderNamespace(html, 'CONVERSION');
        const emptyLineMarker = `${placeholderNamespace}EMPTYLINE`;
        const emptyListItemMarker = `${placeholderNamespace}EMPTYLISTITEM`;
        const imageHardBreakTailMarker = `${placeholderNamespace}IMAGEHARDBREAKEND`;
        const emptyCodeMarkerPrefix = `${placeholderNamespace}EMPTYCODE`;
        const emptyCodeMarkerSuffix = 'END';
        const mathBlockFenceInfo = `${placeholderNamespace}DOLLARMATH`;
        const frontMatterFenceInfo = `${placeholderNamespace}FRONTMATTER`;
        const protectedTocs = protectMarkdownTocs(html, placeholderNamespace);
        html = protectedTocs.html;
        const previousEmptyListItemMarker = this.currentEmptyListItemMarker;
        const previousMathBlockFenceInfo = this.currentMathBlockFenceInfo;
        const previousFrontMatterFenceInfo = this.currentFrontMatterFenceInfo;
        const previousConversionDocumentText = this.currentConversionDocumentText;
        const previousEmphasisSerializer = this.currentEmphasisSerializer;
        const emphasisSerializer = new EmphasisBoundarySerializer(`${placeholderNamespace}EMPHASIS`);
        // The conversion is synchronous, so the document cannot change while it
        // runs. Read its text once; getText() joins every line on each call.
        const documentText = document.getText();
        this.currentEmptyListItemMarker = emptyListItemMarker;
        this.currentMathBlockFenceInfo = mathBlockFenceInfo;
        this.currentFrontMatterFenceInfo = frontMatterFenceInfo;
        this.currentConversionDocumentText = documentText;
        this.currentEmphasisSerializer = emphasisSerializer;
        try {
            const unorderedListMarker = this.getPreferredUnorderedListMarker(documentText);
            const escapedUnorderedListMarker = this.escapeRegExp(unorderedListMarker);
            const listIndent = this.getPreferredListIndent(documentText);
            const isEffectivelyEmptyHtmlSegment = (value: string): boolean => {
                const stripped = String(value || '')
                    .replace(/<br\b[^>]*>/gi, '')
                    .replace(/&nbsp;|&#160;/gi, '')
                    .replace(/<[^>]*>/g, '')
                    .replace(/[\u00A0\u200B\u2060\uFEFF\s]/g, '')
                    .trim();
                return stripped === '';
            };
            const isValidHardBreakPrefixHex = (hex: string): boolean => {
                if (!/^(?:[0-9a-f]{2})*$/i.test(hex)) {
                    return false;
                }
                const decoded = Buffer.from(hex, 'hex').toString('utf8');
                return /^(?:\\| {2,}|)$/.test(decoded);
            };
            const getImageHardBreakHtml = (attributes: string): string => {
                const encodedPrefixMatch = String(attributes || '').match(
                    /\bdata-mdw-image-hardbreak-prefix\s*=\s*(["'])((?:[0-9a-f]{2})*)\1/i
                );
                return encodedPrefixMatch && isValidHardBreakPrefixHex(encodedPrefixMatch[2])
                    ? `<br data-mdw-break-prefix="${encodedPrefixMatch[2]}">`
                    : '<br>';
            };
            this.currentListIndent = listIndent;
            this.turndownService.options.bulletListMarker = unorderedListMarker;
            (this.turndownService as TurndownServiceInternal).options.indent = listIndent;

            // Pre-process HTML to restore document-spelled link targets
            const sessionTrustedSources = this.getSessionTrustedSources(document, footnoteContext);
            html = this.restoreDocumentSpelledLinkTargets(html, documentText, sessionTrustedSources);
            const originalDocument = new MarkdownDocument(document);
            const readSource = () => {
                const text = documentText.replace(/\r\n?/g, '\n');
                if (this.sourceCache?.text !== text) {
                    this.sourceCache = { text, html: originalDocument.toHtml() };
                }
                return this.sourceCache!;
            };
            // Callout and footnote bodies are part of the document's own HTML.
            const spaceMarkers: string[] = [];
            const spaceNamespace = this.createPlaceholderNamespace(html + documentText, 'SPACES');
            if (footnoteContext.depth === 0 && !footnoteContext.calloutDepth && /\u00a0|&nbsp;/.test(html)) {
                // The file, or how an empty line in it is displayed, can have some, too.
                const loadedHtml = readSource().html;
                html = restoreTypedSpaces(html, /\u00a0|&(?:nbsp|#160|#xa0);/i.test(loadedHtml) ? loadedHtml : '', count => {
                    const marker = `${spaceNamespace}${count}END`;
                    spaceMarkers.push(marker);
                    return marker;
                });
            }
            const trustedPlaceholders = [
                ...(footnoteContext.trustedPlaceholders || []), ...protectedTocs.markers, ...new Set(spaceMarkers),
            ];
            const editedHtml = html;
            let preservedSource: ReturnType<typeof preserveMarkdownSource> = { html, restore: value => value };
            const history = footnoteContext.depth === 0 && footnoteContext.preserveSource !== false
                ? this.getSourceHistory(document) : undefined;
            if (footnoteContext.depth === 0 && footnoteContext.preserveSource !== false) {
                const cache = readSource();
                history?.open(cache.text);
                preservedSource = preserveMarkdownSource(html, cache.text, cache.html, match =>
                    cache.blocks ??= match(originalDocument.getSourceBlocks(this.renderedFragments)), this.sourceFingerprints, history);
                if (preservedSource.earlier !== undefined) {
                    this.convertedRegions.clear();
                    this.convertedRegionsText = preservedSource.earlier;
                    history?.write(preservedSource.earlier);
                    return preservedSource.earlier;
                }
            } else if (footnoteContext.inlineSources?.length) {
                preservedSource = preserveMarkdownSource(html, documentText, '', () => footnoteContext.inlineSources!);
            }
            html = preservedSource.html;
            const protectedCallouts = this.protectEditableCallouts(html, document, {
                ...footnoteContext,
                sessionTrustedSources,
                trustedPlaceholders,
            });
            html = protectedCallouts.html;
            const protectedFootnotes = this.protectEditableFootnotes(html, document, footnoteContext.depth,
                footnoteContext.trustedBodySource, trustedPlaceholders,
                sessionTrustedSources, footnoteContext.calloutDepth);
            html = protectedFootnotes.html;
            const protectedInlineSyntax = this.protectInlineSyntaxBoundaries(html);
            html = protectedInlineSyntax.html;

            // Raw HTML, front matter, comments, and reference definitions cannot
            // be represented faithfully by the editable DOM. MarkdownDocument
            // renders them as source-backed opaque nodes. Only restore a marker
            // when its decoded source came from the current document or this
            // open editor session's trusted renders.
            const protectedOpaqueSources = this.protectOpaqueMarkdownSources(
                html,
                documentText,
                footnoteContext.trustedBodySource,
                sessionTrustedSources
            );
            html = protectedOpaqueSources.html;

            // The Webview has removed its own caret controls. Everything left
            // is document text, including FEFF (which JavaScript/Turndown trim
            // as whitespace). Keep it opaque until structural cleanup finishes.
            const zeroWidthNamespace = this.createPlaceholderNamespace(html + documentText, 'ZERO_WIDTH');
            html = html.replace(/[\u200B\u2060\uFEFF]/g,
                character => `${zeroWidthNamespace}${character.charCodeAt(0).toString(16)}END`);

            // Parse with Domino before running HTML preprocessing regexes so we can:
            // 1. Strip untrusted private code transport attributes regardless of quote style.
            // 2. Validate break-prefix hex values strictly against Markdown break syntax.
            // 3. Escape literal "<" / ">" inside attribute values (which Chromium's innerHTML
            //    leaves unescaped) so downstream HTML regexes can never match or break out of
            //    double-quoted attributes such as title="..." or alt="...".
            {
                const dom = createWindow('<div id="mdw-pre-root"></div>').document;
                const preRoot = dom.getElementById('mdw-pre-root')!;
                preRoot.innerHTML = html;
                const privateTransportAttrs = [
                    'data-mdw-code-whitespace',
                    'data-mdw-code-leading',
                    'data-mdw-code-trailing',
                    'data-mdw-whitespace-code',
                ];
                const attrLtMarker = this.createPlaceholderNamespace(html, 'ATTR_LT');
                const attrGtMarker = this.createPlaceholderNamespace(html, 'ATTR_GT');
                let escapedAttrBrackets = false;
                for (const element of Array.from<DominoElementLike>(preRoot.querySelectorAll('*'))) {
                    for (const attrName of privateTransportAttrs) {
                        element.removeAttribute(attrName);
                    }
                    const breakPrefix = element.getAttribute('data-mdw-break-prefix');
                    if (breakPrefix !== null && !isValidHardBreakPrefixHex(breakPrefix)) {
                        element.removeAttribute('data-mdw-break-prefix');
                    }
                    const imgBreakPrefix = element.getAttribute('data-mdw-image-hardbreak-prefix');
                    if (imgBreakPrefix !== null && !isValidHardBreakPrefixHex(imgBreakPrefix)) {
                        element.removeAttribute('data-mdw-image-hardbreak-prefix');
                    }
                    for (const attr of Array.from<{ name: string; value: string }>(element.attributes || [])) {
                        if (typeof attr.value === 'string' && (attr.value.includes('<') || attr.value.includes('>'))) {
                            element.setAttribute(
                                attr.name,
                                attr.value.replace(/</g, attrLtMarker).replace(/>/g, attrGtMarker)
                            );
                            escapedAttrBrackets = true;
                        }
                    }
                }
                normalizeInlineStructure(preRoot);
                html = preRoot.innerHTML;
                if (escapedAttrBrackets) {
                    html = html.split(attrLtMarker).join('&lt;').split(attrGtMarker).join('&gt;');
                }
            }

            // Restore markdown hard break for image lines that were split into
            // separate paragraphs for stable caret navigation in the webview.
            html = html.replace(
                /<p\b([^>]*)data-mdw-image-hardbreak\s*=\s*(["'])true\2([^>]*)>\s*([\s\S]*?)<\/p>\s*<p\b([^>]*)>\s*([\s\S]*?)<\/p>/gi,
                (match, before, _quote, after, imageSegment, trailingAttrs, trailingSegment) => {
                    const normalizedImage = (imageSegment || '').trim();
                    const normalizedTrailing = (trailingSegment || '').trim();
                    if (!normalizedImage || !/<img\b/i.test(normalizedImage)) {
                        return match;
                    }
                    if (
                        /\bdata-mdw-blankline\s*=\s*(["'])true\1/i.test(trailingAttrs || '') ||
                        /(?:MDW(?:SOURCE|OPAQUE|CALLOUT|FOOTNOTE|CONVERSION)|CONVERSION)[A-Za-z0-9_]*END\b/.test(normalizedTrailing) ||
                        normalizedTrailing.includes(placeholderNamespace)
                    ) {
                        return match;
                    }
                    const hardBreakHtml = getImageHardBreakHtml(`${before || ''} ${after || ''}`);
                    if (isEffectivelyEmptyHtmlSegment(normalizedTrailing)) {
                        return `<p>${normalizedImage}${hardBreakHtml}${imageHardBreakTailMarker}</p>`;
                    }
                    return `<p>${normalizedImage}${hardBreakHtml}${normalizedTrailing}</p>`;
                }
            );
            // Preserve standalone image hard-break lines (e.g. "![...](...)  ")
            // through Turndown by attaching a temporary marker after <br>.
            html = html.replace(
                /<p\b([^>]*)data-mdw-image-hardbreak\s*=\s*(["'])true\2([^>]*)>\s*([\s\S]*?)\s*<\/p>/gi,
                (match, before, _quote, after, imageSegment) => {
                    const normalizedImage = (imageSegment || '').trim();
                    if (!normalizedImage || !/<img\b/i.test(normalizedImage)) {
                        return match;
                    }
                    const hardBreakHtml = getImageHardBreakHtml(`${before || ''} ${after || ''}`);
                    return `<p>${normalizedImage}${hardBreakHtml}${imageHardBreakTailMarker}</p>`;
                }
            );

            // Remove empty strikethrough tags (e.g. <del><br></del>) to avoid "~~" artifacts
            html = html.replace(/<(del|s|strike)(\s[^>]*)?>(?:\s|&nbsp;|<br[^>]*>)*<\/\1>/gi, '');

            // Remove class attributes from list items (they are for display only)
            html = html.replace(/<li\s+class="[^"]*"([^>]*)>/gi, '<li$1>');

            // Remove known editor UI. Do not trust the generic
            // data-exclude-from-markdown attribute as document content can use
            // the same name.
            html = html.replace(/<div class="code-block-toolbar"[^>]*>[\s\S]*?<\/div>/gi, '');

            // Remove drag handles (row-handle and col-handle)
            html = html.replace(/<div class="(row|col)-handle"[^>]*><\/div>/gi, '');

            // These attributes are private, per-conversion transport fields.
            // Remove any same-named attributes originating in Markdown/HTML only
            // from opening HTML tags so literal text and code bodies stay intact.
            const privateCodeTransportAttrPattern = /\sdata-mdw-(?:code-whitespace|code-leading|code-trailing|whitespace-code)="[^"]*"/gi;
            html = html.replace(
                /<[a-zA-Z](?:"[^"]*"|'[^']*'|[^'">])*>/g,
                (tag) => tag.replace(privateCodeTransportAttrPattern, '')
            );

            // Turndown normalizes whitespace around inline CODE elements before
            // custom rules run. Preserve only those boundary characters in
            // temporary attributes while leaving encoded HTML content to its parser.
            const fencedCodeBlocks: string[] = [];
            const fencedCodePlaceholderPrefix = this.createPlaceholderNamespace(html, 'FENCED_CODE');
            html = html.replace(/<pre\b[^>]*>\s*<code\b[^>]*>[\s\S]*?<\/code>\s*<\/pre>/gi, (match) => {
                const placeholder = `${fencedCodePlaceholderPrefix}${fencedCodeBlocks.length}_PLACEHOLDER`;
                fencedCodeBlocks.push(match);
                return placeholder;
            });
            html = html.replace(/<code([^>]*)>([\s\S]*?)<\/code>/gi, (_match, attrs, content) => {
                if (content !== '' && content.trim() === '') {
                    const encodedWhitespace = Buffer.from(content, 'utf8').toString('hex');
                    return `<code${attrs} data-mdw-code-whitespace="${encodedWhitespace}">MDW_INLINE_CODE_WHITESPACE</code>`;
                }
                const leading = content.match(/^\s+/)?.[0] || '';
                let trailingStart = content.length;
                while (trailingStart > 0 && /\s/.test(content[trailingStart - 1])) {
                    trailingStart--;
                }
                const trailing = content.slice(trailingStart);
                const coreEnd = Math.max(leading.length, content.length - trailing.length);
                const core = content.slice(leading.length, coreEnd);
                const leadingAttr = leading
                    ? ` data-mdw-code-leading="${Buffer.from(leading, 'utf8').toString('hex')}"`
                    : '';
                const trailingAttr = trailing
                    ? ` data-mdw-code-trailing="${Buffer.from(trailing, 'utf8').toString('hex')}"`
                    : '';
                return `<code${attrs}${leadingAttr}${trailingAttr}>${core}</code>`;
            });
            const fencedCodePlaceholderPattern = new RegExp(
                `${this.escapeRegExp(fencedCodePlaceholderPrefix)}(\\d+)_PLACEHOLDER`,
                'g'
            );
            html = html.replace(
                fencedCodePlaceholderPattern,
                (match, indexText) => fencedCodeBlocks[Number(indexText)] ?? match
            );

            // Turndown treats whitespace-only PRE elements as blank before custom
            // rules run. Temporarily encode that exact content in an attribute so
            // the fenced-code rule can restore it without trimming.
            html = html.replace(/<pre([^>]*)>\s*<code([^>]*)>([\s\S]*?)<\/code>\s*<\/pre>/gi,
                (match, preAttrs, codeAttrs, content) => {
                    if (content === '' || content.trim() !== '') {
                        return match;
                    }
                    const encodedWhitespace = Buffer.from(content, 'utf8').toString('hex');
                    return `<pre${preAttrs}><code${codeAttrs} data-mdw-whitespace-code="${encodedWhitespace}">MDW_WHITESPACE_CODE</code></pre>`;
                });

            // Handle empty code blocks by adding a placeholder
            // Match: <pre><code class="language-xxx"></code></pre> (now that we've trimmed whitespace)
            const emptyCodeLanguages: string[] = [];
            html = html.replace(/<pre([^>]*)>\s*<code([^>]*)><\/code>\s*<\/pre>/gi,
                (match, preAttrs, codeAttrs) => {
                    if (/\sdata-mdw-front-matter\s*=\s*(["'])(?:yaml|toml)\1/i.test(preAttrs)) {
                        return `<pre${preAttrs}><code${codeAttrs} data-mdw-whitespace-code="0a">MDW_WHITESPACE_CODE</code></pre>`;
                    }
                    const classMatch = codeAttrs.match(/class="([^"]*)"/i);
                    const className = classMatch ? classMatch[1] : '';
                    const languageMatch = className.match(/(?:^|\s)language-([^\s]+)/i);
                    const language = languageMatch ? languageMatch[1] : '';
                    if (language === 'math' && /\sdata-mdw-math-delimiter\s*=\s*(["'])\$\$\1/.test(codeAttrs)) {
                        // The marker below resolves to a "```" fence. Give an empty
                        // "$$" block one line feed so the code rule writes "$$".
                        return `<pre><code${codeAttrs} data-mdw-whitespace-code="0a">MDW_WHITESPACE_CODE</code></pre>`;
                    }
                    const index = emptyCodeLanguages.length;
                    emptyCodeLanguages.push(language);
                    // Add a numeric placeholder that supports any language name (e.g. c++, c#).
                    return `<pre><code${codeAttrs}>${emptyCodeMarkerPrefix}${index}${emptyCodeMarkerSuffix}</code></pre>`;
                });

            // Fix malformed list HTML
            // Note: Don't remove </li> before </ul> or </ol> as it may be part of valid nested structure

            // 1. Move text nodes directly inside <ul> or <ol> into the first <li>
            // Match: <ul> or <ol> followed by text/whitespace before <li>
            // Instead of removing the text, wrap it in the first <li>
            html = html.replace(/(<ul[^>]*>|<ol[^>]*>)\s*([^<]+?)\s*(<li>)/gi, (match, listStart, text, liStart) => {
                // Only apply if the text is not just whitespace
                if (text.trim()) {
                    // Move the text into the first <li>
                    return listStart + liStart + text;
                }
                // If just whitespace, remove it
                return listStart + liStart;
            });

            // 2. Fix empty <li> elements that contain nested lists
            // Pattern: <li><ul>...</ul></li> or <li><ol>...</ol></li>
            // This structure should be merged with the previous <li> to create proper nesting
            // Transform: <li>a</li><li><ul><li>b</li></ul></li> -> <li>a<ul><li>b</li></ul></li>
            // BUT: Don't merge if the list item has data-preserve-empty attribute (user intentionally created it)
            // Mark &nbsp; empty items as preserved so they don't get merged away
            html = html.replace(/<li([^>]*)>\s*(?:&nbsp;|\u00A0)\s*(<ul>|<ol>)/gi, (match, attrs, openTag) => {
                if (attrs.includes('data-mdw-indent-wrapper="true"')) {
                    return `<li${attrs}>${openTag}`;
                }
                if (attrs.includes('data-preserve-empty="true"')) {
                    return `<li${attrs}>&nbsp;${openTag}`;
                }
                return `<li${attrs} data-preserve-empty="true">&nbsp;${openTag}`;
            });
            html = html.replace(/<li([^>]*)>(\s|&nbsp;)*(<ul>|<ol>)([\s\S]*?)(<\/ul>|<\/ol>)\s*<\/li>/gi, (match, attrs, space, openTag, content, closeTag) => {
                if (attrs.includes('data-mdw-indent-wrapper="true"')) {
                    return `<li${attrs}>${openTag}${content}${closeTag}</li>`;
                }
                // Check if this list item has data-preserve-empty attribute
                if (attrs.includes('data-preserve-empty="true"')) {
                    // Don't mark for merging - preserve as-is with a special marker
                    // Add &nbsp; to ensure it's not treated as completely empty
                    return `<li${attrs}>&nbsp;${openTag}${content}${closeTag}</li>`;
                }
                // Return a marker that we'll process in a second pass
                return `<li${attrs} data-merge-with-previous="true">${openTag}${content}${closeTag}</li>`;
            });

            // Second pass: merge marked list items with their previous siblings
            html = html.replace(/(<li>[\s\S]*?<\/li>)\s*<li([^>]*) data-merge-with-previous="true">(<ul>|<ol>)([\s\S]*?)(<\/ul>|<\/ol>)<\/li>/gi, (match, prevLi, attrs, openTag, content, closeTag) => {
                // Remove the closing </li> from previous item and append the nested list
                const prevWithoutClosing = prevLi.replace(/<\/li>$/, '');
                return `${prevWithoutClosing}${openTag}${content}${closeTag}</li>`;
            });

            // Clean up any remaining markers (in case there was no previous sibling)
            html = html.replace(/<li([^>]*) data-merge-with-previous="true">/gi, '<li$1>');

            // The space that keeps an empty task visible is not part of its text.
            html = html.replace(/(<input\b[^>]*\btype="checkbox"[^>]*>)(?:\s|&nbsp;)+(?=<\/(?:p|li)>|<[uo]l\b)/gi, '$1');

            // Remove data-preserve-empty attribute AFTER all processing (it's only for processing, not for Turndown)
            html = html.replace(/\s*data-preserve-empty="true"/gi, '');

            // 3. Fix duplicate closing tags like </ul></ul>
            html = html.replace(/(<\/ul>|<\/ol>)\s*\1+/gi, '$1');

            // Remove placeholder <br> (possibly inside empty paragraphs) in empty
            // table cells to avoid broken GFM table output
            html = html.replace(
                /<(td|th)([^>]*)>(?:\s|&nbsp;|<br\b[^>]*>|<p\b[^>]*>(?:\s|&nbsp;|<br\b[^>]*>)*<\/p>)*<\/\1>/gi,
                '<$1$2></$1>'
            );

            // Pre-process HTML to handle empty paragraphs and list items with <br>
            // Replace empty paragraphs with a conversion-specific marker.
            html = html.replace(
                /<p\b[^>]*>(?:\s|&nbsp;)*(?:<br\b[^>]*>(?:\s|&nbsp;)*)?<\/p>/gi,
                `<p>${emptyLineMarker}</p>`
            );

            // Don't remove empty list items - they may have nested lists
            // Instead, ensure empty list items have proper content for Turndown

            // Replace <li><br></li> with <li>&nbsp;</li> to preserve empty items
            html = html.replace(/<li>(<br\b[^>]*>)\s*<\/li>/gi, '<li>&nbsp;</li>');

            // Replace completely empty <li></li> with <li>&nbsp;</li> to preserve empty items
            // This must be done BEFORE handling nested lists
            html = html.replace(/<li>\s*<\/li>/gi, '<li>&nbsp;</li>');

            // Don't add space before nested lists - Turndown will handle it
            // The custom listItem rule will detect empty list items with nested lists

            // Handle <li><br><ul>...</ul></li> - remove <br> before nested list
            html = html.replace(/<li>(<br\b[^>]*>)\s*(<ul>|<ol>)/gi, '<li>$2');


            let markdown = this.turndownService.turndown(html);

            // Resolve the temporary empty-code marker before protecting fenced
            // blocks from the remaining document-level post-processing.
            if (emptyCodeLanguages.length) {
                const emptyCodeMarkerPattern = `${this.escapeRegExp(emptyCodeMarkerPrefix)}(\\d+)${this.escapeRegExp(emptyCodeMarkerSuffix)}`;
                markdown = markdown.replace(
                    new RegExp(`^((?:[ \\t>]*(?:[*+-]|\\d{1,9}[.)])[ \\t]+)*[ \\t>]*\`\`\`)([^\\n]*)\\n([ \\t>]*)${emptyCodeMarkerPattern}\\n\\3\`\`\``, 'gm'),
                    (_match, opening: string, info: string, prefix: string, indexStr: string) =>
                        `${opening}${info || (emptyCodeLanguages[Number(indexStr)] ?? '')}\n${prefix}\n${prefix}\`\`\``
                );
                markdown = markdown.replace(new RegExp(emptyCodeMarkerPattern, 'g'), (_match, indexStr: string) => {
                    const language = emptyCodeLanguages[Number(indexStr)] ?? '';
                    return '```' + language + '\n\n```';
                });
            }

            // From this point onward, transformations target document structure
            // such as lists and blank paragraphs. Keep every fenced block opaque
            // so code content can never be mistaken for that structure.
            const protectedFencedMarkdown = this.protectFencedMarkdown(markdown);
            markdown = protectedFencedMarkdown.markdown;

            // Post-process the markdown to fix indentation and spacing
            // 0. Replace the conversion-specific empty-line marker with an empty line.
            // NOTE:
            // Turndown emits paragraph separators around block placeholders:
            //   A\n\n<marker>\n\nB   and   > A\n> \n> <marker>\n> \n> B
            // Removing the marker line itself keeps exactly one extra separator
            // per empty paragraph (two blank lines / two ">" lines between A and B),
            // matching preserveExtraBlankLines / preserveEmptyBlockquoteLines
            // without depending on trailing-space alternation.
            // For a blockquote that contains only empty paragraphs (no non-empty
            // quoted lines), keep the first marker as a bare ">" so k empty
            // paragraphs serialize to k ">" lines instead of k - 1.
            const linesWithEmptyLineMarkers = markdown.split('\n');
            const emptyLinePattern = new RegExp(
                `^(\\s*(?:>\\s*)*)${this.escapeRegExp(emptyLineMarker)}\\s*$`
            );
            const isMatchingQuotedLine = (line: string, normalizedPrefix: string): boolean => {
                if (line.startsWith(normalizedPrefix)) {
                    const rest = line.slice(normalizedPrefix.length);
                    return rest === '' || /^[ \t]/.test(rest);
                }
                return false;
            };
            const isListLeadingQuotedContentLine = (line: string, normalizedPrefix: string): boolean => {
                const quotePart = normalizedPrefix.trimStart();
                const expectedIndent = normalizedPrefix.length - quotePart.length;
                const listMatch = line.match(
                    /^([ \t]*(?:[*+-]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)((?:>[ \t]?)+)(.*)$/
                );
                if (!listMatch) {
                    return false;
                }
                let listWidth = 0;
                for (const ch of listMatch[1]) {
                    listWidth += ch === '\t' ? 4 - (listWidth % 4) : 1;
                }
                return listWidth === expectedIndent &&
                    listMatch[2].replace(/[ \t]+$/, '') === quotePart &&
                    listMatch[3].trim() !== '' &&
                    listMatch[3].trim() !== emptyLineMarker;
            };
            const isEmptyQuotedLine = (line: string, normalizedPrefix: string): boolean =>
                line.replace(/[ \t]+$/, '') === normalizedPrefix;
            const quoteBlockHasNonEmptyContent = (markerIndex: number, normalizedPrefix: string): boolean => {
                let start = markerIndex;
                while (start > 0 && isMatchingQuotedLine(linesWithEmptyLineMarkers[start - 1], normalizedPrefix)) {
                    start--;
                }
                let end = markerIndex;
                while (end + 1 < linesWithEmptyLineMarkers.length &&
                    isMatchingQuotedLine(linesWithEmptyLineMarkers[end + 1], normalizedPrefix)) {
                    end++;
                }
                if (start > 0 && isListLeadingQuotedContentLine(linesWithEmptyLineMarkers[start - 1], normalizedPrefix)) {
                    return true;
                }
                for (const neighbor of [linesWithEmptyLineMarkers[start - 1], linesWithEmptyLineMarkers[end + 1]]) {
                    const code = protectedFencedMarkdown.contentOf(neighbor);
                    if (code !== undefined && isMatchingQuotedLine(code.split('\n', 1)[0], normalizedPrefix)) {
                        return true;
                    }
                }
                for (let idx = start; idx <= end; idx++) {
                    const candidate = linesWithEmptyLineMarkers[idx];
                    if (!isEmptyQuotedLine(candidate, normalizedPrefix) && !emptyLinePattern.test(candidate)) {
                        return true;
                    }
                }
                return false;
            };
            const hasPrecedingRetainedEmptyQuoteLine = (markerIndex: number, normalizedPrefix: string): boolean => {
                for (let idx = markerIndex - 1; idx >= 0; idx--) {
                    const candidate = linesWithEmptyLineMarkers[idx];
                    if (!isMatchingQuotedLine(candidate, normalizedPrefix)) {
                        break;
                    }
                    // The first marker of an empty-only quote block is converted to
                    // a bare prefix without trailing space before later ones are visited.
                    if (candidate === normalizedPrefix) {
                        return true;
                    }
                }
                return false;
            };
            for (let i = 0; i < linesWithEmptyLineMarkers.length; i++) {
                const emptyLineMatch = linesWithEmptyLineMarkers[i].match(emptyLinePattern);
                if (!emptyLineMatch) {
                    continue;
                }
                const blockquotePrefix = emptyLineMatch[1];
                const hasBlockquotePrefix = blockquotePrefix.replace(/\s/g, '') !== '';
                if (hasBlockquotePrefix) {
                    const normalizedPrefix = blockquotePrefix.replace(/[ \t]+$/, '');
                    if (!quoteBlockHasNonEmptyContent(i, normalizedPrefix) &&
                        !hasPrecedingRetainedEmptyQuoteLine(i, normalizedPrefix)) {
                        linesWithEmptyLineMarkers[i] = normalizedPrefix;
                    } else {
                        linesWithEmptyLineMarkers.splice(i, 1);
                        i--;
                    }
                } else {
                    linesWithEmptyLineMarkers.splice(i, 1);
                    i--;
                }
            }
            markdown = linesWithEmptyLineMarkers.join('\n');
            // A marker that shares its line with other Markdown (an emptied list
            // item "- <marker>", a table cell "| <marker> |", a quote inside a
            // list item) stands for an empty paragraph there: drop it in place.
            markdown = markdown.replace(new RegExp(this.escapeRegExp(emptyLineMarker), 'g'), '');

            // Unescape standalone underscores only at true line/whitespace boundaries
            // while leaving inline code spans and math spans untouched.
            markdown = this.unescapeStandaloneUnderscores(markdown);

            // Remove temporary marker line while keeping preceding hard-break spaces.
            // The line may be indented when the image is inside a list item.
            // The trailing \s* also absorbs the blank lines that follow, so the
            // round trip does not add a blank line each time.
            // Example:
            //   ![img](path)  \n<image-hard-break marker>
            // -> ![img](path)
            markdown = markdown.replace(
                new RegExp(`(^|\\n)(?:\\s*>\\s*|[ \\t]*)${this.escapeRegExp(imageHardBreakTailMarker)}\\s*(?=\\n|$)`, 'g'),
                '$1'
            );
            markdown = markdown.replace(new RegExp(this.escapeRegExp(imageHardBreakTailMarker), 'g'), '');

            // 1. Fix list marker spacing: "<marker>   " -> "<marker> "
            // Spaces and tabs only: the line break after an empty item must not
            // be absorbed, which would join the next item onto its line.
            markdown = markdown.replace(
                new RegExp(`^([ \\t]*)${escapedUnorderedListMarker}[ \\t]{2,}`, 'gm'),
                `$1${unorderedListMarker} `
            );

            // 2. Replace the empty-list marker and remove following whitespace-only lines.
            // Convert it to &nbsp; so nested empty items don't get parsed as headings.
            markdown = markdown.replace(
                new RegExp(this.escapeRegExp(emptyListItemMarker), 'g'),
                '&nbsp;'
            );

            // Then, remove whitespace-only lines that appear after empty list items
            const linesForEmptyItemCleanup = markdown.split('\n');
            const cleanedLinesForEmptyItem: string[] = [];
            const emptyUnorderedListItemPattern = new RegExp(`^\\s*${escapedUnorderedListMarker}\\s*(?:&nbsp;)?\\s*$`);
            for (let i = 0; i < linesForEmptyItemCleanup.length; i++) {
                const line = linesForEmptyItemCleanup[i];
                const prevLine = i > 0 ? linesForEmptyItemCleanup[i - 1] : '';

                // Skip whitespace-only lines that come after an empty list item marker
                // Empty list item pattern: any amount of whitespace, then "<marker> ", then optional whitespace, then end of line
                if (line.trim() === '' && line.length > 0) {
                    const isAfterEmptyListItem = emptyUnorderedListItemPattern.test(prevLine);
                    if (isAfterEmptyListItem) {
                        continue;
                    }
                }
                cleanedLinesForEmptyItem.push(line);
            }
            markdown = cleanedLinesForEmptyItem.join('\n');

            // 3. Turndown already handles list indentation according to current options
            // Don't modify indentation as it may break nested list structure

            // 4. Handle empty list items (those with just whitespace)
            // Normalize truly empty markers while preserving &nbsp; for empty items
            markdown = markdown.replace(
                new RegExp(`^([ \\t]*)${escapedUnorderedListMarker}[ \\t]*$`, 'gm'),
                `$1${unorderedListMarker} `
            );
            // An item's content may start one line below its marker, not two.
            markdown = markdown.replace(
                new RegExp(`^([ \\t]*(?:${escapedUnorderedListMarker}|\\d{1,9}[.)]) \\n)\\n+(?=(.*\\S.*))`, 'gm'),
                (match, line: string, next: string) =>
                    (protectedFencedMarkdown.contentOf(next) ?? next).search(/\S/) > line.search(/\S/) ? line : match
            );

            // 4. Fix pattern "<marker> <marker> " (empty list item followed by nested list on same line)
            // Convert to "<marker> \n<indent><marker> " (empty parent item + nested child item)
            // Only spaces and tabs may separate the markers: an empty item on its
            // own line followed by the next item must not nest that item.
            markdown = markdown.replace(
                new RegExp(`^([ \\t]*)${escapedUnorderedListMarker}[ \\t]+${escapedUnorderedListMarker}[ \\t]+`, 'gm'),
                (_match, indent: string) => {
                    // Calculate the indentation for the nested list.
                    const nestedIndent = indent + listIndent;
                    return `${indent}${unorderedListMarker} \n${nestedIndent}${unorderedListMarker} `;
                }
            );

            markdown = restorePreservedEmptyListChildIndents(markdown, documentText);

            // Don't trim trailing whitespace - it may be part of code blocks
            // Just ensure we end with a single newline
            if (!markdown.endsWith('\n')) {
                markdown += '\n';
            }
            const restoreSpaces = (value: string): string => value.replace(
                new RegExp(`${this.escapeRegExp(spaceNamespace)}(\\d+)END`, 'g'),
                (_match, count) => ' '.repeat(Number(count)));
            const restore = (value: string): string => {
                const restoredContent = preservedSource.restore(protectedCallouts.restore(protectedFootnotes.restore(
                    protectedOpaqueSources.restore(this.restoreFrontMatterBlocks(this.restoreDollarMathBlocks(
                        protectedFencedMarkdown.restore(value), mathBlockFenceInfo
                    ), frontMatterFenceInfo))
                )));
                return protectedTocs.restore(emphasisSerializer.restore(protectedInlineSyntax.restore(restoreSpaces(restoredContent.replace(
                    new RegExp(`${this.escapeRegExp(zeroWidthNamespace)}(200b|2060|feff)END`, 'g'),
                    (_match, characterCode) => String.fromCharCode(parseInt(characterCode, 16))
                )))));
            };
            const restoredMarkdown = restore(markdown);
            // Nested note conversion can carry a parent conversion's generated
            // TOC placeholder. Only those exact host-created markers may pass
            // through; the outer conversion restores and validates them later.
            // The caller restores its own markers, which text can follow directly.
            this.assertNoLeakedPlaceholderMarkers((footnoteContext.trustedPlaceholders || [])
                .reduce((value, marker) => value.split(marker).join(' '), restoredMarkdown), documentText);
            if (footnoteContext.depth !== 0 || footnoteContext.preserveSource === false) {
                return restoredMarkdown;
            }
            // How a part is written also depends on what is around it, so what was
            // written for another file, or before a change elsewhere, does not apply.
            if (documentText.replace(/\r\n?/g, '\n') !== this.convertedRegionsText) {
                this.convertedRegions.clear();
            }
            // Keeping the layout can replace the cache.
            const original = readSource();
            const merged = this.keepSourceLayout(restoredMarkdown, document, originalDocument,
                restoreSpaces(editedHtml), sessionTrustedSources);
            this.convertedRegionsText = merged === restoredMarkdown
                ? this.preserveLiteralSourceSpelling(markdown, document, restore, restoredMarkdown)
                : merged;
            const textEdit = this.applyTextEdit(this.convertedRegionsText, original, document, restoreSpaces(editedHtml));
            if (textEdit !== null) {
                this.convertedRegions.clear();
                this.convertedRegionsText = textEdit;
            }
            history?.write(this.convertedRegionsText);
            return this.convertedRegionsText;
        } catch (error) {
            console.error('Error converting HTML to Markdown:', error);
            throw error;
        } finally {
            this.currentEmptyListItemMarker = previousEmptyListItemMarker;
            this.currentMathBlockFenceInfo = previousMathBlockFenceInfo;
            this.currentFrontMatterFenceInfo = previousFrontMatterFenceInfo;
            this.currentConversionDocumentText = previousConversionDocumentText;
            this.currentEmphasisSerializer = previousEmphasisSerializer;
        }
    }

    public normalizeLineEndingsForDocument(
        markdown: string,
        document: vscode.TextDocument
    ): string {
        const normalized = markdown.replace(/\r\n?/g, '\n');
        return document.eol === vscode.EndOfLine.CRLF
            ? normalized.replace(/\n/g, '\r\n')
            : normalized;
    }

    private mergeAdjacentInlineSpansInRoot(root: DominoElementLike): boolean {
        let changed = false;
        const isStrike = (node: DominoNodeLike | null | undefined): node is DominoElementLike =>
            !!node && node.nodeType === 1 && /^(?:DEL|S|STRIKE)$/.test(node.nodeName);
        // Raw HTML tags are shown in CODE elements of their own. They are saved
        // from their recorded source, so joining them would drop every tag but one.
        const isInlineCode = (node: DominoNodeLike | null | undefined): node is DominoElementLike =>
            !!node && node.nodeType === 1 && node.nodeName === 'CODE' && node.parentNode?.nodeName !== 'PRE' &&
            !node.hasAttribute?.('data-mdw-opaque-source');
        const decodeHex = (value: string | null | undefined): string =>
            value && /^[0-9a-f]+$/i.test(value) ? Buffer.from(value, 'hex').toString('utf8') : '';
        const readInlineCodeText = (node: DominoElementLike): string => {
            const whitespace = node.getAttribute?.('data-mdw-code-whitespace');
            if (whitespace) {
                return decodeHex(whitespace);
            }
            return `${decodeHex(node.getAttribute?.('data-mdw-code-leading'))}${String(node.textContent || '')}${decodeHex(node.getAttribute?.('data-mdw-code-trailing'))}`;
        };

        const visit = (parent: DominoNodeLike): void => {
            let child = parent.firstChild;
            while (child) {
                if (child.nodeType === 1) {
                    if (isStrike(child)) {
                        while (isStrike(child.nextSibling)) {
                            const next = child.nextSibling;
                            while (next.firstChild) {
                                child.appendChild(next.firstChild);
                            }
                            next.remove();
                            changed = true;
                        }
                    } else if (isInlineCode(child)) {
                        while (isInlineCode(child.nextSibling)) {
                            const next = child.nextSibling;
                            const combined = readInlineCodeText(child) + readInlineCodeText(next);
                            child.removeAttribute?.('data-mdw-code-whitespace');
                            child.removeAttribute?.('data-mdw-code-leading');
                            child.removeAttribute?.('data-mdw-code-trailing');
                            child.textContent = combined;
                            next.remove();
                            changed = true;
                        }
                    }
                    visit(child);
                }
                child = child.nextSibling;
            }
        };
        visit(root);
        return changed;
    }

    private normalizeTableGridInRoot(root: DominoElementLike): boolean {
        let changed = false;
        for (const table of Array.from<DominoElementLike>(root.querySelectorAll('table'))) {
            const rows = Array.from<DominoElementLike>(table.rows || []);
            const width = rows.reduce((max, row) => Math.max(max, (row.cells || []).length), 0);
            if (!rows.length || rows.every(row => (row.cells || []).length === width &&
                Array.from<DominoElementLike>(row.cells || []).every(cell => cell.colSpan === 1 && cell.rowSpan === 1))) {continue;}
            const layout = (expand: boolean): (DominoElementLike | null)[][] | null => {
                const grid: (DominoElementLike | null)[][] = rows.map(() => []);
                let occupied = 0;
                for (let r = 0; r < rows.length; r++) {
                    let column = 0;
                    for (const cell of Array.from<DominoElementLike>(rows[r].cells || [])) {
                        const columns = expand ? Math.max(1, Math.min(1000, cell.colSpan || 1)) : 1;
                        let groupEnd = r + 1;
                        while (groupEnd < rows.length && rows[groupEnd].parentNode === rows[r].parentNode) {groupEnd++;}
                        const rowCount = expand ? Math.min(cell.rowSpan === 0 ? groupEnd - r : Math.max(1, cell.rowSpan), groupEnd - r) : 1;
                        while (Array.from({ length: columns }, (_, c) => grid[r][column + c]).some(value => value !== undefined)) {column++;}
                        occupied += columns * rowCount;
                        // Extreme spans must not multiply a small clipboard into
                        // millions of cells. Flatten those spans, retaining every
                        // original cell, rather than dropping content.
                        if (expand && occupied > 100_000) {return null;}
                        for (let y = r; y < r + rowCount; y++) {
                            for (let x = column; x < column + columns; x++) {grid[y][x] = null;}
                        }
                        grid[r][column] = cell;
                        column += columns;
                    }
                }
                return grid;
            };
            const grid = layout(true) || layout(false)!;
            const columns = grid.reduce((max, row) => Math.max(max, row.length), 0);
            rows.forEach((row, index) => {
                const cells = grid[index];
                const count = index === 0 ? columns : Math.max(cells.length, columns > 0 ? 1 : 0);
                const replacement = root.ownerDocument.createDocumentFragment();
                for (let column = 0; column < count; column++) {
                    const cell = cells[column] || root.ownerDocument.createElement(index === 0 ? 'th' : 'td');
                    cell.removeAttribute('colspan');
                    cell.removeAttribute('rowspan');
                    replacement.appendChild(cell);
                }
                while (row.firstChild) {row.removeChild(row.firstChild);}
                row.appendChild(replacement);
            });
            changed = true;
        }
        return changed;
    }

    private convertWebviewUrisToRelativePathsInRoot(root: DominoElementLike, document: vscode.TextDocument): boolean {
        let changed = false;
        for (const image of Array.from<DominoElementLike>(root.querySelectorAll('img'))) {
            const markdownPath = (image.getAttribute('data-md-path') || '').trim();
            if (markdownPath) {
                // Keep unresolved/blocked images in Markdown even when they do
                // not have a display src yet. Decode/escape attributes via DOM.
                image.setAttribute('src', markdownPath);
                image.removeAttribute('data-md-path');
                changed = true;
                continue;
            }
            let src = image.getAttribute('src') || '';
            try { src = decodeURIComponent(src); } catch { /* Keep the original path. */ }
            if (!src.startsWith('/')) { continue; }
            const directory = document.uri.with({ path: path.posix.dirname(document.uri.path) }).fsPath;
            let relative = path.relative(directory, src).replace(/\\/g, '/');
            if (!relative || relative.startsWith('..')) { relative = src.replace(/\\/g, '/'); }
            image.setAttribute('src', relative);
            changed = true;
        }
        return changed;
    }

    /**
     * Unescape standalone `\_` at line/whitespace boundaries while preserving
     * backslashes inside inline code spans (`...`) and TeX math (`$...$` / `$$...$$`).
     */
    private unescapeStandaloneUnderscores(markdown: string): string {
        let out = '';
        let i = 0;
        const len = markdown.length;
        while (i < len) {
            const ch = markdown[i];
            if (ch === '`') {
                let runEnd = i;
                while (runEnd < len && markdown[runEnd] === '`') {
                    runEnd++;
                }
                const fenceLen = runEnd - i;
                let search = runEnd;
                let closeStart = -1;
                while (search < len) {
                    const nextTick = markdown.indexOf('`', search);
                    if (nextTick === -1) { break; }
                    let nextEnd = nextTick;
                    while (nextEnd < len && markdown[nextEnd] === '`') {
                        nextEnd++;
                    }
                    if (nextEnd - nextTick === fenceLen) {
                        closeStart = nextTick;
                        break;
                    }
                    search = nextEnd;
                }
                if (closeStart !== -1) {
                    const spanEnd = closeStart + fenceLen;
                    out += markdown.slice(i, spanEnd);
                    i = spanEnd;
                } else {
                    out += markdown.slice(i, runEnd);
                    i = runEnd;
                }
                continue;
            }
            if (ch === '$') {
                const escaped = i > 0 && markdown[i - 1] === '\\';
                if (!escaped && markdown[i + 1] === '$') {
                    const close = markdown.indexOf('$$', i + 2);
                    if (close !== -1) {
                        out += markdown.slice(i, close + 2);
                        i = close + 2;
                        continue;
                    }
                } else if (!escaped && i + 1 < len && markdown[i + 1] !== '$' && !/\s/.test(markdown[i + 1])) {
                    let j = i + 1;
                    let closed = -1;
                    while (j < len && markdown[j] !== '\n' && markdown[j] !== '\r') {
                        if (markdown[j] === '\\') {
                            j += 2;
                            continue;
                        }
                        if (markdown[j] === '$') {
                            if (j + 1 >= len || !/\d/.test(markdown[j + 1])) {
                                closed = j;
                            }
                            break;
                        }
                        j++;
                    }
                    if (closed !== -1) {
                        out += markdown.slice(i, closed + 1);
                        i = closed + 1;
                        continue;
                    }
                }
            }
            if (ch === '\\' && markdown[i + 1] === '_') {
                const prev = i === 0 ? '\n' : markdown[i - 1];
                const next = i + 2 >= len ? '\n' : markdown[i + 2];
                if ((prev === '\n' || prev === ' ' || prev === '\t') &&
                    (next === '\n' || next === '\r' || next === ' ' || next === '\t')) {
                    out += '_';
                    i += 2;
                    continue;
                }
            }
            out += ch;
            i++;
        }
        return out;
    }
}
