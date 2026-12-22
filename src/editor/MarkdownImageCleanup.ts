import * as vscode from 'vscode';
import { promises as fs } from 'fs';
import * as path from 'path';
import { collectMarkdownFilePaths } from '../utils/markdownImagePaths';
import { runWithConcurrency } from '../utils/concurrency';
import { sanitizeNotificationText } from '../utils/notificationText';
import {
    isUriLexicallyWithinDirectory,
    isUriSecurelyWithinDirectory,
    relativeUriPath,
    relativeUriPathWithinDirectory,
    sanitizeWorkspaceLinkDisplayText,
} from '../utils/workspaceLinks';
import {
    DEFAULT_IMAGES_DIRECTORY,
    describeImageScanHints,
    resolveAssetDirectoryUri,
} from '../utils/assetDirectory';

export type ImageCleanupScope =
    | { readonly kind: 'document'; readonly uri: vscode.Uri }
    | { readonly kind: 'folder'; readonly uri: vscode.Uri }
    | { readonly kind: 'selection'; readonly uris: readonly vscode.Uri[] }
    | { readonly kind: 'workspace' };

export interface UnusedImageCandidate {
    readonly uri: vscode.Uri;
    readonly canonicalKey: string;
    readonly size: number;
    readonly workspaceRoot: vscode.Uri;
    readonly workspaceName: string;
    readonly relativePath: string;
    readonly cleanupBoundary?: vscode.Uri;
}

export type ImageCleanupScanResult =
    | {
        readonly status: 'ok';
        readonly candidates: UnusedImageCandidate[];
        readonly scopeLabel: string;
        readonly singleDocument: boolean;
        readonly scannedConfiguredFoldersOnly: boolean;
    }
    | { readonly status: 'cancelled' }
    | { readonly status: 'untrusted' }
    | { readonly status: 'no-workspace' }
    | { readonly status: 'incomplete'; readonly reason: string };

export interface DeletedImageBackup {
    readonly candidate: UnusedImageCandidate;
    readonly content: Uint8Array;
}

export interface ImageCleanupDeleteOptions {
    readonly maxUndoBytes?: number;
}

export interface ImageCleanupDeleteResult {
    readonly deleted: UnusedImageCandidate[];
    readonly failed: Array<{ readonly candidate: UnusedImageCandidate; readonly error: unknown }>;
    readonly removedDirectories: vscode.Uri[];
    readonly backups: DeletedImageBackup[];
    readonly canUndo: boolean;
}

export interface ImageCleanupRestoreResult {
    readonly restored: UnusedImageCandidate[];
    readonly skipped: UnusedImageCandidate[];
    readonly failed: Array<{ readonly candidate: UnusedImageCandidate; readonly error: unknown }>;
}

export interface ImageCleanupScanOptions {
    readonly maxMarkdownDocuments?: number;
    readonly maxMarkdownDocumentBytes?: number;
    readonly maxMarkdownScanBytes?: number;
    readonly maxCandidateImages?: number;
}

interface ScanTarget {
    readonly directory: vscode.Uri;
    readonly workspaceRoot: vscode.Uri;
    readonly workspaceName: string;
    readonly recursive: boolean;
    readonly skipHidden: boolean;
    readonly cleanupBoundary?: vscode.Uri;
}

interface CleanupQuickPickItem extends vscode.QuickPickItem {
    readonly candidate: UnusedImageCandidate;
}

const defaultMaxMarkdownDocuments = 5000;
const defaultMaxMarkdownDocumentBytes = 2 * 1024 * 1024;
const defaultMaxMarkdownScanBytes = 64 * 1024 * 1024;
const defaultMaxCandidateImages = 10000;
const defaultMaxUndoBytes = 50 * 1024 * 1024;

const markdownExtensions = [
    'md', 'mkd', 'mkdn', 'mdwn', 'mdown', 'markdown', 'markdn',
    'mdtxt', 'mdtext', 'litcoffee', 'ron', 'ronn', 'workbook', 'mdc',
];
const markdownReaderPattern = `**/*.{${markdownExtensions.map(extension =>
    [...extension].map(character => `[${character}${character.toUpperCase()}]`).join('')).join(',')}}`;
const markdownReaderExtension = new RegExp(`\\.(?:${markdownExtensions.join('|')})$`, 'i');
const markdownExcludePattern = '**/{.git,.hg,.svn,node_modules}/**';

const imageExtensionPattern = /\.(?:png|jpe?g|gif|bmp|webp|svg|avif|ico|heic|heif|tiff?)$/i;
const skippedDirectories = new Set(['.git', '.hg', '.svn', '.vscode', 'node_modules']);

export function isSupportedImagePath(uriPath: string): boolean {
    return imageExtensionPattern.test(uriPath);
}

export function formatByteSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) {
        return '0 B';
    }
    if (bytes < 1024) {
        return `${Math.round(bytes)} B`;
    }
    const units = ['KB', 'MB', 'GB'];
    let value = bytes / 1024;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex++;
    }
    const formatted = value >= 100 ? Math.round(value).toString()
        : value >= 10 ? value.toFixed(1).replace(/\.0$/, '')
            : value.toFixed(2).replace(/\.?0+$/, '');
    return `${formatted} ${units[unitIndex]}`;
}

function key(uri: vscode.Uri): string {
    const value = uri.with({ query: '', fragment: '' }).toString();
    return uri.scheme === 'file' && process.platform === 'win32' ? value.toLowerCase() : value;
}

function isMissingError(error: unknown): boolean {
    const code = (error as { code?: string } | undefined)?.code;
    return code === 'ENOENT' || code === 'FileNotFound';
}

function safeDecodeURIComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function resolveRelativeHref(documentUri: vscode.Uri, href: string): vscode.Uri | undefined {
    if (!href || /^(?:[a-z][a-z0-9+.-]*:|[\\/]|#|\?)/i.test(href)) {
        return undefined;
    }
    const suffixAt = href.search(/[?#]/);
    const pathname = suffixAt < 0 ? href : href.slice(0, suffixAt);
    const decoded = safeDecodeURIComponent(pathname);
    if (!decoded || /[\\\u0000-\u001f\u007f]/.test(decoded) || decoded.startsWith('/')) {
        return undefined;
    }
    return vscode.Uri.joinPath(
        documentUri.with({ path: path.posix.dirname(documentUri.path), query: '', fragment: '' }),
        decoded
    );
}

function resolveReaderPaths(documentUri: vscode.Uri, href: string): vscode.Uri[] {
    const relative = resolveRelativeHref(documentUri, href);
    if (relative) {
        return [relative];
    }
    try {
        if (/^file:/i.test(href)) {
            return [vscode.Uri.parse(href).with({ query: '', fragment: '' })];
        }
        const pathname = safeDecodeURIComponent(href.split(/[?#]/, 1)[0]);
        if (pathname.startsWith('/') && !pathname.startsWith('//')) {
            const root = vscode.workspace.getWorkspaceFolder(documentUri)?.uri;
            return [
                documentUri.with({ path: pathname, query: '', fragment: '' }),
                ...(root ? [vscode.Uri.joinPath(root, pathname.slice(1))] : []),
            ];
        }
        if (documentUri.scheme === 'file' && path.win32.isAbsolute(pathname) && /^[a-z]:[\\/]/i.test(pathname)) {
            return [vscode.Uri.file(pathname)];
        }
    } catch {
        // Ignore malformed URLs; they cannot reference a known workspace image.
    }
    return [];
}

async function safePath(
    uri: vscode.Uri,
    root: vscode.Uri,
    allowMissing: boolean,
    requireDirectory = false
): Promise<boolean> {
    const relative = relativeUriPathWithinDirectory(uri, root);
    if (relative === null) {
        return false;
    }
    const segments = relative.split('/').filter(Boolean);
    let current = root;
    for (let index = 0; index < segments.length; index++) {
        current = vscode.Uri.joinPath(current, segments[index]);
        try {
            let directory: boolean;
            if (current.scheme === 'file') {
                const stat = await fs.lstat(current.fsPath);
                if (stat.isSymbolicLink()) {
                    return false;
                }
                directory = stat.isDirectory();
            } else {
                const stat = await vscode.workspace.fs.stat(current);
                if ((stat.type & vscode.FileType.SymbolicLink) !== 0) {
                    return false;
                }
                directory = stat.type === vscode.FileType.Directory;
            }
            if ((index < segments.length - 1 || requireDirectory) && !directory) {
                return false;
            }
            } catch (error) {
                if (!allowMissing || !isMissingError(error)) {
                    return false;
                }
                if (current.scheme !== 'file') {
                    // Non-file providers report FileNotFound on dangling symlinks.
                    // Check the parent directory listing before treating the entry as absent.
                    const parentUri = current.with({ path: path.posix.dirname(current.path) });
                    const targetName = segments[index].toLowerCase();
                    try {
                        const parentEntries = await vscode.workspace.fs.readDirectory(parentUri);
                        if (parentEntries.some(([entryName]) => entryName.toLowerCase() === targetName)) {
                            return false;
                        }
                    } catch {
                        // Parent itself does not exist yet.
                    }
                }
                return true;
            }
    }
    return true;
}

async function resolveCanonicalKey(uri: vscode.Uri, cache: Map<string, Promise<string>>): Promise<string> {
    const lexical = key(uri);
    let pending = cache.get(lexical);
    if (!pending) {
        pending = uri.scheme === 'file'
            ? fs.realpath(uri.fsPath).then(value => key(vscode.Uri.file(value)))
            : Promise.resolve(lexical);
        cache.set(lexical, pending);
    }
    return pending;
}

function boundaryInsideWorkspace(imageUri: vscode.Uri, root: vscode.Uri): vscode.Uri | undefined {
    const relative = relativeUriPathWithinDirectory(imageUri, root);
    if (relative === null) {
        return undefined;
    }
    const parts = relative.split('/').filter(Boolean);
    if (parts.length < 2) {
        return undefined;
    }
    return vscode.Uri.joinPath(root, parts[0]);
}

function resolveDocumentScanTarget(documentUri: vscode.Uri): ScanTarget | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(documentUri);
    if (!folder) {
        return undefined;
    }
    const setting = vscode.workspace.getConfiguration('manulDown', documentUri)
        .get<string>('images.directory', DEFAULT_IMAGES_DIRECTORY);
    try {
        const resolved = resolveAssetDirectoryUri(documentUri, setting, DEFAULT_IMAGES_DIRECTORY, folder.uri);
        return {
            directory: resolved.directory,
            workspaceRoot: folder.uri,
            workspaceName: folder.name || path.posix.basename(folder.uri.path),
            recursive: Boolean(resolved.cleanupBoundary),
            skipHidden: false,
            cleanupBoundary: resolved.cleanupBoundary,
        };
    } catch {
        return undefined;
    }
}

function resolveFolderScanTarget(folderUri: vscode.Uri): ScanTarget | undefined {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(folderUri);
    if (!workspaceFolder) {
        return undefined;
    }
    const relative = relativeUriPathWithinDirectory(folderUri, workspaceFolder.uri);
    if (relative === null) {
        return undefined;
    }
    const segments = relative.split('/').filter(Boolean);
    if (segments.some(segment => skippedDirectories.has(segment.toLowerCase()))) {
        return undefined;
    }
    const isWorkspaceRoot = key(folderUri) === key(workspaceFolder.uri);
    return {
        directory: folderUri,
        workspaceRoot: workspaceFolder.uri,
        workspaceName: workspaceFolder.name || path.posix.basename(workspaceFolder.uri.path),
        recursive: true,
        skipHidden: isWorkspaceRoot,
        cleanupBoundary: isWorkspaceRoot ? undefined : folderUri,
    };
}

async function findMatchingFoldersInWorkspace(
    workspaceRoot: vscode.Uri,
    folderNames: readonly string[],
    token: vscode.CancellationToken
): Promise<vscode.Uri[]> {
    const exactNames = new Set(folderNames);
    const caseInsensitive = workspaceRoot.scheme === 'file' && (process.platform === 'darwin' || process.platform === 'win32');
    const normalizedNames = new Set(folderNames.map(name => name.toLowerCase()));
    const allowHiddenNames = new Set(folderNames.filter(name => name.startsWith('.')));
    const matches: vscode.Uri[] = [];

    const walk = async (directory: vscode.Uri): Promise<void> => {
        if (token.isCancellationRequested) {
            return;
        }
        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(directory);
        } catch {
            return;
        }
        for (const [name, type] of entries) {
            if (token.isCancellationRequested) {
                return;
            }
            if ((type & vscode.FileType.SymbolicLink) !== 0 || (type & vscode.FileType.Directory) === 0) {
                continue;
            }
            if (skippedDirectories.has(name.toLowerCase())) {
                continue;
            }
            const child = vscode.Uri.joinPath(directory, name);
            const isMatch = caseInsensitive ? normalizedNames.has(name.toLowerCase()) : exactNames.has(name);
            if (isMatch) {
                if (await safePath(child, workspaceRoot, false, true)) {
                    matches.push(child);
                }
                continue;
            }
            if (name.startsWith('.') && !allowHiddenNames.has(name)) {
                continue;
            }
            await walk(child);
        }
    };

    await walk(workspaceRoot);
    return matches;
}

async function resolveWorkspaceScanTargets(
    token: vscode.CancellationToken
): Promise<{ targets: ScanTarget[]; scannedConfiguredFoldersOnly: boolean } | undefined> {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
        return undefined;
    }

    const targets: ScanTarget[] = [];
    let scannedConfiguredFoldersOnly = true;

    for (const folder of folders) {
        if (token.isCancellationRequested) {
            return { targets: [], scannedConfiguredFoldersOnly };
        }
        const setting = vscode.workspace.getConfiguration('manulDown', folder.uri)
            .get<string>('images.directory', DEFAULT_IMAGES_DIRECTORY);
        const hints = describeImageScanHints(setting);
        const workspaceName = folder.name || path.posix.basename(folder.uri.path);

        if (hints.fixedRelativeSegments.length > 0) {
            for (const segments of hints.fixedRelativeSegments) {
                const targetDir = vscode.Uri.joinPath(folder.uri, ...segments);
                if (await safePath(targetDir, folder.uri, false, true)) {
                    targets.push({
                        directory: targetDir,
                        workspaceRoot: folder.uri,
                        workspaceName,
                        recursive: true,
                        skipHidden: false,
                        cleanupBoundary: targetDir,
                    });
                }
            }
        } else if (hints.folderNames.length > 0) {
            const matched = await findMatchingFoldersInWorkspace(folder.uri, hints.folderNames, token);
            for (const dir of matched) {
                targets.push({
                    directory: dir,
                    workspaceRoot: folder.uri,
                    workspaceName,
                    recursive: true,
                    skipHidden: false,
                    cleanupBoundary: dir,
                });
            }
        } else {
            scannedConfiguredFoldersOnly = false;
            targets.push({
                directory: folder.uri,
                workspaceRoot: folder.uri,
                workspaceName,
                recursive: true,
                skipHidden: true,
                cleanupBoundary: undefined,
            });
        }
    }

    return { targets, scannedConfiguredFoldersOnly };
}

async function collectCandidateImages(
    targets: readonly ScanTarget[],
    maxCandidates: number,
    identities: Map<string, Promise<string>>,
    token: vscode.CancellationToken
): Promise<{
    candidates: Map<string, UnusedImageCandidate>;
    knownKeys: Map<string, string>;
    aliases: Map<string, Set<string>>;
    limitExceeded: boolean;
}> {
    const candidates = new Map<string, UnusedImageCandidate>();
    const knownKeys = new Map<string, string>();
    const aliases = new Map<string, Set<string>>();
    let limitExceeded = false;

    const registerCandidate = async (
        fileUri: vscode.Uri,
        target: ScanTarget
    ): Promise<void> => {
        if (token.isCancellationRequested || limitExceeded) {
            return;
        }
        if (!await safePath(fileUri, target.workspaceRoot, false)) {
            return;
        }
        let stat: vscode.FileStat;
        try {
            stat = await vscode.workspace.fs.stat(fileUri);
        } catch {
            return;
        }
        if ((stat.type & vscode.FileType.SymbolicLink) !== 0 || (stat.type & vscode.FileType.File) === 0) {
            return;
        }
        const canonicalKey = await resolveCanonicalKey(fileUri, identities);
        if (candidates.has(canonicalKey)) {
            return;
        }
        if (candidates.size >= maxCandidates) {
            limitExceeded = true;
            return;
        }
        const cleanupBoundary = target.cleanupBoundary ?? (
            key(target.directory) === key(target.workspaceRoot) && target.recursive
                ? boundaryInsideWorkspace(fileUri, target.workspaceRoot)
                : undefined
        );
        const relativePath = relativeUriPathWithinDirectory(fileUri, target.workspaceRoot)
            ?? relativeUriPath(target.workspaceRoot, fileUri);
        candidates.set(canonicalKey, {
            uri: fileUri,
            canonicalKey,
            size: stat.size,
            workspaceRoot: target.workspaceRoot,
            workspaceName: target.workspaceName,
            relativePath,
            cleanupBoundary,
        });
        for (const spelling of [key(fileUri), canonicalKey]) {
            knownKeys.set(spelling, canonicalKey);
            const alias = spelling.toLowerCase();
            const set = aliases.get(alias) || new Set<string>();
            set.add(canonicalKey);
            aliases.set(alias, set);
        }
    };

    const walkTarget = async (directory: vscode.Uri, target: ScanTarget): Promise<void> => {
        if (token.isCancellationRequested || limitExceeded) {
            return;
        }
        if (!await safePath(directory, target.workspaceRoot, false, true)) {
            return;
        }
        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(directory);
        } catch {
            return;
        }
        for (const [name, type] of entries) {
            if (token.isCancellationRequested || limitExceeded) {
                return;
            }
            if ((type & vscode.FileType.SymbolicLink) !== 0) {
                continue;
            }
            const child = vscode.Uri.joinPath(directory, name);
            if ((type & vscode.FileType.Directory) !== 0) {
                if (!target.recursive || skippedDirectories.has(name.toLowerCase())) {
                    continue;
                }
                if (target.skipHidden && name.startsWith('.')) {
                    continue;
                }
                await walkTarget(child, target);
            } else if ((type & vscode.FileType.File) !== 0 && isSupportedImagePath(name)) {
                await registerCandidate(child, target);
            }
        }
    };

    for (const target of targets) {
        if (token.isCancellationRequested || limitExceeded) {
            break;
        }
        await walkTarget(target.directory, target);
    }

    return { candidates, knownKeys, aliases, limitExceeded };
}

async function findReferencedCandidates(
    findCandidate: (uri: vscode.Uri) => Promise<string | undefined>,
    options: Required<Pick<ImageCleanupScanOptions, 'maxMarkdownDocuments' | 'maxMarkdownDocumentBytes' | 'maxMarkdownScanBytes'>>,
    token: vscode.CancellationToken
): Promise<{ referenced: Set<string> } | { incompleteReason: string }> {
    const referenced = new Set<string>();
    try {
        const found = await vscode.workspace.findFiles(
            markdownReaderPattern,
            markdownExcludePattern,
            options.maxMarkdownDocuments + 1,
            token
        );
        if (token.isCancellationRequested) {
            return { incompleteReason: 'cancelled' };
        }
        if (found.length > options.maxMarkdownDocuments) {
            return {
                incompleteReason: `More than ${options.maxMarkdownDocuments} Markdown files were found in the workspace.`,
            };
        }

        const openDocuments = new Map(
            vscode.workspace.textDocuments
                .filter(doc => doc.languageId === 'markdown' || markdownReaderExtension.test(doc.uri.path))
                .map(doc => [key(doc.uri), doc])
        );
        const versions = [...openDocuments.values()].map(doc => ({ doc, version: doc.version }));
        const documentUris = new Map(found.map(uri => [key(uri), uri]));
        for (const doc of openDocuments.values()) {
            documentUris.set(key(doc.uri), doc.uri);
        }

        let scannedBytes = 0;
        let incompleteReason: string | undefined;
        await runWithConcurrency(
            [...documentUris.entries()],
            16,
            async ([docKey, docUri]) => {
                if (token.isCancellationRequested) {
                    incompleteReason ??= 'cancelled';
                    return;
                }
                if (incompleteReason) {
                    return;
                }
                const root = vscode.workspace.getWorkspaceFolder(docUri)?.uri;
                if (!root) {
                    return;
                }
                let text = openDocuments.get(docKey)?.getText();
                if (text === undefined) {
                    if (!await safePath(docUri, root, false)) {
                        incompleteReason ??= `Could not safely inspect Markdown file "${path.posix.basename(docUri.path)}".`;
                        return;
                    }
                    const stat = await vscode.workspace.fs.stat(docUri);
                    if (stat.size > options.maxMarkdownDocumentBytes) {
                        incompleteReason ??= `Markdown file "${path.posix.basename(docUri.path)}" exceeds the safe scan size limit.`;
                        return;
                    }
                    if (scannedBytes + stat.size > options.maxMarkdownScanBytes) {
                        incompleteReason ??= 'Total Markdown content in the workspace exceeds the safe scan size limit.';
                        return;
                    }
                    scannedBytes += stat.size;
                    const bytes = await vscode.workspace.fs.readFile(docUri);
                    if (bytes.includes(0)) {
                        incompleteReason ??= `Markdown file "${path.posix.basename(docUri.path)}" is not UTF-8 text and could not be scanned reliably.`;
                        return;
                    }
                    scannedBytes += Math.max(0, bytes.byteLength - stat.size);
                    text = Buffer.from(bytes).toString('utf8');
                } else {
                    scannedBytes += Buffer.byteLength(text, 'utf8');
                }
                if (scannedBytes > options.maxMarkdownScanBytes) {
                    incompleteReason ??= 'Total Markdown content in the workspace exceeds the safe scan size limit.';
                    return;
                }
                for (const reference of collectMarkdownFilePaths(text)) {
                    if (token.isCancellationRequested || incompleteReason) {
                        return;
                    }
                    for (const resolved of resolveReaderPaths(docUri, reference.path)) {
                        const matched = await findCandidate(resolved);
                        if (matched) {
                            referenced.add(matched);
                        }
                    }
                }
            },
            () => Boolean(token.isCancellationRequested) || Boolean(incompleteReason)
        );
        if (incompleteReason) {
            return { incompleteReason };
        }
        if (token.isCancellationRequested) {
            return { incompleteReason: 'cancelled' };
        }

        if (versions.some(entry => entry.doc.version !== entry.version)) {
            return {
                incompleteReason: 'An open Markdown document changed while scanning. Please try again.',
            };
        }
        return { referenced };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { incompleteReason: `Could not finish scanning Markdown references (${message}).` };
    }
}

export async function findUnusedImages(
    scope: ImageCleanupScope,
    token: vscode.CancellationToken,
    options: ImageCleanupScanOptions = {}
): Promise<ImageCleanupScanResult> {
    if (token.isCancellationRequested) {
        return { status: 'cancelled' };
    }
    if (!vscode.workspace.isTrusted) {
        return { status: 'untrusted' };
    }
    if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
        return { status: 'no-workspace' };
    }

    const targets: ScanTarget[] = [];
    let scopeLabel = 'workspace';
    let singleDocument = false;
    let scannedConfiguredFoldersOnly = false;

    if (scope.kind === 'document') {
        const target = resolveDocumentScanTarget(scope.uri);
        if (!target) {
            return { status: 'no-workspace' };
        }
        targets.push(target);
        scopeLabel = path.posix.basename(scope.uri.path);
        singleDocument = true;
    } else if (scope.kind === 'folder') {
        const target = resolveFolderScanTarget(scope.uri);
        if (!target) {
            return { status: 'no-workspace' };
        }
        targets.push(target);
        scopeLabel = path.posix.basename(scope.uri.path) || target.workspaceName;
    } else if (scope.kind === 'selection') {
        const labels: string[] = [];
        let documentTargets = 0;
        let folderTargets = 0;
        for (const selectedUri of scope.uris) {
            if (token.isCancellationRequested) {
                return { status: 'cancelled' };
            }
            try {
                const folder = vscode.workspace.getWorkspaceFolder(selectedUri);
                if (!folder || !await safePath(selectedUri, folder.uri, false)) {
                    continue;
                }
                const stat = await vscode.workspace.fs.stat(selectedUri);
                if ((stat.type & vscode.FileType.SymbolicLink) !== 0) {
                    continue;
                }
                if ((stat.type & vscode.FileType.Directory) !== 0) {
                    const target = resolveFolderScanTarget(selectedUri);
                    if (target) {
                        targets.push(target);
                        folderTargets++;
                        labels.push(path.posix.basename(selectedUri.path) || target.workspaceName);
                    }
                } else if ((stat.type & vscode.FileType.File) !== 0 && markdownReaderExtension.test(selectedUri.path)) {
                    const target = resolveDocumentScanTarget(selectedUri);
                    if (target) {
                        targets.push(target);
                        documentTargets++;
                        labels.push(path.posix.basename(selectedUri.path));
                    }
                }
            } catch {
                // Skip unreadable or vanished selections.
            }
        }
        if (targets.length === 0) {
            return { status: 'no-workspace' };
        }
        scopeLabel = labels.length === 1 ? labels[0] : `${labels.length} items`;
        singleDocument = documentTargets === 1 && folderTargets === 0;
    } else {
        const workspaceResult = await resolveWorkspaceScanTargets(token);
        if (!workspaceResult) {
            return { status: 'no-workspace' };
        }
        targets.push(...workspaceResult.targets);
        scannedConfiguredFoldersOnly = workspaceResult.scannedConfiguredFoldersOnly;
        scopeLabel = 'workspace';
    }

    if (token.isCancellationRequested) {
        return { status: 'cancelled' };
    }

    const maxCandidates = options.maxCandidateImages ?? defaultMaxCandidateImages;
    const identities = new Map<string, Promise<string>>();
    const { candidates, knownKeys, aliases, limitExceeded } = await collectCandidateImages(
        targets,
        maxCandidates,
        identities,
        token
    );

    if (token.isCancellationRequested) {
        return { status: 'cancelled' };
    }
    if (limitExceeded) {
        return {
            status: 'incomplete',
            reason: `More than ${maxCandidates} image files were found in the selected scope. Clean up a smaller folder instead.`,
        };
    }
    if (candidates.size === 0) {
        return { status: 'ok', candidates: [], scopeLabel, singleDocument, scannedConfiguredFoldersOnly };
    }

    const findCandidate = async (uri: vscode.Uri): Promise<string | undefined> => {
        const lexical = key(uri);
        const direct = knownKeys.get(lexical);
        if (direct) {
            return direct;
        }
        const aliasCandidates = aliases.get(lexical.toLowerCase());
        if (!aliasCandidates) {
            return undefined;
        }
        const root = vscode.workspace.getWorkspaceFolder(uri)?.uri;
        if (!root || !await safePath(uri, root, false)) {
            return undefined;
        }
        const identity = await resolveCanonicalKey(uri, identities);
        return aliasCandidates.has(identity) ? identity : undefined;
    };

    const referenceScan = await findReferencedCandidates(
        findCandidate,
        {
            maxMarkdownDocuments: options.maxMarkdownDocuments ?? defaultMaxMarkdownDocuments,
            maxMarkdownDocumentBytes: options.maxMarkdownDocumentBytes ?? defaultMaxMarkdownDocumentBytes,
            maxMarkdownScanBytes: options.maxMarkdownScanBytes ?? defaultMaxMarkdownScanBytes,
        },
        token
    );
    if ('incompleteReason' in referenceScan) {
        if (referenceScan.incompleteReason === 'cancelled' || token.isCancellationRequested) {
            return { status: 'cancelled' };
        }
        return { status: 'incomplete', reason: referenceScan.incompleteReason };
    }

    const unused = [...candidates.values()]
        .filter(candidate => !referenceScan.referenced.has(candidate.canonicalKey))
        .sort((a, b) => {
            const wsCompare = a.workspaceName.localeCompare(b.workspaceName, undefined, { sensitivity: 'base' });
            if (wsCompare !== 0) {
                return wsCompare;
            }
            return a.relativePath.localeCompare(b.relativePath, undefined, { sensitivity: 'base' });
        });

    return {
        status: 'ok',
        candidates: unused,
        scopeLabel,
        singleDocument,
        scannedConfiguredFoldersOnly,
    };
}

export async function deleteUnusedImages(
    candidates: readonly UnusedImageCandidate[],
    options: ImageCleanupDeleteOptions = {}
): Promise<ImageCleanupDeleteResult> {
    if (vscode.workspace.isTrusted === false) {
        return {
            deleted: [],
            failed: candidates.map(candidate => ({
                candidate,
                error: new Error('ManulDown requires a trusted workspace to clean up unused images.'),
            })),
            removedDirectories: [],
            backups: [],
            canUndo: false,
        };
    }
    const maxUndoBytes = typeof options.maxUndoBytes === 'number' && options.maxUndoBytes >= 0
        ? options.maxUndoBytes
        : defaultMaxUndoBytes;
    const deleted: UnusedImageCandidate[] = [];
    const failed: Array<{ readonly candidate: UnusedImageCandidate; readonly error: unknown }> = [];
    const backups: DeletedImageBackup[] = [];
    const cleanupDirectories = new Map<string, { uri: vscode.Uri; root: vscode.Uri }>();
    let canCaptureUndo = maxUndoBytes > 0;
    let undoBytes = 0;

    for (const candidate of candidates) {
        try {
            if (!await safePath(candidate.uri, candidate.workspaceRoot, false)) {
                throw new Error('The image path is outside the workspace or contains a symbolic link.');
            }
            let backupContent: Uint8Array | undefined;
            if (canCaptureUndo) {
                if (Number.isFinite(candidate.size) && undoBytes + Math.max(0, candidate.size) > maxUndoBytes) {
                    canCaptureUndo = false;
                    backups.length = 0;
                } else {
                    try {
                        const bytes = await vscode.workspace.fs.readFile(candidate.uri);
                        if (undoBytes + bytes.byteLength > maxUndoBytes) {
                            canCaptureUndo = false;
                            backups.length = 0;
                        } else {
                            backupContent = bytes;
                        }
                    } catch {
                        canCaptureUndo = false;
                        backups.length = 0;
                    }
                }
            }
            await vscode.workspace.fs.delete(candidate.uri, { recursive: false, useTrash: true });
            deleted.push(candidate);
            if (canCaptureUndo && backupContent) {
                backups.push({ candidate, content: backupContent });
                undoBytes += backupContent.byteLength;
            }

            if (candidate.cleanupBoundary && key(candidate.cleanupBoundary) !== key(candidate.workspaceRoot)) {
                let current = candidate.uri.with({ path: path.posix.dirname(candidate.uri.path) });
                while (
                    isUriLexicallyWithinDirectory(current, candidate.cleanupBoundary) &&
                    key(current) !== key(candidate.workspaceRoot)
                ) {
                    cleanupDirectories.set(key(current), { uri: current, root: candidate.workspaceRoot });
                    if (key(current) === key(candidate.cleanupBoundary)) {
                        break;
                    }
                    current = current.with({ path: path.posix.dirname(current.path) });
                }
            }
        } catch (error) {
            failed.push({ candidate, error });
        }
    }

    const removedDirectories: vscode.Uri[] = [];
    const orderedDirs = [...cleanupDirectories.values()]
        .sort((a, b) => b.uri.path.split('/').length - a.uri.path.split('/').length);

    for (const { uri, root } of orderedDirs) {
        try {
            if (key(uri) === key(root) || !await safePath(uri, root, false, true)) {
                continue;
            }
            if (uri.scheme === 'file') {
                await fs.rmdir(uri.fsPath);
                removedDirectories.push(uri);
            } else if ((await vscode.workspace.fs.readDirectory(uri)).length === 0) {
                await vscode.workspace.fs.delete(uri, { recursive: false, useTrash: false });
                removedDirectories.push(uri);
            }
        } catch {
            // Non-empty, already removed, or unwritable folders remain untouched.
        }
    }

    const canUndo = deleted.length > 0 && canCaptureUndo && backups.length === deleted.length;
    if (!canUndo) {
        backups.length = 0;
    }

    return { deleted, failed, removedDirectories, backups, canUndo };
}

function isExistsError(error: unknown): boolean {
    const code = (error as { code?: string } | undefined)?.code;
    return code === 'EEXIST' || code === 'FileExists';
}

export async function restoreDeletedImages(
    backups: readonly DeletedImageBackup[]
): Promise<ImageCleanupRestoreResult> {
    if (vscode.workspace.isTrusted === false) {
        return {
            restored: [],
            skipped: [],
            failed: backups.map(({ candidate }) => ({
                candidate,
                error: new Error('ManulDown requires a trusted workspace to restore deleted images.'),
            })),
        };
    }

    const restored: UnusedImageCandidate[] = [];
    const skipped: UnusedImageCandidate[] = [];
    const failed: Array<{ readonly candidate: UnusedImageCandidate; readonly error: unknown }> = [];

    for (const { candidate, content } of backups) {
        try {
            if (!await safePath(candidate.uri, candidate.workspaceRoot, true)) {
                throw new Error('The image path is outside the workspace or contains a symbolic link.');
            }
            let exists = false;
            try {
                if (candidate.uri.scheme === 'file') {
                    await fs.lstat(candidate.uri.fsPath);
                } else {
                    await vscode.workspace.fs.stat(candidate.uri);
                }
                exists = true;
            } catch (error) {
                if (!isMissingError(error)) {
                    throw error;
                }
            }
            if (exists) {
                skipped.push(candidate);
                continue;
            }

            const parentDir = candidate.uri.with({ path: path.posix.dirname(candidate.uri.path) });
            if (key(parentDir) !== key(candidate.workspaceRoot)) {
                await vscode.workspace.fs.createDirectory(parentDir);
                if (!await safePath(parentDir, candidate.workspaceRoot, false, true)) {
                    throw new Error('The image folder is outside the workspace or contains a symbolic link.');
                }
            }

            if (candidate.uri.scheme === 'file') {
                try {
                    await fs.writeFile(candidate.uri.fsPath, content, { flag: 'wx' });
                } catch (error) {
                    if (isExistsError(error)) {
                        skipped.push(candidate);
                        continue;
                    }
                    throw error;
                }
            } else {
                await vscode.workspace.fs.writeFile(candidate.uri, content);
            }
            restored.push(candidate);
        } catch (error) {
            failed.push({ candidate, error });
        }
    }

    return { restored, skipped, failed };
}

function buildQuickPickTitle(
    scopeLabel: string,
    selected: readonly CleanupQuickPickItem[],
    totalCount: number
): string {
    const selectedBytes = selected.reduce((sum, item) => sum + item.candidate.size, 0);
    const sizeText = selected.length > 0 ? ` · ${formatByteSize(selectedBytes)}` : '';
    const safeScope = sanitizeWorkspaceLinkDisplayText(scopeLabel, 120) || 'workspace';
    return `Clean Up Unused Images — ${safeScope} (${selected.length}/${totalCount} selected${sizeText})`;
}

async function pickUnusedImages(
    candidates: readonly UnusedImageCandidate[],
    scopeLabel: string
): Promise<UnusedImageCandidate[] | undefined> {
    const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
    const previewButton: vscode.QuickInputButton = {
        iconPath: new vscode.ThemeIcon('eye'),
        tooltip: 'Preview image',
    };
    const items: CleanupQuickPickItem[] = candidates.map(candidate => {
        const filename = sanitizeWorkspaceLinkDisplayText(
            path.posix.basename(candidate.relativePath),
            160
        ) || 'image';
        const dir = path.posix.dirname(candidate.relativePath);
        const dirLabel = dir === '.' ? '' : dir;
        const rawLocation = multiRoot
            ? (dirLabel ? `${candidate.workspaceName}/${dirLabel}` : candidate.workspaceName)
            : dirLabel;
        const location = rawLocation ? sanitizeWorkspaceLinkDisplayText(rawLocation, 200) : '';
        const sizeLabel = formatByteSize(candidate.size);
        return {
            label: `$(file-media) ${filename}`,
            description: location ? `${location} · ${sizeLabel}` : sizeLabel,
            picked: true,
            buttons: [previewButton],
            candidate,
        };
    });

    return new Promise<UnusedImageCandidate[] | undefined>(resolve => {
        const quickPick = vscode.window.createQuickPick<CleanupQuickPickItem>();
        let settled = false;
        const finish = (selection: UnusedImageCandidate[] | undefined): void => {
            if (settled) {
                return;
            }
            settled = true;
            quickPick.dispose();
            resolve(selection);
        };

        quickPick.canSelectMany = true;
        quickPick.ignoreFocusOut = true;
        quickPick.matchOnDescription = true;
        quickPick.placeholder = 'Select unused images to move to the Trash (Esc to cancel)';
        quickPick.items = items;
        quickPick.selectedItems = items;
        quickPick.title = buildQuickPickTitle(scopeLabel, items, items.length);

        quickPick.onDidChangeSelection(selected => {
            quickPick.title = buildQuickPickTitle(scopeLabel, selected, items.length);
        });
        quickPick.onDidTriggerItemButton(event => {
            const candidate = event.item.candidate;
            void (async () => {
                const safe = await isUriSecurelyWithinDirectory(
                    candidate.uri,
                    candidate.workspaceRoot,
                    componentUri => vscode.workspace.fs.stat(componentUri)
                );
                if (safe) {
                    void vscode.commands.executeCommand('vscode.open', candidate.uri, {
                        preview: true,
                        preserveFocus: true,
                    });
                }
            })();
        });
        quickPick.onDidAccept(() => {
            finish(quickPick.selectedItems.map(item => item.candidate));
        });
        quickPick.onDidHide(() => {
            finish(undefined);
        });

        quickPick.show();
    });
}

const maxModalDetailItems = 15;

async function confirmUnusedImagesModal(
    candidates: readonly UnusedImageCandidate[],
    scopeLabel: string
): Promise<UnusedImageCandidate[] | undefined> {
    const multiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
    const totalBytes = candidates.reduce((sum, item) => sum + item.size, 0);
    const noun = candidates.length === 1 ? 'image' : 'images';
    const message = `Move ${candidates.length} unused ${noun} (${formatByteSize(totalBytes)}) to the Trash?`;

    const shown = candidates.slice(0, maxModalDetailItems).map(item => {
        const displayPath = multiRoot ? `${item.workspaceName}/${item.relativePath}` : item.relativePath;
        return `• ${displayPath} (${formatByteSize(item.size)})`;
    });
    const remaining = candidates.length - shown.length;
    if (remaining > 0) {
        shown.push(`…and ${remaining} more`);
    }
    const detail = shown.join('\n');

    const moveAction = 'Move to Trash';
    const selectAction = 'Select Images…';
    const actions = candidates.length > 1 ? [moveAction, selectAction] : [moveAction];
    const choice = await vscode.window.showWarningMessage(message, { modal: true, detail }, ...actions);

    if (choice === moveAction) {
        return [...candidates];
    }
    if (choice === selectAction) {
        return pickUnusedImages(candidates, scopeLabel);
    }
    return undefined;
}

export async function runUnusedImageCleanup(
    scope: ImageCleanupScope,
    options: {
        readonly beforeScan?: () => Promise<boolean>;
        readonly confirmSelection?: (
            candidates: readonly UnusedImageCandidate[],
            scopeLabel: string
        ) => Promise<UnusedImageCandidate[] | undefined>;
        readonly scanOptions?: ImageCleanupScanOptions;
        readonly deleteOptions?: ImageCleanupDeleteOptions;
    } = {}
): Promise<void> {
    if (!vscode.workspace.isTrusted) {
        void vscode.window.showWarningMessage('ManulDown requires a trusted workspace to clean up unused images.');
        return;
    }
    if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
        void vscode.window.showInformationMessage('Open a workspace folder to clean up unused images.');
        return;
    }

    if (options.beforeScan) {
        const synced = await options.beforeScan();
        if (!synced) {
            void vscode.window.showWarningMessage(
                'ManulDown could not synchronize open editors before scanning. Finish editing and try again.'
            );
            return;
        }
    }

    const scanResult = await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: 'ManulDown: Scanning for unused images…',
            cancellable: true,
        },
        (_progress, token) => findUnusedImages(scope, token, options.scanOptions)
    );

    switch (scanResult.status) {
        case 'cancelled':
            return;
        case 'untrusted':
            void vscode.window.showWarningMessage('ManulDown requires a trusted workspace to clean up unused images.');
            return;
        case 'no-workspace':
            void vscode.window.showInformationMessage('Select a Markdown file or folder inside a workspace folder to clean up unused images.');
            return;
        case 'incomplete':
            void vscode.window.showWarningMessage(
                `ManulDown stopped image cleanup to avoid deleting referenced files: ${sanitizeNotificationText(scanResult.reason)}`
            );
            return;
        case 'ok':
            break;
    }

    if (scanResult.candidates.length === 0) {
        const safeScopeLabel = sanitizeNotificationText(scanResult.scopeLabel);
        const emptyMessage = scope.kind === 'workspace'
            ? (scanResult.scannedConfiguredFoldersOnly
                ? 'No unused images found in workspace image folders.'
                : 'No unused images found in the workspace.')
            : scanResult.singleDocument
                ? `No unused images found for ${safeScopeLabel}.`
                : `No unused images found in ${safeScopeLabel}.`;
        void vscode.window.showInformationMessage(emptyMessage);
        return;
    }

    const confirm = options.confirmSelection ?? confirmUnusedImagesModal;
    const selected = await confirm(scanResult.candidates, scanResult.scopeLabel);
    if (!selected || selected.length === 0) {
        return;
    }

    // Re-verify workspace trust and that selected candidates are still unreferenced
    // after confirmation in case documents were edited while the dialog was open.
    if (options.beforeScan) {
        const synced = await options.beforeScan();
        if (!synced) {
            void vscode.window.showWarningMessage(
                'ManulDown could not synchronize open editors before scanning. Finish editing and try again.'
            );
            return;
        }
    }
    const verifyToken: vscode.CancellationToken = {
        isCancellationRequested: false,
        onCancellationRequested: () => ({ dispose() { /* no-op */ } }),
    };
    const verifiedScan = await findUnusedImages(scope, verifyToken, options.scanOptions);
    if (verifiedScan.status !== 'ok') {
        if (verifiedScan.status === 'untrusted') {
            void vscode.window.showWarningMessage('ManulDown requires a trusted workspace to clean up unused images.');
        } else if (verifiedScan.status === 'incomplete') {
            void vscode.window.showWarningMessage(
                `ManulDown stopped image cleanup to avoid deleting referenced files: ${sanitizeNotificationText(verifiedScan.reason)}`
            );
        }
        return;
    }
    const stillUnusedKeys = new Set(verifiedScan.candidates.map(candidate => key(candidate.uri)));
    const verifiedSelected = selected.filter(candidate => stillUnusedKeys.has(key(candidate.uri)));
    if (verifiedSelected.length === 0) {
        void vscode.window.showInformationMessage('Selected images are now referenced or already removed.');
        return;
    }

    const result = await deleteUnusedImages(verifiedSelected, options.deleteOptions);
    const deletedCount = result.deleted.length;
    const failedCount = result.failed.length;
    const freedBytes = result.deleted.reduce((sum, item) => sum + item.size, 0);
    const undoAction = 'Undo';
    const handleUndoAction = (notification: Thenable<string | undefined>): void => {
        if (!result.canUndo) {
            return;
        }
        const pendingBackups = result.backups;
        void Promise.resolve(notification).then(async choice => {
            try {
                if (choice !== undoAction) {
                    return;
                }
                const restored = await restoreDeletedImages(pendingBackups);
                const restoredCount = restored.restored.length;
                const skippedCount = restored.skipped.length;
                const restoreFailedCount = restored.failed.length;
                const total = pendingBackups.length;
                if (skippedCount === 0 && restoreFailedCount === 0) {
                    const noun = restoredCount === 1 ? 'image' : 'images';
                    void vscode.window.showInformationMessage(`Restored ${restoredCount} ${noun}.`);
                } else if (restoredCount === 0 && restoreFailedCount === 0) {
                    const fileNoun = skippedCount === 1 ? 'file' : 'files';
                    const verb = skippedCount === 1 ? 'it already exists' : 'they already exist';
                    void vscode.window.showWarningMessage(
                        `Could not restore ${skippedCount} ${fileNoun} because ${verb}.`
                    );
                } else if (restoreFailedCount === 0) {
                    const fileNoun = skippedCount === 1 ? 'file' : 'files';
                    void vscode.window.showWarningMessage(
                        `Restored ${restoredCount} of ${total} images. Skipped ${skippedCount} existing ${fileNoun}.`
                    );
                } else if (restoredCount === 0) {
                    const fileNoun = restoreFailedCount === 1 ? 'file' : 'files';
                    void vscode.window.showErrorMessage(`Could not restore ${restoreFailedCount} ${fileNoun}.`);
                } else {
                    const notRestored = restoreFailedCount + skippedCount;
                    const fileNoun = notRestored === 1 ? 'file' : 'files';
                    void vscode.window.showWarningMessage(
                        `Restored ${restoredCount} of ${total} images. Could not restore ${notRestored} ${fileNoun}.`
                    );
                }
            } finally {
                pendingBackups.length = 0;
            }
        }, () => {
            pendingBackups.length = 0;
        });
    };

    if (failedCount === 0) {
        const noun = deletedCount === 1 ? 'image' : 'images';
        const message = `Moved ${deletedCount} unused ${noun} (${formatByteSize(freedBytes)}) to the Trash.`;
        const notification = result.canUndo
            ? vscode.window.showInformationMessage(message, undoAction)
            : vscode.window.showInformationMessage(message);
        handleUndoAction(notification);
    } else if (deletedCount === 0) {
        const noun = failedCount === 1 ? 'file' : 'files';
        void vscode.window.showErrorMessage(
            `Could not move ${failedCount} unused image ${noun} to the Trash.`
        );
    } else {
        const failedNoun = failedCount === 1 ? 'file' : 'files';
        const message = `Moved ${deletedCount} of ${verifiedSelected.length} unused images (${formatByteSize(freedBytes)}) to the Trash. Could not delete ${failedCount} ${failedNoun}.`;
        const notification = result.canUndo
            ? vscode.window.showWarningMessage(message, undoAction)
            : vscode.window.showWarningMessage(message);
        handleUndoAction(notification);
    }
}
