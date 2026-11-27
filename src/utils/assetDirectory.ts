import * as path from 'path';
import type { Uri } from 'vscode';
import { isNativePathWithinDirectory, isUriLexicallyWithinDirectory } from './workspaceLinks';

export const DEFAULT_IMAGES_DIRECTORY = 'images/${documentName}';
export const DEFAULT_TRANSCRIPTS_DIRECTORY = 'transcripts/${documentName}';

const UNSAFE_SETTING_PATTERN = /[\u0000-\u001f\u007f]/;
const SCHEME_OR_DRIVE_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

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
    const cleaned = parsed.replace(/[\\/]/g, '').trim();
    if (!cleaned || cleaned === '.' || cleaned === '..' || UNSAFE_SETTING_PATTERN.test(cleaned)) {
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
    const rawParts = body.split('/').filter(part => part.length > 0 && part !== '.');
    const firstLiteral = rawParts[0] && !rawParts[0].includes('${') && rawParts[0] !== '..'
        ? rawParts[0]
        : undefined;

    const expanded = body.replace(/\$\{documentName\}/g, documentName);
    const segments: string[] = [];
    for (const part of expanded.split('/')) {
        if (!part || part === '.') {
            continue;
        }
        if (part === '..') {
            if (segments.length > 0 && segments[segments.length - 1] !== '..') {
                segments.pop();
            } else if (workspaceRelative) {
                throw new Error('The configured directory path cannot escape the workspace folder.');
            } else {
                segments.push('..');
            }
            continue;
        }
        if (SCHEME_OR_DRIVE_PATTERN.test(part)) {
            throw new Error('The configured directory path contains an invalid segment.');
        }
        segments.push(part);
    }

    return {
        raw: template,
        workspaceRelative,
        usesDocumentName,
        segments,
        leadingFolder: firstLiteral,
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

    const relativeFromBoundary = path.posix.relative(boundary.path, directory.path);
    const firstRelativeSegment = relativeFromBoundary.split('/').filter(Boolean)[0];
    const cleanupBoundary = firstRelativeSegment
        ? boundary.with({ path: path.posix.join(boundary.path, firstRelativeSegment), query: '', fragment: '' })
        : undefined;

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

    const relativeFromBoundary = path.relative(boundary, directory);
    const firstRelativeSegment = relativeFromBoundary.split(path.sep).filter(Boolean)[0];
    const cleanupBoundary = firstRelativeSegment
        ? path.join(boundary, firstRelativeSegment)
        : undefined;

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
