import * as vscode from 'vscode';
import { MarkdownEditorProvider } from './editor/MarkdownEditorProvider';
import { registerMarkdownImageMover } from './editor/MarkdownImageMover';
import { disposePdfBrowserPool } from './export/BrowserPdfRenderer';
import { runUnusedImageCleanup } from './editor/MarkdownImageCleanup';
import { migrateTranscriptionModel } from './transcription/Controller';

const MARKDOWN_ASSOCIATION_PROMPT_KEY = 'manulDown.markdownAssociationPromptShown';
const MANULDOWN_EDITOR_VIEW_TYPE = 'manulDown.editor';
const MANULDOWN_CONFIGURATION_SECTION = 'manulDown';
const OPEN_BY_DEFAULT_SETTING_KEY = 'openByDefault';
const MARKDOWN_FILE_ASSOCIATION_KEY = '*.md';
const PREVIOUS_MARKDOWN_ASSOCIATION_KEY = 'manulDown.previousMarkdownEditorAssociation';

let activeProvider: MarkdownEditorProvider | undefined;

export function activate(context: vscode.ExtensionContext) {
    context.subscriptions.push(registerMarkdownImageMover());
    // Startup activation registers file-move handling even for unopened files.
    // Keep the editor-association prompt tied to actually opening Markdown.
    if (vscode.workspace.textDocuments.some(document => document.languageId === 'markdown')) {
        void initializeDefaultMarkdownAssociation(context);
    } else {
        const firstMarkdownDocument = vscode.workspace.onDidOpenTextDocument(document => {
            if (document.languageId === 'markdown') {
                firstMarkdownDocument.dispose();
                void initializeDefaultMarkdownAssociation(context);
            }
        });
        context.subscriptions.push(firstMarkdownDocument);
    }

    // Register the custom editor provider
    const provider = new MarkdownEditorProvider(context);
    activeProvider = provider;
    const registration = vscode.window.registerCustomEditorProvider(
        MANULDOWN_EDITOR_VIEW_TYPE,
        provider,
        {
            webviewOptions: {
                retainContextWhenHidden: true,
            },
            supportsMultipleEditorsPerDocument: false,
        }
    );

    context.subscriptions.push(
        registration,
        vscode.commands.registerCommand('manulDown.openTranscription', () => {
            provider.postMessageToActiveEditor({ type: 'openTranscription' }, { reveal: true });
        }),
        vscode.commands.registerCommand('manulDown.openBacklinks', () => {
            provider.postMessageToActiveEditor({ type: 'openBacklinks' }, { reveal: true });
        }),
        vscode.commands.registerCommand('manulDown.startRecording', () => {
            provider.postMessageToActiveEditor({ type: 'transcriptionCommand', command: 'start' }, { reveal: true });
        }),
        vscode.commands.registerCommand('manulDown.togglePauseRecording', async () => {
            if (await provider.controlActiveRecording('togglePause')) {
                return;
            }
            provider.postMessageToActiveEditor(
                { type: 'transcriptionCommand', command: 'togglePause' },
                { requireActive: true }
            );
        }),
        vscode.commands.registerCommand('manulDown.stopRecording', async () => {
            if (await provider.controlActiveRecording('stop')) {
                return;
            }
            provider.postMessageToActiveEditor(
                { type: 'transcriptionCommand', command: 'stop' },
                { requireActive: true }
            );
        }),
        vscode.commands.registerCommand('manulDown.openRecordingHistory', () => {
            provider.postMessageToActiveEditor({ type: 'transcriptionCommand', command: 'history' }, { reveal: true });
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('manulDown.downloadTranscriptionModel', () => provider.getTranscriptionController().manageConfiguredModel('download')),
        vscode.commands.registerCommand('manulDown.deleteTranscriptionModel', () => provider.getTranscriptionController().manageConfiguredModel('delete')),
        vscode.commands.registerCommand(
            'manulDown.cleanupUnusedImages',
            async (resource?: vscode.Uri, selectedResources?: vscode.Uri[]) => {
                const beforeScan = () => provider.syncOpenEditors();
                const uris = Array.isArray(selectedResources) && selectedResources.length > 0
                    ? selectedResources.filter((item): item is vscode.Uri => item instanceof vscode.Uri)
                    : resource instanceof vscode.Uri
                        ? [resource]
                        : [];
                if (uris.length > 0) {
                    await runUnusedImageCleanup({ kind: 'selection', uris }, { beforeScan });
                    return;
                }
                const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
                const input = activeTab?.input;
                if (input instanceof vscode.TabInputCustom && input.viewType === MANULDOWN_EDITOR_VIEW_TYPE) {
                    if (await provider.runUnusedImageCleanupInEditor(input.uri)) {
                        return;
                    }
                    await runUnusedImageCleanup({ kind: 'document', uri: input.uri }, { beforeScan });
                    return;
                }
                if (vscode.window.activeTextEditor?.document.languageId === 'markdown') {
                    await runUnusedImageCleanup(
                        { kind: 'document', uri: vscode.window.activeTextEditor.document.uri },
                        { beforeScan }
                    );
                    return;
                }
                await runUnusedImageCleanup({ kind: 'workspace' }, { beforeScan });
            }
        ),
        vscode.commands.registerCommand(
            'manulDown.cleanupUnusedImagesInWorkspace',
            async () => {
                await runUnusedImageCleanup(
                    { kind: 'workspace' },
                    { beforeScan: () => provider.syncOpenEditors() }
                );
            }
        )
    );

    // Register command to open with WYSIWYG editor
    const openEditorCommand = vscode.commands.registerCommand(
        'manulDown.openEditor',
        async () => {
            const activeEditor = vscode.window.activeTextEditor;
            if (activeEditor && activeEditor.document.languageId === 'markdown') {
                await provider.openWysiwygEditor(activeEditor);
            } else {
                vscode.window.showInformationMessage('Please open a Markdown file first');
            }
        }
    );

    context.subscriptions.push(openEditorCommand);

    // Register command to open with text editor
    const openTextEditorCommand = vscode.commands.registerCommand(
        'manulDown.openTextEditor',
        async () => {
            const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
            const input = activeTab?.input;
            if (input instanceof vscode.TabInputCustom && input.viewType === MANULDOWN_EDITOR_VIEW_TYPE) {
                await provider.openTextEditor(input.uri);
            }
        }
    );

    context.subscriptions.push(openTextEditorCommand);

    // Register command to toggle between WYSIWYG and text editor
    const toggleEditorCommand = vscode.commands.registerCommand(
        'manulDown.toggleEditor',
        async () => {
            const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
            const input = activeTab?.input;
            if (input instanceof vscode.TabInputCustom && input.viewType === MANULDOWN_EDITOR_VIEW_TYPE) {
                // Currently in WYSIWYG editor -> switch to text editor
                await provider.openTextEditor(input.uri);
            } else if (input instanceof vscode.TabInputText && vscode.window.activeTextEditor?.document.languageId === 'markdown') {
                // Currently in text editor -> switch to WYSIWYG editor
                await provider.openWysiwygEditor(vscode.window.activeTextEditor);
            }
        }
    );

    context.subscriptions.push(toggleEditorCommand);

    const cursorUpCommand = vscode.commands.registerCommand(
        'manulDown.cursorUp',
        () => {
            const posted = provider.postMessageToActiveEditor(
                {
                    type: 'cursorMove',
                    direction: 'up',
                },
                { requireActive: true }
            );
            if (!posted) {
                vscode.window.showInformationMessage('Open a ManulDown editor to use cursor navigation.');
            }
        }
    );

    context.subscriptions.push(cursorUpCommand);

    const findInEditorCommand = vscode.commands.registerCommand(
        'manulDown.findInEditor',
        async () => {
            const posted = provider.postMessageToActiveEditor(
                {
                    type: 'openSearch',
                },
                {
                    reveal: true,
                    requireActive: true,
                }
            );
            if (!posted) {
                await vscode.commands.executeCommand('actions.find');
            }
        }
    );

    context.subscriptions.push(findInEditorCommand);

    const insertWorkspaceLinkCommand = vscode.commands.registerCommand(
        'manulDown.insertWorkspaceLink',
        () => {
            const posted = provider.postMessageToActiveEditor(
                {
                    type: 'openWorkspaceLinkPicker',
                },
                {
                    reveal: true,
                    requireActive: true,
                }
            );
            if (!posted) {
                vscode.window.showInformationMessage(
                    'Open a ManulDown editor to insert a link.'
                );
            }
        }
    );

    context.subscriptions.push(insertWorkspaceLinkCommand);

    const openInsertMenuCommand = vscode.commands.registerCommand(
        'manulDown.openInsertMenu',
        () => {
            provider.postMessageToActiveEditor({ type: 'openInsertMenu' }, { requireActive: true });
        }
    );

    context.subscriptions.push(openInsertMenuCommand);

    const openLinkAtCursorCommand = vscode.commands.registerCommand(
        'manulDown.openLinkAtCursor',
        () => {
            provider.postMessageToActiveEditor(
                {
                    type: 'openLinkAtCursor',
                },
                { requireActive: true }
            );
        }
    );

    context.subscriptions.push(openLinkAtCursorCommand);

    const copyAsMarkdownCommand = vscode.commands.registerCommand(
        'manulDown.copyAsMarkdown',
        (menuContext?: { webviewSection?: string; fromShortcut?: boolean }) => {
            provider.postMessageToActiveEditor(
                {
                    type: 'copyAsMarkdown',
                    fromContextMenu: menuContext?.webviewSection === 'editor',
                    fromShortcut: menuContext?.fromShortcut === true,
                },
                { requireActive: true }
            );
        }
    );

    context.subscriptions.push(copyAsMarkdownCommand);

    const historyCommands = [
        { id: 'manulDown.undo', direction: 'undo' },
        { id: 'manulDown.redo', direction: 'redo' },
    ];

    historyCommands.forEach(({ id, direction }) => {
        const disposable = vscode.commands.registerCommand(id, () => {
            const posted = provider.postMessageToActiveEditor(
                {
                    type: 'historyCommand',
                    direction,
                },
                { requireActive: true }
            );
            if (!posted) {
                vscode.window.showInformationMessage('Open a ManulDown editor to use document history.');
            }
        });
        context.subscriptions.push(disposable);
    });

    const cursorRightCommand = vscode.commands.registerCommand(
        'manulDown.cursorRight',
        () => {
            const posted = provider.postMessageToActiveEditor(
                {
                    type: 'cursorMove',
                    direction: 'right',
                },
                { requireActive: true }
            );
            if (!posted) {
                vscode.window.showInformationMessage('Open a ManulDown editor to use cursor navigation.');
            }
        }
    );

    context.subscriptions.push(cursorRightCommand);

    const tableCommands = [
        { id: 'manulDown.table.insertRowAbove', command: 'insertRowAbove' },
        { id: 'manulDown.table.insertRowBelow', command: 'insertRowBelow' },
        { id: 'manulDown.table.insertColumnLeft', command: 'insertColumnLeft' },
        { id: 'manulDown.table.insertColumnRight', command: 'insertColumnRight' },
        { id: 'manulDown.table.selectCurrentColumn', command: 'selectColumn' },
        { id: 'manulDown.table.selectCurrentRow', command: 'selectRow' },
    ];

    tableCommands.forEach(({ id, command }) => {
        const disposable = vscode.commands.registerCommand(id, () => {
            const posted = provider.postMessageToActiveEditor(
                {
                    type: 'tableCommand',
                    command,
                },
                { requireActive: true }
            );
            if (!posted) {
                vscode.window.showInformationMessage('Open a ManulDown editor to use table commands.');
            }
        });
        context.subscriptions.push(disposable);
    });

    const configurationListener = vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`${MANULDOWN_CONFIGURATION_SECTION}.${OPEN_BY_DEFAULT_SETTING_KEY}`)) {
            void syncDefaultMarkdownAssociationWithSetting(context, true);
        }
        if (event.affectsConfiguration(`${MANULDOWN_CONFIGURATION_SECTION}.security.allowRemoteImages`)) {
            provider.notifyRemoteImageSettingChanged();
        }
        if (event.affectsConfiguration(`${MANULDOWN_CONFIGURATION_SECTION}.transcription.autoSave`) ||
            event.affectsConfiguration(`${MANULDOWN_CONFIGURATION_SECTION}.transcription.directory`) ||
            event.affectsConfiguration(`${MANULDOWN_CONFIGURATION_SECTION}.transcription.model`)) {
            provider.notifyTranscriptionSettingChanged();
        }
    });
    context.subscriptions.push(configurationListener);
    return migrateTranscriptionModel(context).catch(error => console.warn('ManulDown: could not migrate transcription model', error));
}

export async function deactivate() {
    const provider = activeProvider;
    activeProvider = undefined;
    await Promise.all([
        provider?.finishTranscription(),
        disposePdfBrowserPool(),
    ]);
}

type DefaultAssociationPromptResult = 'accepted' | 'declined' | 'dismissed' | 'skipped';

async function initializeDefaultMarkdownAssociation(context: vscode.ExtensionContext): Promise<void> {
    const promptResult = await promptForDefaultMarkdownAssociation(context);
    if (promptResult === 'dismissed') {
        return;
    }
    const explicitlyAccepted = promptResult === 'accepted';
    const updated = await syncDefaultMarkdownAssociationWithSetting(context, explicitlyAccepted);
    if (explicitlyAccepted && updated) {
        vscode.window.showInformationMessage('ManulDown is now the default editor for Markdown files.');
    }
}

async function promptForDefaultMarkdownAssociation(
    context: vscode.ExtensionContext
): Promise<DefaultAssociationPromptResult> {
    const hasPrompted = context.globalState.get<boolean>(MARKDOWN_ASSOCIATION_PROMPT_KEY, false);
    if (hasPrompted) {
        return 'skipped';
    }

    if (!getOpenByDefaultSetting()) {
        await context.globalState.update(MARKDOWN_ASSOCIATION_PROMPT_KEY, true);
        return 'skipped';
    }

    const editorAssociations = getEditorAssociations();

    if (editorAssociations[MARKDOWN_FILE_ASSOCIATION_KEY] === MANULDOWN_EDITOR_VIEW_TYPE) {
        await context.globalState.update(MARKDOWN_ASSOCIATION_PROMPT_KEY, true);
        return 'skipped';
    }

    const setDefaultAction = 'Set as Default';
    const skipAction = 'No';
    const selection = await vscode.window.showInformationMessage(
        'Set ManulDown as the default editor for Markdown files (*.md)?',
        { modal: true },
        setDefaultAction,
        skipAction
    );

    if (selection === setDefaultAction) {
        try {
            await setOpenByDefaultSetting(true);
            await context.globalState.update(MARKDOWN_ASSOCIATION_PROMPT_KEY, true);
            return 'accepted';
        } catch {
            vscode.window.showErrorMessage('Failed to save the default Markdown editor setting.');
            return 'dismissed';
        }
    }

    if (selection !== skipAction) {
        // User dismissed the modal (e.g. Escape or close button); leave settings untouched.
        return 'dismissed';
    }

    try {
        await setOpenByDefaultSetting(false);
    } catch {
        vscode.window.showErrorMessage('Failed to save the default Markdown editor setting.');
        return 'dismissed';
    }

    await context.globalState.update(MARKDOWN_ASSOCIATION_PROMPT_KEY, true);
    return 'declined';
}

async function syncDefaultMarkdownAssociationWithSetting(
    context: vscode.ExtensionContext,
    allowOverride: boolean
): Promise<boolean> {
    const openByDefault = getOpenByDefaultSetting();
    const workbenchConfig = vscode.workspace.getConfiguration('workbench');
    const editorAssociations = getEditorAssociations();
    const currentAssociation = editorAssociations[MARKDOWN_FILE_ASSOCIATION_KEY];

    if (openByDefault) {
        if (currentAssociation === MANULDOWN_EDITOR_VIEW_TYPE) {
            return false;
        }
        if (currentAssociation && !allowOverride) {
            return false;
        }

        const updatedEditorAssociations: Record<string, string> = {
            ...editorAssociations,
            [MARKDOWN_FILE_ASSOCIATION_KEY]: MANULDOWN_EDITOR_VIEW_TYPE,
        };

        try {
            await context.globalState.update(
                PREVIOUS_MARKDOWN_ASSOCIATION_KEY,
                currentAssociation || undefined
            );
            await workbenchConfig.update(
                'editorAssociations',
                updatedEditorAssociations,
                vscode.ConfigurationTarget.Global
            );
        } catch {
            vscode.window.showErrorMessage('Failed to update default Markdown editor setting.');
            return false;
        }
        return true;
    }

    if (currentAssociation !== MANULDOWN_EDITOR_VIEW_TYPE) {
        return false;
    }

    const previousAssociation = context.globalState.get<string>(PREVIOUS_MARKDOWN_ASSOCIATION_KEY);
    const { [MARKDOWN_FILE_ASSOCIATION_KEY]: _, ...otherEditorAssociations } = editorAssociations;
    const updatedEditorAssociations = previousAssociation
        ? {
            ...otherEditorAssociations,
            [MARKDOWN_FILE_ASSOCIATION_KEY]: previousAssociation,
        }
        : otherEditorAssociations;
    try {
        await workbenchConfig.update(
            'editorAssociations',
            updatedEditorAssociations,
            vscode.ConfigurationTarget.Global
        );
        await context.globalState.update(PREVIOUS_MARKDOWN_ASSOCIATION_KEY, undefined);
    } catch {
        vscode.window.showErrorMessage('Failed to update default Markdown editor setting.');
        return false;
    }
    return true;
}

function getOpenByDefaultSetting(): boolean {
    const config = vscode.workspace.getConfiguration(MANULDOWN_CONFIGURATION_SECTION);
    const inspection = config.inspect<unknown>(OPEN_BY_DEFAULT_SETTING_KEY);
    if (inspection) {
        return typeof inspection.globalValue === 'boolean' ? inspection.globalValue : true;
    }
    const value = config.get<unknown>(OPEN_BY_DEFAULT_SETTING_KEY);
    return typeof value === 'boolean' ? value : true;
}

async function setOpenByDefaultSetting(value: boolean): Promise<void> {
    await vscode.workspace
        .getConfiguration(MANULDOWN_CONFIGURATION_SECTION)
        .update(OPEN_BY_DEFAULT_SETTING_KEY, value, vscode.ConfigurationTarget.Global);
}

function getEditorAssociations(): Record<string, string> {
    const inspection = vscode.workspace
        .getConfiguration('workbench')
        .inspect<Record<string, string>>('editorAssociations');
    if (inspection) {
        return inspection.globalValue ?? {};
    }
    return vscode.workspace.getConfiguration('workbench').get<Record<string, string>>('editorAssociations') ?? {};
}

// Made with Bob
