import * as vscode from 'vscode';
import { EditorTextSelection, isEditorTextSelection } from './EditorSelection';
import { MarkdownDocument } from './MarkdownDocument';
import { WorkspaceLinkPicker } from './WorkspaceLinkPicker';
import { CalloutService, isCalloutService } from './Callouts';
import { UnusedImageCandidate } from './MarkdownImageCleanup';
import { SaveImageBytesOptions } from './MarkdownImageService';
import { LinkOpenTarget } from './LinkResolver';
import { isUriSecurelyWithinDirectory } from '../utils/workspaceLinks';
import { sanitizeNotificationText } from '../utils/notificationText';
import { exportHtml } from '../export/HtmlExport';
import { exportWord } from '../export/WordExport';
import { exportMarkdownZip } from '../export/MarkdownZipExport';
import { PdfPreviewProvider } from '../export/PdfPreviewProvider';
import { TranscriptionController } from '../transcription/Controller';

export type WebviewInboundMessage = Record<string, unknown> & { type?: unknown };

export type WebviewSyncSnapshot = {
    content: string;
    revision: number;
    selection: EditorTextSelection | null;
};

export type ActiveWorkspaceLinkRequest = {
    requestId: string;
    cancellation: vscode.CancellationTokenSource;
};

export type WorkspaceLinkSuggestionRequest = {
    requestId: string;
    query: string;
};

export type WorkspaceLinkSuggestionSession = {
    requestId: string;
    createdAt: number;
    candidates: Map<string, vscode.Uri>;
};

export type PendingImageCleanupRequest = {
    documentKey: string;
    candidatesById: Map<string, UnusedImageCandidate>;
    resolve: (selection: UnusedImageCandidate[] | undefined) => void;
};

export interface WebviewMessageRouterConstants {
    workspaceLinkRequestIdPattern: RegExp;
    workspaceLinkSuggestionRequestIdPattern: RegExp;
    workspaceLinkSuggestionCandidateIdPattern: RegExp;
    workspaceLinkSuggestionSessionMaxAgeMs: number;
    pastedPathLinkRequestIdPattern: RegExp;
}

export interface WebviewMessageRouterContext {
    vscodeApi: typeof vscode;
    extensionContext: vscode.ExtensionContext;
    document: vscode.TextDocument;
    documentKey: string;
    webviewPanel: vscode.WebviewPanel;
    markdownDocument: MarkdownDocument;
    constants: WebviewMessageRouterConstants;
    workspaceLinkPicker: WorkspaceLinkPicker;
    pendingImageCleanupRequests: Map<string, PendingImageCleanupRequest>;
    backlinksUrisById: Map<string, vscode.Uri>;

    // Session state accessors
    isEditorDisposed: () => boolean;
    isCurrentPanel: () => boolean;
    isActiveCurrentEditor: () => boolean;
    getUnresolvedExternalChangeId: () => number;
    setUnresolvedExternalChangeId: (value: number) => void;
    getActiveWillSaveCount: () => number;
    getActiveWorkspaceLinkRequest: () => ActiveWorkspaceLinkRequest | null;
    setActiveWorkspaceLinkRequest: (value: ActiveWorkspaceLinkRequest | null) => void;
    getActiveWorkspaceLinkSuggestionRequest: () => ActiveWorkspaceLinkRequest | null;
    getQueuedWorkspaceLinkSuggestionRequest: () => WorkspaceLinkSuggestionRequest | null;
    setQueuedWorkspaceLinkSuggestionRequest: (value: WorkspaceLinkSuggestionRequest | null) => void;
    getWorkspaceLinkSuggestionSession: () => WorkspaceLinkSuggestionSession | null;
    setWorkspaceLinkSuggestionSession: (value: WorkspaceLinkSuggestionSession | null) => void;
    getActivePastedPathLinkRequestId: () => string | null;
    setActivePastedPathLinkRequestId: (value: string | null) => void;
    setSynchronizedProgrammaticSaveInProgress: (value: boolean) => void;
    setSaveSyncWarningShown: (value: boolean) => void;
    setWebviewLoadFailed: (value: boolean) => void;
    resetSyncStateForInit: (observedText: string) => void;

    // Session helpers
    renderDocumentHtml: () => string | null;
    markWebviewRevisionApplied: (revision: number) => void;
    normalizeWebviewRevision: (value: unknown) => number;
    settleSyncSnapshotRequest: (requestId: string, snapshot: WebviewSyncSnapshot | null) => void;
    cancelPendingSaveSyncRetry: () => void;
    postWorkspaceLinkCancellation: (requestId: string) => void;
    postWorkspaceLinkSuggestions: (requestId: string, query: string, items: Array<{ candidateId: string; label: string; path: string }>) => void;
    clearWorkspaceLinkSuggestionState: () => void;
    enqueueWorkspaceLinkSuggestionRequest: (request: WorkspaceLinkSuggestionRequest) => void;
    postPastedPathLinkRejection: (requestId: string) => void;
    enqueueTerminalAction: (action: () => Promise<void>) => Promise<void>;
    reportSaveSyncFailure: (detail: string, options?: { manual?: boolean }) => void;
    postExternalDocumentUpdate: () => void;
    promptForExternalEditResolution: (changeId: number) => Promise<void>;
    queueWebviewUpdate: (content: string, revision: number) => void;
    flushPendingWebviewUpdate: () => Promise<boolean>;
    flushAllPendingWebviewUpdates: () => Promise<boolean>;
    captureExport: () => Promise<{ source: string; version: number; document?: vscode.TextDocument }>;
    resolveExportImage: (source: string) => Promise<string | null>;
    cancelBacklinksScan: () => void;
    cancelScheduledBacklinksRefresh: () => void;
    runBacklinksScan: (requestId?: number) => Promise<void>;

    // Provider services & callbacks
    getTranscriptionController: () => TranscriptionController;
    reconnectTranscription: (documentKey: string) => void;
    consumePendingRecordingPanel: (documentKey: string) => boolean;
    markPanelInitialized: (panel: vscode.WebviewPanel) => void;
    getPdfPreviewProvider: () => PdfPreviewProvider;
    updateMarkdownCopyFocus: (panel: vscode.WebviewPanel, focused: boolean) => void;
    takePendingSourceSelection: (document: vscode.TextDocument, markdownDocument: MarkdownDocument) => EditorTextSelection | null;
    getWebviewSettings: () => Record<string, unknown>;
    postCustomSlashCommands: (webview: vscode.Webview) => Promise<void>;
    runUnusedImageCleanupInEditor: (uri: vscode.Uri) => Promise<boolean>;
    openImageFile: (imageSrc: string, document: vscode.TextDocument) => Promise<void>;
    pickImageForInsertion: (document: vscode.TextDocument, webview: vscode.Webview, requestId: string) => Promise<void>;
    saveImageFromDataUrl: (dataUrl: string, mimeType: string, document: vscode.TextDocument, webview: vscode.Webview, options?: SaveImageBytesOptions) => Promise<boolean>;
    saveImageFromUri: (rawUri: string, document: vscode.TextDocument, webview: vscode.Webview, options?: { altText?: string; requestId?: string }) => Promise<void>;
    getImageTooLargeMessage: () => string;
    resolveImageSrcForWebview: (imageSrc: string, document: vscode.TextDocument, webview: vscode.Webview) => Promise<string | null>;
    resolveLinkOpenTarget: (rawUrl: string, document: vscode.TextDocument) => Promise<LinkOpenTarget>;
    htmlToClipboardMarkdown: (html: string, document: vscode.TextDocument) => string;
    updateSharedTocPanelWidth: (width: unknown) => void;
    getLastCalloutService: () => CalloutService | undefined;
    setLastCalloutService: (service: CalloutService) => void;
    postSettingsToAllPanels: () => void;
    closeResidualCustomTabs: (uri: vscode.Uri) => Promise<void>;
}

async function handleExportAndTranscriptionMessage(
    message: WebviewInboundMessage,
    ctx: WebviewMessageRouterContext
): Promise<boolean> {
    const { vscodeApi, document, documentKey, webviewPanel } = ctx;
    switch (message.type) {
        case 'transcription':
            if (
                !ctx.isEditorDisposed() &&
                ctx.isCurrentPanel() &&
                (message.action === 'load' || webviewPanel.active)
            ) {
                await ctx.getTranscriptionController().handle(
                    documentKey,
                    message.action,
                    message.id,
                    message.source,
                    message.requestId
                );
            }
            return true;
        case 'exportHtml':
            if (!ctx.isActiveCurrentEditor()) { return true; }
            try {
                await exportHtml(ctx.extensionContext.extensionUri, document.uri, ctx.captureExport, ctx.resolveExportImage);
            } catch (error) {
                void vscodeApi.window.showErrorMessage(`HTML export failed: ${sanitizeNotificationText(error instanceof Error ? error.message : String(error))}`);
            }
            return true;
        case 'exportWord':
            if (!ctx.isActiveCurrentEditor()) { return true; }
            try {
                await exportWord(ctx.extensionContext.extensionUri, document.uri, ctx.captureExport, ctx.resolveExportImage);
            } catch (error) {
                void vscodeApi.window.showErrorMessage(`Word export failed: ${sanitizeNotificationText(error instanceof Error ? error.message : String(error))}`);
            }
            return true;
        case 'exportMarkdownZip':
            if (!ctx.isActiveCurrentEditor()) { return true; }
            try {
                await exportMarkdownZip(document.uri, ctx.captureExport, ctx.resolveExportImage);
            } catch (error) {
                void vscodeApi.window.showErrorMessage(`Markdown ZIP export failed: ${sanitizeNotificationText(error instanceof Error ? error.message : String(error))}`);
            }
            return true;
        case 'openPdfPreview':
            if (!ctx.isActiveCurrentEditor()) { return true; }
            try {
                await ctx.getPdfPreviewProvider().open(document, ctx.captureExport, ctx.resolveExportImage);
            } catch (error) {
                void vscodeApi.window.showErrorMessage(sanitizeNotificationText(error instanceof Error ? error.message : String(error)));
            }
            return true;
        default:
            return false;
    }
}

async function handleSyncAndLifecycleMessage(
    message: WebviewInboundMessage,
    ctx: WebviewMessageRouterContext
): Promise<boolean> {
    const { vscodeApi, document, documentKey, webviewPanel } = ctx;
    switch (message.type) {
        case 'syncSnapshotFailed':
            if (typeof message.requestId === 'string') {
                ctx.settleSyncSnapshotRequest(message.requestId, null);
            }
            return true;
        case 'syncSnapshot':
            if (typeof message.requestId === 'string') {
                ctx.settleSyncSnapshotRequest(
                    message.requestId,
                    {
                        content: typeof message.content === 'string' ? message.content : '',
                        revision: ctx.normalizeWebviewRevision(message.revision),
                        selection: isEditorTextSelection(message.selection) ? message.selection : null,
                    }
                );
            }
            return true;
        case 'update':
            if (ctx.getUnresolvedExternalChangeId() !== 0) {
                ctx.postExternalDocumentUpdate();
                return true;
            }
            ctx.queueWebviewUpdate(
                typeof message.content === 'string' ? message.content : '',
                ctx.normalizeWebviewRevision(message.revision)
            );
            if (ctx.getActiveWillSaveCount() === 0) {
                void ctx.flushPendingWebviewUpdate();
            }
            return true;
        case 'saveDocument':
            await ctx.enqueueTerminalAction(async () => {
                if (ctx.isEditorDisposed() || !ctx.isCurrentPanel()) {
                    return;
                }
                if (ctx.getUnresolvedExternalChangeId() !== 0) {
                    ctx.postExternalDocumentUpdate();
                    ctx.reportSaveSyncFailure('an external edit conflict is unresolved', { manual: true });
                    return;
                }
                ctx.queueWebviewUpdate(
                    typeof message.content === 'string' ? message.content : '',
                    ctx.normalizeWebviewRevision(message.revision)
                );
                if (
                    await ctx.flushAllPendingWebviewUpdates() &&
                    !ctx.isEditorDisposed() &&
                    ctx.isCurrentPanel()
                ) {
                    ctx.setSynchronizedProgrammaticSaveInProgress(true);
                    let saved = false;
                    try {
                        saved = await document.save();
                    } catch (error) {
                        console.error('[saveDocument] Failed to save document:', error);
                        saved = false;
                    } finally {
                        ctx.setSynchronizedProgrammaticSaveInProgress(false);
                    }
                    if (saved) {
                        ctx.setSaveSyncWarningShown(false);
                        ctx.cancelPendingSaveSyncRetry();
                    } else {
                        void vscodeApi.window.showErrorMessage(
                            'ManulDown synchronized the edit, but VS Code could not save the Markdown file.'
                        );
                    }
                }
            });
            return true;
        case 'externalUpdateApplied':
            if (
                typeof message.changeId === 'number' &&
                Number.isFinite(message.changeId) &&
                Math.floor(message.changeId) === ctx.getUnresolvedExternalChangeId()
            ) {
                ctx.setUnresolvedExternalChangeId(0);
                // The Webview now shows the current document, so its
                // revision has nothing left to write.
                ctx.markWebviewRevisionApplied(ctx.normalizeWebviewRevision(message.revision));
            }
            return true;
        case 'externalEditConflict':
            if (typeof message.changeId === 'number' && Number.isFinite(message.changeId)) {
                void ctx.promptForExternalEditResolution(Math.floor(message.changeId));
            }
            return true;
        case 'ready': {
            // Send initial content to webview
            const initialHtml = ctx.renderDocumentHtml();
            if (initialHtml === null) {
                ctx.setWebviewLoadFailed(true);
                webviewPanel.webview.postMessage({ type: 'loadError' });
            } else {
                ctx.resetSyncStateForInit(document.getText());
                webviewPanel.webview.postMessage({
                    type: 'init',
                    content: initialHtml,
                    selection: ctx.takePendingSourceSelection(document, ctx.markdownDocument),
                    settings: ctx.getWebviewSettings(),
                });
                ctx.markPanelInitialized(webviewPanel);
                ctx.reconnectTranscription(documentKey);
                void ctx.runBacklinksScan();
                if (ctx.consumePendingRecordingPanel(documentKey)) {
                    void webviewPanel.webview.postMessage({ type: 'showRecording' });
                }
            }
            await ctx.postCustomSlashCommands(webviewPanel.webview);
            return true;
        }
        case 'closeEditorTab':
            await ctx.enqueueTerminalAction(async () => {
                if (ctx.isEditorDisposed() || !ctx.isCurrentPanel()) {
                    return;
                }
                if (ctx.getUnresolvedExternalChangeId() !== 0) {
                    ctx.postExternalDocumentUpdate();
                    return;
                }
                ctx.queueWebviewUpdate(
                    typeof message.content === 'string' ? message.content : '',
                    ctx.normalizeWebviewRevision(message.revision)
                );
                if (
                    await ctx.flushAllPendingWebviewUpdates() &&
                    !ctx.isEditorDisposed() &&
                    ctx.isCurrentPanel()
                ) {
                    // The flush can take long enough for focus to move to a
                    // different tab. Close the originating custom-editor tab,
                    // never whichever editor happens to be active now.
                    await ctx.closeResidualCustomTabs(document.uri);
                }
            });
            return true;
        default:
            return false;
    }
}

async function handleWorkspaceLinkMessage(
    message: WebviewInboundMessage,
    ctx: WebviewMessageRouterContext
): Promise<boolean> {
    const { vscodeApi, document, webviewPanel, constants } = ctx;
    switch (message.type) {
        case 'backlinks':
            if (
                !ctx.isEditorDisposed() &&
                ctx.isCurrentPanel() &&
                (message.action === 'load' || message.action === 'close' || webviewPanel.active)
            ) {
                if (message.action === 'load') {
                    const requestId = typeof message.requestId === 'number' && Number.isFinite(message.requestId)
                        ? Math.floor(message.requestId)
                        : undefined;
                    void ctx.runBacklinksScan(requestId);
                } else if (message.action === 'close') {
                    ctx.cancelScheduledBacklinksRefresh();
                    ctx.cancelBacklinksScan();
                } else if (message.action === 'open' && ctx.isActiveCurrentEditor() && typeof message.id === 'string') {
                    const targetUri = ctx.backlinksUrisById.get(message.id);
                    const targetFolder = targetUri ? vscodeApi.workspace.getWorkspaceFolder(targetUri) : undefined;
                    if (!targetUri || !targetFolder) {
                        void vscodeApi.window.showErrorMessage('Could not open this backlink. The file may have moved or become unavailable.');
                        return true;
                    }
                    const safe = await isUriSecurelyWithinDirectory(
                        targetUri,
                        targetFolder.uri,
                        componentUri => vscodeApi.workspace.fs.stat(componentUri)
                    );
                    if (!safe || !ctx.isActiveCurrentEditor()) {
                        if (!safe) {
                            void vscodeApi.window.showErrorMessage('Could not open this backlink. The file may have moved or become unavailable.');
                        }
                        return true;
                    }
                    try {
                        await vscodeApi.commands.executeCommand('vscode.open', targetUri);
                    } catch {
                        void vscodeApi.window.showErrorMessage('Could not open this backlink. The file may have moved or become unavailable.');
                    }
                }
            }
            return true;
        case 'requestPastedPathLink': {
            const requestId = typeof message.requestId === 'string'
                ? message.requestId
                : '';
            const pathText = typeof message.pathText === 'string'
                ? message.pathText
                : '';
            const activePastedPathLinkRequestId = ctx.getActivePastedPathLinkRequestId();
            if (
                !constants.pastedPathLinkRequestIdPattern.test(requestId) ||
                ctx.isEditorDisposed() ||
                !ctx.isCurrentPanel() ||
                !webviewPanel.active ||
                pathText.length > 4096 ||
                activePastedPathLinkRequestId !== null
            ) {
                if (requestId && requestId.length <= 64) {
                    ctx.postPastedPathLinkRejection(requestId);
                }
                return true;
            }

            ctx.setActivePastedPathLinkRequestId(requestId);
            try {
                const selection = await ctx.workspaceLinkPicker
                    .resolvePastedAbsolutePath(document, pathText);
                if (
                    ctx.isEditorDisposed() ||
                    !ctx.isCurrentPanel() ||
                    !webviewPanel.active ||
                    ctx.getActivePastedPathLinkRequestId() !== requestId
                ) {
                    return true;
                }
                if (!selection) {
                    ctx.postPastedPathLinkRejection(requestId);
                    return true;
                }
                void webviewPanel.webview.postMessage({
                    type: 'pastedPathLinkResolved',
                    requestId,
                    linkKind: selection.kind,
                    href: selection.href,
                });
            } catch (error) {
                console.error('[path link] Failed to validate a pasted path:', error);
                if (!ctx.isEditorDisposed()) {
                    ctx.postPastedPathLinkRejection(requestId);
                }
            } finally {
                if (ctx.getActivePastedPathLinkRequestId() === requestId) {
                    ctx.setActivePastedPathLinkRequestId(null);
                }
            }
            return true;
        }
        case 'requestWorkspaceLinkSuggestions': {
            const requestId = typeof message.requestId === 'string'
                ? message.requestId
                : '';
            const query = typeof message.query === 'string'
                ? message.query
                : '';
            if (
                !constants.workspaceLinkSuggestionRequestIdPattern
                    .test(requestId) ||
                ctx.isEditorDisposed() ||
                !ctx.isCurrentPanel() ||
                !webviewPanel.active ||
                query.length < 2 ||
                query.length > 256 ||
                query !== query.trim() ||
                ctx.getActiveWorkspaceLinkRequest() !== null
            ) {
                if (
                    constants.workspaceLinkSuggestionRequestIdPattern
                        .test(requestId) &&
                    requestId.length <= 64
                ) {
                    ctx.postWorkspaceLinkSuggestions(requestId, query.slice(0, 256), []);
                }
                return true;
            }
            ctx.enqueueWorkspaceLinkSuggestionRequest({ requestId, query });
            return true;
        }
        case 'cancelWorkspaceLinkSuggestions': {
            const requestId = typeof message.requestId === 'string'
                ? message.requestId
                : '';
            if (!constants.workspaceLinkSuggestionRequestIdPattern.test(requestId)) {
                return true;
            }
            if (ctx.getQueuedWorkspaceLinkSuggestionRequest()?.requestId === requestId) {
                ctx.setQueuedWorkspaceLinkSuggestionRequest(null);
            }
            const activeSuggestionRequest = ctx.getActiveWorkspaceLinkSuggestionRequest();
            if (
                activeSuggestionRequest &&
                activeSuggestionRequest.requestId === requestId
            ) {
                activeSuggestionRequest.cancellation.cancel();
            }
            if (ctx.getWorkspaceLinkSuggestionSession()?.requestId === requestId) {
                ctx.setWorkspaceLinkSuggestionSession(null);
            }
            return true;
        }
        case 'resolveWorkspaceLinkSuggestion': {
            const requestId = typeof message.requestId === 'string'
                ? message.requestId
                : '';
            const searchRequestId = typeof message.searchRequestId === 'string'
                ? message.searchRequestId
                : '';
            const candidateId = typeof message.candidateId === 'string'
                ? message.candidateId
                : '';
            const session = ctx.getWorkspaceLinkSuggestionSession();
            let candidateUri: vscode.Uri | null = null;
            if (
                constants.workspaceLinkRequestIdPattern.test(requestId) &&
                constants.workspaceLinkSuggestionRequestIdPattern
                    .test(searchRequestId) &&
                constants.workspaceLinkSuggestionCandidateIdPattern
                    .test(candidateId) &&
                session !== null &&
                session.requestId === searchRequestId &&
                Date.now() - session.createdAt <=
                    constants.workspaceLinkSuggestionSessionMaxAgeMs
            ) {
                candidateUri = session.candidates.get(candidateId) || null;
            }
            if (
                !candidateUri ||
                ctx.isEditorDisposed() ||
                !ctx.isCurrentPanel() ||
                !webviewPanel.active ||
                ctx.getActiveWorkspaceLinkRequest() !== null
            ) {
                if (requestId && requestId.length <= 64) {
                    ctx.postWorkspaceLinkCancellation(requestId);
                }
                return true;
            }

            // Consume the host-held candidate before awaiting any
            // filesystem work so forged or replayed selections fail.
            ctx.setWorkspaceLinkSuggestionSession(null);
            ctx.clearWorkspaceLinkSuggestionState();
            const cancellation = new vscodeApi.CancellationTokenSource();
            ctx.setActiveWorkspaceLinkRequest({ requestId, cancellation });
            try {
                const selection = await ctx.workspaceLinkPicker
                    .resolveWorkspaceFileSuggestion(
                        document,
                        candidateUri,
                        cancellation.token
                    );
                if (
                    cancellation.token.isCancellationRequested ||
                    ctx.isEditorDisposed() ||
                    !ctx.isCurrentPanel() ||
                    !webviewPanel.active ||
                    ctx.getActiveWorkspaceLinkRequest()?.requestId !== requestId
                ) {
                    return true;
                }
                if (!selection) {
                    ctx.postWorkspaceLinkCancellation(requestId);
                    return true;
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
                    if (!ctx.isEditorDisposed()) {
                        ctx.postWorkspaceLinkCancellation(requestId);
                    }
                }
            } finally {
                if (ctx.getActiveWorkspaceLinkRequest()?.requestId === requestId) {
                    ctx.setActiveWorkspaceLinkRequest(null);
                }
                cancellation.dispose();
            }
            return true;
        }
        case 'requestLinkInputResolution': {
            const requestId = typeof message.requestId === 'string'
                ? message.requestId
                : '';
            const rawInput = typeof message.input === 'string'
                ? message.input
                : '';
            const activeWorkspaceLinkRequest = ctx.getActiveWorkspaceLinkRequest();
            if (
                !constants.workspaceLinkRequestIdPattern.test(requestId) ||
                ctx.isEditorDisposed() ||
                !ctx.isCurrentPanel() ||
                !webviewPanel.active ||
                rawInput.length > 4096 ||
                activeWorkspaceLinkRequest !== null
            ) {
                if (requestId && requestId.length <= 64) {
                    ctx.postWorkspaceLinkCancellation(requestId);
                }
                return true;
            }

            ctx.clearWorkspaceLinkSuggestionState();
            const cancellation = new vscodeApi.CancellationTokenSource();
            ctx.setActiveWorkspaceLinkRequest({ requestId, cancellation });
            try {
                const selection = await ctx.workspaceLinkPicker.resolveLinkInput(
                    document,
                    rawInput,
                    cancellation.token
                );
                if (
                    cancellation.token.isCancellationRequested ||
                    ctx.isEditorDisposed() ||
                    !ctx.isCurrentPanel() ||
                    !webviewPanel.active ||
                    ctx.getActiveWorkspaceLinkRequest()?.requestId !== requestId
                ) {
                    return true;
                }
                if (!selection) {
                    ctx.postWorkspaceLinkCancellation(requestId);
                    return true;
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
                if (!ctx.isEditorDisposed() && !cancellation.token.isCancellationRequested) {
                    ctx.postWorkspaceLinkCancellation(requestId);
                }
            } finally {
                if (ctx.getActiveWorkspaceLinkRequest()?.requestId === requestId) {
                    ctx.setActiveWorkspaceLinkRequest(null);
                }
                cancellation.dispose();
            }
            return true;
        }
        case 'cancelWorkspaceLinkRequest': {
            const requestId = typeof message.requestId === 'string'
                ? message.requestId
                : '';
            const activeRequest = ctx.getActiveWorkspaceLinkRequest();
            if (!activeRequest) {
                return true;
            }
            if (
                constants.workspaceLinkRequestIdPattern.test(requestId) &&
                activeRequest.requestId === requestId
            ) {
                activeRequest.cancellation.cancel();
            }
            return true;
        }
        case 'openLink':
            if (
                typeof message.url === 'string' &&
                !ctx.isEditorDisposed() &&
                ctx.isCurrentPanel() &&
                webviewPanel.active
            ) {
                const target = await ctx.resolveLinkOpenTarget(message.url, document);
                if (ctx.isEditorDisposed() || !webviewPanel.active || !ctx.isCurrentPanel()) {
                    return true;
                }
                if (target.uri === null) {
                    void vscodeApi.window.showErrorMessage(target.message);
                } else {
                    try {
                        if (target.external) {
                            if (!await vscodeApi.env.openExternal(target.uri)) {
                                void vscodeApi.window.showErrorMessage('Could not open this link.');
                            }
                        } else {
                            await vscodeApi.commands.executeCommand('vscode.open', target.uri);
                        }
                    } catch {
                        void vscodeApi.window.showErrorMessage('Could not open this link. The file may have moved or become unavailable.');
                    }
                }
            }
            return true;
        default:
            return false;
    }
}

async function handleImageAndCleanupMessage(
    message: WebviewInboundMessage,
    ctx: WebviewMessageRouterContext
): Promise<boolean> {
    const { vscodeApi, document, documentKey, webviewPanel } = ctx;
    switch (message.type) {
        case 'cleanupUnusedImages':
            if (!ctx.isEditorDisposed() && ctx.isCurrentPanel() && webviewPanel.active) {
                await ctx.runUnusedImageCleanupInEditor(document.uri);
            }
            return true;
        case 'cleanupUnusedImagesResponse': {
            if (!ctx.isActiveCurrentEditor()) { return true; }
            const requestId = typeof message.requestId === 'string' ? message.requestId : '';
            const pending = ctx.pendingImageCleanupRequests.get(requestId);
            if (pending && pending.documentKey === documentKey) {
                ctx.pendingImageCleanupRequests.delete(requestId);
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
            return true;
        }
        case 'cleanupUnusedImagesPreview': {
            if (!ctx.isActiveCurrentEditor()) { return true; }
            const requestId = typeof message.requestId === 'string' ? message.requestId : '';
            const imageId = typeof message.imageId === 'string' ? message.imageId : '';
            const pending = ctx.pendingImageCleanupRequests.get(requestId);
            const candidate = pending && pending.documentKey === documentKey
                ? pending.candidatesById.get(imageId)
                : undefined;
            if (candidate) {
                const safe = await isUriSecurelyWithinDirectory(
                    candidate.uri,
                    candidate.workspaceRoot,
                    componentUri => vscodeApi.workspace.fs.stat(componentUri)
                );
                if (safe && ctx.isActiveCurrentEditor()) {
                    void vscodeApi.commands.executeCommand('vscode.open', candidate.uri, {
                        preview: true,
                        preserveFocus: true,
                    });
                }
            }
            return true;
        }
        case 'openImage':
            if (
                typeof message.src === 'string' &&
                !ctx.isEditorDisposed() &&
                ctx.isCurrentPanel() &&
                webviewPanel.active
            ) {
                // Open the image file in VSCode
                await ctx.openImageFile(message.src, document);
            }
            return true;
        case 'requestImageFile': {
            const requestId = typeof message.requestId === 'string' ? message.requestId : '';
            if (!ctx.isActiveCurrentEditor()) {
                if (requestId && !ctx.isEditorDisposed()) {
                    void webviewPanel.webview.postMessage({ type: 'imageInsertFailed', requestId });
                }
                return true;
            }
            await ctx.pickImageForInsertion(
                document,
                webviewPanel.webview,
                requestId
            );
            return true;
        }
        case 'saveImage': {
            const requestId = typeof message.requestId === 'string'
                ? message.requestId
                : undefined;
            if (!ctx.isActiveCurrentEditor()) {
                if (requestId && !ctx.isEditorDisposed()) {
                    void webviewPanel.webview.postMessage({ type: 'imageInsertFailed', requestId });
                }
                return true;
            }
            // Save the pasted image as a file
            await ctx.saveImageFromDataUrl(
                typeof message.dataUrl === 'string' ? message.dataUrl : '',
                typeof message.mimeType === 'string' ? message.mimeType : '',
                document,
                webviewPanel.webview,
                {
                    insert: message.insert !== false,
                    showNotification: message.insert === false,
                    altText: typeof message.altText === 'string' ? message.altText : undefined,
                    requestId,
                }
            );
            return true;
        }
        case 'saveImageFromUri': {
            const requestId = typeof message.requestId === 'string'
                ? message.requestId
                : undefined;
            if (!ctx.isActiveCurrentEditor()) {
                if (requestId && !ctx.isEditorDisposed()) {
                    void webviewPanel.webview.postMessage({ type: 'imageInsertFailed', requestId });
                }
                return true;
            }
            // URI strings from clipboard/drag data are untrusted.
            await ctx.saveImageFromUri(
                typeof message.uri === 'string' ? message.uri : '',
                document,
                webviewPanel.webview,
                {
                    altText: typeof message.altText === 'string' ? message.altText : undefined,
                    requestId,
                }
            );
            return true;
        }
        case 'imageImportTooLarge':
            if (!ctx.isActiveCurrentEditor()) { return true; }
            void vscodeApi.window.showErrorMessage(ctx.getImageTooLargeMessage());
            return true;
        case 'resolveImageSrc': {
            if (ctx.isEditorDisposed() || !ctx.isCurrentPanel()) {
                return true;
            }
            const resolvedSrc = await ctx.resolveImageSrcForWebview(
                typeof message.src === 'string' ? message.src : '',
                document,
                webviewPanel.webview
            );
            if (!ctx.isEditorDisposed() && ctx.isCurrentPanel()) {
                webviewPanel.webview.postMessage({
                    type: 'resolvedImageSrc',
                    requestId: message.requestId,
                    resolvedSrc,
                });
            }
            return true;
        }
        case 'imageCopyFailed':
            if (!ctx.isActiveCurrentEditor()) { return true; }
            void vscodeApi.window.showWarningMessage(
                'Could not copy image data. Text and image references were copied instead. Remote images must allow cross-origin access.'
            );
            return true;
        default:
            return false;
    }
}

async function handleUiAndClipboardMessage(
    message: WebviewInboundMessage,
    ctx: WebviewMessageRouterContext
): Promise<boolean> {
    const { vscodeApi, document, webviewPanel } = ctx;
    switch (message.type) {
        case 'markdownCopyFocus':
            if (!ctx.isEditorDisposed()) {
                ctx.updateMarkdownCopyFocus(webviewPanel, message.focused === true);
            }
            return true;
        case 'requestCustomSlashCommands':
            if (!ctx.isActiveCurrentEditor()) { return true; }
            await ctx.postCustomSlashCommands(webviewPanel.webview);
            return true;
        case 'openSettings':
            if (!ctx.isEditorDisposed() && ctx.isCurrentPanel() && webviewPanel.active) {
                await vscodeApi.commands.executeCommand(
                    'workbench.action.openSettings',
                    '@ext:ktgrryt.manuldown'
                );
            }
            return true;
        case 'copyMarkdown':
            if (!ctx.isActiveCurrentEditor()) { return true; }
            if (
                typeof message.html === 'string' &&
                message.html &&
                message.html.length <= 2 * 1024 * 1024
            ) {
                try {
                    const markdown = ctx.htmlToClipboardMarkdown(message.html, document);
                    await vscodeApi.env.clipboard.writeText(markdown);
                } catch (error) {
                    console.error('[clipboard] Failed to copy Markdown:', error);
                    void vscodeApi.window.showErrorMessage('Could not copy the selection as Markdown.');
                }
            }
            return true;
        case 'writeClipboard':
            if (!ctx.isActiveCurrentEditor()) { return true; }
            {
                const requestId = typeof message.requestId === 'string' ? message.requestId : '';
                const text = typeof message.text === 'string' ? message.text : '';
                if (text.length > 2 * 1024 * 1024) {
                    if (requestId) {
                        webviewPanel.webview.postMessage({
                            type: 'clipboardWriteResult',
                            requestId,
                            success: false,
                            error: 'Clipboard text exceeds the maximum allowed size.',
                        });
                    }
                    return true;
                }
                try {
                    await vscodeApi.env.clipboard.writeText(text);
                    if (requestId && !ctx.isEditorDisposed() && ctx.isCurrentPanel()) {
                        void webviewPanel.webview.postMessage({
                            type: 'clipboardWriteResult',
                            requestId,
                            success: true,
                        });
                    }
                } catch (error) {
                    console.error('[clipboard] Failed to write clipboard:', error);
                    if (requestId && !ctx.isEditorDisposed() && ctx.isCurrentPanel()) {
                        void webviewPanel.webview.postMessage({
                            type: 'clipboardWriteResult',
                            requestId,
                            success: false,
                            error: error instanceof Error ? error.message : String(error),
                        });
                    }
                }
            }
            return true;
        case 'tocPanelWidthChanged':
            ctx.updateSharedTocPanelWidth(message.width);
            return true;
        case 'calloutServiceSelected':
            if (ctx.isActiveCurrentEditor() && isCalloutService(message.service) && message.service !== ctx.getLastCalloutService()) {
                ctx.setLastCalloutService(message.service);
                ctx.postSettingsToAllPanels();
            }
            return true;
        case 'switchEditorTab':
            if (!ctx.isActiveCurrentEditor()) { return true; }
            if (message.direction === 'next') {
                await vscodeApi.commands.executeCommand('workbench.action.nextEditor');
            } else if (message.direction === 'previous') {
                await vscodeApi.commands.executeCommand('workbench.action.previousEditor');
            }
            return true;
        default:
            return false;
    }
}

export async function routeWebviewMessage(
    rawMessage: unknown,
    ctx: WebviewMessageRouterContext
): Promise<void> {
    if (!rawMessage || typeof rawMessage !== 'object') {
        return;
    }
    const message = rawMessage as WebviewInboundMessage;
    if (await handleSyncAndLifecycleMessage(message, ctx)) { return; }
    if (await handleWorkspaceLinkMessage(message, ctx)) { return; }
    if (await handleImageAndCleanupMessage(message, ctx)) { return; }
    if (await handleExportAndTranscriptionMessage(message, ctx)) { return; }
    await handleUiAndClipboardMessage(message, ctx);
}
