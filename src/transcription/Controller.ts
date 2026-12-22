import * as vscode from 'vscode';
import { sanitizeNotificationText } from '../utils/notificationText';
import * as path from 'path';
import * as fs from 'fs/promises';
import { randomUUID } from 'crypto';
import { Assets, exists, Model, models } from './Assets';
import { Capture, captureCommand, Recognizer, Source } from './Processes';
import { Phase, Recording } from './Recording';
import {
    discardWorkspaceTranscript,
    formatTranscriptTimestamp,
    saveMarkdown,
    saveWorkspaceTranscript,
    scanWorkspaceTranscripts,
    Session,
    SessionStore,
    sourceLabels,
    timeLabel,
    TRANSCRIPTS_DIR_NAME,
} from './Sessions';
import { isNativePathWithinDirectory } from '../utils/workspaceLinks';
import { DEFAULT_TRANSCRIPTS_DIRECTORY, resolveAssetDirectoryNative } from '../utils/assetDirectory';
import { DateFormat, resolveDateFormat } from '../utils/dateFormat';

const modelKey = 'manulDown.transcription.model';
const DEFAULT_REMINDER_MINUTES = 120;
const recordingLabels = {
    starting: 'Opening input', recording: 'Recording', pausing: 'Pausing',
    paused: 'Paused', stopping: 'Finishing',
};

function formatReminderDuration(elapsedMs: number): string {
    const totalMinutes = Math.floor(Math.max(0, elapsedMs) / 60_000);
    if (totalMinutes <= 0) {
        const seconds = Math.max(1, Math.floor(Math.max(0, elapsedMs) / 1000));
        return seconds === 1 ? '1 second' : `${seconds} seconds`;
    }
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    const parts: string[] = [];
    if (hours > 0) { parts.push(hours === 1 ? '1 hour' : `${hours} hours`); }
    if (minutes > 0) { parts.push(minutes === 1 ? '1 minute' : `${minutes} minutes`); }
    return parts.join(' ');
}

type HistoryScope = 'document' | 'project';
interface DocumentContext {
    doc: string;
    uri: vscode.Uri;
    docFsPath?: string;
    workspaceUri?: string;
    workspaceFsPath?: string;
    documentPath?: string;
    scanRoot?: string;
    scanRecursive: boolean;
    documentTranscriptDir?: string;
}
interface HistoryEntry {
    session: Session;
    scope: HistoryScope;
    documentLabel?: string;
}

function normalizeRelativePath(value: string): string {
    const normalized = value.replace(/\\/g, '/').replace(/^\.\//, '');
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function normalizeNativePath(value: string): string {
    const resolved = path.resolve(value);
    return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
}

function isFileUri(uri: vscode.Uri, raw?: string): boolean {
    if (typeof uri.scheme === 'string') { return uri.scheme === 'file'; }
    return typeof raw === 'string' && raw.startsWith('file:');
}

function sessionPreview(session: Session): string {
    let preview = '';
    for (const entry of session.entries) {
        const chunk = entry.text.replace(/\s+/g, ' ').trim();
        if (!chunk) { continue; }
        preview = preview ? `${preview} ${chunk}` : chunk;
        if (preview.length >= 120) { return preview.slice(0, 120); }
    }
    return preview;
}

export async function migrateTranscriptionModel(context: vscode.ExtensionContext) {
    const legacy = context.globalState.get<Model>(modelKey);
    if (!legacy || !Object.prototype.hasOwnProperty.call(models, legacy)) { return; }
    const config = vscode.workspace.getConfiguration('manulDown.transcription');
    if (legacy !== 'base' && config.inspect('model')?.globalValue === undefined) {
        await config.update('model', legacy, vscode.ConfigurationTarget.Global);
    }
    await context.globalState.update(modelKey, undefined);
}
export class TranscriptionController {
    private assets: Assets;
    private store: SessionStore;
    private selected = new Map<string, Session>();
    private active?: Recording;
    private confirmingDoc?: string;
    private setup?: AbortController;
    private setupDoc?: string;
    private pending = new Map<string, { tail: Promise<void> }>();
    private status?: vscode.StatusBarItem;
    private timer?: NodeJS.Timeout;
    private reminderBaseMs = 0;
    private reminderPrompt?: Recording;
    private decorationChanges = new vscode.EventEmitter<vscode.Uri>();
    private decorationProvider: vscode.Disposable;
    private tabDecoration?: { doc: string; phase: Exclude<Phase, 'ended'>; badge: vscode.FileDecoration };
    private disposed = false;
    private finishing = false;
    private command: vscode.Disposable;
    constructor(private context: vscode.ExtensionContext, private send: (doc: string, message: object) => void,
        private reveal: (doc: string) => Promise<void>) {
        const storage = context.globalStorageUri;
        // Desktop profiles can expose their native directory as vscode-userdata.
        // Convert it to a file URI before taking fsPath so UNC authorities survive too.
        const directory = storage.scheme === 'vscode-userdata' ? storage.with({ scheme: 'file' }) : storage;
        const root = path.join(directory.fsPath, 'transcription');
        this.assets = new Assets(root, context.asAbsolutePath('native/transcription'), context.secrets);
        this.store = new SessionStore(root);
        this.decorationProvider = vscode.window.registerFileDecorationProvider({
            onDidChangeFileDecorations: this.decorationChanges.event,
            provideFileDecoration: uri => this.tabDecoration?.doc === uri.toString() ? this.tabDecoration.badge : undefined,
        });
        this.command = vscode.commands.registerCommand('manulDown.transcriptionControls', () => {
            const doc = this.active?.session.document || this.setupDoc;
            if (doc) { return this.reveal(doc); }
        });
    }
    private snapshot(doc: string) {
        const live = this.active?.session.document === doc ? this.active : undefined;
        const session = live?.session ?? this.selected.get(doc);
        const ctx = this.docContext(doc);
        const canAutoSave = this.autoSave && Boolean(ctx.docFsPath) && this.workspaceTrusted;
        const autoSave = canAutoSave && (Boolean(live) || !session || Boolean(session.transcriptFile));
        this.send(doc, { type: 'transcriptionState', phase: live?.phase || (this.setupDoc === doc ? 'preparing' : 'idle'),
            busy: !!live?.busy, session, model: this.model, autoSave });
    }
    async controlActive(command: 'togglePause' | 'stop'): Promise<boolean> {
        if (this.disposed || this.finishing) { return false; }
        if (command === 'stop') {
            let handled = false;
            if (this.setup) {
                this.setup.abort();
                handled = true;
            }
            if (this.active && this.active.phase !== 'ended') {
                await this.active.stop();
                handled = true;
            }
            return handled;
        }
        const recording = this.active;
        if (!recording || recording.phase === 'ended' || recording.phase === 'stopping') {
            return false;
        }
        if (recording.phase === 'recording') {
            await recording.pause();
        } else if (recording.phase === 'paused') {
            recording.resume();
        }
        return true;
    }
    refresh(docs: Iterable<string>) {
        for (const doc of docs) { this.snapshot(doc); }
    }
    private readApplicationSetting(section: string, key: string): unknown {
        const config = vscode.workspace.getConfiguration(section);
        if (typeof config.inspect === 'function') {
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
                    if (candidate !== undefined) {
                        return candidate;
                    }
                }
                return undefined;
            }
        }
        return config.get<unknown>(key);
    }
    private get model(): Model {
        const raw = this.readApplicationSetting('manulDown.transcription', 'model');
        return typeof raw === 'string' && Object.prototype.hasOwnProperty.call(models, raw) ? raw as Model : 'base';
    }
    private get autoSave(): boolean {
        return vscode.workspace.getConfiguration('manulDown.transcription').get<boolean>('autoSave', true) !== false;
    }
    private get directorySetting(): string {
        return vscode.workspace.getConfiguration('manulDown.transcription').get<string>('directory', DEFAULT_TRANSCRIPTS_DIRECTORY);
    }
    private get dateFormat(): DateFormat {
        return resolveDateFormat(vscode.workspace.getConfiguration('manulDown').get<unknown>('dateFormat'));
    }
    private get showRecordingNotice(): boolean {
        const raw = this.readApplicationSetting('manulDown.security', 'showRecordingNotice');
        return typeof raw === 'boolean' ? raw : true;
    }
    private get reminderIntervalMs(): number {
        const raw = this.readApplicationSetting('manulDown.transcription', 'reminderMinutes');
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
            return DEFAULT_REMINDER_MINUTES * 60_000;
        }
        return raw > 0 ? raw * 60_000 : 0;
    }
    private get workspaceTrusted(): boolean {
        return typeof vscode.workspace.isTrusted === 'boolean' ? vscode.workspace.isTrusted : true;
    }
    private docContext(doc: string): DocumentContext {
        const uri = vscode.Uri.parse(doc);
        const docIsFile = isFileUri(uri, doc);
        const docFsPath = docIsFile && uri.fsPath ? uri.fsPath : undefined;
        const folder = vscode.workspace.getWorkspaceFolder?.(uri);
        const workspaceUri = folder?.uri.toString();
        const workspaceFsPath = folder && isFileUri(folder.uri, workspaceUri) && folder.uri.fsPath
            ? folder.uri.fsPath : undefined;

        let documentPath: string | undefined;
        if (docFsPath && workspaceFsPath && isNativePathWithinDirectory(docFsPath, workspaceFsPath)) {
            documentPath = path.relative(workspaceFsPath, docFsPath).replace(/\\/g, '/');
        } else if (uri.path) {
            documentPath = path.posix.basename(uri.path);
        }

        const scanRoot = workspaceFsPath ?? (docFsPath ? path.dirname(docFsPath) : undefined);
        let documentTranscriptDir: string | undefined;
        if (docFsPath) {
            try {
                const resolved = resolveAssetDirectoryNative(
                    docFsPath,
                    this.directorySetting,
                    DEFAULT_TRANSCRIPTS_DIRECTORY,
                    workspaceFsPath
                );
                if (resolved.usesDocumentName) {
                    documentTranscriptDir = resolved.directory;
                }
            } catch {
                // Leave undefined when the configured template is invalid.
            }
        }

        return {
            doc,
            uri,
            docFsPath,
            workspaceUri,
            workspaceFsPath,
            documentPath,
            scanRoot,
            scanRecursive: Boolean(workspaceFsPath),
            documentTranscriptDir,
        };
    }
    private isCurrentDocument(session: Session, ctx: DocumentContext): boolean {
        if (session.document && session.document === ctx.doc) {
            return true;
        }
        if (ctx.workspaceUri && session.documentPath && ctx.documentPath) {
            return normalizeRelativePath(session.documentPath) === normalizeRelativePath(ctx.documentPath);
        }
        if (session.transcriptFile && ctx.documentTranscriptDir &&
            normalizeNativePath(path.dirname(session.transcriptFile)) === normalizeNativePath(ctx.documentTranscriptDir)) {
            return true;
        }
        return false;
    }
    private documentLabel(session: Session): string | undefined {
        if (session.documentPath) { return session.documentPath; }
        if (session.transcriptFile) {
            const folder = path.basename(path.dirname(session.transcriptFile));
            if (folder && folder !== TRANSCRIPTS_DIR_NAME) { return folder; }
        }
        if (session.document) {
            try {
                const name = path.posix.basename(vscode.Uri.parse(session.document).path);
                if (name) { return name; }
            } catch {
                // Ignore unparseable document URI.
            }
        }
        return undefined;
    }
    private async collectHistory(doc: string): Promise<HistoryEntry[]> {
        const ctx = this.docContext(doc);
        const byId = new Map<string, Session>();

        if (ctx.scanRoot && this.workspaceTrusted) {
            const workspaceSessions = await scanWorkspaceTranscripts(ctx.scanRoot, {
                workspace: ctx.workspaceUri,
                workspaceFsPath: ctx.workspaceFsPath,
                directorySetting: this.directorySetting,
                recursive: ctx.scanRecursive,
                documentUriForRelative: ctx.workspaceFsPath
                    ? relativePath => {
                        const resolved = path.resolve(ctx.workspaceFsPath!, relativePath);
                        if (!isNativePathWithinDirectory(resolved, ctx.workspaceFsPath!)) { return ''; }
                        return vscode.Uri.file ? vscode.Uri.file(resolved).toString() : '';
                    }
                    : ctx.docFsPath
                        ? relativePath => {
                            const baseDir = path.dirname(ctx.docFsPath!);
                            const resolved = path.resolve(baseDir, relativePath);
                            if (!isNativePathWithinDirectory(resolved, baseDir)) { return ''; }
                            return vscode.Uri.file ? vscode.Uri.file(resolved).toString() : '';
                        }
                        : undefined,
            });
            for (const session of workspaceSessions) {
                byId.set(session.id, session);
            }
        }

        const activeSessionId = this.active?.session.id;
        const drafts = await this.store.history(doc, ctx.workspaceUri);
        for (const draft of drafts) {
            if (activeSessionId && draft.id === activeSessionId) {
                continue;
            }
            if (!byId.has(draft.id)) {
                byId.set(draft.id, draft);
            }
        }
        if (activeSessionId) {
            byId.delete(activeSessionId);
        }

        const entries: HistoryEntry[] = [...byId.values()].map(session => {
            const scope: HistoryScope = this.isCurrentDocument(session, ctx) ? 'document' : 'project';
            return { session, scope, documentLabel: this.documentLabel(session) };
        });

        entries.sort((a, b) => {
            if (a.scope !== b.scope) { return a.scope === 'document' ? -1 : 1; }
            return b.session.created - a.session.created;
        });
        return entries;
    }
    private async persist(session: Session) {
        // During active recording, keep frequent updates in extension globalStorage.
        if (session.ownerPid !== undefined) {
            await this.store.write(session);
            return;
        }
        // Finished recording with no captured speech: avoid creating empty folders or stale drafts.
        if (!session.entries.length) {
            if (session.error) {
                await this.store.write(session);
            } else {
                await this.store.discard(session);
            }
            return;
        }

        const ctx = this.docContext(session.document);
        const canSaveToWorkspace = this.autoSave && Boolean(ctx.docFsPath) && this.workspaceTrusted;
        if (canSaveToWorkspace && ctx.docFsPath) {
            try {
                const filePath = await saveWorkspaceTranscript(session, ctx.docFsPath, {
                    documentLabel: ctx.documentPath,
                    directorySetting: this.directorySetting,
                    workspaceFsPath: ctx.workspaceFsPath,
                    dateFormat: this.dateFormat,
                });
                session.transcriptFile = filePath;
                session.savedFile = vscode.Uri.file ? vscode.Uri.file(filePath).toString() : filePath;
                await this.store.discard(session);
                return;
            } catch (error) {
                const message = sanitizeNotificationText(error instanceof Error ? error.message : String(error));
                void vscode.window.showWarningMessage(
                    'ManulDown could not save the transcript to the workspace folder; kept in local recovery history. ' + message
                );
            }
        }
        await this.store.write(session);
    }
    private async load(doc: string) {
        if (!this.selected.has(doc)) {
            const latest = (await this.collectHistory(doc)).find(entry => entry.scope === 'document')?.session;
            if (latest && !this.selected.has(doc)) { this.selected.set(doc, latest); }
        }
        this.snapshot(doc);
    }
    private async history(doc: string, requestId: unknown) {
        const entries = await this.collectHistory(doc);
        this.send(doc, { type: 'transcriptionHistory', requestId, items: entries.map(({ session, scope, documentLabel }) => ({
            id: session.id, created: session.created, duration: timeLabel(session.elapsedMs),
            preview: sessionPreview(session), model: session.model,
            source: session.source === 'both' && session.entries.every(entry => entry.source)
                ? `${sourceLabels.mic} + ${sourceLabels.system}` : sourceLabels[session.source],
            scope,
            ...(documentLabel ? { documentLabel } : {}),
        })) });
    }
    private async idleAction(doc: string, action: unknown, id: unknown, source: unknown, requestId: unknown) {
        if (action === 'load') { await this.load(doc); return; }
        if (action === 'history') { await this.history(doc, requestId); return; }
        if (action === 'start' && (source === 'mic' || source === 'system' || source === 'both')) {
            await this.start(doc, source);
            return;
        }
        if (action === 'save') {
            const session = this.selected.get(doc);
            if (session && session.id === id) { await this.export(session); }
        } else if ((action === 'open' || action === 'discard') && typeof id === 'string') {
            const entries = await this.collectHistory(doc);
            const item = entries.find(entry => entry.session.id === id)?.session;
            if (action === 'open' && item) { this.selected.set(doc, item); }
            if (action === 'discard' && item) {
                const ctx = this.docContext(doc);
                if (item.transcriptFile) {
                    const discarded = ctx.scanRoot && this.workspaceTrusted
                        ? await discardWorkspaceTranscript(item.transcriptFile, ctx.scanRoot)
                        : false;
                    if (!discarded) {
                        void vscode.window.showWarningMessage('Could not delete the transcript file from the workspace.');
                        if (requestId !== undefined) { await this.history(doc, requestId); }
                        this.snapshot(doc);
                        return;
                    }
                }
                await this.store.discard(item);
                for (const [otherDoc, selected] of this.selected) {
                    if (otherDoc !== doc && selected.id === id) {
                        this.selected.delete(otherDoc);
                        this.snapshot(otherDoc);
                    }
                }
            }
            if ((!item || action === 'discard') && this.selected.get(doc)?.id === id) {
                this.selected.delete(doc);
            }
            if (action === 'open' && !item) {
                void vscode.window.showWarningMessage('This recording is no longer in the history.');
            }
            if (action === 'discard' && requestId !== undefined) { await this.history(doc, requestId); }
        }
        this.snapshot(doc);
    }
    private async discardActivePaused(doc: string, recording: Recording) {
        const session = recording.session;
        recording.dispose();
        if (this.active === recording) {
            this.active = undefined;
            this.reminderBaseMs = 0;
            this.reminderPrompt = undefined;
            clearInterval(this.timer);
            this.status?.hide();
        }
        await this.store.discard(session);
        if (this.selected.get(doc)?.id === session.id) {
            this.selected.delete(doc);
        }
        this.updateTabDecoration();
        this.snapshot(doc);
    }
    async handle(doc: string, action: unknown, id?: unknown, source?: unknown, requestId?: unknown) {
        try {
            const recording = this.active?.session.document === doc ? this.active : undefined;
            if (action === 'pause') { await recording?.pause(); return; }
            if (action === 'resume') { recording?.resume(); return; }
            if (action === 'stop') {
                if (this.setupDoc === doc) { this.setup?.abort(); }
                await recording?.stop(); return;
            }
            if (action === 'discard' && recording?.phase === 'paused') {
                await this.discardActivePaused(doc, recording);
                return;
            }
            if (recording || this.setupDoc === doc) { this.snapshot(doc); return; }
            // Reopening history while a discard or export is pending must see the completed change.
            const queue = this.pending.get(doc) ?? { tail: Promise.resolve() };
            this.pending.set(doc, queue);
            const run = async () => {
                if (this.disposed || this.finishing || this.pending.get(doc) !== queue) { return; }
                if (this.active?.session.document === doc) { this.snapshot(doc); return; }
                await this.idleAction(doc, action, id, source, requestId);
            };
            const work = queue.tail.then(run, run);
            queue.tail = work;
            try { await work; }
            finally { if (this.pending.get(doc) === queue && queue.tail === work) { this.pending.delete(doc); } }
        } catch (error) {
            if (action === 'history' || (action === 'discard' && requestId !== undefined)) {
                this.send(doc, { type: 'transcriptionHistory', requestId, error: true });
            } else if ((error as Error)?.name !== 'AbortError') {
                void vscode.window.showErrorMessage('ManulDown · ' + sanitizeNotificationText(error instanceof Error ? error.message : String(error)));
            }
        }
    }
    private async prepare<T>(work: (signal: AbortSignal, report: (message: string) => void) => Promise<T>, controller: AbortController) {
        return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'ManulDown · Local transcription', cancellable: true },
            async (progress, token) => {
                const cancel = token.onCancellationRequested(() => controller.abort());
                let last = '';
                try { return await work(controller.signal, message => { if (last !== message) { last = message; progress.report({ message }); } }); }
                finally { cancel.dispose(); }
            });
    }
    private checkLocal() {
        if (vscode.env.uiKind !== vscode.UIKind.Desktop) {
            throw new Error('Open this document in the VS Code desktop app to use local transcription.');
        }
        if (this.context.extension.extensionKind !== vscode.ExtensionKind.UI) {
            throw new Error('ManulDown is running on a remote host. Open a local VS Code window to record audio from this computer.');
        }
        const scheme = this.context.globalStorageUri.scheme;
        if (scheme !== 'file' && scheme !== 'vscode-userdata') {
            throw new Error('Local transcription requires extension storage backed by a filesystem directory.');
        }
    }
    private async confirmRecordingNotice(): Promise<boolean> {
        if (!this.showRecordingNotice) { return true; }
        const startLabel = 'Start Recording';
        const choice = await vscode.window.showWarningMessage(
            'Notify participants and obtain any required permissions before recording.',
            {
                modal: true,
                detail: 'Audio is processed locally on this device and is not sent over the network. You can disable this notice in Settings (manulDown.security.showRecordingNotice).',
            },
            startLabel
        );
        return choice === startLabel;
    }
    private async start(doc: string, source: Source) {
        this.checkLocal();
        if (this.active || this.setup || this.confirmingDoc) { throw new Error('Another recording or download is in progress.'); }
        this.confirmingDoc = doc;
        let confirmed = false;
        let stillOpen = false;
        try {
            confirmed = await this.confirmRecordingNotice();
            stillOpen = this.confirmingDoc === doc;
        } finally {
            if (this.confirmingDoc === doc) { this.confirmingDoc = undefined; }
        }
        if (!confirmed || !stillOpen || this.disposed || this.finishing) {
            if (stillOpen) { this.snapshot(doc); }
            return;
        }
        if (this.active || this.setup) { throw new Error('Another recording or download is in progress.'); }
        const controller = this.setup = new AbortController();
        this.setupDoc = doc;
        const model = this.model;
        const ctx = this.docContext(doc);
        this.snapshot(doc);
        try {
            const resources = await this.prepare(async (signal, report) => {
                report('Verifying model…');
                const file = await this.assets.model(model, signal, report);
                const runtime = await this.assets.runtime(signal, report);
                const command = await captureCommand(runtime, source);
                return { runtime, command, file };
            }, controller);
            if (controller.signal.aborted) { return; }
            const session: Session = {
                id: randomUUID(), document: doc, documentPath: ctx.documentPath, workspace: ctx.workspaceUri,
                created: Date.now(), source, model, ownerPid: process.pid, completed: false, elapsedMs: 0, entries: [],
            };
            await this.store.write(session);
            if (controller.signal.aborted) { await this.store.discard(session); return; }
            this.selected.set(doc, session);
            const recording = new Recording(session, new Recognizer(resources.runtime, resources.file),
                (data, failure) => new Capture(resources.command, data, failure), draft => this.persist(draft),
                () => this.changed(doc), level => this.sendLevel(doc, level));
            this.active = recording;
            this.reminderBaseMs = 0;
            this.reminderPrompt = undefined;
            this.status ??= vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
            this.status.command = 'manulDown.transcriptionControls';
            this.status.tooltip = 'Control recording for ' + vscode.Uri.parse(doc).fsPath;
            this.timer = setInterval(() => this.refreshStatus(), 1000);
            try {
                recording.resume();
            } catch (error) {
                recording.dispose();
                if (this.active === recording) {
                    this.active = undefined;
                    this.reminderBaseMs = 0;
                    this.reminderPrompt = undefined;
                    clearInterval(this.timer);
                    this.status?.hide();
                    this.updateTabDecoration();
                }
                if (this.selected.get(doc)?.id === session.id) {
                    this.selected.delete(doc);
                }
                await this.store.discard(session).catch(() => {});
                throw error;
            }
        } finally { this.setup = undefined; this.setupDoc = undefined; this.snapshot(doc); }
    }
    private sendLevel(doc: string, level: number) {
        if (this.disposed || this.active?.session.document !== doc || this.active.phase !== 'recording') { return; }
        this.send(doc, { type: 'transcriptionLevel', level });
    }
    private changed(doc: string) {
        if (this.disposed) { return; }
        if (this.active?.phase === 'ended') {
            const error = this.active.session.error;
            this.active = undefined;
            this.reminderBaseMs = 0;
            this.reminderPrompt = undefined;
            clearInterval(this.timer);
            this.status?.hide();
            if (error) { void vscode.window.showErrorMessage('Recording interrupted: ' + sanitizeNotificationText(error)); }
        } else { this.refreshStatus(); }
        this.updateTabDecoration();
        this.snapshot(doc);
    }
    private updateTabDecoration() {
        const previous = this.tabDecoration;
        const doc = this.active?.session.document;
        const phase = this.active?.phase;
        if (previous?.doc === doc && previous?.phase === phase) { return; }
        this.tabDecoration = undefined;
        if (doc && phase && phase !== 'ended') {
            let mark = '…';
            // VS Code applies one foreground color to combined file badges, including Git's.
            if (phase === 'recording') { mark = '🔴'; }
            if (phase === 'paused' || phase === 'pausing') { mark = 'Ⅱ'; }
            this.tabDecoration = { doc, phase, badge: new vscode.FileDecoration(mark, recordingLabels[phase]) };
        }
        if (previous && previous.doc !== this.tabDecoration?.doc) {
            this.decorationChanges.fire(vscode.Uri.parse(previous.doc));
        }
        if (this.tabDecoration) { this.decorationChanges.fire(vscode.Uri.parse(this.tabDecoration.doc)); }
    }
    private refreshStatus() {
        if (!this.active || this.active.phase === 'ended' || !this.status) { return; }
        const { phase, session, busy } = this.active;
        const name = path.posix.basename(vscode.Uri.parse(session.document).path)
            .replace(/\$\([\w-]+(?:~[\w-]+)?\)/g, '\\$&');
        this.status.text = `$(${phase === 'paused' ? 'debug-pause' : 'mic'}) ${recordingLabels[phase]} ${timeLabel(session.elapsedMs)} · ${name}${busy ? ' $(sync~spin)' : ''}`;
        this.status.show();
        this.send(session.document, { type: 'transcriptionTime', elapsedMs: session.elapsedMs });
        this.checkLongRecordingReminder();
    }
    private checkLongRecordingReminder() {
        const recording = this.active;
        if (this.disposed || this.finishing || !recording || recording.phase !== 'recording') { return; }
        if (this.reminderPrompt === recording) { return; }
        const intervalMs = this.reminderIntervalMs;
        if (intervalMs <= 0) { return; }
        if (recording.session.elapsedMs - this.reminderBaseMs < intervalMs) { return; }
        this.reminderPrompt = recording;
        void this.promptLongRecordingReminder(recording);
    }
    private async promptLongRecordingReminder(recording: Recording) {
        const stopAction: vscode.MessageItem = { title: 'Stop Recording' };
        const continueAction: vscode.MessageItem = { title: 'Continue Recording', isCloseAffordance: true };
        const elapsedMs = recording.session.elapsedMs;
        const duration = formatReminderDuration(elapsedMs);
        const fileName = path.posix.basename(vscode.Uri.parse(recording.session.document).path) || 'this document';
        try {
            const choice = await vscode.window.showWarningMessage(
                `Recording has been running for ${duration}.`,
                {
                    modal: true,
                    detail: `ManulDown is still recording for ${fileName} (${timeLabel(elapsedMs)}). Stop recording if you forgot to turn it off, or continue if everything is fine. You can change or disable this reminder in Settings (manulDown.transcription.reminderMinutes).`,
                },
                stopAction,
                continueAction
            );
            if (this.disposed || this.finishing || this.active !== recording || recording.phase === 'ended') {
                return;
            }
            if (choice === stopAction || choice?.title === stopAction.title) {
                await recording.stop();
            } else {
                this.reminderBaseMs = recording.session.elapsedMs;
            }
        } catch {
            // Keep the active recording stable even if the dialog API rejects unexpectedly.
        } finally {
            if (this.reminderPrompt === recording) {
                this.reminderPrompt = undefined;
            }
        }
    }
    async manageConfiguredModel(action: 'download' | 'delete') {
        try {
            this.checkLocal();
            if (this.active || this.setup || this.confirmingDoc) { throw new Error('Finish the current recording or download first.'); }
            const model = this.model;
            const controller = this.setup = new AbortController();
            try {
                if (action === 'delete') {
                    const file = this.assets.modelPath(model);
                    if (!await exists(file)) {
                        void vscode.window.showInformationMessage('Model is not downloaded: ' + model);
                        return;
                    }
                    const label = 'Delete';
                    if (await vscode.window.showWarningMessage('Delete downloaded model ' + model + '?', { modal: true }, label) === label && !controller.signal.aborted) {
                        await fs.rm(file, { force: true });
                    }
                } else {
                    await this.prepare((signal, report) => this.assets.model(model, signal, report), controller);
                    void vscode.window.showInformationMessage('Model ready: ' + model);
                }
            } finally { this.setup = undefined; }
        } catch (error) {
            if ((error as Error)?.name !== 'AbortError') { void vscode.window.showErrorMessage(sanitizeNotificationText(error)); }
        }
    }
    private async export(session: Session) {
        const docUri = session.document ? vscode.Uri.parse(session.document) : undefined;
        const docFsPath = docUri && isFileUri(docUri, session.document) && docUri.fsPath ? docUri.fsPath : '';
        const sourcePath = session.transcriptFile || docFsPath;
        const fallbackFolder = vscode.workspace.workspaceFolders?.find(folder => isFileUri(folder.uri));
        const baseDir = sourcePath ? path.dirname(sourcePath) : (fallbackFolder?.uri.fsPath || '');
        const baseName = docUri?.path
            ? path.basename(docUri.path, path.extname(docUri.path)) || 'transcript'
            : 'transcript';
        const suggested = `${baseName}-${formatTranscriptTimestamp(session.created, this.dateFormat)}-${session.id.slice(0, 8)}.md`;
        const defaultUri = baseDir ? vscode.Uri.file(path.join(baseDir, suggested)) : undefined;
        const file = await vscode.window.showSaveDialog({ ...(defaultUri ? { defaultUri } : {}), filters: { markdown: ['md'] } });
        if (!file) { return; }
        if (file.scheme !== 'file') { throw new Error('Choose a local file.'); }
        try { await saveMarkdown(session, file.fsPath); }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') { throw new Error('Choose a new filename to keep the existing recording.'); }
            throw e;
        }
        session.savedFile = file.toString();
        if (!session.transcriptFile) {
            await this.store.write(session);
        }
    }
    reconnect(doc: string) {
        if (this.active?.session.document === doc) { this.snapshot(doc); }
    }
    disconnect(doc: string) {
        this.pending.delete(doc);
        if (this.confirmingDoc === doc) { this.confirmingDoc = undefined; }
        if (this.setupDoc === doc) { this.setup?.abort(); }
        if (this.active?.session.document !== doc) { this.selected.delete(doc); }
    }
    async finish() {
        if (this.disposed) { return; }
        this.finishing = true;
        this.setup?.abort();
        await this.active?.stop();
    }
    dispose() {
        this.disposed = true;
        this.setup?.abort();
        this.active?.dispose();
        this.reminderBaseMs = 0;
        this.reminderPrompt = undefined;
        clearInterval(this.timer);
        this.status?.dispose();
        this.decorationProvider.dispose();
        this.decorationChanges.dispose();
        this.command.dispose();
    }
}
