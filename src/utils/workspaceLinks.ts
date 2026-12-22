import { promises as fs } from 'fs';
import * as path from 'path';
import type { Uri } from 'vscode';

const bidiControlPattern = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const controlCharacterPattern = /[\u0000-\u001f\u007f-\u009f]/g;
const unsafeExternalLinkCharacterPattern = /[\u0000-\u001f\u007f-\u009f\s\\]/u;
const unsafeExternalLinkBidiPattern = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const unsafeDecodedExternalLinkPattern = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const maxExternalLinkLength = 4096;
const unsafePastedPathPattern = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u;
const maxPastedPathLength = 4096;

export function sanitizeWorkspaceLinkDisplayText(value: string, maxLength = 240): string {
    const normalized = String(value || '')
        .replace(bidiControlPattern, '')
        .replace(controlCharacterPattern, ' ')
        // QuickPick renders $(name) as a codicon. Do not let a hostile file name
        // or heading impersonate native picker UI.
        .replace(/\$\(/g, '$ (')
        .replace(/\s+/g, ' ')
        .trim();
    if (normalized.length <= maxLength) {
        return normalized;
    }
    return `${normalized.slice(0, Math.max(0, maxLength - 1))}\u2026`;
}

export function normalizeExternalLinkHref(value: string): string | null {
    const rawValue = String(value || '');
    const rawHref = rawValue.trim();
    if (
        !rawHref ||
        rawValue.length > maxExternalLinkLength ||
        unsafeExternalLinkCharacterPattern.test(rawValue) ||
        unsafeExternalLinkBidiPattern.test(rawValue) ||
        !/^(?:https?:\/\/|mailto:)/i.test(rawHref)
    ) {
        return null;
    }

    try {
        if (unsafeDecodedExternalLinkPattern.test(decodeURIComponent(rawHref))) {
            return null;
        }
        // URL parsing is local and performs no network request. Returning its
        // canonical href also avoids displaying a Unicode hostname differently
        // from the value that will actually be opened.
        const parsed = new URL(rawHref);
        const protocol = parsed.protocol.toLowerCase();
        if (protocol === 'http:' || protocol === 'https:') {
            if (!parsed.hostname || parsed.username || parsed.password) {
                return null;
            }
        } else if (protocol === 'mailto:') {
            if (!parsed.pathname || parsed.pathname.startsWith('//')) {
                return null;
            }
        } else {
            return null;
        }

        const normalizedHref = parsed.href;
        return normalizedHref.length <= maxExternalLinkLength
            ? normalizedHref
            : null;
    } catch {
        return null;
    }
}

export function normalizeNativeAbsolutePathForLink(
    value: string,
    platform = process.platform
): string | null {
    const rawPath = String(value || '');
    if (
        !rawPath ||
        rawPath.length > maxPastedPathLength ||
        rawPath !== rawPath.trim() ||
        unsafePastedPathPattern.test(rawPath)
    ) {
        return null;
    }

    if (platform === 'win32') {
        // Do not turn UNC shares, device paths, or drive-relative paths into
        // links. A second colon would address an NTFS alternate data stream.
        if (
            /^[\\/]{2}/.test(rawPath) ||
            !/^[a-z]:[\\/]/i.test(rawPath)
        ) {
            return null;
        }
        const normalized = path.win32.normalize(rawPath);
        return normalized.slice(2).includes(':') ? null : normalized;
    }

    if (!rawPath.startsWith('/') || rawPath.startsWith('//')) {
        return null;
    }
    return path.posix.normalize(rawPath);
}

export function encodeMarkdownRelativePath(relativePath: string): string {
    const normalized = String(relativePath || '').replace(/\\/g, '/');
    const encoded = normalized
        .split('/')
        .map((segment) => {
            if (segment === '.' || segment === '..') {
                return segment;
            }
            return encodeURIComponent(segment).replace(/[!'()*]/g, (character) =>
                `%${character.charCodeAt(0).toString(16).toUpperCase()}`
            );
        })
        .join('/');

    if (encoded.startsWith('./') || encoded.startsWith('../')) {
        return encoded;
    }
    return `./${encoded}`;
}

function getFileSystemVolumeRoot(uri: Uri): string {
    if (uri.scheme !== 'file') {
        return '';
    }
    const root = path.parse(uri.fsPath).root;
    return process.platform === 'win32' ? root.toLowerCase() : root;
}

export function canCreateRelativeWorkspaceLink(
    documentUri: Uri,
    targetUri: Uri
): boolean {
    if (
        documentUri.scheme !== targetUri.scheme ||
        documentUri.authority !== targetUri.authority
    ) {
        return false;
    }
    if (documentUri.scheme === 'file') {
        return getFileSystemVolumeRoot(documentUri) === getFileSystemVolumeRoot(targetUri);
    }
    return true;
}

export function buildWorkspaceRelativeHref(
    documentUri: Uri,
    targetUri: Uri,
    fragment = ''
): string | null {
    if (!canCreateRelativeWorkspaceLink(documentUri, targetUri)) {
        return null;
    }

    const normalizedFragment = String(fragment || '').replace(/^#+/, '');
    if (
        normalizedFragment &&
        documentUri.scheme === targetUri.scheme &&
        documentUri.authority === targetUri.authority &&
        documentUri.path === targetUri.path
    ) {
        return `#${encodeURIComponent(normalizedFragment)}`;
    }

    let relativePath: string;
    if (documentUri.scheme === 'file') {
        relativePath = path
            .relative(path.dirname(documentUri.fsPath), targetUri.fsPath)
            .replace(/\\/g, '/');
    } else {
        relativePath = path.posix.relative(
            path.posix.dirname(documentUri.path),
            targetUri.path
        );
    }
    if (!relativePath) {
        relativePath = path.posix.basename(targetUri.path);
    }

    const encodedPath = encodeMarkdownRelativePath(relativePath);
    return normalizedFragment
        ? `${encodedPath}#${encodeURIComponent(normalizedFragment)}`
        : encodedPath;
}

export function isUnsafeFileUri(uri: Uri): boolean {
    if (uri.scheme !== 'file') {
        return false;
    }
    if (uri.authority || uri.path.startsWith('//') || uri.path.includes('\\')) {
        return true;
    }
    // Reject colons outside a leading Windows drive letter (blocks NTFS Alternate Data Streams
    // such as /C:/ws/secret.txt:fake.png or relative secret.txt:fake.png resolved to a file URI).
    const pathAfterDrive = /^\/[A-Za-z]:(?:\/|$)/.test(uri.path) ? uri.path.slice(3) : uri.path;
    if (pathAfterDrive.includes(':')) {
        return true;
    }
    if (typeof uri.fsPath === 'string') {
        if (/^\\\\/.test(uri.fsPath)) {
            return true;
        }
        const fsPathAfterDrive = /^\/?[A-Za-z]:(?:[\\/]|$)/.test(uri.fsPath)
            ? uri.fsPath.replace(/^\/?[A-Za-z]:/, '')
            : uri.fsPath;
        if (fsPathAfterDrive.includes(':')) {
            return true;
        }
    }
    return false;
}

export function isUriLexicallyWithinDirectory(
    candidate: Uri,
    directory: Uri
): boolean {
    if (candidate.scheme !== directory.scheme || candidate.authority !== directory.authority) {
        return false;
    }
    if (
        candidate.path.includes('\\') ||
        directory.path.includes('\\') ||
        isUnsafeFileUri(candidate) ||
        isUnsafeFileUri(directory)
    ) {
        return false;
    }
    const normalizePathForComparison = (value: string): string => {
        if (candidate.scheme === 'file' && (process.platform === 'win32' || /^\/[A-Za-z]:(?:\/|$)/.test(value))) {
            return value.toLowerCase();
        }
        return value;
    };
    const relativePath = path.posix.relative(
        normalizePathForComparison(directory.path),
        normalizePathForComparison(candidate.path)
    );
    return relativePath === '' || (
        relativePath !== '..' &&
        !relativePath.startsWith('../') &&
        !path.posix.isAbsolute(relativePath)
    );
}

export function relativeUriPath(fromDirectory: Uri, target: Uri): string {
    if (fromDirectory.scheme === 'file' && target.scheme === 'file') {
        if (process.platform === 'win32' && fromDirectory.fsPath && target.fsPath) {
            return path.win32.relative(fromDirectory.fsPath, target.fsPath).replace(/\\/g, '/');
        }
        const fromPath = fromDirectory.path;
        const toPath = target.path;
        if (/^\/[A-Za-z]:(?:\/|$)/.test(fromPath) && /^\/[A-Za-z]:(?:\/|$)/.test(toPath)) {
            const toWin32 = (value: string) => {
                const stripped = value.slice(1);
                return /^[A-Za-z]:$/.test(stripped) ? `${stripped}/` : stripped;
            };
            return path.win32.relative(toWin32(fromPath), toWin32(toPath)).replace(/\\/g, '/');
        }
    }
    return path.posix.relative(fromDirectory.path, target.path);
}

export function relativeUriPathWithinDirectory(
    candidate: Uri,
    directory: Uri
): string | null {
    if (!isUriLexicallyWithinDirectory(candidate, directory)) {
        return null;
    }
    const candidateNormalized = path.posix.normalize(candidate.path).replace(/\/+$/, '');
    const directoryNormalized = path.posix.normalize(directory.path).replace(/\/+$/, '');
    const caseInsensitive = candidate.scheme === 'file' && (
        process.platform === 'win32' ||
        /^\/[A-Za-z]:(?:\/|$)/.test(directoryNormalized) ||
        /^\/[A-Za-z]:(?:\/|$)/.test(candidateNormalized)
    );
    const compareCandidate = caseInsensitive ? candidateNormalized.toLowerCase() : candidateNormalized;
    const compareDirectory = caseInsensitive ? directoryNormalized.toLowerCase() : directoryNormalized;
    if (compareCandidate === compareDirectory) {
        return '';
    }
    const prefix = compareDirectory === '' ? '/' : `${compareDirectory}/`;
    if (compareCandidate.startsWith(prefix)) {
        return candidateNormalized.slice(prefix.length);
    }
    return null;
}

export function isNativePathWithinDirectory(candidatePath: string, directoryPath: string): boolean {
    const normalizeForComparison = (value: string) =>
        process.platform === 'win32' ? value.toLowerCase() : value;
    const relativePath = path.relative(
        normalizeForComparison(directoryPath),
        normalizeForComparison(candidatePath)
    );
    return relativePath === '' || (
        relativePath !== '..' &&
        !relativePath.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativePath)
    );
}

export type NativePathSymlinkCheckResult = 'safe' | 'symlink' | 'missing' | 'outside';

const NETWORK_SHARE_TARGET_PATTERN = /^(?:[\\/]{2}|\\\?\?(?:\\Global)?\\UNC\\|\\\\[.?]\\UNC\\|\\Global\?\?\\UNC\\|\\DosDevices\\UNC\\|\\Device\\(?:Mup|LanmanRedirector|WebDavRedirector|RdpDr|Hgfs)\\)/i;
const WINDOWS_LOCAL_DEVICE_PREFIX = /^(?:\\\\[.?]\\|\\\?\?\\)(?=[A-Za-z]:[\\/])/;
const WINDOWS_NT_DEVICE_PREFIX = /^(?:\\\?\?\\|\\Global\?\?\\|\\DosDevices\\|\\Device\\|\\\\[.?]\\)/i;
const WINDOWS_GLOBALROOT_PATTERN = /(?:^|[\\/])GLOBALROOT(?:[\\/]|$)/i;

/**
 * Inspect `candidatePath` and its ancestor components using `fs.lstat` / `fs.readlink`
 * (never letting the OS follow symlinks) to detect any direct or chained symbolic
 * link targeting a UNC/network share or Windows network redirector device.
 */
export async function isNativePathSymlinkToNetworkShare(candidatePath: string): Promise<boolean> {
    const isSuspiciousDeviceOrShareTarget = (value: string): boolean => {
        if (!value || NETWORK_SHARE_TARGET_PATTERN.test(value) || WINDOWS_GLOBALROOT_PATTERN.test(value)) {
            return true;
        }
        const stripped = value.replace(WINDOWS_LOCAL_DEVICE_PREFIX, '');
        return (
            NETWORK_SHARE_TARGET_PATTERN.test(stripped) ||
            WINDOWS_NT_DEVICE_PREFIX.test(stripped) ||
            WINDOWS_GLOBALROOT_PATTERN.test(stripped)
        );
    };
    if (isSuspiciousDeviceOrShareTarget(candidatePath)) {
        return true;
    }
    const maxHops = 40;
    let hops = 0;
    let pendingPath = path.resolve(candidatePath);
    const visited = new Set<string>();

    while (true) {
        if (isSuspiciousDeviceOrShareTarget(pendingPath)) {
            return true;
        }
        const resolved = path.resolve(pendingPath);
        if (visited.has(resolved)) {
            return true;
        }
        visited.add(resolved);

        const parsedRoot = path.parse(resolved).root;
        const relative = path.relative(parsedRoot, resolved);
        const segments = relative ? relative.split(path.sep).filter(Boolean) : [];
        if (segments.length > 256) {
            return true;
        }

        let current = parsedRoot;
        let followedHop = false;
        for (let i = 0; i < segments.length; i++) {
            current = path.join(current, segments[i]);
            let stat;
            try {
                stat = await fs.lstat(current);
            } catch (error) {
                const code = (error as NodeJS.ErrnoException)?.code;
                if (code === 'ENOENT' || code === 'ENOTDIR') {
                    return false;
                }
                return true;
            }
            if (stat.isSymbolicLink()) {
                let target: string;
                try {
                    target = await fs.readlink(current);
                } catch {
                    return true;
                }
                if (!target || NETWORK_SHARE_TARGET_PATTERN.test(target) || WINDOWS_GLOBALROOT_PATTERN.test(target)) {
                    return true;
                }
                if (++hops > maxHops) {
                    return true;
                }
                const normalizedTarget = target.replace(WINDOWS_LOCAL_DEVICE_PREFIX, '');
                if (
                    NETWORK_SHARE_TARGET_PATTERN.test(normalizedTarget) ||
                    WINDOWS_NT_DEVICE_PREFIX.test(normalizedTarget) ||
                    WINDOWS_GLOBALROOT_PATTERN.test(normalizedTarget)
                ) {
                    return true;
                }
                const resolvedTarget = path.isAbsolute(normalizedTarget)
                    ? normalizedTarget
                    : path.resolve(path.dirname(current), normalizedTarget);
                const remaining = segments.slice(i + 1);
                pendingPath = remaining.length > 0
                    ? path.join(resolvedTarget, ...remaining)
                    : resolvedTarget;
                followedHop = true;
                break;
            }
        }
        if (!followedHop) {
            return false;
        }
    }
}

/**
 * Walk every path component strictly beneath `directoryPath` using `fs.lstat`
 * so symbolic links (including Windows UNC reparse points) are rejected before
 * any symlink-following `fs.realpath` or `fs.stat` call can traverse them.
 */
export async function checkNativePathNoSymlinksWithinDirectory(
    candidatePath: string,
    directoryPath: string
): Promise<NativePathSymlinkCheckResult> {
    const resolvedDirectory = path.resolve(directoryPath);
    const resolvedCandidate = path.resolve(candidatePath);
    if (!isNativePathWithinDirectory(resolvedCandidate, resolvedDirectory)) {
        return 'outside';
    }
    const relativePath = path.relative(resolvedDirectory, resolvedCandidate);
    const segments = relativePath ? relativePath.split(path.sep).filter(Boolean) : [];
    if (segments.length > 256) {
        return 'outside';
    }
    let current = resolvedDirectory;
    for (const segment of segments) {
        current = path.join(current, segment);
        try {
            const stat = await fs.lstat(current);
            if (stat.isSymbolicLink()) {
                return 'symlink';
            }
        } catch (error) {
            const code = (error as NodeJS.ErrnoException)?.code;
            if (code === 'ENOENT' || code === 'ENOTDIR') {
                return 'missing';
            }
            return 'outside';
        }
    }
    return 'safe';
}

export async function isUriSecurelyWithinDirectory(
    candidate: Uri,
    directory: Uri,
    readStat?: (uri: Uri) => PromiseLike<{ type: number }>
): Promise<boolean> {
    if (!isUriLexicallyWithinDirectory(candidate, directory)) {
        return false;
    }
    if (candidate.scheme !== 'file') {
        if (!readStat) {
            // Non-file providers have no realpath equivalent. Do not call a
            // lexical check "secure" unless every visible path component can
            // at least be checked for a symbolic-link file type.
            return false;
        }
        try {
            if (
                candidate.path.split('/').some(segment => segment === '.' || segment === '..') ||
                directory.path.split('/').some(segment => segment === '.' || segment === '..')
            ) {
                return false;
            }
            const relativePath = path.posix.relative(directory.path, candidate.path);
            const pathSegments = relativePath.split('/').filter(Boolean);
            if (pathSegments.length > 256) {
                return false;
            }
            const componentPaths = [directory.path];
            let currentPath = directory.path;
            for (const segment of pathSegments) {
                currentPath = path.posix.join(currentPath, segment);
                componentPaths.push(currentPath);
            }
            for (const componentPath of componentPaths) {
                const stat = await readStat(directory.with({ path: componentPath }));
                // vscode.FileType.SymbolicLink. Keep the numeric flag here so
                // this low-level utility retains a type-only vscode import.
                if ((stat.type & 64) !== 0) {
                    return false;
                }
            }
            return true;
        } catch {
            return false;
        }
    }
    try {
        const segmentCheck = await checkNativePathNoSymlinksWithinDirectory(candidate.fsPath, directory.fsPath);
        if (segmentCheck !== 'safe') {
            return false;
        }
        const [canonicalCandidate, canonicalDirectory] = await Promise.all([
            fs.realpath(candidate.fsPath),
            fs.realpath(directory.fsPath),
        ]);
        return isNativePathWithinDirectory(canonicalCandidate, canonicalDirectory);
    } catch {
        // Missing, inaccessible, or unresolvable paths must not cross the trust
        // boundary merely because their lexical path looked safe.
        return false;
    }
}
