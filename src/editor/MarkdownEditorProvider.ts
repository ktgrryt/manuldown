import { transcriptionHtml } from '../transcription/PanelHtml';
import { TranscriptionController } from '../transcription/Controller';
import { backlinksHtml } from './BacklinksPanelHtml';
import { markdownBacklinkExtensionPattern, scanWorkspaceBacklinks } from './Backlinks';
import * as vscode from 'vscode';
import * as path from 'path';
import type * as fs from 'fs/promises';
import { MarkdownDocument } from './MarkdownDocument';
import { EditorTextSelection } from './EditorSelection';
import { MarkdownSelectionMap } from './MarkdownSelection';
import { WorkspaceLinkPicker } from './WorkspaceLinkPicker';
import { hasVisibleToolbarItems, resolveToolbarItems, ToolbarItems } from './ToolbarItems';
import { getNonce } from '../utils/getNonce';
import { getLoadingSpinnerCss } from '../utils/loadingSpinner';
import { DateFormat, resolveDateFormat } from '../utils/dateFormat';
import { CalloutService, resolveCalloutService } from './Callouts';
import { PdfPreviewProvider } from '../export/PdfPreviewProvider';
import { runUnusedImageCleanup, UnusedImageCandidate } from './MarkdownImageCleanup';
import {
    MarkdownConversionContext,
    MarkdownHtmlConverter,
    TrustedDocumentSources,
} from './MarkdownHtmlConverter';
import {
    MarkdownImageService,
    RemoteImageResponse,
    SaveImageBytesOptions,
} from './MarkdownImageService';
import { CustomSlashCommandService, CustomSlashCommandTemplate } from './CustomSlashCommands';
import { LinkOpenTarget, resolveLinkOpenTarget as resolveLinkTarget } from './LinkResolver';
import { routeWebviewMessage } from './WebviewMessageRouter';
import TurndownService from 'turndown';

export class MarkdownEditorProvider implements vscode.CustomTextEditorProvider {
    private static readonly viewType = 'manulDown.editor';
    private static readonly builtInSlashCommandIds = new Set(['table', 'quote', 'callout', 'code', 'checkbox', 'frontmatter', 'link', 'toc', 'footnote', 'math', 'inline-math', 'export-html', 'export-pdf', 'export-word', 'export-zip', 'record', 'backlinks', 'settings']);
    private static readonly workspaceLinkRequestIdPattern = /^workspace-link-\d{1,16}-\d{1,10}$/;
    private static readonly workspaceLinkSuggestionRequestIdPattern =
        /^workspace-link-suggest-\d{1,16}-\d{1,10}$/;
    private static readonly workspaceLinkSuggestionCandidateIdPattern = /^candidate-\d{1,2}$/;
    private static readonly workspaceLinkSuggestionSessionMaxAgeMs = 2 * 60 * 1000;
    private static readonly pastedPathLinkRequestIdPattern = /^pasted-path-link-\d{1,16}-\d{1,10}$/;
    private static get maxImportedImageBytes(): number {
        return MarkdownImageService.maxImportedImageBytes;
    }
    private static set maxImportedImageBytes(value: number) {
        MarkdownImageService.maxImportedImageBytes = value;
    }
    private static readonly defaultTocPanelWidthPx = 150;
    private static readonly minTocPanelWidthPx = 0;
    private static readonly maxTocPanelWidthPx = 480;
    private static readonly defaultTocMaxLevel = 3;
    private static readonly minTocMaxLevel = 1;
    private static readonly maxTocMaxLevel = 6;
    private readonly htmlConverter = new MarkdownHtmlConverter();
    private readonly customSlashCommands = new CustomSlashCommandService({
        vscodeApi: vscode,
        builtInSlashCommandIds: MarkdownEditorProvider.builtInSlashCommandIds,
        getTemplateRootUri: () => this.getCustomSlashTemplateRootUri(),
    });
    private readonly imageService = new MarkdownImageService({
        vscodeApi: vscode,
        getBooleanSetting: (key, defaultValue) => this.getBooleanSetting(key, defaultValue),
        fetchRemoteImage: (sourceUri, httpsOnly) => this.fetchRemoteImage(sourceUri, httpsOnly),
        resolveRemoteHostAddresses: (hostname) => this.resolveRemoteHostAddresses(hostname),
        sendRemoteImageRequest: (url, resolvedAddresses, signal) =>
            this.sendRemoteImageRequest(url, resolvedAddresses, signal),
        reserveImageSaveTarget: (directory, documentFileName, extension, documentDirectory) =>
            this.reserveImageSaveTarget(directory, documentFileName, extension, documentDirectory),
        saveImageBytes: (bytes, mimeType, document, webview, options) =>
            this.saveImageBytes(bytes, mimeType, document, webview, options),
    });
    private get turndownService(): TurndownService {
        return this.htmlConverter.turndownService;
    }
    private webviewPanels = new Map<string, vscode.WebviewPanel>();
    private documentPanels = new Map<string, Set<{
        panel: vscode.WebviewPanel;
        prepareEditorSwitch: () => Promise<{ selection: EditorTextSelection | null } | null>;
        exportSource: {
            capture: () => Promise<{ source: string; version: number; document?: vscode.TextDocument }>;
            resolveImage: (source: string) => Promise<string | null>;
        };
    }>>();
    private initializedPanels = new WeakSet<vscode.WebviewPanel>();
    private get sessionTrustedSources(): Map<string, TrustedDocumentSources> {
        return this.htmlConverter.sessionTrustedSources;
    }
    private pendingSourceSelections = new Map<string, EditorTextSelection>();
    private sourceSelectionOrigins = new Map<string, { text: string; source: EditorTextSelection; rendered: EditorTextSelection }>();
    private editorSwitchHandlers = new Map<string, () => Promise<{ selection: EditorTextSelection | null } | null>>();
    private exportSources = new Map<string, {
        capture: () => Promise<{ source: string; version: number; document?: vscode.TextDocument }>;
        resolveImage: (source: string) => Promise<string | null>;
    }>();
    private editorSwitchInProgress = false;
    private get pendingImageSavePaths(): Set<string> {
        return this.imageService.pendingImageSavePaths;
    }
    private readonly pendingImageCleanupRequests = new Map<string, {
        documentKey: string;
        candidatesById: Map<string, UnusedImageCandidate>;
        resolve: (selection: UnusedImageCandidate[] | undefined) => void;
    }>();
    private nextImageCleanupRequestId = 0;
    private get imagePickerOpen(): boolean {
        return this.imageService.imagePickerOpen;
    }
    private set imagePickerOpen(value: boolean) {
        this.imageService.imagePickerOpen = value;
    }
    private lastActivePanel: vscode.WebviewPanel | null = null;
    private markdownCopyFocusedPanel: vscode.WebviewPanel | null = null;
    private tocPanelWidthPx = MarkdownEditorProvider.defaultTocPanelWidthPx;
    private lastCalloutService?: CalloutService;
    private readonly workspaceLinkPicker = new WorkspaceLinkPicker();
    private pdfPreviewProvider: PdfPreviewProvider | undefined;
    private transcription?: TranscriptionController;
    private pendingRecordingPanel?: string;
    private saveSyncRetrySnapshotTimeoutMs = 3000;
    private saveSyncRetryFallbackDelayMs = 150;
    public explicitlyRequested = false;

    public finishTranscription() { return this.transcription?.finish(); }

    public async controlActiveRecording(command: 'togglePause' | 'stop'): Promise<boolean> {
        return this.transcription ? await this.transcription.controlActive(command) : false;
    }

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

    private rememberTrustedSourcesFromHtml(documentKey: string, html: string, documentText = ''): void {
        this.htmlConverter.rememberTrustedSourcesFromHtml(documentKey, html, documentText);
    }

    private htmlToClipboardMarkdown(html: string, document: vscode.TextDocument): string {
        return this.htmlConverter.htmlToClipboardMarkdown(html, document);
    }

    private htmlToMarkdown(
        html: string,
        document: vscode.TextDocument,
        footnoteContext: MarkdownConversionContext = { depth: 0 }
    ): string {
        return this.htmlConverter.htmlToMarkdown(html, document, footnoteContext);
    }

    private normalizeLineEndingsForDocument(
        markdown: string,
        document: vscode.TextDocument
    ): string {
        return this.htmlConverter.normalizeLineEndingsForDocument(markdown, document);
    }

    private buildCleanupThumbnailDataUrl(
        uri: vscode.Uri,
        remainingBudget: { bytes: number }
    ): Promise<string | undefined> {
        return this.imageService.buildCleanupThumbnailDataUrl(uri, remainingBudget);
    }

    private getImageTooLargeMessage(): string {
        return this.imageService.getImageTooLargeMessage();
    }

    private assertImageSaveDirectory(directory: vscode.Uri, documentDirectory: vscode.Uri): Promise<void> {
        return this.imageService.assertImageSaveDirectory(directory, documentDirectory);
    }

    private reserveImageSaveTarget(
        directory: vscode.Uri,
        documentFileName: string,
        extension: string,
        documentDirectory: vscode.Uri
    ): Promise<{ filename: string; imageUri: vscode.Uri; reservationKey: string; file?: fs.FileHandle }> {
        return this.imageService.reserveImageSaveTarget(directory, documentFileName, extension, documentDirectory);
    }

    private saveImageBytes(
        bytes: Uint8Array,
        mimeType: string,
        document: vscode.TextDocument,
        webview: vscode.Webview,
        options: SaveImageBytesOptions = {}
    ): Promise<void> {
        return this.imageService.saveImageBytes(bytes, mimeType, document, webview, options);
    }

    private pickImageForInsertion(
        document: vscode.TextDocument,
        webview: vscode.Webview,
        requestId: string
    ): Promise<void> {
        return this.imageService.pickImageForInsertion(document, webview, requestId);
    }

    private saveImageFromDataUrl(
        dataUrl: string,
        mimeType: string,
        document: vscode.TextDocument,
        webview: vscode.Webview,
        options: SaveImageBytesOptions = {}
    ): Promise<boolean> {
        return this.imageService.saveImageFromDataUrl(dataUrl, mimeType, document, webview, options);
    }

    private saveImageFromUri(
        rawUri: string,
        document: vscode.TextDocument,
        webview: vscode.Webview,
        options: { altText?: string; requestId?: string } = {}
    ): Promise<void> {
        return this.imageService.saveImageFromUri(rawUri, document, webview, options);
    }

    private resolveImageSourceUri(sourceText: string, document: vscode.TextDocument): vscode.Uri {
        return this.imageService.resolveImageSourceUri(sourceText, document);
    }

    private resolveRemoteExportImage(source: string): Promise<string | null> {
        return this.imageService.resolveRemoteExportImage(source);
    }

    private resolveRemoteHostAddresses(hostname: string): Promise<string[]> {
        return this.imageService.resolveRemoteHostAddresses(hostname);
    }

    private sendRemoteImageRequest(
        url: URL,
        resolvedAddresses: readonly string[],
        signal: AbortSignal
    ): Promise<RemoteImageResponse> {
        return this.imageService.sendRemoteImageRequest(url, resolvedAddresses, signal);
    }

    private fetchRemoteImage(
        sourceUri: vscode.Uri | string,
        httpsOnly = true
    ): Promise<{ bytes: Uint8Array; mimeType: string | null }> {
        return this.imageService.fetchRemoteImage(sourceUri, httpsOnly);
    }

    private openImageFile(imageSrc: string, document: vscode.TextDocument): Promise<void> {
        return this.imageService.openImageFile(imageSrc, document);
    }

    private resolveImageSrcForWebview(
        imageSrc: string,
        document: vscode.TextDocument,
        webview: vscode.Webview
    ): Promise<string | null> {
        return this.imageService.resolveImageSrcForWebview(imageSrc, document, webview);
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
        let panelSession: {
            panel: vscode.WebviewPanel;
            prepareEditorSwitch: () => Promise<{ selection: EditorTextSelection | null } | null>;
            exportSource: {
                capture: () => Promise<{ source: string; version: number; document?: vscode.TextDocument }>;
                resolveImage: (source: string) => Promise<string | null>;
            };
        } | null = null;

        webviewPanel.onDidChangeViewState((event) => {
            if (event.webviewPanel.visible) {
                flushPendingBacklinksOnVisible?.();
            }
            if (event.webviewPanel.active) {
                if (panelSession) {
                    this.promoteDocumentPanelSession(document, documentKey, panelSession);
                }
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

        const isRegisteredPanel = (): boolean =>
            !editorDisposed &&
            panelSession !== null &&
            Boolean(this.documentPanels.get(documentKey)?.has(panelSession));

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
                        isRegisteredPanel()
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
                                isRegisteredPanel() &&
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
                                    !isRegisteredPanel() ||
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
                        if (!isRegisteredPanel()) {
                            return false;
                        }
                        if (updateToApply.revision <= lastAppliedWebviewRevision) {
                            continue;
                        }
                        const currentDocumentText = document.getText();
                        const appliedTextIsCurrent = currentDocumentText === markdown;
                        if (appliedTextIsCurrent) {
                            operationSucceeded = true;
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
        panelSession = { panel: webviewPanel, prepareEditorSwitch, exportSource };
        let registeredDocumentPanels = this.documentPanels.get(documentKey);
        if (!registeredDocumentPanels) {
            registeredDocumentPanels = new Set();
            this.documentPanels.set(documentKey, registeredDocumentPanels);
        }
        registeredDocumentPanels.add(panelSession);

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
            async (message: unknown) => {
                try {
                    await routeWebviewMessage(message, {
                    vscodeApi: vscode,
                    extensionContext: this.context,
                    document,
                    documentKey,
                    webviewPanel,
                    markdownDocument,
                    constants: {
                        workspaceLinkRequestIdPattern: MarkdownEditorProvider.workspaceLinkRequestIdPattern,
                        workspaceLinkSuggestionRequestIdPattern: MarkdownEditorProvider.workspaceLinkSuggestionRequestIdPattern,
                        workspaceLinkSuggestionCandidateIdPattern: MarkdownEditorProvider.workspaceLinkSuggestionCandidateIdPattern,
                        workspaceLinkSuggestionSessionMaxAgeMs: MarkdownEditorProvider.workspaceLinkSuggestionSessionMaxAgeMs,
                        pastedPathLinkRequestIdPattern: MarkdownEditorProvider.pastedPathLinkRequestIdPattern,
                    },
                    workspaceLinkPicker: this.workspaceLinkPicker,
                    pendingImageCleanupRequests: this.pendingImageCleanupRequests,
                    backlinksUrisById,
                    isEditorDisposed: () => editorDisposed,
                    isCurrentPanel: () => this.webviewPanels.get(documentKey) === webviewPanel,
                    isActiveCurrentEditor,
                    getUnresolvedExternalChangeId: () => unresolvedExternalChangeId,
                    setUnresolvedExternalChangeId: (value) => { unresolvedExternalChangeId = value; },
                    getActiveWillSaveCount: () => activeWillSaveCount,
                    getActiveWorkspaceLinkRequest: () => activeWorkspaceLinkRequest,
                    setActiveWorkspaceLinkRequest: (value) => { activeWorkspaceLinkRequest = value; },
                    getActiveWorkspaceLinkSuggestionRequest: () => activeWorkspaceLinkSuggestionRequest,
                    getQueuedWorkspaceLinkSuggestionRequest: () => queuedWorkspaceLinkSuggestionRequest,
                    setQueuedWorkspaceLinkSuggestionRequest: (value) => { queuedWorkspaceLinkSuggestionRequest = value; },
                    getWorkspaceLinkSuggestionSession: () => workspaceLinkSuggestionSession,
                    setWorkspaceLinkSuggestionSession: (value) => { workspaceLinkSuggestionSession = value; },
                    getActivePastedPathLinkRequestId: () => activePastedPathLinkRequestId,
                    setActivePastedPathLinkRequestId: (value) => { activePastedPathLinkRequestId = value; },
                    setSynchronizedProgrammaticSaveInProgress: (value) => { synchronizedProgrammaticSaveInProgress = value; },
                    setSaveSyncWarningShown: (value) => { saveSyncWarningShown = value; },
                    setWebviewLoadFailed: (value) => { webviewLoadFailed = value; },
                    resetSyncStateForInit: (observedText) => {
                        webviewLoadFailed = false;
                        lastAppliedWebviewRevision = 0;
                        lastFailedApplyRevision = 0;
                        applyFailureReported = false;
                        conversionFailureReported = false;
                        pendingWebviewUpdate = null;
                        clearExpectedWillSaveUpdates();
                        lastObservedDocumentText = observedText;
                        lastAppliedWebviewText = observedText;
                        unresolvedExternalChangeId = 0;
                    },
                    renderDocumentHtml,
                    markWebviewRevisionApplied,
                    normalizeWebviewRevision,
                    settleSyncSnapshotRequest,
                    cancelPendingSaveSyncRetry,
                    postWorkspaceLinkCancellation,
                    postWorkspaceLinkSuggestions,
                    clearWorkspaceLinkSuggestionState,
                    enqueueWorkspaceLinkSuggestionRequest,
                    postPastedPathLinkRejection,
                    enqueueTerminalAction,
                    reportSaveSyncFailure,
                    postExternalDocumentUpdate,
                    promptForExternalEditResolution,
                    queueWebviewUpdate,
                    flushPendingWebviewUpdate,
                    flushAllPendingWebviewUpdates,
                    captureExport,
                    resolveExportImage,
                    cancelBacklinksScan,
                    cancelScheduledBacklinksRefresh,
                    runBacklinksScan,
                    getTranscriptionController: () => this.getTranscriptionController(),
                    reconnectTranscription: (key) => { this.transcription?.reconnect(key); },
                    consumePendingRecordingPanel: (key) => {
                        if (this.pendingRecordingPanel === key) {
                            this.pendingRecordingPanel = undefined;
                            return true;
                        }
                        return false;
                    },
                    markPanelInitialized: (panel) => { this.initializedPanels.add(panel); },
                    getPdfPreviewProvider: () => {
                        if (!this.pdfPreviewProvider) {
                            this.pdfPreviewProvider = new PdfPreviewProvider(this.context);
                            this.context.subscriptions.push(this.pdfPreviewProvider);
                        }
                        return this.pdfPreviewProvider;
                    },
                    updateMarkdownCopyFocus: (panel, focused) => this.updateMarkdownCopyFocus(panel, focused),
                    takePendingSourceSelection: (doc, mdDoc) => this.takePendingSourceSelection(doc, mdDoc),
                    getWebviewSettings: () => this.getWebviewSettings(),
                    postCustomSlashCommands: (webview) => this.postCustomSlashCommands(webview),
                    runUnusedImageCleanupInEditor: (uri) => this.runUnusedImageCleanupInEditor(uri),
                    openImageFile: (src, doc) => this.openImageFile(src, doc),
                    pickImageForInsertion: (doc, webview, reqId) => this.pickImageForInsertion(doc, webview, reqId),
                    saveImageFromDataUrl: (dataUrl, mimeType, doc, webview, opts) =>
                        this.saveImageFromDataUrl(dataUrl, mimeType, doc, webview, opts),
                    saveImageFromUri: (uri, doc, webview, opts) =>
                        this.saveImageFromUri(uri, doc, webview, opts),
                    getImageTooLargeMessage: () => this.getImageTooLargeMessage(),
                    resolveImageSrcForWebview: (src, doc, webview) =>
                        this.resolveImageSrcForWebview(src, doc, webview),
                    resolveLinkOpenTarget: (rawUrl, doc) => this.resolveLinkOpenTarget(rawUrl, doc),
                    htmlToClipboardMarkdown: (html, doc) => this.htmlToClipboardMarkdown(html, doc),
                    updateSharedTocPanelWidth: (width) => this.updateSharedTocPanelWidth(width),
                    getLastCalloutService: () => this.lastCalloutService,
                    setLastCalloutService: (service) => { this.lastCalloutService = service; },
                    postSettingsToAllPanels: () => this.postSettingsToAllPanels(),
                    closeResidualCustomTabs: (uri) => this.closeResidualCustomTabs(uri, webviewPanel.viewColumn),
                });
                } catch (error) {
                    console.error('[webview message] Failed to handle message:', error);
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
                    let maxIncorporatedRevision = 0;
                    for (const expected of expectedWillSaveUpdates.values()) {
                        if (savedDocument.version >= expected.expectedDocumentVersion) {
                            maxIncorporatedRevision = Math.max(maxIncorporatedRevision, expected.revision);
                        }
                    }
                    clearExpectedWillSaveUpdates();
                    if (maxIncorporatedRevision > 0) {
                        markWebviewRevisionApplied(maxIncorporatedRevision);
                        saveSyncWarningShown = false;
                        cancelPendingSaveSyncRetry();
                        void webviewPanel.webview.postMessage({
                            type: 'updateApplied',
                            revision: maxIncorporatedRevision,
                        });
                    } else {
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
            const registeredSessions = this.documentPanels.get(documentKey);
            if (registeredSessions && panelSession) {
                registeredSessions.delete(panelSession);
                if (registeredSessions.size === 0) {
                    this.documentPanels.delete(documentKey);
                }
            }
            const remainingSession = registeredSessions && registeredSessions.size > 0
                ? (Array.from(registeredSessions).find(entry => entry.panel.active)
                    ?? Array.from(registeredSessions).find(entry => entry.panel.visible)
                    ?? Array.from(registeredSessions)[0])
                : undefined;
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
                if (remainingSession) {
                    this.promoteDocumentPanelSession(document, documentKey, remainingSession);
                } else {
                    this.transcription?.disconnect(documentKey);
                    this.webviewPanels.delete(documentKey);
                    this.sessionTrustedSources.delete(documentKey);
                    this.htmlConverter.sourceHistories.delete(documentKey);
                    this.pendingSourceSelections.delete(documentKey);
                    this.sourceSelectionOrigins.delete(documentKey);
                    if (this.pendingRecordingPanel === documentKey) {
                        this.pendingRecordingPanel = undefined;
                    }
                }
            }
            if (this.lastActivePanel === webviewPanel) {
                this.lastActivePanel = remainingSession?.panel.active ? remainingSession.panel : null;
            }
        });
    }

    private promoteDocumentPanelSession(
        document: vscode.TextDocument,
        documentKey: string,
        session: {
            panel: vscode.WebviewPanel;
            prepareEditorSwitch: () => Promise<{ selection: EditorTextSelection | null } | null>;
            exportSource: {
                capture: () => Promise<{ source: string; version: number; document?: vscode.TextDocument }>;
                resolveImage: (source: string) => Promise<string | null>;
            };
        }
    ): void {
        this.webviewPanels.set(documentKey, session.panel);
        this.editorSwitchHandlers.set(documentKey, session.prepareEditorSwitch);
        this.exportSources.set(documentKey, session.exportSource);
        this.pdfPreviewProvider?.bindDocument(
            document,
            session.exportSource.capture,
            session.exportSource.resolveImage
        );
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

    public postMessageToActiveEditor(
        message: unknown,
        options?: { reveal?: boolean; requireActive?: boolean }
    ): boolean {
        const panel = this.getActiveWebviewPanel({ requireActive: options?.requireActive });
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

    private getAllRegisteredPanels(): vscode.WebviewPanel[] {
        const panels = new Set<vscode.WebviewPanel>(this.webviewPanels.values());
        for (const entries of this.documentPanels.values()) {
            for (const entry of entries) {
                panels.add(entry.panel);
            }
        }
        return Array.from(panels);
    }

    private postSettingsToAllPanels(): void {
        const settings = this.getWebviewSettings();
        for (const panel of this.getAllRegisteredPanels()) {
            panel.webview.postMessage({
                type: 'settings',
                settings,
            });
        }
    }

    private getActiveTabWebviewPanel(allPanels: readonly vscode.WebviewPanel[]): vscode.WebviewPanel | null {
        const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
        const input = activeTab?.input;
        const tabInputCustomCtor = vscode.TabInputCustom;
        if (
            typeof tabInputCustomCtor !== 'function' ||
            !(input instanceof tabInputCustomCtor) ||
            input.viewType !== MarkdownEditorProvider.viewType
        ) {
            return null;
        }

        const documentKey = input.uri.toString();
        const candidates: vscode.WebviewPanel[] = [];
        const sessions = this.documentPanels.get(documentKey);
        if (sessions) {
            for (const session of sessions) {
                candidates.push(session.panel);
            }
        }
        const primary = this.webviewPanels.get(documentKey);
        if (primary && !candidates.includes(primary)) {
            candidates.push(primary);
        }

        const activeColumn = activeTab?.group?.viewColumn ?? vscode.window.tabGroups?.activeTabGroup?.viewColumn;
        if (candidates.length > 0) {
            if (activeColumn !== undefined) {
                const inColumn = candidates.find(panel => panel.viewColumn === activeColumn);
                if (inColumn) {
                    return inColumn;
                }
            }
            if (this.lastActivePanel && candidates.includes(this.lastActivePanel) && this.lastActivePanel.visible) {
                return this.lastActivePanel;
            }
            return candidates.find(panel => panel.visible) ?? candidates[0] ?? null;
        }

        const visibleInColumn = allPanels.filter(
            panel => panel.visible && (activeColumn === undefined || panel.viewColumn === activeColumn)
        );
        return visibleInColumn.length === 1 ? visibleInColumn[0] : null;
    }

    private getActiveWebviewPanel(options?: { requireActive?: boolean }): vscode.WebviewPanel | null {
        if (this.lastActivePanel && this.lastActivePanel.active) {
            return this.lastActivePanel;
        }

        const allPanels = this.getAllRegisteredPanels();
        for (const panel of allPanels) {
            if (panel.active) {
                this.lastActivePanel = panel;
                return panel;
            }
        }

        const activeTabPanel = this.getActiveTabWebviewPanel(allPanels);
        if (activeTabPanel) {
            this.lastActivePanel = activeTabPanel;
            return activeTabPanel;
        }

        if (options?.requireActive) {
            return null;
        }

        if (this.lastActivePanel && this.lastActivePanel.visible) {
            return this.lastActivePanel;
        }

        const visiblePanels = allPanels.filter((panel) => panel.visible);
        if (visiblePanels.length === 1) {
            const [visiblePanel] = visiblePanels;
            this.lastActivePanel = visiblePanel;
            return visiblePanel;
        }

        if (allPanels.length === 1) {
            const [onlyPanel] = allPanels;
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

    private async closeResidualCustomTabs(
        documentUri: vscode.Uri,
        targetViewColumn?: vscode.ViewColumn
    ): Promise<void> {
        const matchesDocument = (tab: vscode.Tab): boolean => {
            const input = tab.input;
            return (
                input instanceof vscode.TabInputCustom &&
                input.viewType === MarkdownEditorProvider.viewType &&
                input.uri.toString() === documentUri.toString()
            );
        };

        let customTabs: vscode.Tab[];
        if (targetViewColumn !== undefined) {
            const group = vscode.window.tabGroups.all.find((candidate) => candidate.viewColumn === targetViewColumn);
            const groupMatches = group ? group.tabs.filter(matchesDocument) : [];
            if (groupMatches.length > 1 && group?.activeTab && matchesDocument(group.activeTab)) {
                customTabs = [group.activeTab];
            } else {
                customTabs = groupMatches;
            }
        } else {
            customTabs = vscode.window.tabGroups.all.flatMap((group) =>
                group.tabs.filter(matchesDocument)
            );
        }

        if (customTabs.length === 0) {
            return;
        }

        await vscode.window.tabGroups.close(customTabs, true);
    }

    private getCustomSlashTemplateRootUri(): vscode.Uri {
        return this.customSlashCommands.getTemplateRootUri();
    }

    private getWebviewLocalResourceRoots(): vscode.Uri[] {
        // Workspace images are validated and transferred by the host. Restrict
        // static resource roots strictly to the extension's media/ directory.
        return [vscode.Uri.joinPath(this.context.extensionUri, 'media')];
    }

    private loadCustomSlashCommandsFromDisk(): Promise<CustomSlashCommandTemplate[]> {
        return this.customSlashCommands.loadFromDisk();
    }

    private getCustomSlashCommands(): Promise<CustomSlashCommandTemplate[]> {
        return this.customSlashCommands.getCommands();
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
        const lines = text.replace(/\r\n?/g, '\n').split('\n');
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            let end = line.length;
            while (end > 0 && (line.charCodeAt(end - 1) === 32 || line.charCodeAt(end - 1) === 9)) {
                end--;
            }
            if (end !== line.length) {
                lines[i] = line.slice(0, end);
            }
        }
        while (lines.length > 0 && lines[lines.length - 1] === '') {
            lines.pop();
        }
        return lines.join('\n');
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

    private resolveLinkOpenTarget(rawUrl: string, document: vscode.TextDocument): Promise<LinkOpenTarget> {
        return resolveLinkTarget(rawUrl, document, {
            vscodeApi: vscode,
            getBooleanSetting: (key, defaultValue) => this.getBooleanSetting(key, defaultValue),
            resolveImageSourceUri: (sourceText, doc) => this.resolveImageSourceUri(sourceText, doc),
        });
    }

    // config.get<boolean> does not check the stored type. A non-boolean value
    // (for example a string in settings.json) must not enable a security option
    // or reach the inline settings script.
    private getBooleanSetting(key: string, defaultValue: boolean): boolean {
        const config = vscode.workspace.getConfiguration('manulDown');
        if (key.startsWith('security.') && typeof config.inspect === 'function') {
            const inspected = config.inspect<unknown>(key) as
                | {
                    defaultValue?: unknown;
                    globalValue?: unknown;
                    globalLocalValue?: unknown;
                    globalRemoteValue?: unknown;
                }
                | undefined;
            if (inspected) {
                for (const candidate of [
                    inspected.globalValue,
                    inspected.globalRemoteValue,
                    inspected.globalLocalValue,
                    inspected.defaultValue,
                ]) {
                    if (typeof candidate === 'boolean') {
                        return candidate;
                    }
                }
                return defaultValue;
            }
        }
        const value = config.get<unknown>(key);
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
}

// Made with Bob
