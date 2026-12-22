import * as path from 'path';
import type { Uri } from 'vscode';
import {
    isNativePathWithinDirectory,
    isUriLexicallyWithinDirectory,
    relativeUriPathWithinDirectory,
} from './workspaceLinks';

export const DEFAULT_IMAGES_DIRECTORY = 'images/${documentName}';
export const DEFAULT_TRANSCRIPTS_DIRECTORY = 'transcripts/${documentName}';

const UNSAFE_SETTING_PATTERN = /[\u0000-\u001f\u007f]/;
const SCHEME_OR_DRIVE_PATTERN = /^[a-z][a-z0-9+.-]*:/i;
const RESERVED_DIRECTORY_SEGMENTS = new Set(['.git', '.hg', '.svn', '.vscode']);
const WINDOWS_RESERVED_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export interface ParsedDirectoryTemplate {
    raw: string;
    workspaceRelative: boolean;
    usesDocumentName: boolean;
    /** Normalized POSIX segments relative to the template's anchor (empty means anchor itself). */
    segments: string[];
    /** Leading literal folder name when the template starts with a non-placeholder segment. */
    leadingFolder?: string;
}

export function sanitizeDocumentFolderName(documentPath: string): string {
    const parsed = path.posix.parse(documentPath.replace(/\\/g, '/')).name;
    const cleaned = parsed.replace(/[\\/]/g, '').replace(/[\s.]+$/, '').trim();
    if (
        !cleaned ||
        cleaned === '.' ||
        cleaned === '..' ||
        UNSAFE_SETTING_PATTERN.test(cleaned) ||
        WINDOWS_RESERVED_DEVICE_NAME.test(cleaned.split('.')[0])
    ) {
        return 'document';
    }
    return cleaned;
}

export function parseDirectoryTemplate(
    settingValue: unknown,
    defaultTemplate: string,
    documentName: string
): ParsedDirectoryTemplate {
    const trimmed = typeof settingValue === 'string' ? settingValue.trim() : '';
    const template = trimmed || defaultTemplate;
    if (UNSAFE_SETTING_PATTERN.test(template)) {
        throw new Error('The configured directory path contains invalid control characters.');
    }

    const normalizedSlashes = template.replace(/\\/g, '/');
    let workspaceRelative = false;
    let body = normalizedSlashes;

    if (body === '${workspaceFolder}' || body.startsWith('${workspaceFolder}/')) {
        workspaceRelative = true;
        body = body.slice('${workspaceFolder}'.length).replace(/^\/+/, '');
    } else if (body.startsWith('/')) {
        if (body.startsWith('//')) {
            throw new Error('The configured directory path cannot be a UNC or network path.');
        }
        workspaceRelative = true;
        body = body.replace(/^\/+/, '');
    } else if (SCHEME_OR_DRIVE_PATTERN.test(body)) {
        throw new Error('The configured directory path must be relative to the document or ${workspaceFolder}.');
    }

    const usesDocumentName = body.includes('${documentName}');
    const templateSegments: string[] = [];
    for (const part of body.split('/')) {
        if (!part || part === '.') {
            continue;
        }
        if (part === '..') {
            if (templateSegments.length > 0 && templateSegments[templateSegments.length - 1] !== '..') {
                templateSegments.pop();
            } else if (workspaceRelative) {
                throw new Error('The configured directory path cannot escape the workspace folder.');
            } else {
                templateSegments.push('..');
            }
            continue;
        }
        if (SCHEME_OR_DRIVE_PATTERN.test(part) || part.includes(':')) {
            throw new Error('The configured directory path contains an invalid segment.');
        }
        if (/[\s.]+$/.test(part)) {
            throw new Error('The configured directory path cannot end a segment with spaces or dots.');
        }
        if (RESERVED_DIRECTORY_SEGMENTS.has(part.toLowerCase())) {
            throw new Error('The configured directory path cannot target a reserved repository or editor metadata folder.');
        }
        templateSegments.push(part);
    }
    const firstLiteral = templateSegments[0] &&
        !templateSegments[0].includes('${') &&
        templateSegments[0] !== '..'
        ? templateSegments[0]
        : undefined;
    // Use a replacer callback so "$" metacharacters in documentName (such as $` or $')
    // are inserted literally rather than interpreted by String.prototype.replace.
    const segments = templateSegments.map(part => part.replace(/\$\{documentName\}/g, () => documentName));
    for (let index = 0; index < segments.length; index++) {
        const segment = segments[index];
        const wasParentTraversal = templateSegments[index] === '..';
        if (!segment || segment === '.' || (!wasParentTraversal && segment === '..')) {
            throw new Error('The configured directory path contains an invalid segment.');
        }
        if (segment !== '..' && (SCHEME_OR_DRIVE_PATTERN.test(segment) || segment.includes(':'))) {
            throw new Error('The configured directory path contains an invalid segment.');
        }
        if (segment !== '..' && /[\s.]+$/.test(segment)) {
            throw new Error('The configured directory path cannot end a segment with spaces or dots.');
        }
        const trimmedSegment = segment.replace(/[\s.]+$/, '');
        if (
            RESERVED_DIRECTORY_SEGMENTS.has(segment.toLowerCase()) ||
            RESERVED_DIRECTORY_SEGMENTS.has(trimmedSegment.toLowerCase())
        ) {
            throw new Error('The configured directory path cannot target a reserved repository or editor metadata folder.');
        }
        if (segment !== '..' && WINDOWS_RESERVED_DEVICE_NAME.test(trimmedSegment.split('.')[0])) {
            throw new Error('The configured directory path contains a reserved device name.');
        }
    }

    return {
        raw: template,
        workspaceRelative,
        usesDocumentName,
        segments,
        leadingFolder: firstLiteral,
    };
}

function computeCleanupBoundarySegments(parsed: ParsedDirectoryTemplate): {
    leadingParents: string[];
    cleanupTail: string[];
} | undefined {
    let leadingCount = 0;
    while (leadingCount < parsed.segments.length && parsed.segments[leadingCount] === '..') {
        leadingCount++;
    }
    const tail = parsed.segments.slice(leadingCount);
    if (tail.length === 0) {
        return undefined;
    }
    const cleanupTail = parsed.workspaceRelative && parsed.usesDocumentName && tail.length >= 2
        ? tail.slice(0, -1)
        : [tail[0]];
    return {
        leadingParents: parsed.segments.slice(0, leadingCount),
        cleanupTail,
    };
}

export interface ResolvedAssetUri {
    directory: Uri;
    boundary: Uri;
    /** Top-level created folder under the anchor (for empty-directory cleanup), or undefined if saving directly to anchor. */
    cleanupBoundary?: Uri;
    usesDocumentName: boolean;
}

export function resolveAssetDirectoryUri(
    documentUri: Uri,
    settingValue: unknown,
    defaultTemplate: string,
    workspaceRoot?: Uri
): ResolvedAssetUri {
    const documentDir = documentUri.with({ path: path.posix.dirname(documentUri.path), query: '', fragment: '' });
    const documentName = sanitizeDocumentFolderName(documentUri.path);
    const parsed = parseDirectoryTemplate(settingValue, defaultTemplate, documentName);

    const anchor = parsed.workspaceRelative ? (workspaceRoot ?? documentDir) : documentDir;
    const hasParentTraversal = parsed.segments.includes('..');
    const boundary = (parsed.workspaceRelative || hasParentTraversal)
        ? (workspaceRoot ?? documentDir)
        : documentDir;

    const joinedPath = parsed.segments.length
        ? path.posix.normalize(path.posix.join(anchor.path, ...parsed.segments))
        : anchor.path;
    const directory = anchor.with({ path: joinedPath, query: '', fragment: '' });

    if (!isUriLexicallyWithinDirectory(directory, boundary)) {
        throw new Error('The configured directory path is outside the allowed boundary.');
    }

    const cleanupParts = computeCleanupBoundarySegments(parsed);
    let cleanupBoundary: typeof boundary | undefined;
    if (cleanupParts) {
        const candidate = anchor.with({
            path: path.posix.normalize(path.posix.join(anchor.path, ...cleanupParts.leadingParents, ...cleanupParts.cleanupTail)),
            query: '',
            fragment: '',
        });
        const candidateRel = relativeUriPathWithinDirectory(candidate, boundary);
        const directoryRel = relativeUriPathWithinDirectory(directory, boundary);
        if (candidateRel) {
            cleanupBoundary = candidate;
        } else if (directoryRel) {
            const firstSeg = directoryRel.split('/').find(seg => seg !== '' && seg !== '.' && seg !== '..');
            if (firstSeg) {
                cleanupBoundary = boundary.with({
                    path: path.posix.normalize(path.posix.join(boundary.path, firstSeg)),
                    query: '',
                    fragment: '',
                });
            }
        }
    }

    return {
        directory,
        boundary,
        cleanupBoundary,
        usesDocumentName: parsed.usesDocumentName,
    };
}

export interface ResolvedAssetNative {
    directory: string;
    boundary: string;
    cleanupBoundary?: string;
    usesDocumentName: boolean;
    workspaceRelative: boolean;
    leadingFolder?: string;
}

export function resolveAssetDirectoryNative(
    documentFsPath: string,
    settingValue: unknown,
    defaultTemplate: string,
    workspaceFsPath?: string
): ResolvedAssetNative {
    const documentDir = path.dirname(documentFsPath);
    const documentName = sanitizeDocumentFolderName(documentFsPath);
    const parsed = parseDirectoryTemplate(settingValue, defaultTemplate, documentName);

    const anchor = parsed.workspaceRelative ? (workspaceFsPath ?? documentDir) : documentDir;
    const hasParentTraversal = parsed.segments.includes('..');
    const boundary = (parsed.workspaceRelative || hasParentTraversal)
        ? (workspaceFsPath ?? documentDir)
        : documentDir;

    const directory = parsed.segments.length
        ? path.resolve(anchor, ...parsed.segments)
        : path.resolve(anchor);

    if (!isNativePathWithinDirectory(directory, boundary)) {
        throw new Error('The configured directory path is outside the allowed boundary.');
    }

    const cleanupParts = computeCleanupBoundarySegments(parsed);
    let cleanupBoundary: string | undefined;
    if (cleanupParts) {
        const candidate = path.resolve(anchor, ...cleanupParts.leadingParents, ...cleanupParts.cleanupTail);
        const normBoundary = path.resolve(boundary);
        if (isNativePathWithinDirectory(candidate, normBoundary) && path.relative(normBoundary, candidate) !== '') {
            cleanupBoundary = candidate;
        } else {
            const relFromBoundary = path.relative(normBoundary, directory);
            const firstSeg = relFromBoundary.split(/[\\/]+/).find(seg => seg !== '' && seg !== '.' && seg !== '..');
            if (firstSeg) {
                cleanupBoundary = path.resolve(normBoundary, firstSeg);
            }
        }
    }

    return {
        directory,
        boundary,
        cleanupBoundary,
        usesDocumentName: parsed.usesDocumentName,
        workspaceRelative: parsed.workspaceRelative,
        leadingFolder: parsed.leadingFolder,
    };
}

/**
 * Derive directory hints for scanning workspace transcripts based on the configured template.
 */
export function describeTranscriptScanHints(
    settingValue: unknown,
    workspaceFsPath?: string
): { folderNames: string[]; fixedDirs: string[]; scanAllDirs: boolean } {
    const folderNames = new Set<string>(['transcripts']);
    const fixedDirs: string[] = [];
    let scanAllDirs = false;

    try {
        const parsed = parseDirectoryTemplate(settingValue, DEFAULT_TRANSCRIPTS_DIRECTORY, '__doc__');
        if (parsed.workspaceRelative && workspaceFsPath) {
            const fixedParts: string[] = [];
            for (const segment of parsed.segments) {
                if (segment.includes('__doc__')) {
                    break;
                }
                fixedParts.push(segment);
            }
            const fixedTarget = fixedParts.length
                ? path.resolve(workspaceFsPath, ...fixedParts)
                : path.resolve(workspaceFsPath);
            if (isNativePathWithinDirectory(fixedTarget, workspaceFsPath)) {
                fixedDirs.push(fixedTarget);
            }
        } else if (parsed.leadingFolder) {
            folderNames.add(parsed.leadingFolder);
        } else {
            // Templates like "." or "${documentName}" or "../..." can place transcripts outside a fixed folder name.
            scanAllDirs = true;
        }
    } catch {
        // Fall back to default "transcripts" folder scanning when the setting is invalid.
    }

    return { folderNames: [...folderNames], fixedDirs, scanAllDirs };
}

export interface WorkspaceImageScanHints {
    /** Relative folder names to locate anywhere under the workspace (e.g. ["images"]). */
    folderNames: string[];
    /** POSIX relative segment paths anchored at the workspace root (e.g. [["assets", "images"]]). */
    fixedRelativeSegments: string[][];
    /** True when the configured template has no fixed folder anchor and can save anywhere. */
    scanAllDirs: boolean;
}

/**
 * Derive directory hints for scanning workspace images based on `manulDown.images.directory`.
 */
export function describeImageScanHints(settingValue: unknown): WorkspaceImageScanHints {
    try {
        const parsed = parseDirectoryTemplate(settingValue, DEFAULT_IMAGES_DIRECTORY, '__doc__');
        if (parsed.workspaceRelative) {
            const fixedParts: string[] = [];
            for (const segment of parsed.segments) {
                if (segment.includes('__doc__')) {
                    break;
                }
                fixedParts.push(segment);
            }
            if (fixedParts.length > 0) {
                return { folderNames: [], fixedRelativeSegments: [fixedParts], scanAllDirs: false };
            }
            return { folderNames: [], fixedRelativeSegments: [], scanAllDirs: true };
        }
        if (parsed.leadingFolder) {
            return { folderNames: [parsed.leadingFolder], fixedRelativeSegments: [], scanAllDirs: false };
        }
        return { folderNames: [], fixedRelativeSegments: [], scanAllDirs: true };
    } catch {
        return { folderNames: ['images'], fixedRelativeSegments: [], scanAllDirs: false };
    }
}
