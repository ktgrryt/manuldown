import * as vscode from 'vscode';
import { marked, Token, Tokens, Links } from 'marked';
import { getNonce } from '../utils/getNonce';
import { sanitizeSvgDataUrl } from '../utils/svgSanitizer';
import { closingBracket } from '../utils/markdownImagePaths';
import { MAX_EDITABLE_FOOTNOTE_DEPTH, numberFootnotes, parseFootnoteDefinition } from './Footnotes';
import { MarkdownSourceBlock } from './MarkdownSource';
import { emptyMarkdownTocHtml, markdownTocRanges, parseMarkdownTocBlock, renderMarkdownTocs } from './MarkdownToc';
import { calloutRanges, parseCallout, renderCallout, unsupportedCalloutSource } from './Callouts';
import { boundedBlockquote, markdownNesting, MAX_CALLOUT_DEPTH, MAX_QUOTE_DEPTH, withMarkdownNesting } from './MarkdownNesting';
import { matchTableHeaderCommentPrefix, renderConfiguredTableHtml, TableHeaderConfig } from './TableHeaders';
import { detectListIndentSize as detectSharedListIndentSize, getVisualIndentWidth as getSharedVisualIndentWidth } from './MarkdownListIndent';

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

    constructor(
        private readonly document: vscode.TextDocument,
        private readonly webview?: vscode.Webview,
        private readonly footnoteContext: { depth: number; links: Links; calloutDepth?: number } | undefined = undefined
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
            const blockquoteBlankPreservedMarkdown = this.preserveEmptyBlockquoteLines(
                escapedPlaceholderMarkdown,
                blockquoteEmptyLineMarker
            );
            const preprocessedMarkdown = this.preserveExtraBlankLines(
                blockquoteBlankPreservedMarkdown,
                blanklineMarker
            );
            const sourceIndentAnnotatedMarkdown = this.annotateListItemSourceIndents(
                preprocessedMarkdown,
                listIndentWrapperMarker,
                listIndentMarkerPrefix
            );
            const listBlockMarker = new RegExp(
                `^(?:\\[([ xX])\\][ \\t]+)?(${listIndentMarkerPrefix}\\d+M[0-9a-f]{2}END )` +
                '(?= {0,3}(?:>|#{1,6}(?:[ \\t]|$)|`{3,}|~{3,}|<!--\\s*manuldown:table\\b|' +
                '(?:[*+-]|\\d+[.)])(?:[ \\t]|$)|(?:[*_-][ \\t]*){3,}(?:\\n|$)))'
            );
            const lexer = new marked.Lexer({
                ...marked.defaults,
                extensions: {
                    ...marked.defaults.extensions!,
                    block: [
                        (source: string) => {
                            const match = source.match(listBlockMarker);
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
            if (this.footnoteContext) {
                Object.assign(lexer.tokens.links, this.footnoteContext.links);
            }
            const tokens = lexer.lex(sourceIndentAnnotatedMarkdown);
            this.referenceLinks = tokens.links;
            markSingleLineBreaks(tokens);
            let html = marked.parser(tokens);
            html = codeTabProtection.restore(html);
            html = codeInfoProtection.restore(html);
            html = opaqueBlockProtection.restore(html);
            html = html.replace(
                new RegExp(`<p>\\s*${blanklineMarker}\\s*<\\/p>`, 'gi'),
                MarkdownDocument.blanklineMarkerHtml
            );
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

            // Restore explicit empty quote lines that were preserved with a marker.
            const blockquoteEmptyLineMarkerPattern = new RegExp(
                `<p>\\s*${blockquoteEmptyLineMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*<\\/p>`,
                'gi'
            );
            html = html.replace(
                blockquoteEmptyLineMarkerPattern,
                '<p><br></p>'
            );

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

    public getSourceBlocks(): MarkdownSourceBlock[] {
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
        const links = marked.lexer(protection.markdown).links;
        const blocks: MarkdownSourceBlock[] = merged.map((range, index) => {
            const end = merged[index + 1]?.start ?? source.length;
            const raw = source.slice(range.start, end);
            const fragmentDocument = { getText: () => raw, uri: this.document.uri } as vscode.TextDocument;
            const fragment = new MarkdownDocument(fragmentDocument, undefined,
                { depth: this.footnoteContext?.depth ?? 0, links });
            return { source: raw, start: range.start, end, html: fragment.toHtml() };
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

    private getVisualIndentWidth(value: string): number {
        return getSharedVisualIndentWidth(value);
    }

    private detectListIndentSize(markdown: string): number | null {
        const fencedLines = this.getFencedCodeLines(markdown);
        const fencedMask = fencedLines.map((entry) => Boolean(entry && entry.kind !== 'open'));
        return detectSharedListIndentSize(markdown, fencedMask);
    }

    private annotateListItemSourceIndents(
        markdown: string,
        indentWrapperMarker: string,
        sourceIndentMarkerPrefix: string
    ): string {
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g);
        if (!segments || segments.length === 0) {
            return markdown;
        }

        const output: string[] = [];
        const fencedLines = this.getFencedCodeLines(markdown);
        const activeListStacks = new Map<string, Array<{
            sourceIndent: number;
            depth: number;
            // Column where the item's content starts, in the source and in the
            // re-indented Markdown that is given to Marked.
            sourceContentColumn: number;
            parserContentColumn: number;
        }>>();
        const parserNestedIndent = this.detectListIndentSize(markdown) ?? 2;
        let mathBlockEnd = -1;
        let leadingIndentedCode: { quoteDepth: number; minIndent: number } | null = null;

        for (let index = 0; index < segments.length; index++) {
            const segment = segments[index];
            const lineEnding = segment.endsWith('\r\n')
                ? '\r\n'
                : (segment.endsWith('\n') ? '\n' : '');
            const lineWithoutEnding = lineEnding
                ? segment.slice(0, -lineEnding.length)
                : segment;

            if (leadingIndentedCode) {
                const quoted = this.stripBlockquotePrefix(lineWithoutEnding, leadingIndentedCode.quoteDepth);
                const indent = quoted.content.match(/^[ \t]*/)?.[0] ?? '';
                if (quoted.depth === leadingIndentedCode.quoteDepth &&
                    (quoted.content.trim() === '' || this.getVisualIndentWidth(indent) >= leadingIndentedCode.minIndent)) {
                    // List-looking lines inside this code block are literal
                    // code; inserting more item markers would split the block.
                    output.push(segment);
                    continue;
                }
                leadingIndentedCode = null;
            }

            // TeX lines such as "+ c" or "- x" in a "$$" block are not items.
            if (index <= mathBlockEnd) {
                output.push(segment);
                continue;
            }

            if (fencedLines[index] && fencedLines[index]!.kind !== 'open') {
                output.push(segment);
                continue;
            }

            mathBlockEnd = this.findMathBlockEnd(segments, index);

            const trimmed = lineWithoutEnding.trim();
            if (/^([*-])(?:\s*\1){2,}\s*$/.test(trimmed)) {
                activeListStacks.clear();
                output.push(segment);
                continue;
            }

            const listMatch = lineWithoutEnding.match(/^((?:[ \t]*>[ \t]?)*)([ \t]*)([*+-]|\d+[.)])([ \t]+|$)((?:\[[ xX]\](?:[ \t]+|$))?)/);
            if (!listMatch) {
                if (trimmed !== '' && !/^<p\b[^>]*\bdata-mdw-blankline=/i.test(trimmed)) {
                    // An image or another indented block continues its list
                    // item. Forgetting that parent made a following child list
                    // reopen inside a separate, empty indent wrapper.
                    const continuation = lineWithoutEnding.match(/^((?:[ \t]*>[ \t]?)*)([ \t]*)/)!;
                    const stackKey = continuation[1];
                    const stack = activeListStacks.get(stackKey) ?? [];
                    const continuationIndent = this.getVisualIndentWidth(continuation[2]);
                    let parentIndex = stack.length - 1;
                    while (parentIndex >= 0 && continuationIndent < stack[parentIndex].sourceContentColumn) {
                        parentIndex--;
                    }
                    if (parentIndex < 0) {
                        activeListStacks.clear();
                    } else {
                        activeListStacks.set(stackKey, stack.slice(0, parentIndex + 1));
                    }
                }
                output.push(segment);
                continue;
            }

            const [, blockquotePrefix, indent, marker, spacing, possibleTaskPrefix] = listMatch;
            if ((blockquotePrefix.match(/>/g)?.length ?? 0) > MAX_QUOTE_DEPTH) {
                output.push(segment);
                continue;
            }
            // At least five spaces after the bullet start indented code, so a
            // following "[ ]" is literal code rather than a task checkbox.
            const taskPrefix = this.getVisualIndentWidth(spacing) >= 5 ? '' : possibleTaskPrefix;
            const originalMarkerPrefix = `${blockquotePrefix}${indent}${marker}${spacing}${taskPrefix}`;
            const rest = lineWithoutEnding.slice(originalMarkerPrefix.length);
            const sourceIndent = this.getVisualIndentWidth(indent);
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
                    sourceDepth = sourceIndent >= parserNestedIndent
                        ? Math.max(1, Math.round(sourceIndent / parserNestedIndent))
                        : 0;
                    stack = [];
                }
            }

            const parentDepth = stack.length > 0 ? stack[stack.length - 1].depth : -1;
            for (let depth = parentDepth + 1; depth < sourceDepth; depth++) {
                const wrapperIndentText = ' '.repeat(depth * parserNestedIndent);
                const wrapperPrefix = `${blockquotePrefix}${wrapperIndentText}${marker}${spacing}`;
                output.push(`${wrapperPrefix}${indentWrapperMarker}${lineEnding}`);
            }

            let parserIndent = sourceDepth > 0
                ? sourceDepth * parserNestedIndent
                : Math.min(sourceIndent, 3);
            // Marked nests an item only when it starts at or after its parent's
            // content column, which is wider than the indent unit for markers
            // such as "1. ".
            const parentEntry = stack.length > 0 ? stack[stack.length - 1] : null;
            if (parentEntry && parentEntry.depth === sourceDepth - 1) {
                parserIndent = Math.max(parserIndent, parentEntry.parserContentColumn);
            }
            const parserIndentText = ' '.repeat(Math.max(0, parserIndent));
            // An empty task may end right after its brackets: editors and formatters
            // trim the space that Marked needs there.
            const taskSpacing = taskPrefix.endsWith(']') ? ' ' : '';
            const markerPrefix = `${blockquotePrefix}${parserIndentText}${marker}${spacing || ' '}${taskPrefix}${taskSpacing}`;
            // The space keeps the marker from changing how the item's leading
            // inline delimiters parse: "**(note)**" or "_text_" directly after
            // an alphanumeric marker would no longer open emphasis.
            const markerStyle = Buffer.from(marker.slice(-1)).toString('hex');
            output.push(`${markerPrefix}${sourceIndentMarkerPrefix}${sourceIndent}M${markerStyle}END ${rest || '&nbsp;'}${lineEnding}`);
            // Five or more spaces after the marker make the content an indented
            // code block that starts one space after the marker.
            const spacingWidth = this.getVisualIndentWidth(spacing);
            const contentOffset = marker.length + (spacingWidth >= 5 ? 1 : spacingWidth);
            if (spacingWidth >= 5) {
                leadingIndentedCode = {
                    quoteDepth: (blockquotePrefix.match(/>/g) ?? []).length,
                    minIndent: sourceIndent + contentOffset + 4,
                };
            }
            stack.push({
                sourceIndent,
                depth: sourceDepth,
                sourceContentColumn: sourceIndent + contentOffset,
                parserContentColumn: parserIndent + contentOffset,
            });
            activeListStacks.set(stackKey, stack);
        }

        return output.join('');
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

    private protectNonRenderedMarkdown(markdown: string): {
        markdown: string;
        sources: string[];
        restore: (html: string) => string;
    } {
        const protectedBlocks: Array<{ marker: string; source: string; kind: string }> = [];
        let protectedMarkdown = markdown;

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
        const rawHtmlFencedLines = this.getFencedCodeLines(protectedMarkdown);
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
                    if (!endsWithBlankLine(rawHtmlOutput[rawHtmlOutput.length - 1])) {
                        rawHtmlOutput.push(lineEnding);
                    }
                    rawHtmlOutput.push(`${marker}${lineEnding}${lineEnding}`);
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
            if (!endsWithBlankLine(rawHtmlOutput[rawHtmlOutput.length - 1])) {
                rawHtmlOutput.push(lineEnding);
            }
            rawHtmlOutput.push(`${marker}${lineEnding}${lineEnding}`);
            index = boundaryEndIndex;
        }
        protectedMarkdown = rawHtmlOutput.join('');

        // Extract only lexer-confirmed blocks before whitespace/list markers
        // are inserted. Their original delimiters and body remain trustworthy
        // source, and body rendering uses the ordinary document pipeline.
        const markerAfterSeparator = (after: string): string =>
            /^[ \t]*\r?\n/.test(after) ? '\n' : '\n\n';
        for (const range of calloutRanges(protectedMarkdown).reverse()) {
            const source = protectedMarkdown.slice(range.start, range.end);
            const marker = addProtectedBlock(source, (this.footnoteContext?.calloutDepth ?? 0) >= MAX_CALLOUT_DEPTH
                ? 'callout-source' : 'callout');
            const before = protectedMarkdown.slice(0, range.start);
            const after = protectedMarkdown.slice(range.end);
            protectedMarkdown = before + (endsWithBlankLine(before) ? '' : '\n') + marker + markerAfterSeparator(after) + after;
        }

        // Comment-delimited live TOCs remain one source block. The lexer-based
        // ranges exclude literal examples in fenced code and raw HTML.
        for (const range of markdownTocRanges(protectedMarkdown).reverse()) {
            const source = protectedMarkdown.slice(range.start, range.end);
            const marker = addProtectedBlock(source, 'toc');
            const before = protectedMarkdown.slice(0, range.start);
            const after = protectedMarkdown.slice(range.end);
            protectedMarkdown = before + (endsWithBlankLine(before) ? '' : '\n') + marker + markerAfterSeparator(after) + after;
        }

        // Extract definitions before Marked parses reference-style links. Their
        // bodies are rendered separately as editable Markdown at the same position.
        const footnoteDefinitionPattern = /^ {0,3}\[\^[^\[\]\s\\]+\]:/;
        const footnoteInterruptingBlockPattern = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|[*+-][ \t]|\d+[.)][ \t]|`{3,}|~{3,}|<|\$\$[ \t]*$|:{3,}|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$)/;
        const isBlankSegment = (segment: string): boolean => segment.replace(/\r?\n$/, '').trim() === '';
        const footnoteSegments = protectedMarkdown.match(/[^\n]*\n|[^\n]+$/g) ?? [];
        const footnoteOutput: string[] = [];
        const footnoteFencedLines = this.getFencedCodeLines(protectedMarkdown);
        for (let index = 0; index < footnoteSegments.length; index++) {
            const segment = footnoteSegments[index];
            const line = segment.replace(/\r?\n$/, '');
            // Like a reference definition, a footnote definition cannot
            // interrupt a paragraph.
            if (
                footnoteFencedLines[index] ||
                !footnoteDefinitionPattern.test(line) ||
                !endsWithBlankLine(footnoteOutput[footnoteOutput.length - 1])
            ) {
                footnoteOutput.push(segment);
                continue;
            }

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

            const source = footnoteSegments.slice(index, endIndex + 1).join('');
            const marker = addProtectedBlock(source, 'footnote-definition');
            const lineEnding = source.includes('\r\n')
                ? '\r\n'
                : '\n';
            footnoteOutput.push(`${marker}${lineEnding}${lineEnding}`);
            index = endIndex;
        }
        protectedMarkdown = footnoteOutput.join('');

        // Reference definitions are consumed by Marked and would otherwise
        // disappear. Leave the definition in place so references still resolve,
        // and add an adjacent source marker that is rendered and restored later.
        const segments = protectedMarkdown.match(/[^\n]*\n|[^\n]+$/g) ?? [];
        const output: string[] = [];
        const pendingReferenceDefinitions: string[] = [];
        const referenceFencedLines = this.getFencedCodeLines(protectedMarkdown);
        const flushReferenceDefinitions = (): void => {
            if (pendingReferenceDefinitions.length === 0) {
                return;
            }
            const source = pendingReferenceDefinitions.join('');
            const marker = addProtectedBlock(source, 'reference-definition');
            const sourceLineEnding = source.includes('\r\n') ? '\r\n' : '\n';
            const previousOutput = output[output.length - 1] || '';
            if (previousOutput !== '' && !previousOutput.endsWith('\n')) {
                output.push(sourceLineEnding);
            }
            output.push(`${marker}${sourceLineEnding}${sourceLineEnding}`);
            pendingReferenceDefinitions.length = 0;
        };
        let awaitingReferenceDestination = false;
        let lastReferenceLineWasBlank = false;
        for (const [index, segment] of segments.entries()) {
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
            if (/^ {0,3}\[[^\]\r\n]+\]:[ \t]*\S/.test(line)) {
                output.push(segment);
                pendingReferenceDefinitions.push(segment);
                lastReferenceLineWasBlank = false;
                continue;
            }
            if (
                /^ {0,3}\[[^\]\r\n]+\]:[ \t]*$/.test(line) &&
                index + 1 < segments.length &&
                segments[index + 1].replace(/\r?\n$/, '').trim() !== ''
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

        return {
            markdown: protectedMarkdown,
            sources: protectedBlocks.map(block => block.source),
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
                    }
                }
                return restoredHtml;
            }
        };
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

    private stripBlockquotePrefix(line: string, limit = Number.POSITIVE_INFINITY): {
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

    /** Locate fences without treating list/quote prefixes as code content. */
    private getFencedCodeLines(markdown: string): Array<{ kind: 'open' | 'body' | 'close'; offset: number; quoteDepth: number } | null> {
        type Container = { kind: 'quote' } | { kind: 'list'; width: number };
        let fence: { marker: '`' | '~'; length: number; containers: Container[]; quoteDepth: number } | null = null;
        let inDollarMath = false;
        let activeContainers: Container[] = [];
        const consumeContainers = (line: string, containers: Container[]) => {
            let offset = 0;
            const matched: Container[] = [];
            for (const container of containers) {
                if (container.kind === 'quote') {
                    const quote = this.stripBlockquotePrefix(line.slice(offset), 1);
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
        return (markdown.match(/[^\n]*\n|[^\n]+$/g) ?? []).map(segment => {
            const line = segment.replace(/\r?\n$/, '');
            if (fence) {
                const { offset, matched } = consumeContainers(line, fence.containers);
                if (matched.length === fence.containers.length) {
                    activeContainers = matched;
                    const quoteDepth = fence.quoteDepth;
                    if (this.isFenceClosingLine(line.slice(offset), fence.marker, fence.length)) {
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
                const quote = this.stripBlockquotePrefix(line.slice(offset), 1);
                if (quote.depth) {
                    containers.push({ kind: 'quote' });
                    offset += quote.offset;
                    continue;
                }
                const list = line.slice(offset).match(/^( {0,3}(?:[*+-]|\d{1,9}[.)]))([ \t]+)(?:\[[ xX]\][ \t]+)?/);
                if (!list) {
                    break;
                }
                const indentedCode = this.getVisualIndentWidth(list[2]) >= 5;
                const prefix = indentedCode ? list[1] + list[2][0] : list[1] + list[2];
                containers.push({ kind: 'list', width: this.getVisualIndentWidth(prefix) });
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
            if (/^ {0,3}\$\$[ \t]*$/.test(contentLine)) {
                inDollarMath = true;
                return null;
            }
            const opening = this.parseFenceOpeningLine(contentLine);
            if (!opening) {
                return null;
            }
            const quoteDepth = containers.filter(container => container.kind === 'quote').length;
            fence = { ...opening, containers, quoteDepth };
            return { kind: 'open', offset, quoteDepth };
        });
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
        const fencedLines = this.getFencedCodeLines(markdown);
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
    } {
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g) ?? [];
        const fencedLines = this.getFencedCodeLines(markdown);
        const infoMarker = this.createPlaceholderMarker(markdown, 'CODE_INFO');
        const infoStrings: string[] = [];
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
            return `${segment.slice(0, fenced.offset)}${match[1]}${infoMarker}${infoStrings.length - 1}END${lineEnding}`;
        });
        if (infoStrings.length === 0) {
            return { markdown, restore: (html) => html };
        }
        const escapedMarker = infoMarker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return {
            markdown: output.join(''),
            restore: (html) => html.replace(
                new RegExp(`class="language-${escapedMarker}(\\d+)END"`, 'g'),
                (_match, index: string) => {
                    const info = infoStrings[Number(index)] ?? '';
                    const language = info.split(/\s+/)[0] ?? '';
                    return `class="language-${escapeAttribute(language)}" data-mdw-code-info="${escapeAttribute(info)}"`;
                }
            ),
        };
    }

    private normalizeIgnoredLineWhitespace(markdown: string): string {
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g);
        if (!segments || segments.length === 0) {
            return markdown;
        }

        const output: string[] = [];
        const fencedLines = this.getFencedCodeLines(markdown);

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

    private preserveExtraBlankLines(markdown: string, blanklineMarker: string): string {
        // Keep original content when there is nothing to transform.
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g);
        if (!segments || segments.length === 0) {
            return markdown;
        }

        const output: string[] = [];
        const pendingBlankSegments: string[] = [];
        const fencedLines = this.getFencedCodeLines(markdown);

        const isBlankSegment = (segment: string): boolean => {
            if (!segment.endsWith('\n')) {
                return false;
            }
            const line = segment.slice(0, -1);
            return line.trim() === '';
        };

        const flushPendingBlankSegments = (): void => {
            if (pendingBlankSegments.length === 0) {
                return;
            }

            // Keep the first blank line as-is for normal Markdown block separation.
            output.push(pendingBlankSegments[0]);

            // Convert additional blank lines into explicit blank line markers.
            for (let i = 1; i < pendingBlankSegments.length; i++) {
                output.push(`${blanklineMarker}\n`);
                output.push('\n');
            }

            pendingBlankSegments.length = 0;
        };

        for (const [index, segment] of segments.entries()) {
            if (fencedLines[index]) {
                flushPendingBlankSegments();
                output.push(segment);
                continue;
            }

            if (isBlankSegment(segment)) {
                pendingBlankSegments.push(segment);
                continue;
            }

            flushPendingBlankSegments();
            output.push(segment);
        }

        flushPendingBlankSegments();
        return output.join('');
    }

    private preserveEmptyBlockquoteLines(markdown: string, blockquoteEmptyLineMarker: string): string {
        const segments = markdown.match(/[^\n]*\n|[^\n]+$/g);
        if (!segments || segments.length === 0) {
            return markdown;
        }

        const output: string[] = [];
        const fencedLines = this.getFencedCodeLines(markdown);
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
        const emitEmptyBlockquoteMarker = (quotePrefix: string, lineEnding: string): void => {
            const normalizedLineEnding = lineEnding || '\n';
            output.push(`${quotePrefix}${normalizedLineEnding}`);
            output.push(`${quotePrefix} ${blockquoteEmptyLineMarker}${normalizedLineEnding}`);
            output.push(`${quotePrefix}${normalizedLineEnding}`);
        };

        for (let i = 0; i < segments.length; i++) {
            const segment = segments[i];
            const { line } = getSegmentLineInfo(segment);
            if (fencedLines[i]) {
                output.push(segment);
                continue;
            }

            const parsedQuoteLine = this.parseBlockquoteLine(line);
            if (!parsedQuoteLine ||
                parsedQuoteLine.content.trim() !== '' ||
                (parsedQuoteLine.prefixTrimmed.match(/>/g)?.length ?? 0) > MAX_QUOTE_DEPTH) {
                output.push(segment);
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
                prevParsedLine.quoteDepth === parsedQuoteLine.quoteDepth &&
                prevParsedLine.indentWidth === parsedQuoteLine.indentWidth &&
                prevParsedLine.content.trim() !== ''
            );
            const hasNextContent = !!(
                nextParsedLine &&
                nextParsedLine.quoteDepth === parsedQuoteLine.quoteDepth &&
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
                for (let k = 0; k < emptyLineCount; k++) {
                    emitEmptyBlockquoteMarker(parsedQuoteLine.prefixTrimmed, markerLineEnding);
                }
            }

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
        const fencedLines = this.getFencedCodeLines(markdown);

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

    private parseFenceOpeningLine(line: string): { marker: '`' | '~'; length: number } | null {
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

    private isFenceClosingLine(line: string, marker: '`' | '~', minLength: number): boolean {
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

    private stripTrailingCarriageReturn(line: string): string {
        return line.endsWith('\r') ? line.slice(0, -1) : line;
    }

    private createPlaceholderMarker(content: string, purpose: string): string {
        for (let attempt = 0; attempt < 100; attempt++) {
            const marker = `MDW_${purpose}_${getNonce()}`;
            if (!content.includes(marker)) {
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
