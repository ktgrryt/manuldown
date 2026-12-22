import * as vscode from 'vscode';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';
import * as path from 'path';
import * as fs from 'fs/promises';
import { sanitizeNotificationText } from '../utils/notificationText';
import { decodeImageDataUrl, imageExtension, imageMatchesMimeType, normalizeImageMimeType } from '../utils/importedImages';
import { sanitizeSvgBytes } from '../utils/svgSanitizer';
import {
    assertSafeRemoteImageHost,
    createPinnedRemoteImageLookup,
    defaultResolveRemoteHostAddresses,
    validateRemoteImageUrl,
} from '../utils/remoteImageSecurity';
import {
    encodeMarkdownRelativePath,
    isNativePathSymlinkToNetworkShare,
    isUnsafeFileUri,
    isUriLexicallyWithinDirectory,
    isUriSecurelyWithinDirectory,
    normalizeExternalLinkHref,
    relativeUriPath,
    relativeUriPathWithinDirectory,
} from '../utils/workspaceLinks';
import { DEFAULT_IMAGES_DIRECTORY, resolveAssetDirectoryUri } from '../utils/assetDirectory';

export class ImageImportError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ImageImportError';
    }
}

export interface RemoteImageResponse {
    ok: boolean;
    status: number;
    statusText: string;
    headers: { get(name: string): string | null };
    body: AsyncIterable<Uint8Array>;
    cancel: () => Promise<void>;
}

export interface SaveImageBytesOptions {
    insert?: boolean;
    showNotification?: boolean;
    altText?: string;
    requestId?: string;
}

export interface MarkdownImageServiceHooks {
    vscodeApi?: typeof vscode;
    getBooleanSetting: (key: string, defaultValue: boolean) => boolean;
    fetchRemoteImage?: (
        sourceUri: vscode.Uri | string,
        httpsOnly?: boolean
    ) => Promise<{ bytes: Uint8Array; mimeType: string | null }>;
    resolveRemoteHostAddresses?: (hostname: string) => Promise<string[]>;
    sendRemoteImageRequest?: (
        url: URL,
        resolvedAddresses: readonly string[],
        signal: AbortSignal
    ) => Promise<RemoteImageResponse>;
    reserveImageSaveTarget?: (
        directory: vscode.Uri,
        documentFileName: string,
        extension: string,
        documentDirectory: vscode.Uri
    ) => Promise<{ filename: string; imageUri: vscode.Uri; reservationKey: string; file?: fs.FileHandle }>;
    saveImageBytes?: (
        bytes: Uint8Array,
        mimeType: string,
        document: vscode.TextDocument,
        webview: vscode.Webview,
        options?: SaveImageBytesOptions
    ) => Promise<void>;
}

export class MarkdownImageService {
    public static maxImportedImageBytes = 20 * 1024 * 1024;
    private static readonly maxLocalImageCacheEntries = 64;
    private static readonly maxLocalImageCacheBytes = 32 * 1024 * 1024;
    private static readonly maxConcurrentLocalImageReads = 4;
    private static readonly maxInFlightLocalImageBytes = 32 * 1024 * 1024;
    private static readonly maxConcurrentRemoteImageFetches = 4;
    private static readonly maxRemoteImageCacheEntries = 32;
    private static readonly maxRemoteImageCacheBytes = 16 * 1024 * 1024;
    private static readonly remoteImageCacheTtlMs = 5 * 60 * 1000;
    private static readonly imageInsertionRequestIdPattern = /^image-insert-\d{1,16}-\d{1,10}$/;
    private static readonly remoteImageTimeoutMs = 15_000;

    private localImageCache = new Map<string, { mtime: number; size: number; dataUrl: string; approxBytes: number }>();
    private localImageCacheBytes = 0;
    private inFlightLocalImages = new Map<string, Promise<string | null>>();
    private activeLocalImageReads = 0;
    private activeLocalImageBytes = 0;
    private localImageReadWaiters: Array<{ bytes: number; grant: () => void }> = [];
    private remoteImageCache = new Map<string, { expiresAt: number; dataUrl: string; approxBytes: number }>();
    private remoteImageCacheBytes = 0;
    private inFlightRemoteImages = new Map<string, Promise<string | null>>();
    private activeRemoteImageFetches = 0;
    private remoteImageFetchWaiters: Array<() => void> = [];
    public pendingImageSavePaths = new Set<string>();
    public imagePickerOpen = false;

    private readonly vscodeApi: typeof vscode;

    constructor(private readonly hooks: MarkdownImageServiceHooks) {
        this.vscodeApi = hooks.vscodeApi ?? vscode;
    }

    private invokeFetchRemoteImage(
        sourceUri: vscode.Uri | string,
        httpsOnly = true
    ): Promise<{ bytes: Uint8Array; mimeType: string | null }> {
        return this.hooks.fetchRemoteImage
            ? this.hooks.fetchRemoteImage(sourceUri, httpsOnly)
            : this.fetchRemoteImage(sourceUri, httpsOnly);
    }

    private invokeResolveRemoteHostAddresses(hostname: string): Promise<string[]> {
        return this.hooks.resolveRemoteHostAddresses
            ? this.hooks.resolveRemoteHostAddresses(hostname)
            : this.resolveRemoteHostAddresses(hostname);
    }

    private invokeSendRemoteImageRequest(
        url: URL,
        resolvedAddresses: readonly string[],
        signal: AbortSignal
    ): Promise<RemoteImageResponse> {
        return this.hooks.sendRemoteImageRequest
            ? this.hooks.sendRemoteImageRequest(url, resolvedAddresses, signal)
            : this.sendRemoteImageRequest(url, resolvedAddresses, signal);
    }

    private invokeReserveImageSaveTarget(
        directory: vscode.Uri,
        documentFileName: string,
        extension: string,
        documentDirectory: vscode.Uri
    ): Promise<{ filename: string; imageUri: vscode.Uri; reservationKey: string; file?: fs.FileHandle }> {
        return this.hooks.reserveImageSaveTarget
            ? this.hooks.reserveImageSaveTarget(directory, documentFileName, extension, documentDirectory)
            : this.reserveImageSaveTarget(directory, documentFileName, extension, documentDirectory);
    }

    private invokeSaveImageBytes(
        bytes: Uint8Array,
        mimeType: string,
        document: vscode.TextDocument,
        webview: vscode.Webview,
        options: SaveImageBytesOptions = {}
    ): Promise<void> {
        return this.hooks.saveImageBytes
            ? this.hooks.saveImageBytes(bytes, mimeType, document, webview, options)
            : this.saveImageBytes(bytes, mimeType, document, webview, options);
    }

    public async buildCleanupThumbnailDataUrl(
        uri: vscode.Uri,
        remainingBudget: { bytes: number }
    ): Promise<string | undefined> {
        const maxPerFileBytes = 2 * 1024 * 1024;
        if (!/\.(?:png|jpe?g|gif|bmp|webp|svg|avif|ico)$/i.test(uri.path)) {
            return undefined;
        }
        try {
            const stat = await this.vscodeApi.workspace.fs.stat(uri);
            if ((stat.type & this.vscodeApi.FileType.File) === 0 || (stat.type & this.vscodeApi.FileType.SymbolicLink) !== 0) {
                return undefined;
            }
            if (stat.size <= 0 || stat.size > maxPerFileBytes || stat.size > remainingBudget.bytes) {
                return undefined;
            }
            const bytes = await this.vscodeApi.workspace.fs.readFile(uri);
            if (bytes.byteLength <= 0 || bytes.byteLength > maxPerFileBytes || bytes.byteLength > remainingBudget.bytes) {
                return undefined;
            }
            const mime = this.getImageMimeTypeFromPath(uri.path, true);
            const normalizedMime = normalizeImageMimeType(mime);
            if (!normalizedMime || !imageMatchesMimeType(bytes, normalizedMime)) {
                return undefined;
            }
            let payloadBytes: Uint8Array = bytes;
            if (normalizedMime === 'image/svg+xml') {
                const sanitized = sanitizeSvgBytes(bytes);
                if (!sanitized) {
                    return undefined;
                }
                payloadBytes = sanitized;
            }
            remainingBudget.bytes -= payloadBytes.byteLength;
            return `data:${normalizedMime};base64,${Buffer.from(payloadBytes).toString('base64')}`;
        } catch {
            return undefined;
        }
    }

    public getImageTooLargeMessage(): string {
        const maxMiB = MarkdownImageService.maxImportedImageBytes / (1024 * 1024);
        return `Image is too large. Maximum size is ${maxMiB} MiB.`;
    }

    private assertImportedImageSize(byteLength: number): void {
        if (!Number.isSafeInteger(byteLength) || byteLength <= 0) {
            throw new ImageImportError('The image is empty or invalid.');
        }
        if (byteLength > MarkdownImageService.maxImportedImageBytes) {
            throw new ImageImportError(this.getImageTooLargeMessage());
        }
    }

    private normalizeImportedImageMimeType(mimeType: string): string {
        const normalized = normalizeImageMimeType(mimeType);
        if (!normalized) {
            throw new ImageImportError('The selected image format is not supported.');
        }
        return normalized;
    }

    private getImportedImageExtension(mimeType: string): string {
        return imageExtension(mimeType);
    }

    public async assertImageSaveDirectory(directory: vscode.Uri, documentDirectory: vscode.Uri): Promise<void> {
        const relativePath = relativeUriPathWithinDirectory(directory, documentDirectory);
        if (relativePath === null) {
            throw new ImageImportError('The image save directory is invalid.');
        }

        // Inspect each child without following links. The document directory
        // itself is the user-selected boundary and may have a canonical alias.
        let component = documentDirectory;
        for (const segment of relativePath.split('/').filter(Boolean)) {
            component = this.vscodeApi.Uri.joinPath(component, segment);
            if (component.scheme === 'file') {
                const stat = await fs.lstat(component.fsPath);
                if (stat.isSymbolicLink() || !stat.isDirectory()) {
                    throw new ImageImportError('The image save directory must be a directory, not a symbolic link.');
                }
            } else {
                const stat = await this.vscodeApi.workspace.fs.stat(component);
                if (stat.type !== this.vscodeApi.FileType.Directory) {
                    throw new ImageImportError('The image save directory must be a directory, not a symbolic link.');
                }
            }
        }
        if (!await isUriSecurelyWithinDirectory(directory, documentDirectory, (uri) => this.vscodeApi.workspace.fs.stat(uri))) {
            throw new ImageImportError('The image save directory is outside the Markdown document directory.');
        }
    }

    private async ensureImageSaveDirectoryPath(directory: vscode.Uri, boundary: vscode.Uri): Promise<void> {
        const relativePath = relativeUriPathWithinDirectory(directory, boundary);
        if (relativePath === null) {
            throw new ImageImportError('The image save directory is invalid.');
        }
        await this.assertImageSaveDirectory(boundary, boundary);
        let current = boundary;
        for (const segment of relativePath.split('/').filter(Boolean)) {
            current = this.vscodeApi.Uri.joinPath(current, segment);
            await this.ensureImageSaveDirectory(current, boundary);
        }
    }

    private async ensureImageSaveDirectory(directory: vscode.Uri, documentDirectory: vscode.Uri): Promise<void> {
        const relativePath = relativeUriPathWithinDirectory(directory, documentDirectory);
        if (!relativePath) {
            throw new ImageImportError('The image save directory is invalid.');
        }
        await this.assertImageSaveDirectory(directory.with({ path: path.posix.dirname(directory.path) }), documentDirectory);

        if (directory.scheme === 'file') {
            // mkdir without recursive creation cannot follow a dangling child
            // symlink. lstat also rejects links that point inside the document.
            try {
                await fs.mkdir(directory.fsPath);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
                    throw error;
                }
            }
        } else {
            try {
                await this.vscodeApi.workspace.fs.stat(directory);
            } catch (error) {
                if ((error as vscode.FileSystemError).code !== 'FileNotFound') {
                    throw error;
                }
                const parentDir = directory.with({ path: path.posix.dirname(directory.path) });
                const targetNameLower = path.posix.basename(directory.path).toLowerCase();
                if (typeof this.vscodeApi.workspace.fs.readDirectory === 'function') {
                    const parentEntries = await this.vscodeApi.workspace.fs.readDirectory(parentDir);
                    if (parentEntries.some(([name]) => name.toLowerCase() === targetNameLower)) {
                        throw new ImageImportError('The image save directory cannot be a symbolic link or conflicting entry.');
                    }
                }
                await this.vscodeApi.workspace.fs.createDirectory(directory);
            }
        }

        await this.assertImageSaveDirectory(directory, documentDirectory);
    }

    public async reserveImageSaveTarget(
        directory: vscode.Uri,
        documentFileName: string,
        extension: string,
        documentDirectory: vscode.Uri
    ): Promise<{ filename: string; imageUri: vscode.Uri; reservationKey: string; file?: fs.FileHandle }> {
        let sequence = 1;

        while (true) {
            const filename = sequence === 1
                ? `${documentFileName}.${extension}`
                : `${documentFileName}-${sequence}.${extension}`;
            sequence++;

            const imageUri = this.vscodeApi.Uri.joinPath(directory, filename);
            const reservationKey = imageUri.toString().toLowerCase();
            if (this.pendingImageSavePaths.has(reservationKey)) {
                continue;
            }
            await this.assertImageSaveDirectory(directory, documentDirectory);

            if (imageUri.scheme === 'file') {
                // Exclusive creation refuses existing files and symlinks,
                // including dangling ones, and reserves across editor instances.
                let file: fs.FileHandle;
                try {
                    file = await fs.open(imageUri.fsPath, 'wx');
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                        continue;
                    }
                    throw error;
                }
                this.pendingImageSavePaths.add(reservationKey);
                return { filename, imageUri, reservationKey, file };
            }

            // Provider stat may report a dangling link as missing. A directory
            // entry with this name (case-insensitively) is occupied regardless of its target.
            const entries = await this.vscodeApi.workspace.fs.readDirectory(directory);
            const filenameLower = filename.toLowerCase();
            if (entries.some(([name]) => name.toLowerCase() === filenameLower)) {
                continue;
            }

            let exists = false;
            try {
                await this.vscodeApi.workspace.fs.stat(imageUri);
                exists = true;
            } catch (error) {
                if ((error as vscode.FileSystemError).code !== 'FileNotFound') {
                    throw error;
                }
            }
            if (exists || this.pendingImageSavePaths.has(reservationKey)) {
                continue;
            }

            // Rechecking after the awaited stat closes the race between two image
            // imports that inspected the same missing filename concurrently.
            this.pendingImageSavePaths.add(reservationKey);
            return { filename, imageUri, reservationKey };
        }
    }

    public async saveImageBytes(
        bytes: Uint8Array,
        mimeType: string,
        document: vscode.TextDocument,
        webview: vscode.Webview,
        options: {
            insert?: boolean;
            showNotification?: boolean;
            altText?: string;
            requestId?: string;
        } = {}
    ): Promise<void> {
        this.assertImportedImageSize(bytes.byteLength);
        const normalizedMimeType = this.normalizeImportedImageMimeType(mimeType);
        if (!imageMatchesMimeType(bytes, normalizedMimeType)) {
            throw new ImageImportError('The image data does not match its declared format.');
        }
        let payloadBytes: Uint8Array = bytes;
        if (normalizedMimeType === 'image/svg+xml') {
            const sanitized = sanitizeSvgBytes(bytes);
            if (!sanitized) {
                throw new ImageImportError('The SVG image contains unsupported or unsafe markup.');
            }
            payloadBytes = sanitized;
            this.assertImportedImageSize(payloadBytes.byteLength);
        }
        const extension = this.getImportedImageExtension(normalizedMimeType);
        const documentFileName = this.getDocumentFileName(document);

        const documentDir = this.getDocumentDirectoryUri(document);
        const workspaceRoot = this.vscodeApi.workspace.getWorkspaceFolder(document.uri)?.uri;
        if (this.vscodeApi.workspace.isTrusted === false) {
            throw new ImageImportError('Saving images is disabled in an untrusted workspace.');
        }
        const directorySetting = this.vscodeApi.workspace.getConfiguration('manulDown', document.uri)
            .get<string>('images.directory', DEFAULT_IMAGES_DIRECTORY);
        let resolvedDir;
        try {
            resolvedDir = resolveAssetDirectoryUri(document.uri, directorySetting, DEFAULT_IMAGES_DIRECTORY, workspaceRoot);
        } catch (error) {
            throw new ImageImportError(error instanceof Error ? error.message : 'The image save directory is invalid.');
        }

        await this.ensureImageSaveDirectoryPath(resolvedDir.directory, resolvedDir.boundary);

        const reservedTarget = await this.invokeReserveImageSaveTarget(
            resolvedDir.directory,
            documentFileName,
            extension,
            resolvedDir.boundary
        );
        const { imageUri, reservationKey, file } = reservedTarget;

        let written = false;
        try {
            if (file) {
                await file.writeFile(payloadBytes);
                written = true;
            } else {
                await this.assertImageSaveDirectory(resolvedDir.directory, resolvedDir.boundary);
                await this.vscodeApi.workspace.fs.writeFile(imageUri, payloadBytes);
                written = true;
            }

            const relativePath = relativeUriPath(documentDir, imageUri);
            const markdownPath = encodeMarkdownRelativePath(relativePath).replace(/^\.\//, '');
            const altText = typeof options.altText === 'string' && options.altText !== ''
                ? options.altText
                : 'image';

            if (options.insert !== false) {
                void webview.postMessage({
                    type: 'insertImage',
                    requestId: options.requestId,
                    markdown: `![${this.escapeMarkdownImageAltText(altText)}](${markdownPath})`,
                    markdownPath,
                    src: `data:${normalizedMimeType};base64,${Buffer.from(payloadBytes).toString('base64')}`,
                    alt: altText
                });
                void webview.postMessage({ type: 'requestSync' });
            } else if (options.showNotification) {
                void this.vscodeApi.window.showInformationMessage(`Image saved: ${sanitizeNotificationText(relativePath)}`);
            }
        } finally {
            this.pendingImageSavePaths.delete(reservationKey);
            await file?.close();
            if (file && !written) {
                await fs.unlink(imageUri.fsPath).catch(() => {});
            }
        }
    }

    public async pickImageForInsertion(
        document: vscode.TextDocument,
        webview: vscode.Webview,
        requestId: string
    ): Promise<void> {
        if (!MarkdownImageService.imageInsertionRequestIdPattern.test(requestId)) {
            return;
        }
        if (this.imagePickerOpen) {
            void webview.postMessage({ type: 'imageInsertFailed', requestId });
            return;
        }

        this.imagePickerOpen = true;
        let inserted = false;
        try {
            if (this.vscodeApi.workspace.isTrusted === false) {
                throw new ImageImportError('Saving images is disabled in an untrusted workspace.');
            }
            const selected = await this.vscodeApi.window.showOpenDialog({
                title: 'Insert Image',
                openLabel: 'Insert Image',
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                defaultUri: this.getDocumentDirectoryUri(document),
                filters: {
                    images: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico', 'heic', 'heif', 'tif', 'tiff']
                }
            });
            const imageUri = selected?.[0];
            if (!imageUri) {
                return;
            }

            const sourceStat = await this.vscodeApi.workspace.fs.stat(imageUri);
            this.assertImportedImageSize(sourceStat.size);
            const bytes = await this.vscodeApi.workspace.fs.readFile(imageUri);
            await this.invokeSaveImageBytes(bytes, this.getImageMimeTypeFromPath(imageUri.path, true), document, webview, {
                requestId,
                altText: path.posix.parse(imageUri.path).name || 'image'
            });
            inserted = true;
        } catch (error) {
            const message = error instanceof ImageImportError ? error.message : 'Failed to insert selected image.';
            void this.vscodeApi.window.showErrorMessage(message);
        } finally {
            this.imagePickerOpen = false;
            if (!inserted) {
                void webview.postMessage({ type: 'imageInsertFailed', requestId });
            }
        }
    }

    public async saveImageFromDataUrl(
        dataUrl: string,
        mimeType: string,
        document: vscode.TextDocument,
        webview: vscode.Webview,
        options: {
            insert?: boolean;
            showNotification?: boolean;
            altText?: string;
            requestId?: string;
        } = {}
    ): Promise<boolean> {
        try {
            const decoded = decodeImageDataUrl(dataUrl, mimeType, MarkdownImageService.maxImportedImageBytes);
            if ('error' in decoded) {
                if (decoded.error === 'too-large') {
                    throw new ImageImportError(this.getImageTooLargeMessage());
                }
                if (decoded.error === 'unsupported') {
                    throw new ImageImportError('The selected image format is not supported.');
                }
                throw new ImageImportError('Invalid image data URL.');
            }

            this.assertImportedImageSize(decoded.bytes.byteLength);
            await this.invokeSaveImageBytes(decoded.bytes, decoded.mimeType, document, webview, options);
            return true;
        } catch (error) {
            console.error('[saveImageFromDataUrl] Error saving image:', error);
            if (options.insert !== false && options.requestId) {
                void webview.postMessage({
                    type: 'imageInsertFailed',
                    requestId: options.requestId
                });
            }
            const message = error instanceof ImageImportError
                ? error.message
                : 'Failed to save image.';
            void this.vscodeApi.window.showErrorMessage(message);
            return false;
        }
    }

    private getStrictImageMimeTypeFromPath(pathLike: string, isFilePath = false): string | null {
        const normalized = isFilePath
            ? (pathLike || '').toLowerCase()
            : (pathLike || '').split('#')[0].split('?')[0].toLowerCase();

        if (normalized.endsWith('.png')) {
            return 'image/png';
        }
        if (normalized.endsWith('.jpg') || normalized.endsWith('.jpeg')) {
            return 'image/jpeg';
        }
        if (normalized.endsWith('.gif')) {
            return 'image/gif';
        }
        if (normalized.endsWith('.bmp')) {
            return 'image/bmp';
        }
        if (normalized.endsWith('.webp')) {
            return 'image/webp';
        }
        if (normalized.endsWith('.svg')) {
            return 'image/svg+xml';
        }
        if (normalized.endsWith('.avif')) {
            return 'image/avif';
        }
        if (normalized.endsWith('.ico')) {
            return 'image/x-icon';
        }
        if (normalized.endsWith('.heic')) {
            return 'image/heic';
        }
        if (normalized.endsWith('.heif')) {
            return 'image/heif';
        }
        if (normalized.endsWith('.tif') || normalized.endsWith('.tiff')) {
            return 'image/tiff';
        }

        return null;
    }

    private getImageMimeTypeFromPath(pathLike: string, isFilePath = false): string {
        return this.getStrictImageMimeTypeFromPath(pathLike, isFilePath) ?? 'image/png';
    }

    private escapeMarkdownImageAltText(altText: string): string {
        return String(altText || '')
            .replace(/\\/g, '\\\\')
            .replace(/\]/g, '\\]');
    }

    private getDocumentFileName(document: vscode.TextDocument): string {
        const parsed = path.posix.parse(document.uri.path);
        const cleaned = (parsed.name || '').replace(/[\s.]+$/, '').trim();
        if (!cleaned || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned.split('.')[0])) {
            return 'document';
        }
        return cleaned;
    }

    private getDocumentDirectoryUri(document: vscode.TextDocument): vscode.Uri {
        return document.uri.with({ path: path.posix.dirname(document.uri.path) });
    }

    public resolveImageSourceUri(sourceText: string, document: vscode.TextDocument): vscode.Uri {
        const normalized = sourceText.trim();

        if (path.win32.isAbsolute(normalized) && !normalized.startsWith('/')) {
            return this.vscodeApi.Uri.file(normalized);
        }

        if (path.posix.isAbsolute(normalized)) {
            if (document.uri.scheme !== 'file') {
                return document.uri.with({ path: path.posix.normalize(normalized) });
            }
            return this.vscodeApi.Uri.file(normalized);
        }

        if (/^[a-z][a-z0-9+.-]*:/i.test(normalized)) {
            return this.vscodeApi.Uri.parse(normalized);
        }

        return this.vscodeApi.Uri.joinPath(this.getDocumentDirectoryUri(document), normalized);
    }

    private getCachedLocalImage(key: string, mtime: number, size: number): string | null {
        const entry = this.localImageCache.get(key);
        if (!entry) {
            return null;
        }
        if (entry.mtime !== mtime || entry.size !== size) {
            this.localImageCache.delete(key);
            this.localImageCacheBytes = Math.max(0, this.localImageCacheBytes - entry.approxBytes);
            return null;
        }
        this.localImageCache.delete(key);
        this.localImageCache.set(key, entry);
        return entry.dataUrl;
    }

    private setCachedLocalImage(key: string, mtime: number, size: number, dataUrl: string): void {
        const approxBytes = dataUrl.length;
        if (approxBytes > MarkdownImageService.maxLocalImageCacheBytes) {
            return;
        }
        const existing = this.localImageCache.get(key);
        if (existing) {
            this.localImageCache.delete(key);
            this.localImageCacheBytes = Math.max(0, this.localImageCacheBytes - existing.approxBytes);
        }
        while (
            this.localImageCache.size >= MarkdownImageService.maxLocalImageCacheEntries ||
            (this.localImageCacheBytes + approxBytes > MarkdownImageService.maxLocalImageCacheBytes && this.localImageCache.size > 0)
        ) {
            const oldest = this.localImageCache.keys().next().value;
            if (oldest === undefined) { break; }
            const removed = this.localImageCache.get(oldest);
            this.localImageCache.delete(oldest);
            if (removed) {
                this.localImageCacheBytes = Math.max(0, this.localImageCacheBytes - removed.approxBytes);
            }
        }
        this.localImageCache.set(key, { mtime, size, dataUrl, approxBytes });
        this.localImageCacheBytes += approxBytes;
    }

    private getCachedRemoteImage(key: string): string | null {
        const entry = this.remoteImageCache.get(key);
        if (!entry) {
            return null;
        }
        if (Date.now() > entry.expiresAt) {
            this.remoteImageCache.delete(key);
            this.remoteImageCacheBytes = Math.max(0, this.remoteImageCacheBytes - entry.approxBytes);
            return null;
        }
        this.remoteImageCache.delete(key);
        this.remoteImageCache.set(key, entry);
        return entry.dataUrl;
    }

    private setCachedRemoteImage(key: string, dataUrl: string): void {
        const approxBytes = dataUrl.length;
        if (approxBytes > MarkdownImageService.maxRemoteImageCacheBytes) {
            return;
        }
        const existing = this.remoteImageCache.get(key);
        if (existing) {
            this.remoteImageCache.delete(key);
            this.remoteImageCacheBytes = Math.max(0, this.remoteImageCacheBytes - existing.approxBytes);
        }
        while (
            this.remoteImageCache.size >= MarkdownImageService.maxRemoteImageCacheEntries ||
            (this.remoteImageCacheBytes + approxBytes > MarkdownImageService.maxRemoteImageCacheBytes && this.remoteImageCache.size > 0)
        ) {
            const oldest = this.remoteImageCache.keys().next().value;
            if (oldest === undefined) { break; }
            const removed = this.remoteImageCache.get(oldest);
            this.remoteImageCache.delete(oldest);
            if (removed) {
                this.remoteImageCacheBytes = Math.max(0, this.remoteImageCacheBytes - removed.approxBytes);
            }
        }
        this.remoteImageCache.set(key, {
            expiresAt: Date.now() + MarkdownImageService.remoteImageCacheTtlMs,
            dataUrl,
            approxBytes,
        });
        this.remoteImageCacheBytes += approxBytes;
    }

    public async resolveRemoteExportImage(source: string): Promise<string | null> {
        if (!this.hooks.getBooleanSetting('security.allowRemoteImages', false) || !/^https:\/\//i.test(source)) {
            return null;
        }
        const cached = this.getCachedRemoteImage(source);
        if (cached) {
            return cached;
        }
        const pending = this.inFlightRemoteImages.get(source);
        if (pending) {
            return pending;
        }
        const task = this.withRemoteImageFetchSlot(async (): Promise<string | null> => {
            const rechecked = this.getCachedRemoteImage(source);
            if (rechecked) {
                return rechecked;
            }
            const fetched = await this.invokeFetchRemoteImage(source, true);
            const rawMime = fetched.mimeType || this.getImageMimeTypeFromPath(source);
            const normalizedMime = normalizeImageMimeType(rawMime);
            if (!normalizedMime || !imageMatchesMimeType(fetched.bytes, normalizedMime)) {
                return null;
            }
            let payloadBytes: Uint8Array = fetched.bytes;
            if (normalizedMime === 'image/svg+xml') {
                const sanitized = sanitizeSvgBytes(fetched.bytes);
                if (!sanitized) {
                    return null;
                }
                payloadBytes = sanitized;
            }
            const dataUrl = `data:${normalizedMime};base64,${Buffer.from(payloadBytes).toString('base64')}`;
            this.setCachedRemoteImage(source, dataUrl);
            return dataUrl;
        });
        this.inFlightRemoteImages.set(source, task);
        try {
            return await task;
        } finally {
            if (this.inFlightRemoteImages.get(source) === task) {
                this.inFlightRemoteImages.delete(source);
            }
        }
    }

    public resolveRemoteHostAddresses(hostname: string): Promise<string[]> {
        return defaultResolveRemoteHostAddresses(hostname);
    }

    public sendRemoteImageRequest(
        url: URL,
        resolvedAddresses: readonly string[],
        signal: AbortSignal
    ): Promise<{
        ok: boolean;
        status: number;
        statusText: string;
        headers: { get(name: string): string | null };
        body: AsyncIterable<Uint8Array>;
        cancel: () => Promise<void>;
    }> {
        return new Promise((resolve, reject) => {
            const protocol = url.protocol.toLowerCase();
            if (protocol !== 'https:' && protocol !== 'http:') {
                reject(new ImageImportError('Only HTTPS image URLs are allowed.'));
                return;
            }
            const transport = protocol === 'https:' ? https : http;
            const cleanHost = url.hostname.replace(/^\[|\]$/g, '');
            const pinnedLookup = createPinnedRemoteImageLookup(url.hostname, resolvedAddresses);
            const requestOptions: https.RequestOptions = {
                method: 'GET',
                headers: {
                    accept: 'image/*,*/*;q=0.8',
                },
                lookup: pinnedLookup,
                agent: false,
                signal,
            };
            if (protocol === 'https:' && net.isIP(cleanHost) === 0) {
                requestOptions.servername = cleanHost;
            }
            let settled = false;
            const req = transport.request(url, requestOptions, (res) => {
                if (settled) {
                    res.destroy();
                    return;
                }
                settled = true;
                const status = res.statusCode ?? 0;
                const statusText = res.statusMessage ?? '';
                const cancel = async (): Promise<void> => {
                    if (!res.destroyed) {
                        res.destroy();
                    }
                    if (!req.destroyed) {
                        req.destroy();
                    }
                };
                resolve({
                    ok: status >= 200 && status < 300,
                    status,
                    statusText,
                    headers: {
                        get(name: string): string | null {
                            const raw = res.headers[String(name).toLowerCase()];
                            if (Array.isArray(raw)) {
                                return raw.join(', ');
                            }
                            return typeof raw === 'string' ? raw : null;
                        },
                    },
                    body: res,
                    cancel,
                });
            });
            req.on('error', (error) => {
                if (!settled) {
                    settled = true;
                    reject(error);
                }
            });
            req.end();
        });
    }

    public async fetchRemoteImage(
        sourceUri: vscode.Uri | string,
        httpsOnly = true
    ): Promise<{ bytes: Uint8Array; mimeType: string | null }> {
        const rawUrl = typeof sourceUri === 'string'
            ? sourceUri
            : sourceUri.toString(true);
        const controller = new AbortController();
        let timedOut = false;
        let abortReject: ((error: Error) => void) | null = null;
        const timeoutAbortPromise = new Promise<never>((_resolve, reject) => {
            abortReject = reject;
        });
        // Prevent unhandled rejection if timeout fires after lookup completes.
        timeoutAbortPromise.catch(() => {});
        const timeout = setTimeout(() => {
            timedOut = true;
            controller.abort();
            abortReject?.(new ImageImportError('Timed out while downloading the remote image.'));
        }, MarkdownImageService.remoteImageTimeoutMs);

        const resolveHostWithTimeout = (url: URL): Promise<string[]> =>
            Promise.race([
                assertSafeRemoteImageHost(
                    url,
                    host => this.invokeResolveRemoteHostAddresses(host)
                ),
                timeoutAbortPromise,
            ]);

        let currentUrl: URL;
        let currentAddresses: string[];
        let activeResponse: { cancel: () => Promise<void> } | null = null;
        const releaseResponse = async (response: { cancel: () => Promise<void> } | null): Promise<void> => {
            if (!response) {
                return;
            }
            await response.cancel().catch(() => {});
            if (activeResponse === response) {
                activeResponse = null;
            }
        };

        try {
            try {
                currentUrl = validateRemoteImageUrl(rawUrl, { httpsOnly });
                currentAddresses = await resolveHostWithTimeout(currentUrl);
            } catch (error) {
                if (error instanceof ImageImportError) {
                    throw error;
                }
                throw new ImageImportError(error instanceof Error ? error.message : 'Blocked remote image URL.');
            }

            let response = await this.invokeSendRemoteImageRequest(currentUrl, currentAddresses, controller.signal);
            activeResponse = response;
            for (let redirects = 0; [301, 302, 303, 307, 308].includes(response.status); redirects++) {
                const location = response.headers.get('location');
                if (!location || redirects >= 5) {
                    await releaseResponse(response);
                    throw new ImageImportError('The remote image has too many redirects.');
                }
                const nextRaw = new URL(location, currentUrl).href;
                const hopHttpsOnly = httpsOnly || currentUrl.protocol === 'https:';
                let nextUrl: URL;
                let nextAddresses: string[];
                try {
                    nextUrl = validateRemoteImageUrl(nextRaw, { httpsOnly: hopHttpsOnly });
                    nextAddresses = await resolveHostWithTimeout(nextUrl);
                } catch (error) {
                    await releaseResponse(response);
                    if (error instanceof ImageImportError) {
                        throw error;
                    }
                    throw new ImageImportError(
                        error instanceof Error ? error.message : 'Blocked remote image redirect.'
                    );
                }
                await releaseResponse(response);
                currentUrl = nextUrl;
                currentAddresses = nextAddresses;
                response = await this.invokeSendRemoteImageRequest(currentUrl, currentAddresses, controller.signal);
                activeResponse = response;
            }

            if (!response.ok) {
                await releaseResponse(response);
                throw new Error(`Request failed: ${response.status} ${response.statusText}`);
            }

            const contentTypeHeader = response.headers.get('content-type');
            const mimeType = contentTypeHeader
                ? contentTypeHeader.split(';')[0].trim().toLowerCase()
                : '';

            if (mimeType && !mimeType.startsWith('image/')) {
                await releaseResponse(response);
                throw new ImageImportError(`The downloaded file is not an image (${mimeType}).`);
            }

            const contentLengthHeader = response.headers.get('content-length');
            if (contentLengthHeader && /^\d+$/.test(contentLengthHeader.trim())) {
                const contentLength = Number(contentLengthHeader);
                if (contentLength > MarkdownImageService.maxImportedImageBytes) {
                    controller.abort();
                    await releaseResponse(response);
                    throw new ImageImportError(this.getImageTooLargeMessage());
                }
            }

            const chunks: Uint8Array[] = [];
            let totalBytes = 0;
            if (response.body && typeof (response.body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
                for await (const rawChunk of response.body) {
                    if (!rawChunk || rawChunk.byteLength === 0) {
                        continue;
                    }
                    const chunk = rawChunk instanceof Uint8Array
                        ? rawChunk
                        : new Uint8Array(rawChunk);
                    totalBytes += chunk.byteLength;
                    if (totalBytes > MarkdownImageService.maxImportedImageBytes) {
                        controller.abort();
                        await releaseResponse(response);
                        throw new ImageImportError(this.getImageTooLargeMessage());
                    }
                    chunks.push(chunk);
                }
            } else {
                await releaseResponse(response);
                throw new ImageImportError(
                    'The remote image response cannot be read with a safe size limit.'
                );
            }

            const bytes = new Uint8Array(totalBytes);
            let offset = 0;
            for (const chunk of chunks) {
                bytes.set(chunk, offset);
                offset += chunk.byteLength;
            }

            this.assertImportedImageSize(bytes.byteLength);
            activeResponse = null;
            return {
                bytes,
                mimeType: mimeType || null
            };
        } catch (error) {
            await releaseResponse(activeResponse);
            if (timedOut) {
                const seconds = MarkdownImageService.remoteImageTimeoutMs / 1000;
                throw new ImageImportError(
                    `Remote image download timed out after ${seconds} seconds.`
                );
            }
            throw error;
        } finally {
            clearTimeout(timeout);
        }
    }

    public async saveImageFromUri(
        imageUriText: string,
        document: vscode.TextDocument,
        webview: vscode.Webview,
        options: {
            altText?: string;
            requestId?: string;
        } = {}
    ): Promise<void> {
        try {
            if (!imageUriText || typeof imageUriText !== 'string') {
                throw new Error('Invalid image URI');
            }

            const raw = imageUriText.trim();
            if (!raw) {
                throw new Error('Empty image URI');
            }

            if (/^data:image\//i.test(raw)) {
                await this.saveImageFromDataUrl(
                    raw,
                    '',
                    document,
                    webview,
                    {
                        insert: true,
                        showNotification: false,
                        altText: options.altText,
                        requestId: options.requestId
                    }
                );
                return;
            }

            const allowRemoteImageImport = this.hooks.getBooleanSetting('security.allowRemoteImageImport', false);

            const sourceUri = this.resolveImageSourceUri(raw, document);
            if (sourceUri.scheme === 'http') {
                throw new ImageImportError('Only HTTPS image URLs are allowed.');
            }
            if (sourceUri.scheme !== 'https') {
                throw new ImageImportError('Local image URLs cannot be imported. Drop an image file or use Insert Image.');
            }
            if (!allowRemoteImageImport) {
                throw new Error('Remote image import is disabled.');
            }
            if (this.vscodeApi.workspace.isTrusted === false) {
                throw new ImageImportError('Saving images is disabled in an untrusted workspace.');
            }
            const remoteImage = await this.withRemoteImageFetchSlot(() => this.invokeFetchRemoteImage(raw, true));
            const mimeType = remoteImage.mimeType || this.getImageMimeTypeFromPath(sourceUri.path);

            await this.invokeSaveImageBytes(
                remoteImage.bytes,
                mimeType,
                document,
                webview,
                {
                    insert: true,
                    showNotification: false,
                    altText: options.altText,
                    requestId: options.requestId
                }
            );
        } catch (error) {
            console.error('[saveImageFromUri] Error saving image from URI:', error);
            if (options.requestId) {
                void webview.postMessage({
                    type: 'imageInsertFailed',
                    requestId: options.requestId
                });
            }
            const message = error instanceof ImageImportError
                ? error.message
                : 'Failed to save dropped image.';
            void this.vscodeApi.window.showErrorMessage(message);
        }
    }

    public async openImageFile(imageSrc: string, document: vscode.TextDocument): Promise<void> {
        try {
            const trimmedSrc = String(imageSrc || '').trim();
            if (!trimmedSrc) {
                return;
            }

            // Skip data URIs
            if (/^data:/i.test(trimmedSrc)) {
                this.vscodeApi.window.showInformationMessage('Data URI images cannot be opened directly. Save the image as a file first.');
                return;
            }

            let imageUri: vscode.Uri;

            // Check if it's a webview URI (match scheme/host only, never arbitrary path substrings).
            const isWebviewResource = (() => {
                try {
                    const parsed = new URL(trimmedSrc);
                    const protocol = parsed.protocol.toLowerCase();
                    if (protocol === 'vscode-resource:' || protocol === 'vscode-webview-resource:') {
                        return true;
                    }
                    const host = parsed.hostname.toLowerCase();
                    return (protocol === 'https:' || protocol === 'http:') && (
                        host === 'vscode-cdn.net' ||
                        host.endsWith('.vscode-cdn.net') ||
                        host.endsWith('.vscode-resource.vscode-cdn.net')
                    );
                } catch {
                    return false;
                }
            })();
            if (isWebviewResource) {
                // Webview resource URLs are display-only capabilities. Never infer a
                // local filesystem path from URL text supplied by document content.
                this.vscodeApi.window.showErrorMessage('The original image path is unavailable. Reload the ManulDown editor and try again.');
                return;
            } else if (/^https?:\/\//i.test(trimmedSrc)) {
                const safeExternalHref = normalizeExternalLinkHref(trimmedSrc);
                if (!safeExternalHref) {
                    this.vscodeApi.window.showErrorMessage('Opening unsafe external image links is blocked.');
                    return;
                }
                await this.vscodeApi.env.openExternal(this.vscodeApi.Uri.parse(safeExternalHref));
                return;
            } else {
                // Markdown paths are URL-encoded, while Uri.joinPath expects
                // filesystem text. URI schemes are already decoded by Uri.parse.
                let imagePath = trimmedSrc;
                const hadExplicitScheme = /^[a-z][a-z0-9+.-]*:/i.test(imagePath) && !path.win32.isAbsolute(imagePath);
                if (!hadExplicitScheme) {
                    if (imagePath.startsWith('//') || imagePath.startsWith('\\\\')) {
                        this.vscodeApi.window.showErrorMessage('Opening images from network share paths is blocked.');
                        return;
                    }
                    const suffixIndex = imagePath.search(/[?#]/);
                    if (suffixIndex >= 0) {
                        imagePath = imagePath.slice(0, suffixIndex);
                    }
                    try {
                        imagePath = decodeURIComponent(imagePath);
                    } catch {
                        // Preserve literal percent signs in unencoded paths.
                    }
                    if (!imagePath || imagePath.startsWith('//') || imagePath.startsWith('\\\\') ||
                        (imagePath.includes('\\') && !(process.platform === 'win32' && /^[a-z]:\\/i.test(imagePath))) ||
                        (/^[a-z][a-z0-9+.-]*:/i.test(imagePath) && !path.win32.isAbsolute(imagePath))) {
                        this.vscodeApi.window.showErrorMessage('Opening images with unsafe or encoded URI paths is blocked.');
                        return;
                    }
                }
                imageUri = this.resolveImageSourceUri(imagePath, document);
                if (hadExplicitScheme) {
                    imageUri = imageUri.with({ query: '', fragment: '' });
                }
                if (isUnsafeFileUri(imageUri)) {
                    this.vscodeApi.window.showErrorMessage('Opening images from network share paths is blocked.');
                    return;
                }
            }

            const allowFileLinks = this.hooks.getBooleanSetting('security.allowFileLinks', false);
            if (!this.getStrictImageMimeTypeFromPath(imageUri.path, true)) {
                this.vscodeApi.window.showErrorMessage('The selected file is not a supported image format.');
                return;
            }
            const workspaceFolder = this.vscodeApi.workspace.getWorkspaceFolder(document.uri);
            const allowedRoot = workspaceFolder?.uri ?? this.getDocumentDirectoryUri(document);
            const isInsideWorkspace = await isUriSecurelyWithinDirectory(
                imageUri,
                allowedRoot,
                (componentUri) => this.vscodeApi.workspace.fs.stat(componentUri)
            );
            if (!isInsideWorkspace) {
                if (!allowFileLinks || imageUri.scheme !== 'file') {
                    this.vscodeApi.window.showErrorMessage(
                        'Opening images outside the current workspace folder is blocked.'
                    );
                    return;
                }
                if (await isNativePathSymlinkToNetworkShare(imageUri.fsPath)) {
                    this.vscodeApi.window.showErrorMessage('Opening images from network share paths is blocked.');
                    return;
                }
            }

            // Check if file exists and is a regular file
            let stat: vscode.FileStat;
            try {
                stat = await this.vscodeApi.workspace.fs.stat(imageUri);
            } catch (statError) {
                console.error('[openImageFile] File does not exist:', imageUri.fsPath);
                this.vscodeApi.window.showErrorMessage(`Image file not found: ${sanitizeNotificationText(imageUri.fsPath)}`);
                return;
            }
            if ((stat.type & this.vscodeApi.FileType.File) === 0 || (stat.type & this.vscodeApi.FileType.Directory) !== 0) {
                this.vscodeApi.window.showErrorMessage('The selected path is not an image file.');
                return;
            }

            // Open the image file with imagePreview.previewEditor command for better image viewing
            // This opens the image in a preview tab instead of as a binary file
            await this.vscodeApi.commands.executeCommand('vscode.open', imageUri, {
                viewColumn: this.vscodeApi.ViewColumn.Active,
                preview: true
            });
        } catch (error) {
            console.error('[openImageFile] Error opening image file:', error);
            this.vscodeApi.window.showErrorMessage('Failed to open image file.');
        }
    }

    private async withRemoteImageFetchSlot<T>(task: () => Promise<T>): Promise<T> {
        if (this.activeRemoteImageFetches < MarkdownImageService.maxConcurrentRemoteImageFetches) {
            this.activeRemoteImageFetches++;
        } else {
            await new Promise<void>(resolve => {
                this.remoteImageFetchWaiters.push(resolve);
            });
        }
        try {
            return await task();
        } finally {
            this.activeRemoteImageFetches = Math.max(0, this.activeRemoteImageFetches - 1);
            if (
                this.remoteImageFetchWaiters.length > 0 &&
                this.activeRemoteImageFetches < MarkdownImageService.maxConcurrentRemoteImageFetches
            ) {
                const grant = this.remoteImageFetchWaiters.shift()!;
                this.activeRemoteImageFetches++;
                grant();
            }
        }
    }

    private async withLocalImageReadSlot<T>(estimatedBytes: number, task: () => Promise<T>): Promise<T> {
        const bytes = Math.max(0, estimatedBytes);
        const canStart = (requestedBytes: number): boolean =>
            this.activeLocalImageReads < MarkdownImageService.maxConcurrentLocalImageReads &&
            (this.activeLocalImageReads === 0 ||
                this.activeLocalImageBytes + requestedBytes <= MarkdownImageService.maxInFlightLocalImageBytes);

        if (this.localImageReadWaiters.length === 0 && canStart(bytes)) {
            this.activeLocalImageReads++;
            this.activeLocalImageBytes += bytes;
        } else {
            await new Promise<void>(resolve => {
                this.localImageReadWaiters.push({ bytes, grant: resolve });
            });
        }

        try {
            return await task();
        } finally {
            this.activeLocalImageReads = Math.max(0, this.activeLocalImageReads - 1);
            this.activeLocalImageBytes = Math.max(0, this.activeLocalImageBytes - bytes);
            while (
                this.localImageReadWaiters.length > 0 &&
                canStart(this.localImageReadWaiters[0].bytes)
            ) {
                const waiter = this.localImageReadWaiters.shift()!;
                this.activeLocalImageReads++;
                this.activeLocalImageBytes += waiter.bytes;
                waiter.grant();
            }
        }
    }

    public async resolveImageSrcForWebview(
        imageSrc: string,
        document: vscode.TextDocument,
        _webview: vscode.Webview
    ): Promise<string | null> {
        try {
            if (!imageSrc || typeof imageSrc !== 'string') {
                return null;
            }

            const rawSrc = imageSrc.trim();
            if (!rawSrc) {
                return null;
            }

            // Validate data:image/* URLs (including SVG sanitization) before
            // returning them to the Webview or embedding them in exports.
            if (/^data:/i.test(rawSrc)) {
                const decoded = decodeImageDataUrl(rawSrc, '', MarkdownImageService.maxImportedImageBytes);
                if ('error' in decoded || !imageMatchesMimeType(decoded.bytes, decoded.mimeType)) {
                    return null;
                }
                if (decoded.mimeType === 'image/svg+xml') {
                    const sanitized = sanitizeSvgBytes(decoded.bytes);
                    if (!sanitized) {
                        return null;
                    }
                    return `data:image/svg+xml;base64,${Buffer.from(sanitized).toString('base64')}`;
                }
                return `data:${decoded.mimeType};base64,${Buffer.from(decoded.bytes).toString('base64')}`;
            }

            if (/^https?:\/\//i.test(rawSrc)) {
                if (!this.hooks.getBooleanSetting('security.allowRemoteImages', false) || !/^https:\/\//i.test(rawSrc)) {
                    return null;
                }
                try {
                    validateRemoteImageUrl(rawSrc, { httpsOnly: true });
                    return await this.resolveRemoteExportImage(rawSrc);
                } catch {
                    return null;
                }
            }

            const suffixIndex = rawSrc.search(/[?#]/);
            const pathWithoutSuffix = suffixIndex >= 0 ? rawSrc.slice(0, suffixIndex) : rawSrc;
            let decodedSrc = pathWithoutSuffix;
            try {
                decodedSrc = decodeURIComponent(decodedSrc);
            } catch {
                // Use the original value when decode fails.
            }
            if (!decodedSrc) {
                return null;
            }

            // Reject percent-encoded schemes (e.g. %68ttps://, %64ata:, file:) or backslashes
            // that could traverse outside the workspace on Windows or remote Windows hosts.
            if (
                (decodedSrc.includes('\\') && !(process.platform === 'win32' && /^[a-z]:\\/i.test(decodedSrc))) ||
                (/^[a-z][a-z0-9+.-]*:/i.test(decodedSrc) &&
                    !(path.win32.isAbsolute(decodedSrc) && !decodedSrc.startsWith('/')))
            ) {
                return null;
            }

            let sourceUri = this.resolveImageSourceUri(decodedSrc, document);
            if (isUnsafeFileUri(sourceUri)) { return null; }
            let root = this.vscodeApi.workspace.getWorkspaceFolder(document.uri)?.uri || this.getDocumentDirectoryUri(document);
            if (!isUriLexicallyWithinDirectory(sourceUri, root)) {return null;}
            // Verify non-symlink containment BEFORE calling fs.realpath so a symlink
            // targeting a remote UNC share is never traversed by the OS.
            if (!await isUriSecurelyWithinDirectory(sourceUri, root, uri => this.vscodeApi.workspace.fs.stat(uri))) {return null;}
            if (sourceUri.scheme === 'file') {
                const [sourcePath, rootPath] = await Promise.all([fs.realpath(sourceUri.fsPath), fs.realpath(root.fsPath)]);
                sourceUri = this.vscodeApi.Uri.file(sourcePath);
                root = this.vscodeApi.Uri.file(rootPath);
                if (!isUriLexicallyWithinDirectory(sourceUri, root)) {return null;}
            }
            const mime = this.getStrictImageMimeTypeFromPath(sourceUri.path, true);
            if (!mime) {return null;}
            const stat = await this.vscodeApi.workspace.fs.stat(sourceUri);
            if ((stat.type & this.vscodeApi.FileType.Directory) !== 0) {return null;}
            this.assertImportedImageSize(stat.size);
            const cacheKey = sourceUri.toString();
            const cachedDataUrl = this.getCachedLocalImage(cacheKey, stat.mtime, stat.size);
            if (cachedDataUrl) {
                return cachedDataUrl;
            }
            const inFlightKey = `${cacheKey}:${stat.mtime}:${stat.size}`;
            const existingInFlight = this.inFlightLocalImages.get(inFlightKey);
            if (existingInFlight) {
                return await existingInFlight;
            }
            const pendingRead = this.withLocalImageReadSlot(stat.size, async (): Promise<string | null> => {
                const rechecked = this.getCachedLocalImage(cacheKey, stat.mtime, stat.size);
                if (rechecked) {
                    return rechecked;
                }
                const bytes = await this.vscodeApi.workspace.fs.readFile(sourceUri);
                this.assertImportedImageSize(bytes.byteLength);
                if (!imageMatchesMimeType(bytes, mime)) {return null;}
                let payloadBytes: Uint8Array = bytes;
                if (mime === 'image/svg+xml') {
                    const sanitized = sanitizeSvgBytes(bytes);
                    if (!sanitized) {return null;}
                    payloadBytes = sanitized;
                }
                const dataUrl = `data:${mime};base64,${Buffer.from(payloadBytes).toString('base64')}`;
                this.setCachedLocalImage(cacheKey, stat.mtime, stat.size, dataUrl);
                return dataUrl;
            });
            this.inFlightLocalImages.set(inFlightKey, pendingRead);
            try {
                return await pendingRead;
            } finally {
                if (this.inFlightLocalImages.get(inFlightKey) === pendingRead) {
                    this.inFlightLocalImages.delete(inFlightKey);
                }
            }
        } catch (error) {
            console.error('[resolveImageSrcForWebview] Error resolving image src:', error);
            return null;
        }
    }
}
