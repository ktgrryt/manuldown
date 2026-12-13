import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';

export type CustomSlashCommandTemplate = {
    id: string;
    description: string;
    content: string;
};

export interface CustomSlashCommandServiceHooks {
    vscodeApi?: typeof vscode;
    builtInSlashCommandIds: ReadonlySet<string>;
    getTemplateRootUri?: () => vscode.Uri;
}

export class CustomSlashCommandService {
    private static readonly customSlashTemplateDirectoryName = '.manuldown';
    private static readonly customSlashTemplateExtension = '.md';
    private static readonly maxCustomSlashCommands = 200;
    private static readonly maxCustomSlashTemplateBytes = 128 * 1024;
    private static readonly customSlashCommandCacheTtlMs = 2000;

    private readonly vscodeApi: typeof vscode;
    private customSlashCommandCache: { loadedAt: number; items: CustomSlashCommandTemplate[] } | null = null;

    constructor(private readonly hooks: CustomSlashCommandServiceHooks) {
        this.vscodeApi = hooks.vscodeApi ?? vscode;
    }

    public getTemplateRootUri(): vscode.Uri {
        const rootPath = path.join(
            os.homedir(),
            CustomSlashCommandService.customSlashTemplateDirectoryName
        );
        return this.vscodeApi.Uri.file(rootPath);
    }

    private invokeGetTemplateRootUri(): vscode.Uri {
        return this.hooks.getTemplateRootUri
            ? this.hooks.getTemplateRootUri()
            : this.getTemplateRootUri();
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
        if (output.length >= CustomSlashCommandService.maxCustomSlashCommands || depth > 8) {
            return;
        }

        let entries: [string, vscode.FileType][];
        try {
            entries = await this.vscodeApi.workspace.fs.readDirectory(directoryUri);
        } catch {
            return;
        }

        entries.sort((a, b) => a[0].localeCompare(b[0], 'en'));

        for (const [name, fileType] of entries) {
            if (output.length >= CustomSlashCommandService.maxCustomSlashCommands) {
                return;
            }

            const childUri = this.vscodeApi.Uri.joinPath(directoryUri, name);
            if (fileType === this.vscodeApi.FileType.Directory) {
                await this.collectMarkdownTemplateFiles(childUri, output, depth + 1);
                continue;
            }
            if (fileType !== this.vscodeApi.FileType.File) {
                continue;
            }

            if (!name.toLowerCase().endsWith(CustomSlashCommandService.customSlashTemplateExtension)) {
                continue;
            }

            output.push(childUri);
        }
    }

    public async loadFromDisk(): Promise<CustomSlashCommandTemplate[]> {
        const templateRootUri = this.invokeGetTemplateRootUri();

        try {
            const rootStat = await this.vscodeApi.workspace.fs.stat(templateRootUri);
            if ((rootStat.type & this.vscodeApi.FileType.Directory) === 0) {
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
            if (templates.length >= CustomSlashCommandService.maxCustomSlashCommands) {
                break;
            }

            const parsed = path.parse(fileUri.fsPath);
            const commandId = this.normalizeSlashCommandIdFromFileName(parsed.name);
            if (!commandId) {
                continue;
            }
            if (this.hooks.builtInSlashCommandIds.has(commandId)) {
                continue;
            }
            if (usedIds.has(commandId)) {
                continue;
            }

            let fileContent: Uint8Array;
            try {
                const fileStat = await this.vscodeApi.workspace.fs.stat(fileUri);
                if (
                    (fileStat.type & this.vscodeApi.FileType.SymbolicLink) !== 0 ||
                    (fileStat.type & this.vscodeApi.FileType.File) === 0 ||
                    fileStat.size > CustomSlashCommandService.maxCustomSlashTemplateBytes
                ) {
                    continue;
                }
                fileContent = await this.vscodeApi.workspace.fs.readFile(fileUri);
            } catch {
                continue;
            }

            if (fileContent.byteLength > CustomSlashCommandService.maxCustomSlashTemplateBytes) {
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
                content: markdownText,
            });
            usedIds.add(commandId);
        }

        return templates;
    }

    public async getCommands(): Promise<CustomSlashCommandTemplate[]> {
        const now = Date.now();
        if (
            this.customSlashCommandCache &&
            now - this.customSlashCommandCache.loadedAt < CustomSlashCommandService.customSlashCommandCacheTtlMs
        ) {
            return this.customSlashCommandCache.items;
        }

        const items = await this.loadFromDisk();
        this.customSlashCommandCache = {
            loadedAt: now,
            items,
        };
        return items;
    }
}
