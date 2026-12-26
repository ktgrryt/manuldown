import * as vscode from 'vscode';
import { marked, Token, Tokens, Links } from 'marked';
import { getNonce } from '../utils/getNonce';
import { sanitizeSvgDataUrl } from '../utils/svgSanitizer';
import { closingBracket } from '../utils/markdownImagePaths';
import { MAX_EDITABLE_FOOTNOTE_DEPTH, numberFootnotes, parseFootnoteDefinition } from './Footnotes';
import type { MarkdownSourceBlock, RenderedFragments } from './MarkdownSource';
import { emptyMarkdownTocHtml, markdownTocRanges, parseMarkdownTocBlock, renderMarkdownTocs } from './MarkdownToc';
import { calloutRanges, parseCallout, renderCallout, unsupportedCalloutSource } from './Callouts';
import { boundedBlockquote, markdownNesting, MAX_CALLOUT_DEPTH, MAX_QUOTE_DEPTH, withMarkdownNesting } from './MarkdownNesting';
import { matchTableHeaderCommentPrefix, renderConfiguredTableHtml, TableHeaderConfig } from './TableHeaders';
import { detectListIndentSize as detectSharedListIndentSize } from './MarkdownListIndent';
import { getFencedCodeLines, getVisualIndentWidth, stripBlockquotePrefix } from './FencedCode';

/** The width of `text` after `before` on its line, with a tab stop every four columns. */
function widthAfter(before: string, text: string): number {
    const columnAfter = (value: string, start: number): number =>
        Array.from(value).reduce((column, char) => column + (char === '\t' ? 4 - column % 4 : 1), start);
    const start = columnAfter(before, 0);
    return columnAfter(text, start) - start;
}

function escapeOpaqueSourceForHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function encodeOpaqueSource(value: string): string {
    return Buffer.from(value, 'utf8').toString('base64');
}

function renderOpaqueSource(value: string, kind: string, block: boolean): string {
    const encodedSource = encodeOpaqueSource(value);
    const escapedSource = escapeOpaqueSourceForHtml(value);
    if (block) {
        return `<pre class="mdw-opaque-source" contenteditable="false" title="Preserved Markdown source (read-only)" data-mdw-opaque-kind="${kind}" data-mdw-opaque-source="${encodedSource}"><code class="language-markdown">${escapedSource}</code></pre>\n`;
    }
    return `<code class="mdw-opaque-source" contenteditable="false" title="Preserved Markdown source (read-only)" data-mdw-opaque-kind="${kind}" data-mdw-opaque-source="${encodedSource}">${escapedSource}</code>`;
}

/**
 * A table cell or an ATX heading can only hold a line break as "<br>", which the editor
 * writes there itself. Show it as a break instead of as read-only HTML source.
 */
function markSingleLineBreaks(tokens: Token[]): void {
    const mark = (inlineTokens: Token[]) => marked.walkTokens(inlineTokens, token => {
        if (token.type === 'html' && /^<br[ \t]*\/?>$/i.test(token.raw)) {
            (token as Tokens.HTML & { singleLineBreak?: boolean }).singleLineBreak = true;
        }
    });
    marked.walkTokens(tokens, token => {
        if (token.type === 'heading') {
            mark((token as Tokens.Heading).tokens);
        } else if (token.type === 'table') {
            const { header, rows } = token as Tokens.Table;
            for (const row of [header, ...rows]) {
                row.forEach(cell => mark(cell.tokens));
            }
        }
    });
}

function parseFrontMatter(source: string): {
    format: 'yaml' | 'toml';
    close: '---' | '...' | '+++';
    body: string;
} | null {
    const normalized = source.replace(/\r\n?/g, '\n');
    const match =
        normalized.match(/^\uFEFF?(---)[ \t]*\n([\s\S]*?\n)?(---|\.\.\.)[ \t]*(?:\n|$)/) ??
        normalized.match(/^\uFEFF?(\+\+\+)[ \t]*\n([\s\S]*?\n)?(\+\+\+)[ \t]*(?:\n|$)/);
    if (!match) { return null; }
    const open = match[1];
    const close = match[3] as '---' | '...' | '+++';
    return {
        format: open === '+++' ? 'toml' : 'yaml',
        close,
        body: match[2] ?? '',
    };
}

function renderFrontMatter(source: string): string {
    const parsed = parseFrontMatter(source);
    if (!parsed) {
        return renderOpaqueSource(source, 'front-matter', true);
    }
    const language = parsed.format;
    const closeAttr = parsed.close === '...' ? ' data-mdw-front-matter-close="..."' : '';
    const code = parsed.body === '' ? '\n' : parsed.body;
    return `<pre class="mdw-front-matter" data-mdw-front-matter="${language}"${closeAttr}><code class="language-${language}">${escapeOpaqueSourceForHtml(code)}</code></pre>\n`;
}

function referenceLabel(raw: string): string | undefined {
    if (!/^!?\[/.test(raw) || !raw.endsWith(']')) { return; }
    const opening = raw.indexOf('[');
    const closing = closingBracket(raw, opening);
    if (closing < 0 || raw[closing + 1] === '(') { return; }
    return raw.slice(closing + 2, -1) || raw.slice(opening + 1, closing);
}

function escapeAttribute(value: string): string {
    return escapeOpaqueSourceForHtml(value);
}

function escapeMarkdownAttribute(value: string): string {
    return escapeAttribute(value).replace(/&amp;(?=(?:[A-Za-z][A-Za-z0-9]+|#[0-9]+|#[xX][0-9A-Fa-f]+);)/g, '&');
}

function imageAltAttribute(raw: string, fallback: string): string {
    const closing = raw.startsWith('![') ? closingBracket(raw, 1) : -1;
    if (closing < 0) { return escapeAttribute(fallback); }
    const alt = raw.slice(2, closing).replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1');
    // Decode Markdown entity references when HTML reads the attribute,
    // while still escaping quotes and angle brackets for HTML safety.
    return escapeMarkdownAttribute(alt);
}

// "$$" on a line of its own (up to three spaces of indentation) opens a display
// formula whose first closing "$$" ends its line. Never combine neighboring
// inline display formulas into one block. Like a paragraph, it cannot span a
// blank line. A copied non-breaking space after the closing delimiter is also
// trailing whitespace, not prose that changes the formula into an inline node.
const mathBlockPattern = / {0,3}\$\$((?:(?!\$\$|\n[ \t]*\n)[\s\S])*?)\$\$[ \t\u00A0]*(?=\n|$)/y;

function matchMathBlock(source: string, index: number): RegExpExecArray | null {
    mathBlockPattern.lastIndex = index;
    return mathBlockPattern.exec(source);
}

/** The TeX of a "$$" block, without the line breaks after/before its delimiters. */
function mathBlockTex(content: string): string {
    const tex = content.replace(/^[ \t]*\n/, '').replace(/\n[ \t]*$/, '');
    return tex.includes('\n') ? tex : tex.trim();
}

function renderMath(tex: string, mode: 'inline' | 'display'): string {
    return `<span class="mdw-math" data-mdw-math="${mode}" contenteditable="false">${escapeOpaqueSourceForHtml(tex)}</span>`;
}

marked.use({
    breaks: true,
    gfm: true,
    pedantic: false,
    tokenizer: {
        tag(src: string) {
            const token = marked.Tokenizer.prototype.tag.call(this, src);
            // ManulDown renders all raw HTML as read-only opaque source and never
            // emits unescaped HTML blocks. Keeping inRawBlock disabled prevents
            // Marked from marking subsequent text tokens as pre-escaped raw HTML.
            this.lexer.state.inRawBlock = false;
            if (token && 'inRawBlock' in token) {
                token.inRawBlock = false;
            }
            return token;
        }
    },
    renderer: {
        text(token: Tokens.Text | Tokens.Escape) {
            if ('tokens' in token && token.tokens) {
                return this.parser.parseInline(token.tokens);
            }
            return marked.Renderer.prototype.text.call(this, { ...token, escaped: false });
        }
    },
    extensions: [
        {
            name: 'nestingSource',
            renderer(token) { return renderOpaqueSource(token.raw, token.kind, true); }
        },
        {
            name: 'blockquote',
            level: 'block',
            tokenizer(source: string) { return boundedBlockquote((this.lexer as any).tokenizer, source); }
        },
        {
            name: 'callout',
            level: 'block',
            // Deliberately do not interrupt paragraphs: their inline syntax can
            // include multiline code spans with literal directive examples.
            tokenizer(source: string) {
                const callout = parseCallout(source);
                if (callout) {
                    const nesting = markdownNesting(this.lexer);
                    if (callout.format === 'quote' && nesting.quotes >= MAX_QUOTE_DEPTH) {
                        return { type: 'nestingSource', raw: callout.raw, kind: 'callout-source' };
                    }
                    if (nesting.callouts >= MAX_CALLOUT_DEPTH) {
                        return { type: 'nestingSource', raw: callout.raw, kind: 'callout-source' };
                    }
                    nesting.callouts++;
                    try {
                        if (callout.format === 'quote') {
                            // Let Marked determine the whole quote's boundary. Lazy
                            // continuation and adjacent quote constructs that cannot
                            // be represented exactly remain ordinary blockquotes.
                            const quote = (this.lexer as any).tokenizer.blockquote(source) as Tokens.Blockquote | undefined;
                            const stripTrailingLf = (value: string): string => {
                                let end = value.length;
                                while (end > 0 && value.charCodeAt(end - 1) === 10) { end--; }
                                return value.slice(0, end);
                            };
                            if (!quote || stripTrailingLf(quote.raw) !== stripTrailingLf(callout.raw)) {return;}
                        }
                        const lexerState = (this.lexer as any).state;
                        const previousTop = lexerState?.top;
                        if (lexerState) {
                            lexerState.top = true;
                        }
                        try {
                            return { type: 'callout', raw: callout.raw, callout, tokens: this.lexer.blockTokens(callout.body) };
                        } finally {
                            if (lexerState) {
                                lexerState.top = previousTop;
                            }
                        }
                    } finally {
                        nesting.callouts--;
                    }
                }
                const raw = unsupportedCalloutSource(source);
                return raw ? { type: 'callout', raw, unsupported: true } : undefined;
            },
            renderer(token) {
                return token.unsupported ? renderOpaqueSource(token.raw, 'callout-source', true)
                    : renderCallout(token.callout, this.parser.parse(token.tokens!));
            }
        },
        {
            name: 'markdownToc',
            level: 'block',
            tokenizer(source: string) {
                const parsed = parseMarkdownTocBlock(source);
                return parsed ? { type: 'markdownToc', raw: parsed.raw, maxLevel: parsed.maxLevel } : undefined;
            },
            renderer(token: any) { return emptyMarkdownTocHtml(token.maxLevel); }
        },
        {
            name: 'manuldownTable',
            level: 'block',
            tokenizer(source: string) {
                const prefix = matchTableHeaderCommentPrefix(source);
                if (!prefix) {
                    return undefined;
                }
                const tableToken = (this.lexer as any).tokenizer.table(prefix.rest) as Tokens.Table | undefined;
                if (!tableToken) {
                    return undefined;
                }
                return {
                    type: 'manuldownTable',
                    raw: prefix.raw + tableToken.raw,
                    config: prefix.config,
                    tokens: [tableToken],
                };
            },
            renderer(token) {
                const tableToken = token.tokens?.[0] as Tokens.Table | undefined;
                if (!tableToken) {
                    return '';
                }
                return renderConfiguredTableHtml(
                    tableToken,
                    inlineTokens => this.parser.parseInline(inlineTokens),
                    token.config as TableHeaderConfig
                );
            }
        },
        {
            name: 'listSourceIndent',
            // Only the per-document lexer below creates these tokens. Keeping
            // the marker outside the following block lets Marked recognize an
            // item's leading quote, heading or code fence normally.
            renderer(token) {
                if (typeof token.checked === 'boolean') {
                    const checkedAttr = token.checked ? 'checked="" ' : '';
                    return `<input ${checkedAttr}type="checkbox"> ${String(token.marker ?? '')}`;
                }
                if (typeof token.definitions === 'string') {
                    return token.marker + renderOpaqueSource(token.definitions, 'reference-definition', true);
                }
                return token.raw;
            }
        },
        {
            name: 'mathBlock',
            level: 'block',
            start(source: string) {
                // Marked cuts the current paragraph where this returns, and a
                // cut it cannot use corrupts the paragraph's raw source. Report
                // only a later line where a complete block actually starts.
                // A paragraph cannot cross a blank line, so never scan past
                // the first blank line (keeps repeated paragraphs linear).
                const blankLine = /\n[ \t]*\n/.exec(source);
                const limit = blankLine ? blankLine.index : source.length;
                for (let index = source.indexOf('$$'); index >= 0 && index < limit; index = source.indexOf('$$', index + 2)) {
                    const lineStart = source.lastIndexOf('\n', index) + 1;
                    if (lineStart > 0 && /^ {0,3}$/.test(source.slice(lineStart, index)) &&
                        matchMathBlock(source, lineStart)) {
                        return lineStart;
                    }
                }
                return undefined;
            },
            tokenizer(source: string) {
                const match = matchMathBlock(source, 0);
                return match ? { type: 'mathBlock', raw: match[0], tex: mathBlockTex(match[1]) } : undefined;
            },
            renderer(token) {
                // The same HTML as a "```math" fence, which the editor shows as a
                // formula. The attribute keeps the "$$" delimiters on save.
                const code = `${String(token.tex)}\n`;
                return `<pre><code class="language-math" data-mdw-math-delimiter="$$">${escapeOpaqueSourceForHtml(code)}</code></pre>\n`;
            }
        },
        {
            name: 'mathSource',
            level: 'inline',
            start(source: string) { return source.indexOf('$'); },
            tokenizer(source: string) {
                const match = /^\$\$[\s\S]+?\$\$/.exec(source) || /^\$(?![$\s])(?:\\[^\r\n]|[^\\$\r\n])+?\$(?!\d)/.exec(source);
                if (match && !/\s\$$/.test(match[0])) {
                    return { type: 'mathSource', raw: match[0] };
                }
                return undefined;
            },
            renderer(token) {
                const raw = String(token.raw);
                return raw.startsWith('$$')
                    ? renderMath(raw.slice(2, -2), 'display')
                    : renderMath(raw.slice(1, -1), 'inline');
            }
        },
        {
            name: 'footnoteReference',
            level: 'inline',
            start(source: string) { return source.indexOf('[^'); },
            tokenizer(source: string) {
                const match = /^\[\^([^\[\]\s\\]+)\]/.exec(source);
                if (!match) {
                    return;
                }
                return { type: 'footnoteReference', raw: match[0], label: match[1] };
            },
            renderer(token) {
                const label = String(token.label);
                const key = encodeURIComponent(label);
                return `<sup class="mdw-footnote-ref" data-mdw-footnote-ref="${escapeAttribute(key)}" contenteditable="false"><a href="#mdw-fn-${escapeAttribute(key)}" title="Footnote ${escapeAttribute(label)}">1</a></sup>`;
            }
        },
        {
            name: 'br',
            renderer(token) {
                const breakToken = token as Tokens.Br;
                const prefix = breakToken.raw.endsWith('\n')
                    ? breakToken.raw.slice(0, -1)
                    : breakToken.raw;
                const encodedPrefix = Buffer.from(prefix, 'utf8').toString('hex');
                const isSoftBreak = !prefix.endsWith('\\') && !/ {2,}$/.test(prefix);
                const softBreakAttribute = isSoftBreak
                    ? ' data-mdw-soft-break="true"'
                    : '';
                return `<br${softBreakAttribute} data-mdw-break-prefix="${encodedPrefix}">`;
            }
        },
        {
            name: 'heading',
            renderer(token) {
                const headingToken = token as Tokens.Heading;
                const setextMatch = headingToken.raw.match(/\r?\n {0,3}([=-]+)[ \t]*(?:\r?\n)*$/);
                const setextAttributes = setextMatch && headingToken.depth <= 2
                    ? ` data-mdw-heading-style="setext" data-mdw-heading-marker-length="${setextMatch[1].length}"`
                    : '';
                const content = this.parser.parseInline(headingToken.tokens);
                return `<h${headingToken.depth}${setextAttributes}>${content}</h${headingToken.depth}>\n`;
            }
        },
        {
            name: 'html',
            renderer(token) {
                const htmlToken = token as Tokens.HTML & { singleLineBreak?: boolean };
                if (htmlToken.singleLineBreak) {
                    return '<br>';
                }
                return renderOpaqueSource(
                    htmlToken.raw,
                    htmlToken.block ? 'raw-html-block' : 'raw-html-inline',
                    htmlToken.block === true
                );
            }
        },
        {
            name: 'link',
            renderer(token) {
                const linkToken = token as Tokens.Link;
                const reference = referenceLabel(linkToken.raw);
                if (!reference) {
                    // Keep local heading fragments readable in the link field,
                    // including links inserted by earlier encoded versions.
                    if (linkToken.href.startsWith('#')) {
                        let fragment = linkToken.href;
                        try {
                            fragment = decodeURIComponent(fragment);
                        } catch {
                            return false;
                        }
                        if (/[^\x00-\x7F]/.test(fragment) && /^#[\p{L}\p{M}\p{N}_-]+$/u.test(fragment)) {
                            const content = this.parser.parseInline(linkToken.tokens);
                            const title = linkToken.title
                                ? ` title="${escapeAttribute(linkToken.title)}"`
                                : '';
                            return `<a href="${escapeAttribute(fragment)}"${title}>${content}</a>`;
                        }
                    }
                    return false;
                }
                const content = this.parser.parseInline(linkToken.tokens);
                const title = linkToken.title
                    ? ` title="${escapeAttribute(linkToken.title)}"`
                    : '';
                if (content.includes('<img ')) {
                    return `<a href="${escapeAttribute(linkToken.href)}"${title} contenteditable="false" data-mdw-reference-label="${escapeAttribute(reference)}">${content}</a>`;
                }
                return `<a href="${escapeAttribute(linkToken.href)}"${title} contenteditable="false" data-mdw-opaque-kind="reference-link" data-mdw-opaque-source="${encodeOpaqueSource(linkToken.raw)}">${content}</a>`;
            }
        },
        {
            name: 'image',
            renderer(token) {
                const imageToken = token as Tokens.Image;
                const reference = referenceLabel(imageToken.raw);
                if (!reference) {
                    let href: string;
                    try {
                        href = encodeURI(imageToken.href).replace(/%25/g, '%');
                    } catch {
                        return false;
                    }
                    const title = imageToken.title ? ` title="${escapeMarkdownAttribute(imageToken.title)}"` : '';
                    return `<img src="${escapeAttribute(href)}" alt="${imageAltAttribute(imageToken.raw, imageToken.text)}"${title}>`;
                }
                const title = imageToken.title
                    ? ` title="${escapeAttribute(imageToken.title)}"`
                    : '';
                // Keep the reference separate from the editable size in the description.
                return `<img src="${escapeAttribute(imageToken.href)}" alt="${imageAltAttribute(imageToken.raw, imageToken.text)}"${title} data-mdw-reference-label="${escapeAttribute(reference)}">`;
            }
        }
    ]
});

export class MarkdownDocument {
    private referenceLinks: Links | undefined;
    private static readonly blanklineMarkerHtml = '<p data-mdw-blankline="true"><br></p>';
    private static readonly imageHardBreakMarkerAttr = 'data-mdw-image-hardbreak="true"';
    private static readonly imageHardBreakPlaceholderHtml = '<p data-mdw-image-hardbreak-placeholder="true"><br></p>';
    private static readonly commonHtmlTagNames = new Set([
        'a', 'abbr', 'address', 'area', 'article', 'aside', 'audio',
        'b', 'bdi', 'bdo', 'blockquote', 'body', 'br', 'button',
        'canvas', 'caption', 'cite', 'code', 'col', 'colgroup',
        'data', 'datalist', 'dd', 'del', 'details', 'dfn', 'dialog', 'div', 'dl', 'dt',
        'em',
        'fieldset', 'figcaption', 'figure', 'footer', 'form',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr', 'html',
        'i', 'iframe', 'img', 'input', 'ins',
        'kbd',
        'label', 'legend', 'li', 'link',
        'main', 'map', 'mark', 'menu', 'meta', 'meter',
        'nav', 'noscript',
        'object', 'ol', 'optgroup', 'option', 'output',
        'p', 'picture', 'pre', 'progress',
        'q',
        'rp', 'rt', 'ruby',
        's', 'samp', 'script', 'section', 'select', 'slot', 'small', 'source', 'span', 'strong', 'style', 'sub', 'summary', 'sup',
        'table', 'tbody', 'td', 'template', 'textarea', 'tfoot', 'th', 'thead', 'time', 'title', 'tr', 'track',
        'u', 'ul',
        'var', 'video',
        'wbr'
    ]);

    private fragmentContext?: ReturnType<MarkdownDocument['createFragmentContext']>;

    constructor(
        private readonly document: vscode.TextDocument,
        private readonly webview?: vscode.Webview,
        private readonly footnoteContext: {
            depth: number; links: Links; calloutDepth?: number; listIndent?: number | null; markers?: Map<string, string>;
        } | undefined = undefined
    ) { }

    public toHtml(): string {
        return withMarkdownNesting(this.footnoteContext?.calloutDepth ?? 0, () => this.renderHtml());
    }

    private renderHtml(): string {
        const markdown = this.document.getText();
        try {
            const opaqueBlockProtection = this.protectNonRenderedMarkdown(markdown);
            // After the opaque pass, so code inside preserved raw HTML stays as it is.
            const codeInfoProtection = this.protectFencedCodeInfoStrings(
                this.normalizeIgnoredLineWhitespace(opaqueBlockProtection.markdown)
            );
            const codeTabProtection = this.protectFencedCodeTabs(codeInfoProtection.markdown);
            const blanklineMarker = this.createPlaceholderMarker(
                opaqueBlockProtection.markdown,
                'BLANK_LINE'
            );
            const listIndentWrapperMarker = this.createPlaceholderMarker(
                opaqueBlockProtection.markdown,
                'LIST_INDENT_WRAPPER'
            );
            const listEndMarker = `<!--${this.createPlaceholderMarker(opaqueBlockProtection.markdown, 'LIST_END')}-->\n`;
            const listIndentMarkerPrefix = this.createPlaceholderMarker(
                opaqueBlockProtection.markdown,
                'LIST_INDENT'
            );
            const blockquoteEmptyLineMarker = this.createPlaceholderMarker(
                opaqueBlockProtection.markdown,
                'BLOCKQUOTE_EMPTY_LINE'
            );
            const escapedPlaceholderMarkdown = this.escapePlaceholderAngleBrackets(
                codeTabProtection.markdown
            );
            const listItemMarker = new RegExp(`^${listIndentMarkerPrefix}\\d+M[0-9a-f]{2}END `);
            const listBlockMarker = new RegExp(
                `^(?:\\[([ xX])\\][ \\t]+)?(${listIndentMarkerPrefix}\\d+M[0-9a-f]{2}END )` +
                '(?= {0,3}(?:>|#{1,6}(?:[ \\t]|$)|`{3,}|~{3,}|<!--\\s*manuldown:table\\b|' +
                '(?:[*+-]|\\d+[.)])(?:[ \\t]|$)|(?:[*_-][ \\t]*){3,}(?:\\n|$)))'
            );
            const emptyQuoteLines = new RegExp(`(?:\\n[ \\t]*${blockquoteEmptyLineMarker}(?:\\n\\n|\\n?$))+`, 'g');
            const restoreHtmlSource = (html: string): string => {
                const withBlankLines = html
                    .replace(new RegExp(`^[ \\t]*${blanklineMarker}(?:\\n|$)`, 'gm'), '')
                    .replace(emptyQuoteLines, (lines, offset: number, text: string) => {
                        // Between two lines of text, the first empty line got no marker.
                        const isBetweenText = /\S[ \t]*\n$/.test(text.slice(0, offset)) &&
                            /^[ \t]*\S/.test(text.slice(offset + lines.length));
                        return '\n'.repeat(lines.split(blockquoteEmptyLineMarker).length - 1 + (isBetweenText ? 1 : 0));
                    });
                // Marked cuts off the blank line behind a marker at the end.
                const end = withBlankLines.match(/\n*$/)![0];
                const withLineEnd = withBlankLines.slice(0, withBlankLines.length - end.length) + '\n\n';
                return opaqueBlockProtection.restoreSource(
                    codeInfoProtection.restoreSource(codeTabProtection.restore(withLineEnd))).replace(/\n+$/, '') + end;
            };
            // A row and the line of dashes below it. The text of a task cannot be a table,
            // and dashes left of the item's text do not belong to it.
            const listTableMarker = new RegExp(
                `^${listIndentMarkerPrefix}\\d+M[0-9a-f]{2}END ` +
                '(?=[^\\n]*\\n {0,3}(?=[^\\n]*[|:])\\|?[ \\t]*:?-+:?[ \\t]*(?:\\|[ \\t]*:?-+:?[ \\t]*)*\\|?[ \\t]*(?:\\n|$))'
            );
            const listFenceMarker = `(${listIndentMarkerPrefix}\\d+M[0-9a-f]{2})F(\\d+)END`;
            const parse = (keepInListItems: boolean, endLists = true, literalLines = new Set<number>()): string => {
                const blockquoteBlankPreservedMarkdown = this.preserveEmptyBlockquoteLines(
                    escapedPlaceholderMarkdown,
                    blockquoteEmptyLineMarker,
                    keepInListItems
                );
                const preprocessedMarkdown = this.preserveExtraBlankLines(
                    blockquoteBlankPreservedMarkdown,
                    blanklineMarker,
                    keepInListItems
                );
                const itemsWithSecondLine = new Set<string>();
                const itemLines: number[] = [];
                const sourceIndentAnnotatedMarkdown = this.annotateListItemSourceIndents(
                    preprocessedMarkdown,
                    listIndentWrapperMarker,
                    endLists ? listEndMarker : '',
                    listIndentMarkerPrefix,
                    itemsWithSecondLine,
                    literalLines,
                    itemLines
                );
                const lexer: InstanceType<typeof marked.Lexer> = new marked.Lexer({
                    ...marked.defaults,
                    extensions: {
                        ...marked.defaults.extensions!,
                        block: [
                            (source: string) => {
                                // As text, it could only be followed by a list that begins with 1.
                                if (source.startsWith(`${listIndentWrapperMarker}\n`)) {
                                    return { type: 'listSourceIndent', raw: `${listIndentWrapperMarker}\n` };
                                }
                                const listEnd = source.match(/^ {0,3}/)![0] + listEndMarker;
                                if (source.startsWith(listEnd)) {
                                    return { type: 'listSourceIndent', raw: listEnd };
                                }
                                const itemMarker = source.match(listItemMarker)?.[0];
                                const definitions = itemMarker ? this.readReferenceDefinitions(
                                    lexer, source.slice(itemMarker.length), opaqueBlockProtection.referenceMarkers
                                ) : null;
                                if (definitions) {
                                    return {
                                        type: 'listSourceIndent', raw: itemMarker + definitions.raw,
                                        marker: itemMarker, definitions: definitions.source,
                                    };
                                }
                                const match = source.match(listBlockMarker) ||
                                    (itemsWithSecondLine.has(source.split('\n', 1)[0].trimEnd()) ? source.match(listTableMarker) : null);
                                if (!match) {
                                    return undefined;
                                }
                                if (match[1] !== undefined) {
                                    return {
                                        type: 'listSourceIndent',
                                        raw: match[0],
                                        marker: match[2],
                                        checked: match[1] !== ' ',
                                    };
                                }
                                return { type: 'listSourceIndent', raw: match[0] };
                            },
                            ...(marked.defaults.extensions?.block ?? []),
                        ],
                    },
                });
                // To find the end of an item, Marked looks behind the list and quote marks
                // that start a line. Let it look behind the marker, too: a line that is not
                // indented continues text, but not a heading, a rule, or HTML.
                const rules = (lexer as any).tokenizer.rules;
                rules.other = { ...rules.other };
                const itemMarker = `^${listIndentMarkerPrefix}\\d+M[0-9a-f]{2}END `;
                const { nestedBlockMarker, nestedContainerMarkers } = rules.other;
                rules.other.nestedBlockMarker = new RegExp(`${itemMarker}|${nestedBlockMarker.source}`);
                rules.other.nestedContainerMarkers = new RegExp(
                    `^(?:${itemMarker.slice(1)}|${nestedContainerMarkers.source.replace(/^\^/, '')})+`
                );
                if (this.footnoteContext) {
                    Object.assign(lexer.tokens.links, this.footnoteContext.links);
                }
                const tokens = lexer.lex(sourceIndentAnnotatedMarkdown);
                const linesInSource = this.findItemLinesInSource(tokens, listIndentMarkerPrefix, itemLines);
                if (linesInSource.length > 0) {
                    // They are not items, and the source is kept for saving, so it must not be changed.
                    return parse(keepInListItems, endLists, new Set([...literalLines, ...linesInSource]));
                }
                this.referenceLinks = tokens.links;
                marked.walkTokens(tokens, token => {
                    // HTML in a list item or a quotation. Its source is kept for saving.
                    if (token.type === 'html' && token.raw.includes('MDW_')) {
                        token.raw = restoreHtmlSource(token.raw);
                    }
                });
                markSingleLineBreaks(tokens);
                this.showNestedDefinitions(tokens, opaqueBlockProtection.referenceSources);
                const parts = marked.parser(tokens).split(listEndMarker);
                if (endLists && parts.length !== sourceIndentAnnotatedMarkdown.split(listEndMarker).length) {
                    // A marker became part of the source of another block, such as HTML.
                    return parse(keepInListItems, false, literalLines);
                }
                let html = parts.join('')
                    // Move the marker of an item from the language of its code to the front.
                    .replace(
                        new RegExp(`<pre><code class="language-${listFenceMarker}([^"]*)">`, 'g'),
                        (_match, marker, _spaces, language) =>
                            `${marker}END <pre><code${language ? ` class="language-${language}"` : ''}>`
                    )
                    // The line was not a fence, for example in "Body\n2) ```".
                    .replace(new RegExp(listFenceMarker, 'g'), (_match, _marker, spaces) => ' '.repeat(Number(spaces)));
                html = codeTabProtection.restore(html);
                html = codeInfoProtection.restore(html);
                html = opaqueBlockProtection.restore(html);
                return html
                    .replace(new RegExp(`<p>\\s*${blanklineMarker}\\s*<\\/p>`, 'gi'), MarkdownDocument.blanklineMarkerHtml)
                    // Restore explicit empty quote lines that were preserved with a marker.
                    .replace(new RegExp(`<p>\\s*${blockquoteEmptyLineMarker}\\s*<\\/p>`, 'gi'), '<p><br></p>');
            };
            let html = parse(true);
            if (html.includes(blanklineMarker) || html.includes(blockquoteEmptyLineMarker)) {
                // Marked reads the list differently, so that a marker is not a paragraph.
                html = parse(false)
                    // Code that only Marked sees can contain them. The file could not be saved with them.
                    .replace(new RegExp(`[ \\t]*(?:${blanklineMarker}|${blockquoteEmptyLineMarker})\\n?`, 'g'), '');
            }
            html = this.applyListItemSourceIndentMarkers(
                html,
                listIndentWrapperMarker,
                listIndentMarkerPrefix
            );


            // Fix malformed HTML: Remove <p> tags that wrap <ul> or <ol> elements
            // Pattern: <p><ul>...</ul></p> or <p><ol>...</ol></p>
            // This is invalid HTML and causes issues with list indentation
            html = html.replace(/<p>\s*(<ul>[\s\S]*?<\/ul>)\s*<\/p>/gi, '$1');
            html = html.replace(/<p>\s*(<ol>[\s\S]*?<\/ol>)\s*<\/p>/gi, '$1');

            // Fix empty paragraphs: Ensure they have height by adding <br>
            // Pattern: <p></p> or <p>\s*</p>
            html = html.replace(/<p>\s*<\/p>/gi, '<p><br></p>');

            // Treat "image + hard break + text" as separate paragraphs so caret
            // navigation behaves like a blank line exists between them.
            html = html.replace(
                /<p>\s*((?:<a\b[^>]*>\s*)?<img\b[^>]*>(?:\s*<\/a>)?)\s*<br\b([^>]*)>\s*([\s\S]*?)<\/p>/gi,
                (match, imageSegment, breakAttributes, trailingContent) => {
                    if (/\bdata-mdw-soft-break\s*=\s*(["'])true\1/i.test(breakAttributes || '')) {
                        return match;
                    }
                    const normalizedImage = (imageSegment || '').trim();
                    const normalizedTrailing = (trailingContent || '').trim();
                    if (!normalizedImage) {
                        return match;
                    }
                    const encodedPrefixMatch = String(breakAttributes || '').match(
                        /\bdata-mdw-break-prefix\s*=\s*(["'])((?:[0-9a-f]{2})*)\1/i
                    );
                    const imageHardBreakPrefixAttribute = encodedPrefixMatch
                        ? ` data-mdw-image-hardbreak-prefix="${encodedPrefixMatch[2]}"`
                        : '';
                    const imageHardBreakAttributes = `${MarkdownDocument.imageHardBreakMarkerAttr}${imageHardBreakPrefixAttribute}`;
                    if (!normalizedTrailing) {
                        // Keep a blank editable line below an image when the parsed
                        // HTML contains an actual break after the image.
                        return `<p ${imageHardBreakAttributes}>${normalizedImage}</p>${MarkdownDocument.imageHardBreakPlaceholderHtml}`;
                    }
                    return `<p ${imageHardBreakAttributes}>${normalizedImage}</p><p>${normalizedTrailing}</p>`;
                }
            );

            // Normalize any remaining parsed image-only paragraphs that carry
            // literal trailing spaces from external HTML input.
            html = html.replace(
                /<p>\s*((?:<a\b[^>]*>\s*)?<img\b[^>]*>(?:\s*<\/a>)?)([ \t]{2,})<\/p>/gi,
                (_match, imageSegment) => {
                    const normalizedImage = (imageSegment || '').trim();
                    if (!normalizedImage) {
                        return _match;
                    }
                    return `<p ${MarkdownDocument.imageHardBreakMarkerAttr}>${normalizedImage}</p>${MarkdownDocument.imageHardBreakPlaceholderHtml}`;
                }
            );

            // Normalize image-only paragraphs that include trailing spaces from Markdown
            // lines like "![...](...)  ". Those spaces become text nodes after IMG and can
            // create a phantom blank line / unstable caret behavior around image right edge.
            html = html.replace(
                /<p>\s*((?:<a\b[^>]*>\s*)?<img\b[^>]*>(?:\s*<\/a>)?)\s*<\/p>/gi,
                '<p>$1</p>'
            );

            // Fix empty blockquotes generated from ">" so they stay visible/editable.
            // marked outputs: <blockquote></blockquote> with no paragraph children.
            html = html.replace(/<blockquote>\s*<\/blockquote>/gi, '<blockquote><p><br></p></blockquote>');

            // Fix marked's incorrect parsing of empty list items as headings
            // Pattern: <li><h1></h1> to <li>, <li><h2></h2> to <li>, etc.
            // This happens when there's an empty list item followed by spaces
            html = html.replace(/<li\b([^>]*)>\s*<h[1-6]>\s*<\/h[1-6]>\s*/gi, '<li$1>');

            // Fix empty list items: add &nbsp; to preserve them
            // Pattern: <li></li> or <li>\s*</li> (empty or whitespace only)
            // But NOT if it contains nested lists
            html = html.replace(/<li\b([^>]*)>(\s*)<\/li>/gi, '<li$1>&nbsp;</li>');

            // Fix empty list items that only contain nested lists
            // Pattern: <li><ul>...</ul></li> or <li><ol>...</ol></li>
            // Don't add &nbsp; - let Turndown handle the empty parent item correctly

            // Enable checkboxes: Remove disabled attribute from task list checkboxes
            // marked generates <input disabled="" type="checkbox"> which prevents interaction
            html = html.replace(/<input\s+checked=""\s+disabled=""\s+type="checkbox"/gi, '<input checked="" type="checkbox"');
            html = html.replace(/<input\s+disabled=""\s+type="checkbox"/gi, '<input type="checkbox"');

            // Empty lines between items put the text of a task in a paragraph. The
            // editor expects it right after the checkbox, as in other task lists.
            html = html.replace(
                /<li\b([^>]*)>\s*<p>(<input\b[^>]*\btype="checkbox"[^>]*>)([\s\S]*?)<\/p>\s*/gi,
                '<li$1 data-mdw-loose="true">$2$3'
            );


            // Keep fenced-code content byte-for-byte. Only truly empty fenced blocks
            // need a newline so Chromium has an editable text position.
            html = html.replace(
                /(<pre\b[^>]*>\s*<code\b[^>]*>)([\s\S]*?)(<\/code>\s*<\/pre>)/gi,
                (_match, openTags, content, closeTags) =>
                    `${openTags}${content === '' ? '\n' : content}${closeTags}`
            );


            // Sanitize inline data: image URLs, strip attacker-provided data-md-path,
            // and (for Webview rendering) defer local image paths via data-md-path.
            html = this.convertImagePaths(html);

            return renderMarkdownTocs(numberFootnotes(this.protectOriginalZeroWidthCharacters(html)));
        } catch (error) {
            console.error('Error parsing markdown:', error);
            throw error;
        }
    }

    /** Render a part of this document with the reference links and list indentation of the whole. */
    public renderFragment(text: string): string {
        this.fragmentContext ??= this.createFragmentContext(
            this.protectNonRenderedMarkdown(this.document.getText().replace(/\r\n?/g, '\n')).markdown);
        const fragmentDocument = { getText: () => text, uri: this.document.uri } as vscode.TextDocument;
        return new MarkdownDocument(fragmentDocument, undefined, this.fragmentContext).toHtml();
    }

    private createFragmentContext(protectedMarkdown: string, links = marked.lexer(protectedMarkdown).links): {
        depth: number; links: Links; listIndent: number | null; markers: Map<string, string>;
    } {
        return {
            depth: this.footnoteContext?.depth ?? 0,
            links,
            listIndent: this.detectListIndentSize(protectedMarkdown),
            markers: new Map(),
        };
    }

    /**
     * `rendered` keeps the HTML of each block between two calls, so that an
     * edit in one block does not render all the others again.
     */
    public getSourceBlocks(rendered: RenderedFragments = { context: '', html: new Map() }): MarkdownSourceBlock[] {
        const source = this.document.getText().replace(/\r\n?/g, '\n');
        const protection = this.protectNonRenderedMarkdown(source);
        const tokens = marked.lexer(source);
        const ranges: Array<{ start: number; end: number }> = [];
        let cursor = 0;
        for (const token of tokens) {
            if (token.type === 'space') {
                continue;
            }
            const start = source.indexOf(token.raw, cursor);
            if (start < 0) {
                return [];
            }
            if (source.slice(cursor, start).trim() !== '') {
                ranges.push({ start: cursor, end: start });
            }
            ranges.push({ start, end: start + token.raw.length });
            cursor = start + token.raw.length;
        }
        if (source.slice(cursor).trim() !== '') {
            ranges.push({ start: cursor, end: source.length });
        }
        const preservedOffsets = new Map<string, number>();
        for (const preserved of protection.sources) {
            const searchFrom = preservedOffsets.get(preserved) ?? 0;
            const start = source.indexOf(preserved, searchFrom);
            if (start >= 0) {
                ranges.push({ start, end: start + preserved.length });
                preservedOffsets.set(preserved, start + preserved.length);
            }
        }
        ranges.sort((a, b) => a.start - b.start);
        const merged: typeof ranges = [];
        for (const range of ranges) {
            const previous = merged[merged.length - 1];
            if (previous && range.start < previous.end) {
                previous.end = Math.max(previous.end, range.end);
            } else {
                merged.push({ ...range });
            }
        }
        if (merged.length && source.slice(0, merged[0].start).trim() === '') {
            merged[0].start = 0;
        }
        this.fragmentContext ??= this.createFragmentContext(protection.markdown,
            protection.markdown === source ? tokens.links : undefined);
        const context = JSON.stringify([this.document.uri?.toString(), this.fragmentContext]);
        const known = rendered.context === context ? rendered.html : new Map<string, string>();
        rendered.context = context;
        rendered.html = new Map();
        const blocks: MarkdownSourceBlock[] = merged.map((range, index) => {
            const end = merged[index + 1]?.start ?? source.length;
            const raw = source.slice(range.start, end);
            const html = rendered.html.get(raw) ?? known.get(raw) ?? this.renderFragment(raw);
            rendered.html.set(raw, html);
            return { source: raw, start: range.start, end, html };
        });
        marked.walkTokens(tokens, token => {
            if (['codespan', 'em', 'strong', 'link', 'image', 'del', 'footnoteReference', 'mathSource'].includes(token.type)) {
                blocks.push({ source: token.raw, start: 0, end: 0, inline: true,
                    html: marked.Parser.parseInline([token]) });
            } else if (token.type === 'text' && !('tokens' in token) && /[\\*_`\[\]~$#]/.test(token.raw)) {
                blocks.push({ source: token.raw, start: 0, end: 0, inline: true, literal: true,
                    html: marked.Parser.parseInline([token]) });
            }
        });
        return blocks;
    }

    private protectOriginalZeroWidthCharacters(html: string): string {
        if (!/[\u200B\u2060\uFEFF]/.test(html)) {
            return html;
        }
        const { createWindow } = require('@mixmark-io/domino');
        const document = createWindow(`<div id="mdw-character-root">${html}</div>`).document;
        const root = document.getElementById('mdw-character-root');
        const visit = (node: any): void => {
            if (node.nodeType === 1) {
                if (node.hasAttribute('data-mdw-opaque-source')) {
                    return;
                }
                if (node.nodeName === 'CODE') {
                    if (/[\u200B\u2060\uFEFF]/.test(node.textContent)) {
                        node.setAttribute('data-mdw-source-zero-width', 'true');
                    }
                    return;
                }
                Array.from(node.childNodes).forEach(visit);
            } else if (node.nodeType === 3 && /[\u200B\u2060\uFEFF]/.test(node.nodeValue)) {
                const span = document.createElement('span');
                span.setAttribute('data-mdw-source-zero-width', 'true');
                span.textContent = node.nodeValue;
                node.parentNode.replaceChild(span, node);
            }
        };
        visit(root);
        return root.innerHTML;
    }

    /**
     * The lines with the marker of a list item that are part of HTML or a link. `itemLines`
     * has the line of each marker.
     */
    private findItemLinesInSource(tokens: Token[], markerPrefix: string, itemLines: number[]): number[] {
        const keepsSource = (token: Token): boolean => token.type === 'html' || token.type === 'link';
        let found = false;
        marked.walkTokens(tokens, token => {
            found ||= keepsSource(token) && token.raw.includes(markerPrefix);
        });
        if (!found) {
            return [];
        }
        const lines: number[] = [];
        const countMarkers = (list: Token[]): number =>
            list.reduce((count, token) => count + token.raw.split(markerPrefix).length - 1, 0);
        const visit = (list: Token[], first: number): void => {
            for (const token of list) {
                const count = countMarkers([token]);
                const children: Token[] = (token.type === 'list' ? token.items : (token as Tokens.Generic).tokens) ?? [];
                if (keepsSource(token)) {
                    lines.push(...itemLines.slice(first, first + count));
                } else if (count > 0 && countMarkers(children) === count) {
                    visit(children, first);
                }
                first += count;
            }
        };
        visit(tokens, 0);
        return lines;
    }

    private detectListIndentSize(markdown: string): number | null {
        const fencedLines = getFencedCodeLines(markdown);
        const fencedMask = fencedLines.map((entry) => Boolean(entry && entry.kind !== 'open'));
        return detectSharedListIndentSize(markdown, fencedMask);
    }

    /**
     * The link definitions at the start of an item. Behind the item's marker, Marked would
     * read the first one as text, and links could not use it. `raw` includes the marker
     * that shows the later ones when they do not follow another definition.
     */
    private readReferenceDefinitions(
        lexer: InstanceType<typeof marked.Lexer>, text: string, referenceMarkers: string[]
    ): { raw: string; source: string } | null {
        let source = '';
        for (;;) {
            const separator = source ? '\n' : '';
            const rest = text.slice(source.length);
            const definition = rest.startsWith(separator)
                ? (lexer as any).tokenizer.def(rest.slice(separator.length)) as Tokens.Def | undefined : undefined;
            // "[^1]: text" is a footnote, and a code fence is not the target of a link.
            if (!definition || definition.tag.startsWith('^') || /\n[ \t]*(?:`{3}|~{3})/.test(definition.raw.trimEnd())) {
                break;
            }
            const { tag, href, title } = definition;
            lexer.tokens.links[tag] ??= { href, title: title ?? null };
            source += separator + definition.raw.trimEnd();
        }
        if (!source) {
            return null;
        }
        const marker = referenceMarkers.find(value => text.startsWith(`\n${value}`, source.length));
        return { raw: source + (marker ? `\n${marker}` : ''), source };
    }

    private annotateListItemSourceIndents(
        markdown: string,
        indentWrapperMarker: string,
        listEndMarker: string,
        sourceIndentMarkerPrefix: string,
        itemsWithSecondLine: Set<string>,
        // Lines that look like items but are not.
        literalLines: ReadonlySet<number>,
        // Receives the line of each source indent marker, in order.
        itemLines: number[]
    ): string {
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g);
        if (!segments || segments.length === 0) {
            return markdown;
        }

        const output: string[] = [];
        const fencedLines = getFencedCodeLines(markdown);
        type ListLevel = {
            sourceIndent: number;
            depth: number;
            // Column where the item's content starts, in the source and in the
            // re-indented Markdown that is given to Marked.
            sourceContentColumn: number;
            parserContentColumn: number;
        };
        const activeListStacks = new Map<string, ListLevel[]>();
        // The innermost item that the line belongs to. Its other lines move with
        // it, or code in the item would end at its first line.
        let currentItem: { level: ListLevel; quoteDepth: number } | null = null;
        // Whether there was one before the line that is being read.
        let wasInItem = false;
        const indentWithItem = (line: string): string => {
            if (!currentItem || currentItem.level.sourceContentColumn === currentItem.level.parserContentColumn) {
                return line;
            }
            const { level, quoteDepth } = currentItem;
            const start = new RegExp(`^(?:[ \\t]*>[ \\t]?){${quoteDepth}}`).exec(line)?.[0].length ?? -1;
            if (start < 0 || line.slice(start).trim() === '') {
                return line;
            }
            let end = start;
            let width = 0;
            while (width < level.sourceContentColumn && /[ \t]/.test(line[end])) {
                width += line[end++] === '\t' ? 4 : 1;
            }
            return width < level.sourceContentColumn ? line
                : line.slice(0, start) + ' '.repeat(level.parserContentColumn + width - level.sourceContentColumn) + line.slice(end);
        };
        // An image, a quotation, or another indented block continues its list
        // item. Forgetting that parent made a following child list reopen
        // inside a separate, empty indent wrapper.
        const keepContinuedItems = (line: string): void => {
            wasInItem = currentItem !== null;
            currentItem = null;
            for (const [quotePrefix, stack] of Array.from(activeListStacks)) {
                const quoteDepth = quotePrefix.match(/>/g)?.length ?? 0;
                const content = new RegExp(`^(?:[ \\t]*>[ \\t]?){${quoteDepth}}([ \\t]*)`).exec(line);
                if (content && line.length === content[0].length) {
                    continue; // A blank line of the quotation.
                }
                const contentIndent = content ? getVisualIndentWidth(content[1]) : -1;
                const continued = stack.filter(item => contentIndent >= item.sourceContentColumn);
                if (continued.length > 0) {
                    activeListStacks.set(quotePrefix, continued);
                    if (!currentItem || currentItem.quoteDepth <= quoteDepth) {
                        currentItem = { level: continued[continued.length - 1], quoteDepth };
                    }
                } else {
                    activeListStacks.delete(quotePrefix);
                }
            }
        };
        // The outermost item around which there is a wrapper that is not in the source.
        let wrappedItem: { level: ListLevel; quoteDepth: number; contentColumn: number } | null = null;
        // Whether an item that was dropped from the stack above may still be open, because
        // the line that is not indented only continued its text.
        let mayBeInDroppedItem = false;
        // Text left of that item would be in the wrapper, because the wrapper starts further
        // left than the item. An HTML comment ends every list that it is not indented for.
        // Text that continues a paragraph stays in the item, and must not be cut from it.
        const endWrapper = (line: string, index: number): void => {
            const continuesText = index > 0 && !fencedLines[index] && !fencedLines[index - 1] && !this.endsBlock(segments[index - 1]);
            mayBeInDroppedItem = continuesText && (mayBeInDroppedItem || wasInItem && !currentItem);
            if (!wrappedItem || !listEndMarker) {
                return;
            }
            const { quoteDepth, contentColumn, level: { sourceIndent } } = wrappedItem;
            const content = new RegExp(
                `^((?:[ \\t]*>[ \\t]?){${quoteDepth}})([ \\t]*)(>|#{1,6}(?=[ \\t]|$)|(?=([*_-])(?:[ \\t]*\\4){2,}[ \\t]*$)|)`
            ).exec(line);
            const column = content ? widthAfter(content[1], content[2]) : 0;
            if (content && (column >= contentColumn || content[1].length + content[2].length === line.length)) {
                return;
            }
            // Without the list around it, text that is indented like an item that is itself
            // indented by four or more spaces would be code.
            const { sourceContentColumn = 0, parserContentColumn = 0 } = currentItem?.level ?? {};
            if (Math.min(column, sourceIndent) >= sourceContentColumn + 4) {
                return;
            }
            // A quotation, a heading, or a rule. Below text that is not in the item, dashes
            // can underline a heading.
            const isBelowItem = (): boolean => {
                const above = new RegExp(`^((?:[ \\t]*>[ \\t]?){${quoteDepth}})([ \\t]*)(?:[*+-]|\\d+[.)]|)(?=[ \\t]|$)|`).exec(segments[index - 1])!;
                return above[0] !== '' && (/\S$/.test(above[0]) || widthAfter(above[1], above[2]) >= contentColumn);
            };
            const startsBlock = column < 4 && (content?.[3] || content?.[4] && (content[4] !== '-' || isBelowItem()));
            if (content && !startsBlock && continuesText) {
                return;
            }
            if (content) {
                output.push(content[1] + ' '.repeat(parserContentColumn) + listEndMarker);
            }
            wrappedItem = null;
        };
        const parserNestedIndent = (this.footnoteContext?.listIndent !== undefined
            ? this.footnoteContext.listIndent : this.detectListIndentSize(markdown)) ?? 2;
        let mathBlockEnd = -1;
        let leadingIndentedCode: { quoteDepth: number; minIndent: number } | null = null;
        // Closing fences for code of nested items, by the index of the line below the code.
        const missingFenceEnds = new Map<number, string>();

        for (let index = 0; index < segments.length; index++) {
            const segment = segments[index];
            const lineEnding = segment.endsWith('\r\n')
                ? '\r\n'
                : (segment.endsWith('\n') ? '\n' : '');
            const lineWithoutEnding = lineEnding
                ? segment.slice(0, -lineEnding.length)
                : segment;
            output.push(missingFenceEnds.get(index) ?? '');

            if (leadingIndentedCode) {
                const quoted = stripBlockquotePrefix(lineWithoutEnding, leadingIndentedCode.quoteDepth);
                const indent = quoted.content.match(/^[ \t]*/)?.[0] ?? '';
                if (quoted.depth === leadingIndentedCode.quoteDepth &&
                    (quoted.content.trim() === '' || getVisualIndentWidth(indent) >= leadingIndentedCode.minIndent)) {
                    // List-looking lines inside this code block are literal
                    // code; inserting more item markers would split the block.
                    output.push(indentWithItem(segment));
                    continue;
                }
                leadingIndentedCode = null;
            }

            // TeX lines such as "+ c" or "- x" in a "$$" block are not items.
            if (index <= mathBlockEnd || literalLines.has(index)) {
                output.push(indentWithItem(segment));
                continue;
            }

            if (fencedLines[index] && fencedLines[index]!.kind !== 'open') {
                output.push(indentWithItem(segment));
                continue;
            }

            mathBlockEnd = this.findMathBlockEnd(segments, index);

            const trimmed = lineWithoutEnding.trim();
            if (/^([*-])(?:\s*\1){2,}\s*$/.test(trimmed)) {
                keepContinuedItems(lineWithoutEnding);
                endWrapper(lineWithoutEnding, index);
                output.push(indentWithItem(segment));
                continue;
            }

            const listMatch = lineWithoutEnding.match(/^((?:[ \t]*>[ \t]?)*)([ \t]*)([*+-]|\d+[.)])([ \t]+|$)((?:\[[ xX]\](?:[ \t]+|$))?)/);
            if (!listMatch) {
                if (trimmed !== '' && !/^<p\b[^>]*\bdata-mdw-blankline=/i.test(trimmed)) {
                    keepContinuedItems(lineWithoutEnding);
                    endWrapper(lineWithoutEnding, index);
                    output.push(indentWithItem(segment));
                } else {
                    output.push(segment);
                }
                continue;
            }

            const [, blockquotePrefix, indent, marker, spacing, possibleTaskPrefix] = listMatch;
            if ((blockquotePrefix.match(/>/g)?.length ?? 0) > MAX_QUOTE_DEPTH) {
                output.push(segment);
                continue;
            }
            // At least five spaces after the bullet start indented code, so a
            // following "[ ]" is literal code rather than a task checkbox.
            const taskPrefix = getVisualIndentWidth(spacing) >= 5 ? '' : possibleTaskPrefix;
            const originalMarkerPrefix = `${blockquotePrefix}${indent}${marker}${spacing}${taskPrefix}`;
            const rest = lineWithoutEnding.slice(originalMarkerPrefix.length);
            const sourceIndent = getVisualIndentWidth(indent);
            const stackKey = blockquotePrefix;
            let stack = activeListStacks.get(stackKey) ?? [];

            let sourceDepth = 0;
            let sameIndentIndex = -1;
            for (let i = stack.length - 1; i >= 0; i--) {
                if (stack[i].sourceIndent === sourceIndent) {
                    sameIndentIndex = i;
                    break;
                }
            }

            if (sameIndentIndex >= 0) {
                sourceDepth = stack[sameIndentIndex].depth;
                stack = stack.slice(0, sameIndentIndex);
            } else {
                let parentIndex = -1;
                for (let i = stack.length - 1; i >= 0; i--) {
                    if (stack[i].sourceIndent < sourceIndent) {
                        parentIndex = i;
                        break;
                    }
                }

                if (parentIndex >= 0) {
                    const sourceIndentDelta = sourceIndent - stack[parentIndex].sourceIndent;
                    // A child that starts exactly at its parent's content column is
                    // one level deeper, even when that column is not a multiple of
                    // the indent unit (e.g. three spaces under "1. ").
                    const depthDelta = sourceIndent === stack[parentIndex].sourceContentColumn
                        ? 1
                        : Math.max(1, Math.round(sourceIndentDelta / parserNestedIndent));
                    sourceDepth = stack[parentIndex].depth + depthDelta;
                    stack = stack.slice(0, parentIndex + 1);
                } else {
                    // Up to three spaces are not even an indented list in Markdown.
                    sourceDepth = sourceIndent < parserNestedIndent ? 0
                        : sourceIndent < 4 ? 1 : Math.max(1, Math.round(sourceIndent / parserNestedIndent));
                    stack = [];
                }
            }

            const parentEntry = stack.length > 0 ? stack[stack.length - 1] : null;
            const parentDepth = parentEntry?.depth ?? -1;
            let wrapperContentColumn = parentEntry?.parserContentColumn ?? 0;
            for (let depth = parentDepth + 1; depth < sourceDepth; depth++) {
                // Each level starts at the content of the one around it at least.
                const wrapperIndent = Math.max(depth * parserNestedIndent, wrapperContentColumn);
                // The last line of a file can be without a line break, but the item follows this one.
                output.push(`${blockquotePrefix}${' '.repeat(wrapperIndent)}${marker} ${indentWrapperMarker}${lineEnding || '\n'}`);
                wrapperContentColumn = wrapperIndent + marker.length + 1;
            }

            let parserIndent = sourceDepth > 0
                ? sourceDepth * parserNestedIndent
                : Math.min(sourceIndent, 3);
            // Marked nests an item only when it starts at or after its parent's
            // content column, which is wider than the indent unit for markers
            // such as "1. ".
            if (sourceDepth > parentDepth + 1) {
                parserIndent = Math.max(parserIndent, wrapperContentColumn);
            } else if (parentEntry && parentEntry.depth === sourceDepth - 1) {
                // An item that Marked nests as it stands keeps its column, because
                // the other content of the item is not indented again.
                const isNested = parentEntry.parserContentColumn === parentEntry.sourceContentColumn &&
                    sourceIndent >= parentEntry.sourceContentColumn && sourceIndent < parentEntry.sourceContentColumn + 4;
                parserIndent = isNested ? sourceIndent : Math.max(parserIndent, parentEntry.parserContentColumn);
            }
            const parserIndentText = ' '.repeat(Math.max(0, parserIndent));
            // An empty task may end right after its brackets: editors and formatters
            // trim the space that Marked needs there.
            const taskSpacing = taskPrefix.endsWith(']') ? ' ' : '';
            // Marked has to see a code fence at the start of the item. Otherwise it takes
            // the next line that is not indented as a continuation of the item's text.
            // Only the fence of a task needs the marker in front to be a fence at all.
            const fence = !taskPrefix && getVisualIndentWidth(spacing) < 5
                ? rest.match(/^(`{3,}(?=[^`]*$)|~{3,})([ \t]*)(.*)$/) : null;
            // The lines of the code move with their fence, so it needs the width that a tab
            // has in the source and not the one that it has after the new indent.
            const fenceSpacing = fence ? widthAfter(blockquotePrefix + indent + marker, spacing) : 0;
            const parserSpacing = fence ? ' '.repeat(fenceSpacing) : spacing || ' ';
            const markerPrefix = `${blockquotePrefix}${parserIndentText}${marker}${parserSpacing}${taskPrefix}${taskSpacing}`;
            // The space keeps the marker from changing how the item's leading
            // inline delimiters parse: "**(note)**" or "_text_" directly after
            // an alphanumeric marker would no longer open emphasis.
            const markerStyle = Buffer.from(marker.slice(-1)).toString('hex');
            const itemMarker = `${sourceIndentMarkerPrefix}${sourceIndent}M${markerStyle}`;
            const itemText = fence
                ? `${fence[1]}${itemMarker}F${fence[2].length}END${fence[3]}`
                : `${itemMarker}END ${rest || '&nbsp;'}`;
            output.push(markerPrefix + itemText + lineEnding);
            itemLines.push(index);
            // For the items around this one, Marked takes the line below code that is not
            // closed as a continuation of their text. Only a bullet or "1." is an item
            // wherever it stands; others may be text of the paragraph above.
            if (fence && sourceDepth > 0 && (/^(?:[*+-]|1[.)])$/.test(marker) || !segments[index - 1]?.trim())) {
                const end = this.findMissingFenceEnd(
                    segments, index, fence[1], blockquotePrefix, widthAfter(blockquotePrefix, indent + marker + spacing)
                );
                if (end >= 0) {
                    missingFenceEnds.set(end, blockquotePrefix + ' '.repeat(markerPrefix.length - blockquotePrefix.length) + fence[1] + lineEnding);
                }
            }
            // Below that placeholder, "---" would underline a heading.
            const rule = rest === '' ? segments[index + 1]?.match(/^((?:[ \t]*>[ \t]?)*[ \t]*)(-(?:[ \t]*-){2,})([ \t]*(?:\r?\n)?)$/) : null;
            if (rule) {
                segments[index + 1] = rule[1] + rule[2].replace(/-/g, '_') + rule[3];
            }
            // Five or more spaces after the marker make the content an indented
            // code block that starts one space after the marker.
            const spacingWidth = getVisualIndentWidth(spacing);
            const contentOffset = marker.length + (fence ? fenceSpacing : spacingWidth >= 5 ? 1 : Math.max(1, spacingWidth));
            // So does the content of an item whose first line is empty.
            const sourceContentOffset = rest.trim() === '' && !taskPrefix ? marker.length + 1 : contentOffset;
            const nextLine = stripBlockquotePrefix(segments[index + 1] ?? '', (blockquotePrefix.match(/>/g) ?? []).length);
            if (getVisualIndentWidth(nextLine.content.match(/^[ \t]*/)![0]) >= sourceIndent + sourceContentOffset) {
                itemsWithSecondLine.add(itemText.trimEnd());
            }
            if (spacingWidth >= 5) {
                leadingIndentedCode = {
                    quoteDepth: (blockquotePrefix.match(/>/g) ?? []).length,
                    minIndent: sourceIndent + contentOffset + 4,
                };
            }
            const level: ListLevel = {
                sourceIndent,
                depth: sourceDepth,
                sourceContentColumn: fence ? widthAfter(blockquotePrefix, indent + marker + spacing) : sourceIndent + sourceContentOffset,
                parserContentColumn: parserIndent + contentOffset,
            };
            if (!wrappedItem || !stack.includes(wrappedItem.level)) {
                wrappedItem = sourceDepth > parentDepth + 1 && !mayBeInDroppedItem ? {
                    level,
                    quoteDepth: blockquotePrefix.match(/>/g)?.length ?? 0,
                    contentColumn: widthAfter(blockquotePrefix, indent + marker) +
                        (rest.trim() === '' || spacingWidth >= 5 ? 1 : widthAfter(blockquotePrefix + indent + marker, spacing)),
                } : null;
            }
            stack.push(level);
            currentItem = { level, quoteDepth: blockquotePrefix.match(/>/g)?.length ?? 0 };
            activeListStacks.set(stackKey, stack);
        }

        return output.join('');
    }

    /** Whether the line is blank, or a heading, a rule, or an HTML comment, which the next line cannot continue. */
    private endsBlock(line: string): boolean {
        const content = line.trimEnd().replace(/^(?:[ \t]*(?:>|([*+-])(?=[ \t]|$)(?!(?:[ \t]*\1){2,}$)|\d{1,9}[.)](?=[ \t]|$)))* {0,3}/, '');
        return content.trim() === '' || /^#{1,6}(?:[ \t]|$)|^([*_-])(?:[ \t]*\1){2,}$|^<!--.*-->$/.test(content);
    }

    /**
     * For the item at index that starts with a code fence: the index of the first line
     * that is not in the code, if it follows the code directly and nothing closes the
     * code before it. Otherwise -1. `column` is where the content of the item starts.
     */
    private findMissingFenceEnd(
        segments: string[], index: number, fence: string, blockquotePrefix: string, column: number
    ): number {
        const quoteDepth = blockquotePrefix.match(/>/g)?.length ?? 0;
        const closing = new RegExp(`^[ \\t]*${fence}${fence[0]}*[ \\t]*$`);
        for (let end = index + 1; end < segments.length; end++) {
            const line = stripBlockquotePrefix(segments[end].replace(/\r?\n$/, ''), quoteDepth);
            const isBlank = line.content.trim() === '';
            const lineColumn = widthAfter(segments[end].slice(0, line.offset), line.content.match(/^[ \t]*/)![0]);
            if (line.depth < quoteDepth || (!isBlank && lineColumn < column)) {
                return stripBlockquotePrefix(segments[end - 1], quoteDepth).content.trim() === '' ? -1 : end;
            }
            if (closing.test(line.content) && lineColumn < column + 4) {
                return -1;
            }
        }
        return -1;
    }

    /**
     * When the line at index (in a quote or after a list marker) opens a "$$"
     * block that closes on a later line, the index of its closing line.
     * Otherwise -1. Like the mathBlock tokenizer, a blank line ends the search.
     */
    private findMathBlockEnd(segments: string[], index: number): number {
        const contentOf = (segment: string): string =>
            segment.replace(/\r?\n$/, '').replace(/^(?:[ \t]*>[ \t]?)*/, '');
        const opening = contentOf(segments[index]).replace(/^[ \t]*(?:(?:[*+-]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/, '');
        if (!opening.startsWith('$$') || /\$\$[ \t\u00A0]*$/.test(opening.slice(2))) {
            return -1;
        }
        for (let end = index + 1; end < segments.length; end++) {
            const line = contentOf(segments[end]);
            if (line.trim() === '') {
                return -1;
            }
            if (/\$\$[ \t\u00A0]*$/.test(line)) {
                return end;
            }
        }
        return -1;
    }

    private applyListItemSourceIndentMarkers(
        html: string,
        indentWrapperMarker: string,
        sourceIndentMarkerPrefix: string
    ): string {
        if (!/<li\b|<!--MDW-|data-mdw-(?:indent-wrapper|list-indent)-marker/i.test(html) && !html.includes(indentWrapperMarker) && !html.includes(sourceIndentMarkerPrefix)) {
            return html;
        }
        const escapedWrapperMarker = indentWrapperMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const escapedIndentMarkerPrefix = sourceIndentMarkerPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Metadata can lead a loose paragraph or an indented code block. Move
        // it onto LI while keeping the surrounding content and indentation.
        const itemContentPrefix = '((?:\\s|<p\\b[^>]*>|<\\/p>|<pre\\b[^>]*>|<code\\b[^>]*>|<input\\b[^>]*>)*)';
        return html
            .replace(
                new RegExp(`(<li\\b[^>]*>)${itemContentPrefix}${escapedWrapperMarker}`, 'gi'),
                (_match, openingTag, prefix) => openingTag.replace(
                    /<li\b/i,
                    '<li data-mdw-indent-wrapper="true" class="nested-list-only"'
                ) + prefix
            )
            .replace(
                new RegExp(`(<li\\b[^>]*>)${itemContentPrefix}${escapedIndentMarkerPrefix}(\\d+)M([0-9a-f]{2})END ?`, 'gi'),
                (_match, openingTag, prefix, indent, markerStyle) => openingTag.replace(
                    /<li\b/i,
                    `<li data-mdw-source-indent="${indent}" data-mdw-list-marker="${Buffer.from(markerStyle, 'hex').toString('utf8')}"`
                ) + prefix
            )
            // A list-looking line can remain paragraph text, for example
            // "Body\n2) text". It has no LI to receive the metadata. Remove
            // only this render's unused markers so they cannot enter the
            // editable DOM and block every subsequent Markdown conversion.
            .replace(new RegExp(`${escapedIndentMarkerPrefix}\\d+M[0-9a-f]{2}END ?`, 'g'), '')
            .replace(new RegExp(escapedWrapperMarker, 'g'), '')
            .replace(
                /<li\b([^>]*)>((?:\s|<input\b[^>]*>\s*)*)<span\b[^>]*data-mdw-indent-wrapper-marker=(["'])true\2[^>]*>\s*<\/span>/gi,
                (_match, attrs, prefix) => `<li${attrs} data-mdw-indent-wrapper="true" class="nested-list-only">${prefix}`
            )
            .replace(
                /<li\b([^>]*)>((?:\s|<input\b[^>]*>\s*)*)<span\b[^>]*data-mdw-list-indent-marker=(["'])(\d+)\2[^>]*>\s*<\/span>/gi,
                (_match, attrs, prefix, _quote, indent) => `<li${attrs} data-mdw-source-indent="${indent}">${prefix}`
            )
            .replace(
                /<li\b([^>]*)>((?:\s|<input\b[^>]*>\s*)*)<!--MDW-INDENT-WRAPPER-->/gi,
                (_match, attrs, prefix) => `<li${attrs} data-mdw-indent-wrapper="true" class="nested-list-only">${prefix}`
            )
            .replace(
                /<li\b([^>]*)>((?:\s|<input\b[^>]*>\s*)*)<!--MDW-LIST-INDENT:(\d+)-->/gi,
                (_match, attrs, prefix, indent) => `<li${attrs} data-mdw-source-indent="${indent}">${prefix}`
            )
            .replace(/<!--MDW-INDENT-WRAPPER-->/g, '')
            .replace(/<!--MDW-LIST-INDENT:\d+-->/g, '')
            .replace(/<span\b[^>]*data-mdw-indent-wrapper-marker=(["'])true\1[^>]*>\s*<\/span>/gi, '')
            .replace(/<span\b[^>]*data-mdw-list-indent-marker=(["'])\d+\1[^>]*>\s*<\/span>/gi, '');
    }

    private static readonly containerHtmlTagNames = new Set([
        'address', 'article', 'aside', 'blockquote', 'center', 'details', 'dialog',
        'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'header',
        'main', 'nav', 'ol', 'pre', 'script', 'section', 'style', 'table', 'ul',
    ]);

    private matchRawHtmlOpeningTag(line: string): string | null {
        if (/\/>[ \t]*$/.test(line)) {
            return null;
        }
        const singleTag = line.match(/^ {0,3}<([A-Za-z][\w:-]*)\b[^>]*>[ \t]*$/);
        if (singleTag) {
            return singleTag[1].toLowerCase();
        }
        const multiTag = line.match(/^ {0,3}<([A-Za-z][\w:-]*)\b[^>]*>(?:<[^>]+>|[^<])*$/);
        if (multiTag) {
            const name = multiTag[1].toLowerCase();
            if (
                MarkdownDocument.containerHtmlTagNames.has(name) &&
                !new RegExp(`<\\/${name}\\s*>`, 'i').test(line)
            ) {
                return name;
            }
        }
        return null;
    }

    /** Match line-oriented HTML tags without rescanning the remaining document. */
    private findRawHtmlClosingLines(
        segments: string[],
        fencedLines: Array<{ kind: 'open' | 'body' | 'close'; offset: number; quoteDepth: number } | null>
    ): Map<number, number> {
        type TagNode = {
            children?: Map<string, TagNode>;
            openLines?: number[];
        };
        const tags: TagNode = {};
        const closingLines = new Map<number, number>();
        for (const [index, segment] of segments.entries()) {
            const line = segment.replace(/\r?\n$/, '');
            const name = this.matchRawHtmlOpeningTag(line);
            if (name) {
                if (fencedLines[index]) {
                    let existing: TagNode | undefined = tags;
                    for (const character of name) {
                        existing = existing.children?.get(character);
                        if (!existing) {
                            break;
                        }
                    }
                    const hasOuterOpen = existing?.openLines?.some(idx => idx >= 0 && !fencedLines[idx]) ?? false;
                    if (!hasOuterOpen) {
                        continue;
                    }
                }
                let node = tags;
                for (let offset = 0; offset < name.length; offset++) {
                    const character = name[offset];
                    let child = node.children?.get(character);
                    if (!child) {
                        child = {};
                        (node.children ??= new Map()).set(character, child);
                    }
                    node = child;
                    if (offset === name.length - 1) {
                        (node.openLines ??= []).push(index);
                    } else if ((name[offset + 1] === '-' || name[offset + 1] === ':') && node.openLines?.length) {
                        // Preserve the old <tag\b...> nesting rule: <tag-other>
                        // also increases an already-open <tag>'s depth. A
                        // sentinel balances that depth without pairing this
                        // line with the shorter tag's closing tag. Walking a
                        // trie avoids constructing and hashing every prefix.
                        node.openLines.push(-1);
                    }
                }
                continue;
            }

            const closingTag = line.match(/^ {0,3}<\/([A-Za-z][\w:-]*)\s*>[ \t]*$/);
            if (!closingTag) {
                continue;
            }
            let node: TagNode | undefined = tags;
            for (const character of closingTag[1].toLowerCase()) {
                node = node.children?.get(character);
                if (!node) {
                    break;
                }
            }
            // Never close an outer HTML tag with a closing tag inside a code fence,
            // which would cut the fence in half and corrupt the rest of the document.
            if (fencedLines[index]) {
                const top = node?.openLines?.[node.openLines.length - 1];
                if (top === undefined || top < 0 || !fencedLines[top]) {
                    continue;
                }
            }
            const openingIndex = node?.openLines?.pop();
            if (openingIndex !== undefined && openingIndex >= 0) {
                closingLines.set(openingIndex, index);
            }
        }
        return closingLines;
    }

    /** The top-level HTML blocks of more than one line, without the blank line that ends them. */
    private multiLineHtmlRanges(source: string): Array<{ start: number; end: number }> {
        const ranges: Array<{ start: number; end: number }> = [];
        if (!/^ {0,3}<(?:[!?]|pre|script|style|textarea|[/A-Za-z].*\r?\n[ \t]*\S)/im.test(source)) {
            return ranges;
        }
        // Marked reads CRLF as LF.
        const normalized = source.replace(/\r\n?/g, '\n');
        const lineEnds = normalized.length === source.length ? null : Array.from(source.matchAll(/\r\n/g), match => match.index);
        let passedLineEnds = 0;
        const sourceOffset = (offset: number): number => {
            while (lineEnds && lineEnds[passedLineEnds] < offset + passedLineEnds) {
                passedLineEnds++;
            }
            return offset + passedLineEnds;
        };
        let cursor = 0;
        for (const token of marked.lexer(normalized)) {
            const start = normalized.indexOf(token.raw, cursor);
            if (start < 0) {
                break;
            }
            cursor = start + token.raw.length;
            if (token.type !== 'html') {
                continue;
            }
            const endsAtBlankLine = !/^ {0,3}<(?:[!?]|(?:script|pre|style|textarea)(?:[\s>]|$))/i.test(token.raw);
            const raw = endsAtBlankLine ? token.raw.replace(/(?:\n[ \t]*)+$/, '') : token.raw;
            if (raw.trimEnd().includes('\n')) {
                ranges.push({ start: sourceOffset(start), end: sourceOffset(start + raw.length) });
            }
        }
        return ranges;
    }

    private protectNonRenderedMarkdown(markdown: string): {
        markdown: string;
        sources: string[];
        referenceMarkers: string[];
        referenceSources: Map<string, string>;
        restore: (html: string) => string;
        restoreSource: (source: string) => string;
    } {
        const protectedBlocks: Array<{ marker: string; source: string; kind: string }> = [];
        let protectedMarkdown = markdown;
        // What each marker, with the line endings around it, stands for in the source.
        const replacements: Array<{ text: string; source: string }> = [];
        const restoreSource = (text: string): string => {
            const result = replacements.reduceRight(
                (value, replacement) => value.split(replacement.text).join(replacement.source), text);
            // The line endings around a marker can be outside of the text.
            return protectedBlocks.reduceRight((value, block) => value.split(block.marker).join(
                block.kind === 'reference-definition' ? '' : block.source.replace(/(?:\r?\n)+$/, '')), result);
        };

        const addProtectedBlock = (source: string, kind: string): string => {
            const marker = this.createPlaceholderMarker(
                `${protectedMarkdown}\n${protectedBlocks.map((entry) => entry.marker).join('\n')}`,
                `OPAQUE_${kind}`
            );
            protectedBlocks.push({ marker, source, kind });
            return marker;
        };
        // A block marker must be its own paragraph to be restored. When the
        // protected source directly follows paragraph text, Marked would join
        // the marker to that paragraph and the source would be lost.
        const endsWithBlankLine = (value: string | undefined): boolean =>
            value === undefined || value.trim() === '' || /\r?\n[ \t]*\r?\n$/.test(value);

        // Marked interprets YAML front matter as a horizontal rule followed by a
        // Setext heading, and TOML front matter as a plain paragraph. Render
        // document-level front matter as an editable metadata block instead.
        const isTopLevelDocument = !this.footnoteContext ||
            (this.footnoteContext.depth === 0 && !this.footnoteContext.calloutDepth);
        const frontMatterMatch = isTopLevelDocument
            ? (protectedMarkdown.match(/^(?:\uFEFF)?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/) ??
                protectedMarkdown.match(/^(?:\uFEFF)?\+\+\+[ \t]*\r?\n(?:[\s\S]*?\r?\n)?\+\+\+[ \t]*(?:\r?\n|$)/))
            : null;
        if (frontMatterMatch) {
            let source = frontMatterMatch[0];
            let remainingMarkdown = protectedMarkdown.slice(source.length);
            const followingBlankLines = remainingMarkdown.match(/^(?:[ \t]*\r?\n)+/);
            if (followingBlankLines) {
                source += followingBlankLines[0];
                remainingMarkdown = remainingMarkdown.slice(followingBlankLines[0].length);
            }
            const marker = addProtectedBlock(source, 'front-matter');
            const lineEnding = source.includes('\r\n')
                ? '\r\n'
                : '\n';
            protectedMarkdown = `${marker}${lineEnding}${lineEnding}${remainingMarkdown}`;
        }

        // Marked can split a raw HTML container at a blank line (for example a
        // DIV with multiple paragraphs), which makes the independently converted
        // pieces gain Markdown paragraph spacing. Protect complete, line-oriented
        // containers before lexing so the original bytes stay together.
        const rawHtmlSegments = protectedMarkdown.match(/[^\n]*\n|[^\n]+$/g) ?? [];
        const rawHtmlOutput: string[] = [];
        const rawHtmlFencedLines = getFencedCodeLines(protectedMarkdown);
        const rawHtmlClosingLines = this.findRawHtmlClosingLines(rawHtmlSegments, rawHtmlFencedLines);
        const voidHtmlTags = new Set([
            'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
            'link', 'meta', 'param', 'source', 'track', 'wbr',
        ]);
        for (let index = 0; index < rawHtmlSegments.length; index++) {
            const segment = rawHtmlSegments[index];
            const line = segment.replace(/\r?\n$/, '');
            if (rawHtmlFencedLines[index]) {
                rawHtmlOutput.push(segment);
                continue;
            }

            // Protect multi-line HTML comments (excluding live TOC markers) before
            // pre-lexer passes can inject placeholders into their lines.
            if (
                /^ {0,3}<!--/.test(line) &&
                !/^ {0,3}<!--\s*\/?manuldown:toc\b/i.test(line) &&
                !line.slice(line.indexOf('<!--') + 4).includes('-->')
            ) {
                let commentEndIndex = -1;
                for (let scan = index + 1; scan < rawHtmlSegments.length; scan++) {
                    if (rawHtmlSegments[scan].includes('-->')) {
                        commentEndIndex = scan;
                        break;
                    }
                }
                if (commentEndIndex !== -1) {
                    let boundaryEndIndex = commentEndIndex;
                    while (
                        boundaryEndIndex + 1 < rawHtmlSegments.length &&
                        rawHtmlSegments[boundaryEndIndex + 1].replace(/\r?\n$/, '').trim() === ''
                    ) {
                        boundaryEndIndex++;
                    }
                    const source = rawHtmlSegments.slice(index, boundaryEndIndex + 1).join('');
                    const marker = addProtectedBlock(source, 'raw-html-block');
                    const lineEnding = source.includes('\r\n') ? '\r\n' : '\n';
                    const text = (endsWithBlankLine(rawHtmlOutput[rawHtmlOutput.length - 1]) ? '' : lineEnding) +
                        `${marker}${lineEnding}${lineEnding}`;
                    replacements.push({ text, source });
                    rawHtmlOutput.push(text);
                    index = boundaryEndIndex;
                    continue;
                }
            }

            const tagName = this.matchRawHtmlOpeningTag(line);
            if (!tagName || voidHtmlTags.has(tagName)) {
                rawHtmlOutput.push(segment);
                continue;
            }

            const closingIndex = rawHtmlClosingLines.get(index);
            if (closingIndex === undefined) {
                rawHtmlOutput.push(segment);
                continue;
            }

            let boundaryEndIndex = closingIndex;
            while (
                boundaryEndIndex + 1 < rawHtmlSegments.length &&
                rawHtmlSegments[boundaryEndIndex + 1].replace(/\r?\n$/, '').trim() === ''
            ) {
                boundaryEndIndex++;
            }
            const source = rawHtmlSegments.slice(index, boundaryEndIndex + 1).join('');
            const marker = addProtectedBlock(source, 'raw-html-block');
            const lineEnding = source.includes('\r\n')
                ? '\r\n'
                : '\n';
            const text = (endsWithBlankLine(rawHtmlOutput[rawHtmlOutput.length - 1]) ? '' : lineEnding) +
                `${marker}${lineEnding}${lineEnding}`;
            replacements.push({ text, source });
            rawHtmlOutput.push(text);
            index = boundaryEndIndex;
        }
        protectedMarkdown = rawHtmlOutput.join('');

        const markerAfterSeparator = (after: string): string =>
            /^[ \t]*\r?\n/.test(after) ? '\n' : '\n\n';
        // The passes below would take lines in HTML that is not closed for Markdown.
        for (const range of this.multiLineHtmlRanges(protectedMarkdown).reverse()) {
            const source = restoreSource(protectedMarkdown.slice(range.start, range.end));
            const marker = addProtectedBlock(source, 'raw-html-block');
            const before = protectedMarkdown.slice(0, range.start);
            const after = protectedMarkdown.slice(range.end);
            const text = (endsWithBlankLine(before) ? '' : '\n') + marker +
                (source.endsWith('\n') ? markerAfterSeparator(after) : '');
            replacements.push({ text, source });
            protectedMarkdown = before + text + after;
        }

        // Extract only lexer-confirmed blocks before whitespace/list markers
        // are inserted. Their original delimiters and body remain trustworthy
        // source, and body rendering uses the ordinary document pipeline.
        for (const range of calloutRanges(protectedMarkdown).reverse()) {
            const source = restoreSource(protectedMarkdown.slice(range.start, range.end));
            const marker = addProtectedBlock(source, (this.footnoteContext?.calloutDepth ?? 0) >= MAX_CALLOUT_DEPTH
                ? 'callout-source' : 'callout');
            const before = protectedMarkdown.slice(0, range.start);
            const after = protectedMarkdown.slice(range.end);
            const text = (endsWithBlankLine(before) ? '' : '\n') + marker + markerAfterSeparator(after);
            replacements.push({ text, source });
            protectedMarkdown = before + text + after;
        }

        // Comment-delimited live TOCs remain one source block. The lexer-based
        // ranges exclude literal examples in fenced code and raw HTML.
        for (const range of markdownTocRanges(protectedMarkdown).reverse()) {
            const source = restoreSource(protectedMarkdown.slice(range.start, range.end));
            const marker = addProtectedBlock(source, 'toc');
            const before = protectedMarkdown.slice(0, range.start);
            const after = protectedMarkdown.slice(range.end);
            const text = (endsWithBlankLine(before) ? '' : '\n') + marker + markerAfterSeparator(after);
            replacements.push({ text, source });
            protectedMarkdown = before + text + after;
        }

        // Extract definitions before Marked parses reference-style links. Their
        // bodies are rendered separately as editable Markdown at the same position.
        const footnoteDefinitionPattern = /^ {0,3}\[\^[^\[\]\s\\]+\]:/;
        const footnoteInterruptingBlockPattern = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|[*+-][ \t]|\d+[.)][ \t]|`{3,}|~{3,}|<|\$\$[ \t]*$|:{3,}|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$)/;
        const isBlankSegment = (segment: string): boolean => segment.replace(/\r?\n$/, '').trim() === '';
        const footnoteSegments = protectedMarkdown.match(/[^\n]*\n|[^\n]+$/g) ?? [];
        const footnoteOutput: string[] = [];
        const footnoteFencedLines = getFencedCodeLines(protectedMarkdown);
        // Reference definitions are no paragraph, so a footnote may follow them directly.
        const isAfterReferenceDefinitions = (index: number): boolean => {
            let first = index;
            while (first > 0 && /^ {0,3}\[(?!\^)[^\]\r\n]+\]:[ \t]*\S/.test(footnoteSegments[first - 1])) {
                first--;
            }
            return first < index && (first === 0 || isBlankSegment(footnoteSegments[first - 1]));
        };
        // Neither is a heading, a rule, a comment, code, or a formula.
        const mathBlockEnds = new Set(footnoteSegments.map((segment, index) =>
            segment.includes('$$') ? this.findMathBlockEnd(footnoteSegments, index) : -1));
        const isAfterEndOfBlock = (index: number): boolean => footnoteFencedLines[index - 1] !== null ||
            mathBlockEnds.has(index - 1) || this.endsBlock(footnoteSegments[index - 1]) ||
            /^ {0,3}=+\s*$/.test(footnoteSegments[index - 1]) && index > 1 && !this.endsBlock(footnoteSegments[index - 2]);
        for (let index = 0; index < footnoteSegments.length; index++) {
            const segment = footnoteSegments[index];
            const line = segment.replace(/\r?\n$/, '');
            // Like a reference definition, a footnote definition cannot
            // interrupt a paragraph.
            if (
                footnoteFencedLines[index] ||
                !footnoteDefinitionPattern.test(line) ||
                !(endsWithBlankLine(footnoteOutput[footnoteOutput.length - 1]) || isAfterReferenceDefinitions(index) ||
                    isAfterEndOfBlock(index))
            ) {
                footnoteOutput.push(segment);
                continue;
            }
            const separator = endsWithBlankLine(footnoteOutput[footnoteOutput.length - 1]) ? ''
                : segment.endsWith('\r\n') ? '\r\n' : '\n';

            let endIndex = index;
            while (endIndex + 1 < footnoteSegments.length) {
                const nextSegment = footnoteSegments[endIndex + 1];
                const nextLine = nextSegment.replace(/\r?\n$/, '');
                if (!isBlankSegment(nextSegment)) {
                    if (
                        footnoteDefinitionPattern.test(nextLine) ||
                        footnoteInterruptingBlockPattern.test(nextLine)
                    ) {
                        break;
                    }
                    endIndex++;
                    continue;
                }
                // After a blank line, only indented lines continue the footnote.
                let lookahead = endIndex + 1;
                while (lookahead < footnoteSegments.length && isBlankSegment(footnoteSegments[lookahead])) {
                    lookahead++;
                }
                if (lookahead < footnoteSegments.length && /^(?: {4}|\t)/.test(footnoteSegments[lookahead])) {
                    endIndex = lookahead;
                    continue;
                }
                break;
            }
            while (endIndex + 1 < footnoteSegments.length && isBlankSegment(footnoteSegments[endIndex + 1])) {
                endIndex++;
            }

            const source = restoreSource(footnoteSegments.slice(index, endIndex + 1).join(''));
            const marker = addProtectedBlock(source, 'footnote-definition');
            const lineEnding = source.includes('\r\n')
                ? '\r\n'
                : '\n';
            const text = `${separator}${marker}${lineEnding}${lineEnding}`;
            replacements.push({ text, source });
            footnoteOutput.push(text);
            index = endIndex;
        }
        protectedMarkdown = footnoteOutput.join('');

        // Reference definitions are consumed by Marked and would otherwise
        // disappear. Leave the definition in place so references still resolve,
        // and add an adjacent source marker that is rendered and restored later.
        const segments = protectedMarkdown.match(/[^\n]*\n|[^\n]+$/g) ?? [];
        const output: string[] = [];
        const pendingReferenceDefinitions: string[] = [];
        const referenceFencedLines = getFencedCodeLines(protectedMarkdown);
        const flushReferenceDefinitions = (): void => {
            if (pendingReferenceDefinitions.length === 0) {
                return;
            }
            const source = restoreSource(pendingReferenceDefinitions.join(''));
            const marker = addProtectedBlock(source, 'reference-definition');
            const sourceLineEnding = source.includes('\r\n') ? '\r\n' : '\n';
            const previousOutput = output[output.length - 1] || '';
            const text = (previousOutput !== '' && !previousOutput.endsWith('\n') ? sourceLineEnding : '') +
                `${marker}${sourceLineEnding}${sourceLineEnding}`;
            // The definition itself stays in front of its marker.
            replacements.push({ text, source: '' });
            output.push(text);
            pendingReferenceDefinitions.length = 0;
        };
        // The marker would split a paragraph, so only what Marked reads as a definition gets
        // one. A definition cannot interrupt a paragraph.
        const definitionRule = marked.Lexer.rules.block.gfm.def;
        let place: 'start' | 'paragraph' | 'other' = 'start';
        const updatePlace = (index: number, line: string): void => {
            if (referenceFencedLines[index] || line.trim() === '' || this.endsBlock(line) ||
                pendingReferenceDefinitions.length > 0 || /^ {0,3}(?:=+|-+)[ \t]*$/.test(line)) {
                place = 'start';
            } else if (footnoteInterruptingBlockPattern.test(line) || line.includes('|')) {
                place = 'other';
            } else if (place === 'start') {
                place = /^(?: {4}| {0,3}\t)/.test(line) ? 'other' : 'paragraph';
            }
        };
        const startsDefinition = (index: number): boolean => place !== 'paragraph' &&
            definitionRule.test(segments.slice(index, index + 4).join('').replace(/\r\n/g, '\n'));
        let awaitingReferenceDestination = false;
        let lastReferenceLineWasBlank = false;
        for (const [index, segment] of segments.entries()) {
            if (index > 0) {
                updatePlace(index - 1, segments[index - 1].replace(/\r?\n$/, ''));
            }
            const lineEnding = segment.endsWith('\r\n')
                ? '\r\n'
                : (segment.endsWith('\n') ? '\n' : '');
            const line = lineEnding ? segment.slice(0, -lineEnding.length) : segment;
            if (referenceFencedLines[index]) {
                awaitingReferenceDestination = false;
                lastReferenceLineWasBlank = false;
                flushReferenceDefinitions();
                output.push(segment);
                continue;
            }

            if (awaitingReferenceDestination) {
                awaitingReferenceDestination = false;
                if (line.trim() !== '') {
                    output.push(segment);
                    pendingReferenceDefinitions.push(segment);
                    lastReferenceLineWasBlank = false;
                    continue;
                }
            }

            if (
                pendingReferenceDefinitions.length > 0 &&
                line.trim() === ''
            ) {
                pendingReferenceDefinitions.push(segment);
                lastReferenceLineWasBlank = true;
                continue;
            }
            if (/^ {0,3}\[[^\]\r\n]+\]:[ \t]*\S/.test(line) && startsDefinition(index)) {
                output.push(segment);
                pendingReferenceDefinitions.push(segment);
                lastReferenceLineWasBlank = false;
                continue;
            }
            if (
                /^ {0,3}\[[^\]\r\n]+\]:[ \t]*$/.test(line) &&
                index + 1 < segments.length &&
                segments[index + 1].replace(/\r?\n$/, '').trim() !== '' &&
                startsDefinition(index)
            ) {
                output.push(segment);
                pendingReferenceDefinitions.push(segment);
                awaitingReferenceDestination = true;
                lastReferenceLineWasBlank = false;
                continue;
            }
            if (
                pendingReferenceDefinitions.length > 0 &&
                !lastReferenceLineWasBlank &&
                /^[ \t]*(?:["'(])/.test(line)
            ) {
                output.push(segment);
                pendingReferenceDefinitions.push(segment);
                continue;
            }
            lastReferenceLineWasBlank = false;
            flushReferenceDefinitions();
            output.push(segment);
        }
        flushReferenceDefinitions();
        protectedMarkdown = output.join('');

        const referenceSources = new Map(protectedBlocks.filter(block => block.kind === 'reference-definition')
            .map(block => [block.marker, block.source]));
        return {
            markdown: protectedMarkdown,
            sources: protectedBlocks.map(block => block.source),
            referenceMarkers: Array.from(referenceSources.keys()),
            referenceSources,
            restore: (html: string): string => {
                let restoredHtml = html;
                for (const block of protectedBlocks) {
                    const escapedMarker = block.marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const opaqueHtml = block.kind === 'toc'
                        ? emptyMarkdownTocHtml(parseMarkdownTocBlock(block.source)?.maxLevel)
                        : block.kind === 'footnote-definition'
                        ? this.renderFootnoteDefinition(block.source)
                        : block.kind === 'callout' ? this.renderCalloutBlock(block.source)
                        : block.kind === 'front-matter' ? renderFrontMatter(block.source)
                        : renderOpaqueSource(block.source, block.kind, true);
                    const standaloneMarkerPattern = new RegExp(`<p>\\s*${escapedMarker}\\s*<\\/p>\\s*`, 'i');
                    if (standaloneMarkerPattern.test(restoredHtml)) {
                        restoredHtml = restoredHtml.replace(standaloneMarkerPattern, () => opaqueHtml);
                        continue;
                    }
                    if (block.kind === 'reference-definition') {
                        // Marked did not treat the lines as a definition (for
                        // example, they continue a paragraph), so the source is
                        // still rendered as text. Drop the extra marker and the
                        // soft break that joined it to that text.
                        restoredHtml = restoredHtml.replace(
                            new RegExp(`(?:<br\\b[^>]*>\\s*)?${escapedMarker}`, 'g'),
                            ''
                        );
                        continue;
                    }
                    if (restoredHtml.includes(block.marker)) {
                        // It is in other text or code, so show the source there. Leaving
                        // the marker would make the file impossible to save.
                        const replacement = replacements.find(({ text }) => text.includes(block.marker));
                        for (const { text, source } of [
                            ...(replacement ? [replacement] : []), { text: block.marker, source: block.source.trimEnd() },
                        ]) {
                            restoredHtml = restoredHtml.split(text).join(escapeOpaqueSourceForHtml(source));
                        }
                    }
                }
                return restoredHtml;
            },
            restoreSource,
        };
    }

    /**
     * Marked renders nothing for a definition. In a list, a quotation, or a callout in them, where there is no
     * marker that shows its source, it would be lost when that list or quotation changes.
     */
    private showNestedDefinitions(tokens: Token[], referenceSources: ReadonlyMap<string, string>): void {
        const markedSource = (token: Token | undefined): string | undefined =>
            referenceSources.get(token?.raw.match(/^\s*(MDW_OPAQUE_reference-definition_\w+)/)?.[1] ?? '');
        const visit = (children: Token[]): void => {
            for (let first = 0; first < children.length; first++) {
                if (children[first].type !== 'def') {
                    continue;
                }
                let end = first + 1;
                while (children[end]?.type === 'def' || children[end]?.type === 'space' && children[end + 1]?.type === 'def') {
                    end++;
                }
                const next = children[end]?.type === 'space' ? children[end + 1] : children[end];
                const shown = markedSource(next);
                if (shown !== undefined && next.type === 'text') {
                    // A marker is only restored from a paragraph of its own.
                    const marker = next.raw.trim();
                    if (referenceSources.has(marker)) {
                        children.splice(children.indexOf(next), 1);
                    }
                } else if (shown !== undefined) {
                    while (end > first && shown.includes(children[end - 1].raw.trim())) {
                        end--;
                    }
                }
                if (end > first) {
                    const source = children.slice(first, end).map(token => token.raw).join('').trimEnd() + '\n';
                    children.splice(first, end - first, {
                        type: 'listSourceIndent', raw: renderOpaqueSource(source, 'reference-definition', true),
                    });
                }
            }
        };
        marked.walkTokens(tokens, token => {
            if (token.type === 'list_item' || token.type === 'blockquote' || token.type === 'callout') {
                visit(token.tokens ?? []);
            }
        });
    }

    private renderCalloutBlock(source: string): string {
        const callout = parseCallout(source);
        return callout ? renderCallout(callout, this.renderCalloutContent(callout.body))
            : renderOpaqueSource(source, 'callout-source', true);
    }

    public renderCalloutContent(content: string): string {
        if (!this.referenceLinks) {
            const protectedSource = this.protectNonRenderedMarkdown(this.document.getText());
            this.referenceLinks = marked.lexer(protectedSource.markdown).links;
        }
        const bodyDocument = { getText: () => content, uri: this.document.uri } as vscode.TextDocument;
        return new MarkdownDocument(bodyDocument, undefined, {
            depth: this.footnoteContext?.depth ?? 0,
            calloutDepth: (this.footnoteContext?.calloutDepth ?? 0) + 1,
            links: this.referenceLinks || this.footnoteContext?.links || {}
        }).toHtml();
    }

    private renderFootnoteDefinition(source: string): string {
        const definition = parseFootnoteDefinition(source);
        if (!definition || (this.footnoteContext?.depth ?? 0) >= MAX_EDITABLE_FOOTNOTE_DEPTH) {
            return renderOpaqueSource(source, 'footnote-definition', true);
        }
        const key = escapeAttribute(encodeURIComponent(definition.label));
        const content = this.renderFootnoteContent(definition.content, this.footnoteContext?.depth ?? 0) || '<p><br></p>';
        return `<div class="mdw-footnote-definition" id="mdw-fn-${key}" data-mdw-footnote-definition="${key}" data-mdw-footnote-source="${encodeOpaqueSource(source)}"><a class="mdw-footnote-backref" data-mdw-footnote-backref="${key}" data-exclude-from-markdown="true" contenteditable="false" href="#mdw-fnref-${key}-1" title="Back to reference">↩</a><div class="mdw-footnote-content">${content}</div></div>\n`;
    }

    /** Render a note with the enclosing document's reference-link definitions. */
    public renderFootnoteContent(content: string, depth = 0): string {
        if (!this.referenceLinks) {
            const protectedSource = this.protectNonRenderedMarkdown(
                this.document.getText()
            );
            this.referenceLinks = marked.lexer(protectedSource.markdown).links;
        }
        const bodyDocument = {
            getText: () => content,
            uri: this.document.uri
        } as vscode.TextDocument;
        // Use the normal renderer so raw HTML, code, images and links receive
        // exactly the same protection as they do in the document body.
        return new MarkdownDocument(bodyDocument, undefined, {
            depth: depth + 1, links: this.referenceLinks, calloutDepth: this.footnoteContext?.calloutDepth,
        }).toHtml();
    }

    /**
     * Marked expands tabs to spaces, so tab-indented code (Makefiles, Go)
     * would be rewritten with spaces on save. Hide content tabs inside fenced
     * code blocks, including blockquotes, while leaving container indentation
     * intact for Marked, then restore the tabs in the rendered code.
     */
    private protectFencedCodeTabs(markdown: string): {
        markdown: string;
        restore: (html: string) => string;
    } {
        if (!markdown.includes('\t')) {
            return { markdown, restore: (html) => html };
        }
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g) ?? [];
        const fencedLines = getFencedCodeLines(markdown);
        const tabMarker = this.createPlaceholderMarker(markdown, 'CODE_TAB');
        let protectedAny = false;
        const output = segments.map((segment, index) => {
            const fenced = fencedLines[index];
            if (fenced?.kind !== 'body' || fenced.quoteDepth > MAX_QUOTE_DEPTH) {
                return segment;
            }
            const contentSegment = segment.slice(fenced.offset);
            if (!contentSegment.includes('\t')) {
                return segment;
            }
            protectedAny = true;
            return segment.slice(0, fenced.offset) + contentSegment.replace(/\t/g, tabMarker);
        });
        if (!protectedAny) {
            return { markdown, restore: (html) => html };
        }
        return {
            markdown: output.join(''),
            restore: (html) => html.split(tabMarker).join('\t'),
        };
    }

    /**
     * Marked keeps only the first word of a fence's info string (the
     * language), so "```js title=\"a.js\"" would lose `title="a.js"` on save.
     * Put a marker in place of such an info string while Marked parses, then
     * turn the marker back into the language and keep the whole info string
     * in data-mdw-code-info.
     */
    private protectFencedCodeInfoStrings(markdown: string): {
        markdown: string;
        restore: (html: string) => string;
        restoreSource: (source: string) => string;
    } {
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g) ?? [];
        const fencedLines = getFencedCodeLines(markdown);
        const infoMarker = this.createPlaceholderMarker(markdown, 'CODE_INFO');
        const infoStrings: string[] = [];
        const infoSources: string[] = [];
        const output = segments.map((segment, index) => {
            const fenced = fencedLines[index];
            if (fenced?.kind !== 'open' || fenced.quoteDepth > MAX_QUOTE_DEPTH) {
                return segment;
            }
            const lineEnding = segment.endsWith('\n') ? (segment.endsWith('\r\n') ? '\r\n' : '\n') : '';
            const line = segment.slice(fenced.offset, segment.length - lineEnding.length);
            const match = line.match(/^( {0,3}(?:`{3,}|~{3,}))[ \t]*(\S+)[ \t]+(\S.*?)[ \t]*$/);
            if (!match || match[2].startsWith('{')) {
                return segment;
            }
            infoStrings.push(`${match[2]} ${match[3]}`);
            infoSources.push(line.slice(match[1].length));
            return `${segment.slice(0, fenced.offset)}${match[1]}${infoMarker}${infoStrings.length - 1}END${lineEnding}`;
        });
        if (infoStrings.length === 0) {
            return { markdown, restore: (html) => html, restoreSource: (source) => source };
        }
        const escapedMarker = infoMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return {
            markdown: output.join(''),
            // Without the class, the line was not a fence for Marked, as in "Body\n10. text\n    ```js a".
            restore: (html) => html.replace(
                new RegExp(`(?<!class="language-)${escapedMarker}(\\d+)END`, 'g'),
                (_match, index: string) => escapeAttribute(infoStrings[Number(index)] ?? '')
            ).replace(
                new RegExp(`class="language-${escapedMarker}(\\d+)END"`, 'g'),
                (_match, index: string) => {
                    const info = infoStrings[Number(index)] ?? '';
                    const language = info.split(/\s+/)[0] ?? '';
                    return `class="language-${escapeAttribute(language)}" data-mdw-code-info="${escapeAttribute(info)}"`;
                }
            ),
            restoreSource: (source) => source.replace(
                new RegExp(`${escapedMarker}(\\d+)END`, 'g'), (_match, index: string) => infoSources[Number(index)]
            ),
        };
    }

    private normalizeIgnoredLineWhitespace(markdown: string): string {
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g);
        if (!segments || segments.length === 0) {
            return markdown;
        }

        const output: string[] = [];
        const fencedLines = getFencedCodeLines(markdown);

        for (const [index, segment] of segments.entries()) {
            const lineEnding = segment.endsWith('\r\n')
                ? '\r\n'
                : (segment.endsWith('\n') ? '\n' : '');
            const lineWithoutEnding = lineEnding
                ? segment.slice(0, -lineEnding.length)
                : segment;
            const line = this.stripTrailingCarriageReturn(lineWithoutEnding);

            if (fencedLines[index]) {
                output.push(segment);
                continue;
            }

            const normalizedLine = line.trim() === '' ? '' : line;
            output.push(`${normalizedLine}${lineEnding}`);
        }

        return output.join('');
    }

    /**
     * Follows the lines of a document to tell which list item a later line is
     * in. `columnFor` gives the column where the content of that item starts.
     */
    private createListItemTracker(): { read(line: string): void; columnFor(line: string): number } {
        let columns: number[] = [];
        let isAfterBlank = true;
        let isInParagraph = false;
        const indentOf = (line: string): number => getVisualIndentWidth(line.match(/^[ \t]*/)![0]);
        const containing = (indent: number): number[] => columns.filter(column => column <= indent);
        return {
            read: line => {
                if (line.trim() === '') {
                    isAfterBlank = true;
                    isInParagraph = false;
                    return;
                }
                let rest = line;
                let start = 0;
                while (!/^[ \t]*([*-])(?:[ \t]*\1){2,}[ \t]*$/.test(rest)) {
                    const marker = /^([ \t]*)([*+-]|\d{1,9}[.)])([ \t]+|$)/.exec(rest);
                    const indent = start + getVisualIndentWidth(marker?.[1] ?? '');
                    if (!marker || indent - (containing(indent).pop() ?? 0) >= 4) {
                        break;
                    }
                    // Only some items can interrupt a paragraph of the same container.
                    if (isInParagraph && containing(indent).length === columns.length &&
                        (/^\d/.test(marker[2]) && Number.parseInt(marker[2], 10) !== 1 ||
                            rest.length === marker[0].length)) {
                        break;
                    }
                    const spacing = getVisualIndentWidth(marker[3]);
                    start = indent + marker[2].length + (spacing >= 5 || spacing === 0 ? 1 : spacing);
                    columns = [...containing(indent), start];
                    rest = spacing >= 5 ? '' : rest.slice(marker[0].length);
                    isAfterBlank = false;
                    isInParagraph = false;
                }
                // Without a blank line, less indented text continues the paragraph.
                if (isAfterBlank) {
                    columns = containing(indentOf(line));
                }
                isAfterBlank = false;
                isInParagraph = !/^[ \t]*(?:$|#{1,6}(?:[ \t]|$)|`{3}|~{3}|([*_-])(?:[ \t]*\1){2,}[ \t]*$)/.test(rest);
            },
            columnFor: line => containing(indentOf(line)).pop() ?? 0,
        };
    }

    private preserveExtraBlankLines(markdown: string, blanklineMarker: string, keepInListItems: boolean): string {
        // Keep original content when there is nothing to transform.
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g);
        if (!segments || segments.length === 0) {
            return markdown;
        }

        const output: string[] = [];
        const pendingBlankSegments: string[] = [];
        const fencedLines = getFencedCodeLines(markdown);

        const isBlankSegment = (segment: string): boolean => {
            if (!segment.endsWith('\n')) {
                return false;
            }
            const line = segment.slice(0, -1);
            return line.trim() === '';
        };

        const listItems = this.createListItemTracker();
        const flushPendingBlankSegments = (nextLine = ''): void => {
            if (pendingBlankSegments.length === 0) {
                return;
            }

            // Keep the first blank line as-is for normal Markdown block separation.
            output.push(pendingBlankSegments[0]);

            // Convert additional blank lines into explicit blank line markers,
            // in the list item that the next line is in.
            const indent = ' '.repeat(keepInListItems ? listItems.columnFor(nextLine) : 0);
            for (let i = 1; i < pendingBlankSegments.length; i++) {
                output.push(`${indent}${blanklineMarker}\n`);
                output.push('\n');
            }

            pendingBlankSegments.length = 0;
        };

        for (const [index, segment] of segments.entries()) {
            if (!fencedLines[index] && isBlankSegment(segment)) {
                pendingBlankSegments.push(segment);
                listItems.read('');
                continue;
            }

            flushPendingBlankSegments(segment);
            output.push(segment);
            if (!fencedLines[index] || fencedLines[index]!.kind === 'open') {
                listItems.read(segment);
            }
        }

        flushPendingBlankSegments();
        return output.join('');
    }

    private preserveEmptyBlockquoteLines(
        markdown: string,
        blockquoteEmptyLineMarker: string,
        keepInListItems: boolean
    ): string {
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g);
        if (!segments || segments.length === 0) {
            return markdown;
        }

        const output: string[] = [];
        const fencedLines = getFencedCodeLines(markdown);
        const getSegmentLineInfo = (segment: string): { line: string; lineEnding: string } => {
            const lineEnding = segment.endsWith('\r\n')
                ? '\r\n'
                : (segment.endsWith('\n') ? '\n' : '');
            const lineWithoutEnding = lineEnding
                ? segment.slice(0, -lineEnding.length)
                : segment;
            return {
                line: this.stripTrailingCarriageReturn(lineWithoutEnding),
                lineEnding,
            };
        };
        let listItems = this.createListItemTracker();
        const readLine = (line: string): void => {
            const quoted = this.parseBlockquoteLine(line, { allowListPrefix: true });
            if (quoted) {
                listItems.read(quoted.content);
            } else {
                listItems = this.createListItemTracker();
            }
        };
        const emitEmptyBlockquoteMarker = (quotePrefix: string, indent: string, lineEnding: string): void => {
            const normalizedLineEnding = lineEnding || '\n';
            output.push(`${quotePrefix}${normalizedLineEnding}`);
            output.push(`${quotePrefix} ${indent}${blockquoteEmptyLineMarker}${normalizedLineEnding}`);
            output.push(`${quotePrefix}${normalizedLineEnding}`);
        };

        for (let i = 0; i < segments.length; i++) {
            const segment = segments[i];
            const { line } = getSegmentLineInfo(segment);
            if (fencedLines[i]) {
                output.push(segment);
                if (fencedLines[i]!.kind === 'open') {
                    readLine(line);
                }
                continue;
            }

            const parsedQuoteLine = this.parseBlockquoteLine(line);
            if (!parsedQuoteLine ||
                parsedQuoteLine.content.trim() !== '' ||
                (parsedQuoteLine.prefixTrimmed.match(/>/g)?.length ?? 0) > MAX_QUOTE_DEPTH) {
                output.push(segment);
                readLine(line);
                continue;
            }

            const run: Array<{ hasTrailingSpace: boolean; lineEnding: string }> = [];
            let j = i;
            while (j < segments.length) {
                const runLineInfo = getSegmentLineInfo(segments[j]);
                const runParsedLine = this.parseBlockquoteLine(runLineInfo.line);
                if (!runParsedLine ||
                    runParsedLine.content.trim() !== '' ||
                    runParsedLine.prefixTrimmed !== parsedQuoteLine.prefixTrimmed) {
                    break;
                }
                run.push({
                    hasTrailingSpace: runParsedLine.prefixRaw !== runParsedLine.prefixTrimmed,
                    lineEnding: runLineInfo.lineEnding,
                });
                j++;
            }

            const prevLine = i > 0 ? getSegmentLineInfo(segments[i - 1]).line : '';
            const nextLine = j < segments.length ? getSegmentLineInfo(segments[j]).line : '';
            const prevParsedLine = i > 0
                ? this.parseBlockquoteLine(prevLine, { allowListPrefix: true })
                : null;
            const nextParsedLine = j < segments.length
                ? this.parseBlockquoteLine(nextLine)
                : null;
            const hasPrevContent = !!(
                prevParsedLine &&
                prevParsedLine.quoteDepth >= parsedQuoteLine.quoteDepth &&
                prevParsedLine.indentWidth === parsedQuoteLine.indentWidth &&
                prevParsedLine.content.trim() !== ''
            );
            const hasNextContent = !!(
                nextParsedLine &&
                nextParsedLine.quoteDepth >= parsedQuoteLine.quoteDepth &&
                nextParsedLine.indentWidth === parsedQuoteLine.indentWidth &&
                nextParsedLine.content.trim() !== ''
            );

            // Mirror preserveExtraBlankLines: between two blocks inside the same
            // quote, the first blank quote line is normal block separation and
            // only additional lines represent explicit empty paragraphs.
            // Leading, trailing, or empty-only quote lines are all explicit.
            const emptyLineCount = hasPrevContent && hasNextContent
                ? Math.max(0, run.length - 1)
                : run.length;

            if (emptyLineCount === 0) {
                for (let k = i; k < j; k++) {
                    output.push(segments[k]);
                }
            } else {
                const markerLineEnding = run.length > 0
                    ? (run[run.length - 1].lineEnding || '\n')
                    : '\n';
                const indent = ' '.repeat(keepInListItems && hasNextContent ? listItems.columnFor(nextParsedLine!.content) : 0);
                for (let k = 0; k < emptyLineCount; k++) {
                    emitEmptyBlockquoteMarker(parsedQuoteLine.prefixTrimmed, indent, markerLineEnding);
                }
            }

            listItems.read('');
            i = j - 1;
        }

        return output.join('');
    }

    private parseBlockquoteLine(
        line: string,
        options: { allowListPrefix?: boolean } = {}
    ): {
        prefixRaw: string;
        prefixTrimmed: string;
        content: string;
        indentWidth: number;
        quoteDepth: number;
    } | null {
        const directMatch = line.match(/^(( {0,3})(?:>[ \t]?)+)(.*)$/);
        if (directMatch) {
            const prefixRaw = directMatch[1];
            const leadingSpaces = directMatch[2] ?? '';
            const prefixTrimmed = prefixRaw.replace(/[ \t]+$/, '');
            return {
                prefixRaw,
                prefixTrimmed,
                content: directMatch[3] ?? '',
                indentWidth: leadingSpaces.length,
                quoteDepth: (prefixTrimmed.match(/>/g) || []).length,
            };
        }
        if (options.allowListPrefix) {
            const listMatch = line.match(
                /^([ \t]*(?:[*+-]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)((?:>[ \t]?)+)(.*)$/
            );
            if (listMatch) {
                const listPrefix = listMatch[1];
                const quotePrefix = listMatch[2];
                const trimmedQuote = quotePrefix.replace(/[ \t]+$/, '');
                let indentWidth = 0;
                for (const ch of listPrefix) {
                    indentWidth += ch === '\t' ? 4 - (indentWidth % 4) : 1;
                }
                return {
                    prefixRaw: `${listPrefix}${quotePrefix}`,
                    prefixTrimmed: `${' '.repeat(indentWidth)}${trimmedQuote}`,
                    content: listMatch[3] ?? '',
                    indentWidth,
                    quoteDepth: (trimmedQuote.match(/>/g) || []).length,
                };
            }
        }
        return null;
    }

    private escapePlaceholderAngleBrackets(markdown: string): string {
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g);
        if (!segments || segments.length === 0) {
            return markdown;
        }

        const output: string[] = [];
        const fencedLines = getFencedCodeLines(markdown);

        for (const [index, segment] of segments.entries()) {
            const lineEnding = segment.endsWith('\r\n')
                ? '\r\n'
                : (segment.endsWith('\n') ? '\n' : '');
            const lineWithoutEnding = lineEnding
                ? segment.slice(0, -lineEnding.length)
                : segment;
            const line = this.stripTrailingCarriageReturn(lineWithoutEnding);

            if (fencedLines[index]) {
                output.push(segment);
                continue;
            }

            // Keep inline-code, indented-code, and read-only nested quote lines untouched.
            if (line.includes('`') ||
                /^(?: {4,}|\t)/.test(line) ||
                (this.parseBlockquoteLine(line)?.prefixTrimmed.match(/>/g)?.length ?? 0) > MAX_QUOTE_DEPTH) {
                output.push(segment);
                continue;
            }

            output.push(`${this.escapeUnknownPlaceholderTagsInLine(line)}${lineEnding}`);
        }

        return output.join('');
    }

    private escapeUnknownPlaceholderTagsInLine(line: string): string {
        // Ignore angle brackets inside inline code spans or inline math so
        // expressions like "$a < b$ and $c > d$" do not trigger escaping of
        // unrelated custom HTML tags on the same line.
        const masked = line
            .replace(/`+[^`\n]*`+/g, match => ' '.repeat(match.length))
            .replace(/\$(?![$\s])(?:\\[^\r\n]|[^\\$\r\n])+?\$(?!\d)/g, match => ' '.repeat(match.length));
        const angleTokens = masked.match(/<[^<>\n]+>/g);
        if (!angleTokens || angleTokens.length < 2) {
            return line;
        }

        const hasNonHtmlToken = angleTokens.some((token) => {
            if (this.isAutolinkAngleToken(token)) {
                return false;
            }
            return !this.isHtmlTagLikeAngleToken(token);
        });
        if (!hasNonHtmlToken) {
            return line;
        }

        return line.replace(/<([A-Za-z][A-Za-z0-9-]*)>/g, (match, tagName: string, offset: number) => {
            if (masked.slice(offset, offset + match.length) !== match) {
                return match;
            }
            if (MarkdownDocument.commonHtmlTagNames.has(tagName.toLowerCase())) {
                return match;
            }
            return `&lt;${tagName}&gt;`;
        });
    }

    private isAutolinkAngleToken(token: string): boolean {
        if (/^<(?:https?:\/\/|ftp:\/\/|mailto:)[^>\s]+>$/i.test(token)) {
            return true;
        }

        return /^<[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}>$/.test(token);
    }

    private isHtmlTagLikeAngleToken(token: string): boolean {
        return /^<\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?\/?>$/.test(token);
    }

    private stripTrailingCarriageReturn(line: string): string {
        return line.endsWith('\r') ? line.slice(0, -1) : line;
    }

    private createPlaceholderMarker(content: string, purpose: string): string {
        // The parts of a file share their markers, so that the patterns that find
        // them are not compiled again for each part.
        const markers = this.footnoteContext?.markers;
        const shared = markers?.get(purpose);
        if (shared && !content.includes(shared)) {
            return shared;
        }
        for (let attempt = 0; attempt < 100; attempt++) {
            const marker = `MDW_${purpose}_${getNonce()}`;
            if (!content.includes(marker)) {
                markers?.set(purpose, marker);
                return marker;
            }
        }
        throw new Error(`Could not create a unique ${purpose} marker`);
    }

    private convertImagePaths(html: string): string {
        if (!/<img\b/i.test(html)) {
            return html;
        }
        const { createWindow } = require('@mixmark-io/domino');
        const root = createWindow(`<div id="mdw-img-root">${html}</div>`).document.getElementById('mdw-img-root');
        if (!root) {
            return html;
        }
        // data-md-path is an internal trust marker added below. Raw Markdown HTML
        // must not be able to provide its own value and influence later imports
        // or Markdown serialization. Use DOM traversal rather than a tag regex so
        // malformed quoting cannot skip stripping data-md-path.
        for (const imageElement of Array.from<any>(root.querySelectorAll('img'))) {
            imageElement.removeAttribute('data-md-path');
            const src = imageElement.getAttribute('src');
            if (!src) {
                continue;
            }
            // Decode URL-encoded src (marked encodes non-ASCII characters like Japanese)
            let decodedSrc = src;
            try {
                decodedSrc = decodeURIComponent(src);
            } catch {
                // Use original value when decode fails
            }

            // Strip WHATWG-ignored ASCII tabs/newlines before inspecting data: URLs
            // so whitespace-obfuscated SVG or non-image data: URLs cannot pass through.
            const normalizedSchemeCheck = decodedSrc.replace(/[\t\r\n]/g, '').trim();
            if (/^data:/i.test(normalizedSchemeCheck)) {
                if (/^data:\s*image\/svg\+xml\s*[;,]/i.test(normalizedSchemeCheck)) {
                    const sanitized = sanitizeSvgDataUrl(src.replace(/[\t\r\n]/g, '').trim(), 20 * 1024 * 1024);
                    if (sanitized) {
                        imageElement.setAttribute('src', sanitized);
                    } else {
                        imageElement.removeAttribute('src');
                    }
                    continue;
                }
                if (/^data:\s*image\/(?:png|jpeg|jpg|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon)\s*[;,]/i.test(normalizedSchemeCheck)) {
                    continue;
                }
                // Reject non-image or unrecognized data: URLs (e.g. data:text/html).
                imageElement.removeAttribute('src');
                continue;
            }

            // Skip if already an absolute HTTP(S) URL
            if (/^https?:\/\//i.test(normalizedSchemeCheck)) {
                continue;
            }

            if (!this.webview) {
                continue;
            }

            // Never grant a local resource URI during synchronous rendering.
            // The Webview requests this original path; the host verifies its
            // canonical location before returning bounded image bytes.
            imageElement.removeAttribute('src');
            imageElement.setAttribute('data-md-path', src);
        }
        return root.innerHTML;
    }
}

// Made with Bob
