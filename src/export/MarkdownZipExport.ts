import * as path from 'path';
import type * as vscode from 'vscode';
import { createZipArchive, type ZipEntry } from './ZipArchive';
import { decodeImageDataUrl, imageExtension } from '../utils/importedImages';
import { sanitizeSvgBytes } from '../utils/svgSanitizer';
import { sanitizeNotificationText } from '../utils/notificationText';
import { collectMarkdownImagePaths, rewriteMarkdownImagePaths } from '../utils/markdownImagePaths';
import { encodeMarkdownRelativePath } from '../utils/workspaceLinks';
import { exportDocumentFile } from './ExportFile';

const maxExportImageBytes = 20 * 1024 * 1024;
const maxTotalZipImageBytes = 200 * 1024 * 1024;
const maxTotalZipImages = 500;
const maxZipImageLookups = 1000;
const maxZipWarnings = 20;
const maxStemLength = 120;

const precompressedImageMimes = new Set([
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'image/avif',
    'image/heic',
    'image/heif',
]);

const compatibleExtensions = new Map<string, string[]>([
    ['image/png', ['.png']],
    ['image/jpeg', ['.jpg', '.jpeg']],
    ['image/gif', ['.gif']],
    ['image/bmp', ['.bmp']],
    ['image/webp', ['.webp']],
    ['image/svg+xml', ['.svg']],
    ['image/avif', ['.avif']],
    ['image/x-icon', ['.ico']],
    ['image/heic', ['.heic']],
    ['image/heif', ['.heif']],
    ['image/tiff', ['.tif', '.tiff']],
]);

const replaceableExtensions = new Set([
    ...Array.from(compatibleExtensions.values()).flat(),
    '.php', '.aspx', '.ashx', '.cgi', '.bin', '.tmp',
]);

const unsafeFilenameChars = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"/\\|?*]+/g;
const windowsReservedName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

interface ParsedImageReference {
    raw: string;
    isRemote: boolean;
    dedupeKey: string;
    preservedSuffix: string;
    candidateName: string;
}

interface BundledImage {
    entryPath: string;
    bytes: Uint8Array;
    mimeType: string;
}

function safeDecodeURIComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function sanitizeFilenameBase(value: string): string {
    return value
        .replace(unsafeFilenameChars, '_')
        .replace(/^[\s.]+|[\s.]+$/g, '');
}

function sanitizeMarkdownEntryName(sourceUri: vscode.Uri): string {
    const rawBase = path.posix.basename((sourceUri.path || '').replace(/\\/g, '/'));
    const sanitized = sanitizeFilenameBase(rawBase);
    if (!sanitized || sanitized === '.' || sanitized === '..') {
        return 'document.md';
    }
    const parsed = path.posix.parse(sanitized);
    let stem = parsed.name.replace(/[\s.]+$/g, '');
    const stemBase = stem.split('.')[0];
    if (!stem || windowsReservedName.test(stemBase)) {
        stem = 'document';
    }
    const ext = parsed.ext || '.md';
    return `${stem.slice(0, maxStemLength)}${ext}`;
}

function parseImageReference(rawPath: string): ParsedImageReference | null {
    const raw = String(rawPath || '').trim();
    if (!raw || /^data:/i.test(raw)) {
        return null;
    }

    const isRemote = /^https?:\/\//i.test(raw);
    if (isRemote) {
        const hashIndex = raw.indexOf('#');
        const withoutHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
        const preservedSuffix = hashIndex >= 0 ? raw.slice(hashIndex) : '';
        let candidateName = '';
        try {
            const parsedUrl = new URL(withoutHash);
            candidateName = path.posix.basename(safeDecodeURIComponent(parsedUrl.pathname));
        } catch {
            candidateName = '';
        }
        return {
            raw,
            isRemote: true,
            dedupeKey: `remote:${withoutHash}`,
            preservedSuffix,
            candidateName,
        };
    }

    const suffixIndex = raw.search(/[?#]/);
    const pathPart = suffixIndex >= 0 ? raw.slice(0, suffixIndex) : raw;
    const preservedSuffix = suffixIndex >= 0 ? raw.slice(suffixIndex) : '';
    const decoded = safeDecodeURIComponent(pathPart).replace(/\\/g, '/');
    const normalized = path.posix.normalize(decoded);
    const candidateName = path.posix.basename(normalized);
    return {
        raw,
        isRemote: false,
        dedupeKey: `local:${normalized}`,
        preservedSuffix,
        candidateName,
    };
}

function allocateImageEntryPath(
    candidateName: string,
    mimeType: string,
    usedEntryKeys: Set<string>,
): string {
    const sanitized = sanitizeFilenameBase(candidateName);
    const defaultExt = `.${imageExtension(mimeType)}`;
    const allowedExts = compatibleExtensions.get(mimeType) ?? [defaultExt];

    let stem = '';
    let ext = defaultExt;
    if (sanitized && sanitized !== '.' && sanitized !== '..') {
        const parsed = path.posix.parse(sanitized);
        const lowerExt = parsed.ext.toLowerCase();
        if (lowerExt && allowedExts.includes(lowerExt)) {
            stem = parsed.name;
            ext = parsed.ext;
        } else if (lowerExt && replaceableExtensions.has(lowerExt)) {
            stem = parsed.name;
            ext = defaultExt;
        } else {
            stem = sanitized;
            ext = defaultExt;
        }
    }

    stem = stem.replace(/^[\s.]+|[\s.]+$/g, '').slice(0, maxStemLength).replace(/[\s.]+$/g, '');
    if (!stem) {
        stem = 'image';
    } else if (windowsReservedName.test(stem.split('.')[0])) {
        stem = `_${stem}`;
    }

    for (let sequence = 1; ; sequence++) {
        const fileName = sequence === 1 ? `${stem}${ext}` : `${stem}-${sequence}${ext}`;
        const entryPath = `images/${fileName}`;
        const key = entryPath.toLowerCase();
        if (!usedEntryKeys.has(key)) {
            usedEntryKeys.add(key);
            return entryPath;
        }
    }
}

export async function buildMarkdownZip(
    source: string,
    sourceUri: vscode.Uri,
    resolveImage: (source: string) => Promise<string | null>,
): Promise<{ bytes: Buffer; warnings: string[] }> {
    const markdownEntryName = sanitizeMarkdownEntryName(sourceUri);
    const usedEntryKeys = new Set<string>([markdownEntryName.toLowerCase()]);
    const warningSet = new Set<string>();
    let suppressedWarnings = 0;
    const addWarning = (message: string): void => {
        if (warningSet.has(message)) {
            return;
        }
        if (warningSet.size < maxZipWarnings) {
            warningSet.add(message);
        } else {
            suppressedWarnings++;
        }
    };
    const bundledImages = new Map<string, BundledImage | null>();
    let totalImageBytes = 0;
    let bundledImageCount = 0;

    for (const reference of collectMarkdownImagePaths(source)) {
        const parsed = parseImageReference(reference.path);
        if (!parsed || bundledImages.has(parsed.dedupeKey)) {
            continue;
        }

        if (bundledImageCount >= maxTotalZipImages || bundledImages.size >= maxZipImageLookups) {
            bundledImages.set(parsed.dedupeKey, null);
            addWarning('Some images were skipped because the ZIP image limit was exceeded.');
            continue;
        }

        let resolved: string | null = null;
        try {
            resolved = await resolveImage(parsed.raw);
        } catch {
            // Reported as unavailable below; keep the original Markdown link intact.
        }

        if (!resolved || !/^data:image\/[a-z0-9.+-]+[;,]/i.test(resolved)) {
            bundledImages.set(parsed.dedupeKey, null);
            addWarning(`Image unavailable or blocked: ${sanitizeNotificationText(parsed.raw, 160)}`);
            continue;
        }

        const decoded = decodeImageDataUrl(resolved, '', maxExportImageBytes);
        if ('error' in decoded) {
            bundledImages.set(parsed.dedupeKey, null);
            addWarning(`Image unavailable or blocked: ${sanitizeNotificationText(parsed.raw, 160)}`);
            continue;
        }

        let imageBytes: Uint8Array = new Uint8Array(
            decoded.bytes.buffer,
            decoded.bytes.byteOffset,
            decoded.bytes.byteLength
        );
        if (decoded.mimeType === 'image/svg+xml') {
            const sanitized = sanitizeSvgBytes(imageBytes);
            if (!sanitized) {
                bundledImages.set(parsed.dedupeKey, null);
                addWarning(`Image unavailable or blocked: ${sanitizeNotificationText(parsed.raw, 160)}`);
                continue;
            }
            imageBytes = sanitized;
        }

        if (totalImageBytes + imageBytes.byteLength > maxTotalZipImageBytes) {
            bundledImages.set(parsed.dedupeKey, null);
            addWarning(`Image skipped because the ZIP image size limit was exceeded: ${sanitizeNotificationText(parsed.raw, 160)}`);
            continue;
        }

        totalImageBytes += imageBytes.byteLength;
        bundledImageCount++;
        const entryPath = allocateImageEntryPath(parsed.candidateName, decoded.mimeType, usedEntryKeys);
        bundledImages.set(parsed.dedupeKey, {
            entryPath,
            bytes: imageBytes,
            mimeType: decoded.mimeType,
        });
    }

    const rewrittenMarkdown = rewriteMarkdownImagePaths(source, (refPath) => {
        const parsed = parseImageReference(refPath);
        if (!parsed) {
            return undefined;
        }
        const bundled = bundledImages.get(parsed.dedupeKey);
        if (!bundled) {
            return undefined;
        }
        const encoded = encodeMarkdownRelativePath(bundled.entryPath).replace(/^\.\//, '');
        return `${encoded}${parsed.preservedSuffix}`;
    });

    const entries: ZipEntry[] = [
        {
            name: markdownEntryName,
            data: Buffer.from(rewrittenMarkdown, 'utf8'),
            level: 6,
        },
    ];
    for (const bundled of bundledImages.values()) {
        if (!bundled) {
            continue;
        }
        const level = precompressedImageMimes.has(bundled.mimeType) ? 0 : 6;
        entries.push({
            name: bundled.entryPath,
            data: bundled.bytes,
            level,
        });
    }

    const bytes = await createZipArchive(entries);
    const warnings = [...warningSet];
    if (suppressedWarnings > 0) {
        warnings.push(`And ${suppressedWarnings} more image warnings.`);
    }
    return {
        bytes,
        warnings,
    };
}

export async function exportMarkdownZip(
    sourceUri: vscode.Uri,
    capture: () => Promise<{ source: string }>,
    resolveImage: (source: string) => Promise<string | null>,
): Promise<void> {
    await exportDocumentFile(sourceUri, 'Markdown ZIP', ['zip'], async () => {
        const { source } = await capture();
        return buildMarkdownZip(source, sourceUri, resolveImage);
    });
}
