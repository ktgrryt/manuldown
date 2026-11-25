import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { randomUUID } from 'crypto';
import { Assets, exists, Model, models } from './Assets';
import { Capture, captureCommand, Recognizer, Source } from './Processes';
import { Phase, Recording } from './Recording';
import { Session, SessionStore, sourceLabels, timeLabel, saveMarkdown } from './Sessions';

const modelKey = 'manulDown.transcription.model';
const recordingLabels = {
    starting: 'Opening input', recording: 'Recording', pausing: 'Pausing',
    paused: 'Paused', stopping: 'Finishing',
};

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
    private setup?: AbortController;
    private setupDoc?: string;
    private pending = new Map<string, { tail: Promise<void> }>();
    private status?: vscode.StatusBarItem;
    private timer?: NodeJS.Timeout;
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
        this.assets = new Assets(root, context.asAbsolutePath('native/transcription'));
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
        this.send(doc, { type: 'transcriptionState', phase: live?.phase || (this.setupDoc === doc ? 'preparing' : 'idle'),
            busy: !!live?.busy, session: live?.session ?? this.selected.get(doc), model: this.model });
    }
    private get model(): Model {
        const model = vscode.workspace.getConfiguration('manulDown.transcription').get<Model>('model', 'base');
        return Object.prototype.hasOwnProperty.call(models, model) ? model : 'base';
    }
    private async load(doc: string) {
        if (!this.selected.has(doc)) {
            const latest = (await this.store.history(doc))[0];
            if (latest && !this.selected.has(doc)) { this.selected.set(doc, latest); }
        }
        this.snapshot(doc);
    }
    private async history(doc: string, requestId: unknown) {
        const sessions = await this.store.history(doc);
        this.send(doc, { type: 'transcriptionHistory', requestId, items: sessions.map(session => ({
            id: session.id, created: session.created, duration: timeLabel(session.elapsedMs),
            preview: session.entries[0]?.text.slice(0, 100) || '', model: session.model,
            source: session.source === 'both' && session.entries.every(entry => entry.source)
                ? `${sourceLabels.mic} + ${sourceLabels.system}` : sourceLabels[session.source],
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
            const item = (await this.store.history(doc)).find(session => session.id === id);
            if (action === 'open' && item) { this.selected.set(doc, item); }
            if (action === 'discard' && item) { await this.store.discard(item); }
            if ((!item || action === 'discard') && this.selected.get(doc)?.id === id) {
                this.selected.delete(doc);
                await this.load(doc);
            }
            if (action === 'open' && !item) {
                void vscode.window.showWarningMessage('This recording is no longer in the history.');
            }
            if (action === 'discard') { await this.history(doc, requestId); }
        }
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
            if (action === 'history' || action === 'discard') {
                this.send(doc, { type: 'transcriptionHistory', requestId, error: true });
            } else if ((error as Error)?.name !== 'AbortError') {
                void vscode.window.showErrorMessage('ManulDown · ' + (error instanceof Error ? error.message : String(error)));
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
    private async start(doc: string, source: Source) {
        this.checkLocal();
        if (this.active || this.setup) { throw new Error('Another recording or download is in progress.'); }
        const controller = this.setup = new AbortController();
        this.setupDoc = doc;
        const model = this.model;
        this.snapshot(doc);
        try {
            const resources = await this.prepare(async (signal, report) => {
                const runtime = await this.assets.runtime(signal, report);
                const command = await captureCommand(runtime, source);
                report('Verifying model…');
                const file = await this.assets.model(model, signal, report);
                return { runtime, command, file };
            }, controller);
            if (controller.signal.aborted) { return; }
            const session: Session = { id: randomUUID(), document: doc, created: Date.now(), source, model,
                ownerPid: process.pid, completed: false, elapsedMs: 0, entries: [] };
            await this.store.write(session);
            if (controller.signal.aborted) { await this.store.discard(session); return; }
            this.selected.set(doc, session);
            const recording = new Recording(session, new Recognizer(resources.runtime, resources.file),
                (data, failure) => new Capture(resources.command, data, failure), draft => this.store.write(draft),
                () => this.changed(doc));
            this.active = recording;
            this.status ??= vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
            this.status.command = 'manulDown.transcriptionControls';
            this.status.tooltip = 'Control recording for ' + vscode.Uri.parse(doc).fsPath;
            this.timer = setInterval(() => this.refreshStatus(), 1000);
            recording.resume();
        } finally { this.setup = undefined; this.setupDoc = undefined; this.snapshot(doc); }
    }
    private changed(doc: string) {
        if (this.disposed) { return; }
        if (this.active?.phase === 'ended') {
            const error = this.active.session.error;
            this.active = undefined;
            clearInterval(this.timer);
            this.status?.hide();
            if (error) { void vscode.window.showErrorMessage('Recording interrupted: ' + error); }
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
    }
    async manageConfiguredModel(action: 'download' | 'delete') {
        try {
            this.checkLocal();
            if (this.active || this.setup) { throw new Error('Finish the current recording or download first.'); }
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
            if ((error as Error)?.name !== 'AbortError') { void vscode.window.showErrorMessage(String(error)); }
        }
    }
    private async export(session: Session) {
        const document = vscode.Uri.parse(session.document);
        const suggested = path.basename(document.path, path.extname(document.path)) + '-' + new Date(session.created).toISOString().replace(/[:.]/g, '-') + '-' + session.id.slice(0, 8) + '.md';
        const file = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(path.dirname(document.fsPath), suggested)), filters: { markdown: ['md'] } });
        if (!file) { return; }
        if (file.scheme !== 'file') { throw new Error('Choose a local file.'); }
        try { await saveMarkdown(session, file.fsPath); }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') { throw new Error('Choose a new filename to keep the existing recording.'); }
            throw e;
        }
        session.savedFile = file.toString();
        await this.store.write(session);
    }
    reconnect(doc: string) {
        if (this.active?.session.document === doc) { this.snapshot(doc); }
    }
    disconnect(doc: string) {
        this.pending.delete(doc);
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
        if (!this.finishing) { this.active?.dispose(); }
        clearInterval(this.timer);
        this.status?.dispose();
        this.decorationProvider.dispose();
        this.decorationChanges.dispose();
        this.command.dispose();
    }
}
