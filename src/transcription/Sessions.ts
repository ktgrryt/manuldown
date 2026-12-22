import * as fs from 'fs/promises';
import { constants as fsConstants } from 'fs';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { Model, models } from './Assets';
import { InputSource, Source } from './Processes';
import { isNativePathWithinDirectory } from '../utils/workspaceLinks';
import {
    DEFAULT_TRANSCRIPTS_DIRECTORY,
    describeTranscriptScanHints,
    resolveAssetDirectoryNative,
    sanitizeDocumentFolderName,
} from '../utils/assetDirectory';
import { DateFormat, DEFAULT_DATE_FORMAT, formatTimestampForFilename } from '../utils/dateFormat';

export const TRANSCRIPTS_DIR_NAME = 'transcripts';
const TRANSCRIPT_FORMAT_VERSION = 1;
const MAX_SCAN_DIRECTORIES = 2000;
const MAX_SCAN_FILES = 200;
const MAX_TRANSCRIPT_BYTES = 2 * 1024 * 1024;
const SKIP_SCAN_DIRECTORIES = new Set([
    'node_modules', 'out', 'dist', 'build', 'vendor', 'venv', '__pycache__', 'target',
]);
const UUID_PATTERN = /^[a-f0-9-]{36}$/;

export interface Utterance {
    sessionId: string; startMs: number; endMs: number; final: boolean; text: string; source?: InputSource;
}
export interface Session {
    id: string; document: string; created: number; source: Source; model: Model; elapsedMs: number;
    ownerPid?: number; completed: boolean; entries: Utterance[]; savedFile?: string; error?: string;
    documentPath?: string; workspace?: string; transcriptFile?: string;
}
export const sourceLabels = { mic: 'Mic', system: 'System', both: 'Mixed audio' };
const labelToSource = new Map<string, InputSource | undefined>([
    [sourceLabels.mic, 'mic'],
    [sourceLabels.system, 'system'],
    [sourceLabels.both, undefined],
]);

export function timeLabel(ms: number) {
    const seconds = Math.floor(ms / 1000);
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
export function transcriptText(session: Session) {
    return session.entries.map(e => `[${timeLabel(e.startMs)}] ${sourceLabels[e.source ?? session.source]}: ${e.text}`).join('\n\n');
}
export async function saveMarkdown(session: Session, file: string) {
    // Acquire the new name exclusively before writing, including when two windows export.
    const handle = await fs.open(file, 'wx', 0o600);
    try {
        try { await handle.writeFile(transcriptText(session) + '\n'); await handle.sync(); }
        finally { await handle.close(); }
    } catch (error) {
        await fs.rm(file, { force: true });
        throw error;
    }
}

export function transcriptDocumentFolderName(documentFsPath: string): string {
    return sanitizeDocumentFolderName(documentFsPath);
}

export function formatTranscriptTimestamp(createdMs: number, dateFormat: DateFormat = DEFAULT_DATE_FORMAT): string {
    return formatTimestampForFilename(createdMs, dateFormat);
}

export function formatTranscriptRecord(session: Session, documentLabel?: string): string {
    const docValue = documentLabel ?? session.documentPath ?? session.document;
    const lines = [
        '---',
        `manuldown-transcript: ${TRANSCRIPT_FORMAT_VERSION}`,
        `id: ${JSON.stringify(session.id)}`,
        `document: ${JSON.stringify(docValue)}`,
        `created: ${JSON.stringify(new Date(session.created).toISOString())}`,
        `source: ${JSON.stringify(session.source)}`,
        `model: ${JSON.stringify(session.model)}`,
        `elapsedMs: ${Math.max(0, Math.round(session.elapsedMs || 0))}`,
    ];
    if (session.error) {
        lines.push(`error: ${JSON.stringify(session.error)}`);
    }
    lines.push('---', '');
    const body = transcriptText(session);
    return body ? `${lines.join('\n')}\n${body}\n` : `${lines.join('\n')}\n`;
}

function parseScalar(raw: string): string | number | undefined {
    const trimmed = raw.trim();
    if (!trimmed) { return ''; }
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
        try {
            const parsed = JSON.parse(trimmed);
            return typeof parsed === 'string' || typeof parsed === 'number' ? parsed : undefined;
        } catch {
            return undefined;
        }
    }
    if (/^\d+$/.test(trimmed)) {
        return Number(trimmed);
    }
    return trimmed;
}

function parseUtterances(body: string, sessionId: string, sessionSource: Source, elapsedMs: number): Utterance[] {
    const normalized = body.replace(/\r\n?/g, '\n').trim();
    if (!normalized) { return []; }
    const headerPattern = /^\[(\d+):(\d{2})\] (Mic|System|Mixed audio): ?(.*)$/;
    const entries: Utterance[] = [];
    let current: Utterance | undefined;
    for (const line of normalized.split('\n')) {
        const match = headerPattern.exec(line);
        if (match) {
            if (current) {
                current.text = current.text.replace(/\n+$/, '');
                entries.push(current);
            }
            const startMs = (Number(match[1]) * 60 + Number(match[2])) * 1000;
            const parsedSource = labelToSource.get(match[3]);
            current = {
                sessionId,
                startMs,
                endMs: startMs,
                final: true,
                text: match[4],
                ...(parsedSource ? { source: parsedSource } : {}),
            };
        } else if (current) {
            current.text += '\n' + line;
        }
    }
    if (current) {
        current.text = current.text.replace(/\n+$/, '');
        entries.push(current);
    }
    const nextStartBySource = new Map<Source, number>();
    for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        const entrySource = entry.source ?? sessionSource;
        const nextStart = nextStartBySource.get(entrySource);
        entry.endMs = nextStart !== undefined
            ? Math.max(entry.startMs, nextStart)
            : Math.max(entry.startMs, elapsedMs);
        nextStartBySource.set(entrySource, entry.startMs);
    }
    return entries;
}

export function parseTranscriptRecord(
    content: string,
    filePath: string,
    options: { workspace?: string; boundaryDir?: string; documentUriForRelative?: (relativePath: string) => string } = {}
): Session | undefined {
    const normalized = content.replace(/\r\n?/g, '\n');
    if (!normalized.startsWith('---\n')) { return undefined; }
    const closing = normalized.indexOf('\n---\n', 4);
    const closingAtEnd = closing === -1 && normalized.endsWith('\n---') ? normalized.length - 4 : closing;
    if (closingAtEnd === -1) { return undefined; }
    const frontmatter = normalized.slice(4, closingAtEnd);
    const body = closing === -1 ? '' : normalized.slice(closing + 5);

    const fields = new Map<string, string | number>();
    for (const line of frontmatter.split('\n')) {
        const separator = line.indexOf(':');
        if (separator <= 0) { continue; }
        const key = line.slice(0, separator).trim();
        const value = parseScalar(line.slice(separator + 1));
        if (value !== undefined) { fields.set(key, value); }
    }

    if (fields.get('manuldown-transcript') !== TRANSCRIPT_FORMAT_VERSION) { return undefined; }
    const id = fields.get('id');
    const source = fields.get('source');
    const model = fields.get('model');
    const createdRaw = fields.get('created');
    const elapsedRaw = fields.get('elapsedMs');
    const documentRaw = fields.get('document');
    const errorRaw = fields.get('error');

    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) { return undefined; }
    if (source !== 'mic' && source !== 'system' && source !== 'both') { return undefined; }
    const resolvedModel: Model = typeof model === 'string' && Object.prototype.hasOwnProperty.call(models, model)
        ? model as Model : 'base';
    const created = typeof createdRaw === 'number' ? createdRaw
        : typeof createdRaw === 'string' ? Date.parse(createdRaw) : Number.NaN;
    if (!Number.isFinite(created) || !Number.isFinite(new Date(created).getTime())) { return undefined; }
    const elapsedMs = typeof elapsedRaw === 'number' && Number.isFinite(elapsedRaw) && elapsedRaw >= 0 ? elapsedRaw : 0;
    const documentPath = typeof documentRaw === 'string' && documentRaw ? documentRaw.replace(/\\/g, '/') : undefined;
    const error = typeof errorRaw === 'string' && errorRaw ? errorRaw : undefined;

    const isNonRelativeDocumentPath = documentPath !== undefined &&
        /^(?:file:|(?:javascript|vbscript|data|command|mailto|tel|untitled|about|blob):|[a-z][a-z0-9+.-]*:\/\/|[a-z]:\/)/i.test(documentPath);

    let document = '';
    if (documentPath) {
        if (isNonRelativeDocumentPath) {
            try {
                const parsedUri = new URL(documentPath);
                if (
                    parsedUri.protocol === 'file:' &&
                    !parsedUri.hostname &&
                    !/[\u0000-\u001f\u007f]/.test(documentPath)
                ) {
                    parsedUri.search = '';
                    parsedUri.hash = '';
                    if (!options.boundaryDir || isNativePathWithinDirectory(fileURLToPath(parsedUri), options.boundaryDir)) {
                        document = parsedUri.href;
                    }
                }
            } catch {
                // Reject malformed or unsupported document URI schemes.
            }
        } else if (options.documentUriForRelative) {
            document = options.documentUriForRelative(documentPath);
        }
    }

    const entries = parseUtterances(body, id, source, elapsedMs);
    return {
        id,
        document,
        documentPath: documentPath && !isNonRelativeDocumentPath ? documentPath : undefined,
        workspace: options.workspace,
        created,
        source,
        model: resolvedModel,
        elapsedMs,
        completed: !error,
        entries,
        transcriptFile: filePath,
        ...(error ? { error } : {}),
    };
}

async function assertSafeSubdirectory(directory: string, boundary: string): Promise<void> {
    if (!isNativePathWithinDirectory(directory, boundary)) {
        throw new Error('The transcript save directory is outside the document directory.');
    }
    const relative = path.relative(boundary, directory);
    let current = boundary;
    const baseStat = await fs.lstat(boundary);
    if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
        throw new Error('The document directory must be a directory, not a symbolic link.');
    }
    if (relative) {
        for (const segment of relative.split(path.sep).filter(Boolean)) {
            current = path.join(current, segment);
            const stat = await fs.lstat(current);
            if (stat.isSymbolicLink() || !stat.isDirectory()) {
                throw new Error('The transcript save directory must be a directory, not a symbolic link.');
            }
        }
    }
    const [canonicalDirectory, canonicalBoundary] = await Promise.all([
        fs.realpath(directory),
        fs.realpath(boundary),
    ]);
    if (!isNativePathWithinDirectory(canonicalDirectory, canonicalBoundary)) {
        throw new Error('The transcript save directory resolves outside the document directory.');
    }
}

async function ensureSafeSubdirectoryPath(directory: string, boundary: string): Promise<void> {
    if (!isNativePathWithinDirectory(directory, boundary)) {
        throw new Error('The transcript save directory is invalid.');
    }
    await assertSafeSubdirectory(boundary, boundary);
    const relative = path.relative(boundary, directory);
    let current = boundary;
    for (const segment of relative.split(path.sep).filter(Boolean)) {
        current = path.join(current, segment);
        try {
            await fs.mkdir(current);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
                throw error;
            }
        }
        await assertSafeSubdirectory(current, boundary);
    }
}

export interface SaveWorkspaceTranscriptOptions {
    documentLabel?: string;
    directorySetting?: string;
    workspaceFsPath?: string;
    dateFormat?: DateFormat;
}

export async function saveWorkspaceTranscript(
    session: Session,
    documentFsPath: string,
    options?: string | SaveWorkspaceTranscriptOptions
): Promise<string> {
    const resolvedOptions: SaveWorkspaceTranscriptOptions = typeof options === 'string'
        ? { documentLabel: options }
        : (options ?? {});
    const resolved = resolveAssetDirectoryNative(
        documentFsPath,
        resolvedOptions.directorySetting,
        DEFAULT_TRANSCRIPTS_DIRECTORY,
        resolvedOptions.workspaceFsPath
    );

    await ensureSafeSubdirectoryPath(resolved.directory, resolved.boundary);

    const baseName = formatTranscriptTimestamp(session.created, resolvedOptions.dateFormat);
    const content = formatTranscriptRecord(session, resolvedOptions.documentLabel);
    let sequence = 1;
    while (true) {
        const filename = sequence === 1 ? `${baseName}.md` : `${baseName}-${sequence}.md`;
        sequence++;
        const target = path.join(resolved.directory, filename);
        await assertSafeSubdirectory(resolved.directory, resolved.boundary);
        let handle: fs.FileHandle;
        try {
            handle = await fs.open(target, 'wx', 0o600);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                continue;
            }
            throw error;
        }
        try {
            try {
                await handle.writeFile(content, 'utf8');
                await handle.sync();
            } finally {
                await handle.close();
            }
            return target;
        } catch (error) {
            await fs.rm(target, { force: true });
            throw error;
        }
    }
}

const READ_NOFOLLOW_FLAGS = fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0);

async function isTranscriptFileCandidate(filePath: string): Promise<boolean> {
    let handle: fs.FileHandle | undefined;
    try {
        handle = await fs.open(filePath, READ_NOFOLLOW_FLAGS);
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > MAX_TRANSCRIPT_BYTES) {
            return false;
        }
        const buffer = Buffer.alloc(160);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const head = buffer.subarray(0, bytesRead).toString('utf8');
        return head.includes('manuldown-transcript');
    } catch {
        return false;
    } finally {
        await handle?.close().catch(() => {});
    }
}

async function collectTranscriptFilesInDir(
    directory: string,
    boundary: string,
    files: Set<string>,
    counters: { dirs: number },
    maxDepth = Number.POSITIVE_INFINITY,
    depth = 0
): Promise<void> {
    if (files.size >= MAX_SCAN_FILES || counters.dirs >= MAX_SCAN_DIRECTORIES) { return; }
    counters.dirs++;
    let entries;
    try {
        entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        if (files.size >= MAX_SCAN_FILES || counters.dirs >= MAX_SCAN_DIRECTORIES) { return; }
        if (entry.isSymbolicLink()) { continue; }
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            if (depth >= maxDepth || entry.name.startsWith('.') || SKIP_SCAN_DIRECTORIES.has(entry.name)) { continue; }
            await collectTranscriptFilesInDir(fullPath, boundary, files, counters, maxDepth, depth + 1);
        } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
            if (isNativePathWithinDirectory(fullPath, boundary) && await isTranscriptFileCandidate(fullPath)) {
                files.add(fullPath);
            }
        }
    }
}

export async function scanWorkspaceTranscripts(
    rootDir: string,
    options: {
        workspace?: string;
        workspaceFsPath?: string;
        directorySetting?: string;
        recursive?: boolean;
        documentUriForRelative?: (relativePath: string) => string;
    } = {}
): Promise<Session[]> {
    let canonicalRoot: string;
    try {
        const stat = await fs.lstat(rootDir);
        if (stat.isSymbolicLink() || !stat.isDirectory()) { return []; }
        canonicalRoot = await fs.realpath(rootDir);
    } catch {
        return [];
    }

    const candidateFiles = new Set<string>();
    const counters = { dirs: 0 };
    const recursive = options.recursive !== false;
    const hints = describeTranscriptScanHints(options.directorySetting, options.workspaceFsPath);
    const targetNames = new Set(hints.folderNames);

    for (const fixedDir of hints.fixedDirs) {
        if (!isNativePathWithinDirectory(fixedDir, rootDir)) { continue; }
        try {
            await assertSafeSubdirectory(fixedDir, rootDir);
            await collectTranscriptFilesInDir(fixedDir, rootDir, candidateFiles, counters);
        } catch {
            // Configured folder does not exist yet or traverses a symbolic link.
        }
    }

    if (!recursive) {
        if (hints.scanAllDirs) {
            await collectTranscriptFilesInDir(rootDir, rootDir, candidateFiles, counters, 1);
        } else {
            for (const folderName of targetNames) {
                const direct = path.join(rootDir, folderName);
                try {
                    const stat = await fs.lstat(direct);
                    if (!stat.isSymbolicLink() && stat.isDirectory()) {
                        await collectTranscriptFilesInDir(direct, rootDir, candidateFiles, counters);
                    }
                } catch {
                    continue;
                }
            }
        }
    } else if (hints.scanAllDirs) {
        await collectTranscriptFilesInDir(rootDir, rootDir, candidateFiles, counters);
    } else {
        const queue = [rootDir];
        while (queue.length && candidateFiles.size < MAX_SCAN_FILES && counters.dirs < MAX_SCAN_DIRECTORIES) {
            const current = queue.shift()!;
            counters.dirs++;
            let entries;
            try {
                entries = await fs.readdir(current, { withFileTypes: true });
            } catch {
                continue;
            }
            for (const entry of entries) {
                if (!entry.isDirectory() || entry.isSymbolicLink()) { continue; }
                const child = path.join(current, entry.name);
                if (targetNames.has(entry.name)) {
                    await collectTranscriptFilesInDir(child, rootDir, candidateFiles, counters);
                    continue;
                }
                if (entry.name.startsWith('.') || SKIP_SCAN_DIRECTORIES.has(entry.name)) { continue; }
                queue.push(child);
            }
        }
    }

    const sessions: Session[] = [];
    for (const filePath of candidateFiles) {
        let handle: fs.FileHandle | undefined;
        try {
            const stat = await fs.lstat(filePath);
            if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_TRANSCRIPT_BYTES) { continue; }
            const canonicalFile = await fs.realpath(filePath);
            if (!isNativePathWithinDirectory(canonicalFile, canonicalRoot)) { continue; }
            handle = await fs.open(filePath, READ_NOFOLLOW_FLAGS);
            const fdStat = await handle.stat();
            if (!fdStat.isFile() || fdStat.size > MAX_TRANSCRIPT_BYTES) { continue; }
            const content = await handle.readFile({ encoding: 'utf8' });
            const parsed = parseTranscriptRecord(content, filePath, {
                workspace: options.workspace,
                boundaryDir: canonicalRoot,
                documentUriForRelative: options.documentUriForRelative,
            });
            if (parsed) { sessions.push(parsed); }
        } catch {
            continue;
        } finally {
            await handle?.close().catch(() => {});
        }
    }
    return sessions.sort((a, b) => b.created - a.created);
}

async function removeEmptyDir(directory: string, boundary: string): Promise<boolean> {
    if (!isNativePathWithinDirectory(directory, boundary)) { return false; }
    const normalizePath = (value: string): string => {
        const resolved = path.resolve(value);
        return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    if (normalizePath(directory) === normalizePath(boundary)) { return false; }
    try {
        const stat = await fs.lstat(directory);
        if (stat.isSymbolicLink() || !stat.isDirectory()) { return false; }
        await fs.rmdir(directory);
        return true;
    } catch {
        return false;
    }
}

export async function discardWorkspaceTranscript(filePath: string, boundaryDir: string): Promise<boolean> {
    if (!/\.md$/i.test(filePath)) { return false; }
    if (!isNativePathWithinDirectory(filePath, boundaryDir)) { return false; }

    // Walk every ancestor directory beneath boundaryDir with lstat BEFORE calling
    // lstat/realpath on filePath so an intermediate symlink or NTFS junction
    // cannot trigger UNC/SMB access or redirect deletion outside the folder.
    try {
        await assertSafeSubdirectory(path.dirname(filePath), boundaryDir);
    } catch {
        return false;
    }

    let canonicalBoundary: string;
    let canonicalFile: string;
    let content: string;
    let handle: fs.FileHandle | undefined;
    try {
        const stat = await fs.lstat(filePath, { bigint: true });
        if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1n || stat.size > BigInt(MAX_TRANSCRIPT_BYTES)) {
            return false;
        }
        [canonicalBoundary, canonicalFile] = await Promise.all([
            fs.realpath(boundaryDir),
            fs.realpath(filePath),
        ]);
        if (!isNativePathWithinDirectory(canonicalFile, canonicalBoundary)) {
            return false;
        }
        handle = await fs.open(filePath, READ_NOFOLLOW_FLAGS);
        const fdStat = await handle.stat({ bigint: true });
        if (
            !fdStat.isFile() ||
            fdStat.nlink > 1n ||
            fdStat.size > BigInt(MAX_TRANSCRIPT_BYTES) ||
            fdStat.dev !== stat.dev ||
            fdStat.ino !== stat.ino
        ) {
            return false;
        }
        content = await handle.readFile({ encoding: 'utf8' });
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ELOOP') { return false; }
        throw error;
    } finally {
        await handle?.close().catch(() => {});
    }

    if (!parseTranscriptRecord(content, filePath)) { return false; }
    try {
        await assertSafeSubdirectory(path.dirname(filePath), boundaryDir);
    } catch {
        return false;
    }
    await fs.rm(filePath, { force: true });

    // Clean up empty parent directories up to (but never including) the workspace/document boundary.
    let currentDir = path.dirname(filePath);
    for (let depth = 0; depth < 8; depth++) {
        if (!await removeEmptyDir(currentDir, boundaryDir)) { break; }
        const parent = path.dirname(currentDir);
        if (parent === currentDir) { break; }
        currentDir = parent;
    }
    return true;
}

export function applyResult(session: Session, result: Utterance) {
    if (result.sessionId !== session.id) { throw new Error('Mismatched transcript session.'); }
    const source = result.source ?? session.source;
    // Each input has its own partial hypothesis. Their time ranges may overlap.
    let insertAt = session.entries.length;
    for (let index = session.entries.length - 1; index >= 0; index--) {
        const previous = session.entries[index];
        const previousSource = previous.source ?? session.source;
        if (previousSource === source) {
            if (previous.startMs === result.startMs && !previous.final) {
                session.entries.splice(index, 1, ...(result.text ? [result] : []));
                return;
            }
            if (previous.endMs > result.startMs) { throw new Error('Cannot replace committed speech.'); }
            break;
        }
        if (previous.startMs > result.startMs || (previous.startMs === result.startMs && previousSource > source)) {
            insertAt = index;
        }
    }
    if (result.text) { session.entries.splice(insertAt, 0, result); }
}
export class SessionStore {
    constructor(private root: string) {}
    directory(doc: string) { return path.join(this.root, 'sessions', createHash('sha256').update(doc).digest('hex')); }
    workspaceDirectory(workspace: string) {
        return path.join(this.root, 'sessions', 'ws-' + createHash('sha256').update(workspace).digest('hex'));
    }
    private bucket(session: Pick<Session, 'document' | 'workspace'>) {
        return session.workspace ? this.workspaceDirectory(session.workspace) : this.directory(session.document);
    }
    private fileIn(directory: string, id: string) {
        if (!UUID_PATTERN.test(id)) { throw new Error('Invalid session identifier.'); }
        return path.join(directory, id + '.json');
    }
    async write(session: Session) {
        const content = JSON.stringify(session);
        const target = this.fileIn(this.bucket(session), session.id);
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        const temp = target + '.' + randomUUID() + '.tmp';
        try {
            const handle = await fs.open(temp, 'wx', 0o600);
            try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
            await fs.rename(temp, target);
        } finally { await fs.rm(temp, { force: true }); }
    }
    private async readDirectory(directory: string, filter: (item: Session) => boolean): Promise<Session[]> {
        let files: string[];
        try { files = await fs.readdir(directory); } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') { return []; }
            throw e;
        }
        const sessions: Session[] = [];
        for (const file of files.filter(f => /^[a-f0-9-]{36}\.json$/.test(f))) {
            let item: Session;
            let handle: fs.FileHandle | undefined;
            try {
                const fullPath = path.join(directory, file);
                const lstat = await fs.lstat(fullPath);
                if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > MAX_TRANSCRIPT_BYTES) {
                    continue;
                }
                handle = await fs.open(fullPath, READ_NOFOLLOW_FLAGS);
                const fdStat = await handle.stat();
                if (!fdStat.isFile() || fdStat.size > MAX_TRANSCRIPT_BYTES) {
                    continue;
                }
                item = JSON.parse(await handle.readFile({ encoding: 'utf8' }));
            } catch (error) {
                // A different window can discard a session while this list is open, and a crash can leave corrupt JSON.
                const code = (error as NodeJS.ErrnoException).code;
                if (code === 'ENOENT' || code === 'ELOOP' || error instanceof SyntaxError) { continue; }
                throw error;
            } finally {
                await handle?.close().catch(() => {});
            }
            if (!item || typeof item !== 'object') { continue; }
            if (
                typeof item.ownerPid === 'number' &&
                Number.isSafeInteger(item.ownerPid) &&
                item.ownerPid > 0 &&
                item.ownerPid !== process.pid
            ) {
                try { process.kill(item.ownerPid, 0); continue; } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') { continue; }
                }
            }
            if (file === item.id + '.json' && Array.isArray(item.entries) && filter(item)) { sessions.push(item); }
        }
        return sessions;
    }
    async history(doc: string, workspace?: string): Promise<Session[]> {
        const byId = new Map<string, Session>();
        if (workspace) {
            const wsSessions = await this.readDirectory(
                this.workspaceDirectory(workspace),
                item => item.workspace === workspace
            );
            for (const item of wsSessions) { byId.set(item.id, item); }
        }
        const docSessions = await this.readDirectory(
            this.directory(doc),
            item => item.document === doc
        );
        for (const item of docSessions) {
            if (!byId.has(item.id)) { byId.set(item.id, item); }
        }
        return [...byId.values()].sort((a, b) => b.created - a.created);
    }
    async discard(session: Pick<Session, 'id' | 'document' | 'workspace'>) {
        const removals: Promise<void>[] = [];
        if (session.workspace) {
            removals.push(fs.rm(this.fileIn(this.workspaceDirectory(session.workspace), session.id), { force: true }));
        }
        if (session.document) {
            removals.push(fs.rm(this.fileIn(this.directory(session.document), session.id), { force: true }));
        }
        await Promise.all(removals);
    }
}
