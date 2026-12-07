import { transcriptionHtml } from '../transcription/PanelHtml';
import { TranscriptionController } from '../transcription/Controller';
import { backlinksHtml } from './BacklinksPanelHtml';
import { markdownBacklinkExtensionPattern, scanWorkspaceBacklinks } from './Backlinks';
import * as vscode from 'vscode';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs/promises';
import { MarkdownDocument } from './MarkdownDocument';
import { EditorTextSelection, isEditorTextSelection } from './EditorSelection';
import { MarkdownSelectionMap } from './MarkdownSelection';
import { WorkspaceLinkPicker } from './WorkspaceLinkPicker';
import { hasVisibleToolbarItems, resolveToolbarItems, ToolbarItems } from './ToolbarItems';
import { getNonce } from '../utils/getNonce';
import { getLoadingSpinnerCss } from '../utils/loadingSpinner';
import { decodeImageDataUrl, imageExtension, imageMatchesMimeType, normalizeImageMimeType } from '../utils/importedImages';
import { sanitizeSvgBytes } from '../utils/svgSanitizer';
import {
    assertSafeRemoteImageHost,
    createPinnedRemoteImageLookup,
    defaultResolveRemoteHostAddresses,
    validateRemoteImageUrl,
} from '../utils/remoteImageSecurity';
import {
    encodeMarkdownRelativePath,
    isUnsafeFileUri,
    isUriLexicallyWithinDirectory,
    isUriSecurelyWithinDirectory,
    normalizeExternalLinkHref,
    relativeUriPath,
    relativeUriPathWithinDirectory,
} from '../utils/workspaceLinks';
import { DEFAULT_IMAGES_DIRECTORY, resolveAssetDirectoryUri } from '../utils/assetDirectory';
import { DateFormat, resolveDateFormat } from '../utils/dateFormat';
import { MAX_EDITABLE_FOOTNOTE_DEPTH, decodeFootnoteLabel, deduplicateFootnotes, parseFootnoteDefinition, serializeFootnoteDefinition } from './Footnotes';
import { MarkdownSourceBlock, markdownContentMatches, preserveMarkdownSource } from './MarkdownSource';
import { EmphasisBoundarySerializer } from './Emphasis';
import { protectMarkdownTocs } from './MarkdownToc';
import { CalloutService, isCalloutFormatChange, isCalloutService, isCalloutTypeChange, parseCallout, resolveCalloutService, serializeCallout } from './Callouts';
import { formatTableHeaderComment, readTableHeaderConfigFromNode } from './TableHeaders';
import { exportHtml } from '../export/HtmlExport';
import { exportWord } from '../export/WordExport';
import { exportMarkdownZip } from '../export/MarkdownZipExport';
import { PdfPreviewProvider } from '../export/PdfPreviewProvider';
import { runUnusedImageCleanup, UnusedImageCandidate } from './MarkdownImageCleanup';
import TurndownService from 'turndown';
const { createWindow } = require('@mixmark-io/domino');

function imageReferenceLabel(node: any): string | undefined {
    const label = node.getAttribute('data-mdw-reference-label')?.replace(/\s+/g, ' ');
    // Only serialize a single Markdown label, including escaped brackets.
    return label && /^(?:\\.|[^\\\[\]])+$/.test(label) ? label : undefined;
}

type CustomSlashCommandTemplate = {
    id: string;
    description: string;
    content: string;
};
type UnorderedListMarker = '-' | '*' | '+';
type TrustedDocumentSources = {
    opaque: Set<string>;
    footnotes: Set<string>;
    callouts: Set<string>;
    linkTargets: Set<string>;
};
type MarkdownConversionContext = {
    depth: number;
    calloutDepth?: number;
    trustedBodySource?: string;
    preserveSource?: boolean;
    trustedPlaceholders?: readonly string[];
    sessionTrustedSources?: TrustedDocumentSources;
};
type MarkdownListLineInfo = {
    lineIndex: number;
    sequenceIndex: number;
    blockquotePrefix: string;
    indentWidth: number;
    textKey: string;
    isEmpty: boolean;
};
type LinkOpenTarget = {
    uri: vscode.Uri;
    external: boolean;
} | {
    uri: null;
    message: string;
};

class ImageImportError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ImageImportError';
    }
}

export class MarkdownEditorProvider implements vscode.CustomTextEditorProvider {
    private static readonly viewType = 'manulDown.editor';
    private static readonly builtInSlashCommandIds = new Set(['table', 'quote', 'callout', 'code', 'checkbox', 'frontmatter', 'link', 'toc', 'footnote', 'math', 'inline-math', 'export-html', 'export-pdf', 'export-word', 'export-zip', 'record', 'backlinks', 'settings']);
    private static readonly workspaceLinkRequestIdPattern = /^workspace-link-\d{1,16}-\d{1,10}$/;
    private static readonly workspaceLinkSuggestionRequestIdPattern =
        /^workspace-link-suggest-\d{1,16}-\d{1,10}$/;
    private static readonly workspaceLinkSuggestionCandidateIdPattern = /^candidate-\d{1,2}$/;
    private static readonly workspaceLinkSuggestionSessionMaxAgeMs = 2 * 60 * 1000;
    private static readonly pastedPathLinkRequestIdPattern = /^pasted-path-link-\d{1,16}-\d{1,10}$/;
    private static readonly customSlashTemplateDirectoryName = '.manuldown';
    private static readonly customSlashTemplateExtension = '.md';
    private static readonly maxCustomSlashCommands = 200;
    private static readonly maxCustomSlashTemplateBytes = 128 * 1024;
    private static readonly customSlashCommandCacheTtlMs = 2000;
    private static readonly maxImportedImageBytes = 20 * 1024 * 1024;
    private static readonly maxLocalImageCacheEntries = 64;
    private static readonly maxLocalImageCacheBytes = 32 * 1024 * 1024;
    private static readonly maxRemoteImageCacheEntries = 32;
    private static readonly maxRemoteImageCacheBytes = 16 * 1024 * 1024;
    private static readonly remoteImageCacheTtlMs = 5 * 60 * 1000;
    private static readonly imageInsertionRequestIdPattern = /^image-insert-\d{1,16}-\d{1,10}$/;
    private static readonly remoteImageTimeoutMs = 15_000;
    private static readonly maxInternalHeadingMarkerLength = 1024;
    private static readonly maxInternalListIndent = 1024;
    private static readonly maxSessionTrustedSourcesPerKind = 2000;
    private static readonly defaultTocPanelWidthPx = 150;
    private static readonly minTocPanelWidthPx = 0;
    private static readonly maxTocPanelWidthPx = 480;
    private static readonly defaultTocMaxLevel = 3;
    private static readonly minTocMaxLevel = 1;
    private static readonly maxTocMaxLevel = 6;
    private _turndownService?: TurndownService;
    private get turndownService(): TurndownService {
        if (!this._turndownService) {
            this.initializeTurndownService();
        }
        return this._turndownService!;
    }
    private currentListIndent = '  ';
    private webviewPanels = new Map<string, vscode.WebviewPanel>();
    private initializedPanels = new WeakSet<vscode.WebviewPanel>();
    private readonly sessionTrustedSources = new Map<string, TrustedDocumentSources>();
    private pendingSourceSelections = new Map<string, EditorTextSelection>();
    private localImageCache = new Map<string, { mtime: number; size: number; dataUrl: string; approxBytes: number }>();
    private localImageCacheBytes = 0;
    private remoteImageCache = new Map<string, { expiresAt: number; dataUrl: string; approxBytes: number }>();
    private remoteImageCacheBytes = 0;
    private inFlightRemoteImages = new Map<string, Promise<string | null>>();
    private sourceSelectionOrigins = new Map<string, { text: string; source: EditorTextSelection; rendered: EditorTextSelection }>();
    private editorSwitchHandlers = new Map<string, () => Promise<{ selection: EditorTextSelection | null } | null>>();
    private exportSources = new Map<string, {
        capture: () => Promise<{ source: string; version: number; document?: vscode.TextDocument }>;
        resolveImage: (source: string) => Promise<string | null>;
    }>();
    private editorSwitchInProgress = false;
    private pendingImageSavePaths = new Set<string>();
    private readonly pendingImageCleanupRequests = new Map<string, {
        documentKey: string;
        candidatesById: Map<string, UnusedImageCandidate>;
        resolve: (selection: UnusedImageCandidate[] | undefined) => void;
    }>();
    private nextImageCleanupRequestId = 0;
    private imagePickerOpen = false;
    private lastActivePanel: vscode.WebviewPanel | null = null;
    private markdownCopyFocusedPanel: vscode.WebviewPanel | null = null;
    private customSlashCommandCache: { loadedAt: number; items: CustomSlashCommandTemplate[] } | null = null;
    private tocPanelWidthPx = MarkdownEditorProvider.defaultTocPanelWidthPx;
    private lastCalloutService?: CalloutService;
    private nestedConverter?: MarkdownEditorProvider;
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
    private readonly workspaceLinkPicker = new WorkspaceLinkPicker();
    private pdfPreviewProvider: PdfPreviewProvider | undefined;
    private transcription?: TranscriptionController;
    private pendingRecordingPanel?: string;
    private saveSyncRetrySnapshotTimeoutMs = 3000;
    private saveSyncRetryFallbackDelayMs = 150;
    public explicitlyRequested = false;

    public finishTranscription() { return this.transcription?.finish(); }

    public getTranscriptionController() {
        if (!this.transcription) {
            this.transcription = new TranscriptionController(this.context,
                (doc, payload) => { void this.webviewPanels.get(doc)?.webview.postMessage(payload); },
                async doc => {
                    const panel = this.webviewPanels.get(doc);
                    if (panel) { panel.reveal(panel.viewColumn); }
                    if (panel && this.initializedPanels.has(panel)) {
                        await panel.webview.postMessage({ type: 'showRecording' });
                    } else {
                        this.pendingRecordingPanel = doc;
                        if (!panel) {
                            try { await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.parse(doc), MarkdownEditorProvider.viewType); }
                            catch (error) { this.pendingRecordingPanel = undefined; throw error; }
                        }
                    }
                });
            this.context.subscriptions.push(this.transcription);
        }
        return this.transcription;
    }

    constructor(private readonly context: vscode.ExtensionContext) {}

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
            blankReplacement: (content: string, node: any, options: any) => {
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
                return node.isBlock ? '\n\n' : '';
            }
        });
        const highlightCodeBlockPattern = /highlight-(?:text|source)-([a-z0-9]+)/;
        this.turndownService.addRule('highlightedCodeBlock', {
            filter: (node: any) => {
                const firstChild = node.firstChild;
                return !!(
                    node.nodeName === 'DIV' &&
                    typeof node.className === 'string' &&
                    highlightCodeBlockPattern.test(node.className) &&
                    firstChild &&
                    firstChild.nodeName === 'PRE'
                );
            },
            replacement: (_content: string, node: any, options: any) => {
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
            filter: (node: any) => node.nodeName === 'INPUT' && node.type === 'checkbox' && (
                node.parentNode.nodeName === 'LI' ||
                (node.parentNode.nodeName === 'P' && node.parentNode.parentNode?.nodeName === 'LI' &&
                    node.parentNode.parentNode.firstElementChild === node.parentNode)
            ),
            replacement: (_content: string, node: any) => (node.checked ? '[x]' : '[ ]') + ' '
        });

        this.turndownService.addRule('tableCellCheckbox', {
            filter: (node: any) => node.nodeName === 'INPUT' && node.type === 'checkbox' &&
                typeof node.closest === 'function' && !!node.closest('td, th'),
            replacement: (_content: string, node: any) => (node.checked ? '[x]' : '[ ]')
        });

        // Handle strikethrough tags produced by execCommand and markdown conversions
        this.turndownService.addRule('legacyStrikethrough', {
            filter: ['del', 's', 'strike'],
            replacement: function (content: string) {
                return '~~' + content + '~~';
            }
        });

        // Escape literal text, including actual backslashes. Intraword
        // underscores cannot delimit emphasis and need no extra backslash.
        const originalEscape = (this.turndownService as any).escape;
        (this.turndownService as any).escape = function (text: string) {
            const escaped = originalEscape.call(this, text);
            return provider.escapeHtmlLikeText(escaped
                .replace(/\$/g, '\\$')
                .replace(/~/g, '\\~')
                .replace(/(?<=[\p{L}\p{N}])\\_(?=[\p{L}\p{N}])/gu, '_')
                .replace(/(?<=\s)\\_(?=\s)/gu, '_'));
        };

        // Override nested-list indentation width (updated dynamically on save).
        (this.turndownService as any).options.indent = this.currentListIndent;

        this.turndownService.addRule('lineBreak', {
            filter: 'br',
            replacement: function (_content: string, node: any) {
                if (node && typeof node.closest === 'function' && node.closest('td, th')) {
                    return '<br>';
                }
                const hasEncodedPrefix = !!(
                    node &&
                    typeof node.hasAttribute === 'function' &&
                    node.hasAttribute('data-mdw-break-prefix')
                );
                if (hasEncodedPrefix) {
                    const encodedPrefix = node.getAttribute('data-mdw-break-prefix');
                    if (typeof encodedPrefix === 'string' && /^(?:[0-9a-f]{2})*$/i.test(encodedPrefix)) {
                        return `${Buffer.from(encodedPrefix, 'hex').toString('utf8')}\n`;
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

        this.turndownService.addRule('atxHeading', {
            filter: (node: any) => {
                if (!/^H[1-6]$/.test(node.nodeName)) {
                    return false;
                }
                // Turndown escapes each text node as though it could start a
                // list. An ATX heading's # prefix already prevents that. Protect
                // only these periods before escaping; code and URLs stay intact.
                const marker = this.createPlaceholderNamespace(node.outerHTML, 'HEADING_NUMBER_DOT');
                const protectNumberDots = (parent: any): void => {
                    for (const child of parent.childNodes) {
                        if (child.nodeType === 3) {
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
            replacement: (content: string, node: any) => {
                const prefix = '#'.repeat(Number(node.nodeName.slice(1)));
                const headingContent = content
                    .split(node.mdwHeadingNumberDotMarker)
                    .join('.')
                    .replace(/[ \t]*\r?\n[ \t]*/g, '<br>');
                return `\n\n${prefix} ${headingContent}\n\n`;
            }
        });

        this.turndownService.addRule('setextHeading', {
            filter: function (node: any) {
                return !!(
                    node &&
                    (node.nodeName === 'H1' || node.nodeName === 'H2') &&
                    typeof node.getAttribute === 'function' &&
                    node.getAttribute('data-mdw-heading-style') === 'setext'
                );
            },
            replacement: function (content: string, node: any) {
                const level = node.nodeName === 'H1' ? 1 : 2;
                const marker = level === 1 ? '=' : '-';
                const requestedLength = Number(node.getAttribute('data-mdw-heading-marker-length'));
                const markerLength = Number.isSafeInteger(requestedLength) && requestedLength > 0
                    ? Math.min(
                        requestedLength,
                        MarkdownEditorProvider.maxInternalHeadingMarkerLength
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
            filter: (node: any) => node.nodeName === 'SPAN' &&
                node.hasAttribute('data-mdw-escaped-character') && /^[`*_{}\[\]()#+.!|>~-]$/.test(node.textContent),
            replacement: (_content: string, node: any) => '\\' + node.textContent
        });
        // A formula's text is TeX, not prose: write it without Markdown escapes.
        this.turndownService.addRule('math', {
            filter: (node: any) => node.nodeName === 'SPAN' && node.hasAttribute('data-mdw-math'),
            replacement: (_content: string, node: any) =>
                provider.serializeInlineMath(node.textContent || '', node.getAttribute('data-mdw-math') === 'display')
        });
        this.turndownService.addRule('image', {
            filter: 'img',
            replacement: (_content: string, node: any) => {
                const src = String(node.getAttribute('src') || '');
                const alt = String(node.getAttribute('alt') || '').replace(/([\\[\]])/g, '\\$1');
                const reference = imageReferenceLabel(node);
                if (reference) { return `![${alt}][${reference}]`; }
                const title = String(node.getAttribute('title') || '').replace(/([\\"])/g, '\\$1');
                const destination = src.replace(/[\s<>]/g, character => encodeURIComponent(character))
                    .replace(/([\\()])/g, '\\$1');
                return src ? `![${alt}](${destination}${title ? ` "${title}"` : ''})` : '';
            }
        });
        this.turndownService.addRule('inlineLink', {
            filter: (node: any) => node.nodeName === 'A' && node.hasAttribute('href'),
            replacement: (content: string, node: any) => this.serializeMarkdownLink(content, node)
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
            replacement: (content: string, node: any) => {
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
            replacement: (content: string, node: any) => {
                const cells = Array.from<any>(node.cells || []);
                if (cells.length === 0) {
                    return '';
                }
                const table = node.closest('table');
                const firstRow = table?.rows[0] === node;
                const alignment: Record<string, string> = { left: ':--', center: ':-:', right: '--:' };
                const border = firstRow
                    ? '\n| ' + cells.map(cell => alignment[cell.getAttribute('align')] || '---').join(' | ') + ' |'
                    : '';
                return '\n' + content.trim() + border;
            }
        });
        this.turndownService.addRule('tableCell', {
            filter: ['th', 'td'],
            replacement: function (content: string, node: any) {
                if (['left', 'center', 'right'].includes(node.style.textAlign)) {
                    node.setAttribute('align', node.style.textAlign);
                }
                const index = Array.prototype.indexOf.call(node.parentNode.cells, node);
                const prefix = index === 0 ? '| ' : ' ';
                const cellContent = provider.serializeTableCellForMarkdown(node, content);
                return prefix + cellContent + ' |';
            }
        });

        // Add custom rule for list items to keep nested-list indentation stable.
        this.turndownService.addRule('listItem', {
            filter: 'li',
            replacement: function (content: string, node: any, options: any) {
                // Get direct text content (excluding nested lists)
                let directText = '';
                // An image or checkbox has no text, but an item holding one is not empty.
                let hasDirectImage = false;
                let hasDirectCheckbox = false;
                for (let child of node.childNodes) {
                    if (child.nodeType === 3) { // TEXT_NODE
                        directText += child.textContent;
                    } else if (child.nodeType === 1) { // ELEMENT_NODE
                        const tagName = child.tagName;
                        if (tagName !== 'UL' && tagName !== 'OL') {
                            directText += child.textContent;
                            if (tagName === 'IMG' || child.querySelector('img')) {
                                hasDirectImage = true;
                            }
                            if ((tagName === 'INPUT' && child.type === 'checkbox') ||
                                (tagName === 'P' && child === node.firstElementChild &&
                                    child.firstElementChild?.tagName === 'INPUT' &&
                                    child.firstElementChild.type === 'checkbox')) {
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
                const getSourceIndent = (element: any): number | null => {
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
                        parsed <= MarkdownEditorProvider.maxInternalListIndent
                        ? parsed
                        : null;
                };
                const findSourceIndentInListItem = (element: any): number | null => {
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
                        return provider.getVisualIndentWidth(indentMatch ? indentMatch[1] : '');
                    }
                    return 0;
                };
                const inferSourceIndentFromAncestors = (element: any): number | null => {
                    if (!element) {
                        return null;
                    }

                    const indentUnit = Math.max(1, provider.getVisualIndentWidth(provider.currentListIndent));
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
                    const parentSourceIndent = getSourceIndent(node) ?? inferSourceIndentFromAncestors(node);
                    if (parentSourceIndent === null) {
                        return provider.currentListIndent;
                    }

                    const nestedLists = Array.prototype.slice.call(node.children || []).filter((child: any) => {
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
                    return provider.currentListIndent;
                };

                // Check if this list item contains a checkbox (task list item)
                const hasCheckbox = !!node.querySelector('input[type="checkbox"]');

                // Check if this is a completely empty list item (no nested lists, just &nbsp; or empty)
                // Checkbox items are not considered "completely empty" even if they have no text
                const isCompletelyEmpty = !hasCheckbox && !hasNestedList && !hasDirectImage && (directText.trim() === '' || directText.trim() === '\u00A0');
                const isNestedListItem = node.parentNode && node.parentNode.parentNode && node.parentNode.parentNode.nodeName === 'LI';

                if (isIndependentIndentWrapper) {
                    content = content
                        .replace(/^\n+/, '')
                        .replace(/\n+$/, '\n')
                        .replace(/^(?=.)/gm, provider.currentListIndent);

                    return content + (node.nextSibling && !/\n$/.test(content) ? '\n' : '');
                } else if (isPreservedEmptyWithNestedList || isEmptyWithNestedList) {
                    // Preserved empty list item with nested list: <li>&nbsp;<ul><li>c</li></ul></li>
                    // This is intentionally created by the user (e.g., after backspace)
                    // Use a special marker that will be replaced with &nbsp; later
                    content = content
                        .replace(/^\n+/, '') // remove leading newlines
                        .replace(/\n+$/, '\n'); // replace trailing newlines with just a single one

                    const contentLines = content.split('\n');
                    while (
                        contentLines.length > 0 &&
                        contentLines[0].replace(/&nbsp;/gi, '').replace(/\u00A0/g, '').trim() === ''
                    ) {
                        contentLines.shift();
                    }
                    content = contentLines.join('\n');
                    content = content.replace(/^(?=.)/gm, getNestedContentIndent(content)); // indent nested content

                    const prefix = provider.getListItemPrefix(node, options.bulletListMarker);

                    // Return marker with special placeholder, then the nested content
                    if (!provider.currentEmptyListItemMarker) {
                        throw new Error('Empty list item marker is not initialized');
                    }
                    return prefix + provider.currentEmptyListItemMarker + '\n' + content + (node.nextSibling && !/\n$/.test(content) ? '\n' : '');
                } else if (isCompletelyEmpty) {
                    // Completely empty list item - use &nbsp; for nested items to avoid heading parse
                    content = isNestedListItem ? '&nbsp;' : '';
                }

                const prefix = provider.getListItemPrefix(node, options.bulletListMarker);
                const parent = node.parentNode;

                if (!isCompletelyEmpty) {
                    // Normal list item processing
                    // Continuation lines (nested lists, further paragraphs) must reach
                    // the item's content column, which is wider than the indent unit
                    // for ordered markers such as "1. " or "10. ".
                    const firstContent = Array.from<any>(node.childNodes).find(child =>
                        child.nodeType === 3 ? child.textContent.trim() !== '' :
                            child.nodeType === 1 && child.nodeName !== 'INPUT');
                    // A fence on the marker line has no extra indentation of
                    // its own. Indent its body by exactly the marker's width,
                    // otherwise the extra columns become literal code spaces.
                    const continuationIndent = firstContent?.nodeName === 'PRE'
                        ? ' '.repeat(prefix.length)
                        : provider.getVisualIndentWidth(provider.currentListIndent) >= prefix.length
                        ? provider.currentListIndent
                        : ' '.repeat(prefix.length);
                    content = content
                        .replace(/^\n+/, '') // remove leading newlines
                        .replace(/\n+$/, '\n') // replace trailing newlines with just a single one
                        // Indent only non-empty lines. An indentation-only line after
                        // a paragraph would be read back as an extra blank line.
                        .replace(/\n(?=[^\n])/g, `\n${continuationIndent}`);
                }

                const loose = Array.prototype.some.call(parent.children, (item: any) =>
                    Array.prototype.some.call(item.children, (child: any) => child.nodeName === 'P'));
                return prefix + content + (node.nextSibling ? (loose ? '\n\n' : /\n$/.test(content) ? '' : '\n') : '');
            }
        });

        // Add custom rule for inline code
        this.turndownService.addRule('inlineCode', {
            filter: function (node: any) {
                return (
                    node.nodeName === 'CODE' &&
                    (!node.parentNode || node.parentNode.nodeName !== 'PRE')
                );
            },
            replacement: function (_content: string, node: any) {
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
            filter: function (node: any, options: any) {
                return (
                    options.codeBlockStyle === 'fenced' &&
                    node.nodeName === 'PRE' &&
                    typeof node.querySelector === 'function' &&
                    !!node.querySelector('code')
                );
            },
            replacement: function (content: string, node: any, options: any) {
                const codeNode = node.querySelector('code');
                const className = codeNode.getAttribute('class') || '';
                const matches = className.match(/(?:^|\s)language-([^\s]+)/);
                const language = matches ? matches[1] : '';

                // contenteditable may encode visual newlines as BR/DIV/P. Reading
                // textContent directly would concatenate those lines.
                const serializeCodeNode = (currentNode: any): string => {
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
                const fence = storedInfo.includes('`')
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
        // swallow the rest of the line into the formula.
        if (!display && /(?:^|[^\\])(?:\\\\)*\\$/.test(body)) {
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
            `^(.*?)(\`{3,}|~{3,})${this.escapeRegExp(info)}\\n(?:([\\s\\S]*?)\\n)?([ \\t>]*)\\2[ \\t]*$`,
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

    private serializeTableCellForMarkdown(node: any, convertedContent: string): string {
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

    public async resolveCustomTextEditor(
        document: vscode.TextDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken
    ): Promise<void> {
        const wasExplicit = this.explicitlyRequested;
        this.explicitlyRequested = false;

        // Setup webview options
        webviewPanel.webview.options = {
            enableScripts: true,
            localResourceRoots: this.getWebviewLocalResourceRoots(),
        };

        this.keepEditorTabOpenOnExplorerClick(wasExplicit);

        const documentKey = document.uri.toString();
        this.webviewPanels.set(documentKey, webviewPanel);
        if (webviewPanel.active) {
            this.lastActivePanel = webviewPanel;
        }

        // Create document manager
        const markdownDocument = new MarkdownDocument(document, webviewPanel.webview);
        let documentRenderErrorShown = false;
        const renderDocumentHtml = (): string | null => {
            try {
                const html = markdownDocument.toHtml();
                this.rememberTrustedSourcesFromHtml(documentKey, html, document.getText());
                documentRenderErrorShown = false;
                return html;
            } catch (error) {
                console.error('[markdown render] Failed to render document:', error);
                if (!documentRenderErrorShown) {
                    documentRenderErrorShown = true;
                    void vscode.window.showErrorMessage(
                        'ManulDown could not render this Markdown document. The document was not changed.'
                    );
                }
                return null;
            }
        };

        // Track document text, not just change-event timing. VS Code can emit
        // onDidChangeTextDocument when only the dirty state changes, and an edit
        // event may arrive after applyEdit resolves. Timing alone therefore
        // misclassifies normal ManulDown edits as external changes.
        let lastObservedDocumentText = document.getText();
        let lastAppliedWebviewText: string | null = lastObservedDocumentText;
        const activeWebviewUpdateTexts = new Set<string>();
        let pendingWebviewUpdate: { html: string; revision: number } | null = null;
        let webviewUpdateFlushPromise: Promise<boolean> | null = null;
        let externalChangeSequence = 0;
        let unresolvedExternalChangeId = 0;
        let externalConflictPromptActive = false;
        type WebviewSyncSnapshot = { content: string; revision: number; selection?: EditorTextSelection | null };
        type PendingSyncSnapshotRequest = {
            resolve: (snapshot: WebviewSyncSnapshot | null) => void;
            timeout: NodeJS.Timeout;
        };
        type ExpectedWillSaveUpdate = {
            revision: number;
            expectedDocumentVersion: number;
            timeout: NodeJS.Timeout;
        };
        const pendingSyncSnapshotRequests = new Map<string, PendingSyncSnapshotRequest>();
        const expectedWillSaveUpdates = new Map<string, ExpectedWillSaveUpdate>();
        let syncSnapshotRequestSequence = 0;
        let editorDisposed = false;
        const isCurrentEditor = (): boolean =>
            !editorDisposed &&
            !document.isClosed &&
            this.webviewPanels.get(documentKey) === webviewPanel;
        let activeWorkspaceLinkRequest: {
            requestId: string;
            cancellation: vscode.CancellationTokenSource;
        } | null = null;
        type WorkspaceLinkSuggestionRequest = { requestId: string; query: string };
        let activeWorkspaceLinkSuggestionRequest: {
            requestId: string;
            cancellation: vscode.CancellationTokenSource;
        } | null = null;
        let queuedWorkspaceLinkSuggestionRequest: WorkspaceLinkSuggestionRequest | null = null;
        let workspaceLinkSuggestionSession: {
            requestId: string;
            createdAt: number;
            candidates: Map<string, vscode.Uri>;
        } | null = null;
        let activePastedPathLinkRequestId: string | null = null;
        let terminalActionQueue: Promise<void> = Promise.resolve();
        let saveSyncWarningShown = false;
        let synchronizedProgrammaticSaveInProgress = false;
        let webviewLoadFailed = false;
        let activeWillSaveCount = 0;
        let willSaveIdleResolvers: Array<() => void> = [];
        const waitForActiveWillSaveToFinish = (): Promise<void> =>
            activeWillSaveCount === 0
                ? Promise.resolve()
                : new Promise<void>((resolve) => {
                    willSaveIdleResolvers.push(resolve);
                });
        const notifyWillSaveIdle = (): void => {
            if (activeWillSaveCount === 0 && willSaveIdleResolvers.length > 0) {
                const resolvers = willSaveIdleResolvers;
                willSaveIdleResolvers = [];
                for (const resolve of resolvers) {
                    resolve();
                }
            }
        };
        let lastSavedDocumentText: string | null = null;
        type PendingSaveSyncRetry = {
            detail: string;
            manual: boolean;
            fallbackTimer: NodeJS.Timeout | null;
        };
        let pendingSaveSyncRetry: PendingSaveSyncRetry | null = null;
        // The Webview bumps its revision for every edit. Once a revision is in
        // the TextDocument (or the Webview has loaded the document), content of
        // that revision or older has nothing left to write. Converting it again
        // would only rewrite the file through the lossy HTML round trip.
        let lastAppliedWebviewRevision = 0;
        let lastFailedApplyRevision = 0;
        let applyFailureReported = false;
        const markWebviewRevisionApplied = (revision: number): void => {
            lastAppliedWebviewRevision = Math.max(lastAppliedWebviewRevision, revision);
            if (lastAppliedWebviewRevision >= lastFailedApplyRevision) {
                applyFailureReported = false;
            }
        };

        const normalizeWebviewRevision = (value: unknown): number =>
            typeof value === 'number' && Number.isFinite(value)
                ? Math.max(0, Math.floor(value))
                : 0;

        const settleSyncSnapshotRequest = (
            requestId: string,
            snapshot: WebviewSyncSnapshot | null
        ): void => {
            const pendingRequest = pendingSyncSnapshotRequests.get(requestId);
            if (!pendingRequest) {
                return;
            }
            pendingSyncSnapshotRequests.delete(requestId);
            clearTimeout(pendingRequest.timeout);
            pendingRequest.resolve(snapshot);
        };

        const requestWebviewSyncSnapshot = (
            reason: string,
            timeoutMs = 2000
        ): Promise<WebviewSyncSnapshot | null> => {
            if (
                editorDisposed ||
                this.webviewPanels.get(documentKey) !== webviewPanel
            ) {
                return Promise.resolve(null);
            }

            const requestId = `host-sync-${Date.now()}-${++syncSnapshotRequestSequence}`;
            return new Promise((resolve) => {
                const timeout = setTimeout(() => {
                    settleSyncSnapshotRequest(requestId, null);
                }, Math.max(1, Math.floor(timeoutMs)));
                pendingSyncSnapshotRequests.set(requestId, { resolve, timeout });

                void webviewPanel.webview.postMessage({
                    type: 'prepareSyncSnapshot',
                    requestId,
                    reason,
                }).then(
                    (delivered) => {
                        if (!delivered) {
                            settleSyncSnapshotRequest(requestId, null);
                        }
                    },
                    () => settleSyncSnapshotRequest(requestId, null)
                );
            });
        };

        const registerExpectedWillSaveUpdate = (
            markdown: string,
            revision: number,
            expectedDocumentVersion: number
        ): void => {
            const previous = expectedWillSaveUpdates.get(markdown);
            if (previous) {
                clearTimeout(previous.timeout);
            }
            const timeout = setTimeout(() => {
                const current = expectedWillSaveUpdates.get(markdown);
                if (current?.timeout === timeout) {
                    expectedWillSaveUpdates.delete(markdown);
                }
            }, 10_000);
            expectedWillSaveUpdates.set(markdown, {
                revision,
                expectedDocumentVersion,
                timeout,
            });
        };

        const clearExpectedWillSaveUpdates = (): void => {
            for (const expectedUpdate of expectedWillSaveUpdates.values()) {
                clearTimeout(expectedUpdate.timeout);
            }
            expectedWillSaveUpdates.clear();
        };

        const takeMatchingExpectedWillSaveUpdate = (
            text: string,
            documentVersion: number
        ): ExpectedWillSaveUpdate | null => {
            const exactMatch = expectedWillSaveUpdates.get(text);
            if (exactMatch && documentVersion >= exactMatch.expectedDocumentVersion) {
                clearExpectedWillSaveUpdates();
                return exactMatch;
            }
            const normalizedText = this.normalizeSaveWhitespace(text);
            let bestMatch: ExpectedWillSaveUpdate | null = null;
            for (const [expectedMarkdown, expectedUpdate] of expectedWillSaveUpdates.entries()) {
                if (
                    documentVersion >= expectedUpdate.expectedDocumentVersion &&
                    this.normalizeSaveWhitespace(expectedMarkdown) === normalizedText &&
                    (!bestMatch || expectedUpdate.revision >= bestMatch.revision)
                ) {
                    bestMatch = expectedUpdate;
                }
            }
            if (bestMatch) {
                clearExpectedWillSaveUpdates();
            }
            return bestMatch;
        };

        const cancelPendingSaveSyncRetry = (): void => {
            if (!pendingSaveSyncRetry) {
                return;
            }
            if (pendingSaveSyncRetry.fallbackTimer) {
                clearTimeout(pendingSaveSyncRetry.fallbackTimer);
            }
            pendingSaveSyncRetry = null;
        };

        const postWorkspaceLinkCancellation = (requestId: string): void => {
            void webviewPanel.webview.postMessage({
                type: 'workspaceLinkCancelled',
                requestId,
            });
        };

        const postWorkspaceLinkSuggestions = (
            requestId: string,
            query: string,
            items: Array<{ candidateId: string; label: string; path: string }>
        ): void => {
            void webviewPanel.webview.postMessage({
                type: 'workspaceLinkSuggestions',
                requestId,
                query,
                items,
            });
        };

        const clearWorkspaceLinkSuggestionState = (): void => {
            queuedWorkspaceLinkSuggestionRequest = null;
            workspaceLinkSuggestionSession = null;
            if (activeWorkspaceLinkSuggestionRequest) {
                activeWorkspaceLinkSuggestionRequest.cancellation.cancel();
            }
        };

        const runWorkspaceLinkSuggestionRequest = async (
            request: WorkspaceLinkSuggestionRequest
        ): Promise<void> => {
            if (
                editorDisposed ||
                this.webviewPanels.get(documentKey) !== webviewPanel ||
                !webviewPanel.active ||
                activeWorkspaceLinkRequest !== null
            ) {
                postWorkspaceLinkSuggestions(request.requestId, request.query, []);
                return;
            }
            const cancellation = new vscode.CancellationTokenSource();
            activeWorkspaceLinkSuggestionRequest = {
                requestId: request.requestId,
                cancellation,
            };
            try {
                const suggestions = await this.workspaceLinkPicker.searchWorkspaceFiles(
                    document,
                    request.query,
                    cancellation.token
                );
                if (
                    cancellation.token.isCancellationRequested ||
                    editorDisposed ||
                    this.webviewPanels.get(documentKey) !== webviewPanel ||
                    !webviewPanel.active ||
                    activeWorkspaceLinkSuggestionRequest?.requestId !== request.requestId
                ) {
                    return;
                }
                const candidates = new Map<string, vscode.Uri>();
                const items = suggestions.slice(0, 20).map((suggestion, index) => {
                    const candidateId = `candidate-${index + 1}`;
                    candidates.set(candidateId, suggestion.uri);
                    return {
                        candidateId,
                        label: suggestion.label,
                        path: suggestion.path,
                    };
                });
                workspaceLinkSuggestionSession = {
                    requestId: request.requestId,
                    createdAt: Date.now(),
                    candidates,
                };
                postWorkspaceLinkSuggestions(request.requestId, request.query, items);
            } catch (error) {
                if (!cancellation.token.isCancellationRequested) {
                    console.error('[link suggestions] Failed to search workspace files:', error);
                    if (
                        !editorDisposed &&
                        this.webviewPanels.get(documentKey) === webviewPanel &&
                        webviewPanel.active &&
                        activeWorkspaceLinkSuggestionRequest?.requestId === request.requestId
                    ) {
                        postWorkspaceLinkSuggestions(request.requestId, request.query, []);
                    }
                }
            } finally {
                if (activeWorkspaceLinkSuggestionRequest?.requestId === request.requestId) {
                    activeWorkspaceLinkSuggestionRequest = null;
                }
                cancellation.dispose();
                const queuedRequest = queuedWorkspaceLinkSuggestionRequest;
                queuedWorkspaceLinkSuggestionRequest = null;
                if (
                    queuedRequest &&
                    !editorDisposed &&
                    this.webviewPanels.get(documentKey) === webviewPanel &&
                    webviewPanel.active
                ) {
                    void runWorkspaceLinkSuggestionRequest(queuedRequest);
                }
            }
        };

        const enqueueWorkspaceLinkSuggestionRequest = (
            request: WorkspaceLinkSuggestionRequest
        ): void => {
            workspaceLinkSuggestionSession = null;
            if (activeWorkspaceLinkSuggestionRequest) {
                queuedWorkspaceLinkSuggestionRequest = request;
                activeWorkspaceLinkSuggestionRequest.cancellation.cancel();
                return;
            }
            void runWorkspaceLinkSuggestionRequest(request);
        };

        let flushPendingBacklinksOnVisible: (() => void) | null = null;

        webviewPanel.onDidChangeViewState((event) => {
            if (event.webviewPanel.visible) {
                flushPendingBacklinksOnVisible?.();
            }
            if (event.webviewPanel.active) {
                this.lastActivePanel = webviewPanel;
                void webviewPanel.webview.postMessage({ type: 'requestMarkdownCopyFocus' });
                return;
            }
            this.updateMarkdownCopyFocus(webviewPanel, false);
            const activeRequest = activeWorkspaceLinkRequest;
            if (activeRequest) {
                // Keep the slot occupied until the cancelled operation unwinds.
                // Otherwise a compromised Webview could stack slow remote
                // filesystem validation by alternating request and cancel.
                activeRequest.cancellation.cancel();
                postWorkspaceLinkCancellation(activeRequest.requestId);
            }
            clearWorkspaceLinkSuggestionState();
        });

        const postPastedPathLinkRejection = (requestId: string): void => {
            void webviewPanel.webview.postMessage({
                type: 'pastedPathLinkRejected',
                requestId,
            });
        };

        const enqueueTerminalAction = async (action: () => Promise<void>): Promise<void> => {
            const queuedAction = terminalActionQueue.then(action, action);
            terminalActionQueue = queuedAction.then(
                () => undefined,
                () => undefined
            );
            await queuedAction;
        };

        const reportSaveSyncFailure = (
            detail: string,
            options: { manual?: boolean; retryDelayMs?: number } = {}
        ): void => {
            if (
                editorDisposed ||
                this.webviewPanels.get(documentKey) !== webviewPanel
            ) {
                return;
            }
            // The Webview resends its edit after the delay, which puts it back
            // into the TextDocument (and marks it dirty) once this save is done.
            void webviewPanel.webview.postMessage({
                type: 'retryPendingUpdate',
                delayMs: options.retryDelayMs,
            });
            // Tell the user about every save they asked for; auto-save failures
            // are reported once until a save succeeds again.
            if (saveSyncWarningShown && !options.manual) {
                return;
            }
            saveSyncWarningShown = true;
            void vscode.window.showErrorMessage(
                `ManulDown could not synchronize the latest edit before saving (${detail}). Keep the editor open and save again.`
            );
        };

        // A conversion failure leaves the edit only in the Webview: the
        // TextDocument is unchanged, so it is not marked dirty and closing the
        // editor would not prompt. Keep the Webview's warning visible until a
        // later update converts, and show the notification once per streak.
        let conversionFailureReported = false;
        const reportConversionFailure = (revision: number): void => {
            if (
                editorDisposed ||
                this.webviewPanels.get(documentKey) !== webviewPanel
            ) {
                return;
            }
            void webviewPanel.webview.postMessage({ type: 'updateFailed', revision });
            if (conversionFailureReported) {
                return;
            }
            conversionFailureReported = true;
            void vscode.window.showErrorMessage(
                'ManulDown could not convert the latest edit to Markdown, so the file has not been updated. Keep this editor open and undo or change the last edit.'
            );
        };

        const reportApplyFailure = (revision: number): void => {
            if (!isCurrentEditor()) {
                return;
            }
            lastFailedApplyRevision = Math.max(lastFailedApplyRevision, revision);
            void webviewPanel.webview.postMessage({ type: 'updateFailed', revision, reason: 'apply' });
            void webviewPanel.webview.postMessage({ type: 'retryPendingUpdate' });
            if (applyFailureReported) {
                return;
            }
            applyFailureReported = true;
            void vscode.window.showErrorMessage(
                'ManulDown could not apply the latest edit to the Markdown document. The edit is still in this editor. Keep it open and try saving again.'
            );
        };

        const postExternalDocumentUpdate = (force = false): void => {
            if (unresolvedExternalChangeId === 0) {
                return;
            }
            const content = renderDocumentHtml();
            if (content === null) {
                return;
            }
            webviewLoadFailed = false;
            void webviewPanel.webview.postMessage({
                type: force ? 'refresh' : 'update',
                content,
                external: true,
                force,
                changeId: unresolvedExternalChangeId,
            });
        };

        const promptForExternalEditResolution = async (changeId: number): Promise<void> => {
            if (
                externalConflictPromptActive ||
                changeId <= 0 ||
                changeId !== unresolvedExternalChangeId
            ) {
                return;
            }

            externalConflictPromptActive = true;
            const reloadAction = 'Reload External Changes';
            const keepAction = 'Keep ManulDown Changes';
            try {
                const selection = await vscode.window.showWarningMessage(
                    'This Markdown file changed outside ManulDown while the editor had unsaved changes.',
                    { modal: true },
                    reloadAction,
                    keepAction
                );

                if (changeId !== unresolvedExternalChangeId) {
                    void webviewPanel.webview.postMessage({ type: 'retryPendingUpdate' });
                    return;
                }
                if (selection === reloadAction) {
                    pendingWebviewUpdate = null;
                    postExternalDocumentUpdate(true);
                    return;
                }
                if (selection === keepAction) {
                    unresolvedExternalChangeId = 0;
                    void webviewPanel.webview.postMessage({ type: 'requestSync' });
                    return;
                }

                // Dismissing the modal is not a resolution. Keep the local
                // revision pending and ask the Webview to retry after a pause,
                // so closing the dialog cannot silently turn into data loss.
                void webviewPanel.webview.postMessage({ type: 'retryPendingUpdate' });
            } finally {
                externalConflictPromptActive = false;
            }
        };

        const queueWebviewUpdate = (html: string, revision: number): void => {
            // A save/close request can wait behind an earlier terminal action.
            // Its old snapshot must not replace a newer ordinary update.
            if (!pendingWebviewUpdate || revision >= pendingWebviewUpdate.revision) {
                pendingWebviewUpdate = { html, revision };
            }
        };

        const hasNewerPendingUpdate = (revision: number): boolean =>
            pendingWebviewUpdate !== null && pendingWebviewUpdate.revision > revision;

        const flushPendingWebviewUpdate = (): Promise<boolean> => {
            if (webviewUpdateFlushPromise) {
                return webviewUpdateFlushPromise;
            }

            let operationSucceeded = true;
            const operation = (async (): Promise<boolean> => {
                let currentUpdateRevision = 0;
                try {
                    while (
                        pendingWebviewUpdate !== null &&
                        unresolvedExternalChangeId === 0 &&
                        activeWillSaveCount === 0 &&
                        isCurrentEditor()
                    ) {
                        const updateToApply = pendingWebviewUpdate;
                        currentUpdateRevision = updateToApply.revision;
                        pendingWebviewUpdate = null;
                        if (updateToApply.revision <= lastAppliedWebviewRevision) {
                            // Already written, or older than what was written:
                            // applying it would only rewrite or revert the file.
                            void webviewPanel.webview.postMessage({
                                type: 'updateApplied',
                                revision: updateToApply.revision,
                            });
                            continue;
                        }
                        let markdown: string;
                        try {
                            markdown = this.normalizeLineEndingsForDocument(
                                this.htmlToMarkdown(updateToApply.html, document),
                                document
                            );
                        } catch (error) {
                            // The same HTML would fail again, so do not retry it.
                            // The Webview keeps the revision unacknowledged and
                            // resends its content with the next edit or flush.
                            console.error('[webview update] Failed to convert the editor update:', error);
                            reportConversionFailure(updateToApply.revision);
                            operationSucceeded = false;
                            continue;
                        }
                        const originalDocumentText = document.getText();
                        const originalDocumentVersion = document.version;
                        activeWebviewUpdateTexts.add(markdown);
                        let applied = false;
                        let applyError: unknown;
                        let attempts = 0;
                        try {
                            // A save or another VS Code transaction can reject an
                            // otherwise valid edit. Retry briefly while the source
                            // text is unchanged, yielding to newer Webview snapshots.
                            while (
                                attempts < 3 &&
                                activeWillSaveCount === 0 &&
                                isCurrentEditor() &&
                                unresolvedExternalChangeId === 0 &&
                                updateToApply.revision > lastAppliedWebviewRevision &&
                                !hasNewerPendingUpdate(updateToApply.revision) &&
                                document.getText() === originalDocumentText
                            ) {
                                attempts++;
                                try {
                                    applied = await this.updateTextDocument(document, markdown);
                                } catch (error) {
                                    applyError = error;
                                }
                                // A will-save edit may have written this exact
                                // snapshot while applyEdit was in flight.
                                if (document.getText() === markdown) {
                                    applied = true;
                                }
                                if (
                                    applied ||
                                    activeWillSaveCount > 0 ||
                                    !isCurrentEditor() ||
                                    unresolvedExternalChangeId !== 0 ||
                                    hasNewerPendingUpdate(updateToApply.revision) ||
                                    document.getText() !== originalDocumentText
                                ) {
                                    break;
                                }
                                if (attempts < 3) {
                                    await new Promise<void>(resolve => setTimeout(resolve, attempts * 50));
                                }
                            }
                        } finally {
                            activeWebviewUpdateTexts.delete(markdown);
                        }
                        if (!isCurrentEditor()) {
                            return false;
                        }
                        if (updateToApply.revision <= lastAppliedWebviewRevision) {
                            continue;
                        }
                        const currentDocumentText = document.getText();
                        const appliedTextIsCurrent = currentDocumentText === markdown;
                        if (appliedTextIsCurrent) {
                            lastObservedDocumentText = markdown;
                            lastAppliedWebviewText = markdown;
                            markWebviewRevisionApplied(updateToApply.revision);
                            conversionFailureReported = false;
                            void webviewPanel.webview.postMessage({
                                type: 'updateApplied',
                                revision: updateToApply.revision,
                            });
                        } else if (applied || currentDocumentText !== originalDocumentText) {
                            // Also detect external changes whose notification has
                            // not arrived yet. Retrying a full replacement here
                            // would overwrite the other writer's text.
                            if (unresolvedExternalChangeId === 0) {
                                lastObservedDocumentText = currentDocumentText;
                                lastAppliedWebviewText = null;
                                unresolvedExternalChangeId = ++externalChangeSequence;
                                postExternalDocumentUpdate();
                            }
                            operationSucceeded = false;
                        } else if (unresolvedExternalChangeId !== 0) {
                            operationSucceeded = false;
                        } else if (activeWillSaveCount > 0) {
                            // An active will-save transaction owns syncing the latest
                            // edit; keep the revision unacknowledged without alarming
                            // the user over a save-induced WorkspaceEdit rejection.
                            operationSucceeded = false;
                        } else if (!hasNewerPendingUpdate(updateToApply.revision)) {
                            operationSucceeded = false;
                            console.error('[webview update] VS Code could not apply the editor update:', {
                                uri: document.uri.toString(),
                                revision: updateToApply.revision,
                                attempts,
                                originalDocumentVersion,
                                currentDocumentVersion: document.version,
                                error: applyError,
                            });
                            reportApplyFailure(updateToApply.revision);
                        }
                    }
                    return operationSucceeded &&
                        isCurrentEditor() &&
                        pendingWebviewUpdate === null &&
                        unresolvedExternalChangeId === 0;
                } catch (error) {
                    console.error('[webview update] Failed to apply editor update:', error);
                    reportApplyFailure(currentUpdateRevision);
                    return false;
                }
            })();

            webviewUpdateFlushPromise = operation;
            const finishOperation = (): void => {
                if (webviewUpdateFlushPromise !== operation) {
                    return;
                }
                webviewUpdateFlushPromise = null;
                // A message can arrive after the drain loop decides it is empty
                // but before this cleanup microtask runs. Start a fresh drain so
                // that update cannot remain stranded.
                if (
                    pendingWebviewUpdate !== null &&
                    unresolvedExternalChangeId === 0 &&
                    activeWillSaveCount === 0 &&
                    isCurrentEditor()
                ) {
                    void flushPendingWebviewUpdate();
                }
            };
            void operation.then(finishOperation, finishOperation);
            return operation;
        };

        const flushAllPendingWebviewUpdates = async (): Promise<boolean> => {
            while (pendingWebviewUpdate !== null && unresolvedExternalChangeId === 0 && isCurrentEditor()) {
                if (activeWillSaveCount > 0) {
                    await waitForActiveWillSaveToFinish();
                    continue;
                }
                const succeeded = await flushPendingWebviewUpdate();
                if (!succeeded && pendingWebviewUpdate === null) {
                    return false;
                }
                if (!succeeded && activeWillSaveCount > 0) {
                    await waitForActiveWillSaveToFinish();
                    continue;
                }
                // flushPendingWebviewUpdate may have returned an operation that was
                // already resolving when a newer snapshot arrived. Its cleanup runs
                // in a microtask; yield once before starting the next drain.
                await Promise.resolve();
            }
            return isCurrentEditor() && pendingWebviewUpdate === null && unresolvedExternalChangeId === 0;
        };

        const runDeferredSaveSyncRetry = (detail: string, manual: boolean): void => {
            void enqueueTerminalAction(async () => {
                if (!isCurrentEditor() || webviewLoadFailed) {
                    return;
                }
                if (unresolvedExternalChangeId !== 0) {
                    postExternalDocumentUpdate();
                    reportSaveSyncFailure('an external edit conflict is unresolved', { manual });
                    return;
                }

                const snapshot = await requestWebviewSyncSnapshot(
                    'saveRetry',
                    this.saveSyncRetrySnapshotTimeoutMs
                );
                if (!isCurrentEditor() || webviewLoadFailed) {
                    return;
                }
                if (unresolvedExternalChangeId !== 0) {
                    postExternalDocumentUpdate();
                    reportSaveSyncFailure('an external edit conflict is unresolved', { manual });
                    return;
                }
                if (!snapshot) {
                    reportSaveSyncFailure(detail, { manual, retryDelayMs: 300 });
                    return;
                }

                let documentUpdatedByFlush = false;
                if (snapshot.revision > lastAppliedWebviewRevision) {
                    const documentTextBeforeFlush = document.getText();
                    const previousApplyFailureReported = applyFailureReported;
                    queueWebviewUpdate(snapshot.content, snapshot.revision);
                    const flushed = await flushAllPendingWebviewUpdates();
                    if (!isCurrentEditor() || webviewLoadFailed) {
                        return;
                    }
                    if (!flushed) {
                        if (unresolvedExternalChangeId !== 0) {
                            postExternalDocumentUpdate();
                            reportSaveSyncFailure('an external edit conflict is unresolved', { manual });
                        } else if (
                            !conversionFailureReported &&
                            !(applyFailureReported && !previousApplyFailureReported)
                        ) {
                            reportSaveSyncFailure(detail, { manual, retryDelayMs: 300 });
                        }
                        return;
                    }
                    documentUpdatedByFlush = document.getText() !== documentTextBeforeFlush;
                }

                const needsDiskSave =
                    documentUpdatedByFlush ||
                    document.isDirty === true ||
                    (lastSavedDocumentText !== null && document.getText() !== lastSavedDocumentText);
                if (!needsDiskSave) {
                    saveSyncWarningShown = false;
                    return;
                }

                if (document.isUntitled) {
                    reportSaveSyncFailure(detail, { manual, retryDelayMs: 300 });
                    return;
                }

                synchronizedProgrammaticSaveInProgress = true;
                let saved = false;
                try {
                    saved = await document.save();
                } finally {
                    synchronizedProgrammaticSaveInProgress = false;
                }
                if (saved) {
                    saveSyncWarningShown = false;
                } else if (isCurrentEditor()) {
                    reportSaveSyncFailure(detail, { manual, retryDelayMs: 300 });
                }
            });
        };

        const scheduleDeferredSaveSyncRetry = (
            detail: string,
            options: { manual?: boolean; immediate?: boolean } = {}
        ): void => {
            if (!isCurrentEditor() || webviewLoadFailed) {
                return;
            }
            const manual = options.manual === true;
            if (options.immediate) {
                const mergedManual = manual || pendingSaveSyncRetry?.manual === true;
                cancelPendingSaveSyncRetry();
                setTimeout(() => {
                    if (isCurrentEditor() && !webviewLoadFailed) {
                        runDeferredSaveSyncRetry(detail, mergedManual);
                    }
                }, 0);
                return;
            }
            if (pendingSaveSyncRetry) {
                pendingSaveSyncRetry.detail = detail;
                pendingSaveSyncRetry.manual = pendingSaveSyncRetry.manual || manual;
                return;
            }
            const entry: PendingSaveSyncRetry = {
                detail,
                manual,
                fallbackTimer: null,
            };
            entry.fallbackTimer = setTimeout(() => {
                if (pendingSaveSyncRetry !== entry) {
                    return;
                }
                pendingSaveSyncRetry = null;
                runDeferredSaveSyncRetry(entry.detail, entry.manual);
            }, this.saveSyncRetryFallbackDelayMs);
            pendingSaveSyncRetry = entry;
        };

        const prepareEditorSwitch = async (): Promise<{ selection: EditorTextSelection | null } | null> => {
            let result: { selection: EditorTextSelection | null } | null = null;
            await enqueueTerminalAction(async () => {
                if (webviewLoadFailed && isCurrentEditor()) {
                    result = { selection: null };
                    return;
                }
                for (let attempt = 0; attempt < 3; attempt++) {
                    if (!isCurrentEditor() || unresolvedExternalChangeId !== 0) { return; }
                    const snapshot = await requestWebviewSyncSnapshot('editorSwitch', 15000);
                    if (!snapshot || !isCurrentEditor() || unresolvedExternalChangeId !== 0) { return; }
                    queueWebviewUpdate(snapshot.content, snapshot.revision);
                    if (!await flushPendingWebviewUpdate() || !await flushAllPendingWebviewUpdates()) { return; }
                    // Input arriving while an edit was applied needs a fresh caret
                    // snapshot, rather than a position from an older document.
                    if (snapshot.revision < lastAppliedWebviewRevision) { continue; }
                    const origin = this.sourceSelectionOrigins.get(documentKey);
                    // A caret inside source-only syntax (for example a link URL)
                    // can share a rendered position with other source characters.
                    // Preserve its exact original position on an unchanged round trip.
                    const unchanged = origin && origin.text === document.getText() && (!snapshot.selection ||
                        (origin.rendered.anchor === snapshot.selection.anchor && origin.rendered.active === snapshot.selection.active));
                    result = { selection: unchanged ? origin.source : snapshot.selection
                        ? new MarkdownSelectionMap(markdownDocument, document.getText()).toSource(snapshot.selection) : null };
                    return;
                }
            });
            return result;
        };
        this.editorSwitchHandlers.set(documentKey, prepareEditorSwitch);

        const captureExport = async (): Promise<{ source: string; version: number; document: vscode.TextDocument }> => {
            let captured: { source: string; version: number; document: vscode.TextDocument } | undefined;
            await enqueueTerminalAction(async () => {
                if (editorDisposed) {
                    const active = this.exportSources.get(documentKey);
                    if (active && active.capture !== captureExport) {
                        const latest = await active.capture();
                        captured = { source: latest.source, version: latest.version, document: latest.document ?? document };
                        return;
                    }
                    // Closing an editor flushes its pending edits first.
                    const live = vscode.workspace.textDocuments.find(item => item.uri.toString() === documentKey)
                        ?? (!document.isClosed ? document : undefined);
                    if (!live) { throw new Error('Reopen the Markdown document to export it.'); }
                    captured = { source: live.getText(), version: live.version, document: live };
                    return;
                }
                if (unresolvedExternalChangeId !== 0) { throw new Error('Resolve the external edit conflict before exporting.'); }
                const snapshot = await requestWebviewSyncSnapshot('documentExport', 15000);
                if (!snapshot) { throw new Error('The latest edit or image import is not ready. Finish editing and try again.'); }
                if (editorDisposed || unresolvedExternalChangeId !== 0) { throw new Error('The document changed while preparing export. Try again.'); }
                queueWebviewUpdate(snapshot.content, snapshot.revision);
                if (!await flushPendingWebviewUpdate() || !await flushAllPendingWebviewUpdates()) {
                    throw new Error('The latest edit could not be synchronized. Resolve the edit before exporting.');
                }
                captured = { source: document.getText(), version: document.version, document };
            });
            if (!captured) { throw new Error('The Markdown document could not be captured.'); }
            return captured;
        };
        const resolveExportImage = async (source: string) => {
            if (editorDisposed) {
                const active = this.exportSources.get(documentKey);
                if (active && active.resolveImage !== resolveExportImage) {
                    return active.resolveImage(source);
                }
            }
            if (/^https?:\/\//i.test(source)) {
                return this.resolveRemoteExportImage(source);
            }
            const live = vscode.workspace.textDocuments.find(item => item.uri.toString() === documentKey) ?? document;
            return this.resolveImageSrcForWebview(source, live, webviewPanel.webview);
        };
        const exportSource = { capture: captureExport, resolveImage: resolveExportImage };
        this.exportSources.set(documentKey, exportSource);
        this.pdfPreviewProvider?.bindDocument(document, captureExport, resolveExportImage);

        const isActiveCurrentEditor = (): boolean =>
            !editorDisposed &&
            this.webviewPanels.get(documentKey) === webviewPanel &&
            webviewPanel.active;

        let backlinksUrisById = new Map<string, vscode.Uri>();
        let activeBacklinksScan: { id: number; cancellation: vscode.CancellationTokenSource } | null = null;
        let nextBacklinksScanId = 0;
        let backlinksRefreshTimer: NodeJS.Timeout | null = null;
        let backlinksRefreshPendingOnVisible = false;

        const cancelBacklinksScan = (): void => {
            if (activeBacklinksScan) {
                activeBacklinksScan.cancellation.cancel();
                activeBacklinksScan.cancellation.dispose();
                activeBacklinksScan = null;
            }
        };

        const cancelScheduledBacklinksRefresh = (): void => {
            if (backlinksRefreshTimer !== null) {
                clearTimeout(backlinksRefreshTimer);
                backlinksRefreshTimer = null;
            }
        };

        const runBacklinksScan = async (requestId?: number): Promise<void> => {
            backlinksRefreshPendingOnVisible = false;
            cancelScheduledBacklinksRefresh();
            cancelBacklinksScan();
            if (!isCurrentEditor()) {
                return;
            }
            const scanId = ++nextBacklinksScanId;
            const cancellation = new vscode.CancellationTokenSource();
            activeBacklinksScan = { id: scanId, cancellation };
            try {
                const result = await scanWorkspaceBacklinks(document.uri, { token: cancellation.token });
                if (
                    cancellation.token.isCancellationRequested ||
                    activeBacklinksScan?.id !== scanId ||
                    !isCurrentEditor()
                ) {
                    return;
                }
                backlinksUrisById = result.urisById;
                void webviewPanel.webview.postMessage({
                    type: 'backlinksState',
                    ...(requestId !== undefined ? { requestId } : {}),
                    status: result.status,
                    items: result.items,
                    totalLinks: result.totalLinks,
                    ...(result.truncated ? { truncated: true } : {}),
                    ...(result.message ? { message: result.message } : {}),
                });
            } catch {
                if (
                    cancellation.token.isCancellationRequested ||
                    activeBacklinksScan?.id !== scanId ||
                    !isCurrentEditor()
                ) {
                    return;
                }
                void webviewPanel.webview.postMessage({
                    type: 'backlinksState',
                    ...(requestId !== undefined ? { requestId } : {}),
                    status: 'error',
                    items: [],
                    totalLinks: 0,
                    message: 'Could not scan workspace backlinks.',
                });
            } finally {
                if (activeBacklinksScan?.id === scanId) {
                    activeBacklinksScan.cancellation.dispose();
                    activeBacklinksScan = null;
                }
            }
        };

        const scheduleBacklinksRefresh = (): void => {
            if (!isCurrentEditor() || !this.initializedPanels.has(webviewPanel)) {
                return;
            }
            if (webviewPanel.visible === false) {
                backlinksRefreshPendingOnVisible = true;
                cancelScheduledBacklinksRefresh();
                return;
            }
            backlinksRefreshPendingOnVisible = false;
            cancelScheduledBacklinksRefresh();
            backlinksRefreshTimer = setTimeout(() => {
                backlinksRefreshTimer = null;
                if (isCurrentEditor() && this.initializedPanels.has(webviewPanel)) {
                    if (webviewPanel.visible === false) {
                        backlinksRefreshPendingOnVisible = true;
                        return;
                    }
                    void runBacklinksScan();
                }
            }, 300);
        };

        flushPendingBacklinksOnVisible = (): void => {
            if (backlinksRefreshPendingOnVisible) {
                scheduleBacklinksRefresh();
            }
        };

        // Handle messages from the webview
        webviewPanel.webview.onDidReceiveMessage(
            async (message) => {
                if (!message || typeof message !== 'object') {
                    return;
                }
                switch (message.type) {
                    case 'transcription':
                        if (
                            !editorDisposed &&
                            this.webviewPanels.get(documentKey) === webviewPanel &&
                            (message.action === 'load' || webviewPanel.active)
                        ) {
                            await this.getTranscriptionController().handle(documentKey, message.action, message.id, message.source, message.requestId);
                        }
                        break;
                    case 'backlinks':
                        if (
                            !editorDisposed &&
                            this.webviewPanels.get(documentKey) === webviewPanel &&
                            (message.action === 'load' || message.action === 'close' || webviewPanel.active)
                        ) {
                            if (message.action === 'load') {
                                const requestId = typeof message.requestId === 'number' && Number.isFinite(message.requestId)
                                    ? Math.floor(message.requestId)
                                    : undefined;
                                void runBacklinksScan(requestId);
                            } else if (message.action === 'close') {
                                cancelScheduledBacklinksRefresh();
                                cancelBacklinksScan();
                            } else if (message.action === 'open' && isActiveCurrentEditor() && typeof message.id === 'string') {
                                const targetUri = backlinksUrisById.get(message.id);
                                const targetFolder = targetUri ? vscode.workspace.getWorkspaceFolder(targetUri) : undefined;
                                if (!targetUri || !targetFolder) {
                                    void vscode.window.showErrorMessage('Could not open this backlink. The file may have moved or become unavailable.');
                                    break;
                                }
                                const safe = await isUriSecurelyWithinDirectory(
                                    targetUri,
                                    targetFolder.uri,
                                    componentUri => vscode.workspace.fs.stat(componentUri)
                                );
                                if (!safe || !isActiveCurrentEditor()) {
                                    if (!safe) {
                                        void vscode.window.showErrorMessage('Could not open this backlink. The file may have moved or become unavailable.');
                                    }
                                    break;
                                }
                                try {
                                    await vscode.commands.executeCommand('vscode.open', targetUri);
                                } catch {
                                    void vscode.window.showErrorMessage('Could not open this backlink. The file may have moved or become unavailable.');
                                }
                            }
                        }
                        break;
                    case 'exportHtml':
                        if (!isActiveCurrentEditor()) { break; }
                        try {
                            await exportHtml(this.context.extensionUri, document.uri, captureExport, resolveExportImage);
                        } catch (error) {
                            void vscode.window.showErrorMessage(`HTML export failed: ${error instanceof Error ? error.message : String(error)}`);
                        }
                        break;
                    case 'exportWord':
                        if (!isActiveCurrentEditor()) { break; }
                        try {
                            await exportWord(this.context.extensionUri, document.uri, captureExport, resolveExportImage);
                        } catch (error) {
                            void vscode.window.showErrorMessage(`Word export failed: ${error instanceof Error ? error.message : String(error)}`);
                        }
                        break;
                    case 'exportMarkdownZip':
                        if (!isActiveCurrentEditor()) { break; }
                        try {
                            await exportMarkdownZip(document.uri, captureExport, resolveExportImage);
                        } catch (error) {
                            void vscode.window.showErrorMessage(`Markdown ZIP export failed: ${error instanceof Error ? error.message : String(error)}`);
                        }
                        break;
                    case 'openPdfPreview':
                        if (!isActiveCurrentEditor()) { break; }
                        if (!this.pdfPreviewProvider) {
                            this.pdfPreviewProvider = new PdfPreviewProvider(this.context);
                            this.context.subscriptions.push(this.pdfPreviewProvider);
                        }
                        await this.pdfPreviewProvider.open(document, captureExport, resolveExportImage);
                        break;
                    case 'syncSnapshotFailed':
                        if (typeof message.requestId === 'string') { settleSyncSnapshotRequest(message.requestId, null); }
                        break;
                    case 'markdownCopyFocus':
                        if (!editorDisposed) {
                            this.updateMarkdownCopyFocus(webviewPanel, message.focused === true);
                        }
                        break;
                    case 'syncSnapshot':
                        if (typeof message.requestId === 'string') {
                            settleSyncSnapshotRequest(
                                message.requestId,
                                {
                                    content: typeof message.content === 'string' ? message.content : '',
                                    revision: normalizeWebviewRevision(message.revision),
                                    selection: isEditorTextSelection(message.selection) ? message.selection : null,
                                }
                            );
                        }
                        break;
                    case 'update':
                        if (unresolvedExternalChangeId !== 0) {
                            postExternalDocumentUpdate();
                            break;
                        }
                        queueWebviewUpdate(
                            typeof message.content === 'string' ? message.content : '',
                            normalizeWebviewRevision(message.revision)
                        );
                        if (activeWillSaveCount === 0) {
                            void flushPendingWebviewUpdate();
                        }
                        break;
                    case 'saveDocument':
                        await enqueueTerminalAction(async () => {
                            if (
                                editorDisposed ||
                                this.webviewPanels.get(documentKey) !== webviewPanel
                            ) {
                                return;
                            }
                            if (unresolvedExternalChangeId !== 0) {
                                postExternalDocumentUpdate();
                                reportSaveSyncFailure('an external edit conflict is unresolved', { manual: true });
                                return;
                            }
                            queueWebviewUpdate(
                                typeof message.content === 'string' ? message.content : '',
                                normalizeWebviewRevision(message.revision)
                            );
                            if (
                                await flushAllPendingWebviewUpdates() &&
                                !editorDisposed &&
                                this.webviewPanels.get(documentKey) === webviewPanel
                            ) {
                                synchronizedProgrammaticSaveInProgress = true;
                                let saved = false;
                                try {
                                    saved = await document.save();
                                } finally {
                                    synchronizedProgrammaticSaveInProgress = false;
                                }
                                if (saved) {
                                    saveSyncWarningShown = false;
                                    cancelPendingSaveSyncRetry();
                                } else {
                                    void vscode.window.showErrorMessage(
                                        'ManulDown synchronized the edit, but VS Code could not save the Markdown file.'
                                    );
                                }
                            }
                        });
                        break;
                    case 'externalUpdateApplied':
                        if (
                            Number.isFinite(message.changeId) &&
                            Math.floor(message.changeId) === unresolvedExternalChangeId
                        ) {
                            unresolvedExternalChangeId = 0;
                            // The Webview now shows the current document, so its
                            // revision has nothing left to write.
                            markWebviewRevisionApplied(normalizeWebviewRevision(message.revision));
                        }
                        break;
                    case 'externalEditConflict':
                        if (Number.isFinite(message.changeId)) {
                            void promptForExternalEditResolution(Math.floor(message.changeId));
                        }
                        break;
                    case 'ready':
                        // Send initial content to webview
                        const initialHtml = renderDocumentHtml();
                        if (initialHtml === null) {
                            webviewLoadFailed = true;
                            webviewPanel.webview.postMessage({ type: 'loadError' });
                        } else {
                            webviewLoadFailed = false;
                            lastAppliedWebviewRevision = 0;
                            lastFailedApplyRevision = 0;
                            applyFailureReported = false;
                            conversionFailureReported = false;
                            pendingWebviewUpdate = null;
                            clearExpectedWillSaveUpdates();
                            lastObservedDocumentText = document.getText();
                            lastAppliedWebviewText = lastObservedDocumentText;
                            unresolvedExternalChangeId = 0;
                            webviewPanel.webview.postMessage({
                                type: 'init',
                                content: initialHtml,
                                selection: this.takePendingSourceSelection(document, markdownDocument),
                                settings: this.getWebviewSettings(),
                            });
                            this.initializedPanels.add(webviewPanel);
                            this.transcription?.reconnect(documentKey);
                            void runBacklinksScan();
                            if (this.pendingRecordingPanel === documentKey) {
                                this.pendingRecordingPanel = undefined;
                                void webviewPanel.webview.postMessage({ type: 'showRecording' });
                            }
                        }
                        await this.postCustomSlashCommands(webviewPanel.webview);
                        break;
                    case 'requestCustomSlashCommands':
                        await this.postCustomSlashCommands(webviewPanel.webview);
                        break;
                    case 'openSettings':
                        if (
                            !editorDisposed &&
                            this.webviewPanels.get(documentKey) === webviewPanel &&
                            webviewPanel.active
                        ) {
                            await vscode.commands.executeCommand(
                                'workbench.action.openSettings',
                                '@ext:ktgrryt.manuldown'
                            );
                        }
                        break;
                    case 'cleanupUnusedImages':
                        if (
                            !editorDisposed &&
                            this.webviewPanels.get(documentKey) === webviewPanel &&
                            webviewPanel.active
                        ) {
                            await this.runUnusedImageCleanupInEditor(document.uri);
                        }
                        break;
                    case 'cleanupUnusedImagesResponse':
                        {
                            const requestId = typeof message.requestId === 'string' ? message.requestId : '';
                            const pending = this.pendingImageCleanupRequests.get(requestId);
                            if (pending && pending.documentKey === documentKey) {
                                this.pendingImageCleanupRequests.delete(requestId);
                                if (message.action === 'confirm' && Array.isArray(message.selectedIds)) {
                                    const seen = new Set<string>();
                                    const chosen: UnusedImageCandidate[] = [];
                                    for (const id of message.selectedIds) {
                                        if (typeof id !== 'string' || seen.has(id)) { continue; }
                                        const candidate = pending.candidatesById.get(id);
                                        if (candidate) {
                                            seen.add(id);
                                            chosen.push(candidate);
                                        }
                                    }
                                    pending.resolve(chosen);
                                } else {
                                    pending.resolve(undefined);
                                }
                            }
                        }
                        break;
                    case 'cleanupUnusedImagesPreview':
                        {
                            const requestId = typeof message.requestId === 'string' ? message.requestId : '';
                            const imageId = typeof message.imageId === 'string' ? message.imageId : '';
                            const pending = this.pendingImageCleanupRequests.get(requestId);
                            const candidate = pending && pending.documentKey === documentKey
                                ? pending.candidatesById.get(imageId)
                                : undefined;
                            if (candidate) {
                                void vscode.commands.executeCommand('vscode.open', candidate.uri, {
                                    preview: true,
                                    preserveFocus: true,
                                });
                            }
                        }
                        break;
                    case 'requestPastedPathLink':
                        {
                            const requestId = typeof message.requestId === 'string'
                                ? message.requestId
                                : '';
                            const pathText = typeof message.pathText === 'string'
                                ? message.pathText
                                : '';
                            if (
                                !MarkdownEditorProvider.pastedPathLinkRequestIdPattern.test(requestId) ||
                                editorDisposed ||
                                this.webviewPanels.get(documentKey) !== webviewPanel ||
                                !webviewPanel.active ||
                                pathText.length > 4096 ||
                                activePastedPathLinkRequestId !== null
                            ) {
                                if (requestId && requestId.length <= 64) {
                                    postPastedPathLinkRejection(requestId);
                                }
                                break;
                            }

                            activePastedPathLinkRequestId = requestId;
                            try {
                                const selection = await this.workspaceLinkPicker
                                    .resolvePastedAbsolutePath(document, pathText);
                                if (
                                    editorDisposed ||
                                    this.webviewPanels.get(documentKey) !== webviewPanel ||
                                    !webviewPanel.active ||
                                    activePastedPathLinkRequestId !== requestId
                                ) {
                                    break;
                                }
                                if (!selection) {
                                    postPastedPathLinkRejection(requestId);
                                    break;
                                }
                                void webviewPanel.webview.postMessage({
                                    type: 'pastedPathLinkResolved',
                                    requestId,
                                    linkKind: selection.kind,
                                    href: selection.href,
                                });
                            } catch (error) {
                                console.error('[path link] Failed to validate a pasted path:', error);
                                if (!editorDisposed) {
                                    postPastedPathLinkRejection(requestId);
                                }
                            } finally {
                                if (activePastedPathLinkRequestId === requestId) {
                                    activePastedPathLinkRequestId = null;
                                }
                            }
                        }
                        break;
                    case 'requestWorkspaceLinkSuggestions':
                        {
                            const requestId = typeof message.requestId === 'string'
                                ? message.requestId
                                : '';
                            const query = typeof message.query === 'string'
                                ? message.query
                                : '';
                            if (
                                !MarkdownEditorProvider.workspaceLinkSuggestionRequestIdPattern
                                    .test(requestId) ||
                                editorDisposed ||
                                this.webviewPanels.get(documentKey) !== webviewPanel ||
                                !webviewPanel.active ||
                                query.length < 2 ||
                                query.length > 256 ||
                                query !== query.trim() ||
                                activeWorkspaceLinkRequest !== null
                            ) {
                                if (
                                    MarkdownEditorProvider.workspaceLinkSuggestionRequestIdPattern
                                        .test(requestId) &&
                                    requestId.length <= 64
                                ) {
                                    postWorkspaceLinkSuggestions(requestId, query.slice(0, 256), []);
                                }
                                break;
                            }
                            enqueueWorkspaceLinkSuggestionRequest({ requestId, query });
                        }
                        break;
                    case 'cancelWorkspaceLinkSuggestions':
                        {
                            const requestId = typeof message.requestId === 'string'
                                ? message.requestId
                                : '';
                            if (!MarkdownEditorProvider.workspaceLinkSuggestionRequestIdPattern.test(requestId)) {
                                break;
                            }
                            if (queuedWorkspaceLinkSuggestionRequest?.requestId === requestId) {
                                queuedWorkspaceLinkSuggestionRequest = null;
                            }
                            const activeSuggestionRequest = activeWorkspaceLinkSuggestionRequest;
                            if (
                                activeSuggestionRequest &&
                                activeSuggestionRequest.requestId === requestId
                            ) {
                                activeSuggestionRequest.cancellation.cancel();
                            }
                            if (workspaceLinkSuggestionSession?.requestId === requestId) {
                                workspaceLinkSuggestionSession = null;
                            }
                        }
                        break;
                    case 'resolveWorkspaceLinkSuggestion':
                        {
                            const requestId = typeof message.requestId === 'string'
                                ? message.requestId
                                : '';
                            const searchRequestId = typeof message.searchRequestId === 'string'
                                ? message.searchRequestId
                                : '';
                            const candidateId = typeof message.candidateId === 'string'
                                ? message.candidateId
                                : '';
                            const session = workspaceLinkSuggestionSession;
                            let candidateUri: vscode.Uri | null = null;
                            if (
                                MarkdownEditorProvider.workspaceLinkRequestIdPattern.test(requestId) &&
                                MarkdownEditorProvider.workspaceLinkSuggestionRequestIdPattern
                                    .test(searchRequestId) &&
                                MarkdownEditorProvider.workspaceLinkSuggestionCandidateIdPattern
                                    .test(candidateId) &&
                                session !== null &&
                                session.requestId === searchRequestId &&
                                Date.now() - session.createdAt <=
                                    MarkdownEditorProvider.workspaceLinkSuggestionSessionMaxAgeMs
                            ) {
                                candidateUri = session.candidates.get(candidateId) || null;
                            }
                            if (
                                !candidateUri ||
                                editorDisposed ||
                                this.webviewPanels.get(documentKey) !== webviewPanel ||
                                !webviewPanel.active ||
                                activeWorkspaceLinkRequest !== null
                            ) {
                                if (requestId && requestId.length <= 64) {
                                    postWorkspaceLinkCancellation(requestId);
                                }
                                break;
                            }

                            // Consume the host-held candidate before awaiting any
                            // filesystem work so forged or replayed selections fail.
                            workspaceLinkSuggestionSession = null;
                            clearWorkspaceLinkSuggestionState();
                            const cancellation = new vscode.CancellationTokenSource();
                            activeWorkspaceLinkRequest = { requestId, cancellation };
                            try {
                                const selection = await this.workspaceLinkPicker
                                    .resolveWorkspaceFileSuggestion(
                                        document,
                                        candidateUri,
                                        cancellation.token
                                    );
                                if (
                                    cancellation.token.isCancellationRequested ||
                                    editorDisposed ||
                                    this.webviewPanels.get(documentKey) !== webviewPanel ||
                                    !webviewPanel.active ||
                                    activeWorkspaceLinkRequest?.requestId !== requestId
                                ) {
                                    break;
                                }
                                if (!selection) {
                                    postWorkspaceLinkCancellation(requestId);
                                    break;
                                }
                                void webviewPanel.webview.postMessage({
                                    type: 'workspaceLinkSelected',
                                    requestId,
                                    linkKind: selection.kind,
                                    href: selection.href,
                                    label: selection.label,
                                });
                            } catch (error) {
                                if (!cancellation.token.isCancellationRequested) {
                                    console.error('[link suggestions] Failed to resolve a candidate:', error);
                                    if (!editorDisposed) {
                                        postWorkspaceLinkCancellation(requestId);
                                    }
                                }
                            } finally {
                                if (activeWorkspaceLinkRequest?.requestId === requestId) {
                                    activeWorkspaceLinkRequest = null;
                                }
                                cancellation.dispose();
                            }
                        }
                        break;
                    case 'requestLinkInputResolution':
                        {
                            const requestId = typeof message.requestId === 'string'
                                ? message.requestId
                                : '';
                            const rawInput = typeof message.input === 'string'
                                ? message.input
                                : '';
                            if (
                                !MarkdownEditorProvider.workspaceLinkRequestIdPattern.test(requestId) ||
                                editorDisposed ||
                                this.webviewPanels.get(documentKey) !== webviewPanel ||
                                !webviewPanel.active ||
                                rawInput.length > 4096 ||
                                activeWorkspaceLinkRequest !== null
                            ) {
                                if (requestId && requestId.length <= 64) {
                                    postWorkspaceLinkCancellation(requestId);
                                }
                                break;
                            }

                            clearWorkspaceLinkSuggestionState();
                            const cancellation = new vscode.CancellationTokenSource();
                            activeWorkspaceLinkRequest = { requestId, cancellation };
                            try {
                                const selection = await this.workspaceLinkPicker.resolveLinkInput(
                                    document,
                                    rawInput,
                                    cancellation.token
                                );
                                if (
                                    cancellation.token.isCancellationRequested ||
                                    editorDisposed ||
                                    this.webviewPanels.get(documentKey) !== webviewPanel ||
                                    !webviewPanel.active ||
                                    activeWorkspaceLinkRequest?.requestId !== requestId
                                ) {
                                    break;
                                }
                                if (!selection) {
                                    postWorkspaceLinkCancellation(requestId);
                                    break;
                                }
                                void webviewPanel.webview.postMessage({
                                    type: 'workspaceLinkSelected',
                                    requestId,
                                    linkKind: selection.kind,
                                    href: selection.href,
                                    label: selection.label,
                                });
                            } catch (error) {
                                if (!cancellation.token.isCancellationRequested) {
                                    console.error('[link input] Failed to validate a link target:', error);
                                }
                                if (!editorDisposed && !cancellation.token.isCancellationRequested) {
                                    postWorkspaceLinkCancellation(requestId);
                                }
                            } finally {
                                if (activeWorkspaceLinkRequest?.requestId === requestId) {
                                    activeWorkspaceLinkRequest = null;
                                }
                                cancellation.dispose();
                            }
                        }
                        break;
                    case 'cancelWorkspaceLinkRequest':
                        {
                            const requestId = typeof message.requestId === 'string'
                                ? message.requestId
                                : '';
                            const activeRequest = activeWorkspaceLinkRequest;
                            if (!activeRequest) {
                                break;
                            }
                            if (
                                MarkdownEditorProvider.workspaceLinkRequestIdPattern.test(requestId) &&
                                activeRequest.requestId === requestId
                            ) {
                                activeRequest.cancellation.cancel();
                            }
                        }
                        break;
                    case 'openImage':
                        if (
                            typeof message.src === 'string' &&
                            !editorDisposed &&
                            this.webviewPanels.get(documentKey) === webviewPanel &&
                            webviewPanel.active
                        ) {
                            // Open the image file in VSCode
                            await this.openImageFile(message.src, document);
                        }
                        break;
                    case 'requestImageFile':
                        if (!isActiveCurrentEditor()) { break; }
                        await this.pickImageForInsertion(
                            document,
                            webviewPanel.webview,
                            typeof message.requestId === 'string' ? message.requestId : ''
                        );
                        break;
                    case 'saveImage':
                        if (!isActiveCurrentEditor()) { break; }
                        // Save the pasted image as a file
                        await this.saveImageFromDataUrl(
                            message.dataUrl,
                            message.mimeType,
                            document,
                            webviewPanel.webview,
                            {
                                insert: message.insert !== false,
                                showNotification: message.insert === false,
                                altText: typeof message.altText === 'string' ? message.altText : undefined,
                                requestId: typeof message.requestId === 'string'
                                    ? message.requestId
                                    : undefined
                            }
                        );
                        break;
                    case 'saveImageFromUri':
                        if (!isActiveCurrentEditor()) { break; }
                        // URI strings from clipboard/drag data are untrusted.
                        await this.saveImageFromUri(
                            message.uri,
                            document,
                            webviewPanel.webview,
                            {
                                altText: typeof message.altText === 'string' ? message.altText : undefined,
                                requestId: typeof message.requestId === 'string'
                                    ? message.requestId
                                    : undefined
                            }
                        );
                        break;
                    case 'imageImportTooLarge':
                        void vscode.window.showErrorMessage(
                            this.getImageTooLargeMessage()
                        );
                        break;
                    case 'resolveImageSrc':
                        {
                            const resolvedSrc = await this.resolveImageSrcForWebview(
                                message.src,
                                document,
                                webviewPanel.webview
                            );
                            webviewPanel.webview.postMessage({
                                type: 'resolvedImageSrc',
                                requestId: message.requestId,
                                resolvedSrc
                            });
                        }
                        break;
                    case 'openLink':
                        if (
                            typeof message.url === 'string' &&
                            !editorDisposed &&
                            this.webviewPanels.get(documentKey) === webviewPanel &&
                            webviewPanel.active
                        ) {
                            const target = await this.resolveLinkOpenTarget(message.url, document);
                            if (editorDisposed || !webviewPanel.active ||
                                this.webviewPanels.get(documentKey) !== webviewPanel) {
                                break;
                            }
                            if (target.uri === null) {
                                void vscode.window.showErrorMessage(target.message);
                            } else {
                                try {
                                    if (target.external) {
                                        if (!await vscode.env.openExternal(target.uri)) {
                                            void vscode.window.showErrorMessage('Could not open this link.');
                                        }
                                    } else {
                                        await vscode.commands.executeCommand('vscode.open', target.uri);
                                    }
                                } catch {
                                    void vscode.window.showErrorMessage('Could not open this link. The file may have moved or become unavailable.');
                                }
                            }
                        }
                        break;
                    case 'copyMarkdown':
                        if (!isActiveCurrentEditor()) { break; }
                        if (
                            typeof message.html === 'string' &&
                            message.html &&
                            message.html.length <= 2 * 1024 * 1024
                        ) {
                            try {
                                const markdown = this.htmlToClipboardMarkdown(message.html, document);
                                await vscode.env.clipboard.writeText(markdown);
                            } catch (error) {
                                console.error('[clipboard] Failed to copy Markdown:', error);
                                void vscode.window.showErrorMessage('Could not copy the selection as Markdown.');
                            }
                        }
                        break;
                    case 'imageCopyFailed':
                        void vscode.window.showWarningMessage(
                            'Could not copy image data. Text and image references were copied instead. Remote images must allow cross-origin access.'
                        );
                        break;
                    case 'writeClipboard':
                        if (!isActiveCurrentEditor()) { break; }
                        {
                            const requestId = typeof message.requestId === 'string' ? message.requestId : '';
                            const text = typeof message.text === 'string' ? message.text : '';
                            if (text.length > 2 * 1024 * 1024) {
                                if (requestId) {
                                    webviewPanel.webview.postMessage({
                                        type: 'clipboardWriteResult',
                                        requestId,
                                        success: false,
                                        error: 'Clipboard text exceeds the maximum allowed size.'
                                    });
                                }
                                break;
                            }
                            try {
                                await vscode.env.clipboard.writeText(text);
                                if (requestId) {
                                    webviewPanel.webview.postMessage({
                                        type: 'clipboardWriteResult',
                                        requestId,
                                        success: true
                                    });
                                }
                            } catch (error) {
                                console.error('[clipboard] Failed to write clipboard:', error);
                                if (requestId) {
                                    webviewPanel.webview.postMessage({
                                        type: 'clipboardWriteResult',
                                        requestId,
                                        success: false,
                                        error: error instanceof Error ? error.message : String(error)
                                    });
                                }
                            }
                        }
                        break;
                    case 'tocPanelWidthChanged':
                        this.updateSharedTocPanelWidth(message.width);
                        break;
                    case 'calloutServiceSelected':
                        if (!editorDisposed && isCalloutService(message.service) && message.service !== this.lastCalloutService) {
                            this.lastCalloutService = message.service;
                            this.postSettingsToAllPanels();
                        }
                        break;
                    case 'switchEditorTab':
                        if (!isActiveCurrentEditor()) { break; }
                        if (message.direction === 'next') {
                            await vscode.commands.executeCommand('workbench.action.nextEditor');
                        } else if (message.direction === 'previous') {
                            await vscode.commands.executeCommand('workbench.action.previousEditor');
                        }
                        break;
                    case 'closeEditorTab':
                        await enqueueTerminalAction(async () => {
                            if (
                                editorDisposed ||
                                this.webviewPanels.get(documentKey) !== webviewPanel
                            ) {
                                return;
                            }
                            if (unresolvedExternalChangeId !== 0) {
                                postExternalDocumentUpdate();
                                return;
                            }
                            queueWebviewUpdate(
                                typeof message.content === 'string' ? message.content : '',
                                normalizeWebviewRevision(message.revision)
                            );
                            if (
                                await flushAllPendingWebviewUpdates() &&
                                !editorDisposed &&
                                this.webviewPanels.get(documentKey) === webviewPanel
                            ) {
                                // The flush can take long enough for focus to move to a
                                // different tab. Close the originating custom-editor tab,
                                // never whichever editor happens to be active now.
                                await this.closeResidualCustomTabs(document.uri);
                            }
                        });
                        break;
                }
            }
        );

        // Start loading the Webview only after its inbound message handler is
        // registered. Cached assets can otherwise post `ready` before the
        // extension host is listening, leaving the initial loader in place.
        webviewPanel.webview.html = this.getHtmlForWebview(webviewPanel.webview);

        // Handle document changes (external edits)
        const changeDocumentSubscription = vscode.workspace.onDidChangeTextDocument((e) => {
            if (e.document.uri.toString() !== document.uri.toString()) {
                return;
            }

            const observedText = e.document.getText();
            if (observedText === lastObservedDocumentText) {
                // Dirty-state/save notifications can have no text difference.
                return;
            }
            lastObservedDocumentText = observedText;

            const expectedWillSaveUpdate = takeMatchingExpectedWillSaveUpdate(
                observedText,
                e.document.version
            );
            if (expectedWillSaveUpdate) {
                lastAppliedWebviewText = observedText;
                markWebviewRevisionApplied(expectedWillSaveUpdate.revision);
                saveSyncWarningShown = false;
                cancelPendingSaveSyncRetry();
                void webviewPanel.webview.postMessage({
                    type: 'updateApplied',
                    revision: expectedWillSaveUpdate.revision,
                });
                return;
            }

            // If another save participant (e.g. format-on-save) modified the
            // text during the same save transaction, our pre-save revision was
            // already incorporated. Acknowledge it before updating the Webview
            // so it adopts the formatted document without a false conflict modal.
            let incorporatedWillSaveRevision = 0;
            for (const expectedUpdate of expectedWillSaveUpdates.values()) {
                if (e.document.version >= expectedUpdate.expectedDocumentVersion) {
                    incorporatedWillSaveRevision = Math.max(
                        incorporatedWillSaveRevision,
                        expectedUpdate.revision
                    );
                }
            }
            clearExpectedWillSaveUpdates();

            if (
                activeWebviewUpdateTexts.has(observedText) ||
                observedText === lastAppliedWebviewText
            ) {
                return;
            }

            if (incorporatedWillSaveRevision > 0 && pendingWebviewUpdate === null) {
                markWebviewRevisionApplied(incorporatedWillSaveRevision);
                saveSyncWarningShown = false;
                cancelPendingSaveSyncRetry();
                void webviewPanel.webview.postMessage({
                    type: 'updateApplied',
                    revision: incorporatedWillSaveRevision,
                });
            }

            lastAppliedWebviewText = null;
            unresolvedExternalChangeId = ++externalChangeSequence;
            postExternalDocumentUpdate();
        });

        const configurationChangeSubscription = vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('manulDown')) {
                webviewPanel.webview.postMessage({
                    type: 'settings',
                    settings: this.getWebviewSettings(),
                });
            }
        });

        const willSaveDocumentSubscription = vscode.workspace.onWillSaveTextDocument((event) => {
            if (
                event.document.uri.toString() !== document.uri.toString() ||
                editorDisposed ||
                webviewLoadFailed ||
                !this.initializedPanels.has(webviewPanel) ||
                this.webviewPanels.get(documentKey) !== webviewPanel
            ) {
                return;
            }

            // A save requested by this Webview already flushed and acknowledged
            // its exact snapshot before calling document.save(). Avoid a second
            // round-trip that can only add latency or a false timeout warning.
            if (synchronizedProgrammaticSaveInProgress) {
                return;
            }

            // Failures of a save the user asked for are always reported;
            // auto-save failures once per streak (see reportSaveSyncFailure).
            const manual = event.reason === vscode.TextDocumentSaveReason?.Manual;
            event.waitUntil((async (): Promise<vscode.TextEdit[]> => {
                activeWillSaveCount++;
                try {
                    // VS Code shares a short time budget among all will-save listeners.
                    // Fetch the Webview snapshot alongside any in-flight host update,
                    // and keep enough headroom for conversion and other extensions.
                    const syncDeadline = Date.now() + 750;
                    const conversionHeadroomMs = 250;
                    const timeoutMarker = Symbol('will-save-timeout');
                    const waitUntilDeadline = async <T>(promise: Promise<T>): Promise<T | typeof timeoutMarker> => {
                        const remainingMs = syncDeadline - Date.now() - conversionHeadroomMs;
                        if (remainingMs <= 0) {
                            return timeoutMarker;
                        }
                        let timeout: NodeJS.Timeout | null = null;
                        try {
                            return await Promise.race([
                                promise,
                                new Promise<typeof timeoutMarker>((resolve) => {
                                    timeout = setTimeout(() => resolve(timeoutMarker), remainingMs);
                                }),
                            ]);
                        } finally {
                            if (timeout) {
                                clearTimeout(timeout);
                            }
                        }
                    };

                    const snapshotTimeoutMs = Math.max(
                        1,
                        syncDeadline - Date.now() - conversionHeadroomMs
                    );
                    const pendingFlush = webviewUpdateFlushPromise ?? Promise.resolve(true);
                    const syncResult = await waitUntilDeadline(Promise.all([
                        pendingFlush,
                        requestWebviewSyncSnapshot('willSave', snapshotTimeoutMs),
                    ]));
                    if (syncResult === timeoutMarker) {
                        console.warn('[save sync] Timed out while preparing the ManulDown save snapshot.');
                        scheduleDeferredSaveSyncRetry('the Webview did not respond in time', { manual });
                        return [];
                    }

                    const [, snapshot] = syncResult;
                    if (snapshot && snapshot.revision <= lastAppliedWebviewRevision) {
                        // No ManulDown edit is waiting to be written, so save the
                        // document text as it is. This also keeps saves made from a
                        // text editor (while this panel is open) from being rewritten.
                        cancelPendingSaveSyncRetry();
                        return [];
                    }
                    if (
                        unresolvedExternalChangeId !== 0 ||
                        editorDisposed ||
                        this.webviewPanels.get(documentKey) !== webviewPanel
                    ) {
                        if (
                            unresolvedExternalChangeId !== 0 &&
                            !editorDisposed &&
                            this.webviewPanels.get(documentKey) === webviewPanel
                        ) {
                            reportSaveSyncFailure('an external edit conflict is unresolved', { manual });
                        }
                        return [];
                    }
                    if (!snapshot) {
                        console.warn('[save sync] Timed out waiting for the ManulDown Webview snapshot.');
                        scheduleDeferredSaveSyncRetry('the Webview snapshot was unavailable', { manual });
                        return [];
                    }

                    let markdown: string;
                    try {
                        markdown = this.normalizeLineEndingsForDocument(
                            this.htmlToMarkdown(snapshot.content, event.document),
                            event.document
                        );
                    } catch (error) {
                        console.error('[save sync] Failed to convert the latest Webview snapshot:', error);
                        // Retrying the same snapshot would fail again; the Webview
                        // keeps showing that its latest edit is not in the file.
                        reportConversionFailure(snapshot.revision);
                        return [];
                    }

                    if (
                        Date.now() >= syncDeadline ||
                        editorDisposed ||
                        this.webviewPanels.get(documentKey) !== webviewPanel
                    ) {
                        if (
                            !editorDisposed &&
                            this.webviewPanels.get(documentKey) === webviewPanel
                        ) {
                            scheduleDeferredSaveSyncRetry('snapshot conversion exceeded the save deadline', { manual });
                        }
                        return [];
                    }

                    cancelPendingSaveSyncRetry();
                    saveSyncWarningShown = false;
                    conversionFailureReported = false;

                    if (markdown === event.document.getText()) {
                        markWebviewRevisionApplied(snapshot.revision);
                        void webviewPanel.webview.postMessage({
                            type: 'updateApplied',
                            revision: snapshot.revision,
                        });
                        return [];
                    }

                    registerExpectedWillSaveUpdate(
                        markdown,
                        snapshot.revision,
                        event.document.version + 1
                    );
                    return [vscode.TextEdit.replace(this.getFullDocumentRange(event.document), markdown)];
                } finally {
                    activeWillSaveCount = Math.max(0, activeWillSaveCount - 1);
                    notifyWillSaveIdle();
                    if (
                        activeWillSaveCount === 0 &&
                        pendingWebviewUpdate !== null &&
                        unresolvedExternalChangeId === 0 &&
                        isCurrentEditor()
                    ) {
                        void flushPendingWebviewUpdate();
                    }
                }
            })());
        });

        const didSaveDocumentSubscription = vscode.workspace.onDidSaveTextDocument((savedDocument) => {
            if (savedDocument.uri.toString() === document.uri.toString()) {
                const savedText = savedDocument.getText();
                lastSavedDocumentText = savedText;
                const expectedUpdate = takeMatchingExpectedWillSaveUpdate(
                    savedText,
                    savedDocument.version
                );
                if (expectedUpdate) {
                    // onDidSave can arrive before the corresponding document-change
                    // notification. Confirm the completed transaction from the saved
                    // text/version so that the delayed event is not reported as external.
                    lastObservedDocumentText = savedText;
                    lastAppliedWebviewText = savedText;
                    markWebviewRevisionApplied(expectedUpdate.revision);
                    saveSyncWarningShown = false;
                    cancelPendingSaveSyncRetry();
                    void webviewPanel.webview.postMessage({
                        type: 'updateApplied',
                        revision: expectedUpdate.revision,
                    });
                } else if (expectedWillSaveUpdates.size > 0) {
                    const incorporatedBySave = [...expectedWillSaveUpdates.values()].some(
                        expected => savedDocument.version >= expected.expectedDocumentVersion
                    );
                    clearExpectedWillSaveUpdates();
                    if (!incorporatedBySave) {
                        scheduleDeferredSaveSyncRetry('the pre-save edit was not applied', {
                            manual: true,
                            immediate: true,
                        });
                    }
                } else if (pendingSaveSyncRetry) {
                    const { detail, manual } = pendingSaveSyncRetry;
                    scheduleDeferredSaveSyncRetry(detail, { manual, immediate: true });
                } else {
                    saveSyncWarningShown = false;
                }
            } else if (markdownBacklinkExtensionPattern.test(savedDocument.uri.path)) {
                scheduleBacklinksRefresh();
            }
        });

        const backlinksFileSubscriptions: vscode.Disposable[] = [];
        const hasMarkdownUri = (uris: readonly vscode.Uri[]): boolean =>
            uris.some(uri => markdownBacklinkExtensionPattern.test(uri.path));
        if (typeof vscode.workspace.onDidCreateFiles === 'function') {
            backlinksFileSubscriptions.push(vscode.workspace.onDidCreateFiles((event) => {
                if (hasMarkdownUri(event.files)) {
                    scheduleBacklinksRefresh();
                }
            }));
        }
        if (typeof vscode.workspace.onDidDeleteFiles === 'function') {
            backlinksFileSubscriptions.push(vscode.workspace.onDidDeleteFiles((event) => {
                if (hasMarkdownUri(event.files)) {
                    scheduleBacklinksRefresh();
                }
            }));
        }
        if (typeof vscode.workspace.onDidRenameFiles === 'function') {
            backlinksFileSubscriptions.push(vscode.workspace.onDidRenameFiles((event) => {
                if (event.files.some(file =>
                    markdownBacklinkExtensionPattern.test(file.oldUri.path) ||
                    markdownBacklinkExtensionPattern.test(file.newUri.path)
                )) {
                    scheduleBacklinksRefresh();
                }
            }));
        }

        // Cleanup
        webviewPanel.onDidDispose(() => {
            editorDisposed = true;
            cancelScheduledBacklinksRefresh();
            cancelBacklinksScan();
            backlinksUrisById.clear();
            for (const subscription of backlinksFileSubscriptions) {
                subscription.dispose();
            }
            activeWillSaveCount = 0;
            notifyWillSaveIdle();
            cancelPendingSaveSyncRetry();
            if (this.editorSwitchHandlers.get(documentKey) === prepareEditorSwitch) {
                this.editorSwitchHandlers.delete(documentKey);
            }
            if (this.exportSources.get(documentKey) === exportSource) {
                this.exportSources.delete(documentKey);
            }
            this.cancelPendingImageCleanupRequests(documentKey);
            this.updateMarkdownCopyFocus(webviewPanel, false);
            activePastedPathLinkRequestId = null;
            if (activeWorkspaceLinkRequest) {
                activeWorkspaceLinkRequest.cancellation.cancel();
                activeWorkspaceLinkRequest.cancellation.dispose();
                activeWorkspaceLinkRequest = null;
            }
            queuedWorkspaceLinkSuggestionRequest = null;
            workspaceLinkSuggestionSession = null;
            if (activeWorkspaceLinkSuggestionRequest) {
                activeWorkspaceLinkSuggestionRequest.cancellation.cancel();
                activeWorkspaceLinkSuggestionRequest.cancellation.dispose();
                activeWorkspaceLinkSuggestionRequest = null;
            }
            changeDocumentSubscription.dispose();
            configurationChangeSubscription.dispose();
            willSaveDocumentSubscription.dispose();
            didSaveDocumentSubscription.dispose();
            for (const requestId of Array.from(pendingSyncSnapshotRequests.keys())) {
                settleSyncSnapshotRequest(requestId, null);
            }
            clearExpectedWillSaveUpdates();
            if (this.webviewPanels.get(documentKey) === webviewPanel) {
                this.transcription?.disconnect(documentKey);
                this.webviewPanels.delete(documentKey);
                this.sessionTrustedSources.delete(documentKey);
                this.pendingSourceSelections.delete(documentKey);
                this.sourceSelectionOrigins.delete(documentKey);
            }
            if (this.lastActivePanel === webviewPanel) {
                this.lastActivePanel = null;
            }
        });
    }

    private updateMarkdownCopyFocus(panel: vscode.WebviewPanel, focused: boolean): void {
        if (focused && panel.active) {
            this.markdownCopyFocusedPanel = panel;
        } else if (this.markdownCopyFocusedPanel === panel) {
            this.markdownCopyFocusedPanel = null;
        }
        void vscode.commands.executeCommand(
            'setContext',
            'manulDown.editorTextFocus',
            this.markdownCopyFocusedPanel?.active === true
        );
    }

    public postMessageToActiveEditor(message: any, options?: { reveal?: boolean }): boolean {
        const panel = this.getActiveWebviewPanel();
        if (!panel) {
            return false;
        }
        if (options?.reveal && !panel.active) {
            panel.reveal(panel.viewColumn, false);
            this.lastActivePanel = panel;
        }
        panel.webview.postMessage(message);
        return true;
    }

    private takePendingSourceSelection(document: vscode.TextDocument, markdownDocument: MarkdownDocument): EditorTextSelection | null {
        const key = document.uri.toString();
        const selection = this.pendingSourceSelections.get(key);
        if (!selection) { return null; }
        this.pendingSourceSelections.delete(key);
        const text = document.getText();
        const rendered = new MarkdownSelectionMap(markdownDocument, text).toRendered(selection);
        this.sourceSelectionOrigins.set(key, { text, source: selection, rendered });
        return rendered;
    }

    public async openWysiwygEditor(editor: vscode.TextEditor): Promise<void> {
        if (this.editorSwitchInProgress) { return; }
        this.editorSwitchInProgress = true;
        const { document } = editor;
        const key = document.uri.toString();
        const selection = {
            anchor: document.offsetAt(editor.selection.anchor),
            active: document.offsetAt(editor.selection.active),
        };
        this.pendingSourceSelections.set(key, selection);
        try {
            this.explicitlyRequested = true;
            await vscode.commands.executeCommand('vscode.openWith', document.uri, MarkdownEditorProvider.viewType);
            const panel = this.webviewPanels.get(key);
            if (panel && this.initializedPanels.has(panel) && this.pendingSourceSelections.get(key) === selection) {
                void panel.webview.postMessage({
                    type: 'restoreEditorSelection',
                    selection: this.takePendingSourceSelection(document, new MarkdownDocument(document)),
                });
            }
        } catch (error) {
            if (this.pendingSourceSelections.get(key) === selection) { this.pendingSourceSelections.delete(key); }
            throw error;
        } finally {
            this.explicitlyRequested = false;
            this.editorSwitchInProgress = false;
        }
    }

    public async syncOpenEditors(): Promise<boolean> {
        for (const [key, prepare] of [...this.editorSwitchHandlers.entries()]) {
            const panel = this.webviewPanels.get(key);
            if (!panel || !this.initializedPanels.has(panel)) {
                continue;
            }
            const snapshot = await prepare();
            if (!snapshot) {
                return false;
            }
        }
        return true;
    }

    public async runUnusedImageCleanupInEditor(uri: vscode.Uri): Promise<boolean> {
        const documentKey = uri.toString();
        const panel = this.webviewPanels.get(documentKey);
        if (!panel || !this.initializedPanels.has(panel)) {
            return false;
        }
        await runUnusedImageCleanup(
            { kind: 'document', uri },
            {
                beforeScan: () => this.syncOpenEditors(),
                confirmSelection: (candidates, scopeLabel) =>
                    this.confirmUnusedImagesInWebview(documentKey, panel, candidates, scopeLabel),
            }
        );
        return true;
    }

    private cancelPendingImageCleanupRequests(documentKey: string): void {
        for (const [requestId, pending] of [...this.pendingImageCleanupRequests.entries()]) {
            if (pending.documentKey === documentKey) {
                this.pendingImageCleanupRequests.delete(requestId);
                pending.resolve(undefined);
            }
        }
    }

    private async buildCleanupThumbnailDataUrl(
        uri: vscode.Uri,
        remainingBudget: { bytes: number }
    ): Promise<string | undefined> {
        const maxPerFileBytes = 2 * 1024 * 1024;
        if (!/\.(?:png|jpe?g|gif|bmp|webp|svg|avif|ico)$/i.test(uri.path)) {
            return undefined;
        }
        try {
            const stat = await vscode.workspace.fs.stat(uri);
            if ((stat.type & vscode.FileType.File) === 0 || (stat.type & vscode.FileType.SymbolicLink) !== 0) {
                return undefined;
            }
            if (stat.size <= 0 || stat.size > maxPerFileBytes || stat.size > remainingBudget.bytes) {
                return undefined;
            }
            const bytes = await vscode.workspace.fs.readFile(uri);
            if (bytes.byteLength <= 0 || bytes.byteLength > maxPerFileBytes || bytes.byteLength > remainingBudget.bytes) {
                return undefined;
            }
            const mime = this.getImageMimeTypeFromPath(uri.path);
            const normalizedMime = normalizeImageMimeType(mime);
            if (!normalizedMime || !imageMatchesMimeType(bytes, normalizedMime)) {
                return undefined;
            }
            let payloadBytes: Uint8Array = bytes;
            if (normalizedMime === 'image/svg+xml') {
                const sanitized = sanitizeSvgBytes(bytes);
                if (!sanitized) {
                    return undefined;
                }
                payloadBytes = sanitized;
            }
            remainingBudget.bytes -= payloadBytes.byteLength;
            return `data:${normalizedMime};base64,${Buffer.from(payloadBytes).toString('base64')}`;
        } catch {
            return undefined;
        }
    }

    private async confirmUnusedImagesInWebview(
        documentKey: string,
        webviewPanel: vscode.WebviewPanel,
        candidates: readonly UnusedImageCandidate[],
        scopeLabel: string
    ): Promise<UnusedImageCandidate[] | undefined> {
        if (this.webviewPanels.get(documentKey) !== webviewPanel || !this.initializedPanels.has(webviewPanel)) {
            return undefined;
        }

        this.cancelPendingImageCleanupRequests(documentKey);

        const requestId = `cleanup-${++this.nextImageCleanupRequestId}-${getNonce()}`;
        const candidatesById = new Map<string, UnusedImageCandidate>();
        const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
        const maxThumbnailCount = 50;
        const remainingBudget = { bytes: 16 * 1024 * 1024 };

        const items: Array<{
            id: string;
            filename: string;
            location: string;
            relativePath: string;
            size: number;
            thumbnailUrl?: string;
        }> = [];
        for (let index = 0; index < candidates.length; index++) {
            const candidate = candidates[index];
            const id = `img-${index}`;
            candidatesById.set(id, candidate);
            const filename = path.posix.basename(candidate.relativePath);
            const dir = path.posix.dirname(candidate.relativePath);
            const dirLabel = dir === '.' ? '' : dir;
            const location = multiRoot
                ? (dirLabel ? `${candidate.workspaceName}/${dirLabel}` : candidate.workspaceName)
                : dirLabel;
            const thumbnailUrl = index < maxThumbnailCount
                ? await this.buildCleanupThumbnailDataUrl(candidate.uri, remainingBudget)
                : undefined;
            items.push({
                id,
                filename,
                location,
                relativePath: candidate.relativePath,
                size: candidate.size,
                thumbnailUrl,
            });
        }

        if (this.webviewPanels.get(documentKey) !== webviewPanel || !this.initializedPanels.has(webviewPanel)) {
            return undefined;
        }

        return new Promise<UnusedImageCandidate[] | undefined>(resolve => {
            this.pendingImageCleanupRequests.set(requestId, {
                documentKey,
                candidatesById,
                resolve,
            });
            void Promise.resolve(webviewPanel.webview.postMessage({
                type: 'openImageCleanupDialog',
                requestId,
                scopeLabel,
                items,
            })).then(posted => {
                if (!posted) {
                    const pending = this.pendingImageCleanupRequests.get(requestId);
                    if (pending) {
                        this.pendingImageCleanupRequests.delete(requestId);
                        pending.resolve(undefined);
                    }
                }
            }, () => {
                const pending = this.pendingImageCleanupRequests.get(requestId);
                if (pending) {
                    this.pendingImageCleanupRequests.delete(requestId);
                    pending.resolve(undefined);
                }
            });
        });
    }

    public async openTextEditor(uri: vscode.Uri): Promise<void> {
        if (this.editorSwitchInProgress) { return; }
        const key = uri.toString();
        const prepare = this.editorSwitchHandlers.get(key);
        const panel = this.webviewPanels.get(key);
        if (!prepare || !panel) { return; }
        this.editorSwitchInProgress = true;
        try {
            const snapshot = await prepare();
            if (!snapshot) {
                void vscode.window.showErrorMessage('ManulDown could not synchronize the current edit before switching editors. Finish editing and try again.');
                return;
            }
            if (!panel.active) { return; }
            await vscode.commands.executeCommand('vscode.openWith', uri, 'default');
            const editor = vscode.window.activeTextEditor;
            if (snapshot.selection && editor?.document.uri.toString() === key) {
                editor.selection = new vscode.Selection(
                    editor.document.positionAt(snapshot.selection.anchor),
                    editor.document.positionAt(snapshot.selection.active)
                );
                editor.revealRange(new vscode.Range(editor.selection.active, editor.selection.active),
                    vscode.TextEditorRevealType.InCenterIfOutsideViewport);
            }
        } finally {
            this.explicitlyRequested = false;
            this.editorSwitchInProgress = false;
        }
    }

    private normalizeTocPanelWidth(width: unknown): number {
        if (typeof width !== 'number' || !Number.isFinite(width)) {
            return this.tocPanelWidthPx;
        }
        const roundedWidth = Math.round(width);
        return Math.max(
            MarkdownEditorProvider.minTocPanelWidthPx,
            Math.min(MarkdownEditorProvider.maxTocPanelWidthPx, roundedWidth)
        );
    }

    private updateSharedTocPanelWidth(width: unknown): void {
        const nextWidth = this.normalizeTocPanelWidth(width);
        if (nextWidth === this.tocPanelWidthPx) {
            return;
        }
        this.tocPanelWidthPx = nextWidth;
        this.postSettingsToAllPanels();
    }

    private postSettingsToAllPanels(): void {
        const settings = this.getWebviewSettings();
        for (const panel of this.webviewPanels.values()) {
            panel.webview.postMessage({
                type: 'settings',
                settings,
            });
        }
    }

    private getActiveWebviewPanel(): vscode.WebviewPanel | null {
        if (this.lastActivePanel && this.lastActivePanel.active) {
            return this.lastActivePanel;
        }

        for (const panel of this.webviewPanels.values()) {
            if (panel.active) {
                this.lastActivePanel = panel;
                return panel;
            }
        }

        if (this.lastActivePanel && this.lastActivePanel.visible) {
            return this.lastActivePanel;
        }

        const visiblePanels = Array.from(this.webviewPanels.values()).filter((panel) => panel.visible);
        if (visiblePanels.length === 1) {
            const [visiblePanel] = visiblePanels;
            this.lastActivePanel = visiblePanel;
            return visiblePanel;
        }

        if (this.webviewPanels.size === 1) {
            const onlyPanel = Array.from(this.webviewPanels.values())[0];
            this.lastActivePanel = onlyPanel;
            return onlyPanel;
        }

        return null;
    }

    private keepEditorTabOpenOnExplorerClick(wasExplicit: boolean): void {
        if (wasExplicit) {
            return;
        }

        // Avoid preview-tab replacement when opening Markdown from Explorer.
        setTimeout(() => {
            void vscode.commands.executeCommand('workbench.action.keepEditor');
        }, 0);
    }

    private async closeResidualCustomTabs(documentUri: vscode.Uri): Promise<void> {
        const customTabs = vscode.window.tabGroups.all.flatMap((group) =>
            group.tabs.filter((tab) => {
                const input = tab.input;
                return (
                    input instanceof vscode.TabInputCustom &&
                    input.viewType === MarkdownEditorProvider.viewType &&
                    input.uri.toString() === documentUri.toString()
                );
            })
        );

        if (customTabs.length === 0) {
            return;
        }

        await vscode.window.tabGroups.close(customTabs, true);
    }

    private getCustomSlashTemplateRootUri(): vscode.Uri {
        const rootPath = path.join(
            os.homedir(),
            MarkdownEditorProvider.customSlashTemplateDirectoryName
        );
        return vscode.Uri.file(rootPath);
    }

    private getWebviewLocalResourceRoots(): vscode.Uri[] {
        // Workspace images are validated and transferred by the host. A broad
        // resource root would let a forged URL/SVG bypass that validation via
        // a workspace symlink, since VS Code checks these roots lexically.
        return [this.context.extensionUri];
    }

    private normalizeSlashCommandIdFromFileName(fileName: string): string {
        return fileName
            .trim()
            .replace(/^\/+/, '')
            .replace(/\s+/g, '-')
            .replace(/[\/\\]/g, '-')
            .replace(/^-+/, '')
            .replace(/-+$/, '')
            .toLowerCase();
    }

    private async collectMarkdownTemplateFiles(
        directoryUri: vscode.Uri,
        output: vscode.Uri[],
        depth = 0
    ): Promise<void> {
        if (output.length >= MarkdownEditorProvider.maxCustomSlashCommands || depth > 8) {
            return;
        }

        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(directoryUri);
        } catch {
            return;
        }

        entries.sort((a, b) => a[0].localeCompare(b[0], 'en'));

        for (const [name, fileType] of entries) {
            if (output.length >= MarkdownEditorProvider.maxCustomSlashCommands) {
                return;
            }

            const childUri = vscode.Uri.joinPath(directoryUri, name);
            if (fileType === vscode.FileType.Directory) {
                await this.collectMarkdownTemplateFiles(childUri, output, depth + 1);
                continue;
            }
            if (fileType !== vscode.FileType.File) {
                continue;
            }

            if (!name.toLowerCase().endsWith(MarkdownEditorProvider.customSlashTemplateExtension)) {
                continue;
            }

            output.push(childUri);
        }
    }

    private async loadCustomSlashCommandsFromDisk(): Promise<CustomSlashCommandTemplate[]> {
        const templateRootUri = this.getCustomSlashTemplateRootUri();

        try {
            const rootStat = await vscode.workspace.fs.stat(templateRootUri);
            if ((rootStat.type & vscode.FileType.Directory) === 0) {
                return [];
            }
        } catch {
            return [];
        }

        const markdownFiles: vscode.Uri[] = [];
        await this.collectMarkdownTemplateFiles(templateRootUri, markdownFiles);
        if (markdownFiles.length === 0) {
            return [];
        }

        const usedIds = new Set<string>();
        const templates: CustomSlashCommandTemplate[] = [];

        for (const fileUri of markdownFiles) {
            if (templates.length >= MarkdownEditorProvider.maxCustomSlashCommands) {
                break;
            }

            const parsed = path.parse(fileUri.fsPath);
            const commandId = this.normalizeSlashCommandIdFromFileName(parsed.name);
            if (!commandId) {
                continue;
            }
            if (MarkdownEditorProvider.builtInSlashCommandIds.has(commandId)) {
                continue;
            }
            if (usedIds.has(commandId)) {
                continue;
            }

            let fileContent: Uint8Array;
            try {
                const fileStat = await vscode.workspace.fs.stat(fileUri);
                if (
                    (fileStat.type & vscode.FileType.SymbolicLink) !== 0 ||
                    (fileStat.type & vscode.FileType.File) === 0 ||
                    fileStat.size > MarkdownEditorProvider.maxCustomSlashTemplateBytes
                ) {
                    continue;
                }
                fileContent = await vscode.workspace.fs.readFile(fileUri);
            } catch {
                continue;
            }

            if (fileContent.byteLength > MarkdownEditorProvider.maxCustomSlashTemplateBytes) {
                continue;
            }

            const markdownText = Buffer.from(fileContent).toString('utf8');
            if (markdownText.trim() === '') {
                continue;
            }

            const relativePath = path
                .relative(templateRootUri.fsPath, fileUri.fsPath)
                .replace(/\\/g, '/');

            templates.push({
                id: commandId,
                description: `Template: ${relativePath}`,
                content: markdownText
            });
            usedIds.add(commandId);
        }

        return templates;
    }

    private async getCustomSlashCommands(): Promise<CustomSlashCommandTemplate[]> {
        const now = Date.now();
        if (
            this.customSlashCommandCache &&
            now - this.customSlashCommandCache.loadedAt < MarkdownEditorProvider.customSlashCommandCacheTtlMs
        ) {
            return this.customSlashCommandCache.items;
        }

        const items = await this.loadCustomSlashCommandsFromDisk();
        this.customSlashCommandCache = {
            loadedAt: now,
            items
        };
        return items;
    }

    private async postCustomSlashCommands(webview: vscode.Webview): Promise<void> {
        try {
            const commands = await this.getCustomSlashCommands();
            webview.postMessage({
                type: 'customSlashCommands',
                commands
            });
        } catch (error) {
            console.error('[customSlashCommands] Failed to load templates:', error);
            webview.postMessage({
                type: 'customSlashCommands',
                commands: []
            });
        }
    }

    private normalizeSaveWhitespace(text: string): string {
        return text
            .replace(/\r\n?/g, '\n')
            .replace(/[ \t]+$/gm, '')
            .replace(/\n+$/, '');
    }

    private getFullDocumentRange(document: vscode.TextDocument): vscode.Range {
        const lastLine = document.lineAt(document.lineCount - 1);
        return new vscode.Range(0, 0, document.lineCount - 1, lastLine.text.length);
    }

    private async updateTextDocument(
        document: vscode.TextDocument,
        markdown: string
    ): Promise<boolean> {
        if (document.isClosed) {
            return false;
        }
        if (markdown === document.getText()) {
            return true;
        }

        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, this.getFullDocumentRange(document), markdown);

        const applied = await vscode.workspace.applyEdit(edit);
        return applied || (!document.isClosed && document.getText() === markdown);
    }

    private getListItemPrefix(node: any, defaultBullet: string): string {
        const parent = node.parentNode;
        const ordered = parent?.nodeName === 'OL';
        const validStyle = ordered ? /^[.)]$/ : /^[*+-]$/;
        // Changing a marker can merge otherwise separate adjacent lists. New
        // items inherit their list's existing style; new lists use the default.
        const style = Array.from<any>(parent?.children || [])
            .map(item => item.getAttribute('data-mdw-list-marker') || '')
            .find(value => validStyle.test(value)) || (ordered ? '.' : defaultBullet);
        if (ordered) {
            const start = parent.getAttribute('start');
            const index = Array.prototype.indexOf.call(parent.children, node);
            return `${start ? Number(start) + index : index + 1}${style} `;
        }
        return `${style} `;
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

    private getVisualIndentWidth(value: string): number {
        let width = 0;
        for (const char of value) {
            if (char === '\t') {
                width += 4;
            } else if (char === ' ') {
                width += 1;
            }
        }
        return width;
    }

    private stripLeadingBlockquotePrefix(line: string): string {
        return line.replace(/^\s*(?:>[ \t]?)+/, '');
    }

    private getBlockquoteDepth(line: string): number {
        const prefixMatch = line.match(/^\s*(?:>[ \t]?)+/);
        if (!prefixMatch) {
            return 0;
        }
        const markers = prefixMatch[0].match(/>/g);
        return markers ? markers.length : 0;
    }

    private getFencedCodeLineMask(lines: string[]): boolean[] {
        const fencedLines = new Array<boolean>(lines.length).fill(false);
        let activeFenceChar: '`' | '~' | null = null;
        let activeFenceLength = 0;

        for (let index = 0; index < lines.length; index++) {
            const rawLine = lines[index].endsWith('\r')
                ? lines[index].slice(0, -1)
                : lines[index];
            const line = this.stripLeadingBlockquotePrefix(rawLine);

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

    private protectFencedMarkdown(markdown: string): {
        markdown: string;
        restore: (value: string) => string;
    } {
        const lines = markdown.split('\n');
        const fencedLines = this.getFencedCodeLineMask(lines);
        const protectedBlocks: Array<{ token: string; content: string }> = [];
        const output: string[] = [];
        const tokenPrefix = this.createPlaceholderNamespace(markdown, 'PROTECTED_FENCE');

        for (let index = 0; index < lines.length;) {
            if (!fencedLines[index]) {
                output.push(lines[index]);
                index++;
                continue;
            }

            const blockLines: string[] = [];
            while (index < lines.length && fencedLines[index]) {
                blockLines.push(lines[index]);
                index++;
            }
            const token = `${tokenPrefix}${protectedBlocks.length}_END`;
            protectedBlocks.push({ token, content: blockLines.join('\n') });
            output.push(token);
        }

        return {
            markdown: output.join('\n'),
            restore: (value: string): string => {
                let restored = value;
                for (const block of protectedBlocks) {
                    restored = restored.split(block.token).join(block.content);
                }
                return restored;
            },
        };
    }

    private detectListIndentSize(markdown: string): number | null {
        const lines = markdown.split(/\r?\n/);
        const fencedLines = this.getFencedCodeLineMask(lines);
        const indentDeltaCandidates: number[] = [];
        const positiveIndentSamples: number[] = [];
        const previousIndentByBlockquoteDepth = new Map<number, number>();

        for (let index = 0; index < lines.length; index++) {
            if (fencedLines[index]) {
                continue;
            }
            const line = lines[index];

            const lineWithoutBlockquotePrefix = this.stripLeadingBlockquotePrefix(line);
            const listMatch = lineWithoutBlockquotePrefix.match(/^([ \t]*)(?:[*+-]|\d+[.)])\s+/);
            if (!listMatch) {
                continue;
            }

            const indentWidth = this.getVisualIndentWidth(listMatch[1]);
            const blockquoteDepth = this.getBlockquoteDepth(line);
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

    private detectUnorderedListMarker(markdown: string): UnorderedListMarker | null {
        const lines = markdown.split(/\r?\n/);
        const fencedLines = this.getFencedCodeLineMask(lines);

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

    private normalizeListLineTextKey(value: string): string {
        return String(value || '')
            .replace(/\u00A0/g, ' ')
            .replace(/&nbsp;|&#160;/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    private getMarkdownListLineInfos(markdown: string): MarkdownListLineInfo[] {
        const lines = markdown.split(/\r?\n/);
        const fencedLines = this.getFencedCodeLineMask(lines);
        const items: MarkdownListLineInfo[] = [];

        for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
            if (fencedLines[lineIndex]) {
                continue;
            }
            const line = lines[lineIndex];
            const lineWithoutBlockquotePrefix = this.stripLeadingBlockquotePrefix(line);

            const trimmed = lineWithoutBlockquotePrefix.trim();
            if (/^([*-])(?:\s*\1){2,}\s*$/.test(trimmed)) {
                continue;
            }

            const listMatch = line.match(/^((?:\s*>[ \t]?)*)([ \t]*)([*+-]|\d+[.)])([ \t]+)((?:\[[ xX]\][ \t]+)?)(.*)$/);
            if (!listMatch) {
                continue;
            }

            const [, blockquotePrefix, indent, _marker, _spacing, _taskPrefix, text] = listMatch;
            const textKey = this.normalizeListLineTextKey(text);
            items.push({
                lineIndex,
                sequenceIndex: items.length,
                blockquotePrefix,
                indentWidth: this.getVisualIndentWidth(indent),
                textKey,
                isEmpty: textKey === ''
            });
        }

        return items;
    }

    private restorePreservedEmptyListChildIndents(markdown: string, previousMarkdown: string): string {
        if (!markdown || !previousMarkdown) {
            return markdown;
        }

        const previousItems = this.getMarkdownListLineInfos(previousMarkdown);
        const currentItems = this.getMarkdownListLineInfos(markdown);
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

    private getPreferredUnorderedListMarker(documentText: string): UnorderedListMarker {
        const detected = this.detectUnorderedListMarker(documentText);
        return detected ?? this.getDefaultUnorderedListMarker();
    }

    private getPreferredListIndent(documentText: string): string {
        const detected = this.detectListIndentSize(documentText);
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

    private serializeMarkdownLink(content: string, node: any): string {
        const reference = imageReferenceLabel(node);
        if (reference) { return `[${content}][${reference}]`; }
        const href = String(node.getAttribute('href') || '')
            .replace(/[\s<>]/g, character => encodeURIComponent(character))
            .replace(/([\\()])/g, '\\$1');
        const title = String(node.getAttribute('title') || '').replace(/([\\"])/g, '\\$1');
        return `[${content}](${href}${title ? ` "${title}"` : ''})`;
    }

    private preserveLiteralSourceSpelling(markdown: string, document: vscode.TextDocument,
        restore: (value: string) => string): string {
        const restored = restore(markdown);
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

    private getNestedConverter(): MarkdownEditorProvider {
        return this.nestedConverter ??= new MarkdownEditorProvider(this.context);
    }

    private restorePreservedLinkTargetsInRoot(root: any): boolean {
        let changed = false;
        for (const link of Array.from<any>(root.querySelectorAll('a[data-mdw-preserved-href]'))) {
            if (!link.hasAttribute('href')) {
                link.setAttribute('href', link.getAttribute('data-mdw-preserved-href'));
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
        const root = document.getElementById('inline-boundary-root');
        const namespace = this.createPlaceholderNamespace(html + (this.currentConversionDocumentText ?? ''), 'INLINE_BOUNDARY');
        const replacements: string[] = [];
        const transparent = (node: any): boolean => node?.nodeName === 'SPAN' &&
            !node.hasAttribute('data-mdw-math') && !node.hasAttribute('data-mdw-opaque-source') &&
            !node.hasAttribute('data-mdw-escaped-character');
        // Formatting delimiters, atomic nodes and line breaks interrupt syntax
        // adjacency. Only plain text and transparent spans can touch a token.
        const neighbor = (node: any, backwards: boolean): any => {
            let current = node;
            while (current && current !== root) {
                let sibling = backwards ? current.previousSibling : current.nextSibling;
                if (sibling) {
                    while (transparent(sibling) && sibling.firstChild) {
                        sibling = backwards ? sibling.lastChild : sibling.firstChild;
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
        const protect = (node: any, pattern: RegExp, replacement: (text: string) => string): void => {
            if (!node) {
                return;
            }
            node.nodeValue = node.nodeValue.replace(pattern, (text: string) => {
                const marker = `${namespace}${replacements.length}END`;
                replacements.push(replacement(text));
                return marker;
            });
        };
        for (const node of Array.from<any>(root.querySelectorAll('a,del,s,strike,span[data-mdw-math]'))) {
            if (node.closest('pre,code')) {
                continue;
            }
            if (node.nodeName === 'A') {
                protect(neighbor(node, true), /!$/, () => '\\!');
            } else if (node.hasAttribute('data-mdw-math')) {
                // The closing "$" cannot precede an ASCII digit. An entity
                // keeps the digit outside the formula without adding a space.
                if (node.getAttribute('data-mdw-math') !== 'display') {
                    protect(neighbor(node, false), /^[0-9]/, digit => `&#${digit.charCodeAt(0)};`);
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

    private rememberTrustedSourcesFromHtml(documentKey: string, html: string, documentText = ''): void {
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
            while (set.size >= MarkdownEditorProvider.maxSessionTrustedSourcesPerKind) {
                const oldest = set.values().next().value;
                if (oldest === undefined) {
                    break;
                }
                set.delete(oldest);
            }
            set.add(value);
        };
        if (hasOpaqueLike) {
            const root = createWindow(`<div id="mdw-trusted-root">${html}</div>`).document.getElementById('mdw-trusted-root');
            for (const node of Array.from<any>(root.querySelectorAll('[data-mdw-opaque-source]'))) {
                const kind = node.getAttribute('data-mdw-opaque-kind');
                const decoded = this.decodeBase64Source(node.getAttribute('data-mdw-opaque-source'));
                if (kind && decoded !== null) {
                    addBounded(entry.opaque, `${kind}:${decoded.replace(/\r\n?/g, '\n')}`);
                }
            }
            for (const node of Array.from<any>(root.querySelectorAll('[data-mdw-footnote-source]'))) {
                const decoded = this.decodeBase64Source(node.getAttribute('data-mdw-footnote-source'));
                if (decoded !== null) {
                    addBounded(entry.footnotes, decoded.replace(/\r\n?/g, '\n'));
                }
            }
            for (const node of Array.from<any>(root.querySelectorAll('[data-mdw-callout-source]'))) {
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
        const lfDocumentText = documentText.replace(/\r\n?/g, '\n');
        const normalizedDocumentText = lfDocumentText.replace(/^[ \t]+(?=$)/gm, '');
        const lfTrustedBodySource = trustedBodySource?.replace(/\r\n?/g, '\n');
        const placeholderNamespace = this.createPlaceholderNamespace(
            `${html}\n${documentText}`,
            'OPAQUE_SOURCE'
        );
        const preservedSources: Array<{ marker: string; source: string; block: boolean }> = [];
        const allowedKinds = new Set([
            'callout-source',
            'footnote-definition',
            'front-matter',
            'quote-source',
            'raw-html-block',
            'raw-html-inline',
            'reference-definition',
            'reference-image',
            'reference-link',
        ]);
        let renderedOpaqueSources: Set<string> | undefined;
        const privateAttributePattern = /\sdata-mdw-opaque-(?:kind|source)\s*=\s*(["'])[^"']*\1/gi;

        const getAttribute = (attributes: string, name: string): string | null => {
            const escapedName = this.escapeRegExp(name);
            const match = attributes.match(
                new RegExp(`(?:^|\\s)${escapedName}\\s*=\\s*(["'])([^"']*)\\1`, 'i')
            );
            return match ? match[2] : null;
        };
        const isRenderedOpaqueSource = (kind: string, lfDecoded: string): boolean => {
            if (!renderedOpaqueSources) {
                // Dequoting a blockquote or dedenting a list changes continuation
                // line prefixes. Authorize against our own rendering of the current
                // document, never arbitrary pasted metadata.
                const original = new MarkdownDocument({ getText: () => documentText } as vscode.TextDocument).toHtml();
                const root = createWindow(original).document;
                renderedOpaqueSources = new Set<string>();
                for (const node of Array.from<any>(root.querySelectorAll('[data-mdw-opaque-source]'))) {
                    const nodeKind = node.getAttribute('data-mdw-opaque-kind');
                    const nodeDecoded = this.decodeBase64Source(node.getAttribute('data-mdw-opaque-source'));
                    if (nodeKind && nodeDecoded !== null) {
                        renderedOpaqueSources.add(`${nodeKind}:${nodeDecoded.replace(/\r\n?/g, '\n')}`);
                    }
                }
            }
            return renderedOpaqueSources.has(`${kind}:${lfDecoded}`);
        };
        const decodeTrustedSource = (attributes: string): string | null => {
            const kind = getAttribute(attributes, 'data-mdw-opaque-kind');
            const encoded = getAttribute(attributes, 'data-mdw-opaque-source');
            if (!kind || !allowedKinds.has(kind)) {
                return null;
            }
            const decoded = this.decodeBase64Source(encoded);
            if (decoded === null) {
                return null;
            }
            const lfDecoded = decoded.replace(/\r\n?/g, '\n');
            if (
                !lfDocumentText.includes(lfDecoded) &&
                !normalizedDocumentText.includes(lfDecoded) &&
                !lfTrustedBodySource?.includes(lfDecoded) &&
                !sessionTrustedSources?.opaque.has(`${kind}:${lfDecoded}`) &&
                !isRenderedOpaqueSource(kind, lfDecoded)
            ) {
                return null;
            }
            return lfDecoded;
        };
        const stripPrivateAttributesFromOpeningTag = (elementHtml: string): string =>
            elementHtml.replace(/^<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/, (_tag, name, attrs) =>
                `<${name}${attrs.replace(privateAttributePattern, '')}>`);
        const preserve = (match: string, attributes: string, block: boolean): string => {
            const source = decodeTrustedSource(attributes);
            if (source === null) {
                return stripPrivateAttributesFromOpeningTag(match);
            }
            const marker = `${placeholderNamespace}${block ? 'BLOCK' : 'INLINE'}${preservedSources.length}END`;
            preservedSources.push({ marker, source, block });
            return block ? `<p>${marker}</p>` : marker;
        };

        let protectedHtml = html;
        protectedHtml = protectedHtml.replace(
            /<pre\b([^>]*)>[\s\S]*?<\/pre>/gi,
            (match, attributes) => preserve(match, attributes, true)
        );
        // Protect inner <code> opaque sources (e.g. raw inline HTML inside a link)
        // before processing enclosing <a> elements.
        protectedHtml = protectedHtml.replace(
            /<code\b([^>]*)>[\s\S]*?<\/code>/gi,
            (match, attributes) => preserve(match, attributes, false)
        );
        protectedHtml = protectedHtml.replace(
            /<a\b([^>]*)>[\s\S]*?<\/a>/gi,
            (match, attributes) => preserve(match, attributes, false)
        );
        protectedHtml = protectedHtml.replace(
            /<img\b([^>]*)\/?\s*>/gi,
            (match, attributes) => preserve(match, attributes, false)
        );

        // Unknown elements cannot opt in to source restoration simply by using
        // a private-looking attribute. Only strip inside opening HTML tags so
        // literal text and code bodies mentioning these names stay intact.
        protectedHtml = protectedHtml.replace(
            /<[a-zA-Z](?:"[^"]*"|'[^']*'|[^'">])*>/g,
            (tag) => tag.replace(privateAttributePattern, '')
        );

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
                    const trailingPattern = preserved.block && preserved.source.endsWith('\n')
                        ? '(?:\\r?\\n){0,2}'
                        : '';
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
        const root = createWindow(`<div id="callouts-root">${html}</div>`).document.getElementById('callouts-root');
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
        for (const node of Array.from<any>(root.querySelectorAll('div[data-mdw-callout="true"]'))) {
            // The recursive body conversion handles nested callouts with the
            // enclosing body's trusted source, including dequoted Markdown.
            if (!root.contains(node) || node.parentElement?.closest('[data-mdw-callout="true"], [data-mdw-footnote-definition]')) {
                continue;
            }
            const body = Array.from<any>(node.children).find(child => child.classList.contains('mdw-callout-content'));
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
            while (next?.nodeType === 3 && next.textContent.trim() === '') {
                next = next.nextSibling;
            }
            if (next && !/\n\n$/.test(source)) {
                source = source.replace(/\n*$/, '') + '\n\n';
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
        trustedPlaceholders: readonly string[] = [], sessionTrustedSources?: TrustedDocumentSources): {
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
        const preserve = (node: any, source: string, block: boolean): void => {
            const marker = `${namespace}${sources.length}END`;
            sources.push({ marker, source, block });
            const replacement = block ? domDocument.createElement('p') : domDocument.createTextNode(marker);
            if (block) {
                replacement.textContent = marker;
            }
            node.parentNode.replaceChild(replacement, node);
        };
        const documentText = document.getText();
        let converter: MarkdownEditorProvider | undefined;
        let originalRenderer: MarkdownDocument | undefined;
        const definitions = depth < MAX_EDITABLE_FOOTNOTE_DEPTH
            ? Array.from<any>(root.querySelectorAll('div[data-mdw-footnote-definition]')) : [];
        for (const node of definitions) {
            if (!root.contains(node)) {
                continue;
            }
            const label = decodeFootnoteLabel(node.getAttribute('data-mdw-footnote-definition'));
            const content = Array.from<any>(node.children).find(child => child.classList.contains('mdw-footnote-content'));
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
                trustedBodySource: definition?.label === label ? definition.content : undefined,
                trustedPlaceholders,
                sessionTrustedSources,
            };
            const markdown = converter.htmlToMarkdown(content.innerHTML, document, conversionContext);
            let source = serializeFootnoteDefinition(label, markdown);
            let nextNode = node.nextSibling;
            while (nextNode && nextNode.nodeType === 3 && nextNode.textContent.trim() === '') {
                nextNode = nextNode.nextSibling;
            }
            if (nextNode) {
                // A following paragraph must not become a lazy continuation of
                // the definition after its placeholder separators are consumed.
                source += '\n';
            }
            if (original && definition?.label === label) {
                if (definition?.label === label) {
                    const trailing = original.match(/(?:\r?\n){2,}$/)?.[0];
                    if (trailing) {
                        source = source.replace(/\n+$/, '') + trailing;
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
        for (const node of Array.from<any>(root.querySelectorAll('sup[data-mdw-footnote-ref]'))) {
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

    private htmlToClipboardMarkdown(html: string, document: vscode.TextDocument): string {
        const root = createWindow('<div id="clipboard"></div>').document.getElementById('clipboard');
        root.innerHTML = html;
        // Reference links/images must work outside this document without their
        // original reference definitions. Serialize them as inline links instead.
        root.querySelectorAll('[data-mdw-opaque-kind="reference-link"], [data-mdw-opaque-kind="reference-image"]').forEach((node: any) => {
            node.removeAttribute('data-mdw-opaque-kind');
            node.removeAttribute('data-mdw-opaque-source');
        });
        root.querySelectorAll('[data-mdw-reference-label]').forEach((node: any) => node.removeAttribute('data-mdw-reference-label'));
        root.querySelectorAll('[data-mdw-footnote-source]').forEach((node: any) => node.removeAttribute('data-mdw-footnote-source'));
        // A clipboard fragment may contain just the TOC, without its headings.
        // Export the visible links as ordinary Markdown rather than regenerating
        // an empty object from an incomplete document.
        root.querySelectorAll('div[data-mdw-toc="true"]').forEach((node: any) => {
            const list = Array.from<any>(node.children).find(child => child.tagName === 'UL');
            if (list) {
                node.replaceWith(list);
            } else {
                node.remove();
            }
        });
        return this.htmlToMarkdown(root.innerHTML, document, { depth: 0, preserveSource: false }).replace(/\r?\n$/, '');
    }

    private htmlToMarkdown(html: string, document: vscode.TextDocument, footnoteContext: MarkdownConversionContext = { depth: 0 }): string {
        html = deduplicateFootnotes(html);
        const needsNestingCheck = /<blockquote\b|data-mdw-callout=/i.test(html);
        const needsTableNormalization = /<table\b/i.test(html);
        const needsLinkTargetRestore = html.includes('data-mdw-preserved-href');
        const needsImagePathConvert = /<img\b/i.test(html);
        if (needsNestingCheck || needsTableNormalization || needsLinkTargetRestore || needsImagePathConvert) {
            const root = createWindow(`<div id="mdw-preprocess-root">${html}</div>`).document.getElementById('mdw-preprocess-root');
            if (needsNestingCheck && root.querySelector('blockquote blockquote, [data-mdw-callout="true"] [data-mdw-callout="true"]')) {
                throw new Error('Callouts cannot nest, and quotations support at most one level');
            }
            let changed = false;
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
            const getImageHardBreakHtml = (attributes: string): string => {
                const encodedPrefixMatch = String(attributes || '').match(
                    /\bdata-mdw-image-hardbreak-prefix\s*=\s*(["'])((?:[0-9a-f]{2})*)\1/i
                );
                return encodedPrefixMatch
                    ? `<br data-mdw-break-prefix="${encodedPrefixMatch[2]}">`
                    : '<br>';
            };
            this.currentListIndent = listIndent;
            (this.turndownService as any).options.bulletListMarker = unorderedListMarker;
            (this.turndownService as any).options.indent = listIndent;

            // Pre-process HTML to restore document-spelled link targets
            const sessionTrustedSources = this.getSessionTrustedSources(document, footnoteContext);
            html = this.restoreDocumentSpelledLinkTargets(html, documentText, sessionTrustedSources);
            let preservedSource = { html, restore: (value: string) => value };
            if (footnoteContext.depth === 0 && footnoteContext.preserveSource !== false) {
                const sourceText = documentText.replace(/\r\n?/g, '\n');
                const originalDocument = new MarkdownDocument(document);
                if (!this.sourceCache || this.sourceCache.text !== sourceText) {
                    this.sourceCache = { text: sourceText, html: originalDocument.toHtml() };
                }
                const cache = this.sourceCache;
                preservedSource = preserveMarkdownSource(html, sourceText, cache.html, () =>
                    cache.blocks ??= originalDocument.getSourceBlocks());
            }
            html = preservedSource.html;
            const protectedCallouts = this.protectEditableCallouts(html, document, {
                ...footnoteContext,
                sessionTrustedSources,
                trustedPlaceholders: [...(footnoteContext.trustedPlaceholders || []), ...protectedTocs.markers],
            });
            html = protectedCallouts.html;
            const protectedFootnotes = this.protectEditableFootnotes(html, document, footnoteContext.depth,
                footnoteContext.trustedBodySource, [...(footnoteContext.trustedPlaceholders || []), ...protectedTocs.markers],
                sessionTrustedSources);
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

            // Restore markdown hard break for image lines that were split into
            // separate paragraphs for stable caret navigation in the webview.
            html = html.replace(
                /<p\b([^>]*)data-mdw-image-hardbreak\s*=\s*(["'])true\2([^>]*)>\s*([\s\S]*?)\s*<\/p>\s*<p\b[^>]*>\s*([\s\S]*?)\s*<\/p>/gi,
                (match, before, _quote, after, imageSegment, trailingSegment) => {
                    const normalizedImage = (imageSegment || '').trim();
                    const normalizedTrailing = (trailingSegment || '').trim();
                    if (!normalizedImage || !/<img\b/i.test(normalizedImage)) {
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
                const trailing = content.match(/\s+$/)?.[0] || '';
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
            const emptyCodeMarkerPattern = `${this.escapeRegExp(emptyCodeMarkerPrefix)}(\\d+)${this.escapeRegExp(emptyCodeMarkerSuffix)}`;
            markdown = markdown.replace(
                new RegExp(`^([ \\t>]*)\`\`\`([^\\n]*)\\n\\1${emptyCodeMarkerPattern}\\n\\1\`\`\``, 'gm'),
                (_match, prefix: string, info: string, indexStr: string) => {
                    const fallbackLanguage = emptyCodeLanguages[Number(indexStr)] ?? '';
                    const fenceInfo = info || fallbackLanguage;
                    return `${prefix}\`\`\`${fenceInfo}\n${prefix}\n${prefix}\`\`\``;
                }
            );
            markdown = markdown.replace(new RegExp(emptyCodeMarkerPattern, 'g'), (_match, indexStr: string) => {
                const language = emptyCodeLanguages[Number(indexStr)] ?? '';
                return '```' + language + '\n\n```';
            });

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
                new RegExp(`^(\\s*)${escapedUnorderedListMarker}\\s*$`, 'gm'),
                `$1${unorderedListMarker} `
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

            markdown = this.restorePreservedEmptyListChildIndents(markdown, documentText);

            // Don't trim trailing whitespace - it may be part of code blocks
            // Just ensure we end with a single newline
            if (!markdown.endsWith('\n')) {
                markdown += '\n';
            }
            const restore = (value: string): string => {
                const restoredContent = preservedSource.restore(protectedCallouts.restore(protectedFootnotes.restore(
                    protectedOpaqueSources.restore(this.restoreFrontMatterBlocks(this.restoreDollarMathBlocks(
                        protectedFencedMarkdown.restore(value), mathBlockFenceInfo
                    ), frontMatterFenceInfo))
                )));
                return protectedTocs.restore(emphasisSerializer.restore(protectedInlineSyntax.restore(restoredContent.replace(
                    new RegExp(`${this.escapeRegExp(zeroWidthNamespace)}(200b|2060|feff)END`, 'g'),
                    (_match, characterCode) => String.fromCharCode(parseInt(characterCode, 16))
                ))));
            };
            const restoredMarkdown = footnoteContext.depth === 0 && footnoteContext.preserveSource !== false
                ? this.preserveLiteralSourceSpelling(markdown, document, restore)
                : restore(markdown);
            // Nested note conversion can carry a parent conversion's generated
            // TOC placeholder. Only those exact host-created markers may pass
            // through; the outer conversion restores and validates them later.
            this.assertNoLeakedPlaceholderMarkers(restoredMarkdown,
                documentText + '\n' + (footnoteContext.trustedPlaceholders || []).join('\n'));
            return restoredMarkdown;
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

    private normalizeLineEndingsForDocument(
        markdown: string,
        document: vscode.TextDocument
    ): string {
        const normalized = markdown.replace(/\r\n?/g, '\n');
        return document.eol === vscode.EndOfLine.CRLF
            ? normalized.replace(/\n/g, '\r\n')
            : normalized;
    }

    private getImageTooLargeMessage(): string {
        const maxMiB = MarkdownEditorProvider.maxImportedImageBytes / (1024 * 1024);
        return `Image is too large. Maximum size is ${maxMiB} MiB.`;
    }

    private assertImportedImageSize(byteLength: number): void {
        if (!Number.isSafeInteger(byteLength) || byteLength <= 0) {
            throw new ImageImportError('The image is empty or invalid.');
        }
        if (byteLength > MarkdownEditorProvider.maxImportedImageBytes) {
            throw new ImageImportError(this.getImageTooLargeMessage());
        }
    }

    private normalizeImportedImageMimeType(mimeType: string): string {
        const normalized = normalizeImageMimeType(mimeType);
        if (!normalized) {
            throw new ImageImportError('The selected image format is not supported.');
        }
        return normalized;
    }

    private getImportedImageExtension(mimeType: string): string {
        return imageExtension(mimeType);
    }

    private async assertImageSaveDirectory(directory: vscode.Uri, documentDirectory: vscode.Uri): Promise<void> {
        const relativePath = relativeUriPathWithinDirectory(directory, documentDirectory);
        if (relativePath === null) {
            throw new ImageImportError('The image save directory is invalid.');
        }

        // Inspect each child without following links. The document directory
        // itself is the user-selected boundary and may have a canonical alias.
        let component = documentDirectory;
        for (const segment of relativePath.split('/').filter(Boolean)) {
            component = vscode.Uri.joinPath(component, segment);
            if (component.scheme === 'file') {
                const stat = await fs.lstat(component.fsPath);
                if (stat.isSymbolicLink() || !stat.isDirectory()) {
                    throw new ImageImportError('The image save directory must be a directory, not a symbolic link.');
                }
            } else {
                const stat = await vscode.workspace.fs.stat(component);
                if (stat.type !== vscode.FileType.Directory) {
                    throw new ImageImportError('The image save directory must be a directory, not a symbolic link.');
                }
            }
        }
        if (!await isUriSecurelyWithinDirectory(directory, documentDirectory, (uri) => vscode.workspace.fs.stat(uri))) {
            throw new ImageImportError('The image save directory is outside the Markdown document directory.');
        }
    }

    private async ensureImageSaveDirectoryPath(directory: vscode.Uri, boundary: vscode.Uri): Promise<void> {
        const relativePath = relativeUriPathWithinDirectory(directory, boundary);
        if (relativePath === null) {
            throw new ImageImportError('The image save directory is invalid.');
        }
        await this.assertImageSaveDirectory(boundary, boundary);
        let current = boundary;
        for (const segment of relativePath.split('/').filter(Boolean)) {
            current = vscode.Uri.joinPath(current, segment);
            await this.ensureImageSaveDirectory(current, boundary);
        }
    }

    private async ensureImageSaveDirectory(directory: vscode.Uri, documentDirectory: vscode.Uri): Promise<void> {
        const relativePath = relativeUriPathWithinDirectory(directory, documentDirectory);
        if (!relativePath) {
            throw new ImageImportError('The image save directory is invalid.');
        }
        await this.assertImageSaveDirectory(directory.with({ path: path.posix.dirname(directory.path) }), documentDirectory);

        if (directory.scheme === 'file') {
            // mkdir without recursive creation cannot follow a dangling child
            // symlink. lstat also rejects links that point inside the document.
            try {
                await fs.mkdir(directory.fsPath);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
                    throw error;
                }
            }
        } else {
            try {
                await vscode.workspace.fs.stat(directory);
            } catch (error) {
                if ((error as vscode.FileSystemError).code !== 'FileNotFound') {
                    throw error;
                }
                await vscode.workspace.fs.createDirectory(directory);
            }
        }

        await this.assertImageSaveDirectory(directory, documentDirectory);
    }

    private async reserveImageSaveTarget(
        directory: vscode.Uri,
        documentFileName: string,
        extension: string,
        documentDirectory: vscode.Uri
    ): Promise<{ filename: string; imageUri: vscode.Uri; reservationKey: string; file?: fs.FileHandle }> {
        let sequence = 1;

        while (true) {
            const filename = sequence === 1
                ? `${documentFileName}.${extension}`
                : `${documentFileName}-${sequence}.${extension}`;
            sequence++;

            const imageUri = vscode.Uri.joinPath(directory, filename);
            const reservationKey = imageUri.toString();
            if (this.pendingImageSavePaths.has(reservationKey)) {
                continue;
            }
            await this.assertImageSaveDirectory(directory, documentDirectory);

            if (imageUri.scheme === 'file') {
                // Exclusive creation refuses existing files and symlinks,
                // including dangling ones, and reserves across editor instances.
                let file: fs.FileHandle;
                try {
                    file = await fs.open(imageUri.fsPath, 'wx');
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                        continue;
                    }
                    throw error;
                }
                this.pendingImageSavePaths.add(reservationKey);
                return { filename, imageUri, reservationKey, file };
            }

            // Provider stat may report a dangling link as missing. A directory
            // entry with this name is occupied regardless of its target.
            const entries = await vscode.workspace.fs.readDirectory(directory);
            if (entries.some(([name]) => name === filename)) {
                continue;
            }

            let exists = false;
            try {
                await vscode.workspace.fs.stat(imageUri);
                exists = true;
            } catch (error) {
                if ((error as vscode.FileSystemError).code !== 'FileNotFound') {
                    throw error;
                }
            }
            if (exists || this.pendingImageSavePaths.has(reservationKey)) {
                continue;
            }

            // Rechecking after the awaited stat closes the race between two image
            // imports that inspected the same missing filename concurrently.
            this.pendingImageSavePaths.add(reservationKey);
            return { filename, imageUri, reservationKey };
        }
    }

    private async saveImageBytes(
        bytes: Uint8Array,
        mimeType: string,
        document: vscode.TextDocument,
        webview: vscode.Webview,
        options: {
            insert?: boolean;
            showNotification?: boolean;
            altText?: string;
            requestId?: string;
        } = {}
    ): Promise<void> {
        this.assertImportedImageSize(bytes.byteLength);
        const normalizedMimeType = this.normalizeImportedImageMimeType(mimeType);
        if (!imageMatchesMimeType(bytes, normalizedMimeType)) {
            throw new ImageImportError('The image data does not match its declared format.');
        }
        let payloadBytes: Uint8Array = bytes;
        if (normalizedMimeType === 'image/svg+xml') {
            const sanitized = sanitizeSvgBytes(bytes);
            if (!sanitized) {
                throw new ImageImportError('The SVG image contains unsupported or unsafe markup.');
            }
            payloadBytes = sanitized;
            this.assertImportedImageSize(payloadBytes.byteLength);
        }
        const extension = this.getImportedImageExtension(normalizedMimeType);
        const documentFileName = this.getDocumentFileName(document);

        const documentDir = this.getDocumentDirectoryUri(document);
        const workspaceRoot = vscode.workspace.getWorkspaceFolder(document.uri)?.uri;
        if (vscode.workspace.isTrusted === false) {
            throw new ImageImportError('Saving images is disabled in an untrusted workspace.');
        }
        const directorySetting = vscode.workspace.getConfiguration('manulDown', document.uri)
            .get<string>('images.directory', DEFAULT_IMAGES_DIRECTORY);
        let resolvedDir;
        try {
            resolvedDir = resolveAssetDirectoryUri(document.uri, directorySetting, DEFAULT_IMAGES_DIRECTORY, workspaceRoot);
        } catch (error) {
            throw new ImageImportError(error instanceof Error ? error.message : 'The image save directory is invalid.');
        }

        await this.ensureImageSaveDirectoryPath(resolvedDir.directory, resolvedDir.boundary);

        const reservedTarget = await this.reserveImageSaveTarget(
            resolvedDir.directory,
            documentFileName,
            extension,
            resolvedDir.boundary
        );
        const { imageUri, reservationKey, file } = reservedTarget;

        try {
            if (file) {
                await file.writeFile(payloadBytes);
            } else {
                await this.assertImageSaveDirectory(resolvedDir.directory, resolvedDir.boundary);
                await vscode.workspace.fs.writeFile(imageUri, payloadBytes);
            }

            const relativePath = relativeUriPath(documentDir, imageUri);
            const markdownPath = encodeMarkdownRelativePath(relativePath).replace(/^\.\//, '');
            const altText = typeof options.altText === 'string' && options.altText !== ''
                ? options.altText
                : 'image';

            if (options.insert !== false) {
                void webview.postMessage({
                    type: 'insertImage',
                    requestId: options.requestId,
                    markdown: `![${this.escapeMarkdownImageAltText(altText)}](${markdownPath})`,
                    markdownPath,
                    src: `data:${normalizedMimeType};base64,${Buffer.from(payloadBytes).toString('base64')}`,
                    alt: altText
                });
                void webview.postMessage({ type: 'requestSync' });
            } else if (options.showNotification) {
                void vscode.window.showInformationMessage(`Image saved: ${relativePath}`);
            }
        } finally {
            this.pendingImageSavePaths.delete(reservationKey);
            await file?.close();
        }
    }

    private async pickImageForInsertion(
        document: vscode.TextDocument,
        webview: vscode.Webview,
        requestId: string
    ): Promise<void> {
        if (!MarkdownEditorProvider.imageInsertionRequestIdPattern.test(requestId)) {
            return;
        }
        if (this.imagePickerOpen) {
            void webview.postMessage({ type: 'imageInsertFailed', requestId });
            return;
        }

        this.imagePickerOpen = true;
        let inserted = false;
        try {
            if (vscode.workspace.isTrusted === false) {
                throw new ImageImportError('Saving images is disabled in an untrusted workspace.');
            }
            const selected = await vscode.window.showOpenDialog({
                title: 'Insert Image',
                openLabel: 'Insert Image',
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                defaultUri: this.getDocumentDirectoryUri(document),
                filters: {
                    images: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico', 'heic', 'heif', 'tif', 'tiff']
                }
            });
            const imageUri = selected?.[0];
            if (!imageUri) {
                return;
            }

            const sourceStat = await vscode.workspace.fs.stat(imageUri);
            this.assertImportedImageSize(sourceStat.size);
            const bytes = await vscode.workspace.fs.readFile(imageUri);
            await this.saveImageBytes(bytes, this.getImageMimeTypeFromPath(imageUri.path), document, webview, {
                requestId,
                altText: path.posix.parse(imageUri.path).name || 'image'
            });
            inserted = true;
        } catch (error) {
            const message = error instanceof ImageImportError ? error.message : 'Failed to insert selected image.';
            void vscode.window.showErrorMessage(message);
        } finally {
            this.imagePickerOpen = false;
            if (!inserted) {
                void webview.postMessage({ type: 'imageInsertFailed', requestId });
            }
        }
    }

    private async saveImageFromDataUrl(
        dataUrl: string,
        mimeType: string,
        document: vscode.TextDocument,
        webview: vscode.Webview,
        options: {
            insert?: boolean;
            showNotification?: boolean;
            altText?: string;
            requestId?: string;
        } = {}
    ): Promise<boolean> {
        try {
            const decoded = decodeImageDataUrl(dataUrl, mimeType, MarkdownEditorProvider.maxImportedImageBytes);
            if ('error' in decoded) {
                if (decoded.error === 'too-large') {
                    throw new ImageImportError(this.getImageTooLargeMessage());
                }
                if (decoded.error === 'unsupported') {
                    throw new ImageImportError('The selected image format is not supported.');
                }
                throw new ImageImportError('Invalid image data URL.');
            }

            this.assertImportedImageSize(decoded.bytes.byteLength);
            await this.saveImageBytes(decoded.bytes, decoded.mimeType, document, webview, options);
            return true;
        } catch (error) {
            console.error('[saveImageFromDataUrl] Error saving image:', error);
            if (options.insert !== false && options.requestId) {
                void webview.postMessage({
                    type: 'imageInsertFailed',
                    requestId: options.requestId
                });
            }
            const message = error instanceof ImageImportError
                ? error.message
                : 'Failed to save image.';
            void vscode.window.showErrorMessage(message);
            return false;
        }
    }

    private getStrictImageMimeTypeFromPath(pathLike: string, isFilePath = false): string | null {
        const normalized = isFilePath
            ? (pathLike || '').toLowerCase()
            : (pathLike || '').split('#')[0].split('?')[0].toLowerCase();

        if (normalized.endsWith('.png')) {
            return 'image/png';
        }
        if (normalized.endsWith('.jpg') || normalized.endsWith('.jpeg')) {
            return 'image/jpeg';
        }
        if (normalized.endsWith('.gif')) {
            return 'image/gif';
        }
        if (normalized.endsWith('.bmp')) {
            return 'image/bmp';
        }
        if (normalized.endsWith('.webp')) {
            return 'image/webp';
        }
        if (normalized.endsWith('.svg')) {
            return 'image/svg+xml';
        }
        if (normalized.endsWith('.avif')) {
            return 'image/avif';
        }
        if (normalized.endsWith('.ico')) {
            return 'image/x-icon';
        }
        if (normalized.endsWith('.heic')) {
            return 'image/heic';
        }
        if (normalized.endsWith('.heif')) {
            return 'image/heif';
        }
        if (normalized.endsWith('.tif') || normalized.endsWith('.tiff')) {
            return 'image/tiff';
        }

        return null;
    }

    private getImageMimeTypeFromPath(pathLike: string): string {
        return this.getStrictImageMimeTypeFromPath(pathLike) ?? 'image/png';
    }

    private escapeMarkdownImageAltText(altText: string): string {
        return String(altText || '')
            .replace(/\\/g, '\\\\')
            .replace(/\]/g, '\\]');
    }

    private getDocumentFileName(document: vscode.TextDocument): string {
        const parsed = path.posix.parse(document.uri.path);
        return parsed.name || 'document';
    }

    private getDocumentDirectoryUri(document: vscode.TextDocument): vscode.Uri {
        return document.uri.with({ path: path.posix.dirname(document.uri.path) });
    }

    private resolveImageSourceUri(sourceText: string, document: vscode.TextDocument): vscode.Uri {
        const normalized = sourceText.trim();

        if (path.win32.isAbsolute(normalized) && !normalized.startsWith('/')) {
            return vscode.Uri.file(normalized);
        }

        if (path.posix.isAbsolute(normalized)) {
            if (document.uri.scheme !== 'file') {
                return document.uri.with({ path: path.posix.normalize(normalized) });
            }
            return vscode.Uri.file(normalized);
        }

        if (/^[a-z][a-z0-9+.-]*:/i.test(normalized)) {
            return vscode.Uri.parse(normalized);
        }

        return vscode.Uri.joinPath(this.getDocumentDirectoryUri(document), normalized);
    }

    private getCachedLocalImage(key: string, mtime: number, size: number): string | null {
        const entry = this.localImageCache.get(key);
        if (!entry) {
            return null;
        }
        if (entry.mtime !== mtime || entry.size !== size) {
            this.localImageCache.delete(key);
            this.localImageCacheBytes = Math.max(0, this.localImageCacheBytes - entry.approxBytes);
            return null;
        }
        this.localImageCache.delete(key);
        this.localImageCache.set(key, entry);
        return entry.dataUrl;
    }

    private setCachedLocalImage(key: string, mtime: number, size: number, dataUrl: string): void {
        const approxBytes = dataUrl.length;
        if (approxBytes > MarkdownEditorProvider.maxLocalImageCacheBytes) {
            return;
        }
        const existing = this.localImageCache.get(key);
        if (existing) {
            this.localImageCache.delete(key);
            this.localImageCacheBytes = Math.max(0, this.localImageCacheBytes - existing.approxBytes);
        }
        while (
            this.localImageCache.size >= MarkdownEditorProvider.maxLocalImageCacheEntries ||
            (this.localImageCacheBytes + approxBytes > MarkdownEditorProvider.maxLocalImageCacheBytes && this.localImageCache.size > 0)
        ) {
            const oldest = this.localImageCache.keys().next().value;
            if (oldest === undefined) { break; }
            const removed = this.localImageCache.get(oldest);
            this.localImageCache.delete(oldest);
            if (removed) {
                this.localImageCacheBytes = Math.max(0, this.localImageCacheBytes - removed.approxBytes);
            }
        }
        this.localImageCache.set(key, { mtime, size, dataUrl, approxBytes });
        this.localImageCacheBytes += approxBytes;
    }

    private getCachedRemoteImage(key: string): string | null {
        const entry = this.remoteImageCache.get(key);
        if (!entry) {
            return null;
        }
        if (Date.now() > entry.expiresAt) {
            this.remoteImageCache.delete(key);
            this.remoteImageCacheBytes = Math.max(0, this.remoteImageCacheBytes - entry.approxBytes);
            return null;
        }
        this.remoteImageCache.delete(key);
        this.remoteImageCache.set(key, entry);
        return entry.dataUrl;
    }

    private setCachedRemoteImage(key: string, dataUrl: string): void {
        const approxBytes = dataUrl.length;
        if (approxBytes > MarkdownEditorProvider.maxRemoteImageCacheBytes) {
            return;
        }
        const existing = this.remoteImageCache.get(key);
        if (existing) {
            this.remoteImageCache.delete(key);
            this.remoteImageCacheBytes = Math.max(0, this.remoteImageCacheBytes - existing.approxBytes);
        }
        while (
            this.remoteImageCache.size >= MarkdownEditorProvider.maxRemoteImageCacheEntries ||
            (this.remoteImageCacheBytes + approxBytes > MarkdownEditorProvider.maxRemoteImageCacheBytes && this.remoteImageCache.size > 0)
        ) {
            const oldest = this.remoteImageCache.keys().next().value;
            if (oldest === undefined) { break; }
            const removed = this.remoteImageCache.get(oldest);
            this.remoteImageCache.delete(oldest);
            if (removed) {
                this.remoteImageCacheBytes = Math.max(0, this.remoteImageCacheBytes - removed.approxBytes);
            }
        }
        this.remoteImageCache.set(key, {
            expiresAt: Date.now() + MarkdownEditorProvider.remoteImageCacheTtlMs,
            dataUrl,
            approxBytes,
        });
        this.remoteImageCacheBytes += approxBytes;
    }

    private async resolveRemoteExportImage(source: string): Promise<string | null> {
        if (!this.getBooleanSetting('security.allowRemoteImages', false) || !/^https:\/\//i.test(source)) {
            return null;
        }
        const cached = this.getCachedRemoteImage(source);
        if (cached) {
            return cached;
        }
        const pending = this.inFlightRemoteImages.get(source);
        if (pending) {
            return pending;
        }
        const task = (async (): Promise<string | null> => {
            const fetched = await this.fetchRemoteImage(source, true);
            const rawMime = fetched.mimeType || this.getImageMimeTypeFromPath(source);
            const normalizedMime = normalizeImageMimeType(rawMime);
            if (!normalizedMime || !imageMatchesMimeType(fetched.bytes, normalizedMime)) {
                return null;
            }
            let payloadBytes: Uint8Array = fetched.bytes;
            if (normalizedMime === 'image/svg+xml') {
                const sanitized = sanitizeSvgBytes(fetched.bytes);
                if (!sanitized) {
                    return null;
                }
                payloadBytes = sanitized;
            }
            const dataUrl = `data:${normalizedMime};base64,${Buffer.from(payloadBytes).toString('base64')}`;
            this.setCachedRemoteImage(source, dataUrl);
            return dataUrl;
        })();
        this.inFlightRemoteImages.set(source, task);
        try {
            return await task;
        } finally {
            if (this.inFlightRemoteImages.get(source) === task) {
                this.inFlightRemoteImages.delete(source);
            }
        }
    }

    private resolveRemoteHostAddresses(hostname: string): Promise<string[]> {
        return defaultResolveRemoteHostAddresses(hostname);
    }

    private sendRemoteImageRequest(
        url: URL,
        resolvedAddresses: readonly string[],
        signal: AbortSignal
    ): Promise<{
        ok: boolean;
        status: number;
        statusText: string;
        headers: { get(name: string): string | null };
        body: AsyncIterable<Uint8Array>;
        cancel: () => Promise<void>;
    }> {
        return new Promise((resolve, reject) => {
            const protocol = url.protocol.toLowerCase();
            if (protocol !== 'https:' && protocol !== 'http:') {
                reject(new ImageImportError('Only HTTPS image URLs are allowed.'));
                return;
            }
            const transport = protocol === 'https:' ? https : http;
            const cleanHost = url.hostname.replace(/^\[|\]$/g, '');
            const pinnedLookup = createPinnedRemoteImageLookup(url.hostname, resolvedAddresses);
            const requestOptions: https.RequestOptions = {
                method: 'GET',
                headers: {
                    accept: 'image/*,*/*;q=0.8',
                },
                lookup: pinnedLookup,
                agent: false,
                signal,
            };
            if (protocol === 'https:' && net.isIP(cleanHost) === 0) {
                requestOptions.servername = cleanHost;
            }
            let settled = false;
            const req = transport.request(url, requestOptions, (res) => {
                if (settled) {
                    res.destroy();
                    return;
                }
                settled = true;
                const status = res.statusCode ?? 0;
                const statusText = res.statusMessage ?? '';
                const cancel = async (): Promise<void> => {
                    if (!res.destroyed) {
                        res.destroy();
                    }
                    if (!req.destroyed) {
                        req.destroy();
                    }
                };
                resolve({
                    ok: status >= 200 && status < 300,
                    status,
                    statusText,
                    headers: {
                        get(name: string): string | null {
                            const raw = res.headers[String(name).toLowerCase()];
                            if (Array.isArray(raw)) {
                                return raw.join(', ');
                            }
                            return typeof raw === 'string' ? raw : null;
                        },
                    },
                    body: res,
                    cancel,
                });
            });
            req.on('error', (error) => {
                if (!settled) {
                    settled = true;
                    reject(error);
                }
            });
            req.end();
        });
    }

    private async fetchRemoteImage(
        sourceUri: vscode.Uri | string,
        httpsOnly = true
    ): Promise<{ bytes: Uint8Array; mimeType: string | null }> {
        const rawUrl = typeof sourceUri === 'string'
            ? sourceUri
            : sourceUri.toString(true);
        let currentUrl: URL;
        let currentAddresses: string[];
        try {
            currentUrl = validateRemoteImageUrl(rawUrl, { httpsOnly });
            currentAddresses = await assertSafeRemoteImageHost(
                currentUrl,
                host => this.resolveRemoteHostAddresses(host)
            );
        } catch (error) {
            throw new ImageImportError(error instanceof Error ? error.message : 'Blocked remote image URL.');
        }

        const controller = new AbortController();
        let timedOut = false;
        const timeout = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, MarkdownEditorProvider.remoteImageTimeoutMs);

        let activeResponse: { cancel: () => Promise<void> } | null = null;
        const releaseResponse = async (response: { cancel: () => Promise<void> } | null): Promise<void> => {
            if (!response) {
                return;
            }
            await response.cancel().catch(() => {});
            if (activeResponse === response) {
                activeResponse = null;
            }
        };

        try {
            let response = await this.sendRemoteImageRequest(currentUrl, currentAddresses, controller.signal);
            activeResponse = response;
            for (let redirects = 0; [301, 302, 303, 307, 308].includes(response.status); redirects++) {
                const location = response.headers.get('location');
                if (!location || redirects >= 5) {
                    await releaseResponse(response);
                    throw new ImageImportError('The remote image has too many redirects.');
                }
                const nextRaw = new URL(location, currentUrl).href;
                const hopHttpsOnly = httpsOnly || currentUrl.protocol === 'https:';
                let nextUrl: URL;
                let nextAddresses: string[];
                try {
                    nextUrl = validateRemoteImageUrl(nextRaw, { httpsOnly: hopHttpsOnly });
                    nextAddresses = await assertSafeRemoteImageHost(
                        nextUrl,
                        host => this.resolveRemoteHostAddresses(host)
                    );
                } catch (error) {
                    await releaseResponse(response);
                    throw new ImageImportError(
                        error instanceof Error ? error.message : 'Blocked remote image redirect.'
                    );
                }
                await releaseResponse(response);
                currentUrl = nextUrl;
                currentAddresses = nextAddresses;
                response = await this.sendRemoteImageRequest(currentUrl, currentAddresses, controller.signal);
                activeResponse = response;
            }

            if (!response.ok) {
                await releaseResponse(response);
                throw new Error(`Request failed: ${response.status} ${response.statusText}`);
            }

            const contentTypeHeader = response.headers.get('content-type');
            const mimeType = contentTypeHeader
                ? contentTypeHeader.split(';')[0].trim().toLowerCase()
                : '';

            if (mimeType && !mimeType.startsWith('image/')) {
                await releaseResponse(response);
                throw new ImageImportError(`The downloaded file is not an image (${mimeType}).`);
            }

            const contentLengthHeader = response.headers.get('content-length');
            if (contentLengthHeader && /^\d+$/.test(contentLengthHeader.trim())) {
                const contentLength = Number(contentLengthHeader);
                if (contentLength > MarkdownEditorProvider.maxImportedImageBytes) {
                    controller.abort();
                    await releaseResponse(response);
                    throw new ImageImportError(this.getImageTooLargeMessage());
                }
            }

            const chunks: Uint8Array[] = [];
            let totalBytes = 0;
            if (response.body && typeof (response.body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
                for await (const rawChunk of response.body) {
                    if (!rawChunk || rawChunk.byteLength === 0) {
                        continue;
                    }
                    const chunk = rawChunk instanceof Uint8Array
                        ? rawChunk
                        : new Uint8Array(rawChunk);
                    totalBytes += chunk.byteLength;
                    if (totalBytes > MarkdownEditorProvider.maxImportedImageBytes) {
                        controller.abort();
                        await releaseResponse(response);
                        throw new ImageImportError(this.getImageTooLargeMessage());
                    }
                    chunks.push(chunk);
                }
            } else {
                await releaseResponse(response);
                throw new ImageImportError(
                    'The remote image response cannot be read with a safe size limit.'
                );
            }

            const bytes = new Uint8Array(totalBytes);
            let offset = 0;
            for (const chunk of chunks) {
                bytes.set(chunk, offset);
                offset += chunk.byteLength;
            }

            this.assertImportedImageSize(bytes.byteLength);
            activeResponse = null;
            return {
                bytes,
                mimeType: mimeType || null
            };
        } catch (error) {
            await releaseResponse(activeResponse);
            if (timedOut) {
                const seconds = MarkdownEditorProvider.remoteImageTimeoutMs / 1000;
                throw new ImageImportError(
                    `Remote image download timed out after ${seconds} seconds.`
                );
            }
            throw error;
        } finally {
            clearTimeout(timeout);
        }
    }

    private async saveImageFromUri(
        imageUriText: string,
        document: vscode.TextDocument,
        webview: vscode.Webview,
        options: {
            altText?: string;
            requestId?: string;
        } = {}
    ): Promise<void> {
        try {
            if (!imageUriText || typeof imageUriText !== 'string') {
                throw new Error('Invalid image URI');
            }

            const raw = imageUriText.trim();
            if (!raw) {
                throw new Error('Empty image URI');
            }

            if (/^data:image\//i.test(raw)) {
                await this.saveImageFromDataUrl(
                    raw,
                    '',
                    document,
                    webview,
                    {
                        insert: true,
                        showNotification: false,
                        altText: options.altText,
                        requestId: options.requestId
                    }
                );
                return;
            }

            const allowRemoteImageImport = this.getBooleanSetting('security.allowRemoteImageImport', false);

            const sourceUri = this.resolveImageSourceUri(raw, document);
            if (sourceUri.scheme === 'http') {
                throw new ImageImportError('Only HTTPS image URLs are allowed.');
            }
            if (sourceUri.scheme !== 'https') {
                throw new ImageImportError('Local image URLs cannot be imported. Drop an image file or use Insert Image.');
            }
            if (!allowRemoteImageImport) {
                throw new Error('Remote image import is disabled.');
            }
            if (vscode.workspace.isTrusted === false) {
                throw new ImageImportError('Saving images is disabled in an untrusted workspace.');
            }
            const remoteImage = await this.fetchRemoteImage(raw, true);
            const mimeType = remoteImage.mimeType || this.getImageMimeTypeFromPath(sourceUri.path);

            await this.saveImageBytes(
                remoteImage.bytes,
                mimeType,
                document,
                webview,
                {
                    insert: true,
                    showNotification: false,
                    altText: options.altText,
                    requestId: options.requestId
                }
            );
        } catch (error) {
            console.error('[saveImageFromUri] Error saving image from URI:', error);
            if (options.requestId) {
                void webview.postMessage({
                    type: 'imageInsertFailed',
                    requestId: options.requestId
                });
            }
            const message = error instanceof ImageImportError
                ? error.message
                : 'Failed to save dropped image.';
            void vscode.window.showErrorMessage(message);
        }
    }

    private async resolveLinkOpenTarget(rawUrl: string, document: vscode.TextDocument): Promise<LinkOpenTarget> {
        const invalid: LinkOpenTarget = { uri: null, message: 'This link is invalid or uses an unsupported URL scheme.' };
        const unavailable: LinkOpenTarget = { uri: null, message: 'This file does not exist or cannot be accessed.' };
        const fileLinksDisabled: LinkOpenTarget = {
            uri: null,
            message: 'Opening file:// links is disabled. Enable ManulDown › Security: Allow File Links in User Settings to open them.',
        };
        const outsideWorkspace: LinkOpenTarget = {
            uri: null,
            message: 'Opening files outside the current workspace folder is blocked.' + (document.uri.scheme === 'file'
                ? ' To allow local files outside the project, enable ManulDown › Security: Allow File Links in User Settings.' : ''),
        };
        if (!rawUrl || rawUrl !== rawUrl.trim() || rawUrl.length > 4096 ||
            /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\s\\]/u.test(rawUrl)) {
            return invalid;
        }
        try {
            const decodedUrl = decodeURIComponent(rawUrl);
            if (/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\\]/u.test(decodedUrl)) {
                return invalid;
            }
            const externalHref = normalizeExternalLinkHref(rawUrl);
            if (externalHref) {
                return { uri: vscode.Uri.parse(externalHref), external: true };
            }

            const allowFileLinks = this.getBooleanSetting('security.allowFileLinks', false);
            if (/^file:/i.test(rawUrl)) {
                if (!allowFileLinks) {
                    return fileLinksDisabled;
                }
                const uri = vscode.Uri.parse(rawUrl);
                if (uri.scheme !== 'file' || isUnsafeFileUri(uri)) {
                    return invalid;
                }
                try {
                    await vscode.workspace.fs.stat(uri.with({ fragment: '' }));
                } catch {
                    return unavailable;
                }
                return { uri, external: false };
            }
            if (/^[a-z][a-z0-9+.-]*:/i.test(rawUrl) || rawUrl.startsWith('#')) {
                return invalid;
            }
            const fragmentIndex = rawUrl.indexOf('#');
            const rawPath = fragmentIndex >= 0 ? rawUrl.slice(0, fragmentIndex) : rawUrl;
            const fragment = fragmentIndex >= 0 ? rawUrl.slice(fragmentIndex + 1) : '';
            const decodedPath = decodeURIComponent(rawPath);
            if (
                !decodedPath ||
                rawPath.startsWith('//') ||
                decodedPath.startsWith('//') ||
                decodedPath.includes('\\') ||
                (/^[a-z][a-z0-9+.-]*:/i.test(decodedPath) &&
                    !(path.win32.isAbsolute(decodedPath) && !decodedPath.startsWith('/')))
            ) {
                return invalid;
            }
            const isHomeRelativePath = decodedPath === '~' || decodedPath.startsWith('~/');
            if (isHomeRelativePath && document.uri.scheme !== 'file') {
                return {
                    uri: null,
                    message: 'Home-relative paths (~/…) are supported in local Markdown files. Use a path in the remote workspace for this document.',
                };
            }
            // Expand only the leading home-directory shorthand. Explicit
            // relative paths such as ./~/notes.md keep their literal meaning.
            const target = isHomeRelativePath
                ? vscode.Uri.file(path.join(os.homedir(), decodedPath === '~' ? '' : decodedPath.slice(2)))
                : this.resolveImageSourceUri(decodedPath, document);
            const uri = target.with({ fragment });
            if (isUnsafeFileUri(uri)) {
                return invalid;
            }
            const targetsDocumentFileSystem = uri.scheme === document.uri.scheme &&
                uri.authority === document.uri.authority;
            const isOptInLocalFileTarget = allowFileLinks && uri.scheme === 'file';
            if (!targetsDocumentFileSystem && !isOptInLocalFileTarget) {
                return invalid;
            }

            const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
            const isLexicallyInside = targetsDocumentFileSystem && !!workspaceFolder &&
                isUriLexicallyWithinDirectory(uri, workspaceFolder.uri);
            if (!isLexicallyInside && !isOptInLocalFileTarget) {
                return outsideWorkspace;
            }
            try {
                await vscode.workspace.fs.stat(uri.with({ fragment: '' }));
            } catch {
                return unavailable;
            }
            const isInsideWorkspace = isLexicallyInside && !!workspaceFolder &&
                await isUriSecurelyWithinDirectory(
                    uri.with({ fragment: '' }), workspaceFolder.uri,
                    componentUri => vscode.workspace.fs.stat(componentUri)
                );
            if (!isInsideWorkspace && !isOptInLocalFileTarget) {
                return document.uri.scheme === 'file' ? outsideWorkspace : {
                    uri: null, message: 'This path is outside the current workspace folder or passes through a symbolic link.',
                };
            }
            return { uri, external: false };
        } catch {
            return invalid;
        }
    }

    private async openImageFile(imageSrc: string, document: vscode.TextDocument): Promise<void> {
        try {
            const trimmedSrc = String(imageSrc || '').trim();
            if (!trimmedSrc) {
                return;
            }

            // Skip data URIs
            if (/^data:/i.test(trimmedSrc)) {
                vscode.window.showInformationMessage('Data URI images cannot be opened directly. Save the image as a file first.');
                return;
            }

            let imageUri: vscode.Uri;

            // Check if it's a webview URI (match scheme/host only, never arbitrary path substrings).
            const isWebviewResource = (() => {
                try {
                    const parsed = new URL(trimmedSrc);
                    const protocol = parsed.protocol.toLowerCase();
                    if (protocol === 'vscode-resource:' || protocol === 'vscode-webview-resource:') {
                        return true;
                    }
                    const host = parsed.hostname.toLowerCase();
                    return (protocol === 'https:' || protocol === 'http:') && (
                        host === 'vscode-cdn.net' ||
                        host.endsWith('.vscode-cdn.net') ||
                        host.endsWith('.vscode-resource.vscode-cdn.net')
                    );
                } catch {
                    return false;
                }
            })();
            if (isWebviewResource) {
                // Webview resource URLs are display-only capabilities. Never infer a
                // local filesystem path from URL text supplied by document content.
                vscode.window.showErrorMessage('The original image path is unavailable. Reload the ManulDown editor and try again.');
                return;
            } else if (/^https?:\/\//i.test(trimmedSrc)) {
                const safeExternalHref = normalizeExternalLinkHref(trimmedSrc);
                if (!safeExternalHref) {
                    vscode.window.showErrorMessage('Opening unsafe external image links is blocked.');
                    return;
                }
                await vscode.env.openExternal(vscode.Uri.parse(safeExternalHref));
                return;
            } else {
                // Markdown paths are URL-encoded, while Uri.joinPath expects
                // filesystem text. URI schemes are already decoded by Uri.parse.
                let imagePath = trimmedSrc;
                const hadExplicitScheme = /^[a-z][a-z0-9+.-]*:/i.test(imagePath) && !path.win32.isAbsolute(imagePath);
                if (!hadExplicitScheme) {
                    if (imagePath.startsWith('//') || imagePath.startsWith('\\\\')) {
                        vscode.window.showErrorMessage('Opening images from network share paths is blocked.');
                        return;
                    }
                    const suffixIndex = imagePath.search(/[?#]/);
                    if (suffixIndex >= 0) {
                        imagePath = imagePath.slice(0, suffixIndex);
                    }
                    try {
                        imagePath = decodeURIComponent(imagePath);
                    } catch {
                        // Preserve literal percent signs in unencoded paths.
                    }
                    if (!imagePath || imagePath.startsWith('//') || imagePath.startsWith('\\\\') ||
                        (imagePath.includes('\\') && !(process.platform === 'win32' && /^[a-z]:\\/i.test(imagePath))) ||
                        (/^[a-z][a-z0-9+.-]*:/i.test(imagePath) && !path.win32.isAbsolute(imagePath))) {
                        vscode.window.showErrorMessage('Opening images with unsafe or encoded URI paths is blocked.');
                        return;
                    }
                }
                imageUri = this.resolveImageSourceUri(imagePath, document);
                if (hadExplicitScheme) {
                    imageUri = imageUri.with({ query: '', fragment: '' });
                }
                if (isUnsafeFileUri(imageUri)) {
                    vscode.window.showErrorMessage('Opening images from network share paths is blocked.');
                    return;
                }
            }

            const allowFileLinks = this.getBooleanSetting('security.allowFileLinks', false);
            const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
            const allowedRoot = workspaceFolder?.uri ?? this.getDocumentDirectoryUri(document);
            const isInsideWorkspace = await isUriSecurelyWithinDirectory(
                imageUri,
                allowedRoot,
                (componentUri) => vscode.workspace.fs.stat(componentUri)
            );
            if (!isInsideWorkspace) {
                if (!allowFileLinks || imageUri.scheme !== 'file') {
                    vscode.window.showErrorMessage(
                        'Opening images outside the current workspace folder is blocked.'
                    );
                    return;
                }
            }

            // Check if file exists
            try {
                await vscode.workspace.fs.stat(imageUri);
            } catch (statError) {
                console.error('[openImageFile] File does not exist:', imageUri.fsPath);
                vscode.window.showErrorMessage(`Image file not found: ${imageUri.fsPath}`);
                return;
            }

            // Open the image file with imagePreview.previewEditor command for better image viewing
            // This opens the image in a preview tab instead of as a binary file
            await vscode.commands.executeCommand('vscode.open', imageUri, {
                viewColumn: vscode.ViewColumn.Active,
                preview: true
            });
        } catch (error) {
            console.error('[openImageFile] Error opening image file:', error);
            vscode.window.showErrorMessage(`Failed to open image file: ${imageSrc}`);
        }
    }

    private normalizeTableGridInRoot(root: any): boolean {
        let changed = false;
        for (const table of Array.from<any>(root.querySelectorAll('table'))) {
            const rows = Array.from<any>(table.rows);
            const width = rows.reduce((max, row) => Math.max(max, row.cells.length), 0);
            if (!rows.length || rows.every(row => row.cells.length === width &&
                Array.from<any>(row.cells).every(cell => cell.colSpan === 1 && cell.rowSpan === 1))) {continue;}
            const layout = (expand: boolean): (any | null)[][] | null => {
                const grid: (any | null)[][] = rows.map(() => []);
                let occupied = 0;
                for (let r = 0; r < rows.length; r++) {
                    let column = 0;
                    for (const cell of Array.from<any>(rows[r].cells)) {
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

    private async resolveImageSrcForWebview(
        imageSrc: string,
        document: vscode.TextDocument,
        _webview: vscode.Webview
    ): Promise<string | null> {
        try {
            if (!imageSrc || typeof imageSrc !== 'string') {
                return null;
            }

            const rawSrc = imageSrc.trim();
            if (!rawSrc) {
                return null;
            }

            // Validate data:image/* URLs (including SVG sanitization) before
            // returning them to the Webview or embedding them in exports.
            if (/^data:/i.test(rawSrc)) {
                const decoded = decodeImageDataUrl(rawSrc, '', MarkdownEditorProvider.maxImportedImageBytes);
                if ('error' in decoded || !imageMatchesMimeType(decoded.bytes, decoded.mimeType)) {
                    return null;
                }
                if (decoded.mimeType === 'image/svg+xml') {
                    const sanitized = sanitizeSvgBytes(decoded.bytes);
                    if (!sanitized) {
                        return null;
                    }
                    if (Buffer.compare(sanitized, decoded.bytes) === 0) {
                        return rawSrc;
                    }
                    return `data:image/svg+xml;base64,${Buffer.from(sanitized).toString('base64')}`;
                }
                return rawSrc;
            }

            if (/^https?:\/\//i.test(rawSrc)) {
                if (!this.getBooleanSetting('security.allowRemoteImages', false) || !/^https:\/\//i.test(rawSrc)) {
                    return null;
                }
                try {
                    validateRemoteImageUrl(rawSrc, { httpsOnly: true });
                    return await this.resolveRemoteExportImage(rawSrc);
                } catch {
                    return null;
                }
            }

            const suffixIndex = rawSrc.search(/[?#]/);
            const pathWithoutSuffix = suffixIndex >= 0 ? rawSrc.slice(0, suffixIndex) : rawSrc;
            let decodedSrc = pathWithoutSuffix;
            try {
                decodedSrc = decodeURIComponent(decodedSrc);
            } catch {
                // Use the original value when decode fails.
            }
            if (!decodedSrc) {
                return null;
            }

            // Reject percent-encoded schemes (e.g. %68ttps://, %64ata:, file:) or backslashes
            // that could traverse outside the workspace on Windows or remote Windows hosts.
            if (
                (decodedSrc.includes('\\') && !(process.platform === 'win32' && /^[a-z]:\\/i.test(decodedSrc))) ||
                (/^[a-z][a-z0-9+.-]*:/i.test(decodedSrc) &&
                    !(path.win32.isAbsolute(decodedSrc) && !decodedSrc.startsWith('/')))
            ) {
                return null;
            }

            let sourceUri = this.resolveImageSourceUri(decodedSrc, document);
            if (isUnsafeFileUri(sourceUri)) { return null; }
            let root = vscode.workspace.getWorkspaceFolder(document.uri)?.uri || this.getDocumentDirectoryUri(document);
            if (!isUriLexicallyWithinDirectory(sourceUri, root)) {return null;}
            if (sourceUri.scheme === 'file') {
                const [sourcePath, rootPath] = await Promise.all([fs.realpath(sourceUri.fsPath), fs.realpath(root.fsPath)]);
                sourceUri = vscode.Uri.file(sourcePath);
                root = vscode.Uri.file(rootPath);
            }
            if (!await isUriSecurelyWithinDirectory(sourceUri, root, uri => vscode.workspace.fs.stat(uri))) {return null;}
            const mime = this.getStrictImageMimeTypeFromPath(sourceUri.path, true);
            if (!mime) {return null;}
            const stat = await vscode.workspace.fs.stat(sourceUri);
            if ((stat.type & vscode.FileType.Directory) !== 0) {return null;}
            this.assertImportedImageSize(stat.size);
            const cacheKey = sourceUri.toString();
            const cachedDataUrl = this.getCachedLocalImage(cacheKey, stat.mtime, stat.size);
            if (cachedDataUrl) {
                return cachedDataUrl;
            }
            const bytes = await vscode.workspace.fs.readFile(sourceUri);
            this.assertImportedImageSize(bytes.byteLength);
            if (!imageMatchesMimeType(bytes, mime)) {return null;}
            let payloadBytes: Uint8Array = bytes;
            if (mime === 'image/svg+xml') {
                const sanitized = sanitizeSvgBytes(bytes);
                if (!sanitized) {return null;}
                payloadBytes = sanitized;
            }
            const dataUrl = `data:${mime};base64,${Buffer.from(payloadBytes).toString('base64')}`;
            this.setCachedLocalImage(cacheKey, stat.mtime, stat.size, dataUrl);
            return dataUrl;
        } catch (error) {
            console.error('[resolveImageSrcForWebview] Error resolving image src:', error);
            return null;
        }
    }

    private convertWebviewUrisToRelativePathsInRoot(root: any, document: vscode.TextDocument): boolean {
        let changed = false;
        for (const image of Array.from<any>(root.querySelectorAll('img'))) {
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
            const directory = this.getDocumentDirectoryUri(document).fsPath;
            let relative = path.relative(directory, src).replace(/\\/g, '/');
            if (!relative || relative.startsWith('..')) { relative = src.replace(/\\/g, '/'); }
            image.setAttribute('src', relative);
            changed = true;
        }
        return changed;
    }

    // config.get<boolean> does not check the stored type. A non-boolean value
    // (for example a string in settings.json) must not enable a security option
    // or reach the inline settings script.
    private getBooleanSetting(key: string, defaultValue: boolean): boolean {
        const value = vscode.workspace.getConfiguration('manulDown').get<unknown>(key);
        return typeof value === 'boolean' ? value : defaultValue;
    }

    private getTocMaxLevelSetting(): number {
        const value = vscode.workspace.getConfiguration('manulDown').get<unknown>('toc.maxLevel');
        if (
            typeof value === 'number' &&
            Number.isInteger(value) &&
            value >= MarkdownEditorProvider.minTocMaxLevel &&
            value <= MarkdownEditorProvider.maxTocMaxLevel
        ) {
            return value;
        }
        return MarkdownEditorProvider.defaultTocMaxLevel;
    }

    private getWebviewSettings(): {
        toolbarItems: ToolbarItems;
        tocEnabled: boolean;
        tocMaxLevel: number;
        tocPanelWidth: number;
        useVsCodeCtrlP: boolean;
        listDashStyle: boolean;
        tableDefaultHeaderRow: boolean;
        frontMatterCollapsedByDefault: boolean;
        calloutDefaultService: CalloutService;
        allowRemoteImages: boolean;
        allowRemoteImageImport: boolean;
        allowFileLinks: boolean;
        dateFormat: DateFormat;
    } {
        return {
            toolbarItems: resolveToolbarItems(vscode.workspace.getConfiguration('manulDown').get<unknown>('toolbar.items')),
            tocEnabled: this.getBooleanSetting('toc.enabled', true),
            tocMaxLevel: this.getTocMaxLevelSetting(),
            tocPanelWidth: this.tocPanelWidthPx,
            useVsCodeCtrlP: true,
            listDashStyle: this.getBooleanSetting('list.dashStyle', false),
            tableDefaultHeaderRow: this.getBooleanSetting('table.defaultHeaderRow', true),
            frontMatterCollapsedByDefault: this.getBooleanSetting('frontMatter.collapsedByDefault', true),
            calloutDefaultService: this.lastCalloutService ??
                resolveCalloutService(vscode.workspace.getConfiguration('manulDown').get<unknown>('callout.defaultService')),
            allowRemoteImages: this.getBooleanSetting('security.allowRemoteImages', false),
            allowRemoteImageImport: this.getBooleanSetting('security.allowRemoteImageImport', false),
            allowFileLinks: this.getBooleanSetting('security.allowFileLinks', false),
            dateFormat: resolveDateFormat(vscode.workspace.getConfiguration('manulDown').get<unknown>('dateFormat')),
        };
    }

    public notifyRemoteImageSettingChanged(): void {
        if (this.webviewPanels.size === 0) {
            return;
        }
        // The image CSP is fixed when an editor loads; see getHtmlForWebview.
        void vscode.window.showInformationMessage(
            'Reopen ManulDown editors that are already open to fully apply the remote image setting.'
        );
    }

    public notifyTranscriptionSettingChanged(): void {
        this.transcription?.refresh(this.webviewPanels.keys());
    }

    private getHtmlForWebview(webview: vscode.Webview): string {
        const nonce = getNonce();
        const settings = this.getWebviewSettings();
        // JSON.stringify leaves "</script>" intact. Escape "<" so no setting value
        // can close the inline script and inject markup into the page.
        const settingsJson = JSON.stringify(settings).replace(/</g, '\\u003c');
        // Keep Webview CSP img-src restricted to local webview resources and data:
        // URLs even when remote images are enabled. Allowed https:// images are
        // fetched by the extension host with DNS/private-IP/redirect validation
        // and SVG sanitization, then returned as data: URLs.
        const imageSources = `${webview.cspSource} data:`;
        const transcription = transcriptionHtml();
        const backlinks = backlinksHtml();
        const toolbarVisibleAttr = hasVisibleToolbarItems(settings.toolbarItems) ? 'true' : 'false';
        const tocEnabledAttr = settings.tocEnabled ? 'true' : 'false';

        // Keep assets cacheable between editor opens while still invalidating
        // them when a new extension version is installed.
        const packageVersion = this.context.extension?.packageJSON?.version;
        const versionCacheKey =
            typeof packageVersion === 'string' && packageVersion.length > 0
                ? packageVersion
                : 'development';
        const assetVersion = encodeURIComponent(
            this.context.extensionMode === vscode.ExtensionMode.Development
                ? `${versionCacheKey}-${Date.now()}`
                : versionCacheKey
        );
        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.context.extensionUri, 'media', 'vendor', 'editor.bundle.js')
        ).toString() + `?v=${assetVersion}`;
        const styleUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.context.extensionUri, 'media', 'editor.css')
        ).toString() + `?v=${assetVersion}`;
        const chromeStyleUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.context.extensionUri, 'media', 'ui-chrome.css')
        ).toString() + `?v=${assetVersion}`;

        // Prism.js for syntax highlighting, with the grammars exposed in the
        // code-block language picker (built by scripts/bundle-prism.js).
        const prismCssUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.context.extensionUri, 'media', 'vendor', 'prism-tomorrow.css')
        );
        const prismJsUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.context.extensionUri, 'media', 'vendor', 'prism.bundle.js')
        );
        // Mermaid is 3 MB of script. CodeBlockManager loads it only when the
        // document has a mermaid code block.
        const mermaidUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.context.extensionUri, 'media', 'vendor', 'mermaid.bundle.js')
        );
        // Likewise, MathManager loads KaTeX only when the document has a formula.
        const katexScriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.context.extensionUri, 'media', 'vendor', 'katex', 'katex.min.js')
        );
        const katexStyleUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.context.extensionUri, 'media', 'vendor', 'katex', 'katex.min.css')
        );

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; media-src 'none'; worker-src 'none'; child-src 'none'; form-action 'none'; base-uri 'none'; style-src ${webview.cspSource} 'unsafe-inline'; style-src-attr 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}'; script-src-elem 'nonce-${nonce}'; script-src-attr 'none'; img-src ${imageSources};">
    <style nonce="${nonce}">
        html,
        body {
            width: 100%;
            height: 100%;
        }

        body {
            margin: 0;
            overflow: hidden;
            background: var(--vscode-editor-background, #1e1e1e);
            color: var(--vscode-editor-foreground, #d4d4d4);
        }

        body[data-editor-state="loading"] > [data-editor-content],
        body[data-editor-state="style-error"] > [data-editor-content] {
            visibility: hidden !important;
        }

        #editor-loading {
            position: fixed;
            inset: 0;
            z-index: 2147483647;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 12px;
            box-sizing: border-box;
            background: var(--vscode-editor-background, #1e1e1e);
            color: var(--vscode-descriptionForeground, #a0a0a0);
            font-family: var(
                --vscode-font-family,
                -apple-system,
                BlinkMacSystemFont,
                'Segoe UI',
                sans-serif
            );
            font-size: 13px;
        }

        .editor-loading-label {
            max-width: min(360px, calc(100vw - 40px));
            text-align: center;
        }

        ${getLoadingSpinnerCss('.editor-loading-spinner')}

        body[data-editor-state="ready"] > #editor-loading {
            display: none;
        }

        body[data-editor-state="style-error"] .editor-loading-spinner {
            display: none;
        }

    </style>
    <link href="${chromeStyleUri}" rel="stylesheet">
    <link id="manuldown-editor-styles" href="${styleUri}" rel="stylesheet">
    <link href="${prismCssUri}" rel="stylesheet">
    <title>ManulDown</title>
</head>
<body data-toolbar-visible="${toolbarVisibleAttr}" data-toc-enabled="${tocEnabledAttr}" data-mermaid-script-src="${mermaidUri}" data-katex-script-src="${katexScriptUri}" data-katex-style-href="${katexStyleUri}" data-editor-state="loading">
    <div id="editor-loading" role="status" aria-live="polite" aria-atomic="true">
        <div class="editor-loading-spinner" aria-hidden="true"></div>
        <div class="editor-loading-label">Loading ManulDown&hellip;</div>
    </div>
    <div class="toolbar" data-editor-content inert aria-hidden="true" aria-busy="true">
        <button class="toolbar-btn" data-command="bold" data-shortcut-key="B" title="Bold">
            <strong>B</strong>
        </button>
        <button class="toolbar-btn" data-command="italic" data-shortcut-key="I" title="Italic">
            <em>I</em>
        </button>
        <button class="toolbar-btn" data-command="strikethrough" title="Strikethrough">
            <s>S</s>
        </button>
        <button class="toolbar-btn" data-command="inlinecode" title="Inline Code" aria-label="Inline Code">
            <span class="md-icon md-icon--code" aria-hidden="true"></span>
        </button>
        <button class="toolbar-btn toolbar-btn-icon" data-command="math" title="Insert Inline Math ($…$)" aria-label="Insert Inline Math" hidden>
            <span class="md-icon md-icon--function-math" aria-hidden="true"></span>
        </button>
        <div class="toolbar-separator"></div>
        <button class="toolbar-btn" data-command="h1" title="Heading 1">H1</button>
        <button class="toolbar-btn" data-command="h2" title="Heading 2">H2</button>
        <button class="toolbar-btn" data-command="h3" title="Heading 3">H3</button>
        <button class="toolbar-btn" data-command="h4" title="Heading 4" hidden>H4</button>
        <button class="toolbar-btn" data-command="h5" title="Heading 5" hidden>H5</button>
        <button class="toolbar-btn" data-command="h6" title="Heading 6" hidden>H6</button>
        <div class="toolbar-separator"></div>
        <button class="toolbar-btn toolbar-btn-list" data-command="ul" title="${settings.listDashStyle ? 'Dash List' : 'Bullet List'}" aria-label="${settings.listDashStyle ? 'Dash List' : 'Bullet List'}">
            ${settings.listDashStyle ? '–' : '•'}
        </button>
        <button class="toolbar-btn toolbar-btn-list" data-command="ol" title="Numbered List" aria-label="Numbered List">
            1.
        </button>
        <button class="toolbar-btn toolbar-btn-list" data-command="checkbox" title="Task List" aria-label="Task List">
            <span class="md-icon md-icon--checkbox--checked" aria-hidden="true"></span>
        </button>
        <div class="toolbar-separator"></div>
        <button class="toolbar-btn" data-command="quote" title="Quote">
            Quote
        </button>
        <button class="toolbar-btn" data-command="codeblock" title="Insert Code Block">
            Code
        </button>
        <button class="toolbar-btn" data-command="mathblock" title="Insert Math Block ($$…$$)" aria-label="Insert Math Block" hidden>
            Math
        </button>
        <button class="toolbar-btn" data-command="table" title="Insert Table">
            Table
        </button>
        <div class="toolbar-separator"></div>
        <button class="toolbar-btn toolbar-btn-icon" data-command="link" data-shortcut-key="K" title="Insert Link" aria-label="Insert Link" hidden>
            <span class="md-icon md-icon--link" aria-hidden="true"></span>
        </button>
        <button class="toolbar-btn toolbar-btn-icon" data-command="image" title="Insert Image" aria-label="Insert Image" hidden>
            <span class="md-icon md-icon--image" aria-hidden="true"></span>
        </button>
        <button class="toolbar-btn" data-command="footnote" title="Insert Footnote" aria-label="Insert Footnote" hidden>
            Footnote
        </button>
        <div class="toolbar-separator"></div>
        ${transcription.button}
        ${backlinks.button}
        <div class="toolbar-separator"></div>
        <button class="toolbar-btn toolbar-btn-icon toolbar-btn-dropdown" data-command="export" data-overflow-only title="Export" aria-label="Export" hidden>
            <span class="md-icon md-icon--export" aria-hidden="true"></span>
            <span class="md-icon md-icon--chevron--down toolbar-btn-caret" aria-hidden="true"></span>
        </button>
        <button class="toolbar-btn toolbar-btn-icon" data-command="cleanupImages" title="Clean Up Unused Images…" aria-label="Unused Images…" hidden>
            <span class="md-icon md-icon--clean" aria-hidden="true"></span>
        </button>
        <div class="toolbar-separator"></div>
        <button class="toolbar-btn toolbar-btn-icon" data-command="settings" data-overflow-only title="Settings" aria-label="Settings" hidden>
            <span class="md-icon md-icon--settings" aria-hidden="true"></span>
        </button>
        <button class="toolbar-btn toolbar-overflow-toggle" type="button" title="More tools" aria-label="More tools" aria-haspopup="menu" aria-expanded="false" aria-controls="toolbar-overflow-menu" hidden>
            <span class="md-icon md-icon--overflow-menu--horizontal" aria-hidden="true"></span>
        </button>
        <div id="toolbar-overflow-menu" class="toolbar-overflow-menu" role="menu" aria-label="More tools" hidden></div>
    </div>
    <div class="editor-container" data-editor-content inert aria-hidden="true" aria-busy="true">
        <div id="editor-sync-warning" role="alert" hidden></div>
        <div id="editor" contenteditable="true" spellcheck="false" data-vscode-context='{"webviewSection":"editor"}'></div>
        <div id="editor-scrollbar-indicator" aria-hidden="true">
            <div id="editor-scrollbar-thumb"></div>
        </div>
        <div id="toc-resizer" role="separator" aria-orientation="vertical" aria-label="Resize side panel" tabindex="0"></div>
        <div id="toc-container">
            ${transcription.panel}
            ${backlinks.panel}
            <div id="toc-content">
                <div id="toc-empty"></div>
            </div>
        </div>
    </div>
    ${transcription.popup}
    ${backlinks.switcherMenu}
    <script nonce="${nonce}">window.__manulDownSettings = ${settingsJson};</script>
    <script nonce="${nonce}" src="${prismJsUri}"></script>
    <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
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

// Made with Bob
