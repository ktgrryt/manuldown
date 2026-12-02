import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { collectMarkdownLinkPaths } from '../utils/markdownImagePaths';
import {
    isUriLexicallyWithinDirectory,
    isUriSecurelyWithinDirectory,
    relativeUriPathWithinDirectory,
    sanitizeWorkspaceLinkDisplayText,
} from '../utils/workspaceLinks';

export interface BacklinkMatch {
    readonly line: number;
    readonly snippet: string;
}

export interface BacklinkFileItem {
    readonly id: string;
    readonly fileName: string;
    readonly folderPath: string;
    readonly relativePath: string;
    readonly count: number;
    readonly matches: readonly BacklinkMatch[];
}

export interface BacklinkScanResult {
    readonly status: 'ok' | 'no-workspace' | 'error';
    readonly items: readonly BacklinkFileItem[];
    readonly totalLinks: number;
    readonly truncated?: boolean;
    readonly message?: string;
    readonly urisById: Map<string, vscode.Uri>;
}

export interface BacklinkScanOptions {
    readonly maxMarkdownDocuments?: number;
    readonly maxMarkdownDocumentBytes?: number;
    readonly maxMarkdownScanBytes?: number;
    readonly maxMatchesPerFile?: number;
    readonly token?: vscode.CancellationToken;
}

export const defaultMaxBacklinkDocuments = 5000;
export const defaultMaxBacklinkDocumentBytes = 2 * 1024 * 1024;
export const defaultMaxBacklinkScanBytes = 64 * 1024 * 1024;
export const defaultMaxMatchesPerFile = 5;

const markdownExtensions = [
    'md', 'mkd', 'mkdn', 'mdwn', 'mdown', 'markdown', 'markdn',
    'mdtxt', 'mdtext', 'litcoffee', 'ron', 'ronn', 'workbook', 'mdc',
];
const markdownFilePattern = `**/*.{${markdownExtensions.map(extension =>
    [...extension].map(character => `[${character}${character.toUpperCase()}]`).join('')).join(',')}}`;
export const markdownBacklinkExtensionPattern = new RegExp(`\\.(?:${markdownExtensions.join('|')})$`, 'i');
const markdownExcludePattern = '**/{.git,.hg,.svn,node_modules,.vscode-test}/**';

const utf8Decoder = new TextDecoder('utf-8');

export function lexicalUriKey(uri: vscode.Uri): string {
    const normalizedPath = path.posix.normalize(uri.path);
    const value = uri.with({ path: normalizedPath, query: '', fragment: '' }).toString();
    return uri.scheme === 'file' && process.platform === 'win32' ? value.toLowerCase() : value;
}

function safeDecodeURIComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

export function resolveLinkTargetUris(
    sourceUri: vscode.Uri,
    href: string,
    workspaceRoot?: vscode.Uri
): vscode.Uri[] {
    const trimmed = String(href || '').trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('?')) {
        return [];
    }
    if (/^file:/i.test(trimmed)) {
        try {
            const parsed = vscode.Uri.parse(trimmed);
            if (parsed.scheme === 'file' && !parsed.authority) {
                return [parsed.with({ query: '', fragment: '' })];
            }
        } catch {
            // Ignore malformed file URIs.
        }
        return [];
    }
    // Reject other URL schemes (http:, https:, mailto:, data:, etc.) except Windows drive letters.
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !(sourceUri.scheme === 'file' && /^[a-z]:[\\/]/i.test(trimmed))) {
        return [];
    }

    const suffixAt = trimmed.search(/[?#]/);
    const rawPathname = suffixAt < 0 ? trimmed : trimmed.slice(0, suffixAt);
    const decoded = safeDecodeURIComponent(rawPathname);
    if (!decoded || /[\u0000-\u001f\u007f]/.test(decoded)) {
        return [];
    }

    if (sourceUri.scheme === 'file' && /^[a-z]:[\\/]/i.test(decoded)) {
        return [vscode.Uri.file(decoded)];
    }
    if (decoded.includes('\\')) {
        return [];
    }
    if (decoded.startsWith('//')) {
        return [];
    }
    if (decoded.startsWith('/')) {
        const results: vscode.Uri[] = [
            sourceUri.with({ path: path.posix.normalize(decoded), query: '', fragment: '' }),
        ];
        if (workspaceRoot) {
            results.push(vscode.Uri.joinPath(workspaceRoot, decoded.slice(1)));
        }
        return results;
    }

    const sourceDirectory = sourceUri.with({
        path: path.posix.dirname(sourceUri.path),
        query: '',
        fragment: '',
    });
    return [vscode.Uri.joinPath(sourceDirectory, decoded)];
}

function getLineAndSnippet(markdown: string, offset: number): BacklinkMatch {
    const boundedOffset = Math.max(0, Math.min(offset, markdown.length));
    let line = 1;
    let lineStart = 0;
    for (let index = 0; index < boundedOffset; index++) {
        if (markdown.charCodeAt(index) === 10) {
            line++;
            lineStart = index + 1;
        }
    }
    let lineEnd = markdown.indexOf('\n', lineStart);
    if (lineEnd === -1) {
        lineEnd = markdown.length;
    }
    if (lineEnd > lineStart && markdown.charCodeAt(lineEnd - 1) === 13) {
        lineEnd--;
    }
    const rawLine = markdown.slice(lineStart, lineEnd);
    const snippet = sanitizeWorkspaceLinkDisplayText(rawLine, 160);
    return { line, snippet };
}

function mightContainTargetLink(markdown: string, targetExtension: string): boolean {
    if (!markdown) {
        return false;
    }
    if (!markdown.includes('(') && !markdown.includes(']:') && !markdown.includes('<')) {
        return false;
    }
    if (targetExtension && /^\.[a-z0-9]+$/i.test(targetExtension)) {
        const lower = markdown.toLowerCase();
        if (!lower.includes(targetExtension.toLowerCase()) && !markdown.includes('%')) {
            return false;
        }
    }
    return true;
}

export async function extractBacklinkMatches(
    markdown: string,
    sourceUri: vscode.Uri,
    targetKeys: ReadonlySet<string>,
    workspaceRoot?: vscode.Uri,
    resolveKey?: (uri: vscode.Uri) => Promise<string>,
    maxMatchesPerFile = defaultMaxBacklinkDocuments
): Promise<{ count: number; matches: BacklinkMatch[] }> {
    const references = collectMarkdownLinkPaths(markdown);
    if (references.length === 0) {
        return { count: 0, matches: [] };
    }

    let count = 0;
    const matches: BacklinkMatch[] = [];
    const seenLines = new Set<number>();

    for (const reference of references) {
        const resolvedUris = resolveLinkTargetUris(sourceUri, reference.path, workspaceRoot);
        if (resolvedUris.length === 0) {
            continue;
        }
        let matched = false;
        for (const resolvedUri of resolvedUris) {
            const lexical = lexicalUriKey(resolvedUri);
            if (targetKeys.has(lexical)) {
                matched = true;
                break;
            }
            if (resolveKey) {
                const canonical = await resolveKey(resolvedUri);
                if (targetKeys.has(canonical)) {
                    matched = true;
                    break;
                }
            }
        }
        if (!matched) {
            continue;
        }

        count++;
        if (matches.length < maxMatchesPerFile) {
            const match = getLineAndSnippet(markdown, reference.start);
            if (!seenLines.has(match.line)) {
                seenLines.add(match.line);
                matches.push(match);
            }
        }
    }

    return { count, matches };
}

export async function scanWorkspaceBacklinks(
    targetUri: vscode.Uri,
    options: BacklinkScanOptions = {}
): Promise<BacklinkScanResult> {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
        return {
            status: 'no-workspace',
            items: [],
            totalLinks: 0,
            urisById: new Map(),
        };
    }

    const maxDocuments = options.maxMarkdownDocuments ?? defaultMaxBacklinkDocuments;
    const maxDocumentBytes = options.maxMarkdownDocumentBytes ?? defaultMaxBacklinkDocumentBytes;
    const maxScanBytes = options.maxMarkdownScanBytes ?? defaultMaxBacklinkScanBytes;
    const maxMatchesPerFile = options.maxMatchesPerFile ?? defaultMaxMatchesPerFile;
    const token = options.token;

    const canonicalCache = new Map<string, Promise<string>>();
    const resolveKey = (uri: vscode.Uri): Promise<string> => {
        const lexical = lexicalUriKey(uri);
        let pending = canonicalCache.get(lexical);
        if (!pending) {
            pending = uri.scheme === 'file'
                ? fs.realpath(uri.fsPath)
                    .then(resolved => lexicalUriKey(vscode.Uri.file(resolved)))
                    .catch(() => lexical)
                : Promise.resolve(lexical);
            canonicalCache.set(lexical, pending);
        }
        return pending;
    };

    const targetLexicalKey = lexicalUriKey(targetUri);
    const targetCanonicalKey = await resolveKey(targetUri);
    const targetKeys = new Set<string>([targetLexicalKey, targetCanonicalKey]);
    const targetExtension = path.posix.extname(targetUri.path);

    const openDocumentTextByKey = new Map<string, string>();
    for (const openDoc of vscode.workspace.textDocuments) {
        if (openDoc.uri.scheme === 'untitled') {
            continue;
        }
        const text = openDoc.getText();
        openDocumentTextByKey.set(lexicalUriKey(openDoc.uri), text);
        const canonical = await resolveKey(openDoc.uri);
        openDocumentTextByKey.set(canonical, text);
    }

    const multiRoot = folders.length > 1;
    const candidateEntries: Array<{ uri: vscode.Uri; folder: vscode.WorkspaceFolder }> = [];
    const seenCandidateKeys = new Set<string>();
    let truncated = false;

    for (const folder of folders) {
        if (token?.isCancellationRequested) {
            return { status: 'ok', items: [], totalLinks: 0, urisById: new Map() };
        }
        const remaining = maxDocuments - candidateEntries.length;
        if (remaining <= 0) {
            truncated = true;
            break;
        }
        const found = await vscode.workspace.findFiles(
            new vscode.RelativePattern(folder, markdownFilePattern),
            markdownExcludePattern,
            remaining + 1,
            token
        );
        if (found.length > remaining) {
            truncated = true;
        }
        for (const uri of found.slice(0, remaining)) {
            const lexical = lexicalUriKey(uri);
            if (seenCandidateKeys.has(lexical)) {
                continue;
            }
            seenCandidateKeys.add(lexical);
            candidateEntries.push({ uri, folder });
        }
    }

    const statCache = new Map<string, Promise<vscode.FileStat>>();
    const readStat = (uri: vscode.Uri): Promise<vscode.FileStat> => {
        const cacheKey = uri.toString();
        let pending = statCache.get(cacheKey);
        if (!pending) {
            pending = Promise.resolve(vscode.workspace.fs.stat(uri));
            statCache.set(cacheKey, pending);
        }
        return pending;
    };

    const rawResults: Array<{
        uri: vscode.Uri;
        fileName: string;
        folderPath: string;
        relativePath: string;
        count: number;
        matches: BacklinkMatch[];
    }> = [];
    let totalBytesScanned = 0;

    for (const { uri, folder } of candidateEntries) {
        if (token?.isCancellationRequested) {
            return { status: 'ok', items: [], totalLinks: 0, urisById: new Map() };
        }
        if (!isUriLexicallyWithinDirectory(uri, folder.uri)) {
            continue;
        }
        const candidateLexicalKey = lexicalUriKey(uri);
        if (targetKeys.has(candidateLexicalKey)) {
            continue;
        }
        const candidateCanonicalKey = await resolveKey(uri);
        if (targetKeys.has(candidateCanonicalKey)) {
            continue;
        }

        if (!await isUriSecurelyWithinDirectory(uri, folder.uri, readStat)) {
            continue;
        }

        let markdown: string;
        const openText = openDocumentTextByKey.get(candidateCanonicalKey) ??
            openDocumentTextByKey.get(candidateLexicalKey);
        if (openText !== undefined) {
            const byteLength = Buffer.byteLength(openText, 'utf8');
            if (byteLength > maxDocumentBytes) {
                continue;
            }
            if (totalBytesScanned + byteLength > maxScanBytes) {
                truncated = true;
                break;
            }
            totalBytesScanned += byteLength;
            markdown = openText;
        } else {
            let stat: vscode.FileStat;
            try {
                stat = await readStat(uri);
            } catch {
                continue;
            }
            if (
                (stat.type & vscode.FileType.File) === 0 ||
                (stat.type & vscode.FileType.SymbolicLink) !== 0 ||
                stat.size > maxDocumentBytes
            ) {
                continue;
            }
            if (totalBytesScanned + stat.size > maxScanBytes) {
                truncated = true;
                break;
            }
            try {
                const bytes = await vscode.workspace.fs.readFile(uri);
                totalBytesScanned += bytes.byteLength;
                if (bytes.byteLength > maxDocumentBytes) {
                    continue;
                }
                markdown = utf8Decoder.decode(bytes);
            } catch {
                continue;
            }
        }

        if (!mightContainTargetLink(markdown, targetExtension)) {
            continue;
        }

        const { count, matches } = await extractBacklinkMatches(
            markdown,
            uri,
            targetKeys,
            folder.uri,
            resolveKey,
            maxMatchesPerFile
        );
        if (count === 0) {
            continue;
        }

        const withinFolder = relativeUriPathWithinDirectory(uri, folder.uri) ?? path.posix.basename(uri.path);
        const displayRelativePath = multiRoot
            ? `${folder.name || path.posix.basename(folder.uri.path)}/${withinFolder}`
            : withinFolder;
        const normalizedRelative = displayRelativePath.replace(/\\/g, '/');
        const slash = normalizedRelative.lastIndexOf('/');
        const rawFileName = slash >= 0 ? normalizedRelative.slice(slash + 1) : normalizedRelative;
        const rawFolderPath = slash >= 0 ? normalizedRelative.slice(0, slash) : '';

        rawResults.push({
            uri,
            fileName: sanitizeWorkspaceLinkDisplayText(rawFileName, 160) || 'file.md',
            folderPath: sanitizeWorkspaceLinkDisplayText(rawFolderPath, 240),
            relativePath: sanitizeWorkspaceLinkDisplayText(normalizedRelative, 320),
            count,
            matches,
        });
    }

    rawResults.sort((first, second) =>
        first.relativePath.localeCompare(second.relativePath, undefined, { numeric: true, sensitivity: 'base' })
    );

    const urisById = new Map<string, vscode.Uri>();
    const items: BacklinkFileItem[] = rawResults.map((entry, index) => {
        const id = `backlink-${index}`;
        urisById.set(id, entry.uri);
        return {
            id,
            fileName: entry.fileName,
            folderPath: entry.folderPath,
            relativePath: entry.relativePath,
            count: entry.count,
            matches: entry.matches,
        };
    });

    const totalLinks = items.reduce((sum, item) => sum + item.count, 0);
    return {
        status: 'ok',
        items,
        totalLinks,
        ...(truncated ? { truncated: true } : {}),
        urisById,
    };
}
